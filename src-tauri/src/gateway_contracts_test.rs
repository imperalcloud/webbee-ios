//! Rust-side gateway contract verification tests for `webbee-ios`.
//!
//! Ensures every `/v1/...`, `/healthz`, and `/readyz` route literal across
//! `src-tauri/src/**/*.rs` exists in the canonical Imperal Gateway contract
//! snapshot (`contracts/gateway-contracts.snapshot.json`), uses a valid HTTP
//! method, never calls forbidden dead/404/405 routes, and matches canonical
//! surface enums.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Known dead/404/405 gateway routes that MUST NEVER appear in Rust production code.
const FORBIDDEN_DEAD_ROUTES: &[&str] = &[
    "/v1/settings",
    "/v1/auth/sessions/device-key",
    "/v1/auth/cli/device/code",
    "/v1/agent/sessions/{param}/message",
    "/v1/agents/{param}/passport",
    "/v1/files/upload",
    "/v1/files/list",
    "/v1/chat/conversations",
];

/// Admin/service-gated routes explicitly audited and allowed when gated at runtime.
const ALLOWED_ADMIN_OR_SERVICE_ROUTES: &[&str] = &[
    "/v1/tasks/active",
    "/v1/agents/live-sessions",
];

fn load_snapshot_root() -> Value {
    let snapshot_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("contracts")
        .join("gateway-contracts.snapshot.json");
    let raw = fs::read_to_string(&snapshot_path).unwrap_or_else(|e| {
        panic!(
            "Failed to read gateway contract snapshot at {}: {}",
            snapshot_path.display(),
            e
        )
    });
    serde_json::from_str(&raw).expect("Failed to parse gateway-contracts.snapshot.json")
}

fn load_snapshot_routes() -> BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)> {
    let root = load_snapshot_root();
    let routes_obj = root
        .get("routes")
        .and_then(|v| v.as_object())
        .expect("gateway-contracts.snapshot.json must contain a `routes` object");

    let mut out = BTreeMap::new();
    for (path, entry) in routes_obj {
        let mut methods = BTreeSet::new();
        if let Some(arr) = entry.get("methods").and_then(|v| v.as_array()) {
            for m in arr {
                if let Some(s) = m.as_str() {
                    methods.insert(s.to_ascii_uppercase());
                }
            }
        }
        let mut deps = BTreeSet::new();
        if let Some(arr) = entry.get("deps").and_then(|v| v.as_array()) {
            for d in arr {
                if let Some(s) = d.as_str() {
                    deps.insert(s.to_string());
                }
            }
        }
        out.insert(path.clone(), (methods, deps));
    }
    out
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(dir).expect("failed to read src-tauri/src directory");
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if fname == "gateway_contracts_test.rs"
                || fname == "tests.rs"
                || fname.ends_with("_test.rs")
            {
                continue;
            }
            out.push(path);
        }
    }
}

fn strip_cfg_test_tail(src: &str) -> &str {
    if let Some(idx) = src.find("#[cfg(test)]") {
        &src[..idx]
    } else {
        src
    }
}

fn extract_string_literals_from_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let trimmed = line.trim_start();
    if trimmed.starts_with("//") {
        return out;
    }

    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            break;
        }
        if bytes[i] == b'"' {
            let start = i + 1;
            i += 1;
            let mut escaped = false;
            while i < bytes.len() {
                if escaped {
                    escaped = false;
                } else if bytes[i] == b'\\' {
                    escaped = true;
                } else if bytes[i] == b'"' {
                    out.push(line[start..i].to_string());
                    break;
                }
                i += 1;
            }
        }
        i += 1;
    }
    out
}

fn normalize_gateway_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let path_start = if let Some(idx) = trimmed.find("/v1/") {
        idx
    } else if trimmed == "/healthz" || trimmed == "/readyz" || trimmed == "/health" {
        0
    } else {
        return None;
    };

    let mut path = trimmed[path_start..].to_string();
    if let Some(q) = path.find('?') {
        path.truncate(q);
    }
    if let Some(h) = path.find('#') {
        path.truncate(h);
    }
    // Truncate trailing diagnostic/error message text after a route inside log/error format strings
    // (e.g. "Failed to fetch /v1/me/settings: {}" -> "/v1/me/settings").
    if let Some(end) = path.find(|c: char| {
        c.is_whitespace() || matches!(c, ':' | ',' | ';' | ')' | ']' | '"' | '\'')
    }) {
        path.truncate(end);
    }

    // Replace Rust format placeholders `{...}` with `{param}`.
    let mut normalized = String::with_capacity(path.len());
    let chars: Vec<char> = path.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '{' {
            while i < chars.len() && chars[i] != '}' {
                i += 1;
            }
            if i < chars.len() && chars[i] == '}' {
                i += 1;
            }
            normalized.push_str("{param}");
        } else {
            normalized.push(chars[i]);
            i += 1;
        }
    }

    let cleaned = normalized.trim_end_matches('/').to_string();
    if cleaned.is_empty() {
        return None;
    }

    // Map concrete static extension paths to their canonical parametric route.
    if cleaned == "/v1/extensions/file-reader/call" {
        return Some("/v1/extensions/{param}/call".to_string());
    }
    if cleaned == "/v1/confirmations/{param}/{param}" {
        return Some("/v1/confirmations/{param}/confirm".to_string());
    }
    if cleaned == "/v1/shares/{param}/{param}" {
        return Some("/v1/shares/{param}/accept".to_string());
    }

    Some(cleaned)
}

