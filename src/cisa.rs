use crate::livemap_proto::{
    GetRecentVulnerabilitiesResponse, KnownExploitedVulnerability, VulnerabilityWeek,
};
use anyhow::{Result, ensure};
use chrono::{DateTime, Days, Months, NaiveDate, Utc, Weekday};
use parking_lot::RwLock;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};

const FEED: &str =
    "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";

#[derive(Deserialize)]
struct Catalog {
    vulnerabilities: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    #[serde(rename = "cveID")]
    cve_id: String,
    #[serde(rename = "vulnerabilityName")]
    name: String,
    #[serde(rename = "dateAdded")]
    date_added: String,
    #[serde(rename = "vendorProject", default)]
    vendor_project: String,
    #[serde(default)]
    product: String,
}

// Reapply the same 7-day calendar window on reads in case midnight passes between refreshes.
// CISA publishes KEV additions on US federal weekdays, so a 2-day window always goes blank on weekends.
pub fn retain_recent(items: &mut Vec<KnownExploitedVulnerability>, today: NaiveDate) {
    let cutoff = (today - Days::new(6)).to_string();
    let today_s = today.to_string();
    items.retain(|item| item.date_added >= cutoff && item.date_added <= today_s);
}

// Exclude the prior anniversary so the interval includes today exactly once.
fn year_start(today: NaiveDate) -> NaiveDate {
    today - Months::new(12) + Days::new(1)
}

fn parse_catalog(data: &[u8], today: NaiveDate) -> Result<Vec<KnownExploitedVulnerability>> {
    let catalog: Catalog = serde_json::from_slice(data)?;
    ensure!(!catalog.vulnerabilities.is_empty(), "empty CISA catalog");
    let first = year_start(today);
    let mut vulnerabilities = Vec::new();
    for entry in catalog.vulnerabilities {
        let date = entry.date_added.parse::<NaiveDate>()?;
        if date < first || date > today {
            continue;
        }
        ensure!(
            !entry.name.trim().is_empty() && !entry.cve_id.trim().is_empty(),
            "invalid CISA entry"
        );
        vulnerabilities.push(KnownExploitedVulnerability {
            cve_id: entry.cve_id,
            name: entry.name,
            date_added: entry.date_added,
            vendor_project: entry.vendor_project,
            product: entry.product,
            ..Default::default()
        });
    }
    vulnerabilities.sort_by(|a, b| {
        b.date_added
            .cmp(&a.date_added)
            .then_with(|| a.cve_id.cmp(&b.cve_id))
    });
    let mut seen = HashSet::new();
    vulnerabilities.retain(|item| seen.insert(item.cve_id.clone()));
    Ok(vulnerabilities)
}

// The viewer needs individual CVEs only for the 7-day ranking. Send the rest as weekly counts.
fn summarize(
    mut vulnerabilities: Vec<KnownExploitedVulnerability>,
    now: DateTime<Utc>,
) -> GetRecentVulnerabilitiesResponse {
    let today = now.date_naive();
    let first_monday = year_start(today).week(Weekday::Mon).first_day();
    let mut weekly: Vec<_> = first_monday
        .iter_weeks()
        .take_while(|date| *date <= today)
        .map(|date| VulnerabilityWeek {
            week_start: date.to_string(),
            ..Default::default()
        })
        .collect();
    for entry in &vulnerabilities {
        // Find the last Monday on or before dateAdded, including across ISO year changes.
        let index = weekly.partition_point(|week| week.week_start <= entry.date_added);
        let week = &mut weekly[index - 1];
        match entry.cvss_score {
            Some(score) if score >= 9.0 => week.critical += 1,
            Some(score) if score >= 7.0 => week.high += 1,
            Some(_) => week.below_seven += 1,
            None => week.unscored += 1,
        }
    }
    retain_recent(&mut vulnerabilities, today);
    GetRecentVulnerabilitiesResponse {
        vulnerabilities,
        weekly,
        updated_at: now.timestamp(),
        ..Default::default()
    }
}

const NVD: &str = "https://services.nvd.nist.gov/rest/json/cves/2.0";

#[derive(Deserialize)]
struct NvdResponse {
    vulnerabilities: Vec<NvdRecord>,
}

#[derive(Deserialize)]
struct NvdRecord {
    cve: NvdCve,
}

#[derive(Deserialize)]
struct NvdCve {
    id: String,
    #[serde(default)]
    metrics: serde_json::Value,
}

