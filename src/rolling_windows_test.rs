use crate::classifier::ClassificationType;
use crate::rolling_windows::*;
use std::sync::Arc;

#[test]
fn test_rolling_windows_add_and_cleanup() {
    let mut rw = RollingWindows::default();
    let class = ClassificationType::Hijack;

    rw.add_event(
        10.0,
        20.0,
        12345,
        "AS12345".to_string(),
        Some("Test Org".to_string()),
        Some("US".to_string()),
        Some("NYC".to_string()),
        class,
        100,
        "10.0.0.0/24".to_string(),
    );

    // Country-centroid fallback (no city) must NOT enter by_location
    rw.add_event(
        37.751,
        -97.822,
        54321,
        "AS54321".to_string(),
        Some("Other Org".to_string()),
        Some("US".to_string()),
        None,
        class,
        100,
        "10.1.0.0/24".to_string(),
    );

    assert_eq!(rw.by_location.len(), 1);
    assert_eq!(rw.by_asn.len(), 2);
    assert_eq!(rw.by_country.len(), 1);

    // cleanup, current ts is 200, window is 50, so cut off is 150
    // Event ts 100 should be removed
    rw.cleanup(200, 50);

    assert_eq!(rw.by_location.len(), 0);
    assert_eq!(rw.by_asn.len(), 0);
    assert_eq!(rw.by_country.len(), 0);
}

#[test]
fn test_window_entry_creation() {
    let entry = WindowEntry {
        ts: 100,
        prefix: Arc::new("192.168.1.0/24".to_string()),
        ipv4_ips: 256,
        is_ipv6: false,
        city: Some(Arc::new("Tokyo".to_string())),
        country: Some(Arc::new("JP".to_string())),
        asn: 4444,
        as_name: Arc::new("AS4444".to_string()),
        org_name: None,
        lat: 0.0,
        lon: 0.0,
    };

    assert_eq!(entry.asn, 4444);
    assert_eq!(entry.ts, 100);
}

#[test]
fn test_rolling_activity_ring_window_and_expiry() {
    use std::collections::HashMap;

    let mut ring = RollingActivityRing::new();
    let nyc = AggregationKey {
        lat_q: 407,
        lon_q: -740,
        classification: ClassificationType::Discovery,
    };
    let frankfurt = AggregationKey {
        lat_q: 501,
        lon_q: 87,
        classification: ClassificationType::Flap,
    };
    let null_island = AggregationKey {
        lat_q: 0,
        lon_q: 0,
        classification: ClassificationType::Outage,
    };

    // Bucket at t=1000
    ring.record_batch(
        1000,
        &HashMap::from([(nyc.clone(), 12), (frankfurt.clone(), 4), (null_island, 99)]),
    );
    // Bucket at t=1200 (200s later)
    ring.record_batch(1200, &HashMap::from([(nyc.clone(), 8)]));

    // 5-minute window at t=1250 includes both t=1000 and t=1200, excludes null island
    let (win, entries) = ring.snapshot(1250, 300);
    assert_eq!(win, 300);
    let map: HashMap<_, _> = entries.into_iter().collect();
    assert_eq!(map.get(&nyc), Some(&20));
    assert_eq!(map.get(&frankfurt), Some(&4));
    assert_eq!(map.len(), 2);

    // 1-minute window at t=1250 only includes t=1200
    let (win60, entries60) = ring.snapshot(1250, 60);
    assert_eq!(win60, 60);
    let map60: HashMap<_, _> = entries60.into_iter().collect();
    assert_eq!(map60.get(&nyc), Some(&8));
    assert_eq!(map60.get(&frankfurt), None);
}
