//! Law enforcement BGP seizure & sinkhole detector with async RDAP enrichment.
//!
//! When a non-sibling, non-provider ASN takes over prefixes from departed historical origins
//! (the exact delayed-takeover pattern filtered out of real-time Hijack alerts), this tracker
//! aggregates those prefixes per taking ASN and enriches candidates via:
//! 1. Immediate law-enforcement / judicial sinkhole org matching from `bgpkit_commons` metadata.
//! 2. Async RFC 9083 RDAP lookups (`rdap.org`) on the old ASN, new ASN, and a sample prefix.
//! 3. One delayed RDAP retry (45 minutes later) for bulk takeovers where RDAP had not yet updated
//!    when BGP announcements began.

use crate::classifier::Classifier;
use crate::db::Db;
use chrono::Utc;
use ipnet::IpNet;
use log::{debug, info};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

/// Minimum distinct prefixes from stale origins before running RDAP for an unknown ASN.
const BULK_TAKEOVER_MIN_PREFIXES: usize = 5;
/// Minimum distinct prefixes before confirming a known law-enforcement / sinkhole ASN.
const AGENCY_TAKEOVER_MIN_PREFIXES: usize = 2;
/// Rolling aggregation window for grouping prefixes into a single takeover batch (6 hours).
const CANDIDATE_WINDOW_SECS: i64 = 6 * 3600;
/// Delayed RDAP retry interval to handle cases where BGP broadcasts start before RDAP updates.
const RDAP_RETRY_DELAY_SECS: u64 = 45 * 60;
/// Cache TTL for RDAP lookups that found no seizure markers (12 hours).
const RDAP_NEG_CACHE_SECS: i64 = 12 * 3600;
/// Cache TTL for RDAP lookups that confirmed seizure markers (7 days).
const RDAP_POS_CACHE_SECS: i64 = 7 * 86_400;
/// Retention window returned by `GetSeizures` (30 days).
pub const SEIZURE_RETENTION_SECS: i64 = 30 * 86_400;

