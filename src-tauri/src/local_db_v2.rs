//! Pure-Rust SQLite Schema v2 Engine for Webbee Mobile & Desktop Data Core (future `imperal-client-core`).
//!
//! Zero coupling to Tauri `AppHandle`: every function operates directly on `rusqlite::Connection`
//! so Desktop (`webbee-code-desktop`) and Mobile (`webbee-ios`) share identical schema and logic:
//! - `messages_fts`: FTS5 unicode61 external-content full-text index over `messages` + auto-sync triggers
//! - `kv_state`: per-user SQLite key-value store replacing `localStorage` (NEVER stores auth secrets)
//! - `balance_snapshot`: strict server-truth token balance with monotonic `ledger_seq` protection
//! - `media_cache`: Data Plane LRU metadata index for File Bus `/v1/files/{id}/content`

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const MIGRATION_V2_SQL: &str = "
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    conversation_id UNINDEXED,
    id UNINDEXED,
    role UNINDEXED,
    ts UNINDEXED,
    content='messages',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content, conversation_id, id, role, ts)
    VALUES (new.rowid, new.content, new.conversation_id, new.id, new.role, new.ts);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content, conversation_id, id, role, ts)
    VALUES ('delete', old.rowid, old.content, old.conversation_id, old.id, old.role, old.ts);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF content, conversation_id, id, role, ts ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content, conversation_id, id, role, ts)
    VALUES ('delete', old.rowid, old.content, old.conversation_id, old.id, old.role, old.ts);
    INSERT INTO messages_fts(rowid, content, conversation_id, id, role, ts)
    VALUES (new.rowid, new.content, new.conversation_id, new.id, new.role, new.ts);
END;

