use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc};

const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;
const CHUNK_FRAMES: usize = 960; // 20ms chunks at 48kHz for low-latency crossfade response
const CHUNK_SAMPLES: usize = CHUNK_FRAMES * CHANNELS;
const MIN_CROSSFADE_MS: u32 = 500;
const DEFAULT_CROSSFADE_MS: u32 = 3500;
const MAX_CROSSFADE_MS: u32 = 12_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct TrackMeta {
    pub id: String,
    pub title: String,
    pub genre: String,
    pub style: String,
    pub bpm: u32,
    pub duration_sec: u32,
    pub file_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioSnapshot {
    pub playing: bool,
    pub volume: f32,
    pub shuffle: bool,
    pub crossfade_ms: u32,
    pub current_index: usize,
    pub next_index: usize,
    pub position_sec: u32,
    pub playlist: Vec<TrackMeta>,
    /// Live mixed PCM output level in dBFS (smoothed RMS; -96.0 when silent/paused).
    pub level_db: f32,
    /// Monotonic counter incremented on every track change or explicit restart so the
    /// two-deck PCM crossfader always triggers a smooth transition.
    #[serde(skip)]
    pub track_epoch: u64,
}

impl AudioSnapshot {
    pub fn current_track(&self) -> Option<TrackMeta> {
        self.playlist.get(self.current_index).cloned()
    }

    #[allow(dead_code)]
    pub fn next_track(&self) -> Option<TrackMeta> {
        self.playlist.get(self.next_index).cloned()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum AudioCtrl {
    Play,
    Pause,
    Toggle,
    Next,
    Prev,
    SetVolume(f32),
    ToggleShuffle,
    SelectTrack(String),
    SetCrossfadeMs(u32),
    NaturalEnd(u64),
}

pub struct AudioEngine {
    state: Arc<RwLock<AudioSnapshot>>,
    ctrl_tx: mpsc::Sender<AudioCtrl>,
    track_changed_tx: broadcast::Sender<TrackMeta>,
    pcm_fifo_path: PathBuf,
}

/// Deterministic-free Fisher-Yates shuffle bag ensuring every track plays once per cycle
/// and never repeats back-to-back across cycle boundaries.
struct ShuffleBag {
    queue: VecDeque<usize>,
    history: Vec<usize>,
    rng_state: u64,
}

impl ShuffleBag {
    fn new(len: usize, seed: u64) -> Self {
        let mut bag = Self {
            queue: VecDeque::new(),
            history: Vec::with_capacity(32),
            rng_state: seed.max(1),
        };
        bag.refill(len, None);
        bag
    }

    fn next_u64(&mut self) -> u64 {
        // SplitMix64 step
        self.rng_state = self.rng_state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.rng_state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn refill(&mut self, len: usize, avoid_first: Option<usize>) {
        self.queue.clear();
        if len == 0 {
            return;
        }
        let mut items: Vec<usize> = (0..len).collect();
        for i in (1..items.len()).rev() {
            let j = (self.next_u64() as usize) % (i + 1);
            items.swap(i, j);
        }
        if len > 1
            && let Some(avoid) = avoid_first
            && items[0] == avoid
        {
            let swap_idx = 1 + ((self.next_u64() as usize) % (len - 1));
            items.swap(0, swap_idx);
        }
        self.queue.extend(items);
    }

    fn pop_next(&mut self, len: usize, current: Option<usize>) -> usize {
        if len <= 1 {
            return 0;
        }
        if self.queue.is_empty() {
            self.refill(len, current);
        }
        let mut candidate = self.queue.pop_front().unwrap_or(0);
        if Some(candidate) == current {
            if self.queue.is_empty() {
                self.refill(len, current);
            }
            candidate = self.queue.pop_front().unwrap_or((candidate + 1) % len);
        }
        candidate % len
    }

    fn remove_index(&mut self, idx: usize) {
        if let Some(pos) = self.queue.iter().position(|&x| x == idx) {
            self.queue.remove(pos);
        }
    }

    fn push_history(&mut self, idx: usize) {
        if self.history.last().copied() != Some(idx) {
            self.history.push(idx);
            if self.history.len() > 32 {
                self.history.remove(0);
            }
        }
    }

    fn pop_history(&mut self) -> Option<usize> {
        self.history.pop()
    }
}

fn fresh_entropy_seed() -> u64 {
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x517c_c1b7_2722_0a95);
    let pid = std::process::id() as u64;
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    nanos ^ pid.rotate_left(17) ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15)
}

impl AudioEngine {
    pub fn new(music_dir: &Path, csd_dir: &Path, fifo_path: PathBuf) -> Self {
        let playlist = scan_music_library(music_dir, csd_dir);
        let len = playlist.len();
        let mut bag = ShuffleBag::new(len, fresh_entropy_seed());
        let current_index = if len > 0 { bag.pop_next(len, None) } else { 0 };
        let next_index = if len > 1 {
            bag.pop_next(len, Some(current_index))
        } else {
            0
        };
        let initial = AudioSnapshot {
            playing: true,
            volume: 0.85,
            shuffle: true,
            crossfade_ms: DEFAULT_CROSSFADE_MS,
            current_index,
            next_index,
            position_sec: 0,
            playlist,
            level_db: -96.0,
            track_epoch: 1,
        };
        let state = Arc::new(RwLock::new(initial));
        let (ctrl_tx, ctrl_rx) = mpsc::channel(64);
        let (track_changed_tx, _) = broadcast::channel(32);

        let engine = Self {
            state: state.clone(),
            ctrl_tx: ctrl_tx.clone(),
            track_changed_tx: track_changed_tx.clone(),
            pcm_fifo_path: fifo_path.clone(),
        };

        tokio::spawn(run_audio_mixer(
            state,
            bag,
            ctrl_tx,
            ctrl_rx,
            track_changed_tx,
            fifo_path,
            music_dir.to_path_buf(),
            csd_dir.to_path_buf(),
        ));
        engine
    }

    #[allow(dead_code)]
    pub fn new_remote(streamer_url: String, fifo_path: PathBuf) -> Self {
        let initial = AudioSnapshot {
            playing: true,
            volume: 0.85,
            shuffle: true,
            crossfade_ms: DEFAULT_CROSSFADE_MS,
            current_index: 0,
            next_index: 0,
            position_sec: 0,
            playlist: Vec::new(),
            level_db: -96.0,
            track_epoch: 0,
        };
        let state = Arc::new(RwLock::new(initial));
        let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<AudioCtrl>(64);
        let (track_changed_tx, _) = broadcast::channel(32);

        let st_bg = state.clone();
        let tx_bg = track_changed_tx.clone();
        let base = streamer_url.trim_end_matches('/').to_string();
        tokio::spawn(async move {
            let http = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            let mut last_track_id = String::new();
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            let apply_remote = |snap: AudioSnapshot,
                                st: &Arc<RwLock<AudioSnapshot>>,
                                tx: &broadcast::Sender<TrackMeta>,
                                last_id: &mut String| {
                if let Some(cur) = snap.current_track()
                    && cur.id != *last_id
                {
                    *last_id = cur.id.clone();
                    let _ = tx.send(cur);
                }
                *st.write() = snap;
            };

            loop {
                tokio::select! {
                    _ = ticker.tick() => {
                        if let Ok(resp) = http.get(format!("{base}/audio")).send().await
                            && resp.status().is_success()
                            && let Ok(snap) = resp.json::<AudioSnapshot>().await
                        {
                            apply_remote(snap, &st_bg, &tx_bg, &mut last_track_id);
                        }
                    }
                    Some(cmd) = ctrl_rx.recv() => {
                        if let Ok(resp) = http
                            .post(format!("{base}/audio/control"))
                            .json(&cmd)
                            .send()
                            .await
                            && resp.status().is_success()
                            && let Ok(snap) = resp.json::<AudioSnapshot>().await
                        {
                            apply_remote(snap, &st_bg, &tx_bg, &mut last_track_id);
                        }
                    }
                }
            }
        });

        Self {
            state,
            ctrl_tx,
            track_changed_tx,
            pcm_fifo_path: fifo_path,
        }
    }

    pub fn snapshot(&self) -> AudioSnapshot {
        self.state.read().clone()
    }

    #[allow(dead_code)]
    pub fn fifo_path(&self) -> &Path {
        &self.pcm_fifo_path
    }

    #[allow(dead_code)]
    pub fn subscribe_track_changes(&self) -> broadcast::Receiver<TrackMeta> {
        self.track_changed_tx.subscribe()
    }

    pub async fn send(&self, cmd: AudioCtrl) {
        let _ = self.ctrl_tx.send(cmd).await;
    }
}

/// Probes exact track duration in seconds via `ffprobe`, falling back to a 192 kbps file-size estimate.
fn probe_duration_sec(path: &Path) -> u32 {
    if let Ok(out) = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        && out.status.success()
        && let Ok(secs) = String::from_utf8_lossy(&out.stdout).trim().parse::<f64>()
        && secs.is_finite()
        && secs >= 1.0
    {
        return secs.round() as u32;
    }

    std::fs::metadata(path)
        .map(|m| ((m.len() as f64) * 8.0 / 192_000.0).round() as u32)
        .unwrap_or(240)
        .max(30)
}

/// Scans `music/out/*.mp3` and enriches metadata from `music/tracks/*.csd` `; @meta` comments.
pub fn scan_music_library(music_dir: &Path, csd_dir: &Path) -> Vec<TrackMeta> {
    let mut csd_meta: HashMap<String, (String, String, String, u32)> = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(csd_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with('.'))
            {
                continue;
            }
            if p.extension().and_then(|e| e.to_str()) != Some("csd") {
                continue;
            }
            let slug = p
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            if let Ok(text) = std::fs::read_to_string(&p) {
                let mut title = slug.replace('_', " ");
                let mut genre = "Electronic / Ambient".to_string();
                let mut style = "electronic".to_string();
                let mut bpm = 120u32;
                for line in text.lines() {
                    if line.contains("<CsScore>") {
                        break;
                    }
                    if let Some(rest) = line.trim().strip_prefix("; @meta ")
                        && let Some((k, v)) = rest.split_once(':')
                    {
                        let val = v.trim();
                        match k.trim().to_ascii_lowercase().as_str() {
                            "title" => title = val.to_string(),
                            "genre" => genre = val.to_string(),
                            "style" => style = val.to_string(),
                            "bpm" => bpm = val.parse().unwrap_or(120),
                            _ => {}
                        }
                    }
                }
                csd_meta.insert(slug, (title, genre, style, bpm));
            }
        }
    }

    let mut tracks = Vec::new();
    if let Ok(entries) = std::fs::read_dir(music_dir) {
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                !p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with('.'))
                    && matches!(
                        p.extension()
                            .and_then(|e| e.to_str())
                            .map(|s| s.to_ascii_lowercase())
                            .as_deref(),
                        Some("mp3" | "wav" | "flac" | "ogg")
                    )
            })
            .collect();
        files.sort();
        for p in files {
            let slug = p
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let (title, genre, style, bpm) = csd_meta.get(&slug).cloned().unwrap_or_else(|| {
                (
                    slug.replace('_', " "),
                    "Electronic / Ambient".to_string(),
                    "electronic".to_string(),
                    120,
                )
            });
            let duration_sec = probe_duration_sec(&p);
            tracks.push(TrackMeta {
                id: slug,
                title,
                genre,
                style,
                bpm,
                duration_sec,
                file_path: p.to_string_lossy().to_string(),
            });
        }
    }
    tracks
}

