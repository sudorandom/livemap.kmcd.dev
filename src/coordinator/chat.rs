use crate::coordinator::audio::AudioEngine;
use crate::coordinator::db::{CoordinatorDb, StoredChatMessage};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatNotifySettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub ntfy_url: String,
    #[serde(default = "default_true")]
    pub notify_youtube: bool,
    #[serde(default = "default_true")]
    pub notify_twitch: bool,
    #[serde(default = "default_true")]
    pub ignore_commands: bool,
    #[serde(default = "default_cooldown_seconds")]
    pub cooldown_seconds: u32,
    #[serde(default = "default_true")]
    pub notify_stream_errors: bool,
}

fn default_true() -> bool {
    true
}
fn default_cooldown_seconds() -> u32 {
    10
}

impl Default for ChatNotifySettings {
    fn default() -> Self {
        Self {
            enabled: false,
            ntfy_url: String::new(),
            notify_youtube: true,
            notify_twitch: true,
            ignore_commands: true,
            cooldown_seconds: 10,
            notify_stream_errors: true,
        }
    }
}

impl ChatNotifySettings {
    pub fn sanitized(mut self) -> Self {
        self.ntfy_url = self.ntfy_url.trim().to_string();
        if !self.ntfy_url.is_empty()
            && !self.ntfy_url.starts_with("https://")
            && !self.ntfy_url.starts_with("http://")
        {
            self.ntfy_url = format!("https://ntfy.sh/{}", self.ntfy_url.trim_start_matches('/'));
        }
        self.cooldown_seconds = self.cooldown_seconds.min(3600);
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfyAction {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NtfyLinks {
    pub click_url: Option<String>,
    pub actions: Vec<NtfyAction>,
}

pub struct ChatHub {
    db: CoordinatorDb,
    audio: Arc<AudioEngine>,
    tx: broadcast::Sender<StoredChatMessage>,
    twitch_out_tx: broadcast::Sender<String>,
    notify_settings: RwLock<ChatNotifySettings>,
    active_youtube_video_id: RwLock<Option<String>>,
    collector_url: String,
    http: reqwest::Client,
}

impl ChatHub {
    pub fn new(db: CoordinatorDb, audio: Arc<AudioEngine>, collector_url: String) -> Arc<Self> {
        let (tx, _) = broadcast::channel(256);
        let (twitch_out_tx, _) = broadcast::channel(64);
        let initial_notify = db
            .get_setting_json::<ChatNotifySettings>("chat_notify_config")
            .unwrap_or_default()
            .sanitized();
        let hub = Arc::new(Self {
            db,
            audio,
            tx,
            twitch_out_tx,
            notify_settings: RwLock::new(initial_notify),
            active_youtube_video_id: RwLock::new(None),
            collector_url,
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(12))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        });

        let h_twitch = hub.clone();
        tokio::spawn(async move { h_twitch.run_twitch_irc_loop().await });

        let h_eventsub = hub.clone();
        tokio::spawn(async move { h_eventsub.run_twitch_eventsub_loop().await });

        let h_yt = hub.clone();
        tokio::spawn(async move { h_yt.run_youtube_chat_loop().await });

        let h_announce = hub.clone();
        tokio::spawn(async move { h_announce.run_event_announcer_loop().await });

        let h_ntfy = hub.clone();
        tokio::spawn(async move { h_ntfy.run_ntfy_notifier_loop().await });

        hub
    }

    pub fn notify_settings(&self) -> (ChatNotifySettings, bool) {
        let cfg = self.notify_settings.read().clone();
        let token_set = self
            .db
            .get_secret_internal("ntfy_access_token")
            .is_some_and(|s| !s.trim().is_empty());
        (cfg, token_set)
    }

    pub fn update_notify_settings(
        &self,
        next: ChatNotifySettings,
        access_token: Option<String>,
    ) -> (ChatNotifySettings, bool) {
        let clean = next.sanitized();
        *self.notify_settings.write() = clean.clone();
        let _ = self.db.set_setting_json("chat_notify_config", &clean);
        if let Some(tok) = access_token {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                let _ = self.db.set_secret("ntfy_access_token", trimmed);
            }
        }
        let token_set = self
            .db
            .get_secret_internal("ntfy_access_token")
            .is_some_and(|s| !s.trim().is_empty());
        self.db.log_event(
            "chat",
            "info",
            "dashboard",
            &format!(
                "Updated ntfy phone alerts (enabled={}, yt={}, tw={}, errors={})",
                clean.enabled,
                clean.notify_youtube,
                clean.notify_twitch,
                clean.notify_stream_errors
            ),
            &serde_json::json!({
                "enabled": clean.enabled,
                "notify_youtube": clean.notify_youtube,
                "notify_twitch": clean.notify_twitch,
                "notify_stream_errors": clean.notify_stream_errors,
                "cooldown_seconds": clean.cooldown_seconds,
            }),
        );
        (clean, token_set)
    }

    fn build_dashboard_click_url(&self, path_suffix: &str) -> Option<String> {
        self.db
            .get_setting_json::<String>("public_hostname")
            .map(|h| h.trim().to_string())
            .filter(|h| !h.is_empty())
            .map(|h| {
                let base = if h.starts_with("http://") || h.starts_with("https://") {
                    h.trim_end_matches('/').to_string()
                } else {
                    format!("https://{}", h.trim_end_matches('/'))
                };
                format!("{base}{path_suffix}")
            })
    }

    fn current_youtube_video_id(&self) -> Option<String> {
        if let Some(vid) = self
            .active_youtube_video_id
            .read()
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(vid.to_string());
        }
        if let Some(outputs) = self.db.get_setting_json::<Vec<Value>>("configured_outputs") {
            for o in outputs {
                if o.get("kind").and_then(|v| v.as_str()) != Some("youtube") {
                    continue;
                }
                if let Some(oid) = o.get("id").and_then(|v| v.as_str())
                    && let Some(bid) = self
                        .db
                        .get_setting_json::<String>(&format!("output_broadcast_id:{oid}"))
                    && !bid.trim().is_empty()
                {
                    return Some(bid.trim().to_string());
                }
            }
        }
        self.db
            .get_setting_json::<String>("active_youtube_video_id")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub async fn send_ntfy_push(
        &self,
        url: &str,
        title: &str,
        body: &str,
        tags: &str,
        priority: &str,
        links: &NtfyLinks,
    ) -> Result<(), String> {
        let target = url.trim();
        if target.is_empty() {
            return Err("ntfy topic URL is not configured".to_string());
        }
        let mut req = self
            .http
            .post(target)
            .header("Title", title)
            .header("Tags", tags)
            .header("Priority", priority)
            .body(body.to_string());
        if let Some(click) = links
            .click_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            req = req.header("Click", click);
        }
        if let Some(actions_header) = format_ntfy_actions_header(&links.actions) {
            req = req.header("Actions", actions_header);
        }
        if let Some(tok) = self
            .db
            .get_secret_internal("ntfy_access_token")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            req = req.bearer_auth(tok);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("ntfy request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("ntfy returned HTTP {}", resp.status().as_u16()));
        }
        Ok(())
    }

    pub async fn send_stream_alert(
        &self,
        title: &str,
        body: &str,
        tags: &str,
        priority: &str,
        path_suffix: &str,
        stream_url: Option<&str>,
    ) {
        let cfg = self.notify_settings.read().clone();
        if !cfg.enabled || !cfg.notify_stream_errors || cfg.ntfy_url.trim().is_empty() {
            return;
        }
        let dashboard_url = self.build_dashboard_click_url(path_suffix);
        let links = build_stream_alert_links(stream_url, dashboard_url.as_deref());
        if let Err(err) = self
            .send_ntfy_push(&cfg.ntfy_url, title, body, tags, priority, &links)
            .await
        {
            log::warn!("[Alerts] ntfy stream alert push failed: {err}");
        }
    }

    pub async fn send_test_notification(
        &self,
        dashboard_url: Option<&str>,
    ) -> Result<String, String> {
        let cfg = self.notify_settings.read().clone();
        if cfg.ntfy_url.trim().is_empty() {
            return Err(
                "Set an ntfy topic URL first (e.g. https://ntfy.sh/your-secret-topic)".to_string(),
            );
        }
        let keys = self.db.get_keys_summary();
        let yt_vid = self.current_youtube_video_id();
        let links = build_test_notification_links(
            yt_vid.as_deref(),
            &keys.youtube_channel_id,
            &keys.twitch_channel,
            dashboard_url,
        );
        self.send_ntfy_push(
            &cfg.ntfy_url,
            "Livemap Alerts",
            "Test notification from livemap-coordinator. Viewer chat messages and stream error alerts will appear here.",
            "satellite,speech_balloon",
            "default",
            &links,
        )
        .await?;
        Ok(format!("Sent test notification to {}", cfg.ntfy_url))
    }

