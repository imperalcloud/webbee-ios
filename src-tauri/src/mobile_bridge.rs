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
    pub type SendNotificationFn = unsafe extern "C" fn(*const c_char, *const c_char);
    pub type PlayNotificationSoundFn = unsafe extern "C" fn() -> bool;
    pub type ShareContentFn = unsafe extern "C" fn(*const c_char, *const c_char) -> bool;
    pub type VoiceAudioStartFn = unsafe extern "C" fn();
    pub type VoiceAudioPlayPcm16Fn = unsafe extern "C" fn(*const c_char, f64, f64);
    pub type VoiceAudioPlayEncodedFn = unsafe extern "C" fn(*const c_char, f64);
    pub type VoiceAudioStopFn = unsafe extern "C" fn();
    pub type VoiceAudioEndFn = unsafe extern "C" fn();
    pub type DeviceGetKeyInfoFn = unsafe extern "C" fn() -> *mut c_char;
    pub type DeviceSignAssertionFn = unsafe extern "C" fn(*const c_char, *const c_char) -> *mut c_char;
    pub type FreeStringFn = unsafe extern "C" fn(*mut c_char);

    #[derive(Copy, Clone)]
    pub struct Hooks {
        pub update: UpdateLiveActivityFn,
        pub end: EndLiveActivityFn,
    }

    #[derive(Copy, Clone)]
    pub struct VoiceAudioHooks {
        pub start: VoiceAudioStartFn,
        pub play_pcm16: VoiceAudioPlayPcm16Fn,
        pub play_encoded: VoiceAudioPlayEncodedFn,
        pub stop: VoiceAudioStopFn,
        pub end: VoiceAudioEndFn,
    }

    #[derive(Copy, Clone)]
    pub struct DeviceAuthHooks {
        pub get_key_info: DeviceGetKeyInfoFn,
        pub sign_assertion: DeviceSignAssertionFn,
        pub free_str: FreeStringFn,
    }

    static HOOKS: OnceLock<Hooks> = OnceLock::new();
    static NOTIFY_HOOK: OnceLock<SendNotificationFn> = OnceLock::new();
    static SOUND_HOOK: OnceLock<PlayNotificationSoundFn> = OnceLock::new();
    static SHARE_HOOK: OnceLock<ShareContentFn> = OnceLock::new();
    static VOICE_AUDIO_HOOKS: OnceLock<VoiceAudioHooks> = OnceLock::new();
    static DEVICE_AUTH_HOOKS: OnceLock<DeviceAuthHooks> = OnceLock::new();

    pub fn register(update: UpdateLiveActivityFn, end: EndLiveActivityFn) {
        let _ = HOOKS.set(Hooks { update, end });
    }

    pub fn register_notification(send_fn: SendNotificationFn) {
        let _ = NOTIFY_HOOK.set(send_fn);
    }

    pub fn register_sound(sound_fn: PlayNotificationSoundFn) {
        let _ = SOUND_HOOK.set(sound_fn);
    }

    pub fn register_share(share_fn: ShareContentFn) {
        let _ = SHARE_HOOK.set(share_fn);
    }

    pub fn register_voice_audio(hooks: VoiceAudioHooks) {
        let _ = VOICE_AUDIO_HOOKS.set(hooks);
    }

    pub fn register_device_auth(hooks: DeviceAuthHooks) {
        let _ = DEVICE_AUTH_HOOKS.set(hooks);
    }

    pub fn get() -> Option<Hooks> {
        HOOKS.get().copied()
    }

    pub fn get_notification() -> Option<SendNotificationFn> {
        NOTIFY_HOOK.get().copied()
    }

    pub fn get_sound() -> Option<PlayNotificationSoundFn> {
        SOUND_HOOK.get().copied()
    }

    pub fn get_share() -> Option<ShareContentFn> {
        SHARE_HOOK.get().copied()
    }

    pub fn get_voice_audio() -> Option<VoiceAudioHooks> {
        VOICE_AUDIO_HOOKS.get().copied()
    }

    pub fn get_device_auth() -> Option<DeviceAuthHooks> {
        DEVICE_AUTH_HOOKS.get().copied()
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

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_notification_hook(
    send_fn: ios_live_activity_hooks::SendNotificationFn,
) {
    ios_live_activity_hooks::register_notification(send_fn);
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_extra_hooks(
    sound_fn: ios_live_activity_hooks::PlayNotificationSoundFn,
    share_fn: ios_live_activity_hooks::ShareContentFn,
    voice_start_fn: ios_live_activity_hooks::VoiceAudioStartFn,
    voice_play_pcm16_fn: ios_live_activity_hooks::VoiceAudioPlayPcm16Fn,
    voice_play_encoded_fn: ios_live_activity_hooks::VoiceAudioPlayEncodedFn,
    voice_stop_fn: ios_live_activity_hooks::VoiceAudioStopFn,
    voice_end_fn: ios_live_activity_hooks::VoiceAudioEndFn,
) {
    ios_live_activity_hooks::register_sound(sound_fn);
    ios_live_activity_hooks::register_share(share_fn);
    ios_live_activity_hooks::register_voice_audio(ios_live_activity_hooks::VoiceAudioHooks {
        start: voice_start_fn,
        play_pcm16: voice_play_pcm16_fn,
        play_encoded: voice_play_encoded_fn,
        stop: voice_stop_fn,
        end: voice_end_fn,
    });
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_device_auth_hooks(
    get_key_info_fn: ios_live_activity_hooks::DeviceGetKeyInfoFn,
    sign_assertion_fn: ios_live_activity_hooks::DeviceSignAssertionFn,
    free_str_fn: ios_live_activity_hooks::FreeStringFn,
) {
    ios_live_activity_hooks::register_device_auth(ios_live_activity_hooks::DeviceAuthHooks {
        get_key_info: get_key_info_fn,
        sign_assertion: sign_assertion_fn,
        free_str: free_str_fn,
    });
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

#[tauri::command(rename_all = "snake_case")]
pub fn send_os_notification(title: String, body: String) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CString;
        let Some(send_fn) = ios_live_activity_hooks::get_notification() else {
            return Ok(false);
        };
        let clean_title = title.trim().replace('\0', " ");
        let clean_body = body.trim().replace('\0', " ");
        let c_title = CString::new(if clean_title.is_empty() {
            "Webbee".to_string()
        } else {
            clean_title
        })
        .unwrap_or_else(|_| CString::new("Webbee").unwrap());
        let c_body = CString::new(clean_body).unwrap_or_else(|_| CString::new("").unwrap());
        unsafe {
            send_fn(c_title.as_ptr(), c_body.as_ptr());
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (title, body);
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn play_notification_sound() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(sound_fn) = ios_live_activity_hooks::get_sound() else {
            return Ok(false);
        };
        let played = unsafe { sound_fn() };
        return Ok(played);
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn share_content(title: Option<String>, text: String) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CString;
        let Some(share_fn) = ios_live_activity_hooks::get_share() else {
            return Ok(false);
        };
        let clean_title = title.unwrap_or_default().trim().replace('\0', " ");
        let clean_text = text.replace('\0', " ");
        let c_title = CString::new(clean_title).unwrap_or_else(|_| CString::new("").unwrap());
        let c_text = CString::new(clean_text).unwrap_or_else(|_| CString::new("").unwrap());
        let ok = unsafe { share_fn(c_title.as_ptr(), c_text.as_ptr()) };
        return Ok(ok);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (title, text);
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_voice_audio_start_session() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(hooks) = ios_live_activity_hooks::get_voice_audio() else {
            return Ok(false);
        };
        unsafe {
            (hooks.start)();
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_voice_audio_play_pcm16(
    pcm16_base64: String,
    sample_rate: Option<f64>,
    playback_rate: Option<f64>,
) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CString;
        let Some(hooks) = ios_live_activity_hooks::get_voice_audio() else {
            return Ok(false);
        };
        let clean = pcm16_base64.trim().replace('\0', "");
        if clean.is_empty() {
            return Ok(false);
        }
        let c_b64 = CString::new(clean).unwrap_or_else(|_| CString::new("").unwrap());
        let sr = sample_rate.unwrap_or(24_000.0).clamp(8_000.0, 96_000.0);
        let rate = playback_rate.unwrap_or(1.0).clamp(0.5, 2.5);
        unsafe {
            (hooks.play_pcm16)(c_b64.as_ptr(), sr, rate);
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (pcm16_base64, sample_rate, playback_rate);
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_voice_audio_play_encoded(
    audio_base64: String,
    playback_rate: Option<f64>,
) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CString;
        let Some(hooks) = ios_live_activity_hooks::get_voice_audio() else {
            return Ok(false);
        };
        let clean = audio_base64.trim().replace('\0', "");
        if clean.is_empty() {
            return Ok(false);
        }
        let c_b64 = CString::new(clean).unwrap_or_else(|_| CString::new("").unwrap());
        let rate = playback_rate.unwrap_or(1.0).clamp(0.5, 2.5);
        unsafe {
            (hooks.play_encoded)(c_b64.as_ptr(), rate);
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (audio_base64, playback_rate);
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_voice_audio_stop() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(hooks) = ios_live_activity_hooks::get_voice_audio() else {
            return Ok(false);
        };
        unsafe {
            (hooks.stop)();
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_voice_audio_end_session() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(hooks) = ios_live_activity_hooks::get_voice_audio() else {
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

#[tauri::command(rename_all = "snake_case")]
pub fn ios_get_device_key_info() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CStr;
        let Some(hooks) = ios_live_activity_hooks::get_device_auth() else {
            return Ok(serde_json::json!({ "supported": false }));
        };
        let ptr = unsafe { (hooks.get_key_info)() };
        if ptr.is_null() {
            return Ok(serde_json::json!({ "supported": false }));
        }
        let raw = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
        unsafe {
            (hooks.free_str)(ptr);
        }
        serde_json::from_str::<serde_json::Value>(&raw)
            .map_err(|e| format!("Invalid native device key JSON: {}", e))
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(serde_json::json!({ "supported": false }))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ios_sign_device_assertion(
    challenge: String,
    reason: Option<String>,
) -> Result<serde_json::Value, String> {
    let clean_challenge = challenge.trim().replace('\0', "");
    if clean_challenge.is_empty() {
        return Err("Challenge must not be empty".to_string());
    }
    let clean_reason = reason
        .unwrap_or_else(|| "Confirm sensitive Imperal action".to_string())
        .trim()
        .replace('\0', " ");

    #[cfg(target_os = "ios")]
    {
        // Run LAContext biometric prompt off the async runtime thread so WKWebView UI never deadlocks.
        tokio::task::spawn_blocking(move || {
            use std::ffi::{CStr, CString};
            let Some(hooks) = ios_live_activity_hooks::get_device_auth() else {
                return Ok(serde_json::json!({ "supported": false }));
            };
            let c_challenge =
                CString::new(clean_challenge).unwrap_or_else(|_| CString::new("").unwrap());
            let c_reason =
                CString::new(clean_reason).unwrap_or_else(|_| CString::new("").unwrap());
            let ptr = unsafe { (hooks.sign_assertion)(c_challenge.as_ptr(), c_reason.as_ptr()) };
            if ptr.is_null() {
                return Ok(serde_json::json!({ "supported": false }));
            }
            let raw = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
            unsafe {
                (hooks.free_str)(ptr);
            }
            serde_json::from_str::<serde_json::Value>(&raw)
                .map_err(|e| format!("Invalid native device assertion JSON: {}", e))
        })
        .await
        .map_err(|e| format!("Biometric assertion worker failed: {}", e))?
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = clean_reason;
        Ok(serde_json::json!({ "supported": false }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_ios_device_key_info_reports_unsupported_cleanly() {
        let val = ios_get_device_key_info().expect("command returns ok");
        assert_eq!(val.get("supported").and_then(|v| v.as_bool()), Some(false));
    }

    #[tokio::test]
    async fn sign_device_assertion_rejects_empty_challenge_and_degrades_on_non_ios() {
        assert!(ios_sign_device_assertion("   ".to_string(), None)
            .await
            .is_err());
        let val = ios_sign_device_assertion("cnf_123:confirm".to_string(), Some("Approve".to_string()))
            .await
            .expect("returns unsupported cleanly on host");
        assert_eq!(val.get("supported").and_then(|v| v.as_bool()), Some(false));
    }
}
