//! Centralized runtime configuration and canonical constants for Webbee Mobile (iOS / Rust).
//! Single source of truth for gateway/panel URLs, canonical surfaces, device metadata, and URL validation.

use url::Url;

/// Canonical Imperal root domain for strict host allowlisting.
pub const IMPERAL_ROOT_DOMAIN: &str = "imperal.io";

/// Default Imperal Auth Gateway URL (used only when no env/settings override is configured).
pub const DEFAULT_GATEWAY_URL: &str = "https://auth.imperal.io";

/// Default Imperal Web Panel URL.
pub const DEFAULT_PANEL_URL: &str = "https://panel.imperal.io";

/// Compile-time application version from Cargo.toml (never hardcoded elsewhere).
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Canonical iOS surface identifier across HTTP, SSE, and Live Voice WS.
pub const SURFACE_IOS: &str = "ios";

/// Canonical Apple Watch surface identifier.
pub const SURFACE_WATCH: &str = "watch";

/// Canonical Android surface identifier.
pub const SURFACE_ANDROID: &str = "android-phone";

/// Canonical Desktop surface identifier.
pub const SURFACE_DESKTOP: &str = "desktop";

/// Canonical HKDF salt for `imperal-pq-auth-v1`.
pub const PQ_AUTH_SALT: &[u8] = b"imperal-pq-v1";

/// Canonical protocol label for PQ auth.
pub const PQ_AUTH_PROTOCOL: &str = "imperal-pq-auth-v1";

/// Canonical PoP protocol label for `X-Imperal-Proof` signing string (`imperal-pop-v1`).
pub const POP_PROTOCOL: &str = "imperal-pop-v1";

/// Canonical auth protocol version header/marker.
pub const AUTH_PROTOCOL_VERSION: &str = "imperal-auth-v2";

/// Returns the canonical Imperal surface for the current compilation target.
pub const fn canonical_surface() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        SURFACE_IOS
    }
    #[cfg(target_os = "android")]
    {
        SURFACE_ANDROID
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        SURFACE_DESKTOP
    }
}

/// Returns the canonical device type for the current compilation target.
pub const fn device_type() -> &'static str {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        "mobile"
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        "desktop"
    }
}

/// Returns the canonical OS name for the current compilation target.
pub const fn os_name() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        "iOS"
    }
    #[cfg(target_os = "android")]
    {
        "Android"
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        std::env::consts::OS
    }
}

/// Returns the default human-readable device name when OS metadata is unavailable.
pub const fn default_device_name() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        "Webbee iPhone"
    }
    #[cfg(target_os = "android")]
    {
        "Webbee Android"
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        "Webbee Desktop"
    }
}

/// Returns true if `s` starts with `https://` or `http://`.
pub fn is_http_or_https(s: &str) -> bool {
    s.starts_with("https://") || s.starts_with("http://")
}

/// Validates that a URL targets `*.imperal.io` over HTTPS (or loopback HTTP/HTTPS for local dev/tests).
pub fn validate_gateway_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|e| format!("Invalid URL: {}", e))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?
        .to_ascii_lowercase();

    let is_imperal = host == IMPERAL_ROOT_DOMAIN
        || (host.ends_with(IMPERAL_ROOT_DOMAIN)
            && host.len() > IMPERAL_ROOT_DOMAIN.len()
            && host.as_bytes()[host.len() - IMPERAL_ROOT_DOMAIN.len() - 1] == b'.');
    let is_loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]";

    match parsed.scheme() {
        "https" if is_imperal || is_loopback => Ok(parsed),
        "http" if is_loopback => Ok(parsed),
        _ => Err(format!(
            "Blocked non-gateway host or insecure scheme: {}",
            host
        )),
    }
}

/// Validates a user-configured HTTPS (or loopback HTTP) base URL for settings.
pub fn validate_configured_url(raw: &str) -> Result<(), String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Invalid gateway URL format".to_string())?;
    match parsed.scheme() {
        "https" => Ok(()),
        "http" => {
            if matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1")) {
                Ok(())
            } else {
                Err("HTTP gateway is only allowed for localhost or 127.0.0.1".to_string())
            }
        }
        _ => Err("Gateway URL must use https:// or local http://127.0.0.1".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_imperal_and_loopback_urls() {
        assert!(validate_gateway_url("https://auth.imperal.io/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://panel.imperal.io/api/health").is_ok());
        assert!(validate_gateway_url("http://127.0.0.1:8000/v1/auth/me").is_ok());
        assert!(validate_gateway_url("http://localhost:8080/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://evilimperal.io/v1/auth/me").is_err());
        assert!(validate_gateway_url("https://evil.example.com/v1/auth/me").is_err());
        assert!(validate_gateway_url("http://auth.imperal.io/v1/auth/me").is_err());
        assert!(validate_gateway_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn canonical_constants_match_protocol() {
        assert_eq!(SURFACE_IOS, "ios");
        assert_eq!(SURFACE_WATCH, "watch");
        assert_eq!(PQ_AUTH_SALT, b"imperal-pq-v1");
        assert_eq!(PQ_AUTH_PROTOCOL, "imperal-pq-auth-v1");
        assert!(!APP_VERSION.is_empty());
    }
}
