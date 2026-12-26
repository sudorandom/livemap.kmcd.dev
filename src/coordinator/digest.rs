use crate::coordinator::db::{CoordinatorDb, StoredDailyPost};
use anyhow::Result;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyScheduleConfig {
    #[serde(default)]
    pub publishing_enabled: bool,
    pub auto_publish: bool,
    pub publish_hour_utc: u8,
    pub publish_youtube: bool,
    pub publish_twitch: bool,
    pub webhook_url: String,
}

impl Default for DailyScheduleConfig {
    fn default() -> Self {
        Self {
            publishing_enabled: false,
            auto_publish: false,
            publish_hour_utc: 23,
            publish_youtube: false,
            publish_twitch: true,
            webhook_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishOutcome {
    pub published_any: bool,
    pub youtube: String,
    pub twitch: String,
    pub webhook: String,
}

async fn post_collector_json(client: &reqwest::Client, url: &str, body: Value) -> Option<Value> {
    match client.post(url).json(&body).send().await {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok(),
        _ => None,
    }
}

/// Smart daily event digest builder for YouTube Community Posts & Twitch updates.
/// Uses SQLite history (`announced_items`) to avoid repeating chronic daily flappers or
/// previously highlighted CVEs/outages unless a genuinely new spike occurs.
/// Never produces a publishable post when the collector is unreachable, returning zero
/// telemetry, or when no genuinely new noteworthy events occurred.
pub async fn generate_daily_digest(
    collector_url: &str,
    db: &CoordinatorDb,
    dry_run: bool,
) -> Result<StoredDailyPost> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()?;
    let base = collector_url.trim_end_matches('/');

    let summary = post_collector_json(
        &client,
        &format!("{base}/livemap.v1.LiveMapService/GetSummary"),
        serde_json::json!({}),
    )
    .await;
    let outages = post_collector_json(
        &client,
        &format!("{base}/livemap.v1.LiveMapService/GetCloudflareOutages"),
        serde_json::json!({}),
    )
    .await
    .unwrap_or(Value::Null);
    let alerts = post_collector_json(
        &client,
        &format!("{base}/livemap.v1.LiveMapService/GetRecentAlerts"),
        serde_json::json!({ "liveOnly": false }),
    )
    .await
    .unwrap_or(Value::Null);
    let vulns = post_collector_json(
        &client,
        &format!("{base}/livemap.v1.LiveMapService/GetRecentVulnerabilities"),
        serde_json::json!({}),
    )
    .await
    .unwrap_or(Value::Null);
    let seizures = post_collector_json(
        &client,
        &format!("{base}/livemap.v1.LiveMapService/GetSeizures"),
        serde_json::json!({}),
    )
    .await
    .unwrap_or(Value::Null);

    Ok(compose_smart_digest(
        summary.as_ref(),
        &outages,
        &alerts,
        &vulns,
        &seizures,
        db,
        dry_run,
    ))
}

/// Publishes a generated daily recap to YouTube (Community Posts API),
/// Twitch Helix Chat Announcements, and an optional external webhook.
pub async fn publish_daily_digest(
    post: &mut StoredDailyPost,
    db: &CoordinatorDb,
    schedule: &DailyScheduleConfig,
) -> PublishOutcome {
    if !schedule.publishing_enabled {
        return PublishOutcome {
            published_any: false,
            youtube: "Publishing disabled".to_string(),
            twitch: "Publishing disabled".to_string(),
            webhook: "Publishing disabled".to_string(),
        };
    }

    if !post.worth_publishing || post.highlighted_events.is_empty() {
        let reason = post
            .skip_reason
            .clone()
            .unwrap_or_else(|| "No noteworthy events met publishing criteria".to_string());
        db.log_event(
            "digest",
            "info",
            "publisher",
            &format!("Skipped publishing daily recap ({}): {reason}", post.date),
            &serde_json::json!({ "date": post.date, "skip_reason": reason }),
        );
        return PublishOutcome {
            published_any: false,
            youtube: format!("Skipped ({reason})"),
            twitch: format!("Skipped ({reason})"),
            webhook: format!("Skipped ({reason})"),
        };
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let mut published_any = false;

    // 1. YouTube: Community Posts API (`posts.insert`)
    let youtube = if !schedule.publish_youtube {
        "Skipped (disabled)".to_string()
    } else if let Some(token) =
        crate::coordinator::oauth::get_valid_youtube_token(db, &client).await
    {
        let mut channel_id = db.get_keys_summary().youtube_channel_id;
        if channel_id.is_empty()
            && let Ok(ch) =
                crate::coordinator::oauth::discover_youtube_channel(db, &client, &token).await
        {
            channel_id = ch.id;
        }

        if channel_id.is_empty() {
            "Not published (YouTube Channel ID not configured)".to_string()
        } else {
            let body = serde_json::json!({
                "snippet": {
                    "channelId": channel_id,
                    "textDisplay": post.youtube_post,
                }
            });
            match client
                .post("https://youtube.googleapis.com/youtube/v3/posts?part=snippet")
                .bearer_auth(&token)
                .json(&body)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    published_any = true;
                    "Published to YouTube Community Posts".to_string()
                }
                Ok(resp) if resp.status().as_u16() == 404 => {
                    "Posts API returned 404 (Google Cloud project requires YouTube Posts API pilot access)"
                        .to_string()
                }
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let detail = resp
                        .json::<Value>()
                        .await
                        .ok()
                        .and_then(|j| {
                            j.pointer("/error/message")
                                .and_then(|v| v.as_str())
                                .map(String::from)
                        });
                    match detail {
                        Some(msg) => format!("Posts API HTTP {status}: {msg}"),
                        None => format!("Posts API HTTP {status}"),
                    }
                }
                Err(e) => format!("YouTube Posts request failed: {e}"),
            }
        }
    } else {
        "Not published (YouTube OAuth token not configured)".to_string()
    };

    // 2. Twitch: Highlighted Helix Chat Announcement (`POST /helix/chat/announcements`)
    let twitch = if !schedule.publish_twitch {
        "Skipped (disabled)".to_string()
    } else if let Some(raw_tok) =
        crate::coordinator::oauth::get_valid_twitch_token(db, &client).await
    {
        let client_id = crate::coordinator::oauth::twitch_client_id(db).unwrap_or_default();
        if client_id.is_empty() {
            "Not published (set Twitch Client ID in credentials or TWITCH_CLIENT_ID env)"
                .to_string()
        } else {
            let bearer = raw_tok.trim_start_matches("oauth:");
            match client
                .get("https://api.twitch.tv/helix/users")
                .header("Client-Id", &client_id)
                .bearer_auth(bearer)
                .send()
                .await
            {
                Ok(u_resp) if u_resp.status().is_success() => {
                    let u_json = u_resp.json::<Value>().await.unwrap_or_default();
                    if let Some(uid) = u_json.pointer("/data/0/id").and_then(|v| v.as_str()) {
                        let msg: String = post.twitch_post.chars().take(495).collect();
                        let ann_url = format!(
                            "https://api.twitch.tv/helix/chat/announcements?broadcaster_id={uid}&moderator_id={uid}"
                        );
                        match client
                            .post(&ann_url)
                            .header("Client-Id", &client_id)
                            .bearer_auth(bearer)
                            .json(&serde_json::json!({ "message": msg, "color": "purple" }))
                            .send()
                            .await
                        {
                            Ok(r) if r.status().is_success() => {
                                published_any = true;
                                "Published highlighted Twitch chat announcement".to_string()
                            }
                            Ok(r) => format!(
                                "Twitch Helix HTTP {} (needs moderator:manage:announcements scope)",
                                r.status().as_u16()
                            ),
                            Err(e) => format!("Twitch request failed: {e}"),
                        }
                    } else {
                        "Unable to resolve Twitch broadcaster ID from token".to_string()
                    }
                }
                Ok(r) => format!("Twitch auth check failed (HTTP {})", r.status().as_u16()),
                Err(e) => format!("Twitch request failed: {e}"),
            }
        }
    } else {
        "Not published (Twitch OAuth token not configured)".to_string()
    };

