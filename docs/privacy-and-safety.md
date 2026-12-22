# Privacy and safety

Workset runs locally. It has no account, analytics endpoint or cloud sync. Run it as a standard user. These statements describe the app, not independent services such as Windows, WebView2 or GPU drivers.

## What the app reads

- The Rust host samples process names, IDs, parent links, start times, CPU and memory. It inspects selected command lines for browser flags, agent and MCP signatures and project hints. A recognized folder basename is a hint, not a trusted identity.
- Windows TCP listener tables associate port numbers with PIDs. Copying a port writes a localhost address to the clipboard. Workset does not probe the listener.
- Windows counters supply commit, disk and paging readings. NVIDIA readings use `nvml.dll` from System32. When LibreHardwareMonitor is running, Workset queries the CPU Package temperature in its local WMI namespace.
- On request, Workset looks in `%APPDATA%\obs-studio\logs` for the latest timestamped log by filename. It checks for a fixed local drive, rejects reparse points and offline files, and stops if more than 256 entries are encountered. It reads at most the last 256 KiB of a file modified within 24 hours. Only a recognized encoder label, numeric statistics, age and conflict flag are returned, not raw log text.

- **Deep review** requests a separate local process inventory, including executables outside the normal workload list. The WebView receives executable basenames, PIDs, working set sizes, window visibility, associated service names and a same-user/session flag. Even filtered entries are received in memory. No account names or security identifiers are required by the UI. Service names and executable names may themselves be sensitive. The lookup uses local WMI; failure disables staging from this view.

## What other people might see

The WebView receives process and group labels, IDs, project hints, port numbers, metrics and review status. Raw command lines, full executable paths and window titles are not part of the snapshot. Names and folder hints can still reveal private work. Hide the window before screen sharing and use synthetic examples in reports.

## What persists

| WebView local storage key | Content |
| --- | --- |
| `workset.deep.v1` | Browser keep lists by workspace and a manual recovery checklist of browser labels |
| `theme` | Theme choice |
| `workset.profiles.v1` | Profile names and selected kinds or application labels |
| `workset.checkpoint.v1` | Parking labels and counts |

Do not use secrets as profile names. Delete saved profiles and clear the checkpoint in **Profiles**. Performance history, process identities and protection choices are not saved in these keys. The MSI registers the installed application for the current user; uninstalling it is not a guarantee that WebView data is erased.

## What confirmation permits

1. The review plan distinguishes manual tasks from eligible browser requests. A protected session is excluded from review.
2. Rust checks the recent candidate and group membership again. The identity includes the process creation time because Windows can reuse a PID.
3. The window guard checks the executable name, creation time, a single eligible visible window and its owner before posting `WM_CLOSE` to Chrome or Brave. Uncertain matches require manual action. A filename check is not a publisher signature check.
4. The application may ignore the message or keep background processes running. Save work first. Workset never escalates to a force kill or changes fan or power settings.

See [architecture](architecture.md) and [security reporting](../SECURITY.md).
