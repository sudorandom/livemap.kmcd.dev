use crate::classifier::ClassificationType;
use ipnet::IpNet;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;

#[derive(Clone)]
#[allow(dead_code)]
pub struct WindowEntry {
    pub ts: i64,
    pub prefix: Arc<String>,
    pub ipv4_ips: u64,
    pub is_ipv6: bool,
    pub city: Option<Arc<String>>,
    pub country: Option<Arc<String>>,
    pub asn: u32,
    pub as_name: Arc<String>,
    pub org_name: Option<Arc<String>>,
    pub lat: f32,
    pub lon: f32,
}

#[derive(Default, Clone)]
pub struct RollingWindows {
    pub by_location: HashMap<(i32, i32, ClassificationType), Vec<Arc<WindowEntry>>>, // lat_q, lon_q, class -> entries
    pub by_asn: HashMap<(u32, ClassificationType), Vec<Arc<WindowEntry>>>, // asn, class -> entries
    pub by_country: HashMap<(String, ClassificationType), Vec<Arc<WindowEntry>>>, // country, class -> entries
    pub by_organization: HashMap<(String, ClassificationType), Vec<Arc<WindowEntry>>>, // org, class -> entries
}

impl RollingWindows {
    #[allow(clippy::too_many_arguments)]
    pub fn add_event(
        &mut self,
        lat: f32,
        lon: f32,
        asn: u32,
        as_name: String,
        org_name: Option<String>,
        country_opt: Option<String>,
        city_opt: Option<String>,
        class: ClassificationType,
        now: i64,
        prefix: String,
    ) {
        self.add_event_with_net(
            lat,
            lon,
            asn,
            as_name,
            org_name,
            country_opt,
            city_opt,
            class,
            now,
            prefix,
            None,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_event_with_net(
        &mut self,
        lat: f32,
        lon: f32,
        asn: u32,
        as_name: String,
        org_name: Option<String>,
        country_opt: Option<String>,
        city_opt: Option<String>,
        class: ClassificationType,
        now: i64,
        prefix: String,
        prefix_net: Option<IpNet>,
    ) {
        let (ipv4_ips, is_ipv6) = match prefix_net.or_else(|| IpNet::from_str(&prefix).ok()) {
            Some(IpNet::V4(v4)) if v4.prefix_len() > 0 => (1u64 << (32 - v4.prefix_len()), false),
            Some(IpNet::V4(_)) => (0, false),
            Some(IpNet::V6(_)) => (0, true),
            None => (0, false),
        };

        let lat_q = (lat * 10.0) as i32;
        let lon_q = (lon * 10.0) as i32;
        let entry = Arc::new(WindowEntry {
            ts: now,
            prefix: Arc::new(prefix),
            ipv4_ips,
            is_ipv6,
            city: city_opt.map(Arc::new),
            country: country_opt.clone().map(Arc::new),
            asn,
            as_name: Arc::new(as_name),
            org_name: org_name.clone().map(Arc::new),
            lat,
            lon,
        });
        let has_city = entry.city.as_deref().is_some_and(|c| !c.is_empty());
        if has_city && (lat != 0.0 || lon != 0.0) {
            self.by_location
                .entry((lat_q, lon_q, class))
                .or_default()
                .push(entry.clone());
        }
        self.by_asn
            .entry((asn, class))
            .or_default()
            .push(entry.clone());
        if let Some(country) = country_opt
            && !country.is_empty()
        {
            self.by_country
                .entry((country, class))
                .or_default()
                .push(entry.clone());
        }
        if let Some(org) = org_name
            && !org.is_empty()
        {
            self.by_organization
                .entry((org, class))
                .or_default()
                .push(entry);
        }
    }

    pub fn cleanup(&mut self, now: i64, window: i64) {
        let cutoff = now - window;
        self.by_location.retain(|_, v| {
            v.retain(|e| e.ts >= cutoff);
            !v.is_empty()
        });
        self.by_asn.retain(|_, v| {
            v.retain(|e| e.ts >= cutoff);
            !v.is_empty()
        });
        self.by_country.retain(|_, v| {
            v.retain(|e| e.ts >= cutoff);
            !v.is_empty()
        });
        self.by_organization.retain(|_, v| {
            v.retain(|e| e.ts >= cutoff);
            !v.is_empty()
        });
    }
}

#[derive(Clone, Hash, Eq, PartialEq)]
pub struct AggregationKey {
    pub lat_q: i32,
    pub lon_q: i32,
    pub classification: ClassificationType,
}

const ACTIVITY_BUCKET_SECS: i64 = 10;
const ACTIVITY_RING_SLOTS: usize = 32; // Covers up to 310s of 10-second buckets
pub const ACTIVITY_DEFAULT_WINDOW_SECS: u32 = 300;
pub const ACTIVITY_MIN_WINDOW_SECS: u32 = 10;
pub const ACTIVITY_MAX_WINDOW_SECS: u32 = 300;

#[derive(Default, Clone)]
struct ActivityBucket {
    bucket_id: i64,
    counts: HashMap<AggregationKey, u32>,
}

/// Lightweight 10-second bucketed ring buffer for rolling 1m-5m spatial BGP activity aggregates.
pub struct RollingActivityRing {
    buckets: Vec<ActivityBucket>,
}

impl Default for RollingActivityRing {
    fn default() -> Self {
        Self::new()
    }
}

impl RollingActivityRing {
    pub fn new() -> Self {
        Self {
            buckets: vec![ActivityBucket::default(); ACTIVITY_RING_SLOTS],
        }
    }

    pub fn record_batch(&mut self, now_sec: i64, batch: &HashMap<AggregationKey, u32>) {
        if batch.is_empty() {
            return;
        }
        let bucket_id = now_sec.div_euclid(ACTIVITY_BUCKET_SECS);
        let idx = (bucket_id as usize) & (ACTIVITY_RING_SLOTS - 1);
        let slot = &mut self.buckets[idx];
        if slot.bucket_id != bucket_id {
            slot.counts.clear();
            slot.bucket_id = bucket_id;
        }
        for (key, &count) in batch {
            if count == 0 || (key.lat_q == 0 && key.lon_q == 0) {
                continue;
            }
            let entry = slot.counts.entry(key.clone()).or_insert(0);
            *entry = entry.saturating_add(count);
        }
    }

    pub fn snapshot(
        &self,
        now_sec: i64,
        requested_window_secs: u32,
    ) -> (u32, Vec<(AggregationKey, u32)>) {
        let window_secs = if requested_window_secs == 0 {
            ACTIVITY_DEFAULT_WINDOW_SECS
        } else {
            requested_window_secs.clamp(ACTIVITY_MIN_WINDOW_SECS, ACTIVITY_MAX_WINDOW_SECS)
        };
        let current_bucket = now_sec.div_euclid(ACTIVITY_BUCKET_SECS);
        let min_bucket = (now_sec - window_secs as i64).div_euclid(ACTIVITY_BUCKET_SECS);

        let mut merged: HashMap<AggregationKey, u32> = HashMap::new();
        for slot in &self.buckets {
            if slot.bucket_id == 0 || slot.bucket_id < min_bucket || slot.bucket_id > current_bucket
            {
                continue;
            }
            for (key, &count) in &slot.counts {
                let entry = merged.entry(key.clone()).or_insert(0);
                *entry = entry.saturating_add(count);
            }
        }
        (window_secs, merged.into_iter().collect())
    }
}
