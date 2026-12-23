use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::RwLock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex as AsyncMutex, broadcast, watch};

use crate::wayland_capture;

/// A single parsed FLV tag (11-byte header + payload + 4-byte PreviousTagSize).
#[derive(Clone, Debug)]
pub struct FlvTag {
    pub tag_type: u8,
    pub timestamp_ms: u32,
    pub is_video_keyframe: bool,
    pub is_avc_seq_header: bool,
    pub raw_tag: Arc<Vec<u8>>,
}

#[derive(Default, Clone)]
struct FlvStreamHeaders {
    flv_header: Option<Vec<u8>>,
    script_tag: Option<Vec<u8>>,
    avc_seq_header: Option<Vec<u8>>,
}

/// Rewrites the 32-bit FLV timestamp (24-bit lower + 8-bit extended) in a raw FLV tag buffer.
pub fn rebase_flv_tag(raw_tag: &[u8], new_ts_ms: u32) -> Vec<u8> {
    let mut out = raw_tag.to_vec();
    if out.len() >= 8 {
        out[4] = ((new_ts_ms >> 16) & 0xff) as u8;
        out[5] = ((new_ts_ms >> 8) & 0xff) as u8;
        out[6] = (new_ts_ms & 0xff) as u8;
        out[7] = ((new_ts_ms >> 24) & 0xff) as u8;
    }
    out
}

/// Parses an FLV tag's 11-byte header + payload + 4-byte PreviousTagSize into an `FlvTag`.
pub fn classify_flv_tag(raw_tag: Vec<u8>) -> Option<FlvTag> {
    if raw_tag.len() < 15 {
        return None;
    }
    let tag_type = raw_tag[0];
    let ts_low = ((raw_tag[4] as u32) << 16) | ((raw_tag[5] as u32) << 8) | (raw_tag[6] as u32);
    let ts_ext = (raw_tag[7] as u32) << 24;
    let timestamp_ms = ts_ext | ts_low;

    let payload = &raw_tag[11..raw_tag.len() - 4];
    let is_avc = tag_type == 9 && payload.len() >= 2 && (payload[0] & 0x0f) == 7;
    let is_avc_seq_header = is_avc && payload[1] == 0;
    let is_video_keyframe = is_avc && (payload[0] >> 4) == 1 && payload[1] == 1;

    Some(FlvTag {
        tag_type,
        timestamp_ms,
        is_video_keyframe,
        is_avc_seq_header,
        raw_tag: Arc::new(raw_tag),
    })
}

/// Owns a single shared `wf-recorder` process capturing `HEADLESS-1` into an internal FIFO,
/// parses its FLV stream into tags, and fans out keyframe-aligned, timestamp-rebased FLV streams
/// to any number of independent FFmpeg outputs.
pub struct FlvBroadcaster {
    pub cmd_str: String,
    headers: Arc<RwLock<FlvStreamHeaders>>,
    tx: broadcast::Sender<FlvTag>,
    closed_rx: watch::Receiver<bool>,
    wf_child: Arc<AsyncMutex<Option<Child>>>,
    reader_task: tokio::task::JoinHandle<()>,
    stderr_task: tokio::task::JoinHandle<()>,
    capture_fifo: PathBuf,
}

impl FlvBroadcaster {
    #[allow(clippy::too_many_arguments)]
    pub async fn spawn(
        runtime_dir: &Path,
        wayland_display: &str,
        output_name: &str,
        vaapi_dev: &str,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_kbps: u32,
    ) -> Result<Self, String> {
        let capture_fifo = runtime_dir.join("shared-capture.flv");
        let _ = std::fs::remove_file(&capture_fifo);
        let mk_ok = Command::new("mkfifo")
            .arg(&capture_fifo)
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false);
        if !mk_ok {
            return Err("failed to create shared Wayland capture FIFO".to_string());
        }

