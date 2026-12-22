use crate::{commit_percent, counters::Counters, gpu};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{MINIMUM_CPU_UPDATE_INTERVAL, System};

#[derive(Clone, serde::Serialize)]
struct Sample {
    t: u64,
    cpu: f32,
    free: f64,
    commit: Option<f64>,
    gpu: Option<u32>,
    vram: Option<f64>,
    latency: Option<f64>,
    pages: Option<f64>,
}

#[derive(Clone, Default, serde::Serialize)]
pub struct Status {
    active: bool,
    seconds: u32,
    elapsed: u64,
    samples: Vec<Sample>,
}

impl Status {
    fn push(&mut self, sample: Sample) {
        self.elapsed = sample.t;
        self.samples.push(sample);
        self.active = self.elapsed < u64::from(self.seconds) * 1000
            && self.samples.len() <= self.seconds as usize;
    }
}

#[derive(Default)]
struct Session {
    status: Status,
    generation: u64,
    running: bool,
}

#[derive(Default)]
pub struct Recorder(Arc<Mutex<Session>>);

impl Recorder {
    pub fn start(&self, seconds: u32) -> Result<(), String> {
        if !matches!(seconds, 60 | 300 | 900) {
            return Err("Choose 60, 300 or 900 seconds.".into());
        }
        let mut session = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if session.status.active {
            return Err("Recording already active.".into());
        }
        // Reuse a cancelling worker even if the driver is still answering its last request.
        if !session.running {
            let shared = self.0.clone();
            std::thread::Builder::new()
                .spawn(move || record(shared))
                .map_err(|e| e.to_string())?;
            session.running = true;
        }
        session.generation += 1;
        session.status = Status {
            active: true,
            seconds,
            ..Status::default()
        };
        Ok(())
    }

    pub fn progress(&self) -> Status {
        let session = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let status = &session.status;
        if !status.active {
            return status.clone();
        }
        Status {
            active: true,
            elapsed: status.elapsed,
            seconds: status.seconds,
            samples: Vec::new(),
        }
    }

    #[cfg(test)]
    pub fn status(&self) -> Status {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .status
            .clone()
    }

    pub fn stop(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).status = Status::default();
    }
}

fn record(shared: Arc<Mutex<Session>>) {
    loop {
        let generation = {
            let mut session = shared.lock().unwrap_or_else(|e| e.into_inner());
            if !session.status.active {
                session.running = false;
                return;
            }
            session.generation
        };
        let mut system = System::new();
        let mut disk = Counters::default();
        disk.sample();
        system.refresh_cpu_usage();
        std::thread::sleep(MINIMUM_CPU_UPDATE_INTERVAL);
        let mut start = None;
        loop {
            {
                let session = shared.lock().unwrap_or_else(|e| e.into_inner());
                if generation != session.generation || !session.status.active {
                    break;
                }
            }
            let tick = Instant::now();
            system.refresh_cpu_usage();
            system.refresh_memory();
            let total = system.total_memory();
            let cpu = system.global_cpu_usage();
            let counters = disk.sample();
            let gpu = gpu::sample();
            let sample = Sample {
                t: tick.duration_since(*start.get_or_insert(tick)).as_millis() as u64,
                cpu: cpu.clamp(0.0, 100.0),
                free: 100.0 * system.available_memory() as f64 / total as f64,
                commit: commit_percent(),
                gpu: gpu.load,
                vram: gpu.used.zip(gpu.total).and_then(|(used, total)| {
                    (total > 0).then(|| 100.0 * used as f64 / total as f64)
                }),
                latency: counters.latency,
                pages: counters.pages,
            };
            let mut session = shared.lock().unwrap_or_else(|e| e.into_inner());
            if generation != session.generation || !session.status.active {
                break;
            }
            let status = &mut session.status;
            if total == 0 || !cpu.is_finite() {
                status.active = false;
                status.samples.clear();
                break;
            }
            status.push(sample);
            if !status.active {
                break;
            }
            drop(session);
            std::thread::sleep(Duration::from_secs(1).saturating_sub(tick.elapsed()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorder_restricts_duration_and_prevents_overlap() {
        let recorder = Recorder::default();
        assert!(!recorder.status().active);
        for seconds in [0, 59, 61, 901, u32::MAX] {
            assert!(recorder.start(seconds).is_err());
        }
        for seconds in [60, 300, 900] {
            recorder.start(seconds).unwrap();
            assert!(recorder.start(60).is_err());
            let status = recorder.status();
            assert!(status.active);
            assert_eq!(status.seconds, seconds);
            recorder.stop();
            assert!(!recorder.status().active);
        }
    }

    #[test]
    fn recorder_samples_without_ui_and_cancels() {
        let recorder = Recorder::default();
        recorder.start(60).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while recorder.status().samples.len() < 2 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(50));
        }
        let status = recorder.status();
        assert!(recorder.progress().samples.is_empty());
        let first = &status.samples[0];
        assert_eq!(first.t, 0);
        assert!((0.0..=100.0).contains(&first.cpu));
        assert!((0.0..=100.0).contains(&first.free));
        assert!(status.elapsed >= 1000);
        assert_eq!(status.samples.last().unwrap().t, status.elapsed);
        recorder.stop();
        assert!(recorder.status().samples.is_empty());

        let mut run = Status {
            seconds: 60,
            active: true,
            ..Status::default()
        };
        for second in 0..=60 {
            assert!(run.active);
            run.push(Sample {
                t: second * 1000,
                ..first.clone()
            });
        }
        assert!(!run.active);
        assert_eq!(run.elapsed, 60000);
        assert_eq!(run.samples.len(), 61);
    }
}
