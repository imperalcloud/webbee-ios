// Webbee Mobile — Rooms & Conversations domain models and parsers.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::canonical_surface;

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

pub(super) fn first_non_empty_str(v: &Value, keys: &[&str]) -> Option<String> {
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

pub(super) fn parse_conversation(v: &Value) -> Option<ConversationSummary> {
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

pub(super) fn parse_chat_project(v: &Value) -> Option<ChatProject> {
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

pub(super) fn runtime_chat_surface() -> &'static str {
    canonical_surface()
}
