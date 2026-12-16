use anyhow::{Context, Result};
use bytes::Bytes;
use flate2::Compression;
use flate2::write::ZlibEncoder;
use log::{info, warn};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

pub const CITY_MAP_WIDTH: usize = 4096;
pub const CITY_MAP_HEIGHT: usize = 2048;

const META_URL: &str = "https://data.map.kmcd.dev/city-dominance/meta.json";
const TILE_BASE_URL: &str = "https://data.map.kmcd.dev/city-dominance";
const ALL_CABLES_URL: &str = "https://data.map.kmcd.dev/all_cables.json";
const REFRESH_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(15 * 60);
const CACHE_FILENAME: &str = "city-ips.png";
const PEERING_CACHE_FILENAME: &str = "peering-cities.png";
const PEERING_HUBS_FILENAME: &str = "peering-hubs.json";
const REGIONAL_BACKBONE_FILENAME: &str = "regional-backbone.json";

const TILE_BANDS: [&str; 4] = ["S2", "S1", "N1", "N2"];
const TILE_COLS: [&str; 4] = ["W2", "W1", "E0", "E1"];

#[derive(Clone, Default)]
pub struct CityIpsCache {
    png: Arc<RwLock<Option<Bytes>>>,
    peering_png: Arc<RwLock<Option<Bytes>>>,
    peering_hubs: Arc<RwLock<Vec<PeeringHubLabel>>>,
    regional_backbone: Arc<RwLock<Vec<RegionalBackboneSummary>>>,
}

impl CityIpsCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get_png(&self) -> Option<Bytes> {
        self.png.read().clone()
    }

    pub fn set_png(&self, data: Bytes) {
        *self.png.write() = Some(data);
    }

    pub fn get_peering_png(&self) -> Option<Bytes> {
        self.peering_png.read().clone()
    }

    pub fn set_peering_png(&self, data: Bytes) {
        *self.peering_png.write() = Some(data);
    }

    pub fn get_peering_hubs(&self) -> Vec<PeeringHubLabel> {
        self.peering_hubs.read().clone()
    }

    pub fn set_peering_hubs(&self, hubs: Vec<PeeringHubLabel>) {
        *self.peering_hubs.write() = hubs;
    }

    pub fn get_regional_backbone(&self) -> Vec<RegionalBackboneSummary> {
        self.regional_backbone.read().clone()
    }

    pub fn set_regional_backbone(&self, regions: Vec<RegionalBackboneSummary>) {
        *self.regional_backbone.write() = regions;
    }
}

#[derive(Deserialize)]
struct CityDominanceMeta {
    max_year: u32,
    #[serde(default)]
    max_logical_dominance_ips: u64,
}

#[derive(Deserialize)]
struct RawCityRecord {
    coordinates: Option<[f64; 2]>,
    #[serde(default)]
    logical_dominance_ips: f64,
}

#[derive(Deserialize)]
struct RawPeeringCityRecord {
    #[serde(default)]
    city: String,
    #[serde(default)]
    country: String,
    #[serde(default)]
    country_name: String,
    #[serde(default)]
    region: String,
    coordinates: Option<[f64; 2]>,
    #[serde(default)]
    member_count: f64,
    #[serde(default)]
    physical_capacity_tbps: f64,
    #[serde(default)]
    facility_count: f64,
}

#[derive(Deserialize)]
struct RawCableFeature {
    #[serde(default)]
    properties: RawCableProperties,
}

#[derive(Deserialize, Default)]
struct RawCableProperties {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    is_planned: bool,
    #[serde(default)]
    landing_points: Vec<RawLandingPoint>,
}

