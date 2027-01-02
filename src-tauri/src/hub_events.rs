//! Account hub event stream (`GET /v1/events/stream`), instant foreground wakeup,
//! efficient iOS `BGAppRefreshTask` one-shot alert sync, and APNs push device registration
//! (`/v1/me/notifications/push/devices`) for real-time cross-device updates:
//! - `usage_charged` (`hub_usage_charged`): final turn credit breakdown
//! - `sign_in_request` / `sign_in_request_closed` (`hub_sign_in_request`): instant cross-device sign-in alerts
//! - `device_key_pending` / `device_key_pending_closed` (`hub_device_key`): pending device-key approvals
//! - `notifications` (`added` / `seen` -> `hub_notifications`): canonical one-bell sync across all surfaces
//! - `agents` (`poke` / `agents.poke` / `agent_poke` -> `hub_agents_poke`): instant live-agents sidebar refresh
//! - `collab` (`share.created|accepted|declined|updated|revoked` -> `hub_collab_share`, `presence.updated` -> `hub_presence_updated`): real-time coworking & presence updates
//! - `conversation` (`created|updated|deleted|activated|message_created|message_delivered` -> `hub_conversation_event`): Realtime Chat Sync v1 Channel A delta updates + SQLite write-through
//! - `coding_remote` (`mirror_frame` -> `hub_coding_remote_mirror`): live coding session stream on iOS
//! After every reconnect, emits `hub_events_reconnect` so the UI refreshes any missed frames.

use crate::config::{canonical_surface, validate_gateway_url, APP_VERSION};
use crate::gateway::{
    http_client, resolve_gateway_url, send_authed, send_authed_raw,
    stream_http_client as build_sse_http_client,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use url::Url;

fn running() -> &'static Mutex<Option<JoinHandle<()>>> {
    static RUNNING: OnceLock<Mutex<Option<JoinHandle<()>>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(None))
}

fn wake_notify() -> &'static Notify {
    static WAKE: OnceLock<Notify> = OnceLock::new();
    WAKE.get_or_init(Notify::new)
}

fn seen_bg_alerts() -> &'static Mutex<HashSet<String>> {
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SEEN.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PushDeviceRegistration {
    pub token: String,
    pub platform: String,
    pub environment: String,
    pub bundle_id: Option<String>,
}

/// Zero-Trust status snapshot of APNs push device registration (never exposes raw token bytes).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PushDeviceStatus {
    pub registered: bool,
    pub device_id: String,
    pub platform: String,
    pub environment: String,
    pub bundle_id: Option<String>,
    pub token_fingerprint: Option<String>,
}

/// Summary of one native offline outbox flush cycle (BGAppRefreshTask / foreground wake).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct OutboxFlushSummary {
    pub inspected: usize,
    pub sent: usize,
    pub failed: usize,
    pub skipped: usize,
}

const MAX_OUTBOX_FLUSH_BATCH: usize = 10;
const MAX_OUTBOX_ATTEMPTS: i64 = 5;

fn push_token_fingerprint(token: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let clean = token.trim();
    if clean.is_empty() {
        return None;
    }
    let digest = Sha256::digest(clean.as_bytes());
    let mut hex = String::with_capacity(16);
    for b in digest.iter().take(8) {
        hex.push_str(&format!("{:02x}", b));
    }
    Some(hex)
}

pub(crate) fn build_push_device_status(
    device_id: &str,
    cached: Option<&PushDeviceRegistration>,
) -> PushDeviceStatus {
    match cached {
        Some(reg) => PushDeviceStatus {
            registered: !reg.token.trim().is_empty(),
            device_id: device_id.to_string(),
            platform: reg.platform.clone(),
            environment: reg.environment.clone(),
            bundle_id: reg.bundle_id.clone(),
            token_fingerprint: push_token_fingerprint(&reg.token),
        },
        None => PushDeviceStatus {
            registered: false,
            device_id: device_id.to_string(),
            platform: "ios".to_string(),
            environment: "production".to_string(),
            bundle_id: None,
            token_fingerprint: None,
        },
    }
}

pub(crate) fn is_flushable_outbox_row(row: &crate::local_store::LocalOutboxRow) -> bool {
    let cmid = row.client_msg_id.trim();
    let cid = row.conversation_id.trim();
    if cmid.is_empty() || cid.is_empty() || row.text.trim().is_empty() {
        return false;
    }
    if cid.starts_with("draft_") || cid.starts_with("local_") {
        return false;
    }
    if matches!(row.status.trim(), "sent" | "sending") {
        return false;
    }
    if row.attempts >= MAX_OUTBOX_ATTEMPTS {
        return false;
    }
    true
}

fn cached_push_registration() -> &'static Mutex<Option<PushDeviceRegistration>> {
    static REG: OnceLock<Mutex<Option<PushDeviceRegistration>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(None))
}

fn mark_alert_seen(key: &str) -> bool {
    let Ok(mut set) = seen_bg_alerts().lock() else {
        return false;
    };
    if set.len() > 256 {
        set.clear();
    }
    set.insert(key.to_string())
}

/// Immediately wakes any sleeping SSE reconnect loop and notifies the webview to refresh.
pub fn notify_foreground_resume() {
    wake_notify().notify_waiters();
    if let Some(app) = crate::mobile_bridge::app_handle() {
        let _ = app.emit("hub_events_foreground", ());
    }
}

