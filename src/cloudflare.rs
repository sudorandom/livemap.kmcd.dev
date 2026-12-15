use crate::classifier::Classifier;
use crate::livemap_proto::CloudflareOutage;
use chrono::Utc;
use log::{info, warn};
use parking_lot::RwLock;
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

#[derive(Default)]
pub struct CloudflareCache {
    pub outages: Vec<CloudflareOutage>,
    pub configured: bool,
    pub updated_at: i64,
    pub last_error_at: i64,
}

#[derive(Deserialize)]
struct AnnotationsEnvelope {
    success: bool,
    result: Option<AnnotationsResult>,
}

#[derive(Deserialize)]
struct AnnotationsResult {
    #[serde(default)]
    annotations: Vec<RawAnnotation>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum OneOrMany<T> {
    One(T),
    Many(Vec<T>),
}

impl<T> OneOrMany<T> {
    fn into_vec(self) -> Vec<T> {
        match self {
            OneOrMany::One(v) => vec![v],
            OneOrMany::Many(v) => v,
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FlexibleAsn {
    Num(u32),
    Str(String),
}

impl FlexibleAsn {
    fn as_u32(&self) -> Option<u32> {
        match self {
            FlexibleAsn::Num(n) if *n > 0 => Some(*n),
            FlexibleAsn::Str(s) => s
                .trim()
                .trim_start_matches("AS")
                .trim_start_matches("as")
                .parse::<u32>()
                .ok()
                .filter(|&n| n > 0),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAnnotation {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    start_date: String,
    #[serde(default)]
    end_date: Option<String>,
    #[serde(default)]
    locations: Vec<String>,
    #[serde(default)]
    locations_details: Vec<RawLocationDetails>,
    #[serde(default)]
    asns: Vec<FlexibleAsn>,
    #[serde(default)]
    asns_details: Vec<RawAsnDetails>,
    #[serde(default)]
    linked_url: Option<String>,
    #[serde(default)]
    outage: Option<RawOutageMeta>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOutageMeta {
    #[serde(default)]
    outage_cause: Option<String>,
    #[serde(default)]
    outage_type: Option<String>,
}

#[derive(Deserialize)]
struct AnomaliesEnvelope {
    success: bool,
    result: Option<AnomaliesResult>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnomaliesResult {
    #[serde(default)]
    traffic_anomalies: Vec<RawTrafficAnomaly>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTrafficAnomaly {
    #[serde(default)]
    uuid: Option<String>,
    #[serde(default)]
    start_date: String,
    #[serde(default)]
    end_date: Option<String>,
    #[serde(rename = "type", default)]
    anomaly_type: Option<String>,
    #[serde(default)]
    location_details: Option<RawLocationDetails>,
    #[serde(default)]
    asn_details: Option<RawAsnDetails>,
}

#[derive(Deserialize)]
struct RawLocationDetails {
    #[serde(default)]
    code: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct RawAsnDetails {
    #[serde(default)]
    asn: Option<FlexibleAsn>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    locations: Option<OneOrMany<RawLocationDetails>>,
}

pub fn spawn_cloudflare_poller(
    token: Option<String>,
    cache: Arc<RwLock<CloudflareCache>>,
    classifier: Arc<Classifier>,
) {
    let Some(token) = token.filter(|t| !t.trim().is_empty()) else {
        info!(
            "Cloudflare Radar polling disabled (set CLOUDFLARE_API_TOKEN or --cloudflare-api-token to enable)"
        );
        return;
    };

    cache.write().configured = true;
    info!("Starting Cloudflare Radar outage poller (5m interval)...");

    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent("livemap.kmcd.dev/1.0")
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                warn!("Failed to build Cloudflare Radar HTTP client: {}", e);
                return;
            }
        };

        let mut interval = tokio::time::interval(Duration::from_secs(300));
        loop {
            interval.tick().await;
            match fetch_all_outages(&client, &token).await {
                Ok(mut outages) => {
                    let c_enrich = classifier.clone();
                    outages = tokio::task::spawn_blocking(move || {
                        for o in &mut outages {
                            enrich_outage(o, &c_enrich);
                        }
                        outages
                    })
                    .await
                    .unwrap_or_default();
                    let ongoing_count = outages.len();
                    info!(
                        "Refreshed Cloudflare Radar active outages: {}",
                        ongoing_count
                    );
                    let mut guard = cache.write();
                    guard.outages = outages;
                    guard.configured = true;
                    guard.updated_at = Utc::now().timestamp();
                }
                Err(e) => {
                    warn!("Failed to fetch Cloudflare Radar outages: {}", e);
                    cache.write().last_error_at = Utc::now().timestamp();
                }
            }
        }
    });
}

fn extract_asns_from_text(text: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 2 < bytes.len() {
        let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if prev_ok
            && (bytes[i] == b'A' || bytes[i] == b'a')
            && (bytes[i + 1] == b'S' || bytes[i + 1] == b's')
        {
            let mut j = i + 2;
            if j < bytes.len() && bytes[j] == b' ' {
                j += 1;
            }
            let start = j;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let next_ok = j == bytes.len() || !bytes[j].is_ascii_alphanumeric();
            if j > start
                && next_ok
                && let Ok(asn) = text[start..j].parse::<u32>()
                && asn > 0
                && !out.contains(&asn)
            {
                out.push(asn);
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

/// Enrich a Cloudflare outage with live routed ASN presence (dominant city, country, lat/lon)
/// and AS name so non-geographical ASN or company outages appear accurately on the map.
pub fn enrich_outage(outage: &mut CloudflareOutage, classifier: &Classifier) {
    if outage.asns.is_empty() {
        let mut parsed = extract_asns_from_text(&outage.scope);
        for asn in extract_asns_from_text(&outage.description) {
            if !parsed.contains(&asn) {
                parsed.push(asn);
            }
        }
        if !parsed.is_empty() {
            outage.asns = parsed;
        } else if outage.locations.is_empty() {
            // Company-only outage with no explicit locations or ASNs: match org/network name against active ASNs
            let query = if !outage.as_name.is_empty() {
                outage.as_name.as_str()
            } else {
                outage.scope.as_str()
            };
            let matched = classifier.find_asns_by_name(query);
            if !matched.is_empty() {
                outage.asns = matched;
            }
        }
    }

    if outage.as_name.is_empty()
        && let Some(&first_asn) = outage.asns.first()
        && let Some(name) = classifier.get_as_name(first_asn)
    {
        outage.as_name = name;
    }

    if !outage.asns.is_empty() && outage.lat == 0.0 && outage.lon == 0.0 {
        let country_hint = outage.locations.first().map(|s| s.as_str());
        let resolved = classifier
            .resolve_asns_top_location(&outage.asns, country_hint)
            .or_else(|| {
                if country_hint.is_some() {
                    classifier.resolve_asns_top_location(&outage.asns, None)
                } else {
                    None
                }
            });

        if let Some(geo) = resolved {
            outage.lat = geo.lat;
            outage.lon = geo.lon;
            if outage.city.is_empty() && !geo.city.is_empty() {
                outage.city = geo.city;
            }
            if outage.country.is_empty() && !geo.country.is_empty() {
                outage.country = geo.country.clone();
            }
            if outage.locations.is_empty() && !geo.country.is_empty() {
                outage.locations.push(geo.country);
            }
        }
    }
}

async fn fetch_all_outages(
    client: &reqwest::Client,
    token: &str,
) -> Result<Vec<CloudflareOutage>, String> {
    let mut results: Vec<CloudflareOutage> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    // 1. Official curated Cloudflare Radar Outage Annotations (7d)
    let ann_url = "https://api.cloudflare.com/client/v4/radar/annotations/outages?dateRange=7d&limit=30&format=json";
    match client.get(ann_url).bearer_auth(token).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(env) = resp.json::<AnnotationsEnvelope>().await
                && env.success
                && let Some(res) = env.result
            {
                for a in res.annotations {
                    let end = a.end_date.unwrap_or_default();
                    let ongoing = end.trim().is_empty();
                    if !ongoing {
                        continue;
                    }
                    let cause = a
                        .outage
                        .as_ref()
                        .and_then(|o| o.outage_cause.clone())
                        .unwrap_or_else(|| "UNKNOWN".to_string());
                    let otype = a
                        .outage
                        .as_ref()
                        .and_then(|o| o.outage_type.clone())
                        .unwrap_or_else(|| "REGIONAL".to_string());
                    let mut locations = a.locations;
                    for loc in a.locations_details {
                        if !loc.code.is_empty() && !locations.contains(&loc.code) {
                            locations.push(loc.code);
                        }
                    }
                    let mut asns: Vec<u32> =
                        a.asns.iter().filter_map(FlexibleAsn::as_u32).collect();
                    let mut as_name = String::new();
                    for det in a.asns_details {
                        if let Some(n) = det.asn.as_ref().and_then(FlexibleAsn::as_u32)
                            && !asns.contains(&n)
                        {
                            asns.push(n);
                        }
                        if as_name.is_empty() && !det.name.is_empty() {
                            as_name = det.name;
                        }
                        if let Some(locs) = det.locations {
                            for loc in locs.into_vec() {
                                if !loc.code.is_empty() && !locations.contains(&loc.code) {
                                    locations.push(loc.code);
                                }
                            }
                        }
                    }
                    let id = a.id.unwrap_or_else(|| {
                        format!(
                            "cf-ann-{}-{}-{}",
                            locations.join(","),
                            asns.iter()
                                .map(|v| v.to_string())
                                .collect::<Vec<_>>()
                                .join(","),
                            a.start_date
                        )
                    });
                    if seen_ids.insert(id.clone()) {
                        results.push(CloudflareOutage {
                            id,
                            source: "ANNOTATION".to_string(),
                            outage_cause: cause,
                            outage_type: otype,
                            scope: a.scope.unwrap_or_default(),
                            description: a.description.unwrap_or_default(),
                            locations,
                            asns,
                            as_name,
                            start_date: a.start_date,
                            end_date: end,
                            ongoing,
                            linked_url: a.linked_url.unwrap_or_default(),
                            ..Default::default()
                        });
                    }
                }
            }
        }
        Ok(resp) => {
            return Err(format!(
                "Cloudflare annotations API returned HTTP {}",
                resp.status()
            ));
        }
        Err(e) => {
            return Err(format!("Cloudflare annotations request error: {}", e));
        }
    }

    // 2. Automated verified Cloudflare Radar Traffic Anomalies (2d)
    let anom_url = "https://api.cloudflare.com/client/v4/radar/traffic_anomalies?dateRange=2d&limit=25&status=VERIFIED&format=json";
    if let Ok(resp) = client.get(anom_url).bearer_auth(token).send().await
        && resp.status().is_success()
        && let Ok(env) = resp.json::<AnomaliesEnvelope>().await
        && env.success
        && let Some(res) = env.result
    {
        for a in res.traffic_anomalies {
            let end = a.end_date.unwrap_or_default();
            let ongoing = end.trim().is_empty();
            if !ongoing {
                continue;
            }
            let mut locations = Vec::new();
            let mut scope = String::new();
            let mut asns = Vec::new();
            let mut as_name = String::new();

            if let Some(loc) = a.location_details {
                if !loc.code.is_empty() {
                    locations.push(loc.code);
                }
                scope = loc.name;
            }
            if let Some(asn_det) = a.asn_details {
                if let Some(asn_num) = asn_det.asn.as_ref().and_then(FlexibleAsn::as_u32) {
                    asns.push(asn_num);
                }
                as_name = asn_det.name;
                if let Some(locs) = asn_det.locations {
                    for loc in locs.into_vec() {
                        if !loc.code.is_empty() && !locations.contains(&loc.code) {
                            locations.push(loc.code);
                            if scope.is_empty() {
                                scope = loc.name;
                            }
                        }
                    }
                }
            }

            let id = a.uuid.unwrap_or_else(|| {
                format!(
                    "cf-anom-{}-{}-{}",
                    locations.join(","),
                    asns.first().copied().unwrap_or(0),
                    a.start_date
                )
            });

            if seen_ids.insert(id.clone()) {
                results.push(CloudflareOutage {
                    id,
                    source: "TRAFFIC_ANOMALY".to_string(),
                    outage_cause: "TRAFFIC_ANOMALY".to_string(),
                    outage_type: a.anomaly_type.unwrap_or_else(|| "LOCATION".to_string()),
                    scope,
                    description: String::new(),
                    locations,
                    asns,
                    as_name,
                    start_date: a.start_date,
                    end_date: end,
                    ongoing,
                    linked_url: String::new(),
                    ..Default::default()
                });
            }
        }
    }

    // Sort: ongoing first, then annotations before automated anomalies, then newest start_date first
    results.sort_by(|a, b| {
        b.ongoing
            .cmp(&a.ongoing)
            .then_with(|| (b.source == "ANNOTATION").cmp(&(a.source == "ANNOTATION")))
            .then_with(|| b.start_date.cmp(&a.start_date))
    });

    results.truncate(30);
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classifier::PrefixState;

    #[test]
    fn test_extract_asns_from_text() {
        assert_eq!(
            extract_asns_from_text("Traffic drop on AS19429 and AS 27947 in Bogota"),
            vec![19429, 27947]
        );
        assert!(extract_asns_from_text("HAS12345 is not an ASN").is_empty());
    }

    #[test]
    fn test_enrich_outage_resolves_top_city_from_asn_presence() {
        let classifier = Classifier::new(1000, None, None);
        // Seed Colombian ISP AS19429 with a /18 in Bogotá (16,384 IPs) and a /24 in Miami (256 IPs)
        {
            let shard = classifier.get_shard("190.24.0.0/18");
            shard.lock().put(
                "190.24.0.0/18".to_string(),
                PrefixState {
                    last_origin_asn: 19429,
                    lat: 4.6097,
                    lon: -74.0817,
                    city: Some(Arc::new("Bogotá".to_string())),
                    country: Some(Arc::new("CO".to_string())),
                    ..Default::default()
                },
            );
        }
        {
            let shard = classifier.get_shard("200.1.2.0/24");
            shard.lock().put(
                "200.1.2.0/24".to_string(),
                PrefixState {
                    last_origin_asn: 19429,
                    lat: 25.7617,
                    lon: -80.1918,
                    city: Some(Arc::new("Miami".to_string())),
                    country: Some(Arc::new("US".to_string())),
                    ..Default::default()
                },
            );
        }

        let mut outage = CloudflareOutage {
            id: "cf-test-bogota".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "ASN".to_string(),
            asns: vec![19429],
            ongoing: true,
            ..Default::default()
        };

        enrich_outage(&mut outage, &classifier);

        assert_eq!(outage.city, "Bogotá");
        assert_eq!(outage.country, "CO");
        assert_eq!(outage.locations, vec!["CO".to_string()]);
        assert!((outage.lat - 4.6097).abs() < 0.01);
        assert!((outage.lon - (-74.0817)).abs() < 0.01);
    }
}
