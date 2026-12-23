use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex as AsyncMutex, watch};

/// Returns `true` when headless Wayland DMA-BUF capture is requested via the dashboard
/// Capture Engine setting (`wayland-dmabuf`) or `LIVEMAP_CAPTURE_BACKEND=wayland`, and the
/// Linux host has `sway`, `wf-recorder`, Chromium, and a VA-API render node.
pub fn is_available(vaapi_dev: Option<&str>, capture_engine: &str) -> bool {
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (vaapi_dev, capture_engine);
        false
    }
    #[cfg(target_os = "linux")]
    {
        let requested_by_engine = capture_engine.eq_ignore_ascii_case("wayland-dmabuf")
            || capture_engine.eq_ignore_ascii_case("wayland");
        let requested_by_env = std::env::var("LIVEMAP_CAPTURE_BACKEND")
            .ok()
            .is_some_and(|v| v.eq_ignore_ascii_case("wayland"));
        if !requested_by_engine && !requested_by_env {
            return false;
        }
        let Some(dev) = vaapi_dev else {
            return false;
        };
        if !Path::new(dev).exists() {
            return false;
        }
        has_binary("sway")
            && has_binary("wf-recorder")
            && crate::cdp_capture::find_chrome_binary().is_some()
    }
}

#[cfg(target_os = "linux")]
fn has_binary(name: &str) -> bool {
    std::process::Command::new("which")
        .arg(name)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(not(target_os = "linux"))]
#[allow(dead_code)]
fn has_binary(_name: &str) -> bool {
    false
}

pub(crate) async fn kill_process_group(child: &mut Child) {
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

pub struct WaylandSessionHandle {
    pub runtime_dir: PathBuf,
    pub flv: Arc<crate::flv_fanout::FlvBroadcaster>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_kbps: u32,
    shutdown_tx: watch::Sender<bool>,
    sway_child: Arc<AsyncMutex<Option<Child>>>,
    chrome_child: Arc<AsyncMutex<Option<Child>>>,
    supervisor_task: tokio::task::JoinHandle<()>,
    preview_task: tokio::task::JoinHandle<()>,
}

impl WaylandSessionHandle {
    pub async fn stop(self) {
        let _ = self.shutdown_tx.send(true);
        self.preview_task.abort();
        self.flv.stop().await;
        if let Some(mut c) = self.chrome_child.lock().await.take() {
            kill_process_group(&mut c).await;
        }
        if let Some(mut s) = self.sway_child.lock().await.take() {
            kill_process_group(&mut s).await;
        }
        self.supervisor_task.abort();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), self.supervisor_task).await;
        let _ = std::fs::remove_dir_all(&self.runtime_dir);
    }
}

fn spawn_sway(runtime_dir: &Path, conf_path: &Path, vaapi_dev: &str) -> Result<Child, String> {
    let mut cmd = Command::new("sway");
    cmd.arg("-c")
        .arg(conf_path)
        .env("XDG_RUNTIME_DIR", runtime_dir)
        .env("WLR_BACKENDS", "headless")
        .env("WLR_LIBINPUT_NO_DEVICES", "1")
        .env("WLR_NO_HARDWARE_CURSORS", "1")
        .env("WLR_RENDER_DRM_DEVICE", vaapi_dev)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.spawn()
        .map_err(|e| format!("failed to launch headless sway: {e}"))
}

