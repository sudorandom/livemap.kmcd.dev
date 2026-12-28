import { useMemo } from 'react';
import { seizureCountryTotals } from '../engine/choropleth';
import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import type { DnsSeizureAgencyItem, SeizureItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { CountryLabelsOverlay, type CountryLabelSpec } from './CountryLabelsOverlay';

interface SeizureMarkersProps {
  seizures: SeizureItem[];
  dnsAgencies?: DnsSeizureAgencyItem[];
  visible?: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

interface DnsHubPin {
  key: string;
  city: string;
  agencies: string[];
  domainCount: number;
  xPct: number;
  yPct: number;
}

/**
 * Labels the top former hosting countries during the Law Enforcement Seizures
 * choropleth lens (amber) and renders city-grouped DNS domain seizure pins (cyan)
 * for law enforcement sinkhole takedowns discovered via ICANN CZDS.
 */
export function SeizureMarkers({
  seizures,
  dnsAgencies = [],
  visible = true,
  camera,
  mapScale,
  aspect,
}: SeizureMarkersProps) {
  const items = useMemo<CountryLabelSpec[]>(() => {
    if (!visible || seizures.length === 0) return [];
    const ranked = seizureCountryTotals(seizures).filter((c) => Boolean(COUNTRY_CENTROIDS[c.code]));
    return ranked.slice(0, 7).map((c) => ({
      code: c.code,
      subtitle: `${c.blocks.toLocaleString('en-US')} ${c.blocks === 1 ? 'block' : 'blocks'}`,
      tone: 'amber',
    }));
  }, [seizures, visible]);

  const dnsPins = useMemo<DnsHubPin[]>(() => {
    if (!visible || dnsAgencies.length === 0) return [];
    const byCity = new Map<
      string,
      { city: string; lat: number; lon: number; agencies: string[]; domainCount: number }
    >();
    for (const a of dnsAgencies) {
      if (a.domainCount <= 0 || (a.lat === 0 && a.lon === 0)) continue;
      const cityKey = (a.city || a.agencyCountry || a.agency).trim();
      const existing = byCity.get(cityKey);
      if (existing) {
        existing.domainCount += a.domainCount;
        if (!existing.agencies.includes(a.agency)) {
          existing.agencies.push(a.agency);
        }
      } else {
        byCity.set(cityKey, {
          city: cityKey,
          lat: a.lat,
          lon: a.lon,
          agencies: [a.agency],
          domainCount: a.domainCount,
        });
      }
    }

    const pins: DnsHubPin[] = [];
    for (const [key, entry] of byCity.entries()) {
      const pt = geoToViewportPercent(entry.lat, entry.lon, camera, mapScale, aspect);
      if (!pt) continue;
      pins.push({
        key,
        city: entry.city,
        agencies: entry.agencies,
        domainCount: entry.domainCount,
        xPct: pt.xPct,
        yPct: pt.yPct,
      });
    }
    return pins.sort((a, b) => b.domainCount - a.domainCount).slice(0, 5);
  }, [dnsAgencies, visible, camera, mapScale, aspect]);

  if (!visible || (items.length === 0 && dnsPins.length === 0)) return null;

  return (
    <>
      {items.length > 0 && (
        <CountryLabelsOverlay
          large
          items={items}
          camera={camera}
          mapScale={mapScale}
          aspect={aspect}
        />
      )}

      {dnsPins.length > 0 && (
        <div className="absolute inset-0 pointer-events-none overflow-hidden" aria-hidden="true">
          {dnsPins.map((pin) => {
            const agencyLine =
              pin.agencies.length <= 2
                ? pin.agencies.join(' · ')
                : `${pin.agencies.slice(0, 2).join(' · ')} +${pin.agencies.length - 2}`;
            return (
              <div
                key={pin.key}
                className="absolute"
                style={{
                  left: `${pin.xPct.toFixed(2)}%`,
                  top: `${pin.yPct.toFixed(2)}%`,
                }}
              >
                <span
                  className="block w-[0.58rem] h-[0.58rem] rounded-full -translate-x-1/2 -translate-y-1/2 bg-[#38bdf8] border border-[#e0f2fe]"
                  style={{
                    boxShadow: '0 0 12px rgba(56, 189, 248, 0.9), 0 0 24px rgba(56, 189, 248, 0.4)',
                  }}
                />
                <div
                  className="absolute left-[0.55rem] top-0 -translate-y-1/2 rounded-[0.38rem] px-[0.58rem] py-[0.26rem] whitespace-nowrap"
                  style={{
                    background: 'rgba(6, 16, 30, 0.86)',
                    border: '1px solid rgba(56, 189, 248, 0.45)',
                    boxShadow: '0 8px 22px rgba(0, 0, 0, 0.55)',
                  }}
                >
                  <div className="flex items-baseline gap-[0.4rem]">
                    <span className="font-mono-num text-[0.68rem] font-bold uppercase tracking-[0.06em] text-[#7dd3fc]">
                      DNS
                    </span>
                    <span className="font-display text-[0.84rem] font-bold text-[#f0f9ff] leading-tight">
                      {pin.domainCount.toLocaleString('en-US')}{' '}
                      {pin.domainCount === 1 ? 'domain' : 'domains'}
                    </span>
                  </div>
                  <div className="text-[0.72rem] text-[#bae6fd] leading-tight mt-[0.06rem]">
                    {agencyLine}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