/// Cheap directory fingerprint of `.mp3` files in `music_dir` and `.csd` files in `csd_dir`
/// so the background watcher only invokes `scan_music_library` when files change.
fn music_library_fingerprint(music_dir: &Path, csd_dir: &Path) -> Vec<(String, u64, u64)> {
    let mut fp = Vec::new();
    for (dir, ext, prefix) in [(music_dir, "mp3", "m:"), (csd_dir, "csd", "c:")] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some(ext) {
                    continue;
                }
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string();
                let (len, mtime) = entry
                    .metadata()
                    .map(|m| {
                        let secs = m
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs())
                            .unwrap_or(0);
                        (m.len(), secs)
                    })
                    .unwrap_or((0, 0));
                fp.push((format!("{prefix}{name}"), len, mtime));
            }
        }
    }
    fp.sort();
    fp
}

/// Reconciles a freshly scanned playlist with the live `AudioSnapshot` and `ShuffleBag`.
/// Preserves the currently playing track (without interrupting playback or bumping `track_epoch`)
/// whenever its `id` still exists in the new playlist.
fn reconcile_playlist(
    st: &mut AudioSnapshot,
    bag: &mut ShuffleBag,
    new_playlist: Vec<TrackMeta>,
) -> Option<TrackMeta> {
    if st.playlist == new_playlist {
        return None;
    }
    let old_len = st.playlist.len();
    let cur_id = st.current_track().map(|t| t.id);
    let next_id = st.next_track().map(|t| t.id);

    st.playlist = new_playlist;
    let new_len = st.playlist.len();
    log::info!("[Audio] Music library reloaded ({old_len} -> {new_len} tracks)");

    if new_len == 0 {
        st.current_index = 0;
        st.next_index = 0;
        bag.queue.clear();
        bag.history.clear();
        return None;
    }

    let mut track_changed = false;
    if let Some(id) = cur_id
        && let Some(idx) = st.playlist.iter().position(|t| t.id == id)
    {
        st.current_index = idx;
    } else {
        st.current_index = 0;
        st.position_sec = 0;
        st.track_epoch = st.track_epoch.wrapping_add(1);
        track_changed = true;
    }

    bag.history.clear();
    bag.refill(new_len, Some(st.current_index));

    if let Some(nid) = next_id
        && let Some(nidx) = st.playlist.iter().position(|t| t.id == nid)
        && nidx != st.current_index
    {
        st.next_index = nidx;
        bag.remove_index(nidx);
    } else {
        st.next_index = bag.pop_next(new_len, Some(st.current_index));
    }

    if track_changed {
        st.current_track()
    } else {
        None
    }
}

