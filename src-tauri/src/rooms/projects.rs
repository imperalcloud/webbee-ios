// Webbee Mobile — Chat Projects CRUD commands.

use serde_json::{json, Value};

use crate::gateway::{http_client, send_authed_opt};

use super::models::{
    first_non_empty_str, parse_chat_project, validate_safe_id, ChatProject,
    ChatProjectDeleteResponse, ChatProjectMutationResponse, ChatProjectsListResponse,
};

pub(super) fn is_projects_unsupported_status(status: u16) -> bool {
    matches!(status, 404 | 405 | 501)
}

pub(super) fn extract_chat_project_error_detail(payload: &Value, status: u16) -> String {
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
