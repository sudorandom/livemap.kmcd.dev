use futures_util::{SinkExt, StreamExt};
use parking_lot::RwLock;
use serde_json::Value;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

const STANDBY_SLATE_16X9: &[u8] = include_bytes!("../../branding/standby-16x9.jpg");
const STANDBY_SLATE_9X16: &[u8] = include_bytes!("../../branding/standby-9x16.jpg");

pub fn standby_slate_for(width: u32, height: u32) -> Vec<u8> {
    let base = if height > width {
        STANDBY_SLATE_9X16
    } else {
        STANDBY_SLATE_16X9
    };
    // Always normalize the embedded slate to exact `width x height` baseline yuvj420p JPEG
    // (the embedded PNG-converted assets are yuvj444p, whereas Chrome CDP and VA-API hardware
    // JPEG decoders use baseline yuvj420p).
    use std::io::Write;
    let Ok(mut child) = std::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "mjpeg",
            "-i",
            "pipe:0",
            "-vf",
            &format!("scale={width}:{height}:flags=lanczos,format=yuvj420p"),
            "-pix_fmt",
            "yuvj420p",
            "-frames:v",
            "1",
            "-q:v",
            "4",
            "-f",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return base.to_vec();
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(base);
    }
    match child.wait_with_output() {
        Ok(out) if out.status.success() && out.stdout.len() > 4096 => out.stdout,
        _ => base.to_vec(),
    }
}

pub type SharedFrameStore = Arc<RwLock<(Arc<Vec<u8>>, u64)>>;

pub struct CdpSessionHandle {
    shutdown_tx: watch::Sender<bool>,
    pacer_stop: Option<watch::Sender<bool>>,
    pacer_task: Option<tokio::task::JoinHandle<()>>,
    chrome_child: Arc<tokio::sync::Mutex<Option<Child>>>,
    profile_dir: PathBuf,
    task: tokio::task::JoinHandle<()>,
}

impl CdpSessionHandle {
    pub async fn stop(mut self) {
        let _ = self.shutdown_tx.send(true);
        if let Some(tx) = self.pacer_stop.take() {
            let _ = tx.send(true);
        }
        if let Some(p) = self.pacer_task.take() {
            p.abort();
        }
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), self.task).await;
        if let Some(mut child) = self.chrome_child.lock().await.take() {
            kill_chrome_process_group(&mut child).await;
        }
        let _ = std::fs::remove_dir_all(&self.profile_dir);
    }
}

/// Spawns a drift-free constant-FPS wallclock metronome that feeds the latest JPEG from
/// `frame_store` into an FFmpeg stdin pipe (`-framerate {fps} -f image2pipe -vcodec mjpeg`).
/// Small pipe-write jitter is caught up immediately on the next frame so throughput stays locked
/// at exact `fps` (`1.00x`), while clamping stalls beyond 3 frames prevents burst storms.
#[allow(dead_code)]
pub fn spawn_frame_pacer(
    frame_store: SharedFrameStore,
    fps: u32,
    mut ffmpeg_stdin: ChildStdin,
) -> (watch::Sender<bool>, tokio::task::JoinHandle<()>) {
    let (stop_tx, mut stop_rx) = watch::channel(false);
    let frame_dur = std::time::Duration::from_nanos(1_000_000_000u64 / fps.max(1) as u64);
    let max_lag = frame_dur.saturating_mul(3);
    let handle = tokio::spawn(async move {
        let mut next_deadline = tokio::time::Instant::now();
        loop {
            let now = tokio::time::Instant::now();
            if next_deadline > now {
                tokio::select! {
                    _ = stop_rx.changed() => break,
                    _ = tokio::time::sleep_until(next_deadline) => {}
                }
            } else if *stop_rx.borrow() {
                break;
            }
            let jpeg = frame_store.read().0.clone();
            if ffmpeg_stdin.write_all(&jpeg).await.is_err() {
                break;
            }
            next_deadline += frame_dur;
            let after = tokio::time::Instant::now();
            if after.saturating_duration_since(next_deadline) > max_lag {
                next_deadline = after - frame_dur;
            }
        }
    });
    (stop_tx, handle)
}

