use lru::LruCache;
use maxminddb::Reader;
use parking_lot::Mutex;
use std::net::IpAddr;
use std::num::NonZeroUsize;
use std::sync::Arc;

const GEO_CACHE_SHARDS: usize = 64;
const GEO_CACHE_SHARD_CAP: usize = 4096; // 262,144 total cached IPs

#[derive(Clone)]
pub struct GeoData {
    pub lat: f32,
    pub lon: f32,
    pub city: Option<Arc<String>>,
    pub country: Option<Arc<String>>,
}

pub struct Geolocation {
    pub readers: Vec<Reader<Vec<u8>>>,
    cache: Vec<Mutex<LruCache<IpAddr, Option<GeoData>>>>,
}

#[inline]
fn shard_index_for_ip(ip: IpAddr) -> usize {
    let h: u64 = match ip {
        IpAddr::V4(v4) => {
            let mut x = u32::from(v4) as u64;
            x = (x ^ (x >> 16)).wrapping_mul(0x45d9f3b);
            x ^ (x >> 16)
        }
        IpAddr::V6(v6) => {
            let bits = u128::from(v6);
            let mut x = (bits as u64) ^ ((bits >> 64) as u64);
            x ^= x >> 30;
            x = x.wrapping_mul(0xbf58476d1ce4e5b9);
            x ^= x >> 27;
            x
        }
    };
    (h as usize) & (GEO_CACHE_SHARDS - 1)
}

impl Geolocation {
    pub fn new(paths: Vec<String>) -> Self {
        let mut readers = Vec::new();
        for path in paths {
            if let Ok(reader) = Reader::open_readfile(path.clone()) {
                readers.push(reader);
            } else {
                log::warn!("Failed to load MMDB from path: {}", path);
            }
        }
        let mut cache = Vec::with_capacity(GEO_CACHE_SHARDS);
        let cap = NonZeroUsize::new(GEO_CACHE_SHARD_CAP).unwrap();
        for _ in 0..GEO_CACHE_SHARDS {
            cache.push(Mutex::new(LruCache::new(cap)));
        }
        Self { readers, cache }
    }

    fn lookup_uncached(&self, ip: IpAddr) -> Option<GeoData> {
        for reader in &self.readers {
            if let Ok(result) = reader.lookup(ip) {
                if let Ok(city_data) = result.decode::<maxminddb::geoip2::City>() {
                    let city_data = city_data?;

                    let lat = city_data.location.latitude? as f32;
                    let lon = city_data.location.longitude? as f32;

                    let city = city_data
                        .city
                        .names
                        .english
                        .map(|s| Arc::new(s.to_string()));

                    let country = city_data.country.iso_code.map(|s| Arc::new(s.to_string()));

                    return Some(GeoData {
                        lat,
                        lon,
                        city,
                        country,
                    });
                }
            }
        }
        None
    }

    pub fn lookup(&self, ip: IpAddr) -> Option<GeoData> {
        if self.readers.is_empty() {
            return None;
        }
        let shard = &self.cache[shard_index_for_ip(ip)];
        if let Some(cached) = shard.lock().get(&ip) {
            return cached.clone();
        }

        let res = self.lookup_uncached(ip);
        shard.lock().put(ip, res.clone());
        res
    }

    pub fn lookup_country_uncached(&self, ip: IpAddr) -> Option<String> {
        for reader in &self.readers {
            if let Ok(result) = reader.lookup(ip)
                && let Ok(Some(country_data)) = result.decode::<maxminddb::geoip2::Country>()
                && let Some(iso) = country_data.country.iso_code
            {
                return Some(iso.to_uppercase());
            }
        }
        None
    }
}
