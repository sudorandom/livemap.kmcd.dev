//! ICANN Centralized Zone Data Service (CZDS) scanner for DNS-based law enforcement domain
//! seizures.
//!
//! Authenticates daily using `CZDS_USERNAME` and `CZDS_PASSWORD` against ICANN's Account API,
//! streams approved TLD zone files (`.txt.gz`) directly through gzip decompression in memory
//! without storing raw multi-gigabyte zones on disk, matches domains whose authoritative `NS`
//! records point to verified law enforcement seizure nameservers (FBI, DOJ, HSI, Secret Service,
//! Europol, Dutch Police/FIOD, BKA, NCA), optionally enriches newly observed domains via RDAP for
//! their registry `last changed` timestamp, and persists results in SQLite.

use crate::db::Db;
use chrono::Utc;
use flate2::read::{DeflateDecoder, MultiGzDecoder};
use futures_util::StreamExt;
use log::{info, warn};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::sync::Arc;
use std::time::Duration;

const CZDS_AUTH_URL: &str = "https://account-api.icann.org/api/authenticate";
const CZDS_LINKS_URL: &str = "https://czds-api.icann.org/czds/downloads/links";
const TRANCO_TOP1M_ZIP_URL: &str = "https://tranco-list.eu/top-1m.csv.zip";
const RESCAN_INTERVAL_SECS: i64 = 24 * 3600;
const STARTUP_MIN_AGE_SECS: i64 = 12 * 3600;
const MAX_DOMAINS_IN_RESPONSE: usize = 120;
const MAX_TOP_DOMAINS_PER_AGENCY: usize = 25;
const MIN_DOMAINS_PER_AGENCY: usize = 10;
const MAX_RECENT_DOMAINS: usize = 20;
const MAX_RDAP_LOOKUPS_PER_SCAN: usize = 250;
const RDAP_RECHECK_SECS: i64 = 7 * 24 * 3600;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedDomainMeta {
    #[serde(default)]
    pub first_seen_ts: i64,
    #[serde(default)]
    pub rdap_updated_ts: i64,
    #[serde(default)]
    pub rdap_checked_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DnsSeizedDomainRecord {
    pub domain: String,
    pub tld: String,
    pub nameserver: String,
    pub agency: String,
    pub agency_country: String,
    pub first_seen_ts: i64,
    pub last_seen_ts: i64,
    #[serde(default)]
    pub rdap_status: String,
    #[serde(default)]
    pub rdap_updated_ts: i64,
    #[serde(default)]
    pub traffic_rank: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DnsSeizureAgencyRecord {
    pub agency: String,
    pub agency_country: String,
    pub domain_count: u32,
    pub tlds: Vec<String>,
    pub nameservers: Vec<String>,
    pub latest_seized_ts: i64,
    pub lat: f32,
    pub lon: f32,
    pub city: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsSeizureSnapshot {
    #[serde(default)]
    pub agencies: Vec<DnsSeizureAgencyRecord>,
    #[serde(default)]
    pub domains: Vec<DnsSeizedDomainRecord>,
    #[serde(default)]
    pub zones_scanned: u32,
    #[serde(default)]
    pub last_scan_ts: i64,
    /// Persistent metadata across all matched CZDS domains (not exported to public APIs)
    /// so we remember first-seen timestamps and RDAP dates for every seized domain.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub domain_meta: HashMap<String, CachedDomainMeta>,
}

impl DnsSeizureSnapshot {
    pub fn to_proto_parts(
        &self,
    ) -> (
        Vec<crate::livemap_proto::DnsSeizureAgencySummary>,
        Vec<crate::livemap_proto::DnsSeizedDomain>,
        u32,
        i64,
    ) {
        let agencies = self
            .agencies
            .iter()
            .map(|a| crate::livemap_proto::DnsSeizureAgencySummary {
                agency: a.agency.clone(),
                agency_country: a.agency_country.clone(),
                domain_count: a.domain_count,
                tlds: a.tlds.clone(),
                nameservers: a.nameservers.clone(),
                latest_seized_ts: a.latest_seized_ts,
                lat: a.lat,
                lon: a.lon,
                city: a.city.clone(),
                ..Default::default()
            })
            .collect();
        let domains = self
            .domains
            .iter()
            .filter(|d| !is_seizure_infrastructure_domain(&d.domain))
            .take(MAX_DOMAINS_IN_RESPONSE)
            .map(|d| crate::livemap_proto::DnsSeizedDomain {
                domain: d.domain.clone(),
                tld: d.tld.clone(),
                nameserver: d.nameserver.clone(),
                agency: d.agency.clone(),
                agency_country: d.agency_country.clone(),
                first_seen_ts: d.first_seen_ts,
                last_seen_ts: d.last_seen_ts,
                rdap_status: d.rdap_status.clone(),
                rdap_updated_ts: d.rdap_updated_ts,
                traffic_rank: d.traffic_rank,
                ..Default::default()
            })
            .collect();
        (agencies, domains, self.zones_scanned, self.last_scan_ts)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SeizureNsMatch {
    pub agency: &'static str,
    pub country: &'static str,
    pub city: &'static str,
    pub lat: f32,
    pub lon: f32,
}

fn ends_with_domain(host: &str, suffix: &str) -> bool {
    host == suffix
        || (host.len() > suffix.len()
            && host.ends_with(suffix)
            && host.as_bytes()[host.len() - suffix.len() - 1] == b'.')
}

/// Returns true when `domain` itself is law enforcement seizure/sinkhole infrastructure
/// (such as `seized.gov`, `seizedservers.com`, or `usssdomainseizure.com`) rather than a
/// third-party seized domain.
pub fn is_seizure_infrastructure_domain(domain: &str) -> bool {
    classify_seizure_nameserver(domain).is_some()
}

/// Classifies an authoritative nameserver hostname against verified law enforcement
/// domain-seizure infrastructure. Returns `None` for normal commercial/registrar nameservers.
pub fn classify_seizure_nameserver(raw_ns: &str) -> Option<SeizureNsMatch> {
    let ns = raw_ns.trim().trim_end_matches('.').to_ascii_lowercase();
    if ns.is_empty() {
        return None;
    }

    const US_DC: (&str, &str, f32, f32) = ("US", "Washington, D.C.", 38.9072, -77.0369);
    const NL_HAGUE: (&str, &str, f32, f32) = ("NL", "The Hague", 52.0705, 4.3007);
    const DE_WIESBADEN: (&str, &str, f32, f32) = ("DE", "Wiesbaden", 50.0782, 8.2398);
    const GB_LONDON: (&str, &str, f32, f32) = ("GB", "London", 51.5074, -0.1278);

    let make = |agency: &'static str, loc: (&'static str, &'static str, f32, f32)| SeizureNsMatch {
        agency,
        country: loc.0,
        city: loc.1,
        lat: loc.2,
        lon: loc.3,
    };

    if ends_with_domain(&ns, "seizedservers.com") {
        return Some(make("FBI / HSI / DOJ", US_DC));
    }
    if ends_with_domain(&ns, "usssdomainseizure.com") || ends_with_domain(&ns, "usss.seized.gov") {
        return Some(make("U.S. Secret Service", US_DC));
    }
    if ends_with_domain(&ns, "fbi.seized.gov") || ends_with_domain(&ns, "fbi-seized.gov") {
        return Some(make("FBI", US_DC));
    }
    if ends_with_domain(&ns, "hsidomainseizure.com") || ends_with_domain(&ns, "hsi.seized.gov") {
        return Some(make("HSI (Homeland Security)", US_DC));
    }
    if ends_with_domain(&ns, "dojdomainseizure.com")
        || ends_with_domain(&ns, "doj.seized.gov")
        || ends_with_domain(&ns, "seized.gov")
    {
        return Some(make("U.S. DOJ", US_DC));
    }
    if ends_with_domain(&ns, "seizeddomains.org")
        || ends_with_domain(&ns, "seizeddomains.com")
        || ends_with_domain(&ns, "domainseizure.com")
        || ends_with_domain(&ns, "domainseizure.org")
    {
        return Some(make("U.S. Law Enforcement", US_DC));
    }

    let has_seizure_label = ns.contains("seiz") || ns.contains("sinkhole");
    if has_seizure_label {
        if ends_with_domain(&ns, "fbi.gov") {
            return Some(make("FBI", US_DC));
        }
        if ends_with_domain(&ns, "justice.gov")
            || ends_with_domain(&ns, "ice.gov")
            || ends_with_domain(&ns, "dhs.gov")
            || ends_with_domain(&ns, "dea.gov")
        {
            return Some(make("U.S. DOJ / DHS", US_DC));
        }
        if ends_with_domain(&ns, "europol.europa.eu") || ends_with_domain(&ns, "europol.eu") {
            return Some(make("Europol", NL_HAGUE));
        }
        if ends_with_domain(&ns, "politie.nl") || ends_with_domain(&ns, "fiod.nl") {
            return Some(make("Dutch Police / FIOD", NL_HAGUE));
        }
        if ends_with_domain(&ns, "bka.de") {
            return Some(make("BKA (Germany)", DE_WIESBADEN));
        }
        if ends_with_domain(&ns, "nca.gov.uk")
            || ends_with_domain(&ns, "nationalcrimeagency.gov.uk")
        {
            return Some(make("NCA (UK)", GB_LONDON));
        }
    }

    if ends_with_domain(&ns, "politie-seized.nl") {
        return Some(make("Dutch Police / FIOD", NL_HAGUE));
    }
    if ends_with_domain(&ns, "bka-seized.de") {
        return Some(make("BKA (Germany)", DE_WIESBADEN));
    }
    if ends_with_domain(&ns, "operation-endgame.com")
        || ends_with_domain(&ns, "operationendgame.com")
    {
        return Some(make("Europol", NL_HAGUE));
    }

    None
}

/// Bridges an async byte stream (`reqwest::Response::bytes_stream`) into a synchronous `Read`
/// implementation so `flate2::read::MultiGzDecoder` can decompress multi-GB zone files in a
/// blocking thread with O(1) memory.
struct ChannelReader {
    rx: std::sync::mpsc::Receiver<bytes::Bytes>,
    current: bytes::Bytes,
    offset: usize,
}

impl ChannelReader {
    fn new(rx: std::sync::mpsc::Receiver<bytes::Bytes>) -> Self {
        Self {
            rx,
            current: bytes::Bytes::new(),
            offset: 0,
        }
    }
}

impl Read for ChannelReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        while self.offset >= self.current.len() {
            match self.rx.recv() {
                Ok(chunk) if chunk.is_empty() => continue,
                Ok(chunk) => {
                    self.current = chunk;
                    self.offset = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let avail = &self.current[self.offset..];
        let n = avail.len().min(buf.len());
        buf[..n].copy_from_slice(&avail[..n]);
        self.offset += n;
        Ok(n)
    }
}

fn resolve_owner_domain(raw_owner: &str, origin: &str, tld: &str) -> Option<String> {
    let trimmed = raw_owner.trim();
    if trimmed.is_empty() || trimmed == "@" {
        return None;
    }
    let fqdn = if let Some(stripped) = trimmed.strip_suffix('.') {
        stripped.to_ascii_lowercase()
    } else if !origin.is_empty() {
        format!("{}.{}", trimmed.to_ascii_lowercase(), origin)
    } else if !tld.is_empty() {
        format!("{}.{}", trimmed.to_ascii_lowercase(), tld)
    } else {
        trimmed.to_ascii_lowercase()
    };
    if fqdn.is_empty() || fqdn == tld || !fqdn.contains('.') {
        return None;
    }
    // Keep registered second-level domains (ignore deep glue/subdomains if any)
    Some(fqdn)
}

/// Scans an uncompressed RFC 1035 zone stream line-by-line and returns deduplicated
/// `(domain -> (nameserver, SeizureNsMatch))` hits.
pub fn scan_zone_reader<R: BufRead>(
    reader: R,
    tld: &str,
) -> HashMap<String, (String, SeizureNsMatch)> {
    let tld_lc = tld.trim().trim_matches('.').to_ascii_lowercase();
    let mut origin = tld_lc.clone();
    let mut last_owner = String::new();
    let mut matches: HashMap<String, (String, SeizureNsMatch)> = HashMap::new();
    let mut line = String::with_capacity(256);

    let mut reader = reader;
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        let raw = line.trim_end_matches(['\r', '\n']);
        if raw.is_empty() || raw.starts_with(';') {
            continue;
        }
        if raw.starts_with("$ORIGIN") {
            if let Some(orig) = raw.split_whitespace().nth(1) {
                origin = orig.trim().trim_end_matches('.').to_ascii_lowercase();
            }
            continue;
        }
        if raw.starts_with('$') {
            continue;
        }

        // Fast pre-filter before splitting whitespace: only `NS` records matter.
        if !raw.contains("\tNS\t")
            && !raw.contains(" NS ")
            && !raw.contains("\tns\t")
            && !raw.contains(" ns ")
            && !raw.contains("\tNS ")
            && !raw.contains(" NS\t")
        {
            // Still update last_owner if line starts with a non-whitespace owner name
            if !raw.starts_with([' ', '\t'])
                && let Some(first) = raw.split_whitespace().next()
            {
                last_owner.clear();
                last_owner.push_str(first);
            }
            continue;
        }

        let starts_ws = raw.starts_with([' ', '\t']);
        let mut tokens = raw.split_whitespace();
        let owner_tok = if starts_ws {
            last_owner.as_str()
        } else if let Some(first) = tokens.next() {
            last_owner.clear();
            last_owner.push_str(first);
            last_owner.as_str()
        } else {
            continue;
        };

        // Remaining tokens can be: `[ttl] [IN] NS <rdata>` or `[IN] [ttl] NS <rdata>`
        let mut found_ns = false;
        let mut rdata: Option<&str> = None;
        for tok in tokens {
            if tok.starts_with(';') {
                break;
            }
            if found_ns {
                rdata = Some(tok);
                break;
            }
            if tok.eq_ignore_ascii_case("NS") {
                found_ns = true;
            }
        }

        let Some(ns_raw) = rdata else {
            continue;
        };
        let Some(hit) = classify_seizure_nameserver(ns_raw) else {
            continue;
        };
        let Some(domain) = resolve_owner_domain(owner_tok, &origin, &tld_lc) else {
            continue;
        };

        let clean_ns = ns_raw.trim().trim_end_matches('.').to_ascii_lowercase();
        if ends_with_domain(&clean_ns, &domain) || is_seizure_infrastructure_domain(&domain) {
            continue;
        }
        matches.entry(domain).or_insert((clean_ns, hit));
    }

    matches
}

/// Scans a byte reader that may be gzip-compressed or plain text.
pub fn scan_zone_auto_gz<R: Read>(
    mut reader: R,
    tld: &str,
) -> HashMap<String, (String, SeizureNsMatch)> {
    let mut magic = [0u8; 2];
    let n = reader.read(&mut magic).unwrap_or(0);
    let chained = std::io::Cursor::new(magic[..n].to_vec()).chain(reader);
    if n == 2 && magic == [0x1f, 0x8b] {
        let gz = MultiGzDecoder::new(chained);
        scan_zone_reader(BufReader::with_capacity(64 * 1024, gz), tld)
    } else {
        scan_zone_reader(BufReader::with_capacity(64 * 1024, chained), tld)
    }
}

fn extract_tld_from_czds_url(url: &str) -> String {
    let last = url.rsplit('/').next().unwrap_or("");
    last.split('?')
        .next()
        .unwrap_or("")
        .trim_end_matches(".zone")
        .trim_end_matches(".txt")
        .trim_end_matches(".gz")
        .trim_matches('.')
        .to_ascii_lowercase()
}

struct AgencyAgg {
    meta: SeizureNsMatch,
    count: u32,
    tld_counts: HashMap<String, u32>,
    nameservers: BTreeSet<String>,
    latest_ts: i64,
}

/// Parses the first entry of a standard ZIP archive containing a `rank,domain` CSV (such as
/// Tranco's `top-1m.csv.zip`) and returns `domain -> rank` strictly for domains in `wanted`.
pub fn parse_tranco_top1m_zip(
    zip_bytes: &[u8],
    wanted: &HashSet<String>,
) -> Result<HashMap<String, u32>, String> {
    if wanted.is_empty() {
        return Ok(HashMap::new());
    }
    if zip_bytes.len() < 30 || &zip_bytes[0..4] != b"PK\x03\x04" {
        return Err("invalid ZIP local file header".to_string());
    }
    let method = u16::from_le_bytes([zip_bytes[8], zip_bytes[9]]);
    let comp_size =
        u32::from_le_bytes([zip_bytes[18], zip_bytes[19], zip_bytes[20], zip_bytes[21]]) as usize;
    let fname_len = u16::from_le_bytes([zip_bytes[26], zip_bytes[27]]) as usize;
    let extra_len = u16::from_le_bytes([zip_bytes[28], zip_bytes[29]]) as usize;
    let data_start = 30usize.saturating_add(fname_len).saturating_add(extra_len);
    if data_start >= zip_bytes.len() {
        return Err("truncated ZIP entry".to_string());
    }
    let payload = if comp_size > 0 && data_start.saturating_add(comp_size) <= zip_bytes.len() {
        &zip_bytes[data_start..data_start + comp_size]
    } else {
        &zip_bytes[data_start..]
    };

    let scan_csv = |reader: &mut dyn BufRead| -> HashMap<String, u32> {
        let mut out = HashMap::new();
        let mut line = String::with_capacity(128);
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {}
                Err(_) => break,
            }
            let trimmed = line.trim();
            let Some((rank_str, dom_raw)) = trimmed.split_once(',') else {
                continue;
            };
            let dom = dom_raw.trim().trim_end_matches('.').to_ascii_lowercase();
            if wanted.contains(&dom)
                && let Ok(rank) = rank_str.trim().parse::<u32>()
                && rank > 0
            {
                out.entry(dom).or_insert(rank);
                if out.len() == wanted.len() {
                    break;
                }
            }
        }
        out
    };

    match method {
        8 => {
            let mut br = BufReader::with_capacity(64 * 1024, DeflateDecoder::new(payload));
            Ok(scan_csv(&mut br))
        }
        0 => {
            let mut br = BufReader::with_capacity(64 * 1024, payload);
            Ok(scan_csv(&mut br))
        }
        other => Err(format!("unsupported ZIP compression method {other}")),
    }
}

async fn fetch_tranco_ranks(
    client: &reqwest::Client,
    wanted: HashSet<String>,
) -> Result<HashMap<String, u32>, String> {
    if wanted.is_empty() {
        return Ok(HashMap::new());
    }
    let resp = client
        .get(TRANCO_TOP1M_ZIP_URL)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (DNS seizure monitor)")
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Tranco fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Tranco HTTP {}", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Tranco body read failed: {e}"))?;
    tokio::task::spawn_blocking(move || parse_tranco_top1m_zip(&bytes, &wanted))
        .await
        .map_err(|e| format!("Tranco parser task failed: {e}"))?
}

