import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { CountryNetworkStatItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { CountryLabelsOverlay, type CountryLabelSpec } from './CountryLabelsOverlay';

interface RpkiLabelsOverlayProps {
  countryStats: CountryNetworkStatItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Highlights the top 5 highest and bottom 5 lowest RPKI valid share countries
 * (among countries with >= 50 routed prefixes) on the RPKI Route Security lens.
 */
export function RpkiLabelsOverlay({
  countryStats,
  visible,
  camera,
  mapScale,
  aspect,
}: RpkiLabelsOverlayProps) {
  if (!visible || countryStats.length === 0) return null;

  const eligible: { code: string; validPct: number }[] = [];
  for (const c of countryStats) {
    const code = c.countryCode.toUpperCase();
    if (!COUNTRY_CENTROIDS[code]) continue;
    const total = c.rpkiValid + c.rpkiInvalid + c.rpkiNotFound;
    if (total < 50) continue;
    eligible.push({
      code,
      validPct: (c.rpkiValid / total) * 100,
    });
  }

  if (eligible.length === 0) return null;

  const sortedDesc = [...eligible].sort((a, b) => b.validPct - a.validPct);
  const topFive = sortedDesc.slice(0, 5);
  const bottomFive = [...eligible]
    .sort((a, b) => a.validPct - b.validPct)
    .slice(0, 5);

  const items: CountryLabelSpec[] = [];
  const seen = new Set<string>();

  for (const c of topFive) {
    seen.add(c.code);
    items.push({
      code: c.code,
      subtitle: `${c.validPct.toFixed(1)}%`,
      tone: 'emerald',
    });
  }

  for (const c of bottomFive) {
    if (seen.has(c.code)) continue;
    seen.add(c.code);
    items.push({
      code: c.code,
      subtitle: `${c.validPct.toFixed(1)}%`,
      tone: 'rose',
    });
  }

  return (
    <CountryLabelsOverlay items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
