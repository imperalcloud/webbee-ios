// Webbee — Cross-platform external URL opener & mobile runtime commands

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[derive(Debug, Serialize, Deserialize)]
pub struct MobileRuntimeInfo {
    pub app_name: String,
    pub version: String,
    pub platform: String,
    pub panel_url: String,
    pub mode: String,
}

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|e| format!("Invalid URL: {}", e))?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("Only http/https external URLs are permitted".to_string());
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| format!("Failed to open URL: {}", e))
}

#[cfg(target_os = "ios")]
mod ios_live_activity_hooks {
    use std::ffi::c_char;
    use std::sync::OnceLock;

    pub type UpdateLiveActivityFn = unsafe extern "C" fn(
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
    );
    pub type EndLiveActivityFn = unsafe extern "C" fn();

    #[derive(Copy, Clone)]
    pub struct Hooks {
        pub update: UpdateLiveActivityFn,
        pub end: EndLiveActivityFn,
    }

    static HOOKS: OnceLock<Hooks> = OnceLock::new();

    pub fn register(update: UpdateLiveActivityFn, end: EndLiveActivityFn) {
        let _ = HOOKS.set(Hooks { update, end });
    }

    pub fn get() -> Option<Hooks> {
        HOOKS.get().copied()
    }
}

/// Registered from iOS `main.mm` before `ffi::start_app()` so `libwebbee_code_desktop_lib`
/// builds cleanly as both `staticlib` and `cdylib` without unresolved Swift FFI symbols.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_live_activity_hooks(
    update_fn: ios_live_activity_hooks::UpdateLiveActivityFn,
    end_fn: ios_live_activity_hooks::EndLiveActivityFn,
) {
    ios_live_activity_hooks::register(update_fn, end_fn);
}

#[tauri::command(rename_all = "snake_case")]
pub fn update_live_activity(
    phase: String,
    mode: Option<String>,
    subtitle: Option<String>,
    transcript: Option<String>,
    reply: Option<String>,
) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CString;
        let Some(hooks) = ios_live_activity_hooks::get() else {
            return Ok(false);
        };
        let to_c = |s: &str| {
            let clean = s.replace('\0', " ");
            CString::new(clean).unwrap_or_else(|_| CString::new("").unwrap())
        };
        let c_phase = to_c(phase.trim());
        let c_mode = to_c(mode.as_deref().unwrap_or("live").trim());
        let c_sub = to_c(subtitle.as_deref().unwrap_or("").trim());
        let c_tx = to_c(transcript.as_deref().unwrap_or("").trim());
        let c_rep = to_c(reply.as_deref().unwrap_or("").trim());
        unsafe {
            (hooks.update)(
                c_phase.as_ptr(),
                c_mode.as_ptr(),
                c_sub.as_ptr(),
                c_tx.as_ptr(),
                c_rep.as_ptr(),
            );
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (phase, mode, subtitle, transcript, reply);
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn end_live_activity() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(hooks) = ios_live_activity_hooks::get() else {
            return Ok(false);
        };
        unsafe {
            (hooks.end)();
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub fn get_desktop_info() -> MobileRuntimeInfo {
    MobileRuntimeInfo {
        app_name: "Webbee Mobile".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        panel_url: "https://panel.imperal.io".to_string(),
        mode: "native_mobile".to_string(),
    }
}

#[tauri::command]
pub fn open_cloud_panel(app: AppHandle) -> Result<(), String> {
    open_external_url(app, "https://panel.imperal.io".to_string())
}
