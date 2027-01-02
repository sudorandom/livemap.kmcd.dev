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
                        consolidate_outages(outages)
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
                    let mut location_names: Vec<String> = Vec::new();
                    for loc in a.locations_details {
                        if !loc.code.is_empty() && !locations.contains(&loc.code) {
                            locations.push(loc.code);
                        }
                        let trimmed_name = loc.name.trim();
                        if !trimmed_name.is_empty()
                            && !location_names
                                .iter()
                                .any(|existing| existing.eq_ignore_ascii_case(trimmed_name))
                        {
                            location_names.push(trimmed_name.to_string());
                        }
                    }
                    let scope = a
                        .scope
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| location_names.join(", "));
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
                            scope,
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

    Ok(results)
}

fn base_country_code(raw: &str) -> String {
    raw.trim()
        .to_ascii_uppercase()
        .split('-')
        .next()
        .unwrap_or_default()
        .to_string()
}

fn outage_countries(o: &CloudflareOutage) -> HashSet<String> {
    let mut out = HashSet::new();
    for loc in &o.locations {
        let code = base_country_code(loc);
        if !code.is_empty() {
            out.insert(code);
        }
    }
    if out.is_empty() {
        let code = base_country_code(&o.country);
        if !code.is_empty() {
            out.insert(code);
        }
    }
    out
}

fn has_subdivision_location(o: &CloudflareOutage) -> bool {
    o.locations.iter().any(|l| l.contains('-'))
}

fn is_area_scoped_annotation(o: &CloudflareOutage) -> bool {
    if has_subdivision_location(o) {
        return false;
    }
    matches!(
        o.outage_type.trim().to_ascii_uppercase().as_str(),
        "NATIONWIDE" | "COUNTRY" | "REGIONAL" | "LOCATION"
    )
}

fn shares_asn(a: &CloudflareOutage, b: &CloudflareOutage) -> bool {
    !a.asns.is_empty() && a.asns.iter().any(|asn| b.asns.contains(asn))
}

fn shares_exact_subdivision(a: &CloudflareOutage, b: &CloudflareOutage) -> bool {
    a.locations
        .iter()
        .any(|la| la.contains('-') && b.locations.iter().any(|lb| lb.eq_ignore_ascii_case(la)))
}

fn annotation_covers_anomaly(ann: &CloudflareOutage, anom: &CloudflareOutage) -> bool {
    if ann.ongoing != anom.ongoing {
        return false;
    }
    if shares_asn(ann, anom) {
        return true;
    }
    if shares_exact_subdivision(ann, anom) {
        return true;
    }
    if is_area_scoped_annotation(ann) {
        let ann_countries = outage_countries(ann);
        let anom_countries = outage_countries(anom);
        if !ann_countries.is_empty()
            && !anom_countries.is_empty()
            && anom_countries.is_subset(&ann_countries)
        {
            return true;
        }
    }
    false
}

fn merge_anomaly_into_annotation(ann: &mut CloudflareOutage, anom: &CloudflareOutage) {
    for &asn in &anom.asns {
        if !ann.asns.contains(&asn) {
            ann.asns.push(asn);
        }
    }
    if ann.as_name.trim().is_empty() && !anom.as_name.trim().is_empty() {
        ann.as_name = anom.as_name.clone();
    }
    if ann.scope.trim().is_empty()
        && !anom.scope.trim().is_empty()
        && anom.outage_type.eq_ignore_ascii_case("LOCATION")
    {
        ann.scope = anom.scope.clone();
    }
    if ann.locations.is_empty() && !anom.locations.is_empty() {
        ann.locations = anom.locations.clone();
    }
    if ann.country.trim().is_empty() && !anom.country.trim().is_empty() {
        ann.country = anom.country.clone();
    }
}

fn pick_earliest_start_date(a: &str, b: &str) -> String {
    match (a.trim().is_empty(), b.trim().is_empty()) {
        (true, true) => String::new(),
        (true, false) => b.to_string(),
        (false, true) => a.to_string(),
        (false, false) => {
            if b < a {
                b.to_string()
            } else {
                a.to_string()
            }
        }
    }
}

