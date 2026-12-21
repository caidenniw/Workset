use std::sync::{
    LazyLock,
    mpsc::{SyncSender, sync_channel},
};
use std::time::Duration;

#[derive(serde::Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Sensor {
    value: Option<f64>,
}

fn package(values: Vec<Sensor>) -> Option<f64> {
    values
        .into_iter()
        .filter_map(|s| s.value)
        .filter(|v| (1.0..=150.0).contains(v))
        .reduce(f64::max)
}

fn query() -> Option<f64> {
    // Only query an already running local provider. Never substitute ACPI zone temperature.
    let connection = wmi::WMIConnection::with_namespace_path(r"ROOT\LibreHardwareMonitor").ok()?;
    package(
        connection
            .raw_query(
                "SELECT Value FROM Sensor WHERE SensorType = 'Temperature' AND Name = 'CPU Package'",
            )
            .ok()?,
    )
}

/// Blocking. One worker thread: a hung WMI provider cannot stall snapshots or pile up threads.
pub fn sample() -> Option<f64> {
    type Requests = SyncSender<SyncSender<Option<f64>>>;
    static WORKER: LazyLock<Option<Requests>> = LazyLock::new(|| {
        let (tx, rx) = sync_channel::<SyncSender<Option<f64>>>(1);
        std::thread::Builder::new()
            .spawn(move || {
                for reply in rx {
                    let _ = reply.send(query());
                }
            })
            .ok()?;
        Some(tx)
    });
    crate::gpu::request(WORKER.as_ref()?, Duration::from_millis(500)).flatten()
}

#[test]
fn handles_bad_and_multiple_package_sensors() {
    let sensors =
        [None, Some(-10.), Some(64.5), Some(72.), Some(999.)].map(|value| Sensor { value });
    assert_eq!(package(sensors.into()), Some(72.));
    assert_eq!(package(vec![]), None);
}
