use std::ffi::c_void;
use std::ptr::null_mut;
use std::sync::LazyLock;
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::time::{Duration, Instant};
use windows_sys::Win32::{
    Foundation::FreeLibrary,
    System::{
        LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW},
        SystemInformation::GetSystemDirectoryW,
    },
};

type Requests = SyncSender<SyncSender<Gpu>>;

#[derive(Default, serde::Serialize)]
pub struct Gpu {
    pub load: Option<u32>,
    pub encoder: Option<u32>,
    pub used: Option<u64>,
    pub total: Option<u64>,
    pub temp: Option<u32>,
}

pub fn sample() -> Gpu {
    // One demand-driven worker: a stuck driver cannot block snapshots or spawn more threads.
    static WORKER: LazyLock<Option<Requests>> = LazyLock::new(|| {
        let (tx, rx) = sync_channel(1);
        std::thread::Builder::new().spawn(move || poll(rx)).ok()?;
        Some(tx)
    });
    WORKER
        .as_ref()
        .and_then(|w| request(w, Duration::from_millis(200)))
        .unwrap_or_default()
}

/// Asks a single worker thread for one reading. A busy or hung worker yields `None`.
pub(crate) fn request<T>(worker: &SyncSender<SyncSender<T>>, timeout: Duration) -> Option<T> {
    let (tx, rx) = sync_channel(1);
    worker.try_send(tx).ok()?;
    rx.recv_timeout(timeout).ok()
}

fn metric(status: i32, value: u32, max: u32) -> Option<u32> {
    (status == 0 && value <= max).then_some(value)
}

// nvml.h: nvmlUtilization_t and the unversioned nvmlMemory_t (not v2).
#[repr(C)]
#[derive(Default)]
struct Utilization {
    gpu: u32,
    memory: u32,
}

#[repr(C)]
#[derive(Default)]
struct Memory {
    total: u64,
    free: u64,
    used: u64,
}

type Device = *mut c_void;

