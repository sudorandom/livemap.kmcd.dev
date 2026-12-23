import { useEffect, useState } from 'react';
import type { TelemetrySnapshot } from '../grpc/liveMapClient';

interface BroadcastHeaderProps {
  telemetry: TelemetrySnapshot;
}

export function BroadcastTitleBadge({ telemetry }: BroadcastHeaderProps) {
  const { connectionState, loadingHistorical, cloudflareOutages } = telemetry;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const utcDate = new Date(nowMs);
  const utcIso = utcDate.toISOString();
  const utcTime = utcIso.slice(11, 19);

  const badge: { label: string | null; dot: string; text: string } =
    connectionState === 'demo'
      ? { label: 'SIMULATION', dot: '#ffa033', text: '#ffd08f' }
      : connectionState === 'reconnecting'
        ? { label: 'RECONNECTING', dot: '#ff475c', text: '#ff9ca8' }
        : connectionState === 'connecting'
          ? { label: 'CONNECTING', dot: '#5fd4ff', text: '#b3ebff' }
          : loadingHistorical
            ? { label: 'SYNCING', dot: '#c285ff', text: '#e3ccff' }
            : { label: null, dot: '#ff3b4e', text: '#ff737e' };

  const activeAlertCount = cloudflareOutages.filter((o) => o.ongoing).length;

  const alertDot = '#ff2424';
  const alertLabelColor = '#ff5959';

  return (
    <header className="hud-panel rounded-[0.42rem] px-[0.86rem] py-[0.48rem] inline-flex items-center gap-[0.62rem]">
      <div className="inline-flex items-center gap-[0.5rem]">
        <span
          className="inline-block w-[0.54rem] h-[0.54rem] rounded-full animate-live-dot"
          style={{
            backgroundColor: badge.dot,
            boxShadow: `0 0 10px ${badge.dot}`,
          }}
        />
        <span className="font-display font-bold tracking-[0.05em] text-[1.18rem] leading-none text-[#f7fafe]">
          livemap.kmcd.dev
        </span>
        {badge.label && (
          <span
            className="font-mono-num text-[0.76rem] font-bold tracking-[0.08em] px-[0.42rem] py-[0.15rem] rounded-[0.2rem] bg-white/8 border border-white/15"
            style={{ color: badge.text }}
          >
            {badge.label}
          </span>
        )}
      </div>

      <div className="h-[1.02rem] w-px bg-[rgba(140,188,236,0.22)]" />

      <time
        dateTime={utcIso}
        className="inline-flex items-baseline gap-[0.3rem] font-mono-num leading-none"
      >
        <span className="text-[0.92rem] font-semibold tracking-[0.05em] text-[#eaf4ff]">
          {utcTime}
        </span>
        <span className="text-[0.72rem] font-bold tracking-[0.08em] text-[#8aa9c8]">
          UTC
        </span>
      </time>

      {activeAlertCount > 0 && (
        <>
          <div className="h-[1.02rem] w-px bg-[rgba(140,188,236,0.22)]" />

          <div className="inline-flex items-center gap-[0.4rem] font-mono-num leading-none">
            <span
              className="inline-block w-[0.44rem] h-[0.44rem] rounded-full shrink-0"
              style={{
                backgroundColor: alertDot,
                boxShadow: `0 0 8px ${alertDot}`,
              }}
            />
            <span className="text-[0.92rem] font-bold text-[#f7fafe]">
              {activeAlertCount}
            </span>
            <span
              className="text-[0.74rem] font-bold uppercase tracking-[0.07em]"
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
