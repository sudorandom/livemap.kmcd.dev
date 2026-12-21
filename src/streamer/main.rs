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
    video_fifo_path: Option<PathBuf>,
    pacer_stop: Option<tokio::sync::watch::Sender<bool>>,
    pacer_task: Option<tokio::task::JoinHandle<()>>,
    shared_variant: Option<String>,
    audio_task: Option<tokio::task::JoinHandle<()>>,
    audio_fifo_path: Option<PathBuf>,
}

enum AttachedSource {
    Wayland {
        variant: String,
        runtime_dir: PathBuf,
        wayland_display: String,
        output_name: String,
        vaapi_dev: String,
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
    viewer_url: String,
    frame_store: cdp_capture::SharedFrameStore,
    in_slate: Arc<AtomicBool>,
    subscriber_ids: Arc<RwLock<HashSet<String>>>,
    subscribers: HashMap<String, (u32, u32, u32)>,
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
    audio: Arc<audio::AudioEngine>,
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
        audio_tx: broadcast::Sender<Arc<Vec<u8>>>,
        audio: Arc<audio::AudioEngine>,
        shutdown_tx: tokio::sync::watch::Sender<bool>,
    ) -> Arc<Self> {
        Arc::new(Self {
            started_at: Utc::now().timestamp(),
            binary_fingerprint: current_binary_fingerprint(),
            outputs: Arc::new(RwLock::new(HashMap::new())),
            running: Arc::new(AsyncMutex::new(HashMap::new())),
            shared_sources: Arc::new(AsyncMutex::new(HashMap::new())),
            audio_tx,
            audio,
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
                    .insert(output_id.to_string(), (width, height, fps));
                src.subscriber_ids.write().insert(output_id.to_string());
                let max_w = src.subscribers.values().map(|v| v.0).max().unwrap_or(width);
                let max_h = src
                    .subscribers
                    .values()
                    .map(|v| v.1)
                    .max()
                    .unwrap_or(height);
                let max_fps = src.subscribers.values().map(|v| v.2).max().unwrap_or(fps);

                let backend_changed = src.wayland.is_some() != prefer_wayland;
                if max_w > src.width || max_h > src.height || max_fps > src.fps || backend_changed {
                    log::info!(
                        "[streamer] Reconfiguring shared '{}' browser source {}x{}@{} -> {}x{}@{} (wayland={}) for '{}'",
                        variant,
                        src.width,
                        src.height,
                        src.fps,
                        max_w,
                        max_h,
                        max_fps,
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
                        runtime_dir: wl.runtime_dir.clone(),
                        wayland_display: wl.wayland_display.clone(),
                        output_name: wl.output_name.clone(),
                        vaapi_dev: dev.to_string(),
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
                subs.insert(output_id.to_string(), (width, height, fps));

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
                            dev.to_string(),
                            in_slate.clone(),
                            subscriber_ids.clone(),
                        )
                        .await
                    {
                        Ok(wl) => {
                            let attached = AttachedSource::Wayland {
                                variant: variant.to_string(),
                                runtime_dir: wl.runtime_dir.clone(),
                                wayland_display: wl.wayland_display.clone(),
                                output_name: wl.output_name.clone(),
                                vaapi_dev: dev.to_string(),
                                in_slate: false,
                            };
                            log::info!(
                                "[streamer] Started shared '{}' Wayland DMA-BUF source ({}x{}@{})",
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

        // Per-output audio FIFO fed from the streamer's continuous audio/silence broadcast hub
        let mut audio_fifo_path: Option<PathBuf> = None;
        let mut audio_task: Option<tokio::task::JoinHandle<()>> = None;
        if req.kind != "fake" {
            let fifo = std::env::temp_dir().join(format!("livemap-streamer-aud-{}.pcm", req.id));
            if ensure_fifo(&fifo) {
                let audio_tx = self.audio_tx.clone();
                let fifo_for_writer = fifo.clone();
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
                                loop {
                                    match rx.recv().await {
                                        Ok(chunk) => {
                                            if file.write_all(&chunk).await.is_err() {
                                                break;
                                            }
                                        }
                                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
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

        let mut wf_recorder_child: Option<Child> = None;
        let mut wf_stderr_task: Option<tokio::task::JoinHandle<()>> = None;
        let mut video_fifo_path: Option<PathBuf> = None;
        let mut wf_cmd_prefix = String::new();

        let is_wayland_dmabuf = matches!(attached_source, Some(AttachedSource::Wayland { .. }));
        let (src_w, src_h) = match attached_source {
            Some(AttachedSource::Cdp { src_w, src_h, .. }) => (src_w, src_h),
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
            ref runtime_dir,
            ref wayland_display,
            ref output_name,
            vaapi_dev: ref wl_dev,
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

            // Expand the Linux kernel FIFO buffer from 64 KB (only ~22ms at 23.5 Mbps 4K, smaller
            // than a single 568 KB keyframe) to 1 MB (~350ms) so brief RTMP TCP jitter never
            // back-pressures wf-recorder into dropping Wayland frames.
            expand_fifo_buffer(&vfifo, 1_048_576);

            match wayland_capture::spawn_wf_recorder_encoder(
                runtime_dir,
                wayland_display,
                output_name,
                wl_dev,
                width,
                height,
                fps,
                bitrate,
                &vfifo,
            ) {
                Ok((mut wf_child, cmd_str)) => {
                    wf_cmd_prefix = format!("{cmd_str} |\n");
                    if let Some(wf_err) = wf_child.stderr.take() {
                        let out_name_wf = req.name.clone();
                        let out_id_wf = req.id.clone();
                        let running_wf = self.running.clone();
                        wf_stderr_task = Some(tokio::spawn(async move {
                            let mut reader = tokio::io::BufReader::new(wf_err);
                            let mut buf = Vec::new();
                            let mut byte = [0u8; 256];
                            while let Ok(n) = reader.read(&mut byte).await {
                                if n == 0 {
                                    break;
                                }
                                buf.extend_from_slice(&byte[..n]);
                                while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                                    let line =
                                        String::from_utf8_lossy(&buf[..pos]).trim().to_string();
                                    buf.drain(..=pos);
                                    if !line.is_empty() {
                                        log::debug!("[wf-recorder/{out_name_wf}] {line}");
                                    }
                                }
                            }
                            // If wf-recorder exits (e.g. compositor restarted/crashed), kill the
                            // paired ffmpeg muxer immediately so it does not keep streaming
                            // audio-only at 1fps forever.
                            let mut map = running_wf.lock().await;
                            if let Some(handle) = map.get_mut(&out_id_wf) {
                                log::warn!(
                                    "[streamer] wf-recorder for '{out_name_wf}' exited; terminating paired ffmpeg muxer"
                                );
                                let _ = handle.child.start_kill();
                            }
                        }));
                    }
                    wf_recorder_child = Some(wf_child);
                    video_fifo_path = Some(vfifo.clone());
                }
                Err(err) => {
                    let _ = std::fs::remove_file(&vfifo);
                    if let Some(AttachedSource::Wayland { variant, .. }) = attached_source.take() {
                        self.detach_shared_source(&variant, &req.id).await;
                    }
                    if let Some(t) = audio_task.take() {
                        t.abort();
                    }
                    if let Some(f) = audio_fifo_path.take() {
                        let _ = std::fs::remove_file(f);
                    }
                    return Err(err);
                }
            }

            // Lightweight FFmpeg muxer: copies the already-encoded VA-API H.264 FLV stream verbatim
            // (`-c:v copy`) while muxing our continuous PCM audio mixer FIFO to RTMP.
            // Avoid `-flush_packets 1` and `-fflags +genpts` on RTMPS so GnuTLS can coalesce writes
            // and wf-recorder's monotonic 33ms FLV timestamps are preserved untouched.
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
            ]);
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
            args.extend([
                "-map".into(),
                "0:v:0".into(),
                "-map".into(),
                "1:a:0".into(),
                "-c:v".into(),
                "copy".into(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "160k".into(),
                "-ar".into(),
                "48000".into(),
                "-flush_packets".into(),
                "1".into(),
            ]);
        } else {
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

        match req.kind.as_str() {
            "fake" => args.extend(["-f".into(), "null".into(), "-".into()]),
            "file" => args.extend([
                "-movflags".into(),
                "+frag_keyframe+empty_moov".into(),
                final_target.clone(),
            ]),
            _ => args.extend([
                "-flvflags".into(),
                "no_duration_filesize".into(),
                "-f".into(),
                "flv".into(),
                final_target.clone(),
            ]),
        }

        let redacted_cmd = format!(
            "{wf_cmd_prefix}ffmpeg {}",
            redact_secret(&args.join(" "), req.stream_key.as_deref())
        );

        let mut cmd = Command::new("ffmpeg");
        cmd.args(&args)
            .stdin(if use_cdp && !is_wayland_dmabuf {
                std::process::Stdio::piped()
            } else {
                std::process::Stdio::null()
            })
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                if let Some(t) = wf_stderr_task.take() {
                    t.abort();
                }
                if let Some(mut wf) = wf_recorder_child.take() {
                    let _ = wf.kill().await;
                    let _ = wf.wait().await;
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
        };
        self.outputs.write().insert(req.id.clone(), status);

        let mut pacer_stop = None;
        let mut pacer_task = None;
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
                wf_recorder: wf_recorder_child,
                wf_stderr_task,
                video_fifo_path,
                pacer_stop,
                pacer_task,
                shared_variant,
                audio_task,
                audio_fifo_path,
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
fn spawn_continuous_audio_hub(coord_fifo: PathBuf) -> broadcast::Sender<Arc<Vec<u8>>> {
    let (tx, _rx) = broadcast::channel::<Arc<Vec<u8>>>(128);
    let tx_hub = tx.clone();
    // 48000 Hz * 2 channels * 2 bytes * 0.02s = 3840 bytes per 20ms frame
    const FRAME_BYTES: usize = 3840;
    const MAX_RING_BYTES: usize = FRAME_BYTES * 10; // 200ms ring buffer
    let ring: Arc<parking_lot::Mutex<VecDeque<u8>>> = Arc::new(parking_lot::Mutex::new(
        VecDeque::with_capacity(MAX_RING_BYTES),
    ));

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
            if now > next_deadline + std::time::Duration::from_millis(100) {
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
            let _ = tx_hub.send(frame);
        }
    });

    tx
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

/// Expands a Linux named FIFO's kernel pipe buffer (default 64 KB) via `F_SETPIPE_SZ` and keeps
/// a descriptor open briefly so `wf-recorder` and `ffmpeg` inherit the larger pipe capacity.
fn expand_fifo_buffer(path: &Path, size_bytes: i32) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        use std::os::unix::io::AsRawFd;

        const O_NONBLOCK: i32 = 0o4000;
        const F_SETPIPE_SZ: i32 = 1031;
        unsafe extern "C" {
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        }

        if let Ok(file) = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(O_NONBLOCK)
            .open(path)
        {
            let res = unsafe { fcntl(file.as_raw_fd(), F_SETPIPE_SZ, size_bytes) };
            if res > 0 {
                log::info!(
                    "[streamer] Expanded video FIFO {} buffer to {} KB",
                    path.display(),
                    res / 1024
                );
            }
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                drop(file);
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (path, size_bytes);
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
    Json(st.outputs.read().values().cloned().collect())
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

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();
    let cli = Cli::parse();
    let audio = Arc::new(audio::AudioEngine::new(
        &cli.music_dir,
        &cli.csd_dir,
        cli.coordinator_audio_fifo.clone(),
    ));
    let audio_tx = spawn_continuous_audio_hub(cli.coordinator_audio_fifo.clone());
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let state = StreamerState::new(audio_tx, audio, shutdown_tx);

    let app = axum::Router::new()
        .route("/health", get(api_health))
        .route("/shutdown", post(api_shutdown))
        .route("/outputs", get(api_list_outputs))
        .route("/outputs/{id}/start", post(api_start_output))
        .route("/outputs/{id}/stop", post(api_stop_output))
        .route("/audio", get(api_get_audio))
        .route("/audio/control", post(api_control_audio))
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
