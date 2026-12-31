#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Redirect};
use axum::routing::get;
use buffa::{EnumValue, MessageField};
use chrono::{Timelike, Utc};
use clap::{Parser, Subcommand};
use connectrpc::websocket::WebSocketConfig;
use connectrpc::{
    ConnectError, ConnectRpcService, InboundStream, RequestContext, Response as ServiceResponse,
    ServiceRequest, ServiceResult, ServiceStream,
};
use futures::StreamExt;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::broadcast;
use tokio_stream::wrappers::ReceiverStream;
use tower_http::cors::{AllowOrigin, CorsLayer};

pub mod audio;
pub mod cdp_capture;
pub mod chat;
pub mod db;
pub mod digest;
pub mod oauth;
pub mod pipeline;
pub mod platform_api;
pub mod polls;
pub mod r2_snapshot;
pub mod sysmon;
pub mod timelapse;

pub mod coordinator {
    pub use crate::{
        audio, cdp_capture, chat, db, digest, oauth, pipeline, platform_api, polls, sysmon,
        timelapse,
    };
}

#[allow(clippy::wrong_self_convention)]
mod proto {
    connectrpc::include_generated!();
}
include!(concat!(env!("OUT_DIR"), "/dashboard_assets.rs"));
include!(concat!(env!("OUT_DIR"), "/viewer_assets.rs"));

use crate::proto::coordinator::v1::{
    Ack, ActivePollState as ProtoActivePollState, AudioCommand, AudioState, BrowserSessionStatus,
    CaptureEngine, CaptureMode, ChatMessage, ChatNotifyConfig as ProtoChatNotifyConfig,
    CollectorHealth as ProtoCollectorHealth, ConfiguredOutput as ProtoConfiguredOutput,
    CoordinatorService as CoordinatorTrait, CoordinatorServiceExt, CoordinatorStatus, DailyPost,
    DailyScheduleConfig as ProtoDailyScheduleConfig, DashboardClientMessage, DashboardEvent,
    DashboardSnapshot, DiscoverChannelResponse, DualPreviewMeta as ProtoDualPreviewMeta, Empty,
    EventLogEntry, GenerateDailyPostRequest, GetChatHistoryRequest, GetChatHistoryResponse,
    GetEventLogRequest, GetEventLogResponse, GetRecentDailyPostsResponse,
    GuestFeedConfig as ProtoGuestFeedConfig, GuestPublishMessage, GuestSignal as ProtoGuestSignal,
    NetworkConfig, OutputActionRequest, OutputIdRequest, OutputPlatform, OutputState, OutputStatus,
    OverlayMessageConfig, OverlayPosition, PipConfig, PipPosition, PlatformAccountRequest,
    PollActionRequest, PollConfig as ProtoPollConfig, PollOptionState as ProtoPollOptionState,
    PreviewMeta as ProtoPreviewMeta, QueueMetric as ProtoQueueMetric,
    ResourceSlice as ProtoResourceSlice, SaveOutputRequest, StreamKeysStatus, StreamMetadataConfig,
    SystemStatus, TimelapseScheduleConfig as ProtoTimelapseScheduleConfig,
    TimelapseStatus as ProtoTimelapseStatus, TitleScheduleRule, TrackInfo,
    TriggerDailyUploadRequest, UpdateCaptureConfigRequest, UpdateNetworkConfigRequest,
    UpdateOutputKeyRequest, UpdateOutputResponse, UpdateOutputVisibilityRequest,
    UpdateOutputVisibilityResponse, UpdateStreamKeysRequest, ViewCommand, ViewState,
    ViewerClientMessage, ViewerCommand, ViewerHello, ViewerSessionInfo as ProtoViewerSessionInfo,
    ViewerTelemetry, dashboard_client_message, dashboard_event, guest_publish_message,
    viewer_client_message,
};

const FILE_DESCRIPTOR_SET: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/livemap_descriptor.bin"));

