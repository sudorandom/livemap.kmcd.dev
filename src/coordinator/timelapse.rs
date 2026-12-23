use crate::coordinator::cdp_capture;
use crate::coordinator::db::CoordinatorDb;
use crate::coordinator::oauth;
use chrono::Utc;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelapseScheduleConfig {
    pub enabled: bool,
    pub hour_utc: u8,
    pub auto_upload: bool,
    pub privacy: String, // "unlisted" | "public" | "private"
    pub hours: u32,
    pub duration_sec: u32,
}

impl Default for TimelapseScheduleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hour_utc: 0,
            auto_upload: false,
            privacy: "unlisted".to_string(),
            hours: 24,
            duration_sec: 45,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelapseJobStatus {
    pub state: String, // "idle" | "rendering" | "uploading" | "ready" | "error"
    pub progress_pct: u32,
    pub status_message: String,
    pub last_file_name: String,
    pub last_file_size_bytes: u64,
    pub last_rendered_at: i64,
    pub last_duration_sec: u32,
    pub last_hours: u32,
    pub last_youtube_url: String,
    pub last_error: String,
    pub dry_run: bool,
}

impl Default for TimelapseJobStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            progress_pct: 0,
            status_message: String::new(),
            last_file_name: String::new(),
            last_file_size_bytes: 0,
            last_rendered_at: 0,
            last_duration_sec: 45,
            last_hours: 24,
            last_youtube_url: String::new(),
            last_error: String::new(),
            dry_run: true,
        }
    }
}

pub struct TimelapseManager {
    db: CoordinatorDb,
    timelapse_dir: PathBuf,
    music_dir: PathBuf,
    local_viewer_base: String,
    collector_url: String,
    schedule: RwLock<TimelapseScheduleConfig>,
    status: RwLock<TimelapseJobStatus>,
    running: AtomicBool,
}

impl TimelapseManager {
    pub fn new(
        db: CoordinatorDb,
        timelapse_dir: PathBuf,
        music_dir: PathBuf,
        local_viewer_base: String,
        collector_url: String,
    ) -> Arc<Self> {
        let _ = std::fs::create_dir_all(&timelapse_dir);
        let schedule = db
            .get_setting_json::<TimelapseScheduleConfig>("timelapse_schedule")
            .unwrap_or_default();
        let mut status = db
            .get_setting_json::<TimelapseJobStatus>("timelapse_status")
            .unwrap_or_default();
        if status.state == "rendering" || status.state == "uploading" {
            if !status.last_file_name.is_empty()
                && timelapse_dir.join(&status.last_file_name).exists()
            {
                status.state = "ready".to_string();
                status.progress_pct = 100;
            } else {
                status.state = "idle".to_string();
                status.progress_pct = 0;
                status.status_message.clear();
            }
        }
        Arc::new(Self {
            db,
            timelapse_dir,
            music_dir,
            local_viewer_base,
            collector_url,
            schedule: RwLock::new(schedule),
            status: RwLock::new(status),
            running: AtomicBool::new(false),
        })
    }

    pub fn schedule(&self) -> TimelapseScheduleConfig {
        self.schedule.read().clone()
    }

    pub fn update_schedule(&self, mut cfg: TimelapseScheduleConfig) -> TimelapseScheduleConfig {
        cfg.hour_utc %= 24;
        cfg.hours = cfg.hours.clamp(1, 72);
        cfg.duration_sec = cfg.duration_sec.clamp(15, 180);
        cfg.privacy = match cfg.privacy.trim().to_ascii_lowercase().as_str() {
            "public" => "public".to_string(),
            "private" => "private".to_string(),
            _ => "unlisted".to_string(),
        };
        *self.schedule.write() = cfg.clone();
        let _ = self.db.set_setting_json("timelapse_schedule", &cfg);
        self.db.log_event(
            "upload",
            "info",
            "human",
            &format!(
                "Updated timelapse schedule (enabled={}, {:02}:00 UTC, auto_upload={}, privacy={}, {}h/{}s)",
                cfg.enabled, cfg.hour_utc, cfg.auto_upload, cfg.privacy, cfg.hours, cfg.duration_sec
            ),
            &serde_json::to_value(&cfg).unwrap_or_default(),
        );
        cfg
    }

    pub fn status(&self) -> TimelapseJobStatus {
        self.status.read().clone()
    }

    pub fn resolve_download_path(&self, requested_name: &str) -> Option<(PathBuf, String)> {
        let name = if requested_name == "latest.mp4" {
            self.status.read().last_file_name.clone()
        } else {
            requested_name.to_string()
        };
        if name.is_empty()
            || !name.ends_with(".mp4")
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            || name.contains("..")
        {
            return None;
        }
        let path = self.timelapse_dir.join(&name);
        if path.is_file() {
            Some((path, name))
        } else {
            None
        }
    }

    pub fn trigger(
        self: &Arc<Self>,
        dry_run: bool,
        hours: u32,
        duration_sec: u32,
        privacy: Option<String>,
        actor: &'static str,
    ) -> Result<String, String> {
        if self
            .running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("A timelapse render is already in progress".to_string());
        }

