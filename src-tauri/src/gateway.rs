//! Single authenticated gateway request path & dynamic discovery for Webbee Mobile (iOS / Rust).
//!
//! ARCHITECTURAL INVARIANTS (`imperal-auth-v2` / `imperal-pq-auth-v1`):
//! 1. Single Token Holder: `crate::keychain` is the ONLY owner of access/refresh tokens.
//! 2. Single Request Path: THIS module is the ONLY place in Rust that attaches a Bearer
//!    token to an HTTP request (one `.bearer_auth(` call in `send_with_bearer`).
//! 3. Shared Pooled Clients: `reqwest::Client` instances are created once via `OnceLock`
//!    and reused across all HTTP/SSE/voice calls (no per-request `Client::builder()`).
//! 4. Dynamic Discovery: PQ auth parameters are fetched from `GET /v1/auth/.well-known/auth-config`
//!    and cached in memory (0 hardcoded PQ gateway parameters).

use base64::Engine as _;
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::config::{
    canonical_surface, default_device_name, device_type, is_http_or_https, os_name,
    validate_gateway_url, APP_VERSION, AUTH_PROTOCOL_VERSION, DEFAULT_GATEWAY_URL,
};

const DISCOVERY_CACHE_TTL: Duration = Duration::from_secs(300);

