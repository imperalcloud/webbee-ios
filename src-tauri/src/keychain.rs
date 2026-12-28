//! Single-owner sealed credential store & single-flight JWT refresh for Webbee Mobile (iOS / Rust).
//!
//! Security invariants (`imperal-auth-v2`):
//! 1. No plaintext `credentials.json` on iOS: credentials are sealed into `session.sealed`
//!    using AES-256-GCM (0600, atomic tmp + fsync + rename, `flock`), with the 32-byte sealing key
//!    stored in iOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` via Swift FFI).
//! 2. Legacy `credentials.json` (if present from an older build) is migrated once into
//!    `session.sealed` and deleted immediately.
//! 3. Single-flight refresh under `REFRESH_LOCK` + `flock`: always re-reads `session.sealed`
//!    from disk before hitting `/v1/auth/refresh`, never retries multiple candidate refresh tokens,
//!    and always sends `device_id`, canonical surface, and `X-Imperal-Proof` PoP header.
//! 4. Strict error classification: `AuthTerminal` (revoked/reused/invalid RT) clears local session
//!    and emits `imperal:auth_terminal` to UI; `Transient` (network/timeout/5xx/429) NEVER clears
//!    credentials and NEVER falls back to anonymous.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;
use zeroize::Zeroizing;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

use crate::config::{
    canonical_surface, default_device_name, device_type, os_name, validate_gateway_url, APP_VERSION,
    AUTH_PROTOCOL_VERSION, DEFAULT_GATEWAY_URL,
};

const SEAL_MAGIC: &[u8; 5] = b"IMPS1";
const SEAL_AAD: &[u8] = b"imperal-session-sealed-v1";
const SEAL_KEY_SERVICE: &str = "io.imperal.webbee.session_seal";
const SEAL_KEY_ACCOUNT: &str = "session_seal_key_v1";
const SEALED_FILENAME: &str = "session.sealed";
const LEGACY_FILENAME: &str = "credentials.json";
const LOCK_FILENAME: &str = "session.lock";

pub const AUTH_TERMINAL_EVENT: &str = "imperal:auth_terminal";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
static CACHED_SEAL_KEY: OnceLock<Mutex<Option<Zeroizing<[u8; 32]>>>> = OnceLock::new();
static REFRESH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[cfg(test)]
static TEST_OVERRIDE_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

pub fn set_app_handle(app: tauri::AppHandle) {
    let _ = APP_HANDLE.set(app);
}

fn refresh_mutex() -> &'static tokio::sync::Mutex<()> {
    REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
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
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default)]
    pub plan: Option<String>,
    #[serde(default)]
    pub plan_status: Option<String>,
    #[serde(default)]
    pub api_url: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
}

/// Safe metadata-only projection exposed to the WebView.
/// NEVER includes `access_token` or `refresh_token`.
#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq)]
pub struct PublicSessionInfo {
    pub signed_in: bool,
    pub has_refresh_token: bool,
    pub email: Option<String>,
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub plan: Option<String>,
    pub plan_status: Option<String>,
    pub api_url: Option<String>,
    pub session_id: Option<String>,
    pub account: Option<String>,
    pub access_expires_at: Option<f64>,
}

impl From<&StoredCredentials> for PublicSessionInfo {
    fn from(c: &StoredCredentials) -> Self {
        let has_at = !c.access_token.trim().is_empty();
        let has_rt = c
            .refresh_token
            .as_deref()
            .map(str::trim)
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        Self {
            signed_in: has_at || has_rt,
            has_refresh_token: has_rt,
            email: c.email.clone(),
            user_id: c
                .user_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .or_else(|| jwt_user_id(&c.access_token)),
            nickname: c.nickname.clone(),
            plan: c.plan.clone(),
            plan_status: c.plan_status.clone(),
            api_url: c.api_url.clone(),
            session_id: c.session_id.clone(),
            account: c.account.clone(),
            access_expires_at: effective_exp(c),
        }
    }
}

/// Strict separation of refresh/auth failures.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefreshError {
    /// Gateway explicitly rejected the refresh token/session as invalid/revoked/reused.
    /// Caller MUST clear local session and prompt user to sign in again.
    AuthTerminal {
        status: u16,
        code: String,
        message: String,
    },
    /// Temporary network, timeout, 429, or 5xx error.
    /// Caller MUST preserve local credentials and NEVER log the user out.
    Transient(String),
    /// No local credentials / refresh token exist.
    NoSession(String),
}

impl RefreshError {
    pub fn is_terminal(&self) -> bool {
        matches!(self, RefreshError::AuthTerminal { .. })
    }

    pub fn is_transient(&self) -> bool {
        matches!(self, RefreshError::Transient(_))
    }

    pub fn is_no_session(&self) -> bool {
        matches!(self, RefreshError::NoSession(_))
    }
}