    async fn run_ntfy_notifier_loop(self: Arc<Self>) {
        let started_at = Utc::now().timestamp();
        let mut rx = self.subscribe();
        let mut last_sent_by_author: HashMap<(String, String), i64> = HashMap::new();

        loop {
            let msg = match rx.recv().await {
                Ok(m) => m,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            };

            let now = Utc::now().timestamp();
            // Skip initial startup bootstrap backfill so restarts never flood your phone
            if now - started_at < 8 || now - msg.timestamp > 90 {
                continue;
            }

            let cfg = self.notify_settings.read().clone();
            if !cfg.enabled || cfg.ntfy_url.trim().is_empty() {
                continue;
            }

            let plat = msg.platform.to_ascii_lowercase();
            let allowed_platform = match plat.as_str() {
                "youtube" => cfg.notify_youtube,
                "twitch" => cfg.notify_twitch,
                _ => false,
            };
            if !allowed_platform {
                continue;
            }

            let keys = self.db.get_keys_summary();
            if !should_notify_chat_message(
                &msg,
                &cfg,
                &keys.twitch_channel,
                &keys.youtube_channel_title,
            ) {
                continue;
            }

            let author_key = (plat.clone(), msg.author.trim().to_ascii_lowercase());
            if cfg.cooldown_seconds > 0
                && let Some(&prev_ts) = last_sent_by_author.get(&author_key)
                && now - prev_ts < cfg.cooldown_seconds as i64
            {
                continue;
            }
            last_sent_by_author.insert(author_key, now);
            if last_sent_by_author.len() > 500 {
                last_sent_by_author.retain(|_, &mut ts| now - ts < 3600);
            }

            let (plat_label, tags) = if plat == "youtube" {
                ("YouTube", "tv,speech_balloon")
            } else {
                ("Twitch", "purple_heart,speech_balloon")
            };
            let title = format!("{plat_label} · {}", msg.author);
            let yt_vid = if plat == "youtube" {
                self.current_youtube_video_id()
            } else {
                None
            };
            let dashboard_url = self.build_dashboard_click_url("/activity");
            let links = build_chat_notification_links(
                &plat,
                yt_vid.as_deref(),
                &keys.youtube_channel_id,
                &keys.twitch_channel,
                dashboard_url.as_deref(),
            );
            if let Err(err) = self
                .send_ntfy_push(&cfg.ntfy_url, &title, &msg.text, tags, "default", &links)
                .await
            {
                log::warn!("[Chat] ntfy push failed: {err}");
            }
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StoredChatMessage> {
        self.tx.subscribe()
    }

    pub fn broadcast_queue_len(&self) -> u64 {
        self.tx.len() as u64
    }

    pub fn broadcast_queue_capacity(&self) -> u64 {
        256
    }

    pub fn recent_messages(&self, limit: usize) -> Vec<StoredChatMessage> {
        self.db.get_chat_messages(limit)
    }

    pub fn push_message(&self, msg: StoredChatMessage) -> bool {
        let inserted = self.db.save_chat_message(&msg);
        if inserted {
            let _ = self.tx.send(msg);
        }
        inserted
    }

    /// Queues an outbound chat message on the live authenticated Twitch IRC connection.
    /// Returns true if an IRC loop receiver accepted the message.
    pub fn send_twitch_chat(&self, text: &str) -> bool {
        let clean: String = text
            .replace(['\r', '\n'], " ")
            .trim()
            .chars()
            .take(480)
            .collect();
        if clean.is_empty() {
            return false;
        }
        self.twitch_out_tx.send(clean).unwrap_or(0) > 0
    }

    /// Creates a native YouTube Live Chat poll on the active broadcast, returning its poll message ID.
    pub async fn create_youtube_poll(
        &self,
        question: &str,
        options: &[String],
    ) -> Result<String, String> {
        let token = crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http)
            .await
            .ok_or_else(|| "YouTube OAuth token unavailable".to_string())?;
        let (_, chat_id) = self
            .fetch_active_youtube_broadcast(&token)
            .await
            .map_err(|quota| {
                if quota {
                    "YouTube API quota exceeded".to_string()
                } else {
                    "Failed to query active YouTube broadcast".to_string()
                }
            })?
            .filter(|(_, cid)| !cid.is_empty())
            .ok_or_else(|| "No active YouTube live broadcast chat found".to_string())?;

        let q_text: String = question.trim().chars().take(100).collect();
        let opt_objs: Vec<Value> = options
            .iter()
            .take(4)
            .map(|o| {
                let t: String = o.trim().chars().take(35).collect();
                serde_json::json!({ "optionText": t })
            })
            .collect();
        if opt_objs.len() < 2 {
            return Err("YouTube polls require at least 2 options".to_string());
        }

        let payload = serde_json::json!({
            "snippet": {
                "liveChatId": chat_id,
                "type": "pollEvent",
                "pollDetails": {
                    "metadata": {
                        "questionText": q_text,
                        "options": opt_objs,
                    }
                }
            }
        });

        let resp = self
            .http
            .post("https://youtube.googleapis.com/youtube/v3/liveChat/messages?part=snippet")
            .bearer_auth(&token)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("YouTube poll create request failed: {e}"))?;
        let status = resp.status();
        let body: Value = resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
        if !status.is_success() {
            let msg = body
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error");
            // Self-heal if an earlier poll was left open across a coordinator restart
            if status.as_u16() == 400 && msg.contains("Precondition check failed") {
                if let Ok(Some(stale_id)) = self
                    .close_any_active_youtube_poll_in(&token, &chat_id)
                    .await
                {
                    log::info!(
                        "[Polls] Closed lingering YouTube poll {stale_id}; retrying poll creation"
                    );
                    let retry = self
                        .http
                        .post("https://youtube.googleapis.com/youtube/v3/liveChat/messages?part=snippet")
                        .bearer_auth(&token)
                        .json(&payload)
                        .send()
                        .await
                        .map_err(|e| format!("YouTube poll retry request failed: {e}"))?;
                    let r_status = retry.status();
                    let r_body: Value =
                        retry.json().await.unwrap_or_else(|_| serde_json::json!({}));
                    if r_status.is_success()
                        && let Some(pid) = r_body
                            .get("id")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                    {
                        return Ok(pid.to_string());
                    }
                    let r_msg = r_body
                        .pointer("/error/message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown error");
                    return Err(format!(
                        "YouTube poll retry HTTP {}: {r_msg}",
                        r_status.as_u16()
                    ));
                }
            }
            return Err(format!("YouTube poll HTTP {}: {msg}", status.as_u16()));
        }
        let poll_id = body
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "YouTube poll response missing id".to_string())?;
        Ok(poll_id.to_string())
    }

    async fn close_any_active_youtube_poll_in(
        &self,
        token: &str,
        chat_id: &str,
    ) -> Result<Option<String>, String> {
        let url = format!(
            "https://youtube.googleapis.com/youtube/v3/liveChat/messages?liveChatId={chat_id}&part=snippet&maxResults=50"
        );
        let resp = self
            .http
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| format!("YouTube list messages failed: {e}"))?;
        if !resp.status().is_success() {
            return Ok(None);
        }
        let doc: Value = resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
        let Some(items) = doc.get("items").and_then(|v| v.as_array()) else {
            return Ok(None);
        };
        for item in items.iter().rev() {
            let is_poll =
                item.pointer("/snippet/type").and_then(|v| v.as_str()) == Some("pollEvent");
            let status = item
                .pointer("/snippet/pollDetails/status")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if is_poll && status.eq_ignore_ascii_case("active") {
                if let Some(pid) = item
                    .get("id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    let _ = self.close_youtube_poll(pid).await;
                    return Ok(Some(pid.to_string()));
                }
            }
        }
        Ok(None)
    }

    /// Closes an active YouTube Live Chat poll and returns the per-option vote tallies.
    pub async fn close_youtube_poll(&self, poll_id: &str) -> Result<Vec<u32>, String> {
        let token = crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http)
            .await
            .ok_or_else(|| "YouTube OAuth token unavailable".to_string())?;
        let url = format!(
            "https://youtube.googleapis.com/youtube/v3/liveChat/messages/transition?id={poll_id}&status=closed&part=snippet"
        );
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| format!("YouTube poll close request failed: {e}"))?;
        let status = resp.status();
        let body: Value = resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
        if !status.is_success() {
            let msg = body
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error");
            return Err(format!(
                "YouTube poll close HTTP {}: {msg}",
                status.as_u16()
            ));
        }
        let tallies = body
            .pointer("/snippet/pollDetails/metadata/options")
            .and_then(|v| v.as_array())
            .map(|opts| {
                opts.iter()
                    .map(|o| {
                        o.get("tally")
                            .and_then(|t| {
                                t.as_u64()
                                    .or_else(|| t.as_str().and_then(|s| s.parse().ok()))
                            })
                            .unwrap_or(0) as u32
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(tallies)
    }

    /// Posts a plain text message into the active YouTube Live Chat.
    pub async fn send_youtube_chat(&self, text: &str) -> Result<(), String> {
        let clean: String = text
            .replace(['\r', '\n'], " ")
            .trim()
            .chars()
            .take(198)
            .collect();
        if clean.is_empty() {
            return Ok(());
        }
        let token = crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http)
            .await
            .ok_or_else(|| "YouTube OAuth token unavailable".to_string())?;
        let (_, chat_id) = self
            .fetch_active_youtube_broadcast(&token)
            .await
            .map_err(|_| "Failed to query active YouTube broadcast".to_string())?
            .filter(|(_, cid)| !cid.is_empty())
            .ok_or_else(|| "No active YouTube live broadcast chat found".to_string())?;
        let payload = serde_json::json!({
            "snippet": {
                "liveChatId": chat_id,
                "type": "textMessageEvent",
                "textMessageDetails": {
                    "messageText": clean
                }
            }
        });
        let resp = self
            .http
            .post("https://youtube.googleapis.com/youtube/v3/liveChat/messages?part=snippet")
            .bearer_auth(&token)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("YouTube chat send failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("YouTube chat send HTTP {}", resp.status().as_u16()));
        }
        Ok(())
    }

    pub fn format_command_reply(&self, text: &str) -> Option<Vec<String>> {
        let cmd = text.split_whitespace().next()?.to_ascii_lowercase();
        match cmd.as_str() {
            "!sources" | "!data" => Some(vec![
                "Live Data Sources:".to_string(),
                "• BGP Routing: RIPE RIS Live (https://ris-live.ripe.net) & RouteViews (https://routeviews.org)".to_string(),
                "• Outages & Security: Cloudflare Radar (https://radar.cloudflare.com) & CISA KEV (https://www.cisa.gov/known-exploited-vulnerabilities-catalog)".to_string(),
                "• Subsea Cables & IXPs: https://map.kmcd.dev | Live Map Hub: https://livemap.kmcd.dev".to_string(),
            ]),
            "!map" | "!site" => Some(vec![
                "Watch live & download soundtracks: https://livemap.kmcd.dev".to_string(),
                "Interactive Internet Map (subsea cables & IXPs): https://map.kmcd.dev".to_string(),
            ]),
            "!github" | "!source" | "!code" => Some(vec![
                "Open source (Rust + WebGL2 + ConnectRPC + Csound 7): https://github.com/sudorandom/livemap.kmcd.dev".to_string(),
            ]),
            "!music" | "!song" | "!track" => {
                let snap = self.audio.snapshot();
                if let Some(t) = snap.current_track() {
                    Some(vec![format!(
                        "Now playing: {} ({}, {} BPM) | Free Csound 7 soundtracks: https://livemap.kmcd.dev/#soundtracks",
                        t.title, t.genre, t.bpm
                    )])
                } else {
                    Some(vec![
                        "Original procedural Csound 7 soundtracks: https://livemap.kmcd.dev/#soundtracks".to_string(),
                    ])
                }
            }
            "!bgp" => Some(vec![
                "BGP (Border Gateway Protocol) is how 80,000+ networks exchange reachability across the internet.".to_string(),
                "Colors: Red = critical anomaly | Orange = route flaps | Purple = path hunting / DDoS blackholing | Blue = routine updates.".to_string(),
            ]),
            "!rpki" => Some(vec![
                "RPKI cryptographically validates whether an ASN is authorized to announce an IP prefix: Green = Valid | Red = Invalid | Grey = Unsigned.".to_string(),
            ]),
            "!help" | "!commands" => Some(vec![
                "Commands: !sources | !map | !music | !github | !bgp | !rpki".to_string(),
            ]),
            _ => None,
        }
    }

    async fn run_twitch_irc_loop(self: Arc<Self>) {
        loop {
            let summary = self.db.get_keys_summary();
            let channel = summary
                .twitch_channel
                .trim()
                .trim_start_matches('#')
                .to_ascii_lowercase();
            if channel.is_empty() {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                continue;
            }

            let oauth =
                crate::coordinator::oauth::get_valid_twitch_token(&self.db, &self.http).await;
            let ws_url = "wss://irc-ws.chat.twitch.tv:443";
            match tokio_tungstenite::connect_async(ws_url).await {
                Ok((mut ws, _)) => {
                    let _ = ws
                        .send(Message::Text(
                            "CAP REQ :twitch.tv/tags twitch.tv/commands".into(),
                        ))
                        .await;
                    let authed = if let Some(ref tok) = oauth {
                        let clean_tok = tok.trim();
                        let pass = if clean_tok.starts_with("oauth:") {
                            clean_tok.to_string()
                        } else {
                            format!("oauth:{clean_tok}")
                        };
                        let _ = ws.send(Message::Text(format!("PASS {pass}").into())).await;
                        let _ = ws
                            .send(Message::Text(format!("NICK {channel}").into()))
                            .await;
                        true
                    } else {
                        let _ = ws.send(Message::Text("PASS SCHMOOPIIE".into())).await;
                        let _ = ws.send(Message::Text("NICK justinfan42424".into())).await;
                        false
                    };
                    let _ = ws
                        .send(Message::Text(format!("JOIN #{channel}").into()))
                        .await;
                    log::info!(
                        "[Chat] Connected to Twitch IRC #{channel} (authenticated={authed})"
                    );

                    let mut twitch_out_rx = self.twitch_out_tx.subscribe();
                    let mut keepalive_tick =
                        tokio::time::interval(std::time::Duration::from_secs(45));
                    keepalive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    keepalive_tick.tick().await;
                    let mut last_rx = std::time::Instant::now();

                    'ws_loop: loop {
                        let frame = tokio::select! {
                            _ = keepalive_tick.tick() => {
                                if last_rx.elapsed() > std::time::Duration::from_secs(120) {
                                    log::warn!(
                                        "[Chat] Twitch IRC keepalive timeout (no server traffic for {}s); reconnecting",
                                        last_rx.elapsed().as_secs()
                                    );
                                    break 'ws_loop;
                                }
                                if let Err(err) = ws
                                    .send(Message::Text("PING :tmi.twitch.tv".into()))
                                    .await
                                {
                                    log::warn!("[Chat] Twitch IRC keepalive PING failed: {err}");
                                    break 'ws_loop;
                                }
                                continue;
                            }
                            out = twitch_out_rx.recv() => {
                                if let Ok(text) = out {
                                    if authed {
                                        if let Err(err) = ws
                                            .send(Message::Text(
                                                format!("PRIVMSG #{channel} :{text}").into(),
                                            ))
                                            .await
                                        {
                                            log::warn!("[Chat] Failed to send outbound Twitch IRC message: {err}");
                                            break 'ws_loop;
                                        }
                                    }
                                }
                                continue;
                            }
                            next = ws.next() => match next {
                                Some(f) => f,
                                None => break 'ws_loop,
                            }
                        };
                        last_rx = std::time::Instant::now();
                        let raw = match frame {
                            Ok(Message::Text(text)) => text,
                            Ok(Message::Ping(payload)) => {
                                let _ = ws.send(Message::Pong(payload)).await;
                                continue;
                            }
                            Ok(Message::Close(reason)) => {
                                log::warn!("[Chat] Twitch IRC closed connection: {reason:?}");
                                break;
                            }
                            Err(err) => {
                                log::warn!("[Chat] Twitch IRC read error: {err}");
                                break;
                            }
                            _ => continue,
                        };
                        for line in raw.lines() {
                            if let Some(rest) = line.strip_prefix("PING ") {
                                let _ = ws.send(Message::Text(format!("PONG {rest}").into())).await;
                                continue;
                            }
                            if line.contains(" RECONNECT") {
                                log::info!("[Chat] Twitch IRC requested RECONNECT");
                                break 'ws_loop;
                            }
                            if line.contains(" NOTICE ") {
                                log::warn!("[Chat] Twitch IRC NOTICE: {line}");
                                if line.contains("Login authentication failed")
                                    || line.contains("Improperly formatted auth")
                                {
                                    self.db.log_event(
                                        "chat",
                                        "error",
                                        "twitch-irc",
                                        &format!("Twitch IRC auth failed: {line}"),
                                        &serde_json::json!({ "channel": channel }),
                                    );
                                }
                                continue;
                            }
                            if line.contains(" JOIN #") {
                                log::info!("[Chat] Twitch IRC joined channel: {line}");
                                continue;
                            }
                            if let Some((summary_text, details_json)) = parse_twitch_mod_irc(line) {
                                log::info!("[Chat] Twitch MOD #{channel}: {summary_text}");
                                self.db.log_event(
                                    "chat",
                                    "warn",
                                    "twitch-mod",
                                    &summary_text,
                                    &details_json,
                                );
                                self.push_message(StoredChatMessage {
                                    id: Uuid::new_v4().to_string(),
                                    platform: "system".to_string(),
                                    author: "Twitch Mod".to_string(),
                                    author_badge: "MOD".to_string(),
                                    text: summary_text,
                                    timestamp: Utc::now().timestamp(),
                                    is_command: false,
                                });
                                continue;
                            }
                            if let Some(msg) = parse_twitch_privmsg(line) {
                                log::info!(
                                    "[Chat] Twitch PRIVMSG #{channel} <{}> {}",
                                    msg.author,
                                    msg.text
                                );
                                let reply_lines = if msg.is_command {
                                    self.format_command_reply(&msg.text)
                                } else {
                                    None
                                };
                                self.push_message(msg);
                                if let Some(lines) = reply_lines {
                                    for (idx, reply_line) in lines.iter().enumerate() {
                                        if idx > 0 {
                                            tokio::time::sleep(std::time::Duration::from_millis(
                                                150,
                                            ))
                                            .await;
                                        }
                                        if authed {
                                            if let Err(err) = ws
                                                .send(Message::Text(
                                                    format!("PRIVMSG #{channel} :{reply_line}")
                                                        .into(),
                                                ))
                                                .await
                                            {
                                                log::warn!(
                                                    "[Chat] Failed to send Twitch IRC reply: {err}"
                                                );
                                            }
                                        }
                                    }
                                    self.push_message(StoredChatMessage {
                                        id: Uuid::new_v4().to_string(),
                                        platform: "system".to_string(),
                                        author: "livemap-bot".to_string(),
                                        author_badge: "BOT".to_string(),
                                        text: lines.join("\n"),
                                        timestamp: Utc::now().timestamp(),
                                        is_command: false,
                                    });
                                }
                            }
                        }
                    }
                    log::info!("[Chat] Twitch IRC loop ended for #{channel}; reconnecting in 10s");
                }
                Err(err) => {
                    log::warn!("[Chat] Twitch IRC connect failed: {err}");
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        }
    }

    async fn run_twitch_eventsub_loop(self: Arc<Self>) {
        let mut next_ws_url = "wss://eventsub.wss.twitch.tv/ws".to_string();
        let mut logged_missing_scope = false;

        loop {
            let Some(token) =
                crate::coordinator::oauth::get_valid_twitch_token(&self.db, &self.http).await
            else {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            };
            let Some(client_id) = crate::coordinator::oauth::twitch_client_id(&self.db) else {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            };
            let bearer = token.trim().trim_start_matches("oauth:").to_string();

            // Resolve authenticated broadcaster user_id
            let user_id = match self
                .http
                .get("https://api.twitch.tv/helix/users")
                .header("Client-Id", &client_id)
                .bearer_auth(&bearer)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    resp.json::<Value>().await.ok().and_then(|j| {
                        j.pointer("/data/0/id")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                    })
                }
                _ => None,
            };
            let Some(broadcaster_id) = user_id else {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            };

            match tokio_tungstenite::connect_async(&next_ws_url).await {
                Ok((mut ws, _)) => {
                    let mut reconnect_url: Option<String> = None;
                    let mut scope_forbidden = false;

                    while let Some(frame) = ws.next().await {
                        let raw = match frame {
                            Ok(Message::Text(text)) => text,
                            Ok(Message::Ping(payload)) => {
                                let _ = ws.send(Message::Pong(payload)).await;
                                continue;
                            }
                            Ok(Message::Close(_)) | Err(_) => break,
                            _ => continue,
                        };
                        let Ok(json) = serde_json::from_str::<Value>(&raw) else {
                            continue;
                        };
                        let msg_type = json
                            .pointer("/metadata/message_type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match msg_type {
                            "session_welcome" => {
                                if let Some(session_id) =
                                    json.pointer("/payload/session/id").and_then(|v| v.as_str())
                                {
                                    let mut all_ok = true;
                                    for sub_type in
                                        ["automod.message.hold", "automod.message.update"]
                                    {
                                        let body = serde_json::json!({
                                            "type": sub_type,
                                            "version": "2",
                                            "condition": {
                                                "broadcaster_user_id": broadcaster_id,
                                                "moderator_user_id": broadcaster_id,
                                            },
                                            "transport": {
                                                "method": "websocket",
                                                "session_id": session_id,
                                            },
                                        });
                                        match self
                                            .http
                                            .post("https://api.twitch.tv/helix/eventsub/subscriptions")
                                            .header("Client-Id", &client_id)
                                            .bearer_auth(&bearer)
                                            .json(&body)
                                            .send()
                                            .await
                                        {
                                            Ok(r) if r.status().is_success() => {}
                                            Ok(r) if r.status().as_u16() == 403 => {
                                                all_ok = false;
                                                scope_forbidden = true;
                                                if !logged_missing_scope {
                                                    logged_missing_scope = true;
                                                    self.db.log_event(
                                                        "chat",
                                                        "warn",
                                                        "twitch-automod",
                                                        "Twitch AutoMod logging needs reconnecting Twitch OAuth once to grant moderator:manage:automod",
                                                        &serde_json::json!({ "subscription": sub_type }),
                                                    );
                                                }
                                                break;
                                            }
                                            Ok(r) => {
                                                all_ok = false;
                                                log::warn!(
                                                    "[Chat] Twitch EventSub {sub_type} failed (HTTP {})",
                                                    r.status()
                                                );
                                            }
                                            Err(err) => {
                                                all_ok = false;
                                                log::warn!(
                                                    "[Chat] Twitch EventSub {sub_type} error: {err}"
                                                );
                                            }
                                        }
                                    }
                                    if all_ok {
                                        logged_missing_scope = false;
                                        log::info!(
                                            "[Chat] Subscribed to Twitch EventSub AutoMod holds/updates"
                                        );
                                    }
                                    if scope_forbidden {
                                        break;
                                    }
                                }
                            }
                            "session_reconnect" => {
                                if let Some(url) = json
                                    .pointer("/payload/session/reconnect_url")
                                    .and_then(|v| v.as_str())
                                {
                                    reconnect_url = Some(url.to_string());
                                    break;
                                }
                            }
                            "notification" => {
                                if let Some((summary_text, details_json)) =
                                    format_automod_eventsub_notification(&json)
                                {
                                    log::info!("[Chat] Twitch AutoMod: {summary_text}");
                                    self.db.log_event(
                                        "chat",
                                        "warn",
                                        "twitch-automod",
                                        &summary_text,
                                        &details_json,
                                    );
                                    self.push_message(StoredChatMessage {
                                        id: Uuid::new_v4().to_string(),
                                        platform: "system".to_string(),
                                        author: "Twitch AutoMod".to_string(),
                                        author_badge: "MOD".to_string(),
                                        text: summary_text,
                                        timestamp: Utc::now().timestamp(),
                                        is_command: false,
                                    });
                                }
                            }
                            _ => {}
                        }
                    }

                    if let Some(url) = reconnect_url {
                        next_ws_url = url;
                        continue;
                    }
                    next_ws_url = "wss://eventsub.wss.twitch.tv/ws".to_string();
                    if scope_forbidden {
                        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
                        continue;
                    }
                }
                Err(err) => {
                    log::warn!("[Chat] Twitch EventSub connect failed: {err}");
                    next_ws_url = "wss://eventsub.wss.twitch.tv/ws".to_string();
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        }
    }

    async fn run_youtube_chat_loop(self: Arc<Self>) {
        let mut page_token = String::new();
        // (video_id, live_chat_id, fetched_at)
        let mut cached_chat_id: Option<(String, String, std::time::Instant)> = None;
        let mut quota_blocked_until: Option<std::time::Instant> = None;
        let mut innertube_session: Option<InnerTubeSession> = None;
        let mut last_video_check = std::time::Instant::now()
            .checked_sub(std::time::Duration::from_secs(600))
            .unwrap_or_else(std::time::Instant::now);

        loop {
            let token =
                crate::coordinator::oauth::get_valid_youtube_token(&self.db, &self.http).await;

            // Periodically verify whether our active YouTube video changed (every 3 minutes)
            // when running an active InnerTube session, or resolve immediately when detached.
            if innertube_session.is_none()
                || last_video_check.elapsed() >= std::time::Duration::from_secs(180)
            {
                last_video_check = std::time::Instant::now();
                let resolved_vid = self
                    .resolve_active_youtube_video_id(
                        token.as_deref(),
                        &mut cached_chat_id,
                        &mut quota_blocked_until,
                    )
                    .await;

                if let Some(vid) = resolved_vid {
                    let needs_attach = innertube_session
                        .as_ref()
                        .map(|s| s.video_id != vid)
                        .unwrap_or(true);
                    if needs_attach {
                        match self.bootstrap_innertube_chat(&vid).await {
                            Ok(sess) => {
                                log::info!(
                                    "[Chat] Connected zero-quota YouTube InnerTube live chat for video={vid}"
                                );
                                *self.active_youtube_video_id.write() = Some(vid.clone());
                                let _ = self.db.set_setting_json("active_youtube_video_id", &vid);
                                innertube_session = Some(sess);
                            }
                            Err(err) => {
                                log::warn!(
                                    "[Chat] YouTube InnerTube attach failed for video={vid}: {err}"
                                );
                                *self.active_youtube_video_id.write() = None;
                                innertube_session = None;
                            }
                        }
                    }
                } else {
                    *self.active_youtube_video_id.write() = None;
                    innertube_session = None;
                }
            }

            // Primary path: zero-quota YouTube InnerTube live chat (~3s latency, read-only)
            if let Some(ref mut sess) = innertube_session {
                match self.poll_innertube_chat(sess).await {
                    Ok((messages, delay_ms)) => {
                        for msg in messages {
                            self.push_message(msg);
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                        continue;
                    }
                    Err(err) => {
                        log::info!(
                            "[Chat] YouTube InnerTube session ended for video={}: {err}",
                            sess.video_id
                        );
                        *self.active_youtube_video_id.write() = None;
                        innertube_session = None;
                        // Force re-discovery on next tick after a brief pause
                        last_video_check = std::time::Instant::now()
                            .checked_sub(std::time::Duration::from_secs(600))
                            .unwrap_or_else(std::time::Instant::now);
                        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                        continue;
                    }
                }
            }

            // Fallback path: quota-safe YouTube Data API polling (75s floor) when InnerTube
            // cannot attach (for example, private/members-only broadcasts).
            let Some(token) = token else {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            };
            if quota_blocked_until.is_some_and(|until| std::time::Instant::now() < until) {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                continue;
            }

            let chat_id = if let Some((_, ref id, fetched_at)) = cached_chat_id
                && !id.is_empty()
                && fetched_at.elapsed() < std::time::Duration::from_secs(600)
            {
                id.clone()
            } else {
                match self.fetch_active_youtube_broadcast(&token).await {
                    Ok(Some((vid, id))) if !id.is_empty() => {
                        if !vid.trim().is_empty() {
                            let clean_vid = vid.trim().to_string();
                            *self.active_youtube_video_id.write() = Some(clean_vid.clone());
                            let _ = self
                                .db
                                .set_setting_json("active_youtube_video_id", &clean_vid);
                        }
                        cached_chat_id = Some((vid, id.clone(), std::time::Instant::now()));
                        id
                    }
                    Ok(_) => {
                        *self.active_youtube_video_id.write() = None;
                        cached_chat_id = None;
                        page_token.clear();
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                        continue;
                    }
                    Err(is_quota) => {
                        cached_chat_id = None;
                        if is_quota {
                            quota_blocked_until = Some(
                                std::time::Instant::now() + std::time::Duration::from_secs(1800),
                            );
                            log::warn!(
                                "[Chat] YouTube Data API quota exceeded; pausing Data API fallback for 30m"
                            );
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                        continue;
                    }
                }
            };

            let mut url = format!(
                "https://www.googleapis.com/youtube/v3/liveChat/messages?liveChatId={chat_id}&part=snippet,authorDetails&maxResults=50"
            );
            if !page_token.is_empty() {
                url.push_str(&format!("&pageToken={page_token}"));
            }

            match self.http.get(&url).bearer_auth(&token).send().await {
                Ok(resp) if resp.status().is_success() => {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(next_tok) = json.get("nextPageToken").and_then(|v| v.as_str()) {
                            page_token = next_tok.to_string();
                        }
                        if let Some(items) = json.get("items").and_then(|v| v.as_array()) {
                            for item in items {
                                let id = item
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or_default()
                                    .to_string();
                                let text = item
                                    .pointer("/snippet/displayMessage")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or_default()
                                    .to_string();
                                let author = item
                                    .pointer("/authorDetails/displayName")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("YouTube Viewer")
                                    .to_string();
                                if id.is_empty() || text.is_empty() {
                                    continue;
                                }
                                let is_cmd = text.trim_start().starts_with('!');
                                let badge = if item
                                    .pointer("/authorDetails/isChatOwner")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false)
                                {
                                    "OWNER"
                                } else if item
                                    .pointer("/authorDetails/isChatModerator")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false)
                                {
                                    "MOD"
                                } else {
                                    ""
                                };
                                self.push_message(StoredChatMessage {
                                    id,
                                    platform: "youtube".to_string(),
                                    author,
                                    author_badge: badge.to_string(),
                                    text: text.clone(),
                                    timestamp: Utc::now().timestamp(),
                                    is_command: is_cmd,
                                });
                            }
                        }
                        // Quota-safe minimum 75s poll (<= 5,760 units/day at 5 units/call)
                        let poll_ms = json
                            .get("pollingIntervalMillis")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(75_000)
                            .max(75_000);
                        tokio::time::sleep(std::time::Duration::from_millis(poll_ms)).await;
                        continue;
                    }
                }
                Ok(resp) if resp.status().as_u16() == 403 => {
                    let body = resp.text().await.unwrap_or_default();
                    let is_quota = body.contains("quotaExceeded");
                    cached_chat_id = None;
                    if is_quota {
                        quota_blocked_until =
                            Some(std::time::Instant::now() + std::time::Duration::from_secs(1800));
                        log::warn!(
                            "[Chat] YouTube Data API quota exceeded; pausing Data API fallback for 30m"
                        );
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                        continue;
                    }
                }
                Ok(resp) if resp.status().as_u16() == 404 => {
                    *self.active_youtube_video_id.write() = None;
                    cached_chat_id = None;
                    page_token.clear();
                }
                _ => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(75)).await;
        }
    }

    async fn resolve_active_youtube_video_id(
        &self,
        token: Option<&str>,
        cached_chat_id: &mut Option<(String, String, std::time::Instant)>,
        quota_blocked_until: &mut Option<std::time::Instant>,
    ) -> Option<String> {
        // 1. Zero-quota: check broadcast IDs already managed/bound by the coordinator
        if let Some(outputs) = self.db.get_setting_json::<Vec<Value>>("configured_outputs") {
            for o in outputs {
                if o.get("kind").and_then(|v| v.as_str()) != Some("youtube") {
                    continue;
                }
                if let Some(oid) = o.get("id").and_then(|v| v.as_str())
                    && let Some(bid) = self
                        .db
                        .get_setting_json::<String>(&format!("output_broadcast_id:{oid}"))
                    && !bid.trim().is_empty()
                {
                    return Some(bid.trim().to_string());
                }
            }
        }

        // 2. Zero-quota: resolve public live stream via channel /live redirect
        let channel_id = self.db.get_keys_summary().youtube_channel_id;
        if !channel_id.trim().is_empty() {
            let live_url = format!("https://www.youtube.com/channel/{}/live", channel_id.trim());
            if let Ok(resp) = self
                .http
                .get(&live_url)
                .header(reqwest::header::USER_AGENT, YOUTUBE_WEB_UA)
                .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
                .send()
                .await
                && resp.status().is_success()
                && let Ok(html) = resp.text().await
                && let Some(vid) = extract_canonical_video_id(&html)
            {
                return Some(vid);
            }
        }

        // 3. Cached Data API broadcast lookup (covers unlisted broadcasts started outside coordinator)
        if let Some((vid, _, fetched_at)) = cached_chat_id.as_ref()
            && !vid.is_empty()
            && fetched_at.elapsed() < std::time::Duration::from_secs(900)
        {
            return Some(vid.clone());
        }

        // 4. Rare 1-unit Data API lookup when not quota-blocked
        if quota_blocked_until.is_some_and(|until| std::time::Instant::now() < until) {
            return None;
        }
        let token = token?;
        match self.fetch_active_youtube_broadcast(token).await {
            Ok(Some((vid, chat_id))) if !vid.is_empty() => {
                *cached_chat_id = Some((vid.clone(), chat_id, std::time::Instant::now()));
                Some(vid)
            }
            Ok(_) => None,
            Err(is_quota) => {
                if is_quota {
                    *quota_blocked_until =
                        Some(std::time::Instant::now() + std::time::Duration::from_secs(1800));
                    log::warn!(
                        "[Chat] YouTube Data API quota exceeded during broadcast discovery; backing off 30m"
                    );
                }
                None
            }
        }
    }

    async fn bootstrap_innertube_chat(&self, video_id: &str) -> Result<InnerTubeSession, String> {
        let url = format!("https://www.youtube.com/live_chat?is_popout=1&v={video_id}");
        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::USER_AGENT, YOUTUBE_WEB_UA)
            .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .send()
            .await
            .map_err(|e| format!("HTTP error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let html = resp
            .text()
            .await
            .map_err(|e| format!("body read error: {e}"))?;
        let api_key = extract_json_string_value(&html, "INNERTUBE_API_KEY")
            .ok_or_else(|| "missing INNERTUBE_API_KEY in live_chat HTML".to_string())?;
        let client_version = extract_json_string_value(&html, "INNERTUBE_CLIENT_VERSION")
            .unwrap_or_else(|| "2.20260101.00.00".to_string());
        let continuation = extract_innertube_initial_continuation(&html).ok_or_else(|| {
            "no live chat continuation token found (chat may be disabled)".to_string()
        })?;

        Ok(InnerTubeSession {
            video_id: video_id.to_string(),
            api_key,
            client_version,
            continuation,
            is_bootstrap: true,
        })
    }

    async fn poll_innertube_chat(
        &self,
        session: &mut InnerTubeSession,
    ) -> Result<(Vec<StoredChatMessage>, u64), String> {
        let url = format!(
            "https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key={}",
            session.api_key
        );
        let payload = serde_json::json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": session.client_version,
                }
            },
            "continuation": session.continuation,
        });
        let resp = self
            .http
            .post(&url)
            .header(reqwest::header::USER_AGENT, YOUTUBE_WEB_UA)
            .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("HTTP error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let json: Value = resp
            .json()
            .await
            .map_err(|e| format!("JSON decode error: {e}"))?;
        let lcc = json
            .pointer("/continuationContents/liveChatContinuation")
            .ok_or_else(|| "missing liveChatContinuation".to_string())?;

        let mut messages = Vec::new();
        if let Some(actions) = lcc.get("actions").and_then(|v| v.as_array()) {
            for action in actions {
                if let Some(msg) = parse_innertube_action(action) {
                    messages.push(msg);
                }
            }
        }

        let (next_cont, timeout_ms) = extract_innertube_next_continuation(lcc)
            .ok_or_else(|| "no next continuation (broadcast or chat ended)".to_string())?;
        session.continuation = next_cont;
        session.is_bootstrap = false;

        // Clamp poll interval to 2.5s - 4.0s for responsive live chat at zero Data API quota.
        let delay_ms = timeout_ms.clamp(2_500, 4_000);
        Ok((messages, delay_ms))
    }

    async fn fetch_active_youtube_broadcast(
        &self,
        token: &str,
    ) -> Result<Option<(String, String)>, bool> {
        let resp = self
            .http
            .get("https://www.googleapis.com/youtube/v3/liveBroadcasts?broadcastStatus=active&part=id,snippet")
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| false)?;
        if resp.status().as_u16() == 403 {
            let body = resp.text().await.unwrap_or_default();
            return Err(body.contains("quotaExceeded"));
        }
        if !resp.status().is_success() {
            return Err(false);
        }
        let json: Value = resp.json().await.map_err(|_| false)?;
        let Some(item) = json.pointer("/items/0") else {
            return Ok(None);
        };
        let vid = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let chat_id = item
            .pointer("/snippet/liveChatId")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if vid.is_empty() && chat_id.is_empty() {
            Ok(None)
        } else {
            Ok(Some((vid, chat_id)))
        }
    }

    /// Watches collector outages & CVEs and announces newly detected incidents into unified chat
    /// (deduped persistently via SQLite `announced_items`) plus periodic helpful reminders.
    async fn run_event_announcer_loop(self: Arc<Self>) {
        let periodic_tips = [
            "Interactive Internet Map: https://map.kmcd.dev | Stream soundtracks: https://livemap.kmcd.dev/#soundtracks",
            "Type !sources to see our live BGP/outage data feeds, or !music to see the current procedural Csound track.",
            "Every pulse on the map is a real-time BGP update from RIPE RIS Live and RouteViews. Source code: https://github.com/sudorandom/livemap.kmcd.dev",
        ];
        let mut tip_idx = 0usize;
        let mut ticks = 0u64;

        let mut interval = tokio::time::interval(std::time::Duration::from_secs(120));
        loop {
            interval.tick().await;
            ticks += 1;

            // Check newly added CISA KEVs
            let vuln_url = format!(
                "{}/livemap.v1.LiveMapService/GetRecentVulnerabilities",
                self.collector_url.trim_end_matches('/')
            );
            if let Ok(resp) = self
                .http
                .post(&vuln_url)
                .json(&serde_json::json!({}))
                .send()
                .await
                && let Ok(json) = resp.json::<Value>().await
                && let Some(vulns) = json.get("vulnerabilities").and_then(|v| v.as_array())
            {
                for v in vulns.iter().take(6) {
                    let cve = v.get("cveId").and_then(|s| s.as_str()).unwrap_or_default();
                    let name = v.get("name").and_then(|s| s.as_str()).unwrap_or_default();
                    if cve.is_empty() || self.db.was_announced_recently("chat_cve", cve, 7 * 86400)
                    {
                        continue;
                    }
                    let score = v
                        .get("cvssScore")
                        .and_then(|s| s.as_f64())
                        .map(|n| format!(" (CVSS {n:.1})"))
                        .unwrap_or_default();
                    let text = format!(
                        "[CVE Alert] {cve}{score}: {name} | https://nvd.nist.gov/vuln/detail/{cve}"
                    );
                    self.db.mark_announced("chat_cve", cve, &text);
                    self.push_message(StoredChatMessage {
                        id: Uuid::new_v4().to_string(),
                        platform: "system".to_string(),
                        author: "alert-feed".to_string(),
                        author_badge: "CVE".to_string(),
                        text,
                        timestamp: Utc::now().timestamp(),
                        is_command: false,
                    });
                }
            }

            // Check newly detected Cloudflare Radar outages
            let cf_url = format!(
                "{}/livemap.v1.LiveMapService/GetCloudflareOutages",
                self.collector_url.trim_end_matches('/')
            );
            if let Ok(resp) = self
                .http
                .post(&cf_url)
                .json(&serde_json::json!({}))
                .send()
                .await
                && let Ok(json) = resp.json::<Value>().await
                && let Some(outages) = json.get("outages").and_then(|v| v.as_array())
            {
                for o in outages.iter().take(10) {
                    let ongoing = o.get("ongoing").and_then(|b| b.as_bool()).unwrap_or(false);
                    let id = o.get("id").and_then(|s| s.as_str()).unwrap_or_default();
                    if !ongoing
                        || id.is_empty()
                        || self.db.was_announced_recently("chat_outage", id, 3 * 86400)
                    {
                        continue;
                    }
                    let scope = o
                        .get("scope")
                        .and_then(|s| s.as_str())
                        .unwrap_or("Regional outage");
                    let cause = o
                        .get("outageCause")
                        .and_then(|s| s.as_str())
                        .unwrap_or("DISRUPTION");
                    let link = o
                        .get("linkedUrl")
                        .and_then(|s| s.as_str())
                        .unwrap_or("https://radar.cloudflare.com/outage-center");
                    let text = format!("[Outage] {scope} ({cause}) | Follow-up: {link}");
                    self.db.mark_announced("chat_outage", id, &text);
                    self.push_message(StoredChatMessage {
                        id: Uuid::new_v4().to_string(),
                        platform: "system".to_string(),
                        author: "alert-feed".to_string(),
                        author_badge: "OUTAGE".to_string(),
                        text,
                        timestamp: Utc::now().timestamp(),
                        is_command: false,
                    });
                }
            }

            // Periodic chat reminder every 30 minutes (15 ticks * 120s)
            if ticks.is_multiple_of(15) {
                let tip = periodic_tips[tip_idx % periodic_tips.len()];
                tip_idx += 1;
                self.push_message(StoredChatMessage {
                    id: Uuid::new_v4().to_string(),
                    platform: "system".to_string(),
                    author: "livemap-bot".to_string(),
                    author_badge: "INFO".to_string(),
                    text: tip.to_string(),
                    timestamp: Utc::now().timestamp(),
                    is_command: false,
                });
            }
        }
    }
}

