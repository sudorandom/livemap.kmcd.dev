use crate::db::Db;
use ipnet::IpNet;
use lru::LruCache;
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::num::NonZeroUsize;
use std::str::FromStr;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const OUTAGE_HOLDOFF_SECS: i64 = 90;
pub const OUTAGE_RECENT_WITHDRAWAL_WINDOW_SECS: i64 = 300;
pub const OUTAGE_MIN_WITHDRAWN_HOSTS: usize = 12;
pub const OUTAGE_MIN_WITHDRAWN_PEERS: usize = 25;
pub const OUTAGE_MIN_WITHDRAWN_RATIO: f64 = 0.85;
pub const OUTAGE_TTL_SECS: i64 = 900;

pub const EXCLUDED_ASNS: &[u32] = &[749, 8003, 12654, 6447, 398324, 398722, 398705, 22168, 10439];

pub const BEACON_PREFIXES: &[&str] = &[
    "84.205.65.0/24",
    "84.205.81.0/24",
    "84.205.67.0/24",
    "84.205.64.0/24",
    "84.205.80.0/24",
    "84.205.69.0/24",
    "84.205.85.0/24",
    "84.205.70.0/24",
    "84.205.86.0/24",
    "84.205.75.0/24",
    "84.205.91.0/24",
    "84.205.82.0/24",
    "84.205.83.0/24",
    "84.205.76.0/24",
    "84.205.92.0/24",
    "84.205.88.0/24",
    "93.175.153.0/24",
    "93.175.152.0/24",
    "93.175.154.0/25",
    "93.175.154.128/28",
    "84.205.66.0/24",
    "93.175.146.0/24",
    "93.175.147.0/24",
];

pub fn is_beacon_prefix(net: IpNet) -> bool {
    static PARSED: OnceLock<(Vec<ipnet::Ipv4Net>, Vec<ipnet::Ipv6Net>)> = OnceLock::new();
    let (v4_beacons, v6_beacons) = PARSED.get_or_init(|| {
        let mut v4 = Vec::new();
        let mut v6 = Vec::new();
        for s in BEACON_PREFIXES {
            match IpNet::from_str(s) {
                Ok(IpNet::V4(n)) => v4.push(n),
                Ok(IpNet::V6(n)) => v6.push(n),
                Err(_) => {}
            }
        }
        (v4, v6)
    });
    match net {
        IpNet::V4(v4) => v4_beacons
            .iter()
            .any(|b| b.contains(&v4.network()) || v4.contains(&b.network())),
        IpNet::V6(v6) => v6_beacons
            .iter()
            .any(|b| b.contains(&v6.network()) || v6.contains(&b.network())),
    }
}

#[inline]
pub fn is_research_asn(asn: u32) -> bool {
    EXCLUDED_ASNS.contains(&asn)
}

#[inline]
pub fn is_beacon_or_research(net: Option<IpNet>, asn: u32) -> bool {
    is_research_asn(asn) || net.is_some_and(is_beacon_prefix)
}

#[derive(Debug, Clone, Copy)]
struct OutageMetrics {
    recent_withdrawn_peers: usize,
    recent_withdrawn_hosts: usize,
    meets_threshold: bool,
}

pub type SharedStr = Arc<String>;

#[derive(Clone)]
pub struct DiskTrie {
    tree: sled::Tree,
}

impl DiskTrie {
    pub fn new(tree: sled::Tree) -> Self {
        Self { tree }
    }
    #[inline]
    fn make_key_v4(ip: std::net::Ipv4Addr, prefix_len: u8) -> [u8; 6] {
        let octets = ip.octets();
        [4, octets[0], octets[1], octets[2], octets[3], prefix_len]
    }
    #[inline]
    fn make_key_v6(ip: std::net::Ipv6Addr, prefix_len: u8) -> [u8; 18] {
        let octets = ip.octets();
        let mut key = [0u8; 18];
        key[0] = 6;
        key[1..17].copy_from_slice(&octets);
        key[17] = prefix_len;
        key
    }
    pub fn insert(&self, prefix: IpNet, value: &[u8]) -> sled::Result<()> {
        match prefix.addr() {
            IpAddr::V4(v4) => {
                let key = Self::make_key_v4(v4, prefix.prefix_len());
                self.tree.insert(key, value)?;
            }
            IpAddr::V6(v6) => {
                let key = Self::make_key_v6(v6, prefix.prefix_len());
                self.tree.insert(key, value)?;
            }
        }
        Ok(())
    }
    pub fn is_valid_bgp_seen_prefix(prefix: IpNet) -> bool {
        match prefix {
            IpNet::V4(v4) => v4.prefix_len() >= 8,
            IpNet::V6(v6) => v6.prefix_len() >= 16,
        }
    }

    /// Purge poisoned ultra-short prefixes (< /8 IPv4, < /16 IPv6 such as 0.0.0.0/0 and ::/0)
    /// from the sled seen tree in O(1) key removals without scanning the entire database.
    pub fn purge_short_prefixes(&self) -> usize {
        let mut removed = 0usize;
        // All 255 possible IPv4 prefixes with prefix_len in 0..8
        for len in 0u8..8 {
            let count = 1u32 << len;
            let shift = 32 - len;
            for i in 0..count {
                let addr = std::net::Ipv4Addr::from(i.wrapping_shl(shift as u32));
                let key = Self::make_key_v4(addr, len);
                if self.tree.remove(key).ok().flatten().is_some() {
                    removed += 1;
                }
            }
        }
        // Common IPv6 default/ultra-short prefixes (::/0..::/15 and 2000::/3..2000::/15)
        for len in 0u8..16 {
            let key_zero = Self::make_key_v6(std::net::Ipv6Addr::UNSPECIFIED, len);
            if self.tree.remove(key_zero).ok().flatten().is_some() {
                removed += 1;
            }
            if len >= 3 {
                let key_2000 =
                    Self::make_key_v6(std::net::Ipv6Addr::new(0x2000, 0, 0, 0, 0, 0, 0, 0), len);
                if self.tree.remove(key_2000).ok().flatten().is_some() {
                    removed += 1;
                }
            }
        }
        removed
    }

    pub fn lookup_lpm_v4(&self, ip: std::net::Ipv4Addr) -> sled::Result<Option<(u8, Vec<u8>)>> {
        self.lookup_lpm_v4_bounded(ip, 32, 0)
    }

    pub fn lookup_lpm_v4_bounded(
        &self,
        ip: std::net::Ipv4Addr,
        max_len: u8,
        min_len: u8,
    ) -> sled::Result<Option<(u8, Vec<u8>)>> {
        let max_len = max_len.min(32);
        let mask = if max_len == 0 {
            0u32
        } else {
            u32::MAX << (32 - max_len)
        };
        let mut cur = u32::from(ip) & mask;
        let mut high_len: u8 = max_len;
        loop {
            if high_len < min_len {
                break;
            }
            let raw_low_len: u8 = if cur == 0 {
                0
            } else {
                32 - cur.trailing_zeros() as u8
            };
            let low_len = raw_low_len.max(min_len);
            if low_len <= high_len {
                let octets = cur.to_be_bytes();
                let upper = [4, octets[0], octets[1], octets[2], octets[3], high_len + 1];
                if let Some((k, v)) = self.tree.get_lt(upper)?
                    && k.len() == 6
                    && k[0] == 4
                    && k[1..5] == octets
                    && k[5] >= low_len
                    && k[5] <= high_len
                {
                    return Ok(Some((k[5], v.to_vec())));
                }
            }
            if raw_low_len <= min_len {
                break;
            }
            high_len = raw_low_len - 1;
            cur &= cur - 1;
        }
        Ok(None)
    }

    pub fn lookup_lpm_v6(&self, ip: std::net::Ipv6Addr) -> sled::Result<Option<(u8, Vec<u8>)>> {
        self.lookup_lpm_v6_bounded(ip, 128, 0)
    }

