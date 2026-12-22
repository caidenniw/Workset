fn main() {
    // tauri-build does not watch the icon, so a cached build would keep the old one.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "snapshot",
        "request_close",
        "inspect_obs",
        "inspect_background",
        "close_app",
        "start_recording",
        "recording_status",
        "stop_recording",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Could not generate Workset permissions");
}
