import type { MitigationBreakdown, MitigationCountry } from '../gen/livemap/v1/livemap_pb';
import { countryNameFromCode, type MetricHistoryItem } from '../grpc/liveMapClient';
import { MetricTrendChart } from './MetricTrendChart';

const V4 = '#dba5ff';

function ComparisonBar({ counts, total }: { counts: number[]; total: number }) {
  return (
    <div aria-hidden="true" className="flex h-[0.4rem] rounded-full overflow-hidden bg-[#192539]">
      {counts.map((count, i) => (
        <div
          key={i}
          className="transition-[width] duration-300"
          style={{ width: `${Math.max(4, Math.min(100, (100 * count) / Math.max(1, total)))}%`, background: V4 }}
        />
      ))}
    </div>
  );
}

export function MitigationPanel({
  breakdown,
  hasMitigations,
  activeAsnCount = 0,
  activePrefixCount,
  countries = [],
  metricHistory = [],
}: {
  breakdown?: MitigationBreakdown;
  hasMitigations: boolean;
  activeAsnCount?: number;
  activePrefixCount?: number;
  countries?: MitigationCountry[];
  metricHistory?: MetricHistoryItem[];
}) {
  const total = breakdown && breakdown.standardOnly + breakdown.otherOnly + breakdown.both;
  if (!hasMitigations || !breakdown || !total) {
    return (
      <p className="text-center text-deck-emphasis text-[#c2d6ea]">
        {hasMitigations ? 'Prefix breakdown unavailable.' : 'No recent mitigation signals.'}
      </p>
    );
  }

  const tags = [
    { label: '65535:666 only', count: breakdown.standardOnly },
    { label: 'Other :666 only', count: breakdown.otherOnly },
    { label: 'Both tags', count: breakdown.both },
  ].filter((t) => t.count > 0);

  const activeTargets = activePrefixCount ?? total;
  const singleIpTotal = breakdown.ipv4Hosts + breakdown.ipv6Hosts;
  const blockTotal = breakdown.ipv4Blocks + breakdown.ipv6Blocks;
  const targetParts = [
    singleIpTotal > 0 ? `${singleIpTotal.toLocaleString('en-US')} single-IP` : '',
    blockTotal > 0 ? `${blockTotal.toLocaleString('en-US')} ${blockTotal === 1 ? 'block' : 'blocks'}` : '',
  ].filter(Boolean);
  const hostBlockFooter = [
    singleIpTotal > 0 ? `${singleIpTotal.toLocaleString('en-US')} ${singleIpTotal === 1 ? 'host' : 'hosts'}` : '',
    blockTotal > 0 ? `${blockTotal.toLocaleString('en-US')} ${blockTotal === 1 ? 'block' : 'blocks'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const historyPrefixes = metricHistory.map((p) => p.mitigationPrefixes);
  const rankedCountries = countries
    .filter((c) => c.countryCode && c.singleIps + c.addressBlocks > 0)
    .map((c) => ({
      code: c.countryCode,
      name: countryNameFromCode(c.countryCode),
      total: c.singleIps + c.addressBlocks,
    }))
    .sort((a, b) => b.total - a.total);
  const topTargeted = rankedCountries.slice(0, 4);
  const maxCountryTargets = topTargeted[0]?.total || 1;
  const topCountries = topTargeted
    .slice(0, 3)
    .map((c) => `${c.code} ${c.total}`)
    .join(' · ');

  return (
    <div className="grid grid-cols-[1.05fr_1fr_1.05fr] gap-[1.15rem] text-deck-body leading-tight text-[#e2eefb] h-full items-center">
      {/* Column 1: Active Mitigations Headline + Tag Breakdown */}
      <div className="flex flex-col justify-center min-w-0">
        <div className="flex items-baseline justify-between gap-[0.4rem]">
          <h3 className="font-display font-bold uppercase tracking-[0.06em] text-deck-value text-[#b8cce4]">
            Prefixes by blackhole tag
          </h3>
          <span className="font-mono-num text-deck-detail font-bold text-[#e7c7ff] shrink-0">
            {activeTargets.toLocaleString('en-US')} mitigated
          </span>
        </div>
        <div className="mt-[0.34rem] grid gap-[0.32rem]">
          {tags.map(({ label, count }) => (
            <div key={label} className="grid grid-cols-[6.6rem_1fr_2.6rem] items-center gap-[0.45rem] text-deck-detail">
              <span className="truncate">{label}</span>
              <ComparisonBar counts={[count]} total={total} />
              <span className="font-mono-num font-semibold text-right text-[#dba5ff]">
                {count.toLocaleString('en-US')}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Column 2: Most Targeted Countries */}
      <div className="border-l hud-divider pl-[1.05rem] flex flex-col justify-center min-w-0">
        <div className="flex items-baseline justify-between gap-[0.4rem]">
          <h3 className="font-display font-bold uppercase tracking-[0.06em] text-deck-value text-[#b8cce4]">
            Most targeted countries
          </h3>
          {rankedCountries.length > 0 && (
            <span className="font-mono-num text-deck-label text-[#9eb6cf] shrink-0">
              {rankedCountries.length} active
            </span>
          )}
        </div>
        {topTargeted.length > 0 ? (
          <div className="mt-[0.34rem] grid grid-cols-2 gap-x-[0.85rem] gap-y-[0.42rem] text-deck-detail">
            {topTargeted.map((c) => (
              <div key={c.code} className="space-y-[0.16rem] min-w-0">
                <div className="flex items-baseline justify-between gap-[0.35rem]">
                  <span className="text-[#f4f8fd] font-semibold leading-[1.18] truncate min-w-0">
                    {c.name}
                    <span className="font-mono-num text-deck-label text-[#8ea8c4] ml-[0.25rem] whitespace-nowrap">
                      {c.code}
                    </span>
                  </span>
                  <span className="font-mono-num font-semibold text-[#e7c7ff] shrink-0">
                    {c.total.toLocaleString('en-US')}
                  </span>
                </div>
                <ComparisonBar counts={[c.total]} total={maxCountryTargets} />
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-[0.34rem] text-deck-detail text-[#9eb6cf]">No country breakdown yet.</p>
        )}
      </div>

      {/* Column 3: Active Attack Count Stats + 24h Trend */}
      <div className="border-l hud-divider pl-[1.05rem] h-full flex flex-col justify-between min-w-0 py-[0.06rem]">
        {historyPrefixes.length >= 2 ? (
          <MetricTrendChart
            title="Mitigated targets (24h)"
            subtitle={`${activeTargets.toLocaleString('en-US')} active · ${activeAsnCount.toLocaleString('en-US')} ASNs`}
            series={[{ label: 'Prefixes', color: '#d296ff', values: historyPrefixes }]}
            decimals={0}
            minFloor={0}
            footerLeft={hostBlockFooter}
            footerRight={topCountries || (rankedCountries.length > 0 ? `${rankedCountries.length} ${rankedCountries.length === 1 ? 'country' : 'countries'}` : '')}
          />
        ) : (
          <div className="flex flex-col justify-center gap-[0.32rem] h-full">
            <div className="font-display font-bold uppercase tracking-[0.06em] text-deck-label text-[#a5bdd6]">
              Active DDoS Mitigations
            </div>
            <div className="flex items-baseline gap-[0.55rem] font-mono-num">
              <span className="text-deck-title font-bold text-[#e7c7ff]">
                {activeTargets.toLocaleString('en-US')}
              </span>
              <span className="text-deck-detail text-[#c2d6ea]">
                active {activeTargets === 1 ? 'target' : 'targets'} across {activeAsnCount.toLocaleString('en-US')} {activeAsnCount === 1 ? 'network' : 'networks'}
              </span>
            </div>
            {(targetParts.length > 0 || topCountries) && (
              <div className="font-mono-num text-deck-label text-[#9eb6cf] truncate">
                {[...targetParts, topCountries].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
