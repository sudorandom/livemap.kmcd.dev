import type { ReactNode } from 'react';
import type { MapPoint } from '../engine/cardRows';
import { placeMitigations } from '../engine/mitigationLayout';

// Reserve space for the heading, summary and visible rows. The actual
// card uses its content height, including wrapped legacy prefix previews.
export function countryCardLayout(networkCount: number) {
  const rows = Math.min(networkCount, 3);
  return { rows, height: 3.1 + rows * 0.96 };
}

interface NetworkRow {
  asn: string;
  name: string;
  flaps?: number;
}

export function NetworkRows({ networks }: { networks: NetworkRow[] }) {
  return networks.map(({ asn, name, flaps }) => (
    <div key={asn} className="flex gap-[0.55em] items-baseline text-[0.86em] leading-[1.2] text-[#e2eefb]">
      <span className="font-mono-num shrink-0 text-[#b6c4df]">{asn}</span>
      <span className="truncate font-semibold">{name}</span>
      {flaps !== undefined && (
        <span className="font-mono-num ml-auto shrink-0 text-[#ffca7a]">{flaps.toLocaleString('en-US')}</span>
      )}
    </div>
  ));
}

interface Callout extends MapPoint {
  id: string;
  height: number;
  pin: ReactNode;
  label: string;
  content: ReactNode;
}

interface Props {
  anchors: Callout[];
  aspect: number;
  accent: string;
  cardClassName: string;
  ranking: string;
}

export function MapCallouts({ anchors, aspect, accent, cardClassName, ranking }: Props) {
  if (!anchors.length) return null;
  const height = Math.max(...anchors.map(a => a.height));
  const { size, cards, overflow } = placeMitigations(anchors, aspect, height);
  const located = cards.map(({ marker }) => marker).filter((m) => m.hasLocation);

  // Share identical pins and use dots for adjacent locations that would overlap.
  const pins = [...new Map(located.map((m) => [`${m.xPct},${m.yPct}`, m])).values()];
  const pinWidth = 1.25 * size;

  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
        {overflow.map(({ id, hasLocation, xPct, yPct }) => hasLocation && (
          <ellipse key={id} cx={xPct} cy={yPct} rx={0.16 * size} ry={0.16 * size * aspect}
            fill={accent} fillOpacity="0.65" />
        ))}
        {cards.map((card) => {
          const { marker, points } = card;
          if (!points) return null;
          return (
            <g key={marker.id} fill="none" strokeLinejoin="round">
              <polyline points={points} stroke="#080412" strokeWidth="max(3.5px, 0.18vw)" vectorEffect="non-scaling-stroke" />
              <polyline points={points} stroke={accent} strokeOpacity="0.8" strokeWidth="max(1.5px, 0.08vw)" vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
      </svg>
      {pins.map((pin) => {
        const crowded = pins.some((other) => other !== pin &&
          Math.abs(other.xPct - pin.xPct) < pinWidth &&
          Math.abs(other.yPct - pin.yPct) < pinWidth * aspect);
        return (
          <div
            key={pin.id}
            aria-hidden="true"
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%`, width: `${crowded ? 0.42 * size : pinWidth}vw` }}
          >
            {crowded
              ? <div className="aspect-square rounded-full" style={{ backgroundColor: accent, boxShadow: `0 0 6px ${accent}` }} />
              : pin.pin}
          </div>
        );
      })}
      {overflow.length > 0 && (
        <div className="absolute left-[1.1%] top-[6.6%] text-[0.98rem] font-semibold" style={{ color: accent }}>
          Showing {cards.length} of {anchors.length} {ranking}
        </div>
      )}
      {cards.map(({ marker, cardLeft, anchorY, anchorEdge, points }) => {
        const side = anchorEdge === 'left' || anchorEdge === 'right';
        return (
          <div
            key={marker.id}
            data-snow-surface={`callout:${marker.id}`}
            role="img"
            aria-label={marker.label}
            className={`absolute flex flex-col rounded-[0.35em] border px-[0.62em] py-[0.32em] leading-tight shadow-lg ${cardClassName}`}
            style={{
              left: `${cardLeft}%`, top: `${anchorY}%`, fontSize: `${size}vw`, width: '16.2em',
              transform: side ? 'translateY(-50%)' : anchorEdge === 'bottom' ? 'translateY(-100%)' : undefined,
            }}
          >
            {points && (
              <span className="absolute size-[0.45em] rounded-full border border-white"
                style={{ backgroundColor: accent, boxShadow: `0 0 8px ${accent}`, [anchorEdge]: '-0.225em', [side ? 'top' : 'left']: 'calc(50% - 0.225em)' }} />
            )}
            {marker.content}
          </div>
        );
      })}
    </>
  );
}