        let (mut wf_child, cmd_str) = match wayland_capture::spawn_wf_recorder_encoder(
            runtime_dir,
            wayland_display,
            output_name,
            vaapi_dev,
            width,
            height,
            fps,
            bitrate_kbps,
            &capture_fifo,
        ) {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_file(&capture_fifo);
                return Err(e);
            }
        };

        let wf_stderr = wf_child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let Some(err_pipe) = wf_stderr else {
                return;
            };
            let mut reader = tokio::io::BufReader::new(err_pipe);
            let mut buf = Vec::new();
            let mut byte = [0u8; 256];
            while let Ok(n) = reader.read(&mut byte).await {
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&byte[..n]);
                while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                    let line = String::from_utf8_lossy(&buf[..pos]).trim().to_string();
                    buf.drain(..=pos);
                    if !line.is_empty() {
                        log::debug!("[wf-recorder/shared] {line}");
                    }
                }
            }
        });

        let headers = Arc::new(RwLock::new(FlvStreamHeaders::default()));
        let (tx, _rx) = broadcast::channel::<FlvTag>(256);
        let (closed_tx, closed_rx) = watch::channel(false);

        let reader_fifo = capture_fifo.clone();
        let reader_headers = headers.clone();
        let reader_tx = tx.clone();
        let reader_task = tokio::spawn(async move {
            let file = match tokio::fs::File::open(&reader_fifo).await {
                Ok(f) => f,
                Err(e) => {
                    log::error!("[flv-fanout] failed to open shared capture FIFO: {e}");
                    let _ = closed_tx.send(true);
                    return;
                }
            };
            let mut reader = tokio::io::BufReader::with_capacity(256 * 1024, file);
            let mut flv_hdr = [0u8; 13];
            if let Err(e) = reader.read_exact(&mut flv_hdr).await {
                log::warn!("[flv-fanout] shared capture ended before FLV header: {e}");
                let _ = closed_tx.send(true);
                return;
            }
            if &flv_hdr[0..3] != b"FLV" {
                log::error!("[flv-fanout] invalid FLV signature from wf-recorder");
                let _ = closed_tx.send(true);
                return;
            }
            reader_headers.write().flv_header = Some(flv_hdr.to_vec());

            let mut tag_hdr = [0u8; 11];
            loop {
                if let Err(e) = reader.read_exact(&mut tag_hdr).await {
                    log::info!("[flv-fanout] shared wf-recorder stream ended: {e}");
                    break;
                }
                let data_size = ((tag_hdr[1] as usize) << 16)
                    | ((tag_hdr[2] as usize) << 8)
                    | (tag_hdr[3] as usize);
                if data_size > 32 * 1024 * 1024 {
                    log::error!("[flv-fanout] implausible FLV tag size {data_size}; stopping");
                    break;
                }
                let mut raw = vec![0u8; 11 + data_size + 4];
                raw[..11].copy_from_slice(&tag_hdr);
                if let Err(e) = reader.read_exact(&mut raw[11..]).await {
                    log::info!("[flv-fanout] shared wf-recorder stream ended mid-tag: {e}");
                    break;
                }
                let Some(tag) = classify_flv_tag(raw) else {
                    continue;
                };
                if tag.tag_type == 18 {
                    reader_headers.write().script_tag = Some(rebase_flv_tag(&tag.raw_tag, 0));
                } else if tag.is_avc_seq_header {
                    reader_headers.write().avc_seq_header = Some(rebase_flv_tag(&tag.raw_tag, 0));
                }
                let _ = reader_tx.send(tag);
            }
            let _ = closed_tx.send(true);
        });

        Ok(Self {
            cmd_str,
            headers,
            tx,
            closed_rx,
            wf_child: Arc::new(AsyncMutex::new(Some(wf_child))),
            reader_task,
            stderr_task,
            capture_fifo,
        })
    }

    /// Spawns a task that feeds a keyframe-aligned, timestamp-rebased FLV stream into `out_fifo`.
    /// When `stop_rx` signals or the shared `wf-recorder` exits, the FIFO is closed cleanly so
    /// the downstream FFmpeg muxer/transcoder receives EOF.
    pub fn subscribe_to_fifo(
        &self,
        out_name: String,
        out_fifo: PathBuf,
        mut stop_rx: watch::Receiver<bool>,
        video_started: Arc<AtomicBool>,
    ) -> tokio::task::JoinHandle<()> {
        let mut rx = self.tx.subscribe();
        let mut closed_rx = self.closed_rx.clone();
        let headers = self.headers.clone();

        tokio::spawn(async move {
            if *closed_rx.borrow() {
                return;
            }
            // Opening a FIFO for writing blocks until FFmpeg opens the read side.
            let mut open_opts = tokio::fs::OpenOptions::new();
            open_opts.write(true);
            let mut writer = tokio::select! {
                _ = stop_rx.changed() => return,
                _ = closed_rx.changed() => return,
                res = open_opts.open(&out_fifo) => match res {
                    Ok(f) => f,
                    Err(e) => {
                        log::warn!("[flv-fanout/{out_name}] failed to open output FIFO: {e}");
                        return;
                    }
                }
            };

            // Wait until the shared broadcaster has seen the FLV header + AVC sequence header.
            let (flv_hdr, script_tag, seq_hdr) = loop {
                {
                    let h = headers.read();
                    if let (Some(fh), Some(sh)) = (h.flv_header.as_ref(), h.avc_seq_header.as_ref())
                    {
                        break (fh.clone(), h.script_tag.clone(), sh.clone());
                    }
                }
                if *closed_rx.borrow() {
                    return;
                }
                tokio::select! {
                    _ = stop_rx.changed() => return,
                    _ = closed_rx.changed() => return,
                    _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => {}
                }
            };

            if writer.write_all(&flv_hdr).await.is_err() {
                return;
            }
            if let Some(st) = script_tag
                && writer.write_all(&st).await.is_err()
            {
                return;
            }
            if writer.write_all(&seq_hdr).await.is_err() {
                return;
            }

            let mut ts_base: Option<u32> = None;
            let mut synced = false;

            loop {
                let tag = tokio::select! {
                    _ = stop_rx.changed() => {
                        if *stop_rx.borrow() {
                            break;
                        }
                        continue;
                    }
                    _ = closed_rx.changed() => {
                        if *closed_rx.borrow() {
                            log::info!("[flv-fanout/{out_name}] shared capture closed");
                            break;
                        }
                        continue;
                    }
                    res = rx.recv() => match res {
                        Ok(t) => t,
                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                            log::warn!(
                                "[flv-fanout/{out_name}] subscriber lagged by {skipped} FLV tags; resyncing on next IDR keyframe"
                            );
                            synced = false;
                            continue;
                        }
                        Err(broadcast::error::RecvError::Closed) => {
                            log::info!("[flv-fanout/{out_name}] shared capture closed");
                            break;
                        }
                    }
                };

                // Skip metadata and duplicate sequence headers (already sent at stream start)
                if tag.tag_type != 9 || tag.is_avc_seq_header {
                    continue;
                }

                if !synced {
                    if !tag.is_video_keyframe {
                        continue;
                    }
                    if ts_base.is_none() {
                        ts_base = Some(tag.timestamp_ms);
                        video_started.store(true, Ordering::Release);
                    }
                    synced = true;
                }

                let base = ts_base.unwrap_or(0);
                let out_ts = tag.timestamp_ms.saturating_sub(base);
                let rebased = rebase_flv_tag(&tag.raw_tag, out_ts);
                if writer.write_all(&rebased).await.is_err() {
                    break;
                }
            }
        })
    }

    pub async fn stop(&self) {
        if let Some(mut c) = self.wf_child.lock().await.take() {
            wayland_capture::kill_process_group(&mut c).await;
        }
        self.reader_task.abort();
        self.stderr_task.abort();
        let _ = std::fs::remove_file(&self.capture_fifo);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_raw_video_tag(ts_ms: u32, frame_type: u8, avc_pkt_type: u8, body: &[u8]) -> Vec<u8> {
        let data_size = 2 + body.len();
        let mut raw = Vec::with_capacity(11 + data_size + 4);
        raw.push(9); // video tag
        raw.push(((data_size >> 16) & 0xff) as u8);
        raw.push(((data_size >> 8) & 0xff) as u8);
        raw.push((data_size & 0xff) as u8);
        raw.push(((ts_ms >> 16) & 0xff) as u8);
        raw.push(((ts_ms >> 8) & 0xff) as u8);
        raw.push((ts_ms & 0xff) as u8);
        raw.push(((ts_ms >> 24) & 0xff) as u8);
        raw.extend_from_slice(&[0, 0, 0]); // stream id
        raw.push((frame_type << 4) | 7); // AVC
        raw.push(avc_pkt_type);
        raw.extend_from_slice(body);
        let prev_size = (11 + data_size) as u32;
        raw.extend_from_slice(&prev_size.to_be_bytes());
        raw
    }

    #[test]
    fn classifies_and_rebases_flv_video_tags() {
        let seq = make_raw_video_tag(0, 1, 0, &[0x01, 0x64]);
        let seq_tag = classify_flv_tag(seq).unwrap();
        assert!(seq_tag.is_avc_seq_header);
        assert!(!seq_tag.is_video_keyframe);

        let idr = make_raw_video_tag(43_200_123, 1, 1, &[0x65, 0x88]);
        let idr_tag = classify_flv_tag(idr).unwrap();
        assert!(idr_tag.is_video_keyframe);
        assert!(!idr_tag.is_avc_seq_header);
        assert_eq!(idr_tag.timestamp_ms, 43_200_123);

        let rebased = rebase_flv_tag(&idr_tag.raw_tag, 33);
        let reparsed = classify_flv_tag(rebased).unwrap();
        assert_eq!(reparsed.timestamp_ms, 33);
        assert!(reparsed.is_video_keyframe);
    }
}
