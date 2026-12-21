use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HWND, LPARAM},
    System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE,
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

pub fn creation_ticks(pid: u32) -> Option<u64> {
    let mut times = [FILETIME::default(); 4];
    // SAFETY: query-only handle, nonoverlapping writable FILETIMEs, closed on both outcomes.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let ok = GetProcessTimes(
            handle,
            &mut times[0],
            &mut times[1],
            &mut times[2],
            &mut times[3],
        );
        CloseHandle(handle);
        (ok != 0)
            .then_some(((times[0].dwHighDateTime as u64) << 32) | times[0].dwLowDateTime as u64)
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
            && GetWindowThreadProcessId(search.window, &mut owner) != 0
            && owner == pid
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
