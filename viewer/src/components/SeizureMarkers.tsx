import { useMemo } from 'react';
import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import { countryNameFromCode, type SeizureItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { MapCallouts } from './MapCallouts';

interface SeizureMarkersProps {
  seizures: SeizureItem[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

interface CountrySeizureSummary {
  countryCode: string;
  prefixCount: number;
  topCity: string;
  lat: number;
  lon: number;
  agencyLabel: string;
}

function shortAgencyLabel(s: SeizureItem): string {
  const org = (s.agencyOrg || '').trim();
  if (org && org.length <= 16) return org;
  const name = (s.agencyName || '').trim();
  const paren = name.match(/\(([A-Z0-9-]{2,10})\)/);
  if (paren) return paren[1];
  if (name.length <= 18 && name) return name;
  return `AS${s.agencyAsn}`;
}

export function SeizureMarkers({ seizures, camera, mapScale, aspect }: SeizureMarkersProps) {
  const countrySummaries = useMemo(() => {
    const byCountry = new Map<string, CountrySeizureSummary>();

    for (const s of seizures) {
      const agencyLabel = shortAgencyLabel(s);
      const locs = Array.isArray(s.locations) && s.locations.length > 0
        ? s.locations
        : (s.countries || [])
            .map((cc) => {
              const c = COUNTRY_CENTROIDS[cc.toUpperCase()];
              return c ? { city: '', country: cc.toUpperCase(), lat: c[0], lon: c[1], prefixCount: 1 } : null;
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);

      for (const loc of locs) {
        const cc = (loc.country || '').trim().toUpperCase();
        if (!cc) continue;
        let entry = byCountry.get(cc);
        if (!entry) {
          const centroid = COUNTRY_CENTROIDS[cc];
          entry = {
            countryCode: cc,
            prefixCount: 0,
            topCity: loc.city || '',
            lat: centroid ? centroid[0] : loc.lat,
            lon: centroid ? centroid[1] : loc.lon,
            agencyLabel,
          };
          byCountry.set(cc, entry);
        }
        entry.prefixCount += loc.prefixCount || 1;
        if (!entry.topCity && loc.city) {
          entry.topCity = loc.city;
        }
      }
    }

    return [...byCountry.values()].sort(
      (a, b) => b.prefixCount - a.prefixCount || a.countryCode.localeCompare(b.countryCode),
    );
  }, [seizures]);

  if (!seizures.length || !countrySummaries.length) return null;

  const anchors = countrySummaries.map((c) => {
    const pt = geoToViewportPercent(c.lat, c.lon, camera, mapScale, aspect);
    const title = countryNameFromCode(c.countryCode);
    const blocks = `${c.prefixCount.toLocaleString('en-US')} ${c.prefixCount === 1 ? 'block' : 'blocks'}`;
    return {
      id: c.countryCode,
      height: 2.35,
      hasLocation: !!pt,
      xPct: pt?.xPct ?? 0,
      yPct: pt?.yPct ?? 0,
      label: [title, blocks, c.topCity, `Seized by ${c.agencyLabel}`].filter(Boolean).join(', '),
      pin: (
        <svg viewBox="0 0 24 24" className="block w-full drop-shadow-[0_0_4px_#f6c453]">
          <circle cx="12" cy="12" r="8.5" fill="#1b160b" stroke="#f6c453" strokeWidth="2" />
          <circle cx="12" cy="12" r="3.6" fill="#ffe18c" />
        </svg>
      ),
      content: (
        <>
          <div className="flex items-baseline justify-between gap-[0.45em] font-bold">
            <span className="font-display text-white truncate">{title}</span>
            <span className="shrink-0 font-mono-num text-[0.86em] font-semibold text-[#ffe18c]">
              {blocks}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-[0.45em] text-[0.82em] leading-[1.2]">
            <span className="text-[#c7d7eb] truncate">{c.topCity || 'Former hosting'}</span>
            <span className="shrink-0 font-mono-num font-semibold text-[#f6c453]/90">
              {c.agencyLabel}
            </span>
          </div>
        </>
      ),
    };
  });

  return (
    <MapCallouts
      anchors={anchors}
      aspect={aspect}
      accent="#f6c453"
      cardClassName="border-[#f6c453]/65 bg-[#121626]/95"
      ranking="former hosting countries"
    />
  );
}
