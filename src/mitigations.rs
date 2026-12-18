use crate::classifier::BlackholeTags;
use crate::livemap_proto::{
    GeoData, MitigationBreakdown, MitigationCountry, MitigationMarker, MitigationPrefix,
};
use buffa::MessageField;
use ipnet::IpNet;
use std::cmp::Reverse;
use std::collections::HashMap;

const WINDOW_SECS: i64 = 5 * 60;
const PREFIX_PREVIEW_SIZE: usize = 2;

#[derive(Clone, Copy)]
pub(crate) struct MitigationSignal {
    pub tags: BlackholeTags,
    pub location: Option<(f32, f32)>,
    pub country: Option<[u8; 2]>,
}

#[derive(Default)]
struct LastSeen {
    country: Option<[u8; 2]>,
    standard: Option<i64>,
    other: Option<i64>,
}

#[derive(Default)]
struct Network {
    name: String,
    prefixes: HashMap<IpNet, i64>,
    location: Option<(i64, f32, f32)>,
}

#[derive(Clone, Default)]
pub(crate) struct MitigationSnapshot {
    pub markers: Vec<MitigationMarker>,
    pub countries: Vec<MitigationCountry>,
    pub prefix_count: u32,
    pub breakdown: MitigationBreakdown,
}

/// Owned by the ingestion task. Only the published snapshot is shared.
#[derive(Default)]
pub(crate) struct MitigationWindow {
    networks: HashMap<u32, Network>,
    // Each tag expires independently, even across peers and origin ASNs.
    tags: HashMap<IpNet, LastSeen>,
}

impl MitigationWindow {
    pub fn record(
        &mut self,
        asn: u32,
        name: &str,
        prefix: IpNet,
        signal: MitigationSignal,
        ts: i64,
        now: i64,
    ) {
        if asn == 0 || ts <= now - WINDOW_SECS || ts > now {
            return;
        }
        let prefix = prefix.trunc();
        let seen = self.tags.entry(prefix).or_default();
        if Some(ts) >= seen.standard.max(seen.other) {
            seen.country = signal.country;
        }
        if matches!(signal.tags, BlackholeTags::Standard | BlackholeTags::Both) {
            seen.standard = seen.standard.max(Some(ts));
        }
        if matches!(signal.tags, BlackholeTags::Other | BlackholeTags::Both) {
            seen.other = seen.other.max(Some(ts));
        }
        let network = self.networks.entry(asn).or_default();
        if network.name.is_empty() && !name.is_empty() {
            name.clone_into(&mut network.name);
        }
        let last = network.prefixes.entry(prefix).or_insert(ts);
        *last = (*last).max(ts);
        // Missing prefix coordinates still count toward the ASN, but a peer's
        // location must never place a shield or extend a previous location.
        if let Some((lat, lon)) = signal.location
            && (-90.0..=90.0).contains(&lat)
            && (-180.0..=180.0).contains(&lon)
            && (lat != 0.0 || lon != 0.0)
            && network.location.is_none_or(|(prev, ..)| ts > prev)
        {
            network.location = Some((ts, lat, lon));
        }
    }

