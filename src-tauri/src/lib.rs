// Webbee Mobile — Standalone iOS Tauri v2 Core
// Supports iPhone, iPad, Dynamic Island (WebbeeIsland) & Apple Watch (WebbeeWatch).

mod auth;
mod chat_files;
mod config;
mod device_key;
mod gateway;
mod http_proxy;
mod hub_events;
mod keychain;
mod local_db_v2;
mod local_store;
mod media_cache;
mod mobile_bridge;
mod rooms;
mod settings_store;

#[cfg(test)]
mod gateway_contracts_test;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to Webbee Mobile.", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            http_proxy::gateway_http_request,
            hub_events::hub_events_start,
            hub_events::hub_events_stop,
            hub_events::hub_events_wake,
            hub_events::hub_flush_offline_outbox,
            hub_events::register_push_device_token,
            hub_events::unregister_push_device_token,
            hub_events::get_push_device_status,
            mobile_bridge::open_external_url,
            mobile_bridge::get_desktop_info,
            mobile_bridge::open_cloud_panel,
            mobile_bridge::update_live_activity,
            mobile_bridge::end_live_activity,
            mobile_bridge::request_push_notifications,
            mobile_bridge::send_os_notification,
            mobile_bridge::consume_pending_notification_click,
            mobile_bridge::play_notification_sound,
            mobile_bridge::share_content,
            mobile_bridge::ios_voice_audio_start_session,
            mobile_bridge::ios_voice_audio_play_pcm16,
            mobile_bridge::ios_voice_audio_play_encoded,
            mobile_bridge::ios_voice_audio_stop,
            mobile_bridge::ios_voice_audio_end_session,
            mobile_bridge::ios_get_device_key_info,
            mobile_bridge::ios_sign_device_assertion,
            mobile_bridge::ios_get_runtime_status,
            mobile_bridge::ios_get_biometrics_status,
            mobile_bridge::ios_authenticate_biometrics,
            mobile_bridge::ios_protect_local_key_with_biometrics,
            device_key::get_pq_device_bundle,
            device_key::sign_pq_device_assertion,
            auth::check_auth_status,
            auth::auth_login_password,
            auth::auth_poll_login_approval,
            auth::auth_start_device_flow,
            auth::auth_poll_device_token,
            auth::auth_logout,
            auth::auth_get_discovery,
            auth::auth_approve_watch_device_code,
            keychain::get_session_info,
            keychain::get_credentials,
            keychain::clear_credentials,
            keychain::refresh_stored_credentials,
            settings_store::get_desktop_settings,
            settings_store::save_desktop_settings,
            settings_store::reset_desktop_settings,
            rooms::list_rooms_and_conversations,
            rooms::get_conversation_messages,
            rooms::create_conversation,
            rooms::chat_send_message,
            rooms::chat_upload_file,
            chat_files::chat_upload_local_file,
            rooms::chat_poll_turn_live,
            rooms::chat_stop_turn,
            rooms::chat_get_messages,
            rooms::chat_start_turn_stream,
            rooms::chat_stop_turn_stream,
            rooms::chat_start_conversation_events,
            rooms::chat_stop_conversation_events,
            rooms::activate_conversation,
            rooms::rename_conversation,
            rooms::update_conversation,
            rooms::delete_conversation,
            rooms::list_chat_projects,
            rooms::create_chat_project,
            rooms::update_chat_project,
            rooms::delete_chat_project,
            rooms::get_cloud_user_settings,
            rooms::update_cloud_user_settings,
            rooms::get_agents_room,
            rooms::get_agents_boards,
            rooms::save_agents_boards,
            rooms::voice_list_voices,
            rooms::voice_get_reply_pref,
            rooms::voice_set_reply_pref,
            rooms::voice_transcribe_audio,
            rooms::voice_speak,
            rooms::voice_live_ticket,
            rooms::telegram_connector_status,
            rooms::telegram_connector_link,
            rooms::telegram_connector_unlink,
            rooms::list_automations,
            rooms::pause_automation,
            rooms::resume_automation,
            rooms::delete_automation,
            rooms::list_installed_extensions,
            rooms::toggle_extension_enabled,
            rooms::list_marketplace_apps,
            rooms::install_marketplace_app,
            rooms::uninstall_marketplace_app,
            rooms::get_extension_view_spec,
            rooms::call_extension_action,
            rooms::call_extension_batch,
            rooms::call_extension_batch_stream,
            rooms::get_orchestra_rooms,
            rooms::get_orchestra_session_rooms,
            rooms::act_orchestra_room,
            local_store::local_store_snapshot,
            local_store::local_store_list_conversations,
            local_store::local_store_upsert_conversations,
            local_store::local_store_patch_conversation,
            local_store::local_store_delete_conversation,
            local_store::local_store_promote_draft,
            local_store::local_store_mark_read,
            local_store::local_store_list_messages,
            local_store::local_store_upsert_messages,
            local_store::local_store_max_seq,
            local_store::local_store_enqueue_outbox,
            local_store::local_store_update_outbox_status,
            local_store::local_store_remove_outbox,
            local_store::local_store_list_outbox,
            local_store::local_store_replace_entity_cache,
            local_store::local_store_get_entity_cache,
            local_store::local_store_purge_revoked,
            local_store::local_store_get_cursor,
            local_store::local_store_set_cursor,
            local_store::local_store_wipe,
            local_store::local_db_search_messages_fts,
            local_store::local_db_kv_get,
            local_store::local_db_kv_get_many,
            local_store::local_db_kv_set,
            local_store::local_db_kv_delete,
            local_store::local_db_kv_list_prefix,
            local_store::local_db_get_balance_snapshot,
            local_store::local_db_upsert_balance_snapshot,
            media_cache::media_cache_stats,
            media_cache::media_cache_clear,
            media_cache::media_cache_set_paused,
            media_cache::media_cache_prefetch,
            media_cache::file_bus_get_content,
        ])
        .setup(|app| {
            keychain::set_app_handle(app.handle().clone());
            mobile_bridge::set_app_handle(app.handle().clone());
            if let Ok(data_dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                keychain::set_app_data_dir(data_dir.clone());
                local_store::set_app_data_dir(data_dir.clone());
                media_cache::set_app_data_dir(data_dir.clone());
                settings_store::set_app_data_dir(data_dir);
            }
            if app.get_webview_window("main").is_none() {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .build()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running webbee mobile");
}