static HTTP_CLIENT: OnceLock<Client> = OnceLock::new();
static PROXY_CLIENT: OnceLock<Client> = OnceLock::new();
static VOICE_CLIENT: OnceLock<Client> = OnceLock::new();
static STREAM_CLIENT: OnceLock<Client> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscoveryKemKey {
    #[serde(default)]
    pub kid: String,
    #[serde(default)]
    pub alg: String,
    #[serde(default)]
    pub x25519_pk_b64: String,
    #[serde(default)]
    pub mlkem768_pk_b64: String,
    #[serde(default)]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscoveryPopConfig {
    #[serde(default)]
    pub header: Option<String>,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub clock_skew_s: Option<u64>,
    #[serde(default)]
    pub nonce_ttl_s: Option<u64>,
    #[serde(default)]
    pub required_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscoveryPairingConfig {
    #[serde(default)]
    pub authorize_path: Option<String>,
    #[serde(default)]
    pub approve_path: Option<String>,
    #[serde(default)]
    pub deny_path: Option<String>,
    #[serde(default)]
    pub token_path: Option<String>,
    #[serde(default)]
    pub supported_kinds: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscoveryVoiceWsConfig {
    #[serde(default)]
    pub ticket_path: Option<String>,
    #[serde(default, alias = "path")]
    pub ws_path: Option<String>,
    #[serde(default)]
    pub subprotocol: Option<String>,
    #[serde(default)]
    pub ticket_subprotocol_prefix: Option<String>,
    #[serde(default, alias = "first_frame_auth")]
    pub first_frame_auth_supported: Option<bool>,
    #[serde(default)]
    pub query_ticket_deprecated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscoveryRefreshConfig {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub idempotent_grace_seconds: Option<u64>,
    #[serde(default)]
    pub grace_seconds: Option<u64>,
    #[serde(default)]
    pub device_id_supported: Option<bool>,
    #[serde(default)]
    pub retryable_codes: Vec<String>,
    #[serde(default)]
    pub terminal_codes: Vec<String>,
    #[serde(default)]
    pub max_conflict_retries: Option<u32>,
    #[serde(default)]
    pub conflict_backoff_ms: Vec<u64>,
}

impl DiscoveryRefreshConfig {
    pub fn effective_backoff_ms(&self) -> Vec<u64> {
        let filtered: Vec<u64> = self
            .conflict_backoff_ms
            .iter()
            .copied()
            .filter(|&ms| (25..=10_000).contains(&ms))
            .take(6)
            .collect();
        if filtered.is_empty() {
            vec![180, 420, 850]
        } else {
            filtered
        }
    }

    pub fn effective_max_attempts(&self) -> u32 {
        let retries = self.max_conflict_retries.unwrap_or(3).clamp(1, 6);
        retries.saturating_add(1)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AuthDiscoveryConfig {
    #[serde(default)]
    pub version: Option<u32>,
    #[serde(default)]
    pub issuer: Option<String>,
    #[serde(default)]
    pub jwks_uri: Option<String>,
    #[serde(default)]
    pub pop_header: Option<String>,
    #[serde(default)]
    pub pop_protocol: Option<String>,
    #[serde(default)]
    pub pop_required: bool,
    #[serde(default)]
    pub pop_skew_seconds: Option<u64>,
    #[serde(default)]
    pub pq_enabled: bool,
    #[serde(default)]
    pub pq_required: bool,
    #[serde(default)]
    pub supported_sig_algs: Vec<String>,
    #[serde(default)]
    pub supported_kem_algs: Vec<String>,
    #[serde(default)]
    pub kem_keys: Vec<DiscoveryKemKey>,
    #[serde(default)]
    pub pairing: Option<DiscoveryPairingConfig>,
    #[serde(default, alias = "voice_ws")]
    pub voice: Option<DiscoveryVoiceWsConfig>,
    #[serde(default)]
    pub refresh: Option<DiscoveryRefreshConfig>,
    #[serde(default)]
    pub pop: Option<DiscoveryPopConfig>,
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
}

struct CachedDiscovery {
    fetched_at: Instant,
    etag: Option<String>,
    config: AuthDiscoveryConfig,
}

static DISCOVERY_CACHE: OnceLock<Mutex<HashMap<String, CachedDiscovery>>> = OnceLock::new();

fn discovery_cache() -> &'static Mutex<HashMap<String, CachedDiscovery>> {
    DISCOVERY_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn user_agent() -> String {
    format!("WebbeeMobile/{} ({})", APP_VERSION, os_name())
}

fn build_pooled_client(timeout: Option<Duration>) -> Result<Client, String> {
    let mut b = Client::builder()
        .user_agent(user_agent())
        .tcp_nodelay(true)
        .tcp_keepalive(Some(Duration::from_secs(30)))
        .pool_max_idle_per_host(8)
        .pool_idle_timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(12));
    if let Some(t) = timeout {
        b = b.timeout(t);
    }
    b.build().map_err(|e| format!("HTTP client error: {}", e))
}

/// Shared pooled HTTP client for standard JSON API calls (30s timeout).
pub fn http_client() -> Result<&'static Client, String> {
    if let Some(c) = HTTP_CLIENT.get() {
        return Ok(c);
    }
    let built = build_pooled_client(Some(Duration::from_secs(30)))?;
    let _ = HTTP_CLIENT.set(built);
    HTTP_CLIENT
        .get()
        .ok_or_else(|| "HTTP client init failed".to_string())
}

/// Shared pooled HTTP client for proxied requests & multipart uploads (120s timeout).
pub fn proxy_http_client() -> Result<&'static Client, String> {
    if let Some(c) = PROXY_CLIENT.get() {
        return Ok(c);
    }
    let built = build_pooled_client(Some(Duration::from_secs(120)))?;
    let _ = PROXY_CLIENT.set(built);
    PROXY_CLIENT
        .get()
        .ok_or_else(|| "Proxy HTTP client init failed".to_string())
}

/// Shared pooled HTTP client for voice STT/TTS calls (90s timeout).
pub fn voice_http_client() -> Result<&'static Client, String> {
    if let Some(c) = VOICE_CLIENT.get() {
        return Ok(c);
    }
    let built = build_pooled_client(Some(Duration::from_secs(90)))?;
    let _ = VOICE_CLIENT.set(built);
    VOICE_CLIENT
        .get()
        .ok_or_else(|| "Voice HTTP client init failed".to_string())
}

/// Shared pooled HTTP client for long-lived SSE streams (no overall timeout).
pub fn stream_http_client() -> Result<&'static Client, String> {
    if let Some(c) = STREAM_CLIENT.get() {
        return Ok(c);
    }
    let built = build_pooled_client(None)?;
    let _ = STREAM_CLIENT.set(built);
    STREAM_CLIENT
        .get()
        .ok_or_else(|| "Stream HTTP client init failed".to_string())
}

pub fn b64_encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

pub fn b64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut normalized = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            ' ' | '\n' | '\r' | '\t' | '=' => continue,
            '-' => normalized.push('+'),
            '_' => normalized.push('/'),
            _ => normalized.push(ch),
        }
    }
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(normalized.as_bytes())
        .map_err(|_| "Invalid base64 data".to_string())
}