fn format_ntfy_actions_header(actions: &[NtfyAction]) -> Option<String> {
    let mut parts = Vec::new();
    for action in actions {
        if parts.len() >= 3 {
            break;
        }
        let label: String = action
            .label
            .chars()
            .filter(|&c| !c.is_control() && c != ',' && c != ';')
            .collect();
        let label = label.trim();
        let url: String = action
            .url
            .chars()
            .filter(|&c| !c.is_control() && c != ',' && c != ';' && !c.is_whitespace())
            .collect();
        if label.is_empty() || url.is_empty() {
            continue;
        }
        parts.push(format!("view, {label}, {url}"));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("; "))
    }
}

fn youtube_chat_and_stream_urls(
    video_id: Option<&str>,
    channel_id: &str,
) -> (Option<String>, Option<String>) {
    if let Some(vid) = video_id.map(str::trim).filter(|s| !s.is_empty()) {
        return (
            Some(format!(
                "https://www.youtube.com/live_chat?is_popout=1&v={vid}"
            )),
            Some(format!("https://www.youtube.com/watch?v={vid}")),
        );
    }
    let ch = channel_id.trim();
    if !ch.is_empty() {
        return (
            None,
            Some(format!("https://www.youtube.com/channel/{ch}/live")),
        );
    }
    (None, None)
}

