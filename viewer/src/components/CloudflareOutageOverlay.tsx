import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import {
  countryNameFromCode,
  extractCountryCode,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
} from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

export interface MapAlertsOverlayProps {
  outages: CloudflareOutageItem[];
  anomalies: CriticalAnomalyItem[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
  yOffset?: number;
  fullFrame?: boolean;
  staticPins?: boolean;
  showAllAlerts?: boolean;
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
    case 'UNKNOWN':
    case 'UNSPECIFIED':
    case '':
      return 'OUTAGE';
    default:
      return cause.replace(/_/g, ' ').toUpperCase();
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

type SnugPlacement = 'below' | 'above' | 'right' | 'left';

interface RawMarker {
  id: string;
  severity: 'alert' | 'warning';
  title: string;
  subtitle: string;
  xPct: number;
  yPct: number;
}

export interface PlacedMarker extends RawMarker {
  snug: SnugPlacement | null;
  labelX: number | null;
  labelY: number | null;
  needsLeader: boolean;
}

function boxesOverlap(a: Box, b: Box, padX = 0.35, padY = 0.3): boolean {
  return (
    a.left - padX < b.right &&
    a.right + padX > b.left &&
    a.top - padY < b.bottom &&
    a.bottom + padY > b.top
  );
}

const COUNTRY_NAME_TO_CODE: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const code of Object.keys(COUNTRY_CENTROIDS)) {
    const name = countryNameFromCode(code).toLowerCase();
    if (name && name !== code.toLowerCase()) {
      map.set(name, code);
    }
  }
  return map;
})();

function resolveOutageCountry(
  o: CloudflareOutageItem,
): { code: string; isSubdivision: boolean } | null {
  for (const raw of o.locations) {
    const upper = raw.trim().toUpperCase();
    if (!upper) continue;
    const base = extractCountryCode(upper);
    if (COUNTRY_CENTROIDS[base]) {
      return { code: base, isSubdivision: upper.includes('-') };
    }
  }

  // Fallback: inspect scope text (e.g. "Bogotá, CO" or "Bogotá, Colombia") when locations is empty
  const scope = o.scope.trim();
  if (scope) {
    const tailCode = scope.match(/(?:^|,\s*)([A-Z]{2})$/);
    if (tailCode && COUNTRY_CENTROIDS[tailCode[1]]) {
      return { code: tailCode[1], isSubdivision: scope.includes(',') };
    }
    const parts = scope
      .toLowerCase()
      .split(/[,/()]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const code = COUNTRY_NAME_TO_CODE.get(parts[i]);
      if (code) {
        return { code, isSubdivision: parts.length > 1 };
      }
    }
  }

  return null;
}

function formatOutageMarkerTitle(
  o: CloudflareOutageItem,
  code: string,
  isSubdivision: boolean,
): string {
  const countryName = countryNameFromCode(code);
  const scope = o.scope.trim();
  if (
    scope &&
    scope.length <= 24 &&
    scope.toLowerCase() !== countryName.toLowerCase() &&
    (o.source === 'TRAFFIC_ANOMALY' ||
      (isSubdivision && !/grid|outage|disruption|network|corridor|national/i.test(scope)))
  ) {
    return scope;
  }
  return countryName;
}

function makeCenteredBox(cx: number, cy: number, w: number, h: number): Box {
  return {
    left: cx - w / 2,
    right: cx + w / 2,
    top: cy - h / 2,
    bottom: cy + h / 2,
  };
}