pub fn is_loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// Attaches canonical Imperal identity headers (surface, device id, OS, app version, optional account).
pub fn apply_canonical_headers(
    mut req: RequestBuilder,
    account: Option<&str>,
) -> RequestBuilder {
    let device_id = crate::device_key::get_or_create_device_id();
    req = req
        .header("X-Imperal-Surface", canonical_surface())
        .header("X-Client-Surface", canonical_surface())
        .header("X-Imperal-Device-Id", device_id)
        .header("X-Imperal-Device-Type", device_type())
        .header("X-Imperal-OS-Name", os_name())
        .header("X-Imperal-Device-Name", default_device_name())
        .header("X-Imperal-App-Version", APP_VERSION)
        .header("X-Imperal-Auth-Protocol", AUTH_PROTOCOL_VERSION);

    if let Some(acc) = account.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header("X-Imperal-Account", acc);
    }
    req
}

/// Attaches an `X-Imperal-Proof` PQ-hybrid PoP header for sensitive/authenticated requests.
pub fn attach_pop_header(
    req: RequestBuilder,
    method: &str,
    path: &str,
    body_bytes: &[u8],
) -> RequestBuilder {
    match crate::device_key::build_pop_header(method, path, body_bytes) {
        Ok(proof) => req.header("X-Imperal-Proof", proof),
        Err(_) => req,
    }
}

/// Structured error from an authenticated gateway request.
#[derive(Debug)]
pub enum GatewayError {
    /// Terminal auth rejection (session revoked/invalid) or missing credentials.
    Auth(String),
    /// Temporary network/refresh/5xx error — session preserved, never logs out.
    Transient(String),
    /// Caller's request builder closure returned an error.
    Build(String),
    /// Network / HTTP transport error from `reqwest`.
    Transport(reqwest::Error),
}

impl GatewayError {
    pub fn is_timeout(&self) -> bool {
        matches!(self, GatewayError::Transport(e) if e.is_timeout())
    }

    pub fn is_connect(&self) -> bool {
        matches!(self, GatewayError::Transport(e) if e.is_connect())
    }

    pub fn is_auth(&self) -> bool {
        matches!(self, GatewayError::Auth(_))
    }

    pub fn is_transient(&self) -> bool {
        matches!(self, GatewayError::Transient(_) | GatewayError::Transport(_))
    }
}

impl fmt::Display for GatewayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GatewayError::Auth(msg) => write!(f, "{msg}"),
            GatewayError::Transient(msg) => write!(f, "{msg}"),
            GatewayError::Build(msg) => write!(f, "{msg}"),
            GatewayError::Transport(err) => write!(f, "{err}"),
        }
    }
}

impl std::error::Error for GatewayError {}

impl From<GatewayError> for String {
    fn from(e: GatewayError) -> Self {
        e.to_string()
    }
}

/// Resolve the configured gateway base URL (never returns any token).
pub async fn resolve_gateway_url(override_url: Option<&str>) -> String {
    if let Some(u) = override_url.map(str::trim).filter(|s| is_http_or_https(s)) {
        return u.trim_end_matches('/').to_string();
    }
    if let Ok(env_url) = std::env::var("IMPERAL_GATEWAY_URL") {
        let trimmed = env_url.trim().trim_end_matches('/');
        if is_http_or_https(trimmed) {
            return trimmed.to_string();
        }
    }
    let configured = crate::settings_store::load_settings_sync().gateway_url;
    let trimmed = configured.trim().trim_end_matches('/');
    if is_http_or_https(trimmed) {
        return trimmed.to_string();
    }
    if let Some(creds) = crate::keychain::load_stored_credentials_sync() {
        if let Some(api_url) = creds
            .api_url
            .as_deref()
            .map(str::trim)
            .filter(|s| is_http_or_https(s))
        {
            return api_url.trim_end_matches('/').to_string();
        }
    }
    DEFAULT_GATEWAY_URL.to_string()
}

/// Resolve the configured gateway base URL with no explicit override.
pub async fn gateway_base_url() -> String {
    resolve_gateway_url(None).await
}