    // 3. Optional Webhook (Discord / Slack / custom)
    let webhook = if schedule.webhook_url.trim().is_empty() {
        "Not configured".to_string()
    } else {
        let payload = serde_json::json!({
            "content": post.youtube_post,
            "text": post.youtube_post,
            "title": post.title,
        });
        match client
            .post(schedule.webhook_url.trim())
            .json(&payload)
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                published_any = true;
                "Delivered to webhook".to_string()
            }
            Ok(r) => format!("Webhook HTTP {}", r.status().as_u16()),
            Err(e) => format!("Webhook failed: {e}"),
        }
    };

    post.published = published_any;
    let _ = db.save_daily_post(post);
    db.log_event(
        "digest",
        if published_any { "info" } else { "warn" },
        "publisher",
        &format!(
            "Daily recap publish attempt ({}): YT={} | TW={}",
            post.date, youtube, twitch
        ),
        &serde_json::json!({ "youtube": youtube, "twitch": twitch, "webhook": webhook }),
    );

    PublishOutcome {
        published_any,
        youtube,
        twitch,
        webhook,
    }
}

fn country_display_name(raw: &str) -> String {
    let code = raw.trim().to_ascii_uppercase();
    let mapped = match code.as_str() {
        "AF" => "Afghanistan",
        "AL" => "Albania",
        "DZ" => "Algeria",
        "AO" => "Angola",
        "AR" => "Argentina",
        "AM" => "Armenia",
        "AU" => "Australia",
        "AT" => "Austria",
        "AZ" => "Azerbaijan",
        "BH" => "Bahrain",
        "BD" => "Bangladesh",
        "BY" => "Belarus",
        "BE" => "Belgium",
        "BZ" => "Belize",
        "BJ" => "Benin",
        "BO" => "Bolivia",
        "BA" => "Bosnia and Herzegovina",
        "BW" => "Botswana",
        "BR" => "Brazil",
        "BG" => "Bulgaria",
        "BF" => "Burkina Faso",
        "BI" => "Burundi",
        "KH" => "Cambodia",
        "CM" => "Cameroon",
        "CA" => "Canada",
        "CF" => "Central African Republic",
        "TD" => "Chad",
        "CL" => "Chile",
        "CN" => "China",
        "CO" => "Colombia",
        "CG" => "Republic of the Congo",
        "CD" => "DR Congo",
        "CR" => "Costa Rica",
        "CI" => "Ivory Coast",
        "HR" => "Croatia",
        "CU" => "Cuba",
        "CY" => "Cyprus",
        "CZ" => "Czechia",
        "DK" => "Denmark",
        "DJ" => "Djibouti",
        "DO" => "Dominican Republic",
        "EC" => "Ecuador",
        "EG" => "Egypt",
        "SV" => "El Salvador",
        "EE" => "Estonia",
        "ET" => "Ethiopia",
        "FI" => "Finland",
        "FR" => "France",
        "GA" => "Gabon",
        "GE" => "Georgia",
        "DE" => "Germany",
        "GH" => "Ghana",
        "GR" => "Greece",
        "GT" => "Guatemala",
        "GN" => "Guinea",
        "HT" => "Haiti",
        "HN" => "Honduras",
        "HK" => "Hong Kong",
        "HU" => "Hungary",
        "IS" => "Iceland",
        "IN" => "India",
        "ID" => "Indonesia",
        "IR" => "Iran",
        "IQ" => "Iraq",
        "IE" => "Ireland",
        "IL" => "Israel",
        "IT" => "Italy",
        "JM" => "Jamaica",
        "JP" => "Japan",
        "JO" => "Jordan",
        "KZ" => "Kazakhstan",
        "KE" => "Kenya",
        "KW" => "Kuwait",
        "KG" => "Kyrgyzstan",
        "LA" => "Laos",
        "LV" => "Latvia",
        "LB" => "Lebanon",
        "LY" => "Libya",
        "LT" => "Lithuania",
        "LU" => "Luxembourg",
        "MG" => "Madagascar",
        "MW" => "Malawi",
        "MY" => "Malaysia",
        "ML" => "Mali",
        "MR" => "Mauritania",
        "MU" => "Mauritius",
        "MX" => "Mexico",
        "MD" => "Moldova",
        "MN" => "Mongolia",
        "ME" => "Montenegro",
        "MA" => "Morocco",
        "MZ" => "Mozambique",
        "MM" => "Myanmar",
        "NA" => "Namibia",
        "NP" => "Nepal",
        "NL" => "Netherlands",
        "NZ" => "New Zealand",
        "NI" => "Nicaragua",
        "NE" => "Niger",
        "NG" => "Nigeria",
        "KP" => "North Korea",
        "MK" => "North Macedonia",
        "NO" => "Norway",
        "OM" => "Oman",
        "PK" => "Pakistan",
        "PS" => "Palestine",
        "PA" => "Panama",
        "PG" => "Papua New Guinea",
        "PY" => "Paraguay",
        "PE" => "Peru",
        "PH" => "Philippines",
        "PL" => "Poland",
        "PT" => "Portugal",
        "PR" => "Puerto Rico",
        "QA" => "Qatar",
        "RO" => "Romania",
        "RU" => "Russia",
        "RW" => "Rwanda",
        "SA" => "Saudi Arabia",
        "SN" => "Senegal",
        "RS" => "Serbia",
        "SL" => "Sierra Leone",
        "SG" => "Singapore",
        "SK" => "Slovakia",
        "SI" => "Slovenia",
        "SO" => "Somalia",
        "ZA" => "South Africa",
        "KR" => "South Korea",
        "SS" => "South Sudan",
        "ES" => "Spain",
        "LK" => "Sri Lanka",
        "SD" => "Sudan",
        "SE" => "Sweden",
        "CH" => "Switzerland",
        "SY" => "Syria",
        "TW" => "Taiwan",
        "TJ" => "Tajikistan",
        "TZ" => "Tanzania",
        "TH" => "Thailand",
        "TG" => "Togo",
        "TT" => "Trinidad and Tobago",
        "TN" => "Tunisia",
        "TR" => "Turkey",
        "TM" => "Turkmenistan",
        "UG" => "Uganda",
        "UA" => "Ukraine",
        "AE" => "UAE",
        "GB" => "United Kingdom",
        "US" => "United States",
        "UY" => "Uruguay",
        "UZ" => "Uzbekistan",
        "VE" => "Venezuela",
        "VN" => "Vietnam",
        "YE" => "Yemen",
        "ZM" => "Zambia",
        "ZW" => "Zimbabwe",
        _ => "",
    };
    if mapped.is_empty() {
        raw.trim().to_string()
    } else {
        mapped.to_string()
    }
}