fn infer_rust_http_method(lines: &[&str], idx: usize) -> Option<&'static str> {
    // Only infer when the literal line is inside a reqwest call window (not an allowlist predicate).
    let line = lines[idx];
    if line.contains("starts_with(") || line.contains("p ==") || line.contains("== \"/") {
        return None;
    }
    let to = (idx + 5).min(lines.len());
    let mut window = Vec::with_capacity(5);
    for (offset, &l) in lines[idx..to].iter().enumerate() {
        // Stop before a subsequent route literal or sibling branch so `if { delete } else { post }`
        // never bleeds the next branch's HTTP method back into the earlier route.
        if offset > 0 && (l.contains("/v1/") || l.trim_start().starts_with("} else")) {
            break;
        }
        window.push(l);
    }
    let snippet = window.join("\n");
    let candidates = [
        (".post(", "POST"),
        (".put(", "PUT"),
        (".patch(", "PATCH"),
        (".delete(", "DELETE"),
        (".get(", "GET"),
        ("Method::POST", "POST"),
        ("Method::PUT", "PUT"),
        ("Method::PATCH", "PATCH"),
        ("Method::DELETE", "DELETE"),
        ("Method::GET", "GET"),
    ];
    candidates
        .into_iter()
        .filter_map(|(needle, method)| snippet.find(needle).map(|pos| (pos, method)))
        .min_by_key(|(pos, _)| *pos)
        .map(|(_, method)| method)
}

#[test]
fn snapshot_contains_canonical_ios_routes_and_surface_enum() {
    let root = load_snapshot_root();
    let chat_surfaces: Vec<&str> = root
        .pointer("/enums/chat_surface")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();

    for expected_surface in [
        crate::config::canonical_surface(),
        crate::config::SURFACE_IOS,
        crate::config::SURFACE_DESKTOP,
    ] {
        assert!(
            chat_surfaces.contains(&expected_surface),
            "Canonical surface '{}' must exist in snapshot enums.chat_surface ({:?})",
            expected_surface,
            chat_surfaces
        );
    }

    let routes = load_snapshot_routes();
    assert!(
        routes.len() >= 400,
        "Expected >= 400 normalized gateway routes in snapshot, got {}",
        routes.len()
    );

    for (path, expected_method) in [
        ("/v1/auth/login", "POST"),
        ("/v1/auth/login/poll", "POST"),
        ("/v1/auth/register", "POST"),
        ("/v1/auth/forgot-password", "POST"),
        ("/v1/auth/refresh", "POST"),
        ("/v1/auth/me", "GET"),
        ("/v1/auth/sessions/current/device-key", "GET"),
        ("/v1/auth/sessions/current/device-key", "POST"),
        ("/v1/auth/cli/device/authorize", "POST"),
        ("/v1/auth/cli/device/token", "POST"),
        ("/v1/auth/cli/device/approve", "POST"),
        ("/v1/me/settings", "GET"),
        ("/v1/me/settings", "PATCH"),
        ("/v1/me/coding-remote", "GET"),
        ("/v1/me/coding-remote", "PUT"),
        ("/v1/me/coding-remote/off", "POST"),
        ("/v1/connections", "GET"),
        ("/v1/connections", "POST"),
        ("/v1/connections/{param}", "DELETE"),
        ("/v1/connections/{param}/test", "POST"),
        ("/v1/tasks/active", "GET"),
        ("/v1/voice/live", "WEBSOCKET"),
        ("/v1/voice/live/ticket", "POST"),
        ("/v1/extensions/{param}/view-spec", "GET"),
        ("/v1/extensions/{param}/call", "POST"),
        ("/v1/extensions/{param}/batch", "POST"),
        ("/v1/extensions/{param}/batch/stream", "POST"),
        ("/v1/conversations", "GET"),
        ("/v1/conversations/shared", "GET"),
        ("/v1/events/stream", "GET"),
        ("/v1/agents/live-sessions", "GET"),
        ("/v1/agents/{param}/poke", "POST"),
        ("/healthz", "GET"),
        ("/readyz", "GET"),
    ] {
        let (methods, _) = routes
            .get(path)
            .unwrap_or_else(|| panic!("Canonical gateway route missing from snapshot: {}", path));
        assert!(
            methods.contains(expected_method),
            "Snapshot route {} missing method {} (found {:?})",
            path,
            expected_method,
            methods
        );
    }

    for dead in FORBIDDEN_DEAD_ROUTES {
        assert!(
            !routes.contains_key(*dead),
            "Known dead route {} unexpectedly appeared in snapshot",
            dead
        );
    }
}

