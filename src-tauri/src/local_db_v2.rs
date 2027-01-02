#![allow(unused_imports)]

//! Compatibility façade delegating Webbee Mobile SQLite Schema v2 operations to the
//! shared Pure-Rust `imperal-client-core` crate (Master Spec v1.1 §8.2 & §11 Phase 4).
//!
//! All domain models, FTS5 search (`messages_fts`), Zero-Trust `kv_state`,
//! monotonic `balance_snapshot`, and Data Plane `media_cache` SQLite operations
//! now live in a single canonical owner shared by Desktop (`webbee-code-desktop`)
//! and Mobile (`webbee-ios`).

pub use imperal_client_core::balance::{get_balance_snapshot, upsert_balance_snapshot};
pub use imperal_client_core::fts::{
    build_fts5_match_query, rebuild_messages_fts, search_messages_fts,
};
pub use imperal_client_core::kv::{
    kv_delete, kv_get, kv_get_many, kv_list_prefix, kv_set, validate_kv_key,
};
pub use imperal_client_core::media_cache::{
    clear_media_cache_table, delete_media_cache_entry, evict_media_cache_lru,
    get_media_cache_entry, media_cache_stats, touch_media_cache_entry, upsert_media_cache_entry,
};
pub use imperal_client_core::models::{
    LocalBalanceSnapshot, LocalKvEntry, LocalMediaCacheRow, LocalMediaCacheStats,
    LocalMessageSearchHit,
};
pub use imperal_client_core::schema::{migrate_to_v2, MIGRATION_V2_SQL};
