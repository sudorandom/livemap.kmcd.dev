import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { CountryNetworkStatItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import {
  CountryLabelsOverlay,
  MAJOR_COUNTRY_CODES,
  type CountryLabelSpec,
} from './CountryLabelsOverlay';

interface Ipv6LabelsOverlayProps {
  countryStats: CountryNetworkStatItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Highlights top IPv6 adoption leaders alongside major internet economies.
 */
export function Ipv6LabelsOverlay({
  countryStats,
  visible,
  camera,
  mapScale,
  aspect,
}: Ipv6LabelsOverlayProps) {
  if (!visible || countryStats.length === 0) return null;

  const statsByCode = new Map<string, { code: string; total: number; sharePct: number }>();
  for (const c of countryStats) {
    const code = c.countryCode.toUpperCase();
    if (!COUNTRY_CENTROIDS[code]) continue;
    const total = c.ipv4Prefixes + c.ipv6Prefixes;
    if (total < 10) continue;
    statsByCode.set(code, {
      code,
      total,
      sharePct: (c.ipv6Prefixes / total) * 100,
    });
  }

  const topLeaders = Array.from(statsByCode.values())
    .filter((c) => c.total >= 50 && c.sharePct > 0)
    .sort((a, b) => b.sharePct - a.sharePct)
    .slice(0, 4);

  const items: CountryLabelSpec[] = [];
  const seen = new Set<string>();

  for (const leader of topLeaders) {
    seen.add(leader.code);
    items.push({
      code: leader.code,
      subtitle: `${leader.sharePct.toFixed(1)}%`,
      tone: 'cyan',
    });
  }

  for (const code of MAJOR_COUNTRY_CODES) {
    if (seen.has(code)) continue;
    const stat = statsByCode.get(code);
    if (!stat) continue;
    seen.add(code);
    items.push({
      code,
      subtitle: `${stat.sharePct.toFixed(1)}%`,
      tone: 'indigo',
    });
  }

  return (
    <CountryLabelsOverlay large items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
