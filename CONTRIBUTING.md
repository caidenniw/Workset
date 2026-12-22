# Contributing to Workset

For a bug, include Windows and Workset versions, steps to reproduce, expected behavior and what happened instead. Use synthetic names and fixtures. Do not attach process dumps, command lines, window titles, profile paths, logs containing secrets or screenshots of private sessions.

Keep changes focused. Workset must work locally as a standard user. System actions require explicit review and consent. A stale identity, missing permission or uncertain match must not trigger an action. Include a regression test for the changed behavior, including refusal paths. Use simulated IPC in UI tests, not real applications or listeners. A test that closes something may target only a process that the same test started.

## Check a change

Use Windows x64, stable Rust MSVC with rustfmt and Clippy, the [desktop build prerequisites](README.md#run-from-source), Node.js 20+ with npm, and installed Microsoft Edge. Run from the repository root in PowerShell:

```powershell
cargo fmt --all -- --check
node tests/diagnosis.mjs
npm --prefix tests ci
npm --prefix tests test
cargo clippy --release --locked --all-targets -- -D warnings
cargo test --release --locked
cargo build --release --locked
```

`cargo test` includes live tests on your desktop. They scan processes read-only, and build small helper programs with Windows PowerShell in your temporary folder, then ask only those helpers to close. Each helper exits by itself after 30 seconds.

The UI tests use an isolated browser with simulated IPC. Set `$env:BROWSER_CHANNEL = 'chrome'` to use installed Chrome instead. For UI changes also describe keyboard, focus and scaling checks. In the pull request, explain the user-visible change, list checks run and flag what remains unverified. Do not commit binaries, `target/`, `node_modules/` or local captures. Windows checks stage build artifacts after the disposable runner passes installer checks. Only a matching version tag can create a draft prerelease.

For a read-only live inventory check use `./smoke.ps1 -Inventory`; it scans and never presses a close button. Do not confirm a close plan in a real window to test a change unless every selected app is one you can afford to lose. Add `-Diagnose` for a minimized recording. `./benchmark.ps1 -Minimized -Duration 7200` measures a dedicated minimized instance for two hours; keep the window minimized throughout. Compare repeated runs before interpreting the change in private bytes.

## Check packaging

Use Windows PowerShell 5.1 and an unused output filename. The build needs only the release executable and Windows' built-in installer and cabinet tools. No Tauri CLI, signing credentials or installation needed.

```powershell
powershell.exe -NoProfile -File packaging/build-msi.ps1 -Exe target/release/workset.exe -Output target/Workset-0.4.0-x64.msi -Version 0.4.0
```

The script checks x64 and file version, embeds the executable, then reopens the MSI read-only, checks setup and removal tables, and compares the extracted executable's SHA-256 with the input. It never runs the executable or installs the MSI. Keep the script defaults, Cargo and Tauri versions in sync for releases. Preserve the upgrade and component IDs.

The unsigned package targets `%LOCALAPPDATA%\Programs\Workset` and the current user's Start menu. It assumes WebView2 is already installed. For release testing, use a disposable standard-user Windows VM: install offline, check the shortcut, upgrade from the previous version, then uninstall via **Settings > Apps > Installed apps**. Verify the executable and shortcut are removed. Table validation alone does not exercise those operations.
