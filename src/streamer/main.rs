#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use chrono::Utc;
use clap::Parser;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex as AsyncMutex, broadcast};

#[path = "../coordinator/audio.rs"]
mod audio;
#[path = "../coordinator/cdp_capture.rs"]
mod cdp_capture;
mod flv_fanout;
mod wayland_capture;

#[derive(Parser, Debug)]
#[command(
    name = "livemap-streamer",
    about = "Detached media plane daemon owning FFmpeg RTMP/file encoders, crossfading audio mixer, and self-healing capture"
)]
struct Cli {
    #[arg(long, default_value = "127.0.0.1:50053")]
    listen: String,
    #[arg(long, default_value = "/tmp/livemap-coordinator-audio.pcm")]
    coordinator_audio_fifo: PathBuf,
    #[arg(long, default_value = "music/out")]
    music_dir: PathBuf,
    #[arg(long, default_value = "music/tracks")]
    csd_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamerStartRequest {
    pub id: String,
    pub name: String,
    pub kind: String, // "youtube" | "twitch" | "file" | "fake"
    pub variant: String,
    pub resolution: String,
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub target_url: String,
    #[serde(default)]
    pub stream_key: Option<String>,
    pub viewer_url: String,
    pub capture_mode: String,   // "browser" | "fake"
    pub capture_engine: String, // "chrome-ffmpeg" | "macos-sck-vt" | "fake" | ...
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct QueueMetric {
    pub id: String,
    pub label: String,
    pub group: String,
    pub current: u64,
    pub capacity: u64,
    pub unit: String, // "bytes" | "items"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamerOutputStatus {
    pub id: String,
    pub state: String, // "Running" | "Stopped" | "Error"
    pub fps: u32,
    #[serde(default)]
    pub target_fps: u32,
    pub bitrate_kbps: u32,
    #[serde(default)]
    pub speed: f32,
    pub dropped_frames: u64,
    #[serde(default)]
    pub recent_dropped_frames: u64,
    pub started_at: i64,
    pub last_error: String,
    pub last_command: String,
    pub last_exit_code: Option<i32>,
    pub recent_logs: Vec<String>,
    pub in_standby_slate: bool,
    #[serde(default)]
    pub queues: Vec<QueueMetric>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StreamerPreviewMeta {
    pub available: bool,
    pub captured_at: i64,
    pub source: String,
    pub last_error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StreamerDualPreviewMeta {
    pub horizontal: StreamerPreviewMeta,
    pub vertical: StreamerPreviewMeta,
}

struct RunningOutput {
    child: Child,
    wf_recorder: Option<Child>,
    wf_stderr_task: Option<tokio::task::JoinHandle<()>>,
    rtmp_relay: Option<Child>,
    rtmp_relay_stderr_task: Option<tokio::task::JoinHandle<()>>,
    video_fifo_path: Option<PathBuf>,
    video_fifo_probe: Option<std::fs::File>,
    pacer_stop: Option<tokio::sync::watch::Sender<bool>>,
    pacer_task: Option<tokio::task::JoinHandle<()>>,
    shared_variant: Option<String>,
    audio_task: Option<tokio::task::JoinHandle<()>>,
    audio_fifo_path: Option<PathBuf>,
    audio_fifo_probe: Option<std::fs::File>,
}

enum AttachedSource {
    Wayland {
        variant: String,
        vaapi_dev: String,
        flv: Arc<flv_fanout::FlvBroadcaster>,
        src_w: u32,
        src_h: u32,
        src_fps: u32,
        src_bitrate_kbps: u32,
        in_slate: bool,
    },
    Cdp {
        variant: String,
        frame_store: cdp_capture::SharedFrameStore,
        in_slate: bool,
        src_w: u32,
        src_h: u32,
    },
}

struct SharedBrowserSource {
    variant: String,
    width: u32,
    height: u32,
    fps: u32,
    bitrate_kbps: u32,
    viewer_url: String,
    frame_store: cdp_capture::SharedFrameStore,
    in_slate: Arc<AtomicBool>,
    subscriber_ids: Arc<RwLock<HashSet<String>>>,
    subscribers: HashMap<String, (u32, u32, u32, u32)>,
    cdp: Option<cdp_capture::CdpSessionHandle>,
    wayland: Option<wayland_capture::WaylandSessionHandle>,
}

struct StreamerState {
    started_at: i64,
    binary_fingerprint: String,
    outputs: Arc<RwLock<HashMap<String, StreamerOutputStatus>>>,
    running: Arc<AsyncMutex<HashMap<String, RunningOutput>>>,
    shared_sources: Arc<AsyncMutex<HashMap<String, SharedBrowserSource>>>,
    audio_tx: broadcast::Sender<Arc<Vec<u8>>>,
    audio_ring: Arc<parking_lot::Mutex<VecDeque<u8>>>,
    audio_ring_capacity: u64,
    audio_broadcast_capacity: u64,
    coord_audio_fifo_path: PathBuf,
    audio: Arc<audio::AudioEngine>,
    guest_audio: Arc<parking_lot::Mutex<GuestAudioMixer>>,
    shutdown_tx: tokio::sync::watch::Sender<bool>,
    preview_h: Arc<RwLock<Option<Vec<u8>>>>,
    preview_h_meta: Arc<RwLock<StreamerPreviewMeta>>,
    preview_v: Arc<RwLock<Option<Vec<u8>>>>,
    preview_v_meta: Arc<RwLock<StreamerPreviewMeta>>,
    preview_last_viewed: Arc<AtomicI64>,
}

fn canonical_variant_key(variant: &str, width: u32, height: u32) -> &'static str {
    if height > width || variant.eq_ignore_ascii_case("vertical") {
        "vertical"
    } else if variant.eq_ignore_ascii_case("clean") {
        "clean"
    } else {
        "standard"
    }
}

fn canonical_shared_viewer_url(raw_url: &str, variant: &str) -> String {
    let label = match variant {
        "vertical" => "Vertical 9:16",
        "clean" => "Clean 16:9",
        _ => "Standard 16:9",
    };
    let (base, query) = match raw_url.split_once('?') {
        Some((b, q)) => (b, q),
        None => (raw_url, ""),
    };
    let mut parts: Vec<String> = query
        .split('&')
        .filter(|kv| {
            !kv.is_empty() && !kv.starts_with("session=") && !kv.starts_with("sessionMode=")
        })
        .map(|s| s.to_string())
        .collect();
    parts.push(format!("session=shared-{variant}"));
    parts.push(format!("sessionMode=output:{variant}:{label}"));
    format!("{base}?{}", parts.join("&"))
}

fn current_binary_fingerprint() -> String {
    let Ok(exe) = std::env::current_exe() else {
        return String::new();
    };
    let Ok(meta) = std::fs::metadata(&exe) else {
        return String::new();
    };
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{mtime}:{}", meta.len())
}

fn has_gst_rtmp2_relay() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        if std::env::var("LIVEMAP_RTMP2_RELAY")
            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
            .unwrap_or(false)
        {
            return false;
        }
        #[cfg(unix)]
        {
            let has_launch = std::process::Command::new("which")
                .arg("gst-launch-1.0")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if !has_launch {
                return false;
            }
            let has_sink = std::process::Command::new("gst-inspect-1.0")
                .arg("rtmp2sink")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if has_sink {
                log::info!(
                    "[streamer] GStreamer rtmp2sink relay enabled for rtmps:// outputs (async ACK drain + 16 MB send queue)"
                );
            }
            has_sink
        }
        #[cfg(not(unix))]
        {
            false
        }
    })
}

fn detected_vaapi_device() -> Option<&'static str> {
    static DEVICE: std::sync::OnceLock<Option<&'static str>> = std::sync::OnceLock::new();
    *DEVICE.get_or_init(|| {
        if std::env::var("LIVEMAP_ENCODER")
            .map(|v| v.eq_ignore_ascii_case("x264") || v.eq_ignore_ascii_case("libx264"))
            .unwrap_or(false)
        {
            log::info!("[streamer] LIVEMAP_ENCODER forces libx264 software encoding");
            return None;
        }
        #[cfg(target_os = "linux")]
        {
            let dev = "/dev/dri/renderD128";
            if std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(dev)
                .is_err()
            {
                return None;
            }
            let ok = std::process::Command::new("ffmpeg")
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-vaapi_device",
                    dev,
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=256x256:r=30",
                    "-frames:v",
                    "1",
                    "-vf",
                    "format=nv12,hwupload",
                    "-c:v",
                    "h264_vaapi",
                    "-rc_mode",
                    "CBR",
                    "-b:v",
                    "1000k",
                    "-f",
                    "null",
                    "-",
                ])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if ok {
                log::info!("[streamer] Hardware VA-API H.264 CBR encoder enabled ({dev})");
                return Some(dev);
            }
            log::warn!("[streamer] VA-API probe on {dev} failed; falling back to libx264");
        }
        None
    })
}

