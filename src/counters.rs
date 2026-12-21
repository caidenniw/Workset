use std::ptr::{null, null_mut};
use windows_sys::{Win32::System::Performance::*, core::w};

#[derive(Default, serde::Serialize)]
pub struct CountersReading {
    pub latency: Option<f64>,
    pub throughput: Option<f64>,
    pub pages: Option<f64>,
    pub cpu_temp: Option<f64>,
}

impl CountersReading {
    fn from_pdh(seconds: Option<f64>, throughput: Option<f64>, pages: Option<f64>) -> Self {
        let valid = |n: &f64| n.is_finite() && *n >= 0.0;
        Self {
            latency: seconds.map(|s| s * 1000.0).filter(valid),
            throughput: throughput.filter(valid),
            pages: pages.filter(valid),
            // ponytail: no package sensor in PDH; require a verified local provider, not ACPI zones.
            cpu_temp: None,
        }
    }
}

pub struct Counters {
    query: PDH_HQUERY,
    latency: PDH_HCOUNTER,
    throughput: PDH_HCOUNTER,
    pages: PDH_HCOUNTER,
    primed: bool,
}

// SAFETY: PDH handles have no thread affinity. Only the owner samples or closes them.
unsafe impl Send for Counters {}

impl Default for Counters {
    fn default() -> Self {
        let mut query = null_mut();
        // SAFETY: null selects local live data; query is writable for the call.
        if unsafe { PdhOpenQueryW(null(), 0, &mut query) } != 0 {
            query = null_mut();
        }
        let add = |path| {
            let mut handle = null_mut();
            // SAFETY: paths are static, terminated UTF-16; the query owns each successful handle.
            if !query.is_null()
                && unsafe { PdhAddEnglishCounterW(query, path, 0, &mut handle) } == 0
            {
                handle
            } else {
                null_mut()
            }
        };
        Self {
            query,
            latency: add(w!(r"\PhysicalDisk(_Total)\Avg. Disk sec/Transfer")),
            throughput: add(w!(r"\PhysicalDisk(_Total)\Disk Bytes/sec")),
            pages: add(w!(r"\Memory\Pages Input/sec")),
            primed: false,
        }
    }
}

impl Counters {
    pub fn sample(&mut self) -> CountersReading {
        // SAFETY: exclusive access to the live query and its counters until drop.
        let collected = !self.query.is_null() && unsafe { PdhCollectQueryData(self.query) } == 0;
        let ready = self.primed && collected;
        self.primed = collected;
        if !ready {
            return CountersReading::default();
        }
        let read = |handle: PDH_HCOUNTER| {
            if handle.is_null() {
                return None;
            }
            // pdh.h flags omitted by windows-sys 0.61. Preserve native units and rates above 100.
            const PDH_FMT_NOSCALE: u32 = 0x1000;
            const PDH_FMT_NOCAP100: u32 = 0x8000;
            let format = PDH_FMT_DOUBLE | PDH_FMT_NOSCALE | PDH_FMT_NOCAP100;
            let mut value = PDH_FMT_COUNTERVALUE::default();
            // SAFETY: initialized output, live counter; read the requested union member only on success.
            unsafe {
                if PdhGetFormattedCounterValue(handle, format, null_mut(), &mut value) == 0
                    && matches!(value.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA)
                {
                    Some(value.Anonymous.doubleValue)
                } else {
                    None
                }
            }
        };
        CountersReading::from_pdh(read(self.latency), read(self.throughput), read(self.pages))
    }
}

impl Drop for Counters {
    fn drop(&mut self) {
        if !self.query.is_null() {
            // SAFETY: close the owned query once, releasing all its counters.
            unsafe { PdhCloseQuery(self.query) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_latency_changes_units() {
        let sample = CountersReading::from_pdh(Some(0.0025), Some(8192.0), Some(0.0));
        assert_eq!(sample.latency, Some(2.5));
        assert_eq!(sample.throughput, Some(8192.0));
        assert_eq!(sample.pages, Some(0.0));
        assert_eq!(sample.cpu_temp, None);
    }

    #[test]
    fn bad_or_missing_metrics_do_not_mask_good_neighbors() {
        let sample = CountersReading::from_pdh(None, Some(-1.0), Some(2.0));
        assert_eq!(sample.latency, None);
        assert_eq!(sample.throughput, None);
        assert_eq!(sample.pages, Some(2.0));
        let sample = CountersReading::from_pdh(Some(f64::MAX), Some(f64::INFINITY), Some(f64::NAN));
        assert_eq!(
            (sample.latency, sample.throughput, sample.pages),
            (None, None, None)
        );
    }

    #[test]
    #[ignore = "requires Windows PhysicalDisk and Memory counters"]
    fn live_pdh() {
        let mut counters = Counters::default();
        let first = counters.sample();
        assert_eq!(
            (first.latency, first.throughput, first.pages),
            (None, None, None)
        );
        std::thread::sleep(std::time::Duration::from_secs(1));
        let sample = counters.sample();
        assert!(sample.pages.is_some());
        assert!(sample.throughput.is_some());
        assert!(sample.latency.is_some());
    }
}
