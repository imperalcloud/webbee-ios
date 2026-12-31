// Webbee Code Desktop — Unified Ecosystem & Desktop Settings Store
// Persists local desktop preferences atomically in ~/.imperal/desktop-settings.json (mode 0600)
// while keeping cloud profile/notification/coding_remote settings synchronized via auth.imperal.io.

use crate::config::{DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(default)]
pub struct DesktopEnabledModules {
    pub conversations: bool,
    pub code: bool,
    pub dev: bool,
    pub agents: bool,
    pub ops: bool,
    pub coworking: bool,
    pub apps: bool,
    pub automations: bool,
}

impl Default for DesktopEnabledModules {
    fn default() -> Self {
        Self {
            conversations: true,
            code: true,
            dev: false,
            agents: true,
            ops: false,
            coworking: false,
            apps: true,
            automations: true,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(default)]
pub struct DesktopSettings {
    pub gateway_url: String,
    pub panel_url: String,
    pub theme: String,              // "dark" | "light" | "system"
    pub effects_mode: String,       // "auto" | "on" | "off" (auto disables effects on iOS Low Power Mode)
    pub language: String,           // "ru" | "en" | "auto"
    pub default_agent_mode: String, // "default" | "plan" | "autopilot"
    pub default_model_tier: String, // "" | "webbeesmart" | "supersmart" | "ultrasmart"
    pub marathon_mode: bool,
    pub show_thinking: bool,
    pub show_kernel_notes: bool,
    pub auto_approve_reads: bool,
    pub terminal_shell: String,
    pub terminal_font_size: u16,
    pub terminal_scrollback: u32,
    pub memory_limit_mb: u32,
    pub notify_mirror: String,      // "off" | "tg" | "panel" | "both"
    pub editor_font_size: u16,
    pub editor_word_wrap: bool,
    pub editor_show_hidden: bool,
    pub notifications_desktop: bool,
    pub notifications_sound: bool,
    pub coding_remote_sync: bool,
    pub compact_sidebar: bool,
    pub onboarding_completed: bool,
    pub last_account: String,
    pub enabled_modules: DesktopEnabledModules,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            gateway_url: DEFAULT_GATEWAY_URL.to_string(),
            panel_url: DEFAULT_PANEL_URL.to_string(),
            theme: "system".to_string(),
            effects_mode: "auto".to_string(),
            language: "en".to_string(),
            default_agent_mode: "default".to_string(),
            default_model_tier: "".to_string(),
            marathon_mode: true,
            show_thinking: true,
            show_kernel_notes: false,
            auto_approve_reads: true,
            terminal_shell: "".to_string(),
            terminal_font_size: 13,
            terminal_scrollback: 5000,
            memory_limit_mb: 0,
            notify_mirror: "off".to_string(),
            editor_font_size: 13,
            editor_word_wrap: false,
            editor_show_hidden: false,
            notifications_desktop: true,
            notifications_sound: true,
            coding_remote_sync: true,
            compact_sidebar: true,
            onboarding_completed: false,
            last_account: String::new(),
            enabled_modules: DesktopEnabledModules::default(),
        }
    }
}

pub fn validate_gateway_url(url: &str) -> Result<(), String> {
    crate::config::validate_configured_url(url)
}

pub fn sanitize_settings(mut s: DesktopSettings) -> Result<DesktopSettings, String> {
    s.gateway_url = s.gateway_url.trim().trim_end_matches('/').to_string();
    if s.gateway_url.is_empty() {
        s.gateway_url = DEFAULT_GATEWAY_URL.to_string();
    }
    validate_gateway_url(&s.gateway_url)?;

    s.panel_url = s.panel_url.trim().trim_end_matches('/').to_string();
    if s.panel_url.is_empty() {
        s.panel_url = DEFAULT_PANEL_URL.to_string();
    }
    validate_gateway_url(&s.panel_url)?;

    if !matches!(s.theme.as_str(), "dark" | "light" | "system") {
        s.theme = "system".to_string();
    }
    if !matches!(s.effects_mode.as_str(), "auto" | "on" | "off") {
        s.effects_mode = "auto".to_string();
    }
    if !matches!(s.language.as_str(), "en" | "ru" | "auto") {
        s.language = "en".to_string();
    }
    if !matches!(s.default_agent_mode.as_str(), "default" | "plan" | "autopilot") {
        s.default_agent_mode = "default".to_string();
    }
    if !matches!(
        s.default_model_tier.as_str(),
        "" | "webbeesmart" | "supersmart" | "ultrasmart"
    ) {
        s.default_model_tier = "".to_string();
    }
    s.terminal_font_size = s.terminal_font_size.clamp(10, 24);
    s.terminal_scrollback = s.terminal_scrollback.clamp(500, 50000);
    if s.memory_limit_mb > 0 {
        s.memory_limit_mb = s.memory_limit_mb.clamp(512, 65536);
    }
    if !matches!(s.notify_mirror.as_str(), "off" | "tg" | "panel" | "both") {
        s.notify_mirror = "off".to_string();
    }
    s.editor_font_size = s.editor_font_size.clamp(10, 24);
    s.terminal_shell = s.terminal_shell.trim().to_string();
    s.last_account = s.last_account.trim().chars().take(254).collect();
    Ok(s)
}

