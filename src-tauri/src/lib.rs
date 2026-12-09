// Webbee Mobile — Standalone iOS Tauri v2 Core
// Supports iPhone, iPad, Dynamic Island (WebbeeIsland) & Apple Watch (WebbeeWatch).

mod auth;
mod chat_files;
mod http_proxy;
mod keychain;
mod mobile_bridge;
mod rooms;
mod settings_store;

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
            mobile_bridge::open_external_url,
            mobile_bridge::get_desktop_info,
            mobile_bridge::open_cloud_panel,
            mobile_bridge::update_live_activity,
            mobile_bridge::end_live_activity,
            auth::check_auth_status,
            keychain::get_credentials,
            keychain::save_credentials,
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
            rooms::activate_conversation,
            rooms::rename_conversation,
            rooms::delete_conversation,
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
            rooms::call_extension_action,
            rooms::get_orchestra_rooms,
            rooms::get_orchestra_session_rooms,
            rooms::act_orchestra_room,
        ])
        .setup(|app| {
            if let Ok(data_dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                keychain::set_app_data_dir(data_dir.clone());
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