fn stable_sample_hash(day_seed: i64, domain: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ (day_seed as u64);
    for b in domain.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Builds the aggregated `DnsSeizureSnapshot` from all discovered domains.
///
/// Agency counts and top TLDs reflect all seized domains observed in CZDS, while the public
/// `domains` list includes:
/// 1. Domains cross-referenced in the Tranco Top 1M traffic list (sorted by `traffic_rank` ASC),
/// 2. Up to `MAX_RECENT_DOMAINS` most recently seized domains with verified RDAP timestamps
///    (sorted by `rdap_updated_ts` DESC),
/// 3. A daily deterministic random sample per agency so every agency has at least
///    `MIN_DOMAINS_PER_AGENCY` entries (or all of its domains when fewer than 10 exist).
pub fn build_snapshot_from_domains(
    all_domains: &HashMap<String, (DnsSeizedDomainRecord, SeizureNsMatch)>,
    zones_scanned: u32,
    scan_ts: i64,
) -> DnsSeizureSnapshot {
    let mut by_agency: HashMap<String, AgencyAgg> = HashMap::new();

    let mut ranked_domains: Vec<DnsSeizedDomainRecord> = Vec::new();
    let mut dated_domains: Vec<DnsSeizedDomainRecord> = Vec::new();
    let mut all_by_agency: HashMap<String, Vec<DnsSeizedDomainRecord>> = HashMap::new();
    for (rec, meta) in all_domains.values() {
        let eff_ts = if rec.rdap_updated_ts > 0 {
            rec.rdap_updated_ts
        } else {
            rec.first_seen_ts
        };
        let entry = by_agency
            .entry(rec.agency.clone())
            .or_insert_with(|| AgencyAgg {
                meta: *meta,
                count: 0,
                tld_counts: HashMap::new(),
                nameservers: BTreeSet::new(),
                latest_ts: 0,
            });
        entry.count = entry.count.saturating_add(1);
        if !rec.tld.is_empty() {
            *entry.tld_counts.entry(rec.tld.clone()).or_insert(0) += 1;
        }
        if !rec.nameserver.is_empty() && entry.nameservers.len() < 8 {
            entry.nameservers.insert(rec.nameserver.clone());
        }
        entry.latest_ts = entry.latest_ts.max(eff_ts);
        if rec.traffic_rank > 0 {
            ranked_domains.push(rec.clone());
        }
        if rec.rdap_updated_ts > 0 {
            dated_domains.push(rec.clone());
        }
        all_by_agency
            .entry(rec.agency.clone())
            .or_default()
            .push(rec.clone());
    }

    let mut agencies: Vec<DnsSeizureAgencyRecord> = by_agency
        .into_values()
        .map(|agg| {
            let mut ranked_tlds: Vec<(String, u32)> = agg.tld_counts.into_iter().collect();
            ranked_tlds.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            let tlds = ranked_tlds
                .into_iter()
                .take(12)
                .map(|(tld, _)| tld)
                .collect();
            DnsSeizureAgencyRecord {
                agency: agg.meta.agency.to_string(),
                agency_country: agg.meta.country.to_string(),
                domain_count: agg.count,
                tlds,
                nameservers: agg.nameservers.into_iter().collect(),
                latest_seized_ts: agg.latest_ts,
                lat: agg.meta.lat,
                lon: agg.meta.lon,
                city: agg.meta.city.to_string(),
            }
        })
        .collect();
    agencies.sort_by(|a, b| {
        b.domain_count
            .cmp(&a.domain_count)
            .then_with(|| a.agency.cmp(&b.agency))
    });

    ranked_domains.sort_by(|a, b| {
        a.traffic_rank
            .cmp(&b.traffic_rank)
            .then_with(|| a.domain.cmp(&b.domain))
    });
    let mut per_agency_kept: HashMap<String, usize> = HashMap::new();
    let mut seen_domains: HashSet<String> = HashSet::new();
    let mut domain_list: Vec<DnsSeizedDomainRecord> = Vec::with_capacity(MAX_DOMAINS_IN_RESPONSE);

    // 1. Top-traffic (Tranco Top 1M) domains first
    let top_cap = MAX_DOMAINS_IN_RESPONSE.saturating_sub(MAX_RECENT_DOMAINS);
    for rec in ranked_domains {
        let count = per_agency_kept.entry(rec.agency.clone()).or_insert(0);
        if *count >= MAX_TOP_DOMAINS_PER_AGENCY {
            continue;
        }
        *count += 1;
        seen_domains.insert(rec.domain.clone());
        domain_list.push(rec);
        if domain_list.len() >= top_cap {
            break;
        }
    }

    // 2. Globally most recently seized RDAP-dated domains (ranked or unranked)
    dated_domains.sort_by(|a, b| {
        b.rdap_updated_ts
            .cmp(&a.rdap_updated_ts)
            .then_with(|| a.domain.cmp(&b.domain))
    });
    let mut recent_added = 0usize;
    for rec in dated_domains {
        if seen_domains.contains(&rec.domain) {
            continue;
        }
        seen_domains.insert(rec.domain.clone());
        *per_agency_kept.entry(rec.agency.clone()).or_insert(0) += 1;
        domain_list.push(rec);
        recent_added += 1;
        if recent_added >= MAX_RECENT_DOMAINS || domain_list.len() >= MAX_DOMAINS_IN_RESPONSE {
            break;
        }
    }

    // 3. Per-agency sample backfill: guarantee at least MIN_DOMAINS_PER_AGENCY (or all if fewer)
    //    for every agency, preferring RDAP-dated domains then a deterministic daily random sample.
    let day_seed = scan_ts / 86_400;
    for ag in &agencies {
        if domain_list.len() >= MAX_DOMAINS_IN_RESPONSE {
            break;
        }
        let current = per_agency_kept.get(&ag.agency).copied().unwrap_or(0);
        if current >= MIN_DOMAINS_PER_AGENCY {
            continue;
        }
        let Some(mut pool) = all_by_agency.remove(&ag.agency) else {
            continue;
        };
        pool.retain(|rec| !seen_domains.contains(&rec.domain));
        pool.sort_by(|a, b| {
            b.rdap_updated_ts
                .cmp(&a.rdap_updated_ts)
                .then_with(|| {
                    stable_sample_hash(day_seed, &a.domain)
                        .cmp(&stable_sample_hash(day_seed, &b.domain))
                })
                .then_with(|| a.domain.cmp(&b.domain))
        });
        let needed = MIN_DOMAINS_PER_AGENCY - current;
        for rec in pool.into_iter().take(needed) {
            if domain_list.len() >= MAX_DOMAINS_IN_RESPONSE {
                break;
            }
            seen_domains.insert(rec.domain.clone());
            *per_agency_kept.entry(rec.agency.clone()).or_insert(0) += 1;
            domain_list.push(rec);
        }
    }

    DnsSeizureSnapshot {
        agencies,
        domains: domain_list,
        zones_scanned,
        last_scan_ts: scan_ts,
        domain_meta: HashMap::new(),
    }
}

async fn authenticate_czds(
    client: &reqwest::Client,
    username: &str,
    password: &str,
) -> Result<String, String> {
    let resp = client
        .post(CZDS_AUTH_URL)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (CZDS seizure monitor)")
        .json(&serde_json::json!({
            "username": username,
            "password": password,
        }))
        .send()
        .await
        .map_err(|e| format!("CZDS auth request failed: {e}"))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("CZDS auth response parse failed: {e}"))?;
    if !status.is_success() {
        let msg = body
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("authentication rejected");
        return Err(format!("CZDS auth HTTP {}: {msg}", status.as_u16()));
    }
    body.get("accessToken")
        .and_then(Value::as_str)
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "CZDS auth response missing accessToken".to_string())
}

