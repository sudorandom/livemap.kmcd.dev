import { useEffect, useState } from 'react';
import { geoToViewportPercent } from '../engine/countryCentroids';
import type { MitigationMarker } from '../gen/livemap/v1/livemap_pb';
import type { CameraState } from '../renderer/mollweide';

interface Anchor {
  hasLocation: boolean;
  xPct: number;
  yPct: number;
}

interface Props {
  items: MitigationMarker[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

interface CompactProps extends Props {
  showAll?: false;
  alerts: Anchor[];
  connections: { marker: Anchor; anchorX: number; anchorY: number }[];
}

export function MitigationMarkers(props: CompactProps | (Props & { showAll: true })) {
  // Expire even if the summary stream stalls while the map is open.
  const [, setTick] = useState(0);
  const now = Date.now();
  let nextExpiry = Infinity;
  const items = props.items.flatMap((m) => {
    const expires = Number(m.expiresAt) * 1000;
    if (!m.asn || !m.prefixCount || expires <= now) return [];
    nextExpiry = Math.min(nextExpiry, expires);
    if (m.geo && m.geoExpiresAt) {
      const geoExpiry = Number(m.geoExpiresAt) * 1000;
      if (geoExpiry <= now) return [{ ...m, geo: undefined }];
      nextExpiry = Math.min(nextExpiry, geoExpiry);
    }
    return [m];
  });
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setTick(Date.now()), nextExpiry - Date.now());
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);

  if (!items.length) return null;
  if (props.showAll) return <AllMarkers {...props} items={items} />;
  return <CompactMarkers {...props} items={items} />;
}

const LABEL_MIN_PREFIXES = 3;
const MAX_LABELS = 4;
const SHIELD_SIZE = 1.55;
const LABEL_WIDTH = 12.8;
const LABEL_HEIGHT = 2.55;
const dx = (SHIELD_SIZE + LABEL_WIDTH) / 2 + 0.34;
const dy = (SHIELD_SIZE + LABEL_HEIGHT) / 2 + 0.34;
const shift = LABEL_WIDTH / 4;
const LABEL_OFFSETS = [
  [0, dy], [0, -dy],
  [-shift, dy], [shift, dy], [-shift, -dy], [shift, -dy],
  [-dx, 0], [dx, 0],
];