impl StreamerState {
    fn new(
        audio_hub: AudioHubHandles,
        coord_audio_fifo_path: PathBuf,
        audio: Arc<audio::AudioEngine>,
        shutdown_tx: tokio::sync::watch::Sender<bool>,
    ) -> Arc<Self> {
        Arc::new(Self {
            started_at: Utc::now().timestamp(),
            binary_fingerprint: current_binary_fingerprint(),
            outputs: Arc::new(RwLock::new(HashMap::new())),
            running: Arc::new(AsyncMutex::new(HashMap::new())),
            shared_sources: Arc::new(AsyncMutex::new(HashMap::new())),
            audio_tx: audio_hub.tx,
            audio_ring: audio_hub.ring,
            audio_ring_capacity: audio_hub.ring_capacity,
            audio_broadcast_capacity: audio_hub.broadcast_capacity,
            coord_audio_fifo_path,
            audio,
            guest_audio: audio_hub.guest_audio,
            shutdown_tx,
            preview_h: Arc::new(RwLock::new(None)),
            preview_h_meta: Arc::new(RwLock::new(StreamerPreviewMeta::default())),
            preview_v: Arc::new(RwLock::new(None)),
            preview_v_meta: Arc::new(RwLock::new(StreamerPreviewMeta::default())),
            preview_last_viewed: Arc::new(AtomicI64::new(0)),
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_variant_capture(
        &self,
        variant: &str,
        viewer_url: String,
        width: u32,
        height: u32,
        fps: u32,
        frame_store: cdp_capture::SharedFrameStore,
        in_slate_flag: Arc<AtomicBool>,
        subscriber_ids: Arc<RwLock<HashSet<String>>>,
    ) -> Result<cdp_capture::CdpSessionHandle, String> {
        let is_vertical = variant == "vertical" || height > width;
        let pv_bytes = if is_vertical {
            self.preview_v.clone()
        } else {
            self.preview_h.clone()
        };
        let pv_meta = if is_vertical {
            self.preview_v_meta.clone()
        } else {
            self.preview_h_meta.clone()
        };
        let outputs_slate = self.outputs.clone();
        let subs_slate = subscriber_ids.clone();
        let outputs_log = self.outputs.clone();
        let subs_log = subscriber_ids;
        let variant_log = variant.to_string();

        cdp_capture::spawn_shared_cdp_capture(
            format!("shared-{variant}"),
            viewer_url,
            width,
            height,
            fps,
            frame_store,
            Arc::new(move |jpeg| {
                *pv_bytes.write() = Some(jpeg);
                let mut m = pv_meta.write();
                m.available = true;
                m.captured_at = Utc::now().timestamp();
                m.source = "chrome-cdp".to_string();
                m.last_error.clear();
            }),
            Arc::new(move |in_slate| {
                in_slate_flag.store(in_slate, Ordering::Relaxed);
                let ids: Vec<String> = subs_slate.read().iter().cloned().collect();
                let mut map = outputs_slate.write();
                for oid in ids {
                    if let Some(st) = map.get_mut(&oid) {
                        st.in_standby_slate = in_slate;
                    }
                }
            }),
            Arc::new(move |line| {
                log::info!("[streamer/cdp/shared-{variant_log}] {line}");
                let ids: Vec<String> = subs_log.read().iter().cloned().collect();
                let mut map = outputs_log.write();
                for oid in ids {
                    if let Some(st) = map.get_mut(&oid) {
                        if st.recent_logs.len() >= 40 {
                            st.recent_logs.remove(0);
                        }
                        st.recent_logs.push(line.clone());
                    }
                }
            }),
        )
    }

    #[allow(clippy::too_many_arguments)]
    async fn spawn_variant_wayland(
        &self,
        variant: &str,
        viewer_url: String,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_kbps: u32,
        vaapi_dev: String,
        in_slate_flag: Arc<AtomicBool>,
        subscriber_ids: Arc<RwLock<HashSet<String>>>,
    ) -> Result<wayland_capture::WaylandSessionHandle, String> {
        let is_vertical = variant == "vertical" || height > width;
        let pv_bytes = if is_vertical {
            self.preview_v.clone()
        } else {
            self.preview_h.clone()
        };
        let pv_meta = if is_vertical {
            self.preview_v_meta.clone()
        } else {
            self.preview_h_meta.clone()
        };
        let outputs_slate = self.outputs.clone();
        let subs_slate = subscriber_ids.clone();
        let outputs_log = self.outputs.clone();
        let subs_log = subscriber_ids;
        let variant_log = variant.to_string();

        wayland_capture::spawn_wayland_capture(
            variant,
            viewer_url,
            width,
            height,
            fps,
            bitrate_kbps,
            vaapi_dev,
            in_slate_flag.clone(),
            self.preview_last_viewed.clone(),
            Arc::new(move |jpeg| {
                *pv_bytes.write() = Some(jpeg);
                let mut m = pv_meta.write();
                m.available = true;
                m.captured_at = Utc::now().timestamp();
                m.source = "wayland-dmabuf".to_string();
                m.last_error.clear();
            }),
            Arc::new(move |in_slate| {
                in_slate_flag.store(in_slate, Ordering::Relaxed);
                let ids: Vec<String> = subs_slate.read().iter().cloned().collect();
                let mut map = outputs_slate.write();
                for oid in ids {
                    if let Some(st) = map.get_mut(&oid) {
                        st.in_standby_slate = in_slate;
                    }
                }
            }),
            Arc::new(move |line| {
                log::info!("[streamer/wayland/shared-{variant_log}] {line}");
                let ids: Vec<String> = subs_log.read().iter().cloned().collect();
                let mut map = outputs_log.write();
                for oid in ids {
                    if let Some(st) = map.get_mut(&oid) {
                        if st.recent_logs.len() >= 40 {
                            st.recent_logs.remove(0);
                        }
                        st.recent_logs.push(line.clone());
                    }
                }
            }),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn attach_shared_source(
        &self,
        variant: &str,
        output_id: &str,
        raw_viewer_url: &str,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_kbps: u32,
        vaapi_dev: Option<&str>,
        capture_engine: &str,
    ) -> Result<AttachedSource, String> {
        let shared_url = canonical_shared_viewer_url(raw_viewer_url, variant);
        let prefer_wayland = wayland_capture::is_available(vaapi_dev, capture_engine);
        let mut old_cdp_to_stop: Option<cdp_capture::CdpSessionHandle> = None;
        let mut old_wl_to_stop: Option<wayland_capture::WaylandSessionHandle> = None;

        let result = {
            let mut sources = self.shared_sources.lock().await;
            if let Some(src) = sources.get_mut(variant) {
                src.subscribers
                    .insert(output_id.to_string(), (width, height, fps, bitrate_kbps));
                src.subscriber_ids.write().insert(output_id.to_string());
                let max_w = src.subscribers.values().map(|v| v.0).max().unwrap_or(width);
                let max_h = src
                    .subscribers
                    .values()
                    .map(|v| v.1)
                    .max()
                    .unwrap_or(height);
                let max_fps = src.subscribers.values().map(|v| v.2).max().unwrap_or(fps);
                let max_bitrate = src
                    .subscribers
                    .values()
                    .map(|v| v.3)
                    .max()
                    .unwrap_or(bitrate_kbps);

                let backend_changed = src.wayland.is_some() != prefer_wayland;
                let bitrate_upgraded = prefer_wayland && max_bitrate > src.bitrate_kbps;
                if max_w > src.width
                    || max_h > src.height
                    || max_fps > src.fps
                    || bitrate_upgraded
                    || backend_changed
                {
                    log::info!(
                        "[streamer] Reconfiguring shared '{}' browser source {}x{}@{} ({}k) -> {}x{}@{} ({}k, wayland={}) for '{}'",
                        variant,
                        src.width,
                        src.height,
                        src.fps,
                        src.bitrate_kbps,
                        max_w,
                        max_h,
                        max_fps,
                        max_bitrate,
                        prefer_wayland,
                        output_id
                    );
                    if prefer_wayland && let Some(dev) = vaapi_dev {
                        let new_wl = self
                            .spawn_variant_wayland(
                                variant,
                                shared_url.clone(),
                                max_w,
                                max_h,
                                max_fps,
                                max_bitrate,
                                dev.to_string(),
                                src.in_slate.clone(),
                                src.subscriber_ids.clone(),
                            )
                            .await?;
                        old_wl_to_stop = src.wayland.replace(new_wl);
                        old_cdp_to_stop = src.cdp.take();
                    } else {
                        let new_cdp = self.spawn_variant_capture(
                            variant,
                            shared_url.clone(),
                            max_w,
                            max_h,
                            max_fps,
                            src.frame_store.clone(),
                            src.in_slate.clone(),
                            src.subscriber_ids.clone(),
                        )?;
                        old_cdp_to_stop = src.cdp.replace(new_cdp);
                        old_wl_to_stop = src.wayland.take();
                    }
                    src.width = max_w;
                    src.height = max_h;
                    src.fps = max_fps;
                    src.bitrate_kbps = max_bitrate;
                    src.viewer_url = shared_url;
                } else {
                    log::info!(
                        "[streamer] Output '{}' reusing shared '{}' browser source ({}x{}@{}, {} subscribers)",
                        output_id,
                        variant,
                        src.width,
                        src.height,
                        src.fps,
                        src.subscribers.len()
                    );
                }
                if let (Some(wl), Some(dev)) = (src.wayland.as_ref(), vaapi_dev) {
                    Ok(AttachedSource::Wayland {
                        variant: variant.to_string(),
                        vaapi_dev: dev.to_string(),
                        flv: wl.flv.clone(),
                        src_w: wl.width,
                        src_h: wl.height,
                        src_fps: wl.fps,
                        src_bitrate_kbps: wl.bitrate_kbps,
                        in_slate: src.in_slate.load(Ordering::Relaxed),
                    })
                } else {
                    Ok(AttachedSource::Cdp {
                        variant: variant.to_string(),
                        frame_store: src.frame_store.clone(),
                        in_slate: src.in_slate.load(Ordering::Relaxed),
                        src_w: src.width,
                        src_h: src.height,
                    })
                }
            } else {
                let slate = Arc::new(cdp_capture::standby_slate_for(width, height));
                let frame_store: cdp_capture::SharedFrameStore =
                    Arc::new(RwLock::new((slate.clone(), 1)));
                let in_slate = Arc::new(AtomicBool::new(true));
                let mut sub_set = HashSet::new();
                sub_set.insert(output_id.to_string());
                let subscriber_ids = Arc::new(RwLock::new(sub_set));
                let mut subs = HashMap::new();
                subs.insert(output_id.to_string(), (width, height, fps, bitrate_kbps));

                // Populate initial standby preview immediately
                let is_vertical = variant == "vertical" || height > width;
                if is_vertical {
                    *self.preview_v.write() = Some((*slate).clone());
                } else {
                    *self.preview_h.write() = Some((*slate).clone());
                }

                if prefer_wayland && let Some(dev) = vaapi_dev {
                    match self
                        .spawn_variant_wayland(
                            variant,
                            shared_url.clone(),
                            width,
                            height,
                            fps,
                            bitrate_kbps,
                            dev.to_string(),
                            in_slate.clone(),
                            subscriber_ids.clone(),
                        )
                        .await
                    {
                        Ok(wl) => {
                            let attached = AttachedSource::Wayland {
                                variant: variant.to_string(),
                                vaapi_dev: dev.to_string(),
                                flv: wl.flv.clone(),
                                src_w: wl.width,
                                src_h: wl.height,
                                src_fps: wl.fps,
                                src_bitrate_kbps: wl.bitrate_kbps,
                                in_slate: false,
                            };
                            log::info!(
                                "[streamer] Started shared '{}' Wayland DMA-BUF source ({}x{}@{} {}k)",
                                variant,
                                width,
                                height,
                                fps,
                                bitrate_kbps
                            );
                            sources.insert(
                                variant.to_string(),
                                SharedBrowserSource {
                                    variant: variant.to_string(),
                                    width,
                                    height,
                                    fps,
                                    bitrate_kbps,
                                    viewer_url: shared_url,
                                    frame_store,
                                    in_slate,
                                    subscriber_ids,
                                    subscribers: subs,
                                    cdp: None,
                                    wayland: Some(wl),
                                },
                            );
                            Ok(attached)
                        }
                        Err(wl_err) => {
                            log::warn!(
                                "[streamer] Wayland DMA-BUF init failed ({wl_err}); falling back to Chrome CDP"
                            );
                            let cdp = self.spawn_variant_capture(
                                variant,
                                shared_url.clone(),
                                width,
                                height,
                                fps,
                                frame_store.clone(),
                                in_slate.clone(),
                                subscriber_ids.clone(),
                            )?;
                            sources.insert(
                                variant.to_string(),
                                SharedBrowserSource {
                                    variant: variant.to_string(),
                                    width,
                                    height,
                                    fps,
                                    bitrate_kbps,
                                    viewer_url: shared_url,
                                    frame_store: frame_store.clone(),
                                    in_slate,
                                    subscriber_ids,
                                    subscribers: subs,
                                    cdp: Some(cdp),
                                    wayland: None,
                                },
                            );
                            Ok(AttachedSource::Cdp {
                                variant: variant.to_string(),
                                frame_store,
                                in_slate: true,
                                src_w: width,
                                src_h: height,
                            })
                        }
                    }
                } else {
                    let cdp = self.spawn_variant_capture(
                        variant,
                        shared_url.clone(),
                        width,
                        height,
                        fps,
                        frame_store.clone(),
                        in_slate.clone(),
                        subscriber_ids.clone(),
                    )?;
                    log::info!(
                        "[streamer] Started shared '{}' browser source ({}x{}@{})",
                        variant,
                        width,
                        height,
                        fps
                    );
                    sources.insert(
                        variant.to_string(),
                        SharedBrowserSource {
                            variant: variant.to_string(),
                            width,
                            height,
                            fps,
                            bitrate_kbps,
                            viewer_url: shared_url,
                            frame_store: frame_store.clone(),
                            in_slate,
                            subscriber_ids,
                            subscribers: subs,
                            cdp: Some(cdp),
                            wayland: None,
                        },
                    );
                    Ok(AttachedSource::Cdp {
                        variant: variant.to_string(),
                        frame_store,
                        in_slate: true,
                        src_w: width,
                        src_h: height,
                    })
                }
            }
        };
        if let Some(old) = old_cdp_to_stop {
            old.stop().await;
        }
        if let Some(old) = old_wl_to_stop {
            old.stop().await;
        }
        result
    }

    async fn detach_shared_source(&self, variant: &str, output_id: &str) {
        let mut cdp_to_stop: Option<cdp_capture::CdpSessionHandle> = None;
        let mut wl_to_stop: Option<wayland_capture::WaylandSessionHandle> = None;
        {
            let mut sources = self.shared_sources.lock().await;
            let mut remove_variant = false;
            if let Some(src) = sources.get_mut(variant) {
                src.subscribers.remove(output_id);
                src.subscriber_ids.write().remove(output_id);
                if src.subscribers.is_empty() {
                    cdp_to_stop = src.cdp.take();
                    wl_to_stop = src.wayland.take();
                    remove_variant = true;
                    log::info!(
                        "[streamer] Stopping idle shared '{}' browser source (0 subscribers)",
                        src.variant
                    );
                } else {
                    log::info!(
                        "[streamer] Keeping shared '{}' browser source ({}x{}@{}) active for {} remaining subscriber(s)",
                        src.variant,
                        src.width,
                        src.height,
                        src.fps,
                        src.subscribers.len()
                    );
                }
            }
            if remove_variant {
                sources.remove(variant);
            }
        }
        if let Some(cdp) = cdp_to_stop {
            cdp.stop().await;
        }
        if let Some(wl) = wl_to_stop {
            wl.stop().await;
        }
    }

    async fn stop_output(&self, id: &str) {
        let mut shared_variant = None;
        if let Some(mut handle) = self.running.lock().await.remove(id) {
            if let Some(tx) = handle.pacer_stop.take() {
                let _ = tx.send(true);
            }
            if let Some(task) = handle.pacer_task.take() {
                task.abort();
            }
            shared_variant = handle.shared_variant.take();
            if let Some(task) = handle.audio_task.take() {
                task.abort();
            }
            if let Some(task) = handle.wf_stderr_task.take() {
                task.abort();
            }
            if let Some(mut wf) = handle.wf_recorder.take() {
                let _ = wf.kill().await;
                let _ = wf.wait().await;
            }
            if let Some(task) = handle.rtmp_relay_stderr_task.take() {
                task.abort();
            }
            if let Some(mut relay) = handle.rtmp_relay.take() {
                let _ = relay.kill().await;
                let _ = relay.wait().await;
            }
            let _ = handle.child.kill().await;
            let _ = handle.child.wait().await;
            if let Some(fifo) = handle.video_fifo_path.take() {
                let _ = std::fs::remove_file(fifo);
            }
            if let Some(fifo) = handle.audio_fifo_path.take() {
                let _ = std::fs::remove_file(fifo);
            }
        }
        if let Some(var) = shared_variant {
            self.detach_shared_source(&var, id).await;
        }
        if let Some(st) = self.outputs.write().get_mut(id) {
            st.state = "Stopped".to_string();
            st.fps = 0;
            st.bitrate_kbps = 0;
            st.speed = 0.0;
            st.recent_dropped_frames = 0;
            st.in_standby_slate = false;
        }
    }

    async fn stop_all_outputs(&self) {
        let ids: Vec<String> = self.running.lock().await.keys().cloned().collect();
        for id in ids {
            self.stop_output(&id).await;
        }
        let leftover: Vec<(
            Option<cdp_capture::CdpSessionHandle>,
            Option<wayland_capture::WaylandSessionHandle>,
        )> = self
            .shared_sources
            .lock()
            .await
            .drain()
            .map(|(_, mut s)| (s.cdp.take(), s.wayland.take()))
            .collect();
        for (cdp, wl) in leftover {
            if let Some(c) = cdp {
                c.stop().await;
            }
            if let Some(w) = wl {
                w.stop().await;
            }
        }
    }

    async fn start_output(self: &Arc<Self>, req: StreamerStartRequest) -> Result<String, String> {
        self.stop_output(&req.id).await;

        let (width, height) = parse_resolution(&req.resolution);
        let fps = req.fps.max(15);
        let bitrate = req.bitrate_kbps.max(1500);
        let is_fake = req.capture_mode.eq_ignore_ascii_case("fake")
            || req.capture_engine.eq_ignore_ascii_case("fake");
        // Detached livemap-streamer captures browser layouts via Chrome CDP; never silently
        // fall back to testsrc2 color bars when a live browser engine (e.g. gstreamer-wpe) is passed.
        let use_cdp = !is_fake;
        if use_cdp
            && !req.capture_engine.eq_ignore_ascii_case("chrome-ffmpeg")
            && !req.capture_engine.eq_ignore_ascii_case("chromefmpeg")
            && !req.capture_engine.eq_ignore_ascii_case("wayland-dmabuf")
            && !req.capture_engine.eq_ignore_ascii_case("wayland")
            && !req.capture_engine.eq_ignore_ascii_case("auto")
            && !req.capture_engine.trim().is_empty()
        {
            log::warn!(
                "[streamer] Output '{}' requested capture_engine='{}'; using Chrome CDP capture",
                req.name,
                req.capture_engine
            );
        }

        let final_target = match req.kind.as_str() {
            "youtube" | "twitch" => {
                let key = req
                    .stream_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| format!("Stream key missing for '{}'", req.name))?;
                let base = req.target_url.trim().trim_end_matches('/');
                format!("{base}/{key}")
            }
            "file" => req.target_url.clone(),
            _ => "null".to_string(),
        };

        // Per-output audio FIFO fed from the streamer's continuous audio/silence broadcast hub.
        // For shared Wayland FLV fan-out, `audio_gate` holds audio writes after FFmpeg's initial
        // 32 KB probe until the first IDR keyframe is written to `video_fifo`, preventing the
        // 0-2s IDR wait from stuffing `audio_fifo` ahead of video.
        let audio_gate = Arc::new(AtomicBool::new(false));
        let mut audio_fifo_path: Option<PathBuf> = None;
        let mut audio_fifo_probe: Option<std::fs::File> = None;
        let mut audio_task: Option<tokio::task::JoinHandle<()>> = None;
        if req.kind != "fake" {
            let fifo = std::env::temp_dir().join(format!("livemap-streamer-aud-{}.pcm", req.id));
            if ensure_fifo(&fifo) {
                // Expand audio FIFO from 64 KB (~0.34s) to 256 KB (~1.33s at 48kHz stereo s16le)
                // so brief muxer/network stalls match video_fifo's jitter headroom without lagging.
                audio_fifo_probe = expand_fifo_buffer(&fifo, 262_144);
                let audio_tx = self.audio_tx.clone();
                let fifo_for_writer = fifo.clone();
                let out_name_aud = req.name.clone();
                let gate_for_writer = audio_gate.clone();
                let writer_handle = tokio::spawn(async move {
                    // Open write end in a loop; blocks until FFmpeg opens read end
                    loop {
                        match tokio::fs::OpenOptions::new()
                            .write(true)
                            .open(&fifo_for_writer)
                            .await
                        {
                            Ok(mut file) => {
                                let mut rx = audio_tx.subscribe();
                                let mut probe_bytes = 0usize;
                                loop {
                                    match rx.recv().await {
                                        Ok(chunk) => {
                                            if !gate_for_writer.load(Ordering::Acquire) {
                                                if probe_bytes >= 32_768 {
                                                    continue;
                                                }
                                                probe_bytes += chunk.len();
                                            }
                                            if file.write_all(&chunk).await.is_err() {
                                                break;
                                            }
                                        }
                                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                                            // Raw s16le PCM has no timestamps; dropping frames
                                            // permanently shifts FFmpeg's audio PTS behind
                                            // wf-recorder's monotonic FLV timestamps, pinning
                                            // video_fifo at 100%. Pad silence to stay wall-clock
                                            // aligned so video_fifo can drain back to 0%.
                                            let pad_frames = (skipped as usize).min(250);
                                            log::warn!(
                                                "[streamer] audio FIFO for '{out_name_aud}' lagged by {skipped} frame(s); padding {pad_frames} silent frame(s) to preserve A/V sync"
                                            );
                                            let pad = vec![0u8; pad_frames * 3840];
                                            if file.write_all(&pad).await.is_err() {
                                                break;
                                            }
                                        }
                                        Err(broadcast::error::RecvError::Closed) => return,
                                    }
                                }
                            }
                            Err(_) => {
                                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                            }
                        }
                    }
                });
                audio_fifo_path = Some(fifo);
                audio_task = Some(writer_handle);
            }
        }

        let vaapi_dev = detected_vaapi_device();

        // Attach to the shared browser source BEFORE constructing FFmpeg args so we know whether
        // headless Wayland DMA-BUF capture is active (zero JPEG encode/decode!) or Chrome CDP.
        let mut attached_source: Option<AttachedSource> = None;
        if use_cdp {
            let var_key = canonical_variant_key(&req.variant, width, height);
            match self
                .attach_shared_source(
                    var_key,
                    &req.id,
                    &req.viewer_url,
                    width,
                    height,
                    fps,
                    bitrate,
                    vaapi_dev,
                    &req.capture_engine,
                )
                .await
            {
                Ok(src) => {
                    attached_source = Some(src);
                }
                Err(err) => {
                    if let Some(t) = audio_task.take() {
                        t.abort();
                    }
                    if let Some(f) = audio_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    return Err(err);
                }
            }
        }

        let mut wayland_fanout_stop: Option<tokio::sync::watch::Sender<bool>> = None;
        let mut wayland_fanout_task: Option<tokio::task::JoinHandle<()>> = None;
        let mut video_fifo_path: Option<PathBuf> = None;
        let mut video_fifo_probe: Option<std::fs::File> = None;
        let mut wf_cmd_prefix = String::new();

        let is_wayland_dmabuf = matches!(attached_source, Some(AttachedSource::Wayland { .. }));
        let (src_w, src_h) = match attached_source {
            Some(AttachedSource::Cdp { src_w, src_h, .. }) => (src_w, src_h),
            Some(AttachedSource::Wayland { src_w, src_h, .. }) => (src_w, src_h),
            _ => (width, height),
        };

        let mut args: Vec<String> = vec![
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-stats".into(),
            "-y".into(),
        ];

        if let Some(AttachedSource::Wayland {
            vaapi_dev: ref wl_dev,
            ref flv,
            src_w: wl_src_w,
            src_h: wl_src_h,
            src_fps: wl_src_fps,
            src_bitrate_kbps: wl_src_bitrate,
            ..
        }) = attached_source
        {
            let vfifo = std::env::temp_dir().join(format!("livemap-streamer-vid-{}.flv", req.id));
            let _ = std::fs::remove_file(&vfifo);
            let mk_ok = Command::new("mkfifo")
                .arg(&vfifo)
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            if !mk_ok {
                if let Some(AttachedSource::Wayland { variant, .. }) = attached_source.take() {
                    self.detach_shared_source(&variant, &req.id).await;
                }
                if let Some(t) = audio_task.take() {
                    t.abort();
                }
                if let Some(f) = audio_fifo_path.take() {
                    let _ = std::fs::remove_file(f);
                }
                return Err("failed to create Wayland video FIFO".to_string());
            }

            // Size the kernel FIFO buffer for ~1.4s of the incoming shared FLV stream bitrate
            // so brief jitter never back-pressures the fan-out task.
            let target_fifo_bytes = (((wl_src_bitrate.max(bitrate) as u64) * 1000 / 8) * 14 / 10)
                .clamp(1_048_576, 4_194_304) as i32;
            video_fifo_probe = expand_fifo_buffer(&vfifo, target_fifo_bytes);

            let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
            let fanout_handle =
                flv.subscribe_to_fifo(req.name.clone(), vfifo.clone(), stop_rx, audio_gate.clone());
            wayland_fanout_stop = Some(stop_tx);
            wayland_fanout_task = Some(fanout_handle);
            video_fifo_path = Some(vfifo.clone());

            let can_copy = width == wl_src_w
                && height == wl_src_h
                && fps == wl_src_fps
                && bitrate >= wl_src_bitrate;
            wf_cmd_prefix = format!(
                "[shared wf-recorder {}] {} |\n",
                if can_copy { "copy" } else { "vaapi-transcode" },
                flv.cmd_str
            );

            // Open the low-probe audio FIFO as Input 0 BEFORE the video FIFO (Input 1) so FFmpeg
            // does not buffer video ahead of the raw PCM audio clock during startup probing.
            if let Some(ref fifo) = audio_fifo_path {
                args.extend([
                    "-analyzeduration".into(),
                    "0".into(),
                    "-probesize".into(),
                    "32768".into(),
                    "-thread_queue_size".into(),
                    "1024".into(),
                    "-f".into(),
                    "s16le".into(),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                    "-i".into(),
                    fifo.to_string_lossy().to_string(),
                ]);
            } else {
                args.extend([
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    "anullsrc=r=48000:cl=stereo".into(),
                ]);
            }
            if !can_copy {
                args.extend([
                    "-hwaccel".into(),
                    "vaapi".into(),
                    "-hwaccel_device".into(),
                    wl_dev.clone(),
                    "-hwaccel_output_format".into(),
                    "vaapi".into(),
                ]);
            }
            args.extend([
                "-analyzeduration".into(),
                "300000".into(),
                "-probesize".into(),
                "800000".into(),
                "-thread_queue_size".into(),
                "2048".into(),
                "-f".into(),
                "flv".into(),
                "-i".into(),
                vfifo.to_string_lossy().to_string(),
                "-map".into(),
                "1:v:0".into(),
                "-map".into(),
                "0:a:0".into(),
            ]);
            if can_copy {
                args.extend(["-c:v".into(), "copy".into()]);
            } else {
                let gop = fps * 2;
                let level = if width.max(height) > 1920 {
                    "5.1"
                } else {
                    "4.2"
                };
                let bufsize_k = (bitrate / 5).max(2000);
                args.extend([
                    "-vf".into(),
                    format!(
                        "scale_vaapi=w={width}:h={height}:format=nv12:out_color_matrix=bt709:out_range=tv"
                    ),
                    "-c:v".into(),
                    "h264_vaapi".into(),
                    "-rc_mode".into(),
                    "CBR".into(),
                    "-profile:v".into(),
                    "high".into(),
                    "-level".into(),
                    level.into(),
                    "-aud".into(),
                    "1".into(),
                    "-async_depth".into(),
                    "2".into(),
                    "-bf".into(),
                    "0".into(),
                    "-g".into(),
                    gop.to_string(),
                    "-b:v".into(),
                    format!("{bitrate}k"),
                    "-minrate".into(),
                    format!("{bitrate}k"),
                    "-maxrate".into(),
                    format!("{bitrate}k"),
                    "-bufsize".into(),
                    format!("{bufsize_k}k"),
                    "-qmin".into(),
                    "20".into(),
                    "-color_range".into(),
                    "tv".into(),
                    "-colorspace".into(),
                    "bt709".into(),
                    "-color_primaries".into(),
                    "bt709".into(),
                    "-color_trc".into(),
                    "bt709".into(),
                ]);
            }
            args.extend([
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "160k".into(),
                "-ar".into(),
                "48000".into(),
            ]);
        } else {
            // Non-Wayland outputs do not wait on a shared FLV IDR keyframe, so open the audio gate immediately.
            audio_gate.store(true, Ordering::Release);
            // Reserve AMD VCN's single hardware MJPEG decoder (`-hwaccel vaapi`) for >1080p outputs
            // (e.g. 4K YouTube). For <=1080p outputs sharing a 4K CDP source, CPU MJPEG half-IDCT
            // (`-lowres 1`) decodes 4K -> 1080p directly at ~47fps with zero VCN decode contention.
            let use_vaapi_hw_mjpeg = vaapi_dev.is_some() && use_cdp && width.max(height) > 1920;
            let use_mjpeg_lowres =
                !use_vaapi_hw_mjpeg && use_cdp && src_w >= width * 2 && src_h >= height * 2;

            if let Some(dev) = vaapi_dev {
                if use_vaapi_hw_mjpeg {
                    args.extend([
                        "-hwaccel".into(),
                        "vaapi".into(),
                        "-hwaccel_device".into(),
                        dev.into(),
                        "-hwaccel_output_format".into(),
                        "vaapi".into(),
                    ]);
                } else {
                    args.extend(["-vaapi_device".into(), dev.into()]);
                }
            }
            let decode_threads = std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 4))
                .unwrap_or(4)
                .to_string();
            let mut needs_scale = false;
            if is_fake {
                args.extend([
                    "-re".into(),
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    format!("testsrc2=size={width}x{height}:rate={fps}"),
                ]);
            } else if use_cdp {
                needs_scale = true;
                if use_vaapi_hw_mjpeg {
                    args.extend(["-reinit_filter".into(), "0".into()]);
                }
                args.extend(["-framerate".into(), fps.to_string()]);
                if !use_vaapi_hw_mjpeg {
                    args.extend([
                        "-thread_type".into(),
                        "frame".into(),
                        "-threads".into(),
                        decode_threads.clone(),
                    ]);
                }
                args.extend([
                    "-f".into(),
                    "image2pipe".into(),
                    "-vcodec".into(),
                    "mjpeg".into(),
                ]);
                if use_mjpeg_lowres {
                    args.extend(["-lowres".into(), "1".into()]);
                }
                args.extend(["-i".into(), "pipe:0".into()]);
            }

            if let Some(ref fifo) = audio_fifo_path {
                args.extend([
                    "-f".into(),
                    "s16le".into(),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                    "-i".into(),
                    fifo.to_string_lossy().to_string(),
                ]);
            } else {
                args.extend([
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    "anullsrc=r=48000:cl=stereo".into(),
                ]);
            }

            if vaapi_dev.is_some() {
                if use_vaapi_hw_mjpeg {
                    args.extend([
                        "-vf".into(),
                        format!("setpts=PTS-STARTPTS,scale_vaapi=w={width}:h={height}:format=nv12"),
                    ]);
                } else if use_cdp {
                    args.extend([
                        "-filter_threads".into(),
                        decode_threads.clone(),
                        "-vf".into(),
                        format!(
                            "setpts=PTS-STARTPTS,scale={width}:{height}:flags=fast_bilinear,format=nv12,hwupload"
                        ),
                    ]);
                } else {
                    args.extend([
                        "-vf".into(),
                        format!(
                            "format=nv12,hwupload,scale_vaapi=w={width}:h={height}:format=nv12"
                        ),
                    ]);
                }
            } else if needs_scale {
                args.extend([
                    "-filter_threads".into(),
                    decode_threads,
                    "-vf".into(),
                    format!(
                        "setpts=PTS-STARTPTS,scale={width}:{height}:flags=fast_bilinear:force_original_aspect_ratio=decrease:in_range=full:out_range=tv:out_color_matrix=bt709,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
                    ),
                ]);
            }

            let gop = fps * 2;
            if vaapi_dev.is_some() {
                let level = if width.max(height) > 1920 {
                    "5.1"
                } else {
                    "4.2"
                };
                args.extend([
                    "-c:v".into(),
                    "h264_vaapi".into(),
                    "-rc_mode".into(),
                    "CBR".into(),
                    "-profile:v".into(),
                    "high".into(),
                    "-level".into(),
                    level.into(),
                    "-aud".into(),
                    "1".into(),
                    "-async_depth".into(),
                    "4".into(),
                    "-fps_mode".into(),
                    "cfr".into(),
                    "-r".into(),
                    fps.to_string(),
                    "-bf".into(),
                    "0".into(),
                    "-b:v".into(),
                    format!("{bitrate}k"),
                    "-minrate".into(),
                    format!("{bitrate}k"),
                    "-maxrate".into(),
                    format!("{bitrate}k"),
                    "-bufsize".into(),
                    format!("{}k", bitrate * 2),
                    "-g".into(),
                    gop.to_string(),
                    "-c:a".into(),
                    "aac".into(),
                    "-b:a".into(),
                    "160k".into(),
                    "-ar".into(),
                    "48000".into(),
                ]);
            } else {
                let preset = if width.max(height) > 1920 {
                    "ultrafast"
                } else {
                    "superfast"
                };
                args.extend([
                    "-c:v".into(),
                    "libx264".into(),
                    "-preset".into(),
                    preset.into(),
                    "-tune".into(),
                    "zerolatency".into(),
                    "-profile:v".into(),
                    "high".into(),
                    "-fps_mode".into(),
                    "cfr".into(),
                    "-r".into(),
                    fps.to_string(),
                    "-bf".into(),
                    "0".into(),
                    "-pix_fmt".into(),
                    "yuv420p".into(),
                    "-b:v".into(),
                    format!("{bitrate}k"),
                    "-minrate".into(),
                    format!("{bitrate}k"),
                    "-maxrate".into(),
                    format!("{bitrate}k"),
                    "-bufsize".into(),
                    format!("{}k", bitrate * 2),
                    "-g".into(),
                    gop.to_string(),
                    "-x264-params".into(),
                    format!("nal-hrd=cbr:force-cfr=1:keyint={gop}:min-keyint={gop}:scenecut=0"),
                    "-c:a".into(),
                    "aac".into(),
                    "-b:a".into(),
                    "160k".into(),
                    "-ar".into(),
                    "48000".into(),
                ]);
            }
        }

        // FFmpeg's native `rtmpproto.c` drains incoming server packets far slower than YouTube
        // sends RTMP Window Acknowledgements over `rtmps://` (~400 B/s unread in kernel Recv-Q),
        // hitting tcp_rmem and dropping the TLS session every ~3h40m. It also blocks on the
        // remote RTMP handshake after opening input FIFOs, trapping several seconds of video in
        // `video_fifo` ahead of the real-time `audio_fifo`. Piping FFmpeg's FLV output through
        // GStreamer's async `rtmp2sink` starts reading both FIFOs immediately (0 B video_fifo
        // backlog), continuously drains RTMP ACKs (Recv-Q = 0), and paces bursts via `peak-kbps`.
        let use_gst_rtmp2 = !matches!(req.kind.as_str(), "fake" | "file")
            && (final_target.starts_with("rtmps://") || final_target.starts_with("rtmp://"))
            && has_gst_rtmp2_relay();

        let gst_args: Vec<String> = if use_gst_rtmp2 {
            let peak_kbps = ((bitrate as u64) * 3 / 2).max(bitrate as u64 + 4000);
            vec![
                "-q".into(),
                "fdsrc".into(),
                "!".into(),
                "flvdemux".into(),
                "name=d".into(),
                "flvmux".into(),
                "name=m".into(),
                "streamable=true".into(),
                "!".into(),
                "queue".into(),
                "max-size-buffers=0".into(),
                "max-size-bytes=16777216".into(),
                "max-size-time=5000000000".into(),
                "!".into(),
                "rtmp2sink".into(),
                format!("location={final_target}"),
                "chunk-size=4096".into(),
                format!("peak-kbps={peak_kbps}"),
                "sync=false".into(),
                "async=false".into(),
                "timeout=15".into(),
                "d.video".into(),
                "!".into(),
                "queue".into(),
                "!".into(),
                "h264parse".into(),
                "!".into(),
                "m.".into(),
                "d.audio".into(),
                "!".into(),
                "queue".into(),
                "!".into(),
                "aacparse".into(),
                "!".into(),
                "m.".into(),
            ]
        } else {
            Vec::new()
        };

        match req.kind.as_str() {
            "fake" => args.extend(["-f".into(), "null".into(), "-".into()]),
            "file" => args.extend([
                "-movflags".into(),
                "+frag_keyframe+empty_moov".into(),
                final_target.clone(),
            ]),
            _ if use_gst_rtmp2 => args.extend([
                "-flvflags".into(),
                "no_duration_filesize".into(),
                "-f".into(),
                "flv".into(),
                "pipe:1".into(),
            ]),
            _ => args.extend([
                "-flvflags".into(),
                "no_duration_filesize".into(),
                "-f".into(),
                "flv".into(),
                final_target.clone(),
            ]),
        }

        let gst_cmd_suffix = if use_gst_rtmp2 {
            format!(
                " |\ngst-launch-1.0 {}",
                redact_secret(&gst_args.join(" "), req.stream_key.as_deref())
            )
        } else {
            String::new()
        };
        let redacted_cmd = format!(
            "{wf_cmd_prefix}ffmpeg {}{gst_cmd_suffix}",
            redact_secret(&args.join(" "), req.stream_key.as_deref())
        );

        let mut cmd = Command::new("ffmpeg");
        cmd.args(&args)
            .stdin(if use_cdp && !is_wayland_dmabuf {
                std::process::Stdio::piped()
            } else {
                std::process::Stdio::null()
            })
            .stdout(if use_gst_rtmp2 {
                std::process::Stdio::piped()
            } else {
                std::process::Stdio::null()
            })
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                if let Some(tx) = wayland_fanout_stop.take() {
                    let _ = tx.send(true);
                }
                if let Some(t) = wayland_fanout_task.take() {
                    t.abort();
                }
                if let Some(vf) = video_fifo_path.take() {
                    let _ = std::fs::remove_file(vf);
                }
                if let Some(src) = attached_source.take() {
                    let var_key = match src {
                        AttachedSource::Wayland { variant, .. } => variant,
                        AttachedSource::Cdp { variant, .. } => variant,
                    };
                    self.detach_shared_source(&var_key, &req.id).await;
                }
                if let Some(t) = audio_task.take() {
                    t.abort();
                }
                if let Some(f) = audio_fifo_path.take() {
                    let _ = std::fs::remove_file(f);
                }
                return Err(format!("failed to launch ffmpeg: {e}"));
            }
        };
        let stderr = child.stderr.take();
        let stdin = child.stdin.take();