async fn fetch_czds_links(client: &reqwest::Client, token: &str) -> Result<Vec<String>, String> {
    let resp = client
        .get(CZDS_LINKS_URL)
        .bearer_auth(token)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (CZDS seizure monitor)")
        .send()
        .await
        .map_err(|e| format!("CZDS links request failed: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 204 {
        return Ok(Vec::new());
    }
    if !status.is_success() {
        return Err(format!("CZDS links HTTP {}", status.as_u16()));
    }
    let links: Vec<String> = resp
        .json()
        .await
        .map_err(|e| format!("CZDS links JSON parse failed: {e}"))?;
    Ok(links)
}

async fn stream_scan_czds_zone(
    client: &reqwest::Client,
    token: &str,
    url: &str,
    tld: &str,
) -> Result<HashMap<String, (String, SeizureNsMatch)>, (u16, String)> {
    let resp = client
        .get(url)
        .bearer_auth(token)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (CZDS seizure monitor)")
        .send()
        .await
        .map_err(|e| (0, format!("zone request failed: {e}")))?;
    let status = resp.status();
    if !status.is_success() {
        return Err((status.as_u16(), format!("HTTP {}", status.as_u16())));
    }

    let (tx, rx) = std::sync::mpsc::sync_channel::<bytes::Bytes>(16);
    let tld_owned = tld.to_string();
    let parse_handle = tokio::task::spawn_blocking(move || {
        let reader = ChannelReader::new(rx);
        scan_zone_auto_gz(reader, &tld_owned)
    });

    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        match chunk_res {
            Ok(bytes) => {
                if !bytes.is_empty() && tx.send(bytes).is_err() {
                    break;
                }
            }
            Err(err) => {
                drop(tx);
                let _ = parse_handle.await;
                return Err((0, format!("zone stream interrupted: {err}")));
            }
        }
    }
    drop(tx);

    parse_handle
        .await
        .map_err(|e| (0, format!("zone parser panicked: {e}")))
}

