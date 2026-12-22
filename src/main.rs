#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod counters;
mod engine;
mod gpu;
mod inventory;
mod obs;
mod ports;
mod recorder;
mod thermal;
mod window;

use engine::{Engine, Snapshot};
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(serde::Serialize)]
struct Reading {
    #[serde(flatten)]
    snapshot: Snapshot,
    commit: Option<f64>,
    gpu: gpu::Gpu,
    disk: counters::CountersReading,
}

fn commit_percent() -> Option<f64> {
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    let mut info = PERFORMANCE_INFORMATION::default();
    let bytes = std::mem::size_of_val(&info) as u32;
    // SAFETY: the writable stack value has the exact requested size and lives through the call.
    let ok = unsafe { GetPerformanceInfo(&mut info, bytes) };
    (ok != 0 && info.CommitLimit > 0)
        .then(|| 100.0 * info.CommitTotal as f64 / info.CommitLimit as f64)
}

#[test]
fn reads_commit_from_windows() {
    assert!(commit_percent().is_some_and(|v| v.is_finite() && v > 0.0));
}

#[tauri::command]
async fn inspect_background(
    closer: State<'_, Arc<inventory::Closer>>,
) -> Result<inventory::Inventory, &'static str> {
    let closer = Arc::clone(&closer);
    tauri::async_runtime::spawn_blocking(move || closer.inspect())
        .await
        .map_err(|_| "Cannot inspect background processes.")?
}

#[tauri::command]
async fn close_app(
    id: String,
    closer: State<'_, Arc<inventory::Closer>>,
) -> Result<String, String> {
    let closer = Arc::clone(&closer);
    tauri::async_runtime::spawn_blocking(move || closer.close(&id))
        .await
        .map_err(|_| "Cannot check whether the app closed. Scan again.")?
        .map(Into::into)
        .map_err(Into::into)
}

#[tauri::command]
async fn inspect_obs() -> obs::Obs {
    tauri::async_runtime::spawn_blocking(obs::sample)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn snapshot(
    engine: State<'_, Mutex<Engine>>,
    counters: State<'_, Mutex<counters::Counters>>,
) -> Result<Reading, String> {
    let (snapshot, monitor) = {
        let mut engine = engine
            .lock()
            .map_err(|_| "Restart Workset to resume sampling.")?;
        (engine.snapshot()?, engine.has_monitor())
    };
    let mut disk = counters
        .lock()
        .map_err(|_| "Restart Workset to resume counters.")?
        .sample();
    // Driver and WMI calls wait on bounded worker replies; keep them off async workers.
    let (gpu, cpu_temp) = tauri::async_runtime::spawn_blocking(move || {
        (gpu::sample(), monitor.then(thermal::sample).flatten())
    })
    .await
    .unwrap_or_default();
    disk.cpu_temp = cpu_temp;
    Ok(Reading {
        snapshot,
        commit: commit_percent(),
        gpu,
        disk,
    })
}

#[tauri::command]
async fn request_close(id: String, engine: State<'_, Mutex<Engine>>) -> Result<String, String> {
    let (pid, name, started) = engine
        .lock()
        .map_err(|_| "Restart Workset to review sessions.")?
        .candidate(&id)?;
    window::request(pid, &name, started)
}

#[tauri::command]
fn start_recording(seconds: u32, recorder: State<'_, recorder::Recorder>) -> Result<(), String> {
    recorder.start(seconds)
}

#[tauri::command]
fn recording_status(recorder: State<'_, recorder::Recorder>) -> recorder::Status {
    recorder.progress()
}

#[tauri::command]
fn stop_recording(recorder: State<'_, recorder::Recorder>) {
    recorder.stop();
}

fn main() {
    tauri::Builder::default()
        .manage(recorder::Recorder::default())
        .manage(Arc::new(inventory::Closer::default()))
        .manage(Mutex::new(Engine::default()))
        .manage(Mutex::new(counters::Counters::default()))
        .invoke_handler(tauri::generate_handler![
            snapshot,
            request_close,
            inspect_obs,
            inspect_background,
            close_app,
            start_recording,
            recording_status,
            stop_recording
        ])
        .run(tauri::generate_context!())
        .expect("Workset could not start. Check WebView2 installation.");
}
