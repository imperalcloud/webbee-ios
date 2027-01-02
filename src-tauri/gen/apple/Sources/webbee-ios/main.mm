#include <stddef.h>
#include "bindings/bindings.h"

extern "C" {
	void webbee_ios_bridge_init(void);
	void webbee_ios_update_live_activity(
		const char *phase,
		const char *mode,
		const char *subtitle,
		const char *transcript,
		const char *reply,
		const char *meta_json
	);
	void webbee_ios_end_live_activity(void);
	void webbee_ios_send_notification(const char *title, const char *body, const char *metadata_json);
	void webbee_ios_request_push_registration(void);
	bool webbee_ios_play_notification_sound(void);
	bool webbee_ios_share_content(const char *title, const char *text);
	void webbee_ios_voice_audio_start_session(void);
	void webbee_ios_voice_audio_play_pcm16(const char *b64, double sample_rate, double playback_rate);
	void webbee_ios_voice_audio_play_encoded(const char *b64, double playback_rate);
	void webbee_ios_voice_audio_stop(void);
	void webbee_ios_voice_audio_end_session(void);
	char *webbee_ios_get_device_key_info(void);
	char *webbee_ios_sign_device_assertion(const char *challenge, const char *reason);
	char *webbee_ios_keychain_get_or_create_secret(const char *service, const char *account, size_t byte_len);
	bool webbee_ios_keychain_delete_secret(const char *service, const char *account);
	char *webbee_ios_biometrics_status(void);
	char *webbee_ios_biometrics_authenticate(const char *reason, bool allow_device_passcode);
	char *webbee_ios_keychain_get_or_create_biometric_secret(const char *service, const char *account, size_t byte_len, const char *reason);
	bool webbee_ios_protect_path(const char *path);
	char *webbee_ios_get_runtime_status(void);
	void webbee_ios_register_rust_watch_approver(
		char *(*approve_fn)(const char *, const char *),
		void (*free_fn)(char *)
	);
	void webbee_ios_register_rust_notification_click_handler(void (*handler_fn)(const char *));
	void webbee_ios_register_rust_runtime_event_handler(void (*handler_fn)(const char *));
	void webbee_ios_register_rust_lifecycle_hooks(
		void (*foreground_fn)(void),
		bool (*bg_refresh_fn)(void),
		void (*apns_token_fn)(const char *, const char *, const char *, const char *)
	);
	void webbee_ios_free_string(char *ptr);
	char *webbee_rust_approve_watch_device_code(const char *user_code, const char *device_name);
	void webbee_rust_on_notification_clicked(const char *payload_json);
	void webbee_rust_on_ios_runtime_event(const char *payload_json);
	void webbee_rust_on_app_foreground(void);
	bool webbee_rust_run_background_refresh(void);
	void webbee_rust_register_apns_token(
		const char *token_hex,
		const char *platform,
		const char *environment,
		const char *bundle_id
	);
	void webbee_rust_free_string(char *ptr);
	void webbee_register_ios_live_activity_hooks(
		void (*update_fn)(const char *, const char *, const char *, const char *, const char *, const char *),
		void (*end_fn)(void)
	);
	void webbee_register_ios_notification_hook(
		void (*send_fn)(const char *, const char *, const char *)
	);
	void webbee_register_ios_push_hook(void (*request_push_fn)(void));
	void webbee_register_ios_extra_hooks(
		bool (*sound_fn)(void),
		bool (*share_fn)(const char *, const char *),
		void (*voice_start_fn)(void),
		void (*voice_play_pcm16_fn)(const char *, double, double),
		void (*voice_play_encoded_fn)(const char *, double),
		void (*voice_stop_fn)(void),
		void (*voice_end_fn)(void)
	);
	void webbee_register_ios_device_auth_hooks(
		char *(*get_key_info_fn)(void),
		char *(*sign_assertion_fn)(const char *, const char *),
		void (*free_str_fn)(char *)
	);
	void webbee_register_ios_keychain_hooks(
		char *(*get_or_create_secret_fn)(const char *, const char *, size_t),
		bool (*delete_secret_fn)(const char *, const char *),
		void (*free_str_fn)(char *)
	);
	void webbee_register_ios_storage_protect_hook(bool (*protect_path_fn)(const char *));
	void webbee_register_ios_runtime_status_hook(
		char *(*get_runtime_status_fn)(void),
		void (*free_str_fn)(char *)
	);
	void webbee_register_ios_biometrics_hooks(
		char *(*status_fn)(void),
		char *(*authenticate_fn)(const char *, bool),
		char *(*biometric_secret_fn)(const char *, const char *, size_t, const char *),
		void (*free_str_fn)(char *)
	);
}

int main(int argc, char * argv[]) {
	webbee_ios_bridge_init();
	webbee_register_ios_live_activity_hooks(
		&webbee_ios_update_live_activity,
		&webbee_ios_end_live_activity
	);
	webbee_register_ios_notification_hook(&webbee_ios_send_notification);
	webbee_register_ios_push_hook(&webbee_ios_request_push_registration);
	webbee_register_ios_extra_hooks(
		&webbee_ios_play_notification_sound,
		&webbee_ios_share_content,
		&webbee_ios_voice_audio_start_session,
		&webbee_ios_voice_audio_play_pcm16,
		&webbee_ios_voice_audio_play_encoded,
		&webbee_ios_voice_audio_stop,
		&webbee_ios_voice_audio_end_session
	);
	webbee_register_ios_device_auth_hooks(
		&webbee_ios_get_device_key_info,
		&webbee_ios_sign_device_assertion,
		&webbee_ios_free_string
	);
	webbee_register_ios_keychain_hooks(
		&webbee_ios_keychain_get_or_create_secret,
		&webbee_ios_keychain_delete_secret,
		&webbee_ios_free_string
	);
	webbee_register_ios_storage_protect_hook(&webbee_ios_protect_path);
	webbee_register_ios_runtime_status_hook(
		&webbee_ios_get_runtime_status,
		&webbee_ios_free_string
	);
	webbee_register_ios_biometrics_hooks(
		&webbee_ios_biometrics_status,
		&webbee_ios_biometrics_authenticate,
		&webbee_ios_keychain_get_or_create_biometric_secret,
		&webbee_ios_free_string
	);
	webbee_ios_register_rust_watch_approver(
		&webbee_rust_approve_watch_device_code,
		&webbee_rust_free_string
	);
	webbee_ios_register_rust_notification_click_handler(&webbee_rust_on_notification_clicked);
	webbee_ios_register_rust_runtime_event_handler(&webbee_rust_on_ios_runtime_event);
	webbee_ios_register_rust_lifecycle_hooks(
		&webbee_rust_on_app_foreground,
		&webbee_rust_run_background_refresh,
		&webbee_rust_register_apns_token
	);
	ffi::start_app();
	return 0;
}
