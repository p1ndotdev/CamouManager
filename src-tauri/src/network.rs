pub use crate::proxy_bridge::{BridgeConfig, ProxyBridge, UpstreamProtocol};

use crate::store::{redact, string, utcnow, Store};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path};
use std::{
    net::IpAddr,
    sync::Arc,
    time::{Duration, Instant},
};

pub const ALLOWED_SCHEMES: &[&str] = &["http", "https", "socks5", "socks5h"];

fn looks_like_host(segment: &str) -> bool {
    let s = segment.trim();
    if s.is_empty() || s.chars().any(char::is_whitespace) {
        return false;
    }
    let unbracketed = s.strip_prefix('[').and_then(|v| v.strip_suffix(']')).unwrap_or(s);
    unbracketed.parse::<IpAddr>().is_ok()
        || s.contains('.')
        || s.eq_ignore_ascii_case("localhost")
}

pub fn format_host_port(host: &str, port: u16) -> String {
    let h = host.trim();
    if h.contains(':') && !h.starts_with('[') && !h.ends_with(']') {
        format!("[{}]:{}", h, port)
    } else {
        format!("{}:{}", h, port)
    }
}

pub fn percent_encode_userinfo(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_' || byte == b'.' || byte == b'~' {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{:02X}", byte);
        }
    }
    out
}

