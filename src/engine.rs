use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{
    MINIMUM_CPU_UPDATE_INTERVAL, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind,
};

#[derive(Serialize)]
pub struct Snapshot {
    pub cpu: Option<f32>,
    pub total: u64,
    pub available: u64,
    pub groups: Vec<Group>,
    pub ports_available: bool,
}

#[derive(Serialize)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub pid: u32,
    pub age: u64,
    pub cpu: Option<f32>,
    pub memory: u64,
    pub count: usize,
    pub closable: bool,
    pub detached: bool,
    pub project: Option<String>,
    pub members: Vec<Member>,
    #[serde(skip)]
    start: u64,
}

#[derive(Serialize)]
pub struct Member {
    pub pid: u32,
    pub parent: Option<u32>,
    pub ports: Vec<u16>,
    pub mcp: Option<String>,
    pub name: String,
    pub memory: u64,
}

#[derive(Default)]
pub struct Engine {
    system: System,
    sampled: Option<Instant>,
    offered: HashMap<String, String>,
}

impl Engine {
    pub fn has_monitor(&self) -> bool {
        self.system.processes().values().any(|p| {
            p.name()
                .eq_ignore_ascii_case(std::ffi::OsStr::new("LibreHardwareMonitor.exe"))
        })
    }

    pub fn snapshot(&mut self) -> Result<Snapshot, String> {
        let ready = self
            .sampled
            .is_some_and(|t| t.elapsed() >= MINIMUM_CPU_UPDATE_INTERVAL);
        self.system.refresh_memory();
        self.system.refresh_cpu_usage();
        self.sampled = Some(Instant::now());
        let mut groups = scan(&mut self.system, ready)?;
        let ports_available = attach_ports(&mut groups, crate::ports::listeners());
        let total = self.system.total_memory();
        if total == 0 {
            return Err("Unable to read physical memory.".into());
        }
        self.offered = groups
            .iter()
            .filter(|g| g.closable)
            .map(|g| (g.id.clone(), g.name.clone()))
            .collect();
        Ok(Snapshot {
            cpu: ready.then(|| self.system.global_cpu_usage().clamp(0., 100.)),
            total,
            available: self.system.available_memory(),
            ports_available,
            groups,
        })
    }

    pub fn candidate(&mut self, id: &str) -> Result<(u32, String, u64), String> {
        let expected = self
            .offered
            .get(id)
            .ok_or("No matching browser in the latest snapshot.")?;
        // Independent scan: don't trust cached metadata or disturb CPU sampling.
        let current = select(&scan(&mut System::new(), false)?, id)?;
        if &current.1 != expected {
            return Err("Browser identity changed. Refresh and try again.".into());
        }
        Ok(current)
    }
}

fn attach_ports(groups: &mut [Group], listeners: Option<HashMap<u32, Vec<u16>>>) -> bool {
    let Some(mut listeners) = listeners else {
        return false;
    };
    for member in groups.iter_mut().flat_map(|g| &mut g.members) {
        member.ports = listeners.remove(&member.pid).unwrap_or_default();
    }
    true
}

fn select(groups: &[Group], id: &str) -> Result<(u32, String, u64), String> {
    groups
        .iter()
        .find(|g| g.closable && g.id == id)
        .map(|g| (g.pid, g.name.clone(), g.start))
        .ok_or_else(|| "Browser is gone or no longer eligible.".into())
}

struct Row {
    pid: u32,
    parent: u32,
    name: String,
    start: u64,
    cpu: Option<f32>,
    memory: u64,
    gui: bool,
    hints: Hints,
}

#[derive(Default)]
struct Hints {
    agent: Option<&'static str>,
    mcp: Option<&'static str>,
    project: Option<String>,
}

