use serde::{Deserialize, Serialize};
#[cfg(target_os = "linux")]
use std::collections::HashMap;
use std::process::Command;
#[cfg(target_os = "linux")]
use std::sync::{
    Arc,
    atomic::{AtomicU32, Ordering},
};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ResourceSlice {
    pub id: String,
    pub label: String,
    pub percent: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineTelemetry {
    pub cpu_percent: f32,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub gpu_percent: f32,
    pub gpu_temp_c: f32,
    pub gpu_vram_used_bytes: u64,
    pub gpu_vram_total_bytes: u64,
    pub gpu_name: String,
    pub hostname: String,
    pub os: String,
    pub uptime_seconds: u64,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
    pub cpu_breakdown: Vec<ResourceSlice>,
    pub gpu_breakdown: Vec<ResourceSlice>,
    pub memory_breakdown: Vec<ResourceSlice>,
}

#[cfg(target_os = "linux")]
type DrmClientKey = (u32, u64);

#[cfg(target_os = "linux")]
type DrmGpuSnapshot = (Instant, HashMap<DrmClientKey, u64>);

pub struct SystemMonitor {
    start_instant: Instant,
    cached_sample: Mutex<Option<(Instant, MachineTelemetry)>>,
    cached_disk: Mutex<Option<(Instant, (u64, u64))>>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    prev_cpu: Mutex<Option<(u64, u64)>>,
    #[cfg(target_os = "linux")]
    prev_proc_cpu: Mutex<HashMap<u32, u64>>,
    #[cfg(target_os = "linux")]
    prev_drm_gpu: Mutex<Option<DrmGpuSnapshot>>,
}

impl Default for SystemMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemMonitor {
    pub fn new() -> Self {
        Self {
            start_instant: Instant::now(),
            cached_sample: Mutex::new(None),
            cached_disk: Mutex::new(None),
            prev_cpu: Mutex::new(None),
            #[cfg(target_os = "linux")]
            prev_proc_cpu: Mutex::new(HashMap::new()),
            #[cfg(target_os = "linux")]
            prev_drm_gpu: Mutex::new(None),
        }
    }

    fn sample_disk_cached(&self, path: &str) -> (u64, u64) {
        let now = Instant::now();
        {
            let guard = self.cached_disk.lock().unwrap();
            if let Some((at, val)) = *guard
                && now.duration_since(at) < Duration::from_secs(60)
            {
                return val;
            }
        }
        let val = sample_disk_usage(path);
        *self.cached_disk.lock().unwrap() = Some((now, val));
        val
    }

    pub fn sample(&self) -> MachineTelemetry {
        let now = Instant::now();
        {
            let guard = self.cached_sample.lock().unwrap();
            if let Some((at, ref cached)) = *guard
                && now.duration_since(at) < Duration::from_secs(3)
            {
                return cached.clone();
            }
        }

        let hostname = read_hostname();
        let os = format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH);

        let result = {
            #[cfg(target_os = "linux")]
            {
                let (cpu_percent, dt_total_jiffies) = self.sample_linux_cpu();
                let (memory_used_bytes, memory_total_bytes) = sample_linux_mem();
                let (gpu_percent, gpu_temp_c, gpu_vram_used_bytes, gpu_vram_total_bytes, gpu_name) =
                    sample_linux_gpu();
                let (cpu_breakdown, gpu_breakdown, memory_breakdown) = self
                    .sample_linux_breakdowns(
                        cpu_percent,
                        dt_total_jiffies,
                        gpu_percent,
                        memory_used_bytes,
                        memory_total_bytes,
                    );
                let uptime_seconds =
                    sample_linux_uptime().unwrap_or_else(|| self.start_instant.elapsed().as_secs());
                let (disk_used_bytes, disk_total_bytes) = self.sample_disk_cached("/");
                MachineTelemetry {
                    cpu_percent,
                    memory_used_bytes,
                    memory_total_bytes,
                    gpu_percent,
                    gpu_temp_c,
                    gpu_vram_used_bytes,
                    gpu_vram_total_bytes,
                    gpu_name,
                    hostname,
                    os,
                    uptime_seconds,
                    disk_used_bytes,
                    disk_total_bytes,
                    cpu_breakdown,
                    gpu_breakdown,
                    memory_breakdown,
                }
            }

            #[cfg(target_os = "macos")]
            {
                let cpu_percent = sample_macos_cpu();
                let (memory_used_bytes, memory_total_bytes) = sample_macos_mem();
                let (gpu_percent, gpu_name) = sample_macos_gpu();
                let uptime_seconds = self.start_instant.elapsed().as_secs();
                let (disk_used_bytes, disk_total_bytes) = self.sample_disk_cached("/");
                MachineTelemetry {
                    cpu_percent,
                    memory_used_bytes,
                    memory_total_bytes,
                    gpu_percent,
                    gpu_temp_c: 0.0,
                    gpu_vram_used_bytes: 0,
                    gpu_vram_total_bytes: 0,
                    gpu_name,
                    hostname,
                    os,
                    uptime_seconds,
                    disk_used_bytes,
                    disk_total_bytes,
                    cpu_breakdown: Vec::new(),
                    gpu_breakdown: Vec::new(),
                    memory_breakdown: Vec::new(),
                }
            }

            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            {
                MachineTelemetry {
                    hostname,
                    os,
                    uptime_seconds: self.start_instant.elapsed().as_secs(),
                    ..Default::default()
                }
            }
        };

        *self.cached_sample.lock().unwrap() = Some((Instant::now(), result.clone()));
        result
    }

    #[cfg(target_os = "linux")]
    fn sample_linux_cpu(&self) -> (f32, u64) {
        let Ok(content) = std::fs::read_to_string("/proc/stat") else {
            return (0.0, 0);
        };
        let Some(first) = content.lines().next() else {
            return (0.0, 0);
        };
        let vals: Vec<u64> = first
            .split_whitespace()
            .skip(1)
            .filter_map(|v| v.parse::<u64>().ok())
            .collect();
        if vals.len() < 4 {
            return (0.0, 0);
        }
        let idle = vals[3] + vals.get(4).copied().unwrap_or(0);
        let total: u64 = vals.iter().sum();

        let mut guard = self.prev_cpu.lock().unwrap();
        let (pct, dt) = if let Some((prev_total, prev_idle)) = *guard {
            let dt = total.saturating_sub(prev_total);
            let di = idle.saturating_sub(prev_idle);
            let p = if dt > 0 {
                ((dt.saturating_sub(di)) as f64 / dt as f64 * 100.0) as f32
            } else {
                0.0
            };
            (p, dt)
        } else {
            (0.0, 0)
        };
        *guard = Some((total, idle));
        (pct.clamp(0.0, 100.0), dt)
    }

    #[cfg(target_os = "linux")]
    fn sample_linux_breakdowns(
        &self,
        cpu_percent: f32,
        dt_total_jiffies: u64,
        gpu_percent: f32,
        memory_used_bytes: u64,
        memory_total_bytes: u64,
    ) -> (Vec<ResourceSlice>, Vec<ResourceSlice>, Vec<ResourceSlice>) {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return (Vec::new(), Vec::new(), Vec::new());
        };

        let mut cur_proc_cpu: HashMap<u32, u64> = HashMap::new();
        let mut pid_bucket: HashMap<u32, &'static str> = HashMap::new();
        let mut cur_drm: HashMap<DrmClientKey, (&'static str, u64)> = HashMap::new();
        let mut mem_by_bucket: HashMap<&'static str, u64> = HashMap::new();

        for entry in entries.flatten() {
            let fname = entry.file_name();
            let Some(pid) = fname.to_str().and_then(|s| s.parse::<u32>().ok()) else {
                continue;
            };
            let proc_dir = entry.path();
            let Ok(stat) = std::fs::read_to_string(proc_dir.join("stat")) else {
                continue;
            };
            let Some((comm, jiffies, rss_pages)) = parse_proc_stat(&stat) else {
                continue;
            };
            let Some(bucket) = classify_process(comm) else {
                continue;
            };
            cur_proc_cpu.insert(pid, jiffies);
            pid_bucket.insert(pid, bucket);
            *mem_by_bucket.entry(bucket).or_insert(0) += rss_pages.saturating_mul(4096);

            if matches!(bucket, "browser" | "compositor" | "encoder") {
                read_proc_drm_fdinfo(pid, bucket, &proc_dir, &mut cur_drm);
            }
        }

        // Compute per-bucket CPU delta percentages
        let cpu_breakdown = {
            let mut prev = self.prev_proc_cpu.lock().unwrap();
            let mut by_bucket: HashMap<&'static str, u64> = HashMap::new();
            if dt_total_jiffies > 0 && !prev.is_empty() {
                for (&pid, &cur_j) in &cur_proc_cpu {
                    if let Some(&prev_j) = prev.get(&pid)
                        && let Some(&bucket) = pid_bucket.get(&pid)
                    {
                        let dj = cur_j.saturating_sub(prev_j);
                        *by_bucket.entry(bucket).or_insert(0) += dj;
                    }
                }
            }
            *prev = cur_proc_cpu;

            if dt_total_jiffies == 0 {
                Vec::new()
            } else {
                let raw: Vec<(&'static str, f32)> = by_bucket
                    .into_iter()
                    .map(|(k, dj)| (k, (dj as f64 / dt_total_jiffies as f64 * 100.0) as f32))
                    .collect();
                build_breakdown_slices(&raw, cpu_percent, 0.2)
            }
        };

        // Compute per-bucket DRM GPU engine delta percentages
        let gpu_breakdown = {
            let now = Instant::now();
            let mut prev = self.prev_drm_gpu.lock().unwrap();
            let mut by_bucket: HashMap<&'static str, u64> = HashMap::new();
            let dt_ns = if let Some((prev_t, ref prev_map)) = *prev {
                let elapsed = now.duration_since(prev_t).as_nanos() as f64;
                if elapsed > 0.0 {
                    for (&key, &(bucket, cur_ns)) in &cur_drm {
                        if let Some(&prev_ns) = prev_map.get(&key) {
                            let dns = cur_ns.saturating_sub(prev_ns);
                            *by_bucket.entry(bucket).or_insert(0) += dns;
                        }
                    }
                }
                elapsed
            } else {
                0.0
            };

            let next_map: HashMap<DrmClientKey, u64> =
                cur_drm.into_iter().map(|(k, (_, ns))| (k, ns)).collect();
            *prev = Some((now, next_map));

            if dt_ns <= 0.0 {
                Vec::new()
            } else {
                let raw: Vec<(&'static str, f32)> = by_bucket
                    .into_iter()
                    .map(|(k, dns)| (k, (dns as f64 / dt_ns * 100.0) as f32))
                    .collect();
                build_breakdown_slices(&raw, gpu_percent, 0.3)
            }
        };

        let memory_breakdown = if memory_total_bytes == 0 {
            Vec::new()
        } else {
            let total_mem_pct =
                (memory_used_bytes as f64 / memory_total_bytes as f64 * 100.0) as f32;
            let raw: Vec<(&'static str, f32)> = mem_by_bucket
                .into_iter()
                .map(|(k, bytes)| (k, (bytes as f64 / memory_total_bytes as f64 * 100.0) as f32))
                .collect();
            build_breakdown_slices(&raw, total_mem_pct, 0.2)
        };

        (cpu_breakdown, gpu_breakdown, memory_breakdown)
    }
}

#[cfg(target_os = "linux")]
fn parse_proc_stat(stat: &str) -> Option<(&str, u64, u64)> {
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    if close <= open {
        return None;
    }
    let comm = &stat[open + 1..close];
    let rest = stat.get(close + 2..)?;
    let mut fields = rest.split_whitespace();
    // After ") ", field 0 is state (stat field 3), so utime (field 14) is index 11,
    // stime (field 15) is index 12, and rss (field 24) is index 21.
    let utime = fields.nth(11)?.parse::<u64>().ok()?;
    let stime = fields.next()?.parse::<u64>().ok()?;
    let rss_pages = fields
        .nth(8)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    Some((comm, utime.saturating_add(stime), rss_pages))
}

#[cfg(target_os = "linux")]
fn classify_process(comm: &str) -> Option<&'static str> {
    if comm.starts_with("chrom") {
        Some("browser")
    } else if comm == "sway" || comm == "cage" {
        Some("compositor")
    } else if comm == "wf-recorder"
        || comm == "ffmpeg"
        || comm.starts_with("gst-launch")
        || comm.starts_with("livemap-streame")
    {
        Some("encoder")
    } else if comm.starts_with("bgp-collector") {
        Some("collector")
    } else if comm.starts_with("livemap-coordin") {
        Some("coordinator")
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn bucket_label(id: &str) -> &'static str {
    match id {
        "browser" => "Browser",
        "compositor" => "Compositor",
        "encoder" => "Encoder",
        "collector" => "Collector",
        "coordinator" => "Coordinator",
        _ => "Other",
    }
}

#[cfg(target_os = "linux")]
fn read_proc_drm_fdinfo(
    pid: u32,
    bucket: &'static str,
    proc_dir: &std::path::Path,
    out: &mut HashMap<DrmClientKey, (&'static str, u64)>,
) {
    let fd_dir = proc_dir.join("fd");
    let fdinfo_dir = proc_dir.join("fdinfo");
    let Ok(fds) = std::fs::read_dir(&fd_dir) else {
        return;
    };
    for fd in fds.flatten() {
        // Fast filter: Chromium has 200+ sockets/pipes/memfds per process, only 1-2 point to
        // `/dev/dri/*`. Skip non-DRM fds before opening `/proc/<pid>/fdinfo/<n>`.
        let Ok(target) = std::fs::read_link(fd.path()) else {
            continue;
        };
        if !target.to_string_lossy().starts_with("/dev/dri/") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(fdinfo_dir.join(fd.file_name())) else {
            continue;
        };
        let mut client_id: Option<u64> = None;
        let mut engine_ns: u64 = 0;
        let mut saw_engine = false;
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("drm-client-id:") {
                client_id = rest.trim().parse::<u64>().ok();
            } else if line.starts_with("drm-engine-")
                && let Some((_, val)) = line.split_once(':')
                && let Some(num_str) = val.trim().strip_suffix("ns")
                && let Ok(ns) = num_str.trim().parse::<u64>()
            {
                engine_ns = engine_ns.saturating_add(ns);
                saw_engine = true;
            }
        }
        if let Some(cid) = client_id
            && saw_engine
        {
            out.entry((pid, cid))
                .and_modify(|e| {
                    if engine_ns > e.1 {
                        e.1 = engine_ns;
                    }
                })
                .or_insert((bucket, engine_ns));
        }
    }
}

#[cfg(target_os = "linux")]
fn build_breakdown_slices(
    raw: &[(&'static str, f32)],
    total_pct: f32,
    min_pct: f32,
) -> Vec<ResourceSlice> {
    const ORDER: [&str; 5] = [
        "browser",
        "compositor",
        "encoder",
        "collector",
        "coordinator",
    ];
    let mut vals: Vec<(&'static str, f32)> = ORDER
        .iter()
        .filter_map(|&id| {
            let v = raw
                .iter()
                .filter(|(k, _)| *k == id)
                .map(|(_, p)| *p)
                .sum::<f32>();
            if v > 0.0 { Some((id, v)) } else { None }
        })
        .collect();

    let known_sum: f32 = vals.iter().map(|(_, v)| *v).sum();
    if known_sum > total_pct && known_sum > 0.0 {
        let scale = total_pct / known_sum;
        for (_, v) in &mut vals {
            *v *= scale;
        }
    }

    let scaled_sum: f32 = vals.iter().map(|(_, v)| *v).sum();
    let other = (total_pct - scaled_sum).max(0.0);

    let mut slices: Vec<ResourceSlice> = vals
        .into_iter()
        .filter(|(_, v)| *v >= min_pct)
        .map(|(id, percent)| ResourceSlice {
            id: id.to_string(),
            label: bucket_label(id).to_string(),
            percent,
        })
        .collect();

    if other >= min_pct {
        slices.push(ResourceSlice {
            id: "other".to_string(),
            label: "Other".to_string(),
            percent: other,
        });
    }
    slices
}

fn read_hostname() -> String {
    static HOSTNAME: OnceLock<String> = OnceLock::new();
    HOSTNAME
        .get_or_init(|| {
            if let Ok(h) = std::fs::read_to_string("/etc/hostname") {
                let trimmed = h.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
            Command::new("hostname")
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "localhost".to_string())
        })
        .clone()
}

#[cfg(target_os = "linux")]
fn sample_linux_uptime() -> Option<u64> {
    let raw = std::fs::read_to_string("/proc/uptime").ok()?;
    let first = raw.split_whitespace().next()?;
    first.parse::<f64>().ok().map(|s| s as u64)
}

#[cfg(target_os = "linux")]
fn sample_linux_mem() -> (u64, u64) {
    let Ok(content) = std::fs::read_to_string("/proc/meminfo") else {
        return (0, 0);
    };
    let mut total_kb = 0u64;
    let mut avail_kb = 0u64;
    for line in content.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
        }
    }
    let total = total_kb * 1024;
    let used = total.saturating_sub(avail_kb * 1024);
    (used, total)
}

#[cfg(target_os = "linux")]
fn has_nvidia_smi() -> bool {
    static HAS_NVIDIA_SMI: OnceLock<bool> = OnceLock::new();
    *HAS_NVIDIA_SMI.get_or_init(|| {
        Command::new("nvidia-smi")
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

#[cfg(target_os = "linux")]
fn smoothed_drm_gpu_busy(busy_path: &std::path::Path, instant_pct: f32) -> f32 {
    static SMOOTHED_BITS: OnceLock<Arc<AtomicU32>> = OnceLock::new();
    let avg = SMOOTHED_BITS.get_or_init(|| {
        let cell = Arc::new(AtomicU32::new(instant_pct.to_bits()));
        let cell_bg = cell.clone();
        let path = busy_path.to_path_buf();
        let _ = std::thread::Builder::new()
            .name("drm-gpu-sampler".into())
            .spawn(move || {
                // `amdgpu`'s `gpu_busy_percent` is an instantaneous hardware register snapshot
                // that flips 0% / 95%+ between 30fps WebGL frames. Sampling at 43ms (coprime to
                // 30Hz/60Hz frame cadences so it never phase-locks) into a ~1.7s ring buffer
                // reports the true average utilization instead of aliasing.
                let mut ring = [instant_pct; 40];
                let mut idx = 0usize;
                let mut count = 1usize;
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(43));
                    if let Ok(raw) = std::fs::read_to_string(&path)
                        && let Ok(val) = raw.trim().parse::<f32>()
                    {
                        ring[idx] = val.clamp(0.0, 100.0);
                        idx = (idx + 1) % ring.len();
                        count = (count + 1).min(ring.len());
                        let mean = ring[..count].iter().sum::<f32>() / count as f32;
                        cell_bg.store(mean.to_bits(), Ordering::Relaxed);
                    }
                }
            });
        cell
    });
    f32::from_bits(avg.load(Ordering::Relaxed))
}

#[cfg(target_os = "linux")]
fn sample_linux_gpu() -> (f32, f32, u64, u64, String) {
    // Prefer native AMD/Intel DRM sysfs telemetry (zero subprocess overhead)
    let mut drm_fallback: Option<(f32, String)> = None;
    if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("card") || name.contains('-') {
                continue;
            }
            let dev = entry.path().join("device");
            let temp_c = read_drm_temp(&dev).unwrap_or(0.0);
            let driver = std::fs::read_link(dev.join("driver"))
                .ok()
                .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
                .unwrap_or_else(|| "DRM GPU".to_string());
            let busy_path = dev.join("gpu_busy_percent");
            let busy = std::fs::read_to_string(&busy_path)
                .ok()
                .and_then(|s| s.trim().parse::<f32>().ok());
            if let Some(pct) = busy {
                let smoothed = smoothed_drm_gpu_busy(&busy_path, pct);
                let vram_used = std::fs::read_to_string(dev.join("mem_info_vram_used"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .unwrap_or(0);
                let vram_total = std::fs::read_to_string(dev.join("mem_info_vram_total"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .unwrap_or(0);
                return (
                    smoothed,
                    temp_c,
                    vram_used,
                    vram_total,
                    format!("{driver} ({name})"),
                );
            }
            if drm_fallback.is_none() {
                drm_fallback = Some((temp_c, format!("{driver} ({name})")));
            }
        }
    }

    // NVIDIA fallback via nvidia-smi (cached once so non-NVIDIA hosts never fork/exec every 1s)
    if has_nvidia_smi()
        && let Ok(out) = Command::new("nvidia-smi")
            .args([
                "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,name",
                "--format=csv,noheader,nounits",
            ])
            .output()
        && out.status.success()
        && let Ok(text) = String::from_utf8(out.stdout)
        && let Some(line) = text.lines().next()
    {
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() >= 5 {
            let pct = parts[0].parse::<f32>().unwrap_or(0.0);
            let temp = parts[1].parse::<f32>().unwrap_or(0.0);
            let used = parts[2].parse::<u64>().unwrap_or(0) * 1024 * 1024;
            let total = parts[3].parse::<u64>().unwrap_or(0) * 1024 * 1024;
            return (pct, temp, used, total, parts[4].to_string());
        }
    }

    if let Some((temp_c, label)) = drm_fallback {
        return (0.0, temp_c, 0, 0, label);
    }

    (0.0, 0.0, 0, 0, "Integrated / Software".to_string())
}

#[cfg(target_os = "linux")]
fn read_drm_temp(dev: &std::path::Path) -> Option<f32> {
    let hwmon_dir = dev.join("hwmon");
    let entries = std::fs::read_dir(hwmon_dir).ok()?;
    for entry in entries.flatten() {
        if let Ok(raw) = std::fs::read_to_string(entry.path().join("temp1_input"))
            && let Ok(millideg) = raw.trim().parse::<f32>()
        {
            return Some(millideg / 1000.0);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn sample_macos_cpu() -> f32 {
    let Ok(out) = Command::new("ps").args(["-A", "-o", "%cpu"]).output() else {
        return 0.0;
    };
    let Ok(text) = String::from_utf8(out.stdout) else {
        return 0.0;
    };
    let sum: f32 = text
        .lines()
        .skip(1)
        .filter_map(|l| l.trim().parse::<f32>().ok())
        .sum();
    let cores = std::thread::available_parallelism()
        .map(|n| n.get() as f32)
        .unwrap_or(4.0);
    (sum / cores).clamp(0.0, 100.0)
}

#[cfg(target_os = "macos")]
fn sample_macos_mem() -> (u64, u64) {
    static TOTAL_MEM: OnceLock<u64> = OnceLock::new();
    let total = *TOTAL_MEM.get_or_init(|| {
        Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0)
    });
    let Ok(out) = Command::new("vm_stat").output() else {
        return (0, total);
    };
    let Ok(text) = String::from_utf8(out.stdout) else {
        return (0, total);
    };
    let mut page_size = 16384u64;
    let mut active = 0u64;
    let mut wired = 0u64;
    let mut compressed = 0u64;
    for line in text.lines() {
        if let Some(pos) = line.find("page size of ") {
            let rest = &line[pos + 13..];
            if let Some(bytes) = rest.split_whitespace().next().and_then(|v| v.parse().ok()) {
                page_size = bytes;
            }
        } else if line.starts_with("Pages active:") {
            active = parse_vm_pages(line);
        } else if line.starts_with("Pages wired down:") {
            wired = parse_vm_pages(line);
        } else if line.starts_with("Pages occupied by compressor:") {
            compressed = parse_vm_pages(line);
        }
    }
    let used = (active + wired + compressed) * page_size;
    (used.min(total), total)
}

#[cfg(target_os = "macos")]
fn parse_vm_pages(line: &str) -> u64 {
    line.split(':')
        .nth(1)
        .map(|s| s.trim().trim_end_matches('.'))
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
fn sample_macos_gpu() -> (f32, String) {
    let Ok(out) = Command::new("ioreg")
        .args(["-r", "-d", "1", "-c", "IOAccelerator"])
        .output()
    else {
        return (0.0, "Apple Silicon GPU".to_string());
    };
    let Ok(text) = String::from_utf8(out.stdout) else {
        return (0.0, "Apple Silicon GPU".to_string());
    };
    let mut pct = 0.0f32;
    let mut name = "Apple GPU".to_string();
    for line in text.lines() {
        if let Some(idx) = line.find("\"Device Utilization %\"=") {
            let rest = &line[idx + 23..];
            let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(v) = num.parse::<f32>() {
                pct = v;
            }
        } else if let Some(idx) = line.find("\"model\" = \"") {
            let rest = &line[idx + 11..];
            if let Some(end) = rest.find('"') {
                name = rest[..end].to_string();
            }
        }
    }
    (pct.clamp(0.0, 100.0), name)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn sample_disk_usage(path: &str) -> (u64, u64) {
    let Ok(out) = Command::new("df").args(["-Pk", path]).output() else {
        return (0, 0);
    };
    if !out.status.success() {
        return (0, 0);
    }
    let Ok(text) = String::from_utf8(out.stdout) else {
        return (0, 0);
    };
    // POSIX `df -Pk`: Filesystem  1024-blocks  Used  Available  Capacity  Mounted on
    let Some(line) = text.lines().nth(1) else {
        return (0, 0);
    };
    let cols: Vec<&str> = line.split_whitespace().collect();
    if cols.len() < 4 {
        return (0, 0);
    }
    let total_kb = cols[1].parse::<u64>().unwrap_or(0);
    let used_kb = cols[2].parse::<u64>().unwrap_or(0);
    (used_kb.saturating_mul(1024), total_kb.saturating_mul(1024))
}