#[derive(Deserialize)]
struct RawLandingPoint {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    country: String,
    lat: Option<f64>,
    lng: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeeringHubLabel {
    pub city: String,
    pub country: String,
    pub region: String,
    pub lat: f64,
    pub lon: f64,
    pub capacity_tbps: f64,
    pub member_count: u32,
    pub facility_count: u32,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionalBackboneSummary {
    pub region: String,
    pub peering_capacity_tbps: f64,
    pub peering_members: u32,
    pub facility_count: u32,
    pub submarine_cables: u32,
    pub landing_points: u32,
}

#[derive(Clone, Copy)]
pub struct CityIpPoint {
    pub lon: f64,
    pub lat: f64,
    pub ips: u64,
}

#[derive(Clone, Copy)]
pub struct PeeringCityPoint {
    pub lon: f64,
    pub lat: f64,
    pub score: f64,
}

fn load_cached_png(path: &Path) -> Option<(Bytes, Duration)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let age = SystemTime::now()
        .duration_since(modified)
        .unwrap_or(Duration::ZERO);
    let data = std::fs::read(path).ok()?;
    if data.len() < 8 || &data[0..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    Some((Bytes::from(data), age))
}

fn load_cached_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<(T, Duration)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let age = SystemTime::now()
        .duration_since(modified)
        .unwrap_or(Duration::ZERO);
    let data = std::fs::read(path).ok()?;
    let parsed: T = serde_json::from_slice(&data).ok()?;
    Some((parsed, age))
}

fn load_cached_hubs(path: &Path) -> Option<(Vec<PeeringHubLabel>, Duration)> {
    let (hubs, age) = load_cached_json::<Vec<PeeringHubLabel>>(path)?;
    if hubs.is_empty() {
        return None;
    }
    Some((hubs, age))
}

fn load_cached_regional_backbone(path: &Path) -> Option<(Vec<RegionalBackboneSummary>, Duration)> {
    let (regions, age) = load_cached_json::<Vec<RegionalBackboneSummary>>(path)?;
    if regions.is_empty() {
        return None;
    }
    Some((regions, age))
}

fn save_cached_file(path: &Path, data: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data).with_context(|| format!("write temp cache file {:?}", tmp))?;
    std::fs::rename(&tmp, path).with_context(|| format!("rename cache file {:?}", path))?;
    Ok(())
}

fn save_cached_png(path: &Path, data: &[u8]) -> Result<()> {
    save_cached_file(path, data)
}