function CompactMarkers({ items, camera, mapScale, aspect, alerts, connections }: CompactProps) {
  const recent = items.filter((m) => m.geo).slice(0, 16);
  // Convert rem to map percentages using the broadcast scale from index.css.
  const xScale = Math.min(1, (16 / 9) / aspect);
  const yScale = xScale * aspect;
  const occupied = alerts.filter((a) => a.hasLocation).map((a) => ({
    x: a.xPct, y: a.yPct, w: 2.8 * xScale, h: 2.8 * yScale,
  }));
  for (const { marker, anchorX, anchorY } of connections) {
    if (!marker.hasLocation) continue;
    occupied.push({
      x: (marker.xPct + anchorX) / 2,
      y: (marker.yPct + anchorY) / 2,
      w: Math.abs(marker.xPct - anchorX),
      h: Math.abs(marker.yPct - anchorY),
    });
  }
  function reserve(x: number, y: number, width: number, height: number) {
    const w = width * xScale;
    const h = height * yScale;
    // Keep the broadcast header, alert cards and bottom deck clear.
    if (x - w / 2 < 1 || x + w / 2 > 99 || y - h / 2 < 11.5 || y + h / 2 > 72) return false;
    if (occupied.some((b) =>
      Math.abs(x - b.x) < (w + b.w) / 2 + 0.25 && Math.abs(y - b.y) < (h + b.h) / 2 + 0.3
    )) return false;
    occupied.push({ x, y, w, h });
    return true;
  }

  // The collector orders networks by distinct prefixes, then recency.
  // Reserve all shields first so labels never cover a nearby signal.
  const shields = recent.flatMap((item) => {
    if (!item.geo || !item.asn || !item.prefixCount) return [];
    const pos = geoToViewportPercent(item.geo.lat, item.geo.lon, camera, mapScale, aspect);
    if (!pos || !reserve(pos.xPct, pos.yPct, SHIELD_SIZE, SHIELD_SIZE)) return [];
    return [{ item, ...pos }];
  });
  let labels = 0;
  return (
    <>
      {shields.map(({ item, xPct, yPct }) => {
        const name = item.asName && item.asName !== `AS${item.asn}`
          ? `AS${item.asn} · ${item.asName}` : `AS${item.asn}`;
        const count = item.prefixCount.toLocaleString('en-US');
        const detail = `DDoS Mitigation · ${count} ${item.prefixCount === 1 ? 'prefix' : 'prefixes'}`;
        const offset = item.prefixCount >= LABEL_MIN_PREFIXES && labels < MAX_LABELS
          ? LABEL_OFFSETS.find(([x, y]) =>
              reserve(xPct + x * xScale, yPct + y * yScale, LABEL_WIDTH, LABEL_HEIGHT))
          : undefined;
        if (offset !== undefined) labels++;
        return (
          <div
            key={item.asn}
            role="img"
            aria-label={`${name}, ${detail}`}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${xPct}%`, top: `${yPct}%`, width: `${SHIELD_SIZE}rem` }}
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="block w-full drop-shadow-[0_0_6px_#ad56ff]"
              strokeLinejoin="round"
            >
              <path d="M12 1.5 21 5v6c0 5-4 9-9 11.5C7 20 3 16 3 11V5Z" fill="#341253" stroke="#e0b0ff" strokeWidth="1.8" />
              <path d="M8 11.5 11 14.5 16.5 8.5" fill="none" stroke="#f8eeff" strokeWidth="2" strokeLinecap="round" />
            </svg>
            {offset !== undefined && (
              <div
                className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center rounded-[0.3rem] border border-[#d296ff]/65 bg-[#100a20]/95 px-[0.4rem] leading-tight shadow-lg"
                style={{
                  left: `calc(50% + ${offset[0]}rem)`,
                  top: `calc(50% + ${offset[1]}rem)`,
                  width: `${LABEL_WIDTH}rem`,
                  height: `${LABEL_HEIGHT}rem`,
                }}
              >
                <span className="font-display text-[0.87rem] font-bold text-white max-w-full truncate">{name}</span>
                <span className="text-[0.75rem] font-semibold text-[#dfafff] whitespace-nowrap">{detail}</span>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

// Keep the header and broadcast deck clear while fitting every network.
function placeMarkers({ items, camera, mapScale, aspect }: Props) {
  const anchors = items.map((item) => ({
    item,
    point: item.geo && geoToViewportPercent(item.geo.lat, item.geo.lon, camera, mapScale, aspect),
  }));
  const xUnit = Math.min(1, (16 / 9) / aspect);
  const yUnit = xUnit * aspect;
  const cols = Math.max(1, Math.floor(98 / (16.2 * xUnit)));
  const rows = Math.max(1, Math.floor(74 / (2.9 * yUnit)));
  const scale = Math.min(1, Math.sqrt((cols * rows) / Math.max(1, items.length)));
  const nx = Math.ceil(cols / scale);
  const ny = Math.ceil(rows / scale);
  const cellW = 98 / nx;
  const cellH = 74 / ny;
  const size = Math.min(cellW / 16.2, cellH / (2.9 * aspect), xUnit);
  const slots = Array.from({ length: nx * ny }, (_, i) => {
    const x = 1 + (i % nx + 0.5) * cellW;
    const y = 8 + (Math.floor(i / nx) + 0.5) * cellH;
    const coversPoint = anchors.some(({ point }) => point &&
      Math.abs(x - point.xPct) < cellW / 2 && Math.abs(y - point.yPct) < cellH / 2);
    return { x, y, penalty: coversPoint ? 40 : 0 };
  });

  // Stable order keeps nearby shields from swapping places when counts change.
  anchors.sort((a, b) => a.item.asn - b.item.asn);
  const placed = anchors.map(({ item, point }) => {
    let best = 0;
    let score = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const { x, y, penalty } = slots[i];
      // Unlocated signals sit at the edge with an explicit label and no map pin.
      const distance = point
        ? (x - point.xPct) ** 2 + ((y - point.yPct) / aspect) ** 2
        : x * 100 + y;
      if (distance + penalty < score) {
        best = i;
        score = distance + penalty;
      }
    }
    const { x, y } = slots[best];
    slots[best] = slots[slots.length - 1];
    slots.pop();
    return { item, point, x, y };
  });
  return { placed, size };
}

function AllMarkers(props: Props) {
  const { placed, size } = placeMarkers(props);
  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
        {placed.map(({ item, point, x, y }) => point && (
          <g key={item.asn}>
            <line x1={point.xPct} y1={point.yPct} x2={x} y2={y} stroke="#d296ff" strokeOpacity="0.85" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
            <ellipse cx={point.xPct} cy={point.yPct} rx="0.18" ry={0.18 * props.aspect} fill="#efd4ff" stroke="#9235c9" strokeWidth="1.3" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      {placed.map(({ item, point, x, y }) => {
        const name = item.asName && item.asName !== `AS${item.asn}`
          ? `AS${item.asn} · ${item.asName}` : `AS${item.asn}`;
        const count = item.prefixCount.toLocaleString('en-US');
        const prefixes = `${count} ${item.prefixCount === 1 ? 'prefix' : 'prefixes'}`;
        const detail = `DDoS Mitigation · ${prefixes}`;
        const status = point ? '' : item.geo ? 'Outside map' : 'No location';
        return (
          <div
            key={item.asn}
            role="img"
            aria-label={`${name}, ${detail}${status && ', ' + status}`}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-[0.32em] px-[0.42em] rounded-[0.3em] border border-[#d296ff]/65 bg-[#100a20]/95 leading-tight shadow-lg"
            style={{ left: `${x}%`, top: `${y}%`, fontSize: `${size}vw`, width: '15.7em', height: '2.55em' }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="w-[1.45em] shrink-0 drop-shadow-[0_0_5px_#ad56ff]" strokeLinejoin="round">
              <path d="M12 1.5 21 5v6c0 5-4 9-9 11.5C7 20 3 16 3 11V5Z" fill="#341253" stroke="#e0b0ff" strokeWidth="1.8" />
              <path d="M8 11.5 11 14.5 16.5 8.5" fill="none" stroke="#f8eeff" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <div className="min-w-0">
              <div className="font-display text-[0.87em] font-bold text-white truncate">{name}</div>
              <div className="text-[0.75em] font-semibold text-[#dfafff] truncate">
                {status ? `${status} · ${prefixes}` : detail}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
