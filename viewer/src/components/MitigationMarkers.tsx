import { useEffect, useState } from 'react';
import { placeMitigations } from '../engine/mitigationLayout';
import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import { countryNameFromCode } from '../grpc/liveMapClient';
import type { MitigationCountry, MitigationMarker } from '../gen/livemap/v1/livemap_pb';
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
  panel?: false;
  alerts: Anchor[];
  connections: { marker: Anchor; anchorX: number; anchorY: number }[];
}

interface PanelProps extends Props {
  panel: true;
  countries?: MitigationCountry[];
}

export function MitigationMarkers(props: CompactProps | PanelProps) {
  // Expire even if the summary stream stalls while the map is open.
  const [, setTick] = useState(0);
  const now = Date.now();
  let nextExpiry = Infinity;
  const countries = props.panel && props.countries?.length
    ? props.countries.filter((country) => {
        const expiry = Number(country.expiresAt) * 1000;
        if (expiry <= now) return false;
        nextExpiry = Math.min(nextExpiry, expiry);
        return true;
      })
    : undefined;
  const items = props.items.flatMap((m) => {
    const expires = Number(m.expiresAt) * 1000;
    if (!m.asn || !m.prefixCount || expires <= now) return [];
    nextExpiry = Math.min(nextExpiry, expires);
    if (props.panel && !countries && m.recentPrefixes?.length) {
      const recentPrefixes = m.recentPrefixes.filter((prefix) => {
        const expiry = Number(prefix.expiresAt) * 1000;
        if (expiry <= now) return false;
        nextExpiry = Math.min(nextExpiry, expiry);
        return true;
      });
      m = { ...m, recentPrefixes };
    }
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
  if (props.panel) return <PanelMarkers {...props} items={items} countries={countries} />;
  return <CompactMarkers {...props} items={items} />;
}

const SHIELD_SIZE = 1.25;

function Shield({ asn }: { asn: number }) {
  // Stagger the waves without resetting them when telemetry refreshes.
  const delay = -(asn % 17) * 0.15;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="mitigation-pulse">
      <path
        d="M12 1.5 21 5v6c0 5-4 9-9 11.5C7 20 3 16 3 11V5Z"
        fill="#bf69ff" fillOpacity="0.14" stroke="#d296ff" strokeWidth="1.5" strokeLinejoin="round"
        style={{ animationDelay: `${delay}s` }}
      />
      <circle cx="12" cy="12" r="2.1" fill="#e2bbff" />
    </svg>
  );
}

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
  function reserveShield(x: number, y: number) {
    const w = SHIELD_SIZE * xScale;
    const h = SHIELD_SIZE * yScale;
    // Keep the broadcast header, alert cards and bottom deck clear.
    if (x - w / 2 < 1 || x + w / 2 > 99 || y - h / 2 < 11.5 || y + h / 2 > 72) return false;
    if (occupied.some((b) =>
      Math.abs(x - b.x) < (w + b.w) / 2 + 0.25 && Math.abs(y - b.y) < (h + b.h) / 2 + 0.3
    )) return false;
    occupied.push({ x, y, w, h });
    return true;
  }

  // The collector orders networks by distinct prefixes, then recency.
  const shields = recent.flatMap((item) => {
    if (!item.geo || !item.asn || !item.prefixCount) return [];
    const pos = geoToViewportPercent(item.geo.lat, item.geo.lon, camera, mapScale, aspect);
    if (!pos || !reserveShield(pos.xPct, pos.yPct)) return [];
    return [{ item, ...pos }];
  });
  return (
    <>
      {shields.map(({ item, xPct, yPct }) => {
        const name = item.asName && item.asName !== `AS${item.asn}`
          ? `AS${item.asn} · ${item.asName}` : `AS${item.asn}`;
        const count = item.prefixCount.toLocaleString('en-US');
        const detail = `DDoS Mitigation · ${count} ${item.prefixCount === 1 ? 'prefix' : 'prefixes'}`;
        return (
          <div
            key={item.asn}
            role="img"
            aria-label={`${name}, ${detail}`}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${xPct}%`, top: `${yPct}%`, width: `${SHIELD_SIZE}rem` }}
          >
            <Shield asn={item.asn} />
          </div>
        );
      })}
    </>
  );
}

const CARD_HEIGHT = 5.05;

function prefixPreview(item: MitigationMarker) {
  const recent = item.recentPrefixes ?? [];
  // Reserve both lines for a long IPv6 address so the mask stays visible.
  return recent.slice(0, recent.some((p) => p.cidr.length > 24) ? 1 : 2);
}

// Older collectors only provide per-ASN summaries. Never infer a country
// from an ASN's latest coordinate or a sample of its prefixes.
function networkLabel(item: MitigationMarker, hasLocation: boolean) {
  const asn = `AS${item.asn}`;
  const name = item.asName && item.asName !== asn ? item.asName : '';
  const prefixes = `${item.prefixCount.toLocaleString('en-US')} ${item.prefixCount === 1 ? 'prefix' : 'prefixes'}`;
  const preview = prefixPreview(item);
  const summary = preview.length && preview.length < item.prefixCount ? `${preview.length} of ${prefixes}` : prefixes;
  const details = preview.map(({ cidr, originCount }) =>
    `${cidr}, ${originCount} origin ${originCount === 1 ? 'ASN' : 'ASNs'}`);
  const status = hasLocation ? '' : item.geo ? 'Outside map' : 'No location';
  return {
    label: [`${asn}${name && ' · ' + name}`, 'DDoS Mitigation', summary, status, ...details].filter(Boolean).join(', '),
    content: (
      <>
        <div className="flex items-baseline justify-between gap-[0.4em]">
          <span className="font-display font-bold text-white truncate">{name || asn}</span>
          {name && <span className="text-[0.8em] font-semibold text-[#dfafff]">{asn}</span>}
        </div>
        <div className="flex items-center justify-between gap-[0.4em] text-[0.8em] font-semibold text-[#dfafff]">
          <span className="shrink-0">{summary}</span>
          {status && <span className="truncate">{status}</span>}
          {preview.length > 0 && <span className="shrink-0">Origin ASNs</span>}
        </div>
        {preview.map(({ cidr, originCount }) => (
          <div key={cidr} className="flex justify-between gap-[0.5em] font-mono-num text-[0.78em] text-[#e2eefb]">
            <span className="break-all text-balance">{cidr}</span>
            <span className="shrink-0 font-semibold text-[#dfafff]">{originCount.toLocaleString('en-US')}</span>
          </div>
        ))}
      </>
    ),
  };
}

function countryLabel(country: MitigationCountry, names: Map<number, string>, rows: number) {
  const title = country.countryCode ? countryNameFromCode(country.countryCode) : 'Unknown country';
  const { singleIps, addressBlocks, asns } = country;
  const count = singleIps + addressBlocks;
  const prefixes = `${count.toLocaleString('en-US')} ${count === 1 ? 'prefix' : 'prefixes'}`;
  const hosts = `${singleIps.toLocaleString('en-US')} single ${singleIps === 1 ? 'IP' : 'IPs'}`;
  const blocks = `${addressBlocks.toLocaleString('en-US')} ${addressBlocks === 1 ? 'block' : 'blocks'}`;
  const networks = asns.map((asn) => {
    const name = names.get(asn);
    return { asn: `AS${asn}`, name: name && name !== `AS${asn}` ? name : '' };
  });
  const remaining = networks.length - rows;
  return {
    label: [title, 'DDoS Mitigation', prefixes, hosts, blocks,
      ...networks.map(({ asn, name }) => [asn, name].filter(Boolean).join(' '))].join(', '),
    content: (
      <>
        <div className="flex items-baseline justify-between gap-[0.4em] font-bold">
          <span className="font-display text-white truncate">{title}</span>
          <span className="shrink-0 text-[0.84em] text-[#dfafff]">{prefixes}</span>
        </div>
        <div className="flex items-baseline justify-between text-[0.8em] font-semibold text-[#dfafff]">
          <span>{hosts} · {blocks}</span>
          {remaining > 0 && <span>+{remaining} more {remaining === 1 ? 'ASN' : 'ASNs'}</span>}
        </div>
        {networks.slice(0, rows).map(({ asn, name }) => (
          <div key={asn} className="flex gap-[0.6em] items-baseline text-[0.8em] leading-[1.2] text-[#e2eefb]">
            <span className="font-mono-num shrink-0 text-[#b6c4df]">{asn}</span>
            <span className="truncate font-semibold">{name}</span>
          </div>
        ))}
      </>
    ),
  };
}

function PanelMarkers({ items, countries, camera, mapScale, aspect }: PanelProps) {
  const names = new Map(items.map((item) => [item.asn, item.asName]));
  const rows = countries ? Math.min(countries.length > 8 ? 3 : 5,
    Math.max(1, ...countries.map((country) => country.asns.length))) : 0;
  const project = (lat: number, lon: number) => geoToViewportPercent(lat, lon, camera, mapScale, aspect);
  const anchors = countries ? countries.map((country) => {
    const coords = COUNTRY_CENTROIDS[country.countryCode];
    const point = coords && project(...coords);
    return {
      id: country.countryCode || 'unknown', seed: country.asns[0] ?? 0,
      hasLocation: !!point, xPct: point?.xPct ?? 0, yPct: point?.yPct ?? 0,
      ...countryLabel(country, names, rows),
    };
  }) : items.map((item) => {
    const point = item.geo && project(item.geo.lat, item.geo.lon);
    return {
      id: String(item.asn), seed: item.asn,
      hasLocation: !!point, xPct: point?.xPct ?? 0, yPct: point?.yPct ?? 0,
      ...networkLabel(item, !!point),
    };
  });

  const height = countries ? 3.1 + rows * 0.96
    : items.some((item) => item.recentPrefixes?.length) ? CARD_HEIGHT : 3.1;
  const { size, cards, overflow } = placeMitigations(anchors, aspect, height);
  const located = cards.map(({ marker }) => marker).filter((m) => m.hasLocation);

  // Multiple networks at one location share the same pin. Keep nearby but
  // distinct points at their true positions, using dots when shields would overlap.
  const pins = [...new Map(located.map((m) => [`${m.xPct},${m.yPct}`, m])).values()];
  const shieldWidth = SHIELD_SIZE * size;

  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
        {overflow.map(({ id, hasLocation, xPct, yPct }) => hasLocation && (
          <ellipse key={id} cx={xPct} cy={yPct} rx={0.16 * size} ry={0.16 * size * aspect}
            fill="#d296ff" fillOpacity="0.65" />
        ))}
        {cards.map((card) => {
          const { marker, points } = card;
          if (!points) return null;
          return (
            <g key={marker.id} fill="none" strokeLinejoin="round">
              <polyline points={points} stroke="#080412" strokeWidth="max(3.5px, 0.18vw)" vectorEffect="non-scaling-stroke" />
              <polyline points={points} stroke="#d296ff" strokeOpacity="0.8" strokeWidth="max(1.5px, 0.08vw)" vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
      </svg>
      {pins.map((pin) => {
        const crowded = pins.some((other) => other !== pin &&
          Math.abs(other.xPct - pin.xPct) < shieldWidth &&
          Math.abs(other.yPct - pin.yPct) < shieldWidth * aspect);
        return (
          <div
            key={pin.id}
            aria-hidden="true"
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%`, width: `${crowded ? 0.42 * size : shieldWidth}vw` }}
          >
            {crowded
              ? <div className="aspect-square rounded-full bg-[#e2bbff] shadow-[0_0_6px_#ad56ff]" />
              : <Shield asn={pin.seed} />}
          </div>
        );
      })}
      {overflow.length > 0 && (
        <div className="absolute left-[1.1%] top-[6.6%] text-[0.85rem] font-semibold text-[#dfafff]">
          Showing {cards.length} of {anchors.length} {countries ? 'countries' : 'ASNs'} by prefix count
        </div>
      )}
      {cards.map(({ marker, cardLeft, cardCenterY, anchorEdge, points }) => {
        const side = anchorEdge === 'left' || anchorEdge === 'right';
        return (
          <div
            key={marker.id}
            role="img"
            aria-label={marker.label}
            className="absolute -translate-y-1/2 flex flex-col rounded-[0.35em] border border-[#d296ff]/65 bg-[#100a20]/95 px-[0.65em] pt-[0.32em] leading-tight shadow-lg"
            style={{ left: `${cardLeft}%`, top: `${cardCenterY}%`, fontSize: `${size}vw`, width: '17em', height: `${height}em` }}
          >
            {points && (
              <span className="absolute size-[0.45em] rounded-full border border-white bg-[#d296ff] shadow-[0_0_8px_#ad56ff]"
                style={{ [anchorEdge]: '-0.225em', [side ? 'top' : 'left']: 'calc(50% - 0.225em)' }} />
            )}
            {marker.content}
          </div>
        );
      })}
    </>
  );
}