#[derive(Debug, Clone)]
pub struct OriginTakeoverSample {
    pub new_asn: u32,
    pub old_asn: u32,
    pub prefix: String,
    pub prefix_net: Option<IpNet>,
    pub lat: f32,
    pub lon: f32,
    pub city: Option<String>,
    pub country: Option<String>,
    pub timestamp: i64,
    pub new_as_name: String,
    pub new_as_org: String,
    pub new_as_country: String,
    pub old_as_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeizedAsnInfo {
    pub asn: u32,
    pub name: String,
    pub prefix_count: u32,
    #[serde(default)]
    pub ipv4_ips: u64,
    #[serde(default)]
    pub total_ipv4_ips: u64,
    #[serde(default)]
    pub total_prefixes: u32,
    #[serde(default)]
    pub seized_pct: f32,
    #[serde(default)]
    pub seized_at_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeizedLocation {
    pub city: String,
    pub country: String,
    pub lat: f32,
    pub lon: f32,
    pub prefix_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SeizedPrefix {
    pub cidr: String,
    pub country: String,
    pub city: String,
    pub former_asn: u32,
    #[serde(default)]
    pub seized_at_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeizureRecord {
    pub id: String,
    pub agency_asn: u32,
    pub agency_name: String,
    pub agency_org: String,
    #[serde(default)]
    pub agency_country: String,
    pub seized_asns: Vec<SeizedAsnInfo>,
    pub prefix_count: u32,
    pub ipv4_ips: u64,
    pub ipv6_prefixes: u32,
    pub countries: Vec<String>,
    #[serde(default)]
    pub locations: Vec<SeizedLocation>,
    pub sample_prefixes: Vec<String>,
    #[serde(default)]
    pub prefixes: Vec<SeizedPrefix>,
    pub confidence: String,
    pub evidence: Vec<String>,
    pub rdap_urls: Vec<String>,
    pub first_seen_ts: i64,
    pub last_seen_ts: i64,
    pub rdap_checked_ts: i64,
    #[serde(default)]
    pub seized_at_ts: i64,
}

impl SeizureRecord {
    pub fn to_proto(&self) -> crate::livemap_proto::SeizureRecord {
        crate::livemap_proto::SeizureRecord {
            id: self.id.clone(),
            agency_asn: self.agency_asn,
            agency_name: self.agency_name.clone(),
            agency_org: self.agency_org.clone(),
            agency_country: self.agency_country.clone(),
            seized_asns: self
                .seized_asns
                .iter()
                .map(|a| crate::livemap_proto::SeizedAsnInfo {
                    asn: a.asn,
                    name: a.name.clone(),
                    prefix_count: a.prefix_count,
                    ipv4_ips: a.ipv4_ips,
                    total_ipv4_ips: a.total_ipv4_ips,
                    total_prefixes: a.total_prefixes,
                    seized_pct: a.seized_pct,
                    seized_at_ts: a.seized_at_ts,
                    ..Default::default()
                })
                .collect(),
            prefix_count: self.prefix_count,
            ipv4_ips: self.ipv4_ips,
            ipv6_prefixes: self.ipv6_prefixes,
            countries: self.countries.clone(),
            locations: self
                .locations
                .iter()
                .map(|l| crate::livemap_proto::SeizedLocation {
                    city: l.city.clone(),
                    country: l.country.clone(),
                    lat: l.lat,
                    lon: l.lon,
                    prefix_count: l.prefix_count,
                    ..Default::default()
                })
                .collect(),
            sample_prefixes: self.sample_prefixes.clone(),
            prefixes: self
                .prefixes
                .iter()
                .map(|p| crate::livemap_proto::SeizedPrefix {
                    cidr: p.cidr.clone(),
                    country: p.country.clone(),
                    city: p.city.clone(),
                    former_asn: p.former_asn,
                    seized_at_ts: p.seized_at_ts,
                    ..Default::default()
                })
                .collect(),
            confidence: self.confidence.clone(),
            evidence: self.evidence.clone(),
            rdap_urls: self.rdap_urls.clone(),
            first_seen_ts: self.first_seen_ts,
            last_seen_ts: self.last_seen_ts,
            rdap_checked_ts: self.rdap_checked_ts,
            seized_at_ts: self.seized_at_ts,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone)]
struct TakeoverCandidate {
    new_asn: u32,
    new_as_name: String,
    new_as_org: String,
    new_as_country: String,
    first_seen_ts: i64,
    last_seen_ts: i64,
    prefixes: BTreeMap<String, (Option<IpNet>, u32, String, String)>,
    old_asns: HashMap<u32, (String, u32)>,
    countries: BTreeSet<String>,
    locations: HashMap<(String, String), SeizedLocation>,
    rdap_checked: bool,
    retry_scheduled: bool,
    confirmed: bool,
    confidence: String,
    evidence: Vec<String>,
    rdap_urls: Vec<String>,
    rdap_checked_ts: i64,
}

impl TakeoverCandidate {
    fn new(sample: &OriginTakeoverSample) -> Self {
        Self {
            new_asn: sample.new_asn,
            new_as_name: sample.new_as_name.clone(),
            new_as_org: sample.new_as_org.clone(),
            new_as_country: sample.new_as_country.clone(),
            first_seen_ts: sample.timestamp,
            last_seen_ts: sample.timestamp,
            prefixes: BTreeMap::new(),
            old_asns: HashMap::new(),
            countries: BTreeSet::new(),
            locations: HashMap::new(),
            rdap_checked: false,
            retry_scheduled: false,
            confirmed: false,
            confidence: String::new(),
            evidence: Vec::new(),
            rdap_urls: Vec::new(),
            rdap_checked_ts: 0,
        }
    }

    fn ingest(&mut self, sample: &OriginTakeoverSample) {
        if self.new_as_name.is_empty() && !sample.new_as_name.is_empty() {
            self.new_as_name = sample.new_as_name.clone();
        }
        if self.new_as_org.is_empty() && !sample.new_as_org.is_empty() {
            self.new_as_org = sample.new_as_org.clone();
        }
        if self.new_as_country.is_empty() && !sample.new_as_country.is_empty() {
            self.new_as_country = sample.new_as_country.clone();
        }
        self.first_seen_ts = self.first_seen_ts.min(sample.timestamp);
        self.last_seen_ts = self.last_seen_ts.max(sample.timestamp);
        if let Some(ref cc) = sample.country
            && !cc.is_empty()
        {
            self.countries.insert(cc.clone());
        }
        let city_str = sample.city.clone().unwrap_or_default();
        let country_str = sample.country.clone().unwrap_or_default();
        if self
            .prefixes
            .insert(
                sample.prefix.clone(),
                (
                    sample.prefix_net,
                    sample.old_asn,
                    country_str.clone(),
                    city_str.clone(),
                ),
            )
            .is_none()
        {
            let entry = self
                .old_asns
                .entry(sample.old_asn)
                .or_insert_with(|| (sample.old_as_name.clone(), 0));
            if entry.0.is_empty() && !sample.old_as_name.is_empty() {
                entry.0 = sample.old_as_name.clone();
            }
            entry.1 = entry.1.saturating_add(1);

            if sample.lat != 0.0 || sample.lon != 0.0 {
                let loc = self
                    .locations
                    .entry((city_str.clone(), country_str.clone()))
                    .or_insert_with(|| SeizedLocation {
                        city: city_str,
                        country: country_str,
                        lat: sample.lat,
                        lon: sample.lon,
                        prefix_count: 0,
                    });
                loc.prefix_count = loc.prefix_count.saturating_add(1);
            }
        }
    }

    fn to_record(&self) -> SeizureRecord {
        let mut ipv4_ips: u64 = 0;
        let mut ipv6_prefixes: u32 = 0;
        let mut old_asn_ips: HashMap<u32, u64> = HashMap::new();
        for (net_opt, old_asn, _, _) in self.prefixes.values() {
            match net_opt {
                Some(IpNet::V4(v4)) => {
                    let shift = 32u32.saturating_sub(v4.prefix_len() as u32);
                    if shift < 64 {
                        let count = 1u64 << shift;
                        ipv4_ips = ipv4_ips.saturating_add(count);
                        let entry = old_asn_ips.entry(*old_asn).or_insert(0);
                        *entry = entry.saturating_add(count);
                    }
                }
                Some(IpNet::V6(_)) => {
                    ipv6_prefixes = ipv6_prefixes.saturating_add(1);
                }
                None => {}
            }
        }

        let mut seized_asns: Vec<SeizedAsnInfo> = self
            .old_asns
            .iter()
            .map(|(&asn, (name, count))| {
                let ips = old_asn_ips.get(&asn).copied().unwrap_or(0);
                SeizedAsnInfo {
                    asn,
                    name: name.clone(),
                    prefix_count: *count,
                    ipv4_ips: ips,
                    total_ipv4_ips: ips,
                    total_prefixes: *count,
                    seized_pct: 100.0,
                    seized_at_ts: self.first_seen_ts,
                }
            })
            .collect();
        seized_asns.sort_by(|a, b| {
            b.ipv4_ips
                .cmp(&a.ipv4_ips)
                .then_with(|| b.prefix_count.cmp(&a.prefix_count))
                .then_with(|| a.asn.cmp(&b.asn))
        });

        let day = chrono::DateTime::from_timestamp(self.first_seen_ts, 0)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let sample_prefixes: Vec<String> = self.prefixes.keys().take(10).cloned().collect();
        let mut prefixes: Vec<SeizedPrefix> = self
            .prefixes
            .iter()
            .take(250)
            .map(|(cidr, (_, old_asn, country, city))| SeizedPrefix {
                cidr: cidr.clone(),
                country: country.clone(),
                city: city.clone(),
                former_asn: *old_asn,
                seized_at_ts: self.first_seen_ts,
            })
            .collect();
        prefixes.sort_by(|a, b| a.country.cmp(&b.country).then_with(|| a.cidr.cmp(&b.cidr)));
        let countries: Vec<String> = self.countries.iter().cloned().collect();
        let mut locations: Vec<SeizedLocation> = self.locations.values().cloned().collect();
        locations.sort_by(|a, b| {
            b.prefix_count
                .cmp(&a.prefix_count)
                .then_with(|| a.country.cmp(&b.country))
                .then_with(|| a.city.cmp(&b.city))
        });
        locations.truncate(30);

        SeizureRecord {
            id: format!("seizure:{}:{}", self.new_asn, day),
            agency_asn: self.new_asn,
            agency_name: self.new_as_name.clone(),
            agency_org: self.new_as_org.clone(),
            agency_country: self.new_as_country.clone(),
            seized_asns,
            prefix_count: self.prefixes.len() as u32,
            ipv4_ips,
            ipv6_prefixes,
            countries,
            locations,
            sample_prefixes,
            prefixes,
            confidence: self.confidence.clone(),
            evidence: self.evidence.clone(),
            rdap_urls: self.rdap_urls.clone(),
            first_seen_ts: self.first_seen_ts,
            last_seen_ts: self.last_seen_ts,
            rdap_checked_ts: self.rdap_checked_ts,
            seized_at_ts: self.first_seen_ts,
        }
    }

    fn top_old_asns(&self, limit: usize) -> Vec<u32> {
        let mut pairs: Vec<(u32, u32)> = self
            .old_asns
            .iter()
            .map(|(&asn, &(_, cnt))| (asn, cnt))
            .collect();
        pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        pairs.into_iter().take(limit).map(|(asn, _)| asn).collect()
    }

    fn sample_ip_for_rdap(&self) -> Option<String> {
        for (prefix, (net_opt, _, _, _)) in &self.prefixes {
            if let Some(net) = net_opt {
                return Some(net.network().to_string());
            }
            if let Some((ip, _)) = prefix.split_once('/') {
                return Some(ip.to_string());
            }
        }
        None
    }
}

fn contains_word(haystack_lower: &str, word: &str) -> bool {
    let bytes = haystack_lower.as_bytes();
    let wlen = word.len();
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(word) {
        let idx = start + pos;
        let left_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
        let right_idx = idx + wlen;
        let right_ok = right_idx >= bytes.len() || !bytes[right_idx].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

/// Checks if an AS name or organization string belongs to a known law enforcement agency
/// or court-ordered botnet/infrastructure sinkhole operator.
pub fn match_law_enforcement_org(name: &str, org: &str) -> Option<String> {
    let combined = format!("{} {}", name, org).to_lowercase();
    if combined.trim().is_empty() {
        return None;
    }

    const PHRASES: &[(&str, &str)] = &[
        ("fiscale inlichtingen", "FIOD (Netherlands)"),
        ("opsporingsdienst", "FIOD (Netherlands)"),
        ("team high tech crime", "Dutch National Police (THTC)"),
        ("nationale politie", "Dutch National Police"),
        ("politie", "Police / Politie"),
        ("europol", "Europol"),
        ("interpol", "Interpol"),
        ("federal bureau of investigation", "FBI"),
        ("department of justice", "US Department of Justice"),
        ("bundeskriminalamt", "BKA (Germany)"),
        ("national crime agency", "NCA (UK)"),
        ("shadowserver", "Shadowserver Sinkhole"),
        ("polizia postale", "Polizia Postale (Italy)"),
        ("guardia civil", "Guardia Civil (Spain)"),
        ("gendarmerie nationale", "Gendarmerie Nationale (France)"),
        ("law enforcement", "Law Enforcement"),
        ("cybercrime", "Cybercrime Unit"),
    ];
    for &(needle, label) in PHRASES {
        if combined.contains(needle) {
            return Some(format!("ASN registered to {label}"));
        }
    }

    const ACRONYMS: &[(&str, &str)] = &[
        ("fiod", "FIOD (Netherlands)"),
        ("fbi", "FBI"),
        ("bka", "BKA (Germany)"),
        ("doj", "US Department of Justice"),
    ];
    for &(acr, label) in ACRONYMS {
        if contains_word(&combined, acr) {
            return Some(format!("ASN registered to {label}"));
        }
    }

    None
}

fn find_explicit_seizure_marker_in_text(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    const EXPLICIT: &[(&str, &str)] = &[
        ("fiod-seized", "FIOD-SEIZED"),
        ("seized", "SEIZED"),
        ("confiscated", "CONFISCATED"),
        ("takedown", "TAKEDOWN"),
        ("sinkhole", "SINKHOLE"),
        ("forfeiture", "FORFEITURE"),
    ];
    for &(needle, tag) in EXPLICIT {
        if lower.contains(needle) {
            return Some(tag);
        }
    }
    None
}

fn find_agency_marker_in_identifier(text: &str) -> Option<&'static str> {
    if let Some(tag) = find_explicit_seizure_marker_in_text(text) {
        return Some(tag);
    }
    let lower = text.to_lowercase();
    const AGENCY_MARKERS: &[(&str, &str)] = &[
        ("fiscale inlichtingen", "FIOD"),
        ("europol", "EUROPOL"),
        ("bundeskriminalamt", "BKA"),
        ("federal bureau of investigation", "FBI"),
        ("department of justice", "DOJ"),
        ("national crime agency", "NCA"),
        ("shadowserver", "SHADOWSERVER"),
    ];
    for &(needle, tag) in AGENCY_MARKERS {
        if lower.contains(needle) {
            return Some(tag);
        }
    }
    if contains_word(&lower, "fiod") {
        return Some("FIOD");
    }
    if contains_word(&lower, "politie") {
        return Some("POLITIE");
    }
    None
}

fn truncate_snippet(s: &str, max_chars: usize) -> String {
    let trimmed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.chars().count() <= max_chars {
        trimmed
    } else {
        let cut: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{cut}…")
    }
}

fn collect_rdap_strings(val: &Value, prefix: &str, out: &mut Vec<(String, String)>, depth: usize) {
    if depth > 6 {
        return;
    }
    let Some(obj) = val.as_object() else {
        return;
    };

    for key in ["handle", "name", "type"] {
        if let Some(s) = obj.get(key).and_then(Value::as_str)
            && !s.trim().is_empty()
        {
            out.push((format!("{prefix}{key}"), s.to_string()));
        }
    }

    if let Some(arr) = obj.get("status").and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item.as_str()
                && !s.trim().is_empty()
            {
                out.push((format!("{prefix}status"), s.to_string()));
            }
        }
    }

    for section in ["remarks", "notices"] {
        if let Some(arr) = obj.get(section).and_then(Value::as_array) {
            for item in arr {
                if let Some(title) = item.get("title").and_then(Value::as_str)
                    && !title.trim().is_empty()
                {
                    out.push((format!("{prefix}{section}.title"), title.to_string()));
                }
                if let Some(descs) = item.get("description").and_then(Value::as_array) {
                    for d in descs {
                        if let Some(s) = d.as_str()
                            && !s.trim().is_empty()
                        {
                            out.push((format!("{prefix}{section}"), s.to_string()));
                        }
                    }
                }
            }
        }
    }

    // Parse RFC 9083 jCard / vcardArray: ["vcard", [["fn", {}, "text", "Org Name"], ...]]
    if let Some(vcard) = obj.get("vcardArray").and_then(Value::as_array)
        && let Some(props) = vcard.get(1).and_then(Value::as_array)
    {
        for prop in props {
            if let Some(fields) = prop.as_array()
                && let Some(prop_name) = fields.first().and_then(Value::as_str)
                && matches!(prop_name, "fn" | "org" | "email" | "note")
                && let Some(val_str) = fields.get(3).and_then(Value::as_str)
                && !val_str.trim().is_empty()
            {
                out.push((format!("{prefix}vcard.{prop_name}"), val_str.to_string()));
            }
        }
    }

    if let Some(entities) = obj.get("entities").and_then(Value::as_array) {
        for ent in entities {
            collect_rdap_strings(ent, &format!("{prefix}entity."), out, depth + 1);
        }
    }
}

/// Inspects an RFC 9083 RDAP JSON document for law-enforcement seizure / sinkhole markers.
/// Free-text `remarks`/`notices` only match explicit seizure words (`SEIZED`, `SINKHOLE`,
/// `TAKEDOWN`, `CONFISCATED`, `FORFEITURE`) so ISP abuse/subpoena footers ("for law enforcement
/// requests..." / "for subpoena or court order...") never false-match. Structured identifiers
/// (`handle`, `name`, `vcard.fn`, `vcard.org`) also match known law-enforcement agency names.
pub fn extract_rdap_seizure_evidence(doc: &Value, subject: &str) -> Vec<String> {
    extract_rdap_evidence_with(doc, subject, false)
}

/// Strict RDAP extractor requiring explicit seizure/sinkhole keywords (`SEIZED`, `SINKHOLE`,
/// `TAKEDOWN`, `CONFISCATED`, `FORFEITURE`) — used during startup backfill so normal
/// police/government office IP allocations are never flagged.
pub fn extract_explicit_rdap_seizure_evidence(doc: &Value, subject: &str) -> Vec<String> {
    extract_rdap_evidence_with(doc, subject, true)
}

fn is_identifier_field(field: &str) -> bool {
    field == "handle"
        || field == "name"
        || field.ends_with(".handle")
        || field.ends_with(".name")
        || field.ends_with(".vcard.fn")
        || field.ends_with(".vcard.org")
}

fn extract_rdap_evidence_with(doc: &Value, subject: &str, explicit_only: bool) -> Vec<String> {
    let mut fields = Vec::new();
    collect_rdap_strings(doc, "", &mut fields, 0);

    let mut evidence = Vec::new();
    let mut seen_snippets = BTreeSet::new();
    for (field, text) in fields {
        let hit = if !explicit_only && is_identifier_field(&field) {
            find_agency_marker_in_identifier(&text)
        } else {
            find_explicit_seizure_marker_in_text(&text)
        };
        if let Some(tag) = hit {
            let snippet = truncate_snippet(&text, 100);
            let dedup_key = format!("{tag}:{}", snippet.to_lowercase());
            if seen_snippets.insert(dedup_key) {
                evidence.push(format!("RDAP {subject} ({field}): {snippet}"));
                if evidence.len() >= 6 {
                    break;
                }
            }
        }
    }
    evidence
}

struct RdapCacheEntry {
    checked_ts: i64,
    evidence: Vec<String>,
}

async fn query_rdap_endpoint(
    client: &reqwest::Client,
    cache: &mut HashMap<String, RdapCacheEntry>,
    url: &str,
    subject: &str,
    bypass_neg_cache: bool,
    now: i64,
) -> Option<Vec<String>> {
    if let Some(entry) = cache.get(url) {
        let ttl = if entry.evidence.is_empty() {
            if bypass_neg_cache {
                0
            } else {
                RDAP_NEG_CACHE_SECS
            }
        } else {
            RDAP_POS_CACHE_SECS
        };
        if ttl > 0 && now - entry.checked_ts < ttl {
            return Some(entry.evidence.clone());
        }
    }

    let resp = match client
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "application/rdap+json, application/json",
        )
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("[Seizure] RDAP {url} returned HTTP {}", r.status());
            return None;
        }
        Err(e) => {
            debug!("[Seizure] RDAP {url} request failed: {e}");
            return None;
        }
    };

    let doc: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            debug!("[Seizure] RDAP {url} JSON parse failed: {e}");
            return None;
        }
    };

    let evidence = extract_rdap_seizure_evidence(&doc, subject);
    cache.insert(
        url.to_string(),
        RdapCacheEntry {
            checked_ts: now,
            evidence: evidence.clone(),
        },
    );
    Some(evidence)
}

