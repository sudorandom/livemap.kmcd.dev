//! Live global ping looking glass powered by RIPE Atlas anchor mesh measurements.
//!
//! Periodically reads public RIPE Atlas anchoring ICMP ping results between 10 major
//! hub cities spanning all six inhabited continents, comparing measured round-trip
//! latency against the theoretical optical-fiber physics floor (light in silica glass
//! travels at roughly 2/3 the speed of light in vacuum, ~200,000 km/s, or ~10 ms RTT
//! per 1,000 km).

use crate::livemap_proto::{GetLatencyMeshResponse, LatencyHub, LatencyLink};
use chrono::Utc;
use log::{info, warn};
use parking_lot::RwLock;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

/// Speed of light in vacuum (km per millisecond).
const C_VACUUM_KM_PER_MS: f64 = 299.792458;
/// Effective speed of light in standard silica optical fiber (~2/3 c, ~200 km/ms).
const C_FIBER_KM_PER_MS: f64 = C_VACUUM_KM_PER_MS * (2.0 / 3.0);
/// Earth mean radius in km for Haversine great-circle calculations.
const EARTH_RADIUS_KM: f64 = 6371.0088;

#[derive(Debug, Clone, Copy)]
struct HubSpec {
    id: &'static str,
    city: &'static str,
    country: &'static str,
    region: &'static str,
    lat: f64,
    lon: f64,
}

/// 10 major global peering hubs spanning every inhabited geographical region.
const HUB_SPECS: &[HubSpec] = &[
    HubSpec {
        id: "lax",
        city: "Los Angeles",
        country: "US",
        region: "North America",
        lat: 34.0522,
        lon: -118.2437,
    },
    HubSpec {
        id: "nyc",
        city: "New York",
        country: "US",
        region: "North America",
        lat: 40.7128,
        lon: -74.0060,
    },
    HubSpec {
        id: "gru",
        city: "São Paulo",
        country: "BR",
        region: "South America",
        lat: -23.5505,
        lon: -46.6333,
    },
    HubSpec {
        id: "lon",
        city: "London",
        country: "GB",
        region: "Europe",
        lat: 51.5074,
        lon: -0.1278,
    },
    HubSpec {
        id: "fra",
        city: "Frankfurt",
        country: "DE",
        region: "Europe",
        lat: 50.1109,
        lon: 8.6821,
    },
    HubSpec {
        id: "jnb",
        city: "Johannesburg",
        country: "ZA",
        region: "Africa",
        lat: -26.2041,
        lon: 28.0473,
    },
    HubSpec {
        id: "bom",
        city: "Mumbai",
        country: "IN",
        region: "Asia",
        lat: 19.0760,
        lon: 72.8777,
    },
    HubSpec {
        id: "sin",
        city: "Singapore",
        country: "SG",
        region: "Asia",
        lat: 1.3521,
        lon: 103.8198,
    },
    HubSpec {
        id: "tyo",
        city: "Tokyo",
        country: "JP",
        region: "Asia",
        lat: 35.6762,
        lon: 139.6503,
    },
    HubSpec {
        id: "syd",
        city: "Sydney",
        country: "AU",
        region: "Oceania",
        lat: -33.8688,
        lon: 151.2093,
    },
];

/// Curated fixed global mesh links rendered on the Ping Looking Glass map overlay.
/// Keeps the map crisp and legible across all six inhabited continents without arc clutter.
const CURATED_MESH_PAIRS: &[(&str, &str)] = &[
    ("lax", "nyc"),
    ("nyc", "lon"),
    ("nyc", "gru"),
    ("lon", "fra"),
    ("lon", "jnb"),
    ("fra", "bom"),
    ("fra", "sin"),
    ("gru", "jnb"),
    ("bom", "sin"),
    ("sin", "tyo"),
    ("sin", "syd"),
    ("tyo", "lax"),
    ("syd", "lax"),
];

pub fn is_curated_mesh_pair(a: &str, b: &str) -> bool {
    CURATED_MESH_PAIRS
        .iter()
        .any(|&(x, y)| (x == a && y == b) || (x == b && y == a))
}

/// Great-circle distance in kilometers between two latitude/longitude coordinates.
pub fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let lat1_rad = lat1.to_radians();
    let lat2_rad = lat2.to_radians();
    let a =
        (d_lat / 2.0).sin().powi(2) + lat1_rad.cos() * lat2_rad.cos() * (d_lon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().atan2((1.0 - a).max(0.0).sqrt());
    EARTH_RADIUS_KM * c
}

/// Theoretical minimum round-trip time (ms) in vacuum for a given great-circle distance (km).
pub fn vacuum_floor_ms(distance_km: f64) -> f64 {
    (2.0 * distance_km) / C_VACUUM_KM_PER_MS
}

