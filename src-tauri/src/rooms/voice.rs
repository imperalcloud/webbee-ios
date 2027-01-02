// Webbee Mobile — Voice TTS/STT, reply preferences, and live ticket commands.

use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::gateway::{
    b64_decode, b64_encode, http_client, resolve_gateway_url, send_authed_opt, send_authed_raw,
    voice_http_client,
};

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_list_voices(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/voice/voices", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load voices: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading voices", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_get_reply_pref(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/voice/reply-pref", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load voice reply preference: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading voice preference", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

pub(crate) fn build_voice_reply_pref_body(reply_mode: &str) -> Value {
    // Live gateway `_ReplyPrefReq` accepts strictly `{ mode }` where mode is
    // `on | off | always | when_spoken` (never `voice` or `reply_mode`).
    let normalized = reply_mode.trim().to_ascii_lowercase();
    let gateway_mode = match normalized.as_str() {
        "off" => "off",
        "on" => "on",
        "always" => "always",
        "when_spoken" => "when_spoken",
        _ => "on",
    };
    json!({ "mode": gateway_mode })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_set_reply_pref(
    reply_mode: String,
    _voice: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let body = build_voice_reply_pref_body(&reply_mode);
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/voice/reply-pref", gw);
        Ok(client.put(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update voice preference: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} updating voice preference", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_transcribe_audio(
    audio_base64: String,
    mime_type: Option<String>,
    filename: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let bytes = b64_decode(&audio_base64)?;
    if bytes.len() < 1024 {
        return Err("Recorded audio is too short to transcribe".to_string());
    }
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("Audio exceeds 25 MiB gateway limit".to_string());
    }
    // Strip codec params (e.g. "audio/mp4;codecs=mp4a.40.2" -> "audio/mp4") so gateway's strict Content-Type allowlist accepts it
    let raw_ct = mime_type.unwrap_or_else(|| "audio/wav".to_string());
    let base_ct = raw_ct.split(';').next().unwrap_or("audio/wav").trim().to_ascii_lowercase();
    let (ct, default_fname) = match base_ct.as_str() {
        "audio/wav" | "audio/x-wav" | "audio/wave" => ("audio/wav", "recording.wav"),
        "audio/mp4" | "audio/x-m4a" => ("audio/mp4", "recording.m4a"),
        "audio/m4a" | "audio/aac" => ("audio/m4a", "recording.m4a"),
        "audio/mpeg" | "audio/mp3" => ("audio/mpeg", "recording.mp3"),
        "audio/ogg" => ("audio/ogg", "recording.ogg"),
        "audio/webm" => ("audio/webm", "recording.webm"),
        _ => ("audio/wav", "recording.wav"),
    };
    let fname = filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains('"') && !s.contains('\r') && !s.contains('\n'))
        .unwrap_or(default_fname)
        .to_string();
    let boundary = format!("----WebbeeBoundary{}", uuid::Uuid::new_v4().simple());
    let mut body: Vec<u8> = Vec::with_capacity(bytes.len() + 256);
    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"audio\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            fname, ct
        )
        .as_bytes(),
    );
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());

    let content_type_header = format!("multipart/form-data; boundary={}", boundary);
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = voice_http_client()?;
        let url = format!("{}/v1/voice/stt", gw);
        Ok(client
            .post(&url)
            .header("Content-Type", &content_type_header)
            .header("Accept", "application/json")
            .body(body.clone()))
    })
    .await
    .map_err(|e| format!("Voice transcription request failed: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} on /v1/voice/stt: {}", status, err_txt));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

pub(super) static SPEAK_LIVE_FALLBACK_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
pub(super) const SPEAK_LIVE_404_TTL: Duration = Duration::from_secs(60);
pub(super) const SPEAK_LIVE_5XX_TTL: Duration = Duration::from_secs(20);

pub(super) fn is_speak_live_temporarily_disabled() -> bool {
    let lock = SPEAK_LIVE_FALLBACK_UNTIL.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        if let Some(until) = *guard {
            if Instant::now() < until {
                return true;
            }
            *guard = None;
        }
    }
    false
}

pub(super) fn mark_speak_live_temporarily_disabled(ttl: Duration) {
    let lock = SPEAK_LIVE_FALLBACK_UNTIL.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(Instant::now() + ttl);
    }
}

