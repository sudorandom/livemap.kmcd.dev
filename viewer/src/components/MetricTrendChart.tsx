import { memo, useId } from 'react';

export interface TrendSeries {
  label: string;
  color: string;
  values: number[];
  fill?: boolean;
}

interface MetricTrendChartProps {
  title: string;
  subtitle?: string;
  series: TrendSeries[];
  unit?: string;
  decimals?: number;
  minFloor?: number;
  maxCeil?: number;
  emptyLabel?: string;
  footerLeft?: string;
  footerRight?: string;
}

export const MetricTrendChart = memo(function MetricTrendChart({
  title,
  subtitle,
  series,
  unit = '',
  decimals = 1,
  minFloor,
  maxCeil,
  emptyLabel = 'Collecting 24h trend…',
  footerLeft,
  footerRight,
}: MetricTrendChartProps) {
  const id = useId();
  const validSeries = series.filter((s) => s.values.length >= 2);
  const allVals = validSeries.flatMap((s) => s.values);

  const w = 240;
  const h = 44;
  const plotW = w - 4;

  let minV = allVals.length ? Math.min(...allVals) : 0;
  let maxV = allVals.length ? Math.max(...allVals) : 1;
  if (minFloor !== undefined) minV = Math.min(minV, minFloor);
  if (maxCeil !== undefined) maxV = Math.max(maxV, maxCeil);
  if (maxV - minV < 0.001) {
    minV = Math.max(0, minV - 1);
    maxV = maxV + 1;
  }
  const pad = (maxV - minV) * 0.1;
  let lo = minFloor !== undefined && minV === minFloor ? minFloor : Math.max(0, minV - pad);
  let hi = maxCeil !== undefined && maxV === maxCeil ? maxCeil : maxV + pad;
  if (unit === '%') {
    hi = Math.min(100, hi);
    lo = Math.max(0, lo);
  }
  const span = Math.max(0.001, hi - lo);

  const buildPath = (vals: number[]) => {
    const n = vals.length;
    return vals
      .map((v, i) => {
        const x = (i / (n - 1)) * plotW;
        const y = h - 3 - ((v - lo) / span) * (h - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' L ');
  };

  const formatVal = (v: number) => `${v.toFixed(decimals)}${unit}`;
  const formatAxisVal = (v: number) => {
    if (unit === '%') {
      const axisDec = span < 5 ? 1 : 0;
      return `${v.toFixed(axisDec)}%`;
    }
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M${unit}`;
    if (v >= 10_000) return `${Math.round(v / 1_000)}K${unit}`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K${unit}`;
    return `${v.toFixed(decimals)}${unit}`;
  };

  return (
    <div className="flex flex-col justify-between h-full min-h-0 min-w-0">
      <div className="flex items-baseline justify-between gap-[0.45rem] shrink-0">
        <span className="font-display font-bold uppercase tracking-[0.06em] text-deck-label text-[#a5bdd6] truncate">
          {title}
        </span>
        {subtitle ? (
          <span className="font-mono-num text-deck-label font-semibold text-[#d5e5f5] shrink-0">
            {subtitle}
          </span>
        ) : (
          <div className="flex items-center gap-[0.55rem] font-mono-num text-deck-label shrink-0">
            {validSeries.map((s) => {
              const latest = s.values[s.values.length - 1];
              return (
                <span key={s.label} className="inline-flex items-center gap-[0.22rem]">
                  <span
                    className="inline-block w-[0.34rem] h-[0.34rem] rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-[#9eb6cf]">{s.label}</span>
                  <span className="font-bold" style={{ color: s.color }}>
                    {formatVal(latest)}
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {validSeries.length > 0 ? (
        <div className="flex items-stretch gap-[0.36rem] flex-1 min-h-0 w-full my-[0.16rem]">
          <div
            className="flex flex-col justify-between items-end shrink-0 font-mono-num text-[0.68rem] leading-none text-[#7f9bb8] select-none py-[0.05rem]"
            aria-hidden="true"
          >
            <span>{formatAxisVal(hi)}</span>
            <span>{formatAxisVal(lo)}</span>
          </div>
          <div className="relative flex-1 min-h-0 min-w-0">
            <svg
              viewBox={`0 0 ${w} ${h}`}
              className="absolute inset-0 w-full h-full overflow-visible"
              preserveAspectRatio="none"
              role="img"
              aria-label={title}
            >
              <defs>
                {validSeries.map((s, idx) => (
                  <linearGradient key={s.label} id={`${id}-fill-${idx}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={s.color} stopOpacity="0.02" />
                  </linearGradient>
                ))}
              </defs>
              <line x1="0" x2={plotW} y1={3} y2={3} stroke="rgba(132,180,230,0.12)" strokeDasharray="3 3" />
              <line x1="0" x2={plotW} y1={h / 2} y2={h / 2} stroke="rgba(132,180,230,0.10)" strokeDasharray="3 3" />
              <line x1="0" x2={plotW} y1={h - 2} y2={h - 2} stroke="rgba(132,180,230,0.16)" />

              {validSeries.map((s, idx) => {
                const pts = buildPath(s.values);
                const line = `M ${pts}`;
                const area = `${line} L ${plotW},${h - 2} L 0,${h - 2} Z`;
                const latestVal = s.values[s.values.length - 1];
                const lastY = h - 3 - ((latestVal - lo) / span) * (h - 6);
                return (
                  <g key={s.label}>
                    {s.fill !== false && (
                      <path
                        d={area}
                        fill={`url(#${id}-fill-${idx})`}
                        className="chart-area-anim"
                        style={{ animationDelay: `${idx * 100}ms` }}
                      />
                    )}
                    <path
                      d={line}
                      pathLength={100}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="1.65"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      className="chart-line-anim"
                      style={{ animationDelay: `${idx * 100}ms` }}
                    />
                    <circle
                      cx={plotW}
                      cy={lastY}
                      r="3.2"
                      fill={s.color}
                      opacity="0.35"
                      className="chart-live-halo"
                    />
                    <circle cx={plotW} cy={lastY} r="1.9" fill={s.color} />
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex items-center justify-center font-mono-num text-deck-label text-[#7f9bb8]">
          {emptyLabel}
        </div>
      )}

      <div className="flex items-baseline justify-between gap-[0.4rem] font-mono-num text-deck-label text-[#8ea8c4] leading-[1.25] pb-[0.06rem] shrink-0">
        <span className="truncate">{footerLeft ?? (validSeries.length > 0 ? `Min ${formatVal(minV)}` : '')}</span>
        <span className="truncate text-right">{footerRight ?? (validSeries.length > 0 ? `Max ${formatVal(maxV)}` : '')}</span>
      </div>
    </div>
  );
});
