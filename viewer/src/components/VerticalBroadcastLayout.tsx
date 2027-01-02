import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { formatRate, formatShortNumber } from '../engine/classifications';
import { volatilityLeaders, volatilityTone, type MapLens } from '../engine/choropleth';
import { type SlideId } from '../engine/slideRotation';
import {
  countryNameFromCode,
  type TelemetrySnapshot,
} from '../grpc/liveMapClient';
import type { CoordinatorTrackState } from '../grpc/coordinatorClient';
import { formatOutageCause } from './CloudflareOutageOverlay';
import { ShapeGlyph } from './ShapeGlyph';

interface VerticalBroadcastLayoutProps {
  telemetry: TelemetrySnapshot;
  activeMapLens: MapLens;
  onActiveSlideChange: (slide: SlideId) => void;
  controlledSlide?: SlideId | null;
  autoCyclePaused?: boolean;
  disabledSlides?: SlideId[];
  track?: CoordinatorTrackState | null;
  showTrackOverlay?: boolean;
  mapSlot: ReactNode;
}

const SLIDE_META: Record<SlideId, { title: string; dot: string }> = {
  states: { title: 'BGP States', dot: '#5fd4ff' },
  disruptions: { title: 'Outages', dot: '#ff5268' },
  warnings: { title: 'Live Alerts', dot: '#ffcf56' },
  flappiest: { title: 'Flappiest ASNs', dot: '#ffa033' },
  ddos: { title: 'DDoS Mitigation', dot: '#d296ff' },
  seizures: { title: 'Seizures', dot: '#f6c453' },
  latency: { title: 'Ping Looking Glass', dot: '#38bdf8' },
  rpki: { title: 'RPKI Security', dot: '#00f5a0' },
  ipv6: { title: 'IPv6 Adoption', dot: '#7b9dff' },
  countries: { title: 'Volatility', dot: '#ff6b4a' },
  vulnerabilities: { title: 'Exploited CVEs', dot: '#ff809e' },
  backbone: { title: 'Backbone', dot: '#5fd4ff' },
};

const LENS_LABEL: Partial<Record<MapLens, string>> = {
  rpki: 'RPKI Map',
  ipv6: 'IPv6 Map',
  volatility: 'Volatility Map',
  seizures: 'Seizures Map',
  latency: 'Ping Looking Glass',
  backbone: 'Subsea Backbone',
};

const ROTATION_ORDER: SlideId[] = [
  'states',
  'disruptions',
  'warnings',
  'flappiest',
  'ddos',
  'seizures',
  'latency',
  'rpki',
  'ipv6',
  'countries',
  'vulnerabilities',
];

const DEFAULT_SOURCES = ['RIS Live', 'RouteViews'];

function formatUtcClock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + ' UTC';
}

function shortSourceLabel(src: string): string {
  const s = src.toLowerCase();
  if (s.includes('ris')) return 'RIS';
  if (s.includes('routeviews') || s.includes('route views')) return 'RV';
  return src.slice(0, 6).toUpperCase();
}

function formatCompactRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0';
  if (rate >= 1000) return formatRate(rate);
  if (rate >= 10) return Math.round(rate).toString();
  return rate.toFixed(1).replace(/\.0$/, '');
}

/**
 * Scales everything proportionally to portrait frame width (`min(1vw, 0.5625vh)`):
 * - 1u = 10.8px at 1080x1920 (YouTube Shorts)
 * - 1u = 5.4px at 540x960 (Dashboard vertical preview)
 * Guarantees phone-legible typography (24-60px at 1080p) at every capture size.
 */
const u = (n: number) => `calc(${n} * var(--v))`;

function VerticalSparkChart({
  values,
  color,
  label,
  unit = '',
  decimals = 0,
}: {
  values: number[];
  color: string;
  label: string;
  unit?: string;
  decimals?: number;
}) {
  const w = 320;
  const h = 76;
  const geom = useMemo(() => {
    if (values.length < 2) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = Math.max(0.001, max - min);
    const pts = values.map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 8 - ((v - min) / span) * (h - 16);
      return [x, y] as const;
    });
    const line = `M ${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' L ')}`;
    const area = `${line} L ${w},${h} L 0,${h} Z`;
    const last = pts[pts.length - 1];
    return { line, area, lastY: last[1], latest: values[values.length - 1] };
  }, [values]);

  const gradId = `vtrend-${color.replace('#', '')}`;

  return (
    <div
      className="flex-1 flex flex-col justify-between rounded-[0.8rem] bg-[rgba(5,11,22,0.82)] border border-[rgba(132,180,230,0.16)]"
      style={{ padding: `${u(1.6)} ${u(2)}`, gap: u(1.1) }}
    >
      <div className="flex items-baseline justify-between font-mono-num">
        <span className="uppercase tracking-[0.06em] text-[#9eb6cf] font-semibold" style={{ fontSize: u(2.2) }}>
          {label}
        </span>
        {geom && (
          <strong style={{ fontSize: u(2.8), color }}>
            {geom.latest.toFixed(decimals)}
            {unit}
          </strong>
        )}
      </div>
      <div className="flex-1 min-h-0 w-full">
        {geom ? (
          <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full h-full block">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.34" />
                <stop offset="100%" stopColor={color} stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <path d={geom.area} fill={`url(#${gradId})`} className="chart-area-anim" />
            <path
              d={geom.line}
              pathLength={100}
              fill="none"
              stroke={color}
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="chart-line-anim"
            />
            <circle cx={w} cy={geom.lastY} r="7" fill={color} opacity="0.32" className="chart-live-halo" />
            <circle cx={w} cy={geom.lastY} r="3.6" fill={color} />
          </svg>
        ) : (
          <div className="w-full h-full flex items-center justify-center font-mono-num text-[#8ea8c4]" style={{ fontSize: u(2.2) }}>
            Collecting 24h trend…
          </div>
        )}
      </div>
    </div>
  );
}

