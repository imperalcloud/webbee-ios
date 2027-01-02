// Webbee Mobile — Agents Rooms, Boards & Orchestra Room orchestration commands.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::gateway::{http_client, send_authed_opt};

use super::models::validate_safe_id;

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

pub(super) fn extract_gateway_error_detail(status: u16, body: &Value) -> (String, Option<Value>) {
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