/// Theoretical minimum round-trip time (ms) in silica optical fiber (~2/3 c) for a given distance.
pub fn fiber_floor_ms(distance_km: f64) -> f64 {
    (2.0 * distance_km) / C_FIBER_KM_PER_MS
}

/// Computes the 25th-percentile value of a non-empty RTT sample slice.
/// Using the lower quartile trims congested probe outliers while preserving representative routing latency.
fn percentile_25(samples: &mut [f64]) -> Option<f64> {
    if samples.is_empty() {
        return None;
    }
    samples.sort_by(|a, b| a.total_cmp(b));
    let idx = ((samples.len() - 1) as f64 * 0.25).round() as usize;
    samples.get(idx).copied()
}

#[derive(Deserialize)]
struct AnchorListResponse {
    #[serde(default)]
    results: Vec<RawAnchor>,
}

#[derive(Deserialize)]
struct RawAnchor {
    id: u32,
    probe: Option<u32>,
    #[serde(default)]
    ip_v4: Option<String>,
    #[serde(default)]
    is_disabled: bool,
    geometry: Option<RawGeometry>,
}

#[derive(Deserialize)]
struct RawGeometry {
    #[serde(default)]
    coordinates: Vec<f64>,
}

#[derive(Deserialize)]
struct AnchorMeasurementListResponse {
    #[serde(default)]
    results: Vec<RawAnchorMeasurement>,
}

#[derive(Deserialize)]
struct RawAnchorMeasurement {
    #[serde(default)]
    is_active: bool,
    #[serde(default)]
    is_mesh: bool,
    #[serde(default)]
    measurement: String,
    #[serde(rename = "type", default)]
    msm_type: String,
}

#[derive(Deserialize)]
struct RawPingResult {
    #[serde(default)]
    af: u8,
    #[serde(default)]
    prb_id: u32,
    #[serde(default)]
    min: Option<f64>,
    #[serde(default)]
    avg: Option<f64>,
    #[serde(default)]
    timestamp: i64,
}

#[derive(Debug, Clone)]
struct ResolvedHub {
    spec_idx: usize,
    probe_id: u32,
    measurement_id: u32,
}

#[derive(Debug, Default)]
struct DiscoveryState {
    hubs: Vec<ResolvedHub>,
    /// Maps every active RIPE Atlas anchor `probe_id` located near one of our 10 hubs to its `HUB_SPECS` index.
    probe_to_hub: HashMap<u32, usize>,
    discovered_at: i64,
}

fn parse_measurement_id(url: &str) -> Option<u32> {
    url.trim_end_matches('/').rsplit('/').next()?.parse().ok()
}