fn with_indefinite_article(word: &str) -> String {
    let trimmed = word.trim();
    let starts_vowel = trimmed
        .chars()
        .next()
        .map(|c| matches!(c.to_ascii_lowercase(), 'a' | 'e' | 'i' | 'o' | 'u'))
        .unwrap_or(false);
    if starts_vowel {
        format!("an {trimmed}")
    } else {
        format!("a {trimmed}")
    }
}

fn parse_unix_secs(v: Option<&Value>) -> Option<i64> {
    let raw = v?;
    let n = raw
        .as_i64()
        .or_else(|| raw.as_u64().and_then(|u| i64::try_from(u).ok()))
        .or_else(|| raw.as_str().and_then(|s| s.trim().parse::<i64>().ok()))?;
    if n <= 0 {
        return None;
    }
    Some(if n > 10_000_000_000 { n / 1000 } else { n })
}

fn parse_iso_timestamp_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp());
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return d.and_hms_opt(23, 59, 59).map(|dt| dt.and_utc().timestamp());
    }
    None
}

fn is_outage_within_24h(o: &Value, now_ts: i64) -> bool {
    if o.get("ongoing").and_then(|v| v.as_bool()).unwrap_or(false) {
        return true;
    }
    let end_ts = o
        .get("endDate")
        .and_then(|v| v.as_str())
        .and_then(parse_iso_timestamp_secs);
    let start_ts = o
        .get("startDate")
        .and_then(|v| v.as_str())
        .and_then(parse_iso_timestamp_secs);
    match end_ts.or(start_ts) {
        Some(ts) => now_ts - ts <= 86400,
        None => true,
    }
}

fn is_cve_added_within_24h(date_added: &str, now_ts: i64) -> bool {
    let Ok(date) = chrono::NaiveDate::parse_from_str(date_added.trim(), "%Y-%m-%d") else {
        return false;
    };
    // CISA KEV publishes calendar dates (YYYY-MM-DD) without an hour, typically during US business
    // hours (~15:00-21:00 UTC). Anchoring at 21:00 UTC keeps same-day and late-yesterday entries
    // eligible within 24 hours while excluding 2+ day old CVEs from the 7-day overlay window.
    let Some(pub_ts) = date
        .and_hms_opt(21, 0, 0)
        .map(|dt| dt.and_utc().timestamp())
    else {
        return false;
    };
    let age = now_ts - pub_ts;
    (-86400..=86400).contains(&age)
}

fn skipped_daily_post(today: String, reason: &str) -> StoredDailyPost {
    StoredDailyPost {
        id: Uuid::new_v4().to_string(),
        date: today.clone(),
        title: format!("Global Internet Routing Recap ({today})"),
        youtube_post: String::new(),
        twitch_post: String::new(),
        highlighted_events: Vec::new(),
        published: false,
        created_at: Utc::now().timestamp(),
        worth_publishing: false,
        skip_reason: Some(reason.to_string()),
    }
}

#[derive(Debug, Clone)]
struct OutageEvent {
    id: String,
    scope: String,
    cause_raw: String,
    cause_phrase: Option<String>,
    description: String,
    ongoing: bool,
}

#[derive(Debug, Clone)]
struct AlertEvent {
    dedup_key: String,
    target: String,
    country: String,
    label: String,
    is_major_kind: bool,
    prefixes: u64,
    score: f64,
}

#[derive(Debug, Clone)]
struct CveEvent {
    cve_id: String,
    name: String,
    vendor_product: String,
    cvss: Option<f64>,
}

#[derive(Debug, Clone)]
struct SeizureEvent {
    id: String,
    agency_name: String,
    agency_asn: u64,
    prefix_count: u64,
    ipv4_ips: u64,
    country_count: usize,
    rdap_tag: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DayIntensity {
    Major,
    Busy,
    Focused,
    Light,
}

fn format_cause_phrase(raw: &str) -> Option<String> {
    let norm = raw.trim().to_ascii_uppercase();
    if norm.is_empty() || norm == "UNKNOWN" || norm == "OTHER" {
        return None;
    }
    let phrase = match norm.as_str() {
        "CABLE_CUT" | "SUBSEA_CABLE" => "a cable cut",
        "GOVERNMENT_DIRECTED" => "a government shutdown",
        "POWER_OUTAGE" => "a power outage",
        "TECHNICAL_PROBLEM" => "a technical issue",
        "WEATHER" => "severe weather",
        "FIRE" => "a fire",
        "CYBERATTACK" => "a cyberattack",
        "MAINTENANCE" => "maintenance",
        "MILITARY_ACTION" => "military activity",
        _ => {
            let cleaned = raw.trim().replace('_', " ").to_ascii_lowercase();
            return Some(format!("a {cleaned}"));
        }
    };
    Some(phrase.to_string())
}

fn count_word(n: usize) -> String {
    match n {
        1 => "one".to_string(),
        2 => "two".to_string(),
        3 => "three".to_string(),
        4 => "four".to_string(),
        5 => "five".to_string(),
        6 => "six".to_string(),
        7 => "seven".to_string(),
        8 => "eight".to_string(),
        9 => "nine".to_string(),
        _ => n.to_string(),
    }
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => String::new(),
    }
}

fn join_english(items: &[String]) -> String {
    match items.len() {
        0 => String::new(),
        1 => items[0].clone(),
        2 => format!("{} and {}", items[0], items[1]),
        3 => format!("{}, {}, and {}", items[0], items[1], items[2]),
        n => format!("{}, {}, and {} others", items[0], items[1], n - 2),
    }
}

fn day_seed(today: &str) -> usize {
    today.bytes().fold(0usize, |acc, b| {
        acc.wrapping_mul(31).wrapping_add(b as usize)
    })
}

fn truncate_clean(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let slice: String = text.chars().take(max_chars.saturating_sub(3)).collect();
    if let Some(pos) = slice.rfind(". ") {
        if pos >= max_chars / 2 {
            return format!("{}.", &slice[..pos]);
        }
    }
    if let Some(pos) = slice.rfind(' ') {
        return format!("{}...", slice[..pos].trim_end_matches([',', ';', ':']));
    }
    format!("{slice}...")
}

