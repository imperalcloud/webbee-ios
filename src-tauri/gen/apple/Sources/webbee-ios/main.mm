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
	void webbee_register_ios_live_activity_hooks(
		void (*update_fn)(const char *, const char *, const char *, const char *, const char *),
		void (*end_fn)(void)
	);
}

int main(int argc, char * argv[]) {
	webbee_ios_bridge_init();
	webbee_register_ios_live_activity_hooks(
		&webbee_ios_update_live_activity,
		&webbee_ios_end_live_activity
	);
	ffi::start_app();
	return 0;
}
