import { useEffect, useMemo, useState } from 'react';
import type { MitigationMarker } from '../gen/livemap/v1/livemap_pb';

const ROWS = 3;

interface Entry {
  network: MitigationMarker;
  family: 'IPv4' | 'IPv6' | null;
  length: number;
  count: number;
}

function rank(entries: Entry[]) {
  // A shorter CIDR prefix covers a larger subnet within the same address family.
  return entries.sort((a, b) =>
    a.length - b.length || b.count - a.count || a.network.asn - b.network.asn,
  );
}

function rankNetworks(items: MitigationMarker[]) {
  const v4: Entry[] = [];
  const v6: Entry[] = [];
  let maxCount = 1;
  for (const network of items) {
    const { ipv4PrefixCount, ipv6PrefixCount } = network;
    if (ipv4PrefixCount) {
      v4.push({ network, family: 'IPv4', length: network.largestIpv4PrefixLength, count: ipv4PrefixCount });
    }
    if (ipv6PrefixCount) {
      v6.push({ network, family: 'IPv6', length: network.largestIpv6PrefixLength, count: ipv6PrefixCount });
    }
    // Older collectors only send a combined prefix count.
    if (!ipv4PrefixCount && !ipv6PrefixCount) {
      v4.push({ network, family: null, length: 0, count: network.prefixCount });
      maxCount = Math.max(maxCount, network.prefixCount);
    } else {
      maxCount = Math.max(maxCount, ipv4PrefixCount, ipv6PrefixCount);
    }
  }
  return { groups: [rank(v4), rank(v6)].filter((group) => group.length), maxCount };
}

function NetworkBar({ entry, maxCount, expanded }: {
  entry: Entry;
  maxCount: number;
  expanded: boolean;
}) {
  const { network, family, count } = entry;
  const asn = `AS${network.asn}`;
  const name = network.asName && network.asName !== asn ? network.asName : '';
  const accent = family === 'IPv6' ? '#76e8ff' : '#deaaff';
  return (
    <li className="min-w-0 self-end space-y-[0.12rem]">
      <div className={`flex items-baseline gap-x-[0.35rem] ${expanded ? 'flex-wrap leading-[1.05]' : 'leading-[1.12]'}`}>
        <span
          className={`text-deck-emphasis font-bold text-[#f4f8fd] ${expanded && name
            ? 'basis-full line-clamp-2 break-words'
            : 'truncate'}`}
        >
          {name || asn}
        </span>
        {name && (
          <span className="shrink-0 font-mono-num text-deck-detail text-[#9eb6cf]">{asn}</span>
        )}
        <span className="ml-auto shrink-0 font-mono-num text-deck-value font-semibold" style={{ color: accent }}>
          {count.toLocaleString('en-US')} {count === 1 ? 'prefix' : 'prefixes'}
        </span>
      </div>
      <div className="h-[0.3rem] w-full rounded-full bg-[#091322] overflow-hidden" aria-hidden="true">
        <div
          className="h-full rounded-full transition-[width] duration-700"
          style={{
            width: `${(count / maxCount) * 100}%`,
            minWidth: '2px',
            background: `linear-gradient(90deg, #7c5ceb 0%, ${accent} 100%)`,
          }}
        />
      </div>
    </li>
  );
}

export function MitigationPanel({ items, durationMs }: { items: MitigationMarker[]; durationMs: number }) {
  const { groups, maxCount } = useMemo(() => rankNetworks(items), [items]);
  const pageSize = groups.length === 1 ? ROWS * 2 : ROWS;
  const pages = Math.max(1, ...groups.map((rows) => Math.ceil(rows.length / pageSize)));
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (pages <= 1) return;
    const id = window.setInterval(() => setPage((p) => p + 1), Math.min(6000, durationMs / pages));
    return () => window.clearInterval(id);
  }, [pages, durationMs]);

  if (!items.length) {
    return <p className="text-center text-deck-emphasis text-[#c2d6ea]">No recent mitigation signals.</p>;
  }

  return (
    <div className="flex flex-col gap-[0.25rem] min-w-0">
      <div className="flex items-center gap-[1.25rem]">
        {groups.map((rows) => {
          const start = ((page % pages) % Math.ceil(rows.length / pageSize)) * pageSize;
          const visible = rows.slice(start, start + pageSize);
          const split = groups.length === 1;
          const rowCount = Math.ceil(visible.length / (split ? 2 : 1));
          const expanded = rowCount === 1 || (rowCount === 2 && pages === 1);
          return (
            <ol
              key={rows[0].family ?? 'combined'}
              aria-label={rows[0].family ?? 'Networks'}
              className={`grid flex-1 min-w-0 gap-x-[1.25rem] gap-y-[0.32rem] ${split ? 'grid-cols-2' : 'grid-cols-1'}`}
            >
              {visible.map((entry) => (
                <NetworkBar key={entry.network.asn} entry={entry} maxCount={maxCount} expanded={expanded} />
              ))}
            </ol>
          );
        })}
      </div>
      {pages > 1 && (
        <span className="self-end font-mono-num text-deck-detail leading-tight text-[#9eb6cf]">
          {page % pages + 1}/{pages}
        </span>
      )}
    </div>
  );
}