fn twitch_chat_and_stream_urls(twitch_channel: &str) -> (Option<String>, Option<String>) {
    let ch = twitch_channel
        .trim()
        .trim_start_matches('#')
        .to_ascii_lowercase();
    if ch.is_empty() {
        return (None, None);
    }
    (
        Some(format!("https://www.twitch.tv/popout/{ch}/chat")),
        Some(format!("https://www.twitch.tv/{ch}")),
    )
}

fn build_chat_notification_links(
    platform: &str,
    youtube_video_id: Option<&str>,
    youtube_channel_id: &str,
    twitch_channel: &str,
    dashboard_url: Option<&str>,
) -> NtfyLinks {
    let dash = dashboard_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (chat_url, stream_url) = match platform {
        "youtube" => youtube_chat_and_stream_urls(youtube_video_id, youtube_channel_id),
        "twitch" => twitch_chat_and_stream_urls(twitch_channel),
        _ => (None, None),
    };

    let click_url = chat_url
        .clone()
        .or_else(|| stream_url.clone())
        .or_else(|| dash.clone());

    let mut actions = Vec::new();
    if let Some(u) = chat_url {
        actions.push(NtfyAction {
            label: "Open Chat".to_string(),
            url: u,
        });
    }
    if let Some(u) = stream_url {
        actions.push(NtfyAction {
            label: "Open Stream".to_string(),
            url: u,
        });
    }
    if let Some(u) = dash {
        actions.push(NtfyAction {
            label: "Dashboard".to_string(),
            url: u,
        });
    }

    NtfyLinks { click_url, actions }
}

