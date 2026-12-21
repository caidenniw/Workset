#[derive(Default, serde::Serialize)]
pub struct Obs {
    pub encoder: Option<String>,
    pub rendering: Option<f64>,
    pub encoding: Option<f64>,
    pub dropped: Option<f64>,
    pub age: Option<u64>,
    pub conflict: bool,
}

use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, Prefix},
    time::SystemTime,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, GetDriveTypeW,
};

pub fn sample() -> Obs {
    std::env::var_os("APPDATA")
        .and_then(|root| latest(&Path::new(&root).join("obs-studio/logs")))
        .unwrap_or_default()
}

fn local_attributes(attributes: u32) -> bool {
    attributes
        & (FILE_ATTRIBUTE_REPARSE_POINT
            | FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        == 0
}

fn local_directory(path: &Path) -> Option<Vec<File>> {
    let mut parts = path.components();
    let Component::Prefix(prefix) = parts.next()? else {
        return None;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return None;
    };
    if parts.next()? != Component::RootDir {
        return None;
    }
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    const DRIVE_FIXED: u32 = 3;
    // SAFETY: root is a NUL-terminated drive root, never a UNC or device path.
    if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
        return None;
    }

    // Pin every directory without write/delete sharing during lookup to prevent junction swaps.
    // Data access is required: Windows skips sharing checks for attribute-only handles.
    let mut guards = Vec::new();
    let mut dir = prefix.as_os_str().to_owned();
    for part in parts {
        let Component::Normal(name) = part else {
            return None;
        };
        let bytes = name.as_encoded_bytes();
        if bytes.contains(&b':') || matches!(bytes.last(), Some(b'.' | b' ')) {
            return None;
        }
        dir.push("\\");
        dir.push(name);
        let handle = File::options()
            .access_mode(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&dir)
            .ok()?;
        let info = handle.metadata().ok()?;
        if !info.is_dir() || !local_attributes(info.file_attributes()) {
            return None;
        }
        guards.push(handle);
    }
    (!guards.is_empty()).then_some(guards)
}

fn log_name(name: &str) -> bool {
    let pattern = b"####-##-## ##-##-##.txt";
    name.len() == pattern.len()
        && name.bytes().zip(pattern).all(|(c, &p)| {
            if p == b'#' {
                c.is_ascii_digit()
            } else {
                c == p
            }
        })
}

fn recent(modified: SystemTime) -> Option<u64> {
    let age = modified.elapsed().ok()?.as_secs();
    (age <= 86400).then_some(age)
}

fn latest(dir: &Path) -> Option<Obs> {
    let _guards = local_directory(dir)?;
    let mut newest = None;
    for (i, entry) in fs::read_dir(dir).ok()?.enumerate() {
        if i >= 256 {
            return None;
        }
        let name = entry.ok()?.file_name();
        if name.to_str().is_some_and(log_name) {
            newest = newest.max(Some(name));
        }
    }
    // Timestamped names sort by start time. Listing times go stale for the log OBS holds
    // open, so time and attributes come only from the opened handle.
    let file = File::options()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(dir.join(newest?))
        .ok()?;
    let info = file.metadata().ok()?;
    if !info.is_file() || !local_attributes(info.file_attributes()) {
        return None;
    }
    let age = recent(info.modified().ok()?)?;
    let mut obs = tail(file, info.len())?;
    obs.age = Some(age);
    Some(obs)
}

fn tail(mut file: impl Read + Seek, len: u64) -> Option<Obs> {
    let start = len.saturating_sub(256 * 1024);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(len - start).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    Some(parse(if start == 0 {
        &text
    } else {
        text.split_once('\n')?.1
    }))
}

#[derive(Default)]
struct Metric<T> {
    value: Option<T>,
    conflict: bool,
}

impl<T: PartialEq> Metric<T> {
    fn add(&mut self, value: T) {
        if self.value.as_ref().is_some_and(|old| *old != value) {
            self.conflict = true;
            self.value = None;
        } else if !self.conflict {
            self.value = Some(value);
        }
    }
}

