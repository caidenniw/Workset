# Changelog

All notable changes to Workset are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-12-22

### Added

- **Deep review**: an on-demand scan of running apps with three scopes (Standard, Deep Clean, Extreme Review). After confirmation, Workset asks the selected apps to close: apps with a window through `WM_CLOSE`, background and tray apps through Windows Restart Manager without the force option (`close_app`). Nothing is force-closed. Background apps may close without offering to save.
- Read-only rows with a reason for Workset itself, Windows components, services, other accounts, processes that belong to another app, console programs and a built-in list of protected tools. The list is not exhaustive.
- Keep lists for Gaming, Streaming and Development, and a reopen checklist. Only executable names are stored, under `workset.deep.v2`. Names saved under `workset.deep.v1` are moved over and the old key is removed.
- A result for each app (closed, still running, restarted, not closed, not asked or not checked), **Stop after this one**, and available memory before and after. Scans older than 2 minutes are refused.
- Native 1, 5 and 15 minute recordings while minimized, sensor coverage, intermittent thresholds and comparison of consecutive runs.
- Project totals, repeated helper owners and recent activity hints under Optimize.
- MSI upgrade table checks and a disposable Windows CI lifecycle test.

### Changed

- New logo and app icon.

### Fixed

- Close requests from the workload plan now also require the same user and session, and skip a window that is waiting for a dialog.
- Timeline inspection now shows sensor readings from the selected timestamp, not the latest snapshot.
- `benchmark.ps1 -Minimized` restores its window before closing it, so the run ends normally.

### Security

- The release job refuses a version tag that moved after its files were built.

## [0.3.0] - 2026-12-21

### Added

- Sidebar with four views: **Workloads**, **Performance**, **Optimize** and **Profiles**.
- Command palette (Ctrl+K) for views and actions.
- **Performance** timeline that keeps the last 120 readings in memory only: CPU, available RAM, commit, GPU, VRAM, video encoder, GPU temperature, CPU package temperature, disk latency, disk throughput and pages input. Gaps over 8 seconds break the line. Arrow keys or the pointer inspect a reading, and **Show table** shows the same data as text.
- GPU load, VRAM, video encoder use and GPU temperature through NVML (`src/gpu.rs`). `nvml.dll` is loaded only from System32, with a 200 ms request timeout. Non-NVIDIA GPUs show dashes.
- PDH disk and paging counters (`src/counters.rs`): `\PhysicalDisk(_Total)\Avg. Disk sec/Transfer`, `\PhysicalDisk(_Total)\Disk Bytes/sec` and `\Memory\Pages Input/sec`.
- CPU package temperature from LibreHardwareMonitor's WMI namespace (`ROOT\LibreHardwareMonitor`), shown only while LibreHardwareMonitor runs (`src/thermal.rs`). ACPI thermal zones are not read.
- **Read OBS log** (`src/obs.rs`): a local, post-stream summary of the newest OBS Studio log from the last 24 hours. It reports the encoder type (NVENC, QSV, AMF or x264), rendering lag, encoding lag and network drops. It reads only the last 256 KiB, never sends log text to the window, and ignores links and network drives. Conflicting values in one log show as a dash.
- **Optimize** view that lists observations from the current snapshot (repeated MCP helpers, missing parents, TCP listeners, development and AI sessions). Each card links to the matching workloads. Nothing runs automatically.
- **Profiles** view that saves named sets of session kinds and executable labels to local storage and applies one to the review plan.
- **Parking** checkpoint that saves labels and counts (no PIDs, paths or projects) with resume hints such as `claude --resume` and `codex resume`. A restarted process never inherits a selection.
- `packaging/build-msi.ps1` and `packaging/test-msi.ps1`: an unsigned per-user MSI built with Windows' built-in installer and cabinet tools (no WiX, no Tauri CLI). It installs to `%LOCALAPPDATA%\Programs\Workset`, adds a Start menu shortcut and needs no admin rights. The script checks the setup and removal tables and the embedded executable's SHA-256, and never installs the package.
- GitHub Actions workflow (`.github/workflows/check.yml`) that runs on pull requests on a Windows runner: rustfmt, the diagnosis test, the UI tests, Clippy, `cargo test`, a release build and an MSI build with table inspection. It does not publish artifacts.
- Live NVML and PDH tests, run with `cargo test --release -- --ignored`.