fn hints(name: &str, args: &[std::ffi::OsString]) -> Hints {
    let arg = |i: usize| args.get(i).and_then(|a| a.to_str()).unwrap_or_default();
    let first = arg(0).replace('\\', "/").to_ascii_lowercase();
    let leaf = first.rsplit('/').next().unwrap_or_default();
    let package = first
        .rsplit_once("/node_modules/")
        .map_or(first.as_str(), |(_, p)| p);
    let mut hints = Hints::default();
    // Match launch positions only, never prompt text, environment data or arbitrary options.
    let target = match name {
        "node.exe" | "bun.exe" | "deno.exe" if !first.starts_with('-') => {
            hints.agent = match package {
                "@anthropic-ai/claude-code/cli.js" => Some("Claude Code"),
                "@openai/codex/bin/codex.js" => Some("Codex"),
                "@google/gemini-cli/dist/index.js" => Some("Gemini CLI"),
                "@github/copilot/index.js" => Some("Copilot"),
                "opencode-ai/bin/opencode" => Some("OpenCode"),
                _ => None,
            };
            if leaf == "npx-cli.js" {
                arg(if matches!(arg(1), "-y" | "--yes") {
                    2
                } else {
                    1
                })
            } else {
                package
            }
        }
        "python.exe" | "python3.exe" | "pythonw.exe"
            if arg(0) == "-m" || !first.starts_with('-') =>
        {
            let module = if first == "-m" { arg(1) } else { leaf };
            hints.agent = match module {
                "hermes_cli" | "hermes_cli.main" | "hermes-agent.exe" | "hermes.exe"
                | "hermes-script.py" => Some("Hermes"),
                "aider" | "aider.main" => Some("Aider"),
                _ if first.ends_with("/hermes_cli/main.py") => Some("Hermes"),
                _ => None,
            };
            module
        }
        "uvx.exe" => arg(0),
        "uv.exe" if first == "run" => arg(1),
        "uv.exe" if first == "tool" && arg(1) == "run" => arg(2),
        _ => name.strip_suffix(".exe").unwrap_or(name),
    };
    let target = target
        .rsplit_once('@')
        .filter(|(pkg, _)| !pkg.is_empty())
        .map_or(target, |(pkg, _)| pkg);
    hints.mcp = match target {
        "@upstash/context7-mcp" | "@upstash/context7-mcp/dist/index.js" | "context7-mcp" => {
            Some("Context7")
        }
        "@playwright/mcp" | "@playwright/mcp/cli.js" | "playwright-mcp" => Some("Playwright"),
        "chrome-devtools-mcp" | "chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js" => {
            Some("Chrome DevTools")
        }
        "@modelcontextprotocol/server-filesystem"
        | "@modelcontextprotocol/server-filesystem/dist/index.js" => Some("Filesystem"),
        "github-mcp-server" | "@modelcontextprotocol/server-github/dist/index.js" => Some("GitHub"),
        _ if target.starts_with("@modelcontextprotocol/server-")
            || (!target.contains(['/', '\\'])
                && (target.starts_with("mcp-server-")
                    || target.starts_with("mcp_server_")
                    || target.ends_with("-mcp-server"))) =>
        {
            Some("MCP server")
        }
        _ => None,
    };
    hints.project = if hints.agent.is_some() {
        project(&args[if first == "-m" { 2 } else { 1 }..])
    } else if kind(name) == Some("Agent") || matches!(name, "cargo.exe" | "dotnet.exe" | "uv.exe") {
        project(args)
    } else if matches!(name, "node.exe" | "bun.exe")
        && matches!(
            package,
            "vite/bin/vite.js"
                | "next/dist/bin/next"
                | "webpack/bin/webpack.js"
                | "react-scripts/bin/react-scripts.js"
        )
    {
        arg(0)
            .replace('\\', "/")
            .split_once("/node_modules/")
            .and_then(|(dir, _)| basename(dir))
    } else {
        None
    };
    hints
}

// Stop at positional text or unknown options: their values could be prompts or secrets.
fn project(args: &[std::ffi::OsString]) -> Option<String> {
    let mut args = args.iter().take(16);
    let mut project = None;
    while let Some(arg) = args.next() {
        let arg = arg.to_str()?;
        if matches!(
            arg,
            "build" | "run" | "check" | "test" | "exec" | "--release"
        ) {
            continue;
        }
        let (flag, inline) = arg
            .split_once('=')
            .map_or((arg, None), |(k, v)| (k, Some(v)));
        if !matches!(
            flag,
            "-C" | "--cwd"
                | "--cd"
                | "--project"
                | "--project-dir"
                | "--workspace"
                | "--manifest-path"
        ) {
            break;
        }
        if project.is_some() {
            return None;
        }
        let value = match inline {
            Some(v) => v,
            None => args.next()?.to_str()?,
        };
        let dir = if flag == "--manifest-path" {
            let (dir, file) = value.rsplit_once(['/', '\\'])?;
            if !file.eq_ignore_ascii_case("Cargo.toml") {
                return None;
            }
            dir
        } else {
            value
        };
        project = Some(basename(dir)?);
    }
    project
}

