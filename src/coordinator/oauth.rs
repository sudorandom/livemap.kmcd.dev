use crate::coordinator::db::CoordinatorDb;
use chrono::Utc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;

const YOUTUBE_SCOPES: &str =
    "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.force-ssl";
const TWITCH_SCOPES: &str = "chat:read chat:edit channel:manage:broadcast moderator:manage:announcements moderator:manage:automod channel:read:stream_key";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredChannel {
    pub id: String,
    pub title: String,
    pub handle: String,
}

#[derive(Debug, Clone)]
struct PendingAuth {
    platform: &'static str,
    redirect_uri: String,
    created_at: i64,
}

pub struct OAuthManager {
    db: CoordinatorDb,
    http: reqwest::Client,
    pending: Mutex<HashMap<String, PendingAuth>>,
}

impl OAuthManager {
    pub fn new(db: CoordinatorDb) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            db,
            http,
            pending: Mutex::new(HashMap::new()),
        }
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    fn prune_pending(map: &mut HashMap<String, PendingAuth>) {
        let cutoff = Utc::now().timestamp() - 600;
        map.retain(|_, v| v.created_at >= cutoff);
    }

    pub fn start_youtube_auth(&self, redirect_uri: String) -> Result<String, String> {
        let (client_id, client_secret) = youtube_client_creds(&self.db).ok_or_else(|| {
            "Configure YouTube OAuth Client ID and Client Secret first (in OAuth App Setup or YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET env vars).".to_string()
        })?;
        if client_id.is_empty() || client_secret.is_empty() {
            return Err("YouTube OAuth Client ID and Client Secret are required.".to_string());
        }

        let state = Uuid::new_v4().to_string();
        {
            let mut guard = self.pending.lock();
            Self::prune_pending(&mut guard);
            guard.insert(
                state.clone(),
                PendingAuth {
                    platform: "youtube",
                    redirect_uri: redirect_uri.clone(),
                    created_at: Utc::now().timestamp(),
                },
            );
        }

        let url = format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&include_granted_scopes=true&state={}",
            url_encode(&client_id),
            url_encode(&redirect_uri),
            url_encode(YOUTUBE_SCOPES),
            url_encode(&state),
        );
        Ok(url)
    }

    pub async fn finish_youtube_auth(
        &self,
        code: &str,
        state: &str,
    ) -> Result<DiscoveredChannel, String> {
        let pending = {
            let mut guard = self.pending.lock();
            Self::prune_pending(&mut guard);
            guard.remove(state)
        }
        .filter(|p| p.platform == "youtube")
        .ok_or_else(|| {
            "Invalid or expired OAuth state. Please try connecting again.".to_string()
        })?;

        let (client_id, client_secret) = youtube_client_creds(&self.db)
            .ok_or_else(|| "YouTube OAuth Client ID/Secret not configured.".to_string())?;

        let form_body = build_form_urlencoded(&[
            ("code", code),
            ("client_id", &client_id),
            ("client_secret", &client_secret),
            ("redirect_uri", &pending.redirect_uri),
            ("grant_type", "authorization_code"),
        ]);

        let resp = self
            .http
            .post("https://oauth2.googleapis.com/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form_body)
            .send()
            .await
            .map_err(|e| format!("Google token exchange request failed: {e}"))?;

        let status = resp.status();
        let json: Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed parsing Google token response: {e}"))?;

        if !status.is_success() {
            let err_desc = json
                .get("error_description")
                .or_else(|| json.get("error"))
                .and_then(|v| v.as_str())
                .unwrap_or("token exchange rejected");
            return Err(format!(
                "Google OAuth error ({}): {err_desc}",
                status.as_u16()
            ));
        }

        let access_token = json
            .get("access_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Google token response missing access_token".to_string())?;

        let _ = self.db.set_secret("youtube_oauth_token", access_token);
        if let Some(refresh) = json
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            let _ = self.db.set_secret("youtube_refresh_token", refresh);
        }
        let expires_in = json
            .get("expires_in")
            .and_then(|v| v.as_i64())
            .unwrap_or(3600);
        let expires_at = Utc::now().timestamp() + expires_in.saturating_sub(60);
        let _ = self
            .db
            .set_setting_json("youtube_token_expires_at", &expires_at);

        let discovered = discover_youtube_channel(&self.db, &self.http, access_token)
            .await
            .unwrap_or(DiscoveredChannel {
                id: String::new(),
                title: "YouTube Account".to_string(),
                handle: String::new(),
            });

        self.db.log_event(
            "human",
            "info",
            "oauth",
            &format!(
                "Connected YouTube account via OAuth ({} {})",
                discovered.title, discovered.id
            ),
            &serde_json::json!({
                "platform": "youtube",
                "channel_id": discovered.id,
                "channel_title": discovered.title,
            }),
        );
        Ok(discovered)
    }

    pub fn start_twitch_auth(&self, redirect_uri: String) -> Result<String, String> {
        let (client_id, client_secret) = twitch_client_creds(&self.db).ok_or_else(|| {
            "Configure Twitch Client ID and Client Secret first (in OAuth App Setup or TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET env vars).".to_string()
        })?;
        if client_id.is_empty() || client_secret.is_empty() {
            return Err("Twitch Client ID and Client Secret are required.".to_string());
        }

        let state = Uuid::new_v4().to_string();
        {
            let mut guard = self.pending.lock();
            Self::prune_pending(&mut guard);
            guard.insert(
                state.clone(),
                PendingAuth {
                    platform: "twitch",
                    redirect_uri: redirect_uri.clone(),
                    created_at: Utc::now().timestamp(),
                },
            );
        }

        let url = format!(
            "https://id.twitch.tv/oauth2/authorize?client_id={}&redirect_uri={}&response_type=code&scope={}&force_verify=true&state={}",
            url_encode(&client_id),
            url_encode(&redirect_uri),
            url_encode(TWITCH_SCOPES),
            url_encode(&state),
        );
        Ok(url)
    }

    pub async fn finish_twitch_auth(
        &self,
        code: &str,
        state: &str,
    ) -> Result<DiscoveredChannel, String> {
        let pending = {
            let mut guard = self.pending.lock();
            Self::prune_pending(&mut guard);
            guard.remove(state)
        }
        .filter(|p| p.platform == "twitch")
        .ok_or_else(|| {
            "Invalid or expired OAuth state. Please try connecting again.".to_string()
        })?;

        let (client_id, client_secret) = twitch_client_creds(&self.db)
            .ok_or_else(|| "Twitch Client ID/Secret not configured.".to_string())?;

        let form_body = build_form_urlencoded(&[
            ("client_id", &client_id),
            ("client_secret", &client_secret),
            ("code", code),
            ("grant_type", "authorization_code"),
            ("redirect_uri", &pending.redirect_uri),
        ]);

        let resp = self
            .http
            .post("https://id.twitch.tv/oauth2/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form_body)
            .send()
            .await
            .map_err(|e| format!("Twitch token exchange request failed: {e}"))?;

        let status = resp.status();
        let json: Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed parsing Twitch token response: {e}"))?;

        if !status.is_success() {
            let err_desc = json
                .get("message")
                .or_else(|| json.get("error"))
                .and_then(|v| v.as_str())
                .unwrap_or("token exchange rejected");
            return Err(format!(
                "Twitch OAuth error ({}): {err_desc}",
                status.as_u16()
            ));
        }

        let access_token = json
            .get("access_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Twitch token response missing access_token".to_string())?;

        let _ = self.db.set_secret("twitch_oauth_token", access_token);
        if let Some(refresh) = json
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            let _ = self.db.set_secret("twitch_refresh_token", refresh);
        }
        let expires_in = json
            .get("expires_in")
            .and_then(|v| v.as_i64())
            .unwrap_or(14400);
        let expires_at = Utc::now().timestamp() + expires_in.saturating_sub(120);
        let _ = self
            .db
            .set_setting_json("twitch_token_expires_at", &expires_at);

        let discovered = discover_twitch_channel(&self.db, &self.http, access_token)
            .await
            .unwrap_or(DiscoveredChannel {
                id: String::new(),
                title: "Twitch Account".to_string(),
                handle: String::new(),
            });

        self.db.log_event(
            "human",
            "info",
            "oauth",
            &format!("Connected Twitch account via OAuth ({})", discovered.handle),
            &serde_json::json!({
                "platform": "twitch",
                "user_id": discovered.id,
                "login": discovered.handle,
            }),
        );
        Ok(discovered)
    }

    pub fn disconnect_youtube(&self) {
        let _ = self.db.set_secret("youtube_oauth_token", "");
        let _ = self.db.set_secret("youtube_refresh_token", "");
        let _ = self.db.set_setting_json("youtube_token_expires_at", &0i64);
        let _ = self.db.set_setting_json("youtube_channel_id", &"");
        let _ = self.db.set_setting_json("youtube_channel_title", &"");
        self.db.log_event(
            "human",
            "info",
            "oauth",
            "Disconnected YouTube OAuth account",
            &serde_json::json!({ "platform": "youtube" }),
        );
    }

    pub fn disconnect_twitch(&self) {
        let _ = self.db.set_secret("twitch_oauth_token", "");
        let _ = self.db.set_secret("twitch_refresh_token", "");
        let _ = self.db.set_setting_json("twitch_token_expires_at", &0i64);
        let _ = self.db.set_setting_json("twitch_channel", &"");
        self.db.log_event(
            "human",
            "info",
            "oauth",
            "Disconnected Twitch OAuth account",
            &serde_json::json!({ "platform": "twitch" }),
        );
    }
}

