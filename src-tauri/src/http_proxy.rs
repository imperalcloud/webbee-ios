// Webbee Mobile — CORS-safe Imperal Gateway HTTP Proxy for Tauri v2 (iOS / Host)
// Routes `https://*.imperal.io` (and localhost dev) API calls through `crate::gateway`
// so WKWebView on iOS (`tauri://localhost`) never hits CORS preflight blocks,
// NEVER handles raw Bearer JWTs in JavaScript, and auto-refreshes via Rust single-flight.

use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::config::{is_http_or_https, DEFAULT_GATEWAY_URL};
use crate::gateway::{
    apply_canonical_headers, b64_decode, b64_encode, is_loopback_host, proxy_http_client,
    send_authed_or_anon, validate_imperal_gateway_url,
};

#[derive(Debug, Deserialize)]
pub struct GatewayHttpRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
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
    validate_imperal_gateway_url(raw)
}

fn is_auth_refresh_exempt(url: &Url) -> bool {
    let p = url.path().trim_end_matches('/');
    p.starts_with("/v1/auth/refresh")
        || p.starts_with("/v1/auth/login")
        || p.starts_with("/v1/auth/register")
        || p.starts_with("/v1/auth/forgot-password")
        || p == "/v1/auth/cli/device/authorize"
        || p == "/v1/auth/cli/device/token"
        || p == "/v1/auth/.well-known/auth-config"
        || p == "/healthz"
        || p == "/readyz"
}

fn origin_from_url(url: &Url) -> String {
    let default_host = Url::parse(DEFAULT_GATEWAY_URL)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_default();
    let host = url.host_str().unwrap_or(&default_host);
    match url.port() {
        Some(port) => format!("{}://{}:{}", url.scheme(), host, port),
        None => format!("{}://{}", url.scheme(), host),
    }
}

fn refresh_gateway_url_for(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if is_loopback_host(&host) || host.starts_with("auth.") {
        return origin_from_url(url);
    }
    let configured = crate::settings_store::load_settings_sync().gateway_url;
    let trimmed = configured.trim().trim_end_matches('/');
    if is_http_or_https(trimmed) {
        trimmed.to_string()
    } else {
        DEFAULT_GATEWAY_URL.to_string()
    }
}