pub fn resolve_voice_speak_urls(gw: &str, mode: Option<&str>) -> (String, Option<String>) {
    let base = gw.trim_end_matches('/');
    if mode.map(str::trim) == Some("live") {
        (
            format!("{}/v1/voice/speak/live", base),
            Some(format!("{}/v1/voice/speak", base)),
        )
    } else {
        (format!("{}/v1/voice/speak", base), None)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_speak(
    text: Option<String>,
    message_id: Option<String>,
    voice: Option<String>,
    mode: Option<String>,
    stream: Option<bool>,
    turn_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let client = voice_http_client()?;
    let normalized_mode = mode
        .as_deref()
        .map(str::trim)
        .filter(|m| matches!(*m, "live" | "standard"));
    let (raw_primary_url, raw_fallback_url) = resolve_voice_speak_urls(&gw, normalized_mode);
    let using_preemptive_fallback =
        raw_fallback_url.is_some() && is_speak_live_temporarily_disabled();
    let (primary_url, fallback_url) = if using_preemptive_fallback {
        (raw_fallback_url.unwrap(), None)
    } else {
        (raw_primary_url, raw_fallback_url)
    };
    let mut standard_body = serde_json::Map::new();
    if let Some(mid) = message_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        standard_body.insert("message_id".to_string(), Value::String(mid.to_string()));
    }
    if let Some(t) = text.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let clamped: String = if normalized_mode == Some("live") {
            t.chars().take(1000).collect()
        } else {
            t.to_string()
        };
        standard_body.insert("text".to_string(), Value::String(clamped));
    }
    if !standard_body.contains_key("text") && !standard_body.contains_key("message_id") {
        return Err("Nothing to speak: text or message_id is required".to_string());
    }
    if let Some(v) = voice.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let safe_voice: String = v.chars().take(40).collect();
        standard_body.insert("voice".to_string(), Value::String(safe_voice));
    }
    let standard_payload_val = Value::Object(standard_body.clone());

    let mut live_body = standard_body;
    if let Some(m) = normalized_mode {
        live_body.insert("mode".to_string(), Value::String(m.to_string()));
    }
    if let Some(st) = stream {
        live_body.insert("stream".to_string(), Value::Bool(st));
    }
    if let Some(tid) = turn_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let safe_tid: String = tid.chars().take(128).collect();
        live_body.insert("turn_id".to_string(), Value::String(safe_tid));
    }
    let primary_payload_val = if using_preemptive_fallback {
        standard_payload_val.clone()
    } else {
        Value::Object(live_body)
    };

    let mut active_url = primary_url;
    let mut resp = send_authed_raw(&gw, || Ok(client.post(&active_url).json(&primary_payload_val)))
        .await
        .map_err(|e| format!("Voice speak request failed: {}", e))?;

    // Resilient fallback to standard /v1/voice/speak (WITHOUT mode=live/turn_id, so gateway does
    // not re-enter _speak_live) on 404/405 or transient 5xx (e.g. live Redis ACL error).
    let primary_status = resp.status().as_u16();
    if matches!(primary_status, 404 | 405 | 500..=599) {
        if let Some(fb_url) = fallback_url {
            let ttl = if matches!(primary_status, 404 | 405) {
                SPEAK_LIVE_404_TTL
            } else {
                SPEAK_LIVE_5XX_TTL
            };
            mark_speak_live_temporarily_disabled(ttl);
            active_url = fb_url;
            resp = send_authed_raw(&gw, || {
                Ok(client.post(&active_url).json(&standard_payload_val))
            })
            .await
            .map_err(|e| format!("Voice speak fallback request failed: {}", e))?;
        }
    }
    if !resp.status().is_success() {
        let status = resp.status();
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} on {}: {}", status, active_url, err_txt));
    }
    let ct = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let audio_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(json!({
        "audio_base64": b64_encode(&audio_bytes),
        "content_type": ct,
        "bytes": audio_bytes.len()
    }))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_live_ticket(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let client = voice_http_client()?;
    let url = format!("{}/v1/voice/live/ticket", gw.trim_end_matches('/'));
    let resp = send_authed_raw(&gw, || Ok(client.post(&url).header("Accept", "application/json")))
        .await
        .map_err(|e| format!("Voice live ticket request failed: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Gateway HTTP {} on {}: {}",
            status, url, body
        ));
    }

    let mut payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid voice live ticket JSON: {}", e))?;
    if let Some(obj) = payload.as_object_mut() {
        obj.entry("gateway_url".to_string())
            .or_insert_with(|| Value::String(gw.clone()));
    }
    Ok(payload)
}
