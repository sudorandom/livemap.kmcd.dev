use anyhow::Result;
use chrono::Utc;
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone)]
pub struct CoordinatorDb {
    pool: Pool<SqliteConnectionManager>,
    event_tx: tokio::sync::broadcast::Sender<StoredEventLog>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SecretKeysSummary {
    pub youtube_key_set: bool,
    pub twitch_key_set: bool,
    pub youtube_oauth_set: bool,
    pub youtube_refresh_set: bool,
    pub youtube_client_configured: bool,
    pub twitch_oauth_set: bool,
    pub twitch_refresh_set: bool,
    pub twitch_client_configured: bool,
    pub youtube_channel_id: String,
    pub youtube_channel_title: String,
    pub twitch_channel: String,
    pub file_output_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredEventLog {
    pub id: i64,
    pub timestamp: i64,
    pub category: String,
    pub level: String,
    pub actor: String,
    pub message: String,
    pub details_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredChatMessage {
    pub id: String,
    pub platform: String,
    pub author: String,
    pub author_badge: String,
    pub text: String,
    pub timestamp: i64,
    pub is_command: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredDailyPost {
    pub id: String,
    pub date: String,
    pub title: String,
    pub youtube_post: String,
    pub twitch_post: String,
    pub highlighted_events: Vec<String>,
    pub published: bool,
    pub created_at: i64,
    #[serde(default)]
    pub worth_publishing: bool,
    #[serde(default)]
    pub skip_reason: Option<String>,
}

impl CoordinatorDb {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let manager = SqliteConnectionManager::file(path).with_init(|c| {
            c.execute_batch(
                "PRAGMA busy_timeout = 5000;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA wal_autocheckpoint = 1000;",
            )
        });
        let pool = Pool::builder().max_size(8).build(manager)?;
        let conn = pool.get()?;
        let _ = conn.execute_batch("PRAGMA journal_mode = WAL;");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS kv_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS secrets (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS event_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                category TEXT NOT NULL,
                level TEXT NOT NULL,
                actor TEXT NOT NULL,
                message TEXT NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE INDEX IF NOT EXISTS idx_event_log_ts ON event_log(timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_event_log_cat ON event_log(category, timestamp DESC);

            CREATE TABLE IF NOT EXISTS announced_items (
                kind TEXT NOT NULL,
                item_key TEXT NOT NULL,
                announced_at INTEGER NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (kind, item_key)
            );
            CREATE INDEX IF NOT EXISTS idx_announced_at ON announced_items(announced_at DESC);

            CREATE TABLE IF NOT EXISTS daily_posts (
                id TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                title TEXT NOT NULL,
                youtube_post TEXT NOT NULL,
                twitch_post TEXT NOT NULL,
                highlighted_json TEXT NOT NULL,
                published INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_messages (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL,
                author TEXT NOT NULL,
                author_badge TEXT NOT NULL DEFAULT '',
                text TEXT NOT NULL,
                timestamp INTEGER NOT NULL,
                is_command INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_chat_ts ON chat_messages(timestamp DESC);",
        )?;
        let (event_tx, _) = tokio::sync::broadcast::channel(256);
        Ok(Self { pool, event_tx })
    }

    pub fn subscribe_events(&self) -> tokio::sync::broadcast::Receiver<StoredEventLog> {
        self.event_tx.subscribe()
    }

    pub fn set_setting_json<T: Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let json = serde_json::to_string(value)?;
        let now = Utc::now().timestamp();
        let conn = self.pool.get()?;
        conn.execute(
            "INSERT OR REPLACE INTO kv_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![key, json, now],
        )?;
        Ok(())
    }

    pub fn get_setting_json<T: for<'de> Deserialize<'de>>(&self, key: &str) -> Option<T> {
        let conn = self.pool.get().ok()?;
        let raw: String = conn
            .query_row(
                "SELECT value FROM kv_settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
            .ok()??;
        serde_json::from_str(&raw).ok()
    }

    pub fn set_secret(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.pool.get()?;
        if value.trim().is_empty() {
            conn.execute("DELETE FROM secrets WHERE key = ?1", params![key])?;
        } else {
            let now = Utc::now().timestamp();
            conn.execute(
                "INSERT OR REPLACE INTO secrets (key, value, updated_at) VALUES (?1, ?2, ?3)",
                params![key, value.trim(), now],
            )?;
        }
        Ok(())
    }

    /// Internal server-only secret read. Never expose this value over any RPC/HTTP response.
    pub fn get_secret_internal(&self, key: &str) -> Option<String> {
        let conn = self.pool.get().ok()?;
        conn.query_row(
            "SELECT value FROM secrets WHERE key = ?1",
            params![key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
    }

    pub fn get_keys_summary(&self) -> SecretKeysSummary {
        let yt_client_configured = crate::coordinator::oauth::youtube_client_creds(self).is_some();
        let tw_client_configured = crate::coordinator::oauth::twitch_client_creds(self).is_some();
        SecretKeysSummary {
            youtube_key_set: self.get_secret_internal("youtube_stream_key").is_some(),
            twitch_key_set: self.get_secret_internal("twitch_stream_key").is_some(),
            youtube_oauth_set: self.get_secret_internal("youtube_oauth_token").is_some()
                || self.get_secret_internal("youtube_refresh_token").is_some(),
            youtube_refresh_set: self.get_secret_internal("youtube_refresh_token").is_some(),
            youtube_client_configured: yt_client_configured,
            twitch_oauth_set: self.get_secret_internal("twitch_oauth_token").is_some()
                || self.get_secret_internal("twitch_refresh_token").is_some(),
            twitch_refresh_set: self.get_secret_internal("twitch_refresh_token").is_some(),
            twitch_client_configured: tw_client_configured,
            youtube_channel_id: self
                .get_setting_json::<String>("youtube_channel_id")
                .unwrap_or_default(),
            youtube_channel_title: self
                .get_setting_json::<String>("youtube_channel_title")
                .unwrap_or_default(),
            twitch_channel: self
                .get_setting_json::<String>("twitch_channel")
                .unwrap_or_default(),
            file_output_path: self
                .get_setting_json::<String>("file_output_path")
                .unwrap_or_else(|| "/tmp/livemap_capture.mp4".to_string()),
        }
    }

    pub fn log_event(
        &self,
        category: &str,
        level: &str,
        actor: &str,
        message: &str,
        details: &serde_json::Value,
    ) {
        match level {
            "error" => log::error!("[{category}/{actor}] {message}"),
            "warn" => log::warn!("[{category}/{actor}] {message}"),
            _ => log::info!("[{category}/{actor}] {message}"),
        }
        if let Ok(conn) = self.pool.get() {
            let now = Utc::now().timestamp();
            let details_json = details.to_string();
            if conn
                .execute(
                    "INSERT INTO event_log (timestamp, category, level, actor, message, details_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![now, category, level, actor, message, details_json],
                )
                .is_ok()
            {
                let _ = self.event_tx.send(StoredEventLog {
                    id: conn.last_insert_rowid(),
                    timestamp: now,
                    category: category.to_string(),
                    level: level.to_string(),
                    actor: actor.to_string(),
                    message: message.to_string(),
                    details_json,
                });
            }
        }
    }

    pub fn get_events(&self, limit: usize, category: &str) -> Vec<StoredEventLog> {
        let mut out = Vec::new();
        let Ok(conn) = self.pool.get() else {
            return out;
        };
        let lim = limit.clamp(1, 500) as i64;
        if category.trim().is_empty() {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, timestamp, category, level, actor, message, details_json
                 FROM event_log ORDER BY id DESC LIMIT ?1",
            ) && let Ok(mut rows) = stmt.query(params![lim])
            {
                while let Ok(Some(row)) = rows.next() {
                    out.push(StoredEventLog {
                        id: row.get(0).unwrap_or(0),
                        timestamp: row.get(1).unwrap_or(0),
                        category: row.get(2).unwrap_or_default(),
                        level: row.get(3).unwrap_or_default(),
                        actor: row.get(4).unwrap_or_default(),
                        message: row.get(5).unwrap_or_default(),
                        details_json: row.get(6).unwrap_or_default(),
                    });
                }
            }
        } else if let Ok(mut stmt) = conn.prepare(
            "SELECT id, timestamp, category, level, actor, message, details_json
             FROM event_log WHERE category = ?1 ORDER BY id DESC LIMIT ?2",
        ) && let Ok(mut rows) = stmt.query(params![category, lim])
        {
            while let Ok(Some(row)) = rows.next() {
                out.push(StoredEventLog {
                    id: row.get(0).unwrap_or(0),
                    timestamp: row.get(1).unwrap_or(0),
                    category: row.get(2).unwrap_or_default(),
                    level: row.get(3).unwrap_or_default(),
                    actor: row.get(4).unwrap_or_default(),
                    message: row.get(5).unwrap_or_default(),
                    details_json: row.get(6).unwrap_or_default(),
                });
            }
        }
        out
    }

    pub fn was_announced_recently(&self, kind: &str, item_key: &str, within_secs: i64) -> bool {
        let Ok(conn) = self.pool.get() else {
            return false;
        };
        let cutoff = Utc::now().timestamp() - within_secs;
        conn.query_row(
            "SELECT 1 FROM announced_items WHERE kind = ?1 AND item_key = ?2 AND announced_at >= ?3",
            params![kind, item_key, cutoff],
            |_| Ok(true),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(false)
    }

    pub fn mark_announced(&self, kind: &str, item_key: &str, summary: &str) {
        if let Ok(conn) = self.pool.get() {
            let now = Utc::now().timestamp();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO announced_items (kind, item_key, announced_at, summary)
                 VALUES (?1, ?2, ?3, ?4)",
                params![kind, item_key, now, summary],
            );
        }
    }

    pub fn count_announced_in_window(
        &self,
        kind: &str,
        item_key_prefix: &str,
        within_secs: i64,
    ) -> usize {
        let Ok(conn) = self.pool.get() else {
            return 0;
        };
        let cutoff = Utc::now().timestamp() - within_secs;
        let like_pat = format!("{}%", item_key_prefix);
        conn.query_row(
            "SELECT COUNT(*) FROM announced_items WHERE kind = ?1 AND item_key LIKE ?2 AND announced_at >= ?3",
            params![kind, like_pat, cutoff],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as usize
    }

    pub fn save_daily_post(&self, post: &StoredDailyPost) -> Result<()> {
        let conn = self.pool.get()?;
        let hl_json = serde_json::to_string(&post.highlighted_events)?;
        conn.execute(
            "INSERT OR REPLACE INTO daily_posts (id, date, title, youtube_post, twitch_post, highlighted_json, published, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                post.id,
                post.date,
                post.title,
                post.youtube_post,
                post.twitch_post,
                hl_json,
                if post.published { 1 } else { 0 },
                post.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn get_recent_daily_posts(&self, limit: usize) -> Vec<StoredDailyPost> {
        let mut out = Vec::new();
        let Ok(conn) = self.pool.get() else {
            return out;
        };
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, date, title, youtube_post, twitch_post, highlighted_json, published, created_at
             FROM daily_posts ORDER BY created_at DESC LIMIT ?1",
        ) && let Ok(mut rows) = stmt.query(params![limit.clamp(1, 30) as i64])
        {
            while let Ok(Some(row)) = rows.next() {
                let hl_str: String = row.get(5).unwrap_or_else(|_| "[]".to_string());
                let highlighted_events: Vec<String> =
                    serde_json::from_str(&hl_str).unwrap_or_default();
                let worth_publishing = !highlighted_events.is_empty();
                out.push(StoredDailyPost {
                    id: row.get(0).unwrap_or_default(),
                    date: row.get(1).unwrap_or_default(),
                    title: row.get(2).unwrap_or_default(),
                    youtube_post: row.get(3).unwrap_or_default(),
                    twitch_post: row.get(4).unwrap_or_default(),
                    highlighted_events,
                    published: row.get::<_, i64>(6).unwrap_or(0) != 0,
                    created_at: row.get(7).unwrap_or(0),
                    worth_publishing,
                    skip_reason: None,
                });
            }
        }
        out
    }

    /// Saves a chat message (deduped by primary key `id`). Returns `true` if newly inserted.
    pub fn save_chat_message(&self, msg: &StoredChatMessage) -> bool {
        if let Ok(conn) = self.pool.get() {
            return conn
                .execute(
                    "INSERT OR IGNORE INTO chat_messages (id, platform, author, author_badge, text, timestamp, is_command)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        msg.id,
                        msg.platform,
                        msg.author,
                        msg.author_badge,
                        msg.text,
                        msg.timestamp,
                        if msg.is_command { 1 } else { 0 },
                    ],
                )
                .map(|rows| rows > 0)
                .unwrap_or(false);
        }
        false
    }

    pub fn get_chat_messages(&self, limit: usize) -> Vec<StoredChatMessage> {
        let mut out = Vec::new();
        let Ok(conn) = self.pool.get() else {
            return out;
        };
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, platform, author, author_badge, text, timestamp, is_command
             FROM chat_messages ORDER BY timestamp DESC, rowid DESC LIMIT ?1",
        ) && let Ok(mut rows) = stmt.query(params![limit.clamp(1, 200) as i64])
        {
            while let Ok(Some(row)) = rows.next() {
                out.push(StoredChatMessage {
                    id: row.get(0).unwrap_or_default(),
                    platform: row.get(1).unwrap_or_default(),
                    author: row.get(2).unwrap_or_default(),
                    author_badge: row.get(3).unwrap_or_default(),
                    text: row.get(4).unwrap_or_default(),
                    timestamp: row.get(5).unwrap_or(0),
                    is_command: row.get::<_, i64>(6).unwrap_or(0) != 0,
                });
            }
        }
        out.reverse();
        out
    }

    pub fn prune_old_records(&self) {
        if let Ok(conn) = self.pool.get() {
            let now = Utc::now().timestamp();
            let _ = conn.execute(
                "DELETE FROM event_log WHERE timestamp < ?1",
                params![now - 30 * 86400],
            );
            let _ = conn.execute(
                "DELETE FROM chat_messages WHERE timestamp < ?1",
                params![now - 7 * 86400],
            );
            let _ = conn.execute(
                "DELETE FROM announced_items WHERE announced_at < ?1",
                params![now - 90 * 86400],
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    #[test]
    fn secrets_are_write_only_in_summary_and_dedup_persists() {
        let tmp = NamedTempFile::new().unwrap();
        let db = CoordinatorDb::open(tmp.path()).unwrap();

        assert!(!db.get_keys_summary().youtube_key_set);
        db.set_secret("youtube_stream_key", "super-secret-yt-key")
            .unwrap();
        let summary = db.get_keys_summary();
        assert!(summary.youtube_key_set);
        assert!(!summary.twitch_key_set);
        let serialized = serde_json::to_string(&summary).unwrap();
        assert!(!serialized.contains("super-secret-yt-key"));

        assert!(!db.was_announced_recently("cve", "CVE-2026-1234", 86400));
        db.mark_announced("cve", "CVE-2026-1234", "Critical flaw");
        assert!(db.was_announced_recently("cve", "CVE-2026-1234", 86400));
    }
}
