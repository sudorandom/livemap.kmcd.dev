import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { CountryNetworkStatItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import {
  CountryLabelsOverlay,
  MAJOR_COUNTRY_CODES,
  type CountryLabelSpec,
} from './CountryLabelsOverlay';

interface RpkiLabelsOverlayProps {
  countryStats: CountryNetworkStatItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

function formatValidShare(percent: number): string {
  return `${percent.toFixed(1)}% valid`;
}

/**
 * Highlights top highest and bottom lowest RPKI valid-share countries
 * alongside major internet economies (US, JP, CN, IN, DE, FR, NL, BR, GB, AU)
 * on the RPKI Route Security lens.
 */
export function RpkiLabelsOverlay({
  countryStats,
  visible,
  camera,
  mapScale,
  aspect,
}: RpkiLabelsOverlayProps) {
  if (!visible || countryStats.length === 0) return null;

  const byCode = new Map<string, { code: string; total: number; validPct: number }>();
  for (const c of countryStats) {
    const code = c.countryCode.toUpperCase();
    if (!COUNTRY_CENTROIDS[code]) continue;
    const total = c.rpkiValid + c.rpkiInvalid + c.rpkiNotFound;
    if (total < 10) continue;
    byCode.set(code, {
      code,
      total,
      validPct: (c.rpkiValid / total) * 100,
    });
  }

  const eligible = Array.from(byCode.values()).filter((c) => c.total >= 50);
  if (eligible.length === 0) return null;

  const topLeaders = [...eligible].sort((a, b) => b.validPct - a.validPct).slice(0, 4);
  const bottomLaggards = [...eligible].sort((a, b) => a.validPct - b.validPct).slice(0, 4);

  const items: CountryLabelSpec[] = [];
  const seen = new Set<string>();

  for (const c of topLeaders) {
    seen.add(c.code);
    items.push({
      code: c.code,
      subtitle: formatValidShare(c.validPct),
      tone: 'emerald',
    });
  }

  for (const c of bottomLaggards) {
    if (seen.has(c.code)) continue;
    seen.add(c.code);
    items.push({
      code: c.code,
      subtitle: formatValidShare(c.validPct),
      tone: 'rose',
    });
  }

  for (const code of MAJOR_COUNTRY_CODES) {
    if (seen.has(code)) continue;
    const stat = byCode.get(code);
    if (!stat) continue;
    seen.add(code);
    items.push({
      code,
      subtitle: formatValidShare(stat.validPct),
      tone: stat.validPct >= 60 ? 'emerald' : 'amber',
    });
  }

  return (
    <CountryLabelsOverlay large items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