fn percent(text: &str) -> Option<f64> {
    let (frames, number) = text.trim().strip_suffix("%)")?.split_once(" (")?;
    if let Some((count, total)) = frames.split_once('/') {
        let total = total.parse::<u64>().ok()?;
        if total == 0 || count.parse::<u64>().ok()? > total {
            return None;
        }
    } else {
        frames.parse::<u64>().ok()?;
    }
    let value = number.parse().ok()?;
    (0.0..=100.0).contains(&value).then_some(value)
}

fn parse(text: &str) -> Obs {
    let mut encoder = Metric::default();
    let mut rendering = Metric::default();
    let mut encoding = Metric::default();
    let mut dropped = Metric::default();
    for line in text.lines() {
        let line = match line.split_once(": ") {
            Some((time, message))
                if time.len() == 12 && time.starts_with(|c: char| c.is_ascii_digit()) =>
            {
                message
            }
            _ => line,
        };
        if let Some((kind, settings)) = line.split_once(": '")
            && (settings.ends_with("'] settings:") || settings.contains("'] preset: "))
        {
            encoder.add(match kind {
                "[obs-nvenc" | "[jim-nvenc" | "[NVENC encoder" => "NVENC",
                "[qsv encoder" | "[obs-qsv11" | "[obs-qsv" => "QSV",
                "[texture-amf" | "[fallback-amf" | "[obs-amf" => "AMF",
                "[x264 encoder" => "x264",
                _ => continue,
            });
        }
        let message = line
            .strip_prefix("Output '")
            .and_then(|s| s.split_once("': "))
            .map_or(line, |(_, s)| s);
        if let Some(p) = message
            .strip_prefix("Number of lagged frames due to rendering lag/stalls:")
            .and_then(percent)
        {
            rendering.add(p);
        } else if let Some(p) = message
            .strip_prefix(
                "Number of dropped frames due to insufficient bandwidth/connection stalls:",
            )
            .and_then(percent)
        {
            dropped.add(p);
        } else if let Some(p) = message
            .strip_prefix("Video stopped, number of skipped frames due to encoding lag:")
            .and_then(percent)
        {
            encoding.add(p);
        }
    }
    Obs {
        encoder: encoder.value.map(String::from),
        rendering: rendering.value,
        encoding: encoding.value,
        dropped: dropped.value,
        conflict: encoder.conflict || rendering.conflict || encoding.conflict || dropped.conflict,
        age: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    #[test]
    fn exports_only_fixed_encoder_and_explicit_percentages() {
        let obs = parse(
            "12:10:01.003: [obs-nvenc: 'private key'] settings:\r\n\
            12:10:01.004: [rtmp stream: 'simple_stream'] Connecting to rtmp://private/key...\r\n\
            12:11:02.103: Output 'simple_stream': Number of lagged frames due to rendering lag/stalls: 6 (0.5%)\r\n\
            12:11:02.105: Output 'simple_stream': Number of dropped frames due to insufficient bandwidth/connection stalls: 12 (1.0%)\r\n\
            12:11:02.106: Video stopped, number of skipped frames due to encoding lag: 0/1200 (0.0%)\r\n",
        );
        assert_eq!(obs.encoder.as_deref(), Some("NVENC"));
        assert_eq!(
            (obs.rendering, obs.encoding, obs.dropped),
            (Some(0.5), Some(0.0), Some(1.0))
        );
        assert!(!obs.conflict);
    }

    #[test]
    fn mixed_outputs_do_not_pick_arbitrary_values() {
        let obs = parse(
            "[x264 encoder: 'stream'] preset: veryfast\n\
            [texture-amf: 'recording'] settings:\n\
            [x264 encoder: 'stream'] settings:\n\
            Output 'a': Number of lagged frames due to rendering lag/stalls: 3 (3%)\n\
            Output 'b': Number of lagged frames due to rendering lag/stalls: 5 (5%)\n\
            Output 'c': Number of lagged frames due to rendering lag/stalls: 3 (3%)",
        );
        assert!(obs.conflict);
        assert_eq!((obs.encoder, obs.rendering), (None, None));
    }

    #[test]
    fn rejects_unrelated_or_malformed_values() {
        let obs = parse(
            "Available Video Encoders: NVENC, x264\n\
            [plugin: 'private key'] settings:\n\
            Output 'a': Number of lagged frames due to rendering lag/stalls: 5 (NaN%)\n\
            Output 'b': Number of dropped frames due to insufficient bandwidth/connection stalls: 5 (101%)\n\
            Video stopped, number of skipped frames due to encoding lag: 0/0 (0.0%)\n\
            [game-capture: 'private']: lag (9%)",
        );
        assert_eq!(
            (obs.encoder, obs.rendering, obs.encoding, obs.dropped),
            (None, None, None, None)
        );
        assert!(!obs.conflict);
    }

    #[test]
    fn limits_input_to_complete_lines_in_snapshot_tail() {
        let mut bytes = b"[jim-nvenc: 'old'] settings:\n".to_vec();
        bytes.resize(270_000, b'x');
        bytes.extend_from_slice(b"\n[qsv encoder: 'record'] settings:\n");
        let len = bytes.len() as u64;
        bytes.extend_from_slice(b"[x264 encoder: 'new'] settings:\n");
        let obs = tail(std::io::Cursor::new(bytes), len).unwrap();
        assert_eq!(obs.encoder.as_deref(), Some("QSV"));
    }

    #[test]
    fn refuses_nonlocal_and_ambiguous_directories() {
        assert!(local_directory(std::env::current_exe().unwrap().parent().unwrap()).is_some());
        for name in [
            r"\\host\share",
            r"\\?\C:\logs",
            r"C:relative",
            r"C:\..",
            r"C:\.",
            r"C:\...",
        ] {
            assert!(local_directory(Path::new(name)).is_none());
        }
    }

    #[test]
    fn newest_log_only_never_fills_gaps_from_old_logs() {
        let dir = std::env::current_exe()
            .unwrap()
            .with_file_name(format!("obs-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let old = dir.join("2026-12-20 14-00-00.txt");
        let new = dir.join("2026-12-20 14-00-01.txt");
        fs::write(&old, "[x264 encoder: 'old'] settings:\n").unwrap();
        fs::write(&new, "[jim-nvenc: 'stream'] settings:\n").unwrap();
        let current = latest(&dir).unwrap();
        fs::remove_file(old).unwrap();
        fs::remove_file(new).unwrap();
        fs::remove_dir(dir).unwrap();
        assert!(current.age.is_some());
        assert_eq!(current.encoder.as_deref(), Some("NVENC"));
        assert!(!current.conflict);
    }

    #[test]
    fn picks_newest_log_by_name_not_listing_time() {
        // A log OBS still holds open can show an older time in the directory listing.
        let dir = std::env::current_exe()
            .unwrap()
            .with_file_name(format!("obs-order-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let old = dir.join("2026-12-20 14-00-00.txt");
        let new = dir.join("2026-12-20 15-00-00.txt");
        fs::write(&old, "[x264 encoder: 'old'] settings:\n").unwrap();
        fs::write(&new, "[jim-nvenc: 'stream'] settings:\n").unwrap();
        File::options()
            .write(true)
            .open(&new)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(60))
            .unwrap();
        let current = latest(&dir);
        fs::remove_dir_all(dir).unwrap();
        let current = current.unwrap();
        assert_eq!(current.encoder.as_deref(), Some("NVENC"));
        assert!(current.age.is_some_and(|a| a >= 59));
    }

    #[test]
    fn rejects_offline_cloud_and_reparse_attributes() {
        for attr in [0x400, 0x1000, 0x40000, 0x400000] {
            assert!(!local_attributes(attr));
        }
    }

    #[test]
    fn accepts_only_recent_timestamped_log_files() {
        assert!(log_name("2026-12-20 14-00-03.txt"));
        for name in [
            "other.txt",
            "2026-12-20 14-00-03.txt.bak",
            "2026-12-20 14-00-03.dmp",
        ] {
            assert!(!log_name(name));
        }
        let now = SystemTime::now();
        assert!(recent(now).is_some());
        assert_eq!(recent(now - Duration::from_secs(86401)), None);
        assert_eq!(recent(now + Duration::from_secs(60)), None);
    }
}