async fn fetch_all_cities(client: &reqwest::Client) -> Result<(Vec<CityIpPoint>, u64, u32)> {
    let meta: CityDominanceMeta = client
        .get(META_URL)
        .send()
        .await
        .context("fetch city-dominance meta.json")?
        .error_for_status()
        .context("city-dominance meta.json status")?
        .json()
        .await
        .context("parse city-dominance meta.json")?;

    let year = meta.max_year;
    let mut tile_urls = Vec::with_capacity(TILE_BANDS.len() * TILE_COLS.len());
    for band in TILE_BANDS {
        for col in TILE_COLS {
            tile_urls.push(format!("{TILE_BASE_URL}/{year}-tile-{band}_{col}.json"));
        }
    }

    let mut cities = Vec::with_capacity(40_000);
    let mut observed_max_ips = meta.max_logical_dominance_ips;

    // Fetch 4 tiles at a time to keep memory and connection bursts modest
    for chunk in tile_urls.chunks(4) {
        let mut futs = Vec::with_capacity(chunk.len());
        for url in chunk {
            let c = client.clone();
            let u = url.clone();
            futs.push(async move {
                let resp = c
                    .get(&u)
                    .send()
                    .await
                    .with_context(|| format!("fetch {u}"))?
                    .error_for_status()
                    .with_context(|| format!("status for {u}"))?;
                let bytes = resp.bytes().await.with_context(|| format!("read {u}"))?;
                let records: Vec<RawCityRecord> =
                    serde_json::from_slice(&bytes).with_context(|| format!("parse {u}"))?;
                Ok::<Vec<RawCityRecord>, anyhow::Error>(records)
            });
        }
        let results = futures::future::try_join_all(futs).await?;
        for records in results {
            for rec in records {
                let ips = rec.logical_dominance_ips.max(0.0).round() as u64;
                if ips == 0 {
                    continue;
                }
                let Some([lon, lat]) = rec.coordinates else {
                    continue;
                };
                if !lon.is_finite()
                    || !lat.is_finite()
                    || !(-180.0..=180.0).contains(&lon)
                    || !(-85.0..=85.0).contains(&lat)
                {
                    continue;
                }
                if ips > observed_max_ips {
                    observed_max_ips = ips;
                }
                cities.push(CityIpPoint { lon, lat, ips });
            }
        }
    }

    Ok((cities, observed_max_ips, year))
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn screen_blend(dst: f32, src: f32) -> f32 {
    dst + src * (1.0 - dst)
}

/// Rasterize city IP allocations onto a 4096x2048 equirectangular RGB PNG.
/// R channel = anti-aliased pinpoint core density, G channel = large-hub glow/heat.
pub fn rasterize_cities_png(cities: &[CityIpPoint], max_ips: u64) -> Result<Vec<u8>> {
    let w = CITY_MAP_WIDTH;
    let h = CITY_MAP_HEIGHT;
    let mut core_buf = vec![0.0_f32; w * h];
    let mut hub_buf = vec![0.0_f32; w * h];

    let ln_min = 64.0_f64.ln();
    let ln_max = (max_ips as f64).max(80_000_000.0).ln();
    let ln_span = (ln_max - ln_min).max(1.0);

    for city in cities {
        let t = (((city.ips.max(1) as f64).ln() - ln_min) / ln_span).clamp(0.0, 1.0);

        // Keep both min and max dot radii compact so 35k+ cities read as crisp clusters
        let r = 0.62 + (3.10 - 0.62) * t.powf(1.55);
        let cos_lat = city.lat.to_radians().cos().abs().max(0.28);
        let rx = r / cos_lat;
        let ry = r;

        let cx = ((city.lon + 180.0) / 360.0) * (w as f64);
        let cy = ((90.0 - city.lat) / 180.0) * (h as f64);

        let core_amp = (0.24 + 0.72 * t.powf(1.15)) as f32;
        let bound_x = (rx * 1.35).ceil() as isize;
        let bound_y = (ry * 1.35).ceil() as isize;
        let base_x = cx.floor() as isize;
        let base_y = cy.floor() as isize;

        for dy_i in -bound_y..=bound_y {
            let py = base_y + dy_i;
            if py < 0 || py >= h as isize {
                continue;
            }
            let dy = (py as f64 + 0.5 - cy) / ry;
            let dy2 = dy * dy;
            if dy2 > 1.7 {
                continue;
            }
            let row_off = (py as usize) * w;
            for dx_i in -bound_x..=bound_x {
                let dx = ((base_x + dx_i) as f64 + 0.5 - cx) / rx;
                let d2 = dx * dx + dy2;
                if d2 > 1.7 {
                    continue;
                }
                let falloff = smoothstep(1.28, 0.30, d2.sqrt()) as f32;
                if falloff <= 0.001 {
                    continue;
                }
                let px = (base_x + dx_i).rem_euclid(w as isize) as usize;
                let idx = row_off + px;
                core_buf[idx] = screen_blend(core_buf[idx], core_amp * falloff);
            }
        }

        // Subtle warm hub highlight for larger IP concentration hubs
        if t > 0.30 {
            let hub_t = (t - 0.30) / 0.70;
            let hub_amp = (hub_t.powf(1.4) * 0.78) as f32;
            let gx = rx * 1.85;
            let gy = ry * 1.85;
            let gbx = gx.ceil() as isize;
            let gby = gy.ceil() as isize;

            for dy_i in -gby..=gby {
                let py = base_y + dy_i;
                if py < 0 || py >= h as isize {
                    continue;
                }
                let dy = (py as f64 + 0.5 - cy) / gy;
                let dy2 = dy * dy;
                if dy2 > 1.0 {
                    continue;
                }
                let row_off = (py as usize) * w;
                for dx_i in -gbx..=gbx {
                    let dx = ((base_x + dx_i) as f64 + 0.5 - cx) / gx;
                    let d2 = dx * dx + dy2;
                    if d2 > 1.0 {
                        continue;
                    }
                    let falloff = (-d2 * 3.2).exp() as f32;
                    if falloff <= 0.004 {
                        continue;
                    }
                    let px = (base_x + dx_i).rem_euclid(w as isize) as usize;
                    let idx = row_off + px;
                    hub_buf[idx] = screen_blend(hub_buf[idx], hub_amp * falloff);
                }
            }
        }
    }

    encode_rgb_png(w, h, &core_buf, &hub_buf)
}

fn display_hub_city(city: &str, country: &str) -> String {
    match (city, country) {
        ("Minato", "JP") => "Tokyo".to_string(),
        ("Randburg", "ZA") => "Johannesburg".to_string(),
        _ => city.to_string(),
    }
}

fn select_regional_peering_hubs(records: &[RawPeeringCityRecord]) -> Vec<PeeringHubLabel> {
    const REGION_QUOTAS: [(&str, usize); 6] = [
        ("North America", 2),
        ("South America", 2),
        ("Europe", 2),
        ("Africa", 2),
        ("Asia", 4),
        ("Oceania", 1),
    ];

    let mut picked: Vec<(PeeringHubLabel, f64)> = Vec::new();
    for (region_name, quota) in REGION_QUOTAS {
        let mut candidates: Vec<(PeeringHubLabel, f64)> = records
            .iter()
            .filter(|r| r.region == region_name && !r.city.is_empty())
            .filter_map(|r| {
                let [lon, lat] = r.coordinates?;
                if !lon.is_finite()
                    || !lat.is_finite()
                    || !(-180.0..=180.0).contains(&lon)
                    || !(-85.0..=85.0).contains(&lat)
                {
                    return None;
                }
                let cap = r.physical_capacity_tbps.max(0.0);
                let members = r.member_count.max(0.0);
                let fac = r.facility_count.max(0.0);
                let score = members + cap * 3.5 + fac * 1.5;
                if score <= 0.0 {
                    return None;
                }
                Some((
                    PeeringHubLabel {
                        city: display_hub_city(&r.city, &r.country),
                        country: r.country.clone(),
                        region: r.region.clone(),
                        lat,
                        lon,
                        capacity_tbps: (cap * 10.0).round() / 10.0,
                        member_count: members.round() as u32,
                        facility_count: fac.round() as u32,
                    },
                    score,
                ))
            })
            .collect();

        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));

        let mut region_count = 0usize;
        for (cand, score) in candidates {
            if region_count >= quota {
                break;
            }
            let cos_lat = cand.lat.to_radians().cos().abs().max(0.25);
            let too_close = picked.iter().any(|(existing, _)| {
                let dx = (existing.lon - cand.lon) * cos_lat;
                let dy = existing.lat - cand.lat;
                dx.hypot(dy) < 16.0
            });
            if too_close {
                continue;
            }
            picked.push((cand, score));
            region_count += 1;
        }
    }

    picked.into_iter().map(|(hub, _)| hub).collect()
}

