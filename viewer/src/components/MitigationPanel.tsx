import type { MitigationBreakdown } from '../gen/livemap/v1/livemap_pb';

const V4 = '#dba5ff';
const V6 = '#76e8ff';

function ComparisonBar({ counts, total }: { counts: number[]; total: number }) {
  return (
    <div aria-hidden="true" className="flex h-[0.42rem] rounded-full overflow-hidden bg-[#192539]">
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

export function MitigationPanel({ breakdown, hasMitigations }: {
  breakdown?: MitigationBreakdown;
  hasMitigations: boolean;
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

  return (
    <div className="grid grid-cols-2 gap-[1.4rem] text-deck-body leading-tight text-[#e2eefb]">
      <div>
        <h3 className="font-display font-bold uppercase tracking-[0.07em] text-deck-emphasis text-[#b8cce4]">
          Prefixes by blackhole tag
        </h3>
        <div className="mt-[0.4rem] grid gap-[0.38rem]">
          {tags.map(({ label, count }) => (
            <div key={label} className="grid grid-cols-[7.1rem_1fr_3rem] items-center gap-[0.5rem]">
              <span>{label}</span>
              <ComparisonBar counts={[count]} total={total} />
              <span className="font-mono-num font-semibold text-right text-[#dba5ff]">
                {count.toLocaleString('en-US')}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="border-l hud-divider pl-[1.3rem]">
        <div className="flex items-center justify-between">
          <h3 className="font-display font-bold uppercase tracking-[0.07em] text-deck-emphasis text-[#b8cce4]">
            Prefixes by target
          </h3>
          <div className="flex gap-[0.8rem] font-mono-num text-deck-detail font-semibold">
            <span style={{ color: V4 }}>IPv4</span>
            <span style={{ color: V6 }}>IPv6</span>
          </div>
        </div>
        <div className="mt-[0.4rem] grid gap-[0.45rem]">
          {targets.map(({ label, v4, v6 }) => (
            <div key={label}>
              <div className="flex items-center justify-between mb-[0.3rem]">
                <span>{label}</span>
                <span className="flex gap-[0.8rem] font-mono-num text-deck-value font-semibold text-right">
                  <span className="min-w-[2.4rem]" style={{ color: V4 }}>{v4.toLocaleString('en-US')}</span>
                  <span className="min-w-[2.4rem]" style={{ color: V6 }}>{v6.toLocaleString('en-US')}</span>
                </span>
              </div>
              <ComparisonBar counts={[v4, v6]} total={total} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