        let mut rtmp_relay_child: Option<Child> = None;
        let mut rtmp_relay_stderr_task: Option<tokio::task::JoinHandle<()>> = None;
        #[cfg(unix)]
        if use_gst_rtmp2 {
            let relay_stdin = match child
                .stdout
                .take()
                .ok_or_else(|| "FFmpeg stdout pipe unavailable for rtmp2sink".to_string())
                .and_then(|s| {
                    s.into_owned_fd()
                        .map(std::process::Stdio::from)
                        .map_err(|e| format!("failed to hand off FFmpeg stdout fd: {e}"))
                }) {
                Ok(fd) => fd,
                Err(err) => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    if let Some(tx) = wayland_fanout_stop.take() {
                        let _ = tx.send(true);
                    }
                    if let Some(t) = wayland_fanout_task.take() {
                        t.abort();
                    }
                    if let Some(vf) = video_fifo_path.take() {
                        let _ = std::fs::remove_file(vf);
                    }
                    if let Some(src) = attached_source.take() {
                        let var_key = match src {
                            AttachedSource::Wayland { variant, .. } => variant,
                            AttachedSource::Cdp { variant, .. } => variant,
                        };
                        self.detach_shared_source(&var_key, &req.id).await;
                    }
                    if let Some(t) = audio_task.take() {
                        t.abort();
                    }
                    if let Some(f) = audio_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    return Err(err);
                }
            };