    pub fn snapshot(&mut self, now: i64) -> MitigationSnapshot {
        let cutoff = now - WINDOW_SECS;
        // Count each (origin ASN, prefix) once, including origins where this
        // prefix won't make the preview. Repeated peer reports share one entry.
        let mut origins = HashMap::with_capacity(self.tags.len());
        let mut countries = HashMap::new();
        self.networks.retain(|&asn, network| {
            network.prefixes.retain(|&net, ts| {
                if *ts <= cutoff {
                    return false;
                }
                let expires_at = *ts + WINDOW_SECS;
                let (count, expiry) = origins.entry(net).or_insert((0, expires_at));
                *count += 1;
                *expiry = (*expiry).min(expires_at);

                // Use the prefix's own country. A single ASN may appear in several
                // countries, and a multi-origin prefix still counts only once.
                let code = self.tags[&net].country;
                let country = countries.entry(code).or_insert_with(|| MitigationCountry {
                    country_code: code
                        .map(|c| String::from_utf8_lossy(&c).into_owned())
                        .unwrap_or_default(),
                    expires_at,
                    ..Default::default()
                });
                country.asns.push(asn);
                // Keep the card mounted between polls while any prefix is active.
                country.expires_at = country.expires_at.max(expires_at);
                if *count == 1 {
                    if net.prefix_len() == net.max_prefix_len() {
                        country.single_ips += 1;
                    } else {
                        country.address_blocks += 1;
                    }
                }
                true
            });
            !network.prefixes.is_empty()
        });

        let mut markers = Vec::with_capacity(self.networks.len());
        let mut recent = Vec::with_capacity(PREFIX_PREVIEW_SIZE);
        for (&asn, network) in &self.networks {
            recent.clear();
            let mut ipv4_count = 0;
            let mut v4_len = None;
            let mut v6_len = None;
            for (&net, &ts) in &network.prefixes {
                // Keep the preview bounded and break timestamp ties by CIDR.
                let key = (Reverse(ts), net);
                let index = recent.partition_point(|entry| *entry < key);
                if index < PREFIX_PREVIEW_SIZE {
                    recent.truncate(PREFIX_PREVIEW_SIZE - 1);
                    recent.insert(index, key);
                }
                let shortest: &mut Option<u8> = match net {
                    IpNet::V4(_) => {
                        ipv4_count += 1;
                        &mut v4_len
                    }
                    IpNet::V6(_) => &mut v6_len,
                };
                let len = net.prefix_len();
                *shortest = Some(shortest.unwrap_or(len).min(len));
            }
            let (Reverse(last_seen), _) = recent[0];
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
                recent_prefixes: recent
                    .iter()
                    .map(|(_, net)| {
                        let (origin_count, expires_at) = origins[net];
                        MitigationPrefix {
                            cidr: net.to_string(),
                            origin_count,
                            expires_at,
                            ..Default::default()
                        }
                    })
                    .collect(),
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
        }
        markers.sort_unstable_by_key(|m| (Reverse(m.prefix_count), Reverse(m.expires_at), m.asn));
        let mut breakdown = MitigationBreakdown::default();
        self.tags.retain(|net, seen| {
            match (seen.standard > Some(cutoff), seen.other > Some(cutoff)) {
                (true, true) => breakdown.both += 1,
                (true, false) => breakdown.standard_only += 1,
                (false, true) => breakdown.other_only += 1,
                (false, false) => return false,
            }
            match net {
                IpNet::V4(v4) if v4.prefix_len() == 32 => breakdown.ipv4_hosts += 1,
                IpNet::V4(_) => breakdown.ipv4_blocks += 1,
                IpNet::V6(v6) if v6.prefix_len() == 128 => breakdown.ipv6_hosts += 1,
                IpNet::V6(_) => breakdown.ipv6_blocks += 1,
            }
            true
        });
        let mut countries: Vec<_> = countries.into_values().collect();
        // Each occurrence represents a distinct prefix for this ASN in this
        // country. Rank by local prefix count, using ASN to break ties.
        let mut ranked = Vec::new();
        for country in &mut countries {
            country.asns.sort_unstable();
            ranked.clear();
            for group in country.asns.chunk_by(|a, b| a == b) {
                ranked.push((Reverse(group.len()), group[0]));
            }
            ranked.sort_unstable();
            country.asns.clear();
            country.asns.extend(ranked.iter().map(|&(_, asn)| asn));
        }
        countries.sort_unstable_by(|a, b| {
            (b.single_ips + b.address_blocks)
                .cmp(&(a.single_ips + a.address_blocks))
                .then_with(|| a.country_code.cmp(&b.country_code))
        });
        MitigationSnapshot {
            markers,
            countries,
            prefix_count: self.tags.len() as u32,
            breakdown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn standard(location: Option<(f32, f32)>) -> MitigationSignal {
        MitigationSignal {
            tags: BlackholeTags::Standard,
            location,
            country: None,
        }
    }

    #[test]
    fn country_networks_rank_by_local_prefix_count() {
        let mut window = MitigationWindow::default();
        for (asn, last, code) in [
            (1, 1, *b"DK"),
            (2, 1, *b"DK"),
            (2, 2, *b"DK"),
            (3, 3, *b"DK"),
            (1, 4, *b"DE"),
            (1, 5, *b"DE"),
        ] {
            window.record(
                asn,
                "",
                format!("192.0.2.{last}/32").parse().unwrap(),
                MitigationSignal {
                    country: Some(code),
                    ..standard(None)
                },
                100,
                100,
            );
        }
        let snapshot = window.snapshot(100);
        assert_eq!(snapshot.countries[0].asns, [2, 1, 3]);
    }

    #[test]
    fn countries_partition_prefixes_and_deduplicate_origins() {
        let mut window = MitigationWindow::default();
        for (asn, cidr, country, ts) in [
            (1, "192.0.2.1/32", Some(*b"DK"), 100),
            (2, "192.0.2.1/32", Some(*b"DK"), 110),
            (1, "2001:db8::/48", Some(*b"DK"), 110),
            (1, "2001:db8::2/128", Some(*b"DE"), 110),
            (1, "203.0.113.0/24", None, 110),
        ] {
            window.record(
                asn,
                "",
                cidr.parse().unwrap(),
                MitigationSignal {
                    country,
                    ..standard(None)
                },
                ts,
                110,
            );
        }
        let snapshot = window.snapshot(110);
        assert_eq!(snapshot.prefix_count, 4);
        let countries = snapshot.countries;
        assert_eq!(countries.len(), 3);
        assert_eq!(countries[0].country_code, "DK");
        assert_eq!(countries[0].asns, [1, 2]);
        assert_eq!(
            (countries[0].single_ips, countries[0].address_blocks),
            (1, 1)
        );
        assert_eq!(countries[0].expires_at, 410);
        assert_eq!(countries[1].country_code, "");
        assert_eq!(countries[1].address_blocks, 1);
        assert_eq!(countries[2].country_code, "DE");
        assert_eq!(countries[2].single_ips, 1);
        let next = window.snapshot(400);
        assert_eq!(next.countries[0].expires_at, 410);
        assert!(window.snapshot(410).countries.is_empty());
    }

    #[test]
    fn breakdown_deduplicates_origins_and_expires_tags_independently() {
        let mut window = MitigationWindow::default();
        let host = "192.0.2.1/32".parse().unwrap();
        let other = MitigationSignal {
            tags: BlackholeTags::Other,
            location: None,
            country: None,
        };
        window.record(1, "", host, standard(None), 100, 100);
        window.record(2, "", host, other, 120, 120);
        window.record(2, "", host, other, 105, 120);
        window.record(
            2,
            "",
            "2001:db8::/48".parse().unwrap(),
            standard(None),
            120,
            120,
        );
        window.record(3, "", "2001:db8::1/128".parse().unwrap(), other, 120, 120);
        window.record(
            4,
            "",
            "192.0.2.0/24".parse().unwrap(),
            standard(None),
            120,
            120,
        );
        let snap = window.snapshot(399);
        assert_eq!(snap.prefix_count, 4);
        let b = snap.breakdown;
        assert_eq!((b.standard_only, b.other_only, b.both), (2, 1, 1));
        assert_eq!(
            (b.ipv4_hosts, b.ipv4_blocks, b.ipv6_hosts, b.ipv6_blocks),
            (1, 1, 1, 1)
        );
        let b = window.snapshot(400).breakdown;
        assert_eq!((b.standard_only, b.other_only, b.both), (2, 2, 0));
        window.record(
            1,
            "",
            host,
            MitigationSignal {
                tags: BlackholeTags::Both,
                location: None,
                country: None,
            },
            410,
            410,
        );
        let snap = window.snapshot(420);
        assert_eq!(snap.prefix_count, 1);
        assert_eq!(snap.breakdown.both, 1);
        assert_eq!(window.snapshot(710).prefix_count, 0);
    }

    #[test]
    fn counts_distinct_recent_prefixes_and_ignores_late_duplicates() {
        let mut window = MitigationWindow::default();
        let a = "192.0.2.1/32".parse().unwrap();
        let b = "2001:db8::1/128".parse().unwrap();
        let geo = Some((30.0, 40.0));
        window.record(1, "Example", a, standard(geo), 100, 100);
        window.record(1, "", a, standard(geo), 110, 110);
        window.record(1, "", a, standard(Some((1.0, 2.0))), 105, 110);
        window.record(1, "", b, standard(geo), 101, 110);
        window.record(2, "", a, standard(geo), 111, 111);
        let snapshot = window.snapshot(111);
        // Both ASNs announce the same IPv4 prefix; count it once across the panel.
        assert_eq!(snapshot.prefix_count, 2);
        let markers = snapshot.markers;
        assert_eq!(markers.len(), 2);
        assert_eq!(markers[0].asn, 1);
        assert_eq!(markers[0].as_name, "Example");
        assert_eq!(markers[0].prefix_count, 2);
        assert_eq!(markers[0].geo.as_option().unwrap().lat, 30.0);
        assert_eq!(markers[0].expires_at, 410);
        assert_eq!(markers[0].geo_expires_at, 410);
        assert_eq!(window.snapshot(400).prefix_count, 2);
        assert_eq!(window.snapshot(401).prefix_count, 1);
        assert_eq!(window.snapshot(401).markers[1].prefix_count, 1);
        assert_eq!(window.snapshot(410).markers.len(), 1);
        assert!(window.snapshot(411).markers.is_empty());
        assert_eq!(window.snapshot(411).prefix_count, 0);
    }

    #[test]
    fn preview_counts_all_origins_and_expires_shared_prefixes_independently() {
        let mut window = MitigationWindow::default();
        let shared = "192.0.2.0/24".parse().unwrap();
        let v6 = "2001:db8::1/128".parse().unwrap();
        let host = "192.0.2.1/32".parse().unwrap();
        window.record(1, "", shared, standard(None), 100, 120);
        window.record(1, "", v6, standard(None), 120, 120);
        window.record(1, "", host, standard(None), 120, 120);
        window.record(2, "", shared, standard(None), 105, 120);
        window.record(
            2,
            "",
            "192.0.2.99/24".parse().unwrap(),
            standard(None),
            110,
            120,
        );
        let snapshot = window.snapshot(120);
        let first = &snapshot.markers[0];
        assert_eq!(first.prefix_count, 3);
        assert_eq!(first.recent_prefixes.len(), 2);
        assert_eq!(first.recent_prefixes[0].cidr, "192.0.2.1/32");
        assert_eq!(first.recent_prefixes[1].cidr, "2001:db8::1/128");
        // The shared block is absent from AS1's preview, but still counts for AS2.
        let second = &snapshot.markers[1].recent_prefixes;
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].cidr, "192.0.2.0/24");
        assert_eq!(second[0].origin_count, 2);
        assert_eq!(second[0].expires_at, 400);
        let remaining = &window.snapshot(400).markers[1].recent_prefixes[0];
        assert_eq!(remaining.origin_count, 1);
        assert_eq!(remaining.expires_at, 410);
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
            window.record(1, "", prefix.parse().unwrap(), standard(None), ts, 120);
        }
        let m = &window.snapshot(120).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.ipv6_prefix_count), (2, 2));
        assert_eq!(
            (m.largest_ipv4_prefix_length, m.largest_ipv6_prefix_length),
            (24, 48)
        );
        let m = &window.snapshot(400).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.ipv6_prefix_count), (1, 1));
        assert_eq!(
            (m.largest_ipv4_prefix_length, m.largest_ipv6_prefix_length),
            (32, 128)
        );
        let m = &window.snapshot(410).markers[0];
        assert_eq!((m.ipv4_prefix_count, m.largest_ipv4_prefix_length), (0, 0));
    }

    #[test]
    fn keeps_every_network_prioritizing_distinct_prefixes_over_recency() {
        let mut window = MitigationWindow::default();
        let geo = Some((20.0, 1.0));
        for asn in 1..=30 {
            let ts = 100 + i64::from(asn);
            window.record(
                asn,
                "",
                "192.0.2.1/32".parse().unwrap(),
                standard(geo),
                ts,
                ts,
            );
        }
        window.record(
            1,
            "",
            "192.0.2.2/32".parse().unwrap(),
            standard(geo),
            102,
            130,
        );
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
        window.record(0, "", net, standard(geo), 100, 100);
        window.record(1, "", net, standard(geo), 100 - WINDOW_SECS, 100);
        window.record(2, "", net, standard(geo), 101, 100);
        window.record(3, "", net, standard(Some((0.0, 0.0))), 100, 100);
        window.record(4, "", net, standard(Some((f32::NAN, 1.0))), 100, 100);
        let markers = window.snapshot(100).markers;
        assert_eq!(markers.len(), 2);
        assert!(markers.iter().all(|m| m.geo.as_option().is_none()));
        window.record(5, "", net, standard(geo), 100, 100);
        window.record(
            5,
            "",
            "192.0.3.0/24".parse().unwrap(),
            standard(None),
            150,
            150,
        );
        assert_eq!(window.snapshot(150).markers[0].prefix_count, 2);
        let markers = window.snapshot(400).markers;
        assert_eq!(markers.len(), 1);
        assert_eq!(markers[0].asn, 5);
        assert_eq!(markers[0].prefix_count, 1);
        assert!(markers[0].geo.as_option().is_none());
        assert!(window.snapshot(450).markers.is_empty());
    }
}