/// Kills any orphaned headless Chromium processes from previous `livemap-shot-*` preview runs
/// and removes leftover `/tmp/livemap-shot-*` profile directories.
#[allow(dead_code)]
pub fn cleanup_orphaned_screenshot_browsers() {
    #[cfg(unix)]
    {
        // Invoking `pkill` directly (no shell) avoids matching our own command line.
        for pattern in [
            "user-data-dir=.*/livemap-shot-",
            "user-data-dir=.*/livemap-timelapse-",
        ] {
            let _ = std::process::Command::new("pkill")
                .args(["-9", "-f", pattern])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    let tmp = std::env::temp_dir();
    if let Ok(entries) = std::fs::read_dir(&tmp) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let s = name.to_string_lossy();
            if s.starts_with("livemap-shot-") || s.starts_with("livemap-timelapse-") {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// Synchronous RAII guard that kills an entire Chrome process group and deletes its temp profile
/// on drop, guaranteeing no orphaned Chromium survives task cancellation, timeouts, or shutdown.
struct ChromeGroupGuard {
    pid: Option<u32>,
    profile_dir: PathBuf,
}

impl Drop for ChromeGroupGuard {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid.take() {
            let _ = std::process::Command::new("kill")
                .args(["-KILL", &format!("-{pid}")])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            let _ = std::process::Command::new("kill")
                .args(["-KILL", &pid.to_string()])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        let _ = std::fs::remove_dir_all(&self.profile_dir);
    }
}

/// Terminates the entire Chrome/Chromium process group (including shell wrappers like Debian's
/// `/usr/bin/chromium`, GPU processes, and renderers) so no orphaned children survive.
async fn kill_chrome_process_group(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let _ = Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await;
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

pub fn find_chrome_binary() -> Option<String> {
    let candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/local/bin/chromium",
        "/snap/bin/chromium",
    ];
    for c in candidates {
        if std::path::Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    for bin in ["google-chrome", "chromium", "chromium-browser"] {
        if std::process::Command::new("which")
            .arg(bin)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(bin.to_string());
        }
    }
    None
}

fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to allocate CDP port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to inspect CDP port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

async fn probe_url_reachable(client: &reqwest::Client, url: &str) -> bool {
    match client.get(url).send().await {
        Ok(resp) => resp.status().as_u16() < 500,
        Err(_) => false,
    }
}

fn spawn_chrome_for_cdp(
    chrome_bin: &str,
    port: u16,
    profile_dir: &std::path::Path,
    width: u32,
    height: u32,
    viewer_url: &str,
) -> Result<Child, String> {
    let _ = std::fs::remove_dir_all(profile_dir);
    let _ = std::fs::create_dir_all(profile_dir);
    let mut args = vec![
        "--headless=new".to_string(),
        format!("--remote-debugging-port={port}"),
        format!("--user-data-dir={}", profile_dir.to_string_lossy()),
        format!("--window-size={width},{height}"),
        "--force-device-scale-factor=1".to_string(),
        "--hide-scrollbars".to_string(),
        "--autoplay-policy=no-user-gesture-required".to_string(),
        "--disable-background-timer-throttling".to_string(),
        "--disable-renderer-backgrounding".to_string(),
        "--disable-backgrounding-occluded-windows".to_string(),
        "--enable-webgl".to_string(),
        "--ignore-gpu-blocklist".to_string(),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-gpu-sandbox".to_string(),
        "--no-sandbox".to_string(),
    ];
    #[cfg(target_os = "linux")]
    {
        // Avoid /dev/shm 64MB crashes on Linux at 4K and prevent Chromium's network service
        // from hanging forever waiting on GNOME Keyring / D-Bus Secret Service in headless mode.
        args.push("--disable-dev-shm-usage".to_string());
        args.push("--password-store=basic".to_string());
        args.push("--use-mock-keychain".to_string());
        if std::path::Path::new("/dev/dri/renderD128").exists() {
            // Engage hardware GPU via ANGLE GL (matches Wayland streamer Chromium; avoids ANGLE
            // Vulkan crashes under `--ozone-platform=headless` that fall back to 170% CPU SwiftShader).
            args.push("--use-gl=angle".to_string());
            args.push("--use-angle=gl".to_string());
        } else {
            args.push("--enable-unsafe-swiftshader".to_string());
        }
    }
    args.push(viewer_url.to_string());

    let mut cmd = Command::new(chrome_bin);
    cmd.args(&args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        // Put Chrome (and any Debian shell wrapper + renderer/GPU children) into its own
        // process group so `kill -KILL -<pgid>` reaps the entire tree cleanly.
        cmd.process_group(0);
    }
    cmd.spawn()
        .map_err(|e| format!("failed to launch headless Chrome ({chrome_bin}): {e}"))
}

/// Launches a self-healing headless Chrome CDP screencast supervisor that pipes constant-FPS
/// JPEG frames into a single FFmpeg stdin (`-f image2pipe -vcodec mjpeg -i pipe:0`).
#[allow(clippy::too_many_arguments, dead_code)]
pub fn spawn_cdp_screencast(
    output_id: String,
    viewer_url: String,
    width: u32,
    height: u32,
    fps: u32,
    ffmpeg_stdin: ChildStdin,
    on_preview: Arc<dyn Fn(Vec<u8>) + Send + Sync>,
    on_slate_state: Arc<dyn Fn(bool) + Send + Sync>,
    on_log: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<CdpSessionHandle, String> {
    let standby_slate = Arc::new(standby_slate_for(width, height));
    let frame_store: SharedFrameStore = Arc::new(RwLock::new((standby_slate.clone(), 1)));
    on_slate_state(true);
    on_preview((*standby_slate).clone());

    let mut handle = spawn_shared_cdp_capture(
        output_id,
        viewer_url,
        width,
        height,
        fps,
        frame_store.clone(),
        on_preview,
        on_slate_state,
        on_log,
    )?;
    let (pacer_stop, pacer_task) = spawn_frame_pacer(frame_store, fps, ffmpeg_stdin);
    handle.pacer_stop = Some(pacer_stop);
    handle.pacer_task = Some(pacer_task);
    Ok(handle)
}

/// Launches a self-healing headless Chrome CDP screencast supervisor that writes decoded JPEG
/// frames into a shared `SharedFrameStore` so multiple FFmpeg outputs (e.g. YouTube 4K + Twitch
/// 1080p) can share one Chromium instance per layout variant.
#[allow(clippy::too_many_arguments)]
pub fn spawn_shared_cdp_capture(
    source_id: String,
    viewer_url: String,
    width: u32,
    height: u32,
    fps: u32,
    frame_store: SharedFrameStore,
    on_preview: Arc<dyn Fn(Vec<u8>) + Send + Sync>,
    on_slate_state: Arc<dyn Fn(bool) + Send + Sync>,
    on_log: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<CdpSessionHandle, String> {
    let chrome_bin = find_chrome_binary().ok_or_else(|| {
        "Google Chrome or Chromium not found (install Chrome or switch Capture Source to Fake)"
            .to_string()
    })?;
    let profile_dir = std::env::temp_dir().join(format!(
        "livemap-cdp-{}-{}",
        source_id,
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    let standby_slate = Arc::new(standby_slate_for(width, height));

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let chrome_child: Arc<tokio::sync::Mutex<Option<Child>>> =
        Arc::new(tokio::sync::Mutex::new(None));

    let child_holder = chrome_child.clone();
    let prof_for_task = profile_dir.clone();

    let task = tokio::spawn(async move {
        let probe_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(2))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let mut logged_waiting = false;

        // 2. Self-healing Chrome CDP reconnect loop
        loop {
            if *shutdown_rx.borrow() {
                break;
            }

            // Show standby slate while viewer/coordinator is unreachable
            if !probe_url_reachable(&probe_client, &viewer_url).await {
                {
                    let mut g = frame_store.write();
                    g.0 = standby_slate.clone();
                    g.1 = g.1.wrapping_add(1);
                }
                on_slate_state(true);
                on_preview((*standby_slate).clone());
                if !logged_waiting {
                    on_log(format!(
                        "[cdp] Viewer unreachable ({viewer_url}); showing standby slate until back online"
                    ));
                    logged_waiting = true;
                }
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => continue,
                }
            }
            logged_waiting = false;

            let port = match pick_free_port() {
                Ok(p) => p,
                Err(e) => {
                    on_log(format!("[cdp] {e}"));
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };

            let child = match spawn_chrome_for_cdp(
                &chrome_bin,
                port,
                &prof_for_task,
                width,
                height,
                &viewer_url,
            ) {
                Ok(c) => c,
                Err(e) => {
                    on_log(format!("[cdp] {e}"));
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };
            *child_holder.lock().await = Some(child);
            on_log(format!(
                "[cdp] Launched headless Chrome on port {port} ({width}x{height} @ {fps}fps)"
            ));

            let ws_url = match wait_for_cdp_ws_url(port, &mut shutdown_rx).await {
                Ok(u) => u,
                Err(err) => {
                    if let Some(mut c) = child_holder.lock().await.take() {
                        kill_chrome_process_group(&mut c).await;
                    }
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    on_log(format!("[cdp] {err}; falling back to standby slate"));
                    {
                        let mut g = frame_store.write();
                        g.0 = standby_slate.clone();
                        g.1 = g.1.wrapping_add(1);
                    }
                    on_slate_state(true);
                    on_preview((*standby_slate).clone());
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };

            let (ws_stream, _) = match tokio_tungstenite::connect_async(&ws_url).await {
                Ok(s) => s,
                Err(err) => {
                    if let Some(mut c) = child_holder.lock().await.take() {
                        kill_chrome_process_group(&mut c).await;
                    }
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    on_log(format!("[cdp] WebSocket connect failed: {err}"));
                    {
                        let mut g = frame_store.write();
                        g.0 = standby_slate.clone();
                        g.1 = g.1.wrapping_add(1);
                    }
                    on_slate_state(true);
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };
            let (mut ws_write, mut ws_read) = ws_stream.split();

            let is_4k = width.max(height) > 1920;
            // Headless Chromium's compositor ticks at 60 Hz: capture every 2nd frame for true
            // 30 unique frames/sec at both 1080p and 4K (shared Chromium + VA-API has plenty of
            // headroom, and true 30fps avoids duplicate-frame stalls in CBR rate control).
            let every_nth_frame = if fps <= 30 { 2 } else { 1 };
            let setup_cmds = [
                serde_json::json!({ "id": 1, "method": "Page.enable" }),
                serde_json::json!({
                    "id": 2,
                    "method": "Emulation.setDeviceMetricsOverride",
                    "params": {
                        "width": width,
                        "height": height,
                        "deviceScaleFactor": 1,
                        "mobile": false
                    }
                }),
                serde_json::json!({
                    "id": 3,
                    "method": "Page.startScreencast",
                    "params": {
                        "format": "jpeg",
                        "quality": if is_4k { 65 } else { 72 },
                        "maxWidth": width,
                        "maxHeight": height,
                        "everyNthFrame": every_nth_frame
                    }
                }),
            ];
            let mut setup_ok = true;
            for cmd in setup_cmds {
                if ws_write
                    .send(Message::Text(cmd.to_string().into()))
                    .await
                    .is_err()
                {
                    setup_ok = false;
                    break;
                }
            }
            if !setup_ok {
                on_log("[cdp] Failed sending screencast setup command".to_string());
                {
                    let mut g = frame_store.write();
                    g.0 = standby_slate.clone();
                    g.1 = g.1.wrapping_add(1);
                }
                on_slate_state(true);
                if let Some(mut c) = child_holder.lock().await.take() {
                    kill_chrome_process_group(&mut c).await;
                }
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                continue;
            }
            on_log("[cdp] Screencast active; piping live frames into FFmpeg".to_string());

            let mut ack_id: u64 = 100;
            let mut last_preview_at = std::time::Instant::now()
                .checked_sub(std::time::Duration::from_secs(10))
                .unwrap_or_else(std::time::Instant::now);
            let mut in_slate = true;
            let mut live_frame_count: u64 = 0;
            let mut health_tick = tokio::time::interval(std::time::Duration::from_secs(4));
            health_tick.tick().await;
            let mut unreachable_strikes: u8 = 0;

            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    _ = health_tick.tick() => {
                        // Detect coordinator/viewer restart so we swap cleanly to the standby slate
                        if !probe_url_reachable(&probe_client, &viewer_url).await {
                            unreachable_strikes = unreachable_strikes.saturating_add(1);
                            if unreachable_strikes >= 2 {
                                on_log("[cdp] Viewer host went offline; switching to standby slate".to_string());
                                break;
                            }
                        } else {
                            unreachable_strikes = 0;
                        }
                    }
                    msg = ws_read.next() => {
                        match msg {
                            Some(Ok(Message::Text(txt))) => {
                                if let Ok(val) = serde_json::from_str::<Value>(&txt)
                                    && val.get("method").and_then(|m| m.as_str()) == Some("Page.screencastFrame")
                                    && let Some(params) = val.get("params")
                                {
                                    if let Some(sid) = params.get("sessionId").and_then(|s| s.as_i64()) {
                                        ack_id += 1;
                                        let ack = serde_json::json!({
                                            "id": ack_id,
                                            "method": "Page.screencastFrameAck",
                                            "params": { "sessionId": sid }
                                        });
                                        if ws_write.send(Message::Text(ack.to_string().into())).await.is_err() {
                                            break;
                                        }
                                    }
                                    if let Some(b64) = params.get("data").and_then(|d| d.as_str())
                                        && let Some(jpeg) = decode_base64(b64)
                                    {
                                        live_frame_count = live_frame_count.wrapping_add(1);
                                        if in_slate || live_frame_count.is_multiple_of(30) {
                                            in_slate = false;
                                            on_slate_state(false);
                                        }
                                        if last_preview_at.elapsed() >= std::time::Duration::from_millis(900) {
                                            last_preview_at = std::time::Instant::now();
                                            on_preview(jpeg.clone());
                                        }
                                        {
                                            let mut g = frame_store.write();
                                            g.0 = Arc::new(jpeg);
                                            g.1 = g.1.wrapping_add(1);
                                        }
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => {
                                on_log("[cdp] Chrome CDP disconnected; switching to standby slate".to_string());
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }

            if let Some(mut c) = child_holder.lock().await.take() {
                kill_chrome_process_group(&mut c).await;
            }
            if *shutdown_rx.borrow() {
                break;
            }
            // Swap back to standby slate immediately while Chrome restarts / waits for viewer
            {
                let mut g = frame_store.write();
                g.0 = standby_slate.clone();
                g.1 = g.1.wrapping_add(1);
            }
            on_slate_state(true);
            on_preview((*standby_slate).clone());
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
    });

    Ok(CdpSessionHandle {
        shutdown_tx,
        pacer_stop: None,
        pacer_task: None,
        chrome_child,
        profile_dir,
        task,
    })
}

async fn wait_for_cdp_ws_url(
    port: u16,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| format!("HTTP client init failed: {e}"))?;
    let list_url = format!("http://127.0.0.1:{port}/json/list");

    for _ in 0..50 {
        if *shutdown_rx.borrow() {
            return Err("Cancelled while waiting for Chrome CDP".to_string());
        }
        if let Ok(resp) = client.get(&list_url).send().await
            && let Ok(targets) = resp.json::<Vec<Value>>().await
        {
            for target in targets {
                let is_page = target.get("type").and_then(|v| v.as_str()) == Some("page");
                if is_page
                    && let Some(ws) = target.get("webSocketDebuggerUrl").and_then(|v| v.as_str())
                {
                    return Ok(ws.to_string());
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(160)).await;
    }

    Err(format!(
        "Timed out waiting for headless Chrome DevTools on port {port}"
    ))
}

/// Captures a single JPEG screenshot of `viewer_url` at `width x height` via CDP,
/// waiting until `window.__livemapMapReady === true` (earth-relief.png + country-ids.png
/// uploaded and rendered to the WebGL2 map FBO) before capturing.
#[allow(dead_code)]
pub async fn capture_single_screenshot(
    viewer_url: &str,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let chrome_bin =
        find_chrome_binary().ok_or_else(|| "Google Chrome or Chromium not found".to_string())?;
    let port = pick_free_port()?;
    let profile_dir = std::env::temp_dir().join(format!("livemap-shot-{}", uuid::Uuid::new_v4()));
    let mut child =
        spawn_chrome_for_cdp(&chrome_bin, port, &profile_dir, width, height, viewer_url)?;
    let mut guard = ChromeGroupGuard {
        pid: child.id(),
        profile_dir: profile_dir.clone(),
    };

    let (_tx, mut rx) = watch::channel(false);
    let result = tokio::time::timeout(std::time::Duration::from_secs(12), async {
        let ws_url = wait_for_cdp_ws_url(port, &mut rx).await?;
        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .map_err(|e| format!("CDP WebSocket connect failed: {e}"))?;
        let (mut ws_write, mut ws_read) = ws_stream.split();

        let setup = [
            serde_json::json!({ "id": 1, "method": "Page.enable" }),
            serde_json::json!({ "id": 2, "method": "Runtime.enable" }),
            serde_json::json!({
                "id": 3,
                "method": "Emulation.setDeviceMetricsOverride",
                "params": {
                    "width": width,
                    "height": height,
                    "deviceScaleFactor": 1,
                    "mobile": false
                }
            }),
        ];
        for cmd in setup {
            ws_write
                .send(Message::Text(cmd.to_string().into()))
                .await
                .map_err(|e| format!("CDP setup send failed: {e}"))?;
        }

        // Poll until earth-relief.png + country-ids.png have finished decoding & rendering
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
        let mut eval_id: u64 = 10;
        while std::time::Instant::now() < deadline {
            eval_id += 1;
            let eval_cmd = serde_json::json!({
                "id": eval_id,
                "method": "Runtime.evaluate",
                "params": {
                    "expression": "Boolean(window.__livemapMapReady)",
                    "returnByValue": true
                }
            });
            if ws_write
                .send(Message::Text(eval_cmd.to_string().into()))
                .await
                .is_err()
            {
                break;
            }
            let mut ready = false;
            let wait_until = tokio::time::Instant::now() + std::time::Duration::from_millis(500);
            while let Ok(Some(Ok(Message::Text(txt)))) =
                tokio::time::timeout_at(wait_until, ws_read.next()).await
            {
                if let Ok(val) = serde_json::from_str::<Value>(&txt)
                    && val.get("id").and_then(|v| v.as_u64()) == Some(eval_id)
                {
                    ready = val
                        .pointer("/result/result/value")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    break;
                }
            }
            if ready {
                tokio::time::sleep(std::time::Duration::from_millis(220)).await;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(140)).await;
        }

        let shot_id: u64 = 9999;
        let shot_cmd = serde_json::json!({
            "id": shot_id,
            "method": "Page.captureScreenshot",
            "params": { "format": "jpeg", "quality": 86 }
        });
        ws_write
            .send(Message::Text(shot_cmd.to_string().into()))
            .await
            .map_err(|e| format!("CDP captureScreenshot send failed: {e}"))?;

        while let Some(msg) = ws_read.next().await {
            if let Ok(Message::Text(txt)) = msg
                && let Ok(val) = serde_json::from_str::<Value>(&txt)
                && val.get("id").and_then(|v| v.as_u64()) == Some(shot_id)
            {
                let b64 = val
                    .pointer("/result/data")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "CDP captureScreenshot returned no image data".to_string())?;
                return decode_base64(b64)
                    .ok_or_else(|| "Failed decoding CDP screenshot base64".to_string());
            }
        }
        Err("CDP WebSocket closed before screenshot completed".to_string())
    })
    .await;

    kill_chrome_process_group(&mut child).await;
    guard.pid = None;
    let _ = std::fs::remove_dir_all(&profile_dir);
    drop(guard);

    match result {
        Ok(inner) => inner,
        Err(_) => Err("Timed out capturing headless viewer screenshot".to_string()),
    }
}

/// Records the hosted viewer's `?mode=timelapse` replay at `width x height` @ 30fps via
/// headless Chrome CDP into a standalone H.264/AAC MP4 (with optional soundtrack MP3).
#[allow(clippy::too_many_arguments, dead_code)]
pub async fn record_timelapse_mp4(
    viewer_url: &str,
    out_mp4: &std::path::Path,
    audio_track: Option<&std::path::Path>,
    width: u32,
    height: u32,
    duration_sec: u32,
    on_progress: Arc<dyn Fn(u32, String) + Send + Sync>,
) -> Result<u64, String> {
    let chrome_bin =
        find_chrome_binary().ok_or_else(|| "Google Chrome or Chromium not found".to_string())?;
    let port = pick_free_port()?;
    let profile_dir =
        std::env::temp_dir().join(format!("livemap-timelapse-{}", uuid::Uuid::new_v4()));
    let fps: u32 = 30;

    on_progress(
        5,
        "Launching headless Chromium for timelapse...".to_string(),
    );
    let mut child =
        spawn_chrome_for_cdp(&chrome_bin, port, &profile_dir, width, height, viewer_url)?;
    let mut guard = ChromeGroupGuard {
        pid: child.id(),
        profile_dir: profile_dir.clone(),
    };

    let (_tx, mut rx) = watch::channel(false);
    let run_res: Result<u64, String> = async {
        let ws_url = wait_for_cdp_ws_url(port, &mut rx).await?;
        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .map_err(|e| format!("CDP WebSocket connect failed: {e}"))?;
        let (mut ws_write, mut ws_read) = ws_stream.split();

        let setup = [
            serde_json::json!({ "id": 1, "method": "Page.enable" }),
            serde_json::json!({ "id": 2, "method": "Runtime.enable" }),
            serde_json::json!({
                "id": 3,
                "method": "Emulation.setDeviceMetricsOverride",
                "params": {
                    "width": width,
                    "height": height,
                    "deviceScaleFactor": 1,
                    "mobile": false
                }
            }),
        ];
        for cmd in setup {
            ws_write
                .send(Message::Text(cmd.to_string().into()))
                .await
                .map_err(|e| format!("CDP setup send failed: {e}"))?;
        }

        on_progress(10, "Loading collector history & WebGL assets...".to_string());
        let load_deadline = std::time::Instant::now() + std::time::Duration::from_secs(90);
        let mut eval_id: u64 = 10;
        let mut last_state_dbg = "null".to_string();
        let total_frames: u64;
        loop {
            if std::time::Instant::now() >= load_deadline {
                return Err(format!(
                    "Timed out waiting for timelapse history to load (last state: {last_state_dbg})"
                ));
            }
            eval_id += 1;
            let cmd = serde_json::json!({
                "id": eval_id,
                "method": "Runtime.evaluate",
                "params": {
                    "expression": "JSON.stringify(window.__livemapTimelapse || null)",
                    "returnByValue": true
                }
            });
            ws_write
                .send(Message::Text(cmd.to_string().into()))
                .await
                .map_err(|e| format!("CDP evaluate failed: {e}"))?;

            let wait_until = tokio::time::Instant::now() + std::time::Duration::from_millis(800);
            let mut state_val: Option<Value> = None;
            while let Ok(Some(Ok(Message::Text(txt)))) =
                tokio::time::timeout_at(wait_until, ws_read.next()).await
            {
                if let Ok(val) = serde_json::from_str::<Value>(&txt)
                    && val.get("id").and_then(|v| v.as_u64()) == Some(eval_id)
                {
                    if let Some(s) = val.pointer("/result/result/value").and_then(|v| v.as_str()) {
                        last_state_dbg = s.to_string();
                        state_val = serde_json::from_str::<Value>(s).ok();
                    }
                    break;
                }
            }
            if let Some(st) = state_val {
                if let Some(err) = st.get("error").and_then(|v| v.as_str())
                    && !err.is_empty()
                {
                    return Err(format!("Timelapse viewer error: {err}"));
                }
                let loading = st.get("loading").and_then(|v| v.as_bool()).unwrap_or(true);
                let ready = st.get("ready").and_then(|v| v.as_bool()).unwrap_or(false);
                let frames = st.get("frames").and_then(|v| v.as_u64()).unwrap_or(0);
                if !loading && frames == 0 {
                    return Err(
                        "Collector has no recorded activity history frames yet (wait ~1 minute)"
                            .to_string(),
                    );
                }
                if ready {
                    total_frames = frames;
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }

        // Grab an initial crisp screenshot so FFmpeg receives a valid frame immediately
        let init_shot_id: u64 = 500;
        ws_write
            .send(Message::Text(
                serde_json::json!({
                    "id": init_shot_id,
                    "method": "Page.captureScreenshot",
                    "params": { "format": "jpeg", "quality": 88 }
                })
                .to_string()
                .into(),
            ))
            .await
            .map_err(|e| format!("Initial timelapse frame failed: {e}"))?;
        let mut initial_jpeg = standby_slate_for(width, height);
        let init_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
        while let Ok(Some(Ok(Message::Text(txt)))) =
            tokio::time::timeout_at(init_deadline, ws_read.next()).await
        {
            if let Ok(val) = serde_json::from_str::<Value>(&txt)
                && val.get("id").and_then(|v| v.as_u64()) == Some(init_shot_id)
            {
                if let Some(b64) = val.pointer("/result/data").and_then(|v| v.as_str())
                    && let Some(bytes) = decode_base64(b64)
                {
                    initial_jpeg = bytes;
                }
                break;
            }
        }

        let frame_store: SharedFrameStore = Arc::new(RwLock::new((Arc::new(initial_jpeg), 1)));

        if let Some(parent) = out_mp4.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let mut ff_args: Vec<String> = vec![
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-y".into(),
            "-framerate".into(),
            fps.to_string(),
            "-thread_type".into(),
            "frame".into(),
            "-threads".into(),
            "4".into(),
            "-f".into(),
            "image2pipe".into(),
            "-vcodec".into(),
            "mjpeg".into(),
            "-i".into(),
            "pipe:0".into(),
        ];
        if let Some(track) = audio_track {
            ff_args.extend(["-i".into(), track.to_string_lossy().to_string()]);
        }
        ff_args.extend([
            "-vf".into(),
            format!(
                "setpts=PTS-STARTPTS,scale={width}:{height}:flags=fast_bilinear:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
            ),
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "fast".into(),
            "-crf".into(),
            "19".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-r".into(),
            fps.to_string(),
        ]);
        if audio_track.is_some() {
            let fade_out_start = duration_sec.saturating_sub(3).max(1);
            ff_args.extend([
                "-af".into(),
                format!("afade=t=in:st=0:d=1.5,afade=t=out:st={fade_out_start}:d=2.5"),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "192k".into(),
                "-shortest".into(),
            ]);
        }
        ff_args.extend([
            "-movflags".into(),
            "+faststart".into(),
            out_mp4.to_string_lossy().to_string(),
        ]);

        let mut ff_child = Command::new("ffmpeg")
            .args(&ff_args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Failed to spawn ffmpeg for timelapse: {e}"))?;
        let ff_stdin = ff_child
            .stdin
            .take()
            .ok_or_else(|| "FFmpeg stdin unavailable".to_string())?;

        ws_write
            .send(Message::Text(
                serde_json::json!({
                    "id": 600,
                    "method": "Page.startScreencast",
                    "params": {
                        "format": "jpeg",
                        "quality": 88,
                        "maxWidth": width,
                        "maxHeight": height,
                        "everyNthFrame": 2
                    }
                })
                .to_string()
                .into(),
            ))
            .await
            .map_err(|e| format!("CDP startScreencast failed: {e}"))?;

        let (pacer_stop, pacer_task) = spawn_frame_pacer(frame_store.clone(), fps, ff_stdin);
        let rec_started = std::time::Instant::now();
        let max_rec = std::time::Duration::from_secs(duration_sec as u64 + 6);
        let mut status_tick = tokio::time::interval(std::time::Duration::from_secs(1));
        status_tick.tick().await;
        let mut ack_id: u64 = 2000;
        let mut done_since: Option<std::time::Instant> = None;

        on_progress(
            14,
            format!("Recording timelapse ({total_frames} history frames, {duration_sec}s)..."),
        );

        loop {
            if rec_started.elapsed() >= max_rec {
                break;
            }
            if let Some(t_done) = done_since
                && t_done.elapsed() >= std::time::Duration::from_millis(1400)
            {
                break;
            }
            tokio::select! {
                _ = status_tick.tick() => {
                    eval_id += 1;
                    let cmd = serde_json::json!({
                        "id": eval_id,
                        "method": "Runtime.evaluate",
                        "params": {
                            "expression": "JSON.stringify(window.__livemapTimelapse || null)",
                            "returnByValue": true
                        }
                    });
                    if ws_write.send(Message::Text(cmd.to_string().into())).await.is_err() {
                        break;
                    }
                    let elapsed = rec_started.elapsed().as_secs();
                    let pct = 14 + ((elapsed.min(duration_sec as u64) * 72) / duration_sec.max(1) as u64) as u32;
                    on_progress(pct.min(86), format!("Recording timelapse ({elapsed}s / {duration_sec}s)..."));
                }
                msg = ws_read.next() => {
                    match msg {
                        Some(Ok(Message::Text(txt))) => {
                            if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                                if val.get("method").and_then(|m| m.as_str()) == Some("Page.screencastFrame")
                                    && let Some(params) = val.get("params")
                                {
                                    if let Some(sid) = params.get("sessionId").and_then(|s| s.as_i64()) {
                                        ack_id += 1;
                                        let ack = serde_json::json!({
                                            "id": ack_id,
                                            "method": "Page.screencastFrameAck",
                                            "params": { "sessionId": sid }
                                        });
                                        let _ = ws_write.send(Message::Text(ack.to_string().into())).await;
                                    }
                                    if let Some(b64) = params.get("data").and_then(|d| d.as_str())
                                        && let Some(jpeg) = decode_base64(b64)
                                    {
                                        let mut g = frame_store.write();
                                        g.0 = Arc::new(jpeg);
                                        g.1 = g.1.wrapping_add(1);
                                    }
                                } else if val.get("id").and_then(|v| v.as_u64()) == Some(eval_id)
                                    && let Some(s) = val.pointer("/result/result/value").and_then(|v| v.as_str())
                                    && let Ok(st) = serde_json::from_str::<Value>(s)
                                    && st.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
                                    && done_since.is_none()
                                {
                                    done_since = Some(std::time::Instant::now());
                                }
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        _ => {}
                    }
                }
            }
        }

        // Stop pacer cleanly so FFmpeg receives EOF on stdin and finalizes the MP4 moov atom
        let _ = pacer_stop.send(true);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), pacer_task).await;

        on_progress(88, "Finalizing MP4 encoding...".to_string());
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(45),
            ff_child.wait_with_output(),
        )
        .await
        .map_err(|_| "Timed out waiting for FFmpeg to finalize MP4".to_string())?
        .map_err(|e| format!("FFmpeg wait failed: {e}"))?;

        if !output.status.success() {
            let err_txt = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "FFmpeg failed ({}): {}",
                output.status,
                err_txt.trim().chars().take(240).collect::<String>()
            ));
        }
        let meta = std::fs::metadata(out_mp4)
            .map_err(|e| format!("Rendered MP4 missing after encode: {e}"))?;
        if meta.len() < 32_768 {
            return Err("Rendered MP4 is unexpectedly empty".to_string());
        }
        Ok(meta.len())
    }
    .await;

    kill_chrome_process_group(&mut child).await;
    guard.pid = None;
    let _ = std::fs::remove_dir_all(&profile_dir);
    drop(guard);
    run_res
}

/// Minimal standard Base64 decoder (RFC 4648) for CDP JPEG frames.
pub fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for &b in bytes {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_standard_base64_frames() {
        assert_eq!(
            decode_base64("SGVsbG8=").as_deref(),
            Some(b"Hello".as_slice())
        );
        assert_eq!(decode_base64("YWJj").as_deref(), Some(b"abc".as_slice()));
        assert!(!standby_slate_for(1920, 1080).is_empty());
        assert!(!standby_slate_for(1080, 1920).is_empty());
    }
}
