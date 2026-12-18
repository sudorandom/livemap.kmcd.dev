import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Classification } from '../gen/livemap/v1/livemap_pb';
import { formatRate, formatShortNumber } from '../engine/classifications';
import {
  countryNameFromCode,
  type ClassificationSummaryRow,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
  type RpkiSnapshot,
  type TelemetrySnapshot,
} from '../grpc/liveMapClient';
import { LENS_LEGEND, volatilityLeaders, type MapLens } from '../engine/choropleth';
import { formatOutageCause } from './CloudflareOutageOverlay';
import { ShapeGlyph } from './ShapeGlyph';
import { VulnerabilityTrend } from './VulnerabilityTrend';
import { VulnerabilityPanel } from './VulnerabilityPanel';
import { MitigationPanel } from './MitigationPanel';

interface BroadcastDeckProps {
  telemetry: TelemetrySnapshot;
  advanceSignal?: number;
  resumeSignal?: number;
  activeMapLens?: MapLens;
  onActiveSlideChange?: (slide: SlideId) => void;
}

export type SlideId =
  | 'disruptions'
  | 'warnings'
  | 'states'
  | 'flappiest'
  | 'ddos'
  | 'vulnerabilities'
  | 'countries'
  | 'rpki'
  | 'ipv6'
  | 'backbone';

function readPinnedSlide(): SlideId | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('slide');
  if (raw === 'mitigations') return 'ddos';
  if (
    raw === 'disruptions' ||
    raw === 'warnings' ||
    raw === 'states' ||
    raw === 'flappiest' ||
    raw === 'ddos' ||
    raw === 'vulnerabilities' ||
    raw === 'countries' ||
    raw === 'rpki' ||
    raw === 'ipv6' ||
    raw === 'backbone'
  ) {
    return raw;
  }
  return null;
}

const UNIQUE_SLIDE_ORDER: SlideId[] = [
  'states',
  'flappiest',
  'ddos',
  'vulnerabilities',
  'countries',
  'rpki',
  'ipv6',
  'backbone',
];

const CORE_CYCLE: SlideId[] = ['states', 'flappiest', 'ddos', 'countries'];

const SLOW_SLIDES = new Set<SlideId>(['rpki', 'ipv6', 'backbone', 'vulnerabilities']);

// Keep live BGP states, disruptions, alerts, flappiest, and volatility front and center.
// Slow-changing structural lenses (RPKI, IPv6, Backbone) appear at most once every ~5+ minutes.
const WEIGHTED_PLAYLIST: SlideId[] = [
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  'vulnerabilities',
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  'rpki',
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  'ipv6',
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  ...CORE_CYCLE,
  'backbone',
];

const SLIDE_META: Record<
  SlideId,
  {
    title: string;
    dot: string;
    explainer: string;
    liveDurationMs: number;
  }
> = {
  disruptions: {
    title: 'Active Disruptions',
    dot: '#ff2424',
    explainer:
      'Verified internet outages reported by Cloudflare Radar, including submarine cable cuts, power grid failures, and regional shutdowns.',
    liveDurationMs: 26_000,
  },
  warnings: {
    title: 'BGP Alerts',
    dot: '#ffcf56',
    explainer:
      'Automated alerts spotted in live BGP routing feeds, flagging possible route leaks, hijacks, and sudden prefix drops.',
    liveDurationMs: 26_000,
  },
  states: {
    title: 'BGP State Breakdown',
    dot: '#b0b0b0',
    explainer:
      'Blue marks routine updates, purple shows path hunting, orange signals flaps, and red flags breaks. Purple shields show DDoS mitigation.',
    liveDurationMs: 28_000,
  },
  flappiest: {
    title: 'Flappiest Networks',
    dot: '#ffa033',
    explainer:
      'Ranked by flaps in five minutes. Two collectors must each see a prefix return three times in three minutes.',
    liveDurationMs: 24_000,
  },
  ddos: {
    title: 'DDoS Mitigation',
    dot: '#d296ff',
    explainer:
      'Blackhole tags ask peers to drop traffic. We count each prefix once, even when both tag types appear.',
    liveDurationMs: 24_000,
  },
  vulnerabilities: {
    title: 'Exploited CVEs',
    dot: '#ff809e',
    explainer:
      'CISA tracks flaws exploited in real attacks.',
    liveDurationMs: 24_000,
  },
  countries: {
    title: 'Regional Volatility',
    dot: '#ff6b4a',
    explainer:
      'Power outages, cable cuts, and maintenance can trigger spikes in routing changes across a region.',
    liveDurationMs: 22_000,
  },
  rpki: {
    title: 'RPKI Route Security',
    dot: '#00f5a0',
    explainer:
      'RPKI uses signed records to check whether a network is authorized to announce an IP prefix.',
    liveDurationMs: 24_000,
  },
  ipv6: {
    title: 'IPv6 Adoption',
    dot: '#7b9dff',
    explainer:
      'IPv6 expands the supply of IP addresses. Adoption varies as providers upgrade their networks.',
    liveDurationMs: 24_000,
  },
  backbone: {
    title: 'Internet Backbone',
    dot: '#5fd4ff',
    explainer:
      'Subsea cables link continents. Internet exchanges let thousands of networks share traffic directly.',
    liveDurationMs: 24_000,
  },
};

const DEFAULT_BGP_SOURCES = ['RIS Live', 'RouteViews'];

const SOURCE_COLORS: Record<string, string> = {
  'RIS Live': '#5fd4ff',
  RouteViews: '#38e8b0',
};

const LEFT_STATE_TYPES = new Set<Classification>([
  Classification.HIJACK,
  Classification.ROUTE_LEAK,
  Classification.OUTAGE,
  Classification.FLAP,
]);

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

function formatElapsed(isoDate: string, nowMs: number): string {
  const start = Date.parse(isoDate);
  if (Number.isNaN(start)) return '';
  const diffMin = Math.max(1, Math.floor((nowMs - start) / 60_000));
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 48) return `${hrs}h ${diffMin % 60}m`;
  return `${Math.floor(hrs / 24)}d`;
}

function formatDurationSinceUnix(unixSec: bigint, nowMs: number): string {
  const startSec = Number(unixSec);
  if (!Number.isFinite(startSec) || startSec <= 0) return '';
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - startSec);
  if (diffSec < 60) return '<1m';
  const totalMin = Math.floor(diffSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const totalHrs = Math.floor(totalMin / 60);
  if (totalHrs < 24) {
    const remMin = totalMin % 60;
    return remMin > 0 ? `${totalHrs}h ${remMin}m` : `${totalHrs}h`;
  }
  const days = Math.floor(totalHrs / 24);
  const remHrs = totalHrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

function FeedStatusRail({ telemetry }: { telemetry: TelemetrySnapshot }) {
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

  const sparkW = 140;
  const sparkH = 18;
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
    <div className="px-[1rem] py-[0.42rem] border-r hud-divider flex flex-col justify-between font-mono-num leading-none">
      {/* Row 1: Throughput + Live Sparkline */}
      <div className="flex items-center gap-[0.65rem]">
        <span className="text-deck-label font-semibold uppercase tracking-[0.07em] text-[#a5bdd6] shrink-0">
          Events
        </span>

        <div className="flex-1 min-w-0">
          {totalPath && (
            <svg
              viewBox={`0 0 ${sparkW} ${sparkH}`}
              className="w-full h-[1.1rem] overflow-visible"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="deck-spark-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#42d4ff" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#42d4ff" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              <path d={totalArea} fill="url(#deck-spark-fill)" />
              <path
                d={totalPath}
                fill="none"
                stroke="#5fd4ff"
                strokeWidth="1.35"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={huntingPath}
                fill="none"
                stroke="#c285ff"
                strokeWidth="1.15"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity="0.9"
              />
            </svg>
          )}
        </div>

        <div className="flex items-baseline gap-[0.22rem] shrink-0">
          <span className="text-[#f7fafe] font-bold text-deck-emphasis">
            {isDisconnected ? '0' : formatRate(messagesPerSecond)}
          </span>
          <span className="text-[#a5bdd6] text-deck-label font-semibold uppercase">msg/s</span>
        </div>
      </div>

      {/* Row 2: 3-Column Feed Health */}
      <div className="grid grid-cols-3 divide-x divide-[rgba(140,188,236,0.16)] pt-[0.42rem] border-t hud-divider">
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
              className="flex flex-col items-center gap-[0.24rem] px-[0.25rem]"
            >
              <div className="flex items-center gap-[0.3rem]">
                <span
                  className="inline-block w-[0.36rem] h-[0.36rem] rounded-full shrink-0"
                  style={{
                    backgroundColor: dotColor,
                    boxShadow: `0 0 6px ${dotColor}`,
                  }}
                />
                <span className="text-deck-label font-semibold uppercase tracking-[0.04em] text-[#a5bdd6] whitespace-nowrap">
                  {src.source}
                </span>
              </div>
              {isDisconnected ? (
                <span className="text-deck-value font-bold tracking-[0.06em] text-[#ff8295]">
                  ERR
                </span>
              ) : isConnecting ? (
                <span className="text-deck-value font-bold tracking-[0.06em] text-[#b3ebff]">
                  SYNC
                </span>
              ) : (
                <span
                  className="text-deck-value font-bold"
                  style={{ color: active ? '#f4f8fd' : '#ff8295' }}
                >
                  {formatRate(src.messagesPerSecond)}
                  <span className="text-[#8ea8c4] text-deck-label font-medium">/s</span>
                </span>
              )}
            </div>
          );
        })}

        <div
          className="flex flex-col items-center gap-[0.24rem] px-[0.25rem]"
          style={{ opacity: cfStatus.active ? 1 : 0.5 }}
        >
          <div className="flex items-center gap-[0.3rem]">
            <span
              className="inline-block w-[0.36rem] h-[0.36rem] rounded-full shrink-0"
              style={{
                backgroundColor: cfStatus.dot,
                boxShadow: cfStatus.active ? `0 0 6px ${cfStatus.dot}` : undefined,
              }}
            />
            <span className="text-deck-label font-semibold uppercase tracking-[0.04em] text-[#a5bdd6] whitespace-nowrap">
              CF Radar
            </span>
          </div>
          <span
            className="text-deck-value font-bold tracking-[0.06em]"
            style={{ color: cfStatus.text }}
          >
            {cfStatus.label}
          </span>
        </div>
      </div>

      {/* Row 3: Global Table Scale */}
      <div className="grid grid-cols-3 divide-x divide-[rgba(140,188,236,0.16)] pt-[0.38rem] border-t hud-divider text-deck-value">
        <div className="flex items-baseline justify-center gap-[0.24rem] px-[0.2rem]">
          <span className="text-[#eef5fd] font-semibold">{formatShortNumber(asnCount)}</span>
          <span className="text-[#a5bdd6] text-deck-label font-semibold uppercase">ASNs</span>
        </div>
        <div className="flex items-baseline justify-center gap-[0.24rem] px-[0.2rem]">
          <span className="text-[#eef5fd] font-semibold">
            {formatShortNumber(ipv4PrefixCount)}
          </span>
          <span className="text-[#a5bdd6] text-deck-label font-semibold uppercase">IPv4</span>
        </div>
        <div className="flex items-baseline justify-center gap-[0.24rem] px-[0.2rem]">
          <span className="text-[#eef5fd] font-semibold">
            {formatShortNumber(ipv6PrefixCount)}
          </span>
          <span className="text-[#a5bdd6] text-deck-label font-semibold uppercase">IPv6</span>
        </div>
      </div>
    </div>
  );
}

