use crate::coordinator::cdp_capture::{self, CdpSessionHandle};
use crate::coordinator::db::CoordinatorDb;
use chrono::Utc;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tokio::process::{Child, Command};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputKind {
    Youtube,
    Twitch,
    File,
    Fake,
}

impl OutputKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Youtube => "youtube",
            Self::Twitch => "twitch",
            Self::File => "file",
            Self::Fake => "fake",
        }
    }

    pub fn default_rtmp_base(&self) -> &'static str {
        match self {
            Self::Youtube => "rtmps://a.rtmps.youtube.com/live2",
            Self::Twitch => "rtmp://live.twitch.tv/app",
            Self::File => "/tmp/livemap_capture.mp4",
            Self::Fake => "null",
        }
    }
}

pub fn normalize_target_url(kind: OutputKind, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return kind.default_rtmp_base().to_string();
    }
    if kind == OutputKind::Youtube {
        // YouTube's TLS ingest endpoint uses `rtmps.youtube.com` (not `rtmp.youtube.com`).
        if let Some(rest) = trimmed.strip_prefix("rtmps://a.rtmp.youtube.com") {
            return format!("rtmps://a.rtmps.youtube.com{rest}");
        }
        if let Some(rest) = trimmed.strip_prefix("rtmps://b.rtmp.youtube.com") {
            return format!("rtmps://b.rtmps.youtube.com{rest}");
        }
    }
    trimmed.to_string()
}

fn redact_secret(text: &str, secret: Option<&str>) -> String {
    match secret {
        Some(s) if !s.is_empty() => text.replace(s, "[REDACTED]"),
        _ => text.to_string(),
    }
}

fn default_visibility() -> String {
    "public".to_string()
}

