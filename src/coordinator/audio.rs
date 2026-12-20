use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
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
}

impl AudioSnapshot {
    pub fn current_track(&self) -> Option<TrackMeta> {
        self.playlist.get(self.current_index).cloned()
    }

    pub fn next_track(&self) -> Option<TrackMeta> {
        self.playlist.get(self.next_index).cloned()
    }
}

#[derive(Debug, Clone)]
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
}

pub struct AudioEngine {
    state: Arc<RwLock<AudioSnapshot>>,
    ctrl_tx: mpsc::Sender<AudioCtrl>,
    track_changed_tx: broadcast::Sender<TrackMeta>,
    pcm_fifo_path: PathBuf,
}

impl AudioEngine {
    pub fn new(music_dir: &Path, csd_dir: &Path, fifo_path: PathBuf) -> Self {
        let playlist = scan_music_library(music_dir, csd_dir);
        let next_index = if playlist.len() > 1 { 1 } else { 0 };
        let initial = AudioSnapshot {
            playing: true,
            volume: 0.85,
            shuffle: false,
            crossfade_ms: 3500,
            current_index: 0,
            next_index,
            position_sec: 0,
            playlist,
        };
        let state = Arc::new(RwLock::new(initial));
        let (ctrl_tx, ctrl_rx) = mpsc::channel(64);
        let (track_changed_tx, _) = broadcast::channel(32);

        let engine = Self {
            state: state.clone(),
            ctrl_tx,
            track_changed_tx: track_changed_tx.clone(),
            pcm_fifo_path: fifo_path.clone(),
        };

        tokio::spawn(run_audio_mixer(state, ctrl_rx, track_changed_tx, fifo_path));
        engine
    }

    pub fn snapshot(&self) -> AudioSnapshot {
        self.state.read().clone()
    }

    pub fn fifo_path(&self) -> &Path {
        &self.pcm_fifo_path
    }

    pub fn subscribe_track_changes(&self) -> broadcast::Receiver<TrackMeta> {
        self.track_changed_tx.subscribe()
    }

    pub async fn send(&self, cmd: AudioCtrl) {
        let _ = self.ctrl_tx.send(cmd).await;
    }
}