fn spawn_wayland_chromium(
    chrome_bin: &str,
    runtime_dir: &Path,
    wayland_display: &str,
    profile_dir: &Path,
    viewer_url: &str,
) -> Result<Child, String> {
    let _ = std::fs::remove_dir_all(profile_dir);
    let _ = std::fs::create_dir_all(profile_dir);
    let args = [
        "--ozone-platform=wayland".to_string(),
        "--enable-features=UseOzonePlatform".to_string(),
        "--use-gl=angle".to_string(),
        "--use-angle=gl".to_string(),
        "--ignore-gpu-blocklist".to_string(),
        "--enable-webgl".to_string(),
        "--kiosk".to_string(),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-dev-shm-usage".to_string(),
        "--password-store=basic".to_string(),
        "--use-mock-keychain".to_string(),
        "--autoplay-policy=no-user-gesture-required".to_string(),
        "--disable-background-timer-throttling".to_string(),
        "--disable-renderer-backgrounding".to_string(),
        "--disable-backgrounding-occluded-windows".to_string(),
        "--hide-scrollbars".to_string(),
        "--force-device-scale-factor=1".to_string(),
        "--no-sandbox".to_string(),
        "--disable-gpu-sandbox".to_string(),
        format!("--user-data-dir={}", profile_dir.to_string_lossy()),
        viewer_url.to_string(),
    ];

    let mut cmd = Command::new(chrome_bin);
    cmd.args(&args)
        .env("XDG_RUNTIME_DIR", runtime_dir)
        .env("WAYLAND_DISPLAY", wayland_display)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.spawn()
        .map_err(|e| format!("failed to launch Wayland Chromium ({chrome_bin}): {e}"))
}

