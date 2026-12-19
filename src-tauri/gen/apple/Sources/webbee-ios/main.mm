#include "bindings/bindings.h"

extern "C" {
	void webbee_ios_bridge_init(void);
	void webbee_ios_update_live_activity(
		const char *phase,
		const char *mode,
		const char *subtitle,
		const char *transcript,
		const char *reply
	);
	void webbee_ios_end_live_activity(void);
	void webbee_ios_send_notification(const char *title, const char *body);
	bool webbee_ios_play_notification_sound(void);
	bool webbee_ios_share_content(const char *title, const char *text);
	void webbee_ios_voice_audio_start_session(void);
	void webbee_ios_voice_audio_play_pcm16(const char *b64, double sample_rate, double playback_rate);
	void webbee_ios_voice_audio_play_encoded(const char *b64, double playback_rate);
	void webbee_ios_voice_audio_stop(void);
	void webbee_ios_voice_audio_end_session(void);
	char *webbee_ios_get_device_key_info(void);
	char *webbee_ios_sign_device_assertion(const char *challenge, const char *reason);
	void webbee_ios_free_string(char *ptr);
	void webbee_register_ios_live_activity_hooks(
		void (*update_fn)(const char *, const char *, const char *, const char *, const char *),
		void (*end_fn)(void)
	);
	void webbee_register_ios_notification_hook(
		void (*send_fn)(const char *, const char *)
	);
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
}

int main(int argc, char * argv[]) {
	webbee_ios_bridge_init();
	webbee_register_ios_live_activity_hooks(
		&webbee_ios_update_live_activity,
		&webbee_ios_end_live_activity
	);
	webbee_register_ios_notification_hook(&webbee_ios_send_notification);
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
	ffi::start_app();
	return 0;
}