CREATE TABLE IF NOT EXISTS kv_state (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS balance_snapshot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    balance_tokens INTEGER NOT NULL DEFAULT 0,
    ledger_seq INTEGER NOT NULL DEFAULT 0,
    plan TEXT NOT NULL DEFAULT '',
    plan_status TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'tokens',
    raw_json TEXT,
    updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS media_cache (
    file_id TEXT PRIMARY KEY NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    etag TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    name TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    local_rel_path TEXT NOT NULL,
    last_accessed_at INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_media_cache_lru
    ON media_cache(last_accessed_at ASC);

INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FtsSearchHit {
    pub id: String,
    pub conversation_id: String,
    pub role: String,
    pub ts: String,
    pub snippet: String,
    pub content: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalKvEntry {
    pub key: String,
    pub value_json: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct LocalBalanceSnapshot {
    pub balance_tokens: i64,
    pub ledger_seq: i64,
    pub plan: String,
    pub plan_status: String,
    pub currency: String,
    pub raw_json: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalMediaCacheRow {
    pub file_id: String,
    pub sha256: String,
    pub etag: String,
    pub mime: String,
    pub name: String,
    pub size_bytes: i64,
    pub local_rel_path: String,
    pub last_accessed_at: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct LocalMediaCacheStats {
    pub entry_count: i64,
    pub total_bytes: i64,
}

// ---------------------------------------------------------------------------
// Zero-Trust Guard for `kv_state`
// ---------------------------------------------------------------------------

const FORBIDDEN_KV_KEY_PARTS: &[&str] = &[
    "access_token",
    "refresh_token",
    "id_token",
    "approval_token",
    "session_token",
    "password",
    "private_key",
    "secret_key",
    "api_key",
    "client_secret",
    "signing_key",
    "seal_key",
    "authorization",
];

pub fn validate_kv_key(key: &str) -> Result<String, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err("kv_state key must be 1..=256 characters".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    for part in FORBIDDEN_KV_KEY_PARTS {
        if lower.contains(part) {
            return Err(format!(
                "Zero-Trust violation: secret key '{}' is forbidden in kv_state",
                trimmed
            ));
        }
    }
    Ok(trimmed.to_string())
}

// ---------------------------------------------------------------------------
// FTS5 Full-Text Search (`messages_fts`)
// ---------------------------------------------------------------------------

/// Converts raw user input into a safe FTS5 MATCH query string (escaped tokens with prefix `*`).
pub fn build_fts5_match_query(raw: &str) -> Option<String> {
    let mut terms = Vec::new();
    for token in raw.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-') {
        let clean = token.trim().trim_matches('-');
        if clean.is_empty() {
            continue;
        }
        let escaped = clean.replace('"', "\"\"");
        terms.push(format!("\"{}\"*", escaped));
        if terms.len() >= 12 {
            break;
        }
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

pub fn search_messages_fts(
    conn: &Connection,
    query: &str,
    conversation_id: Option<&str>,
    limit: u32,
) -> Result<Vec<FtsSearchHit>, String> {
    let Some(match_expr) = build_fts5_match_query(query) else {
        return Ok(Vec::new());
    };
    let capped = limit.clamp(1, 200) as i64;
    let conv_filter = conversation_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(cid) = conv_filter {
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, role, ts,
                        snippet(messages_fts, 0, '<mark>', '</mark>', '...', 24) AS snip,
                        content,
                        bm25(messages_fts) AS rank
                 FROM messages_fts
                 WHERE messages_fts MATCH ?1 AND conversation_id = ?2
                 ORDER BY rank ASC, ts DESC
                 LIMIT ?3",
            )
            .map_err(|e| format!("Prepare FTS5 search failed: {}", e))?;
        let rows = stmt
            .query_map(params![match_expr, cid, capped], |row| {
                Ok(FtsSearchHit {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    role: row.get(2)?,
                    ts: row.get(3)?,
                    snippet: row.get(4)?,
                    content: row.get(5)?,
                    rank: row.get(6)?,
                })
            })
            .map_err(|e| format!("Query FTS5 search failed: {}", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Collect FTS5 search failed: {}", e))
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, role, ts,
                        snippet(messages_fts, 0, '<mark>', '</mark>', '...', 24) AS snip,
                        content,
                        bm25(messages_fts) AS rank
                 FROM messages_fts
                 WHERE messages_fts MATCH ?1
                 ORDER BY rank ASC, ts DESC
                 LIMIT ?2",
            )
            .map_err(|e| format!("Prepare FTS5 search failed: {}", e))?;
        let rows = stmt
            .query_map(params![match_expr, capped], |row| {
                Ok(FtsSearchHit {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    role: row.get(2)?,
                    ts: row.get(3)?,
                    snippet: row.get(4)?,
                    content: row.get(5)?,
                    rank: row.get(6)?,
                })
            })
            .map_err(|e| format!("Query FTS5 search failed: {}", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Collect FTS5 search failed: {}", e))
    }
}

// ---------------------------------------------------------------------------
// Per-User Key-Value State (`kv_state`)
// ---------------------------------------------------------------------------

pub fn kv_get(conn: &Connection, key: &str) -> Result<Option<LocalKvEntry>, String> {
    let clean = validate_kv_key(key)?;
    conn.query_row(
        "SELECT key, value_json, updated_at FROM kv_state WHERE key = ?1",
        params![clean],
        |row| {
            Ok(LocalKvEntry {
                key: row.get(0)?,
                value_json: row.get(1)?,
                updated_at: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn kv_get_many(
    conn: &Connection,
    keys: &[String],
) -> Result<HashMap<String, String>, String> {
    let mut out = HashMap::new();
    let mut stmt = conn
        .prepare("SELECT value_json FROM kv_state WHERE key = ?1")
        .map_err(|e| e.to_string())?;
    for key in keys.iter().take(256) {
        let clean = validate_kv_key(key)?;
        if let Some(val) = stmt
            .query_row(params![&clean], |row| row.get::<_, String>(0))
            .optional()
            .map_err(|e| e.to_string())?
        {
            out.insert(clean, val);
        }
    }
    Ok(out)
}

pub fn kv_set(
    conn: &Connection,
    key: &str,
    value_json: &str,
    now_iso: &str,
) -> Result<(), String> {
    let clean = validate_kv_key(key)?;
    if value_json.len() > 512 * 1024 {
        return Err("kv_state value exceeds 512 KB limit".to_string());
    }
    conn.execute(
        "INSERT INTO kv_state (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at",
        params![clean, value_json, now_iso],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn kv_delete(conn: &Connection, key: &str) -> Result<bool, String> {
    let clean = validate_kv_key(key)?;
    let affected = conn
        .execute("DELETE FROM kv_state WHERE key = ?1", params![clean])
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

pub fn kv_list_prefix(conn: &Connection, prefix: &str) -> Result<Vec<LocalKvEntry>, String> {
    let p = prefix.trim();
    if p.is_empty() {
        let mut stmt = conn
            .prepare("SELECT key, value_json, updated_at FROM kv_state ORDER BY key ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalKvEntry {
                    key: row.get(0)?,
                    value_json: row.get(1)?,
                    updated_at: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        return rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string());
    }
    let like_pat = format!(
        "{}%",
        p.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut stmt = conn
        .prepare(
            "SELECT key, value_json, updated_at
             FROM kv_state
             WHERE key LIKE ?1 ESCAPE '\\'
             ORDER BY key ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![like_pat], |row| {
            Ok(LocalKvEntry {
                key: row.get(0)?,
                value_json: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Server-Truth Token Balance Snapshot (`balance_snapshot`)
// ---------------------------------------------------------------------------

pub fn get_balance_snapshot(conn: &Connection) -> Result<Option<LocalBalanceSnapshot>, String> {
    conn.query_row(
        "SELECT balance_tokens, ledger_seq, plan, plan_status, currency, raw_json, updated_at
         FROM balance_snapshot WHERE id = 1",
        [],
        |row| {
            Ok(LocalBalanceSnapshot {
                balance_tokens: row.get(0)?,
                ledger_seq: row.get(1)?,
                plan: row.get(2)?,
                plan_status: row.get(3)?,
                currency: row.get(4)?,
                raw_json: row.get(5)?,
                updated_at: row.get(6)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Persists an authoritative Gateway balance snapshot.
/// When `force == false` (e.g. SSE event), stale events with `ledger_seq < existing.ledger_seq`
/// are safely ignored so out-of-order SSE frames never regress the token counter.
/// When `force == true` (direct `GET /v1/billing/balance` response), the server truth wins.
pub fn upsert_balance_snapshot(
    conn: &Connection,
    snap: &LocalBalanceSnapshot,
    force: bool,
    now_iso: &str,
) -> Result<LocalBalanceSnapshot, String> {
    let ts = if snap.updated_at.trim().is_empty() {
        now_iso
    } else {
        snap.updated_at.trim()
    };
    let currency = if snap.currency.trim().is_empty() {
        "tokens"
    } else {
        snap.currency.trim()
    };

    if let Some(existing) = get_balance_snapshot(conn)? {
        if !force && snap.ledger_seq > 0 && existing.ledger_seq > snap.ledger_seq {
            return Ok(existing);
        }
    }

    conn.execute(
        "INSERT INTO balance_snapshot (
            id, balance_tokens, ledger_seq, plan, plan_status, currency, raw_json, updated_at
         ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            balance_tokens = excluded.balance_tokens,
            ledger_seq = CASE
                WHEN excluded.ledger_seq > 0 THEN MAX(balance_snapshot.ledger_seq, excluded.ledger_seq)
                ELSE balance_snapshot.ledger_seq
            END,
            plan = CASE WHEN excluded.plan != '' THEN excluded.plan ELSE balance_snapshot.plan END,
            plan_status = CASE WHEN excluded.plan_status != '' THEN excluded.plan_status ELSE balance_snapshot.plan_status END,
            currency = excluded.currency,
            raw_json = COALESCE(excluded.raw_json, balance_snapshot.raw_json),
            updated_at = excluded.updated_at",
        params![
            snap.balance_tokens,
            snap.ledger_seq.max(0),
            snap.plan.trim(),
            snap.plan_status.trim(),
            currency,
            snap.raw_json,
            ts,
        ],
    )
    .map_err(|e| e.to_string())?;

    get_balance_snapshot(conn)?
        .ok_or_else(|| "balance_snapshot missing immediately after upsert".to_string())
}

// ---------------------------------------------------------------------------
// Data Plane Media Cache Metadata Index (`media_cache`)
// ---------------------------------------------------------------------------

pub fn get_media_cache_entry(
    conn: &Connection,
    file_id: &str,
) -> Result<Option<LocalMediaCacheRow>, String> {
    conn.query_row(
        "SELECT file_id, sha256, etag, mime, name, size_bytes, local_rel_path, last_accessed_at, created_at
         FROM media_cache WHERE file_id = ?1",
        params![file_id.trim()],
        |row| {
            Ok(LocalMediaCacheRow {
                file_id: row.get(0)?,
                sha256: row.get(1)?,
                etag: row.get(2)?,
                mime: row.get(3)?,
                name: row.get(4)?,
                size_bytes: row.get(5)?,
                local_rel_path: row.get(6)?,
                last_accessed_at: row.get(7)?,
                created_at: row.get(8)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn upsert_media_cache_entry(
    conn: &Connection,
    row: &LocalMediaCacheRow,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO media_cache (
            file_id, sha256, etag, mime, name, size_bytes, local_rel_path, last_accessed_at, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(file_id) DO UPDATE SET
            sha256 = CASE WHEN excluded.sha256 != '' THEN excluded.sha256 ELSE media_cache.sha256 END,
            etag = CASE WHEN excluded.etag != '' THEN excluded.etag ELSE media_cache.etag END,
            mime = CASE WHEN excluded.mime != '' THEN excluded.mime ELSE media_cache.mime END,
            name = CASE WHEN excluded.name != '' THEN excluded.name ELSE media_cache.name END,
            size_bytes = excluded.size_bytes,
            local_rel_path = excluded.local_rel_path,
            last_accessed_at = MAX(media_cache.last_accessed_at, excluded.last_accessed_at)",
        params![
            row.file_id.trim(),
            row.sha256.trim(),
            row.etag.trim(),
            row.mime.trim(),
            row.name.trim(),
            row.size_bytes.max(0),
            row.local_rel_path.trim(),
            row.last_accessed_at,
            row.created_at.trim(),
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn touch_media_cache_entry(
    conn: &Connection,
    file_id: &str,
    now_epoch_ms: i64,
) -> Result<bool, String> {
    let affected = conn
        .execute(
            "UPDATE media_cache SET last_accessed_at = MAX(last_accessed_at, ?2) WHERE file_id = ?1",
            params![file_id.trim(), now_epoch_ms],
        )
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

pub fn delete_media_cache_entry(
    conn: &Connection,
    file_id: &str,
) -> Result<Option<LocalMediaCacheRow>, String> {
    let existing = get_media_cache_entry(conn, file_id)?;
    if existing.is_some() {
        conn.execute(
            "DELETE FROM media_cache WHERE file_id = ?1",
            params![file_id.trim()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(existing)
}

pub fn media_cache_stats(conn: &Connection) -> Result<LocalMediaCacheStats, String> {
    conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM media_cache",
        [],
        |row| {
            Ok(LocalMediaCacheStats {
                entry_count: row.get(0)?,
                total_bytes: row.get(1)?,
            })
        },
    )
    .map_err(|e| e.to_string())
}

/// Removes the least-recently-used rows from `media_cache` until total bytes <= `target_bytes`,
/// returning the evicted rows so the caller deletes their corresponding disk files.
pub fn evict_media_cache_lru(
    conn: &mut Connection,
    target_bytes: i64,
) -> Result<Vec<LocalMediaCacheRow>, String> {
    let target = target_bytes.max(0);
    let stats = media_cache_stats(conn)?;
    if stats.total_bytes <= target {
        return Ok(Vec::new());
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let candidates: Vec<LocalMediaCacheRow> = {
        let mut stmt = tx
            .prepare(
                "SELECT file_id, sha256, etag, mime, name, size_bytes, local_rel_path, last_accessed_at, created_at
                 FROM media_cache
                 ORDER BY last_accessed_at ASC, created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalMediaCacheRow {
                    file_id: row.get(0)?,
                    sha256: row.get(1)?,
                    etag: row.get(2)?,
                    mime: row.get(3)?,
                    name: row.get(4)?,
                    size_bytes: row.get(5)?,
                    local_rel_path: row.get(6)?,
                    last_accessed_at: row.get(7)?,
                    created_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };

    let mut remaining = stats.total_bytes;
    let mut evicted = Vec::new();
    for item in candidates {
        if remaining <= target {
            break;
        }
        tx.execute(
            "DELETE FROM media_cache WHERE file_id = ?1",
            params![item.file_id],
        )
        .map_err(|e| e.to_string())?;
        remaining = remaining.saturating_sub(item.size_bytes.max(0));
        evicted.push(item);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(evicted)
}

pub fn clear_media_cache_table(conn: &Connection) -> Result<usize, String> {
    conn.execute("DELETE FROM media_cache", [])
        .map_err(|e| e.to_string())
}