async fn discover_hubs(client: &reqwest::Client) -> DiscoveryState {
    let mut state = DiscoveryState::default();
    let countries: Vec<&str> = {
        let mut set = HashSet::new();
        let mut out = Vec::new();
        for h in HUB_SPECS {
            if set.insert(h.country) {
                out.push(h.country);
            }
        }
        out
    };

    // Candidate anchors per hub index: (distance_km, anchor_id, probe_id)
    let mut hub_candidates: Vec<Vec<(f64, u32, u32)>> = vec![Vec::new(); HUB_SPECS.len()];

    for cc in countries {
        let url = format!(
            "https://atlas.ripe.net/api/v2/anchors/?country={cc}&is_disabled=false&page_size=200"
        );
        let Ok(resp) = client.get(&url).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(list) = resp.json::<AnchorListResponse>().await else {
            continue;
        };
        for anchor in list.results {
            if anchor.is_disabled || anchor.ip_v4.as_deref().unwrap_or("").is_empty() {
                continue;
            }
            let Some(probe_id) = anchor.probe else {
                continue;
            };
            let Some(coords) = anchor
                .geometry
                .as_ref()
                .map(|g| &g.coordinates)
                .filter(|c| c.len() >= 2)
            else {
                continue;
            };
            let lon = coords[0];
            let lat = coords[1];

            // Assign probe to nearest hub in this country within 220 km
            let mut best: Option<(usize, f64)> = None;
            for (idx, hub) in HUB_SPECS.iter().enumerate() {
                if hub.country != cc {
                    continue;
                }
                let d = haversine_km(lat, lon, hub.lat, hub.lon);
                if d <= 220.0 && best.map(|(_, prev)| d < prev).unwrap_or(true) {
                    best = Some((idx, d));
                }
            }
            if let Some((hub_idx, dist)) = best {
                state.probe_to_hub.insert(probe_id, hub_idx);
                hub_candidates[hub_idx].push((dist, anchor.id, probe_id));
            }
        }
    }

    // For each hub, find an anchor with an active IPv4 mesh ping measurement
    for (spec_idx, candidates) in hub_candidates.iter_mut().enumerate() {
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        for &(_dist, anchor_id, probe_id) in candidates.iter().take(4) {
            let url = format!(
                "https://atlas.ripe.net/api/v2/anchor-measurements/?target={anchor_id}&type=ping&page_size=10"
            );
            let Ok(resp) = client.get(&url).send().await else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(ams) = resp.json::<AnchorMeasurementListResponse>().await else {
                continue;
            };
            let mut chosen_msm: Option<u32> = None;
            for am in ams.results {
                if !am.is_active || !am.is_mesh || am.msm_type != "ping" {
                    continue;
                }
                let Some(msm_id) = parse_measurement_id(&am.measurement) else {
                    continue;
                };
                // Quick check on the measurement's latest result to confirm IPv4 (`af == 4`)
                let latest_url = format!(
                    "https://atlas.ripe.net/api/v2/measurements/{msm_id}/latest/?freshness=3600"
                );
                if let Ok(lresp) = client.get(&latest_url).send().await
                    && lresp.status().is_success()
                    && let Ok(rows) = lresp.json::<Vec<RawPingResult>>().await
                    && rows.iter().any(|r| r.af == 4 && r.min.unwrap_or(0.0) > 0.0)
                {
                    chosen_msm = Some(msm_id);
                    break;
                }
            }
            if let Some(measurement_id) = chosen_msm {
                state.hubs.push(ResolvedHub {
                    spec_idx,
                    probe_id,
                    measurement_id,
                });
                break;
            }
        }
    }

    state.discovered_at = Utc::now().timestamp();
    info!(
        "[Latency] Discovered {}/{} RIPE Atlas hub anchors ({} hub probes mapped)",
        state.hubs.len(),
        HUB_SPECS.len(),
        state.probe_to_hub.len()
    );
    state
}

async fn poll_latency_mesh(
    client: &reqwest::Client,
    discovery: &DiscoveryState,
) -> Option<GetLatencyMeshResponse> {
    if discovery.hubs.is_empty() {
        return None;
    }

    // Undirected pair (min_idx, max_idx) -> (rtt_samples_ms, latest_ts)
    let mut pair_samples: HashMap<(usize, usize), (Vec<f64>, i64)> = HashMap::new();

    for hub in &discovery.hubs {
        let url = format!(
            "https://atlas.ripe.net/api/v2/measurements/{}/latest/?freshness=3600",
            hub.measurement_id
        );
        let Ok(resp) = client.get(&url).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(rows) = resp.json::<Vec<RawPingResult>>().await else {
            continue;
        };
        for row in rows {
            if row.af != 4 {
                continue;
            }
            let Some(&src_idx) = discovery.probe_to_hub.get(&row.prb_id) else {
                continue;
            };
            let dst_idx = hub.spec_idx;
            if src_idx == dst_idx {
                continue;
            }
            let rtt = match (row.min, row.avg) {
                (Some(m), _) if m > 0.0 => m,
                (_, Some(a)) if a > 0.0 => a,
                _ => continue,
            };
            let a = HUB_SPECS[src_idx];
            let b = HUB_SPECS[dst_idx];
            let dist_km = haversine_km(a.lat, a.lon, b.lat, b.lon);
            let vac_ms = vacuum_floor_ms(dist_km);
            // Reject physically impossible (< speed of light in vacuum) or broken (>1.2s) samples
            if rtt < vac_ms * 0.92 || rtt > 1_200.0 {
                continue;
            }
            let key = (src_idx.min(dst_idx), src_idx.max(dst_idx));
            let entry = pair_samples.entry(key).or_insert_with(|| (Vec::new(), 0));
            entry.0.push(rtt);
            if row.timestamp > entry.1 {
                entry.1 = row.timestamp;
            }
        }
    }

    let now = Utc::now().timestamp();
    let hubs: Vec<LatencyHub> = HUB_SPECS
        .iter()
        .enumerate()
        .map(|(idx, spec)| {
            let resolved = discovery.hubs.iter().find(|h| h.spec_idx == idx);
            LatencyHub {
                id: spec.id.to_string(),
                city: spec.city.to_string(),
                country: spec.country.to_string(),
                region: spec.region.to_string(),
                lat: spec.lat as f32,
                lon: spec.lon as f32,
                anchor_probe_id: resolved.map(|r| r.probe_id).unwrap_or(0),
                measurement_id: resolved.map(|r| r.measurement_id).unwrap_or(0),
                ..Default::default()
            }
        })
        .collect();

    let mut links: Vec<LatencyLink> = Vec::with_capacity(pair_samples.len());
    for ((i, j), (mut samples, measured_at)) in pair_samples {
        let Some(rtt) = percentile_25(&mut samples) else {
            continue;
        };
        let a = HUB_SPECS[i];
        let b = HUB_SPECS[j];
        let dist_km = haversine_km(a.lat, a.lon, b.lat, b.lon);
        let fib_ms = fiber_floor_ms(dist_km).max(0.1);
        let vac_ms = vacuum_floor_ms(dist_km).max(0.1);
        let ratio = rtt / fib_ms;
        links.push(LatencyLink {
            from_id: a.id.to_string(),
            to_id: b.id.to_string(),
            from_city: a.city.to_string(),
            to_city: b.city.to_string(),
            from_country: a.country.to_string(),
            to_country: b.country.to_string(),
            from_region: a.region.to_string(),
            to_region: b.region.to_string(),
            from_lat: a.lat as f32,
            from_lon: a.lon as f32,
            to_lat: b.lat as f32,
            to_lon: b.lon as f32,
            rtt_ms: rtt as f32,
            distance_km: dist_km as f32,
            fiber_floor_ms: fib_ms as f32,
            vacuum_floor_ms: vac_ms as f32,
            fiber_ratio: ratio as f32,
            sample_count: samples.len() as u32,
            measured_at: if measured_at > 0 { measured_at } else { now },
            in_mesh: is_curated_mesh_pair(a.id, b.id),
            ..Default::default()
        });
    }

    // Sort curated mesh links first (by ascending RTT), then remaining pairs by ascending RTT
    links.sort_by(|a, b| {
        b.in_mesh
            .cmp(&a.in_mesh)
            .then_with(|| a.rtt_ms.total_cmp(&b.rtt_ms))
            .then_with(|| a.from_id.cmp(&b.from_id))
    });

    if links.is_empty() {
        return None;
    }

    let mesh_count = links.iter().filter(|l| l.in_mesh).count();
    info!(
        "[Latency] Refreshed RIPE Atlas latency matrix: {} total city pairs ({} in curated global mesh)",
        links.len(),
        mesh_count
    );

    Some(GetLatencyMeshResponse {
        hubs,
        links,
        updated_at: now,
        source: "RIPE Atlas Anchors".to_string(),
        ..Default::default()
    })
}