            let mut gcmd = Command::new("gst-launch-1.0");
            gcmd.args(&gst_args)
                .stdin(relay_stdin)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            match gcmd.spawn() {
                Ok(mut gc) => {
                    if let Some(g_err) = gc.stderr.take() {
                        let out_name_g = req.name.clone();
                        let out_id_g = req.id.clone();
                        let secret_g = req.stream_key.clone();
                        let running_g = self.running.clone();
                        let outputs_g = self.outputs.clone();
                        rtmp_relay_stderr_task = Some(tokio::spawn(async move {
                            let mut reader = tokio::io::BufReader::new(g_err);
                            let mut buf = Vec::new();
                            let mut byte = [0u8; 256];
                            while let Ok(n) = reader.read(&mut byte).await {
                                if n == 0 {
                                    break;
                                }
                                buf.extend_from_slice(&byte[..n]);
                                while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                                    let raw =
                                        String::from_utf8_lossy(&buf[..pos]).trim().to_string();
                                    buf.drain(..=pos);
                                    if !raw.is_empty() {
                                        let line = redact_secret(&raw, secret_g.as_deref());
                                        log::warn!("[rtmp2sink/{out_name_g}] {line}");
                                        let mut map = outputs_g.write();
                                        if let Some(st) = map.get_mut(&out_id_g) {
                                            if st.recent_logs.len() >= 40 {
                                                st.recent_logs.remove(0);
                                            }
                                            st.recent_logs.push(line);
                                        }
                                    }
                                }
                            }
                            let mut map = running_g.lock().await;
                            if let Some(handle) = map.get_mut(&out_id_g) {
                                log::warn!(
                                    "[streamer] rtmp2sink relay for '{out_name_g}' exited; terminating paired ffmpeg muxer"
                                );
                                let _ = handle.child.start_kill();
                            }
                        }));
                    }
                    rtmp_relay_child = Some(gc);
                }
                Err(e) => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    if let Some(tx) = wayland_fanout_stop.take() {
                        let _ = tx.send(true);
                    }
                    if let Some(t) = wayland_fanout_task.take() {
                        t.abort();
                    }
                    if let Some(vf) = video_fifo_path.take() {
                        let _ = std::fs::remove_file(vf);
                    }
                    if let Some(src) = attached_source.take() {
                        let var_key = match src {
                            AttachedSource::Wayland { variant, .. } => variant,
                            AttachedSource::Cdp { variant, .. } => variant,
                        };
                        self.detach_shared_source(&var_key, &req.id).await;
                    }
                    if let Some(t) = audio_task.take() {
                        t.abort();
                    }
                    if let Some(f) = audio_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    return Err(format!("failed to launch gst-launch-1.0 rtmp2sink: {e}"));
                }
            }
        }

        let initial_slate = match attached_source {
            Some(AttachedSource::Wayland { in_slate, .. }) => in_slate,
            Some(AttachedSource::Cdp { in_slate, .. }) => in_slate,
            None => false,
        };
        let status = StreamerOutputStatus {
            id: req.id.clone(),
            state: "Running".to_string(),
            fps,
            target_fps: fps,
            bitrate_kbps: bitrate,
            speed: 0.0,
            dropped_frames: 0,
            recent_dropped_frames: 0,
            started_at: Utc::now().timestamp(),
            last_error: String::new(),
            last_command: redacted_cmd.clone(),
            last_exit_code: None,
            recent_logs: Vec::new(),
            in_standby_slate: initial_slate,
            queues: Vec::new(),
        };
        self.outputs.write().insert(req.id.clone(), status);

        let mut pacer_stop = wayland_fanout_stop;
        let mut pacer_task = wayland_fanout_task;
        let mut shared_variant = None;
        match attached_source {
            Some(AttachedSource::Wayland { variant, .. }) => {
                shared_variant = Some(variant);
            }
            Some(AttachedSource::Cdp {
                variant,
                frame_store,
                ..
            }) => {
                let ff_stdin = match stdin {
                    Some(s) => s,
                    None => {
                        let _ = child.kill().await;
                        self.detach_shared_source(&variant, &req.id).await;
                        if let Some(t) = audio_task.take() {
                            t.abort();
                        }
                        if let Some(f) = audio_fifo_path.take() {
                            let _ = std::fs::remove_file(f);
                        }
                        return Err("FFmpeg stdin pipe unavailable".to_string());
                    }
                };
                let (stop_tx, task) = cdp_capture::spawn_frame_pacer(frame_store, fps, ff_stdin);
                pacer_stop = Some(stop_tx);
                pacer_task = Some(task);
                shared_variant = Some(variant);
            }
            None => {}
        }

        self.running.lock().await.insert(
            req.id.clone(),
            RunningOutput {
                child,
                wf_recorder: None,
                wf_stderr_task: None,
                rtmp_relay: rtmp_relay_child,
                rtmp_relay_stderr_task,
                video_fifo_path,
                video_fifo_probe,
                pacer_stop,
                pacer_task,
                shared_variant,
                audio_task,
                audio_fifo_path,
                audio_fifo_probe,
            },
        );

        if let Some(err_stream) = stderr {
            let state_ref = Arc::clone(self);
            let outputs_ref = self.outputs.clone();
            let running_ref = self.running.clone();
            let out_id = req.id.clone();
            let out_name = req.name.clone();
            let secret_copy = req.stream_key.clone();
            tokio::spawn(async move {
                let mut ring: VecDeque<String> = VecDeque::with_capacity(48);
                let mut drop_window: VecDeque<(i64, u64)> = VecDeque::with_capacity(96);
                let mut progress_window: VecDeque<(std::time::Instant, u64, f64)> =
                    VecDeque::with_capacity(64);
                let mut synth_drop_window: VecDeque<(i64, u64)> = VecDeque::with_capacity(96);
                let mut synth_dropped_total: u64 = 0;
                let mut last_sample: Option<(std::time::Instant, u64)> = None;
                let now_init = Utc::now().timestamp();
                drop_window.push_back((now_init, 0));
                synth_drop_window.push_back((now_init, 0));
                read_ffmpeg_segments(err_stream, |raw_line| {
                    let line = redact_secret(raw_line, secret_copy.as_deref());
                    if let Some(p) = parse_ffmpeg_progress(&line) {
                        let now = Utc::now().timestamp();
                        let mono = std::time::Instant::now();
                        let mut map = outputs_ref.write();
                        if let Some(st) = map.get_mut(&out_id) {
                            let target_fps = st.target_fps.max(1) as f64;
                            if p.frame > 0 {
                                match last_sample {
                                    None => {
                                        last_sample = Some((mono, p.frame));
                                    }
                                    Some((prev_t, prev_frame)) => {
                                        let dt = mono.duration_since(prev_t).as_secs_f64();
                                        // Evaluate over 5-second buckets so sub-second FLV pipe
                                        // burst jitter (e.g. 12 + 18 frames across two 0.5s ticks)
                                        // averages out instead of falsely accumulating dropped frames.
                                        if dt >= 5.0 {
                                            if p.frame >= prev_frame {
                                                let expected = (dt * target_fps).floor() as u64;
                                                let actual = p.frame - prev_frame;
                                                if expected > actual + 3 {
                                                    synth_dropped_total = synth_dropped_total
                                                        .saturating_add(expected - actual);
                                                }
                                            }
                                            last_sample = Some((mono, p.frame));
                                        }
                                    }
                                }
                                progress_window.push_back((mono, p.frame, p.out_time_secs));
                                while progress_window.len() >= 2
                                    && mono.duration_since(progress_window[1].0).as_secs_f64()
                                        >= 10.0
                                {
                                    progress_window.pop_front();
                                }
                            }

                            let mut effective_fps = p.fps;
                            let mut effective_speed = p.speed;
                            if let Some(&(base_t, base_frame, base_time)) = progress_window.front()
                            {
                                let dt = mono.duration_since(base_t).as_secs_f64();
                                if dt >= 4.0 && p.frame > base_frame {
                                    let inst_fps = (p.frame - base_frame) as f64 / dt;
                                    effective_fps = inst_fps.round() as u32;
                                    if p.out_time_secs > base_time {
                                        let inst_speed =
                                            ((p.out_time_secs - base_time) / dt) as f32;
                                        if inst_speed.is_finite() && inst_speed > 0.0 {
                                            effective_speed = if effective_speed > 0.0 {
                                                effective_speed.min(inst_speed)
                                            } else {
                                                inst_speed
                                            };
                                        }
                                    }
                                }
                            }

                            if effective_fps > 0 {
                                st.fps = effective_fps;
                            }
                            if p.bitrate_kbps > 0 {
                                st.bitrate_kbps = p.bitrate_kbps;
                            }
                            let effective_cum = p.dropped.max(synth_dropped_total);
                            if effective_cum > st.dropped_frames {
                                st.dropped_frames = effective_cum;
                            }
                            let cum = st.dropped_frames;
                            if drop_window.back().is_some_and(|(ts, _)| *ts == now) {
                                if let Some(last) = drop_window.back_mut() {
                                    last.1 = cum;
                                }
                            } else {
                                drop_window.push_back((now, cum));
                            }
                            if synth_drop_window.back().is_some_and(|(ts, _)| *ts == now) {
                                if let Some(last) = synth_drop_window.back_mut() {
                                    last.1 = synth_dropped_total;
                                }
                            } else {
                                synth_drop_window.push_back((now, synth_dropped_total));
                            }
                            let cutoff = now - 60;
                            while drop_window.len() >= 2 && drop_window[1].0 <= cutoff {
                                drop_window.pop_front();
                            }
                            while synth_drop_window.len() >= 2 && synth_drop_window[1].0 <= cutoff {
                                synth_drop_window.pop_front();
                            }
                            let baseline = drop_window.front().map(|(_, v)| *v).unwrap_or(0);
                            let real_recent = cum.saturating_sub(baseline);
                            let synth_base =
                                synth_drop_window.front().map(|(_, v)| *v).unwrap_or(0);
                            let synth_recent = synth_dropped_total.saturating_sub(synth_base);
                            st.recent_dropped_frames = real_recent.max(synth_recent);
                            if effective_speed > 0.0 {
                                st.speed = effective_speed;
                            }
                        }
                    } else {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            if ring.len() >= 40 {
                                ring.pop_front();
                            }
                            ring.push_back(trimmed.chars().take(320).collect());
                            let mut map = outputs_ref.write();
                            if let Some(st) = map.get_mut(&out_id) {
                                st.recent_logs = ring.iter().cloned().collect();
                            }
                        }
                    }
                })
                .await;
                let mut detached_variant = None;
                let exit_code = if let Some(mut handle) = running_ref.lock().await.remove(&out_id) {
                    if let Some(tx) = handle.pacer_stop.take() {
                        let _ = tx.send(true);
                    }
                    if let Some(task) = handle.pacer_task.take() {
                        task.abort();
                    }
                    detached_variant = handle.shared_variant.take();
                    if let Some(t) = handle.wf_stderr_task.take() {
                        t.abort();
                    }
                    if let Some(mut wf) = handle.wf_recorder.take() {
                        let _ = wf.kill().await;
                        let _ = wf.wait().await;
                    }
                    if let Some(t) = handle.rtmp_relay_stderr_task.take() {
                        t.abort();
                    }
                    if let Some(mut relay) = handle.rtmp_relay.take() {
                        let _ = relay.kill().await;
                        let _ = relay.wait().await;
                    }
                    if let Some(f) = handle.video_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    if let Some(t) = handle.audio_task.take() {
                        t.abort();
                    }
                    if let Some(f) = handle.audio_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    handle.child.wait().await.ok().and_then(|s| s.code())
                } else {
                    None
                };
                if let Some(var) = detached_variant {
                    state_ref.detach_shared_source(&var, &out_id).await;
                }

                let mut map = outputs_ref.write();
                if let Some(st) = map.get_mut(&out_id)
                    && st.state != "Stopped"
                {
                    let tail = ring
                        .iter()
                        .rev()
                        .filter(|l| !l.trim().is_empty())
                        .take(3)
                        .cloned()
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join(" | ");
                    st.state = "Error".to_string();
                    st.fps = 0;
                    st.bitrate_kbps = 0;
                    st.speed = 0.0;
                    st.in_standby_slate = false;
                    st.last_exit_code = exit_code;
                    st.last_error = if tail.is_empty() {
                        format!(
                            "FFmpeg exited (code {})",
                            exit_code.map_or_else(|| "signal".into(), |c| c.to_string())
                        )
                    } else {
                        tail
                    };
                    log::error!("[streamer] '{}' exited: {}", out_name, st.last_error);
                }
            });
        }

        log::info!(
            "[streamer] Started '{}' ({} @ {}fps, backend={})",
            req.name,
            req.resolution,
            fps,
            if is_wayland_dmabuf {
                "wayland-dmabuf"
            } else if use_cdp {
                "chrome-cdp"
            } else {
                "fake"
            }
        );
        Ok(format!("Started {}", req.name))
    }
}

