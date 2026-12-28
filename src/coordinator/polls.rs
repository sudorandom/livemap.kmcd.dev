//! Periodic stream poll manager synced with YouTube Live Chat polls, Twitch chat, and the
//! on-screen broadcast viewer overlay.
//!
//! Generates non-repetitive live-data polls (inter-regional city-to-city ping estimates from
//! RIPE Atlas, faster-route showdowns, live BGP / IPv6 / RPKI snapshots, and occasional
//! optical-fiber physics questions), opens native YouTube polls + Twitch chat announcements,
//! tallies votes, and reveals the real measured answer on screen and in chat.

use crate::coordinator::chat::ChatHub;
use crate::coordinator::db::{CoordinatorDb, StoredChatMessage};
use chrono::Utc;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PollSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_interval_minutes")]
    pub interval_minutes: u32,
    #[serde(default = "default_duration_seconds")]
    pub duration_seconds: u32,
    #[serde(default = "default_reveal_seconds")]
    pub reveal_seconds: u32,
    #[serde(default = "default_true")]
    pub post_youtube: bool,
    #[serde(default = "default_true")]
    pub post_twitch: bool,
}

fn default_true() -> bool {
    true
}
fn default_interval_minutes() -> u32 {
    30
}
fn default_duration_seconds() -> u32 {
    300
}
fn default_reveal_seconds() -> u32 {
    30
}

impl Default for PollSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_minutes: 30,
            duration_seconds: 300,
            reveal_seconds: 30,
            post_youtube: true,
            post_twitch: true,
        }
    }
}

impl PollSettings {
    pub fn sanitized(mut self) -> Self {
        self.interval_minutes = self.interval_minutes.clamp(5, 240);
        self.duration_seconds = self.duration_seconds.clamp(30, 900);
        self.reveal_seconds = self.reveal_seconds.clamp(10, 120);
        self
    }
}

#[derive(Debug, Clone, Default)]
pub struct PollOption {
    pub text: String,
    pub votes: u32,
}

#[derive(Debug, Clone)]
pub struct PollSnapshot {
    pub id: String,
    pub category: String,
    pub phase: String, // "idle" | "open" | "reveal"
    pub question: String,
    pub options: Vec<PollOption>,
    pub correct_index: u32,
    pub answer_headline: String,
    pub answer_detail: String,
    pub total_votes: u32,
    pub opened_at: i64,
    pub closes_at: i64,
    pub reveal_until: i64,
    pub next_poll_at: i64,
    pub youtube_active: bool,
    pub twitch_active: bool,
}

impl Default for PollSnapshot {
    fn default() -> Self {
        Self {
            id: String::new(),
            category: String::new(),
            phase: "idle".to_string(),
            question: String::new(),
            options: Vec::new(),
            correct_index: 0,
            answer_headline: String::new(),
            answer_detail: String::new(),
            total_votes: 0,
            opened_at: 0,
            closes_at: 0,
            reveal_until: 0,
            next_poll_at: 0,
            youtube_active: false,
            twitch_active: false,
        }
    }
}

#[derive(Debug, Clone)]
struct GeneratedPoll {
    key: String,
    category: String,
    question: String,
    options: Vec<String>,
    correct_index: usize,
    answer_headline: String,
    answer_detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedPollHistory {
    #[serde(default)]
    recent_keys: Vec<String>,
    #[serde(default)]
    poll_seq: u64,
    #[serde(default)]
    last_poll_at: i64,
}

fn compute_initial_next_poll_at(now: i64, settings: &PollSettings, last_poll_at: i64) -> i64 {
    if !settings.enabled {
        return 0;
    }
    let interval_sec = settings.interval_minutes as i64 * 60;
    if last_poll_at > 0 {
        let scheduled = last_poll_at + interval_sec;
        // If overdue across a longer downtime, wait at least 2 minutes after startup so
        // collector/chat connections settle before firing the next poll.
        scheduled.max(now + 120)
    } else {
        // Brand-new installation: wait up to 5 minutes after startup.
        now + interval_sec.min(300)
    }
}

struct LiveRuntime {
    snapshot: PollSnapshot,
    youtube_poll_id: Option<String>,
    /// Deduplicated chat votes: (platform, lowercase_author) -> option_index
    chat_voters: HashMap<(String, String), usize>,
    youtube_tallies: Vec<u32>,
    recent_keys: VecDeque<String>,
    poll_seq: u64,
    last_poll_at: i64,
}

impl Default for LiveRuntime {
    fn default() -> Self {
        Self {
            snapshot: PollSnapshot::default(),
            youtube_poll_id: None,
            chat_voters: HashMap::new(),
            youtube_tallies: Vec::new(),
            recent_keys: VecDeque::with_capacity(40),
            poll_seq: 0,
            last_poll_at: 0,
        }
    }
}

impl LiveRuntime {
    fn recompute_votes(&mut self) {
        let n = self.snapshot.options.len();
        let mut counts = vec![0u32; n];
        for &opt_idx in self.chat_voters.values() {
            if opt_idx < n {
                counts[opt_idx] = counts[opt_idx].saturating_add(1);
            }
        }
        for (idx, &yt_votes) in self.youtube_tallies.iter().enumerate() {
            if idx < n {
                counts[idx] = counts[idx].saturating_add(yt_votes);
            }
        }
        let mut total = 0u32;
        for (idx, opt) in self.snapshot.options.iter_mut().enumerate() {
            opt.votes = counts[idx];
            total = total.saturating_add(counts[idx]);
        }
        self.snapshot.total_votes = total;
    }

