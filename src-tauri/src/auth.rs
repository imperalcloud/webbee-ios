//! Webbee Mobile — Zero-Trust Auth Subsystem (`imperal-auth-v2` / `imperal-pq-auth-v1`)
//!
//! All authentication flows (password login, RFC 8628 PKCE device flow, logout, discovery,
//! Watch user_code approval) run inside Rust so raw `access_token` / `refresh_token` NEVER
//! cross into the WKWebView / JavaScript layer.

use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use crate::config::{
    canonical_surface, default_device_name, device_type, os_name, validate_gateway_url,
    APP_VERSION, DEFAULT_PANEL_URL,
};
use crate::gateway::{
    apply_canonical_headers, approve_watch_device_code, attach_pop_header, fetch_auth_discovery,
    http_client, resolve_gateway_url, send_authed_raw, AuthDiscoveryConfig,
};
use crate::keychain::{
    clear_stored_credentials_sync, get_session_info, jwt_exp_unix, load_stored_credentials_sync,
    save_stored_credentials_sync, unix_now_secs, PublicSessionInfo, StoredCredentials,
};

static PKCE_VERIFIERS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn pkce_store() -> &'static Mutex<HashMap<String, String>> {
    PKCE_VERIFIERS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DeviceCodeResponse {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DevicePollResponse {
    pub pending: bool,
    pub signed_in: bool,
    pub session: Option<PublicSessionInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PasswordLoginResponse {
    pub signed_in: bool,
    pub approval_required: bool,
    pub session: Option<PublicSessionInfo>,
    pub approval_token: Option<String>,
    pub user_code: Option<String>,
    pub request_id: Option<String>,
    pub expires_in: Option<u64>,
    pub interval: Option<u64>,
    pub active_sessions: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LoginApprovalPollResponse {
    pub status: String,
    pub pending: bool,
    pub signed_in: bool,
    pub session: Option<PublicSessionInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AuthStatus {
    pub is_authenticated: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
}

fn generate_pkce_pair() -> (String, String) {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
    (verifier, challenge)
}

fn extract_error_message(body: &str, status: u16) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        for key in ["detail", "message", "error_description", "error"] {
            if let Some(s) = v.get(key).and_then(|x| x.as_str()) {
                let clean = s.trim();
                if !clean.is_empty() {
                    return clean.to_string();
                }
            }
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("HTTP {}", status)
    } else {
        trimmed.chars().take(200).collect()
    }
}

fn persist_auth_json_response(
    json: &serde_json::Value,
    gateway_url: &str,
    fallback_email: Option<&str>,
    account: Option<&str>,
) -> Result<PublicSessionInfo, String> {
    let access_token = json
        .get("access_token")
        .or_else(|| json.get("token"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Gateway response missing access_token".to_string())?
        .to_string();

    let refresh_token = json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let access_expires_at = jwt_exp_unix(&access_token).or_else(|| {
        json.get("expires_in")
            .and_then(|v| v.as_f64())
            .map(|secs| unix_now_secs() + secs)
    });

    let user_obj = json.get("user").and_then(|v| v.as_object());
    let email = json
        .get("email")
        .and_then(|v| v.as_str())
        .or_else(|| user_obj.and_then(|u| u.get("email")).and_then(|v| v.as_str()))
        .or(fallback_email)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let user_id = json
        .get("user_id")
        .and_then(|v| v.as_str())
        .or_else(|| {
            user_obj
                .and_then(|u| u.get("user_id").or_else(|| u.get("imperal_id")).or_else(|| u.get("id")))
                .and_then(|v| v.as_str())
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let nickname = json
        .get("nickname")
        .and_then(|v| v.as_str())
        .or_else(|| user_obj.and_then(|u| u.get("nickname")).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let plan = json
        .get("plan")
        .and_then(|v| v.as_str())
        .or_else(|| user_obj.and_then(|u| u.get("plan")).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let plan_status = json
        .get("plan_status")
        .and_then(|v| v.as_str())
        .or_else(|| user_obj.and_then(|u| u.get("plan_status")).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let session_id = json
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let creds = StoredCredentials {
        access_token,
        refresh_token,
        access_expires_at,
        email,
        user_id,
        nickname,
        plan,
        plan_status,
        api_url: Some(gateway_url.to_string()),
        session_id,
        account: account.map(str::trim).filter(|s| !s.is_empty()).map(String::from),
    };

    save_stored_credentials_sync(&creds)?;
    Ok(PublicSessionInfo::from(&creds))
}

#[tauri::command]
pub async fn check_auth_status() -> Result<AuthStatus, String> {
    let info = get_session_info().await?;
    Ok(AuthStatus {
        is_authenticated: info.signed_in,
        email: info.email,
        plan: info.plan,
        user_id: info.user_id,
        session_id: info.session_id,
    })
}

/// Password login executed entirely inside Rust: tokens are sealed into `session.sealed`,
/// never returned to WebView/JS. Supports Zero-Trust 1A+2A (`202 Accepted` with `approval_required`).
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_login_password(
    email: String,
    password: String,
    gateway_url: Option<String>,
    account: Option<String>,
) -> Result<PasswordLoginResponse, String> {
    let clean_email = email.trim().to_string();
    if clean_email.is_empty() || password.is_empty() {
        return Err("Email and password are required".to_string());
    }

    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let url = format!("{}/v1/auth/login", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;

    let device_id = crate::device_key::get_or_create_device_id();
    let pq_bundle = crate::device_key::current_public_bundle().ok();

    let mut payload = serde_json::json!({
        "email": clean_email,
        "password": password,
        "client_kind": canonical_surface(),
        "device_id": device_id,
        "device_type": device_type(),
        "os_name": os_name(),
        "device_name": default_device_name(),
        "app_version": APP_VERSION,
    });
    if let Some(bundle) = pq_bundle {
        payload["device_public_key"] = serde_json::to_value(bundle).unwrap_or(serde_json::Value::Null);
    }

    let body_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let req = apply_canonical_headers(
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(body_bytes.clone()),
        account.as_deref(),
    );
    let req = attach_pop_header(req, "POST", "/v1/auth/login", &body_bytes);

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Login request failed: {}", e))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();

    if !(200..300).contains(&status) {
        return Err(extract_error_message(&text, status));
    }

    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid login response: {}", e))?;

    let is_approval_required = status == 202
        || json
            .get("approval_required")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        || json
            .get("status")
            .and_then(|v| v.as_str())
            .map(|s| s.eq_ignore_ascii_case("approval_required"))
            .unwrap_or(false);

    if is_approval_required {
        let approval_token = json
            .get("approval_token")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .ok_or_else(|| "Gateway approval response missing approval_token".to_string())?;
        let user_code = json
            .get("user_code")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let request_id = json
            .get("request_id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let expires_in = json.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(300);
        let interval = json
            .get("interval")
            .and_then(|v| v.as_u64())
            .unwrap_or(3)
            .max(2);
        let active_sessions = json.get("active_sessions").and_then(|v| v.as_u64());
        let message = json
            .get("message")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        return Ok(PasswordLoginResponse {
            signed_in: false,
            approval_required: true,
            session: None,
            approval_token: Some(approval_token),
            user_code,
            request_id,
            expires_in: Some(expires_in),
            interval: Some(interval),
            active_sessions,
            message,
        });
    }

    let session = persist_auth_json_response(&json, &gw, Some(&clean_email), account.as_deref())?;
    Ok(PasswordLoginResponse {
        signed_in: true,
        approval_required: false,
        session: Some(session),
        approval_token: None,
        user_code: None,
        request_id: None,
        expires_in: None,
        interval: None,
        active_sessions: None,
        message: None,
    })
}

/// Polls Zero-Trust login approval (`POST /v1/auth/login/poll`); seals tokens directly in Rust on approval.
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_poll_login_approval(
    approval_token: String,
    gateway_url: Option<String>,
    account: Option<String>,
) -> Result<LoginApprovalPollResponse, String> {
    let clean_token = approval_token.trim().to_string();
    if clean_token.is_empty() {
        return Err("Missing approval_token".to_string());
    }

    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let url = format!("{}/v1/auth/login/poll", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;

    let payload = serde_json::json!({
        "approval_token": clean_token,
    });
    let body_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let req = apply_canonical_headers(
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(body_bytes.clone()),
        account.as_deref(),
    );
    let req = attach_pop_header(req, "POST", "/v1/auth/login/poll", &body_bytes);

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Login approval poll failed: {}", e))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);

    if status == 403 {
        return Ok(LoginApprovalPollResponse {
            status: "denied".to_string(),
            pending: false,
            signed_in: false,
            session: None,
            error: Some("access_denied".to_string()),
        });
    }
    if status == 404 || status == 410 {
        return Ok(LoginApprovalPollResponse {
            status: "expired".to_string(),
            pending: false,
            signed_in: false,
            session: None,
            error: Some("expired_token".to_string()),
        });
    }

    if (200..300).contains(&status) {
        let has_token = json
            .get("access_token")
            .or_else(|| json.get("token"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
        if has_token {
            let session = persist_auth_json_response(&json, &gw, None, account.as_deref())?;
            return Ok(LoginApprovalPollResponse {
                status: "approved".to_string(),
                pending: false,
                signed_in: true,
                session: Some(session),
                error: None,
            });
        }

        let poll_status = json
            .get("status")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("pending")
            .to_ascii_lowercase();
        if poll_status == "denied" || poll_status == "access_denied" {
            return Ok(LoginApprovalPollResponse {
                status: "denied".to_string(),
                pending: false,
                signed_in: false,
                session: None,
                error: Some("access_denied".to_string()),
            });
        }
        if poll_status == "expired" || poll_status == "expired_token" {
            return Ok(LoginApprovalPollResponse {
                status: "expired".to_string(),
                pending: false,
                signed_in: false,
                session: None,
                error: Some("expired_token".to_string()),
            });
        }
        return Ok(LoginApprovalPollResponse {
            status: "pending".to_string(),
            pending: true,
            signed_in: false,
            session: None,
            error: None,
        });
    }

    let err_code = json
        .get("error")
        .or_else(|| json.get("detail"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if err_code == "authorization_pending" || err_code == "slow_down" {
        return Ok(LoginApprovalPollResponse {
            status: "pending".to_string(),
            pending: true,
            signed_in: false,
            session: None,
            error: if err_code == "slow_down" {
                Some("slow_down".to_string())
            } else {
                None
            },
        });
    }

    Ok(LoginApprovalPollResponse {
        status: "error".to_string(),
        pending: false,
        signed_in: false,
        session: None,
        error: Some(if !err_code.is_empty() {
            err_code.to_string()
        } else {
            extract_error_message(&text, status)
        }),
    })
}

/// Starts RFC 8628 device authorization flow with PKCE S256 kept inside Rust.
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_start_device_flow(
    gateway_url: Option<String>,
    account: Option<String>,
) -> Result<DeviceCodeResponse, String> {
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let url = format!("{}/v1/auth/cli/device/authorize", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;

    let (verifier, challenge) = generate_pkce_pair();
    let device_id = crate::device_key::get_or_create_device_id();
    let pq_bundle = crate::device_key::current_public_bundle().ok();

    let mut payload = serde_json::json!({
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "client_kind": canonical_surface(),
        "surface": canonical_surface(),
        "device_id": device_id,
        "device_type": device_type(),
        "os_name": os_name(),
        "device_name": default_device_name(),
        "app_version": APP_VERSION,
    });
    if let Some(ref acct) = account.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        payload["account"] = serde_json::Value::String((*acct).to_string());
    }
    if let Some(bundle) = pq_bundle {
        payload["device_public_key"] = serde_json::to_value(bundle).unwrap_or(serde_json::Value::Null);
    }

    let resp = apply_canonical_headers(
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .json(&payload),
        account.as_deref(),
    )
    .send()
    .await
    .map_err(|e| format!("Device auth start failed: {}", e))?;

    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(extract_error_message(&text, status));
    }

    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid device auth response: {}", e))?;
    let device_code = json
        .get("device_code")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing device_code".to_string())?
        .to_string();
    let user_code = json
        .get("user_code")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing user_code".to_string())?
        .to_string();

    if let Ok(mut guard) = pkce_store().lock() {
        guard.insert(device_code.clone(), verifier);
    }

    let verification_uri = json
        .get("verification_uri")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{}/device", DEFAULT_PANEL_URL));

    let verification_uri_complete = json
        .get("verification_uri_complete")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let expires_in = json.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(600);
    let interval = json.get("interval").and_then(|v| v.as_u64()).unwrap_or(5).max(3);

    Ok(DeviceCodeResponse {
        device_code,
        user_code,
        verification_uri,
        verification_uri_complete,
        expires_in,
        interval,
    })
}

/// Polls RFC 8628 device token endpoint; seals tokens directly in Rust on approval.
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_poll_device_token(
    device_code: String,
    gateway_url: Option<String>,
    account: Option<String>,
) -> Result<DevicePollResponse, String> {
    let clean_code = device_code.trim().to_string();
    if clean_code.is_empty() {
        return Err("Missing device_code".to_string());
    }

    let verifier = pkce_store()
        .lock()
        .ok()
        .and_then(|g| g.get(&clean_code).cloned())
        .unwrap_or_default();

    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let url = format!("{}/v1/auth/cli/device/token", gw);
    validate_gateway_url(&url)?;
    let client = http_client()?;

    let payload = serde_json::json!({
        "device_code": clean_code,
        "code_verifier": verifier,
        "surface": canonical_surface(),
        "device_id": crate::device_key::get_or_create_device_id(),
        "device_type": device_type(),
        "os_name": os_name(),
        "device_name": default_device_name(),
        "app_version": APP_VERSION,
    });
    let body_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let req = apply_canonical_headers(
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(body_bytes.clone()),
        account.as_deref(),
    );
    let req = attach_pop_header(req, "POST", "/v1/auth/cli/device/token", &body_bytes);

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Device poll failed: {}", e))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);

    let err_code = json
        .get("error")
        .or_else(|| json.get("detail"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");

    if err_code == "authorization_pending" || err_code == "slow_down" {
        return Ok(DevicePollResponse {
            pending: true,
            signed_in: false,
            session: None,
            error: if err_code == "slow_down" {
                Some("slow_down".to_string())
            } else {
                None
            },
        });
    }

    if (200..300).contains(&status) && json.get("access_token").is_some() {
        if let Ok(mut guard) = pkce_store().lock() {
            guard.remove(&clean_code);
        }
        let session = persist_auth_json_response(&json, &gw, None, account.as_deref())?;
        return Ok(DevicePollResponse {
            pending: false,
            signed_in: true,
            session: Some(session),
            error: None,
        });
    }

    Ok(DevicePollResponse {
        pending: false,
        signed_in: false,
        session: None,
        error: Some(if !err_code.is_empty() {
            err_code.to_string()
        } else {
            extract_error_message(&text, status)
        }),
    })
}

/// Logs out cleanly: revokes current session on gateway (best-effort) and wipes sealed local store.
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_logout(gateway_url: Option<String>) -> Result<(), String> {
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    // Best-effort unregister APNs push device while the session is still authenticated.
    let _ = crate::hub_events::unregister_push_device(Some(&gw)).await;
    let url = format!("{}/v1/auth/logout", gw);
    if validate_gateway_url(&url).is_ok() {
        if let Some(creds) = load_stored_credentials_sync() {
            if let Ok(client) = http_client() {
                let body = serde_json::json!({
                    "refresh_token": creds.refresh_token,
                    "session_id": creds.session_id,
                    "device_id": crate::device_key::get_or_create_device_id(),
                });
                let _ = send_authed_raw(&gw, || {
                    Ok(client
                        .post(&url)
                        .header("Content-Type", "application/json")
                        .json(&body))
                })
                .await;
            }
        }
    }
    clear_stored_credentials_sync()
}

/// Returns dynamically discovered gateway auth & PQ config (`/v1/auth/.well-known/auth-config`).
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_get_discovery(
    gateway_url: Option<String>,
    force: Option<bool>,
) -> Result<AuthDiscoveryConfig, String> {
    fetch_auth_discovery(gateway_url.as_deref(), force.unwrap_or(false)).await
}

/// Approves a Watch pairing `user_code` via iPhone's single-owner session.
#[tauri::command(rename_all = "snake_case")]
pub async fn auth_approve_watch_device_code(
    user_code: String,
    request_id: Option<String>,
) -> Result<serde_json::Value, String> {
    approve_watch_device_code(&user_code, request_id.as_deref()).await
}