fn build_stream_alert_links(stream_url: Option<&str>, dashboard_url: Option<&str>) -> NtfyLinks {
    let stream = stream_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let dash = dashboard_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let click_url = stream.clone().or_else(|| dash.clone());
    let mut actions = Vec::new();
    if let Some(u) = stream {
        actions.push(NtfyAction {
            label: "Open Stream".to_string(),
            url: u,
        });
    }
    if let Some(u) = dash {
        actions.push(NtfyAction {
            label: "Dashboard".to_string(),
            url: u,
        });
    }

    NtfyLinks { click_url, actions }
}

fn build_test_notification_links(
    youtube_video_id: Option<&str>,
    youtube_channel_id: &str,
    twitch_channel: &str,
    dashboard_url: Option<&str>,
) -> NtfyLinks {
    let mut actions = Vec::new();
    let (yt_chat, yt_stream) = youtube_chat_and_stream_urls(youtube_video_id, youtube_channel_id);
    if let Some(u) = yt_chat {
        actions.push(NtfyAction {
            label: "YouTube Chat".to_string(),
            url: u,
        });
    } else if let Some(u) = yt_stream {
        actions.push(NtfyAction {
            label: "YouTube Stream".to_string(),
            url: u,
        });
    }

    let (tw_chat, tw_stream) = twitch_chat_and_stream_urls(twitch_channel);
    if let Some(u) = tw_chat {
        actions.push(NtfyAction {
            label: "Twitch Chat".to_string(),
            url: u,
        });
    } else if let Some(u) = tw_stream {
        actions.push(NtfyAction {
            label: "Twitch Stream".to_string(),
            url: u,
        });
    }

    if let Some(u) = dashboard_url.map(str::trim).filter(|s| !s.is_empty()) {
        actions.push(NtfyAction {
            label: "Dashboard".to_string(),
            url: u.to_string(),
        });
    }

    let click_url = actions.first().map(|a| a.url.clone());
    NtfyLinks { click_url, actions }
}