        let sched = self.schedule.read().clone();
        let eff_hours = if hours == 0 {
            sched.hours.max(1)
        } else {
            hours.clamp(1, 72)
        };
        let eff_dur = if duration_sec == 0 {
            sched.duration_sec.clamp(15, 180)
        } else {
            duration_sec.clamp(15, 180)
        };
        let eff_privacy = privacy
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| match s.to_ascii_lowercase().as_str() {
                "public" => "public".to_string(),
                "private" => "private".to_string(),
                _ => "unlisted".to_string(),
            })
            .unwrap_or_else(|| sched.privacy.clone());

        {
            let mut st = self.status.write();
            st.state = "rendering".to_string();
            st.progress_pct = 2;
            st.status_message =
                format!("Starting {eff_hours}h heatmap timelapse render ({eff_dur}s)...");
            st.last_error.clear();
            st.dry_run = dry_run;
        }

        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            mgr.run_job(dry_run, eff_hours, eff_dur, eff_privacy, actor)
                .await;
            mgr.running.store(false, Ordering::SeqCst);
        });

        let mode_lbl = if dry_run {
            "Test MP4 render"
        } else {
            "Timelapse render & YouTube upload"
        };
        Ok(format!(
            "{mode_lbl} started ({eff_hours}h window, {eff_dur}s video)"
        ))
    }

    async fn run_job(
        self: &Arc<Self>,
        dry_run: bool,
        hours: u32,
        duration_sec: u32,
        privacy: String,
        actor: &'static str,
    ) {
        let now = Utc::now();
        let date_str = now.format("%Y-%m-%d").to_string();
        let stamp = now.format("%Y-%m-%d-%H%M%S").to_string();
        let file_name = format!("livemap-timelapse-{stamp}.mp4");
        let out_mp4 = self.timelapse_dir.join(&file_name);

        // Target ~288 keyframes across the window (e.g. 5-min buckets for 24h) so the viewer's
        // C2 Cubic B-Spline interpolates smoothly without downloading 1,440 1-minute frames (~600 MB).
        let bucket_sec = ((hours * 3600) / 288).clamp(60, 1800);
        let viewer_url = format!(
            "{}/viewer/?endpoint={}&mode=timelapse&hours={hours}&bucket={bucket_sec}&duration={duration_sec}&loop=0&autoplay=1&legend=1",
            self.local_viewer_base.trim_end_matches('/'),
            self.collector_url.trim_end_matches('/'),
        );
        let audio_track = pick_music_track(&self.music_dir);

        let mgr_prog = Arc::clone(self);
        let on_progress = Arc::new(move |pct: u32, msg: String| {
            let mut st = mgr_prog.status.write();
            st.progress_pct = pct;
            st.status_message = msg;
        });

        match cdp_capture::record_timelapse_mp4(
            &viewer_url,
            &out_mp4,
            audio_track.as_deref(),
            1920,
            1080,
            duration_sec,
            on_progress,
        )
        .await
        {
            Ok(size_bytes) => {
                prune_old_timelapses(&self.timelapse_dir, 10);
                let mb = size_bytes as f64 / (1024.0 * 1024.0);
                let mut yt_url = String::new();
                let mut upload_err: Option<String> = None;

                if !dry_run {
                    {
                        let mut st = self.status.write();
                        st.state = "uploading".to_string();
                        st.progress_pct = 92;
                        st.status_message =
                            format!("Uploading {mb:.1} MB MP4 to YouTube ({privacy})...");
                        st.last_file_name = file_name.clone();
                        st.last_file_size_bytes = size_bytes;
                        st.last_rendered_at = Utc::now().timestamp();
                        st.last_duration_sec = duration_sec;
                        st.last_hours = hours;
                    }
                    let title = format!("Global Internet BGP Heatmap Timelapse ({date_str})");
                    let description = format!(
                        "{hours}-hour global BGP routing heatmap and outage timelapse for {date_str}.\n\n\
                         Watch live 24/7 in 4K: https://livemap.kmcd.dev/\n\
                         Subsea cables & IXPs: https://map.kmcd.dev/"
                    );
                    match upload_mp4_to_youtube(&self.db, &out_mp4, &title, &description, &privacy)
                        .await
                    {
                        Ok(url) => {
                            yt_url = url;
                        }
                        Err(e) => {
                            upload_err = Some(e);
                        }
                    }
                }

                let mut st = self.status.write();
                st.last_file_name = file_name.clone();
                st.last_file_size_bytes = size_bytes;
                st.last_rendered_at = Utc::now().timestamp();
                st.last_duration_sec = duration_sec;
                st.last_hours = hours;
                st.dry_run = dry_run;

                if let Some(err) = upload_err {
                    st.state = "error".to_string();
                    st.progress_pct = 100;
                    st.last_error = err.clone();
                    st.status_message = format!(
                        "Rendered {mb:.1} MB MP4 (downloadable), but YouTube upload failed"
                    );
                    let snapshot = st.clone();
                    drop(st);
                    let _ = self.db.set_setting_json("timelapse_status", &snapshot);
                    self.db.log_event(
                        "upload",
                        "error",
                        actor,
                        &format!(
                            "Timelapse rendered ({file_name}) but YouTube upload failed: {err}"
                        ),
                        &serde_json::json!({ "file": file_name, "bytes": size_bytes }),
                    );
                } else {
                    st.state = "ready".to_string();
                    st.progress_pct = 100;
                    st.last_error.clear();
                    st.last_youtube_url = yt_url.clone();
                    st.status_message = if yt_url.is_empty() {
                        format!("Ready to download: {mb:.1} MB MP4 ({duration_sec}s, 1080p)")
                    } else {
                        format!("Uploaded {mb:.1} MB MP4 to YouTube ({privacy})")
                    };
                    let snapshot = st.clone();
                    drop(st);
                    let _ = self.db.set_setting_json("timelapse_status", &snapshot);
                    self.db.log_event(
                        "upload",
                        "info",
                        actor,
                        &format!(
                            "Timelapse ready: {file_name} ({mb:.1} MB){}",
                            if yt_url.is_empty() {
                                String::new()
                            } else {
                                format!(" -> {yt_url}")
                            }
                        ),
                        &serde_json::json!({
                            "file": file_name,
                            "bytes": size_bytes,
                            "hours": hours,
                            "duration_sec": duration_sec,
                            "dry_run": dry_run,
                            "youtube_url": yt_url,
                        }),
                    );
                }
            }
            Err(err) => {
                let _ = std::fs::remove_file(&out_mp4);
                let mut st = self.status.write();
                st.state = "error".to_string();
                st.progress_pct = 0;
                st.last_error = err.clone();
                st.status_message = format!("Render failed: {err}");
                let snapshot = st.clone();
                drop(st);
                let _ = self.db.set_setting_json("timelapse_status", &snapshot);
                self.db.log_event(
                    "upload",
                    "error",
                    actor,
                    &format!("Timelapse render failed: {err}"),
                    &serde_json::json!({ "hours": hours, "dry_run": dry_run }),
                );
            }
        }
    }
}