fn poll(requests: Receiver<SyncSender<Gpu>>) {
    // Absolute path avoids reusing another module by basename. Restrict dependencies too.
    let mut path = [0u16; 260];
    // SAFETY: size is in UTF-16 code units, including room for the terminator.
    let len = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    if len == 0 || len >= path.len() {
        return;
    }
    let mut path = path[..len].to_vec();
    path.extend("\\nvml.dll\0".encode_utf16());
    // SAFETY: terminated absolute path; no file mapping handle.
    let module = unsafe { LoadLibraryExW(path.as_ptr(), null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
    if module.is_null() {
        return;
    }
    macro_rules! symbol {
        ($name:literal, $ty:ty) => {
            GetProcAddress(module, $name.as_ptr().cast())
                .map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, $ty>(f))
        };
    }
    // SAFETY: exact nvml.h C signatures, NUL-terminated exports, and live stack outputs.
    // No function pointer or device leaves this worker or outlives its module.
    unsafe {
        let init = symbol!(c"nvmlInit_v2", unsafe extern "C" fn() -> i32);
        let shutdown = symbol!(c"nvmlShutdown", unsafe extern "C" fn() -> i32);
        let get = symbol!(
            c"nvmlDeviceGetHandleByIndex_v2",
            unsafe extern "C" fn(u32, *mut Device) -> i32
        );
        let load = symbol!(
            c"nvmlDeviceGetUtilizationRates",
            unsafe extern "C" fn(Device, *mut Utilization) -> i32
        );
        let encoder = symbol!(
            c"nvmlDeviceGetEncoderUtilization",
            unsafe extern "C" fn(Device, *mut u32, *mut u32) -> i32
        );
        let memory = symbol!(
            c"nvmlDeviceGetMemoryInfo",
            unsafe extern "C" fn(Device, *mut Memory) -> i32
        );
        let temp = symbol!(
            c"nvmlDeviceGetTemperature",
            unsafe extern "C" fn(Device, u32, *mut u32) -> i32
        );
        if let (Some(init), Some(shutdown), Some(get)) = (init, shutdown, get) {
            let read = || {
                // ponytail: one NVIDIA adapter; enumerate by index for multi-GPU support.
                let mut device = null_mut();
                if get(0, &mut device) != 0 || device.is_null() {
                    return None;
                }
                let mut util = Utilization::default();
                let mut mem = Memory::default();
                let (mut enc, mut period, mut degrees) = (0, 0, 0);
                let has_memory = memory.is_some_and(|f| f(device, &mut mem) == 0)
                    && mem.total != 0
                    && mem.used <= mem.total;
                Some(Gpu {
                    load: load.and_then(|f| metric(f(device, &mut util), util.gpu, 100)),
                    encoder: encoder
                        .and_then(|f| metric(f(device, &mut enc, &mut period), enc, 100)),
                    used: has_memory.then_some(mem.used),
                    total: has_memory.then_some(mem.total),
                    temp: temp.and_then(|f| metric(f(device, 0, &mut degrees), degrees, 150)),
                })
            };
            serve(
                requests,
                Duration::from_secs(30),
                || init() == 0,
                || {
                    shutdown();
                },
                read,
            );
        }
        FreeLibrary(module);
    }
}

/// Answers requests while NVML is up. A failed init or lost device drops the reply
/// (callers see no data, never zeros) and retries init at most once per `backoff`,
/// so a driver update or late driver start recovers without restarting Workset.
fn serve(
    requests: Receiver<SyncSender<Gpu>>,
    backoff: Duration,
    mut init: impl FnMut() -> bool,
    mut shutdown: impl FnMut(),
    mut read: impl FnMut() -> Option<Gpu>,
) {
    let mut ready = false;
    let mut next = Instant::now();
    for reply in requests {
        if !ready && Instant::now() >= next {
            ready = init();
            next = Instant::now() + backoff;
        }
        if !ready {
            continue;
        }
        match read() {
            Some(gpu) => drop(reply.send(gpu)),
            None => {
                shutdown();
                ready = false;
            }
        }
    }
    if ready {
        shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_idle_from_failed_or_invalid_readings() {
        assert_eq!(metric(0, 0, 100), Some(0));
        assert_eq!(metric(0, 100, 100), Some(100));
        assert_eq!(metric(3, 0, 100), None);
        assert_eq!(metric(0, 101, 100), None);
        assert_eq!(metric(0, u32::MAX, 150), None);
    }

    #[test]
    fn drops_stalled_and_excess_requests_without_returning_stale_data() {
        let (worker, pending) = sync_channel(1);
        assert!(request(&worker, Duration::ZERO).is_none());
        assert!(request(&worker, Duration::ZERO).is_none());
        assert!(pending.try_recv().unwrap().send(Gpu::default()).is_err());
        assert!(pending.try_recv().is_err());
        drop(pending);
        assert!(request(&worker, Duration::ZERO).is_none());
    }

    #[test]
    fn retries_init_and_reinitialises_after_device_loss() {
        use std::cell::Cell;
        let (worker, requests) = sync_channel(4);
        let replies: Vec<_> = (0..3)
            .map(|_| {
                let (tx, rx) = sync_channel(1);
                worker.send(tx).unwrap();
                rx
            })
            .collect();
        drop(worker);
        let (inits, shutdowns, reads) = (Cell::new(0), Cell::new(0), Cell::new(0));
        serve(
            requests,
            Duration::ZERO,
            || {
                inits.set(inits.get() + 1);
                inits.get() > 1
            },
            || shutdowns.set(shutdowns.get() + 1),
            || {
                reads.set(reads.get() + 1);
                (reads.get() > 1).then(|| Gpu {
                    load: Some(7),
                    ..Gpu::default()
                })
            },
        );
        assert!(
            replies[0].recv().is_err(),
            "failed init must not report zeros"
        );
        assert!(
            replies[1].recv().is_err(),
            "lost device must not report zeros"
        );
        assert_eq!(replies[2].recv().unwrap().load, Some(7));
        assert_eq!((inits.get(), shutdowns.get()), (3, 2));

        let (worker, requests) = sync_channel(2);
        for _ in 0..2 {
            worker.send(sync_channel(1).0).unwrap();
        }
        drop(worker);
        let inits = Cell::new(0);
        serve(
            requests,
            Duration::from_secs(3600),
            || {
                inits.set(inits.get() + 1);
                false
            },
            || {},
            || None,
        );
        assert_eq!(inits.get(), 1, "init retries are rate limited");
    }

    #[test]
    #[ignore = "requires an NVIDIA GPU with NVML and encoder telemetry"]
    fn reads_live_nvidia_metrics() {
        for _ in 0..2 {
            let gpu = sample();
            assert!(gpu.load.is_some_and(|v| v <= 100));
            assert!(gpu.encoder.is_some_and(|v| v <= 100));
            assert!(gpu.temp.is_some_and(|v| (1..=150).contains(&v)));
            assert!(
                matches!((gpu.used, gpu.total), (Some(u), Some(t)) if u <= t && t > 1024 * 1024)
            );
        }
    }
}