    pub fn lookup_lpm_v6_bounded(
        &self,
        ip: std::net::Ipv6Addr,
        max_len: u8,
        min_len: u8,
    ) -> sled::Result<Option<(u8, Vec<u8>)>> {
        let max_len = max_len.min(128);
        let mask = if max_len == 0 {
            0u128
        } else {
            u128::MAX << (128 - max_len)
        };
        let mut cur = u128::from_be_bytes(ip.octets()) & mask;
        let mut high_len: u8 = max_len;
        loop {
            if high_len < min_len {
                break;
            }
            let raw_low_len: u8 = if cur == 0 {
                0
            } else {
                128 - cur.trailing_zeros() as u8
            };
            let low_len = raw_low_len.max(min_len);
            if low_len <= high_len {
                let octets = cur.to_be_bytes();
                let mut upper = [0u8; 18];
                upper[0] = 6;
                upper[1..17].copy_from_slice(&octets);
                upper[17] = high_len + 1;
                if let Some((k, v)) = self.tree.get_lt(upper)?
                    && k.len() == 18
                    && k[0] == 6
                    && k[1..17] == octets
                    && k[17] >= low_len
                    && k[17] <= high_len
                {
                    return Ok(Some((k[17], v.to_vec())));
                }
            }
            if raw_low_len <= min_len {
                break;
            }
            high_len = raw_low_len - 1;
            cur &= cur - 1;
        }
        Ok(None)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ClassificationType {
    None = 0,
    Bogon = 1,
    Hijack = 2,
    RouteLeak = 3,
    MinorRouteLeak = 10,
    Outage = 4,
    DDoSMitigation = 5,
    Flap = 6,
    PathHunting = 8,
    Discovery = 9,
}

impl ClassificationType {
    pub fn from_i32(val: i32) -> Self {
        match val {
            1 => ClassificationType::Bogon,
            2 => ClassificationType::Hijack,
            3 => ClassificationType::RouteLeak,
            10 => ClassificationType::MinorRouteLeak,
            4 => ClassificationType::Outage,
            5 => ClassificationType::DDoSMitigation,
            6 => ClassificationType::Flap,
            8 => ClassificationType::PathHunting,
            9 => ClassificationType::Discovery,
            _ => ClassificationType::None,
        }
    }

    pub fn priority(&self) -> i32 {
        match self {
            ClassificationType::Hijack => 100,
            ClassificationType::Outage => 90,
            ClassificationType::RouteLeak => 80,
            ClassificationType::Bogon => 70,
            ClassificationType::MinorRouteLeak => 60,
            ClassificationType::DDoSMitigation => 50,
            ClassificationType::Flap => 40,
            ClassificationType::PathHunting => 30,
            ClassificationType::Discovery => 20,
            ClassificationType::None => 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum LeakType {
    None = 0,
    ReOrigination = 1,
    Hairpin = 2,
    Lateral = 3,
    Flowspec = 4,
    RTBH = 5,
    TrafficRedirection = 6,
    ValleyFreeViolation = 7,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsnGeoPresence {
    pub lat: f32,
    pub lon: f32,
    pub city: String,
    pub country: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeakDetail {
    pub leak_type: LeakType,
    pub leaker_asn: u32,
    pub victim_asn: u32,
    #[serde(default)]
    pub leaker_as_name: String,
    #[serde(default)]
    pub victim_as_name: String,
    pub leaker_rpki_status: i32,
    pub victim_rpki_status: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AnomalyDetails {
    pub num_collectors: usize,
    pub num_peers: usize,
    pub num_withdrawals: u32,
    pub num_announcements: u32,
    pub flap_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StatsBucket {
    pub announcements: u32,
    pub withdrawals: u32,
    pub total_messages: u32,
    pub path_changes: u32,
    pub community_changes: u32,
    pub next_hop_changes: u32,
    pub aggregator_changes: u32,
    pub med_changes: u32,
    pub local_pref_changes: u32,
    pub path_length_increases: u32,
    pub path_length_decreases: u32,
    pub flaps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LastAttrs {
    pub path: SharedStr,
    pub last_path_len: i32,
    pub origin_asn: u32,
    pub med: Option<u32>,
    pub local_pref: Option<u32>,
    pub last_update_ts: i64,
    pub host: SharedStr,
    pub withdrawn: bool,
    // Per-session history is transient, just like peer_last_attrs.
    #[serde(skip)]
    pub returns: [i64; 3],
    #[serde(skip)]
    pub withdrawal_ts: i64,
    #[serde(default)]
    pub recent_path_changes: u16,
    #[serde(default)]
    pub recent_path_len_inc: u16,
    #[serde(default)]
    pub path_window_start_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrefixState {
    #[serde(skip)]
    pub peer_last_attrs: HashMap<SharedStr, LastAttrs>,
    #[serde(skip)]
    pub buckets: HashMap<i64, StatsBucket>,
    pub start_time_ts: i64,
    pub last_update_ts: i64,
    pub last_rpki_status: i32,
    pub last_origin_asn: u32,
    pub historical_origin_asn: u32,
    pub classified_type: ClassificationType,
    pub classified_time_ts: i64,
    pub leak_type: LeakType,
    pub leaker_asn: u32,
    pub victim_asn: u32,
    #[serde(skip)]
    pub last_confirmed_flap: i64,
    #[serde(default)]
    pub outage_candidate_ts: Option<i64>,
    pub uncategorized_counted: bool,
    pub active_incident_id: Option<SharedStr>,
    pub lat: f32,
    pub lon: f32,
    pub city: Option<SharedStr>,
    pub country: Option<SharedStr>,
    #[serde(default)]
    pub known_origins: HashMap<u32, (i64, i64)>,
    #[serde(skip)]
    pub cached_bogon: Option<(u64, bool)>,
    #[serde(skip)]
    pub last_pruned_minute_ts: i64,
    #[serde(skip)]
    pub last_historical_check_ts: i64,
    #[serde(skip)]
    pub last_country_recorded_ts: i64,
    #[serde(skip)]
    pub last_country_recorded: Option<SharedStr>,
    #[serde(skip)]
    pub last_db_persist_ts: i64,
    #[serde(skip)]
    pub historical_origin_exact: bool,
    #[serde(skip)]
    pub outage_timer_scheduled: bool,
}

impl Default for PrefixState {
    fn default() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        Self {
            peer_last_attrs: HashMap::new(),
            buckets: HashMap::new(),
            start_time_ts: now,
            last_update_ts: now,
            last_rpki_status: 0,
            last_origin_asn: 0,
            historical_origin_asn: 0,
            classified_type: ClassificationType::None,
            classified_time_ts: 0,
            leak_type: LeakType::None,
            leaker_asn: 0,
            victim_asn: 0,
            last_confirmed_flap: 0,
            outage_candidate_ts: None,
            uncategorized_counted: false,
            active_incident_id: None,
            lat: 0.0,
            lon: 0.0,
            city: None,
            country: None,
            known_origins: HashMap::new(),
            cached_bogon: None,
            last_pruned_minute_ts: 0,
            last_historical_check_ts: 0,
            last_country_recorded_ts: 0,
            last_country_recorded: None,
            last_db_persist_ts: 0,
            historical_origin_exact: false,
            outage_timer_scheduled: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlackholeTags {
    Standard,
    Other,
    Both,
}

#[derive(Clone)]
pub struct MessageContext {
    pub now: i64,
    pub host: SharedStr,
    pub peer: SharedStr,
    pub session_key: SharedStr,
    pub is_withdrawal: bool,
    pub path_str: SharedStr,
    pub raw_path: Vec<u32>,
    pub blackhole_tags: Option<BlackholeTags>,
    pub prefix_net: Option<IpNet>,
    pub origin_asn: u32,
    pub path_len: usize,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingEvent {
    pub prefix: String,
    #[serde(skip)]
    pub prefix_net: Option<IpNet>,
    pub asn: u32,
    pub as_name: String,
    pub peer_ip: String,
    pub historical_asn: u32,
    pub timestamp: i64,
    pub classification_type: ClassificationType,
    pub old_classification: ClassificationType,
    pub incident_id: Option<String>,
    pub incident_start_time: i64,
    pub leak_detail: Option<LeakDetail>,
    pub anomaly_details: Option<AnomalyDetails>,
    pub source: String,
    pub lat: f32,
    pub lon: f32,
    pub city: Option<String>,
    pub country: Option<String>,
    pub num_flaps: u32,
}

const AS_FLAG_TIER1: u8 = 1 << 0;
const AS_FLAG_LARGE: u8 = 1 << 1;

pub struct BgpkitCache {
    pub as2org: dashmap::DashMap<u32, Option<String>>,
    pub as2name: dashmap::DashMap<u32, Option<String>>,
    pub as_flags: dashmap::DashMap<u32, u8>,
    pub rpki_cache: dashmap::DashMap<(u32, String), i32>,
}

impl Default for BgpkitCache {
    fn default() -> Self {
        Self {
            as2org: dashmap::DashMap::new(),
            as2name: dashmap::DashMap::new(),
            as_flags: dashmap::DashMap::new(),
            rpki_cache: dashmap::DashMap::new(),
        }
    }
}

pub struct Classifier {
    pub shards: Vec<Mutex<LruCache<String, PrefixState>>>,
    pub seen_db: Option<DiskTrie>,
    pub state_db: Option<Arc<Db>>,
    pub bgpkit: RwLock<Option<Arc<bgpkit_commons::BgpkitCommons>>>,
    pub bgpkit_version: AtomicU64,
    pub bgpkit_cache: BgpkitCache,
    pub provider_db: dashmap::DashMap<(u32, u32), ()>,
    pub active_supernets: dashmap::DashMap<IpNet, (u32, i64)>,
    pub country_total_prefixes: dashmap::DashMap<String, parking_lot::RwLock<HashMap<String, i64>>>,
    pub country_anomalous_prefixes:
        dashmap::DashMap<String, parking_lot::RwLock<HashMap<String, i64>>>,
    pub upstream_transits: dashmap::DashMap<u32, std::sync::atomic::AtomicU64>,
    pub max_prepended_path: parking_lot::RwLock<Option<PrependingRecord>>,
    pub max_prepend_count: AtomicU32,
    seizure_tx: RwLock<Option<tokio::sync::mpsc::Sender<crate::seizures::OriginTakeoverSample>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrependingRecord {
    pub asn: u32,
    pub prefix: String,
    pub path_length: u32,
    pub prepend_count: u32,
    pub recorded_at: i64,
}

#[inline]
pub fn is_public_asn(asn: u32) -> bool {
    asn != 0 && asn != 23456 && !(64496..=131071).contains(&asn) && asn < 4_200_000_000
}

pub struct AggregatedStats {
    pub earliest_ts: i64,
    pub total_ann: u32,
    pub total_with: u32,
    pub total_msgs: u32,
    pub path_changes: u32,
    pub path_len_inc: u32,
    pub path_len_dec: u32,
    pub total_flaps: u32,
    pub unique_peers_count: usize,
    pub withdrawn_peers_count: usize,
}

impl AggregatedStats {
    fn new(now: i64) -> Self {
        Self {
            earliest_ts: now,
            total_ann: 0,
            total_with: 0,
            total_msgs: 0,
            path_changes: 0,
            path_len_inc: 0,
            path_len_dec: 0,
            total_flaps: 0,
            unique_peers_count: 0,
            withdrawn_peers_count: 0,
        }
    }
}

#[derive(Default)]
struct FnvHasher(u64);

impl std::hash::Hasher for FnvHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = if self.0 == 0 {
            0xcbf29ce484222325
        } else {
            self.0
        };
        for &b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        self.0 = h;
    }
}

type FastStrSet<'a> = HashSet<&'a str, std::hash::BuildHasherDefault<FnvHasher>>;

#[inline]
fn has_at_least_n_hosts(
    peer_last_attrs: &HashMap<SharedStr, LastAttrs>,
    now: i64,
    active_only: bool,
    target_n: usize,
) -> bool {
    if target_n == 0 {
        return true;
    }
    let cutoff = now - 3600;
    let mut small: [&str; 16] = [""; 16];
    let mut small_len = 0usize;

    for attr in peer_last_attrs.values() {
        if attr.withdrawn && (active_only || attr.last_update_ts < cutoff) {
            continue;
        }
        let h = attr.host.as_str();
        if !small[..small_len].contains(&h) {
            small[small_len] = h;
            small_len += 1;
            if small_len >= target_n {
                return true;
            }
        }
    }
    false
}

impl Classifier {
    pub fn new(capacity: usize, seen_db: Option<DiskTrie>, state_db: Option<Arc<Db>>) -> Self {
        let num_shards = 64;
        let shard_capacity = (capacity / num_shards).max(1);
        let mut shards = Vec::with_capacity(num_shards);
        for _ in 0..num_shards {
            shards.push(Mutex::new(LruCache::new(
                NonZeroUsize::new(shard_capacity).unwrap(),
            )));
        }
        Self {
            shards,
            seen_db,
            state_db,
            bgpkit: RwLock::new(None),
            bgpkit_version: AtomicU64::new(1),
            bgpkit_cache: BgpkitCache::default(),
            provider_db: dashmap::DashMap::new(),
            active_supernets: dashmap::DashMap::new(),
            country_total_prefixes: dashmap::DashMap::new(),
            country_anomalous_prefixes: dashmap::DashMap::new(),
            upstream_transits: dashmap::DashMap::new(),
            max_prepended_path: parking_lot::RwLock::new(None),
            max_prepend_count: AtomicU32::new(0),
            seizure_tx: RwLock::new(None),
        }
    }

    pub fn set_seizure_sender(
        &self,
        tx: tokio::sync::mpsc::Sender<crate::seizures::OriginTakeoverSample>,
    ) {
        *self.seizure_tx.write() = Some(tx);
    }

    #[inline]
    pub(crate) fn get_shard(&self, prefix: &str) -> &Mutex<LruCache<String, PrefixState>> {
        let mut hash: u64 = 0xcbf29ce484222325;
        for &b in prefix.as_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        let index = (hash as usize) & (self.shards.len() - 1);
        &self.shards[index]
    }

    pub fn classify_event(
        &self,
        prefix: String,
        ctx: &MessageContext,
        lat: f32,
        lon: f32,
        city: Option<SharedStr>,
        country: Option<SharedStr>,
    ) -> (Option<PendingEvent>, bool) {
        // Resolve raw AS path once (preferring pre-parsed Vec<u32> from bgpkit-parser)
        let parsed_fallback;
        let raw_path: &[u32] = if !ctx.raw_path.is_empty() {
            &ctx.raw_path
        } else if !ctx.is_withdrawal && !ctx.path_str.is_empty() {
            parsed_fallback = ctx
                .path_str
                .split_whitespace()
                .filter_map(|s| s.parse().ok())
                .collect::<Vec<u32>>();
            &parsed_fallback
        } else {
            &[]
        };

        if !ctx.is_withdrawal && raw_path.len() >= 2 {
            self.update_provider_info(raw_path);
        }

        let session_key_fallback;
        let session_key: &SharedStr = if !ctx.session_key.is_empty() {
            &ctx.session_key
        } else {
            session_key_fallback = Arc::new(format!("{}:{}", ctx.host, ctx.peer));
            &session_key_fallback
        };

        let shard = self.get_shard(&prefix);
        let mut states = shard.lock();

        // Check if we can stay on the fast path (already cached in LRU and no external DB lookup needed)
        let need_cold_load = match states.peek(&prefix) {
            Some(s) => {
                s.historical_origin_asn == 0
                    && self.seen_db.is_some()
                    && (s.last_historical_check_ts == 0
                        || ctx.now - s.last_historical_check_ts >= 5)
            }
            None => true,
        };

        if need_cold_load {
            let was_cached = states.contains(&prefix);
            drop(states);

            let mut loaded_opt = None;
            if !was_cached
                && let Some(ref db) = self.state_db
                && let Some(data) = db.get_prefix_state(&prefix)
            {
                loaded_opt = serde_json::from_str::<PrefixState>(&data).ok();
            }

            let (hist, hist_exact, checked_hist) = if self.seen_db.is_some() {
                let (h, exact) = self.get_historical_asn(&prefix, ctx.prefix_net);
                (h, exact, true)
            } else {
                let h = loaded_opt
                    .as_ref()
                    .map(|s| s.historical_origin_asn)
                    .unwrap_or(0);
                (h, h != 0, false)
            };

            states = shard.lock();
            if let Some(s) = states.get_mut(&prefix) {
                if s.historical_origin_asn == 0 && hist != 0 {
                    s.historical_origin_asn = hist;
                    s.historical_origin_exact = hist_exact;
                }
                if checked_hist {
                    s.last_historical_check_ts = ctx.now;
                }
            } else {
                let mut new_state = loaded_opt.unwrap_or_default();
                if checked_hist {
                    // Always prefer the clean bounded seen_db lookup on cold load so poisoned
                    // legacy historical_origin_asn values (e.g. from 0.0.0.0/0) self-heal.
                    new_state.historical_origin_asn = hist;
                    new_state.historical_origin_exact = hist_exact;
                    new_state.last_historical_check_ts = ctx.now;
                } else {
                    new_state.historical_origin_exact = new_state.historical_origin_asn != 0;
                }
                states.put(prefix.clone(), new_state);
            }
        }

        let state = states.get_mut(&prefix).unwrap();
        let mut historical_origin_asn = state.historical_origin_asn;
        let mut historical_origin_exact = state.historical_origin_exact;
        let mut self_heal_seen = false;

        // Late/replayed updates must not undo newer state for the same session.
        if state
            .peer_last_attrs
            .get(session_key.as_ref())
            .is_some_and(|p| p.last_update_ts > ctx.now)
        {
            return (None, false);
        }
        let old_classified_type = state.classified_type;
        let prev_update_ts = state.last_update_ts;
        let prev_origin_asn = state.last_origin_asn;
        state.last_update_ts = ctx.now;
        let minute_ts = (ctx.now / 60) * 60;
        if state.last_pruned_minute_ts != minute_ts {
            state.buckets.retain(|&ts, _| ts >= ctx.now - 600);
            state.peer_last_attrs.retain(|_, attr| {
                if attr.withdrawn {
                    attr.last_update_ts >= ctx.now - 3600
                } else {
                    attr.last_update_ts >= ctx.now - 86400
                }
            });
            state.last_pruned_minute_ts = minute_ts;
        }
        state.buckets.entry(minute_ts).or_default().total_messages += 1;

        let (returned, path_changed) = if ctx.is_withdrawal {
            state.buckets.entry(minute_ts).or_default().withdrawals += 1;
            if let Some(last) = state.peer_last_attrs.get_mut(session_key.as_ref()) {
                if !last.withdrawn {
                    last.withdrawal_ts = ctx.now;
                }
                last.withdrawn = true;
                last.last_update_ts = ctx.now;
            } else {
                // Cap peers even for withdrawals, evicting the stalest entry rather than fresh withdrawals
                if state.peer_last_attrs.len() >= 100 {
                    let key_to_remove = state
                        .peer_last_attrs
                        .iter()
                        .min_by_key(|(_, v)| v.last_update_ts)
                        .map(|(k, _)| k.clone());
                    if let Some(k) = key_to_remove {
                        state.peer_last_attrs.remove(&k);
                    }
                }

                state.peer_last_attrs.insert(
                    session_key.clone(),
                    LastAttrs {
                        path: Arc::new(String::new()),
                        last_path_len: 0,
                        origin_asn: 0,
                        med: None,
                        local_pref: None,
                        last_update_ts: ctx.now,
                        host: ctx.host.clone(),
                        withdrawn: true,
                        returns: [0; 3],
                        withdrawal_ts: 0,
                        recent_path_changes: 0,
                        recent_path_len_inc: 0,
                        path_window_start_ts: 0,
                    },
                );
            }
            (false, false)
        } else {
            let res = self.update_announcement_stats(state, minute_ts, ctx, session_key);
            if ctx.origin_asn != 0 {
                state.last_origin_asn = ctx.origin_asn;
                if let Some(net) = ctx.prefix_net.or_else(|| IpNet::from_str(&prefix).ok()) {
                    let is_supernet = match net {
                        IpNet::V4(v4) => (8..=22).contains(&v4.prefix_len()),
                        IpNet::V6(v6) => (20..=44).contains(&v6.prefix_len()),
                    };
                    if is_supernet {
                        self.active_supernets.insert(net, (ctx.origin_asn, ctx.now));
                    }
                }
            }
            res
        };

        if state.classified_type != ClassificationType::None {
            let expiry = match state.classified_type {
                ClassificationType::Outage => OUTAGE_TTL_SECS,
                ClassificationType::Flap => 60,
                ClassificationType::PathHunting => 120,
                _ => 600,
            };
            let outage_recovered = state.classified_type == ClassificationType::Outage
                && !ctx.is_withdrawal
                && !self.evaluate_outage_metrics(state, ctx.now).meets_threshold;
            if ctx.now - state.classified_time_ts > expiry || outage_recovered {
                state.classified_type = ClassificationType::None;
                if outage_recovered {
                    state.outage_candidate_ts = None;
                    state.outage_timer_scheduled = false;
                }
            }
        }

        let resolved_asn = if ctx.origin_asn != 0 {
            ctx.origin_asn
        } else if state.last_origin_asn != 0 {
            state.last_origin_asn
        } else {
            historical_origin_asn
        };

        let should_record_country_total = if let Some(ref c) = country {
            if !c.is_empty() {
                let same_country = state
                    .last_country_recorded
                    .as_ref()
                    .is_some_and(|prev| prev.as_str() == c.as_str());
                if !same_country || ctx.now - state.last_country_recorded_ts > 300 {
                    state.last_country_recorded_ts = ctx.now;
                    state.last_country_recorded = Some(c.clone());
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };

        state.lat = lat;
        state.lon = lon;
        state.city = city.clone();
        state.country = country.clone();

        if historical_origin_asn != 0 && historical_origin_exact {
            let fallback_last_seen = if prev_origin_asn == historical_origin_asn {
                prev_update_ts
            } else {
                0
            };
            state
                .known_origins
                .entry(historical_origin_asn)
                .or_insert((0, fallback_last_seen));
        }
        let (origin_first_seen_ts, newly_observed_origin) =
            if !ctx.is_withdrawal && ctx.origin_asn != 0 {
                if let Some((first_ts, last_ts)) = state.known_origins.get_mut(&ctx.origin_asn) {
                    let reappeared = *last_ts > 0 && ctx.now - *last_ts >= 86400;
                    if reappeared {
                        *first_ts = ctx.now;
                    }
                    *last_ts = ctx.now;
                    (*first_ts, reappeared)
                } else {
                    if state.known_origins.len() >= 16
                        && let Some(evict_asn) = state
                            .known_origins
                            .iter()
                            .filter(|&(&asn, _)| asn != historical_origin_asn)
                            .min_by_key(|&(_, &(_, last_ts))| last_ts)
                            .map(|(&asn, _)| asn)
                    {
                        state.known_origins.remove(&evict_asn);
                    }
                    state
                        .known_origins
                        .insert(ctx.origin_asn, (ctx.now, ctx.now));
                    (ctx.now, true)
                }
            } else {
                (ctx.now, false)
            };

        // Emit once per (prefix, new_asn) when a non-sibling, non-provider ASN takes over
        // an exact historical prefix so the async seizure/RDAP tracker can evaluate bulk takeovers.
        if newly_observed_origin
            && historical_origin_asn != 0
            && historical_origin_exact
            && ctx.origin_asn != 0
            && ctx.origin_asn != historical_origin_asn
            && !self.is_likely_sibling(ctx.origin_asn, historical_origin_asn)
            && !raw_path.contains(&historical_origin_asn)
            && !self.is_provider(historical_origin_asn, ctx.origin_asn)
            && !self.is_provider(ctx.origin_asn, historical_origin_asn)
            && let Some(tx) = self.seizure_tx.read().as_ref()
        {
            let _ = tx.try_send(crate::seizures::OriginTakeoverSample {
                new_asn: ctx.origin_asn,
                old_asn: historical_origin_asn,
                prefix: prefix.clone(),
                prefix_net: ctx.prefix_net,
                lat,
                lon,
                city: city.as_ref().map(|c| c.to_string()),
                country: country.as_ref().map(|c| c.to_string()),
                timestamp: ctx.now,
                new_as_name: self.get_as_name(ctx.origin_asn).unwrap_or_default(),
                new_as_org: self.get_as_org(ctx.origin_asn).unwrap_or_default(),
                new_as_country: self.get_as_country(ctx.origin_asn).unwrap_or_default(),
                old_as_name: self.get_as_name(historical_origin_asn).unwrap_or_default(),
            });
        }

        if !ctx.is_withdrawal
            && ctx.origin_asn != 0
            && historical_origin_asn != 0
            && ctx.origin_asn != historical_origin_asn
        {
            let rpki_status = self.rpki_validate(ctx.origin_asn, &prefix);
            let is_parent_transiting_subprefix =
                !historical_origin_exact && raw_path.contains(&historical_origin_asn);

            // Check if ctx.origin_asn has been the sole established origin for > 1h (permanent IP transfer)
            let is_established_transfer = if rpki_status == 3 && historical_origin_exact {
                let mut new_origin_peers = 0usize;
                let mut old_origin_peers = 0usize;
                let mut oldest_new_ts = i64::MAX;
                for attr in state.peer_last_attrs.values() {
                    if attr.withdrawn {
                        continue;
                    }
                    if attr.origin_asn == ctx.origin_asn {
                        new_origin_peers += 1;
                        if attr.last_update_ts > 0 && attr.last_update_ts < oldest_new_ts {
                            oldest_new_ts = attr.last_update_ts;
                        }
                    } else if attr.origin_asn == historical_origin_asn {
                        old_origin_peers += 1;
                    }
                }
                old_origin_peers == 0
                    && new_origin_peers >= 5
                    && oldest_new_ts < i64::MAX
                    && ctx.now - oldest_new_ts >= 3600
            } else {
                false
            };

            if rpki_status == 1 || is_parent_transiting_subprefix || is_established_transfer {
                state.historical_origin_asn = ctx.origin_asn;
                state.historical_origin_exact = true;
                historical_origin_asn = ctx.origin_asn;
                historical_origin_exact = true;
                self_heal_seen = true;
            }
        }

        let (mut result, needs_timer, confirmed_flaps, has_active) = self.evaluate_prefix_state(
            &prefix,
            state,
            historical_origin_asn,
            historical_origin_exact,
            origin_first_seen_ts,
            resolved_asn,
            ctx,
            raw_path,
            returned,
            path_changed,
            lat,
            lon,
            city.clone(),
            country.clone(),
            old_classified_type,
        );

        let is_volatile_anomaly_transition = state.classified_type != old_classified_type
            && matches!(
                state.classified_type,
                ClassificationType::Outage
                    | ClassificationType::Hijack
                    | ClassificationType::RouteLeak
                    | ClassificationType::Flap
            );

        let should_record_country_anomalous =
            is_volatile_anomaly_transition && country.as_ref().is_some_and(|c| !c.is_empty());

        if result.is_none() && state.classified_type != old_classified_type {
            result = Some(PendingEvent {
                prefix: prefix.clone(),
                prefix_net: ctx.prefix_net,
                asn: resolved_asn,
                as_name: self.get_as_name(resolved_asn).unwrap_or_default(),
                peer_ip: ctx.peer.to_string(),
                historical_asn: historical_origin_asn,
                timestamp: ctx.now,
                classification_type: state.classified_type,
                old_classification: old_classified_type,
                incident_id: state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string()),
                incident_start_time: state.classified_time_ts,
                leak_detail: if state.leak_type != LeakType::None {
                    Some(LeakDetail {
                        leak_type: state.leak_type,
                        leaker_asn: state.leaker_asn,
                        victim_asn: state.victim_asn,
                        leaker_as_name: self.get_as_name(state.leaker_asn).unwrap_or_default(),
                        victim_as_name: self.get_as_name(state.victim_asn).unwrap_or_default(),
                        leaker_rpki_status: self.rpki_validate(state.leaker_asn, &prefix),
                        victim_rpki_status: self.rpki_validate(state.victim_asn, &prefix),
                    })
                } else {
                    None
                },
                anomaly_details: None,
                source: ctx.source.clone(),
                lat,
                lon,
                city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                num_flaps: confirmed_flaps,
            });
            if state.classified_type == ClassificationType::None {
                state.active_incident_id = None;
            }
        } else if result.is_none() && state.classified_type != ClassificationType::None {
            let emitted_classification = if state.classified_type == ClassificationType::RouteLeak
                || state.classified_type == ClassificationType::MinorRouteLeak
                || state.classified_type == ClassificationType::Hijack
                || (state.classified_type == ClassificationType::DDoSMitigation
                    && !self.is_ddos_mitigation(&prefix, ctx))
                || (state.classified_type == ClassificationType::Flap && confirmed_flaps == 0)
                || (state.classified_type == ClassificationType::PathHunting && !path_changed)
            {
                ClassificationType::Discovery
            } else {
                state.classified_type
            };

            result = Some(PendingEvent {
                prefix: prefix.clone(),
                prefix_net: ctx.prefix_net,
                asn: resolved_asn,
                as_name: self.get_as_name(resolved_asn).unwrap_or_default(),
                peer_ip: ctx.peer.to_string(),
                historical_asn: historical_origin_asn,
                timestamp: if confirmed_flaps > 0 {
                    state.last_confirmed_flap
                } else {
                    ctx.now
                },
                classification_type: emitted_classification,
                old_classification: emitted_classification,
                incident_id: state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string()),
                incident_start_time: state.classified_time_ts,
                leak_detail: if state.leak_type != LeakType::None {
                    Some(LeakDetail {
                        leak_type: state.leak_type,
                        leaker_asn: state.leaker_asn,
                        victim_asn: state.victim_asn,
                        leaker_as_name: self.get_as_name(state.leaker_asn).unwrap_or_default(),
                        victim_as_name: self.get_as_name(state.victim_asn).unwrap_or_default(),
                        leaker_rpki_status: self.rpki_validate(state.leaker_asn, &prefix),
                        victim_rpki_status: self.rpki_validate(state.victim_asn, &prefix),
                    })
                } else {
                    None
                },
                anomaly_details: None,
                source: ctx.source.clone(),
                lat,
                lon,
                city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                num_flaps: confirmed_flaps,
            });
        }

        let mut should_record_seen = self_heal_seen
            || (!ctx.is_withdrawal && historical_origin_asn == 0 && ctx.origin_asn != 0);

        if result.is_none() && !ctx.is_withdrawal && historical_origin_asn == 0 {
            result = Some(PendingEvent {
                prefix: prefix.clone(),
                prefix_net: ctx.prefix_net,
                asn: resolved_asn,
                as_name: self.get_as_name(resolved_asn).unwrap_or_default(),
                peer_ip: ctx.peer.to_string(),
                historical_asn: 0,
                timestamp: ctx.now,
                classification_type: ClassificationType::Discovery,
                old_classification: ClassificationType::None,
                incident_id: state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string()),
                incident_start_time: state.classified_time_ts,
                leak_detail: None,
                anomaly_details: None,
                source: ctx.source.clone(),
                lat,
                lon,
                city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                num_flaps: confirmed_flaps,
            });
            should_record_seen = true;
        }

        let db_op = if self.state_db.is_some() {
            let class_changed = state.classified_type != old_classified_type;
            let is_brand_new = prev_update_ts == 0 && !ctx.is_withdrawal;
            if !has_active && ctx.now - prev_update_ts > 86400 {
                Some((None, 0i64, 0i32, 0u32))
            } else if class_changed
                || is_brand_new
                || (confirmed_flaps > 0 && ctx.now - state.last_db_persist_ts >= 30)
            {
                state.last_db_persist_ts = ctx.now;
                serde_json::to_string(&*state).ok().map(|data| {
                    let p_asn = if ctx.origin_asn != 0 {
                        ctx.origin_asn
                    } else if state.last_origin_asn != 0 {
                        state.last_origin_asn
                    } else {
                        state.historical_origin_asn
                    };
                    (
                        Some(data),
                        state.last_update_ts,
                        state.classified_type as i32,
                        p_asn,
                    )
                })
            } else {
                None
            }
        } else {
            None
        };

        // Release shard lock before external map/DB operations
        drop(states);

        if let Some(ref db) = self.state_db {
            if should_record_seen
                && let Some(net) = ctx.prefix_net.or_else(|| IpNet::from_str(&prefix).ok())
                && DiskTrie::is_valid_bgp_seen_prefix(net)
            {
                db.record_seen(net, ctx.origin_asn);
            }
            if let Some((data_opt, ts, c_type, p_asn)) = db_op {
                match data_opt {
                    Some(data) => db.upsert_prefix_state(&prefix, &data, ts, c_type, p_asn),
                    None => db.delete_prefix(&prefix),
                }
            }
        }

        if !ctx.is_withdrawal && !raw_path.is_empty() {
            self.record_path_stats(raw_path, &prefix, resolved_asn, ctx.now);
        }

        if should_record_country_total && let Some(ref c) = country {
            let country_code = c.as_str();
            if let Some(map) = self.country_total_prefixes.get(country_code) {
                map.write().insert(prefix.clone(), ctx.now);
            } else {
                let map = parking_lot::RwLock::new(HashMap::new());
                map.write().insert(prefix.clone(), ctx.now);
                self.country_total_prefixes.insert((**c).clone(), map);
            }
        }

        if should_record_country_anomalous && let Some(ref c) = country {
            self.record_country_anomalous(c.as_str(), prefix.clone(), ctx.now);
        }

        (result, needs_timer)
    }

    fn record_country_anomalous(&self, country_code: &str, prefix: String, now: i64) {
        if let Some(map) = self.country_anomalous_prefixes.get(country_code) {
            map.write().insert(prefix, now);
        } else {
            let map = parking_lot::RwLock::new(HashMap::new());
            map.write().insert(prefix, now);
            self.country_anomalous_prefixes
                .insert(country_code.to_string(), map);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_prefix_state(
        &self,
        prefix: &str,
        state: &mut PrefixState,
        historical_origin_asn: u32,
        historical_origin_exact: bool,
        origin_first_seen_ts: i64,
        resolved_asn: u32,
        ctx: &MessageContext,
        raw_path: &[u32],
        returned: bool,
        path_changed: bool,
        lat: f32,
        lon: f32,
        city: Option<SharedStr>,
        country: Option<SharedStr>,
        old_classified_type: ClassificationType,
    ) -> (Option<PendingEvent>, bool, u32, bool) {
        let stats = self.aggregate_recent_buckets(state, ctx.now);

        let has_active = stats.unique_peers_count != 0;

        let outage_metrics = self.evaluate_outage_metrics(state, ctx.now);
        if outage_metrics.meets_threshold {
            if state.outage_candidate_ts.is_none() {
                state.outage_candidate_ts = Some(ctx.now);
            }
        } else {
            state.outage_candidate_ts = None;
            state.outage_timer_scheduled = false;
        }

        let bgpkit_ver = self.bgpkit_version.load(Ordering::Relaxed);
        let is_bogon = match state.cached_bogon {
            Some((v, val)) if v == bgpkit_ver => val,
            _ => {
                let val = self.is_bogon(prefix, ctx);
                state.cached_bogon = Some((bgpkit_ver, val));
                val
            }
        };

        let outage_candidate_ts = state.outage_candidate_ts;
        let timer_already_scheduled = state.outage_timer_scheduled;
        let historical_last_seen_ts = if historical_origin_asn != 0 && historical_origin_exact {
            state
                .known_origins
                .get(&historical_origin_asn)
                .map(|&(_, last_ts)| last_ts)
                .unwrap_or(0)
        } else {
            0
        };

        let (event_opt, needs_timer) = self.find_critical_anomaly(
            prefix,
            &stats,
            &state.peer_last_attrs,
            ctx,
            raw_path,
            returned,
            path_changed,
            is_bogon,
            historical_origin_asn,
            historical_origin_exact,
            historical_last_seen_ts,
            origin_first_seen_ts,
            resolved_asn,
            lat,
            lon,
            city,
            country,
            outage_candidate_ts,
            outage_metrics,
            timer_already_scheduled,
            state.last_confirmed_flap,
            state.active_incident_id.as_ref(),
            state.classified_type,
        );

        if needs_timer {
            state.outage_timer_scheduled = true;
        }

        let confirmed_flaps = event_opt.as_ref().map_or(0, |event| event.num_flaps);
        if let Some(mut event) = event_opt {
            if confirmed_flaps != 0 {
                state.last_confirmed_flap = event.timestamp;
            }
            // Only transition if the new state has higher priority than the current active state.
            // If the current state is None, any detected anomaly is a transition.
            if state.classified_type != ClassificationType::None {
                if event.classification_type.priority() < state.classified_type.priority() {
                    return (None, needs_timer, confirmed_flaps, has_active);
                }
                if event.classification_type == state.classified_type {
                    if !matches!(
                        event.classification_type,
                        ClassificationType::Hijack | ClassificationType::Outage
                    ) {
                        state.classified_time_ts = event.timestamp;
                    }
                    return (None, needs_timer, confirmed_flaps, has_active);
                }
            }

            event.old_classification = old_classified_type;
            let is_new_bad = matches!(
                event.classification_type,
                ClassificationType::Hijack
                    | ClassificationType::RouteLeak
                    | ClassificationType::MinorRouteLeak
                    | ClassificationType::Outage
            );
            let is_old_bad = matches!(
                old_classified_type,
                ClassificationType::Hijack
                    | ClassificationType::RouteLeak
                    | ClassificationType::MinorRouteLeak
                    | ClassificationType::Outage
            );
            if is_new_bad && !is_old_bad {
                state.active_incident_id = Some(uuid::Uuid::new_v4().to_string().into());
                event.incident_id = state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string());
                event.incident_start_time = ctx.now;
            } else if !is_new_bad && is_old_bad {
                event.incident_id = state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string());
                event.incident_start_time = state.classified_time_ts;
                state.active_incident_id = None;
            } else if is_new_bad && is_old_bad && old_classified_type != event.classification_type {
                state.active_incident_id = Some(uuid::Uuid::new_v4().to_string().into());
                event.incident_id = state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string());
                event.incident_start_time = ctx.now;
            } else {
                event.incident_id = state
                    .active_incident_id
                    .as_ref()
                    .map(|s: &SharedStr| s.to_string());
                event.incident_start_time = if state.classified_time_ts == 0 {
                    ctx.now
                } else {
                    state.classified_time_ts
                };
            }
            state.classified_type = event.classification_type;
            state.classified_time_ts = event.timestamp;
            if let Some(ref ld) = event.leak_detail {
                state.leak_type = ld.leak_type;
                state.leaker_asn = ld.leaker_asn;
                state.victim_asn = ld.victim_asn;
            }
            return (Some(event), needs_timer, confirmed_flaps, has_active);
        }
        (None, needs_timer, confirmed_flaps, has_active)
    }

    #[allow(clippy::too_many_arguments)]
    fn find_critical_anomaly(
        &self,
        prefix: &str,
        s: &AggregatedStats,
        peer_last_attrs: &HashMap<SharedStr, LastAttrs>,
        ctx: &MessageContext,
        raw_path: &[u32],
        returned: bool,
        path_changed: bool,
        is_bogon: bool,
        historical_origin_asn: u32,
        historical_origin_exact: bool,
        historical_last_seen_ts: i64,
        origin_first_seen_ts: i64,
        resolved_asn: u32,
        lat: f32,
        lon: f32,
        city: Option<SharedStr>,
        country: Option<SharedStr>,
        outage_candidate_ts: Option<i64>,
        outage_metrics: OutageMetrics,
        timer_already_scheduled: bool,
        last_confirmed_flap: i64,
        active_incident_id: Option<&SharedStr>,
        old_classified_type: ClassificationType,
    ) -> (Option<PendingEvent>, bool) {
        let mut needs_timer = false;
        let mut best: Option<PendingEvent> = None;
        let min_priority = old_classified_type.priority();

        let mut as_name_cache: Option<String> = None;
        let mut get_resolved_as_name = || -> String {
            as_name_cache
                .get_or_insert_with(|| self.get_as_name(resolved_asn).unwrap_or_default())
                .clone()
        };

        // 1. Hijack (100)
        // Only flag fresh origin changes when:
        // - Origin is newly observed (within 600s of first sighting, preventing steady-state MOAS / stale ROA loops)
        // - Origin differs from historical ASN, isn't a sibling or direct provider/customer, and historical ASN is NOT transiting it
        // - Either RPKI is Invalid (2) AND the historical origin is RPKI Valid (1) (catches exact & sub-prefix hijacks while filtering stale/broken ROAs),
        //   OR RPKI is Unknown (3) with an EXACT prefix match, >= 10 hosts, >= 60s persistence (filters brief MOAS blips),
        //   and a recently active historical victim (active peer or seen within 6h, filtering transfers/consolidations/seizures).
        // - In production (state_db present), wait until RPKI is loaded (rpki_status != 0).
        let origin_age = ctx.now - origin_first_seen_ts;
        let is_fresh_origin = origin_age <= 600;
        if !ctx.is_withdrawal
            && is_fresh_origin
            && historical_origin_asn != 0
            && ctx.origin_asn != 0
            && ctx.origin_asn != historical_origin_asn
            && !self.is_likely_sibling(ctx.origin_asn, historical_origin_asn)
            && !raw_path.contains(&historical_origin_asn)
            && !self.is_provider(historical_origin_asn, ctx.origin_asn)
            && !self.is_provider(ctx.origin_asn, historical_origin_asn)
        {
            let rpki_status = self.rpki_validate(ctx.origin_asn, prefix);
            let victim_rpki_status = self.rpki_validate(historical_origin_asn, prefix);
            let min_hosts = match rpki_status {
                // High-confidence: attacker is RPKI Invalid and historical victim holds a Valid ROA
                2 if victim_rpki_status == 1 => Some(5usize),
                // No ROA: require exact match, sustained >= 60s, and a recently active historical origin
                3 if historical_origin_exact && origin_age >= 60 => {
                    let victim_active_peer = peer_last_attrs
                        .values()
                        .any(|attr| !attr.withdrawn && attr.origin_asn == historical_origin_asn);
                    let victim_recently_seen =
                        historical_last_seen_ts > 0 && ctx.now - historical_last_seen_ts <= 21_600;
                    if victim_active_peer || victim_recently_seen {
                        Some(10usize)
                    } else {
                        None
                    }
                }
                // Unit tests without RPKI loaded
                0 if self.state_db.is_none() && historical_origin_exact => Some(5usize),
                _ => None,
            };
            if let Some(required_hosts) = min_hosts {
                let cutoff = ctx.now - 3600;
                let mut hosts: FastStrSet<'_> = Default::default();
                let mut ctx_host_active = false;
                for attr in peer_last_attrs.values() {
                    if attr.withdrawn && attr.last_update_ts < cutoff {
                        continue;
                    }
                    if !attr.withdrawn {
                        if attr.host.as_str() == ctx.host.as_str() {
                            ctx_host_active = true;
                        }
                        if attr.origin_asn == ctx.origin_asn {
                            hosts.insert(attr.host.as_str());
                        }
                    }
                }
                if !ctx_host_active {
                    hosts.insert(ctx.host.as_str());
                }
                if hosts.len() >= required_hosts {
                    best = Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: ctx.now,
                        classification_type: ClassificationType::Hijack,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: Some(LeakDetail {
                            leak_type: LeakType::None,
                            leaker_asn: ctx.origin_asn,
                            victim_asn: historical_origin_asn,
                            leaker_as_name: self.get_as_name(ctx.origin_asn).unwrap_or_default(),
                            victim_as_name: self
                                .get_as_name(historical_origin_asn)
                                .unwrap_or_default(),
                            leaker_rpki_status: rpki_status,
                            victim_rpki_status,
                        }),
                        anomaly_details: None,
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 0,
                    });
                }
            }
        }

        // 2. Outage (90) - require multi-collector withdrawal consensus, holdoff, non-beacon, and no same-ASN covering supernet
        if outage_metrics.meets_threshold
            && resolved_asn != 0
            && let Some(cand_ts) = outage_candidate_ts
            && !is_beacon_or_research(
                ctx.prefix_net.or_else(|| IpNet::from_str(prefix).ok()),
                resolved_asn,
            )
            && !self.has_covering_same_asn_supernet(prefix, ctx.prefix_net, resolved_asn, ctx.now)
        {
            if ctx.now - cand_ts >= OUTAGE_HOLDOFF_SECS {
                if let Some(net) = ctx.prefix_net.or_else(|| IpNet::from_str(prefix).ok()) {
                    self.active_supernets.remove(&net);
                }
                if best
                    .as_ref()
                    .is_none_or(|b| b.classification_type.priority() < 90)
                {
                    best = Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: ctx.now,
                        classification_type: ClassificationType::Outage,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: None,
                        anomaly_details: Some(AnomalyDetails {
                            num_collectors: outage_metrics.recent_withdrawn_hosts,
                            num_peers: outage_metrics.recent_withdrawn_peers,
                            num_withdrawals: s.total_with,
                            ..Default::default()
                        }),
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 0,
                    });
                }
            } else if !timer_already_scheduled && min_priority < 90 {
                needs_timer = true;
            }
        }

        if best
            .as_ref()
            .is_some_and(|b| b.classification_type.priority() >= 90)
            || min_priority > 80
        {
            return (best, needs_timer);
        }

        // 3. Route Leak (80) & Minor Leak (60)
        // Check pure-integer AS path leak pattern BEFORE counting unique leaking hosts
        if !ctx.is_withdrawal
            && raw_path.len() >= 3
            && s.unique_peers_count >= 7
            && let Some((leak_type, leaker_asn, victim_asn)) =
                self.find_route_leak_candidate(raw_path)
        {
            let leaking_hosts = self.count_leaking_hosts(peer_last_attrs, ctx, leaker_asn);
            if leaking_hosts >= 7 {
                let classification = if leaking_hosts >= 15 {
                    ClassificationType::RouteLeak
                } else {
                    ClassificationType::MinorRouteLeak
                };
                if classification.priority() >= min_priority {
                    let ld = LeakDetail {
                        leak_type,
                        leaker_asn,
                        victim_asn,
                        leaker_as_name: self.get_as_name(leaker_asn).unwrap_or_default(),
                        victim_as_name: self.get_as_name(victim_asn).unwrap_or_default(),
                        leaker_rpki_status: self.rpki_validate(leaker_asn, prefix),
                        victim_rpki_status: self.rpki_validate(victim_asn, prefix),
                    };
                    best = Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: ctx.now,
                        classification_type: classification,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: Some(ld),
                        anomaly_details: None,
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 0,
                    });
                }
            }
        }

        // 4. Bogon (70) — overrides MinorRouteLeak (60) but not RouteLeak (80)
        if is_bogon
            && min_priority <= 70
            && best
                .as_ref()
                .is_none_or(|b| b.classification_type.priority() < 70)
        {
            best = Some(PendingEvent {
                prefix: prefix.to_string(),
                prefix_net: ctx.prefix_net,
                asn: resolved_asn,
                as_name: get_resolved_as_name(),
                peer_ip: ctx.peer.to_string(),
                historical_asn: historical_origin_asn,
                timestamp: ctx.now,
                classification_type: ClassificationType::Bogon,
                old_classification: ClassificationType::None,
                incident_id: None,
                incident_start_time: 0,
                leak_detail: None,
                anomaly_details: None,
                source: ctx.source.clone(),
                lat,
                lon,
                city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                num_flaps: 0,
            });
        }

        if best.is_some() || min_priority > 50 {
            return (best, needs_timer);
        }

        // 5. DDoS Mitigation (50)
        if !ctx.is_withdrawal && self.is_ddos_mitigation(prefix, ctx) {
            let is_host_route = ctx
                .prefix_net
                .or_else(|| IpNet::from_str(prefix).ok())
                .is_some_and(|n| match n {
                    IpNet::V4(v4) => v4.prefix_len() == 32,
                    IpNet::V6(v6) => v6.prefix_len() == 128,
                });
            if is_host_route
                || (s.unique_peers_count >= 3
                    && has_at_least_n_hosts(peer_last_attrs, ctx.now, true, 3))
            {
                return (
                    Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: ctx.now,
                        classification_type: ClassificationType::DDoSMitigation,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: None,
                        anomaly_details: None,
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 0,
                    }),
                    needs_timer,
                );
            }
        }

        if min_priority > 40 {
            return (None, needs_timer);
        }

        // A confirmed cycle needs two independent collectors, each with three
        // returns in the rolling 180s. Both must have withdrawn again since the
        // last confirmation, so additional witnesses cannot multiply the count.
        let total_known = s.unique_peers_count + s.withdrawn_peers_count;
        if returned && ctx.origin_asn != 0 && ctx.now > last_confirmed_flap {
            // Different collectors can report the same cycle out of timestamp order.
            // End the window at the newest return among those observations.
            let flap_ts = peer_last_attrs
                .values()
                .filter(|a| !a.withdrawn && a.origin_asn == ctx.origin_asn)
                .map(|a| a.returns[2])
                .max()
                .unwrap_or(ctx.now)
                .max(ctx.now);
            let mut flapping_hosts: FastStrSet<'_> = Default::default();
            for attr in peer_last_attrs.values() {
                if !attr.withdrawn
                    && attr.origin_asn == ctx.origin_asn
                    && attr.returns[0] > 0
                    && attr.returns[0] >= flap_ts - 180
                    && attr.withdrawal_ts > last_confirmed_flap
                    && attr.returns[2] >= attr.withdrawal_ts
                {
                    flapping_hosts.insert(attr.host.as_str());
                }
            }
            if flapping_hosts.len() >= 2 {
                return (
                    Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: flap_ts,
                        classification_type: ClassificationType::Flap,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: None,
                        anomaly_details: Some(AnomalyDetails {
                            num_collectors: flapping_hosts.len(),
                            num_peers: total_known,
                            num_withdrawals: s.total_with,
                            num_announcements: s.total_ann,
                            flap_count: s.total_flaps as usize,
                        }),
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 1,
                    }),
                    needs_timer,
                );
            }
        }

        if min_priority > 30 {
            return (None, needs_timer);
        }

        // 7. Path Hunting (30)
        // Require at least 2 independent active hosts/peers that EACH observed >= 2 path
        // changes with at least 1 path-length increase within the last 2 minutes.
        if !ctx.is_withdrawal && path_changed && s.unique_peers_count >= 2 {
            let path_cutoff = ctx.now - 120;
            let mut hunting_hosts: FastStrSet<'_> = Default::default();
            for attr in peer_last_attrs.values() {
                if !attr.withdrawn
                    && attr.recent_path_changes >= 2
                    && attr.recent_path_len_inc >= 1
                    && attr.path_window_start_ts >= path_cutoff
                    && attr.last_update_ts >= path_cutoff
                {
                    hunting_hosts.insert(attr.host.as_str());
                    if hunting_hosts.len() >= 2 {
                        break;
                    }
                }
            }
            if hunting_hosts.len() >= 2 {
                return (
                    Some(PendingEvent {
                        prefix: prefix.to_string(),
                        prefix_net: ctx.prefix_net,
                        asn: resolved_asn,
                        as_name: get_resolved_as_name(),
                        peer_ip: ctx.peer.to_string(),
                        historical_asn: historical_origin_asn,
                        timestamp: ctx.now,
                        classification_type: ClassificationType::PathHunting,
                        old_classification: ClassificationType::None,
                        incident_id: active_incident_id.map(|s| s.to_string()),
                        incident_start_time: 0,
                        leak_detail: None,
                        anomaly_details: None,
                        source: ctx.source.clone(),
                        lat,
                        lon,
                        city: city.as_ref().map(|s: &SharedStr| s.to_string()),
                        country: country.as_ref().map(|s: &SharedStr| s.to_string()),
                        num_flaps: 0,
                    }),
                    needs_timer,
                );
            }
        }

        (None, needs_timer)
    }

    fn aggregate_recent_buckets(&self, state: &PrefixState, now: i64) -> AggregatedStats {
        let mut s = AggregatedStats::new(now);
        let cutoff = now - 600;
        for (&ts, b) in &state.buckets {
            if ts < cutoff {
                continue;
            }
            if ts < s.earliest_ts {
                s.earliest_ts = ts;
            }
            s.total_ann += b.announcements;
            s.total_with += b.withdrawals;
            s.total_msgs += b.total_messages;
            s.path_changes += b.path_changes;
            s.path_len_inc += b.path_length_increases;
            s.path_len_dec += b.path_length_decreases;
            s.total_flaps += b.flaps;
        }
        let peer_cutoff = now - 3600;
        for attr in state.peer_last_attrs.values() {
            if attr.withdrawn {
                if attr.last_update_ts >= peer_cutoff {
                    s.withdrawn_peers_count += 1;
                }
            } else {
                s.unique_peers_count += 1;
            }
        }
        s
    }

    fn update_announcement_stats(
        &self,
        state: &mut PrefixState,
        minute_ts: i64,
        ctx: &MessageContext,
        session_key: &SharedStr,
    ) -> (bool, bool) {
        let (path_changed, len_inc, len_dec, returned) = if let Some(last) =
            state.peer_last_attrs.get_mut(session_key.as_ref())
        {
            let pc = last.path != ctx.path_str;
            let inc = if pc && ctx.path_len > last.last_path_len as usize {
                1
            } else {
                0
            };
            let dec = if pc && ctx.path_len < last.last_path_len as usize {
                1
            } else {
                0
            };
            let returned = last.withdrawn
                && last.withdrawal_ts > 0
                && ctx.now > last.returns[2]
                && last.origin_asn == ctx.origin_asn;
            if pc {
                last.path = ctx.path_str.clone();
                if last.path_window_start_ts == 0 || ctx.now - last.path_window_start_ts > 120 {
                    last.path_window_start_ts = ctx.now;
                    last.recent_path_changes = 1;
                    last.recent_path_len_inc = inc as u16;
                } else {
                    last.recent_path_changes = last.recent_path_changes.saturating_add(1);
                    last.recent_path_len_inc = last.recent_path_len_inc.saturating_add(inc as u16);
                }
            }
            if last.origin_asn != ctx.origin_asn {
                last.returns = [0; 3];
            } else if returned {
                // Source timestamps have second precision. Collapse same-second replays.
                last.returns.rotate_left(1);
                last.returns[2] = ctx.now;
            }
            last.last_path_len = ctx.path_len as i32;
            last.origin_asn = ctx.origin_asn;
            last.med = None;
            last.local_pref = None;
            last.last_update_ts = ctx.now;
            if last.host != ctx.host {
                last.host = ctx.host.clone();
            }
            last.withdrawn = false;
            (pc, inc, dec, returned)
        } else {
            // Cap peers to prevent memory explosion
            if state.peer_last_attrs.len() >= 100 {
                let key_to_remove = state
                    .peer_last_attrs
                    .iter()
                    .find(|(_, v)| v.withdrawn)
                    .map(|(k, _)| k.clone())
                    .or_else(|| state.peer_last_attrs.keys().next().cloned());
                if let Some(k) = key_to_remove {
                    state.peer_last_attrs.remove(&k);
                }
            }
            state.peer_last_attrs.insert(
                session_key.clone(),
                LastAttrs {
                    path: ctx.path_str.clone(),
                    last_path_len: ctx.path_len as i32,
                    origin_asn: ctx.origin_asn,
                    med: None,
                    local_pref: None,
                    last_update_ts: ctx.now,
                    host: ctx.host.clone(),
                    withdrawn: false,
                    returns: [0; 3],
                    withdrawal_ts: 0,
                    recent_path_changes: 0,
                    recent_path_len_inc: 0,
                    path_window_start_ts: 0,
                },
            );
            (false, 0, 0, false)
        };

        let bucket = state.buckets.entry(minute_ts).or_default();
        bucket.announcements += 1;
        if returned {
            bucket.flaps += 1;
        }
        if path_changed {
            bucket.path_changes += 1;
            bucket.path_length_increases += len_inc;
            bucket.path_length_decreases += len_dec;
        }
        (returned, path_changed)
    }

    fn get_historical_asn(&self, prefix: &str, prefix_net: Option<IpNet>) -> (u32, bool) {
        if let Some(ref seen_db) = self.seen_db
            && let Some(net) = prefix_net.or_else(|| IpNet::from_str(prefix).ok())
        {
            match net {
                IpNet::V4(v4) => {
                    let plen = v4.prefix_len();
                    if plen < 8 {
                        return (0, false);
                    }
                    if let Ok(Some((matched_len, val))) =
                        seen_db.lookup_lpm_v4_bounded(v4.network(), plen, 8)
                        && val.len() == 4
                    {
                        return (
                            u32::from_be_bytes(val.try_into().unwrap()),
                            matched_len == plen,
                        );
                    }
                }
                IpNet::V6(v6) => {
                    let plen = v6.prefix_len();
                    if plen < 16 {
                        return (0, false);
                    }
                    if let Ok(Some((matched_len, val))) =
                        seen_db.lookup_lpm_v6_bounded(v6.network(), plen, 16)
                        && val.len() == 4
                    {
                        return (
                            u32::from_be_bytes(val.try_into().unwrap()),
                            matched_len == plen,
                        );
                    }
                }
            }
        }
        (0, false)
    }

    fn is_bogon(&self, prefix: &str, ctx: &MessageContext) -> bool {
        if let Some(bgpkit) = self.bgpkit.read().clone()
            && let Ok(is_bogon) = bgpkit.bogons_match(prefix)
        {
            return is_bogon;
        }

        // Fallback local checks if bogons list is not loaded or missing
        if let Some(net) = ctx.prefix_net.or_else(|| IpNet::from_str(prefix).ok()) {
            let addr = net.addr();
            if addr.is_loopback() || addr.is_multicast() || addr.is_unspecified() {
                return true;
            }
            if let IpAddr::V4(v4) = addr {
                if v4.is_private() || v4.is_link_local() {
                    return true;
                }
                let o = v4.octets();
                if (o[0] == 100 && (o[1] & 0b11000000) == 64)
                    || (o[0] == 192 && o[1] == 0 && o[2] == 2)
                    || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                    || (o[0] == 203 && o[1] == 0 && o[2] == 113)
                {
                    return true;
                }
            } else if let IpAddr::V6(v6) = addr
                && v6.is_unicast_link_local()
            {
                return true;
            }
        }

        false
    }

    #[inline]
    fn is_provider(&self, provider: u32, customer: u32) -> bool {
        self.provider_db.contains_key(&(provider, customer))
    }

    fn update_provider_info(&self, raw_path: &[u32]) {
        let mut prev = 0u32;
        let mut prev_flags = 0u8;
        for &asn in raw_path {
            if asn == prev {
                continue;
            }
            let cur_flags = if asn != 0 { self.get_as_flags(asn) } else { 0 };
            if prev != 0
                && (prev_flags & AS_FLAG_TIER1) != 0
                && (cur_flags & AS_FLAG_TIER1) == 0
                && !self.provider_db.contains_key(&(prev, asn))
            {
                self.provider_db.insert((prev, asn), ());
            }
            prev = asn;
            prev_flags = cur_flags;
        }
    }

    pub fn expire_prepended_path(&self, now: i64) {
        let expired = self
            .max_prepended_path
            .read()
            .as_ref()
            .is_some_and(|p| now - p.recorded_at >= 3600);
        if expired {
            let mut cur = self.max_prepended_path.write();
            if cur.as_ref().is_some_and(|p| now - p.recorded_at >= 3600) {
                *cur = None;
                self.max_prepend_count.store(0, Ordering::Relaxed);
            }
        }
    }

    fn record_path_stats(&self, raw_path: &[u32], prefix: &str, origin_asn: u32, now: i64) {
        if let Some(&last) = raw_path.last()
            && let Some(&upstream) = raw_path.iter().rev().skip(1).find(|&&a| a != last)
            && upstream != origin_asn
            && is_public_asn(upstream)
        {
            if let Some(counter) = self.upstream_transits.get(&upstream) {
                counter.fetch_add(1, Ordering::Relaxed);
            } else {
                self.upstream_transits
                    .entry(upstream)
                    .or_insert_with(|| AtomicU64::new(0))
                    .fetch_add(1, Ordering::Relaxed);
            }
        }

        let path_len = raw_path.len() as u32;
        if path_len >= 4 {
            // Find the longest consecutive run of the same public ASN (true AS-path prepending)
            let mut best_run = 0u32;
            let mut best_asn = 0u32;
            let mut cur_asn = 0u32;
            let mut cur_run = 0u32;
            for &asn in raw_path {
                if asn == cur_asn {
                    cur_run += 1;
                } else {
                    cur_asn = asn;
                    cur_run = 1;
                }
                if cur_run > best_run && is_public_asn(asn) {
                    best_run = cur_run;
                    best_asn = asn;
                }
            }

            if best_run >= 3 && best_run >= self.max_prepend_count.load(Ordering::Relaxed) {
                let mut cur = self.max_prepended_path.write();
                let should_update = match *cur {
                    Some(ref p) => {
                        now - p.recorded_at >= 3600
                            || best_run > p.prepend_count
                            || (best_run == p.prepend_count && path_len > p.path_length)
                    }
                    None => true,
                };
                if should_update {
                    self.max_prepend_count.store(best_run, Ordering::Relaxed);
                    *cur = Some(PrependingRecord {
                        asn: best_asn,
                        prefix: prefix.to_string(),
                        path_length: path_len,
                        prepend_count: best_run,
                        recorded_at: now,
                    });
                }
            }
        }
    }

    fn find_route_leak_candidate(&self, raw_path: &[u32]) -> Option<(LeakType, u32, u32)> {
        // Dedup consecutive ASNs into a stack buffer (avoid heap alloc for normal paths <= 32)
        let mut stack_buf = [0u32; 32];
        let mut stack_len = 0usize;
        let mut heap_buf: Option<Vec<u32>> = None;

        for &asn in raw_path {
            if let Some(ref mut v) = heap_buf {
                if v.last() != Some(&asn) {
                    v.push(asn);
                }
            } else if stack_len == 0 || stack_buf[stack_len - 1] != asn {
                if stack_len < stack_buf.len() {
                    stack_buf[stack_len] = asn;
                    stack_len += 1;
                } else {
                    let mut v = Vec::with_capacity(raw_path.len());
                    v.extend_from_slice(&stack_buf);
                    v.push(asn);
                    heap_buf = Some(v);
                }
            }
        }

        let path: &[u32] = match heap_buf {
            Some(ref v) => v.as_slice(),
            None => &stack_buf[..stack_len],
        };

        if path.len() < 3 {
            return None;
        }

        // 1. Hairpin Turn (Tier-1 Provider -> Customer -> Tier-1 Provider)
        for i in 0..path.len() - 2 {
            let (p1, p2, p3) = (path[i], path[i + 1], path[i + 2]);
            if p1 != p3
                && p1 != p2
                && p2 != p3
                && self.is_provider(p1, p2)
                && self.is_provider(p3, p2)
                && !self.is_likely_sibling(p1, p2)
                && !self.is_likely_sibling(p2, p3)
            {
                return Some((LeakType::Hairpin, p2, p1));
            }
        }

        // 2. Valley-Free Violation: Tier-1 -> non-Tier-1 -> Tier-1
        for i in 0..path.len() - 2 {
            let (p1, p2, p3) = (path[i], path[i + 1], path[i + 2]);
            if p1 != p3
                && p1 != p2
                && p2 != p3
                && self.is_tier1(p1)
                && !self.is_tier1(p2)
                && self.is_tier1(p3)
                && !self.is_likely_sibling(p1, p2)
                && !self.is_likely_sibling(p2, p3)
            {
                return Some((LeakType::ValleyFreeViolation, p2, p3));
            }
        }

        None
    }

    fn count_leaking_hosts(
        &self,
        peer_last_attrs: &HashMap<SharedStr, LastAttrs>,
        ctx: &MessageContext,
        target_leaker: u32,
    ) -> usize {
        let cutoff = ctx.now - 3600;
        let mut hosts: FastStrSet<'_> = Default::default();
        let mut ctx_host_counted = false;
        let mut path_buf = Vec::with_capacity(16);
        for attr in peer_last_attrs.values() {
            if attr.withdrawn || attr.last_update_ts < cutoff || attr.path.is_empty() {
                continue;
            }
            path_buf.clear();
            for tok in attr.path.split_ascii_whitespace() {
                if let Ok(asn) = tok.parse::<u32>() {
                    path_buf.push(asn);
                }
            }
            if let Some((_, leaker, _)) = self.find_route_leak_candidate(&path_buf)
                && leaker == target_leaker
            {
                if attr.host.as_str() == ctx.host.as_str() {
                    ctx_host_counted = true;
                }
                hosts.insert(attr.host.as_str());
            }
        }
        if !ctx_host_counted {
            hosts.insert(ctx.host.as_str());
        }
        hosts.len()
    }

    #[inline]
    fn is_ddos_mitigation(&self, prefix: &str, ctx: &MessageContext) -> bool {
        if ctx.is_withdrawal {
            return false;
        }
        let eligible_len = ctx
            .prefix_net
            .or_else(|| IpNet::from_str(prefix).ok())
            .is_none_or(|n| match n {
                IpNet::V4(v4) => v4.prefix_len() >= 24,
                IpNet::V6(v6) => v6.prefix_len() >= 48,
            });
        eligible_len && ctx.blackhole_tags.is_some()
    }
    fn is_likely_sibling(&self, asn1: u32, asn2: u32) -> bool {
        if asn1 == asn2 {
            return true;
        }

        if let Some(bgpkit) = self.bgpkit.read().clone()
            && let Ok(are_siblings) = bgpkit.asinfo_are_siblings(asn1, asn2)
            && are_siblings
        {
            return true;
        }

        if let (Some(o1), Some(o2)) = (self.get_as_org(asn1), self.get_as_org(asn2))
            && !o1.is_empty()
            && o1.eq_ignore_ascii_case(&o2)
        {
            return true;
        }
        if let (Some(n1), Some(n2)) = (self.get_as_name(asn1), self.get_as_name(asn2)) {
            let (n1l, n2l) = (n1.to_lowercase(), n2.to_lowercase());
            let common = [
                "china telecom",
                "china unicom",
                "china mobile",
                "chinanet",
                "google",
                "cloudflare",
                "amazon",
                "akamai",
                "microsoft",
                "fastly",
                "oracle",
                "alibaba",
                "tencent",
                "ovh",
                "hetzner",
                "verizon",
                "comcast",
                "deutsche telekom",
                "telefonica",
                "vodafone",
                "orange",
            ];
            for c in common {
                if n1l.contains(c) && n2l.contains(c) {
                    return true;
                }
            }
        }
        false
    }

    #[inline]
    fn get_as_flags(&self, asn: u32) -> u8 {
        if let Some(flags) = self.bgpkit_cache.as_flags.get(&asn) {
            return *flags;
        }

        let mut flags = 0u8;
        if matches!(
            asn,
            174 | 209
                | 701
                | 1239
                | 1299
                | 2828
                | 2914
                | 3257
                | 3320
                | 3356
                | 3549
                | 3561
                | 5511
                | 6453
                | 6461
                | 6762
                | 7018
                | 12956
        ) {
            flags |= AS_FLAG_TIER1;
        }
        if matches!(
            asn,
            15169 | 16509 | 8075 | 13335 | 20940 | 14618 | 32934 | 16276
        ) {
            flags |= AS_FLAG_LARGE;
        }

        let has_bgpkit = if let Some(bgpkit) = self.bgpkit.read().clone() {
            if let Ok(Some(info)) = bgpkit.asinfo_get(asn) {
                if let Some(hegemony) = info.hegemony
                    && (hegemony.ipv4 > 0.01 || hegemony.ipv6 > 0.01)
                {
                    flags |= AS_FLAG_LARGE;
                }
                if let Some(pop) = info.population
                    && (pop.percent_global > 0.01 || pop.user_count > 10_000_000)
                {
                    flags |= AS_FLAG_LARGE;
                }
            }
            true
        } else {
            false
        };

        if has_bgpkit {
            self.bgpkit_cache.as_flags.insert(asn, flags);
        }
        flags
    }

    #[inline]
    fn is_tier1(&self, asn: u32) -> bool {
        (self.get_as_flags(asn) & AS_FLAG_TIER1) != 0
    }

    pub fn get_as_name(&self, asn: u32) -> Option<String> {
        if asn == 0 {
            return None;
        }
        if let Some(res) = self.bgpkit_cache.as2name.get(&asn) {
            return res.clone();
        }
        if let Some(bgpkit) = self.bgpkit.read().clone() {
            let name = bgpkit.asinfo_get(asn).ok().flatten().and_then(|i| {
                // Prefer Org name if it exists and is descriptive
                if let Some(org) = &i.as2org {
                    if !org.org_name.is_empty() {
                        return Some(org.org_name.clone());
                    }
                }

                // Fallback to name if it's not empty and doesn't just repeat the ASN
                if !i.name.is_empty() {
                    let name_upper = i.name.to_uppercase();
                    let asn_str = format!("AS{}", asn);
                    if name_upper != asn_str && name_upper != format!("AS {}", asn) {
                        return Some(i.name.clone());
                    }
                }

                // Last resort: if we have any name at all
                if !i.name.is_empty() {
                    Some(i.name.clone())
                } else {
                    i.as2org.as_ref().map(|o| o.org_name.clone())
                }
            });

            self.bgpkit_cache.as2name.insert(asn, name.clone());
            return name;
        }
        None
    }

    pub fn get_as_org(&self, asn: u32) -> Option<String> {
        if asn == 0 {
            return None;
        }
        if let Some(res) = self.bgpkit_cache.as2org.get(&asn) {
            return res.clone();
        }
        if let Some(bgpkit) = self.bgpkit.read().clone() {
            let org = bgpkit
                .asinfo_get(asn)
                .ok()
                .flatten()
                .and_then(|i| i.as2org.map(|o| o.org_name));

            self.bgpkit_cache.as2org.insert(asn, org.clone());
            return org;
        }
        None
    }

    pub fn get_as_country(&self, asn: u32) -> Option<String> {
        if asn == 0 {
            return None;
        }
        if let Some(bgpkit) = self.bgpkit.read().clone()
            && let Ok(Some(info)) = bgpkit.asinfo_get(asn)
            && info.country.len() == 2
        {
            return Some(info.country.to_uppercase());
        }
        None
    }

    /// Estimate the dominant geographic city/country for a set of ASNs by weighting
    /// all active routed prefixes in memory by IPv4 address space (and 256 per IPv6 prefix).
    pub fn resolve_asns_top_location(
        &self,
        asns: &[u32],
        country_filter: Option<&str>,
    ) -> Option<AsnGeoPresence> {
        let target_asns: HashSet<u32> = asns.iter().copied().filter(|&a| a != 0).collect();
        if target_asns.is_empty() {
            return None;
        }
        let filter_cc = country_filter
            .map(|c| c.trim().split('-').next().unwrap_or("").to_uppercase())
            .filter(|c| c.len() == 2);

        let mut city_weights: HashMap<(String, String), (u64, f64, f64)> = HashMap::new();
        let mut country_weights: HashMap<String, u64> = HashMap::new();

        for shard in &self.shards {
            let guard = shard.lock();
            for (prefix_str, state) in guard.iter() {
                let matches_asn = target_asns.contains(&state.last_origin_asn)
                    || target_asns.contains(&state.historical_origin_asn);
                if !matches_asn {
                    continue;
                }
                let cc = state
                    .country
                    .as_deref()
                    .map(|s| s.trim().to_uppercase())
                    .unwrap_or_default();
                if let Some(ref req_cc) = filter_cc
                    && cc != *req_cc
                {
                    continue;
                }
                let weight: u64 = match IpNet::from_str(prefix_str) {
                    Ok(IpNet::V4(v4)) if v4.prefix_len() > 0 && v4.prefix_len() <= 32 => {
                        1u64 << (32 - v4.prefix_len())
                    }
                    Ok(IpNet::V6(_)) => 256,
                    _ => 256,
                };
                if let Some(ref city) = state.city
                    && !city.is_empty()
                    && (state.lat != 0.0 || state.lon != 0.0)
                {
                    let entry = city_weights
                        .entry((city.as_str().to_string(), cc.clone()))
                        .or_insert((0, 0.0, 0.0));
                    entry.0 = entry.0.saturating_add(weight);
                    entry.1 += state.lat as f64 * weight as f64;
                    entry.2 += state.lon as f64 * weight as f64;
                }
                if cc.len() == 2 {
                    let e = country_weights.entry(cc).or_insert(0);
                    *e = e.saturating_add(weight);
                }
            }
        }

        if let Some(((city, country), (w, sum_lat, sum_lon))) =
            city_weights
                .into_iter()
                .max_by(|((c1, co1), (w1, _, _)), ((c2, co2), (w2, _, _))| {
                    w1.cmp(w2)
                        .then_with(|| c2.cmp(c1))
                        .then_with(|| co2.cmp(co1))
                })
            && w > 0
        {
            return Some(AsnGeoPresence {
                lat: (sum_lat / w as f64) as f32,
                lon: (sum_lon / w as f64) as f32,
                city,
                country,
            });
        }

        if let Some((country, _)) = country_weights
            .into_iter()
            .max_by(|(c1, w1), (c2, w2)| w1.cmp(w2).then_with(|| c2.cmp(c1)))
        {
            return Some(AsnGeoPresence {
                lat: 0.0,
                lon: 0.0,
                city: String::new(),
                country,
            });
        }

        if filter_cc.is_none()
            && let Some(country) = asns.iter().find_map(|&asn| self.get_as_country(asn))
        {
            return Some(AsnGeoPresence {
                lat: 0.0,
                lon: 0.0,
                city: String::new(),
                country,
            });
        }

        None
    }

    /// Resolve a company/network name (from a Cloudflare outage without explicit ASNs)
    /// to matching active ASNs in the routing table using whole-word org/name matching.
    pub fn find_asns_by_name(&self, query: &str) -> Vec<u32> {
        let cleaned = normalize_company_query(query);
        if cleaned.len() < 3 {
            return Vec::new();
        }

        let mut active_asns: HashSet<u32> = HashSet::new();
        for shard in &self.shards {
            let guard = shard.lock();
            for (_, state) in guard.iter() {
                if state.last_origin_asn != 0 {
                    active_asns.insert(state.last_origin_asn);
                }
            }
        }

        let mut scored: Vec<(u8, u32)> = Vec::new();
        for asn in active_asns {
            let mut best_rank: u8 = 0;
            for candidate in [self.get_as_org(asn), self.get_as_name(asn)]
                .into_iter()
                .flatten()
            {
                let rank = company_match_rank(&cleaned, &candidate);
                if rank > best_rank {
                    best_rank = rank;
                }
            }
            if best_rank > 0 {
                scored.push((best_rank, asn));
            }
        }

        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let top_rank = scored.first().map(|(r, _)| *r).unwrap_or(0);
        scored
            .into_iter()
            .filter(|(r, _)| *r == top_rank)
            .take(16)
            .map(|(_, asn)| asn)
            .collect()
    }

    pub fn clear_cache(&self) {
        self.bgpkit_version.fetch_add(1, Ordering::Relaxed);
        self.bgpkit_cache.as2org.clear();
        self.bgpkit_cache.as2name.clear();
        self.bgpkit_cache.as_flags.clear();
        self.bgpkit_cache.rpki_cache.clear();
    }

    fn rpki_validate(&self, asn: u32, prefix: &str) -> i32 {
        if let Some(res) = self.bgpkit_cache.rpki_cache.get(&(asn, prefix.to_string())) {
            return *res;
        }

        if let Some(bgpkit) = self.bgpkit.read().clone()
            && let Ok(status) = bgpkit.rpki_validate(asn, prefix)
        {
            let res = match status {
                bgpkit_commons::rpki::RpkiValidation::Valid => 1,
                bgpkit_commons::rpki::RpkiValidation::Invalid => 2,
                bgpkit_commons::rpki::RpkiValidation::Unknown => 3,
            };
            self.bgpkit_cache
                .rpki_cache
                .insert((asn, prefix.to_string()), res);
            return res;
        }
        0
    }

    fn evaluate_outage_metrics(&self, state: &PrefixState, now: i64) -> OutageMetrics {
        let withdrawal_cutoff = now - OUTAGE_RECENT_WITHDRAWAL_WINDOW_SECS;
        let active_peer_cutoff = now - 86400;
        let recovery_cutoff = state.outage_candidate_ts.unwrap_or(now);

        let mut recent_withdrawn_peers = 0usize;
        let mut active_peers = 0usize;
        let mut withdrawn_hosts: FastStrSet<'_> = Default::default();
        let mut recent_announced_hosts: FastStrSet<'_> = Default::default();

        for attr in state.peer_last_attrs.values() {
            if attr.withdrawn {
                if attr.last_update_ts >= withdrawal_cutoff {
                    recent_withdrawn_peers += 1;
                    withdrawn_hosts.insert(attr.host.as_str());
                }
            } else {
                if attr.last_update_ts >= active_peer_cutoff {
                    active_peers += 1;
                }
                if attr.last_update_ts >= recovery_cutoff {
                    recent_announced_hosts.insert(attr.host.as_str());
                }
            }
        }

        let recent_withdrawn_hosts = withdrawn_hosts.len();
        let total = recent_withdrawn_peers + active_peers;
        let withdrawn_ratio = if total > 0 {
            recent_withdrawn_peers as f64 / total as f64
        } else {
            0.0
        };
        let meets_threshold = recent_withdrawn_hosts >= OUTAGE_MIN_WITHDRAWN_HOSTS
            && recent_withdrawn_peers >= OUTAGE_MIN_WITHDRAWN_PEERS
            && withdrawn_ratio >= OUTAGE_MIN_WITHDRAWN_RATIO
            && recent_announced_hosts.len() < 2;

        OutageMetrics {
            recent_withdrawn_peers,
            recent_withdrawn_hosts,
            meets_threshold,
        }
    }

    fn has_covering_same_asn_supernet(
        &self,
        prefix: &str,
        net_opt: Option<IpNet>,
        asn: u32,
        now: i64,
    ) -> bool {
        let Some(net) = net_opt.or_else(|| IpNet::from_str(prefix).ok()) else {
            return false;
        };

        // 1. Check live announced supernets (lock-free DashMap) and healthy prefix_state rows in SQLite
        let (min_plen, max_plen) = match net {
            IpNet::V4(v4) if v4.prefix_len() > 8 => (8u8, v4.prefix_len() - 1),
            IpNet::V6(v6) if v6.prefix_len() > 20 => (20u8, v6.prefix_len() - 1),
            _ => return false,
        };
        let active_cutoff = now - 86_400;
        let outage_code = ClassificationType::Outage as i32;

        for plen in (min_plen..=max_plen).rev() {
            let sup = match net {
                IpNet::V4(v4) => {
                    let Ok(s) = ipnet::Ipv4Net::new(v4.network(), plen) else {
                        continue;
                    };
                    IpNet::V4(s.trunc())
                }
                IpNet::V6(v6) => {
                    let Ok(s) = ipnet::Ipv6Net::new(v6.network(), plen) else {
                        continue;
                    };
                    IpNet::V6(s.trunc())
                }
            };
            if let Some(entry) = self.active_supernets.get(&sup) {
                let (super_asn, seen_ts) = *entry;
                if seen_ts >= active_cutoff
                    && super_asn != 0
                    && (super_asn == asn || self.is_likely_sibling(super_asn, asn))
                {
                    return true;
                }
            }
            if let Some(ref db) = self.state_db
                && let Some((super_asn, c_type)) = db.get_prefix_origin_and_type(&sup.to_string())
                && c_type != outage_code
                && super_asn != 0
                && (super_asn == asn || self.is_likely_sibling(super_asn, asn))
            {
                return true;
            }
        }

        // 2. Fallback to historical RIB trie (now covering down to IPv4 /8 and IPv6 /20)
        let Some(ref trie) = self.seen_db else {
            return false;
        };
        let lookup = match net {
            IpNet::V4(v4) if v4.prefix_len() > 8 => {
                trie.lookup_lpm_v4_bounded(v4.network(), v4.prefix_len() - 1, 8)
            }
            IpNet::V6(v6) if v6.prefix_len() > 20 => {
                trie.lookup_lpm_v6_bounded(v6.network(), v6.prefix_len() - 1, 20)
            }
            _ => return false,
        };
        if let Ok(Some((_, bytes))) = lookup
            && bytes.len() == 4
        {
            let super_asn = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
            return super_asn != 0 && (super_asn == asn || self.is_likely_sibling(super_asn, asn));
        }
        false
    }

    pub fn check_outage(&self, prefix: &str, now: i64) -> Option<PendingEvent> {
        let shard = self.get_shard(prefix);
        let mut states = shard.lock();
        let state = states.get_mut(prefix)?;
        state.outage_timer_scheduled = false;

        if state.classified_type.priority() >= ClassificationType::Outage.priority() {
            return None;
        }

        let cand_ts = state.outage_candidate_ts?;
        if now - cand_ts < OUTAGE_HOLDOFF_SECS {
            return None;
        }

        let metrics = self.evaluate_outage_metrics(state, now);
        if !metrics.meets_threshold {
            state.outage_candidate_ts = None;
            return None;
        }

        let resolved_asn = if state.last_origin_asn != 0 {
            state.last_origin_asn
        } else {
            state.historical_origin_asn
        };

        if resolved_asn == 0 {
            return None;
        }

        let prefix_net = IpNet::from_str(prefix).ok();
        if is_beacon_or_research(prefix_net, resolved_asn)
            || self.has_covering_same_asn_supernet(prefix, prefix_net, resolved_asn, now)
        {
            state.outage_candidate_ts = None;
            return None;
        }

        if let Some(net) = prefix_net {
            self.active_supernets.remove(&net);
        }

        let old_classified_type = state.classified_type;
        state.classified_type = ClassificationType::Outage;
        state.classified_time_ts = now;
        if state.active_incident_id.is_none() {
            state.active_incident_id = Some(uuid::Uuid::new_v4().to_string().into());
        }

        let s = self.aggregate_recent_buckets(state, now);
        let incident_id = state
            .active_incident_id
            .as_ref()
            .map(|s: &SharedStr| s.to_string());
        let historical_asn = state.historical_origin_asn;
        let lat = state.lat;
        let lon = state.lon;
        let city = state.city.as_ref().map(|s: &SharedStr| s.to_string());
        let country = state.country.as_ref().map(|s: &SharedStr| s.to_string());
        let last_update_ts = state.last_update_ts;
        let c_type = state.classified_type as i32;

        let db_json = if self.state_db.is_some() {
            serde_json::to_string(&*state).ok()
        } else {
            None
        };

        drop(states);

        if let Some(ref db) = self.state_db
            && let Some(data) = db_json
        {
            db.upsert_prefix_state(prefix, &data, last_update_ts, c_type, resolved_asn);
        }

        if let Some(ref c) = country
            && !c.is_empty()
        {
            self.record_country_anomalous(c.as_str(), prefix.to_string(), now);
        }

        let event = PendingEvent {
            prefix: prefix.to_string(),
            prefix_net,
            asn: resolved_asn,
            as_name: self.get_as_name(resolved_asn).unwrap_or_default(),
            peer_ip: "synthetic".to_string(),
            historical_asn,
            timestamp: now,
            classification_type: ClassificationType::Outage,
            old_classification: old_classified_type,
            incident_id,
            incident_start_time: now,
            leak_detail: None,
            anomaly_details: Some(AnomalyDetails {
                num_collectors: metrics.recent_withdrawn_hosts,
                num_peers: metrics.recent_withdrawn_peers,
                num_withdrawals: s.total_with,
                ..Default::default()
            }),
            source: "timer".to_string(),
            lat,
            lon,
            city,
            country,
            num_flaps: 0,
        };

        Some(event)
    }
}

fn normalize_company_query(raw: &str) -> String {
    const STOP_WORDS: &[&str] = &[
        "outage",
        "disruption",
        "incident",
        "shutdown",
        "network",
        "networks",
        "inc",
        "llc",
        "ltd",
        "corp",
        "corporation",
        "company",
        "sa",
        "s.a",
        "spa",
        "gmbh",
        "ag",
        "bv",
        "plc",
        "the",
    ];
    let lower = raw.to_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty() && !STOP_WORDS.contains(t))
        .collect();
    tokens.join(" ")
}

