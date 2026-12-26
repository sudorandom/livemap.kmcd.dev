import { useMemo } from 'react';
import { buildMicrostateLensDots, type MapLens } from '../engine/choropleth';
import {
  COUNTRY_CENTROIDS,
  MICROSTATE_CODES,
  geoToViewportPercent,
} from '../engine/countryCentroids';
import type {
  CountryNetworkStatItem,
  SeizureItem,
  VolatileCountryItem,
} from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

interface MicrostateDotsOverlayProps {
  lens: MapLens;
  countryStats: CountryNetworkStatItem[];
  volatileCountries: VolatileCountryItem[];
  seizures?: SeizureItem[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Renders gradient-colored dots for city-states, microstates, and small island
 * territories that are too small to read clearly on the choropleth land mask.
 */
export function MicrostateDotsOverlay({
  lens,
  countryStats,
  volatileCountries,
  seizures = [],
  camera,
  mapScale,
  aspect,
}: MicrostateDotsOverlayProps) {
  const dots = useMemo(
    () => buildMicrostateLensDots(lens, MICROSTATE_CODES, countryStats, volatileCountries, seizures),
    [lens, countryStats, volatileCountries, seizures],
  );

  if (dots.length === 0) return null;

  // Render calm/non-elevated dots first so elevated microstates (e.g. red volatility) sit on top.
  const ordered = [...dots].sort((a, b) => Number(a.elevated) - Number(b.elevated));

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden" aria-hidden="true">
      {ordered.map((dot) => {
        const centroid = COUNTRY_CENTROIDS[dot.code];
        if (!centroid) return null;
        const pos = geoToViewportPercent(centroid[0], centroid[1], camera, mapScale, aspect);
        if (!pos) return null;
        const sizePx = dot.elevated ? 9 : 6.5;
        return (
          <div
            key={dot.code}
            style={{
              position: 'absolute',
              left: `${pos.xPct.toFixed(3)}%`,
              top: `${pos.yPct.toFixed(3)}%`,
              width: `${sizePx}px`,
              height: `${sizePx}px`,
              transform: 'translate(-50%, -50%)',
              borderRadius: '9999px',
              backgroundColor: dot.rgb,
              border: '1.25px solid rgba(3, 8, 18, 0.9)',
              boxShadow: dot.elevated
                ? `0 0 0 2px rgba(${dot.r}, ${dot.g}, ${dot.b}, 0.34), 0 0 8px rgba(${dot.r}, ${dot.g}, ${dot.b}, 0.72)`
                : `0 0 4px rgba(${dot.r}, ${dot.g}, ${dot.b}, 0.45)`,
            }}
          />
        );
      })}
    </div>
  );
}