#[derive(Parser, Debug)]
#[command(
    name = "livemap-coordinator",
    about = "Broadcast coordinator, streaming pipeline controller, audio crossfade mixer, and web dashboard for livemap.kmcd.dev"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,

    /// Listen address for ConnectRPC command/control + embedded dashboard
    #[arg(short, long, default_value = "0.0.0.0:50052")]
    listen: String,

    /// Collector ConnectRPC endpoint URL
    #[arg(long, default_value = "http://127.0.0.1:50051")]
    collector_url: String,

    /// Optional custom Viewer URL override (defaults to the built-in viewer hosted at <public_url>/viewer/)
    #[arg(long)]
    viewer_url: Option<String>,

    /// Public coordinator URL passed to the viewer for C2 connection
    #[arg(long, default_value = "http://127.0.0.1:50052")]
    public_url: String,

    /// Optional external hostname or public origin URL for remote access and OAuth callbacks (or set LIVEMAP_HOSTNAME)
    #[arg(long)]
    hostname: Option<String>,

    /// SQLite database path for coordinator persistence
    #[arg(long, default_value = "db/coordinator.db")]
    db_path: PathBuf,

    /// Directory containing rendered soundtrack MP3s
    #[arg(long, default_value = "music/out")]
    music_dir: PathBuf,

    /// Directory containing Csound .csd track sources for metadata
    #[arg(long, default_value = "music/tracks")]
    csd_dir: PathBuf,

    /// Local MediaMTX RTMP relay base URL
    #[arg(long, default_value = "rtmp://127.0.0.1:1935")]
    mediamtx_url: String,

    /// Capture engine: auto | chrome-ffmpeg | wayland-dmabuf | gstreamer-wpe | cage-chromium | macos-sck-vt | fake
    #[arg(long, default_value = "auto")]
    capture_engine: String,

    /// Capture mode: browser | fake
    #[arg(long, default_value = "browser")]
    capture_mode: String,

    /// Detached media worker (livemap-streamer) control URL, or "in-process" to disable
    #[arg(long, default_value = "http://127.0.0.1:50053")]
    streamer_url: String,

    /// CORS allowed origin (default "*")
    #[arg(long, default_value = "*")]
    cors_origin: String,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Run the coordinator daemon and dashboard server (default)
    Serve,
    /// Generate (and optionally publish) a smart daily event digest for YouTube & Twitch
    DailyPost {
        #[arg(long)]
        dry_run: bool,
        #[arg(long)]
        publish: bool,
    },
    /// Build a public R2 summary snapshot once (write to file, stdout, or upload to R2)
    R2Snapshot {
        /// Optional local file path to write the JSON snapshot to
        #[arg(long)]
        out: Option<PathBuf>,
        /// Upload the generated snapshot to Cloudflare R2 using R2_* env vars
        #[arg(long)]
        upload: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ViewSettings {
    active_slide: String,
    auto_cycle: bool,
    map_lens: String,
    clean_mode: bool,
    vertical_mode: bool,
    show_track_overlay: bool,
    #[serde(default)]
    disabled_slides: Vec<String>,
}

impl Default for ViewSettings {
    fn default() -> Self {
        Self {
            active_slide: String::new(),
            auto_cycle: true,
            map_lens: "auto".to_string(),
            clean_mode: false,
            vertical_mode: false,
            show_track_overlay: true,
            disabled_slides: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct OverlaySettings {
    visible: bool,
    title: String,
    body: String,
    position: String,
    expires_at: i64,
    accent_color: String,
    #[serde(default = "default_overlay_x_pct")]
    x_pct: f32,
    #[serde(default = "default_overlay_y_pct")]
    y_pct: f32,
}

fn default_overlay_x_pct() -> f32 {
    50.0
}

fn default_overlay_y_pct() -> f32 {
    75.0
}

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            visible: false,
            title: String::new(),
            body: String::new(),
            position: "above_deck".to_string(),
            expires_at: 0,
            accent_color: "#5fd4ff".to_string(),
            x_pct: 50.0,
            y_pct: 75.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CollectorHealth {
    pub url: String,
    pub reachable: bool,
    pub loading_historical: bool,
    pub latency_ms: u32,
    pub messages_per_second: f64,
    pub ipv4_prefix_count: u32,
    pub ipv6_prefix_count: u32,
    pub asn_count: u32,
    pub max_lag_seconds: u32,
    pub last_checked_at: i64,
    pub last_ok_at: i64,
    pub last_error: String,
}

struct CoordinatorState {
    db: db::CoordinatorDb,
    sysmon: sysmon::SystemMonitor,
    dashboard_clients: Arc<std::sync::atomic::AtomicUsize>,
    audio: Arc<audio::AudioEngine>,
    streams: Arc<pipeline::StreamManager>,
    chat: Arc<chat::ChatHub>,
    platform_sync: Arc<platform_api::PlatformSync>,
    oauth: Arc<oauth::OAuthManager>,
    collector_url: String,
    collector_proxy: reqwest::Client,
    streamer_url: String,
    public_url: String,
    public_hostname: RwLock<String>,
    collector_health: Arc<RwLock<CollectorHealth>>,
    collector_queues: Arc<RwLock<Vec<pipeline::QueueMetric>>>,
    view: RwLock<ViewSettings>,
    overlay: RwLock<OverlaySettings>,
    vertical_overlay: RwLock<OverlaySettings>,
    daily_schedule: RwLock<digest::DailyScheduleConfig>,
    timelapse: Arc<timelapse::TimelapseManager>,
    polls: Arc<polls::PollManager>,
    guest: Arc<GuestHub>,
    viewer_cmd_tx: broadcast::Sender<ViewerCommand>,
}

impl CoordinatorState {
    fn build_viewer_command(&self, reload: bool) -> ViewerCommand {
        let view = self.view.read().clone();
        let overlay = self.overlay.read().clone();
        let vertical_overlay = self.vertical_overlay.read().clone();
        let audio = self.audio.snapshot();
        let track = audio.current_track().map(track_to_proto);
        let active_poll = self.polls.snapshot();

        ViewerCommand {
            timestamp: Utc::now().timestamp(),
            view: MessageField::some(view_to_proto(&view)),
            overlay: MessageField::some(overlay_to_proto(&overlay, "normal")),
            vertical_overlay: MessageField::some(overlay_to_proto(&vertical_overlay, "vertical")),
            current_track: MessageField::from(track),
            audio_playing: audio.playing,
            reload,
            active_poll: MessageField::some(active_poll_to_proto(&active_poll)),
            guest_feed: MessageField::some(self.guest.snapshot_proto()),
            ..Default::default()
        }
    }

    fn broadcast_viewer_update(&self, reload: bool) {
        let _ = self.viewer_cmd_tx.send(self.build_viewer_command(reload));
    }

    fn build_status(&self) -> CoordinatorStatus {
        let sys = self.sysmon.sample();
        let collector = self.collector_health.read().clone();
        let audio = self.audio.snapshot();
        let view = self.view.read().clone();
        let overlay = self.overlay.read().clone();
        let vertical_overlay = self.vertical_overlay.read().clone();
        let pip = self.streams.pip_config();
        let meta = self.platform_sync.get_metadata();
        let browser = self.streams.browser_status();
        let keys = self.db.get_keys_summary();
        let daily_schedule = self.daily_schedule.read().clone();
        let timelapse_schedule = self.timelapse.schedule();
        let timelapse_status = self.timelapse.status();
        let preview = self.streams.preview_meta();
        let previews = self.streams.dual_preview_meta();
        let public_hostname = self.public_hostname.read().clone();
        let public_origin = normalize_public_origin(&public_hostname).unwrap_or_default();
        let viewer_counts = self.platform_sync.get_viewer_counts();
        let platform_health = self.platform_sync.get_platform_health();
        let now_unix = Utc::now().timestamp();
        let outputs = self
            .streams
            .list_outputs()
            .into_iter()
            .map(|mut o| {
                if o.state == pipeline::RunState::Running {
                    o.viewer_count = viewer_counts.get(&o.id).copied().unwrap_or(0);
                    if let Some(h) = platform_health.get(&o.id) {
                        let uptime_sec = now_unix.saturating_sub(o.started_at);
                        // Allow a 45s ingest warm-up grace window before flagging "preparing" / "no_data".
                        if matches!(h.status.as_str(), "preparing" | "no_data") && uptime_sec < 45 {
                            o.platform_status = "starting".to_string();
                            o.platform_health = String::new();
                        } else {
                            o.platform_status = h.status.clone();
                            o.platform_health = h.detail.clone();
                        }
                    }
                } else {
                    o.viewer_count = 0;
                    o.platform_status.clear();
                    o.platform_health.clear();
                }
                output_to_proto(o)
            })
            .collect();
        let configured_outputs = self
            .streams
            .list_configured_outputs()
            .into_iter()
            .map(configured_output_to_proto)
            .collect();

        let mut queues: Vec<ProtoQueueMetric> = Vec::new();
        for q in self.collector_queues.read().iter() {
            queues.push(queue_to_proto(q));
        }
        for q in self.streams.streamer_queues() {
            queues.push(queue_to_proto(&q));
        }
        queues.push(ProtoQueueMetric {
            id: "viewer_cmd_broadcast".into(),
            label: "Viewer Cmd Broadcast".into(),
            group: "coordinator".into(),
            current: self.viewer_cmd_tx.len() as u64,
            capacity: 64,
            unit: "items".into(),
            ..Default::default()
        });
        queues.push(ProtoQueueMetric {
            id: "chat_broadcast".into(),
            label: "Chat Broadcast".into(),
            group: "coordinator".into(),
            current: self.chat.broadcast_queue_len(),
            capacity: self.chat.broadcast_queue_capacity(),
            unit: "items".into(),
            ..Default::default()
        });

        CoordinatorStatus {
            timestamp: Utc::now().timestamp(),
            system: MessageField::some(SystemStatus {
                cpu_percent: sys.cpu_percent,
                memory_used_bytes: sys.memory_used_bytes,
                memory_total_bytes: sys.memory_total_bytes,
                gpu_percent: sys.gpu_percent,
                gpu_temp_c: sys.gpu_temp_c,
                gpu_vram_used_bytes: sys.gpu_vram_used_bytes,
                gpu_vram_total_bytes: sys.gpu_vram_total_bytes,
                gpu_name: sys.gpu_name,
                hostname: sys.hostname,
                os: sys.os,
                uptime_seconds: sys.uptime_seconds,
                disk_used_bytes: sys.disk_used_bytes,
                disk_total_bytes: sys.disk_total_bytes,
                cpu_breakdown: sys
                    .cpu_breakdown
                    .into_iter()
                    .map(|s| ProtoResourceSlice {
                        id: s.id,
                        label: s.label,
                        percent: s.percent,
                        ..Default::default()
                    })
                    .collect(),
                gpu_breakdown: sys
                    .gpu_breakdown
                    .into_iter()
                    .map(|s| ProtoResourceSlice {
                        id: s.id,
                        label: s.label,
                        percent: s.percent,
                        ..Default::default()
                    })
                    .collect(),
                memory_breakdown: sys
                    .memory_breakdown
                    .into_iter()
                    .map(|s| ProtoResourceSlice {
                        id: s.id,
                        label: s.label,
                        percent: s.percent,
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            }),
            outputs,
            audio: MessageField::some(audio_to_proto(&audio)),
            view: MessageField::some(view_to_proto(&view)),
            overlay: MessageField::some(overlay_to_proto(&overlay, "normal")),
            vertical_overlay: MessageField::some(overlay_to_proto(&vertical_overlay, "vertical")),
            pip: MessageField::some(pip_to_proto(&pip)),
            metadata: MessageField::some(metadata_to_proto(&meta)),
            browser: MessageField::some(browser_to_proto(&browser)),
            keys: MessageField::some(keys_to_proto(&keys)),
            collector: MessageField::some(collector_to_proto(&collector)),
            configured_outputs,
            daily_schedule: MessageField::some(daily_schedule_to_proto(&daily_schedule)),
            timelapse_schedule: MessageField::some(timelapse_schedule_to_proto(
                &timelapse_schedule,
            )),
            timelapse_status: MessageField::some(timelapse_status_to_proto(&timelapse_status)),
            preview: MessageField::some(preview_to_proto(&preview)),
            previews: MessageField::some(dual_preview_to_proto(&previews)),
            public_hostname,
            public_origin,
            queues,
            poll_config: MessageField::some(poll_config_to_proto(&self.polls.settings())),
            active_poll: MessageField::some(active_poll_to_proto(&self.polls.snapshot())),
            chat_notify: {
                let (cfg, token_set) = self.chat.notify_settings();
                MessageField::some(chat_notify_to_proto(&cfg, token_set))
            },
            guest_feed: MessageField::some(self.guest.snapshot_proto()),
            ..Default::default()
        }
    }
}

struct CoordinatorRpcImpl {
    state: Arc<CoordinatorState>,
}

#[allow(refining_impl_trait)]
impl CoordinatorTrait for CoordinatorRpcImpl {
    async fn get_status(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<CoordinatorStatus> {
        Ok(ServiceResponse::new(self.state.build_status()))
    }

    async fn stream_status(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<ServiceStream<CoordinatorStatus>> {
        let state = self.state.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(16);
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(2));
            loop {
                ticker.tick().await;
                if tx.send(Ok(state.build_status())).await.is_err() {
                    break;
                }
            }
        });
        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn dashboard_channel(
        &self,
        _ctx: RequestContext,
        mut requests: InboundStream<DashboardClientMessage>,
    ) -> ServiceResult<ServiceStream<DashboardEvent>> {
        let state = self.state.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(64);
        tokio::spawn(async move {
            struct ClientGuard(Arc<std::sync::atomic::AtomicUsize>);
            impl Drop for ClientGuard {
                fn drop(&mut self) {
                    self.0.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
            state
                .dashboard_clients
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let _client_guard = ClientGuard(state.dashboard_clients.clone());

            let mut rx_chat = state.chat.subscribe();
            let mut rx_events = state.db.subscribe_events();
            let mut log_category = String::new();
            let mut event_limit: usize = 150;
            let mut chat_limit: usize = 100;

            let event_to_proto = |e: db::StoredEventLog| EventLogEntry {
                id: e.id,
                timestamp: e.timestamp,
                category: e.category,
                level: e.level,
                actor: e.actor,
                message: e.message,
                details_json: e.details_json,
                ..Default::default()
            };

            let build_snapshot = |st: &CoordinatorState, c_lim: usize, e_lim: usize, cat: &str| {
                let status = st.build_status();
                let chat_messages = st
                    .chat
                    .recent_messages(c_lim)
                    .into_iter()
                    .map(chat_to_proto)
                    .collect();
                let events = st
                    .db
                    .get_events(e_lim, cat)
                    .into_iter()
                    .map(event_to_proto)
                    .collect();
                DashboardEvent {
                    payload: Some(dashboard_event::Payload::Snapshot(Box::new(
                        DashboardSnapshot {
                            status: MessageField::some(status),
                            chat_messages,
                            events,
                            ..Default::default()
                        },
                    ))),
                    ..Default::default()
                }
            };

            // Give the client a brief window to send an initial Subscribe message with its
            // active log_category filter; otherwise push a default snapshot immediately.
            if let Ok(Some(Ok(msg_ref))) =
                tokio::time::timeout(std::time::Duration::from_millis(250), requests.next()).await
            {
                let msg = msg_ref.to_owned_message();
                if let Some(dashboard_client_message::Payload::Subscribe(sub)) = msg.payload {
                    if sub.chat_limit > 0 {
                        chat_limit = (sub.chat_limit as usize).clamp(1, 500);
                    }
                    if sub.event_limit > 0 {
                        event_limit = (sub.event_limit as usize).clamp(1, 500);
                    }
                    log_category = sub.log_category;
                }
            }
            if tx
                .send(Ok(build_snapshot(
                    &state,
                    chat_limit,
                    event_limit,
                    &log_category,
                )))
                .await
                .is_err()
            {
                return;
            }

            let mut status_ticker = tokio::time::interval(std::time::Duration::from_secs(1));
            status_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Skip the immediate tick since we just sent the snapshot.
            status_ticker.tick().await;

            loop {
                tokio::select! {
                    _ = tx.closed() => break,
                    _ = status_ticker.tick() => {
                        let ev = DashboardEvent {
                            payload: Some(dashboard_event::Payload::Status(Box::new(
                                state.build_status(),
                            ))),
                            ..Default::default()
                        };
                        if tx.send(Ok(ev)).await.is_err() {
                            break;
                        }
                    }
                    chat_msg = rx_chat.recv() => {
                        match chat_msg {
                            Ok(msg) => {
                                let ev = DashboardEvent {
                                    payload: Some(dashboard_event::Payload::ChatMessage(Box::new(
                                        chat_to_proto(msg),
                                    ))),
                                    ..Default::default()
                                };
                                if tx.send(Ok(ev)).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                    log_ev = rx_events.recv() => {
                        match log_ev {
                            Ok(entry) => {
                                if log_category.is_empty() || entry.category == log_category {
                                    let ev = DashboardEvent {
                                        payload: Some(dashboard_event::Payload::EventLog(Box::new(
                                            event_to_proto(entry),
                                        ))),
                                        ..Default::default()
                                    };
                                    if tx.send(Ok(ev)).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                    inbound = requests.next() => {
                        match inbound {
                            Some(Ok(msg_ref)) => {
                                let msg = msg_ref.to_owned_message();
                                match msg.payload {
                                    Some(dashboard_client_message::Payload::Subscribe(sub)) => {
                                        if sub.chat_limit > 0 {
                                            chat_limit = (sub.chat_limit as usize).clamp(1, 500);
                                        }
                                        if sub.event_limit > 0 {
                                            event_limit = (sub.event_limit as usize).clamp(1, 500);
                                        }
                                        log_category = sub.log_category;
                                        if tx
                                            .send(Ok(build_snapshot(
                                                &state,
                                                chat_limit,
                                                event_limit,
                                                &log_category,
                                            )))
                                            .await
                                            .is_err()
                                        {
                                            break;
                                        }
                                    }
                                    Some(dashboard_client_message::Payload::SetLogCategory(cat)) => {
                                        log_category = cat;
                                        let entries = state
                                            .db
                                            .get_events(event_limit, &log_category)
                                            .into_iter()
                                            .map(event_to_proto)
                                            .collect();
                                        let ev = DashboardEvent {
                                            payload: Some(dashboard_event::Payload::EventSnapshot(
                                                Box::new(GetEventLogResponse {
                                                    entries,
                                                    ..Default::default()
                                                }),
                                            )),
                                            ..Default::default()
                                        };
                                        if tx.send(Ok(ev)).await.is_err() {
                                            break;
                                        }
                                    }
                                    Some(dashboard_client_message::Payload::RequestStatus(true)) => {
                                        let ev = DashboardEvent {
                                            payload: Some(dashboard_event::Payload::Status(Box::new(
                                                state.build_status(),
                                            ))),
                                            ..Default::default()
                                        };
                                        if tx.send(Ok(ev)).await.is_err() {
                                            break;
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            Some(Err(_)) | None => break,
                        }
                    }
                }
            }
        });
        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn subscribe_viewer_commands(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ViewerHello>,
    ) -> ServiceResult<ServiceStream<ViewerCommand>> {
        let hello = req.to_owned_message();
        let is_preview = pipeline::is_preview_session(&hello.session_id, &hello.mode);
        if !is_preview {
            self.state.streams.register_viewer_hello(
                &hello.session_id,
                &hello.mode,
                &hello.build_id,
            );
            log::info!(
                "[ViewerC2] Connected viewer session={} mode={}",
                hello.session_id,
                hello.mode
            );
        }
        let initial = self.state.build_viewer_command(false);
        let mut rx_bcast = self.state.viewer_cmd_tx.subscribe();
        let (tx, rx) = tokio::sync::mpsc::channel(32);
        let streams_ref = self.state.streams.clone();
        let sid = hello.session_id.clone();
        tokio::spawn(async move {
            if tx.send(Ok(initial)).await.is_err() {
                if !is_preview {
                    streams_ref.unregister_viewer_session(&sid);
                }
                return;
            }
            loop {
                tokio::select! {
                    _ = tx.closed() => {
                        break;
                    }
                    msg = rx_bcast.recv() => {
                        match msg {
                            Ok(cmd) => {
                                if tx.send(Ok(cmd)).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }
            }
            if !is_preview {
                streams_ref.unregister_viewer_session(&sid);
            }
        });
        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn report_viewer_telemetry(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ViewerTelemetry>,
    ) -> ServiceResult<Ack> {
        let t = req.to_owned_message();
        self.state.streams.record_viewer_telemetry(
            &t.session_id,
            t.ready,
            t.fps,
            t.js_heap_used_bytes,
            &t.last_error,
        );
        Ok(ServiceResponse::new(Ack {
            ok: true,
            message: "ok".to_string(),
            ..Default::default()
        }))
    }

    async fn viewer_channel(
        &self,
        _ctx: RequestContext,
        mut requests: InboundStream<ViewerClientMessage>,
    ) -> ServiceResult<ServiceStream<ViewerCommand>> {
        let initial = self.state.build_viewer_command(false);
        let mut rx_bcast = self.state.viewer_cmd_tx.subscribe();
        let (tx, rx) = tokio::sync::mpsc::channel(32);
        let (sig_tx, mut sig_rx) = tokio::sync::mpsc::channel::<ProtoGuestSignal>(64);
        let streams_ref = self.state.streams.clone();
        let guest_ref = self.state.guest.clone();
        tokio::spawn(async move {
            if tx.send(Ok(initial)).await.is_err() {
                return;
            }
            let mut registered_sid: Option<String> = None;
            let mut is_preview = false;
            loop {
                tokio::select! {
                    _ = tx.closed() => break,
                    inbound = requests.next() => {
                        match inbound {
                            Some(Ok(msg_ref)) => {
                                let msg = msg_ref.to_owned_message();
                                match msg.payload {
                                    Some(viewer_client_message::Payload::Hello(hello)) => {
                                        is_preview = pipeline::is_preview_session(
                                            &hello.session_id,
                                            &hello.mode,
                                        );
                                        if !is_preview {
                                            streams_ref.register_viewer_hello(
                                                &hello.session_id,
                                                &hello.mode,
                                                &hello.build_id,
                                            );
                                            guest_ref.register_viewer(
                                                hello.session_id.clone(),
                                                sig_tx.clone(),
                                            );
                                            log::info!(
                                                "[ViewerC2] Connected viewer (ConnectRPC WS) session={} mode={}",
                                                hello.session_id,
                                                hello.mode
                                            );
                                            registered_sid = Some(hello.session_id);
                                        }
                                    }
                                    Some(viewer_client_message::Payload::Telemetry(t))
                                        if !is_preview =>
                                    {
                                        let sid = if t.session_id.is_empty() {
                                            registered_sid.as_deref().unwrap_or("")
                                        } else {
                                            t.session_id.as_str()
                                        };
                                        if !sid.is_empty() {
                                            streams_ref.record_viewer_telemetry(
                                                sid,
                                                t.ready,
                                                t.fps,
                                                t.js_heap_used_bytes,
                                                &t.last_error,
                                            );
                                        }
                                    }
                                    Some(viewer_client_message::Payload::GuestSignal(mut sig))
                                        if !is_preview =>
                                    {
                                        if sig.viewer_session_id.is_empty()
                                            && let Some(ref sid) = registered_sid
                                        {
                                            sig.viewer_session_id = sid.clone();
                                        }
                                        guest_ref.route_signal_to_publisher(*sig);
                                    }
                                    _ => {}
                                }
                            }
                            Some(Err(_)) | None => break,
                        }
                    }
                    Some(sig) = sig_rx.recv() => {
                        let cmd = ViewerCommand {
                            timestamp: Utc::now().timestamp(),
                            guest_signal: MessageField::some(sig),
                            ..Default::default()
                        };
                        if tx.send(Ok(cmd)).await.is_err() {
                            break;
                        }
                    }
                    msg = rx_bcast.recv() => {
                        match msg {
                            Ok(cmd) => {
                                if tx.send(Ok(cmd)).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }
            }
            if let Some(sid) = registered_sid {
                guest_ref.unregister_viewer(&sid);
                streams_ref.unregister_viewer_session(&sid);
                log::info!(
                    "[ViewerC2] Disconnected viewer (ConnectRPC WS) session={}",
                    sid
                );
            }
        });
        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn start_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputActionRequest>,
    ) -> ServiceResult<Ack> {
        let r = req.to_owned_message();
        let id = if !r.id.trim().is_empty() {
            r.id.trim().to_string()
        } else {
            let kind = proto_to_output_kind(r.platform);
            let Some(found) = self.state.streams.find_first_id_by_kind(kind) else {
                return Ok(ServiceResponse::new(Ack {
                    ok: false,
                    message: format!("No {} output configured", kind.as_str()),
                    ..Default::default()
                }));
            };
            found
        };
        ensure_output_oauth_prereqs(&self.state, &id).await;
        match self.state.streams.start_output(&id, "dashboard").await {
            Ok(msg) => {
                if let Some(cfg) = self.state.streams.get_output_config(&id)
                    && cfg.kind == pipeline::OutputKind::Youtube
                {
                    let ps = self.state.platform_sync.clone();
                    let key = self.state.streams.resolve_output_stream_key(&id);
                    tokio::spawn(async move {
                        let _ = ps
                            .sync_youtube_visibility(
                                &cfg.visibility,
                                &cfg.name,
                                key.as_deref(),
                                true,
                            )
                            .await;
                    });
                }
                Ok(ServiceResponse::new(Ack {
                    ok: true,
                    message: msg,
                    ..Default::default()
                }))
            }
            Err(err) => Ok(ServiceResponse::new(Ack {
                ok: false,
                message: err,
                ..Default::default()
            })),
        }
    }

    async fn stop_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputActionRequest>,
    ) -> ServiceResult<Ack> {
        let r = req.to_owned_message();
        if !r.id.trim().is_empty() {
            self.state
                .streams
                .stop_output(r.id.trim(), "dashboard")
                .await;
            return Ok(ServiceResponse::new(Ack {
                ok: true,
                message: "Output stopped".to_string(),
                ..Default::default()
            }));
        }
        let kind = proto_to_output_kind(r.platform);
        if let Some(id) = self.state.streams.find_first_id_by_kind(kind) {
            self.state.streams.stop_output(&id, "dashboard").await;
        }
        Ok(ServiceResponse::new(Ack {
            ok: true,
            message: format!("Stopped {}", kind.as_str()),
            ..Default::default()
        }))
    }

    async fn restart_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputActionRequest>,
    ) -> ServiceResult<Ack> {
        let r = req.to_owned_message();
        let id = if !r.id.trim().is_empty() {
            r.id.trim().to_string()
        } else {
            let kind = proto_to_output_kind(r.platform);
            let Some(found) = self.state.streams.find_first_id_by_kind(kind) else {
                return Ok(ServiceResponse::new(Ack {
                    ok: false,
                    message: format!("No {} output configured", kind.as_str()),
                    ..Default::default()
                }));
            };
            found
        };
        ensure_output_oauth_prereqs(&self.state, &id).await;
        match self.state.streams.restart_output(&id, "dashboard").await {
            Ok(msg) => Ok(ServiceResponse::new(Ack {
                ok: true,
                message: msg,
                ..Default::default()
            })),
            Err(err) => Ok(ServiceResponse::new(Ack {
                ok: false,
                message: err,
                ..Default::default()
            })),
        }
    }

    async fn end_output_broadcast(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputIdRequest>,
    ) -> ServiceResult<Ack> {
        let id = req.to_owned_message().id;
        let Some(cfg) = self.state.streams.get_output_config(&id) else {
            return Ok(ServiceResponse::new(Ack {
                ok: false,
                message: "Output not found".to_string(),
                ..Default::default()
            }));
        };
        let _ = self.state.streams.stop_output(&id, "dashboard").await;
        match cfg.kind {
            pipeline::OutputKind::Youtube => {
                let key = self.state.streams.resolve_output_stream_key(&id);
                match self
                    .state
                    .platform_sync
                    .end_youtube_broadcast_for_output(&cfg.id, &cfg.name, key.as_deref())
                    .await
                {
                    Ok(msg) => Ok(ServiceResponse::new(Ack {
                        ok: true,
                        message: msg,
                        ..Default::default()
                    })),
                    Err(err) => Ok(ServiceResponse::new(Ack {
                        ok: false,
                        message: err,
                        ..Default::default()
                    })),
                }
            }
            _ => Ok(ServiceResponse::new(Ack {
                ok: true,
                message: format!("Stopped '{}'", cfg.name),
                ..Default::default()
            })),
        }
    }

    async fn create_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, SaveOutputRequest>,
    ) -> ServiceResult<OutputStatus> {
        let body = req.to_owned_message();
        let has_manual_key = body
            .stream_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        let cfg = pipeline::ConfiguredOutput {
            id: body.id,
            name: body.name,
            kind: parse_output_kind_str(&body.kind),
            resolution: body.resolution,
            fps: if body.fps == 0 { 30 } else { body.fps },
            bitrate_kbps: body.bitrate_kbps,
            variant: if body.variant.trim().is_empty() {
                "standard".to_string()
            } else {
                body.variant
            },
            target_url: body.target_url,
            visibility: if body.visibility.trim().is_empty() {
                "public".to_string()
            } else {
                body.visibility
            },
        };
        let mut created = self
            .state
            .streams
            .add_output(cfg, body.stream_key, "dashboard");
        if !has_manual_key {
            match created.kind {
                pipeline::OutputKind::Youtube => {
                    if let Ok((_, key)) = self
                        .state
                        .platform_sync
                        .provision_youtube_stream_key(&created.id, &created.name)
                        .await
                    {
                        self.state
                            .streams
                            .update_output_key(&created.id, &key, "youtube-oauth");
                        created.key_configured = true;
                    }
                }
                pipeline::OutputKind::Twitch => {
                    if let Ok(key) = self
                        .state
                        .platform_sync
                        .fetch_twitch_stream_key(Some(&created.id), &created.name)
                        .await
                    {
                        self.state
                            .streams
                            .update_output_key(&created.id, &key, "twitch-oauth");
                        created.key_configured = true;
                    }
                }
                _ => {}
            }
        }
        Ok(ServiceResponse::new(output_to_proto(created)))
    }

    async fn update_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, SaveOutputRequest>,
    ) -> ServiceResult<UpdateOutputResponse> {
        let body = req.to_owned_message();
        let id = body.id.clone();
        let patch = pipeline::ConfiguredOutput {
            id: id.clone(),
            name: body.name,
            kind: parse_output_kind_str(&body.kind),
            resolution: body.resolution,
            fps: if body.fps == 0 { 30 } else { body.fps },
            bitrate_kbps: body.bitrate_kbps,
            variant: if body.variant.trim().is_empty() {
                "standard".to_string()
            } else {
                body.variant
            },
            target_url: body.target_url,
            visibility: if body.visibility.trim().is_empty() {
                "public".to_string()
            } else {
                body.visibility
            },
        };
        match self
            .state
            .streams
            .update_output(&id, patch, body.stream_key, "dashboard")
        {
            Some((cfg, was_running)) => {
                if cfg.kind == pipeline::OutputKind::Youtube {
                    let ps = self.state.platform_sync.clone();
                    let vis = cfg.visibility.clone();
                    let name = cfg.name.clone();
                    let key = self.state.streams.resolve_output_stream_key(&id);
                    tokio::spawn(async move {
                        let _ = ps
                            .sync_youtube_visibility(&vis, &name, key.as_deref(), false)
                            .await;
                    });
                }
                let message = if was_running {
                    format!(
                        "Saved '{}' (restart stream to apply layout/encoding changes)",
                        cfg.name
                    )
                } else {
                    format!("Saved '{}'", cfg.name)
                };
                Ok(ServiceResponse::new(UpdateOutputResponse {
                    ok: true,
                    message,
                    was_running,
                    output: MessageField::some(configured_output_to_proto(cfg)),
                    ..Default::default()
                }))
            }
            None => Ok(ServiceResponse::new(UpdateOutputResponse {
                ok: false,
                message: "Output not found".to_string(),
                ..Default::default()
            })),
        }
    }

    async fn delete_output(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputIdRequest>,
    ) -> ServiceResult<Ack> {
        let id = req.to_owned_message().id;
        let ok = self.state.streams.delete_output(&id, "dashboard").await;
        Ok(ServiceResponse::new(Ack {
            ok,
            message: if ok {
                "Output removed".to_string()
            } else {
                "Output not found".to_string()
            },
            ..Default::default()
        }))
    }

    async fn update_output_key(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, UpdateOutputKeyRequest>,
    ) -> ServiceResult<Ack> {
        let r = req.to_owned_message();
        let ok = self
            .state
            .streams
            .update_output_key(&r.id, &r.stream_key, "dashboard");
        Ok(ServiceResponse::new(Ack {
            ok,
            message: if ok {
                "Stream key updated".to_string()
            } else {
                "Output not found".to_string()
            },
            ..Default::default()
        }))
    }

    async fn provision_output_key(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OutputIdRequest>,
    ) -> ServiceResult<Ack> {
        let id = req.to_owned_message().id;
        let Some(cfg) = self.state.streams.get_output_config(&id) else {
            return Ok(ServiceResponse::new(Ack {
                ok: false,
                message: "Output not found".to_string(),
                ..Default::default()
            }));
        };
        let (ok, message) = match cfg.kind {
            pipeline::OutputKind::Youtube => match self
                .state
                .platform_sync
                .provision_youtube_stream_key(&cfg.id, &cfg.name)
                .await
            {
                Ok((sid, key)) => {
                    self.state
                        .streams
                        .update_output_key(&cfg.id, &key, "youtube-oauth");
                    (
                        true,
                        format!(
                            "Synced YouTube stream key for '{}' (stream {sid})",
                            cfg.name
                        ),
                    )
                }
                Err(err) => (false, err),
            },
            pipeline::OutputKind::Twitch => match self
                .state
                .platform_sync
                .fetch_twitch_stream_key(Some(&cfg.id), &cfg.name)
                .await
            {
                Ok(key) => {
                    self.state
                        .streams
                        .update_output_key(&cfg.id, &key, "twitch-oauth");
                    (
                        true,
                        format!("Fetched Twitch stream key via OAuth for '{}'", cfg.name),
                    )
                }
                Err(err) => (false, err),
            },
            _ => (
                false,
                "OAuth stream key management only applies to YouTube and Twitch outputs"
                    .to_string(),
            ),
        };
        Ok(ServiceResponse::new(Ack {
            ok,
            message,
            ..Default::default()
        }))
    }

    async fn update_output_visibility(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, UpdateOutputVisibilityRequest>,
    ) -> ServiceResult<UpdateOutputVisibilityResponse> {
        let r = req.to_owned_message();
        match self
            .state
            .streams
            .update_output_visibility(&r.id, &r.visibility, "dashboard")
        {
            Some((kind, name, vis)) => {
                let mut ok = true;
                let mut msg = format!("Visibility set to {vis} for {name}");
                if kind == pipeline::OutputKind::Youtube {
                    let keys = self.state.db.get_keys_summary();
                    if !keys.youtube_oauth_set && !keys.youtube_refresh_set {
                        ok = false;
                        msg = format!(
                            "Saved '{vis}' for {name} locally, but YouTube OAuth is not connected (RTMP cannot enforce privacy without OAuth)"
                        );
                    } else {
                        let key = self.state.streams.resolve_output_stream_key(&r.id);
                        if let Err(err) = self
                            .state
                            .platform_sync
                            .sync_youtube_visibility(&vis, &name, key.as_deref(), false)
                            .await
                        {
                            ok = false;
                            msg = format!(
                                "Saved '{vis}' for {name} locally, but YouTube failed: {err}"
                            );
                        }
                    }
                }
                Ok(ServiceResponse::new(UpdateOutputVisibilityResponse {
                    ok,
                    visibility: vis,
                    message: msg,
                    ..Default::default()
                }))
            }
            None => Ok(ServiceResponse::new(UpdateOutputVisibilityResponse {
                ok: false,
                visibility: String::new(),
                message: "Output not found".to_string(),
                ..Default::default()
            })),
        }
    }

    async fn update_stream_keys(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, UpdateStreamKeysRequest>,
    ) -> ServiceResult<StreamKeysStatus> {
        let r = req.to_owned_message();
        if let Some(k) = r.youtube_stream_key {
            let _ = self.state.db.set_secret("youtube_stream_key", &k);
        }
        if let Some(k) = r.twitch_stream_key {
            let _ = self.state.db.set_secret("twitch_stream_key", &k);
        }
        if let Some(k) = r.youtube_client_id {
            let _ = self.state.db.set_secret("youtube_client_id", &k);
        }
        if let Some(k) = r.youtube_client_secret {
            let _ = self.state.db.set_secret("youtube_client_secret", &k);
        }
        let yt_token_saved = if let Some(k) = r.youtube_oauth_token {
            let _ = self.state.db.set_secret("youtube_oauth_token", &k);
            let _ = self
                .state
                .db
                .set_setting_json("youtube_token_expires_at", &0i64);
            Some(k)
        } else {
            None
        };
        if let Some(k) = r.youtube_refresh_token {
            let _ = self.state.db.set_secret("youtube_refresh_token", &k);
        }
        if let Some(k) = r.twitch_client_id {
            let _ = self.state.db.set_secret("twitch_client_id", &k);
        }
        if let Some(k) = r.twitch_client_secret {
            let _ = self.state.db.set_secret("twitch_client_secret", &k);
        }
        let tw_token_saved = if let Some(k) = r.twitch_oauth_token {
            let _ = self.state.db.set_secret("twitch_oauth_token", &k);
            let _ = self
                .state
                .db
                .set_setting_json("twitch_token_expires_at", &0i64);
            Some(k)
        } else {
            None
        };
        if let Some(k) = r.twitch_refresh_token {
            let _ = self.state.db.set_secret("twitch_refresh_token", &k);
        }
        if let Some(v) = r.youtube_channel_id {
            let _ = self.state.db.set_setting_json("youtube_channel_id", &v);
        }
        if let Some(v) = r.twitch_channel {
            let _ = self.state.db.set_setting_json("twitch_channel", &v);
        }
        if let Some(v) = r.file_output_path {
            let _ = self.state.db.set_setting_json("file_output_path", &v);
        }
        if let Some(tok) = yt_token_saved.filter(|s| !s.trim().is_empty()) {
            let _ = oauth::discover_youtube_channel(
                &self.state.db,
                self.state.oauth.http(),
                tok.trim(),
            )
            .await;
        }
        if let Some(tok) = tw_token_saved.filter(|s| !s.trim().is_empty()) {
            let _ =
                oauth::discover_twitch_channel(&self.state.db, self.state.oauth.http(), tok.trim())
                    .await;
        }
        self.state.db.log_event(
            "human",
            "info",
            "dashboard",
            "Updated platform account credentials",
            &serde_json::json!({}),
        );
        Ok(ServiceResponse::new(keys_to_proto(
            &self.state.db.get_keys_summary(),
        )))
    }

    async fn get_stream_keys_status(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<StreamKeysStatus> {
        Ok(ServiceResponse::new(keys_to_proto(
            &self.state.db.get_keys_summary(),
        )))
    }

    async fn discover_platform_channel(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, PlatformAccountRequest>,
    ) -> ServiceResult<DiscoverChannelResponse> {
        let plat = req.to_owned_message().platform.to_ascii_lowercase();
        match plat.as_str() {
            "youtube" => {
                let Some(token) =
                    oauth::get_valid_youtube_token(&self.state.db, self.state.oauth.http()).await
                else {
                    return Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: false,
                        message: "No YouTube OAuth token configured yet.".to_string(),
                        ..Default::default()
                    }));
                };
                match oauth::discover_youtube_channel(
                    &self.state.db,
                    self.state.oauth.http(),
                    &token,
                )
                .await
                {
                    Ok(ch) => Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: true,
                        message: format!("Discovered YouTube channel: {} ({})", ch.title, ch.id),
                        channel_id: ch.id,
                        channel_title: ch.title,
                        channel_handle: ch.handle,
                        ..Default::default()
                    })),
                    Err(err) => Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: false,
                        message: err,
                        ..Default::default()
                    })),
                }
            }
            "twitch" => {
                let Some(token) =
                    oauth::get_valid_twitch_token(&self.state.db, self.state.oauth.http()).await
                else {
                    return Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: false,
                        message: "No Twitch OAuth token configured yet.".to_string(),
                        ..Default::default()
                    }));
                };
                match oauth::discover_twitch_channel(
                    &self.state.db,
                    self.state.oauth.http(),
                    &token,
                )
                .await
                {
                    Ok(ch) => Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: true,
                        message: format!("Discovered Twitch channel: {}", ch.handle),
                        channel_id: ch.id,
                        channel_title: ch.title,
                        channel_handle: ch.handle,
                        ..Default::default()
                    })),
                    Err(err) => Ok(ServiceResponse::new(DiscoverChannelResponse {
                        ok: false,
                        message: err,
                        ..Default::default()
                    })),
                }
            }
            _ => Ok(ServiceResponse::new(DiscoverChannelResponse {
                ok: false,
                message: format!("Unsupported platform '{plat}'"),
                ..Default::default()
            })),
        }
    }

    async fn disconnect_platform_account(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, PlatformAccountRequest>,
    ) -> ServiceResult<StreamKeysStatus> {
        match req
            .to_owned_message()
            .platform
            .to_ascii_lowercase()
            .as_str()
        {
            "youtube" => self.state.oauth.disconnect_youtube(),
            "twitch" => self.state.oauth.disconnect_twitch(),
            _ => {}
        }
        Ok(ServiceResponse::new(keys_to_proto(
            &self.state.db.get_keys_summary(),
        )))
    }

    async fn update_network_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, UpdateNetworkConfigRequest>,
    ) -> ServiceResult<NetworkConfig> {
        let cleaned = req.to_owned_message().public_hostname.trim().to_string();
        let origin = normalize_public_origin(&cleaned).unwrap_or_default();
        *self.state.public_hostname.write() = cleaned.clone();
        let _ = self.state.db.set_setting_json("public_hostname", &cleaned);
        self.state.db.log_event(
            "human",
            "info",
            "dashboard",
            &if cleaned.is_empty() {
                "Cleared public hostname (using automatic request host detection)".to_string()
            } else {
                format!("Updated public hostname to '{cleaned}' (origin: {origin})")
            },
            &serde_json::json!({ "public_hostname": cleaned, "public_origin": origin }),
        );
        Ok(ServiceResponse::new(NetworkConfig {
            ok: true,
            public_hostname: cleaned,
            public_origin: origin,
            ..Default::default()
        }))
    }

    async fn update_capture_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, UpdateCaptureConfigRequest>,
    ) -> ServiceResult<BrowserSessionStatus> {
        let r = req.to_owned_message();
        let mode = parse_capture_mode(&r.capture_mode);
        let engine = parse_capture_engine(&r.capture_engine);
        let next =
            self.state
                .streams
                .update_capture_config(mode, engine, r.viewer_url, "dashboard");
        Ok(ServiceResponse::new(browser_to_proto(&next)))
    }

    async fn restart_streamer(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<Ack> {
        match self.state.streams.restart_streamer("dashboard").await {
            Ok(msg) => Ok(ServiceResponse::new(Ack {
                ok: true,
                message: msg,
                ..Default::default()
            })),
            Err(err) => Ok(ServiceResponse::new(Ack {
                ok: false,
                message: err,
                ..Default::default()
            })),
        }
    }

    async fn capture_preview(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<ProtoDualPreviewMeta> {
        let previews = self.state.streams.capture_preview_now().await;
        Ok(ServiceResponse::new(dual_preview_to_proto(&previews)))
    }

    async fn control_audio(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, AudioCommand>,
    ) -> ServiceResult<AudioState> {
        let cmd = req.to_owned_message();
        apply_audio_action(
            &self.state,
            &cmd.action,
            cmd.volume,
            cmd.track_id,
            cmd.crossfade_ms,
        )
        .await;
        Ok(ServiceResponse::new(audio_to_proto(
            &self.state.audio.snapshot(),
        )))
    }

    async fn control_view(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ViewCommand>,
    ) -> ServiceResult<ViewState> {
        let cmd = req.to_owned_message();
        let next = {
            let mut v = self.state.view.write();
            if let Some(s) = cmd.set_slide {
                v.active_slide = s;
            }
            if let Some(ac) = cmd.auto_cycle {
                v.auto_cycle = ac;
            }
            if let Some(l) = cmd.map_lens {
                v.map_lens = l;
            }
            if let Some(cm) = cmd.clean_mode {
                v.clean_mode = cm;
            }
            if let Some(vm) = cmd.vertical_mode {
                v.vertical_mode = vm;
            }
            if let Some(st) = cmd.show_track_overlay {
                v.show_track_overlay = st;
            }
            if cmd.set_disabled_slides.unwrap_or(false) {
                let mut seen = std::collections::HashSet::new();
                v.disabled_slides = cmd
                    .disabled_slides
                    .into_iter()
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty() && seen.insert(s.clone()))
                    .collect();
            }
            v.clone()
        };
        let _ = self.state.db.set_setting_json("view_state", &next);
        self.state.db.log_event(
            "human",
            "info",
            "dashboard",
            &format!(
                "Updated view (slide={}, auto_cycle={})",
                next.active_slide, next.auto_cycle
            ),
            &serde_json::to_value(&next).unwrap_or_default(),
        );
        self.state.broadcast_viewer_update(false);
        Ok(ServiceResponse::new(view_to_proto(&next)))
    }

    async fn set_overlay_message(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, OverlayMessageConfig>,
    ) -> ServiceResult<OverlayMessageConfig> {
        let r = req.to_owned_message();
        let is_vertical = r.layout.eq_ignore_ascii_case("vertical");
        let layout_label = if is_vertical { "vertical" } else { "normal" };
        let next = OverlaySettings {
            visible: r.visible,
            title: r.title,
            body: r.body,
            position: proto_to_overlay_pos(r.position),
            expires_at: r.expires_at,
            accent_color: if r.accent_color.is_empty() {
                "#5fd4ff".to_string()
            } else {
                r.accent_color
            },
            x_pct: r.x_pct.clamp(0.0, 100.0),
            y_pct: r.y_pct.clamp(0.0, 100.0),
        };
        if is_vertical {
            *self.state.vertical_overlay.write() = next.clone();
            let _ = self
                .state
                .db
                .set_setting_json("vertical_overlay_config", &next);
        } else {
            *self.state.overlay.write() = next.clone();
            let _ = self.state.db.set_setting_json("overlay_config", &next);
        }
        self.state.db.log_event(
            "human",
            "info",
            "dashboard",
            &format!(
                "Updated {layout_label} overlay message (visible={})",
                next.visible
            ),
            &serde_json::to_value(&next).unwrap_or_default(),
        );
        self.state.broadcast_viewer_update(false);
        Ok(ServiceResponse::new(overlay_to_proto(&next, layout_label)))
    }

    async fn set_pip_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, PipConfig>,
    ) -> ServiceResult<PipConfig> {
        let r = req.to_owned_message();
        let next = self.state.streams.set_pip_config(pipeline::PipSettings {
            enabled: r.enabled,
            url: r.url,
            position: proto_to_pip_pos(r.position),
            x: r.x,
            y: r.y,
            width: if r.width == 0 { 960 } else { r.width },
            height: if r.height == 0 { 540 } else { r.height },
            opacity: if r.opacity <= 0.0 { 1.0 } else { r.opacity },
        });
        Ok(ServiceResponse::new(pip_to_proto(&next)))
    }

    async fn update_stream_metadata(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, StreamMetadataConfig>,
    ) -> ServiceResult<StreamMetadataConfig> {
        let r = req.to_owned_message();
        let next = platform_api::StreamMetadataState {
            youtube_title: r.youtube_title,
            youtube_description: r.youtube_description,
            youtube_tags: r.youtube_tags,
            twitch_title: r.twitch_title,
            twitch_category: r.twitch_category,
            twitch_tags: r.twitch_tags,
            auto_like_youtube: r.auto_like_youtube,
            title_rotation_enabled: r.title_rotation_enabled,
            title_rotation_minutes: if r.title_rotation_minutes == 0 {
                60
            } else {
                r.title_rotation_minutes
            },
            rotating_titles: r.rotating_titles,
            schedule_rules: r
                .schedule_rules
                .into_iter()
                .map(|rule| platform_api::TitleRule {
                    id: rule.id,
                    name: rule.name,
                    trigger_type: rule.trigger_type,
                    trigger_expr: rule.trigger_expr,
                    youtube_title: rule.youtube_title,
                    twitch_title: rule.twitch_title,
                    enabled: rule.enabled,
                })
                .collect(),
        };
        let saved = self
            .state
            .platform_sync
            .update_metadata(next, "dashboard")
            .await;
        Ok(ServiceResponse::new(metadata_to_proto(&saved)))
    }

    async fn trigger_browser_switchover(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<Ack> {
        self.state.broadcast_viewer_update(true);
        let msg = self.state.streams.trigger_browser_switchover("human").await;
        Ok(ServiceResponse::new(Ack {
            ok: true,
            message: msg,
            ..Default::default()
        }))
    }

    async fn get_chat_history(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, GetChatHistoryRequest>,
    ) -> ServiceResult<GetChatHistoryResponse> {
        let lim = req.to_owned_message().limit.max(50) as usize;
        let messages = self
            .state
            .chat
            .recent_messages(lim)
            .into_iter()
            .map(chat_to_proto)
            .collect();
        Ok(ServiceResponse::new(GetChatHistoryResponse {
            messages,
            ..Default::default()
        }))
    }

    async fn stream_chat(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<ServiceStream<ChatMessage>> {
        let mut rx_bcast = self.state.chat.subscribe();
        let (tx, rx) = tokio::sync::mpsc::channel(64);
        tokio::spawn(async move {
            loop {
                match rx_bcast.recv().await {
                    Ok(msg) => {
                        if tx.send(Ok(chat_to_proto(msg))).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn get_event_log(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, GetEventLogRequest>,
    ) -> ServiceResult<GetEventLogResponse> {
        let r = req.to_owned_message();
        let entries = self
            .state
            .db
            .get_events(r.limit.max(50) as usize, &r.category)
            .into_iter()
            .map(|e| EventLogEntry {
                id: e.id,
                timestamp: e.timestamp,
                category: e.category,
                level: e.level,
                actor: e.actor,
                message: e.message,
                details_json: e.details_json,
                ..Default::default()
            })
            .collect();
        Ok(ServiceResponse::new(GetEventLogResponse {
            entries,
            ..Default::default()
        }))
    }

    async fn generate_daily_post(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, GenerateDailyPostRequest>,
    ) -> ServiceResult<DailyPost> {
        let r = req.to_owned_message();
        let mut post =
            digest::generate_daily_digest(&self.state.collector_url, &self.state.db, r.dry_run)
                .await
                .map_err(|e| ConnectError::internal(e.to_string()))?;
        let outcome_json = if r.publish && !r.dry_run {
            let sched = self.state.daily_schedule.read().clone();
            let outcome = digest::publish_daily_digest(&mut post, &self.state.db, &sched).await;
            serde_json::to_string(&outcome).unwrap_or_default()
        } else {
            String::new()
        };
        Ok(ServiceResponse::new(daily_post_to_proto(
            post,
            outcome_json,
        )))
    }

    async fn get_recent_daily_posts(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<GetRecentDailyPostsResponse> {
        let posts = self
            .state
            .db
            .get_recent_daily_posts(10)
            .into_iter()
            .map(|p| daily_post_to_proto(p, String::new()))
            .collect();
        Ok(ServiceResponse::new(GetRecentDailyPostsResponse {
            posts,
            ..Default::default()
        }))
    }

    async fn update_daily_schedule(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ProtoDailyScheduleConfig>,
    ) -> ServiceResult<ProtoDailyScheduleConfig> {
        let r = req.to_owned_message();
        let cfg = digest::DailyScheduleConfig {
            publishing_enabled: r.publishing_enabled,
            auto_publish: r.auto_publish,
            publish_hour_utc: (r.publish_hour_utc % 24) as u8,
            publish_youtube: r.publish_youtube,
            publish_twitch: r.publish_twitch,
            webhook_url: r.webhook_url,
        };
        *self.state.daily_schedule.write() = cfg.clone();
        let _ = self.state.db.set_setting_json("daily_schedule", &cfg);
        self.state.db.log_event(
            "human",
            "info",
            "dashboard",
            &format!(
                "Updated daily recap schedule (enabled={}, auto={}, {:02}:00 UTC)",
                cfg.publishing_enabled, cfg.auto_publish, cfg.publish_hour_utc
            ),
            &serde_json::to_value(&cfg).unwrap_or_default(),
        );
        Ok(ServiceResponse::new(daily_schedule_to_proto(&cfg)))
    }

    async fn update_timelapse_schedule(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ProtoTimelapseScheduleConfig>,
    ) -> ServiceResult<ProtoTimelapseScheduleConfig> {
        let r = req.to_owned_message();
        let updated = self
            .state
            .timelapse
            .update_schedule(timelapse::TimelapseScheduleConfig {
                enabled: r.enabled,
                hour_utc: (r.hour_utc % 24) as u8,
                auto_upload: r.auto_upload,
                privacy: r.privacy,
                hours: if r.hours == 0 { 24 } else { r.hours },
                duration_sec: if r.duration_sec == 0 {
                    45
                } else {
                    r.duration_sec
                },
            });
        Ok(ServiceResponse::new(timelapse_schedule_to_proto(&updated)))
    }

    async fn trigger_daily_upload(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, TriggerDailyUploadRequest>,
    ) -> ServiceResult<Ack> {
        let r = req.to_owned_message();
        let privacy = if r.privacy.trim().is_empty() {
            None
        } else {
            Some(r.privacy)
        };
        match self
            .state
            .timelapse
            .trigger(r.dry_run, r.hours, r.duration_sec, privacy, "dashboard")
        {
            Ok(msg) => Ok(ServiceResponse::new(Ack {
                ok: true,
                message: msg,
                ..Default::default()
            })),
            Err(err) => Ok(ServiceResponse::new(Ack {
                ok: false,
                message: err,
                ..Default::default()
            })),
        }
    }

    async fn update_poll_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ProtoPollConfig>,
    ) -> ServiceResult<ProtoPollConfig> {
        let r = req.to_owned_message();
        let updated = self.state.polls.update_settings(polls::PollSettings {
            enabled: r.enabled,
            interval_minutes: if r.interval_minutes == 0 {
                30
            } else {
                r.interval_minutes
            },
            duration_seconds: if r.duration_seconds == 0 {
                300
            } else {
                r.duration_seconds
            },
            reveal_seconds: if r.reveal_seconds == 0 {
                30
            } else {
                r.reveal_seconds
            },
            post_youtube: r.post_youtube,
            post_twitch: r.post_twitch,
        });
        Ok(ServiceResponse::new(poll_config_to_proto(&updated)))
    }

    async fn control_poll(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, PollActionRequest>,
    ) -> ServiceResult<ProtoActivePollState> {
        let r = req.to_owned_message();
        let snap = self.state.polls.control(&r.action).await;
        Ok(ServiceResponse::new(active_poll_to_proto(&snap)))
    }

    async fn update_chat_notify_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ProtoChatNotifyConfig>,
    ) -> ServiceResult<ProtoChatNotifyConfig> {
        let r = req.to_owned_message();
        let (cfg, token_set) = self.state.chat.update_notify_settings(
            chat::ChatNotifySettings {
                enabled: r.enabled,
                ntfy_url: r.ntfy_url,
                notify_youtube: r.notify_youtube,
                notify_twitch: r.notify_twitch,
                ignore_commands: r.ignore_commands,
                cooldown_seconds: r.cooldown_seconds,
                notify_stream_errors: r.notify_stream_errors,
            },
            r.access_token,
        );
        Ok(ServiceResponse::new(chat_notify_to_proto(&cfg, token_set)))
    }

    async fn test_chat_notify(
        &self,
        _ctx: RequestContext,
        _req: ServiceRequest<'_, Empty>,
    ) -> ServiceResult<Ack> {
        let origin = normalize_public_origin(&self.state.public_hostname.read())
            .map(|o| format!("{o}/activity"));
        match self
            .state
            .chat
            .send_test_notification(origin.as_deref())
            .await
        {
            Ok(msg) => Ok(ServiceResponse::new(Ack {
                ok: true,
                message: msg,
                ..Default::default()
            })),
            Err(err) => Ok(ServiceResponse::new(Ack {
                ok: false,
                message: err,
                ..Default::default()
            })),
        }
    }

    async fn set_guest_feed_config(
        &self,
        _ctx: RequestContext,
        req: ServiceRequest<'_, ProtoGuestFeedConfig>,
    ) -> ServiceResult<ProtoGuestFeedConfig> {
        let r = req.to_owned_message();
        let next = self.state.guest.update_settings(
            GuestFeedSettings {
                layout: r.layout,
                pip_corner: r.pip_corner,
                pip_scale_pct: r.pip_scale_pct,
                label: r.label,
                mirror: r.mirror,
                duck_db: r.duck_db,
                mic_gain: r.mic_gain,
                audio_delay_ms: r.audio_delay_ms,
                show_hud_on_full: r.show_hud_on_full,
            },
            r.audio_muted,
            &self.state.db,
        );
        self.state.broadcast_viewer_update(false);
        Ok(ServiceResponse::new(next))
    }

    async fn guest_publish_channel(
        &self,
        _ctx: RequestContext,
        mut requests: InboundStream<GuestPublishMessage>,
    ) -> ServiceResult<ServiceStream<ProtoGuestSignal>> {
        let (out_tx, out_rx) =
            tokio::sync::mpsc::channel::<Result<ProtoGuestSignal, ConnectError>>(64);
        let (sig_tx, mut sig_rx) = tokio::sync::mpsc::channel::<ProtoGuestSignal>(64);
        let state_ref = self.state.clone();
        let streamer_base = self.state.streamer_url.trim_end_matches('/').to_string();

        // Bounded audio forwarder to livemap-streamer so slow HTTP never stalls WebRTC signaling.
        let (aud_tx, mut aud_rx) = tokio::sync::mpsc::channel::<(Vec<u8>, u32)>(16);
        let guest_for_aud = self.state.guest.clone();
        let streamer_for_aud = streamer_base.clone();
        let aud_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_millis(500))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let aud_task = tokio::spawn(async move {
            while let Some((pcm, channels)) = aud_rx.recv().await {
                if streamer_for_aud.is_empty() {
                    continue;
                }
                let (duck_db, mic_gain, delay_ms, muted) = guest_for_aud.audio_mix_params();
                let url = format!(
                    "{streamer_for_aud}/audio/guest/pcm?channels={channels}&duck_db={duck_db:.2}&mic_gain={mic_gain:.2}&delay_ms={delay_ms}&muted={muted}"
                );
                let _ = aud_client.post(&url).body(pcm).send().await;
            }
            if !streamer_for_aud.is_empty() {
                let _ = aud_client
                    .post(format!("{streamer_for_aud}/audio/guest/stop"))
                    .send()
                    .await;
            }
        });

        tokio::spawn(async move {
            let mut registered_pub_id: Option<String> = None;
            loop {
                tokio::select! {
                    _ = out_tx.closed() => break,
                    Some(sig) = sig_rx.recv() => {
                        if out_tx.send(Ok(sig)).await.is_err() {
                            break;
                        }
                    }
                    inbound = requests.next() => {
                        match inbound {
                            Some(Ok(msg_ref)) => {
                                let msg = msg_ref.to_owned_message();
                                match msg.payload {
                                    Some(guest_publish_message::Payload::Hello(hello)) => {
                                        let pub_id = if hello.publisher_id.trim().is_empty() {
                                            uuid::Uuid::new_v4().to_string()
                                        } else {
                                            hello.publisher_id.trim().to_string()
                                        };
                                        let existing_viewers = state_ref.guest.register_publisher(
                                            pub_id.clone(),
                                            hello.video_active,
                                            hello.audio_active,
                                            sig_tx.clone(),
                                        );
                                        registered_pub_id = Some(pub_id.clone());
                                        log::info!(
                                            "[GuestStudio] Publisher online id={} video={} audio={} viewers={}",
                                            pub_id,
                                            hello.video_active,
                                            hello.audio_active,
                                            existing_viewers.len()
                                        );
                                        state_ref.db.log_event(
                                            "stream",
                                            "info",
                                            "on-air",
                                            &format!(
                                                "On-Air Studio went live (video={}, audio={}, viewers={})",
                                                hello.video_active,
                                                hello.audio_active,
                                                existing_viewers.len()
                                            ),
                                            &serde_json::json!({
                                                "publisher_id": pub_id,
                                                "video_active": hello.video_active,
                                                "audio_active": hello.audio_active,
                                            }),
                                        );
                                        state_ref.broadcast_viewer_update(false);
                                        for sid in existing_viewers {
                                            let joined = ProtoGuestSignal {
                                                publisher_id: pub_id.clone(),
                                                viewer_session_id: sid,
                                                kind: "viewer_joined".to_string(),
                                                payload_json: String::new(),
                                                ..Default::default()
                                            };
                                            if out_tx.send(Ok(joined)).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                    Some(guest_publish_message::Payload::Signal(mut sig)) => {
                                        if sig.publisher_id.is_empty()
                                            && let Some(ref pid) = registered_pub_id
                                        {
                                            sig.publisher_id = pid.clone();
                                        }
                                        state_ref.guest.route_signal_to_viewer(*sig);
                                    }
                                    Some(guest_publish_message::Payload::Audio(chunk))
                                        if !chunk.pcm_s16le.is_empty() =>
                                    {
                                        let channels = chunk.channels.clamp(1, 2);
                                        let _ = aud_tx.try_send((chunk.pcm_s16le, channels));
                                    }
                                    _ => {}
                                }
                            }
                            Some(Err(_)) | None => break,
                        }
                    }
                }
            }

            drop(aud_tx);
            let _ = aud_task.await;
            if let Some(pid) = registered_pub_id
                && state_ref.guest.unregister_publisher(&pid)
            {
                log::info!("[GuestStudio] Publisher offline id={pid}");
                state_ref.db.log_event(
                    "stream",
                    "info",
                    "on-air",
                    "On-Air Studio ended",
                    &serde_json::json!({ "publisher_id": pid }),
                );
                state_ref.broadcast_viewer_update(false);
            }
        });

        Ok(ServiceResponse::new(Box::pin(ReceiverStream::new(out_rx))))
    }
}

async fn apply_audio_action(
    state: &CoordinatorState,
    action: &str,
    volume: Option<f32>,
    track_id: Option<String>,
    crossfade_ms: Option<u32>,
) {
    match action {
        "play" => state.audio.send(audio::AudioCtrl::Play).await,
        "pause" => state.audio.send(audio::AudioCtrl::Pause).await,
        "toggle" => state.audio.send(audio::AudioCtrl::Toggle).await,
        "next" => state.audio.send(audio::AudioCtrl::Next).await,
        "prev" => state.audio.send(audio::AudioCtrl::Prev).await,
        "toggle_shuffle" => state.audio.send(audio::AudioCtrl::ToggleShuffle).await,
        "set_volume" => {
            if let Some(v) = volume {
                state.audio.send(audio::AudioCtrl::SetVolume(v)).await;
            }
        }
        "select_track" => {
            if let Some(id) = track_id {
                state.audio.send(audio::AudioCtrl::SelectTrack(id)).await;
            }
        }
        _ => {}
    }
    if let Some(ms) = crossfade_ms {
        state.audio.send(audio::AudioCtrl::SetCrossfadeMs(ms)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    state.db.log_event(
        "human",
        "info",
        "dashboard",
        &format!("Audio command: {action}"),
        &serde_json::json!({ "action": action, "volume": volume }),
    );
    state.broadcast_viewer_update(false);
}

// --- HTTP helpers (binary preview image & browser OAuth redirects; all API calls use ConnectRPC) ---

async fn ensure_output_oauth_prereqs(st: &CoordinatorState, id: &str) {
    let Some(cfg) = st.streams.get_output_config(id) else {
        return;
    };
    let mut key = st.streams.resolve_output_stream_key(id);
    match cfg.kind {
        pipeline::OutputKind::Youtube => {
            if key.is_none()
                && let Ok((_, provisioned)) = st
                    .platform_sync
                    .provision_youtube_stream_key(&cfg.id, &cfg.name)
                    .await
            {
                st.streams
                    .update_output_key(&cfg.id, &provisioned, "youtube-oauth");
                key = Some(provisioned);
            }
            let _ = st
                .platform_sync
                .ensure_youtube_broadcast_for_output(
                    &cfg.id,
                    &cfg.name,
                    &cfg.visibility,
                    key.as_deref(),
                )
                .await;
        }
        pipeline::OutputKind::Twitch => {
            if key.is_none()
                && let Ok(fetched) = st
                    .platform_sync
                    .fetch_twitch_stream_key(Some(&cfg.id), &cfg.name)
                    .await
            {
                st.streams
                    .update_output_key(&cfg.id, &fetched, "twitch-oauth");
            }
        }
        _ => {}
    }
}

#[derive(Deserialize)]
struct TimelapseDownloadQuery {
    inline: Option<u8>,
}

async fn api_get_timelapse(
    State(st): State<Arc<CoordinatorState>>,
    AxumPath(name): AxumPath<String>,
    Query(q): Query<TimelapseDownloadQuery>,
) -> impl IntoResponse {
    let Some((path, safe_name)) = st.timelapse.resolve_download_path(&name) else {
        return (StatusCode::NOT_FOUND, HeaderMap::new(), Vec::new()).into_response();
    };
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mut headers = HeaderMap::new();
            headers.insert("content-type", HeaderValue::from_static("video/mp4"));
            headers.insert("cache-control", HeaderValue::from_static("no-store"));
            let disp = if q.inline.unwrap_or(0) > 0 {
                format!("inline; filename=\"{safe_name}\"")
            } else {
                format!("attachment; filename=\"{safe_name}\"")
            };
            if let Ok(hv) = HeaderValue::from_str(&disp) {
                headers.insert("content-disposition", hv);
            }
            (StatusCode::OK, headers, bytes).into_response()
        }
        Err(_) => (StatusCode::NOT_FOUND, HeaderMap::new(), Vec::new()).into_response(),
    }
}

#[derive(Deserialize)]
struct PreviewQuery {
    orientation: Option<String>,
}

async fn api_get_preview(
    State(st): State<Arc<CoordinatorState>>,
    Query(q): Query<PreviewQuery>,
) -> impl IntoResponse {
    let vertical = matches!(
        q.orientation
            .as_deref()
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("vertical") | Some("v") | Some("9:16")
    );
    if let Some(bytes) = st.streams.preview_jpeg(vertical) {
        let content_type = if bytes.starts_with(b"\x89PNG") {
            "image/png"
        } else {
            "image/jpeg"
        };
        (
            StatusCode::OK,
            [
                (http::header::CONTENT_TYPE, content_type),
                (http::header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response()
    } else {
        (StatusCode::NOT_FOUND, "No preview captured yet").into_response()
    }
}

fn extract_host_and_port(authority: &str) -> (&str, Option<&str>) {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((host, after)) = rest.split_once(']') {
            let port = after.strip_prefix(':').filter(|p| !p.is_empty());
            return (host, port);
        }
        return (trimmed, None);
    }
    if let Some((host, port)) = trimmed.rsplit_once(':')
        && !port.is_empty()
        && port.chars().all(|c| c.is_ascii_digit())
    {
        return (host, Some(port));
    }
    (trimmed, None)
}

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_matches(|c| c == '[' || c == ']');
    h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1" || h == "::1"
}

fn default_scheme_for_authority(authority: &str) -> &'static str {
    let (hostname, port) = extract_host_and_port(authority);
    let direct_http_port = port.is_some_and(|p| p != "443");
    let is_ip = hostname.parse::<std::net::IpAddr>().is_ok();
    let is_lan_name = !hostname.contains('.') || hostname.ends_with(".local");
    if direct_http_port || is_loopback_host(hostname) || is_ip || is_lan_name {
        "http"
    } else {
        "https"
    }
}

/// Normalizes a configured hostname or public URL (e.g. `studio.kmcd.dev`, `ekans:50052`,
/// or `https://studio.kmcd.dev/`) into a canonical `scheme://authority` origin.
fn normalize_public_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let s = scheme.trim().to_ascii_lowercase();
        let authority = rest.split('/').next().unwrap_or("").trim();
        if (s == "http" || s == "https") && !authority.is_empty() {
            return Some(format!("{s}://{authority}"));
        }
        return None;
    }
    let authority = trimmed.split('/').next().unwrap_or("").trim();
    if authority.is_empty() {
        return None;
    }
    let scheme = default_scheme_for_authority(authority);
    Some(format!("{scheme}://{authority}"))
}

fn infer_request_origin(headers: &HeaderMap, fallback_public_url: &str) -> String {
    if let Some(host) = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(axum::http::header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let proto = headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_scheme_for_authority(host));
        return format!("{proto}://{host}");
    }
    fallback_public_url.trim_end_matches('/').to_string()
}

fn resolve_external_origin(st: &CoordinatorState, headers: &HeaderMap) -> String {
    let configured = st.public_hostname.read().clone();
    if let Some(origin) = normalize_public_origin(&configured) {
        return origin;
    }
    infer_request_origin(headers, &st.public_url)
}

/// Rewrites a loopback collector URL (e.g. `http://127.0.0.1:50051`) to use the request's
/// hostname when a remote LAN client opens `/viewer/` on a host like `http://192.168.91.51:50052`.
fn browser_facing_collector_url(collector_url: &str, request_origin: &str) -> String {
    let trimmed = collector_url.trim().trim_end_matches('/');
    let req_origin = request_origin.trim().trim_end_matches('/');
    let Some((req_scheme, req_rest)) = req_origin.split_once("://") else {
        return trimmed.to_string();
    };
    let req_authority = req_rest.split('/').next().unwrap_or("");
    let (req_host, _) = extract_host_and_port(req_authority);
    if req_host.is_empty() || is_loopback_host(req_host) {
        return trimmed.to_string();
    }

    let Some((_col_scheme, col_rest)) = trimmed.split_once("://") else {
        return trimmed.to_string();
    };
    let col_authority = col_rest.split('/').next().unwrap_or("");
    let (col_host, _) = extract_host_and_port(col_authority);
    // When the collector is local to the coordinator (or the browser is on HTTPS where an HTTP
    // collector would fail mixed-content checks), route through the coordinator's same-origin
    // ConnectRPC proxy (`/livemap.v1.LiveMapService/*`).
    if is_loopback_host(col_host)
        || (req_scheme.eq_ignore_ascii_case("https") && trimmed.starts_with("http://"))
    {
        return req_origin.to_string();
    }
    trimmed.to_string()
}

fn is_hop_by_hop_header(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "host"
            | "content-length"
    )
}

async fn proxy_collector_rpc(
    State(st): State<Arc<CoordinatorState>>,
    req: axum::extract::Request,
) -> axum::response::Response {
    let method = req.method().clone();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or(req.uri().path());
    let upstream_url = format!(
        "{}{}",
        st.collector_url.trim_end_matches('/'),
        path_and_query
    );

    let mut upstream_req = st.collector_proxy.request(method, &upstream_url);
    for (name, val) in req.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop_header(&lower) {
            continue;
        }
        upstream_req = upstream_req.header(name, val);
    }

    let body_bytes = match axum::body::to_bytes(req.into_body(), 8 * 1024 * 1024).await {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                format!("Failed reading RPC request body: {e}"),
            )
                .into_response();
        }
    };
    if !body_bytes.is_empty() {
        upstream_req = upstream_req.body(body_bytes);
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Collector proxy error: {e}"),
            )
                .into_response();
        }
    };

    let mut builder = axum::http::Response::builder().status(upstream_resp.status());
    for (name, val) in upstream_resp.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop_header(&lower) || lower.starts_with("access-control-") {
            continue;
        }
        builder = builder.header(name, val);
    }

    let stream = upstream_resp.bytes_stream();
    builder
        .body(axum::body::Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[derive(Deserialize)]
struct OAuthCallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

async fn api_oauth_youtube_start(
    State(st): State<Arc<CoordinatorState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let origin = resolve_external_origin(&st, &headers);
    let redirect_uri = format!("{origin}/api/oauth/youtube/callback");
    match st.oauth.start_youtube_auth(redirect_uri) {
        Ok(auth_url) => Redirect::temporary(&auth_url).into_response(),
        Err(msg) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&msg)
        ))
        .into_response(),
    }
}

async fn api_oauth_youtube_callback(
    State(st): State<Arc<CoordinatorState>>,
    Query(q): Query<OAuthCallbackQuery>,
) -> Redirect {
    if let Some(err) = q.error {
        let detail = q.error_description.unwrap_or(err);
        return Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&detail)
        ));
    }
    let (Some(code), Some(state)) = (q.code, q.state) else {
        return Redirect::temporary(
            "/streams?tab=accounts&oauth_err=Missing%20code%20or%20state%20from%20Google",
        );
    };
    match st.oauth.finish_youtube_auth(&code, &state).await {
        Ok(ch) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth=youtube_ok&channel={}",
            oauth::url_encode(&ch.title)
        )),
        Err(msg) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&msg)
        )),
    }
}

