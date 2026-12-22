use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_FAIL_SHUTDOWN, FILETIME, GetLastError, HANDLE,
        HWND, LPARAM,
    },
    System::{
        RestartManager::{
            CCH_RM_SESSION_KEY, RM_APP_TYPE, RM_PROCESS_INFO, RM_UNIQUE_PROCESS, RmEndSession,
            RmGetList, RmMainWindow, RmOtherWindow, RmRebootReasonNone,
            RmRebootReasonPermissionDenied, RmRegisterResources, RmShutdown, RmStartSession,
        },
        Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
    },
    UI::WindowsAndMessaging::{
        EnumWindows, GW_OWNER, GWL_STYLE, GetWindow, GetWindowLongPtrW, GetWindowThreadProcessId,
        IsWindowVisible, PostMessageW, WM_CLOSE, WS_DISABLED,
    },
};

fn allowed(name: &str, started: u64, actual: u64, windows: usize) -> bool {
    matches!(name, "chrome.exe" | "brave.exe") && started != 0 && started == actual && windows == 1
}

struct Search {
    pid: u32,
    count: usize,
    window: HWND,
}

unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
    // SAFETY: EnumWindows synchronously borrows this stack-local Search for each callback.
    unsafe {
        let search = &mut *(data as *mut Search);
        let mut owner = 0;
        GetWindowThreadProcessId(hwnd, &mut owner);
        if owner == search.pid && IsWindowVisible(hwnd) != 0 {
            search.count += 1;
            search.window = hwnd;
        }
    }
    1
}

/// Query-only process handle. While it is open, Windows cannot reuse the pid.
pub struct Held(HANDLE);

impl Held {
    pub fn open(pid: u32) -> Option<Self> {
        // SAFETY: no pointers are passed; a non-null handle is owned and closed by Drop.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        (!handle.is_null()).then_some(Self(handle))
    }

