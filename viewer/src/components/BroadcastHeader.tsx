import type { TelemetrySnapshot } from '../grpc/liveMapClient';

interface BroadcastHeaderProps {
  telemetry: TelemetrySnapshot;
}

export function BroadcastTitleBadge({ telemetry }: BroadcastHeaderProps) {
  const { connectionState, loadingHistorical, cloudflareOutages, anomalies } = telemetry;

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

  const activeAlertCount =
    cloudflareOutages.filter((o) => o.ongoing).length +
    anomalies.filter((a) => !a.resolved).length;

  const alertDot = '#ff475c';
  const alertLabelColor = '#ff9ca8';

  return (
    <header className="hud-panel rounded-[0.45rem] px-[0.95rem] py-[0.55rem] inline-flex items-center gap-[0.65rem]">
      <div className="inline-flex items-center gap-[0.55rem]">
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
      </div>

      {activeAlertCount > 0 && (
        <>
          <div className="h-[1.05rem] w-px bg-[rgba(140,188,236,0.22)]" />

          <div className="inline-flex items-center gap-[0.42rem] font-mono-num leading-none">
            <span
              className="inline-block w-[0.46rem] h-[0.46rem] rounded-full shrink-0"
              style={{
                backgroundColor: alertDot,
                boxShadow: `0 0 9px ${alertDot}`,
              }}
            />
            <span className="text-[0.86rem] font-bold text-[#f7fafe]">
              {activeAlertCount}
            </span>
            <span
              className="text-[0.7rem] font-bold uppercase tracking-[0.07em]"
              style={{ color: alertLabelColor }}
            >
              {activeAlertCount === 1 ? 'Alert' : 'Alerts'}
            </span>
          </div>
        </>
      )}
    </header>
  );
}
