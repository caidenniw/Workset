use std::{
    collections::{HashMap, HashSet},
    sync::{
        LazyLock, Mutex,
        mpsc::{SyncSender, sync_channel},
    },
    time::Duration,
};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, Uid, UpdateKind};
use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;

use crate::window;

#[derive(serde::Serialize)]
pub struct Inventory {
    items: Vec<Item>,
    services_available: bool,
}

#[derive(serde::Serialize)]
struct Item {
    id: String,
    pid: u32,
    #[serde(skip)]
    ticks: u64,
    name: String,
    memory: u64,
    visible: bool,
    services: Vec<String>,
    own: bool,
    root: bool,
    close: Option<Close>,
    reason: &'static str,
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

/// Name prefixes of apps outside the Windows folder that must keep running: closing them can
/// drop protection, cooling, audio, network or remote access, or lose live work.
/// Not exhaustive; unknown tools still need the user's own judgement.
const PROTECTED: &[&str] = &[
    // Security
    "securityhealth",
    "msmpeng",
    "malwarebytes",
    "mbam",
    "avast",
    "avgui",
    "avgtray",
    "avp.exe",
    "avpui",
    "kaspersky",
    "bdagent",
    "bitdefender",
    "egui.exe",
    "eguiproxy",
    "mcafee",
    "mcuicnt",
    "norton",
    "sophos",
    "sentinel",
    "csfalcon",
    "wrsa",
    // GPU, audio, network and device drivers
    "nvidia",
    "nvcontainer",
    "nvsphelper",
    "nvbroadcast",
    "nvdisplay",
    "radeonsoftware",
    "amdrs",
    "amdow",
    "cncmd",
    "igfx",
    "igcc",
    "intelgraphics",
    "intelaudio",
    "displaylink",
    "realtek",
    "rtkaud",
    "rtkuwp",
    "rtkngui",
    "ravcpl",
    "ravbg",
    "rthdvcpl",
    "waves",
    "maxxaudio",
    "dolby",
    "dts",
    "nahimic",
    "killer",
    "syntp",
    "etdctrl",
    "lghub",
    "razer",
    // Power, thermal and fan tools
    "lenovo",
    "legion",
    "vantage",
    "librehardwaremonitor",
    "openhardwaremonitor",
    "hwinfo",
    "msiafterburner",
    "rtss",
    "fancontrol",
    "throttlestop",
    "ghelper",
    "armoury",
    "icue",
    "nzxt",
    // Anti-cheat
    "easyanticheat",
    "eaanticheat",
    "battleye",
    "beservice",
    "vgtray",
    "vgc.exe",
    "faceit",
    // VPN
    "cloudflare warp",
    "warp-",
    "tailscale",
    "openvpn",
    "wireguard",
    "nordvpn",
    "protonvpn",
    "expressvpn",
    "mullvad",
    "zerotier",
    "forticlient",
    "pangpa",
    "vpnui",
    "csc_ui",
    "surfshark",
    // Remote access
    "sunshine",
    "remoting_",
    "anydesk",
    "teamviewer",
    "rustdesk",
    "parsec",
    "winvnc",
    "tvnserver",
    // Shared web view host, and streaming apps because their live state cannot be proven
    "msedgewebview2.exe",
    "obs32",
    "obs64",
    "obs-browser-page",
    "streamlabs",
];

fn protected(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    PROTECTED.iter().any(|prefix| name.starts_with(prefix))
}

fn windows_dir() -> Option<String> {
    let mut path = [0u16; 260];
    // SAFETY: the length matches the writable buffer.
    let size = unsafe { GetSystemWindowsDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    (size > 0 && size < path.len()).then(|| String::from_utf16_lossy(&path[..size]))
}

fn inside(path: &str, dir: &str) -> bool {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let dir = dir.trim_end_matches('\\');
    path.split_at_checked(dir.len())
        .is_some_and(|(head, rest)| head.eq_ignore_ascii_case(dir) && rest.starts_with('\\'))
}

#[derive(Clone, Default)]
struct Node {
    parent: Option<u32>,
    ticks: u64,
    path: Option<String>,
}

/// The recorded parent, unless creation times prove that its pid was reused.
fn live_parent(nodes: &HashMap<u32, Node>, pid: u32) -> Option<u32> {
    let node = nodes.get(&pid)?;
    let id = node.parent.filter(|id| *id != pid)?;
    let parent = nodes.get(&id)?;
    (node.ticks == 0 || parent.ticks <= node.ticks).then_some(id)
}

fn descends(nodes: &HashMap<u32, Node>, pid: u32, from: u32) -> bool {
    // The limit ends a loop that unknown creation times could hide.
    std::iter::successors(Some(pid), |&pid| live_parent(nodes, pid))
        .take(256)
        .any(|pid| pid == from)
}

fn is_root(nodes: &HashMap<u32, Node>, pid: u32) -> bool {
    let path = |pid| nodes.get(&pid).and_then(|node| node.path.as_deref());
    !live_parent(nodes, pid)
        .and_then(path)
        .zip(path(pid))
        .is_some_and(|(parent, own)| parent.eq_ignore_ascii_case(own))
}

#[derive(Clone, Copy)]
struct Facts {
    family: bool,
    system: bool,
    protected: bool,
    service: bool,
    own: bool,
    known: bool,
    root: bool,
    services_available: bool,
}

/// Why an app must not be closed, or "" when only the close method is left to find.
fn refusal(facts: Facts) -> &'static str {
    if facts.family {
        "Workset itself"
    } else if facts.system {
        "Windows component"
    } else if facts.protected {
        "Protected app"
    } else if facts.service {
        "Hosts a service"
    } else if !facts.own {
        "Other account or unknown owner"
    } else if !facts.known {
        "Identity unavailable"
    } else if !facts.root {
        "Part of another app"
    } else if !facts.services_available {
        "Service information unavailable"
    } else {
        ""
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Close {
    Window,
    Tray,
}

/// The app behind an offered id, if a fresh scan still offers it the same way.
fn confirm(items: &[Item], id: &str, offered: Close) -> Result<(u32, u64), &'static str> {
    items
        .iter()
        .find(|item| item.id == id && item.close == Some(offered))
        .map(|item| (item.pid, item.ticks))
        .ok_or("The app changed or already closed. Scan again.")
}

#[derive(Default)]
pub struct Closer {
    offered: Mutex<HashMap<String, Close>>,
    busy: Mutex<()>,
}

impl Closer {
    pub fn inspect(&self) -> Result<Inventory, &'static str> {
        let result = scan(None);
        let offers = result.iter().flat_map(|inventory| &inventory.items);
        *self.offered.lock().map_err(|_| RESTART)? = offers
            .filter_map(|item| Some((item.id.clone(), item.close?)))
            .collect();
        result
    }

    pub fn close(&self, id: &str) -> Result<&'static str, &'static str> {
        // Guards only this action: inspections and snapshots never wait for a slow app.
        let _busy = self
            .busy
            .try_lock()
            .map_err(|_| "Another app is still closing. Wait for it to finish.")?;
        let offered = self.offered.lock().map_err(|_| RESTART)?.get(id).copied();
        let offered = offered.ok_or("This app is not in the latest review. Scan again.")?;
        let (pid, ticks) = confirm(&scan(Some(id))?.items, id, offered)?;
        match offered {
            Close::Window => window::close_windows(pid, ticks),
            Close::Tray => window::close_tray(pid, ticks),
        }
    }
}

const RESTART: &str = "Restart Workset to review background apps.";

fn identity(process: &Process) -> Option<(&Uid, Pid)> {
    process.user_id().zip(process.session_id())
}

fn same_owner<T: Eq>(current: Option<T>, other: Option<T>) -> bool {
    current.is_some() && current == other
}

/// Same user and session as Workset. The caller holds the process open so the pid stays valid.
pub fn owns(pid: u32) -> bool {
    let (me, pid) = (Pid::from_u32(std::process::id()), Pid::from_u32(pid));
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[me, pid]),
        // Nothing is stale in a new System, and removal would drop a repeated pid.
        false,
        ProcessRefreshKind::nothing().with_user(UpdateKind::Always),
    );
    let owner = |pid| system.process(pid).and_then(identity);
    same_owner(owner(me), owner(pid))
}