// Use the newest CVSS version available, preferring a primary assessment within it.
fn base_score(metrics: &serde_json::Value) -> Option<f32> {
    [
        "cvssMetricV40",
        "cvssMetricV31",
        "cvssMetricV30",
        "cvssMetricV2",
    ]
    .iter()
    .find_map(|&version| {
        metrics[version]
            .as_array()?
            .iter()
            .filter_map(|m| {
                let score = m["cvssData"]["baseScore"].as_f64()?;
                (0.0..=10.0)
                    .contains(&score)
                    .then_some((m["type"] == "Primary", score as f32))
            })
            .max_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)))
            .map(|(_, score)| score)
    })
}

async fn add_scores(
    client: &reqwest::Client,
    items: &mut [KnownExploitedVulnerability],
    today: NaiveDate,
    refresh_all: bool,
) {
    // Refresh historical scores once a day. Keep new, recent and unscored CVEs on the regular poll.
    let yesterday = (today - Days::new(1)).to_string();
    let mut pending: Vec<_> = items
        .iter_mut()
        .filter(|v| refresh_all || v.cvss_score.is_none() || v.date_added >= yesterday)
        .collect();
    // The NVD API accepts up to 100 IDs per call. Keep calls below its public rate limit.
    for (index, batch) in pending.chunks_mut(100).enumerate() {
        if index > 0 {
            tokio::time::sleep(Duration::from_secs(6)).await;
        }
        let ids = batch
            .iter()
            .map(|item| item.cve_id.as_str())
            .collect::<Vec<_>>()
            .join(",");
        match fetch_scores(client, &ids).await {
            Ok(scores) => {
                for item in batch {
                    item.cvss_score = scores.get(&item.cve_id).copied();
                }
            }
            Err(err) => log::warn!("Could not refresh NVD scores: {err:#}"),
        }
    }
}

async fn fetch_scores(client: &reqwest::Client, ids: &str) -> Result<HashMap<String, f32>> {
    let response: NvdResponse = client
        .get(NVD)
        .query(&[("cveIds", ids)])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(response
        .vulnerabilities
        .into_iter()
        .filter_map(|entry| base_score(&entry.cve.metrics).map(|score| (entry.cve.id, score)))
        .collect())
}

async fn fetch(
    client: &reqwest::Client,
) -> Result<(Vec<KnownExploitedVulnerability>, DateTime<Utc>)> {
    let data = client
        .get(FEED)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let now = Utc::now();
    let items =
        tokio::task::spawn_blocking(move || parse_catalog(&data, now.date_naive())).await??;
    Ok((items, now))
}

