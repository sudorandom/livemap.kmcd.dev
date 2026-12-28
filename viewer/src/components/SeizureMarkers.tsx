import { useMemo } from 'react';
import { seizureCountryTotals } from '../engine/choropleth';
import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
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

/**
 * Renders unified, collision-free country callouts combining BGP IP seizures (amber)
 * and ICANN CZDS DNS domain seizures (cyan) into a single clean label per country.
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
    if (!visible || (seizures.length === 0 && dnsAgencies.length === 0)) return [];

    const byCode = new Map<string, { blocks: number; domains: number }>();
    for (const c of seizureCountryTotals(seizures)) {
      const code = c.code.toUpperCase();
      if (!COUNTRY_CENTROIDS[code]) continue;
      const cur = byCode.get(code) ?? { blocks: 0, domains: 0 };
      cur.blocks += c.blocks;
      byCode.set(code, cur);
    }
    for (const a of dnsAgencies) {
      if (a.domainCount <= 0) continue;
      const code = (a.agencyCountry || '').trim().toUpperCase();
      if (!code || !COUNTRY_CENTROIDS[code]) continue;
      const cur = byCode.get(code) ?? { blocks: 0, domains: 0 };
      cur.domains += a.domainCount;
      byCode.set(code, cur);
    }

    const ranked = [...byCode.entries()]
      .map(([code, v]) => ({
        code,
        blocks: v.blocks,
        domains: v.domains,
        // Ensure countries with both BGP and DNS (or major DNS hubs) rank cleanly at the top
        score: v.blocks * 3 + v.domains,
      }))
      .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code))
      .slice(0, 7);

    return ranked.map((c): CountryLabelSpec => {
      const blocksText = `${c.blocks.toLocaleString('en-US')} ${c.blocks === 1 ? 'block' : 'blocks'}`;
      const domainsText = `${c.domains.toLocaleString('en-US')} ${c.domains === 1 ? 'domain' : 'domains'}`;
      if (c.blocks > 0 && c.domains > 0) {
        return {
          code: c.code,
          subtitle: blocksText,
          tone: 'amber',
          secondarySubtitle: domainsText,
          secondaryTone: 'cyan',
        };
      }
      if (c.domains > 0) {
        return {
          code: c.code,
          subtitle: domainsText,
          tone: 'cyan',
        };
      }
      return {
        code: c.code,
        subtitle: blocksText,
        tone: 'amber',
      };
    });
  }, [seizures, dnsAgencies, visible]);

  if (!visible || items.length === 0) return null;

  return (
    <CountryLabelsOverlay large items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