async fn enrich_candidate_via_rdap(
    client: &reqwest::Client,
    cache: &mut HashMap<String, RdapCacheEntry>,
    cand: &mut TakeoverCandidate,
    bypass_neg_cache: bool,
) -> bool {
    let now = Utc::now().timestamp();
    let mut queries: Vec<(String, String)> = Vec::new();
    for old_asn in cand.top_old_asns(2) {
        queries.push((
            format!("https://rdap.org/autnum/{old_asn}"),
            format!("AS{old_asn}"),
        ));
    }
    queries.push((
        format!("https://rdap.org/autnum/{}", cand.new_asn),
        format!("AS{}", cand.new_asn),
    ));
    if let Some(ip) = cand.sample_ip_for_rdap() {
        queries.push((format!("https://rdap.org/ip/{ip}"), ip));
    }

    let mut found_rdap = false;
    let mut new_urls = Vec::new();
    for (url, subject) in queries {
        if let Some(hits) =
            query_rdap_endpoint(client, cache, &url, &subject, bypass_neg_cache, now).await
            && !hits.is_empty()
        {
            found_rdap = true;
            new_urls.push(url);
            for h in hits {
                if !cand.evidence.contains(&h) && cand.evidence.len() < 10 {
                    cand.evidence.push(h);
                }
            }
        }
    }

    for u in new_urls {
        if !cand.rdap_urls.contains(&u) {
            cand.rdap_urls.push(u);
        }
    }
    cand.rdap_checked = true;
    cand.rdap_checked_ts = now;
    if found_rdap {
        cand.confirmed = true;
        cand.confidence = "rdap_confirmed".to_string();
    }
    found_rdap
}

pub fn enrich_seized_asn_percentages(record: &mut SeizureRecord, db: &Db) {
    for info in &mut record.seized_asns {
        let (remaining_prefixes, remaining_ips) = db.get_asn_prefix_and_ip_totals(info.asn);
        let total_ips = info.ipv4_ips.saturating_add(remaining_ips);
        let total_prefixes = info.prefix_count.saturating_add(remaining_prefixes);
        info.total_ipv4_ips = total_ips;
        info.total_prefixes = total_prefixes;
        info.seized_pct = if total_prefixes > 0 {
            ((info.prefix_count as f64 / total_prefixes as f64) * 100.0).clamp(0.0, 100.0) as f32
        } else {
            100.0
        };
    }
    record.seized_asns.sort_by(|a, b| {
        b.prefix_count
            .cmp(&a.prefix_count)
            .then_with(|| b.ipv4_ips.cmp(&a.ipv4_ips))
            .then_with(|| a.asn.cmp(&b.asn))
    });
}

fn persist_and_cache(mut record: SeizureRecord, db: &Db, cache: &Arc<RwLock<Vec<SeizureRecord>>>) {
    enrich_seized_asn_percentages(&mut record, db);
    db.upsert_seizure(&record);
    let mut list = cache.write();
    if let Some(existing) = list.iter_mut().find(|r| r.id == record.id) {
        *existing = record;
    } else {
        list.push(record);
    }
    list.sort_by_key(|a| std::cmp::Reverse(a.last_seen_ts));
    let cutoff = Utc::now().timestamp() - SEIZURE_RETENTION_SECS;
    list.retain(|r| r.last_seen_ts >= cutoff);
    if list.len() > 100 {
        list.truncate(100);
    }
}

/// Returns true if a historical BGP prefix from RIPEstat is a plausible routed allocation
/// rather than a bogus mega-aggregate leak (such as `160.0.0.0/3` or `2800::/6`).
fn is_plausible_history_prefix(net: IpNet) -> bool {
    match net {
        IpNet::V4(v4) => (12..=24).contains(&v4.prefix_len()),
        IpNet::V6(v6) => (24..=48).contains(&v6.prefix_len()),
    }
}

/// Returns true if a held agency prefix and a victim ASN's historical prefix overlap closely
/// enough to represent aggregation (e.g. victim `/32`s aggregated into agency `/30`) or
/// de-aggregation (e.g. victim `/22` split into agency `/24`s).
fn is_plausible_seizure_overlap(held: IpNet, hist: IpNet) -> bool {
    if held == hist {
        return true;
    }
    match (held, hist) {
        (IpNet::V4(h), IpNet::V4(p)) => {
            if h.contains(&p) {
                p.prefix_len() <= h.prefix_len().saturating_add(8)
            } else if p.contains(&h) {
                p.prefix_len() >= 16 && h.prefix_len() <= p.prefix_len().saturating_add(6)
            } else {
                false
            }
        }
        (IpNet::V6(h), IpNet::V6(p)) => {
            if h.contains(&p) {
                p.prefix_len() <= h.prefix_len().saturating_add(8)
            } else if p.contains(&h) {
                p.prefix_len() >= 28 && h.prefix_len() <= p.prefix_len().saturating_add(6)
            } else {
                false
            }
        }
        _ => false,
    }
}

/// Coarse block key used to spread RIPEstat probe samples across distinct address blocks
/// (IPv4 `/16` or IPv6 `/28`) so smaller seized ASNs are discovered alongside large ones.
fn coarse_block_key(net: IpNet) -> IpNet {
    match net {
        IpNet::V4(v4) => {
            let len = v4.prefix_len().min(16);
            ipnet::Ipv4Net::new(v4.network(), len)
                .map(|n| IpNet::V4(n.trunc()))
                .unwrap_or(net)
        }
        IpNet::V6(v6) => {
            let len = v6.prefix_len().min(28);
            ipnet::Ipv6Net::new(v6.network(), len)
                .map(|n| IpNet::V6(n.trunc()))
                .unwrap_or(net)
        }
    }
}

/// Selects representative unassigned prefixes spread across distinct coarse address blocks.
fn pick_probe_prefixes(
    unassigned: &[(String, IpNet)],
    already_probed: &HashSet<String>,
    max_probes: usize,
) -> Vec<String> {
    let mut picked: Vec<String> = Vec::new();
    let mut seen_blocks: HashSet<IpNet> = HashSet::new();
    let mut leftovers: Vec<&str> = Vec::new();

    for (cidr, net) in unassigned {
        if already_probed.contains(cidr) {
            continue;
        }
        let block = coarse_block_key(*net);
        if seen_blocks.insert(block) {
            picked.push(cidr.clone());
            if picked.len() >= max_probes {
                return picked;
            }
        } else {
            leftovers.push(cidr.as_str());
        }
    }

    if picked.len() < max_probes && !leftovers.is_empty() {
        let need = max_probes - picked.len();
        let step = (leftovers.len() / need).max(1);
        for i in 0..need.min(leftovers.len()) {
            let idx = (i * step).min(leftovers.len() - 1);
            let candidate = leftovers[idx];
            if !picked.iter().any(|p| p == candidate) {
                picked.push(candidate.to_string());
            }
        }
    }

    picked
}

/// Attributes unassigned agency prefixes that match an ASN's historical prefixes, preferring
/// exact CIDR matches before plausible aggregation/de-aggregation overlaps.
fn match_agency_prefixes_to_asn(
    old_asn: u32,
    hist_prefixes: &[String],
    agency_nets: &[(String, IpNet)],
    assigned: &mut HashMap<String, u32>,
) -> u32 {
    let hist_nets: Vec<IpNet> = hist_prefixes
        .iter()
        .filter_map(|p| IpNet::from_str(p).ok())
        .filter(|net| is_plausible_history_prefix(*net))
        .collect();
    if hist_nets.is_empty() {
        return 0;
    }

    let exact_set: HashSet<IpNet> = hist_nets.iter().copied().collect();
    let mut matched = 0u32;

    // Pass 1: exact CIDR matches
    for (cidr, held_net) in agency_nets {
        if !assigned.contains_key(cidr) && exact_set.contains(held_net) {
            assigned.insert(cidr.clone(), old_asn);
            matched = matched.saturating_add(1);
        }
    }

    // Pass 2: plausible aggregation / de-aggregation overlaps
    for (cidr, held_net) in agency_nets {
        if assigned.contains_key(cidr) {
            continue;
        }
        if hist_nets
            .iter()
            .any(|hist_net| is_plausible_seizure_overlap(*held_net, *hist_net))
        {
            assigned.insert(cidr.clone(), old_asn);
            matched = matched.saturating_add(1);
        }
    }

    matched
}

