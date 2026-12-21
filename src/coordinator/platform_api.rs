use crate::coordinator::db::CoordinatorDb;
use chrono::{Timelike, Utc};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TitleRule {
    pub id: String,
    pub name: String,
    pub trigger_type: String, // "schedule" (HH:MM-HH:MM UTC) | "state" ("outage_active" | "hijack_alert")
    pub trigger_expr: String,
    pub youtube_title: String,
    pub twitch_title: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamMetadataState {
    pub youtube_title: String,
    pub youtube_description: String,
    pub youtube_tags: Vec<String>,
    pub twitch_title: String,
    pub twitch_category: String,
    pub twitch_tags: Vec<String>,
    pub auto_like_youtube: bool,
    #[serde(default)]
    pub title_rotation_enabled: bool,
    #[serde(default = "default_rotation_minutes")]
    pub title_rotation_minutes: u32,
    #[serde(default)]
    pub rotating_titles: Vec<String>,
    #[serde(default)]
    pub schedule_rules: Vec<TitleRule>,
}

fn default_rotation_minutes() -> u32 {
    60
}

impl Default for StreamMetadataState {
    fn default() -> Self {
        Self {
            youtube_title: "Live 4K Global Internet Map | Real-Time BGP Routing, Outages & DDoS Signals"
                .to_string(),
            youtube_description:
                "Live 4K visualization of global BGP routing updates from RIPE RIS Live and RouteViews. https://livemap.kmcd.dev"
                    .to_string(),
            youtube_tags: vec![
                "BGP".into(),
                "internet map".into(),
                "networking".into(),
                "cybersecurity".into(),
                "4K".into(),
                "RPKI".into(),
                "IPv6".into(),
            ],
            twitch_title: "24/7 Live Global Internet Map | Real-Time BGP Routing & Procedural Synth"
                .to_string(),
            twitch_category: "Science & Technology".to_string(),
            twitch_tags: vec!["BGP".into(), "Networking".into(), "Cybersecurity".into(), "Rust".into()],
            auto_like_youtube: true,
            title_rotation_enabled: false,
            title_rotation_minutes: 60,
            rotating_titles: Vec::new(),
            schedule_rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct OutputPlatformHealth {
    pub status: String,
    pub detail: String,
}

pub struct PlatformSync {
    db: CoordinatorDb,
    metadata: Arc<RwLock<StreamMetadataState>>,
    viewer_counts: Arc<RwLock<HashMap<String, u32>>>,
    platform_health: Arc<RwLock<HashMap<String, OutputPlatformHealth>>>,
    youtube_quota_blocked_until: Arc<RwLock<Option<std::time::Instant>>>,
    last_quota_log_at: Arc<RwLock<Option<std::time::Instant>>>,
    collector_url: String,
    http: reqwest::Client,
}

impl PlatformSync {
    pub fn new(db: CoordinatorDb, collector_url: String) -> Arc<Self> {
        let initial = db
            .get_setting_json::<StreamMetadataState>("stream_metadata")
            .unwrap_or_default();
        let sync = Arc::new(Self {
            db,
            metadata: Arc::new(RwLock::new(initial)),
            viewer_counts: Arc::new(RwLock::new(HashMap::new())),
            platform_health: Arc::new(RwLock::new(HashMap::new())),
            youtube_quota_blocked_until: Arc::new(RwLock::new(None)),
            last_quota_log_at: Arc::new(RwLock::new(None)),
            collector_url,
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(12))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        });

        let runner = sync.clone();
        tokio::spawn(async move { runner.run_background_loop().await });

        let viewer_poller = sync.clone();
        tokio::spawn(async move { viewer_poller.run_viewer_count_loop().await });

        sync
    }

    pub fn get_viewer_counts(&self) -> HashMap<String, u32> {
        self.viewer_counts.read().clone()
    }

    pub fn get_platform_health(&self) -> HashMap<String, OutputPlatformHealth> {
        self.platform_health.read().clone()
    }

    fn is_youtube_quota_error(code: u16, body: &str) -> bool {
        code == 403 && (body.contains("quotaExceeded") || body.contains("dailyLimitExceeded"))
    }

    fn is_youtube_quota_blocked(&self) -> bool {
        self.youtube_quota_blocked_until
            .read()
            .is_some_and(|until| std::time::Instant::now() < until)
    }

    fn record_youtube_quota_exceeded(&self, context: &str) {
        let now = std::time::Instant::now();
        *self.youtube_quota_blocked_until.write() =
            Some(now + std::time::Duration::from_secs(1800));
        let should_log = {
            let mut last = self.last_quota_log_at.write();
            if last.is_none_or(|t| now.duration_since(t) >= std::time::Duration::from_secs(900)) {
                *last = Some(now);
                true
            } else {
                false
            }
        };
        if should_log {
            self.db.log_event(
                "stream",
                "error",
                "youtube-api",
                &format!(
                    "YouTube Data API daily quota exceeded during {context} (resets at midnight Pacific). Visibility/title updates and API health checks are paused."
                ),
                &serde_json::json!({ "context": context, "reason": "quotaExceeded" }),
            );
        }
    }

    fn clear_youtube_quota_block(&self) {
        *self.youtube_quota_blocked_until.write() = None;
    }

    pub fn get_metadata(&self) -> StreamMetadataState {
        self.metadata.read().clone()
    }

    pub async fn update_metadata(
        &self,
        next: StreamMetadataState,
        actor: &str,
    ) -> StreamMetadataState {
        *self.metadata.write() = next.clone();
        let _ = self.db.set_setting_json("stream_metadata", &next);
        self.db.log_event(
            "human",
            "info",
            actor,
            &format!("Updated stream metadata (YT: {}, auto_like={})", next.youtube_title, next.auto_like_youtube),
            &serde_json::json!({ "youtube_title": next.youtube_title, "twitch_title": next.twitch_title }),
        );
        self.push_metadata_to_platforms(&next.youtube_title, &next.twitch_title, &next)
            .await;
        next
    }

    async fn run_background_loop(self: Arc<Self>) {
        let mut last_applied_yt = String::new();
        let mut last_applied_tw = String::new();
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            ticker.tick().await;
            let meta = self.metadata.read().clone();

            // 1. Auto-like the active YouTube broadcast so it never sits at 0 likes
            if meta.auto_like_youtube {
                self.ensure_youtube_stream_liked().await;
            }

            // 2. Evaluate simple title rotation or any legacy rules
            let has_rotation = meta.title_rotation_enabled
                && meta.rotating_titles.iter().any(|t| !t.trim().is_empty());
            if has_rotation || meta.schedule_rules.iter().any(|r| r.enabled) {
                let (outage_active, hijack_active) = if meta
                    .schedule_rules
                    .iter()
                    .any(|r| r.enabled && r.trigger_type == "state")
                {
                    self.check_collector_states().await
                } else {
                    (false, false)
                };
                let (yt_title, tw_title) =
                    resolve_dynamic_titles(&meta, outage_active, hijack_active);
                if yt_title != last_applied_yt || tw_title != last_applied_tw {
                    last_applied_yt = yt_title.clone();
                    last_applied_tw = tw_title.clone();
                    self.push_metadata_to_platforms(&yt_title, &tw_title, &meta)
                        .await;
                }
            }
        }
    }

    async fn run_viewer_count_loop(self: Arc<Self>) {
        // Initial short delay so startup finishes cleanly before first API poll
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        // 60s poll keeps YouTube Data API usage low (~1,440 units/day for videos.list + ~720 for liveStreams.list)
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
        let mut tick_count: u64 = 0;
        loop {
            ticker.tick().await;
            self.poll_live_viewer_counts(tick_count).await;
            tick_count = tick_count.wrapping_add(1);
        }
    }

    /// Zero-quota fallback check using the public YouTube watch page HTML.
    /// Works even when YouTube Data API daily quota is exhausted.
    async fn check_youtube_watch_page_health(
        &self,
        video_id: &str,
    ) -> Option<OutputPlatformHealth> {
        let resp = self
            .http
            .get(format!("https://www.youtube.com/watch?v={video_id}"))
            .header(
                "User-Agent",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let html = resp.text().await.ok()?;
        if html.contains("\"status\":\"LIVE_STREAM_OFFLINE\"")
            || html.contains("\"isUpcoming\":true")
        {
            return Some(OutputPlatformHealth {
                status: "preparing".to_string(),
                detail: "YouTube reports Preparing Stream / Offline (no live video detected)"
                    .to_string(),
            });
        }
        if html.contains("\"isLive\":true") {
            return Some(OutputPlatformHealth {
                status: "live".to_string(),
                detail: String::new(),
            });
        }
        if html.contains("\"isLiveContent\":true") && html.contains("\"isLive\":false") {
            return Some(OutputPlatformHealth {
                status: "ended".to_string(),
                detail: "YouTube broadcast is not live".to_string(),
            });
        }
        None
    }

    async fn poll_live_viewer_counts(&self, tick_count: u64) {
        let outputs = self
            .db
            .get_setting_json::<Vec<crate::coordinator::pipeline::ConfiguredOutput>>(
                "configured_outputs",
            )
            .unwrap_or_default();
        if outputs.is_empty() {
            self.viewer_counts.write().clear();
            self.platform_health.write().clear();
            return;
        }

        let mut next_counts: HashMap<String, u32> = HashMap::new();
        let mut next_health: HashMap<String, OutputPlatformHealth> = HashMap::new();

        // 1. YouTube: batch all active output broadcast IDs in one `videos?part=liveStreamingDetails` call (1 quota unit)
        let mut yt_id_to_outputs: HashMap<String, Vec<String>> = HashMap::new();
        let mut yt_outputs_all: Vec<&crate::coordinator::pipeline::ConfiguredOutput> = Vec::new();
        for o in &outputs {
            if o.kind == crate::coordinator::pipeline::OutputKind::Youtube {
                yt_outputs_all.push(o);
                if let Some(bid) = self
                    .db
                    .get_setting_json::<String>(&format!("output_broadcast_id:{}", o.id))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                {
                    yt_id_to_outputs.entry(bid).or_default().push(o.id.clone());
                }
            }
        }

        let mut yt_api_succeeded = false;
        if !yt_id_to_outputs.is_empty()
            && !self.is_youtube_quota_blocked()
            && let Some(yt_token) =
                crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
        {
            let ids_csv = yt_id_to_outputs
                .keys()
                .cloned()
                .collect::<Vec<_>>()
                .join(",");
            if let Ok(resp) = self
                .http
                .get("https://www.googleapis.com/youtube/v3/videos")
                .query(&[("part", "liveStreamingDetails"), ("id", ids_csv.as_str())])
                .bearer_auth(&yt_token)
                .send()
                .await
            {
                let status = resp.status();
                if status.is_success() {
                    yt_api_succeeded = true;
                    self.clear_youtube_quota_block();
                    if let Ok(json) = resp.json::<Value>().await
                        && let Some(items) = json.get("items").and_then(|v| v.as_array())
                    {
                        for item in items {
                            let Some(vid) = item.get("id").and_then(|v| v.as_str()) else {
                                continue;
                            };
                            let lsd = item.get("liveStreamingDetails");
                            let started = lsd
                                .and_then(|d| d.get("actualStartTime"))
                                .and_then(|v| v.as_str())
                                .is_some_and(|s| !s.is_empty());
                            let ended = lsd
                                .and_then(|d| d.get("actualEndTime"))
                                .and_then(|v| v.as_str())
                                .is_some_and(|s| !s.is_empty());
                            let health = if ended {
                                OutputPlatformHealth {
                                    status: "ended".to_string(),
                                    detail: "YouTube broadcast has ended".to_string(),
                                }
                            } else if started {
                                OutputPlatformHealth {
                                    status: "live".to_string(),
                                    detail: String::new(),
                                }
                            } else {
                                OutputPlatformHealth {
                                    status: "preparing".to_string(),
                                    detail: "YouTube Studio is stuck in Preparing Stream (broadcast has not gone live)".to_string(),
                                }
                            };
                            let count = if ended {
                                0
                            } else {
                                lsd.and_then(|d| d.get("concurrentViewers"))
                                    .and_then(|v| {
                                        v.as_u64().or_else(|| {
                                            v.as_str().and_then(|s| s.parse::<u64>().ok())
                                        })
                                    })
                                    .unwrap_or(0) as u32
                            };
                            if let Some(out_ids) = yt_id_to_outputs.get(vid) {
                                for oid in out_ids {
                                    if !ended {
                                        next_counts.insert(oid.clone(), count);
                                    }
                                    next_health.insert(oid.clone(), health.clone());
                                }
                            }
                        }
                    }
                } else {
                    let body = resp.text().await.unwrap_or_default();
                    if Self::is_youtube_quota_error(status.as_u16(), &body) {
                        self.record_youtube_quota_exceeded("live status poll");
                    }
                }
            }

            // Every 60s (1 quota unit): also inspect YouTube Studio `liveStreams` ingest health
            if yt_api_succeeded
                && tick_count.is_multiple_of(2)
                && !self.is_youtube_quota_blocked()
                && let Ok(resp) = self
                    .http
                    .get("https://www.googleapis.com/youtube/v3/liveStreams?part=status,cdn&mine=true&maxResults=50")
                    .bearer_auth(&yt_token)
                    .send()
                    .await
            {
                let code = resp.status().as_u16();
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<Value>().await
                        && let Some(items) = json.get("items").and_then(|v| v.as_array())
                    {
                        for o in &yt_outputs_all {
                            let key = self
                                .db
                                .get_secret_internal(&format!("output_key:{}", o.id))
                                .filter(|s| !s.trim().is_empty())
                                .or_else(|| {
                                    self.db
                                        .get_secret_internal("youtube_stream_key")
                                        .filter(|s| !s.trim().is_empty())
                                });
                            let matched = items.iter().find(|it| {
                                key.as_deref().is_some_and(|k| {
                                    it.pointer("/cdn/ingestionInfo/streamName")
                                        .and_then(|v| v.as_str())
                                        == Some(k.trim())
                                })
                            });
                            let stream_obj = matched.or_else(|| {
                                if items.len() == 1 {
                                    items.first()
                                } else {
                                    None
                                }
                            });
                            if let Some(st) = stream_obj {
                                let stream_status = st
                                    .pointer("/status/streamStatus")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let health_status = st
                                    .pointer("/status/healthStatus/status")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let issue = st
                                    .pointer("/status/healthStatus/configurationIssues/0/description")
                                    .and_then(|v| v.as_str())
                                    .or_else(|| {
                                        st.pointer("/status/healthStatus/configurationIssues/0/reason")
                                            .and_then(|v| v.as_str())
                                    })
                                    .unwrap_or("");
                                if matches!(stream_status, "inactive" | "ready")
                                    || health_status.eq_ignore_ascii_case("noData")
                                {
                                    next_health.insert(
                                        o.id.clone(),
                                        OutputPlatformHealth {
                                            status: "no_data".to_string(),
                                            detail: format!(
                                                "YouTube Studio reports no ingest data (streamStatus={stream_status}, health={health_status})"
                                            ),
                                        },
                                    );
                                } else if stream_status == "error"
                                    || health_status.eq_ignore_ascii_case("bad")
                                {
                                    let detail = if !issue.is_empty() {
                                        format!("YouTube ingest error: {issue}")
                                    } else {
                                        format!(
                                            "YouTube Studio reports bad ingest health (streamStatus={stream_status}, health={health_status})"
                                        )
                                    };
                                    next_health.insert(
                                        o.id.clone(),
                                        OutputPlatformHealth {
                                            status: "bad".to_string(),
                                            detail,
                                        },
                                    );
                                } else if stream_status == "active" {
                                    if !issue.is_empty()
                                        || health_status.eq_ignore_ascii_case("ok")
                                    {
                                        let detail = if !issue.is_empty() {
                                            format!("YouTube ingest warning: {issue}")
                                        } else {
                                            "YouTube Studio reports degraded ingest health (ok)".to_string()
                                        };
                                        next_health.insert(
                                            o.id.clone(),
                                            OutputPlatformHealth {
                                                status: "degraded".to_string(),
                                                detail,
                                            },
                                        );
                                    } else {
                                        next_health.insert(
                                            o.id.clone(),
                                            OutputPlatformHealth {
                                                status: "live".to_string(),
                                                detail: String::new(),
                                            },
                                        );
                                    }
                                }
                            }
                        }
                    }
                } else {
                    let body = resp.text().await.unwrap_or_default();
                    if Self::is_youtube_quota_error(code, &body) {
                        self.record_youtube_quota_exceeded("liveStreams health poll");
                    }
                }
            }
        }

        // Zero-quota fallback when Data API is quota-blocked or unavailable
        if !yt_api_succeeded && !yt_id_to_outputs.is_empty() {
            for (vid, out_ids) in &yt_id_to_outputs {
                if let Some(health) = self.check_youtube_watch_page_health(vid).await {
                    for oid in out_ids {
                        next_health.insert(oid.clone(), health.clone());
                    }
                }
            }
        }

        // 2. Twitch: query Helix `/streams` if any Twitch output is configured
        let twitch_outputs: Vec<String> = outputs
            .iter()
            .filter(|o| o.kind == crate::coordinator::pipeline::OutputKind::Twitch)
            .map(|o| o.id.clone())
            .collect();
        if !twitch_outputs.is_empty()
            && let Some(tw_token) =
                crate::coordinator::oauth::get_valid_twitch_token(&self.db, &self.http).await
            && let Some(client_id) = crate::coordinator::oauth::twitch_client_id(&self.db)
        {
            let bearer = tw_token.trim_start_matches("oauth:");
            let channel = self
                .db
                .get_setting_json::<String>("twitch_channel")
                .map(|s| s.trim().trim_start_matches('#').to_lowercase())
                .filter(|s| !s.is_empty());
            let stream_url = if let Some(login) = channel {
                Some(format!(
                    "https://api.twitch.tv/helix/streams?user_login={login}"
                ))
            } else if let Ok(resp) = self
                .http
                .get("https://api.twitch.tv/helix/users")
                .header("Client-Id", &client_id)
                .bearer_auth(bearer)
                .send()
                .await
                && let Ok(json) = resp.json::<Value>().await
                && let Some(uid) = json.pointer("/data/0/id").and_then(|v| v.as_str())
            {
                Some(format!("https://api.twitch.tv/helix/streams?user_id={uid}"))
            } else {
                None
            };
            if let Some(url) = stream_url
                && let Ok(resp) = self
                    .http
                    .get(&url)
                    .header("Client-Id", &client_id)
                    .bearer_auth(bearer)
                    .send()
                    .await
                && resp.status().is_success()
                && let Ok(json) = resp.json::<Value>().await
            {
                let live_entry = json.pointer("/data/0");
                let count = live_entry
                    .and_then(|e| e.get("viewer_count"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as u32;
                let tw_health = if live_entry.is_some() {
                    OutputPlatformHealth {
                        status: "live".to_string(),
                        detail: String::new(),
                    }
                } else {
                    OutputPlatformHealth {
                        status: "no_data".to_string(),
                        detail: "Twitch Helix reports channel is offline (no live stream detected)"
                            .to_string(),
                    }
                };
                for oid in twitch_outputs {
                    next_counts.insert(oid.clone(), count);
                    next_health.insert(oid, tw_health.clone());
                }
            }
        }

        *self.viewer_counts.write() = next_counts;
        *self.platform_health.write() = next_health;
    }

    async fn check_collector_states(&self) -> (bool, bool) {
        let base = self.collector_url.trim_end_matches('/');
        let outage_active = match self
            .http
            .post(format!(
                "{base}/livemap.v1.LiveMapService/GetCloudflareOutages"
            ))
            .json(&serde_json::json!({}))
            .send()
            .await
        {
            Ok(resp) => resp
                .json::<Value>()
                .await
                .ok()
                .and_then(|json| {
                    json.get("outages").and_then(|v| v.as_array()).map(|arr| {
                        arr.iter()
                            .any(|o| o.get("ongoing").and_then(|b| b.as_bool()).unwrap_or(false))
                    })
                })
                .unwrap_or(false),
            Err(_) => false,
        };

        let hijack_active = match self
            .http
            .post(format!("{base}/livemap.v1.LiveMapService/GetRecentAlerts"))
            .json(&serde_json::json!({ "liveOnly": true }))
            .send()
            .await
        {
            Ok(resp) => resp
                .json::<Value>()
                .await
                .ok()
                .and_then(|json| {
                    json.get("alerts").and_then(|v| v.as_array()).map(|arr| {
                        arr.iter().any(|a| {
                            matches!(
                                a.get("classification").and_then(|c| c.as_str()),
                                Some("CLASSIFICATION_HIJACK" | "CLASSIFICATION_ROUTE_LEAK")
                            )
                        })
                    })
                })
                .unwrap_or(false),
            Err(_) => false,
        };

        (outage_active, hijack_active)
    }

    async fn ensure_youtube_stream_liked(&self) {
        let Some(token) =
            crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
        else {
            return;
        };
        let Ok(resp) = self
            .http
            .get("https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus=active&part=id")
            .bearer_auth(&token)
            .send()
            .await
        else {
            return;
        };
        let Ok(json) = resp.json::<Value>().await else {
            return;
        };
        let Some(video_id) = json.pointer("/items/0/id").and_then(|v| v.as_str()) else {
            return;
        };
        if self
            .db
            .was_announced_recently("yt_autolike", video_id, 30 * 86400)
        {
            return;
        }
        let rate_url =
            format!("https://www.googleapis.com/youtube/v3/videos/rate?id={video_id}&rating=like");
        if let Ok(r) = self.http.post(&rate_url).bearer_auth(&token).send().await
            && r.status().is_success()
        {
            self.db
                .mark_announced("yt_autolike", video_id, "Auto-liked active YouTube stream");
            self.db.log_event(
                "stream",
                "info",
                "auto-like",
                &format!("Auto-liked active YouTube broadcast {video_id}"),
                &serde_json::json!({ "video_id": video_id }),
            );
        }
    }

    /// Provisions (or reuses an existing `LiveMap - <name>`) YouTube `liveStream` via OAuth
    /// and saves its RTMP stream key so the user never has to copy-paste keys from YouTube Studio.
    pub async fn provision_youtube_stream_key(
        &self,
        output_id: &str,
        output_name: &str,
    ) -> Result<(String, String), String> {
        let yt_token = crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http)
            .await
            .ok_or_else(|| "YouTube OAuth is not connected".to_string())?;

        let desired_title = format!("LiveMap - {output_name}");
        let saved_stream_id = self
            .db
            .get_setting_json::<String>(&format!("output_youtube_stream_id:{output_id}"))
            .filter(|s| !s.trim().is_empty());

        // 1. Check existing YouTube liveStreams so we reuse any previously provisioned key
        let list_resp = self
            .http
            .get("https://www.googleapis.com/youtube/v3/liveStreams?part=id,snippet,cdn&mine=true&maxResults=50")
            .bearer_auth(&yt_token)
            .send()
            .await
            .map_err(|e| format!("YouTube liveStreams.list failed: {e}"))?;
        if list_resp.status().is_success() {
            let json = list_resp.json::<Value>().await.unwrap_or(Value::Null);
            if let Some(items) = json.get("items").and_then(|v| v.as_array()) {
                // Prefer exact previously bound stream ID, then matching LiveMap title
                let found = saved_stream_id
                    .as_deref()
                    .and_then(|wanted| {
                        items
                            .iter()
                            .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(wanted))
                    })
                    .or_else(|| {
                        items.iter().find(|it| {
                            it.pointer("/snippet/title")
                                .and_then(|v| v.as_str())
                                .is_some_and(|t| t.eq_ignore_ascii_case(&desired_title))
                        })
                    });
                if let Some(item) = found
                    && let Some(sid) = item.get("id").and_then(|v| v.as_str())
                    && let Some(key) = item
                        .pointer("/cdn/ingestionInfo/streamName")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                {
                    let _ = self.db.set_setting_json(
                        &format!("output_youtube_stream_id:{output_id}"),
                        &sid.to_string(),
                    );
                    let _ = self.db.set_secret(&format!("output_key:{output_id}"), key);
                    self.db.log_event(
                        "stream",
                        "info",
                        "youtube-api",
                        &format!(
                            "Synced managed YouTube stream key for '{output_name}' (stream {sid})"
                        ),
                        &serde_json::json!({ "output_id": output_id, "stream_id": sid, "reused": true }),
                    );
                    return Ok((sid.to_string(), key.to_string()));
                }
            }
        }

        // 2. Create a dedicated variable-resolution RTMP liveStream for this output
        let create_body = serde_json::json!({
            "snippet": {
                "title": desired_title,
                "description": "Managed automatically by livemap.kmcd.dev coordinator"
            },
            "cdn": {
                "frameRate": "variable",
                "ingestionType": "rtmp",
                "resolution": "variable"
            }
        });
        let create_resp = self
            .http
            .post("https://www.googleapis.com/youtube/v3/liveStreams?part=snippet,cdn")
            .bearer_auth(&yt_token)
            .json(&create_body)
            .send()
            .await
            .map_err(|e| format!("YouTube liveStreams.insert failed: {e}"))?;
        if !create_resp.status().is_success() {
            let code = create_resp.status().as_u16();
            let err_txt = create_resp.text().await.unwrap_or_default();
            return Err(format!(
                "YouTube liveStreams.insert HTTP {code}: {}",
                err_txt.chars().take(200).collect::<String>()
            ));
        }
        let created = create_resp.json::<Value>().await.unwrap_or(Value::Null);
        let sid = created
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "YouTube liveStreams.insert missing id".to_string())?;
        let key = created
            .pointer("/cdn/ingestionInfo/streamName")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "YouTube liveStreams.insert missing streamName".to_string())?;

        let _ = self.db.set_setting_json(
            &format!("output_youtube_stream_id:{output_id}"),
            &sid.to_string(),
        );
        let _ = self.db.set_secret(&format!("output_key:{output_id}"), key);
        self.db.log_event(
            "stream",
            "info",
            "youtube-api",
            &format!("Provisioned new YouTube stream key for '{output_name}' (stream {sid})"),
            &serde_json::json!({ "output_id": output_id, "stream_id": sid, "reused": false }),
        );
        Ok((sid.to_string(), key.to_string()))
    }

    /// Fetches the channel's RTMP stream key from Twitch Helix (`GET /helix/streams/key`)
    /// using the connected Twitch OAuth token (requires `channel:read:stream_key` scope).
    pub async fn fetch_twitch_stream_key(
        &self,
        output_id: Option<&str>,
        output_name: &str,
    ) -> Result<String, String> {
        let raw_tok = crate::coordinator::oauth::get_valid_twitch_token(&self.db, &self.http)
            .await
            .ok_or_else(|| "Twitch OAuth is not connected".to_string())?;
        let client_id = crate::coordinator::oauth::twitch_client_id(&self.db)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Twitch Client ID is not configured".to_string())?;
        let bearer = raw_tok.trim_start_matches("oauth:");

        let user_resp = self
            .http
            .get("https://api.twitch.tv/helix/users")
            .header("Client-Id", &client_id)
            .bearer_auth(bearer)
            .send()
            .await
            .map_err(|e| format!("Twitch /helix/users failed: {e}"))?;
        if !user_resp.status().is_success() {
            return Err(format!(
                "Twitch /helix/users HTTP {}",
                user_resp.status().as_u16()
            ));
        }
        let user_json = user_resp.json::<Value>().await.unwrap_or(Value::Null);
        let uid = user_json
            .pointer("/data/0/id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Could not resolve Twitch broadcaster ID".to_string())?;

        let key_resp = self
            .http
            .get(format!(
                "https://api.twitch.tv/helix/streams/key?broadcaster_id={uid}"
            ))
            .header("Client-Id", &client_id)
            .bearer_auth(bearer)
            .send()
            .await
            .map_err(|e| format!("Twitch /helix/streams/key failed: {e}"))?;
        if !key_resp.status().is_success() {
            let code = key_resp.status().as_u16();
            let hint = if code == 401 || code == 403 {
                " (reconnect Twitch OAuth to grant channel:read:stream_key scope)"
            } else {
                ""
            };
            return Err(format!("Twitch /helix/streams/key HTTP {code}{hint}"));
        }
        let key_json = key_resp.json::<Value>().await.unwrap_or(Value::Null);
        let stream_key = key_json
            .pointer("/data/0/stream_key")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Twitch response missing stream_key".to_string())?;

        let _ = self.db.set_secret("twitch_stream_key", stream_key);
        if let Some(oid) = output_id {
            let _ = self.db.set_secret(&format!("output_key:{oid}"), stream_key);
        }
        self.db.log_event(
            "stream",
            "info",
            "twitch-api",
            &format!("Synced Twitch stream key via OAuth for '{output_name}'"),
            &serde_json::json!({ "output_id": output_id }),
        );
        Ok(stream_key.to_string())
    }

    /// Ensures an active or upcoming YouTube `liveBroadcast` exists and is bound to this output's
    /// RTMP `liveStream`, creating and binding one automatically (with `enableAutoStart: true`,
    /// `enableAutoStop: true`, and the output's exact `privacyStatus`) when none is bound yet.
    /// Returns the bound YouTube broadcast/video ID when available.
    pub async fn ensure_youtube_broadcast_for_output(
        &self,
        output_id: &str,
        output_name: &str,
        visibility: &str,
        stream_key: Option<&str>,
    ) -> Option<String> {
        let privacy = match visibility.trim().to_ascii_lowercase().as_str() {
            "unlisted" => "unlisted",
            "private" => "private",
            _ => "public",
        };
        let Some(yt_token) =
            crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
        else {
            self.db.log_event(
                "stream",
                "warn",
                "youtube-api",
                &format!(
                    "Skipping YouTube broadcast auto-setup for '{output_name}': YouTube OAuth is not connected"
                ),
                &serde_json::json!({ "output_id": output_id, "visibility": privacy }),
            );
            return None;
        };

        let key = stream_key.map(str::trim).filter(|k| !k.is_empty())?;

        // 1. Find the YouTube liveStream matching this output's RTMP stream key
        let matched_stream_id = match self.find_youtube_stream_id_by_key(&yt_token, key).await {
            Ok(Some(sid)) => sid,
            Ok(None) => {
                self.db.log_event(
                    "stream",
                    "warn",
                    "youtube-api",
                    &format!(
                        "Could not find a YouTube liveStream matching '{output_name}' stream key; cannot auto-create broadcast"
                    ),
                    &serde_json::json!({ "output_id": output_id }),
                );
                return None;
            }
            Err(err) => {
                self.db.log_event(
                    "stream",
                    "warn",
                    "youtube-api",
                    &format!("YouTube liveStreams lookup failed for '{output_name}': {err}"),
                    &serde_json::json!({ "output_id": output_id }),
                );
                return None;
            }
        };

        // 2. Check if an active or upcoming broadcast is already bound to this exact stream ID
        if let Ok(Some((existing_id, existing_status))) = self
            .find_youtube_broadcast_for_stream(&yt_token, &matched_stream_id)
            .await
        {
            let _ = self
                .db
                .set_setting_json(&format!("output_broadcast_id:{output_id}"), &existing_id);
            // Sync visibility if it differs
            let current_priv = existing_status
                .get("privacyStatus")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            if !current_priv.eq_ignore_ascii_case(privacy) {
                let _ = self
                    .update_youtube_broadcast_privacy(
                        &yt_token,
                        &existing_id,
                        &existing_status,
                        privacy,
                        output_name,
                    )
                    .await;
            }
            return Some(existing_id);
        }

        // 3. No active/upcoming broadcast is bound to this stream key: create one with
        //    enableAutoStart=true, enableAutoStop=false (so stops/restarts reconnect into the
        //    same broadcast instead of ending it into a replay), and the configured privacyStatus,
        //    then bind it to `matched_stream_id` BEFORE FFmpeg begins pushing RTMP.
        let meta = self.get_metadata();
        let title = if !meta.youtube_title.trim().is_empty() {
            meta.youtube_title.trim().to_string()
        } else {
            format!("Live Global Internet Map ({output_name})")
        };
        let description = meta.youtube_description.clone();
        let scheduled_start = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

        let create_body = serde_json::json!({
            "snippet": {
                "title": title,
                "description": description,
                "scheduledStartTime": scheduled_start,
            },
            "status": {
                "privacyStatus": privacy,
                "selfDeclaredMadeForKids": false,
            },
            "contentDetails": {
                "enableAutoStart": true,
                "enableAutoStop": false,
                "enableDvr": true,
                "enableEmbed": true,
                "latencyPreference": "normal",
            }
        });

        let create_resp = match self
            .http
            .post("https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails")
            .bearer_auth(&yt_token)
            .json(&create_body)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                self.db.log_event(
                    "stream",
                    "error",
                    "youtube-api",
                    &format!("Failed creating YouTube broadcast for '{output_name}': {e}"),
                    &serde_json::json!({ "output_id": output_id }),
                );
                return None;
            }
        };

        if !create_resp.status().is_success() {
            let code = create_resp.status().as_u16();
            let err_txt = create_resp.text().await.unwrap_or_default();
            self.db.log_event(
                "stream",
                "error",
                "youtube-api",
                &format!(
                    "YouTube liveBroadcasts.insert failed (HTTP {code}) for '{output_name}': {}",
                    err_txt.chars().take(220).collect::<String>()
                ),
                &serde_json::json!({ "output_id": output_id, "http_status": code }),
            );
            return None;
        }

        let created_json = create_resp.json::<Value>().await.unwrap_or(Value::Null);
        let broadcast_id = created_json.get("id").and_then(|v| v.as_str())?;

        // 4. Bind the new broadcast to this output's liveStream
        let bind_url = format!(
            "https://www.googleapis.com/youtube/v3/liveBroadcasts/bind?id={}&part=id,contentDetails&streamId={}",
            crate::coordinator::oauth::url_encode(broadcast_id),
            crate::coordinator::oauth::url_encode(&matched_stream_id),
        );
        match self
            .http
            .post(&bind_url)
            .bearer_auth(&yt_token)
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let _ = self.db.set_setting_json(
                    &format!("output_broadcast_id:{output_id}"),
                    &broadcast_id.to_string(),
                );
                self.db.log_event(
                    "stream",
                    "info",
                    "youtube-api",
                    &format!(
                        "Created & bound {privacy} YouTube broadcast {broadcast_id} for '{output_name}' (auto-start enabled)"
                    ),
                    &serde_json::json!({
                        "output_id": output_id,
                        "broadcast_id": broadcast_id,
                        "stream_id": matched_stream_id,
                        "visibility": privacy,
                    }),
                );
                Some(broadcast_id.to_string())
            }
            Ok(r) => {
                let code = r.status().as_u16();
                let err_txt = r.text().await.unwrap_or_default();
                self.db.log_event(
                    "stream",
                    "error",
                    "youtube-api",
                    &format!(
                        "Created YouTube broadcast {broadcast_id} but bind failed (HTTP {code}): {}",
                        err_txt.chars().take(200).collect::<String>()
                    ),
                    &serde_json::json!({ "broadcast_id": broadcast_id, "stream_id": matched_stream_id }),
                );
                None
            }
            Err(e) => {
                self.db.log_event(
                    "stream",
                    "error",
                    "youtube-api",
                    &format!("Failed binding YouTube broadcast {broadcast_id}: {e}"),
                    &serde_json::json!({ "broadcast_id": broadcast_id }),
                );
                None
            }
        }
    }

    /// Permanently ends (transitions to `complete`, or deletes if still upcoming/never started)
    /// the YouTube `liveBroadcast` bound to this output so the next Start creates a fresh broadcast
    /// (for example after changing resolution between 4K and 1080p).
    pub async fn end_youtube_broadcast_for_output(
        &self,
        output_id: &str,
        output_name: &str,
        stream_key: Option<&str>,
    ) -> Result<String, String> {
        let Some(yt_token) =
            crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
        else {
            return Err(format!(
                "YouTube OAuth is not connected; cannot end broadcast for '{output_name}'"
            ));
        };

        let mut target_broadcast: Option<(String, String)> = None;
        if let Some(key) = stream_key.map(str::trim).filter(|k| !k.is_empty())
            && let Ok(Some(stream_id)) = self.find_youtube_stream_id_by_key(&yt_token, key).await
            && let Ok(Some((bid, status_obj))) = self
                .find_youtube_broadcast_for_stream(&yt_token, &stream_id)
                .await
        {
            let lifecycle = status_obj
                .get("lifeCycleStatus")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            target_broadcast = Some((bid, lifecycle));
        }

        if target_broadcast.is_none()
            && let Some(saved_id) = self
                .db
                .get_setting_json::<String>(&format!("output_broadcast_id:{output_id}"))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        {
            target_broadcast = Some((saved_id, String::new()));
        }

        // Always clear the stored broadcast ID so the next Start binds fresh.
        let _ = self
            .db
            .set_setting_json(&format!("output_broadcast_id:{output_id}"), &"");

        let Some((broadcast_id, lifecycle)) = target_broadcast else {
            return Ok(format!(
                "Stopped '{output_name}' (no active YouTube broadcast found to end)"
            ));
        };

        let is_unstarted = matches!(lifecycle.as_str(), "ready" | "created");
        let resp = if is_unstarted {
            let url = format!(
                "https://www.googleapis.com/youtube/v3/liveBroadcasts?id={}",
                crate::coordinator::oauth::url_encode(&broadcast_id)
            );
            self.http
                .delete(&url)
                .bearer_auth(&yt_token)
                .send()
                .await
                .map_err(|e| format!("Failed deleting upcoming broadcast {broadcast_id}: {e}"))?
        } else {
            let url = format!(
                "https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?broadcastStatus=complete&id={}&part=id,status",
                crate::coordinator::oauth::url_encode(&broadcast_id)
            );
            self.http
                .post(&url)
                .bearer_auth(&yt_token)
                .send()
                .await
                .map_err(|e| format!("Failed ending YouTube broadcast {broadcast_id}: {e}"))?
        };

        if resp.status().is_success() {
            let verb = if is_unstarted {
                "Removed upcoming"
            } else {
                "Ended"
            };
            let msg = format!("{verb} YouTube broadcast {broadcast_id} for '{output_name}'");
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &msg,
                &serde_json::json!({
                    "output_id": output_id,
                    "broadcast_id": broadcast_id,
                    "lifecycle": lifecycle,
                }),
            );
            Ok(msg)
        } else {
            let code = resp.status().as_u16();
            let err_txt = resp.text().await.unwrap_or_default();
            let msg = format!(
                "YouTube broadcast end failed (HTTP {code}) for {broadcast_id}: {}",
                err_txt.chars().take(200).collect::<String>()
            );
            self.db.log_event(
                "stream",
                "warn",
                "youtube-api",
                &msg,
                &serde_json::json!({ "output_id": output_id, "broadcast_id": broadcast_id, "http_status": code }),
            );
            Err(msg)
        }
    }

    async fn find_youtube_stream_id_by_key(
        &self,
        yt_token: &str,
        stream_key: &str,
    ) -> Result<Option<String>, String> {
        let resp = self
            .http
            .get("https://www.googleapis.com/youtube/v3/liveStreams?part=id,cdn&mine=true&maxResults=50")
            .bearer_auth(yt_token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "HTTP {code}: {}",
                body.chars().take(180).collect::<String>()
            ));
        }
        let json = resp.json::<Value>().await.unwrap_or(Value::Null);
        if let Some(items) = json.get("items").and_then(|v| v.as_array()) {
            for item in items {
                let s_name = item
                    .pointer("/cdn/ingestionInfo/streamName")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if s_name == stream_key
                    && let Some(sid) = item.get("id").and_then(|v| v.as_str())
                {
                    return Ok(Some(sid.to_string()));
                }
            }
        }
        Ok(None)
    }

    async fn find_youtube_broadcast_for_stream(
        &self,
        yt_token: &str,
        wanted_stream_id: &str,
    ) -> Result<Option<(String, Value)>, String> {
        for status_filter in ["active", "upcoming"] {
            let resp = self
                .http
                .get(format!(
                    "https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus={status_filter}&part=id,status,contentDetails&maxResults=25"
                ))
                .bearer_auth(yt_token)
                .send()
                .await
                .map_err(|e| format!("liveBroadcasts.list failed: {e}"))?;
            if !resp.status().is_success() {
                let code = resp.status().as_u16();
                let body = resp.text().await.unwrap_or_default();
                return Err(format!(
                    "liveBroadcasts.list HTTP {code}: {}",
                    body.chars().take(180).collect::<String>()
                ));
            }
            let json = resp.json::<Value>().await.unwrap_or(Value::Null);
            let Some(items) = json.get("items").and_then(|v| v.as_array()) else {
                continue;
            };
            for item in items {
                let Some(bid) = item.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let bound_stream = item
                    .pointer("/contentDetails/boundStreamId")
                    .and_then(|v| v.as_str());
                if bound_stream == Some(wanted_stream_id) {
                    let status_obj = item
                        .get("status")
                        .cloned()
                        .unwrap_or_else(|| serde_json::json!({}));
                    return Ok(Some((bid.to_string(), status_obj)));
                }
            }
        }
        Ok(None)
    }

    async fn update_youtube_broadcast_privacy(
        &self,
        yt_token: &str,
        broadcast_id: &str,
        existing_status: &Value,
        privacy: &str,
        output_name: &str,
    ) -> Result<(), String> {
        let video_body = serde_json::json!({
            "id": broadcast_id,
            "status": {
                "privacyStatus": privacy
            }
        });
        let vid_resp = self
            .http
            .put("https://www.googleapis.com/youtube/v3/videos?part=status")
            .bearer_auth(yt_token)
            .json(&video_body)
            .send()
            .await;
        if let Ok(r) = vid_resp
            && r.status().is_success()
        {
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &format!(
                    "Updated YouTube broadcast {broadcast_id} ({output_name}) visibility to {privacy}"
                ),
                &serde_json::json!({ "broadcast_id": broadcast_id, "visibility": privacy, "method": "videos.update" }),
            );
            return Ok(());
        }

        let mut status_patch = serde_json::Map::new();
        status_patch.insert("privacyStatus".into(), Value::String(privacy.to_string()));
        if let Some(mfk) = existing_status.get("selfDeclaredMadeForKids") {
            status_patch.insert("selfDeclaredMadeForKids".into(), mfk.clone());
        }
        let lb_body = serde_json::json!({
            "id": broadcast_id,
            "status": Value::Object(status_patch),
        });
        let put_resp = self
            .http
            .put("https://www.googleapis.com/youtube/v3/liveBroadcasts?part=status")
            .bearer_auth(yt_token)
            .json(&lb_body)
            .send()
            .await
            .map_err(|e| format!("liveBroadcasts.update request failed: {e}"))?;
        if put_resp.status().is_success() {
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &format!(
                    "Updated YouTube broadcast {broadcast_id} ({output_name}) visibility to {privacy}"
                ),
                &serde_json::json!({ "broadcast_id": broadcast_id, "visibility": privacy, "method": "liveBroadcasts.update" }),
            );
            return Ok(());
        }
        let code = put_resp.status().as_u16();
        let err_body = put_resp.text().await.unwrap_or_default();
        Err(format!(
            "YouTube rejected visibility update (HTTP {code}): {}",
            err_body.chars().take(200).collect::<String>()
        ))
    }

    /// Synchronizes the YouTube live broadcast privacy status (`public` | `unlisted` | `private`).
    /// When `stream_key` is provided, matches the exact `liveStream` (`cdn.ingestionInfo.streamName`)
    /// so multiple YouTube outputs (e.g. 16:9 Public + 9:16 Unlisted) update their own broadcast.
    /// When `retry_for_startup` is true, retries after 8s and 20s so newly started RTMP broadcasts
    /// have time to appear in YouTube's `liveBroadcasts` API.
    pub async fn sync_youtube_visibility(
        &self,
        visibility: &str,
        output_name: &str,
        stream_key: Option<&str>,
        retry_for_startup: bool,
    ) -> Result<(), String> {
        let privacy = match visibility.trim().to_ascii_lowercase().as_str() {
            "unlisted" => "unlisted",
            "private" => "private",
            _ => "public",
        };
        let Some(yt_token) =
            crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
        else {
            let reason = format!(
                "Cannot sync YouTube visibility ({privacy}) for '{output_name}': YouTube OAuth is not connected"
            );
            self.db.log_event(
                "stream",
                "warn",
                "youtube-api",
                &reason,
                &serde_json::json!({ "output": output_name, "visibility": privacy }),
            );
            return Err(reason);
        };

        let delays: &[u64] = if retry_for_startup { &[0, 8, 12] } else { &[0] };
        let mut last_reason = String::new();
        let mut is_quota = false;

        for (attempt, &delay_secs) in delays.iter().enumerate() {
            if delay_secs > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(delay_secs)).await;
            }
            match self
                .try_sync_youtube_visibility_once(&yt_token, privacy, output_name, stream_key)
                .await
            {
                Ok(true) => {
                    self.clear_youtube_quota_block();
                    return Ok(());
                }
                Ok(false) => {
                    last_reason = "No matching active or upcoming YouTube broadcast found".into();
                }
                Err(err) => {
                    if err.contains("quotaExceeded") || err.contains("dailyLimitExceeded") {
                        is_quota = true;
                        self.record_youtube_quota_exceeded("visibility update");
                        last_reason = "YouTube Data API daily quota exceeded (resets at midnight Pacific). Update visibility in YouTube Studio or wait for reset.".into();
                        break;
                    }
                    last_reason = err;
                    if attempt == delays.len() - 1 {
                        break;
                    }
                }
            }
        }

        self.db.log_event(
            "stream",
            if is_quota { "error" } else { "warn" },
            "youtube-api",
            &format!(
                "YouTube visibility sync ({privacy}) for '{output_name}' failed: {last_reason}"
            ),
            &serde_json::json!({ "output": output_name, "visibility": privacy, "reason": last_reason, "quota_exceeded": is_quota }),
        );
        Err(last_reason)
    }

    async fn try_sync_youtube_visibility_once(
        &self,
        yt_token: &str,
        privacy: &str,
        output_name: &str,
        stream_key: Option<&str>,
    ) -> Result<bool, String> {
        // 1. Resolve bound stream ID matching this output's RTMP stream key (if provided)
        let mut matched_stream_id: Option<String> = None;
        if let Some(key) = stream_key.map(str::trim).filter(|k| !k.is_empty())
            && let Ok(resp) = self
                .http
                .get("https://www.googleapis.com/youtube/v3/liveStreams?part=id,cdn&mine=true&maxResults=50")
                .bearer_auth(yt_token)
                .send()
                .await
            && resp.status().is_success()
            && let Ok(json) = resp.json::<Value>().await
            && let Some(items) = json.get("items").and_then(|v| v.as_array())
        {
            for item in items {
                let s_name = item
                    .pointer("/cdn/ingestionInfo/streamName")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if s_name == key
                    && let Some(sid) = item.get("id").and_then(|v| v.as_str())
                {
                    matched_stream_id = Some(sid.to_string());
                    break;
                }
            }
        }

        // 2. Find matching active or upcoming broadcast
        let mut target_broadcast: Option<(String, Value)> = None;
        let mut fallback_broadcast: Option<(String, Value)> = None;

        for status_filter in ["active", "upcoming"] {
            let resp = self
                .http
                .get(format!(
                    "https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus={status_filter}&part=id,status,contentDetails&maxResults=25"
                ))
                .bearer_auth(yt_token)
                .send()
                .await
                .map_err(|e| format!("liveBroadcasts.list failed: {e}"))?;
            if !resp.status().is_success() {
                let code = resp.status().as_u16();
                let body = resp.text().await.unwrap_or_default();
                return Err(format!(
                    "liveBroadcasts.list HTTP {code}: {}",
                    body.chars().take(180).collect::<String>()
                ));
            }
            let json = resp.json::<Value>().await.unwrap_or(Value::Null);
            let Some(items) = json.get("items").and_then(|v| v.as_array()) else {
                continue;
            };
            for item in items {
                let Some(bid) = item.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let status_obj = item
                    .get("status")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                let bound_stream = item
                    .pointer("/contentDetails/boundStreamId")
                    .and_then(|v| v.as_str());
                if let Some(ref wanted) = matched_stream_id {
                    if bound_stream == Some(wanted.as_str()) {
                        target_broadcast = Some((bid.to_string(), status_obj));
                        break;
                    }
                } else if fallback_broadcast.is_none() {
                    fallback_broadcast = Some((bid.to_string(), status_obj));
                }
            }
            if target_broadcast.is_some() {
                break;
            }
        }

        let Some((broadcast_id, existing_status)) = target_broadcast.or(fallback_broadcast) else {
            return Ok(false);
        };

        // Already at desired privacy?
        if existing_status
            .get("privacyStatus")
            .and_then(|v| v.as_str())
            .is_some_and(|p| p.eq_ignore_ascii_case(privacy))
        {
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &format!(
                    "Confirmed YouTube broadcast {broadcast_id} ({output_name}) is already {privacy}"
                ),
                &serde_json::json!({ "broadcast_id": broadcast_id, "visibility": privacy }),
            );
            return Ok(true);
        }

        // 3. Try `videos.update` (most reliable for changing privacyStatus on an active/upcoming broadcast),
        //    then fall back to `liveBroadcasts.update`.
        let video_body = serde_json::json!({
            "id": broadcast_id,
            "status": {
                "privacyStatus": privacy
            }
        });
        let vid_resp = self
            .http
            .put("https://www.googleapis.com/youtube/v3/videos?part=status")
            .bearer_auth(yt_token)
            .json(&video_body)
            .send()
            .await;
        if let Ok(r) = vid_resp
            && r.status().is_success()
        {
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &format!(
                    "Updated YouTube broadcast {broadcast_id} ({output_name}) visibility to {privacy}"
                ),
                &serde_json::json!({ "broadcast_id": broadcast_id, "visibility": privacy, "method": "videos.update" }),
            );
            return Ok(true);
        }

        // Fallback: `liveBroadcasts.update` preserving writable status fields
        let mut status_patch = serde_json::Map::new();
        status_patch.insert("privacyStatus".into(), Value::String(privacy.to_string()));
        if let Some(mfk) = existing_status.get("selfDeclaredMadeForKids") {
            status_patch.insert("selfDeclaredMadeForKids".into(), mfk.clone());
        }
        let lb_body = serde_json::json!({
            "id": broadcast_id,
            "status": Value::Object(status_patch),
        });
        let put_resp = self
            .http
            .put("https://www.googleapis.com/youtube/v3/liveBroadcasts?part=status")
            .bearer_auth(yt_token)
            .json(&lb_body)
            .send()
            .await
            .map_err(|e| format!("liveBroadcasts.update request failed: {e}"))?;
        if put_resp.status().is_success() {
            self.db.log_event(
                "stream",
                "info",
                "youtube-api",
                &format!(
                    "Updated YouTube broadcast {broadcast_id} ({output_name}) visibility to {privacy}"
                ),
                &serde_json::json!({ "broadcast_id": broadcast_id, "visibility": privacy, "method": "liveBroadcasts.update" }),
            );
            return Ok(true);
        }
        let code = put_resp.status().as_u16();
        let err_body = put_resp.text().await.unwrap_or_default();
        Err(format!(
            "YouTube rejected visibility update (HTTP {code}): {}",
            err_body.chars().take(200).collect::<String>()
        ))
    }

    async fn push_metadata_to_platforms(
        &self,
        yt_title: &str,
        tw_title: &str,
        meta: &StreamMetadataState,
    ) {
        // Push YouTube broadcast snippet update if OAuth token is configured
        if let Some(yt_token) =
            crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await
            && let Ok(resp) = self
                .http
                .get("https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus=active&part=id,snippet")
                .bearer_auth(&yt_token)
                .send()
                .await
            && let Ok(json) = resp.json::<Value>().await
            && let Some(video_id) = json.pointer("/items/0/id").and_then(|v| v.as_str())
        {
            let body = serde_json::json!({
                "id": video_id,
                "snippet": {
                    "title": yt_title,
                    "description": meta.youtube_description,
                    "tags": meta.youtube_tags,
                    "categoryId": "28",
                }
            });
            let _ = self
                .http
                .put("https://www.googleapis.com/youtube/v3/videos?part=snippet")
                .bearer_auth(&yt_token)
                .json(&body)
                .send()
                .await;
        }

        // Push Twitch Helix channel info if OAuth token & broadcaster channel are configured
        if let Some(tw_token) =
            crate::coordinator::oauth::get_valid_twitch_token(&self.db, &self.http).await
            && let Some(client_id) = crate::coordinator::oauth::twitch_client_id(&self.db)
        {
            let bearer = tw_token.trim_start_matches("oauth:");
            if let Ok(resp) = self
                .http
                .get("https://api.twitch.tv/helix/users")
                .header("Client-Id", &client_id)
                .bearer_auth(bearer)
                .send()
                .await
                && let Ok(json) = resp.json::<Value>().await
                && let Some(uid) = json.pointer("/data/0/id").and_then(|v| v.as_str())
            {
                let body = serde_json::json!({
                    "title": tw_title,
                    "tags": meta.twitch_tags,
                });
                let _ = self
                    .http
                    .patch(format!(
                        "https://api.twitch.tv/helix/channels?broadcaster_id={uid}"
                    ))
                    .header("Client-Id", &client_id)
                    .bearer_auth(bearer)
                    .json(&body)
                    .send()
                    .await;
            }
        }
    }
}

