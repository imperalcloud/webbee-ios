// Webbee Desktop — Native Local File Upload for Chat Drag-and-Drop
// Reads a local file dropped from Finder / OS file manager, enforces the 29 MB
// File Reader limit, detects MIME type from extension, base64-encodes, and
// uploads via `/v1/extensions/file-reader/call` (`receive_files`).

use crate::rooms::{b64_encode, chat_upload_file, ChatFileUploadResult};
use serde_json::json;
use std::fs;
use std::path::Path;

const MAX_LOCAL_FILE_BYTES: u64 = 29 * 1024 * 1024;

pub fn guess_mime_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "pdf" => "application/pdf",
        "txt" | "log" | "env" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "yaml" | "yml" => "application/x-yaml",
        "toml" => "application/toml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "text/javascript",
        "ts" | "tsx" | "jsx" => "text/plain",
        "py" | "rs" | "go" | "java" | "c" | "cpp" | "h" | "sh" | "sql" => "text/plain",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "rtf" => "application/rtf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "webm" => "audio/webm",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_upload_local_file(
    path: String,
    gateway_url: Option<String>,
) -> Result<ChatFileUploadResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".to_string());
    }

    let p = Path::new(trimmed);
    let meta = fs::metadata(p).map_err(|e| format!("Cannot read file metadata: {}", e))?;
    if !meta.is_file() {
        return Err("Only regular files can be attached to chat".to_string());
    }

    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file".to_string());

    let size = meta.len();
    if size > MAX_LOCAL_FILE_BYTES {
        return Ok(ChatFileUploadResult {
            ok: false,
            status: 413,
            payment_required: false,
            items: Vec::new(),
            rejected: vec![json!({ "name": name, "reason": "File exceeds 29 MB upload limit" })],
            error: Some("File exceeds 29 MB upload limit".to_string()),
        });
    }

    let bytes = fs::read(p).map_err(|e| format!("Cannot read file {}: {}", name, e))?;
    let data_base64 = b64_encode(&bytes);
    let mime_type = Some(guess_mime_from_path(p).to_string());

    chat_upload_file(name, mime_type, size, data_base64, gateway_url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_guess_mime_from_path() {
        assert_eq!(guess_mime_from_path(Path::new("/tmp/photo.PNG")), "image/png");
        assert_eq!(guess_mime_from_path(Path::new("/tmp/doc.pdf")), "application/pdf");
        assert_eq!(guess_mime_from_path(Path::new("/tmp/sheet.xlsx")), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        assert_eq!(guess_mime_from_path(Path::new("/tmp/notes.md")), "text/markdown");
        assert_eq!(guess_mime_from_path(Path::new("/tmp/unknown.xyz")), "application/octet-stream");
    }
}
