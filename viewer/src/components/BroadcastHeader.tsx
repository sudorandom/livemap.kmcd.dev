import { formatRate, formatShortNumber } from '../engine/classifications';
import type { TelemetrySnapshot } from '../grpc/liveMapClient';

interface BroadcastHeaderProps {
  telemetry: TelemetrySnapshot;
}

export function BroadcastTitleBadge({ telemetry }: BroadcastHeaderProps) {
  const { connectionState, loadingHistorical } = telemetry;

  const badge =
    connectionState === 'demo'
      ? { label: 'SIMULATION', dot: '#ffa033', text: '#ffd08f' }
      : connectionState === 'reconnecting'
        ? { label: 'RECONNECTING', dot: '#ff475c', text: '#ff9ca8' }
        : connectionState === 'connecting'
          ? { label: 'CONNECTING', dot: '#5fd4ff', text: '#b3ebff' }
          : loadingHistorical
            ? { label: 'SYNCING', dot: '#c285ff', text: '#e3ccff' }
            : { label: 'LIVE', dot: '#00f5a0', text: '#9affd9' };

  return (
    <header className="hud-panel rounded-[0.45rem] px-[0.95rem] py-[0.55rem] inline-flex items-center gap-[0.6rem]">
      <span
        className="inline-block w-[0.6rem] h-[0.6rem] rounded-full animate-live-dot"
        style={{
          backgroundColor: badge.dot,
          boxShadow: `0 0 12px ${badge.dot}`,
        }}
      />
      <span className="font-display font-bold tracking-[0.05em] text-[1.22rem] leading-none text-[#f7fafe]">
        livemap.kmcd.dev
      </span>
      <span
        className="font-mono-num text-[0.72rem] font-bold tracking-[0.08em] px-[0.45rem] py-[0.16rem] rounded-[0.22rem] bg-white/8 border border-white/15"
        style={{ color: badge.text }}
      >
        {badge.label}
      </span>
    </header>
  );
}

export function BroadcastGlobalStats({ telemetry }: BroadcastHeaderProps) {
  const { messagesPerSecond, asnCount, ipv4PrefixCount, ipv6PrefixCount, rateHistory } = telemetry;

  const sparkW = 84;
  const sparkH = 20;
  let totalPath = '';
  let totalArea = '';
  let huntingPath = '';

  if (rateHistory.length >= 2) {
    const maxVal = Math.max(1, ...rateHistory.map((p) => p.total));
    const n = rateHistory.length;
    const ptsTotal: string[] = [];
    const ptsHunt: string[] = [];
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * sparkW;
      const yT = sparkH - 2 - (rateHistory[i].total / maxVal) * (sparkH - 4);
      const yH = sparkH - 2 - (rateHistory[i].hunting / maxVal) * (sparkH - 4);
      ptsTotal.push(`${x.toFixed(1)},${yT.toFixed(1)}`);
      ptsHunt.push(`${x.toFixed(1)},${yH.toFixed(1)}`);
    }
    totalPath = `M ${ptsTotal.join(' L ')}`;
    totalArea = `${totalPath} L ${sparkW},${sparkH} L 0,${sparkH} Z`;
    huntingPath = `M ${ptsHunt.join(' L ')}`;
  }

  return (
    <div className="hud-panel rounded-[0.45rem] px-[0.95rem] py-[0.52rem] inline-flex items-center gap-[0.95rem] font-mono-num text-[0.84rem] leading-none">
      {totalPath && (
        <svg
          viewBox={`0 0 ${sparkW} ${sparkH}`}
          className="w-[4.5rem] h-[1.15rem] shrink-0 overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="bgp-spark-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#42d4ff" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#42d4ff" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path d={totalArea} fill="url(#bgp-spark-fill)" />
          <path
            d={totalPath}
            fill="none"
            stroke="#5fd4ff"
            strokeWidth="1.35"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <path
            d={huntingPath}
            fill="none"
            stroke="#c285ff"
            strokeWidth="1.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            opacity="0.9"
          />
        </svg>
      )}
      <div className="flex items-baseline gap-[0.3rem]">
        <span className="text-[#f7fafe] font-bold">{formatRate(messagesPerSecond)}</span>
        <span className="text-[#a5bdd6] text-[0.7rem] font-semibold uppercase">msg/s</span>
      </div>
      <div className="h-[1rem] w-px bg-[rgba(140,188,236,0.24)]" />
      <div className="flex items-baseline gap-[0.3rem]">
        <span className="text-[#eef5fd] font-semibold">{formatShortNumber(asnCount)}</span>
        <span className="text-[#a5bdd6] text-[0.7rem] font-semibold uppercase">ASNs</span>
      </div>
      <div className="h-[1rem] w-px bg-[rgba(140,188,236,0.24)]" />
      <div className="flex items-baseline gap-[0.28rem]">
        <span className="text-[#eef5fd] font-semibold">{formatShortNumber(ipv4PrefixCount)}</span>
        <span className="text-[#a5bdd6] text-[0.7rem] font-semibold uppercase">v4</span>
        <span className="text-[#6c85a0]">/</span>
        <span className="text-[#eef5fd] font-semibold">{formatShortNumber(ipv6PrefixCount)}</span>
        <span className="text-[#a5bdd6] text-[0.7rem] font-semibold uppercase">v6</span>
      </div>
    </div>
  );
}