fn basename(dir: &str) -> Option<String> {
    let path = dir.replace('\\', "/");
    let bytes = path.as_bytes();
    if !bytes.first()?.is_ascii_alphabetic() || !path.get(1..)?.starts_with(":/") {
        return None;
    }
    let dir = path[3..].trim_end_matches('/');
    if dir
        .split('/')
        .any(|s| s.is_empty() || matches!(s, "." | ".."))
        || dir.contains(['@', ':', '?', '#', '=', '%'])
    {
        return None;
    }
    let name = dir.rsplit('/').next()?;
    let lower = name.to_ascii_lowercase();
    if name.len() > 48
        || !name.as_bytes().first()?.is_ascii_alphanumeric()
        || name.ends_with([' ', '.'])
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_ .".contains(&b))
        || dir
            .rsplit_once('/')
            .is_some_and(|(parent, _)| parent.eq_ignore_ascii_case("users"))
        || matches!(
            lower.as_str(),
            "users" | "appdata" | "node_modules" | "npm" | "_npx" | "program files" | "windows"
        )
        || [
            "secret",
            "token",
            "password",
            "credential",
            "api_key",
            "api-key",
        ]
        .iter()
        .any(|s| lower.contains(s))
        || ["sk-", "ghp_", "github_pat_", "akia", "eyj", "xox", "glpat-"]
            .iter()
            .any(|s| lower.starts_with(s))
        || [".pem", ".key", ".env", ".json", ".txt", ".exe"]
            .iter()
            .any(|s| lower.ends_with(s))
        || name.split(['-', '_', ' ', '.']).any(|s| s.len() >= 24)
    {
        return None;
    }
    Some(name.to_owned())
}

fn needs_cmd(name: &str) -> bool {
    kind(name) == Some("Agent")
        || matches!(
            name,
            "chrome.exe"
                | "brave.exe"
                | "node.exe"
                | "bun.exe"
                | "deno.exe"
                | "python.exe"
                | "pythonw.exe"
                | "python3.exe"
                | "uv.exe"
                | "uvx.exe"
                | "cargo.exe"
                | "dotnet.exe"
        )
}

fn scan(system: &mut System, ready: bool) -> Result<Vec<Group>, String> {
    let refresh = ProcessRefreshKind::nothing().with_memory().with_cpu();
    if system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh) == 0 {
        return Err("Unable to enumerate processes.".into());
    }
    let candidates: Vec<_> = system
        .processes()
        .values()
        .filter(|p| {
            p.cmd().is_empty() && needs_cmd(&p.name().to_string_lossy().to_ascii_lowercase())
        })
        .map(|p| p.pid())
        .collect();
    if !candidates.is_empty() {
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&candidates),
            false,
            ProcessRefreshKind::nothing()
                .with_cmd(UpdateKind::OnlyIfNotSet)
                .with_exe(UpdateKind::OnlyIfNotSet),
        );
    }
    let cores = system.cpus().len().max(1) as f32;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Invalid system clock.")?
        .as_secs();
    let rows = system
        .processes()
        .values()
        .map(|p| {
            let name = p
                .name()
                .to_string_lossy()
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            let gui = matches!(name.as_str(), "chrome.exe" | "brave.exe")
                && p.exe()
                    .and_then(|path| path.file_name())
                    .is_some_and(|n| n.eq_ignore_ascii_case(std::ffi::OsStr::new(&name)))
                && !p.cmd().is_empty()
                && !p.cmd().iter().skip(1).any(|arg| {
                    let arg = arg.to_string_lossy().to_ascii_lowercase();
                    arg.starts_with("--type")
                        || arg.starts_with("--headless")
                        || arg.starts_with("--no-startup-window")
                });
            Row {
                pid: p.pid().as_u32(),
                parent: p.parent().map_or(0, |pid| pid.as_u32()),
                hints: hints(&name, p.cmd().get(1..).unwrap_or_default()),
                name,
                start: p.start_time(),
                cpu: ready.then(|| p.cpu_usage() / cores),
                memory: p.memory(),
                gui,
            }
        })
        .collect();
    let mut snapshot = groups(rows, now);
    for g in &mut snapshot {
        // sysinfo exposes whole seconds; two process lifetimes may share a PID within a second.
        let ticks = crate::window::creation_ticks(g.pid).unwrap_or_default();
        bind_identity(g, ticks);
    }
    Ok(snapshot)
}

