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

function formatBucketTag(bucketSeconds: number): string {
  if (bucketSeconds < 60) return `${bucketSeconds}S`;
  if (bucketSeconds % 3600 === 0) return `${bucketSeconds / 3600}H`;
  return `${Math.round(bucketSeconds / 60)}M`;
}

export interface TimelapseLegendProps {
  timestampSec: number;
  bucketSeconds: number;
  demoMode: boolean;
}

/**
 * Compact lower-third legend docked below the centered Mollweide globe so timelapse
 * viewers immediately understand the UTC clock, BGP fire intensity scale, and alerts.
 */
export function TimelapseLegend({ timestampSec, bucketSeconds, demoMode }: TimelapseLegendProps) {
  const { dateLabel, timeLabel } = formatUtcStamp(timestampSec);
  const bucketTag = formatBucketTag(bucketSeconds);

  return (
    <aside
      aria-label="Timelapse Legend"
      className="pointer-events-none fixed bottom-[1.7vh] left-1/2 -translate-x-1/2 z-20 max-w-[94vw]"
    >
      <div
        className="flex items-center gap-[0.95rem] rounded-full border border-[#84b4e6]/24 bg-[#050b16]/86 px-[1.15rem] py-[0.42rem] backdrop-blur-md whitespace-nowrap"
        style={{
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(173, 210, 248, 0.08)',
        }}
      >
        {/* Title & Live UTC Timestamp */}
        <div className="flex items-center gap-[0.55rem]">
          <span
            className="inline-block h-[0.42rem] w-[0.42rem] rounded-full"
            style={{
              background: '#38c6eb',
              boxShadow: '0 0 8px rgba(56, 198, 235, 0.85)',
            }}
          />
          <span className="font-display text-[0.76rem] font-bold uppercase tracking-[0.11em] text-[#f3f8ff]">
            Global BGP Activity
          </span>
          <span className="text-[#5a7594] text-[0.68rem]">·</span>
          <span className="font-mono-num text-[0.64rem] font-semibold tracking-[0.04em] text-[#b9d4ee]">
            {dateLabel}
          </span>
          <span className="font-mono-num text-[0.68rem] font-semibold tracking-[0.04em] text-[#eef6ff]">
            {timeLabel}
          </span>
          <span className="rounded bg-[#102036]/90 border border-[#5fd4ff]/22 px-[0.34rem] py-[0.06rem] font-mono-num text-[0.54rem] font-semibold tracking-[0.06em] text-[#8fd4f2]">
            {bucketTag}
          </span>
          {demoMode && (
            <span className="rounded bg-[#3a1f08]/85 border border-[#ff9a38]/35 px-[0.34rem] py-[0.06rem] font-mono-num text-[0.54rem] font-semibold tracking-[0.06em] text-[#ffc478]">
              DEMO
            </span>
          )}
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* BGP Announcements Swatch */}
        <div className="flex items-center gap-[0.42rem]">
          <span
            className="inline-block h-[0.38rem] w-[1.8rem] rounded-full"
            style={{
              background: 'linear-gradient(90deg, rgba(12,56,122,0.85) 0%, #1684c4 52%, #52dcf5 100%)',
              boxShadow: '0 0 8px rgba(56, 198, 235, 0.35)',
            }}
          />
          <span className="font-mono-num text-[0.56rem] font-semibold uppercase tracking-[0.07em] text-[#9adcf2]">
            BGP Announcements
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Flaps / Turbulence Swatch */}
        <div className="flex items-center gap-[0.42rem]">
          <span
            className="inline-block h-[0.38rem] w-[1.5rem] rounded-full"
            style={{
              background: 'linear-gradient(90deg, #9e3d0a 0%, #f08014 55%, #ffbd38 100%)',
              boxShadow: '0 0 8px rgba(245, 148, 24, 0.42)',
            }}
          />
          <span className="font-mono-num text-[0.56rem] font-semibold uppercase tracking-[0.07em] text-[#ffc56e]">
            Flaps &amp; Turbulence
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Critical Errors Swatch */}
        <div className="flex items-center gap-[0.4rem]">
          <span
            className="inline-block h-[0.44rem] w-[0.44rem] rounded-full border border-[#ffe2dc]/80"
            style={{
              background: '#ff2222',
              boxShadow: '0 0 9px rgba(255, 34, 34, 0.92)',
            }}
          />
          <span className="font-mono-num text-[0.56rem] font-semibold uppercase tracking-[0.07em] text-[#ff9191]">
            Errors / Outages
          </span>
        </div>

        <span className="h-[0.95rem] w-px bg-[#78a8da]/20" aria-hidden="true" />

        {/* Submarine Cables Swatch */}
        <div className="flex items-center gap-[0.38rem]">
          <span
            className="inline-block h-[0.12rem] w-[0.9rem] rounded-full"
            style={{
              background: '#27c4e0',
              boxShadow: '0 0 6px rgba(39, 196, 224, 0.65)',
            }}
          />
          <span className="font-mono-num text-[0.56rem] font-medium uppercase tracking-[0.07em] text-[#86b8d4]">
            Subsea Cables
          </span>
        </div>
      </div>
    </aside>
  );
}