### Changed

- Driver and WMI calls in the snapshot command, and the OBS log read, run on blocking worker threads instead of async runtime workers.
- Private commit is about 26 MiB higher than in 0.2 because of NVML, PDH, WMI and the timeline (see the benchmark table in [README.md](README.md#measuring-overhead)).

### Fixed

- Snapshots wait at most 500 ms for the LibreHardwareMonitor worker. A timed-out WMI query may still be running.
- NVML initialization is retried at most once every 30 seconds after a failed init or lost device, for example after a driver restart. While NVML is unavailable, readings are missing rather than zero.
- The OBS log reader picks the newest log by its timestamped file name instead of the directory listing time, which can be stale for the log OBS holds open.
- Each directory on the OBS log path is held open without write or delete sharing during lookup, to prevent junction swaps.
- Uninstalling the MSI removes the `Programs` folder under `%LOCALAPPDATA%` when it is empty.

## [0.2.0] - 2026-12-21

### Added

- Project folder hints: the local basename of a project directory taken from recognized command lines. Full paths, credentials and prompts are not exposed.
- MCP helper labels for recognized helpers (for example Context7, Playwright, Chrome DevTools and GitHub, plus a generic "MCP server" label), attributed to the owning agent session.
- Local TCP listeners (IPv4 and IPv6) per member process (`src/ports.rs`). An unavailable port table is reported separately from zero listeners. Clicking a port copies `localhost:port`; Workset does not connect to listeners.
- Workload filter that lists recognized projects and counts. Search also matches ports (for example `:5173`), MCP labels and project basenames.
- Expandable workload details with member PIDs, parent links and listeners.
- **Parent missing** and **Repeated MCP** observations. Neither triggers a shutdown.
- **Protect session**, which excludes that exact group from review across mode changes and resets. Protection lasts only in the current Workset window while the identity remains in the workload list. Removing protection starts with Keep.
- Session identity that combines the PID with the process creation time in Windows file-time ticks, so a reused PID, including reuse within the same second, gets a new identity. An unknown creation time makes the session ineligible for a close request.
- **Diagnose · 60s**: an opt-in diagnostic that samples about once per second and requires at least 45 observations spanning 60 seconds. A pause, hidden window, failed sample or a gap over three seconds invalidates the run. A finding requires at least 75% of samples to cross a threshold: CPU ≥90%, system commit ≥90% of limit, available RAM <10%, GPU ≥95%, VRAM ≥90%, disk latency ≥30 ms or pages input ≥100/s. Review is disabled during measurement.
- Before/after available RAM comparison after a refresh.
- `benchmark.ps1`, which measures the host and its WebView2 children in an isolated profile.

## [0.1.0] - 2026-12-21

### Added

- Review of local development and AI agent sessions (for example Claude Code, Codex, OpenCode, Hermes, Node, browsers and MCP helpers) on Windows x64, built with Rust and Tauri 2.
- Grouping of known executables by process ancestry (`src/engine.rs`).
- Manual, Gaming and Streaming modes that mark sessions for review, with a review plan.
- Verified close request for Chrome and Brave (`src/window.rs`). Rust checks a recent eligible snapshot, rescans ancestry, and checks process identity, visible window count and ownership before sending `WM_CLOSE`. Unclear targets require manual action. There is no force-quit fallback.
- Light and dark themes, saved locally.
- Search by name and PID (Ctrl+F, Escape to clear) and sorting by session, runtime, CPU or RAM.
