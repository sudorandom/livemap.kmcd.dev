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

const DEFAULT_BGP_SOURCES = ['RIS Live', 'RouteViews'];

const SOURCE_COLORS: Record<string, string> = {
  'RIS Live': '#5fd4ff',
  RouteViews: '#38e8b0',
};

function colorForSource(source: string, index: number): string {
  if (SOURCE_COLORS[source]) return SOURCE_COLORS[source];
  return index % 2 === 0 ? '#5fd4ff' : '#38e8b0';
}

function getCloudflareStatus(telemetry: TelemetrySnapshot): {
  label: string;
  dot: string;
  text: string;
  active: boolean;
} {
  const {
    connectionState,
    cloudflareConfigured,
    cloudflareUpdatedAt,
    cloudflareLastErrorAt,
    cloudflareRpcError,
  } = telemetry;

  if (connectionState === 'reconnecting' || cloudflareRpcError) {
    return { label: 'ERR', dot: '#ff475c', text: '#ff8295', active: true };
  }
  if (connectionState === 'connecting') {
    return { label: 'SYNC', dot: '#5fd4ff', text: '#b3ebff', active: true };
  }
  if (!cloudflareConfigured) {
    return { label: 'OFF', dot: '#6b7f96', text: '#8ea8c4', active: false };
  }
  if (cloudflareLastErrorAt > cloudflareUpdatedAt) {
    return { label: 'ERR', dot: '#ff475c', text: '#ff8295', active: true };
  }
  if (cloudflareUpdatedAt <= 0) {
    return { label: 'SYNC', dot: '#ffa033', text: '#ffd08f', active: true };
  }
  const ageSec = Math.floor(Date.now() / 1000) - cloudflareUpdatedAt;
  if (ageSec > 900) {
    return { label: 'STALE', dot: '#ffa033', text: '#ffd08f', active: true };
  }
  return { label: 'OK', dot: '#00f5a0', text: '#59ffc4', active: true };
}

export function BroadcastGlobalStats({ telemetry }: BroadcastHeaderProps) {
  const {
    connectionState,
    messagesPerSecond,
    asnCount,
    ipv4PrefixCount,
    ipv6PrefixCount,
    rateHistory,
    sourceStats,
  } = telemetry;
  const cfStatus = getCloudflareStatus(telemetry);
  const isDisconnected = connectionState === 'reconnecting';
  const isConnecting = connectionState === 'connecting';

  const displayedSources =
    sourceStats.length > 0
      ? sourceStats
      : DEFAULT_BGP_SOURCES.map((source) => ({
          source,
          messagesPerSecond: 0,
          totalCount: 0n,
        }));

  const sparkW = 160;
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
    <section className="hud-panel rounded-[0.5rem] px-[1.05rem] py-[0.68rem] w-[26.5rem] flex flex-col gap-[0.56rem] font-mono-num leading-none">
      {/* Throughput Header: Label + Live Sparkline + Total Rate */}
      <div className="flex items-center gap-[0.75rem]">
        <span className="text-[0.68rem] font-semibold uppercase tracking-[0.07em] text-[#a5bdd6] shrink-0">
          Events
        </span>

        <div className="flex-1 min-w-0">
          {totalPath && (
            <svg
              viewBox={`0 0 ${sparkW} ${sparkH}`}
              className="w-full h-[1.25rem] overflow-visible"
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
                strokeWidth="1.4"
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
        </div>

        <div className="flex items-baseline gap-[0.26rem] shrink-0">
          <span className="text-[#f7fafe] font-bold text-[0.96rem]">
            {isDisconnected ? '0' : formatRate(messagesPerSecond)}
          </span>
          <span className="text-[#a5bdd6] text-[0.68rem] font-semibold uppercase">msg/s</span>
        </div>
      </div>

      {/* 3-Column External Feed Status Grid */}
      <div className="grid grid-cols-3 divide-x divide-[rgba(140,188,236,0.16)] pt-[0.5rem] border-t hud-divider">
        {displayedSources.map((src, i) => {
          const active = !isDisconnected && !isConnecting && src.messagesPerSecond > 0;
          const dotColor = isDisconnected
            ? '#ff475c'
            : isConnecting
              ? '#5fd4ff'
              : active
                ? colorForSource(src.source, i)
                : '#ff475c';
          return (
            <div
              key={src.source}
              className="flex flex-col items-center gap-[0.3rem] px-[0.45rem]"
            >
              <div className="flex items-center gap-[0.36rem]">
                <span
                  className="inline-block w-[0.4rem] h-[0.4rem] rounded-full shrink-0"
                  style={{
                    backgroundColor: dotColor,
                    boxShadow: `0 0 7px ${dotColor}`,
                  }}
                />
                <span className="text-[0.66rem] font-semibold uppercase tracking-[0.05em] text-[#a5bdd6]">
                  {src.source}
                </span>
              </div>
              {isDisconnected ? (
                <span className="text-[0.8rem] font-bold tracking-[0.06em] text-[#ff8295]">
                  ERR
                </span>
              ) : isConnecting ? (
                <span className="text-[0.8rem] font-bold tracking-[0.06em] text-[#b3ebff]">
                  SYNC
                </span>
              ) : (
                <span
                  className="text-[0.84rem] font-bold"
                  style={{ color: active ? '#f4f8fd' : '#ff8295' }}
                >
                  {formatRate(src.messagesPerSecond)}
                  <span className="text-[#8ea8c4] text-[0.66rem] font-medium">/s</span>
                </span>
              )}
            </div>
          );
        })}

        <div
          className="flex flex-col items-center gap-[0.3rem] px-[0.45rem]"
          style={{ opacity: cfStatus.active ? 1 : 0.5 }}
        >
          <div className="flex items-center gap-[0.36rem]">
            <span
              className="inline-block w-[0.4rem] h-[0.4rem] rounded-full shrink-0"
              style={{
                backgroundColor: cfStatus.dot,
                boxShadow: cfStatus.active ? `0 0 7px ${cfStatus.dot}` : undefined,
              }}
            />
            <span className="text-[0.66rem] font-semibold uppercase tracking-[0.05em] text-[#a5bdd6]">
              CF Radar
            </span>
          </div>
          <span
            className="text-[0.8rem] font-bold tracking-[0.06em]"
            style={{ color: cfStatus.text }}
          >
            {cfStatus.label}
          </span>
        </div>
      </div>

      {/* 3-Column Global Routing Table Counts */}
      <div className="grid grid-cols-3 divide-x divide-[rgba(140,188,236,0.16)] pt-[0.46rem] border-t hud-divider text-[0.82rem]">
        <div className="flex items-baseline justify-center gap-[0.28rem] px-[0.35rem]">
          <span className="text-[#eef5fd] font-semibold">{formatShortNumber(asnCount)}</span>
          <span className="text-[#a5bdd6] text-[0.68rem] font-semibold uppercase">ASNs</span>
        </div>
        <div className="flex items-baseline justify-center gap-[0.28rem] px-[0.35rem]">
          <span className="text-[#eef5fd] font-semibold">
            {formatShortNumber(ipv4PrefixCount)}
          </span>
          <span className="text-[#a5bdd6] text-[0.68rem] font-semibold uppercase">IPv4</span>
        </div>
        <div className="flex items-baseline justify-center gap-[0.28rem] px-[0.35rem]">
          <span className="text-[#eef5fd] font-semibold">
            {formatShortNumber(ipv6PrefixCount)}
          </span>
          <span className="text-[#a5bdd6] text-[0.68rem] font-semibold uppercase">IPv6</span>
        </div>
      </div>
    </section>
  );
}