#[test]
fn all_rust_gateway_routes_and_methods_match_snapshot() {
    let routes = load_snapshot_routes();
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut rs_files = Vec::new();
    collect_rs_files(&src_dir, &mut rs_files);
    rs_files.sort();
    assert!(!rs_files.is_empty(), "Expected Rust source files in src-tauri/src");

    let allowed_admin: BTreeSet<&str> = ALLOWED_ADMIN_OR_SERVICE_ROUTES.iter().copied().collect();
    let forbidden_dead: BTreeSet<&str> = FORBIDDEN_DEAD_ROUTES.iter().copied().collect();

    let mut checked_sites = 0usize;
    let mut missing_routes = Vec::new();
    let mut dead_hits = Vec::new();
    let mut method_mismatches = Vec::new();
    let mut untracked_admin_routes = Vec::new();

    for file in rs_files {
        let content = fs::read_to_string(&file).expect("failed to read rust source file");
        let prod_code = strip_cfg_test_tail(&content);
        let lines: Vec<&str> = prod_code.lines().collect();
        let rel = file
            .strip_prefix(Path::new(env!("CARGO_MANIFEST_DIR")))
            .unwrap_or(&file)
            .display()
            .to_string();

        for (idx, line) in lines.iter().enumerate() {
            for lit in extract_string_literals_from_line(line) {
                if !(lit.contains("/v1/") || lit == "/healthz" || lit == "/readyz" || lit == "/health") {
                    continue;
                }
                if lit.ends_with('/') {
                    continue;
                }
                let Some(norm) = normalize_gateway_path(&lit) else {
                    continue;
                };

                if lit.starts_with("http://") || lit.starts_with("https://") {
                    if !lit.contains("imperal.io") && !lit.contains("127.0.0.1") {
                        continue;
                    }
                }

                checked_sites += 1;

                if forbidden_dead.contains(norm.as_str()) {
                    dead_hits.push(format!("{}:{} -> {} (raw: {})", rel, idx + 1, norm, lit));
                    continue;
                }

                match routes.get(&norm) {
                    None => {
                        missing_routes.push(format!("{}:{} -> {} (raw: {})", rel, idx + 1, norm, lit));
                    }
                    Some((methods, deps)) => {
                        if let Some(m) = infer_rust_http_method(&lines, idx) {
                            if !methods.contains(m) {
                                method_mismatches.push(format!(
                                    "{}:{} -> {} {} not in gateway {:?}",
                                    rel,
                                    idx + 1,
                                    m,
                                    norm,
                                    methods
                                ));
                            }
                        }

                        let is_admin_or_service = deps.contains("get_admin_or_service")
                            || deps.contains("verify_service_token")
                            || deps.contains("require_admin");
                        if is_admin_or_service && !allowed_admin.contains(norm.as_str()) {
                            untracked_admin_routes.push(format!(
                                "{}:{} -> {} (deps: {:?})",
                                rel,
                                idx + 1,
                                norm,
                                deps
                            ));
                        }
                    }
                }
            }
        }
    }

    assert!(
        checked_sites >= 30,
        "Expected Rust contract scanner to verify >= 30 gateway route sites, only checked {}",
        checked_sites
    );
    assert!(
        dead_hits.is_empty(),
        "Dead gateway routes found in src-tauri/src:\n{}",
        dead_hits.join("\n")
    );
    assert!(
        missing_routes.is_empty(),
        "Rust gateway routes missing from contracts/gateway-contracts.snapshot.json:\n{}",
        missing_routes.join("\n")
    );
    assert!(
        method_mismatches.is_empty(),
        "Rust HTTP method mismatches against gateway snapshot:\n{}",
        method_mismatches.join("\n")
    );
    assert!(
        untracked_admin_routes.is_empty(),
        "Untracked admin/service-gated routes called from Rust:\n{}",
        untracked_admin_routes.join("\n")
    );
}
