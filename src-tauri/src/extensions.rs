use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

use crate::{
    engine::{
        clean_display_path, engine_of, engine_title, normalize_engine, ENGINE_CAMOUCAT,
        ENGINE_CAMOUWOLF,
    },
    files::{copy_tree, copy_tree_filtered, extract_zip, reject_link},
    runtime::Runtime,
    store::{new_id, safe_component, string, Store},
};

const MAX_EXTENSION_ARCHIVE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_EXTENSION_FILE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
const MAX_PREFS_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SYNC_DATA_BYTES: u64 = 512 * 1024 * 1024;

const FIREFOX_STORAGE_TIERS: &[&str] = &["default", "permanent", "temporary"];
const FIREFOX_UUIDS_PREF: &str = "extensions.webextensions.uuids";

pub struct Extensions {
    store: Arc<Store>,
    runtime: Arc<Runtime>,
}

/// Extract a Gecko extension ID from `manifest.json` (`browser_specific_settings.gecko.id` or legacy `applications.gecko.id`).
pub fn manifest_gecko_id(manifest: &Value) -> Option<&str> {
    manifest
        .pointer("/browser_specific_settings/gecko/id")
        .and_then(Value::as_str)
        .or_else(|| manifest.pointer("/applications/gecko/id").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Compute a stable Chromium extension ID (32 chars `a`..=`p`) from the base64 `"key"` field in `manifest.json`, if present.
pub fn manifest_chromium_key_id(manifest: &Value) -> Option<String> {
    let key_raw = manifest.get("key").and_then(Value::as_str)?.trim();
    if key_raw.is_empty() {
        return None;
    }
    let compact: String = key_raw.chars().filter(|c| !c.is_whitespace()).collect();
    let decoded = BASE64.decode(compact).ok()?;
    if decoded.is_empty() {
        return None;
    }
    Some(chromium_id_from_sha256(&Sha256::digest(&decoded)))
}

fn chromium_id_from_sha256(digest: &[u8]) -> String {
    let mut out = String::with_capacity(32);
    for &b in digest.iter().take(16) {
        out.push((b'a' + (b >> 4)) as char);
        out.push((b'a' + (b & 0x0f)) as char);
    }
    out
}

/// Compute Chromium's deterministic unpacked extension ID for a directory path (`crx_file::id_util::GenerateIdForPath`).
fn chromium_id_for_path(dir: &Path) -> Option<String> {
    let canon = dir.canonicalize().ok()?;
    let clean = clean_display_path(&canon);
    #[cfg(windows)]
    let bytes: Vec<u8> = {
        let mut s = clean.replace('/', "\\");
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        // Chromium uppercases Windows drive letters in MakeAbsoluteFilePath before hashing UTF-16LE bytes.
        let mut chars: Vec<char> = s.chars().collect();
        if chars.len() >= 2 && chars[1] == ':' && chars[0].is_ascii_lowercase() {
            chars[0] = chars[0].to_ascii_uppercase();
        }
        let normalized: String = chars.into_iter().collect();
        normalized
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect()
    };
    #[cfg(not(windows))]
    let bytes: Vec<u8> = {
        let mut s = clean;
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s.into_bytes()
    };
    Some(chromium_id_from_sha256(&Sha256::digest(&bytes)))
}

fn is_valid_chromium_ext_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

fn is_safe_uuid(uuid: &str) -> bool {
    !uuid.is_empty()
        && uuid.len() <= 128
        && uuid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn is_safe_gecko_filename(gecko_id: &str) -> bool {
    if gecko_id.is_empty()
        || gecko_id.len() > 255
        || gecko_id.starts_with('.')
        || gecko_id.ends_with(['.', ' '])
        || gecko_id.contains("..")
    {
        return false;
    }
    if gecko_id
        .chars()
        .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
    {
        return false;
    }
    let base = gecko_id.split('.').next().unwrap_or("").to_ascii_uppercase();
    ![
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&base.as_str())
}

fn normalize_path_key(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| trimmed.strip_prefix(r"\\?\").map(str::to_owned))
        .unwrap_or_else(|| trimmed.to_owned());
    let mut normalized = stripped.replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }
    #[cfg(windows)]
    {
        normalized = normalized.to_ascii_lowercase();
    }
    normalized
}

fn is_leveldb_lock_file(name: &str) -> bool {
    name.eq_ignore_ascii_case("lock")
}

/// Resolve `__MSG_key__` localized strings from `_locales/<locale>/messages.json`.
pub fn resolve_manifest_display_name(root: &Path, manifest: &Value) -> String {
    let raw_name = manifest
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if let Some(msg_key) = raw_name
        .strip_prefix("__MSG_")
        .and_then(|rest| rest.strip_suffix("__"))
        .filter(|k| !k.is_empty())
    {
        let mut locale_candidates: Vec<String> = Vec::new();
        if let Some(def) = manifest
            .get("default_locale")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            locale_candidates.push(def.to_owned());
            if def.contains('-') {
                locale_candidates.push(def.replace('-', "_"));
            }
        }
        for fallback in ["en", "en_US", "en-US"] {
            if !locale_candidates
                .iter()
                .any(|c| c.eq_ignore_ascii_case(fallback))
            {
                locale_candidates.push(fallback.to_owned());
            }
        }

        let locales_dir = root.join("_locales");
        if locales_dir.is_dir() && reject_link(&locales_dir).is_ok() {
            for loc in locale_candidates {
                if safe_component(&loc).is_err() {
                    continue;
                }
                let msg_file = locales_dir.join(&loc).join("messages.json");
                if !msg_file.is_file() || reject_link(&msg_file).is_err() {
                    continue;
                }
                if fs::metadata(&msg_file)
                    .map(|m| m.len() <= MAX_MANIFEST_BYTES)
                    .unwrap_or(false)
                {
                    if let Ok(raw_text) = fs::read_to_string(&msg_file) {
                        let clean_text = raw_text.trim_start_matches('\u{feff}');
                        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(clean_text) {
                            let found = map
                                .get(msg_key)
                                .or_else(|| {
                                    map.iter()
                                        .find(|(k, _)| k.eq_ignore_ascii_case(msg_key))
                                        .map(|(_, v)| v)
                                })
                                .and_then(|entry| entry.get("message"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty());
                            if let Some(localized) = found {
                                return localized.to_owned();
                            }
                        }
                    }
                }
            }
        }
    }
    if !raw_name.is_empty() {
        raw_name.to_owned()
    } else if let Some(gid) = manifest_gecko_id(manifest) {
        gid.to_owned()
    } else {
        "Extension".to_owned()
    }
}

/// Extract an extension from a directory, `.zip`, `.xpi`, or Chromium `.crx` (CRX2/CRX3) file.
/// Strips Chrome Web Store `_metadata` and macOS `__MACOSX` folders for Camouwolf compatibility.
pub fn unpack_extension_source(
    source: &Path,
    stage_dir: &Path,
    engine: &str,
) -> Result<PathBuf> {
    reject_link(source)?;
    let unpacked = stage_dir.join("unpacked");
    if source.is_file() {
        let ext_lower = source
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();

        let mut file = fs::File::open(source)
            .with_context(|| format!("Không mở được tệp tiện ích '{}'", source.display()))?;
        let file_len = file.metadata()?.len();
        let mut header = [0u8; 16];
        let header_read = file.read(&mut header)?;
        let is_crx = header_read >= 12 && &header[0..4] == b"Cr24";

        if engine == ENGINE_CAMOUCAT && (ext_lower == "crx" || is_crx) {
            bail!("Tệp .crx chỉ dành cho Camouwolf (Chromium). Hãy chọn tệp .xpi/.zip hoặc thư mục tiện ích Firefox cho Camoucat.");
        }
        if engine == ENGINE_CAMOUWOLF && ext_lower == "xpi" {
            bail!("Tệp .xpi chỉ dành cho Camoucat (Firefox). Hãy chọn tệp .zip/.crx hoặc thư mục tiện ích Chromium cho Camouwolf.");
        }

        if is_crx {
            let version = u32::from_le_bytes([header[4], header[5], header[6], header[7]]);
            let zip_offset: u64 = match version {
                2 => {
                    if header_read < 16 {
                        bail!("Tệp CRX2 không hợp lệ");
                    }
                    let pubkey_len =
                        u32::from_le_bytes([header[8], header[9], header[10], header[11]]) as u64;
                    let sig_len =
                        u32::from_le_bytes([header[12], header[13], header[14], header[15]]) as u64;
                    16u64
                        .checked_add(pubkey_len)
                        .and_then(|v| v.checked_add(sig_len))
                        .ok_or_else(|| anyhow!("Header CRX2 vượt giới hạn"))?
                }
                3 => {
                    let header_len =
                        u32::from_le_bytes([header[8], header[9], header[10], header[11]]) as u64;
                    12u64
                        .checked_add(header_len)
                        .ok_or_else(|| anyhow!("Header CRX3 vượt giới hạn"))?
                }
                other => bail!("Phiên bản CRX không được hỗ trợ: {other}"),
            };
            if zip_offset >= file_len || file_len - zip_offset > MAX_EXTENSION_ARCHIVE_BYTES {
                bail!("Nội dung ZIP bên trong tệp CRX không hợp lệ hoặc quá lớn");
            }
            file.seek(SeekFrom::Start(zip_offset))?;
            let stripped_zip = stage_dir.join("crx_payload.zip");
            let mut out = fs::File::create(&stripped_zip)?;
            let copied = std::io::copy(&mut file.take(MAX_EXTENSION_ARCHIVE_BYTES + 1), &mut out)?;
            if copied > MAX_EXTENSION_ARCHIVE_BYTES {
                bail!("Tệp CRX vượt giới hạn dung lượng 100 MiB");
            }
            out.flush()?;
            drop(out);
            extract_zip(
                fs::File::open(&stripped_zip)?,
                &unpacked,
                MAX_EXTENSION_ARCHIVE_BYTES,
                None,
            )?;
        } else {
            file.seek(SeekFrom::Start(0))?;
            extract_zip(file, &unpacked, MAX_EXTENSION_ARCHIVE_BYTES, None)?;
        }
    } else if source.is_dir() {
        copy_tree(source, &unpacked)?;
    } else {
        bail!("Nguồn extension không tồn tại");
    }

    let root = if unpacked.join("manifest.json").is_file() {
        unpacked.clone()
    } else {
        let candidates = fs::read_dir(&unpacked)?
            .map(|entry| entry.map(|e| e.path()))
            .collect::<std::io::Result<Vec<_>>>()?;
        candidates
            .into_iter()
            .find(|p| {
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                name != "__MACOSX" && p.is_dir() && p.join("manifest.json").is_file()
            })
            .ok_or_else(|| anyhow!("Không tìm thấy manifest.json của extension"))?
    };

    reject_link(&root)?;

    // Strip Chrome Web Store `_metadata` and macOS `__MACOSX` folders so Chromium `--load-extension`
    // does not reject reserved underscore directories.
    let strip_names: &[&str] = if engine == ENGINE_CAMOUWOLF {
        &["_metadata", "__MACOSX"]
    } else {
        &["__MACOSX"]
    };
    for reserved in strip_names {
        let p = root.join(reserved);
        if p.exists() && reject_link(&p).is_ok() {
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }

    Ok(root)
}

fn verify_tree_size(path: &Path, total: &mut u64, max_file: u64, max_total: u64) -> Result<()> {
    reject_link(path)?;
    if path.is_dir() {
        for entry in fs::read_dir(path)? {
            verify_tree_size(&entry?.path(), total, max_file, max_total)?;
        }
    } else {
        let bytes = fs::metadata(path)?.len();
        *total = total
            .checked_add(bytes)
            .ok_or_else(|| anyhow!("Kích thước dữ liệu vượt giới hạn"))?;
        if bytes > max_file || *total > max_total {
            bail!("Dữ liệu vượt giới hạn kích thước cho phép");
        }
    }
    Ok(())
}

fn dir_size_bytes(path: &Path) -> u64 {
    if reject_link(path).is_err() || !path.exists() {
        return 0;
    }
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(is_leveldb_lock_file)
            {
                continue;
            }
            total = total.saturating_add(dir_size_bytes(&p));
        }
    }
    total
}

fn extension_identity_for_engine(root: &Path, manifest: &Value, engine: &str) -> Result<String> {
    if engine == ENGINE_CAMOUCAT {
        if let Some(gid) = manifest_gecko_id(manifest) {
            return Ok(gid.to_owned());
        }
    } else if let Some(chrome_id) = manifest_chromium_key_id(manifest) {
        return Ok(chrome_id);
    }
    let resolved = resolve_manifest_display_name(root, manifest);
    if !resolved.is_empty() && resolved != "Extension" {
        return Ok(resolved);
    }
    manifest
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| anyhow!("Extension thiếu tên/ID trong manifest.json"))
}

pub fn read_manifest_identity(addon_dir: &Path, engine: &str) -> Option<String> {
    let manifest_path = addon_dir.join("manifest.json");
    if reject_link(&manifest_path).is_err() || !manifest_path.is_file() {
        return None;
    }
    if fs::metadata(&manifest_path).ok()?.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    let raw = fs::read(&manifest_path).ok()?;
    let manifest: Value = serde_json::from_slice(&raw).ok()?;
    extension_identity_for_engine(addon_dir, &manifest, engine).ok()
}

/// Resolve enabled shared extensions applicable to `profile` (excluding any IDs in `profile.disabled_shared_extensions`).
/// Returns `(entries: Vec<(identity_key, canonical_dir)>, warnings)`.
pub fn resolve_shared_addons_for_profile(
    store: &Store,
    profile: &Value,
    engine: &str,
) -> (Vec<(String, PathBuf)>, Vec<String>) {
    let mut resolved = Vec::new();
    let mut warnings = Vec::new();

    let records = match store.list("shared_extensions") {
        Ok(rows) => rows,
        Err(err) => {
            warnings.push(format!("Could not read shared extensions: {err}"));
            return (resolved, warnings);
        }
    };
    if records.is_empty() {
        return (resolved, warnings);
    }

    let disabled: BTreeSet<String> = profile
        .get("disabled_shared_extensions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let engine_dir = store.shared_addons_dir.join(engine);
    if !engine_dir.is_dir() || reject_link(&engine_dir).is_err() {
        return (resolved, warnings);
    }
    let Ok(engine_canon) = engine_dir.canonicalize() else {
        return (resolved, warnings);
    };

    for ext in records {
        if engine_of(&ext) != engine {
            continue;
        }
        if !ext.get("enabled").and_then(Value::as_bool).unwrap_or(true) {
            continue;
        }
        let id = string(&ext, "id");
        if disabled.contains(id) {
            continue;
        }
        let folder = string(&ext, "folder");
        let name = string(&ext, "name");
        if let Err(err) = safe_component(folder) {
            warnings.push(format!("Invalid shared extension folder '{name}': {err}"));
            continue;
        }
        let ext_dir = engine_dir.join(folder);
        if let Err(err) = reject_link(&ext_dir) {
            warnings.push(format!("Rejected shared extension link '{name}': {err}"));
            continue;
        }
        let manifest_path = ext_dir.join("manifest.json");
        if !ext_dir.is_dir() || !manifest_path.is_file() || reject_link(&manifest_path).is_err() {
            warnings.push(format!(
                "Shared extension '{name}' is missing files or manifest.json"
            ));
            continue;
        }
        match ext_dir.canonicalize() {
            Ok(canon) if canon.starts_with(&engine_canon) => {
                let ident = read_manifest_identity(&canon, engine)
                    .unwrap_or_else(|| string(&ext, "identity").to_owned());
                resolved.push((ident, canon));
            }
            _ => {
                warnings.push(format!(
                    "Shared extension '{name}' escaped shared-addons directory"
                ));
            }
        }
    }

    (resolved, warnings)
}

/// Parse the JSON object stored in `user_pref("extensions.webextensions.uuids", "...");` from a Firefox `prefs.js` string.
pub fn parse_firefox_extension_uuids(prefs_text: &str) -> Result<Map<String, Value>> {
    let mut found: Option<Map<String, Value>> = None;
    for line in prefs_text.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("user_pref(") else {
            continue;
        };
        let Some(body) = rest.strip_suffix(");") else {
            continue;
        };
        let body = body.trim();
        let prefix = format!("\"{FIREFOX_UUIDS_PREF}\"");
        let Some(after_key) = body.strip_prefix(&prefix) else {
            continue;
        };
        let after_key = after_key.trim_start();
        let Some(val_raw) = after_key.strip_prefix(',') else {
            continue;
        };
        let val_raw = val_raw.trim();
        let inner_json: String = serde_json::from_str(val_raw)
            .with_context(|| format!("Không đọc được giá trị '{FIREFOX_UUIDS_PREF}' trong prefs.js"))?;
        let parsed: Value = serde_json::from_str(&inner_json)
            .with_context(|| format!("JSON '{FIREFOX_UUIDS_PREF}' không hợp lệ trong prefs.js"))?;
        let map = parsed
            .as_object()
            .cloned()
            .ok_or_else(|| anyhow!("'{FIREFOX_UUIDS_PREF}' phải là JSON object"))?;
        found = Some(map);
    }
    Ok(found.unwrap_or_default())
}

/// Rewrite or append `user_pref("extensions.webextensions.uuids", ...);` in `prefs.js` text while preserving all other preferences.
pub fn upsert_firefox_extension_uuids(
    prefs_text: &str,
    uuids: &Map<String, Value>,
) -> Result<String> {
    let inner_json = serde_json::to_string(&Value::Object(uuids.clone()))?;
    let encoded_pref_value = serde_json::to_string(&inner_json)?;
    let new_line = format!("user_pref(\"{FIREFOX_UUIDS_PREF}\", {encoded_pref_value});");

    let key_prefix = format!("\"{FIREFOX_UUIDS_PREF}\"");
    let mut out = String::with_capacity(prefs_text.len() + new_line.len() + 64);
    let mut replaced = false;

    if prefs_text.trim().is_empty() {
        out.push_str("// Mozilla User Preferences\n\n");
        out.push_str(&new_line);
        out.push('\n');
        return Ok(out);
    }

    let mut ends_with_newline = true;
    for raw_line in prefs_text.split_inclusive('\n') {
        let trimmed = raw_line.trim();
        let is_target = trimmed
            .strip_prefix("user_pref(")
            .and_then(|r| r.strip_suffix(");"))
            .map(str::trim)
            .is_some_and(|b| {
                b.strip_prefix(&key_prefix)
                    .map(str::trim_start)
                    .is_some_and(|after| after.starts_with(','))
            });
        if is_target {
            if !replaced {
                out.push_str(&new_line);
                out.push('\n');
                replaced = true;
            }
            ends_with_newline = true;
        } else {
            out.push_str(raw_line);
            ends_with_newline = raw_line.ends_with('\n');
        }
    }

    if !replaced {
        if !ends_with_newline {
            out.push('\n');
        }
        out.push_str(&new_line);
        out.push('\n');
    }

    Ok(out)
}

fn read_text_bounded(path: &Path, max_bytes: u64) -> Result<String> {
    reject_link(path)?;
    let file = fs::File::open(path)?;
    let mut text = String::new();
    file.take(max_bytes + 1).read_to_string(&mut text)?;
    if text.len() as u64 > max_bytes {
        bail!("Tệp '{}' vượt giới hạn dung lượng đọc", path.display());
    }
    Ok(text)
}

/// Resolve Chromium's 32-char extension ID (`a`..=`p`) for a shared Camouwolf extension in a profile.
fn resolve_chromium_ext_id(
    shared_ext_dir: &Path,
    manifest: &Value,
    browser_dir: &Path,
) -> Option<String> {
    if let Some(key_id) = manifest_chromium_key_id(manifest) {
        return Some(key_id);
    }

    let target_key = shared_ext_dir
        .canonicalize()
        .ok()
        .map(|c| normalize_path_key(&clean_display_path(&c)))
        .unwrap_or_else(|| normalize_path_key(&clean_display_path(shared_ext_dir)));

    let prefs_path = browser_dir.join("Default").join("Preferences");
    if prefs_path.is_file() {
        if let Ok(raw) = read_text_bounded(&prefs_path, MAX_PREFS_BYTES) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(settings) = val
                    .pointer("/extensions/settings")
                    .and_then(Value::as_object)
                {
                    for (ext_id, entry) in settings {
                        if !is_valid_chromium_ext_id(ext_id) {
                            continue;
                        }
                        if let Some(entry_path) = entry.get("path").and_then(Value::as_str) {
                            let entry_norm = normalize_path_key(entry_path);
                            if entry_norm == target_key {
                                return Some(ext_id.clone());
                            }
                            if let Ok(entry_canon) = Path::new(entry_path).canonicalize() {
                                if normalize_path_key(&clean_display_path(&entry_canon))
                                    == target_key
                                {
                                    return Some(ext_id.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Deterministic path-based ID fallback (matches Chromium's GenerateIdForPath)
    chromium_id_for_path(shared_ext_dir)
}

fn chromium_data_relative_dirs(chromium_ext_id: &str) -> [PathBuf; 4] {
    [
        PathBuf::from("Local Extension Settings").join(chromium_ext_id),
        PathBuf::from("Sync Extension Settings").join(chromium_ext_id),
        PathBuf::from("IndexedDB")
            .join(format!("chrome-extension_{chromium_ext_id}_0.indexeddb.leveldb")),
        PathBuf::from("IndexedDB")
            .join(format!("chrome-extension_{chromium_ext_id}_0.indexeddb.blob")),
    ]
}

fn inspect_camouwolf_profile_data(
    shared_ext_dir: &Path,
    manifest: &Value,
    browser_dir: &Path,
) -> (Option<String>, u64) {
    let Some(chromium_id) = resolve_chromium_ext_id(shared_ext_dir, manifest, browser_dir) else {
        return (None, 0);
    };
    let default_dir = browser_dir.join("Default");
    if !default_dir.is_dir() || reject_link(&default_dir).is_err() {
        return (Some(chromium_id), 0);
    }
    let mut total = 0u64;
    for rel in chromium_data_relative_dirs(&chromium_id) {
        let dir = default_dir.join(&rel);
        if dir.is_dir() && reject_link(&dir).is_ok() {
            total = total.saturating_add(dir_size_bytes(&dir));
        }
    }
    (Some(chromium_id), total)
}

fn collect_firefox_uuid_dirs(browser_dir: &Path, uuid: &str) -> Result<Vec<(String, String)>> {
    let prefix_exact = format!("moz-extension+++{uuid}");
    let prefix_attrs = format!("moz-extension+++{uuid}^");
    let mut found = Vec::new();
    let storage_root = browser_dir.join("storage");
    if !storage_root.is_dir() {
        return Ok(found);
    }
    reject_link(&storage_root)?;
    for &tier in FIREFOX_STORAGE_TIERS {
        let tier_dir = storage_root.join(tier);
        if !tier_dir.is_dir() {
            continue;
        }
        reject_link(&tier_dir)?;
        for entry in fs::read_dir(&tier_dir)? {
            let entry = entry?;
            let path = entry.path();
            if reject_link(&path).is_err() || !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == prefix_exact || name.starts_with(&prefix_attrs) {
                found.push((tier.to_owned(), name));
            }
        }
    }
    found.sort();
    Ok(found)
}

fn inspect_camoucat_profile_data(gecko_id: &str, browser_dir: &Path) -> (Option<String>, u64) {
    if gecko_id.is_empty() {
        return (None, 0);
    }
    let prefs_path = browser_dir.join("prefs.js");
    let uuid = if prefs_path.is_file() {
        read_text_bounded(&prefs_path, MAX_PREFS_BYTES)
            .ok()
            .and_then(|text| parse_firefox_extension_uuids(&text).ok())
            .and_then(|map| {
                map.get(gecko_id)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|u| is_safe_uuid(u))
                    .map(str::to_owned)
            })
    } else {
        None
    };

    let mut total = 0u64;
    if let Some(ref u) = uuid {
        if let Ok(dirs) = collect_firefox_uuid_dirs(browser_dir, u) {
            for (tier, name) in dirs {
                let p = browser_dir.join("storage").join(&tier).join(&name);
                total = total.saturating_add(dir_size_bytes(&p));
            }
        }
    }
    if is_safe_gecko_filename(gecko_id) {
        let legacy = browser_dir.join("browser-extension-data").join(gecko_id);
        if legacy.is_dir() && reject_link(&legacy).is_ok() {
            total = total.saturating_add(dir_size_bytes(&legacy));
        }
    }
    (uuid, total)
}

impl Extensions {
    pub fn new(store: Arc<Store>, runtime: Arc<Runtime>) -> Self {
        Self { store, runtime }
    }

    fn engine_dir(&self, engine: &str) -> Result<PathBuf> {
        let normalized = normalize_engine(engine)?;
        reject_link(&self.store.shared_addons_dir)?;
        let dir = self.store.shared_addons_dir.join(normalized);
        reject_link(&dir)?;
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    fn any_engine_profile_running(&self, engine: &str) -> Result<bool> {
        let profiles = self.store.list("profiles")?;
        Ok(profiles
            .iter()
            .any(|p| engine_of(p) == engine && self.runtime.is_running(string(p, "id"))))
    }

    fn resolve_record_dir(&self, record: &Value) -> Result<(PathBuf, Value)> {
        let engine = engine_of(record);
        let folder = string(record, "folder");
        safe_component(folder)?;
        let engine_dir = self.engine_dir(engine)?;
        let ext_dir = engine_dir.join(folder);
        reject_link(&ext_dir)?;
        let manifest_path = ext_dir.join("manifest.json");
        reject_link(&manifest_path)?;
        if !ext_dir.is_dir() || !manifest_path.is_file() {
            bail!(
                "Thư mục tiện ích dùng chung '{}' không tồn tại hoặc thiếu manifest.json",
                string(record, "name")
            );
        }
        let canon = ext_dir.canonicalize()?;
        let engine_canon = engine_dir.canonicalize()?;
        if !canon.starts_with(&engine_canon) {
            bail!("Đường dẫn tiện ích dùng chung vượt phạm vi cho phép");
        }
        let manifest: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
        Ok((canon, manifest))
    }

    pub fn list(&self) -> Result<Vec<Value>> {
        let mut records = self.store.list("shared_extensions")?;
        for rec in &mut records {
            let engine = engine_of(rec).to_owned();
            let folder = string(rec, "folder").to_owned();
            let dir = self.store.shared_addons_dir.join(&engine).join(&folder);
            let exists = safe_component(&folder).is_ok()
                && reject_link(&dir).is_ok()
                && dir.join("manifest.json").is_file();
            if let Some(obj) = rec.as_object_mut() {
                obj.insert("missing".into(), json!(!exists));
                let gecko_id = obj
                    .get("gecko_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let sync_supported = engine == ENGINE_CAMOUWOLF || !gecko_id.is_empty();
                obj.insert("sync_supported".into(), json!(sync_supported));
            }
        }
        Ok(records)
    }

    pub fn import(&self, raw_engine: &str, source: &Path) -> Result<Value> {
        let _guard = self.store.operation.lock();
        let engine = normalize_engine(raw_engine)?;
        let engine_dir = self.engine_dir(engine)?;

        let stage = tempfile::Builder::new()
            .prefix(".shared-addon-stage-")
            .tempdir_in(&engine_dir)?;
        let root = unpack_extension_source(source, stage.path(), engine)?;

        let manifest_path = root.join("manifest.json");
        reject_link(&manifest_path)?;
        if fs::metadata(&manifest_path)?.len() > MAX_MANIFEST_BYTES {
            bail!("Manifest extension quá lớn");
        }
        let manifest: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
        if !manifest.is_object()
            || manifest
                .get("manifest_version")
                .and_then(Value::as_u64)
                .is_none()
        {
            bail!("Manifest extension không hợp lệ");
        }

        verify_tree_size(
            &root,
            &mut 0,
            MAX_EXTENSION_FILE_BYTES,
            MAX_EXTENSION_ARCHIVE_BYTES,
        )?;

        let display_name = resolve_manifest_display_name(&root, &manifest);
        let version = manifest
            .get("version")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let gecko_id = manifest_gecko_id(&manifest).unwrap_or("").to_owned();
        let identity = extension_identity_for_engine(&root, &manifest, engine)?;
        let mut folder = format!("addon_{}", hex::encode(Sha256::digest(identity.as_bytes())));

        // Reuse existing record & folder when re-importing/updating the same extension for the same engine
        let existing_records = self.store.list("shared_extensions")?;
        let existing_match = existing_records.into_iter().find(|r| {
            engine_of(r) == engine
                && (string(r, "identity") == identity
                    || (!gecko_id.is_empty() && string(r, "gecko_id") == gecko_id)
                    || string(r, "folder") == folder)
        });
        let (record_id, enabled) = if let Some(ref existing) = existing_match {
            let existing_folder = string(existing, "folder");
            if safe_component(existing_folder).is_ok() {
                folder = existing_folder.to_owned();
            }
            (
                string(existing, "id").to_owned(),
                existing
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
            )
        } else {
            (new_id(), true)
        };

        let target = engine_dir.join(&folder);
        reject_link(&target)?;
        let had_previous = target.exists();
        if had_previous && self.any_engine_profile_running(engine)? {
            bail!(
                "Có hồ sơ {} đang chạy. Vui lòng đóng các hồ sơ {} trước khi cập nhật tiện ích '{}'.",
                engine_title(engine),
                engine_title(engine),
                display_name
            );
        }

        let previous = stage.path().join("previous");
        if had_previous {
            fs::rename(&target, &previous)?;
        }

        let record = json!({
            "id": record_id,
            "engine": engine,
            "name": display_name,
            "version": version,
            "identity": identity,
            "gecko_id": gecko_id,
            "folder": folder,
            "enabled": enabled,
        });

        let result = (|| -> Result<Value> {
            fs::rename(&root, &target)?;
            self.store.put("shared_extensions", record)
        })();

        if let Err(error) = result {
            if target.exists() {
                let _ = fs::remove_dir_all(&target);
            }
            if had_previous {
                let _ = fs::rename(&previous, &target);
            }
            return Err(error);
        }

        let saved = result?;
        let _ = self.store.log(
            "INFO",
            &format!(
                "Đã thêm tiện ích dùng chung '{}' ({})",
                string(&saved, "name"),
                engine_title(engine)
            ),
            "",
        );
        Ok(saved)
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<Value> {
        let _guard = self.store.operation.lock();
        safe_component(id)?;
        let mut record = self
            .store
            .get("shared_extensions", id)?
            .ok_or_else(|| anyhow!("Không tìm thấy tiện ích dùng chung '{id}'"))?;
        record["enabled"] = json!(enabled);
        self.store.put("shared_extensions", record)
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        let _guard = self.store.operation.lock();
        safe_component(id)?;
        let record = self
            .store
            .get("shared_extensions", id)?
            .ok_or_else(|| anyhow!("Không tìm thấy tiện ích dùng chung '{id}'"))?;
        let engine = engine_of(&record).to_owned();
        let name = string(&record, "name").to_owned();
        if self.any_engine_profile_running(&engine)? {
            bail!(
                "Có hồ sơ {} đang chạy. Vui lòng đóng các hồ sơ {} trước khi xóa tiện ích dùng chung '{}'.",
                engine_title(&engine),
                engine_title(&engine),
                name
            );
        }

        let folder = string(&record, "folder");
        safe_component(folder)?;
        let engine_dir = self.engine_dir(&engine)?;
        let target = engine_dir.join(folder);
        reject_link(&target)?;

        let stage = tempfile::Builder::new()
            .prefix(".shared-addon-remove-")
            .tempdir_in(&engine_dir)?;
        let previous = stage.path().join("previous");
        let existed = target.exists();
        if existed {
            fs::rename(&target, &previous)?;
        }

        if let Err(error) = self.store.delete("shared_extensions", id) {
            if existed {
                let _ = fs::rename(&previous, &target);
            }
            return Err(error);
        }

        // Prune stale exclusion IDs from profiles (best-effort)
        if let Ok(profiles) = self.store.list("profiles") {
            let mut updated = Vec::new();
            for mut p in profiles {
                let changed = p
                    .get_mut("disabled_shared_extensions")
                    .and_then(Value::as_array_mut)
                    .is_some_and(|arr| {
                        let before = arr.len();
                        arr.retain(|v| v.as_str() != Some(id));
                        arr.len() != before
                    });
                if changed {
                    updated.push(p);
                }
            }
            if !updated.is_empty() {
                let _ = self.store.put_many("profiles", updated);
            }
        }

        let _ = self.store.log(
            "INFO",
            &format!("Đã xóa tiện ích dùng chung '{name}' ({})", engine_title(&engine)),
            "",
        );
        Ok(())
    }

    /// Inspect all profiles matching the shared extension's engine to report which profiles currently have stored extension data.
    pub fn inspect_sync(&self, ext_id: &str) -> Result<Value> {
        safe_component(ext_id)?;
        let record = self
            .store
            .get("shared_extensions", ext_id)?
            .ok_or_else(|| anyhow!("Không tìm thấy tiện ích dùng chung '{ext_id}'"))?;
        let engine = engine_of(&record).to_owned();
        let (ext_dir, manifest) = self.resolve_record_dir(&record)?;
        let gecko_id = manifest_gecko_id(&manifest)
            .unwrap_or_else(|| string(&record, "gecko_id"))
            .to_owned();
        let sync_supported = engine == ENGINE_CAMOUWOLF || !gecko_id.is_empty();

        let profiles = self.store.list("profiles")?;
        let mut entries = Vec::new();
        for p in profiles {
            if engine_of(&p) != engine {
                continue;
            }
            let pid = string(&p, "id").to_owned();
            let pname = string(&p, "name").to_owned();
            let pgroup = string(&p, "group").to_owned();
            let running = self.runtime.is_running(&pid);
            let disabled_for_profile = p
                .get("disabled_shared_extensions")
                .and_then(Value::as_array)
                .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(ext_id)));

            let browser_dir = self.store.profile_dir(&pid)?.join("browser");
            let (storage_id, data_bytes) = if !sync_supported || !browser_dir.is_dir() {
                (None, 0u64)
            } else if engine == ENGINE_CAMOUWOLF {
                inspect_camouwolf_profile_data(&ext_dir, &manifest, &browser_dir)
            } else {
                inspect_camoucat_profile_data(&gecko_id, &browser_dir)
            };

            entries.push(json!({
                "id": pid,
                "name": pname,
                "group": pgroup,
                "running": running,
                "disabled_for_profile": disabled_for_profile,
                "has_data": data_bytes > 0,
                "data_bytes": data_bytes,
                "storage_id": storage_id,
            }));
        }

        Ok(json!({
            "extension_id": ext_id,
            "extension_name": string(&record, "name"),
            "engine": engine,
            "sync_supported": sync_supported,
            "profiles": entries,
        }))
    }

    /// Copy the stored data of one shared extension from a closed source profile to one or more closed target profiles of the same engine.
    pub fn sync_data(
        &self,
        ext_id: &str,
        source_profile_id: &str,
        target_profile_ids: &[String],
    ) -> Result<Value> {
        let _guard = self.store.operation.lock();
        safe_component(ext_id)?;
        safe_component(source_profile_id)?;

        let record = self
            .store
            .get("shared_extensions", ext_id)?
            .ok_or_else(|| anyhow!("Không tìm thấy tiện ích dùng chung '{ext_id}'"))?;
        let engine = engine_of(&record).to_owned();
        let ext_name = string(&record, "name").to_owned();
        let (ext_dir, manifest) = self.resolve_record_dir(&record)?;

        let source_profile = self
            .store
            .get("profiles", source_profile_id)?
            .ok_or_else(|| anyhow!("Không tìm thấy hồ sơ nguồn '{source_profile_id}'"))?;
        if engine_of(&source_profile) != engine {
            bail!(
                "Hồ sơ nguồn '{}' ({}) không cùng trình duyệt {} với tiện ích '{}'",
                string(&source_profile, "name"),
                engine_title(engine_of(&source_profile)),
                engine_title(&engine),
                ext_name
            );
        }
        if self.runtime.is_running(source_profile_id) {
            bail!(
                "Hồ sơ nguồn '{}' đang chạy. Hãy đóng trình duyệt trước khi đồng bộ dữ liệu tiện ích.",
                string(&source_profile, "name")
            );
        }

        let targets: Vec<String> = target_profile_ids
            .iter()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty() && s != source_profile_id)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if targets.is_empty() {
            bail!("Vui lòng chọn ít nhất 1 hồ sơ đích khác với hồ sơ nguồn");
        }

        let source_browser = self.store.profile_dir(source_profile_id)?.join("browser");
        reject_link(&source_browser)?;
        if !source_browser.is_dir() {
            bail!(
                "Hồ sơ nguồn '{}' chưa có dữ liệu trình duyệt. Hãy mở hồ sơ nguồn, đăng nhập/cấu hình tiện ích rồi đóng lại trước khi đồng bộ.",
                string(&source_profile, "name")
            );
        }

        let mut succeeded: Vec<String> = Vec::new();
        let mut errors: Vec<Value> = Vec::new();

        if engine == ENGINE_CAMOUWOLF {
            let chromium_ext_id = resolve_chromium_ext_id(&ext_dir, &manifest, &source_browser)
                .ok_or_else(|| {
                    anyhow!("Không xác định được Extension ID của '{ext_name}' trong hồ sơ nguồn")
                })?;
            let source_default = source_browser.join("Default");
            reject_link(&source_default)?;
            let rel_dirs = chromium_data_relative_dirs(&chromium_ext_id);

            let mut total_src_bytes = 0u64;
            let mut has_any_src_dir = false;
            for rel in &rel_dirs {
                let p = source_default.join(rel);
                if p.is_dir() {
                    reject_link(&p)?;
                    verify_tree_size(&p, &mut total_src_bytes, MAX_SYNC_DATA_BYTES, MAX_SYNC_DATA_BYTES)?;
                    if dir_size_bytes(&p) > 0 {
                        has_any_src_dir = true;
                    }
                }
            }
            if !has_any_src_dir {
                bail!(
                    "Chưa tìm thấy dữ liệu của '{}' trong hồ sơ nguồn '{}'. Hãy mở hồ sơ nguồn, đăng nhập/cấu hình tiện ích rồi đóng trình duyệt trước khi đồng bộ.",
                    ext_name,
                    string(&source_profile, "name")
                );
            }

            for target_id in &targets {
                match self.sync_camouwolf_target(
                    target_id,
                    &source_default,
                    &rel_dirs,
                ) {
                    Ok(()) => succeeded.push(target_id.clone()),
                    Err(err) => errors.push(json!({
                        "id": target_id,
                        "message": self.store.redact_text(&format!("{err:#}")),
                    })),
                }
            }
        } else {
            let gecko_id = manifest_gecko_id(&manifest)
                .unwrap_or_else(|| string(&record, "gecko_id"))
                .to_owned();
            if gecko_id.is_empty() {
                bail!(
                    "Tiện ích Firefox '{}' không có browser_specific_settings.gecko.id trong manifest.json nên không thể đồng bộ dữ liệu.",
                    ext_name
                );
            }
            let source_prefs_path = source_browser.join("prefs.js");
            if !source_prefs_path.is_file() {
                bail!(
                    "Hồ sơ nguồn '{}' chưa có prefs.js. Hãy mở hồ sơ nguồn, đăng nhập/cấu hình tiện ích rồi đóng lại trước khi đồng bộ.",
                    string(&source_profile, "name")
                );
            }
            let source_prefs = read_text_bounded(&source_prefs_path, MAX_PREFS_BYTES)?;
            let source_uuids = parse_firefox_extension_uuids(&source_prefs)?;
            let src_uuid = source_uuids
                .get(&gecko_id)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|u| is_safe_uuid(u))
                .ok_or_else(|| {
                    anyhow!(
                        "Không tìm thấy UUID của '{}' trong hồ sơ nguồn '{}'. Hãy mở hồ sơ nguồn để tiện ích chạy ít nhất 1 lần rồi đóng trình duyệt.",
                        ext_name,
                        string(&source_profile, "name")
                    )
                })?
                .to_owned();

            let src_uuid_dirs = collect_firefox_uuid_dirs(&source_browser, &src_uuid)?;
            let src_legacy_dir = is_safe_gecko_filename(&gecko_id)
                .then(|| source_browser.join("browser-extension-data").join(&gecko_id))
                .filter(|p| p.is_dir());

            let mut total_src_bytes = 0u64;
            let mut has_any_src_data = false;
            for (tier, name) in &src_uuid_dirs {
                let p = source_browser.join("storage").join(tier).join(name);
                verify_tree_size(&p, &mut total_src_bytes, MAX_SYNC_DATA_BYTES, MAX_SYNC_DATA_BYTES)?;
                if dir_size_bytes(&p) > 0 {
                    has_any_src_data = true;
                }
            }
            if let Some(ref leg) = src_legacy_dir {
                verify_tree_size(leg, &mut total_src_bytes, MAX_SYNC_DATA_BYTES, MAX_SYNC_DATA_BYTES)?;
                if dir_size_bytes(leg) > 0 {
                    has_any_src_data = true;
                }
            }
            if !has_any_src_data {
                bail!(
                    "Chưa tìm thấy dữ liệu của '{}' trong hồ sơ nguồn '{}'. Hãy mở hồ sơ nguồn, đăng nhập/cấu hình tiện ích rồi đóng trình duyệt trước khi đồng bộ.",
                    ext_name,
                    string(&source_profile, "name")
                );
            }

            let src_storage_sqlite = source_browser.join("storage.sqlite");
            let src_storage_sqlite_opt =
                (src_storage_sqlite.is_file() && reject_link(&src_storage_sqlite).is_ok())
                    .then_some(src_storage_sqlite);

            for target_id in &targets {
                match self.sync_camoucat_target(
                    target_id,
                    &gecko_id,
                    &src_uuid,
                    &source_browser,
                    &src_uuid_dirs,
                    src_legacy_dir.as_deref(),
                    src_storage_sqlite_opt.as_deref(),
                ) {
                    Ok(()) => succeeded.push(target_id.clone()),
                    Err(err) => errors.push(json!({
                        "id": target_id,
                        "message": self.store.redact_text(&format!("{err:#}")),
                    })),
                }
            }
        }

        let _ = self.store.log(
            "INFO",
            &format!(
                "Đồng bộ dữ liệu tiện ích '{}' từ '{}': {} thành công, {} lỗi",
                ext_name,
                string(&source_profile, "name"),
                succeeded.len(),
                errors.len()
            ),
            source_profile_id,
        );

        Ok(json!({
            "extension_id": ext_id,
            "extension_name": ext_name,
            "source_profile_id": source_profile_id,
            "succeeded": succeeded,
            "errors": errors,
        }))
    }

    fn sync_camouwolf_target(
        &self,
        target_id: &str,
        source_default: &Path,
        rel_dirs: &[PathBuf; 4],
    ) -> Result<()> {
        let target_profile = self
            .store
            .get("profiles", target_id)?
            .ok_or_else(|| anyhow!("Không tìm thấy hồ sơ đích '{target_id}'"))?;
        if engine_of(&target_profile) != ENGINE_CAMOUWOLF {
            bail!(
                "Hồ sơ '{}' không dùng Camouwolf (Chromium)",
                string(&target_profile, "name")
            );
        }
        if self.runtime.is_running(target_id) {
            bail!(
                "Hồ sơ '{}' đang chạy, không thể đồng bộ dữ liệu",
                string(&target_profile, "name")
            );
        }

        let target_profile_dir = self.store.profile_dir(target_id)?;
        let target_browser = target_profile_dir.join("browser");
        let target_default = target_browser.join("Default");
        reject_link(&target_browser)?;
        reject_link(&target_default)?;
        fs::create_dir_all(&target_default)?;

        let stage = tempfile::Builder::new()
            .prefix(".ext-sync-stage-")
            .tempdir_in(&target_profile_dir)?;

        // Track (original_path, staged_backup_path_if_existed) for atomic rollback
        let mut backups: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
        let result = (|| -> Result<()> {
            for (idx, rel) in rel_dirs.iter().enumerate() {
                let src = source_default.join(rel);
                let dst = target_default.join(rel);
                if let Some(parent) = dst.parent() {
                    reject_link(parent)?;
                    fs::create_dir_all(parent)?;
                }
                reject_link(&dst)?;

                let backup_path = if dst.exists() {
                    let bp = stage.path().join(format!("bak_{idx}"));
                    fs::rename(&dst, &bp)?;
                    Some(bp)
                } else {
                    None
                };
                backups.push((dst.clone(), backup_path));

                if src.is_dir() {
                    copy_tree_filtered(&src, &dst, &|_, _| false, &is_leveldb_lock_file)?;
                }
            }
            Ok(())
        })();

        if let Err(err) = result {
            for (dst, backup_opt) in backups.into_iter().rev() {
                if dst.exists() {
                    let _ = fs::remove_dir_all(&dst);
                }
                if let Some(bp) = backup_opt {
                    let _ = fs::rename(&bp, &dst);
                }
            }
            return Err(err);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn sync_camoucat_target(
        &self,
        target_id: &str,
        gecko_id: &str,
        src_uuid: &str,
        source_browser: &Path,
        src_uuid_dirs: &[(String, String)],
        src_legacy_dir: Option<&Path>,
        src_storage_sqlite: Option<&Path>,
    ) -> Result<()> {
        let target_profile = self
            .store
            .get("profiles", target_id)?
            .ok_or_else(|| anyhow!("Không tìm thấy hồ sơ đích '{target_id}'"))?;
        if engine_of(&target_profile) != ENGINE_CAMOUCAT {
            bail!(
                "Hồ sơ '{}' không dùng Camoucat (Firefox)",
                string(&target_profile, "name")
            );
        }
        if self.runtime.is_running(target_id) {
            bail!(
                "Hồ sơ '{}' đang chạy, không thể đồng bộ dữ liệu",
                string(&target_profile, "name")
            );
        }

        let target_profile_dir = self.store.profile_dir(target_id)?;
        let target_browser = target_profile_dir.join("browser");
        reject_link(&target_browser)?;
        fs::create_dir_all(&target_browser)?;

        let target_prefs_path = target_browser.join("prefs.js");
        reject_link(&target_prefs_path)?;
        let old_prefs_text = if target_prefs_path.is_file() {
            Some(read_text_bounded(&target_prefs_path, MAX_PREFS_BYTES)?)
        } else {
            None
        };

        let mut target_uuids = match old_prefs_text.as_deref() {
            Some(text) => parse_firefox_extension_uuids(text)?,
            None => Map::new(),
        };

        // Guard against any other extension in target profile colliding with src_uuid
        for (k, v) in &target_uuids {
            if k != gecko_id && v.as_str() == Some(src_uuid) {
                bail!(
                    "Hồ sơ '{}' bị trùng UUID nội bộ với tiện ích khác ('{k}')",
                    string(&target_profile, "name")
                );
            }
        }

        let old_target_uuid = target_uuids
            .get(gecko_id)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|u| is_safe_uuid(u))
            .map(str::to_owned);

        target_uuids.insert(gecko_id.to_owned(), Value::String(src_uuid.to_owned()));
        let new_prefs_text =
            upsert_firefox_extension_uuids(old_prefs_text.as_deref().unwrap_or(""), &target_uuids)?;

        let stage = tempfile::Builder::new()
            .prefix(".ext-sync-stage-")
            .tempdir_in(&target_profile_dir)?;

        let mut backups: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
        let mut created_storage_sqlite = false;
        let target_storage_sqlite = target_browser.join("storage.sqlite");

        let result = (|| -> Result<()> {
            // Stage removal of any old directories for old_target_uuid and src_uuid
            let mut uuids_to_clear = BTreeSet::new();
            uuids_to_clear.insert(src_uuid.to_owned());
            if let Some(ref old_u) = old_target_uuid {
                uuids_to_clear.insert(old_u.clone());
            }

            let mut backup_idx = 0usize;
            for u in &uuids_to_clear {
                for (tier, dir_name) in collect_firefox_uuid_dirs(&target_browser, u)? {
                    let dst = target_browser.join("storage").join(&tier).join(&dir_name);
                    reject_link(&dst)?;
                    if dst.exists() {
                        let bp = stage.path().join(format!("bak_{backup_idx}"));
                        backup_idx += 1;
                        fs::rename(&dst, &bp)?;
                        backups.push((dst, Some(bp)));
                    }
                }
            }

            // Copy source UUID directories into target
            for (tier, dir_name) in src_uuid_dirs {
                let src = source_browser.join("storage").join(tier).join(dir_name);
                let tier_dir = target_browser.join("storage").join(tier);
                reject_link(&target_browser.join("storage"))?;
                reject_link(&tier_dir)?;
                fs::create_dir_all(&tier_dir)?;
                let dst = tier_dir.join(dir_name);
                reject_link(&dst)?;
                backups.push((dst.clone(), None));
                copy_tree(&src, &dst)?;
            }

            // Sync legacy browser-extension-data/<gecko_id> if applicable
            if is_safe_gecko_filename(gecko_id) {
                let legacy_root = target_browser.join("browser-extension-data");
                let target_legacy = legacy_root.join(gecko_id);
                if target_legacy.exists() {
                    reject_link(&legacy_root)?;
                    reject_link(&target_legacy)?;
                    let bp = stage.path().join(format!("bak_{backup_idx}"));
                    fs::rename(&target_legacy, &bp)?;
                    backups.push((target_legacy.clone(), Some(bp)));
                }
                if let Some(src_leg) = src_legacy_dir {
                    reject_link(&legacy_root)?;
                    fs::create_dir_all(&legacy_root)?;
                    if !backups.iter().any(|(p, _)| p == &target_legacy) {
                        backups.push((target_legacy.clone(), None));
                    }
                    copy_tree(src_leg, &target_legacy)?;
                }
            }

            // Copy storage.sqlite ONLY into brand-new target profiles without one yet
            if let Some(src_sq) = src_storage_sqlite {
                if !target_storage_sqlite.exists() {
                    reject_link(&target_storage_sqlite)?;
                    fs::copy(src_sq, &target_storage_sqlite)?;
                    created_storage_sqlite = true;
                }
            }

            // Atomically write updated prefs.js
            let mut tmp = tempfile::NamedTempFile::new_in(&target_browser)?;
            tmp.write_all(new_prefs_text.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist(&target_prefs_path)?;

            Ok(())
        })();

        if let Err(err) = result {
            for (dst, backup_opt) in backups.into_iter().rev() {
                if dst.exists() {
                    let _ = fs::remove_dir_all(&dst);
                }
                if let Some(bp) = backup_opt {
                    let _ = fs::rename(&bp, &dst);
                }
            }
            if created_storage_sqlite && target_storage_sqlite.exists() {
                let _ = fs::remove_file(&target_storage_sqlite);
            }
            if let Some(old_text) = old_prefs_text {
                let _ = fs::write(&target_prefs_path, old_text);
            } else if target_prefs_path.exists() {
                let _ = fs::remove_file(&target_prefs_path);
            }
            return Err(err);
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        fingerprints::FingerprintService,
        network::Network,
        profiles::Profiles,
        runtime::Runtime,
        store::Store,
    };
    use zip::write::SimpleFileOptions;

    fn make_services() -> (
        tempfile::TempDir,
        Arc<Store>,
        Arc<Runtime>,
        Profiles,
        Extensions,
    ) {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(tmp.path()).unwrap());
        let network = Arc::new(Network::new(store.clone()));
        let fps = Arc::new(FingerprintService::new(store.clone()).unwrap());
        let runtime = Arc::new(Runtime::new(store.clone(), network.clone(), fps.clone()));
        let profiles = Profiles::new(store.clone(), runtime.clone(), network, fps);
        let extensions = Extensions::new(store.clone(), runtime.clone());
        (tmp, store, runtime, profiles, extensions)
    }

    fn write_zip_file(dest: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(fs::File::create(dest).unwrap());
        for (name, data) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn resolves_localized_manifest_name_and_strips_metadata_for_camouwolf() {
        let (tmp, _store, _rt, _profiles, extensions) = make_services();

        let src_dir = tmp.path().join("bw-chrome-src");
        fs::create_dir_all(src_dir.join("_locales/en")).unwrap();
        fs::create_dir_all(src_dir.join("_metadata")).unwrap();
        fs::write(
            src_dir.join("manifest.json"),
            serde_json::to_vec_pretty(&json!({
                "manifest_version": 3,
                "name": "__MSG_appName__",
                "default_locale": "en",
                "version": "2026.1.0",
                "key": BASE64.encode(b"bitwarden-test-public-key")
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            src_dir.join("_locales/en/messages.json"),
            "\u{feff}{\"appName\":{\"message\":\"Bitwarden Password Manager\"}}",
        )
        .unwrap();
        fs::write(src_dir.join("_metadata/verified_contents.json"), b"{}").unwrap();

        let imported = extensions.import(ENGINE_CAMOUWOLF, &src_dir).unwrap();
        assert_eq!(imported["name"], "Bitwarden Password Manager");
        assert_eq!(imported["engine"], ENGINE_CAMOUWOLF);
        assert_eq!(imported["version"], "2026.1.0");
        assert_eq!(imported["enabled"], true);

        let folder = imported["folder"].as_str().unwrap();
        let saved_dir = tmp.path().join("shared-addons/camouwolf").join(folder);
        assert!(saved_dir.join("manifest.json").is_file());
        assert!(!saved_dir.join("_metadata").exists(), "_metadata must be stripped for Camouwolf");
    }

    #[test]
    fn imports_crx3_for_camouwolf_and_rejects_crx_for_camoucat() {
        let (tmp, _store, _rt, _profiles, extensions) = make_services();
        let zip_path = tmp.path().join("inner.zip");
        write_zip_file(
            &zip_path,
            &[(
                "manifest.json",
                br#"{"manifest_version":3,"name":"CRX Test Ext","version":"1.2.3"}"#,
            )],
        );
        let zip_bytes = fs::read(&zip_path).unwrap();

        let crx_path = tmp.path().join("sample.crx");
        let fake_header = b"headerbytes!";
        let mut crx = Vec::new();
        crx.extend_from_slice(b"Cr24");
        crx.extend_from_slice(&3u32.to_le_bytes());
        crx.extend_from_slice(&(fake_header.len() as u32).to_le_bytes());
        crx.extend_from_slice(fake_header);
        crx.extend_from_slice(&zip_bytes);
        fs::write(&crx_path, &crx).unwrap();

        assert!(extensions.import(ENGINE_CAMOUCAT, &crx_path).is_err());
        let imported = extensions.import(ENGINE_CAMOUWOLF, &crx_path).unwrap();
        assert_eq!(imported["name"], "CRX Test Ext");
        assert_eq!(imported["version"], "1.2.3");
    }

    #[test]
    fn firefox_prefs_uuid_roundtrip_preserves_other_prefs_and_extensions() {
        let orig = concat!(
            "// Mozilla User Preferences\n",
            "user_pref(\"browser.startup.page\", 1);\n",
            "user_pref(\"extensions.webextensions.uuids\", \"{\\\"other@ext\\\":\\\"11111111-1111-1111-1111-111111111111\\\",\\\"{446900e4-71c2-419f-a6a7-df9c091e268b}\\\":\\\"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\\\"}\");\n",
            "user_pref(\"privacy.resistFingerprinting\", false);\n"
        );
        let mut uuids = parse_firefox_extension_uuids(orig).unwrap();
        assert_eq!(
            uuids.get("{446900e4-71c2-419f-a6a7-df9c091e268b}").and_then(Value::as_str),
            Some("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
        );
        uuids.insert(
            "{446900e4-71c2-419f-a6a7-df9c091e268b}".into(),
            json!("99999999-8888-7777-6666-555555555555"),
        );

        let updated = upsert_firefox_extension_uuids(orig, &uuids).unwrap();
        assert!(updated.contains("user_pref(\"browser.startup.page\", 1);"));
        assert!(updated.contains("user_pref(\"privacy.resistFingerprinting\", false);"));
        let reparsed = parse_firefox_extension_uuids(&updated).unwrap();
        assert_eq!(
            reparsed.get("other@ext").and_then(Value::as_str),
            Some("11111111-1111-1111-1111-111111111111")
        );
        assert_eq!(
            reparsed
                .get("{446900e4-71c2-419f-a6a7-df9c091e268b}")
                .and_then(Value::as_str),
            Some("99999999-8888-7777-6666-555555555555")
        );
    }

    #[test]
    fn syncs_camouwolf_extension_data_without_touching_cookies_or_running_profiles() {
        let (tmp, store, runtime, profiles, extensions) = make_services();

        let ext_src = tmp.path().join("bw-wolf");
        fs::create_dir_all(&ext_src).unwrap();
        fs::write(
            ext_src.join("manifest.json"),
            serde_json::to_vec(&json!({
                "manifest_version": 3,
                "name": "Bitwarden Wolf",
                "version": "1.0.0"
            }))
            .unwrap(),
        )
        .unwrap();
        let ext = extensions.import(ENGINE_CAMOUWOLF, &ext_src).unwrap();
        let ext_id = ext["id"].as_str().unwrap().to_owned();
        let ext_canon = store
            .shared_addons_dir
            .join(ENGINE_CAMOUWOLF)
            .join(ext["folder"].as_str().unwrap())
            .canonicalize()
            .unwrap();

        let p_src = profiles
            .create(json!({
                "name": "Wolf Src",
                "engine": "camouwolf",
                "os": "windows",
                "location": {"locked": true, "country": "US", "timezone": "America/New_York", "locale": "en-US"}
            }))
            .unwrap();
        let p_dst1 = profiles
            .create(json!({
                "name": "Wolf Dst 1",
                "engine": "camouwolf",
                "os": "windows",
                "location": {"locked": true, "country": "US", "timezone": "America/New_York", "locale": "en-US"}
            }))
            .unwrap();
        let p_dst2 = profiles
            .create(json!({
                "name": "Wolf Dst 2 Running",
                "engine": "camouwolf",
                "os": "windows",
                "location": {"locked": true, "country": "US", "timezone": "America/New_York", "locale": "en-US"}
            }))
            .unwrap();

        let src_id = p_src["id"].as_str().unwrap().to_owned();
        let dst1_id = p_dst1["id"].as_str().unwrap().to_owned();
        let dst2_id = p_dst2["id"].as_str().unwrap().to_owned();

        let chrome_ext_id = "abcdefghijklmnopabcdefghijklmnop";
        let src_default = store.profile_dir(&src_id).unwrap().join("browser/Default");
        fs::create_dir_all(src_default.join("Local Extension Settings").join(chrome_ext_id)).unwrap();
        fs::write(
            src_default.join("Preferences"),
            serde_json::to_vec(&json!({
                "extensions": {
                    "settings": {
                        chrome_ext_id: { "path": clean_display_path(&ext_canon) }
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            src_default
                .join("Local Extension Settings")
                .join(chrome_ext_id)
                .join("000003.log"),
            b"vault-encrypted-blob",
        )
        .unwrap();
        fs::write(
            src_default
                .join("Local Extension Settings")
                .join(chrome_ext_id)
                .join("LOCK"),
            b"stale-lock",
        )
        .unwrap();

        // Put unrelated cookies in target 1 to verify isolation
        let dst1_default = store.profile_dir(&dst1_id).unwrap().join("browser/Default");
        fs::create_dir_all(&dst1_default).unwrap();
        fs::write(dst1_default.join("Cookies"), b"target-cookies-untouched").unwrap();

        // Mark target 2 as running
        runtime.mark_starting_for_test(&dst2_id);

        let inspected = extensions.inspect_sync(&ext_id).unwrap();
        let rows = inspected["profiles"].as_array().unwrap();
        let src_row = rows.iter().find(|r| r["id"] == src_id).unwrap();
        assert_eq!(src_row["has_data"], true);
        assert_eq!(src_row["storage_id"], chrome_ext_id);

        let res = extensions
            .sync_data(&ext_id, &src_id, &[dst1_id.clone(), dst2_id.clone()])
            .unwrap();
        assert_eq!(res["succeeded"], json!([dst1_id]));
        assert_eq!(res["errors"].as_array().unwrap().len(), 1);
        assert_eq!(res["errors"][0]["id"], dst2_id);

        assert_eq!(
            fs::read(
                dst1_default
                    .join("Local Extension Settings")
                    .join(chrome_ext_id)
                    .join("000003.log")
            )
            .unwrap(),
            b"vault-encrypted-blob"
        );
        assert!(!dst1_default
            .join("Local Extension Settings")
            .join(chrome_ext_id)
            .join("LOCK")
            .exists());
        assert_eq!(
            fs::read(dst1_default.join("Cookies")).unwrap(),
            b"target-cookies-untouched"
        );
    }

    #[test]
    fn syncs_camoucat_extension_data_and_updates_uuid_safely() {
        let (tmp, store, _rt, profiles, extensions) = make_services();

        let gecko_id = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
        let ext_src = tmp.path().join("bw-ff");
        fs::create_dir_all(&ext_src).unwrap();
        fs::write(
            ext_src.join("manifest.json"),
            serde_json::to_vec(&json!({
                "manifest_version": 2,
                "name": "Bitwarden FF",
                "version": "2026.1.0",
                "browser_specific_settings": { "gecko": { "id": gecko_id } }
            }))
            .unwrap(),
        )
        .unwrap();
        let ext = extensions.import(ENGINE_CAMOUCAT, &ext_src).unwrap();
        let ext_id = ext["id"].as_str().unwrap().to_owned();

        let p_src = profiles
            .create(json!({
                "name": "Cat Src",
                "engine": "camoucat",
                "os": "windows",
                "location": {"locked": true, "country": "VN", "timezone": "Asia/Ho_Chi_Minh", "locale": "vi-VN"}
            }))
            .unwrap();
        let p_dst = profiles
            .create(json!({
                "name": "Cat Dst",
                "engine": "camoucat",
                "os": "windows",
                "location": {"locked": true, "country": "VN", "timezone": "Asia/Ho_Chi_Minh", "locale": "vi-VN"}
            }))
            .unwrap();
        let src_id = p_src["id"].as_str().unwrap().to_owned();
        let dst_id = p_dst["id"].as_str().unwrap().to_owned();

        let src_uuid = "11111111-2222-3333-4444-555555555555";
        let old_dst_uuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

        let src_browser = store.profile_dir(&src_id).unwrap().join("browser");
        fs::create_dir_all(
            src_browser
                .join("storage/default")
                .join(format!("moz-extension+++{src_uuid}^userContextId=4294967295/idb")),
        )
        .unwrap();
        fs::write(
            src_browser
                .join("storage/default")
                .join(format!(
                    "moz-extension+++{src_uuid}^userContextId=4294967295/idb/vault.sqlite"
                )),
            b"firefox-vault-data",
        )
        .unwrap();
        fs::write(src_browser.join("storage.sqlite"), b"schema-v1").unwrap();
        let src_prefs = upsert_firefox_extension_uuids(
            "",
            &serde_json::from_value(json!({ gecko_id: src_uuid })).unwrap(),
        )
        .unwrap();
        fs::write(src_browser.join("prefs.js"), src_prefs).unwrap();

        // Target already has another extension + old UUID for Bitwarden + website cookies
        let dst_browser = store.profile_dir(&dst_id).unwrap().join("browser");
        fs::create_dir_all(
            dst_browser
                .join("storage/default")
                .join(format!("moz-extension+++{old_dst_uuid}^userContextId=4294967295/idb")),
        )
        .unwrap();
        fs::write(
            dst_browser
                .join("storage/default")
                .join(format!(
                    "moz-extension+++{old_dst_uuid}^userContextId=4294967295/idb/old.sqlite"
                )),
            b"stale",
        )
        .unwrap();
        fs::write(dst_browser.join("cookies.sqlite"), b"dst-cookies").unwrap();
        let dst_prefs = upsert_firefox_extension_uuids(
            "user_pref(\"intl.locale.requested\", \"vi-VN\");\n",
            &serde_json::from_value(json!({
                gecko_id: old_dst_uuid,
                "other@addon": "99999999-9999-9999-9999-999999999999"
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(dst_browser.join("prefs.js"), dst_prefs).unwrap();

        let res = extensions
            .sync_data(&ext_id, &src_id, std::slice::from_ref(&dst_id))
            .unwrap();
        assert_eq!(res["succeeded"], json!([dst_id]));
        assert!(res["errors"].as_array().unwrap().is_empty());

        // Old UUID folder removed, new UUID folder copied, storage.sqlite seeded, cookies & other prefs intact
        assert!(!dst_browser
            .join("storage/default")
            .join(format!("moz-extension+++{old_dst_uuid}^userContextId=4294967295"))
            .exists());
        assert_eq!(
            fs::read(
                dst_browser
                    .join("storage/default")
                    .join(format!(
                        "moz-extension+++{src_uuid}^userContextId=4294967295/idb/vault.sqlite"
                    ))
            )
            .unwrap(),
            b"firefox-vault-data"
        );
        assert_eq!(fs::read(dst_browser.join("storage.sqlite")).unwrap(), b"schema-v1");
        assert_eq!(fs::read(dst_browser.join("cookies.sqlite")).unwrap(), b"dst-cookies");

        let updated_prefs = fs::read_to_string(dst_browser.join("prefs.js")).unwrap();
        assert!(updated_prefs.contains("user_pref(\"intl.locale.requested\", \"vi-VN\");"));
        let reparsed = parse_firefox_extension_uuids(&updated_prefs).unwrap();
        assert_eq!(reparsed.get(gecko_id).and_then(Value::as_str), Some(src_uuid));
        assert_eq!(
            reparsed.get("other@addon").and_then(Value::as_str),
            Some("99999999-9999-9999-9999-999999999999")
        );
    }

    #[test]
    fn shared_resolution_respects_engine_global_toggle_and_profile_exclusions_and_ipc_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let backend = crate::backend::Backend::open(tmp.path().to_path_buf()).unwrap();

        let ff_src = tmp.path().join("ff-ext");
        fs::create_dir_all(&ff_src).unwrap();
        fs::write(
            ff_src.join("manifest.json"),
            serde_json::to_vec(&json!({
                "manifest_version": 2,
                "name": "Bitwarden FF",
                "version": "1.0.0",
                "browser_specific_settings": { "gecko": { "id": "bw@test.local" } }
            }))
            .unwrap(),
        )
        .unwrap();

        let cr_src = tmp.path().join("cr-ext");
        fs::create_dir_all(&cr_src).unwrap();
        fs::write(
            cr_src.join("manifest.json"),
            serde_json::to_vec(&json!({
                "manifest_version": 3,
                "name": "Bitwarden Chrome",
                "version": "1.0.0"
            }))
            .unwrap(),
        )
        .unwrap();

        let ff_ext = backend
            .request(
                "extensions.import",
                json!({"engine": "camoucat", "path": ff_src.to_string_lossy()}),
                None,
            )
            .unwrap();
        let cr_ext = backend
            .request(
                "extensions.import",
                json!({"engine": "camouwolf", "path": cr_src.to_string_lossy()}),
                None,
            )
            .unwrap();
        let ff_ext_id = ff_ext["id"].as_str().unwrap().to_owned();
        let cr_ext_id = cr_ext["id"].as_str().unwrap().to_owned();

        let snap = backend.request("app.snapshot", json!({}), None).unwrap();
        assert_eq!(snap["shared_extensions"].as_array().unwrap().len(), 2);

        let p_cat = backend
            .request(
                "profile.create",
                json!({
                    "data": {
                        "name": "Cat 1",
                        "engine": "camoucat",
                        "os": "windows",
                        "location": {"locked": true, "country": "VN", "timezone": "Asia/Ho_Chi_Minh", "locale": "vi-VN"}
                    }
                }),
                None,
            )
            .unwrap();
        let p_cat_id = p_cat["id"].as_str().unwrap().to_owned();

        let (resolved, warnings) =
            resolve_shared_addons_for_profile(&backend.store, &p_cat, ENGINE_CAMOUCAT);
        assert!(warnings.is_empty());
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].0, "bw@test.local");

        // Excluding on profile removes it for that profile only
        let updated = backend
            .request(
                "profile.update",
                json!({"id": p_cat_id, "data": {"disabled_shared_extensions": [ff_ext_id]}}),
                None,
            )
            .unwrap();
        let (resolved_excluded, _) =
            resolve_shared_addons_for_profile(&backend.store, &updated, ENGINE_CAMOUCAT);
        assert!(resolved_excluded.is_empty());

        // Global toggle off disables it even when not excluded
        let _ = backend
            .request(
                "extensions.toggle",
                json!({"id": cr_ext_id, "enabled": false}),
                None,
            )
            .unwrap();
        let p_wolf = backend
            .request(
                "profile.create",
                json!({
                    "data": {
                        "name": "Wolf 1",
                        "engine": "camouwolf",
                        "os": "windows",
                        "location": {"locked": true, "country": "US", "timezone": "America/New_York", "locale": "en-US"}
                    }
                }),
                None,
            )
            .unwrap();
        let (resolved_wolf, _) =
            resolve_shared_addons_for_profile(&backend.store, &p_wolf, ENGINE_CAMOUWOLF);
        assert!(resolved_wolf.is_empty());

        // Deleting ff_ext also prunes its stale ID from profile.disabled_shared_extensions
        backend
            .request("extensions.delete", json!({"id": ff_ext_id}), None)
            .unwrap();
        let after_del = backend
            .request("profile.get", json!({"id": p_cat_id}), None)
            .unwrap();
        assert!(after_del["disabled_shared_extensions"]
            .as_array()
            .unwrap()
            .is_empty());
    }
}
