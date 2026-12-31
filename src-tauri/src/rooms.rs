// Webbee Mobile — Imperal Rooms, Conversations & Cloud Ecosystem Sync
// Proxies authenticated requests to the configured Imperal Gateway through `crate::gateway`
// (single token holder in `crate::keychain`, single pooled HTTP transport, zero direct bearer_auth).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::task::JoinHandle;

use crate::config::canonical_surface;
use crate::gateway::{
    http_client, proxy_http_client, resolve_gateway_url, send_authed_opt, send_authed_raw,
    stream_http_client, voice_http_client,
};
use crate::keychain;

pub(crate) use crate::gateway::{b64_decode, b64_encode};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationSummary {
    pub id: String,
    pub title: String,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    pub surface: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    pub updated_at: Option<String>,
    pub created_at: Option<String>,
    pub message_count: Option<u64>,
    pub unread: Option<bool>,
    pub preview: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub archived: Option<bool>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub owner_label: Option<String>,
    #[serde(default)]
    pub my_role: Option<String>,
    #[serde(default)]
    pub my_right: Option<String>,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub via: Option<String>,
    #[serde(default)]
    pub share_id: Option<String>,
    #[serde(default)]
    pub shared: Option<bool>,
    #[serde(default)]
    pub access: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProject {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub owner_label: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub my_role: Option<String>,
    #[serde(default)]
    pub my_right: Option<String>,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub via: Option<String>,
    #[serde(default)]
    pub share_id: Option<String>,
    #[serde(default)]
    pub shared: bool,
    #[serde(default)]
    pub member_count: Option<u64>,
    #[serde(default)]
    pub access: Option<Value>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectsListResponse {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub projects: Vec<ChatProject>,
    pub version: u64,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectMutationResponse {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub project: Option<ChatProject>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectDeleteResponse {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub deleted_id: Option<String>,
    pub unassigned_conversations: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RoomGroup {
    pub id: String,
    pub name: String,
    pub kind: String, // "workspace" | "room" | "direct" | "telegram" | "terminal"
    pub icon: Option<String>,
    pub conversation_count: usize,
    pub conversations: Vec<ConversationSummary>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: Option<String>,
    pub surface: Option<String>,
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guide: Option<Vec<String>>,
    pub metadata: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub msg_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Value>,
}

fn first_non_empty_str(v: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = v.get(*key).and_then(|x| x.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn parse_conversation(v: &Value) -> Option<ConversationSummary> {
    let id = first_non_empty_str(v, &["id", "conversation_id"])?;
    let title = first_non_empty_str(v, &["title", "name"])
        .unwrap_or_else(|| format!("Conversation {}", &id[..id.len().min(8)]));
    let room_id = first_non_empty_str(v, &["room_id", "group_id", "channel_id"]).or_else(|| {
        v.get("room")
            .and_then(|r| r.get("id"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    });
    let room_name = first_non_empty_str(v, &["room_name", "group_name", "channel"]).or_else(|| {
        v.get("room")
            .and_then(|r| r.get("name"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    });
    let surface = first_non_empty_str(v, &["surface", "primary_surface", "source"]);
    let kind = first_non_empty_str(v, &["kind", "type"]);
    let updated_at = first_non_empty_str(v, &["updated_at", "last_message_at"]);
    let created_at = first_non_empty_str(v, &["created_at"]);
    let message_count = v
        .get("message_count")
        .or_else(|| v.get("messages_count"))
        .and_then(|x| x.as_u64());
    let unread = v.get("unread").and_then(|x| x.as_bool());
    let preview = first_non_empty_str(v, &["preview", "last_message_preview", "last_message", "snippet"]);
    let pinned = v.get("pinned").and_then(|x| x.as_bool());
    let archived = v.get("archived").and_then(|x| x.as_bool());
    let project_id = first_non_empty_str(v, &["project_id"]);
    let access = v.get("access").filter(|x| x.is_object()).cloned();
    let owner_id = first_non_empty_str(v, &["owner_id"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_id"]))
    });
    let owner_label = first_non_empty_str(v, &["owner_label", "owner_email"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_label"]))
    });
    let my_role = first_non_empty_str(v, &["my_role", "role"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["role", "right"]))
    });
    let my_right = first_non_empty_str(v, &["my_right", "right"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["right"]))
    });
    let direction = first_non_empty_str(v, &["direction"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["kind"])).map(|k| {
            if k == "shared_in" {
                "incoming".to_string()
            } else if k == "shared_out" {
                "outgoing".to_string()
            } else {
                k
            }
        })
    });
    let via = first_non_empty_str(v, &["via"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["via"]))
    });
    let share_id = first_non_empty_str(v, &["share_id"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["share_id"]))
    });
    let access_kind = access
        .as_ref()
        .and_then(|a| first_non_empty_str(a, &["kind"]))
        .map(|s| s.to_ascii_lowercase());
    let shared = v
        .get("shared")
        .and_then(|x| x.as_bool())
        .or_else(|| match access_kind.as_deref() {
            Some("shared_in") | Some("shared_out") => Some(true),
            Some("own") | Some("self") | Some("owner") => Some(false),
            _ => {
                if share_id.is_some() {
                    Some(true)
                } else {
                    None
                }
            }
        });

    Some(ConversationSummary {
        id,
        title,
        room_id,
        room_name,
        surface,
        kind,
        updated_at,
        created_at,
        message_count,
        unread,
        preview,
        pinned,
        archived,
        project_id,
        owner_id,
        owner_label,
        my_role,
        my_right,
        direction,
        via,
        share_id,
        shared,
        access,
    })
}

fn parse_chat_project(v: &Value) -> Option<ChatProject> {
    let id = first_non_empty_str(v, &["id", "project_id"])?;
    let name = first_non_empty_str(v, &["name", "title"])?;
    let description = first_non_empty_str(v, &["description"]);
    let icon = first_non_empty_str(v, &["icon"]);
    let color = first_non_empty_str(v, &["color"]);
    let archived = v.get("archived").and_then(|x| x.as_bool()).unwrap_or(false);
    let access = v.get("access").filter(|x| x.is_object()).cloned();
    let owner_id = first_non_empty_str(v, &["owner_id"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_id"]))
    });
    let owner_label = first_non_empty_str(v, &["owner_label", "owner_email"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_label"]))
    });
    let role = first_non_empty_str(v, &["role", "my_role"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["role", "right"]))
    });
    let my_role = first_non_empty_str(v, &["my_role", "role"]).or_else(|| role.clone());
    let my_right = first_non_empty_str(v, &["my_right", "right"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["right"]))
    });
    let direction = first_non_empty_str(v, &["direction"]);
    let via = first_non_empty_str(v, &["via"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["via"]))
    });
    let share_id = first_non_empty_str(v, &["share_id"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["share_id"]))
    });
    let access_kind = access
        .as_ref()
        .and_then(|a| first_non_empty_str(a, &["kind"]))
        .map(|s| s.to_ascii_lowercase());
    let shared = v
        .get("shared")
        .and_then(|x| x.as_bool())
        .unwrap_or_else(|| matches!(access_kind.as_deref(), Some("shared_in") | Some("shared_out")));
    let member_count = v.get("member_count").and_then(|x| x.as_u64());
    let created_at = first_non_empty_str(v, &["created_at"]);
    let updated_at = first_non_empty_str(v, &["updated_at"]);
    Some(ChatProject {
        id,
        name,
        description,
        icon,
        color,
        archived,
        owner_id,
        owner_label,
        role,
        my_role,
        my_right,
        direction,
        via,
        share_id,
        shared,
        member_count,
        access,
        created_at,
        updated_at,
    })
}

