use std::{collections::HashMap, mem::offset_of};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID as Row6, MIB_TCP6TABLE_OWNER_PID as Table6,
        MIB_TCPROW_OWNER_PID as Row4, MIB_TCPTABLE_OWNER_PID as Table4,
        TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
};

pub fn listeners() -> Option<HashMap<u32, Vec<u16>>> {
    decode(&table(AF_INET)?, &table(AF_INET6)?)
}

fn table(family: u16) -> Option<Vec<u32>> {
    let mut buf = vec![0u32; 1];
    // Size, fetch, then retry if a new listener made the estimate stale.
    for attempt in 0..3 {
        let mut bytes = u32::try_from(size_of_val(buf.as_slice())).ok()?;
        // SAFETY: Both tables are DWORD-aligned; bytes is the writable buffer size.
        let status = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut bytes,
                0,
                family.into(),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        let bytes = bytes as usize;
        match status {
            NO_ERROR if bytes <= size_of_val(buf.as_slice()) => {
                buf.truncate(bytes / size_of::<u32>());
                return Some(buf);
            }
            ERROR_INSUFFICIENT_BUFFER if attempt < 2 => {
                let words = bytes.div_ceil(size_of::<u32>());
                buf.try_reserve(words.checked_sub(buf.len())?).ok()?;
                buf.resize(words, 0);
            }
            _ => return None,
        }
    }
    None
}

fn decode(v4: &[u32], v6: &[u32]) -> Option<HashMap<u32, Vec<u16>>> {
    let mut owners: HashMap<u32, Vec<u16>> = HashMap::new();
    const WORD: usize = size_of::<u32>();
    for (table, start, stride, pid, port) in [
        (
            v4,
            offset_of!(Table4, table),
            size_of::<Row4>(),
            offset_of!(Row4, dwOwningPid),
            offset_of!(Row4, dwLocalPort),
        ),
        (
            v6,
            offset_of!(Table6, table),
            size_of::<Row6>(),
            offset_of!(Row6, dwOwningPid),
            offset_of!(Row6, dwLocalPort),
        ),
    ] {
        let count = *table.first()? as usize;
        let rows = table.get(start / WORD..)?.chunks_exact(stride / WORD);
        if count > rows.len() {
            return None;
        }
        for row in rows.take(count) {
            owners
                .entry(row[pid / WORD])
                .or_default()
                .push(u16::from_be(row[port / WORD] as u16));
        }
    }
    for ports in owners.values_mut() {
        ports.sort_unstable();
        ports.dedup();
    }
    Some(owners)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};

    #[test]
    fn finds_own_loopback_listeners() {
        let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let v6 = TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).unwrap();
        let snapshot = listeners().expect("TCP tables unavailable");
        let ports = &snapshot[&std::process::id()];
        for listener in [v4, v6] {
            assert!(ports.contains(&listener.local_addr().unwrap().port()));
        }
    }

    #[test]
    fn sorts_and_deduplicates_per_owner_across_families() {
        let v4 = [2, 2, 0, 0x901f, 0, 0, 17, 2, 0, 0x901f, 0, 0, 18];
        let v6 = [
            2, 0, 0, 0, 0, 0, 0x901f, 0, 0, 0, 0, 0, 0, 2, 17, 0, 0, 0, 0, 0, 0x5000, 0, 0, 0, 0,
            0, 0, 2, 17,
        ];
        assert_eq!(
            decode(&v4, &v6),
            Some(HashMap::from([(17, vec![80, 8080]), (18, vec![8080])]))
        );
    }

    #[test]
    fn distinguishes_empty_tables_from_missing_or_truncated_data() {
        assert_eq!(decode(&[0], &[0]), Some(HashMap::new()));
        assert_eq!(decode(&[], &[0]), None);
        assert_eq!(decode(&[0], &[1, 2]), None);
        assert_eq!(decode(&[u32::MAX], &[0]), None);
    }
}
