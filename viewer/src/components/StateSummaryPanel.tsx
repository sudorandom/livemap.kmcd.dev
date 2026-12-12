import { formatRate, formatShortNumber } from '../engine/classifications';
import type { ClassificationSummaryRow } from '../grpc/liveMapClient';
import { ShapeGlyph } from './ShapeGlyph';

interface StateSummaryPanelProps {
  rows: ClassificationSummaryRow[];
  loadingHistorical: boolean;
}

export function StateSummaryPanel({ rows, loadingHistorical }: StateSummaryPanelProps) {
  const maxRate = Math.max(1, ...rows.map((r) => r.rate));

  return (
    <section className="hud-panel rounded-[0.5rem] px-[1.05rem] py-[0.55rem] w-[35.5rem]">
      {/* Title + Column Headers */}
      <div className="grid grid-cols-[1.35rem_1fr_4.5rem_4.1rem_4.4rem_4.4rem_4.4rem] items-end gap-x-[0.35rem] font-mono-num text-[0.72rem] font-semibold text-[#a4bcd5] pb-[0.24rem] mb-[0.16rem] border-b hud-divider">
        <div className="col-span-4 flex items-baseline gap-[0.55rem] pb-[0.14rem]">
          <h2 className="font-display font-bold tracking-[0.07em] text-[1.05rem] uppercase text-[#f4f8fd] leading-none">
            BGP State Summary
          </h2>
          {loadingHistorical && (
            <span className="font-mono-num text-[0.68rem] font-semibold tracking-[0.06em] text-[#d6b3ff] leading-none">
              SYNCING
            </span>
          )}
        </div>
        <span className="col-span-2 text-center border-b border-[rgba(136,184,234,0.22)] pb-[0.1rem] mb-[0.12rem] text-[#c7daf0] leading-none">
          IPv4
        </span>
        <span className="text-center border-b border-[rgba(136,184,234,0.22)] pb-[0.1rem] mb-[0.12rem] text-[#c7daf0] leading-none">
          IPv6
        </span>

        <span />
        <span className="uppercase tracking-[0.05em]">Type</span>
        <span className="text-right uppercase tracking-[0.04em]">MSG/s</span>
        <span className="text-right uppercase tracking-[0.04em]">ASNs</span>
        <span className="text-right uppercase tracking-[0.04em]">PFXs</span>
        <span className="text-right uppercase tracking-[0.04em]">IPs</span>
        <span className="text-right uppercase tracking-[0.04em]">PFXs</span>
      </div>

      {/* Data Rows */}
      <div className="flex flex-col gap-[0.08rem]">
        {rows.map((row) => {
          const active = row.rate > 0 || row.ipv4Count > 0n || row.ipv6PrefixCount > 0;
          const barPct = active
            ? Math.max(4, Math.min(100, (Math.log10(row.rate + 1) / Math.log10(maxRate + 1)) * 100))
            : 0;

          return (
            <div
              key={row.type}
              className="relative grid grid-cols-[1.35rem_1fr_4.5rem_4.1rem_4.4rem_4.4rem_4.4rem] items-center gap-x-[0.35rem] py-[0.1rem] rounded-[0.22rem]"
              style={{ opacity: active ? 1 : 0.42 }}
            >
              {barPct > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-[0.22rem] pointer-events-none transition-[width] duration-700"
                  style={{
                    width: `${barPct}%`,
                    background: `linear-gradient(90deg, ${row.uiHex}22 0%, ${row.uiHex}07 100%)`,
                  }}
                />
              )}

              <div className="relative z-10 flex items-center justify-center">
                <ShapeGlyph shape={row.shape} color={row.uiHex} active={active} />
              </div>

              <span
                className="relative z-10 font-semibold text-[0.88rem] truncate tracking-[0.01em]"
                style={{ color: active ? row.uiHex : '#9cb4cd' }}
              >
                {row.name}
              </span>

              <span
                className="relative z-10 font-mono-num text-[0.84rem] text-right font-bold"
                style={{ color: active ? '#f7fafe' : '#859db6' }}
              >
                {formatRate(row.rate)}
              </span>

              <span className="relative z-10 font-mono-num text-[0.82rem] text-right font-medium text-[#d0e1f2]">
                {formatShortNumber(row.asnCount)}
              </span>

              <span className="relative z-10 font-mono-num text-[0.82rem] text-right font-medium text-[#d0e1f2]">
                {formatShortNumber(row.ipv4PrefixCount)}
              </span>

              <span className="relative z-10 font-mono-num text-[0.82rem] text-right font-semibold text-[#eef5fd]">
                {formatShortNumber(row.ipv4Count)}
              </span>

              <span className="relative z-10 font-mono-num text-[0.82rem] text-right font-medium text-[#d0e1f2]">
                {formatShortNumber(row.ipv6PrefixCount)}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