fn should_notify_chat_message(
    msg: &StoredChatMessage,
    cfg: &ChatNotifySettings,
    twitch_channel: &str,
    youtube_channel_title: &str,
) -> bool {
    if !matches!(msg.platform.as_str(), "youtube" | "twitch") {
        return false;
    }
    let text_trimmed = msg.text.trim();
    if text_trimmed.is_empty() {
        return false;
    }
    if text_trimmed.starts_with("[POLL ANSWER]") || text_trimmed.starts_with("[LIVE POLL") {
        return false;
    }
    if matches!(
        msg.author_badge.as_str(),
        "OWNER" | "BOT" | "POLL" | "CVE" | "OUTAGE" | "INFO"
    ) {
        return false;
    }
    let author_lc = msg.author.trim().to_ascii_lowercase();
    if matches!(
        author_lc.as_str(),
        "livemap-bot"
            | "alert-feed"
            | "poll-bot"
            | "bot"
            | "streamelements"
            | "nightbot"
            | "moobot"
            | "fossabot"
            | "streamlabs"
    ) {
        return false;
    }
    let tw_lc = twitch_channel
        .trim()
        .trim_start_matches('#')
        .to_ascii_lowercase();
    if !tw_lc.is_empty() && (author_lc == tw_lc || author_lc == format!("@{tw_lc}")) {
        return false;
    }
    let yt_lc = youtube_channel_title.trim().to_ascii_lowercase();
    let yt_base = yt_lc.split('(').next().unwrap_or("").trim();
    if !yt_lc.is_empty()
        && (author_lc == yt_lc
            || yt_lc.contains(&format!("({author_lc})"))
            || (!yt_base.is_empty()
                && (author_lc == yt_base || author_lc == format!("@{yt_base}"))))
    {
        return false;
    }
    if cfg.ignore_commands
        && (msg.is_command || crate::coordinator::polls::parse_chat_vote(text_trimmed).is_some())
    {
        return false;
    }
    true
}