async fn api_oauth_twitch_start(
    State(st): State<Arc<CoordinatorState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let origin = resolve_external_origin(&st, &headers);
    let redirect_uri = format!("{origin}/api/oauth/twitch/callback");
    match st.oauth.start_twitch_auth(redirect_uri) {
        Ok(auth_url) => Redirect::temporary(&auth_url).into_response(),
        Err(msg) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&msg)
        ))
        .into_response(),
    }
}

async fn api_oauth_twitch_callback(
    State(st): State<Arc<CoordinatorState>>,
    Query(q): Query<OAuthCallbackQuery>,
) -> Redirect {
    if let Some(err) = q.error {
        let detail = q.error_description.unwrap_or(err);
        return Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&detail)
        ));
    }
    let (Some(code), Some(state)) = (q.code, q.state) else {
        return Redirect::temporary(
            "/streams?tab=accounts&oauth_err=Missing%20code%20or%20state%20from%20Twitch",
        );
    };
    match st.oauth.finish_twitch_auth(&code, &state).await {
        Ok(ch) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth=twitch_ok&channel={}",
            oauth::url_encode(&ch.handle)
        )),
        Err(msg) => Redirect::temporary(&format!(
            "/streams?tab=accounts&oauth_err={}",
            oauth::url_encode(&msg)
        )),
    }
}

