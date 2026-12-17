use crate::livemap_proto::{GeoData, MitigationMarker};
use buffa::MessageField;
use ipnet::IpNet;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

const WINDOW_SECS: i64 = 75;

#[derive(Default)]
struct Network {
    name: String,
    prefixes: HashMap<IpNet, i64>,
    location: Option<(i64, f32, f32)>,
}

#[derive(Clone, Default)]
pub(crate) struct MitigationSnapshot {
    pub markers: Vec<MitigationMarker>,
    pub prefix_count: u32,
}

/// Owned by the ingestion task. Only the published snapshot is shared.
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

    pub fn snapshot(&mut self, now: i64) -> MitigationSnapshot {
        let mut prefixes = HashSet::new();
        let cutoff = now - WINDOW_SECS;
        let mut markers = Vec::with_capacity(self.networks.len());
        self.networks.retain(|&asn, network| {
            let mut last_seen = cutoff;
            let mut ipv4_count = 0;
            let mut v4_len = None;
            let mut v6_len = None;
            // Fold the per-family statistics into the existing expiry pass.
            network.prefixes.retain(|net, ts| {
                if *ts <= cutoff {
                    return false;
                }
                prefixes.insert(*net);
                last_seen = last_seen.max(*ts);
                let shortest: &mut Option<u8> = match net {
                    IpNet::V4(_) => {
                        ipv4_count += 1;
                        &mut v4_len
                    }
                    IpNet::V6(_) => &mut v6_len,
                };
                let len = net.prefix_len();
                *shortest = Some(shortest.unwrap_or(len).min(len));
                true
            });
            if network.prefixes.is_empty() {
                return false;
            }
            let count = network.prefixes.len() as u32;
            let mut marker = MitigationMarker {
                asn,
                as_name: network.name.clone(),
                prefix_count: count,
                expires_at: last_seen + WINDOW_SECS,
                ipv4_prefix_count: ipv4_count,
                ipv6_prefix_count: count - ipv4_count,
                largest_ipv4_prefix_length: v4_len.unwrap_or_default().into(),
                largest_ipv6_prefix_length: v6_len.unwrap_or_default().into(),
                ..Default::default()
            };
            if let Some((ts, lat, lon)) = network.location
                && ts > cutoff
            {
                marker.geo = MessageField::some(GeoData {
                    lat: (lat * 10.0).round() / 10.0,
                    lon: (lon * 10.0).round() / 10.0,
                    ..Default::default()
                });
                marker.geo_expires_at = ts + WINDOW_SECS;
            }
            markers.push(marker);
            true
        });
        markers.sort_unstable_by_key(|m| (Reverse(m.prefix_count), Reverse(m.expires_at), m.asn));
        MitigationSnapshot {
            markers,
            prefix_count: prefixes.len() as u32,
        }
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
        let snapshot = window.snapshot(111);
        // Both ASNs announce the same IPv4 prefix; count it once across the panel.
        assert_eq!(snapshot.prefix_count, 2);
        let markers = snapshot.markers;
        assert_eq!(markers.len(), 2);
        assert_eq!(markers[0].asn, 1);
        assert_eq!(markers[0].as_name, "Example");
        assert_eq!(markers[0].prefix_count, 2);
        assert_eq!(markers[0].geo.as_option().unwrap().lat, 30.0);
        assert_eq!(markers[0].expires_at, 185);
        assert_eq!(window.snapshot(176).prefix_count, 1);
        assert_eq!(window.snapshot(176).markers[1].prefix_count, 1);
        assert_eq!(window.snapshot(185).markers.len(), 1);
        assert!(window.snapshot(186).markers.is_empty());
        assert_eq!(window.snapshot(186).prefix_count, 0);
    }

    #[test]
    fn ranks_subnet_sizes_per_family_and_recomputes_after_expiry() {
        let mut window = MitigationWindow::default();
        for (prefix, ts) in [
            ("192.0.2.0/24", 100),
            ("192.0.2.1/32", 110),
            ("2001:db8::/48", 100),
            ("2001:db8::1/128", 115),
        ] {
            window.record(1, "", prefix.parse().unwrap(), None, ts, 120);
        }
        let m = &window.snapshot(120).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.ipv6_prefix_count), (2, 2));
        assert_eq!(
            (m.largest_ipv4_prefix_length, m.largest_ipv6_prefix_length),
            (24, 48)
        );
        let m = &window.snapshot(175).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.ipv6_prefix_count), (1, 1));
        assert_eq!(
            (m.largest_ipv4_prefix_length, m.largest_ipv6_prefix_length),
            (32, 128)
        );
        let m = &window.snapshot(185).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.largest_ipv4_prefix_length), (0, 0));
    }

    #[test]
    fn keeps_every_network_prioritizing_distinct_prefixes_over_recency() {
        let mut window = MitigationWindow::default();
        let geo = Some((20.0, 1.0));
        for asn in 1..=30 {
            let ts = 100 + i64::from(asn);
            window.record(asn, "", "192.0.2.1/32".parse().unwrap(), geo, ts, ts);
        }
        window.record(1, "", "192.0.2.2/32".parse().unwrap(), geo, 102, 130);
        let markers = window.snapshot(130).markers;
        assert_eq!(markers.len(), 30);
        assert_eq!(markers[0].asn, 1);
        assert_eq!(markers[1].asn, 30);
    }

    #[test]
    fn expires_locations_independently_of_networks() {
        let mut window = MitigationWindow::default();
        let net = "192.0.2.0/24".parse().unwrap();
        let geo = Some((20.0, 0.0));
        window.record(0, "", net, geo, 100, 100);
        window.record(1, "", net, geo, 25, 100);
        window.record(2, "", net, geo, 101, 100);
        window.record(3, "", net, Some((0.0, 0.0)), 100, 100);
        window.record(4, "", net, Some((f32::NAN, 1.0)), 100, 100);
        let markers = window.snapshot(100).markers;
        assert_eq!(markers.len(), 2);
        assert!(markers.iter().all(|m| m.geo.as_option().is_none()));
        window.record(5, "", net, geo, 100, 100);
        window.record(5, "", "192.0.3.0/24".parse().unwrap(), None, 150, 150);
        assert_eq!(window.snapshot(150).markers[0].prefix_count, 2);
        let markers = window.snapshot(175).markers;
        assert_eq!(markers.len(), 1);
        assert_eq!(markers[0].asn, 5);
        assert_eq!(markers[0].prefix_count, 1);
        assert!(markers[0].geo.as_option().is_none());
        assert!(window.snapshot(225).markers.is_empty());
    }
}