fn company_match_rank(norm_query: &str, candidate: &str) -> u8 {
    let norm_cand = normalize_company_query(candidate);
    if norm_cand.is_empty() {
        return 0;
    }
    if norm_cand == norm_query {
        return 3;
    }
    if norm_cand.starts_with(&format!("{} ", norm_query)) {
        return 2;
    }
    if norm_cand.contains(&format!(" {} ", norm_query))
        || norm_cand.ends_with(&format!(" {}", norm_query))
    {
        return 1;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_classifier() -> Classifier {
        Classifier::new(100, None, None)
    }

    fn mock_ctx(
        now: i64,
        host: &str,
        peer: &str,
        is_withdrawal: bool,
        origin_asn: u32,
    ) -> MessageContext {
        MessageContext {
            now,
            host: host.to_string().into(),
            peer: peer.to_string().into(),
            session_key: format!("{}:{}", host, peer).into(),
            is_withdrawal,
            path_str: if is_withdrawal {
                String::new().into()
            } else {
                format!("1 2 {}", origin_asn).into()
            },
            raw_path: if is_withdrawal {
                Vec::new()
            } else {
                vec![1, 2, origin_asn]
            },
            blackhole_tags: None,
            prefix_net: None,
            origin_asn: if is_withdrawal { 0 } else { origin_asn },
            path_len: if is_withdrawal { 0 } else { 3 },
            source: "test".to_string(),
        }
    }

    fn setup_classifier_with_db() -> (Classifier, tempfile::TempDir) {
        let temp_dir = tempfile::tempdir().unwrap();
        let db_path = temp_dir.path().join("test_sled");
        let sled_db = sled::open(db_path).unwrap();
        let tree = sled_db.open_tree("seen").unwrap();
        (
            Classifier::new(100, Some(DiskTrie::new(tree)), None),
            temp_dir,
        )
    }

    #[test]
    fn test_hijack_threshold() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let prefix_str = "1.1.1.0/24";
        let prefix = prefix_str.to_string();
        let net = IpNet::from_str(prefix_str).unwrap();

        // 1. Establish historical ASN in seen_db
        classifier
            .seen_db
            .as_ref()
            .unwrap()
            .insert(net, &100u32.to_be_bytes())
            .unwrap();

        // 2. New origin seen by 1 host (should NOT be Hijack yet)
        let ctx2 = mock_ctx(1001, "host2", "2.2.2.2", false, 200);
        let (res2, _) = classifier.classify_event(prefix.clone(), &ctx2, 0.0, 0.0, None, None);
        // It might be None or Discovery depending on historical_asn lookup
        if let Some(event) = res2 {
            assert_ne!(event.classification_type, ClassificationType::Hijack);
        }

        // 3. New origin seen by 2nd host (still NOT Hijack because threshold is 5)
        let ctx3 = mock_ctx(1002, "host3", "3.3.3.3", false, 200);
        let (res3, _) = classifier.classify_event(prefix.clone(), &ctx3, 0.0, 0.0, None, None);
        if let Some(event) = res3 {
            assert_ne!(event.classification_type, ClassificationType::Hijack);
        }

        // 4. New origin seen by 3rd host (still NOT Hijack)
        let ctx4 = mock_ctx(1003, "host4", "4.4.4.4", false, 200);
        let (res4, _) = classifier.classify_event(prefix.clone(), &ctx4, 0.0, 0.0, None, None);
        if let Some(event) = res4 {
            assert_ne!(event.classification_type, ClassificationType::Hijack);
        }

        // 5. New origin seen by 4th host (still NOT Hijack)
        let ctx5 = mock_ctx(1004, "host5", "5.5.5.5", false, 200);
        let (res5, _) = classifier.classify_event(prefix.clone(), &ctx5, 0.0, 0.0, None, None);
        if let Some(event) = res5 {
            assert_ne!(event.classification_type, ClassificationType::Hijack);
        }

        // 6. New origin seen by 5th host (SHOULD be Hijack)
        let ctx6 = mock_ctx(1005, "host6", "6.6.6.6", false, 200);
        let (res6, _) = classifier.classify_event(prefix.clone(), &ctx6, 0.0, 0.0, None, None);
        assert!(res6.is_some());
        assert_eq!(
            res6.unwrap().classification_type,
            ClassificationType::Hijack
        );
    }

    #[test]
    fn test_flap_detection_on_announcement() {
        let classifier = setup_classifier();
        let prefix = "2.2.2.0/24".to_string();

        // Both collectors must complete three cycles.

        // Initial Announce
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1000, "h1", "p1", false, 100),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1000, "h2", "p2", false, 100),
            0.0,
            0.0,
            None,
            None,
        );

        // First Withdraw
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1001, "h1", "p1", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        let (res_w2, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1001, "h2", "p2", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        // Prefix fully withdrawn -> NO LONGER transition (only W->A counts)
        assert!(res_w2.is_none());

        // First Flap cycle completed (A -> W -> A) for both
        let (res_h1, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1002, "h1", "p1", false, 100),
            0.0,
            0.0,
            None,
            None,
        );
        // A single recovery is not a confirmed flap.
        assert!(res_h1.is_some());
        assert_eq!(res_h1.as_ref().unwrap().num_flaps, 0);

        let (res_h2, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1002, "h2", "p2", false, 100),
            0.0,
            0.0,
            None,
            None,
        );

        // Total flaps so far: 2 (h1, h2). Threshold is 3.
        assert!(res_h2.is_some()); // Discovery
        assert_eq!(res_h2.as_ref().unwrap().num_flaps, 0); // No transition because it's already announced
        assert_ne!(
            res_h2.unwrap().classification_type,
            ClassificationType::Flap
        );

        // Host 1 & Host 2: complete 2nd cycle (still < 3 per peer -> NOT Flap yet)
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1003, "h1", "p1", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1003, "h2", "p2", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1004, "h1", "p1", false, 100),
            0.0,
            0.0,
            None,
            None,
        );
        let (res_cycle2, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1004, "h2", "p2", false, 100),
            0.0,
            0.0,
            None,
            None,
        );
        if let Some(ev) = res_cycle2 {
            assert_ne!(ev.classification_type, ClassificationType::Flap);
        }

        // Host 1 & Host 2: complete 3rd cycle -> corroborated Flap on 2 hosts
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1005, "h1", "p1", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1006, "h1", "p1", false, 100),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1007, "h2", "p2", true, 100),
            0.0,
            0.0,
            None,
            None,
        );
        let (res, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1008, "h2", "p2", false, 100),
            0.0,
            0.0,
            None,
            None,
        );

        // Now both h1 and h2 have observed 3 W->A cycles within 3m -> Flap!
        assert!(res.is_some());
        assert_eq!(
            res.as_ref().unwrap().classification_type,
            ClassificationType::Flap
        );
        assert_eq!(res.unwrap().num_flaps, 1);
    }

    #[test]
    fn confirmed_cycles_require_fresh_independent_witnesses() {
        let classifier = setup_classifier();
        let prefix = "2.2.2.0/24";
        let observe = |ts, host: &str, peer: &str, withdrawal| {
            let ctx = mock_ctx(ts, host, peer, withdrawal, 100);
            let event = classifier
                .classify_event(prefix.into(), &ctx, 0.0, 0.0, None, None)
                .0;
            if let Some(e) = event {
                assert_eq!(
                    e.num_flaps == 1,
                    e.classification_type == ClassificationType::Flap
                );
                e.num_flaps
            } else {
                0
            }
        };
        // One steady peer prevents full withdrawal. Two peers on one collector
        // cannot establish a flap. Four witnesses still only yield one cycle.
        let peers = [("a", "1"), ("a", "2"), ("b", "3"), ("c", "4"), ("d", "5")];
        observe(1000, "stable", "0", false);
        for (host, peer) in peers {
            observe(1000, host, peer, false);
        }
        for (cycle, ts) in [1010, 1100, 1180, 1200].into_iter().enumerate() {
            for (host, peer) in peers {
                assert_eq!(observe(ts, host, peer, true), 0);
            }
            for (i, (host, peer)) in peers.into_iter().enumerate() {
                let counted = observe(ts + 1, host, peer, false);
                assert_eq!(counted, u32::from(cycle >= 2 && i == 2));
                assert_eq!(observe(ts, host, peer, true), 0, "delayed withdrawal");
                assert_eq!(
                    observe(ts + 1, host, peer, false),
                    0,
                    "duplicate announcement"
                );
            }
        }
        for (host, peer) in peers {
            assert_eq!(observe(1201, host, peer, true), 0);
            assert_eq!(observe(1201, host, peer, false), 0);
            assert_eq!(observe(1500, host, peer, true), 0);
            assert_eq!(observe(1501, host, peer, false), 0);
        }
    }

    #[test]
    fn test_single_bounce_and_single_path_change_not_flap_or_hunting() {
        let classifier = setup_classifier();
        let prefix = "4.4.4.0/24".to_string();

        // 10 peers announce, withdraw once, and re-announce once (1 cycle each)
        for i in 0..10 {
            let h = format!("h{}", i);
            let p = format!("p{}", i);
            classifier.classify_event(
                prefix.clone(),
                &mock_ctx(1000, &h, &p, false, 100),
                0.0,
                0.0,
                None,
                None,
            );
        }
        for i in 0..10 {
            let h = format!("h{}", i);
            let p = format!("p{}", i);
            classifier.classify_event(
                prefix.clone(),
                &mock_ctx(1005, &h, &p, true, 100),
                0.0,
                0.0,
                None,
                None,
            );
        }
        for i in 0..10 {
            let h = format!("h{}", i);
            let p = format!("p{}", i);
            let (res, _) = classifier.classify_event(
                prefix.clone(),
                &mock_ctx(1010, &h, &p, false, 100),
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Flap);
            }
        }

        // Single path length increase across 10 peers must NOT trigger PathHunting
        for i in 0..10 {
            let mut ctx = mock_ctx(1020, &format!("h{}", i), &format!("p{}", i), false, 100);
            ctx.path_str = "1 2 3 100".to_string().into();
            ctx.raw_path = vec![1, 2, 3, 100];
            ctx.path_len = 4;
            let (res, _) = classifier.classify_event(prefix.clone(), &ctx, 0.0, 0.0, None, None);
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::PathHunting);
            }
        }
    }

    #[test]
    fn test_priority_transitions() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let prefix = "3.3.3.0/24".to_string();
        let net = IpNet::from_str("3.3.3.0/24").unwrap();
        classifier
            .seen_db
            .as_ref()
            .unwrap()
            .insert(net, &300u32.to_be_bytes())
            .unwrap();

        // 1. Trigger Flap (Priority 40): 3 W->A cycles on 2 independent hosts
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1000, "h1", "p1", false, 300),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1000, "h2", "p2", false, 300),
            0.0,
            0.0,
            None,
            None,
        );

        let mut res_flap = None;
        for cycle in 0..3 {
            let t = 1001 + cycle * 2;
            classifier.classify_event(
                prefix.clone(),
                &mock_ctx(t, "h1", "p1", true, 300),
                0.0,
                0.0,
                None,
                None,
            );
            classifier.classify_event(
                prefix.clone(),
                &mock_ctx(t, "h2", "p2", true, 300),
                0.0,
                0.0,
                None,
                None,
            );
            classifier.classify_event(
                prefix.clone(),
                &mock_ctx(t + 1, "h1", "p1", false, 300),
                0.0,
                0.0,
                None,
                None,
            );
            let (r, _) = classifier.classify_event(
                prefix.clone(),
                &mock_ctx(t + 1, "h2", "p2", false, 300),
                0.0,
                0.0,
                None,
                None,
            );
            res_flap = r;
        }

        assert!(res_flap.is_some());
        assert_eq!(
            res_flap.unwrap().classification_type,
            ClassificationType::Flap
        );

        // 2. Trigger Hijack (Priority 100) -> Should override Flap
        for i in 0..5 {
            let host = format!("h{}", i + 3);
            let peer = format!("p{}", i + 3);
            let (res, _) = classifier.classify_event(
                prefix.clone(),
                &mock_ctx(1010, &host, &peer, false, 400),
                0.0,
                0.0,
                None,
                None,
            );
            if i == 4 {
                assert_eq!(res.unwrap().classification_type, ClassificationType::Hijack);
            }
        }

        // 3. Trigger DDoS Mitigation (Priority 50) while Hijack is active -> Should NOT override
        let ctx_ddos = MessageContext {
            now: 1020,
            host: "h1".to_string().into(),
            peer: "p1".to_string().into(),
            session_key: "h1:p1".to_string().into(),
            is_withdrawal: false,
            path_str: "1 2 400".to_string().into(),
            raw_path: vec![1, 2, 400],
            blackhole_tags: Some(BlackholeTags::Standard),
            prefix_net: None,
            origin_asn: 400,
            path_len: 3,
            source: "test".to_string(),
        };
        // Add more hosts to meet DDoS threshold
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1020, "h2", "p2", false, 400),
            0.0,
            0.0,
            None,
            None,
        );
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1020, "h3", "p3", false, 400),
            0.0,
            0.0,
            None,
            None,
        );
        let (res_ddos, _) =
            classifier.classify_event(prefix.clone(), &ctx_ddos, 0.0, 0.0, None, None);
        // Should be Discovery (continuation) because Hijack (100) > DDoS (50)
        assert!(res_ddos.is_some());
        assert_eq!(
            res_ddos.unwrap().classification_type,
            ClassificationType::Discovery
        );
    }

    #[test]
    fn test_disk_trie_lpm_v4_and_v6() {
        let temp_dir = tempfile::tempdir().unwrap();
        let sled_db = sled::open(temp_dir.path().join("lpm_sled")).unwrap();
        let tree = sled_db.open_tree("seen").unwrap();
        let trie = DiskTrie::new(tree);

        // Insert nested IPv4 prefixes including /0, /8, /16, /24, /32
        trie.insert(IpNet::from_str("0.0.0.0/0").unwrap(), &1u32.to_be_bytes())
            .unwrap();
        trie.insert(IpNet::from_str("10.0.0.0/8").unwrap(), &2u32.to_be_bytes())
            .unwrap();
        trie.insert(
            IpNet::from_str("10.20.0.0/16").unwrap(),
            &3u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("10.20.30.0/24").unwrap(),
            &4u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("10.20.30.0/25").unwrap(),
            &5u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("255.255.255.255/32").unwrap(),
            &6u32.to_be_bytes(),
        )
        .unwrap();

        let check_v4 = |ip: &str, expected: Option<(u8, u32)>| {
            let addr: std::net::Ipv4Addr = ip.parse().unwrap();
            let got = trie
                .lookup_lpm_v4(addr)
                .unwrap()
                .map(|(l, v)| (l, u32::from_be_bytes(v.try_into().unwrap())));
            assert_eq!(got, expected, "v4 LPM mismatch for {}", ip);
        };

        check_v4("0.0.0.0", Some((0, 1)));
        check_v4("8.8.8.8", Some((0, 1)));
        check_v4("10.1.2.3", Some((8, 2)));
        check_v4("10.20.1.1", Some((16, 3)));
        check_v4("10.20.30.200", Some((24, 4)));
        check_v4("10.20.30.0", Some((25, 5)));
        check_v4("10.20.30.1", Some((25, 5)));
        check_v4("255.255.255.255", Some((32, 6)));

        // Insert nested IPv6 prefixes
        trie.insert(
            IpNet::from_str("2001:db8::/32").unwrap(),
            &10u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("2001:db8:1234::/48").unwrap(),
            &20u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("2001:db8:1234::/64").unwrap(),
            &30u32.to_be_bytes(),
        )
        .unwrap();

        let check_v6 = |ip: &str, expected: Option<(u8, u32)>| {
            let addr: std::net::Ipv6Addr = ip.parse().unwrap();
            let got = trie
                .lookup_lpm_v6(addr)
                .unwrap()
                .map(|(l, v)| (l, u32::from_be_bytes(v.try_into().unwrap())));
            assert_eq!(got, expected, "v6 LPM mismatch for {}", ip);
        };

        check_v6("2606:4700::", None);
        check_v6("2001:db8:9999::1", Some((32, 10)));
        check_v6("2001:db8:1234:5678::1", Some((48, 20)));
        check_v6("2001:db8:1234::", Some((64, 30)));
        check_v6("2001:db8:1234::abcd", Some((64, 30)));
    }

    #[test]
    fn test_route_leak_no_false_positives_and_real_leaks() {
        let classifier = setup_classifier();
        // Learn provider edge Tier1 (174) -> Regional ISP (39998)
        classifier.update_provider_info(&[174, 39998, 39999]);

        // Normal Tier1 -> Regional ISP -> Customer must NOT be flagged as a leak
        assert_eq!(
            classifier.find_route_leak_candidate(&[174, 39998, 39999]),
            None
        );

        // Normal Tier1 -> Tier1 -> Large origin (Google 15169) must NOT be flagged as a leak
        assert_eq!(
            classifier.find_route_leak_candidate(&[174, 2914, 15169]),
            None
        );

        // Real Tier1 -> non-Tier1 -> Tier1 valley-free violation MUST be flagged
        let leak = classifier.find_route_leak_candidate(&[174, 39998, 2914]);
        assert!(matches!(
            leak,
            Some((LeakType::ValleyFreeViolation, 39998, 2914))
        ));

        // Normal Tier1 -> Transit -> AWS (16509) must NOT be flagged (hyperscalers are not DFZ Tier-1)
        assert_eq!(
            classifier.find_route_leak_candidate(&[2914, 4637, 16509]),
            None
        );

        // Intentional BGP path poisoning / regional re-entry (A -> B -> A) must NOT be flagged
        assert_eq!(
            classifier.find_route_leak_candidate(&[20473, 174, 20473, 403308]),
            None
        );

        // Single leaking collector among 15 normal collectors must NOT trigger RouteLeak
        let prefix = "198.51.120.0/24".to_string();
        for i in 0..15 {
            let mut ctx = mock_ctx(
                1000 + i,
                &format!("h{}", i),
                &format!("p{}", i),
                false,
                39999,
            );
            ctx.raw_path = vec![174, 39998, 39999];
            ctx.path_str = Arc::new("174 39998 39999".to_string());
            ctx.path_len = 3;
            let _ = classifier.classify_event(prefix.clone(), &ctx, 0.0, 0.0, None, None);
        }
        let mut single_leak = mock_ctx(1020, "h_weird", "p_weird", false, 2914);
        single_leak.raw_path = vec![174, 39998, 2914];
        single_leak.path_str = Arc::new("174 39998 2914".to_string());
        single_leak.path_len = 3;
        let (res_single, _) =
            classifier.classify_event(prefix.clone(), &single_leak, 0.0, 0.0, None, None);
        if let Some(ev) = res_single {
            assert_ne!(ev.classification_type, ClassificationType::RouteLeak);
            assert_ne!(ev.classification_type, ClassificationType::MinorRouteLeak);
        }

        // 7 distinct collectors actually seeing the leaked path MUST trigger MinorRouteLeak
        for i in 0..6 {
            let mut leak_ctx = mock_ctx(
                1030 + i,
                &format!("h_leak_{}", i),
                &format!("p_leak_{}", i),
                false,
                2914,
            );
            leak_ctx.raw_path = vec![174, 39998, 2914];
            leak_ctx.path_str = Arc::new("174 39998 2914".to_string());
            leak_ctx.path_len = 3;
            let (res, _) =
                classifier.classify_event(prefix.clone(), &leak_ctx, 0.0, 0.0, None, None);
            if i == 5 {
                assert_eq!(
                    res.unwrap().classification_type,
                    ClassificationType::MinorRouteLeak
                );
            }
        }
    }

    #[test]
    fn test_prepend_tracking_and_expiry() {
        let classifier = setup_classifier();

        // Long un-prepended path must NOT record a prepend
        classifier.record_path_stats(
            &[174, 2914, 3356, 1299, 6453, 3257, 701, 15169],
            "1.1.1.0/24",
            15169,
            1000,
        );
        assert!(classifier.max_prepended_path.read().is_none());

        // Private ASN prepending must be ignored
        classifier.record_path_stats(
            &[174, 65001, 65001, 65001, 65001, 15169],
            "1.1.1.0/24",
            15169,
            1000,
        );
        assert!(classifier.max_prepended_path.read().is_none());

        // Middle transit AS 2914 prepending 4x must attribute 2914 (not origin 15169)
        classifier.record_path_stats(
            &[174, 2914, 2914, 2914, 2914, 15169],
            "8.8.8.0/24",
            15169,
            1000,
        );
        {
            let rec = classifier.max_prepended_path.read();
            let rec = rec.as_ref().unwrap();
            assert_eq!(rec.asn, 2914);
            assert_eq!(rec.prepend_count, 4);
            assert_eq!(rec.path_length, 6);
        }

        // Expires after 1 hour
        classifier.expire_prepended_path(4600);
        assert!(classifier.max_prepended_path.read().is_none());
        assert_eq!(classifier.max_prepend_count.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn test_hijack_ignores_default_routes_supernets_and_more_specifics() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let trie = classifier.seen_db.as_ref().unwrap();

        // Poison seen_db with 0.0.0.0/0 -> 29169 and ::/0 -> 35708
        trie.insert(
            IpNet::from_str("0.0.0.0/0").unwrap(),
            &29169u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(IpNet::from_str("::/0").unwrap(), &35708u32.to_be_bytes())
            .unwrap();

        // Insert a customer /24 inside an ISP /16 and an ISP /16 -> 174
        trie.insert(
            IpNet::from_str("38.0.0.0/8").unwrap(),
            &174u32.to_be_bytes(),
        )
        .unwrap();
        trie.insert(
            IpNet::from_str("198.51.100.0/24").unwrap(),
            &64001u32.to_be_bytes(),
        )
        .unwrap();

        // 1. Default route must NOT match normal prefixes in get_historical_asn
        assert_eq!(
            classifier.get_historical_asn("102.36.196.0/23", None),
            (0, false)
        );
        assert_eq!(
            classifier.get_historical_asn("2a14:7580:e130::/44", None),
            (0, false)
        );

        // 2. More-specific /24 must NOT match its covering /23
        assert_eq!(
            classifier.get_historical_asn("198.51.100.0/23", None),
            (0, false)
        );

        // 3. Supernet /8 match returns exact=false and does NOT trigger hijack without RPKI Invalid
        assert_eq!(
            classifier.get_historical_asn("38.237.0.0/16", None),
            (174, false)
        );
        for i in 0..6 {
            let host = format!("h{}", i);
            let peer = format!("p{}", i);
            let (res, _) = classifier.classify_event(
                "38.237.0.0/16".to_string(),
                &mock_ctx(2000 + i, &host, &peer, false, 398465),
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Hijack);
            }
        }

        // 4. Exact match where historical ASN is in raw_path (transit provider) must NOT hijack
        for i in 0..6 {
            let mut ctx = mock_ctx(
                2100 + i,
                &format!("h{}", i),
                &format!("p{}", i),
                false,
                64002,
            );
            ctx.raw_path = vec![174, 64001, 64002];
            let (res, _) = classifier.classify_event(
                "198.51.100.0/24".to_string(),
                &ctx,
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Hijack);
            }
        }

        // 5. purge_short_prefixes removes 0.0.0.0/0 and ::/0
        let purged = trie.purge_short_prefixes();
        assert_eq!(purged, 2);
        assert_eq!(
            trie.lookup_lpm_v4("102.36.196.0".parse().unwrap()).unwrap(),
            None
        );
        assert_eq!(
            trie.lookup_lpm_v6("2a14:7580:e130::".parse().unwrap())
                .unwrap(),
            None
        );
    }

    #[test]
    fn test_hijack_rpki_victim_validation_and_moas_expiry() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let trie = classifier.seen_db.as_ref().unwrap();

        // 1. Stale/broken ROA: attacker is RPKI Invalid (2), but historical victim is also Invalid (2) -> NOT a hijack
        let p_stale = "198.51.101.0/24".to_string();
        trie.insert(IpNet::from_str(&p_stale).unwrap(), &64100u32.to_be_bytes())
            .unwrap();
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64101, p_stale.clone()), 2);
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64100, p_stale.clone()), 2);
        for i in 0..6 {
            let (res, _) = classifier.classify_event(
                p_stale.clone(),
                &mock_ctx(
                    1000 + i,
                    &format!("h{}", i),
                    &format!("p{}", i),
                    false,
                    64101,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Hijack);
            }
        }

        // 2. Valid victim ROA (1) + Invalid attacker (2) -> Hijack at 5 hosts, expires after 600s, does NOT re-trigger
        let p_valid = "198.51.102.0/24".to_string();
        trie.insert(IpNet::from_str(&p_valid).unwrap(), &64200u32.to_be_bytes())
            .unwrap();
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64201, p_valid.clone()), 2);
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64200, p_valid.clone()), 1);
        for i in 0..5 {
            let (res, _) = classifier.classify_event(
                p_valid.clone(),
                &mock_ctx(
                    2000 + i,
                    &format!("h{}", i),
                    &format!("p{}", i),
                    false,
                    64201,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            if i == 4 {
                assert_eq!(res.unwrap().classification_type, ClassificationType::Hijack);
            }
        }
        // Steady-state chatter at t=2300 must not extend expiry indefinitely
        let _ = classifier.classify_event(
            p_valid.clone(),
            &mock_ctx(2300, "h0", "p0", false, 64201),
            0.0,
            0.0,
            None,
            None,
        );
        // After 600s from initial detection (t=2610), hijack expires to None and does NOT re-trigger
        let (res_expired, _) = classifier.classify_event(
            p_valid.clone(),
            &mock_ctx(2610, "h1", "p1", false, 64201),
            0.0,
            0.0,
            None,
            None,
        );
        assert_eq!(
            res_expired.unwrap().classification_type,
            ClassificationType::None
        );

        // 3. RPKI Unknown (3): requires recently active victim, >= 60s sustained origin, and >= 10 hosts
        let p_unknown = "198.51.103.0/24".to_string();
        trie.insert(
            IpNet::from_str(&p_unknown).unwrap(),
            &64300u32.to_be_bytes(),
        )
        .unwrap();
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64301, p_unknown.clone()), 3);
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64300, p_unknown.clone()), 3);
        // Victim actively seen at t=2900
        let _ = classifier.classify_event(
            p_unknown.clone(),
            &mock_ctx(2900, "h_victim", "p_victim", false, 64300),
            0.0,
            0.0,
            None,
            None,
        );
        // Brief (< 60s) 10-host MOAS blip at t=3000..3009 must NOT fire Hijack
        for i in 0..10 {
            let (res, _) = classifier.classify_event(
                p_unknown.clone(),
                &mock_ctx(
                    3000 + i,
                    &format!("h{}", i),
                    &format!("p{}", i),
                    false,
                    64301,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Hijack);
            }
        }
        // Once the new origin persists >= 60s (t=3060) with 10 hosts and a live victim, Hijack fires
        let (res_sustained, _) = classifier.classify_event(
            p_unknown.clone(),
            &mock_ctx(3060, "h0", "p0", false, 64301),
            0.0,
            0.0,
            None,
            None,
        );
        assert_eq!(
            res_sustained.unwrap().classification_type,
            ClassificationType::Hijack
        );

        // 4. RPKI Unknown (3) with a stale/abandoned victim (e.g. prefix transfer or seizure after > 6h silence)
        // must NOT fire Hijack even with 10 hosts and >= 60s persistence
        let p_transfer = "198.51.104.0/24".to_string();
        trie.insert(
            IpNet::from_str(&p_transfer).unwrap(),
            &64400u32.to_be_bytes(),
        )
        .unwrap();
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64401, p_transfer.clone()), 3);
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64400, p_transfer.clone()), 3);
        // Victim seen at t=1000 then withdrawn; new ASN arrives 60h later (t=217_000)
        let _ = classifier.classify_event(
            p_transfer.clone(),
            &mock_ctx(1000, "h_old", "p_old", false, 64400),
            0.0,
            0.0,
            None,
            None,
        );
        let _ = classifier.classify_event(
            p_transfer.clone(),
            &mock_ctx(1010, "h_old", "p_old", true, 64400),
            0.0,
            0.0,
            None,
            None,
        );
        for i in 0..10 {
            let (res, _) = classifier.classify_event(
                p_transfer.clone(),
                &mock_ctx(
                    217_000 + i,
                    &format!("h{}", i),
                    &format!("p{}", i),
                    false,
                    64401,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Hijack);
            }
        }
        let (res_transfer, _) = classifier.classify_event(
            p_transfer.clone(),
            &mock_ctx(217_070, "h0", "p0", false, 64401),
            0.0,
            0.0,
            None,
            None,
        );
        if let Some(ev) = res_transfer {
            assert_ne!(ev.classification_type, ClassificationType::Hijack);
        }

        // 5. RPKI Unknown (3) with a historical origin only in static seen_db (never seen live)
        // must NOT fake-stamp last_seen and must NOT fire Hijack
        let p_static = "198.51.105.0/24".to_string();
        trie.insert(IpNet::from_str(&p_static).unwrap(), &64500u32.to_be_bytes())
            .unwrap();
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64501, p_static.clone()), 3);
        classifier
            .bgpkit_cache
            .rpki_cache
            .insert((64500, p_static.clone()), 3);
        for i in 0..10 {
            let _ = classifier.classify_event(
                p_static.clone(),
                &mock_ctx(
                    5000 + i,
                    &format!("h{}", i),
                    &format!("p{}", i),
                    false,
                    64501,
                ),
                0.0,
                0.0,
                None,
                None,
            );
        }
        let (res_static, _) = classifier.classify_event(
            p_static.clone(),
            &mock_ctx(5070, "h0", "p0", false, 64501),
            0.0,
            0.0,
            None,
            None,
        );
        if let Some(ev) = res_static {
            assert_ne!(ev.classification_type, ClassificationType::Hijack);
        }
    }

    #[test]
    fn test_outage_multi_collector_ghost_peer_and_recovery() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let trie = classifier.seen_db.as_ref().unwrap();
        let prefix = "198.51.110.0/24".to_string();
        trie.insert(IpNet::from_str(&prefix).unwrap(), &64400u32.to_be_bytes())
            .unwrap();

        // 1 ghost/stale peer announced 2 hours earlier and never withdraws
        classifier.classify_event(
            prefix.clone(),
            &mock_ctx(1000, "rrc-ghost", "p-ghost", false, 64400),
            0.0,
            0.0,
            None,
            None,
        );

        // Localized peering reset (10 peers across 5 collectors) must NOT trigger a global outage
        for i in 0..10 {
            let (res, needs_timer) = classifier.classify_event(
                prefix.clone(),
                &mock_ctx(
                    8000,
                    &format!("rrc{:02}", i % 5),
                    &format!("p-local-{}", i),
                    true,
                    0,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            assert!(!needs_timer);
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Outage);
            }
        }

        // Now add withdrawals reaching 12+ collectors and 25+ peers vs 1 ghost peer (>96%)
        let mut timers_scheduled = 0usize;
        for i in 0..20 {
            let host = format!("rrc{:02}", 5 + (i % 10));
            let (_, needs_timer) = classifier.classify_event(
                prefix.clone(),
                &mock_ctx(8010, &host, &format!("p-global-{}", i), true, 0),
                0.0,
                0.0,
                None,
                None,
            );
            if needs_timer {
                timers_scheduled += 1;
            }
        }
        // Exactly ONE timer should be scheduled (deduplicated across subsequent withdrawals)
        assert_eq!(timers_scheduled, 1);

        // Before holdoff (90s), check_outage must return None
        assert!(classifier.check_outage(&prefix, 8010 + 45).is_none());

        // After holdoff (90s), check_outage MUST fire Outage despite the 1 ghost peer!
        let outage = classifier
            .check_outage(&prefix, 8010 + OUTAGE_HOLDOFF_SECS)
            .expect("expected outage after holdoff");
        assert_eq!(outage.classification_type, ClassificationType::Outage);
        assert!(outage.anomaly_details.unwrap().num_collectors >= OUTAGE_MIN_WITHDRAWN_HOSTS);

        // Recovery: 2 distinct hosts re-announce -> clears Outage back to None
        let _ = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(8100, "rrc01", "p-h1", false, 64400),
            0.0,
            0.0,
            None,
            None,
        );
        let (rec, _) = classifier.classify_event(
            prefix.clone(),
            &mock_ctx(8101, "rrc02", "p-h2", false, 64400),
            0.0,
            0.0,
            None,
            None,
        );
        assert_eq!(rec.unwrap().classification_type, ClassificationType::None);
    }

    #[test]
    fn test_outage_ignores_beacons_and_same_asn_supernet_deaggregation() {
        let (classifier, _tmp) = setup_classifier_with_db();
        let trie = classifier.seen_db.as_ref().unwrap();

        // 1. RIPE RIS beacon prefix must NEVER trigger outage
        let beacon = "84.205.65.0/24".to_string();
        trie.insert(IpNet::from_str(&beacon).unwrap(), &12654u32.to_be_bytes())
            .unwrap();
        for i in 0..30 {
            let (res, needs_timer) = classifier.classify_event(
                beacon.clone(),
                &mock_ctx(
                    5000,
                    &format!("rrc{:02}", i % 14),
                    &format!("p{}", i),
                    true,
                    0,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            assert!(!needs_timer);
            if let Some(ev) = res {
                assert_ne!(ev.classification_type, ClassificationType::Outage);
            }
        }
        assert!(classifier.check_outage(&beacon, 5200).is_none());

        // 2. Same-ASN covering supernet in trie down to /10 (132.0.0.0/10 -> AS64500): withdrawing /24 is NOT an outage
        trie.insert(
            IpNet::from_str("132.0.0.0/10").unwrap(),
            &64500u32.to_be_bytes(),
        )
        .unwrap();
        let sub = "132.50.253.0/24".to_string();
        trie.insert(IpNet::from_str(&sub).unwrap(), &64500u32.to_be_bytes())
            .unwrap();
        for i in 0..30 {
            let (_, needs_timer) = classifier.classify_event(
                sub.clone(),
                &mock_ctx(
                    6000,
                    &format!("rrc{:02}", i % 14),
                    &format!("p{}", i),
                    true,
                    0,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            assert!(!needs_timer);
        }
        assert!(classifier.check_outage(&sub, 6200).is_none());

        // 2b. Live announced same-ASN supernet (not in static trie): withdrawing /24 is NOT an outage
        classifier.classify_event(
            "222.17.0.0/16".to_string(),
            &mock_ctx(6500, "rrc01", "p-sup", false, 4538),
            0.0,
            0.0,
            None,
            None,
        );
        let live_sub = "222.17.168.0/24".to_string();
        trie.insert(IpNet::from_str(&live_sub).unwrap(), &4538u32.to_be_bytes())
            .unwrap();
        for i in 0..30 {
            let (_, needs_timer) = classifier.classify_event(
                live_sub.clone(),
                &mock_ctx(
                    6600,
                    &format!("rrc{:02}", i % 14),
                    &format!("p{}", i),
                    true,
                    0,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            assert!(!needs_timer);
        }
        assert!(classifier.check_outage(&live_sub, 6800).is_none());

        // 3. Different-ASN covering supernet (customer /24 under upstream LIR /20): MUST still detect outage!
        trie.insert(
            IpNet::from_str("203.0.112.0/20").unwrap(),
            &64500u32.to_be_bytes(),
        )
        .unwrap();
        let customer_sub = "203.0.114.0/24".to_string();
        trie.insert(
            IpNet::from_str(&customer_sub).unwrap(),
            &64501u32.to_be_bytes(),
        )
        .unwrap();
        let mut scheduled = false;
        for i in 0..30 {
            let (_, needs_timer) = classifier.classify_event(
                customer_sub.clone(),
                &mock_ctx(
                    7000,
                    &format!("rrc{:02}", i % 14),
                    &format!("p{}", i),
                    true,
                    0,
                ),
                0.0,
                0.0,
                None,
                None,
            );
            scheduled |= needs_timer;
        }
        assert!(scheduled);
        let cust_outage = classifier
            .check_outage(&customer_sub, 7000 + OUTAGE_HOLDOFF_SECS)
            .expect("customer /24 under different-ASN supernet must trigger outage");
        assert_eq!(cust_outage.classification_type, ClassificationType::Outage);
    }

    #[test]
    fn test_prefix_state_compact_serialization_and_legacy_deserialization() {
        let mut st = PrefixState {
            last_origin_asn: 13335,
            historical_origin_asn: 13335,
            classified_type: ClassificationType::Hijack,
            classified_time_ts: 1_700_000_000,
            ..Default::default()
        };
        for i in 0..50 {
            st.peer_last_attrs.insert(
                Arc::new(format!("rrc00:192.0.2.{}", i)),
                LastAttrs {
                    path: Arc::new("3356 174 1299 13335".to_string()),
                    last_path_len: 4,
                    origin_asn: 13335,
                    med: None,
                    local_pref: None,
                    last_update_ts: 1_700_000_000,
                    host: Arc::new("rrc00".to_string()),
                    withdrawn: false,
                    returns: [0; 3],
                    withdrawal_ts: 0,
                    recent_path_changes: 0,
                    recent_path_len_inc: 0,
                    path_window_start_ts: 0,
                },
            );
        }
        st.buckets.insert(1_700_000_000, StatsBucket::default());

        let json = serde_json::to_string(&st).expect("serialize PrefixState");
        assert!(!json.contains("peer_last_attrs"));
        assert!(!json.contains("buckets"));
        assert!(
            json.len() < 512,
            "expected compact JSON, got {} bytes",
            json.len()
        );

        // Legacy rows containing peer_last_attrs and buckets must still deserialize cleanly
        let legacy = format!(
            r#"{{"peer_last_attrs":{{"h:p":{{"path":"1 2","last_path_len":2,"origin_asn":13335,"med":null,"local_pref":null,"last_update_ts":1,"host":"h","withdrawn":false}}}},"buckets":{{"60":{{"announcements":1,"withdrawals":0,"total_messages":1,"path_changes":0,"community_changes":0,"next_hop_changes":0,"aggregator_changes":0,"med_changes":0,"local_pref_changes":0,"path_length_increases":0,"path_length_decreases":0,"flaps":0}}}},{}"#,
            &json[1..]
        );
        let decoded: PrefixState =
            serde_json::from_str(&legacy).expect("legacy PrefixState JSON should deserialize");
        assert_eq!(decoded.last_origin_asn, 13335);
        assert_eq!(decoded.classified_type, ClassificationType::Hijack);
        assert!(decoded.peer_last_attrs.is_empty());
        assert!(decoded.buckets.is_empty());
    }
}
