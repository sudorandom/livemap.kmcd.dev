import { useEffect, useState } from 'react';
import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import type { FlappingCountry } from '../gen/livemap/v1/livemap_pb';
import { countryNameFromCode } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { countryCardLayout, MapCallouts, NetworkRows } from './MapCallouts';

interface Props {
  countries: FlappingCountry[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

export function FlappingMarkers({ countries, camera, mapScale, aspect }: Props) {
  // Retire cards even if the summary connection stalls.
  const [, setTick] = useState(0);
  const now = Date.now();
  const active = countries.filter(c => c.networkCount && Number(c.expiresAt) * 1000 > now);
  const expiry = Math.min(...active.map(c => Number(c.expiresAt) * 1000));
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(() => setTick(Date.now()), expiry - Date.now());
    return () => window.clearTimeout(timer);
  }, [expiry]);

  if (!active.length) return null;
  const anchors = active.map(({ countryCode, networkCount, flapCount, topNetworks }) => {
    const coords = COUNTRY_CENTROIDS[countryCode];
    const point = coords && geoToViewportPercent(...coords, camera, mapScale, aspect);
    const title = countryCode ? countryNameFromCode(countryCode) : 'Unknown country';
    const flaps = `${flapCount.toLocaleString('en-US')} ${flapCount === 1 ? 'flap' : 'flaps'} in 5 min`;
    const { rows } = countryCardLayout(topNetworks.length);
    const leaders = topNetworks.slice(0, rows).map(({ asn, networkName, flapCount }) => ({
      asn: `AS${asn}`,
      name: networkName === `AS${asn}` ? '' : networkName,
      flaps: flapCount,
    }));
    const remaining = networkCount - leaders.length;
    const height = 2.25 + leaders.length * 0.96 + (remaining > 0 ? 0.9 : 0);
    return {
      id: countryCode || 'unknown', height,
      hasLocation: !!point, xPct: point?.xPct ?? 0, yPct: point?.yPct ?? 0,
      label: [title, 'Flapping networks', flaps,
        ...leaders.map(({ asn, name, flaps }) =>
          [asn, name, `${flaps.toLocaleString('en-US')} ${flaps === 1 ? 'flap' : 'flaps'}`].filter(Boolean).join(' ')),
        remaining > 0 ? `+${remaining} more ${remaining === 1 ? 'ASN' : 'ASNs'}` : '',
      ].filter(Boolean).join(', '),
      pin: (
        <svg viewBox="0 0 24 24" className="block w-full drop-shadow-[0_0_4px_#ff9833]">
          <circle cx="12" cy="12" r="9" stroke="#ffb454" strokeWidth="2" fill="#2b1809" />
          <circle cx="12" cy="12" r="4" fill="#ffca7a" />
        </svg>
      ),
      content: (
        <>
          <div className="flex items-baseline justify-between gap-[0.4em] font-bold">
            <span className="font-display text-white truncate">{title}</span>
            <span className="shrink-0 text-[0.86em] font-semibold text-[#ffca7a]">{flaps}</span>
          </div>
          <NetworkRows networks={leaders} />
          {remaining > 0 && (
            <div className="mt-[0.15em] text-[0.82em] font-semibold text-[#ffca7a]/85">
              +{remaining} more {remaining === 1 ? 'ASN' : 'ASNs'}
            </div>
          )}
        </>
      ),
    };
  });

  return (
    <MapCallouts anchors={anchors} aspect={aspect} accent="#ffb454"
      cardClassName="border-[#ffb454]/65 bg-[#160f0c]/95" ranking="countries by network count" />
  );
}
