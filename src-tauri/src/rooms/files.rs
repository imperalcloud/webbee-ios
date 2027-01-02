// Webbee Mobile — Chat file uploads via File Reader extension.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::gateway::{
    b64_decode, http_client, proxy_http_client, resolve_gateway_url, send_authed_raw,
};
use crate::keychain;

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

pub(super) async fn resolve_user_id_for_gateway(gw: &str) -> Result<String, String> {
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