pub fn normalize_visibility(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "unlisted" => "unlisted".to_string(),
        "private" => "private".to_string(),
        _ => "public".to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfiguredOutput {
    pub id: String,
    pub name: String,
    pub kind: OutputKind,
    pub resolution: String, // "3840x2160" | "1920x1080" | "1080x1920"
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub variant: String, // "standard" | "clean" | "vertical"
    pub target_url: String,
    #[serde(default = "default_visibility")]
    pub visibility: String, // "public" | "unlisted" | "private"
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RunState {
    Stopped,
    Starting,
    Running,
    Reconnecting,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CaptureEngineKind {
    GstreamerWpe,
    CageChromium,
    MacosSckVt,
    ChromeFfmpeg,
    WaylandDmabuf,
    Fake,
}

impl CaptureEngineKind {
    pub fn default_for_os() -> Self {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            Self::ChromeFfmpeg
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            Self::Fake
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CaptureModeKind {
    Browser,
    Fake,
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
pub struct OutputRuntimeStatus {
    pub id: String,
    pub kind: OutputKind,
    pub name: String,
    pub variant: String,
    #[serde(default = "default_visibility")]
    pub visibility: String,
    pub state: RunState,
    pub resolution: String,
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
    pub key_configured: bool,
    pub target_summary: String,
    #[serde(default)]
    pub last_command: String,
    #[serde(default)]
    pub last_exit_code: Option<i32>,
    #[serde(default)]
    pub recent_logs: Vec<String>,
    #[serde(default)]
    pub in_standby_slate: bool,
    #[serde(default)]
    pub lagging: bool,
    #[serde(default)]
    pub lag_reason: String,
    #[serde(default)]
    pub live_url: String,
    #[serde(default)]
    pub viewer_count: u32,
    #[serde(default)]
    pub platform_status: String,
    #[serde(default)]
    pub platform_health: String,
    #[serde(default)]
    pub queues: Vec<QueueMetric>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipSettings {
    pub enabled: bool,
    pub url: String,
    pub position: String,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub opacity: f32,
}

impl Default for PipSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            position: "top_right".to_string(),
            x: 2760,
            y: 120,
            width: 960,
            height: 540,
            opacity: 1.0,
        }
    }
}

impl PipSettings {
    pub fn resolved_xy(&self, canvas_w: u32, canvas_h: u32) -> (u32, u32) {
        let margin = 96u32;
        match self.position.as_str() {
            "top_left" => (margin, margin),
            "bottom_left" => (margin, canvas_h.saturating_sub(self.height + 360)),
            "bottom_right" => (
                canvas_w.saturating_sub(self.width + margin),
                canvas_h.saturating_sub(self.height + 360),
            ),
            "custom" => (self.x, self.y),
            _ => (canvas_w.saturating_sub(self.width + margin), margin),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViewerSessionInfo {
    pub session_id: String,
    pub mode: String,
    #[serde(default)]
    pub is_stream: bool,
    #[serde(default)]
    pub variant: String,
    #[serde(default)]
    pub label: String,
    pub fps: f32,
    pub heap_bytes: u64,
    pub last_heartbeat_at: i64,
    pub last_error: String,
    pub ready: bool,
    #[serde(default)]
    pub lagging: bool,
    #[serde(default)]
    pub lag_reason: String,
    #[serde(default)]
    pub build_id: String,
}

pub fn is_preview_session(session_id: &str, mode: &str) -> bool {
    mode.trim().eq_ignore_ascii_case("preview") || session_id.trim().starts_with("preview-")
}

fn classify_viewer_mode(mode: &str) -> (bool, String, String) {
    let trimmed = mode.trim();
    if let Some(rest) = trimmed.strip_prefix("output:") {
        if let Some((var_raw, name_raw)) = rest.split_once(':')
            && matches!(var_raw.trim(), "standard" | "vertical" | "clean")
        {
            let variant = var_raw.trim().to_string();
            let clean = name_raw.trim();
            return (
                true,
                variant,
                if clean.is_empty() {
                    "Stream Output".to_string()
                } else {
                    clean.to_string()
                },
            );
        }
        let clean = rest.trim();
        let low = clean.to_ascii_lowercase();
        let variant = if low.contains("vertical") {
            "vertical"
        } else if low.contains("clean") {
            "clean"
        } else {
            "standard"
        };
        return (
            true,
            variant.to_string(),
            if clean.is_empty() {
                "Stream Output".to_string()
            } else {
                clean.to_string()
            },
        );
    }
    let (variant, label) = match trimmed {
        "browser:live" => ("standard", "Live 16:9"),
        "browser:vertical" => ("vertical", "Live 9:16"),
        "browser:clean" => ("clean", "Clean (No HUD)"),
        "browser:demo" => ("standard", "Demo 16:9"),
        "browser:demo-vertical" => ("vertical", "Demo 9:16"),
        "" | "primary" | "browser" => ("standard", "Browser Tab"),
        other => ("standard", other),
    };
    (false, variant.to_string(), label.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserSessionState {
    pub active_session_id: String,
    pub standby_session_id: String,
    pub active_started_at: i64,
    pub switchover_interval_minutes: u32,
    pub switchover_in_progress: bool,
    pub viewer_fps: f32,
    pub viewer_heap_bytes: u64,
    pub last_viewer_error: String,
    pub last_heartbeat_at: i64,
    pub capture_engine: CaptureEngineKind,
    pub capture_mode: CaptureModeKind,
    #[serde(default)]
    pub viewer_url: String,
    #[serde(default)]
    pub effective_viewer_url: String,
    #[serde(default)]
    pub hosted_viewer_ready: bool,
    #[serde(default)]
    pub viewer_connected: bool,
    #[serde(default)]
    pub viewer_count: usize,
    #[serde(default)]
    pub stream_viewer_count: usize,
    #[serde(default)]
    pub browser_viewer_count: usize,
    #[serde(default)]
    pub sessions: Vec<ViewerSessionInfo>,
    #[serde(default)]
    pub streamer_connected: bool,
    #[serde(default)]
    pub streamer_pid: Option<u32>,
    #[serde(default)]
    pub streamer_outdated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureConfig {
    pub capture_mode: CaptureModeKind,
    pub capture_engine: CaptureEngineKind,
    pub viewer_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PreviewMeta {
    pub available: bool,
    pub captured_at: i64,
    pub source: String,
    pub interval_sec: u32,
    pub last_error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DualPreviewMeta {
    pub horizontal: PreviewMeta,
    pub vertical: PreviewMeta,
}

type DropWindow = VecDeque<(i64, u64)>;

#[derive(Debug, Clone, Default)]
struct StreamerHealthSnapshot {
    connected: bool,
    pid: Option<u32>,
    active_outputs: usize,
    outdated: bool,
}

fn sibling_streamer_binary() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("livemap-streamer")))
        .filter(|p| p.exists())
}

#[cfg(target_os = "linux")]
async fn systemd_user_streamer_managed() -> bool {
    let active = Command::new("systemctl")
        .args(["--user", "is-active", "--quiet", "livemap-streamer.service"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map(|s| s.success())
        .unwrap_or(false);
    if active {
        return true;
    }
    Command::new("systemctl")
        .args([
            "--user",
            "is-enabled",
            "--quiet",
            "livemap-streamer.service",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map(|s| s.success())
        .unwrap_or(false)
}

fn binary_fingerprint_for(path: &std::path::Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(format!("{mtime}:{}", meta.len()))
}

/// Minimum pause before reconnecting a YouTube RTMP output to the same stream key.
/// Reconnecting within a few seconds of an unexpected TLS drop or manual stop can wedge
/// YouTube's ingest edge on "Preparing Stream" while it silently eats incoming packets.
const YOUTUBE_RECONNECT_COOLDOWN: std::time::Duration = std::time::Duration::from_secs(15);

pub struct StreamManager {
    viewer_url: Arc<RwLock<String>>,
    collector_url: String,
    coordinator_public_url: String,
    hosted_viewer_ready: bool,
    audio_fifo: PathBuf,
    mediamtx_rtmp_base: String,
    db: CoordinatorDb,
    configs: Arc<RwLock<Vec<ConfiguredOutput>>>,
    runtime: Arc<RwLock<HashMap<String, OutputRuntimeStatus>>>,
    children: Arc<tokio::sync::Mutex<HashMap<String, Child>>>,
    cdp_sessions: Arc<tokio::sync::Mutex<HashMap<String, CdpSessionHandle>>>,
    browser: Arc<RwLock<BrowserSessionState>>,
    viewer_sessions: Arc<RwLock<HashMap<String, ViewerSessionInfo>>>,
    standby_ready: Arc<RwLock<HashMap<String, bool>>>,
    pip: Arc<RwLock<PipSettings>>,
    preview_bytes: Arc<RwLock<Option<Vec<u8>>>>,
    preview_meta: Arc<RwLock<PreviewMeta>>,
    preview_vertical_bytes: Arc<RwLock<Option<Vec<u8>>>>,
    preview_vertical_meta: Arc<RwLock<PreviewMeta>>,
    streamer_url: Option<String>,
    streamer_http: reqwest::Client,
    streamer_health: Arc<RwLock<StreamerHealthSnapshot>>,
    streamer_queues: Arc<RwLock<Vec<QueueMetric>>>,
    drop_windows: Arc<RwLock<HashMap<String, DropWindow>>>,
    last_stopped_at: Arc<RwLock<HashMap<String, std::time::Instant>>>,
}

impl StreamManager {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        viewer_url: Option<String>,
        collector_url: String,
        coordinator_public_url: String,
        hosted_viewer_ready: bool,
        audio_fifo: PathBuf,
        mediamtx_rtmp_base: String,
        capture_engine: CaptureEngineKind,
        capture_mode: CaptureModeKind,
        db: CoordinatorDb,
    ) -> Self {
        let mut configs: Vec<ConfiguredOutput> = db
            .get_setting_json::<Vec<ConfiguredOutput>>("configured_outputs")
            .unwrap_or_default();
        let mut migrated = false;
        for cfg in &mut configs {
            let normalized = normalize_target_url(cfg.kind, &cfg.target_url);
            if normalized != cfg.target_url {
                cfg.target_url = normalized;
                migrated = true;
            }
        }
        if migrated {
            let _ = db.set_setting_json("configured_outputs", &configs);
        }
        let mut runtime = HashMap::new();
        for cfg in &configs {
            runtime.insert(cfg.id.clone(), Self::initial_runtime(&db, cfg));
        }

        let pip = db
            .get_setting_json::<PipSettings>("pip_config")
            .unwrap_or_default();

        let default_hosted = format!("{}/viewer/", coordinator_public_url.trim_end_matches('/'));
        let cli_viewer = viewer_url
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| default_hosted.clone());

        let saved_cap = db.get_setting_json::<CaptureConfig>("capture_config");
        let (eff_mode, eff_engine, eff_viewer) = match saved_cap {
            Some(c) => {
                let url = if c.viewer_url.trim().is_empty() {
                    cli_viewer
                } else {
                    c.viewer_url
                };
                (c.capture_mode, c.capture_engine, url)
            }
            None => (capture_mode, capture_engine, cli_viewer),
        };

        let active_session_id = Uuid::new_v4().to_string();
        let effective_url = build_wired_viewer_url(
            &eff_viewer,
            &collector_url,
            &coordinator_public_url,
            Some(&active_session_id),
            "standard",
        );

        let browser = BrowserSessionState {
            active_session_id,
            standby_session_id: String::new(),
            active_started_at: Utc::now().timestamp(),
            switchover_interval_minutes: 240,
            switchover_in_progress: false,
            viewer_fps: 0.0,
            viewer_heap_bytes: 0,
            last_viewer_error: String::new(),
            last_heartbeat_at: 0,
            capture_engine: eff_engine,
            capture_mode: eff_mode,
            viewer_url: eff_viewer.clone(),
            effective_viewer_url: effective_url,
            hosted_viewer_ready,
            viewer_connected: false,
            viewer_count: 0,
            stream_viewer_count: 0,
            browser_viewer_count: 0,
            sessions: Vec::new(),
            streamer_connected: false,
            streamer_pid: None,
            streamer_outdated: false,
        };

        Self {
            viewer_url: Arc::new(RwLock::new(eff_viewer)),
            collector_url,
            coordinator_public_url,
            hosted_viewer_ready,
            audio_fifo,
            mediamtx_rtmp_base,
            db,
            configs: Arc::new(RwLock::new(configs)),
            runtime: Arc::new(RwLock::new(runtime)),
            children: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            cdp_sessions: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            browser: Arc::new(RwLock::new(browser)),
            viewer_sessions: Arc::new(RwLock::new(HashMap::new())),
            standby_ready: Arc::new(RwLock::new(HashMap::new())),
            pip: Arc::new(RwLock::new(pip)),
            preview_bytes: Arc::new(RwLock::new(None)),
            preview_meta: Arc::new(RwLock::new(PreviewMeta {
                available: false,
                captured_at: 0,
                source: String::new(),
                interval_sec: 1,
                last_error: String::new(),
            })),
            preview_vertical_bytes: Arc::new(RwLock::new(None)),
            preview_vertical_meta: Arc::new(RwLock::new(PreviewMeta {
                available: false,
                captured_at: 0,
                source: String::new(),
                interval_sec: 1,
                last_error: String::new(),
            })),
            streamer_url: None,
            streamer_http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(4))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            streamer_health: Arc::new(RwLock::new(StreamerHealthSnapshot::default())),
            streamer_queues: Arc::new(RwLock::new(Vec::new())),
            drop_windows: Arc::new(RwLock::new(HashMap::new())),
            last_stopped_at: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn with_streamer_url(mut self, url: Option<String>) -> Self {
        self.streamer_url = url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty() && !u.eq_ignore_ascii_case("in-process"));
        self
    }

    pub async fn ensure_streamer_connected(&self) -> bool {
        let Some(base) = self.streamer_url.as_deref() else {
            return false;
        };
        if self.probe_streamer_health(base).await {
            return true;
        }
        if !base.contains("127.0.0.1") && !base.contains("localhost") {
            return false;
        }

        // On Linux hosts where systemd manages livemap-streamer.service, start it via systemd
        // rather than spawning an unmanaged sibling process that collides on :50053.
        #[cfg(target_os = "linux")]
        if systemd_user_streamer_managed().await {
            let started = Command::new("systemctl")
                .args(["--user", "start", "livemap-streamer.service"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            if started {
                log::info!("[Streamer] Requested systemd start for livemap-streamer.service");
                for _ in 0..25 {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    if self.probe_streamer_health(base).await {
                        return true;
                    }
                }
            }
            return false;
        }

        let listen_addr = base
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .split('/')
            .next()
            .unwrap_or("127.0.0.1:50053");

        let Some(bin_path) = sibling_streamer_binary() else {
            return false;
        };

        let mut cmd = std::process::Command::new(&bin_path);
        cmd.args([
            "--listen",
            listen_addr,
            "--coordinator-audio-fifo",
            &self.audio_fifo.to_string_lossy(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        match cmd.spawn() {
            Ok(child) => {
                log::info!(
                    "[Streamer] Auto-spawned detached livemap-streamer (pid={}) on http://{listen_addr}",
                    child.id()
                );
                drop(child);
                for _ in 0..20 {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    if self.probe_streamer_health(base).await {
                        return true;
                    }
                }
            }
            Err(err) => {
                log::warn!("[Streamer] Failed auto-spawning livemap-streamer: {err}");
            }
        }
        false
    }

    async fn probe_streamer_health(&self, base: &str) -> bool {
        let url = format!("{base}/health");
        match self.streamer_http.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let json = resp
                    .json::<serde_json::Value>()
                    .await
                    .unwrap_or(serde_json::Value::Null);
                let pid = json.get("pid").and_then(|p| p.as_u64()).map(|p| p as u32);
                let active_outputs = json
                    .get("active_outputs")
                    .and_then(|n| n.as_u64())
                    .unwrap_or(0) as usize;
                let remote_fp = json
                    .get("binary_fingerprint")
                    .and_then(|s| s.as_str())
                    .unwrap_or_default();
                let is_local = base.contains("127.0.0.1") || base.contains("localhost");
                let outdated = if is_local
                    && let Some(bin) = sibling_streamer_binary()
                    && let Some(disk_fp) = binary_fingerprint_for(&bin)
                {
                    remote_fp.is_empty() || remote_fp != disk_fp
                } else {
                    false
                };
                *self.streamer_health.write() = StreamerHealthSnapshot {
                    connected: true,
                    pid,
                    active_outputs,
                    outdated,
                };
                true
            }
            _ => {
                *self.streamer_health.write() = StreamerHealthSnapshot::default();
                false
            }
        }
    }

    /// Gracefully restarts the local detached `livemap-streamer` so a newly built binary takes
    /// effect, then auto-resumes any desired running outputs.
    pub async fn restart_streamer(&self, actor: &str) -> Result<String, String> {
        let Some(base) = self.streamer_url.clone() else {
            return Err("Coordinator is running in in-process mode (no detached streamer)".into());
        };
        if !base.contains("127.0.0.1") && !base.contains("localhost") {
            return Err("Cannot restart a remote livemap-streamer automatically".into());
        }

        let old_pid = self.streamer_health.read().pid;

        // On Linux hosts managed by systemd --user, let systemd execute the restart so its
        // Restart=always supervisor does not race an unmanaged sibling process for :50053.
        #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
        let mut restarted_via_systemd = false;
        #[cfg(target_os = "linux")]
        if systemd_user_streamer_managed().await {
            let status = Command::new("systemctl")
                .args(["--user", "restart", "livemap-streamer.service"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await;
            if status.map(|s| s.success()).unwrap_or(false) {
                restarted_via_systemd = true;
                for _ in 0..40 {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    if self.probe_streamer_health(&base).await {
                        let cur_pid = self.streamer_health.read().pid;
                        if cur_pid.is_some() && cur_pid != old_pid {
                            break;
                        }
                    }
                }
            } else {
                return Err("systemctl --user restart livemap-streamer.service failed".into());
            }
        }

        if !restarted_via_systemd {
            // Try clean HTTP shutdown first (newer streamer), then SIGTERM fallback for older binaries
            let _ = self
                .streamer_http
                .post(format!("{base}/shutdown"))
                .send()
                .await;
            if let Some(pid) = old_pid {
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .await;
            }

            // Wait up to 3s for old streamer to release port
            for _ in 0..20 {
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                if !self.probe_streamer_health(&base).await {
                    break;
                }
            }
            if self.probe_streamer_health(&base).await
                && let Some(pid) = old_pid
            {
                let _ = Command::new("kill")
                    .args(["-KILL", &pid.to_string()])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .await;
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }

            if !self.ensure_streamer_connected().await {
                return Err("Failed to respawn livemap-streamer after shutdown".into());
            }
        } else if !self.probe_streamer_health(&base).await {
            return Err("livemap-streamer.service did not report healthy after restart".into());
        }
        let new_pid = self.streamer_health.read().pid;
        self.db.log_event(
            "stream",
            "info",
            actor,
            &format!(
                "Restarted livemap-streamer with updated binary (old PID {:?} -> new PID {:?})",
                old_pid, new_pid
            ),
            &serde_json::json!({ "old_pid": old_pid, "new_pid": new_pid }),
        );

        // Resume any desired outputs on the fresh streamer, largest resolution first so the
        // shared Wayland compositor starts at 4K immediately instead of tearing down a 1080p
        // compositor and killing already-attached wf-recorder processes.
        let mut desired: Vec<String> = self
            .db
            .get_setting_json::<Vec<String>>("desired_running_outputs")
            .unwrap_or_default();
        self.sort_output_ids_by_resolution_desc(&mut desired);
        for id in desired {
            let _ = self.start_output(&id, "streamer-restart").await;
        }
        self.sync_from_streamer().await;
        Ok(format!(
            "Restarted livemap-streamer (PID {})",
            new_pid.map(|p| p.to_string()).unwrap_or_else(|| "?".into())
        ))
    }

    fn sort_output_ids_by_resolution_desc(&self, ids: &mut [String]) {
        let cfgs = self.configs.read();
        ids.sort_by(|a, b| {
            let area = |id: &str| -> u64 {
                cfgs.iter()
                    .find(|c| c.id == id)
                    .map(|c| {
                        let (w, h) = parse_resolution(&c.resolution);
                        (w as u64) * (h as u64)
                    })
                    .unwrap_or(0)
            };
            area(b).cmp(&area(a))
        });
    }

    pub async fn sync_from_streamer(&self) {
        let Some(base) = self.streamer_url.as_deref() else {
            return;
        };
        if !self.probe_streamer_health(base).await {
            return;
        }
        if let Ok(resp) = self
            .streamer_http
            .get(format!("{base}/outputs"))
            .send()
            .await
            && resp.status().is_success()
            && let Ok(remote_list) = resp.json::<Vec<serde_json::Value>>().await
        {
            let mut rt_map = self.runtime.write();
            for item in remote_list {
                let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                if let Some(st) = rt_map.get_mut(id) {
                    let prev_active = matches!(st.state, RunState::Running | RunState::Starting);
                    let state_str = item
                        .get("state")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Stopped");
                    st.state = match state_str {
                        "Running" => RunState::Running,
                        "Starting" => RunState::Starting,
                        "Reconnecting" => RunState::Reconnecting,
                        "Error" => RunState::Error,
                        _ => RunState::Stopped,
                    };
                    if prev_active && !matches!(st.state, RunState::Running | RunState::Starting) {
                        self.last_stopped_at
                            .write()
                            .insert(id.to_string(), std::time::Instant::now());
                    }
                    st.fps = item.get("fps").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    if let Some(tf) = item.get("target_fps").and_then(|v| v.as_u64())
                        && tf > 0
                    {
                        st.target_fps = tf as u32;
                    }
                    st.bitrate_kbps = item
                        .get("bitrate_kbps")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as u32;
                    st.speed = item.get("speed").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    st.dropped_frames = item
                        .get("dropped_frames")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let now = Utc::now().timestamp();
                    if let Some(recent) = item.get("recent_dropped_frames").and_then(|v| v.as_u64())
                    {
                        st.recent_dropped_frames = recent;
                    } else if st.state == RunState::Running {
                        let mut wins = self.drop_windows.write();
                        let win = wins.entry(id.to_string()).or_default();
                        st.recent_dropped_frames =
                            record_rolling_drops(win, now, st.dropped_frames, 60);
                    } else {
                        self.drop_windows.write().remove(id);
                        st.recent_dropped_frames = 0;
                    }
                    st.started_at = item
                        .get("started_at")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(st.started_at);
                    st.last_error = item
                        .get("last_error")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string();
                    st.last_command = item
                        .get("last_command")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string();
                    st.last_exit_code = item
                        .get("last_exit_code")
                        .and_then(|v| v.as_i64())
                        .map(|c| c as i32);
                    if let Some(logs) = item.get("recent_logs").and_then(|v| v.as_array()) {
                        st.recent_logs = logs
                            .iter()
                            .filter_map(|l| l.as_str().map(String::from))
                            .collect();
                    }
                    st.in_standby_slate = item
                        .get("in_standby_slate")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    st.queues = item
                        .get("queues")
                        .and_then(|v| serde_json::from_value::<Vec<QueueMetric>>(v.clone()).ok())
                        .unwrap_or_default();
                }
            }
        }

        if let Ok(resp) = self
            .streamer_http
            .get(format!("{base}/queues"))
            .send()
            .await
            && resp.status().is_success()
            && let Ok(qs) = resp.json::<Vec<QueueMetric>>().await
        {
            *self.streamer_queues.write() = qs;
        }

        if let Ok(resp) = self
            .streamer_http
            .get(format!("{base}/preview/meta"))
            .send()
            .await
            && resp.status().is_success()
            && let Ok(meta) = resp.json::<serde_json::Value>().await
        {
            for (vertical, key, orient) in [
                (false, "horizontal", "horizontal"),
                (true, "vertical", "vertical"),
            ] {
                let avail = meta
                    .pointer(&format!("/{key}/available"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let cap_at = meta
                    .pointer(&format!("/{key}/captured_at"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let local_cap = if vertical {
                    self.preview_vertical_meta.read().captured_at
                } else {
                    self.preview_meta.read().captured_at
                };
                if avail
                    && cap_at > local_cap
                    && let Ok(img_resp) = self
                        .streamer_http
                        .get(format!("{base}/preview.jpg?orientation={orient}"))
                        .send()
                        .await
                    && img_resp.status().is_success()
                    && let Ok(bytes) = img_resp.bytes().await
                {
                    let src = meta
                        .pointer(&format!("/{key}/source"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("chrome-cdp");
                    self.store_preview(vertical, bytes.to_vec(), src);
                }
            }
        }
    }

    fn set_desired_running(&self, id: &str, running: bool) {
        let mut set: Vec<String> = self
            .db
            .get_setting_json::<Vec<String>>("desired_running_outputs")
            .unwrap_or_default();
        set.retain(|x| x != id);
        if running {
            set.push(id.to_string());
        }
        let _ = self.db.set_setting_json("desired_running_outputs", &set);
    }

    pub fn has_unstarted_desired_outputs(&self) -> bool {
        let desired: Vec<String> = self
            .db
            .get_setting_json::<Vec<String>>("desired_running_outputs")
            .unwrap_or_default();
        if desired.is_empty() {
            return false;
        }
        let known = self.configs.read();
        let rt = self.runtime.read();
        desired.iter().any(|id| {
            known.iter().any(|c| c.id == *id)
                && !rt
                    .get(id)
                    .map(|s| matches!(s.state, RunState::Running | RunState::Starting))
                    .unwrap_or(false)
        })
    }

    pub async fn reconcile_desired_outputs(&self) {
        let mut connected = self.ensure_streamer_connected().await;
        if connected {
            let snap = self.streamer_health.read().clone();
            if snap.outdated && snap.active_outputs == 0 {
                log::info!(
                    "[Streamer] Running livemap-streamer (PID {:?}) is outdated with 0 active streams; auto-restarting",
                    snap.pid
                );
                let _ = self.restart_streamer("auto-upgrade").await;
                connected = self.streamer_health.read().connected;
            } else if snap.outdated {
                log::warn!(
                    "[Streamer] Running livemap-streamer (PID {:?}) is outdated, keeping alive because {} stream(s) are active",
                    snap.pid,
                    snap.active_outputs
                );
            }
        }
        let active_pid = if connected {
            self.streamer_health.read().pid
        } else {
            None
        };

        // 1. Stop any rogue/duplicate `livemap-streamer` OS processes this coordinator does not own.
        self.cleanup_rogue_streamers(active_pid).await;

        // 2. Stop any unknown or unwanted outputs still running inside the connected streamer.
        if connected {
            self.stop_unknown_streamer_outputs().await;
        }

        self.sync_from_streamer().await;

        // 3. Auto-resume desired outputs that exist in config and are not already running.
        let known_ids: std::collections::HashSet<String> =
            self.configs.read().iter().map(|c| c.id.clone()).collect();
        let mut desired: Vec<String> = self
            .db
            .get_setting_json::<Vec<String>>("desired_running_outputs")
            .unwrap_or_default();
        let orig_len = desired.len();
        desired.retain(|id| known_ids.contains(id));
        if desired.len() != orig_len {
            let _ = self
                .db
                .set_setting_json("desired_running_outputs", &desired);
        }
        self.sort_output_ids_by_resolution_desc(&mut desired);

        for id in desired {
            let already_running = self
                .runtime
                .read()
                .get(&id)
                .map(|s| matches!(s.state, RunState::Running | RunState::Starting))
                .unwrap_or(false);
            if !already_running {
                let is_youtube = self
                    .configs
                    .read()
                    .iter()
                    .find(|c| c.id == id)
                    .map(|c| c.kind == OutputKind::Youtube)
                    .unwrap_or(false);
                if is_youtube {
                    let remaining = self
                        .last_stopped_at
                        .read()
                        .get(&id)
                        .and_then(|t| YOUTUBE_RECONNECT_COOLDOWN.checked_sub(t.elapsed()));
                    if let Some(rem) = remaining {
                        log::info!(
                            "[Streamer] Delaying auto-resume for YouTube output {id} ({:.0}s cooldown remaining for ingest reset)",
                            rem.as_secs_f32()
                        );
                        continue;
                    }
                }
                log::info!("[Streamer] Auto-resuming desired output {id}");
                let _ = self.start_output(&id, "auto-resume").await;
            }
        }
    }

    async fn cleanup_rogue_streamers(&self, keep_pid: Option<u32>) {
        let out = match Command::new("ps")
            .args(["-eo", "pid=,args="])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .await
        {
            Ok(o) if o.status.success() => o,
            _ => return,
        };
        let stdout = String::from_utf8_lossy(&out.stdout);
        let rogues = parse_rogue_streamer_pids(&stdout, keep_pid, std::process::id());
        if rogues.is_empty() {
            return;
        }

        log::warn!(
            "[Streamer] Stopping {} rogue livemap-streamer process(es): {:?} (keeping {:?})",
            rogues.len(),
            rogues,
            keep_pid
        );
        for &pid in &rogues {
            let _ = Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        for &pid in &rogues {
            let alive = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            if alive {
                let _ = Command::new("kill")
                    .args(["-KILL", &pid.to_string()])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .await;
            }
        }
        self.db.log_event(
            "stream",
            "warn",
            "startup",
            &format!("Stopped rogue livemap-streamer process(es): {rogues:?}"),
            &serde_json::json!({ "stopped_pids": rogues, "kept_pid": keep_pid }),
        );
    }

    async fn stop_unknown_streamer_outputs(&self) {
        let Some(base) = self.streamer_url.as_deref() else {
            return;
        };
        let Ok(resp) = self
            .streamer_http
            .get(format!("{base}/outputs"))
            .send()
            .await
        else {
            return;
        };
        if !resp.status().is_success() {
            return;
        }
        let Ok(remote_list) = resp.json::<Vec<serde_json::Value>>().await else {
            return;
        };

        let known_ids: std::collections::HashSet<String> =
            self.configs.read().iter().map(|c| c.id.clone()).collect();
        let desired_ids: std::collections::HashSet<String> = self
            .db
            .get_setting_json::<Vec<String>>("desired_running_outputs")
            .unwrap_or_default()
            .into_iter()
            .collect();

        for item in remote_list {
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let state = item
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("Stopped");
            if !matches!(state, "Running" | "Starting" | "Reconnecting") {
                continue;
            }
            if !known_ids.contains(id) || !desired_ids.contains(id) {
                log::warn!(
                    "[Streamer] Stopping rogue/untracked output '{id}' on livemap-streamer (known={}, desired={})",
                    known_ids.contains(id),
                    desired_ids.contains(id)
                );
                let _ = self
                    .streamer_http
                    .post(format!("{base}/outputs/{id}/stop"))
                    .send()
                    .await;
                self.db.log_event(
                    "stream",
                    "warn",
                    "startup",
                    &format!("Stopped untracked stream output '{id}' on livemap-streamer"),
                    &serde_json::json!({ "id": id }),
                );
            }
        }
    }

    pub fn hosted_viewer_default_url(&self) -> String {
        format!(
            "{}/viewer/",
            self.coordinator_public_url.trim_end_matches('/')
        )
    }

    pub fn update_capture_config(
        &self,
        mode: CaptureModeKind,
        engine: CaptureEngineKind,
        viewer_url: Option<String>,
        actor: &str,
    ) -> BrowserSessionState {
        let resolved_url = match viewer_url {
            Some(u) if u.trim().is_empty() => self.hosted_viewer_default_url(),
            Some(u) => u.trim().to_string(),
            None => self.viewer_url.read().clone(),
        };
        *self.viewer_url.write() = resolved_url.clone();
        let next = {
            let mut b = self.browser.write();
            b.capture_mode = mode;
            b.capture_engine = engine;
            b.viewer_url = resolved_url.clone();
            b.effective_viewer_url = build_wired_viewer_url(
                &resolved_url,
                &self.collector_url,
                &self.coordinator_public_url,
                Some(&b.active_session_id),
                "standard",
            );
            b.hosted_viewer_ready = self.hosted_viewer_ready;
            b.clone()
        };
        let _ = self.db.set_setting_json(
            "capture_config",
            &CaptureConfig {
                capture_mode: mode,
                capture_engine: engine,
                viewer_url: resolved_url.clone(),
            },
        );
        self.db.log_event(
            "stream",
            "info",
            actor,
            &format!(
                "Updated capture source: mode={mode:?}, engine={engine:?}, viewer={resolved_url}"
            ),
            &serde_json::json!({
                "capture_mode": mode,
                "capture_engine": engine,
                "viewer_url": resolved_url,
            }),
        );
        next
    }

    fn secret_key_for_output(id: &str) -> String {
        format!("output_key:{id}")
    }

    fn resolve_output_secret(&self, cfg: &ConfiguredOutput) -> Option<String> {
        self.db
            .get_secret_internal(&Self::secret_key_for_output(&cfg.id))
            .or_else(|| match cfg.kind {
                OutputKind::Youtube => self.db.get_secret_internal("youtube_stream_key"),
                OutputKind::Twitch => self.db.get_secret_internal("twitch_stream_key"),
                _ => None,
            })
    }

    fn key_configured_for(db: &CoordinatorDb, cfg: &ConfiguredOutput) -> bool {
        match cfg.kind {
            OutputKind::File | OutputKind::Fake => true,
            OutputKind::Youtube => {
                db.get_secret_internal(&Self::secret_key_for_output(&cfg.id))
                    .is_some()
                    || db.get_secret_internal("youtube_stream_key").is_some()
            }
            OutputKind::Twitch => {
                db.get_secret_internal(&Self::secret_key_for_output(&cfg.id))
                    .is_some()
                    || db.get_secret_internal("twitch_stream_key").is_some()
            }
        }
    }

    fn target_summary_for(cfg: &ConfiguredOutput) -> String {
        let base = if cfg.target_url.trim().is_empty() {
            cfg.kind.default_rtmp_base()
        } else {
            cfg.target_url.trim()
        };
        match cfg.kind {
            OutputKind::Fake => format!("Fake sink ({} @ {}fps)", cfg.resolution, cfg.fps),
            OutputKind::File => base.to_string(),
            _ => format!("{base} ({} {})", cfg.resolution, cfg.variant),
        }
    }

    fn initial_runtime(db: &CoordinatorDb, cfg: &ConfiguredOutput) -> OutputRuntimeStatus {
        OutputRuntimeStatus {
            id: cfg.id.clone(),
            kind: cfg.kind,
            name: cfg.name.clone(),
            variant: cfg.variant.clone(),
            visibility: normalize_visibility(&cfg.visibility),
            state: RunState::Stopped,
            resolution: cfg.resolution.clone(),
            fps: cfg.fps,
            target_fps: cfg.fps,
            bitrate_kbps: cfg.bitrate_kbps,
            speed: 0.0,
            dropped_frames: 0,
            recent_dropped_frames: 0,
            started_at: 0,
            last_error: String::new(),
            key_configured: Self::key_configured_for(db, cfg),
            target_summary: Self::target_summary_for(cfg),
            last_command: String::new(),
            last_exit_code: None,
            recent_logs: Vec::new(),
            in_standby_slate: false,
            lagging: false,
            lag_reason: String::new(),
            live_url: String::new(),
            viewer_count: 0,
            platform_status: String::new(),
            platform_health: String::new(),
            queues: Vec::new(),
        }
    }

    pub fn streamer_queues(&self) -> Vec<QueueMetric> {
        self.streamer_queues.read().clone()
    }

    pub fn add_output(
        &self,
        mut cfg: ConfiguredOutput,
        stream_key: Option<String>,
        actor: &str,
    ) -> OutputRuntimeStatus {
        if cfg.id.trim().is_empty() {
            cfg.id = Uuid::new_v4().to_string();
        }
        if cfg.name.trim().is_empty() {
            cfg.name = default_output_name(cfg.kind, &cfg.variant, &cfg.resolution);
        }
        if cfg.resolution.trim().is_empty() {
            cfg.resolution = match cfg.kind {
                OutputKind::Twitch => "1920x1080".to_string(),
                _ if cfg.variant == "vertical" => "1080x1920".to_string(),
                _ => "3840x2160".to_string(),
            };
        }
        if cfg.fps == 0 {
            cfg.fps = 30;
        }
        if cfg.bitrate_kbps == 0 {
            cfg.bitrate_kbps = if cfg.resolution.starts_with("3840") {
                18_000
            } else {
                6_000
            };
        }
        if cfg.variant.trim().is_empty() {
            cfg.variant = "standard".to_string();
        }
        cfg.visibility = normalize_visibility(&cfg.visibility);
        cfg.target_url = normalize_target_url(cfg.kind, &cfg.target_url);

        if let Some(key) = stream_key
            && !key.trim().is_empty()
        {
            let _ = self
                .db
                .set_secret(&Self::secret_key_for_output(&cfg.id), &key);
        }

        {
            let mut list = self.configs.write();
            if let Some(existing) = list.iter_mut().find(|o| o.id == cfg.id) {
                *existing = cfg.clone();
            } else {
                list.push(cfg.clone());
            }
            let _ = self.db.set_setting_json("configured_outputs", &*list);
        }

        let status = Self::initial_runtime(&self.db, &cfg);
        self.runtime.write().insert(cfg.id.clone(), status.clone());
        self.db.log_event(
            "human",
            "info",
            actor,
            &format!(
                "Configured stream output '{}' ({}, {})",
                cfg.name,
                cfg.kind.as_str(),
                cfg.resolution
            ),
            &serde_json::json!({ "id": cfg.id, "kind": cfg.kind }),
        );
        status
    }

    pub fn update_output(
        &self,
        id: &str,
        mut patch: ConfiguredOutput,
        stream_key: Option<String>,
        actor: &str,
    ) -> Option<(ConfiguredOutput, bool)> {
        let mut updated = None;
        {
            let mut list = self.configs.write();
            if let Some(existing) = list.iter_mut().find(|o| o.id == id) {
                patch.id = existing.id.clone();
                if patch.variant.trim().is_empty() {
                    patch.variant = existing.variant.clone();
                }
                if patch.resolution.trim().is_empty() {
                    patch.resolution = existing.resolution.clone();
                }
                if patch.fps == 0 {
                    patch.fps = if existing.fps > 0 { existing.fps } else { 30 };
                }
                if patch.bitrate_kbps == 0 {
                    patch.bitrate_kbps = if existing.bitrate_kbps > 0 {
                        existing.bitrate_kbps
                    } else if patch.resolution.starts_with("3840") {
                        18_000
                    } else {
                        6_000
                    };
                }
                if patch.name.trim().is_empty() {
                    patch.name = default_output_name(patch.kind, &patch.variant, &patch.resolution);
                }
                patch.visibility = normalize_visibility(&patch.visibility);
                patch.target_url = normalize_target_url(patch.kind, &patch.target_url);
                *existing = patch.clone();
                updated = Some(patch);
                let _ = self.db.set_setting_json("configured_outputs", &*list);
            }
        }
        let cfg = updated?;

        if let Some(key) = stream_key
            && !key.trim().is_empty()
        {
            let _ = self
                .db
                .set_secret(&Self::secret_key_for_output(&cfg.id), &key);
        }

        let mut is_running = false;
        if let Some(rt) = self.runtime.write().get_mut(id) {
            is_running = matches!(
                rt.state,
                RunState::Running | RunState::Starting | RunState::Reconnecting
            );
            rt.kind = cfg.kind;
            rt.name = cfg.name.clone();
            rt.variant = cfg.variant.clone();
            rt.visibility = cfg.visibility.clone();
            rt.resolution = cfg.resolution.clone();
            rt.fps = cfg.fps;
            rt.bitrate_kbps = cfg.bitrate_kbps;
            rt.key_configured = Self::key_configured_for(&self.db, &cfg);
            rt.target_summary = Self::target_summary_for(&cfg);
        }

        self.db.log_event(
            "human",
            "info",
            actor,
            &format!(
                "Updated {} output '{}' ({} {})",
                cfg.kind.as_str(),
                cfg.name,
                cfg.resolution,
                cfg.variant
            ),
            &serde_json::json!({
                "id": cfg.id,
                "kind": cfg.kind.as_str(),
                "variant": cfg.variant,
                "resolution": cfg.resolution,
                "visibility": cfg.visibility,
            }),
        );
        Some((cfg, is_running))
    }

    pub async fn delete_output(&self, id: &str, actor: &str) -> bool {
        self.stop_output(id, actor).await;
        let removed_name = {
            let mut list = self.configs.write();
            let before = list.len();
            let name = list.iter().find(|o| o.id == id).map(|o| o.name.clone());
            list.retain(|o| o.id != id);
            if list.len() != before {
                let _ = self.db.set_setting_json("configured_outputs", &*list);
                name
            } else {
                None
            }
        };
        if let Some(name) = removed_name {
            self.runtime.write().remove(id);
            let _ = self.db.set_secret(&Self::secret_key_for_output(id), "");
            self.db.log_event(
                "human",
                "info",
                actor,
                &format!("Removed stream output '{name}'"),
                &serde_json::json!({ "id": id }),
            );
            true
        } else {
            false
        }
    }

    pub fn update_output_key(&self, id: &str, key: &str, actor: &str) -> bool {
        let exists = self.configs.read().iter().any(|c| c.id == id);
        if !exists {
            return false;
        }
        let _ = self.db.set_secret(&Self::secret_key_for_output(id), key);
        self.db.log_event(
            "human",
            "info",
            actor,
            &format!("Updated write-only stream key for output {id}"),
            &serde_json::json!({ "id": id }),
        );
        true
    }

    pub fn update_output_visibility(
        &self,
        id: &str,
        visibility: &str,
        actor: &str,
    ) -> Option<(OutputKind, String, String)> {
        let norm = normalize_visibility(visibility);
        let updated = {
            let mut list = self.configs.write();
            let item = list.iter_mut().find(|o| o.id == id)?;
            item.visibility = norm.clone();
            let info = (item.kind, item.name.clone(), norm.clone());
            let _ = self.db.set_setting_json("configured_outputs", &*list);
            info
        };
        if let Some(st) = self.runtime.write().get_mut(id) {
            st.visibility = norm.clone();
        }
        self.db.log_event(
            "human",
            "info",
            actor,
            &format!("Set visibility for '{}' to {}", updated.1, norm),
            &serde_json::json!({ "id": id, "visibility": norm }),
        );
        Some(updated)
    }

    pub fn get_output_config(&self, id: &str) -> Option<ConfiguredOutput> {
        self.configs.read().iter().find(|o| o.id == id).cloned()
    }

    pub fn resolve_output_stream_key(&self, id: &str) -> Option<String> {
        let cfg = self.get_output_config(id)?;
        self.resolve_output_secret(&cfg)
    }

    pub fn list_configured_outputs(&self) -> Vec<ConfiguredOutput> {
        self.configs.read().clone()
    }

    pub fn list_outputs(&self) -> Vec<OutputRuntimeStatus> {
        let cfgs = self.configs.read().clone();
        let rt = self.runtime.read();
        let now = Utc::now().timestamp();
        cfgs.iter()
            .map(|cfg| {
                let mut st = rt
                    .get(&cfg.id)
                    .cloned()
                    .unwrap_or_else(|| Self::initial_runtime(&self.db, cfg));
                st.name = cfg.name.clone();
                st.kind = cfg.kind;
                st.variant = cfg.variant.clone();
                st.resolution = cfg.resolution.clone();
                st.target_fps = cfg.fps.max(15);
                st.key_configured = Self::key_configured_for(&self.db, cfg);
                st.target_summary = Self::target_summary_for(cfg);
                if cfg.kind == OutputKind::Youtube {
                    let bid = self
                        .db
                        .get_setting_json::<String>(&format!("output_broadcast_id:{}", cfg.id))
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| {
                            self.db
                                .get_setting_json::<String>("active_youtube_video_id")
                                .filter(|s| !s.trim().is_empty())
                        });
                    if let Some(vid) = bid {
                        st.live_url = format!("https://www.youtube.com/watch?v={}", vid.trim());
                    } else {
                        st.live_url.clear();
                    }
                } else {
                    st.live_url.clear();
                }
                evaluate_output_lag(&mut st, now);
                st
            })
            .collect()
    }

    pub fn find_first_id_by_kind(&self, kind: OutputKind) -> Option<String> {
        self.configs
            .read()
            .iter()
            .find(|c| c.kind == kind)
            .map(|c| c.id.clone())
    }

    pub fn browser_status(&self) -> BrowserSessionState {
        let now = Utc::now().timestamp();
        let active_sessions: Vec<ViewerSessionInfo> = {
            let mut map = self.viewer_sessions.write();
            map.retain(|_, s| {
                !is_preview_session(&s.session_id, &s.mode)
                    && now.saturating_sub(s.last_heartbeat_at) < 20
            });
            let mut list: Vec<ViewerSessionInfo> = map
                .values()
                .cloned()
                .map(|mut s| {
                    evaluate_viewer_lag(&mut s, now);
                    s
                })
                .collect();
            list.sort_by(|a, b| {
                b.is_stream
                    .cmp(&a.is_stream)
                    .then_with(|| b.last_heartbeat_at.cmp(&a.last_heartbeat_at))
            });
            list
        };

        let stream_sessions: Vec<&ViewerSessionInfo> =
            active_sessions.iter().filter(|s| s.is_stream).collect();
        let browser_sessions: Vec<&ViewerSessionInfo> =
            active_sessions.iter().filter(|s| !s.is_stream).collect();

        let mut b = self.browser.read().clone();
        b.stream_viewer_count = stream_sessions.len();
        b.browser_viewer_count = browser_sessions.len();
        b.viewer_count = active_sessions.len();
        b.viewer_connected = !stream_sessions.is_empty();

        // Report stream viewer FPS/heap when any broadcast viewer is active;
        // otherwise summarize open manual browser tabs.
        let primary_pool: Vec<&ViewerSessionInfo> = if !stream_sessions.is_empty() {
            stream_sessions
        } else {
            browser_sessions
        };
        if !primary_pool.is_empty() {
            b.viewer_fps = primary_pool.iter().map(|s| s.fps).fold(0.0f32, f32::max);
            b.viewer_heap_bytes = primary_pool.iter().map(|s| s.heap_bytes).sum();
            b.last_heartbeat_at = primary_pool
                .iter()
                .map(|s| s.last_heartbeat_at)
                .max()
                .unwrap_or(0);
            b.last_viewer_error = active_sessions
                .iter()
                .find(|s| !s.last_error.is_empty())
                .map(|s| s.last_error.clone())
                .unwrap_or_default();
        } else {
            b.viewer_fps = 0.0;
            b.viewer_heap_bytes = 0;
            b.last_viewer_error.clear();
        }
        b.sessions = active_sessions;
        b.hosted_viewer_ready = self.hosted_viewer_ready;
        let sh = self.streamer_health.read().clone();
        b.streamer_connected = sh.connected;
        b.streamer_pid = sh.pid;
        b.streamer_outdated = sh.outdated;
        b.effective_viewer_url = build_wired_viewer_url(
            &self.viewer_url.read(),
            &self.collector_url,
            &self.coordinator_public_url,
            Some(&b.active_session_id),
            "standard",
        );
        b
    }

    pub fn pip_config(&self) -> PipSettings {
        self.pip.read().clone()
    }

    pub fn set_pip_config(&self, cfg: PipSettings) -> PipSettings {
        *self.pip.write() = cfg.clone();
        let _ = self.db.set_setting_json("pip_config", &cfg);
        self.db.log_event(
            "human",
            "info",
            "dashboard",
            &format!(
                "Updated PiP overlay (enabled={}, url={})",
                cfg.enabled,
                if cfg.url.is_empty() {
                    "<empty>"
                } else {
                    &cfg.url
                }
            ),
            &serde_json::to_value(&cfg).unwrap_or_default(),
        );
        cfg
    }

    pub fn register_viewer_hello(&self, session_id: &str, mode: &str, build_id: &str) {
        if session_id.trim().is_empty() || is_preview_session(session_id, mode) {
            return;
        }
        let now = Utc::now().timestamp();
        let effective_mode = if mode.trim().is_empty() {
            "browser".to_string()
        } else {
            mode.trim().to_string()
        };
        let clean_build_id = build_id.trim().to_string();
        let (is_stream, variant, label) = classify_viewer_mode(&effective_mode);
        let mut map = self.viewer_sessions.write();
        map.entry(session_id.to_string())
            .and_modify(|s| {
                s.mode = effective_mode.clone();
                s.is_stream = is_stream;
                s.variant = variant.clone();
                s.label = label.clone();
                s.build_id = clean_build_id.clone();
                s.last_heartbeat_at = now;
            })
            .or_insert_with(|| ViewerSessionInfo {
                session_id: session_id.to_string(),
                mode: effective_mode,
                is_stream,
                variant,
                label,
                fps: 0.0,
                heap_bytes: 0,
                last_heartbeat_at: now,
                last_error: String::new(),
                ready: false,
                lagging: false,
                lag_reason: String::new(),
                build_id: clean_build_id,
            });
    }

    pub fn unregister_viewer_session(&self, session_id: &str) {
        if session_id.trim().is_empty() {
            return;
        }
        self.viewer_sessions.write().remove(session_id.trim());
    }

    pub fn record_viewer_telemetry(
        &self,
        session_id: &str,
        ready: bool,
        fps: f32,
        heap_bytes: u64,
        last_error: &str,
    ) {
        let key = if session_id.trim().is_empty() {
            "default-viewer"
        } else {
            session_id.trim()
        };
        if is_preview_session(key, "") {
            return;
        }
        let now = Utc::now().timestamp();
        if ready {
            self.standby_ready.write().insert(key.to_string(), true);
        }
        {
            let mut map = self.viewer_sessions.write();
            map.entry(key.to_string())
                .and_modify(|s| {
                    s.fps = fps;
                    s.heap_bytes = heap_bytes;
                    s.last_heartbeat_at = now;
                    s.ready = s.ready || ready;
                    s.last_error = last_error.to_string();
                })
                .or_insert_with(|| {
                    let is_stream = key.starts_with("out-");
                    let label = if is_stream {
                        "Stream Output".to_string()
                    } else {
                        "Browser Tab".to_string()
                    };
                    ViewerSessionInfo {
                        session_id: key.to_string(),
                        mode: if is_stream {
                            "output:standard:Stream Output".to_string()
                        } else {
                            "browser".to_string()
                        },
                        is_stream,
                        variant: "standard".to_string(),
                        label,
                        fps,
                        heap_bytes,
                        last_heartbeat_at: now,
                        last_error: last_error.to_string(),
                        ready,
                        lagging: false,
                        lag_reason: String::new(),
                        build_id: String::new(),
                    }
                });
        }
        let mut b = self.browser.write();
        b.viewer_fps = fps;
        b.viewer_heap_bytes = heap_bytes;
        b.last_heartbeat_at = now;
        if !last_error.is_empty() {
            b.last_viewer_error = last_error.to_string();
        }
    }

    pub fn preview_meta(&self) -> PreviewMeta {
        self.preview_meta.read().clone()
    }

    pub fn dual_preview_meta(&self) -> DualPreviewMeta {
        DualPreviewMeta {
            horizontal: self.preview_meta.read().clone(),
            vertical: self.preview_vertical_meta.read().clone(),
        }
    }

    pub fn preview_jpeg(&self, vertical: bool) -> Option<Vec<u8>> {
        if vertical {
            self.preview_vertical_bytes.read().clone()
        } else {
            self.preview_bytes.read().clone()
        }
    }

    /// Captures both a 16:9 horizontal preview and a 9:16 vertical preview in parallel
    /// (invoked explicitly by the operator via "Capture Now").
    pub async fn capture_preview_now(&self) -> DualPreviewMeta {
        let (h, v) = tokio::join!(
            self.capture_preview_orientation(false),
            self.capture_preview_orientation(true)
        );
        DualPreviewMeta {
            horizontal: h,
            vertical: v,
        }
    }

    /// Low-overhead background preview refresh: only spawns headless Chrome for orientations
    /// that are genuinely needed (horizontal when not already refreshed by a live stream, and
    /// vertical ONLY when a vertical output is configured) and only when stale (> 300s).
    pub async fn capture_idle_previews_if_needed(&self) {
        let now = Utc::now().timestamp();
        let has_vertical_output = self
            .configs
            .read()
            .iter()
            .any(|o| o.variant.eq_ignore_ascii_case("vertical"));

        let need_h = {
            let m = self.preview_meta.read();
            !m.available || now.saturating_sub(m.captured_at) >= 300
        };
        let need_v = has_vertical_output && {
            let m = self.preview_vertical_meta.read();
            !m.available || now.saturating_sub(m.captured_at) >= 300
        };

        if need_h {
            let _ = self.capture_preview_orientation(false).await;
        }
        if need_v {
            let _ = self.capture_preview_orientation(true).await;
        }
    }

    async fn capture_preview_orientation(&self, vertical: bool) -> PreviewMeta {
        // Skip spawning a one-off Chrome if a live CDP stream already pushed a fresh frame < 10s ago,
        // or if another live stream is actively encoding and this idle orientation already has a
        // recent preview (< 90s) so idle preview spawns never steal GPU/CPU from a live broadcast.
        {
            let meta_guard = if vertical {
                self.preview_vertical_meta.read()
            } else {
                self.preview_meta.read()
            };
            let now = Utc::now().timestamp();
            let age = now.saturating_sub(meta_guard.captured_at);
            if meta_guard.available && meta_guard.source == "chrome-cdp" && age < 10 {
                return meta_guard.clone();
            }
            let any_stream_live = self.streamer_health.read().active_outputs > 0
                || self
                    .runtime
                    .read()
                    .values()
                    .any(|r| matches!(r.state, RunState::Running | RunState::Starting));
            if any_stream_live && meta_guard.available && age < 90 {
                return meta_guard.clone();
            }
        }

        let (cap_w, cap_h, variant) = if vertical {
            (540u32, 960u32, "vertical")
        } else {
            (1280u32, 720u32, "standard")
        };
        let (mode, engine) = {
            let b = self.browser.read();
            (b.capture_mode, b.capture_engine)
        };
        let out_file = std::env::temp_dir().join(format!(
            "livemap-preview-{}-{}.jpg",
            if vertical { "v" } else { "h" },
            Uuid::new_v4()
        ));

        // 1. In fake capture mode, grab a real frame from FFmpeg testsrc2
        if mode == CaptureModeKind::Fake {
            let ok = Command::new("ffmpeg")
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("testsrc2=size={cap_w}x{cap_h}:rate=1"),
                    "-frames:v",
                    "1",
                    "-q:v",
                    "4",
                    out_file.to_string_lossy().as_ref(),
                ])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            if ok && let Ok(bytes) = tokio::fs::read(&out_file).await {
                let _ = tokio::fs::remove_file(&out_file).await;
                return self.store_preview(vertical, bytes, "fake-source");
            }
        }

        // 2. For horizontal previews under GStreamer/WPE, try MediaMTX relay if running.
        //    (Chrome CDP pushes live frames directly and does not run MediaMTX on port 1935.)
        if !vertical && engine == CaptureEngineKind::GstreamerWpe {
            let any_running = self
                .runtime
                .read()
                .values()
                .any(|r| r.state == RunState::Running);
            if any_running {
                let relay_url = format!(
                    "{}/live_1080p",
                    self.mediamtx_rtmp_base.trim_end_matches('/')
                );
                let grab = tokio::time::timeout(
                    std::time::Duration::from_secs(6),
                    Command::new("ffmpeg")
                        .args([
                            "-hide_banner",
                            "-loglevel",
                            "error",
                            "-y",
                            "-i",
                            &relay_url,
                            "-frames:v",
                            "1",
                            "-vf",
                            "scale=1280:-1",
                            "-q:v",
                            "4",
                            out_file.to_string_lossy().as_ref(),
                        ])
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .status(),
                )
                .await;
                if let Ok(Ok(status)) = grab
                    && status.success()
                    && let Ok(bytes) = tokio::fs::read(&out_file).await
                {
                    let _ = tokio::fs::remove_file(&out_file).await;
                    return self.store_preview(false, bytes, "mediamtx-relay");
                }
            }
        }

        // 3. Capture via headless Chrome CDP, waiting until earth-relief.png & country-ids.png
        //    have finished uploading & rendering into the WebGL2 globe before snapping.
        let preview_sid = if vertical { "preview-v" } else { "preview-h" };
        let mut current_viewer_url = build_wired_viewer_url(
            &self.viewer_url.read(),
            &self.collector_url,
            &self.coordinator_public_url,
            Some(preview_sid),
            variant,
        );
        push_query_param(&mut current_viewer_url, "sessionMode", "preview");
        match cdp_capture::capture_single_screenshot(&current_viewer_url, cap_w, cap_h).await {
            Ok(jpeg_bytes) => {
                let _ = tokio::fs::remove_file(&out_file).await;
                self.store_preview(vertical, jpeg_bytes, "browser-viewer")
            }
            Err(err) => {
                let _ = tokio::fs::remove_file(&out_file).await;
                let mut meta = if vertical {
                    self.preview_vertical_meta.write()
                } else {
                    self.preview_meta.write()
                };
                meta.last_error = format!("Preview capture failed: {err}");
                meta.clone()
            }
        }
    }

    fn store_preview(&self, vertical: bool, bytes: Vec<u8>, source: &str) -> PreviewMeta {
        if vertical {
            *self.preview_vertical_bytes.write() = Some(bytes);
        } else {
            *self.preview_bytes.write() = Some(bytes);
        }
        let mut meta = if vertical {
            self.preview_vertical_meta.write()
        } else {
            self.preview_meta.write()
        };
        meta.available = true;
        meta.captured_at = Utc::now().timestamp();
        meta.source = source.to_string();
        meta.last_error.clear();
        meta.clone()
    }

    pub async fn trigger_browser_switchover(self: &Arc<Self>, reason: &str) -> String {
        let new_session = Uuid::new_v4().to_string();
        {
            let mut b = self.browser.write();
            if b.switchover_in_progress {
                return "Browser switchover already in progress".to_string();
            }
            b.switchover_in_progress = true;
            b.standby_session_id = new_session.clone();
        }
        self.db.log_event(
            "browser",
            "info",
            reason,
            &format!("Starting phased browser switchover to session {new_session}"),
            &serde_json::json!({ "standby_session_id": new_session }),
        );

        let mgr = self.clone();
        let reason_owned = reason.to_string();
        let standby_id = new_session.clone();
        tokio::spawn(async move {
            for _ in 0..30 {
                if mgr
                    .standby_ready
                    .read()
                    .get(&standby_id)
                    .copied()
                    .unwrap_or(false)
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
            {
                let mut b = mgr.browser.write();
                b.active_session_id = standby_id.clone();
                b.standby_session_id.clear();
                b.active_started_at = Utc::now().timestamp();
                b.switchover_in_progress = false;
                b.last_viewer_error.clear();
            }
            mgr.standby_ready.write().remove(&standby_id);

            // Reload happens in-place via ViewerCommand { reload: true } while the frame pacer
            // holds the last frame cleanly, avoiding RTMP disconnects on Twitch and YouTube.
            mgr.db.log_event(
                "browser",
                "info",
                &reason_owned,
                &format!("Reloaded active browser viewer in-place (session {standby_id})"),
                &serde_json::json!({ "active_session_id": standby_id }),
            );
        });

        format!("Phased switchover initiated (standby {new_session})")
    }

    pub async fn start_output(&self, id: &str, actor: &str) -> Result<String, String> {
        let Some(cfg) = self.configs.read().iter().find(|c| c.id == id).cloned() else {
            return Err("Output not found".to_string());
        };
        self.stop_output(id, actor).await;

        let mut active_secret: Option<String> = None;
        let target_url = match cfg.kind {
            OutputKind::Youtube | OutputKind::Twitch => {
                let Some(key) = self.resolve_output_secret(&cfg) else {
                    self.mark_error(id, "Stream key is not configured for this output");
                    return Err("Stream key is not configured for this output".to_string());
                };
                let base = normalize_target_url(cfg.kind, &cfg.target_url);
                active_secret = Some(key.clone());
                format!("{}/{}", base.trim_end_matches('/'), key)
            }
            OutputKind::File => normalize_target_url(cfg.kind, &cfg.target_url),
            OutputKind::Fake => "null".to_string(),
        };

        self.set_desired_running(id, true);

        let browser = self.browser.read().clone();
        let pip = self.pip.read().clone();
        let per_output_session = format!("out-{}-{}", id, &Uuid::new_v4().to_string()[..8]);
        let mut viewer_url = self.build_viewer_url(&cfg, &per_output_session);
        let variant_tag = match cfg.variant.as_str() {
            "vertical" => "vertical",
            "clean" => "clean",
            _ => "standard",
        };
        push_query_param(
            &mut viewer_url,
            "sessionMode",
            &format!("output:{variant_tag}:{}", cfg.name.replace('&', "")),
        );

        {
            let mut map = self.runtime.write();
            if let Some(st) = map.get_mut(id) {
                st.state = RunState::Starting;
                st.started_at = Utc::now().timestamp();
                st.last_error.clear();
                st.last_exit_code = None;
                st.recent_logs.clear();
                st.dropped_frames = 0;
                st.recent_dropped_frames = 0;
                st.in_standby_slate = false;
            }
        }

        // Delegate to detached `livemap-streamer` media daemon when available so restarting
        // `livemap-coordinator` never interrupts active YouTube/Twitch broadcasts.
        if let Some(streamer_base) = self.streamer_url.as_deref()
            && self.ensure_streamer_connected().await
        {
            let req_body = serde_json::json!({
                "id": cfg.id,
                "name": cfg.name,
                "kind": cfg.kind.as_str(),
                "variant": cfg.variant,
                "resolution": cfg.resolution,
                "fps": cfg.fps.max(15),
                "bitrate_kbps": cfg.bitrate_kbps.max(1500),
                "target_url": normalize_target_url(cfg.kind, &cfg.target_url),
                "stream_key": active_secret,
                "viewer_url": viewer_url,
                "capture_mode": match browser.capture_mode {
                    CaptureModeKind::Fake => "fake",
                    CaptureModeKind::Browser => "browser",
                },
                "capture_engine": match browser.capture_engine {
                    CaptureEngineKind::ChromeFfmpeg => "chrome-ffmpeg",
                    CaptureEngineKind::WaylandDmabuf => "wayland-dmabuf",
                    CaptureEngineKind::GstreamerWpe => "gstreamer-wpe",
                    CaptureEngineKind::CageChromium => "cage-chromium",
                    CaptureEngineKind::MacosSckVt => "macos-sck-vt",
                    CaptureEngineKind::Fake => "fake",
                },
            });
            match self
                .streamer_http
                .post(format!("{streamer_base}/outputs/{id}/start"))
                .json(&req_body)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    let val: serde_json::Value = resp.json().await.unwrap_or_default();
                    let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    let msg = val
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Started on media worker")
                        .to_string();
                    if ok {
                        self.sync_from_streamer().await;
                        self.db.log_event(
                            "stream",
                            "info",
                            actor,
                            &format!(
                                "Started '{}' on detached media worker ({} @ {}fps)",
                                cfg.name, cfg.resolution, cfg.fps
                            ),
                            &serde_json::json!({ "id": cfg.id, "worker": "detached" }),
                        );
                        return Ok(msg);
                    } else {
                        self.mark_error(id, &msg);
                        return Err(msg);
                    }
                }
                Ok(resp) => {
                    log::warn!(
                        "[Streamer] HTTP {} starting {}; falling back to in-process",
                        resp.status().as_u16(),
                        cfg.name
                    );
                }
                Err(e) => {
                    log::warn!(
                        "[Streamer] Request failed ({e}); falling back to in-process for {}",
                        cfg.name
                    );
                }
            }
        }

        let cmd_result = self.spawn_pipeline_command(
            &cfg,
            &viewer_url,
            &target_url,
            active_secret.as_deref(),
            browser.capture_engine,
            browser.capture_mode,
            &pip,
        );

        match cmd_result {
            Ok((mut child, redacted_cmd, use_cdp)) => {
                let stderr = child.stderr.take();
                let stdin = child.stdin.take();

                if use_cdp {
                    let Some(ff_stdin) = stdin else {
                        let _ = child.kill().await;
                        let msg = "Failed to open FFmpeg stdin pipe for Chrome CDP capture";
                        self.mark_error(id, msg);
                        return Err(msg.to_string());
                    };
                    let (w, h) = parse_resolution(&cfg.resolution);
                    let is_vertical = h > w;
                    let preview_bytes = if is_vertical {
                        self.preview_vertical_bytes.clone()
                    } else {
                        self.preview_bytes.clone()
                    };
                    let preview_meta = if is_vertical {
                        self.preview_vertical_meta.clone()
                    } else {
                        self.preview_meta.clone()
                    };
                    let rt_for_slate = self.runtime.clone();
                    let out_id_slate = id.to_string();
                    let rt_for_log = self.runtime.clone();
                    let out_id_log = id.to_string();
                    match cdp_capture::spawn_cdp_screencast(
                        id.to_string(),
                        viewer_url.clone(),
                        w,
                        h,
                        cfg.fps.max(15),
                        ff_stdin,
                        Arc::new(move |jpeg| {
                            *preview_bytes.write() = Some(jpeg);
                            let mut meta = preview_meta.write();
                            meta.available = true;
                            meta.captured_at = Utc::now().timestamp();
                            meta.source = "chrome-cdp".to_string();
                            meta.last_error.clear();
                        }),
                        Arc::new(move |in_slate| {
                            if let Some(st) = rt_for_slate.write().get_mut(&out_id_slate) {
                                st.in_standby_slate = in_slate;
                            }
                        }),
                        Arc::new(move |line| {
                            log::info!("[cdp/{out_id_log}] {line}");
                            let mut map = rt_for_log.write();
                            if let Some(st) = map.get_mut(&out_id_log) {
                                if st.recent_logs.len() >= 40 {
                                    st.recent_logs.remove(0);
                                }
                                st.recent_logs.push(line);
                            }
                        }),
                    ) {
                        Ok(handle) => {
                            self.cdp_sessions
                                .lock()
                                .await
                                .insert(id.to_string(), handle);
                        }
                        Err(err) => {
                            let _ = child.kill().await;
                            self.mark_error(id, &err);
                            self.db.log_event(
                                "stream",
                                "error",
                                actor,
                                &format!("Failed to start Chrome CDP for '{}': {err}", cfg.name),
                                &serde_json::json!({ "id": id }),
                            );
                            return Err(err);
                        }
                    }
                }

                self.children.lock().await.insert(id.to_string(), child);
                {
                    let mut map = self.runtime.write();
                    if let Some(st) = map.get_mut(id) {
                        st.state = RunState::Running;
                        st.fps = cfg.fps;
                        st.target_fps = cfg.fps;
                        st.bitrate_kbps = cfg.bitrate_kbps;
                        st.speed = 0.0;
                        st.last_command = redacted_cmd.clone();
                    }
                }
                self.db.log_event(
                    "stream",
                    "info",
                    actor,
                    &format!(
                        "Started '{}' ({} @ {}fps)",
                        cfg.name, cfg.resolution, cfg.fps
                    ),
                    &serde_json::json!({
                        "id": cfg.id,
                        "kind": cfg.kind,
                        "resolution": cfg.resolution,
                        "command": redacted_cmd,
                    }),
                );

                if let Some(err_stream) = stderr {
                    let rt_ref = self.runtime.clone();
                    let drop_windows_ref = self.drop_windows.clone();
                    let children_ref = self.children.clone();
                    let cdp_ref = self.cdp_sessions.clone();
                    let db_ref = self.db.clone();
                    let out_id = id.to_string();
                    let out_name = cfg.name.clone();
                    let cmd_copy = redacted_cmd.clone();
                    let secret_copy = active_secret.clone();
                    tokio::spawn(async move {
                        let mut stderr_ring: VecDeque<String> = VecDeque::with_capacity(48);
                        drop_windows_ref.write().remove(&out_id);
                        read_ffmpeg_segments(err_stream, |raw_line| {
                            let line = redact_secret(raw_line, secret_copy.as_deref());
                            if let Some((fps, bitrate, dropped, speed)) =
                                parse_ffmpeg_progress(&line)
                            {
                                let now = Utc::now().timestamp();
                                let mut map = rt_ref.write();
                                if let Some(st) = map.get_mut(&out_id) {
                                    if fps > 0 {
                                        st.fps = fps;
                                    }
                                    if bitrate > 0 {
                                        st.bitrate_kbps = bitrate;
                                    }
                                    if dropped > st.dropped_frames {
                                        st.dropped_frames = dropped;
                                    }
                                    let cum = st.dropped_frames;
                                    let mut wins = drop_windows_ref.write();
                                    let win = wins.entry(out_id.clone()).or_default();
                                    st.recent_dropped_frames =
                                        record_rolling_drops(win, now, cum, 60);
                                    if speed > 0.0 {
                                        st.speed = speed;
                                    }
                                }
                            } else {
                                let trimmed = line.trim();
                                if !trimmed.is_empty() {
                                    if stderr_ring.len() >= 40 {
                                        stderr_ring.pop_front();
                                    }
                                    stderr_ring.push_back(trimmed.chars().take(320).collect());
                                    let mut map = rt_ref.write();
                                    if let Some(st) = map.get_mut(&out_id) {
                                        st.recent_logs = stderr_ring.iter().cloned().collect();
                                    }
                                }
                            }
                        })
                        .await;

                        if let Some(cdp) = cdp_ref.lock().await.remove(&out_id) {
                            cdp.stop().await;
                        }

                        // Reap exit code if the process exited on its own (not already removed by stop_output)
                        let exit_code = {
                            let mut guard = children_ref.lock().await;
                            if let Some(mut c) = guard.remove(&out_id) {
                                c.wait().await.ok().and_then(|s| s.code())
                            } else {
                                None
                            }
                        };

                        let tail: Vec<String> = stderr_ring.into_iter().collect();
                        let summary = summarize_stderr(&tail);
                        let is_error = exit_code.map(|c| c != 0).unwrap_or(!summary.is_empty());

                        let mut map = rt_ref.write();
                        if let Some(st) = map.get_mut(&out_id)
                            && st.state == RunState::Running
                        {
                            st.last_exit_code = exit_code;
                            st.recent_logs = tail.clone();
                            st.state = if is_error {
                                st.last_error = if summary.is_empty() {
                                    format!(
                                        "Exited with status {}",
                                        exit_code
                                            .map(|c| c.to_string())
                                            .unwrap_or_else(|| "unknown".into())
                                    )
                                } else {
                                    summary.clone()
                                };
                                RunState::Error
                            } else {
                                RunState::Stopped
                            };
                            st.fps = 0;
                            st.bitrate_kbps = 0;

                            let code_txt = exit_code
                                .map(|c| format!(" (exit code {c})"))
                                .unwrap_or_default();
                            let msg = if summary.is_empty() {
                                format!("'{out_name}' process exited{code_txt}")
                            } else {
                                format!("'{out_name}' exited{code_txt}: {summary}")
                            };
                            db_ref.log_event(
                                "stream",
                                if is_error { "error" } else { "info" },
                                "pipeline",
                                &msg,
                                &serde_json::json!({
                                    "id": out_id,
                                    "exit_code": exit_code,
                                    "command": cmd_copy,
                                    "last_error": summary,
                                    "stderr_tail": tail,
                                }),
                            );
                        }
                    });
                }

                Ok(format!("Started {}", cfg.name))
            }
            Err(err) => {
                self.mark_error(id, &err);
                self.db.log_event(
                    "stream",
                    "error",
                    actor,
                    &format!("Failed to start '{}': {err}", cfg.name),
                    &serde_json::json!({ "id": id }),
                );
                Err(err)
            }
        }
    }

    pub async fn stop_output(&self, id: &str, actor: &str) {
        if actor != "restart-prep" {
            self.set_desired_running(id, false);
        }
        if let Some(base) = self.streamer_url.as_deref() {
            let _ = self
                .streamer_http
                .post(format!("{base}/outputs/{id}/stop"))
                .send()
                .await;
        }
        if let Some(cdp) = self.cdp_sessions.lock().await.remove(id) {
            cdp.stop().await;
        }
        if let Some(mut child) = self.children.lock().await.remove(id) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let name = self
                .configs
                .read()
                .iter()
                .find(|c| c.id == id)
                .map(|c| c.name.clone())
                .unwrap_or_else(|| id.to_string());
            self.db.log_event(
                "stream",
                "info",
                actor,
                &format!("Stopped '{name}'"),
                &serde_json::json!({ "id": id }),
            );
        }
        let mut map = self.runtime.write();
        if let Some(st) = map.get_mut(id) {
            st.state = RunState::Stopped;
            st.fps = 0;
            st.bitrate_kbps = 0;
            st.speed = 0.0;
            st.in_standby_slate = false;
            st.lagging = false;
            st.lag_reason.clear();
        }
        self.last_stopped_at
            .write()
            .insert(id.to_string(), std::time::Instant::now());
    }

    pub async fn restart_output(&self, id: &str, actor: &str) -> Result<String, String> {
        let is_youtube = self
            .configs
            .read()
            .iter()
            .find(|c| c.id == id)
            .map(|c| c.kind == OutputKind::Youtube)
            .unwrap_or(false);
        self.stop_output(id, actor).await;
        if is_youtube {
            {
                let mut map = self.runtime.write();
                if let Some(st) = map.get_mut(id) {
                    st.state = RunState::Starting;
                    st.last_error = "Waiting 15s for YouTube ingest cooldown...".to_string();
                }
            }
            tokio::time::sleep(YOUTUBE_RECONNECT_COOLDOWN).await;
        } else {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        self.start_output(id, actor).await
    }

    fn mark_error(&self, id: &str, msg: &str) {
        self.last_stopped_at
            .write()
            .insert(id.to_string(), std::time::Instant::now());
        let mut map = self.runtime.write();
        if let Some(st) = map.get_mut(id) {
            st.state = RunState::Error;
            st.last_error = msg.to_string();
            st.fps = 0;
            st.bitrate_kbps = 0;
        }
    }

    fn build_viewer_url(&self, cfg: &ConfiguredOutput, session_id: &str) -> String {
        let base_viewer = self.viewer_url.read().clone();
        build_wired_viewer_url(
            &base_viewer,
            &self.collector_url,
            &self.coordinator_public_url,
            Some(session_id),
            &cfg.variant,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_pipeline_command(
        &self,
        cfg: &ConfiguredOutput,
        viewer_url: &str,
        target_url: &str,
        secret: Option<&str>,
        engine: CaptureEngineKind,
        mode: CaptureModeKind,
        pip: &PipSettings,
    ) -> Result<(Child, String, bool), String> {
        let (width, height) = parse_resolution(&cfg.resolution);
        let fps = cfg.fps.max(15);
        let bitrate = cfg.bitrate_kbps.max(1500);

        if cfg!(target_os = "linux")
            && engine == CaptureEngineKind::GstreamerWpe
            && mode == CaptureModeKind::Browser
        {
            let mut gst_args = vec![
                "-d".to_string(),
                "-s".to_string(),
                "--".to_string(),
                "gst-launch-1.0".to_string(),
                "-e".to_string(),
            ];

            if pip.enabled && !pip.url.trim().is_empty() {
                let (px, py) = pip.resolved_xy(width, height);
                gst_args.extend([
                    "glvideomixer".into(),
                    "name=mix".into(),
                    "sink_0::xpos=0".into(),
                    "sink_0::ypos=0".into(),
                    format!("sink_1::xpos={px}"),
                    format!("sink_1::ypos={py}"),
                    format!("sink_1::alpha={:.2}", pip.opacity.clamp(0.1, 1.0)),
                    "wpevideosrc".into(),
                    format!("location={viewer_url}"),
                    "do-timestamp=true".into(),
                    "draw-background=true".into(),
                    "!".into(),
                    format!("video/x-raw(memory:GLMemory),width={width},height={height},framerate={fps}/1"),
                    "!".into(),
                    "mix.sink_0".into(),
                    "wpevideosrc".into(),
                    format!("location={}", pip.url.trim()),
                    "do-timestamp=true".into(),
                    "draw-background=true".into(),
                    "!".into(),
                    format!(
                        "video/x-raw(memory:GLMemory),width={},height={},framerate={fps}/1",
                        pip.width.max(320),
                        pip.height.max(180)
                    ),
                    "!".into(),
                    "mix.sink_1".into(),
                    "mix.".into(),
                ]);
            } else {
                gst_args.extend([
                    "wpevideosrc".into(),
                    format!("location={viewer_url}"),
                    "do-timestamp=true".into(),
                    "draw-background=true".into(),
                    "!".into(),
                    format!("video/x-raw(memory:GLMemory),width={width},height={height},framerate={fps}/1"),
                ]);
            }

            gst_args.extend([
                "!".into(),
                "glcolorconvert".into(),
                "!".into(),
                "gldownload".into(),
                "!".into(),
                "video/x-raw,format=I420".into(),
                "!".into(),
                "x264enc".into(),
                "speed-preset=superfast".into(),
                "tune=zerolatency".into(),
                format!("bitrate={bitrate}"),
                format!("key-int-max={}", fps * 2),
                "!".into(),
                "video/x-h264,profile=high".into(),
                "!".into(),
                "h264parse".into(),
            ]);

            match cfg.kind {
                OutputKind::Fake => gst_args.extend(["!".into(), "fakesink".into()]),
                OutputKind::File => gst_args.extend([
                    "!".into(),
                    "mp4mux".into(),
                    "!".into(),
                    "filesink".into(),
                    format!("location={target_url}"),
                ]),
                _ => gst_args.extend([
                    "!".into(),
                    "flvmux".into(),
                    "streamable=true".into(),
                    "!".into(),
                    "rtmp2sink".into(),
                    format!("location={target_url}"),
                ]),
            }

            let redacted_cmd = format!("cage {}", redact_secret(&gst_args.join(" "), secret));
            let mut cmd = Command::new("cage");
            cmd.env("WLR_BACKENDS", "headless")
                .env("LIBSEAT_BACKEND", "noop")
                .env("WLR_LIBINPUT_NO_DEVICES", "1")
                .args(&gst_args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            let child = cmd
                .spawn()
                .map_err(|e| format!("failed to launch cage/GStreamer WPE: {e}"))?;
            return Ok((child, redacted_cmd, false));
        }

        let mut args: Vec<String> = vec![
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-stats".into(),
            "-y".into(),
        ];
        let mut needs_scale_filter = false;
        let mut use_cdp = false;

        let decode_threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4)
            .to_string();

        if mode == CaptureModeKind::Fake || engine == CaptureEngineKind::Fake {
            args.extend([
                "-re".into(),
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                format!("testsrc2=size={width}x{height}:rate={fps}"),
            ]);
        } else if matches!(
            engine,
            CaptureEngineKind::ChromeFfmpeg | CaptureEngineKind::WaylandDmabuf
        ) {
            use_cdp = true;
            needs_scale_filter = true;
            args.extend([
                "-framerate".into(),
                fps.to_string(),
                "-thread_type".into(),
                "frame".into(),
                "-threads".into(),
                decode_threads.clone(),
                "-f".into(),
                "image2pipe".into(),
                "-vcodec".into(),
                "mjpeg".into(),
                "-i".into(),
                "pipe:0".into(),
            ]);
        } else if cfg!(target_os = "macos") {
            let screen_dev = detect_macos_screen_device();
            needs_scale_filter = true;
            args.extend([
                "-f".into(),
                "avfoundation".into(),
                "-framerate".into(),
                fps.to_string(),
                "-capture_cursor".into(),
                "0".into(),
                "-i".into(),
                format!("{screen_dev}:none"),
            ]);
        } else {
            let relay_path = if width >= 3840 {
                "live_4k"
            } else {
                "live_1080p"
            };
            args.extend([
                "-i".into(),
                format!(
                    "{}/{relay_path}",
                    self.mediamtx_rtmp_base.trim_end_matches('/')
                ),
            ]);
        }

        if self.audio_fifo.exists() && cfg.kind != OutputKind::Fake {
            args.extend([
                "-f".into(),
                "s16le".into(),
                "-ar".into(),
                "48000".into(),
                "-ac".into(),
                "2".into(),
                "-i".into(),
                self.audio_fifo.to_string_lossy().to_string(),
            ]);
        } else {
            args.extend([
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                "anullsrc=r=48000:cl=stereo".into(),
            ]);
        }

        if needs_scale_filter {
            let pts_prefix = if use_cdp { "setpts=PTS-STARTPTS," } else { "" };
            args.extend([
                "-filter_threads".into(),
                decode_threads,
                "-vf".into(),
                format!(
                    "{pts_prefix}scale={width}:{height}:flags=fast_bilinear:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
                ),
            ]);
        }

        let gop = fps * 2;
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
            "-x264-params".into(),
            format!("nal-hrd=cbr:force-cfr=1:keyint={gop}:min-keyint={gop}:scenecut=0"),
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
            format!("{bitrate}k"),
            "-g".into(),
            gop.to_string(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ]);

        args.extend([
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-ar".into(),
            "48000".into(),
        ]);

        match cfg.kind {
            OutputKind::Fake => args.extend(["-f".into(), "null".into(), "-".into()]),
            OutputKind::File => args.extend([
                "-movflags".into(),
                "+faststart".into(),
                target_url.to_string(),
            ]),
            _ => args.extend([
                "-flvflags".into(),
                "no_duration_filesize".into(),
                "-f".into(),
                "flv".into(),
                target_url.to_string(),
            ]),
        }

        let redacted_cmd = format!("ffmpeg {}", redact_secret(&args.join(" "), secret));
        let mut cmd = Command::new("ffmpeg");
        cmd.args(&args)
            .stdin(if use_cdp {
                std::process::Stdio::piped()
            } else {
                std::process::Stdio::null()
            })
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let child = cmd
            .spawn()
            .map_err(|e| format!("failed to launch ffmpeg: {e}"))?;
        Ok((child, redacted_cmd, use_cdp))
    }
}

fn detect_macos_screen_device() -> String {
    static SCREEN_DEV: OnceLock<String> = OnceLock::new();
    SCREEN_DEV
        .get_or_init(|| {
            if let Ok(out) = std::process::Command::new("ffmpeg")
                .args([
                    "-hide_banner",
                    "-f",
                    "avfoundation",
                    "-list_devices",
                    "true",
                    "-i",
                    "",
                ])
                .output()
            {
                let stderr = String::from_utf8_lossy(&out.stderr);
                for line in stderr.lines() {
                    if line.contains("Capture screen")
                        && let Some(idx_start) = line.rfind('[')
                        && let Some(idx_end) = line[idx_start..].find(']')
                    {
                        let candidate = line[idx_start + 1..idx_start + idx_end].trim();
                        if candidate.chars().all(|c| c.is_ascii_digit()) && !candidate.is_empty() {
                            return candidate.to_string();
                        }
                    }
                }
            }
            "0".to_string()
        })
        .clone()
}

fn summarize_stderr(lines: &[String]) -> String {
    let diag: Vec<&str> = lines
        .iter()
        .map(String::as_str)
        .filter(|l| {
            let low = l.to_ascii_lowercase();
            low.contains("error")
                || low.contains("failed")
                || low.contains("cannot")
                || low.contains("unable")
                || low.contains("invalid")
                || low.contains("denied")
                || low.contains("refused")
                || low.contains("timed out")
                || low.contains("no such")
                || low.contains("not found")
                || low.contains("unknown")
                || low.contains("broken pipe")
        })
        .collect();

    if !diag.is_empty() {
        let take = diag.len().min(3);
        return diag[diag.len() - take..].join(" | ");
    }

    if !lines.is_empty() {
        let take = lines.len().min(2);
        return lines[lines.len() - take..].join(" | ");
    }

    String::new()
}

fn push_query_param(url: &mut String, key: &str, val: &str) {
    if val.is_empty() {
        return;
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    url.push(sep);
    url.push_str(key);
    url.push('=');
    url.push_str(val);
}

pub fn build_wired_viewer_url(
    base_viewer: &str,
    collector_url: &str,
    coordinator_public_url: &str,
    session_id: Option<&str>,
    variant: &str,
) -> String {
    let mut url = base_viewer.trim().to_string();

    if !url.contains("endpoint=") && !url.contains("demo=1") {
        push_query_param(&mut url, "endpoint", collector_url.trim_end_matches('/'));
    }
    if !url.contains("coordinator=") {
        push_query_param(
            &mut url,
            "coordinator",
            coordinator_public_url.trim_end_matches('/'),
        );
    }
    if let Some(sid) = session_id
        && !sid.is_empty()
        && !url.contains("session=")
    {
        push_query_param(&mut url, "session", sid);
    }
    if variant == "clean" && !url.contains("clean=") {
        push_query_param(&mut url, "clean", "1");
    } else if variant == "vertical" && !url.contains("layout=") {
        push_query_param(&mut url, "layout", "vertical");
    }
    url
}

fn parse_resolution(res: &str) -> (u32, u32) {
    if let Some((w, h)) = res.split_once('x')
        && let (Ok(wv), Ok(hv)) = (w.trim().parse::<u32>(), h.trim().parse::<u32>())
        && wv >= 320
        && hv >= 180
    {
        return (wv, hv);
    }
    (3840, 2160)
}

fn record_rolling_drops(
    window: &mut VecDeque<(i64, u64)>,
    now: i64,
    cumulative: u64,
    window_secs: i64,
) -> u64 {
    if window.back().is_some_and(|(_, prev)| cumulative < *prev) {
        window.clear();
    }
    if window.back().is_some_and(|(ts, _)| *ts == now) {
        if let Some(last) = window.back_mut() {
            last.1 = cumulative;
        }
    } else {
        window.push_back((now, cumulative));
    }
    let cutoff = now - window_secs;
    while window.len() >= 2 && window[1].0 <= cutoff {
        window.pop_front();
    }
    let baseline = window.front().map(|(_, v)| *v).unwrap_or(0);
    cumulative.saturating_sub(baseline)
}

fn evaluate_output_lag(st: &mut OutputRuntimeStatus, now: i64) {
    st.lagging = false;
    st.lag_reason.clear();
    if st.state != RunState::Running {
        return;
    }
    let uptime = now.saturating_sub(st.started_at);
    if uptime < 12 {
        return;
    }
    let speed_floor = if uptime >= 45 { 0.94 } else { 0.90 };
    if st.speed > 0.0 && st.speed < speed_floor {
        st.lagging = true;
        st.lag_reason = format!("Encoding behind real-time ({:.2}x speed)", st.speed);
    } else if st.target_fps > 0 && st.fps > 0 && (st.fps as f32) < (st.target_fps as f32 * 0.95) {
        st.lagging = true;
        st.lag_reason = format!("Encode FPS below target ({}/{} fps)", st.fps, st.target_fps);
    } else if st.recent_dropped_frames > 15 {
        st.lagging = true;
        st.lag_reason = format!(
            "{} dropped frames in the last 60s",
            st.recent_dropped_frames
        );
    }
}

fn evaluate_viewer_lag(s: &mut ViewerSessionInfo, now: i64) {
    s.lagging = false;
    s.lag_reason.clear();
    let age = now.saturating_sub(s.last_heartbeat_at);
    if s.is_stream {
        if age >= 10 {
            s.lagging = true;
            s.lag_reason = format!("Heartbeat stalled ({age}s ago)");
        } else if s.ready && s.fps > 0.0 && s.fps < 24.0 {
            s.lagging = true;
            s.lag_reason = format!("Render FPS low ({:.0} fps)", s.fps);
        } else if s.heap_bytes > 1_500_000_000 {
            s.lagging = true;
            s.lag_reason = format!("High JS heap ({} MB)", s.heap_bytes / (1024 * 1024));
        }
    } else if s.ready && s.fps > 0.0 && s.fps < 15.0 {
        s.lagging = true;
        s.lag_reason = format!("Browser render slow ({:.0} fps)", s.fps);
    }
}

fn parse_ffmpeg_progress(line: &str) -> Option<(u32, u32, u64, f32)> {
    if !line.contains("fps=") && !line.contains("bitrate=") {
        return None;
    }
    let fps = extract_metric(line, "fps=")
        .and_then(|v| v.parse::<f32>().ok())
        .map(|f| f.round() as u32)
        .unwrap_or(0);
    let bitrate = extract_metric(line, "bitrate=")
        .map(|v| v.trim_end_matches("kbits/s"))
        .and_then(|v| v.parse::<f32>().ok())
        .map(|b| b.round() as u32)
        .unwrap_or(0);
    let dropped = extract_metric(line, "drop=")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let speed = extract_metric(line, "speed=")
        .and_then(|v| v.trim_end_matches('x').parse::<f32>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.0);
    Some((fps, bitrate, dropped, speed))
}

async fn read_ffmpeg_segments<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    mut on_line: impl FnMut(&str),
) {
    use tokio::io::AsyncReadExt;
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

fn parse_rogue_streamer_pids(ps_output: &str, keep_pid: Option<u32>, self_pid: u32) -> Vec<u32> {
    let mut pids = Vec::new();
    for line in ps_output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        if pid == self_pid || keep_pid == Some(pid) {
            continue;
        }
        let Some(argv0) = parts.next() else {
            continue;
        };
        let exe_name = std::path::Path::new(argv0)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(argv0);
        if exe_name == "livemap-streamer" {
            pids.push(pid);
        }
    }
    pids
}

fn default_output_name(kind: OutputKind, variant: &str, resolution: &str) -> String {
    match kind {
        OutputKind::Youtube => {
            if variant == "vertical" || resolution == "1080x1920" {
                "YouTube Vertical".to_string()
            } else if resolution.starts_with("3840") {
                "YouTube 4K".to_string()
            } else {
                "YouTube 1080p".to_string()
            }
        }
        OutputKind::Twitch => {
            if variant == "vertical" || resolution == "1080x1920" {
                "Twitch Vertical".to_string()
            } else {
                "Twitch 1080p".to_string()
            }
        }
        OutputKind::File => "Local Recording".to_string(),
        OutputKind::Fake => "Test Stream".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn supports_multiple_youtube_outputs_with_independent_keys() {
        let tmp = std::env::temp_dir().join(format!("livemap-pipeline-test-{}.db", Uuid::new_v4()));
        let db = CoordinatorDb::open(&tmp).expect("open temp coordinator db");
        let mgr = StreamManager::new(
            None,
            "http://127.0.0.1:50051".into(),
            "http://127.0.0.1:8090".into(),
            true,
            PathBuf::from("/tmp/nonexistent.fifo"),
            "rtmp://127.0.0.1:1935".into(),
            CaptureEngineKind::Fake,
            CaptureModeKind::Fake,
            db,
        );

        assert!(mgr.list_outputs().is_empty());
        assert!(mgr.list_configured_outputs().is_empty());

        let yt1 = mgr.add_output(
            ConfiguredOutput {
                id: String::new(),
                name: "YouTube 4K Main".into(),
                kind: OutputKind::Youtube,
                resolution: "3840x2160".into(),
                fps: 30,
                bitrate_kbps: 20000,
                variant: "standard".into(),
                target_url: String::new(),
                visibility: "public".into(),
            },
            Some("yt-key-main".into()),
            "test",
        );

        let yt2 = mgr.add_output(
            ConfiguredOutput {
                id: String::new(),
                name: "YouTube Vertical".into(),
                kind: OutputKind::Youtube,
                resolution: "1080x1920".into(),
                fps: 30,
                bitrate_kbps: 6000,
                variant: "vertical".into(),
                target_url: String::new(),
                visibility: "unlisted".into(),
            },
            Some("yt-key-vertical".into()),
            "test",
        );

        assert_ne!(yt1.id, yt2.id);
        let outputs = mgr.list_outputs();
        assert_eq!(outputs.len(), 2);
        assert!(outputs.iter().all(|o| o.key_configured));
        assert_eq!(mgr.list_configured_outputs().len(), 2);

        let configs = mgr.configs.read().clone();
        assert_eq!(
            mgr.resolve_output_secret(&configs[0]).as_deref(),
            Some("yt-key-main")
        );
        assert_eq!(
            mgr.resolve_output_secret(&configs[1]).as_deref(),
            Some("yt-key-vertical")
        );

        assert!(mgr.delete_output(&yt1.id, "test").await);
        assert_eq!(mgr.list_outputs().len(), 1);
        assert_eq!(mgr.list_outputs()[0].id, yt2.id);

        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn normalizes_youtube_rtmps_and_redacts_stream_keys() {
        assert_eq!(
            normalize_target_url(OutputKind::Youtube, "rtmps://a.rtmp.youtube.com/live2"),
            "rtmps://a.rtmps.youtube.com/live2"
        );
        assert_eq!(
            normalize_target_url(OutputKind::Youtube, ""),
            "rtmps://a.rtmps.youtube.com/live2"
        );
        assert_eq!(
            normalize_target_url(OutputKind::Youtube, "rtmp://a.rtmp.youtube.com/live2"),
            "rtmp://a.rtmp.youtube.com/live2"
        );
        assert_eq!(
            redact_secret(
                "rtmps://a.rtmps.youtube.com/live2/abcd-1234-efgh",
                Some("abcd-1234-efgh")
            ),
            "rtmps://a.rtmps.youtube.com/live2/[REDACTED]"
        );

        let lines = vec![
            "Input #0, lavfi, from 'testsrc2':".to_string(),
            "[rtmps @ 0x1] Cannot open connection rtmps://a.rtmps.youtube.com/live2/[REDACTED]"
                .to_string(),
            "Error opening output files: Input/output error".to_string(),
        ];
        let summary = summarize_stderr(&lines);
        assert!(summary.contains("Cannot open connection"));
        assert!(summary.contains("Input/output error"));
    }

    #[test]
    fn viewer_registry_ignores_previews_and_separates_streams_from_tabs() {
        let tmp = std::env::temp_dir().join(format!("livemap-viewer-reg-{}.db", Uuid::new_v4()));
        let db = CoordinatorDb::open(&tmp).expect("open db");
        let mgr = StreamManager::new(
            None,
            "http://127.0.0.1:50051".into(),
            "http://127.0.0.1:50052".into(),
            true,
            std::env::temp_dir().join("livemap-test-viewer-reg.pcm"),
            "rtmp://127.0.0.1:1935".into(),
            CaptureEngineKind::ChromeFfmpeg,
            CaptureModeKind::Browser,
            db,
        );

        // Preview captures must never register or inflate viewer counts
        mgr.register_viewer_hello("preview-h", "preview", "");
        mgr.register_viewer_hello("preview-v", "preview", "");
        mgr.record_viewer_telemetry("preview-h", true, 30.0, 10_000_000, "");
        let st = mgr.browser_status();
        assert_eq!(st.viewer_count, 0);
        assert_eq!(st.stream_viewer_count, 0);
        assert_eq!(st.browser_viewer_count, 0);
        assert!(!st.viewer_connected);

        // Manual browser tab counts as browser_viewer_count, NOT stream_viewer_count
        mgr.register_viewer_hello("tab-1", "browser:live", "index-test.js");
        mgr.record_viewer_telemetry("tab-1", true, 60.0, 40_000_000, "");
        let st = mgr.browser_status();
        assert_eq!(st.stream_viewer_count, 0);
        assert_eq!(st.browser_viewer_count, 1);
        assert!(!st.viewer_connected);
        assert_eq!(st.sessions[0].label, "Live 16:9");
        assert!(!st.sessions[0].is_stream);

        // Broadcast stream viewer registers as stream_viewer_count and takes primary FPS/heap
        mgr.register_viewer_hello(
            "out-yt-1",
            "output:vertical:YouTube Vertical",
            "index-test.js",
        );
        mgr.record_viewer_telemetry("out-yt-1", true, 30.0, 52_000_000, "");
        let st = mgr.browser_status();
        assert_eq!(st.stream_viewer_count, 1);
        assert_eq!(st.browser_viewer_count, 1);
        assert!(st.viewer_connected);
        assert_eq!(st.viewer_fps, 30.0);
        assert_eq!(st.viewer_heap_bytes, 52_000_000);
        assert!(st.sessions[0].is_stream);
        assert_eq!(st.sessions[0].variant, "vertical");
        assert_eq!(st.sessions[0].label, "YouTube Vertical");

        // Closing the stream immediately removes it
        mgr.unregister_viewer_session("out-yt-1");
        let st = mgr.browser_status();
        assert_eq!(st.stream_viewer_count, 0);
        assert_eq!(st.browser_viewer_count, 1);
        assert!(!st.viewer_connected);

        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn identifies_only_rogue_livemap_streamer_pids() {
        let ps = "\
  101 /Users/kevin/Projects/livemap.kmcd.dev/target/debug/livemap-coordinator --listen 127.0.0.1:50052
  202 /Users/kevin/Projects/livemap.kmcd.dev/target/debug/livemap-streamer --listen 127.0.0.1:50053
  303 /usr/local/bin/livemap-streamer --listen 127.0.0.1:50059
  404 grep livemap-streamer
  505 /bin/zsh -c just streamer-stop
  606 livemap-streamer --listen 127.0.0.1:50060
";
        assert_eq!(
            parse_rogue_streamer_pids(ps, Some(202), 101),
            vec![303, 606]
        );
        assert_eq!(
            parse_rogue_streamer_pids(ps, None, 101),
            vec![202, 303, 606]
        );
    }

    #[test]
    fn rolling_drop_window_expires_old_warmup_drops() {
        let mut win = VecDeque::new();
        assert_eq!(record_rolling_drops(&mut win, 100, 0, 60), 0);
        assert_eq!(record_rolling_drops(&mut win, 105, 24, 60), 24);
        assert_eq!(record_rolling_drops(&mut win, 130, 24, 60), 24);
        assert_eq!(record_rolling_drops(&mut win, 170, 24, 60), 0);
        assert_eq!(record_rolling_drops(&mut win, 180, 42, 60), 18);
    }
}