impl fmt::Display for RefreshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RefreshError::AuthTerminal { code, message, .. } => {
                if code.is_empty() {
                    write!(f, "Session revoked: {}", message)
                } else {
                    write!(f, "Session revoked ({}): {}", code, message)
                }
            }
            RefreshError::Transient(msg) => write!(f, "Transient auth error: {}", msg),
            RefreshError::NoSession(msg) => write!(f, "{}", msg),
        }
    }
}

impl std::error::Error for RefreshError {}

impl From<RefreshError> for String {
    fn from(e: RefreshError) -> Self {
        e.to_string()
    }
}

fn get_storage_dir() -> Option<PathBuf> {
    #[cfg(test)]
    {
        if let Some(lock) = TEST_OVERRIDE_DIR.get() {
            if let Ok(guard) = lock.lock() {
                if let Some(ref d) = *guard {
                    return Some(d.clone());
                }
            }
        }
    }
    if let Some(dir) = APP_DATA_DIR.get() {
        return Some(dir.clone());
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        if let Some(dir) = dirs::data_local_dir() {
            return Some(dir.join("imperal"));
        }
        return dirs::home_dir().map(|h| h.join("Library").join("Application Support").join("imperal"));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        dirs::data_local_dir()
            .map(|d| d.join("io.imperal.webbee.ios"))
            .or_else(|| dirs::home_dir().map(|h| h.join(".imperal-ios")))
    }
}

fn sealed_path_in(dir: &Path) -> PathBuf {
    dir.join(SEALED_FILENAME)
}

fn legacy_path_in(dir: &Path) -> PathBuf {
    dir.join(LEGACY_FILENAME)
}

fn lock_path_in(dir: &Path) -> PathBuf {
    dir.join(LOCK_FILENAME)
}

pub struct FileLock {
    #[cfg(unix)]
    file: Option<fs::File>,
}

impl FileLock {
    pub fn acquire_in(dir: &Path, exclusive: bool) -> Self {
        #[cfg(unix)]
        {
            let lock_path = lock_path_in(dir);
            let _ = fs::create_dir_all(dir);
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
        FileLock {
            #[cfg(unix)]
            file: None,
        }
    }

    pub fn acquire(exclusive: bool) -> Self {
        if let Some(dir) = get_storage_dir() {
            Self::acquire_in(&dir, exclusive)
        } else {
            FileLock {
                #[cfg(unix)]
                file: None,
            }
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

fn load_or_create_seal_key() -> Result<Zeroizing<[u8; 32]>, String> {
    let cache = CACHED_SEAL_KEY.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(ref key) = *guard {
            return Ok(key.clone());
        }
    }

    #[cfg(target_os = "ios")]
    let key = {
        let b64 = crate::mobile_bridge::ios_keychain_get_or_create_secret(
            SEAL_KEY_SERVICE,
            SEAL_KEY_ACCOUNT,
            32,
        )
        .ok_or_else(|| "iOS Keychain sealing key unavailable".to_string())?;
        let raw = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|_| "Invalid base64 sealing key from iOS Keychain".to_string())?;
        if raw.len() != 32 {
            return Err(format!("Unexpected iOS Keychain sealing key length: {}", raw.len()));
        }
        let mut arr = Zeroizing::new([0u8; 32]);
        arr.copy_from_slice(&raw);
        arr
    };

    #[cfg(all(not(target_os = "ios"), not(test)))]
    let key = {
        let mut resolved: Option<Zeroizing<[u8; 32]>> = None;
        if let Ok(entry) = keyring::Entry::new(SEAL_KEY_SERVICE, SEAL_KEY_ACCOUNT) {
            if let Ok(existing) = entry.get_password() {
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(existing.trim()) {
                    if raw.len() == 32 {
                        let mut arr = Zeroizing::new([0u8; 32]);
                        arr.copy_from_slice(&raw);
                        resolved = Some(arr);
                    }
                }
            }
            if resolved.is_none() {
                let mut arr = Zeroizing::new([0u8; 32]);
                OsRng.fill_bytes(arr.as_mut());
                let b64 = base64::engine::general_purpose::STANDARD.encode(&*arr);
                if entry.set_password(&b64).is_ok() {
                    resolved = Some(arr);
                }
            }
        }
        match resolved {
            Some(k) => k,
            None => {
                // Non-iOS headless fallback (e.g. CI without Keychain)
                let mut arr = Zeroizing::new([0u8; 32]);
                OsRng.fill_bytes(arr.as_mut());
                arr
            }
        }
    };

    #[cfg(test)]
    let key = {
        let mut arr = Zeroizing::new([0u8; 32]);
        OsRng.fill_bytes(arr.as_mut());
        arr
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(key.clone());
    }
    Ok(key)
}

pub fn seal_bytes(plaintext: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| format!("AES key init error: {}", e))?;
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: SEAL_AAD,
            },
        )
        .map_err(|_| "Failed to encrypt session.sealed".to_string())?;

    let mut out = Vec::with_capacity(SEAL_MAGIC.len() + nonce_bytes.len() + ciphertext.len());
    out.extend_from_slice(SEAL_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn unseal_bytes(sealed: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, String> {
    let header_len = SEAL_MAGIC.len() + 12;
    if sealed.len() <= header_len || &sealed[..SEAL_MAGIC.len()] != SEAL_MAGIC {
        return Err("Invalid session.sealed header".to_string());
    }
    let nonce = Nonce::from_slice(&sealed[SEAL_MAGIC.len()..header_len]);
    let ciphertext = &sealed[header_len..];
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| format!("AES key init error: {}", e))?;
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: ciphertext,
                aad: SEAL_AAD,
            },
        )
        .map_err(|_| "Failed to decrypt session.sealed".to_string())
}