fn fallback_region_for_geo(lat: f64, lon: f64) -> &'static str {
    if lon < -30.0 {
        if lat >= 12.0 {
            "North America"
        } else {
            "South America"
        }
    } else if (lon >= 110.0 && lat < -10.0) || (lon >= 150.0 && lat < 25.0) {
        "Oceania"
    } else if (-25.0..=52.0).contains(&lon) && lat < 36.0 {
        "Africa"
    } else if (-25.0..=45.0).contains(&lon) && lat >= 36.0 {
        "Europe"
    } else {
        "Asia"
    }
}

fn aggregate_regional_backbone(
    records: &[RawPeeringCityRecord],
    cables: &[RawCableFeature],
) -> Vec<RegionalBackboneSummary> {
    use std::collections::{HashMap, HashSet};

    const REGIONS: [&str; 6] = [
        "Europe",
        "Asia",
        "North America",
        "South America",
        "Africa",
        "Oceania",
    ];

    let mut peering_tbps: HashMap<&str, f64> = HashMap::new();
    let mut peering_members: HashMap<&str, f64> = HashMap::new();
    let mut facilities: HashMap<&str, f64> = HashMap::new();
    let mut country_to_region: HashMap<String, &str> = HashMap::new();

    for r in records {
        let Some(&region_static) = REGIONS.iter().find(|&&name| name == r.region) else {
            continue;
        };
        if !r.country_name.is_empty() {
            country_to_region.insert(r.country_name.to_lowercase(), region_static);
        }
        *peering_tbps.entry(region_static).or_insert(0.0) += r.physical_capacity_tbps.max(0.0);
        *peering_members.entry(region_static).or_insert(0.0) += r.member_count.max(0.0);
        *facilities.entry(region_static).or_insert(0.0) += r.facility_count.max(0.0);
    }

    let mut cable_sets: HashMap<&str, HashSet<String>> = HashMap::new();
    let mut lp_sets: HashMap<&str, HashSet<String>> = HashMap::new();

    for feat in cables {
        let props = &feat.properties;
        if props.is_planned {
            continue;
        }
        let cable_id = if !props.id.is_empty() {
            props.id.as_str()
        } else if !props.name.is_empty() {
            props.name.as_str()
        } else {
            continue;
        };
        let mut touched: HashSet<&str> = HashSet::new();
        for lp in &props.landing_points {
            let region = country_to_region
                .get(&lp.country.to_lowercase())
                .copied()
                .or_else(|| Some(fallback_region_for_geo(lp.lat?, lp.lng?)));
            let Some(reg) = region else {
                continue;
            };
            touched.insert(reg);
            let lp_key = if !lp.id.is_empty() {
                lp.id.clone()
            } else {
                lp.name.clone()
            };
            if !lp_key.is_empty() {
                lp_sets.entry(reg).or_default().insert(lp_key);
            }
        }
        for reg in touched {
            cable_sets
                .entry(reg)
                .or_default()
                .insert(cable_id.to_string());
        }
    }

    let mut out: Vec<RegionalBackboneSummary> = REGIONS
        .iter()
        .map(|&reg| RegionalBackboneSummary {
            region: reg.to_string(),
            peering_capacity_tbps: (peering_tbps.get(reg).copied().unwrap_or(0.0) * 10.0).round()
                / 10.0,
            peering_members: peering_members.get(reg).copied().unwrap_or(0.0).round() as u32,
            facility_count: facilities.get(reg).copied().unwrap_or(0.0).round() as u32,
            submarine_cables: cable_sets.get(reg).map_or(0, HashSet::len) as u32,
            landing_points: lp_sets.get(reg).map_or(0, HashSet::len) as u32,
        })
        .collect();

    out.sort_by(|a, b| b.peering_capacity_tbps.total_cmp(&a.peering_capacity_tbps));
    out
}

