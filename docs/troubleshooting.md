# Troubleshooting Workset

## A workload is missing or looks unfamiliar

Clear search with **Escape**, reset filters and resume updates. Wait for two readings before comparing CPU. Workset groups recognized tools, not every Windows process. Expand the group and compare its PID and parent with Task Manager or the original terminal. A repeated MCP label does not prove that a helper is redundant.

## Review is disabled or includes hidden rows

Resume updates, wait for a fresh reading and check whether you marked any unprotected session for **Review**. Filters hide rows without changing the plan. Clear filters before confirming. If ownership is unclear, choose **Keep**.

## Deep review shows an app as read only

The row gives the reason:

| Reason | Meaning |
| --- | --- |
| Workset itself | Workset, a process it started or the one that started it |
| Windows component | The executable is inside the Windows folder |
| Protected app | The name matches the built-in list of tools that should keep running |
| Hosts a service | A running Windows service uses this process |
| Other account or unknown owner | Not confirmed as your account and session |
| Identity unavailable | Windows did not give its creation time or location |
| Part of another app | A child of the same program; the main process gets the request |
| Service information unavailable | The service lookup failed, so every app stays read only. Scan again |
| Console or no close method | Windows Restart Manager found no window to ask |

Do not elevate Workset to bypass a check. Use the app's own Exit command. If an app is missing from the list, try a wider scope and clear the search.

## An app did not close in Deep review

- **Still running**: look for a save prompt, or exit the app from its tray icon. Some apps hide to the tray when their window closes.
- **Not closed. This app is waiting for an answer**: a dialog is open in the app. Finish there, then scan again.
- **Not closed. This app may be running as administrator**: close it yourself.
- **Not closed. The app did not close**: a background app refused. Open it, save your work and exit there.
- **Restarted**: the app came back as a new process. Check its own startup or background settings.
- **The result could not be checked**: scan again before assuming anything closed.
- **This scan is older than 2 minutes**: scan again. The earlier selection is discarded.

Workset does not retry or force any of these. If something you need closed, use the **Reopen checklist** and check that app's own recovery options.

## A browser is still running after a Workloads plan

The **Workloads** plan can request a normal close only for eligible Chrome or Brave windows. Deep review can ask other apps too. Check the browser for prompts and save your work. A browser can keep background processes alive after its windows close. Refresh before comparing available RAM. Stop terminal jobs in their original terminals.

## A recording is incomplete or the chart has a gap

Keep Workset open and the PC awake for the full interval. Minimizing is fine; **Pause** cancels recording. A gap over three seconds invalidates a diagnostic run. The live **Performance** chart is separate and can have gaps for time spent minimized. Check **Optimize** for recording results.

## A sensor shows a dash

A dash means unavailable, not zero. Wait for another disk reading. GPU metrics depend on supported NVIDIA telemetry. CPU package temperature needs a running LibreHardwareMonitor WMI provider. See the [user guide](user-guide.md) for coverage rules.

## OBS counters are blank

After the stream ends, select **Read latest log** again. Workset checks `%APPDATA%\obs-studio\logs` on a local fixed drive, not a live stream. A nonstandard location, an old log or conflicting counters can leave values unavailable.

## Still stuck?

Follow [Contributing](../CONTRIBUTING.md) for ordinary bugs. Use synthetic examples, never raw logs or command lines. For unexpected data disclosure or a close request sent to the wrong process, follow the [security policy](../SECURITY.md) instead.