pub fn group_conversations_into_rooms(conversations: Vec<ConversationSummary>) -> Vec<RoomGroup> {
    let mut rooms_map: std::collections::BTreeMap<String, RoomGroup> =
        std::collections::BTreeMap::new();

    for conv in conversations {
        let (room_id, room_name, kind) = if let Some(ref rid) = conv.room_id {
            let name = conv
                .room_name
                .clone()
                .unwrap_or_else(|| format!("Room {}", rid));
            (rid.clone(), name, "room".to_string())
        } else if let Some(ref rname) = conv.room_name {
            (
                format!("room_{}", rname.to_lowercase().replace(' ', "_")),
                rname.clone(),
                "room".to_string(),
            )
        } else {
            let surf = conv
                .surface
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let conv_kind = conv
                .kind
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();

            if conv.id.starts_with("mcp-")
                || conv_kind == "mcp"
                || matches!(surf.as_str(), "mcp" | "agent" | "external-agent")
            {
                (
                    "room_agents".to_string(),
                    "Agents".to_string(),
                    "agents".to_string(),
                )
            } else if conv_kind == "automation"
                || matches!(surf.as_str(), "background" | "automation" | "cron" | "scheduler")
            {
                (
                    "room_automations".to_string(),
                    "Automations".to_string(),
                    "automation".to_string(),
                )
            } else {
                match surf.as_str() {
                    "terminal" | "cli" | "code" | "webbee-code" | "webbee_code" => (
                        "room_terminal".to_string(),
                        "Terminal".to_string(),
                        "terminal".to_string(),
                    ),
                    "desktop" | "webbee-desktop" | "webbee_desktop" | "macos" | "windows" | "linux" => (
                        "room_desktop".to_string(),
                        "Desktop".to_string(),
                        "desktop".to_string(),
                    ),
                    "web-panel" | "web_panel" | "panel" | "web" => (
                        "room_panel".to_string(),
                        "Web Panel".to_string(),
                        "panel".to_string(),
                    ),
                    "telegram" | "tg" | "telegram-bot" => (
                        "room_telegram".to_string(),
                        "Telegram".to_string(),
                        "telegram".to_string(),
                    ),
                    "ios" | "ios-phone" | "ios-pad" | "ios-watch" | "watch" | "watchos" | "apple-watch" => (
                        "channel:ios".to_string(),
                        "iOS".to_string(),
                        "ios".to_string(),
                    ),
                    "android" | "android-phone" | "mobile" => (
                        "channel:mobile".to_string(),
                        "Android".to_string(),
                        "mobile".to_string(),
                    ),
                    _ => (
                        "room_general".to_string(),
                        "General".to_string(),
                        "general".to_string(),
                    ),
                }
            }
        };

        let entry = rooms_map.entry(room_id.clone()).or_insert_with(|| RoomGroup {
            id: room_id,
            name: room_name,
            kind,
            icon: None,
            conversation_count: 0,
            conversations: Vec::new(),
        });
        entry.conversations.push(conv);
        entry.conversation_count = entry.conversations.len();
    }

    rooms_map.into_values().collect()
}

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

pub fn validate_safe_id(value: &str, field: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(format!("Invalid {}: must be 1..128 chars", field));
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(format!(
            "Invalid {}: only ASCII letters, digits, '_' and '-' allowed",
            field
        ));
    }
    Ok(())
}

fn runtime_chat_surface() -> &'static str {
    canonical_surface()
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