async fn fetch_all_cables(client: &reqwest::Client) -> Vec<RawCableFeature> {
    let Ok(resp) = client.get(ALL_CABLES_URL).send().await else {
        return Vec::new();
    };
    let Ok(resp) = resp.error_for_status() else {
        return Vec::new();
    };
    let Ok(bytes) = resp.bytes().await else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

async fn fetch_peering_cities(
    client: &reqwest::Client,
    year: u32,
) -> Result<(
    Vec<PeeringCityPoint>,
    f64,
    Vec<PeeringHubLabel>,
    Vec<RegionalBackboneSummary>,
)> {
    let url = format!("{TILE_BASE_URL}/{year}.json");
    let (resp_res, cables) = tokio::join!(client.get(&url).send(), fetch_all_cables(client));
    let resp = resp_res
        .with_context(|| format!("fetch {url}"))?
        .error_for_status()
        .with_context(|| format!("status for {url}"))?;
    let bytes = resp.bytes().await.with_context(|| format!("read {url}"))?;
    let records: Vec<RawPeeringCityRecord> =
        serde_json::from_slice(&bytes).with_context(|| format!("parse {url}"))?;

    let hubs = select_regional_peering_hubs(&records);
    let regional_backbone = aggregate_regional_backbone(&records, &cables);

    let mut points = Vec::with_capacity(records.len());
    let mut max_score = 100.0_f64;
    for rec in records {
        let score = rec.member_count.max(0.0)
            + rec.physical_capacity_tbps.max(0.0) * 3.5
            + rec.facility_count.max(0.0) * 1.5;
        if score <= 0.0 {
            continue;
        }
        let Some([lon, lat]) = rec.coordinates else {
            continue;
        };
        if !lon.is_finite()
            || !lat.is_finite()
            || !(-180.0..=180.0).contains(&lon)
            || !(-85.0..=85.0).contains(&lat)
        {
            continue;
        }
        if score > max_score {
            max_score = score;
        }
        points.push(PeeringCityPoint { lon, lat, score });
    }
    Ok((points, max_score, hubs, regional_backbone))
}

/// Rasterize map.kmcd.dev peering cities onto a 4096x2048 equirectangular RGB PNG.
/// R channel = crisp IXP hub core, G channel = soft Tier-1 peering halo.
pub fn rasterize_peering_cities_png(
    cities: &[PeeringCityPoint],
    max_score: f64,
) -> Result<Vec<u8>> {
    let w = CITY_MAP_WIDTH;
    let h = CITY_MAP_HEIGHT;
    let mut core_buf = vec![0.0_f32; w * h];
    let mut hub_buf = vec![0.0_f32; w * h];

    let ln_min = 1.0_f64.ln();
    let ln_max = max_score.max(1200.0).ln();
    let ln_span = (ln_max - ln_min).max(1.0);

    for city in cities {
        let t = ((city.score.max(1.0).ln() - ln_min) / ln_span).clamp(0.0, 1.0);
        let r = 1.65 + (8.50 - 1.65) * t.powf(1.35);
        let cos_lat = city.lat.to_radians().cos().abs().max(0.28);
        let rx = r / cos_lat;
        let ry = r;

        let cx = ((city.lon + 180.0) / 360.0) * (w as f64);
        let cy = ((90.0 - city.lat) / 180.0) * (h as f64);

        let core_amp = (0.55 + 0.45 * t.powf(0.8)) as f32;
        let bound_x = (rx * 1.35).ceil() as isize;
        let bound_y = (ry * 1.35).ceil() as isize;
        let base_x = cx.floor() as isize;
        let base_y = cy.floor() as isize;

        for dy_i in -bound_y..=bound_y {
            let py = base_y + dy_i;
            if py < 0 || py >= h as isize {
                continue;
            }
            let dy = (py as f64 + 0.5 - cy) / ry;
            let dy2 = dy * dy;
            if dy2 > 1.7 {
                continue;
            }
            let row_off = (py as usize) * w;
            for dx_i in -bound_x..=bound_x {
                let dx = ((base_x + dx_i) as f64 + 0.5 - cx) / rx;
                let d2 = dx * dx + dy2;
                if d2 > 1.7 {
                    continue;
                }
                let falloff = smoothstep(1.22, 0.25, d2.sqrt()) as f32;
                if falloff <= 0.001 {
                    continue;
                }
                let px = (base_x + dx_i).rem_euclid(w as isize) as usize;
                let idx = row_off + px;
                core_buf[idx] = screen_blend(core_buf[idx], core_amp * falloff);
            }
        }

        if t > 0.12 {
            let hub_t = (t - 0.12) / 0.88;
            let hub_amp = (hub_t.powf(1.1) * 0.96) as f32;
            let gx = rx * 2.6;
            let gy = ry * 2.6;
            let gbx = gx.ceil() as isize;
            let gby = gy.ceil() as isize;

            for dy_i in -gby..=gby {
                let py = base_y + dy_i;
                if py < 0 || py >= h as isize {
                    continue;
                }
                let dy = (py as f64 + 0.5 - cy) / gy;
                let dy2 = dy * dy;
                if dy2 > 1.0 {
                    continue;
                }
                let row_off = (py as usize) * w;
                for dx_i in -gbx..=gbx {
                    let dx = ((base_x + dx_i) as f64 + 0.5 - cx) / gx;
                    let d2 = dx * dx + dy2;
                    if d2 > 1.0 {
                        continue;
                    }
                    let falloff = (-d2 * 2.4).exp() as f32;
                    if falloff <= 0.004 {
                        continue;
                    }
                    let px = (base_x + dx_i).rem_euclid(w as isize) as usize;
                    let idx = row_off + px;
                    hub_buf[idx] = screen_blend(hub_buf[idx], hub_amp * falloff);
                }
            }
        }
    }

    encode_rgb_png(w, h, &core_buf, &hub_buf)
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(chunk_type);
    hasher.update(data);
    out.extend_from_slice(&hasher.finalize().to_be_bytes());
}

fn encode_rgb_png(w: usize, h: usize, r_buf: &[f32], g_buf: &[f32]) -> Result<Vec<u8>> {
    let mut raw = Vec::with_capacity(h * (1 + w * 3));
    for y in 0..h {
        raw.push(0u8); // Filter type 0 (None): compresses great on sparse black backgrounds
        let row = y * w;
        for x in 0..w {
            let idx = row + x;
            let r = (r_buf[idx].clamp(0.0, 1.0) * 255.0).round() as u8;
            let g = (g_buf[idx].clamp(0.0, 1.0) * 255.0).round() as u8;
            raw.push(r);
            raw.push(g);
            raw.push(0);
        }
    }

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&raw)?;
    let idat = encoder.finish()?;

    let mut png = Vec::with_capacity(idat.len() + 64);
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(2); // color type: RGB
    ihdr.push(0); // compression
    ihdr.push(0); // filter
    ihdr.push(0); // interlace
    write_png_chunk(&mut png, b"IHDR", &ihdr);
    write_png_chunk(&mut png, b"IDAT", &idat);
    write_png_chunk(&mut png, b"IEND", &[]);

    Ok(png)
}