/// Starts a headless `sway` Wayland compositor with a virtual GPU output `HEADLESS-1` at
/// `width x height @ fps` and launches hardware-accelerated Wayland Chromium inside it.
/// Frames stay in GPU memory (DMA-BUF) with zero JPEG encoding in Chromium.
#[allow(clippy::too_many_arguments)]
pub async fn spawn_wayland_capture(
    variant: &str,
    viewer_url: String,
    width: u32,
    height: u32,
    fps: u32,
    bitrate_kbps: u32,
    vaapi_dev: String,
    in_slate: Arc<AtomicBool>,
    preview_last_viewed: Arc<AtomicI64>,
    on_preview: Arc<dyn Fn(Vec<u8>) + Send + Sync>,
    on_slate_state: Arc<dyn Fn(bool) + Send + Sync>,
    on_log: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<WaylandSessionHandle, String> {
    let chrome_bin = crate::cdp_capture::find_chrome_binary()
        .ok_or_else(|| "Chromium binary not found for Wayland DMA-BUF capture".to_string())?;
    let runtime_dir = std::env::temp_dir().join(format!(
        "livemap-wl-{}-{}-{}",
        variant,
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&runtime_dir)
        .map_err(|e| format!("failed creating Wayland runtime dir: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&runtime_dir, std::fs::Permissions::from_mode(0o700));
    }

    let conf_path = runtime_dir.join("sway.conf");
    let refresh_hz = fps.max(60);
    let sway_conf = format!(
        "default_border none\ndefault_floating_border none\nseat * hide_cursor 1\noutput HEADLESS-1 resolution {width}x{height}@{refresh_hz}Hz bg #03060c solid_color\n"
    );
    std::fs::write(&conf_path, sway_conf).map_err(|e| format!("failed writing sway.conf: {e}"))?;

    let mut sway = spawn_sway(&runtime_dir, &conf_path, &vaapi_dev)?;
    let wayland_display = "wayland-1".to_string();
    let sock_path = runtime_dir.join(&wayland_display);

    let mut ready = false;
    for _ in 0..40 {
        if sock_path.exists() {
            ready = true;
            break;
        }
        if let Ok(Some(status)) = sway.try_wait() {
            let _ = std::fs::remove_dir_all(&runtime_dir);
            return Err(format!("headless sway exited early ({status})"));
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
    if !ready {
        kill_process_group(&mut sway).await;
        let _ = std::fs::remove_dir_all(&runtime_dir);
        return Err("timed out waiting for headless sway Wayland socket".to_string());
    }

    let profile_dir = runtime_dir.join("profile");
    let effective_url = ensure_viewer_fps_param(&viewer_url, fps);
    let mut chrome = spawn_wayland_chromium(
        &chrome_bin,
        &runtime_dir,
        &wayland_display,
        &profile_dir,
        &effective_url,
    )?;

    let flv = match crate::flv_fanout::FlvBroadcaster::spawn(
        &runtime_dir,
        &wayland_display,
        "HEADLESS-1",
        &vaapi_dev,
        width,
        height,
        fps,
        bitrate_kbps,
    )
    .await
    {
        Ok(b) => Arc::new(b),
        Err(e) => {
            kill_process_group(&mut chrome).await;
            kill_process_group(&mut sway).await;
            let _ = std::fs::remove_dir_all(&runtime_dir);
            return Err(e);
        }
    };

    on_log(format!(
        "[wayland] Headless sway + Wayland Chromium (ANGLE/GL) + shared wf-recorder active ({width}x{height}@{refresh_hz}Hz -> {fps}fps {bitrate_kbps}k capture, zero-copy DMA-BUF on {vaapi_dev})"
    ));
    in_slate.store(false, Ordering::Relaxed);
    on_slate_state(false);

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let sway_child = Arc::new(AsyncMutex::new(Some(sway)));
    let chrome_child = Arc::new(AsyncMutex::new(Some(chrome)));

    // Self-healing supervisor: restarts Chromium if it ever exits unexpectedly
    let sup_sway = sway_child.clone();
    let sup_chrome = chrome_child.clone();
    let sup_rt = runtime_dir.clone();
    let sup_disp = wayland_display.clone();
    let sup_profile = profile_dir.clone();
    let sup_url = effective_url;
    let sup_log = on_log.clone();
    let sup_slate = on_slate_state.clone();
    let sup_in_slate = in_slate.clone();
    let supervisor_task = tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(3));
        tick.tick().await;
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => break,
                _ = tick.tick() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    let mut restart_chrome = false;
                    {
                        let mut guard = sup_chrome.lock().await;
                        if let Some(ref mut c) = *guard {
                            if let Ok(Some(st)) = c.try_wait() {
                                sup_log(format!("[wayland] Wayland Chromium exited ({st}); relaunching"));
                                restart_chrome = true;
                            }
                        } else {
                            restart_chrome = true;
                        }
                    }
                    if restart_chrome {
                        sup_in_slate.store(true, Ordering::Relaxed);
                        sup_slate(true);
                        match spawn_wayland_chromium(&chrome_bin, &sup_rt, &sup_disp, &sup_profile, &sup_url) {
                            Ok(new_c) => {
                                *sup_chrome.lock().await = Some(new_c);
                                sup_in_slate.store(false, Ordering::Relaxed);
                                sup_slate(false);
                            }
                            Err(e) => {
                                sup_log(format!("[wayland] Chromium relaunch failed: {e}"));
                            }
                        }
                    } else if sup_in_slate.load(Ordering::Relaxed) {
                        sup_in_slate.store(false, Ordering::Relaxed);
                        sup_slate(false);
                    }
                    // Also check if sway died
                    let sway_dead = {
                        let mut g = sup_sway.lock().await;
                        g.as_mut().and_then(|s| s.try_wait().ok().flatten()).is_some()
                    };
                    if sway_dead {
                        sup_log("[wayland] Headless sway exited unexpectedly".to_string());
                        break;
                    }
                }
            }
        }
    });

    // On-demand, low-resolution preview capture via `grim` -> JPEG.
    // Takes one warmup frame after startup, then only captures every 10s while a dashboard
    // client has actively requested `/preview.jpg` within the last 30s (0% overhead when idle).
    let mut prev_shutdown = shutdown_tx.subscribe();
    let prev_rt = runtime_dir.clone();
    let prev_disp = wayland_display.clone();
    let preview_scale = if width.max(height) > 1920 {
        "0.18"
    } else {
        "0.35"
    };
    let preview_task = tokio::spawn(async move {
        if !has_binary("grim") {
            return;
        }
        // Brief warmup so Chromium finishes painting initial map frame
        tokio::select! {
            _ = prev_shutdown.changed() => return,
            _ = tokio::time::sleep(std::time::Duration::from_secs(4)) => {}
        }
        if !*prev_shutdown.borrow()
            && let Some(jpg) =
                capture_grim_jpeg(&prev_rt, &prev_disp, "HEADLESS-1", preview_scale).await
        {
            on_preview(jpg);
        }
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await; // skip immediate tick right after warmup
        loop {
            tokio::select! {
                _ = prev_shutdown.changed() => break,
                _ = tick.tick() => {
                    if *prev_shutdown.borrow() {
                        break;
                    }
                    let last = preview_last_viewed.load(Ordering::Relaxed);
                    let now = chrono::Utc::now().timestamp();
                    if last == 0 || now.saturating_sub(last) > 30 {
                        continue;
                    }
                    if let Some(jpg) = capture_grim_jpeg(&prev_rt, &prev_disp, "HEADLESS-1", preview_scale).await {
                        on_preview(jpg);
                    }
                }
            }
        }
    });

    Ok(WaylandSessionHandle {
        runtime_dir,
        flv,
        width,
        height,
        fps,
        bitrate_kbps,
        shutdown_tx,
        sway_child,
        chrome_child,
        supervisor_task,
        preview_task,
    })
}

