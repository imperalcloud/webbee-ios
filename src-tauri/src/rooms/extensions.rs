// Webbee Mobile — Cloud settings, automations, marketplace, extensions & Telegram connector commands.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::gateway::{
    http_client, resolve_gateway_url, send_authed_opt, send_authed_raw,
};

use super::files::resolve_user_id_for_gateway;
use super::models::validate_safe_id;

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
pub async fn get_extension_view_spec(
    app_id: String,
    slot: Option<String>,
    if_none_match: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&app_id, "app_id")?;
    let clean_slot = slot
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_etag = if_none_match
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let resp = send_authed_opt(gateway_url.as_deref(), |gw| {
        let client = http_client()?;
        let url = format!("{}/v1/extensions/{}/view-spec", gw, app_id);
        let mut req = client.get(&url).header("Accept", "application/json");
        if let Some(ref s) = clean_slot {
            req = req.query(&[("slot", s.as_str())]);
        }
        if let Some(ref tag) = clean_etag {
            req = req.header("If-None-Match", tag.as_str());
        }
        Ok(req)
    })
    .await
    .map_err(|e| format!("Failed to fetch view-spec for {}: {}", app_id, e))?;

    let status = resp.status();
    let header_etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(json!({
            "not_modified": true,
            "app_id": app_id,
            "etag": header_etag.or(clean_etag).unwrap_or_default(),
        }));
    }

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
            Some(msg) => format!("Gateway HTTP {} fetching view-spec for {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} fetching view-spec for {}", status, app_id),
        });
    }

    let mut payload = resp.json::<Value>().await.map_err(|e| e.to_string())?;
    if let Some(obj) = payload.as_object_mut() {
        if !obj.contains_key("etag") || obj.get("etag").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            if let Some(tag) = header_etag {
                obj.insert("etag".to_string(), Value::String(tag));
            }
        }
        obj.insert("not_modified".to_string(), Value::Bool(false));
    }
    Ok(payload)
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