    pub fn ticks(&self) -> Option<u64> {
        let mut times = [FILETIME::default(); 4];
        let [created, exited, kernel, user] = &mut times;
        // SAFETY: self owns an open query handle; the four FILETIMEs are distinct and writable.
        let ok = unsafe { GetProcessTimes(self.0, created, exited, kernel, user) };
        (ok != 0).then_some(((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64)
    }

    pub fn image(&self) -> Option<String> {
        let mut path = [0u16; 1024];
        let mut size = path.len() as u32;
        // SAFETY: self owns an open query handle; size matches the writable buffer.
        let ok = unsafe { QueryFullProcessImageNameW(self.0, 0, path.as_mut_ptr(), &mut size) };
        (ok != 0).then(|| String::from_utf16_lossy(&path[..size as usize]))
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        // SAFETY: open() stored a valid handle that nothing else closes.
        unsafe { CloseHandle(self.0) };
    }
}

pub fn creation_ticks(pid: u32) -> Option<u64> {
    Held::open(pid)?.ticks()
}

/// A visible top-level window. `unowned` excludes dialogs and tool windows of another window.
pub struct Visible {
    pub pid: u32,
    pub unowned: bool,
    window: HWND,
}

unsafe extern "system" fn list(hwnd: HWND, data: LPARAM) -> i32 {
    // SAFETY: EnumWindows synchronously borrows the caller's Vec for each callback.
    unsafe {
        let mut pid = 0;
        if IsWindowVisible(hwnd) != 0 && GetWindowThreadProcessId(hwnd, &mut pid) != 0 {
            (*(data as *mut Vec<Visible>)).push(Visible {
                pid,
                unowned: GetWindow(hwnd, GW_OWNER).is_null(),
                window: hwnd,
            });
        }
    }
    1
}

pub fn visible() -> Option<Vec<Visible>> {
    let mut windows = Vec::new();
    // SAFETY: the Vec outlives every callback and is exclusively borrowed during enumeration.
    let ok = unsafe { EnumWindows(Some(list), (&mut windows as *mut Vec<Visible>) as LPARAM) };
    (ok != 0).then_some(windows)
}

const ELEVATED: &str = "This app may be running as administrator. Close it manually.";
const CHANGED: &str = "The app changed or already closed. Scan again.";

fn pin(pid: u32, started: u64) -> Result<Held, &'static str> {
    Held::open(pid)
        .filter(|held| started != 0 && held.ticks() == Some(started))
        .ok_or(CHANGED)
}

/// Posts WM_CLOSE once to each visible unowned window, so the app can show its own prompt.
/// A window disabled by an open dialog is skipped, because a posted message would still reach it.
pub fn close_windows(pid: u32, started: u64) -> Result<&'static str, &'static str> {
    let _held = pin(pid, started)?;
    let (mut sent, mut waiting) = (false, false);
    for found in visible().ok_or("Cannot check app windows. Close it manually.")? {
        let mut owner = 0;
        // SAFETY: owner is writable; a stale HWND only makes these calls fail. The pinned pid
        // cannot be reused, and the owner is checked again right before the message is posted.
        unsafe {
            if found.pid != pid
                || !found.unowned
                || GetWindowThreadProcessId(found.window, &mut owner) == 0
                || owner != pid
            {
                continue;
            }
            if GetWindowLongPtrW(found.window, GWL_STYLE) as u32 & WS_DISABLED != 0 {
                waiting = true;
            } else if PostMessageW(found.window, WM_CLOSE, 0, 0) != 0 {
                sent = true;
            } else if GetLastError() == ERROR_ACCESS_DENIED {
                return Err(ELEVATED);
            }
        }
    }
    if sent {
        Ok("requested")
    } else if waiting {
        Err("This app is waiting for an answer. Open it and finish there.")
    } else {
        Err(CHANGED)
    }
}

/// Restart Manager session limited to explicit process identities. Drop always ends it.
struct Session(u32);

impl Session {
    fn new(apps: &[(u32, u64)]) -> Option<Self> {
        let mut handle = 0;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        // SAFETY: the writable key has the documented CCH_RM_SESSION_KEY + 1 length.
        if unsafe { RmStartSession(&mut handle, 0, key.as_mut_ptr()) } != 0 {
            return None;
        }
        let session = Self(handle);
        let apps: Vec<_> = apps
            .iter()
            .map(|&(pid, ticks)| RM_UNIQUE_PROCESS {
                dwProcessId: pid,
                ProcessStartTime: FILETIME {
                    dwLowDateTime: ticks as u32,
                    dwHighDateTime: (ticks >> 32) as u32,
                },
            })
            .collect();
        // SAFETY: the session is open, count matches the array, and no files or services
        // are registered, so their null arrays are never read.
        let status = unsafe {
            RmRegisterResources(
                handle,
                0,
                std::ptr::null(),
                apps.len() as u32,
                apps.as_ptr(),
                0,
                std::ptr::null(),
            )
        };
        (status == 0).then_some(session)
    }

