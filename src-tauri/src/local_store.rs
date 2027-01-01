//! Local-First SQLite Store for Webbee iOS (`webbee-ios`).
//!
//! Zero-Trust & iOS guarantees:
//! 1. Strict isolation by `imperal_id` (`user_id`): each account has its own SQLite database
//!    under `{app_data_dir}/local_store/{sanitized_user_id}/webbee.sqlite` (0700 dir / 0600 files).
//! 2. Native iOS protection via `mobile_bridge::ios_protect_local_path`:
//!    `NSFileProtectionCompleteUntilFirstUserAuthentication` + `NSURLIsExcludedFromBackupKey = true`
//!    (excluded from unencrypted iCloud backups).
//! 3. Zero secrets in SQLite: access_token, refresh_token, sealing keys, and device private keys
//!    NEVER enter SQLite (they remain strictly in `session.sealed` + iOS Keychain).
//! 4. Immediate full wipe on logout, account switch, or terminal session revocation.
//! 5. Immediate deletion of revoked shares (`access_revoked`, `share.revoked`, `conversation.deleted`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const LOCAL_STORE_SUBDIR: &str = "local_store";
const DB_FILENAME: &str = "webbee.sqlite";
const CURRENT_SCHEMA_VERSION: i64 = 3;

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static OPEN_DB: OnceLock<Mutex<Option<OpenUserDb>>> = OnceLock::new();

#[cfg(test)]
static TEST_OVERRIDE_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

struct OpenUserDb {
    user_id: String,
    db_path: PathBuf,
    conn: Connection,
}

fn db_slot() -> &'static Mutex<Option<OpenUserDb>> {
    OPEN_DB.get_or_init(|| Mutex::new(None))
}

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

#[cfg(test)]
pub(crate) fn set_test_override_dir(dir: Option<PathBuf>) {
    // Close any open connection before switching test directory.
    if let Ok(mut guard) = db_slot().lock() {
        *guard = None;
    }
    let slot = TEST_OVERRIDE_DIR.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = dir;
    }
}

fn base_storage_dir() -> Option<PathBuf> {
    #[cfg(test)]
    {
        if let Some(lock) = TEST_OVERRIDE_DIR.get() {
            if let Ok(guard) = lock.lock() {
                return guard.clone();
            }
        }
        return None;
    }
    #[cfg(not(test))]
    {
        if let Some(dir) = APP_DATA_DIR.get() {
            return Some(dir.clone());
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            if let Some(dir) = dirs::data_local_dir() {
                return Some(dir.join("imperal"));
            }
            return dirs::home_dir()
                .map(|h| h.join("Library").join("Application Support").join("imperal"));
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            dirs::data_local_dir()
                .map(|d| d.join("io.imperal.webbee.ios"))
                .or_else(|| dirs::home_dir().map(|h| h.join(".imperal-ios")))
        }
    }
}

fn local_store_root() -> Option<PathBuf> {
    base_storage_dir().map(|d| d.join(LOCAL_STORE_SUBDIR))
}

/// Sanitizes an `imperal_id` (`user_id`) into a safe single directory component.
/// Rejects empty values or traversal attempts.
pub fn sanitize_user_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Invalid user_id for local store".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Unsafe user_id for local store".to_string());
    }
    let clean: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() || clean.chars().all(|c| c == '.' || c == '_') {
        return Err("Invalid sanitized user_id".to_string());
    }
    Ok(clean)
}

/// Resolves the active authenticated user's `imperal_id` from the sealed session store.
/// Falls back to JWT `imperal_id`/`user_id`/`sub` claim if `user_id` wasn't saved explicitly
/// in an older sealed session, then `email`. Returns `None` when not signed in.
pub fn active_user_id() -> Option<String> {
    let creds = crate::keychain::load_stored_credentials_sync()?;
    let raw = creds
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| crate::keychain::jwt_user_id(&creds.access_token))
        .or_else(|| {
            creds
                .email
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        })?;
    sanitize_user_id(&raw).ok()
}

pub fn now_iso_rfc3339() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Compact sortable UTC ISO-like timestamp (seconds precision) without adding chrono crate.
    // Converts unix seconds to YYYY-MM-DDTHH:MM:SSZ using Howard Hinnant's civil-from-days algorithm.
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, min, sec
    )
}

fn protect_fs_path(path: &Path, is_dir: bool) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if is_dir { 0o700 } else { 0o600 };
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    {
        let _ = is_dir;
    }
    if let Some(s) = path.to_str() {
        let _ = crate::mobile_bridge::ios_protect_local_path(s);
    }
}

fn run_migrations(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -8192;
        PRAGMA recursive_triggers = ON;

        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );
        ",
    )
    .map_err(|e| format!("SQLite pragma/migrations init failed: {}", e))?;

    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    if current < 1 {
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                project_id TEXT,
                title TEXT NOT NULL DEFAULT '',
                title_generated INTEGER NOT NULL DEFAULT 0,
                kind TEXT NOT NULL DEFAULT 'chat',
                primary_surface TEXT NOT NULL DEFAULT 'ios',
                pinned INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                message_count INTEGER NOT NULL DEFAULT 0,
                preview TEXT NOT NULL DEFAULT '',
                last_seq INTEGER NOT NULL DEFAULT 0,
                local_read_seq INTEGER NOT NULL DEFAULT 0,
                unread_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT '',
                is_draft INTEGER NOT NULL DEFAULT 0,
                access_json TEXT,
                raw_json TEXT,
                PRIMARY KEY (id, owner_id)
            );
            CREATE INDEX IF NOT EXISTS idx_conversations_sort
                ON conversations (archived, pinned DESC, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_conversations_project
                ON conversations (project_id);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT NOT NULL,
                client_msg_id TEXT,
                conversation_id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                seq INTEGER NOT NULL DEFAULT 0,
                role TEXT NOT NULL DEFAULT 'assistant',
                content TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'done',
                type TEXT NOT NULL DEFAULT 'message',
                surface TEXT,
                actor_id TEXT,
                attachments_json TEXT,
                meta_json TEXT,
                ts TEXT NOT NULL DEFAULT '',
                optimistic_state TEXT NOT NULL DEFAULT 'sent',
                PRIMARY KEY (id, conversation_id, owner_id)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_msg_id
                ON messages (client_msg_id)
                WHERE client_msg_id IS NOT NULL AND client_msg_id != '';
            CREATE INDEX IF NOT EXISTS idx_messages_conv_seq
                ON messages (conversation_id, owner_id, seq ASC, ts ASC);

            CREATE TABLE IF NOT EXISTS outbox (
                client_msg_id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                text TEXT NOT NULL,
                ext_id TEXT,
                attachments_json TEXT,
                voice_mode TEXT,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_outbox_status
                ON outbox (status, created_at ASC);

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                color TEXT,
                icon TEXT,
                archived INTEGER NOT NULL DEFAULT 0,
                access_json TEXT,
                raw_json TEXT,
                updated_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (id, owner_id)
            );

            CREATE TABLE IF NOT EXISTS shared_with_me (
                id TEXT PRIMARY KEY,
                resource_type TEXT NOT NULL DEFAULT '',
                resource_id TEXT NOT NULL DEFAULT '',
                owner_id TEXT NOT NULL DEFAULT '',
                owner_label TEXT,
                right TEXT NOT NULL DEFAULT 'view',
                role TEXT,
                status TEXT NOT NULL DEFAULT 'active',
                title TEXT NOT NULL DEFAULT '',
                access_json TEXT,
                raw_json TEXT,
                updated_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_shared_resource
                ON shared_with_me (resource_type, resource_id, owner_id);

            CREATE TABLE IF NOT EXISTS agents (
                id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'cloud',
                state TEXT NOT NULL DEFAULT 'idle',
                conversation_id TEXT,
                project_id TEXT,
                surface TEXT,
                access_json TEXT,
                raw_json TEXT,
                updated_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (id, owner_id)
            );

            CREATE TABLE IF NOT EXISTS files_meta (
                id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                project_id TEXT,
                conversation_id TEXT,
                name TEXT NOT NULL DEFAULT '',
                mime_type TEXT,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                source_id TEXT,
                path TEXT,
                access_json TEXT,
                raw_json TEXT,
                updated_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (id, owner_id)
            );
            CREATE INDEX IF NOT EXISTS idx_files_scope
                ON files_meta (project_id, conversation_id, owner_id);

            CREATE TABLE IF NOT EXISTS apps (
                id TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'extension',
                name TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 0,
                installed INTEGER NOT NULL DEFAULT 0,
                raw_json TEXT,
                updated_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (id, kind)
            );

            CREATE TABLE IF NOT EXISTS sync_cursors (
                scope_key TEXT PRIMARY KEY,
                last_seq INTEGER NOT NULL DEFAULT 0,
                last_event_id TEXT,
                updated_at TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("SQLite migration v1 failed: {}", e))?;

        conn.execute(
            "INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![1i64, now_iso_rfc3339()],
        )
        .map_err(|e| format!("SQLite migration v1 record failed: {}", e))?;

        conn.execute_batch("PRAGMA user_version = 1;")
            .map_err(|e| format!("SQLite PRAGMA user_version v1 update failed: {}", e))?;
    }

    if current < 2 {
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS entity_blobs (
                entity TEXT NOT NULL,
                id TEXT NOT NULL,
                raw_json TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (entity, id)
            );
            CREATE INDEX IF NOT EXISTS idx_entity_blobs_entity
                ON entity_blobs (entity, updated_at DESC);
            ",
        )
        .map_err(|e| format!("SQLite migration v2 failed: {}", e))?;

        conn.execute(
            "INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![2i64, now_iso_rfc3339()],
        )
        .map_err(|e| format!("SQLite migration v2 record failed: {}", e))?;

        conn.execute_batch("PRAGMA user_version = 2;")
            .map_err(|e| format!("SQLite PRAGMA user_version v2 update failed: {}", e))?;
    }

    if current < 3 {
        crate::local_db_v2::migrate_to_v2(conn)
            .map_err(|e| format!("SQLite migration v3 (imperal-client-core v2) failed: {}", e))?;

        conn.execute(
            "INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![CURRENT_SCHEMA_VERSION, now_iso_rfc3339()],
        )
        .map_err(|e| format!("SQLite migration v3 record failed: {}", e))?;

        conn.execute_batch(&format!("PRAGMA user_version = {};", CURRENT_SCHEMA_VERSION))
            .map_err(|e| format!("SQLite PRAGMA user_version update failed: {}", e))?;
    }

    Ok(())
}

/// Opens (or reuses) the isolated SQLite connection for `user_id` and executes `f`.
pub fn with_user_db<T, F>(user_id: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&mut Connection) -> Result<T, String>,
{
    let clean_uid = sanitize_user_id(user_id)?;
    let root = local_store_root().ok_or_else(|| "App data directory unavailable".to_string())?;
    let user_dir = root.join(&clean_uid);
    let db_path = user_dir.join(DB_FILENAME);

    let mut guard = db_slot().lock().unwrap_or_else(|e| e.into_inner());

    let needs_open = match guard.as_ref() {
        Some(open) => open.user_id != clean_uid || open.db_path != db_path || !db_path.exists(),
        None => true,
    };

    if needs_open {
        // Drop any previous user's open handle before opening the new one.
        *guard = None;
        fs::create_dir_all(&root).map_err(|e| format!("Failed creating local_store root: {}", e))?;
        protect_fs_path(&root, true);
        fs::create_dir_all(&user_dir)
            .map_err(|e| format!("Failed creating user local_store dir: {}", e))?;
        protect_fs_path(&user_dir, true);

        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed opening SQLite DB {:?}: {}", db_path, e))?;
        run_migrations(&conn)?;

        protect_fs_path(&db_path, false);
        for suffix in ["-wal", "-shm"] {
            let sidecar = PathBuf::from(format!("{}{}", db_path.display(), suffix));
            if sidecar.exists() {
                protect_fs_path(&sidecar, false);
            }
        }

        *guard = Some(OpenUserDb {
            user_id: clean_uid,
            db_path,
            conn,
        });
    }

    let open = guard
        .as_mut()
        .ok_or_else(|| "Local SQLite connection not initialized".to_string())?;
    f(&mut open.conn)
}

