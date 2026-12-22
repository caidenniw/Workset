# Workset user guide

Workset helps you decide which development sessions to keep before switching to a game or a stream. Unlike a full process list, it groups recognized tools by ancestry and highlights project names, MCP helpers and listening ports. Use Task Manager or the original terminal to verify ownership when a label is ambiguous.

## Start Workset

On Windows x64 with WebView2, [build from source](../README.md#run-from-source) and open `target\release\workset.exe` as a standard user. If you built the [per-user MSI](../CONTRIBUTING.md#check-packaging), you can install it instead and open Workset from Start. The package is unsigned. If Windows warns you, check the source and provenance before proceeding. Remove an installed copy through Settings > Apps > Installed apps.

## Before a game or stream

1. Open **Workloads**. Wait for two readings before comparing CPU use. Sort by RAM or CPU. A large working set is not necessarily reclaimable memory.
2. Search by project, executable, PID, MCP label or `:5173`. Expand the row to check parents, members and ports. Copying a port does not connect to it. Two folders can have the same name.
3. Choose **Protect session** for a running build or agent you must keep. Protection applies to this session identity in the current window, not to future launches.
4. **Manual** leaves choices to you. **Streaming** suggests reviewing agents and development tools. **Gaming** also suggests browsers. Override suggestions with **Keep** or **Review**. Filters hide rows without removing them from the plan.
5. Open **Review plan**. Save work first. Stop manual jobs in their own terminals. Confirmation can request a normal close only for eligible Chrome or Brave windows. This can affect tabs, private windows and downloads. There is no forced shutdown.
6. Refresh and compare available RAM. Other programs may have changed too. A request is not proof that a browser exited.

![Workload review in dark mode with simulated sessions](images/workloads-dark.png)

*Simulated data from the UI tests.*

## Diagnose a slowdown

Use **Diagnose · 60s** for a quick check or choose 1, 5 or 15 minutes in **Optimize** and select **Record**. Minimize Workset and reproduce the slowdown. Keep the app open; Pause cancels recording. Restore the window to review results. The live Performance chart is separate and does not backfill hidden time.

A run needs 45 samples per minute spanning the selected interval, increasing timestamps, no gap over three seconds and at least 75% valid CPU and available RAM readings. A metric below 75% coverage is marked insufficient. Missing data never counts as a hit. Threshold crossings below 75% of all samples are reported as intermittent; at least 75% indicates sustained pressure.

Repeat the same duration under similar load to compare CPU, available RAM and commit in **Optimize**. Open **Session activity, projects and MCP owners** to see grouped memory and ownership hints. A waiting terminal can look inactive even when the job is important.

| Metric | Threshold | What to compare |
| --- | --- | --- |
| CPU | ≥90% | Builds and software encoding |
| Available RAM | <10% | Large workloads and paging |
| Commit | ≥90% of limit | Promised virtual memory, not resident RAM |
| GPU | ≥95% | Same scene with a frame cap |
| VRAM | ≥90% | Lower texture settings |
| Disk latency | ≥30 ms | Concurrent transfers |
| Pages input | ≥100/s | RAM and disk activity; file-backed reads count too |

A clean report can miss brief spikes or a saturated single thread. Repeat the same workload after changing one thing at a time.

## Performance and OBS

**Performance** keeps up to 120 readings in memory. Select a metric, inspect points with the pointer or arrow keys, or use the table. Gaps over eight seconds break the line. The view also includes disk throughput, encoder use and CPU/GPU temperatures.

A dash means unavailable, not zero. GPU readings require supported NVIDIA telemetry. CPU package temperature requires a running LibreHardwareMonitor WMI provider. Disk counters may need a second reading.

Choose **Read latest log** to check the newest timestamped OBS Studio log. Rendering lag, encoding lag and network drops describe different problems. Try again after stopping the stream if counters are missing. Logs older than 24 hours, nonstandard folders and conflicting values can leave fields blank. This is not live stream monitoring.

![OBS summary at narrow window width with simulated readings](images/performance.png)

*Simulated data, not a hardware measurement.*

## Optimize and profiles

**Optimize** links observations to matching workloads. A repeated MCP helper may serve separate clients; a missing parent can mean an intentionally detached job. Inspect before acting.

In **Profiles**, select workload types or application labels, name the profile and save it. **Apply to review** updates the plan without closing anything. Check matches each time. Use **Save checkpoint** before leaving a task. Parking records labels and counts, not terminal state or unsaved changes. Follow the recovery hints in the original tools. **Clear checkpoint** removes the saved reminder. See [local storage details](privacy-and-safety.md).

## Deep review

1. Choose **Gaming**, **Streaming** or **Development**. The keep list applies to browser choices in this view only; it does not change the regular Workloads plan. Protect a specific session in Workloads to exclude it across views.
2. Select **Standard** for visible apps in your user session, **Deep Clean** to add background processes, or **Extreme Review** to include service hosts and unknown owners. Click **Scan apps**. No window does not imply a tray icon. Services and background-only entries are read-only. If service lookup fails, every entry is read-only.
3. Search by executable or service. The total covers all scanned working sets, not just matches. Shared memory can appear more than once. Grouping by name does not establish that all processes are related.
4. Selecting a browser selects its eligible groups. Save a checkpoint for a manual reminder if needed. **Review plan** replaces current workload choices with that selection. Check the exact PIDs before confirming. Cancel to send nothing. No automatic restarts, tab recovery or service changes occur.
5. **Rescan** compares the first scan with the latest. Changes include unrelated processes. A workspace, filter or scope change clears the selection. Checkpoint reminders store browser labels only.

## Shortcuts and common issues

| Shortcut | Action |
| --- | --- |
| Ctrl+K | Open commands |
| Ctrl+F | Focus workload search |
| Escape in search | Clear search |
| Left / Right on the plot | Inspect adjacent readings |

If a session is missing, clear filters and refresh. Unrecognized launchers may not appear. If a close request is unavailable, verify the PID and close the window yourself. If profile saving fails, check local storage availability before relying on a checkpoint.