fn parse_twitch_privmsg(line: &str) -> Option<StoredChatMessage> {
    if !line.contains(" PRIVMSG ") {
        return None;
    }
    let mut display_name = String::new();
    let mut badge = String::new();
    let mut msg_id = Uuid::new_v4().to_string();

    let rest = if let Some(stripped) = line.strip_prefix('@') {
        let (tags, after) = stripped.split_once(' ')?;
        for tag in tags.split(';') {
            if let Some((k, v)) = tag.split_once('=') {
                match k {
                    "display-name" if !v.is_empty() => display_name = v.to_string(),
                    "id" if !v.is_empty() => msg_id = v.to_string(),
                    "badges" => {
                        if v.contains("broadcaster") {
                            badge = "OWNER".to_string();
                        } else if v.contains("moderator") {
                            badge = "MOD".to_string();
                        } else if v.contains("vip") {
                            badge = "VIP".to_string();
                        }
                    }
                    _ => {}
                }
            }
        }
        after
    } else {
        line
    };

    if display_name.is_empty()
        && let Some(stripped) = rest.strip_prefix(':')
        && let Some((nick, _)) = stripped.split_once('!')
    {
        display_name = nick.to_string();
    }

    let (_, text_part) = rest.split_once(" PRIVMSG ")?;
    let (_, message_text) = text_part.split_once(" :")?;
    let trimmed = message_text.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    let is_command = trimmed.starts_with('!');

    Some(StoredChatMessage {
        id: msg_id,
        platform: "twitch".to_string(),
        author: if display_name.is_empty() {
            "Twitch Viewer".to_string()
        } else {
            display_name
        },
        author_badge: badge,
        text: trimmed,
        timestamp: Utc::now().timestamp(),
        is_command,
    })
}

const YOUTUBE_WEB_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

struct InnerTubeSession {
    video_id: String,
    api_key: String,
    client_version: String,
    continuation: String,
    is_bootstrap: bool,
}

fn extract_canonical_video_id(html: &str) -> Option<String> {
    let marker = "<link rel=\"canonical\" href=\"https://www.youtube.com/watch?v=";
    let rest = html.split_once(marker)?.1;
    let vid = rest.split('"').next()?.trim();
    if vid.len() >= 6
        && vid.len() <= 32
        && vid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(vid.to_string())
    } else {
        None
    }
}

fn extract_json_string_value(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let rest = text.split_once(&needle)?.1;
    let val = rest.split('"').next()?;
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn extract_innertube_initial_continuation(html: &str) -> Option<String> {
    for kind in [
        "\"invalidationContinuationData\":{",
        "\"timedContinuationData\":{",
        "\"reloadContinuationData\":{",
    ] {
        if let Some((_, rest)) = html.split_once(kind) {
            let window = &rest[..rest.len().min(2048)];
            if let Some(tok) = extract_json_string_value(window, "continuation") {
                return Some(tok);
            }
        }
    }
    None
}

fn extract_innertube_next_continuation(lcc: &Value) -> Option<(String, u64)> {
    let conts = lcc.get("continuations")?.as_array()?;
    for c in conts {
        for key in [
            "invalidationContinuationData",
            "timedContinuationData",
            "liveChatReplayContinuationData",
            "reloadContinuationData",
        ] {
            if let Some(obj) = c.get(key)
                && let Some(tok) = obj.get("continuation").and_then(|v| v.as_str())
                && !tok.is_empty()
            {
                let timeout_ms = obj
                    .get("timeoutMs")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(3_000);
                return Some((tok.to_string(), timeout_ms));
            }
        }
    }
    None
}

fn render_innertube_runs(runs: &[Value]) -> String {
    let mut out = String::new();
    for run in runs {
        if let Some(t) = run.get("text").and_then(|v| v.as_str()) {
            out.push_str(t);
        } else if let Some(emoji) = run.get("emoji") {
            if let Some(shortcut) = emoji
                .pointer("/shortcuts/0")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                out.push_str(shortcut);
            } else if let Some(label) = emoji
                .pointer("/image/accessibility/accessibilityData/label")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                out.push_str(label);
            } else if let Some(id) = emoji.get("emojiId").and_then(|v| v.as_str()) {
                out.push_str(id);
            }
        }
    }
    out
}

fn extract_innertube_badge(renderer: &Value) -> String {
    let Some(badges) = renderer.get("authorBadges").and_then(|v| v.as_array()) else {
        return String::new();
    };
    for b in badges {
        let Some(br) = b.get("liveChatAuthorBadgeRenderer") else {
            continue;
        };
        if let Some(icon) = br.pointer("/icon/iconType").and_then(|v| v.as_str()) {
            match icon {
                "OWNER" => return "OWNER".to_string(),
                "MODERATOR" => return "MOD".to_string(),
                "VERIFIED" => return "VERIFIED".to_string(),
                _ => {}
            }
        }
        if br.get("customThumbnail").is_some() {
            return "MEMBER".to_string();
        }
    }
    String::new()
}

fn parse_innertube_action(action: &Value) -> Option<StoredChatMessage> {
    let item = action.pointer("/addChatItemAction/item")?;
    let (renderer, paid_prefix) = if let Some(r) = item.get("liveChatTextMessageRenderer") {
        (r, None)
    } else {
        let r = item.get("liveChatPaidMessageRenderer")?;
        let amount = r
            .pointer("/purchaseAmountText/simpleText")
            .and_then(|v| v.as_str())
            .unwrap_or("Super Chat");
        (r, Some(format!("[{amount}] ")))
    };

    let id = renderer.get("id").and_then(|v| v.as_str())?.to_string();
    if id.is_empty() {
        return None;
    }

    let author = renderer
        .pointer("/authorName/simpleText")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            renderer
                .pointer("/authorName/runs")
                .and_then(|v| v.as_array())
                .map(|runs| render_innertube_runs(runs))
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "YouTube Viewer".to_string());

    let raw_text = renderer
        .pointer("/message/runs")
        .and_then(|v| v.as_array())
        .map(|runs| render_innertube_runs(runs))
        .unwrap_or_default();
    let text = match paid_prefix {
        Some(prefix) => format!("{prefix}{raw_text}").trim().to_string(),
        None => raw_text.trim().to_string(),
    };
    if text.is_empty() {
        return None;
    }

    let timestamp = renderer
        .get("timestampUsec")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<i64>().ok())
        .map(|us| us / 1_000_000)
        .filter(|&ts| ts > 1_600_000_000)
        .unwrap_or_else(|| Utc::now().timestamp());

    let badge = extract_innertube_badge(renderer);
    let is_command = text.trim_start().starts_with('!');

    Some(StoredChatMessage {
        id,
        platform: "youtube".to_string(),
        author,
        author_badge: badge,
        text,
        timestamp,
        is_command,
    })
}

fn parse_irc_tags(line: &str) -> (std::collections::HashMap<&str, &str>, &str) {
    let mut tags = std::collections::HashMap::new();
    let Some(rest) = line.strip_prefix('@') else {
        return (tags, line);
    };
    let Some((raw_tags, after)) = rest.split_once(' ') else {
        return (tags, line);
    };
    for kv in raw_tags.split(';') {
        if let Some((k, v)) = kv.split_once('=') {
            tags.insert(k, v);
        }
    }
    (tags, after)
}

fn parse_twitch_mod_irc(line: &str) -> Option<(String, Value)> {
    let (tags, body) = parse_irc_tags(line);
    if let Some((_, after)) = body.split_once(" CLEARCHAT #") {
        let target = after.split_once(" :").map(|(_, u)| u.trim()).unwrap_or("");
        if target.is_empty() {
            return Some((
                "Chat history cleared by moderator".to_string(),
                serde_json::json!({ "action": "clearchat" }),
            ));
        }
        if let Some(dur) = tags.get("ban-duration").copied().filter(|s| !s.is_empty()) {
            return Some((
                format!("Timed out {target} for {dur}s"),
                serde_json::json!({ "action": "timeout", "user": target, "duration_sec": dur }),
            ));
        }
        return Some((
            format!("Banned {target} from Twitch chat"),
            serde_json::json!({ "action": "ban", "user": target }),
        ));
    }
    if let Some((_, after)) = body.split_once(" CLEARMSG #") {
        let deleted_text = after.split_once(" :").map(|(_, t)| t.trim()).unwrap_or("");
        let target = tags.get("login").copied().unwrap_or("unknown");
        return Some((
            format!("Deleted message from {target}: \"{deleted_text}\""),
            serde_json::json!({ "action": "delete_msg", "user": target, "text": deleted_text }),
        ));
    }
    None
}