fn resolve_dynamic_titles(
    meta: &StreamMetadataState,
    outage_active: bool,
    hijack_active: bool,
) -> (String, String) {
    let pick = |rule: &TitleRule| -> (String, String) {
        let yt = if rule.youtube_title.is_empty() {
            meta.youtube_title.clone()
        } else {
            rule.youtube_title.clone()
        };
        let tw = if rule.twitch_title.is_empty() {
            meta.twitch_title.clone()
        } else {
            rule.twitch_title.clone()
        };
        (yt, tw)
    };

    // 0. Simple rotating title list (cycles cleanly every N minutes)
    if meta.title_rotation_enabled {
        let pool: Vec<&str> = meta
            .rotating_titles
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if !pool.is_empty() {
            let interval_min = (meta.title_rotation_minutes as u64).max(5);
            let slot = (Utc::now().timestamp().max(0) as u64 / (interval_min * 60)) as usize;
            let chosen = pool[slot % pool.len()].to_string();
            return (chosen.clone(), chosen);
        }
    }

    // 1. State-triggered overrides (legacy compatibility)
    for rule in &meta.schedule_rules {
        if !rule.enabled || rule.trigger_type != "state" {
            continue;
        }
        let matched = (rule.trigger_expr == "outage_active" && outage_active)
            || (rule.trigger_expr == "hijack_alert" && hijack_active);
        if matched {
            return pick(rule);
        }
    }

    // 2. Scheduled UTC time windows (HH:MM-HH:MM)
    let now = Utc::now();
    let now_min = now.hour() * 60 + now.minute();
    for rule in &meta.schedule_rules {
        if !rule.enabled || rule.trigger_type != "schedule" {
            continue;
        }
        if matches_utc_window(&rule.trigger_expr, now_min) {
            return pick(rule);
        }
    }

    // 3. Auto-rotating title pool (cycles every N minutes across enabled `rotate` rules)
    let rotate_rules: Vec<&TitleRule> = meta
        .schedule_rules
        .iter()
        .filter(|r| r.enabled && r.trigger_type == "rotate")
        .collect();
    if !rotate_rules.is_empty() {
        let interval_min = rotate_rules[0]
            .trigger_expr
            .trim()
            .parse::<u64>()
            .unwrap_or(60)
            .max(5);
        let slot = (now.timestamp().max(0) as u64 / (interval_min * 60)) as usize;
        return pick(rotate_rules[slot % rotate_rules.len()]);
    }

    (meta.youtube_title.clone(), meta.twitch_title.clone())
}

fn matches_utc_window(expr: &str, now_min: u32) -> bool {
    let Some((start_s, end_s)) = expr.split_once('-') else {
        return false;
    };
    let parse_hm = |s: &str| -> Option<u32> {
        let (h, m) = s.trim().split_once(':')?;
        Some(h.parse::<u32>().ok()? * 60 + m.parse::<u32>().ok()?)
    };
    let (Some(start), Some(end)) = (parse_hm(start_s), parse_hm(end_s)) else {
        return false;
    };
    if start <= end {
        now_min >= start && now_min < end
    } else {
        now_min >= start || now_min < end
    }
}