async fn capture_grim_jpeg(
    runtime_dir: &Path,
    wayland_display: &str,
    output_name: &str,
    scale: &str,
) -> Option<Vec<u8>> {
    // Prefer native JPEG output from `grim` so we avoid spawning an extra `ffmpeg` transcoder.
    if let Ok(Ok(jpg_out)) = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        Command::new("grim")
            .args([
                "-t",
                "jpeg",
                "-q",
                "75",
                "-o",
                output_name,
                "-s",
                scale,
                "-",
            ])
            .env("XDG_RUNTIME_DIR", runtime_dir)
            .env("WAYLAND_DISPLAY", wayland_display)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .output(),
    )
    .await
        && jpg_out.status.success()
        && jpg_out.stdout.len() > 2
        && jpg_out.stdout[0] == 0xFF
        && jpg_out.stdout[1] == 0xD8
    {
        return Some(jpg_out.stdout);
    }

    let png_out = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        Command::new("grim")
            .args(["-o", output_name, "-s", scale, "-"])
            .env("XDG_RUNTIME_DIR", runtime_dir)
            .env("WAYLAND_DISPLAY", wayland_display)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !png_out.status.success() || png_out.stdout.is_empty() {
        return None;
    }

    let mut ff = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "-i",
            "pipe:0",
            "-frames:v",
            "1",
            "-q:v",
            "6",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    if let Some(mut stdin) = ff.stdin.take() {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(&png_out.stdout).await;
        drop(stdin);
    }
    let out = tokio::time::timeout(std::time::Duration::from_secs(3), ff.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if out.status.success() && out.stdout.len() > 1000 {
        Some(out.stdout)
    } else {
        None
    }
}