/// Continuously reads 48kHz stereo s16le PCM from the coordinator's audio FIFO in a
/// decoupled reader task and broadcasts strict 20.000ms wall-clock frames (50 frames/sec)
/// to all FFmpeg encoders. When the coordinator is offline or restarting, the pacer emits
/// silent PCM frames on the exact same 20ms cadence with zero drift or blocking-thread leaks.
const AUDIO_HUB_BROADCAST_CAPACITY: usize = 128;

struct AudioHubHandles {
    tx: broadcast::Sender<Arc<Vec<u8>>>,
    ring: Arc<parking_lot::Mutex<VecDeque<u8>>>,
    ring_capacity: u64,
    broadcast_capacity: u64,
    guest_audio: Arc<parking_lot::Mutex<GuestAudioMixer>>,
}

const GUEST_CHUNK_SAMPLES: usize = 1920; // 960 stereo frames = 20ms at 48kHz

fn soft_limit_sample(x: f32) -> f32 {
    let a = x.abs();
    if a <= 0.88 {
        x
    } else {
        let excess = (a - 0.88) / 0.12;
        (0.88 + 0.12 * excess.tanh()).copysign(x)
    }
}

struct GuestAudioMixer {
    buf: VecDeque<i16>,
    primed: bool,
    session_active: bool,
    active_until: Option<std::time::Instant>,
    target_duck_gain: f32,
    current_duck_gain: f32,
    mic_gain: f32,
    target_delay_samples: usize,
    muted: bool,
}