fn mime_for_path(asset_path: &str) -> &'static str {
    match asset_path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "json" => "application/json",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

async fn serve_embedded_viewer_root(
    State(st): State<Arc<CoordinatorState>>,
    headers: HeaderMap,
    uri: Uri,
) -> axum::response::Response {
    let query = uri.query().unwrap_or("");
    if !query.contains("endpoint=") && !query.contains("demo=") {
        let origin = resolve_external_origin(&st, &headers);
        let browser_collector = browser_facing_collector_url(&st.collector_url, &origin);
        let sep = if query.is_empty() { "" } else { "&" };
        let target = format!(
            "/viewer/?{query}{sep}endpoint={}&coordinator={}",
            oauth::url_encode(browser_collector.trim_end_matches('/')),
            oauth::url_encode(origin.trim_end_matches('/')),
        );
        return axum::response::Redirect::temporary(&target).into_response();
    }
    if let Some(bytes) = get_viewer_asset("index.html") {
        return (
            StatusCode::OK,
            [(http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
            bytes,
        )
            .into_response();
    }
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
        b"<!doctype html><html><body style='background:#03060c;color:#f4f8fd;font-family:sans-serif;padding:2rem'><h1>Hosted Viewer Unavailable</h1><p>Viewer web assets are not embedded in this coordinator binary.</p></body></html>".as_slice(),
    )
        .into_response()
}

async fn serve_embedded_viewer_subpath(
    AxumPath(path): AxumPath<String>,
) -> axum::response::Response {
    let trimmed = path.trim_start_matches('/');
    if let Some(bytes) = get_viewer_asset(trimmed) {
        return (
            StatusCode::OK,
            [(http::header::CONTENT_TYPE, mime_for_path(trimmed))],
            bytes,
        )
            .into_response();
    }
    (StatusCode::NOT_FOUND, "viewer asset not found").into_response()
}

async fn serve_embedded_viewer_assets(
    AxumPath(path): AxumPath<String>,
) -> axum::response::Response {
    let key = format!("assets/{}", path.trim_start_matches('/'));
    if let Some(bytes) = get_viewer_asset(&key) {
        return (
            StatusCode::OK,
            [(http::header::CONTENT_TYPE, mime_for_path(&key))],
            bytes,
        )
            .into_response();
    }
    (StatusCode::NOT_FOUND, "asset not found").into_response()
}

async fn serve_embedded_dashboard(uri: Uri) -> impl IntoResponse {
    let raw_path = uri.path().trim_start_matches('/');
    let candidate = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };
    let (asset_path, bytes) = if let Some(b) = get_dashboard_asset(candidate) {
        (candidate, b)
    } else if let Some(b) = get_dashboard_asset("index.html") {
        ("index.html", b)
    } else {
        return (
            StatusCode::OK,
            [(http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
            b"<!doctype html><html><body style='background:#03060c;color:#f4f8fd;font-family:sans-serif;padding:2rem'><h1>livemap-coordinator</h1><p>Dashboard web assets are not embedded in this coordinator binary.</p></body></html>".as_slice(),
        );
    };

    (
        StatusCode::OK,
        [(http::header::CONTENT_TYPE, mime_for_path(asset_path))],
        bytes,
    )
}

// --- Proto conversion helpers ---

fn proto_to_output_kind(p: EnumValue<OutputPlatform>) -> pipeline::OutputKind {
    match p.as_known() {
        Some(OutputPlatform::Youtube)
        | Some(OutputPlatform::YoutubeClean)
        | Some(OutputPlatform::YoutubeVertical) => pipeline::OutputKind::Youtube,
        Some(OutputPlatform::Twitch) => pipeline::OutputKind::Twitch,
        Some(OutputPlatform::File) => pipeline::OutputKind::File,
        _ => pipeline::OutputKind::Fake,
    }
}

fn parse_output_kind_str(raw: &str) -> pipeline::OutputKind {
    match raw.trim().to_ascii_lowercase().as_str() {
        "youtube" => pipeline::OutputKind::Youtube,
        "twitch" => pipeline::OutputKind::Twitch,
        "file" => pipeline::OutputKind::File,
        _ => pipeline::OutputKind::Fake,
    }
}

fn collector_to_proto(c: &CollectorHealth) -> ProtoCollectorHealth {
    ProtoCollectorHealth {
        url: c.url.clone(),
        reachable: c.reachable,
        loading_historical: c.loading_historical,
        latency_ms: c.latency_ms,
        messages_per_second: c.messages_per_second,
        ipv4_prefix_count: c.ipv4_prefix_count,
        ipv6_prefix_count: c.ipv6_prefix_count,
        asn_count: c.asn_count,
        max_lag_seconds: c.max_lag_seconds,
        last_checked_at: c.last_checked_at,
        last_ok_at: c.last_ok_at,
        last_error: c.last_error.clone(),
        ..Default::default()
    }
}

fn configured_output_to_proto(c: pipeline::ConfiguredOutput) -> ProtoConfiguredOutput {
    ProtoConfiguredOutput {
        id: c.id,
        name: c.name,
        kind: c.kind.as_str().to_string(),
        resolution: c.resolution,
        fps: c.fps,
        bitrate_kbps: c.bitrate_kbps,
        variant: c.variant,
        target_url: c.target_url,
        visibility: c.visibility,
        ..Default::default()
    }
}

fn preview_to_proto(p: &pipeline::PreviewMeta) -> ProtoPreviewMeta {
    ProtoPreviewMeta {
        available: p.available,
        captured_at: p.captured_at,
        source: p.source.clone(),
        interval_sec: p.interval_sec,
        last_error: p.last_error.clone(),
        ..Default::default()
    }
}

fn dual_preview_to_proto(d: &pipeline::DualPreviewMeta) -> ProtoDualPreviewMeta {
    ProtoDualPreviewMeta {
        horizontal: MessageField::some(preview_to_proto(&d.horizontal)),
        vertical: MessageField::some(preview_to_proto(&d.vertical)),
        ..Default::default()
    }
}

fn daily_schedule_to_proto(s: &digest::DailyScheduleConfig) -> ProtoDailyScheduleConfig {
    ProtoDailyScheduleConfig {
        publishing_enabled: s.publishing_enabled,
        auto_publish: s.auto_publish,
        publish_hour_utc: s.publish_hour_utc as u32,
        publish_youtube: s.publish_youtube,
        publish_twitch: s.publish_twitch,
        webhook_url: s.webhook_url.clone(),
        ..Default::default()
    }
}

fn poll_config_to_proto(c: &polls::PollSettings) -> ProtoPollConfig {
    ProtoPollConfig {
        enabled: c.enabled,
        interval_minutes: c.interval_minutes,
        duration_seconds: c.duration_seconds,
        reveal_seconds: c.reveal_seconds,
        post_youtube: c.post_youtube,
        post_twitch: c.post_twitch,
        ..Default::default()
    }
}

fn chat_notify_to_proto(c: &chat::ChatNotifySettings, token_set: bool) -> ProtoChatNotifyConfig {
    ProtoChatNotifyConfig {
        enabled: c.enabled,
        ntfy_url: c.ntfy_url.clone(),
        notify_youtube: c.notify_youtube,
        notify_twitch: c.notify_twitch,
        ignore_commands: c.ignore_commands,
        cooldown_seconds: c.cooldown_seconds,
        token_set,
        access_token: None,
        notify_stream_errors: c.notify_stream_errors,
        ..Default::default()
    }
}

fn active_poll_to_proto(s: &polls::PollSnapshot) -> ProtoActivePollState {
    ProtoActivePollState {
        id: s.id.clone(),
        category: s.category.clone(),
        phase: s.phase.clone(),
        question: s.question.clone(),
        options: s
            .options
            .iter()
            .map(|o| ProtoPollOptionState {
                text: o.text.clone(),
                votes: o.votes,
                ..Default::default()
            })
            .collect(),
        correct_index: s.correct_index,
        answer_headline: s.answer_headline.clone(),
        answer_detail: s.answer_detail.clone(),
        total_votes: s.total_votes,
        opened_at: s.opened_at,
        closes_at: s.closes_at,
        reveal_until: s.reveal_until,
        next_poll_at: s.next_poll_at,
        youtube_active: s.youtube_active,
        twitch_active: s.twitch_active,
        ..Default::default()
    }
}

fn timelapse_schedule_to_proto(
    s: &timelapse::TimelapseScheduleConfig,
) -> ProtoTimelapseScheduleConfig {
    ProtoTimelapseScheduleConfig {
        enabled: s.enabled,
        hour_utc: s.hour_utc as u32,
        auto_upload: s.auto_upload,
        privacy: s.privacy.clone(),
        hours: s.hours,
        duration_sec: s.duration_sec,
        ..Default::default()
    }
}

fn timelapse_status_to_proto(s: &timelapse::TimelapseJobStatus) -> ProtoTimelapseStatus {
    ProtoTimelapseStatus {
        state: s.state.clone(),
        progress_pct: s.progress_pct,
        status_message: s.status_message.clone(),
        last_file_name: s.last_file_name.clone(),
        last_file_size_bytes: s.last_file_size_bytes,
        last_rendered_at: s.last_rendered_at,
        last_duration_sec: s.last_duration_sec,
        last_hours: s.last_hours,
        last_youtube_url: s.last_youtube_url.clone(),
        last_error: s.last_error.clone(),
        dry_run: s.dry_run,
        ..Default::default()
    }
}

fn daily_post_to_proto(p: db::StoredDailyPost, outcome_json: String) -> DailyPost {
    DailyPost {
        id: p.id,
        date: p.date,
        title: p.title,
        youtube_post: p.youtube_post,
        twitch_post: p.twitch_post,
        highlighted_events: p.highlighted_events,
        published: p.published,
        created_at: p.created_at,
        worth_publishing: p.worth_publishing,
        skip_reason: p.skip_reason.unwrap_or_default(),
        outcome_json,
        ..Default::default()
    }
}

fn output_to_proto(o: pipeline::OutputRuntimeStatus) -> OutputStatus {
    let platform = match o.kind {
        pipeline::OutputKind::Youtube => match o.variant.as_str() {
            "clean" => OutputPlatform::YoutubeClean,
            "vertical" => OutputPlatform::YoutubeVertical,
            _ => OutputPlatform::Youtube,
        },
        pipeline::OutputKind::Twitch => OutputPlatform::Twitch,
        pipeline::OutputKind::File => OutputPlatform::File,
        pipeline::OutputKind::Fake => OutputPlatform::Fake,
    };
    let state = match o.state {
        pipeline::RunState::Stopped => OutputState::Stopped,
        pipeline::RunState::Starting => OutputState::Starting,
        pipeline::RunState::Running => OutputState::Running,
        pipeline::RunState::Reconnecting => OutputState::Reconnecting,
        pipeline::RunState::Error => OutputState::Error,
    };
    OutputStatus {
        platform: EnumValue::from(platform),
        name: o.name,
        state: EnumValue::from(state),
        resolution: o.resolution,
        fps: o.fps,
        bitrate_kbps: o.bitrate_kbps,
        dropped_frames: o.dropped_frames,
        started_at: o.started_at,
        last_error: o.last_error,
        key_configured: o.key_configured,
        target_summary: o.target_summary,
        id: o.id,
        kind: o.kind.as_str().to_string(),
        variant: o.variant,
        visibility: o.visibility,
        target_fps: o.target_fps,
        speed: o.speed,
        recent_dropped_frames: o.recent_dropped_frames,
        last_command: o.last_command,
        last_exit_code: o.last_exit_code,
        recent_logs: o.recent_logs,
        in_standby_slate: o.in_standby_slate,
        lagging: o.lagging,
        lag_reason: o.lag_reason,
        live_url: o.live_url,
        viewer_count: o.viewer_count,
        platform_status: o.platform_status,
        platform_health: o.platform_health,
        queues: o.queues.iter().map(queue_to_proto).collect(),
        ..Default::default()
    }
}

fn queue_to_proto(q: &pipeline::QueueMetric) -> ProtoQueueMetric {
    ProtoQueueMetric {
        id: q.id.clone(),
        label: q.label.clone(),
        group: q.group.clone(),
        current: q.current,
        capacity: q.capacity,
        unit: q.unit.clone(),
        ..Default::default()
    }
}

fn track_to_proto(t: audio::TrackMeta) -> TrackInfo {
    TrackInfo {
        id: t.id,
        title: t.title,
        genre: t.genre,
        style: t.style,
        bpm: t.bpm,
        duration_sec: t.duration_sec,
        file_path: t.file_path,
        ..Default::default()
    }
}

fn audio_to_proto(a: &audio::AudioSnapshot) -> AudioState {
    AudioState {
        playing: a.playing,
        volume: a.volume,
        shuffle: a.shuffle,
        crossfade_ms: a.crossfade_ms,
        current_track: MessageField::from(a.current_track().map(track_to_proto)),
        next_track: MessageField::from(a.next_track().map(track_to_proto)),
        position_sec: a.position_sec,
        playlist: a.playlist.iter().cloned().map(track_to_proto).collect(),
        level_db: a.level_db,
        ..Default::default()
    }
}

fn view_to_proto(v: &ViewSettings) -> ViewState {
    ViewState {
        active_slide: v.active_slide.clone(),
        auto_cycle: v.auto_cycle,
        map_lens: v.map_lens.clone(),
        clean_mode: v.clean_mode,
        vertical_mode: v.vertical_mode,
        show_track_overlay: v.show_track_overlay,
        disabled_slides: v.disabled_slides.clone(),
        ..Default::default()
    }
}

fn overlay_to_proto(o: &OverlaySettings, layout: &str) -> OverlayMessageConfig {
    let pos = match o.position.as_str() {
        "top_left" => OverlayPosition::TopLeft,
        "top_right" => OverlayPosition::TopRight,
        "bottom_right" => OverlayPosition::BottomRight,
        "top_center" => OverlayPosition::TopCenter,
        "custom" => OverlayPosition::Custom,
        _ => OverlayPosition::AboveDeck,
    };
    OverlayMessageConfig {
        visible: o.visible,
        title: o.title.clone(),
        body: o.body.clone(),
        position: EnumValue::from(pos),
        expires_at: o.expires_at,
        accent_color: o.accent_color.clone(),
        x_pct: o.x_pct,
        y_pct: o.y_pct,
        layout: layout.to_string(),
        ..Default::default()
    }
}

fn proto_to_overlay_pos(p: EnumValue<OverlayPosition>) -> String {
    match p.as_known() {
        Some(OverlayPosition::TopLeft) => "top_left",
        Some(OverlayPosition::TopRight) => "top_right",
        Some(OverlayPosition::BottomRight) => "bottom_right",
        Some(OverlayPosition::TopCenter) => "top_center",
        Some(OverlayPosition::Custom) => "custom",
        _ => "above_deck",
    }
    .to_string()
}

fn pip_to_proto(p: &pipeline::PipSettings) -> PipConfig {
    let pos = match p.position.as_str() {
        "top_left" => PipPosition::TopLeft,
        "bottom_right" => PipPosition::BottomRight,
        "bottom_left" => PipPosition::BottomLeft,
        "custom" => PipPosition::Custom,
        _ => PipPosition::TopRight,
    };
    PipConfig {
        enabled: p.enabled,
        url: p.url.clone(),
        position: EnumValue::from(pos),
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        opacity: p.opacity,
        ..Default::default()
    }
}

fn proto_to_pip_pos(p: EnumValue<PipPosition>) -> String {
    match p.as_known() {
        Some(PipPosition::TopLeft) => "top_left",
        Some(PipPosition::BottomRight) => "bottom_right",
        Some(PipPosition::BottomLeft) => "bottom_left",
        Some(PipPosition::Custom) => "custom",
        _ => "top_right",
    }
    .to_string()
}

fn metadata_to_proto(m: &platform_api::StreamMetadataState) -> StreamMetadataConfig {
    StreamMetadataConfig {
        youtube_title: m.youtube_title.clone(),
        youtube_description: m.youtube_description.clone(),
        youtube_tags: m.youtube_tags.clone(),
        twitch_title: m.twitch_title.clone(),
        twitch_category: m.twitch_category.clone(),
        twitch_tags: m.twitch_tags.clone(),
        auto_like_youtube: m.auto_like_youtube,
        title_rotation_enabled: m.title_rotation_enabled,
        title_rotation_minutes: m.title_rotation_minutes,
        rotating_titles: m.rotating_titles.clone(),
        schedule_rules: m
            .schedule_rules
            .iter()
            .map(|r| TitleScheduleRule {
                id: r.id.clone(),
                name: r.name.clone(),
                trigger_type: r.trigger_type.clone(),
                trigger_expr: r.trigger_expr.clone(),
                youtube_title: r.youtube_title.clone(),
                twitch_title: r.twitch_title.clone(),
                enabled: r.enabled,
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    }
}

fn embedded_viewer_build_id() -> &'static str {
    static BUILD_ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BUILD_ID.get_or_init(|| {
        let Some(bytes) = get_viewer_asset("index.html") else {
            return String::new();
        };
        let Ok(html) = std::str::from_utf8(bytes) else {
            return String::new();
        };
        if let Some(pos) = html.find("assets/index-") {
            let rest = &html[pos + "assets/".len()..];
            if let Some(end) = rest.find('"') {
                return rest[..end].to_string();
            }
        }
        String::new()
    })
}

fn browser_to_proto(b: &pipeline::BrowserSessionState) -> BrowserSessionStatus {
    let viewer_build_id = embedded_viewer_build_id();
    let viewer_outdated = !viewer_build_id.is_empty()
        && b.sessions
            .iter()
            .any(|s| s.is_stream && s.build_id != viewer_build_id);
    let engine = match b.capture_engine {
        pipeline::CaptureEngineKind::GstreamerWpe => CaptureEngine::GstreamerWpe,
        pipeline::CaptureEngineKind::CageChromium => CaptureEngine::CageChromium,
        pipeline::CaptureEngineKind::MacosSckVt => CaptureEngine::MacosSckVt,
        pipeline::CaptureEngineKind::ChromeFfmpeg => CaptureEngine::ChromeFfmpeg,
        pipeline::CaptureEngineKind::WaylandDmabuf => CaptureEngine::WaylandDmabuf,
        pipeline::CaptureEngineKind::Fake => CaptureEngine::Fake,
    };
    let mode = match b.capture_mode {
        pipeline::CaptureModeKind::Browser => CaptureMode::Browser,
        pipeline::CaptureModeKind::Fake => CaptureMode::Fake,
    };
    BrowserSessionStatus {
        active_session_id: b.active_session_id.clone(),
        standby_session_id: b.standby_session_id.clone(),
        active_started_at: b.active_started_at,
        switchover_interval_minutes: b.switchover_interval_minutes,
        switchover_in_progress: b.switchover_in_progress,
        viewer_fps: b.viewer_fps,
        viewer_heap_bytes: b.viewer_heap_bytes,
        last_viewer_error: b.last_viewer_error.clone(),
        last_heartbeat_at: b.last_heartbeat_at,
        capture_engine: EnumValue::from(engine),
        capture_mode: EnumValue::from(mode),
        viewer_url: b.viewer_url.clone(),
        effective_viewer_url: b.effective_viewer_url.clone(),
        hosted_viewer_ready: b.hosted_viewer_ready,
        viewer_connected: b.viewer_connected,
        viewer_count: b.viewer_count as u32,
        stream_viewer_count: b.stream_viewer_count as u32,
        browser_viewer_count: b.browser_viewer_count as u32,
        sessions: b
            .sessions
            .iter()
            .map(|s| ProtoViewerSessionInfo {
                session_id: s.session_id.clone(),
                mode: s.mode.clone(),
                is_stream: s.is_stream,
                variant: s.variant.clone(),
                label: s.label.clone(),
                fps: s.fps,
                heap_bytes: s.heap_bytes,
                last_heartbeat_at: s.last_heartbeat_at,
                last_error: s.last_error.clone(),
                ready: s.ready,
                lagging: s.lagging,
                lag_reason: s.lag_reason.clone(),
                build_id: s.build_id.clone(),
                ..Default::default()
            })
            .collect(),
        streamer_connected: b.streamer_connected,
        streamer_pid: b.streamer_pid,
        streamer_outdated: b.streamer_outdated,
        viewer_build_id: viewer_build_id.to_string(),
        viewer_outdated,
        ..Default::default()
    }
}

fn keys_to_proto(k: &db::SecretKeysSummary) -> StreamKeysStatus {
    StreamKeysStatus {
        youtube_key_set: k.youtube_key_set,
        twitch_key_set: k.twitch_key_set,
        youtube_oauth_set: k.youtube_oauth_set,
        twitch_oauth_set: k.twitch_oauth_set,
        youtube_channel_id: k.youtube_channel_id.clone(),
        twitch_channel: k.twitch_channel.clone(),
        file_output_path: k.file_output_path.clone(),
        youtube_refresh_set: k.youtube_refresh_set,
        youtube_client_configured: k.youtube_client_configured,
        twitch_refresh_set: k.twitch_refresh_set,
        twitch_client_configured: k.twitch_client_configured,
        youtube_channel_title: k.youtube_channel_title.clone(),
        ..Default::default()
    }
}

fn chat_to_proto(m: db::StoredChatMessage) -> ChatMessage {
    ChatMessage {
        id: m.id,
        platform: m.platform,
        author: m.author,
        author_badge: m.author_badge,
        text: m.text,
        timestamp: m.timestamp,
        is_command: m.is_command,
        ..Default::default()
    }
}

fn parse_capture_engine(raw: &str) -> pipeline::CaptureEngineKind {
    match raw {
        "gstreamer-wpe" => pipeline::CaptureEngineKind::GstreamerWpe,
        "cage-chromium" => pipeline::CaptureEngineKind::CageChromium,
        "macos-sck-vt" => pipeline::CaptureEngineKind::MacosSckVt,
        "chrome-ffmpeg" => pipeline::CaptureEngineKind::ChromeFfmpeg,
        "wayland-dmabuf" | "wayland" => pipeline::CaptureEngineKind::WaylandDmabuf,
        "fake" => pipeline::CaptureEngineKind::Fake,
        _ => pipeline::CaptureEngineKind::default_for_os(),
    }
}

fn parse_capture_mode(raw: &str) -> pipeline::CaptureModeKind {
    match raw {
        "fake" => pipeline::CaptureModeKind::Fake,
        _ => pipeline::CaptureModeKind::Browser,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();
    let cli = Cli::parse();

    if let Some(Commands::R2Snapshot { out, upload }) = cli.command {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()?;
        let (payload, _) = r2_snapshot::fetch_snapshot(&client, &cli.collector_url, 600)
            .await
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "Collector at {} unreachable, warming up, or returned empty summary",
                    cli.collector_url
                )
            })?;
        let pretty = serde_json::to_string_pretty(&payload)?;
        if let Some(path) = out {
            std::fs::write(&path, &pretty)?;
            println!("Wrote {} ({} bytes)", path.display(), pretty.len());
        } else if !upload {
            println!("{pretty}");
        }
        if upload {
            let cfg = r2_snapshot::R2SnapshotConfig::from_env().ok_or_else(|| {
                anyhow::anyhow!(
                    "Set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY to upload"
                )
            })?;
            let compact = serde_json::to_vec(&payload)?;
            r2_snapshot::put_r2_object(&client, &cfg, &compact, "application/json; charset=utf-8")
                .await?;
            println!(
                "Uploaded {}/{} ({} bytes)",
                cfg.bucket,
                cfg.key,
                compact.len()
            );
        }
        return Ok(());
    }

    let db = db::CoordinatorDb::open(&cli.db_path)?;

    if let Some(Commands::DailyPost { dry_run, publish }) = cli.command {
        let mut post = digest::generate_daily_digest(&cli.collector_url, &db, dry_run).await?;
        if !post.worth_publishing {
            println!(
                "=== Daily Recap Skipped ===\n{}",
                post.skip_reason
                    .as_deref()
                    .unwrap_or("No noteworthy events met publishing criteria.")
            );
            return Ok(());
        }
        println!("=== YouTube Community Post ===\n{}\n", post.youtube_post);
        println!("=== Twitch / Social Update ===\n{}\n", post.twitch_post);
        if publish && !dry_run {
            let sched = db
                .get_setting_json::<digest::DailyScheduleConfig>("daily_schedule")
                .unwrap_or_default();
            let outcome = digest::publish_daily_digest(&mut post, &db, &sched).await;
            println!(
                "=== Publish Outcome ===\n{}",
                serde_json::to_string_pretty(&outcome)?
            );
        }
        return Ok(());
    }

    let fifo_path = std::env::temp_dir().join("livemap-coordinator-audio.pcm");
    let audio = if !cli.streamer_url.trim().is_empty() {
        Arc::new(audio::AudioEngine::new_remote(
            cli.streamer_url.clone(),
            fifo_path,
        ))
    } else {
        Arc::new(audio::AudioEngine::new(
            &cli.music_dir,
            &cli.csd_dir,
            fifo_path,
        ))
    };
    let hosted_viewer_ready = get_viewer_asset("index.html").is_some();
    let streams = Arc::new(
        pipeline::StreamManager::new(
            cli.viewer_url.clone(),
            cli.collector_url.clone(),
            cli.public_url.clone(),
            hosted_viewer_ready,
            audio.fifo_path().to_path_buf(),
            cli.mediamtx_url.clone(),
            parse_capture_engine(&cli.capture_engine),
            parse_capture_mode(&cli.capture_mode),
            db.clone(),
        )
        .with_streamer_url(Some(cli.streamer_url.clone())),
    );

    // Detached livemap-streamer sync + startup desired-state auto-reconcile
    {
        let streams_sync = streams.clone();
        tokio::spawn(async move {
            // Brief delay so our own HTTP listener is ready for /viewer/ before resuming streams
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            streams_sync.reconcile_desired_outputs().await;
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut ticks: u64 = 0;
            loop {
                ticker.tick().await;
                ticks = ticks.wrapping_add(1);
                streams_sync.sync_from_streamer().await;
                // Periodically re-reconcile if any desired stream is not running (e.g. cold boot
                // network delay or detached streamer restart/crash).
                if ticks.is_multiple_of(15) && streams_sync.has_unstarted_desired_outputs() {
                    streams_sync.reconcile_desired_outputs().await;
                }
            }
        });
    }
    let chat = chat::ChatHub::new(db.clone(), audio.clone(), cli.collector_url.clone());
    let platform_sync = platform_api::PlatformSync::new(db.clone(), cli.collector_url.clone());
    let oauth = Arc::new(oauth::OAuthManager::new(db.clone()));

    let initial_view = db
        .get_setting_json::<ViewSettings>("view_state")
        .unwrap_or_default();
    let initial_overlay = db
        .get_setting_json::<OverlaySettings>("overlay_config")
        .unwrap_or_default();
    let initial_vertical_overlay = db
        .get_setting_json::<OverlaySettings>("vertical_overlay_config")
        .unwrap_or_default();
    let initial_schedule = db
        .get_setting_json::<digest::DailyScheduleConfig>("daily_schedule")
        .unwrap_or_default();
    let (viewer_cmd_tx, _) = broadcast::channel(64);
    let collector_health = Arc::new(RwLock::new(CollectorHealth {
        url: cli.collector_url.clone(),
        ..Default::default()
    }));
    let collector_queues: Arc<RwLock<Vec<pipeline::QueueMetric>>> =
        Arc::new(RwLock::new(Vec::new()));

    let initial_public_hostname = db
        .get_setting_json::<String>("public_hostname")
        .unwrap_or_else(|| {
            cli.hostname
                .clone()
                .or_else(|| std::env::var("LIVEMAP_HOSTNAME").ok())
                .unwrap_or_default()
        });

    let collector_proxy = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let timelapse_dir = cli
        .db_path
        .parent()
        .map(|p| p.join("timelapses"))
        .unwrap_or_else(|| PathBuf::from("db/timelapses"));
    let timelapse = timelapse::TimelapseManager::new(
        db.clone(),
        timelapse_dir,
        cli.music_dir.clone(),
        cli.public_url.clone(),
        cli.collector_url.clone(),
    );

    let polls = polls::PollManager::new(db.clone(), chat.clone(), cli.collector_url.clone());
    let guest = Arc::new(GuestHub::new(&db));

    let state = Arc::new(CoordinatorState {
        db: db.clone(),
        sysmon: sysmon::SystemMonitor::new(),
        dashboard_clients: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        audio: audio.clone(),
        streams: streams.clone(),
        chat,
        platform_sync,
        oauth,
        collector_url: cli.collector_url.clone(),
        collector_proxy,
        streamer_url: cli.streamer_url.clone(),
        public_url: cli.public_url.clone(),
        public_hostname: RwLock::new(initial_public_hostname),
        collector_health: collector_health.clone(),
        collector_queues: collector_queues.clone(),
        view: RwLock::new(initial_view),
        overlay: RwLock::new(initial_overlay),
        vertical_overlay: RwLock::new(initial_vertical_overlay),
        daily_schedule: RwLock::new(initial_schedule),
        timelapse,
        polls: polls.clone(),
        guest,
        viewer_cmd_tx,
    });

    {
        let st_weak = Arc::downgrade(&state);
        polls.set_on_change(Arc::new(move || {
            if let Some(st) = st_weak.upgrade() {
                st.broadcast_viewer_update(false);
            }
        }));
    }

    // Periodic Cloudflare R2 public snapshot publisher (for livemap.kmcd.dev explorer)
    r2_snapshot::spawn_r2_snapshot_publisher(cli.collector_url.clone());

    // Live BGP Collector health poller (immediate check + every 5s)
    {
        let health_ref = collector_health.clone();
        let queues_ref = collector_queues.clone();
        let collector_base = cli.collector_url.trim_end_matches('/').to_string();
        tokio::spawn(async move {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            let summary_url = format!("{collector_base}/livemap.v1.LiveMapService/GetSummary");
            let queues_url = format!("{collector_base}/metrics/queues");
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(5));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                if let Ok(qresp) = client.get(&queues_url).send().await
                    && qresp.status().is_success()
                    && let Ok(qs) = qresp.json::<Vec<pipeline::QueueMetric>>().await
                {
                    *queues_ref.write() = qs;
                }
                let started = std::time::Instant::now();
                let now = Utc::now().timestamp();
                match client
                    .post(&summary_url)
                    .json(&serde_json::json!({}))
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        let latency_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                        match resp.json::<serde_json::Value>().await {
                            Ok(val) => {
                                let mut h = health_ref.write();
                                h.reachable = true;
                                h.latency_ms = latency_ms;
                                h.loading_historical = val
                                    .get("loadingHistorical")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                h.messages_per_second = val
                                    .get("messagesPerSecond")
                                    .and_then(|v| v.as_f64())
                                    .unwrap_or(0.0);
                                h.ipv4_prefix_count =
                                    val.get("ipv4PrefixCount")
                                        .and_then(|v| v.as_u64())
                                        .unwrap_or(0) as u32;
                                h.ipv6_prefix_count =
                                    val.get("ipv6PrefixCount")
                                        .and_then(|v| v.as_u64())
                                        .unwrap_or(0) as u32;
                                h.asn_count =
                                    val.get("asnCount").and_then(|v| v.as_u64()).unwrap_or(0)
                                        as u32;
                                h.max_lag_seconds =
                                    val.get("maxLagSeconds")
                                        .and_then(|v| v.as_u64())
                                        .unwrap_or(0) as u32;
                                h.last_checked_at = now;
                                h.last_ok_at = now;
                                h.last_error.clear();
                            }
                            Err(e) => {
                                let mut h = health_ref.write();
                                h.reachable = false;
                                h.latency_ms = latency_ms;
                                h.last_checked_at = now;
                                h.last_error = format!("Invalid GetSummary JSON: {e}");
                            }
                        }
                    }
                    Ok(resp) => {
                        let mut h = health_ref.write();
                        h.reachable = false;
                        h.latency_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                        h.last_checked_at = now;
                        h.last_error =
                            format!("Collector returned HTTP {}", resp.status().as_u16());
                    }
                    Err(e) => {
                        let mut h = health_ref.write();
                        h.reachable = false;
                        h.latency_ms = 0;
                        h.last_checked_at = now;
                        h.last_error = format!("Unreachable ({e})");
                    }
                }
            }
        });
    }

    // Forward track changes to connected viewers so the live stream title updates automatically
    {
        let st = state.clone();
        let mut rx = audio.subscribe_track_changes();
        tokio::spawn(async move {
            while let Ok(track) = rx.recv().await {
                st.db.log_event(
                    "audio",
                    "info",
                    "mixer",
                    &format!("Now playing: {} ({} BPM)", track.title, track.bpm),
                    &serde_json::json!({ "track_id": track.id }),
                );
                st.broadcast_viewer_update(false);
            }
        });
    }

    // Periodic phased browser switchover & SQLite maintenance task
    {
        let st = state.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
            loop {
                ticker.tick().await;
                let browser = st.streams.browser_status();
                let elapsed_mins = (Utc::now().timestamp() - browser.active_started_at) / 60;
                let high_heap = browser.viewer_heap_bytes > 2_500_000_000;
                if !browser.switchover_in_progress
                    && (elapsed_mins >= browser.switchover_interval_minutes as i64 || high_heap)
                {
                    let reason = if high_heap {
                        "memory-guard"
                    } else {
                        "scheduled-switchover"
                    };
                    st.broadcast_viewer_update(true);
                    let _ = st.streams.trigger_browser_switchover(reason).await;
                }
                st.db.prune_old_records();

                // Automated daily recap publisher at configured UTC hour (once per UTC day)
                let sched = st.daily_schedule.read().clone();
                if sched.publishing_enabled
                    && sched.auto_publish
                    && Utc::now().hour() as u8 == sched.publish_hour_utc
                {
                    let today = Utc::now().format("%Y-%m-%d").to_string();
                    if !st
                        .db
                        .was_announced_recently("daily_post_run", &today, 86400)
                        && let Ok(mut post) =
                            digest::generate_daily_digest(&st.collector_url, &st.db, false).await
                    {
                        if post.worth_publishing {
                            st.db.mark_announced(
                                "daily_post_run",
                                &today,
                                "Scheduled daily recap published",
                            );
                            let _ = digest::publish_daily_digest(&mut post, &st.db, &sched).await;
                        } else {
                            let reason = post
                                .skip_reason
                                .clone()
                                .unwrap_or_else(|| "No noteworthy events".to_string());
                            let is_transient = reason.contains("unreachable")
                                || reason.contains("loading historical")
                                || reason.contains("zero live BGP telemetry");
                            if !is_transient {
                                // Quiet day with healthy collector: mark checked for today so we do not re-log every minute
                                st.db.mark_announced("daily_post_run", &today, &reason);
                                st.db.log_event(
                                    "digest",
                                    "info",
                                    "scheduler",
                                    &format!("Skipped scheduled daily recap ({today}): {reason}"),
                                    &serde_json::json!({ "date": today, "skip_reason": reason }),
                                );
                            } else if !st.db.was_announced_recently(
                                "daily_post_transient_skip",
                                &today,
                                1800,
                            ) {
                                st.db
                                    .mark_announced("daily_post_transient_skip", &today, &reason);
                                st.db.log_event(
                                    "digest",
                                    "warn",
                                    "scheduler",
                                    &format!("Deferred scheduled daily recap ({today}): {reason}"),
                                    &serde_json::json!({ "date": today, "skip_reason": reason }),
                                );
                            }
                        }
                    }
                }

                // Automated daily 24h heatmap timelapse render (and optional YouTube upload)
                let tl_sched = st.timelapse.schedule();
                if tl_sched.enabled && Utc::now().hour() as u8 == tl_sched.hour_utc {
                    let today = Utc::now().format("%Y-%m-%d").to_string();
                    if !st
                        .db
                        .was_announced_recently("daily_timelapse_run", &today, 86400)
                    {
                        st.db.mark_announced(
                            "daily_timelapse_run",
                            &today,
                            "Scheduled daily heatmap timelapse triggered",
                        );
                        let dry_run = !tl_sched.auto_upload;
                        let _ = st.timelapse.trigger(
                            dry_run,
                            tl_sched.hours,
                            tl_sched.duration_sec,
                            Some(tl_sched.privacy.clone()),
                            "scheduler",
                        );
                    }
                }
            }
        });
    }

    // Reap any orphaned headless preview Chromium processes from prior runs
    cdp_capture::cleanup_orphaned_screenshot_browsers();

    // Periodic idle preview screenshot worker: runs at most once every 5 minutes and ONLY when
    // at least one dashboard client is connected (live streams already push frames continuously
    // with zero extra Chrome launches).
    {
        let streams_preview = streams.clone();
        let clients_preview = state.dashboard_clients.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Skip immediate boot tick so startup never spikes CPU/GPU with headless Chrome
            ticker.tick().await;
            loop {
                ticker.tick().await;
                if clients_preview.load(std::sync::atomic::Ordering::Relaxed) > 0 {
                    streams_preview.capture_idle_previews_if_needed().await;
                }
            }
        });
    }

    // Stream & infrastructure error push monitor (ntfy)
    {
        let st = state.clone();
        tokio::spawn(async move {
            run_stream_error_notifier_loop(st).await;
        });
    }

    let rpc_impl = Arc::new(CoordinatorRpcImpl {
        state: state.clone(),
    });
    let reflector =
        connectrpc_reflection::Reflector::from_descriptor_set_bytes(FILE_DESCRIPTOR_SET)?;
    let rpc_router = connectrpc_reflection::install(connectrpc::Router::new(), reflector);
    let rpc_router = rpc_impl.register(rpc_router);

    let allow_origin = if cli.cors_origin == "*" {
        AllowOrigin::any()
    } else {
        AllowOrigin::exact(cli.cors_origin.parse::<HeaderValue>()?)
    };
    let cors = CorsLayer::new()
        .allow_origin(allow_origin)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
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

    // Plain HTTP routes are strictly limited to binary preview images, OAuth browser redirects,
    // and embedded viewer/dashboard assets. All control-plane API calls go through ConnectRPC.
    let api_router = axum::Router::new()
        .route("/api/preview.jpg", get(api_get_preview))
        .route("/api/timelapse/{name}", get(api_get_timelapse))
        .route("/api/oauth/youtube/start", get(api_oauth_youtube_start))
        .route(
            "/api/oauth/youtube/callback",
            get(api_oauth_youtube_callback),
        )
        .route("/api/oauth/twitch/start", get(api_oauth_twitch_start))
        .route("/api/oauth/twitch/callback", get(api_oauth_twitch_callback))
        .route("/viewer", get(serve_embedded_viewer_root))
        .route("/viewer/", get(serve_embedded_viewer_root))
        .route("/viewer/{*path}", get(serve_embedded_viewer_subpath))
        .route("/assets/{*path}", get(serve_embedded_viewer_assets))
        .route(
            "/livemap.v1.LiveMapService/{method}",
            axum::routing::any(proxy_collector_rpc),
        )
        .route(
            "/summary.v1.SummaryService/{method}",
            axum::routing::any(proxy_collector_rpc),
        )
        .with_state(state.clone());

    let mut allowed_ws_origins = vec![
        "http://127.0.0.1:5173".to_string(),
        "http://localhost:5173".to_string(),
        "http://127.0.0.1:5174".to_string(),
        "http://localhost:5174".to_string(),
    ];
    if !cli.public_url.trim().is_empty() {
        allowed_ws_origins.push(cli.public_url.trim_end_matches('/').to_string());
    }
    let ws_config = WebSocketConfig::new().with_allowed_origins(allowed_ws_origins);
    let rpc_service = ConnectRpcService::new(rpc_router).with_websocket(ws_config);
    let app = axum::Router::new()
        .merge(api_router)
        .route(
            "/coordinator.v1.CoordinatorService/{method}",
            axum::routing::any_service(rpc_service.clone()),
        )
        .route(
            "/grpc.reflection.v1.ServerReflection/{method}",
            axum::routing::any_service(rpc_service),
        )
        .fallback(serve_embedded_dashboard)
        .layer(cors);

    let addr: std::net::SocketAddr = cli.listen.parse()?;
    let browser_info = streams.browser_status();
    log::info!(
        "livemap-coordinator listening on http://{addr} (collector={}, viewer={}, hosted_viewer={}, engine={:?})",
        cli.collector_url,
        browser_info.effective_viewer_url,
        browser_info.hosted_viewer_ready,
        browser_info.capture_engine
    );
    db.log_event(
        "stream",
        "info",
        "system",
        &format!("Coordinator started on {addr}"),
        &serde_json::json!({ "collector_url": cli.collector_url }),
    );

    let listener = tokio::net::TcpListener::bind(addr).await?;
    connectrpc::axum::serve(listener, app).await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GuestFeedSettings {
    #[serde(default = "default_guest_layout")]
    layout: String,
    #[serde(default = "default_guest_corner")]
    pip_corner: String,
    #[serde(default = "default_guest_scale")]
    pip_scale_pct: u32,
    #[serde(default)]
    label: String,
    #[serde(default)]
    mirror: bool,
    #[serde(default = "default_guest_duck_db")]
    duck_db: f32,
    #[serde(default = "default_guest_mic_gain")]
    mic_gain: f32,
    #[serde(default = "default_guest_delay_ms")]
    audio_delay_ms: u32,
    #[serde(default = "default_guest_show_hud")]
    show_hud_on_full: bool,
}