/// Ensures the viewer URL specifies `fps=<refresh_hz>` so WebGL2 paints at the compositor
/// refresh rate and avoids phase-beat frame duplication against `wf-recorder -r <fps>`.
fn ensure_viewer_fps_param(url: &str, refresh_hz: u32) -> String {
    let has_fps = url
        .split_once('?')
        .map(|(_, q)| q.split('&').any(|kv| kv.starts_with("fps=")))
        .unwrap_or(false);
    if has_fps {
        return url.to_string();
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    format!("{url}{sep}fps={refresh_hz}")
}

/// Spawns `wf-recorder` capturing zero-copy DMA-BUF GPU frames from `HEADLESS-1`, scaling on GPU
/// via `scale_vaapi` with exact BT.709 TV-range color tagging, encoding via `h264_vaapi` CBR, and
/// streaming low-latency FLV into `video_fifo`.
#[allow(clippy::too_many_arguments)]
pub fn spawn_wf_recorder_encoder(
    runtime_dir: &Path,
    wayland_display: &str,
    output_name: &str,
    vaapi_dev: &str,
    width: u32,
    height: u32,
    fps: u32,
    bitrate_kbps: u32,
    video_fifo: &Path,
) -> Result<(Child, String), String> {
    let gop = fps * 2;
    let level = if width.max(height) > 1920 {
        "5.1"
    } else {
        "4.2"
    };
    let bitrate_bps = (bitrate_kbps as u64) * 1000;
    // Tight VBV buffer (~0.2s of bitrate, min 2 Mbit) plus qmin=20 keeps AMD VA-API IDR
    // keyframes under ~570 KB at 4K (~220 KB at 1080p) and prevents post-keyframe P-frame starvation.
    let bufsize_bps = (bitrate_bps / 5).max(2_000_000);
    let filter =
        format!("scale_vaapi=w={width}:h={height}:format=nv12:out_color_matrix=bt709:out_range=tv");

    let args = vec![
        "-o".to_string(),
        output_name.to_string(),
        "-d".to_string(),
        vaapi_dev.to_string(),
        "-c".to_string(),
        "h264_vaapi".to_string(),
        "-D".to_string(),
        "-r".to_string(),
        fps.to_string(),
        "-B".to_string(),
        fps.to_string(),
        "-b".to_string(),
        "0".to_string(),
        "-F".to_string(),
        filter,
        "-p".to_string(),
        "rc_mode=CBR".to_string(),
        "-p".to_string(),
        "profile=high".to_string(),
        "-p".to_string(),
        format!("level={level}"),
        "-p".to_string(),
        "aud=1".to_string(),
        "-p".to_string(),
        "async_depth=2".to_string(),
        "-p".to_string(),
        "bf=0".to_string(),
        "-p".to_string(),
        format!("g={gop}"),
        "-p".to_string(),
        format!("b={bitrate_bps}"),
        "-p".to_string(),
        format!("minrate={bitrate_bps}"),
        "-p".to_string(),
        format!("maxrate={bitrate_bps}"),
        "-p".to_string(),
        format!("bufsize={bufsize_bps}"),
        "-p".to_string(),
        "qmin=20".to_string(),
        "-p".to_string(),
        "color_range=tv".to_string(),
        "-p".to_string(),
        "colorspace=bt709".to_string(),
        "-p".to_string(),
        "color_primaries=bt709".to_string(),
        "-p".to_string(),
        "color_trc=bt709".to_string(),
        "-m".to_string(),
        "flv".to_string(),
        "-f".to_string(),
        video_fifo.to_string_lossy().to_string(),
    ];

    let cmd_str = format!("wf-recorder {}", args.join(" "));
    let mut cmd = Command::new("wf-recorder");
    cmd.args(&args)
        .env("XDG_RUNTIME_DIR", runtime_dir)
        .env("WAYLAND_DISPLAY", wayland_display)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch wf-recorder: {e}"))?;
    Ok((child, cmd_str))
}

#[cfg(test)]
mod tests {
    use super::ensure_viewer_fps_param;

    #[test]
    fn appends_fps_param_when_missing() {
        assert_eq!(
            ensure_viewer_fps_param("http://127.0.0.1:50052/viewer/?session=shared-standard", 60),
            "http://127.0.0.1:50052/viewer/?session=shared-standard&fps=60"
        );
        assert_eq!(
            ensure_viewer_fps_param("http://127.0.0.1:50052/viewer/", 60),
            "http://127.0.0.1:50052/viewer/?fps=60"
        );
    }

    #[test]
    fn preserves_existing_fps_param() {
        assert_eq!(
            ensure_viewer_fps_param(
                "http://127.0.0.1:50052/viewer/?session=shared-standard&fps=30",
                60
            ),
            "http://127.0.0.1:50052/viewer/?session=shared-standard&fps=30"
        );
    }
}
