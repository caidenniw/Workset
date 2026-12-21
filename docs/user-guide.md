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

Keep the window visible and select **Diagnose · 60s** while reproducing the slowdown. Sampling changes from about five seconds to one second. A valid run needs at least 45 samples over at least 60 seconds, with increasing timestamps, no gap over three seconds and valid CPU and available RAM values. Restart after an interruption.

A finding requires at least 75% of all samples to meet its threshold. Missing values do not count as hits. Commit is assessed only if present throughout.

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

## Shortcuts and common issues

| Shortcut | Action |
| --- | --- |
| Ctrl+K | Open commands |
| Ctrl+F | Focus workload search |
| Escape in search | Clear search |
| Left / Right on the plot | Inspect adjacent readings |

If a session is missing, clear filters and refresh. Unrecognized launchers may not appear. If a close request is unavailable, verify the PID and close the window yourself. If profile saving fails, check local storage availability before relying on a checkpoint.
