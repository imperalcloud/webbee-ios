fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let profile = std::env::var("PROFILE").unwrap_or_default();
    let has_custom_protocol = std::env::var_os("CARGO_FEATURE_CUSTOM_PROTOCOL").is_some();

    if target_os == "ios" && profile == "release" && !has_custom_protocol {
        panic!(
            "Refusing to build iOS release without `--features custom-protocol`: \
             Tauri would compile `devUrl` (http://127.0.0.1:1421) instead of embedded `dist/` assets. \
             Use `pnpm run ios:build:lib`."
        );
    }

    println!("cargo:rerun-if-changed=../dist/index.html");
    tauri_build::build()
}
