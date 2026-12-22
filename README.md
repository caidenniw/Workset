<img src="icons/workset.svg" width="72" alt="">

# Workset

Review local development sessions, and ask apps you choose to close, before switching to a game or live stream. Windows x64, Rust and Tauri 2. The desktop window uses the installed WebView2 runtime, with static HTML/CSS/JS embedded in the executable. No Node runtime, admin rights, daemon, account or cloud API needed for the app.

![Workset workloads view with a review plan (simulated data)](docs/images/workloads.png)

## Documentation

- [User guide](docs/user-guide.md): install, views, diagnosis, review, profiles, shortcuts and troubleshooting
- [Troubleshooting](docs/troubleshooting.md) and [roadmap, with known test gaps](docs/roadmap.md)
- [Architecture](docs/architecture.md): process model, IPC commands, modules and tests
- [Privacy and safety](docs/privacy-and-safety.md): what Workset reads, shows, stores and never does
- [Changelog](CHANGELOG.md), [security policy](SECURITY.md), [contributing](CONTRIBUTING.md)

## Run from source

Install the [Windows prerequisites](https://v2.tauri.app/start/prerequisites/) (MSVC C++ build tools, Windows SDK, WebView2) and stable Rust for `x86_64-pc-windows-msvc`. From this directory:

```powershell
cargo build --release --locked
.\target\release\workset.exe
```

## Install package

`packaging/build-msi.ps1` builds an unsigned per-user MSI from a release executable with Windows' built-in installer and cabinet tools (no WiX, no Tauri CLI). It installs to `%LOCALAPPDATA%\Programs\Workset`, adds a Start menu shortcut, needs no admin rights and assumes WebView2 is installed. Uninstall from **Settings > Apps > Installed apps**. The script verifies the tables and the embedded executable's SHA-256; it never installs anything. See [CONTRIBUTING.md](CONTRIBUTING.md#check-packaging). Windows SmartScreen may warn about unsigned packages.

## Workspace views

The top navigation switches between **Workloads**, **Performance**, **Optimize**, **Deep review** and **Profiles**. Ctrl+K opens a command palette for views and actions.

- **Performance** keeps the last 120 readings in memory only: CPU, available RAM, commit, GPU, VRAM, video encoder, GPU temperature, CPU package temperature, disk latency, disk transfers and pages input. Gaps over 8 seconds break the line. Arrow keys or the pointer inspect a reading; **Table** gives the same data as text. GPU metrics need an NVIDIA driver (NVML). Other GPUs show dashes.
- **CPU package temperature** appears only while [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) is running with its WMI provider. Workset does not read ACPI thermal zones; on most laptops they report a fixed or stale value.
- **Read latest log** (under Performance) summarizes the newest local OBS Studio log from the last 24 hours: encoder type (NVENC, QSV, AMF or x264), rendering lag, encoding lag and network drops. It reads the last 256 KiB only, never sends log text to the window and ignores links or network drives. Conflicting values in one log show as a dash. This is a post-stream summary, not live stream health.
- **Optimize** lists observations from the current snapshot: repeated MCP helpers, missing parents, TCP listeners, development and AI sessions. Each card links to the matching workloads; nothing runs automatically.
- **Deep review** scans running processes on demand, then asks the apps you select and confirm to close. See [Close apps with Deep review](#close-apps-with-deep-review).
- **Profiles** saves named sets of session kinds and executable labels to local storage, then applies one to the review plan. **Parking** saves a checkpoint of labels and counts (no PIDs, paths or projects) with resume hints such as `claude --resume` and `codex resume`. A restarted process never inherits a selection.

## Inspect workloads

Ctrl+F searches names and PIDs; Escape clears the search. Sort by session, runtime, CPU or RAM; click again to reverse. RAM bars compare against the largest session, not total physical RAM. Pause freezes the list and blocks review until a fresh sample arrives. Filters only change visibility, not the plan. The moon button saves the theme locally.

Search for `:5173`, a process ID, MCP label or project basename. The workload filter lists recognized projects and counts. Same-named folders can collide: these are hints, not proof of common ownership. Expand a workload to inspect member PIDs, parent links, and local TCP listeners. Click a port to copy `localhost:port` as a convenience, not a verified URL. Workset does not connect to listeners. A service can bind only to a specific interface. Only processes inside recognized groups appear.

**Repeated MCP** means the same recognized helper label occurs in at least two workload groups. Separate instances may be required. **Parent missing** may mean an intentional detached process, an inaccessible parent, or a reused PID. Neither observation triggers a shutdown. **Protect session** excludes that exact group from the Workloads plan across mode changes and resets. It does not apply to Deep review, which has its own **Keep** lists. Removing protection starts with Keep. Protection lasts only in this Workset window while the identity remains in the workload list.

## Diagnose a slowdown

Choose **Diagnose · 60s** or **Optimize > Record** for 1, 5 or 15 minutes. Keep Workset open; minimizing is supported. The native worker samples about once per second without saving process details. Pause cancels recording. The Performance chart is a separate visible-window history. Repeat the same duration to compare the latest two completed runs in Optimize.

A run requires at least 45 readings per minute over the selected duration, no gap over three seconds and at least 75% valid CPU and available RAM coverage. Insufficient coverage is reported separately per sensor. Intermittent threshold crossings are not sustained findings.

A finding requires at least 75% of samples to cross a threshold: CPU ≥90%, system commit ≥90% of limit, available RAM <10%, GPU ≥95%, VRAM ≥90%, disk latency ≥30 ms or pages input ≥100/s. Commit measures promised virtual memory, not physical RAM or pagefile activity. These are screening rules, not proof of causality. Missing values are shown as a dash and never count as a finding. Short spikes, a single saturated thread and thermal throttling may go undetected.

## Review a session

1. Expand a session to inspect its process IDs. Compare the executable and PID against your terminal or Task Manager. Search also matches member processes.
2. Choose Manual, Gaming or Streaming. Check which sessions are marked for review. Keep any jobs you want to continue. A low CPU reading does not mean a job is finished.
3. Review the plan. Save your work. Stop CLI jobs in the original terminal; Workset never kills a process tree. From this plan, only eligible Chrome or Brave windows can be asked to close; confirmation sends a normal close request. This may close tabs, downloads and private browsing. An application can ignore it or continue running in the background.
4. Refresh to check actual available RAM. The change includes unrelated activity; it is not attributed savings. Working sets can double count shared pages. CPU requires two samples.

## Close apps with Deep review

![Deep review with four simulated apps selected and one kept](docs/images/deep-review.png)

1. Pick a scope and choose **Scan apps**. **Standard** lists apps with a visible window in your account. **Deep Clean** adds background and tray apps. **Extreme Review** lists everything running; services and other accounts are read only.
2. Select apps, or use **Select all eligible**. Nothing is preselected. **Keep** leaves an app out of every selection for the current workspace (Gaming, Streaming or Development).
3. Choose **Review and close**, read the list, save your work and confirm. Apps with a window get a normal `WM_CLOSE`. Background apps are asked through Windows Restart Manager without its force option. **Background apps may close without offering to save.**
4. Read the result for each app. An app can refuse, wait for a save prompt or restart itself. The **Reopen checklist** lists names to reopen yourself; it does not restore tabs, files or sessions.

Workset never force-closes an app. Windows components, services, other accounts, console programs and a built-in list of security, driver, cooling, anti-cheat, VPN, remote access and streaming tools are read only. That list matches known names and is not exhaustive: check every app before you confirm. Details are in the [user guide](docs/user-guide.md#deep-review) and [privacy and safety](docs/privacy-and-safety.md#what-confirmation-permits).

## Design and limits

- `src/engine.rs` samples the system and groups known executables by ancestry. This is not a complete task list. Detached children, launchers and agents running inside Node or Python may not be recognized. A group is not necessarily one conversation. Session detection does not read OBS settings, stream keys or stream health.
- `ui/` renders the review plan. No activity leaves the machine through Workset. The sampler reads process metadata (including command lines to check browser flags); IPC exposes names, IDs, metrics, TCP port numbers, recognized helper labels and conservative project folder hints, not full command lines, full paths or window titles. Folder names can be sensitive when sharing your screen. Only the explicit checkpoint and workspace settings described in [Privacy and safety](docs/privacy-and-safety.md) persist alongside profiles and theme.
- `src/window.rs` is the only code that asks another process to close. For both close paths, Rust accepts only an ID it offered in the latest reading or scan, scans again and checks the process identity before the request. `src/inventory.rs` decides what Deep review may offer. Unclear targets require manual action. There is no force-quit fallback. Avoid running elevated.
- `src/gpu.rs` loads `nvml.dll` only from System32 with a 200 ms timeout and retries initialization every 30 seconds after a driver restart. `src/counters.rs` reads PDH disk and paging counters. `src/thermal.rs` queries LibreHardwareMonitor's WMI namespace only while it runs, with a 500 ms timeout. `src/obs.rs` parses the OBS log locally. All are read-only.
- This release focuses on review, not PC tuning. No power profile changes, registry edits, fan control, automatic termination or guaranteed performance gains.

## Measuring overhead

`./benchmark.ps1` starts its own window and isolated WebView2 profile, then samples the host and WebView2 children for about 15 seconds. `./smoke.ps1 -Diagnose` also tests a real one-minute session. Both scripts accept `-ExePath` for an alternate build. Window time is not time to interactive. Keep the app visible. The private benchmark profile is removed afterward.

One short local comparison, 20 logical CPUs, six WebView2 descendants, 14 samples per run, no diagnostic active:

| Build | CPU (whole machine) | Mean summed working sets | Mean private commit | Window visible to OS |
|---|---:|---:|---:|---:|
| 0.1 baseline | 0.144% | 349.62 MiB | 200.97 MiB | 53 ms |
| 0.2 development | 0.093% | 346.03 MiB | 201.76 MiB | 599 ms |
| 0.2 release | 0.079% | 344.08 MiB | 200.53 MiB | 86 ms |
| 0.3 release | 0.081% | 373.61 MiB | 226.43 MiB | — |
| 0.4 earlier candidate | 0.034% | 370.09 MiB | 225.24 MiB | 634 ms |

The observed difference between 0.2 and 0.3 was about 26 MiB of private commit.

The current 0.4 source was measured once per case with `-Duration 30` (26 samples, 20 logical CPUs), so these rows are not directly comparable with the table above:

| Window | CPU (whole machine) | Mean summed working sets | Mean private commit | Change in private commit | Window visible to OS |
|---|---:|---:|---:|---:|---:|
| Open | 1.0% | 386.47 MiB | 246.95 MiB | +23.79 MiB | 249 ms |
| Minimized | 0.142% | 388.09 MiB | 239.41 MiB | +12.80 MiB | 184 ms |

Short observations, not a performance guarantee. CPU sampling can miss short-lived processes; repeated shared pages inflate summed working sets. Private commit is not resident RAM. Repeat under controlled conditions before attributing differences to a change.

## Contributing

Keep system actions opt-in. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full check list; pull requests run the same checks on a Windows runner and attach the tested files to the workflow run. They do not create a release. Open test gaps are listed under [Not verified yet](docs/roadmap.md#not-verified-yet).

Run `./smoke.ps1` after building on a Windows desktop with at least one recognized process (PowerShell works). It checks the real app via UI Automation, never presses a close button inside it, and closes only its own instance. `cargo test --release -- --ignored` runs the live NVML and PDH tests.

MIT licensed. Contributions welcome. Do not include `target/` or user session captures in a source distribution.