fn format_short_ips(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}K", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn extract_seizure_rdap_tag(seizure: &Value) -> Option<String> {
    let evidence = seizure.get("evidence")?.as_array()?;
    for item in evidence {
        let Some(text) = item.as_str() else {
            continue;
        };
        if text.starts_with("RDAP ")
            && let Some((_, val)) = text.split_once(": ")
        {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed.len() <= 32 {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn compute_intensity(
    outages: &[OutageEvent],
    alerts: &[AlertEvent],
    cves: &[CveEvent],
    seizures: &[SeizureEvent],
    peak_ddos: u64,
    worst_vol: Option<&(String, f64)>,
    rate_mps: f64,
) -> DayIntensity {
    let mut score: usize = 0;
    for o in outages {
        score += 3;
        if o.ongoing {
            score += 1;
        }
    }
    for _ in seizures {
        score += 3;
    }
    for a in alerts {
        score += if a.is_major_kind { 2 } else { 1 };
        if a.prefixes >= 50 {
            score += 1;
        }
    }
    for c in cves {
        score += if c.cvss.unwrap_or(0.0) >= 9.0 { 2 } else { 1 };
    }
    if peak_ddos >= 40 {
        score += 2;
    } else if peak_ddos >= 15 {
        score += 1;
    }
    if let Some((_, pct)) = worst_vol {
        if *pct >= 15.0 {
            score += 2;
        } else if *pct >= 5.0 {
            score += 1;
        }
    }
    if rate_mps >= 30_000.0 {
        score += 1;
    }

    let total_events = outages.len() + alerts.len() + cves.len() + seizures.len();
    if score >= 9 || outages.len() >= 3 || total_events >= 6 {
        DayIntensity::Major
    } else if score >= 5 || total_events >= 4 {
        DayIntensity::Busy
    } else if score >= 2 || total_events >= 1 {
        DayIntensity::Focused
    } else {
        DayIntensity::Light
    }
}

#[allow(clippy::too_many_arguments)]
fn build_narrative_summary(
    today: &str,
    intensity: DayIntensity,
    outages: &[OutageEvent],
    alerts: &[AlertEvent],
    cves: &[CveEvent],
    seizures: &[SeizureEvent],
    peak_ddos: u64,
    worst_vol: Option<&(String, f64)>,
) -> String {
    let seed = day_seed(today);
    let mut sentences: Vec<String> = Vec::new();
    let mut outages_covered = false;
    let mut alerts_covered = false;
    let mut cves_covered = false;
    let mut seizures_covered = false;

    // 1. Opening editorial sentence tuned to how hectic the last 24 hours were
    match intensity {
        DayIntensity::Major => {
            let lead = if outages.len() >= 3 {
                let opts = [
                    "Rough 24 hours on the internet.",
                    "Tough stretch for global connectivity today.",
                    "Unusually messy day across the map.",
                ];
                opts[seed % opts.len()]
            } else if alerts.len() >= 3 {
                let opts = [
                    "Noisy day on the global routing table.",
                    "BGP feeds stayed busy from start to finish today.",
                    "Heavy routing churn across the map over the last 24 hours.",
                ];
                opts[seed % opts.len()]
            } else {
                let opts = [
                    "Busy 24 hours across the map.",
                    "A lot happened across global routing today.",
                    "Hectic stretch on the internet over the last 24 hours.",
                ];
                opts[seed % opts.len()]
            };
            sentences.push(lead.to_string());
        }
        DayIntensity::Busy => {
            let opts = [
                "Active 24 hours across the global routing feeds.",
                "Plenty of movement on the map today.",
                "A busier day than usual on the routing table.",
            ];
            sentences.push(opts[seed % opts.len()].to_string());
        }
        DayIntensity::Focused => {
            if seizures.len() == 1 && outages.is_empty() && alerts.is_empty() {
                let s = &seizures[0];
                let ip_note = if s.ipv4_ips > 0 {
                    format!(" ({} IPv4 IPs)", format_short_ips(s.ipv4_ips))
                } else {
                    String::new()
                };
                sentences.push(format!(
                    "Global routing stayed mostly quiet today, aside from a law enforcement BGP seizure by {} (AS{}) covering {} prefixes{ip_note}.",
                    s.agency_name, s.agency_asn, s.prefix_count
                ));
                seizures_covered = true;
            } else if outages.len() == 1 && alerts.is_empty() && seizures.is_empty() {
                let o = &outages[0];
                let cause = o
                    .cause_phrase
                    .as_deref()
                    .map(|c| format!(" tied to {c}"))
                    .unwrap_or_default();
                let ongoing = if o.ongoing {
                    ", and it is still ongoing"
                } else {
                    ""
                };
                sentences.push(format!(
                    "Global routing stayed mostly steady today, except for an outage in {}{cause}{ongoing}.",
                    o.scope
                ));
                outages_covered = true;
            } else if alerts.len() == 1 && outages.is_empty() {
                let a = &alerts[0];
                let prefix_note = if a.prefixes > 0 {
                    format!(" across {} prefixes", a.prefixes)
                } else {
                    String::new()
                };
                sentences.push(format!(
                    "Most of the map stayed calm over the last 24 hours, aside from {} involving {}{prefix_note}.",
                    with_indefinite_article(&a.label),
                    a.target
                ));
                alerts_covered = true;
            } else if outages.is_empty() && alerts.is_empty() && !cves.is_empty() {
                if cves.len() == 1 {
                    let c = &cves[0];
                    let score = c
                        .cvss
                        .map(|n| format!(" (CVSS {n:.1})"))
                        .unwrap_or_default();
                    let subject = if !c.vendor_product.is_empty() {
                        format!("{} in {}", c.cve_id, c.vendor_product)
                    } else {
                        format!("{} ({})", c.cve_id, c.name)
                    };
                    sentences.push(format!(
                        "BGP routing stayed quiet today, though CISA added {subject}{score} to its Known Exploited Vulnerabilities catalog."
                    ));
                } else {
                    let ids: Vec<String> = cves.iter().map(|c| c.cve_id.clone()).collect();
                    sentences.push(format!(
                        "BGP routing stayed quiet today, while CISA flagged {} newly exploited flaws ({}).",
                        count_word(cves.len()),
                        join_english(&ids)
                    ));
                }
                cves_covered = true;
            } else {
                let opts = [
                    "A few notable incidents stood out on the map today.",
                    "Mostly steady globally, with a couple of clear hotspots over the last 24 hours.",
                ];
                sentences.push(opts[seed % opts.len()].to_string());
            }
        }
        DayIntensity::Light => {
            sentences
                .push("Mostly quiet across global routing over the last 24 hours.".to_string());
        }
    }

    // 2. Outages summary sentence
    if !outages_covered && !outages.is_empty() {
        let ongoing_count = outages.iter().filter(|o| o.ongoing).count();
        if outages.len() == 1 {
            let o = &outages[0];
            let cause = o
                .cause_phrase
                .as_deref()
                .map(|c| format!(" from {c}"))
                .unwrap_or_default();
            let ongoing = if o.ongoing { " (still ongoing)" } else { "" };
            sentences.push(format!(
                "Verified outage monitors flagged a disruption in {}{cause}{ongoing}.",
                o.scope
            ));
        } else {
            let scopes: Vec<String> = outages.iter().map(|o| o.scope.clone()).collect();
            let ongoing_tail = if ongoing_count == outages.len() {
                ", and all of them remain active"
            } else if ongoing_count > 0 {
                ", with some still active"
            } else {
                ""
            };
            sentences.push(format!(
                "{} separate outages hit {}{ongoing_tail}.",
                capitalize_first(&count_word(outages.len())),
                join_english(&scopes)
            ));
        }
    }

    // 2b. Law enforcement BGP seizures sentence
    if !seizures_covered && !seizures.is_empty() {
        if seizures.len() == 1 {
            let s = &seizures[0];
            let scope_note = if s.country_count > 1 {
                format!(" across {} countries", s.country_count)
            } else {
                String::new()
            };
            sentences.push(format!(
                "Law enforcement sinkhole tracking flagged {} (AS{}) announcing {} seized prefixes{scope_note}.",
                s.agency_name, s.agency_asn, s.prefix_count
            ));
        } else {
            let agencies: Vec<String> = seizures
                .iter()
                .map(|s| format!("{} (AS{})", s.agency_name, s.agency_asn))
                .collect();
            sentences.push(format!(
                "Law enforcement BGP seizures were active on {} agencies ({}).",
                count_word(seizures.len()),
                join_english(&agencies)
            ));
        }
    }

    // 3. BGP anomalies summary sentence
    if !alerts_covered && !alerts.is_empty() {
        let top = &alerts[0];
        let top_prefixes = if top.prefixes > 0 {
            format!(" ({} prefixes)", top.prefixes)
        } else {
            String::new()
        };
        if alerts.len() == 1 {
            sentences.push(format!(
                "On the BGP side, {} hit {}{top_prefixes}.",
                with_indefinite_article(&top.label),
                top.target
            ));
        } else {
            let top_prep = if !top.country.is_empty() && top.target == top.country {
                "in"
            } else {
                "on"
            };
            let second = &alerts[1];
            let sec_prep = if !second.country.is_empty() && second.target == second.country {
                "in"
            } else {
                "on"
            };
            let second_part = if alerts.len() == 2 {
                format!(
                    " and {} {sec_prep} {}",
                    with_indefinite_article(&second.label),
                    second.target
                )
            } else {
                format!(
                    ", alongside {} {sec_prep} {} and {} more",
                    with_indefinite_article(&second.label),
                    second.target,
                    alerts.len() - 2
                )
            };
            sentences.push(format!(
                "BGP monitors logged {} distinct routing incidents, led by {} {top_prep} {}{top_prefixes}{second_part}.",
                count_word(alerts.len()),
                with_indefinite_article(&top.label),
                top.target
            ));
        }
    }

    // 4. Security (CISA KEV), DDoS blackholing, and regional churn closing sentence
    let mut extras: Vec<String> = Vec::new();
    if !cves_covered && !cves.is_empty() {
        if cves.len() == 1 {
            let c = &cves[0];
            let score = c
                .cvss
                .map(|n| format!(" (CVSS {n:.1})"))
                .unwrap_or_default();
            let detail = if !c.vendor_product.is_empty() {
                format!("{} in {}{score}", c.cve_id, c.vendor_product)
            } else {
                format!("{}{score}", c.cve_id)
            };
            extras.push(format!("CISA added {detail} to the KEV list"));
        } else {
            let ids: Vec<String> = cves.iter().map(|c| c.cve_id.clone()).collect();
            extras.push(format!(
                "CISA added {} new exploited CVEs ({})",
                count_word(cves.len()),
                join_english(&ids)
            ));
        }
    }
    if peak_ddos >= 10 {
        let verb = if peak_ddos >= 40 {
            "spiked to"
        } else {
            "peaked at"
        };
        extras.push(format!(
            "DDoS blackholing {verb} {peak_ddos} concurrently mitigated prefixes"
        ));
    }
    if let Some((code, pct)) = worst_vol
        && *pct >= 5.0
    {
        extras.push(format!(
            "regional churn topped out in {code} at {pct:.1}% of monitored prefixes"
        ));
    }
    if !extras.is_empty() {
        let combined = match extras.len() {
            1 => format!("{}.", capitalize_first(&extras[0])),
            2 => format!("{}, while {}.", capitalize_first(&extras[0]), extras[1]),
            _ => format!(
                "{}, {}, and {}.",
                capitalize_first(&extras[0]),
                extras[1],
                extras[2]
            ),
        };
        sentences.push(combined);
    }

    sentences.join(" ")
}

pub fn compose_smart_digest(
    summary: Option<&Value>,
    outages: &Value,
    alerts: &Value,
    vulns: &Value,
    seizures: &Value,
    db: &CoordinatorDb,
    dry_run: bool,
) -> StoredDailyPost {
    let now_utc = Utc::now();
    let now_ts = now_utc.timestamp();
    let today = now_utc.format("%Y-%m-%d").to_string();

    let Some(summary) = summary else {
        return skipped_daily_post(
            today,
            "Collector unreachable; refusing to generate or publish an empty recap.",
        );
    };

    if summary
        .get("loadingHistorical")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return skipped_daily_post(
            today,
            "Collector is still loading historical data; skipping recap until telemetry settles.",
        );
    }

    let rate = summary
        .get("messagesPerSecond")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let ipv4_prefixes = summary
        .get("ipv4PrefixCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let ipv6_prefixes = summary
        .get("ipv6PrefixCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let total_prefixes = summary
        .get("prefixCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    if rate <= 0.0 || (ipv4_prefixes == 0 && ipv6_prefixes == 0 && total_prefixes == 0) {
        return skipped_daily_post(
            today,
            "Collector returned zero live BGP telemetry (0 msg/s or 0 tracked prefixes); refusing to publish.",
        );
    }

    let mut outage_events: Vec<OutageEvent> = Vec::new();
    let mut alert_events: Vec<AlertEvent> = Vec::new();
    let mut cve_events: Vec<CveEvent> = Vec::new();
    let mut seizure_events: Vec<SeizureEvent> = Vec::new();
    let mut keys_to_mark: Vec<(&str, String, String)> = Vec::new();

    // 1. Novel verified Cloudflare Radar outages active or ended in the last 24h
    if let Some(list) = outages.get("outages").and_then(|v| v.as_array()) {
        for o in list {
            let id = o.get("id").and_then(|s| s.as_str()).unwrap_or_default();
            if id.is_empty()
                || !is_outage_within_24h(o, now_ts)
                || db.was_announced_recently("daily_outage", id, 3 * 86400)
            {
                continue;
            }
            let scope = o
                .get("scope")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    o.get("asName")
                        .and_then(|s| s.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("Regional network")
                .to_string();
            let raw_cause = o.get("outageCause").and_then(|s| s.as_str()).unwrap_or("");
            let cause_clean = if raw_cause.trim().is_empty() {
                "disruption".to_string()
            } else {
                raw_cause.replace('_', " ").to_ascii_lowercase()
            };
            let description = o
                .get("description")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .unwrap_or_default()
                .to_string();
            let ongoing = o.get("ongoing").and_then(|v| v.as_bool()).unwrap_or(false);

            outage_events.push(OutageEvent {
                id: id.to_string(),
                scope,
                cause_raw: cause_clean,
                cause_phrase: format_cause_phrase(raw_cause),
                description,
                ongoing,
            });
            if outage_events.len() >= 6 {
                break;
            }
        }
    }

    // 2. Highest-scoring novel BGP anomalies from the last 24h, skipping chronic targets
    if let Some(list) = alerts.get("alerts").and_then(|v| v.as_array()) {
        let mut scored: Vec<(f64, &Value)> = list
            .iter()
            .filter(|a| {
                if let Some(ts) = parse_unix_secs(a.get("timestamp")) {
                    now_ts - ts <= 86400
                } else {
                    true
                }
            })
            .map(|a| {
                let score = a
                    .get("anomalyScore")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let ips = a
                    .get("impactedIpv4Ips")
                    .and_then(|v| {
                        v.as_str()
                            .and_then(|s| s.parse::<f64>().ok())
                            .or_else(|| v.as_f64())
                    })
                    .unwrap_or(0.0);
                (score * (ips.max(1.0).log10() + 1.0), a)
            })
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));

        for (score, a) in scored {
            let asn = a.get("asn").and_then(|v| v.as_u64()).unwrap_or(0);
            let cls = a
                .get("classification")
                .and_then(|v| v.as_str())
                .unwrap_or("ANOMALY");
            let country = a
                .get("country")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            let key = format!("{cls}:{asn}:{country}");
            // Skip targets reported more than twice in the last 7 days so daily posts stay fresh
            if db.count_announced_in_window("daily_alert", &key, 7 * 86400) >= 2 {
                continue;
            }
            let as_name = a
                .get("asName")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim();
            let prefixes = a.get("eventsCount").and_then(|v| v.as_u64()).unwrap_or(0);
            let country_name = if country.is_empty() {
                String::new()
            } else {
                country_display_name(&country)
            };
            let target = if !as_name.is_empty() && asn > 0 {
                format!("{as_name} (AS{asn})")
            } else if !as_name.is_empty() {
                as_name.to_string()
            } else if asn > 0 {
                format!("AS{asn}")
            } else if !country_name.is_empty() {
                country_name.clone()
            } else {
                "global routing".to_string()
            };
            let label = cls
                .trim_start_matches("CLASSIFICATION_")
                .replace('_', " ")
                .to_ascii_lowercase();
            let is_major_kind =
                label.contains("hijack") || label.contains("leak") || label.contains("outage");

            alert_events.push(AlertEvent {
                dedup_key: format!("{key}:{today}"),
                target,
                country: country_name,
                label,
                is_major_kind,
                prefixes,
                score,
            });
            if alert_events.len() >= 6 {
                break;
            }
        }
    }

    // 3. Brand-new CISA Known Exploited Vulnerabilities added in the last 24h
    if let Some(list) = vulns.get("vulnerabilities").and_then(|v| v.as_array()) {
        for v in list {
            let cve = v.get("cveId").and_then(|s| s.as_str()).unwrap_or_default();
            let date_added = v
                .get("dateAdded")
                .and_then(|s| s.as_str())
                .unwrap_or_default();
            if cve.is_empty()
                || !is_cve_added_within_24h(date_added, now_ts)
                || db.was_announced_recently("daily_cve", cve, 14 * 86400)
            {
                continue;
            }
            let name = v
                .get("name")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Exploited flaw")
                .to_string();
            let vendor = v
                .get("vendorProject")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .unwrap_or_default();
            let product = v
                .get("product")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .unwrap_or_default();
            let vendor_product = match (vendor.is_empty(), product.is_empty()) {
                (false, false)
                    if !product
                        .to_ascii_lowercase()
                        .starts_with(&vendor.to_ascii_lowercase()) =>
                {
                    format!("{vendor} {product}")
                }
                (_, false) => product.to_string(),
                (false, true) => vendor.to_string(),
                (true, true) => String::new(),
            };
            let cvss = v.get("cvssScore").and_then(|s| s.as_f64());

            cve_events.push(CveEvent {
                cve_id: cve.to_string(),
                name,
                vendor_product,
                cvss,
            });
            if cve_events.len() >= 5 {
                break;
            }
        }
    }

    // 3b. Active law enforcement BGP seizures confirmed in the last 24h
    if let Some(list) = seizures.get("seizures").and_then(|v| v.as_array()) {
        for s in list {
            let id = s.get("id").and_then(|v| v.as_str()).unwrap_or_default();
            let asn = s.get("agencyAsn").and_then(|v| v.as_u64()).unwrap_or(0);
            let prefix_count = s.get("prefixCount").and_then(|v| v.as_u64()).unwrap_or(0);
            if id.is_empty() || asn == 0 || prefix_count == 0 {
                continue;
            }
            if let Some(ts) = parse_unix_secs(s.get("lastSeenTs"))
                && now_ts - ts > 86400
            {
                continue;
            }
            // Announce each seizure operation once every 14 days so ongoing sinkholes don't repeat daily.
            let dedup_key = format!("seizure:{asn}");
            if db.was_announced_recently("daily_seizure", &dedup_key, 14 * 86400) {
                continue;
            }
            let agency_name = s
                .get("agencyName")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .or_else(|| {
                    s.get("agencyOrg")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|v| !v.is_empty())
                })
                .unwrap_or("Law Enforcement")
                .to_string();
            let ipv4_ips = s
                .get("ipv4Ips")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|raw| raw.parse::<u64>().ok()))
                })
                .unwrap_or(0);
            let country_count = s
                .get("countries")
                .and_then(|v| v.as_array())
                .map(Vec::len)
                .unwrap_or(0);

            seizure_events.push(SeizureEvent {
                id: dedup_key,
                agency_name,
                agency_asn: asn,
                prefix_count,
                ipv4_ips,
                country_count,
                rdap_tag: extract_seizure_rdap_tag(s),
            });
            if seizure_events.len() >= 4 {
                break;
            }
        }
    }

    // 4. Notable 24h metric shifts (DDoS mitigation peak, regional routing volatility)
    let mut peak_ddos: u64 = 0;
    let mut worst_vol: Option<(String, f64)> = None;
    if let Some(hist) = summary.get("metricHistory").and_then(|v| v.as_array()) {
        let recent_hist: Vec<&Value> = hist
            .iter()
            .filter(|p| {
                if let Some(ts) = parse_unix_secs(p.get("timestamp")) {
                    now_ts - ts <= 86400
                } else {
                    true
                }
            })
            .collect();
        if recent_hist.len() >= 2 {
            peak_ddos = recent_hist
                .iter()
                .filter_map(|p| p.get("mitigationPrefixes").and_then(|v| v.as_u64()))
                .max()
                .unwrap_or(0);

            worst_vol = recent_hist
                .iter()
                .filter_map(|p| {
                    let code = p.get("worstCountryCode").and_then(|v| v.as_str())?;
                    let pct = p.get("worstCountryPct").and_then(|v| v.as_f64())?;
                    if code.is_empty() {
                        None
                    } else {
                        Some((country_display_name(code), pct))
                    }
                })
                .max_by(|a, b| a.1.total_cmp(&b.1));
        }
    }

    // Build clean, readable rundown bullets for all novel items
    let mut bullets: Vec<String> = Vec::new();
    for o in &outage_events {
        let ongoing_tag = if o.ongoing { ", ongoing" } else { "" };
        let line = if o.description.is_empty() {
            format!("{} outage ({}{ongoing_tag}).", o.scope, o.cause_raw)
        } else {
            let short = truncate_clean(&o.description, 130);
            format!("{} outage ({}{ongoing_tag}): {short}", o.scope, o.cause_raw)
        };
        keys_to_mark.push(("daily_outage", o.id.clone(), line.clone()));
        bullets.push(line);
    }

    for s in &seizure_events {
        let mut details: Vec<String> = Vec::new();
        if s.ipv4_ips > 0 {
            details.push(format!("{} IPv4 IPs", format_short_ips(s.ipv4_ips)));
        }
        if s.country_count > 0 {
            let word = if s.country_count == 1 {
                "country"
            } else {
                "countries"
            };
            details.push(format!("{} {word}", s.country_count));
        }
        if let Some(ref tag) = s.rdap_tag {
            details.push(format!("RDAP: {tag}"));
        }
        let detail_part = if details.is_empty() {
            String::new()
        } else {
            format!(" ({})", details.join(", "))
        };
        let line = format!(
            "Law enforcement seizure: {} (AS{}) announcing {} prefixes{detail_part}.",
            s.agency_name, s.agency_asn, s.prefix_count
        );
        keys_to_mark.push(("daily_seizure", s.id.clone(), line.clone()));
        bullets.push(line);
    }

    for a in &alert_events {
        let prefix_part = if a.prefixes > 0 {
            format!(" across {} prefixes", a.prefixes)
        } else {
            String::new()
        };
        let country_part = if !a.country.is_empty() && !a.target.contains(&a.country) {
            format!(" in {}", a.country)
        } else {
            String::new()
        };
        let prep = if !a.country.is_empty() && a.target == a.country {
            "in"
        } else {
            "on"
        };
        let line = format!(
            "{} {prep} {}{prefix_part}{country_part}.",
            capitalize_first(&a.label),
            a.target
        );
        let _ = a.score;
        keys_to_mark.push(("daily_alert", a.dedup_key.clone(), line.clone()));
        bullets.push(line);
    }

    for c in &cve_events {
        let meta = match (!c.vendor_product.is_empty(), c.cvss) {
            (true, Some(n)) => format!(" ({}, CVSS {n:.1})", c.vendor_product),
            (true, None) => format!(" ({})", c.vendor_product),
            (false, Some(n)) => format!(" (CVSS {n:.1})"),
            (false, None) => String::new(),
        };
        let line = format!("{}{meta}: {} added to CISA KEV.", c.cve_id, c.name);
        keys_to_mark.push(("daily_cve", c.cve_id.clone(), line.clone()));
        bullets.push(line);
    }

    if peak_ddos >= 10 {
        bullets.push(format!(
            "DDoS blackholing peaked at {peak_ddos} concurrently mitigated prefixes."
        ));
    }
    if let Some((ref code, pct)) = worst_vol
        && pct >= 5.0
    {
        bullets.push(format!(
            "Highest regional routing churn hit {code} ({pct:.1}% of monitored prefixes)."
        ));
    }

    if bullets.is_empty() {
        return skipped_daily_post(
            today,
            "No new noteworthy outages, seizures, BGP anomalies, or CISA KEV additions in the last 24h; skipping quiet-day post.",
        );
    }

    let intensity = compute_intensity(
        &outage_events,
        &alert_events,
        &cve_events,
        &seizure_events,
        peak_ddos,
        worst_vol.as_ref(),
        rate,
    );
    let narrative = build_narrative_summary(
        &today,
        intensity,
        &outage_events,
        &alert_events,
        &cve_events,
        &seizure_events,
        peak_ddos,
        worst_vol.as_ref(),
    );

    let title = format!("Daily Internet Update ({today})");
    let bullet_block = bullets
        .iter()
        .map(|b| format!("- {b}"))
        .collect::<Vec<_>>()
        .join("\n");

    let youtube_post = format!(
        "{title}\n\n{narrative}\n\nFull rundown:\n{bullet_block}\n\nWatch live: https://livemap.kmcd.dev\nSubsea cables & IXPs: https://map.kmcd.dev"
    );

    let twitch_lead = truncate_clean(&narrative, 410);
    let twitch_post =
        format!("Internet update ({today}): {twitch_lead} Live map: https://livemap.kmcd.dev");

    let post = StoredDailyPost {
        id: Uuid::new_v4().to_string(),
        date: today,
        title,
        youtube_post,
        twitch_post,
        highlighted_events: bullets,
        published: false,
        created_at: Utc::now().timestamp(),
        worth_publishing: true,
        skip_reason: None,
    };

    if !dry_run {
        for (kind, key, summary_text) in keys_to_mark {
            db.mark_announced(kind, &key, &summary_text);
        }
        let _ = db.save_daily_post(&post);
    }

    post
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    #[tokio::test]
    async fn daily_digest_deduplicates_and_blocks_quiet_or_empty_posts() {
        let tmp = NamedTempFile::new().unwrap();
        let db = CoordinatorDb::open(tmp.path()).unwrap();

        let summary =
            serde_json::json!({ "messagesPerSecond": 14200.0, "ipv6PrefixCount": 298000 });
        let outages = serde_json::json!({
            "outages": [{ "id": "out-1", "scope": "Red Sea corridor", "outageCause": "CABLE_CUT", "description": "Subsea cable cut." }]
        });
        let alerts = serde_json::json!({ "alerts": [] });
        let today = Utc::now().format("%Y-%m-%d").to_string();
        let vulns = serde_json::json!({
            "vulnerabilities": [{ "cveId": "CVE-2026-9999", "name": "Gateway Auth Bypass", "dateAdded": today, "cvssScore": 9.8 }]
        });

        let empty_seizures = serde_json::json!({ "seizures": [] });

        let first = compose_smart_digest(
            Some(&summary),
            &outages,
            &alerts,
            &vulns,
            &empty_seizures,
            &db,
            false,
        );
        assert!(first.worth_publishing);
        assert!(first.youtube_post.contains("Red Sea corridor"));
        assert!(first.youtube_post.contains("CVE-2026-9999"));

        // Running again on the same events skips the already-posted items and blocks quiet-day publishing
        let mut second = compose_smart_digest(
            Some(&summary),
            &outages,
            &alerts,
            &vulns,
            &empty_seizures,
            &db,
            false,
        );
        assert!(!second.worth_publishing);
        assert!(second.youtube_post.is_empty());
        assert!(
            second
                .skip_reason
                .as_deref()
                .unwrap_or("")
                .contains("quiet-day")
        );

        let sched = DailyScheduleConfig {
            publishing_enabled: true,
            auto_publish: true,
            ..Default::default()
        };
        let outcome = publish_daily_digest(&mut second, &db, &sched).await;
        assert!(!outcome.published_any);
        assert!(outcome.youtube.starts_with("Skipped ("));

        // Unreachable collector or zero telemetry must never publish
        let mut unreachable =
            compose_smart_digest(None, &outages, &alerts, &vulns, &empty_seizures, &db, false);
        assert!(!unreachable.worth_publishing);
        assert!(
            unreachable
                .skip_reason
                .as_deref()
                .unwrap_or("")
                .contains("Collector unreachable")
        );
        let outcome_unreachable = publish_daily_digest(&mut unreachable, &db, &sched).await;
        assert!(!outcome_unreachable.published_any);

        let zero_summary = serde_json::json!({ "messagesPerSecond": 0.0, "ipv6PrefixCount": 0 });
        let zero_post = compose_smart_digest(
            Some(&zero_summary),
            &outages,
            &alerts,
            &vulns,
            &empty_seizures,
            &db,
            false,
        );
        assert!(!zero_post.worth_publishing);
        assert!(
            zero_post
                .skip_reason
                .as_deref()
                .unwrap_or("")
                .contains("zero live BGP telemetry")
        );
    }

    #[test]
    fn daily_digest_writes_narrative_and_editorializes_busy_days() {
        let tmp = NamedTempFile::new().unwrap();
        let db = CoordinatorDb::open(tmp.path()).unwrap();

        let summary = serde_json::json!({
            "messagesPerSecond": 32500.0,
            "ipv6PrefixCount": 298000,
            "metricHistory": [
                { "mitigationPrefixes": 12, "worstCountryCode": "SD", "worstCountryPct": 4.2 },
                { "mitigationPrefixes": 58, "worstCountryCode": "IR", "worstCountryPct": 19.4 }
            ]
        });
        let outages = serde_json::json!({
            "outages": [
                { "id": "o1", "scope": "Red Sea corridor", "outageCause": "CABLE_CUT", "description": "Subsea fiber cut disrupted transit.", "ongoing": true },
                { "id": "o2", "scope": "Sudan", "outageCause": "GOVERNMENT_DIRECTED", "description": "Mobile data blackout reported.", "ongoing": true },
                { "id": "o3", "scope": "Eastern Europe", "outageCause": "POWER_OUTAGE", "description": "Grid outage knocked out local ISPs.", "ongoing": false }
            ]
        });
        let alerts = serde_json::json!({
            "alerts": [
                { "asn": 64500, "asName": "FooNet", "classification": "CLASSIFICATION_ROUTE_LEAK", "country": "DE", "eventsCount": 142, "anomalyScore": 9.2, "impactedIpv4Ips": 65536 },
                { "asn": 64512, "asName": "Example Telco", "classification": "CLASSIFICATION_BGP_HIJACK", "country": "BR", "eventsCount": 38, "anomalyScore": 7.8, "impactedIpv4Ips": 16384 }
            ]
        });
        let today = Utc::now().format("%Y-%m-%d").to_string();
        let vulns = serde_json::json!({
            "vulnerabilities": [
                { "cveId": "CVE-2026-9999", "name": "Gateway Auth Bypass", "dateAdded": today, "vendorProject": "Acme", "product": "EdgeGW", "cvssScore": 9.8 }
            ]
        });

        let seizures = serde_json::json!({
            "seizures": [
                {
                    "id": "seizure:218916:2026-12-26",
                    "agencyAsn": 218916,
                    "agencyName": "FIOD",
                    "prefixCount": 197,
                    "ipv4Ips": 50432,
                    "countries": ["DE", "NL", "US"],
                    "evidence": ["Agency org match: FIOD (Netherlands)", "RDAP 185.242.85.0 (netname): NL-FIOD-SEIZED-NET"],
                    "lastSeenTs": Utc::now().timestamp()
                }
            ]
        });

        let busy = compose_smart_digest(
            Some(&summary),
            &outages,
            &alerts,
            &vulns,
            &seizures,
            &db,
            true,
        );
        assert!(busy.worth_publishing);
        assert!(busy.youtube_post.contains("Full rundown:"));
        assert!(
            busy.youtube_post
                .contains("Three separate outages hit Red Sea corridor, Sudan, and Eastern Europe")
        );
        assert!(busy.youtube_post.contains("FIOD (AS218916)"));
        assert!(busy.youtube_post.contains("NL-FIOD-SEIZED-NET"));
        assert!(busy.youtube_post.contains("FooNet (AS64500)"));
        assert!(busy.youtube_post.contains("CVE-2026-9999"));
        assert!(
            busy.youtube_post
                .contains("58 concurrently mitigated prefixes")
        );
        assert!(!busy.youtube_post.contains('—'));
        assert!(!busy.twitch_post.contains('—'));
        assert!(busy.twitch_post.chars().count() <= 495);
    }

    #[test]
    fn daily_digest_excludes_events_older_than_24_hours_and_fixes_articles() {
        let tmp = NamedTempFile::new().unwrap();
        let db = CoordinatorDb::open(tmp.path()).unwrap();
        let now = Utc::now();
        let fresh_ts = (now.timestamp() - 3600).to_string();
        let stale_ts = (now.timestamp() - 3 * 86400).to_string();
        let stale_date = (now - chrono::Duration::days(2))
            .format("%Y-%m-%d")
            .to_string();
        let stale_iso = (now - chrono::Duration::days(3)).to_rfc3339();

        let summary = serde_json::json!({
            "messagesPerSecond": 15000.0,
            "ipv6PrefixCount": 300000
        });
        let outages = serde_json::json!({
            "outages": [
                { "id": "old-out", "scope": "Old Outage", "outageCause": "POWER_OUTAGE", "ongoing": false, "endDate": stale_iso }
            ]
        });
        let alerts = serde_json::json!({
            "alerts": [
                { "country": "DO", "classification": "CLASSIFICATION_OUTAGE", "eventsCount": 42, "anomalyScore": 42.0, "timestamp": fresh_ts },
                { "asn": 64555, "classification": "CLASSIFICATION_OUTAGE", "eventsCount": 99, "anomalyScore": 99.0, "timestamp": stale_ts }
            ]
        });
        let vulns = serde_json::json!({
            "vulnerabilities": [
                { "cveId": "CVE-2026-146857", "name": "Old Mitel Flaw", "dateAdded": stale_date, "cvssScore": 9.0 }
            ]
        });

        let empty_seizures = serde_json::json!({ "seizures": [] });
        let post = compose_smart_digest(
            Some(&summary),
            &outages,
            &alerts,
            &vulns,
            &empty_seizures,
            &db,
            true,
        );
        assert!(post.worth_publishing);
        assert!(post.youtube_post.contains("Outage in Dominican Republic"));
        assert!(post.youtube_post.contains("an outage"));
        assert!(!post.youtube_post.contains("a outage"));
        assert!(!post.youtube_post.contains("AS64555"));
        assert!(!post.youtube_post.contains("Old Outage"));
        assert!(!post.youtube_post.contains("CVE-2026-146857"));
    }
}