impl GuestAudioMixer {
    fn new() -> Self {
        Self {
            buf: VecDeque::with_capacity(48_000 * 2),
            primed: false,
            session_active: false,
            active_until: None,
            target_duck_gain: 10.0f32.powf(-14.0 / 20.0),
            current_duck_gain: 1.0,
            mic_gain: 1.0,
            target_delay_samples: 150 * 48 * 2,
            muted: false,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push_pcm(
        &mut self,
        bytes: &[u8],
        channels: u32,
        duck_db: f32,
        mic_gain: f32,
        delay_ms: u32,
        muted: bool,
        now: std::time::Instant,
    ) {
        self.session_active = true;
        self.active_until = Some(now + std::time::Duration::from_millis(750));
        self.target_duck_gain = 10.0f32.powf(duck_db.clamp(-36.0, 0.0) / 20.0);
        self.mic_gain = mic_gain.clamp(0.0, 2.5);
        self.target_delay_samples = (delay_ms.min(800) as usize) * 48 * 2;
        self.muted = muted;

        if muted {
            self.buf.clear();
            self.primed = false;
            return;
        }

        if channels <= 1 {
            for pair in bytes.chunks_exact(2) {
                let s = i16::from_le_bytes([pair[0], pair[1]]);
                self.buf.push_back(s);
                self.buf.push_back(s);
            }
        } else {
            for frame in bytes.chunks_exact(4) {
                let l = i16::from_le_bytes([frame[0], frame[1]]);
                let r = i16::from_le_bytes([frame[2], frame[3]]);
                self.buf.push_back(l);
                self.buf.push_back(r);
            }
        }

        // Cap buffer to target delay + ~250ms headroom so latency never drifts
        let max_samples = (self.target_delay_samples + 24_000).max(28_800);
        while self.buf.len() > max_samples {
            self.buf.pop_front();
            self.buf.pop_front();
        }
    }

    fn stop(&mut self) {
        self.session_active = false;
        self.active_until = None;
        self.buf.clear();
        self.primed = false;
        self.muted = false;
    }

    /// Mixes guest PCM over a 20ms 48kHz stereo s16le music frame with smooth music ducking
    /// and soft-limiting. Returns `None` when completely idle for zero off-air overhead.
    fn mix_frame_if_active(
        &mut self,
        music_bytes: &[u8],
        now: std::time::Instant,
    ) -> Option<Vec<u8>> {
        let is_active = self.session_active && self.active_until.is_some_and(|t| now < t);
        if !is_active {
            self.session_active = false;
            self.active_until = None;
            self.buf.clear();
            self.primed = false;
        }

        let goal_duck = if is_active && !self.muted {
            self.target_duck_gain
        } else {
            1.0
        };

        if !is_active && (self.current_duck_gain - 1.0).abs() < 0.001 && self.buf.is_empty() {
            self.current_duck_gain = 1.0;
            return None;
        }

        let start_duck = self.current_duck_gain;
        let alpha = if goal_duck < start_duck { 0.18 } else { 0.035 };
        let mut end_duck = start_duck + (goal_duck - start_duck) * alpha;
        if (end_duck - goal_duck).abs() < 0.0015 {
            end_duck = goal_duck;
        }
        self.current_duck_gain = end_duck;

        if is_active && !self.muted && !self.primed {
            let needed = self.target_delay_samples + GUEST_CHUNK_SAMPLES;
            if self.buf.len() >= needed {
                self.primed = true;
            }
        }

        let frames = music_bytes.len() / 4;
        let mut out = Vec::with_capacity(music_bytes.len());
        let denom = frames.max(1) as f32;
        for f in 0..frames {
            let b = f * 4;
            let ml = i16::from_le_bytes([music_bytes[b], music_bytes[b + 1]]) as f32 / 32768.0;
            let mr = i16::from_le_bytes([music_bytes[b + 2], music_bytes[b + 3]]) as f32 / 32768.0;
            let duck = start_duck + (end_duck - start_duck) * (f as f32 / denom);
            let (gl, gr) = if self.primed && !self.muted && self.buf.len() >= 2 {
                let l = self.buf.pop_front().unwrap_or(0) as f32 / 32768.0;
                let r = self.buf.pop_front().unwrap_or(0) as f32 / 32768.0;
                (l * self.mic_gain, r * self.mic_gain)
            } else {
                (0.0, 0.0)
            };
            let ol = (soft_limit_sample(ml * duck + gl).clamp(-1.0, 1.0) * 32767.0) as i16;
            let or = (soft_limit_sample(mr * duck + gr).clamp(-1.0, 1.0) * 32767.0) as i16;
            out.extend_from_slice(&ol.to_le_bytes());
            out.extend_from_slice(&or.to_le_bytes());
        }

        if self.primed && self.buf.len() < 2 {
            self.primed = false;
        }
        Some(out)
    }
}

fn spawn_continuous_audio_hub(coord_fifo: PathBuf) -> AudioHubHandles {
    let (tx, _rx) = broadcast::channel::<Arc<Vec<u8>>>(AUDIO_HUB_BROADCAST_CAPACITY);
    let tx_hub = tx.clone();
    // 48000 Hz * 2 channels * 2 bytes * 0.02s = 3840 bytes per 20ms frame
    const FRAME_BYTES: usize = 3840;
    const MAX_RING_BYTES: usize = FRAME_BYTES * 10; // 200ms ring buffer
    let ring: Arc<parking_lot::Mutex<VecDeque<u8>>> = Arc::new(parking_lot::Mutex::new(
        VecDeque::with_capacity(MAX_RING_BYTES),
    ));
    let ring_out = ring.clone();
    let guest_audio = Arc::new(parking_lot::Mutex::new(GuestAudioMixer::new()));
    let guest_audio_hub = guest_audio.clone();

    // Task 1: Dedicated FIFO reader feeding the in-memory ring buffer
    let ring_writer = ring.clone();
    let tx_probe = tx.clone();
    tokio::spawn(async move {
        let mut chunk = vec![0u8; FRAME_BYTES];
        loop {
            if tx_probe.receiver_count() == 0 || !coord_fifo.exists() {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                continue;
            }
            let Ok(mut f) = tokio::fs::OpenOptions::new()
                .read(true)
                .open(&coord_fifo)
                .await
            else {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                continue;
            };
            loop {
                if tx_probe.receiver_count() == 0 {
                    break;
                }
                if ring_writer.lock().len() >= MAX_RING_BYTES - FRAME_BYTES {
                    tokio::time::sleep(std::time::Duration::from_millis(15)).await;
                    continue;
                }
                match f.read(&mut chunk).await {
                    Ok(0) | Err(_) => {
                        // Coordinator restarted / closed FIFO; retry after short pause
                        break;
                    }
                    Ok(n) => {
                        let mut q = ring_writer.lock();
                        q.extend(&chunk[..n]);
                        while q.len() > MAX_RING_BYTES {
                            q.pop_front();
                        }
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    });

    // Task 2: Pure non-blocking wall-clock 20ms broadcaster (exact 48,000 Hz output)
    let silence = Arc::new(vec![0u8; FRAME_BYTES]);
    tokio::spawn(async move {
        let frame_dur = std::time::Duration::from_millis(20);
        let mut next_deadline = tokio::time::Instant::now();
        loop {
            tokio::time::sleep_until(next_deadline).await;
            next_deadline += frame_dur;
            let now = tokio::time::Instant::now();
            if now > next_deadline + std::time::Duration::from_secs(2) {
                next_deadline = now;
            }
            if tx_hub.receiver_count() == 0 {
                ring.lock().clear();
                continue;
            }
            let frame = {
                let mut q = ring.lock();
                if q.len() >= FRAME_BYTES {
                    let mut buf = Vec::with_capacity(FRAME_BYTES);
                    for _ in 0..FRAME_BYTES {
                        if let Some(b) = q.pop_front() {
                            buf.push(b);
                        }
                    }
                    Arc::new(buf)
                } else {
                    silence.clone()
                }
            };
            let out_frame = {
                let mut gm = guest_audio_hub.lock();
                if let Some(mixed) = gm.mix_frame_if_active(&frame, std::time::Instant::now()) {
                    Arc::new(mixed)
                } else {
                    frame
                }
            };
            let _ = tx_hub.send(out_frame);
        }
    });

    AudioHubHandles {
        tx,
        ring: ring_out,
        ring_capacity: MAX_RING_BYTES as u64,
        broadcast_capacity: AUDIO_HUB_BROADCAST_CAPACITY as u64,
        guest_audio,
    }
}

fn ensure_fifo(path: &Path) -> bool {
    let _ = std::fs::remove_file(path);
    std::process::Command::new("mkfifo")
        .arg(path)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn parse_resolution(res: &str) -> (u32, u32) {
    let Some((w, h)) = res.split_once('x') else {
        return (1920, 1080);
    };
    let width = w.trim().parse::<u32>().unwrap_or(1920).clamp(320, 7680);
    let height = h.trim().parse::<u32>().unwrap_or(1080).clamp(240, 4320);
    (width, height)
}

fn redact_secret(input: &str, secret: Option<&str>) -> String {
    match secret {
        Some(s) if !s.trim().is_empty() => input.replace(s.trim(), "[REDACTED]"),
        _ => input.to_string(),
    }
}

struct FfmpegProgress {
    frame: u64,
    fps: u32,
    bitrate_kbps: u32,
    dropped: u64,
    speed: f32,
    out_time_secs: f64,
}

fn parse_ffmpeg_time_secs(raw: &str) -> Option<f64> {
    let mut parts = raw.trim().split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    let total = h * 3600.0 + m * 60.0 + s;
    if total.is_finite() && total >= 0.0 {
        Some(total)
    } else {
        None
    }
}

fn parse_ffmpeg_progress(line: &str) -> Option<FfmpegProgress> {
    if !line.contains("fps=") || !line.contains("bitrate=") {
        return None;
    }
    let frame = extract_metric(line, "frame=")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let fps = extract_metric(line, "fps=")
        .and_then(|v| v.parse::<f32>().ok())
        .map(|v| v.round() as u32)
        .unwrap_or(0);
    let bitrate_kbps = extract_metric(line, "bitrate=")
        .and_then(|v| v.trim_end_matches("kbits/s").parse::<f32>().ok())
        .map(|v| v.round() as u32)
        .unwrap_or(0);
    let dropped = extract_metric(line, "drop=")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let speed = extract_metric(line, "speed=")
        .and_then(|v| v.trim_end_matches('x').parse::<f32>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.0);
    let out_time_secs = extract_metric(line, "time=")
        .and_then(parse_ffmpeg_time_secs)
        .unwrap_or(0.0);
    Some(FfmpegProgress {
        frame,
        fps,
        bitrate_kbps,
        dropped,
        speed,
        out_time_secs,
    })
}

/// Opens a non-blocking read-only probe descriptor on a named FIFO so we can inspect its kernel
/// buffer occupancy (`FIONREAD`) and capacity (`F_GETPIPE_SZ`) without ever blocking or preventing
/// writer EOF delivery.
fn open_fifo_probe(path: &Path) -> Option<std::fs::File> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NONBLOCK: i32 = 0o4000;
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(O_NONBLOCK)
            .open(path)
            .ok()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = path;
        None
    }
}

/// Expands a Linux named FIFO's kernel pipe buffer (default 64 KB) via `F_SETPIPE_SZ` and returns
/// the non-blocking read-only probe descriptor so the caller can keep the larger pipe capacity
/// alive and sample live fill level (`FIONREAD`).
fn expand_fifo_buffer(path: &Path, size_bytes: i32) -> Option<std::fs::File> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::io::AsRawFd;

        const F_SETPIPE_SZ: i32 = 1031;
        unsafe extern "C" {
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        }

        let file = open_fifo_probe(path)?;
        let mut res = unsafe { fcntl(file.as_raw_fd(), F_SETPIPE_SZ, size_bytes) };
        if res <= 0 && size_bytes > 1_048_576 {
            res = unsafe { fcntl(file.as_raw_fd(), F_SETPIPE_SZ, 1_048_576) };
        }
        if res > 0 {
            log::info!(
                "[streamer] Expanded video FIFO {} buffer to {} KB",
                path.display(),
                res / 1024
            );
        }
        Some(file)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (path, size_bytes);
        None
    }
}

/// Returns `(queued_bytes, capacity_bytes)` for an open Linux FIFO/pipe descriptor.
fn sample_fifo_queue(file: &std::fs::File) -> Option<(u64, u64)> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::io::AsRawFd;

        const FIONREAD: std::ffi::c_ulong = 0x541B;
        const F_GETPIPE_SZ: i32 = 1032;
        unsafe extern "C" {
            fn ioctl(fd: i32, request: std::ffi::c_ulong, ...) -> i32;
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        }

        let fd = file.as_raw_fd();
        let mut queued: i32 = 0;
        let rc = unsafe { ioctl(fd, FIONREAD, &mut queued) };
        let cap = unsafe { fcntl(fd, F_GETPIPE_SZ) };
        if rc == 0 && cap > 0 {
            return Some((queued.max(0) as u64, cap as u64));
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = file;
        None
    }
}

/// Parses `/proc/net/tcp` or `/proc/net/tcp6` content for the first ESTABLISHED non-loopback
/// socket matching `inodes`, returning `(tx_queue_bytes, rx_queue_bytes)`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_proc_net_tcp_queues(
    content: &str,
    inodes: &HashSet<u64>,
    is_v6: bool,
) -> Option<(u64, u64)> {
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 {
            continue;
        }
        // State 01 = TCP_ESTABLISHED
        if cols[3] != "01" {
            continue;
        }
        let Ok(inode) = cols[9].parse::<u64>() else {
            continue;
        };
        if !inodes.contains(&inode) {
            continue;
        }
        // Skip loopback sockets (127.0.0.1 = 0100007F in little-endian hex, ::1 = 0000...01000000)
        let rem_addr = cols[2].split(':').next().unwrap_or("");
        if (!is_v6 && rem_addr == "0100007F")
            || (is_v6 && rem_addr == "00000000000000000000000001000000")
        {
            continue;
        }
        let Some((tx_hex, rx_hex)) = cols[4].split_once(':') else {
            continue;
        };
        if let (Ok(tx), Ok(rx)) = (
            u64::from_str_radix(tx_hex, 16),
            u64::from_str_radix(rx_hex, 16),
        ) {
            return Some((tx, rx));
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn read_sysctl_max_u64(path: &str, default_val: u64) -> u64 {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| s.split_whitespace().last()?.parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(default_val)
}

/// Samples kernel TCP `(send_q, send_cap, recv_q, recv_cap)` in bytes for a process's active
/// remote TCP socket by inspecting `/proc/<pid>/fd` and `/proc/net/tcp{,6}`.
fn sample_process_tcp_queues(pid: u32) -> Option<(u64, u64, u64, u64)> {
    #[cfg(target_os = "linux")]
    {
        let mut inodes = HashSet::new();
        let entries = std::fs::read_dir(format!("/proc/{pid}/fd")).ok()?;
        for entry in entries.flatten() {
            if let Ok(target) = std::fs::read_link(entry.path())
                && let Some(s) = target.to_str()
                && let Some(rest) = s.strip_prefix("socket:[")
                && let Some(num) = rest.strip_suffix(']')
                && let Ok(inode) = num.parse::<u64>()
            {
                inodes.insert(inode);
            }
        }
        if inodes.is_empty() {
            return None;
        }
        let queues = std::fs::read_to_string("/proc/net/tcp")
            .ok()
            .and_then(|c| parse_proc_net_tcp_queues(&c, &inodes, false))
            .or_else(|| {
                std::fs::read_to_string("/proc/net/tcp6")
                    .ok()
                    .and_then(|c| parse_proc_net_tcp_queues(&c, &inodes, true))
            })?;
        let send_cap = read_sysctl_max_u64("/proc/sys/net/ipv4/tcp_wmem", 4_194_304);
        let recv_cap = read_sysctl_max_u64("/proc/sys/net/ipv4/tcp_rmem", 6_291_456);
        Some((queues.0, send_cap, queues.1, recv_cap))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        None
    }
}

async fn read_ffmpeg_segments<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    mut on_line: impl FnMut(&str),
) {
    let mut buf = [0u8; 4096];
    let mut pending: Vec<u8> = Vec::with_capacity(512);
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                for &b in &buf[..n] {
                    if b == b'\r' || b == b'\n' {
                        if !pending.is_empty() {
                            let s = String::from_utf8_lossy(&pending);
                            on_line(&s);
                            pending.clear();
                        }
                    } else if pending.len() < 4096 {
                        pending.push(b);
                    }
                }
            }
            Err(_) => break,
        }
    }
    if !pending.is_empty() {
        let s = String::from_utf8_lossy(&pending);
        on_line(&s);
    }
}