/// Extracts the most recent pre-seizure origin ASN (excluding `agency_asn`) from a RIPEstat
/// `routing-history` JSON response for a prefix, ignoring bogus mega-aggregate routes.
fn extract_latest_former_origin_from_ripestat(doc: &Value, agency_asn: u32) -> Option<u32> {
    let by_origin = doc.pointer("/data/by_origin")?.as_array()?;
    let mut best: Option<(u32, &str)> = None;
    for entry in by_origin {
        let Some(origin) = entry
            .get("origin")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .and_then(|n| u32::try_from(n).ok())
        else {
            continue;
        };
        if origin == 0 || origin == agency_asn {
            continue;
        }
        let Some(prefixes) = entry.get("prefixes").and_then(Value::as_array) else {
            continue;
        };
        let mut latest_end = "";
        for p in prefixes {
            if let Some(pfx_str) = p.get("prefix").and_then(Value::as_str)
                && let Ok(net) = IpNet::from_str(pfx_str.trim())
                && !is_plausible_history_prefix(net)
            {
                continue;
            }
            if let Some(timelines) = p.get("timelines").and_then(Value::as_array) {
                for tl in timelines {
                    if let Some(end) = tl.get("endtime").and_then(Value::as_str)
                        && end > latest_end
                    {
                        latest_end = end;
                    }
                }
            }
        }
        if !latest_end.is_empty() && best.map(|(_, prev)| latest_end > prev).unwrap_or(true) {
            best = Some((origin, latest_end));
        }
    }
    best.map(|(asn, _)| asn)
}

/// Extracts all distinct plausible prefixes announced by an ASN from a RIPEstat `routing-history` response.
fn extract_asn_prefixes_from_ripestat(doc: &Value) -> Vec<String> {
    let mut prefixes = BTreeSet::new();
    let Some(by_origin) = doc.pointer("/data/by_origin").and_then(Value::as_array) else {
        return Vec::new();
    };
    for entry in by_origin {
        if let Some(list) = entry.get("prefixes").and_then(Value::as_array) {
            for item in list {
                if let Some(pfx) = item.get("prefix").and_then(Value::as_str) {
                    let trimmed = pfx.trim();
                    if !trimmed.is_empty()
                        && IpNet::from_str(trimmed)
                            .map(is_plausible_history_prefix)
                            .unwrap_or(false)
                    {
                        prefixes.insert(trimmed.to_string());
                    }
                }
            }
        }
    }
    prefixes.into_iter().collect()
}

/// Parses a RIPEstat UTC timestamp string (`"2026-12-14T16:00:00"` or RFC3339) into Unix seconds.
fn parse_ripestat_utc_ts(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp());
    }
    chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S")
        .ok()
        .map(|ndt| ndt.and_utc().timestamp())
}

/// Extracts `prefix -> earliest_agency_announced_unix_ts` from a RIPEstat `routing-history`
/// response for `agency_asn`.
fn extract_agency_prefix_start_timestamps(doc: &Value, agency_asn: u32) -> HashMap<String, i64> {
    let mut out = HashMap::new();
    let Some(by_origin) = doc.pointer("/data/by_origin").and_then(Value::as_array) else {
        return out;
    };
    for entry in by_origin {
        let origin = entry
            .get("origin")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or(0);
        if origin != agency_asn {
            continue;
        }
        let Some(prefixes) = entry.get("prefixes").and_then(Value::as_array) else {
            continue;
        };
        for item in prefixes {
            let Some(pfx) = item.get("prefix").and_then(Value::as_str).map(str::trim) else {
                continue;
            };
            if pfx.is_empty() {
                continue;
            }
            let Some(timelines) = item.get("timelines").and_then(Value::as_array) else {
                continue;
            };
            let mut earliest: Option<i64> = None;
            for tl in timelines {
                if let Some(ts) = tl
                    .get("starttime")
                    .and_then(Value::as_str)
                    .and_then(parse_ripestat_utc_ts)
                {
                    earliest = Some(earliest.map_or(ts, |prev| prev.min(ts)));
                }
            }
            if let Some(ts) = earliest {
                out.entry(pfx.to_string())
                    .and_modify(|prev: &mut i64| *prev = (*prev).min(ts))
                    .or_insert(ts);
            }
        }
    }
    out
}

/// Returns the representative seizure timestamp for a set of prefix takeover timestamps:
/// the earliest timestamp on the most common UTC takeover day (so 1-2 older agency management
/// prefixes never skew a coordinated bulk takeover date).
fn modal_seizure_timestamp(timestamps: &[i64]) -> i64 {
    let mut by_day: HashMap<i64, (usize, i64)> = HashMap::new();
    for &ts in timestamps {
        if ts <= 0 {
            continue;
        }
        let day = ts.div_euclid(86_400);
        let entry = by_day.entry(day).or_insert((0, ts));
        entry.0 += 1;
        entry.1 = entry.1.min(ts);
    }
    by_day
        .into_iter()
        .max_by(|(day_a, (cnt_a, _)), (day_b, (cnt_b, _))| {
            cnt_a.cmp(cnt_b).then_with(|| day_a.cmp(day_b))
        })
        .map(|(_, (_, earliest_ts))| earliest_ts)
        .unwrap_or(0)
}

