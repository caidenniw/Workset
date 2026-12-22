# Troubleshooting Workset

## A workload is missing or looks unfamiliar

Clear search with **Escape**, reset filters and resume updates. Wait for two readings before comparing CPU. Workset groups recognized tools, not every Windows process. Expand the group and compare its PID and parent with Task Manager or the original terminal. A repeated MCP label does not prove that a helper is redundant.

## Review is disabled or includes hidden rows

Resume updates, wait for a fresh reading and check whether you marked any unprotected session for **Review**. Filters hide rows without changing the plan. Clear filters before confirming. If ownership is unclear, choose **Keep**.

## Deep review shows only read-only entries

Check the workspace keep list and wait for a fresh Workloads snapshot before scanning again. If service information is unavailable, staging stays disabled. Do not elevate Workset to bypass this check. Open the original app and use its own Exit command if needed. A background process is not proof that a tray icon exists.

## A browser is still running

Workset can request a normal close only for eligible Chrome or Brave windows. Check the browser for prompts and save your work. A browser can keep background processes alive after its windows close. Refresh before comparing available RAM. Stop terminal jobs in their original terminals.

## A recording is incomplete or the chart has a gap

Keep Workset open and the PC awake for the full interval. Minimizing is fine; **Pause** cancels recording. A gap over three seconds invalidates a diagnostic run. The live **Performance** chart does not backfill time spent minimized. Check **Optimize** for recording results.

## A sensor shows a dash

A dash means unavailable, not zero. Wait for another disk reading. GPU metrics depend on supported NVIDIA telemetry. CPU package temperature needs a running LibreHardwareMonitor WMI provider. See the [user guide](user-guide.md) for coverage rules.

## OBS counters are blank

After the stream ends, select **Read latest log** again. Workset checks `%APPDATA%\obs-studio\logs` on a local fixed drive, not a live stream. A nonstandard location, an old log or conflicting counters can leave values unavailable.

## Still stuck?

Follow [Contributing](../CONTRIBUTING.md) for ordinary bugs. Use synthetic examples, never raw logs or command lines. For unexpected data disclosure or a close request sent to the wrong process, follow the [security policy](../SECURITY.md) instead.
