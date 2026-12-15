import { formatShortNumber } from '../engine/classifications';
import type { RpkiSnapshot } from '../grpc/liveMapClient';

interface RpkiStatusBarProps {
  rpki: RpkiSnapshot;
}

interface MeterProps {
  protocol: string;
  valid: bigint;
  invalid: bigint;
  notFound: bigint;
  showLegend: boolean;
}

function ProtocolMeter({ protocol, valid, invalid, notFound, showLegend }: MeterProps) {
  const total = Number(valid + invalid + notFound);
  if (total <= 0) return null;

  const validPct = (Number(valid) / total) * 100;
  const invalidPct = (Number(invalid) / total) * 100;
  const unknownPct = (Number(notFound) / total) * 100;

  return (
    <div className="flex items-center gap-[0.75rem]">
      <span className="font-mono-num text-[0.82rem] font-bold tracking-[0.05em] text-[#c2d5e8] w-[2.6rem] text-right shrink-0">
        {protocol}
      </span>

      <div className="flex-1 min-w-0">
        {showLegend && (
          <div className="flex justify-between items-baseline text-[0.72rem] font-mono-num font-semibold tracking-[0.04em] mb-[0.2rem]">
            <span className="text-[#78f8c8]">RPKI Valid</span>
            <span className="text-[#ff7ca0]">Invalid</span>
            <span className="text-[#b0c5db]">Not Found</span>
          </div>
        )}

        <div className="flex justify-between items-baseline text-[0.84rem] font-mono-num font-bold mb-[0.24rem]">
          <span className="text-[#19f7a8]">
            {validPct.toFixed(1)}%
            <span className="text-[0.7rem] font-medium text-[#78f8c8]/75 ml-[0.28rem]">
              {formatShortNumber(valid)}
            </span>
          </span>
          <span className="text-[#ff4d80]">
            {invalidPct.toFixed(1)}%
            <span className="text-[0.7rem] font-medium text-[#ff7ca0]/75 ml-[0.28rem]">
              {formatShortNumber(invalid)}
            </span>
          </span>
          <span className="text-[#bfd2e6]">
            {unknownPct.toFixed(1)}%
            <span className="text-[0.7rem] font-medium text-[#9eb6cf]/75 ml-[0.28rem]">
              {formatShortNumber(notFound)}
            </span>
          </span>
        </div>

        <div className="h-[0.72rem] w-full rounded-[0.26rem] bg-[#040810]/95 p-[0.12rem] border border-[rgba(136,184,234,0.22)] flex gap-[0.18rem] overflow-hidden">
          {validPct > 0.2 && (
            <div
              className="h-full rounded-[0.16rem] transition-[width] duration-700"
              style={{
                width: `${validPct}%`,
                background: 'linear-gradient(90deg, #00cc84 0%, #19f7a8 100%)',
                boxShadow: '0 0 12px rgba(0, 245, 160, 0.45)',
              }}
            />
          )}
          {invalidPct > 0.1 && (
            <div
              className="h-full rounded-[0.16rem] transition-[width] duration-700"
              style={{
                width: `${Math.max(invalidPct, 1.0)}%`,
                background: 'linear-gradient(90deg, #ff2463 0%, #ff5488 100%)',
                boxShadow: '0 0 12px rgba(255, 56, 112, 0.55)',
              }}
            />
          )}
          {unknownPct > 0.2 && (
            <div
              className="h-full rounded-[0.16rem] transition-[width] duration-700"
              style={{
                width: `${unknownPct}%`,
                background: 'linear-gradient(90deg, #4b5e76 0%, #6c829b 100%)',
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function RpkiMeters({ rpki }: RpkiStatusBarProps) {
  const hasV4 = rpki.validIpv4 + rpki.invalidIpv4 + rpki.notFoundIpv4 > 0n;
  const hasV6 = rpki.validIpv6 + rpki.invalidIpv6 + rpki.notFoundIpv6 > 0n;

  if (!hasV4 && !hasV6) return null;

  return (
    <div className="flex flex-col gap-[0.78rem] py-[0.35rem]">
      {hasV4 && (
        <ProtocolMeter
          protocol="IPv4"
          valid={rpki.validIpv4}
          invalid={rpki.invalidIpv4}
          notFound={rpki.notFoundIpv4}
          showLegend={true}
        />
      )}
      {hasV6 && (
        <ProtocolMeter
          protocol="IPv6"
          valid={rpki.validIpv6}
          invalid={rpki.invalidIpv6}
          notFound={rpki.notFoundIpv6}
          showLegend={!hasV4}
        />
      )}
    </div>
  );
}
