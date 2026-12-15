use anyhow::{bail, Result};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::files::reject_link;
use crate::store::string;

pub const ENGINE_CAMOUCAT: &str = "camoucat";
pub const ENGINE_CAMOUWOLF: &str = "camouwolf";
pub const CAMOUWOLF_ID_PREFIX: &str = "camouwolf-";

/// Normalize an optional or legacy engine identifier to a canonical engine ID.
pub fn normalize_engine(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "camoucat" | "camoufox" => Ok(ENGINE_CAMOUCAT),
        "camouwolf" => Ok(ENGINE_CAMOUWOLF),
        other => bail!("Trình duyệt không được hỗ trợ: {other}"),
    }
}

/// Human-readable display title for an engine identifier.
pub fn engine_title(engine: &str) -> &'static str {
    if engine.eq_ignore_ascii_case(ENGINE_CAMOUWOLF) {
        "Camouwolf"
    } else {
        "Camoucat"
    }
}

/// Infer the canonical browser engine for a profile, version, or backup record.
pub fn engine_of(record: &Value) -> &'static str {
    let explicit = string(record, "engine").trim().to_ascii_lowercase();
    if explicit == ENGINE_CAMOUWOLF {
        return ENGINE_CAMOUWOLF;
    }
    if matches!(explicit.as_str(), "camoucat" | "camoufox") {
        return ENGINE_CAMOUCAT;
    }

    let id = string(record, "id");
    if id.starts_with(CAMOUWOLF_ID_PREFIX) {
        return ENGINE_CAMOUWOLF;
    }

    let ver = string(record, "browser_version");
    if ver.starts_with(CAMOUWOLF_ID_PREFIX) {
        return ENGINE_CAMOUWOLF;
    }

    let path = string(record, "path").to_ascii_lowercase();
    if path.ends_with("camouwolf.exe") || path.ends_with("/camouwolf") || path.ends_with("\\camouwolf") {
        return ENGINE_CAMOUWOLF;
    }

    ENGINE_CAMOUCAT
}

/// Build the managed version identifier for a release tag on the given engine.
pub fn version_id_for(engine: &str, tag: &str) -> String {
    let clean_tag = strip_engine_prefix(tag);
    if engine == ENGINE_CAMOUWOLF {
        format!("{CAMOUWOLF_ID_PREFIX}{clean_tag}")
    } else {
        clean_tag.to_owned()
    }
}

/// Infer target engine from a version identifier (e.g. `camouwolf-v158...` -> `camouwolf`).
pub fn engine_from_version_id(version_id: &str) -> &'static str {
    if version_id.trim().starts_with(CAMOUWOLF_ID_PREFIX) {
        ENGINE_CAMOUWOLF
    } else {
        ENGINE_CAMOUCAT
    }
}

/// Strip the `camouwolf-` ID prefix if present to obtain the raw release tag.
pub fn strip_engine_prefix(id: &str) -> &str {
    id.trim()
        .strip_prefix(CAMOUWOLF_ID_PREFIX)
        .unwrap_or_else(|| id.trim())
}

/// Strip Windows extended-length `\\?\` or `\\?\UNC\` prefixes for display, DB storage, and CLI paths.
pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.into_owned()
    }
}

/// Locate a browser executable inside `dir` (recursing into non-hidden subdirectories safely),
/// returning `(exe_path, canonical_engine)`.
pub fn find_browser_exe(dir: &Path, engine_hint: Option<&str>) -> Option<(PathBuf, &'static str)> {
    let candidates: &[(&str, &str)] = match engine_hint {
        Some(ENGINE_CAMOUWOLF) => &[("camouwolf.exe", ENGINE_CAMOUWOLF)],
        Some(ENGINE_CAMOUCAT) => &[
            ("camoucat.exe", ENGINE_CAMOUCAT),
            ("camoufox.exe", ENGINE_CAMOUCAT),
        ],
        _ => &[
            ("camoucat.exe", ENGINE_CAMOUCAT),
            ("camouwolf.exe", ENGINE_CAMOUWOLF),
            ("camoufox.exe", ENGINE_CAMOUCAT),
        ],
    };

    find_browser_exe_inner(dir, candidates, 0)
}

fn find_browser_exe_inner(
    dir: &Path,
    candidates: &[(&str, &'static str)],
    depth: usize,
) -> Option<(PathBuf, &'static str)> {
    if depth > 6 || reject_link(dir).is_err() || !dir.is_dir() {
        return None;
    }
    for &(exe_name, engine) in candidates {
        let direct = dir.join(exe_name);
        if reject_link(&direct).is_ok() && direct.is_file() {
            return Some((direct, engine));
        }
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if reject_link(&path).is_ok() && path.is_dir() {
            subdirs.push(path);
        }
    }
    subdirs.sort();
    for subdir in subdirs {
        if let Some(found) = find_browser_exe_inner(&subdir, candidates, depth + 1) {
            return Some(found);
        }
    }
    None
}
