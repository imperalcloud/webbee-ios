// Webbee — OS Keychain & Credentials Synchronization
// Desktop: macOS/OS Keychain via `keyring` crate + atomic sync with ~/.imperal/credentials.json (flock).
// Mobile (iOS/Android): App sandbox data dir (0600) registered during Tauri setup.
// Exact field names compatible with imperal-mcp & webbee CLI:
// access_token, refresh_token, access_expires_at (f64), email, user_id

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
const KEYCHAIN_SERVICE: &str = "io.imperal.webbee";
#[cfg(not(any(target_os = "ios", target_os = "android")))]
const KEYCHAIN_USER: &str = "current_session";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq)]
pub struct StoredCredentials {
    #[serde(rename = "access_token", alias = "token")]
    pub access_token: String,
    pub refresh_token: Option<String>,
    #[serde(default, alias = "expires_at")]
    pub access_expires_at: Option<f64>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub plan: Option<String>,
    pub plan_status: Option<String>,
    pub api_url: Option<String>,
}

fn get_imperal_dir() -> Option<PathBuf> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        if let Some(dir) = APP_DATA_DIR.get() {
            return Some(dir.clone());
        }
        if let Some(dir) = dirs::data_local_dir() {
            return Some(dir.join("imperal"));
        }
        return dirs::home_dir().map(|h| h.join("Library").join("Application Support").join("imperal"));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        dirs::home_dir().map(|h| h.join(".imperal"))
    }
}

fn get_legacy_credentials_path() -> Option<PathBuf> {
    get_imperal_dir().map(|d| d.join("credentials.json"))
}

fn get_credentials_lock_path() -> Option<PathBuf> {
    get_imperal_dir().map(|d| d.join("credentials.lock"))
}

pub struct FileLock {
    #[cfg(unix)]
    file: Option<fs::File>,
}