    /// Affected apps and reboot reasons. More than `capacity` apps is a failure.
    fn apps(&self, capacity: usize) -> Option<(Vec<RM_PROCESS_INFO>, u32)> {
        let mut apps = vec![RM_PROCESS_INFO::default(); capacity];
        let (mut needed, mut count, mut reasons) = (0, capacity as u32, 0);
        // SAFETY: count is the exact writable array length and every output lives through the call.
        let status = unsafe {
            RmGetList(
                self.0,
                &mut needed,
                &mut count,
                apps.as_mut_ptr(),
                &mut reasons,
            )
        };
        apps.truncate(count as usize);
        (status == 0).then_some((apps, reasons))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // SAFETY: new() stored an open session handle that nothing else ends.
        unsafe { RmEndSession(self.0) };
    }
}

fn windowed(kind: RM_APP_TYPE) -> bool {
    kind == RmMainWindow || kind == RmOtherWindow
}

fn identity(app: &RM_PROCESS_INFO) -> (u32, u64) {
    let start = app.Process.ProcessStartTime;
    (
        app.Process.dwProcessId,
        ((start.dwHighDateTime as u64) << 32) | start.dwLowDateTime as u64,
    )
}

/// The subset of (pid, ticks) that Restart Manager can ask to close through a window.
/// One session for all candidates; close_tray checks its single target again.
pub fn closable(apps: &[(u32, u64)]) -> Vec<(u32, u64)> {
    if apps.is_empty() {
        return Vec::new();
    }
    Session::new(apps)
        .and_then(|session| session.apps(apps.len() * 2))
        .map_or_else(Vec::new, |(found, _)| {
            found
                .iter()
                .filter(|app| windowed(app.ApplicationType))
                .map(identity)
                .collect()
        })
}

/// Asks one app without a visible window to close. It is never forced and never restarted.
/// Restart Manager ignores a wrong creation time and reports the pid's real one, so the pinned
/// handle and the returned identity are what prove that this is the intended process.
pub fn close_tray(pid: u32, started: u64) -> Result<&'static str, &'static str> {
    const REFUSED: &str = "Windows cannot close this app safely. Close it manually.";
    let _held = pin(pid, started)?;
    let session = Session::new(&[(pid, started)]).ok_or(REFUSED)?;
    let (apps, reasons) = session.apps(1).ok_or(REFUSED)?;
    if reasons & RmRebootReasonPermissionDenied as u32 != 0 {
        return Err(ELEVATED);
    }
    if reasons != RmRebootReasonNone as u32
        || !matches!(&apps[..], [app] if identity(app) == (pid, started) && windowed(app.ApplicationType))
    {
        return Err(REFUSED);
    }
    // SAFETY: the session is open and holds only the verified process. Flags 0 means a normal
    // request with no forced shutdown; no callback is passed.
    match unsafe { RmShutdown(session.0, 0, None) } {
        0 => Ok("closed"),
        ERROR_FAIL_SHUTDOWN => {
            Err("The app did not close. Open it, finish or save your work, then close it there.")
        }
        _ => Err("Windows could not confirm that the app closed. Scan again."),
    }
}

pub fn request(pid: u32, name: &str, started: u64) -> Result<String, String> {
    let mut search = Search {
        pid,
        count: 0,
        window: std::ptr::null_mut(),
    };
    let mut owner = 0;
    let mut path = [0u16; 1024];
    let mut size = path.len() as u32;
    let mut times = [FILETIME::default(); 4];
    // SAFETY: all buffers live through the calls. Pin process identity with a query-only
    // handle through dispatch. No termination rights, no broadcast, no retries.
    let sent = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err("Cannot verify the process. Close it manually.".into());
        }
        let verified = GetProcessTimes(
            handle,
            &mut times[0],
            &mut times[1],
            &mut times[2],
            &mut times[3],
        ) != 0
            && QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut size) != 0
            && EnumWindows(Some(collect), (&mut search as *mut Search) as LPARAM) != 0;
        let ticks = ((times[0].dwHighDateTime as u64) << 32) | times[0].dwLowDateTime as u64;
        let name = name.to_ascii_lowercase();
        let ok = verified
            && allowed(&name, started, ticks, search.count)
            && String::from_utf16_lossy(&path[..size as usize])
                .rsplit('\\')
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case(&name))
            && crate::inventory::owns(pid)
            && GetWindowThreadProcessId(search.window, &mut owner) != 0
            && owner == pid
            && GetWindowLongPtrW(search.window, GWL_STYLE) as u32 & WS_DISABLED == 0
            && PostMessageW(search.window, WM_CLOSE, 0, 0) != 0;
        CloseHandle(handle);
        ok
    };
    if sent {
        Ok("Close requested. Check the browser for prompts, then refresh.".into())
    } else {
        Err("Could not verify one matching window. Close it manually instead.".into())
    }
}

#[test]
fn refuses_ambiguous_or_replaced_windows() {
    assert!(allowed("chrome.exe", 12, 12, 1));
    assert!(!allowed("brave.exe", 12, 13, 1));
    assert!(!allowed("chrome.exe", 0, 0, 1));
    assert!(!allowed("chrome.exe", 12, 12, 2));
    assert!(!allowed("obs64.exe", 12, 12, 1));
}