pub fn youtube_client_creds(db: &CoordinatorDb) -> Option<(String, String)> {
    let cid = db
        .get_secret_internal("youtube_client_id")
        .or_else(|| std::env::var("YOUTUBE_CLIENT_ID").ok())
        .or_else(|| std::env::var("GOOGLE_CLIENT_ID").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    let csec = db
        .get_secret_internal("youtube_client_secret")
        .or_else(|| std::env::var("YOUTUBE_CLIENT_SECRET").ok())
        .or_else(|| std::env::var("GOOGLE_CLIENT_SECRET").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    Some((cid, csec))
}

pub fn twitch_client_id(db: &CoordinatorDb) -> Option<String> {
    db.get_secret_internal("twitch_client_id")
        .or_else(|| std::env::var("TWITCH_CLIENT_ID").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn twitch_client_creds(db: &CoordinatorDb) -> Option<(String, String)> {
    let cid = twitch_client_id(db)?;
    let csec = db
        .get_secret_internal("twitch_client_secret")
        .or_else(|| std::env::var("TWITCH_CLIENT_SECRET").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    Some((cid, csec))
}

/// Returns a valid YouTube OAuth bearer token, automatically refreshing via
/// `youtube_refresh_token` whenever the cached access token is expired or missing.
pub async fn get_valid_youtube_token(db: &CoordinatorDb, http: &reqwest::Client) -> Option<String> {
    let now = Utc::now().timestamp();
    let expires_at = db
        .get_setting_json::<i64>("youtube_token_expires_at")
        .unwrap_or(0);
    let current = db.get_secret_internal("youtube_oauth_token");
    let has_refresh = db.get_secret_internal("youtube_refresh_token").is_some();

    let needs_refresh = match (&current, expires_at) {
        (None, _) => has_refresh,
        (Some(_), exp) if exp > 0 && now >= exp => has_refresh,
        _ => false,
    };

    if needs_refresh {
        if let Some(fresh) = refresh_youtube_token(db, http).await {
            return Some(fresh);
        }
    }

    current
}

async fn refresh_youtube_token(db: &CoordinatorDb, http: &reqwest::Client) -> Option<String> {
    let refresh_token = db.get_secret_internal("youtube_refresh_token")?;
    let (client_id, client_secret) = youtube_client_creds(db)?;

    let form_body = build_form_urlencoded(&[
        ("client_id", &client_id),
        ("client_secret", &client_secret),
        ("refresh_token", &refresh_token),
        ("grant_type", "refresh_token"),
    ]);

    let resp = http
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        log::warn!(
            "[OAuth] YouTube token refresh failed with HTTP {}",
            resp.status().as_u16()
        );
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let access_token = json
        .get("access_token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())?
        .to_string();
    let expires_in = json
        .get("expires_in")
        .and_then(|v| v.as_i64())
        .unwrap_or(3600);
    let expires_at = Utc::now().timestamp() + expires_in.saturating_sub(60);
    let _ = db.set_secret("youtube_oauth_token", &access_token);
    let _ = db.set_setting_json("youtube_token_expires_at", &expires_at);
    Some(access_token)
}

/// Returns a valid Twitch OAuth token (without `oauth:` prefix), refreshing automatically
/// if expired and a refresh token + client credentials are available.
pub async fn get_valid_twitch_token(db: &CoordinatorDb, http: &reqwest::Client) -> Option<String> {
    let now = Utc::now().timestamp();
    let expires_at = db
        .get_setting_json::<i64>("twitch_token_expires_at")
        .unwrap_or(0);
    let current = db
        .get_secret_internal("twitch_oauth_token")
        .map(|s| s.trim_start_matches("oauth:").to_string());
    let has_refresh = db.get_secret_internal("twitch_refresh_token").is_some();

    let needs_refresh = match (&current, expires_at) {
        (None, _) => has_refresh,
        (Some(_), exp) if exp > 0 && now >= exp => has_refresh,
        _ => false,
    };

    if needs_refresh {
        if let Some(fresh) = refresh_twitch_token(db, http).await {
            return Some(fresh);
        }
    }

    current
}

async fn refresh_twitch_token(db: &CoordinatorDb, http: &reqwest::Client) -> Option<String> {
    let refresh_token = db.get_secret_internal("twitch_refresh_token")?;
    let (client_id, client_secret) = twitch_client_creds(db)?;

    let form_body = build_form_urlencoded(&[
        ("client_id", &client_id),
        ("client_secret", &client_secret),
        ("refresh_token", &refresh_token),
        ("grant_type", "refresh_token"),
    ]);

    let resp = http
        .post("https://id.twitch.tv/oauth2/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        log::warn!(
            "[OAuth] Twitch token refresh failed with HTTP {}",
            resp.status().as_u16()
        );
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let access_token = json
        .get("access_token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())?
        .to_string();
    if let Some(next_refresh) = json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        let _ = db.set_secret("twitch_refresh_token", next_refresh);
    }
    let expires_in = json
        .get("expires_in")
        .and_then(|v| v.as_i64())
        .unwrap_or(14400);
    let expires_at = Utc::now().timestamp() + expires_in.saturating_sub(120);
    let _ = db.set_secret("twitch_oauth_token", &access_token);
    let _ = db.set_setting_json("twitch_token_expires_at", &expires_at);
    Some(access_token)
}

/// Calls YouTube Data API `channels?part=id,snippet&mine=true` to auto-discover
/// the authenticated user's channel ID and title, persisting them in SQLite.
pub async fn discover_youtube_channel(
    db: &CoordinatorDb,
    http: &reqwest::Client,
    token: &str,
) -> Result<DiscoveredChannel, String> {
    let resp = http
        .get("https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("YouTube channels request failed: {e}"))?;

    let status = resp.status();
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing YouTube channels response: {e}"))?;

    if !status.is_success() {
        let msg = json
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("unauthorized or missing youtube scope");
        return Err(format!("YouTube API HTTP {}: {msg}", status.as_u16()));
    }

    let item = json
        .pointer("/items/0")
        .ok_or_else(|| "No YouTube channel found for this Google account.".to_string())?;
    let id = item
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let title = item
        .pointer("/snippet/title")
        .and_then(|v| v.as_str())
        .unwrap_or("YouTube Channel")
        .to_string();
    let handle = item
        .pointer("/snippet/customUrl")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    if !id.is_empty() {
        let _ = db.set_setting_json("youtube_channel_id", &id);
    }
    let display = if !handle.is_empty() {
        format!("{title} ({handle})")
    } else {
        title.clone()
    };
    let _ = db.set_setting_json("youtube_channel_title", &display);

    Ok(DiscoveredChannel { id, title, handle })
}

/// Calls Twitch Helix `/helix/users` to auto-discover the authenticated user's
/// login name and broadcaster ID, persisting `twitch_channel`.
pub async fn discover_twitch_channel(
    db: &CoordinatorDb,
    http: &reqwest::Client,
    token: &str,
) -> Result<DiscoveredChannel, String> {
    let client_id = twitch_client_id(db)
        .ok_or_else(|| "Set Twitch Client ID to auto-discover channel.".to_string())?;
    let bearer = token.trim_start_matches("oauth:");

    let resp = http
        .get("https://api.twitch.tv/helix/users")
        .header("Client-Id", &client_id)
        .bearer_auth(bearer)
        .send()
        .await
        .map_err(|e| format!("Twitch users request failed: {e}"))?;

    let status = resp.status();
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing Twitch users response: {e}"))?;

    if !status.is_success() {
        let msg = json
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("unauthorized");
        return Err(format!("Twitch API HTTP {}: {msg}", status.as_u16()));
    }

    let user = json
        .pointer("/data/0")
        .ok_or_else(|| "No Twitch user returned for this token.".to_string())?;
    let id = user
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let login = user
        .get("login")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let title = user
        .get("display_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&login)
        .to_string();

    if !login.is_empty() {
        let _ = db.set_setting_json("twitch_channel", &login);
    }

    Ok(DiscoveredChannel {
        id,
        title,
        handle: login,
    })
}

pub fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

fn build_form_urlencoded(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", url_encode(k), url_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}
