use crate::classifier::ClassificationType;
use crate::livemap_proto::{ActivityFrame, AggregatedEvent, Alert, GeoData as ProtoGeoData};
use buffa::{Message, MessageField};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use ipnet::IpNet;
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::params;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::time::Duration;
use tokio::sync::mpsc;

pub enum DbWriteOp {
    Upsert {
        prefix: String,
        state_json: String,
        ts: i64,
        c_type: i32,
        asn: u32,
    },
    Delete(String),
    Seen {
        prefix: IpNet,
        asn: u32,
    },
    RecordEvent {
        prefix: String,
        asn: u32,
        event_type: i32,
        ts: i64,
    },
    RecordAlert {
        id: String,
        alert: Box<Alert>,
    },
}

pub struct ClassificationStats {
    pub total_prefixes: u32,
    pub ipv4_prefixes: u32,
    pub ipv6_prefixes: u32,
    pub asn_count: u32,
}

pub struct Db {
    pool: Pool<SqliteConnectionManager>,
    write_tx: mpsc::Sender<DbWriteOp>,
}

pub struct GlobalCounts {
    pub asn_count: u32,
    pub prefix_count: u32,
    pub ipv4_prefix_count: u32,
    pub ipv6_prefix_count: u32,
}

/// Maximum quiet gap (seconds) between flap events before an ASN's continuous flapping streak resets.
const FLAP_STREAK_GAP_SECS: i64 = 1800;
const META_FLAPPIEST_LEADER_ASN: &str = "flappiest_leader_asn";
const META_FLAPPIEST_LEADER_SINCE: &str = "flappiest_leader_since";

pub struct TopStats {
    pub flappiest_networks: Vec<FlappyNetwork>,
}

pub struct FlappyNetwork {
    pub asn: u32,
    pub prefix: String,
    pub flap_count: u32,
    pub event_rate: f32,
    pub flapping_since: i64,
    pub leader_since: i64,
}

impl Db {
    pub fn new(path: &str, seen_db: Option<crate::classifier::DiskTrie>) -> Self {
        log::info!("Db::new: Opening synchronous SQLite connection for schema init...");
        // Keep the init connection open until the r2d2 pool is created so closing it
        // does not trigger SQLite's blocking last-connection WAL checkpoint during startup.
        let init_conn = rusqlite::Connection::open(path).ok();
        if let Some(ref conn) = init_conn {
            log::info!("Db::new: Synchronous connection opened. Executing schema batch...");
            let _ = conn.execute_batch(
                "PRAGMA busy_timeout = 5000;
                 PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA wal_autocheckpoint = 1000;
                 PRAGMA journal_size_limit = 67108864;
                 CREATE TABLE IF NOT EXISTS prefix_state (
                     prefix TEXT PRIMARY KEY,
                     state TEXT,
                     last_update_ts INTEGER,
                     classified_type INTEGER,
                     origin_asn INTEGER DEFAULT 0
                 );
                 CREATE TABLE IF NOT EXISTS events (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     prefix TEXT,
                     asn INTEGER,
                     event_type INTEGER,
                     ts INTEGER
                 );
                 CREATE TABLE IF NOT EXISTS rpki_stats (
                     id INTEGER PRIMARY KEY,
                     valid_ipv4 INTEGER,
                     invalid_ipv4 INTEGER,
                     not_found_ipv4 INTEGER,
                     valid_ipv6 INTEGER,
                     invalid_ipv6 INTEGER,
                     not_found_ipv6 INTEGER
                 );
                 CREATE TABLE IF NOT EXISTS metadata (
                     key TEXT PRIMARY KEY,
                     value TEXT
                 );
                 CREATE TABLE IF NOT EXISTS asn_flap_streaks (
                     asn INTEGER PRIMARY KEY,
                     flapping_since INTEGER NOT NULL,
                     last_flap_ts INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
                 CREATE INDEX IF NOT EXISTS idx_events_asn_ts ON events(asn, ts);
                 CREATE INDEX IF NOT EXISTS idx_events_type_ts_asn ON events(event_type, ts, asn);
                 CREATE INDEX IF NOT EXISTS idx_prefix_state_type ON prefix_state(classified_type);
                 CREATE INDEX IF NOT EXISTS idx_prefix_state_asn ON prefix_state(origin_asn);
                 CREATE INDEX IF NOT EXISTS idx_prefix_state_stats ON prefix_state(classified_type, origin_asn, prefix);
                 CREATE TABLE IF NOT EXISTS recent_alerts (
                     id TEXT PRIMARY KEY,
                     alert_type INTEGER,
                     classification INTEGER,
                     timestamp INTEGER,
                     anomaly_score REAL,
                     data BLOB
                 );
                 CREATE INDEX IF NOT EXISTS idx_recent_alerts_ts ON recent_alerts(timestamp);
                 CREATE INDEX IF NOT EXISTS idx_recent_alerts_score ON recent_alerts(classification, anomaly_score);
                 CREATE TABLE IF NOT EXISTS activity_history (
                     ts INTEGER PRIMARY KEY,
                     data BLOB NOT NULL
                 );"
            );

            log::info!("Db::new: Schema batch complete. Running ALTER TABLE migrations...");
            let _ = conn.execute(
                "ALTER TABLE prefix_state ADD COLUMN origin_asn INTEGER DEFAULT 0",
                [],
            );
            // Migrations for rpki_stats v6 columns added after initial schema
            let _ = conn.execute(
                "ALTER TABLE rpki_stats ADD COLUMN valid_ipv6 INTEGER DEFAULT 0",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE rpki_stats ADD COLUMN invalid_ipv6 INTEGER DEFAULT 0",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE rpki_stats ADD COLUMN not_found_ipv6 INTEGER DEFAULT 0",
                [],
            );
            log::info!("Db::new: Synchronous schema init complete.");
        }

        log::info!("Db::new: Creating SqliteConnectionManager for r2d2 pool...");
        let manager = SqliteConnectionManager::file(path).with_init(|c| {
            c.execute_batch(
                "PRAGMA busy_timeout = 5000;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA wal_autocheckpoint = 1000;
                 PRAGMA journal_size_limit = 67108864;",
            )
        });
        log::info!("Db::new: Creating r2d2 SQLite pool...");
        let pool = Pool::new(manager).expect("Failed to create SQLite pool");
        // Now that the pool holds open connections, closing init_conn will not trigger a blocking checkpoint.
        drop(init_conn);
        log::info!("Db::new: r2d2 SQLite pool created successfully.");

        let (write_tx, mut write_rx) = mpsc::channel::<DbWriteOp>(20000);
        let pool_clone = pool.clone();

        tokio::spawn(async move {
            let mut buffer = Vec::with_capacity(2000);
            let mut interval = tokio::time::interval(Duration::from_millis(100));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut checkpoint_interval = tokio::time::interval(Duration::from_secs(60));
            checkpoint_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Skip immediate first tick at t=0 so startup isn't delayed by a checkpoint
            checkpoint_interval.tick().await;
            loop {
                let mut closed = false;
                let mut ticked = false;
                let mut checkpoint_due = false;
                tokio::select! {
                    msg = write_rx.recv() => {
                        match msg {
                            Some(op) => {
                                buffer.push(op);
                                while buffer.len() < 2000 {
                                    match write_rx.try_recv() {
                                        Ok(next_op) => buffer.push(next_op),
                                        Err(_) => break,
                                    }
                                }
                            }
                            None => closed = true,
                        }
                    }
                    _ = interval.tick() => {
                        ticked = true;
                    }
                    _ = checkpoint_interval.tick() => {
                        checkpoint_due = true;
                    }
                }

                if (buffer.len() >= 2000 || ticked || checkpoint_due || closed)
                    && !buffer.is_empty()
                {
                    let to_flush = std::mem::replace(&mut buffer, Vec::with_capacity(2000));
                    let p = pool_clone.clone();
                    let s = seen_db.clone();
                    let do_ckpt = checkpoint_due;
                    let _ = tokio::task::spawn_blocking(move || {
                        Self::flush_buffer(&p, s.as_ref(), to_flush);
                        if do_ckpt {
                            Self::run_wal_checkpoint(&p, "TRUNCATE");
                        }
                    })
                    .await;
                } else if checkpoint_due {
                    let p = pool_clone.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        Self::run_wal_checkpoint(&p, "TRUNCATE");
                    })
                    .await;
                }
                if closed {
                    break;
                }
            }
        });

