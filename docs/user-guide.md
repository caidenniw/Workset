# Workset user guide

Workset helps you decide which development sessions to keep before switching to a game or a stream. Unlike a full process list, it groups recognized tools by ancestry and highlights project names, MCP helpers and listening ports. Use Task Manager or the original terminal to verify ownership when a label is ambiguous.

## Start Workset

On Windows x64 with WebView2, [build from source](../README.md#run-from-source) and open `target\release\workset.exe` as a standard user. If you built the [per-user MSI](../CONTRIBUTING.md#check-packaging), you can install it instead and open Workset from Start. The package is unsigned. If Windows warns you, check the source and provenance before proceeding. Remove an installed copy through Settings > Apps > Installed apps.

## Before a game or stream

1. Open **Workloads**. Wait for two readings before comparing CPU use. Sort by RAM or CPU. A large working set is not necessarily reclaimable memory.
2. Search by project, executable, PID, MCP label or `:5173`. Expand the row to check parents, members and ports. Copying a port does not connect to it. Two folders can have the same name.
3. Choose **Protect session** for a running build or agent you must keep. Protection applies to this session identity in the Workloads plan of the current window, not to future launches or to Deep review.
4. **Manual** leaves choices to you. **Streaming** suggests reviewing agents and development tools. **Gaming** also suggests browsers. Override suggestions with **Keep** or **Review**. Filters hide rows without removing them from the plan.
5. Open **Review plan**. Save work first. Stop manual jobs in their own terminals. From this plan, confirmation can request a normal close only for eligible Chrome or Brave windows. To ask other apps, use [Deep review](#deep-review). This can affect tabs, private windows and downloads. There is no forced shutdown.
6. Refresh and compare available RAM. Other programs may have changed too. A request is not proof that a browser exited.

![Workload review in dark mode with simulated sessions](images/workloads-dark.png)

*Simulated data from the UI tests.*

## Diagnose a slowdown

Use **Diagnose · 60s** for a quick check or choose 1, 5 or 15 minutes in **Optimize** and select **Record**. Minimize Workset and reproduce the slowdown. Keep the app open; Pause cancels recording. Restore the window to review results. The live Performance chart is separate and can have gaps for hidden time.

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

![Performance timeline and OBS summary with simulated readings](images/performance.png)

*Simulated data, not a hardware measurement.*

## Optimize and profiles

**Optimize** links observations to matching workloads. A repeated MCP helper may serve separate clients; a missing parent can mean an intentionally detached job. Inspect before acting.

In **Profiles**, select workload types or application labels, name the profile and save it. **Apply to review** updates the plan without closing anything. Check matches each time. Use **Save checkpoint** before leaving a task. Parking records labels and counts, not terminal state or unsaved changes. Follow the recovery hints in the original tools. **Clear checkpoint** removes the saved reminder. See [local storage details](privacy-and-safety.md).

## Deep review

Deep review finds running apps and asks the ones you choose to close. Scanning closes nothing.

![Deep review in the Deep Clean scope with simulated apps](images/deep-review.png)

*Simulated data. `sample-editor.exe` is kept, two apps are read only and four are selected.*

### Scan and select

1. Choose a scope, then **Scan apps**.

   | Scope | Shows |
   | --- | --- |
   | Standard | Apps with a visible window in your account |
   | Deep Clean | Apps in your account, including background and tray apps |
   | Extreme Review | Everything running. Services and other accounts are read only |

2. Choose the **Workspace** you are preparing for: Gaming, Streaming or Development. Each has its own list of kept apps. **Keep** leaves an app out of every selection for that workspace until you remove it. **Protect session** in Workloads does not apply here.
3. Tick apps, or use **Select all eligible** for the rows shown. Nothing is preselected. Rows group processes by executable name; the size is the sum of their working sets, which can count shared memory twice. A background app may still be uploading, syncing or recording.

A row marked **Read only** cannot be selected and shows why. The reasons are explained in [Troubleshooting](troubleshooting.md#deep-review-shows-an-app-as-read-only).

### What is protected

Workset does not offer to close itself, anything in the Windows folder, processes that host a service, other accounts, processes it cannot identify, or console programs it has no safe way to ask. It also protects known tools by name: security, graphics, audio, network and device drivers, power and cooling, anti-cheat, VPN, remote access, the shared WebView2 host and streaming apps such as OBS Studio.

**The list of known tools is not exhaustive.** An unlisted cooling, audio, backup or accessibility tool can appear as a normal app. If you are not sure what an app does, keep it.

### Confirm and check results

![Confirmation listing window apps and background apps separately](images/deep-review-plan.png)

1. Save your work. Choose **Review and close** and read both lists. Cancel has the focus, and closing the dialog sends nothing. The plan warns when a known browser, terminal or editor would close all its windows, tabs and running sessions, and when your search hides selected apps.
2. Confirm with **Ask … to close**. Workset asks one app at a time. An app with a window gets the same request as its close button and can show its own save prompt. A background app is asked through Windows Restart Manager. **It may close without offering to save.**
3. **Stop after this one** leaves the remaining apps alone. It cannot take back a request already sent.
4. Workset waits 3 seconds, scans again and shows one result per app.

![Results per app and the reopen checklist, simulated](images/deep-review-results.png)

| Result | Meaning |
| --- | --- |
| Closed | The process is gone |
| Still running | It may be waiting at a save prompt, or it moved to the tray |
| Restarted | A new process with the same name appeared |
| Not closed | The request was refused or could not be made. The reason follows |
| Not asked | You stopped first |
| The result could not be checked | The second scan failed. Scan again |

Available memory before and after includes everything else that changed on the PC. It is not a guaranteed gain.

A scan can be used for 2 minutes. After that, scan again before closing apps. Workset never forces an app to close and never retries by itself.

### Reopen checklist

Names of selected apps are saved before the first request, so the list survives if Workset itself closes. Afterwards it keeps apps that closed, may still be closing or could not be checked. Reopen them yourself. The checklist holds app names only, not tabs, files or sessions, and its tick marks are not saved. **Clear checklist** removes it.

## Shortcuts and common issues

| Shortcut | Action |
| --- | --- |
| Ctrl+K | Open commands |
| Ctrl+F | Focus workload search |
| Escape in search | Clear search |
| Left / Right on the plot | Inspect adjacent readings |

If a session is missing, clear filters and refresh. Unrecognized launchers may not appear. If a close request is unavailable, verify the PID and close the window yourself. If profile saving fails, check local storage availability before relying on a checkpoint.
