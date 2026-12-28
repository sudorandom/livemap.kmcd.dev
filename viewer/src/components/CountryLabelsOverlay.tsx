import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import { countryNameFromCode } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

export type CountryLabelTone = 'cyan' | 'indigo' | 'emerald' | 'rose' | 'crimson' | 'amber';

export interface CountryLabelSpec {
  code: string;
  subtitle: string;
  tone: CountryLabelTone;
  /** Optional second metric shown inside the same pill (e.g. DNS domains alongside BGP blocks) */
  secondarySubtitle?: string;
  secondaryTone?: CountryLabelTone;
  /** Optional prefix badge symbol or rank tag shown before the country name */
  prefix?: string;
}

interface CountryLabelsOverlayProps {
  items: CountryLabelSpec[];
  large?: boolean;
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

interface ProjectedItem extends CountryLabelSpec {
  title: string;
  xPct: number;
  yPct: number;
}

interface PlacedItem extends ProjectedItem {
  snug: SnugPlacement | null;
  labelX: number | null;
  labelY: number | null;
  needsLeader: boolean;
}

// Major internet economies used across choropleth callout overlays
export const MAJOR_COUNTRY_CODES = ['US', 'NL', 'FR', 'CN', 'IN', 'DE', 'BR', 'JP', 'GB', 'AU'];

const SHORT_COUNTRY_NAMES: Record<string, string> = {
  US: 'United States',
  GB: 'United Kingdom',
  KR: 'South Korea',
  TW: 'Taiwan',
  AE: 'UAE',
  CZ: 'Czechia',
  NL: 'Netherlands',
  RU: 'Russia',
  VN: 'Vietnam',
  IR: 'Iran',
  ZA: 'South Africa',
  SA: 'Saudi Arabia',
};

const TONE_STYLES: Record<
  CountryLabelTone,
  { dot: string; dotGlow: string; border: string; leader: string; value: string }
> = {
  cyan: {
    dot: '#76e8ff',
    dotGlow: 'rgba(118, 232, 255, 0.85)',
    border: 'rgba(118, 232, 255, 0.58)',
    leader: 'rgba(118, 232, 255, 0.52)',
    value: '#8cf0ff',
  },
  indigo: {
    dot: '#9c86ff',
    dotGlow: 'rgba(148, 122, 255, 0.72)',
    border: 'rgba(148, 122, 255, 0.45)',
    leader: 'rgba(148, 130, 255, 0.44)',
    value: '#c9beff',
  },
  emerald: {
    dot: '#2ee8a5',
    dotGlow: 'rgba(46, 232, 165, 0.85)',
    border: 'rgba(46, 232, 165, 0.56)',
    leader: 'rgba(46, 232, 165, 0.50)',
    value: '#6bffc8',
  },
  rose: {
    dot: '#ff6e84',
    dotGlow: 'rgba(255, 110, 132, 0.80)',
    border: 'rgba(255, 110, 132, 0.52)',
    leader: 'rgba(255, 110, 132, 0.46)',
    value: '#ff9cab',
  },
  crimson: {
    dot: '#ff424e',
    dotGlow: 'rgba(255, 66, 78, 0.88)',
    border: 'rgba(255, 74, 86, 0.60)',
    leader: 'rgba(255, 74, 86, 0.52)',
    value: '#ff7d86',
  },
  amber: {
    dot: '#f5a642',
    dotGlow: 'rgba(245, 166, 66, 0.78)',
    border: 'rgba(245, 166, 66, 0.46)',
    leader: 'rgba(245, 166, 66, 0.44)',
    value: '#ffd08f',
  },
};

export function displayCountryName(code: string): string {
  const upper = code.toUpperCase();
  return SHORT_COUNTRY_NAMES[upper] || countryNameFromCode(upper);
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

/**
 * Shared collision-avoiding country callout layer for choropleth lenses
 * (IPv6 Adoption, RPKI Route Security, and Regional Volatility).
 */
export function CountryLabelsOverlay({
  items,
  large = false,
  camera,
  mapScale,
  aspect,
}: CountryLabelsOverlayProps) {
  if (items.length === 0) return null;

  const rawItems: ProjectedItem[] = [];
  for (const item of items) {
    const code = item.code.toUpperCase();
    const coords = COUNTRY_CENTROIDS[code];
    if (!coords) continue;
    const pos = geoToViewportPercent(coords[0], coords[1], camera, mapScale, aspect);
    if (!pos) continue;
    rawItems.push({
      ...item,
      code,
      title: displayCountryName(code),
      xPct: pos.xPct,
      yPct: pos.yPct,
    });
  }

  if (rawItems.length === 0) return null;

  const occupiedLabelBoxes: Box[] = [
    // Top-left broadcast badge
    { left: 0, right: 34.5, top: 0, bottom: 8.2 },
  ];
  const occupiedDotBoxes: Box[] = [];

  const placed: PlacedItem[] = [];
  for (const m of rawItems) {
    const prefixLen = m.prefix ? m.prefix.length + 1 : 0;
    const secondaryLen = m.secondarySubtitle ? m.secondarySubtitle.length + 3 : 0;
    // At 16:9, 1rem spans 1% of the map width and 1.78% of its height.
    // Include the separator, gaps, padding and borders in the collision box.
    const wPct = large
      ? m.title.length * 0.66 + (prefixLen + m.subtitle.length + secondaryLen) * 0.62 + 2.5
      : Math.max(
          5.0,
          (prefixLen + m.title.length + m.subtitle.length + secondaryLen + 3) * 0.34 + 1.05,
        );
    const hPct = large ? 3.25 : 2.5;
    const halfW = wPct / 2;
    const halfH = hPct / 2;
    const ownDotBox: Box = {
      left: m.xPct - 0.45,
      right: m.xPct + 0.45,
      top: m.yPct - 0.66,
      bottom: m.yPct + 0.66,
    };

    const fitsCleanly = (box: Box): boolean => {
      if (box.left < 1.5 || box.right > 98.5 || box.top < 7.2 || box.bottom > 74.0) {
        return false;
      }
      if (occupiedLabelBoxes.some((b) => boxesOverlap(box, b, 0.24, 0.22))) {
        return false;
      }
      return !occupiedDotBoxes.some((d) => boxesOverlap(box, d, 0.16, 0.16));
    };

    // Skip dot+label if this anchor sits directly under an already-placed label pill
    if (occupiedLabelBoxes.some((b) => boxesOverlap(ownDotBox, b, 0.12, 0.12))) {
      continue;
    }

    const snugCandidates: { snug: SnugPlacement; box: Box }[] = [
      { snug: 'below', box: makeCenteredBox(m.xPct, m.yPct + 1.0 + halfH, wPct, hPct) },
      { snug: 'above', box: makeCenteredBox(m.xPct, m.yPct - 1.0 - halfH, wPct, hPct) },
      { snug: 'right', box: makeCenteredBox(m.xPct + 0.62 + halfW, m.yPct, wPct, hPct) },
      { snug: 'left', box: makeCenteredBox(m.xPct - 0.62 - halfW, m.yPct, wPct, hPct) },
    ];

    let matched = false;
    for (const c of snugCandidates) {
      if (fitsCleanly(c.box)) {
        occupiedLabelBoxes.push(c.box);
        occupiedDotBoxes.push(ownDotBox);
        placed.push({ ...m, snug: c.snug, labelX: null, labelY: null, needsLeader: false });
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Short local leader offsets only: never push a country label across oceans or neighboring regions
    const displacedCandidates: { cx: number; cy: number }[] = [
      { cx: m.xPct + 0.65 + halfW, cy: m.yPct + 1.1 + halfH },
      { cx: m.xPct - 0.65 - halfW, cy: m.yPct + 1.1 + halfH },
      { cx: m.xPct + 0.65 + halfW, cy: m.yPct - 1.1 - halfH },
      { cx: m.xPct - 0.65 - halfW, cy: m.yPct - 1.1 - halfH },
      { cx: m.xPct + 1.65 + halfW, cy: m.yPct },
      { cx: m.xPct - 1.65 - halfW, cy: m.yPct },
      { cx: m.xPct, cy: m.yPct + 2.25 + halfH },
      { cx: m.xPct, cy: m.yPct - 2.25 - halfH },
      { cx: m.xPct + 1.45 + halfW, cy: m.yPct + 1.95 + halfH },
      { cx: m.xPct - 1.45 - halfW, cy: m.yPct + 1.95 + halfH },
      { cx: m.xPct + 1.45 + halfW, cy: m.yPct - 1.95 - halfH },
      { cx: m.xPct - 1.45 - halfW, cy: m.yPct - 1.95 - halfH },
    ];

    for (const c of displacedCandidates) {
      const box = makeCenteredBox(c.cx, c.cy, wPct, hPct);
      if (fitsCleanly(box)) {
        occupiedLabelBoxes.push(box);
        occupiedDotBoxes.push(ownDotBox);
        placed.push({ ...m, snug: null, labelX: c.cx, labelY: c.cy, needsLeader: true });
        break;
      }
    }
  }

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
            const style = TONE_STYLES[m.tone];
            return (
              <line
                key={`cl-leader-${m.code}`}
                x1={m.xPct}
                y1={m.yPct}
                x2={m.labelX}
                y2={m.labelY}
                stroke={style.leader}
                strokeWidth="1.25"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      )}

      {/* Country anchor dots */}
      {placed.map((m) => {
        const style = TONE_STYLES[m.tone];
        return (
          <div
            key={`cl-dot-${m.code}`}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
          >
            <span
              className="block w-[0.44rem] h-[0.44rem] rounded-full border border-[#eef8ff]"
              style={{
                backgroundColor: style.dot,
                boxShadow: `0 0 9px ${style.dotGlow}`,
              }}
            />
          </div>
        );
      })}

      {/* Non-overlapping country callout pills */}
      {placed.map((m) => {
        if (!m.snug && (m.labelX === null || m.labelY === null)) return null;
        const style = TONE_STYLES[m.tone];

        const posStyle: React.CSSProperties = m.snug
          ? {
              left: `${m.xPct}%`,
              top: `${m.yPct}%`,
              transform:
                m.snug === 'below'
                  ? 'translate(-50%, 0.56rem)'
                  : m.snug === 'above'
                    ? 'translate(-50%, calc(-100% - 0.56rem))'
                    : m.snug === 'right'
                      ? 'translate(0.62rem, -50%)'
                      : 'translate(calc(-100% - 0.62rem), -50%)',
            }
          : {
              left: `${m.labelX}%`,
              top: `${m.labelY}%`,
              transform: 'translate(-50%, -50%)',
            };

        return (
          <div
            key={`cl-label-${m.code}`}
            className={`absolute inline-flex items-center whitespace-nowrap rounded-[0.26rem] bg-[#060c18]/90 shadow-[0_6px_16px_rgba(0,0,0,0.72)] border ${
              large
                ? 'gap-[0.4rem] px-[0.58rem] py-[0.26rem] text-[0.96rem]'
                : 'gap-[0.3rem] px-[0.44rem] py-[0.18rem] text-[0.64rem]'
            }`}
            style={{
              borderColor: style.border,
              ...posStyle,
            }}
          >
            {m.prefix && (
              <span
                className={`font-mono-num font-bold tracking-[0.04em] leading-none ${large ? 'text-[0.84rem]' : 'text-[0.58rem]'}`}
                style={{ color: style.value }}
              >
                {m.prefix}
              </span>
            )}
            <span className={`font-display font-bold tracking-[0.04em] text-[#f5f9ff] uppercase leading-none ${large ? 'text-[1.06rem]' : 'text-[0.72rem]'}`}>
              {m.title}
            </span>
            <span className="text-[#7892b4] leading-none">·</span>
            <span
              className="font-mono-num font-semibold tracking-[0.04em] leading-none"
              style={{ color: style.value }}
            >
              {m.subtitle}
            </span>
            {m.secondarySubtitle && (
              <>
                <span className="text-[#7892b4] leading-none">·</span>
                <span
                  className="font-mono-num font-semibold tracking-[0.04em] leading-none"
                  style={{ color: TONE_STYLES[m.secondaryTone ?? m.tone].value }}
                >
                  {m.secondarySubtitle}
                </span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