impl FileLock {
    pub fn acquire(exclusive: bool) -> Self {
        #[cfg(unix)]
        {
            if let Some(lock_path) = get_credentials_lock_path() {
                if let Some(parent) = lock_path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let mut options = OpenOptions::new();
                options.read(true).write(true).create(true);
                options.mode(0o600);
                if let Ok(file) = options.open(&lock_path) {
                    let fd = file.as_raw_fd();
                    let op = if exclusive { libc::LOCK_EX } else { libc::LOCK_SH };
                    unsafe {
                        libc::flock(fd, op);
                    }
                    return FileLock { file: Some(file) };
                }
            }
        }
        FileLock {
            #[cfg(unix)]
            file: None,
        }
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            if let Some(ref file) = self.file {
                let fd = file.as_raw_fd();
                unsafe {
                    libc::flock(fd, libc::LOCK_UN);
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn read_keychain_credentials() -> Option<StoredCredentials> {
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).ok()?;
    let password = entry.get_password().ok()?;
    let creds = serde_json::from_str::<StoredCredentials>(&password).ok()?;
    if creds.access_token.trim().is_empty()
        && creds
            .refresh_token
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
    {
        return None;
    }
    Some(creds)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn read_keychain_credentials() -> Option<StoredCredentials> {
    None
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn sync_keychain_best_effort(creds: &StoredCredentials) {
    if let Ok(json_str) = serde_json::to_string_pretty(creds) {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER) {
            let _ = entry.set_password(&json_str);
        }
    }
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn sync_keychain_best_effort(_creds: &StoredCredentials) {}

fn read_disk_credentials() -> Option<StoredCredentials> {
    let _lock = FileLock::acquire(false);
    let path = get_legacy_credentials_path()?;
    if !path.exists() {
        return None;
    }
    let content = fs::read_to_string(&path).ok()?;
    let creds = serde_json::from_str::<StoredCredentials>(&content).ok()?;
    if creds.access_token.trim().is_empty()
        && creds
            .refresh_token
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
    {
        return None;
    }
    Some(creds)
}

fn effective_exp(creds: &StoredCredentials) -> Option<f64> {
    jwt_exp_unix(&creds.access_token)
        .or(creds.access_expires_at)
        .filter(|ts| *ts > 0.0)
}

/// Choose the fresher credential record between OS Keychain and `~/.imperal/credentials.json`.
/// Prevents a stale/expired Keychain entry from shadowing a freshly rotated token written by the CLI
/// (`webbee` / `imperal-mcp`) to `~/.imperal/credentials.json`, which otherwise causes perpetual HTTP 401s.
/// Returns `(chosen_credentials, disk_won_over_keychain)`.
pub fn select_fresher_credentials(
    keychain: Option<StoredCredentials>,
    disk: Option<StoredCredentials>,
    now_secs: f64,
) -> Option<(StoredCredentials, bool)> {
    match (keychain, disk) {
        (Some(k), None) => Some((k, false)),
        (None, Some(d)) => Some((d, true)),
        (None, None) => None,
        (Some(k), Some(d)) => {
            let k_has_access = !k.access_token.trim().is_empty();
            let d_has_access = !d.access_token.trim().is_empty();
            if !k_has_access && d_has_access {
                return Some((d, true));
            }
            if k_has_access && !d_has_access {
                return Some((k, false));
            }

            let k_exp = effective_exp(&k);
            let d_exp = effective_exp(&d);
            let k_expired = matches!(k_exp, Some(ts) if ts <= now_secs);
            let d_expired = matches!(d_exp, Some(ts) if ts <= now_secs);

            if k_expired && !d_expired {
                return Some((d, true));
            }
            if !k_expired && d_expired {
                return Some((k, false));
            }

            let k_exp_val = k_exp.unwrap_or(0.0);
            let d_exp_val = d_exp.unwrap_or(0.0);
            if d_exp_val > k_exp_val {
                return Some((d, true));
            }
            if k_exp_val > d_exp_val {
                return Some((k, false));
            }

            let k_iat = jwt_iat_unix(&k.access_token).unwrap_or(0.0);
            let d_iat = jwt_iat_unix(&d.access_token).unwrap_or(0.0);
            if d_iat > k_iat {
                return Some((d, true));
            }

            Some((k, false))
        }
    }
}

#[tauri::command]
pub async fn get_credentials() -> Result<StoredCredentials, String> {
    let kc = read_keychain_credentials();
    let disk = read_disk_credentials();

    if let Some((chosen, disk_won)) = select_fresher_credentials(kc.clone(), disk, unix_now_secs())
    {
        if disk_won {
            let kc_differs = kc
                .as_ref()
                .map(|k| {
                    k.access_token != chosen.access_token
                        || k.refresh_token != chosen.refresh_token
                })
                .unwrap_or(true);
            if kc_differs && !chosen.access_token.trim().is_empty() {
                sync_keychain_best_effort(&chosen);
            }
        }
        return Ok(chosen);
    }

    Ok(StoredCredentials::default())
}

#[tauri::command]
pub async fn save_credentials(creds: StoredCredentials) -> Result<(), String> {
    let json_str = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;

    // 1. Desktop: save to OS Keychain
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let keychain_saved = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)
        .ok()
        .and_then(|entry| entry.set_password(&json_str).ok())
        .is_some();
    #[cfg(any(target_os = "ios", target_os = "android"))]
    let keychain_saved = false;

    // 2. Acquire exclusive lock and write credentials.json atomically with 0600 mode
    let mut disk_saved = false;
    let _lock = FileLock::acquire(true);
    if let Some(path) = get_legacy_credentials_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }

            let tmp_path = parent.join(format!(".credentials.{}.tmp", std::process::id()));
            #[cfg(unix)]
            {
                let mut options = OpenOptions::new();
                options.write(true).create(true).truncate(true).mode(0o600);
                if let Ok(mut file) = options.open(&tmp_path) {
                    if file.write_all(json_str.as_bytes()).is_ok() && file.sync_all().is_ok() {
                        if fs::rename(&tmp_path, &path).is_ok() {
                            disk_saved = true;
                        }
                    }
                }
                let _ = fs::remove_file(&tmp_path);
            }
            #[cfg(not(unix))]
            {
                if fs::write(&path, &json_str).is_ok() {
                    disk_saved = true;
                }
            }
        }
    }

    if !keychain_saved && !disk_saved {
        return Err("Failed to save credentials to both OS Keychain and filesystem".to_string());
    }

    Ok(())
}

#[tauri::command]
pub async fn clear_credentials() -> Result<(), String> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER) {
            let _ = entry.delete_password();
        }
    }

    let _lock = FileLock::acquire(true);
    if let Some(path) = get_legacy_credentials_path() {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stored_credentials_serialization() {
        let creds = StoredCredentials {
            access_token: "imp_at_test123".to_string(),
            refresh_token: Some("imp_rt_test456".to_string()),
            access_expires_at: Some(1780000000.0),
            email: Some("admin@imperal.io".to_string()),
            user_id: Some("imp_u_test".to_string()),
            nickname: Some("Admin".to_string()),
            plan: Some("pro".to_string()),
            plan_status: Some("active".to_string()),
            api_url: Some("https://api.imperal.io".to_string()),
        };

        let json = serde_json::to_string(&creds).expect("serialize");
        let parsed: StoredCredentials = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(creds, parsed);
    }

    #[test]
    fn test_legacy_credentials_compatibility() {
        let legacy_json = r#"{
            "token": "imp_at_legacy",
            "refresh_token": "imp_rt_legacy",
            "expires_at": 1750000000.0,
            "email": "dev@imperal.io"
        }"#;

        let parsed: StoredCredentials = serde_json::from_str(legacy_json).expect("deserialize legacy");
        assert_eq!(parsed.access_token, "imp_at_legacy");
        assert_eq!(parsed.refresh_token.as_deref(), Some("imp_rt_legacy"));
        assert_eq!(parsed.access_expires_at, Some(1750000000.0));
        assert_eq!(parsed.email.as_deref(), Some("dev@imperal.io"));
    }
}
static REFRESH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn refresh_mutex() -> &'static tokio::sync::Mutex<()> {
    REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn decode_base64url_no_pad(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn jwt_claim_f64(token: &str, claim: &str) -> Option<f64> {
    let payload_b64 = token.trim().split('.').nth(1)?;
    let decoded = decode_base64url_no_pad(payload_b64)?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get(claim).and_then(|v| v.as_f64())
}

/// Extract the `exp` UNIX timestamp (seconds) from a JWT access token without verifying signature.
pub fn jwt_exp_unix(token: &str) -> Option<f64> {
    jwt_claim_f64(token, "exp")
}

/// Extract the `iat` UNIX timestamp (seconds) from a JWT access token without verifying signature.
pub fn jwt_iat_unix(token: &str) -> Option<f64> {
    jwt_claim_f64(token, "iat")
}

fn unix_now_secs() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Returns true if the stored access token is missing or will expire within `leeway_secs`.
pub fn is_token_expiring_soon(creds: &StoredCredentials, leeway_secs: f64) -> bool {
    let token = creds.access_token.trim();
    if token.is_empty() {
        return true;
    }
    let now = unix_now_secs();
    let exp = jwt_exp_unix(token).or(creds.access_expires_at);
    match exp {
        Some(ts) if ts > 0.0 => now + leeway_secs >= ts,
        _ => false,
    }
}

/// Single-flight JWT refresh against `{gateway_url}/v1/auth/refresh`.
/// Safe to call concurrently from many Tauri commands and `gateway_http_request`.
pub async fn refresh_credentials_if_needed(
    gateway_url: &str,
    force: bool,
) -> Result<StoredCredentials, String> {
    let current = get_credentials().await?;
    if !force && !is_token_expiring_soon(&current, 60.0) {
        return Ok(current);
    }

    let _guard = refresh_mutex().lock().await;

    // Re-read BOTH stores after acquiring lock: another concurrent request or CLI (`webbee` / `imperal-mcp`)
    // may have already rotated credentials on disk or in Keychain.
    let kc = read_keychain_credentials();
    let disk = read_disk_credentials();
    let (latest, disk_won) = select_fresher_credentials(kc.clone(), disk.clone(), unix_now_secs())
        .unwrap_or_else(|| (StoredCredentials::default(), false));

    if disk_won && !latest.access_token.trim().is_empty() {
        sync_keychain_best_effort(&latest);
    }

    if !force && !is_token_expiring_soon(&latest, 60.0) {
        return Ok(latest);
    }
    // Even under `force`, if either store now has a different fresh token (e.g. rotated by CLI or
    // another concurrent request while we waited), adopt and sync it instead of reusing an old RT.
    for cand in [Some(&latest), disk.as_ref(), kc.as_ref()]
        .into_iter()
        .flatten()
    {
        if force
            && !cand.access_token.trim().is_empty()
            && cand.access_token != current.access_token
            && !is_token_expiring_soon(cand, 30.0)
        {
            let _ = save_credentials(cand.clone()).await;
            return Ok(cand.clone());
        }
    }

    // Collect distinct candidate refresh tokens (fresher store first, fallback to the other store).
    let mut candidate_rts: Vec<String> = Vec::new();
    for source in [Some(&latest), disk.as_ref(), kc.as_ref()]
        .into_iter()
        .flatten()
    {
        if let Some(rt) = source
            .refresh_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !candidate_rts.iter().any(|existing| existing == rt) {
                candidate_rts.push(rt.to_string());
            }
        }
    }

    if candidate_rts.is_empty() {
        if !force && !latest.access_token.trim().is_empty() {
            return Ok(latest);
        }
        return Err("Session expired — please sign in again".to_string());
    }

    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() {
        "https://auth.imperal.io"
    } else {
        gw
    };
    let validated_refresh_url =
        crate::http_proxy::validate_gateway_url(&format!("{}/v1/auth/refresh", gw))?;
    let url = validated_refresh_url.as_str().to_string();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to build refresh HTTP client: {}", e))?;

    let mut payload_opt: Option<serde_json::Value> = None;
    let mut last_err: Option<String> = None;

    for rt in &candidate_rts {
        #[cfg(target_os = "ios")]
        let (surface, device_type, os_name, device_name) =
            ("ios", "mobile", "iOS", "Webbee iPhone");
        #[cfg(target_os = "android")]
        let (surface, device_type, os_name, device_name) =
            ("android-phone", "mobile", "Android", "Webbee Android");
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        let (surface, device_type, os_name, device_name) =
            ("desktop", "desktop", std::env::consts::OS, "Webbee Desktop");

        let app_version = env!("CARGO_PKG_VERSION");
        let resp = match client
            .post(&url)
            .header("Accept", "application/json")
            .header("X-Imperal-Surface", surface)
            .header("X-Imperal-Device-Type", device_type)
            .header("X-Imperal-OS-Name", os_name)
            .header("X-Imperal-Device-Name", device_name)
            .header("X-Imperal-App-Version", app_version)
            .json(&serde_json::json!({
                "refresh_token": rt,
                "device_type": device_type,
                "os_name": os_name,
                "device_name": device_name,
                "app_version": app_version,
            }))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                last_err = Some(format!("Failed to refresh session: {}", e));
                continue;
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            last_err = Some(format!("Session refresh failed (HTTP {}): {}", status, body));
            continue;
        }

        match resp.json::<serde_json::Value>().await {
            Ok(val) => {
                payload_opt = Some(val);
                break;
            }
            Err(e) => {
                last_err = Some(format!("Invalid refresh response: {}", e));
            }
        }
    }

    let payload = match payload_opt {
        Some(p) => p,
        None => {
            return Err(last_err.unwrap_or_else(|| "Session refresh failed".to_string()));
        }
    };

    let new_access = payload
        .get("access_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Refresh response missing access_token".to_string())?
        .to_string();

    let new_refresh = payload
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or(latest.refresh_token.clone());

    let new_expires_at = jwt_exp_unix(&new_access)
        .or_else(|| payload.get("expires_at").and_then(|v| v.as_f64()))
        .or_else(|| {
            payload
                .get("expires_in")
                .and_then(|v| v.as_f64())
                .map(|secs| unix_now_secs() + secs)
        })
        .or(latest.access_expires_at);

    let updated = StoredCredentials {
        access_token: new_access,
        refresh_token: new_refresh,
        access_expires_at: new_expires_at,
        email: latest.email.clone(),
        user_id: latest.user_id.clone(),
        nickname: latest.nickname.clone(),
        plan: latest.plan.clone(),
        plan_status: latest.plan_status.clone(),
        api_url: latest.api_url.clone().or_else(|| Some(gw.to_string())),
    };

    let _ = save_credentials(updated.clone()).await;
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn refresh_stored_credentials(
    gateway_url: Option<String>,
    force: Option<bool>,
) -> Result<StoredCredentials, String> {
    let settings = crate::settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url);
    refresh_credentials_if_needed(gw, force.unwrap_or(false)).await
}