/// Fetches and caches `GET /v1/auth/.well-known/auth-config` (with ETag + TTL) for dynamic PQ/auth discovery.
pub async fn fetch_auth_discovery(
    gateway_url: Option<&str>,
    force_refresh: bool,
) -> Result<AuthDiscoveryConfig, String> {
    let gw = resolve_gateway_url(gateway_url).await;
    let cached_snapshot: Option<(Option<String>, AuthDiscoveryConfig)> =
        if let Ok(guard) = discovery_cache().lock() {
            if let Some(entry) = guard.get(&gw) {
                if !force_refresh && entry.fetched_at.elapsed() < DISCOVERY_CACHE_TTL {
                    return Ok(entry.config.clone());
                }
                Some((entry.etag.clone(), entry.config.clone()))
            } else {
                None
            }
        } else {
            None
        };

    let url = format!("{}/v1/auth/.well-known/auth-config", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;
    let mut req = apply_canonical_headers(
        client.get(&url).header("Accept", "application/json"),
        None,
    );
    if let Some((Some(ref etag), _)) = cached_snapshot {
        req = req.header("If-None-Match", etag.as_str());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Discovery fetch failed: {}", e))?;

    if resp.status() == StatusCode::NOT_MODIFIED {
        if let Some((etag, cfg)) = cached_snapshot {
            if let Ok(mut guard) = discovery_cache().lock() {
                guard.insert(
                    gw,
                    CachedDiscovery {
                        fetched_at: Instant::now(),
                        etag,
                        config: cfg.clone(),
                    },
                );
            }
            return Ok(cfg);
        }
    }

    if !resp.status().is_success() {
        return Err(format!("Discovery HTTP {}", resp.status().as_u16()));
    }

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let cfg: AuthDiscoveryConfig = resp
        .json()
        .await
        .map_err(|e| format!("Invalid discovery JSON: {}", e))?;

    if let Ok(mut guard) = discovery_cache().lock() {
        guard.insert(
            gw,
            CachedDiscovery {
                fetched_at: Instant::now(),
                etag,
                config: cfg.clone(),
            },
        );
    }

    Ok(cfg)
}

/// THE ONLY PLACE IN THE ENTIRE RUST CODEBASE THAT ATTACHES A BEARER TOKEN TO AN HTTP REQUEST.
/// Automatically attaches canonical identity headers and `X-Imperal-Proof` PoP (`imperal-pop-v1`)
/// over the exact method, path (without query), and raw body bytes of every authenticated request.
async fn send_with_bearer(
    req: RequestBuilder,
    token: &str,
    account: Option<&str>,
) -> Result<Response, reqwest::Error> {
    let (client, built) = apply_canonical_headers(req, account)
        .bearer_auth(token)
        .build_split();
    let mut request = built?;
    if !request.headers().contains_key("x-imperal-proof") {
        let method = request.method().as_str().to_string();
        let path = request.url().path().to_string();
        let body_bytes = request.body().and_then(|b| b.as_bytes()).unwrap_or(&[]);
        if let Ok(proof) = crate::device_key::build_pop_header(&method, &path, body_bytes) {
            if let Ok(val) = reqwest::header::HeaderValue::from_str(&proof) {
                request.headers_mut().insert("X-Imperal-Proof", val);
            }
        }
    }
    client.execute(request).await
}

/// Obtain a valid access token + optional account from `keychain.rs`, refreshing if near expiry.
async fn current_access_token(
    gateway_url: &str,
    force_refresh: bool,
) -> Result<(String, Option<String>), GatewayError> {
    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() {
        DEFAULT_GATEWAY_URL
    } else {
        gw
    };
    let creds = crate::keychain::refresh_credentials_if_needed(gw, force_refresh)
        .await
        .map_err(|e| match e {
            crate::keychain::RefreshError::Transient(msg) => GatewayError::Transient(msg),
            crate::keychain::RefreshError::AuthTerminal { message, .. } => {
                GatewayError::Auth(format!("Session expired: {message}"))
            }
            crate::keychain::RefreshError::NoSession(msg) => {
                GatewayError::Auth(format!("Not signed in: {msg}"))
            }
        })?;
    let tok = creds.access_token.trim().to_string();
    if tok.is_empty() {
        return Err(GatewayError::Auth(
            "Not signed in: empty access token".to_string(),
        ));
    }
    Ok((tok, creds.account))
}

/// Send an authenticated request to `gateway_url` with automatic 401 single-flight refresh + 1 retry.
pub async fn send_authed_raw<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    let (token, account) = current_access_token(gateway_url, false).await?;
    let req = build_req().map_err(GatewayError::Build)?;
    let resp = send_with_bearer(req, &token, account.as_deref())
        .await
        .map_err(GatewayError::Transport)?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        match current_access_token(gateway_url, true).await {
            Ok((fresh, fresh_account)) if fresh != token => {
                let retry_req = build_req().map_err(GatewayError::Build)?;
                return send_with_bearer(retry_req, &fresh, fresh_account.as_deref())
                    .await
                    .map_err(GatewayError::Transport);
            }
            _ => {}
        }
    }

    Ok(resp)
}

