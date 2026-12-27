import { useMemo } from 'react';
import { geoToViewportPercent } from '../engine/countryCentroids';
import type { LatencyHubItem, LatencyLinkItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

interface LatencyMeshOverlayProps {
  hubs: LatencyHubItem[];
  links: LatencyLinkItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

export function rttColor(rttMs: number): string {
  if (rttMs < 70) return '#34d399'; // emerald: regional / fast
  if (rttMs < 140) return '#38bdf8'; // sky cyan: transatlantic / transcontinental
  if (rttMs < 220) return '#fbbf24'; // amber: long-haul intercontinental
  return '#fb7185'; // coral: antipodal / high latency
}

/**
 * Samples points along the spherical great-circle path between two lat/lon coordinates.
 */
function sampleGreatCircle(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
  steps = 28,
): [number, number][] {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const lat1 = lat1Deg * toRad;
  const lon1 = lon1Deg * toRad;
  const lat2 = lat2Deg * toRad;
  const lon2 = lon2Deg * toRad;

  const x1 = Math.cos(lat1) * Math.cos(lon1);
  const y1 = Math.cos(lat1) * Math.sin(lon1);
  const z1 = Math.sin(lat1);

  const x2 = Math.cos(lat2) * Math.cos(lon2);
  const y2 = Math.cos(lat2) * Math.sin(lon2);
  const z2 = Math.sin(lat2);

  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let x: number;
    let y: number;
    let z: number;
    if (sinOmega < 1e-5) {
      x = x1 + (x2 - x1) * t;
      y = y1 + (y2 - y1) * t;
      z = z1 + (z2 - z1) * t;
    } else {
      const a = Math.sin((1 - t) * omega) / sinOmega;
      const b = Math.sin(t * omega) / sinOmega;
      x = a * x1 + b * x2;
      y = a * y1 + b * y2;
      z = a * z1 + b * z2;
    }
    const hyp = Math.sqrt(x * x + y * y);
    pts.push([Math.atan2(z, hyp) * toDeg, Math.atan2(y, x) * toDeg]);
  }
  return pts;
}

interface ProjectedSegment {
  points: { x: number; y: number }[];
  length: number;
}

const HUB_LABEL_TRANSFORM: Record<string, string> = {
  lon: 'translate(calc(-100% - 0.52rem), -110%)',
  fra: 'translate(0.52rem, -110%)',
  nyc: 'translate(0.52rem, -110%)',
  lax: 'translate(calc(-100% - 0.52rem), -55%)',
  sin: 'translate(-50%, 0.55rem)',
  tyo: 'translate(0.52rem, -105%)',
  syd: 'translate(0.52rem, -50%)',
  gru: 'translate(0.52rem, -45%)',
  jnb: 'translate(0.52rem, -45%)',
  bom: 'translate(calc(-100% - 0.52rem), -50%)',
};

/**
 * Fixed Global Mesh ping looking glass overlay rendered over the world map.
 * Draws antimeridian-safe great-circle arcs colored by live RIPE Atlas RTT,
 * subtle animated pulse trails, live RTT pills, and the 10 curated global hubs.
 */
export function LatencyMeshOverlay({
  hubs,
  links,
  visible,
  camera,
  mapScale,
  aspect,
}: LatencyMeshOverlayProps) {
  const projected = useMemo(() => {
    if (!visible) return null;
    const meshLinks = links.filter((l) => l.inMesh);
    const activeLinks = meshLinks.length > 0 ? meshLinks : links.slice(0, 12);

    const renderedLinks = activeLinks
      .map((link) => {
        const samples = sampleGreatCircle(
          link.fromLat,
          link.fromLon,
          link.toLat,
          link.toLon,
          30,
        );
        const segments: ProjectedSegment[] = [];
        let cur: { x: number; y: number }[] = [];
        let curLen = 0;

        for (const [lat, lon] of samples) {
          const p = geoToViewportPercent(lat, lon, camera, mapScale, aspect);
          if (!p) {
            if (cur.length >= 2) segments.push({ points: cur, length: curLen });
            cur = [];
            curLen = 0;
            continue;
          }
          const pt = { x: p.xPct, y: p.yPct };
          if (cur.length > 0) {
            const prev = cur[cur.length - 1];
            const dx = pt.x - prev.x;
            const dy = pt.y - prev.y;
            const segDist = Math.hypot(dx, dy);
            // Split across projection wrap / antimeridian discontinuities
            if (Math.abs(dx) > 22 || segDist > 26) {
              if (cur.length >= 2) segments.push({ points: cur, length: curLen });
              cur = [pt];
              curLen = 0;
              continue;
            }
            curLen += segDist;
          }
          cur.push(pt);
        }
        if (cur.length >= 2) segments.push({ points: cur, length: curLen });
        if (segments.length === 0) return null;

        // Place RTT badge at the midpoint of the longest continuous segment
        let bestSeg = segments[0];
        for (const seg of segments) {
          if (seg.length > bestSeg.length) bestSeg = seg;
        }
        const midPt = bestSeg.points[Math.floor(bestSeg.points.length / 2)];
        return {
          key: `${link.fromId}-${link.toId}`,
          color: rttColor(link.rttMs),
          rttLabel: `${Math.round(link.rttMs)} ms`,
          segments,
          midPt,
          showBadge: bestSeg.length >= 5.5,
          rttMs: link.rttMs,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const renderedHubs = hubs
      .map((h) => {
        const pos = geoToViewportPercent(h.lat, h.lon, camera, mapScale, aspect);
        if (!pos) return null;
        return {
          id: h.id,
          city: h.city,
          xPct: pos.xPct,
          yPct: pos.yPct,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return { renderedLinks, renderedHubs };
  }, [visible, hubs, links, camera, mapScale, aspect]);

  if (!visible || !projected || projected.renderedLinks.length === 0) return null;

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      <svg
        className="absolute inset-0 w-full h-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <style>{`
            @keyframes latencyDashFlow {
              from { stroke-dashoffset: 6; }
              to { stroke-dashoffset: 0; }
            }
            .latency-flow-line {
              animation: latencyDashFlow 2.6s linear infinite;
            }
          `}</style>
        </defs>
        {projected.renderedLinks.map((link) =>
          link.segments.map((seg, idx) => {
            const ptsStr = seg.points
              .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
              .join(' ');
            const animSec = Math.max(1.4, Math.min(4.8, link.rttMs / 55)).toFixed(2);
            return (
              <g key={`${link.key}-seg-${idx}`}>
                {/* Soft glow under-stroke */}
                <polyline
                  points={ptsStr}
                  fill="none"
                  stroke={link.color}
                  strokeOpacity="0.22"
                  strokeWidth="0.62"
                  vectorEffect="non-scaling-stroke"
                />
                {/* Crisp base great-circle link */}
                <polyline
                  points={ptsStr}
                  fill="none"
                  stroke={link.color}
                  strokeOpacity="0.72"
                  strokeWidth="1.75"
                  vectorEffect="non-scaling-stroke"
                />
                {/* Subtle traveling optical pulse */}
                <polyline
                  points={ptsStr}
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity="0.75"
                  strokeWidth="1.6"
                  strokeDasharray="1.1 4.9"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  className="latency-flow-line"
                  style={{ animationDuration: `${animSec}s` }}
                />
              </g>
            );
          }),
        )}
      </svg>

      {/* Live RTT pills at segment midpoints */}
      {projected.renderedLinks.map(
        (link) =>
          link.showBadge && (
            <div
              key={`${link.key}-pill`}
              className="absolute -translate-x-1/2 -translate-y-1/2 px-[0.38rem] py-[0.1rem] rounded-[0.26rem] bg-[#060d19]/90 border font-mono-num text-[0.76rem] font-bold leading-none whitespace-nowrap shadow-[0_4px_12px_rgba(0,0,0,0.7)]"
              style={{
                left: `${link.midPt.x}%`,
                top: `${link.midPt.y}%`,
                borderColor: `${link.color}88`,
                color: link.color,
              }}
            >
              {link.rttLabel}
            </div>
          ),
      )}

      {/* 10 Global Hub Markers */}
      {projected.renderedHubs.map((hub) => {
        const labelTransform = HUB_LABEL_TRANSFORM[hub.id] ?? 'translate(0.52rem, -50%)';
        return (
          <div
            key={`hub-${hub.id}`}
            className="absolute"
            style={{ left: `${hub.xPct}%`, top: `${hub.yPct}%` }}
          >
            <span
              className="block w-[0.58rem] h-[0.58rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#e6f6ff] border-[2px] border-[#38bdf8]"
              style={{ boxShadow: '0 0 10px rgba(56, 189, 248, 0.9)' }}
            />
            <span
              className="absolute left-0 top-0 font-display text-[0.82rem] font-semibold tracking-[0.03em] text-[#eef6ff] bg-[#060d19]/88 px-[0.4rem] py-[0.12rem] rounded-[0.22rem] border border-[rgba(148,197,248,0.38)] whitespace-nowrap leading-none shadow-[0_4px_12px_rgba(0,0,0,0.65)]"
              style={{ transform: labelTransform }}
            >
              {hub.city}
            </span>
          </div>
        );
      })}
    </div>
  );
}
