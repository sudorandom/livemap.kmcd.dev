import { geoToViewportPercent } from '../engine/countryCentroids';
import type { PeeringHubItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

interface PeeringHubsOverlayProps {
  hubs: PeeringHubItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

type SnugPlacement = 'below' | 'above' | 'right' | 'left';

interface ProjectedHub {
  id: string;
  title: string;
  subtitle: string;
  xPct: number;
  yPct: number;
}

interface PlacedHub extends ProjectedHub {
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

function makeCenteredBox(cx: number, cy: number, w: number, h: number): Box {
  return {
    left: cx - w / 2,
    right: cx + w / 2,
    top: cy - h / 2,
    bottom: cy + h / 2,
  };
}

function formatHubMetric(hub: PeeringHubItem): string {
  if (hub.capacityTbps >= 10) {
    return `${Math.round(hub.capacityTbps)} TBPS`;
  }
  if (hub.capacityTbps >= 0.5) {
    return `${hub.capacityTbps.toFixed(1)} TBPS`;
  }
  return `${hub.memberCount} IXPS`;
}

/**
 * Renders top regional peering hubs in cool blue callouts when the Internet Backbone
 * lens is active, using snug dot-anchored placement and collision avoidance.
 */
export function PeeringHubsOverlay({
  hubs,
  visible,
  camera,
  mapScale,
  aspect,
}: PeeringHubsOverlayProps) {
  if (!visible || hubs.length === 0) return null;

  const rawHubs: ProjectedHub[] = [];
  for (const h of hubs) {
    const pos = geoToViewportPercent(h.lat, h.lon, camera, mapScale, aspect);
    if (!pos) continue;
    rawHubs.push({
      id: `${h.city}-${h.country}`,
      title: h.city,
      subtitle: formatHubMetric(h),
      xPct: pos.xPct,
      yPct: pos.yPct,
    });
  }

  if (rawHubs.length === 0) return null;

  const occupiedLabelBoxes: Box[] = [
    // Top-left broadcast badge
    { left: 0, right: 27, top: 0, bottom: 7.5 },
    // Eastern Pacific quote block
    { left: 10, right: 34, top: 55, bottom: 72 },
  ];
  const dotBoxes: { ownerId: string; box: Box }[] = rawHubs.map((m) => ({
    ownerId: m.id,
    box: {
      left: m.xPct - 0.65,
      right: m.xPct + 0.65,
      top: m.yPct - 1.0,
      bottom: m.yPct + 1.0,
    },
  }));

  const placed: PlacedHub[] = rawHubs.map((m) => {
    const charCount = m.title.length + m.subtitle.length + 3;
    const wPct = Math.max(4.4, charCount * 0.27 + 0.95);
    const hPct = 2.1;
    const halfW = wPct / 2;
    const halfH = hPct / 2;

    const fitsCleanly = (box: Box): boolean => {
      if (box.left < 1.5 || box.right > 98.5 || box.top < 7.2 || box.bottom > 75.5) {
        return false;
      }
      if (occupiedLabelBoxes.some((b) => boxesOverlap(box, b, 0.35, 0.3))) {
        return false;
      }
      return !dotBoxes.some((d) => d.ownerId !== m.id && boxesOverlap(box, d.box, 0.2, 0.2));
    };

    const snugCandidates: { snug: SnugPlacement; box: Box }[] = [
      { snug: 'below', box: makeCenteredBox(m.xPct, m.yPct + 1.15 + halfH, wPct, hPct) },
      { snug: 'above', box: makeCenteredBox(m.xPct, m.yPct - 1.15 - halfH, wPct, hPct) },
      { snug: 'right', box: makeCenteredBox(m.xPct + 0.72 + halfW, m.yPct, wPct, hPct) },
      { snug: 'left', box: makeCenteredBox(m.xPct - 0.72 - halfW, m.yPct, wPct, hPct) },
    ];

    for (const c of snugCandidates) {
      if (fitsCleanly(c.box)) {
        occupiedLabelBoxes.push(c.box);
        return { ...m, snug: c.snug, labelX: null, labelY: null, needsLeader: false };
      }
    }

    const displacedCandidates: { cx: number; cy: number }[] = [
      { cx: m.xPct + 0.8 + halfW, cy: m.yPct + 1.35 + halfH },
      { cx: m.xPct - 0.8 - halfW, cy: m.yPct + 1.35 + halfH },
      { cx: m.xPct + 0.8 + halfW, cy: m.yPct - 1.35 - halfH },
      { cx: m.xPct - 0.8 - halfW, cy: m.yPct - 1.35 - halfH },
      { cx: m.xPct, cy: m.yPct + 3.2 + halfH },
      { cx: m.xPct, cy: m.yPct - 3.2 - halfH },
      { cx: m.xPct + 2.6 + halfW, cy: m.yPct },
      { cx: m.xPct - 2.6 - halfW, cy: m.yPct },
    ];

    for (const c of displacedCandidates) {
      const box = makeCenteredBox(c.cx, c.cy, wPct, hPct);
      if (fitsCleanly(box)) {
        occupiedLabelBoxes.push(box);
        return { ...m, snug: null, labelX: c.cx, labelY: c.cy, needsLeader: true };
      }
    }

    return { ...m, snug: null, labelX: null, labelY: null, needsLeader: false };
  });

  const hasLeaders = placed.some((m) => m.needsLeader && m.labelX !== null && m.labelY !== null);

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {hasLeaders && (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        >
          {placed.map((m) => {
            if (!m.needsLeader || m.labelX === null || m.labelY === null) return null;
            return (
              <line
                key={`leader-${m.id}`}
                x1={m.xPct}
                y1={m.yPct}
                x2={m.labelX}
                y2={m.labelY}
                stroke="rgba(95, 212, 255, 0.52)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      )}

      {placed.map((m) => (
        <div
          key={`dot-${m.id}`}
          className="absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
        >
          <span
            className="block w-[0.4rem] h-[0.4rem] rounded-full border border-[#e0f6ff]"
            style={{
              backgroundColor: '#38bdf8',
              boxShadow: '0 0 10px rgba(56, 189, 248, 0.85)',
            }}
          />
        </div>
      ))}

      {placed.map((m) => {
        if (!m.snug && (m.labelX === null || m.labelY === null)) return null;
        const posStyle: React.CSSProperties = m.snug
          ? {
              left: `${m.xPct}%`,
              top: `${m.yPct}%`,
              transform:
                m.snug === 'below'
                  ? 'translate(-50%, 0.58rem)'
                  : m.snug === 'above'
                    ? 'translate(-50%, calc(-100% - 0.58rem))'
                    : m.snug === 'right'
                      ? 'translate(0.64rem, -50%)'
                      : 'translate(calc(-100% - 0.64rem), -50%)',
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
              borderColor: 'rgba(56, 189, 248, 0.58)',
              ...posStyle,
            }}
          >
            <span className="font-display font-bold text-[0.58rem] tracking-[0.04em] text-[#f7fafe] uppercase leading-none">
              {m.title}
            </span>
            <span className="text-[#7896b5] text-[0.5rem] leading-none">·</span>
            <span className="font-mono-num text-[0.5rem] font-semibold tracking-[0.04em] text-[#6ce0ff] leading-none">
              {m.subtitle}
            </span>
          </div>
        );
      })}
    </div>
  );
}
