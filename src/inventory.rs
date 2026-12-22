use std::{
    collections::{HashMap, HashSet},
    sync::{
        LazyLock,
        mpsc::{SyncSender, sync_channel},
    },
    time::Duration,
};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, Uid, UpdateKind};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible},
};

#[derive(serde::Serialize)]
pub struct Inventory {
    items: Vec<Item>,
    services_available: bool,
}

#[derive(serde::Serialize)]
struct Item {
    pid: u32,
    name: String,
    memory: u64,
    visible: bool,
    services: Vec<String>,
    own: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Service {
    process_id: u32,
    name: String,
}

fn group_services(rows: Vec<Service>) -> HashMap<u32, Vec<String>> {
    let mut hosts = HashMap::<_, Vec<_>>::new();
    for row in rows {
        if row.process_id != 0 {
            hosts.entry(row.process_id).or_default().push(row.name);
        }
    }
    for names in hosts.values_mut() {
        names.sort_unstable();
    }
    hosts
}

// Bound the wait and number of workers even if a local WMI provider stalls.
fn services() -> Option<Vec<Service>> {
    type Reply = SyncSender<Option<Vec<Service>>>;
    static WORKER: LazyLock<Option<SyncSender<Reply>>> = LazyLock::new(|| {
        let (tx, rx) = sync_channel::<Reply>(1);
        std::thread::Builder::new()
            .spawn(move || {
                for reply in rx {
                    let rows = wmi::WMIConnection::new().and_then(|connection| {
                        connection.raw_query(
                            "SELECT ProcessId, Name FROM Win32_Service WHERE ProcessId > 0",
                        )
                    });
                    let _ = reply.send(rows.ok());
                }
            })
            .ok()?;
        Some(tx)
    });
    crate::gpu::request(WORKER.as_ref()?, Duration::from_secs(3)).flatten()
}

unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
    // SAFETY: EnumWindows borrows the caller's set synchronously; no HWND escapes.
    unsafe {
        let mut pid = 0;
        if IsWindowVisible(hwnd) != 0 && GetWindowThreadProcessId(hwnd, &mut pid) != 0 {
            (*(data as *mut HashSet<u32>)).insert(pid);
        }
    }
    1
}

fn identity(process: &Process) -> Option<(&Uid, Pid)> {
    process.user_id().zip(process.session_id())
}

fn same_owner<T: Eq>(current: Option<T>, other: Option<T>) -> bool {
    current.is_some() && current == other
}

pub fn sample() -> Result<Inventory, &'static str> {
    let rows = services();
    let services_available = rows.is_some();
    let mut hosts = group_services(rows.unwrap_or_default());
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_memory()
            .with_user(UpdateKind::Always),
    );
    if system.processes().is_empty() {
        return Err("Cannot read running processes.");
    }
    let current = system
        .process(Pid::from_u32(std::process::id()))
        .and_then(identity);
    let mut visible = HashSet::<u32>::new();
    // SAFETY: the set outlives every callback and is exclusively borrowed during enumeration.
    if unsafe { EnumWindows(Some(collect), (&mut visible as *mut HashSet<u32>) as LPARAM) } == 0 {
        return Err("Cannot check window visibility.");
    }
    let mut items = Vec::new();
    for process in system.processes().values() {
        let pid = process.pid().as_u32();
        if pid == 0 {
            continue;
        }
        let name = process.name().to_string_lossy();
        items.push(Item {
            pid,
            name: name
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or_default()
                .to_owned(),
            memory: process.memory(),
            visible: visible.contains(&pid),
            services: hosts.remove(&pid).unwrap_or_default(),
            own: same_owner(current, identity(process)),
        });
    }
    items.sort_unstable_by_key(|item| (std::cmp::Reverse(item.memory), item.pid));
    Ok(Inventory {
        items,
        services_available,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_or_mismatched_identity_is_not_own() {
        let me = Some(("user", 1));
        assert!(same_owner(me, me));
        assert!(!same_owner(me, Some(("user", 2))));
        assert!(!same_owner(me, Some(("other", 1))));
        assert!(!same_owner(me, None));
        assert!(!same_owner(None::<(&str, u32)>, None));
    }

    #[test]
    fn shared_services_stay_with_their_host() {
        let rows =
            [(7, "B"), (8, "C"), (7, "A"), (0, "Stopped")].map(|(process_id, name)| Service {
                process_id,
                name: name.into(),
            });
        let map = group_services(rows.into());
        assert_eq!(map[&7], ["A", "B"]);
        assert_eq!(map[&8], ["C"]);
        assert!(!map.contains_key(&0));
    }

    #[test]
    fn windows_snapshot_includes_current_process_without_paths() {
        let result = sample().unwrap();
        assert!(
            result
                .items
                .iter()
                .any(|p| p.pid == std::process::id() && p.own)
        );
        assert!(result.items.iter().all(|p| !p.name.contains(['/', '\\'])));
        assert!(result.items.iter().any(|p| !p.visible));
        if result.services_available {
            assert!(result.items.iter().any(|p| !p.services.is_empty()));
        }
    }
}
