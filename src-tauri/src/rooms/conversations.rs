// Webbee Mobile — Conversations CRUD & Room listing commands.

use serde_json::{json, Value};

use crate::gateway::{http_client, send_authed_opt};

use super::models::{
    group_conversations_into_rooms, parse_conversation, runtime_chat_surface, validate_safe_id,
    ConversationMessage, ConversationSummary, RoomGroup,
};

#[tauri::command(rename_all = "snake_case")]
pub async fn list_rooms_and_conversations(
    gateway_url: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<RoomGroup>, String> {
    let lim = limit.unwrap_or(50).clamp(1, 200);
    let gw_opt = gateway_url.as_deref();
    let own_fut = send_authed_opt(gw_opt, |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations?limit={}", gw, lim);
        Ok(client.get(&url).header("Accept", "application/json"))
    });
    let shared_fut = send_authed_opt(gw_opt, |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations/shared?limit={}", gw, lim);
        Ok(client.get(&url).header("Accept", "application/json"))
    });
    let (own_res, shared_res) = tokio::join!(own_fut, shared_fut);

    let resp = own_res.map_err(|e| format!("Failed to fetch conversations: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading conversations", resp.status()));
    }

    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    let arr = raw
        .as_array()
        .or_else(|| raw.get("conversations").and_then(|v| v.as_array()))
        .or_else(|| raw.get("items").and_then(|v| v.as_array()))
        .or_else(|| raw.get("data").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    let mut parsed: Vec<ConversationSummary> = arr.iter().filter_map(parse_conversation).collect();
    let mut seen_ids: std::collections::HashSet<String> =
        parsed.iter().map(|c| c.id.clone()).collect();

    // Also include shared conversations (GET /v1/conversations/shared — fetched in parallel above)
    // carrying owner_id, my_role, via, share_id, project_id so shared threads & projects appear cleanly.
    if let Ok(shared_resp) = shared_res {
        if shared_resp.status().is_success() {
            if let Ok(shared_raw) = shared_resp.json::<Value>().await {
                let shared_arr = shared_raw
                    .as_array()
                    .or_else(|| shared_raw.get("conversations").and_then(|v| v.as_array()))
                    .or_else(|| shared_raw.get("items").and_then(|v| v.as_array()))
                    .or_else(|| shared_raw.get("data").and_then(|v| v.as_array()))
                    .cloned()
                    .unwrap_or_default();
                for item in &shared_arr {
                    if let Some(mut conv) = parse_conversation(item) {
                        if conv.shared.is_none() {
                            conv.shared = Some(true);
                        }
                        if seen_ids.insert(conv.id.clone()) {
                            parsed.push(conv);
                        } else if let Some(existing) =
                            parsed.iter_mut().find(|c| c.id == conv.id)
                        {
                            if existing.owner_id.is_none() && conv.owner_id.is_some() {
                                existing.owner_id = conv.owner_id;
                            }
                            if existing.owner_label.is_none() && conv.owner_label.is_some() {
                                existing.owner_label = conv.owner_label;
                            }
                            if existing.access.is_none() && conv.access.is_some() {
                                existing.access = conv.access;
                            }
                            if existing.my_role.is_none() && conv.my_role.is_some() {
                                existing.my_role = conv.my_role;
                            }
                            if existing.my_right.is_none() && conv.my_right.is_some() {
                                existing.my_right = conv.my_right;
                            }
                            if existing.direction.is_none() && conv.direction.is_some() {
                                existing.direction = conv.direction;
                            }
                            if existing.via.is_none() && conv.via.is_some() {
                                existing.via = conv.via;
                            }
                            if existing.share_id.is_none() && conv.share_id.is_some() {
                                existing.share_id = conv.share_id;
                            }
                            if existing.project_id.is_none() && conv.project_id.is_some() {
                                existing.project_id = conv.project_id;
                            }
                            if existing.shared != Some(true) && conv.shared == Some(true) {
                                existing.shared = Some(true);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(group_conversations_into_rooms(parsed))
}

pub(crate) fn build_conversation_messages_url(
    gw: &str,
    conversation_id: &str,
    limit: u32,
    owner_id: Option<&str>,
    after_seq: Option<i64>,
    before_seq: Option<i64>,
) -> String {
    let mut url = format!(
        "{}/v1/conversations/{}/messages?limit={}",
        gw, conversation_id, limit
    );
    if let Some(after) = after_seq.filter(|v| *v >= 0) {
        url.push_str(&format!("&after_seq={}", after));
    }
    if let Some(before) = before_seq.filter(|v| *v > 0) {
        url.push_str(&format!("&before_seq={}", before));
    }
    if let Some(oid) = owner_id.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str(&format!("&owner_id={}", oid));
    }
    url
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_conversation_messages(
    conversation_id: String,
    gateway_url: Option<String>,
    limit: Option<u32>,
    owner_id: Option<String>,
    after_seq: Option<i64>,
    before_seq: Option<i64>,
) -> Result<Vec<ConversationMessage>, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    let lim = limit.unwrap_or(80).clamp(1, 250);
    let clean_owner = owner_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(ref oid) = clean_owner {
        validate_safe_id(oid, "owner_id")?;
    }
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = build_conversation_messages_url(
            gw,
            &conversation_id,
            lim,
            clean_owner.as_deref(),
            after_seq,
            before_seq,
        );
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch conversation messages: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Gateway HTTP {} loading messages for {}",
            resp.status(),
            conversation_id
        ));
    }

    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    let arr = raw
        .as_array()
        .or_else(|| raw.get("messages").and_then(|v| v.as_array()))
        .or_else(|| raw.get("items").and_then(|v| v.as_array()))
        .or_else(|| raw.get("data").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    let messages: Vec<ConversationMessage> = arr
        .iter()
        .enumerate()
        .map(|(idx, m)| {
            let id = m
                .get("id")
                .or_else(|| m.get("message_id"))
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("msg_{}", idx));
            let role = m
                .get("role")
                .or_else(|| m.get("sender"))
                .and_then(|v| v.as_str())
                .unwrap_or("assistant")
                .to_string();
            let content = m
                .get("content")
                .or_else(|| m.get("text"))
                .or_else(|| m.get("body"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let guide = m
                .get("guide")
                .or_else(|| m.get("metadata").and_then(|meta| meta.get("guide")))
                .and_then(|v| {
                    if let Some(arr) = v.as_array() {
                        let lines: Vec<String> = arr
                            .iter()
                            .filter_map(|item| {
                                item.as_str()
                                    .or_else(|| item.get("text").and_then(|t| t.as_str()))
                                    .map(|s| s.trim().to_string())
                                    .filter(|s| !s.is_empty())
                            })
                            .collect();
                        if lines.is_empty() {
                            None
                        } else {
                            Some(lines)
                        }
                    } else if let Some(s) = v.as_str() {
                        let trimmed = s.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(vec![trimmed.to_string()])
                        }
                    } else {
                        None
                    }
                });
            let seq = m.get("seq").and_then(Value::as_i64);
            let client_msg_id = m
                .get("client_msg_id")
                .or_else(|| m.get("metadata").and_then(|meta| meta.get("client_msg_id")))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let status = m
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let msg_type = m
                .get("type")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let actor_id = m
                .get("actor_id")
                .or_else(|| m.get("sender_id"))
                .or_else(|| m.get("metadata").and_then(|meta| meta.get("actor_id")))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let attachments = m
                .get("attachments")
                .or_else(|| m.get("metadata").and_then(|meta| meta.get("attachments")))
                .cloned();
            ConversationMessage {
                id,
                role,
                content,
                created_at: m
                    .get("created_at")
                    .or_else(|| m.get("timestamp"))
                    .or_else(|| m.get("ts"))
                    .and_then(|v| v.as_str())
                    .map(String::from),
                surface: m.get("surface").and_then(|v| v.as_str()).map(String::from),
                model: m
                    .get("model")
                    .or_else(|| m.get("model_tier"))
                    .and_then(|v| v.as_str())
                    .map(String::from),
                guide,
                metadata: m.get("metadata").cloned(),
                seq,
                client_msg_id,
                status,
                msg_type,
                actor_id,
                attachments,
            }
        })
        .collect();

    // Write-through into Local-First SQLite Store
    if !messages.is_empty() {
        let oid = clean_owner.as_deref().unwrap_or("");
        let local_rows: Vec<crate::local_store::LocalMessageRow> = messages
            .iter()
            .map(|m| crate::local_store::LocalMessageRow {
                id: m.id.clone(),
                client_msg_id: m.client_msg_id.clone(),
                conversation_id: conversation_id.clone(),
                owner_id: oid.to_string(),
                seq: m.seq.unwrap_or(0),
                role: m.role.clone(),
                content: m.content.clone(),
                status: m.status.clone().unwrap_or_else(|| "done".to_string()),
                msg_type: m.msg_type.clone().unwrap_or_else(|| "message".to_string()),
                surface: m.surface.clone(),
                actor_id: m.actor_id.clone(),
                attachments: m.attachments.clone(),
                meta: m.metadata.clone(),
                ts: m.created_at.clone().unwrap_or_default(),
                optimistic_state: "sent".to_string(),
            })
            .collect();
        let _ = crate::local_store::with_active_user_db(|conn| {
            let _ = crate::local_store::upsert_messages_in(conn, &local_rows)?;
            let max_seq = local_rows.iter().map(|r| r.seq).max().unwrap_or(0);
            if max_seq > 0 {
                let scope_key = format!("conv:{}:{}", conversation_id, oid);
                let _ = crate::local_store::set_sync_cursor_in(conn, &scope_key, max_seq, None);
            }
            Ok(())
        });
    }

    Ok(messages)
}

pub fn build_desktop_create_conversation_payload(title: &str) -> Value {
    json!({
        "title": title,
        "primary_surface": runtime_chat_surface(),
    })
}

pub async fn create_conversation_with_status(
    title: String,
    _room_id: Option<String>,
    project_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<(u16, ConversationSummary), String> {
    let mut body = build_desktop_create_conversation_payload(&title);
    if let Some(pid) = project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("project_id".to_string(), Value::String(pid.to_string()));
        }
    }

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations", gw);
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to create conversation: {}", e))?;

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Gateway HTTP {} creating conversation: {}",
            status, err_body
        ));
    }
    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let conv_val = val
        .get("conversation")
        .or_else(|| val.get("data"))
        .unwrap_or(&val);
    let conv = parse_conversation(conv_val).ok_or_else(|| {
        format!(
            "Invalid conversation payload from gateway: {}",
            val.to_string().chars().take(240).collect::<String>()
        )
    })?;
    Ok((status, conv))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_conversation(
    title: String,
    room_id: Option<String>,
    project_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<ConversationSummary, String> {
    let (_status, conv) =
        create_conversation_with_status(title, room_id, project_id, gateway_url).await?;
    Ok(conv)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn activate_conversation(
    conversation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations/{}/activate", gw, conversation_id);
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to activate conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} activating conversation", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rename_conversation(
    conversation_id: String,
    title: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    update_conversation(
        conversation_id,
        Some(title),
        None,
        None,
        None,
        None,
        gateway_url,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_conversation(
    conversation_id: String,
    title: Option<String>,
    pinned: Option<bool>,
    archived: Option<bool>,
    project_id: Option<String>,
    clear_project: Option<bool>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    // Gateway contract: PATCH /v1/conversations/{id} accepts {title, pinned, archived, project_id}.
    let mut payload = serde_json::Map::new();
    if let Some(t) = title {
        payload.insert("title".to_string(), Value::String(t));
    }
    if let Some(p) = pinned {
        payload.insert("pinned".to_string(), Value::Bool(p));
    }
    if let Some(a) = archived {
        payload.insert("archived".to_string(), Value::Bool(a));
    }
    if clear_project == Some(true) {
        payload.insert("project_id".to_string(), Value::Null);
    } else if let Some(pid) = project_id {
        let trimmed = pid.trim();
        if trimmed.is_empty() {
            payload.insert("project_id".to_string(), Value::Null);
        } else {
            payload.insert("project_id".to_string(), Value::String(trimmed.to_string()));
        }
    }
    let body = Value::Object(payload);

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations/{}", gw, conversation_id);
        Ok(client
            .patch(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Gateway HTTP {} updating conversation",
            resp.status()
        ));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_conversation(
    conversation_id: String,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/conversations/{}", gw, conversation_id);
        Ok(client.delete(&url))
    })
    .await
    .map_err(|e| format!("Failed to delete conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} deleting conversation", resp.status()));
    }
    Ok(true)
}