fn bind_identity(group: &mut Group, ticks: u64) {
    let valid =
        group.start != 0 && (ticks / 10_000_000).checked_sub(11_644_473_600) == Some(group.start);
    group.closable &= valid;
    group.start = if valid { ticks } else { 0 };
    group.id = format!("{}:{}", group.pid, group.start);
}

fn kind(name: &str) -> Option<&'static str> {
    Some(match name {
        "hermes.exe" | "hermes-agent.exe" | "claude.exe" | "codex.exe" | "gemini.exe"
        | "opencode.exe" | "aider.exe" | "copilot.exe" => "Agent",
        "node.exe" | "bun.exe" | "deno.exe" | "python.exe" | "pythonw.exe" | "python3.exe"
        | "uv.exe" | "uvx.exe" | "code.exe" | "cursor.exe" | "windsurf.exe" | "devenv.exe"
        | "idea64.exe" | "java.exe" | "javaw.exe" | "cargo.exe" | "rustc.exe"
        | "rust-analyzer.exe" | "go.exe" | "dotnet.exe" | "docker desktop.exe" | "wsl.exe" => {
            "Development"
        }
        "chrome.exe" | "brave.exe" | "msedge.exe" | "firefox.exe" | "vivaldi.exe" | "opera.exe" => {
            "Browser"
        }
        "obs64.exe" | "obs32.exe" | "obs.exe" | "streamlabs obs.exe" => "Streaming",
        "discord.exe" | "slack.exe" | "spotify.exe" | "teams.exe" | "ms-teams.exe" => "Other",
        _ => return None,
    })
}

