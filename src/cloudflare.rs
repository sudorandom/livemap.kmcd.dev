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
    asns: Vec<u32>,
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
    asn: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    locations: Option<RawLocationDetails>,
}

pub fn spawn_cloudflare_poller(token: Option<String>, cache: Arc<RwLock<CloudflareCache>>) {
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
                Ok(outages) => {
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
                    let id = a.id.unwrap_or_else(|| {
                        format!(
                            "cf-ann-{}-{}-{}",
                            a.locations.join(","),
                            a.asns
                                .iter()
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
                            locations: a.locations,
                            asns: a.asns,
                            as_name: String::new(),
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
                if let Ok(asn_num) = asn_det.asn.parse::<u32>() {
                    asns.push(asn_num);
                }
                as_name = asn_det.name;
                if let Some(loc) = asn_det.locations
                    && !loc.code.is_empty()
                    && !locations.contains(&loc.code)
                {
                    locations.push(loc.code);
                    if scope.is_empty() {
                        scope = loc.name;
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