fn default_guest_layout() -> String {
    "camera_pip".to_string()
}
fn default_guest_corner() -> String {
    "bottom_right".to_string()
}
fn default_guest_scale() -> u32 {
    28
}
fn default_guest_duck_db() -> f32 {
    -14.0
}
fn default_guest_mic_gain() -> f32 {
    1.0
}
fn default_guest_delay_ms() -> u32 {
    150
}
fn default_guest_show_hud() -> bool {
    true
}

impl Default for GuestFeedSettings {
    fn default() -> Self {
        Self {
            layout: default_guest_layout(),
            pip_corner: default_guest_corner(),
            pip_scale_pct: default_guest_scale(),
            label: "Kevin".to_string(),
            mirror: false,
            duck_db: default_guest_duck_db(),
            mic_gain: default_guest_mic_gain(),
            audio_delay_ms: default_guest_delay_ms(),
            show_hud_on_full: default_guest_show_hud(),
        }
    }
}

impl GuestFeedSettings {
    fn sanitized(mut self) -> Self {
        self.layout = match self.layout.trim() {
            "map_only" | "camera_pip" | "map_pip" | "camera_full" => self.layout.trim().to_string(),
            _ => default_guest_layout(),
        };
        self.pip_corner = match self.pip_corner.trim() {
            "top_left" | "top_right" | "bottom_left" | "bottom_right" => {
                self.pip_corner.trim().to_string()
            }
            _ => default_guest_corner(),
        };
        self.pip_scale_pct = self.pip_scale_pct.clamp(16, 48);
        self.label = self.label.trim().chars().take(48).collect();
        self.duck_db = self.duck_db.clamp(-36.0, 0.0);
        self.mic_gain = self.mic_gain.clamp(0.0, 2.5);
        self.audio_delay_ms = self.audio_delay_ms.min(800);
        self
    }
}