pub fn spawn_city_ips_refresh_task(cache: CityIpsCache, db_dir: String) {
    let cache_path: PathBuf = Path::new(&db_dir).join(CACHE_FILENAME);
    let peering_cache_path: PathBuf = Path::new(&db_dir).join(PEERING_CACHE_FILENAME);
    let hubs_cache_path: PathBuf = Path::new(&db_dir).join(PEERING_HUBS_FILENAME);
    let regional_cache_path: PathBuf = Path::new(&db_dir).join(REGIONAL_BACKBONE_FILENAME);

    let mut min_remaining: Option<Duration> = None;
    if let Some((png_bytes, age)) = load_cached_png(&cache_path) {
        info!(
            "Loaded cached city IP map ({} KB, age {}m) from {:?}",
            png_bytes.len() / 1024,
            age.as_secs() / 60,
            cache_path
        );
        cache.set_png(png_bytes);
        min_remaining = Some(REFRESH_INTERVAL.saturating_sub(age));
    }
    if let Some((png_bytes, age)) = load_cached_png(&peering_cache_path) {
        info!(
            "Loaded cached peering cities map ({} KB, age {}m) from {:?}",
            png_bytes.len() / 1024,
            age.as_secs() / 60,
            peering_cache_path
        );
        cache.set_peering_png(png_bytes);
        let rem = REFRESH_INTERVAL.saturating_sub(age);
        min_remaining = Some(match min_remaining {
            Some(prev) => prev.min(rem),
            None => rem,
        });
    } else {
        min_remaining = None;
    }
    if let Some((hubs, age)) = load_cached_hubs(&hubs_cache_path) {
        cache.set_peering_hubs(hubs);
        let rem = REFRESH_INTERVAL.saturating_sub(age);
        min_remaining = Some(match min_remaining {
            Some(prev) => prev.min(rem),
            None => rem,
        });
    } else {
        min_remaining = None;
    }
    if let Some((regions, age)) = load_cached_regional_backbone(&regional_cache_path) {
        cache.set_regional_backbone(regions);
        let rem = REFRESH_INTERVAL.saturating_sub(age);
        min_remaining = Some(match min_remaining {
            Some(prev) => prev.min(rem),
            None => rem,
        });
    } else {
        min_remaining = None;
    }

    let initial_delay = min_remaining.unwrap_or(Duration::from_secs(2));

    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .user_agent("livemap.kmcd.dev/1.0")
            .timeout(Duration::from_secs(45))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                warn!("Failed to build HTTP client for city IP rasterizer: {}", e);
                return;
            }
        };

        if !initial_delay.is_zero() {
            tokio::time::sleep(initial_delay).await;
        }

        loop {
            match fetch_all_cities(&client).await {
                Ok((cities, max_ips, year)) => {
                    let count = cities.len();
                    let peering_res = fetch_peering_cities(&client, year).await;

                    let raster_res = tokio::task::spawn_blocking(move || {
                        let city_png = rasterize_cities_png(&cities, max_ips)?;
                        let peering_bundle = match peering_res {
                            Ok((peering_pts, max_score, hubs, regional)) => {
                                let png = rasterize_peering_cities_png(&peering_pts, max_score)?;
                                let hubs_json = serde_json::to_vec(&hubs)?;
                                let regional_json = serde_json::to_vec(&regional)?;
                                Some((
                                    peering_pts.len(),
                                    png,
                                    hubs,
                                    hubs_json,
                                    regional,
                                    regional_json,
                                ))
                            }
                            Err(e) => {
                                warn!("Failed to fetch peering cities JSON: {}", e);
                                None
                            }
                        };
                        Ok::<
                            (
                                Vec<u8>,
                                Option<(
                                    usize,
                                    Vec<u8>,
                                    Vec<PeeringHubLabel>,
                                    Vec<u8>,
                                    Vec<RegionalBackboneSummary>,
                                    Vec<u8>,
                                )>,
                            ),
                            anyhow::Error,
                        >((city_png, peering_bundle))
                    })
                    .await;

                    match raster_res {
                        Ok(Ok((png_vec, peering_opt))) => {
                            if let Err(e) = save_cached_png(&cache_path, &png_vec) {
                                warn!("Failed to persist city IP PNG to {:?}: {}", cache_path, e);
                            }
                            let kb = png_vec.len() / 1024;
                            cache.set_png(Bytes::from(png_vec));

                            if let Some((p_count, p_vec, hubs, hubs_vec, regional, regional_vec)) =
                                peering_opt
                            {
                                if let Err(e) = save_cached_png(&peering_cache_path, &p_vec) {
                                    warn!(
                                        "Failed to persist peering cities PNG to {:?}: {}",
                                        peering_cache_path, e
                                    );
                                }
                                if let Err(e) = save_cached_file(&hubs_cache_path, &hubs_vec) {
                                    warn!(
                                        "Failed to persist peering hubs cache to {:?}: {}",
                                        hubs_cache_path, e
                                    );
                                }
                                if let Err(e) =
                                    save_cached_file(&regional_cache_path, &regional_vec)
                                {
                                    warn!(
                                        "Failed to persist regional backbone cache to {:?}: {}",
                                        regional_cache_path, e
                                    );
                                }
                                let p_kb = p_vec.len() / 1024;
                                let hub_count = hubs.len();
                                cache.set_peering_png(Bytes::from(p_vec));
                                cache.set_peering_hubs(hubs);
                                cache.set_regional_backbone(regional);
                                info!(
                                    "Refreshed map.kmcd.dev rasters (year {}: {} IP cities {} KB, {} peering cities {} KB, {} hubs)",
                                    year, count, kb, p_count, p_kb, hub_count
                                );
                            } else {
                                info!(
                                    "Refreshed city IP raster ({} cities, year {}, {} KB)",
                                    count, year, kb
                                );
                            }
                            tokio::time::sleep(REFRESH_INTERVAL).await;
                        }
                        Ok(Err(e)) => {
                            warn!("Failed to rasterize map.kmcd.dev PNGs: {}", e);
                            tokio::time::sleep(RETRY_INTERVAL).await;
                        }
                        Err(e) => {
                            warn!("City IP rasterization task failed: {}", e);
                            tokio::time::sleep(RETRY_INTERVAL).await;
                        }
                    }
                }
                Err(e) => {
                    warn!("Failed to fetch map.kmcd.dev city IP tiles: {}", e);
                    tokio::time::sleep(RETRY_INTERVAL).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rasterize_cities_produces_valid_png() {
        let sample = vec![
            CityIpPoint {
                lon: -73.9249,
                lat: 40.6943,
                ips: 83_261_362,
            },
            CityIpPoint {
                lon: -0.1275,
                lat: 51.5072,
                ips: 58_431_055,
            },
            CityIpPoint {
                lon: 139.7514,
                lat: 35.6581,
                ips: 1_024,
            },
        ];
        let png = rasterize_cities_png(&sample, 83_261_362).expect("rasterize PNG");
        assert!(png.len() > 64);
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn test_rasterize_peering_cities_produces_valid_png() {
        let sample = vec![
            PeeringCityPoint {
                lon: 4.8936,
                lat: 52.3728,
                score: 1618.0,
            },
            PeeringCityPoint {
                lon: -46.6333,
                lat: -23.55,
                score: 910.0,
            },
        ];
        let png = rasterize_peering_cities_png(&sample, 1618.0).expect("rasterize peering PNG");
        assert!(png.len() > 64);
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
    }
}