export function computePlacedAlerts({
  outages,
  anomalies,
  camera,
  mapScale,
  aspect,
  yOffset = 0.13,
  fullFrame = false,
  showAllAlerts = false,
}: Omit<MapAlertsOverlayProps, 'staticPins'>): PlacedMarker[] {
  const maxMarkers = showAllAlerts ? Number.POSITIVE_INFINITY : 5;
  const rawMarkers: RawMarker[] = [];

  // 1. Prefer ongoing Cloudflare Radar alerts first (exact ASN-resolved city coords if present, else country centroid)
  const seenCfKeys = new Set<string>();
  for (const o of outages) {
    if (rawMarkers.length >= maxMarkers) break;
    if (!o.ongoing) continue;

    let lat: number | undefined;
    let lon: number | undefined;
    let title = '';
    let dedupKey = '';

    if (o.lat !== undefined && o.lon !== undefined && (o.lat !== 0 || o.lon !== 0)) {
      lat = o.lat;
      lon = o.lon;
      const fallbackCountry = o.country || o.locations[0] || '';
      title =
        o.city?.trim() ||
        (fallbackCountry ? countryNameFromCode(fallbackCountry) : '') ||
        o.asName ||
        o.scope ||
        'Outage';
      dedupKey = `geo:${Math.round(lat * 2)},${Math.round(lon * 2)}:${title.toLowerCase()}`;
    } else {
      const resolved = resolveOutageCountry(o);
      if (!resolved) continue;
      const { code, isSubdivision } = resolved;
      const coords = COUNTRY_CENTROIDS[code];
      if (!coords) continue;
      lat = coords[0];
      lon = coords[1];
      title = formatOutageMarkerTitle(o, code, isSubdivision);
      dedupKey = `cc:${code}`;
    }

    if (seenCfKeys.has(dedupKey)) continue;
    const pos = geoToViewportPercent(lat, lon, camera, mapScale, aspect, yOffset);
    if (!pos) continue;
    seenCfKeys.add(dedupKey);
    rawMarkers.push({
      id: o.id,
      severity: 'alert',
      title,
      subtitle: formatOutageCause(o.outageCause),
      xPct: pos.xPct,
      yPct: pos.yPct,
    });
  }

  // 2. Add active located BGP alerts (all of them when on Active Disruptions / BGP Alerts, or fill up to 5 otherwise)
  const seenBgpKeys = new Set<string>();
  for (const a of anomalies) {
    if (rawMarkers.length >= maxMarkers) break;
    if (a.resolved || a.lat === undefined || a.lon === undefined) continue;
    const title = a.shortLabel || a.detailValue;
    const dedupKey = `${Math.round(a.lat * 2)},${Math.round(a.lon * 2)}:${title}:${a.typeLabel}`;
    if (seenBgpKeys.has(dedupKey)) continue;
    const pos = geoToViewportPercent(a.lat, a.lon, camera, mapScale, aspect, yOffset);
    if (!pos) continue;
    seenBgpKeys.add(dedupKey);
    rawMarkers.push({
      id: a.id,
      severity: 'warning',
      title,
      subtitle: a.typeLabel,
      xPct: pos.xPct,
      yPct: pos.yPct,
    });
  }

  if (rawMarkers.length === 0) return [];

  // Reserve HUD zones and marker dots separately so a marker never collides with its own dot
  const occupiedLabelBoxes: Box[] = fullFrame
    ? []
    : [
        // Top-left broadcast badge
        { left: 0, right: 27, top: 0, bottom: 7.5 },
      ];
  const dotBoxes: { ownerId: string; box: Box }[] = rawMarkers.map((m) => ({
    ownerId: m.id,
    box: {
      left: m.xPct - 0.65,
      right: m.xPct + 0.65,
      top: m.yPct - 1.0,
      bottom: m.yPct + 1.0,
    },
  }));

  const placed: PlacedMarker[] = rawMarkers.map((m) => {
    // Tightly calibrated 4K pill bounding box in viewport percentages (0.58rem/0.50rem text)
    const charCount = m.title.length + m.subtitle.length + 3;
    const wPct = Math.max(4.4, charCount * 0.27 + 0.95);
    const hPct = 2.1;
    const halfW = wPct / 2;
    const halfH = hPct / 2;

    // Ring 0 uses exact CSS edge-anchoring right beside the dot (0.62rem vertical / 0.68rem horizontal)
    const snugCandidates: { snug: SnugPlacement; box: Box }[] = [
      {
        snug: 'below',
        box: makeCenteredBox(m.xPct, m.yPct + 1.15 + halfH, wPct, hPct),
      },
      {
        snug: 'above',
        box: makeCenteredBox(m.xPct, m.yPct - 1.15 - halfH, wPct, hPct),
      },
      {
        snug: 'right',
        box: makeCenteredBox(m.xPct + 0.72 + halfW, m.yPct, wPct, hPct),
      },
      {
        snug: 'left',
        box: makeCenteredBox(m.xPct - 0.72 - halfW, m.yPct, wPct, hPct),
      },
    ];

    const topMin = fullFrame ? 2.0 : 7.2;
    const bottomMax = fullFrame ? 97.5 : 75.5;
    const fitsCleanly = (box: Box): boolean => {
      if (box.left < 1.5 || box.right > 98.5 || box.top < topMin || box.bottom > bottomMax) {
        return false;
      }
      const hitsLabel = occupiedLabelBoxes.some((b) => boxesOverlap(box, b, 0.35, 0.3));
      if (hitsLabel) return false;
      return !dotBoxes.some((d) => d.ownerId !== m.id && boxesOverlap(box, d.box, 0.2, 0.2));
    };

    for (const c of snugCandidates) {
      if (fitsCleanly(c.box)) {
        occupiedLabelBoxes.push(c.box);
        return {
          ...m,
          snug: c.snug,
          labelX: null,
          labelY: null,
          needsLeader: false,
        };
      }
    }

    // Ring 1..3: displaced radial fan-out with hairline leader only when Ring 0 collides
    const displacedCandidates: { cx: number; cy: number }[] = [
      // Tight diagonals
      { cx: m.xPct + 0.8 + halfW, cy: m.yPct + 1.35 + halfH },
      { cx: m.xPct - 0.8 - halfW, cy: m.yPct + 1.35 + halfH },
      { cx: m.xPct + 0.8 + halfW, cy: m.yPct - 1.35 - halfH },
      { cx: m.xPct - 0.8 - halfW, cy: m.yPct - 1.35 - halfH },
      // Medium ring
      { cx: m.xPct, cy: m.yPct + 3.2 + halfH },
      { cx: m.xPct, cy: m.yPct - 3.2 - halfH },
      { cx: m.xPct + 2.6 + halfW, cy: m.yPct },
      { cx: m.xPct - 2.6 - halfW, cy: m.yPct },
      { cx: m.xPct + 2.4 + halfW, cy: m.yPct + 3.1 + halfH },
      { cx: m.xPct - 2.4 - halfW, cy: m.yPct + 3.1 + halfH },
      { cx: m.xPct + 2.4 + halfW, cy: m.yPct - 3.1 - halfH },
      { cx: m.xPct - 2.4 - halfW, cy: m.yPct - 3.1 - halfH },
      // Outer ring for extreme clusters
      { cx: m.xPct, cy: m.yPct + 5.8 + halfH },
      { cx: m.xPct, cy: m.yPct - 5.8 - halfH },
      { cx: m.xPct + 4.8 + halfW, cy: m.yPct + 2.2 },
      { cx: m.xPct - 4.8 - halfW, cy: m.yPct + 2.2 },
      { cx: m.xPct + 4.8 + halfW, cy: m.yPct - 2.2 },
      { cx: m.xPct - 4.8 - halfW, cy: m.yPct - 2.2 },
    ];

    for (const c of displacedCandidates) {
      const box = makeCenteredBox(c.cx, c.cy, wPct, hPct);
      if (fitsCleanly(box)) {
        occupiedLabelBoxes.push(box);
        return {
          ...m,
          snug: null,
          labelX: c.cx,
          labelY: c.cy,
          needsLeader: true,
        };
      }
    }

    return {
      ...m,
      snug: null,
      labelX: null,
      labelY: null,
      needsLeader: false,
    };
  });
  return placed;
}