async fn fetch_domain_rdap_meta(client: &reqwest::Client, domain: &str) -> Option<(String, i64)> {
    let url = format!("https://rdap.org/domain/{domain}");
    let resp = client
        .get(&url)
        .header("User-Agent", "livemap.kmcd.dev/1.0 (DNS seizure monitor)")
        .header("Accept", "application/rdap+json, application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let doc: Value = resp.json().await.ok()?;
    let statuses: Vec<String> = doc
        .get("status")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let status_str = statuses.into_iter().take(3).collect::<Vec<_>>().join(", ");

    let mut updated_ts = 0i64;
    if let Some(events) = doc.get("events").and_then(Value::as_array) {
        for ev in events {
            let action = ev
                .get("eventAction")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            // Ignore "last update of rdap database": that reflects registry RDAP mirror syncs,
            // not when the seized domain itself was modified.
            if matches!(action.as_str(), "last changed" | "transfer")
                && let Some(date_str) = ev.get("eventDate").and_then(Value::as_str)
                && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(date_str.trim())
            {
                if action == "last changed" {
                    updated_ts = dt.timestamp();
                    break;
                }
                updated_ts = updated_ts.max(dt.timestamp());
            }
        }
    }
    Some((status_str, updated_ts))
}

async fn run_single_czds_scan(
    client: &reqwest::Client,
    username: &str,
    password: &str,
    db: &Arc<Db>,
    cache: &Arc<RwLock<DnsSeizureSnapshot>>,
) {
    let mut token = match authenticate_czds(client, username, password).await {
        Ok(tok) => tok,
        Err(err) => {
            warn!("[CZDS] {err}");
            return;
        }
    };

    let links = match fetch_czds_links(client, &token).await {
        Ok(l) => l,
        Err(err) => {
            warn!("[CZDS] {err}");
            return;
        }
    };

    if links.is_empty() {
        info!(
            "[CZDS] Authenticated successfully, but 0 TLD zones are approved yet (check https://czds.icann.org/)"
        );
        return;
    }

    info!(
        "[CZDS] Starting DNS seizure scan across {} approved TLD zone(s)...",
        links.len()
    );

    // Seed previous first_seen_ts, RDAP metadata, and cached traffic_rank from snapshot
    let prev_meta: HashMap<String, (i64, String, i64, u32)>;
    let prev_domain_meta: HashMap<String, CachedDomainMeta>;
    {
        let snap = cache.read();
        prev_meta = snap
            .domains
            .iter()
            .map(|d| {
                (
                    d.domain.clone(),
                    (
                        d.first_seen_ts,
                        d.rdap_status.clone(),
                        d.rdap_updated_ts,
                        d.traffic_rank,
                    ),
                )
            })
            .collect();
        prev_domain_meta = snap.domain_meta.clone();
    }
    let had_full_index = !prev_domain_meta.is_empty();

    let now = Utc::now().timestamp();
    let mut all_hits: HashMap<String, (DnsSeizedDomainRecord, SeizureNsMatch)> = HashMap::new();
    let mut zones_scanned = 0u32;

    // Sort smaller zones before `.com`/`.net` so early results surface quickly
    let mut sorted_links = links;
    sorted_links.sort_by_key(|u| {
        let tld = extract_tld_from_czds_url(u);
        match tld.as_str() {
            "com" => (2u8, tld),
            "net" | "org" => (1u8, tld),
            _ => (0u8, tld),
        }
    });

    for url in sorted_links {
        let tld = extract_tld_from_czds_url(&url);
        let scan_res = match stream_scan_czds_zone(client, &token, &url, &tld).await {
            Ok(m) => Ok(m),
            Err((401, _)) => {
                // Token expired mid-scan; re-authenticate once and retry
                if let Ok(fresh) = authenticate_czds(client, username, password).await {
                    token = fresh;
                    stream_scan_czds_zone(client, &token, &url, &tld).await
                } else {
                    Err((401, "re-auth failed".to_string()))
                }
            }
            Err(e) => Err(e),
        };

        match scan_res {
            Ok(zone_hits) => {
                zones_scanned = zones_scanned.saturating_add(1);
                let hit_count = zone_hits.len();
                for (domain, (ns, meta)) in zone_hits {
                    let (mut first_seen_ts, rdap_status, mut rdap_updated_ts, traffic_rank) =
                        prev_meta
                            .get(&domain)
                            .cloned()
                            .unwrap_or((now, String::new(), 0, 0));
                    if let Some(cm) = prev_domain_meta.get(&domain) {
                        if cm.first_seen_ts > 0 {
                            first_seen_ts = cm.first_seen_ts;
                        }
                        if rdap_updated_ts == 0 && cm.rdap_updated_ts > 0 {
                            rdap_updated_ts = cm.rdap_updated_ts;
                        }
                    }
                    let rec = DnsSeizedDomainRecord {
                        domain: domain.clone(),
                        tld: tld.clone(),
                        nameserver: ns,
                        agency: meta.agency.to_string(),
                        agency_country: meta.country.to_string(),
                        first_seen_ts,
                        last_seen_ts: now,
                        rdap_status,
                        rdap_updated_ts,
                        traffic_rank,
                    };
                    all_hits.insert(domain, (rec, meta));
                }
                if hit_count > 0 {
                    info!("[CZDS] .{tld}: matched {hit_count} seized domain(s)");
                    // Publish incremental aggregate counts (only previously ranked domains surface mid-scan)
                    let snap = build_snapshot_from_domains(&all_hits, zones_scanned, now);
                    *cache.write() = snap;
                }
            }
            Err((_, err)) => {
                warn!("[CZDS] Failed scanning .{tld}: {err}");
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    // Cross-reference all matched domains against Tranco Top 1M so only notable high-traffic
    // domains are exposed publicly and the long tail is elided behind aggregate counts.
    let wanted: HashSet<String> = all_hits.keys().cloned().collect();
    let tranco_matched = match fetch_tranco_ranks(client, wanted).await {
        Ok(ranks) => {
            for (domain, (rec, _)) in all_hits.iter_mut() {
                rec.traffic_rank = ranks.get(domain).copied().unwrap_or(0);
            }
            ranks.len()
        }
        Err(err) => {
            warn!("[CZDS] {err}; keeping previously cached Tranco ranks if any");
            all_hits
                .values()
                .filter(|(rec, _)| rec.traffic_rank > 0)
                .count()
        }
    };

    // RDAP enrichment across ALL seized domains (not just Tranco Top 1M) so "Most Recently Seized"
    // surfaces recent takedowns regardless of traffic rank.
    // Priority:
    //   1. Undated Tranco Top 1M domains
    //   2. Newly observed domains (when we already have a prior index)
    //   3. Previously unchecked unranked domains, round-robined across agencies so every agency
    //      gets represented on the first backfill pass.
    let rdap_now = Utc::now().timestamp();
    let needs_rdap = |domain: &str, rec: &DnsSeizedDomainRecord| -> bool {
        if rec.rdap_updated_ts > 0 {
            return false;
        }
        let checked_ts = prev_domain_meta
            .get(domain)
            .map(|m| m.rdap_checked_ts)
            .unwrap_or(0);
        checked_ts == 0 || rdap_now.saturating_sub(checked_ts) >= RDAP_RECHECK_SECS
    };

    let mut rdap_queue: Vec<String> = Vec::with_capacity(MAX_RDAP_LOOKUPS_PER_SCAN);
    let mut queued: HashSet<String> = HashSet::new();

    // 1. Undated Tranco-ranked domains
    let mut ranked_undated: Vec<(u32, String)> = all_hits
        .iter()
        .filter(|(d, (rec, _))| rec.traffic_rank > 0 && needs_rdap(d, rec))
        .map(|(d, (rec, _))| (rec.traffic_rank, d.clone()))
        .collect();
    ranked_undated.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    for (_, d) in ranked_undated {
        if rdap_queue.len() >= MAX_RDAP_LOOKUPS_PER_SCAN {
            break;
        }
        if queued.insert(d.clone()) {
            rdap_queue.push(d);
        }
    }

    // 2. Newly discovered unranked domains (not present in prior scan's full index)
    if had_full_index && rdap_queue.len() < MAX_RDAP_LOOKUPS_PER_SCAN {
        let mut newly_seen: Vec<String> = all_hits
            .iter()
            .filter(|(d, (rec, _))| {
                !prev_domain_meta.contains_key(*d) && needs_rdap(d, rec) && !queued.contains(*d)
            })
            .map(|(d, _)| d.clone())
            .collect();
        newly_seen.sort();
        for d in newly_seen {
            if rdap_queue.len() >= MAX_RDAP_LOOKUPS_PER_SCAN {
                break;
            }
            if queued.insert(d.clone()) {
                rdap_queue.push(d);
            }
        }
    }

    // 3. Backfill remaining unchecked domains, round-robined across agencies
    if rdap_queue.len() < MAX_RDAP_LOOKUPS_PER_SCAN {
        let mut by_agency: HashMap<String, Vec<(u8, String)>> = HashMap::new();
        for (d, (rec, _)) in &all_hits {
            if queued.contains(d) || !needs_rdap(d, rec) {
                continue;
            }
            let tld_prio = match rec.tld.as_str() {
                "com" | "net" | "org" => 0u8,
                "live" | "info" | "xyz" | "online" | "app" | "shop" => 1u8,
                _ => 2u8,
            };
            by_agency
                .entry(rec.agency.clone())
                .or_default()
                .push((tld_prio, d.clone()));
        }
        let mut agency_keys: Vec<String> = by_agency.keys().cloned().collect();
        agency_keys.sort();
        for list in by_agency.values_mut() {
            list.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            list.reverse(); // pop from end in priority order
        }
        while rdap_queue.len() < MAX_RDAP_LOOKUPS_PER_SCAN {
            let mut progressed = false;
            for ag in &agency_keys {
                if rdap_queue.len() >= MAX_RDAP_LOOKUPS_PER_SCAN {
                    break;
                }
                if let Some(list) = by_agency.get_mut(ag)
                    && let Some((_, d)) = list.pop()
                    && queued.insert(d.clone())
                {
                    rdap_queue.push(d);
                    progressed = true;
                }
            }
            if !progressed {
                break;
            }
        }
    }

    let mut rdap_checked = 0usize;
    let mut rdap_dated = 0usize;
    let mut checked_timestamps: HashMap<String, i64> = HashMap::new();
    for domain in rdap_queue {
        let check_ts = Utc::now().timestamp();
        checked_timestamps.insert(domain.clone(), check_ts);
        rdap_checked += 1;
        if let Some((status, updated_ts)) = fetch_domain_rdap_meta(client, &domain).await
            && let Some((rec, _)) = all_hits.get_mut(&domain)
        {
            rec.rdap_status = status;
            if updated_ts > 0 {
                rec.rdap_updated_ts = updated_ts;
                rdap_dated += 1;
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }

    let mut next_domain_meta: HashMap<String, CachedDomainMeta> =
        HashMap::with_capacity(all_hits.len());
    for (domain, (rec, _)) in &all_hits {
        let prev_checked = prev_domain_meta
            .get(domain)
            .map(|m| m.rdap_checked_ts)
            .unwrap_or(0);
        let rdap_checked_ts = checked_timestamps
            .get(domain)
            .copied()
            .unwrap_or(prev_checked);
        next_domain_meta.insert(
            domain.clone(),
            CachedDomainMeta {
                first_seen_ts: rec.first_seen_ts,
                rdap_updated_ts: rec.rdap_updated_ts,
                rdap_checked_ts,
            },
        );
    }

    let mut final_snap =
        build_snapshot_from_domains(&all_hits, zones_scanned, Utc::now().timestamp());
    final_snap.domain_meta = next_domain_meta;
    let total_domains: u32 = final_snap.agencies.iter().map(|a| a.domain_count).sum();
    info!(
        "[CZDS] Scan complete: {zones_scanned} zone(s) scanned, {total_domains} seized domain(s) across {} agency/agencies ({tranco_matched} in Tranco Top 1M, {} listed, RDAP checked {rdap_checked} / dated {rdap_dated})",
        final_snap.agencies.len(),
        final_snap.domains.len()
    );
    db.save_dns_seizures(&final_snap);
    *cache.write() = final_snap;
}

pub fn spawn_czds_poller(db: Arc<Db>, cache: Arc<RwLock<DnsSeizureSnapshot>>) {
    let username = std::env::var("CZDS_USERNAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let password = std::env::var("CZDS_PASSWORD")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (Some(username), Some(password)) = (username, password) else {
        info!("[CZDS] DNS seizure poller disabled (CZDS_USERNAME / CZDS_PASSWORD not set)");
        return;
    };

    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        // Strip any cached seizure-infrastructure self-matches (e.g. seized.gov) immediately
        {
            let mut snap = cache.write();
            let mut removed_by_agency: HashMap<String, u32> = HashMap::new();
            snap.domains.retain(|d| {
                if is_seizure_infrastructure_domain(&d.domain) {
                    *removed_by_agency.entry(d.agency.clone()).or_insert(0) += 1;
                    false
                } else {
                    true
                }
            });
            if !removed_by_agency.is_empty() {
                for ag in snap.agencies.iter_mut() {
                    if let Some(&n) = removed_by_agency.get(&ag.agency) {
                        ag.domain_count = ag.domain_count.saturating_sub(n);
                    }
                }
                snap.agencies.retain(|a| a.domain_count > 0);
                db.save_dns_seizures(&snap);
                info!(
                    "[CZDS] Stripped {} cached seizure-infrastructure self-match(es) from snapshot",
                    removed_by_agency.values().sum::<u32>()
                );
            }
        }

        // Brief startup delay so BGP feeds initialize first
        tokio::time::sleep(Duration::from_secs(15)).await;

        loop {
            let (last_ts, needs_upgrade) = {
                let snap = cache.read();
                let any_agency_under_min = snap.agencies.iter().any(|a| {
                    let target = (a.domain_count as usize).min(MIN_DOMAINS_PER_AGENCY);
                    let have = snap.domains.iter().filter(|d| d.agency == a.agency).count();
                    have < target
                });
                let missing_index = !snap.agencies.is_empty() && snap.domain_meta.is_empty();
                (snap.last_scan_ts, missing_index || any_agency_under_min)
            };
            let now = Utc::now().timestamp();
            if last_ts == 0 || needs_upgrade || now.saturating_sub(last_ts) >= STARTUP_MIN_AGE_SECS
            {
                if needs_upgrade {
                    info!(
                        "[CZDS] Cached DNS seizure snapshot missing full recent-seizure index; running upgrade scan"
                    );
                }
                run_single_czds_scan(&client, &username, &password, &db, &cache).await;
            } else {
                info!(
                    "[CZDS] Loaded cached DNS seizure snapshot ({} zones, {} agencies, {} listed domains, {} indexed); next scan in {}h",
                    cache.read().zones_scanned,
                    cache.read().agencies.len(),
                    cache.read().domains.len(),
                    cache.read().domain_meta.len(),
                    (RESCAN_INTERVAL_SECS - now.saturating_sub(last_ts)).max(0) / 3600
                );
            }
            tokio::time::sleep(Duration::from_secs(RESCAN_INTERVAL_SECS as u64)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::{DeflateEncoder, GzEncoder};
    use std::io::Write;

    #[test]
    fn classifies_known_law_enforcement_seizure_nameservers_without_false_positives() {
        assert_eq!(
            classify_seizure_nameserver("NS1.SEIZEDSERVERS.COM.").map(|m| m.agency),
            Some("FBI / HSI / DOJ")
        );
        assert_eq!(
            classify_seizure_nameserver("ns2.usssdomainseizure.com").map(|m| m.agency),
            Some("U.S. Secret Service")
        );
        assert_eq!(
            classify_seizure_nameserver("ns1.fbi.seized.gov.").map(|m| m.agency),
            Some("FBI")
        );
        assert_eq!(
            classify_seizure_nameserver("ns1.seized.europol.europa.eu").map(|m| m.agency),
            Some("Europol")
        );
        assert_eq!(classify_seizure_nameserver("ns1.cloudflare.com"), None);
        assert_eq!(classify_seizure_nameserver("ns-123.awsdns-45.org"), None);
        assert_eq!(classify_seizure_nameserver("ns1.fbi.gov"), None);
    }

    fn make_single_file_zip(filename: &str, content: &[u8]) -> Vec<u8> {
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(content).unwrap();
        let compressed = enc.finish().unwrap();

        let mut zip = Vec::new();
        zip.extend_from_slice(b"PK\x03\x04"); // local file header signature
        zip.extend_from_slice(&20u16.to_le_bytes()); // version needed
        zip.extend_from_slice(&0u16.to_le_bytes()); // flags
        zip.extend_from_slice(&8u16.to_le_bytes()); // method = DEFLATE
        zip.extend_from_slice(&0u16.to_le_bytes()); // mod time
        zip.extend_from_slice(&0u16.to_le_bytes()); // mod date
        zip.extend_from_slice(&0u32.to_le_bytes()); // crc32 (unused by reader)
        zip.extend_from_slice(&(compressed.len() as u32).to_le_bytes()); // compressed size
        zip.extend_from_slice(&(content.len() as u32).to_le_bytes()); // uncompressed size
        zip.extend_from_slice(&(filename.len() as u16).to_le_bytes());
        zip.extend_from_slice(&0u16.to_le_bytes()); // extra len
        zip.extend_from_slice(filename.as_bytes());
        zip.extend_from_slice(&compressed);
        zip
    }

    #[test]
    fn streams_and_parses_gzipped_czds_zone_files_with_tranco_filtering() {
        let zone_text = "\
$ORIGIN com.
com. 172800 IN NS a.gtld-servers.net.
example.com. 172800 IN NS ns1.cloudflare.com.
seizedservers.com. 172800 IN NS ns1.seizedservers.com.
evil-market.com. 172800 IN NS ns1.seizedservers.com.
\t172800 IN NS ns2.seizedservers.com.
fraud-shop.com. 3600 IN NS ns1.usssdomainseizure.com.
ransom-leak.com. 3600 IN NS ns1.fbi.seized.gov.
";
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(zone_text.as_bytes()).unwrap();
        let gz_bytes = encoder.finish().unwrap();

        let hits = scan_zone_auto_gz(std::io::Cursor::new(gz_bytes), "com");
        assert_eq!(hits.len(), 3);
        assert!(!hits.contains_key("seizedservers.com"));

        // Ensure government seizure-banner domains like seized.gov are never flagged as seized
        let gov_zone = "$ORIGIN gov.\nseized.gov. 3600 IN NS ns1.fbi.seized.gov.\n";
        let gov_hits = scan_zone_auto_gz(std::io::Cursor::new(gov_zone.as_bytes()), "gov");
        assert!(gov_hits.is_empty());
        assert_eq!(
            hits.get("evil-market.com")
                .map(|(ns, m)| (ns.as_str(), m.agency)),
            Some(("ns1.seizedservers.com", "FBI / HSI / DOJ"))
        );
        assert_eq!(
            hits.get("fraud-shop.com").map(|(_, m)| m.agency),
            Some("U.S. Secret Service")
        );
        assert_eq!(
            hits.get("ransom-leak.com").map(|(_, m)| m.agency),
            Some("FBI")
        );

        let tranco_csv = b"1,google.com\n18329,ransom-leak.com\n393547,evil-market.com\n";
        let tranco_zip = make_single_file_zip("top-1m.csv", tranco_csv);
        let wanted: HashSet<String> = hits.keys().cloned().collect();
        let ranks = parse_tranco_top1m_zip(&tranco_zip, &wanted).unwrap();
        assert_eq!(ranks.get("ransom-leak.com"), Some(&18_329));
        assert_eq!(ranks.get("evil-market.com"), Some(&393_547));
        assert_eq!(ranks.get("fraud-shop.com"), None);

        let now = 1_798_400_000;
        let all_hits: HashMap<String, (DnsSeizedDomainRecord, SeizureNsMatch)> = hits
            .into_iter()
            .map(|(dom, (ns, meta))| {
                let traffic_rank = ranks.get(&dom).copied().unwrap_or(0);
                let rdap_updated_ts = if dom == "fraud-shop.com" {
                    now - 86_400
                } else {
                    0
                };
                (
                    dom.clone(),
                    (
                        DnsSeizedDomainRecord {
                            domain: dom,
                            tld: "com".to_string(),
                            nameserver: ns,
                            agency: meta.agency.to_string(),
                            agency_country: meta.country.to_string(),
                            first_seen_ts: now,
                            last_seen_ts: now,
                            rdap_status: String::new(),
                            rdap_updated_ts,
                            traffic_rank,
                        },
                        meta,
                    ),
                )
            })
            .collect();
        let snap = build_snapshot_from_domains(&all_hits, 1, now);
        assert_eq!(snap.zones_scanned, 1);
        assert_eq!(snap.agencies.len(), 3);
        // 2 Tranco-ranked domains (sorted by rank) + 1 RDAP-dated recent seizure
        assert_eq!(snap.domains.len(), 3);
        assert_eq!(snap.domains[0].domain, "ransom-leak.com");
        assert_eq!(snap.domains[0].traffic_rank, 18_329);
        assert_eq!(snap.domains[1].domain, "evil-market.com");
        assert_eq!(snap.domains[1].traffic_rank, 393_547);
        assert_eq!(snap.domains[2].domain, "fraud-shop.com");
        assert_eq!(snap.domains[2].rdap_updated_ts, now - 86_400);
    }

    #[test]
    fn backfills_every_agency_with_at_least_min_domains_via_deterministic_sample() {
        let now = 1_798_400_000;
        let fbi_meta = classify_seizure_nameserver("ns1.fbi.seized.gov").unwrap();
        let usss_meta = classify_seizure_nameserver("ns1.usssdomainseizure.com").unwrap();
        let mut all_hits: HashMap<String, (DnsSeizedDomainRecord, SeizureNsMatch)> = HashMap::new();
        for i in 0..15 {
            let dom = format!("unranked-fbi-{i}.xyz");
            all_hits.insert(
                dom.clone(),
                (
                    DnsSeizedDomainRecord {
                        domain: dom,
                        tld: "xyz".to_string(),
                        nameserver: "ns1.fbi.seized.gov".to_string(),
                        agency: fbi_meta.agency.to_string(),
                        agency_country: fbi_meta.country.to_string(),
                        first_seen_ts: now,
                        last_seen_ts: now,
                        rdap_status: String::new(),
                        rdap_updated_ts: 0,
                        traffic_rank: 0,
                    },
                    fbi_meta,
                ),
            );
        }
        for i in 0..4 {
            let dom = format!("unranked-usss-{i}.shop");
            all_hits.insert(
                dom.clone(),
                (
                    DnsSeizedDomainRecord {
                        domain: dom,
                        tld: "shop".to_string(),
                        nameserver: "ns1.usssdomainseizure.com".to_string(),
                        agency: usss_meta.agency.to_string(),
                        agency_country: usss_meta.country.to_string(),
                        first_seen_ts: now,
                        last_seen_ts: now,
                        rdap_status: String::new(),
                        rdap_updated_ts: 0,
                        traffic_rank: 0,
                    },
                    usss_meta,
                ),
            );
        }

        let snap = build_snapshot_from_domains(&all_hits, 2, now);
        let fbi_shown = snap
            .domains
            .iter()
            .filter(|d| d.agency == fbi_meta.agency)
            .count();
        let usss_shown = snap
            .domains
            .iter()
            .filter(|d| d.agency == usss_meta.agency)
            .count();
        assert_eq!(fbi_shown, MIN_DOMAINS_PER_AGENCY);
        assert_eq!(usss_shown, 4);
    }
}