fn groups(rows: Vec<Row>, now: u64) -> Vec<Group> {
    let by_pid: HashMap<_, _> = rows.iter().map(|r| (r.pid, r)).collect();
    let mut result = HashMap::new();
    let mut blocked = HashSet::new();
    let mut seen = HashSet::new();
    for row in &rows {
        seen.clear();
        let mut node = row;
        let mut root = None;
        let mut cycle = false;
        while node.pid != 0 {
            if !seen.insert(node.pid) {
                cycle = true;
                blocked.extend(seen.iter().copied());
                break;
            }
            if node.name != row.name || row.start == 0 {
                blocked.insert(node.pid);
            }
            if let Some(k) = node
                .hints
                .agent
                .map(|_| "Agent")
                .or_else(|| kind(&node.name))
                .or_else(|| node.hints.mcp.map(|_| "Development"))
            {
                // Agent sessions stay distinct from launching editors. Check every
                // ancestor for close vetoes, even across group boundaries.
                if !matches!(root, Some((_, "Agent"))) {
                    root = Some((node, k));
                }
            }
            if root.is_none()
                && matches!(
                    node.name.as_str(),
                    "pwsh.exe" | "powershell.exe" | "cmd.exe"
                )
            {
                root = Some((node, "Development"));
            }
            let Some(parent) = by_pid.get(&node.parent) else {
                break;
            };
            if parent.start > node.start {
                blocked.insert(parent.pid);
                break;
            }
            node = parent;
        }
        let Some((owner, kind)) = root else { continue };
        let group = result.entry(owner.pid).or_insert_with(|| Group {
            id: format!("{}:{}", owner.pid, owner.start),
            name: owner.hints.agent.unwrap_or(&owner.name).to_owned(),
            project: owner.hints.project.clone(),
            kind,
            pid: owner.pid,
            start: owner.start,
            age: now.saturating_sub(owner.start),
            detached: owner.parent != 0
                && by_pid
                    .get(&owner.parent)
                    .is_none_or(|p| owner.start != 0 && p.start > owner.start && p.start <= now),
            cpu: Some(0.),
            memory: 0,
            count: 0,
            closable: owner.gui
                && matches!(owner.name.as_str(), "chrome.exe" | "brave.exe")
                && (1..=now).contains(&owner.start),
            members: Vec::new(),
        });
        group.cpu = group.cpu.zip(row.cpu).map(|(a, b)| (a + b).clamp(0., 100.));
        group.memory = group.memory.saturating_add(row.memory);
        group.members.push(Member {
            pid: row.pid,
            // A non-root reached its owner through this same parent chain.
            parent: (!cycle
                && row.pid != owner.pid
                && row.start <= now
                && by_pid
                    .get(&row.parent)
                    .is_some_and(|p| (1..=row.start).contains(&p.start)))
            .then_some(row.parent),
            name: row.name.clone(),
            ports: Vec::new(),
            mcp: row.hints.mcp.map(str::to_owned),
            memory: row.memory,
        });
        group.count = group.members.len();
    }
    let mut groups: Vec<_> = result.into_values().collect();
    for g in &mut groups {
        g.closable &= !g.members.iter().any(|m| blocked.contains(&m.pid));
        g.members
            .sort_unstable_by_key(|m| (m.pid != g.pid, std::cmp::Reverse(m.memory), m.pid));
    }
    groups.sort_unstable_by_key(|g| (std::cmp::Reverse(g.memory), g.pid));
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(pid: u32, parent: u32, name: &str) -> Row {
        Row {
            pid,
            parent,
            name: name.to_ascii_lowercase(),
            start: 10,
            cpu: Some(2.0),
            memory: 100,
            gui: true,
            hints: Hints::default(),
        }
    }

    #[test]
    fn same_second_pid_reuse_and_unknown_identity_cannot_close() {
        let ticks = (11_644_473_600 + 10) * 10_000_000u64;
        let browser = || groups(vec![row(42, 0, "chrome.exe")], 15).remove(0);
        let mut first = browser();
        bind_identity(&mut first, ticks + 1);
        assert!(first.closable);
        let mut second = browser();
        bind_identity(&mut second, ticks + 2);
        assert!(select(&[second], &first.id).is_err());
        bind_identity(&mut first, 0);
        assert!(!first.closable);
    }

    #[test]
    fn ambiguous_grandchild_blocks_entire_browser() {
        let mut unknown = row(3, 2, "python.exe");
        unknown.start = 0;
        let groups = groups(
            vec![row(1, 0, "chrome.exe"), row(2, 1, "chrome.exe"), unknown],
            15,
        );
        assert!(groups.iter().all(|g| !g.closable));
    }

    #[test]
    fn agent_owns_mcp_across_shell_not_editor_or_unrelated_services() {
        let g = groups(
            vec![
                row(1, 0, "Code.exe"),
                row(2, 1, "claude.exe"),
                row(3, 2, "cmd.exe"),
                row(4, 3, "node.exe"),
                row(5, 4, "mcp-helper.exe"),
                row(6, 0, "svchost.exe"),
            ],
            15,
        );
        assert_eq!(g.len(), 2);
        assert_eq!(
            (
                g[0].kind,
                g[0].pid,
                g[0].count,
                g[0].memory,
                g[0].cpu,
                g[0].age
            ),
            ("Agent", 2, 4, 400, Some(8.0), 5)
        );
        assert_eq!(
            g[0].members.iter().map(|m| m.parent).collect::<Vec<_>>(),
            [None, Some(2), Some(3), Some(4)]
        );
        assert!(!g[0].detached);
        assert_eq!((g[1].kind, g[1].count), ("Development", 1));
        assert!(g.iter().all(|x| !x.closable));
    }

    #[test]
    fn shell_does_not_swallow_agent_or_browser() {
        let g = groups(
            vec![
                row(1, 0, "pwsh.exe"),
                row(2, 1, "hermes.exe"),
                row(3, 1, "chrome.exe"),
            ],
            15,
        );
        assert_eq!(
            g.iter().map(|g| g.kind).collect::<Vec<_>>(),
            ["Development", "Agent", "Browser"]
        );
    }

    #[test]
    fn nested_shell_launches_distinct_agents_without_hiding_browser_veto() {
        let g = groups(
            vec![
                row(1, 0, "chrome.exe"),
                row(2, 1, "claude.exe"),
                row(3, 2, "pwsh.exe"),
                row(4, 3, "hermes-agent.exe"),
                row(5, 3, "codex.exe"),
            ],
            15,
        );
        assert_eq!(g.iter().filter(|g| g.kind == "Agent").count(), 3);
        assert!(g.iter().all(|g| !g.closable));
    }

    fn command(pid: u32, parent: u32, name: &str, args: &[&str]) -> Row {
        let mut r = row(pid, parent, name);
        r.hints = hints(&r.name, &args.iter().map(Into::into).collect::<Vec<_>>());
        r
    }

    #[test]
    fn only_browser_guards_and_recognized_launchers_need_command_lines() {
        for name in [
            "chrome.exe",
            "brave.exe",
            "codex.exe",
            "node.exe",
            "python.exe",
            "uvx.exe",
            "cargo.exe",
        ] {
            assert!(needs_cmd(name));
        }
        for name in [
            "cmd.exe",
            "pwsh.exe",
            "obs64.exe",
            "msedge.exe",
            "code.exe",
            "mcp-server-git.exe",
            "unknown.exe",
        ] {
            assert!(!needs_cmd(name), "{name}");
        }
    }

    #[test]
    fn cli_signatures_and_mcp_labels_are_position_sensitive() {
        let g = groups(
            vec![
                row(1, 0, "pwsh.exe"),
                command(2, 1, "python.exe", &["-m", "hermes_cli.main"]),
                command(
                    3,
                    2,
                    "node.exe",
                    &[r"C:\bin\node_modules\@upstash\context7-mcp\dist\index.js"],
                ),
                command(
                    4,
                    1,
                    "node.exe",
                    &[r"C:\Bin\node_modules\@anthropic-ai\claude-code\cli.js"],
                ),
                command(5, 4, "uvx.exe", &["mcp-server-private-name"]),
                command(
                    6,
                    4,
                    "node.exe",
                    &[r"C:\bin\node_modules\@openai\codex\bin\codex.js"],
                ),
                command(
                    7,
                    6,
                    "node.exe",
                    &["npx-cli.js", "-y", "@playwright/mcp@latest"],
                ),
            ],
            15,
        );
        let agent = |pid| {
            g.iter()
                .find(|g| g.pid == pid && g.kind == "Agent")
                .unwrap()
        };
        for (pid, label, mcp) in [
            (2, "Hermes", "Context7"),
            (4, "Claude Code", "MCP server"),
            (6, "Codex", "Playwright"),
        ] {
            let group = agent(pid);
            assert_eq!(group.name, label);
            assert_eq!(group.count, 2);
            assert_eq!(group.members[1].mcp.as_deref(), Some(mcp));
            assert_eq!(group.members[1].parent, Some(pid));
        }
    }

    #[test]
    fn incidental_arguments_and_similar_names_do_not_claim_ownership() {
        for (name, args) in [
            (
                "node.exe",
                vec![
                    "server.js",
                    "@anthropic-ai/claude-code/cli.js",
                    "mcp-server-git",
                ],
            ),
            ("python.exe", vec!["-c", "print('hermes_cli.main')"]),
            ("python.exe", vec!["-m", "other_hermes_cli.main"]),
            (
                "node.exe",
                vec![r"C:\private\not@openai\codex\bin\codex.js"],
            ),
            ("node.exe", vec![r"C:\private\mcp-server\other.js"]),
            ("python.exe", vec!["some_mcp_test.py"]),
            (
                "node.exe",
                vec!["--eval=/node_modules/@openai/codex/bin/codex.js"],
            ),
            (
                "node.exe",
                vec!["--eval=/node_modules/@upstash/context7-mcp/dist/index.js"],
            ),
            ("node.exe", vec!["mcp-server-example/fixtures/test.js"]),
        ] {
            let r = command(1, 0, name, &args);
            assert!(r.hints.agent.is_none() && r.hints.mcp.is_none(), "{args:?}");
        }
    }

    #[test]
    fn project_is_only_local_basename_not_credentials_or_prompt() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        for (name, args, expected) in [
            (
                "python.exe",
                vec!["-m", "hermes_cli.main", "--cwd", r"C:\Private\demo"],
                "demo",
            ),
            (
                "codex.exe",
                vec!["-C", r"D:\Private\My App\", "--token", "supersecret"],
                "My App",
            ),
            (
                "node.exe",
                vec![r"C:\Private\web-ui\node_modules\vite\bin\vite.js"],
                "web-ui",
            ),
            (
                "node.exe",
                vec!["@anthropic-ai/claude-code/cli.js", "--cwd=C:/Private/demo"],
                "demo",
            ),
            (
                "cargo.exe",
                vec!["build", "--manifest-path", r"C:\Private\demo\Cargo.toml"],
                "demo",
            ),
        ] {
            let g = groups(vec![command(1, 0, name, &args)], 15);
            assert_eq!(g[0].project.as_deref(), Some(expected));
            let InvokeResponseBody::Json(json) = g.body().unwrap() else {
                panic!()
            };
            assert!(
                !json.contains("Private") && !json.contains("supersecret") && !json.contains("--")
            );
        }
        for args in [
            vec!["--cwd", "https://user:pw@host/repo"],
            vec!["--cwd", r"\\host\repo"],
            vec!["--project=supersecret"],
            vec!["--cwd", r"D:\Private\.env"],
            vec![r"--cwd=D:\Private\ghp_SecretValue"],
            vec![r"--cwd=D:\Private\secret.pem"],
            vec![r"--cwd=D:\Private\token=abc"],
            vec![r"--cwd=C:\Users\private-name"],
            vec!["--cwd", r"C:\Private\repo?token=123"],
            vec!["--", "--cwd", r"C:\private"],
            vec!["--token", r"C:\secret\repo"],
            vec![r"C:\Private\script.js"],
            vec!["--prompt", "--cwd", r"C:\private"],
            vec!["--cwd", r"D:\a", "--cwd", r"D:\b"],
        ] {
            assert!(
                command(1, 0, "codex.exe", &args).hints.project.is_none(),
                "{args:?}"
            );
        }
    }

    #[test]
    fn missing_command_metadata_leaves_optional_hints_empty() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        let g = groups(vec![row(1, 0, "node.exe")], 15);
        let InvokeResponseBody::Json(json) = g.body().unwrap() else {
            panic!()
        };
        assert!(json.contains("\"ports\":[]"));
        assert!(json.contains("\"mcp\":null"));
        assert!(json.contains("\"project\":null"));
    }

    #[test]
    fn listeners_attach_to_members_not_session_or_unrelated_processes() {
        let mut g = groups(vec![row(1, 0, "claude.exe"), row(2, 1, "node.exe")], 15);
        assert!(!attach_ports(&mut g, None));
        assert!(attach_ports(&mut g, Some(HashMap::new())));
        assert!(attach_ports(
            &mut g,
            Some(HashMap::from([(2, vec![1234, 8000]), (3, vec![9000])]))
        ));
        assert!(g[0].members[0].ports.is_empty());
        assert_eq!(g[0].members[1].ports, [1234, 8000]);
    }

    #[test]
    fn only_missing_or_reused_parent_is_detached() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        let mut newer = row(7, 0, "explorer.exe");
        newer.start = 12;
        let mut unknown = row(8, 0, "explorer.exe");
        unknown.start = 0;
        let g = groups(
            vec![
                row(1, 99, "node.exe"),
                row(2, 7, "node.exe"),
                row(3, 0, "node.exe"),
                row(4, 8, "node.exe"),
                row(5, 5, "node.exe"),
                newer,
                unknown,
            ],
            15,
        );
        for group in g {
            let detached = matches!(group.pid, 1 | 2);
            let InvokeResponseBody::Json(json) = group.body().unwrap() else {
                panic!()
            };
            assert!(json.contains(&format!("\"detached\":{detached}")));
            assert!(json.contains("\"parent\":null"));
        }
    }

    #[test]
    fn only_exact_live_browser_root_can_be_selected() {
        for name in ["chrome.exe", "brave.exe"] {
            let g = groups(vec![row(1, 0, name), row(2, 1, name)], 15);
            assert_eq!(select(&g, "1:10"), Ok((1, name.into(), 10)));
            for stale in ["1:9", "2:10", "1", "01:10"] {
                assert!(select(&g, stale).is_err());
            }
        }
    }

    #[test]
    fn nested_workloads_veto_browser_even_when_split_into_groups() {
        for name in ["codex.exe", "obs64.exe", "python.exe", "unknown.exe"] {
            let g = groups(
                vec![
                    row(1, 0, "chrome.exe"),
                    row(2, 1, "chrome.exe"),
                    row(3, 2, name),
                ],
                15,
            );
            assert!(g.iter().all(|x| !x.closable));
        }
    }

    #[test]
    fn orphan_renderer_unknown_identity_and_cycles_fail_closed() {
        let mut renderer = row(1, 0, "brave.exe");
        renderer.gui = false;
        let mut unknown = row(2, 0, "chrome.exe");
        unknown.start = 0;
        let g = groups(
            vec![
                renderer,
                unknown,
                row(3, 4, "chrome.exe"),
                row(4, 3, "chrome.exe"),
                row(5, 0, "obs64.exe"),
                row(6, 0, "msedge.exe"),
            ],
            15,
        );
        assert!(g.iter().any(|x| x.kind == "Streaming"));
        assert!(g.iter().all(|x| !x.closable));
    }
}