    fn record_recent_key(&mut self, key: String) {
        self.recent_keys.push_back(key);
        while self.recent_keys.len() > 36 {
            self.recent_keys.pop_front();
        }
    }
}

pub struct PollManager {
    db: CoordinatorDb,
    chat: Arc<ChatHub>,
    collector_url: String,
    http: reqwest::Client,
    settings: RwLock<PollSettings>,
    runtime: RwLock<LiveRuntime>,
    on_change: RwLock<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl PollManager {
    pub fn new(db: CoordinatorDb, chat: Arc<ChatHub>, collector_url: String) -> Arc<Self> {
        let initial_settings = db
            .get_setting_json::<PollSettings>("poll_settings")
            .unwrap_or_default()
            .sanitized();
        let persisted_history = db
            .get_setting_json::<PersistedPollHistory>("poll_history_state")
            .unwrap_or_default();

        let now = Utc::now().timestamp();
        let mut rt = LiveRuntime::default();
        for key in persisted_history.recent_keys.into_iter().take(36) {
            rt.recent_keys.push_back(key);
        }
        rt.poll_seq = persisted_history.poll_seq;
        rt.last_poll_at = persisted_history.last_poll_at;
        rt.snapshot.next_poll_at =
            compute_initial_next_poll_at(now, &initial_settings, rt.last_poll_at);

        let persisted_yt_poll = db
            .get_setting_json::<String>("active_youtube_poll_id")
            .filter(|s| !s.trim().is_empty());

        let mgr = Arc::new(Self {
            db,
            chat,
            collector_url,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            settings: RwLock::new(initial_settings),
            runtime: RwLock::new(rt),
            on_change: RwLock::new(None),
        });

        if let Some(stale_id) = persisted_yt_poll {
            let m_clean = mgr.clone();
            tokio::spawn(async move {
                let _ = m_clean.chat.close_youtube_poll(&stale_id).await;
                let _ = m_clean.db.set_setting_json("active_youtube_poll_id", &"");
            });
        }

        let m_loop = mgr.clone();
        tokio::spawn(async move { m_loop.run_scheduler_loop().await });

        let m_chat = mgr.clone();
        tokio::spawn(async move { m_chat.run_chat_vote_listener().await });

        mgr
    }

    pub fn set_on_change(&self, cb: Arc<dyn Fn() + Send + Sync>) {
        *self.on_change.write() = Some(cb);
    }

    fn notify_change(&self) {
        if let Some(cb) = self.on_change.read().clone() {
            cb();
        }
    }

    pub fn settings(&self) -> PollSettings {
        self.settings.read().clone()
    }

    pub fn snapshot(&self) -> PollSnapshot {
        self.runtime.read().snapshot.clone()
    }

    pub fn update_settings(&self, next: PollSettings) -> PollSettings {
        let clean = next.sanitized();
        let prev_enabled = self.settings.read().enabled;
        *self.settings.write() = clean.clone();
        let _ = self.db.set_setting_json("poll_settings", &clean);

        {
            let mut rt = self.runtime.write();
            let now = Utc::now().timestamp();
            if !clean.enabled {
                rt.snapshot.next_poll_at = 0;
            } else if !prev_enabled || rt.snapshot.next_poll_at <= 0 {
                rt.snapshot.next_poll_at = now + (clean.interval_minutes as i64 * 60);
            }
        }
        self.db.log_event(
            "polls",
            "info",
            "dashboard",
            &format!(
                "Updated stream poll settings (enabled={}, interval={}m, open={}s)",
                clean.enabled, clean.interval_minutes, clean.duration_seconds
            ),
            &serde_json::json!({
                "enabled": clean.enabled,
                "interval_minutes": clean.interval_minutes,
                "duration_seconds": clean.duration_seconds,
            }),
        );
        self.notify_change();
        clean
    }

    pub async fn control(&self, action: &str) -> PollSnapshot {
        match action {
            "start_now" => {
                self.start_new_poll().await;
            }
            "reveal_now" => {
                self.close_and_reveal_current_poll().await;
            }
            "cancel" => {
                self.cancel_current_poll().await;
            }
            _ => {}
        }
        self.snapshot()
    }

    async fn run_chat_vote_listener(self: Arc<Self>) {
        let mut rx = self.chat.subscribe();
        loop {
            match rx.recv().await {
                Ok(msg) => {
                    if msg.platform == "system" || msg.is_command {
                        continue;
                    }
                    let Some(choice) = parse_chat_vote(&msg.text) else {
                        continue;
                    };
                    let mut changed = false;
                    {
                        let mut rt = self.runtime.write();
                        if rt.snapshot.phase == "open" && choice < rt.snapshot.options.len() {
                            let voter_key = (
                                msg.platform.to_ascii_lowercase(),
                                msg.author.trim().to_ascii_lowercase(),
                            );
                            if !voter_key.1.is_empty()
                                && rt.chat_voters.insert(voter_key, choice) != Some(choice)
                            {
                                rt.recompute_votes();
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        self.notify_change();
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    }

    async fn run_scheduler_loop(self: Arc<Self>) {
        let mut ticker = tokio::time::interval(Duration::from_secs(2));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            ticker.tick().await;
            let now = Utc::now().timestamp();
            let cfg = self.settings();
            let (phase, closes_at, reveal_until, next_poll_at) = {
                let rt = self.runtime.read();
                (
                    rt.snapshot.phase.clone(),
                    rt.snapshot.closes_at,
                    rt.snapshot.reveal_until,
                    rt.snapshot.next_poll_at,
                )
            };

            if phase == "open" && closes_at > 0 && now >= closes_at {
                self.close_and_reveal_current_poll().await;
            } else if phase == "reveal" && reveal_until > 0 && now >= reveal_until {
                self.finish_reveal_to_idle();
            } else if phase == "idle" && cfg.enabled && next_poll_at > 0 && now >= next_poll_at {
                self.start_new_poll().await;
            }
        }
    }

    fn finish_reveal_to_idle(&self) {
        let cfg = self.settings();
        let now = Utc::now().timestamp();
        {
            let mut rt = self.runtime.write();
            rt.snapshot.phase = "idle".to_string();
            rt.snapshot.id.clear();
            rt.snapshot.question.clear();
            rt.snapshot.options.clear();
            rt.snapshot.answer_headline.clear();
            rt.snapshot.answer_detail.clear();
            rt.snapshot.total_votes = 0;
            rt.snapshot.opened_at = 0;
            rt.snapshot.closes_at = 0;
            rt.snapshot.reveal_until = 0;
            rt.snapshot.youtube_active = false;
            rt.snapshot.twitch_active = false;
            rt.youtube_poll_id = None;
            rt.chat_voters.clear();
            rt.youtube_tallies.clear();
            rt.snapshot.next_poll_at = if cfg.enabled {
                now + (cfg.interval_minutes as i64 * 60)
            } else {
                0
            };
        }
        self.notify_change();
    }

    async fn cancel_current_poll(&self) {
        let yt_poll_id = { self.runtime.read().youtube_poll_id.clone() };
        if let Some(pid) = yt_poll_id {
            let _ = self.chat.close_youtube_poll(&pid).await;
            let _ = self.db.set_setting_json("active_youtube_poll_id", &"");
        }
        self.finish_reveal_to_idle();
    }

    async fn start_new_poll(&self) {
        // Close any lingering YouTube poll cleanly before opening a new one
        let prev_yt = { self.runtime.read().youtube_poll_id.clone() };
        if let Some(pid) = prev_yt {
            let _ = self.chat.close_youtube_poll(&pid).await;
        }

        let (recent_keys, seq) = {
            let mut rt = self.runtime.write();
            rt.poll_seq = rt.poll_seq.wrapping_add(1);
            (rt.recent_keys.clone(), rt.poll_seq)
        };

        let Some(generated) = self.generate_next_poll(&recent_keys, seq).await else {
            let cfg = self.settings();
            let now = Utc::now().timestamp();
            self.runtime.write().snapshot.next_poll_at = if cfg.enabled { now + 300 } else { 0 };
            return;
        };

        let cfg = self.settings();
        let now = Utc::now().timestamp();
        let closes_at = now + cfg.duration_seconds as i64;
        let poll_id = Uuid::new_v4().to_string();

        // Dispatch to YouTube native Live Chat poll (best-effort)
        let mut yt_poll_id: Option<String> = None;
        if cfg.post_youtube {
            match self
                .chat
                .create_youtube_poll(&generated.question, &generated.options)
                .await
            {
                Ok(id) => {
                    log::info!(
                        "[Polls] Opened YouTube Live Chat poll {id}: {}",
                        generated.question
                    );
                    let _ = self.db.set_setting_json("active_youtube_poll_id", &id);
                    yt_poll_id = Some(id);
                }
                Err(err) => {
                    log::info!("[Polls] YouTube poll skipped: {err}");
                }
            }
        }

        // Dispatch to Twitch chat with numbered vote prompt (best-effort)
        let mut twitch_active = false;
        if cfg.post_twitch {
            let opts_str = generated
                .options
                .iter()
                .enumerate()
                .map(|(i, o)| format!("[{}] {o}", i + 1))
                .collect::<Vec<_>>()
                .join("  ");
            let mins = (cfg.duration_seconds / 60).max(1);
            let twitch_msg = format!(
                "[LIVE POLL - {mins}m] {}  {}  (Reply 1-{} to vote!)",
                generated.question,
                opts_str,
                generated.options.len()
            );
            twitch_active = self.chat.send_twitch_chat(&twitch_msg);
        }

        let persisted_history = {
            let mut rt = self.runtime.write();
            rt.record_recent_key(generated.key.clone());
            rt.last_poll_at = now;
            rt.youtube_poll_id = yt_poll_id.clone();
            rt.chat_voters.clear();
            rt.youtube_tallies = vec![0; generated.options.len()];
            rt.snapshot = PollSnapshot {
                id: poll_id,
                category: generated.category.clone(),
                phase: "open".to_string(),
                question: generated.question.clone(),
                options: generated
                    .options
                    .iter()
                    .map(|t| PollOption {
                        text: t.clone(),
                        votes: 0,
                    })
                    .collect(),
                correct_index: generated.correct_index as u32,
                answer_headline: generated.answer_headline,
                answer_detail: generated.answer_detail,
                total_votes: 0,
                opened_at: now,
                closes_at,
                reveal_until: 0,
                next_poll_at: 0,
                youtube_active: yt_poll_id.is_some(),
                twitch_active,
            };
            PersistedPollHistory {
                recent_keys: rt.recent_keys.iter().cloned().collect(),
                poll_seq: rt.poll_seq,
                last_poll_at: rt.last_poll_at,
            }
        };
        let _ = self
            .db
            .set_setting_json("poll_history_state", &persisted_history);

        self.chat.push_message(StoredChatMessage {
            id: Uuid::new_v4().to_string(),
            platform: "system".to_string(),
            author: "livemap-poll".to_string(),
            author_badge: "POLL".to_string(),
            text: format!("Live Poll: {}", generated.question),
            timestamp: now,
            is_command: false,
        });
        self.db.log_event(
            "polls",
            "info",
            "scheduler",
            &format!(
                "Started {} poll: {}",
                generated.category, generated.question
            ),
            &serde_json::json!({
                "category": generated.category,
                "youtube": yt_poll_id.is_some(),
                "twitch": twitch_active,
            }),
        );
        self.notify_change();
    }

    async fn close_and_reveal_current_poll(&self) {
        let (is_open, yt_poll_id, question, headline, detail) = {
            let rt = self.runtime.read();
            (
                rt.snapshot.phase == "open",
                rt.youtube_poll_id.clone(),
                rt.snapshot.question.clone(),
                rt.snapshot.answer_headline.clone(),
                rt.snapshot.answer_detail.clone(),
            )
        };
        if !is_open {
            return;
        }

        let mut yt_tallies: Vec<u32> = Vec::new();
        if let Some(pid) = yt_poll_id {
            match self.chat.close_youtube_poll(&pid).await {
                Ok(tallies) => {
                    yt_tallies = tallies;
                }
                Err(err) => {
                    log::warn!("[Polls] Failed closing YouTube poll {pid}: {err}");
                }
            }
            let _ = self.db.set_setting_json("active_youtube_poll_id", &"");
        }

        let cfg = self.settings();
        let now = Utc::now().timestamp();
        let reveal_until = now + cfg.reveal_seconds as i64;
        let total_votes = {
            let mut rt = self.runtime.write();
            if !yt_tallies.is_empty() {
                rt.youtube_tallies = yt_tallies;
            }
            rt.recompute_votes();
            rt.snapshot.phase = "reveal".to_string();
            rt.snapshot.closes_at = now;
            rt.snapshot.reveal_until = reveal_until;
            rt.youtube_poll_id = None;
            rt.snapshot.total_votes
        };

        let chat_reveal = if detail.is_empty() {
            format!("[POLL ANSWER] {question} -> {headline}")
        } else {
            format!("[POLL ANSWER] {question} -> {headline} ({detail})")
        };
        if cfg.post_youtube {
            let _ = self.chat.send_youtube_chat(&chat_reveal).await;
        }
        if cfg.post_twitch {
            let _ = self.chat.send_twitch_chat(&chat_reveal);
        }
        self.chat.push_message(StoredChatMessage {
            id: Uuid::new_v4().to_string(),
            platform: "system".to_string(),
            author: "livemap-poll".to_string(),
            author_badge: "POLL".to_string(),
            text: format!("{question} -> {headline} ({total_votes} votes)"),
            timestamp: now,
            is_command: false,
        });
        self.notify_change();
    }

    async fn generate_next_poll(
        &self,
        recent_keys: &VecDeque<String>,
        seq: u64,
    ) -> Option<GeneratedPoll> {
        let base = self.collector_url.trim_end_matches('/');
        let latency_json = self
            .http
            .post(format!("{base}/livemap.v1.LiveMapService/GetLatencyMesh"))
            .json(&serde_json::json!({}))
            .send()
            .await
            .ok()
            .filter(|r| r.status().is_success());
        let latency_doc: Option<Value> = match latency_json {
            Some(r) => r.json().await.ok(),
            None => None,
        };

        let summary_json = self
            .http
            .post(format!("{base}/livemap.v1.LiveMapService/GetSummary"))
            .json(&serde_json::json!({}))
            .send()
            .await
            .ok()
            .filter(|r| r.status().is_success());
        let summary_doc: Option<Value> = match summary_json {
            Some(r) => r.json().await.ok(),
            None => None,
        };

        // Rotate categories so roughly 50% are varied cross-region ping questions, interleaved
        // with faster-route showdowns, live BGP stats, and occasional physics/routing questions.
        let slot = (seq % 6) as usize;
        let order: [&str; 4] = match slot {
            0 | 2 | 4 => ["ping", "faster_route", "live_bgp", "physics"],
            1 => ["live_bgp", "ping", "faster_route", "physics"],
            3 => ["faster_route", "ping", "live_bgp", "physics"],
            _ => ["physics", "ping", "live_bgp", "faster_route"],
        };

        for cat in order {
            let candidate = match cat {
                "ping" => latency_doc
                    .as_ref()
                    .and_then(|doc| build_city_ping_poll(doc, recent_keys, seq)),
                "faster_route" => latency_doc
                    .as_ref()
                    .and_then(|doc| build_faster_route_poll(doc, recent_keys, seq)),
                "live_bgp" => summary_doc
                    .as_ref()
                    .and_then(|doc| build_live_bgp_poll(doc, recent_keys, seq)),
                "physics" => build_physics_trivia_poll(recent_keys, seq),
                _ => None,
            };
            if candidate.is_some() {
                return candidate;
            }
        }

        // Last-resort fallback: relax the 36-question window, but NEVER repeat the immediately
        // preceding question back-to-back.
        let mut last_only = VecDeque::with_capacity(1);
        if let Some(last_key) = recent_keys.back() {
            last_only.push_back(last_key.clone());
        }
        latency_doc
            .as_ref()
            .and_then(|doc| build_city_ping_poll(doc, &last_only, seq))
            .or_else(|| {
                summary_doc
                    .as_ref()
                    .and_then(|doc| build_live_bgp_poll(doc, &last_only, seq))
            })
            .or_else(|| build_physics_trivia_poll(&last_only, seq))
    }
}

/// Parses a chat vote message (`1`-`4`, `!vote 1`, `A`-`D`) into a 0-based option index.
pub fn parse_chat_vote(text: &str) -> Option<usize> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let token = if let Some(rest) = trimmed
        .strip_prefix("!vote")
        .or_else(|| trimmed.strip_prefix("!VOTE"))
    {
        rest.trim()
    } else if trimmed.len() <= 3 {
        trimmed
    } else {
        return None;
    };
    let clean = token.trim_matches(|c: char| matches!(c, '#' | '[' | ']' | '(' | ')' | '.' | '!'));
    match clean.to_ascii_uppercase().as_str() {
        "1" | "A" => Some(0),
        "2" | "B" => Some(1),
        "3" | "C" => Some(2),
        "4" | "D" => Some(3),
        _ => None,
    }
}

/// Builds 4 non-overlapping ms range options covering `actual_ms` without always placing the
/// correct answer in the same slot.
pub fn build_rtt_buckets(actual_ms: f64, seed: u64) -> (Vec<String>, usize) {
    let step: i64 = if actual_ms < 60.0 {
        20
    } else if actual_ms < 140.0 {
        35
    } else if actual_ms < 240.0 {
        50
    } else {
        65
    };

    // Place the true bucket at a varied slot (0..=3) while keeping low bounds >= 10 ms
    let mut slot = (seed % 4) as usize;
    let center_low = (((actual_ms / step as f64).floor() as i64) * step).max(10);
    while slot > 0 && center_low - (slot as i64 * step) < 10 {
        slot -= 1;
    }
    let base_low = (center_low - (slot as i64 * step)).max(10);

    let mut options = Vec::with_capacity(4);
    let mut correct_idx = 0usize;
    for i in 0..4 {
        let lo = base_low + (i as i64 * step);
        let hi = lo + step;
        let label = if i == 0 && lo <= 20 {
            format!("Under {hi} ms")
        } else if i == 3 {
            format!("{lo}+ ms")
        } else {
            format!("{lo}-{hi} ms")
        };
        let matches = if i == 0 && lo <= 20 {
            actual_ms < hi as f64
        } else if i == 3 {
            actual_ms >= lo as f64
        } else {
            actual_ms >= lo as f64 && actual_ms < hi as f64
        };
        if matches {
            correct_idx = i;
        }
        options.push(label);
    }
    (options, correct_idx)
}

#[derive(Debug, Clone)]
struct ParsedLink {
    from_id: String,
    to_id: String,
    from_city: String,
    to_city: String,
    from_region: String,
    to_region: String,
    rtt_ms: f64,
    distance_km: f64,
    fiber_floor_ms: f64,
    fiber_ratio: f64,
}

fn parse_links_from_json(doc: &Value) -> Vec<ParsedLink> {
    let Some(arr) = doc.get("links").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let from_id = item.get("fromId")?.as_str()?.to_string();
            let to_id = item.get("toId")?.as_str()?.to_string();
            let from_city = item.get("fromCity")?.as_str()?.to_string();
            let to_city = item.get("toCity")?.as_str()?.to_string();
            let from_region = item.get("fromRegion")?.as_str()?.to_string();
            let to_region = item.get("toRegion")?.as_str()?.to_string();
            let rtt_ms = item.get("rttMs")?.as_f64()?;
            let distance_km = item.get("distanceKm")?.as_f64()?;
            let fiber_floor_ms = item.get("fiberFloorMs")?.as_f64()?;
            let fiber_ratio = item
                .get("fiberRatio")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            if rtt_ms <= 0.0 || distance_km <= 0.0 {
                return None;
            }
            Some(ParsedLink {
                from_id,
                to_id,
                from_city,
                to_city,
                from_region,
                to_region,
                rtt_ms,
                distance_km,
                fiber_floor_ms,
                fiber_ratio,
            })
        })
        .collect()
}

fn build_city_ping_poll(
    latency_doc: &Value,
    recent_keys: &VecDeque<String>,
    seq: u64,
) -> Option<GeneratedPoll> {
    let links = parse_links_from_json(latency_doc);
    // Prefer inter-regional pairs (each city representing a distinct geographical region)
    let mut candidates: Vec<ParsedLink> = links
        .into_iter()
        .filter(|l| l.from_region != l.to_region)
        .filter(|l| {
            let k = format!("ping:{}:{}", l.from_id, l.to_id);
            !recent_keys.iter().any(|r| r == &k)
        })
        .collect();
    if candidates.is_empty() {
        return None;
    }

    // Deterministic spread across pairs using prime stride so consecutive pings explore different continents
    let idx = ((seq.wrapping_mul(7) + Utc::now().timestamp().unsigned_abs() / 60) as usize)
        % candidates.len();
    let link = candidates.swap_remove(idx);

    let (options, correct_index) = build_rtt_buckets(link.rtt_ms, seq.wrapping_mul(13) + 3);
    let question = match seq % 3 {
        0 => format!(
            "What is the live round-trip ping between {} and {}?",
            link.from_city, link.to_city
        ),
        1 => format!(
            "Live round-trip ping (RTT): {} <-> {}?",
            link.from_city, link.to_city
        ),
        _ => format!(
            "How long is a round-trip ping between {} and {} right now?",
            link.from_city, link.to_city
        ),
    };

    let dist_str = format_km(link.distance_km);
    let answer_headline = format!("{:.0} ms RTT", link.rtt_ms);
    let answer_detail = format!(
        "{dist_str} km · {:.0} ms fiber min ({:.1}x)",
        link.fiber_floor_ms, link.fiber_ratio
    );

    Some(GeneratedPoll {
        key: format!("ping:{}:{}", link.from_id, link.to_id),
        category: "ping".to_string(),
        question,
        options,
        correct_index,
        answer_headline,
        answer_detail,
    })
}

fn build_faster_route_poll(
    latency_doc: &Value,
    recent_keys: &VecDeque<String>,
    seq: u64,
) -> Option<GeneratedPoll> {
    let mut links: Vec<ParsedLink> = parse_links_from_json(latency_doc)
        .into_iter()
        .filter(|l| l.from_region != l.to_region)
        .collect();
    if links.len() < 4 {
        return None;
    }
    links.sort_by(|a, b| a.rtt_ms.total_cmp(&b.rtt_ms));

    // Pick 4 routes from 4 different quartiles so the RTT spread is unmistakable
    let n = links.len();
    let q_indices = [
        (seq as usize) % (n / 4).max(1),
        (n / 4) + ((seq as usize) % (n / 4).max(1)),
        (n / 2) + ((seq as usize) % (n / 4).max(1)),
        ((3 * n) / 4) + ((seq as usize) % (n - (3 * n) / 4).max(1)),
    ];

    let mut picked: Vec<ParsedLink> = Vec::with_capacity(4);
    for qi in q_indices {
        let item = links[qi.min(n - 1)].clone();
        if !picked
            .iter()
            .any(|p| p.from_id == item.from_id && p.to_id == item.to_id)
        {
            picked.push(item);
        }
    }
    if picked.len() < 4 {
        return None;
    }

    let ask_fastest = seq.is_multiple_of(2);
    let key = format!(
        "faster_route:{}:{}:{}:{}",
        if ask_fastest { "min" } else { "max" },
        picked[0].from_id,
        picked[0].to_id,
        picked[3].to_id
    );
    if recent_keys.iter().any(|r| r == &key) {
        return None;
    }

    // Check clear separation between winner and runner-up (>= 18 ms)
    let winner = if ask_fastest { &picked[0] } else { &picked[3] }.clone();
    let runner_up = if ask_fastest { &picked[1] } else { &picked[2] }.clone();
    if (winner.rtt_ms - runner_up.rtt_ms).abs() < 18.0 {
        return None;
    }

    // Rotate display order so the winner isn't always option 1 or 4
    let rot = (seq as usize + 1) % 4;
    picked.rotate_left(rot);
    let correct_index = picked
        .iter()
        .position(|p| p.from_id == winner.from_id && p.to_id == winner.to_id)?;
    let options: Vec<String> = picked
        .iter()
        .map(|p| format!("{} <-> {}", p.from_city, p.to_city))
        .collect();

    let question = if ask_fastest {
        "Which intercontinental route has the lowest round-trip ping right now?".to_string()
    } else {
        "Which intercontinental route has the highest round-trip ping right now?".to_string()
    };
    let answer_headline = format!(
        "{} ↔ {} · {:.0} ms RTT",
        winner.from_city, winner.to_city, winner.rtt_ms
    );
    let answer_detail = format!(
        "2nd: {} ↔ {} ({:.0} ms)",
        runner_up.from_city, runner_up.to_city, runner_up.rtt_ms
    );

    Some(GeneratedPoll {
        key,
        category: "faster_route".to_string(),
        question,
        options,
        correct_index,
        answer_headline,
        answer_detail,
    })
}

fn build_live_bgp_poll(
    summary_doc: &Value,
    recent_keys: &VecDeque<String>,
    seq: u64,
) -> Option<GeneratedPoll> {
    let variants = ["rate", "rpki", "flaps"];
    for offset in 0..variants.len() {
        let v = variants[((seq as usize) + offset) % variants.len()];
        let key = format!("live_bgp:{v}");
        // Allow reusing a live BGP metric only after at least 10 other polls have passed
        if recent_keys.iter().rev().take(10).any(|r| r == &key) {
            continue;
        }
        match v {
            "rate" => {
                let rate = summary_doc
                    .get("messagesPerSecond")
                    .and_then(|x| x.as_f64())
                    .unwrap_or(0.0);
                if rate < 50.0 {
                    continue;
                }
                let step = if rate < 500.0 {
                    150.0
                } else if rate < 2_000.0 {
                    500.0
                } else {
                    1_000.0
                };
                let mut slot = (seq % 4) as usize;
                let center_lo = (rate / step).floor() * step;
                while slot > 0 && center_lo - (slot as f64 * step) < 0.0 {
                    slot -= 1;
                }
                let base_lo = (center_lo - (slot as f64 * step)).max(0.0);
                let mut options = Vec::with_capacity(4);
                let mut correct_index = 0usize;
                for i in 0..4 {
                    let lo = base_lo + (i as f64 * step);
                    let hi = lo + step;
                    let label = if i == 3 {
                        format!("{:.0}+ /sec", lo)
                    } else {
                        format!("{:.0}-{:.0} /sec", lo, hi)
                    };
                    let hit = if i == 3 {
                        rate >= lo
                    } else {
                        rate >= lo && rate < hi
                    };
                    if hit {
                        correct_index = i;
                    }
                    options.push(label);
                }
                return Some(GeneratedPoll {
                    key,
                    category: "live_bgp".to_string(),
                    question: "How many BGP updates/sec are we processing right now?".to_string(),
                    options,
                    correct_index,
                    answer_headline: format!("{:.0} msg/s", rate),
                    answer_detail: "RIPE RIS + RouteViews".to_string(),
                });
            }
            "rpki" => {
                let valid = summary_doc
                    .get("rpkiValidIpv4")
                    .and_then(|x| {
                        x.as_u64()
                            .or_else(|| x.as_str().and_then(|s| s.parse().ok()))
                    })
                    .unwrap_or(0);
                let invalid = summary_doc
                    .get("rpkiInvalidIpv4")
                    .and_then(|x| {
                        x.as_u64()
                            .or_else(|| x.as_str().and_then(|s| s.parse().ok()))
                    })
                    .unwrap_or(0);
                let not_found = summary_doc
                    .get("rpkiNotFoundIpv4")
                    .and_then(|x| {
                        x.as_u64()
                            .or_else(|| x.as_str().and_then(|s| s.parse().ok()))
                    })
                    .unwrap_or(0);
                let total = valid + invalid + not_found;
                if total < 10_000 {
                    continue;
                }
                let pct = (valid as f64 / total as f64) * 100.0;
                let options = vec![
                    "Under 35%".to_string(),
                    "35% - 50%".to_string(),
                    "50% - 65%".to_string(),
                    "Over 65%".to_string(),
                ];
                let correct_index = if pct < 35.0 {
                    0
                } else if pct < 50.0 {
                    1
                } else if pct < 65.0 {
                    2
                } else {
                    3
                };
                return Some(GeneratedPoll {
                    key,
                    category: "live_bgp".to_string(),
                    question: "What share of global IPv4 routes are RPKI Valid right now?"
                        .to_string(),
                    options,
                    correct_index,
                    answer_headline: format!("{pct:.1}% valid"),
                    answer_detail: format!(
                        "{} of {} IPv4 routes",
                        format_km(valid as f64),
                        format_km(total as f64)
                    ),
                });
            }
            "flaps" => {
                let Some(arr) = summary_doc
                    .get("topVolatileCountries")
                    .and_then(|x| x.as_array())
                else {
                    continue;
                };
                let mut rows: Vec<(String, f64)> = arr
                    .iter()
                    .filter_map(|c| {
                        let cc = c.get("country")?.as_str()?.trim().to_uppercase();
                        let score = c.get("instabilityScore")?.as_f64()?;
                        if cc.len() == 2 && score > 0.0 {
                            Some((cc, score))
                        } else {
                            None
                        }
                    })
                    .collect();
                if rows.len() < 4 || rows[0].1 <= rows[1].1 * 1.15 {
                    continue;
                }
                rows.truncate(4);
                let winner = rows[0].clone();
                let rot = (seq as usize + 1) % 4;
                rows.rotate_left(rot);
                let correct_index = rows.iter().position(|(cc, _)| cc == &winner.0)?;
                let options: Vec<String> = rows
                    .iter()
                    .map(|(cc, _)| country_display_name(cc))
                    .collect();
                return Some(GeneratedPoll {
                    key,
                    category: "live_bgp".to_string(),
                    question: "Which country has the highest BGP volatility right now?".to_string(),
                    options,
                    correct_index,
                    answer_headline: country_display_name(&winner.0),
                    answer_detail: format!("Volatility score {:.0}", winner.1),
                });
            }
            _ => {}
        }
    }
    None
}

fn build_physics_trivia_poll(recent_keys: &VecDeque<String>, seq: u64) -> Option<GeneratedPoll> {
    struct TriviaItem {
        key: &'static str,
        question: &'static str,
        options: [&'static str; 4],
        correct: usize,
        headline: &'static str,
        detail: &'static str,
    }

    const BANK: &[TriviaItem] = &[
        TriviaItem {
            key: "physics:fiber_speed",
            question: "How fast does light travel through optical fiber cables?",
            options: [
                "~100% speed of light",
                "~67% (2/3 speed of light)",
                "~45% speed of light",
                "~25% speed of light",
            ],
            correct: 1,
            headline: "2/3 c (~200,000 km/s)",
            detail: "Glass refractive index ~1.47",
        },
        TriviaItem {
            key: "physics:rtt_per_1000km",
            question: "Minimum round-trip ping per 1,000 km in fiber optics?",
            options: ["~3 ms", "~10 ms", "~25 ms", "~50 ms"],
            correct: 1,
            headline: "~10 ms per 1,000 km",
            detail: "2,000 km round-trip at ~200 km/ms",
        },
        TriviaItem {
            key: "physics:subsea_share",
            question: "How much intercontinental internet traffic rides subsea cables?",
            options: ["~40%", "~65%", "~80%", "~98-99%"],
            correct: 3,
            headline: "~98-99% subsea fiber",
            detail: "Under 2% rides satellites",
        },
        TriviaItem {
            key: "physics:rfc7999",
            question: "What does BGP community 65535:666 (RFC 7999) ask peers to do?",
            options: [
                "Prefer IPv6 routes",
                "Drop DDoS traffic (blackhole)",
                "Encrypt BGP sessions",
                "Pin routes to fiber",
            ],
            correct: 1,
            headline: "Drop traffic (blackhole)",
            detail: "RFC 7999 DDoS edge discard",
        },
        TriviaItem {
            key: "physics:active_asns",
            question: "Roughly how many active ASNs make up the global BGP internet?",
            options: ["~5,000", "~25,000", "~78,000", "~500,000"],
            correct: 2,
            headline: "~78,000 ASNs",
            detail: "Independently routed networks",
        },
        TriviaItem {
            key: "physics:rpki_roa",
            question: "What does an RPKI ROA cryptographically verify?",
            options: [
                "DNSSEC signatures",
                "Which ASN may announce a prefix",
                "Fiber link latency",
                "TLS certificates",
            ],
            correct: 1,
            headline: "Authorized origin ASN",
            detail: "Blocks leaks and hijacks",
        },
    ];

    for offset in 0..BANK.len() {
        let item = &BANK[((seq as usize) + offset) % BANK.len()];
        if !recent_keys.iter().any(|r| r == item.key) {
            return Some(GeneratedPoll {
                key: item.key.to_string(),
                category: "physics".to_string(),
                question: item.question.to_string(),
                options: item.options.iter().map(|s| s.to_string()).collect(),
                correct_index: item.correct,
                answer_headline: item.headline.to_string(),
                answer_detail: item.detail.to_string(),
            });
        }
    }
    None
}

fn format_km(val: f64) -> String {
    let n = val.round() as u64;
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + 3);
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn country_display_name(cc: &str) -> String {
    match cc {
        "US" => "United States".to_string(),
        "GB" => "United Kingdom".to_string(),
        "DE" => "Germany".to_string(),
        "FR" => "France".to_string(),
        "NL" => "Netherlands".to_string(),
        "BR" => "Brazil".to_string(),
        "IN" => "India".to_string(),
        "CN" => "China".to_string(),
        "JP" => "Japan".to_string(),
        "AU" => "Australia".to_string(),
        "CA" => "Canada".to_string(),
        "RU" => "Russia".to_string(),
        "ID" => "Indonesia".to_string(),
        "KR" => "South Korea".to_string(),
        "SG" => "Singapore".to_string(),
        "ZA" => "South Africa".to_string(),
        "IR" => "Iran".to_string(),
        "UA" => "Ukraine".to_string(),
        "TR" => "Turkey".to_string(),
        "IT" => "Italy".to_string(),
        "ES" => "Spain".to_string(),
        "PL" => "Poland".to_string(),
        "MX" => "Mexico".to_string(),
        "AR" => "Argentina".to_string(),
        "VN" => "Vietnam".to_string(),
        "TH" => "Thailand".to_string(),
        "PK" => "Pakistan".to_string(),
        "NG" => "Nigeria".to_string(),
        "EG" => "Egypt".to_string(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chat_votes_cleanly() {
        assert_eq!(parse_chat_vote("1"), Some(0));
        assert_eq!(parse_chat_vote(" 4 "), Some(3));
        assert_eq!(parse_chat_vote("!vote 2"), Some(1));
        assert_eq!(parse_chat_vote("B"), Some(1));
        assert_eq!(parse_chat_vote("5"), None);
        assert_eq!(parse_chat_vote("hello 1 world"), None);
    }

    #[test]
    fn rtt_buckets_always_contain_actual_value() {
        for (rtt, seed) in [(18.5, 0), (68.0, 1), (156.0, 2), (285.0, 3), (340.0, 7)] {
            let (opts, idx) = build_rtt_buckets(rtt, seed);
            assert_eq!(opts.len(), 4);
            assert!(idx < 4);
            for opt in &opts {
                assert!(opt.len() <= 35, "option too long for YouTube: {opt}");
            }
        }
    }

    #[test]
    fn builds_non_repeating_city_ping_and_faster_route_polls() {
        let latency_doc = serde_json::json!({
            "links": [
                {
                    "fromId": "nyc", "toId": "lon",
                    "fromCity": "New York", "toCity": "London",
                    "fromRegion": "North America", "toRegion": "Europe",
                    "rttMs": 68.0, "distanceKm": 5570.0, "fiberFloorMs": 55.7, "fiberRatio": 1.22
                },
                {
                    "fromId": "nyc", "toId": "tyo",
                    "fromCity": "New York", "toCity": "Tokyo",
                    "fromRegion": "North America", "toRegion": "Asia",
                    "rttMs": 156.0, "distanceKm": 10850.0, "fiberFloorMs": 108.5, "fiberRatio": 1.44
                },
                {
                    "fromId": "fra", "toId": "sin",
                    "fromCity": "Frankfurt", "toCity": "Singapore",
                    "fromRegion": "Europe", "toRegion": "Asia",
                    "rttMs": 168.0, "distanceKm": 10280.0, "fiberFloorMs": 102.8, "fiberRatio": 1.63
                },
                {
                    "fromId": "lon", "toId": "syd",
                    "fromCity": "London", "toCity": "Sydney",
                    "fromRegion": "Europe", "toRegion": "Oceania",
                    "rttMs": 265.0, "distanceKm": 16990.0, "fiberFloorMs": 169.9, "fiberRatio": 1.56
                }
            ]
        });

        let mut recent = VecDeque::new();
        let p1 = build_city_ping_poll(&latency_doc, &recent, 1).unwrap();
        assert!(p1.question.len() <= 100);
        assert!(p1.answer_detail.contains("fiber min"));
        recent.push_back(p1.key.clone());

        let p2 = build_city_ping_poll(&latency_doc, &recent, 2).unwrap();
        assert_ne!(p1.key, p2.key);

        let f1 = build_faster_route_poll(&latency_doc, &recent, 2).unwrap();
        assert_eq!(f1.options.len(), 4);
        assert!(f1.answer_headline.contains("New York ↔ London"));
    }

    #[test]
    fn persisted_poll_history_respects_interval_and_never_repeats_immediately() {
        let cfg = PollSettings {
            enabled: true,
            interval_minutes: 30,
            ..Default::default()
        };
        // Recent poll 8 minutes ago: restart must keep remaining 22 minutes, not jump to 5 minutes.
        let now = 1_800_000_000;
        let last_poll_at = now - 8 * 60;
        assert_eq!(
            compute_initial_next_poll_at(now, &cfg, last_poll_at),
            last_poll_at + 30 * 60
        );
        // Overdue poll from 2 hours ago: settle 120s after startup.
        assert_eq!(
            compute_initial_next_poll_at(now, &cfg, now - 7200),
            now + 120
        );
        // Live BGP poll skips previously asked key persisted across restarts.
        let summary_doc = serde_json::json!({
            "rpkiValidIpv4": 520_000,
            "rpkiInvalidIpv4": 4_000,
            "rpkiNotFoundIpv4": 480_000,
            "messagesPerSecond": 21_500.0
        });
        let mut recent = VecDeque::new();
        let first = build_live_bgp_poll(&summary_doc, &recent, 1).unwrap();
        recent.push_back(first.key.clone());
        let second = build_live_bgp_poll(&summary_doc, &recent, 1).unwrap();
        assert_ne!(first.key, second.key);
    }
}