/// `only` limits the Restart Manager query to one id for the check right before a close.
fn scan(only: Option<&str>) -> Result<Inventory, &'static str> {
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
    let windows_dir = windows_dir().ok_or("Cannot find the Windows folder.")?;
    let nodes: HashMap<u32, Node> = system
        .processes()
        .values()
        .map(|process| {
            let pid = process.pid().as_u32();
            let held = window::Held::open(pid);
            let node = Node {
                parent: process.parent().map(Pid::as_u32),
                ticks: held.as_ref().and_then(window::Held::ticks).unwrap_or(0),
                path: held.as_ref().and_then(window::Held::image),
            };
            (pid, node)
        })
        .collect();
    let windows = window::visible().ok_or("Cannot check window visibility.")?;
    let visible: HashSet<u32> = windows.iter().map(|w| w.pid).collect();
    let main_window: HashSet<u32> = windows
        .iter()
        .filter(|w| w.unowned)
        .map(|w| w.pid)
        .collect();
    let me = std::process::id();
    let mut items = Vec::new();
    for process in system.processes().values() {
        let pid = process.pid().as_u32();
        if pid == 0 {
            continue;
        }
        let name = process.name().to_string_lossy();
        let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
        let node = &nodes[&pid];
        let services = hosts.remove(&pid).unwrap_or_default();
        let own = same_owner(current, identity(process));
        let root = is_root(&nodes, pid);
        let reason = refusal(Facts {
            family: descends(&nodes, pid, me) || descends(&nodes, me, pid),
            system: node.path.as_ref().is_some_and(|p| inside(p, &windows_dir)),
            protected: protected(name),
            service: !services.is_empty(),
            own,
            known: node.ticks != 0 && node.path.is_some(),
            root,
            services_available,
        });
        items.push(Item {
            id: format!("{pid}:{}", node.ticks),
            pid,
            ticks: node.ticks,
            name: name.to_owned(),
            memory: process.memory(),
            visible: visible.contains(&pid),
            services,
            own,
            root,
            close: (reason.is_empty() && main_window.contains(&pid)).then_some(Close::Window),
            reason,
        });
    }
    let undecided = |item: &Item| item.reason.is_empty() && item.close.is_none();
    let candidates: Vec<_> = items
        .iter()
        .filter(|item| undecided(item) && only.is_none_or(|id| id == item.id))
        .map(|item| (item.pid, item.ticks))
        .collect();
    let tray = window::closable(&candidates);
    for item in items.iter_mut().filter(|item| undecided(item)) {
        if tray.contains(&(item.pid, item.ticks)) {
            item.close = Some(Close::Tray);
        } else {
            item.reason = "Console or no close method";
        }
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

    // The single WMI worker rejects excess requests, so tests that scan take turns.
    static SCAN: Mutex<()> = Mutex::new(());

    fn turn() -> std::sync::MutexGuard<'static, ()> {
        SCAN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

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
    fn owns_itself_but_not_a_system_process() {
        assert!(owns(std::process::id()));
        assert!(!owns(4), "the System process belongs to Windows");
        assert!(!owns(u32::MAX));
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
    fn windows_folder_needs_a_separator_boundary() {
        for path in [r"C:\Windows\explorer.exe", r"c:\WINDOWS\System32\a.exe"] {
            assert!(inside(path, r"C:\Windows"));
            assert!(inside(path, r"C:\Windows\"));
        }
        for path in [
            r"C:\WindowsApps\a.exe",
            r"C:\Program Files\WindowsApps\a.exe",
            r"D:\Windows\a.exe",
            r"C:\Windows",
            "",
        ] {
            assert!(!inside(path, r"C:\Windows"), "{path}");
        }
    }

    #[test]
    fn protects_named_tools_only() {
        for name in [
            "OBS64.exe",
            "obs32.exe",
            "Streamlabs OBS.exe",
            "RtkNGUI64.exe",
            "RAVCpl64.exe",
            "vpnui.exe",
            "Surfshark.exe",
            "WRSA.exe",
            "tvnserver.exe",
            "msedgewebview2.exe",
            "LenovoVantage.exe",
            "LibreHardwareMonitor.exe",
            "Cloudflare WARP.exe",
            "tailscale-ipn.exe",
            "sunshine.exe",
            "remoting_host.exe",
        ] {
            assert!(protected(name), "{name}");
        }
        for name in [
            "chrome.exe",
            "nvim.exe",
            "warp.exe",
            "Code.exe",
            "obsidian.exe",
            "",
        ] {
            assert!(!protected(name), "{name}");
        }
        assert!(PROTECTED.iter().all(|p| *p == p.to_ascii_lowercase()));
    }

    fn node(parent: u32, ticks: u64, path: &str) -> Node {
        Node {
            parent: Some(parent),
            ticks,
            path: Some(path.into()),
        }
    }

    #[test]
    fn finds_main_processes_and_ignores_reused_parents() {
        let nodes = HashMap::from([
            (1, node(99, 10, "shell")),
            (2, node(1, 20, "app")),
            (3, node(2, 30, "APP")),
            (4, node(3, 40, "tool")),
            (5, node(6, 50, "app")),
            (6, node(1, 60, "app")), // newer than its recorded child: pid reused
            (7, node(7, 70, "app")), // corrupt self-parent must not loop
        ]);
        let roots: Vec<_> = (1..=7).filter(|&pid| is_root(&nodes, pid)).collect();
        assert_eq!(roots, [1, 2, 4, 5, 6, 7]);
        assert!(descends(&nodes, 4, 1) && descends(&nodes, 4, 4));
        assert!(!descends(&nodes, 1, 4) && !descends(&nodes, 5, 6));
        assert!(!descends(&nodes, 7, 1));
    }

    #[test]
    fn every_unsafe_fact_blocks_closing() {
        let ok = Facts {
            family: false,
            system: false,
            protected: false,
            service: false,
            own: true,
            known: true,
            root: true,
            services_available: true,
        };
        assert_eq!(refusal(ok), "");
        for (facts, reason) in [
            (
                Facts {
                    family: true,
                    system: true,
                    ..ok
                },
                "Workset itself",
            ),
            (
                Facts {
                    system: true,
                    service: true,
                    ..ok
                },
                "Windows component",
            ),
            (
                Facts {
                    protected: true,
                    ..ok
                },
                "Protected app",
            ),
            (
                Facts {
                    service: true,
                    ..ok
                },
                "Hosts a service",
            ),
            (
                Facts {
                    own: false,
                    known: false,
                    ..ok
                },
                "Other account or unknown owner",
            ),
            (Facts { known: false, ..ok }, "Identity unavailable"),
            (Facts { root: false, ..ok }, "Part of another app"),
            (
                Facts {
                    services_available: false,
                    ..ok
                },
                "Service information unavailable",
            ),
        ] {
            assert_eq!(refusal(facts), reason);
        }
    }

    #[test]
    fn refuses_stale_replaced_or_unoffered_ids() {
        let item = |id: &str, close| Item {
            id: id.into(),
            pid: 7,
            ticks: 12,
            name: "app.exe".into(),
            memory: 0,
            visible: true,
            services: vec![],
            own: true,
            root: true,
            close,
            reason: "",
        };
        let same = [item("7:12", Some(Close::Window))];
        assert_eq!(confirm(&same, "7:12", Close::Window), Ok((7, 12)));
        assert!(confirm(&same, "7:12", Close::Tray).is_err());
        assert!(confirm(&same, "7:11", Close::Window).is_err());
        assert!(confirm(&[item("7:12", None)], "7:12", Close::Window).is_err());
        assert!(confirm(&[], "7:12", Close::Window).is_err());

        let closer = Closer::default();
        assert!(closer.close("7:12").unwrap_err().contains("latest review"));
        let _busy = closer.busy.lock().unwrap();
        assert!(closer.close("7:12").unwrap_err().contains("still closing"));
    }

    #[test]
    fn closes_only_an_offered_app_end_to_end() {
        for (show, method, answer) in [
            ("show", Close::Window, "requested"),
            ("hide", Close::Tray, "closed"),
        ] {
            let kid = window::live::Kid::spawn(show, "allow");
            let _turn = turn();
            let id = format!("{}:{}", kid.pid, kid.ticks);
            let closer = Closer::default();
            assert!(closer.close(&id).is_err(), "not offered yet");
            let result = closer.inspect().unwrap();
            assert!(result.services_available);
            let item = result.items.iter().find(|item| item.id == id).unwrap();
            assert_eq!((item.close, item.reason), (Some(method), ""));
            assert!(kid.running());
            assert_eq!(closer.close(&id), Ok(answer));
            assert!(kid.exits());
            assert!(closer.close(&id).is_err(), "stale after exit");
        }
    }

    #[test]
    fn offers_match_the_contract_on_this_pc() {
        let _turn = turn();
        let started = std::time::Instant::now();
        let closer = Closer::default();
        let result = closer.inspect().unwrap();
        let elapsed = started.elapsed();
        let mut counts = std::collections::BTreeMap::<String, u32>::new();
        for item in &result.items {
            assert_eq!(item.close.is_none(), !item.reason.is_empty());
            if item.close.is_some() {
                assert!(result.services_available && item.own && item.root && item.ticks != 0);
                assert!(item.services.is_empty());
            }
            let key = item
                .close
                .map_or(item.reason.into(), |close| format!("{close:?}"));
            *counts.entry(key).or_default() += 1;
        }
        println!(
            "{} processes in {elapsed:?}: {counts:?}",
            result.items.len()
        );
        let me = result.items.iter().find(|p| p.pid == std::process::id());
        let me = me.unwrap();
        assert_eq!(me.reason, "Workset itself");
        assert!(closer.close(&me.id).is_err());
    }

    #[test]
    fn windows_snapshot_includes_current_process_without_paths() {
        let _turn = turn();
        let result = scan(None).unwrap();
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