#[derive(Default)]
struct GuestLiveState {
    active: bool,
    publisher_id: String,
    video_active: bool,
    audio_active: bool,
    audio_muted: bool,
    publisher_tx: Option<tokio::sync::mpsc::Sender<ProtoGuestSignal>>,
}

struct GuestHub {
    settings: RwLock<GuestFeedSettings>,
    live: RwLock<GuestLiveState>,
    viewers: RwLock<std::collections::HashMap<String, tokio::sync::mpsc::Sender<ProtoGuestSignal>>>,
}

impl GuestHub {
    fn new(db: &db::CoordinatorDb) -> Self {
        let initial = db
            .get_setting_json::<GuestFeedSettings>("guest_feed_config")
            .unwrap_or_default()
            .sanitized();
        Self {
            settings: RwLock::new(initial),
            live: RwLock::new(GuestLiveState::default()),
            viewers: RwLock::new(std::collections::HashMap::new()),
        }
    }

    fn snapshot_proto(&self) -> ProtoGuestFeedConfig {
        let s = self.settings.read().clone();
        let l = self.live.read();
        let viewer_count = self.viewers.read().len() as u32;
        ProtoGuestFeedConfig {
            active: l.active,
            layout: s.layout,
            pip_corner: s.pip_corner,
            pip_scale_pct: s.pip_scale_pct,
            label: s.label,
            mirror: s.mirror,
            duck_db: s.duck_db,
            mic_gain: s.mic_gain,
            audio_delay_ms: s.audio_delay_ms,
            audio_muted: l.audio_muted,
            video_active: l.video_active,
            audio_active: l.audio_active,
            publisher_id: l.publisher_id.clone(),
            connected_viewers: viewer_count,
            show_hud_on_full: s.show_hud_on_full,
            ..Default::default()
        }
    }