fn anomaly_location_group_key(o: &CloudflareOutage) -> Option<String> {
    let normalized: Vec<String> = o
        .locations
        .iter()
        .map(|l| l.trim().to_ascii_uppercase())
        .filter(|l| !l.is_empty())
        .collect();
    if normalized.len() == 1 {
        return Some(normalized[0].clone());
    }
    if normalized.is_empty() {
        let country = base_country_code(&o.country);
        if !country.is_empty() {
            return Some(country);
        }
        return None;
    }
    let bases: HashSet<String> = normalized.iter().map(|l| base_country_code(l)).collect();
    if bases.len() == 1 && !normalized.iter().any(|l| l.contains('-')) {
        return bases.into_iter().next();
    }
    None
}

/// Consolidates Cloudflare Radar annotations and traffic anomalies into one incident per
/// outage, matching Cloudflare Outage Center UX:
/// 1. Traffic anomalies already covered by an active curated annotation (via overlapping ASNs,
///    exact subdivision, or country-wide scope) fold into that annotation.
/// 2. Repeated ongoing traffic anomalies for the same ASN deduplicate to one record.
/// 3. Multiple remaining traffic anomalies in the same location/country (e.g. a country drop
///    plus per-ISP drops before an annotation is published) roll up into one grouped outage.
pub fn consolidate_outages(outages: Vec<CloudflareOutage>) -> Vec<CloudflareOutage> {
    let mut annotations: Vec<CloudflareOutage> = Vec::new();
    let mut raw_anomalies: Vec<CloudflareOutage> = Vec::new();

    for o in outages {
        if o.source.eq_ignore_ascii_case("ANNOTATION") {
            annotations.push(o);
        } else {
            raw_anomalies.push(o);
        }
    }

    // Phase 1: Fold overlapping traffic anomalies into curated annotations
    let mut remaining_anomalies: Vec<CloudflareOutage> = Vec::new();
    for anom in raw_anomalies {
        if let Some(ann) = annotations
            .iter_mut()
            .find(|ann| annotation_covers_anomaly(ann, &anom))
        {
            merge_anomaly_into_annotation(ann, &anom);
        } else {
            remaining_anomalies.push(anom);
        }
    }

    // Phase 2: Deduplicate repeated ongoing anomalies for the exact same ASN
    let mut deduped_anomalies: Vec<CloudflareOutage> = Vec::new();
    let mut asn_index: std::collections::HashMap<(bool, u32), usize> =
        std::collections::HashMap::new();
    for anom in remaining_anomalies {
        if anom.asns.len() == 1 && !anom.outage_type.eq_ignore_ascii_case("LOCATION") {
            let key = (anom.ongoing, anom.asns[0]);
            if let Some(&idx) = asn_index.get(&key) {
                let existing = &mut deduped_anomalies[idx];
                existing.start_date =
                    pick_earliest_start_date(&existing.start_date, &anom.start_date);
                if existing.as_name.trim().is_empty() && !anom.as_name.trim().is_empty() {
                    existing.as_name = anom.as_name;
                }
                if existing.lat == 0.0
                    && existing.lon == 0.0
                    && (anom.lat != 0.0 || anom.lon != 0.0)
                {
                    existing.lat = anom.lat;
                    existing.lon = anom.lon;
                    if existing.city.trim().is_empty() {
                        existing.city = anom.city;
                    }
                }
                if existing.country.trim().is_empty() && !anom.country.trim().is_empty() {
                    existing.country = anom.country;
                }
                for loc in anom.locations {
                    if !loc.is_empty() && !existing.locations.contains(&loc) {
                        existing.locations.push(loc);
                    }
                }
                continue;
            }
            asn_index.insert(key, deduped_anomalies.len());
        }
        deduped_anomalies.push(anom);
    }

    // Phase 3: Group multiple remaining traffic anomalies in the same country/location
    let mut group_order: Vec<(bool, String)> = Vec::new();
    let mut groups: std::collections::HashMap<(bool, String), Vec<CloudflareOutage>> =
        std::collections::HashMap::new();
    let mut ungrouped: Vec<CloudflareOutage> = Vec::new();

    for anom in deduped_anomalies {
        if let Some(loc_key) = anomaly_location_group_key(&anom) {
            let gk = (anom.ongoing, loc_key);
            if !groups.contains_key(&gk) {
                group_order.push(gk.clone());
            }
            groups.entry(gk).or_default().push(anom);
        } else {
            ungrouped.push(anom);
        }
    }

    let mut consolidated_anomalies: Vec<CloudflareOutage> = Vec::new();
    for gk in group_order {
        let Some(mut items) = groups.remove(&gk) else {
            continue;
        };
        if items.len() == 1 {
            consolidated_anomalies.push(items.remove(0));
            continue;
        }
        let (ongoing, loc_key) = gk;
        let is_subdivision = loc_key.contains('-');
        let has_location_drop = items
            .iter()
            .any(|i| i.outage_type.eq_ignore_ascii_case("LOCATION"));
        let mut scope = items
            .iter()
            .find(|i| i.outage_type.eq_ignore_ascii_case("LOCATION") && !i.scope.trim().is_empty())
            .map(|i| i.scope.clone())
            .or_else(|| {
                items
                    .iter()
                    .find(|i| !i.scope.trim().is_empty())
                    .map(|i| i.scope.clone())
            })
            .unwrap_or_default();
        let mut asns: Vec<u32> = Vec::new();
        let mut as_name = String::new();
        let mut start_date = String::new();

        for item in &items {
            start_date = pick_earliest_start_date(&start_date, &item.start_date);
            for &asn in &item.asns {
                if !asns.contains(&asn) {
                    asns.push(asn);
                }
            }
            if as_name.trim().is_empty() && !item.as_name.trim().is_empty() {
                as_name = item.as_name.clone();
            }
            if scope.trim().is_empty() && !item.scope.trim().is_empty() {
                scope = item.scope.clone();
            }
        }

        let outage_type = if has_location_drop && !is_subdivision {
            "COUNTRY".to_string()
        } else {
            "REGIONAL".to_string()
        };

        consolidated_anomalies.push(CloudflareOutage {
            id: format!("cf-group:{}", loc_key),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type,
            scope,
            description: String::new(),
            locations: vec![loc_key.clone()],
            asns,
            as_name,
            start_date,
            end_date: String::new(),
            ongoing,
            linked_url: String::new(),
            lat: 0.0,
            lon: 0.0,
            city: String::new(),
            country: base_country_code(&loc_key),
            ..Default::default()
        });
    }
    consolidated_anomalies.extend(ungrouped);

    let mut out = annotations;
    out.extend(consolidated_anomalies);
    out.sort_by(|a, b| {
        b.ongoing
            .cmp(&a.ongoing)
            .then_with(|| (b.source == "ANNOTATION").cmp(&(a.source == "ANNOTATION")))
            .then_with(|| b.asns.len().cmp(&a.asns.len()))
            .then_with(|| b.start_date.cmp(&a.start_date))
    });
    out.truncate(30);
    out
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

    #[test]
    fn test_consolidate_outages_groups_iran_annotation_and_anomalies() {
        let iran_annotation = CloudflareOutage {
            id: "1763".to_string(),
            source: "ANNOTATION".to_string(),
            outage_cause: "GOVERNMENT_DIRECTED".to_string(),
            outage_type: "NATIONWIDE".to_string(),
            description: "Reports of government directed shutdown".to_string(),
            locations: vec!["IR".to_string()],
            asns: vec![197207, 206065, 44244, 50810, 58224],
            as_name: "MCCI-AS".to_string(),
            start_date: "2027-01-01T23:15:15Z".to_string(),
            ongoing: true,
            country: "IR".to_string(),
            ..Default::default()
        };
        let iran_loc_anom = CloudflareOutage {
            id: "loc-ir".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "LOCATION".to_string(),
            scope: "Iran".to_string(),
            locations: vec!["IR".to_string()],
            start_date: "2027-01-01T23:45:00Z".to_string(),
            ongoing: true,
            ..Default::default()
        };
        let iran_tci_1 = CloudflareOutage {
            id: "tci-1".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "AS".to_string(),
            locations: vec!["IR".to_string()],
            asns: vec![58224],
            as_name: "TCI".to_string(),
            start_date: "2027-01-02T04:15:00Z".to_string(),
            ongoing: true,
            city: "Mashhad".to_string(),
            country: "IR".to_string(),
            ..Default::default()
        };
        let iran_tci_2 = CloudflareOutage {
            id: "tci-2".to_string(),
            start_date: "2027-01-01T23:45:00Z".to_string(),
            ..iran_tci_1.clone()
        };
        let iran_extra_asn = CloudflareOutage {
            id: "extra-ir".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "AS".to_string(),
            locations: vec!["IR".to_string()],
            asns: vec![12880],
            as_name: "DCI-AS".to_string(),
            start_date: "2027-01-02T01:00:00Z".to_string(),
            ongoing: true,
            country: "IR".to_string(),
            ..Default::default()
        };
        let unrelated_co = CloudflareOutage {
            id: "co-1".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_cause: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "AS".to_string(),
            locations: vec!["CO".to_string()],
            asns: vec![19429],
            as_name: "ETB".to_string(),
            start_date: "2027-01-02T02:00:00Z".to_string(),
            ongoing: true,
            city: "Bogotá".to_string(),
            country: "CO".to_string(),
            ..Default::default()
        };

        let merged = consolidate_outages(vec![
            iran_annotation,
            iran_loc_anom.clone(),
            iran_tci_1.clone(),
            iran_tci_2.clone(),
            iran_extra_asn.clone(),
            unrelated_co.clone(),
        ]);

        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "1763");
        assert_eq!(merged[0].scope, "Iran");
        assert_eq!(
            merged[0].asns,
            vec![197207, 206065, 44244, 50810, 58224, 12880]
        );
        assert_eq!(merged[1].id, "co-1");

        // Without an annotation, multiple Iran traffic anomalies still roll up into 1 COUNTRY group
        let unannotated = consolidate_outages(vec![
            iran_loc_anom,
            iran_tci_1,
            iran_tci_2,
            iran_extra_asn,
            unrelated_co,
        ]);
        assert_eq!(unannotated.len(), 2);
        assert_eq!(unannotated[0].id, "cf-group:IR");
        assert_eq!(unannotated[0].outage_type, "COUNTRY");
        assert_eq!(unannotated[0].scope, "Iran");
        assert_eq!(unannotated[0].asns, vec![58224, 12880]);
        assert_eq!(unannotated[0].start_date, "2027-01-01T23:45:00Z");
        assert_eq!(unannotated[0].city, "");
        assert_eq!(unannotated[1].id, "co-1");
    }

    #[test]
    fn test_consolidate_outages_keeps_subdivision_and_network_annotations_isolated() {
        let florida_weather = CloudflareOutage {
            id: "ann-fl".to_string(),
            source: "ANNOTATION".to_string(),
            outage_cause: "WEATHER".to_string(),
            outage_type: "REGIONAL".to_string(),
            locations: vec!["US-FL".to_string()],
            ongoing: true,
            ..Default::default()
        };
        let cali_isp = CloudflareOutage {
            id: "anom-ca".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "AS".to_string(),
            locations: vec!["US-CA".to_string()],
            asns: vec![64500],
            ongoing: true,
            ..Default::default()
        };
        let co_network_ann = CloudflareOutage {
            id: "ann-co-net".to_string(),
            source: "ANNOTATION".to_string(),
            outage_cause: "TECHNICAL_PROBLEM".to_string(),
            outage_type: "NETWORK".to_string(),
            locations: vec!["CO".to_string()],
            asns: vec![19429],
            ongoing: true,
            ..Default::default()
        };
        let co_other_isp = CloudflareOutage {
            id: "anom-co-other".to_string(),
            source: "TRAFFIC_ANOMALY".to_string(),
            outage_type: "AS".to_string(),
            locations: vec!["CO".to_string()],
            asns: vec![13489],
            ongoing: true,
            ..Default::default()
        };

        let result = consolidate_outages(vec![
            florida_weather,
            cali_isp,
            co_network_ann,
            co_other_isp,
        ]);
        assert_eq!(result.len(), 4);
    }
}