        Self { pool, write_tx }
    }

    fn flush_buffer(
        pool: &Pool<SqliteConnectionManager>,
        seen_db: Option<&crate::classifier::DiskTrie>,
        buffer: Vec<DbWriteOp>,
    ) {
        enum PrefixFinalOp {
            Upsert {
                state_json: String,
                ts: i64,
                c_type: i32,
                asn: u32,
            },
            Delete,
        }

        // Coalesce duplicate per-prefix state ops and seen writes within the batch
        let mut prefix_ops: HashMap<String, PrefixFinalOp> = HashMap::new();
        let mut seen_ops: HashMap<IpNet, u32> = HashMap::new();
        let mut events: Vec<(String, u32, i32, i64)> = Vec::new();
        let mut alerts: Vec<(String, Alert)> = Vec::new();

        for op in buffer {
            match op {
                DbWriteOp::Upsert {
                    prefix,
                    state_json,
                    ts,
                    c_type,
                    asn,
                } => {
                    prefix_ops.insert(
                        prefix,
                        PrefixFinalOp::Upsert {
                            state_json,
                            ts,
                            c_type,
                            asn,
                        },
                    );
                }
                DbWriteOp::Delete(prefix) => {
                    prefix_ops.insert(prefix, PrefixFinalOp::Delete);
                }
                DbWriteOp::Seen { prefix, asn } => {
                    seen_ops.insert(prefix, asn);
                }
                DbWriteOp::RecordEvent {
                    prefix,
                    asn,
                    event_type,
                    ts,
                } => {
                    events.push((prefix, asn, event_type, ts));
                }
                DbWriteOp::RecordAlert { id, alert } => {
                    alerts.push((id, *alert));
                }
            }
        }

        if let Some(s) = seen_db {
            for (prefix, asn) in seen_ops {
                if crate::classifier::DiskTrie::is_valid_bgp_seen_prefix(prefix) {
                    let _ = s.insert(prefix, &asn.to_be_bytes());
                }
            }
        }

        if prefix_ops.is_empty() && events.is_empty() && alerts.is_empty() {
            return;
        }

        if let Ok(mut conn) = pool.get()
            && let Ok(tx) = conn.transaction()
        {
            if !prefix_ops.is_empty() {
                let mut upsert_stmt = tx.prepare_cached(
                    "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(prefix) DO UPDATE SET state=excluded.state, last_update_ts=excluded.last_update_ts, classified_type=excluded.classified_type, origin_asn=excluded.origin_asn",
                );
                let mut delete_stmt =
                    tx.prepare_cached("DELETE FROM prefix_state WHERE prefix = ?1");

                for (prefix, op) in prefix_ops {
                    match op {
                        PrefixFinalOp::Upsert {
                            state_json,
                            ts,
                            c_type,
                            asn,
                        } => {
                            if let Ok(ref mut stmt) = upsert_stmt {
                                let _ = stmt.execute(params![prefix, state_json, ts, c_type, asn]);
                            }
                        }
                        PrefixFinalOp::Delete => {
                            if let Ok(ref mut stmt) = delete_stmt {
                                let _ = stmt.execute([prefix]);
                            }
                        }
                    }
                }
            }

            if !events.is_empty() {
                let mut flap_ts_by_asn: HashMap<u32, Vec<i64>> = HashMap::new();
                if let Ok(mut event_stmt) = tx.prepare_cached(
                    "INSERT INTO events (prefix, asn, event_type, ts) VALUES (?1, ?2, ?3, ?4)",
                ) {
                    for (prefix, asn, event_type, ts) in events {
                        if event_type == 6 && asn != 0 {
                            flap_ts_by_asn.entry(asn).or_default().push(ts);
                        }
                        let _ = event_stmt.execute(params![prefix, asn, event_type, ts]);
                    }
                }

                if !flap_ts_by_asn.is_empty()
                    && let Ok(mut streak_stmt) = tx.prepare_cached(
                        "INSERT INTO asn_flap_streaks (asn, flapping_since, last_flap_ts) VALUES (?1, ?2, ?3)
                         ON CONFLICT(asn) DO UPDATE SET
                             flapping_since = CASE
                                 WHEN (?2 - asn_flap_streaks.last_flap_ts) > ?4 THEN ?2
                                 ELSE MIN(asn_flap_streaks.flapping_since, ?2)
                             END,
                             last_flap_ts = MAX(asn_flap_streaks.last_flap_ts, ?3)",
                    )
                {
                    for (asn, mut timestamps) in flap_ts_by_asn {
                        timestamps.sort_unstable();
                        let mut streak_start = timestamps[0];
                        let mut streak_end = timestamps[0];
                        for &ts in &timestamps[1..] {
                            if ts - streak_end > FLAP_STREAK_GAP_SECS {
                                streak_start = ts;
                            }
                            streak_end = ts;
                        }
                        let _ = streak_stmt.execute(params![
                            asn as i64,
                            streak_start,
                            streak_end,
                            FLAP_STREAK_GAP_SECS
                        ]);
                    }
                }
            }

            if !alerts.is_empty()
                && let Ok(mut alert_stmt) = tx.prepare_cached(
                    "INSERT INTO recent_alerts (id, alert_type, classification, timestamp, anomaly_score, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(id) DO UPDATE SET timestamp=excluded.timestamp, anomaly_score=excluded.anomaly_score, data=excluded.data WHERE excluded.anomaly_score > recent_alerts.anomaly_score",
                )
            {
                for (id, alert) in alerts {
                    let buf = alert.encode_to_vec();
                    let _ = alert_stmt.execute(params![
                        id,
                        alert.alert_type.to_i32(),
                        alert.classification.to_i32(),
                        alert.timestamp,
                        alert.anomaly_score,
                        buf
                    ]);
                }
            }

            let _ = tx.commit();
        }
    }

    pub fn get_pool(&self) -> Pool<SqliteConnectionManager> {
        self.pool.clone()
    }

    pub fn get_cached_rpki_stats(&self) -> Option<(u64, u64, u64, u64, u64, u64)> {
        if let Ok(conn) = self.pool.get() {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT valid_ipv4, invalid_ipv4, not_found_ipv4, valid_ipv6, invalid_ipv6, not_found_ipv6 FROM rpki_stats WHERE id = 1",
            ) {
                if let Ok(mut rows) = stmt.query([]) {
                    if let Ok(Some(row)) = rows.next() {
                        let v4_valid: i64 = row.get(0).unwrap_or(0);
                        let v4_invalid: i64 = row.get(1).unwrap_or(0);
                        let v4_not_found: i64 = row.get(2).unwrap_or(0);
                        let v6_valid: i64 = row.get(3).unwrap_or(0);
                        let v6_invalid: i64 = row.get(4).unwrap_or(0);
                        let v6_not_found: i64 = row.get(5).unwrap_or(0);
                        return Some((
                            v4_valid as u64,
                            v4_invalid as u64,
                            v4_not_found as u64,
                            v6_valid as u64,
                            v6_invalid as u64,
                            v6_not_found as u64,
                        ));
                    }
                }
            }
        }
        None
    }

    pub fn set_cached_rpki_stats(
        &self,
        v4_valid: u64,
        v4_invalid: u64,
        v4_not_found: u64,
        v6_valid: u64,
        v6_invalid: u64,
        v6_not_found: u64,
    ) {
        if let Ok(conn) = self.pool.get() {
            let _ = conn.execute(
                "INSERT INTO rpki_stats (id, valid_ipv4, invalid_ipv4, not_found_ipv4, valid_ipv6, invalid_ipv6, not_found_ipv6) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET valid_ipv4=excluded.valid_ipv4, invalid_ipv4=excluded.invalid_ipv4, not_found_ipv4=excluded.not_found_ipv4,
                 valid_ipv6=excluded.valid_ipv6, invalid_ipv6=excluded.invalid_ipv6, not_found_ipv6=excluded.not_found_ipv6",
                params![
                    v4_valid as i64,
                    v4_invalid as i64,
                    v4_not_found as i64,
                    v6_valid as i64,
                    v6_invalid as i64,
                    v6_not_found as i64
                ],
            );
        }
    }

    pub fn get_metadata(&self, key: &str) -> Option<String> {
        if let Ok(conn) = self.pool.get() {
            if let Ok(mut stmt) = conn.prepare_cached("SELECT value FROM metadata WHERE key = ?1") {
                return stmt.query_row([key], |row| row.get(0)).ok();
            }
        }
        None
    }

    pub fn set_metadata(&self, key: &str, value: &str) {
        if let Ok(conn) = self.pool.get() {
            let _ = conn.execute(
                "INSERT INTO metadata (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            );
        }
    }

    pub fn get_refresh_timestamp(&self, name: &str, key_type: &str) -> i64 {
        let key = format!("refresh:{}:{}", name, key_type);
        self.get_metadata(&key)
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0)
    }

    pub fn set_refresh_timestamp(&self, name: &str, key_type: &str, ts: i64) {
        let key = format!("refresh:{}:{}", name, key_type);
        self.set_metadata(&key, &ts.to_string());
    }

    pub fn get_global_counts(&self) -> GlobalCounts {
        let mut counts = GlobalCounts {
            asn_count: 0,
            prefix_count: 0,
            ipv4_prefix_count: 0,
            ipv6_prefix_count: 0,
        };
        if let Ok(conn) = self.pool.get() {
            if let Ok(mut stmt) = conn.prepare_cached(
                "SELECT count(DISTINCT origin_asn) FILTER (WHERE origin_asn != 0) FROM prefix_state",
            ) {
                counts.asn_count = stmt.query_row([], |row| row.get(0)).unwrap_or(0);
            }
            if let Ok(mut stmt) = conn.prepare_cached(
                "SELECT count(*), count(CASE WHEN instr(prefix, ':') = 0 THEN 1 END) FROM prefix_state",
            ) && let Ok((total, ipv4)) =
                stmt.query_row([], |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)))
            {
                counts.prefix_count = total;
                counts.ipv4_prefix_count = ipv4;
                counts.ipv6_prefix_count = total.saturating_sub(ipv4);
            }
        }
        counts
    }

    pub fn get_summary_db_stats(
        &self,
    ) -> (
        GlobalCounts,
        HashMap<ClassificationType, ClassificationStats>,
    ) {
        let class_stats = self.get_classification_stats();
        let mut prefix_count = 0u32;
        let mut ipv4_prefix_count = 0u32;
        let mut ipv6_prefix_count = 0u32;
        for st in class_stats.values() {
            prefix_count += st.total_prefixes;
            ipv4_prefix_count += st.ipv4_prefixes;
            ipv6_prefix_count += st.ipv6_prefixes;
        }
        let mut asn_count = 0u32;
        if let Ok(conn) = self.pool.get()
            && let Ok(mut stmt) = conn.prepare_cached(
                "SELECT count(DISTINCT origin_asn) FILTER (WHERE origin_asn != 0) FROM prefix_state",
            )
        {
            asn_count = stmt.query_row([], |row| row.get(0)).unwrap_or(0);
        }
        (
            GlobalCounts {
                asn_count,
                prefix_count,
                ipv4_prefix_count,
                ipv6_prefix_count,
            },
            class_stats,
        )
    }

    fn resolve_flapping_since(
        conn: &rusqlite::Connection,
        asn: u32,
        now: i64,
        day_ago: i64,
    ) -> i64 {
        let existing: Option<(i64, i64)> = conn
            .prepare_cached(
                "SELECT flapping_since, last_flap_ts FROM asn_flap_streaks WHERE asn = ?1",
            )
            .ok()
            .and_then(|mut s| {
                s.query_row([asn as i64], |r| Ok((r.get(0)?, r.get(1)?)))
                    .ok()
            });

        if let Some((flapping_since, last_flap_ts)) = existing {
            return if now - last_flap_ts <= FLAP_STREAK_GAP_SECS {
                flapping_since
            } else {
                0
            };
        }

        // One-time backfill for ASNs whose flap events predate asn_flap_streaks
        let fallback: Option<(Option<i64>, Option<i64>)> = conn
            .prepare_cached(
                "SELECT MIN(ts), MAX(ts) FROM events WHERE asn = ?1 AND event_type = 6 AND ts >= ?2",
            )
            .ok()
            .and_then(|mut s| {
                s.query_row(params![asn as i64, day_ago], |r| Ok((r.get(0)?, r.get(1)?)))
                    .ok()
            });

        if let Some((Some(min_ts), Some(max_ts))) = fallback {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO asn_flap_streaks (asn, flapping_since, last_flap_ts) VALUES (?1, ?2, ?3)",
                params![asn as i64, min_ts, max_ts],
            );
            if now - max_ts <= FLAP_STREAK_GAP_SECS {
                return min_ts;
            }
        }

        0
    }

    fn read_flappiest_leader(conn: &rusqlite::Connection) -> Option<(u32, i64)> {
        let asn = conn
            .prepare_cached("SELECT value FROM metadata WHERE key = ?1")
            .ok()
            .and_then(|mut s| {
                s.query_row([META_FLAPPIEST_LEADER_ASN], |r| r.get::<_, String>(0))
                    .ok()
            })
            .and_then(|v| v.parse::<u32>().ok())?;
        let since = conn
            .prepare_cached("SELECT value FROM metadata WHERE key = ?1")
            .ok()
            .and_then(|mut s| {
                s.query_row([META_FLAPPIEST_LEADER_SINCE], |r| r.get::<_, String>(0))
                    .ok()
            })
            .and_then(|v| v.parse::<i64>().ok())?;
        if since > 0 { Some((asn, since)) } else { None }
    }

    fn update_flappiest_leader(conn: &rusqlite::Connection, leader_asn: u32, now: i64) -> i64 {
        if let Some((stored_asn, stored_since)) = Self::read_flappiest_leader(conn)
            && stored_asn == leader_asn
        {
            return stored_since;
        }
        let _ = conn.execute(
            "INSERT INTO metadata (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![META_FLAPPIEST_LEADER_ASN, leader_asn.to_string()],
        );
        let _ = conn.execute(
            "INSERT INTO metadata (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![META_FLAPPIEST_LEADER_SINCE, now.to_string()],
        );
        now
    }

    pub fn get_flappiest_asns(&self, limit: u32) -> Vec<FlappyNetwork> {
        let mut flappiest = Vec::new();
        if let Ok(conn) = self.pool.get() {
            let now = chrono::Utc::now().timestamp();
            let day_ago = now - 86400;
            let stored_leader = Self::read_flappiest_leader(&conn);

            let query = "SELECT asn, count(*) as c FROM events WHERE event_type = 6 AND ts >= ?1 AND asn != 0 GROUP BY asn ORDER BY c DESC LIMIT ?2";
            if let Ok(mut stmt) = conn.prepare_cached(query) {
                if let Ok(mut rows) = stmt.query(params![day_ago, limit]) {
                    while let Ok(Some(row)) = rows.next() {
                        let asn: u32 = row.get(0).unwrap_or(0);
                        let flap_count: u32 = row.get(1).unwrap_or(0);
                        let flapping_since = Self::resolve_flapping_since(&conn, asn, now, day_ago);
                        let leader_since = if flappiest.is_empty() {
                            match stored_leader {
                                Some((leader_asn, since)) if leader_asn == asn => since,
                                _ => 0,
                            }
                        } else {
                            0
                        };

                        flappiest.push(FlappyNetwork {
                            asn,
                            prefix: String::new(),
                            flap_count,
                            event_rate: 0.0,
                            flapping_since,
                            leader_since,
                        });
                    }
                }
            }
        }
        flappiest
    }

    pub fn get_top_stats(&self) -> TopStats {
        self.get_top_stats_at(chrono::Utc::now().timestamp())
    }

    pub fn get_top_stats_at(&self, now: i64) -> TopStats {
        let mut flappiest_networks = Vec::new();
        if let Ok(conn) = self.pool.get() {
            let day_ago = now - 86400;

            // Step 1: Find top 5 origin ASNs with the most flap events in the last 24 hours
            let mut top_asns: Vec<(u32, u32)> = Vec::with_capacity(5);
            let query = "
                SELECT asn, count(*) as c
                FROM events
                WHERE event_type = 6 AND ts >= ?1 AND asn != 0
                GROUP BY asn
                HAVING c >= 5
                ORDER BY c DESC
                LIMIT 5";
            if let Ok(mut stmt) = conn.prepare_cached(query)
                && let Ok(mut rows) = stmt.query([day_ago])
            {
                while let Ok(Some(row)) = rows.next() {
                    let asn: u32 = row.get(0).unwrap_or(0);
                    let flap_count: u32 = row.get(1).unwrap_or(0);
                    top_asns.push((asn, flap_count));
                }
            }

            let leader_since_top = top_asns
                .first()
                .map(|(asn, _)| Self::update_flappiest_leader(&conn, *asn, now))
                .unwrap_or(0);

            // Step 2: Only resolve main_prefix, 5m rate, and streak timestamps for those top 5 ASNs
            let window_start = now - 300;
            for (idx, (asn, flap_count)) in top_asns.into_iter().enumerate() {
                let prefix: String = conn
                    .prepare_cached(
                        "SELECT prefix FROM events WHERE asn = ?1 AND event_type = 6 AND ts >= ?2 GROUP BY prefix ORDER BY count(*) DESC LIMIT 1",
                    )
                    .ok()
                    .and_then(|mut s| s.query_row(params![asn as i64, day_ago], |r| r.get(0)).ok())
                    .unwrap_or_default();

                let mut event_rate = 0.0;
                if let Ok(mut rate_stmt) = conn.prepare_cached(
                    "SELECT count(*) FROM events WHERE asn = ?1 AND event_type = 6 AND ts >= ?2",
                ) && let Ok(flaps_in_5m) =
                    rate_stmt.query_row([asn as i64, window_start], |r| r.get::<_, i64>(0))
                {
                    event_rate = (flaps_in_5m as f32) / 300.0;
                }

                let flapping_since = Self::resolve_flapping_since(&conn, asn, now, day_ago);
                let leader_since = if idx == 0 { leader_since_top } else { 0 };

                flappiest_networks.push(FlappyNetwork {
                    asn,
                    prefix,
                    flap_count,
                    event_rate,
                    flapping_since,
                    leader_since,
                });
            }
        }
        TopStats { flappiest_networks }
    }

    pub fn get_classification_stats(&self) -> HashMap<ClassificationType, ClassificationStats> {
        let mut stats = HashMap::new();
        if let Ok(conn) = self.pool.get() {
            // Normalize legacy/merged classification codes in SQL so unknown values never
            // overwrite Discovery (0) and DISTINCT ASN counts are exact for merged rows.
            let query = "
                SELECT
                    CASE
                        WHEN classified_type IN (0, 1, 9) THEN 0
                        WHEN classified_type IN (3, 10) THEN 3
                        WHEN classified_type IN (2, 4, 5, 6, 8) THEN classified_type
                        ELSE 0
                    END as normalized_type,
                    count(*) as total,
                    count(CASE WHEN instr(prefix, ':') = 0 THEN 1 END) as ipv4_total,
                    count(DISTINCT origin_asn) FILTER (WHERE origin_asn != 0) as asns
                FROM prefix_state
                GROUP BY normalized_type";
            if let Ok(mut stmt) = conn.prepare_cached(query)
                && let Ok(mut rows) = stmt.query([])
            {
                while let Ok(Some(row)) = rows.next() {
                    let c_i32: i32 = row.get(0).unwrap_or(0);
                    let total: u32 = row.get(1).unwrap_or(0);
                    let ipv4: u32 = row.get(2).unwrap_or(0);
                    let asns: u32 = row.get(3).unwrap_or(0);
                    stats.insert(
                        ClassificationType::from_i32(c_i32),
                        ClassificationStats {
                            total_prefixes: total,
                            ipv4_prefixes: ipv4,
                            ipv6_prefixes: total - ipv4,
                            asn_count: asns,
                        },
                    );
                }
            }
        }
        stats
    }

    pub fn get_prefix_state(&self, prefix: &str) -> Option<String> {
        if let Ok(conn) = self.pool.get()
            && let Ok(mut stmt) =
                conn.prepare_cached("SELECT state FROM prefix_state WHERE prefix = ?1")
        {
            return stmt.query_row([prefix], |row| row.get(0)).ok();
        }
        None
    }

    pub fn upsert_prefix_state(
        &self,
        prefix: &str,
        state_json: &str,
        ts: i64,
        c_type: i32,
        asn: u32,
    ) {
        let _ = self.write_tx.try_send(DbWriteOp::Upsert {
            prefix: prefix.to_string(),
            state_json: state_json.to_string(),
            ts,
            c_type,
            asn,
        });
    }

    pub fn delete_prefix(&self, prefix: &str) {
        let _ = self
            .write_tx
            .try_send(DbWriteOp::Delete(prefix.to_string()));
    }

    pub fn record_seen(&self, prefix: IpNet, asn: u32) {
        let _ = self.write_tx.try_send(DbWriteOp::Seen { prefix, asn });
    }

    pub fn record_event(&self, prefix: &str, asn: u32, event_type: i32, ts: i64) {
        let _ = self.write_tx.try_send(DbWriteOp::RecordEvent {
            prefix: prefix.to_string(),
            asn,
            event_type,
            ts,
        });
    }

    pub fn record_alert(&self, id: String, alert: Alert) {
        let _ = self.write_tx.try_send(DbWriteOp::RecordAlert {
            id,
            alert: Box::new(alert),
        });
    }

    pub fn get_recent_alerts(&self) -> Vec<Alert> {
        let mut alerts = Vec::new();
        if let Ok(conn) = self.pool.get() {
            let day_ago = chrono::Utc::now().timestamp() - 86400;
            // Get top 10 alerts per classification from the last 24 hours
            let query = "
                WITH RankedAlerts AS (
                    SELECT 
                        data,
                        ROW_NUMBER() OVER (PARTITION BY classification ORDER BY anomaly_score DESC) as rank
                    FROM recent_alerts
                    WHERE timestamp >= ?1
                )
                SELECT data FROM RankedAlerts WHERE rank <= 10
            ";
            if let Ok(mut stmt) = conn.prepare_cached(query) {
                if let Ok(mut rows) = stmt.query([day_ago]) {
                    while let Ok(Some(row)) = rows.next() {
                        let data: Vec<u8> = row.get(0).unwrap_or_default();
                        if let Ok(alert) = Alert::decode_from_slice(&data) {
                            alerts.push(alert);
                        }
                    }
                }
            }
        }
        alerts
    }

    pub fn expire_stale_classifications(&self, now: i64) -> usize {
        let mut total_expired = 0usize;
        if let Ok(conn) = self.pool.get() {
            // Find only non-zero classification buckets via idx_prefix_state_type
            let active_types: Vec<i32> = conn
                .prepare_cached(
                    "SELECT DISTINCT classified_type FROM prefix_state WHERE classified_type != 0",
                )
                .ok()
                .and_then(|mut s| {
                    s.query_map([], |r| r.get::<_, i32>(0))
                        .ok()
                        .map(|rows| rows.filter_map(Result::ok).collect())
                })
                .unwrap_or_default();

            for ct in active_types {
                let ttl = match ct {
                    6 => Some(60i64),                              // Flap
                    8 => Some(120i64),                             // PathHunting
                    4 => Some(crate::classifier::OUTAGE_TTL_SECS), // Outage
                    1 | 2 | 3 | 5 | 9 | 10 => Some(600i64),
                    _ => None, // Legacy unknown enum values -> normalize immediately
                };

                match ttl {
                    None => {
                        if let Ok(n) = conn.execute(
                            "UPDATE prefix_state SET classified_type = 0 WHERE classified_type = ?1",
                            [ct],
                        ) {
                            total_expired += n;
                        }
                    }
                    Some(ttl_secs) => {
                        let cutoff = now - ttl_secs;
                        for _ in 0..100 {
                            let updated = conn
                                .prepare_cached(
                                    "UPDATE prefix_state
                                     SET classified_type = 0
                                     WHERE prefix IN (
                                         SELECT prefix FROM prefix_state
                                         WHERE classified_type = ?1 AND last_update_ts < ?2
                                         LIMIT 5000
                                     )",
                                )
                                .ok()
                                .and_then(|mut s| s.execute(params![ct, cutoff]).ok())
                                .unwrap_or(0);
                            total_expired += updated;
                            if updated < 5000 {
                                break;
                            }
                        }
                    }
                }
            }
        }
        total_expired
    }

    fn run_wal_checkpoint(pool: &Pool<SqliteConnectionManager>, mode: &str) {
        let sql = format!("PRAGMA wal_checkpoint({});", mode);
        if let Ok(conn) = pool.get() {
            match conn.query_row(&sql, [], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            }) {
                Ok((busy, log_frames, checkpointed)) => {
                    if busy != 0 {
                        log::warn!(
                            "[DB] WAL checkpoint({}) incomplete (busy={}, checkpointed={}/{} frames)",
                            mode,
                            busy,
                            checkpointed,
                            log_frames
                        );
                    } else if log_frames > 4096 {
                        log::info!(
                            "[DB] WAL checkpoint({}) completed ({}/{} frames)",
                            mode,
                            checkpointed,
                            log_frames
                        );
                    }
                }
                Err(e) => {
                    log::warn!("[DB] WAL checkpoint({}) failed: {}", mode, e);
                }
            }
        }
    }

    pub fn cleanup_old_data(&self) {
        let now = chrono::Utc::now().timestamp();
        let expired = self.expire_stale_classifications(now);
        if expired > 0 {
            log::info!(
                "[DB] Expired {} stale prefix classifications back to normal state.",
                expired
            );
        }
        if let Ok(conn) = self.pool.get() {
            let day_ago = now - 86400;
            // Chunk deletes so pruning old flap events never writes a giant WAL transaction
            for _ in 0..40 {
                let deleted = conn
                    .prepare_cached(
                        "DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE ts < ?1 LIMIT 50000)",
                    )
                    .ok()
                    .and_then(|mut s| s.execute([day_ago]).ok())
                    .unwrap_or(0);
                if deleted < 50000 {
                    break;
                }
            }
            let _ = conn.execute("DELETE FROM recent_alerts WHERE timestamp < ?1", [day_ago]);
            let _ = conn.execute(
                "DELETE FROM asn_flap_streaks WHERE last_flap_ts < ?1",
                [day_ago],
            );
            let three_days_ago = now - 72 * 3600;
            let _ = conn.execute(
                "DELETE FROM activity_history WHERE ts < ?1",
                [three_days_ago],
            );
        }
        self.checkpoint_truncate();
    }

    pub fn record_activity_frame(&self, frame: &ActivityFrame) {
        let raw = frame.encode_to_vec();
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        if encoder.write_all(&raw).is_err() {
            return;
        }
        let Ok(compressed) = encoder.finish() else {
            return;
        };
        if let Ok(conn) = self.pool.get() {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO activity_history (ts, data) VALUES (?1, ?2)",
                params![frame.timestamp, compressed],
            );
        }
    }

    pub fn get_activity_history(
        &self,
        start_ts: i64,
        end_ts: i64,
        bucket_seconds: u32,
    ) -> Vec<ActivityFrame> {
        let bucket = bucket_seconds.clamp(60, 3600) as i64;
        let mut raw_frames: Vec<ActivityFrame> = Vec::new();
        if let Ok(conn) = self.pool.get()
            && let Ok(mut stmt) = conn.prepare(
                "SELECT data FROM activity_history WHERE ts >= ?1 AND ts <= ?2 ORDER BY ts ASC LIMIT 4320",
            )
            && let Ok(mut rows) = stmt.query(params![start_ts, end_ts])
        {
            while let Ok(Some(row)) = rows.next() {
                let Ok(blob) = row.get::<_, Vec<u8>>(0) else {
                    continue;
                };
                let mut decoder = GzDecoder::new(blob.as_slice());
                let mut buf = Vec::new();
                if decoder.read_to_end(&mut buf).is_err() {
                    continue;
                }
                if let Ok(frame) = ActivityFrame::decode_from_slice(&buf) {
                    raw_frames.push(frame);
                }
            }
        }

        if bucket <= 60 {
            if raw_frames.len() > 1440 {
                let start = raw_frames.len() - 1440;
                return raw_frames.split_off(start);
            }
            return raw_frames;
        }

        // Merge consecutive 1-minute frames into bucket_seconds windows on the fly
        let mut merged: Vec<ActivityFrame> = Vec::new();
        let mut cur_bucket_id: Option<i64> = None;
        let mut cur_ts: i64 = 0;
        let mut cur_window_secs: u32 = 0;
        let mut cur_events: HashMap<(i32, i32, i32), u32> = HashMap::new();
        let mut cur_alerts: HashMap<String, Alert> = HashMap::new();
        let mut cur_outages: HashMap<String, crate::livemap_proto::CloudflareOutage> =
            HashMap::new();

        let flush = |merged: &mut Vec<ActivityFrame>,
                     ts: i64,
                     window_secs: u32,
                     events_map: &mut HashMap<(i32, i32, i32), u32>,
                     alerts_map: &mut HashMap<String, Alert>,
                     outages_map: &mut HashMap<String, crate::livemap_proto::CloudflareOutage>| {
            let events = events_map
                .drain()
                .map(|((lat_h, lon_h, class_i32), count)| AggregatedEvent {
                    geo: MessageField::some(ProtoGeoData {
                        lat: lat_h as f32 * 0.5,
                        lon: lon_h as f32 * 0.5,
                        ..Default::default()
                    }),
                    classification: buffa::EnumValue::from(class_i32),
                    count,
                    ..Default::default()
                })
                .collect();
            merged.push(ActivityFrame {
                timestamp: ts,
                window_seconds: window_secs,
                events,
                alerts: alerts_map.drain().map(|(_, a)| a).collect(),
                cloudflare_outages: outages_map.drain().map(|(_, o)| o).collect(),
                ..Default::default()
            });
        };

        for frame in raw_frames {
            let bid = frame.timestamp.div_euclid(bucket);
            if let Some(prev_bid) = cur_bucket_id
                && prev_bid != bid
            {
                flush(
                    &mut merged,
                    cur_ts,
                    cur_window_secs.min(bucket as u32),
                    &mut cur_events,
                    &mut cur_alerts,
                    &mut cur_outages,
                );
                cur_window_secs = 0;
            }
            cur_bucket_id = Some(bid);
            cur_ts = frame.timestamp;
            cur_window_secs = cur_window_secs.saturating_add(frame.window_seconds.max(60));

            for ev in frame.events {
                if ev.count == 0 {
                    continue;
                }
                let Some(geo) = ev.geo.as_option() else {
                    continue;
                };
                let lat_h = (geo.lat * 2.0).round() as i32;
                let lon_h = (geo.lon * 2.0).round() as i32;
                let key = (lat_h, lon_h, ev.classification.to_i32());
                let entry = cur_events.entry(key).or_insert(0);
                *entry = entry.saturating_add(ev.count);
            }
            for alert in frame.alerts {
                let key = format!(
                    "{}:{}:{}:{}:{}",
                    alert.alert_type.to_i32(),
                    alert.classification.to_i32(),
                    alert.asn,
                    alert.country,
                    alert.organization
                );
                cur_alerts
                    .entry(key)
                    .and_modify(|existing| {
                        if alert.anomaly_score > existing.anomaly_score {
                            *existing = alert.clone();
                        }
                    })
                    .or_insert(alert);
            }
            for outage in frame.cloudflare_outages {
                cur_outages.insert(outage.id.clone(), outage);
            }
        }

        if cur_bucket_id.is_some() {
            flush(
                &mut merged,
                cur_ts,
                cur_window_secs.min(bucket as u32),
                &mut cur_events,
                &mut cur_alerts,
                &mut cur_outages,
            );
        }

        merged
    }

    pub fn checkpoint_truncate(&self) {
        Self::run_wal_checkpoint(&self.pool, "TRUNCATE");
    }

    pub fn get_stale_prefixes(&self, stale_threshold: i64) -> Vec<(String, String)> {
        let mut results = Vec::new();
        if let Ok(conn) = self.pool.get()
            && let Ok(mut stmt) =
                conn.prepare("SELECT prefix, state FROM prefix_state WHERE last_update_ts < ?1")
            && let Ok(mut rows) = stmt.query([stale_threshold])
        {
            while let Ok(Some(row)) = rows.next() {
                results.push((row.get(0).unwrap(), row.get(1).unwrap()));
            }
        }
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_global_counts_asn_zero() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let path = dir.path().join("state.db");
        let db = Db::new(path.to_str().unwrap(), None);

        // Wait briefly for the pool to initialize
        tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;

        let pool = db.get_pool();
        if let Ok(mut conn) = pool.get() {
            let tx = conn.transaction().unwrap();
            tx.execute(
                "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["1.1.1.0/24", "{}", 0, 0, 0],
            ).unwrap();
            tx.execute(
                "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["2.2.2.0/24", "{}", 0, 0, 12345],
            ).unwrap();
            tx.execute(
                "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["2.2.3.0/24", "{}", 0, 0, 12345],
            ).unwrap();
            tx.commit().unwrap();
        }

        let counts = db.get_global_counts();
        // asn_count should ignore 0, and count DISTINCT non-zero ASNs
        assert_eq!(counts.asn_count, 1);
        assert_eq!(counts.prefix_count, 3);
    }

    #[tokio::test]
    async fn test_flush_buffer_coalesces_prefix_ops() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let path = dir.path().join("coalesce.db");
        let db = Db::new(path.to_str().unwrap(), None);

        let batch = vec![
            DbWriteOp::Upsert {
                prefix: "1.1.1.0/24".to_string(),
                state_json: "{\"v\":1}".to_string(),
                ts: 100,
                c_type: 1,
                asn: 100,
            },
            DbWriteOp::Upsert {
                prefix: "1.1.1.0/24".to_string(),
                state_json: "{\"v\":2}".to_string(),
                ts: 200,
                c_type: 2,
                asn: 200,
            },
            DbWriteOp::Upsert {
                prefix: "2.2.2.0/24".to_string(),
                state_json: "{\"v\":1}".to_string(),
                ts: 100,
                c_type: 1,
                asn: 300,
            },
            DbWriteOp::Delete("2.2.2.0/24".to_string()),
        ];

        Db::flush_buffer(&db.get_pool(), None, batch);

        assert_eq!(
            db.get_prefix_state("1.1.1.0/24").as_deref(),
            Some("{\"v\":2}")
        );
        assert_eq!(db.get_prefix_state("2.2.2.0/24"), None);
    }

    #[tokio::test]
    async fn test_classification_stats_normalizes_legacy_and_merged() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats_norm.db");
        let db = Db::new(path.to_str().unwrap(), None);

        let pool = db.get_pool();
        if let Ok(mut conn) = pool.get() {
            let tx = conn.transaction().unwrap();
            let rows = [
                ("1.0.0.0/24", 0, 100),
                ("1.0.1.0/24", 0, 101),
                ("2001:db8::/32", 0, 101),
                ("1.0.2.0/24", 11, 102), // legacy enum value
                ("1.0.3.0/24", 12, 103), // legacy enum value
                ("1.0.4.0/24", 1, 100),  // Bogon -> Discovery, overlapping ASN 100
                ("2.0.0.0/24", 3, 200),  // RouteLeak
                ("2.0.1.0/24", 10, 200), // MinorRouteLeak -> RouteLeak, same ASN 200
                ("2.0.2.0/24", 10, 201), // MinorRouteLeak -> RouteLeak, new ASN 201
            ];
            for (pfx, ct, asn) in rows {
                tx.execute(
                    "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, '{}', 1000, ?2, ?3)",
                    params![pfx, ct, asn],
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }

        let (global, by_class) = db.get_summary_db_stats();
        assert_eq!(global.prefix_count, 9);
        assert_eq!(global.ipv4_prefix_count, 8);
        assert_eq!(global.ipv6_prefix_count, 1);
        assert_eq!(global.asn_count, 6);

        let disc = by_class.get(&ClassificationType::None).unwrap();
        assert_eq!(disc.total_prefixes, 6);
        assert_eq!(disc.ipv4_prefixes, 5);
        assert_eq!(disc.ipv6_prefixes, 1);
        assert_eq!(disc.asn_count, 4); // 100, 101, 102, 103 (100 not double-counted)

        let leak = by_class.get(&ClassificationType::RouteLeak).unwrap();
        assert_eq!(leak.total_prefixes, 3);
        assert_eq!(leak.asn_count, 2); // 200, 201 (200 not double-counted)
    }

    #[tokio::test]
    async fn test_expire_stale_classifications_and_flappiest_rate() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let path = dir.path().join("expire.db");
        let db = Db::new(path.to_str().unwrap(), None);

        let now = chrono::Utc::now().timestamp();
        let pool = db.get_pool();
        if let Ok(mut conn) = pool.get() {
            let tx = conn.transaction().unwrap();
            // Stale flap (> 60s), fresh flap (< 60s), stale outage (> 1800s), fresh outage, legacy type 12
            let rows = [
                ("10.0.1.0/24", now - 120, 6, 100),
                ("10.0.2.0/24", now - 10, 6, 100),
                ("10.0.3.0/24", now - 2000, 4, 200),
                ("10.0.4.0/24", now - 500, 4, 200),
                ("10.0.5.0/24", now - 10, 12, 300),
            ];
            for (pfx, ts, ct, asn) in rows {
                tx.execute(
                    "INSERT INTO prefix_state (prefix, state, last_update_ts, classified_type, origin_asn) VALUES (?1, '{}', ?2, ?3, ?4)",
                    params![pfx, ts, ct, asn],
                )
                .unwrap();
            }
            // Insert 60 flap events for ASN 100 in last 5m (rate = 60/300 = 0.2/s) and 10 for ASN 0 (should be ignored)
            for i in 0..60 {
                tx.execute(
                    "INSERT INTO events (prefix, asn, event_type, ts) VALUES ('10.0.2.0/24', 100, 6, ?1)",
                    params![now - i],
                )
                .unwrap();
            }
            for i in 0..10 {
                tx.execute(
                    "INSERT INTO events (prefix, asn, event_type, ts) VALUES ('10.0.0.0/24', 0, 6, ?1)",
                    params![now - i],
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }

        let expired = db.expire_stale_classifications(now);
        assert_eq!(expired, 3); // stale flap, stale outage, legacy type 12

        let by_class = db.get_classification_stats();
        assert_eq!(
            by_class
                .get(&ClassificationType::Flap)
                .map(|s| s.total_prefixes),
            Some(1)
        );
        assert_eq!(
            by_class
                .get(&ClassificationType::Outage)
                .map(|s| s.total_prefixes),
            Some(1)
        );

        let top = db.get_top_stats();
        assert_eq!(top.flappiest_networks.len(), 1);
        assert_eq!(top.flappiest_networks[0].asn, 100);
        assert_eq!(top.flappiest_networks[0].flap_count, 60);
        assert!((top.flappiest_networks[0].event_rate - 0.2).abs() < 0.01);
        assert_eq!(top.flappiest_networks[0].flapping_since, now - 59);
        assert!(top.flappiest_networks[0].leader_since > 0);
    }

    #[tokio::test]
    async fn test_flap_and_leader_streaks() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let path = dir.path().join("streaks.db");
        let db = Db::new(path.to_str().unwrap(), None);

        let t0: i64 = 1_700_000_000;
        // Batch 1: ASN 100 starts flapping at t0 (10 flaps), ASN 200 starts at t0 + 100 (6 flaps)
        let mut batch1 = Vec::new();
        for i in 0..10 {
            batch1.push(DbWriteOp::RecordEvent {
                prefix: "10.1.0.0/24".to_string(),
                asn: 100,
                event_type: 6,
                ts: t0 + i * 60,
            });
        }
        for i in 0..6 {
            batch1.push(DbWriteOp::RecordEvent {
                prefix: "10.2.0.0/24".to_string(),
                asn: 200,
                event_type: 6,
                ts: t0 + 100 + i * 60,
            });
        }
        Db::flush_buffer(&db.get_pool(), None, batch1);

        let s1 = db.get_top_stats_at(t0 + 600);
        assert_eq!(s1.flappiest_networks.len(), 2);
        assert_eq!(s1.flappiest_networks[0].asn, 100);
        assert_eq!(s1.flappiest_networks[0].flapping_since, t0);
        assert_eq!(s1.flappiest_networks[0].leader_since, t0 + 600);
        assert_eq!(s1.flappiest_networks[1].asn, 200);
        assert_eq!(s1.flappiest_networks[1].flapping_since, t0 + 100);
        assert_eq!(s1.flappiest_networks[1].leader_since, 0);

        // Batch 2: 20 minutes later (within 30m gap), ASN 100 keeps flapping -> streak preserved
        // ASN 200 stays quiet for > 30m -> flapping_since becomes 0 while quiet
        let t1 = t0 + 1800;
        Db::flush_buffer(
            &db.get_pool(),
            None,
            vec![DbWriteOp::RecordEvent {
                prefix: "10.1.0.0/24".to_string(),
                asn: 100,
                event_type: 6,
                ts: t1,
            }],
        );

        let s2 = db.get_top_stats_at(t0 + 2300);
        assert_eq!(s2.flappiest_networks[0].asn, 100);
        assert_eq!(s2.flappiest_networks[0].flapping_since, t0);
        assert_eq!(s2.flappiest_networks[0].leader_since, t0 + 600);
        assert_eq!(s2.flappiest_networks[1].asn, 200);
        assert_eq!(s2.flappiest_networks[1].flapping_since, 0);

        // Batch 3: ASN 200 resumes flapping after > 30m gap and overtakes #1
        let t2 = t0 + 3600;
        let mut batch3 = Vec::new();
        for i in 0..20 {
            batch3.push(DbWriteOp::RecordEvent {
                prefix: "10.2.0.0/24".to_string(),
                asn: 200,
                event_type: 6,
                ts: t2 + i * 10,
            });
        }
        Db::flush_buffer(&db.get_pool(), None, batch3);

        let s3 = db.get_top_stats_at(t2 + 250);
        assert_eq!(s3.flappiest_networks[0].asn, 200);
        assert_eq!(s3.flappiest_networks[0].flapping_since, t2);
        assert_eq!(s3.flappiest_networks[0].leader_since, t2 + 250);
        assert_eq!(s3.flappiest_networks[1].asn, 100);
        assert_eq!(s3.flappiest_networks[1].leader_since, 0);
    }

    #[tokio::test]
    async fn test_activity_history_record_and_merge() {
        use crate::livemap_proto::{Classification as ProtoClass, CloudflareOutage};
        use tempfile::tempdir;

        let dir = tempdir().unwrap();
        let path = dir.path().join("history.db");
        let db = Db::new(path.to_str().unwrap(), None);

        let make_frame = |ts: i64, count: u32, outage_id: &str| ActivityFrame {
            timestamp: ts,
            window_seconds: 60,
            events: vec![AggregatedEvent {
                geo: MessageField::some(ProtoGeoData {
                    lat: 40.5,
                    lon: -74.0,
                    ..Default::default()
                }),
                classification: ProtoClass::Discovery.into(),
                count,
                ..Default::default()
            }],
            alerts: Vec::new(),
            cloudflare_outages: vec![CloudflareOutage {
                id: outage_id.to_string(),
                ongoing: true,
                ..Default::default()
            }],
            ..Default::default()
        };

        // Two frames in the same 5-minute bucket (t=300, t=360) and one in the next (t=600)
        db.record_activity_frame(&make_frame(300, 15, "cf-1"));
        db.record_activity_frame(&make_frame(360, 25, "cf-1"));
        db.record_activity_frame(&make_frame(600, 10, "cf-2"));

        // 1-minute resolution returns all 3 frames
        let raw = db.get_activity_history(0, 1000, 60);
        assert_eq!(raw.len(), 3);

        // 2-minute bucket (default) merges t=300+360 into a full 120s bucket and marks t=600 as partial 60s
        let merged_2m = db.get_activity_history(0, 1000, 120);
        assert_eq!(merged_2m.len(), 3);
        assert_eq!(merged_2m[0].window_seconds, 60);
        assert_eq!(merged_2m[1].window_seconds, 60);

        // Consecutive 1m frames inside the same 2-minute bucket (t=240, t=300 -> bid=2) merge cleanly
        db.record_activity_frame(&make_frame(240, 12, "cf-1"));
        let merged_2m_full = db.get_activity_history(0, 1000, 120);
        assert_eq!(merged_2m_full[0].events[0].count, 27);
        assert_eq!(merged_2m_full[0].window_seconds, 120);

        // 5-minute bucket merges t=300+360 -> count 40, dedups cf-1, and keeps t=600 separate
        let merged = db.get_activity_history(300, 1000, 300);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].events[0].count, 40);
        assert_eq!(merged[0].window_seconds, 120);
        assert_eq!(merged[0].cloudflare_outages.len(), 1);
        assert_eq!(merged[1].events[0].count, 10);
        assert_eq!(merged[1].window_seconds, 60);
    }
}
