# Workset roadmap

These are development goals, not release commitments. See the [user guide](user-guide.md) for current workflows and the [changelog](../CHANGELOG.md) for finished work.

## Next

- **Test Deep review with real apps.** So far, only helper programs started by the tests have been closed. Real save prompts and tray apps need checks on a disposable Windows machine.
- **Extend the protected list.** It matches known executable names and will always miss some. Reports of missing cooling, audio, security or accessibility tools are useful; include the executable name only.
- **Reduce memory use.** Turning off GPU rendering in WebView2 lowered private commit in one local trial, but a second build using the same WebView2 profile with different flags exited at startup. That would break an update while the older version is open, so the change was not made.

## Constraints that stay

Low activity must never be treated as proof that an app is safe to close. Every close needs a confirmed plan and a fresh identity check. No force option, service control or power and fan changes.

## Not verified yet

- Closing a third-party app, including one showing a real save prompt. The dialog case was tested with a disabled window in a test helper.
- The newly protected tools themselves. Their names are matched in a unit test; the tools were not run.
- A real background app that refuses to close, followed by a failed rescan. This was tested only with simulated data in a browser.
- A Deep review run while sampling is paused. The code reports that memory could not be compared; no test covers it.
- Sampling while minimized. The interface stops its timer when WebView2 reports the page as hidden, but one local measurement suggests it keeps sampling when the window is minimized.
- Overhead beyond one 30-second run per case on one PC.
- Installing, upgrading and removing the MSI built from the current source. The Windows workflow does this on a disposable runner; it has not been run for this source.

## What to test before release

Use synthetic cases for ambiguous ownership and missing telemetry. On Windows, compare readings with Task Manager, check recording while minimized and measure Workset's own CPU and memory use under the same workload. Document limitations alongside results.

See [Privacy and safety](privacy-and-safety.md) and [Contributing](../CONTRIBUTING.md).