fn extract_metric<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let idx = line.rfind(key)?;
    let rest = line[idx + key.len()..].trim_start();
    rest.split_whitespace().next()
}

async fn api_health(State(st): State<Arc<StreamerState>>) -> Json<serde_json::Value> {
    let active = st
        .outputs
        .read()
        .values()
        .filter(|o| o.state == "Running")
        .count();
    Json(serde_json::json!({
        "ok": true,
        "pid": std::process::id(),
        "uptime_secs": (Utc::now().timestamp() - st.started_at).max(0),
        "active_outputs": active,
        "binary_fingerprint": st.binary_fingerprint,
    }))
}

async fn api_shutdown(State(st): State<Arc<StreamerState>>) -> Json<serde_json::Value> {
    let _ = st.shutdown_tx.send(true);
    Json(serde_json::json!({ "ok": true, "message": "Shutting down livemap-streamer" }))
}

async fn api_list_outputs(State(st): State<Arc<StreamerState>>) -> Json<Vec<StreamerOutputStatus>> {
    let mut list: Vec<StreamerOutputStatus> = st.outputs.read().values().cloned().collect();
    let running = st.running.lock().await;
    for out in &mut list {
        if out.state != "Running" {
            out.queues.clear();
            continue;
        }
        let Some(handle) = running.get(&out.id) else {
            out.queues.clear();
            continue;
        };
        let group = format!("output:{}", out.id);
        let mut qs = Vec::new();
        if let Some(ref probe) = handle.video_fifo_probe
            && let Some((cur, cap)) = sample_fifo_queue(probe)
        {
            qs.push(QueueMetric {
                id: "video_fifo".into(),
                label: "Video FIFO".into(),
                group: group.clone(),
                current: cur,
                capacity: cap,
                unit: "bytes".into(),
            });
        }
        if let Some(ref probe) = handle.audio_fifo_probe
            && let Some((cur, cap)) = sample_fifo_queue(probe)
        {
            qs.push(QueueMetric {
                id: "audio_fifo".into(),
                label: "Audio FIFO".into(),
                group: group.clone(),
                current: cur,
                capacity: cap,
                unit: "bytes".into(),
            });
        }
        let egress_pid = handle
            .rtmp_relay
            .as_ref()
            .and_then(|c| c.id())
            .or_else(|| handle.child.id());
        if let Some(pid) = egress_pid
            && let Some((send_q, send_cap, recv_q, recv_cap)) = sample_process_tcp_queues(pid)
        {
            qs.push(QueueMetric {
                id: "tcp_send_q".into(),
                label: "TCP Send-Q".into(),
                group: group.clone(),
                current: send_q,
                capacity: send_cap,
                unit: "bytes".into(),
            });
            qs.push(QueueMetric {
                id: "tcp_recv_q".into(),
                label: "TCP Recv-Q".into(),
                group,
                current: recv_q,
                capacity: recv_cap,
                unit: "bytes".into(),
            });
        }
        out.queues = qs;
    }
    Json(list)
}

