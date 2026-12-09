// Webbee — CORS-safe Imperal Gateway HTTP Proxy for Tauri v2 (Desktop + iOS/Android)
// Routes `https://*.imperal.io` (and localhost dev) API calls through Rust `reqwest`
// so WKWebView on iOS (`tauri://localhost`) never hits CORS preflight blocks,
// and transparently auto-refreshes expired Bearer JWTs on 401.

use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Debug, Deserialize)]
pub struct GatewayHttpRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    #[serde(default)]
    pub response_base64: bool,
}

fn default_method() -> String {
    "GET".to_string()
}

#[derive(Debug, Serialize)]
pub struct GatewayHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub is_base64: bool,
}

pub(crate) fn validate_gateway_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|e| format!("Invalid URL: {}", e))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?
        .to_ascii_lowercase();

    let is_imperal = host == "imperal.io" || host.ends_with(".imperal.io");
    let is_loopback = host == "localhost" || host == "127.0.0.1" || host == "::1";

    match parsed.scheme() {
        "https" if is_imperal || is_loopback => Ok(parsed),
        "http" if is_loopback => Ok(parsed),
        _ => Err(format!("Blocked non-gateway host or insecure scheme: {}", host)),
    }
}

fn is_auth_refresh_exempt(url: &Url) -> bool {
    let p = url.path().trim_end_matches('/');
    p.starts_with("/v1/auth/refresh")
        || p.starts_with("/v1/auth/login")
        || p == "/v1/auth/cli/device/authorize"
        || p == "/v1/auth/cli/device/code"
        || p == "/v1/auth/cli/device/token"
}

fn origin_from_url(url: &Url) -> String {
    match url.port() {
        Some(port) => format!(
            "{}://{}:{}",
            url.scheme(),
            url.host_str().unwrap_or("auth.imperal.io"),
            port
        ),
        None => format!(
            "{}://{}",
            url.scheme(),
            url.host_str().unwrap_or("auth.imperal.io")
        ),
    }
}

fn refresh_gateway_url_for(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host == "localhost"
        || host == "127.0.0.1"
        || host == "::1"
        || host.starts_with("auth.")
    {
        return origin_from_url(url);
    }
    let configured = crate::settings_store::load_settings_sync().gateway_url;
    let trimmed = configured.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        "https://auth.imperal.io".to_string()
    }
}

fn has_bearer_auth(headers: &HashMap<String, String>) -> bool {
    headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("authorization")
            && v.trim_start().to_ascii_lowercase().starts_with("bearer ")
    })
}

fn replace_bearer_header(headers: &mut HashMap<String, String>, token: &str) {
    let keys: Vec<String> = headers
        .keys()
        .filter(|k| k.eq_ignore_ascii_case("authorization"))
        .cloned()
        .collect();
    for k in keys {
        headers.remove(&k);
    }
    headers.insert("Authorization".to_string(), format!("Bearer {}", token));
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i] as u32;
        let b1 = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if i + 1 < bytes.len() {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if i + 2 < bytes.len() {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
        i += 3;
    }
    out
}