/// Scans `music/out/*.mp3` and enriches metadata from `music/tracks/*.csd` `; @meta` comments.
pub fn scan_music_library(music_dir: &Path, csd_dir: &Path) -> Vec<TrackMeta> {
    let mut csd_meta: HashMap<String, (String, String, String, u32)> = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(csd_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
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
                matches!(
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
            // Estimate duration from 192 kbps MP3 file size if ffprobe is skipped at boot
            let duration_sec = std::fs::metadata(&p)
                .map(|m| ((m.len() as f64) * 8.0 / 192_000.0).round() as u32)
                .unwrap_or(240)
                .max(30);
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

/// Real-time audio playlist coordinator with equal-power crossfade PCM mixing.
/// Decodes tracks to 48kHz stereo f32le PCM via `ffmpeg` and mixes into a FIFO when active,
/// while keeping track position and title announcements continuously updated even without consumers.
async fn run_audio_mixer(
    state: Arc<RwLock<AudioSnapshot>>,
    mut ctrl_rx: mpsc::Receiver<AudioCtrl>,
    track_changed_tx: broadcast::Sender<TrackMeta>,
    fifo_path: PathBuf,
) {
    // Try creating a POSIX FIFO on Unix for GStreamer/FFmpeg pipeline consumption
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

    // Spawn optional background PCM crossfade feeder for the FIFO
    let pcm_state = state.clone();
    let pcm_fifo = fifo_path.clone();
    tokio::spawn(async move {
        run_pcm_crossfade_writer(pcm_state, pcm_fifo).await;
    });

    let mut tick = tokio::time::interval(std::time::Duration::from_secs(1));
    loop {
        tokio::select! {
            _ = tick.tick() => {
                let changed = {
                    let mut st = state.write();
                    if st.playing && !st.playlist.is_empty() {
                        let dur = st.playlist[st.current_index].duration_sec.max(1);
                        st.position_sec += 1;
                        if st.position_sec >= dur {
                            advance_playlist(&mut st, 1);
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
                            advance_playlist(&mut st, 1);
                            st.current_track()
                        }
                        AudioCtrl::Prev => {
                            if st.position_sec > 4 {
                                st.position_sec = 0;
                                None
                            } else {
                                advance_playlist(&mut st, -1);
                                st.current_track()
                            }
                        }
                        AudioCtrl::SetVolume(v) => {
                            st.volume = v.clamp(0.0, 1.5);
                            None
                        }
                        AudioCtrl::ToggleShuffle => {
                            st.shuffle = !st.shuffle;
                            recompute_next_index(&mut st);
                            None
                        }
                        AudioCtrl::SelectTrack(id) => {
                            if let Some(pos) = st.playlist.iter().position(|t| t.id == id) {
                                st.current_index = pos;
                                st.position_sec = 0;
                                st.playing = true;
                                recompute_next_index(&mut st);
                                st.current_track()
                            } else {
                                None
                            }
                        }
                        AudioCtrl::SetCrossfadeMs(ms) => {
                            st.crossfade_ms = ms.clamp(0, 12_000);
                            None
                        }
                    }
                };
                if let Some(track) = changed {
                    let _ = track_changed_tx.send(track);
                }
            }
        }
    }
}

fn advance_playlist(st: &mut AudioSnapshot, delta: i32) {
    let len = st.playlist.len();
    if len == 0 {
        return;
    }
    if delta > 0 {
        st.current_index = st.next_index % len;
    } else {
        st.current_index = (st.current_index + len - 1) % len;
    }
    st.position_sec = 0;
    recompute_next_index(st);
}

fn recompute_next_index(st: &mut AudioSnapshot) {
    let len = st.playlist.len();
    if len <= 1 {
        st.next_index = 0;
        return;
    }
    if st.shuffle {
        let seed = chrono::Utc::now().timestamp_subsec_nanos() as usize;
        let mut candidate = seed % len;
        if candidate == st.current_index {
            candidate = (candidate + 1) % len;
        }
        st.next_index = candidate;
    } else {
        st.next_index = (st.current_index + 1) % len;
    }
}

/// Continuously mixes decoded 48kHz stereo s16le PCM with equal-power crossfading into `fifo_path`
/// whenever a downstream GStreamer/FFmpeg pipeline opens the FIFO for reading.
async fn run_pcm_crossfade_writer(state: Arc<RwLock<AudioSnapshot>>, fifo_path: PathBuf) {
    const SAMPLE_RATE: usize = 48_000;
    const CHANNELS: usize = 2;
    const CHUNK_FRAMES: usize = 4800; // 100ms chunks
    const CHUNK_SAMPLES: usize = CHUNK_FRAMES * CHANNELS;

    loop {
        // Opening a FIFO for write blocks until a streaming pipeline opens the read end.
        let Ok(mut out) = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&fifo_path)
            .await
        else {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            continue;
        };

        let mut active_id = String::new();
        let mut active_proc: Option<tokio::process::Child> = None;
        let mut prev_tail: Vec<f32> = Vec::new();
        let mut fade_pos: usize = 0;
        let mut fade_total: usize = 0;

        loop {
            let (playing, volume, crossfade_ms, track) = {
                let st = state.read();
                (st.playing, st.volume, st.crossfade_ms, st.current_track())
            };

            let Some(track) = track else {
                let silence = vec![0u8; CHUNK_SAMPLES * 2];
                if out.write_all(&silence).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            };

            if track.id != active_id {
                // Capture fade length for smooth equal-power transition
                fade_total = ((crossfade_ms as usize) * SAMPLE_RATE / 1000) * CHANNELS;
                fade_pos = 0;
                if let Some(mut old) = active_proc.take() {
                    let _ = old.kill().await;
                }
                active_id = track.id.clone();
                active_proc = spawn_pcm_decoder(&track.file_path);
            }

            if !playing {
                let silence = vec![0u8; CHUNK_SAMPLES * 2];
                if out.write_all(&silence).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }

            let mut raw = vec![0u8; CHUNK_SAMPLES * 4];
            let read_ok = if let Some(proc) = active_proc.as_mut()
                && let Some(stdout) = proc.stdout.as_mut()
            {
                stdout.read_exact(&mut raw).await.is_ok()
            } else {
                false
            };

            if !read_ok {
                // Track ended early or decoder closed; advance cleanly
                active_id.clear();
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                continue;
            }

            let mut out_s16 = Vec::with_capacity(CHUNK_SAMPLES * 2);
            let mut next_tail = Vec::with_capacity(CHUNK_SAMPLES);
            for i in 0..CHUNK_SAMPLES {
                let b = i * 4;
                let cur = f32::from_le_bytes([raw[b], raw[b + 1], raw[b + 2], raw[b + 3]]);
                next_tail.push(cur);
                let mixed = if fade_total > 0 && fade_pos < fade_total && i < prev_tail.len() {
                    let t = fade_pos as f32 / fade_total as f32;
                    let fade_in = (t * std::f32::consts::FRAC_PI_2).sin();
                    let fade_out = (t * std::f32::consts::FRAC_PI_2).cos();
                    fade_pos += 1;
                    cur * fade_in + prev_tail[i] * fade_out
                } else {
                    cur
                };
                let scaled = (mixed * volume).clamp(-1.0, 1.0);
                let sample = (scaled * 32767.0) as i16;
                out_s16.extend_from_slice(&sample.to_le_bytes());
            }
            prev_tail = next_tail;

            if out.write_all(&out_s16).await.is_err() {
                break;
            }
        }

        if let Some(mut old) = active_proc.take() {
            let _ = old.kill().await;
        }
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
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()
}