export function VerticalBroadcastLayout({
  telemetry,
  activeMapLens,
  onActiveSlideChange,
  controlledSlide,
  autoCyclePaused,
  disabledSlides = [],
  track,
  showTrackOverlay,
  mapSlot,
}: VerticalBroadcastLayoutProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [slideIdx, setSlideIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const availableSlides = useMemo<SlideId[]>(() => {
    const list: SlideId[] = ['states'];
    if (telemetry.cloudflareOutages.length > 0) list.push('disruptions');
    if (telemetry.anomalies.length > 0) list.push('warnings');
    if (telemetry.flappiestNetworks.length > 0) list.push('flappiest');
    if (telemetry.mitigations.length > 0) list.push('ddos');
    if (telemetry.seizures.length > 0) list.push('seizures');
    if (telemetry.latencyLinks.length > 0) list.push('latency');
    if (
      telemetry.rpki.validIpv4 + telemetry.rpki.invalidIpv4 + telemetry.rpki.notFoundIpv4 > 0n
    ) {
      list.push('rpki');
    }
    if (telemetry.countryNetworkStats.length > 0) list.push('ipv6');
    if (telemetry.volatileCountries.length > 0) list.push('countries');
    if (
      telemetry.vulnerabilityCatalog &&
      telemetry.vulnerabilityCatalog.vulnerabilities.length > 0
    ) {
      list.push('vulnerabilities');
    }
    const ordered = ROTATION_ORDER.filter((s) => list.includes(s));
    const disabled = new Set<SlideId>(disabledSlides);
    const filtered = ordered.filter((s) => !disabled.has(s));
    return filtered.length > 0 ? filtered : ordered;
  }, [telemetry, disabledSlides]);

  useEffect(() => {
    if (controlledSlide || autoCyclePaused || availableSlides.length <= 1) return;
    const id = window.setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % availableSlides.length);
    }, 12_000);
    return () => window.clearInterval(id);
  }, [controlledSlide, autoCyclePaused, availableSlides.length]);

  const activeSlide: SlideId =
    controlledSlide && SLIDE_META[controlledSlide]
      ? controlledSlide
      : availableSlides[slideIdx % availableSlides.length] ?? 'states';

  useEffect(() => {
    onActiveSlideChange(activeSlide);
  }, [activeSlide, onActiveSlideChange]);

  const meta = SLIDE_META[activeSlide];
  const metricHistory = telemetry.metricHistory ?? [];

  // Top 4 BGP states by rate so every row is huge and phone-legible
  const topStateRows = useMemo(() => {
    const sorted = [...telemetry.rows].sort((a, b) => b.rate - a.rate || b.ipv4PrefixCount - a.ipv4PrefixCount);
    return sorted.slice(0, 4);
  }, [telemetry.rows]);
  const maxStateRate = Math.max(1, ...topStateRows.map((r) => r.rate));

  const sparkW = 320;
  const sparkH = 68;
  const spark = useMemo(() => {
    const hist = telemetry.rateHistory;
    if (hist.length < 2) return null;
    const maxV = Math.max(1, ...hist.map((p) => p.total));
    const n = hist.length;
    const ptsT: string[] = [];
    const ptsH: string[] = [];
    let lastYT = sparkH - 8;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * sparkW;
      const yT = sparkH - 6 - (hist[i].total / maxV) * (sparkH - 12);
      const yH = sparkH - 6 - (hist[i].hunting / maxV) * (sparkH - 12);
      ptsT.push(`${x.toFixed(1)},${yT.toFixed(1)}`);
      ptsH.push(`${x.toFixed(1)},${yH.toFixed(1)}`);
      if (i === n - 1) lastYT = yT;
    }
    const lineT = `M ${ptsT.join(' L ')}`;
    return {
      lineT,
      areaT: `${lineT} L ${sparkW},${sparkH} L 0,${sparkH} Z`,
      lineH: `M ${ptsH.join(' L ')}`,
      lastYT,
    };
  }, [telemetry.rateHistory]);

  const displayedSources =
    telemetry.sourceStats.length > 0
      ? telemetry.sourceStats.slice(0, 2)
      : DEFAULT_SOURCES.map((source) => ({
          source,
          messagesPerSecond: 0,
          totalCount: 0n,
        }));

  const isDisconnected = telemetry.connectionState === 'reconnecting';
  const topCountries = useMemo(
    () => volatilityLeaders(telemetry.volatileCountries).slice(0, 4),
    [telemetry.volatileCountries],
  );

  const topIpv6Countries = useMemo(() => {
    return telemetry.countryNetworkStats
      .filter((c) => c.ipv4Prefixes + c.ipv6Prefixes >= 100 && c.ipv6Prefixes > 0)
      .map((c) => {
        const total = c.ipv4Prefixes + c.ipv6Prefixes;
        return {
          countryCode: c.countryCode,
          sharePct: (c.ipv6Prefixes / total) * 100,
        };
      })
      .sort((a, b) => b.sharePct - a.sharePct)
      .slice(0, 3);
  }, [telemetry.countryNetworkStats]);

  const v4RpkiTotal = Number(
    telemetry.rpki.validIpv4 + telemetry.rpki.invalidIpv4 + telemetry.rpki.notFoundIpv4,
  );
  const v6RpkiTotal = Number(
    telemetry.rpki.validIpv6 + telemetry.rpki.invalidIpv6 + telemetry.rpki.notFoundIpv6,
  );
  const v4ValidPct = v4RpkiTotal > 0 ? (Number(telemetry.rpki.validIpv4) / v4RpkiTotal) * 100 : 0;
  const v6ValidPct = v6RpkiTotal > 0 ? (Number(telemetry.rpki.validIpv6) / v6RpkiTotal) * 100 : 0;

  const rpkiV4History = useMemo(
    () =>
      metricHistory
        .filter((p) => p.rpkiValidIpv4 + p.rpkiInvalidIpv4 + p.rpkiNotFoundIpv4 > 0n)
        .map((p) => {
          const t = Number(p.rpkiValidIpv4 + p.rpkiInvalidIpv4 + p.rpkiNotFoundIpv4);
          return (Number(p.rpkiValidIpv4) / t) * 100;
        }),
    [metricHistory],
  );

  const mitigationHistory = useMemo(
    () => metricHistory.map((p) => p.mitigationPrefixes),
    [metricHistory],
  );

  const totalPrefixes = telemetry.ipv4PrefixCount + telemetry.ipv6PrefixCount;
  const globalIpv6Pct = totalPrefixes > 0 ? (telemetry.ipv6PrefixCount / totalPrefixes) * 100 : 0;
  const lensBadge = LENS_LABEL[activeMapLens];

  const rootStyle = {
    '--v': 'min(1vw, 0.5625vh)',
    padding: `${u(3.6)} ${u(3.4)} ${u(14.5)}`,
    gap: u(2.5),
  } as CSSProperties;

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#03060c] flex flex-col select-none"
      style={rootStyle}
    >
      {/* 1. High-Impact Masthead + 3 Giant KPI Tiles */}
      <header className="flex flex-col shrink-0" style={{ gap: u(2.2) }}>
        <div className="flex items-center justify-between" style={{ gap: u(2) }}>
          <div className="flex items-center min-w-0" style={{ gap: u(1.8) }}>
            <span
              className="inline-block rounded-full bg-[#19f7a8] shadow-[0_0_16px_#19f7a8] shrink-0"
              style={{ width: u(2), height: u(2) }}
            />
            <h1
              className="font-display font-bold tracking-[0.07em] uppercase leading-none text-[#f4f8fd] m-0"
              style={{ fontSize: u(5.6) }}
            >
              LIVEMAP
            </h1>
            <span
              className="font-mono-num font-bold uppercase tracking-[0.08em] rounded bg-[#19f7a8]/15 text-[#19f7a8] border border-[#19f7a8]/40 leading-none"
              style={{ fontSize: u(2.2), padding: `${u(0.65)} ${u(1.3)}` }}
            >
              LIVE
            </span>
          </div>

          <span
            className="font-mono-num font-bold text-[#d8e7f7] tracking-[0.04em] shrink-0"
            style={{ fontSize: u(2.9) }}
          >
            {formatUtcClock(nowMs)}
          </span>
        </div>

        {/* 3 Generous, Scannable KPI Tiles */}
        <div className="grid grid-cols-3 font-mono-num" style={{ gap: u(1.8) }}>
          <div
            className="hud-panel flex flex-col justify-center"
            style={{ borderRadius: u(1.4), padding: `${u(1.6)} ${u(2)}` }}
          >
            <span className="uppercase tracking-[0.07em] text-[#9eb6cf] font-semibold" style={{ fontSize: u(2.1) }}>
              BGP Rate
            </span>
            <div className="font-bold text-[#5fd4ff] leading-none" style={{ fontSize: u(4.4), marginTop: u(0.6) }}>
              {isDisconnected ? '0' : formatCompactRate(telemetry.messagesPerSecond)}
              <span className="text-[#8ea8c4] font-semibold" style={{ fontSize: u(2.3) }}>/s</span>
            </div>
          </div>

          <div
            className="hud-panel flex flex-col justify-center"
            style={{ borderRadius: u(1.4), padding: `${u(1.6)} ${u(2)}` }}
          >
            <span className="uppercase tracking-[0.07em] text-[#9eb6cf] font-semibold" style={{ fontSize: u(2.1) }}>
              ASNs
            </span>
            <div className="font-bold text-[#f4f8fd] leading-none" style={{ fontSize: u(4.4), marginTop: u(0.6) }}>
              {formatShortNumber(telemetry.asnCount)}
            </div>
          </div>

          <div
            className="hud-panel flex flex-col justify-center"
            style={{ borderRadius: u(1.4), padding: `${u(1.6)} ${u(2)}` }}
          >
            <span className="uppercase tracking-[0.07em] text-[#9eb6cf] font-semibold" style={{ fontSize: u(2.1) }}>
              Prefixes
            </span>
            <div className="font-bold text-[#d4a6ff] leading-none" style={{ fontSize: u(4.4), marginTop: u(0.6) }}>
              {formatShortNumber(totalPrefixes)}
            </div>
          </div>
        </div>
      </header>

      {/* 2. Framed Full-Globe Hero Map Viewport (16:10 uncropped Earth) */}
      <div
        className="relative w-full aspect-[16/10] shrink-0 overflow-hidden border border-[rgba(132,180,230,0.3)] bg-[#02050b] shadow-[0_14px_38px_rgba(0,0,0,0.65)]"
        style={{ borderRadius: u(2) }}
      >
        {mapSlot}
        {lensBadge && (
          <div
            className="pointer-events-none absolute z-20 inline-flex items-center bg-[rgba(4,9,18,0.88)] border border-[rgba(132,180,230,0.3)]"
            style={{
              top: u(1.8),
              left: u(1.8),
              gap: u(1.1),
              padding: `${u(0.75)} ${u(1.6)}`,
              borderRadius: u(1.1),
            }}
          >
            <span
              className="rounded-full shrink-0"
              style={{
                width: u(1.3),
                height: u(1.3),
                backgroundColor: meta.dot,
                boxShadow: `0 0 10px ${meta.dot}`,
              }}
            />
            <span
              className="font-mono-num font-bold uppercase tracking-[0.07em] text-[#f0f7ff]"
              style={{ fontSize: u(2.2) }}
            >
              {lensBadge}
            </span>
          </div>
        )}
      </div>

      {/* 3. Bold Animated Live BGP Velocity Sparkline */}
      <section
        className="hud-panel flex flex-col shrink-0"
        style={{ borderRadius: u(1.8), padding: `${u(1.8)} ${u(2.4)}`, gap: u(1.4) }}
      >
        <div className="flex items-center justify-between" style={{ gap: u(1.5) }}>
          <span
            className="font-display font-bold uppercase tracking-[0.06em] text-[#e0edf9] leading-none"
            style={{ fontSize: u(3.1) }}
          >
            BGP Velocity
          </span>
          <div className="flex items-center font-mono-num" style={{ gap: u(1.6), fontSize: u(2.3) }}>
            {displayedSources.map((src, i) => {
              const color = i === 0 ? '#5fd4ff' : '#38e8b0';
              return (
                <span key={src.source} className="inline-flex items-center" style={{ gap: u(0.9) }}>
                  <span
                    className="rounded-full shrink-0"
                    style={{
                      width: u(1.1),
                      height: u(1.1),
                      backgroundColor: color,
                      boxShadow: `0 0 8px ${color}`,
                    }}
                  />
                  <span className="text-[#9eb6cf] font-semibold">{shortSourceLabel(src.source)}</span>
                  <strong className="text-[#f4f8fd]">{formatCompactRate(src.messagesPerSecond)}</strong>
                </span>
              );
            })}
          </div>
        </div>

        <div
          className="w-full bg-[rgba(5,11,22,0.88)] border border-[rgba(132,180,230,0.16)]"
          style={{ height: u(9.5), borderRadius: u(1.1), padding: `${u(0.5)} ${u(0.7)}` }}
        >
          {spark ? (
            <svg viewBox={`0 0 ${sparkW} ${sparkH}`} preserveAspectRatio="none" className="w-full h-full block">
              <defs>
                <linearGradient id="vert-spark-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#5fd4ff" stopOpacity="0.36" />
                  <stop offset="100%" stopColor="#5fd4ff" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              <path d={spark.areaT} fill="url(#vert-spark-grad)" className="chart-area-anim" />
              <path
                d={spark.lineT}
                pathLength={100}
                fill="none"
                stroke="#5fd4ff"
                strokeWidth="3.2"
                strokeLinecap="round"
                className="chart-line-anim"
              />
              <path
                d={spark.lineH}
                pathLength={100}
                fill="none"
                stroke="#c285ff"
                strokeWidth="2.4"
                strokeLinecap="round"
                opacity="0.92"
                className="chart-line-anim"
              />
              <circle cx={sparkW} cy={spark.lastYT} r="6.5" fill="#5fd4ff" opacity="0.34" className="chart-live-halo" />
              <circle cx={sparkW} cy={spark.lastYT} r="3.4" fill="#5fd4ff" />
            </svg>
          ) : (
            <div
              className="w-full h-full flex items-center justify-center font-mono-num text-[#8ea8c4]"
              style={{ fontSize: u(2.3) }}
            >
              Sampling live BGP feed…
            </div>
          )}
        </div>
      </section>

      {/* 4. Big, Low-Text Rotating Spotlight Card */}
      <section
        className="hud-panel relative flex-1 min-h-0 flex flex-col overflow-hidden"
        style={{ borderRadius: u(2), padding: `${u(2.4)} ${u(2.6)}`, gap: u(2) }}
      >
        <div
          key={`v-accent-${activeSlide}`}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 right-0 h-[3px] deck-accent-sweep"
          style={{
            background: `linear-gradient(90deg, transparent 0%, ${meta.dot} 50%, transparent 100%)`,
          }}
        />

        <div
          className="flex items-center justify-between border-b hud-divider shrink-0"
          style={{ paddingBottom: u(1.6), gap: u(1.5) }}
        >
          <div className="flex items-center min-w-0" style={{ gap: u(1.5) }}>
            <span
              className="rounded-full shrink-0"
              style={{
                width: u(1.7),
                height: u(1.7),
                backgroundColor: meta.dot,
                boxShadow: `0 0 12px ${meta.dot}`,
              }}
            />
            <h2
              className="font-display font-bold uppercase tracking-[0.05em] text-[#f4f8fd] leading-none truncate m-0"
              style={{ fontSize: u(4.1) }}
            >
              {meta.title}
            </h2>
          </div>

          <div className="flex items-center shrink-0" style={{ gap: u(0.85) }} aria-hidden="true">
            {availableSlides.map((s) => (
              <span
                key={s}
                className="block rounded-full transition-all duration-300"
                style={{
                  height: u(0.95),
                  width: s === activeSlide ? u(4.2) : u(1),
                  backgroundColor: s === activeSlide ? SLIDE_META[s].dot : 'rgba(132,180,230,0.28)',
                }}
              />
            ))}
          </div>
        </div>

        <div
          key={`v-body-${activeSlide}`}
          className="flex-1 min-h-0 flex flex-col deck-slide-enter overflow-hidden"
          style={{ gap: u(1.8) }}
        >
          {/* BGP STATES: Top 4 active states, huge text, zero column clutter */}
          {activeSlide === 'states' && (
            <div className="flex-1 flex flex-col justify-between" style={{ gap: u(1.6) }}>
              {topStateRows.map((row) => {
                const active =
                  row.rate >= 0.05 ||
                  row.asnCount > 0 ||
                  row.ipv4PrefixCount > 0 ||
                  row.ipv6PrefixCount > 0;
                const pct = active
                  ? Math.max(10, Math.min(100, (Math.log10(row.rate + 1) / Math.log10(maxStateRate + 1)) * 100))
                  : 0;
                return (
                  <div
                    key={row.type}
                    className="relative flex-1 flex items-center justify-between bg-[rgba(8,16,30,0.68)] border border-[rgba(132,180,230,0.14)] overflow-hidden"
                    style={{
                      borderRadius: u(1.3),
                      padding: `0 ${u(2.2)}`,
                      opacity: active ? 1 : 0.45,
                      gap: u(1.6),
                    }}
                  >
                    {pct > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 pointer-events-none transition-[width] duration-700"
                        style={{
                          width: `${pct}%`,
                          background: `linear-gradient(90deg, ${row.uiHex}30 0%, ${row.uiHex}08 100%)`,
                        }}
                      />
                    )}
                    <div className="relative z-10 flex items-center min-w-0" style={{ gap: u(1.8) }}>
                      <div
                        className="flex items-center justify-center shrink-0"
                        style={{ width: u(3.6), height: u(3.6) }}
                      >
                        <ShapeGlyph shape={row.shape} color={row.uiHex} active={active} className="w-full h-full" />
                      </div>
                      <span
                        className="font-bold truncate leading-none"
                        style={{ fontSize: u(3.4), color: active ? row.uiHex : '#9cb4cd' }}
                      >
                        {row.name}
                      </span>
                    </div>
                    <div className="relative z-10 font-mono-num font-bold text-[#f7fafe] shrink-0 leading-none" style={{ fontSize: u(3.7) }}>
                      {formatCompactRate(row.rate)}
                      <span className="text-[#8ea8c4] font-semibold" style={{ fontSize: u(2.2) }}>/s</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* OUTAGES: Top 3, big scope + crisp cause pill, zero prose */}
          {activeSlide === 'disruptions' && (
            <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.8) }}>
              {telemetry.cloudflareOutages.slice(0, 3).map((o) => {
                const label =
                  o.scope?.trim() ||
                  (o.country ? countryNameFromCode(o.country) : '') ||
                  (o.locations[0] ? countryNameFromCode(o.locations[0]) : '') ||
                  o.asName ||
                  (o.asns.length ? `AS${o.asns[0]}` : 'Outage');
                const networkSub =
                  o.asns.length > 1
                    ? `${o.asns.length} networks`
                    : o.asName && o.asName.toLowerCase() !== label.toLowerCase()
                      ? `${o.asName}${o.asns.length ? ` · AS${o.asns[0]}` : ''}`
                      : '';
                return (
                  <div
                    key={o.id}
                    className="flex-1 bg-[rgba(14,20,36,0.85)] border border-[#ff5268]/35 flex items-center justify-between"
                    style={{ borderRadius: u(1.4), padding: `${u(1.8)} ${u(2.4)}`, gap: u(1.8) }}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#f4f8fd] truncate leading-tight" style={{ fontSize: u(3.6) }}>
                        {label}
                      </div>
                      {networkSub && (
                        <div className="font-mono-num text-[#9eb6cf] truncate" style={{ fontSize: u(2.2), marginTop: u(0.4) }}>
                          {networkSub}
                        </div>
                      )}
                    </div>
                    <span
                      className="font-mono-num font-bold uppercase rounded bg-[#ff5268]/20 text-[#ff99a6] shrink-0 leading-none"
                      style={{ fontSize: u(2.3), padding: `${u(0.9)} ${u(1.5)}` }}
                    >
                      {formatOutageCause(o.outageCause)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* LIVE ALERTS: Top 3, big target + alert badge */}
          {activeSlide === 'warnings' && (
            <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.8) }}>
              {telemetry.anomalies.slice(0, 3).map((a) => (
                <div
                  key={a.id}
                  className="flex-1 bg-[rgba(12,20,36,0.85)] border flex items-center justify-between"
                  style={{
                    borderColor: `${a.uiHex}55`,
                    borderRadius: u(1.4),
                    padding: `${u(1.6)} ${u(2.4)}`,
                    gap: u(1.8),
                  }}
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#f4f8fd] truncate leading-tight" style={{ fontSize: u(3.4) }}>
                      {a.detailValue || a.typeLabel}
                    </div>
                    {a.locationSummary && (
                      <div className="font-mono-num text-[#9eb6cf] truncate" style={{ fontSize: u(2.2), marginTop: u(0.5) }}>
                        {a.locationSummary}
                      </div>
                    )}
                  </div>
                  <span
                    className="font-mono-num font-bold uppercase shrink-0 leading-none"
                    style={{ fontSize: u(2.5), color: a.uiHex }}
                  >
                    {a.typeLabel}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* FLAPPIEST: Top 4 networks, huge legible rows */}
          {activeSlide === 'flappiest' && (
            <div className="flex-1 flex flex-col justify-between" style={{ gap: u(1.6) }}>
              {telemetry.flappiestNetworks.slice(0, 4).map((net, idx) => {
                const flaps5m = Math.round(net.eventRate * 300);
                const max5m = Math.max(1, Math.round((telemetry.flappiestNetworks[0]?.eventRate ?? 1) * 300));
                const pct = Math.max(12, Math.min(100, (flaps5m / max5m) * 100));
                return (
                  <div
                    key={net.asn}
                    className="relative flex-1 flex items-center justify-between bg-[rgba(10,18,32,0.8)] border border-[rgba(255,160,51,0.24)] overflow-hidden"
                    style={{ borderRadius: u(1.3), padding: `0 ${u(2.2)}`, gap: u(1.5) }}
                  >
                    <div
                      className="absolute inset-y-0 left-0 pointer-events-none"
                      style={{
                        width: `${pct}%`,
                        background: 'linear-gradient(90deg, rgba(255,160,51,0.24) 0%, rgba(255,160,51,0.03) 100%)',
                      }}
                    />
                    <div className="relative z-10 flex items-center min-w-0" style={{ gap: u(1.4) }}>
                      <span className="font-mono-num font-bold text-[#ffca7a] shrink-0" style={{ fontSize: u(2.8) }}>
                        #{idx + 1}
                      </span>
                      <span className="font-bold text-[#f4f8fd] truncate" style={{ fontSize: u(3.3) }}>
                        {net.networkName || `AS${net.asn}`}
                      </span>
                    </div>
                    <span className="relative z-10 font-mono-num font-bold text-[#ffca7a] shrink-0" style={{ fontSize: u(3.3) }}>
                      {formatShortNumber(flaps5m)}
                      <span className="text-[#9eb6cf] font-semibold" style={{ fontSize: u(2.1) }}>/5m</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* DDOS MITIGATION: 2 Giant numbers + clean big-type sparkline */}
          {activeSlide === 'ddos' && (
            <div className="flex-1 flex flex-col" style={{ gap: u(2) }}>
              <div className="grid grid-cols-2 font-mono-num shrink-0" style={{ gap: u(1.8) }}>
                <div
                  className="bg-[rgba(18,14,34,0.85)] border border-[#d296ff]/35"
                  style={{ borderRadius: u(1.4), padding: `${u(1.8)} ${u(2.2)}` }}
                >
                  <div className="uppercase text-[#c4a8e4] font-semibold" style={{ fontSize: u(2.1) }}>
                    ASNs
                  </div>
                  <div className="font-bold text-[#ebd0ff] leading-none" style={{ fontSize: u(5.0), marginTop: u(0.6) }}>
                    {telemetry.mitigations.length.toLocaleString()}
                  </div>
                </div>
                <div
                  className="bg-[rgba(18,14,34,0.85)] border border-[#d296ff]/35"
                  style={{ borderRadius: u(1.4), padding: `${u(1.8)} ${u(2.2)}` }}
                >
                  <div className="uppercase text-[#c4a8e4] font-semibold" style={{ fontSize: u(2.1) }}>
                    Prefixes
                  </div>
                  <div className="font-bold text-[#f4f8fd] leading-none" style={{ fontSize: u(5.0), marginTop: u(0.6) }}>
                    {(telemetry.mitigationPrefixCount ?? 0).toLocaleString()}
                  </div>
                </div>
              </div>
              <VerticalSparkChart
                values={mitigationHistory}
                color="#d296ff"
                label="24h Mitigated"
                decimals={0}
              />
            </div>
          )}

          {/* SEIZURES: Law Enforcement Seizures */}
          {activeSlide === 'seizures' && (
            <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.6) }}>
              {telemetry.seizures
                .flatMap((s) =>
                  s.seizedAsns.length > 0
                    ? s.seizedAsns.map((v) => ({
                        key: `${s.id}:${v.asn}`,
                        title: v.name || `AS${v.asn}`,
                        subtitle: `AS${v.asn} · Seized by ${s.agencyOrg || s.agencyName || `AS${s.agencyAsn}`}`,
                        metric:
                          typeof v.seizedPct === 'number'
                            ? `${v.seizedPct >= 99.5 ? '100' : Math.round(v.seizedPct)}%`
                            : `${v.prefixCount.toLocaleString()}`,
                        metricLabel: typeof v.seizedPct === 'number' ? 'Seized' : 'Blocks',
                      }))
                    : [
                        {
                          key: s.id,
                          title: s.agencyName || s.agencyOrg || `AS${s.agencyAsn}`,
                          subtitle: `AS${s.agencyAsn} · Law enforcement sinkhole`,
                          metric: s.prefixCount.toLocaleString(),
                          metricLabel: 'Blocks',
                        },
                      ],
                )
                .slice(0, 3)
                .map((row) => (
                  <div
                    key={row.key}
                    className="flex-1 bg-[rgba(18,22,38,0.88)] border border-[#f6c453]/40 flex items-center justify-between"
                    style={{ borderRadius: u(1.4), padding: `${u(1.6)} ${u(2.2)}`, gap: u(1.6) }}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#f4f8fd] truncate leading-tight" style={{ fontSize: u(3.3) }}>
                        {row.title}
                      </div>
                      <div className="font-mono-num text-[#ffe18c] truncate" style={{ fontSize: u(2.2), marginTop: u(0.45) }}>
                        {row.subtitle}
                      </div>
                    </div>
                    <div className="font-mono-num text-right shrink-0">
                      <div className="font-bold text-[#ffe18c] leading-none" style={{ fontSize: u(3.8) }}>
                        {row.metric}
                      </div>
                      <div className="text-[#9eb6cf] uppercase font-semibold" style={{ fontSize: u(1.9), marginTop: u(0.35) }}>
                        {row.metricLabel}
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          )}

          {/* LATENCY: Ping Looking Glass */}
          {activeSlide === 'latency' && (
            <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.4) }}>
              {(telemetry.latencyLinks.filter((l) => l.inMesh).length > 0
                ? telemetry.latencyLinks.filter((l) => l.inMesh)
                : telemetry.latencyLinks
              )
                .slice(0, 4)
                .map((link) => (
                  <div
                    key={`${link.fromId}-${link.toId}`}
                    className="flex-1 bg-[rgba(12,24,42,0.86)] border border-[#38bdf8]/40 flex items-center justify-between"
                    style={{ borderRadius: u(1.4), padding: `${u(1.4)} ${u(2.1)}`, gap: u(1.5) }}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#f4f8fd] truncate leading-tight" style={{ fontSize: u(3.1) }}>
                        {link.fromCity} ↔ {link.toCity}
                      </div>
                      <div className="font-mono-num text-[#9ab4cf] truncate" style={{ fontSize: u(2.0), marginTop: u(0.35) }}>
                        {Math.round(link.distanceKm).toLocaleString()} km · ⅔c floor {Math.round(link.fiberFloorMs)} ms
                      </div>
                    </div>
                    <div className="font-mono-num text-right shrink-0">
                      <div className="font-bold text-[#7dd3fc] leading-none" style={{ fontSize: u(3.5) }}>
                        {Math.round(link.rttMs)} ms
                      </div>
                      <div className="text-[#9eb6cf] uppercase font-semibold" style={{ fontSize: u(1.75), marginTop: u(0.3) }}>
                        {link.fiberRatio.toFixed(1)}× floor
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          )}

          {/* RPKI SECURITY: Giant IPv4/IPv6 valid bars + big-type trend */}
          {activeSlide === 'rpki' && (
            <div className="flex-1 flex flex-col" style={{ gap: u(2) }}>
              <div className="flex flex-col shrink-0" style={{ gap: u(1.8) }}>
                <div>
                  <div className="flex justify-between items-baseline font-mono-num" style={{ marginBottom: u(0.8) }}>
                    <span className="text-[#c0d4e8] font-bold" style={{ fontSize: u(2.8) }}>IPv4 Valid</span>
                    <strong className="text-[#00f5a0]" style={{ fontSize: u(4.1) }}>{v4ValidPct.toFixed(1)}%</strong>
                  </div>
                  <div className="rounded-full bg-[#091426] overflow-hidden" style={{ height: u(1.6) }}>
                    <div className="h-full bg-[#00f5a0] transition-all duration-700" style={{ width: `${v4ValidPct}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between items-baseline font-mono-num" style={{ marginBottom: u(0.8) }}>
                    <span className="text-[#c0d4e8] font-bold" style={{ fontSize: u(2.8) }}>IPv6 Valid</span>
                    <strong className="text-[#5fd4ff]" style={{ fontSize: u(4.1) }}>{v6ValidPct.toFixed(1)}%</strong>
                  </div>
                  <div className="rounded-full bg-[#091426] overflow-hidden" style={{ height: u(1.6) }}>
                    <div className="h-full bg-[#5fd4ff] transition-all duration-700" style={{ width: `${v6ValidPct}%` }} />
                  </div>
                </div>
              </div>
              <VerticalSparkChart
                values={rpkiV4History}
                color="#00f5a0"
                label="24h IPv4 RPKI"
                unit="%"
                decimals={1}
              />
            </div>
          )}

          {/* IPV6 ADOPTION: Giant headline + top 3 countries */}
          {activeSlide === 'ipv6' && (
            <div className="flex-1 flex flex-col justify-between" style={{ gap: u(1.8) }}>
              <div className="flex items-baseline justify-between font-mono-num shrink-0">
                <span className="text-[#9eb6cf] uppercase font-bold" style={{ fontSize: u(2.6) }}>
                  Global IPv6
                </span>
                <strong className="text-[#88a8ff] leading-none" style={{ fontSize: u(5.2) }}>
                  {globalIpv6Pct.toFixed(1)}%
                </strong>
              </div>
              <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.5) }}>
                {topIpv6Countries.map((c) => (
                  <div key={c.countryCode} className="flex flex-col" style={{ gap: u(0.7) }}>
                    <div className="flex items-baseline justify-between font-mono-num">
                      <span className="font-bold text-[#eef5fd] truncate" style={{ fontSize: u(3.2) }}>
                        {countryNameFromCode(c.countryCode)}
                      </span>
                      <strong className="text-[#c9d9ff] shrink-0" style={{ fontSize: u(3.3) }}>
                        {c.sharePct.toFixed(1)}%
                      </strong>
                    </div>
                    <div className="rounded-full bg-[#091426] overflow-hidden" style={{ height: u(1.3) }}>
                      <div className="h-full bg-[#7b9dff]" style={{ width: `${Math.min(100, c.sharePct)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* VOLATILITY: Top 4 countries, big names + big colored % */}
          {activeSlide === 'countries' && (
            <div className="flex-1 flex flex-col justify-between" style={{ gap: u(1.6) }}>
              {topCountries.map((c) => {
                const tone = volatilityTone(c.percentage);
                return (
                  <div
                    key={c.countryCode}
                    className="flex-1 bg-[rgba(10,18,32,0.82)] border border-[rgba(132,180,230,0.18)] flex items-center justify-between"
                    style={{ borderRadius: u(1.3), padding: `0 ${u(2.4)}`, gap: u(1.6) }}
                  >
                    <span className="font-bold text-[#f4f8fd] truncate" style={{ fontSize: u(3.5) }}>
                      {countryNameFromCode(c.countryCode)}
                    </span>
                    <span className="font-mono-num font-bold shrink-0" style={{ fontSize: u(3.9), color: tone }}>
                      {(c.percentage * 100).toFixed(1)}%
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* EXPLOITED CVES: Top 3 CVEs, big ID + CVSS badge + short name */}
          {activeSlide === 'vulnerabilities' && telemetry.vulnerabilityCatalog && (
            <div className="flex-1 flex flex-col justify-around" style={{ gap: u(1.8) }}>
              {telemetry.vulnerabilityCatalog.vulnerabilities.slice(0, 3).map((v) => (
                <div
                  key={v.cveId}
                  className="flex-1 bg-[rgba(12,20,36,0.85)] border border-[#ff809e]/32 flex items-center justify-between"
                  style={{ borderRadius: u(1.4), padding: `${u(1.6)} ${u(2.4)}`, gap: u(1.8) }}
                >
                  <div className="min-w-0">
                    <div className="font-mono-num font-bold text-[#ffabc0] leading-tight" style={{ fontSize: u(3.3) }}>
                      {v.cveId}
                    </div>
                    <div className="text-[#dce9f7] font-semibold truncate" style={{ fontSize: u(2.5), marginTop: u(0.4) }}>
                      {v.name}
                    </div>
                  </div>
                  {v.cvssScore != null && v.cvssScore > 0 && (
                    <span
                      className="font-mono-num font-bold rounded bg-[#ff809e]/20 text-[#ffabc0] shrink-0 leading-none"
                      style={{ fontSize: u(3.1), padding: `${u(0.9)} ${u(1.4)}` }}
                    >
                      {v.cvssScore.toFixed(1)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 5. Clean Footer Above YouTube Shorts UI Chrome */}
      <footer
        className="flex items-center justify-between font-mono-num text-[#98b1cb] shrink-0"
        style={{ fontSize: u(2.4), padding: `0 ${u(0.6)}` }}
      >
        <span className="font-bold text-[#c7daf0]">livemap.kmcd.dev</span>
        {showTrackOverlay && track && track.title && (
          <div className="inline-flex items-center min-w-0" style={{ gap: u(1.1), maxWidth: '58%' }}>
            <span
              className="inline-flex items-end shrink-0"
              style={{ gap: u(0.45), height: u(2.3) }}
              aria-hidden="true"
            >
              <span
                className={`rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-1' : ''}`}
                style={{ width: u(0.55), height: '100%', transform: track.playing ? undefined : 'scaleY(0.34)', transformOrigin: 'bottom' }}
              />
              <span
                className={`rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-2' : ''}`}
                style={{ width: u(0.55), height: '100%', transform: track.playing ? undefined : 'scaleY(0.62)', transformOrigin: 'bottom' }}
              />
              <span
                className={`rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-3' : ''}`}
                style={{ width: u(0.55), height: '100%', transform: track.playing ? undefined : 'scaleY(0.46)', transformOrigin: 'bottom' }}
              />
              <span
                className={`rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-4' : ''}`}
                style={{ width: u(0.55), height: '100%', transform: track.playing ? undefined : 'scaleY(0.28)', transformOrigin: 'bottom' }}
              />
            </span>
            <span className="font-semibold text-[#d4e5f7] truncate leading-snug">{track.title}</span>
          </div>
        )}
      </footer>
    </div>
  );
}
