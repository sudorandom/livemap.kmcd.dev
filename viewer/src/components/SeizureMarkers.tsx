import { useMemo } from 'react';
import { seizureCountryTotals } from '../engine/choropleth';
import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { SeizureItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { CountryLabelsOverlay, type CountryLabelSpec } from './CountryLabelsOverlay';

interface SeizureMarkersProps {
  seizures: SeizureItem[];
  visible?: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Labels the top former hosting countries during the Law Enforcement Seizures
 * choropleth lens, keeping the map clear of dense connector lines.
 */
export function SeizureMarkers({
  seizures,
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

  if (!visible || items.length === 0) return null;

  return (
    <CountryLabelsOverlay large items={items} camera={camera} mapScale={mapScale} aspect={aspect} />
  );
}