function StateBreakdownColumn({
  rows,
  maxRate,
}: {
  rows: ClassificationSummaryRow[];
  maxRate: number;
}) {
  return (
    <div className="flex flex-col leading-tight">
      <div className="grid grid-cols-[1.1rem_minmax(0,1fr)_3.3rem_3.15rem_3.3rem_3.3rem] items-baseline gap-x-[0.2rem] font-mono-num text-deck-label font-semibold text-[#8ea8c4] uppercase pb-[0.14rem] mb-[0.1rem] border-b hud-divider">
        <span />
        <span>Type</span>
        <span className="text-right">MSG/s</span>
        <span className="text-right">ASNs</span>
        <span className="text-right">IPv4</span>
        <span className="text-right">IPv6</span>
      </div>

      <div className="flex flex-col gap-[0.06rem]">
        {rows.map((row) => {
          const active = row.rate > 0 || row.ipv4Count > 0n || row.ipv6PrefixCount > 0;
          const barPct = active
            ? Math.max(5, Math.min(100, (Math.log10(row.rate + 1) / Math.log10(maxRate + 1)) * 100))
            : 0;
          return (
            <div
              key={row.type}
              className="relative grid grid-cols-[1.1rem_minmax(0,1fr)_3.3rem_3.15rem_3.3rem_3.3rem] items-center gap-x-[0.2rem] py-[0.08rem] rounded-[0.18rem]"
              style={{ opacity: active ? 1 : 0.42 }}
            >
              {barPct > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-[0.18rem] pointer-events-none transition-[width] duration-700"
                  style={{
                    width: `${barPct}%`,
                    background: `linear-gradient(90deg, ${row.uiHex}22 0%, ${row.uiHex}06 100%)`,
                  }}
                />
              )}
              <div className="relative z-10 flex items-center justify-center">
                <ShapeGlyph shape={row.shape} color={row.uiHex} active={active} />
              </div>
              <span
                className="relative z-10 font-semibold text-deck-body truncate"
                style={{ color: active ? row.uiHex : '#9cb4cd' }}
              >
                {row.name}
              </span>
              <span
                className="relative z-10 font-mono-num text-deck-value text-right font-bold"
                style={{ color: active ? '#f7fafe' : '#859db6' }}
              >
                {formatRate(row.rate)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#d0e1f2]">
                {formatShortNumber(row.asnCount)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#eef5fd]">
                {formatShortNumber(row.ipv4PrefixCount)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#d0e1f2]">
                {formatShortNumber(row.ipv6PrefixCount)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RpkiColumnMeter({
  protocol,
  valid,
  invalid,
  notFound,
  withDivider = false,
}: {
  protocol: string;
  valid: bigint;
  invalid: bigint;
  notFound: bigint;
  withDivider?: boolean;
}) {
  const total = Number(valid + invalid + notFound);
  if (total <= 0) return null;

  const validPct = (Number(valid) / total) * 100;
  const invalidPct = (Number(invalid) / total) * 100;
  const unknownPct = (Number(notFound) / total) * 100;

  return (
    <div
      className={`flex flex-col justify-center gap-[0.46rem] min-w-0 ${
        withDivider ? 'border-r border-[#93c5fd]/14 pr-[1.6rem]' : ''
      }`}
    >
      <div className="flex items-baseline gap-[0.55rem] font-mono-num">
        <span className="text-deck-emphasis font-bold tracking-[0.05em] text-[#f4f8fd]">
          {protocol}
        </span>
        <span className="text-deck-detail text-[#8ea8c4]">
          {formatShortNumber(valid + invalid + notFound)} total prefixes
        </span>
      </div>

      <div className="h-[0.54rem] w-full rounded-full bg-[#091322] flex gap-[0.12rem] overflow-hidden">
        {validPct > 0.2 && (
          <div
            className="h-full rounded-l-full transition-[width] duration-700"
            style={{
              width: `${validPct}%`,
              background: 'linear-gradient(90deg, #00cc84 0%, #19f7a8 100%)',
              boxShadow: '0 0 8px rgba(0, 245, 160, 0.35)',
            }}
          />
        )}
        {invalidPct > 0.1 && (
          <div
            className="h-full transition-[width] duration-700"
            style={{
              width: `${Math.max(invalidPct, 1.4)}%`,
              background: 'linear-gradient(90deg, #e02454 0%, #ff5c7c 100%)',
              boxShadow: '0 0 8px rgba(255, 76, 114, 0.45)',
            }}
          />
        )}
        {unknownPct > 0.2 && (
          <div
            className="h-full rounded-r-full transition-[width] duration-700"
            style={{
              width: `${unknownPct}%`,
              background: 'linear-gradient(90deg, #4b5e76 0%, #6c829b 100%)',
            }}
          />
        )}
      </div>

      <div className="grid grid-cols-3 gap-[0.5rem] pt-[0.06rem]">
        <div className="flex flex-col items-start gap-[0.08rem]">
          <span className="inline-flex items-center gap-[0.3rem] font-mono-num text-deck-label uppercase tracking-[0.05em] text-[#8ea8c4]">
            <span className="w-[0.36rem] h-[0.36rem] rounded-full bg-[#19f7a8]" />
            Valid
          </span>
          <span className="font-mono-num text-deck-emphasis font-bold text-[#19f7a8] leading-none">
            {validPct.toFixed(1)}%
          </span>
        </div>

        <div className="flex flex-col items-center gap-[0.08rem]">
          <span className="inline-flex items-center gap-[0.3rem] font-mono-num text-deck-label uppercase tracking-[0.05em] text-[#8ea8c4]">
            <span className="w-[0.36rem] h-[0.36rem] rounded-full bg-[#ff5c7c]" />
            Invalid
          </span>
          <span className="font-mono-num text-deck-emphasis font-bold text-[#ff5c7c] leading-none">
            {invalidPct.toFixed(1)}%
          </span>
        </div>

        <div className="flex flex-col items-end gap-[0.08rem]">
          <span className="inline-flex items-center gap-[0.3rem] font-mono-num text-deck-label uppercase tracking-[0.05em] text-[#8ea8c4]">
            <span className="w-[0.36rem] h-[0.36rem] rounded-full bg-[#6c829b]" />
            Unsigned
          </span>
          <span className="font-mono-num text-deck-emphasis font-bold text-[#c6d8ea] leading-none">
            {unknownPct.toFixed(1)}%
          </span>
        </div>
      </div>
    </div>
  );
}

type DisruptionEntry =
  | { kind: 'cf'; item: CloudflareOutageItem }
  | { kind: 'bgp'; item: CriticalAnomalyItem };

const ALERTS_PER_PAGE = 3;

function ActiveDisruptionColumns({
  entries,
  nowMs,
}: {
  entries: DisruptionEntry[];
  nowMs: number;
}) {
  return (
    <div className="grid grid-cols-3 items-center h-full">
      {entries.map((entry, idx) => {
        const dividerClass =
          idx < entries.length - 1 ? 'border-r border-[rgba(140,188,236,0.16)]' : '';
        if (entry.kind === 'cf') {
          const item = entry.item;
          const uniqueLocNames = Array.from(new Set(item.locations.map(countryNameFromCode)));
          const resolvedCountryName = item.country ? countryNameFromCode(item.country) : '';
          const locText =
            item.city && resolvedCountryName
              ? `${item.city}, ${resolvedCountryName}`
              : uniqueLocNames.length > 0
                ? uniqueLocNames.length <= 3
                  ? uniqueLocNames.join(', ')
                  : `${uniqueLocNames.slice(0, 3).join(', ')} +${uniqueLocNames.length - 3}`
                : resolvedCountryName || item.scope || 'Global';
          const asnText =
            item.asns.length > 0
              ? item.asName
                ? `AS${item.asns[0]} ${item.asName}`
                : `AS${item.asns[0]}`
              : '';
          const elapsed = formatElapsed(item.startDate, nowMs);

          return (
            <div
              key={item.id}
              className={`px-[0.7rem] first:pl-0 last:pr-0 py-[0.1rem] flex flex-col justify-center gap-[0.2rem] min-w-0 ${dividerClass}`}
            >
              <div className="flex items-center justify-between gap-[0.4rem]">
                <div className="flex items-center gap-[0.36rem] shrink-0">
                  <span
                    className="inline-block w-[0.42rem] h-[0.42rem] rounded-full shrink-0"
                    style={{ backgroundColor: '#ff2424', boxShadow: '0 0 8px #ff2424' }}
                  />
                  <span className="font-mono-num text-deck-detail font-bold tracking-[0.05em] text-[#ff4d4d] whitespace-nowrap">
                    {formatOutageCause(item.outageCause)}
                  </span>
                </div>
                {elapsed && (
                  <span className="font-mono-num text-deck-detail text-[#9eb6cf] shrink-0">
                    {elapsed}
                  </span>
                )}
              </div>

              <div className="text-deck-body leading-[1.2] font-semibold text-[#f4f8fd] break-words">
                {locText}
                {item.scope && item.scope.toLowerCase() !== locText.toLowerCase() ? (
                  <span className="text-[#b6cae0] font-normal"> · {item.scope}</span>
                ) : null}
              </div>

              {asnText && (
                <div className="font-mono-num text-deck-value leading-[1.2] font-medium text-[#c2d5e8] break-words">
                  {asnText}
                </div>
              )}

              {item.description && (
                <div className="text-deck-value text-[#9eb6cf] line-clamp-2 leading-[1.24]">
                  {item.description}
                </div>
              )}
            </div>
          );
        }

        const item = entry.item;
        const hasCompactImpact = !item.impactLine.includes('·') && item.impactLine.length <= 16;

        return (
          <div
            key={item.id}
            className={`px-[0.7rem] first:pl-0 last:pr-0 py-[0.1rem] flex flex-col justify-center gap-[0.18rem] min-w-0 ${dividerClass}`}
          >
            <div className="flex items-center justify-between gap-[0.4rem] min-w-0">
              <div className="flex items-center gap-[0.36rem] shrink-0">
                <span
                  className="inline-block w-[0.42rem] h-[0.42rem] rounded-full shrink-0"
                  style={{
                    backgroundColor: '#ffa033',
                    boxShadow: '0 0 8px rgba(255, 160, 51, 0.7)',
                  }}
                />
                <span className="font-mono-num text-deck-detail font-bold tracking-[0.05em] text-[#ffc56b] whitespace-nowrap">
                  {item.typeLabel}
                </span>
              </div>
              {hasCompactImpact && (
                <span className="font-mono-num text-deck-detail font-medium text-[#c2d5e8] whitespace-nowrap shrink-0">
                  {item.impactLine}
                </span>
              )}
            </div>

            <div className="text-deck-body leading-[1.2] font-semibold text-[#f4f8fd] break-words">
              {item.detailValue}
            </div>

            {item.locationSummary && (
              <div className="text-deck-value leading-[1.2] text-[#b4c9df] break-words">
                {item.locationSummary}
              </div>
            )}

            {!hasCompactImpact && (
              <div className="font-mono-num text-deck-value font-medium text-[#c2d5e8] leading-[1.22] break-words">
                {item.impactLine}
              </div>
            )}

            {item.secondaryValue && (
              <div className="text-deck-value leading-[1.2] text-[#b4c9df] break-words">
                <span className="text-[#86a0bc]">{item.secondaryLabel}: </span>
                {item.secondaryValue}
              </div>
            )}

            {item.prefixesSummary && (
              <div className="font-mono-num text-deck-detail leading-[1.2] text-[#8ea8c4] break-words">
                {item.prefixesSummary}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface QueueItem {
  uid: number;
  slide: SlideId;
  page?: number;
}

type TransitionPhase = 'idle' | 'morphing' | 'shifting';

const QUEUE_VISIBLE_COUNT = 6; // 1 active pill + 5 upcoming dots

function isPaginatedSlide(slide: SlideId): boolean {
  return slide === 'disruptions' || slide === 'warnings';
}

function pageCountFor(
  slide: SlideId,
  disruptionPages: number,
  warningPages: number,
): number {
  if (slide === 'disruptions') return disruptionPages;
  if (slide === 'warnings') return warningPages;
  return 1;
}

function pickDefaultSlide(available: Set<SlideId>): SlideId {
  if (available.has('disruptions')) return 'disruptions';
  for (const id of WEIGHTED_PLAYLIST) {
    if (available.has(id)) return id;
  }
  const first = available.values().next();
  return first.done ? 'states' : first.value;
}

interface QueueState {
  items: QueueItem[];
  cursor: number;
  pendingPages: { slide: SlideId; page: number }[];
  nextUid: number;
  prevDisruptionPages: number;
  prevWarningPages: number;
  prevLiveReady: boolean;
  prevCoreCount: number;
}

function pullNextSlidePure(
  cursor: number,
  pendingPages: { slide: SlideId; page: number }[],
  available: Set<SlideId>,
  disruptionPages: number,
  warningPages: number,
  avoidImmediate?: { slide: SlideId; page?: number },
): {
  next: { slide: SlideId; page?: number };
  cursor: number;
  pendingPages: { slide: SlideId; page: number }[];
} {
  const nextPending = [...pendingPages];
  let nextCursor = cursor;

  // Drain any remaining pages from a multi-page disruptions or warnings block first
  while (nextPending.length > 0) {
    const next = nextPending.shift()!;
    const maxPages = pageCountFor(next.slide, disruptionPages, warningPages);
    if (available.has(next.slide) && next.page < maxPages) {
      return { next, cursor: nextCursor, pendingPages: nextPending };
    }
  }

  if (available.size <= 1) {
    const only = pickDefaultSlide(available);
    const next = isPaginatedSlide(only) ? { slide: only, page: 0 } : { slide: only };
    return { next, cursor: nextCursor, pendingPages: nextPending };
  }

  for (let tries = 0; tries < WEIGHTED_PLAYLIST.length * 2; tries++) {
    const candidate = WEIGHTED_PLAYLIST[nextCursor % WEIGHTED_PLAYLIST.length];
    nextCursor = (nextCursor + 1) % WEIGHTED_PLAYLIST.length;
    if (!available.has(candidate)) continue;
    if (candidate === avoidImmediate?.slide) continue;
    if (isPaginatedSlide(candidate)) {
      const count = pageCountFor(candidate, disruptionPages, warningPages);
      if (count > 0) {
        for (let p = 1; p < count; p++) {
          nextPending.push({ slide: candidate, page: p });
        }
        return {
          next: { slide: candidate, page: 0 },
          cursor: nextCursor,
          pendingPages: nextPending,
        };
      }
      continue;
    }
    return { next: { slide: candidate }, cursor: nextCursor, pendingPages: nextPending };
  }

  for (const id of available) {
    if (id !== avoidImmediate?.slide) {
      const next = isPaginatedSlide(id) ? { slide: id, page: 0 } : { slide: id };
      return { next, cursor: nextCursor, pendingPages: nextPending };
    }
  }
  const fallback = pickDefaultSlide(available);
  const next = isPaginatedSlide(fallback) ? { slide: fallback, page: 0 } : { slide: fallback };
  return { next, cursor: nextCursor, pendingPages: nextPending };
}

function spliceGrownPages(
  items: QueueItem[],
  slide: SlideId,
  pageCount: number,
  prevPageCount: number,
  allocItem: (slide: SlideId, page?: number) => QueueItem,
): QueueItem[] {
  if (pageCount <= prevPageCount || pageCount <= 0) return items;

  const firstIdx = items.findIndex((item) => item.slide === slide);
  if (firstIdx !== -1) {
    // Expand the first contiguous block of this paginated slide in-place with any new pages
    let blockEnd = firstIdx;
    const presentPages = new Set<number>([items[firstIdx].page ?? 0]);
    while (blockEnd + 1 < items.length && items[blockEnd + 1].slide === slide) {
      blockEnd++;
      presentPages.add(items[blockEnd].page ?? 0);
    }
    const maxPresent = Math.max(...presentPages);
    const additions: QueueItem[] = [];
    for (let p = maxPresent + 1; p < pageCount; p++) {
      if (!presentPages.has(p)) {
        additions.push(allocItem(slide, p));
      }
    }
    if (additions.length === 0) return items;
    const copy = [...items];
    copy.splice(blockEnd + 1, 0, ...additions);
    return copy;
  }

  // Brand-new alert category went from 0 -> >0 on an already-populated queue: queue it right after head
  if (prevPageCount === 0 && items.length > 1) {
    const additions: QueueItem[] = [];
    for (let p = 0; p < pageCount; p++) {
      additions.push(allocItem(slide, p));
    }
    const copy = [...items];
    copy.splice(1, 0, ...additions);
    return copy;
  }

  return items;
}

function hasRpkiData(rpki: RpkiSnapshot): boolean {
  return (
    rpki.validIpv4 + rpki.invalidIpv4 + rpki.notFoundIpv4 > 0n ||
    rpki.validIpv6 + rpki.invalidIpv6 + rpki.notFoundIpv6 > 0n
  );
}

export function BroadcastDeck({
  telemetry,
  advanceSignal = 0,
  resumeSignal = 0,
  activeMapLens = 'live',
  onActiveSlideChange,
}: BroadcastDeckProps) {
  const {
    connectionState,
    rows,
    loadingHistorical,
    anomalies,
    cloudflareOutages,
    flappiestNetworks,
    flappingNetworkCount,
    volatileCountries,
    countryNetworkStats,
    ipv4PrefixCount,
    ipv6PrefixCount,
    regionalBackbone,
    upstreamTransits,
    maxPrependedPath,
    largestOrgName,
    largestOrgIpv4Count,
    rpki,
    lastAnomalyAddedAtMs,
    flappiestChangedAtMs,
  } = telemetry;

  const activeCloudflare = useMemo(
    () => cloudflareOutages.filter((o) => o.ongoing),
    [cloudflareOutages],
  );
  const activeBgpAnomalies = useMemo(
    () => anomalies.filter((a) => !a.resolved),
    [anomalies],
  );

  const activeCloudflareEntries = useMemo<DisruptionEntry[]>(
    () => activeCloudflare.map((item) => ({ kind: 'cf' as const, item })),
    [activeCloudflare],
  );
  const activeBgpEntries = useMemo<DisruptionEntry[]>(
    () => activeBgpAnomalies.map((item) => ({ kind: 'bgp' as const, item })),
    [activeBgpAnomalies],
  );

  const disruptionPageCount = Math.ceil(activeCloudflareEntries.length / ALERTS_PER_PAGE);
  const warningPageCount = Math.ceil(activeBgpEntries.length / ALERTS_PER_PAGE);
  const hasStateData = rows.some(
    (r) => r.rate > 0 || r.asnCount > 0 || r.ipv4PrefixCount > 0 || r.ipv6PrefixCount > 0,
  );
  const hasStatesReady =
    !loadingHistorical &&
    (connectionState === 'demo' || (connectionState !== 'connecting' && hasStateData));
  const hasDisruptions = disruptionPageCount > 0;
  const hasWarnings = warningPageCount > 0;
  const hasCountries = volatileCountries.length > 0;
  const topCountries = useMemo(
    () => volatilityLeaders(volatileCountries).slice(0, 4),
    [volatileCountries],
  );
  const hasRpki = hasRpkiData(rpki);
  const topIpv6Countries = useMemo(() => {
    return countryNetworkStats
      .filter((c) => c.ipv4Prefixes + c.ipv6Prefixes >= 100 && c.ipv6Prefixes > 0)
      .map((c) => {
        const total = c.ipv4Prefixes + c.ipv6Prefixes;
        return {
          countryCode: c.countryCode,
          ipv6Prefixes: c.ipv6Prefixes,
          totalPrefixes: total,
          sharePct: (c.ipv6Prefixes / total) * 100,
        };
      })
      .sort((a, b) => b.sharePct - a.sharePct || b.ipv6Prefixes - a.ipv6Prefixes)
      .slice(0, 4);
  }, [countryNetworkStats]);
  const hasIpv6 = topIpv6Countries.length > 0 && ipv4PrefixCount + ipv6PrefixCount > 0;
  const hasBackbone =
    regionalBackbone.length > 0 ||
    upstreamTransits.length > 0 ||
    maxPrependedPath !== null ||
    (largestOrgName.length > 0 && largestOrgIpv4Count > 0n);

  const [pinnedSlide, setPinnedSlide] = useState<SlideId | null>(() => readPinnedSlide());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mitigations = useMemo(
    () => telemetry.mitigations.filter((m) => Number(m.expiresAt) * 1000 > nowMs),
    [telemetry.mitigations, nowMs],
  );
  const catalog = telemetry.vulnerabilityCatalog;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const yesterday = new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
  // Expire entries even if the viewer stays disconnected across UTC midnight.
  const vulnerabilities = useMemo(
    () => catalog?.vulnerabilities.filter((v) => v.dateAdded === today || v.dateAdded === yesterday) ?? [],
    [catalog, today, yesterday],
  );
  const hasVulnerabilities = vulnerabilities.length > 0;
  const hasMitigations = mitigations.length > 0;
  // The collector's distinct total is valid only for the complete snapshot.
  const mitigationPrefixCount = !hasMitigations
    ? 0
    : mitigations.length === telemetry.mitigations.length
      ? telemetry.mitigationPrefixCount
      : undefined;
  const hasFlappiest =
    flappiestNetworks.length > 0 ||
    (flappingNetworkCount ?? 0) > 0 ||
    (pinnedSlide === 'flappiest' && flappingNetworkCount === 0);

  const availableSet = useMemo(() => {
    const s = new Set<SlideId>();
    if (hasStatesReady) s.add('states');
    // Alerts now live permanently as outskirt cards on the map; only include alert slides if explicitly URL-pinned
    if (pinnedSlide === 'disruptions' && hasDisruptions) s.add('disruptions');
    if (pinnedSlide === 'warnings' && hasWarnings) s.add('warnings');
    if (hasFlappiest) s.add('flappiest');
    if (hasMitigations || pinnedSlide === 'ddos') s.add('ddos');
    if (hasVulnerabilities || pinnedSlide === 'vulnerabilities') s.add('vulnerabilities');
    if (hasCountries) s.add('countries');
    if (hasRpki) s.add('rpki');
    if (hasIpv6) s.add('ipv6');
    if (hasBackbone) s.add('backbone');
    // Keep states as a single fallback placeholder only when no other slide has data yet
    if (s.size === 0) s.add('states');
    return s;
  }, [
    pinnedSlide,
    hasStatesReady,
    hasDisruptions,
    hasWarnings,
    hasFlappiest,
    hasMitigations,
    hasVulnerabilities,
    hasCountries,
    hasRpki,
    hasIpv6,
    hasBackbone,
  ]);

  const coreAvailableCount = useMemo(
    () => CORE_CYCLE.reduce((count, id) => count + (availableSet.has(id) ? 1 : 0), 0),
    [availableSet],
  );

  const availableSetRef = useRef(availableSet);
  availableSetRef.current = availableSet;
  const disruptionPageCountRef = useRef(disruptionPageCount);
  disruptionPageCountRef.current = disruptionPageCount;
  const warningPageCountRef = useRef(warningPageCount);
  warningPageCountRef.current = warningPageCount;
  const coreAvailableCountRef = useRef(coreAvailableCount);
  coreAvailableCountRef.current = coreAvailableCount;
  const prevLiveForTransitionRef = useRef(hasStatesReady);

  const [manualMode, setManualMode] = useState(false);
  const lastHandledWarningRef = useRef(0);
  const lastManualAdvanceAtRef = useRef(0);
  const lastResumeSignalRef = useRef(resumeSignal);
  const phaseTimersRef = useRef<number[]>([]);

  const [queueState, setQueueState] = useState<QueueState>(() => {
    let nextUid = 1;
    const alloc = (slide: SlideId, page?: number): QueueItem =>
      page !== undefined ? { uid: nextUid++, slide, page } : { uid: nextUid++, slide };

    const firstSlide = pinnedSlide ?? pickDefaultSlide(availableSet);
    const firstItem = alloc(firstSlide, isPaginatedSlide(firstSlide) ? 0 : undefined);
    const items: QueueItem[] = [firstItem];
    let pendingPages: { slide: SlideId; page: number }[] = [];
    if (isPaginatedSlide(firstSlide)) {
      const count = pageCountFor(firstSlide, disruptionPageCount, warningPageCount);
      for (let p = 1; p < count; p++) {
        pendingPages.push({ slide: firstSlide, page: p });
      }
    }
    let cursor = 1;
    const hasMultipleSlots =
      availableSet.size > 1 || disruptionPageCount > 1 || warningPageCount > 1;
    const initialQueueCap =
      coreAvailableCount === 0
        ? Math.min(QUEUE_VISIBLE_COUNT, availableSet.size)
        : QUEUE_VISIBLE_COUNT;
    if (hasMultipleSlots) {
      let prev: { slide: SlideId; page?: number } = firstItem;
      for (let i = 1; i < initialQueueCap; i++) {
        const pulled = pullNextSlidePure(
          cursor,
          pendingPages,
          availableSet,
          disruptionPageCount,
          warningPageCount,
          prev,
        );
        cursor = pulled.cursor;
        pendingPages = pulled.pendingPages;
        items.push(alloc(pulled.next.slide, pulled.next.page));
        prev = pulled.next;
      }
    }
    return {
      items,
      cursor,
      pendingPages,
      nextUid,
      prevDisruptionPages: disruptionPageCount,
      prevWarningPages: warningPageCount,
      prevLiveReady: hasStatesReady,
      prevCoreCount: coreAvailableCount,
    };
  });
  const queue = queueState.items;

  const [phase, setPhase] = useState<TransitionPhase>('idle');
  const phaseRef = useRef<TransitionPhase>('idle');
  phaseRef.current = phase;
  const [contentFading, setContentFading] = useState(false);
  const [slideEpoch, setSlideEpoch] = useState(0);
  const lastAdvanceSignalRef = useRef(advanceSignal);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Clear transition timers on unmount
  useEffect(() => {
    return () => {
      for (const id of phaseTimersRef.current) window.clearTimeout(id);
      phaseTimersRef.current = [];
    };
  }, []);

  // Keep upcoming schedule queue dynamically synced when alerts/warnings/pages change or data warms up
  useEffect(() => {
    if (phase !== 'idle') return;
    setQueueState((prev) => {
      let nextUid = prev.nextUid;
      const alloc = (slide: SlideId, page?: number): QueueItem =>
        page !== undefined ? { uid: nextUid++, slide, page } : { uid: nextUid++, slide };

      const current = prev.items[0];
      const currentMaxPages = current
        ? pageCountFor(current.slide, disruptionPageCount, warningPageCount)
        : 0;
      const currentValid =
        current &&
        availableSet.has(current.slide) &&
        (!isPaginatedSlide(current.slide) || (current.page ?? 0) < currentMaxPages);
      const head: QueueItem =
        pinnedSlide && availableSet.has(pinnedSlide)
          ? current?.slide === pinnedSlide
            ? current
            : alloc(pinnedSlide, isPaginatedSlide(pinnedSlide) ? 0 : undefined)
          : currentValid
            ? current
            : (() => {
                const nextDefault = pickDefaultSlide(availableSet);
                return alloc(nextDefault, isPaginatedSlide(nextDefault) ? 0 : undefined);
              })();

      if (manualMode) {
        const uniqueAvail = UNIQUE_SLIDE_ORDER.filter((id) => availableSet.has(id));
        const activeId = availableSet.has(head.slide) ? head.slide : (uniqueAvail[0] ?? 'states');
        const startIdx = Math.max(0, uniqueAvail.indexOf(activeId));
        const ordered: QueueItem[] = [];
        for (let i = 0; i < uniqueAvail.length; i++) {
          const slide = uniqueAvail[(startIdx + i) % uniqueAvail.length];
          const existing = prev.items.find((it) => it.slide === slide);
          ordered.push(existing ?? alloc(slide, isPaginatedSlide(slide) ? 0 : undefined));
        }
        const same =
          ordered.length === prev.items.length &&
          ordered.every((it, idx) => it.uid === prev.items[idx]?.uid);
        if (
          same &&
          prev.prevDisruptionPages === disruptionPageCount &&
          prev.prevWarningPages === warningPageCount &&
          prev.prevLiveReady === hasStatesReady &&
          prev.prevCoreCount === coreAvailableCount
        ) {
          return prev;
        }
        return {
          ...prev,
          items: ordered,
          nextUid,
          prevDisruptionPages: disruptionPageCount,
          prevWarningPages: warningPageCount,
          prevLiveReady: hasStatesReady,
          prevCoreCount: coreAvailableCount,
        };
      }

      if (availableSet.size <= 1 && disruptionPageCount <= 1 && warningPageCount <= 1) {
        if (
          prev.items.length === 1 &&
          prev.items[0].uid === head.uid &&
          prev.prevDisruptionPages === disruptionPageCount &&
          prev.prevWarningPages === warningPageCount &&
          prev.prevLiveReady === hasStatesReady &&
          prev.prevCoreCount === coreAvailableCount
        ) {
          return prev;
        }
        return {
          ...prev,
          items: [head],
          nextUid,
          prevDisruptionPages: disruptionPageCount,
          prevWarningPages: warningPageCount,
          prevLiveReady: hasStatesReady,
          prevCoreCount: coreAvailableCount,
        };
      }

      // When historical sync finishes (goes live) or core live slides first appear after
      // structural-only warmup (rpki/backbone), flush the stale warmup queue and reset to CORE_CYCLE.
      const justWentLive = !prev.prevLiveReady && hasStatesReady;
      const coreJustAppeared = prev.prevCoreCount === 0 && coreAvailableCount > 0;
      const resetSchedule = (justWentLive || coreJustAppeared) && !pinnedSlide;

      // Prune stale slides and out-of-range disruption/warning pages without disturbing valid upcoming dots
      const existingUpcoming = resetSchedule
        ? []
        : prev.items.slice(1).filter((item) => {
            if (!availableSet.has(item.slide)) return false;
            if (
              isPaginatedSlide(item.slide) &&
              (item.page ?? 0) >= pageCountFor(item.slide, disruptionPageCount, warningPageCount)
            ) {
              return false;
            }
            return true;
          });

      let nextItems: QueueItem[] = [head];
      // A new signal may expire before the next full playlist rotation.
      if (
        !pinnedSlide &&
        availableSet.has('ddos') &&
        head.slide !== 'ddos' &&
        !prev.items.some((item) => item.slide === 'ddos')
      ) {
        nextItems.push(alloc('ddos'));
      }
      let prevEntry: { slide: SlideId; page?: number } = nextItems[nextItems.length - 1];
      for (const item of existingUpcoming) {
        if (item.slide === prevEntry.slide && !isPaginatedSlide(item.slide)) continue;
        if (
          isPaginatedSlide(item.slide) &&
          item.slide === prevEntry.slide &&
          (item.page ?? 0) === (prevEntry.page ?? 0)
        ) {
          continue;
        }
        nextItems.push(item);
        prevEntry = item;
      }

      if (!resetSchedule) {
        // If alert or warning page counts grew, splice the new pages in-place rather than wiping upcoming slides
        nextItems = spliceGrownPages(
          nextItems,
          'disruptions',
          disruptionPageCount,
          prev.prevDisruptionPages,
          alloc,
        );
        nextItems = spliceGrownPages(
          nextItems,
          'warnings',
          warningPageCount,
          prev.prevWarningPages,
          alloc,
        );
      }

      let cursor = resetSchedule ? 0 : prev.cursor;
      let pendingPages = resetSchedule ? [] : prev.pendingPages;
      prevEntry = nextItems[nextItems.length - 1];

      // During structural-only warmup (before any core live slide is ready), avoid repeating 2 dots 3x
      const targetQueueLen =
        coreAvailableCount === 0
          ? Math.min(QUEUE_VISIBLE_COUNT, availableSet.size)
          : QUEUE_VISIBLE_COUNT;

      while (nextItems.length < targetQueueLen) {
        const pulled = pullNextSlidePure(
          cursor,
          pendingPages,
          availableSet,
          disruptionPageCount,
          warningPageCount,
          prevEntry,
        );
        cursor = pulled.cursor;
        pendingPages = pulled.pendingPages;
        nextItems.push(alloc(pulled.next.slide, pulled.next.page));
        prevEntry = pulled.next;
      }

      const itemsUnchanged =
        nextItems.length === prev.items.length &&
        nextItems.every(
          (item, idx) => item.uid === prev.items[idx]?.uid && item.page === prev.items[idx]?.page,
        );
      if (
        itemsUnchanged &&
        cursor === prev.cursor &&
        pendingPages === prev.pendingPages &&
        prev.prevDisruptionPages === disruptionPageCount &&
        prev.prevWarningPages === warningPageCount &&
        prev.prevLiveReady === hasStatesReady &&
        prev.prevCoreCount === coreAvailableCount
      ) {
        return prev;
      }
      return {
        items: nextItems,
        cursor,
        pendingPages,
        nextUid,
        prevDisruptionPages: disruptionPageCount,
        prevWarningPages: warningPageCount,
        prevLiveReady: hasStatesReady,
        prevCoreCount: coreAvailableCount,
      };
    });
  }, [
    availableSet,
    coreAvailableCount,
    disruptionPageCount,
    hasStatesReady,
    warningPageCount,
    phase,
    pinnedSlide,
    manualMode,
  ]);

  const startTransition = useCallback((forceNextSlide?: SlideId) => {
    if (
      availableSetRef.current.size <= 1 &&
      disruptionPageCountRef.current <= 1 &&
      warningPageCountRef.current <= 1
    ) {
      return;
    }
    for (const id of phaseTimersRef.current) window.clearTimeout(id);
    phaseTimersRef.current = [];

    // Phase A (morphing): old pill shrinks to circle, next dot grows to pill, entering dot queued on right at width 0
    const wasMidTransition = phaseRef.current !== 'idle';
    setQueueState((prev) => {
      const base = wasMidTransition && prev.items.length > 1 ? prev.items.slice(1) : prev.items;
      if (base.length < 2) return prev;

      let nextUid = prev.nextUid;
      const alloc = (slide: SlideId, page?: number): QueueItem =>
        page !== undefined ? { uid: nextUid++, slide, page } : { uid: nextUid++, slide };

      const nextItems = [...base];
      if (forceNextSlide && isPaginatedSlide(forceNextSlide)) {
        const count = pageCountFor(
          forceNextSlide,
          disruptionPageCountRef.current,
          warningPageCountRef.current,
        );
        if (count > 0 && nextItems[1].slide !== forceNextSlide) {
          const pagesToInsert: QueueItem[] = [];
          for (let p = 0; p < count; p++) {
            pagesToInsert.push(alloc(forceNextSlide, p));
          }
          nextItems.splice(1, 0, ...pagesToInsert);
        }
      } else if (forceNextSlide && nextItems[1].slide !== forceNextSlide) {
        nextItems.splice(1, 0, alloc(forceNextSlide));
      }

      let cursor = prev.cursor;
      let pendingPages = prev.pendingPages;
      const targetLen =
        coreAvailableCountRef.current === 0
          ? Math.min(QUEUE_VISIBLE_COUNT, availableSetRef.current.size) + 1
          : QUEUE_VISIBLE_COUNT + 1;
      while (nextItems.length < targetLen) {
        const tail = nextItems[nextItems.length - 1];
        const pulled = pullNextSlidePure(
          cursor,
          pendingPages,
          availableSetRef.current,
          disruptionPageCountRef.current,
          warningPageCountRef.current,
          tail,
        );
        cursor = pulled.cursor;
        pendingPages = pulled.pendingPages;
        nextItems.push(alloc(pulled.next.slide, pulled.next.page));
      }

      return {
        ...prev,
        items: nextItems,
        cursor,
        pendingPages,
        nextUid,
      };
    });
    phaseRef.current = 'morphing';
    setPhase('morphing');
    setContentFading(true);

    // Phase B (shifting): swap content + fade back in, collapse old circle on left & expand new dot on right
    const tShift = window.setTimeout(() => {
      phaseRef.current = 'shifting';
      setPhase('shifting');
      setContentFading(false);
    }, 320);

    // Phase C (commit): drop exited item from front and begin filling the new active pill
    const tCommit = window.setTimeout(() => {
      setQueueState((prev) =>
        prev.items.length > 1 ? { ...prev, items: prev.items.slice(1) } : prev,
      );
      phaseRef.current = 'idle';
      setPhase('idle');
      setSlideEpoch((n) => n + 1);
    }, 640);

    phaseTimersRef.current = [tShift, tCommit];
  }, []);

  const visibleQueue =
    phase === 'idle'
      ? queue.slice(0, QUEUE_VISIBLE_COUNT)
      : queue.slice(0, QUEUE_VISIBLE_COUNT + 1);

  // Active slide + page for content display: swaps to visibleQueue[1] at the start of Phase B ('shifting')
  const displayedItem: QueueItem | undefined =
    phase === 'shifting' && visibleQueue[1] ? visibleQueue[1] : visibleQueue[0];
  const displayedSlide: SlideId =
    pinnedSlide && availableSet.has(pinnedSlide)
      ? pinnedSlide
      : (displayedItem?.slide ?? pickDefaultSlide(availableSet));

  useEffect(() => {
    onActiveSlideChange?.(displayedSlide);
  }, [displayedSlide, onActiveSlideChange]);
  const displayedDisruptionPage =
    displayedSlide === 'disruptions'
      ? Math.min(displayedItem?.page ?? 0, Math.max(0, disruptionPageCount - 1))
      : 0;
  const displayedWarningPage =
    displayedSlide === 'warnings'
      ? Math.min(displayedItem?.page ?? 0, Math.max(0, warningPageCount - 1))
      : 0;
  const displayedDisruptionSlice = activeCloudflareEntries.slice(
    displayedDisruptionPage * ALERTS_PER_PAGE,
    (displayedDisruptionPage + 1) * ALERTS_PER_PAGE,
  );
  const displayedWarningSlice = activeBgpEntries.slice(
    displayedWarningPage * ALERTS_PER_PAGE,
    (displayedWarningPage + 1) * ALERTS_PER_PAGE,
  );

  const isDemo = connectionState === 'demo';
  const activeDurationMs = isDemo
    ? Math.max(15_000, Math.round(SLIDE_META[displayedSlide].liveDurationMs * 0.7))
    : SLIDE_META[displayedSlide].liveDurationMs;

  // Manual unique-panel cycling via 'n': disables auto-timer and steps cleanly through every unique slide
  useEffect(() => {
    if (advanceSignal === lastAdvanceSignalRef.current) return;
    lastAdvanceSignalRef.current = advanceSignal;
    lastManualAdvanceAtRef.current = Date.now();
    for (const id of phaseTimersRef.current) window.clearTimeout(id);
    phaseTimersRef.current = [];
    phaseRef.current = 'idle';
    setPhase('idle');
    setContentFading(false);
    setPinnedSlide(null);
    setManualMode(true);

    setQueueState((prev) => {
      const uniqueAvail = UNIQUE_SLIDE_ORDER.filter((id) => availableSetRef.current.has(id));
      if (uniqueAvail.length === 0) return prev;
      const curSlide = prev.items[0]?.slide;
      const curIdx = curSlide ? uniqueAvail.indexOf(curSlide) : -1;
      const nextIdx = (curIdx + 1) % uniqueAvail.length;

      let nextUid = prev.nextUid;
      const alloc = (slide: SlideId, page?: number): QueueItem =>
        page !== undefined ? { uid: nextUid++, slide, page } : { uid: nextUid++, slide };

      const ordered: QueueItem[] = [];
      for (let i = 0; i < uniqueAvail.length; i++) {
        const slide = uniqueAvail[(nextIdx + i) % uniqueAvail.length];
        ordered.push(alloc(slide, isPaginatedSlide(slide) ? 0 : undefined));
      }
      return {
        ...prev,
        items: ordered,
        nextUid,
      };
    });
  }, [advanceSignal]);

  // Optional 'r' hotkey resumes normal automatic rotation
  useEffect(() => {
    if (resumeSignal === lastResumeSignalRef.current) return;
    lastResumeSignalRef.current = resumeSignal;
    setManualMode(false);
    setPinnedSlide(null);
    setQueueState((prev) =>
      prev.items.length > 0 ? { ...prev, items: [prev.items[0]], pendingPages: [] } : prev,
    );
    setSlideEpoch((n) => n + 1);
  }, [resumeSignal]);

  // As soon as the collector finishes historical sync and goes live, smoothly exit any structural
  // warmup slide (RPKI/IPv6/Backbone) right into the live core schedule instead of waiting out its timer.
  useEffect(() => {
    if (phase !== 'idle') return;
    const wentLive = !prevLiveForTransitionRef.current && hasStatesReady;
    prevLiveForTransitionRef.current = hasStatesReady;
    if (!wentLive || pinnedSlide || manualMode) return;
    if (queue[0] && SLOW_SLIDES.has(queue[0].slide)) {
      startTransition(pickDefaultSlide(availableSet));
    }
  }, [hasStatesReady, pinnedSlide, manualMode, phase, queue, availableSet, startTransition]);

  // Track latest anomaly timestamp without hijacking the lower deck (alerts display as live outskirt cards on the map)
  useEffect(() => {
    if (lastAnomalyAddedAtMs > lastHandledWarningRef.current) {
      lastHandledWarningRef.current = lastAnomalyAddedAtMs;
    }
  }, [lastAnomalyAddedAtMs]);

  // Steady-state slide timer: fires right as the active pill's progress fill reaches the end
  useEffect(() => {
    if (pinnedSlide || manualMode || phase !== 'idle' || queue.length <= 1) return;

    const priorityHoldMs = isDemo ? 12_000 : 20_000;
    const timer = window.setTimeout(() => {
      if (
        hasWarnings &&
        queue[0]?.slide === 'warnings' &&
        lastAnomalyAddedAtMs > 0 &&
        Date.now() - lastAnomalyAddedAtMs < priorityHoldMs
      ) {
        setSlideEpoch((n) => n + 1);
        return;
      }
      startTransition();
    }, activeDurationMs);

    return () => window.clearTimeout(timer);
  }, [
    pinnedSlide,
    manualMode,
    phase,
    queue.length,
    activeDurationMs,
    slideEpoch,
    hasWarnings,
    lastAnomalyAddedAtMs,
    isDemo,
    startTransition,
  ]);

  const meta = SLIDE_META[displayedSlide];
  const isFlappyAnimating =
    displayedSlide === 'flappiest' &&
    flappiestChangedAtMs > 0 &&
    nowMs - flappiestChangedAtMs < 3000;

  const flappiestLeader = flappiestNetworks[0];
  const flappiestLeaderStreak =
    flappiestLeader && flappiestLeader.leaderSince > 0n
      ? formatDurationSinceUnix(flappiestLeader.leaderSince, nowMs)
      : '';

  const maxRate = Math.max(1, ...rows.map((r) => r.rate));
  const leftStateRows = rows.filter((r) => LEFT_STATE_TYPES.has(r.type));
  const rightStateRows = rows.filter((r) => !LEFT_STATE_TYPES.has(r.type));

  const maxCountryPct = Math.max(0.05, ...topCountries.map((c) => c.percentage));

  const hasV4Rpki = rpki.validIpv4 + rpki.invalidIpv4 + rpki.notFoundIpv4 > 0n;
  const hasV6Rpki = rpki.validIpv6 + rpki.invalidIpv6 + rpki.notFoundIpv6 > 0n;

  const totalGlobalPrefixes = ipv4PrefixCount + ipv6PrefixCount;
  const globalIpv6Pct =
    totalGlobalPrefixes > 0 ? (ipv6PrefixCount / totalGlobalPrefixes) * 100 : 0;
  const maxIpv6CountryPct = Math.max(10, ...topIpv6Countries.map((c) => c.sharePct));
  const trend = displayedSlide === 'vulnerabilities' && catalog?.weekly?.length ? catalog : null;
  const activeLegend = activeMapLens !== 'live' ? LENS_LEGEND[activeMapLens] : null;

  return (
    <section className="hud-panel rounded-[0.55rem] h-[8.45rem] w-full grid grid-cols-[23.5rem_1fr] overflow-hidden">
      <FeedStatusRail telemetry={telemetry} />

      {/* Right Rotating Stage: Plain-English Context + Wide Live Data */}
      <div className="relative min-w-0 h-full overflow-hidden">
        <div className="grid grid-cols-[21.5rem_1fr] h-full px-[1.1rem] py-[0.36rem] gap-[1.1rem]">
          {/* Context Column */}
          <div className="border-r hud-divider pr-[1.05rem] py-[0.12rem] flex flex-col gap-[0.33rem] min-w-0">
            <div className="flex items-center justify-between gap-[0.5rem]">
              {/* Title fades cleanly on slide swap while dots stay persistently visible */}
              <div
                className="flex items-center gap-[0.48rem] min-w-0 transition-opacity duration-250"
                style={{ opacity: contentFading ? 0 : 1 }}
              >
                <span
                  className="inline-block w-[0.48rem] h-[0.48rem] rounded-full shrink-0"
                  style={{
                    backgroundColor: meta.dot,
                    boxShadow: `0 0 8px ${meta.dot}`,
                  }}
                />
                <h2 className="font-display font-bold tracking-[0.03em] text-deck-title [font-size-adjust:ch-width_0.455] uppercase text-[#f4f8fd] leading-none truncate">
                  {meta.title}
                </h2>
                {displayedSlide === 'states' && loadingHistorical && (
                  <span className="font-mono-num text-deck-label font-semibold tracking-[0.06em] text-[#d6b3ff] shrink-0">
                    SYNCING
                  </span>
                )}
              </div>

              {/* Persistent Schedule & Progress Dots (morph old->dot, dot->pill, then shift left) */}
              {visibleQueue.length > 1 && (
                <div className="flex items-center shrink-0 h-[0.55rem]" aria-hidden="true">
                  {visibleQueue.map((item, idx) => {
                    const color = SLIDE_META[item.slide].dot;
                    const isExiting = phase === 'shifting' && idx === 0;
                    const isEnteringHidden = phase === 'morphing' && idx === visibleQueue.length - 1;
                    const isPill =
                      (phase === 'idle' && idx === 0) ||
                      ((phase === 'morphing' || phase === 'shifting') && idx === 1);
                    const isLastVisible =
                      phase === 'morphing'
                        ? idx === visibleQueue.length - 2
                        : idx === visibleQueue.length - 1;

                    const visualOffset =
                      phase === 'idle' ? idx : Math.max(0, idx - 1);
                    const dotOpacity =
                      isExiting || isEnteringHidden
                        ? 0
                        : isPill
                          ? 1
                          : Math.max(0.4, 0.92 - Math.max(0, visualOffset - 1) * 0.12);

                    const width =
                      isExiting || isEnteringHidden
                        ? '0rem'
                        : isPill
                          ? '1.8rem'
                          : '0.34rem';
                    const marginRight =
                      isExiting || isEnteringHidden || isLastVisible
                        ? '0rem'
                        : isPill
                          ? '0.32rem'
                          : '0.2rem';
                    const scale = isExiting || isEnteringHidden ? 0.35 : 1;

                    // Inner progress fill behavior:
                    // - idle active pill: smooth left-to-right sweep over activeDurationMs
                    // - old shrinking pill (idx 0 during morphing/shifting): solid full color
                    // - new growing pill (idx 1 during morphing/shifting): empty tinted track ready to fill
                    // - upcoming dots: solid full color
                    const isIdleFillingPill =
                      phase === 'idle' && idx === 0 && !pinnedSlide && !manualMode;
                    const isGrowingEmptyPill =
                      (phase === 'morphing' || phase === 'shifting') && idx === 1;

                    return (
                      <span
                        key={item.uid}
                        className="relative block h-[0.34rem] rounded-full overflow-hidden shrink-0"
                        style={{
                          width,
                          marginRight,
                          opacity: dotOpacity,
                          transform: `scale(${scale})`,
                          backgroundColor: isPill ? `${color}30` : color,
                          transition:
                            'width 300ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease, transform 300ms cubic-bezier(0.22, 1, 0.36, 1), background-color 260ms ease',
                        }}
                      >
                        {isIdleFillingPill ? (
                          <span
                            key={`fill-${item.uid}-${slideEpoch}`}
                            className="block h-full w-full origin-left rounded-full animate-pill-progress"
                            style={{
                              backgroundColor: color,
                              boxShadow: `0 0 6px ${color}`,
                              animationDuration: `${activeDurationMs}ms`,
                            }}
                          />
                        ) : isGrowingEmptyPill ? (
                          <span
                            className="block h-full w-full origin-left rounded-full"
                            style={{
                              backgroundColor: color,
                              transform: 'scaleX(0)',
                            }}
                          />
                        ) : (
                          <span
                            className="block h-full w-full rounded-full"
                            style={{
                              backgroundColor: color,
                              boxShadow: isPill ? `0 0 6px ${color}` : undefined,
                            }}
                          />
                        )}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {trend ? (
              <div
                className="min-h-0 flex-1 transition-opacity duration-250"
                style={{ opacity: contentFading ? 0 : 1 }}
              >
                <VulnerabilityTrend weeks={trend.weekly} cached={trend.refreshFailed} />
              </div>
            ) : (
              <p
                className="text-deck-body leading-[1.22] text-[#c2d6ea] transition-opacity duration-250"
                style={{ opacity: contentFading ? 0 : 1 }}
              >
                {displayedSlide === 'flappiest' && flappingNetworkCount !== undefined && (
                  <span className="block mb-[0.2rem] text-deck-body leading-tight font-semibold text-[#ffca7a]">
                    <span className="font-mono-num font-bold">
                      {flappingNetworkCount.toLocaleString('en-US')}
                    </span>
                    {flappingNetworkCount === 1 ? ' network' : ' networks'} flapped in the last 5 min
                  </span>
                )}
                {displayedSlide === 'ddos' && (
                  <span className="block mb-[0.2rem] text-deck-body leading-tight font-bold text-[#e7c7ff]">
                    {mitigations.length.toLocaleString('en-US')} {mitigations.length === 1 ? 'ASN' : 'ASNs'}
                    {mitigationPrefixCount !== undefined &&
                      ` · ${mitigationPrefixCount.toLocaleString('en-US')} ${mitigationPrefixCount === 1 ? 'prefix' : 'prefixes'}`}
                    {' · '}last 5 min
                  </span>
                )}
                {meta.explainer}
                {displayedSlide === 'vulnerabilities' && catalog?.refreshFailed && catalog.updatedAt > 0n && (
                  <span className="text-[#ffca7a]"> · Cached</span>
                )}
              </p>
            )}

            {activeLegend && (
              <div
                className="mt-auto flex items-center gap-[0.45rem] font-mono-num text-deck-label uppercase tracking-[0.04em] text-[#8ea8c4] transition-opacity duration-250"
                style={{ opacity: contentFading ? 0 : 1 }}
              >
                <span className="shrink-0 text-[#a5bdd6]">{activeLegend.label}</span>
                <span className="shrink-0">{activeLegend.lowLabel}</span>
                <span
                  className="h-[0.3rem] flex-1 rounded-full"
                  style={{ background: activeLegend.gradient }}
                />
                <span className="shrink-0 text-[#d5e5f5]">{activeLegend.highLabel}</span>
              </div>
            )}
          </div>

          {/* Wide Data Column */}
          <div
            className="min-w-0 flex flex-col justify-center overflow-hidden transition-opacity duration-250"
            style={{ opacity: contentFading ? 0 : 1 }}
          >
            {displayedSlide === 'disruptions' && (
              <ActiveDisruptionColumns
                entries={displayedDisruptionSlice}
                nowMs={nowMs}
              />
            )}

            {displayedSlide === 'warnings' && (
              <ActiveDisruptionColumns
                entries={displayedWarningSlice}
                nowMs={nowMs}
              />
            )}

            {displayedSlide === 'states' && (
              <div className="grid grid-cols-2 gap-x-[1.35rem] content-center items-start h-full">
                <StateBreakdownColumn rows={leftStateRows} maxRate={maxRate} />
                <StateBreakdownColumn rows={rightStateRows} maxRate={maxRate} />
              </div>
            )}

            {displayedSlide === 'ddos' && (
              <MitigationPanel
                hasMitigations={hasMitigations}
                breakdown={mitigationPrefixCount === undefined ? undefined : telemetry.mitigationBreakdown}
              />
            )}

            {displayedSlide === 'vulnerabilities' && (
              <VulnerabilityPanel
                items={vulnerabilities}
                today={today}
                loading={!catalog?.updatedAt}
                failed={catalog?.refreshFailed ?? false}
              />
            )}

            {displayedSlide === 'flappiest' &&
              (!flappiestLeader ? (
                <p className="text-center text-deck-emphasis text-[#c2d6ea]">
                  {flappingNetworkCount === 0
                    ? 'No confirmed flaps in the last five minutes.'
                    : 'Networks enter the ranking after five confirmed flaps in 24 hours.'}
                </p>
              ) : isFlappyAnimating ? (
                <div className="h-full flex items-center justify-center gap-[0.85rem]">
                  <img
                    src="/assets/flappy.png"
                    alt="New flappiest network leader"
                    className="w-[3.2rem] h-auto animate-flappy-hop drop-shadow-[0_0_12px_rgba(255,160,51,0.5)]"
                  />
                  <span className="font-mono-num text-deck-emphasis font-bold text-[#ffca7a] tracking-[0.06em]">
                    NEW #1 FLAPPIEST NETWORK · AS{flappiestLeader.asn}
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-[0.96fr_1.04fr] gap-x-[1.35rem] items-center h-full">
                  {(() => {
                    const leaderFlappingFor = formatDurationSinceUnix(
                      flappiestLeader.flappingSince,
                      nowMs,
                    );
                    const hasRunnersUp = flappiestNetworks.length > 1;
                    const leaderHasName =
                      Boolean(flappiestLeader.networkName) &&
                      flappiestLeader.networkName !== `AS${flappiestLeader.asn}`;
                    const leaderTitle = leaderHasName
                      ? flappiestLeader.networkName
                      : `AS${flappiestLeader.asn}`;
                    return (
                      <div
                        className={`flex flex-col justify-center gap-[0.22rem] min-w-0 ${
                          hasRunnersUp ? 'border-r border-[#93c5fd]/14 pr-[1.35rem]' : ''
                        }`}
                      >
                        <div className="flex items-start gap-[0.44rem] min-w-0">
                          <svg
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            aria-hidden="true"
                            className="w-[1.04rem] h-[1.04rem] mt-[0.08rem] text-[#ffc56b] shrink-0 drop-shadow-[0_0_6px_rgba(255,197,107,0.45)]"
                          >
                            <path d="M3 18h18v2H3v-2zm0-2L1.5 6.5 7.5 11 12 4l4.5 7 6-4.5L21 16H3z" />
                          </svg>
                          <div className="text-deck-title leading-[1.18] font-bold text-[#f4f8fd] line-clamp-2 break-words min-w-0">
                            {leaderTitle}
                            {leaderHasName && (
                              <span className="font-mono-num text-deck-value font-semibold text-[#8ea8c4] ml-[0.42rem] whitespace-nowrap">
                                AS{flappiestLeader.asn}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-[0.6rem] gap-y-[0.1rem] min-w-0">
                          {flappiestLeader.prefix ? (
                            <span
                              className={`font-mono-num leading-[1.2] text-[#b4c9df] break-all ${
                                flappiestLeader.prefix.length > 26
                                  ? 'text-deck-detail'
                                  : 'text-deck-value'
                              }`}
                            >
                              {flappiestLeader.prefix}
                            </span>
                          ) : (
                            <span />
                          )}
                          <span className="font-mono-num text-deck-body font-semibold text-[#ffc56b] shrink-0">
                            {formatShortNumber(Math.round(flappiestLeader.eventRate * 300))} in 5m
                            {' · '}{formatShortNumber(flappiestLeader.flapCount)} in 24h
                          </span>
                        </div>
                        {(flappiestLeaderStreak || leaderFlappingFor) && (
                          <div className="flex flex-wrap items-baseline gap-x-[0.55rem] gap-y-[0.06rem] font-mono-num text-deck-value text-[#8ea8c4] mt-[0.04rem]">
                            {flappiestLeaderStreak && (
                              <span>
                                Ranked #1 for{' '}
                                <span className="text-[#ffc56b] font-semibold">
                                  {flappiestLeaderStreak}
                                </span>
                              </span>
                            )}
                            {flappiestLeaderStreak && leaderFlappingFor && (
                              <span className="text-[#5e7a96]">·</span>
                            )}
                            {leaderFlappingFor && (
                              <span>
                                flapping{' '}
                                <span className="text-[#d5e5f5] font-semibold">
                                  {leaderFlappingFor}
                                </span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <div className="flex flex-col justify-center gap-[0.3rem] min-w-0">
                    {flappiestNetworks.slice(1, 3).map((net, idx) => {
                      const flappingFor = formatDurationSinceUnix(net.flappingSince, nowMs);
                      const hasName =
                        Boolean(net.networkName) && net.networkName !== `AS${net.asn}`;
                      const title = hasName ? net.networkName : `AS${net.asn}`;
                      return (
                        <div
                          key={`${net.asn}-${net.prefix}-${idx + 1}`}
                          className="flex flex-col gap-[0.12rem] min-w-0"
                        >
                          <div className="flex items-start justify-between gap-[0.55rem] min-w-0">
                            <div className="flex items-baseline gap-[0.35rem] min-w-0">
                              <span className="font-mono-num text-deck-body font-bold text-[#8ea8c4] shrink-0">
                                {idx + 2}.
                              </span>
                              <div className="text-deck-body leading-[1.12] font-bold text-[#f4f8fd] line-clamp-2 break-words min-w-0">
                                {title}
                                {hasName && (
                                  <span className="font-mono-num text-deck-detail font-semibold text-[#8ea8c4] ml-[0.35rem] whitespace-nowrap">
                                    AS{net.asn}
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="font-mono-num text-deck-value font-semibold text-[#ffc56b] shrink-0 leading-[1.2]">
                              {formatShortNumber(Math.round(net.eventRate * 300))}/5m
                              {' · '}{formatShortNumber(net.flapCount)}/24h
                            </span>
                          </div>
                          <div className="flex flex-wrap items-baseline justify-between gap-x-[0.5rem] gap-y-[0.06rem] pl-[1.15rem] min-w-0">
                            <span
                              className={`font-mono-num text-[#b4c9df] break-all leading-[1.2] ${
                                net.prefix.length > 24 ? 'text-deck-detail' : 'text-deck-value'
                              }`}
                            >
                              {net.prefix || `AS${net.asn}`}
                            </span>
                            {flappingFor && (
                              <span className="font-mono-num text-deck-detail leading-tight text-[#8ea8c4] shrink-0">
                                flapping {flappingFor}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

            {displayedSlide === 'countries' && topCountries.length === 0 && (
              <p className="text-center text-deck-emphasis text-[#c2d6ea]">
                {hasCountries
                  ? `Countries with anomalous prefixes in the last 10 minutes · ${volatileCountries.filter((c) => c.eventCount > 0).length} of ${volatileCountries.length}`
                  : 'Waiting for regional routing data.'}
              </p>
            )}

            {displayedSlide === 'countries' && topCountries.length > 0 && (
              <div className="grid grid-cols-2 gap-x-[1.6rem] gap-y-[0.65rem] items-center h-full content-center">
                {topCountries.map((c) => {
                  const pct = Math.max(0, Math.min(100, c.percentage));
                  const barWidth = Math.max(8, Math.min(100, (pct / maxCountryPct) * 100));
                  const barGradient =
                    pct >= 50
                      ? 'linear-gradient(90deg, #d91e3a 0%, #ff5c6c 100%)'
                      : pct >= 20
                        ? 'linear-gradient(90deg, #e05a14 0%, #ff9933 100%)'
                        : 'linear-gradient(90deg, #c98218 0%, #ffca57 100%)';
                  const valueColor =
                    pct >= 50 ? '#ff7a88' : pct >= 20 ? '#ffad5c' : '#ffd57a';
                  return (
                    <div key={c.countryCode} className="space-y-[0.24rem] min-w-0">
                      <div className="flex items-baseline justify-between gap-[0.5rem] text-deck-body">
                        <span className="text-[#f4f8fd] font-semibold leading-[1.18] break-words min-w-0">
                          {countryNameFromCode(c.countryCode)}
                          <span className="font-mono-num text-deck-detail text-[#8ea8c4] ml-[0.35rem] whitespace-nowrap">
                            {c.countryCode}
                          </span>
                        </span>
                        <span
                          className="font-mono-num text-deck-value font-semibold shrink-0"
                          style={{ color: valueColor }}
                        >
                          {formatShortNumber(c.eventCount)} · {pct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-[0.36rem] w-full rounded-full bg-[#091322] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-[width] duration-700"
                          style={{ width: `${barWidth}%`, background: barGradient }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {displayedSlide === 'rpki' && (
              <div
                className={`grid ${hasV4Rpki && hasV6Rpki ? 'grid-cols-2' : 'grid-cols-1'} gap-x-[1.6rem] items-center h-full`}
              >
                {hasV4Rpki && (
                  <RpkiColumnMeter
                    protocol="IPv4"
                    valid={rpki.validIpv4}
                    invalid={rpki.invalidIpv4}
                    notFound={rpki.notFoundIpv4}
                    withDivider={hasV6Rpki}
                  />
                )}
                {hasV6Rpki && (
                  <RpkiColumnMeter
                    protocol="IPv6"
                    valid={rpki.validIpv6}
                    invalid={rpki.invalidIpv6}
                    notFound={rpki.notFoundIpv6}
                  />
                )}
              </div>
            )}

            {displayedSlide === 'ipv6' && (
              <div className="grid grid-cols-[1fr_1.1fr] gap-x-[1.25rem] items-center h-full">
                <div className="flex flex-col justify-center gap-[0.46rem] min-w-0 border-r border-[#93c5fd]/14 pr-[1rem]">
                  <div className="flex items-baseline justify-between font-mono-num">
                    <span className="text-deck-emphasis font-bold tracking-[0.04em] text-[#f4f8fd]">
                      Global IPv6 Share
                    </span>
                    <span className="text-deck-title font-bold text-[#76e8ff]">
                      {globalIpv6Pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-[0.52rem] w-full rounded-full bg-[#091322] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-[width] duration-700"
                      style={{
                        width: `${Math.max(4, Math.min(100, globalIpv6Pct))}%`,
                        background: 'linear-gradient(90deg, #6b52e8 0%, #76e8ff 100%)',
                        boxShadow: '0 0 10px rgba(118, 232, 255, 0.35)',
                      }}
                    />
                  </div>
                  <div className="flex items-baseline justify-between font-mono-num text-deck-detail text-[#9eb6cf]">
                    <span>
                      <span className="text-[#c8b8ff] font-semibold">
                        {formatShortNumber(ipv6PrefixCount)}
                      </span>{' '}
                      IPv6 prefixes
                    </span>
                    <span>
                      <span className="text-[#d5e5f5] font-semibold">
                        {formatShortNumber(ipv4PrefixCount)}
                      </span>{' '}
                      IPv4 prefixes
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-x-[1.25rem] gap-y-[0.55rem] content-center min-w-0">
                  {topIpv6Countries.map((c) => {
                    const barW = Math.max(10, Math.min(100, (c.sharePct / maxIpv6CountryPct) * 100));
                    return (
                      <div key={c.countryCode} className="space-y-[0.2rem] min-w-0">
                        <div className="flex items-baseline justify-between gap-[0.4rem] text-deck-body">
                          <span className="text-[#f4f8fd] font-semibold leading-[1.18] break-words min-w-0">
                            {countryNameFromCode(c.countryCode)}
                            <span className="font-mono-num text-deck-detail text-[#8ea8c4] ml-[0.3rem] whitespace-nowrap">
                              {c.countryCode}
                            </span>
                          </span>
                          <span className="font-mono-num text-deck-value font-semibold text-[#76e8ff] shrink-0">
                            {c.sharePct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-[0.3rem] w-full rounded-full bg-[#091322] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-[width] duration-700"
                            style={{
                              width: `${barW}%`,
                              background: 'linear-gradient(90deg, #7c5ceb 0%, #76e8ff 100%)',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {displayedSlide === 'backbone' && (
              regionalBackbone.length > 0 ? (
                (() => {
                  const regions = regionalBackbone.slice(0, 6);
                  const maxTbps = Math.max(1, ...regions.map((r) => r.peeringCapacityTbps));
                  const maxCables = Math.max(1, ...regions.map((r) => r.submarineCables));
                  return (
                    <div className="flex flex-col justify-center h-full gap-[0.24rem]">
                      <div className="flex items-center justify-between gap-[0.8rem]">
                        <span className="font-mono-num text-deck-label font-bold tracking-[0.04em] text-[#a5bdd6] uppercase leading-none">
                          Regional Peering &amp; Subsea Interconnects
                        </span>
                        <div className="flex items-center gap-[0.85rem] font-mono-num text-deck-label tracking-[0.04em] uppercase leading-none">
                          <span className="inline-flex items-center gap-[0.28rem] text-[#8be3ff]">
                            <span className="w-[0.45rem] h-[0.18rem] rounded-full bg-[#4bd5ff]" />
                            Public Peering
                          </span>
                          <span className="inline-flex items-center gap-[0.28rem] text-[#c5a4ff]">
                            <span className="w-[0.45rem] h-[0.18rem] rounded-full bg-[#9a75ff]" />
                            Subsea Cables
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-x-[1.35rem] gap-y-[0.18rem] items-center">
                        {regions.map((r) => {
                          const peerWidth = Math.max(
                            6,
                            Math.min(100, (r.peeringCapacityTbps / maxTbps) * 100),
                          );
                          const cableWidth = Math.max(
                            6,
                            Math.min(100, (r.submarineCables / maxCables) * 100),
                          );
                          const tbpsLabel =
                            r.peeringCapacityTbps >= 100
                              ? `${Math.round(r.peeringCapacityTbps).toLocaleString('en-US')} Tbps`
                              : `${r.peeringCapacityTbps.toFixed(1)} Tbps`;
                          return (
                            <div key={r.region} className="space-y-[0.09rem] min-w-0">
                              <div className="flex items-baseline justify-between gap-[0.4rem] leading-tight">
                                <span className="text-deck-value font-semibold text-[#f4f8fd] truncate">
                                  {r.region}
                                </span>
                                <div className="flex items-baseline gap-[0.38rem] font-mono-num shrink-0">
                                  <span className="text-deck-detail font-bold text-[#7ce0ff]">
                                    {tbpsLabel}
                                  </span>
                                  <span className="text-deck-label text-[#6d85a0]">·</span>
                                  <span className="text-deck-detail font-semibold text-[#c9abff]">
                                    {r.submarineCables} cables
                                  </span>
                                </div>
                              </div>
                              <div className="space-y-[0.08rem]">
                                <div className="h-[0.18rem] w-full rounded-full bg-[#091322] overflow-hidden">
                                  <div
                                    className="h-full rounded-full transition-[width] duration-700"
                                    style={{
                                      width: `${peerWidth}%`,
                                      background:
                                        'linear-gradient(90deg, #1b9ad6 0%, #6ce4ff 100%)',
                                    }}
                                  />
                                </div>
                                <div className="h-[0.14rem] w-full rounded-full bg-[#091322] overflow-hidden">
                                  <div
                                    className="h-full rounded-full transition-[width] duration-700"
                                    style={{
                                      width: `${cableWidth}%`,
                                      background:
                                        'linear-gradient(90deg, #6e45e2 0%, #c6a0ff 100%)',
                                    }}
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="grid grid-cols-[1.15fr_1fr] divide-x divide-[rgba(140,188,236,0.16)] items-center h-full">
                  <div className="pr-[1.2rem] flex flex-col justify-center gap-[0.3rem] min-w-0">
                    <div className="font-mono-num text-deck-label font-bold tracking-[0.06em] text-[#a5bdd6] uppercase">
                      Top Upstream Transits
                    </div>
                    {upstreamTransits.slice(0, 3).map((t) => {
                      const maxTransitPct = Math.max(1, upstreamTransits[0]?.percentage ?? 1);
                      const barWidth = Math.max(
                        10,
                        Math.min(100, (t.percentage / maxTransitPct) * 100),
                      );
                      return (
                        <div key={t.asn} className="space-y-[0.12rem] min-w-0">
                          <div className="flex items-baseline justify-between gap-[0.45rem] text-deck-value">
                            <span className="text-[#f4f8fd] font-semibold leading-[1.18] line-clamp-2 break-words min-w-0">
                              {t.asName || `AS${t.asn}`}
                              <span className="font-mono-num text-deck-detail text-[#8ea8c4] ml-[0.3rem] whitespace-nowrap">
                                AS{t.asn}
                              </span>
                            </span>
                            <span className="font-mono-num text-deck-value font-semibold text-[#d4a6ff] shrink-0">
                              {t.percentage.toFixed(1)}%
                            </span>
                          </div>
                          <div className="h-[0.24rem] w-full rounded-full bg-[#091322] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-[width] duration-700"
                              style={{
                                width: `${barWidth}%`,
                                background: 'linear-gradient(90deg, #8b4dff 0%, #cfa0ff 100%)',
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="pl-[1.2rem] flex flex-col justify-center gap-[0.52rem] min-w-0">
                    {maxPrependedPath && (
                      <div className="min-w-0">
                        <div className="flex items-baseline justify-between gap-[0.45rem]">
                          <span className="font-mono-num text-deck-label font-bold tracking-[0.05em] text-[#a5bdd6] uppercase">
                            Longest AS-Path Prepend
                          </span>
                          <span className="font-mono-num text-deck-value font-bold text-[#ffda85] shrink-0">
                            {maxPrependedPath.prependCount}x ({maxPrependedPath.pathLength} hops)
                          </span>
                        </div>
                        <div className="text-deck-value leading-[1.18] text-[#eef5fd] font-medium line-clamp-2 break-words mt-[0.1rem]">
                          {maxPrependedPath.asName ? (
                            <>
                              {maxPrependedPath.asName}{' '}
                              <span className="font-mono-num text-deck-detail text-[#8ea8c4] whitespace-nowrap">
                                AS{maxPrependedPath.asn}
                              </span>
                            </>
                          ) : (
                            `AS${maxPrependedPath.asn}`
                          )}
                        </div>
                        {maxPrependedPath.prefix && (
                          <div className="font-mono-num text-deck-value leading-[1.2] text-[#9edfff] break-all mt-[0.06rem]">
                            {maxPrependedPath.prefix}
                          </div>
                        )}
                      </div>
                    )}

                    {largestOrgName && largestOrgIpv4Count > 0n && (
                      <div className="min-w-0">
                        <div className="flex items-baseline justify-between gap-[0.45rem]">
                          <span className="font-mono-num text-deck-label font-bold tracking-[0.05em] text-[#a5bdd6] uppercase">
                            Largest IPv4 Holder
                          </span>
                          <span className="font-mono-num text-deck-value font-bold text-[#6ce0ff] shrink-0">
                            {formatShortNumber(largestOrgIpv4Count)} IPs
                          </span>
                        </div>
                        <div className="text-deck-value leading-[1.18] text-[#eef5fd] font-medium line-clamp-2 break-words mt-[0.1rem]">
                          {largestOrgName}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