pub fn percent_decode(input: &str) -> String {
    let mut bytes = Vec::with_capacity(input.len());
    let mut chars = input.bytes();
    while let Some(b) = chars.next() {
        if b == b'%' {
            if let (Some(h1), Some(h2)) = (chars.next(), chars.next()) {
                let hex_str = [h1, h2];
                if let Ok(s) = std::str::from_utf8(&hex_str) {
                    if let Ok(val) = u8::from_str_radix(s, 16) {
                        bytes.push(val);
                        continue;
                    }
                }
                bytes.push(b'%');
                bytes.push(h1);
                bytes.push(h2);
            } else {
                bytes.push(b'%');
            }
        } else {
            bytes.push(b);
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

pub fn parse_proxy_line(line: &str) -> Result<Value> {
    let mut clean = line.trim().to_string();
    if clean.is_empty() {
        bail!("Dòng proxy trống");
    }

    // Normalize unbracketed IPv6 in URLs before parsing
    if clean.contains("://") {
        if let Some((s_part, r_part)) = clean.split_once("://") {
            let (auth, hp_part) = if let Some((a, hp)) = r_part.rsplit_once('@') {
                (format!("{}@", a), hp)
            } else {
                (String::new(), r_part)
            };
            if !hp_part.starts_with('[') && hp_part.contains(':') {
                if let Some((h_cand, p_cand)) = hp_part.rsplit_once(':') {
                    if h_cand.parse::<std::net::Ipv6Addr>().is_ok() {
                        clean = format!("{}://{}[{}]:{}", s_part, auth, h_cand, p_cand);
                    }
                }
            }
        }
    }

    let mut scheme = "http".to_string();
    let mut username = String::new();
    let mut password = String::new();
    let host;
    let port;

    if clean.contains("://") {
        let parsed = url::Url::parse(&clean).map_err(|e| anyhow!("URL proxy không hợp lệ: {}", e))?;
        let s_raw = parsed.scheme().to_ascii_lowercase();
        if !ALLOWED_SCHEMES.contains(&s_raw.as_str()) {
            bail!(
                "Giao thức proxy không được hỗ trợ '{}'. Chỉ hỗ trợ http, https, socks5, socks5h",
                s_raw
            );
        }
        scheme = s_raw;
        host = parsed.host_str().unwrap_or("").to_string();
        port = parsed.port_or_known_default().ok_or_else(|| anyhow!("Thiếu cổng proxy"))?;
        if !parsed.username().is_empty() {
            username = percent_decode(parsed.username());
        }
        if let Some(p) = parsed.password() {
            password = percent_decode(p);
        }
    } else if clean.contains('@') {
        let (auth_part, host_part) = clean
            .split_once('@')
            .ok_or_else(|| anyhow!("Định dạng auth proxy không hợp lệ"))?;
        if let Some((u, p)) = auth_part.split_once(':') {
            username = percent_decode(u);
            password = percent_decode(p);
        } else {
            username = percent_decode(auth_part);
        }

        let (h_cand, p_cand) = ProxyBridge::parse_host_port(host_part, 0);
        if p_cand == 0 {
            bail!("Thiếu cổng proxy trong phần host: {}", host_part);
        }
        host = h_cand;
        port = p_cand;
    } else {
        let parts: Vec<&str> = clean.split(':').collect();
        let p1_port = (parts.len() == 4 && parts[1].chars().all(|c| c.is_ascii_digit()))
            .then(|| parts[1].parse::<u16>().ok().filter(|&p| p > 0))
            .flatten();
        let p3_port = (parts.len() == 4 && parts[3].chars().all(|c| c.is_ascii_digit()))
            .then(|| parts[3].parse::<u16>().ok().filter(|&p| p > 0))
            .flatten();
        if let (Some(parsed_port), true) = (
            p1_port,
            p3_port.is_none() || (looks_like_host(parts[0]) && !looks_like_host(parts[2])),
        ) {
            // host:port:username:password
            host = parts[0].to_string();
            port = parsed_port;
            username = parts[2].to_string();
            password = parts[3].to_string();
        } else if let Some(parsed_port) = p3_port {
            // username:password:host:port
            username = parts[0].to_string();
            password = parts[1].to_string();
            host = parts[2].to_string();
            port = parsed_port;
        } else if parts.len() == 2 && parts[1].chars().all(|c| c.is_ascii_digit()) {
            // host:port
            host = parts[0].to_string();
            port = parts[1].parse::<u16>().map_err(|_| anyhow!("Cổng không hợp lệ"))?;
        } else if clean.contains(':') {
            let (h_cand, p_cand) = clean
                .rsplit_once(':')
                .ok_or_else(|| anyhow!("Không nhận dạng được định dạng proxy: '{}'", clean))?;
            if p_cand.chars().all(|c| c.is_ascii_digit())
                && h_cand.trim_matches(|c| c == '[' || c == ']').parse::<std::net::Ipv6Addr>().is_ok()
            {
                host = h_cand.to_string();
                port = p_cand.parse::<u16>().map_err(|_| anyhow!("Cổng không hợp lệ"))?;
            } else {
                bail!("Không nhận dạng được định dạng proxy: '{}'", clean);
            }
        } else {
            bail!("Không nhận dạng được định dạng proxy: '{}'", clean);
        }
    }

    if host.is_empty() || port == 0 {
        bail!("Host hoặc cổng proxy không hợp lệ: '{}'", clean);
    }

    let host_port = format_host_port(&host, port);
    let server = format!("{}://{}", scheme, host_port);

    Ok(json!({
        "name": host_port,
        "server": server,
        "username": username,
        "password": password,
        "enabled": true,
        "last_check": {}
    }))
}

fn proxy_credentials<'a>(proxy: &'a Value, parsed: &'a Value, stored: Option<&'a Value>) -> Result<(&'a str, &'a str)> {
    let embedded = !string(parsed, "username").is_empty() || !string(parsed, "password").is_empty();
    let fallback = if embedded { parsed } else { stored.unwrap_or(parsed) };
    let credential = |key| {
        proxy.get(key).filter(|value| !value.is_null()).map_or_else(
            || Ok(string(fallback, key)),
            |value| value.as_str().ok_or_else(|| anyhow!("'{key}' phải là chuỗi")),
        )
    };
    Ok((credential("username")?, credential("password")?))
}

pub fn to_proxy_url(proxy: &Value) -> Result<String> {
    let parsed = parse_proxy_line(string(proxy, "server"))?;
    let server = string(&parsed, "server");
    let (scheme, host_port) = server.split_once("://").ok_or_else(|| anyhow!("Proxy server không hợp lệ"))?;
    let (username, password) = proxy_credentials(proxy, &parsed, None)?;
    let effective_scheme = if scheme == "socks5" { "socks5h" } else { scheme };
    if username.is_empty() {
        Ok(format!("{effective_scheme}://{host_port}"))
    } else {
        let username = percent_encode_userinfo(username);
        let auth = if password.is_empty() { username } else { format!("{username}:{}", percent_encode_userinfo(password)) };
        Ok(format!("{effective_scheme}://{auth}@{host_port}"))
    }
}

pub fn summary(proxy: &Value) -> Value {
    let mut clean = proxy.clone();
    let has_pwd = if let Some(map) = clean.as_object_mut() {
        let pwd_val = map.remove("password").unwrap_or(Value::Null);
        let p_str = pwd_val.as_str().unwrap_or("");
        !p_str.is_empty()
    } else {
        false
    };

    let u_str = string(&clean, "username").to_string();
    let has_credentials = has_pwd || !u_str.is_empty();

    if let Some(map) = clean.as_object_mut() {
        map.insert("username".into(), Value::String(u_str));
        map.insert("has_password".into(), Value::Bool(has_pwd));
        map.insert("has_credentials".into(), Value::Bool(has_credentials));
    }
    clean
}

pub fn client_for(proxy: Option<&Value>) -> Result<reqwest::blocking::Client> {
    let timeout = Duration::from_secs(15);
    match proxy {
        None => {
            // Direct network with NO ambient proxy bypass
            reqwest::blocking::Client::builder()
                .no_proxy()
                .timeout(timeout)
                .build()
                .map_err(|e| anyhow!("Failed to build direct HTTP client: {}", e))
        }
        Some(px) => {
            if px.get("enabled").and_then(Value::as_bool) == Some(false) {
                bail!("Proxy is disabled");
            }

            let srv = string(px, "server").trim();
            if srv.is_empty() {
                bail!("Proxy server cannot be empty");
            }

            let proxy_url_str = to_proxy_url(px)?;
            let req_proxy = reqwest::Proxy::all(&proxy_url_str)
                .map_err(|e| anyhow!("Invalid reqwest proxy URL: {}", e))?;

            reqwest::blocking::Client::builder()
                .proxy(req_proxy)
                .timeout(timeout)
                .build()
                .map_err(|e| anyhow!("Failed to build proxied HTTP client: {}", e))
        }
    }
}

pub fn country_to_locale(country: &str) -> String {
    let upper = country.trim().to_ascii_uppercase();
    match upper.as_str() {
        "VN" => "vi-VN",
        "US" => "en-US",
        "GB" | "UK" => "en-GB",
        "AU" => "en-AU",
        "CA" => "en-CA",
        "JP" => "ja-JP",
        "KR" => "ko-KR",
        "CN" => "zh-CN",
        "TW" => "zh-TW",
        "DE" => "de-DE",
        "FR" => "fr-FR",
        "IT" => "it-IT",
        "ES" => "es-ES",
        "BR" | "PT" => "pt-BR",
        "RU" => "ru-RU",
        "UA" => "uk-UA",
        "PL" => "pl-PL",
        "NL" => "nl-NL",
        "TR" => "tr-TR",
        "IN" => "hi-IN",
        "ID" => "id-ID",
        "TH" => "th-TH",
        "PH" => "en-PH",
        "MY" => "ms-MY",
        "SG" => "en-SG",
        "MX" => "es-MX",
        "AR" => "es-AR",
        "SA" | "AE" | "EG" => "ar-SA",
        "IL" => "he-IL",
        "SE" => "sv-SE",
        "NO" => "nb-NO",
        "FI" => "fi-FI",
        "DK" => "da-DK",
        "CZ" => "cs-CZ",
        "RO" => "ro-RO",
        "HU" => "hu-HU",
        "GR" => "el-GR",
        other => return {
            if other.len() == 2 && other.chars().all(|c| c.is_ascii_alphabetic()) {
                format!("en-{}", other)
            } else {
                "en-US".to_string()
            }
        }
    }.to_owned()
}

pub struct BrowserProxy {
    pub prefs: Value,
    pub bridge: Option<ProxyBridge>,
}

pub struct CamouwolfProxy {
    pub proxy_server: String,
    pub socks5_credentials: Option<(String, String, String)>,
    pub bridge: Option<ProxyBridge>,
    pub disable_non_proxied_udp: bool,
}

pub struct Network {
    store: Arc<Store>,
    #[cfg(test)]
    pub(crate) egress_url: Option<String>,
    #[cfg(test)]
    pub(crate) egress_url_list: Option<Vec<String>>,
    #[cfg(test)]
    pub(crate) geo_url: Option<String>,
}

impl Network {
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            store,
            #[cfg(test)]
            egress_url: None,
            #[cfg(test)]
            egress_url_list: None,
            #[cfg(test)]
            geo_url: None,
        }
    }

    pub(crate) fn egress_urls(&self) -> Vec<String> {
        #[cfg(test)]
        if let Some(urls) = &self.egress_url_list { return urls.clone(); }
        #[cfg(test)]
        if let Some(url) = &self.egress_url { return vec![url.clone()]; }
        // api4/api6 split: an IPv4-only or IPv6-only tunnel can still report its egress address.
        [
            "https://api.ipify.org?format=json",
            "https://api4.ipify.org?format=json",
            "https://api6.ipify.org?format=json",
            "https://icanhazip.com",
            "https://ipv6.icanhazip.com",
        ]
        .iter()
        .map(|url| (*url).to_owned())
        .collect()
    }

    pub(crate) fn fetch_egress_ip(&self, client: &reqwest::blocking::Client) -> Result<String> {
        // Whole probe stays under the 20s launch IP-sync window: 4s per endpoint, 12s total.
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut last_error = String::new();
        for url in self.egress_urls() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() { break; }
            let response = match client.get(&url).timeout(remaining.min(Duration::from_secs(4))).send() {
                Ok(response) if response.status().is_success() => response,
                Ok(response) => { last_error = format!("{url}: HTTP {}", response.status()); continue; }
                Err(error) => { last_error = format!("{url}: {}", redact(&error.to_string())); continue; }
            };
            let Ok(text) = response.text() else { last_error = format!("{url}: unreadable body"); continue; };
            let (candidate, missing) = match serde_json::from_str::<Value>(&text) {
                Ok(data) => match data.get("ip").and_then(Value::as_str) {
                    Some(ip) => (ip.to_owned(), false),
                    None => (String::new(), true),
                },
                Err(_) => (text, false),
            };
            if missing {
                last_error = format!("{url}: Proxy check returned missing IP address");
                continue;
            }
            let candidate = candidate.trim();
            if candidate.parse::<IpAddr>().is_ok() { return Ok(candidate.to_string()); }
            last_error = format!("{url}: Proxy check returned invalid IP address: '{}'", redact(candidate));
        }
        bail!("Egress IP detection failed: {last_error}")
    }

    pub(crate) fn geo_url(&self, ip: &str) -> String {
        #[cfg(test)]
        if let Some(url) = &self.geo_url { return format!("{}/{}", url.trim_end_matches('/'), ip); }
        format!("https://ipwho.is/{}", ip)
    }

    pub fn summary(&self, proxy: &Value) -> Value {
        summary(proxy)
    }

    pub fn client_for(&self, proxy: Option<&Value>) -> Result<reqwest::blocking::Client> {
        client_for(proxy)
    }

    fn resolve_proxy(&self, proxy: &Value) -> Result<Value> {
        let stored = if string(proxy, "id").is_empty() { None } else { self.store.get("proxies", string(proxy, "id"))? };
        let server = string(proxy, "server").trim();
        let server = if server.is_empty() { stored.as_ref().map_or("", |value| string(value, "server")) } else { server };
        let parsed = parse_proxy_line(server)?;
        let (username, password) = proxy_credentials(proxy, &parsed, stored.as_ref())?;
        let mut resolved = proxy.clone();
        let map = resolved.as_object_mut().ok_or_else(|| anyhow!("Proxy phải là object"))?;
        map.insert("server".into(), parsed["server"].clone());
        map.insert("username".into(), json!(username));
        map.insert("password".into(), json!(password));
        if map.get("name").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
            let name = stored.as_ref().map_or("", |value| string(value, "name"));
            map.insert("name".into(), if name.is_empty() { parsed["name"].clone() } else { json!(name) });
        }
        map.entry("enabled").or_insert_with(|| stored.as_ref().and_then(|value| value.get("enabled")).cloned().unwrap_or_else(|| json!(true)));
        map.entry("last_check").or_insert_with(|| stored.as_ref().and_then(|value| value.get("last_check")).cloned().unwrap_or_else(|| json!({})));
        Ok(resolved)
    }

    pub fn save(&self, data: Value) -> Result<Value> {
        let _guard = self.store.operation.lock();
        let record = self.resolve_proxy(&data)?;
        let saved = self.store.put("proxies", record)?;
        let saved_id = string(&saved, "id");
        let saved_name = string(&saved, "name");
        self.store.log("INFO", &format!("Saved proxy {} ({})", saved_id, saved_name), "")?;
        Ok(saved)
    }

    fn deterministic_proxy_id(seed: &str) -> String {
        hex::encode(Sha256::digest(seed.as_bytes()))[..32].to_string()
    }

    pub fn import_text(&self, text: &str) -> Result<Vec<Value>> {
        self.import_content(text, false, None).map(|(rows, _)| rows)
    }

    /// Returns imported proxies plus per-entry warnings (skipped running/missing profiles).
    pub fn import_file(&self, path: &Path, profiles: &crate::profiles::Profiles) -> Result<(Vec<Value>, Vec<String>)> {
        crate::files::reject_link(path)?;
        if !fs::metadata(path)?.is_file() {
            bail!("Đường dẫn proxy không phải file");
        }
        let file = fs::File::open(path)?;
        let mut raw = String::new();
        file.take(4 * 1024 * 1024 + 1).read_to_string(&mut raw)?;
        if raw.len() > 4 * 1024 * 1024 {
            bail!("File proxy vượt quá 4 MiB");
        }
        self.import_content(&raw, true, Some(profiles))
    }

    pub fn import_content(
        &self,
        text: &str,
        dedupe_keyless: bool,
        profiles: Option<&crate::profiles::Profiles>,
    ) -> Result<(Vec<Value>, Vec<String>)> {
        let trimmed = text.trim();
        let mut parsed_items: Vec<(Value, Vec<String>)> = Vec::new();

        if trimmed.starts_with('[') {
            let arr: Vec<Value> = serde_json::from_str(trimmed)?;
            for (idx, mut item) in arr.into_iter().enumerate() {
                let obj = item
                    .as_object_mut()
                    .ok_or_else(|| anyhow!("Mục #{} trong file proxy phải là object", idx + 1))?;
                let mut assign_profiles = Vec::new();
                if let Some(pid) = obj.remove("profile_id").and_then(|v| v.as_str().map(str::to_owned)) {
                    if !pid.trim().is_empty() {
                        assign_profiles.push(pid.trim().to_owned());
                    }
                }
                if let Some(pids) = obj.remove("profile_ids").and_then(|v| v.as_array().cloned()) {
                    for p in pids {
                        if let Some(s) = p.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                            assign_profiles.push(s.to_owned());
                        }
                    }
                }
                let ext_key = obj
                    .remove("external_key")
                    .and_then(|v| v.as_str().map(|s| s.trim().to_owned()))
                    .unwrap_or_default();
                let raw_id = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("")
                    .to_owned();

                if raw_id.len() == 32 && raw_id.bytes().all(|c| c.is_ascii_hexdigit()) {
                    obj.insert("id".into(), json!(raw_id.to_ascii_lowercase()));
                } else if !raw_id.is_empty() {
                    obj.insert("id".into(), json!(Self::deterministic_proxy_id(&format!("id:{raw_id}"))));
                } else if !ext_key.is_empty() {
                    obj.insert("id".into(), json!(Self::deterministic_proxy_id(&format!("ext:{ext_key}"))));
                }
                let resolved = self.resolve_proxy(&Value::Object(obj.clone()))?;
                if obj.get("id").and_then(Value::as_str).unwrap_or("").is_empty() && dedupe_keyless {
                    let pass_hash = hex::encode(Sha256::digest(string(&resolved, "password").as_bytes()));
                    let id_val = Self::deterministic_proxy_id(&format!(
                        "srv:{}:{}:{}",
                        string(&resolved, "server"),
                        string(&resolved, "username"),
                        pass_hash
                    ));
                    obj.insert("id".into(), json!(id_val));
                }
                parsed_items.push((item, assign_profiles));
            }
        } else {
            for (idx, raw_line) in text.lines().enumerate() {
                let line_num = idx + 1;
                let stripped = raw_line.trim();
                if stripped.is_empty() || stripped.starts_with('#') {
                    continue;
                }
                match parse_proxy_line(stripped) {
                    Ok(mut item) => {
                        if dedupe_keyless {
                            let pass_hash = hex::encode(Sha256::digest(string(&item, "password").as_bytes()));
                            let id_val = Self::deterministic_proxy_id(&format!(
                                "srv:{}:{}:{}",
                                string(&item, "server"),
                                string(&item, "username"),
                                pass_hash
                            ));
                            item["id"] = json!(id_val);
                        }
                        parsed_items.push((item, Vec::new()));
                    }
                    Err(e) => bail!("Line {} invalid proxy: {}", line_num, e),
                }
            }
        }

        let _guard = self.store.operation.lock();
        let all_profiles = self.store.list("profiles")?;
        // Import never adds a second proxy with the same server + credentials; updates by id are still allowed.
        let mut known_endpoints: Vec<((String, String, String), String)> = self
            .store
            .list("proxies")?
            .iter()
            .map(|px| {
                (
                    (string(px, "server").to_owned(), string(px, "username").to_owned(), string(px, "password").to_owned()),
                    string(px, "id").to_owned(),
                )
            })
            .collect();
        let mut warnings = Vec::new();
        let mut batch_endpoints: std::collections::HashSet<(String, String, String)> = std::collections::HashSet::new();
        let mut records = Vec::with_capacity(parsed_items.len());
        let mut assignments = Vec::with_capacity(parsed_items.len());
        for (item, mut assign_profiles) in parsed_items {
            let resolved = self.resolve_proxy(&item)?;
            let endpoint = (
                string(&resolved, "server").to_owned(),
                string(&resolved, "username").to_owned(),
                string(&resolved, "password").to_owned(),
            );
            let resolved_id = string(&resolved, "id").to_owned();
            let duplicates_existing = known_endpoints.iter().any(|(known, owner)| {
                known == &endpoint && (resolved_id.is_empty() || owner != &resolved_id)
            });
            if duplicates_existing || !batch_endpoints.insert(endpoint.clone()) {
                warnings.push(format!("Bỏ qua proxy trùng: {}", endpoint.0));
                continue;
            }
            if let Some(profs) = profiles {
                // Same rule as proxy.save: never change a proxy a running browser is using.
                let in_use = !resolved_id.is_empty()
                    && all_profiles.iter().any(|p| {
                        string(p, "proxy_id") == resolved_id && profs.closed(string(p, "id")).is_err()
                    });
                if in_use {
                    warnings.push(format!("Bỏ qua proxy '{}' vì đang được hồ sơ đang chạy sử dụng", string(&resolved, "name")));
                    continue;
                }
                assign_profiles.retain(|pid| match profs.get(pid) {
                    Err(_) => { warnings.push(format!("Bỏ qua gán proxy: không tìm thấy hồ sơ '{pid}'")); false }
                    Ok(_) if profs.closed(pid).is_err() => { warnings.push(format!("Bỏ qua gán proxy cho hồ sơ đang chạy '{pid}'")); false }
                    Ok(_) => true,
                });
            }
            records.push(resolved);
            assignments.push(assign_profiles);
            known_endpoints.push((endpoint, resolved_id));
        }
        let imported = self.store.put_many("proxies", records)?;
        if let Some(profs) = profiles {
            for (saved, assign_profiles) in imported.iter().zip(assignments) {
                if !assign_profiles.is_empty() {
                    profs.set_many(&assign_profiles, "proxy_id", json!(string(saved, "id")))?;
                }
            }
        }

        self.store.log("INFO", &format!("Imported {} proxies", imported.len()), "")?;
        for warning in &warnings {
            self.store.log("WARNING", warning, "")?;
        }
        Ok((imported, warnings))
    }

    pub fn delete(&self, id: &str, profiles: &crate::profiles::Profiles) -> Result<()> {
        let _guard = self.store.operation.lock();
        let proxy = match self.store.get("proxies", id)? {
            Some(p) => p,
            None => return Ok(()),
        };

        let assigned_ids = self.store.list("profiles")?.iter()
            .filter(|profile| string(profile, "proxy_id") == id)
            .map(|profile| string(profile, "id").to_owned()).collect::<Vec<_>>();
        profiles.set_many(&assigned_ids, "proxy_id", json!(""))?;

        // Clean default proxy in settings only after profiles are cleanly unbound
        let mut settings = self.store.settings()?;
        if string(&settings, "default_proxy_id") == id {
            if let Some(map) = settings.as_object_mut() {
                map.insert("default_proxy_id".into(), Value::String(String::new()));
            }
            self.store.save_settings(settings)?;
        }

        self.store.delete("proxies", id)?;
        self.store.log("INFO", &format!("Deleted proxy {} ({})", id, string(&proxy, "name")), "")?;
        Ok(())
    }

    pub fn check(&self, proxy: &Value) -> Result<Value> {
        let resolved = self.resolve_proxy(proxy)?;
        let proxy_id = string(&resolved, "id").to_string();

        let mut last_check = json!({
            "ok": false,
            "latency_ms": 0,
            "ip": "",
            "country": "",
            "checked_at": utcnow(),
            "error": ""
        });

        let t0 = Instant::now();
        match self.client_for(Some(&resolved)) {
            Err(e) => {
                if let Some(map) = last_check.as_object_mut() {
                    map.insert("error".into(), Value::String(redact(&e.to_string())));
                }
            }
            Ok(client) => {
                match self.fetch_egress_ip(&client) {
                    Ok(ip) => {
                        let latency = (t0.elapsed().as_millis() as u64).max(1);
                        let mut country = String::new();
                        if let Ok(g_resp) = client.get(self.geo_url(&ip)).timeout(Duration::from_secs(8)).send() {
                            if g_resp.status().is_success() {
                                if let Ok(g_data) = g_resp.json::<Value>() {
                                    let c_code = string(&g_data, "country_code");
                                    country = if !c_code.is_empty() {
                                        c_code.to_string()
                                    } else {
                                        string(&g_data, "country").to_string()
                                    };
                                }
                            }
                        }
                        if let Some(map) = last_check.as_object_mut() {
                            map.insert("ok".into(), Value::Bool(true));
                            map.insert("latency_ms".into(), json!(latency));
                            map.insert("ip".into(), Value::String(ip));
                            map.insert("country".into(), Value::String(country));
                        }
                    }
                    Err(error) => {
                        if let Some(map) = last_check.as_object_mut() {
                            map.insert("error".into(), Value::String(redact(&format!("{error:#}"))));
                        }
                    }
                }
            }
        }

        // Persist last_check on saved proxy only when testing the stored credentials/server
        // (skip persistence when testing unsaved form edits).
        let allow_persist = proxy.get("persist").and_then(Value::as_bool).unwrap_or(true);
        if allow_persist && !proxy_id.is_empty() {
            let _guard = self.store.operation.lock();
            if let Some(mut stored) = self.store.get("proxies", &proxy_id)? {
                let matches_stored = string(&resolved, "server") == string(&stored, "server")
                    && string(&resolved, "username") == string(&stored, "username")
                    && string(&resolved, "password") == string(&stored, "password");
                if matches_stored {
                    if let Some(map) = stored.as_object_mut() {
                        map.insert("last_check".into(), last_check.clone());
                    }
                    self.store.put("proxies", stored)?;
                }
            }
        }

        let is_ok = last_check.get("ok").and_then(Value::as_bool).unwrap_or(false);
        let log_level = if is_ok { "INFO" } else { "WARNING" };
        let px_name = string(&resolved, "name");
        let msg = if is_ok {
            format!(
                "Proxy check for {}: OK ({}ms, IP: {})",
                px_name,
                last_check.get("latency_ms").unwrap_or(&json!(0)),
                string(&last_check, "ip")
            )
        } else {
            format!("Proxy check for {}: FAILED ({})", px_name, string(&last_check, "error"))
        };
        self.store.log(log_level, &msg, "")?;

        Ok(last_check)
    }

    pub fn check_all(&self) -> Result<Vec<Value>> {
        let proxies = self.store.list("proxies")?;
        let mut results = Vec::with_capacity(proxies.len());
        for px in proxies {
            let chk = self.check(&px)?;
            results.push(json!({
                "id": string(&px, "id"),
                "result": chk
            }));
        }
        Ok(results)
    }

    pub fn detect(&self, proxy: Option<&Value>) -> Result<Value> {
        let resolved = match proxy {
            Some(px) => Some(self.resolve_proxy(px)?),
            None => None,
        };
        let client = self.client_for(resolved.as_ref())?;
        // Step 1: Egress IP verification over HTTPS
        let ip = self.fetch_egress_ip(&client).map_err(|error| {
            let err_msg = redact(&format!("{error:#}"));
            let _ = self.store.log("ERROR", &err_msg, "");
            error
        })?;

        // Validate IP payload before proceeding
        if ip.is_empty() || ip.parse::<IpAddr>().is_err() {
            bail!("Egress IP detection returned invalid IP address: '{}'", redact(&ip));
        }

        // Step 2: Geolocation lookup for validated egress IP over HTTPS (no plaintext fallback)
        let data = match client.get(self.geo_url(&ip)).send()
            .and_then(|response| response.error_for_status())
            .and_then(|response| response.json::<Value>()) {
            Ok(data) => data,
            Err(error) => {
                let message = format!("Geolocation lookup failed for egress IP {}: {}", ip, redact(&error.to_string()));
                self.store.log("ERROR", &message, "")?;
                bail!("{message}");
            }
        };
        if data.get("success").and_then(Value::as_bool) != Some(true) {
            let message = format!("Geolocation lookup failed for egress IP {}: {}", ip,
                data.get("message").and_then(Value::as_str).unwrap_or("lookup unsuccessful"));
            self.store.log("ERROR", &message, "")?;
            bail!("{message}");
        }

        let country = {
            let code = string(&data, "country_code").trim();
            if !code.is_empty() {
                code.to_string()
            } else {
                string(&data, "country").trim().to_string()
            }
        };

        if country.is_empty() {
            let err_msg = "missing required country";
            self.store.log(
                "ERROR",
                &format!("Geolocation lookup failed for egress IP {}: {}", ip, err_msg),
                "",
            )?;
            bail!("Geolocation lookup failed for egress IP {}: {}", ip, err_msg);
        }

        let timezone = data.pointer("/timezone/id").and_then(Value::as_str).unwrap_or("UTC").to_owned();
        let lat = data.get("latitude").and_then(Value::as_f64).unwrap_or(0.0);
        let lon = data.get("longitude").and_then(Value::as_f64).unwrap_or(0.0);

        let locale = country_to_locale(&country);

        let loc_result = json!({
            "ip": ip,
            "country": country,
            "timezone": timezone,
            "locale": locale,
            "latitude": lat,
            "longitude": lon,
            "locked": false
        });

        self.store.log(
            "INFO",
            &format!("Detected egress location: {} ({}, {}, {})", ip, country, timezone, locale),
            "",
        )?;

        Ok(loc_result)
    }

    pub fn browser_proxy(&self, proxy: &Value) -> Result<BrowserProxy> {
        let resolved = self.resolve_proxy(proxy)?;
        if resolved.get("enabled").and_then(Value::as_bool) == Some(false) {
            bail!("Proxy '{}' is disabled", string(&resolved, "name"));
        }

        let server_str = string(&resolved, "server").trim();
        if server_str.is_empty() {
            bail!("Proxy server cannot be empty");
        }

        let parsed = url::Url::parse(server_str).map_err(|e| anyhow!("Invalid proxy server URL: {}", e))?;
        let scheme = parsed.scheme().to_ascii_lowercase();
        let host = parsed.host_str().ok_or_else(|| anyhow!("Proxy host missing"))?;
        let port = parsed.port_or_known_default().ok_or_else(|| anyhow!("Proxy port missing"))?;

        let username = string(&resolved, "username").to_string();
        let password = if username.is_empty() { String::new() } else { string(&resolved, "password").to_string() };
        let has_auth = !username.is_empty() || !password.is_empty();

        let is_socks = scheme == "socks5" || scheme == "socks5h";
        let is_https = scheme == "https";

        if has_auth || is_https {
            // Authenticated proxy or HTTPS proxy: start loopback HTTP CONNECT bridge to avoid Firefox auth popups and handle TLS to proxy
            let upstream_protocol = if is_socks {
                UpstreamProtocol::Socks5
            } else if is_https {
                UpstreamProtocol::Https
            } else {
                UpstreamProtocol::Http
            };

            let bridge_config = BridgeConfig {
                upstream_protocol,
                upstream_host: host.to_string(),
                upstream_port: port,
                username: if username.is_empty() { None } else { Some(username) },
                password: if password.is_empty() { None } else { Some(password) },
                #[cfg(test)]
                root_store: None,
            };

            let bridge = ProxyBridge::start(bridge_config)?;
            let local_port = bridge.port();

            let prefs = json!({
                "network.proxy.type": 1,
                "network.proxy.http": "127.0.0.1",
                "network.proxy.http_port": local_port,
                "network.proxy.ssl": "127.0.0.1",
                "network.proxy.ssl_port": local_port,
                "network.proxy.share_proxy_settings": true,
                "network.proxy.socks": "",
                "network.proxy.socks_port": 0,
                "network.proxy.socks_version": 5,
                "network.proxy.socks_remote_dns": true,
                "network.proxy.no_proxies_on": ""
            });

            Ok(BrowserProxy {
                prefs,
                bridge: Some(bridge),
            })
        } else if is_socks {
            // Unauthenticated SOCKS5 proxy: native Firefox prefs directly
            let prefs = json!({
                "network.proxy.type": 1,
                "network.proxy.http": "",
                "network.proxy.http_port": 0,
                "network.proxy.ssl": "",
                "network.proxy.ssl_port": 0,
                "network.proxy.share_proxy_settings": false,
                "network.proxy.socks": host,
                "network.proxy.socks_port": port,
                "network.proxy.socks_version": 5,
                "network.proxy.socks_remote_dns": true,
                "network.proxy.no_proxies_on": ""
            });

            Ok(BrowserProxy { prefs, bridge: None })
        } else {
            // Unauthenticated HTTP proxy: native Firefox prefs directly
            let prefs = json!({
                "network.proxy.type": 1,
                "network.proxy.http": host,
                "network.proxy.http_port": port,
                "network.proxy.ssl": host,
                "network.proxy.ssl_port": port,
                "network.proxy.share_proxy_settings": true,
                "network.proxy.socks": "",
                "network.proxy.socks_port": 0,
                "network.proxy.socks_version": 5,
                "network.proxy.socks_remote_dns": true,
                "network.proxy.no_proxies_on": ""
            });

            Ok(BrowserProxy { prefs, bridge: None })
        }
    }

    pub fn browser_proxy_for_camouwolf(&self, proxy: &Value) -> Result<CamouwolfProxy> {
        let resolved = self.resolve_proxy(proxy)?;
        if resolved.get("enabled").and_then(Value::as_bool) == Some(false) {
            bail!("Proxy '{}' is disabled", string(&resolved, "name"));
        }

        let server_str = string(&resolved, "server").trim();
        if server_str.is_empty() {
            bail!("Proxy server cannot be empty");
        }

        let parsed =
            url::Url::parse(server_str).map_err(|e| anyhow!("Invalid proxy server URL: {}", e))?;
        let scheme = parsed.scheme().to_ascii_lowercase();
        let host = parsed.host_str().ok_or_else(|| anyhow!("Proxy host missing"))?;
        let port = parsed
            .port_or_known_default()
            .ok_or_else(|| anyhow!("Proxy port missing"))?;

        let username = string(&resolved, "username").to_string();
        let password = if username.is_empty() {
            String::new()
        } else {
            string(&resolved, "password").to_string()
        };
        let has_auth = !username.is_empty() || !password.is_empty();
        let canonical_host_port = format_host_port(host, port);

        let is_socks = scheme == "socks5" || scheme == "socks5h";
        let is_https = scheme == "https";

        if is_socks {
            // Camouwolf handles SOCKS5 auth via proxy:socks5Credentials and relays UDP for WebRTC
            let socks5_credentials = if has_auth {
                Some((canonical_host_port.clone(), username, password))
            } else {
                None
            };
            Ok(CamouwolfProxy {
                proxy_server: format!("socks5://{canonical_host_port}"),
                socks5_credentials,
                bridge: None,
                disable_non_proxied_udp: false,
            })
        } else if has_auth || is_https {
            let bridge_config = BridgeConfig {
                upstream_protocol: if is_https {
                    UpstreamProtocol::Https
                } else {
                    UpstreamProtocol::Http
                },
                upstream_host: host.to_string(),
                upstream_port: port,
                username: if username.is_empty() { None } else { Some(username) },
                password: if password.is_empty() { None } else { Some(password) },
                #[cfg(test)]
                root_store: None,
            };
            let bridge = ProxyBridge::start(bridge_config)?;
            let local_port = bridge.port();
            Ok(CamouwolfProxy {
                proxy_server: format!("http://127.0.0.1:{local_port}"),
                socks5_credentials: None,
                bridge: Some(bridge),
                disable_non_proxied_udp: true,
            })
        } else {
            Ok(CamouwolfProxy {
                proxy_server: format!("http://{canonical_host_port}"),
                socks5_credentials: None,
                bridge: None,
                disable_non_proxied_udp: true,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_proxy_line_all_formats() {
        // Percent-encoded URL credentials
        let res1 = parse_proxy_line("http://user%40name:pass%2Fword%3Aextra@127.0.0.1:8123").unwrap();
        assert_eq!(res1["server"], "http://127.0.0.1:8123");
        assert_eq!(res1["username"], "user@name");
        assert_eq!(res1["password"], "pass/word:extra");
        assert_eq!(to_proxy_url(&res1).unwrap(), "http://user%40name:pass%2Fword%3Aextra@127.0.0.1:8123");

        // user:pass@host:port
        let res2 = parse_proxy_line("user:secret@192.168.1.1:8080").unwrap();
        assert_eq!(res2["server"], "http://192.168.1.1:8080");
        assert_eq!(res2["username"], "user");
        assert_eq!(res2["password"], "secret");

        // host:port:user:pass
        let res3 = parse_proxy_line("127.0.0.1:9000:alice:bobpass").unwrap();
        assert_eq!(res3["server"], "http://127.0.0.1:9000");
        assert_eq!(res3["username"], "alice");
        assert_eq!(res3["password"], "bobpass");

        // user:pass:host:port
        let res4 = parse_proxy_line("admin:123456:10.0.0.1:3128").unwrap();
        assert_eq!(res4["server"], "http://10.0.0.1:3128");
        assert_eq!(res4["username"], "admin");
        assert_eq!(res4["password"], "123456");

        // host:port
        let res5 = parse_proxy_line("10.0.0.5:8888").unwrap();
        assert_eq!(res5["server"], "http://10.0.0.5:8888");
        assert_eq!(res5["username"], "");
        assert_eq!(res5["password"], "");

        // IPv6 bracketed
        let res6 = parse_proxy_line("http://[::1]:9000").unwrap();
        assert_eq!(res6["server"], "http://[::1]:9000");

        // SOCKS5 scheme
        let res7 = parse_proxy_line("socks5://user:pass@127.0.0.1:1080").unwrap();
        assert_eq!(res7["server"], "socks5://127.0.0.1:1080");
        assert_eq!(res7["username"], "user");
        assert_eq!(res7["password"], "pass");
        // to_proxy_url maps socks5 to socks5h for remote DNS
        assert_eq!(to_proxy_url(&res7).unwrap(), "socks5h://user:pass@127.0.0.1:1080");
    }

    #[test]
    fn default_http_ports_survive_import_save_and_browser_configuration() {
        let temp = tempfile::tempdir().unwrap();
        let net = Network::new(Arc::new(Store::open(temp.path()).unwrap()));
        for server in ["http://127.0.0.1:80", "https://127.0.0.1:443"] {
            let imported = parse_proxy_line(server).unwrap();
            let saved = net.save(imported).unwrap();
            assert_eq!(to_proxy_url(&saved).unwrap(),server);
            assert!(net.browser_proxy(&saved).is_ok());
        }
        assert!(parse_proxy_line("socks5://127.0.0.1").is_err());
    }

    #[test]
    fn cleared_username_does_not_test_using_saved_authentication() {
        use std::{io::{BufRead, BufReader, Write}, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server = format!("http://127.0.0.1:{}",listener.local_addr().unwrap().port());
        let capture = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" { break; }
                headers.push_str(&line);
            }
            stream.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            headers
        });
        let temp = tempfile::tempdir().unwrap();
        let net = Network::new(Arc::new(Store::open(temp.path()).unwrap()));
        let saved = net.save(json!({"server":server,"username":"stored-user","password":"secret"})).unwrap();
        let checked = net.check(&json!({"id":saved["id"],"username":""})).unwrap();
        assert_eq!(checked["ok"],false);
        assert!(!capture.join().unwrap().to_ascii_lowercase().contains("proxy-authorization:"));
    }

    #[test]
    fn test_parse_proxy_line_invalid_scheme() {
        assert!(parse_proxy_line("ftp://127.0.0.1:21").is_err());
        assert!(parse_proxy_line("").is_err());
        assert!(parse_proxy_line("invalid-format-without-port").is_err());
    }

    #[test]
    fn test_summary_redacts_password_and_sets_flags() {
        let px = json!({
            "id": "px1",
            "name": "Live Proxy",
            "server": "http://127.0.0.1:8080",
            "username": "tester",
            "password": "super-secret-password",
            "enabled": true
        });

        let sum = summary(&px);
        assert!(sum.get("password").is_none());
        assert_eq!(sum["username"], "tester");
        assert_eq!(sum["has_password"], true);
        assert_eq!(sum["has_credentials"], true);

        // Proxy without password
        let px_no_pass = json!({
            "id": "px2",
            "server": "http://127.0.0.1:8080",
            "username": "",
            "password": ""
        });
        let sum2 = summary(&px_no_pass);
        assert_eq!(sum2["has_password"], false);
        assert_eq!(sum2["has_credentials"], false);
    }

    #[test]
    fn test_disabled_proxy_fails_closed() {
        let disabled = json!({
            "id": "disabled-1",
            "name": "Off",
            "server": "http://127.0.0.1:8080",
            "enabled": false
        });

        let client_res = client_for(Some(&disabled));
        assert!(client_res.is_err());
    }

    #[test]
    fn test_country_to_locale_mapping() {
        assert_eq!(country_to_locale("VN"), "vi-VN");
        assert_eq!(country_to_locale("US"), "en-US");
        assert_eq!(country_to_locale("JP"), "ja-JP");
        assert_eq!(country_to_locale("DE"), "de-DE");
        assert_eq!(country_to_locale("FR"), "fr-FR");
        assert_eq!(country_to_locale("ZZ"), "en-ZZ");
        assert_eq!(country_to_locale(""), "en-US");
    }

    #[test]
    fn test_network_save_credential_preservation_and_import() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(temp.path()).unwrap());
        let net = Network::new(store.clone());

        // Save initial proxy
        let p1 = net
            .save(json!({
                "name": "Proxy 1",
                "server": "http://127.0.0.1:8080",
                "username": "user1",
                "password": "initial-secret"
            }))
            .unwrap();
        let id = string(&p1, "id").to_string();
        assert_eq!(p1["username"], "user1");
        assert_eq!(p1["password"], "initial-secret");

        // Edit without password field preserves existing password
        let p1_edit = net
            .save(json!({
                "id": id,
                "name": "Proxy 1 Renamed"
            }))
            .unwrap();
        assert_eq!(p1_edit["name"], "Proxy 1 Renamed");
        assert_eq!(p1_edit["password"], "initial-secret");

        // Explicit clear password
        let p1_cleared = net
            .save(json!({
                "id": id,
                "password": ""
            }))
            .unwrap();
        assert_eq!(p1_cleared["password"], "");

        // Import text with one invalid line does not commit anything
        let err_import = net.import_text("127.0.0.1:8080\nftp://127.0.0.1:21");
        assert!(err_import.is_err());

        // Valid import
        let imported = net
            .import_text("127.0.0.1:9090:admin:pass\nsocks5://127.0.0.1:1080")
            .unwrap();
        assert_eq!(imported.len(), 2);
    }


    #[test]
    fn test_client_for_empty_server_fails_closed() {
        assert!(client_for(Some(&json!({"server": ""}))).is_err());
        assert!(client_for(Some(&json!({}))).is_err());
        assert!(client_for(None).is_ok());
    }

    #[test]
    fn saved_proxy_credentials_preserve_omissions_and_clear_explicit_fields() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(temp.path()).unwrap());
        let net = Network::new(store);

        let saved = net
            .save(json!({
                "server": "http://127.0.0.1:8080",
                "username": "saved-user",
                "password": "saved-pass"
            }))
            .unwrap();
        let id = string(&saved, "id");

        // Resolving with only id recovers server and credentials
        let res1 = net.resolve_proxy(&json!({ "id": id })).unwrap();
        assert_eq!(res1["server"], "http://127.0.0.1:8080");
        assert_eq!(res1["username"], "saved-user");
        assert_eq!(res1["password"], "saved-pass");
        assert_eq!(to_proxy_url(&res1).unwrap(), "http://saved-user:saved-pass@127.0.0.1:8080");

        // Explicit empty username stays cleared
        let res2 = net.resolve_proxy(&json!({ "id": id, "username": "" })).unwrap();
        assert_eq!(res2["username"], "");
        assert_eq!(res2["password"], "saved-pass");
        assert_eq!(to_proxy_url(&res2).unwrap(), "http://127.0.0.1:8080");
        assert!(net.browser_proxy(&res2).unwrap().bridge.is_none());

        // Explicit empty password stays cleared
        let res3 = net.resolve_proxy(&json!({ "id": id, "password": "" })).unwrap();
        assert_eq!(res3["username"], "saved-user");
        assert_eq!(res3["password"], "");
        assert_eq!(to_proxy_url(&res3).unwrap(), "http://saved-user@127.0.0.1:8080");
    }

    #[test]
    fn test_normalization_bare_host_port_and_embedded_credentials() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(temp.path()).unwrap());
        let net = Network::new(store);

        // Bare host:port normalization
        let norm_bare = net.resolve_proxy(&json!({ "server": "127.0.0.1:9090" })).unwrap();
        assert_eq!(norm_bare["server"], "http://127.0.0.1:9090");
        assert_eq!(to_proxy_url(&json!({ "server": "127.0.0.1:9090" })).unwrap(), "http://127.0.0.1:9090");

        let embedded = json!({"server": "http://alice:secret@127.0.0.1:9090"});
        let saved = net.save(embedded.clone()).unwrap();
        assert_eq!(saved["server"], "http://127.0.0.1:9090");
        assert_eq!(saved["username"], "alice");
        assert_eq!(saved["password"], "secret");
        assert_eq!(to_proxy_url(&embedded).unwrap(), to_proxy_url(&saved).unwrap());
        let cleared = json!({"server": "http://alice:secret@127.0.0.1:9090", "username": "", "password": ""});
        let saved_clear = net.save(cleared.clone()).unwrap();
        assert_eq!(saved_clear["username"], "");
        assert_eq!(saved_clear["password"], "");
        assert_eq!(to_proxy_url(&cleared).unwrap(), "http://127.0.0.1:9090");
        assert_eq!(to_proxy_url(&cleared).unwrap(), to_proxy_url(&saved_clear).unwrap());

    }
    #[test]
    fn import_skips_duplicate_server_and_credentials() {
        let root = tempfile::tempdir().unwrap();
        let backend = crate::backend::Backend::open(root.path().to_owned()).unwrap();
        let (rows, warnings) = backend
            .network
            .import_content(
                "socks5://u:p@127.0.0.1:1080\nsocks5://u:p@127.0.0.1:1080\nsocks5://u:p@127.0.0.1:1081",
                false,
                None,
            )
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(warnings.len(), 1);
        assert_eq!(backend.store.list("proxies").unwrap().len(), 2);

        // Same endpoint again (pasted twice or a later import) adds nothing.
        let (rows, warnings) = backend
            .network
            .import_content("socks5://u:p@127.0.0.1:1080", false, None)
            .unwrap();
        assert!(rows.is_empty());
        assert_eq!(warnings.len(), 1);
        assert_eq!(backend.store.list("proxies").unwrap().len(), 2);
    }

    #[test]
    fn egress_probe_falls_back_to_next_endpoint_and_accepts_ipv6() {
        use std::{io::{BufRead, BufReader, Write}, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let body = r#"{"ip":"2a09:bac1:7a80:10::23:434"}"#;
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                let _ = stream.flush();
            }
        });
        let root = tempfile::tempdir().unwrap();
        let mut net = Network::new(Arc::new(Store::open(root.path()).unwrap()));
        net.egress_url_list = Some(vec![
            "http://127.0.0.1:1/refused".to_string(),
            format!("http://127.0.0.1:{port}/ipv6"),
        ]);
        let client = net.client_for(None).unwrap();
        assert_eq!(net.fetch_egress_ip(&client).unwrap(), "2a09:bac1:7a80:10::23:434");
        handle.join().unwrap();
    }

    #[test]
    fn check_all_continues_when_proxy_returns_invalid_or_missing_ip() {
        use std::{io::{BufRead, BufReader, Write}, net::TcpListener};

        fn spawn_mock(body: &'static str) -> (String, std::thread::JoinHandle<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let server = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
            let handle = std::thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    drop(listener);
                    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                    }
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                }
            });
            (server, handle)
        }

        let (srv1, h1) = spawn_mock(r#"{"ip":"http://user:secret@not-an-ip"}"#);
        let (srv2, h2) = spawn_mock(r#"{"other":"missing-ip"}"#);
        let (srv3, h3) = spawn_mock(r#"{"ip":"198.51.100.42"}"#);

        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(temp.path()).unwrap());
        let mut net = Network::new(store.clone());
        net.egress_url = Some("http://egress.local/".into());

        let p1 = net.save(json!({"name": "Proxy 1", "server": srv1})).unwrap();
        let p2 = net.save(json!({"name": "Proxy 2", "server": srv2})).unwrap();
        let p3 = net.save(json!({"name": "Proxy 3", "server": srv3})).unwrap();

        let id1 = string(&p1, "id").to_string();
        let id2 = string(&p2, "id").to_string();
        let id3 = string(&p3, "id").to_string();

        let results = net.check_all().unwrap();
        assert_eq!(results.len(), 3);

        // Proxy 1 (invalid IP with credentials redacted)
        assert_eq!(results[0]["id"], id1);
        assert_eq!(results[0]["result"]["ok"], false);
        let err1 = string(&results[0]["result"], "error");
        assert!(err1.contains("invalid IP address"));
        assert!(!err1.contains("secret"));
        assert!(err1.contains("***"));

        // Proxy 2 (missing IP)
        assert_eq!(results[1]["id"], id2);
        assert_eq!(results[1]["result"]["ok"], false);
        let err2 = string(&results[1]["result"], "error");
        assert!(err2.contains("missing IP address"));

        // Proxy 3 (valid IP unaffected)
        assert_eq!(results[2]["id"], id3);
        assert_eq!(results[2]["result"]["ok"], true);
        assert_eq!(results[2]["result"]["ip"], "198.51.100.42");

        // Verify persistence in store for all entries
        let stored1 = net.store.get("proxies", &id1).unwrap().unwrap();
        assert_eq!(stored1["last_check"]["ok"], false);
        assert!(string(&stored1["last_check"], "error").contains("invalid IP address"));

        let stored2 = net.store.get("proxies", &id2).unwrap().unwrap();
        assert_eq!(stored2["last_check"]["ok"], false);
        assert!(string(&stored2["last_check"], "error").contains("missing IP address"));

        let stored3 = net.store.get("proxies", &id3).unwrap().unwrap();
        assert_eq!(stored3["last_check"]["ok"], true);
        assert_eq!(stored3["last_check"]["ip"], "198.51.100.42");

        h1.join().unwrap();
        h2.join().unwrap();
        h3.join().unwrap();

        // Direct check on a single proxy also returns ok: false instead of Err
        let (srv_single, h_single) = spawn_mock(r#"{"ip":"invalid-single"}"#);
        let p_single = net.save(json!({"name": "Proxy Single", "server": srv_single})).unwrap();
        let chk_single = net.check(&p_single).unwrap();
        assert_eq!(chk_single["ok"], false);
        assert!(string(&chk_single, "error").contains("invalid IP address"));
        h_single.join().unwrap();
    }

    #[test]
    fn detect_valid_geo_flow_and_proxy_routing() {
        use std::{
            io::{BufRead, BufReader, Write},
            net::TcpListener,
            sync::atomic::{AtomicUsize, Ordering},
        };

        let server_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server_port = server_listener.local_addr().unwrap().port();
        let server_handle = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = server_listener.accept() {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut req_line = String::new();
                    let _ = reader.read_line(&mut req_line);
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                    }
                    let body = if req_line.contains("/egress") {
                        r#"{"ip":"203.0.113.88"}"#
                    } else if req_line.contains("/geo") {
                        r#"{"success":true,"country_code":"JP","timezone":{"id":"Asia/Tokyo"},"latitude":35.68,"longitude":139.76}"#
                    } else {
                        r#"{}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes());
                }
            }
        });

        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(temp.path()).unwrap());
        let mut net = Network::new(store.clone());
        net.egress_url = Some(format!("http://127.0.0.1:{}/egress", server_port));
        net.geo_url = Some(format!("http://127.0.0.1:{}/geo", server_port));

        let direct = net.detect(None).unwrap();
        assert_eq!(direct["ip"], "203.0.113.88");
        assert_eq!(direct["country"], "JP");
        assert_eq!(direct["timezone"], "Asia/Tokyo");
        assert_eq!(direct["locale"], "ja-JP");
        assert_eq!(direct["latitude"], 35.68);
        assert_eq!(direct["longitude"], 139.76);
        assert_eq!(direct["locked"], false);

        let proxy_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let proxy_requests = Arc::new(AtomicUsize::new(0));
        let proxy_req_clone = Arc::clone(&proxy_requests);
        let proxy_handle = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut client_stream, _)) = proxy_listener.accept() {
                    proxy_req_clone.fetch_add(1, Ordering::SeqCst);
                    let mut reader = BufReader::new(client_stream.try_clone().unwrap());
                    let mut req_line = String::new();
                    let _ = reader.read_line(&mut req_line);
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                    }
                    let body = if req_line.contains("/egress") {
                        r#"{"ip":"203.0.113.88"}"#
                    } else {
                        r#"{"success":true,"country_code":"JP","timezone":{"id":"Asia/Tokyo"},"latitude":35.68,"longitude":139.76}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = client_stream.write_all(resp.as_bytes());
                }
            }
        });

        let px = json!({
            "name": "Test Proxy",
            "server": format!("http://127.0.0.1:{}", proxy_port),
            "enabled": true
        });
        let proxied = net.detect(Some(&px)).unwrap();
        assert_eq!(proxied["ip"], "203.0.113.88");
        assert_eq!(proxied["country"], "JP");
        assert_eq!(proxy_requests.load(Ordering::SeqCst), 2, "Proxy must route both egress and geo requests");

        server_handle.join().unwrap();
        proxy_handle.join().unwrap();
    }

    #[test]
    fn detect_fails_without_plaintext_fallback_on_geo_errors() {
        use std::{io::{BufRead, BufReader, Write}, net::TcpListener,
            sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};

        for (geo_url, status, body) in [
            ("https://geo.invalid", "502 Bad Gateway", ""),
            ("http://geo.invalid", "500 Internal Server Error", ""),
            ("http://geo.invalid", "200 OK", r#"{"success":false,"message":"rate limit exceeded"}"#),
            ("http://geo.invalid", "200 OK", r#"{"success":true,"country_code":""}"#),
            ("http://geo.invalid", "200 OK", r#"{"country_code":"JP"}"#),
            ("http://geo.invalid", "200 OK", "invalid JSON"),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).unwrap();
            let stopped = Arc::new(AtomicBool::new(false));
            let primary_seen = Arc::new(AtomicBool::new(false));
            let fallback_seen = Arc::new(AtomicBool::new(false));
            let (stop, primary, fallback) = (stopped.clone(), primary_seen.clone(), fallback_seen.clone());
            let server = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(20);
                while !stop.load(Ordering::Acquire) && Instant::now() < deadline {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            stream.set_nonblocking(false).unwrap();
                            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                            stream.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
                            let mut reader = BufReader::new(stream.try_clone().unwrap());
                            let mut request = String::new();
                            reader.read_line(&mut request).unwrap();
                            loop {
                                let mut line = String::new();
                                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" { break; }
                            }
                            let (response_status, response_body) = if request.contains("egress.invalid") {
                                ("200 OK", r#"{"ip":"203.0.113.99"}"#)
                            } else if request.contains("ip-api.com") {
                                fallback.store(true, Ordering::Release);
                                ("200 OK", r#"{"status":"success","countryCode":"JP","timezone":"Asia/Tokyo","lat":35.68,"lon":139.76}"#)
                            } else {
                                primary.store(true, Ordering::Release);
                                (status, body)
                            };
                            write!(stream, "HTTP/1.1 {response_status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}", response_body.len()).unwrap();
                        },
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(5)),
                        Err(error) => panic!("Local GeoIP proxy failed: {error}"),
                    }
                }
            });
            let root = tempfile::tempdir().unwrap();
            let store = Arc::new(Store::open(root.path()).unwrap());
            let mut network = Network::new(store);
            network.egress_url = Some("http://egress.invalid/".into());
            network.geo_url = Some(geo_url.into());
            let result = network.detect(Some(&json!({"server": format!("http://127.0.0.1:{port}")})));
            stopped.store(true, Ordering::Release);
            server.join().unwrap();
            assert!(primary_seen.load(Ordering::Acquire), "Primary lookup was not exercised");
            assert!(!fallback_seen.load(Ordering::Acquire), "Geolocation downgraded to plaintext fallback");
            assert!(result.is_err(), "Invalid geolocation accepted: {result:?}");
        }
    }

    #[test]
    fn import_file_json_and_text_dedupes_by_id_without_matching_name() {
        let root = tempfile::tempdir().unwrap();
        let backend = crate::backend::Backend::open(root.path().to_owned()).unwrap();
        let p1 = backend.profiles.create(json!({
            "name": "WarpProfile1",
            "os": "windows",
            "proxy_id": "",
            "location": {"locked": true},
            "fingerprint_meta": {"use_preset": false}
        })).unwrap();
        let pid1 = string(&p1, "id").to_owned();

        // Manual proxy with same display name "WARP #01" must NEVER be overwritten
        let manual = backend.network.save(json!({
            "name": "WARP #01",
            "server": "socks5://127.0.0.1:1080"
        })).unwrap();

        let cfg_path = root.path().join("proxy.config");
        fs::write(&cfg_path, serde_json::to_string_pretty(&json!([
            {
                "id": "warp_slot_01",
                "name": "WARP #01",
                "server": "socks5://127.0.0.1:40001",
                "profile_id": pid1
            }
        ])).unwrap()).unwrap();

        let (imported1, _) = backend.network.import_file(&cfg_path, &backend.profiles).unwrap();
        assert_eq!(imported1.len(), 1);
        let warp_id = string(&imported1[0], "id").to_owned();
        assert_eq!(warp_id.len(), 32);
        assert_ne!(warp_id, string(&manual, "id"));
        assert_eq!(backend.store.get("proxies", string(&manual, "id")).unwrap().unwrap()["server"], "socks5://127.0.0.1:1080");
        assert_eq!(backend.profiles.get(&pid1).unwrap()["proxy_id"], warp_id);

        // Updating server port for same id updates in place without duplicating
        fs::write(&cfg_path, serde_json::to_string_pretty(&json!([
            {
                "id": "warp_slot_01",
                "name": "WARP #01",
                "server": "socks5://127.0.0.1:40099"
            }
        ])).unwrap()).unwrap();
        let (imported2, _) = backend.network.import_file(&cfg_path, &backend.profiles).unwrap();
        assert_eq!(string(&imported2[0], "id"), warp_id);
        assert_eq!(imported2[0]["server"], "socks5://127.0.0.1:40099");
        assert_eq!(backend.store.list("proxies").unwrap().len(), 2);

        // A stale profile id must not block the rest of the file.
        fs::write(&cfg_path, serde_json::to_string_pretty(&json!([
            {"id": "warp_slot_02", "server": "socks5://127.0.0.1:40002", "profile_id": "00000000000000000000000000000000"},
            {"id": "warp_slot_03", "server": "socks5://127.0.0.1:40003"}
        ])).unwrap()).unwrap();
        let (imported3, warnings3) = backend.network.import_file(&cfg_path, &backend.profiles).unwrap();
        assert_eq!(imported3.len(), 2);
        assert_eq!(warnings3.len(), 1);
        assert_eq!(backend.store.list("proxies").unwrap().len(), 4);
    }

    #[test]
    fn test_browser_proxy_for_camouwolf_modes() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(root.path()).unwrap());
        let network = Network::new(store);

        let socks = json!({
            "name": "S5",
            "server": "socks5://127.0.0.1:1080",
            "username": "alice",
            "password": "secret",
            "enabled": true
        });
        let cw_socks = network.browser_proxy_for_camouwolf(&socks).unwrap();
        assert_eq!(cw_socks.proxy_server, "socks5://127.0.0.1:1080");
        assert_eq!(
            cw_socks.socks5_credentials,
            Some(("127.0.0.1:1080".to_owned(), "alice".to_owned(), "secret".to_owned()))
        );
        assert!(cw_socks.bridge.is_none());

        let http_auth = json!({
            "name": "HTTPAuth",
            "server": "http://127.0.0.1:8080",
            "username": "bob",
            "password": "pw",
            "enabled": true
        });
        let cw_http = network.browser_proxy_for_camouwolf(&http_auth).unwrap();
        assert!(cw_http.proxy_server.starts_with("http://127.0.0.1:"));
        assert!(cw_http.socks5_credentials.is_none());
        assert!(cw_http.bridge.is_some());
        assert!(cw_http.disable_non_proxied_udp);
    }

    #[test]
    fn test_keyless_import_preserves_distinct_passwords() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(root.path()).unwrap());
        let network = Network::new(store);

        let (rows, _) = network
            .import_content(
                "http://user1:passA@10.0.0.1:8080\nhttp://user1:passB@10.0.0.1:8080\nhttp://user1:passA@10.0.0.1:8080\n",
                false,
                None,
            )
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_ne!(rows[0]["password"], rows[1]["password"]);
    }
}
