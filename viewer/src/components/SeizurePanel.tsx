import { useMemo } from 'react';
import { countryNameFromCode, type SeizureItem } from '../grpc/liveMapClient';

interface SeizurePanelProps {
  seizures: SeizureItem[];
}

interface AffectedNetworkRow {
  key: string;
  asn: number;
  name: string;
  agencyLabel: string;
  agencyAsn: number;
  seizedPct: number | null;
  fallbackBlocks: number;
  seizedAtTs: number;
  sortWeight: number;
}

function formatSeizureDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

interface SeizingAgencyRow {
  asn: number;
  name: string;
  country: string;
  blocks: number;
}

function shortAgencyLabel(s: SeizureItem): string {
  const org = (s.agencyOrg || '').trim();
  if (org && org.length <= 18) return org;
  const name = (s.agencyName || '').trim();
  const paren = name.match(/\(([A-Z0-9-]{2,10})\)/);
  if (paren) return paren[1];
  if (name) return name;
  return `AS${s.agencyAsn}`;
}

function formatSeizedPct(pct: number): string {
  if (pct >= 99.5) return '100%';
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

export function SeizurePanel({ seizures }: SeizurePanelProps) {
  const affectedRows = useMemo<AffectedNetworkRow[]>(() => {
    const rows: AffectedNetworkRow[] = [];
    for (const s of seizures) {
      const agencyLabel = shortAgencyLabel(s);
      if (Array.isArray(s.seizedAsns) && s.seizedAsns.length > 0) {
        for (const victim of s.seizedAsns) {
          const pct =
            typeof victim.seizedPct === 'number' && Number.isFinite(victim.seizedPct)
              ? Math.max(0, Math.min(100, victim.seizedPct))
              : victim.totalPrefixes && victim.totalPrefixes > 0
                ? Math.max(0, Math.min(100, (victim.prefixCount / victim.totalPrefixes) * 100))
                : victim.totalIpv4Ips && victim.totalIpv4Ips > 0 && victim.ipv4Ips !== undefined
                  ? Math.max(0, Math.min(100, (victim.ipv4Ips / victim.totalIpv4Ips) * 100))
                  : null;
          rows.push({
            key: `${s.id}:victim:${victim.asn}`,
            asn: victim.asn,
            name: victim.name || `AS${victim.asn}`,
            agencyLabel,
            agencyAsn: s.agencyAsn,
            seizedPct: pct,
            fallbackBlocks: victim.prefixCount,
            seizedAtTs: victim.seizedAtTs || s.seizedAtTs || 0,
            sortWeight: victim.prefixCount,
          });
        }
      } else {
        rows.push({
          key: `${s.id}:agency:${s.agencyAsn}`,
          asn: s.agencyAsn,
          name: s.agencyName || s.agencyOrg || `AS${s.agencyAsn}`,
          agencyLabel: 'Law enforcement sinkhole',
          agencyAsn: s.agencyAsn,
          seizedPct: null,
          fallbackBlocks: s.prefixCount,
          seizedAtTs: s.seizedAtTs || 0,
          sortWeight: s.prefixCount,
        });
      }
    }
    return rows.sort((a, b) => b.sortWeight - a.sortWeight).slice(0, 3);
  }, [seizures]);

  const agencies = useMemo<SeizingAgencyRow[]>(() => {
    const byAsn = new Map<number, SeizingAgencyRow>();
    for (const s of seizures) {
      const existing = byAsn.get(s.agencyAsn);
      if (existing) {
        existing.blocks += s.prefixCount;
      } else {
        byAsn.set(s.agencyAsn, {
          asn: s.agencyAsn,
          name: shortAgencyLabel(s),
          country: s.agencyCountry ? countryNameFromCode(s.agencyCountry) : '',
          blocks: s.prefixCount,
        });
      }
    }
    return [...byAsn.values()]
      .sort((a, b) => b.blocks - a.blocks || a.asn - b.asn)
      .slice(0, 4);
  }, [seizures]);

  if (!seizures.length) {
    return (
      <p className="text-center text-deck-emphasis text-[#c2d6ea]">
        No active law enforcement BGP seizures detected.
      </p>
    );
  }

  const maxAgencyBlocks = Math.max(1, ...agencies.map((a) => a.blocks));

  return (
    <div className="grid grid-cols-[1.55fr_1fr] gap-x-[1.15rem] items-center h-full">
      {/* Middle Section: Affected Network + % of Blocks Seized */}
      <table
        className="w-full table-fixed text-right leading-none"
        aria-label="Networks with IP blocks seized by law enforcement"
      >
        <colgroup>
          <col />
          <col className="w-[10.8rem]" />
        </colgroup>
        <thead className="font-mono-num text-deck-label text-[#a5bdd6] uppercase tracking-[0.03em]">
          <tr className="h-[1.14rem]">
            <th scope="col" className="text-left">Affected Network</th>
            <th scope="col" className="text-[#ffe18c]">Blocks Seized</th>
          </tr>
        </thead>
        <tbody>
          {affectedRows.map((row) => {
            const asnTag = `AS${row.asn}`;
            const hasDistinctName = row.name && row.name !== asnTag;
            const isAgencyFallback = row.agencyLabel === 'Law enforcement sinkhole';
            const dateStr = formatSeizureDate(row.seizedAtTs);
            const subtitle = isAgencyFallback
              ? dateStr
                ? `Law enforcement sinkhole · ${dateStr}`
                : 'Active law enforcement sinkhole'
              : dateStr
                ? `Seized by ${row.agencyLabel} · ${dateStr}`
                : `Seized by ${row.agencyLabel} · AS${row.agencyAsn}`;
            const barWidth = row.seizedPct !== null ? Math.max(6, Math.min(100, row.seizedPct)) : 100;

            return (
              <tr key={row.key} className="h-[2.35rem] border-t hud-divider">
                <th scope="row" className="text-left pr-[0.8rem]">
                  <div className="flex items-baseline gap-[0.42rem] text-deck-body text-[#f4f8fd] min-w-0">
                    <span className="truncate font-bold">
                      {hasDistinctName ? row.name : asnTag}
                    </span>
                    {hasDistinctName && (
                      <span className="font-mono-num text-deck-detail text-[#9eb6cf] shrink-0">
                        {asnTag}
                      </span>
                    )}
                  </div>
                  <div className="mt-[0.14rem] font-mono-num text-deck-label font-medium text-[#a5bdd6] truncate">
                    {subtitle}
                  </div>
                </th>
                <td className="font-mono-num">
                  {row.seizedPct !== null ? (
                    <div className="flex items-center justify-end gap-[0.55rem]">
                      <div
                        aria-hidden="true"
                        className="h-[0.4rem] flex-1 rounded-full overflow-hidden bg-[#192539]"
                      >
                        <div
                          className="h-full rounded-full bg-[#f6c453]"
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                      <span className="w-[3.4rem] text-right text-deck-emphasis font-bold text-[#ffe18c] shrink-0">
                        {formatSeizedPct(row.seizedPct)}
                      </span>
                    </div>
                  ) : (
                    <span className="text-deck-emphasis font-bold text-[#ffe18c]">
                      {row.fallbackBlocks.toLocaleString('en-US')}{' '}
                      <span className="text-deck-label font-semibold text-[#c2d6ea]">
                        {row.fallbackBlocks === 1 ? 'block' : 'blocks'}
                      </span>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Right Column: Seizing Agencies + Total Seized Blocks */}
      <div className="border-l hud-divider pl-[1.05rem] h-full min-h-0 flex flex-col justify-between min-w-0 py-[0.12rem]">
        <div className="flex items-baseline justify-between font-mono-num text-deck-label uppercase tracking-[0.04em] text-[#a5bdd6] shrink-0">
          <span>Seizing Agencies</span>
          <span className="text-[#ffe18c] font-semibold">Blocks</span>
        </div>
        <div className="flex-1 flex flex-col justify-center gap-[0.36rem] min-h-0 mt-[0.2rem]">
          {agencies.map((agency) => {
            const pct = Math.max(12, Math.min(100, (agency.blocks / maxAgencyBlocks) * 100));
            return (
              <div
                key={agency.asn}
                className="relative flex items-center justify-between gap-[0.55rem] px-[0.38rem] py-[0.28rem] rounded-[0.2rem] overflow-hidden"
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 pointer-events-none"
                  style={{
                    width: `${pct}%`,
                    background: 'linear-gradient(90deg, rgba(246,196,83,0.24) 0%, rgba(246,196,83,0.04) 100%)',
                  }}
                />
                <div className="relative z-10 min-w-0">
                  <div className="flex items-baseline gap-[0.38rem] min-w-0">
                    <span className="font-bold text-deck-detail text-[#f4f8fd] truncate">
                      {agency.name}
                    </span>
                    <span className="font-mono-num text-deck-label text-[#9eb6cf] shrink-0">
                      AS{agency.asn}
                    </span>
                  </div>
                  {agency.country && (
                    <div className="text-[0.76rem] text-[#a5bdd6] leading-tight truncate">
                      {agency.country}
                    </div>
                  )}
                </div>
                <span className="relative z-10 font-mono-num text-deck-emphasis font-bold text-[#ffe18c] shrink-0">
                  {agency.blocks.toLocaleString('en-US')}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
