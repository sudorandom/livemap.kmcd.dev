import type { MitigationBreakdown, MitigationCountry } from '../gen/livemap/v1/livemap_pb';
import type { MetricHistoryItem } from '../grpc/liveMapClient';
import { MetricTrendChart } from './MetricTrendChart';

const V4 = '#dba5ff';
const V6 = '#76e8ff';

function ComparisonBar({ counts, total }: { counts: number[]; total: number }) {
  return (
    <div aria-hidden="true" className="flex h-[0.4rem] rounded-full overflow-hidden bg-[#192539]">
      {counts.map((count, i) => (
        <div
          key={i}
          className="transition-[width] duration-300"
          style={{ width: `${100 * count / total}%`, background: i === 0 ? V4 : V6 }}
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
  ];
  const targets = [
    { label: 'Single IP', v4: breakdown.ipv4Hosts, v6: breakdown.ipv6Hosts },
    { label: 'Address block', v4: breakdown.ipv4Blocks, v6: breakdown.ipv6Blocks },
  ];

  const activeTargets = activePrefixCount ?? total;
  const singleIpTotal = breakdown.ipv4Hosts + breakdown.ipv6Hosts;
  const blockTotal = breakdown.ipv4Blocks + breakdown.ipv6Blocks;
  const historyPrefixes = metricHistory.map((p) => p.mitigationPrefixes);
  const topCountries = countries
    .filter((c) => c.countryCode)
    .slice(0, 3)
    .map((c) => `${c.countryCode} ${c.singleIps + c.addressBlocks}`)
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

      {/* Column 2: Targets (Single IP vs Address Block, IPv4/IPv6) */}
      <div className="border-l hud-divider pl-[1.05rem] flex flex-col justify-center min-w-0">
        <div className="flex items-center justify-between">
          <h3 className="font-display font-bold uppercase tracking-[0.06em] text-deck-value text-[#b8cce4]">
            Prefixes by target
          </h3>
          <div className="flex gap-[0.65rem] font-mono-num text-deck-label font-semibold">
            <span style={{ color: V4 }}>IPv4</span>
            <span style={{ color: V6 }}>IPv6</span>
          </div>
        </div>
        <div className="mt-[0.34rem] grid gap-[0.42rem] text-deck-detail">
          {targets.map(({ label, v4, v6 }) => (
            <div key={label}>
              <div className="flex items-center justify-between mb-[0.22rem]">
                <span>{label}</span>
                <span className="flex gap-[0.65rem] font-mono-num text-deck-detail font-semibold text-right">
                  <span className="min-w-[2.1rem]" style={{ color: V4 }}>{v4.toLocaleString('en-US')}</span>
                  <span className="min-w-[2.1rem]" style={{ color: V6 }}>{v6.toLocaleString('en-US')}</span>
                </span>
              </div>
              <ComparisonBar counts={[v4, v6]} total={total} />
            </div>
          ))}
        </div>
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
            footerLeft={`${singleIpTotal} hosts · ${blockTotal} blocks`}
            footerRight={topCountries || `${countries.length} countries`}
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
            <div className="font-mono-num text-deck-label text-[#9eb6cf] truncate">
              {singleIpTotal} single-IP · {blockTotal} block{topCountries ? ` · ${topCountries}` : ''}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
