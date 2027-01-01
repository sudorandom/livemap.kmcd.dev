#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use bgpkit_parser::models::{AsPath, AsPathSegment, Asn, Community, MetaCommunity};
use bgpkit_parser::parser::bmp::messages::BmpMessageBody;
use bgpkit_parser::parser::rislive::messages::{RisLiveMessage, RisMessageEnum};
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
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Utf8Bytes, protocol::Message as WsMessage},
};

mod cisa;
pub mod city_ips;
pub mod classifier;
pub mod cloudflare;
pub mod db;
pub mod dns_seizures;
pub mod latency;
pub mod map;
mod mitigations;
pub mod seizures;
use mitigations::MitigationSignal;

pub mod rolling_windows;
pub mod stats;
use rolling_windows::*;
use stats::*;

use classifier::{
    BlackholeTags, ClassificationType, Classifier, DiskTrie, MessageContext, OUTAGE_HOLDOFF_SECS,
    PendingEvent, SharedStr, is_beacon_prefix, is_research_asn,
};
use db::{ClassificationStats, Db};
use map::Geolocation;

#[allow(clippy::wrong_self_convention)]
mod proto_gen {
    connectrpc::include_generated!();
}

pub use proto_gen::livemap::v1 as livemap_proto;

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

#[derive(Clone, Default)]
struct FlapSummary {
    network_count: Option<u32>,
    leaders: Vec<livemap_proto::FlappiestNetworkStats>,
    countries: Vec<livemap_proto::FlappingCountry>,
}

