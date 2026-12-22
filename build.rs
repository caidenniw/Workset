fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "snapshot",
        "request_close",
        "inspect_obs",
        "inspect_background",
        "start_recording",
        "recording_status",
        "stop_recording",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Could not generate Workset permissions");
}
