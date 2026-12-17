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
      className="pointer-events-none fixed top-[1.0vh] left-1/2 z-20 max-w-[78vw]"
      style={{
        opacity,
        transform: `translate(-50%, ${shiftPx.toFixed(1)}px)`,
        transition: 'opacity 140ms linear, transform 140ms linear',
      }}
    >
      <div
        className="flex items-center gap-[0.95rem] rounded-full border bg-[#050b16]/92 px-[1.40rem] py-[0.58rem] backdrop-blur-md whitespace-nowrap"
        style={{
          borderColor: `${milestone.accentHex}70`,
          boxShadow: `0 12px 34px rgba(0, 0, 0, 0.76), 0 0 22px ${milestone.accentHex}28`,
        }}
      >
        {/* Accent badge pill */}
        <span
          className="inline-flex items-center gap-[0.38rem] rounded-full px-[0.68rem] py-[0.20rem] font-mono-num text-[0.82rem] font-bold uppercase tracking-[0.07em] leading-none"
          style={{
            backgroundColor: `${milestone.accentHex}24`,
            color: milestone.accentHex,
            border: `1px solid ${milestone.accentHex}5a`,
          }}
        >
          <span aria-hidden="true">{kindGlyph(milestone.kind)}</span>
          {milestone.badge}
        </span>

        {/* Optional 4-bar scale meter for outage milestones */}
        {milestone.scaleTier && (
          <span className="inline-flex items-end gap-[0.09rem] h-[0.78rem]" aria-hidden="true">
            {[0.34, 0.48, 0.62, 0.78].map((barH, idx) => (
              <span
                key={idx}
                className="inline-block w-[0.14rem] rounded-[0.04rem]"
                style={{
                  height: `${barH}rem`,
                  backgroundColor:
                    idx < milestone.scaleTier! ? milestone.accentHex : 'rgba(130, 154, 180, 0.25)',
                }}
              />
            ))}
          </span>
        )}

        <span className="font-display text-[1.15rem] font-bold uppercase tracking-[0.06em] text-[#f5f9ff] leading-none">
          {milestone.headline}
        </span>

        <span className="text-[#6682a4] text-[0.95rem] leading-none">·</span>

        <span
          className="font-mono-num text-[0.96rem] font-bold tracking-[0.04em] leading-none"
          style={{ color: milestone.accentHex }}
        >
          {milestone.metric}
        </span>

        {milestone.detail && (
          <>
            <span className="text-[#5a7596] text-[0.92rem] leading-none">·</span>
            <span className="font-mono-num text-[0.92rem] font-semibold tracking-[0.04em] text-[#b8d3ee] leading-none">
              {milestone.detail}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
