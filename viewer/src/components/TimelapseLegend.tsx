import { useMemo } from 'react';
import { formatShortNumber } from '../engine/classifications';
import type { TimelapseInsights } from '../engine/timelapseInsights';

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

const SPARK_W = 148;
const SPARK_H = 20;

/**
 * Compact lower-third legend & live 24h activity sparkline docked below the centered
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

  // Precompute downsampled SVG path segments for the full 24h curve (skipping collector-gap zeros)
  const sparkGeometry = useMemo(() => {
    const { series } = insights;
    if (series.length < 2) return null;

    const samples = Math.min(series.length, 148);
    const step = (series.length - 1) / Math.max(1, samples - 1);
    const pts: { x: number; y: number; gap: boolean }[] = [];

    for (let s = 0; s < samples; s++) {
      const idx = Math.round(s * step);
      const p = series[idx];
      const x = (s / Math.max(1, samples - 1)) * SPARK_W;
      const y = SPARK_H - 2.5 - p.totalNorm * (SPARK_H - 5.5);
      pts.push({ x, y, gap: p.isIncomplete });
    }

    let d = '';
    let drawing = false;
    for (const pt of pts) {
      if (pt.gap) {
        drawing = false;
        continue;
      }
      d += `${drawing ? 'L' : 'M'}${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
      drawing = true;
    }

    const milestoneDots = insights.milestones.map((m) => {
      const frac = totalFrames > 1 ? m.frameIndex / (totalFrames - 1) : 0;
      const p = series[m.frameIndex];
      const x = frac * SPARK_W;
      const y = p && !p.isIncomplete ? SPARK_H - 2.5 - p.totalNorm * (SPARK_H - 5.5) : SPARK_H * 0.5;
      return { id: m.id, x, y, color: m.accentHex, kind: m.kind };
    });

    return { path: d.trim(), milestoneDots };
  }, [insights, totalFrames]);

  const playFrac = totalFrames > 1 ? Math.max(0, Math.min(1, activeIndex / (totalFrames - 1))) : 0;
  const playX = playFrac * SPARK_W;
  const playY =
    currentPoint && !currentPoint.isIncomplete
      ? SPARK_H - 2.5 - currentPoint.totalNorm * (SPARK_H - 5.5)
      : SPARK_H - 3;

  return (
    <aside
      aria-label="Timelapse Legend"
      className="pointer-events-none fixed bottom-[1.6vh] left-1/2 -translate-x-1/2 z-20 max-w-[96vw]"
    >
      <div
        className="flex items-center gap-[0.82rem] rounded-full border border-[#84b4e6]/24 bg-[#050b16]/88 px-[1.05rem] py-[0.38rem] backdrop-blur-md whitespace-nowrap"
        style={{
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(173, 210, 248, 0.08)',
        }}
      >
        {/* Title & Live UTC Timestamp */}
        <div className="flex items-center gap-[0.48rem]">
          <span
            className="inline-block h-[0.40rem] w-[0.40rem] rounded-full"
            style={{
              background: '#38c6eb',
              boxShadow: '0 0 8px rgba(56, 198, 235, 0.85)',
            }}
          />
          <span className="font-display text-[0.74rem] font-bold uppercase tracking-[0.10em] text-[#f3f8ff]">
            Global BGP Activity
          </span>
          <span className="text-[#5a7594] text-[0.64rem]">·</span>
          <span className="font-mono-num text-[0.60rem] font-semibold tracking-[0.04em] text-[#b9d4ee]">
            {dateLabel}
          </span>
          <span className="font-mono-num text-[0.64rem] font-semibold tracking-[0.04em] text-[#eef6ff]">
            {timeLabel}
          </span>
          {demoMode && (
            <span className="rounded bg-[#3a1f08]/85 border border-[#ff9a38]/35 px-[0.30rem] py-[0.04rem] font-mono-num text-[0.50rem] font-semibold tracking-[0.06em] text-[#ffc478]">
              DEMO
            </span>
          )}
        </div>

        {/* Live 24h BGP Activity Sparkline + Milestone Ticks */}
        {sparkGeometry && sparkGeometry.path && (
          <>
            <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />
            <div className="flex items-center gap-[0.45rem]">
              <svg
                width={SPARK_W}
                height={SPARK_H}
                viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
                className="w-[7.2rem] h-[1.0rem] overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  <clipPath id="tl-spark-elapsed">
                    <rect x="0" y="0" width={playX} height={SPARK_H} />
                  </clipPath>
                </defs>
                {/* Full-day subtle baseline curve */}
                <path
                  d={sparkGeometry.path}
                  fill="none"
                  stroke="rgba(132, 180, 230, 0.28)"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Elapsed illuminated curve */}
                <path
                  d={sparkGeometry.path}
                  fill="none"
                  stroke="#46d4ff"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  clipPath="url(#tl-spark-elapsed)"
                />
                {/* Story milestone ticks (peak, quietest, flap storm, outages) */}
                {sparkGeometry.milestoneDots.map((dot) => (
                  <circle
                    key={dot.id}
                    cx={dot.x}
                    cy={dot.y}
                    r={dot.kind === 'peak_updates' ? 2.4 : 1.9}
                    fill={dot.color}
                    opacity={dot.x <= playX + 2 ? 0.96 : 0.42}
                  />
                ))}
                {/* Live playhead marker */}
                <line
                  x1={playX}
                  y1={1}
                  x2={playX}
                  y2={SPARK_H - 1}
                  stroke="rgba(230, 245, 255, 0.45)"
                  strokeWidth="1"
                />
                <circle cx={playX} cy={playY} r="2.6" fill="#f2f9ff" />
              </svg>
              {livePerMin && (
                <span className="font-mono-num text-[0.58rem] font-semibold tracking-[0.04em] text-[#8fe4ff] min-w-[3.4rem] text-right">
                  {livePerMin}
                </span>
              )}
            </div>
          </>
        )}

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* BGP Announcements Swatch */}
        <div className="flex items-center gap-[0.38rem]">
          <span
            className="inline-block h-[0.34rem] w-[1.45rem] rounded-full"
            style={{
              background: 'linear-gradient(90deg, rgba(12,56,122,0.85) 0%, #1684c4 52%, #52dcf5 100%)',
              boxShadow: '0 0 8px rgba(56, 198, 235, 0.35)',
            }}
          />
          <span className="font-mono-num text-[0.54rem] font-semibold uppercase tracking-[0.06em] text-[#9adcf2]">
            BGP Updates
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Flaps / Turbulence Swatch */}
        <div className="flex items-center gap-[0.38rem]">
          <span
            className="inline-block h-[0.34rem] w-[1.25rem] rounded-full"
            style={{
              background: 'linear-gradient(90deg, #9e3d0a 0%, #f08014 55%, #ffbd38 100%)',
              boxShadow: '0 0 8px rgba(245, 148, 24, 0.42)',
            }}
          />
          <span className="font-mono-num text-[0.54rem] font-semibold uppercase tracking-[0.06em] text-[#ffc56e]">
            Flaps
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Critical Errors Swatch (with mini scale cue) */}
        <div className="flex items-center gap-[0.36rem]">
          <span
            className="inline-block h-[0.42rem] w-[0.42rem] rounded-full border border-[#ffe2dc]/80"
            style={{
              background: '#ff2222',
              boxShadow: '0 0 9px rgba(255, 34, 34, 0.92)',
            }}
          />
          <span className="font-mono-num text-[0.54rem] font-semibold uppercase tracking-[0.06em] text-[#ff9191]">
            Outages
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Submarine Cables Swatch */}
        <div className="flex items-center gap-[0.34rem]">
          <span
            className="inline-block h-[0.12rem] w-[0.8rem] rounded-full"
            style={{
              background: '#27c4e0',
              boxShadow: '0 0 6px rgba(39, 196, 224, 0.65)',
            }}
          />
          <span className="font-mono-num text-[0.54rem] font-medium uppercase tracking-[0.06em] text-[#86b8d4]">
            Cables
          </span>
        </div>
      </div>
    </aside>
  );
}