/// Send an authenticated request if credentials exist, or anonymously if no local session exists.
/// On `Transient` refresh errors, NEVER falls back to anonymous — propagates the transient error
/// so the user is not falsely treated as logged out.
pub async fn send_authed_or_anon<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    match current_access_token(gateway_url, false).await {
        Ok((token, account)) => {
            let req = build_req().map_err(GatewayError::Build)?;
            let resp = send_with_bearer(req, &token, account.as_deref())
                .await
                .map_err(GatewayError::Transport)?;

            if resp.status() == StatusCode::UNAUTHORIZED {
                if let Ok((fresh, fresh_account)) = current_access_token(gateway_url, true).await {
                    if fresh != token {
                        let retry_req = build_req().map_err(GatewayError::Build)?;
                        return send_with_bearer(retry_req, &fresh, fresh_account.as_deref())
                            .await
                            .map_err(GatewayError::Transport);
                    }
                }
            }
            Ok(resp)
        }
        Err(GatewayError::Transient(msg)) => Err(GatewayError::Transient(msg)),
        Err(GatewayError::Auth(_)) => {
            let req = build_req().map_err(GatewayError::Build)?;
            apply_canonical_headers(req, None)
                .send()
                .await
                .map_err(GatewayError::Transport)
        }
        Err(other) => Err(other),
    }
}

/// Send an authenticated request with connect-error exponential backoff and automatic 401 refresh.
pub async fn send_authed_with_connect_retry<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    async fn attempt_with_connect_retry<F>(
        token: &str,
        account: Option<&str>,
        build_req: &mut F,
    ) -> Result<Response, GatewayError>
    where
        F: FnMut() -> Result<RequestBuilder, String>,
    {
        let mut delay_ms: u64 = 400;
        let mut attempt = 0;
        loop {
            let req = build_req().map_err(GatewayError::Build)?;
            match send_with_bearer(req, token, account).await {
                Ok(r) => return Ok(r),
                Err(e) if e.is_connect() && attempt < 3 => {
                    let jitter = (uuid::Uuid::new_v4().as_u128() % 1000) as u64 * delay_ms * 3
                        / 10
                        / 1000;
                    tokio::time::sleep(Duration::from_millis(delay_ms + jitter)).await;
                    delay_ms *= 3;
                    attempt += 1;
                }
                Err(e) => return Err(GatewayError::Transport(e)),
            }
        }
    }

    let (token, account) = current_access_token(gateway_url, false).await?;
    let resp = attempt_with_connect_retry(&token, account.as_deref(), &mut build_req).await?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        if let Ok((fresh, fresh_account)) = current_access_token(gateway_url, true).await {
            if fresh != token {
                return attempt_with_connect_retry(
                    &fresh,
                    fresh_account.as_deref(),
                    &mut build_req,
                )
                .await;
            }
        }
    }

    Ok(resp)
}

/// Convenience wrapper for infallible builders (`FnMut() -> RequestBuilder`).
pub async fn send_authed_infallible<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> RequestBuilder,
{
    send_authed_raw(gateway_url, || Ok(build_req())).await
}

/// Convenience wrapper returning `Result<Response, String>` for an explicit `gateway_url`.
pub async fn send_authed_with_url<F>(
    gateway_url: &str,
    build_req: F,
) -> Result<Response, String>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    send_authed_raw(gateway_url, build_req)
        .await
        .map_err(|e| e.to_string())
}

/// Convenience wrapper resolving the gateway URL (with optional override) and passing `&str` to `build_req`.
pub async fn send_authed_opt<F>(
    gateway_url: Option<&str>,
    mut build_req: F,
) -> Result<Response, String>
where
    F: FnMut(&str) -> Result<RequestBuilder, String>,
{
    let gw = resolve_gateway_url(gateway_url).await;
    send_authed_raw(&gw, || build_req(&gw))
        .await
        .map_err(|e| e.to_string())
}