fn build_proxy_request(
    client: &Client,
    method: &Method,
    url: &Url,
    headers: &HashMap<String, String>,
    body_bytes: Option<&[u8]>,
) -> reqwest::RequestBuilder {
    let mut builder = client.request(method.clone(), url.clone());
    for (k, v) in headers {
        // Strip host, content-length, any caller-supplied Authorization header,
        // and canonical Imperal identity/surface headers:
        // `crate::gateway::apply_canonical_headers` is the sole authoritative
        // emitter of surface/device headers and Bearer tokens (prevents duplicates
        // or stale WebView surface tags leaking to the gateway).
        if k.eq_ignore_ascii_case("host")
            || k.eq_ignore_ascii_case("content-length")
            || k.eq_ignore_ascii_case("authorization")
            || k.eq_ignore_ascii_case("x-imperal-surface")
            || k.eq_ignore_ascii_case("x-client-surface")
            || k.eq_ignore_ascii_case("x-surface")
            || k.eq_ignore_ascii_case("x-imperal-device-id")
            || k.eq_ignore_ascii_case("x-imperal-device-type")
            || k.eq_ignore_ascii_case("x-imperal-os-name")
            || k.eq_ignore_ascii_case("x-imperal-device-name")
            || k.eq_ignore_ascii_case("x-imperal-app-version")
            || k.eq_ignore_ascii_case("x-imperal-auth-protocol")
        {
            continue;
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    if let Some(bytes) = body_bytes {
        builder = builder.body(bytes.to_vec());
    }
    builder
}

#[tauri::command]
pub async fn gateway_http_request(req: GatewayHttpRequest) -> Result<GatewayHttpResponse, String> {
    let url = validate_gateway_url(&req.url)?;
    let method = Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {}", e))?;

    let client = proxy_http_client()?;

    let body_bytes: Option<Vec<u8>> = if let Some(b64) = req.body_base64.as_deref() {
        Some(b64_decode(b64)?)
    } else {
        req.body.as_ref().map(|s| s.as_bytes().to_vec())
    };

    let resp = if is_auth_refresh_exempt(&url) {
        apply_canonical_headers(
            build_proxy_request(client, &method, &url, &req.headers, body_bytes.as_deref()),
            None,
        )
        .send()
        .await
        .map_err(|e| format!("Gateway request failed: {}", e))?
    } else {
        let refresh_gw = refresh_gateway_url_for(&url);
        send_authed_or_anon(&refresh_gw, || {
            Ok(build_proxy_request(
                client,
                &method,
                &url,
                &req.headers,
                body_bytes.as_deref(),
            ))
        })
        .await
        .map_err(|e| format!("Gateway request failed: {}", e))?
    };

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
            body: b64_encode(&raw_bytes),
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
        assert!(is_http_or_https(&resolved));
        assert_ne!(resolved, "https://panel.imperal.io");
    }

    #[test]
    fn device_approve_and_deny_are_not_exempt_from_jwt_refresh() {
        let approve = Url::parse("https://auth.imperal.io/v1/auth/cli/device/approve").unwrap();
        let deny = Url::parse("https://auth.imperal.io/v1/auth/cli/device/deny").unwrap();
        let authorize = Url::parse("https://auth.imperal.io/v1/auth/cli/device/authorize").unwrap();
        let token = Url::parse("https://auth.imperal.io/v1/auth/cli/device/token").unwrap();
        let discovery = Url::parse("https://auth.imperal.io/v1/auth/.well-known/auth-config").unwrap();
        let register = Url::parse("https://auth.imperal.io/v1/auth/register").unwrap();
        let forgot = Url::parse("https://auth.imperal.io/v1/auth/forgot-password").unwrap();
        let healthz = Url::parse("https://auth.imperal.io/healthz").unwrap();
        let readyz = Url::parse("https://auth.imperal.io/readyz").unwrap();

        assert!(!is_auth_refresh_exempt(&approve));
        assert!(!is_auth_refresh_exempt(&deny));
        assert!(is_auth_refresh_exempt(&authorize));
        assert!(is_auth_refresh_exempt(&token));
        assert!(is_auth_refresh_exempt(&discovery));
        assert!(is_auth_refresh_exempt(&register));
        assert!(is_auth_refresh_exempt(&forgot));
        assert!(is_auth_refresh_exempt(&healthz));
        assert!(is_auth_refresh_exempt(&readyz));
    }

    #[test]
    fn base64_roundtrips_binary_multipart_payload() {
        let sample: Vec<u8> = b"----WebbeeBoundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\r\n\r\n"
            .iter()
            .copied()
            .chain([0u8, 1, 2, 127, 128, 254, 255])
            .collect();
        let encoded = b64_encode(&sample);
        let decoded = b64_decode(&encoded).expect("valid base64");
        assert_eq!(decoded, sample);
    }

    #[test]
    fn proxy_strips_webview_surface_headers_so_rust_canonical_headers_are_unique() {
        let client = Client::new();
        let url = Url::parse("https://auth.imperal.io/v1/conversations").unwrap();
        let mut headers = HashMap::new();
        headers.insert("Authorization".to_string(), "Bearer leaked".to_string());
        headers.insert("X-Imperal-Surface".to_string(), "web-panel".to_string());
        headers.insert("X-Client-Surface".to_string(), "web-panel".to_string());
        headers.insert("X-Imperal-Device-Type".to_string(), "web".to_string());
        headers.insert("Accept".to_string(), "application/json".to_string());

        let built = apply_canonical_headers(
            build_proxy_request(&client, &Method::GET, &url, &headers, None),
            None,
        )
        .build()
        .expect("build proxy request");

        assert!(built.headers().get("authorization").is_none());
        let surfaces: Vec<&str> = built
            .headers()
            .get_all("x-imperal-surface")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(surfaces, vec![crate::config::canonical_surface()]);
        let client_surfaces: Vec<&str> = built
            .headers()
            .get_all("x-client-surface")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(client_surfaces, vec![crate::config::canonical_surface()]);
        let dev_types: Vec<&str> = built
            .headers()
            .get_all("x-imperal-device-type")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(dev_types, vec![crate::config::device_type()]);
        assert_eq!(
            built.headers().get("accept").and_then(|v| v.to_str().ok()),
            Some("application/json")
        );
    }
}