fn has_any_token(c: &StoredCredentials) -> bool {
    !c.access_token.trim().is_empty()
        || c.refresh_token
            .as_deref()
            .map(str::trim)
            .map(|s| !s.is_empty())
            .unwrap_or(false)
}

fn write_sealed_locked(dir: &Path, creds: &StoredCredentials, key: &[u8; 32]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed creating app data dir: {}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }

    let json = serde_json::to_vec(creds).map_err(|e| e.to_string())?;
    let sealed = seal_bytes(&json, key)?;
    let path = sealed_path_in(dir);
    let tmp_path = dir.join(format!(
        ".session.sealed.{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));

    #[cfg(unix)]
    {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = options
            .open(&tmp_path)
            .map_err(|e| format!("Failed opening tmp sealed file: {}", e))?;
        file.write_all(&sealed)
            .and_then(|_| file.sync_all())
            .map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("Failed writing session.sealed: {}", e)
            })?;
        fs::rename(&tmp_path, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed atomic rename of session.sealed: {}", e)
        })?;
    }
    #[cfg(not(unix))]
    {
        fs::write(&tmp_path, &sealed).map_err(|e| e.to_string())?;
        fs::rename(&tmp_path, &path).map_err(|e| e.to_string())?;
    }

    // Ensure no legacy plaintext credentials.json remains on disk
    let legacy = legacy_path_in(dir);
    if legacy.exists() {
        let _ = fs::remove_file(&legacy);
    }

    Ok(())
}

fn read_sealed_locked(dir: &Path, key: &[u8; 32]) -> Option<StoredCredentials> {
    let path = sealed_path_in(dir);
    if path.exists() {
        let bytes = fs::read(&path).ok()?;
        let plaintext = unseal_bytes(&bytes, key).ok()?;
        let creds = serde_json::from_slice::<StoredCredentials>(&plaintext).ok()?;
        if has_any_token(&creds) {
            return Some(creds);
        }
        return None;
    }

    // One-time migration from legacy plaintext credentials.json -> session.sealed, then delete plaintext.
    let legacy = legacy_path_in(dir);
    if legacy.exists() {
        if let Ok(content) = fs::read_to_string(&legacy) {
            if let Ok(creds) = serde_json::from_str::<StoredCredentials>(&content) {
                if has_any_token(&creds) {
                    let _ = write_sealed_locked(dir, &creds, key);
                    let _ = fs::remove_file(&legacy);
                    return Some(creds);
                }
            }
        }
        let _ = fs::remove_file(&legacy);
    }
    None
}

/// Internal-only: loads the sealed session credentials for Rust gateway callers.
/// Never exposed directly to WebView JavaScript.
pub fn load_stored_credentials_sync() -> Option<StoredCredentials> {
    let dir = get_storage_dir()?;
    let key = load_or_create_seal_key().ok()?;
    let _lock = FileLock::acquire_in(&dir, false);
    read_sealed_locked(&dir, &key)
}

/// Internal-only: seals and atomically persists session credentials into `session.sealed`.
pub fn save_stored_credentials_sync(creds: &StoredCredentials) -> Result<(), String> {
    let dir = get_storage_dir().ok_or_else(|| "App storage directory unavailable".to_string())?;
    let key = load_or_create_seal_key()?;
    let _lock = FileLock::acquire_in(&dir, true);
    write_sealed_locked(&dir, creds, &key)?;
    if let Some(uid) = creds
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let _ = crate::local_store::enforce_single_active_user_store(uid);
    }
    let hint = creds
        .email
        .as_deref()
        .or(creds.account.as_deref())
        .or(creds.nickname.as_deref());
    crate::settings_store::sync_last_account_sync(hint);
    Ok(())
}

