// Webbee Mobile — Chat send, live turn polling, and stop-turn commands.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::gateway::{http_client, send_authed_opt};

use super::models::{runtime_chat_surface, validate_safe_id};
use super::sse::is_valid_sse_after;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSendResponse {
    pub ok: bool,
    pub status: u16,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_message_id: Option<String>,
    pub assistant_message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_seq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant_seq: Option<i64>,
    pub workflow_id: Option<String>,
    pub surface: Option<String>,
    pub ts: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acting_as: Option<String>,
    pub error: Option<String>,
}

pub(super) fn is_valid_conversation_id(cid: &str) -> bool {
    let len = cid.len();
    (1..=128).contains(&len)
        && cid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn is_valid_ext_id(eid: &str) -> bool {
    let len = eid.len();
    (1..=128).contains(&len)
        && eid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

/// Validates canonical `client_msg_id` (`^[A-Za-z0-9_.:-]{1,128}$`).
pub fn is_valid_client_msg_id(cmid: &str) -> bool {
    let len = cmid.len();
    (1..=128).contains(&len)
        && cmid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

pub fn build_desktop_chat_send_payload(
    text: &str,
    conversation_id: Option<&str>,
    ext_id: Option<&str>,
    attachments: Option<Value>,
) -> Value {
    let mut body = json!({
        "text": text,
        "surface": runtime_chat_surface(),
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(cid) = conversation_id
            .map(str::trim)
            .filter(|s| is_valid_conversation_id(s))
        {
            obj.insert("conversation_id".to_string(), Value::String(cid.to_string()));
        }
        if let Some(eid) = ext_id.map(str::trim).filter(|s| is_valid_ext_id(s)) {
            obj.insert("ext_id".to_string(), Value::String(eid.to_string()));
        }
        if let Some(att) = attachments {
            if let Some(arr) = att.as_array() {
                let valid_items: Vec<Value> = arr
                    .iter()
                    .filter(|v| v.is_object())
                    .take(20)
                    .cloned()
                    .collect();
                if !valid_items.is_empty() {
                    obj.insert("attachments".to_string(), Value::Array(valid_items));
                }
            }
        }
    }
    body
}

pub(crate) fn attach_chat_send_owner_id(body: &mut Value, owner_id: Option<&str>) {
    if let Some(oid) = owner_id
        .map(str::trim)
        .filter(|s| is_valid_conversation_id(s))
    {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("owner_id".to_string(), Value::String(oid.to_string()));
        }
    }
}

pub(crate) fn attach_chat_send_client_msg_id(body: &mut Value, client_msg_id: Option<&str>) {
    if let Some(cmid) = client_msg_id
        .map(str::trim)
        .filter(|s| is_valid_client_msg_id(s))
    {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("client_msg_id".to_string(), Value::String(cmid.to_string()));
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_send_message(
    text: String,
    conversation_id: Option<String>,
    ext_id: Option<String>,
    attachments: Option<Value>,
    voice_mode: Option<String>,
    owner_id: Option<String>,
    gateway_url: Option<String>,
    client_msg_id: Option<String>,
) -> Result<ChatSendResponse, String> {
    if let Some(arr) = attachments.as_ref().and_then(|v| v.as_array()) {
        if arr.len() > 20 {
            return Err("At most 20 attachments are allowed per message".to_string());
        }
    }
    if let Some(ref cmid) = client_msg_id {
        let trimmed = cmid.trim();
        if !trimmed.is_empty() && !is_valid_client_msg_id(trimmed) {
            return Err("Invalid client_msg_id: expected ^[A-Za-z0-9_.:-]{1,128}$".to_string());
        }
    }
    let mut active_body = build_desktop_chat_send_payload(
        &text,
        conversation_id.as_deref(),
        ext_id.as_deref(),
        attachments,
    );
    attach_chat_send_owner_id(&mut active_body, owner_id.as_deref());
    attach_chat_send_client_msg_id(&mut active_body, client_msg_id.as_deref());
    if let Some(vm) = voice_mode
        .as_deref()
        .map(str::trim)
        .filter(|m| matches!(*m, "live" | "off"))
    {
        if let Some(obj) = active_body.as_object_mut() {
            obj.insert("voice_mode".to_string(), Value::String(vm.to_string()));
        }
    }

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/send", gw);
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&active_body))
    })
    .await
    .map_err(|e| format!("Failed to send chat message: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if (200..300).contains(&status) {
        let returned_cmid = payload
            .get("client_msg_id")
            .and_then(|v| v.as_str())
            .map(String::from)
            .or(client_msg_id);
        let returned_cid = payload
            .get("conversation_id")
            .and_then(|v| v.as_str())
            .map(String::from)
            .or(conversation_id);
        let returned_msg_id = payload
            .get("message_id")
            .and_then(|v| v.as_str())
            .map(String::from);
        let user_seq = payload.get("user_seq").and_then(|v| v.as_i64());

        // Reconcile optimistic SQLite message + outbox entry on accepted send
        if let (Some(ref cid), Some(ref mid)) = (&returned_cid, &returned_msg_id) {
            let oid = owner_id.as_deref().map(str::trim).unwrap_or("");
            let row = crate::local_store::LocalMessageRow {
                id: mid.clone(),
                client_msg_id: returned_cmid.clone(),
                conversation_id: cid.clone(),
                owner_id: oid.to_string(),
                seq: user_seq.unwrap_or(0),
                role: "user".to_string(),
                content: text.clone(),
                status: "done".to_string(),
                msg_type: "message".to_string(),
                surface: Some(runtime_chat_surface().to_string()),
                actor_id: None,
                attachments: None,
                meta: None,
                ts: payload
                    .get("ts")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(crate::local_store::now_iso_rfc3339),
                optimistic_state: "sent".to_string(),
            };
            let _ = crate::local_store::with_active_user_db(|conn| {
                let _ = crate::local_store::upsert_messages_in(conn, &[row])?;
                if let Some(ref cmid) = returned_cmid {
                    let _ = crate::local_store::remove_outbox_in(conn, cmid);
                }
                Ok(())
            });
        }

        return Ok(ChatSendResponse {
            ok: payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            status,
            conversation_id: returned_cid,
            message_id: returned_msg_id.clone(),
            user_message_id: payload
                .get("user_message_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or(returned_msg_id),
            assistant_message_id: payload
                .get("assistant_message_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            client_msg_id: returned_cmid,
            user_seq,
            assistant_seq: payload.get("assistant_seq").and_then(|v| v.as_i64()),
            workflow_id: payload
                .get("workflow_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            surface: payload
                .get("surface")
                .and_then(|v| v.as_str())
                .map(String::from),
            ts: payload.get("ts").cloned(),
            owner_id: payload
                .get("owner_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or(owner_id),
            acting_as: payload
                .get("acting_as")
                .and_then(|v| v.as_str())
                .map(String::from),
            error: None,
        });
    }

    let err_msg = payload
        .get("detail")
        .and_then(|v| v.as_str())
        .or_else(|| payload.get("error").and_then(|v| v.as_str()))
        .or_else(|| payload.get("message").and_then(|v| v.as_str()))
        .map(String::from)
        .unwrap_or_else(|| format!("Gateway HTTP {}", status));

    Ok(ChatSendResponse {
        ok: false,
        status,
        conversation_id: None,
        message_id: None,
        user_message_id: None,
        assistant_message_id: None,
        client_msg_id,
        user_seq: None,
        assistant_seq: None,
        workflow_id: None,
        surface: None,
        ts: None,
        owner_id: None,
        acting_as: None,
        error: Some(err_msg),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_poll_turn_live(
    assistant_message_id: String,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&assistant_message_id, "assistant_message_id")?;
    let cursor = after
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0-0")
        .to_string();
    if !is_valid_sse_after(&cursor) {
        return Err("Invalid live after cursor: expected <digits>-<digits>".to_string());
    }
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!(
            "{}/v1/chat/turn/{}/live?after={}",
            gw, assistant_message_id, cursor
        );
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to poll live turn: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} polling live turn: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_stop_turn(
    assistant_message_id: Option<String>,
    workflow_id: Option<String>,
    conversation_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    if let Some(mid) = assistant_message_id.filter(|s| !s.trim().is_empty()) {
        body.insert("assistant_message_id".to_string(), Value::String(mid));
    }
    if let Some(wid) = workflow_id.filter(|s| !s.trim().is_empty()) {
        body.insert("workflow_id".to_string(), Value::String(wid));
    }
    if let Some(cid) = conversation_id.filter(|s| !s.trim().is_empty()) {
        body.insert("conversation_id".to_string(), Value::String(cid));
    }
    let body_val = Value::Object(body);

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/stop", gw);
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body_val))
    })
    .await
    .map_err(|e| format!("Failed to stop chat turn: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} stopping chat turn", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_get_messages(
    limit: Option<u32>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let lim = limit.unwrap_or(50).clamp(1, 250);
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/messages?limit={}", gw, lim);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/chat/messages: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading /v1/chat/messages", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}
