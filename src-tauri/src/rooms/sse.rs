// Webbee Mobile — Turn SSE stream & Realtime Chat Sync Channel B.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::task::JoinHandle;

use crate::gateway::{resolve_gateway_url, send_authed_raw, stream_http_client};

use super::models::validate_safe_id;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSseFrame {
    pub id: String,
    pub event: String,
    pub data: Value,
    pub elapsed_ms: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSseReport {
    pub status: u16,
    pub closed_by_eof: bool,
    pub reopened_count: u32,
    pub last_id: String,
    pub first_status_ms: Option<u64>,
    pub first_token_ms: Option<u64>,
    pub frames: Vec<ChatSseFrame>,
}

pub(super) fn active_chat_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static STREAMS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn is_valid_sse_after(after: &str) -> bool {
    let mut parts = after.split('-');
    let Some(a) = parts.next() else {
        return false;
    };
    let Some(b) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    (1..=20).contains(&a.len())
        && (1..=10).contains(&b.len())
        && a.bytes().all(|c| c.is_ascii_digit())
        && b.bytes().all(|c| c.is_ascii_digit())
}

pub async fn consume_chat_turn_sse<F>(
    gw: &str,
    assistant_message_id: &str,
    initial_after: Option<&str>,
    mut on_frame: F,
) -> Result<ChatSseReport, String>
where
    F: FnMut(&ChatSseFrame),
{
    validate_safe_id(assistant_message_id, "assistant_message_id")?;
    let mut after = initial_after
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0-0")
        .to_string();
    if !is_valid_sse_after(&after) {
        return Err("Invalid SSE after cursor: expected <digits>-<digits>".to_string());
    }

    let client = stream_http_client()?;

    let started = Instant::now();
    let mut first_status_ms: Option<u64> = None;
    let mut first_token_ms: Option<u64> = None;
    let mut frames: Vec<ChatSseFrame> = Vec::new();
    let mut reopened_count: u32 = 0;
    let mut first_status: u16 = 0;
    let mut closed_by_eof = false;

    loop {
        let url = format!(
            "{}/v1/chat/turn/{}/stream?after={}",
            gw, assistant_message_id, after
        );
        let mut resp = send_authed_raw(gw, || {
            Ok(client
                .get(&url)
                .header("Accept", "text/event-stream")
                .header("Accept-Encoding", "identity")
                .header("Cache-Control", "no-cache"))
        })
        .await
        .map_err(|e| format!("Failed to open /v1/chat/turn/{}/stream: {}", assistant_message_id, e))?;

        let status = resp.status().as_u16();
        if first_status == 0 {
            first_status = status;
        }
        if !resp.status().is_success() {
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "Gateway HTTP {} on /v1/chat/turn/{}/stream: {}",
                status, assistant_message_id, err_body
            ));
        }

        let mut buffer = String::new();
        let mut cur_id: Option<String> = None;
        let mut cur_event: Option<String> = None;
        let mut data_lines: Vec<String> = Vec::new();
        let mut reopen_requested: Option<String> = None;
        let mut failed_reopen = false;
        let mut saw_done = false;
        let mut stream_read_error: Option<String> = None;

        let mut dispatch_event = |cur_id: &mut Option<String>,
                                  cur_event: &mut Option<String>,
                                  data_lines: &mut Vec<String>,
                                  saw_done: &mut bool| {
            if data_lines.is_empty() && cur_event.is_none() {
                cur_id.take();
                return;
            }
            let eid = cur_id.take().unwrap_or_else(|| after.clone());
            if is_valid_sse_after(&eid) {
                after = eid.clone();
            }
            let ev_type = cur_event.take().unwrap_or_else(|| "message".to_string());
            if ev_type == "done" {
                *saw_done = true;
            }
            let raw_data = data_lines.join("\n");
            data_lines.clear();
            let data_val: Value = if raw_data.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str(&raw_data).unwrap_or_else(|_| json!({ "raw": raw_data }))
            };
            let elapsed_ms = started.elapsed().as_millis() as u64;
            if ev_type == "status" && first_status_ms.is_none() {
                first_status_ms = Some(elapsed_ms);
            }
            if ev_type == "token" && first_token_ms.is_none() {
                first_token_ms = Some(elapsed_ms);
            }
            let frame = ChatSseFrame {
                id: eid,
                event: ev_type,
                data: data_val,
                elapsed_ms,
            };
            on_frame(&frame);
            frames.push(frame);
        };

        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    let chunk_str = String::from_utf8_lossy(&chunk);
                    buffer.push_str(&chunk_str);

                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim_end_matches('\r').to_string();
                        buffer.drain(..=pos);

                        if line.is_empty() {
                            dispatch_event(
                                &mut cur_id,
                                &mut cur_event,
                                &mut data_lines,
                                &mut saw_done,
                            );
                            continue;
                        }
                        if let Some(comment) = line.strip_prefix(':') {
                            let trimmed = comment.trim();
                            if let Some(rest) = trimmed.strip_prefix("reopen after=") {
                                let candidate = rest.trim();
                                if is_valid_sse_after(candidate) {
                                    reopen_requested = Some(candidate.to_string());
                                }
                            } else if trimmed.starts_with("failed, reopen") {
                                failed_reopen = true;
                            }
                            continue;
                        }
                        if let Some(rest) = line.strip_prefix("id:") {
                            cur_id = Some(rest.trim().to_string());
                        } else if let Some(rest) = line.strip_prefix("event:") {
                            cur_event = Some(rest.trim().to_string());
                        } else if let Some(rest) = line.strip_prefix("data:") {
                            data_lines.push(rest.trim_start().to_string());
                        }
                    }
                }
                Ok(None) => {
                    break;
                }
                Err(e) => {
                    stream_read_error = Some(format!(
                        "SSE read error on /v1/chat/turn/{}/stream: {}",
                        assistant_message_id, e
                    ));
                    break;
                }
            }
        }

        if !data_lines.is_empty() || cur_event.is_some() {
            dispatch_event(&mut cur_id, &mut cur_event, &mut data_lines, &mut saw_done);
        }

        if saw_done {
            closed_by_eof = true;
            break;
        }
        if let Some(next_after) = reopen_requested {
            if reopened_count < 8 {
                reopened_count += 1;
                after = next_after;
                continue;
            }
        }
        if let Some(err_msg) = stream_read_error {
            if reopened_count < 8 {
                reopened_count += 1;
                tokio::time::sleep(Duration::from_millis(400)).await;
                continue;
            }
            return Err(err_msg);
        }
        if failed_reopen && reopened_count < 3 {
            reopened_count += 1;
            tokio::time::sleep(Duration::from_millis(400)).await;
            continue;
        }
        break;
    }

    Ok(ChatSseReport {
        status: first_status,
        closed_by_eof,
        reopened_count,
        last_id: after,
        first_status_ms,
        first_token_ms,
        frames,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_start_turn_stream(
    app: AppHandle,
    assistant_message_id: String,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    validate_safe_id(&assistant_message_id, "assistant_message_id")?;
    if let Some(ref a) = after {
        let trimmed = a.trim();
        if !trimmed.is_empty() && !is_valid_sse_after(trimmed) {
            return Err("Invalid SSE after cursor".to_string());
        }
    }
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;

    if let Ok(mut map) = active_chat_streams().lock() {
        for (_id, handle) in map.drain() {
            handle.abort();
        }
    }

    let msg_id = assistant_message_id.clone();
    let app_clone = app.clone();
    let handle = tokio::spawn(async move {
        let res = consume_chat_turn_sse(&gw, &msg_id, after.as_deref(), |frame| {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": frame.id,
                    "event": frame.event,
                    "data": frame.data,
                    "elapsed_ms": frame.elapsed_ms,
                }),
            );
        })
        .await;

        if let Err(err) = res {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": "",
                    "event": "error",
                    "data": { "error": err },
                    "elapsed_ms": 0,
                }),
            );
        } else {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": "",
                    "event": "stream_closed",
                    "data": {},
                    "elapsed_ms": 0,
                }),
            );
        }

        if let Ok(mut map) = active_chat_streams().lock() {
            map.remove(&msg_id);
        }
    });

    if let Ok(mut map) = active_chat_streams().lock() {
        map.insert(assistant_message_id, handle);
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_stop_turn_stream(assistant_message_id: Option<String>) -> Result<bool, String> {
    if let Ok(mut map) = active_chat_streams().lock() {
        if let Some(id) = assistant_message_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(h) = map.remove(id) {
                h.abort();
            }
        } else {
            for (_id, h) in map.drain() {
                h.abort();
            }
        }
    }
    Ok(true)
}