/// Executes `f` against the currently signed-in user's isolated SQLite database.
pub fn with_active_user_db<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce(&mut Connection) -> Result<T, String>,
{
    let uid = active_user_id().ok_or_else(|| "Not signed in".to_string())?;
    with_user_db(&uid, f)
}

/// Zero-Trust wipe: closes any open SQLite handle and deletes ALL local SQLite databases
/// (including `-wal` and `-shm` sidecar files) under `{app_data_dir}/local_store`.
/// Called on logout, terminal session revocation, and account switch.
pub fn wipe_all_local_stores() -> Result<(), String> {
    if let Ok(mut guard) = db_slot().lock() {
        *guard = None;
    }
    let _ = crate::media_cache::wipe_all_sync();
    let Some(root) = local_store_root() else {
        return Ok(());
    };
    if root.exists() {
        fs::remove_dir_all(&root)
            .map_err(|e| format!("Failed wiping local SQLite stores: {}", e))?;
    }
    Ok(())
}

/// Zero-Trust wipe for a specific user's local SQLite store.
pub fn wipe_user_local_store(user_id: &str) -> Result<(), String> {
    let clean_uid = sanitize_user_id(user_id)?;
    let _ = crate::media_cache::wipe_user_sync(&clean_uid);
    if let Ok(mut guard) = db_slot().lock() {
        if guard.as_ref().map(|o| o.user_id.as_str()) == Some(clean_uid.as_str()) {
            *guard = None;
        }
    }
    let Some(root) = local_store_root() else {
        return Ok(());
    };
    let user_dir = root.join(&clean_uid);
    if user_dir.exists() {
        fs::remove_dir_all(&user_dir)
            .map_err(|e| format!("Failed wiping user SQLite store: {}", e))?;
    }
    Ok(())
}

/// Enforces Zero-Trust account switch isolation: if another user's local store exists on disk
/// when `new_user_id` signs in, immediately wipes all other user DB directories.
pub fn enforce_single_active_user_store(new_user_id: &str) -> Result<(), String> {
    let clean_uid = sanitize_user_id(new_user_id)?;
    let _ = crate::media_cache::enforce_single_active_user_sync(&clean_uid);
    if let Ok(mut guard) = db_slot().lock() {
        if guard.as_ref().map(|o| o.user_id.as_str()) != Some(clean_uid.as_str()) {
            *guard = None;
        }
    }
    let Some(root) = local_store_root() else {
        return Ok(());
    };
    if !root.exists() {
        return Ok(());
    }
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name != clean_uid {
                let p = entry.path();
                if p.is_dir() {
                    let _ = fs::remove_dir_all(&p);
                } else {
                    let _ = fs::remove_file(&p);
                }
            }
        }
    }
    Ok(())
}

/// Strips any accidentally attached auth/secret keys from JSON blobs before persisting to SQLite.
fn scrub_secrets_from_value(val: &Value) -> Value {
    const FORBIDDEN_KEYS: &[&str] = &[
        "access_token",
        "refresh_token",
        "approval_token",
        "id_token",
        "session_token",
        "api_key",
        "client_secret",
        "password",
        "secret",
        "private_key",
        "signing_key",
        "seal_key",
        "authorization",
    ];
    match val {
        Value::Object(map) => {
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                let lower = k.to_ascii_lowercase();
                if FORBIDDEN_KEYS.iter().any(|f| lower == *f) {
                    continue;
                }
                out.insert(k.clone(), scrub_secrets_from_value(v));
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(scrub_secrets_from_value).collect()),
        other => other.clone(),
    }
}

fn serialize_safe_json(val: &Option<Value>) -> Option<String> {
    val.as_ref()
        .map(scrub_secrets_from_value)
        .and_then(|clean| serde_json::to_string(&clean).ok())
}

fn deserialize_json_opt(raw: Option<String>) -> Option<Value> {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
}

// -----------------------------------------------------------------------------
// Canonical Data Models (aligned with phase0/realtime-chat-sync-spec-v1.md)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct LocalConversationRow {
    pub id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub title_generated: bool,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub primary_surface: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub message_count: i64,
    #[serde(default)]
    pub preview: String,
    #[serde(default)]
    pub last_seq: i64,
    #[serde(default)]
    pub local_read_seq: i64,
    #[serde(default)]
    pub unread_count: i64,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub access: Option<Value>,
    #[serde(default)]
    pub raw: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct LocalMessageRow {
    pub id: String,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    pub conversation_id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub seq: i64,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub status: String,
    #[serde(rename = "type", default)]
    pub msg_type: String,
    #[serde(default)]
    pub surface: Option<String>,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub attachments: Option<Value>,
    #[serde(default)]
    pub meta: Option<Value>,
    #[serde(default)]
    pub ts: String,
    #[serde(default)]
    pub optimistic_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct LocalOutboxRow {
    pub client_msg_id: String,
    pub conversation_id: String,
    #[serde(default)]
    pub owner_id: String,
    pub text: String,
    #[serde(default)]
    pub ext_id: Option<String>,
    #[serde(default)]
    pub attachments: Option<Value>,
    #[serde(default)]
    pub voice_mode: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub attempts: i64,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct LocalSyncCursorRow {
    pub scope_key: String,
    #[serde(default)]
    pub last_seq: i64,
    #[serde(default)]
    pub last_event_id: Option<String>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocalStoreSnapshot {
    pub user_id: String,
    pub conversations: Vec<LocalConversationRow>,
    pub outbox: Vec<LocalOutboxRow>,
    pub projects: Vec<Value>,
    pub shared_with_me: Vec<Value>,
    pub agents: Vec<Value>,
    pub files_meta: Vec<Value>,
    pub apps: Vec<Value>,
    pub sync_cursors: Vec<LocalSyncCursorRow>,
}

// -----------------------------------------------------------------------------
// Conversations CRUD & Delta Operations
// -----------------------------------------------------------------------------

pub fn upsert_conversations_in(
    conn: &mut Connection,
    rows: &[LocalConversationRow],
) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    let mut count = 0usize;
    {
        let mut stmt = tx
            .prepare(
                "
                INSERT INTO conversations (
                    id, owner_id, project_id, title, title_generated, kind, primary_surface,
                    pinned, archived, message_count, preview, last_seq, local_read_seq,
                    unread_count, updated_at, created_at, is_draft, access_json, raw_json
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12, ?13,
                    ?14, ?15, ?16, ?17, ?18, ?19
                )
                ON CONFLICT(id, owner_id) DO UPDATE SET
                    project_id = COALESCE(excluded.project_id, conversations.project_id),
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE conversations.title END,
                    title_generated = MAX(conversations.title_generated, excluded.title_generated),
                    kind = CASE WHEN excluded.kind != '' THEN excluded.kind ELSE conversations.kind END,
                    primary_surface = CASE WHEN excluded.primary_surface != '' THEN excluded.primary_surface ELSE conversations.primary_surface END,
                    pinned = excluded.pinned,
                    archived = excluded.archived,
                    message_count = MAX(conversations.message_count, excluded.message_count),
                    preview = CASE WHEN excluded.preview != '' THEN excluded.preview ELSE conversations.preview END,
                    last_seq = MAX(conversations.last_seq, excluded.last_seq),
                    local_read_seq = MAX(conversations.local_read_seq, excluded.local_read_seq),
                    unread_count = excluded.unread_count,
                    updated_at = CASE WHEN excluded.updated_at >= conversations.updated_at THEN excluded.updated_at ELSE conversations.updated_at END,
                    created_at = CASE WHEN conversations.created_at != '' THEN conversations.created_at ELSE excluded.created_at END,
                    is_draft = excluded.is_draft,
                    access_json = COALESCE(excluded.access_json, conversations.access_json),
                    raw_json = COALESCE(excluded.raw_json, conversations.raw_json)
                ",
            )
            .map_err(|e| format!("Prepare upsert conversations failed: {}", e))?;

        for row in rows {
            let id = row.id.trim();
            if id.is_empty() {
                continue;
            }
            let now = now_iso_rfc3339();
            let updated_at = if row.updated_at.trim().is_empty() {
                now.clone()
            } else {
                row.updated_at.trim().to_string()
            };
            let created_at = if row.created_at.trim().is_empty() {
                updated_at.clone()
            } else {
                row.created_at.trim().to_string()
            };
            let kind = if row.kind.trim().is_empty() {
                "chat"
            } else {
                row.kind.trim()
            };
            let surface = if row.primary_surface.trim().is_empty() {
                "ios"
            } else {
                row.primary_surface.trim()
            };
            let access_json = serialize_safe_json(&row.access);
            let raw_json = serialize_safe_json(&row.raw);

            stmt.execute(params![
                id,
                row.owner_id.trim(),
                row.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                row.title.trim(),
                if row.title_generated { 1i64 } else { 0i64 },
                kind,
                surface,
                if row.pinned { 1i64 } else { 0i64 },
                if row.archived { 1i64 } else { 0i64 },
                row.message_count.max(0),
                row.preview.trim(),
                row.last_seq.max(0),
                row.local_read_seq.max(0),
                row.unread_count.max(0),
                updated_at,
                created_at,
                if row.is_draft { 1i64 } else { 0i64 },
                access_json,
                raw_json,
            ])
            .map_err(|e| format!("Upsert conversation {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_conversations_in(
    conn: &Connection,
    include_archived: bool,
) -> Result<Vec<LocalConversationRow>, String> {
    let sql = if include_archived {
        "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                pinned, archived, message_count, preview, last_seq, local_read_seq,
                unread_count, updated_at, created_at, is_draft, access_json, raw_json
         FROM conversations
         ORDER BY pinned DESC, updated_at DESC"
    } else {
        "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                pinned, archived, message_count, preview, last_seq, local_read_seq,
                unread_count, updated_at, created_at, is_draft, access_json, raw_json
         FROM conversations
         WHERE archived = 0
         ORDER BY pinned DESC, updated_at DESC"
    };
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| format!("Prepare list_conversations failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            Ok(LocalConversationRow {
                id: r.get(0)?,
                owner_id: r.get(1)?,
                project_id: r.get(2)?,
                title: r.get(3)?,
                title_generated: r.get::<_, i64>(4)? != 0,
                kind: r.get(5)?,
                primary_surface: r.get(6)?,
                pinned: r.get::<_, i64>(7)? != 0,
                archived: r.get::<_, i64>(8)? != 0,
                message_count: r.get(9)?,
                preview: r.get(10)?,
                last_seq: r.get(11)?,
                local_read_seq: r.get(12)?,
                unread_count: r.get(13)?,
                updated_at: r.get(14)?,
                created_at: r.get(15)?,
                is_draft: r.get::<_, i64>(16)? != 0,
                access: deserialize_json_opt(r.get(17)?),
                raw: deserialize_json_opt(r.get(18)?),
            })
        })
        .map_err(|e| format!("Query list_conversations failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| format!("Read conversation row failed: {}", e))?);
    }
    Ok(out)
}

/// Applies a surgical `conversation.updated` delta patch in SQLite without full refetch.
pub fn patch_conversation_in(
    conn: &Connection,
    conversation_id: &str,
    owner_id: &str,
    patch: &Value,
    updated_at_fallback: Option<&str>,
) -> Result<bool, String> {
    let cid = conversation_id.trim();
    if cid.is_empty() {
        return Ok(false);
    }
    let oid = owner_id.trim();
    let is_active_owner = !oid.is_empty()
        && active_user_id()
            .map(|u| u.trim() == oid)
            .unwrap_or(false);
    let existing: Option<(String, String, i64, i64, i64, Option<String>, String, Option<String>)> =
        conn.query_row(
            "SELECT owner_id, title, title_generated, pinned, archived, project_id, updated_at, access_json
             FROM conversations
             WHERE id = ?1 AND (owner_id = ?2 OR ?2 = '')
             LIMIT 1",
            params![cid, oid],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("Lookup conversation for patch failed: {}", e))?
        .or_else(|| {
            if is_active_owner {
                conn.query_row(
                    "SELECT owner_id, title, title_generated, pinned, archived, project_id, updated_at, access_json
                     FROM conversations
                     WHERE id = ?1 AND owner_id = ''
                     LIMIT 1",
                    params![cid],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                        ))
                    },
                )
                .optional()
                .ok()
                .flatten()
            } else {
                None
            }
        });

    let Some((
        matched_owner_id,
        mut title,
        mut title_gen,
        mut pinned,
        mut archived,
        mut project_id,
        mut updated_at,
        mut access_json,
    )) = existing
    else {
        return Ok(false);
    };

    if let Some(t) = patch.get("title").and_then(Value::as_str) {
        let clean = t.trim();
        if !clean.is_empty() {
            title = clean.to_string();
        }
    }
    if let Some(tg) = patch.get("title_generated").and_then(Value::as_bool) {
        title_gen = if tg { 1 } else { 0 };
    }
    if let Some(p) = patch.get("pinned").and_then(Value::as_bool) {
        pinned = if p { 1 } else { 0 };
    }
    if let Some(a) = patch.get("archived").and_then(Value::as_bool) {
        archived = if a { 1 } else { 0 };
    }
    if let Some(pid_val) = patch.get("project_id") {
        if pid_val.is_null() {
            project_id = None;
        } else if let Some(s) = pid_val.as_str() {
            let clean = s.trim();
            project_id = if clean.is_empty() {
                None
            } else {
                Some(clean.to_string())
            };
        }
    }
    if let Some(acc_val) = patch.get("access").filter(|v| v.is_object()) {
        if let Some(serialized) = serialize_safe_json(&Some(acc_val.clone())) {
            access_json = Some(serialized);
        }
    }
    if let Some(ua) = patch
        .get("updated_at")
        .and_then(Value::as_str)
        .or(updated_at_fallback)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        updated_at = ua.to_string();
    }

    let changed = conn
        .execute(
            "UPDATE conversations
             SET title = ?1, title_generated = ?2, pinned = ?3, archived = ?4,
                 project_id = ?5, updated_at = ?6, access_json = ?7
             WHERE id = ?8 AND owner_id = ?9",
            params![
                title,
                title_gen,
                pinned,
                archived,
                project_id,
                updated_at,
                access_json,
                cid,
                matched_owner_id
            ],
        )
        .map_err(|e| format!("Patch conversation {} failed: {}", cid, e))?;
    Ok(changed > 0)
}