    fn audio_mix_params(&self) -> (f32, f32, u32, bool) {
        let s = self.settings.read();
        let l = self.live.read();
        (s.duck_db, s.mic_gain, s.audio_delay_ms, l.audio_muted)
    }

    fn update_settings(
        &self,
        next: GuestFeedSettings,
        audio_muted: bool,
        db: &db::CoordinatorDb,
    ) -> ProtoGuestFeedConfig {
        let clean = next.sanitized();
        *self.settings.write() = clean.clone();
        self.live.write().audio_muted = audio_muted;
        let _ = db.set_setting_json("guest_feed_config", &clean);
        self.snapshot_proto()
    }

    fn register_viewer(&self, sid: String, tx: tokio::sync::mpsc::Sender<ProtoGuestSignal>) {
        self.viewers.write().insert(sid.clone(), tx);
        let pub_info = {
            let l = self.live.read();
            if l.active {
                l.publisher_tx
                    .clone()
                    .map(|ptx| (l.publisher_id.clone(), ptx))
            } else {
                None
            }
        };
        if let Some((pub_id, ptx)) = pub_info {
            let _ = ptx.try_send(ProtoGuestSignal {
                publisher_id: pub_id,
                viewer_session_id: sid,
                kind: "viewer_joined".to_string(),
                payload_json: String::new(),
                ..Default::default()
            });
        }
    }