// -----------------------------------------------------------------------------
// Realtime Chat Sync v1 — Channel B: Active Thread Live SSE
// `GET /v1/conversations/{id}/events` (1 connection for the open chat)
// -----------------------------------------------------------------------------

pub(super) fn active_conversation_event_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static CONV_STREAMS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    CONV_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn build_conversation_events_url(
    gw: &str,
    conversation_id: &str,
    owner_id: Option<&str>,
    after: Option<&str>,
) -> String {
    let mut url = format!("{}/v1/conversations/{}/events", gw, conversation_id);
    let mut sep = '?';
    if let Some(oid) = owner_id.map(str::trim).filter(|s| !s.is_empty()) {
        url.push(sep);
        url.push_str("owner_id=");
        url.push_str(oid);
        sep = '&';
    }
    if let Some(a) = after.map(str::trim).filter(|s| !s.is_empty()) {
        url.push(sep);
        url.push_str("after=");
        url.push_str(a);
    }
    url
}

pub(super) fn resolve_channel_b_event_name(cur_event: Option<&str>, data: &Value) -> String {
    if let Some(ev) = cur_event.map(str::trim).filter(|s| !s.is_empty()) {
        if !ev.eq_ignore_ascii_case("message") {
            return ev.to_string();
        }
    }
    for key in ["type", "event", "kind"] {
        if let Some(v) = data
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return v.to_string();
        }
    }
    "message".to_string()
}