fn flapping_countries(
    active: &[db::ActiveFlap],
    lookup: impl Fn(std::net::IpAddr) -> Option<String>,
) -> Vec<livemap_proto::FlappingCountry> {
    let mut groups = HashMap::new();
    // The query already orders every active ASN by five-minute flap count.
    // Assign each once, using the same representative prefix as the leaderboard.
    for network in active {
        let code = network
            .busiest_prefix
            .parse::<IpNet>()
            .ok()
            .and_then(|prefix| lookup(prefix.network()))
            .unwrap_or_default();
        let country =
            groups
                .entry(code)
                .or_insert_with_key(|code| livemap_proto::FlappingCountry {
                    country_code: code.clone(),
                    ..Default::default()
                });
        // Keep the summary bounded while counting every network in the totals.
        if country.top_networks.len() < 3 {
            country.top_networks.push(livemap_proto::FlappingNetwork {
                asn: network.asn,
                flap_count: network.recent,
                ..Default::default()
            });
        }
        country.network_count += 1;
        country.flap_count += network.recent;
        country.expires_at = country.expires_at.max(network.expires_at);
    }
    let mut countries: Vec<_> = groups.into_values().collect();
    countries.sort_unstable_by(|a, b| {
        b.network_count
            .cmp(&a.network_count)
            .then_with(|| b.flap_count.cmp(&a.flap_count))
            .then_with(|| a.country_code.cmp(&b.country_code))
    });
    countries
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
    input_tx: mpsc::Sender<(PendingEvent, Option<MitigationSignal>)>,
    raw_input_tx: std::sync::OnceLock<mpsc::Sender<RawWorkItem>>,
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

    flap_summary: RwLock<FlapSummary>,
    mitigations: RwLock<mitigations::MitigationSnapshot>,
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
    cisa_cache: Arc<RwLock<livemap_proto::GetRecentVulnerabilitiesResponse>>,
    seizure_cache: Arc<RwLock<Vec<seizures::SeizureRecord>>>,
    dns_seizure_cache: Arc<RwLock<dns_seizures::DnsSeizureSnapshot>>,
    latency_cache: Arc<RwLock<livemap_proto::GetLatencyMeshResponse>>,
    city_ips: city_ips::CityIpsCache,
    activity_ring: RwLock<RollingActivityRing>,
    metric_history: RwLock<Vec<livemap_proto::MetricHistoryPoint>>,
    country_volatility_history: RwLock<HashMap<String, Vec<(i64, f32)>>>,
    country_prefix_baselines: RwLock<HashMap<String, u32>>,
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
        req: ServiceRequest<'_, GetRecentAlertsRequest>,
    ) -> ServiceResult<GetRecentAlertsResponse> {
        let live_only = req.live_only;
        let alerts = if let Some(db) = self.classifier.state_db.clone() {
            tokio::task::spawn_blocking(move || {
                let mut rows = if live_only {
                    db.get_live_alerts(Utc::now().timestamp())
                } else {
                    db.get_recent_alerts()
                };
                rows.retain(stored_alert_meets_volume_threshold);
                rows
            })
            .await
            .unwrap_or_default()
        } else {
            Vec::new()
        };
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
        let flappiest = if let Some(db) = self.classifier.state_db.clone() {
            tokio::task::spawn_blocking(move || db.get_flappiest_asns(limit))
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let mut stats = Vec::new();
        for f in flappiest {
            stats.push(livemap_proto::FlappiestNetworkStats {
                asn: f.asn,
                network_name: self.classifier.get_as_name(f.asn).unwrap_or_default(),
                event_rate: f.event_rate,
                flap_count: f.flap_count,
                prefix: f.prefix,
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

    async fn get_recent_vulnerabilities(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, livemap_proto::GetRecentVulnerabilitiesRequest>,
    ) -> ServiceResult<livemap_proto::GetRecentVulnerabilitiesResponse> {
        let mut response = self.state.cisa_cache.read().clone();
        cisa::retain_recent(&mut response.vulnerabilities, Utc::now().date_naive());
        Ok(Response::new(response))
    }

    async fn get_seizures(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, livemap_proto::GetSeizuresRequest>,
    ) -> ServiceResult<livemap_proto::GetSeizuresResponse> {
        let seizures = self
            .state
            .seizure_cache
            .read()
            .iter()
            .map(seizures::SeizureRecord::to_proto)
            .collect();
        let (dns_seizure_agencies, dns_seized_domains, dns_zones_scanned, dns_last_scan_ts) =
            self.state.dns_seizure_cache.read().to_proto_parts();
        Ok(Response::new(livemap_proto::GetSeizuresResponse {
            seizures,
            dns_seizure_agencies,
            dns_seized_domains,
            dns_zones_scanned,
            dns_last_scan_ts,
            ..Default::default()
        }))
    }

    async fn get_latency_mesh(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, livemap_proto::GetLatencyMeshRequest>,
    ) -> ServiceResult<livemap_proto::GetLatencyMeshResponse> {
        Ok(Response::new(self.state.latency_cache.read().clone()))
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
            60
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
                    let mut rows = db.get_live_alerts(now);
                    rows.retain(stored_alert_meets_volume_threshold);
                    rows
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
        let flaps = self.state.flap_summary.read().clone();
        let mitigations = self.state.mitigations.read().clone();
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
            flappiest_network_stats: flaps.leaders,
            flapping_network_count: flaps.network_count,
            flapping_min_count: db::MIN_RECENT_FLAPS,
            flapping_half_hour_min_count: db::MIN_HALF_HOUR_FLAPS,
            flapping_countries: flaps.countries,
            mitigations: mitigations.markers,
            mitigation_countries: mitigations.countries,
            mitigation_prefix_count: Some(mitigations.prefix_count),
            mitigation_breakdown: MessageField::some(mitigations.breakdown),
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
            metric_history: self.state.metric_history.read().clone(),
            ..Default::default()
        }))
    }
}

fn empty_shared_str() -> SharedStr {
    static EMPTY: OnceLock<SharedStr> = OnceLock::new();
    EMPTY.get_or_init(|| Arc::new(String::new())).clone()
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
fn blackhole_tags(communities: Option<&Vec<MetaCommunity>>, net: IpNet) -> Option<BlackholeTags> {
    let (is_eligible, is_host_route) = match net {
        IpNet::V4(v4) => (v4.prefix_len() >= 24, v4.prefix_len() == 32),
        IpNet::V6(v6) => (v6.prefix_len() >= 48, v6.prefix_len() == 128),
    };
    if !is_eligible {
        return None;
    }
    let mut standard = false;
    let mut other = false;
    for comm in communities? {
        if let MetaCommunity::Plain(Community::Custom(asn, 666)) = comm {
            if u32::from(*asn) == 65535 {
                standard = true;
            } else if is_host_route {
                other = true;
            }
        }
    }
    match (standard, other) {
        (true, true) => Some(BlackholeTags::Both),
        (true, false) => Some(BlackholeTags::Standard),
        (false, true) => Some(BlackholeTags::Other),
        _ => None,
    }
}

enum RawWorkItem {
    RisLive(Utf8Bytes),
    RouteViews(Vec<u8>),
}

struct Observation {
    net: IpNet,
    peer_ip: std::net::IpAddr,
    ctx: MessageContext,
}

fn session_context(
    source: &str,
    host: String,
    peer_ip: std::net::IpAddr,
    timestamp: f64,
) -> MessageContext {
    let peer = Arc::new(peer_ip.to_string());
    let received = Utc::now().timestamp();
    let now = if timestamp > 0.0 {
        (timestamp as i64).min(received)
    } else {
        received
    };
    MessageContext {
        now,
        session_key: Arc::new(format!("{host}:{peer}")),
        host: Arc::new(host),
        peer,
        source: source.to_owned(),
        is_withdrawal: true,
        path_str: empty_shared_str(),
        raw_path: Vec::new(),
        path_len: 0,
        blackhole_tags: None,
        prefix_net: None,
        origin_asn: 0,
    }
}

fn decode_update(item: RawWorkItem, batches: &mut [Vec<Observation>]) -> Option<()> {
    let mut emit = |peer_ip, net, mut ctx: MessageContext| {
        ctx.prefix_net = Some(net);
        let index = prefix_worker(net, batches.len());
        batches[index].push(Observation { net, peer_ip, ctx });
    };
    match item {
        RawWorkItem::RisLive(text) => {
            // Keep the collector name and decode common path attributes once per UPDATE.
            let RisLiveMessage::RisMessage(msg) = serde_json::from_str(text.as_str()).ok()? else {
                return None;
            };
            let RisMessageEnum::UPDATE {
                path,
                community,
                announcements,
                withdrawals,
                ..
            } = msg.msg?
            else {
                return None;
            };
            let host = msg.host.trim().trim_end_matches(".ripe.net");
            if host.is_empty() {
                return None;
            }
            let session = session_context("ris", format!("ris:{host}"), msg.peer, msg.timestamp);
            if let Some(announcements) = announcements {
                let mut ctx = session.clone();
                ctx.is_withdrawal = false;
                (ctx.raw_path, ctx.path_len, ctx.path_str) = extract_as_path(path.as_ref());
                ctx.origin_asn = ctx.raw_path.last().copied().unwrap_or_default();
                let communities = community.map(|v| {
                    v.into_iter()
                        .map(|(asn, value)| {
                            MetaCommunity::Plain(Community::Custom(Asn::from(asn), value))
                        })
                        .collect()
                });
                for prefix in announcements.into_iter().flat_map(|a| a.prefixes) {
                    if let Ok(net) = prefix.parse() {
                        ctx.blackhole_tags = blackhole_tags(communities.as_ref(), net);
                        emit(msg.peer, net, ctx.clone());
                    }
                }
            }
            for prefix in withdrawals.into_iter().flatten() {
                if let Ok(net) = prefix.parse() {
                    emit(msg.peer, net, session.clone());
                }
            }
        }
        RawWorkItem::RouteViews(payload) => {
            let mut bytes = Bytes::from(payload);
            let header = parse_openbmp_header(&mut bytes).ok()?;
            let msg = parse_bmp_msg(&mut bytes).ok()?;
            let ph = msg.per_peer_header?;
            let BmpMessageBody::RouteMonitoring(rm) = msg.message_body else {
                return None;
            };
            let ts = if ph.timestamp > 0.0 {
                ph.timestamp
            } else {
                header.timestamp
            };
            let collector = header
                .router_group
                .filter(|g| !g.is_empty())
                .unwrap_or_else(|| header.router_ip.to_string());
            let session = session_context(
                "routeviews",
                format!("routeviews:{collector}"),
                ph.peer_ip,
                ts,
            );
            for elem in Elementor::bgp_to_elems(rm.bgp_message, ts, &ph.peer_ip, &ph.peer_asn) {
                let mut ctx = session.clone();
                let net = elem.prefix.prefix;
                if elem.elem_type != bgpkit_parser::models::ElemType::WITHDRAW {
                    ctx.is_withdrawal = false;
                    (ctx.raw_path, ctx.path_len, ctx.path_str) =
                        extract_as_path(elem.as_path.as_ref());
                    ctx.origin_asn = elem
                        .origin_asns
                        .as_ref()
                        .and_then(|v| v.first())
                        .map(|a| u32::from(*a))
                        .filter(|asn| *asn != 0)
                        .or_else(|| ctx.raw_path.last().copied())
                        .unwrap_or_default();
                    ctx.blackhole_tags = blackhole_tags(elem.communities.as_ref(), net);
                }
                emit(ph.peer_ip, net, ctx);
            }
        }
    }
    Some(())
}

fn prefix_worker(net: IpNet, workers: usize) -> usize {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    net.hash(&mut hash);
    hash.finish() as usize % workers
}

#[derive(Clone)]
struct BgpWorkerPool {
    input: mpsc::Sender<RawWorkItem>,
}

impl BgpWorkerPool {
    fn new(
        num_workers: usize,
        classifier: Arc<Classifier>,
        geo: Arc<Geolocation>,
        tx: mpsc::Sender<(PendingEvent, Option<MitigationSignal>)>,
        handle: tokio::runtime::Handle,
    ) -> Self {
        // Deal short batches to parallel parsers. Each parser has a dedicated
        // bounded FIFO to each prefix worker. Reading those FIFOs in the same
        // rotation preserves arrival order even when parsing finishes out of order.
        const BATCH: usize = 128;
        let mut lanes: Vec<Vec<_>> = (0..num_workers).map(|_| Vec::new()).collect();
        let mut parsers = Vec::new();
        for index in 0..num_workers {
            let (send, mut raw) = mpsc::channel::<Vec<RawWorkItem>>(16);
            parsers.push(send);
            let mut outputs = Vec::new();
            for lane in &mut lanes {
                let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<Observation>>(4);
                lane.push(rx);
                outputs.push(tx);
            }
            std::thread::Builder::new()
                .name(format!("bgp-decode-{index}"))
                .spawn(move || {
                    while let Some(messages) = raw.blocking_recv() {
                        let mut batches: Vec<Vec<Observation>> =
                            (0..num_workers).map(|_| Vec::new()).collect();
                        for message in messages {
                            decode_update(message, &mut batches);
                        }
                        // Empty batches advance that worker's rotation, including on parse errors.
                        for (output, batch) in outputs.iter().zip(batches) {
                            if output.send(batch).is_err() {
                                return;
                            }
                        }
                    }
                })
                .expect("Failed to spawn BGP decoder");
        }
        for (index, inputs) in lanes.into_iter().enumerate() {
            let c = classifier.clone();
            let g = geo.clone();
            let t = tx.clone();
            let h = handle.clone();
            std::thread::Builder::new()
                .name(format!("bgp-worker-{index}"))
                .spawn(move || {
                    for input in inputs.iter().cycle() {
                        let Ok(batch) = input.recv() else {
                            break;
                        };
                        for observation in batch {
                            process_observation(observation, &c, &g, &t, &h);
                        }
                    }
                })
                .expect("Failed to spawn bgp worker thread");
        }
        let (input, mut raw) = mpsc::channel(32_768);
        handle.spawn(async move {
            let mut parser = 0;
            let mut incoming = Vec::with_capacity(BATCH);
            while raw.recv_many(&mut incoming, BATCH).await > 0 {
                // Never wait for a batch to fill. Bound the raw bytes as well as
                // message count because one UPDATE can expand to many prefixes.
                let mut batch = Vec::with_capacity(incoming.len());
                let mut bytes = 0;
                for item in incoming.drain(..) {
                    let len = match &item {
                        RawWorkItem::RisLive(text) => text.len(),
                        RawWorkItem::RouteViews(payload) => payload.len(),
                    };
                    if !batch.is_empty() && bytes + len > 64 * 1024 {
                        if parsers[parser]
                            .send(std::mem::take(&mut batch))
                            .await
                            .is_err()
                        {
                            return;
                        }
                        parser = (parser + 1) % num_workers;
                        bytes = 0;
                    }
                    bytes += len;
                    batch.push(item);
                }
                if parsers[parser].send(batch).await.is_err() {
                    return;
                }
                parser = (parser + 1) % num_workers;
            }
        });
        Self { input }
    }

    async fn submit(&self, item: RawWorkItem) {
        let _ = self.input.send(item).await;
    }
}

fn process_observation(
    Observation { net, peer_ip, ctx }: Observation,
    classifier: &Arc<Classifier>,
    geo: &Arc<Geolocation>,
    tx: &mpsc::Sender<(PendingEvent, Option<MitigationSignal>)>,
    handle: &tokio::runtime::Handle,
) {
    let prefix_geo = geo.lookup(net.addr());
    let mitigation = ctx.blackhole_tags.map(|tags| MitigationSignal {
        tags,
        location: prefix_geo.as_ref().map(|g| (g.lat, g.lon)),
        country: prefix_geo
            .as_ref()
            .and_then(|g| g.country.as_ref()?.as_bytes().try_into().ok()),
    });
    let geo_data = prefix_geo.or_else(|| geo.lookup(peer_ip));
    let (lat, lon, city, country) = match geo_data {
        Some(gd) => (gd.lat, gd.lon, gd.city, gd.country),
        None => (0.0, 0.0, None, None),
    };

    let prefix_str = net.to_string();
    let (event_opt, needs_timer) =
        classifier.classify_event(prefix_str.clone(), &ctx, lat, lon, city, country);
    let pending = event_opt.unwrap_or_else(|| PendingEvent {
        prefix: if needs_timer {
            prefix_str.clone()
        } else {
            String::new()
        },
        prefix_net: Some(net),
        asn: ctx.origin_asn,
        as_name: String::new(),
        peer_ip: String::new(),
        historical_asn: 0,
        timestamp: ctx.now,
        classification_type: ClassificationType::None,
        old_classification: ClassificationType::None,
        incident_id: None,
        incident_start_time: 0,
        leak_detail: None,
        anomaly_details: None,
        source: ctx.source,
        lat,
        lon,
        city: None,
        country: None,
        num_flaps: 0,
    });
    if let Err(mpsc::error::TrySendError::Full(event)) = tx.try_send((pending, mitigation)) {
        let _ = tx.blocking_send(event);
    }

    if needs_timer {
        let p = prefix_str;
        let c = classifier.clone();
        let t = tx.clone();
        handle.spawn(async move {
            tokio::time::sleep(Duration::from_secs(OUTAGE_HOLDOFF_SECS as u64)).await;
            let check_now = Utc::now().timestamp();
            if let Some(event) = c.check_outage(&p, check_now) {
                let _ = t.send((event, None)).await;
            }
        });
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
    /// Number of parallel BGP parsers and prefix workers (one thread of each kind per pair)
    #[arg(long, default_value_t = 2, value_parser = clap::value_parser!(u8).range(1..=8))]
    bgp_workers: u8,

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
    format!(
        "{}:{}:{}",
        alert.alert_type.to_i32(),
        alert.classification.to_i32(),
        target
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

enum AlertScope<'a> {
    Location(i32, i32),
    Asn(u32),
    Country(&'a str, usize),
    Organization(&'a str),
}

fn is_rare_critical_alert_class(class: ClassificationType) -> bool {
    matches!(
        class,
        ClassificationType::Outage | ClassificationType::RouteLeak | ClassificationType::Hijack
    )
}

// Use five adjacent, half-open minutes relative to the evaluation instant.
// A peer echo or repeated notification for a prefix gets one vote per minute.
fn alert_candidate(
    scope: AlertScope<'_>,
    class: ClassificationType,
    entries: &[Arc<WindowEntry>],
    now: i64,
) -> Option<AlertCandidate> {
    let min_prefixes = if matches!(scope, AlertScope::Asn(_)) && is_rare_critical_alert_class(class)
    {
        1
    } else {
        2
    };
    if entries.len() < min_prefixes {
        return None;
    }
    let mut minutes: [HashMap<&str, &Arc<WindowEntry>>; 5] = Default::default();
    for entry in entries {
        // Evaluate completed seconds so observations arriving later in the tick
        // second are included at the next tick.
        let age = now - 1 - entry.ts;
        if !(0..300).contains(&age) {
            continue;
        }
        let bucket = &mut minutes[(age / 60) as usize];
        let last = bucket.entry(entry.prefix.as_str()).or_insert(entry);
        if entry.ts > last.ts {
            *last = entry;
        }
    }

    let current = &minutes[0];
    let count = current.len();
    if count < min_prefixes {
        return None;
    }
    let baseline = &minutes[1..];
    let mean = baseline.iter().map(|m| m.len()).sum::<usize>() as f32 / 4.0;
    let delta = count as i32 - mean.ceil() as i32;
    if delta <= 0 {
        return None;
    }
    let variance = baseline
        .iter()
        .map(|m| (m.len() as f32 - mean).powi(2))
        .sum::<f32>()
        / 4.0;
    // A floor of one prefix keeps the score finite for a quiet or flat baseline.
    let anomaly_score = (count as f32 - mean) / variance.sqrt().max(1.0);
    if anomaly_score < 1.0 {
        return None;
    }
    let percentage_increase = if mean > 0.0 {
        ((count as f32 - mean) * 100.0 / mean).min(999.0)
    } else {
        0.0
    };

    let prefixes = current.keys().copied().collect::<HashSet<_>>();
    let impacted_ipv4_ips = aggregate_alert_ipv4(&prefixes);
    let impacted_ipv6_prefixes = current.values().filter(|e| e.is_ipv6).count() as u32;
    let mut recent = current.values().map(|e| Arc::clone(e)).collect::<Vec<_>>();
    recent.sort_unstable_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.prefix.cmp(&b.prefix)));
    let (unique_asns, unique_orgs, unique_cities) = count_scope_diversity(&recent);
    let mut alert = Alert {
        classification: map_classification(class).into(),
        timestamp: now,
        events_count: count as u32,
        delta,
        percentage_increase,
        anomaly_score,
        impacted_ipv4_ips,
        impacted_ipv6_prefixes,
        asn_count: unique_asns as u32,
        ..Default::default()
    };
    let mut location = select_dominant_location(&recent, None);
    let kind = match scope {
        AlertScope::Location(lat, lon) => {
            if (lat == 0 && lon == 0) || location.city.is_empty() {
                return None;
            }
            location.lat = lat as f32 / 10.0;
            location.lon = lon as f32 / 10.0;
            location.radius_km = 11.0;
            AlertType::ByLocation
        }
        AlertScope::Asn(asn) => {
            if asn == 0 {
                return None;
            }
            alert.asn = asn;
            if let Some(e) = recent.iter().find(|e| !e.as_name.is_empty()) {
                alert.as_name = e.as_name.as_str().to_owned();
            }
            AlertType::ByAsn
        }
        AlertScope::Country(country, total) => {
            if !meets_country_alert_threshold(
                class,
                impacted_ipv4_ips,
                impacted_ipv6_prefixes,
                count,
                total,
                unique_asns,
                unique_orgs,
            ) {
                return None;
            }
            alert.country = country.to_owned();
            AlertType::ByCountry
        }
        AlertScope::Organization(org) => {
            if unique_asns < 2 {
                return None;
            }
            alert.organization = org.to_owned();
            AlertType::ByOrganization
        }
    };
    if kind != AlertType::ByCountry
        && !meets_alert_volume_threshold(kind, class, impacted_ipv4_ips, impacted_ipv6_prefixes)
    {
        return None;
    }
    alert.alert_type = kind.into();
    alert.location = MessageField::some(location);
    alert.sample_events = recent
        .iter()
        .take(5)
        .map(|e| entry_to_transition(e, class))
        .collect();
    Some(AlertCandidate {
        alert_key: get_alert_key(&alert),
        alert,
        prefixes: prefixes.into_iter().map(str::to_owned).collect(),
        unique_asns,
        unique_orgs,
        unique_cities,
    })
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
        AlertType::ByAsn if is_rare_critical_alert_class(class) => match class {
            ClassificationType::Hijack => ipv4_count >= 2_048 || ipv6_prefixes >= 16,
            ClassificationType::RouteLeak | ClassificationType::Outage => {
                ipv4_count >= 4_096 || ipv6_prefixes >= 16
            }
            _ => ipv4_count >= 8_192 || ipv6_prefixes >= 64,
        },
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

fn proto_classification_to_internal(c: ProtoClassification) -> ClassificationType {
    match c {
        ProtoClassification::Hijack => ClassificationType::Hijack,
        ProtoClassification::RouteLeak => ClassificationType::RouteLeak,
        ProtoClassification::MinorRouteLeak => ClassificationType::MinorRouteLeak,
        ProtoClassification::Outage => ClassificationType::Outage,
        ProtoClassification::Flap => ClassificationType::Flap,
        ProtoClassification::PathHunting => ClassificationType::PathHunting,
        ProtoClassification::Bogon => ClassificationType::Bogon,
        ProtoClassification::DdosMitigation => ClassificationType::DDoSMitigation,
        ProtoClassification::Discovery => ClassificationType::Discovery,
        _ => ClassificationType::None,
    }
}

fn stored_alert_meets_volume_threshold(alert: &Alert) -> bool {
    let alert_type = alert
        .alert_type
        .as_known()
        .unwrap_or(AlertType::Unspecified);
    let class = proto_classification_to_internal(
        alert
            .classification
            .as_known()
            .unwrap_or(livemap_proto::Classification::Unspecified),
    );
    if alert_type == AlertType::ByCountry {
        return meets_alert_volume_threshold(
            AlertType::ByCountry,
            class,
            alert.impacted_ipv4_ips,
            alert.impacted_ipv6_prefixes,
        ) || alert.impacted_ipv4_ips >= 4_096
            || alert.impacted_ipv6_prefixes >= 32;
    }
    meets_alert_volume_threshold(
        alert_type,
        class,
        alert.impacted_ipv4_ips,
        alert.impacted_ipv6_prefixes,
    )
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
    let mut per_scope = HashMap::new();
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
        if overlaps_accepted {
            emitted_alerts.insert(c.alert_key, now_tick);
            continue;
        }
        let count = per_scope.entry(c.alert.alert_type.to_i32()).or_insert(0);
        if *count < 2 {
            *count += 1;
            emitted_alerts.insert(c.alert_key.clone(), now_tick);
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
    let metrics_state = service.state.clone();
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
        .route(
            "/metrics/queues",
            axum::routing::get(move || {
                let st = metrics_state.clone();
                async move {
                    let mut qs = Vec::with_capacity(5);
                    if let Some(raw_tx) = st.raw_input_tx.get() {
                        let cap = raw_tx.max_capacity() as u64;
                        let cur = cap.saturating_sub(raw_tx.capacity() as u64);
                        qs.push(json!({
                            "id": "raw_ingest",
                            "label": "Raw BGP Ingest",
                            "group": "collector",
                            "current": cur,
                            "capacity": cap,
                            "unit": "items",
                        }));
                    }
                    {
                        let cap = st.input_tx.max_capacity() as u64;
                        let cur = cap.saturating_sub(st.input_tx.capacity() as u64);
                        qs.push(json!({
                            "id": "parsed_events",
                            "label": "Parsed Event Queue",
                            "group": "collector",
                            "current": cur,
                            "capacity": cap,
                            "unit": "items",
                        }));
                    }
                    {
                        let subs = st.subscribers.read();
                        let max_cur = subs
                            .iter()
                            .map(|s| (s.max_capacity() as u64).saturating_sub(s.capacity() as u64))
                            .max()
                            .unwrap_or(0);
                        let cap = subs.first().map(|s| s.max_capacity() as u64).unwrap_or(100);
                        qs.push(json!({
                            "id": "event_subscribers",
                            "label": format!("Event Subscribers ({})", subs.len()),
                            "group": "collector",
                            "current": max_cur,
                            "capacity": cap,
                            "unit": "items",
                        }));
                    }
                    {
                        let subs = st.alert_subscribers.read();
                        let max_cur = subs
                            .iter()
                            .map(|s| (s.max_capacity() as u64).saturating_sub(s.capacity() as u64))
                            .max()
                            .unwrap_or(0);
                        let cap = subs.first().map(|s| s.max_capacity() as u64).unwrap_or(100);
                        qs.push(json!({
                            "id": "alert_subscribers",
                            "label": format!("Alert Subscribers ({})", subs.len()),
                            "group": "collector",
                            "current": max_cur,
                            "capacity": cap,
                            "unit": "items",
                        }));
                    }
                    {
                        let subs = st.transition_subscribers.read();
                        let max_cur = subs
                            .iter()
                            .map(|(s, _)| {
                                (s.max_capacity() as u64).saturating_sub(s.capacity() as u64)
                            })
                            .max()
                            .unwrap_or(0);
                        let cap = subs
                            .first()
                            .map(|(s, _)| s.max_capacity() as u64)
                            .unwrap_or(100);
                        qs.push(json!({
                            "id": "transition_subscribers",
                            "label": format!("Transition Subs ({})", subs.len()),
                            "group": "collector",
                            "current": max_cur,
                            "capacity": cap,
                            "unit": "items",
                        }));
                    }
                    (
                        http::StatusCode::OK,
                        [
                            (http::header::CONTENT_TYPE, "application/json"),
                            (http::header::CACHE_CONTROL, "no-store"),
                        ],
                        serde_json::to_string(&qs).unwrap_or_else(|_| "[]".to_string()),
                    )
                }
            }),
        )
        .fallback_service(rpc_router.into_axum_service())
        .layer(cors))
}

// The map needs every observed country, including those with no recent anomalies.
// The viewer applies the stricter sample thresholds only to rankings and labels.
fn country_volatility(
    classifier: &Classifier,
    anom_cutoff: i64,
) -> Vec<livemap_proto::CountryInstabilityStats> {
    let mut countries = Vec::with_capacity(classifier.country_total_prefixes.len());
    for entry in classifier.country_total_prefixes.iter() {
        let total_count = entry.value().read().len() as u32;
        let event_count = classifier
            .country_anomalous_prefixes
            .get(entry.key())
            .map_or(0, |anomalies| {
                let mut prefixes = anomalies.write();
                prefixes.retain(|_, ts| *ts >= anom_cutoff);
                prefixes.len() as u32
            });
        if total_count == 0 {
            continue;
        }
        countries.push(livemap_proto::CountryInstabilityStats {
            country_code: entry.key().clone(),
            event_count,
            total_count,
            percentage: (event_count as f32 / total_count as f32 * 100.0).min(100.0),
            ..Default::default()
        });
    }
    countries.sort_by(|a, b| {
        b.percentage
            .total_cmp(&a.percentage)
            .then_with(|| b.event_count.cmp(&a.event_count))
            .then_with(|| a.country_code.cmp(&b.country_code))
    });
    countries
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
            if let Err(e2) = bgpkit.load_asinfo(true, true, true, true) {
                warn!(
                    "Full BGPKIT AS info load failed ({}); falling back to core as2org without sibling-orgs",
                    e2
                );
                let _ = bgpkit.load_asinfo(true, false, false, false);
            }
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
    let (tx, mut rx) = mpsc::channel::<(PendingEvent, Option<MitigationSignal>)>(200000);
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

    let initial_metric_history = db.get_metric_history(Utc::now().timestamp() - 86400, 288);
    let initial_country_vol_history =
        db.get_country_volatility_history(Utc::now().timestamp() - 21_600);
    let mut initial_country_baselines: HashMap<String, u32> = db
        .get_metadata("country_prefix_baselines_v1")
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    for c in &initial_country_net_stats {
        let total = c.ipv4_prefixes.saturating_add(c.ipv6_prefixes);
        if total > 0 {
            let entry = initial_country_baselines
                .entry(c.country_code.clone())
                .or_insert(0);
            if total > *entry {
                *entry = total;
            }
        }
    }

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
        raw_input_tx: std::sync::OnceLock::new(),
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

        flap_summary: RwLock::default(),
        mitigations: RwLock::default(),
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
        cisa_cache: Arc::default(),
        seizure_cache: Arc::new(RwLock::new({
            let mut records = db.get_recent_seizures(
                Utc::now().timestamp() - seizures::SEIZURE_RETENTION_SECS,
                100,
            );
            for rec in &mut records {
                seizures::enrich_seized_asn_percentages(rec, &db);
            }
            records
        })),
        dns_seizure_cache: Arc::new(RwLock::new(db.load_dns_seizures())),
        latency_cache: Arc::default(),
        city_ips: city_ips::CityIpsCache::new(),
        activity_ring: RwLock::new(RollingActivityRing::new()),
        metric_history: RwLock::new(initial_metric_history),
        country_volatility_history: RwLock::new(initial_country_vol_history),
        country_prefix_baselines: RwLock::new(initial_country_baselines),
    });

    cisa::spawn_poller(app_state.cisa_cache.clone());
    latency::spawn_latency_poller(app_state.latency_cache.clone());
    let seizure_tx = seizures::spawn_seizure_tracker(
        db.clone(),
        classifier.clone(),
        app_state.seizure_cache.clone(),
    );
    classifier.set_seizure_sender(seizure_tx);
    dns_seizures::spawn_czds_poller(db.clone(), app_state.dns_seizure_cache.clone());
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

    // Record periodic 5-minute metric snapshots into SQLite for lower-third trend graphs
    {
        let mh_state = app_state.clone();
        let mh_db = db.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(300));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let now = Utc::now().timestamp();
                let ipv4_prefixes = mh_state
                    .cached_global_ipv4_prefix_count
                    .load(Ordering::Relaxed) as u32;
                let ipv6_prefixes = mh_state
                    .cached_global_ipv6_prefix_count
                    .load(Ordering::Relaxed) as u32;
                let rpki_valid_ipv4 = mh_state.top_rpki_valid_ipv4.load(Ordering::Relaxed);
                let rpki_invalid_ipv4 = mh_state.top_rpki_invalid_ipv4.load(Ordering::Relaxed);
                let rpki_not_found_ipv4 = mh_state.top_rpki_not_found_ipv4.load(Ordering::Relaxed);
                let rpki_valid_ipv6 = mh_state.top_rpki_valid_ipv6.load(Ordering::Relaxed);
                let rpki_invalid_ipv6 = mh_state.top_rpki_invalid_ipv6.load(Ordering::Relaxed);
                let rpki_not_found_ipv6 = mh_state.top_rpki_not_found_ipv6.load(Ordering::Relaxed);

                let (
                    global_volatility_pct,
                    worst_country_code,
                    worst_country_pct,
                    best_country_code,
                    best_country_pct,
                ) = {
                    let vc = mh_state.top_volatile_countries.read();
                    let qualified: Vec<_> = vc.iter().filter(|c| c.total_count >= 50).collect();
                    let total_events: u64 = qualified.iter().map(|c| c.event_count as u64).sum();
                    let total_prefixes: u64 = qualified.iter().map(|c| c.total_count as u64).sum();
                    let global_pct = if total_prefixes > 0 {
                        (total_events as f64 / total_prefixes as f64 * 100.0) as f32
                    } else {
                        0.0
                    };
                    let worst = qualified
                        .iter()
                        .max_by(|a, b| a.percentage.total_cmp(&b.percentage));
                    let best = qualified
                        .iter()
                        .min_by(|a, b| a.percentage.total_cmp(&b.percentage));
                    (
                        global_pct,
                        worst.map(|c| c.country_code.clone()).unwrap_or_default(),
                        worst.map(|c| c.percentage).unwrap_or(0.0),
                        best.map(|c| c.country_code.clone()).unwrap_or_default(),
                        best.map(|c| c.percentage).unwrap_or(0.0),
                    )
                };

                let (mitigation_prefixes, mitigation_asns) = {
                    let m = mh_state.mitigations.read();
                    (m.prefix_count, m.markers.len() as u32)
                };

                let (flapping_asns, flapping_cycles_5m) = {
                    let f = mh_state.flap_summary.read();
                    let cycles: u32 = f.countries.iter().map(|c| c.flap_count).sum();
                    (f.network_count.unwrap_or(f.leaders.len() as u32), cycles)
                };

                let point = livemap_proto::MetricHistoryPoint {
                    timestamp: now,
                    ipv4_prefixes,
                    ipv6_prefixes,
                    rpki_valid_ipv4,
                    rpki_invalid_ipv4,
                    rpki_not_found_ipv4,
                    rpki_valid_ipv6,
                    rpki_invalid_ipv6,
                    rpki_not_found_ipv6,
                    global_volatility_pct,
                    worst_country_code,
                    worst_country_pct,
                    best_country_code,
                    best_country_pct,
                    mitigation_prefixes,
                    mitigation_asns,
                    flapping_asns,
                    flapping_cycles_5m,
                    ..Default::default()
                };

                let country_vol_rows: Vec<(String, f32)> = {
                    let vc = mh_state.top_volatile_countries.read();
                    vc.iter()
                        .map(|c| (c.country_code.clone(), c.percentage))
                        .collect()
                };

                // Persist 24h per-country prefix baselines so collector restarts never shrink
                // small-country denominators into fake volatility spikes.
                let baselines_json: Option<String> = {
                    let warm = now.saturating_sub(mh_state.ingestion_start_ts) >= 10_800;
                    let vc = mh_state.top_volatile_countries.read();
                    if vc.is_empty() {
                        None
                    } else {
                        let mut baselines = mh_state.country_prefix_baselines.write();
                        for c in vc.iter() {
                            if c.total_count == 0 {
                                continue;
                            }
                            let entry = baselines.entry(c.country_code.clone()).or_insert(0);
                            if warm || c.total_count > *entry {
                                *entry = c.total_count;
                            }
                        }
                        serde_json::to_string(&*baselines).ok()
                    }
                };

                let db_c = mh_db.clone();
                let point_db = point.clone();
                let cv_rows_db = country_vol_rows.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    db_c.record_metric_history(&point_db);
                    db_c.record_country_volatility_history(now, &cv_rows_db);
                    if let Some(json) = baselines_json {
                        db_c.set_metadata("country_prefix_baselines_v1", &json);
                    }
                })
                .await;

                if !country_vol_rows.is_empty() {
                    let cv_cutoff = now - 21_600;
                    let mut cv_hist = mh_state.country_volatility_history.write();
                    for (code, pct) in country_vol_rows {
                        let series = cv_hist.entry(code).or_default();
                        series.push((now, pct));
                        series.retain(|(ts, _)| *ts >= cv_cutoff);
                        if series.len() > 72 {
                            let excess = series.len() - 72;
                            series.drain(0..excess);
                        }
                    }
                }

                let mut hist = mh_state.metric_history.write();
                hist.push(point);
                let cutoff = now - 86400;
                hist.retain(|p| p.timestamp >= cutoff);
                if hist.len() > 288 {
                    let excess = hist.len() - 288;
                    hist.drain(0..excess);
                }
            }
        });
    }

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
                    let mut recent_alerts = db_for_io.get_live_alerts(now);
                    recent_alerts.retain(stored_alert_meets_volume_threshold);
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
    info!(
        "Using {} BGP parsers and {} prefix workers",
        args.bgp_workers, args.bgp_workers
    );
    let workers = BgpWorkerPool::new(
        args.bgp_workers.into(),
        classifier.clone(),
        geo.clone(),
        tx.clone(),
        tokio::runtime::Handle::current(),
    );
    let _ = app_state.raw_input_tx.set(workers.input.clone());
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
                "[INGEST] Total: {:.1} msg/s (RIS: {:.1}, RV: {:.1}) | Total: {} | Lag: {}s | Raw queue: {}/{}",
                s_log.global_stats.get_rate_for_window(now, 10),
                s_log.ris_live_stats.get_rate_for_window(now, 10),
                s_log.routeviews_stats.get_rate_for_window(now, 10),
                s_log.global_stats.msg_count.load(Ordering::Relaxed),
                s_log.max_lag.load(Ordering::Relaxed),
                workers.input.max_capacity() - workers.input.capacity(),
                workers.input.max_capacity()
            );
        }
    });
    let s_stats = app_state.clone();
    let db_stats = db.clone();
    let c_stats = classifier.clone();
    let geo_stats = geo.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let db_c = db_stats.clone();
            let geo = geo_stats.clone();
            if let Ok((g, c, ts, mut countries)) = tokio::task::spawn_blocking(move || {
                let (g, c) = db_c.get_summary_db_stats();
                let ts = db_c.get_top_stats();
                let countries =
                    flapping_countries(&ts.active_flaps, |ip| geo.lookup_country_uncached(ip));
                (g, c, ts, countries)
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
                for country in &mut countries {
                    for network in &mut country.top_networks {
                        network.network_name = c_stats.get_as_name(network.asn).unwrap_or_default();
                    }
                }
                *s_stats.flap_summary.write() = FlapSummary {
                    countries,
                    network_count: ts.flapping_network_count,
                    leaders: new_flappiest,
                };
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

            // 2. Country volatility (10m incident window against 24h active prefix baseline)
            if tick_count.is_multiple_of(20) {
                let c_prune = c_mem_stats.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    for entry in c_prune.country_total_prefixes.iter() {
                        entry.value().write().retain(|_, ts| *ts >= total_cutoff);
                    }
                })
                .await;
            }
            let mut volatility = country_volatility(&c_mem_stats, anom_cutoff);
            {
                let baselines = s_mem_stats.country_prefix_baselines.read();
                if !baselines.is_empty() {
                    for entry in &mut volatility {
                        if let Some(&saved) = baselines.get(&entry.country_code)
                            && saved > entry.total_count
                        {
                            entry.total_count = saved;
                            entry.percentage =
                                (entry.event_count as f32 / saved as f32 * 100.0).min(100.0);
                        }
                    }
                    volatility.sort_by(|a, b| {
                        b.percentage
                            .total_cmp(&a.percentage)
                            .then_with(|| b.event_count.cmp(&a.event_count))
                            .then_with(|| a.country_code.cmp(&b.country_code))
                    });
                }
            }
            // Seed an initial point shortly after startup so sparklines draw immediately
            // rather than waiting for the first 5-minute snapshot tick.
            if tick_count == 2 && !volatility.is_empty() {
                let mut cv_hist = s_mem_stats.country_volatility_history.write();
                for entry in &volatility {
                    let series = cv_hist.entry(entry.country_code.clone()).or_default();
                    if series.is_empty() {
                        series.push((now, entry.percentage));
                    }
                }
            }
            {
                let cv_hist = s_mem_stats.country_volatility_history.read();
                for entry in volatility.iter_mut().take(30) {
                    let mut pts: Vec<f32> = cv_hist
                        .get(&entry.country_code)
                        .map(|series| series.iter().map(|(_, p)| *p).collect())
                        .unwrap_or_default();
                    pts.push(entry.percentage);
                    entry.history_pct = pts;
                }
            }
            *s_mem_stats.top_volatile_countries.write() = volatility;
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
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut emitted_alerts: HashMap<String, i64> = HashMap::new();
        loop {
            interval.tick().await;
            let now_tick = Utc::now().timestamp();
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
            let alerts = match tokio::task::spawn_blocking(move || {
                let mut emitted_alerts_clone = emitted_alerts_val;
                emitted_alerts_clone.retain(|_, ts| now_tick - *ts < 300);
                let mut candidates = Vec::new();
                let mut consider = |scope, class, entries: &[Arc<WindowEntry>]| {
                    if let Some(c) = alert_candidate(scope, class, entries, now_tick)
                        && !emitted_alerts_clone.contains_key(&c.alert_key)
                    {
                        candidates.push(c);
                    }
                };
                for (&(lat, lon, class), v) in &rw_cloned.by_location {
                    consider(AlertScope::Location(lat, lon), class, v);
                }
                for (&(asn, class), v) in &rw_cloned.by_asn {
                    consider(AlertScope::Asn(asn), class, v);
                }
                for ((country, class), v) in &rw_cloned.by_country {
                    let total = country_prefix_totals
                        .get(country)
                        .copied()
                        .unwrap_or_default();
                    consider(AlertScope::Country(country, total), *class, v);
                }
                for ((org, class), v) in &rw_cloned.by_organization {
                    consider(AlertScope::Organization(org), *class, v);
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
                if let Some(db) = &c_alert.state_db {
                    for alert in &alerts {
                        db.record_alert(get_alert_key(alert), alert.clone()).await;
                    }
                }
                let mut alert_subs = s_alert.alert_subscribers.write();
                for alert in alerts {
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
    });

    let db_ingest = db.clone();
    let c_ingest = classifier.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(500));
        let mut aggregate_buffer: HashMap<AggregationKey, u32> = HashMap::new();
        let mut mitigations = mitigations::MitigationWindow::default();
        let mut last_mitigation_tick = 0;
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

                    for (pending, mitigation) in batched.drain(..) {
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
                            db_ingest.record_flap(&pending.prefix, pending.asn, pending.timestamp).await;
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

                        if pending.classification_type == ClassificationType::DDoSMitigation
                            && let (Some(prefix), Some(signal)) = (pending.prefix_net, mitigation)
                        {
                            mitigations.record(pending.asn, &pending.as_name, prefix, signal, pending.timestamp, now);
                        }

                        if pending.classification_type != pending.old_classification && matches!(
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
                                pending.timestamp,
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
                    if now_tick != last_mitigation_tick {
                        last_mitigation_tick = now_tick;
                        let markers = mitigations.snapshot(now_tick);
                        *s_ingest.mitigations.write() = markers;
                    }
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
mod ingest_benchmark;
#[cfg(test)]
mod rolling_windows_test;
#[cfg(test)]
mod stats_test;

#[cfg(test)]
mod alert_helper_tests {
    use super::*;

    #[test]
    fn flap_map_groups_every_active_asn_and_keeps_unknown_locations() {
        let active = [
            (100, "192.0.2.0/24", 8, 320),
            (200, "2001:db8::/32", 7, 310),
            (300, "198.51.100.0/24", 6, 330),
            (400, "203.0.113.0/24", 5, 350),
        ]
        .map(|(asn, prefix, recent, expires_at)| db::ActiveFlap {
            asn,
            busiest_prefix: prefix.into(),
            recent,
            expires_at,
        });
        let groups = flapping_countries(&active, |ip| match ip.to_string().as_str() {
            "192.0.2.0" => Some("US".into()),
            "2001:db8::" | "198.51.100.0" => Some("DK".into()),
            _ => None,
        });
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].country_code, "DK");
        assert_eq!(groups[0].network_count, 2);
        assert_eq!(groups[0].flap_count, 13);
        assert_eq!(groups[0].top_networks.len(), 2);
        assert_eq!(groups[0].top_networks[0].asn, 200);
        assert_eq!(groups[0].top_networks[0].flap_count, 7);
        assert_eq!(groups[0].top_networks[1].asn, 300);
        assert_eq!(groups[0].expires_at, 330);
        assert_eq!(groups[1].country_code, "US");
        assert_eq!(groups[2].country_code, "");
        assert_eq!(groups.iter().map(|g| g.network_count).sum::<u32>(), 4);
    }

    #[test]
    fn flap_map_caps_network_rows_without_capping_totals() {
        let active: Vec<_> = (1..=7)
            .map(|asn| db::ActiveFlap {
                asn,
                busiest_prefix: "192.0.2.0/24".into(),
                recent: 12 - asn,
                expires_at: 300 + i64::from(asn),
            })
            .collect();
        let groups = flapping_countries(&active, |_| Some("DK".into()));
        let country = &groups[0];
        assert_eq!(country.network_count, 7);
        assert_eq!(country.flap_count, 56);
        assert_eq!(country.expires_at, 307);
        assert_eq!(country.top_networks.len(), 3);
        assert_eq!(country.top_networks[2].asn, 3);
    }

    #[test]
    fn country_volatility_includes_quiet_and_small_countries_beyond_the_top_40() {
        let classifier = Classifier::new(64, None, None);
        for code in (0..41)
            .map(|i| i.to_string())
            .chain(["DK".into(), "US".into()])
        {
            classifier.country_total_prefixes.insert(
                code,
                RwLock::new(HashMap::from([("a".into(), 100), ("b".into(), 100)])),
            );
        }
        classifier.country_anomalous_prefixes.insert(
            "DK".into(),
            RwLock::new(HashMap::from([("a".into(), 99), ("b".into(), 100)])),
        );
        classifier
            .country_total_prefixes
            .insert("GB".into(), RwLock::default());

        let rows = country_volatility(&classifier, 100);
        assert_eq!(rows.len(), 43);
        assert_eq!(rows[0].country_code, "DK");
        assert_eq!(rows[0].event_count, 1);
        assert_eq!(rows[0].total_count, 2);
        assert_eq!(rows[0].percentage, 50.0);
        assert!(rows[1..].iter().all(|c| c.percentage == 0.0));
        assert!(
            country_volatility(&classifier, 101)
                .iter()
                .all(|c| c.event_count == 0)
        );
    }

    #[test]
    fn routeviews_collectors_keep_separate_sessions() {
        // OpenBMP header, BMP Route Monitoring header and a BGP UPDATE
        // withdrawing 192.0.2.0/24, with the same peer at both collectors.
        let update = |group: &[u8]| {
            let mut raw = b"OBMP".to_vec();
            raw.extend([1, 7]);
            raw.extend(((78 + group.len()) as u16).to_be_bytes());
            raw.extend(75_u32.to_be_bytes());
            raw.extend([0x80, 12]);
            raw.extend(1_700_000_001_u32.to_be_bytes());
            raw.extend([0; 4 + 16 + 2 + 16]);
            raw.extend([192, 0, 2, 10]);
            raw.extend([0; 12]);
            raw.extend((group.len() as u16).to_be_bytes());
            raw.extend(group);
            raw.extend(1_u32.to_be_bytes());
            raw.extend([3, 0, 0, 0, 75, 0]);
            raw.extend([0; 2 + 8 + 12]);
            raw.extend([192, 0, 2, 1]);
            raw.extend(100_u32.to_be_bytes());
            raw.extend([192, 0, 2, 1]);
            raw.extend(1_700_000_000_u32.to_be_bytes());
            raw.extend([0; 4]);
            raw.extend([255; 16]);
            raw.extend([0, 27, 2, 0, 4, 24, 192, 0, 2, 0, 0]);
            RawWorkItem::RouteViews(raw)
        };
        let mut batches = [vec![], vec![]];
        decode_update(update(b"rv1"), &mut batches).unwrap();
        decode_update(update(b"rv2"), &mut batches).unwrap();
        let batch = batches.iter().find(|b| !b.is_empty()).unwrap();
        assert_eq!(batch.len(), 2);
        assert!(batch[0].ctx.is_withdrawal);
        assert_eq!(batch[0].ctx.now, 1_700_000_000);
        assert_ne!(batch[0].ctx.host, batch[1].ctx.host);
        assert_ne!(batch[0].ctx.session_key, batch[1].ctx.session_key);
    }

    #[tokio::test]
    async fn ordered_ris_updates_preserve_collectors_and_source_time() {
        let (tx, mut rx) = mpsc::channel(128);
        let workers = BgpWorkerPool::new(
            2,
            Arc::new(Classifier::new(128, None, None)),
            Arc::new(Geolocation::new(vec![])),
            tx,
            tokio::runtime::Handle::current(),
        );
        let start = 1_700_000_000;
        // Two collectors, same peer address. Supply the older observation second.
        // A batch with no observations must still advance every FIFO.
        for _ in 0..128 {
            workers.submit(RawWorkItem::RisLive("{}".into())).await;
        }
        for step in 0..=158 {
            for (host, offset) in [("rrc01", 1), ("rrc02.ripe.net", 0)] {
                let mut data = json!({
                    "host":host,"peer":"192.0.2.1","peer_asn":"100","type":"UPDATE",
                    "timestamp":start + step*5 + offset, "id":format!("{host}-{step}")
                });
                if step % 2 == 0 {
                    data["path"] = json!([100]);
                    data["announcements"] =
                        json!([{"next_hop":"192.0.2.1","prefixes":["2.2.2.0/24"]}]);
                } else {
                    data["withdrawals"] = json!(["2.2.2.0/24"]);
                }
                let message = json!({"type":"ris_message","data":data}).to_string();
                workers.submit(RawWorkItem::RisLive(message.into())).await;
            }
        }
        drop(workers);
        let mut counted = Vec::new();
        let mut received = 0;
        while let Some((event, _)) = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("ordered worker stalled")
        {
            received += 1;
            if event.num_flaps > 0 {
                assert_eq!(event.asn, 100);
                assert_eq!(event.classification_type, ClassificationType::Flap);
                counted.push(event.timestamp);
            }
        }
        assert_eq!(received, 318);
        assert_eq!(
            counted,
            (3..=79).map(|i| start + 10 * i + 1).collect::<Vec<_>>()
        );
    }

    #[test]
    fn test_alert_windows_across_minute_boundary() {
        let now = 1206;
        let mut rw = RollingWindows::default();
        let class = ClassificationType::Outage;
        let add = |rw: &mut RollingWindows, prefix: &str, age| {
            rw.add_event(
                1.0,
                2.0,
                100,
                "test".into(),
                None,
                None,
                None,
                class,
                now - age,
                prefix.into(),
            );
        };
        let candidate = |rw: &RollingWindows| {
            alert_candidate(AlertScope::Asn(100), class, &rw.by_asn[&(100, class)], now)
        };
        add(&mut rw, "10.0.0.0/8", 301);
        add(&mut rw, "10.0.0.0/8", 0);
        add(&mut rw, "10.0.0.0/16", 61);
        add(&mut rw, "10.1.0.0/20", 60);
        // Baseline has 2 prefixes in prior minutes (mean = 0.5, ceil = 1), so 1 current prefix does not spike
        add(&mut rw, "10.1.0.0/20", 10);
        assert!(candidate(&rw).is_none());
        // A 2nd current-minute prefix exceeds the baseline and triggers a ByAsn outage alert
        add(&mut rw, "10.2.0.0/24", 41);
        let alert_small = candidate(&rw).unwrap().alert;
        assert_eq!(alert_small.events_count, 2);
        assert_eq!(alert_small.impacted_ipv4_ips, 4352);
        add(&mut rw, "10.3.0.0/20", 7);
        let alert = candidate(&rw).unwrap().alert;
        assert_eq!(alert.events_count, 3);
        assert_eq!(alert.impacted_ipv4_ips, 8448);
        assert_eq!(alert.delta, 2);
        assert!(alert.anomaly_score > 0.0);
        assert_eq!(alert.sample_events.len(), 3);
        assert!(alert.sample_events.iter().all(|e| e.start_time > now - 60));
        for age in [61, 121, 181, 241] {
            for i in 1..=3 {
                add(&mut rw, &format!("10.{i}.0.0/20"), age);
            }
        }
        assert!(candidate(&rw).is_none(), "steady traffic must not spike");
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
    fn test_blackhole_tags_strict_rfc7999_and_host_routes() {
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
        assert_eq!(blackhole_tags(Some(&rfc7999), v4_21), None);
        assert_eq!(
            blackhole_tags(Some(&rfc7999), v4_24),
            Some(BlackholeTags::Standard)
        );
        assert_eq!(
            blackhole_tags(Some(&rfc7999), v4_32),
            Some(BlackholeTags::Standard)
        );
        assert_eq!(blackhole_tags(Some(&rfc7999), v6_32), None);
        assert_eq!(
            blackhole_tags(Some(&rfc7999), v6_48),
            Some(BlackholeTags::Standard)
        );
        assert_eq!(
            blackhole_tags(Some(&rfc7999), v6_128),
            Some(BlackholeTags::Standard)
        );

        // Non-RFC7999 provider ASN:666 only allowed on host routes (/32 v4, /128 v6)
        assert_eq!(blackhole_tags(Some(&provider_666), v4_24), None);
        assert_eq!(
            blackhole_tags(Some(&provider_666), v4_32),
            Some(BlackholeTags::Other)
        );
        assert_eq!(blackhole_tags(Some(&provider_666), v6_48), None);
        assert_eq!(
            blackhole_tags(Some(&provider_666), v6_128),
            Some(BlackholeTags::Other)
        );

        let mut mixed = [rfc7999, provider_666].concat();
        assert_eq!(
            blackhole_tags(Some(&mixed), v4_32),
            Some(BlackholeTags::Both)
        );
        mixed.reverse();
        assert_eq!(
            blackhole_tags(Some(&mixed), v6_128),
            Some(BlackholeTags::Both)
        );
        assert_eq!(
            blackhole_tags(Some(&mixed), v4_24),
            Some(BlackholeTags::Standard)
        );

        // Large communities ending in :666 never match
        assert_eq!(blackhole_tags(Some(&large_666), v4_32), None);
        assert_eq!(blackhole_tags(Some(&large_666), v6_128), None);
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
            raw_input_tx: std::sync::OnceLock::new(),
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
            flap_summary: RwLock::default(),
            mitigations: RwLock::default(),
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
            cisa_cache: Arc::default(),
            seizure_cache: Arc::new(RwLock::new(Vec::new())),
            dns_seizure_cache: Arc::new(RwLock::new(dns_seizures::DnsSeizureSnapshot::default())),
            latency_cache: Arc::default(),
            cloudflare_cache: Arc::new(RwLock::new(cloudflare::CloudflareCache {
                outages: Vec::new(),
                configured: true,
                updated_at: 1_700_000_000,
                last_error_at: 0,
            })),
            city_ips: city_ips::CityIpsCache::new(),
            activity_ring: RwLock::new(RollingActivityRing::new()),
            metric_history: RwLock::new(Vec::new()),
            country_volatility_history: RwLock::new(HashMap::new()),
            country_prefix_baselines: RwLock::new(HashMap::new()),
        });
        let classifier = Arc::new(Classifier::new(16, None, None));
        (state, classifier)
    }

    #[tokio::test]
    async fn test_connect_unary_streaming_and_cors() {
        let (state, classifier) = make_test_state();
        state.flap_summary.write().network_count = Some(8);
        state
            .flap_summary
            .write()
            .countries
            .push(livemap_proto::FlappingCountry {
                country_code: "DK".into(),
                network_count: 8,
                top_networks: vec![livemap_proto::FlappingNetwork {
                    asn: 64496,
                    network_name: "Metro Transit".into(),
                    flap_count: 42,
                    ..Default::default()
                }],
                ..Default::default()
            });
        state.cisa_cache.write().vulnerabilities = vec![
            livemap_proto::KnownExploitedVulnerability {
                cve_id: "CVE-A".into(),
                date_added: Utc::now().date_naive().to_string(),
                ..Default::default()
            },
            livemap_proto::KnownExploitedVulnerability {
                cve_id: "CVE-B".into(),
                date_added: "2001-01-01".into(),
                ..Default::default()
            },
        ];
        let now = Utc::now().timestamp();
        let mut mitigations = mitigations::MitigationWindow::default();
        mitigations.record(
            64496,
            "Example",
            "192.0.2.1/32".parse().unwrap(),
            MitigationSignal {
                tags: BlackholeTags::Standard,
                country: Some(*b"DK"),
                location: Some((30.0, 40.0)),
            },
            now,
            now,
        );
        *state.mitigations.write() = mitigations.snapshot(now);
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
        let catalog = client
            .get_recent_vulnerabilities(livemap_proto::GetRecentVulnerabilitiesRequest::default())
            .await
            .expect("GetRecentVulnerabilities over Connect")
            .into_owned();
        assert_eq!(catalog.vulnerabilities.len(), 1);
        assert_eq!(catalog.vulnerabilities[0].cve_id, "CVE-A");
        let seizures_resp = client
            .get_seizures(livemap_proto::GetSeizuresRequest::default())
            .await
            .expect("GetSeizures over Connect")
            .into_owned();
        assert!(seizures_resp.seizures.is_empty());
        let summary = client
            .get_summary(GetSummaryRequest::default())
            .await
            .expect("GetSummary over Connect")
            .into_owned();
        assert_eq!(summary.asn_count, 42);
        assert_eq!(summary.flapping_network_count, Some(8));
        assert_eq!(summary.flapping_min_count, 5);
        assert_eq!(summary.flapping_half_hour_min_count, 30);
        assert_eq!(summary.flapping_countries[0].country_code, "DK");
        assert_eq!(summary.flapping_countries[0].network_count, 8);
        assert_eq!(
            summary.flapping_countries[0].top_networks[0].network_name,
            "Metro Transit"
        );
        assert_eq!(summary.mitigations.len(), 1);
        assert_eq!(summary.mitigation_countries[0].country_code, "DK");
        assert_eq!(summary.mitigation_countries[0].asns, [64496]);
        assert_eq!(summary.mitigation_prefix_count, Some(1));
        let breakdown = summary.mitigation_breakdown.as_option().unwrap();
        assert_eq!(breakdown.standard_only, 1);
        assert_eq!(breakdown.ipv4_hosts, 1);
        assert_eq!(summary.mitigations[0].largest_ipv4_prefix_length, 32);
        assert_eq!(summary.mitigations[0].asn, 64496);
        assert_eq!(summary.mitigations[0].prefix_count, 1);
        let preview = &summary.mitigations[0].recent_prefixes[0];
        assert_eq!(preview.cidr, "192.0.2.1/32");
        assert_eq!(preview.origin_count, 1);
        assert_eq!(summary.mitigations[0].expires_at, now + 300);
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
        // ASN-scoped Hijacks require >= /21 (2048 IPs) or >= 16 IPv6 prefixes;
        // Outages & Route Leaks require >= /20 (4096 IPs) or >= 16 IPv6 prefixes.
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            512,
            1
        ));
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            1_024,
            15
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            2_048,
            0
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Hijack,
            0,
            16
        ));
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Outage,
            512,
            0
        ));
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Outage,
            2_048,
            15
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::Outage,
            4_096,
            0
        ));
        assert!(!meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::RouteLeak,
            0,
            1
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByAsn,
            ClassificationType::RouteLeak,
            0,
            16
        ));

        // Stored alert read-side filter rejects pre-existing tiny alerts (512 v4 / 1 v6)
        assert!(!stored_alert_meets_volume_threshold(&Alert {
            alert_type: AlertType::ByAsn.into(),
            classification: livemap_proto::Classification::Outage.into(),
            impacted_ipv4_ips: 512,
            impacted_ipv6_prefixes: 0,
            ..Default::default()
        }));
        assert!(!stored_alert_meets_volume_threshold(&Alert {
            alert_type: AlertType::ByAsn.into(),
            classification: livemap_proto::Classification::RouteLeak.into(),
            impacted_ipv4_ips: 0,
            impacted_ipv6_prefixes: 1,
            ..Default::default()
        }));
        assert!(stored_alert_meets_volume_threshold(&Alert {
            alert_type: AlertType::ByAsn.into(),
            classification: livemap_proto::Classification::Outage.into(),
            impacted_ipv4_ips: 4_096,
            impacted_ipv6_prefixes: 0,
            ..Default::default()
        }));
        assert!(stored_alert_meets_volume_threshold(&Alert {
            alert_type: AlertType::ByCountry.into(),
            classification: livemap_proto::Classification::Outage.into(),
            impacted_ipv4_ips: 6_144,
            impacted_ipv6_prefixes: 0,
            ..Default::default()
        }));

        // Location-scoped alerts keep the higher volume thresholds so single-ASN noise stays ASN-scoped
        assert!(!meets_alert_volume_threshold(
            AlertType::ByLocation,
            ClassificationType::Hijack,
            1024,
            15
        ));
        assert!(meets_alert_volume_threshold(
            AlertType::ByLocation,
            ClassificationType::Hijack,
            0,
            16
        ));
        assert!(!meets_alert_volume_threshold(
            AlertType::ByLocation,
            ClassificationType::Outage,
            4_096,
            63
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