    fn unregister_viewer(&self, sid: &str) {
        self.viewers.write().remove(sid);
        let pub_info = {
            let l = self.live.read();
            if l.active {
                l.publisher_tx
                    .clone()
                    .map(|ptx| (l.publisher_id.clone(), ptx))
            } else {
                None
            }
        };
        if let Some((pub_id, ptx)) = pub_info {
            let _ = ptx.try_send(ProtoGuestSignal {
                publisher_id: pub_id,
                viewer_session_id: sid.to_string(),
                kind: "viewer_left".to_string(),
                payload_json: String::new(),
                ..Default::default()
            });
        }
    }

    fn register_publisher(
        &self,
        publisher_id: String,
        video_active: bool,
        audio_active: bool,
        tx: tokio::sync::mpsc::Sender<ProtoGuestSignal>,
    ) -> Vec<String> {
        {
            let mut l = self.live.write();
            l.active = true;
            l.publisher_id = publisher_id;
            l.video_active = video_active;
            l.audio_active = audio_active;
            l.publisher_tx = Some(tx);
        }
        self.viewers.read().keys().cloned().collect()
    }

    fn unregister_publisher(&self, publisher_id: &str) -> bool {
        let cleared = {
            let mut l = self.live.write();
            if l.publisher_id == publisher_id {
                l.active = false;
                l.publisher_id.clear();
                l.video_active = false;
                l.audio_active = false;
                l.audio_muted = false;
                l.publisher_tx = None;
                true
            } else {
                false
            }
        };
        if cleared {
            let vtxs: Vec<(String, tokio::sync::mpsc::Sender<ProtoGuestSignal>)> = self
                .viewers
                .read()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            for (sid, vtx) in vtxs {
                let _ = vtx.try_send(ProtoGuestSignal {
                    publisher_id: publisher_id.to_string(),
                    viewer_session_id: sid,
                    kind: "publisher_ended".to_string(),
                    payload_json: String::new(),
                    ..Default::default()
                });
            }
        }
        cleared
    }

    fn route_signal_to_viewer(&self, sig: ProtoGuestSignal) {
        let tx = self.viewers.read().get(&sig.viewer_session_id).cloned();
        if let Some(vtx) = tx {
            let _ = vtx.try_send(sig);
        }
    }

    fn route_signal_to_publisher(&self, sig: ProtoGuestSignal) {
        let tx = self.live.read().publisher_tx.clone();
        if let Some(ptx) = tx {
            let _ = ptx.try_send(sig);
        }
    }
}

#[derive(Debug, Clone)]
struct StreamAlertSpec {
    key: String,
    title: String,
    body: String,
    tags: &'static str,
    dwell_secs: i64,
    recovery_title: String,
    recovery_body: String,
    path_suffix: &'static str,
    stream_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StreamAlertEmission {
    title: String,
    body: String,
    tags: &'static str,
    priority: &'static str,
    path_suffix: &'static str,
    stream_url: Option<String>,
}

#[derive(Debug, Clone)]
struct TrackedAlertState {
    first_seen_at: i64,
    last_sent_at: Option<i64>,
    recovery_title: String,
    recovery_body: String,
    path_suffix: &'static str,
    stream_url: Option<String>,
}

struct StreamAlertTracker {
    repeat_cooldown_secs: i64,
    active: std::collections::HashMap<String, TrackedAlertState>,
}

impl StreamAlertTracker {
    fn new(repeat_cooldown_secs: i64) -> Self {
        Self {
            repeat_cooldown_secs,
            active: std::collections::HashMap::new(),
        }
    }

    fn evaluate(
        &mut self,
        now: i64,
        specs: Vec<StreamAlertSpec>,
        silent_clear_prefixes: &[String],
    ) -> Vec<StreamAlertEmission> {
        let mut emissions = Vec::new();
        let mut current_keys: std::collections::HashSet<String> = std::collections::HashSet::new();

        for spec in specs {
            current_keys.insert(spec.key.clone());
            let entry = self
                .active
                .entry(spec.key)
                .or_insert_with(|| TrackedAlertState {
                    first_seen_at: now,
                    last_sent_at: None,
                    recovery_title: spec.recovery_title.clone(),
                    recovery_body: spec.recovery_body.clone(),
                    path_suffix: spec.path_suffix,
                    stream_url: spec.stream_url.clone(),
                });
            entry.recovery_title = spec.recovery_title;
            entry.recovery_body = spec.recovery_body;
            entry.path_suffix = spec.path_suffix;
            entry.stream_url = spec.stream_url.clone();

            let dwelled = now - entry.first_seen_at >= spec.dwell_secs;
            let due = match entry.last_sent_at {
                None => dwelled,
                Some(prev) => now - prev >= self.repeat_cooldown_secs,
            };
            if due {
                entry.last_sent_at = Some(now);
                emissions.push(StreamAlertEmission {
                    title: spec.title,
                    body: spec.body,
                    tags: spec.tags,
                    priority: "high",
                    path_suffix: spec.path_suffix,
                    stream_url: spec.stream_url,
                });
            }
        }

        let cleared: Vec<String> = self
            .active
            .keys()
            .filter(|k| !current_keys.contains(*k))
            .cloned()
            .collect();
        for key in cleared {
            if let Some(prev) = self.active.remove(&key)
                && prev.last_sent_at.is_some()
                && !silent_clear_prefixes
                    .iter()
                    .any(|p| key.starts_with(p.as_str()))
            {
                emissions.push(StreamAlertEmission {
                    title: prev.recovery_title,
                    body: prev.recovery_body,
                    tags: "white_check_mark",
                    priority: "default",
                    path_suffix: prev.path_suffix,
                    stream_url: prev.stream_url,
                });
            }
        }

        emissions
    }
}

fn resolve_output_stream_url(
    o: &pipeline::OutputRuntimeStatus,
    keys: &db::SecretKeysSummary,
) -> Option<String> {
    match o.kind {
        pipeline::OutputKind::Youtube => {
            if !o.live_url.trim().is_empty() {
                Some(o.live_url.trim().to_string())
            } else {
                let ch = keys.youtube_channel_id.trim();
                if !ch.is_empty() {
                    Some(format!("https://www.youtube.com/channel/{ch}/live"))
                } else {
                    None
                }
            }
        }
        pipeline::OutputKind::Twitch => {
            let ch = keys
                .twitch_channel
                .trim()
                .trim_start_matches('#')
                .to_ascii_lowercase();
            if !ch.is_empty() {
                Some(format!("https://www.twitch.tv/{ch}"))
            } else {
                None
            }
        }
        pipeline::OutputKind::File | pipeline::OutputKind::Fake => None,
    }
}

async fn run_stream_error_notifier_loop(state: Arc<CoordinatorState>) {
    let started_at = Utc::now().timestamp();
    let mut tracker = StreamAlertTracker::new(900);
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(10));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        ticker.tick().await;
        let now = Utc::now().timestamp();
        // Skip the first 30s after coordinator startup so daemons and health probes settle.
        if now - started_at < 30 {
            continue;
        }

        let outputs = state.streams.list_outputs();
        let browser = state.streams.browser_status();
        let collector = state.collector_health.read().clone();
        let platform_health = state.platform_sync.get_platform_health();
        let keys = state.db.get_keys_summary();

        let mut specs: Vec<StreamAlertSpec> = Vec::new();
        let mut silent_clear_prefixes: Vec<String> = Vec::new();

        for o in &outputs {
            if o.kind == pipeline::OutputKind::Fake {
                continue;
            }
            if o.state == pipeline::RunState::Stopped {
                // If an output was intentionally stopped, clear any prior incident quietly.
                silent_clear_prefixes.push(format!("output:{}:", o.id));
                continue;
            }
            let stream_url = resolve_output_stream_url(o, &keys);
            match o.state {
                pipeline::RunState::Error => {
                    let detail = if o.last_error.trim().is_empty() {
                        "Output entered Error state.".to_string()
                    } else {
                        o.last_error.clone()
                    };
                    specs.push(StreamAlertSpec {
                        key: format!("output:{}:error", o.id),
                        title: format!("Stream Error · {}", o.name),
                        body: detail,
                        tags: "rotating_light,tv",
                        dwell_secs: 0,
                        recovery_title: format!("Stream Recovered · {}", o.name),
                        recovery_body: format!("{} is running again.", o.name),
                        path_suffix: "/streams",
                        stream_url: stream_url.clone(),
                    });
                }
                pipeline::RunState::Reconnecting => {
                    let detail = if o.last_error.trim().is_empty() {
                        "Output has been reconnecting for over 45s.".to_string()
                    } else {
                        o.last_error.clone()
                    };
                    specs.push(StreamAlertSpec {
                        key: format!("output:{}:reconnecting", o.id),
                        title: format!("Stream Reconnecting · {}", o.name),
                        body: detail,
                        tags: "warning,tv",
                        dwell_secs: 45,
                        recovery_title: format!("Stream Reconnected · {}", o.name),
                        recovery_body: format!("{} finished reconnecting.", o.name),
                        path_suffix: "/streams",
                        stream_url: stream_url.clone(),
                    });
                }
                pipeline::RunState::Running => {
                    if o.in_standby_slate {
                        specs.push(StreamAlertSpec {
                            key: format!("output:{}:slate", o.id),
                            title: format!("Standby Slate · {}", o.name),
                            body: "Browser capture dropped to standby slate for over 30s."
                                .to_string(),
                            tags: "warning,tv",
                            dwell_secs: 30,
                            recovery_title: format!("Live Video Restored · {}", o.name),
                            recovery_body: format!("{} exited standby slate.", o.name),
                            path_suffix: "/streams",
                            stream_url: stream_url.clone(),
                        });
                    }
                    let uptime_sec = now.saturating_sub(o.started_at);
                    if uptime_sec >= 90
                        && let Some(h) = platform_health.get(&o.id)
                        && matches!(h.status.as_str(), "bad" | "no_data")
                    {
                        let detail = if h.detail.trim().is_empty() {
                            format!("Platform reports {} while encoder is running.", h.status)
                        } else {
                            h.detail.clone()
                        };
                        specs.push(StreamAlertSpec {
                            key: format!("output:{}:platform_health", o.id),
                            title: format!("Ingest Health ({}) · {}", h.status, o.name),
                            body: detail,
                            tags: "warning,tv",
                            dwell_secs: 60,
                            recovery_title: format!("Ingest Health OK · {}", o.name),
                            recovery_body: format!("{} ingest health returned to normal.", o.name),
                            path_suffix: "/streams",
                            stream_url: stream_url.clone(),
                        });
                    }
                }
                pipeline::RunState::Starting | pipeline::RunState::Stopped => {}
            }
        }

        if !browser.streamer_connected {
            specs.push(StreamAlertSpec {
                key: "infra:streamer_disconnected".to_string(),
                title: "Streamer Disconnected".to_string(),
                body: "livemap-streamer daemon is unreachable from coordinator.".to_string(),
                tags: "rotating_light,warning",
                dwell_secs: 20,
                recovery_title: "Streamer Reconnected".to_string(),
                recovery_body: "livemap-streamer daemon is reachable again.".to_string(),
                path_suffix: "/streams",
                stream_url: None,
            });
        }

        if collector.last_checked_at > 0 && !collector.reachable {
            let detail = if collector.last_error.trim().is_empty() {
                "bgp-collector health check failed.".to_string()
            } else {
                collector.last_error.clone()
            };
            specs.push(StreamAlertSpec {
                key: "infra:collector_unreachable".to_string(),
                title: "Collector Unreachable".to_string(),
                body: detail,
                tags: "rotating_light,globe_with_meridians",
                dwell_secs: 30,
                recovery_title: "Collector Reconnected".to_string(),
                recovery_body: "bgp-collector health check is passing again.".to_string(),
                path_suffix: "/health",
                stream_url: None,
            });
        }

        let emissions = tracker.evaluate(now, specs, &silent_clear_prefixes);
        for alert in emissions {
            state
                .chat
                .send_stream_alert(
                    &alert.title,
                    &alert.body,
                    alert.tags,
                    alert.priority,
                    alert.path_suffix,
                    alert.stream_url.as_deref(),
                )
                .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_http_for_lan_and_direct_ports_and_https_for_public_domains() {
        let mut h = HeaderMap::new();
        h.insert(
            axum::http::header::HOST,
            HeaderValue::from_static("192.168.91.51:50052"),
        );
        assert_eq!(
            infer_request_origin(&h, "http://127.0.0.1:50052"),
            "http://192.168.91.51:50052"
        );

        let mut h_ekans = HeaderMap::new();
        h_ekans.insert(
            axum::http::header::HOST,
            HeaderValue::from_static("ekans:50052"),
        );
        assert_eq!(
            infer_request_origin(&h_ekans, "http://127.0.0.1:50052"),
            "http://ekans:50052"
        );

        let mut h_pub = HeaderMap::new();
        h_pub.insert(
            axum::http::header::HOST,
            HeaderValue::from_static("studio.kmcd.dev"),
        );
        assert_eq!(
            infer_request_origin(&h_pub, "http://127.0.0.1:50052"),
            "https://studio.kmcd.dev"
        );

        let mut h_proxied = HeaderMap::new();
        h_proxied.insert("x-forwarded-host", HeaderValue::from_static("ekans.local"));
        h_proxied.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        assert_eq!(
            infer_request_origin(&h_proxied, "http://127.0.0.1:50052"),
            "https://ekans.local"
        );
    }

    #[test]
    fn rewrites_loopback_collector_url_for_remote_browser_clients() {
        assert_eq!(
            browser_facing_collector_url("http://127.0.0.1:50051", "http://192.168.91.51:50052"),
            "http://192.168.91.51:50052"
        );
        assert_eq!(
            browser_facing_collector_url(
                "http://127.0.0.1:50051",
                "https://livemap.local.squirrels.dk"
            ),
            "https://livemap.local.squirrels.dk"
        );
        assert_eq!(
            browser_facing_collector_url("http://127.0.0.1:50051", "http://127.0.0.1:50052"),
            "http://127.0.0.1:50051"
        );
        assert_eq!(
            browser_facing_collector_url(
                "https://collector.kmcd.dev",
                "https://livemap.local.squirrels.dk"
            ),
            "https://collector.kmcd.dev"
        );
    }

    #[test]
    fn normalizes_configured_public_hostnames() {
        assert_eq!(
            normalize_public_origin("studio.kmcd.dev").as_deref(),
            Some("https://studio.kmcd.dev")
        );
        assert_eq!(
            normalize_public_origin("https://studio.kmcd.dev/streams").as_deref(),
            Some("https://studio.kmcd.dev")
        );
        assert_eq!(
            normalize_public_origin("ekans:50052").as_deref(),
            Some("http://ekans:50052")
        );
        assert_eq!(
            normalize_public_origin("192.168.91.51:50052").as_deref(),
            Some("http://192.168.91.51:50052")
        );
        assert_eq!(normalize_public_origin("   "), None);
    }

    #[test]
    fn stream_alert_tracker_handles_dwell_dedup_and_recovery() {
        let mut tracker = StreamAlertTracker::new(900);
        let slate_spec = || StreamAlertSpec {
            key: "output:yt1:slate".to_string(),
            title: "Standby Slate · YouTube".to_string(),
            body: "Browser capture dropped to standby slate.".to_string(),
            tags: "warning,tv",
            dwell_secs: 30,
            recovery_title: "Live Video Restored · YouTube".to_string(),
            recovery_body: "YouTube exited standby slate.".to_string(),
            path_suffix: "/streams",
            stream_url: Some("https://www.youtube.com/watch?v=4t4AQ15yj1M".to_string()),
        };

        // First seen at t=100: below 30s dwell, no alert yet.
        assert!(tracker.evaluate(100, vec![slate_spec()], &[]).is_empty());
        assert!(tracker.evaluate(120, vec![slate_spec()], &[]).is_empty());

        // At t=130 (30s dwell reached): emits high-priority alert once.
        let fired = tracker.evaluate(130, vec![slate_spec()], &[]);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].title, "Standby Slate · YouTube");
        assert_eq!(fired[0].priority, "high");
        assert_eq!(
            fired[0].stream_url.as_deref(),
            Some("https://www.youtube.com/watch?v=4t4AQ15yj1M")
        );

        // Still active before 900s repeat cooldown: no duplicate alert.
        assert!(tracker.evaluate(500, vec![slate_spec()], &[]).is_empty());

        // Cleared cleanly: emits a single recovery alert.
        let recovered = tracker.evaluate(520, vec![], &[]);
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].title, "Live Video Restored · YouTube");
        assert_eq!(recovered[0].priority, "default");
        assert_eq!(
            recovered[0].stream_url.as_deref(),
            Some("https://www.youtube.com/watch?v=4t4AQ15yj1M")
        );

        // Immediate error (dwell=0), then manually stopped -> clears silently without recovery.
        let err_spec = StreamAlertSpec {
            key: "output:tw1:error".to_string(),
            title: "Stream Error · Twitch".to_string(),
            body: "RTMP pipe broken".to_string(),
            tags: "rotating_light,tv",
            dwell_secs: 0,
            recovery_title: "Stream Recovered · Twitch".to_string(),
            recovery_body: "Twitch is running again.".to_string(),
            path_suffix: "/streams",
            stream_url: Some("https://www.twitch.tv/sudorandom".to_string()),
        };
        assert_eq!(tracker.evaluate(600, vec![err_spec], &[]).len(), 1);
        assert!(
            tracker
                .evaluate(610, vec![], &["output:tw1:".to_string()])
                .is_empty()
        );
    }
}
