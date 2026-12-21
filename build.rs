fn main() {
    let manifest =
        tauri_build::AppManifest::new().commands(&["snapshot", "request_close", "inspect_obs"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Could not generate Workset permissions");
}