pub fn spawn_latency_poller(cache: Arc<RwLock<GetLatencyMeshResponse>>) {
    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent("livemap.kmcd.dev/1.0")
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                warn!("[Latency] Failed to build RIPE Atlas HTTP client: {e}");
                return;
            }
        };

        // Short startup delay so BGP ingest connects immediately before anchor discovery runs
        tokio::time::sleep(Duration::from_secs(4)).await;

        let mut discovery = DiscoveryState::default();
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;
            let now = Utc::now().timestamp();
            if discovery.hubs.len() < 6 || now - discovery.discovered_at > 6 * 3600 {
                let fresh = discover_hubs(&client).await;
                if !fresh.hubs.is_empty() {
                    discovery = fresh;
                }
            }
            if let Some(resp) = poll_latency_mesh(&client, &discovery).await {
                *cache.write() = resp;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haversine_and_fiber_physics_floor_are_accurate() {
        // New York <-> London is ~5,570 km
        let d = haversine_km(40.7128, -74.0060, 51.5074, -0.1278);
        assert!(
            (5550.0..=5600.0).contains(&d),
            "expected ~5570 km, got {d:.1}"
        );
        // At 2/3 c (~200 km/ms), round-trip fiber floor is ~55.7 ms
        let fib = fiber_floor_ms(d);
        assert!(
            (55.0..=56.5).contains(&fib),
            "expected ~55.7 ms fiber floor, got {fib:.2}"
        );
        // Vacuum floor is 2/3 of fiber floor (~37.1 ms)
        let vac = vacuum_floor_ms(d);
        assert!((vac / fib - (2.0 / 3.0)).abs() < 0.001);
    }

    #[test]
    fn percentile_25_and_mesh_pairs_work() {
        let mut vals = vec![140.0, 68.0, 72.0, 70.0, 210.0];
        let p25 = percentile_25(&mut vals).unwrap();
        assert!((p25 - 70.0).abs() < 0.001);

        assert!(is_curated_mesh_pair("nyc", "lon"));
        assert!(is_curated_mesh_pair("lon", "nyc"));
        assert!(!is_curated_mesh_pair("nyc", "syd"));
        assert_eq!(
            parse_measurement_id("https://atlas.ripe.net/api/v2/measurements/7714918/"),
            Some(7_714_918)
        );
    }
}