fn format_automod_eventsub_notification(json: &Value) -> Option<(String, Value)> {
    let sub_type = json
        .pointer("/metadata/subscription_type")
        .and_then(|v| v.as_str())?;
    let ev = json.pointer("/payload/event")?;
    let user = ev
        .get("user_name")
        .and_then(|v| v.as_str())
        .or_else(|| ev.get("user_login").and_then(|v| v.as_str()))
        .unwrap_or("unknown");
    let text = ev
        .pointer("/message/text")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let reason = ev
        .get("reason")
        .and_then(|v| v.as_str())
        .or_else(|| ev.pointer("/automod/category").and_then(|v| v.as_str()))
        .unwrap_or("AutoMod");

    match sub_type {
        "automod.message.hold" => Some((
            format!("AutoMod held message from {user} ({reason}): \"{text}\""),
            serde_json::json!({
                "action": "automod_hold",
                "user": user,
                "reason": reason,
                "text": text,
            }),
        )),
        "automod.message.update" => {
            let status = ev
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("updated");
            Some((
                format!("AutoMod {status} message from {user}: \"{text}\""),
                serde_json::json!({
                    "action": "automod_update",
                    "status": status,
                    "user": user,
                    "reason": reason,
                    "text": text,
                }),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_innertube_html_and_messages() {
        let html = r#"<link rel="canonical" href="https://www.youtube.com/watch?v=4t4AQ15yj1M">"INNERTUBE_API_KEY":"AIzaTestKey","INNERTUBE_CLIENT_VERSION":"2.20261217.11.00","invalidationContinuationData":{"timeoutMs":10000,"continuation":"0ofMyAOxA..."}"#;
        assert_eq!(
            extract_canonical_video_id(html).as_deref(),
            Some("4t4AQ15yj1M")
        );
        assert_eq!(
            extract_json_string_value(html, "INNERTUBE_API_KEY").as_deref(),
            Some("AIzaTestKey")
        );
        assert_eq!(
            extract_innertube_initial_continuation(html).as_deref(),
            Some("0ofMyAOxA...")
        );

        let action = serde_json::json!({
            "addChatItemAction": {
                "item": {
                    "liveChatTextMessageRenderer": {
                        "id": "ChwKGkNJd...",
                        "timestampUsec": "1797792000000000",
                        "authorName": { "simpleText": "Kevin" },
                        "authorBadges": [{
                            "liveChatAuthorBadgeRenderer": {
                                "icon": { "iconType": "OWNER" }
                            }
                        }],
                        "message": {
                            "runs": [
                                { "text": "!music " },
                                { "emoji": { "emojiId": "🎵", "shortcuts": [":musical_note:"] } }
                            ]
                        }
                    }
                }
            }
        });
        let msg = parse_innertube_action(&action).expect("parsed message");
        assert_eq!(msg.id, "ChwKGkNJd...");
        assert_eq!(msg.author, "Kevin");
        assert_eq!(msg.author_badge, "OWNER");
        assert_eq!(msg.text, "!music :musical_note:");
        assert!(msg.is_command);
        assert_eq!(msg.timestamp, 1797792000);
    }

    #[test]
    fn parses_twitch_mod_irc_and_automod_eventsub() {
        let timeout_line =
            "@ban-duration=600;room-id=123 :tmi.twitch.tv CLEARCHAT #sudorandom :spammer1";
        let (msg, _) = parse_twitch_mod_irc(timeout_line).expect("timeout parsed");
        assert_eq!(msg, "Timed out spammer1 for 600s");

        let del_line =
            "@login=noxiii_13;target-msg-id=abc :tmi.twitch.tv CLEARMSG #sudorandom :buy viewers";
        let (del_msg, _) = parse_twitch_mod_irc(del_line).expect("clearmsg parsed");
        assert_eq!(del_msg, "Deleted message from noxiii_13: \"buy viewers\"");

        let hold = serde_json::json!({
            "metadata": { "subscription_type": "automod.message.hold" },
            "payload": {
                "event": {
                    "user_name": "noxiii_13",
                    "reason": "automod",
                    "automod": { "category": "smart_detection" },
                    "message": { "text": "VIEWERS ON THE Stream_Promotion_bot" }
                }
            }
        });
        let (hold_msg, _) = format_automod_eventsub_notification(&hold).expect("hold parsed");
        assert!(hold_msg.contains("noxiii_13"));
        assert!(hold_msg.contains("VIEWERS ON THE Stream_Promotion_bot"));
    }

    #[test]
    fn filters_self_commands_and_poll_votes_for_ntfy_alerts() {
        let cfg = ChatNotifySettings {
            enabled: true,
            ntfy_url: "my-secret-topic".to_string(),
            notify_youtube: true,
            notify_twitch: true,
            ignore_commands: true,
            cooldown_seconds: 10,
            notify_stream_errors: true,
        }
        .sanitized();
        assert_eq!(cfg.ntfy_url, "https://ntfy.sh/my-secret-topic");

        let viewer_msg = StoredChatMessage {
            id: "1".to_string(),
            platform: "twitch".to_string(),
            author: "Herman_Sparrow".to_string(),
            author_badge: String::new(),
            text: "Интересная карта".to_string(),
            timestamp: 100,
            is_command: false,
        };
        assert!(should_notify_chat_message(
            &viewer_msg,
            &cfg,
            "sudorandom",
            "sudorandom (@sudorandom)"
        ));

        let self_msg = StoredChatMessage {
            author: "sudorandom".to_string(),
            ..viewer_msg.clone()
        };
        assert!(!should_notify_chat_message(
            &self_msg,
            &cfg,
            "sudorandom",
            "sudorandom (@sudorandom)"
        ));

        let yt_self_msg = StoredChatMessage {
            platform: "youtube".to_string(),
            author: "@sudorandom".to_string(),
            text: "Hello from my own channel".to_string(),
            ..viewer_msg.clone()
        };
        assert!(!should_notify_chat_message(
            &yt_self_msg,
            &cfg,
            "",
            "Kevin McDonald (@sudorandom)"
        ));

        let yt_base_self_msg = StoredChatMessage {
            platform: "youtube".to_string(),
            author: "Kevin McDonald".to_string(),
            text: "Hello again".to_string(),
            ..viewer_msg.clone()
        };
        assert!(!should_notify_chat_message(
            &yt_base_self_msg,
            &cfg,
            "",
            "Kevin McDonald (@sudorandom)"
        ));

        let poll_answer_echo = StoredChatMessage {
            platform: "youtube".to_string(),
            author: "Someone".to_string(),
            text: "[POLL ANSWER] Frankfurt to Sydney is ~290 ms".to_string(),
            ..viewer_msg.clone()
        };
        assert!(!should_notify_chat_message(
            &poll_answer_echo,
            &cfg,
            "sudorandom",
            "sudorandom (@sudorandom)"
        ));

        let vote_msg = StoredChatMessage {
            text: "2".to_string(),
            ..viewer_msg.clone()
        };
        assert!(!should_notify_chat_message(
            &vote_msg,
            &cfg,
            "sudorandom",
            "sudorandom (@sudorandom)"
        ));

        let cmd_msg = StoredChatMessage {
            text: "!sources".to_string(),
            is_command: true,
            ..viewer_msg
        };
        assert!(!should_notify_chat_message(
            &cmd_msg,
            &cfg,
            "sudorandom",
            "sudorandom (@sudorandom)"
        ));
    }

    #[test]
    fn builds_direct_chat_and_stream_links_for_ntfy_notifications() {
        let yt_live = build_chat_notification_links(
            "youtube",
            Some("4t4AQ15yj1M"),
            "UC123",
            "sudorandom",
            Some("https://studio.kmcd.dev/activity"),
        );
        assert_eq!(
            yt_live.click_url.as_deref(),
            Some("https://www.youtube.com/live_chat?is_popout=1&v=4t4AQ15yj1M")
        );
        assert_eq!(
            format_ntfy_actions_header(&yt_live.actions).as_deref(),
            Some(
                "view, Open Chat, https://www.youtube.com/live_chat?is_popout=1&v=4t4AQ15yj1M; view, Open Stream, https://www.youtube.com/watch?v=4t4AQ15yj1M; view, Dashboard, https://studio.kmcd.dev/activity"
            )
        );

        // Fallback to YouTube live stream URL when no video ID is resolved yet
        let yt_fallback = build_chat_notification_links("youtube", None, "UC123", "", None);
        assert_eq!(
            yt_fallback.click_url.as_deref(),
            Some("https://www.youtube.com/channel/UC123/live")
        );
        assert_eq!(
            format_ntfy_actions_header(&yt_fallback.actions).as_deref(),
            Some("view, Open Stream, https://www.youtube.com/channel/UC123/live")
        );

        // Twitch direct popout chat + stream URL
        let tw_live = build_chat_notification_links("twitch", None, "", "#SudoRandom", None);
        assert_eq!(
            tw_live.click_url.as_deref(),
            Some("https://www.twitch.tv/popout/sudorandom/chat")
        );
        assert_eq!(
            format_ntfy_actions_header(&tw_live.actions).as_deref(),
            Some(
                "view, Open Chat, https://www.twitch.tv/popout/sudorandom/chat; view, Open Stream, https://www.twitch.tv/sudorandom"
            )
        );

        // Stream alerts prefer direct stream URL with Dashboard action button
        let stream_alert = build_stream_alert_links(
            Some("https://www.youtube.com/watch?v=4t4AQ15yj1M"),
            Some("https://studio.kmcd.dev/streams"),
        );
        assert_eq!(
            stream_alert.click_url.as_deref(),
            Some("https://www.youtube.com/watch?v=4t4AQ15yj1M")
        );
        assert_eq!(
            format_ntfy_actions_header(&stream_alert.actions).as_deref(),
            Some(
                "view, Open Stream, https://www.youtube.com/watch?v=4t4AQ15yj1M; view, Dashboard, https://studio.kmcd.dev/streams"
            )
        );

        // Test notification surfaces configured platform chat/stream links and caps at 3 actions
        let test_links = build_test_notification_links(
            Some("4t4AQ15yj1M"),
            "UC123",
            "sudorandom",
            Some("https://studio.kmcd.dev/activity"),
        );
        assert_eq!(
            test_links.click_url.as_deref(),
            Some("https://www.youtube.com/live_chat?is_popout=1&v=4t4AQ15yj1M")
        );
        assert_eq!(test_links.actions.len(), 3);
    }
}
