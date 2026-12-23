import { volatilityLeaders, volatilityTone } from '../engine/choropleth';
import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { VolatileCountryItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import {
  CountryLabelsOverlay,
  MAJOR_COUNTRY_CODES,
  type CountryLabelSpec,
} from './CountryLabelsOverlay';

interface VolatilityLabelsOverlayProps {
  volatileCountries: VolatileCountryItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Highlights the top 5 most volatile countries alongside major internet economies
 * whenever the Regional Volatility lens is active.
 */
export function VolatilityLabelsOverlay({
  volatileCountries,
  visible,
  camera,
  mapScale,
  aspect,
}: VolatilityLabelsOverlayProps) {
  if (!visible || volatileCountries.length === 0) return null;

  const byCode = new Map<string, VolatileCountryItem>();
  for (const c of volatilityLeaders(volatileCountries)) {
    const code = c.countryCode.toUpperCase();
    if (!COUNTRY_CENTROIDS[code]) continue;
    if (c.percentage <= 0) continue;
    byCode.set(code, { ...c, countryCode: code });
  }

  if (byCode.size === 0) return null;

  const topVolatile = Array.from(byCode.values())
    .sort((a, b) => b.percentage - a.percentage)
    .slice(0, 5);

  const items: CountryLabelSpec[] = [];
  const seen = new Set<string>();

  for (const c of topVolatile) {
    seen.add(c.countryCode);
    items.push({
      code: c.countryCode,
      subtitle: `${c.percentage.toFixed(1)}%`,
      tone: volatilityTone(c.percentage),
    });
  }

  for (const code of MAJOR_COUNTRY_CODES) {
    if (seen.has(code)) continue;
    const stat = byCode.get(code);
    if (!stat) continue;
    seen.add(code);
    items.push({
      code,
      subtitle: `${stat.percentage.toFixed(1)}%`,
      tone: volatilityTone(stat.percentage),
    });
  }

  return (
    <CountryLabelsOverlay large items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
