import { useMemo } from 'react';
import { formatShortNumber } from '../engine/classifications';
import type { AlertSeverityLevel, TimelapseInsights } from '../engine/timelapseInsights';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function formatUtcStamp(timestampSec: number): { dateLabel: string; timeLabel: string } {
  const d = new Date(timestampSec * 1000);
  const mon = MONTHS[d.getUTCMonth()] ?? 'UTC';
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return {
    dateLabel: `${mon} ${day}`,
    timeLabel: `${hh}:${mm} UTC`,
  };
}

export interface TimelapseLegendProps {
  timestampSec: number;
  demoMode: boolean;
  insights: TimelapseInsights;
  activeIndex: number;
  totalFrames: number;
}

const SPARK_W = 200;
const SPARK_H = 30;

/**
 * Broadcast-legible lower-third legend & live 24h activity sparkline docked below the centered
 * Mollweide globe. Shows the UTC clock, live BGP updates/min, milestone markers on the
 * timeline curve, and color swatches for announcements, turbulence, errors, and cables.
 */
export function TimelapseLegend({
  timestampSec,
  demoMode,
  insights,
  activeIndex,
  totalFrames,
}: TimelapseLegendProps) {
  const { dateLabel, timeLabel } = formatUtcStamp(timestampSec);

  const currentPoint = insights.series[activeIndex];
  const livePerMin =
    currentPoint && !currentPoint.isIncomplete ? `${formatShortNumber(currentPoint.totalUpdates)}/M` : null;

  // Precompute downsampled SVG path segments + active alert severity spans (red > orange > cyan)
  const sparkGeometry = useMemo(() => {
    const { series } = insights;
    if (series.length < 2) return null;

    const severityRank = (s: AlertSeverityLevel): number =>
      s === 'alert' ? 2 : s === 'warning' ? 1 : 0;

    const samples = Math.min(series.length, 160);
    const step = (series.length - 1) / Math.max(1, samples - 1);
    const pts: { x: number; y: number; gap: boolean; severity: AlertSeverityLevel }[] = [];

    for (let s = 0; s < samples; s++) {
      const idx = Math.round(s * step);
      const bucketStart = Math.max(0, Math.floor((s - 0.5) * step));
      const bucketEnd = Math.min(series.length - 1, Math.ceil((s + 0.5) * step));
      let bestSevRank = 0;
      for (let j = bucketStart; j <= bucketEnd; j++) {
        const r = severityRank(series[j].topAlertSeverity);
        if (r > bestSevRank) bestSevRank = r;
      }
      const severity: AlertSeverityLevel =
        bestSevRank === 2 ? 'alert' : bestSevRank === 1 ? 'warning' : 'none';
      const p = series[idx];
      const x = (s / Math.max(1, samples - 1)) * SPARK_W;
      const y = SPARK_H - 5.5 - p.totalNorm * (SPARK_H - 9.0);
      pts.push({ x, y, gap: p.isIncomplete, severity });
    }

    // Group consecutive non-gap points into contiguous severity-colored path runs
    const curveRuns: { d: string; severity: AlertSeverityLevel }[] = [];
    let curSev: AlertSeverityLevel | null = null;
    let curPath = '';
    let prevPt: { x: number; y: number; gap: boolean; severity: AlertSeverityLevel } | null = null;

    const flushRun = () => {
      if (curPath && curSev !== null) {
        curveRuns.push({ d: curPath.trim(), severity: curSev });
      }
      curPath = '';
      curSev = null;
    };

    for (const pt of pts) {
      if (pt.gap) {
        flushRun();
        prevPt = null;
        continue;
      }
      if (curSev === null) {
        curSev = pt.severity;
        curPath = `M${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
      } else if (pt.severity !== curSev) {
        // Connect seamlessly across severity boundary so the line has no visual break
        curPath += `L${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
        flushRun();
        curSev = pt.severity;
        curPath = `M${prevPt ? prevPt.x.toFixed(1) : pt.x.toFixed(1)},${prevPt ? prevPt.y.toFixed(1) : pt.y.toFixed(1)} L${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
      } else {
        curPath += `L${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
      }
      prevPt = pt;
    }
    flushRun();

    // Build contiguous active-alert highlight bands across the full frame sequence (min 2.5px wide)
    const alertBands: { x: number; w: number; severity: 'warning' | 'alert' }[] = [];
    let bandStart = -1;
    let bandSev: 'warning' | 'alert' | null = null;
    const totalSpan = Math.max(1, series.length - 1);

    const flushBand = (endIdx: number) => {
      if (bandStart < 0 || !bandSev) return;
      const x0 = (bandStart / totalSpan) * SPARK_W;
      const x1 = (endIdx / totalSpan) * SPARK_W;
      const rawW = x1 - x0;
      const w = Math.max(2.6, rawW);
      const x = rawW < 2.6 ? Math.max(0, Math.min(SPARK_W - w, x0 - (w - rawW) * 0.5)) : x0;
      alertBands.push({ x, w, severity: bandSev });
      bandStart = -1;
      bandSev = null;
    };

    for (let i = 0; i < series.length; i++) {
      const sev = series[i].topAlertSeverity;
      if (sev === 'none') {
        flushBand(i - 1);
      } else if (sev !== bandSev) {
        flushBand(i - 1);
        bandStart = i;
        bandSev = sev;
      }
    }
    flushBand(series.length - 1);

    const milestoneDots = insights.milestones.map((m) => {
      const frac = totalFrames > 1 ? m.frameIndex / (totalFrames - 1) : 0;
      const p = series[m.frameIndex];
      const x = frac * SPARK_W;
      const y = p && !p.isIncomplete ? SPARK_H - 5.5 - p.totalNorm * (SPARK_H - 9.0) : SPARK_H * 0.5;
      return { id: m.id, x, y, color: m.accentHex, kind: m.kind };
    });

    return { curveRuns, alertBands, milestoneDots };
  }, [insights, totalFrames]);

  const playFrac = totalFrames > 1 ? Math.max(0, Math.min(1, activeIndex / (totalFrames - 1))) : 0;
  const playX = playFrac * SPARK_W;
  const playY =
    currentPoint && !currentPoint.isIncomplete
      ? SPARK_H - 5.5 - currentPoint.totalNorm * (SPARK_H - 9.0)
      : SPARK_H - 6;
  const currentSeverity: AlertSeverityLevel = currentPoint?.topAlertSeverity ?? 'none';
  const playheadColor =
    currentSeverity === 'alert'
      ? '#ff4d58'
      : currentSeverity === 'warning'
        ? '#ffb347'
        : '#f2f9ff';

  return (
    <aside
      aria-label="Timelapse Legend"
      className="pointer-events-none fixed bottom-[1.4vh] left-1/2 -translate-x-1/2 z-20 max-w-[97vw]"
    >
      <div
        className="flex items-center gap-[1.25rem] rounded-full border border-[#84b4e6]/30 bg-[#050b16]/92 px-[1.55rem] py-[0.68rem] backdrop-blur-md whitespace-nowrap"
        style={{
          boxShadow: '0 12px 34px rgba(0, 0, 0, 0.74), inset 0 1px 0 rgba(173, 210, 248, 0.11)',
        }}
      >
        {/* Title & Live UTC Timestamp */}
        <div className="flex items-center gap-[0.68rem]">
          <span
            className="inline-block h-[0.62rem] w-[0.62rem] rounded-full shrink-0"
            style={{
              background: '#38c6eb',
              boxShadow: '0 0 10px rgba(56, 198, 235, 0.9)',
            }}
          />
          <span className="font-display text-[1.15rem] font-bold uppercase tracking-[0.09em] text-[#f5f9ff] leading-none">
            Global BGP Activity
          </span>
          <span className="text-[#6682a4] text-[1.0rem] leading-none">·</span>
          <span className="font-mono-num text-[0.98rem] font-semibold tracking-[0.04em] text-[#bfd8f2] leading-none">
            {dateLabel}
          </span>
          <span className="font-mono-num text-[1.08rem] font-bold tracking-[0.04em] text-[#f2f8ff] leading-none">
            {timeLabel}
          </span>
          {demoMode && (
            <span className="rounded bg-[#3a1f08]/88 border border-[#ff9a38]/40 px-[0.45rem] py-[0.12rem] font-mono-num text-[0.76rem] font-semibold tracking-[0.06em] text-[#ffc478] leading-none">
              DEMO
            </span>
          )}
        </div>

        {/* Live 24h BGP Activity Sparkline + Active Alert Severity Bands + Milestone Ticks */}
        {sparkGeometry && sparkGeometry.curveRuns.length > 0 && (
          <>
            <span className="h-[1.55rem] w-px bg-[#78a8da]/24" aria-hidden="true" />
            <div className="flex items-center gap-[0.68rem]">
              <svg
                width={SPARK_W}
                height={SPARK_H}
                viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
                className="w-[11.2rem] h-[1.72rem] overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  <clipPath id="tl-spark-elapsed">
                    <rect x="0" y="0" width={playX} height={SPARK_H} />
                  </clipPath>
                </defs>

                {/* Active alert severity highlight bands (red for outages, orange for BGP warnings) */}
                {sparkGeometry.alertBands.map((band, idx) => {
                  const isRed = band.severity === 'alert';
                  const washFill = isRed ? 'rgba(255, 52, 64, 0.20)' : 'rgba(255, 160, 44, 0.18)';
                  const railFill = isRed ? '#ff3d49' : '#ffa234';
                  return (
                    <g key={`band-${idx}`}>
                      <rect
                        x={band.x}
                        y={1}
                        width={band.w}
                        height={SPARK_H - 4.5}
                        rx={1.2}
                        fill={washFill}
                      />
                      <rect
                        x={band.x}
                        y={SPARK_H - 2.8}
                        width={band.w}
                        height={2.6}
                        rx={1.1}
                        fill={railFill}
                        opacity={0.55}
                      />
                      <rect
                        x={band.x}
                        y={SPARK_H - 2.8}
                        width={band.w}
                        height={2.6}
                        rx={1.1}
                        fill={railFill}
                        clipPath="url(#tl-spark-elapsed)"
                      />
                    </g>
                  );
                })}

                {/* Full-day baseline curve tinted by active alert severity */}
                {sparkGeometry.curveRuns.map((run, idx) => {
                  const baseStroke =
                    run.severity === 'alert'
                      ? 'rgba(255, 68, 78, 0.56)'
                      : run.severity === 'warning'
                        ? 'rgba(255, 168, 56, 0.54)'
                        : 'rgba(132, 180, 230, 0.32)';
                  return (
                    <path
                      key={`base-${idx}`}
                      d={run.d}
                      fill="none"
                      stroke={baseStroke}
                      strokeWidth="2.0"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                })}

                {/* Elapsed illuminated curve tinted by top alert severity */}
                {sparkGeometry.curveRuns.map((run, idx) => {
                  const elapsedStroke =
                    run.severity === 'alert'
                      ? '#ff4552'
                      : run.severity === 'warning'
                        ? '#ffab38'
                        : '#46d4ff';
                  return (
                    <path
                      key={`elapsed-${idx}`}
                      d={run.d}
                      fill="none"
                      stroke={elapsedStroke}
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      clipPath="url(#tl-spark-elapsed)"
                    />
                  );
                })}

                {/* Story milestone ticks (peak, quietest, flap storm) */}
                {sparkGeometry.milestoneDots.map((dot) => (
                  <circle
                    key={dot.id}
                    cx={dot.x}
                    cy={dot.y}
                    r={dot.kind === 'peak_updates' ? 3.4 : 2.8}
                    fill={dot.color}
                    opacity={dot.x <= playX + 2 ? 0.98 : 0.45}
                  />
                ))}

                {/* Live playhead marker */}
                <line
                  x1={playX}
                  y1={1.5}
                  x2={playX}
                  y2={SPARK_H - 1.5}
                  stroke={
                    currentSeverity === 'alert'
                      ? 'rgba(255, 92, 102, 0.72)'
                      : currentSeverity === 'warning'
                        ? 'rgba(255, 184, 78, 0.70)'
                        : 'rgba(230, 245, 255, 0.50)'
                  }
                  strokeWidth="1.4"
                />
                <circle cx={playX} cy={playY} r="3.6" fill={playheadColor} />
              </svg>
              {livePerMin && (
                <span className="font-mono-num text-[0.98rem] font-bold tracking-[0.04em] text-[#94e6ff] min-w-[4.8rem] text-right leading-none">
                  {livePerMin}
                </span>
              )}
            </div>
          </>
        )}

        <span className="h-[1.55rem] w-px bg-[#78a8da]/24" aria-hidden="true" />

        {/* BGP Announcements Swatch */}
        <div className="flex items-center gap-[0.55rem]">
          <span
            className="inline-block h-[0.50rem] w-[2.05rem] rounded-full shrink-0"
            style={{
              background: 'linear-gradient(90deg, rgba(12,56,122,0.88) 0%, #1684c4 52%, #52dcf5 100%)',
              boxShadow: '0 0 10px rgba(56, 198, 235, 0.4)',
            }}
          />
          <span className="font-mono-num text-[0.88rem] font-semibold uppercase tracking-[0.05em] text-[#a6e2f5] leading-none">
            BGP Updates
          </span>
        </div>

        <span className="h-[1.55rem] w-px bg-[#78a8da]/24" aria-hidden="true" />

        {/* Flaps / Turbulence Swatch */}
        <div className="flex items-center gap-[0.55rem]">
          <span
            className="inline-block h-[0.50rem] w-[1.80rem] rounded-full shrink-0"
            style={{
              background: 'linear-gradient(90deg, #9e3d0a 0%, #f08014 55%, #ffbd38 100%)',
              boxShadow: '0 0 10px rgba(245, 148, 24, 0.48)',
            }}
          />
          <span className="font-mono-num text-[0.88rem] font-semibold uppercase tracking-[0.05em] text-[#ffcb78] leading-none">
            Flaps
          </span>
        </div>

        <span className="h-[1.55rem] w-px bg-[#78a8da]/24" aria-hidden="true" />

        {/* Critical Errors Swatch */}
        <div className="flex items-center gap-[0.52rem]">
          <span
            className="inline-block h-[0.64rem] w-[0.64rem] rounded-full border border-[#ffe2dc]/85 shrink-0"
            style={{
              background: '#ff2222',
              boxShadow: '0 0 10px rgba(255, 34, 34, 0.95)',
            }}
          />
          <span className="font-mono-num text-[0.88rem] font-semibold uppercase tracking-[0.05em] text-[#ff9999] leading-none">
            Outages
          </span>
        </div>

        <span className="h-[1.55rem] w-px bg-[#78a8da]/24" aria-hidden="true" />

        {/* Submarine Cables Swatch */}
        <div className="flex items-center gap-[0.50rem]">
          <span
            className="inline-block h-[0.18rem] w-[1.30rem] rounded-full shrink-0"
            style={{
              background: '#27c4e0',
              boxShadow: '0 0 8px rgba(39, 196, 224, 0.72)',
            }}
          />
          <span className="font-mono-num text-[0.88rem] font-semibold uppercase tracking-[0.05em] text-[#92c4de] leading-none">
            Cables
          </span>
        </div>
      </div>
    </aside>
  );
}