/// The frame the window cares about: action `usage_charged` with a `msg_id`.
pub(crate) fn usage_charged_of(frame: &Value) -> Option<&Value> {
    if frame.get("action").and_then(Value::as_str) != Some("usage_charged") {
        return None;
    }
    let data = frame.get("data")?;
    data.get("msg_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    Some(data)
}

/// A sign-in on a new device addressed to this account (gateway contract v1.1):
/// action `sign_in_request` or `sign_in_request_closed`, both with a `request_id`.
pub(crate) fn sign_in_request_of(frame: &Value) -> Option<(&str, &Value)> {
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "sign_in_request" && action != "sign_in_request_closed" {
        return None;
    }
    let data = frame.get("data")?;
    data.get("request_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    Some((action, data))
}

/// Another device's key waiting for approval, or closed (`device_key_pending` / `device_key_pending_closed`).
pub(crate) fn device_key_pending_of(frame: &Value) -> Option<(&str, &Value)> {
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "device_key_pending" && action != "device_key_pending_closed" {
        return None;
    }
    let data = frame.get("data")?;
    data.get("pending_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    Some((action, data))
}

/// Canonical one-bell sync: scope `notifications`, action `added` or `seen`.
pub(crate) fn notifications_of(frame: &Value) -> Option<(&str, &Value)> {
    if frame.get("scope").and_then(Value::as_str) != Some("notifications") {
        return None;
    }
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "added" && action != "seen" {
        return None;
    }
    Some((action, frame.get("data").unwrap_or(&Value::Null)))
}

/// Live-agents SSE event (`agents.*`, `agent_*`, or scope `agents` with any state/poke/wake/update action).
pub(crate) fn agents_poke_of(frame: &Value) -> Option<(&str, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    if action == "agents.poke"
        || action == "agent_poke"
        || action.starts_with("agents.")
        || action.starts_with("agent_")
        || (scope == "agents" && !action.trim().is_empty())
    {
        return Some((action, frame.get("data").unwrap_or(&Value::Null)));
    }
    None
}

/// Real-time 2-step confirmation status event (`scope == "hub"` with `action == "confirmation.confirmed"` /
/// `"confirmation.cancelled"` / `"confirmation.*"` or `scope == "confirmations"`).
pub(crate) fn confirmation_event_of(frame: &Value) -> Option<(&str, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    let data = frame.get("data").unwrap_or(&Value::Null);
    if scope == "hub" && action.starts_with("confirmation.") {
        return Some((action, data));
    }
    if scope == "confirmations"
        && matches!(
            action,
            "confirmed" | "cancelled" | "created" | "updated" | "expired"
        )
    {
        return Some((action, data));
    }
    None
}

/// Real-time Coworking & Sharing v2 event (`scope == "collab"` or canonical `share.*` action):
/// `share.created`, `share.accepted`, `share.declined`, `share.updated`, `share.revoked`.
pub(crate) fn collab_share_of(frame: &Value) -> Option<(&str, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    let is_share_action = matches!(
        action,
        "share.created"
            | "share.accepted"
            | "share.declined"
            | "share.updated"
            | "share.revoked"
    );
    if is_share_action
        || (scope == "collab"
            && matches!(
                action,
                "created" | "accepted" | "declined" | "updated" | "revoked"
            ))
    {
        return Some((action, frame.get("data").unwrap_or(&Value::Null)));
    }
    None
}

/// Real-time presence update (`scope == "collab"` / `"presence"` with `action == "presence.updated"` or `scope == "presence"` with `action == "updated"`).
pub(crate) fn presence_updated_of(frame: &Value) -> Option<(&str, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    if action == "presence.updated"
        || (scope == "presence" && matches!(action, "updated" | "presence"))
        || (scope == "collab" && action == "presence")
    {
        return Some((action, frame.get("data").unwrap_or(&Value::Null)));
    }
    None
}

/// Canonical Realtime Chat Sync v1 Channel A event (`scope == "conversation"`):
/// `created`, `updated`, `deleted`, `activated`, `message_created`, `message_delivered`.
/// Also supports backward-compatible `scope == "hub", action == "message_delivered"` carrying `conversation_id`.
pub(crate) fn conversation_event_of(frame: &Value) -> Option<(&str, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    let data = frame.get("data").unwrap_or(&Value::Null);
    if scope == "conversation"
        && matches!(
            action,
            "created"
                | "updated"
                | "deleted"
                | "activated"
                | "message_created"
                | "message_delivered"
        )
    {
        return Some((action, data));
    }
    if scope == "hub"
        && action == "message_delivered"
        && data
            .get("conversation_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some()
    {
        return Some(("message_delivered", data));
    }
    None
}

/// Applies a Channel A `conversation.*` event directly into the local SQLite store (write-through)
/// so the DB stays warm even before WebView handles the emitted event.
pub(crate) fn apply_conversation_event_to_local_store(action: &str, data: &Value) {
    let cid = data
        .get("conversation_id")
        .or_else(|| data.get("id"))
        .or_else(|| data.get("conversation").and_then(|c| c.get("id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if cid.is_empty() {
        return;
    }
    let oid = data
        .get("owner_id")
        .or_else(|| data.get("access").and_then(|a| a.get("owner_id")))
        .or_else(|| data.get("patch").and_then(|p| p.get("access")).and_then(|a| a.get("owner_id")))
        .or_else(|| data.get("conversation").and_then(|c| c.get("owner_id")))
        .or_else(|| {
            data.get("conversation")
                .and_then(|c| c.get("access"))
                .and_then(|a| a.get("owner_id"))
        })
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let updated_at = data
        .get("updated_at")
        .or_else(|| data.get("ts"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    let _ = crate::local_store::with_active_user_db(|conn| match action {
        "created" => {
            let src = data.get("conversation").unwrap_or(data);
            let row = crate::local_store::LocalConversationRow {
                id: cid.to_string(),
                owner_id: oid.to_string(),
                project_id: src
                    .get("project_id")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                title: src
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("New chat")
                    .to_string(),
                title_generated: src
                    .get("title_generated")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                kind: src
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("chat")
                    .to_string(),
                primary_surface: src
                    .get("primary_surface")
                    .or_else(|| src.get("surface"))
                    .or_else(|| data.get("surface"))
                    .and_then(Value::as_str)
                    .unwrap_or("ios")
                    .to_string(),
                pinned: src.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                archived: src.get("archived").and_then(Value::as_bool).unwrap_or(false),
                message_count: src
                    .get("message_count")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                preview: src
                    .get("preview")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                last_seq: src.get("last_seq").and_then(Value::as_i64).unwrap_or(0),
                local_read_seq: 0,
                unread_count: 0,
                updated_at: if updated_at.is_empty() {
                    src.get("updated_at")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                } else {
                    updated_at.to_string()
                },
                created_at: src
                    .get("created_at")
                    .and_then(Value::as_str)
                    .unwrap_or(updated_at)
                    .to_string(),
                is_draft: false,
                access: src.get("access").or_else(|| data.get("access")).cloned(),
                raw: Some(src.clone()),
            };
            let _ = crate::local_store::upsert_conversations_in(conn, &[row])?;
            Ok(())
        }
        "updated" => {
            let mut merged_patch = data.get("patch").unwrap_or(data).clone();
            if let Some(patch_obj) = merged_patch.as_object_mut() {
                if !patch_obj.contains_key("access") {
                    if let Some(acc) = data
                        .get("access")
                        .or_else(|| data.get("conversation").and_then(|c| c.get("access")))
                        .filter(|v| v.is_object())
                    {
                        patch_obj.insert("access".to_string(), acc.clone());
                    }
                }
            }
            let patched = crate::local_store::patch_conversation_in(
                conn,
                cid,
                oid,
                &merged_patch,
                if updated_at.is_empty() {
                    None
                } else {
                    Some(updated_at)
                },
            )?;
            if !patched {
                if let Some(conv_obj) = data.get("conversation").filter(|v| v.is_object()) {
                    let row = crate::local_store::LocalConversationRow {
                        id: cid.to_string(),
                        owner_id: oid.to_string(),
                        project_id: conv_obj
                            .get("project_id")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty()),
                        title: conv_obj
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("New chat")
                            .to_string(),
                        title_generated: conv_obj
                            .get("title_generated")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        kind: conv_obj
                            .get("kind")
                            .and_then(Value::as_str)
                            .unwrap_or("chat")
                            .to_string(),
                        primary_surface: conv_obj
                            .get("primary_surface")
                            .or_else(|| conv_obj.get("surface"))
                            .and_then(Value::as_str)
                            .unwrap_or("ios")
                            .to_string(),
                        pinned: conv_obj.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                        archived: conv_obj.get("archived").and_then(Value::as_bool).unwrap_or(false),
                        message_count: conv_obj
                            .get("message_count")
                            .and_then(Value::as_i64)
                            .unwrap_or(0),
                        preview: conv_obj
                            .get("preview")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        last_seq: conv_obj.get("last_seq").and_then(Value::as_i64).unwrap_or(0),
                        local_read_seq: 0,
                        unread_count: 0,
                        updated_at: if updated_at.is_empty() {
                            conv_obj
                                .get("updated_at")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string()
                        } else {
                            updated_at.to_string()
                        },
                        created_at: conv_obj
                            .get("created_at")
                            .and_then(Value::as_str)
                            .unwrap_or(updated_at)
                            .to_string(),
                        is_draft: false,
                        access: conv_obj.get("access").or_else(|| data.get("access")).cloned(),
                        raw: Some(conv_obj.clone()),
                    };
                    let _ = crate::local_store::upsert_conversations_in(conn, &[row])?;
                }
            }
            Ok(())
        }
        "deleted" => {
            let owner_opt = if oid.is_empty() { None } else { Some(oid) };
            let _ = crate::local_store::delete_conversation_cascade_in(conn, cid, owner_opt)?;
            Ok(())
        }
        "message_created" => {
            let preview = data
                .get("preview")
                .or_else(|| data.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let user_seq = data.get("user_seq").or_else(|| data.get("seq")).and_then(Value::as_i64);
            if let Some(msg_id) = data
                .get("user_message_id")
                .or_else(|| data.get("message_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let text = data
                    .get("text")
                    .or_else(|| data.get("preview"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let row = crate::local_store::LocalMessageRow {
                    id: msg_id.to_string(),
                    client_msg_id: data
                        .get("client_msg_id")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()),
                    conversation_id: cid.to_string(),
                    owner_id: oid.to_string(),
                    seq: user_seq.unwrap_or(0),
                    role: data
                        .get("role")
                        .and_then(Value::as_str)
                        .unwrap_or("user")
                        .to_string(),
                    content: text.to_string(),
                    status: "done".to_string(),
                    msg_type: "message".to_string(),
                    surface: data
                        .get("surface")
                        .and_then(Value::as_str)
                        .map(String::from),
                    actor_id: data
                        .get("actor_id")
                        .and_then(Value::as_str)
                        .map(String::from),
                    attachments: None,
                    meta: None,
                    ts: data
                        .get("ts")
                        .or_else(|| data.get("updated_at"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    optimistic_state: "sent".to_string(),
                };
                let _ = crate::local_store::upsert_messages_in(conn, &[row])?;
                if let Some(cmid) = data
                    .get("client_msg_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let _ = crate::local_store::remove_outbox_in(conn, cmid);
                }
            }
            let _ = crate::local_store::apply_conversation_message_delta_in(
                conn,
                cid,
                oid,
                preview,
                updated_at,
                user_seq,
                true,
                false,
            )?;
            Ok(())
        }
        "message_delivered" => {
            let preview = data
                .get("preview")
                .and_then(Value::as_str)
                .unwrap_or("");
            let seq = data.get("seq").and_then(Value::as_i64);
            let _ = crate::local_store::apply_conversation_message_delta_in(
                conn,
                cid,
                oid,
                preview,
                updated_at,
                seq,
                true,
                true,
            )?;
            Ok(())
        }
        _ => Ok(()),
    });
}

/// Immediately purges revoked shared resources from SQLite when `share.revoked` arrives over SSE.
pub(crate) fn apply_collab_revocation_to_local_store(action: &str, data: &Value) {
    if action != "share.revoked" && action != "revoked" {
        return;
    }
    let resource_type = data
        .get("resource_type")
        .and_then(Value::as_str)
        .unwrap_or("conversation");
    let resource_id = data
        .get("resource_id")
        .or_else(|| data.get("conversation_id"))
        .or_else(|| data.get("project_id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let owner_id = data
        .get("owner_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let share_id = data
        .get("share_id")
        .or_else(|| data.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let _ = crate::local_store::with_active_user_db(|conn| {
        let _ = crate::local_store::purge_revoked_resource_in(
            conn,
            resource_type,
            resource_id,
            owner_id,
            share_id,
        )?;
        Ok(())
    });
}

/// Live coding-remote mirror frame (`scope == "coding_remote"` and `action == "mirror_frame"`).
pub(crate) fn coding_remote_mirror_of(frame: &Value) -> Option<(Option<&str>, &Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action = frame.get("action").and_then(Value::as_str)?;
    if (scope == "coding_remote" && action == "mirror_frame")
        || action == "coding_remote.mirror_frame"
    {
        let data = frame.get("data")?;
        let sid = frame
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                data.get("session_id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            });
        return Some((sid, data));
    }
    None
}

/// Builds the canonical `POST /v1/me/notifications/push/devices` JSON payload
/// matching `imperal-sdk` (`steering.py::push_device_register_request`).
pub(crate) fn build_push_register_body(
    device_id: &str,
    reg: &PushDeviceRegistration,
) -> Result<Value, String> {
    let did = device_id.trim();
    let tok = reg.token.trim();
    if did.is_empty() {
        return Err("device_id is required".to_string());
    }
    if tok.is_empty() {
        return Err("token is required".to_string());
    }
    let plat = reg.platform.trim().to_ascii_lowercase();
    let plat = match plat.as_str() {
        "ios" | "watch" | "macos" | "android" => plat,
        "watchos" => "watch".to_string(),
        _ => "ios".to_string(),
    };
    let env = reg.environment.trim().to_ascii_lowercase();
    let env = if env == "sandbox" {
        "sandbox"
    } else {
        "production"
    };
    let mut obj = serde_json::json!({
        "device_id": did,
        "platform": plat,
        "token": tok,
        "environment": env,
        "surface": if plat == "watch" { "watch" } else { canonical_surface() },
        "app_version": APP_VERSION,
    });
    if let Some(bid) = reg
        .bundle_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        obj["bundle_id"] = Value::String(bid.to_string());
    }
    Ok(obj)
}

/// Builds the canonical `DELETE /v1/me/notifications/push/devices/{device_id}` URL.
pub(crate) fn build_push_delete_url(gateway_base: &str, device_id: &str) -> Result<String, String> {
    let did = device_id.trim();
    if did.is_empty() {
        return Err("device_id is required".to_string());
    }
    let mut parsed =
        Url::parse(gateway_base.trim().trim_end_matches('/')).map_err(|e| e.to_string())?;
    {
        let mut segs = parsed
            .path_segments_mut()
            .map_err(|_| "Gateway URL cannot be a base".to_string())?;
        segs.extend(["v1", "me", "notifications", "push", "devices", did]);
    }
    Ok(parsed.to_string())
}

/// Registers (or updates) this device's APNs push token with `POST /v1/me/notifications/push/devices`.
/// Safe to call before sign-in: the registration is cached in memory and automatically synced
/// once authenticated.
pub async fn register_push_device(
    reg: PushDeviceRegistration,
    gateway_url: Option<&str>,
) -> Result<Value, String> {
    if let Ok(mut slot) = cached_push_registration().lock() {
        *slot = Some(reg.clone());
    }
    if crate::keychain::load_stored_credentials_sync().is_none() {
        return Ok(serde_json::json!({ "ok": false, "deferred": true }));
    }
    let gw = resolve_gateway_url(gateway_url).await;
    let url = format!("{}/v1/me/notifications/push/devices", gw);
    validate_gateway_url(&url)?;
    let device_id = crate::device_key::get_or_create_device_id();
    let body = build_push_register_body(&device_id, &reg)?;
    let client = http_client()?;
    let resp = send_authed_raw(&gw, || {
        Ok(client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(format!("push device register HTTP {}: {}", status, text));
    }
    Ok(serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({ "ok": true })))
}

/// Flushes any cached APNs device token once the user is authenticated.
pub async fn sync_cached_push_device(gateway_url: Option<&str>) {
    let pending = cached_push_registration()
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    if let Some(reg) = pending {
        let _ = register_push_device(reg, gateway_url).await;
    }
}

/// Unregisters this device's APNs push token via `DELETE /v1/me/notifications/push/devices/{device_id}`
/// (called on sign-out before wiping local credentials).
pub async fn unregister_push_device(gateway_url: Option<&str>) -> Result<bool, String> {
    if let Ok(mut slot) = cached_push_registration().lock() {
        *slot = None;
    }
    if crate::keychain::load_stored_credentials_sync().is_none() {
        return Ok(false);
    }
    let gw = resolve_gateway_url(gateway_url).await;
    let device_id = crate::device_key::get_or_create_device_id();
    let url = build_push_delete_url(&gw, &device_id)?;
    validate_gateway_url(&url)?;
    let client = http_client()?;
    let resp = send_authed_raw(&gw, || {
        Ok(client.delete(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(resp.status().is_success() || resp.status().as_u16() == 404)
}

/// Drains queued offline SQLite `outbox` messages via `POST /v1/chat/send` natively in Rust.
/// Runs during iOS `BGAppRefreshTask`, foreground resume, and explicit `hub_flush_offline_outbox`
/// calls so queued messages deliver reliably even when WKWebView is suspended.
pub async fn flush_offline_outbox_once(gateway_url: Option<&str>) -> OutboxFlushSummary {
    let mut summary = OutboxFlushSummary::default();
    if crate::keychain::load_stored_credentials_sync().is_none() {
        return summary;
    }
    let rows = match crate::local_store::with_active_user_db(|conn| {
        crate::local_store::list_outbox_in(conn)
    }) {
        Ok(list) => list,
        Err(_) => return summary,
    };
    if rows.is_empty() {
        return summary;
    }
    let gw = resolve_gateway_url(gateway_url).await;
    let url = format!("{}/v1/chat/send", gw);
    if validate_gateway_url(&url).is_err() {
        return summary;
    }
    let Ok(client) = http_client() else {
        return summary;
    };

    for row in rows.into_iter().take(MAX_OUTBOX_FLUSH_BATCH) {
        summary.inspected += 1;
        if !is_flushable_outbox_row(&row) {
            summary.skipped += 1;
            continue;
        }
        let cmid = row.client_msg_id.trim().to_string();
        let cid = row.conversation_id.trim().to_string();
        let owner_opt = {
            let trimmed = row.owner_id.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        };

        let _ = crate::local_store::with_active_user_db(|conn| {
            let _ = crate::local_store::update_outbox_status_in(conn, &cmid, "sending", None, true)?;
            Ok(())
        });

        let mut body = crate::rooms::build_desktop_chat_send_payload(
            &row.text,
            Some(&cid),
            row.ext_id.as_deref(),
            row.attachments.clone(),
        );
        crate::rooms::attach_chat_send_owner_id(&mut body, owner_opt);
        crate::rooms::attach_chat_send_client_msg_id(&mut body, Some(&cmid));
        if let Some(vm) = row
            .voice_mode
            .as_deref()
            .map(str::trim)
            .filter(|m| matches!(*m, "live" | "off"))
        {
            if let Some(obj) = body.as_object_mut() {
                obj.insert("voice_mode".to_string(), Value::String(vm.to_string()));
            }
        }

        let resp_res = send_authed_raw(&gw, || {
            Ok(client
                .post(&url)
                .header("Accept", "application/json")
                .json(&body))
        })
        .await;

        match resp_res {
            Ok(resp) if resp.status().is_success() => {
                let payload: Value = resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
                let returned_cid = payload
                    .get("conversation_id")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| cid.clone());
                let returned_mid = payload
                    .get("user_message_id")
                    .or_else(|| payload.get("message_id"))
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| cmid.clone());
                let user_seq = payload.get("user_seq").and_then(Value::as_i64).unwrap_or(0);
                let ts = payload
                    .get("ts")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(crate::local_store::now_iso_rfc3339);

                let msg_row = crate::local_store::LocalMessageRow {
                    id: returned_mid,
                    client_msg_id: Some(cmid.clone()),
                    conversation_id: returned_cid,
                    owner_id: row.owner_id.trim().to_string(),
                    seq: user_seq,
                    role: "user".to_string(),
                    content: row.text.clone(),
                    status: "done".to_string(),
                    msg_type: "message".to_string(),
                    surface: Some(canonical_surface().to_string()),
                    actor_id: None,
                    attachments: row.attachments.clone(),
                    meta: None,
                    ts,
                    optimistic_state: "sent".to_string(),
                };
                let _ = crate::local_store::with_active_user_db(|conn| {
                    let _ = crate::local_store::upsert_messages_in(conn, &[msg_row])?;
                    let _ = crate::local_store::remove_outbox_in(conn, &cmid)?;
                    Ok(())
                });
                summary.sent += 1;
            }
            Ok(resp) => {
                let status = resp.status().as_u16();
                let err_msg = format!("HTTP {}", status);
                let _ = crate::local_store::with_active_user_db(|conn| {
                    let _ = crate::local_store::update_outbox_status_in(
                        conn,
                        &cmid,
                        "failed",
                        Some(&err_msg),
                        false,
                    )?;
                    Ok(())
                });
                summary.failed += 1;
            }
            Err(err) => {
                let err_msg = err.to_string();
                let _ = crate::local_store::with_active_user_db(|conn| {
                    let _ = crate::local_store::update_outbox_status_in(
                        conn,
                        &cmid,
                        "failed",
                        Some(&err_msg),
                        false,
                    )?;
                    Ok(())
                });
                summary.failed += 1;
            }
        }
    }

    if summary.sent > 0 {
        if let Some(app) = crate::mobile_bridge::app_handle() {
            let _ = app.emit("hub_outbox_flushed", &summary);
        }
    }
    summary
}

/// Performs a single low-power authenticated check of open sign-in requests and pending
/// confirmations, plus flushes any queued offline outbox messages (used by iOS
/// `BGAppRefreshTask` and instant foreground wake).
/// Fires native local iOS notifications for any unseen alerts and returns `true` when sync succeeded.
pub async fn sync_background_alerts_once() -> bool {
    if crate::keychain::load_stored_credentials_sync().is_none() {
        return false;
    }
    let outbox_summary = flush_offline_outbox_once(None).await;
    let gw = resolve_gateway_url(None).await;
    let Ok(client) = http_client() else {
        return outbox_summary.sent > 0;
    };

    let mut any_ok = outbox_summary.sent > 0;
    let mut fired_any = false;

    // 1. Open sign-in requests addressed to this account
    let req_url = format!("{}/v1/auth/cli/device/requests", gw);
    if validate_gateway_url(&req_url).is_ok() {
        if let Ok(resp) = send_authed_raw(&gw, || {
            Ok(client.get(&req_url).header("Accept", "application/json"))
        })
        .await
        {
            if resp.status().is_success() {
                any_ok = true;
                if let Ok(body) = resp.json::<Value>().await {
                    let list = body
                        .get("requests")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    for item in list {
                        let Some(rid) = item
                            .get("request_id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        if !mark_alert_seen(&format!("signin:{rid}")) {
                            continue;
                        }
                        let dev = item
                            .get("device_name")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("New device");
                        let ip = item
                            .get("ip")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let msg = match ip {
                            Some(addr) => format!("{dev} · {addr}"),
                            None => dev.to_string(),
                        };
                        let _ = crate::mobile_bridge::send_os_notification(
                            "Sign-in request".to_string(),
                            msg,
                            Some("sign_in_request".to_string()),
                            None,
                            None,
                            Some(rid.to_string()),
                            None,
                        );
                        fired_any = true;
                    }
                }
            }
        }
    }

    // 2. Pending 2-step confirmations (including shared confirmations with approve right)
    let conf_url = format!("{}/v1/confirmations/active?include_shared=true", gw);
    if validate_gateway_url(&conf_url).is_ok() {
        if let Ok(resp) = send_authed_raw(&gw, || {
            Ok(client.get(&conf_url).header("Accept", "application/json"))
        })
        .await
        {
            if resp.status().is_success() {
                any_ok = true;
                if let Ok(body) = resp.json::<Value>().await {
                    let list = body
                        .get("confirmations")
                        .and_then(Value::as_array)
                        .or_else(|| body.as_array())
                        .cloned()
                        .unwrap_or_default();
                    for item in list {
                        let status = item
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("pending")
                            .to_ascii_lowercase();
                        if !matches!(status.as_str(), "pending" | "waiting" | "open") {
                            continue;
                        }
                        let Some(cid) = item
                            .get("confirmation_id")
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        if !mark_alert_seen(&format!("conf:{cid}")) {
                            continue;
                        }
                        let summary = item
                            .get("summary")
                            .or_else(|| item.get("action"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("Approval required");
                        let _ = crate::mobile_bridge::send_os_notification(
                            "Security Center".to_string(),
                            summary.to_string(),
                            Some("confirmation".to_string()),
                            None,
                            None,
                            None,
                            Some(cid.to_string()),
                        );
                        fired_any = true;
                    }
                }
            }
        }
    }

    if fired_any {
        let _ = crate::mobile_bridge::play_notification_sound();
    }
    if any_ok {
        if let Some(app) = crate::mobile_bridge::app_handle() {
            let _ = app.emit("hub_events_reconnect", ());
        }
    }
    any_ok
}

/// True for terminal Zero-Trust stream revocation events (`access_revoked`, `session_revoked`, `stream_revoked`).
pub(crate) fn stream_revoked_reason(
    sse_event: Option<&str>,
    frame: Option<&Value>,
) -> Option<String> {
    if let Some(ev) = sse_event.map(str::trim) {
        if matches!(ev, "access_revoked" | "session_revoked" | "stream_revoked") {
            return Some(ev.to_string());
        }
    }
    if let Some(f) = frame {
        for key in ["event", "action", "type"] {
            if let Some(v) = f.get(key).and_then(Value::as_str).map(str::trim) {
                if matches!(v, "access_revoked" | "session_revoked" | "stream_revoked") {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum StreamOutcome {
    Closed,
    Revoked(String),
}

async fn read_once(app: &AppHandle, ever_connected: &mut bool) -> Result<StreamOutcome, String> {
    let client = build_sse_http_client()?;
    let saved_last_event_id: Option<String> = crate::local_store::with_active_user_db(|conn| {
        Ok(crate::local_store::get_sync_cursor_in(conn, "hub_events")?
            .and_then(|c| c.last_event_id))
    })
    .ok()
    .flatten();

    let mut resp = send_authed(|gw| {
        let mut req = client
            .get(format!("{}/v1/events/stream", gw))
            .header("Accept", "text/event-stream")
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-cache");
        if let Some(ref eid) = saved_last_event_id {
            if !eid.trim().is_empty() {
                req = req.header("Last-Event-ID", eid.trim());
            }
        }
        Ok(req)
    })
    .await?;
    if !resp.status().is_success() {
        let _ = app.emit("hub_events_status", serde_json::json!({ "connected": false }));
        return Err(format!("events stream HTTP {}", resp.status().as_u16()));
    }
    let _ = app.emit("hub_events_status", serde_json::json!({ "connected": true }));
    if *ever_connected {
        let _ = app.emit("hub_events_reconnect", ());
    }
    *ever_connected = true;
    let mut buffer = String::new();
    let mut data_lines: Vec<String> = Vec::new();
    let mut cur_event_id: Option<String> = None;
    let mut cur_event_name: Option<String> = None;
    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        let _ = app.emit("hub_events_status", serde_json::json!({ "connected": false }));
        e.to_string()
    })? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim_end_matches('\r').to_string();
            buffer.drain(..=pos);
            if line.is_empty() {
                if let Some(eid) = cur_event_id.take() {
                    if !eid.is_empty() {
                        let _ = crate::local_store::with_active_user_db(|conn| {
                            crate::local_store::set_sync_cursor_in(conn, "hub_events", 0, Some(&eid))
                        });
                    }
                }
                let ev_name = cur_event_name.take();
                let frame_opt = if !data_lines.is_empty() {
                    let raw = data_lines.join("\n");
                    data_lines.clear();
                    serde_json::from_str::<Value>(&raw).ok()
                } else {
                    None
                };
                if let Some(reason) = stream_revoked_reason(ev_name.as_deref(), frame_opt.as_ref()) {
                    let _ = app.emit(
                        "hub_stream_revoked",
                        serde_json::json!({
                            "reason": reason,
                            "data": frame_opt.unwrap_or(Value::Null),
                        }),
                    );
                    let _ = app.emit(
                        "hub_events_status",
                        serde_json::json!({
                            "connected": false,
                            "revoked": true,
                            "reason": reason,
                        }),
                    );
                    return Ok(StreamOutcome::Revoked(reason));
                }
                if let Some(frame) = frame_opt {
                    if let Some((action, data)) = conversation_event_of(&frame) {
                        apply_conversation_event_to_local_store(action, data);
                        let _ = app.emit(
                            "hub_conversation_event",
                            serde_json::json!({
                                "action": action,
                                "id": frame.get("id").and_then(Value::as_str),
                                "data": data,
                            }),
                        );
                    } else if let Some(data) = usage_charged_of(&frame) {
                        let _ = app.emit("hub_usage_charged", data.clone());
                    } else if let Some((action, data)) = sign_in_request_of(&frame) {
                        if let Some(rid) = data.get("request_id").and_then(Value::as_str) {
                            mark_alert_seen(&format!("signin:{rid}"));
                        }
                        let _ = app.emit(
                            "hub_sign_in_request",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((action, data)) = device_key_pending_of(&frame) {
                        let _ = app.emit(
                            "hub_device_key",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((action, data)) = confirmation_event_of(&frame) {
                        let _ = app.emit(
                            "hub_confirmation_event",
                            serde_json::json!({
                                "action": action,
                                "id": frame.get("id").and_then(Value::as_str),
                                "data": data,
                            }),
                        );
                    } else if let Some((action, data)) = notifications_of(&frame) {
                        let _ = app.emit(
                            "hub_notifications",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((action, data)) = agents_poke_of(&frame) {
                        let _ = app.emit(
                            "hub_agents_poke",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((action, data)) = collab_share_of(&frame) {
                        apply_collab_revocation_to_local_store(action, data);
                        let _ = app.emit(
                            "hub_collab_share",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((action, data)) = presence_updated_of(&frame) {
                        let _ = app.emit(
                            "hub_presence_updated",
                            serde_json::json!({ "action": action, "data": data }),
                        );
                    } else if let Some((session_id, data)) = coding_remote_mirror_of(&frame) {
                        let _ = app.emit(
                            "hub_coding_remote_mirror",
                            serde_json::json!({ "session_id": session_id, "data": data }),
                        );
                    }
                }
                continue;
            }
            if let Some(rest) = line.strip_prefix("id:") {
                let clean = rest.trim();
                if !clean.is_empty() {
                    cur_event_id = Some(clean.to_string());
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                let clean = rest.trim();
                if !clean.is_empty() {
                    cur_event_name = Some(clean.to_string());
                }
            } else if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            }
        }
    }
    let _ = app.emit("hub_events_status", serde_json::json!({ "connected": false }));
    Ok(StreamOutcome::Closed)
}

/// Start (or restart) reading the account's live event stream. Idempotent: replaces any active reader.
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_events_start(
    app: AppHandle,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let _ = crate::mobile_bridge::request_push_notifications();
    let gw_sync = gateway_url.clone();
    tokio::spawn(async move {
        sync_cached_push_device(gw_sync.as_deref()).await;
    });
    let handle = tokio::spawn(async move {
        let mut backoff = 2u64;
        let mut ever_connected = false;
        loop {
            let res = read_once(&app, &mut ever_connected).await;
            match res {
                Ok(StreamOutcome::Revoked(_)) => {
                    // Zero-Trust Stream Security: terminal revocation closes stream immediately with no reconnect loop
                    break;
                }
                Ok(StreamOutcome::Closed) => backoff = 2,
                Err(_) => backoff = (backoff * 2).min(30),
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(backoff)) => {}
                _ = wake_notify().notified() => {
                    backoff = 2;
                }
            }
        }
    });
    if let Ok(mut slot) = running().lock() {
        if let Some(old) = slot.replace(handle) {
            old.abort();
        }
    }
    Ok(true)
}

/// Stop reading the account's event stream (sign-out or unmount).
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_events_stop() -> Result<bool, String> {
    if let Ok(mut slot) = running().lock() {
        if let Some(old) = slot.take() {
            old.abort();
        }
    }
    Ok(true)
}

/// Immediately wakes the SSE stream and checks for missed alerts (called on foreground resume).
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_events_wake() -> Result<bool, String> {
    notify_foreground_resume();
    Ok(sync_background_alerts_once().await)
}

/// Registers an APNs push device token with `POST /v1/me/notifications/push/devices`.
#[tauri::command(rename_all = "snake_case")]
pub async fn register_push_device_token(
    token: String,
    platform: Option<String>,
    environment: Option<String>,
    bundle_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let reg = PushDeviceRegistration {
        token,
        platform: platform.unwrap_or_else(|| "ios".to_string()),
        environment: environment.unwrap_or_else(|| "production".to_string()),
        bundle_id,
    };
    register_push_device(reg, gateway_url.as_deref()).await
}

/// Unregisters this device's APNs push token via `DELETE /v1/me/notifications/push/devices/{device_id}`.
#[tauri::command(rename_all = "snake_case")]
pub async fn unregister_push_device_token(gateway_url: Option<String>) -> Result<bool, String> {
    unregister_push_device(gateway_url.as_deref()).await
}

/// Returns Zero-Trust APNs push registration status (SHA-256 fingerprint only, never raw token).
#[tauri::command(rename_all = "snake_case")]
pub fn get_push_device_status() -> PushDeviceStatus {
    let device_id = crate::device_key::get_or_create_device_id();
    let cached = cached_push_registration()
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    build_push_device_status(&device_id, cached.as_ref())
}

/// Explicitly flushes queued offline SQLite outbox messages natively via Auth Gateway.
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_flush_offline_outbox(
    gateway_url: Option<String>,
) -> Result<OutboxFlushSummary, String> {
    Ok(flush_offline_outbox_once(gateway_url.as_deref()).await)
}

/// Called from Swift `WebbeeIOSBridge` when the iOS app returns to foreground.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_on_app_foreground() {
    notify_foreground_resume();
    tauri::async_runtime::spawn(async {
        let _ = sync_background_alerts_once().await;
    });
}

/// Called from Swift `WebbeeIOSBridge` during iOS `BGAppRefreshTask`.
/// Runs a bounded one-shot poll of open sign-in requests and confirmations and posts native alerts.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_run_background_refresh() -> bool {
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return false;
    };
    rt.block_on(async {
        tokio::time::timeout(Duration::from_secs(20), sync_background_alerts_once())
            .await
            .unwrap_or(false)
    })
}

/// Called from Swift `WebbeeIOSBridge` when iOS delivers an APNs device token.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn webbee_rust_register_apns_token(
    token_hex: *const std::ffi::c_char,
    platform: *const std::ffi::c_char,
    environment: *const std::ffi::c_char,
    bundle_id: *const std::ffi::c_char,
) {
    use std::ffi::CStr;
    if token_hex.is_null() {
        return;
    }
    let tok = unsafe { CStr::from_ptr(token_hex).to_string_lossy().trim().to_string() };
    if tok.is_empty() {
        return;
    }
    let plat = if platform.is_null() {
        "ios".to_string()
    } else {
        unsafe { CStr::from_ptr(platform).to_string_lossy().trim().to_string() }
    };
    let env = if environment.is_null() {
        "production".to_string()
    } else {
        unsafe { CStr::from_ptr(environment).to_string_lossy().trim().to_string() }
    };
    let bid = if bundle_id.is_null() {
        None
    } else {
        let s = unsafe { CStr::from_ptr(bundle_id).to_string_lossy().trim().to_string() };
        if s.is_empty() { None } else { Some(s) }
    };
    let reg = PushDeviceRegistration {
        token: tok,
        platform: plat,
        environment: env,
        bundle_id: bid,
    };
    if let Ok(mut slot) = cached_push_registration().lock() {
        *slot = Some(reg.clone());
    }
    tauri::async_runtime::spawn(async move {
        let _ = register_push_device(reg, None).await;
    });
}

#[cfg(test)]
mod tests {
    use super::{
        agents_poke_of, build_push_delete_url, build_push_register_body, coding_remote_mirror_of,
        collab_share_of, confirmation_event_of, conversation_event_of, device_key_pending_of,
        notifications_of, presence_updated_of, sign_in_request_of, stream_revoked_reason,
        usage_charged_of, PushDeviceRegistration,
    };
    use serde_json::json;

    #[test]
    fn the_one_bell_passes_added_and_seen_of_its_own_scope() {
        let added = json!({"scope": "notifications", "action": "added", "data": {"item": {"id": "n1"}, "unseen": 3}});
        assert_eq!(notifications_of(&added).map(|(a, _)| a), Some("added"));
        let seen = json!({"scope": "notifications", "action": "seen", "data": {"all": true, "unseen": 0}});
        assert_eq!(notifications_of(&seen).map(|(a, _)| a), Some("seen"));
        assert!(notifications_of(&json!({"scope": "hub", "action": "added", "data": {}})).is_none());
        assert!(notifications_of(&json!({"scope": "notifications", "action": "deleted"})).is_none());
    }

    #[test]
    fn a_waiting_device_key_passes_with_its_pending_id() {
        let ask = json!({"scope": "auth", "action": "device_key_pending", "data": {"pending_id": "pk_1"}});
        assert_eq!(device_key_pending_of(&ask).map(|(a, _)| a), Some("device_key_pending"));
        let closed = json!({"action": "device_key_pending_closed", "data": {"pending_id": "pk_1", "status": "denied"}});
        assert_eq!(device_key_pending_of(&closed).map(|(a, _)| a), Some("device_key_pending_closed"));
        assert!(device_key_pending_of(&json!({"action": "device_key_pending", "data": {}})).is_none());
    }

    #[test]
    fn passes_sign_in_requests_and_their_close_with_a_request_id() {
        let ask = json!({"scope": "auth", "action": "sign_in_request", "data": {"request_id": "r1", "ip": "1.2.3.4"}});
        assert_eq!(sign_in_request_of(&ask).map(|(a, _)| a), Some("sign_in_request"));
        let closed = json!({"action": "sign_in_request_closed", "data": {"request_id": "r1", "status": "approved"}});
        assert_eq!(sign_in_request_of(&closed).map(|(a, _)| a), Some("sign_in_request_closed"));
        assert!(sign_in_request_of(&json!({"action": "sign_in_request", "data": {}})).is_none());
        assert!(sign_in_request_of(&json!({"action": "usage_charged", "data": {"request_id": "r1"}})).is_none());
    }

    #[test]
    fn passes_only_usage_charged_with_a_msg_id() {
        let ok = json!({"scope": "hub", "action": "usage_charged", "data": {"msg_id": "m1", "credits": 219}});
        assert_eq!(
            usage_charged_of(&ok).and_then(|d| d.get("credits")).and_then(|v| v.as_i64()),
            Some(219)
        );
        assert!(usage_charged_of(&json!({"type": "connected", "tenant_id": "t"})).is_none());
        assert!(usage_charged_of(&json!({"action": "usage_charged", "data": {"credits": 1}})).is_none());
        assert!(usage_charged_of(&json!({"action": "bell", "data": {"msg_id": "m1"}})).is_none());
    }

    #[test]
    fn passes_agents_poke_events() {
        let direct = json!({"action": "agents.poke", "data": {"session_id": "s1"}});
        assert_eq!(agents_poke_of(&direct).map(|(a, _)| a), Some("agents.poke"));
        let agent_poke = json!({"action": "agent_poke", "data": {"session_id": "s3"}});
        assert_eq!(agents_poke_of(&agent_poke).map(|(a, _)| a), Some("agent_poke"));
        for act in [
            "poke",
            "label_updated",
            "state_changed",
            "live_activity",
            "tool_activity",
            "turn_started",
            "turn_completed",
        ] {
            let scoped = json!({
                "scope": "agents",
                "action": act,
                "data": { "session_id": "s2", "owner_id": "imp_u_owner", "acting_as": "member" }
            });
            assert_eq!(agents_poke_of(&scoped).map(|(a, _)| a), Some(act));
        }
        assert!(agents_poke_of(&json!({"scope": "hub", "action": "poke"})).is_none());
    }

    #[test]
    fn passes_variant_b_hub_confirmation_events() {
        for act in ["confirmation.confirmed", "confirmation.cancelled"] {
            let frame = json!({
                "scope": "hub",
                "action": act,
                "id": "cnf_1",
                "data": { "confirmation_id": "cnf_1", "owner_id": "imp_u_owner", "decided_by": "imp_u_member" }
            });
            assert_eq!(confirmation_event_of(&frame).map(|(a, _)| a), Some(act));
        }
        assert!(confirmation_event_of(&json!({"scope": "hub", "action": "bell", "data": {}})).is_none());
    }

    #[test]
    fn passes_collab_share_and_presence_events() {
        for act in [
            "share.created",
            "share.accepted",
            "share.declined",
            "share.updated",
            "share.revoked",
        ] {
            let frame = json!({
                "scope": "collab",
                "action": act,
                "data": { "share_id": "shr_1", "resource_type": "project", "resource_id": "proj_1" }
            });
            assert_eq!(collab_share_of(&frame).map(|(a, _)| a), Some(act));
        }
        assert!(collab_share_of(&json!({"scope": "hub", "action": "bell", "data": {}})).is_none());

        let pres = json!({
            "scope": "collab",
            "action": "presence.updated",
            "data": { "user_id": "imp_u_1", "online": true, "surfaces": ["ios", "desktop"] }
        });
        assert_eq!(presence_updated_of(&pres).map(|(a, _)| a), Some("presence.updated"));
        let pres_short = json!({
            "scope": "presence",
            "action": "updated",
            "data": { "user_id": "imp_u_1", "online": false }
        });
        assert_eq!(presence_updated_of(&pres_short).map(|(a, _)| a), Some("updated"));
        assert!(presence_updated_of(&json!({"scope": "hub", "action": "updated", "data": {}})).is_none());
    }

    #[test]
    fn passes_coding_remote_mirror_frames() {
        let canonical = json!({
            "type": "state_changed",
            "scope": "coding_remote",
            "action": "mirror_frame",
            "id": "sess_abc",
            "data": {
                "session_id": "sess_abc",
                "kind": "guide",
                "text": "Проверяю тесты",
                "activity": false,
                "guide": true
            }
        });
        let (sid, data) = coding_remote_mirror_of(&canonical).expect("mirror_frame matched");
        assert_eq!(sid, Some("sess_abc"));
        assert_eq!(data.get("kind").and_then(|v| v.as_str()), Some("guide"));
        assert!(coding_remote_mirror_of(&json!({"scope": "coding_remote", "action": "other", "data": {}})).is_none());
        assert!(coding_remote_mirror_of(&json!({"scope": "hub", "action": "mirror_frame", "data": {}})).is_none());
    }

    #[test]
    fn passes_all_six_canonical_conversation_events_and_legacy_hub_delivery() {
        for act in [
            "created",
            "updated",
            "deleted",
            "activated",
            "message_created",
            "message_delivered",
        ] {
            let frame = json!({
                "scope": "conversation",
                "action": act,
                "id": "conv_1",
                "data": { "conversation_id": "conv_1", "owner_id": "imp_u_1" }
            });
            assert_eq!(conversation_event_of(&frame).map(|(a, _)| a), Some(act));
        }

        let legacy_hub = json!({
            "scope": "hub",
            "action": "message_delivered",
            "data": { "conversation_id": "conv_1", "msg_id": "m_1", "preview": "hi" }
        });
        assert_eq!(
            conversation_event_of(&legacy_hub).map(|(a, _)| a),
            Some("message_delivered")
        );

        assert!(conversation_event_of(&json!({
            "scope": "conversation",
            "action": "unknown_action",
            "data": { "conversation_id": "conv_1" }
        }))
        .is_none());
        assert!(conversation_event_of(&json!({
            "scope": "hub",
            "action": "message_delivered",
            "data": { "msg_id": "m_1" }
        }))
        .is_none());
    }

    #[test]
    fn builds_canonical_push_device_payload_and_delete_url() {
        let reg = PushDeviceRegistration {
            token: "deadbeef1234".to_string(),
            platform: "watchos".to_string(),
            environment: "sandbox".to_string(),
            bundle_id: Some("io.imperal.webbee".to_string()),
        };
        let body = build_push_register_body("dev-123", &reg).expect("valid body");
        assert_eq!(body["device_id"], "dev-123");
        assert_eq!(body["platform"], "watch");
        assert_eq!(body["surface"], "watch");
        assert_eq!(body["environment"], "sandbox");
        assert_eq!(body["token"], "deadbeef1234");
        assert_eq!(body["bundle_id"], "io.imperal.webbee");

        let del = build_push_delete_url("https://auth.imperal.io/", "dev/123")
            .expect("valid delete url");
        assert_eq!(
            del,
            "https://auth.imperal.io/v1/me/notifications/push/devices/dev%2F123"
        );
    }

    #[test]
    fn detects_terminal_zero_trust_stream_revocation_events() {
        for ev in ["access_revoked", "session_revoked", "stream_revoked"] {
            assert_eq!(stream_revoked_reason(Some(ev), None).as_deref(), Some(ev));
            let by_event = json!({ "event": ev });
            assert_eq!(
                stream_revoked_reason(None, Some(&by_event)).as_deref(),
                Some(ev)
            );
            let by_action = json!({ "scope": "auth", "action": ev });
            assert_eq!(
                stream_revoked_reason(None, Some(&by_action)).as_deref(),
                Some(ev)
            );
            let by_type = json!({ "type": ev });
            assert_eq!(
                stream_revoked_reason(None, Some(&by_type)).as_deref(),
                Some(ev)
            );
        }
        assert!(stream_revoked_reason(Some("message"), Some(&json!({ "action": "updated" }))).is_none());
        assert!(stream_revoked_reason(None, None).is_none());
    }

    #[test]
    fn push_device_status_masks_raw_token_with_fingerprint() {
        let empty = super::build_push_device_status("ios_dev_1", None);
        assert!(!empty.registered);
        assert_eq!(empty.device_id, "ios_dev_1");
        assert!(empty.token_fingerprint.is_none());

        let reg = PushDeviceRegistration {
            token: "aabbccddeeff00112233445566778899".to_string(),
            platform: "ios".to_string(),
            environment: "production".to_string(),
            bundle_id: Some("io.imperal.webbee.mobile".to_string()),
        };
        let status = super::build_push_device_status("ios_dev_1", Some(&reg));
        assert!(status.registered);
        assert_eq!(status.bundle_id.as_deref(), Some("io.imperal.webbee.mobile"));
        let fp = status.token_fingerprint.expect("sha256 fingerprint");
        assert_eq!(fp.len(), 16);
        assert_ne!(fp, reg.token);
    }

    #[test]
    fn filters_outbox_rows_for_background_flush_safely() {
        let base = crate::local_store::LocalOutboxRow {
            client_msg_id: "cmid_1".to_string(),
            conversation_id: "conv_123".to_string(),
            owner_id: String::new(),
            text: "Queued offline hello".to_string(),
            ext_id: None,
            attachments: None,
            voice_mode: None,
            status: "pending".to_string(),
            attempts: 0,
            last_error: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        assert!(super::is_flushable_outbox_row(&base));

        let mut draft = base.clone();
        draft.conversation_id = "draft_abc".to_string();
        assert!(!super::is_flushable_outbox_row(&draft));

        let mut sending = base.clone();
        sending.status = "sending".to_string();
        assert!(!super::is_flushable_outbox_row(&sending));

        let mut exhausted = base.clone();
        exhausted.attempts = 5;
        assert!(!super::is_flushable_outbox_row(&exhausted));
    }
}
