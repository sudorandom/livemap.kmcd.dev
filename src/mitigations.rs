use crate::livemap_proto::{GeoData, MitigationMarker};
use buffa::MessageField;
use ipnet::IpNet;
use std::cmp::Reverse;
use std::collections::HashMap;

const WINDOW_SECS: i64 = 75;
const MAX_MARKERS: usize = 16;

#[derive(Default)]
struct Network {
    name: String,
    prefixes: HashMap<IpNet, i64>,
    location: Option<(i64, f32, f32)>,
}

/// Owned by the ingestion task. Only the small published snapshot is shared.
#[derive(Default)]
pub(crate) struct MitigationWindow {
    networks: HashMap<u32, Network>,
}

impl MitigationWindow {
    pub fn record(
        &mut self,
        asn: u32,
        name: &str,
        prefix: IpNet,
        location: Option<(f32, f32)>,
        ts: i64,
        now: i64,
    ) {
        if asn == 0 || ts <= now - WINDOW_SECS || ts > now {
            return;
        }
        let network = self.networks.entry(asn).or_default();
        if network.name.is_empty() && !name.is_empty() {
            name.clone_into(&mut network.name);
        }
        let last = network.prefixes.entry(prefix.trunc()).or_insert(ts);
        *last = (*last).max(ts);
        // Missing prefix coordinates still count toward the ASN, but a peer's
        // location must never place a shield or extend a previous location.
        if let Some((lat, lon)) = location
            && (-90.0..=90.0).contains(&lat)
            && (-180.0..=180.0).contains(&lon)
            && (lat != 0.0 || lon != 0.0)
            && network.location.is_none_or(|(prev, ..)| ts > prev)
        {
            network.location = Some((ts, lat, lon));
        }
    }

    pub fn snapshot(&mut self, now: i64) -> Vec<MitigationMarker> {
        let cutoff = now - WINDOW_SECS;
        self.networks.retain(|_, network| {
            network.prefixes.retain(|_, ts| *ts > cutoff);
            !network.prefixes.is_empty()
        });
        let mut located: Vec<_> = self
            .networks
            .iter()
            .filter_map(|(&asn, network)| {
                let (ts, lat, lon) = network.location?;
                (ts > cutoff).then_some((asn, network, ts, lat, lon))
            })
            .collect();
        located.sort_unstable_by_key(|&(asn, n, ts, ..)| {
            (Reverse(n.prefixes.len()), Reverse(ts), asn)
        });
        located
            .into_iter()
            .take(MAX_MARKERS)
            .map(|(asn, n, ts, lat, lon)| MitigationMarker {
                asn,
                as_name: n.name.clone(),
                prefix_count: n.prefixes.len() as u32,
                geo: MessageField::some(GeoData {
                    lat: (lat * 10.0).round() / 10.0,
                    lon: (lon * 10.0).round() / 10.0,
                    ..Default::default()
                }),
                expires_at: ts + WINDOW_SECS,
                ..Default::default()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_distinct_recent_prefixes_and_ignores_late_duplicates() {
        let mut window = MitigationWindow::default();
        let a = "192.0.2.1/32".parse().unwrap();
        let b = "2001:db8::1/128".parse().unwrap();
        let geo = Some((30.0, 40.0));
        window.record(1, "Example", a, geo, 100, 100);
        window.record(1, "", a, geo, 110, 110);
        window.record(1, "", a, Some((1.0, 2.0)), 105, 110);
        window.record(1, "", b, geo, 101, 110);
        window.record(2, "", a, geo, 111, 111);
        let markers = window.snapshot(111);
        assert_eq!(markers.len(), 2);
        assert_eq!(markers[0].asn, 1);
        assert_eq!(markers[0].as_name, "Example");
        assert_eq!(markers[0].prefix_count, 2);
        assert_eq!(markers[0].geo.as_option().unwrap().lat, 30.0);
        assert_eq!(markers[0].expires_at, 185);
        assert_eq!(window.snapshot(176)[1].prefix_count, 1);
        assert_eq!(window.snapshot(185).len(), 1);
        assert!(window.snapshot(186).is_empty());
    }

    #[test]
    fn caps_bursts_prioritizing_distinct_prefixes_over_recency() {
        let mut window = MitigationWindow::default();
        let geo = Some((20.0, 1.0));
        for asn in 1..=30 {
            let ts = 100 + i64::from(asn);
            window.record(asn, "", "192.0.2.1/32".parse().unwrap(), geo, ts, ts);
        }
        window.record(1, "", "192.0.2.2/32".parse().unwrap(), geo, 102, 130);
        let markers = window.snapshot(130);
        assert_eq!(markers.len(), MAX_MARKERS);
        assert_eq!(markers[0].asn, 1);
        assert_eq!(markers[1].asn, 30);
    }

    #[test]
    fn requires_recent_prefix_location_and_known_asn() {
        let mut window = MitigationWindow::default();
        let net = "192.0.2.0/24".parse().unwrap();
        let geo = Some((20.0, 0.0));
        window.record(0, "", net, geo, 100, 100);
        window.record(1, "", net, geo, 25, 100);
        window.record(2, "", net, geo, 101, 100);
        window.record(3, "", net, Some((0.0, 0.0)), 100, 100);
        window.record(4, "", net, Some((f32::NAN, 1.0)), 100, 100);
        assert!(window.snapshot(100).is_empty());
        window.record(5, "", net, geo, 100, 100);
        window.record(5, "", "192.0.3.0/24".parse().unwrap(), None, 150, 150);
        assert_eq!(window.snapshot(150)[0].prefix_count, 2);
        assert!(window.snapshot(175).is_empty());
    }
}
