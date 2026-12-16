#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use bgpkit_parser::models::{AsPath, AsPathSegment, Asn, Community, MetaCommunity};
use bgpkit_parser::parse_ris_live_message;
use bgpkit_parser::parser::bmp::messages::BmpMessageBody;
use bgpkit_parser::{Elementor, parse_bmp_msg, parse_openbmp_header};
use bytes::Bytes;
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use ipnet::IpNet;
use log::{debug, info, warn};
use parking_lot::RwLock;
use rdkafka::config::ClientConfig;
use rdkafka::consumer::{Consumer, StreamConsumer};
use rdkafka::message::Message;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Utf8Bytes, protocol::Message as WsMessage},
};

pub mod city_ips;
pub mod classifier;
pub mod cloudflare;
pub mod db;
pub mod map;

pub mod rolling_windows;
pub mod stats;
use rolling_windows::*;
use stats::*;

use classifier::{
    ClassificationType, Classifier, DiskTrie, MessageContext, OUTAGE_HOLDOFF_SECS, PendingEvent,
    SharedStr, is_beacon_prefix, is_research_asn,
};
use db::{ClassificationStats, Db};
use map::Geolocation;

connectrpc::include_generated!();

pub use livemap::v1 as livemap_proto;

const FILE_DESCRIPTOR_SET: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/livemap_descriptor.bin"));

use buffa::{EnumValue, MessageField};
use connectrpc::{
    ConnectError, RequestContext, Response, ServiceRequest, ServiceResult, ServiceStream,
};
use http::{HeaderName, HeaderValue, Method};
use livemap_proto::{
    ActivityFrame, AggregatedEvent, Alert, AlertType, Classification as ProtoClassification,
    ClassificationCount, GeoData as ProtoGeoData, GetActivityAggregateRequest,
    GetActivityAggregateResponse, GetActivityHistoryRequest, GetActivityHistoryResponse,
    GetCloudflareOutagesRequest, GetCloudflareOutagesResponse, GetRecentAlertsRequest,
    GetRecentAlertsResponse, GetSummaryRequest, GetSummaryResponse, LiveMapService as LiveMapTrait,
    LiveMapServiceExt, RPKIStatus, StateTransition, StreamAlertsRequest, StreamAlertsResponse,
    StreamStateTransitionsRequest, StreamStateTransitionsResponse, SubscribeEventsRequest,
    SubscribeEventsResponse,
};
use tokio_stream::wrappers::ReceiverStream;
use tower_http::cors::{AllowOrigin, CorsLayer};

fn map_classification(c: ClassificationType) -> ProtoClassification {
    match c {
        ClassificationType::None => ProtoClassification::Unspecified,
        ClassificationType::Bogon => ProtoClassification::Bogon,
        ClassificationType::Hijack => ProtoClassification::Hijack,
        ClassificationType::RouteLeak => ProtoClassification::RouteLeak,
        ClassificationType::Outage => ProtoClassification::Outage,
        ClassificationType::DDoSMitigation => ProtoClassification::DdosMitigation,
        ClassificationType::Flap => ProtoClassification::Flap,
        ClassificationType::PathHunting => ProtoClassification::PathHunting,
        ClassificationType::Discovery => ProtoClassification::Discovery,
        ClassificationType::MinorRouteLeak => ProtoClassification::MinorRouteLeak,
    }
}

fn bin_activity_events(entries: &[(AggregationKey, u32)]) -> Vec<AggregatedEvent> {
    let mut binned: HashMap<(i32, i32, ProtoClassification), u32> = HashMap::new();
    for (k, count) in entries {
        if *count == 0 || (k.lat_q == 0 && k.lon_q == 0) {
            continue;
        }
        // Quantize from 0.1 deg (lat_q) to 0.5 deg cells so stored 1m frames stay tiny (~2-5 KB gzipped)
        let lat_h = ((k.lat_q as f32 / 10.0) * 2.0).round() as i32;
        let lon_h = ((k.lon_q as f32 / 10.0) * 2.0).round() as i32;
        let class = map_classification(k.classification);
        let entry = binned.entry((lat_h, lon_h, class)).or_insert(0);
        *entry = entry.saturating_add(*count);
    }
    binned
        .into_iter()
        .map(|((lat_h, lon_h, class), count)| AggregatedEvent {
            geo: MessageField::some(ProtoGeoData {
                lat: lat_h as f32 * 0.5,
                lon: lon_h as f32 * 0.5,
                ..Default::default()
            }),
            classification: class.into(),
            count,
            ..Default::default()
        })
        .collect()
}

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    pub global_stats: StatsSnapshot,
    pub class_stats: HashMap<i32, StatsSnapshot>,
    pub timestamp: i64,
}

#[allow(clippy::type_complexity)]
struct AppState {
    subscribers: RwLock<Vec<mpsc::Sender<Result<SubscribeEventsResponse, ConnectError>>>>,
    alert_subscribers: RwLock<Vec<mpsc::Sender<Result<StreamAlertsResponse, ConnectError>>>>,
    transition_subscribers: RwLock<
        Vec<(
            mpsc::Sender<Result<StreamStateTransitionsResponse, ConnectError>>,
            HashSet<ClassificationType>,
        )>,
    >,
    global_stats: CumulativeStats,
    ris_live_stats: CumulativeStats,
    routeviews_stats: CumulativeStats,
    beacon_stats: CumulativeStats,
    research_stats: CumulativeStats,
    class_stats: HashMap<ClassificationType, CumulativeStats>,
    input_tx: mpsc::Sender<(PendingEvent, bool)>,
    max_lag: AtomicU64,
    ingestion_start_ts: i64,
    cached_global_asn_count: AtomicU64,
    cached_global_prefix_count: AtomicU64,
    cached_global_ipv4_prefix_count: AtomicU64,
    cached_global_ipv6_prefix_count: AtomicU64,
    cached_global_ipv4_count: AtomicU64,
    cached_class_db_stats: RwLock<HashMap<ClassificationType, ClassificationStats>>,
    cached_class_ipv4_counts: RwLock<HashMap<ClassificationType, u64>>,
    loading_historical: AtomicBool,