#[cfg(test)]
pub mod live {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
        sync::atomic::{AtomicU32, Ordering},
        time::{Duration, Instant},
    };

    // A GUI program, because Restart Manager reports a PowerShell form as a console app.
    // It always exits by itself after 30 seconds, so cleanup never needs to stop a process.
    const SOURCE: &str = r#"
        using System; using System.Diagnostics; using System.Windows.Forms;
        static class Kid { [STAThread] static void Main(string[] args) {
            var form = new Form { StartPosition = FormStartPosition.Manual, Left = -4000, Top = -4000 };
            form.FormClosing += (s, e) => e.Cancel = args[1] == "refuse";
            form.FormClosed += (s, e) => Application.Exit();
            var limit = new Timer { Interval = 30000 };
            limit.Tick += (s, e) => Environment.Exit(1);
            limit.Start();
            var handle = form.Handle;
            if (args[0] == "show") form.Show();
            if (args[1] == "waiting") form.Enabled = false;
            Console.WriteLine(Process.GetCurrentProcess().Id);
            Application.Run();
        } }"#;

    /// A process this test started from an executable only this test uses.
    pub struct Kid {
        pub pid: u32,
        pub ticks: u64,
        exe: PathBuf,
    }

    impl Kid {
        /// The launcher exits first, so the app is not part of the test's own process tree.
        pub fn spawn(show: &str, close: &str) -> Self {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let exe = std::env::temp_dir().join(format!(
                "workset-test-{}-{}.exe",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let built = Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command"])
                .arg(
                    "Add-Type -TypeDefinition $env:KID_SOURCE -OutputAssembly $env:KID_EXE \
                     -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms",
                )
                .env("KID_SOURCE", SOURCE)
                .env("KID_EXE", &exe)
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .unwrap();
            assert!(built.success());
            let mut launcher = Command::new("cmd.exe")
                .args(["/c", "start", "", "/b"])
                .arg(&exe)
                .args([show, close])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut line = String::new();
            BufReader::new(launcher.stdout.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            launcher.wait().unwrap();
            let pid = line.trim().parse().unwrap();
            let ticks = creation_ticks(pid).unwrap();
            Self { pid, ticks, exe }
        }

        pub fn running(&self) -> bool {
            // An exited process can keep its identity while others hold a handle, but its
            // executable can be deleted only after it is gone.
            std::fs::OpenOptions::new()
                .write(true)
                .open(&self.exe)
                .is_err()
        }

        pub fn exits(&self) -> bool {
            let end = Instant::now() + Duration::from_secs(10);
            while self.running() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            !self.running()
        }
    }

    impl Drop for Kid {
        fn drop(&mut self) {
            for _ in 0..4 {
                if self.exits() {
                    break;
                }
            }
            let _ = std::fs::remove_file(&self.exe);
        }
    }

    #[test]
    fn closes_own_visible_child_through_its_window() {
        let kid = Kid::spawn("show", "allow");
        assert!(crate::inventory::owns(kid.pid));
        assert!(
            close_windows(kid.pid, kid.ticks + 1).is_err(),
            "replaced process must be refused"
        );
        assert!(kid.running());
        assert_eq!(close_windows(kid.pid, kid.ticks), Ok("requested"));
        assert!(kid.exits());
        assert!(close_windows(kid.pid, kid.ticks).is_err());
    }

    #[test]
    fn never_asks_a_window_that_waits_for_a_dialog() {
        let kid = Kid::spawn("show", "waiting");
        let error = close_windows(kid.pid, kid.ticks).unwrap_err();
        assert!(error.contains("waiting for an answer"), "{error}");
        std::thread::sleep(Duration::from_millis(500));
        assert!(kid.running(), "no message may reach it");
    }

    #[test]
    fn closes_only_the_exact_hidden_child_through_restart_manager() {
        let kid = Kid::spawn("hide", "allow");
        assert!(close_windows(kid.pid, kid.ticks).is_err(), "no window");
        assert!(close_tray(kid.pid, kid.ticks + 1).is_err());
        let replaced = (kid.pid, kid.ticks + 1);
        assert!(!closable(&[replaced]).contains(&replaced));
        assert!(kid.running());
        assert_eq!(close_tray(kid.pid, kid.ticks), Ok("closed"));
        assert!(kid.exits());
        assert!(!windowed(
            windows_sys::Win32::System::RestartManager::RmConsole
        ));
    }

    #[test]
    fn never_forces_an_app_that_refuses_to_close() {
        let kid = Kid::spawn("hide", "refuse");
        assert_eq!(closable(&[(kid.pid, kid.ticks)]), [(kid.pid, kid.ticks)]);
        let error = close_tray(kid.pid, kid.ticks).unwrap_err();
        assert!(error.contains("did not close"), "{error}");
        assert!(kid.running(), "app must survive");
    }
}