/// Real-time audio playlist coordinator with always-on Fisher-Yates shuffling and true
/// two-deck equal-power crossfade PCM mixing (on both automatic and manual track switches).
#[allow(clippy::too_many_arguments)]
async fn run_audio_mixer(
    state: Arc<RwLock<AudioSnapshot>>,
    mut bag: ShuffleBag,
    ctrl_tx: mpsc::Sender<AudioCtrl>,
    mut ctrl_rx: mpsc::Receiver<AudioCtrl>,
    track_changed_tx: broadcast::Sender<TrackMeta>,
    fifo_path: PathBuf,
    music_dir: PathBuf,
    csd_dir: PathBuf,
) {
    #[cfg(unix)]
    {
        if !fifo_path.exists() {
            if let Some(parent) = fifo_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::process::Command::new("mkfifo")
                .arg(&fifo_path)
                .status();
        }
    }

    if let Some(first) = state.read().current_track() {
        let _ = track_changed_tx.send(first);
    }

    let pcm_state = state.clone();
    let pcm_fifo = fifo_path.clone();
    let pcm_ctrl_tx = ctrl_tx;
    let pcm_active = Arc::new(AtomicBool::new(false));
    let pcm_active_writer = pcm_active.clone();
    tokio::spawn(async move {
        run_pcm_crossfade_writer(pcm_state, pcm_fifo, pcm_ctrl_tx, pcm_active_writer).await;
    });

    let mut tick = tokio::time::interval(std::time::Duration::from_secs(1));
    let mut rescan_tick = tokio::time::interval(std::time::Duration::from_secs(15));
    rescan_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    rescan_tick.tick().await; // skip immediate first tick (just scanned at startup)
    let mut last_fp = music_library_fingerprint(&music_dir, &csd_dir);

    loop {
        tokio::select! {
            _ = tick.tick() => {
                // When the PCM writer is attached to the FIFO, it owns sample-accurate
                // `position_sec` and natural crossfade triggers so decoder buffer lead never
                // races the wall clock. Only use the 1Hz timer when idle (no active stream).
                if pcm_active.load(Ordering::Relaxed) {
                    continue;
                }
                let changed = {
                    let mut st = state.write();
                    if st.playing && !st.playlist.is_empty() {
                        let dur = st.playlist[st.current_index].duration_sec.max(1);
                        st.position_sec += 1;
                        let fade_lead = ((st.crossfade_ms as f32) / 1000.0).ceil() as u32;
                        let trigger_at = if dur > fade_lead + 4 {
                            dur - fade_lead
                        } else {
                            dur
                        };
                        if st.position_sec >= trigger_at {
                            advance_shuffled_next(&mut st, &mut bag);
                            st.current_track()
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some(track) = changed {
                    let _ = track_changed_tx.send(track);
                }
            }
            Some(cmd) = ctrl_rx.recv() => {
                let changed = {
                    let mut st = state.write();
                    apply_audio_ctrl(&mut st, &mut bag, cmd)
                };
                if let Some(track) = changed {
                    let _ = track_changed_tx.send(track);
                }
            }
            _ = rescan_tick.tick() => {
                let m_dir = music_dir.clone();
                let c_dir = csd_dir.clone();
                let prev_fp = last_fp.clone();
                let res = tokio::task::spawn_blocking(move || {
                    let fp = music_library_fingerprint(&m_dir, &c_dir);
                    if fp == prev_fp {
                        None
                    } else {
                        Some((fp, scan_music_library(&m_dir, &c_dir)))
                    }
                })
                .await;
                if let Ok(Some((new_fp, new_playlist))) = res {
                    last_fp = new_fp;
                    let changed = {
                        let mut st = state.write();
                        reconcile_playlist(&mut st, &mut bag, new_playlist)
                    };
                    if let Some(track) = changed {
                        let _ = track_changed_tx.send(track);
                    }
                }
            }
        }
    }
}

fn apply_audio_ctrl(
    st: &mut AudioSnapshot,
    bag: &mut ShuffleBag,
    cmd: AudioCtrl,
) -> Option<TrackMeta> {
    st.shuffle = true;
    match cmd {
        AudioCtrl::Play => {
            st.playing = true;
            None
        }
        AudioCtrl::Pause => {
            st.playing = false;
            None
        }
        AudioCtrl::Toggle => {
            st.playing = !st.playing;
            None
        }
        AudioCtrl::Next => {
            advance_shuffled_next(st, bag);
            st.current_track()
        }
        AudioCtrl::Prev => {
            let len = st.playlist.len();
            if len == 0 {
                return None;
            }
            if st.position_sec > 4 {
                st.position_sec = 0;
                st.track_epoch = st.track_epoch.wrapping_add(1);
                return st.current_track();
            }
            let target = bag
                .pop_history()
                .filter(|&i| i < len && i != st.current_index)
                .unwrap_or_else(|| bag.pop_next(len, Some(st.current_index)));
            st.current_index = target;
            st.position_sec = 0;
            st.track_epoch = st.track_epoch.wrapping_add(1);
            if len > 1 && st.next_index == st.current_index {
                st.next_index = bag.pop_next(len, Some(st.current_index));
            }
            st.current_track()
        }
        AudioCtrl::SetVolume(v) => {
            st.volume = v.clamp(0.0, 1.5);
            None
        }
        AudioCtrl::ToggleShuffle => {
            // Shuffle is always enabled; clicking reshuffles the upcoming track.
            st.shuffle = true;
            let len = st.playlist.len();
            if len > 1 {
                bag.refill(len, Some(st.current_index));
                st.next_index = bag.pop_next(len, Some(st.current_index));
            }
            None
        }
        AudioCtrl::SelectTrack(id) => {
            let len = st.playlist.len();
            if let Some(pos) = st.playlist.iter().position(|t| t.id == id) {
                if pos != st.current_index && st.current_index < len {
                    bag.push_history(st.current_index);
                }
                bag.remove_index(pos);
                st.current_index = pos;
                st.position_sec = 0;
                st.playing = true;
                st.track_epoch = st.track_epoch.wrapping_add(1);
                if len > 1 && st.next_index == pos {
                    st.next_index = bag.pop_next(len, Some(pos));
                }
                st.current_track()
            } else {
                None
            }
        }
        AudioCtrl::SetCrossfadeMs(ms) => {
            st.crossfade_ms = ms.clamp(MIN_CROSSFADE_MS, MAX_CROSSFADE_MS);
            None
        }
        AudioCtrl::NaturalEnd(epoch) => {
            if st.track_epoch == epoch && !st.playlist.is_empty() {
                advance_shuffled_next(st, bag);
                st.current_track()
            } else {
                None
            }
        }
    }
}

fn advance_shuffled_next(st: &mut AudioSnapshot, bag: &mut ShuffleBag) {
    let len = st.playlist.len();
    if len == 0 {
        return;
    }
    st.shuffle = true;
    bag.push_history(st.current_index);
    let next = if len > 1 && st.next_index < len && st.next_index != st.current_index {
        st.next_index
    } else {
        bag.pop_next(len, Some(st.current_index))
    };
    bag.remove_index(next);
    st.current_index = next;
    st.next_index = if len > 1 {
        bag.pop_next(len, Some(next))
    } else {
        0
    };
    st.position_sec = 0;
    st.track_epoch = st.track_epoch.wrapping_add(1);
}

struct CrossfadeState {
    frame: usize,
    total_frames: usize,
    outgoing_start_gain: f32,
}

impl CrossfadeState {
    fn inactive() -> Self {
        Self {
            frame: 0,
            total_frames: 0,
            outgoing_start_gain: 1.0,
        }
    }

    fn is_active(&self) -> bool {
        self.total_frames > 0 && self.frame < self.total_frames
    }

    fn current_incoming_gain(&self) -> f32 {
        if self.is_active() {
            let t = self.frame as f32 / self.total_frames as f32;
            (t * std::f32::consts::FRAC_PI_2).sin()
        } else {
            1.0
        }
    }

    fn start(&mut self, crossfade_ms: u32, outgoing_start_gain: f32) {
        let frames = ((crossfade_ms as usize) * SAMPLE_RATE) / 1000;
        self.frame = 0;
        self.total_frames = frames;
        self.outgoing_start_gain = outgoing_start_gain.clamp(0.0, 1.0);
    }
}

/// Mixes one stereo chunk of incoming and outgoing f32 PCM samples using an equal-power
/// sin/cos crossfade curve and converts to interleaved s16le bytes.
fn mix_crossfade_chunk(
    incoming: &[f32],
    outgoing: Option<&[f32]>,
    fade: &mut CrossfadeState,
    volume: f32,
) -> Vec<u8> {
    let frames = incoming.len() / CHANNELS;
    let mut out_s16 = Vec::with_capacity(frames * CHANNELS * 2);
    for f in 0..frames {
        let l = f * CHANNELS;
        let r = l + 1;
        let in_l = incoming[l];
        let in_r = incoming[r];
        let (mix_l, mix_r) = if fade.is_active() {
            let t = fade.frame as f32 / fade.total_frames as f32;
            let gain_in = (t * std::f32::consts::FRAC_PI_2).sin();
            let gain_out = fade.outgoing_start_gain * (t * std::f32::consts::FRAC_PI_2).cos();
            fade.frame += 1;
            if let Some(old) = outgoing {
                let old_l = old.get(l).copied().unwrap_or(0.0);
                let old_r = old.get(r).copied().unwrap_or(0.0);
                (
                    in_l * gain_in + old_l * gain_out,
                    in_r * gain_in + old_r * gain_out,
                )
            } else {
                (in_l * gain_in, in_r * gain_in)
            }
        } else {
            (in_l, in_r)
        };
        let sl = ((mix_l * volume).clamp(-1.0, 1.0) * 32767.0) as i16;
        let sr = ((mix_r * volume).clamp(-1.0, 1.0) * 32767.0) as i16;
        out_s16.extend_from_slice(&sl.to_le_bytes());
        out_s16.extend_from_slice(&sr.to_le_bytes());
    }
    out_s16
}

/// Reads up to `CHUNK_SAMPLES` f32le samples from an FFmpeg PCM decoder stdout.
/// Returns `(samples, eof)` where partial final chunks are zero-padded so the crossfade
/// finishes cleanly without abrupt clicks.
async fn read_pcm_chunk(proc: &mut tokio::process::Child) -> (Vec<f32>, bool) {
    let mut raw = vec![0u8; CHUNK_SAMPLES * 4];
    let mut filled = 0usize;
    let mut eof = false;
    if let Some(stdout) = proc.stdout.as_mut() {
        while filled < raw.len() {
            match stdout.read(&mut raw[filled..]).await {
                Ok(0) | Err(_) => {
                    eof = true;
                    break;
                }
                Ok(n) => filled += n,
            }
        }
    } else {
        eof = true;
    }

    let complete_samples = filled / 4;
    let mut samples = vec![0.0f32; CHUNK_SAMPLES];
    for (i, dst) in samples.iter_mut().take(complete_samples).enumerate() {
        let b = i * 4;
        *dst = f32::from_le_bytes([raw[b], raw[b + 1], raw[b + 2], raw[b + 3]]);
    }
    (samples, eof && complete_samples == 0)
}

async fn stop_decoder(slot: &mut Option<tokio::process::Child>) {
    if let Some(mut child) = slot.take() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
}

fn compute_s16_rms_dbfs(pcm_s16le: &[u8]) -> f32 {
    if pcm_s16le.len() < 2 {
        return -96.0;
    }
    let mut sum_sq: f64 = 0.0;
    let mut count: usize = 0;
    for chunk in pcm_s16le.as_chunks::<2>().0 {
        let s = i16::from_le_bytes(*chunk) as f64 / 32768.0;
        sum_sq += s * s;
        count += 1;
    }
    if count == 0 {
        return -96.0;
    }
    let rms = (sum_sq / count as f64).sqrt();
    if rms <= 1e-5 {
        -96.0
    } else {
        (20.0 * rms.log10()).clamp(-96.0, 0.0) as f32
    }
}

/// Continuously mixes decoded 48kHz stereo s16le PCM with true two-deck equal-power
/// crossfading into `fifo_path` whenever a downstream pipeline opens the FIFO for reading.
async fn run_pcm_crossfade_writer(
    state: Arc<RwLock<AudioSnapshot>>,
    fifo_path: PathBuf,
    ctrl_tx: mpsc::Sender<AudioCtrl>,
    pcm_active: Arc<AtomicBool>,
) {
    loop {
        pcm_active.store(false, Ordering::Relaxed);
        // Opening a FIFO for write blocks until a streaming pipeline opens the read end.
        let Ok(mut out) = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&fifo_path)
            .await
        else {
            state.write().level_db = -96.0;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            continue;
        };

        pcm_active.store(true, Ordering::Relaxed);
        let mut active_epoch: u64 = 0;
        let mut active_frames_decoded: u64 = 0;
        let mut last_reported_sec: u32 = u32::MAX;
        let mut natural_fade_sent_epoch: u64 = 0;
        let mut active_proc: Option<tokio::process::Child> = None;
        let mut fading_proc: Option<tokio::process::Child> = None;
        let mut fade = CrossfadeState::inactive();
        let mut smoothed_db: f32 = -96.0;

        loop {
            let (playing, volume, crossfade_ms, track_epoch, track) = {
                let st = state.read();
                (
                    st.playing,
                    st.volume,
                    st.crossfade_ms,
                    st.track_epoch,
                    st.current_track(),
                )
            };

            let Some(track) = track else {
                smoothed_db = -96.0;
                state.write().level_db = -96.0;
                let silence = vec![0u8; CHUNK_SAMPLES * 2];
                if out.write_all(&silence).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                continue;
            };

            if track_epoch != active_epoch {
                let had_active = active_proc.is_some();
                let start_gain = fade.current_incoming_gain();
                stop_decoder(&mut fading_proc).await;

                if had_active && crossfade_ms > 0 {
                    // Move the currently playing deck into the outgoing fade deck instead of
                    // killing it, so manual switches and natural transitions both crossfade smoothly.
                    fading_proc = active_proc.take();
                    fade.start(crossfade_ms, start_gain);
                    log::info!(
                        "[Audio] Crossfading ({crossfade_ms}ms) -> '{}'",
                        track.title
                    );
                } else {
                    stop_decoder(&mut active_proc).await;
                    fade = CrossfadeState::inactive();
                }

                active_epoch = track_epoch;
                active_frames_decoded = 0;
                last_reported_sec = 0;
                active_proc = spawn_pcm_decoder(&track.file_path);
            }

            if !playing {
                let silence = vec![0u8; CHUNK_SAMPLES * 2];
                if out.write_all(&silence).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                continue;
            }

            let incoming = if let Some(proc) = active_proc.as_mut() {
                let (buf, empty_eof) = read_pcm_chunk(proc).await;
                if empty_eof {
                    stop_decoder(&mut active_proc).await;
                    if natural_fade_sent_epoch != active_epoch {
                        natural_fade_sent_epoch = active_epoch;
                        let _ = ctrl_tx.try_send(AudioCtrl::NaturalEnd(active_epoch));
                    }
                    // Emit silence for one 20ms slice while mixer advances to next shuffled track
                    vec![0.0f32; CHUNK_SAMPLES]
                } else {
                    active_frames_decoded += CHUNK_FRAMES as u64;
                    let decoded_sec = (active_frames_decoded / SAMPLE_RATE as u64) as u32;
                    if decoded_sec != last_reported_sec {
                        last_reported_sec = decoded_sec;
                        let mut st = state.write();
                        if st.track_epoch == active_epoch {
                            st.position_sec = decoded_sec;
                        }
                    }
                    // Sample-accurate natural crossfade trigger: advance `crossfade_ms + 1s`
                    // before the end of the track while `active_proc` still has real audio to fade out.
                    let dur_frames = (track.duration_sec.max(1) as u64) * (SAMPLE_RATE as u64);
                    let fade_lead_frames =
                        ((crossfade_ms as u64) * (SAMPLE_RATE as u64)) / 1000 + SAMPLE_RATE as u64;
                    if dur_frames > fade_lead_frames + (SAMPLE_RATE as u64 * 4)
                        && active_frames_decoded >= dur_frames - fade_lead_frames
                        && natural_fade_sent_epoch != active_epoch
                    {
                        natural_fade_sent_epoch = active_epoch;
                        let _ = ctrl_tx.try_send(AudioCtrl::NaturalEnd(active_epoch));
                    }
                    buf
                }
            } else {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                continue;
            };

            let outgoing = if fade.is_active()
                && let Some(old_proc) = fading_proc.as_mut()
            {
                let (buf, empty_eof) = read_pcm_chunk(old_proc).await;
                if empty_eof {
                    stop_decoder(&mut fading_proc).await;
                    None
                } else {
                    Some(buf)
                }
            } else {
                None
            };

            let out_s16 = mix_crossfade_chunk(&incoming, outgoing.as_deref(), &mut fade, volume);
            let chunk_db = compute_s16_rms_dbfs(&out_s16);
            smoothed_db = if smoothed_db <= -95.0 {
                chunk_db
            } else {
                smoothed_db * 0.72 + chunk_db * 0.28
            };
            state.write().level_db = smoothed_db;

            if !fade.is_active() && fading_proc.is_some() {
                stop_decoder(&mut fading_proc).await;
            }

            if out.write_all(&out_s16).await.is_err() {
                break;
            }
        }

        stop_decoder(&mut fading_proc).await;
        stop_decoder(&mut active_proc).await;
    }
}

fn spawn_pcm_decoder(path: &str) -> Option<tokio::process::Child> {
    Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "-ac",
            "2",
            "-ar",
            "48000",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn sample_tracks(n: usize) -> Vec<TrackMeta> {
        (0..n)
            .map(|i| TrackMeta {
                id: format!("track_{i}"),
                title: format!("Track {i}"),
                duration_sec: 180,
                ..Default::default()
            })
            .collect()
    }

    #[test]
    fn shuffle_bag_visits_every_track_without_back_to_back_repeats() {
        let len = 8;
        let mut bag = ShuffleBag::new(len, 12345);
        let mut seen = HashSet::new();
        let mut prev = None;
        for _ in 0..len {
            let idx = bag.pop_next(len, prev);
            assert_ne!(Some(idx), prev);
            seen.insert(idx);
            prev = Some(idx);
        }
        assert_eq!(seen.len(), len);
        // Next cycle must not repeat the last track of the previous cycle
        let first_next = bag.pop_next(len, prev);
        assert_ne!(Some(first_next), prev);
    }

    #[test]
    fn shuffle_stays_enabled_and_manual_select_bumps_epoch() {
        let tracks = sample_tracks(6);
        let mut bag = ShuffleBag::new(tracks.len(), 999);
        let first = bag.pop_next(tracks.len(), None);
        let next = bag.pop_next(tracks.len(), Some(first));
        let mut st = AudioSnapshot {
            playing: true,
            volume: 0.85,
            shuffle: true,
            crossfade_ms: DEFAULT_CROSSFADE_MS,
            current_index: first,
            next_index: next,
            position_sec: 42,
            playlist: tracks,
            level_db: -96.0,
            track_epoch: 1,
        };

        apply_audio_ctrl(&mut st, &mut bag, AudioCtrl::ToggleShuffle);
        assert!(st.shuffle, "shuffle must always remain enabled");

        let target_idx = (first + 2) % st.playlist.len();
        let target_id = st.playlist[target_idx].id.clone();
        let changed = apply_audio_ctrl(&mut st, &mut bag, AudioCtrl::SelectTrack(target_id));
        assert!(changed.is_some());
        assert_eq!(st.current_index, target_idx);
        assert_eq!(st.track_epoch, 2);
        assert_ne!(st.next_index, target_idx);
        assert!(st.shuffle);
    }

    #[test]
    fn equal_power_crossfade_blends_smoothly_and_handles_mid_fade_interrupt() {
        let mut fade = CrossfadeState::inactive();
        // 20ms crossfade = 960 stereo frames
        fade.start(20, 1.0);
        let incoming = vec![1.0f32; CHUNK_SAMPLES];
        let outgoing = vec![0.0f32; CHUNK_SAMPLES];

        // Start of fade: incoming is ~0, outgoing dominates
        let bytes = mix_crossfade_chunk(&incoming, Some(&outgoing), &mut fade, 1.0);
        let first_l = i16::from_le_bytes([bytes[0], bytes[1]]);
        let mid_idx = (CHUNK_FRAMES / 2) * CHANNELS * 2;
        let mid_l = i16::from_le_bytes([bytes[mid_idx], bytes[mid_idx + 1]]);
        let last_idx = (CHUNK_FRAMES - 1) * CHANNELS * 2;
        let last_l = i16::from_le_bytes([bytes[last_idx], bytes[last_idx + 1]]);

        assert_eq!(first_l, 0);
        // At midpoint, sin(pi/4) * 32767 ~= 23170
        assert!((mid_l - 23170).abs() < 150, "mid_l was {mid_l}");
        assert!(last_l > 32600, "last_l was {last_l}");
        assert!(!fade.is_active());

        // Mid-fade interruption preserves current incoming gain as the new outgoing start gain
        fade.start(40, 1.0);
        let _ = mix_crossfade_chunk(&incoming, Some(&outgoing), &mut fade, 1.0);
        let mid_gain = fade.current_incoming_gain();
        assert!((mid_gain - std::f32::consts::FRAC_1_SQRT_2).abs() < 0.02);
    }

    #[test]
    fn reconcile_playlist_preserves_playing_track_across_additions_and_removals() {
        let mk = |id: &str| TrackMeta {
            id: id.to_string(),
            title: id.to_string(),
            genre: "Synthwave".to_string(),
            style: "synthwave".to_string(),
            bpm: 128,
            duration_sec: 180,
            file_path: format!("/tmp/{id}.mp3"),
        };
        let initial = vec![mk("Alpha"), mk("Beta"), mk("Gamma")];
        let mut bag = ShuffleBag::new(initial.len(), 7);
        let mut st = AudioSnapshot {
            playing: true,
            volume: 0.85,
            shuffle: true,
            crossfade_ms: DEFAULT_CROSSFADE_MS,
            current_index: 1, // Beta
            next_index: 2,    // Gamma
            position_sec: 55,
            playlist: initial,
            level_db: -20.0,
            track_epoch: 3,
        };

        // Insert a new track alphabetically before Beta: Beta shifts from index 1 -> 2
        let updated = vec![mk("Alpha"), mk("Aardvark"), mk("Beta"), mk("Gamma")];
        let changed = reconcile_playlist(&mut st, &mut bag, updated);
        assert!(changed.is_none(), "active track should not be interrupted");
        assert_eq!(st.playlist[st.current_index].id, "Beta");
        assert_eq!(st.current_index, 2);
        assert_eq!(st.playlist[st.next_index].id, "Gamma");
        assert_eq!(st.position_sec, 55);
        assert_eq!(st.track_epoch, 3);

        // Removing the currently playing track triggers a clean switch to a valid track
        let removed_active = vec![mk("Alpha"), mk("Gamma")];
        let changed2 = reconcile_playlist(&mut st, &mut bag, removed_active);
        assert!(changed2.is_some());
        assert_eq!(st.current_index, 0);
        assert_eq!(st.position_sec, 0);
        assert_eq!(st.track_epoch, 4);
        assert_ne!(st.next_index, st.current_index);
    }
}