pub fn spawn_poller(cache: Arc<RwLock<GetRecentVulnerabilitiesResponse>>) {
    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .user_agent("livemap.kmcd.dev/1.0")
            .timeout(Duration::from_secs(20))
            .build()
        {
            Ok(client) => client,
            Err(err) => {
                log::warn!("Could not initialize CISA catalog client: {err}");
                cache.write().refresh_failed = true;
                return;
            }
        };
        let mut previous = HashMap::new();
        let mut last_refresh = None;
        loop {
            let delay = match fetch(&client).await {
                Ok((mut items, now)) => {
                    // Preserve scores across failed NVD requests, bounded to the trailing year.
                    for entry in &mut items {
                        entry.cvss_score = previous.get(&entry.cve_id).copied();
                    }
                    let today = now.date_naive();
                    add_scores(&client, &mut items, today, last_refresh != Some(today)).await;
                    last_refresh = Some(today);
                    previous = items
                        .iter()
                        .filter_map(|v| v.cvss_score.map(|score| (v.cve_id.clone(), score)))
                        .collect();
                    *cache.write() = summarize(items, now);
                    Duration::from_secs(30 * 60)
                }
                Err(err) => {
                    log::warn!("Could not refresh CISA catalog: {err:#}");
                    cache.write().refresh_failed = true;
                    Duration::from_secs(5 * 60)
                }
            };
            tokio::time::sleep(delay).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn uses_calendar_days_and_expires_cached_entries_at_midnight() {
        let now = Utc.with_ymd_and_hms(2026, 1, 1, 23, 59, 59).unwrap();
        let data = br#"{"vulnerabilities":[
            {"cveID":"CVE-A","vulnerabilityName":"SixDaysAgo","dateAdded":"2025-12-26"},
            {"cveID":"CVE-C","vulnerabilityName":"Older","dateAdded":"2025-12-25"},
            {"cveID":"CVE-B","vulnerabilityName":"Today","dateAdded":"2026-01-01"},
            {"cveID":"CVE-D","vulnerabilityName":"Future","dateAdded":"2026-01-02"},
            {"cveID":"CVE-B","vulnerabilityName":"Duplicate","dateAdded":"2025-12-31"}
        ]}"#;
        let entries = parse_catalog(data, now.date_naive()).unwrap();
        assert_eq!(entries.len(), 3);
        let mut result = summarize(entries, now);
        assert_eq!(result.weekly.len(), 53);
        let current = result.weekly.last().unwrap();
        assert_eq!(current.week_start, "2025-12-29");
        assert_eq!(current.unscored, 1);
        assert_eq!(result.updated_at, now.timestamp());
        assert_eq!(result.vulnerabilities.len(), 2);
        assert_eq!(result.vulnerabilities[0].name, "Today");
        assert_eq!(result.vulnerabilities[1].name, "SixDaysAgo");
        retain_recent(
            &mut result.vulnerabilities,
            now.date_naive().succ_opt().unwrap(),
        );
        assert_eq!(result.vulnerabilities.len(), 1);
        assert_eq!(result.vulnerabilities[0].cve_id, "CVE-B");
    }

    #[test]
    fn trend_includes_empty_weeks_and_counts_each_score_in_one_band() {
        let now = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap();
        let data = br#"{"vulnerabilities":[
            {"cveID":"CVE-A","vulnerabilityName":"First","dateAdded":"2025-01-02"},
            {"cveID":"CVE-B","vulnerabilityName":"Excluded","dateAdded":"2025-01-01"}
        ]}"#;
        let mut entries = parse_catalog(data, now.date_naive()).unwrap();
        assert_eq!(entries.len(), 1);
        for score in [Some(9.0), Some(8.9), Some(7.0), Some(6.9), Some(0.0), None] {
            entries.push(KnownExploitedVulnerability {
                date_added: "2026-01-01".into(),
                cvss_score: score,
                ..Default::default()
            });
        }
        let result = summarize(entries, now);
        assert_eq!(result.vulnerabilities.len(), 6);
        assert_eq!(result.weekly[0].week_start, "2024-12-30");
        assert_eq!(result.weekly[0].unscored, 1);
        assert_eq!(result.weekly[1].week_start, "2025-01-06");
        assert_eq!(result.weekly[1].unscored, 0);
        let last = result.weekly.last().unwrap();
        assert_eq!(last.week_start, "2025-12-29");
        assert_eq!(
            (last.critical, last.high, last.below_seven, last.unscored),
            (1, 2, 2, 1)
        );
    }

    #[test]
    fn sunday_and_monday_are_in_different_weeks_even_in_leap_years() {
        let now = Utc.with_ymd_and_hms(2024, 3, 4, 12, 0, 0).unwrap();
        let data = br#"{"vulnerabilities":[
            {"cveID":"CVE-A","vulnerabilityName":"Sun","dateAdded":"2024-03-03"},
            {"cveID":"CVE-B","vulnerabilityName":"Mon","dateAdded":"2024-03-04"},
            {"cveID":"CVE-C","vulnerabilityName":"Leap","dateAdded":"2024-02-29"}
        ]}"#;
        let result = summarize(parse_catalog(data, now.date_naive()).unwrap(), now);
        assert_eq!(result.weekly.len(), 54);
        assert_eq!(result.weekly[52].unscored, 2);
        assert_eq!(result.weekly[53].unscored, 1);
        assert_eq!(result.vulnerabilities.len(), 3);
    }

    #[test]
    fn selects_one_valid_cvss_assessment_per_cve() {
        let mut metrics = serde_json::json!({
            "cvssMetricV40": [{"type":"Secondary","cvssData":{"baseScore":7.5}}],
            "cvssMetricV31": [
                {"type":"Secondary","cvssData":{"baseScore":9.8}},
                {"type":"Primary","cvssData":{"baseScore":8.0}}
            ]
        });
        assert_eq!(base_score(&metrics), Some(7.5));
        metrics["cvssMetricV40"][0]["cvssData"]["baseScore"] = 11.into();
        assert_eq!(base_score(&metrics), Some(8.0));
        assert_eq!(base_score(&serde_json::Value::Null), None);
    }

    #[test]
    fn distinguishes_no_additions_from_a_broken_feed() {
        let now = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let old = br#"{"vulnerabilities":[{"cveID":"CVE-A","vulnerabilityName":"Old","dateAdded":"2025-01-01"}]}"#;
        assert!(parse_catalog(old, now).unwrap().is_empty());
        assert!(parse_catalog(br#"{"vulnerabilities":[]}"#, now).is_err());
        assert!(parse_catalog(b"bad response", now).is_err());
    }
}