/// Fetches accurate BGP takeover timestamps (`prefix -> unix_ts`) for prefixes announced by
/// `agency_asn` using a two-step RIPEstat `routing-history` query:
/// 1. Broad 3-year lookup to identify takeover wave dates for all prefixes.
/// 2. Zoomed 28-day window around the top 3 wave dates so RIPEstat drops from multi-day
///    buckets down to 8-hour precision.
async fn fetch_agency_seizure_timestamps(
    client: &reqwest::Client,
    agency_asn: u32,
    now: i64,
) -> HashMap<String, i64> {
    let start_ts = now.saturating_sub(3 * 365 * 86_400);
    let starttime = chrono::DateTime::from_timestamp(start_ts, 0)
        .map(|dt| dt.format("%Y-%m-%dT00:00:00Z").to_string())
        .unwrap_or_else(|| "2023-01-01T00:00:00Z".to_string());
    let broad_url = format!(
        "https://stat.ripe.net/data/routing-history/data.json?resource=AS{agency_asn}&starttime={starttime}"
    );
    let Ok(resp) = client
        .get(&broad_url)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (BGP seizure timing)")
        .send()
        .await
    else {
        return HashMap::new();
    };
    if !resp.status().is_success() {
        return HashMap::new();
    }
    let Ok(broad_doc) = resp.json::<Value>().await else {
        return HashMap::new();
    };

    let mut result = extract_agency_prefix_start_timestamps(&broad_doc, agency_asn);
    if result.is_empty() {
        return result;
    }

    // Group coarse start dates into waves and zoom into the top 3 waves for 8-hour precision.
    let mut wave_counts: HashMap<i64, usize> = HashMap::new();
    for &ts in result.values() {
        let day = ts.div_euclid(86_400);
        *wave_counts.entry(day).or_insert(0) += 1;
    }
    let mut top_waves: Vec<(i64, usize)> = wave_counts.into_iter().collect();
    top_waves.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    top_waves.truncate(3);

    for (wave_day, _) in top_waves {
        let wave_ts = wave_day * 86_400;
        let win_start = wave_ts.saturating_sub(14 * 86_400);
        let win_end = (wave_ts + 14 * 86_400).min(now);
        if win_end <= win_start {
            continue;
        }
        let Some(ws_str) = chrono::DateTime::from_timestamp(win_start, 0)
            .map(|dt| dt.format("%Y-%m-%dT00:00:00Z").to_string())
        else {
            continue;
        };
        let Some(we_str) = chrono::DateTime::from_timestamp(win_end, 0)
            .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        else {
            continue;
        };
        let zoom_url = format!(
            "https://stat.ripe.net/data/routing-history/data.json?resource=AS{agency_asn}&starttime={ws_str}&endtime={we_str}"
        );
        if let Ok(zresp) = client
            .get(&zoom_url)
            .header("User-Agent", "livemap.kmcd.dev/1.0 (BGP seizure timing)")
            .send()
            .await
            && zresp.status().is_success()
            && let Ok(zdoc) = zresp.json::<Value>().await
        {
            let zoomed = extract_agency_prefix_start_timestamps(&zdoc, agency_asn);
            for (pfx, zts) in zoomed {
                // Only refine prefixes that actually began inside this zoomed window
                // (strictly after `win_start`, not already active before the window).
                if zts > win_start {
                    result.insert(pfx, zts);
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    result
}

/// Recovers former (pre-seizure) origin ASNs via RIPEstat `routing-history` when local
/// `prefix_state` only saw the agency ASN (for example, seizures that began before collector start).
///
/// Uses coarse-block iterative probing plus plausible subnet/supernet overlap matching so
/// aggregated IPv6 blocks and smaller victim ASNs are attributed cleanly.
async fn recover_former_asns_via_ripestat(
    client: &reqwest::Client,
    agency_asn: u32,
    rows: &[(String, i64, String)],
    initial_assigned: &HashMap<String, u32>,
    now: i64,
) -> HashMap<String, u32> {
    let mut assigned = initial_assigned.clone();
    if rows.is_empty() {
        return assigned;
    }

    let agency_nets: Vec<(String, IpNet)> = rows
        .iter()
        .filter_map(|(p, _, _)| IpNet::from_str(p).ok().map(|net| (p.clone(), net)))
        .collect();
    if agency_nets.is_empty() {
        return assigned;
    }

    // 3-year lookback catches blocks that sat unrouted for >24 months before seizure
    let start_ts = now.saturating_sub(3 * 365 * 86_400);
    let starttime = chrono::DateTime::from_timestamp(start_ts, 0)
        .map(|dt| dt.format("%Y-%m-%dT00:00:00Z").to_string())
        .unwrap_or_else(|| "2023-01-01T00:00:00Z".to_string());

    let mut queried_asns: HashSet<u32> = HashSet::new();
    let mut pending_asns: Vec<u32> = assigned
        .values()
        .copied()
        .filter(|&a| a != 0 && a != agency_asn)
        .collect();
    pending_asns.sort_unstable();
    pending_asns.dedup();

    let mut probed_prefixes: HashSet<String> = HashSet::new();
    let max_total_probes = 24usize;
    let max_total_asns = 15usize;

    for _round in 0..4 {
        // 1. Expand any newly discovered (or pre-seeded) victim ASNs against all unassigned prefixes
        while let Some(old_asn) = pending_asns.pop() {
            if queried_asns.len() >= max_total_asns || !queried_asns.insert(old_asn) {
                continue;
            }
            let url = format!(
                "https://stat.ripe.net/data/routing-history/data.json?resource=AS{old_asn}&starttime={starttime}"
            );
            if let Ok(resp) = client.get(&url).send().await
                && resp.status().is_success()
                && let Ok(doc) = resp.json::<Value>().await
            {
                let hist_prefixes = extract_asn_prefixes_from_ripestat(&doc);
                match_agency_prefixes_to_asn(old_asn, &hist_prefixes, &agency_nets, &mut assigned);
            }
        }

        let unassigned: Vec<(String, IpNet)> = agency_nets
            .iter()
            .filter(|(cidr, _)| !assigned.contains_key(cidr))
            .cloned()
            .collect();
        if unassigned.is_empty()
            || probed_prefixes.len() >= max_total_probes
            || queried_asns.len() >= max_total_asns
        {
            break;
        }

        // 2. Sample unassigned prefixes spread across distinct coarse address blocks
        let remaining_budget = max_total_probes - probed_prefixes.len();
        let probes = pick_probe_prefixes(&unassigned, &probed_prefixes, remaining_budget.min(8));
        if probes.is_empty() {
            break;
        }

        let mut found_any_asn = false;
        for pfx in probes {
            probed_prefixes.insert(pfx.clone());
            let url = format!(
                "https://stat.ripe.net/data/routing-history/data.json?resource={pfx}&starttime={starttime}"
            );
            if let Ok(resp) = client.get(&url).send().await
                && resp.status().is_success()
                && let Ok(doc) = resp.json::<Value>().await
                && let Some(old_asn) = extract_latest_former_origin_from_ripestat(&doc, agency_asn)
            {
                // Always attribute the probed prefix directly even if the ASN query later fails
                assigned.entry(pfx).or_insert(old_asn);
                if !queried_asns.contains(&old_asn) && !pending_asns.contains(&old_asn) {
                    pending_asns.push(old_asn);
                    found_any_asn = true;
                }
            }
        }

        if !found_any_asn && pending_asns.is_empty() {
            break;
        }
    }

    assigned
}

/// Returns true when an RDAP IP response has no explicit seizure/sinkhole markers
/// (for example an agency's own `ASSIGNED PI` management block like `NL-FIOD`).
fn is_agency_infrastructure_rdap(doc: &Value, ip: &str) -> bool {
    extract_explicit_rdap_seizure_evidence(doc, ip).is_empty()
}

async fn startup_scan_active_agency_asns(
    client: &reqwest::Client,
    db: &Arc<Db>,
    classifier: &Arc<Classifier>,
    seizure_cache: &Arc<RwLock<Vec<SeizureRecord>>>,
) {
    // Wait up to 2 minutes for bgpkit asinfo to finish loading so AS names/orgs are populated
    for _ in 0..40 {
        if classifier.bgpkit.read().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    if classifier.bgpkit.read().is_none() {
        info!("[Seizure] Skipping startup backfill scan: bgpkit asinfo not loaded yet");
        return;
    }

    let db_for_scan = db.clone();
    let active_asns = tokio::task::spawn_blocking(move || {
        db_for_scan.get_active_asns_with_min_prefixes(AGENCY_TAKEOVER_MIN_PREFIXES)
    })
    .await
    .unwrap_or_default();

    let mut agency_candidates: Vec<(u32, String, String, String)> = Vec::new();
    for (asn, _cnt) in active_asns {
        let name = classifier.get_as_name(asn).unwrap_or_default();
        let org = classifier.get_as_org(asn).unwrap_or_default();
        if let Some(ev) = match_law_enforcement_org(&name, &org) {
            agency_candidates.push((asn, name, org, ev));
        }
    }

    let mut confirmed = 0usize;
    let now = Utc::now().timestamp();

    for (asn, name, org, agency_ev) in &agency_candidates {
        let db_for_pfx = db.clone();
        let asn_val = *asn;
        let rows = tokio::task::spawn_blocking(move || db_for_pfx.get_prefixes_for_asn(asn_val))
            .await
            .unwrap_or_default();
        if rows.len() < AGENCY_TAKEOVER_MIN_PREFIXES {
            continue;
        }

        // Pick up to 3 sample IPv4 prefixes (falling back to IPv6) spaced across the list
        // so one management block never hides dozens of seized blocks.
        let v4_ips: Vec<String> = rows
            .iter()
            .filter_map(|(p, _, _)| {
                let net = IpNet::from_str(p).ok()?;
                match net {
                    IpNet::V4(v4) => Some(v4.network().to_string()),
                    IpNet::V6(_) => None,
                }
            })
            .collect();
        let mut sample_ips: Vec<String> = Vec::new();
        if !v4_ips.is_empty() {
            for idx in [0usize, v4_ips.len() / 2, v4_ips.len().saturating_sub(1)] {
                let ip = &v4_ips[idx];
                if !sample_ips.contains(ip) {
                    sample_ips.push(ip.clone());
                }
            }
        } else if let Some((p, _, _)) = rows.first()
            && let Ok(net) = IpNet::from_str(p)
        {
            sample_ips.push(net.network().to_string());
        }

        let mut rdap_evidence: Vec<String> = Vec::new();
        let mut rdap_urls: Vec<String> = Vec::new();
        for ip in sample_ips {
            let url = format!("https://rdap.org/ip/{ip}");
            if let Ok(resp) = client
                .get(&url)
                .header(
                    reqwest::header::ACCEPT,
                    "application/rdap+json, application/json",
                )
                .send()
                .await
                && resp.status().is_success()
                && let Ok(doc) = resp.json::<Value>().await
            {
                let hits = extract_explicit_rdap_seizure_evidence(&doc, &ip);
                if !hits.is_empty() {
                    rdap_urls.push(url);
                    for h in hits {
                        if !rdap_evidence.contains(&h) && rdap_evidence.len() < 8 {
                            rdap_evidence.push(h);
                        }
                    }
                    break;
                }
            }
        }

        // Reuse existing RDAP confirmation if already persisted (e.g., if rdap.org momentarily throttles)
        let existing_for_asn = seizure_cache
            .read()
            .iter()
            .find(|r| r.agency_asn == *asn)
            .cloned();

        if rdap_evidence.is_empty() {
            if let Some(ref prev) = existing_for_asn
                && prev.confidence == "rdap_confirmed"
                && !prev.evidence.is_empty()
            {
                rdap_evidence = prev
                    .evidence
                    .iter()
                    .filter(|e| e.starts_with("RDAP "))
                    .cloned()
                    .collect();
                rdap_urls = prev.rdap_urls.clone();
            }
        }

        if rdap_evidence.is_empty() {
            debug!(
                "[Seizure] Startup scan skipped AS{asn} ({name}): no explicit RDAP seizure markers on sample prefixes"
            );
            continue;
        }

        // Build full SeizureRecord from prefix_state rows
        let mut ipv4_ips: u64 = 0;
        let mut ipv6_prefixes: u32 = 0;
        let mut countries: BTreeSet<String> = BTreeSet::new();
        let mut locations_map: HashMap<(String, String), SeizedLocation> = HashMap::new();
        let mut old_asns: HashMap<u32, (u32, u64)> = HashMap::new();
        let mut first_ts = i64::MAX;
        let mut last_ts = 0i64;
        let mut sample_prefixes: Vec<String> = Vec::new();
        let mut seized_prefixes: Vec<SeizedPrefix> = Vec::new();

        for (prefix, ts, state_json) in &rows {
            let mut pfx_v4_ips = 0u64;
            if let Ok(net) = IpNet::from_str(prefix) {
                match net {
                    IpNet::V4(v4) => {
                        let shift = 32u32.saturating_sub(v4.prefix_len() as u32);
                        if shift < 64 {
                            pfx_v4_ips = 1u64 << shift;
                            ipv4_ips = ipv4_ips.saturating_add(pfx_v4_ips);
                        }
                    }
                    IpNet::V6(_) => ipv6_prefixes = ipv6_prefixes.saturating_add(1),
                }
            }
            if sample_prefixes.len() < 10 {
                sample_prefixes.push(prefix.clone());
            }
            if *ts > 0 {
                last_ts = last_ts.max(*ts);
                first_ts = first_ts.min(*ts);
            }
            let mut row_cc = String::new();
            let mut row_city = String::new();
            let mut prev_asn: Option<u32> = None;
            if let Ok(st) = serde_json::from_str::<Value>(state_json) {
                if let Some(st_start) = st.get("start_time_ts").and_then(Value::as_i64)
                    && st_start > 0
                {
                    first_ts = first_ts.min(st_start);
                }
                row_cc = st
                    .get("country")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                row_city = st
                    .get("city")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if !row_cc.is_empty() {
                    countries.insert(row_cc.clone());
                }
                let lat = st.get("lat").and_then(Value::as_f64).unwrap_or(0.0) as f32;
                let lon = st.get("lon").and_then(Value::as_f64).unwrap_or(0.0) as f32;
                if lat != 0.0 || lon != 0.0 {
                    let loc = locations_map
                        .entry((row_city.clone(), row_cc.clone()))
                        .or_insert_with(|| SeizedLocation {
                            city: row_city.clone(),
                            country: row_cc.clone(),
                            lat,
                            lon,
                            prefix_count: 0,
                        });
                    loc.prefix_count = loc.prefix_count.saturating_add(1);
                }
                for key in ["historical_origin_asn", "victim_asn"] {
                    if let Some(old) = st.get(key).and_then(Value::as_u64) {
                        let old = old as u32;
                        if old != 0 && old != *asn {
                            prev_asn = Some(old);
                            break;
                        }
                    }
                }
                if prev_asn.is_none()
                    && let Some(ko) = st.get("known_origins").and_then(Value::as_object)
                {
                    let mut best: Option<(u32, i64)> = None;
                    for (k, v) in ko {
                        if let Ok(old) = k.parse::<u32>()
                            && old != 0
                            && old != *asn
                        {
                            let last_seen = v
                                .as_array()
                                .and_then(|arr| arr.get(1))
                                .and_then(Value::as_i64)
                                .unwrap_or(0);
                            if best.map(|(_, ts)| last_seen > ts).unwrap_or(true) {
                                best = Some((old, last_seen));
                            }
                        }
                    }
                    prev_asn = best.map(|(old, _)| old);
                }
                if let Some(old) = prev_asn {
                    let entry = old_asns.entry(old).or_insert((0, 0));
                    entry.0 = entry.0.saturating_add(1);
                    entry.1 = entry.1.saturating_add(pfx_v4_ips);
                }
            }
            if seized_prefixes.len() < 250 {
                seized_prefixes.push(SeizedPrefix {
                    cidr: prefix.clone(),
                    country: row_cc,
                    city: row_city,
                    former_asn: prev_asn.unwrap_or(0),
                    seized_at_ts: 0,
                });
            }
        }
        if first_ts == i64::MAX {
            first_ts = now;
        }
        if last_ts == 0 {
            last_ts = now;
        }

        // Seed prefix -> former_asn and prefix -> seized_at_ts from local observations + cached record
        let mut prefix_to_asn: HashMap<String, u32> = HashMap::new();
        let mut prefix_to_seized_ts: HashMap<String, i64> = HashMap::new();
        for p in &seized_prefixes {
            if p.former_asn != 0 && p.former_asn != *asn {
                prefix_to_asn.insert(p.cidr.clone(), p.former_asn);
            }
        }
        if let Some(ref prev) = existing_for_asn {
            for p in &prev.prefixes {
                if p.former_asn != 0 && p.former_asn != *asn {
                    prefix_to_asn.entry(p.cidr.clone()).or_insert(p.former_asn);
                }
                if p.seized_at_ts > 0 {
                    prefix_to_seized_ts
                        .entry(p.cidr.clone())
                        .or_insert(p.seized_at_ts);
                }
            }
        }

        let has_undated = seized_prefixes
            .iter()
            .any(|p| !prefix_to_seized_ts.contains_key(&p.cidr));
        if has_undated {
            let fetched_ts = fetch_agency_seizure_timestamps(client, *asn, now).await;
            if !fetched_ts.is_empty() {
                info!(
                    "[Seizure] RIPEstat resolved BGP takeover timestamps for {}/{} prefixes of AS{} ({})",
                    fetched_ts.len(),
                    rows.len(),
                    asn,
                    name
                );
                for (cidr, ts) in fetched_ts {
                    if ts > 0 {
                        prefix_to_seized_ts.insert(cidr, ts);
                    }
                }
            }
        }

        let has_unattributed = rows
            .iter()
            .any(|(cidr, _, _)| !prefix_to_asn.contains_key(cidr));
        if has_unattributed {
            let before = prefix_to_asn.len();
            prefix_to_asn =
                recover_former_asns_via_ripestat(client, *asn, &rows, &prefix_to_asn, now).await;
            let gained = prefix_to_asn.len().saturating_sub(before);
            if gained > 0 {
                info!(
                    "[Seizure] RIPEstat attributed {} additional prefix(es) ({}/{}) for AS{} ({})",
                    gained,
                    prefix_to_asn.len(),
                    rows.len(),
                    asn,
                    name
                );
            }
        }

        // Exclude agency-owned infrastructure prefixes (no prior origin ASN AND RDAP lacks any
        // explicit seizure marker, e.g. FIOD's own `NL-FIOD` ASSIGNED PI management prefix).
        let mut excluded_infra: HashSet<String> = HashSet::new();
        let unattributed_cidrs: Vec<String> = rows
            .iter()
            .map(|(cidr, _, _)| cidr.clone())
            .filter(|cidr| !prefix_to_asn.contains_key(cidr))
            .take(8)
            .collect();
        for cidr in unattributed_cidrs {
            let Ok(net) = IpNet::from_str(&cidr) else {
                continue;
            };
            let ip = net.network().to_string();
            let url = format!("https://rdap.org/ip/{ip}");
            if let Ok(resp) = client
                .get(&url)
                .header("User-Agent", "livemap.kmcd.dev/1.0 (BGP seizure monitor)")
                .header("Accept", "application/rdap+json, application/json")
                .send()
                .await
                && resp.status().is_success()
                && let Ok(doc) = resp.json::<Value>().await
                && is_agency_infrastructure_rdap(&doc, &ip)
            {
                let netname = doc.get("name").and_then(Value::as_str).unwrap_or("unknown");
                info!(
                    "[Seizure] Excluding agency infrastructure prefix {cidr} (RDAP name={netname}) from AS{asn}"
                );
                excluded_infra.insert(cidr);
            }
        }

        if !excluded_infra.is_empty() {
            seized_prefixes.retain(|p| !excluded_infra.contains(&p.cidr));
            sample_prefixes.retain(|c| !excluded_infra.contains(c));
            ipv4_ips = 0;
            ipv6_prefixes = 0;
            countries.clear();
            locations_map.clear();
            for (prefix, _, state_json) in &rows {
                if excluded_infra.contains(prefix) {
                    continue;
                }
                if let Ok(net) = IpNet::from_str(prefix) {
                    match net {
                        IpNet::V4(v4) => {
                            let shift = 32u32.saturating_sub(v4.prefix_len() as u32);
                            if shift < 64 {
                                ipv4_ips = ipv4_ips.saturating_add(1u64 << shift);
                            }
                        }
                        IpNet::V6(_) => ipv6_prefixes = ipv6_prefixes.saturating_add(1),
                    }
                }
                if let Ok(st) = serde_json::from_str::<Value>(state_json) {
                    let row_cc = st
                        .get("country")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let row_city = st
                        .get("city")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if !row_cc.is_empty() {
                        countries.insert(row_cc.clone());
                    }
                    let lat = st.get("lat").and_then(Value::as_f64).unwrap_or(0.0) as f32;
                    let lon = st.get("lon").and_then(Value::as_f64).unwrap_or(0.0) as f32;
                    if lat != 0.0 || lon != 0.0 {
                        let loc = locations_map
                            .entry((row_city.clone(), row_cc.clone()))
                            .or_insert_with(|| SeizedLocation {
                                city: row_city,
                                country: row_cc,
                                lat,
                                lon,
                                prefix_count: 0,
                            });
                        loc.prefix_count = loc.prefix_count.saturating_add(1);
                    }
                }
            }
        }

        let effective_prefix_count = rows
            .iter()
            .filter(|(cidr, _, _)| !excluded_infra.contains(cidr))
            .count() as u32;

        let all_dated_ts: Vec<i64> = seized_prefixes
            .iter()
            .filter_map(|p| prefix_to_seized_ts.get(&p.cidr).copied())
            .filter(|&ts| ts > 0)
            .collect();
        let record_seized_ts = {
            let modal = modal_seizure_timestamp(&all_dated_ts);
            if modal > 0 { modal } else { first_ts }
        };

        let mut asn_seized_ts_lists: HashMap<u32, Vec<i64>> = HashMap::new();
        for p in &mut seized_prefixes {
            if p.former_asn == 0
                && let Some(&old) = prefix_to_asn.get(p.cidr.as_str())
            {
                p.former_asn = old;
            }
            if let Some(&ts) = prefix_to_seized_ts.get(p.cidr.as_str())
                && ts > 0
            {
                p.seized_at_ts = ts;
            }
            if p.former_asn != 0 && p.seized_at_ts > 0 {
                asn_seized_ts_lists
                    .entry(p.former_asn)
                    .or_default()
                    .push(p.seized_at_ts);
            }
        }

        // Rebuild per-victim-ASN totals consistently from all attributed prefixes
        let mut final_old_asns: HashMap<u32, (u32, u64)> = HashMap::new();
        for (prefix, _, _) in &rows {
            if let Some(&old) = prefix_to_asn.get(prefix.as_str())
                && old != 0
                && old != *asn
            {
                let ips = match IpNet::from_str(prefix) {
                    Ok(IpNet::V4(v4)) => {
                        let shift = 32u32.saturating_sub(v4.prefix_len() as u32);
                        if shift < 64 { 1u64 << shift } else { 0 }
                    }
                    _ => 0,
                };
                let entry = final_old_asns.entry(old).or_insert((0, 0));
                entry.0 = entry.0.saturating_add(1);
                entry.1 = entry.1.saturating_add(ips);
            }
        }
        if final_old_asns.is_empty() {
            final_old_asns = old_asns;
        }
        let mut seized_asns: Vec<SeizedAsnInfo> = final_old_asns
            .into_iter()
            .map(|(old_asn, (count, ips))| {
                let asn_ts = asn_seized_ts_lists
                    .get(&old_asn)
                    .map(|list| modal_seizure_timestamp(list))
                    .filter(|&ts| ts > 0)
                    .unwrap_or(record_seized_ts);
                SeizedAsnInfo {
                    asn: old_asn,
                    name: classifier.get_as_name(old_asn).unwrap_or_default(),
                    prefix_count: count,
                    ipv4_ips: ips,
                    total_ipv4_ips: ips,
                    total_prefixes: count,
                    seized_pct: 100.0,
                    seized_at_ts: asn_ts,
                }
            })
            .collect();
        if seized_asns.is_empty()
            && let Some(ref prev) = existing_for_asn
            && !prev.seized_asns.is_empty()
        {
            seized_asns = prev.seized_asns.clone();
        }
        seized_asns.sort_by(|a, b| {
            b.prefix_count
                .cmp(&a.prefix_count)
                .then_with(|| b.ipv4_ips.cmp(&a.ipv4_ips))
                .then_with(|| a.asn.cmp(&b.asn))
        });
        seized_prefixes.sort_by(|a, b| a.country.cmp(&b.country).then_with(|| a.cidr.cmp(&b.cidr)));

        let mut locations: Vec<SeizedLocation> = locations_map.into_values().collect();
        locations.sort_by(|a, b| {
            b.prefix_count
                .cmp(&a.prefix_count)
                .then_with(|| a.country.cmp(&b.country))
                .then_with(|| a.city.cmp(&b.city))
        });
        locations.truncate(30);

        let mut evidence = vec![agency_ev.clone()];
        evidence.extend(rdap_evidence);

        let day = chrono::DateTime::from_timestamp(first_ts, 0)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let record = SeizureRecord {
            id: existing_for_asn
                .as_ref()
                .map(|r| r.id.clone())
                .unwrap_or_else(|| format!("seizure:{asn}:{day}")),
            agency_asn: *asn,
            agency_name: name.clone(),
            agency_org: org.clone(),
            agency_country: classifier.get_as_country(*asn).unwrap_or_default(),
            seized_asns,
            prefix_count: effective_prefix_count,
            ipv4_ips,
            ipv6_prefixes,
            countries: countries.into_iter().collect(),
            locations,
            sample_prefixes,
            prefixes: seized_prefixes,
            confidence: "rdap_confirmed".to_string(),
            evidence,
            rdap_urls,
            first_seen_ts: first_ts,
            last_seen_ts: last_ts,
            rdap_checked_ts: now,
            seized_at_ts: record_seized_ts,
        };

        info!(
            "[Seizure] Startup scan RDAP confirmed AS{} ({}) holding {} prefixes ({} IPv4 IPs, {} countries)",
            record.agency_asn,
            record.agency_name,
            record.prefix_count,
            record.ipv4_ips,
            record.countries.len()
        );
        persist_and_cache(record, db, seizure_cache);
        confirmed += 1;
    }

    info!(
        "[Seizure] Startup backfill scan checked {} known-agency ASN(s), confirmed {} active seizure(s)",
        agency_candidates.len(),
        confirmed
    );
}

/// Spawns the background law-enforcement seizure tracker & RDAP enricher.
/// Returns a bounded sender that `Classifier` writes origin takeovers to via `try_send`.
pub fn spawn_seizure_tracker(
    db: Arc<Db>,
    classifier: Arc<Classifier>,
    seizure_cache: Arc<RwLock<Vec<SeizureRecord>>>,
) -> mpsc::Sender<OriginTakeoverSample> {
    let (tx, mut rx) = mpsc::channel::<OriginTakeoverSample>(4096);
    let (retry_tx, mut retry_rx) = mpsc::channel::<u32>(256);

    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("livemap.kmcd.dev/1.0 (BGP seizure research; +https://livemap.kmcd.dev)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        // Kick off one-shot backfill scan for already-active agency seizures in state.db
        {
            let scan_client = client.clone();
            let scan_db = db.clone();
            let scan_cls = classifier.clone();
            let scan_cache = seizure_cache.clone();
            tokio::spawn(async move {
                startup_scan_active_agency_asns(&scan_client, &scan_db, &scan_cls, &scan_cache)
                    .await;
            });
        }

        let mut candidates: HashMap<u32, TakeoverCandidate> = HashMap::new();
        let mut rdap_cache: HashMap<String, RdapCacheEntry> = HashMap::new();
        let mut prune_tick = tokio::time::interval(Duration::from_secs(600));
        prune_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                maybe_sample = rx.recv() => {
                    let Some(sample) = maybe_sample else { break; };
                    let new_asn = sample.new_asn;
                    let now = sample.timestamp;

                    // Start a fresh candidate batch if the previous one is older than 6h
                    if let Some(existing) = candidates.get(&new_asn)
                        && now - existing.last_seen_ts > CANDIDATE_WINDOW_SECS
                    {
                        candidates.remove(&new_asn);
                    }

                    let cand = candidates
                        .entry(new_asn)
                        .or_insert_with(|| TakeoverCandidate::new(&sample));
                    let prev_prefix_count = cand.prefixes.len();
                    cand.ingest(&sample);
                    let cur_prefix_count = cand.prefixes.len();
                    if cur_prefix_count == prev_prefix_count {
                        continue;
                    }

                    let agency_hit = match_law_enforcement_org(&cand.new_as_name, &cand.new_as_org);

                    if let Some(ev) = agency_hit.clone()
                        && cur_prefix_count >= AGENCY_TAKEOVER_MIN_PREFIXES
                    {
                        if !cand.evidence.contains(&ev) {
                            cand.evidence.push(ev);
                        }
                        if !cand.confirmed {
                            cand.confirmed = true;
                            cand.confidence = "agency_asn".to_string();
                        }
                        if !cand.rdap_checked {
                            enrich_candidate_via_rdap(&client, &mut rdap_cache, cand, false).await;
                        }
                        let rec = cand.to_record();
                        info!(
                            "[Seizure] Confirmed ({}) AS{} ({}) taking {} prefixes ({} IPv4 IPs) from {} ASN(s)",
                            rec.confidence,
                            rec.agency_asn,
                            rec.agency_name,
                            rec.prefix_count,
                            rec.ipv4_ips,
                            rec.seized_asns.len()
                        );
                        persist_and_cache(rec, &db, &seizure_cache);
                    } else if cand.confirmed {
                        // Already confirmed seizure — keep updating prefix/IP counts as more blocks arrive
                        let rec = cand.to_record();
                        persist_and_cache(rec, &db, &seizure_cache);
                    } else if cur_prefix_count >= BULK_TAKEOVER_MIN_PREFIXES && !cand.rdap_checked {
                        let found = enrich_candidate_via_rdap(&client, &mut rdap_cache, cand, false).await;
                        if found {
                            let rec = cand.to_record();
                            info!(
                                "[Seizure] RDAP confirmed AS{} ({}) taking {} prefixes ({} IPv4 IPs) from {} ASN(s)",
                                rec.agency_asn,
                                rec.agency_name,
                                rec.prefix_count,
                                rec.ipv4_ips,
                                rec.seized_asns.len()
                            );
                            persist_and_cache(rec, &db, &seizure_cache);
                        } else if !cand.retry_scheduled {
                            info!(
                                "[Seizure] RDAP check for AS{} ({}, {} prefixes from {} ASN(s)): no seizure markers; retry scheduled in 45m",
                                cand.new_asn,
                                cand.new_as_name,
                                cand.prefixes.len(),
                                cand.old_asns.len()
                            );
                            // Race-condition protection: BGP may start before RDAP updates propagate
                            cand.retry_scheduled = true;
                            let rtx = retry_tx.clone();
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_secs(RDAP_RETRY_DELAY_SECS)).await;
                                let _ = rtx.send(new_asn).await;
                            });
                        }
                    }
                }
                maybe_retry_asn = retry_rx.recv() => {
                    let Some(asn) = maybe_retry_asn else { continue; };
                    if let Some(cand) = candidates.get_mut(&asn)
                        && !cand.confirmed
                        && cand.prefixes.len() >= BULK_TAKEOVER_MIN_PREFIXES
                    {
                        let found = enrich_candidate_via_rdap(&client, &mut rdap_cache, cand, true).await;
                        if found {
                            let rec = cand.to_record();
                            info!(
                                "[Seizure] Delayed RDAP retry confirmed AS{} ({}) taking {} prefixes ({} IPv4 IPs)",
                                rec.agency_asn,
                                rec.agency_name,
                                rec.prefix_count,
                                rec.ipv4_ips
                            );
                            persist_and_cache(rec, &db, &seizure_cache);
                        } else {
                            info!(
                                "[Seizure] Delayed RDAP retry for AS{} ({}, {} prefixes): no seizure markers",
                                cand.new_asn,
                                cand.new_as_name,
                                cand.prefixes.len()
                            );
                        }
                    }
                }
                _ = prune_tick.tick() => {
                    let cutoff = Utc::now().timestamp() - CANDIDATE_WINDOW_SECS;
                    candidates.retain(|_, c| c.last_seen_ts >= cutoff || c.retry_scheduled);
                    let rdap_cutoff = Utc::now().timestamp() - RDAP_POS_CACHE_SECS;
                    rdap_cache.retain(|_, e| e.checked_ts >= rdap_cutoff);
                }
            }
        }
    });

    tx
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::str::FromStr;

    #[test]
    fn matches_law_enforcement_agencies_without_substring_false_positives() {
        assert!(
            match_law_enforcement_org("Fiscale Inlichtingen en Opsporingsdienst (FIOD)", "")
                .is_some()
        );
        assert!(match_law_enforcement_org("Shadowserver Foundation", "").is_some());
        assert!(match_law_enforcement_org("FBI Cyber Division", "").is_some());

        // Normal ISPs must NOT falsely match acronyms like "fbi" or "bka"
        assert_eq!(
            match_law_enforcement_org("Globalfiber Telecom LTDA", "Globalfiber Telecom"),
            None
        );
        assert_eq!(
            match_law_enforcement_org("Surf Air Wireless, LLC", "Surf Broadband"),
            None
        );
        assert_eq!(
            match_law_enforcement_org("Cloudie Limited", "Cloudie Limited"),
            None
        );
    }

    #[test]
    fn extracts_ripe_fiod_seizure_markers_from_rdap_json() {
        let doc = json!({
            "handle": "AS209847",
            "name": "NL-FIOD-SEIZED-ASN",
            "remarks": [
                {
                    "title": "remarks",
                    "description": ["Seized by FIOD under Dutch court order"]
                }
            ],
            "entities": [
                {
                    "handle": "NL-FIOD-MNT",
                    "roles": ["registrant"],
                    "vcardArray": [
                        "vcard",
                        [
                            ["fn", {}, "text", "Fiscale Inlichtingen en Opsporingsdienst (FIOD)"]
                        ]
                    ]
                }
            ]
        });

        let evidence = extract_rdap_seizure_evidence(&doc, "AS209847");
        assert!(evidence.iter().any(|e| e.contains("NL-FIOD-SEIZED-ASN")));
        assert!(evidence.iter().any(|e| e.contains("Seized by FIOD")));
    }

    #[test]
    fn normal_isp_rdap_produces_zero_seizure_evidence() {
        let doc = json!({
            "handle": "AS46637",
            "name": "SURF-RF-46637",
            "remarks": [
                { "description": ["City of Rock Falls Fiber Network"] }
            ],
            "entities": [
                {
                    "handle": "SURF-1",
                    "vcardArray": [
                        "vcard",
                        [["fn", {}, "text", "Surf Broadband Solutions"]]
                    ]
                }
            ]
        });

        assert!(extract_rdap_seizure_evidence(&doc, "AS46637").is_empty());

        // Real-world ISP abuse/subpoena footers (Microsoft AS8075, Level 3 AS203) must NOT match
        let isp_legal_footer = json!({
            "handle": "AS8075",
            "name": "MICROSOFT-CORP-MSN-AS-BLOCK",
            "entities": [
                {
                    "handle": "MSFT",
                    "remarks": [
                        {
                            "description": [
                                "For legal and law enforcement-related requests, please contact msndcc@microsoft.com",
                                "For subpoena or court order please fax 844.254.5800 or refer to our Trust & Safety page"
                            ]
                        }
                    ]
                }
            ]
        });
        assert!(extract_rdap_seizure_evidence(&isp_legal_footer, "AS8075").is_empty());
    }

    #[test]
    fn strict_rdap_backfill_requires_explicit_seizure_marker() {
        let seized_net = json!({
            "handle": "185.242.85.0 - 185.242.85.255",
            "name": "NL-FIOD-SEIZED-NET"
        });
        assert!(!extract_explicit_rdap_seizure_evidence(&seized_net, "185.242.85.0").is_empty());

        let normal_police_office = json!({
            "handle": "198.51.100.0 - 198.51.100.255",
            "name": "POLITIE-HQ-NET",
            "remarks": [{ "description": ["Nationale Politie corporate office network"] }]
        });
        assert!(
            extract_explicit_rdap_seizure_evidence(&normal_police_office, "198.51.100.0")
                .is_empty()
        );
    }

    #[tokio::test]
    async fn candidate_aggregates_prefixes_ips_and_seized_asns() {
        let s1 = OriginTakeoverSample {
            new_asn: 218916,
            old_asn: 209847,
            prefix: "176.120.67.0/24".to_string(),
            prefix_net: IpNet::from_str("176.120.67.0/24").ok(),
            lat: 56.95,
            lon: 24.11,
            city: Some("Riga".to_string()),
            country: Some("LV".to_string()),
            timestamp: 1_797_759_676,
            new_as_name: "Fiscale Inlichtingen en Opsporingsdienst (FIOD)".to_string(),
            new_as_org: "FIOD".to_string(),
            new_as_country: "NL".to_string(),
            old_as_name: "WorkTitans B.V.".to_string(),
        };
        let s2 = OriginTakeoverSample {
            prefix: "103.106.0.0/24".to_string(),
            prefix_net: IpNet::from_str("103.106.0.0/24").ok(),
            lat: 35.68,
            lon: 139.65,
            city: Some("Shibuya City".to_string()),
            country: Some("JP".to_string()),
            old_asn: 33993,
            old_as_name: "UFO Hosting LLC".to_string(),
            ..s1.clone()
        };

        let mut cand = TakeoverCandidate::new(&s1);
        cand.ingest(&s1);
        cand.ingest(&s2);
        cand.ingest(&s1); // duplicate prefix ignored
        cand.confirmed = true;
        cand.confidence = "rdap_confirmed".to_string();

        let rec = cand.to_record();
        assert_eq!(rec.prefix_count, 2);
        assert_eq!(rec.ipv4_ips, 512);
        assert_eq!(rec.countries, vec!["JP".to_string(), "LV".to_string()]);
        assert_eq!(rec.seized_asns.len(), 2);
        assert_eq!(rec.seized_asns[0].ipv4_ips, 256);
        assert_eq!(rec.id, "seizure:218916:2026-12-20");

        let tmp = tempfile::NamedTempFile::new().unwrap();
        let db = Db::new(tmp.path().to_str().unwrap(), None);
        // AS33993 still announces three /24s (768 IPs), so 1 / (1 + 3) = 25% of blocks seized
        let conn = rusqlite::Connection::open(tmp.path()).unwrap();
        for pfx in ["198.51.100.0/24", "198.51.101.0/24", "198.51.102.0/24"] {
            conn.execute(
                "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, '{}', 1797759676, 0, 33993)",
                [pfx],
            )
            .unwrap();
        }
        drop(conn);
        let mut enriched = rec.clone();
        enrich_seized_asn_percentages(&mut enriched, &db);
        let ufo = enriched
            .seized_asns
            .iter()
            .find(|a| a.asn == 33993)
            .unwrap();
        assert_eq!(ufo.total_ipv4_ips, 1024);
        assert_eq!(ufo.total_prefixes, 4);
        assert!((ufo.seized_pct - 25.0).abs() < 0.01);
        let wt = enriched
            .seized_asns
            .iter()
            .find(|a| a.asn == 209847)
            .unwrap();
        assert!((wt.seized_pct - 100.0).abs() < 0.01);
    }

    #[test]
    fn ripestat_parsers_extract_former_origin_and_asn_prefixes() {
        let prefix_doc = json!({
            "data": {
                "by_origin": [
                    {
                        "origin": "33993",
                        "prefixes": [{ "prefix": "91.194.160.0/24", "timelines": [{ "starttime": "2025-12-01T00:00:00", "endtime": "2026-02-01T00:00:00" }] }]
                    },
                    {
                        "origin": "209847",
                        "prefixes": [{ "prefix": "91.194.160.0/24", "timelines": [{ "starttime": "2026-02-02T00:00:00", "endtime": "2026-10-15T23:59:59" }] }]
                    },
                    {
                        "origin": "218916",
                        "prefixes": [{ "prefix": "91.194.160.0/24", "timelines": [{ "starttime": "2026-12-20T00:00:00", "endtime": "2026-12-26T16:00:00" }] }]
                    }
                ]
            }
        });
        assert_eq!(
            extract_latest_former_origin_from_ripestat(&prefix_doc, 218916),
            Some(209847)
        );

        let asn_doc = json!({
            "data": {
                "by_origin": [
                    {
                        "origin": "209847",
                        "prefixes": [
                            { "prefix": "91.194.160.0/24" },
                            { "prefix": "185.242.85.0/24" }
                        ]
                    }
                ]
            }
        });
        assert_eq!(
            extract_asn_prefixes_from_ripestat(&asn_doc),
            vec!["185.242.85.0/24".to_string(), "91.194.160.0/24".to_string()]
        );
    }

    #[test]
    fn ripestat_ignores_bogus_mega_routes_and_matches_aggregated_overlaps() {
        // Junk mega-routes like 2800::/6 (AS32098) must be ignored even with a newer endtime
        let v6_doc = json!({
            "data": {
                "by_origin": [
                    {
                        "origin": "32098",
                        "prefixes": [{ "prefix": "2800::/6", "timelines": [{ "starttime": "2026-01-01T00:00:00", "endtime": "2026-12-26T00:00:00" }] }]
                    },
                    {
                        "origin": "209847",
                        "prefixes": [{ "prefix": "2a14:3084::/32", "timelines": [{ "starttime": "2025-06-01T00:00:00", "endtime": "2026-10-15T00:00:00" }] }]
                    },
                    {
                        "origin": "218916",
                        "prefixes": [{ "prefix": "2a14:3084::/30", "timelines": [{ "starttime": "2026-12-20T00:00:00", "endtime": "2026-12-26T16:00:00" }] }]
                    }
                ]
            }
        });
        assert_eq!(
            extract_latest_former_origin_from_ripestat(&v6_doc, 218916),
            Some(209847)
        );

        let agency_nets: Vec<(String, IpNet)> = [
            "2a14:3084::/30",
            "149.154.186.0/24",
            "193.203.203.0/24",
            "198.51.100.0/24",
        ]
        .into_iter()
        .map(|s| (s.to_string(), IpNet::from_str(s).unwrap()))
        .collect();

        let mut assigned = HashMap::new();
        // Victim /32 aggregated into agency /30 + victim /22 split into agency /24
        let matched = match_agency_prefixes_to_asn(
            209847,
            &[
                "2a14:3084::/32".to_string(),
                "149.154.184.0/22".to_string(),
                "160.0.0.0/3".to_string(), // junk mega-route ignored
            ],
            &agency_nets,
            &mut assigned,
        );
        assert_eq!(matched, 2);
        assert_eq!(assigned.get("2a14:3084::/30"), Some(&209847));
        assert_eq!(assigned.get("149.154.186.0/24"), Some(&209847));
        assert!(!assigned.contains_key("193.203.203.0/24"));
        assert!(!assigned.contains_key("198.51.100.0/24"));

        // Coarse-block probing must spread probes across distinct /16s rather than taking adjacent /24s
        let unassigned: Vec<(String, IpNet)> = [
            "91.194.160.0/24",
            "91.194.161.0/24",
            "91.194.162.0/24",
            "193.203.203.0/24",
            "185.69.16.0/24",
        ]
        .into_iter()
        .map(|s| (s.to_string(), IpNet::from_str(s).unwrap()))
        .collect();
        let probes = pick_probe_prefixes(&unassigned, &HashSet::new(), 3);
        assert_eq!(
            probes,
            vec![
                "91.194.160.0/24".to_string(),
                "193.203.203.0/24".to_string(),
                "185.69.16.0/24".to_string(),
            ]
        );
    }

    #[test]
    fn extracts_and_aggregates_ripestat_seizure_timestamps() {
        let doc = json!({
            "data": {
                "by_origin": [
                    {
                        "origin": "218916",
                        "prefixes": [
                            {
                                "prefix": "185.236.235.0/24",
                                "timelines": [
                                    { "starttime": "2026-12-14T16:00:00", "endtime": "2026-12-27T16:00:00" }
                                ]
                            },
                            {
                                "prefix": "94.131.103.0/24",
                                "timelines": [
                                    { "starttime": "2026-12-14T16:00:00", "endtime": "2026-12-27T16:00:00" }
                                ]
                            },
                            {
                                "prefix": "198.51.100.0/24",
                                "timelines": [
                                    { "starttime": "2026-08-11T00:00:00", "endtime": "2026-12-27T16:00:00" }
                                ]
                            }
                        ]
                    }
                ]
            }
        });
        let map = extract_agency_prefix_start_timestamps(&doc, 218916);
        let dec14 = parse_ripestat_utc_ts("2026-12-14T16:00:00").unwrap();
        let aug11 = parse_ripestat_utc_ts("2026-08-11T00:00:00").unwrap();
        assert_eq!(map.get("185.236.235.0/24"), Some(&dec14));
        assert_eq!(map.get("198.51.100.0/24"), Some(&aug11));

        // Modal timestamp picks Dec 14 (2 prefixes) over Aug 11 (1 older management prefix)
        let values: Vec<i64> = map.values().copied().collect();
        assert_eq!(modal_seizure_timestamp(&values), dec14);

        // Agency's own ASSIGNED PI block (`NL-FIOD`) has no seizure marker -> excluded as infra
        let own_pi = json!({
            "name": "NL-FIOD",
            "type": "ASSIGNED PI",
            "country": "NL"
        });
        assert!(is_agency_infrastructure_rdap(&own_pi, "2001:678:12f8::"));

        let seized_net = json!({
            "name": "NL-FIOD-SEIZED-NET",
            "type": "ASSIGNED PA",
            "country": "NL"
        });
        assert!(!is_agency_infrastructure_rdap(&seized_net, "149.154.186.0"));
    }
}
