//! Webbee Mobile (iOS) — Isolated Data Plane Media Cache (LRU, ETag, SHA-256, Zero-Trust per-user)
//!
//! Architecture invariants (1:1 parity with `webbee-code-desktop` via `imperal-client-core`):
//! - Per-user Zero-Trust directory: `<app_data_dir>/media_cache/u_<sha256_prefix16>/<file_id>.bin` (0700/0600)
//!   protected on iOS with `NSFileProtectionCompleteUntilFirstUserAuthentication` and excluded from iCloud backup.
//! - Metadata + LRU index + disk blob primitives delegated to `imperal-client-core::media_cache`.
//! - Mobile default quota: `512 MB` (configurable via `IMPERAL_MEDIA_CACHE_QUOTA_MB`).
//! - Bounded Data Plane concurrency (`DATA_PLANE_MAX_CONCURRENT = 4`) so media downloads never
//!   starve Control Plane SSE, chat send, Stop, or Consent cards.
//! - Immediate Zero-Trust wipe on logout, account switch, or terminal session revocation.

use crate::gateway::{b64_decode, b64_encode, http_client, resolve_gateway_url, send_authed_raw};
use crate::local_db_v2::{LocalMediaCacheRow, LocalMediaCacheStats};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tokio::sync::Semaphore;

pub use imperal_client_core::media_cache::{
    file_abs_path_in, file_rel_path, is_data_plane_paused, read_blob_in, read_encrypted_blob_in,
    remove_blobs_in, set_data_plane_paused, sha256_hex, user_dir_in, user_dir_name,
    validate_file_id, wipe_user_media_in as wipe_user_in, write_encrypted_blob_atomic_in,
};

pub const DEFAULT_MOBILE_QUOTA_BYTES: u64 = 512 * 1024 * 1024; // 512 MB
pub const MAX_CACHED_FILE_BYTES: u64 = 29 * 1024 * 1024; // 29 MB File Bus cap
pub const DATA_PLANE_MAX_CONCURRENT: usize = 4;
const MEDIA_CACHE_SUBDIR: &str = "media_cache";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static DATA_PLANE_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

fn data_plane_semaphore() -> &'static Semaphore {
    DATA_PLANE_SEMAPHORE.get_or_init(|| Semaphore::new(DATA_PLANE_MAX_CONCURRENT))
}

pub fn active_quota_bytes() -> u64 {
    if let Ok(raw) = std::env::var("IMPERAL_MEDIA_CACHE_QUOTA_MB") {
        if let Ok(mb) = raw.trim().parse::<u64>() {
            if mb >= 16 && mb <= 8192 {
                return mb * 1024 * 1024;
            }
        }
    }
    DEFAULT_MOBILE_QUOTA_BYTES
}

fn default_base_dir() -> Result<PathBuf, String> {
    if let Some(dir) = APP_DATA_DIR.get() {
        return Ok(dir.join(MEDIA_CACHE_SUBDIR));
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        if let Some(dir) = dirs::data_local_dir() {
            return Ok(dir.join("imperal").join(MEDIA_CACHE_SUBDIR));
        }
        return dirs::home_dir()
            .map(|h| {
                h.join("Library")
                    .join("Application Support")
                    .join("imperal")
                    .join(MEDIA_CACHE_SUBDIR)
            })
            .ok_or_else(|| "App data directory unavailable".to_string());
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        dirs::data_local_dir()
            .map(|d| d.join("io.imperal.webbee.ios").join(MEDIA_CACHE_SUBDIR))
            .or_else(|| dirs::home_dir().map(|h| h.join(".imperal-ios").join(MEDIA_CACHE_SUBDIR)))
            .ok_or_else(|| "App data directory unavailable".to_string())
    }
}

fn protect_ios_path(path: &Path) {
    if let Some(s) = path.to_str() {
        let _ = crate::mobile_bridge::ios_protect_local_path(s);
    }
}

/// Atomically writes bytes via `imperal-client-core` and applies iOS NSFileProtection +
/// iCloud backup exclusion on the root, per-user directory, and committed blob.
pub fn write_blob_atomic_in(
    base_dir: &Path,
    user_id: &str,
    file_id: &str,
    bytes: &[u8],
) -> Result<(String, PathBuf), String> {
    let (rel_path, final_path) =
        imperal_client_core::media_cache::write_blob_atomic_in(base_dir, user_id, file_id, bytes)?;
    protect_ios_path(base_dir);
    if let Ok(user_dir) = user_dir_in(base_dir, user_id) {
        protect_ios_path(&user_dir);
    }
    protect_ios_path(&final_path);
    Ok((rel_path, final_path))
}

pub fn wipe_user_sync(user_id: &str) -> Result<bool, String> {
    let Ok(base) = default_base_dir() else {
        return Ok(false);
    };
    wipe_user_in(&base, user_id)
}

