// Webbee Code Desktop — Auth Subsystem
// Device flow and token refresh support in Rust core

use serde::{Deserialize, Serialize};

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
pub struct AuthStatus {
    pub is_authenticated: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
}

#[tauri::command]
pub async fn check_auth_status() -> Result<AuthStatus, String> {
    let creds = crate::keychain::get_credentials().await?;
    if !creds.access_token.is_empty() {
        Ok(AuthStatus {
            is_authenticated: true,
            email: creds.email,
            plan: creds.plan,
        })
    } else {
        Ok(AuthStatus {
            is_authenticated: false,
            email: None,
            plan: None,
        })
    }
}