    top_flappiest_networks: RwLock<Vec<livemap_proto::FlappiestNetworkStats>>,
    top_largest_org_name: RwLock<String>,
    top_largest_org_ipv4_count: AtomicU64,
    top_rpki_valid_ipv4: AtomicU64,
    top_rpki_invalid_ipv4: AtomicU64,
    top_rpki_not_found_ipv4: AtomicU64,
    top_rpki_valid_ipv6: AtomicU64,
    top_rpki_invalid_ipv6: AtomicU64,
    top_rpki_not_found_ipv6: AtomicU64,
    top_volatile_countries: RwLock<Vec<livemap_proto::CountryInstabilityStats>>,
    top_upstream_transits: RwLock<Vec<livemap_proto::UpstreamTransitStats>>,
    country_network_stats: RwLock<Vec<livemap_proto::CountryNetworkStats>>,
    cloudflare_cache: Arc<RwLock<cloudflare::CloudflareCache>>,
    city_ips: city_ips::CityIpsCache,
    activity_ring: RwLock<RollingActivityRing>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct CachedCountryNetStat {
    c: String,
    rv: u32,
    ri: u32,
    rn: u32,
    v4: u32,
    v6: u32,
}

struct LiveMapServiceImpl {
    state: Arc<AppState>,
    classifier: Arc<Classifier>,
}

#[allow(refining_impl_trait)]
impl LiveMapTrait for LiveMapServiceImpl {
    async fn stream_alerts(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, StreamAlertsRequest>,
    ) -> ServiceResult<ServiceStream<StreamAlertsResponse>> {
        let (tx, rx) = mpsc::channel(100);
        self.state.alert_subscribers.write().push(tx);
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn subscribe_events(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, SubscribeEventsRequest>,
    ) -> ServiceResult<ServiceStream<SubscribeEventsResponse>> {
        let (tx, rx) = mpsc::channel(100);
        self.state.subscribers.write().push(tx);
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn stream_state_transitions(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, StreamStateTransitionsRequest>,
    ) -> ServiceResult<ServiceStream<StreamStateTransitionsResponse>> {
        let (tx, rx) = mpsc::channel(100);
        let target_states: HashSet<ClassificationType> = req
            .to_owned_message()
            .target_states
            .into_iter()
            .filter_map(|v| {
                let raw = v.to_i32();
                for i in 0..10 {
                    let ct = ClassificationType::from_i32(i);
                    if map_classification(ct) as i32 == raw {
                        return Some(ct);
                    }
                }
                None
            })
            .collect();
        self.state
            .transition_subscribers
            .write()
            .push((tx, target_states));
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn get_recent_alerts(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, GetRecentAlertsRequest>,
    ) -> ServiceResult<GetRecentAlertsResponse> {
        let alerts = self
            .classifier
            .state_db
            .as_ref()
            .map(|db: &Arc<Db>| db.get_recent_alerts())
            .unwrap_or_default();
        Ok(Response::new(GetRecentAlertsResponse {
            alerts,
            ..Default::default()
        }))
    }

    async fn get_flappiest_networks(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, livemap_proto::GetFlappiestNetworksRequest>,
    ) -> ServiceResult<livemap_proto::GetFlappiestNetworksResponse> {
        let limit = req.limit.clamp(1, 100);
        let flappiest = self
            .classifier
            .state_db
            .as_ref()
            .map(|db| db.get_flappiest_asns(limit))
            .unwrap_or_default();

        let mut stats = Vec::new();
        for f in flappiest {
            stats.push(livemap_proto::FlappiestNetworkStats {
                asn: f.asn,
                network_name: self.classifier.get_as_name(f.asn).unwrap_or_default(),
                event_rate: 0.0,
                flap_count: f.flap_count,
                prefix: String::new(),
                flapping_since: f.flapping_since,
                leader_since: f.leader_since,
                ..Default::default()
            });
        }

        Ok(Response::new(livemap_proto::GetFlappiestNetworksResponse {
            flappiest_networks: stats,
            ..Default::default()
        }))
    }

    async fn get_cloudflare_outages(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, GetCloudflareOutagesRequest>,
    ) -> ServiceResult<GetCloudflareOutagesResponse> {
        let (mut outages, configured, updated_at, last_error_at) = {
            let guard = self.state.cloudflare_cache.read();
            (
                guard.outages.clone(),
                guard.configured,
                guard.updated_at,
                guard.last_error_at,
            )
        };

        // Lazily enrich any ASN/company outages that were fetched before BGP prefixes finished syncing
        let needs_enrich = outages.iter().any(|o| {
            o.ongoing
                && o.lat == 0.0
                && o.lon == 0.0
                && (o.locations.is_empty() || !o.asns.is_empty())
        });
        if needs_enrich {
            let classifier = self.classifier.clone();
            let cache = self.state.cloudflare_cache.clone();
            let enriched = tokio::task::spawn_blocking(move || {
                for o in &mut outages {
                    if o.ongoing && o.lat == 0.0 && o.lon == 0.0 {
                        cloudflare::enrich_outage(o, &classifier);
                    }
                }
                outages
            })
            .await
            .unwrap_or_default();
            // Write back resolved coordinates so subsequent RPC polls hit the warm cache
            {
                let mut guard = cache.write();
                if guard.updated_at == updated_at {
                    guard.outages = enriched.clone();
                }
            }
            outages = enriched;
        }

        Ok(Response::new(GetCloudflareOutagesResponse {
            outages,
            configured,
            updated_at,
            last_error_at,
            ..Default::default()
        }))
    }

    async fn get_activity_aggregate(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, GetActivityAggregateRequest>,
    ) -> ServiceResult<GetActivityAggregateResponse> {
        let now = Utc::now().timestamp();
        let (window_seconds, entries) = self
            .state
            .activity_ring
            .read()
            .snapshot(now, req.window_seconds);
        let events = entries
            .into_iter()
            .map(|(k, count)| AggregatedEvent {
                geo: MessageField::some(ProtoGeoData {
                    lat: k.lat_q as f32 / 10.0,
                    lon: k.lon_q as f32 / 10.0,
                    ..Default::default()
                }),
                classification: map_classification(k.classification).into(),
                count,
                ..Default::default()
            })
            .collect();
        Ok(Response::new(GetActivityAggregateResponse {
            window_seconds,
            timestamp: now,
            events,
            ..Default::default()
        }))
    }

    async fn get_activity_history(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, GetActivityHistoryRequest>,
    ) -> ServiceResult<GetActivityHistoryResponse> {
        let now = Utc::now().timestamp();
        let end_ts = if req.end_ts > 0 { req.end_ts } else { now };
        let start_ts = if req.start_ts > 0 {
            req.start_ts
        } else {
            end_ts.saturating_sub(24 * 3600)
        };
        let bucket_seconds = if req.bucket_seconds == 0 {
            300
        } else {
            req.bucket_seconds.clamp(60, 3600)
        };

        let db_opt = self.classifier.state_db.clone();
        let mut frames = if let Some(db) = db_opt {
            tokio::task::spawn_blocking(move || {
                db.get_activity_history(start_ts, end_ts, bucket_seconds)
            })
            .await
            .unwrap_or_default()
        } else {
            Vec::new()
        };

        // If the collector just started and hasn't flushed a 1m frame yet, include the live ring snapshot
        if frames.is_empty() {
            let (win_secs, entries) = self
                .state
                .activity_ring
                .read()
                .snapshot(now, bucket_seconds.min(300));
            let events = bin_activity_events(&entries);
            let ongoing_cf: Vec<_> = self
                .state
                .cloudflare_cache
                .read()
                .outages
                .iter()
                .filter(|o| o.ongoing)
                .cloned()
                .collect();
            let recent_alerts = self
                .classifier
                .state_db
                .as_ref()
                .map(|db| {
                    db.get_recent_alerts()
                        .into_iter()
                        .filter(|a| now - a.timestamp <= 900)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if !events.is_empty() || !ongoing_cf.is_empty() || !recent_alerts.is_empty() {
                frames.push(ActivityFrame {
                    timestamp: now,
                    window_seconds: win_secs,
                    events,
                    alerts: recent_alerts,
                    cloudflare_outages: ongoing_cf,
                    ..Default::default()
                });
            }
        }

        Ok(Response::new(GetActivityHistoryResponse {
            bucket_seconds,
            frames,
            ..Default::default()
        }))
    }

    async fn get_summary(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, GetSummaryRequest>,
    ) -> ServiceResult<GetSummaryResponse> {
        let now = Utc::now().timestamp();
        let start_ts = self.state.ingestion_start_ts;
        let db_stats = self.state.cached_class_db_stats.read();
        let ipv4_counts = self.state.cached_class_ipv4_counts.read();
        let mut classification_counts = Vec::new();
        let indices = [1, 2, 3, 4, 5, 6, 8, 9, 10];
        for i in indices {
            let k = ClassificationType::from_i32(i);
            let mut rate = 0.0;
            let mut window_count = 0;
            let mut total_count = 0;
            if let Some(s) = self.state.class_stats.get(&k) {
                rate = s.get_current_rate(now, start_ts);
                window_count = s.get_window_count(now) as u32;
                total_count = s.msg_count.load(Ordering::Relaxed);
            }
            let lookup_key = if k == ClassificationType::Discovery {
                ClassificationType::None
            } else {
                k
            };
            let (p_count, a_count, v4_p_count, v6_p_count) = match db_stats.get(&lookup_key) {
                Some(st) => (
                    st.total_prefixes,
                    st.asn_count,
                    st.ipv4_prefixes,
                    st.ipv6_prefixes,
                ),
                None => (0, 0, 0, 0),
            };
            let final_ipv4_count = if v4_p_count == 0 {
                0
            } else {
                match ipv4_counts.get(&lookup_key).copied().unwrap_or(0) {
                    // Approximate fallback until the heavy IP aggregation runs
                    0 => v4_p_count as u64 * 256,
                    c => c,
                }
            };
            classification_counts.push(ClassificationCount {
                classification: map_classification(k).into(),
                count: window_count,
                messages_per_second: rate,
                asn_count: a_count,
                prefix_count: p_count,
                ipv4_prefix_count: v4_p_count,
                ipv6_prefix_count: v6_p_count,
                ipv4_count: final_ipv4_count,
                total_count,
                ..Default::default()
            });
        }
        let largest_org_name = self.state.top_largest_org_name.read().clone();
        let largest_org_ipv4_count = self
            .state
            .top_largest_org_ipv4_count
            .load(Ordering::Relaxed);

        Ok(Response::new(GetSummaryResponse {
            messages_per_second: self.state.global_stats.get_current_rate(now, start_ts),
            asn_count: self.state.cached_global_asn_count.load(Ordering::Relaxed) as u32,
            prefix_count: self
                .state
                .cached_global_prefix_count
                .load(Ordering::Relaxed) as u32,
            classification_counts,
            ipv4_prefix_count: self
                .state
                .cached_global_ipv4_prefix_count
                .load(Ordering::Relaxed) as u32,
            ipv6_prefix_count: self
                .state
                .cached_global_ipv6_prefix_count
                .load(Ordering::Relaxed) as u32,
            ipv4_count: self.state.cached_global_ipv4_count.load(Ordering::Relaxed),
            input_channel_len: 200000 - self.state.input_tx.capacity() as u32,
            input_channel_capacity: 200000,
            max_lag_seconds: self.state.max_lag.load(Ordering::Relaxed) as u32,
            loading_historical: self.state.loading_historical.load(Ordering::Relaxed),
            event_composition: Vec::new(),
            last_rpki_status: EnumValue::from(RPKIStatus::Unspecified),
            flappiest_network_stats: self.state.top_flappiest_networks.read().clone(),
            largest_org_name,
            largest_org_ipv4_count,
            rpki_valid_ipv4: self.state.top_rpki_valid_ipv4.load(Ordering::Relaxed),
            rpki_invalid_ipv4: self.state.top_rpki_invalid_ipv4.load(Ordering::Relaxed),
            rpki_not_found_ipv4: self.state.top_rpki_not_found_ipv4.load(Ordering::Relaxed),
            rpki_valid_ipv6: self.state.top_rpki_valid_ipv6.load(Ordering::Relaxed),
            rpki_invalid_ipv6: self.state.top_rpki_invalid_ipv6.load(Ordering::Relaxed),
            rpki_not_found_ipv6: self.state.top_rpki_not_found_ipv6.load(Ordering::Relaxed),
            top_volatile_countries: self.state.top_volatile_countries.read().clone(),
            max_prepended_path: MessageField::from(
                self.classifier.max_prepended_path.read().as_ref().map(|p| {
                    livemap_proto::PrependingStats {
                        asn: p.asn,
                        as_name: self.classifier.get_as_name(p.asn).unwrap_or_default(),
                        prefix: p.prefix.clone(),
                        path_length: p.path_length,
                        prepend_count: p.prepend_count,
                        ..Default::default()
                    }
                }),
            ),
            top_upstream_transits: self.state.top_upstream_transits.read().clone(),
            source_stats: vec![
                livemap_proto::SourceStats {
                    source: "RIS Live".to_string(),
                    messages_per_second: self.state.ris_live_stats.get_current_rate(now, start_ts),
                    total_count: self.state.ris_live_stats.msg_count.load(Ordering::Relaxed),
                    ..Default::default()
                },
                livemap_proto::SourceStats {
                    source: "RouteViews".to_string(),
                    messages_per_second: self
                        .state
                        .routeviews_stats
                        .get_current_rate(now, start_ts),
                    total_count: self
                        .state
                        .routeviews_stats
                        .msg_count
                        .load(Ordering::Relaxed),
                    ..Default::default()
                },
            ],
            country_network_stats: self.state.country_network_stats.read().clone(),
            peering_hubs: self
                .state
                .city_ips
                .get_peering_hubs()
                .into_iter()
                .map(|h| livemap_proto::PeeringHubStats {
                    city: h.city,
                    country: h.country,
                    region: h.region,
                    lat: h.lat as f32,
                    lon: h.lon as f32,
                    capacity_tbps: h.capacity_tbps as f32,
                    member_count: h.member_count,
                    facility_count: h.facility_count,
                    ..Default::default()
                })
                .collect(),
            regional_backbone: self
                .state
                .city_ips
                .get_regional_backbone()
                .into_iter()
                .map(|r| livemap_proto::RegionalBackboneStats {
                    region: r.region,
                    peering_capacity_tbps: r.peering_capacity_tbps as f32,
                    peering_members: r.peering_members,
                    facility_count: r.facility_count,
                    submarine_cables: r.submarine_cables,
                    landing_points: r.landing_points,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }))
    }
}

fn empty_shared_str() -> SharedStr {
    static EMPTY: OnceLock<SharedStr> = OnceLock::new();
    EMPTY.get_or_init(|| Arc::new(String::new())).clone()
}

fn routeviews_shared_str() -> SharedStr {
    static RV: OnceLock<SharedStr> = OnceLock::new();
    RV.get_or_init(|| Arc::new("routeviews".to_string()))
        .clone()
}

fn extract_as_path(as_path: Option<&AsPath>) -> (Vec<u32>, usize, SharedStr) {
    let Some(p) = as_path else {
        return (Vec::new(), 0, empty_shared_str());
    };
    let mut path_len = 0usize;
    let mut raw_path = Vec::with_capacity(8);
    for seg in &p.segments {
        match seg {
            AsPathSegment::AsSequence(asns) | AsPathSegment::ConfedSequence(asns) => {
                path_len += asns.len();
                for asn in asns {
                    raw_path.push(u32::from(*asn));
                }
            }
            AsPathSegment::AsSet(asns) | AsPathSegment::ConfedSet(asns) => {
                path_len += asns.len();
            }
        }
    }
    let path_str = Arc::new(p.to_string());
    (raw_path, path_len, path_str)
}

#[inline]
fn has_ddos_community(communities: Option<&Vec<MetaCommunity>>, net: IpNet) -> bool {
    let (is_eligible, is_host_route) = match net {
        IpNet::V4(v4) => (v4.prefix_len() >= 24, v4.prefix_len() == 32),
        IpNet::V6(v6) => (v6.prefix_len() >= 48, v6.prefix_len() == 128),
    };
    if !is_eligible {
        return false;
    }
    let Some(comms) = communities else {
        return false;
    };
    for comm in comms {
        if let MetaCommunity::Plain(Community::Custom(asn, 666)) = comm {
            // RFC 7999 well-known BLACKHOLE (65535:666) on /24+ v4 or /48+ v6,
            // or legacy provider ASN:666 strictly on host routes (/32 v4, /128 v6).
            if u32::from(*asn) == 65535 || is_host_route {
                return true;
            }
        }
    }
    false
}

enum RawWorkItem {
    RisLive(Utf8Bytes),
    RouteViews(Vec<u8>),
}

#[derive(Clone)]
struct BgpWorkerPool {
    senders: Arc<Vec<mpsc::Sender<RawWorkItem>>>,
    counter: Arc<AtomicUsize>,
}

impl BgpWorkerPool {
    fn new(
        num_workers: usize,
        classifier: Arc<Classifier>,
        geo: Arc<Geolocation>,
        tx: mpsc::Sender<(PendingEvent, bool)>,
        handle: tokio::runtime::Handle,
    ) -> Self {
        let mut senders = Vec::with_capacity(num_workers);
        for worker_idx in 0..num_workers {
            let (work_tx, mut work_rx) = mpsc::channel::<RawWorkItem>(16384);
            senders.push(work_tx);
            let c = classifier.clone();
            let g = geo.clone();
            let t = tx.clone();
            let h = handle.clone();
            std::thread::Builder::new()
                .name(format!("bgp-worker-{}", worker_idx))
                .spawn(move || {
                    while let Some(first) = work_rx.blocking_recv() {
                        Self::run_item(first, &c, &g, &t, &h);
                        let mut drained = 0usize;
                        while drained < 64 {
                            match work_rx.try_recv() {
                                Ok(item) => {
                                    Self::run_item(item, &c, &g, &t, &h);
                                    drained += 1;
                                }
                                Err(_) => break,
                            }
                        }
                    }
                })
                .expect("Failed to spawn bgp worker thread");
        }
        Self {
            senders: Arc::new(senders),
            counter: Arc::new(AtomicUsize::new(0)),
        }
    }

    #[inline]
    fn run_item(
        item: RawWorkItem,
        classifier: &Arc<Classifier>,
        geo: &Arc<Geolocation>,
        tx: &mpsc::Sender<(PendingEvent, bool)>,
        handle: &tokio::runtime::Handle,
    ) {
        match item {
            RawWorkItem::RisLive(text) => {
                process_ris_live_message_sync(text, classifier, geo, tx, handle);
            }
            RawWorkItem::RouteViews(payload) => {
                process_routeviews_message_sync(payload, classifier, geo, tx, handle);
            }
        }
    }

    #[inline]
    async fn submit(&self, item: RawWorkItem) {
        // Group 32 consecutive messages per worker for cache locality and fewer wakeups
        let idx = (self.counter.fetch_add(1, Ordering::Relaxed) >> 5) % self.senders.len();
        let _ = self.senders[idx].send(item).await;
    }
}

fn process_ris_live_message_sync(
    text: Utf8Bytes,
    classifier: &Arc<Classifier>,
    geo: &Arc<Geolocation>,
    tx: &mpsc::Sender<(PendingEvent, bool)>,
    handle: &tokio::runtime::Handle,
) {
    let bgp_msg = match parse_ris_live_message(text.as_str()) {
        Ok(msg) => msg,
        Err(_) => {
            return;
        }
    };
    let now = Utc::now().timestamp();
    let mut last_peer: Option<(std::net::IpAddr, SharedStr, SharedStr)> = None;

    for elem in bgp_msg {
        let is_withdrawal = elem.elem_type == bgpkit_parser::models::ElemType::WITHDRAW;
        let (raw_path, path_len, path_str) = if is_withdrawal {
            (Vec::new(), 0, empty_shared_str())
        } else {
            extract_as_path(elem.as_path.as_ref())
        };
        let mut origin_asn = elem
            .origin_asns
            .as_ref()
            .and_then(|v| v.first())
            .map(|asn: &Asn| u32::from(*asn))
            .unwrap_or_default();
        if origin_asn == 0
            && let Some(&last_asn) = raw_path.last()
        {
            origin_asn = last_asn;
        }

        let net = elem.prefix.prefix;
        let geo_data = geo.lookup(net.addr()).or_else(|| geo.lookup(elem.peer_ip));
        let (lat, lon, city, country) = match geo_data {
            Some(gd) => (gd.lat, gd.lon, gd.city, gd.country),
            None => (0.0, 0.0, None, None),
        };

        let (peer_shared, session_key) = match &last_peer {
            Some((ip, ps, sk)) if *ip == elem.peer_ip => (ps.clone(), sk.clone()),
            _ => {
                let peer_s = elem.peer_ip.to_string();
                let sk = Arc::new(format!("{}:{}", peer_s, peer_s));
                let ps = Arc::new(peer_s);
                last_peer = Some((elem.peer_ip, ps.clone(), sk.clone()));
                (ps, sk)
            }
        };

        let is_ddos_community =
            !is_withdrawal && has_ddos_community(elem.communities.as_ref(), net);
        let prefix_str = elem.prefix.to_string();

        let ctx = MessageContext {
            now,
            host: peer_shared.clone(),
            peer: peer_shared.clone(),
            session_key,
            is_withdrawal,
            path_str,
            raw_path,
            comm_str: empty_shared_str(),
            is_ddos_community,
            prefix_net: Some(net),
            origin_asn,
            path_len,
            source: "ris".to_string(),
        };
        let (event_opt, needs_timer) =
            classifier.classify_event(prefix_str.clone(), &ctx, lat, lon, city, country);
        let is_classified = event_opt.is_some();
        let pending = event_opt.unwrap_or_else(|| PendingEvent {
            prefix: if needs_timer {
                prefix_str.clone()
            } else {
                String::new()
            },
            prefix_net: Some(net),
            asn: origin_asn,
            as_name: String::new(),
            peer_ip: String::new(),
            historical_asn: 0,
            timestamp: now,
            classification_type: ClassificationType::None,
            old_classification: ClassificationType::None,
            incident_id: None,
            incident_start_time: 0,
            leak_detail: None,
            anomaly_details: None,
            source: "ris".to_string(),
            lat,
            lon,
            city: None,
            country: None,
            num_flaps: 0,
        });
        let _ = tx.blocking_send((pending, is_classified));

        if needs_timer {
            let p = prefix_str;
            let c = classifier.clone();
            let t = tx.clone();
            handle.spawn(async move {
                tokio::time::sleep(Duration::from_secs(OUTAGE_HOLDOFF_SECS as u64)).await;
                let check_now = Utc::now().timestamp();
                if let Some(event) = c.check_outage(&p, check_now) {
                    let _ = t.send((event, true)).await;
                }
            });
        }
    }
}

async fn consume_ris_live(workers: BgpWorkerPool, subscription: String) {
    let mut backoff = Duration::from_secs(1);
    loop {
        debug!("Connecting to RIS Live...");
        if let Ok((mut socket, _)) = connect_async("ws://ris-live.ripe.net/v1/ws/").await {
            backoff = Duration::from_secs(1);
            if socket
                .send(WsMessage::Text(subscription.clone().into()))
                .await
                .is_err()
            {
                continue;
            }
            info!("Subscribed to RIS Live with: {}", subscription);
            let (mut ws_tx, mut ws_rx) = socket.split();
            let mut hb = tokio::time::interval(Duration::from_secs(30));
            tokio::select! {
                _ = async { loop { hb.tick().await; if ws_tx.send(WsMessage::Ping(vec![].into())).await.is_err() { break; } } } => {}
                res = async {
                    while let Some(msg_res) = ws_rx.next().await {
                        match msg_res {
                            Ok(WsMessage::Text(text)) => {
                                workers.submit(RawWorkItem::RisLive(text)).await;
                            }
                            Ok(_) => {},
                            Err(e) => return Err(e),
                        }
                    }
                    Ok::<(), tokio_tungstenite::tungstenite::Error>(())
                } => { if let Err(e) = res { warn!("RIS Live connection error: {}", e); } }
            }
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(60));
    }
}

fn process_routeviews_message_sync(
    payload: Vec<u8>,
    classifier: &Arc<Classifier>,
    geo: &Arc<Geolocation>,
    tx: &mpsc::Sender<(PendingEvent, bool)>,
    handle: &tokio::runtime::Handle,
) {
    let mut bytes = Bytes::from(payload);
    let header = match parse_openbmp_header(&mut bytes) {
        Ok(h) => h,
        Err(_) => return,
    };
    let msg = match parse_bmp_msg(&mut bytes) {
        Ok(m) => m,
        Err(_) => return,
    };
    let now = Utc::now().timestamp();
    if let (Some(ph), BmpMessageBody::RouteMonitoring(rm)) = (msg.per_peer_header, msg.message_body)
    {
        let host_shared = routeviews_shared_str();
        let peer_s = ph.peer_ip.to_string();
        let session_key = Arc::new(format!("routeviews:{}", peer_s));
        let peer_shared = Arc::new(peer_s);

        for elem in
            Elementor::bgp_to_elems(rm.bgp_message, header.timestamp, &ph.peer_ip, &ph.peer_asn)
        {
            let is_withdrawal = elem.elem_type == bgpkit_parser::models::ElemType::WITHDRAW;
            let (raw_path, path_len, path_str) = if is_withdrawal {
                (Vec::new(), 0, empty_shared_str())
            } else {
                extract_as_path(elem.as_path.as_ref())
            };
            let mut origin_asn = elem
                .origin_asns
                .as_ref()
                .and_then(|v| v.first())
                .map(|asn: &Asn| u32::from(*asn))
                .unwrap_or_default();
            if origin_asn == 0
                && let Some(&last_asn) = raw_path.last()
            {
                origin_asn = last_asn;
            }
            let net = elem.prefix.prefix;
            let geo_data = geo.lookup(net.addr()).or_else(|| geo.lookup(elem.peer_ip));
            let (lat, lon, city, country) = match geo_data {
                Some(gd) => (gd.lat, gd.lon, gd.city, gd.country),
                None => (0.0, 0.0, None, None),
            };
            let is_ddos_community =
                !is_withdrawal && has_ddos_community(elem.communities.as_ref(), net);
            let prefix_str = elem.prefix.to_string();

            let ctx = MessageContext {
                now,
                host: host_shared.clone(),
                peer: peer_shared.clone(),
                session_key: session_key.clone(),
                is_withdrawal,
                path_str,
                raw_path,
                comm_str: empty_shared_str(),
                is_ddos_community,
                prefix_net: Some(net),
                origin_asn,
                path_len,
                source: "routeviews".to_string(),
            };
            let (event_opt, needs_timer) =
                classifier.classify_event(prefix_str.clone(), &ctx, lat, lon, city, country);
            let is_classified = event_opt.is_some();
            let pending = event_opt.unwrap_or_else(|| PendingEvent {
                prefix: if needs_timer {
                    prefix_str.clone()
                } else {
                    String::new()
                },
                prefix_net: Some(net),
                asn: origin_asn,
                as_name: String::new(),
                peer_ip: String::new(),
                historical_asn: 0,
                timestamp: now,
                classification_type: ClassificationType::None,
                old_classification: ClassificationType::None,
                incident_id: None,
                incident_start_time: 0,
                leak_detail: None,
                anomaly_details: None,
                source: "routeviews".to_string(),
                lat,
                lon,
                city: None,
                country: None,
                num_flaps: 0,
            });
            let _ = tx.blocking_send((pending, is_classified));

            if needs_timer {
                let p = prefix_str;
                let c = classifier.clone();
                let t = tx.clone();
                handle.spawn(async move {
                    tokio::time::sleep(Duration::from_secs(OUTAGE_HOLDOFF_SECS as u64)).await;
                    let check_now = Utc::now().timestamp();
                    if let Some(event) = c.check_outage(&p, check_now) {
                        let _ = t.send((event, true)).await;
                    }
                });
            }
        }
    }
}

async fn consume_routeviews(workers: BgpWorkerPool) {
    let mut backoff = Duration::from_secs(5);
    let group_id = format!(
        "livemap-kmcd-dev-routeviews-{}",
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    let pattern = "^routeviews\\..*\\..*\\.bmp_raw";

    loop {
        debug!("Connecting to RouteViews Kafka with group {}...", group_id);
        let res: Result<StreamConsumer, _> = ClientConfig::new()
            .set("bootstrap.servers", "stream.routeviews.org:9092")
            .set("group.id", &group_id)
            .set("auto.offset.reset", "latest")
            .set("session.timeout.ms", "60000")
            .set("heartbeat.interval.ms", "20000")
            .set("max.poll.interval.ms", "900000") // 15 minutes
            .set("enable.auto.commit", "true")
            .set("fetch.wait.max.ms", "100")
            .set("fetch.min.bytes", "65536")
            .set("broker.address.family", "v4") // Force IPv4 to prevent IPv6 routing failures
            .create();
        if let Ok(consumer) = res
            && consumer.subscribe(&[pattern]).is_ok()
        {
            info!(
                "Subscribed to RouteViews Kafka topics using pattern: {}",
                pattern
            );
            backoff = Duration::from_secs(5);
            loop {
                match consumer.recv().await {
                    Ok(msg) => {
                        if let Some(p) = msg.payload() {
                            workers.submit(RawWorkItem::RouteViews(p.to_vec())).await;
                        }
                    }
                    Err(e) => {
                        warn!("RouteViews Kafka receive error: {}. Reconnecting...", e);
                        break;
                    }
                }
            }
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(300));
    }
}

use clap::Parser;

#[derive(Parser, Debug)]
#[command(author, version, about, long_about = None)]
struct Args {
    /// Paths to MMDB files for geolocation
    #[arg(short, long, required = true)]
    mmdb: Vec<String>,

    /// Listen address for the gRPC server
    #[arg(short, long, default_value = "127.0.0.1:50051")]
    listen: String,

    /// Directory to store databases
    #[arg(long, default_value = "db")]
    db_dir: String,

    /// Allowed CORS origin for gRPC-Web clients (use "*" for any origin)
    #[arg(long, default_value = "*")]
    cors_origin: String,

    /// Cloudflare Radar API token (or set CLOUDFLARE_API_TOKEN env var)
    #[arg(long)]
    cloudflare_api_token: Option<String>,
}

fn entry_to_transition(e: &WindowEntry, class: ClassificationType) -> StateTransition {
    StateTransition {
        incident_id: String::new(), // incident_id is not stored in WindowEntry
        prefix: (*e.prefix).clone(),
        asn: e.asn,
        as_name: (*e.as_name).clone(),
        geo: MessageField::some(ProtoGeoData {
            lat: e.lat,
            lon: e.lon,
            ..Default::default()
        }),
        city: e.city.as_ref().map(|s| (**s).clone()).unwrap_or_default(),
        country: e
            .country
            .as_ref()
            .map(|s| (**s).clone())
            .unwrap_or_default(),
        new_state: map_classification(class).into(),
        old_state: map_classification(ClassificationType::None).into(),
        start_time: e.ts,
        end_time: e.ts,
        leak_detail: MessageField::none(),
        organization: e
            .org_name
            .as_ref()
            .map(|s| (**s).clone())
            .unwrap_or_default(),
        anomaly_details: String::new(),
        rpki_status: EnumValue::from(RPKIStatus::Unspecified), // rpki_status is not stored in WindowEntry
        ..Default::default()
    }
}

fn get_alert_key(alert: &Alert) -> String {
    let target = match alert.alert_type.as_known() {
        Some(AlertType::ByLocation) => {
            if let Some(loc) = alert.location.as_option() {
                format!("{:.1}:{:.1}", loc.lat, loc.lon)
            } else {
                "unknown".to_string()
            }
        }
        Some(AlertType::ByAsn) => alert.asn.to_string(),
        Some(AlertType::ByCountry) => alert.country.clone(),
        Some(AlertType::ByOrganization) => alert.organization.clone(),
        _ => "unknown".to_string(),
    };
    // Use a 4-hour window for de-duplication
    let window = alert.timestamp / (4 * 3600);
    format!(
        "{}:{}:{}:{}",
        alert.alert_type.to_i32(),
        alert.classification.to_i32(),
        target,
        window
    )
}

fn select_dominant_location(
    entries: &[Arc<WindowEntry>],
    forced_country: Option<&str>,
) -> livemap_proto::AlertLocation {
    let mut city_clusters: HashMap<(&str, &str), (usize, f64, f64)> = HashMap::new();
    let mut geo_clusters: HashMap<(i32, i32), (usize, f64, f64, &str)> = HashMap::new();
    let mut country_counts: HashMap<&str, usize> = HashMap::new();

    for e in entries {
        let country = forced_country.unwrap_or_else(|| e.country.as_deref().map_or("", |s| s));
        if !country.is_empty() {
            *country_counts.entry(country).or_insert(0) += 1;
        }
        let has_coords = e.lat != 0.0 || e.lon != 0.0;
        if !has_coords {
            continue;
        }
        if let Some(city) = e.city.as_deref().filter(|c| !c.is_empty()) {
            let entry = city_clusters
                .entry((city, country))
                .or_insert((0, 0.0, 0.0));
            entry.0 += 1;
            entry.1 += e.lat as f64;
            entry.2 += e.lon as f64;
        }
        let bucket = ((e.lat * 2.0).round() as i32, (e.lon * 2.0).round() as i32);
        let geo = geo_clusters.entry(bucket).or_insert((0, 0.0, 0.0, country));
        geo.0 += 1;
        geo.1 += e.lat as f64;
        geo.2 += e.lon as f64;
        if geo.3.is_empty() && !country.is_empty() {
            geo.3 = country;
        }
    }

    if let Some(((city, country), (count, sum_lat, sum_lon))) =
        city_clusters
            .into_iter()
            .max_by(|((c1, co1), (n1, _, _)), ((c2, co2), (n2, _, _))| {
                n1.cmp(n2)
                    .then_with(|| c2.cmp(c1))
                    .then_with(|| co2.cmp(co1))
            })
    {
        return livemap_proto::AlertLocation {
            city: city.to_string(),
            country: country.to_string(),
            lat: (sum_lat / count as f64) as f32,
            lon: (sum_lon / count as f64) as f32,
            radius_km: 0.0,
            ..Default::default()
        };
    }

    if let Some((_, (count, sum_lat, sum_lon, country))) =
        geo_clusters.into_iter().max_by_key(|&(_, (n, _, _, _))| n)
    {
        return livemap_proto::AlertLocation {
            city: String::new(),
            country: country.to_string(),
            lat: (sum_lat / count as f64) as f32,
            lon: (sum_lon / count as f64) as f32,
            radius_km: 0.0,
            ..Default::default()
        };
    }

    let top_country = forced_country.unwrap_or_else(|| {
        country_counts
            .into_iter()
            .max_by_key(|&(_, c)| c)
            .map(|(c, _)| c)
            .unwrap_or("")
    });
    livemap_proto::AlertLocation {
        city: String::new(),
        country: top_country.to_string(),
        lat: 0.0,
        lon: 0.0,
        radius_km: 0.0,
        ..Default::default()
    }
}

fn compute_alert_spike(total_count: usize, count_recent: i32) -> (i32, f32) {
    let count_old = total_count as i32 - count_recent;
    let avg_old = (count_old as f32 / 4.0).ceil() as i32;
    let delta = count_recent - avg_old;
    let percentage_increase = if avg_old > 0 {
        ((delta as f32 / avg_old as f32) * 100.0).min(999.0)
    } else if count_recent >= 2 {
        ((count_recent as f32) * 100.0).min(999.0)
    } else {
        0.0
    };
    (delta, percentage_increase)
}

fn aggregate_alert_ipv4(unique_prefixes: &HashSet<&str>) -> u64 {
    let mut nets: Vec<ipnet::Ipv4Net> = Vec::new();
    for &p in unique_prefixes {
        if let Ok(IpNet::V4(v4)) = IpNet::from_str(p)
            && v4.prefix_len() > 0
        {
            nets.push(v4);
        }
    }
    if nets.is_empty() {
        return 0;
    }
    ipnet::Ipv4Net::aggregate(&nets)
        .iter()
        .map(|n| 1u64 << (32 - n.prefix_len()))
        .sum()
}

fn meets_alert_volume_threshold(
    alert_type: AlertType,
    class: ClassificationType,
    ipv4_count: u64,
    ipv6_prefixes: u32,
) -> bool {
    match alert_type {
        AlertType::ByLocation | AlertType::ByAsn => {
            if class == ClassificationType::Hijack {
                ipv4_count >= 2_048 || ipv6_prefixes >= 16
            } else {
                ipv4_count >= 8_192 || ipv6_prefixes >= 64
            }
        }
        AlertType::ByOrganization => ipv4_count >= 16_384 || ipv6_prefixes >= 128,
        AlertType::ByCountry => ipv4_count >= 100_000 || ipv6_prefixes >= 250,
        AlertType::Unspecified => false,
    }
}

fn meets_country_alert_threshold(
    class: ClassificationType,
    ipv4_count: u64,
    ipv6_prefixes: u32,
    unique_prefixes: usize,
    country_total_prefixes: usize,
    unique_asns: usize,
    unique_orgs: usize,
) -> bool {
    // A single ISP or organization going down is an ASN/Org alert, not a national outage.
    if unique_asns < 2 || unique_orgs < 2 {
        return false;
    }
    if meets_alert_volume_threshold(AlertType::ByCountry, class, ipv4_count, ipv6_prefixes) {
        return true;
    }
    // Proportional gate for smaller countries: >= 1% of the country's routed prefixes
    // (at least 10 prefixes and a /20 of IPv4 or 32 IPv6 prefixes).
    country_total_prefixes > 0
        && unique_prefixes >= 10
        && (unique_prefixes as f64 / country_total_prefixes as f64) >= 0.01
        && (ipv4_count >= 4_096 || ipv6_prefixes >= 32)
}

struct AlertCandidate {
    alert_key: String,
    alert: Alert,
    prefixes: HashSet<String>,
    unique_asns: usize,
    unique_orgs: usize,
    unique_cities: usize,
}

fn count_scope_diversity(entries: &[Arc<rolling_windows::WindowEntry>]) -> (usize, usize, usize) {
    let mut asns: HashSet<u32> = HashSet::new();
    let mut orgs: HashSet<String> = HashSet::new();
    let mut cities: HashSet<String> = HashSet::new();

    for e in entries {
        if e.asn != 0 {
            asns.insert(e.asn);
        }
        if let Some(ref org) = e.org_name
            && !org.is_empty()
        {
            orgs.insert(org.as_str().to_string());
        } else if e.asn != 0 {
            orgs.insert(format!("asn:{}", e.asn));
        }
        if let Some(ref city) = e.city
            && !city.is_empty()
        {
            let country = e.country.as_deref().map_or("", |s| s.as_str());
            cities.insert(format!("{}:{}", country, city));
        } else if e.lat != 0.0 || e.lon != 0.0 {
            cities.insert(format!(
                "{}:{}",
                (e.lat * 2.0).round() as i32,
                (e.lon * 2.0).round() as i32
            ));
        }
    }

    (asns.len(), orgs.len(), cities.len())
}

fn alert_scope_tier(c: &AlertCandidate) -> u8 {
    match c.alert.alert_type.as_known() {
        // Multi-city, multi-organization national outage
        Some(AlertType::ByCountry)
            if c.unique_asns >= 2 && c.unique_orgs >= 2 && c.unique_cities >= 2 =>
        {
            6
        }
        // Multi-organization local/city incident
        Some(AlertType::ByLocation) if c.unique_asns >= 2 && c.unique_orgs >= 2 => 5,
        // Multi-ASN outage inside one organization
        Some(AlertType::ByOrganization) if c.unique_asns >= 2 => 4,
        // Single-ASN incident
        Some(AlertType::ByAsn) => 3,
        // Single-entity fallbacks (only emitted if no better-scoped alert covers those prefixes)
        Some(AlertType::ByOrganization) => 2,
        Some(AlertType::ByLocation) => 1,
        Some(AlertType::ByCountry) => 0,
        _ => 0,
    }
}

fn deduplicate_alerts_by_scope(
    mut candidates: Vec<AlertCandidate>,
    emitted_alerts: &mut HashMap<String, i64>,
    now_tick: i64,
) -> Vec<Alert> {
    candidates.sort_by(|a, b| {
        alert_scope_tier(b)
            .cmp(&alert_scope_tier(a))
            .then_with(|| {
                b.alert
                    .anomaly_score
                    .partial_cmp(&a.alert.anomaly_score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| b.alert.impacted_ipv4_ips.cmp(&a.alert.impacted_ipv4_ips))
            .then_with(|| {
                b.alert
                    .impacted_ipv6_prefixes
                    .cmp(&a.alert.impacted_ipv6_prefixes)
            })
    });

    let mut accepted: Vec<AlertCandidate> = Vec::new();
    for c in candidates {
        let overlaps_accepted = accepted.iter().any(|kept| {
            if kept.alert.classification != c.alert.classification {
                return false;
            }
            let min_len = kept.prefixes.len().min(c.prefixes.len());
            if min_len == 0 {
                return false;
            }
            let shared = kept.prefixes.intersection(&c.prefixes).count();
            shared * 2 >= min_len
        });

        // Mark cooldown for both the winning scope and suppressed duplicates so narrower/broader
        // scopes of the same incident do not stagger out on subsequent 60-second ticks.
        emitted_alerts.insert(c.alert_key.clone(), now_tick);
        if !overlaps_accepted {
            accepted.push(c);
        }
    }

    accepted.into_iter().map(|c| c.alert).collect()
}

fn build_rpc_app(
    service: Arc<LiveMapServiceImpl>,
    cors_origin: &str,
) -> Result<axum::Router, Box<dyn std::error::Error>> {
    let reflector =
        connectrpc_reflection::Reflector::from_descriptor_set_bytes(FILE_DESCRIPTOR_SET)?;
    let rpc_router = connectrpc_reflection::install(connectrpc::Router::new(), reflector);
    let city_ips_cache = service.state.city_ips.clone();
    let rpc_router = service.register(rpc_router);

    let allow_origin = if cors_origin == "*" {
        AllowOrigin::any()
    } else {
        AllowOrigin::exact(
            cors_origin
                .parse::<HeaderValue>()
                .expect("Failed to parse --cors-origin header value"),
        )
    };

    let cors = CorsLayer::new()
        .allow_origin(allow_origin)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            http::header::CONTENT_TYPE,
            http::header::ACCEPT,
            HeaderName::from_static("connect-protocol-version"),
            HeaderName::from_static("connect-timeout-ms"),
            HeaderName::from_static("connect-content-encoding"),
            HeaderName::from_static("connect-accept-encoding"),
            HeaderName::from_static("x-grpc-web"),
            HeaderName::from_static("x-user-agent"),
            HeaderName::from_static("grpc-timeout"),
            HeaderName::from_static("grpc-encoding"),
            HeaderName::from_static("grpc-accept-encoding"),
        ])
        .expose_headers([
            HeaderName::from_static("connect-protocol-version"),
            HeaderName::from_static("connect-content-encoding"),
            HeaderName::from_static("grpc-status"),
            HeaderName::from_static("grpc-message"),
            HeaderName::from_static("grpc-status-details-bin"),
            HeaderName::from_static("grpc-encoding"),
            HeaderName::from_static("x-grpc-web"),
        ]);

    let peering_cities_cache = city_ips_cache.clone();
    Ok(axum::Router::new()
        .route(
            "/assets/city-ips.png",
            axum::routing::get(move || {
                let cache = city_ips_cache.clone();
                async move {
                    if let Some(png) = cache.get_png() {
                        (
                            http::StatusCode::OK,
                            [
                                (http::header::CONTENT_TYPE, "image/png"),
                                (http::header::CACHE_CONTROL, "public, max-age=3600"),
                            ],
                            png,
                        )
                    } else {
                        (
                            http::StatusCode::NOT_FOUND,
                            [
                                (http::header::CONTENT_TYPE, "text/plain"),
                                (http::header::CACHE_CONTROL, "no-store"),
                            ],
                            Bytes::from_static(b"city-ips texture warming up"),
                        )
                    }
                }
            }),
        )
        .route(
            "/assets/peering-cities.png",
            axum::routing::get(move || {
                let cache = peering_cities_cache.clone();
                async move {
                    if let Some(png) = cache.get_peering_png() {
                        (
                            http::StatusCode::OK,
                            [
                                (http::header::CONTENT_TYPE, "image/png"),
                                (http::header::CACHE_CONTROL, "public, max-age=3600"),
                            ],
                            png,
                        )
                    } else {
                        (
                            http::StatusCode::NOT_FOUND,
                            [
                                (http::header::CONTENT_TYPE, "text/plain"),
                                (http::header::CACHE_CONTROL, "no-store"),
                            ],
                            Bytes::from_static(b"peering-cities texture warming up"),
                        )
                    }
                }
            }),
        )
        .fallback_service(rpc_router.into_axum_service())
        .layer(cors))
}

#[tokio::main(worker_threads = 4)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();
    let start_instant = Instant::now();
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .format_timestamp_millis()
        .init();
    info!("Starting server (v{})...", env!("CARGO_PKG_VERSION"));
    std::fs::create_dir_all(&args.db_dir).expect("Failed to create db directory");
    let sled_path = format!("{}/sled", args.db_dir);
    let state_db_path = format!("{}/state.db", args.db_dir);
    info!("Opening sled database at {}...", sled_path);
    let sled_db = sled::Config::new()
        .path(&sled_path)
        .flush_every_ms(Some(5000))
        .cache_capacity(64 * 1024 * 1024)
        .open()
        .expect("Failed to open sled database");
    info!("Opening sled trees...");
    let seen_tree = sled_db.open_tree("seen").expect("Failed to open seen tree");
    let seen_trie = DiskTrie::new(seen_tree.clone());
    let purged_seen = seen_trie.purge_short_prefixes();
    if purged_seen > 0 {
        info!(
            "Purged {} poisoned ultra-short prefix(es) (< /8 v4 or < /16 v6) from seen DB.",
            purged_seen
        );
    }
    let checkpoint_db = sled_db
        .open_tree("checkpoints")
        .expect("Failed to open checkpoints tree");
    info!("Opening SQLite state DB at {}...", state_db_path);
    let db = Arc::new(Db::new(&state_db_path, Some(seen_trie.clone())));
    let db_for_classifier = db.clone();
    // Expire any stale prefix classifications from previous runs in the background
    let db_startup_expire = db.clone();
    tokio::spawn(async move {
        let now = Utc::now().timestamp();
        let _ = tokio::task::spawn_blocking(move || {
            let expired = db_startup_expire.expire_stale_classifications(now);
            if expired > 0 {
                info!(
                    "[DB] Startup cleanup expired {} stale prefix classifications.",
                    expired
                );
                db_startup_expire.checkpoint_truncate();
            }
        })
        .await;
    });
    info!("Initializing classifier...");
    let classifier = Arc::new(Classifier::new(
        50000,
        Some(DiskTrie::new(seen_tree)),
        Some(db_for_classifier),
    ));
    info!("Loading BGPKIT AS data in background (initially)...");
    let db_fg = db.clone();
    let classifier_fg = classifier.clone();
    tokio::spawn(async move {
        let bgpkit = tokio::task::spawn_blocking(move || {
            let mut bgpkit = bgpkit_commons::BgpkitCommons::new();
            let start_asinfo = Instant::now();

            info!("Loading BGPKIT AS info using new_from_cached...");
            if let Err(e) = bgpkit.load_asinfo_cached() {
                warn!(
                    "Failed to load BGPKIT AS info from cache: {}. Falling back to live download.",
                    e
                );
                if let Err(live_e) = bgpkit.load_asinfo(true, true, true, true) {
                    warn!("Failed to load fresh BGPKIT AS info: {}", live_e);
                } else {
                    info!(
                        "Fresh BGPKIT AS info loaded (took {}s).",
                        start_asinfo.elapsed().as_secs()
                    );
                    db_fg.set_refresh_timestamp("as_info", "success", Utc::now().timestamp());
                }
            } else {
                info!(
                    "BGPKIT AS info loaded from cache (took {}s).",
                    start_asinfo.elapsed().as_secs()
                );
            }

            if let Err(e) = bgpkit.load_bogons() {
                warn!("Failed to load bogons: {}", e);
            } else {
                db_fg.set_refresh_timestamp("bogons", "success", Utc::now().timestamp());
            }

            bgpkit
        })
        .await;

        if let Ok(bgpkit) = bgpkit {
            // Assign to classifier
            let mut guard = classifier_fg.bgpkit.write();
            // Don't overwrite if the RPKI background task already finished (unlikely but possible)
            if guard.is_none() {
                *guard = Some(Arc::new(bgpkit));
                classifier_fg.clear_cache();
            }
        }
    });

    let classifier_bg = classifier.clone();
    let db_bg = db.clone();
    tokio::task::spawn_blocking(move || {
        info!("Loading BGPKIT RPKI data in background...");
        let start = Instant::now();

        let mut bgpkit = bgpkit_commons::BgpkitCommons::new();
        if let Err(e) = bgpkit.load_asinfo_cached() {
            warn!(
                "Failed to load BGPKIT AS info from cache in background: {}",
                e
            );
            let _ = bgpkit.load_asinfo(true, true, true, true);
        }
        let _ = bgpkit.load_bogons();

        info!(
            "Downloading and parsing RPKI data from Cloudflare... (This may take several minutes in debug mode without --release)"
        );
        if let Err(e) = bgpkit.load_rpki(None) {
            warn!("Failed to load BGPKIT RPKI data: {}", e);
        } else {
            info!("BGPKIT RPKI data loaded successfully.");
            db_bg.set_refresh_timestamp("rpki", "success", Utc::now().timestamp());
        }
        {
            *classifier_bg.bgpkit.write() = Some(Arc::new(bgpkit));
            classifier_bg.clear_cache();
        }
        info!(
            "BGPKIT RPKI data loading complete (took {}s).",
            start.elapsed().as_secs()
        );

        // Background worker to keep metadata fresh
        let db_refresh = db_bg.clone();
        tokio::spawn(async move {
            // Wait for 10 minutes on startup to prioritize ingestion and stabilization
            info!("Background refresh manager will start in 10 minutes.");
            tokio::time::sleep(Duration::from_secs(600)).await;

            #[derive(Debug)]
            struct DatasetConfig {
                name: &'static str,
                refresh_interval: i64,
                retry_interval: i64,
            }

            let configs = vec![
                DatasetConfig {
                    name: "as_info",
                    refresh_interval: 7 * 86400,
                    retry_interval: 86400,
                }, // 7 days / 1 day retry
                DatasetConfig {
                    name: "rpki",
                    refresh_interval: 86400,
                    retry_interval: 3600,
                }, // 1 day / 1 hour retry
                DatasetConfig {
                    name: "bogons",
                    refresh_interval: 7 * 86400,
                    retry_interval: 86400,
                },
            ];

            loop {
                let now_ts = Utc::now().timestamp();
                let mut anything_changed = false;

                // Load current global state for incremental updates
                // We maintain our own master copy in this thread to accumulate updates.
                static MASTER_BGPKIT: parking_lot::Mutex<Option<bgpkit_commons::BgpkitCommons>> =
                    parking_lot::Mutex::new(None);

                {
                    let mut master = MASTER_BGPKIT.lock();
                    if master.is_none() {
                        *master = Some(bgpkit_commons::BgpkitCommons::new());
                    }
                }

                for config in &configs {
                    let last_success = db_refresh.get_refresh_timestamp(config.name, "success");
                    let last_attempt = db_refresh.get_refresh_timestamp(config.name, "attempt");

                    let due_for_refresh = now_ts >= (last_success + config.refresh_interval);
                    let due_for_retry = (last_attempt > last_success)
                        && (now_ts >= (last_attempt + config.retry_interval));

                    // Only attempt if due for refresh AND not recently failed, OR if specifically due for retry
                    let should_attempt = if due_for_retry {
                        true
                    } else if due_for_refresh {
                        // If overdue for refresh, still respect the retry interval if the last attempt failed
                        now_ts >= (last_attempt + config.retry_interval)
                    } else {
                        false
                    };

                    if should_attempt {
                        info!(
                            "[REFRESH] Dataset '{}' is due. Refresh={}, Retry={}, Overdue={}",
                            config.name,
                            due_for_refresh,
                            due_for_retry,
                            (now_ts >= (last_success + config.refresh_interval))
                        );
                        db_refresh.set_refresh_timestamp(config.name, "attempt", now_ts);

                        let name = config.name;
                        // Move the master instance into the blocking task to update it
                        let mut bgpkit_to_update = MASTER_BGPKIT.lock().take().unwrap();

                        let refresh_op = tokio::task::spawn_blocking(
                            move || -> (bgpkit_commons::BgpkitCommons, Option<anyhow::Error>) {
                                let res = match name {
                                    "as_info" => bgpkit_to_update
                                        .load_asinfo(true, true, true, true)
                                        .map_err(|e| anyhow::anyhow!("{}", e)),
                                    "rpki" => bgpkit_to_update
                                        .load_rpki(None)
                                        .map_err(|e| anyhow::anyhow!("{}", e)),
                                    "bogons" => bgpkit_to_update
                                        .load_bogons()
                                        .map_err(|e| anyhow::anyhow!("{}", e)),
                                    _ => Err(anyhow::anyhow!("Unknown dataset")),
                                };
                                match res {
                                    Ok(_) => (bgpkit_to_update, None),
                                    Err(e) => (bgpkit_to_update, Some(e)),
                                }
                            },
                        )
                        .await;

                        match refresh_op {
                            Ok((updated_bgpkit, None)) => {
                                info!("[REFRESH] Successfully updated dataset: {}", config.name);
                                db_refresh.set_refresh_timestamp(config.name, "success", now_ts);
                                *MASTER_BGPKIT.lock() = Some(updated_bgpkit);
                                anything_changed = true;
                            }
                            Ok((recovered_bgpkit, Some(e))) => {
                                warn!(
                                    "[REFRESH] Failed to update dataset '{}': {}. Will retry in {} seconds.",
                                    config.name, e, config.retry_interval
                                );
                                *MASTER_BGPKIT.lock() = Some(recovered_bgpkit);
                            }
                            Err(e) => {
                                warn!(
                                    "[REFRESH] Background task panicked for dataset '{}': {}",
                                    config.name, e
                                );
                                *MASTER_BGPKIT.lock() = Some(bgpkit_commons::BgpkitCommons::new());
                            }
                        }
                    }
                }

                if anything_changed {
                    // Ensure all 3 datasets (as_info, bogons, rpki) are present before swapping
                    // so refreshing one dataset never wipes out the other two.
                    let mut current_master = MASTER_BGPKIT.lock().take().unwrap();
                    let completed_master = tokio::task::spawn_blocking(move || {
                        if current_master.asinfo_get(13335).ok().flatten().is_none() {
                            let _ = current_master.load_asinfo_cached();
                        }
                        if current_master.bogons_match("10.0.0.0/8").is_err() {
                            let _ = current_master.load_bogons();
                        }
                        if current_master.rpki_validate(0, "0.0.0.0/0").is_err() {
                            let _ = current_master.load_rpki(None);
                        }
                        current_master
                    })
                    .await;

                    if let Ok(ready_master) = completed_master {
                        if let Some(mut c_bg) = classifier_bg.bgpkit.try_write() {
                            info!("Applying granular BGPKIT updates and clearing caches.");
                            *c_bg = Some(Arc::new(ready_master));
                            classifier_bg.clear_cache();
                            *MASTER_BGPKIT.lock() = Some(bgpkit_commons::BgpkitCommons::new());
                        } else {
                            *MASTER_BGPKIT.lock() = Some(ready_master);
                        }
                    } else {
                        *MASTER_BGPKIT.lock() = Some(bgpkit_commons::BgpkitCommons::new());
                    }
                }

                // Check again in 5 minutes
                tokio::time::sleep(Duration::from_secs(300)).await;
            }
        });
    });
    let (tx, mut rx) = mpsc::channel::<(PendingEvent, bool)>(200000);
    let geo = Arc::new(Geolocation::new(args.mmdb));
    let mut class_stats = HashMap::new();
    for i in [1, 2, 3, 4, 5, 6, 8, 9, 10] {
        class_stats.insert(ClassificationType::from_i32(i), CumulativeStats::default());
    }
    let mut global_stats = CumulativeStats::default();
    if let Ok(Some(data)) = checkpoint_db.get("latest")
        && let Ok(cp) = serde_json::from_slice::<Checkpoint>(&data)
    {
        info!("Loaded checkpoint from DB (timestamp: {}).", cp.timestamp);
        global_stats = CumulativeStats::from_snapshot(cp.global_stats);
        for (k, v) in cp.class_stats {
            if let Some(s) = class_stats.get_mut(&ClassificationType::from_i32(k)) {
                *s = CumulativeStats::from_snapshot(v);
            }
        }
    }
    let (iv4v, iv4i, iv4n, iv6v, iv6i, iv6n) =
        db.get_cached_rpki_stats().unwrap_or((0, 0, 0, 0, 0, 0));
    let initial_country_net_stats: Vec<livemap_proto::CountryNetworkStats> = db
        .get_metadata("country_network_stats_v1")
        .and_then(|raw| serde_json::from_str::<Vec<CachedCountryNetStat>>(&raw).ok())
        .map(|items| {
            items
                .into_iter()
                .map(|it| livemap_proto::CountryNetworkStats {
                    country_code: it.c,
                    rpki_valid: it.rv,
                    rpki_invalid: it.ri,
                    rpki_not_found: it.rn,
                    ipv4_prefixes: it.v4,
                    ipv6_prefixes: it.v6,
                    ..Default::default()
                })
                .collect()
        })
        .unwrap_or_default();

    let app_state = Arc::new(AppState {
        subscribers: RwLock::new(Vec::new()),
        alert_subscribers: RwLock::new(Vec::new()),
        transition_subscribers: RwLock::new(Vec::new()),
        global_stats,
        ris_live_stats: CumulativeStats::default(),
        routeviews_stats: CumulativeStats::default(),
        beacon_stats: CumulativeStats::default(),
        research_stats: CumulativeStats::default(),
        class_stats,
        input_tx: tx.clone(),
        max_lag: AtomicU64::new(0),
        ingestion_start_ts: Utc::now().timestamp(),
        cached_global_asn_count: AtomicU64::new(0),
        cached_global_prefix_count: AtomicU64::new(0),
        cached_global_ipv4_prefix_count: AtomicU64::new(0),
        cached_global_ipv6_prefix_count: AtomicU64::new(0),
        cached_global_ipv4_count: AtomicU64::new(0),
        cached_class_db_stats: RwLock::new(HashMap::new()),
        cached_class_ipv4_counts: RwLock::new(HashMap::new()),
        loading_historical: AtomicBool::new(true),

        top_flappiest_networks: RwLock::new(Vec::new()),
        top_largest_org_name: RwLock::new(String::new()),
        top_largest_org_ipv4_count: AtomicU64::new(0),
        top_rpki_valid_ipv4: AtomicU64::new(iv4v),
        top_rpki_invalid_ipv4: AtomicU64::new(iv4i),
        top_rpki_not_found_ipv4: AtomicU64::new(iv4n),
        top_rpki_valid_ipv6: AtomicU64::new(iv6v),
        top_rpki_invalid_ipv6: AtomicU64::new(iv6i),
        top_rpki_not_found_ipv6: AtomicU64::new(iv6n),
        top_volatile_countries: RwLock::new(Vec::new()),
        top_upstream_transits: RwLock::new(Vec::new()),
        country_network_stats: RwLock::new(initial_country_net_stats),
        cloudflare_cache: Arc::new(RwLock::new(cloudflare::CloudflareCache::default())),
        city_ips: city_ips::CityIpsCache::new(),
        activity_ring: RwLock::new(RollingActivityRing::new()),
    });

    let cf_token = args
        .cloudflare_api_token
        .clone()
        .or_else(|| std::env::var("CLOUDFLARE_API_TOKEN").ok());
    cloudflare::spawn_cloudflare_poller(
        cf_token,
        app_state.cloudflare_cache.clone(),
        classifier.clone(),
    );
    city_ips::spawn_city_ips_refresh_task(app_state.city_ips.clone(), args.db_dir.clone());

    // Record compact 1-minute spatial activity + alert snapshots into SQLite for timelapse replay
    {
        let hist_state = app_state.clone();
        let hist_db = db.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(60));
            // Skip immediate t=0 tick so we record after the first full minute of live data
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let now = Utc::now().timestamp();
                let (_, entries) = hist_state.activity_ring.read().snapshot(now, 60);
                let events = bin_activity_events(&entries);
                if events.is_empty() {
                    continue;
                }
                let ongoing_cf: Vec<_> = hist_state
                    .cloudflare_cache
                    .read()
                    .outages
                    .iter()
                    .filter(|o| o.ongoing)
                    .cloned()
                    .collect();
                let db_for_io = hist_db.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let recent_alerts: Vec<_> = db_for_io
                        .get_recent_alerts()
                        .into_iter()
                        .filter(|a| now - a.timestamp <= 600)
                        .collect();
                    let frame = ActivityFrame {
                        timestamp: now,
                        window_seconds: 60,
                        events,
                        alerts: recent_alerts,
                        cloudflare_outages: ongoing_cf,
                        ..Default::default()
                    };
                    db_for_io.record_activity_frame(&frame);
                })
                .await;
            }
        });
    }
    let workers = BgpWorkerPool::new(
        2,
        classifier.clone(),
        geo.clone(),
        tx.clone(),
        tokio::runtime::Handle::current(),
    );
    let w1 = workers.clone();
    tokio::spawn(async move {
        consume_ris_live(
            w1,
            json!({"type": "ris_subscribe", "data": {"prefix": "0.0.0.0/0", "moreSpecific": true, "lessSpecific": true}})
                .to_string(),
        )
        .await;
    });
    let w1b = workers.clone();
    tokio::spawn(async move {
        consume_ris_live(
            w1b,
            json!({"type": "ris_subscribe", "data": {"prefix": "::/0", "moreSpecific": true, "lessSpecific": true}})
                .to_string(),
        )
        .await;
    });
    let w2 = workers.clone();
    tokio::spawn(async move {
        consume_routeviews(w2).await;
    });
    let s_log = app_state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(10));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let now = Utc::now().timestamp();
            info!(
                "[INGEST] Total: {:.1} msg/s (RIS: {:.1}, RV: {:.1}) | Total: {} | Lag: {}s",
                s_log.global_stats.get_rate_for_window(now, 10),
                s_log.ris_live_stats.get_rate_for_window(now, 10),
                s_log.routeviews_stats.get_rate_for_window(now, 10),
                s_log.global_stats.msg_count.load(Ordering::Relaxed),
                s_log.max_lag.load(Ordering::Relaxed)
            );
        }
    });
    let s_stats = app_state.clone();
    let db_stats = db.clone();
    let c_stats = classifier.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let db_c = db_stats.clone();
            if let Ok((g, c, ts)) = tokio::task::spawn_blocking(move || {
                let (g, c) = db_c.get_summary_db_stats();
                (g, c, db_c.get_top_stats())
            })
            .await
            {
                s_stats
                    .cached_global_asn_count
                    .store(g.asn_count as u64, Ordering::Relaxed);
                s_stats
                    .cached_global_prefix_count
                    .store(g.prefix_count as u64, Ordering::Relaxed);
                s_stats
                    .cached_global_ipv4_prefix_count
                    .store(g.ipv4_prefix_count as u64, Ordering::Relaxed);
                s_stats
                    .cached_global_ipv6_prefix_count
                    .store(g.ipv6_prefix_count as u64, Ordering::Relaxed);
                *s_stats.cached_class_db_stats.write() = c;

                let mut new_flappiest = Vec::new();
                for f in ts.flappiest_networks {
                    if f.flap_count < 5 {
                        continue;
                    }
                    let network_name = c_stats
                        .get_as_name(f.asn)
                        .unwrap_or_else(|| format!("AS{}", f.asn));
                    new_flappiest.push(livemap_proto::FlappiestNetworkStats {
                        asn: f.asn,
                        network_name,
                        event_rate: f.event_rate,
                        flap_count: f.flap_count,
                        prefix: f.prefix,
                        flapping_since: f.flapping_since,
                        leader_since: f.leader_since,
                        ..Default::default()
                    });
                }
                *s_stats.top_flappiest_networks.write() = new_flappiest;
            }
        }
    });

    // Lightweight 15-second aggregator for in-memory upstream transits and regional volatility
    let s_mem_stats = app_state.clone();
    let c_mem_stats = classifier.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut tick_count: u64 = 0;
        loop {
            interval.tick().await;
            tick_count = tick_count.wrapping_add(1);
            let now = Utc::now().timestamp();
            let anom_cutoff = now - 600;
            let total_cutoff = now - 86400;

            // 1. Top upstream transit providers (decay every 10m so shares stay current)
            c_mem_stats.expire_prepended_path(now);
            if tick_count.is_multiple_of(40) {
                let mut to_remove: Vec<u32> = Vec::new();
                for entry in c_mem_stats.upstream_transits.iter() {
                    let prev = entry.value().load(Ordering::Relaxed);
                    let decayed = prev >> 1;
                    entry.value().store(decayed, Ordering::Relaxed);
                    if decayed == 0 {
                        to_remove.push(*entry.key());
                    }
                }
                for asn in to_remove {
                    c_mem_stats
                        .upstream_transits
                        .remove_if(&asn, |_, v| v.load(Ordering::Relaxed) == 0);
                }
            }
            let mut transits: Vec<(u32, u64)> = Vec::new();
            let mut total_transit_routes: u64 = 0;
            for entry in c_mem_stats.upstream_transits.iter() {
                let count = entry.value().load(Ordering::Relaxed);
                if count > 0 {
                    total_transit_routes += count;
                    transits.push((*entry.key(), count));
                }
            }
            if total_transit_routes > 0 {
                transits.sort_unstable_by_key(|a| std::cmp::Reverse(a.1));
                transits.truncate(8);
                let top_transits: Vec<livemap_proto::UpstreamTransitStats> = transits
                    .into_iter()
                    .map(|(asn, count)| {
                        let as_name = c_mem_stats
                            .get_as_name(asn)
                            .unwrap_or_else(|| format!("AS{}", asn));
                        livemap_proto::UpstreamTransitStats {
                            asn,
                            as_name,
                            route_count: count.min(u32::MAX as u64) as u32,
                            percentage: (count as f32 / total_transit_routes as f32) * 100.0,
                            ..Default::default()
                        }
                    })
                    .collect();
                *s_mem_stats.top_upstream_transits.write() = top_transits;
            }

            // 2. Top volatile countries (10m incident window against 24h active prefix baseline)
            if tick_count.is_multiple_of(20) {
                let c_prune = c_mem_stats.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    for entry in c_prune.country_total_prefixes.iter() {
                        entry.value().write().retain(|_, ts| *ts >= total_cutoff);
                    }
                })
                .await;
            }
            let mut volatile: Vec<livemap_proto::CountryInstabilityStats> = Vec::new();
            for entry in c_mem_stats.country_anomalous_prefixes.iter() {
                let country_code = entry.key().clone();
                let anom_count = {
                    let mut w = entry.value().write();
                    w.retain(|_, ts| *ts >= anom_cutoff);
                    w.len() as u32
                };
                if anom_count < 5 {
                    continue;
                }
                let total_count =
                    if let Some(tmap) = c_mem_stats.country_total_prefixes.get(&country_code) {
                        tmap.read().len() as u32
                    } else {
                        0
                    };
                if total_count >= 50 {
                    let pct = ((anom_count as f32 / total_count as f32) * 100.0).min(100.0);
                    volatile.push(livemap_proto::CountryInstabilityStats {
                        country_code,
                        event_count: anom_count,
                        percentage: pct,
                        total_count,
                        ..Default::default()
                    });
                }
            }
            volatile.sort_by(|a, b| {
                b.percentage
                    .partial_cmp(&a.percentage)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.event_count.cmp(&a.event_count))
            });
            volatile.truncate(40);
            *s_mem_stats.top_volatile_countries.write() = volatile;
        }
    });

    let s_heavy = app_state.clone();
    let db_heavy = db.clone();
    let heavy_classifier = classifier.clone();
    let heavy_geo = geo.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(600));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        // Initial delay to let RPKI data finish loading in the background
        tokio::time::sleep(Duration::from_secs(60)).await;

        loop {
            let pool = db_heavy.get_pool();
            info!("[STATS] Starting heavy IP aggregation...");

            let hc = heavy_classifier.clone();
            let hg = heavy_geo.clone();
            if let Ok(summary) = tokio::task::spawn_blocking(move || {
                let mut rpki_v6_valid = 0u64;
                let mut rpki_v6_invalid = 0u64;
                let mut rpki_v6_missing = 0u64;

                let bgpkit_arc = hc.bgpkit.read().clone();
                let bgpkit_opt = bgpkit_arc.as_deref();
                let rpki_loaded = bgpkit_opt.is_some_and(|b| b.rpki_validate(0, "0.0.0.0/0").is_ok());

                if !rpki_loaded {
                    info!("[STATS] RPKI data is still loading... skipping RPKI aggregation for this cycle.");
                }

                let mut nets_by_class: HashMap<ClassificationType, Vec<ipnet::Ipv4Net>> = HashMap::new();
                let mut nets_all: Vec<ipnet::Ipv4Net> = Vec::new();
                let mut rpki_v4_counts: [u64; 4] = [0; 4];
                let mut org_nets: HashMap<Arc<String>, Vec<ipnet::Ipv4Net>> = HashMap::new();
                // country_code -> (rpki_valid, rpki_invalid, rpki_not_found, ipv4_prefixes, ipv6_prefixes)
                let mut country_agg: HashMap<String, (u32, u32, u32, u32, u32)> = HashMap::new();

                // Read prefix rows quickly and release the SQLite connection immediately so
                // long RPKI validation does not pin a WAL read snapshot open for minutes.
                let snapshot_rows: Vec<(String, i32, u32)> = {
                    let mut out = Vec::new();
                    if let Ok(conn) = pool.get()
                        && let Ok(mut stmt) = conn.prepare(
                            "SELECT prefix, classified_type, origin_asn FROM prefix_state",
                        )
                        && let Ok(mut rows) = stmt.query([])
                    {
                        while let Ok(Some(row)) = rows.next() {
                            let p_str: String = row.get(0).unwrap_or_default();
                            let c_i32: i32 = row.get(1).unwrap_or(0);
                            let o_asn: u32 = row.get(2).unwrap_or(0);
                            out.push((p_str, c_i32, o_asn));
                        }
                    }
                    out
                };

                // Cache per-ASN (org_name, country_code) and per-/16 IPv4 / per-/32 IPv6 MaxMind country
                let mut local_asinfo: HashMap<u32, (Option<Arc<String>>, Option<String>)> =
                    HashMap::new();
                let mut v4_geo_cache: HashMap<u32, Option<String>> = HashMap::with_capacity(65_536);
                let mut v6_geo_cache: HashMap<u32, Option<String>> = HashMap::with_capacity(32_768);
                for (row_idx, (p_str, c_i32, o_asn)) in snapshot_rows.into_iter().enumerate() {
                    if row_idx & 0x3fff == 0x3fff {
                        std::thread::yield_now();
                    }
                    let raw_ct = ClassificationType::from_i32(c_i32);
                    let normalized_ct = match raw_ct {
                        ClassificationType::Bogon | ClassificationType::Discovery => {
                            ClassificationType::None
                        }
                        ClassificationType::MinorRouteLeak => ClassificationType::RouteLeak,
                        other => other,
                    };
                    let exclude_from_baseline = matches!(
                        raw_ct,
                        ClassificationType::Bogon
                            | ClassificationType::Hijack
                            | ClassificationType::Outage
                    );

                    let (org_opt, asn_country_opt) = if !exclude_from_baseline && o_asn > 0 {
                        local_asinfo
                            .entry(o_asn)
                            .or_insert_with(|| {
                                if let Some(bgpkit) = bgpkit_opt
                                    && let Ok(Some(info)) = bgpkit.asinfo_get(o_asn)
                                {
                                    let cc = if info.country.len() == 2 {
                                        Some(info.country.to_uppercase())
                                    } else {
                                        None
                                    };
                                    let org = if let Some(o) = info.as2org {
                                        Some(Arc::new(o.org_name))
                                    } else if !info.name.is_empty() {
                                        Some(Arc::new(info.name))
                                    } else {
                                        None
                                    };
                                    return (org, cc);
                                }
                                (None, None)
                            })
                            .clone()
                    } else {
                        (None, None)
                    };

                    let net_parsed = IpNet::from_str(&p_str).ok();
                    match net_parsed {
                        Some(IpNet::V4(v4)) => {
                            if v4.prefix_len() > 0 {
                                nets_by_class.entry(normalized_ct).or_default().push(v4);
                                nets_all.push(v4);

                                if let Some(org_name) = org_opt {
                                    org_nets.entry(org_name).or_default().push(v4);
                                }
                            }

                            let rpki = if !exclude_from_baseline
                                && rpki_loaded
                                && let Some(bgpkit) = bgpkit_opt
                            {
                                if o_asn > 0 {
                                    match bgpkit.rpki_validate(o_asn, &p_str) {
                                        Ok(bgpkit_commons::rpki::RpkiValidation::Valid) => 1,
                                        Ok(bgpkit_commons::rpki::RpkiValidation::Invalid) => 2,
                                        _ => 3,
                                    }
                                } else {
                                    3
                                }
                            } else {
                                0
                            };
                            if rpki > 0 {
                                rpki_v4_counts[rpki as usize] += 1;
                            }

                            if !exclude_from_baseline {
                                let block16 = u32::from(v4.addr()) >> 16;
                                let geo_cc = v4_geo_cache
                                    .entry(block16)
                                    .or_insert_with(|| {
                                        hg.lookup_country_uncached(std::net::IpAddr::V4(v4.addr()))
                                    })
                                    .clone();
                                if let Some(cc) = geo_cc.or(asn_country_opt) {
                                    let entry = country_agg.entry(cc).or_insert((0, 0, 0, 0, 0));
                                    entry.3 = entry.3.saturating_add(1);
                                    match rpki {
                                        1 => entry.0 = entry.0.saturating_add(1),
                                        2 => entry.1 = entry.1.saturating_add(1),
                                        3 => entry.2 = entry.2.saturating_add(1),
                                        _ => {}
                                    }
                                }
                            }
                        }
                        Some(IpNet::V6(v6)) => {
                            let status = if !exclude_from_baseline
                                && rpki_loaded
                                && let Some(bgpkit) = bgpkit_opt
                            {
                                if o_asn > 0 {
                                    match bgpkit.rpki_validate(o_asn, &p_str) {
                                        Ok(bgpkit_commons::rpki::RpkiValidation::Valid) => 1,
                                        Ok(bgpkit_commons::rpki::RpkiValidation::Invalid) => 2,
                                        _ => 3,
                                    }
                                } else {
                                    3
                                }
                            } else {
                                0
                            };

                            match status {
                                1 => rpki_v6_valid += 1,
                                2 => rpki_v6_invalid += 1,
                                3 => rpki_v6_missing += 1,
                                _ => {}
                            }

                            if !exclude_from_baseline {
                                let block32 = (u128::from(v6.addr()) >> 96) as u32;
                                let geo_cc = v6_geo_cache
                                    .entry(block32)
                                    .or_insert_with(|| {
                                        hg.lookup_country_uncached(std::net::IpAddr::V6(v6.addr()))
                                    })
                                    .clone();
                                if let Some(cc) = geo_cc.or(asn_country_opt) {
                                    let entry = country_agg.entry(cc).or_insert((0, 0, 0, 0, 0));
                                    entry.4 = entry.4.saturating_add(1);
                                    match status {
                                        1 => entry.0 = entry.0.saturating_add(1),
                                        2 => entry.1 = entry.1.saturating_add(1),
                                        3 => entry.2 = entry.2.saturating_add(1),
                                        _ => {}
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }

                info!("[STATS] Aggregating IPv4 prefixes.");

                let count_ips_ref = |nets: &Vec<ipnet::Ipv4Net>| -> u64 {
                    if nets.is_empty() {
                        return 0;
                    }
                    ipnet::Ipv4Net::aggregate(nets)
                        .iter()
                        .map(|n| 1u64 << (32 - n.prefix_len()))
                        .sum::<u64>()
                };

                let g_ipv4 = count_ips_ref(&nets_all);

                let mut c_ipv4 = HashMap::new();
                for (ct, nets) in nets_by_class {
                    c_ipv4.insert(ct, count_ips_ref(&nets));
                }

                let (largest_org_name, largest_org_ips) = org_nets
                    .into_iter()
                    .map(|(name, nets)| (name, count_ips_ref(&nets)))
                    .max_by_key(|(_, ips)| *ips)
                    .map(|(name, ips)| (name.to_string(), ips))
                    .unwrap_or_default();

                let (rv4, ri4, rm4) = if rpki_loaded {
                    (rpki_v4_counts[1], rpki_v4_counts[2], rpki_v4_counts[3])
                } else {
                    (0, 0, 0)
                };

                let mut country_stats: Vec<livemap_proto::CountryNetworkStats> = country_agg
                    .into_iter()
                    .filter(|(_, (_, _, _, v4, v6))| v4 + v6 >= 5)
                    .map(|(country_code, (rv, ri, rn, v4, v6))| {
                        livemap_proto::CountryNetworkStats {
                            country_code,
                            rpki_valid: rv,
                            rpki_invalid: ri,
                            rpki_not_found: rn,
                            ipv4_prefixes: v4,
                            ipv6_prefixes: v6,
                            ..Default::default()
                        }
                    })
                    .collect();
                country_stats.sort_by(|a, b| a.country_code.cmp(&b.country_code));

                (
                    g_ipv4,
                    c_ipv4,
                    largest_org_name,
                    largest_org_ips,
                    rv4,
                    ri4,
                    rm4,
                    rpki_v6_valid,
                    rpki_v6_invalid,
                    rpki_v6_missing,
                    rpki_loaded,
                    country_stats,
                )
            })
            .await
            {
                s_heavy
                    .cached_global_ipv4_count
                    .store(summary.0, Ordering::Relaxed);
                *s_heavy.cached_class_ipv4_counts.write() = summary.1;
                s_heavy.loading_historical.store(false, Ordering::Relaxed);

                *s_heavy.top_largest_org_name.write() = summary.2;
                s_heavy
                    .top_largest_org_ipv4_count
                    .store(summary.3, Ordering::Relaxed);

                let rpki_loaded = summary.10;
                if rpki_loaded {
                    s_heavy
                        .top_rpki_valid_ipv4
                        .store(summary.4, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_invalid_ipv4
                        .store(summary.5, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_not_found_ipv4
                        .store(summary.6, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_valid_ipv6
                        .store(summary.7, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_invalid_ipv6
                        .store(summary.8, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_not_found_ipv6
                        .store(summary.9, Ordering::Relaxed);

                    db_heavy.set_cached_rpki_stats(
                        summary.4, summary.5, summary.6, summary.7, summary.8, summary.9,
                    );
                } else if let Some((cv4v, cv4i, cv4n, cv6v, cv6i, cv6n)) =
                    db_heavy.get_cached_rpki_stats()
                {
                    // RPKI data is still loading; use cached values so the UI shows
                    // previously computed stats instead of zeros.
                    s_heavy
                        .top_rpki_valid_ipv4
                        .store(cv4v, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_invalid_ipv4
                        .store(cv4i, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_not_found_ipv4
                        .store(cv4n, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_valid_ipv6
                        .store(cv6v, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_invalid_ipv6
                        .store(cv6i, Ordering::Relaxed);
                    s_heavy
                        .top_rpki_not_found_ipv6
                        .store(cv6n, Ordering::Relaxed);
                }

                let country_stats = summary.11;
                if !country_stats.is_empty() {
                    let merged_stats: Vec<livemap_proto::CountryNetworkStats> = if rpki_loaded {
                        country_stats
                    } else {
                        let prev = s_heavy.country_network_stats.read();
                        let prev_map: HashMap<&str, (u32, u32, u32)> = prev
                            .iter()
                            .map(|c| {
                                (
                                    c.country_code.as_str(),
                                    (c.rpki_valid, c.rpki_invalid, c.rpki_not_found),
                                )
                            })
                            .collect();
                        country_stats
                            .into_iter()
                            .map(|mut c| {
                                if let Some(&(rv, ri, rn)) = prev_map.get(c.country_code.as_str()) {
                                    c.rpki_valid = rv;
                                    c.rpki_invalid = ri;
                                    c.rpki_not_found = rn;
                                }
                                c
                            })
                            .collect()
                    };

                    if let Ok(json) = serde_json::to_string(
                        &merged_stats
                            .iter()
                            .map(|c| CachedCountryNetStat {
                                c: c.country_code.clone(),
                                rv: c.rpki_valid,
                                ri: c.rpki_invalid,
                                rn: c.rpki_not_found,
                                v4: c.ipv4_prefixes,
                                v6: c.ipv6_prefixes,
                            })
                            .collect::<Vec<_>>(),
                    ) {
                        db_heavy.set_metadata("country_network_stats_v1", &json);
                    }
                    *s_heavy.country_network_stats.write() = merged_stats;
                }

                info!("[STATS] Refreshed heavy IP aggregation.");
            }
            interval.tick().await;
        }
    });
    let s_cp = app_state.clone();
    let db_cp = db.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let db_cleanup = db_cp.clone();
            let _ = tokio::task::spawn_blocking(move || {
                db_cleanup.cleanup_old_data();
            })
            .await;
            let mut class_snaps = HashMap::new();
            for (k, v) in &s_cp.class_stats {
                class_snaps.insert(*k as i32, v.to_snapshot());
            }
            let cp = Checkpoint {
                global_stats: s_cp.global_stats.to_snapshot(),
                class_stats: class_snaps,
                timestamp: Utc::now().timestamp(),
            };
            if let Ok(data) = serde_json::to_vec(&cp) {
                let _ = checkpoint_db.insert("latest", data);
                let _ = checkpoint_db.flush();
            }
        }
    });
    let s_ingest = app_state.clone();
    let c_alert = classifier.clone();
    let rolling_windows = Arc::new(RwLock::new(RollingWindows::default()));
    let rw_ingest = rolling_windows.clone();
    let rw_alert = rolling_windows.clone();
    let s_alert = app_state.clone();

    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        let mut emitted_alerts: HashMap<String, i64> = HashMap::new();
        loop {
            interval.tick().await;
            let now_tick = Utc::now().timestamp();
            let mut alerts;

            // To avoid holding the lock for a long time we yield frequently during cleanup,
            // or we clone just the parts we need, but for now we'll do the cleanup and clone
            // very quickly. But wait, if rolling windows is large, clone might be slow.
            // Let's spawn a blocking task to do the processing so it doesn't block the async executor thread.
            // Actually, we can just spawn blocking for the entire alert calculation block to not block the executor.

            let rw_cloned = {
                let mut rw = rw_alert.write();
                rw.cleanup(now_tick, 300); // 5 minutes window
                rw.clone()
            };
            let country_prefix_totals: HashMap<String, usize> = c_alert
                .country_total_prefixes
                .iter()
                .map(|entry| (entry.key().clone(), entry.value().read().len()))
                .collect();
            let emitted_alerts_val = emitted_alerts.clone();
            alerts = match tokio::task::spawn_blocking(move || {
                let mut emitted_alerts_clone = emitted_alerts_val;
                let mut candidates: Vec<AlertCandidate> = Vec::new();
                let rw = rw_cloned;
                emitted_alerts_clone.retain(|_, v| now_tick - *v < 3600); // 1 hour window

                // Check by Location
                for (&(lat_q, lon_q, class), v) in &rw.by_location {
                    if lat_q == 0 && lon_q == 0 {
                        continue;
                    }
                    let mut unique_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    let mut unique_asns = std::collections::HashSet::new();
                    let mut ipv6_prefixes = 0u32;
                    let mut city_counts: std::collections::HashMap<&str, usize> =
                        std::collections::HashMap::new();
                    let mut country_counts: std::collections::HashMap<&str, usize> =
                        std::collections::HashMap::new();

                    let mut count_recent = 0;
                    let mut recent_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    for e in v {
                        unique_asns.insert(e.asn);
                        if unique_prefixes.insert(e.prefix.as_str()) && e.is_ipv6 {
                            ipv6_prefixes += 1;
                        }
                        if e.ts >= now_tick - 60 {
                            count_recent += 1;
                            recent_prefixes.insert(e.prefix.as_str());
                        }
                        if let Some(ref c) = e.city {
                            *city_counts.entry(c.as_str()).or_insert(0) += 1;
                        }
                        if let Some(ref c) = e.country {
                            *country_counts.entry(c.as_str()).or_insert(0) += 1;
                        }
                    }
                    let ipv4_count = aggregate_alert_ipv4(&unique_prefixes);
                    let count = v.len() as u32;
                    let (delta, percentage_increase) = compute_alert_spike(v.len(), count_recent);
                    let mut anomaly_score = 0.0;
                    for &p in &recent_prefixes {
                        if let Some(ph) = rw.prefix_stats.get(p) {
                            anomaly_score += ph.z_score(now_tick);
                        }
                    }
                    let top_city = city_counts
                        .into_iter()
                        .max_by_key(|&(_, c)| c)
                        .map(|(c, _)| c)
                        .unwrap_or("");
                    if top_city.is_empty() {
                        continue;
                    }
                    let top_country = country_counts
                        .into_iter()
                        .max_by_key(|&(_, c)| c)
                        .map(|(c, _)| c)
                        .unwrap_or("");

                    let alert_key =
                        format!("loc:{}:{}:{}:{}", lat_q, lon_q, top_country, class as i32);
                    let last_emitted = emitted_alerts_clone.get(&alert_key).copied().unwrap_or(0);
                    if count_recent >= 1
                        && meets_alert_volume_threshold(
                            AlertType::ByLocation,
                            class,
                            ipv4_count,
                            ipv6_prefixes,
                        )
                        && now_tick - last_emitted >= 300
                    {
                        let (unique_asns_n, unique_orgs_n, unique_cities_n) =
                            count_scope_diversity(v);
                        candidates.push(AlertCandidate {
                            alert_key,
                            prefixes: unique_prefixes.iter().map(|s| (*s).to_string()).collect(),
                            unique_asns: unique_asns_n,
                            unique_orgs: unique_orgs_n,
                            unique_cities: unique_cities_n,
                            alert: Alert {
                                alert_type: AlertType::ByLocation.into(),
                                location: MessageField::some(livemap_proto::AlertLocation {
                                    city: top_city.to_string(),
                                    country: top_country.to_string(),
                                    lat: lat_q as f32 / 10.0,
                                    lon: lon_q as f32 / 10.0,
                                    radius_km: 11.0,
                                    ..Default::default()
                                }),
                                asn: 0,
                                country: String::new(),
                                classification: map_classification(class).into(),
                                events_count: count,
                                delta,
                                timestamp: now_tick,
                                impacted_ipv4_ips: ipv4_count,
                                impacted_ipv6_prefixes: ipv6_prefixes,
                                percentage_increase,
                                as_name: String::new(),
                                organization: String::new(),
                                asn_count: unique_asns.len() as u32,
                                anomaly_score: anomaly_score as f32,
                                sample_events: v
                                    .iter()
                                    .rev()
                                    .take(5)
                                    .map(|e| entry_to_transition(e, class))
                                    .collect(),
                                ..Default::default()
                            },
                        });
                    }
                }

                // Check by ASN
                for (&(asn, class), v) in &rw.by_asn {
                    let mut unique_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    let mut ipv6_prefixes = 0u32;
                    let mut as_name: &str = "";

                    let mut count_recent = 0;
                    let mut recent_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    for e in v {
                        if unique_prefixes.insert(e.prefix.as_str()) && e.is_ipv6 {
                            ipv6_prefixes += 1;
                        }
                        if e.ts >= now_tick - 60 {
                            count_recent += 1;
                            recent_prefixes.insert(e.prefix.as_str());
                        }
                        if !e.as_name.is_empty() {
                            as_name = e.as_name.as_str();
                        }
                    }
                    let ipv4_count = aggregate_alert_ipv4(&unique_prefixes);
                    let count = v.len() as u32;
                    let (delta, percentage_increase) = compute_alert_spike(v.len(), count_recent);
                    let mut anomaly_score = 0.0;
                    for &p in &recent_prefixes {
                        if let Some(ph) = rw.prefix_stats.get(p) {
                            anomaly_score += ph.z_score(now_tick);
                        }
                    }

                    let alert_key = format!("asn:{}:{}", asn, class as i32);
                    let last_emitted = emitted_alerts_clone.get(&alert_key).copied().unwrap_or(0);
                    if count_recent >= 1
                        && meets_alert_volume_threshold(
                            AlertType::ByAsn,
                            class,
                            ipv4_count,
                            ipv6_prefixes,
                        )
                        && now_tick - last_emitted >= 300
                    {
                        let (unique_asns_n, unique_orgs_n, unique_cities_n) =
                            count_scope_diversity(v);
                        candidates.push(AlertCandidate {
                            alert_key,
                            prefixes: unique_prefixes.iter().map(|s| (*s).to_string()).collect(),
                            unique_asns: unique_asns_n,
                            unique_orgs: unique_orgs_n,
                            unique_cities: unique_cities_n,
                            alert: Alert {
                                alert_type: AlertType::ByAsn.into(),
                                location: MessageField::some(select_dominant_location(v, None)),
                                asn,
                                country: String::new(),
                                classification: map_classification(class).into(),
                                events_count: count,
                                delta,
                                timestamp: now_tick,
                                impacted_ipv4_ips: ipv4_count,
                                impacted_ipv6_prefixes: ipv6_prefixes,
                                percentage_increase,
                                as_name: as_name.to_string(),
                                organization: String::new(),
                                asn_count: 1,
                                anomaly_score: anomaly_score as f32,
                                sample_events: v
                                    .iter()
                                    .rev()
                                    .take(5)
                                    .map(|e| entry_to_transition(e, class))
                                    .collect(),
                                ..Default::default()
                            },
                        });
                    }
                }

                // Check by Country
                for ((country, class), v) in &rw.by_country {
                    let mut unique_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    let mut unique_asns = std::collections::HashSet::new();
                    let mut ipv6_prefixes = 0u32;

                    let mut count_recent = 0;
                    let mut recent_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    for e in v {
                        unique_asns.insert(e.asn);
                        if unique_prefixes.insert(e.prefix.as_str()) && e.is_ipv6 {
                            ipv6_prefixes += 1;
                        }
                        if e.ts >= now_tick - 60 {
                            count_recent += 1;
                            recent_prefixes.insert(e.prefix.as_str());
                        }
                    }
                    let ipv4_count = aggregate_alert_ipv4(&unique_prefixes);
                    let count = v.len() as u32;
                    let (delta, percentage_increase) = compute_alert_spike(v.len(), count_recent);
                    let mut anomaly_score = 0.0;
                    for &p in &recent_prefixes {
                        if let Some(ph) = rw.prefix_stats.get(p) {
                            anomaly_score += ph.z_score(now_tick);
                        }
                    }

                    let alert_key = format!("country:{}:{}", country, *class as i32);
                    let last_emitted = emitted_alerts_clone.get(&alert_key).copied().unwrap_or(0);
                    let (unique_asns_n, unique_orgs_n, unique_cities_n) = count_scope_diversity(v);
                    let country_total = country_prefix_totals.get(country).copied().unwrap_or(0);
                    if count_recent >= 1
                        && meets_country_alert_threshold(
                            *class,
                            ipv4_count,
                            ipv6_prefixes,
                            unique_prefixes.len(),
                            country_total,
                            unique_asns_n,
                            unique_orgs_n,
                        )
                        && now_tick - last_emitted >= 300
                    {
                        candidates.push(AlertCandidate {
                            alert_key,
                            prefixes: unique_prefixes.iter().map(|s| (*s).to_string()).collect(),
                            unique_asns: unique_asns_n,
                            unique_orgs: unique_orgs_n,
                            unique_cities: unique_cities_n,
                            alert: Alert {
                                alert_type: AlertType::ByCountry.into(),
                                location: MessageField::some(select_dominant_location(
                                    v,
                                    Some(country.as_str()),
                                )),
                                asn: 0,
                                country: country.clone(),
                                classification: map_classification(*class).into(),
                                events_count: count,
                                delta,
                                timestamp: now_tick,
                                impacted_ipv4_ips: ipv4_count,
                                impacted_ipv6_prefixes: ipv6_prefixes,
                                percentage_increase,
                                as_name: String::new(),
                                organization: String::new(),
                                asn_count: unique_asns.len() as u32,
                                anomaly_score: anomaly_score as f32,
                                sample_events: v
                                    .iter()
                                    .rev()
                                    .take(5)
                                    .map(|e| entry_to_transition(e, *class))
                                    .collect(),
                                ..Default::default()
                            },
                        });
                    }
                }

                // Check by Organization
                for ((org, class), v) in &rw.by_organization {
                    let mut unique_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    let mut unique_asns = std::collections::HashSet::new();
                    let mut ipv6_prefixes = 0u32;

                    let mut count_recent = 0;
                    let mut recent_prefixes: std::collections::HashSet<&str> =
                        std::collections::HashSet::new();
                    for e in v {
                        unique_asns.insert(e.asn);
                        if unique_prefixes.insert(e.prefix.as_str()) && e.is_ipv6 {
                            ipv6_prefixes += 1;
                        }
                        if e.ts >= now_tick - 60 {
                            count_recent += 1;
                            recent_prefixes.insert(e.prefix.as_str());
                        }
                    }
                    let ipv4_count = aggregate_alert_ipv4(&unique_prefixes);
                    let count = v.len() as u32;
                    let (delta, percentage_increase) = compute_alert_spike(v.len(), count_recent);
                    let mut anomaly_score = 0.0;
                    for &p in &recent_prefixes {
                        if let Some(ph) = rw.prefix_stats.get(p) {
                            anomaly_score += ph.z_score(now_tick);
                        }
                    }

                    let alert_key = format!("org:{}:{}", org, *class as i32);
                    let last_emitted = emitted_alerts_clone.get(&alert_key).copied().unwrap_or(0);
                    let (unique_asns_n, unique_orgs_n, unique_cities_n) = count_scope_diversity(v);
                    if count_recent >= 1
                        && unique_asns_n >= 2
                        && meets_alert_volume_threshold(
                            AlertType::ByOrganization,
                            *class,
                            ipv4_count,
                            ipv6_prefixes,
                        )
                        && now_tick - last_emitted >= 300
                    {
                        candidates.push(AlertCandidate {
                            alert_key,
                            prefixes: unique_prefixes.iter().map(|s| (*s).to_string()).collect(),
                            unique_asns: unique_asns_n,
                            unique_orgs: unique_orgs_n,
                            unique_cities: unique_cities_n,
                            alert: Alert {
                                alert_type: AlertType::ByOrganization.into(),
                                location: MessageField::some(select_dominant_location(v, None)),
                                asn: 0,
                                country: String::new(),
                                classification: map_classification(*class).into(),
                                events_count: count,
                                delta,
                                timestamp: now_tick,
                                impacted_ipv4_ips: ipv4_count,
                                impacted_ipv6_prefixes: ipv6_prefixes,
                                percentage_increase,
                                as_name: String::new(),
                                organization: org.clone(),
                                asn_count: unique_asns.len() as u32,
                                anomaly_score: anomaly_score as f32,
                                sample_events: v
                                    .iter()
                                    .rev()
                                    .take(5)
                                    .map(|e| entry_to_transition(e, *class))
                                    .collect(),
                                ..Default::default()
                            },
                        });
                    }
                }

                let alerts =
                    deduplicate_alerts_by_scope(candidates, &mut emitted_alerts_clone, now_tick);
                (alerts, emitted_alerts_clone)
            })
            .await
            {
                Ok((res_alerts, new_emitted)) => {
                    emitted_alerts = new_emitted;
                    res_alerts
                }
                Err(_) => Vec::new(),
            };

            if !alerts.is_empty() {
                alerts.sort_by(|a, b| {
                    b.anomaly_score
                        .partial_cmp(&a.anomaly_score)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| b.impacted_ipv4_ips.cmp(&a.impacted_ipv4_ips))
                        .then_with(|| b.impacted_ipv6_prefixes.cmp(&a.impacted_ipv6_prefixes))
                });

                let mut loc_count = 0;
                let mut asn_count = 0;
                let mut country_count = 0;
                let mut org_count = 0;

                let mut filtered_alerts = Vec::new();
                for alert in alerts {
                    match alert.alert_type.as_known() {
                        None | Some(livemap_proto::AlertType::Unspecified) => {}
                        Some(livemap_proto::AlertType::ByLocation) => {
                            if loc_count < 2 {
                                filtered_alerts.push(alert);
                                loc_count += 1;
                            }
                        }
                        Some(livemap_proto::AlertType::ByAsn) => {
                            if asn_count < 2 {
                                filtered_alerts.push(alert);
                                asn_count += 1;
                            }
                        }
                        Some(livemap_proto::AlertType::ByCountry) => {
                            if country_count < 2 {
                                filtered_alerts.push(alert);
                                country_count += 1;
                            }
                        }
                        Some(livemap_proto::AlertType::ByOrganization) => {
                            if org_count < 2 {
                                filtered_alerts.push(alert);
                                org_count += 1;
                            }
                        }
                    }
                }

                if !filtered_alerts.is_empty() {
                    let mut alert_subs = s_alert.alert_subscribers.write();
                    if let Some(db) = &c_alert.state_db {
                        for alert in &filtered_alerts {
                            db.record_alert(get_alert_key(alert), alert.clone());
                        }
                    }
                    for alert in filtered_alerts {
                        alert_subs.retain(|sub| {
                            sub.try_send(Ok(StreamAlertsResponse {
                                alert: MessageField::some(alert.clone()),
                                ..Default::default()
                            }))
                            .is_ok()
                        });
                    }
                }
            }
        }
    });

    let db_ingest = db.clone();
    let c_ingest = classifier.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(500));
        let mut aggregate_buffer: HashMap<AggregationKey, u32> = HashMap::new();
        let mut last_emitted_transitions: HashMap<String, i64> = HashMap::new();

        let mut batched = Vec::with_capacity(5000);
        let mut transitions = Vec::new();
        let mut rw_updates = Vec::new();
        let mut local_as_names: HashMap<u32, String> = HashMap::new();
        let mut local_as_orgs: HashMap<u32, Option<String>> = HashMap::new();

        loop {
            tokio::select! {
                Some(first_msg) = rx.recv() => {
                    let now = Utc::now().timestamp();
                    batched.push(first_msg);
                    while let Ok(msg) = rx.try_recv() { batched.push(msg); if batched.len() >= 5000 { break; } }
                    let mut max_lag = 0;
                    transitions.clear();
                    rw_updates.clear();

                    // Per-batch local cache to avoid redundant lookups and Mutex contention
                    local_as_names.clear();
                    local_as_orgs.clear();

                    for (pending, _) in batched.drain(..) {
                        let lag = now - pending.timestamp;
                        if lag > max_lag {
                            max_lag = lag;
                        }
                        s_ingest.global_stats.add_event(now);
                        if pending.source == "ris" {
                            s_ingest.ris_live_stats.add_event(now);
                        } else if pending.source == "routeviews" {
                            s_ingest.routeviews_stats.add_event(now);
                        }
                        let stats_class = match pending.classification_type {
                            ClassificationType::None => ClassificationType::Discovery,
                            other => other,
                        };
                        if let Some(cs) = s_ingest.class_stats.get(&stats_class) {
                            cs.add_event(now);
                        }

                        if pending.num_flaps > 0 {
                            for _ in 0..pending.num_flaps {
                                db_ingest.record_event(
                                    &pending.prefix,
                                    pending.asn,
                                    ClassificationType::Flap as i32,
                                    now,
                                );
                            }
                        }

                        let is_beacon = pending
                            .prefix_net
                            .or_else(|| ipnet::IpNet::from_str(&pending.prefix).ok())
                            .is_some_and(is_beacon_prefix);
                        if is_beacon {
                            s_ingest.beacon_stats.add_event(now);
                        } else if is_research_asn(pending.asn) {
                            s_ingest.research_stats.add_event(now);
                        }
                        let key = AggregationKey {
                            lat_q: (pending.lat * 10.0) as i32,
                            lon_q: (pending.lon * 10.0) as i32,
                            classification: pending.classification_type,
                        };
                        *aggregate_buffer.entry(key).or_insert(0) += 1;

                        if matches!(
                            pending.classification_type,
                            ClassificationType::RouteLeak
                                | ClassificationType::MinorRouteLeak
                                | ClassificationType::Hijack
                                | ClassificationType::Outage
                        ) {
                            let org = local_as_orgs
                                .entry(pending.asn)
                                .or_insert_with(|| c_ingest.get_as_org(pending.asn))
                                .clone();
                            let alert_class = match pending.classification_type {
                                ClassificationType::MinorRouteLeak => ClassificationType::RouteLeak,
                                other => other,
                            };
                            rw_updates.push((
                                pending.lat,
                                pending.lon,
                                pending.asn,
                                pending.as_name.clone(),
                                org,
                                pending.country.clone(),
                                pending.city.clone(),
                                alert_class,
                                now,
                                pending.prefix.clone(),
                                pending.prefix_net,
                            ));
                        }
                        if pending.classification_type != pending.old_classification
                            && let Some(id) = &pending.incident_id
                        {
                            let transition_key = format!("{}:{}", pending.prefix, pending.asn);
                            let last_emitted = last_emitted_transitions
                                .get(&transition_key)
                                .copied()
                                .unwrap_or(0);
                            if now - last_emitted >= 300 {
                                last_emitted_transitions.insert(transition_key, now);
                                let cur_as_name = local_as_names
                                    .entry(pending.asn)
                                    .or_insert_with(|| {
                                        c_ingest.get_as_name(pending.asn).unwrap_or_default()
                                    })
                                    .clone();
                                transitions.push(StateTransition {
                                    incident_id: id.clone(),
                                    prefix: pending.prefix.clone(),
                                    asn: pending.asn,
                                    as_name: cur_as_name,
                                    geo: MessageField::some(ProtoGeoData {
                                        lat: pending.lat,
                                        lon: pending.lon,
                                        ..Default::default()
                                    }),
                                    city: pending.city.clone().unwrap_or_default(),
                                    country: pending.country.clone().unwrap_or_default(),
                                    new_state: map_classification(pending.classification_type)
                                        .into(),
                                    old_state: map_classification(pending.old_classification)
                                        .into(),
                                    start_time: pending.incident_start_time,
                                    end_time: if pending.classification_type
                                        == ClassificationType::None
                                    {
                                        now
                                    } else {
                                        0
                                    },
                                    leak_detail: MessageField::from(pending.leak_detail.as_ref().map(|ld| {
                                        let leaker_name = local_as_names
                                            .entry(ld.leaker_asn)
                                            .or_insert_with(|| {
                                                c_ingest
                                                    .get_as_name(ld.leaker_asn)
                                                    .unwrap_or_default()
                                            })
                                            .clone();
                                        let victim_name = local_as_names
                                            .entry(ld.victim_asn)
                                            .or_insert_with(|| {
                                                c_ingest
                                                    .get_as_name(ld.victim_asn)
                                                    .unwrap_or_default()
                                            })
                                            .clone();
                                        livemap_proto::LeakDetail {
                                            leak_type: ld.leak_type as u32,
                                            leaker_asn: ld.leaker_asn,
                                            victim_asn: ld.victim_asn,
                                            leaker_as_name: leaker_name,
                                            victim_as_name: victim_name,
                                            leaker_rpki_status: EnumValue::from(
                                                ld.leaker_rpki_status,
                                            ),
                                            victim_rpki_status: EnumValue::from(
                                                ld.victim_rpki_status,
                                            ),
                                            ..Default::default()
                                        }
                                    })),
                                    organization: local_as_orgs
                                        .entry(pending.asn)
                                        .or_insert_with(|| c_ingest.get_as_org(pending.asn))
                                        .clone()
                                        .unwrap_or_default(),
                                    anomaly_details: pending
                                        .anomaly_details
                                        .as_ref()
                                        .map(|a| {
                                            serde_json::to_string(a).unwrap_or_default()
                                        })
                                        .unwrap_or_default(),
                                    rpki_status: EnumValue::from(RPKIStatus::Unspecified),
                                    ..Default::default()
                                });
                            }
                        }
                    }

                    if !rw_updates.is_empty() {
                        let mut rw = rw_ingest.write();
                        for u in rw_updates.drain(..) {
                            rw.add_event_with_net(
                                u.0, u.1, u.2, u.3, u.4, u.5, u.6, u.7, u.8, u.9, u.10,
                            );
                        }
                    }
                    s_ingest.max_lag.store(max_lag as u64, Ordering::Relaxed);
                    if !transitions.is_empty() {
                        let mut subs = s_ingest.transition_subscribers.write();
                        subs.retain(|(sub, target)| {
                            for t in &transitions {
                                let (c, old) = (
                                    ClassificationType::from_i32(t.new_state.to_i32()),
                                    ClassificationType::from_i32(t.old_state.to_i32()),
                                );
                                if (target.is_empty() || target.contains(&c) || target.contains(&old))
                                    && sub
                                        .try_send(Ok(
                                            livemap_proto::StreamStateTransitionsResponse {
                                                transition: MessageField::some(t.clone()),
                                                ..Default::default()
                                            },
                                        ))
                                        .is_err()
                                {
                                    return false;
                                }
                            }
                            true
                        });
                    }
                }
                _ = interval.tick() => {
                    let now_tick = Utc::now().timestamp();
                    last_emitted_transitions.retain(|_, v| now_tick - *v < 3600); // 1 hour window

                    if !aggregate_buffer.is_empty() {
                        s_ingest
                            .activity_ring
                            .write()
                            .record_batch(now_tick, &aggregate_buffer);
                        let events = aggregate_buffer.drain().map(|(k, count)| AggregatedEvent {
                            geo: MessageField::some(ProtoGeoData {
                                lat: k.lat_q as f32 / 10.0,
                                lon: k.lon_q as f32 / 10.0,
                                ..Default::default()
                            }),
                            classification: map_classification(k.classification).into(),
                            count,
                            ..Default::default()
                        }).collect();
                        let resp = SubscribeEventsResponse {
                            events,
                            ..Default::default()
                        };
                        let mut subs = s_ingest.subscribers.write();
                        subs.retain(|sub| sub.try_send(Ok(resp.clone())).is_ok());
                    }
                }
            }
        }
    });
    let addr: std::net::SocketAddr = args.listen.parse().expect("Failed to parse listen address");
    let app = build_rpc_app(
        Arc::new(LiveMapServiceImpl {
            state: app_state,
            classifier: classifier.clone(),
        }),
        &args.cors_origin,
    )?;

    let shutdown_signal = async {
        let ctrl_c = async {
            let _ = tokio::signal::ctrl_c().await;
        };
        #[cfg(unix)]
        let terminate = async {
            if let Ok(mut sig) =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            {
                sig.recv().await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        #[cfg(not(unix))]
        let terminate = std::future::pending::<()>();

        tokio::select! {
            _ = ctrl_c => {},
            _ = terminate => {},
        }
        info!("Shutdown signal received, stopping server...");
    };

    let listener = tokio::net::TcpListener::bind(addr).await?;

    info!("Starting Connect + gRPC + gRPC-Web server on {}", addr);
    info!("Startup took {}ms", start_instant.elapsed().as_millis());
    connectrpc::axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal)
        .await?;

    info!("Checkpointing SQLite WAL and flushing sled before exit...");
    let db_shutdown = db.clone();
    let sled_shutdown = sled_db.clone();
    let _ = tokio::task::spawn_blocking(move || {
        db_shutdown.checkpoint_truncate();
        let _ = sled_shutdown.flush();
    })
    .await;
    info!("Clean shutdown complete.");
    Ok(())
}

#[cfg(test)]
mod rolling_windows_test;
#[cfg(test)]
mod stats_test;

#[cfg(test)]
mod alert_helper_tests {
    use super::*;

    #[test]
    fn test_compute_alert_spike_handles_zero_baseline_and_caps() {
        // Sudden spike from 0 prior events
        let (delta, pct) = compute_alert_spike(5, 5);
        assert_eq!(delta, 5);
        assert_eq!(pct, 500.0);

        // Single stray event from 0 prior events should not spike
        let (_, pct_single) = compute_alert_spike(1, 1);
        assert_eq!(pct_single, 0.0);

        // Extreme spike capped at 999%
        let (_, pct_capped) = compute_alert_spike(101, 100);
        assert_eq!(pct_capped, 999.0);

        // Steady traffic (no increase)
        let (delta_flat, pct_flat) = compute_alert_spike(25, 5);
        assert_eq!(delta_flat, 0);
        assert_eq!(pct_flat, 0.0);
    }

    #[test]
    fn test_aggregate_alert_ipv4_deduplicates_and_skips_default_route() {
        let mut prefixes: HashSet<&str> = HashSet::new();
        prefixes.insert("198.51.100.0/24"); // 256 IPs
        prefixes.insert("198.51.100.0/25"); // overlapping subset
        prefixes.insert("0.0.0.0/0"); // default route must be ignored
        prefixes.insert("2001:db8::/32"); // IPv6 ignored
        assert_eq!(aggregate_alert_ipv4(&prefixes), 256);
    }

    #[test]
    fn test_has_ddos_community_strict_rfc7999_and_host_routes() {
        let rfc7999 = vec![MetaCommunity::Plain(Community::Custom(
            Asn::from(65535u32),
            666,
        ))];
        let provider_666 = vec![MetaCommunity::Plain(Community::Custom(
            Asn::from(137409u32),
            666,
        ))];
        let large_666 = vec![MetaCommunity::Large(
            bgpkit_parser::models::LargeCommunity::new(137409, [1, 666]),
        )];

        let v4_21 = IpNet::from_str("188.94.24.0/21").unwrap();
        let v4_24 = IpNet::from_str("198.51.100.0/24").unwrap();
        let v4_32 = IpNet::from_str("198.51.100.42/32").unwrap();
        let v6_32 = IpNet::from_str("2a11:53c2::/32").unwrap();
        let v6_48 = IpNet::from_str("2001:db8:1::/48").unwrap();
        let v6_128 = IpNet::from_str("2001:db8:1::1/128").unwrap();

        // RFC 7999 (65535:666) allowed on /24+ v4 and /48+ v6, rejected on /21 v4 and /32 v6
        assert!(!has_ddos_community(Some(&rfc7999), v4_21));
        assert!(has_ddos_community(Some(&rfc7999), v4_24));
        assert!(has_ddos_community(Some(&rfc7999), v4_32));
        assert!(!has_ddos_community(Some(&rfc7999), v6_32));
        assert!(has_ddos_community(Some(&rfc7999), v6_48));
        assert!(has_ddos_community(Some(&rfc7999), v6_128));

        // Non-RFC7999 provider ASN:666 only allowed on host routes (/32 v4, /128 v6)
        assert!(!has_ddos_community(Some(&provider_666), v4_24));
        assert!(has_ddos_community(Some(&provider_666), v4_32));
        assert!(!has_ddos_community(Some(&provider_666), v6_48));
        assert!(has_ddos_community(Some(&provider_666), v6_128));

        // Large communities ending in :666 never match
        assert!(!has_ddos_community(Some(&large_666), v4_32));
        assert!(!has_ddos_community(Some(&large_666), v6_128));
    }

    #[test]
    fn test_select_dominant_location_avoids_transatlantic_midpoint() {
        let make_entry = |city: Option<&str>, country: &str, lat: f32, lon: f32| {
            Arc::new(WindowEntry {
                ts: 1_700_000_000,
                prefix: Arc::new("198.51.100.0/24".to_string()),
                ipv4_ips: 256,
                is_ipv6: false,
                city: city.map(|c| Arc::new(c.to_string())),
                country: Some(Arc::new(country.to_string())),
                asn: 16276,
                as_name: Arc::new("OVH".to_string()),
                org_name: Some(Arc::new("OVH SAS".to_string())),
                lat,
                lon,
            })
        };

        // 3 events in Montreal, 2 in Roubaix, 1 in Frankfurt: previously averaged into the North Atlantic
        let entries = vec![
            make_entry(Some("Montreal"), "CA", 45.5017, -73.5673),
            make_entry(Some("Montreal"), "CA", 45.5017, -73.5673),
            make_entry(Some("Montreal"), "CA", 45.5017, -73.5673),
            make_entry(Some("Roubaix"), "FR", 50.6927, 3.1778),
            make_entry(Some("Roubaix"), "FR", 50.6927, 3.1778),
            make_entry(Some("Frankfurt"), "DE", 50.1109, 8.6821),
        ];

        let loc = select_dominant_location(&entries, None);
        assert_eq!(loc.city, "Montreal");
        assert_eq!(loc.country, "CA");
        assert!((loc.lat - 45.5017).abs() < 0.01);
        assert!((loc.lon - (-73.5673)).abs() < 0.01);

        // Unnamed entries also cluster instead of averaging across oceans
        let unnamed = vec![
            make_entry(None, "CA", 45.5, -73.6),
            make_entry(None, "CA", 45.5, -73.6),
            make_entry(None, "FR", 48.8, 2.3),
        ];
        let geo_loc = select_dominant_location(&unnamed, None);
        assert_eq!(geo_loc.city, "");
        assert_eq!(geo_loc.country, "CA");
        assert!((geo_loc.lat - 45.5).abs() < 0.01);
        assert!((geo_loc.lon - (-73.6)).abs() < 0.01);
    }
}

#[cfg(test)]
mod connect_rpc_tests {
    use super::*;
    use connectrpc::client::{ClientConfig as ConnectClientConfig, HttpClient};
    use livemap_proto::LiveMapServiceClient;

    fn make_test_state() -> (Arc<AppState>, Arc<Classifier>) {
        let (tx, _rx) = mpsc::channel(16);
        let state = Arc::new(AppState {
            subscribers: RwLock::new(Vec::new()),
            alert_subscribers: RwLock::new(Vec::new()),
            transition_subscribers: RwLock::new(Vec::new()),
            global_stats: CumulativeStats::default(),
            ris_live_stats: CumulativeStats::default(),
            routeviews_stats: CumulativeStats::default(),
            beacon_stats: CumulativeStats::default(),
            research_stats: CumulativeStats::default(),
            class_stats: HashMap::new(),
            input_tx: tx,
            max_lag: AtomicU64::new(3),
            ingestion_start_ts: Utc::now().timestamp(),
            cached_global_asn_count: AtomicU64::new(42),
            cached_global_prefix_count: AtomicU64::new(100),
            cached_global_ipv4_prefix_count: AtomicU64::new(80),
            cached_global_ipv6_prefix_count: AtomicU64::new(20),
            cached_global_ipv4_count: AtomicU64::new(20480),
            cached_class_db_stats: RwLock::new(HashMap::new()),
            cached_class_ipv4_counts: RwLock::new(HashMap::from([(
                ClassificationType::Outage,
                256,
            )])),
            loading_historical: AtomicBool::new(false),
            top_flappiest_networks: RwLock::new(Vec::new()),
            top_largest_org_name: RwLock::new("TestOrg".to_string()),
            top_largest_org_ipv4_count: AtomicU64::new(1024),
            top_rpki_valid_ipv4: AtomicU64::new(10),
            top_rpki_invalid_ipv4: AtomicU64::new(1),
            top_rpki_not_found_ipv4: AtomicU64::new(5),
            top_rpki_valid_ipv6: AtomicU64::new(4),
            top_rpki_invalid_ipv6: AtomicU64::new(0),
            top_rpki_not_found_ipv6: AtomicU64::new(2),
            top_volatile_countries: RwLock::new(Vec::new()),
            top_upstream_transits: RwLock::new(Vec::new()),
            country_network_stats: RwLock::new(Vec::new()),
            cloudflare_cache: Arc::new(RwLock::new(cloudflare::CloudflareCache {
                outages: Vec::new(),
                configured: true,
                updated_at: 1_700_000_000,
                last_error_at: 0,
            })),
            city_ips: city_ips::CityIpsCache::new(),
            activity_ring: RwLock::new(RollingActivityRing::new()),
        });
        let classifier = Arc::new(Classifier::new(16, None, None));
        (state, classifier)
    }

    #[tokio::test]
    async fn test_connect_unary_streaming_and_cors() {
        let (state, classifier) = make_test_state();
        let now = Utc::now().timestamp();
        state.ris_live_stats.add_event(now);
        state.ris_live_stats.add_event(now);
        state.routeviews_stats.add_event(now);
        let app = build_rpc_app(
            Arc::new(LiveMapServiceImpl {
                state: state.clone(),
                classifier,
            }),
            "*",
        )
        .expect("build rpc app");

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

        let server_task = tokio::spawn(async move {
            let _ = connectrpc::axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let base_url = format!("http://{}", addr);
        let client = LiveMapServiceClient::new(
            HttpClient::plaintext(),
            ConnectClientConfig::new(base_url.parse().expect("valid uri")),
        );

        // 1. Connect protocol binary unary RPCs
        let summary = client
            .get_summary(GetSummaryRequest::default())
            .await
            .expect("GetSummary over Connect")
            .into_owned();
        assert_eq!(summary.asn_count, 42);
        assert_eq!(summary.prefix_count, 100);
        assert_eq!(summary.largest_org_name, "TestOrg");
        let outage_row = summary
            .classification_counts
            .iter()
            .find(|c| c.classification.as_known() == Some(ProtoClassification::Outage))
            .expect("Outage classification row");
        assert_eq!(outage_row.ipv4_prefix_count, 0);
        assert_eq!(outage_row.ipv4_count, 0);
        assert_eq!(summary.source_stats.len(), 2);
        assert_eq!(summary.source_stats[0].source, "RIS Live");
        assert_eq!(summary.source_stats[0].total_count, 2);
        assert!(summary.source_stats[0].messages_per_second > 0.0);
        assert_eq!(summary.source_stats[1].source, "RouteViews");
        assert_eq!(summary.source_stats[1].total_count, 1);
        assert!(summary.source_stats[1].messages_per_second > 0.0);

        let outages = client
            .get_cloudflare_outages(GetCloudflareOutagesRequest::default())
            .await
            .expect("GetCloudflareOutages over Connect")
            .into_owned();
        assert!(outages.configured);
        assert_eq!(outages.updated_at, 1_700_000_000);
        assert_eq!(outages.last_error_at, 0);

        // 2. Connect protocol server streaming RPC
        let mut stream = client
            .subscribe_events(SubscribeEventsRequest::default())
            .await
            .expect("SubscribeEvents over Connect");

        let pushed = SubscribeEventsResponse {
            events: vec![AggregatedEvent {
                geo: MessageField::some(ProtoGeoData {
                    lat: 37.7,
                    lon: -122.4,
                    ..Default::default()
                }),
                classification: ProtoClassification::Hijack.into(),
                count: 7,
                ..Default::default()
            }],
            ..Default::default()
        };
        {
            let subs = state.subscribers.read();
            assert_eq!(subs.len(), 1);
            subs[0].try_send(Ok(pushed)).expect("send event");
        }

        let item = stream
            .message()
            .await
            .expect("stream read ok")
            .expect("stream yielded message")
            .to_owned_message();
        assert_eq!(item.events.len(), 1);
        assert_eq!(item.events[0].count, 7);
        assert_eq!(
            item.events[0].classification.as_known(),
            Some(ProtoClassification::Hijack)
        );
        drop(stream);

        // 3. Connect JSON unary + CORS preflight
        let http_client = reqwest::Client::new();
        let preflight = http_client
            .request(
                reqwest::Method::OPTIONS,
                format!("{}/livemap.v1.LiveMapService/GetSummary", base_url),
            )
            .header("Origin", "http://localhost:5173")
            .header("Access-Control-Request-Method", "POST")
            .header(
                "Access-Control-Request-Headers",
                "content-type,connect-protocol-version",
            )
            .send()
            .await
            .expect("CORS preflight");
        assert!(preflight.status().is_success());
        assert_eq!(
            preflight
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        let json_resp = http_client
            .post(format!("{}/livemap.v1.LiveMapService/GetSummary", base_url))
            .header("Content-Type", "application/json")
            .header("Connect-Protocol-Version", "1")
            .body("{}")
            .send()
            .await
            .expect("Connect JSON POST");
        assert!(json_resp.status().is_success());
        let body: serde_json::Value = json_resp.json().await.expect("valid json");
        assert_eq!(body["asnCount"], 42);
        assert_eq!(body["largestOrgName"], "TestOrg");

        let _ = shutdown_tx.send(());
        let _ = server_task.await;
    }

    #[test]
    fn test_deduplicate_alerts_by_scope() {
        fn make_cand(
            key: &str,
            alert_type: AlertType,
            prefixes: &[&str],
            unique_asns: usize,
            unique_orgs: usize,
            unique_cities: usize,
            score: f32,
        ) -> AlertCandidate {
            AlertCandidate {
                alert_key: key.to_string(),
                prefixes: prefixes.iter().map(|p| (*p).to_string()).collect(),
                unique_asns,
                unique_orgs,
                unique_cities,
                alert: Alert {
                    alert_type: alert_type.into(),
                    classification: ProtoClassification::Outage.into(),
                    asn_count: unique_asns as u32,
                    anomaly_score: score,
                    impacted_ipv4_ips: 60_000,
                    ..Default::default()
                },
            }
        }

        // 1. Single-ASN outage firing at all 4 scopes -> ByAsn wins and suppresses the other 3
        let mut emitted = HashMap::new();
        let pfxs = ["1.1.0.0/16", "1.2.0.0/16"];
        let out = deduplicate_alerts_by_scope(
            vec![
                make_cand("country:CN:4", AlertType::ByCountry, &pfxs, 1, 1, 1, 10.0),
                make_cand(
                    "loc:399:1164:CN:4",
                    AlertType::ByLocation,
                    &pfxs,
                    1,
                    1,
                    1,
                    10.0,
                ),
                make_cand(
                    "org:Telecom:4",
                    AlertType::ByOrganization,
                    &pfxs,
                    1,
                    1,
                    1,
                    10.0,
                ),
                make_cand("asn:4134:4", AlertType::ByAsn, &pfxs, 1, 1, 1, 10.0),
            ],
            &mut emitted,
            1000,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].alert_type.as_known(), Some(AlertType::ByAsn));
        // Suppressed duplicates also get cooldown entries
        assert_eq!(emitted.get("country:CN:4"), Some(&1000));
        assert_eq!(emitted.get("loc:399:1164:CN:4"), Some(&1000));
        assert_eq!(emitted.get("org:Telecom:4"), Some(&1000));

        // 2. Multi-ASN single-organization outage -> ByOrganization wins over ByAsn and ByCountry
        let mut emitted2 = HashMap::new();
        let out2 = deduplicate_alerts_by_scope(
            vec![
                make_cand("country:BR:4", AlertType::ByCountry, &pfxs, 3, 1, 2, 12.0),
                make_cand(
                    "org:VTal:4",
                    AlertType::ByOrganization,
                    &pfxs,
                    3,
                    1,
                    2,
                    12.0,
                ),
                make_cand(
                    "asn:264575:4",
                    AlertType::ByAsn,
                    &["1.1.0.0/16"],
                    1,
                    1,
                    1,
                    8.0,
                ),
            ],
            &mut emitted2,
            2000,
        );
        assert_eq!(out2.len(), 1);
        assert_eq!(
            out2[0].alert_type.as_known(),
            Some(AlertType::ByOrganization)
        );

        // 3. Multi-org single-city outage -> ByLocation wins over single-city ByCountry and ByAsn
        let mut emitted3 = HashMap::new();
        let out3 = deduplicate_alerts_by_scope(
            vec![
                make_cand("country:FR:4", AlertType::ByCountry, &pfxs, 4, 4, 1, 15.0),
                make_cand(
                    "loc:433:54:FR:4",
                    AlertType::ByLocation,
                    &pfxs,
                    4,
                    4,
                    1,
                    15.0,
                ),
                make_cand("asn:100:4", AlertType::ByAsn, &["1.1.0.0/16"], 1, 1, 1, 6.0),
            ],
            &mut emitted3,
            3000,
        );
        assert_eq!(out3.len(), 1);
        assert_eq!(out3[0].alert_type.as_known(), Some(AlertType::ByLocation));

        // 4. Multi-city, multi-org national outage + unrelated ASN outage -> ByCountry + unrelated ByAsn
        let mut emitted4 = HashMap::new();
        let out4 = deduplicate_alerts_by_scope(
            vec![
                make_cand("country:SD:4", AlertType::ByCountry, &pfxs, 5, 4, 3, 20.0),
                make_cand(
                    "loc:156:325:SD:4",
                    AlertType::ByLocation,
                    &["1.1.0.0/16"],
                    3,
                    3,
                    1,
                    12.0,
                ),
                make_cand("asn:999:4", AlertType::ByAsn, &["9.9.0.0/16"], 1, 1, 1, 7.0),
            ],
            &mut emitted4,
            4000,
        );
        assert_eq!(out4.len(), 2);
        assert_eq!(out4[0].alert_type.as_known(), Some(AlertType::ByCountry));
        assert_eq!(out4[1].alert_type.as_known(), Some(AlertType::ByAsn));
    }

    #[test]
    fn test_meets_alert_volume_threshold() {
        // Hijacks require at least a /21 (2048 IPs) or 16 IPv6 prefixes at ASN/Location scope
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            1024,
            15
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            2_048,
            0
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByLocation,
            ClassificationType::Hijack,
            0,
            16
        ));

        // Outages & Route Leaks require >= 8192 IPv4 IPs (/19) or >= 64 IPv6 prefixes at ASN/Location
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Outage,
            4_096,
            63
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Outage,
            8_192,
            0
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByLocation,
            ClassificationType::RouteLeak,
            0,
            64
        ));

        // Organization requires >= 16384 IPv4 IPs (/18) or >= 128 IPv6 prefixes
        assert!(!meets_alert_volume_threshold(
            AlertType::ByOrganization,
            ClassificationType::Outage,
            8_192,
            127
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByOrganization,
            ClassificationType::Outage,
            16_384,
            0
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByOrganization,
            ClassificationType::Outage,
            0,
            128
        ));

        // Country alerts reject single-ASN/org events and small US noise, but catch small-country % outages
        assert!(!meets_country_alert_threshold(
            ClassificationType::Outage,
            150_000,
            0,
            200,
            250_000,
            1,
            1
        ));
        // 1,000 or 20,000 IPs across US (250k prefixes) is noise -> rejected
        assert!(!meets_country_alert_threshold(
            ClassificationType::Outage,
            20_000,
            0,
            40,
            250_000,
            5,
            5
        ));
        // 100k+ IPs across multiple orgs in a huge country -> accepted
        assert!(meets_country_alert_threshold(
            ClassificationType::Outage,
            100_000,
            0,
            80,
            250_000,
            3,
            3
        ));
        // 15 prefixes out of 500 (3%) with 6,144 IPs across 2 orgs in a small country -> accepted
        assert!(meets_country_alert_threshold(
            ClassificationType::Outage,
            6_144,
            0,
            15,
            500,
            2,
            2
        ));
    }
}
