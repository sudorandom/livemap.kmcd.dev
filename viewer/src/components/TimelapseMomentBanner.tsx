import type { TimelapseMilestone } from '../engine/timelapseInsights';

export interface TimelapseMomentBannerProps {
  active: { milestone: TimelapseMilestone; opacity: number } | null;
}

function kindGlyph(kind: TimelapseMilestone['kind']): string {
  switch (kind) {
    case 'peak_updates':
      return '▲';
    case 'quietest_minute':
      return '▼';
    case 'peak_flaps':
      return '◆';
  }
}

/**
 * Floating top-center broadcast callout docked in the dark void above the centered globe.
 * Surfaces interesting points of the day (busiest/quietest complete minutes, flap storms,
 * and major disruptions) smoothly as the timelapse playhead crosses them.
 */
export function TimelapseMomentBanner({ active }: TimelapseMomentBannerProps) {
  if (!active || active.opacity <= 0.01) return null;
  const { milestone, opacity } = active;
  const shiftPx = (1 - opacity) * -6;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed top-[0.9vh] left-1/2 z-20 max-w-[54vw]"
      style={{
        opacity,
        transform: `translate(-50%, ${shiftPx.toFixed(1)}px)`,
        transition: 'opacity 140ms linear, transform 140ms linear',
      }}
    >
      <div
        className="flex items-center gap-[0.65rem] rounded-full border bg-[#050b16]/90 px-[0.95rem] py-[0.38rem] backdrop-blur-md whitespace-nowrap"
        style={{
          borderColor: `${milestone.accentHex}66`,
          boxShadow: `0 10px 30px rgba(0, 0, 0, 0.72), 0 0 18px ${milestone.accentHex}24`,
        }}
      >
        {/* Accent badge pill */}
        <span
          className="inline-flex items-center gap-[0.3rem] rounded-full px-[0.48rem] py-[0.12rem] font-mono-num text-[0.54rem] font-bold uppercase tracking-[0.08em]"
          style={{
            backgroundColor: `${milestone.accentHex}22`,
            color: milestone.accentHex,
            border: `1px solid ${milestone.accentHex}55`,
          }}
        >
          <span aria-hidden="true">{kindGlyph(milestone.kind)}</span>
          {milestone.badge}
        </span>

        {/* Optional 4-bar scale meter for outage milestones */}
        {milestone.scaleTier && (
          <span className="inline-flex items-end gap-[0.07rem] h-[0.54rem]" aria-hidden="true">
            {[0.24, 0.34, 0.44, 0.54].map((barH, idx) => (
              <span
                key={idx}
                className="inline-block w-[0.11rem] rounded-[0.04rem]"
                style={{
                  height: `${barH}rem`,
                  backgroundColor:
                    idx < milestone.scaleTier! ? milestone.accentHex : 'rgba(130, 154, 180, 0.25)',
                }}
              />
            ))}
          </span>
        )}

        <span className="font-display text-[0.80rem] font-bold uppercase tracking-[0.06em] text-[#f5f9ff]">
          {milestone.headline}
        </span>

        <span className="text-[#5d7796] text-[0.65rem]">·</span>

        <span
          className="font-mono-num text-[0.64rem] font-semibold tracking-[0.04em]"
          style={{ color: milestone.accentHex }}
        >
          {milestone.metric}
        </span>

        {milestone.detail && (
          <>
            <span className="text-[#4f6885] text-[0.62rem]">·</span>
            <span className="font-mono-num text-[0.60rem] font-medium tracking-[0.04em] text-[#a7c2de]">
              {milestone.detail}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