async fn send_once(
    client: &Client,
    method: &Method,
    url: &Url,
    headers: &HashMap<String, String>,
    body: Option<&String>,
) -> Result<reqwest::Response, String> {
    let mut builder = client.request(method.clone(), url.clone());
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("host") || k.eq_ignore_ascii_case("content-length") {
            continue;
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    #[cfg(target_os = "ios")]
    {
        if !headers.keys().any(|k| k.eq_ignore_ascii_case("x-imperal-surface")) {
            builder = builder.header("X-Imperal-Surface", "ios");
        }
    }
    if let Some(b) = body {
        builder = builder.body(b.clone());
    }
    builder
        .send()
        .await
        .map_err(|e| format!("Gateway request failed: {}", e))
}

#[tauri::command]
pub async fn gateway_http_request(req: GatewayHttpRequest) -> Result<GatewayHttpResponse, String> {
    let url = validate_gateway_url(&req.url)?;
    let method = Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {}", e))?;

    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let mut headers = req.headers.clone();
    let can_refresh = !is_auth_refresh_exempt(&url) && has_bearer_auth(&headers);
    let refresh_gw = refresh_gateway_url_for(&url);

    // Proactive refresh if stored credentials are expired / about to expire
    if can_refresh {
        if let Ok(fresh) = crate::keychain::refresh_credentials_if_needed(&refresh_gw, false).await {
            if !fresh.access_token.trim().is_empty() {
                replace_bearer_header(&mut headers, &fresh.access_token);
            }
        }
    }

    let mut resp = send_once(&client, &method, &url, &headers, req.body.as_ref()).await?;

    // Reactive single-flight refresh on 401
    if resp.status().as_u16() == 401 && can_refresh {
        if let Ok(refreshed) = crate::keychain::refresh_credentials_if_needed(&refresh_gw, true).await {
            if !refreshed.access_token.trim().is_empty() {
                replace_bearer_header(&mut headers, &refreshed.access_token);
                resp = send_once(&client, &method, &url, &headers, req.body.as_ref()).await?;
            }
        }
    }

    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let mut resp_headers = HashMap::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            resp_headers.insert(k.as_str().to_string(), s.to_string());
        }
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading gateway response: {}", e))?;

    if req.response_base64 {
        Ok(GatewayHttpResponse {
            status,
            ok,
            headers: resp_headers,
            body: base64_encode(&raw_bytes),
            is_base64: true,
        })
    } else {
        Ok(GatewayHttpResponse {
            status,
            ok,
            headers: resp_headers,
            body: String::from_utf8_lossy(&raw_bytes).into_owned(),
            is_base64: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_imperal_https_and_loopback() {
        assert!(validate_gateway_url("https://auth.imperal.io/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://panel.imperal.io/api/health").is_ok());
        assert!(validate_gateway_url("http://127.0.0.1:8000/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://evil.example.com/v1/auth/me").is_err());
        assert!(validate_gateway_url("http://auth.imperal.io/v1/auth/me").is_err());
        assert!(validate_gateway_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn refresh_gateway_url_keeps_auth_origin_and_routes_other_imperal_hosts_to_auth_gateway() {
        let auth_url = Url::parse("https://auth.imperal.io/v1/billing/wallet").unwrap();
        assert_eq!(refresh_gateway_url_for(&auth_url), "https://auth.imperal.io");

        let local_url = Url::parse("http://127.0.0.1:8000/v1/auth/me").unwrap();
        assert_eq!(refresh_gateway_url_for(&local_url), "http://127.0.0.1:8000");

        let panel_url = Url::parse("https://panel.imperal.io/api/v1/something").unwrap();
        let resolved = refresh_gateway_url_for(&panel_url);
        assert!(
            resolved.starts_with("https://") || resolved.starts_with("http://"),
            "resolved refresh gateway should be a valid URL: {}",
            resolved
        );
        assert_ne!(resolved, "https://panel.imperal.io");
    }

    #[test]
    fn device_approve_and_deny_are_not_exempt_from_jwt_refresh() {
        let approve = Url::parse("https://auth.imperal.io/v1/auth/cli/device/approve").unwrap();
        let deny = Url::parse("https://auth.imperal.io/v1/auth/cli/device/deny").unwrap();
        let authorize = Url::parse("https://auth.imperal.io/v1/auth/cli/device/authorize").unwrap();
        let code = Url::parse("https://auth.imperal.io/v1/auth/cli/device/code").unwrap();
        let token = Url::parse("https://auth.imperal.io/v1/auth/cli/device/token").unwrap();

        assert!(!is_auth_refresh_exempt(&approve));
        assert!(!is_auth_refresh_exempt(&deny));
        assert!(is_auth_refresh_exempt(&authorize));
        assert!(is_auth_refresh_exempt(&code));
        assert!(is_auth_refresh_exempt(&token));
    }
}
