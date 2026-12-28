//! Periodic R2 snapshot publisher for `livemap.kmcd.dev`.
//!
//! Fetches non-ephemeral routing telemetry from the local BGP collector every 10 minutes
//! (configurable via `R2_SNAPSHOT_INTERVAL_SECS`), strips per-second live rates, and uploads
//! a compact `summary.json` directly to Cloudflare R2 using S3-compatible AWS SigV4 `PUT`.
//!
//! Disabled automatically when `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, or
//! `R2_SECRET_ACCESS_KEY` is not set.

use anyhow::{Context, Result, bail};
use chrono::Utc;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const DEFAULT_SNAPSHOT_KEY: &str = "summary.json";
const DEFAULT_INTERVAL_SECS: u64 = 600;
const MIN_INTERVAL_SECS: u64 = 60;
const FORCE_REFRESH_SECS: u64 = 1800; // Re-upload at least every 30 min so `generatedAt` stays fresh.
const DEFAULT_CACHE_CONTROL: &str = "public, max-age=600, stale-while-revalidate=300";

#[derive(Debug, Clone)]
pub struct R2SnapshotConfig {
    pub endpoint: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub key: String,
    pub interval_secs: u64,
    pub cache_control: String,
}

impl R2SnapshotConfig {
    /// Reads R2 credentials and options from environment variables.
    /// Returns `None` if any required credential is missing.
    pub fn from_env() -> Option<Self> {
        let endpoint = std::env::var("R2_ENDPOINT").ok()?.trim().to_string();
        let bucket = std::env::var("R2_BUCKET").ok()?.trim().to_string();
        let access_key_id = std::env::var("R2_ACCESS_KEY_ID").ok()?.trim().to_string();
        let secret_access_key = std::env::var("R2_SECRET_ACCESS_KEY")
            .ok()?
            .trim()
            .to_string();

        if endpoint.is_empty()
            || bucket.is_empty()
            || access_key_id.is_empty()
            || secret_access_key.is_empty()
        {
            return None;
        }

        let key = std::env::var("R2_SNAPSHOT_KEY")
            .ok()
            .map(|s| s.trim().trim_start_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_SNAPSHOT_KEY.to_string());

        let interval_secs = std::env::var("R2_SNAPSHOT_INTERVAL_SECS")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_INTERVAL_SECS)
            .max(MIN_INTERVAL_SECS);

        let cache_control = std::env::var("R2_SNAPSHOT_CACHE_CONTROL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_CACHE_CONTROL.to_string());

        Some(Self {
            endpoint: endpoint.trim_end_matches('/').to_string(),
            bucket,
            access_key_id,
            secret_access_key,
            key,
            interval_secs,
            cache_control,
        })
    }
}

async fn post_collector_json(client: &reqwest::Client, url: &str, body: Value) -> Option<Value> {
    match client.post(url).json(&body).send().await {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok(),
        _ => None,
    }
}