async fn api_queues(State(st): State<Arc<StreamerState>>) -> Json<Vec<QueueMetric>> {
    let mut qs = vec![
        QueueMetric {
            id: "audio_ring".into(),
            label: "Audio Ring Buffer".into(),
            group: "streamer".into(),
            current: st.audio_ring.lock().len() as u64,
            capacity: st.audio_ring_capacity,
            unit: "bytes".into(),
        },
        QueueMetric {
            id: "audio_broadcast".into(),
            label: "Audio Broadcast".into(),
            group: "streamer".into(),
            current: st.audio_tx.len() as u64,
            capacity: st.audio_broadcast_capacity,
            unit: "items".into(),
        },
    ];
    if st.coord_audio_fifo_path.exists()
        && let Some(probe) = open_fifo_probe(&st.coord_audio_fifo_path)
        && let Some((cur, cap)) = sample_fifo_queue(&probe)
    {
        qs.push(QueueMetric {
            id: "coord_audio_fifo".into(),
            label: "Mixer Audio FIFO".into(),
            group: "streamer".into(),
            current: cur,
            capacity: cap,
            unit: "bytes".into(),
        });
    }
    Json(qs)
}

async fn api_start_output(
    State(st): State<Arc<StreamerState>>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<StreamerStartRequest>,
) -> Json<serde_json::Value> {
    req.id = id;
    match st.start_output(req).await {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "message": msg })),
        Err(err) => Json(serde_json::json!({ "ok": false, "message": err })),
    }
}

async fn api_stop_output(
    State(st): State<Arc<StreamerState>>,
    AxumPath(id): AxumPath<String>,
) -> Json<serde_json::Value> {
    st.stop_output(&id).await;
    Json(serde_json::json!({ "ok": true, "message": "Output stopped" }))
}

async fn api_preview_meta(State(st): State<Arc<StreamerState>>) -> Json<StreamerDualPreviewMeta> {
    Json(StreamerDualPreviewMeta {
        horizontal: st.preview_h_meta.read().clone(),
        vertical: st.preview_v_meta.read().clone(),
    })
}

#[derive(Deserialize)]
struct OrientationQuery {
    orientation: Option<String>,
}

async fn api_preview_jpg(
    State(st): State<Arc<StreamerState>>,
    Query(q): Query<OrientationQuery>,
) -> impl IntoResponse {
    st.preview_last_viewed
        .store(Utc::now().timestamp(), Ordering::Relaxed);
    let vertical = matches!(
        q.orientation
            .as_deref()
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("vertical") | Some("v") | Some("9:16")
    );
    let bytes = if vertical {
        st.preview_v.read().clone()
    } else {
        st.preview_h.read().clone()
    };
    if let Some(jpeg) = bytes {
        (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, "image/jpeg"),
                (axum::http::header::CACHE_CONTROL, "no-store"),
            ],
            jpeg,
        )
            .into_response()
    } else {
        (StatusCode::NOT_FOUND, "No preview yet").into_response()
    }
}

async fn api_get_audio(State(st): State<Arc<StreamerState>>) -> Json<audio::AudioSnapshot> {
    Json(st.audio.snapshot())
}

async fn api_control_audio(
    State(st): State<Arc<StreamerState>>,
    Json(cmd): Json<audio::AudioCtrl>,
) -> Json<audio::AudioSnapshot> {
    st.audio.send(cmd).await;
    tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    Json(st.audio.snapshot())
}

#[derive(Deserialize)]
struct GuestPcmQuery {
    #[serde(default = "default_guest_channels")]
    channels: u32,
    #[serde(default = "default_guest_duck_db")]
    duck_db: f32,
    #[serde(default = "default_guest_mic_gain")]
    mic_gain: f32,
    #[serde(default = "default_guest_delay_ms")]
    delay_ms: u32,
    #[serde(default)]
    muted: bool,
}

fn default_guest_channels() -> u32 {
    1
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

async fn api_guest_audio_pcm(
    State(st): State<Arc<StreamerState>>,
    Query(q): Query<GuestPcmQuery>,
    body: axum::body::Bytes,
) -> StatusCode {
    st.guest_audio.lock().push_pcm(
        &body,
        q.channels,
        q.duck_db,
        q.mic_gain,
        q.delay_ms,
        q.muted,
        std::time::Instant::now(),
    );
    StatusCode::NO_CONTENT
}

async fn api_guest_audio_stop(State(st): State<Arc<StreamerState>>) -> StatusCode {
    st.guest_audio.lock().stop();
    StatusCode::NO_CONTENT
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();
    let cli = Cli::parse();
    let audio = Arc::new(audio::AudioEngine::new(
        &cli.music_dir,
        &cli.csd_dir,
        cli.coordinator_audio_fifo.clone(),
    ));
    let audio_hub = spawn_continuous_audio_hub(cli.coordinator_audio_fifo.clone());
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let state = StreamerState::new(
        audio_hub,
        cli.coordinator_audio_fifo.clone(),
        audio,
        shutdown_tx,
    );

    let app = axum::Router::new()
        .route("/health", get(api_health))
        .route("/queues", get(api_queues))
        .route("/shutdown", post(api_shutdown))
        .route("/outputs", get(api_list_outputs))
        .route("/outputs/{id}/start", post(api_start_output))
        .route("/outputs/{id}/stop", post(api_stop_output))
        .route("/audio", get(api_get_audio))
        .route("/audio/control", post(api_control_audio))
        .route("/audio/guest/pcm", post(api_guest_audio_pcm))
        .route("/audio/guest/stop", post(api_guest_audio_stop))
        .route("/preview/meta", get(api_preview_meta))
        .route("/preview.jpg", get(api_preview_jpg))
        .with_state(state.clone());

    let addr: std::net::SocketAddr = cli.listen.parse()?;
    log::info!(
        "livemap-streamer media plane listening on http://{addr} (pid={})",
        std::process::id()
    );
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(shutdown_rx))
        .await?;
    log::info!("[streamer] Shutting down; stopping all active outputs");
    state.stop_all_outputs().await;
    Ok(())
}

async fn shutdown_signal(mut api_rx: tokio::sync::watch::Receiver<bool>) {
    let wait_api = async {
        while !*api_rx.borrow() {
            if api_rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        tokio::select! {
            _ = wait_api => {}
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        tokio::select! {
            _ = wait_api => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_proc_net_tcp_queues;
    use std::collections::HashSet;

    #[test]
    fn parses_proc_net_tcp_remote_socket_queues() {
        let sample = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:C385 0100007F:9A12 01 00001000:00002000 00:00000000 00000000  1000        0 11111
   1: 725AA8C0:CF32 86DEC2AD:01BB 01 00048677:00000010 02:00000015 00000000  1000        0 22222
";
        let mut inodes = HashSet::new();
        inodes.insert(11111);
        inodes.insert(22222);
        // Should skip loopback inode 11111 and pick remote inode 22222
        assert_eq!(
            parse_proc_net_tcp_queues(sample, &inodes, false),
            Some((0x00048677, 0x00000010))
        );
    }

    #[test]
    fn guest_audio_mixer_ducks_delays_and_restores() {
        let mut mixer = super::GuestAudioMixer::new();
        let t0 = std::time::Instant::now();
        // Constant 0.5 amplitude music frame (3840 bytes = 960 stereo frames)
        let mut music = Vec::with_capacity(3840);
        for _ in 0..1920 {
            music.extend_from_slice(&16_000i16.to_le_bytes());
        }

        // Completely idle -> returns None (zero-alloc pass-through)
        assert!(mixer.mix_frame_if_active(&music, t0).is_none());

        // Push 20ms of mono 0.25 amplitude voice with 40ms delay and -14dB ducking
        let mut voice = Vec::with_capacity(1920);
        for _ in 0..960 {
            voice.extend_from_slice(&8_000i16.to_le_bytes());
        }
        mixer.push_pcm(&voice, 1, -14.0, 1.0, 40, false, t0);
        // Music immediately begins ducking even while delay buffer primes
        let out1 = mixer
            .mix_frame_if_active(&music, t0 + std::time::Duration::from_millis(20))
            .expect("active mix");
        let last_sample = i16::from_le_bytes([out1[3838], out1[3839]]);
        assert!(
            last_sample < 15_000,
            "music should duck smoothly below 16000, got {last_sample}"
        );

        // Push two more 20ms chunks so 40ms delay + 20ms frame is primed
        mixer.push_pcm(
            &voice,
            1,
            -14.0,
            1.0,
            40,
            false,
            t0 + std::time::Duration::from_millis(20),
        );
        mixer.push_pcm(
            &voice,
            1,
            -14.0,
            1.0,
            40,
            false,
            t0 + std::time::Duration::from_millis(40),
        );
        let out2 = mixer
            .mix_frame_if_active(&music, t0 + std::time::Duration::from_millis(60))
            .expect("primed mix");
        assert!(mixer.primed || mixer.buf.len() >= 1920);
        let mixed_sample = i16::from_le_bytes([out2[0], out2[1]]);
        assert!(
            mixed_sample > 8_000,
            "mixed sample should include ducked music + voice, got {mixed_sample}"
        );

        // Stop guest audio -> duck gain smoothly restores back to 1.0
        mixer.stop();
        let mut restored = false;
        for step in 0..160 {
            let t = t0 + std::time::Duration::from_millis(80 + step * 20);
            if mixer.mix_frame_if_active(&music, t).is_none() {
                restored = true;
                break;
            }
        }
        assert!(
            restored,
            "music gain should smoothly restore to 1.0 after stop"
        );
    }
}