fn pick_music_track(music_dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(music_dir).ok()?;
    let mut mp3s: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("mp3"))
                .unwrap_or(false)
        })
        .collect();
    mp3s.sort();
    if mp3s.is_empty() {
        return None;
    }
    let day = (Utc::now().timestamp() / 86_400).unsigned_abs() as usize;
    Some(mp3s[day % mp3s.len()].clone())
}

fn prune_old_timelapses(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("mp4"))
                .unwrap_or(false)
        })
        .filter_map(|p| {
            let mtime = std::fs::metadata(&p).ok()?.modified().ok()?;
            Some((mtime, p))
        })
        .collect();
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, old) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(old);
    }
}

async fn upload_mp4_to_youtube(
    db: &CoordinatorDb,
    video_path: &Path,
    title: &str,
    description: &str,
    privacy: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let token = oauth::get_valid_youtube_token(db, &client)
        .await
        .ok_or_else(|| "YouTube OAuth not connected (connect YouTube in Accounts)".to_string())?;
    let bytes = tokio::fs::read(video_path)
        .await
        .map_err(|e| format!("Failed to read rendered MP4: {e}"))?;
    let metadata = serde_json::json!({
        "snippet": {
            "title": title,
            "description": description,
            "tags": ["BGP", "internet map", "timelapse", "heatmap", "networking", "cybersecurity", "livemap"],
            "categoryId": "28",
        },
        "status": {
            "privacyStatus": privacy,
            "selfDeclaredMadeForKids": false,
        },
    });

    let init_resp = client
        .post("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status")
        .bearer_auth(&token)
        .header("X-Upload-Content-Length", bytes.len().to_string())
        .header("X-Upload-Content-Type", "video/mp4")
        .json(&metadata)
        .send()
        .await
        .map_err(|e| format!("YouTube upload init failed: {e}"))?;
    if !init_resp.status().is_success() {
        let status = init_resp.status();
        let body = init_resp.text().await.unwrap_or_default();
        return Err(format!(
            "YouTube upload init HTTP {}: {}",
            status.as_u16(),
            body.chars().take(200).collect::<String>()
        ));
    }
    let upload_url = init_resp
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "YouTube resumable upload missing Location header".to_string())?
        .to_string();

    let put_resp = client
        .put(&upload_url)
        .bearer_auth(&token)
        .header("Content-Type", "video/mp4")
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("YouTube upload transfer failed: {e}"))?;
    if !put_resp.status().is_success() {
        let status = put_resp.status();
        let body = put_resp.text().await.unwrap_or_default();
        return Err(format!(
            "YouTube upload HTTP {}: {}",
            status.as_u16(),
            body.chars().take(200).collect::<String>()
        ));
    }
    let json: serde_json::Value = put_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse YouTube upload response: {e}"))?;
    let id = json
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "YouTube response missing video id".to_string())?;
    Ok(format!("https://youtu.be/{id}"))
}
