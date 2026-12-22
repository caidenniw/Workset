# Privacy and safety

Workset runs locally. It has no account, analytics endpoint or cloud sync. Run it as a standard user. These statements describe the app, not independent services such as Windows, WebView2 or GPU drivers.

## What the app reads

- The Rust host samples process names, IDs, parent links, start times, CPU and memory. It inspects selected command lines for browser flags, agent and MCP signatures and project hints. A recognized folder basename is a hint, not a trusted identity.
- Windows TCP listener tables associate port numbers with PIDs. Copying a port writes a localhost address to the clipboard. Workset does not probe the listener.
- Windows counters supply commit, disk and paging readings. NVIDIA readings use `nvml.dll` from System32. When LibreHardwareMonitor is running, Workset queries the CPU Package temperature in its local WMI namespace.
- On request, Workset looks in `%APPDATA%\obs-studio\logs` for the latest timestamped log by filename. It checks for a fixed local drive, rejects reparse points and offline files, and stops if more than 256 entries are encountered. It reads at most the last 256 KiB of a file modified within 24 hours. Only a recognized encoder label, numeric statistics, age and conflict flag are returned, not raw log text.
- **Deep review** requests a separate local process inventory, including executables outside the normal workload list. The WebView receives executable basenames, PIDs with creation times, working set sizes, window visibility, service names, whether a process is yours and is an app's main process, how it could be asked to close, and a fixed reason when it cannot. Entries outside the chosen scope are also received in memory. Rust reads executable paths to recognize Windows components but does not send them; account names and security identifiers are not sent either. Service names and executable names may themselves be sensitive. The service lookup uses local WMI; if it fails, every app is read only.

## What other people might see

The WebView receives process and group labels, IDs, project hints, port numbers, metrics and review status. Raw command lines, full executable paths and window titles are not part of the snapshot. Names and folder hints can still reveal private work. Hide the window before screen sharing and use synthetic examples in reports.

## What persists

| WebView local storage key | Content |
| --- | --- |
| `workset.deep.v2` | Deep review keep lists for each workspace and the reopen checklist: executable names only, up to 100 per list |
| `theme` | Theme choice |
| `workset.profiles.v1` | Profile names and selected kinds or application labels |
| `workset.checkpoint.v1` | Parking labels and counts |

Names from the older key `workset.deep.v1` are moved to `workset.deep.v2` and the old key is removed. If storage is blocked, kept apps and the checklist last until Workset closes.

Do not use secrets as profile names. Remove kept apps and clear the reopen checklist in **Deep review**. Delete saved profiles and clear the checkpoint in **Profiles**. Performance history, process identities and protection choices are not saved in these keys. The MSI registers the installed application for the current user; uninstalling it is not a guarantee that WebView data is erased.

## What confirmation permits

Workset closes nothing without a confirmed plan, and never force-closes a process. There are two plans.

**Workloads plan.** It separates manual tasks from eligible browser requests and excludes protected sessions. Rust checks the recent candidate and its group again, then checks the executable name, creation time, same user and session, a single visible window and its owner before posting `WM_CLOSE` to Chrome or Brave.

**Deep review plan.** It can ask any app that the latest scan offered:

1. Before each request, Rust scans again and requires the same process ID, creation time and close method. The identity includes the creation time because Windows can reuse a PID.
2. An app with a window gets one `WM_CLOSE` for each visible top-level window. A window blocked by an open dialog is not asked.
3. A background app is asked through Windows Restart Manager, limited to that one process and without the force option. **It may close without offering to save.** Workset does not ask Restart Manager to restart it.
4. An app can refuse, keep running in the background or restart itself. Workset reports what a new scan finds and does not escalate.

### What Deep review will not close

- Workset, the processes it started and the ones that started it.
- Executables inside the Windows folder, and any process hosting a service. Workset reads the service list only; it never starts, stops or changes a service.
- Processes of another account or session, and processes whose owner or identity cannot be read.
- Child processes of the same program, and programs with no window that Windows can ask, such as console tools.
- Known tools, matched by the start of their executable name: security, graphics, audio, network and device drivers, power and cooling, anti-cheat, VPN, remote access, WebView2 and streaming apps.

**The list of known tools is not exhaustive**, and a name check is not a publisher signature check. Closing an unlisted tool could stop cooling control, audio, sync or a running job. Check every name, and use **Keep** when unsure.

Save work first. Workset does not change services, fan or power settings, drivers or the registry. The optional MSI package writes the usual per-user install entries.

See [architecture](architecture.md) and [security reporting](../SECURITY.md).
