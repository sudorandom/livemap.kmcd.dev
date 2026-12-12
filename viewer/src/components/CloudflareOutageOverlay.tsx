import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import {
  countryNameFromCode,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
} from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

interface MapAlertsOverlayProps {
  outages: CloudflareOutageItem[];
  anomalies: CriticalAnomalyItem[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

export function formatOutageCause(cause: string): string {
  switch (cause.toUpperCase()) {
    case 'CABLE_CUT':
      return 'CABLE CUT';
    case 'POWER_OUTAGE':
      return 'POWER OUTAGE';
    case 'GOVERNMENT_DIRECTED':
      return 'GOV SHUTDOWN';
    case 'WEATHER':
      return 'WEATHER';
    case 'MILITARY_ACTION':
      return 'MILITARY ACTION';
    case 'TECHNICAL_PROBLEM':
      return 'TECH OUTAGE';
    case 'CYBERATTACK':
      return 'CYBERATTACK';
    case 'TRAFFIC_ANOMALY':
      return 'TRAFFIC DROP';
    default:
      return cause ? cause.replace(/_/g, ' ').toUpperCase() : 'OUTAGE';
  }
}

type LabelPlacement = 'below' | 'above' | 'right' | 'left' | 'none';

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface PlacedMarker {
  id: string;
  kind: 'cf' | 'bgp';
  badge: string;
  title: string;
  subtitle: string;
  xPct: number;
  yPct: number;
  placement: LabelPlacement;
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Projects ongoing Cloudflare Radar outages (amber) and major live BGP alerts
 * (crimson) onto the Mollweide map with strict 2D bounding-box label collision avoidance.
 */
export function CloudflareOutageOverlay({
  outages,
  anomalies,
  camera,
  mapScale,
  aspect,
}: MapAlertsOverlayProps) {
  const markers: PlacedMarker[] = [];
  const occupiedBoxes: Box[] = [];

  const tryAddMarker = (
    id: string,
    kind: 'cf' | 'bgp',
    badge: string,
    title: string,
    subtitle: string,
    lat: number,
    lon: number,
  ): boolean => {
    const pos = geoToViewportPercent(lat, lon, camera, mapScale, aspect);
    if (!pos) return false;

    // Estimate pill dimensions in viewport percentages (with safe padding)
    const charCount = badge.length + title.length + subtitle.length + 5;
    const wPct = Math.max(8.5, charCount * 0.56);
    const hPct = 3.6;

    const candidates: { placement: Exclude<LabelPlacement, 'none'>; box: Box }[] = [
      {
        placement: 'below',
        box: {
          left: pos.xPct - wPct / 2,
          right: pos.xPct + wPct / 2,
          top: pos.yPct + 1.4,
          bottom: pos.yPct + 1.4 + hPct,
        },
      },
      {
        placement: 'above',
        box: {
          left: pos.xPct - wPct / 2,
          right: pos.xPct + wPct / 2,
          top: pos.yPct - 1.4 - hPct,
          bottom: pos.yPct - 1.4,
        },
      },
      {
        placement: 'right',
        box: {
          left: pos.xPct + 1.2,
          right: pos.xPct + 1.2 + wPct,
          top: pos.yPct - hPct / 2,
          bottom: pos.yPct + hPct / 2,
        },
      },
      {
        placement: 'left',
        box: {
          left: pos.xPct - 1.2 - wPct,
          right: pos.xPct - 1.2,
          top: pos.yPct - hPct / 2,
          bottom: pos.yPct + hPct / 2,
        },
      },
    ];

    let chosen: LabelPlacement = 'none';
    for (const c of candidates) {
      if (c.box.left < 2 || c.box.right > 98 || c.box.top < 7 || c.box.bottom > 68) {
        continue;
      }
      if (!occupiedBoxes.some((b) => boxesOverlap(c.box, b))) {
        chosen = c.placement;
        occupiedBoxes.push(c.box);
        break;
      }
    }

    // Reserve a small halo around the beacon dot itself so later labels don't cover dots
    occupiedBoxes.push({
      left: pos.xPct - 1.4,
      right: pos.xPct + 1.4,
      top: pos.yPct - 1.8,
      bottom: pos.yPct + 1.8,
    });

    markers.push({
      id,
      kind,
      badge,
      title,
      subtitle,
      xPct: pos.xPct,
      yPct: pos.yPct,
      placement: chosen,
    });
    return true;
  };

  // 1. Ongoing Cloudflare Radar outages (up to 4)
  const seenCountries = new Set<string>();
  let cfAdded = 0;
  for (const o of outages) {
    if (!o.ongoing || o.locations.length === 0) continue;
    const code = o.locations[0].toUpperCase();
    if (seenCountries.has(code)) continue;
    const coords = COUNTRY_CENTROIDS[code];
    if (!coords) continue;
    seenCountries.add(code);
    if (
      tryAddMarker(
        o.id,
        'cf',
        'CF',
        countryNameFromCode(code),
        formatOutageCause(o.outageCause),
        coords[0],
        coords[1],
      )
    ) {
      cfAdded++;
      if (cfAdded >= 4) break;
    }
  }

  // 2. Active major BGP alerts with coordinates (up to 3)
  let bgpAdded = 0;
  for (const a of anomalies) {
    if (a.resolved || a.lat === undefined || a.lon === undefined) continue;
    if (
      tryAddMarker(
        a.id,
        'bgp',
        'BGP',
        a.shortLabel || a.detailValue,
        a.typeLabel,
        a.lat,
        a.lon,
      )
    ) {
      bgpAdded++;
      if (bgpAdded >= 3) break;
    }
  }

  if (markers.length === 0) return null;

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {markers.map((m) => {
        const isCf = m.kind === 'cf';
        const dotBg = isCf ? '#ff622b' : '#ff334d';
        const ringBorder = isCf ? 'rgba(255, 122, 41, 0.65)' : 'rgba(255, 51, 77, 0.68)';
        const glow = isCf ? 'rgba(255, 98, 43, 0.95)' : 'rgba(255, 51, 77, 0.95)';
        const pillBorder = isCf ? 'rgba(255, 133, 51, 0.55)' : 'rgba(255, 71, 92, 0.58)';
        const badgeColor = isCf ? '#ffad70' : '#ff8090';
        const subColor = isCf ? '#ffc99e' : '#ffb0ba';

        const placementStyle: React.CSSProperties =
          m.placement === 'above'
            ? { bottom: '1.25rem', left: '50%', transform: 'translateX(-50%)' }
            : m.placement === 'right'
              ? { left: '1.2rem', top: '50%', transform: 'translateY(-50%)' }
              : m.placement === 'left'
                ? { right: '1.2rem', top: '50%', transform: 'translateY(-50%)' }
                : { top: '1.25rem', left: '50%', transform: 'translateX(-50%)' };

        return (
          <div
            key={m.id}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
          >
            <div className="relative flex items-center justify-center">
              <span
                className="absolute w-[2.3rem] h-[2.3rem] rounded-full border animate-ping"
                style={{ borderColor: ringBorder }}
              />
              <span
                className="w-[0.65rem] h-[0.65rem] rounded-full border border-[#ffe4dc]"
                style={{ backgroundColor: dotBg, boxShadow: `0 0 14px ${glow}` }}
              />
            </div>

            {m.placement !== 'none' && (
              <div
                className="absolute inline-flex items-center gap-[0.38rem] whitespace-nowrap rounded-[0.3rem] px-[0.55rem] py-[0.22rem] bg-[#060c18]/92 shadow-[0_8px_22px_rgba(0,0,0,0.72)] backdrop-blur-sm border"
                style={{ borderColor: pillBorder, ...placementStyle }}
              >
                <span
                  className="font-mono-num text-[0.7rem] font-bold tracking-[0.06em]"
                  style={{ color: badgeColor }}
                >
                  {m.badge}
                </span>
                <span className="font-display font-bold text-[0.82rem] tracking-[0.04em] text-[#f7fafe] uppercase">
                  {m.title}
                </span>
                <span className="text-[#829ab4] text-[0.72rem]">·</span>
                <span
                  className="font-mono-num text-[0.7rem] font-semibold tracking-[0.04em]"
                  style={{ color: subColor }}
                >
                  {m.subtitle}
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