#[cfg(test)]
mod jwt_refresh_tests {
    use super::*;

    fn fake_jwt_with_exp(exp: i64) -> String {
        // {"alg":"HS256","typ":"JWT"} -> eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9
        let payload = format!(r#"{{"sub":"imp_test","exp":{}}}"#, exp);
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let bytes = payload.as_bytes();
        let mut enc = String::new();
        let mut i = 0;
        while i < bytes.len() {
            let b0 = bytes[i] as u32;
            let b1 = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
            let b2 = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            enc.push(TABLE[((n >> 18) & 63) as usize] as char);
            enc.push(TABLE[((n >> 12) & 63) as usize] as char);
            if i + 1 < bytes.len() {
                enc.push(TABLE[((n >> 6) & 63) as usize] as char);
            }
            if i + 2 < bytes.len() {
                enc.push(TABLE[(n & 63) as usize] as char);
            }
            i += 3;
        }
        format!("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.{}.sig", enc)
    }

    #[test]
    fn detects_expired_and_fresh_jwt() {
        let now = unix_now_secs() as i64;
        let expired = StoredCredentials {
            access_token: fake_jwt_with_exp(now - 120),
            ..Default::default()
        };
        assert!(is_token_expiring_soon(&expired, 60.0));

        let fresh = StoredCredentials {
            access_token: fake_jwt_with_exp(now + 600),
            ..Default::default()
        };
        assert!(!is_token_expiring_soon(&fresh, 60.0));
    }

    fn fake_jwt_with_iat_exp(iat: i64, exp: i64) -> String {
        let payload = format!(r#"{{"sub":"imp_test","iat":{},"exp":{}}}"#, iat, exp);
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let bytes = payload.as_bytes();
        let mut enc = String::new();
        let mut i = 0;
        while i < bytes.len() {
            let b0 = bytes[i] as u32;
            let b1 = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
            let b2 = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            enc.push(TABLE[((n >> 18) & 63) as usize] as char);
            enc.push(TABLE[((n >> 12) & 63) as usize] as char);
            if i + 1 < bytes.len() {
                enc.push(TABLE[((n >> 6) & 63) as usize] as char);
            }
            if i + 2 < bytes.len() {
                enc.push(TABLE[(n & 63) as usize] as char);
            }
            i += 3;
        }
        format!("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.{}.sig", enc)
    }

    #[test]
    fn select_fresher_prefers_valid_disk_over_expired_keychain() {
        let now = unix_now_secs();
        let stale_kc = StoredCredentials {
            access_token: fake_jwt_with_exp((now - 3600.0) as i64),
            refresh_token: Some("rt_old_revoked".to_string()),
            ..Default::default()
        };
        let fresh_disk = StoredCredentials {
            access_token: fake_jwt_with_exp((now + 900.0) as i64),
            refresh_token: Some("rt_fresh_cli".to_string()),
            ..Default::default()
        };

        let (chosen, disk_won) =
            select_fresher_credentials(Some(stale_kc), Some(fresh_disk.clone()), now)
                .expect("should select fresher");
        assert!(disk_won);
        assert_eq!(chosen.access_token, fresh_disk.access_token);
        assert_eq!(chosen.refresh_token.as_deref(), Some("rt_fresh_cli"));
    }

    #[test]
    fn select_fresher_prefers_newer_exp_and_iat_between_two_valid_tokens() {
        let now = unix_now_secs();
        let older_kc = StoredCredentials {
            access_token: fake_jwt_with_iat_exp((now - 600.0) as i64, (now + 300.0) as i64),
            refresh_token: Some("rt_kc".to_string()),
            ..Default::default()
        };
        let newer_disk = StoredCredentials {
            access_token: fake_jwt_with_iat_exp((now - 60.0) as i64, (now + 840.0) as i64),
            refresh_token: Some("rt_disk".to_string()),
            ..Default::default()
        };

        let (chosen, disk_won) =
            select_fresher_credentials(Some(older_kc), Some(newer_disk.clone()), now)
                .expect("should pick disk with later exp");
        assert!(disk_won);
        assert_eq!(chosen.refresh_token.as_deref(), Some("rt_disk"));

        let newer_kc = StoredCredentials {
            access_token: fake_jwt_with_iat_exp((now - 10.0) as i64, (now + 840.0) as i64),
            refresh_token: Some("rt_kc_new".to_string()),
            ..Default::default()
        };
        let (chosen2, disk_won2) =
            select_fresher_credentials(Some(newer_kc), Some(newer_disk), now)
                .expect("should keep keychain when exp equal and kc iat newer");
        assert!(!disk_won2);
        assert_eq!(chosen2.refresh_token.as_deref(), Some("rt_kc_new"));
    }
}
