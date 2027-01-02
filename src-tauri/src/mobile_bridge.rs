// Webbee — Cross-platform external URL opener, iOS Keychain FFI & mobile runtime commands

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::config::{APP_VERSION, DEFAULT_PANEL_URL};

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
        *const c_char,
    );
    pub type EndLiveActivityFn = unsafe extern "C" fn();
    pub type SendNotificationFn = unsafe extern "C" fn(*const c_char, *const c_char, *const c_char);
    pub type RequestPushRegistrationFn = unsafe extern "C" fn();
    pub type PlayNotificationSoundFn = unsafe extern "C" fn() -> bool;
    pub type ShareContentFn = unsafe extern "C" fn(*const c_char, *const c_char) -> bool;
    pub type VoiceAudioStartFn = unsafe extern "C" fn();
    pub type VoiceAudioPlayPcm16Fn = unsafe extern "C" fn(*const c_char, f64, f64);
    pub type VoiceAudioPlayEncodedFn = unsafe extern "C" fn(*const c_char, f64);
    pub type VoiceAudioStopFn = unsafe extern "C" fn();
    pub type VoiceAudioEndFn = unsafe extern "C" fn();
    pub type DeviceGetKeyInfoFn = unsafe extern "C" fn() -> *mut c_char;
    pub type DeviceSignAssertionFn = unsafe extern "C" fn(*const c_char, *const c_char) -> *mut c_char;
    pub type KeychainGetOrCreateSecretFn =
        unsafe extern "C" fn(*const c_char, *const c_char, usize) -> *mut c_char;
    pub type KeychainDeleteSecretFn = unsafe extern "C" fn(*const c_char, *const c_char) -> bool;
    pub type StorageProtectPathFn = unsafe extern "C" fn(*const c_char) -> bool;
    pub type RuntimeStatusGetFn = unsafe extern "C" fn() -> *mut c_char;
    pub type BiometricsStatusFn = unsafe extern "C" fn() -> *mut c_char;
    pub type BiometricsAuthenticateFn = unsafe extern "C" fn(*const c_char, bool) -> *mut c_char;
    pub type KeychainBiometricSecretFn =
        unsafe extern "C" fn(*const c_char, *const c_char, usize, *const c_char) -> *mut c_char;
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

    #[derive(Copy, Clone)]
    pub struct KeychainHooks {
        pub get_or_create_secret: KeychainGetOrCreateSecretFn,
        pub delete_secret: KeychainDeleteSecretFn,
        pub free_str: FreeStringFn,
    }

    #[derive(Copy, Clone)]
    pub struct RuntimeStatusHooks {
        pub get_status: RuntimeStatusGetFn,
        pub free_str: FreeStringFn,
    }

    #[derive(Copy, Clone)]
    pub struct BiometricsHooks {
        pub get_status: BiometricsStatusFn,
        pub authenticate: BiometricsAuthenticateFn,
        pub get_or_create_biometric_secret: KeychainBiometricSecretFn,
        pub free_str: FreeStringFn,
    }

    static HOOKS: OnceLock<Hooks> = OnceLock::new();
    static NOTIFY_HOOK: OnceLock<SendNotificationFn> = OnceLock::new();
    static PUSH_HOOK: OnceLock<RequestPushRegistrationFn> = OnceLock::new();
    static SOUND_HOOK: OnceLock<PlayNotificationSoundFn> = OnceLock::new();
    static SHARE_HOOK: OnceLock<ShareContentFn> = OnceLock::new();
    static VOICE_AUDIO_HOOKS: OnceLock<VoiceAudioHooks> = OnceLock::new();
    static DEVICE_AUTH_HOOKS: OnceLock<DeviceAuthHooks> = OnceLock::new();
    static KEYCHAIN_HOOKS: OnceLock<KeychainHooks> = OnceLock::new();
    static STORAGE_PROTECT_HOOK: OnceLock<StorageProtectPathFn> = OnceLock::new();
    static RUNTIME_STATUS_HOOKS: OnceLock<RuntimeStatusHooks> = OnceLock::new();
    static BIOMETRICS_HOOKS: OnceLock<BiometricsHooks> = OnceLock::new();

    pub fn register(update: UpdateLiveActivityFn, end: EndLiveActivityFn) {
        let _ = HOOKS.set(Hooks { update, end });
    }

    pub fn register_notification(send_fn: SendNotificationFn) {
        let _ = NOTIFY_HOOK.set(send_fn);
    }

    pub fn register_push(request_push_fn: RequestPushRegistrationFn) {
        let _ = PUSH_HOOK.set(request_push_fn);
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

    pub fn register_keychain(hooks: KeychainHooks) {
        let _ = KEYCHAIN_HOOKS.set(hooks);
    }

    pub fn register_storage_protect(protect_fn: StorageProtectPathFn) {
        let _ = STORAGE_PROTECT_HOOK.set(protect_fn);
    }

    pub fn register_runtime_status(hooks: RuntimeStatusHooks) {
        let _ = RUNTIME_STATUS_HOOKS.set(hooks);
    }

    pub fn register_biometrics(hooks: BiometricsHooks) {
        let _ = BIOMETRICS_HOOKS.set(hooks);
    }

    pub fn get() -> Option<Hooks> {
        HOOKS.get().copied()
    }

    pub fn get_notification() -> Option<SendNotificationFn> {
        NOTIFY_HOOK.get().copied()
    }

    pub fn get_push() -> Option<RequestPushRegistrationFn> {
        PUSH_HOOK.get().copied()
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

    pub fn get_keychain() -> Option<KeychainHooks> {
        KEYCHAIN_HOOKS.get().copied()
    }

    pub fn get_storage_protect() -> Option<StorageProtectPathFn> {
        STORAGE_PROTECT_HOOK.get().copied()
    }

    pub fn get_runtime_status() -> Option<RuntimeStatusHooks> {
        RUNTIME_STATUS_HOOKS.get().copied()
    }

    pub fn get_biometrics() -> Option<BiometricsHooks> {
        BIOMETRICS_HOOKS.get().copied()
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
pub extern "C" fn webbee_register_ios_push_hook(
    request_push_fn: ios_live_activity_hooks::RequestPushRegistrationFn,
) {
    ios_live_activity_hooks::register_push(request_push_fn);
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

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_keychain_hooks(
    get_or_create_secret_fn: ios_live_activity_hooks::KeychainGetOrCreateSecretFn,
    delete_secret_fn: ios_live_activity_hooks::KeychainDeleteSecretFn,
    free_str_fn: ios_live_activity_hooks::FreeStringFn,
) {
    ios_live_activity_hooks::register_keychain(ios_live_activity_hooks::KeychainHooks {
        get_or_create_secret: get_or_create_secret_fn,
        delete_secret: delete_secret_fn,
        free_str: free_str_fn,
    });
}

/// Returns base64-encoded random secret bytes persisted in iOS Keychain
/// (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
#[cfg(target_os = "ios")]
pub fn ios_keychain_get_or_create_secret(
    service: &str,
    account: &str,
    byte_len: usize,
) -> Option<String> {
    use std::ffi::{CStr, CString};
    let hooks = ios_live_activity_hooks::get_keychain()?;
    let c_service = CString::new(service.replace('\0', "")).ok()?;
    let c_account = CString::new(account.replace('\0', "")).ok()?;
    let ptr = unsafe { (hooks.get_or_create_secret)(c_service.as_ptr(), c_account.as_ptr(), byte_len) };
    if ptr.is_null() {
        return None;
    }
    let val = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
    unsafe {
        (hooks.free_str)(ptr);
    }
    let clean = val.trim().to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

/// Deletes a secret entry from iOS Keychain.
#[cfg(target_os = "ios")]
pub fn ios_keychain_delete_secret(service: &str, account: &str) -> bool {
    use std::ffi::CString;
    let Some(hooks) = ios_live_activity_hooks::get_keychain() else {
        return false;
    };
    let Ok(c_service) = CString::new(service.replace('\0', "")) else {
        return false;
    };
    let Ok(c_account) = CString::new(account.replace('\0', "")) else {
        return false;
    };
    unsafe { (hooks.delete_secret)(c_service.as_ptr(), c_account.as_ptr()) }
}

/// Called from `main.mm` on iOS to register the Swift `webbee_ios_protect_path` FFI hook
/// (`NSFileProtectionCompleteUntilFirstUserAuthentication` + `isExcludedFromBackup = true`).
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_storage_protect_hook(
    protect_fn: ios_live_activity_hooks::StorageProtectPathFn,
) {
    ios_live_activity_hooks::register_storage_protect(protect_fn);
}

/// Called from `main.mm` on iOS to register native `LAContext` Biometrics & `.userPresence` Keychain FFI hooks.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_biometrics_hooks(
    status_fn: ios_live_activity_hooks::BiometricsStatusFn,
    authenticate_fn: ios_live_activity_hooks::BiometricsAuthenticateFn,
    biometric_secret_fn: ios_live_activity_hooks::KeychainBiometricSecretFn,
    free_str_fn: ios_live_activity_hooks::FreeStringFn,
) {
    ios_live_activity_hooks::register_biometrics(ios_live_activity_hooks::BiometricsHooks {
        get_status: status_fn,
        authenticate: authenticate_fn,
        get_or_create_biometric_secret: biometric_secret_fn,
        free_str: free_str_fn,
    });
}

/// Fetches or generates a biometric-protected (`.userPresence`) secret from iOS Keychain.
/// Returns `None` on non-iOS hosts or if the user cancels Face ID / Touch ID.
#[cfg(target_os = "ios")]
pub fn ios_keychain_get_or_create_biometric_secret(
    service: &str,
    account: &str,
    byte_len: usize,
    reason: &str,
) -> Option<String> {
    use std::ffi::{CStr, CString};
    let hooks = ios_live_activity_hooks::get_biometrics()?;
    let c_service = CString::new(service.replace('\0', "")).ok()?;
    let c_account = CString::new(account.replace('\0', "")).ok()?;
    let c_reason = CString::new(reason.replace('\0', " ")).ok()?;
    let ptr = unsafe {
        (hooks.get_or_create_biometric_secret)(
            c_service.as_ptr(),
            c_account.as_ptr(),
            byte_len,
            c_reason.as_ptr(),
        )
    };
    if ptr.is_null() {
        return None;
    }
    let val = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
    unsafe {
        (hooks.free_str)(ptr);
    }
    let clean = val.trim().to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

#[cfg(not(target_os = "ios"))]
#[allow(dead_code)]
pub fn ios_keychain_get_or_create_biometric_secret(
    _service: &str,
    _account: &str,
    _byte_len: usize,
    _reason: &str,
) -> Option<String> {
    None
}

/// Applies native iOS Data Protection and excludes the path from iCloud backups.
#[cfg(target_os = "ios")]
pub fn ios_protect_local_path(path: &str) -> bool {
    use std::ffi::CString;
    let Some(protect_fn) = ios_live_activity_hooks::get_storage_protect() else {
        return false;
    };
    let Ok(c_path) = CString::new(path.replace('\0', "")) else {
        return false;
    };
    unsafe { protect_fn(c_path.as_ptr()) }
}

#[cfg(not(target_os = "ios"))]
pub fn ios_protect_local_path(_path: &str) -> bool {
    true
}

/// Called from Swift `WebbeeIOSBridge` when a paired Apple Watch initiates RFC 8628
/// device-code pairing and sends ONLY its `user_code` over WatchConnectivity (zero token sharing).
/// Rust approves the code via `POST /v1/auth/cli/device/approve` using iPhone's own single-owner session
/// and returns a C JSON string `{"ok": true/false, ...}` (freed via `webbee_rust_free_string`).
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_approve_watch_device_code(
    user_code: *const std::ffi::c_char,
    device_name: *const std::ffi::c_char,
) -> *mut std::ffi::c_char {
    use std::ffi::{CStr, CString};
    let code = if user_code.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(user_code).to_string_lossy().trim().to_string() }
    };
    let _device_name = if device_name.is_null() {
        "Apple Watch".to_string()
    } else {
        unsafe { CStr::from_ptr(device_name).to_string_lossy().trim().to_string() }
    };

    let json_str = if code.is_empty() {
        r#"{"ok":false,"error":"empty_user_code"}"#.to_string()
    } else {
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("runtime_init_failed: {}", e))
            .and_then(|rt| {
                // Watch pairing passes only `user_code` (not a gateway `request_id`).
                rt.block_on(crate::gateway::approve_watch_device_code(&code, None))
            });
        match result {
            Ok(val) => serde_json::to_string(&val)
                .unwrap_or_else(|_| r#"{"ok":true}"#.to_string()),
            Err(err) => serde_json::json!({ "ok": false, "error": err }).to_string(),
        }
    };

    CString::new(json_str)
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_free_string(ptr: *mut std::ffi::c_char) {
    if !ptr.is_null() {
        unsafe {
            let _ = std::ffi::CString::from_raw(ptr);
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub fn update_live_activity(
    phase: String,
    mode: Option<String>,
    subtitle: Option<String>,
    transcript: Option<String>,
    reply: Option<String>,
    active_agents_count: Option<u32>,
    waiting_count: Option<u32>,
    progress: Option<f64>,
    device_label: Option<String>,
    deep_link: Option<String>,
    task_title: Option<String>,
    action_line: Option<String>,
    thinking_line: Option<String>,
    guide_line: Option<String>,
    alert_text: Option<String>,
    step_label: Option<String>,
    focused_agent_id: Option<String>,
    agent_slots: Option<serde_json::Value>,
    recent_beats: Option<serde_json::Value>,
) -> Result<bool, String> {
    let slots = agent_slots
        .filter(|v| v.is_array())
        .unwrap_or_else(|| serde_json::json!([]));
    let beats = recent_beats
        .filter(|v| v.is_array())
        .unwrap_or_else(|| serde_json::json!([]));
    let meta = serde_json::json!({
        "active_agents_count": active_agents_count.unwrap_or(0),
        "waiting_count": waiting_count.unwrap_or(0),
        "progress": progress.unwrap_or(0.0),
        "device_label": device_label.as_deref().map(str::trim).unwrap_or(""),
        "deep_link": deep_link.as_deref().map(str::trim).unwrap_or(""),
        "task_title": task_title.as_deref().map(str::trim).unwrap_or(""),
        "action_line": action_line.as_deref().map(str::trim).unwrap_or(""),
        "thinking_line": thinking_line.as_deref().map(str::trim).unwrap_or(""),
        "guide_line": guide_line.as_deref().map(str::trim).unwrap_or(""),
        "alert_text": alert_text.as_deref().map(str::trim).unwrap_or(""),
        "step_label": step_label.as_deref().map(str::trim).unwrap_or(""),
        "focused_agent_id": focused_agent_id.as_deref().map(str::trim).unwrap_or(""),
        "agent_slots": slots,
        "recent_beats": beats,
    });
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
        let c_meta = to_c(&meta.to_string());
        unsafe {
            (hooks.update)(
                c_phase.as_ptr(),
                c_mode.as_ptr(),
                c_sub.as_ptr(),
                c_tx.as_ptr(),
                c_rep.as_ptr(),
                c_meta.as_ptr(),
            );
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (phase, mode, subtitle, transcript, reply, meta);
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
pub fn request_push_notifications() -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let Some(request_fn) = ios_live_activity_hooks::get_push() else {
            return Ok(false);
        };
        unsafe {
            request_fn();
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn send_os_notification(
    title: String,
    body: String,
    kind: Option<String>,
    conversation_id: Option<String>,
    agent_id: Option<String>,
    request_id: Option<String>,
    confirmation_id: Option<String>,
) -> Result<bool, String> {
    let meta = serde_json::json!({
        "kind": kind.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "conversation_id": conversation_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "agent_id": agent_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "request_id": request_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "confirmation_id": confirmation_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    });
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
        let c_meta = CString::new(meta.to_string()).unwrap_or_else(|_| CString::new("{}").unwrap());
        unsafe {
            send_fn(c_title.as_ptr(), c_body.as_ptr(), c_meta.as_ptr());
        }
        return Ok(true);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (title, body, meta);
        Ok(false)
    }
}

static BRIDGE_APP_HANDLE: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
static PENDING_NOTIFICATION_CLICK: std::sync::OnceLock<std::sync::Mutex<Option<serde_json::Value>>> =
    std::sync::OnceLock::new();

pub fn set_app_handle(app: AppHandle) {
    let _ = BRIDGE_APP_HANDLE.set(app);
}

pub fn app_handle() -> Option<&'static AppHandle> {
    BRIDGE_APP_HANDLE.get()
}

fn pending_click_slot() -> &'static std::sync::Mutex<Option<serde_json::Value>> {
    PENDING_NOTIFICATION_CLICK.get_or_init(|| std::sync::Mutex::new(None))
}

/// Called from Swift `WebbeeIOSBridge` when the user taps a native iOS notification.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_on_notification_clicked(payload_json: *const std::ffi::c_char) {
    use std::ffi::CStr;
    use tauri::Emitter;
    if payload_json.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(payload_json).to_string_lossy().into_owned() };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    if let Ok(mut slot) = pending_click_slot().lock() {
        *slot = Some(val.clone());
    }
    if let Some(app) = BRIDGE_APP_HANDLE.get() {
        let _ = app.emit("webbee-notification-clicked", val);
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn consume_pending_notification_click() -> Option<serde_json::Value> {
    pending_click_slot().lock().ok().and_then(|mut slot| slot.take())
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_register_ios_runtime_status_hook(
    get_runtime_status_fn: ios_live_activity_hooks::RuntimeStatusGetFn,
    free_str_fn: ios_live_activity_hooks::FreeStringFn,
) {
    ios_live_activity_hooks::register_runtime_status(ios_live_activity_hooks::RuntimeStatusHooks {
        get_status: get_runtime_status_fn,
        free_str: free_str_fn,
    });
}

fn dispatch_ios_runtime_event(val: serde_json::Value) {
    use tauri::Emitter;
    let kind = val.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "network_path_change" {
        let satisfied = val
            .get("network_satisfied")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let switched = val
            .get("switched_interface")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if satisfied || switched {
            crate::hub_events::notify_foreground_resume();
        }
    }
    if let Some(app) = BRIDGE_APP_HANDLE.get() {
        let _ = app.emit("webbee-ios-runtime-event", val);
    }
}

/// Called from Swift `WebbeeIOSBridge` on Low Power Mode changes, AVAudioSession interruptions/route changes,
/// and NWPathMonitor Wi-Fi <-> Cellular transitions.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_on_ios_runtime_event(payload_json: *const std::ffi::c_char) {
    use std::ffi::CStr;
    if payload_json.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(payload_json).to_string_lossy().into_owned() };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    dispatch_ios_runtime_event(val);
}

#[tauri::command(rename_all = "snake_case")]
pub fn ios_get_runtime_status() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CStr;
        let Some(hooks) = ios_live_activity_hooks::get_runtime_status() else {
            return Ok(serde_json::json!({
                "supported": false,
                "low_power_mode": false,
                "network_satisfied": true,
                "network_interface": "unknown",
            }));
        };
        let ptr = unsafe { (hooks.get_status)() };
        if ptr.is_null() {
            return Ok(serde_json::json!({
                "supported": false,
                "low_power_mode": false,
                "network_satisfied": true,
                "network_interface": "unknown",
            }));
        }
        let raw = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
        unsafe {
            (hooks.free_str)(ptr);
        }
        serde_json::from_str::<serde_json::Value>(&raw)
            .map_err(|e| format!("Invalid native runtime status JSON: {}", e))
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(serde_json::json!({
            "supported": false,
            "low_power_mode": false,
            "network_satisfied": true,
            "network_interface": "unknown",
        }))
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
        version: APP_VERSION.to_string(),
        platform: std::env::consts::OS.to_string(),
        panel_url: DEFAULT_PANEL_URL.to_string(),
        mode: "native_mobile".to_string(),
    }
}

#[tauri::command]
pub fn open_cloud_panel(app: AppHandle) -> Result<(), String> {
    open_external_url(app, DEFAULT_PANEL_URL.to_string())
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

#[tauri::command(rename_all = "snake_case")]
pub fn ios_get_biometrics_status() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "ios")]
    {
        use std::ffi::CStr;
        let Some(hooks) = ios_live_activity_hooks::get_biometrics() else {
            return Ok(serde_json::json!({
                "supported": false,
                "available": false,
                "biometry_type": "none",
                "hardware_biometry_type": "none",
                "passcode_fallback_available": false,
                "simulator": false
            }));
        };
        let ptr = unsafe { (hooks.get_status)() };
        if ptr.is_null() {
            return Ok(serde_json::json!({
                "supported": false,
                "available": false,
                "biometry_type": "none",
                "hardware_biometry_type": "none",
                "passcode_fallback_available": false,
                "simulator": false
            }));
        }
        let raw = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
        unsafe {
            (hooks.free_str)(ptr);
        }
        serde_json::from_str::<serde_json::Value>(&raw)
            .map_err(|e| format!("Invalid native biometrics status JSON: {}", e))
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(serde_json::json!({
            "supported": false,
            "available": false,
            "biometry_type": "none",
            "hardware_biometry_type": "none",
            "passcode_fallback_available": false,
            "simulator": false
        }))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ios_authenticate_biometrics(
    reason: Option<String>,
    allow_device_passcode: Option<bool>,
) -> Result<serde_json::Value, String> {
    let clean_reason = reason
        .unwrap_or_else(|| "Confirm sensitive Webbee action".to_string())
        .trim()
        .replace('\0', " ");
    let allow_passcode = allow_device_passcode.unwrap_or(true);

    #[cfg(target_os = "ios")]
    {
        tokio::task::spawn_blocking(move || {
            use std::ffi::{CStr, CString};
            let Some(hooks) = ios_live_activity_hooks::get_biometrics() else {
                return Ok(serde_json::json!({
                    "ok": false,
                    "supported": false,
                    "available": false,
                    "auth_method": "unavailable",
                    "fallback_allowed": true
                }));
            };
            let c_reason =
                CString::new(clean_reason).unwrap_or_else(|_| CString::new("").unwrap());
            let ptr = unsafe { (hooks.authenticate)(c_reason.as_ptr(), allow_passcode) };
            if ptr.is_null() {
                return Ok(serde_json::json!({
                    "ok": false,
                    "supported": false,
                    "available": false,
                    "auth_method": "unavailable",
                    "fallback_allowed": true
                }));
            }
            let raw = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
            unsafe {
                (hooks.free_str)(ptr);
            }
            serde_json::from_str::<serde_json::Value>(&raw)
                .map_err(|e| format!("Invalid native biometrics auth JSON: {}", e))
        })
        .await
        .map_err(|e| format!("Biometric auth worker failed: {}", e))?
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (clean_reason, allow_passcode);
        Ok(serde_json::json!({
            "ok": false,
            "supported": false,
            "available": false,
            "auth_method": "unavailable",
            "fallback_allowed": true
        }))
    }
}

/// Ensures or unlocks the 32-byte biometric-protected local encryption key in iOS Keychain
/// (`SecAccessControl .userPresence`), verifies HKDF subkey derivation via `imperal_client_core`,
/// and returns non-secret metadata only (raw key bytes never cross into the WebView).
#[tauri::command(rename_all = "snake_case")]
pub async fn ios_protect_local_key_with_biometrics(
    reason: Option<String>,
) -> Result<serde_json::Value, String> {
    const LOCAL_KEY_SERVICE: &str = "io.imperal.webbee.local_vault_key";
    const LOCAL_KEY_ACCOUNT: &str = "biometric_local_master_v1";

    let clean_reason = reason
        .unwrap_or_else(|| "Unlock Webbee local encryption key".to_string())
        .trim()
        .replace('\0', " ");

    #[cfg(target_os = "ios")]
    {
        tokio::task::spawn_blocking(move || {
            use base64::Engine as _;
            let Some(b64) = ios_keychain_get_or_create_biometric_secret(
                LOCAL_KEY_SERVICE,
                LOCAL_KEY_ACCOUNT,
                32,
                &clean_reason,
            ) else {
                return Ok(serde_json::json!({
                    "ok": false,
                    "supported": true,
                    "protected": false,
                    "error": "Biometric local key unlock cancelled or unavailable"
                }));
            };
            let raw = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|_| "Invalid base64 local biometric key".to_string())?;
            if raw.len() != 32 {
                return Err(format!("Unexpected biometric local key length: {}", raw.len()));
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&raw);
            let master = imperal_client_core::MasterKey::from_bytes(arr);
            let subkey = imperal_client_core::derive_subkey(&master, b"webbee-ios-local-store-v1")?;
            let fp = imperal_client_core::sha256_hex(subkey.as_bytes());
            Ok(serde_json::json!({
                "ok": true,
                "supported": true,
                "protected": true,
                "key_fingerprint": &fp[..16]
            }))
        })
        .await
        .map_err(|e| format!("Biometric local key worker failed: {}", e))?
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (LOCAL_KEY_SERVICE, LOCAL_KEY_ACCOUNT, clean_reason);
        Ok(serde_json::json!({
            "ok": true,
            "supported": false,
            "protected": false,
            "fallback": "non_ios_host"
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_ios_push_request_degrades_cleanly() {
        assert_eq!(request_push_notifications().expect("command returns ok"), false);
    }

    #[test]
    fn non_ios_device_key_info_reports_unsupported_cleanly() {
        let val = ios_get_device_key_info().expect("command returns ok");
        assert_eq!(val.get("supported").and_then(|v| v.as_bool()), Some(false));
    }

    #[test]
    fn non_ios_runtime_status_reports_unsupported_cleanly() {
        let val = ios_get_runtime_status().expect("command returns ok");
        assert_eq!(val.get("supported").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(val.get("low_power_mode").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(val.get("network_satisfied").and_then(|v| v.as_bool()), Some(true));
        // Dispatching a synthetic runtime event without an initialized AppHandle must not panic.
        dispatch_ios_runtime_event(serde_json::json!({
            "kind": "network_path_change",
            "network_satisfied": true,
            "switched_interface": true,
            "network_interface": "cellular"
        }));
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

    #[tokio::test]
    async fn non_ios_biometrics_commands_degrade_cleanly_with_fallback_allowed() {
        let status = ios_get_biometrics_status().expect("status ok");
        assert_eq!(status.get("supported").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(status.get("available").and_then(|v| v.as_bool()), Some(false));

        let auth = ios_authenticate_biometrics(Some("Approve action".to_string()), Some(true))
            .await
            .expect("auth returns structured fallback");
        assert_eq!(auth.get("supported").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(auth.get("fallback_allowed").and_then(|v| v.as_bool()), Some(true));

        let key = ios_protect_local_key_with_biometrics(None)
            .await
            .expect("local key fallback ok");
        assert_eq!(key.get("ok").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(key.get("supported").and_then(|v| v.as_bool()), Some(false));
    }
}