pub(super) fn persist_channel_b_frame(
    conversation_id: &str,
    owner_id: &str,
    event_id: &str,
    ev_type: &str,
    data: &Value,
) {
    let scope_key = format!("conv_evt:{}:{}", conversation_id, owner_id);
    let _ = crate::local_store::with_active_user_db(|conn| {
        if !event_id.trim().is_empty() {
            let _ = crate::local_store::set_sync_cursor_in(conn, &scope_key, 0, Some(event_id));
        }
        match ev_type {
            "user_message" | "user" => {
                if let Some(msg_id) = data
                    .get("id")
                    .or_else(|| data.get("user_message_id"))
                    .or_else(|| data.get("message_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let text = data
                        .get("text")
                        .or_else(|| data.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let cmid = data
                        .get("client_msg_id")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let seq = data
                        .get("seq")
                        .or_else(|| data.get("user_seq"))
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let row = crate::local_store::LocalMessageRow {
                        id: msg_id.to_string(),
                        client_msg_id: cmid.clone(),
                        conversation_id: conversation_id.to_string(),
                        owner_id: owner_id.to_string(),
                        seq,
                        role: "user".to_string(),
                        content: text.to_string(),
                        status: "done".to_string(),
                        msg_type: "message".to_string(),
                        surface: data
                            .get("surface")
                            .and_then(Value::as_str)
                            .map(String::from),
                        actor_id: data
                            .get("sender_id")
                            .or_else(|| data.get("actor_id"))
                            .and_then(Value::as_str)
                            .map(String::from),
                        attachments: data.get("attachments").cloned(),
                        meta: Some(data.clone()),
                        ts: data
                            .get("ts")
                            .and_then(Value::as_str)
                            .map(String::from)
                            .unwrap_or_else(crate::local_store::now_iso_rfc3339),
                        optimistic_state: "sent".to_string(),
                    };
                    let _ = crate::local_store::upsert_messages_in(conn, &[row])?;
                    if let Some(ref c) = cmid {
                        let _ = crate::local_store::remove_outbox_in(conn, c);
                    }
                }
            }
            "done" | "turn_done" => {
                if let Some(msg_id) = data
                    .get("assistant_message_id")
                    .or_else(|| data.get("message_id"))
                    .or_else(|| data.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let content = data
                        .get("content")
                        .or_else(|| data.get("text"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !content.trim().is_empty() {
                        let seq = data
                            .get("seq")
                            .or_else(|| data.get("assistant_seq"))
                            .and_then(Value::as_i64)
                            .unwrap_or(0);
                        let row = crate::local_store::LocalMessageRow {
                            id: msg_id.to_string(),
                            client_msg_id: None,
                            conversation_id: conversation_id.to_string(),
                            owner_id: owner_id.to_string(),
                            seq,
                            role: "assistant".to_string(),
                            content: content.to_string(),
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
                            attachments: data.get("attachments").cloned(),
                            meta: Some(data.clone()),
                            ts: data
                                .get("ts")
                                .and_then(Value::as_str)
                                .map(String::from)
                                .unwrap_or_else(crate::local_store::now_iso_rfc3339),
                            optimistic_state: "sent".to_string(),
                        };
                        let _ = crate::local_store::upsert_messages_in(conn, &[row])?;
                    }
                }
            }
            "access_revoked" => {
                let owner_opt = if owner_id.is_empty() {
                    None
                } else {
                    Some(owner_id)
                };
                let _ = crate::local_store::purge_revoked_resource_in(
                    conn,
                    "conversation",
                    conversation_id,
                    owner_opt,
                    None,
                );
            }
            _ => {}
        }
        Ok(())
    });
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_start_conversation_events(
    app: AppHandle,
    conversation_id: String,
    owner_id: Option<String>,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    let clean_owner = owner_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(ref oid) = clean_owner {
        validate_safe_id(oid, "owner_id")?;
    }
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;

    // Maintain strictly 1 active Channel B SSE connection for the open conversation
    if let Ok(mut map) = active_conversation_event_streams().lock() {
        for (_id, handle) in map.drain() {
            handle.abort();
        }
    }

    let cid = conversation_id.clone();
    let oid_str = clean_owner.clone().unwrap_or_default();
    let scope_key = format!("conv_evt:{}:{}", cid, oid_str);
    let initial_cursor = after
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            crate::local_store::with_active_user_db(|conn| {
                Ok(crate::local_store::get_sync_cursor_in(conn, &scope_key)?
                    .and_then(|c| c.last_event_id))
            })
            .ok()
            .flatten()
        });

    let app_clone = app.clone();
    let cid_task = cid.clone();
    let handle = tokio::spawn(async move {
        let mut cursor = initial_cursor;
        let mut backoff = 1u64;
        let client = match stream_http_client() {
            Ok(c) => c,
            Err(e) => {
                let _ = app_clone.emit(
                    "conversation_events_frame",
                    json!({
                        "conversation_id": cid_task,
                        "owner_id": clean_owner,
                        "id": "",
                        "event": "error",
                        "data": { "error": e },
                    }),
                );
                return;
            }
        };

        loop {
            let url = build_conversation_events_url(
                &gw,
                &cid_task,
                clean_owner.as_deref(),
                cursor.as_deref(),
            );
            let req_res = send_authed_raw(&gw, || {
                let mut req = client
                    .get(&url)
                    .header("Accept", "text/event-stream")
                    .header("Accept-Encoding", "identity")
                    .header("Cache-Control", "no-cache");
                if let Some(ref eid) = cursor {
                    if !eid.trim().is_empty() {
                        req = req.header("Last-Event-ID", eid.trim());
                    }
                }
                Ok(req)
            })
            .await;

            let mut resp = match req_res {
                Ok(r) => r,
                Err(e) => {
                    let _ = app_clone.emit(
                        "conversation_events_status",
                        json!({
                            "conversation_id": cid_task,
                            "connected": false,
                            "error": e.to_string(),
                        }),
                    );
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    backoff = (backoff * 2).min(20);
                    continue;
                }
            };

            let status = resp.status().as_u16();
            if status == 403 || status == 404 {
                // Do not synthetically purge SQLite on HTTP 403/404 handshake errors
                // (e.g. transient shared-project authorization mismatch); genuine revocations
                // arrive as explicit SSE `event: access_revoked` or Channel A `share.revoked`.
                let _ = app_clone.emit(
                    "conversation_events_status",
                    json!({
                        "conversation_id": cid_task,
                        "connected": false,
                        "status": status,
                    }),
                );
                break;
            }
            if !resp.status().is_success() {
                let _ = app_clone.emit(
                    "conversation_events_status",
                    json!({
                        "conversation_id": cid_task,
                        "connected": false,
                        "status": status,
                    }),
                );
                tokio::time::sleep(Duration::from_secs(backoff)).await;
                backoff = (backoff * 2).min(20);
                continue;
            }

            backoff = 1;
            let _ = app_clone.emit(
                "conversation_events_status",
                json!({
                    "conversation_id": cid_task,
                    "connected": true,
                }),
            );

            let mut buffer = String::new();
            let mut cur_id: Option<String> = None;
            let mut cur_event: Option<String> = None;
            let mut data_lines: Vec<String> = Vec::new();
            let mut revoked = false;
            let mut revoked_reason: Option<String> = None;

            while let Ok(Some(chunk)) = resp.chunk().await {
                buffer.push_str(&String::from_utf8_lossy(&chunk));
                while let Some(pos) = buffer.find('\n') {
                    let line = buffer[..pos].trim_end_matches('\r').to_string();
                    buffer.drain(..=pos);
                    if line.is_empty() {
                        if data_lines.is_empty() && cur_event.is_none() {
                            cur_id.take();
                            continue;
                        }
                        let eid = cur_id.take().unwrap_or_default();
                        if !eid.is_empty() {
                            cursor = Some(eid.clone());
                        }
                        let raw_event = cur_event.take();
                        let raw_data = data_lines.join("\n");
                        data_lines.clear();
                        let data_val: Value = if raw_data.trim().is_empty() {
                            json!({})
                        } else {
                            serde_json::from_str(&raw_data)
                                .unwrap_or_else(|_| json!({ "raw": raw_data }))
                        };
                        let ev_type = resolve_channel_b_event_name(raw_event.as_deref(), &data_val);
                        persist_channel_b_frame(&cid_task, &oid_str, &eid, &ev_type, &data_val);
                        let _ = app_clone.emit(
                            "conversation_events_frame",
                            json!({
                                "conversation_id": cid_task,
                                "owner_id": clean_owner,
                                "id": eid,
                                "event": ev_type,
                                "data": data_val,
                            }),
                        );
                        if matches!(
                            ev_type.as_str(),
                            "access_revoked" | "session_revoked" | "stream_revoked"
                        ) {
                            revoked = true;
                            revoked_reason = Some(ev_type);
                            break;
                        }
                        continue;
                    }
                    if let Some(comment) = line.strip_prefix(':') {
                        if let Some(rest) = comment.trim().strip_prefix("reopen after=") {
                            let cand = rest.trim();
                            if !cand.is_empty() {
                                cursor = Some(cand.to_string());
                            }
                        }
                        continue;
                    }
                    if let Some(rest) = line.strip_prefix("id:") {
                        let clean = rest.trim();
                        if !clean.is_empty() {
                            cur_id = Some(clean.to_string());
                        }
                    } else if let Some(rest) = line.strip_prefix("event:") {
                        cur_event = Some(rest.trim().to_string());
                    } else if let Some(rest) = line.strip_prefix("data:") {
                        data_lines.push(rest.trim_start().to_string());
                    }
                }
                if revoked {
                    break;
                }
            }

            let _ = app_clone.emit(
                "conversation_events_status",
                json!({
                    "conversation_id": cid_task,
                    "connected": false,
                    "revoked": revoked,
                    "reason": revoked_reason,
                }),
            );
            if revoked {
                break;
            }
            tokio::time::sleep(Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(20);
        }

        if let Ok(mut map) = active_conversation_event_streams().lock() {
            map.remove(&cid_task);
        }
    });

    if let Ok(mut map) = active_conversation_event_streams().lock() {
        map.insert(cid, handle);
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_stop_conversation_events(
    conversation_id: Option<String>,
) -> Result<bool, String> {
    if let Ok(mut map) = active_conversation_event_streams().lock() {
        if let Some(id) = conversation_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some(h) = map.remove(id) {
                h.abort();
            }
        } else {
            for (_id, h) in map.drain() {
                h.abort();
            }
        }
    }
    Ok(true)
}