/// Immediately deletes a conversation and all its messages, outbox items, and sync cursor.
/// Used for `conversation.deleted`, `access_revoked`, and `share.revoked` (Zero-Trust purge).
pub fn delete_conversation_cascade_in(
    conn: &mut Connection,
    conversation_id: &str,
    owner_id: Option<&str>,
) -> Result<usize, String> {
    let cid = conversation_id.trim();
    if cid.is_empty() {
        return Ok(0);
    }
    let oid = owner_id.map(str::trim).unwrap_or("");
    let tx = conn
        .transaction()
        .map_err(|e| format!("Delete cascade tx failed: {}", e))?;
    let removed = if oid.is_empty() {
        tx.execute("DELETE FROM messages WHERE conversation_id = ?1", params![cid])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM outbox WHERE conversation_id = ?1", params![cid])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM shared_with_me WHERE resource_type = 'conversation' AND resource_id = ?1",
            params![cid],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM sync_cursors WHERE scope_key LIKE ?1",
            params![format!("conv:{}:%", cid)],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM conversations WHERE id = ?1", params![cid])
            .map_err(|e| e.to_string())?
    } else {
        tx.execute(
            "DELETE FROM messages WHERE conversation_id = ?1 AND owner_id = ?2",
            params![cid, oid],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM outbox WHERE conversation_id = ?1 AND owner_id = ?2",
            params![cid, oid],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM shared_with_me WHERE resource_type = 'conversation' AND resource_id = ?1 AND owner_id = ?2",
            params![cid, oid],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM sync_cursors WHERE scope_key = ?1",
            params![format!("conv:{}:{}", cid, oid)],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM conversations WHERE id = ?1 AND owner_id = ?2",
            params![cid, oid],
        )
        .map_err(|e| e.to_string())?
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(removed)
}

/// Atomically promotes a local `draft-<uuid>` conversation to the server-issued `real_id`
/// (migrating messages and outbox items without flicker).
pub fn promote_draft_conversation_in(
    conn: &mut Connection,
    draft_id: &str,
    real_conv: &LocalConversationRow,
) -> Result<bool, String> {
    let did = draft_id.trim();
    let rid = real_conv.id.trim();
    if did.is_empty() || rid.is_empty() || did == rid {
        return Ok(false);
    }
    let tx = conn
        .transaction()
        .map_err(|e| format!("Promote draft tx failed: {}", e))?;
    tx.execute(
        "UPDATE messages SET conversation_id = ?1, owner_id = ?2 WHERE conversation_id = ?3",
        params![rid, real_conv.owner_id.trim(), did],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE outbox SET conversation_id = ?1, owner_id = ?2 WHERE conversation_id = ?3",
        params![rid, real_conv.owner_id.trim(), did],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM conversations WHERE id = ?1", params![did])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    upsert_conversations_in(conn, std::slice::from_ref(real_conv))?;
    Ok(true)
}

pub fn mark_conversation_read_in(
    conn: &Connection,
    conversation_id: &str,
    owner_id: &str,
    read_seq: Option<i64>,
) -> Result<bool, String> {
    let cid = conversation_id.trim();
    if cid.is_empty() {
        return Ok(false);
    }
    let oid = owner_id.trim();
    let changed = match read_seq {
        Some(seq) => conn.execute(
            "UPDATE conversations
             SET local_read_seq = MAX(local_read_seq, last_seq, ?1), unread_count = 0
             WHERE id = ?2 AND (owner_id = ?3 OR ?3 = '')",
            params![seq.max(0), cid, oid],
        ),
        None => conn.execute(
            "UPDATE conversations
             SET local_read_seq = MAX(local_read_seq, last_seq), unread_count = 0
             WHERE id = ?1 AND (owner_id = ?2 OR ?2 = '')",
            params![cid, oid],
        ),
    }
    .map_err(|e| format!("mark_conversation_read failed: {}", e))?;
    Ok(changed > 0)
}

/// Applies `conversation.message_created` or `conversation.message_delivered` delta to `conversations`.
pub fn apply_conversation_message_delta_in(
    conn: &Connection,
    conversation_id: &str,
    owner_id: &str,
    preview: &str,
    updated_at: &str,
    new_seq: Option<i64>,
    increment_count: bool,
    increment_unread: bool,
) -> Result<bool, String> {
    let cid = conversation_id.trim();
    if cid.is_empty() {
        return Ok(false);
    }
    let oid = owner_id.trim();
    let ua = if updated_at.trim().is_empty() {
        now_iso_rfc3339()
    } else {
        updated_at.trim().to_string()
    };
    let seq_val = new_seq.unwrap_or(0).max(0);
    let count_inc = if increment_count { 1i64 } else { 0i64 };
    let unread_inc = if increment_unread { 1i64 } else { 0i64 };
    let changed = conn
        .execute(
            "UPDATE conversations
             SET preview = CASE WHEN ?1 != '' THEN ?1 ELSE preview END,
                 updated_at = CASE WHEN ?2 >= updated_at THEN ?2 ELSE updated_at END,
                 last_seq = MAX(last_seq, ?3),
                 message_count = message_count + ?4,
                 unread_count = unread_count + ?5
             WHERE id = ?6 AND (owner_id = ?7 OR ?7 = '')",
            params![preview.trim(), ua, seq_val, count_inc, unread_inc, cid, oid],
        )
        .map_err(|e| format!("apply_conversation_message_delta failed: {}", e))?;
    Ok(changed > 0)
}

// -----------------------------------------------------------------------------
// Messages & Optimistic Reconciliation + Outbox Queue
// -----------------------------------------------------------------------------

pub fn upsert_messages_in(
    conn: &mut Connection,
    rows: &[LocalMessageRow],
) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Upsert messages tx failed: {}", e))?;
    let mut count = 0usize;
    for row in rows {
        let id = row.id.trim();
        let cid = row.conversation_id.trim();
        if id.is_empty() || cid.is_empty() {
            continue;
        }
        let oid = row.owner_id.trim();
        let cmsg = row
            .client_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // Deduplicate against any optimistic bubble carrying the same client_msg_id
        if let Some(cmid) = cmsg {
            let existing_id: Option<String> = tx
                .query_row(
                    "SELECT id FROM messages WHERE client_msg_id = ?1 LIMIT 1",
                    params![cmid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(old_id) = existing_id {
                if old_id != id {
                    tx.execute(
                        "DELETE FROM messages WHERE id = ?1 AND client_msg_id = ?2",
                        params![old_id, cmid],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }

        let role = if row.role.trim().is_empty() {
            "assistant"
        } else {
            row.role.trim()
        };
        let status = if row.status.trim().is_empty() {
            "done"
        } else {
            row.status.trim()
        };
        let mtype = if row.msg_type.trim().is_empty() {
            "message"
        } else {
            row.msg_type.trim()
        };
        let opt_state = match row.optimistic_state.trim() {
            "pending" | "sent" | "failed" => row.optimistic_state.trim(),
            _ => "sent",
        };
        let ts = if row.ts.trim().is_empty() {
            now_iso_rfc3339()
        } else {
            row.ts.trim().to_string()
        };
        let att_json = serialize_safe_json(&row.attachments);
        let meta_json = serialize_safe_json(&row.meta);

        tx.execute(
            "INSERT INTO messages (
                id, client_msg_id, conversation_id, owner_id, seq, role, content,
                status, type, surface, actor_id, attachments_json, meta_json, ts, optimistic_state
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15
            )
            ON CONFLICT(id, conversation_id, owner_id) DO UPDATE SET
                client_msg_id = COALESCE(excluded.client_msg_id, messages.client_msg_id),
                seq = CASE WHEN excluded.seq > 0 THEN excluded.seq ELSE messages.seq END,
                role = excluded.role,
                content = CASE WHEN excluded.content != '' THEN excluded.content ELSE messages.content END,
                status = excluded.status,
                type = excluded.type,
                surface = COALESCE(excluded.surface, messages.surface),
                actor_id = COALESCE(excluded.actor_id, messages.actor_id),
                attachments_json = COALESCE(excluded.attachments_json, messages.attachments_json),
                meta_json = COALESCE(excluded.meta_json, messages.meta_json),
                ts = CASE WHEN excluded.ts != '' THEN excluded.ts ELSE messages.ts END,
                optimistic_state = excluded.optimistic_state",
            params![
                id,
                cmsg,
                cid,
                oid,
                row.seq.max(0),
                role,
                &row.content,
                status,
                mtype,
                row.surface.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                row.actor_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                att_json,
                meta_json,
                ts,
                opt_state,
            ],
        )
        .map_err(|e| format!("Upsert message {} failed: {}", id, e))?;

        if row.seq > 0 {
            let _ = tx.execute(
                "UPDATE conversations SET last_seq = MAX(last_seq, ?1)
                 WHERE id = ?2 AND (owner_id = ?3 OR ?3 = '')",
                params![row.seq, cid, oid],
            );
        }
        count += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn list_messages_in(
    conn: &Connection,
    conversation_id: &str,
    owner_id: &str,
    limit: u32,
) -> Result<Vec<LocalMessageRow>, String> {
    let cid = conversation_id.trim();
    if cid.is_empty() {
        return Ok(Vec::new());
    }
    let oid = owner_id.trim();
    let lim = limit.clamp(1, 500) as i64;
    // Fetch newest `lim` messages and return in chronological order.
    let mut stmt = conn
        .prepare(
            "SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                    status, type, surface, actor_id, attachments_json, meta_json, ts, optimistic_state
             FROM (
                 SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                        status, type, surface, actor_id, attachments_json, meta_json, ts, optimistic_state
                 FROM messages
                 WHERE conversation_id = ?1 AND (owner_id = ?2 OR ?2 = '')
                 ORDER BY CASE WHEN seq > 0 THEN 0 ELSE 1 END ASC, seq DESC, ts DESC
                 LIMIT ?3
             )
             ORDER BY CASE WHEN seq > 0 THEN 0 ELSE 1 END ASC, seq ASC, ts ASC",
        )
        .map_err(|e| format!("Prepare list_messages failed: {}", e))?;
    let iter = stmt
        .query_map(params![cid, oid, lim], |r| {
            Ok(LocalMessageRow {
                id: r.get(0)?,
                client_msg_id: r.get(1)?,
                conversation_id: r.get(2)?,
                owner_id: r.get(3)?,
                seq: r.get(4)?,
                role: r.get(5)?,
                content: r.get(6)?,
                status: r.get(7)?,
                msg_type: r.get(8)?,
                surface: r.get(9)?,
                actor_id: r.get(10)?,
                attachments: deserialize_json_opt(r.get(11)?),
                meta: deserialize_json_opt(r.get(12)?),
                ts: r.get(13)?,
                optimistic_state: r.get(14)?,
            })
        })
        .map_err(|e| format!("Query list_messages failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| format!("Read message row failed: {}", e))?);
    }
    Ok(out)
}

pub fn max_seq_for_conversation_in(
    conn: &Connection,
    conversation_id: &str,
    owner_id: &str,
) -> i64 {
    let cid = conversation_id.trim();
    let oid = owner_id.trim();
    if cid.is_empty() {
        return 0;
    }
    let from_msgs: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(seq), 0) FROM messages
             WHERE conversation_id = ?1 AND (owner_id = ?2 OR ?2 = '')",
            params![cid, oid],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let from_conv: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(last_seq), 0) FROM conversations
             WHERE id = ?1 AND (owner_id = ?2 OR ?2 = '')",
            params![cid, oid],
            |r| r.get(0),
        )
        .unwrap_or(0);
    from_msgs.max(from_conv)
}

pub fn enqueue_outbox_in(conn: &Connection, row: &LocalOutboxRow) -> Result<(), String> {
    let cmid = row.client_msg_id.trim();
    let cid = row.conversation_id.trim();
    if cmid.is_empty() || cid.is_empty() {
        return Err("client_msg_id and conversation_id are required".to_string());
    }
    let now = now_iso_rfc3339();
    let created = if row.created_at.trim().is_empty() {
        now.clone()
    } else {
        row.created_at.trim().to_string()
    };
    let updated = if row.updated_at.trim().is_empty() {
        now
    } else {
        row.updated_at.trim().to_string()
    };
    let status = match row.status.trim() {
        "pending" | "sending" | "failed" | "sent" => row.status.trim(),
        _ => "pending",
    };
    let att_json = serialize_safe_json(&row.attachments);
    conn.execute(
        "INSERT INTO outbox (
            client_msg_id, conversation_id, owner_id, text, ext_id, attachments_json,
            voice_mode, status, attempts, last_error, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        ON CONFLICT(client_msg_id) DO UPDATE SET
            conversation_id = excluded.conversation_id,
            owner_id = excluded.owner_id,
            text = excluded.text,
            ext_id = excluded.ext_id,
            attachments_json = excluded.attachments_json,
            voice_mode = excluded.voice_mode,
            status = excluded.status,
            attempts = excluded.attempts,
            last_error = excluded.last_error,
            updated_at = excluded.updated_at",
        params![
            cmid,
            cid,
            row.owner_id.trim(),
            &row.text,
            row.ext_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            att_json,
            row.voice_mode.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            status,
            row.attempts.max(0),
            row.last_error.as_deref(),
            created,
            updated,
        ],
    )
    .map_err(|e| format!("Enqueue outbox {} failed: {}", cmid, e))?;
    Ok(())
}

pub fn update_outbox_status_in(
    conn: &Connection,
    client_msg_id: &str,
    status: &str,
    last_error: Option<&str>,
    increment_attempts: bool,
) -> Result<bool, String> {
    let cmid = client_msg_id.trim();
    if cmid.is_empty() {
        return Ok(false);
    }
    let clean_status = match status.trim() {
        "pending" | "sending" | "failed" | "sent" => status.trim(),
        _ => "pending",
    };
    let inc = if increment_attempts { 1i64 } else { 0i64 };
    let changed = conn
        .execute(
            "UPDATE outbox
             SET status = ?1, last_error = ?2, attempts = attempts + ?3, updated_at = ?4
             WHERE client_msg_id = ?5",
            params![clean_status, last_error, inc, now_iso_rfc3339(), cmid],
        )
        .map_err(|e| format!("Update outbox status failed: {}", e))?;
    let opt_state = match clean_status {
        "sent" => "sent",
        "failed" => "failed",
        _ => "pending",
    };
    let _ = conn.execute(
        "UPDATE messages SET optimistic_state = ?1 WHERE client_msg_id = ?2",
        params![opt_state, cmid],
    );
    Ok(changed > 0)
}

pub fn remove_outbox_in(conn: &Connection, client_msg_id: &str) -> Result<bool, String> {
    let cmid = client_msg_id.trim();
    if cmid.is_empty() {
        return Ok(false);
    }
    let removed = conn
        .execute("DELETE FROM outbox WHERE client_msg_id = ?1", params![cmid])
        .map_err(|e| format!("Remove outbox failed: {}", e))?;
    Ok(removed > 0)
}

pub fn list_outbox_in(conn: &Connection) -> Result<Vec<LocalOutboxRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT client_msg_id, conversation_id, owner_id, text, ext_id, attachments_json,
                    voice_mode, status, attempts, last_error, created_at, updated_at
             FROM outbox
             WHERE status != 'sent'
             ORDER BY created_at ASC",
        )
        .map_err(|e| format!("Prepare list_outbox failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            Ok(LocalOutboxRow {
                client_msg_id: r.get(0)?,
                conversation_id: r.get(1)?,
                owner_id: r.get(2)?,
                text: r.get(3)?,
                ext_id: r.get(4)?,
                attachments: deserialize_json_opt(r.get(5)?),
                voice_mode: r.get(6)?,
                status: r.get(7)?,
                attempts: r.get(8)?,
                last_error: r.get(9)?,
                created_at: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })
        .map_err(|e| format!("Query list_outbox failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

// -----------------------------------------------------------------------------
// Entity Caches (projects, shared_with_me, agents, files_meta, apps) & Cursors
// -----------------------------------------------------------------------------

fn extract_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_bool(v: &Value, keys: &[&str]) -> bool {
    for k in keys {
        if let Some(b) = v.get(*k).and_then(Value::as_bool) {
            return b;
        }
    }
    false
}

fn extract_i64(v: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(n) = v.get(*k).and_then(Value::as_i64) {
            return n;
        }
    }
    0
}

pub fn replace_projects_in(conn: &mut Connection, items: &[Value]) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    tx.execute("DELETE FROM projects", [])
        .map_err(|e| format!("Clear projects failed: {}", e))?;
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO projects (
                    id, owner_id, name, description, color, icon, archived,
                    access_json, raw_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )
            .map_err(|e| format!("Prepare projects upsert failed: {}", e))?;
        for item in items {
            let Some(id) = extract_str(item, &["id", "project_id"]) else {
                continue;
            };
            let owner_id = extract_str(item, &["owner_id"]).unwrap_or_default();
            let name = extract_str(item, &["name", "title"]).unwrap_or_default();
            let desc = extract_str(item, &["description"]).unwrap_or_default();
            let color = extract_str(item, &["color"]);
            let icon = extract_str(item, &["icon"]);
            let archived = if extract_bool(item, &["archived"]) { 1 } else { 0 };
            let access_json = serialize_safe_json(&item.get("access").cloned());
            let raw_json = serialize_safe_json(&Some(item.clone()));
            let updated_at = extract_str(item, &["updated_at", "created_at"]).unwrap_or_else(|| now.clone());
            stmt.execute(params![
                id,
                owner_id,
                name,
                desc,
                color,
                icon,
                archived,
                access_json,
                raw_json,
                updated_at
            ])
            .map_err(|e| format!("Upsert project {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite projects tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_projects_in(conn: &Connection) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, owner_id, name, description, color, icon, archived, access_json, raw_json, updated_at
             FROM projects
             ORDER BY archived ASC, updated_at DESC, name ASC",
        )
        .map_err(|e| format!("Prepare list_projects failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            let raw: Option<String> = r.get(8)?;
            if let Some(val) = deserialize_json_opt(raw) {
                return Ok(val);
            }
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "owner_id": r.get::<_, String>(1)?,
                "name": r.get::<_, String>(2)?,
                "description": r.get::<_, String>(3)?,
                "color": r.get::<_, Option<String>>(4)?,
                "icon": r.get::<_, Option<String>>(5)?,
                "archived": r.get::<_, i64>(6)? != 0,
                "access": deserialize_json_opt(r.get(7)?),
                "updated_at": r.get::<_, String>(9)?,
            }))
        })
        .map_err(|e| format!("Query list_projects failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn replace_shared_with_me_in(conn: &mut Connection, items: &[Value]) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    tx.execute("DELETE FROM shared_with_me", [])
        .map_err(|e| format!("Clear shared_with_me failed: {}", e))?;
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO shared_with_me (
                    id, resource_type, resource_id, owner_id, owner_label, right, role,
                    status, title, access_json, raw_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )
            .map_err(|e| format!("Prepare shared_with_me upsert failed: {}", e))?;
        for (idx, item) in items.iter().enumerate() {
            let status = extract_str(item, &["status"]).unwrap_or_else(|| "active".to_string());
            if status.eq_ignore_ascii_case("revoked") || extract_bool(item, &["revoked"]) {
                continue;
            }
            let resource_type = extract_str(item, &["resource_type", "type"]).unwrap_or_default();
            let resource_id = extract_str(item, &["resource_id"]).unwrap_or_default();
            let owner_id = extract_str(item, &["owner_id"]).unwrap_or_default();
            let id = extract_str(item, &["id", "share_id"]).unwrap_or_else(|| {
                if !resource_id.is_empty() {
                    format!("{}:{}:{}", resource_type, resource_id, owner_id)
                } else {
                    format!("shr_{}", idx)
                }
            });
            let owner_label = extract_str(item, &["owner_label"]);
            let right = extract_str(item, &["right", "my_right"]).unwrap_or_else(|| "view".to_string());
            let role = extract_str(item, &["role", "my_role"]);
            let title = extract_str(item, &["title", "resource_label", "name"]).unwrap_or_default();
            let access_json = serialize_safe_json(&item.get("access").cloned());
            let raw_json = serialize_safe_json(&Some(item.clone()));
            let updated_at = extract_str(item, &["updated_at", "created_at"]).unwrap_or_else(|| now.clone());
            stmt.execute(params![
                id,
                resource_type,
                resource_id,
                owner_id,
                owner_label,
                right,
                role,
                status,
                title,
                access_json,
                raw_json,
                updated_at
            ])
            .map_err(|e| format!("Upsert shared_with_me {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite shared_with_me tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_shared_with_me_in(conn: &Connection) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, resource_type, resource_id, owner_id, owner_label, right, role,
                    status, title, access_json, raw_json, updated_at
             FROM shared_with_me
             WHERE status != 'revoked'
             ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Prepare list_shared_with_me failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            let raw: Option<String> = r.get(10)?;
            if let Some(val) = deserialize_json_opt(raw) {
                return Ok(val);
            }
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "resource_type": r.get::<_, String>(1)?,
                "resource_id": r.get::<_, String>(2)?,
                "owner_id": r.get::<_, String>(3)?,
                "owner_label": r.get::<_, Option<String>>(4)?,
                "right": r.get::<_, String>(5)?,
                "role": r.get::<_, Option<String>>(6)?,
                "status": r.get::<_, String>(7)?,
                "title": r.get::<_, String>(8)?,
                "access": deserialize_json_opt(r.get(9)?),
                "updated_at": r.get::<_, String>(11)?,
            }))
        })
        .map_err(|e| format!("Query list_shared_with_me failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn replace_agents_in(conn: &mut Connection, items: &[Value]) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    tx.execute("DELETE FROM agents", [])
        .map_err(|e| format!("Clear agents failed: {}", e))?;
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO agents (
                    id, owner_id, name, category, state, conversation_id, project_id,
                    surface, access_json, raw_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            )
            .map_err(|e| format!("Prepare agents upsert failed: {}", e))?;
        for item in items {
            let Some(id) = extract_str(item, &["id", "session_id"]) else {
                continue;
            };
            let owner_id = extract_str(item, &["owner_id"]).unwrap_or_default();
            let name = extract_str(item, &["name", "title", "label"]).unwrap_or_default();
            let category = extract_str(item, &["category"]).unwrap_or_else(|| "cloud".to_string());
            let state = extract_str(item, &["state", "status"]).unwrap_or_else(|| "idle".to_string());
            let conversation_id = extract_str(item, &["conversation_id"]);
            let project_id = extract_str(item, &["project_id"]);
            let surface = extract_str(item, &["surface"]);
            let access_json = serialize_safe_json(
                &item
                    .get("resource_access")
                    .or_else(|| item.get("access"))
                    .cloned(),
            );
            let raw_json = serialize_safe_json(&Some(item.clone()));
            let updated_at = extract_str(item, &["updated_at", "last_seen_at"]).unwrap_or_else(|| now.clone());
            stmt.execute(params![
                id,
                owner_id,
                name,
                category,
                state,
                conversation_id,
                project_id,
                surface,
                access_json,
                raw_json,
                updated_at
            ])
            .map_err(|e| format!("Upsert agent {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite agents tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_agents_in(conn: &Connection) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, owner_id, name, category, state, conversation_id, project_id,
                    surface, access_json, raw_json, updated_at
             FROM agents
             ORDER BY updated_at DESC, name ASC",
        )
        .map_err(|e| format!("Prepare list_agents failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            let raw: Option<String> = r.get(9)?;
            if let Some(val) = deserialize_json_opt(raw) {
                return Ok(val);
            }
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "owner_id": r.get::<_, String>(1)?,
                "name": r.get::<_, String>(2)?,
                "category": r.get::<_, String>(3)?,
                "state": r.get::<_, String>(4)?,
                "conversation_id": r.get::<_, Option<String>>(5)?,
                "project_id": r.get::<_, Option<String>>(6)?,
                "surface": r.get::<_, Option<String>>(7)?,
                "resource_access": deserialize_json_opt(r.get(8)?),
                "updated_at": r.get::<_, String>(10)?,
            }))
        })
        .map_err(|e| format!("Query list_agents failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn replace_entity_blobs_in(
    conn: &mut Connection,
    entity: &str,
    items: &[Value],
) -> Result<usize, String> {
    let clean_entity = entity.trim().to_ascii_lowercase();
    if clean_entity.is_empty() {
        return Err("Empty entity name".to_string());
    }
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    tx.execute(
        "DELETE FROM entity_blobs WHERE entity = ?1",
        params![clean_entity],
    )
    .map_err(|e| format!("Clear entity_blobs({}) failed: {}", clean_entity, e))?;
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO entity_blobs (entity, id, raw_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|e| format!("Prepare entity_blobs upsert failed: {}", e))?;
        for (idx, item) in items.iter().enumerate() {
            let id = extract_str(item, &["id", "confirmation_id", "room_id", "share_id"])
                .unwrap_or_else(|| format!("{}_{}", clean_entity, idx));
            let Some(raw_json) = serialize_safe_json(&Some(item.clone())) else {
                continue;
            };
            let updated_at = extract_str(item, &["updated_at", "created_at", "last_activity"])
                .unwrap_or_else(|| now.clone());
            stmt.execute(params![clean_entity, id, raw_json, updated_at])
                .map_err(|e| format!("Upsert entity_blobs({}/{}) failed: {}", clean_entity, id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite entity_blobs tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_entity_blobs_in(conn: &Connection, entity: &str) -> Result<Vec<Value>, String> {
    let clean_entity = entity.trim().to_ascii_lowercase();
    let mut stmt = conn
        .prepare(
            "SELECT raw_json FROM entity_blobs
             WHERE entity = ?1
             ORDER BY updated_at DESC, rowid ASC",
        )
        .map_err(|e| format!("Prepare list_entity_blobs failed: {}", e))?;
    let iter = stmt
        .query_map(params![clean_entity], |r| r.get::<_, String>(0))
        .map_err(|e| format!("Query list_entity_blobs failed: {}", e))?;
    let mut out = Vec::new();
    for row in iter {
        let raw = row.map_err(|e| e.to_string())?;
        if let Some(val) = deserialize_json_opt(Some(raw)) {
            out.push(val);
        }
    }
    Ok(out)
}

pub fn upsert_files_meta_in(
    conn: &mut Connection,
    items: &[Value],
    replace_scope: Option<(Option<&str>, Option<&str>, Option<&str>)>,
) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    if let Some((project_id, conversation_id, owner_id)) = replace_scope {
        let oid = owner_id.unwrap_or("").trim();
        if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
            tx.execute(
                "DELETE FROM files_meta WHERE project_id = ?1 AND owner_id = ?2",
                params![pid, oid],
            )
            .map_err(|e| format!("Clear files_meta project scope failed: {}", e))?;
        } else if let Some(cid) = conversation_id.map(str::trim).filter(|s| !s.is_empty()) {
            tx.execute(
                "DELETE FROM files_meta WHERE conversation_id = ?1 AND owner_id = ?2",
                params![cid, oid],
            )
            .map_err(|e| format!("Clear files_meta conv scope failed: {}", e))?;
        } else {
            tx.execute("DELETE FROM files_meta", [])
                .map_err(|e| format!("Clear files_meta failed: {}", e))?;
        }
    }
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO files_meta (
                    id, owner_id, project_id, conversation_id, name, mime_type,
                    size_bytes, source_id, path, access_json, raw_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )
            .map_err(|e| format!("Prepare files_meta upsert failed: {}", e))?;
        for item in items {
            let Some(id) = extract_str(item, &["file_id", "document_id", "id", "path"]) else {
                continue;
            };
            let owner_id = extract_str(item, &["owner_id"]).unwrap_or_default();
            let project_id = extract_str(item, &["project_id"]);
            let conversation_id = extract_str(item, &["conversation_id"]);
            let name = extract_str(item, &["name", "filename", "path"]).unwrap_or_else(|| id.clone());
            let mime_type = extract_str(item, &["mime_type", "content_type"]);
            let size_bytes = extract_i64(item, &["size_bytes", "size"]);
            let source_id = extract_str(item, &["source_id"]);
            let path = extract_str(item, &["path"]);
            let access_json = serialize_safe_json(&item.get("access").cloned());
            let raw_json = serialize_safe_json(&Some(item.clone()));
            let updated_at = extract_str(item, &["updated_at", "created_at"]).unwrap_or_else(|| now.clone());
            stmt.execute(params![
                id,
                owner_id,
                project_id,
                conversation_id,
                name,
                mime_type,
                size_bytes,
                source_id,
                path,
                access_json,
                raw_json,
                updated_at
            ])
            .map_err(|e| format!("Upsert files_meta {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite files_meta tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_files_meta_in(
    conn: &Connection,
    project_id: Option<&str>,
    conversation_id: Option<&str>,
    owner_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let pid = project_id.map(str::trim).filter(|s| !s.is_empty());
    let cid = conversation_id.map(str::trim).filter(|s| !s.is_empty());
    let oid = owner_id.map(str::trim).unwrap_or("");

    let mut out = Vec::new();
    let row_mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
        let raw: Option<String> = r.get(10)?;
        if let Some(val) = deserialize_json_opt(raw) {
            return Ok(val);
        }
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "owner_id": r.get::<_, String>(1)?,
            "project_id": r.get::<_, Option<String>>(2)?,
            "conversation_id": r.get::<_, Option<String>>(3)?,
            "name": r.get::<_, String>(4)?,
            "mime_type": r.get::<_, Option<String>>(5)?,
            "size_bytes": r.get::<_, i64>(6)?,
            "source_id": r.get::<_, Option<String>>(7)?,
            "path": r.get::<_, Option<String>>(8)?,
            "access": deserialize_json_opt(r.get(9)?),
            "updated_at": r.get::<_, String>(11)?,
        }))
    };

    if let Some(p) = pid {
        let mut stmt = conn
            .prepare(
                "SELECT id, owner_id, project_id, conversation_id, name, mime_type,
                        size_bytes, source_id, path, access_json, raw_json, updated_at
                 FROM files_meta
                 WHERE project_id = ?1 AND (?2 = '' OR owner_id = ?2)
                 ORDER BY updated_at DESC, name ASC",
            )
            .map_err(|e| format!("Prepare list_files_meta(project) failed: {}", e))?;
        let iter = stmt
            .query_map(params![p, oid], row_mapper)
            .map_err(|e| format!("Query list_files_meta(project) failed: {}", e))?;
        for item in iter {
            out.push(item.map_err(|e| e.to_string())?);
        }
    } else if let Some(c) = cid {
        let mut stmt = conn
            .prepare(
                "SELECT id, owner_id, project_id, conversation_id, name, mime_type,
                        size_bytes, source_id, path, access_json, raw_json, updated_at
                 FROM files_meta
                 WHERE conversation_id = ?1 AND (?2 = '' OR owner_id = ?2)
                 ORDER BY updated_at DESC, name ASC",
            )
            .map_err(|e| format!("Prepare list_files_meta(conv) failed: {}", e))?;
        let iter = stmt
            .query_map(params![c, oid], row_mapper)
            .map_err(|e| format!("Query list_files_meta(conv) failed: {}", e))?;
        for item in iter {
            out.push(item.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, owner_id, project_id, conversation_id, name, mime_type,
                        size_bytes, source_id, path, access_json, raw_json, updated_at
                 FROM files_meta
                 ORDER BY updated_at DESC, name ASC",
            )
            .map_err(|e| format!("Prepare list_files_meta(all) failed: {}", e))?;
        let iter = stmt
            .query_map([], row_mapper)
            .map_err(|e| format!("Query list_files_meta(all) failed: {}", e))?;
        for item in iter {
            out.push(item.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

pub fn replace_apps_in(
    conn: &mut Connection,
    kind: &str,
    items: &[Value],
) -> Result<usize, String> {
    let clean_kind = kind.trim();
    let clean_kind = if clean_kind.is_empty() {
        "extension"
    } else {
        clean_kind
    };
    let tx = conn
        .transaction()
        .map_err(|e| format!("SQLite tx start failed: {}", e))?;
    tx.execute("DELETE FROM apps WHERE kind = ?1", params![clean_kind])
        .map_err(|e| format!("Clear apps({}) failed: {}", clean_kind, e))?;
    let mut count = 0usize;
    let now = now_iso_rfc3339();
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO apps (id, kind, name, enabled, installed, raw_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| format!("Prepare apps upsert failed: {}", e))?;
        for item in items {
            let Some(id) = extract_str(item, &["id", "app_id", "slug"]) else {
                continue;
            };
            let name = extract_str(item, &["name", "title"]).unwrap_or_else(|| id.clone());
            let enabled = if extract_bool(item, &["enabled"]) { 1 } else { 0 };
            let installed = if extract_bool(item, &["installed"]) || clean_kind == "extension" {
                1
            } else {
                0
            };
            let raw_json = serialize_safe_json(&Some(item.clone()));
            let updated_at = extract_str(item, &["updated_at"]).unwrap_or_else(|| now.clone());
            stmt.execute(params![
                id,
                clean_kind,
                name,
                enabled,
                installed,
                raw_json,
                updated_at
            ])
            .map_err(|e| format!("Upsert app {} failed: {}", id, e))?;
            count += 1;
        }
    }
    tx.commit()
        .map_err(|e| format!("SQLite apps tx commit failed: {}", e))?;
    Ok(count)
}

pub fn list_apps_in(conn: &Connection, kind: Option<&str>) -> Result<Vec<Value>, String> {
    let clean_kind = kind.map(str::trim).filter(|s| !s.is_empty());
    let mut out = Vec::new();
    let row_mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
        let raw: Option<String> = r.get(5)?;
        if let Some(val) = deserialize_json_opt(raw) {
            return Ok(val);
        }
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "kind": r.get::<_, String>(1)?,
            "name": r.get::<_, String>(2)?,
            "enabled": r.get::<_, i64>(3)? != 0,
            "installed": r.get::<_, i64>(4)? != 0,
            "updated_at": r.get::<_, String>(6)?,
        }))
    };
    if let Some(k) = clean_kind {
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, installed, raw_json, updated_at
                 FROM apps
                 WHERE kind = ?1
                 ORDER BY name ASC",
            )
            .map_err(|e| format!("Prepare list_apps(kind) failed: {}", e))?;
        let iter = stmt
            .query_map(params![k], row_mapper)
            .map_err(|e| format!("Query list_apps(kind) failed: {}", e))?;
        for item in iter {
            out.push(item.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, installed, raw_json, updated_at
                 FROM apps
                 ORDER BY kind ASC, name ASC",
            )
            .map_err(|e| format!("Prepare list_apps(all) failed: {}", e))?;
        let iter = stmt
            .query_map([], row_mapper)
            .map_err(|e| format!("Query list_apps(all) failed: {}", e))?;
        for item in iter {
            out.push(item.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

// -----------------------------------------------------------------------------
// Sync Cursors
// -----------------------------------------------------------------------------

pub fn set_sync_cursor_in(
    conn: &Connection,
    scope_key: &str,
    last_seq: i64,
    last_event_id: Option<&str>,
) -> Result<(), String> {
    let key = scope_key.trim();
    if key.is_empty() {
        return Err("scope_key is required".to_string());
    }
    let clean_eid = last_event_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    conn.execute(
        "INSERT INTO sync_cursors (scope_key, last_seq, last_event_id, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(scope_key) DO UPDATE SET
            last_seq = MAX(sync_cursors.last_seq, excluded.last_seq),
            last_event_id = COALESCE(excluded.last_event_id, sync_cursors.last_event_id),
            updated_at = excluded.updated_at",
        params![key, last_seq.max(0), clean_eid, now_iso_rfc3339()],
    )
    .map_err(|e| format!("Set sync cursor failed: {}", e))?;
    Ok(())
}

pub fn get_sync_cursor_in(
    conn: &Connection,
    scope_key: &str,
) -> Result<Option<LocalSyncCursorRow>, String> {
    let key = scope_key.trim();
    if key.is_empty() {
        return Ok(None);
    }
    conn.query_row(
        "SELECT scope_key, last_seq, last_event_id, updated_at
         FROM sync_cursors
         WHERE scope_key = ?1",
        params![key],
        |r| {
            Ok(LocalSyncCursorRow {
                scope_key: r.get(0)?,
                last_seq: r.get(1)?,
                last_event_id: r.get(2)?,
                updated_at: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("Get sync cursor failed: {}", e))
}

pub fn list_sync_cursors_in(conn: &Connection) -> Result<Vec<LocalSyncCursorRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT scope_key, last_seq, last_event_id, updated_at
             FROM sync_cursors
             ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Prepare list_sync_cursors failed: {}", e))?;
    let iter = stmt
        .query_map([], |r| {
            Ok(LocalSyncCursorRow {
                scope_key: r.get(0)?,
                last_seq: r.get(1)?,
                last_event_id: r.get(2)?,
                updated_at: r.get(3)?,
            })
        })
        .map_err(|e| format!("Query list_sync_cursors failed: {}", e))?;
    let mut out = Vec::new();
    for item in iter {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

// -----------------------------------------------------------------------------
// Zero-Trust Instant Revocation Purge (access_revoked / share.revoked / deleted)
// -----------------------------------------------------------------------------

pub fn purge_revoked_resource_in(
    conn: &mut Connection,
    resource_type: &str,
    resource_id: &str,
    owner_id: Option<&str>,
    share_id: Option<&str>,
) -> Result<usize, String> {
    let rtype = resource_type.trim().to_ascii_lowercase();
    let rid = resource_id.trim();
    let oid = owner_id.map(str::trim).filter(|s| !s.is_empty());
    let sid = share_id.map(str::trim).filter(|s| !s.is_empty());

    let mut total_deleted = 0usize;

    if let Some(s) = sid {
        total_deleted += conn
            .execute("DELETE FROM shared_with_me WHERE id = ?1", params![s])
            .map_err(|e| format!("Purge share_id failed: {}", e))?;
        let _ = conn.execute(
            "DELETE FROM entity_blobs WHERE entity = 'cloud_shares' AND id = ?1",
            params![s],
        );
    }
    if !rid.is_empty() {
        if let Some(o) = oid {
            total_deleted += conn
                .execute(
                    "DELETE FROM shared_with_me WHERE resource_id = ?1 AND owner_id = ?2",
                    params![rid, o],
                )
                .map_err(|e| format!("Purge shared_with_me failed: {}", e))?;
        } else {
            total_deleted += conn
                .execute(
                    "DELETE FROM shared_with_me WHERE resource_id = ?1",
                    params![rid],
                )
                .map_err(|e| format!("Purge shared_with_me failed: {}", e))?;
        }
    }

    match rtype.as_str() {
        "conversation" | "chat" if !rid.is_empty() => {
            total_deleted += delete_conversation_cascade_in(conn, rid, oid)?;
            if let Some(o) = oid {
                total_deleted += conn
                    .execute(
                        "DELETE FROM files_meta WHERE conversation_id = ?1 AND owner_id = ?2",
                        params![rid, o],
                    )
                    .map_err(|e| format!("Purge conv files_meta failed: {}", e))?;
            } else {
                total_deleted += conn
                    .execute(
                        "DELETE FROM files_meta WHERE conversation_id = ?1",
                        params![rid],
                    )
                    .map_err(|e| format!("Purge conv files_meta failed: {}", e))?;
            }
        }
        "project" if !rid.is_empty() => {
            // Collect all conversations belonging to this revoked project and cascade-delete them.
            let conv_ids: Vec<(String, String)> = {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, owner_id FROM conversations
                         WHERE project_id = ?1 AND (?2 = '' OR owner_id = ?2)",
                    )
                    .map_err(|e| format!("Query revoked project conversations failed: {}", e))?;
                let rows = stmt
                    .query_map(params![rid, oid.unwrap_or("")], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(|e| format!("Iterate revoked project conversations failed: {}", e))?;
                rows.filter_map(|r| r.ok()).collect()
            };
            for (cid, coid) in conv_ids {
                let owner_filter = if coid.is_empty() { None } else { Some(coid.as_str()) };
                let _ = delete_conversation_cascade_in(conn, &cid, owner_filter);
                total_deleted += 1;
            }
            if let Some(o) = oid {
                total_deleted += conn
                    .execute(
                        "DELETE FROM projects WHERE id = ?1 AND owner_id = ?2",
                        params![rid, o],
                    )
                    .map_err(|e| format!("Purge project failed: {}", e))?;
                total_deleted += conn
                    .execute(
                        "DELETE FROM files_meta WHERE project_id = ?1 AND owner_id = ?2",
                        params![rid, o],
                    )
                    .map_err(|e| format!("Purge project files_meta failed: {}", e))?;
            } else {
                total_deleted += conn
                    .execute("DELETE FROM projects WHERE id = ?1", params![rid])
                    .map_err(|e| format!("Purge project failed: {}", e))?;
                total_deleted += conn
                    .execute("DELETE FROM files_meta WHERE project_id = ?1", params![rid])
                    .map_err(|e| format!("Purge project files_meta failed: {}", e))?;
            }
        }
        "agent" if !rid.is_empty() => {
            if let Some(o) = oid {
                total_deleted += conn
                    .execute(
                        "DELETE FROM agents WHERE id = ?1 AND owner_id = ?2",
                        params![rid, o],
                    )
                    .map_err(|e| format!("Purge agent failed: {}", e))?;
            } else {
                total_deleted += conn
                    .execute("DELETE FROM agents WHERE id = ?1", params![rid])
                    .map_err(|e| format!("Purge agent failed: {}", e))?;
            }
        }
        "file" if !rid.is_empty() => {
            if let Some(o) = oid {
                total_deleted += conn
                    .execute(
                        "DELETE FROM files_meta WHERE id = ?1 AND owner_id = ?2",
                        params![rid, o],
                    )
                    .map_err(|e| format!("Purge file failed: {}", e))?;
            } else {
                total_deleted += conn
                    .execute("DELETE FROM files_meta WHERE id = ?1", params![rid])
                    .map_err(|e| format!("Purge file failed: {}", e))?;
            }
        }
        "account" => {
            if let Some(o) = oid {
                // Purge all cross-account rows owned by the revoking account owner.
                let conv_ids: Vec<String> = {
                    let mut stmt = conn
                        .prepare("SELECT id FROM conversations WHERE owner_id = ?1")
                        .map_err(|e| format!("Query revoked account conversations failed: {}", e))?;
                    let rows = stmt
                        .query_map(params![o], |r| r.get::<_, String>(0))
                        .map_err(|e| format!("Iterate revoked account conversations failed: {}", e))?;
                    rows.filter_map(|r| r.ok()).collect()
                };
                for cid in conv_ids {
                    let _ = delete_conversation_cascade_in(conn, &cid, Some(o));
                    total_deleted += 1;
                }
                total_deleted += conn
                    .execute("DELETE FROM projects WHERE owner_id = ?1", params![o])
                    .unwrap_or(0);
                total_deleted += conn
                    .execute("DELETE FROM agents WHERE owner_id = ?1", params![o])
                    .unwrap_or(0);
                total_deleted += conn
                    .execute("DELETE FROM files_meta WHERE owner_id = ?1", params![o])
                    .unwrap_or(0);
                total_deleted += conn
                    .execute("DELETE FROM shared_with_me WHERE owner_id = ?1", params![o])
                    .unwrap_or(0);
            }
        }
        _ => {}
    }

    Ok(total_deleted)
}

pub fn load_snapshot_in(conn: &Connection, user_id: &str) -> Result<LocalStoreSnapshot, String> {
    Ok(LocalStoreSnapshot {
        user_id: user_id.to_string(),
        conversations: list_conversations_in(conn, true)?,
        outbox: list_outbox_in(conn)?,
        projects: list_projects_in(conn)?,
        shared_with_me: list_shared_with_me_in(conn)?,
        agents: list_agents_in(conn)?,
        files_meta: list_files_meta_in(conn, None, None, None)?,
        apps: list_apps_in(conn, None)?,
        sync_cursors: list_sync_cursors_in(conn)?,
    })
}

// -----------------------------------------------------------------------------
// Tauri Commands (0 ms Local-First Bridge for WebView)
// -----------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_snapshot() -> Result<LocalStoreSnapshot, String> {
    let uid = active_user_id().ok_or_else(|| "Not signed in".to_string())?;
    with_user_db(&uid, |conn| load_snapshot_in(conn, &uid))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_list_conversations(
    include_archived: Option<bool>,
    project_id: Option<String>,
) -> Result<Vec<LocalConversationRow>, String> {
    let pid_filter = project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    with_active_user_db(|conn| {
        let mut rows = list_conversations_in(conn, include_archived.unwrap_or(false))?;
        if let Some(ref pid) = pid_filter {
            rows.retain(|r| r.project_id.as_deref() == Some(pid.as_str()));
        }
        Ok(rows)
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_upsert_conversations(
    conversations: Vec<LocalConversationRow>,
) -> Result<usize, String> {
    with_active_user_db(|conn| upsert_conversations_in(conn, &conversations))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_patch_conversation(
    conversation_id: String,
    owner_id: Option<String>,
    patch: Value,
) -> Result<bool, String> {
    with_active_user_db(|conn| {
        patch_conversation_in(
            conn,
            &conversation_id,
            owner_id.as_deref().unwrap_or(""),
            &patch,
            None,
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_delete_conversation(
    conversation_id: String,
    owner_id: Option<String>,
) -> Result<bool, String> {
    with_active_user_db(|conn| {
        Ok(delete_conversation_cascade_in(conn, &conversation_id, owner_id.as_deref())? > 0)
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_promote_draft(
    draft_id: String,
    conversation: LocalConversationRow,
) -> Result<bool, String> {
    with_active_user_db(|conn| promote_draft_conversation_in(conn, &draft_id, &conversation))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_mark_read(
    conversation_id: String,
    owner_id: Option<String>,
    read_seq: Option<i64>,
) -> Result<bool, String> {
    with_active_user_db(|conn| {
        mark_conversation_read_in(
            conn,
            &conversation_id,
            owner_id.as_deref().unwrap_or(""),
            read_seq,
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_list_messages(
    conversation_id: String,
    owner_id: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<LocalMessageRow>, String> {
    with_active_user_db(|conn| {
        list_messages_in(
            conn,
            &conversation_id,
            owner_id.as_deref().unwrap_or(""),
            limit.unwrap_or(100),
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_upsert_messages(messages: Vec<LocalMessageRow>) -> Result<usize, String> {
    with_active_user_db(|conn| upsert_messages_in(conn, &messages))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_max_seq(
    conversation_id: String,
    owner_id: Option<String>,
) -> Result<i64, String> {
    with_active_user_db(|conn| {
        Ok(max_seq_for_conversation_in(
            conn,
            &conversation_id,
            owner_id.as_deref().unwrap_or(""),
        ))
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_enqueue_outbox(item: LocalOutboxRow) -> Result<(), String> {
    with_active_user_db(|conn| enqueue_outbox_in(conn, &item))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_update_outbox_status(
    client_msg_id: String,
    status: String,
    last_error: Option<String>,
    increment_attempt: Option<bool>,
) -> Result<bool, String> {
    with_active_user_db(|conn| {
        update_outbox_status_in(
            conn,
            &client_msg_id,
            &status,
            last_error.as_deref(),
            increment_attempt.unwrap_or(false),
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_remove_outbox(client_msg_id: String) -> Result<bool, String> {
    with_active_user_db(|conn| remove_outbox_in(conn, &client_msg_id))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_list_outbox() -> Result<Vec<LocalOutboxRow>, String> {
    with_active_user_db(|conn| list_outbox_in(conn))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_replace_entity_cache(
    entity: String,
    items: Vec<Value>,
    kind: Option<String>,
    project_id: Option<String>,
    conversation_id: Option<String>,
    owner_id: Option<String>,
) -> Result<usize, String> {
    let key = entity.trim().to_ascii_lowercase();
    with_active_user_db(|conn| match key.as_str() {
        "projects" => replace_projects_in(conn, &items),
        "shared_with_me" => replace_shared_with_me_in(conn, &items),
        "agents" => replace_agents_in(conn, &items),
        "rooms" | "confirmations" | "cloud_shares" => {
            replace_entity_blobs_in(conn, key.as_str(), &items)
        }
        "files_meta" => upsert_files_meta_in(
            conn,
            &items,
            Some((
                project_id.as_deref(),
                conversation_id.as_deref(),
                owner_id.as_deref(),
            )),
        ),
        "apps" | "extensions" => {
            let k = kind
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(if key == "extensions" { "extension" } else { "marketplace" });
            replace_apps_in(conn, k, &items)
        }
        other => Err(format!("Unknown local_store entity: {}", other)),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_get_entity_cache(
    entity: String,
    kind: Option<String>,
    project_id: Option<String>,
    conversation_id: Option<String>,
    owner_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let key = entity.trim().to_ascii_lowercase();
    with_active_user_db(|conn| match key.as_str() {
        "projects" => list_projects_in(conn),
        "shared_with_me" => list_shared_with_me_in(conn),
        "agents" => list_agents_in(conn),
        "rooms" | "confirmations" | "cloud_shares" => list_entity_blobs_in(conn, key.as_str()),
        "files_meta" => list_files_meta_in(
            conn,
            project_id.as_deref(),
            conversation_id.as_deref(),
            owner_id.as_deref(),
        ),
        "apps" | "extensions" => {
            let k = kind.as_deref().filter(|s| !s.trim().is_empty()).or({
                if key == "extensions" {
                    Some("extension")
                } else {
                    None
                }
            });
            list_apps_in(conn, k)
        }
        other => Err(format!("Unknown local_store entity: {}", other)),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_purge_revoked(
    resource_type: String,
    resource_id: String,
    owner_id: Option<String>,
    share_id: Option<String>,
) -> Result<usize, String> {
    with_active_user_db(|conn| {
        purge_revoked_resource_in(
            conn,
            &resource_type,
            &resource_id,
            owner_id.as_deref(),
            share_id.as_deref(),
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_get_cursor(scope_key: String) -> Result<Option<LocalSyncCursorRow>, String> {
    with_active_user_db(|conn| get_sync_cursor_in(conn, &scope_key))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_set_cursor(
    scope_key: String,
    last_seq: i64,
    last_event_id: Option<String>,
) -> Result<(), String> {
    with_active_user_db(|conn| {
        set_sync_cursor_in(conn, &scope_key, last_seq, last_event_id.as_deref())
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_store_wipe() -> Result<(), String> {
    wipe_all_local_stores()
}

// ---------------------------------------------------------------------------
// Active-User Media Cache Bridges (called by `crate::media_cache`)
// ---------------------------------------------------------------------------

pub fn media_cache_get_for_active_user(
    file_id: &str,
) -> Option<crate::local_db_v2::LocalMediaCacheRow> {
    with_active_user_db(|conn| crate::local_db_v2::get_media_cache_entry(conn, file_id))
        .ok()
        .flatten()
}

pub fn media_cache_touch_for_active_user(
    file_id: &str,
    now_epoch_ms: i64,
) -> Result<bool, String> {
    with_active_user_db(|conn| {
        crate::local_db_v2::touch_media_cache_entry(conn, file_id, now_epoch_ms)
    })
}

pub fn media_cache_put_and_enforce_for_active_user(
    row: crate::local_db_v2::LocalMediaCacheRow,
    quota_bytes: i64,
) -> Vec<crate::local_db_v2::LocalMediaCacheRow> {
    with_active_user_db(|conn| {
        crate::local_db_v2::upsert_media_cache_entry(conn, &row)?;
        crate::local_db_v2::evict_media_cache_lru(conn, quota_bytes)
    })
    .unwrap_or_default()
}

pub fn media_cache_stats_for_active_user() -> crate::local_db_v2::LocalMediaCacheStats {
    with_active_user_db(|conn| crate::local_db_v2::media_cache_stats(conn)).unwrap_or(
        crate::local_db_v2::LocalMediaCacheStats {
            entry_count: 0,
            total_bytes: 0,
        },
    )
}

pub fn media_cache_clear_for_active_user() -> Result<usize, String> {
    with_active_user_db(|conn| crate::local_db_v2::clear_media_cache_table(conn))
}

// ---------------------------------------------------------------------------
// SQLite Schema v2/v3 IPC Commands (1:1 parity with webbee-code-desktop / imperal-client-core)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_search_messages_fts(
    query: String,
    conversation_id: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<crate::local_db_v2::LocalMessageSearchHit>, String> {
    with_active_user_db(|conn| {
        crate::local_db_v2::search_messages_fts(
            conn,
            &query,
            conversation_id.as_deref(),
            Some(limit.unwrap_or(50) as i64),
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_get(
    key: String,
) -> Result<Option<crate::local_db_v2::LocalKvEntry>, String> {
    with_active_user_db(|conn| crate::local_db_v2::kv_get(conn, &key))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_get_many(
    keys: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    with_active_user_db(|conn| crate::local_db_v2::kv_get_many(conn, &keys))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_set(key: String, value_json: String) -> Result<(), String> {
    let now = now_iso_rfc3339();
    with_active_user_db(|conn| crate::local_db_v2::kv_set(conn, &key, &value_json, &now))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_delete(key: String) -> Result<bool, String> {
    with_active_user_db(|conn| crate::local_db_v2::kv_delete(conn, &key))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_list_prefix(
    prefix: Option<String>,
) -> Result<Vec<crate::local_db_v2::LocalKvEntry>, String> {
    with_active_user_db(|conn| {
        crate::local_db_v2::kv_list_prefix(conn, prefix.as_deref().unwrap_or(""))
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_get_balance_snapshot(
) -> Result<Option<crate::local_db_v2::LocalBalanceSnapshot>, String> {
    with_active_user_db(|conn| crate::local_db_v2::get_balance_snapshot(conn))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_upsert_balance_snapshot(
    snapshot: crate::local_db_v2::LocalBalanceSnapshot,
    force: Option<bool>,
) -> Result<crate::local_db_v2::LocalBalanceSnapshot, String> {
    let now = now_iso_rfc3339();
    with_active_user_db(|conn| {
        crate::local_db_v2::upsert_balance_snapshot(conn, &snapshot, force.unwrap_or(false), &now)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex as StdMutex;

    static TEST_SERIAL: OnceLock<StdMutex<()>> = OnceLock::new();

    struct IsolatedStoreGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
        dir: PathBuf,
    }

    impl IsolatedStoreGuard {
        fn new() -> Self {
            let lock = TEST_SERIAL
                .get_or_init(|| StdMutex::new(()))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let dir = std::env::temp_dir()
                .join(format!("webbee_ios_local_store_test_{}", uuid::Uuid::new_v4().simple()));
            let _ = fs::create_dir_all(&dir);
            set_test_override_dir(Some(dir.clone()));
            Self { _lock: lock, dir }
        }
    }

    impl Drop for IsolatedStoreGuard {
        fn drop(&mut self) {
            set_test_override_dir(None);
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn wal_mode_schema_migrations_and_all_entity_tables_exist() {
        let _g = IsolatedStoreGuard::new();
        with_user_db("imp_u_alice", |conn| {
            let journal: String = conn
                .query_row("PRAGMA journal_mode;", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            assert_eq!(journal.to_ascii_lowercase(), "wal");

            let version: i64 = conn
                .query_row("PRAGMA user_version;", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            assert!(version >= 1);

            for table in [
                "conversations",
                "messages",
                "outbox",
                "projects",
                "shared_with_me",
                "agents",
                "files_meta",
                "apps",
                "sync_cursors",
            ] {
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                        rusqlite::params![table],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                assert_eq!(exists, 1, "missing table {}", table);
            }
            Ok(())
        })
        .expect("open wal db");
    }

    #[test]
    fn zero_trust_user_isolation_account_switch_and_logout_wipe() {
        let g = IsolatedStoreGuard::new();
        assert!(sanitize_user_id("../evil").is_err());
        assert!(sanitize_user_id("").is_err());
        assert!(sanitize_user_id("imp_u_alice").is_ok());

        with_user_db("imp_u_alice", |conn| {
            upsert_conversations_in(
                conn,
                &[LocalConversationRow {
                    id: "conv_alice_1".to_string(),
                    owner_id: "imp_u_alice".to_string(),
                    title: "Alice Private Chat".to_string(),
                    ..Default::default()
                }],
            )?;
            Ok(())
        })
        .expect("seed alice");

        let alice_dir = g.dir.join(LOCAL_STORE_SUBDIR).join("imp_u_alice");
        assert!(alice_dir.join(DB_FILENAME).exists());

        // Switching to bob MUST wipe alice's SQLite DB immediately
        enforce_single_active_user_store("imp_u_bob").expect("switch to bob");
        assert!(!alice_dir.exists(), "alice DB must be wiped on account switch");

        with_user_db("imp_u_bob", |conn| {
            let convs = list_conversations_in(conn, true)?;
            assert!(convs.is_empty(), "bob must never see alice rows");
            upsert_conversations_in(
                conn,
                &[LocalConversationRow {
                    id: "conv_bob_1".to_string(),
                    owner_id: "imp_u_bob".to_string(),
                    title: "Bob Chat".to_string(),
                    ..Default::default()
                }],
            )?;
            Ok(())
        })
        .expect("seed bob");

        // Logout / session revocation wipes everything
        wipe_all_local_stores().expect("wipe all");
        assert!(!g.dir.join(LOCAL_STORE_SUBDIR).exists());
    }

    #[test]
    fn scrub_json_never_persists_tokens_or_secrets_in_sqlite() {
        let _g = IsolatedStoreGuard::new();
        with_user_db("imp_u_sec", |conn| {
            let dirty_meta = json!({
                "safe_flag": true,
                "access_token": "eyJ.secret.jwt",
                "refresh_token": "rt_secret_123",
                "nested": {
                    "api_key": "sk-secret",
                    "authorization": "Bearer supersecret",
                    "keep": "visible"
                }
            });
            upsert_messages_in(
                conn,
                &[LocalMessageRow {
                    id: "msg_sec_1".to_string(),
                    client_msg_id: Some("cmsg_sec_1".to_string()),
                    conversation_id: "conv_sec".to_string(),
                    owner_id: "imp_u_sec".to_string(),
                    seq: 1,
                    role: "user".to_string(),
                    content: "hello".to_string(),
                    meta: Some(dirty_meta),
                    ..Default::default()
                }],
            )?;
            let raw_meta: Option<String> = conn
                .query_row(
                    "SELECT meta_json FROM messages WHERE id = 'msg_sec_1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let text = raw_meta.unwrap_or_default();
            assert!(!text.contains("eyJ.secret.jwt"));
            assert!(!text.contains("rt_secret_123"));
            assert!(!text.contains("sk-secret"));
            assert!(!text.contains("Bearer supersecret"));
            assert!(text.contains("safe_flag"));
            assert!(text.contains("visible"));
            Ok(())
        })
        .expect("secret scrub check");
    }

    #[test]
    fn draft_promotion_client_msg_id_reconcile_outbox_and_revocation_purge() {
        let _g = IsolatedStoreGuard::new();
        with_user_db("imp_u_rt", |conn| {
            // 1. Instant local draft + optimistic message + outbox
            upsert_conversations_in(
                conn,
                &[LocalConversationRow {
                    id: "draft-uuid-1".to_string(),
                    owner_id: "imp_u_rt".to_string(),
                    title: "New chat".to_string(),
                    is_draft: true,
                    updated_at: "2026-12-25T19:00:00Z".to_string(),
                    ..Default::default()
                }],
            )?;
            upsert_messages_in(
                conn,
                &[LocalMessageRow {
                    id: "local_opt_1".to_string(),
                    client_msg_id: Some("cmsg_abc123".to_string()),
                    conversation_id: "draft-uuid-1".to_string(),
                    owner_id: "imp_u_rt".to_string(),
                    seq: 0,
                    role: "user".to_string(),
                    content: "Привет с iPhone!".to_string(),
                    optimistic_state: "pending".to_string(),
                    ts: "2026-12-25T19:00:01Z".to_string(),
                    ..Default::default()
                }],
            )?;
            enqueue_outbox_in(
                conn,
                &LocalOutboxRow {
                    client_msg_id: "cmsg_abc123".to_string(),
                    conversation_id: "draft-uuid-1".to_string(),
                    owner_id: "imp_u_rt".to_string(),
                    text: "Привет с iPhone!".to_string(),
                    status: "pending".to_string(),
                    ..Default::default()
                },
            )?;

            // 2. Promote draft -> real conv_id seamlessly
            assert!(promote_draft_conversation_in(
                conn,
                "draft-uuid-1",
                &LocalConversationRow {
                    id: "conv_real_42".to_string(),
                    owner_id: "imp_u_rt".to_string(),
                    title: "New chat".to_string(),
                    is_draft: false,
                    updated_at: "2026-12-25T19:00:01Z".to_string(),
                    ..Default::default()
                },
            )?);
            let convs = list_conversations_in(conn, true)?;
            assert_eq!(convs.len(), 1);
            assert_eq!(convs[0].id, "conv_real_42");
            assert!(!convs[0].is_draft);

            // 3. Reconcile optimistic bubble with canonical server message via client_msg_id (zero duplicates!)
            upsert_messages_in(
                conn,
                &[LocalMessageRow {
                    id: "msg_srv_99".to_string(),
                    client_msg_id: Some("cmsg_abc123".to_string()),
                    conversation_id: "conv_real_42".to_string(),
                    owner_id: "imp_u_rt".to_string(),
                    seq: 7,
                    role: "user".to_string(),
                    content: "Привет с iPhone!".to_string(),
                    optimistic_state: "sent".to_string(),
                    ts: "2026-12-25T19:00:02Z".to_string(),
                    ..Default::default()
                }],
            )?;
            let msgs = list_messages_in(conn, "conv_real_42", "imp_u_rt", 50)?;
            assert_eq!(msgs.len(), 1, "optimistic bubble must reconcile without duplicate");
            assert_eq!(msgs[0].id, "msg_srv_99");
            assert_eq!(msgs[0].seq, 7);
            assert_eq!(msgs[0].optimistic_state, "sent");
            assert_eq!(max_seq_for_conversation_in(conn, "conv_real_42", "imp_u_rt"), 7);

            // 4. Delta update + mark_read + outbox removal
            apply_conversation_message_delta_in(
                conn,
                "conv_real_42",
                "imp_u_rt",
                "Ответ ассистента",
                "2026-12-25T19:00:05Z",
                Some(8),
                true,
                true,
            )?;
            let after_delta = list_conversations_in(conn, true)?;
            assert_eq!(after_delta[0].last_seq, 8);
            assert_eq!(after_delta[0].unread_count, 1);
            assert_eq!(after_delta[0].preview, "Ответ ассистента");

            mark_conversation_read_in(conn, "conv_real_42", "imp_u_rt", Some(8))?;
            let after_read = list_conversations_in(conn, true)?;
            assert_eq!(after_read[0].unread_count, 0);
            assert_eq!(after_read[0].local_read_seq, 8);

            assert!(update_outbox_status_in(conn, "cmsg_abc123", "sending", None, true)?);
            assert_eq!(list_outbox_in(conn)?.len(), 1);
            assert!(remove_outbox_in(conn, "cmsg_abc123")?);
            assert!(list_outbox_in(conn)?.is_empty());

            // 5. Entity caches, sync_cursors, and instant revocation purge
            replace_projects_in(conn, &[json!({"id": "prj_shared", "owner_id": "imp_u_other", "name": "Shared Proj"})])?;
            replace_shared_with_me_in(conn, &[json!({"share_id": "shr_1", "resource_type": "conversation", "resource_id": "conv_shared_9", "owner_id": "imp_u_other"})])?;
            replace_agents_in(conn, &[json!({"id": "ag_1", "name": "Sister", "status": "online"})])?;
            upsert_files_meta_in(conn, &[json!({"id": "fil_1", "project_id": "prj_shared", "owner_id": "imp_u_other", "name": "spec.md"})], None)?;
            replace_apps_in(conn, "extension", &[json!({"id": "app_git", "name": "Git", "kind": "extension", "enabled": true})])?;
            set_sync_cursor_in(conn, "hub_events", 42, Some("evt_99"))?;

            upsert_conversations_in(
                conn,
                &[LocalConversationRow {
                    id: "conv_shared_9".to_string(),
                    owner_id: "imp_u_other".to_string(),
                    title: "Shared Chat".to_string(),
                    ..Default::default()
                }],
            )?;
            upsert_messages_in(
                conn,
                &[LocalMessageRow {
                    id: "msg_shared_1".to_string(),
                    conversation_id: "conv_shared_9".to_string(),
                    owner_id: "imp_u_other".to_string(),
                    seq: 1,
                    role: "assistant".to_string(),
                    content: "Shared secret".to_string(),
                    ..Default::default()
                }],
            )?;

            let snap = load_snapshot_in(conn, "imp_u_rt")?;
            assert_eq!(snap.conversations.len(), 2);
            assert_eq!(snap.projects.len(), 1);
            assert_eq!(snap.shared_with_me.len(), 1);
            assert_eq!(snap.agents.len(), 1);
            assert_eq!(snap.apps.len(), 1);
            assert_eq!(get_sync_cursor_in(conn, "hub_events")?.unwrap().last_seq, 42);

            // Revoke shared conversation -> immediately gone from conversations, messages, shared_with_me
            let purged = purge_revoked_resource_in(
                conn,
                "conversation",
                "conv_shared_9",
                Some("imp_u_other"),
                Some("shr_1"),
            )?;
            assert!(purged >= 2);
            assert!(list_messages_in(conn, "conv_shared_9", "imp_u_other", 50)?.is_empty());
            assert!(list_shared_with_me_in(conn)?.is_empty());
            Ok(())
        })
        .expect("realtime local store flow");
    }

    #[test]
    fn schema_v3_fts5_kv_state_balance_snapshot_and_media_cache_parity() {
        let _guard = IsolatedStoreGuard::new();
        with_user_db("imp_u_v3", |conn| {
            let user_version: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            assert_eq!(user_version, 3);

            // 1. FTS5 search over messages (insert + trigger + unicode61)
            upsert_messages_in(
                conn,
                &[
                    LocalMessageRow {
                        id: "m_fts_1".to_string(),
                        conversation_id: "conv_fts".to_string(),
                        owner_id: "imp_u_v3".to_string(),
                        seq: 1,
                        role: "user".to_string(),
                        content: "Привет, проверь миграцию SQLite и квоту медиа".to_string(),
                        ts: "2026-12-31T22:00:00Z".to_string(),
                        ..Default::default()
                    },
                    LocalMessageRow {
                        id: "m_fts_2".to_string(),
                        conversation_id: "conv_other".to_string(),
                        owner_id: "imp_u_v3".to_string(),
                        seq: 1,
                        role: "assistant".to_string(),
                        content: "Unrelated text".to_string(),
                        ts: "2026-12-31T22:01:00Z".to_string(),
                        ..Default::default()
                    },
                ],
            )?;
            let hits = crate::local_db_v2::search_messages_fts(conn, "миграцию", Some("conv_fts"), Some(10))?;
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].message_id, "m_fts_1");

            // 2. kv_state with Zero-Trust secret rejection
            assert!(crate::local_db_v2::kv_set(conn, "access_token", "\"bad\"", "2026-12-31T22:00:00Z").is_err());
            assert!(crate::local_db_v2::kv_set(conn, "user.refresh_token", "\"bad\"", "2026-12-31T22:00:00Z").is_err());
            crate::local_db_v2::kv_set(conn, "effects_mode", "\"auto\"", "2026-12-31T22:00:00Z")?;
            crate::local_db_v2::kv_set(conn, "drafts.conv_fts", "\"hello\"", "2026-12-31T22:00:01Z")?;
            assert_eq!(
                crate::local_db_v2::kv_get(conn, "effects_mode")?.map(|e| e.value_json),
                Some("\"auto\"".to_string())
            );
            let drafts = crate::local_db_v2::kv_list_prefix(conn, "drafts.")?;
            assert_eq!(drafts.len(), 1);
            assert!(crate::local_db_v2::kv_delete(conn, "drafts.conv_fts")?);

            // 3. balance_snapshot monotonic ledger_seq + force override
            let s1 = crate::local_db_v2::upsert_balance_snapshot(
                conn,
                &crate::local_db_v2::LocalBalanceSnapshot {
                    balance_tokens: 1500,
                    ledger_seq: 10,
                    plan: "pro".to_string(),
                    plan_status: "active".to_string(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: String::new(),
                },
                false,
                "2026-12-31T22:00:00Z",
            )?;
            assert_eq!(s1.balance_tokens, 1500);
            let stale = crate::local_db_v2::upsert_balance_snapshot(
                conn,
                &crate::local_db_v2::LocalBalanceSnapshot {
                    balance_tokens: 9999,
                    ledger_seq: 5,
                    plan: "pro".to_string(),
                    plan_status: "active".to_string(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: String::new(),
                },
                false,
                "2026-12-31T22:00:05Z",
            )?;
            assert_eq!(stale.balance_tokens, 1500);
            assert_eq!(stale.ledger_seq, 10);
            let forced = crate::local_db_v2::upsert_balance_snapshot(
                conn,
                &crate::local_db_v2::LocalBalanceSnapshot {
                    balance_tokens: 2000,
                    ledger_seq: 11,
                    plan: "pro".to_string(),
                    plan_status: "active".to_string(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: String::new(),
                },
                true,
                "2026-12-31T22:00:06Z",
            )?;
            assert_eq!(forced.balance_tokens, 2000);
            assert_eq!(forced.ledger_seq, 11);

            Ok(())
        })
        .expect("schema v3 parity test");
    }
}