fn is_valid_conversation_id(cid: &str) -> bool {
    let len = cid.len();
    (1..=128).contains(&len)
        && cid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_ext_id(eid: &str) -> bool {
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

fn active_chat_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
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

fn active_conversation_event_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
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

fn resolve_channel_b_event_name(cur_event: Option<&str>, data: &Value) -> String {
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

fn persist_channel_b_frame(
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

#[tauri::command(rename_all = "snake_case")]
pub async fn get_cloud_user_settings(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/me/settings", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/me/settings: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} reading cloud settings", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_cloud_user_settings(
    patch: Value,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/me/settings", gw);
        Ok(client.patch(&url).json(&patch))
    })
    .await
    .map_err(|e| format!("Failed to update /v1/me/settings: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} saving cloud settings", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentsRoomBoardSaveResult {
    pub ok: bool,
    pub conflict: bool,
    pub status: u16,
    pub version: Option<u64>,
    pub boards: Option<Value>,
    pub names: Option<Value>,
    pub error: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_agents_room(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading agents room", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_agents_boards(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents/boards", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/boards: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading agents boards", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_agents_boards(
    version: u64,
    doc: Value,
    gateway_url: Option<String>,
) -> Result<AgentsRoomBoardSaveResult, String> {
    let payload_body = json!({ "version": version, "doc": doc });
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents/boards", gw);
        Ok(client
            .put(&url)
            .header("Accept", "application/json")
            .json(&payload_body))
    })
    .await
    .map_err(|e| format!("Failed to save /v1/agents/boards: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if status == 200 {
        return Ok(AgentsRoomBoardSaveResult {
            ok: true,
            conflict: false,
            status,
            version: payload.get("version").and_then(|v| v.as_u64()),
            boards: payload.get("boards").cloned(),
            names: payload.get("names").cloned(),
            error: None,
        });
    }

    if status == 409 {
        let detail = payload.get("detail").unwrap_or(&payload);
        return Ok(AgentsRoomBoardSaveResult {
            ok: false,
            conflict: true,
            status,
            version: detail.get("version").and_then(|v| v.as_u64()),
            boards: detail.get("boards").cloned(),
            names: detail.get("names").cloned(),
            error: Some("Board version conflict: updated on another surface".to_string()),
        });
    }

    let err_msg = payload
        .get("detail")
        .and_then(|v| v.as_str())
        .or_else(|| payload.get("error").and_then(|v| v.as_str()))
        .map(String::from)
        .unwrap_or_else(|| format!("Gateway HTTP {} saving agents boards", status));

    Ok(AgentsRoomBoardSaveResult {
        ok: false,
        conflict: false,
        status,
        version: None,
        boards: None,
        names: None,
        error: Some(err_msg),
    })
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

fn is_projects_unsupported_status(status: u16) -> bool {
    matches!(status, 404 | 405 | 501)
}

fn extract_chat_project_error_detail(payload: &Value, status: u16) -> String {
    first_non_empty_str(payload, &["detail", "error", "message"])
        .unwrap_or_else(|| format!("HTTP {}", status))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_chat_projects(
    include_archived: Option<bool>,
    gateway_url: Option<String>,
) -> Result<ChatProjectsListResponse, String> {
    let include = include_archived.unwrap_or(false);
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = if include {
            format!("{}/v1/chat/projects?include_archived=true", gw)
        } else {
            format!("{}/v1/chat/projects", gw)
        };
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to list chat projects: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if is_projects_unsupported_status(status) {
        return Ok(ChatProjectsListResponse {
            ok: false,
            status,
            unsupported: true,
            projects: Vec::new(),
            version: 0,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }
    if !(200..300).contains(&status) {
        return Ok(ChatProjectsListResponse {
            ok: false,
            status,
            unsupported: false,
            projects: Vec::new(),
            version: 0,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }

    let arr = payload
        .get("projects")
        .and_then(|v| v.as_array())
        .or_else(|| payload.get("items").and_then(|v| v.as_array()))
        .or_else(|| payload.as_array());
    let projects: Vec<ChatProject> = arr
        .map(|items| items.iter().filter_map(parse_chat_project).collect())
        .unwrap_or_default();
    let version = payload.get("version").and_then(|v| v.as_u64()).unwrap_or(1);

    Ok(ChatProjectsListResponse {
        ok: true,
        status,
        unsupported: false,
        projects,
        version,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_chat_project(
    name: String,
    description: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    gateway_url: Option<String>,
) -> Result<ChatProjectMutationResponse, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Project name must not be empty".to_string());
    }

    let mut body = serde_json::Map::new();
    body.insert("name".to_string(), Value::String(trimmed.to_string()));
    if let Some(d) = description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("description".to_string(), Value::String(d.to_string()));
    }
    if let Some(i) = icon.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("icon".to_string(), Value::String(i.to_string()));
    }
    if let Some(c) = color.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("color".to_string(), Value::String(c.to_string()));
    }
    let body_val = Value::Object(body);

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/projects", gw);
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body_val))
    })
    .await
    .map_err(|e| format!("Failed to create chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if is_projects_unsupported_status(status) {
        return Ok(ChatProjectMutationResponse {
            ok: false,
            status,
            unsupported: true,
            project: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }
    if !(200..300).contains(&status) {
        return Ok(ChatProjectMutationResponse {
            ok: false,
            status,
            unsupported: false,
            project: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }

    let project_val = payload.get("project").unwrap_or(&payload);
    let project = parse_chat_project(project_val);
    Ok(ChatProjectMutationResponse {
        ok: project.is_some(),
        status,
        unsupported: false,
        project,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_chat_project(
    project_id: String,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    archived: Option<bool>,
    gateway_url: Option<String>,
) -> Result<ChatProjectMutationResponse, String> {
    validate_safe_id(&project_id, "project_id")?;

    let mut body = serde_json::Map::new();
    if let Some(n) = name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("name".to_string(), Value::String(n.to_string()));
    }
    if let Some(d) = description {
        body.insert("description".to_string(), Value::String(d));
    }
    if let Some(i) = icon {
        body.insert("icon".to_string(), Value::String(i));
    }
    if let Some(c) = color {
        body.insert("color".to_string(), Value::String(c));
    }
    if let Some(a) = archived {
        body.insert("archived".to_string(), Value::Bool(a));
    }
    let body_val = Value::Object(body);

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/projects/{}", gw, project_id);
        Ok(client
            .patch(&url)
            .header("Accept", "application/json")
            .json(&body_val))
    })
    .await
    .map_err(|e| format!("Failed to update chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if is_projects_unsupported_status(status) {
        return Ok(ChatProjectMutationResponse {
            ok: false,
            status,
            unsupported: true,
            project: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }
    if !(200..300).contains(&status) {
        return Ok(ChatProjectMutationResponse {
            ok: false,
            status,
            unsupported: false,
            project: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }

    let project_val = payload.get("project").unwrap_or(&payload);
    let project = parse_chat_project(project_val);
    Ok(ChatProjectMutationResponse {
        ok: project.is_some(),
        status,
        unsupported: false,
        project,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_chat_project(
    project_id: String,
    gateway_url: Option<String>,
) -> Result<ChatProjectDeleteResponse, String> {
    validate_safe_id(&project_id, "project_id")?;
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/chat/projects/{}", gw, project_id);
        Ok(client.delete(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to delete chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if is_projects_unsupported_status(status) {
        return Ok(ChatProjectDeleteResponse {
            ok: false,
            status,
            unsupported: true,
            deleted_id: None,
            unassigned_conversations: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }
    if !(200..300).contains(&status) {
        return Ok(ChatProjectDeleteResponse {
            ok: false,
            status,
            unsupported: false,
            deleted_id: None,
            unassigned_conversations: None,
            error: Some(extract_chat_project_error_detail(&payload, status)),
        });
    }

    Ok(ChatProjectDeleteResponse {
        ok: true,
        status,
        unsupported: false,
        deleted_id: first_non_empty_str(&payload, &["deleted_id"]).or(Some(project_id)),
        unassigned_conversations: payload
            .get("unassigned_conversations")
            .and_then(|v| v.as_u64()),
        error: None,
    })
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

static SPEAK_LIVE_FALLBACK_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
const SPEAK_LIVE_404_TTL: Duration = Duration::from_secs(60);
const SPEAK_LIVE_5XX_TTL: Duration = Duration::from_secs(20);

fn is_speak_live_temporarily_disabled() -> bool {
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

fn mark_speak_live_temporarily_disabled(ttl: Duration) {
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

#[tauri::command(rename_all = "snake_case")]
pub async fn list_automations(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/automations", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch automations: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading automations", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pause_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/automations/{}/pause", gw, automation_id);
        Ok(client.post(&url))
    })
    .await
    .map_err(|e| format!("Failed to pause automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} pausing automation", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn resume_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/automations/{}/resume", gw, automation_id);
        Ok(client.post(&url))
    })
    .await
    .map_err(|e| format!("Failed to resume automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} resuming automation", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/automations/{}", gw, automation_id);
        Ok(client.delete(&url))
    })
    .await
    .map_err(|e| format!("Failed to delete automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} deleting automation", resp.status()));
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_installed_extensions(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/me/extensions", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch installed apps: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading installed apps", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn toggle_extension_enabled(
    app_id: String,
    enabled: bool,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        if enabled {
            let url = format!("{}/v1/me/extensions/disable/{}", gw, app_id);
            Ok(client.delete(&url))
        } else {
            let url = format!("{}/v1/me/extensions/disable", gw);
            Ok(client.post(&url).json(&json!({ "app_id": app_id })))
        }
    })
    .await
    .map_err(|e| {
        if enabled {
            format!("Failed to enable extension: {}", e)
        } else {
            format!("Failed to disable extension: {}", e)
        }
    })?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} toggling app state", resp.status()));
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_marketplace_apps(
    search: Option<String>,
    category: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
    sort: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let p = page.unwrap_or(1).max(1);
    let pp = per_page.unwrap_or(50).clamp(1, 500);
    let sort_val = sort
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "installs" | "actions" | "rating" | "newest" | "name"))
        .unwrap_or("installs");
    let mut query: Vec<(&str, String)> = vec![
        ("sort", sort_val.to_string()),
        ("page", p.to_string()),
        ("per_page", pp.to_string()),
    ];
    if let Some(cat) = category.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        query.push(("category", cat.to_string()));
    }
    if let Some(q) = search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("search", q.to_string()));
    }
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/marketplace/apps", gw);
        Ok(client
            .get(&url)
            .query(&query)
            .header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load marketplace: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading marketplace", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn install_marketplace_app(
    app_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/marketplace/apps/{}/install", gw, app_id);
        Ok(client.post(&url))
    })
    .await
    .map_err(|e| format!("Failed to install app: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} installing {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} installing {}", status, app_id),
        });
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn uninstall_marketplace_app(
    app_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/marketplace/apps/{}/install", gw, app_id);
        Ok(client.delete(&url))
    })
    .await
    .map_err(|e| format!("Failed to uninstall app: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} uninstalling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} uninstalling {}", status, app_id),
        });
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_action(
    app_id: String,
    function: String,
    params: Option<Value>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&app_id, "app_id")?;
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let body = json!({
        "user_id": user_id,
        "function": function,
        "action": function,
        "params": params.unwrap_or_else(|| json!({})),
    });
    let resp = send_authed_raw(&gw, || {
        let client = http_client()?;
        let url = format!("{}/v1/extensions/{}/call", gw, app_id);
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to call extension {}: {}", app_id, e))?;
    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} calling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} calling {}", status, app_id),
        });
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_batch(
    app_id: String,
    calls: Vec<Value>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&app_id, "app_id")?;
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let body = json!({
        "user_id": user_id,
        "calls": calls,
    });
    let resp = send_authed_raw(&gw, || {
        let client = http_client()?;
        let url = format!("{}/v1/extensions/{}/batch", gw, app_id);
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to batch call extension {}: {}", app_id, e))?;
    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} batch calling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} batch calling {}", status, app_id),
        });
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_batch_stream(
    app: AppHandle,
    app_id: String,
    calls: Vec<Value>,
    stream_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&app_id, "app_id")?;
    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let body = json!({
        "user_id": user_id,
        "calls": calls,
    });
    let mut resp = send_authed_raw(&gw, || {
        let client = http_client()?;
        let url = format!("{}/v1/extensions/{}/batch/stream", gw, app_id);
        Ok(client
            .post(&url)
            .header("Accept", "application/x-ndjson, application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to stream batch extension {}: {}", app_id, e))?;

    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!(
                "Gateway HTTP {} streaming batch {}: {}",
                status, app_id, msg
            ),
            None => format!("Gateway HTTP {} streaming batch {}", status, app_id),
        });
    }

    let mut buffer = String::new();
    let mut frames: Vec<Value> = Vec::with_capacity(calls.len());

    let mut process_line = |raw_line: &str| {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with(':') {
            return;
        }
        let json_str = trimmed
            .strip_prefix("data:")
            .map(|s| s.trim())
            .unwrap_or(trimmed);
        if json_str.is_empty() || json_str == "[DONE]" {
            return;
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(json_str) {
            let _ = app.emit(
                "ext_batch_stream_chunk",
                json!({
                    "stream_id": stream_id,
                    "app_id": app_id,
                    "frame": parsed,
                }),
            );
            frames.push(parsed);
        }
    };

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Stream read error for {}: {}", app_id, e))?
    {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim_end_matches('\r').to_string();
            buffer.drain(..=pos);
            process_line(&line);
        }
    }
    if !buffer.trim().is_empty() {
        let rem = buffer.trim_end_matches('\r').to_string();
        process_line(&rem);
    }

    Ok(json!({
        "stream_id": stream_id,
        "frames": frames,
    }))
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ChatUploadedAttachment {
    pub file_id: String,
    pub name: String,
    pub mime_type: Option<String>,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatFileUploadResult {
    pub ok: bool,
    pub status: u16,
    pub payment_required: bool,
    pub items: Vec<ChatUploadedAttachment>,
    pub rejected: Vec<Value>,
    pub error: Option<String>,
}

pub fn extract_user_id_from_jwt(token: &str) -> Option<String> {
    let payload_b64 = token.split('.').nth(1)?;
    let decoded = b64_decode(payload_b64).ok()?;
    let claims: Value = serde_json::from_slice(&decoded).ok()?;
    claims
        .get("user_id")
        .or_else(|| claims.get("imperal_id"))
        .or_else(|| claims.get("sub"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

async fn resolve_user_id_for_gateway(gw: &str) -> Result<String, String> {
    if let Some(creds) = keychain::load_stored_credentials_sync() {
        if let Some(uid) = creds.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(uid.to_string());
        }
        if let Some(uid) = extract_user_id_from_jwt(&creds.access_token) {
            return Ok(uid);
        }
    }
    let resp = send_authed_raw(gw, || {
        let client = http_client()?;
        Ok(client
            .get(format!("{}/v1/auth/me", gw))
            .header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to resolve user_id via /v1/auth/me: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} resolving user_id", resp.status()));
    }
    let me: Value = resp.json().await.map_err(|e| e.to_string())?;
    me.get("user_id")
        .or_else(|| me.get("imperal_id"))
        .or_else(|| me.get("id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .ok_or_else(|| "Gateway /v1/auth/me did not return user_id".to_string())
}

pub fn build_file_reader_receive_payload(
    user_id: &str,
    name: &str,
    mime_type: &str,
    size: u64,
    data_base64: &str,
) -> Value {
    json!({
        "user_id": user_id,
        "function": "receive_files",
        "params": {
            "files": [
                {
                    "data_base64": data_base64,
                    "name": name,
                    "mime_type": mime_type,
                    "size": size,
                }
            ]
        }
    })
}

pub fn parse_file_reader_receive_response(
    status: u16,
    payload: &Value,
    fallback_name: &str,
    fallback_mime: Option<&str>,
    fallback_size: Option<u64>,
) -> ChatFileUploadResult {
    let extract_msg = || -> Option<String> {
        payload
            .get("detail")
            .and_then(|v| v.as_str())
            .or_else(|| payload.get("error").and_then(|v| v.as_str()))
            .or_else(|| payload.get("message").and_then(|v| v.as_str()))
            .or_else(|| payload.get("summary").and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    };

    if status == 402 {
        return ChatFileUploadResult {
            ok: false,
            status: 402,
            payment_required: true,
            items: Vec::new(),
            rejected: Vec::new(),
            error: Some(
                extract_msg().unwrap_or_else(|| {
                    "File Reader subscription required (HTTP 402)".to_string()
                }),
            ),
        };
    }

    if !(200..300).contains(&status) {
        return ChatFileUploadResult {
            ok: false,
            status,
            payment_required: false,
            items: Vec::new(),
            rejected: Vec::new(),
            error: Some(extract_msg().unwrap_or_else(|| format!("Gateway HTTP {}", status))),
        };
    }

    let ext_status = payload.get("status").and_then(|v| v.as_str());
    let data = payload.get("data").unwrap_or(payload);

    let mut items = Vec::new();
    if let Some(arr) = data
        .get("items")
        .or_else(|| data.get("received"))
        .and_then(|v| v.as_array())
    {
        for el in arr {
            if let Some(fid) = el
                .get("file_id")
                .or_else(|| el.get("id"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let item_name = el
                    .get("name")
                    .or_else(|| el.get("filename"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(fallback_name)
                    .to_string();
                let mime = el
                    .get("mime_type")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .or_else(|| fallback_mime.map(String::from));
                let sz = el.get("size").and_then(|v| v.as_u64()).or(fallback_size);
                items.push(ChatUploadedAttachment {
                    file_id: fid.to_string(),
                    name: item_name,
                    mime_type: mime,
                    size: sz,
                });
            }
        }
    }

    let rejected: Vec<Value> = data
        .get("rejected")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let rejected_reason = rejected.first().and_then(|r| {
        r.get("reason")
            .or_else(|| r.get("message"))
            .or_else(|| r.get("error"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    });

    let ok = ext_status.map(|s| s == "success").unwrap_or(true)
        && !items.is_empty()
        && rejected.is_empty();

    let error = if ok {
        None
    } else {
        rejected_reason
            .or_else(extract_msg)
            .or_else(|| Some("File upload rejected by File Reader".to_string()))
    };

    ChatFileUploadResult {
        ok,
        status,
        payment_required: false,
        items,
        rejected,
        error,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_upload_file(
    name: String,
    mime_type: Option<String>,
    size: u64,
    data_base64: String,
    gateway_url: Option<String>,
) -> Result<ChatFileUploadResult, String> {
    if data_base64.len() > 38 * 1024 * 1024 {
        return Ok(ChatFileUploadResult {
            ok: false,
            status: 413,
            payment_required: false,
            items: Vec::new(),
            rejected: vec![json!({ "name": name, "reason": "File exceeds 29 MB upload limit" })],
            error: Some("File exceeds 29 MB upload limit".to_string()),
        });
    }

    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let mime = mime_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream");
    let body = build_file_reader_receive_payload(&user_id, &name, mime, size, &data_base64);

    let resp = send_authed_raw(&gw, || {
        let client = proxy_http_client()?;
        let url = format!("{}/v1/extensions/file-reader/call", gw);
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to upload file {}: {}", name, e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    Ok(parse_file_reader_receive_response(
        status,
        &payload,
        &name,
        Some(mime),
        Some(size),
    ))
}

// ---------------------------------------------------------------------------
// Orchestra Rooms (team-work-spec-v2 §12.13.1 — human footer button only)
//
// Security invariant: open / join / leave / order mutations are ONLY invoked
// by direct human clicks in the desktop footer UI. They are NEVER exposed as
// tools to the embedded agent in agent.rs.
// ---------------------------------------------------------------------------

pub const ORCHESTRA_ROOM_OPS: &[&str] = &["open", "join", "leave", "order"];
pub const ORCHESTRA_ROOM_ROLES: &[&str] = &["master", "leads", "checks", "helps"];

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraRoomActRequest {
    pub op: String,
    pub room: String,
    pub version: u64,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub board: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub order: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraRoomsHttpResult {
    pub status: u16,
    pub ok: bool,
    pub version: u64,
    pub rooms: Vec<Value>,
    pub conflict: bool,
    pub error: Option<String>,
    pub detail: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraSessionRoomsHttpResult {
    pub status: u16,
    pub ok: bool,
    pub version: u64,
    #[serde(rename = "in")]
    pub in_rooms: Vec<Value>,
    pub error: Option<String>,
    pub detail: Option<Value>,
}

fn extract_gateway_error_detail(status: u16, body: &Value) -> (String, Option<Value>) {
    let detail_val = body.get("detail").cloned();
    if let Some(d) = body.get("detail") {
        if let Some(s) = d.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            return (s.to_string(), detail_val);
        }
        if let Some(obj) = d.as_object() {
            if let Some(m) = obj
                .get("message")
                .or_else(|| obj.get("error"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return (m.to_string(), detail_val);
            }
        }
    }
    if let Some(err) = body
        .get("error")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return (err.to_string(), detail_val);
    }
    let fallback = match status {
        502 => "kernel did not respond (502)".to_string(),
        403 => "a role is given with the user's own sign-in only (403)".to_string(),
        _ => format!("HTTP {}", status),
    };
    (fallback, detail_val)
}

pub fn build_orchestra_room_act_payload(req: &OrchestraRoomActRequest) -> Result<Value, String> {
    let op = req.op.trim();
    if !ORCHESTRA_ROOM_OPS.contains(&op) {
        return Err(format!("Unsupported orchestra room op: {}", op));
    }
    let room = req.room.trim();
    validate_safe_id(room, "room")?;

    let mut body = json!({
        "op": op,
        "room": room,
        "version": req.version,
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(ref name) = req.name {
            obj.insert("name".to_string(), Value::String(name.clone()));
        }
        if let Some(ref goal) = req.goal {
            obj.insert("goal".to_string(), Value::String(goal.clone()));
        }
        if let Some(ref board) = req.board {
            obj.insert("board".to_string(), Value::String(board.clone()));
        }
        if let Some(ref session) = req.session {
            let sid = session.trim();
            if !sid.is_empty() {
                validate_safe_id(sid, "session")?;
                obj.insert("session".to_string(), Value::String(sid.to_string()));
            }
        }
        if let Some(ref role) = req.role {
            let r = role.trim();
            if !ORCHESTRA_ROOM_ROLES.contains(&r) {
                return Err(format!("Unsupported orchestra role: {}", r));
            }
            obj.insert("role".to_string(), Value::String(r.to_string()));
        }
        if let Some(ref order) = req.order {
            obj.insert(
                "order".to_string(),
                Value::Array(order.iter().cloned().map(Value::String).collect()),
            );
        }
    }
    Ok(body)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_orchestra_rooms(
    gateway_url: Option<String>,
) -> Result<OrchestraRoomsHttpResult, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents/rooms", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/rooms: {}", e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let rooms = val
            .get("rooms")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            rooms,
            conflict: false,
            error: None,
            detail: None,
        });
    }
    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        rooms: Vec::new(),
        conflict: false,
        error: Some(msg),
        detail,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_orchestra_session_rooms(
    session_id: String,
    gateway_url: Option<String>,
) -> Result<OrchestraSessionRoomsHttpResult, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Ok(OrchestraSessionRoomsHttpResult {
            status: 200,
            ok: true,
            version: 0,
            in_rooms: Vec::new(),
            error: None,
            detail: None,
        });
    }
    validate_safe_id(sid, "session_id")?;
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents/rooms/of/{}", gw, sid);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/rooms/of/{}: {}", sid, e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let in_rooms = val
            .get("in")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraSessionRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            in_rooms,
            error: None,
            detail: None,
        });
    }
    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraSessionRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        in_rooms: Vec::new(),
        error: Some(msg),
        detail,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn act_orchestra_room(
    request: OrchestraRoomActRequest,
    gateway_url: Option<String>,
) -> Result<OrchestraRoomsHttpResult, String> {
    let body = build_orchestra_room_act_payload(&request)?;
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/agents/rooms/act", gw);
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to call /v1/agents/rooms/act: {}", e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let rooms = val
            .get("rooms")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            rooms,
            conflict: false,
            error: None,
            detail: None,
        });
    }

    if status == 409 {
        let detail_obj = val.get("detail").unwrap_or(&val);
        let version = detail_obj
            .get("version")
            .or_else(|| val.get("version"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let rooms = detail_obj
            .get("rooms")
            .or_else(|| val.get("rooms"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let (msg, detail) = extract_gateway_error_detail(status, &val);
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: false,
            version,
            rooms,
            conflict: true,
            error: Some(msg),
            detail,
        });
    }

    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        rooms: Vec::new(),
        conflict: false,
        error: Some(msg),
        detail,
    })
}


#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_status(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/connectors/telegram/status", gw);
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to check Telegram status: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} checking Telegram status: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_link(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/connectors/telegram/link", gw);
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to create Telegram link: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} creating Telegram link: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_unlink(gateway_url: Option<String>) -> Result<Value, String> {
    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/connectors/telegram/unlink", gw);
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to unlink Telegram: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} unlinking Telegram: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_group_conversations_into_rooms() {
        let convs = vec![
            ConversationSummary {
                id: "c1".into(),
                title: "Webbee Desktop".into(),
                room_id: Some("r_eng".into()),
                room_name: Some("Engineering".into()),
                surface: Some("panel".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(12),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c2".into(),
                title: "CLI Session".into(),
                room_id: None,
                room_name: None,
                surface: Some("terminal".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(4),
                unread: Some(true),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c3".into(),
                title: "Desktop Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("desktop".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(2),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c4".into(),
                title: "iPhone Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("ios-phone".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(3),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c5".into(),
                title: "Nightly Cron".into(),
                room_id: None,
                room_name: None,
                surface: Some("background".into()),
                kind: Some("automation".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(1),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c6".into(),
                title: "Android Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("android-phone".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(2),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "mcp-user-a1b2".into(),
                title: "MCP Worker".into(),
                room_id: None,
                room_name: None,
                surface: Some("mcp".into()),
                kind: Some("mcp".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(5),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
        ];
        let rooms = group_conversations_into_rooms(convs);
        assert_eq!(rooms.len(), 7);
        assert!(rooms.iter().any(|r| r.name == "Engineering" && r.kind == "room" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Terminal" && r.kind == "terminal" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Desktop" && r.kind == "desktop" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "channel:ios" && r.name == "iOS" && r.kind == "ios" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "channel:mobile" && r.name == "Android" && r.kind == "mobile" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "room_agents" && r.name == "Agents" && r.kind == "agents" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Automations" && r.kind == "automation" && r.conversation_count == 1));

        // Verify parse_conversation falls back from JSON null `surface` to `primary_surface`
        let parsed = parse_conversation(&json!({
            "id": "conv_ios",
            "title": "Mobile Thread",
            "surface": null,
            "primary_surface": "ios-phone",
            "kind": "chat"
        }))
        .expect("should parse conversation with null surface");
        assert_eq!(parsed.surface.as_deref(), Some("ios-phone"));
        assert_eq!(parsed.kind.as_deref(), Some("chat"));
    }

    #[test]
    fn test_resolve_voice_speak_urls_routes_live_with_fallback() {
        let (primary, fb) = resolve_voice_speak_urls("https://auth.imperal.io/", Some("live"));
        assert_eq!(primary, "https://auth.imperal.io/v1/voice/speak/live");
        assert_eq!(fb.as_deref(), Some("https://auth.imperal.io/v1/voice/speak"));

        let (std_url, std_fb) = resolve_voice_speak_urls("https://auth.imperal.io", Some("standard"));
        assert_eq!(std_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(std_fb, None);

        let (def_url, def_fb) = resolve_voice_speak_urls("https://auth.imperal.io", None);
        assert_eq!(def_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(def_fb, None);
    }

    #[test]
    fn test_validate_safe_id_and_chat_payload() {
        assert!(validate_safe_id("conv_abc-123", "conversation_id").is_ok());
        assert!(validate_safe_id("", "conversation_id").is_err());
        assert!(validate_safe_id("../etc/passwd", "conversation_id").is_err());
        assert!(validate_safe_id("abc?x=1", "conversation_id").is_err());

        let create_payload = build_desktop_create_conversation_payload("Desktop Room");
        let create_obj = create_payload
            .as_object()
            .expect("create conversation payload must be JSON object");
        let mut create_keys: Vec<&str> = create_obj.keys().map(|k| k.as_str()).collect();
        create_keys.sort();
        assert_eq!(create_keys, vec!["primary_surface", "title"]);
        assert_eq!(
            create_obj.get("primary_surface").and_then(|v| v.as_str()),
            Some("desktop")
        );
        assert_eq!(
            create_obj.get("title").and_then(|v| v.as_str()),
            Some("Desktop Room")
        );

        let payload = build_desktop_chat_send_payload(
            "Привет",
            Some("conv_42"),
            None,
            None,
        );
        assert_eq!(payload.get("surface").and_then(|v| v.as_str()), Some("desktop"));
        assert_eq!(
            payload.get("conversation_id").and_then(|v| v.as_str()),
            Some("conv_42")
        );
        assert_eq!(payload.get("text").and_then(|v| v.as_str()), Some("Привет"));

        assert!(is_valid_sse_after("0-0"));
        assert!(is_valid_sse_after("1764556000123-0"));
        assert!(!is_valid_sse_after(""));
        assert!(!is_valid_sse_after("abc-0"));
        assert!(!is_valid_sse_after("0-0-1"));
    }

    /// Live integration check against production gateway for the three desktop contracts:
    /// (1) POST /v1/conversations with strictly {title, primary_surface: "desktop"} does not shift active panel conversation_id;
    /// (2) POST /v1/chat/send with surface="desktop" & conversation_id + GET /v1/chat/turn/{id}/stream?after=0-0 (timings, event sequence, verbatim done data.content, self-closing EOF);
    /// (3) Extra field on POST /v1/conversations -> 422; nonexistent conversation_id on POST /v1/chat/send -> 404;
    /// Cleanup: deletes the test conversation afterwards.
    /// Run via: cargo test --manifest-path src-tauri/Cargo.toml live_desktop_chat_smoke_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_desktop_chat_smoke_check() {
        let extract_cid = |val: &Value| -> Option<String> {
            val.get("conversation_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    val.get("messages")
                        .and_then(|m| m.as_array())
                        .and_then(|a| a.last())
                        .and_then(|m| m.get("conversation_id"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                })
        };

        // (1) Before creating desktop conversation: read active panel conversation_id
        let before = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages before failed");
        let before_cid = extract_cid(&before);
        println!("CHECK_1_BEFORE_ACTIVE_CID={:?}", before_cid);

        let (create_status, conv) = create_conversation_with_status(
            "Desktop Surface Live Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations failed");
        println!("CHECK_1_CREATE_STATUS={} CONV_ID={}", create_status, conv.id);

        let after_create = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages after create failed");
        let after_create_cid = extract_cid(&after_create);
        println!(
            "CHECK_1_AFTER_CREATE_ACTIVE_CID={:?} UNCHANGED={}",
            after_create_cid,
            before_cid == after_create_cid
        );

        // (2) Send turn into the created desktop conversation and stream via /stream
        let t0 = std::time::Instant::now();
        let send_res = chat_send_message(
            "где я сейчас с тобой разговариваю?".to_string(),
            Some(conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send failed");
        println!(
            "CHECK_2_SEND_STATUS={} OK={} SURFACE={:?} MSG_ID={:?} ASSISTANT_MSG_ID={:?} WF_ID={:?} ERR={:?}",
            send_res.status,
            send_res.ok,
            send_res.surface,
            send_res.message_id,
            send_res.assistant_message_id,
            send_res.workflow_id,
            send_res.error
        );

        let gw = resolve_gateway_url(None).await;

        let sse_report = if let Some(assistant_id) = send_res.assistant_message_id.clone() {
            tokio::time::timeout(
                Duration::from_secs(120),
                consume_chat_turn_sse(&gw, &assistant_id, Some("0-0"), |_| {}),
            )
            .await
            .expect("SSE stream timed out before self-closing")
            .expect("SSE stream failed")
        } else {
            let _ = delete_conversation(conv.id.clone(), None).await;
            panic!("send failed or missing assistant_message_id: {:?}", send_res.error);
        };

        let total_s = t0.elapsed().as_secs_f64();
        let event_types: Vec<String> = sse_report.frames.iter().map(|f| f.event.clone()).collect();
        let done_content: Option<String> = sse_report
            .frames
            .iter()
            .find(|f| f.event == "done")
            .and_then(|f| f.data.get("content"))
            .and_then(|v| v.as_str())
            .map(String::from);

        let mut keys_by_type: std::collections::BTreeMap<String, Vec<String>> =
            std::collections::BTreeMap::new();
        for f in &sse_report.frames {
            if let Some(obj) = f.data.as_object() {
                let mut keys: Vec<String> = obj.keys().cloned().collect();
                keys.sort();
                keys_by_type.entry(f.event.clone()).or_insert(keys);
            }
        }
        println!(
            "CHECK_2_SSE_STATUS={} CLOSED_BY_EOF={} REOPENED={} LAST_ID={} FIRST_STATUS_MS={:?} FIRST_TOKEN_MS={:?} TOTAL_S={:.2}",
            sse_report.status,
            sse_report.closed_by_eof,
            sse_report.reopened_count,
            sse_report.last_id,
            sse_report.first_status_ms,
            sse_report.first_token_ms,
            total_s
        );
        println!("CHECK_2_SSE_EVENT_SEQUENCE={:?}", event_types);
        println!("CHECK_2_SSE_DATA_KEYS_BY_TYPE={:?}", keys_by_type);
        println!(
            "CHECK_2_DONE_DATA_CONTENT_BEGIN\n{}\nCHECK_2_DONE_DATA_CONTENT_END",
            done_content.as_deref().unwrap_or("<missing>")
        );

        let after_send = chat_get_messages(Some(5), None)
            .await
            .expect("GET /v1/chat/messages after send failed");
        let after_send_cid = extract_cid(&after_send);
        let leaked = after_send
            .to_string()
            .contains("где я сейчас с тобой разговариваю?");
        println!(
            "CHECK_2_AFTER_SEND_ACTIVE_CID={:?} UNCHANGED={} LEAKED_IN_PANEL={}",
            after_send_cid,
            before_cid == after_send_cid,
            leaked
        );

        // (2b) Send a second turn in a fresh desktop conversation and poll /live with string cursor
        let live_conv = create_conversation(
            "Desktop Gateway /live Cursor Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations for /live check failed");
        let live_send_res = chat_send_message(
            "Проверь коротко: где я сейчас с тобой разговариваю и какие ещё поверхности у нас общие?".to_string(),
            Some(live_conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send for /live check failed");
        let live_asst_id = match live_send_res.assistant_message_id.clone() {
            Some(id) => id,
            None => {
                let _ = delete_conversation(live_conv.id.clone(), None).await;
                let _ = delete_conversation(conv.id.clone(), None).await;
                panic!(
                    "/live check send failed or missing assistant_message_id: {:?}",
                    live_send_res.error
                );
            }
        };
        let mut live_cursor = "0-0".to_string();
        let mut live_done = false;
        let mut live_polls: u32 = 0;
        let mut live_cursors_seen: Vec<String> = Vec::new();
        let mut live_deltas: Vec<String> = Vec::new();
        let mut live_final_text = String::new();
        for i in 1..=120 {
            let poll = chat_poll_turn_live(
                live_asst_id.clone(),
                Some(live_cursor.clone()),
                None,
            )
            .await
            .expect("GET /v1/chat/turn/{id}/live failed");
            live_polls = i;
            let next_cursor = poll
                .get("cursor")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let delta = poll
                .get("delta")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let done = poll.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
            let cursor_changed = !next_cursor.is_empty()
                && is_valid_sse_after(&next_cursor)
                && live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str());
            if cursor_changed || done || !delta.is_empty() {
                println!("CHECK_2B_LIVE_POLL i={} {}", i, poll);
            }
            if !next_cursor.is_empty() && is_valid_sse_after(&next_cursor) {
                if live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str()) {
                    live_cursors_seen.push(next_cursor.clone());
                }
                live_cursor = next_cursor;
            }
            if !delta.is_empty() {
                live_deltas.push(delta);
            }
            if let Some(txt) = poll
                .get("text")
                .or_else(|| poll.get("content"))
                .and_then(|v| v.as_str())
            {
                if !txt.is_empty() {
                    live_final_text = txt.to_string();
                }
            }
            if done {
                live_done = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if live_final_text.is_empty() {
            if let Ok(msgs) =
                get_conversation_messages(live_conv.id.clone(), None, Some(20), None, None, None).await
            {
                if let Some(asst_msg) = msgs
                    .iter()
                    .rev()
                    .find(|m| m.role == "assistant" && !m.content.trim().is_empty())
                {
                    live_final_text = asst_msg.content.clone();
                }
            }
        }
        let live_delete_res = delete_conversation(live_conv.id.clone(), None).await;
        println!(
            "CLEANUP_LIVE_CONV_ID={} RESULT={:?}",
            live_conv.id, live_delete_res
        );
        let live_accumulated = live_deltas.concat();
        let mut repeated_nonempty_deltas = 0usize;
        for pair in live_deltas.windows(2) {
            if pair[0] == pair[1] && pair[0].len() >= 4 {
                repeated_nonempty_deltas += 1;
            }
        }
        println!(
            "CHECK_2B_LIVE_ASST_ID={} POLLS={} DONE={} CURSORS_COUNT={} REPEATED_DELTAS={} LAST_CURSOR={}",
            live_asst_id,
            live_polls,
            live_done,
            live_cursors_seen.len(),
            repeated_nonempty_deltas,
            live_cursor
        );
        println!("CHECK_2B_LIVE_CURSORS={:?}", live_cursors_seen);
        println!(
            "CHECK_2B_LIVE_ACCUMULATED_BEGIN\n{}\nCHECK_2B_LIVE_ACCUMULATED_END",
            live_accumulated
        );
        println!(
            "CHECK_2B_LIVE_FINAL_TEXT_BEGIN\n{}\nCHECK_2B_LIVE_FINAL_TEXT_END",
            live_final_text
        );

        // (3a) Extra field on POST /v1/conversations -> 422
        let extra_field_resp = send_authed_raw(&gw, || {
            let client = http_client()?;
            Ok(client
                .post(format!("{}/v1/conversations", gw))
                .json(&json!({
                    "title": "Desktop Extra Field Check",
                    "primary_surface": "desktop",
                    "surface": "desktop"
                })))
        })
        .await
        .expect("POST /v1/conversations extra-field request error");
        let extra_field_status = extra_field_resp.status().as_u16();
        let extra_field_body = extra_field_resp.text().await.unwrap_or_default();
        println!(
            "CHECK_3A_EXTRA_FIELD_STATUS={} BODY={}",
            extra_field_status,
            extra_field_body.chars().take(240).collect::<String>()
        );

        // (3b) Nonexistent conversation_id on POST /v1/chat/send -> 404
        let missing_res = chat_send_message(
            "test missing conv".to_string(),
            Some("conv_does_not_exist_99999999".to_string()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("404 test request error");
        println!(
            "CHECK_3B_MISSING_CONV_STATUS={} OK={} ERR={:?}",
            missing_res.status, missing_res.ok, missing_res.error
        );

        // Cleanup: always delete the temporary test conversation
        let delete_res = delete_conversation(conv.id.clone(), None).await;
        println!(
            "CLEANUP_DELETE_CONV_ID={} RESULT={:?}",
            conv.id, delete_res
        );

        assert_eq!(create_status, 200, "expected 200 from POST /v1/conversations");
        assert_eq!(
            before_cid, after_create_cid,
            "active panel conversation_id shifted after POST /v1/conversations!"
        );
        assert!(send_res.ok, "POST /v1/chat/send failed: {:?}", send_res.error);
        assert_eq!(
            before_cid, after_send_cid,
            "active panel conversation_id shifted after POST /v1/chat/send!"
        );
        assert!(!leaked, "desktop message leaked into active panel conversation!");
        assert_eq!(sse_report.status, 200, "expected HTTP 200 from /stream");
        assert!(
            sse_report.closed_by_eof,
            "SSE stream did not close itself after done"
        );
        assert!(
            done_content.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            "missing non-empty data.content in done event"
        );
        assert!(live_done, "/live polling did not reach done=true");
        assert!(
            !live_cursors_seen.is_empty(),
            "/live polling returned no valid <ms>-<seq> string cursors"
        );
        assert_eq!(
            repeated_nonempty_deltas, 0,
            "/live polling repeated identical multi-char delta instead of advancing cursor"
        );
        assert!(
            !live_accumulated.is_empty() || !live_final_text.is_empty(),
            "/live polling returned empty response content"
        );
        assert_eq!(
            extra_field_status, 422,
            "expected HTTP 422 for extra field on POST /v1/conversations"
        );
        assert_eq!(
            missing_res.status, 404,
            "expected HTTP 404 for nonexistent conversation_id on POST /v1/chat/send"
        );
        assert!(
            matches!(delete_res, Ok(true)),
            "failed to delete temporary test conversation"
        );
    }

    fn crc32_ieee(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn adler32(data: &[u8]) -> u32 {
        let mut s1: u32 = 1;
        let mut s2: u32 = 0;
        for &b in data {
            s1 = (s1 + b as u32) % 65521;
            s2 = (s2 + s1) % 65521;
        }
        (s2 << 16) | s1
    }

    fn png_chunk(chunk_type: &[u8; 4], payload: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(payload);
        let mut crc_input = Vec::with_capacity(4 + payload.len());
        crc_input.extend_from_slice(chunk_type);
        crc_input.extend_from_slice(payload);
        out.extend_from_slice(&crc32_ieee(&crc_input).to_be_bytes());
    }

    fn make_two_color_png(width: u32, height: u32) -> Vec<u8> {
        let mut raw = Vec::with_capacity((height as usize) * (1 + (width as usize) * 3));
        for y in 0..height {
            raw.push(0); // filter type 0 (None)
            let (r, g, b) = if y < height / 2 { (255u8, 0u8, 0u8) } else { (0u8, 0u8, 255u8) };
            for _ in 0..width {
                raw.push(r);
                raw.push(g);
                raw.push(b);
            }
        }
        // Zlib wrapper with uncompressed DEFLATE stored block (fits in <= 65535 bytes)
        assert!(raw.len() <= 65535);
        let mut zlib = Vec::with_capacity(raw.len() + 11);
        zlib.push(0x78);
        zlib.push(0x01);
        zlib.push(0x01); // BFINAL=1, BTYPE=00 (no compression)
        let len = raw.len() as u16;
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw);
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

        let mut png = Vec::new();
        png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.push(8); // bit depth
        ihdr.push(2); // color type 2 = Truecolor RGB
        ihdr.push(0);
        ihdr.push(0);
        ihdr.push(0);
        png_chunk(b"IHDR", &ihdr, &mut png);
        png_chunk(b"IDAT", &zlib, &mut png);
        png_chunk(b"IEND", &[], &mut png);
        png
    }

    #[test]
    fn test_file_reader_payload_and_response_parsing() {
        let req = build_file_reader_receive_payload(
            "imp_u_123",
            "notes.txt",
            "text/plain",
            12,
            "aGVsbG8=",
        );
        assert_eq!(req.get("user_id").and_then(|v| v.as_str()), Some("imp_u_123"));
        assert_eq!(req.get("function").and_then(|v| v.as_str()), Some("receive_files"));
        let files = req
            .get("params")
            .and_then(|p| p.get("files"))
            .and_then(|f| f.as_array())
            .expect("params.files array");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].get("name").and_then(|v| v.as_str()), Some("notes.txt"));

        let ok_res = parse_file_reader_receive_response(
            200,
            &json!({
                "status": "success",
                "data": {
                    "items": [{ "file_id": "file_abc", "name": "notes.txt", "mime_type": "text/plain", "size": 12 }],
                    "rejected": []
                }
            }),
            "notes.txt",
            Some("text/plain"),
            Some(12),
        );
        assert!(ok_res.ok);
        assert!(!ok_res.payment_required);
        assert_eq!(ok_res.items.len(), 1);
        assert_eq!(ok_res.items[0].file_id, "file_abc");

        let res_402 = parse_file_reader_receive_response(
            402,
            &json!({ "detail": "Subscription required" }),
            "notes.txt",
            Some("text/plain"),
            Some(12),
        );
        assert!(!res_402.ok);
        assert!(res_402.payment_required);
        assert_eq!(res_402.status, 402);

        let rej_res = parse_file_reader_receive_response(
            200,
            &json!({
                "status": "success",
                "data": {
                    "items": [],
                    "rejected": [{ "name": "bad.exe", "reason": "Blocked extension" }]
                }
            }),
            "bad.exe",
            Some("application/octet-stream"),
            Some(4),
        );
        assert!(!rej_res.ok);
        assert_eq!(rej_res.error.as_deref(), Some("Blocked extension"));

        let send_with_att = build_desktop_chat_send_payload(
            "Check attachment",
            Some("conv_1"),
            None,
            Some(json!([{ "file_id": "file_abc", "name": "notes.txt" }])),
        );
        assert_eq!(
            send_with_att
                .get("attachments")
                .and_then(|a| a.as_array())
                .map(|a| a.len()),
            Some(1)
        );
    }

    /// Live integration check for #7 file upload & chat attachments against production gateway:
    /// (1) Uploads a real text file via POST /v1/extensions/file-reader/call (receive_files);
    /// (2) Uploads a real 32x32 red/blue PNG image via POST /v1/extensions/file-reader/call (receive_files);
    /// (3) Sends POST /v1/chat/send with attachments=[{file_id, name}, ...] and streams /stream;
    /// (4) Verifies assistant response references the content of the text file and image;
    /// Cleanup: deletes the temporary test conversation afterwards.
    /// Run via: cargo test --manifest-path src-tauri/Cargo.toml --lib live_desktop_file_upload_smoke_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_desktop_file_upload_smoke_check() {
        let txt_content = b"WEBBEE_DESKTOP_TOKEN=BEE-7492-DELTA\nProject: Webbee Desktop Attachment Smoke Check\n";
        let txt_b64 = b64_encode(txt_content);
        let txt_upload = chat_upload_file(
            "desktop-smoke-note.txt".to_string(),
            Some("text/plain".to_string()),
            txt_content.len() as u64,
            txt_b64,
            None,
        )
        .await
        .expect("chat_upload_file for text failed");
        println!("UPLOAD_TXT_RES={:?}", txt_upload);

        let png_bytes = make_two_color_png(32, 32);
        let png_b64 = b64_encode(&png_bytes);
        let png_upload = chat_upload_file(
            "desktop-smoke-colors.png".to_string(),
            Some("image/png".to_string()),
            png_bytes.len() as u64,
            png_b64,
            None,
        )
        .await
        .expect("chat_upload_file for png failed");
        println!("UPLOAD_PNG_RES={:?}", png_upload);

        assert!(
            txt_upload.ok && !txt_upload.items.is_empty(),
            "text upload failed: {:?}",
            txt_upload
        );
        assert!(
            png_upload.ok && !png_upload.items.is_empty(),
            "png upload failed: {:?}",
            png_upload
        );

        let conv = create_conversation(
            "Desktop #7 File Upload Smoke Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations failed");
        println!("CREATED_CONV_ID={}", conv.id);

        let attachments = json!([
            {
                "file_id": txt_upload.items[0].file_id,
                "name": txt_upload.items[0].name,
            },
            {
                "file_id": png_upload.items[0].file_id,
                "name": png_upload.items[0].name,
            }
        ]);

        let send_res = chat_send_message(
            "Read both attached files carefully. Reply with the exact WEBBEE_DESKTOP_TOKEN from desktop-smoke-note.txt and name the two colors visible in desktop-smoke-colors.png.".to_string(),
            Some(conv.id.clone()),
            None,
            Some(attachments),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send with attachments failed");
        println!("SEND_RES={:?}", send_res);

        let gw = resolve_gateway_url(None).await;

        let sse_res = if let Some(asst_id) = send_res.assistant_message_id.clone() {
            tokio::time::timeout(
                Duration::from_secs(120),
                consume_chat_turn_sse(&gw, &asst_id, Some("0-0"), |_| {}),
            )
            .await
            .expect("SSE stream timed out")
            .expect("SSE stream error")
        } else {
            let _ = delete_conversation(conv.id.clone(), None).await;
            panic!("missing assistant_message_id: {:?}", send_res.error);
        };

        let done_content = sse_res
            .frames
            .iter()
            .find(|f| f.event == "done")
            .and_then(|f| f.data.get("content"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        println!(
            "SSE_STATUS={} CLOSED_BY_EOF={} LAST_ID={}",
            sse_res.status, sse_res.closed_by_eof, sse_res.last_id
        );
        println!("DONE_CONTENT_BEGIN\n{}\nDONE_CONTENT_END", done_content);

        let delete_res = delete_conversation(conv.id.clone(), None).await;
        println!("CLEANUP_CONV_ID={} RESULT={:?}", conv.id, delete_res);

        assert!(send_res.ok, "POST /v1/chat/send failed: {:?}", send_res.error);
        assert_eq!(sse_res.status, 200, "expected HTTP 200 on /stream");
        assert!(sse_res.closed_by_eof, "SSE stream did not close after done");
        assert!(
            done_content.contains("BEE-7492-DELTA"),
            "assistant response did not cite WEBBEE_DESKTOP_TOKEN from uploaded text file: {}",
            done_content
        );
        let lower = done_content.to_lowercase();
        let mentions_red = lower.contains("red") || lower.contains("красн");
        let mentions_blue = lower.contains("blue") || lower.contains("син");
        assert!(
            mentions_red && mentions_blue,
            "assistant response did not identify red & blue colors in uploaded PNG: {}",
            done_content
        );
        assert!(matches!(delete_res, Ok(true)), "cleanup delete_conversation failed");
    }

    #[test]
    fn voice_reply_pref_body_uses_canonical_gateway_mode_contract() {
        let always_body = build_voice_reply_pref_body("always");
        assert_eq!(always_body["mode"], json!("always"));
        assert!(always_body.get("reply_mode").is_none(), "legacy reply_mode key must not be sent");
        assert!(always_body.get("voice").is_none(), "PUT /v1/voice/reply-pref only accepts {{ mode }}");

        let when_spoken_body = build_voice_reply_pref_body("when_spoken");
        assert_eq!(when_spoken_body["mode"], json!("when_spoken"));
        assert!(when_spoken_body.get("voice").is_none());

        let off_body = build_voice_reply_pref_body("  OFF ");
        assert_eq!(off_body["mode"], json!("off"));
        assert!(off_body.get("reply_mode").is_none());

        let on_explicit = build_voice_reply_pref_body("on");
        assert_eq!(on_explicit["mode"], json!("on"));

        let fallback_body = build_voice_reply_pref_body("unknown");
        assert_eq!(fallback_body["mode"], json!("on"));
    }

    #[test]
    fn resolve_channel_b_event_name_parses_unnamed_terminal_events_frames() {
        for kind in [
            "text_delta",
            "thinking_delta",
            "step",
            "tool_use",
            "tool_result",
            "turn_done",
            "done",
            "guide",
            "status",
            "error",
            "user",
            "access_revoked",
            "session_revoked",
            "stream_revoked",
        ] {
            let payload = json!({ "type": kind, "delta": "hi" });
            assert_eq!(resolve_channel_b_event_name(None, &payload), kind);
            assert_eq!(resolve_channel_b_event_name(Some("message"), &payload), kind);
            assert_eq!(resolve_channel_b_event_name(Some("  "), &payload), kind);
        }
        let explicit = json!({ "type": "text_delta" });
        assert_eq!(
            resolve_channel_b_event_name(Some("user_message"), &explicit),
            "user_message"
        );
        assert_eq!(
            resolve_channel_b_event_name(None, &json!({ "text": "plain" })),
            "message"
        );
    }
}