fn settings_file_path() -> Option<PathBuf> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        if let Some(dir) = APP_DATA_DIR.get() {
            return Some(dir.join("desktop-settings.json"));
        }
        if let Some(dir) = dirs::data_local_dir() {
            return Some(dir.join("imperal").join("desktop-settings.json"));
        }
        return dirs::home_dir().map(|h| h.join("Library").join("Application Support").join("imperal").join("desktop-settings.json"));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        dirs::home_dir().map(|h| h.join(".imperal").join("desktop-settings.json"))
    }
}

pub fn load_settings_sync() -> DesktopSettings {
    if let Some(path) = settings_file_path() {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<DesktopSettings>(&raw) {
                if let Ok(clean) = sanitize_settings(parsed) {
                    return clean;
                }
            }
        }
    }
    DesktopSettings::default()
}

fn write_atomic_json<T: Serialize>(path: &PathBuf, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {}", e))?;
    }
    let json_str = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp_path = path.with_extension(format!("tmp.{}", std::process::id()));

    #[cfg(unix)]
    {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = options.open(&tmp_path).map_err(|e| e.to_string())?;
        file.write_all(json_str.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    {
        fs::write(&tmp_path, &json_str).map_err(|e| e.to_string())?;
    }

    fs::rename(&tmp_path, path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Updates ONLY the non-secret `last_account` hint (email or nickname, never tokens)
/// in `desktop-settings.json` so WatchConnectivity can pre-fill the account on Apple Watch
/// for gateway `POST /v1/auth/cli/device/authorize` sign-in request routing.
pub fn sync_last_account_sync(account: Option<&str>) {
    #[cfg(test)]
    {
        let _ = account;
        return;
    }
    #[cfg(not(test))]
    {
        let normalized: String = account
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(254).collect())
            .unwrap_or_default();
        let mut current = load_settings_sync();
        if current.last_account == normalized {
            return;
        }
        current.last_account = normalized;
        if let Some(path) = settings_file_path() {
            let _ = write_atomic_json(&path, &current);
        }
    }
}

#[tauri::command]
pub async fn get_desktop_settings() -> Result<DesktopSettings, String> {
    Ok(load_settings_sync())
}

#[tauri::command]
pub async fn save_desktop_settings(settings: DesktopSettings) -> Result<DesktopSettings, String> {
    let mut clean = sanitize_settings(settings)?;
    if clean.last_account.is_empty() {
        let existing = load_settings_sync().last_account;
        if !existing.is_empty() {
            clean.last_account = existing;
        }
    }
    if let Some(path) = settings_file_path() {
        write_atomic_json(&path, &clean)?;
    }
    Ok(clean)
}

#[tauri::command]
pub async fn reset_desktop_settings() -> Result<DesktopSettings, String> {
    let defaults = DesktopSettings::default();
    if let Some(path) = settings_file_path() {
        write_atomic_json(&path, &defaults)?;
    }
    Ok(defaults)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gateway_url_validation() {
        assert!(validate_gateway_url("https://auth.imperal.io").is_ok());
        assert!(validate_gateway_url("http://127.0.0.1:8080").is_ok());
        assert!(validate_gateway_url("http://localhost:3000").is_ok());
        assert!(validate_gateway_url("http://evil.example.com").is_err());
        assert!(validate_gateway_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn test_sanitize_settings_clamps_and_normalizes() {
        let mut s = DesktopSettings::default();
        s.gateway_url = "https://auth.imperal.io/".to_string();
        s.theme = "neon".to_string();
        s.effects_mode = "turbo".to_string();
        s.default_agent_mode = "invalid".to_string();
        s.terminal_font_size = 99;
        s.editor_font_size = 4;
        let clean = sanitize_settings(s).unwrap();
        assert_eq!(clean.gateway_url, "https://auth.imperal.io");
        assert_eq!(clean.theme, "system");
        assert_eq!(clean.effects_mode, "auto");
        assert_eq!(clean.language, "en");
        assert_eq!(clean.default_agent_mode, "default");
        assert_eq!(clean.terminal_font_size, 24);
        assert_eq!(clean.editor_font_size, 10);
    }
}