/// Internal-only: deletes `session.sealed` (and any leftover legacy `credentials.json`).
pub fn clear_stored_credentials_sync() -> Result<(), String> {
    let _ = crate::local_store::wipe_all_local_stores();
    let Some(dir) = get_storage_dir() else {
        crate::settings_store::sync_last_account_sync(None);
        return Ok(());
    };
    let _lock = FileLock::acquire_in(&dir, true);
    for fname in [SEALED_FILENAME, LEGACY_FILENAME] {
        let p = dir.join(fname);
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
    crate::settings_store::sync_last_account_sync(None);
    Ok(())
}

fn emit_auth_terminal_event(code: &str, message: &str) {
    if let Some(app) = APP_HANDLE.get() {
        let _ = app.emit(
            AUTH_TERMINAL_EVENT,
            serde_json::json!({
                "code": code,
                "message": message,
            }),
        );
    }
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

/// Extracts a string claim (e.g. `sub`, `user_id`, `imperal_id`) from a JWT payload without verifying signature.
pub fn jwt_claim_string(jwt: &str, claim: &str) -> Option<String> {
    let payload_b64 = jwt.trim().split('.').nth(1)?;
    let decoded = decode_base64url_no_pad(payload_b64)?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get(claim)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Resolves the canonical `imperal_id` (`user_id`) from a JWT access token (`imperal_id` -> `user_id` -> `sub`).
pub fn jwt_user_id(jwt: &str) -> Option<String> {
    jwt_claim_string(jwt, "imperal_id")
        .or_else(|| jwt_claim_string(jwt, "user_id"))
        .or_else(|| jwt_claim_string(jwt, "sub"))
}

fn jwt_claim_f64(token: &str, claim: &str) -> Option<f64> {
    let payload_b64 = token.trim().split('.').nth(1)?;
    let decoded = decode_base64url_no_pad(payload_b64)?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get(claim).and_then(|v| v.as_f64())
}

pub fn jwt_exp_unix(token: &str) -> Option<f64> {
    jwt_claim_f64(token, "exp")
}

#[allow(dead_code)]
pub fn jwt_iat_unix(token: &str) -> Option<f64> {
    jwt_claim_f64(token, "iat")
}

fn effective_exp(creds: &StoredCredentials) -> Option<f64> {
    jwt_exp_unix(&creds.access_token)
        .or(creds.access_expires_at)
        .filter(|ts| *ts > 0.0)
}

pub fn unix_now_secs() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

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

/// Terminal auth error codes returned by `/v1/auth/refresh` that prove the session is dead.
const TERMINAL_REFRESH_CODES: &[&str] = &[
    "session_revoked",
    "token_revoked",
    "refresh_token_revoked",
    "rotated_reuse_detected",
    "refresh_token_reused",
    "reuse_detected",
    "user_inactive",
    "invalid_refresh_token",
    "invalid_token",
    "refresh_token_expired",
    "refresh_token_invalid",
    "invalid_grant",
    "session_not_found",
    "account_disabled",
];

/// Returns true when `/v1/auth/refresh` reports a concurrent rotation race (`HTTP 409` / `refresh_in_progress`
/// / `claim_race_lost` or a dynamic code from `/.well-known/auth-config`), which MUST be retried with jitter
/// and NEVER log the user out.
pub fn is_refresh_in_progress_response_with_policy(
    status: u16,
    body: &str,
    dynamic_retryable_codes: &[String],
) -> bool {
    if status == 409 {
        return true;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        let code = val
            .get("code")
            .or_else(|| val.get("error_code"))
            .or_else(|| val.get("error"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let reason = val
            .get("reason")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if code == "refresh_in_progress"
            || reason == "claim_race_lost"
            || dynamic_retryable_codes.iter().any(|c| {
                let lc = c.trim().to_ascii_lowercase();
                !lc.is_empty() && (code == lc || reason == lc)
            })
        {
            return true;
        }
    }
    false
}

/// Backward-compatible wrapper using built-in refresh conflict defaults.
pub fn is_refresh_in_progress_response(status: u16, body: &str) -> bool {
    is_refresh_in_progress_response_with_policy(status, body, &[])
}

/// Pure classifier separating `AuthTerminal` from `Transient` HTTP responses on `/v1/auth/refresh`.
///
/// Zero false-logout guarantee:
/// - `409 refresh_in_progress`, `429`, `5xx`, Cloudflare/WAF `403`, and bare proxy `401` without
///   `terminal: true` or a known terminal error code are ALWAYS `Transient` and NEVER wipe Keychain.
/// - Dynamic `retryable_codes` and `terminal_codes` from `GET /v1/auth/.well-known/auth-config` are honored.
/// - Only explicit `terminal: true`, or `401`/`400` carrying a known terminal revocation/reuse code,
///   is classified as `AuthTerminal`.
pub fn classify_refresh_http_error_with_policy(
    status: u16,
    body: &str,
    dynamic_retryable_codes: &[String],
    dynamic_terminal_codes: &[String],
) -> RefreshError {
    let mut code = String::new();
    let mut reason = String::new();
    let mut message = String::new();
    let mut explicit_terminal: Option<bool> = None;
    let mut explicit_retryable: Option<bool> = None;

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(c) = val
            .get("code")
            .or_else(|| val.get("error_code"))
            .or_else(|| val.get("error"))
            .and_then(|v| v.as_str())
        {
            code = c.trim().to_ascii_lowercase();
        }
        if let Some(r) = val.get("reason").and_then(|v| v.as_str()) {
            reason = r.trim().to_ascii_lowercase();
        }
        if let Some(m) = val
            .get("detail")
            .or_else(|| val.get("message"))
            .or_else(|| val.get("error_description"))
            .or_else(|| val.get("error"))
            .and_then(|v| v.as_str())
        {
            message = m.trim().to_string();
        }
        explicit_terminal = val.get("terminal").and_then(|v| v.as_bool());
        explicit_retryable = val.get("retryable").and_then(|v| v.as_bool());
    }

    if message.is_empty() {
        message = body.trim().chars().take(240).collect();
    }

    let is_dynamic_retryable = dynamic_retryable_codes.iter().any(|c| {
        let lc = c.trim().to_ascii_lowercase();
        !lc.is_empty() && (code == lc || reason == lc)
    });

    // HTTP 409 refresh_in_progress / claim_race_lost, 429, 5xx, dynamic retryable_codes,
    // or explicit `terminal: false` / `retryable: true` are ALWAYS transient — never log out!
    if status == 409
        || status == 429
        || status >= 500
        || status == 0
        || code == "refresh_in_progress"
        || reason == "claim_race_lost"
        || is_dynamic_retryable
        || explicit_terminal == Some(false)
        || explicit_retryable == Some(true)
    {
        return RefreshError::Transient(format!("HTTP {}: {}", status, message));
    }

    let body_low = body.to_ascii_lowercase();
    let has_terminal_code = TERMINAL_REFRESH_CODES
        .iter()
        .any(|t| code == *t || reason == *t || body_low.contains(t))
        || dynamic_terminal_codes.iter().any(|t| {
            let lt = t.trim().to_ascii_lowercase();
            !lt.is_empty() && (code == lt || reason == lt)
        });

    // Only explicit `terminal: true`, or HTTP 401/400 with a recognized terminal revocation/reuse code => AuthTerminal.
    // Bare proxy 401 and WAF 403 without `terminal: true` remain Transient so credentials are never wiped falsely.
    if explicit_terminal == Some(true)
        || ((status == 401 || status == 400) && has_terminal_code)
    {
        return RefreshError::AuthTerminal {
            status,
            code: if code.is_empty() {
                if reason.is_empty() {
                    "invalid_refresh_token".to_string()
                } else {
                    reason
                }
            } else {
                code
            },
            message: if message.is_empty() {
                format!("HTTP {}", status)
            } else {
                message
            },
        };
    }

    RefreshError::Transient(format!("HTTP {}: {}", status, message))
}

/// Backward-compatible classifier using built-in defaults.
pub fn classify_refresh_http_error(status: u16, body: &str) -> RefreshError {
    classify_refresh_http_error_with_policy(status, body, &[], &[])
}

/// Single-flight JWT refresh against `{gateway_url}/v1/auth/refresh`.
///
/// Guarantees:
/// - Acquires `REFRESH_LOCK` + `flock` and ALWAYS re-reads `session.sealed` from disk before
///   contacting the gateway.
/// - Uses ONLY the single current `refresh_token` (zero multi-RT retry loops).
/// - Sends `device_id`, canonical surface, and `X-Imperal-Proof`.
/// - Clears local credentials + emits `imperal:auth_terminal` ONLY on `RefreshError::AuthTerminal`.
/// - Preserves local credentials on `RefreshError::Transient`.
pub async fn refresh_credentials_if_needed(
    gateway_url: &str,
    force: bool,
) -> Result<StoredCredentials, RefreshError> {
    let current = load_stored_credentials_sync()
        .ok_or_else(|| RefreshError::NoSession("Not signed in".to_string()))?;

    if !force && !is_token_expiring_soon(&current, 60.0) {
        return Ok(current);
    }

    let _guard = refresh_mutex().lock().await;

    // ALWAYS re-read session.sealed from disk after acquiring the single-flight lock.
    let latest = load_stored_credentials_sync()
        .ok_or_else(|| RefreshError::NoSession("Not signed in".to_string()))?;

    if !force && !is_token_expiring_soon(&latest, 60.0) {
        return Ok(latest);
    }

    // If another concurrent caller already rotated the token on disk while we waited,
    // adopt it immediately without reusing the previous RT.
    if force
        && !latest.access_token.trim().is_empty()
        && latest.access_token != current.access_token
        && !is_token_expiring_soon(&latest, 30.0)
    {
        return Ok(latest);
    }

    let rt = latest
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let Some(rt) = rt else {
        if !force && !latest.access_token.trim().is_empty() {
            return Ok(latest);
        }
        let err = RefreshError::AuthTerminal {
            status: 401,
            code: "missing_refresh_token".to_string(),
            message: "Session expired — please sign in again".to_string(),
        };
        let _ = clear_stored_credentials_sync();
        emit_auth_terminal_event("missing_refresh_token", "Session expired — please sign in again");
        return Err(err);
    };

    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() {
        DEFAULT_GATEWAY_URL
    } else {
        gw
    };
    let validated_refresh_url = validate_gateway_url(&format!("{}/v1/auth/refresh", gw))
        .map_err(RefreshError::Transient)?;
    let url = validated_refresh_url.as_str().to_string();

    let client = crate::gateway::http_client().map_err(RefreshError::Transient)?;
    let device_id = crate::device_key::get_or_create_device_id();
    let surface = canonical_surface();

    let discovery_opt = crate::gateway::fetch_auth_discovery(Some(gw), false).await.ok();
    let mut active_rt = rt;
    let build_refresh_body = |refresh_tok: &str| -> Result<Vec<u8>, RefreshError> {
        let mut req_body = serde_json::json!({
            "refresh_token": refresh_tok,
            "device_id": device_id,
            "surface": surface,
            "device_type": device_type(),
            "os_name": os_name(),
            "device_name": default_device_name(),
            "app_version": APP_VERSION,
            "auth_protocol": AUTH_PROTOCOL_VERSION,
        });

        // Attach PQ-hybrid KEM payload (`pq_kem`: X25519-MLKEM768 or X25519) whenever gateway
        // discovery publishes active `kem_keys` (validated & decapsulated on /v1/auth/refresh).
        if let Some(ref discovery) = discovery_opt {
            if let Some(pq_kem) = crate::device_key::encapsulate_for_discovery(discovery) {
                if let Ok(kem_val) = serde_json::to_value(&pq_kem) {
                    req_body["pq_kem"] = kem_val;
                }
            }
        }

        serde_json::to_vec(&req_body)
            .map_err(|e| RefreshError::Transient(format!("Failed encoding refresh request: {}", e)))
    };

    let mut body_bytes = build_refresh_body(&active_rt)?;
    let refresh_policy = discovery_opt
        .as_ref()
        .and_then(|d| d.refresh.as_ref());
    let backoff_schedule_ms: Vec<u64> = refresh_policy
        .map(|p| p.effective_backoff_ms())
        .unwrap_or_else(|| vec![180, 420, 850]);
    let dynamic_retryable_codes: Vec<String> = refresh_policy
        .map(|p| p.retryable_codes.clone())
        .unwrap_or_default();
    let dynamic_terminal_codes: Vec<String> = refresh_policy
        .map(|p| p.terminal_codes.clone())
        .unwrap_or_default();
    let mut attempt: u32 = 0;
    let max_attempts: u32 = refresh_policy
        .map(|p| p.effective_max_attempts())
        .unwrap_or(4);
    let payload: serde_json::Value = loop {
        // On retry after HTTP 409 refresh_in_progress, re-read session.sealed first in case
        // another concurrent process/extension already persisted the rotated tokens.
        if attempt > 0 {
            if let Some(reloaded) = load_stored_credentials_sync() {
                if !reloaded.access_token.trim().is_empty()
                    && reloaded.access_token != latest.access_token
                    && !is_token_expiring_soon(&reloaded, 30.0)
                {
                    return Ok(reloaded);
                }
                if let Some(disk_rt) = reloaded
                    .refresh_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if disk_rt != active_rt {
                        active_rt = disk_rt.to_string();
                        body_bytes = build_refresh_body(&active_rt)?;
                    }
                }
            }
        }

        let mut req = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .header("X-Imperal-Surface", surface)
            .header("X-Imperal-Device-Id", &device_id)
            .header("X-Imperal-Device-Type", device_type())
            .header("X-Imperal-OS-Name", os_name())
            .header("X-Imperal-Device-Name", default_device_name())
            .header("X-Imperal-App-Version", APP_VERSION)
            .header("X-Imperal-Auth-Protocol", AUTH_PROTOCOL_VERSION);

        if let Some(ref acct) = latest.account {
            if !acct.trim().is_empty() {
                req = req.header("X-Imperal-Account", acct.trim());
            }
        }

        if let Ok(pop) = crate::device_key::build_pop_header("POST", "/v1/auth/refresh", &body_bytes) {
            req = req.header("X-Imperal-Proof", pop);
        }

        let resp = req
            .body(body_bytes.clone())
            .send()
            .await
            .map_err(|e| RefreshError::Transient(format!("Failed to refresh session: {}", e)))?;

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            if is_refresh_in_progress_response_with_policy(status, &body, &dynamic_retryable_codes)
                && attempt + 1 < max_attempts
            {
                let idx = (attempt as usize).min(backoff_schedule_ms.len().saturating_sub(1));
                let base_ms = backoff_schedule_ms[idx];
                let jitter_ms: u64 = 25 + (uuid::Uuid::new_v4().as_u128() % 115) as u64;
                tokio::time::sleep(std::time::Duration::from_millis(base_ms + jitter_ms)).await;
                attempt += 1;
                continue;
            }
            let classified = classify_refresh_http_error_with_policy(
                status,
                &body,
                &dynamic_retryable_codes,
                &dynamic_terminal_codes,
            );
            if let RefreshError::AuthTerminal {
                ref code,
                ref message,
                ..
            } = classified
            {
                let _ = clear_stored_credentials_sync();
                emit_auth_terminal_event(code, message);
            }
            return Err(classified);
        }

        break resp
            .json()
            .await
            .map_err(|e| RefreshError::Transient(format!("Invalid refresh response JSON: {}", e)))?;
    };

    let new_access = payload
        .get("access_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| RefreshError::Transient("Refresh response missing access_token".to_string()))?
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

    let new_session_id = payload
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or(latest.session_id.clone());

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
        session_id: new_session_id,
        account: latest.account.clone(),
    };

    let _ = save_stored_credentials_sync(&updated);
    Ok(updated)
}

/// Safe Tauri command: returns session metadata ONLY (zero raw tokens exposed to WebView).
#[tauri::command]
pub async fn get_session_info() -> Result<PublicSessionInfo, String> {
    let creds = load_stored_credentials_sync();
    if let Some(ref c) = creds {
        let hint = c
            .email
            .as_deref()
            .or(c.account.as_deref())
            .or(c.nickname.as_deref());
        crate::settings_store::sync_last_account_sync(hint);
    }
    Ok(creds
        .as_ref()
        .map(PublicSessionInfo::from)
        .unwrap_or_default())
}

/// Legacy command name kept for compatibility with callers expecting session metadata,
/// but strictly returns NO `access_token` / NO `refresh_token`.
#[tauri::command]
pub async fn get_credentials() -> Result<PublicSessionInfo, String> {
    get_session_info().await
}

#[tauri::command]
pub async fn clear_credentials() -> Result<(), String> {
    clear_stored_credentials_sync()
}

/// Triggers a controlled single-flight refresh and returns safe metadata (never raw JWT).
#[tauri::command(rename_all = "snake_case")]
pub async fn refresh_stored_credentials(
    gateway_url: Option<String>,
    force: Option<bool>,
) -> Result<PublicSessionInfo, String> {
    let settings = crate::settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url);
    let updated = refresh_credentials_if_needed(gw, force.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())?;
    Ok(PublicSessionInfo::from(&updated))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_jwt_with_exp(exp: i64) -> String {
        let payload = format!(r#"{{"sub":"imp_test","exp":{}}}"#, exp);
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.as_bytes());
        format!("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.{}.sig", enc)
    }

    #[test]
    fn aes_256_gcm_seal_and_unseal_roundtrip_and_tamper_fail() {
        let key = [0x42u8; 32];
        let creds = StoredCredentials {
            access_token: "imp_at_secret".to_string(),
            refresh_token: Some("imp_rt_secret".to_string()),
            access_expires_at: Some(1_790_000_000.0),
            email: Some("owner@imperal.io".to_string()),
            user_id: Some("imp_u_1".to_string()),
            ..Default::default()
        };
        let raw = serde_json::to_vec(&creds).unwrap();
        let sealed = seal_bytes(&raw, &key).expect("seal");
        assert!(sealed.starts_with(SEAL_MAGIC));
        // Plaintext secret must NEVER appear inside sealed ciphertext
        let sealed_str = String::from_utf8_lossy(&sealed);
        assert!(!sealed_str.contains("imp_rt_secret"));
        assert!(!sealed_str.contains("imp_at_secret"));

        let opened = unseal_bytes(&sealed, &key).expect("unseal");
        let parsed: StoredCredentials = serde_json::from_slice(&opened).unwrap();
        assert_eq!(parsed, creds);

        // Wrong key or tampered byte fails
        let mut wrong_key = key;
        wrong_key[0] ^= 1;
        assert!(unseal_bytes(&sealed, &wrong_key).is_err());

        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xFF;
        assert!(unseal_bytes(&tampered, &key).is_err());
    }

    #[test]
    fn public_session_info_never_contains_raw_tokens() {
        let creds = StoredCredentials {
            access_token: "eyJ_super_secret_jwt".to_string(),
            refresh_token: Some("imp_rt_super_secret".to_string()),
            email: Some("admin@imperal.io".to_string()),
            user_id: Some("imp_u_admin".to_string()),
            ..Default::default()
        };
        let pub_info = PublicSessionInfo::from(&creds);
        let serialized = serde_json::to_string(&pub_info).unwrap();
        assert!(pub_info.signed_in);
        assert!(pub_info.has_refresh_token);
        assert!(!serialized.contains("eyJ_super_secret_jwt"));
        assert!(!serialized.contains("imp_rt_super_secret"));
    }

    #[test]
    fn classifies_terminal_vs_transient_refresh_errors() {
        // 409 refresh_in_progress / claim_race_lost, 5xx and 429 MUST NEVER trigger AuthTerminal (zero false logouts!)
        let race_409 = r#"{"code":"refresh_in_progress","error":"refresh_in_progress","reason":"claim_race_lost","terminal":false,"retryable":true}"#;
        assert!(is_refresh_in_progress_response(409, race_409));
        assert!(classify_refresh_http_error(409, race_409).is_transient());
        assert!(classify_refresh_http_error(401, r#"{"detail":"temp","terminal":false,"retryable":true}"#).is_transient());
        assert!(classify_refresh_http_error(500, r#"{"error":"internal_error"}"#).is_transient());
        assert!(classify_refresh_http_error(502, "Bad Gateway").is_transient());
        assert!(classify_refresh_http_error(503, "Service Unavailable").is_transient());
        assert!(classify_refresh_http_error(429, r#"{"error":"rate_limited"}"#).is_transient());

        // Bare proxy 401 and Cloudflare/WAF 403 without terminal:true MUST stay Transient (zero false logouts!)
        assert!(classify_refresh_http_error(401, "Unauthorized").is_transient());
        assert!(classify_refresh_http_error(403, "<html>Cloudflare WAF blocked</html>").is_transient());

        // Dynamic policy codes from /.well-known/auth-config are honored
        let dyn_retry = vec!["rotation_lock_busy".to_string()];
        let dyn_term = vec!["custom_session_killed".to_string()];
        assert!(is_refresh_in_progress_response_with_policy(
            503,
            r#"{"code":"rotation_lock_busy"}"#,
            &dyn_retry
        ));
        assert!(classify_refresh_http_error_with_policy(
            401,
            r#"{"code":"rotation_lock_busy"}"#,
            &dyn_retry,
            &dyn_term
        )
        .is_transient());
        assert!(classify_refresh_http_error_with_policy(
            401,
            r#"{"code":"custom_session_killed"}"#,
            &dyn_retry,
            &dyn_term
        )
        .is_terminal());

        // Explicit terminal:true or terminal revocation/reuse codes MUST be AuthTerminal
        assert!(classify_refresh_http_error(401, r#"{"code":"revoked","reason":"session_revoked","terminal":true}"#).is_terminal());
        for code in [
            "session_revoked",
            "token_revoked",
            "rotated_reuse_detected",
            "user_inactive",
            "invalid_refresh_token",
        ] {
            let body = format!(r#"{{"code":"{}","detail":"revoked"}}"#, code);
            assert!(
                classify_refresh_http_error(400, &body).is_terminal(),
                "400 {} must be terminal",
                code
            );
            assert!(
                classify_refresh_http_error(401, &body).is_terminal(),
                "401 {} must be terminal",
                code
            );
        }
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

    #[test]
    fn sealed_disk_storage_migrates_legacy_plaintext_and_deletes_it() {
        let tmp = std::env::temp_dir().join(format!("webbee_seal_test_{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&tmp).unwrap();
        let key = [0x77u8; 32];

        // Plant a legacy plaintext credentials.json
        let legacy_path = legacy_path_in(&tmp);
        fs::write(
            &legacy_path,
            r#"{"access_token":"legacy_at","refresh_token":"legacy_rt","email":"u@imperal.io"}"#,
        )
        .unwrap();
        assert!(legacy_path.exists());

        // Reading migrates to session.sealed and deletes credentials.json
        let loaded = read_sealed_locked(&tmp, &key).expect("migrated creds");
        assert_eq!(loaded.access_token, "legacy_at");
        assert_eq!(loaded.refresh_token.as_deref(), Some("legacy_rt"));
        assert!(sealed_path_in(&tmp).exists());
        assert!(!legacy_path.exists(), "plaintext credentials.json must be deleted after migration");

        let _ = fs::remove_dir_all(&tmp);
    }
}