pub fn wipe_all_sync() -> Result<usize, String> {
    let Ok(base) = default_base_dir() else {
        return Ok(0);
    };
    if !base.exists() {
        return Ok(0);
    }
    let mut count = 0usize;
    if let Ok(entries) = fs::read_dir(&base) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
                count += 1;
            } else if p.is_file() {
                let _ = fs::remove_file(&p);
                count += 1;
            }
        }
    }
    Ok(count)
}

pub fn enforce_single_active_user_sync(new_user_id: &str) -> Result<usize, String> {
    let Ok(base) = default_base_dir() else {
        return Ok(0);
    };
    if !base.exists() {
        return Ok(0);
    }
    let keep = user_dir_name(new_user_id)?;
    let mut removed = 0usize;
    if let Ok(entries) = fs::read_dir(&base) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name != keep {
                let p = entry.path();
                if p.is_dir() {
                    if fs::remove_dir_all(&p).is_ok() {
                        removed += 1;
                    }
                } else if fs::remove_file(&p).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileBusContentResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub file_id: String,
    pub name: Option<String>,
    pub mime: String,
    pub size: u64,
    pub data_base64: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaCacheStatus {
    pub entry_count: i64,
    pub total_bytes: i64,
    pub quota_bytes: u64,
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaPrefetchSummary {
    pub requested: usize,
    pub cached_hits: usize,
    pub fetched: usize,
    pub skipped_paused: usize,
    pub failed: usize,
}

fn first_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_error_detail(payload: &Value, fallback: String) -> String {
    first_str(payload, &["detail", "error", "message"]).unwrap_or(fallback)
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Downloads a file from Gateway Unified File Bus (`GET /v1/files/{file_id}/content`)
/// with local per-user disk + SQLite LRU caching, SHA-256 verification and ETag `If-None-Match`.
pub async fn fetch_file_content_cached(
    file_id: String,
    gateway_url: Option<String>,
    force_refresh: bool,
) -> Result<FileBusContentResult, String> {
    let fid = validate_file_id(&file_id)?;
    let user_id_opt = crate::local_store::active_user_id();

    let mut cached_row_and_bytes: Option<(LocalMediaCacheRow, Vec<u8>)> = None;
    if let Some(ref uid) = user_id_opt {
        if let Some(row) = crate::local_store::media_cache_get_for_active_user(&fid) {
            let uid_clone = uid.clone();
            let rel_clone = row.local_rel_path.clone();
            let expected_sha = row.sha256.clone();
            let read_res = tokio::task::spawn_blocking(move || {
                let base = default_base_dir()?;
                read_blob_in(&base, &uid_clone, &rel_clone)
            })
            .await
            .map_err(|e| format!("media_cache read task error: {}", e))?;

            if let Ok(Some(bytes)) = read_res {
                let integrity_ok =
                    expected_sha.is_empty() || sha256_hex(&bytes).eq_ignore_ascii_case(&expected_sha);
                if integrity_ok {
                    if !force_refresh {
                        let _ = crate::local_store::media_cache_touch_for_active_user(
                            &fid,
                            now_epoch_ms(),
                        );
                        let size = bytes.len() as u64;
                        return Ok(FileBusContentResult {
                            ok: true,
                            status: 200,
                            unsupported: false,
                            file_id: fid,
                            name: if row.name.is_empty() {
                                None
                            } else {
                                Some(row.name)
                            },
                            mime: row.mime,
                            size,
                            data_base64: b64_encode(&bytes),
                            error: None,
                        });
                    }
                    cached_row_and_bytes = Some((row, bytes));
                }
            }
        }
    }

    let _permit = data_plane_semaphore()
        .acquire()
        .await
        .map_err(|_| "Data plane semaphore closed".to_string())?;

    let gw = resolve_gateway_url(gateway_url.as_deref()).await;
    let url = format!("{}/v1/files/{}/content", gw, fid);
    let cached_etag = cached_row_and_bytes
        .as_ref()
        .map(|(r, _)| r.etag.clone())
        .filter(|s| !s.is_empty());

    let client = http_client()?;
    let resp = send_authed_raw(&gw, || {
        let mut req = client.get(&url);
        if let Some(ref etag) = cached_etag {
            req = req.header(reqwest::header::IF_NONE_MATCH, etag.as_str());
        }
        Ok(req)
    })
    .await
    .map_err(|e| e.to_string())?;

    let status = resp.status().as_u16();
    if status == 304 {
        if let Some((row, bytes)) = cached_row_and_bytes {
            let _ = crate::local_store::media_cache_touch_for_active_user(&fid, now_epoch_ms());
            let size = bytes.len() as u64;
            return Ok(FileBusContentResult {
                ok: true,
                status: 200,
                unsupported: false,
                file_id: fid,
                name: if row.name.is_empty() {
                    None
                } else {
                    Some(row.name)
                },
                mime: row.mime,
                size,
                data_base64: b64_encode(&bytes),
                error: None,
            });
        }
    }

    let resp_etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let resp_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string());

    if status == 404 || status == 405 || status == 501 {
        let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        return Ok(FileBusContentResult {
            ok: false,
            status,
            unsupported: true,
            file_id: fid,
            name: None,
            mime: resp_mime,
            size: 0,
            data_base64: String::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        return Ok(FileBusContentResult {
            ok: false,
            status,
            unsupported: false,
            file_id: fid,
            name: None,
            mime: resp_mime,
            size: 0,
            data_base64: String::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} downloading file", status),
            )),
        });
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read file content body: {}", e))?;

    let (final_bytes, final_mime, final_name, final_b64): (Vec<u8>, String, Option<String>, String) =
        if resp_mime.eq_ignore_ascii_case("application/json") {
            if let Ok(payload) = serde_json::from_slice::<Value>(&raw_bytes) {
                if let Some(b64) = first_str(&payload, &["data_base64", "content_base64"]) {
                    let mime = first_str(&payload, &["mime", "mime_type"]).unwrap_or(resp_mime);
                    let name = first_str(&payload, &["name", "filename"]);
                    let decoded = b64_decode(&b64).unwrap_or_default();
                    (decoded, mime, name, b64)
                } else {
                    let v = raw_bytes.to_vec();
                    let b64 = b64_encode(&v);
                    (v, resp_mime, None, b64)
                }
            } else {
                let v = raw_bytes.to_vec();
                let b64 = b64_encode(&v);
                (v, resp_mime, None, b64)
            }
        } else {
            let v = raw_bytes.to_vec();
            let b64 = b64_encode(&v);
            (v, resp_mime, None, b64)
        };

    let size = final_bytes.len() as u64;
    if size > 0 && size <= MAX_CACHED_FILE_BYTES {
        if let Some(uid) = user_id_opt {
            let quota_bytes = active_quota_bytes();
            let uid_write = uid.clone();
            let fid_write = fid.clone();
            let bytes_write = final_bytes;
            let write_res = tokio::task::spawn_blocking(move || {
                let base = default_base_dir()?;
                let sha = sha256_hex(&bytes_write);
                let (rel, _) = write_blob_atomic_in(&base, &uid_write, &fid_write, &bytes_write)?;
                Ok::<(String, String), String>((rel, sha))
            })
            .await;

            if let Ok(Ok((rel_path, sha))) = write_res {
                let evicted = crate::local_store::media_cache_put_and_enforce_for_active_user(
                    LocalMediaCacheRow {
                        file_id: fid.clone(),
                        sha256: sha,
                        etag: resp_etag,
                        mime: final_mime.clone(),
                        name: final_name.clone().unwrap_or_default(),
                        size_bytes: size as i64,
                        local_rel_path: rel_path,
                        last_accessed_at: now_epoch_ms(),
                        created_at: crate::local_store::now_iso_rfc3339(),
                    },
                    quota_bytes as i64,
                );
                if !evicted.is_empty() {
                    let uid_evict = uid;
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(base) = default_base_dir() {
                            remove_blobs_in(&base, &uid_evict, &evicted);
                        }
                    })
                    .await;
                }
            }
        }
    }

    Ok(FileBusContentResult {
        ok: true,
        status,
        unsupported: false,
        file_id: fid,
        name: final_name,
        mime: final_mime,
        size,
        data_base64: final_b64,
        error: None,
    })
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands (1:1 snake_case parity with webbee-code-desktop)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_stats() -> Result<MediaCacheStatus, String> {
    let stats: LocalMediaCacheStats = crate::local_store::media_cache_stats_for_active_user();
    Ok(MediaCacheStatus {
        entry_count: stats.entry_count,
        total_bytes: stats.total_bytes,
        quota_bytes: active_quota_bytes(),
        paused: is_data_plane_paused(),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_clear() -> Result<MediaCacheStatus, String> {
    let uid = crate::local_store::active_user_id();
    let _ = crate::local_store::media_cache_clear_for_active_user();
    if let Some(u) = uid {
        let _ = tokio::task::spawn_blocking(move || wipe_user_sync(&u)).await;
    }
    media_cache_stats().await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_set_paused(paused: bool) -> Result<bool, String> {
    set_data_plane_paused(paused);
    Ok(is_data_plane_paused())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_prefetch(
    file_ids: Vec<String>,
    gateway_url: Option<String>,
) -> Result<MediaPrefetchSummary, String> {
    let mut summary = MediaPrefetchSummary {
        requested: file_ids.len(),
        cached_hits: 0,
        fetched: 0,
        skipped_paused: 0,
        failed: 0,
    };

    for fid_raw in file_ids.into_iter().take(16) {
        if is_data_plane_paused() {
            summary.skipped_paused += 1;
            continue;
        }
        let Ok(fid) = validate_file_id(&fid_raw) else {
            summary.failed += 1;
            continue;
        };
        if crate::local_store::media_cache_get_for_active_user(&fid).is_some() {
            summary.cached_hits += 1;
            continue;
        }
        match fetch_file_content_cached(fid, gateway_url.clone(), false).await {
            Ok(res) if res.ok => summary.fetched += 1,
            _ => summary.failed += 1,
        }
    }

    Ok(summary)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn file_bus_get_content(
    file_id: String,
    gateway_url: Option<String>,
    force_refresh: Option<bool>,
) -> Result<FileBusContentResult, String> {
    fetch_file_content_cached(file_id, gateway_url, force_refresh.unwrap_or(false)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_db_v2::{
        evict_media_cache_lru, media_cache_stats as db_media_cache_stats, upsert_media_cache_entry,
        MIGRATION_V2_SQL,
    };
    use rusqlite::Connection;

    fn temp_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "webbee_ios_media_cache_test_{}_{}",
            label,
            uuid::Uuid::new_v4().simple()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn validates_file_ids_strictly() {
        assert_eq!(validate_file_id("file_abc-123.png").unwrap(), "file_abc-123.png");
        assert!(validate_file_id("").is_err());
        assert!(validate_file_id("../etc/passwd").is_err());
        assert!(validate_file_id("a/b").is_err());
        assert!(validate_file_id("bad id with spaces").is_err());
    }

    #[test]
    fn atomic_write_read_sha256_and_zero_trust_wipe() {
        let root = temp_root("rw_wipe");
        let payload = b"hello imperal mobile media cache";
        let (rel, path) = write_blob_atomic_in(&root, "imp_u_ios_1", "fil_99", payload).unwrap();
        assert_eq!(rel, "fil_99.bin");
        assert!(path.exists());

        let read_back = read_blob_in(&root, "imp_u_ios_1", &rel).unwrap().unwrap();
        assert_eq!(read_back, payload);
        assert_eq!(sha256_hex(&read_back).len(), 64);

        // User isolation
        assert!(read_blob_in(&root, "imp_u_ios_2", &rel).unwrap().is_none());

        // Zero-Trust wipe
        assert!(wipe_user_in(&root, "imp_u_ios_1").unwrap());
        assert!(read_blob_in(&root, "imp_u_ios_1", &rel).unwrap().is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lru_eviction_removes_oldest_sqlite_rows_and_disk_blobs() {
        let root = temp_root("lru");
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE messages (id TEXT, conversation_id TEXT, role TEXT, content TEXT, ts TEXT);",
        )
        .unwrap();
        conn.execute_batch(MIGRATION_V2_SQL).unwrap();

        for (idx, fid) in ["f_old", "f_mid", "f_new"].iter().enumerate() {
            let bytes = vec![b'x'; 1000];
            let (rel, _) = write_blob_atomic_in(&root, "imp_u_lru", fid, &bytes).unwrap();
            upsert_media_cache_entry(
                &conn,
                &LocalMediaCacheRow {
                    file_id: (*fid).to_string(),
                    sha256: sha256_hex(&bytes),
                    etag: format!("\"etag-{}\"", idx),
                    mime: "image/png".to_string(),
                    name: format!("{}.png", fid),
                    size_bytes: 1000,
                    local_rel_path: rel,
                    last_accessed_at: (idx as i64 + 1) * 100,
                    created_at: "2026-12-31T21:00:00Z".to_string(),
                },
            )
            .unwrap();
        }

        let evicted = evict_media_cache_lru(&mut conn, 2000).unwrap();
        assert_eq!(evicted.len(), 1);
        assert_eq!(evicted[0].file_id, "f_old");
        let removed = remove_blobs_in(&root, "imp_u_lru", &evicted);
        assert_eq!(removed, 1);

        assert!(read_blob_in(&root, "imp_u_lru", "f_old.bin").unwrap().is_none());
        assert!(read_blob_in(&root, "imp_u_lru", "f_mid.bin").unwrap().is_some());
        assert!(read_blob_in(&root, "imp_u_lru", "f_new.bin").unwrap().is_some());
        assert_eq!(db_media_cache_stats(&conn).unwrap().total_bytes, 2000);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn data_plane_pause_flag_toggles_cleanly() {
        set_data_plane_paused(true);
        assert!(is_data_plane_paused());
        set_data_plane_paused(false);
        assert!(!is_data_plane_paused());
    }
}