fn json_u64(v: &Value, key: &str) -> u64 {
    match v.get(key) {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_f64().map(|f| f.max(0.0) as u64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn json_f64(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn json_bool(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn json_array(v: &Value, key: &str) -> Vec<Value> {
    v.get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// Builds the curated public snapshot JSON from collector RPC responses.
/// Returns `None` if the collector is still warming up or returned empty global counts.
#[allow(clippy::too_many_arguments)]
pub fn build_snapshot_payload(
    summary: &Value,
    outages: &Value,
    alerts: &Value,
    live_alerts: &Value,
    vulns: &Value,
    flappiest: &Value,
    seizures: &Value,
    interval_secs: u64,
    generated_at: &str,
) -> Option<(Value, [u8; 32])> {
    if json_bool(summary, "loadingHistorical") {
        return None;
    }
    let asn_count = json_u64(summary, "asnCount");
    let ipv4_prefix_count = json_u64(summary, "ipv4PrefixCount");
    let ipv6_prefix_count = json_u64(summary, "ipv6PrefixCount");
    if asn_count == 0 && ipv4_prefix_count == 0 {
        return None;
    }

    // 1. Active Disruptions (ongoing first, all items)
    let mut disruptions = json_array(outages, "outages");
    disruptions.sort_by(|a, b| {
        let ao = json_bool(a, "ongoing");
        let bo = json_bool(b, "ongoing");
        bo.cmp(&ao).then_with(|| {
            let ad = a.get("startDate").and_then(Value::as_str).unwrap_or("");
            let bd = b.get("startDate").and_then(Value::as_str).unwrap_or("");
            bd.cmp(ad)
        })
    });

    // 2. Recent BGP Alerts (tag liveOnly alerts with `live: true`, trim bulky sampleEvents)
    let live_keys: std::collections::HashSet<(u64, u64, String)> =
        json_array(live_alerts, "alerts")
            .into_iter()
            .map(|a| {
                (
                    json_u64(&a, "asn"),
                    json_u64(&a, "timestamp"),
                    a.get("classification")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                )
            })
            .collect();
    let mut alert_list: Vec<Value> = json_array(alerts, "alerts")
        .into_iter()
        .map(|mut a| {
            let key = (
                json_u64(&a, "asn"),
                json_u64(&a, "timestamp"),
                a.get("classification")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            );
            let is_live = live_keys.contains(&key);
            if let Some(obj) = a.as_object_mut() {
                obj.remove("sampleEvents");
                obj.insert("live".to_string(), json!(is_live));
            }
            a
        })
        .collect();
    alert_list.sort_by_key(|b| std::cmp::Reverse(json_u64(b, "timestamp")));

    // 3. Flappiest Networks & Countries (prefer full GetFlappiestNetworks list over summary leaders)
    let flappiest_full = json_array(flappiest, "flappiestNetworks");
    let flappiest_networks: Vec<Value> = if !flappiest_full.is_empty() {
        flappiest_full
    } else {
        json_array(summary, "flappiestNetworkStats")
    };
    let mut flapping_countries = json_array(summary, "flappingCountries");
    flapping_countries.sort_by_key(|b| std::cmp::Reverse(json_u64(b, "flapCount")));

    // 4. DDoS Mitigation (all countries and all origin networks)
    let mut mitigation_countries = json_array(summary, "mitigationCountries");
    mitigation_countries.sort_by(|a, b| {
        let at = json_u64(a, "singleIps") + json_u64(a, "addressBlocks");
        let bt = json_u64(b, "singleIps") + json_u64(b, "addressBlocks");
        bt.cmp(&at)
    });
    let mut mitigation_networks = json_array(summary, "mitigations");
    mitigation_networks.sort_by_key(|b| std::cmp::Reverse(json_u64(b, "prefixCount")));

    // 5. Exploited CVEs (all recent CISA KEV entries + full trailing year weekly)
    let vuln_items: Vec<Value> = json_array(vulns, "vulnerabilities");
    let vuln_weekly = json_array(vulns, "weekly");

    // 6. Regional Volatility (all reported countries)
    let mut volatile_countries = json_array(summary, "topVolatileCountries");
    volatile_countries.sort_by(|a, b| {
        json_f64(b, "percentage")
            .partial_cmp(&json_f64(a, "percentage"))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // 7. RPKI Route Security & 8. IPv6 Adoption (all countries with observed prefixes)
    let country_stats = json_array(summary, "countryNetworkStats");
    let mut rpki_ranked: Vec<(f64, u64, Value)> = Vec::new();
    let mut ipv6_ranked: Vec<(f64, u64, Value)> = Vec::new();

    for c in &country_stats {
        let code = c
            .get("countryCode")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if code.len() != 2 {
            continue;
        }
        let valid = json_u64(c, "rpkiValid");
        let invalid = json_u64(c, "rpkiInvalid");
        let not_found = json_u64(c, "rpkiNotFound");
        let rpki_total = valid + invalid + not_found;
        if rpki_total > 0 {
            let valid_pct = (valid as f64 / rpki_total as f64) * 100.0;
            rpki_ranked.push((
                valid_pct,
                rpki_total,
                json!({
                    "countryCode": code,
                    "validPct": (valid_pct * 10.0).round() / 10.0,
                    "valid": valid,
                    "invalid": invalid,
                    "notFound": not_found,
                    "total": rpki_total,
                }),
            ));
        }

        let v4 = json_u64(c, "ipv4Prefixes");
        let v6 = json_u64(c, "ipv6Prefixes");
        let total_p = v4 + v6;
        if total_p > 0 {
            let v6_pct = (v6 as f64 / total_p as f64) * 100.0;
            ipv6_ranked.push((
                v6_pct,
                total_p,
                json!({
                    "countryCode": code,
                    "sharePct": (v6_pct * 10.0).round() / 10.0,
                    "ipv4Prefixes": v4,
                    "ipv6Prefixes": v6,
                }),
            ));
        }
    }

    rpki_ranked.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.cmp(&a.1))
    });
    let rpki_countries: Vec<Value> = rpki_ranked.into_iter().map(|(_, _, v)| v).collect();

    ipv6_ranked.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.cmp(&a.1))
    });
    let ipv6_countries: Vec<Value> = ipv6_ranked.into_iter().map(|(_, _, v)| v).collect();

    // 9. Internet Backbone (all regions + all IXP hubs)
    let regions = json_array(summary, "regionalBackbone");
    let mut hubs = json_array(summary, "peeringHubs");
    hubs.sort_by(|a, b| {
        json_f64(b, "capacityTbps")
            .partial_cmp(&json_f64(a, "capacityTbps"))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let seizure_list = json_array(seizures, "seizures");
    let dns_seizure_agencies = json_array(seizures, "dnsSeizureAgencies");
    let dns_seized_domains = json_array(seizures, "dnsSeizedDomains");
    let dns_zones_scanned = json_u64(seizures, "dnsZonesScanned");
    let dns_last_scan_ts = json_u64(seizures, "dnsLastScanTs");

    let data_section = json!({
        "globals": {
            "asnCount": asn_count,
            "ipv4PrefixCount": ipv4_prefix_count,
            "ipv6PrefixCount": ipv6_prefix_count,
            "flappingNetworkCount": summary.get("flappingNetworkCount").cloned().unwrap_or(Value::Null),
            "mitigationPrefixCount": summary.get("mitigationPrefixCount").cloned().unwrap_or(Value::Null),
        },
        "disruptions": disruptions,
        "alerts": alert_list,
        "seizures": seizure_list,
        "dnsSeizures": {
            "agencies": dns_seizure_agencies,
            "domains": dns_seized_domains,
            "zonesScanned": dns_zones_scanned,
            "lastScanTs": dns_last_scan_ts,
        },
        "flappiest": {
            "totalNetworks": summary.get("flappingNetworkCount").cloned().unwrap_or(Value::Null),
            "minCount5m": json_u64(summary, "flappingMinCount"),
            "minCount30m": json_u64(summary, "flappingHalfHourMinCount"),
            "networks": flappiest_networks,
            "countries": flapping_countries,
        },
        "ddos": {
            "prefixCount": summary.get("mitigationPrefixCount").cloned().unwrap_or(Value::Null),
            "breakdown": summary.get("mitigationBreakdown").cloned().unwrap_or(Value::Null),
            "countries": mitigation_countries,
            "networks": mitigation_networks,
        },
        "vulnerabilities": {
            "updatedAt": json_u64(vulns, "updatedAt"),
            "items": vuln_items,
            "weekly": vuln_weekly,
        },
        "volatility": {
            "countries": volatile_countries,
        },
        "rpki": {
            "validIpv4": json_u64(summary, "rpkiValidIpv4"),
            "invalidIpv4": json_u64(summary, "rpkiInvalidIpv4"),
            "notFoundIpv4": json_u64(summary, "rpkiNotFoundIpv4"),
            "validIpv6": json_u64(summary, "rpkiValidIpv6"),
            "invalidIpv6": json_u64(summary, "rpkiInvalidIpv6"),
            "notFoundIpv6": json_u64(summary, "rpkiNotFoundIpv6"),
            "countries": rpki_countries,
        },
        "ipv6": {
            "countries": ipv6_countries,
        },
        "backbone": {
            "regions": regions,
            "hubs": hubs,
        },
    });

    let data_bytes = serde_json::to_vec(&data_section).ok()?;
    let data_hash = sha256(&data_bytes);

    let mut full = data_section;
    if let Some(obj) = full.as_object_mut() {
        obj.insert("version".to_string(), json!(1));
        obj.insert("generatedAt".to_string(), json!(generated_at));
        obj.insert("intervalSeconds".to_string(), json!(interval_secs));
    }

    Some((full, data_hash))
}

/// Uploads `body` to Cloudflare R2 using S3-compatible AWS Signature Version 4.
pub async fn put_r2_object(
    client: &reqwest::Client,
    cfg: &R2SnapshotConfig,
    body: &[u8],
    content_type: &str,
) -> Result<()> {
    let now = Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();

    let host = cfg
        .endpoint
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .context("Invalid R2_ENDPOINT host")?
        .to_string();

    let canonical_uri = format!("/{}/{}", cfg.bucket, cfg.key);
    let url = format!("{}{}", cfg.endpoint, canonical_uri);

    let payload_hash = hex_encode(&sha256(body));
    let auth_header = sign_sigv4_put(
        &cfg.access_key_id,
        &cfg.secret_access_key,
        &host,
        &canonical_uri,
        &amz_date,
        &date_stamp,
        &payload_hash,
        content_type,
        &cfg.cache_control,
    );

    let resp = client
        .put(&url)
        .header("Host", &host)
        .header("Content-Type", content_type)
        .header("Cache-Control", &cfg.cache_control)
        .header("x-amz-content-sha256", &payload_hash)
        .header("x-amz-date", &amz_date)
        .header("Authorization", auth_header)
        .body(body.to_vec())
        .send()
        .await
        .context("R2 PUT request failed")?;

    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let snippet: String = text.chars().take(240).collect();
        bail!("R2 PUT {canonical_uri} returned HTTP {status}: {snippet}");
    }

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn sign_sigv4_put(
    access_key_id: &str,
    secret_access_key: &str,
    host: &str,
    canonical_uri: &str,
    amz_date: &str,
    date_stamp: &str,
    payload_hash: &str,
    content_type: &str,
    cache_control: &str,
) -> String {
    let region = "auto";
    let service = "s3";

    let canonical_headers = format!(
        "cache-control:{cache_control}\ncontent-type:{content_type}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
    );
    let signed_headers = "cache-control;content-type;host;x-amz-content-sha256;x-amz-date";

    let canonical_request =
        format!("PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
    let canonical_request_hash = hex_encode(&sha256(canonical_request.as_bytes()));

    let credential_scope = format!("{date_stamp}/{region}/{service}/aws4_request");
    let string_to_sign =
        format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_request_hash}");

    let k_secret = format!("AWS4{secret_access_key}");
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex_encode(&hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    format!(
        "AWS4-HMAC-SHA256 Credential={access_key_id}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    )
}

/// Fetches collector endpoints and builds a snapshot payload + content hash.
pub async fn fetch_snapshot(
    client: &reqwest::Client,
    collector_url: &str,
    interval_secs: u64,
) -> Option<(Value, [u8; 32])> {
    let base = collector_url.trim_end_matches('/');
    let summary = post_collector_json(
        client,
        &format!("{base}/livemap.v1.LiveMapService/GetSummary"),
        json!({}),
    )
    .await?;

    let outages_url = format!("{base}/livemap.v1.LiveMapService/GetCloudflareOutages");
    let alerts_url = format!("{base}/livemap.v1.LiveMapService/GetRecentAlerts");
    let vulns_url = format!("{base}/livemap.v1.LiveMapService/GetRecentVulnerabilities");
    let flappiest_url = format!("{base}/livemap.v1.LiveMapService/GetFlappiestNetworks");
    let seizures_url = format!("{base}/livemap.v1.LiveMapService/GetSeizures");
    let (outages, alerts, live_alerts, vulns, flappiest, seizures) = tokio::join!(
        post_collector_json(client, &outages_url, json!({})),
        post_collector_json(client, &alerts_url, json!({ "liveOnly": false })),
        post_collector_json(client, &alerts_url, json!({ "liveOnly": true })),
        post_collector_json(client, &vulns_url, json!({})),
        post_collector_json(client, &flappiest_url, json!({ "limit": 100 })),
        post_collector_json(client, &seizures_url, json!({})),
    );

    let now_iso = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    build_snapshot_payload(
        &summary,
        &outages.unwrap_or(Value::Null),
        &alerts.unwrap_or(Value::Null),
        &live_alerts.unwrap_or(Value::Null),
        &vulns.unwrap_or(Value::Null),
        &flappiest.unwrap_or(Value::Null),
        &seizures.unwrap_or(Value::Null),
        interval_secs,
        &now_iso,
    )
}

/// Spawns the periodic background R2 snapshot publisher if R2 env vars are configured.
pub fn spawn_r2_snapshot_publisher(collector_url: String) {
    let Some(cfg) = R2SnapshotConfig::from_env() else {
        log::info!(
            "[R2Snapshot] Disabled (set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY to enable)"
        );
        return;
    };

    log::info!(
        "[R2Snapshot] Enabled: uploading {}/{} every {}s",
        cfg.bucket,
        cfg.key,
        cfg.interval_secs
    );

    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        // Give the collector a brief head start after coordinator boot.
        tokio::time::sleep(Duration::from_secs(15)).await;

        let mut last_hash: Option<[u8; 32]> = None;
        let mut last_upload_at: Option<Instant> = None;
        let mut ticker = tokio::time::interval(Duration::from_secs(cfg.interval_secs));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            ticker.tick().await;

            let Some((payload, data_hash)) =
                fetch_snapshot(&client, &collector_url, cfg.interval_secs).await
            else {
                log::debug!("[R2Snapshot] Collector unreachable or warming up; skipping upload");
                continue;
            };

            let unchanged = last_hash == Some(data_hash)
                && last_upload_at
                    .map(|t| t.elapsed() < Duration::from_secs(FORCE_REFRESH_SECS))
                    .unwrap_or(false);
            if unchanged {
                log::debug!("[R2Snapshot] Payload unchanged; skipping R2 PUT");
                continue;
            }

            let Ok(bytes) = serde_json::to_vec(&payload) else {
                continue;
            };

            match put_r2_object(&client, &cfg, &bytes, "application/json; charset=utf-8").await {
                Ok(()) => {
                    last_hash = Some(data_hash);
                    last_upload_at = Some(Instant::now());
                    log::info!(
                        "[R2Snapshot] Uploaded {}/{} ({} bytes)",
                        cfg.bucket,
                        cfg.key,
                        bytes.len()
                    );
                }
                Err(e) => {
                    log::warn!("[R2Snapshot] Upload failed: {e:#}");
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Minimal self-contained SHA-256 + HMAC-SHA256 for AWS SigV4 (zero extra deps)
// ---------------------------------------------------------------------------

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Vec::with_capacity(64 + msg.len());
    for b in k_block {
        ipad.push(b ^ 0x36);
    }
    ipad.extend_from_slice(msg);
    let inner = sha256(&ipad);

    let mut opad = Vec::with_capacity(64 + 32);
    for b in k_block {
        opad.push(b ^ 0x5c);
    }
    opad.extend_from_slice(&inner);
    sha256(&opad)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            hex_encode(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hex_encode(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc4231_case_2() {
        assert_eq!(
            hex_encode(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn snapshot_payload_builds_and_skips_warming_collector() {
        let warming = json!({ "loadingHistorical": true, "asnCount": 100 });
        assert!(
            build_snapshot_payload(
                &warming,
                &Value::Null,
                &Value::Null,
                &Value::Null,
                &Value::Null,
                &Value::Null,
                &Value::Null,
                600,
                "2026-12-24T17:00:00Z"
            )
            .is_none()
        );

        let summary = json!({
            "loadingHistorical": false,
            "asnCount": 78000,
            "ipv4PrefixCount": 950000,
            "ipv6PrefixCount": 210000,
            "rpkiValidIpv4": 500000,
            "rpkiInvalidIpv4": 5000,
            "rpkiNotFoundIpv4": 445000,
            "countryNetworkStats": [
                { "countryCode": "US", "rpkiValid": 100, "rpkiInvalid": 5, "rpkiNotFound": 95, "ipv4Prefixes": 150, "ipv6Prefixes": 50 },
                { "countryCode": "DE", "rpkiValid": 180, "rpkiInvalid": 2, "rpkiNotFound": 18, "ipv4Prefixes": 100, "ipv6Prefixes": 100 }
            ]
        });
        let (payload, hash1) = build_snapshot_payload(
            &summary,
            &json!({ "outages": [{ "id": "o1", "ongoing": true, "scope": "Test" }] }),
            &json!({ "alerts": [{ "asn": 64500, "timestamp": 100, "sampleEvents": [1, 2, 3] }] }),
            &json!({ "alerts": [{ "asn": 64500, "timestamp": 100 }] }),
            &json!({ "vulnerabilities": [{ "cveId": "CVE-2026-0001" }], "weekly": [] }),
            &json!({ "flappiestNetworks": [{ "asn": 64501, "flapCount": 120 }] }),
            &json!({ "seizures": [{ "id": "seizure:218916:2026-12-20", "agencyAsn": 218916 }] }),
            600,
            "2026-12-24T17:00:00Z",
        )
        .expect("snapshot should build");

        assert_eq!(payload["version"], 1);
        assert_eq!(payload["globals"]["asnCount"], 78000);
        assert_eq!(payload["rpki"]["countries"][0]["countryCode"], "DE");
        assert_eq!(payload["ipv6"]["countries"][0]["countryCode"], "DE");
        assert_eq!(payload["flappiest"]["networks"][0]["asn"], 64501);
        assert_eq!(payload["alerts"][0]["live"], true);
        assert_eq!(payload["seizures"][0]["agencyAsn"], 218916);
        assert!(payload["alerts"][0].get("sampleEvents").is_none());

        // Same data with a later timestamp must yield the exact same content hash.
        let (_, hash2) = build_snapshot_payload(
            &summary,
            &json!({ "outages": [{ "id": "o1", "ongoing": true, "scope": "Test" }] }),
            &json!({ "alerts": [{ "asn": 64500, "timestamp": 100, "sampleEvents": [1, 2, 3] }] }),
            &json!({ "alerts": [{ "asn": 64500, "timestamp": 100 }] }),
            &json!({ "vulnerabilities": [{ "cveId": "CVE-2026-0001" }], "weekly": [] }),
            &json!({ "flappiestNetworks": [{ "asn": 64501, "flapCount": 120 }] }),
            &json!({ "seizures": [{ "id": "seizure:218916:2026-12-20", "agencyAsn": 218916 }] }),
            600,
            "2026-12-24T17:10:00Z",
        )
        .unwrap();
        assert_eq!(hash1, hash2);
    }
}