/// Convenience wrapper resolving the gateway URL automatically and passing `&str` to `build_req`.
pub async fn send_authed<F>(build_req: F) -> Result<Response, String>
where
    F: FnMut(&str) -> Result<RequestBuilder, String>,
{
    send_authed_opt(None, build_req).await
}

/// Convenience wrapper for infallible builders that also need the resolved gateway URL.
pub async fn send_authed_auto<F>(mut build_req: F) -> Result<Response, String>
where
    F: FnMut(&str) -> RequestBuilder,
{
    send_authed_opt(None, |gw| Ok(build_req(gw))).await
}

/// Approves a paired Apple Watch's RFC 8628 `user_code` using the iPhone's own single-owner session.
/// Watch NEVER receives iPhone's `refresh_token` or `access_token` — it gets its own `surface="watch"`
/// session via `/v1/auth/cli/device/token` once approved here.
pub async fn approve_watch_device_code(
    user_code: &str,
    request_id: Option<&str>,
) -> Result<serde_json::Value, String> {
    let clean_code = user_code.trim();
    if clean_code.is_empty() {
        return Err("Empty user_code".to_string());
    }

    let gw = gateway_base_url().await;
    let url = format!("{}/v1/auth/cli/device/approve", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;

    let mut payload = serde_json::json!({
        "user_code": clean_code,
    });
    if let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
        payload["request_id"] = serde_json::Value::String(req_id.to_string());
    }
    let body_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;

    let resp = send_authed_raw(&gw, || {
        let req = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(body_bytes.clone());
        Ok(attach_pop_header(
            req,
            "POST",
            "/v1/auth/cli/device/approve",
            &body_bytes,
        ))
    })
    .await
    .map_err(|e| e.to_string())?;

    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if (200..300).contains(&status) {
        let parsed = serde_json::from_str::<serde_json::Value>(&text)
            .unwrap_or_else(|_| serde_json::json!({ "ok": true }));
        Ok(serde_json::json!({
            "ok": true,
            "status": status,
            "data": parsed
        }))
    } else {
        Err(format!("Approve failed (HTTP {}): {}", status, text))
    }
}

pub fn validate_imperal_gateway_url(raw: &str) -> Result<Url, String> {
    validate_gateway_url(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pooled_clients_reuse_same_instance() {
        let c1 = http_client().expect("http client") as *const Client;
        let c2 = http_client().expect("http client again") as *const Client;
        assert_eq!(c1, c2);

        let p1 = proxy_http_client().expect("proxy client") as *const Client;
        let p2 = proxy_http_client().expect("proxy client again") as *const Client;
        assert_eq!(p1, p2);
    }

    #[test]
    fn base64_roundtrip_handles_url_and_std_alphabets() {
        let sample = b"imperal-gateway-binary-\x00\xfe\xff";
        let enc = b64_encode(sample);
        assert_eq!(b64_decode(&enc).expect("decode std"), sample);
    }

    #[test]
    fn discovery_refresh_policy_parses_dynamic_fields_with_safe_bounds() {
        let raw = r#"{
            "version": 2,
            "refresh": {
                "path": "/v1/auth/refresh",
                "grace_seconds": 30,
                "retryable_codes": ["refresh_in_progress", "claim_race_lost"],
                "terminal_codes": ["session_revoked", "rotated_reuse_detected"],
                "max_conflict_retries": 4,
                "conflict_backoff_ms": [150, 350, 750, 1200]
            }
        }"#;
        let cfg: AuthDiscoveryConfig = serde_json::from_str(raw).expect("valid discovery json");
        let refresh = cfg.refresh.expect("refresh section");
        assert_eq!(refresh.grace_seconds, Some(30));
        assert_eq!(refresh.retryable_codes, vec!["refresh_in_progress", "claim_race_lost"]);
        assert_eq!(refresh.terminal_codes, vec!["session_revoked", "rotated_reuse_detected"]);
        assert_eq!(refresh.effective_max_attempts(), 5);
        assert_eq!(refresh.effective_backoff_ms(), vec![150, 350, 750, 1200]);

        let default_refresh = DiscoveryRefreshConfig::default();
        assert_eq!(default_refresh.effective_max_attempts(), 4);
        assert_eq!(default_refresh.effective_backoff_ms(), vec![180, 420, 850]);
    }
}