/**
 * Projects ongoing Cloudflare Radar outages (red) and active live BGP alerts (amber)
 * onto the Mollweide map with snug dot-anchored placement and multi-ring collision avoidance.
 */
export function CloudflareOutageOverlay({
  outages,
  anomalies,
  camera,
  mapScale,
  aspect,
  yOffset = 0.13,
  fullFrame = false,
  staticPins = false,
  showAllAlerts = false,
}: MapAlertsOverlayProps) {
  const placed = computePlacedAlerts({
    outages,
    anomalies,
    camera,
    mapScale,
    aspect,
    yOffset,
    fullFrame,
    showAllAlerts,
  });
  if (placed.length === 0) return null;

  const hasLeaders = placed.some((m) => m.needsLeader && m.labelX !== null && m.labelY !== null);

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {/* Hairline SVG leader connectors (only mounted when a crowded label is displaced) */}
      {hasLeaders && (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        >
          {placed.map((m) => {
            if (!m.needsLeader || m.labelX === null || m.labelY === null) return null;
            const stroke =
              m.severity === 'alert' ? 'rgba(255, 68, 68, 0.55)' : 'rgba(255, 176, 72, 0.50)';
            return (
              <line
                key={`leader-${m.id}`}
                x1={m.xPct}
                y1={m.yPct}
                x2={m.labelX}
                y2={m.labelY}
                stroke={stroke}
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      )}

      {/* Beacon dots */}
      {placed.map((m) => {
        const isAlert = m.severity === 'alert';
        const dotBg = isAlert ? '#ff1f1f' : '#ffa033';
        const ringBorder = isAlert ? 'rgba(255, 36, 36, 0.68)' : 'rgba(255, 160, 51, 0.62)';
        const glow = isAlert ? 'rgba(255, 31, 31, 0.9)' : 'rgba(255, 160, 51, 0.8)';

        return (
          <div
            key={`dot-${m.id}`}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
          >
            <div className="relative flex items-center justify-center">
              {staticPins ? (
                <span
                  className="absolute w-[1.15rem] h-[1.15rem] rounded-full border opacity-65"
                  style={{ borderColor: ringBorder }}
                />
              ) : (
                <span
                  className="absolute w-[1.5rem] h-[1.5rem] rounded-full border animate-ping"
                  style={{ borderColor: ringBorder, animationDuration: '1.9s' }}
                />
              )}
              <span
                className="w-[0.44rem] h-[0.44rem] rounded-full border border-[#ffe8e2]"
                style={{ backgroundColor: dotBg, boxShadow: `0 0 12px ${glow}` }}
              />
            </div>
          </div>
        );
      })}

      {/* Non-overlapping label pills */}
      {placed.map((m) => {
        if (!m.snug && (m.labelX === null || m.labelY === null)) return null;
        const isAlert = m.severity === 'alert';
        const pillBorder = isAlert ? 'rgba(255, 42, 42, 0.65)' : 'rgba(255, 160, 51, 0.52)';
        const subColor = isAlert ? '#ff6b6b' : '#ffd08f';

        const posStyle: React.CSSProperties = m.snug
          ? {
              left: `${m.xPct}%`,
              top: `${m.yPct}%`,
              transform:
                m.snug === 'below'
                  ? 'translate(-50%, 0.62rem)'
                  : m.snug === 'above'
                    ? 'translate(-50%, calc(-100% - 0.62rem))'
                    : m.snug === 'right'
                      ? 'translate(0.68rem, -50%)'
                      : 'translate(calc(-100% - 0.68rem), -50%)',
            }
          : {
              left: `${m.labelX}%`,
              top: `${m.labelY}%`,
              transform: 'translate(-50%, -50%)',
            };

        return (
          <div
            key={`label-${m.id}`}
            className="absolute inline-flex items-center gap-[0.26rem] whitespace-nowrap rounded-[0.24rem] px-[0.38rem] py-[0.14rem] bg-[#060c18]/92 shadow-[0_6px_16px_rgba(0,0,0,0.72)] border"
            style={{
              borderColor: pillBorder,
              ...posStyle,
            }}
          >
            <span className="font-display font-bold text-[0.58rem] tracking-[0.04em] text-[#f7fafe] uppercase leading-none">
              {m.title}
            </span>
            <span className="text-[#829ab4] text-[0.5rem] leading-none">·</span>
            <span
              className="font-mono-num text-[0.5rem] font-semibold tracking-[0.04em] leading-none"
              style={{ color: subColor }}
            >
              {m.subtitle}
            </span>
          </div>
        );
      })}
    </div>
  );
}
