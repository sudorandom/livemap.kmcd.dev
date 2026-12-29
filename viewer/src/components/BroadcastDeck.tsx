import { nextSlide, type Rotation, type SlideId } from '../engine/slideRotation';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { LENS_LEGEND, volatilityLeaders, volatilityTone, type MapLens } from '../engine/choropleth';
import { formatOutageCause } from './CloudflareOutageOverlay';
import { ShapeGlyph } from './ShapeGlyph';
import { VulnerabilityTrend } from './VulnerabilityTrend';
import { VulnerabilityPanel } from './VulnerabilityPanel';
import { BackboneDiagram } from './BackboneDiagram';
import { MitigationPanel } from './MitigationPanel';
import { SeizurePanel } from './SeizurePanel';
import { LatencyPanel } from './LatencyPanel';
import { MetricTrendChart } from './MetricTrendChart';

interface BroadcastDeckProps {
  telemetry: TelemetrySnapshot;
  advanceSignal?: number;
  resumeSignal?: number;
  activeMapLens?: MapLens;
  onActiveSlideChange?: (slide: SlideId) => void;
  controlledSlide?: SlideId | null;
  autoCyclePaused?: boolean;
  disabledSlides?: SlideId[];
}

export type { SlideId } from '../engine/slideRotation';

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
    raw === 'seizures' ||
    raw === 'latency' ||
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

const SLIDE_META: Record<
  SlideId,
  {
    title: string;
    dot: string;
    explainer: string;
  }
> = {
  disruptions: {
    title: 'Active Disruptions',
    dot: '#ff2424',
    explainer:
      'Verified internet outages reported by Cloudflare Radar, including submarine cable cuts, power grid failures, and regional shutdowns.',
  },
  warnings: {
    title: 'BGP Alerts',
    dot: '#ffcf56',
    explainer:
      'Automated alerts spotted in live BGP routing feeds, flagging possible route leaks, hijacks, and sudden prefix drops.',
  },
  states: {
    title: 'BGP Events',
    dot: '#b0b0b0',
    explainer:
      'Routers trade BGP messages to announce, shift, or withdraw paths to IP networks. Each pulse marks a live routing change.',
  },
  flappiest: {
    title: 'Flappiest Networks',
    dot: '#ffa033',
    explainer:
      'Ranked by flaps in five minutes. Two collectors must each see a prefix return three times in three minutes.',
  },
  ddos: {
    title: 'DDoS Mitigation',
    dot: '#d296ff',
    explainer:
      'Blackhole tags ask peers to drop traffic. We count each prefix once, even when both tag types appear.',
  },
  seizures: {
    title: 'Law Enforcement Seizures',
    dot: '#f6c453',
    explainer:
      'IP blocks and domains seized under court orders and redirected to agency sinkholes. Gold counts IP blocks; cyan counts DNS domains.',
  },
  latency: {
    title: 'Ping Looking Glass',
    dot: '#38bdf8',
    explainer:
      'Live RIPE Atlas pings across global hubs. Light moves at 2/3 c in optical fiber (~200k km/s, ~10 ms RTT per 1,000 km).',
  },
  vulnerabilities: {
    title: 'Exploited CVEs',
    dot: '#ff809e',
    explainer:
      'CISA tracks flaws exploited in real attacks.',
  },
  countries: {
    title: 'Regional Volatility',
    dot: '#ff6b4a',
    explainer:
      'Power outages, cable cuts, and maintenance can trigger spikes in routing changes across a region.',
  },
  rpki: {
    title: 'RPKI Route Security',
    dot: '#00f5a0',
    explainer:
      'RPKI uses signed records to check whether a network is authorized to announce an IP prefix.',
  },
  ipv6: {
    title: 'IPv6 Adoption',
    dot: '#7b9dff',
    explainer:
      'IPv6 expands the supply of IP addresses. Adoption varies as providers upgrade their networks.',
  },
  backbone: {
    title: 'Internet Backbone',
    dot: '#5fd4ff',
    explainer:
      'Subsea cables carry data as pulses of light. A copper tube carries power to repeaters that amplify the signal.',
  },
};

const LEFT_STATE_TYPES = new Set<Classification>([
  Classification.HIJACK,
  Classification.ROUTE_LEAK,
  Classification.OUTAGE,
  Classification.FLAP,
]);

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

function StreamStatsBlock({ telemetry }: { telemetry: TelemetrySnapshot }) {
  const {
    connectionState,
    messagesPerSecond,
    asnCount,
    ipv4PrefixCount,
    ipv6PrefixCount,
    rateHistory,
  } = telemetry;

  const isDisconnected = connectionState === 'reconnecting';
  const isConnecting = connectionState === 'connecting';

  const sparkW = 320;
  const sparkH = 64;
  let totalPath = '';
  let totalArea = '';
  let huntingPath = '';
  let lastY = sparkH - 6;

  if (rateHistory.length >= 2) {
    const maxVal = Math.max(1, ...rateHistory.map((p) => p.total));
    const n = rateHistory.length;
    const ptsTotal: string[] = [];
    const ptsHunt: string[] = [];
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * sparkW;
      const yT = sparkH - 4 - (rateHistory[i].total / maxVal) * (sparkH - 12);
      const yH = sparkH - 4 - (rateHistory[i].hunting / maxVal) * (sparkH - 12);
      ptsTotal.push(`${x.toFixed(1)},${yT.toFixed(1)}`);
      ptsHunt.push(`${x.toFixed(1)},${yH.toFixed(1)}`);
      if (i === n - 1) lastY = yT;
    }
    totalPath = `M ${ptsTotal.join(' L ')}`;
    totalArea = `${totalPath} L ${sparkW},${sparkH} L 0,${sparkH} Z`;
    huntingPath = `M ${ptsHunt.join(' L ')}`;
  }

  return (
    <div className="border-l hud-divider -mr-[1.15rem] -my-[0.46rem] flex flex-col font-mono-num leading-none min-w-0">
      {/* Top: Emphasized Global Routing Table Counts (ASNs / IPv4 / IPv6) */}
      <div className="grid grid-cols-3 divide-x divide-[rgba(140,188,236,0.16)] px-[0.35rem] pt-[0.52rem] pb-[0.48rem] border-b hud-divider shrink-0">
        <div className="flex flex-col items-center justify-center gap-[0.18rem] px-[0.3rem]">
          <span className="text-[1.28rem] font-bold tracking-[-0.01em] text-[#f7fafe]">
            {formatShortNumber(asnCount)}
          </span>
          <span className="text-[0.74rem] font-semibold uppercase tracking-[0.09em] text-[#8ea8c4]">
            ASNs
          </span>
        </div>
        <div className="flex flex-col items-center justify-center gap-[0.18rem] px-[0.3rem]">
          <span className="text-[1.28rem] font-bold tracking-[-0.01em] text-[#5fd4ff]">
            {formatShortNumber(ipv4PrefixCount)}
          </span>
          <span className="text-[0.74rem] font-semibold uppercase tracking-[0.09em] text-[#8ea8c4]">
            IPv4
          </span>
        </div>
        <div className="flex flex-col items-center justify-center gap-[0.18rem] px-[0.3rem]">
          <span className="text-[1.28rem] font-bold tracking-[-0.01em] text-[#d4a6ff]">
            {formatShortNumber(ipv6PrefixCount)}
          </span>
          <span className="text-[0.74rem] font-semibold uppercase tracking-[0.09em] text-[#8ea8c4]">
            IPv6
          </span>
        </div>
      </div>

      {/* Bottom: Edge-to-Edge Live BGP Throughput Graph */}
      <div className="relative flex-1 min-h-0 flex flex-col justify-between bg-[rgba(4,10,20,0.48)]">
        <div className="relative z-10 flex items-baseline justify-between gap-[0.45rem] px-[0.85rem] pt-[0.4rem]">
          <span className="text-[0.76rem] font-semibold uppercase tracking-[0.07em] text-[#8ea8c4] truncate">
            Live BGP Throughput
          </span>
          <div className="flex items-baseline gap-[0.22rem] shrink-0">
            <span className="text-[#f7fafe] font-bold text-[1.12rem]">
              {isDisconnected ? '0' : formatRate(messagesPerSecond)}
            </span>
            <span className="text-[#8ea8c4] text-[0.74rem] font-semibold uppercase">msg/s</span>
          </div>
        </div>

        <div className="relative flex-1 min-h-0 w-full">
          {totalPath ? (
            <svg
              viewBox={`0 0 ${sparkW} ${sparkH}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="deck-spark-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#42d4ff" stopOpacity="0.38" />
                  <stop offset="100%" stopColor="#42d4ff" stopOpacity="0.03" />
                </linearGradient>
              </defs>
              <path d={totalArea} fill="url(#deck-spark-fill)" className="chart-area-anim" />
              <path
                d={totalPath}
                pathLength={100}
                fill="none"
                stroke="#5fd4ff"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                className="chart-line-anim"
              />
              <path
                d={huntingPath}
                pathLength={100}
                fill="none"
                stroke="#c285ff"
                strokeWidth="1.4"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity="0.88"
                className="chart-line-anim"
                style={{ animationDelay: '120ms' }}
              />
              <circle cx={sparkW - 2} cy={lastY} r="4.5" fill="#5fd4ff" opacity="0.32" className="chart-live-halo" />
              <circle cx={sparkW - 2} cy={lastY} r="2.2" fill="#5fd4ff" />
            </svg>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-deck-label text-[#7e98b4]">
              {isConnecting ? 'Connecting to BGP feeds...' : 'Waiting for rate samples'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StateBreakdownColumn({
  rows,
  maxRate,
  withDivider = false,
}: {
  rows: ClassificationSummaryRow[];
  maxRate: number;
  withDivider?: boolean;
}) {
  const colTemplate =
    'grid-cols-[1.15rem_minmax(0,1.65fr)_minmax(0,0.78fr)_minmax(0,0.72fr)_minmax(0,0.82fr)_minmax(0,0.72fr)]';
  return (
    <div
      className={`flex flex-col h-full py-[0.02rem] leading-tight min-w-0 overflow-hidden${
        withDivider ? ' border-r hud-divider pr-[0.8rem]' : ''
      }`}
    >
      <div
        className={`grid ${colTemplate} items-baseline gap-x-[0.3rem] px-[0.2rem] font-mono-num text-deck-label font-semibold text-[#8ea8c4] uppercase pb-[0.14rem] border-b hud-divider shrink-0`}
      >
        <span />
        <span>Type</span>
        <span className="text-right">MSG/s</span>
        <span className="text-right">ASNs</span>
        <span className="text-right">IPv4</span>
        <span className="text-right">IPv6</span>
      </div>

      <div className="flex-1 grid grid-rows-4 gap-[0.04rem] pt-[0.06rem] min-h-0">
        {rows.map((row) => {
          const active =
            row.rate >= 0.05 ||
            row.asnCount > 0 ||
            row.ipv4PrefixCount > 0 ||
            row.ipv6PrefixCount > 0;
          const barPct = active
            ? Math.max(6, Math.min(100, (Math.log10(row.rate + 1) / Math.log10(maxRate + 1)) * 100))
            : 0;
          return (
            <div
              key={row.type}
              className={`relative grid ${colTemplate} items-center gap-x-[0.3rem] py-[0.08rem] px-[0.2rem] rounded-[0.22rem]`}
              style={{ opacity: active ? 1 : 0.42 }}
            >
              {barPct > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-[0.22rem] pointer-events-none transition-[width] duration-700"
                  style={{
                    width: `${barPct}%`,
                    background: `linear-gradient(90deg, ${row.uiHex}26 0%, ${row.uiHex}08 100%)`,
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
                className="relative z-10 font-mono-num text-deck-value text-right font-bold whitespace-nowrap"
                style={{ color: active ? '#f7fafe' : '#859db6' }}
              >
                {formatRate(row.rate)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#d0e1f2] whitespace-nowrap">
                {formatShortNumber(row.asnCount)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#eef5fd] whitespace-nowrap">
                {formatShortNumber(row.ipv4PrefixCount)}
              </span>
              <span className="relative z-10 font-mono-num text-deck-value text-right text-[#d0e1f2] whitespace-nowrap">
                {formatShortNumber(row.ipv6PrefixCount)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RpkiRowMeter({
  protocol,
  accent,
  valid,
  invalid,
  notFound,
}: {
  protocol: string;
  accent: string;
  valid: bigint;
  invalid: bigint;
  notFound: bigint;
}) {
  const total = Number(valid + invalid + notFound);
  if (total <= 0) return null;

  const validPct = (Number(valid) / total) * 100;
  const invalidPct = (Number(invalid) / total) * 100;
  const unknownPct = (Number(notFound) / total) * 100;

  return (
    <div className="flex flex-col gap-[0.26rem] min-w-0">
      <div className="flex items-baseline justify-between gap-[0.55rem] font-mono-num leading-none">
        <div className="flex items-baseline gap-[0.45rem] min-w-0">
          <span
            className="text-deck-value font-bold tracking-[0.05em] px-[0.36rem] py-[0.1rem] rounded-[0.2rem]"
            style={{ color: accent, backgroundColor: `${accent}18`, border: `1px solid ${accent}44` }}
          >
            {protocol}
          </span>
          <span className="text-deck-label text-[#8ea8c4] truncate">
            {formatShortNumber(valid + invalid + notFound)} prefixes
          </span>
        </div>
        <div className="flex items-baseline gap-[0.75rem] text-deck-detail shrink-0">
          <span className="inline-flex items-baseline gap-[0.24rem]">
            <span className="w-[0.34rem] h-[0.34rem] rounded-full bg-[#19f7a8] self-center" />
            <span className="text-[#8ea8c4] text-deck-label">Valid</span>
            <span className="font-bold text-[#19f7a8]">{validPct.toFixed(1)}%</span>
          </span>
          <span className="inline-flex items-baseline gap-[0.24rem]">
            <span className="w-[0.34rem] h-[0.34rem] rounded-full bg-[#ff5c7c] self-center" />
            <span className="text-[#8ea8c4] text-deck-label">Invalid</span>
            <span className="font-bold text-[#ff5c7c]">{invalidPct.toFixed(2)}%</span>
          </span>
          <span className="inline-flex items-baseline gap-[0.24rem]">
            <span className="w-[0.34rem] h-[0.34rem] rounded-full bg-[#6c829b] self-center" />
            <span className="text-[#8ea8c4] text-deck-label">Unsigned</span>
            <span className="font-semibold text-[#c6d8ea]">{unknownPct.toFixed(1)}%</span>
          </span>
        </div>
      </div>

      <div className="h-[0.54rem] w-full rounded-full bg-[#091322] flex gap-[0.1rem] overflow-hidden">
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
        {invalidPct > 0.05 && (
          <div
            className="h-full transition-[width] duration-700"
            style={{
              width: `${Math.max(invalidPct, 1.2)}%`,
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

type TransitionPhase = 'idle' | 'morphing' | 'shifting';

const QUEUE_VISIBLE_COUNT = 6; // 1 active pill + 5 upcoming dots

function hasRpkiData(rpki: RpkiSnapshot): boolean {
  return (
    rpki.validIpv4 + rpki.invalidIpv4 + rpki.notFoundIpv4 > 0n ||
    rpki.validIpv6 + rpki.invalidIpv6 + rpki.notFoundIpv6 > 0n
  );
}

/** Compact per-country 6h sparkline so persistent churn vs. sudden new spikes read at a glance. */
function CountryVolatilitySparkline({
  values,
  color,
  gradId,
}: {
  values: number[];
  color: string;
  gradId: string;
}) {
  const clean = values.map((v) => (Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0));
  const maxVal = Math.max(1, ...clean);
  const w = 160;
  const h = 28;
  const padX = 2;
  const padTop = 3;
  const padBot = 3;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBot;

  const coords = clean.map((v, i) => {
    const x = padX + (clean.length > 1 ? (i / (clean.length - 1)) * plotW : plotW);
    const y = padTop + plotH - (v / maxVal) * plotH;
    return [x, y] as const;
  });
  const linePts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaPts = `${padX},${(padTop + plotH).toFixed(1)} ${linePts} ${(padX + plotW).toFixed(1)},${(padTop + plotH).toFixed(1)}`;
  const [lastX, lastY] = coords[coords.length - 1];

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-[1.6rem] w-full block overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.38" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line
        x1={padX}
        y1={padTop + plotH}
        x2={padX + plotW}
        y2={padTop + plotH}
        stroke="#1b2d45"
        strokeWidth="1"
      />
      <line
        x1={padX}
        y1={padTop + plotH * 0.5}
        x2={padX + plotW}
        y2={padTop + plotH * 0.5}
        stroke="#152438"
        strokeWidth="0.75"
        strokeDasharray="2 3"
      />
      <polygon points={areaPts} fill={`url(#${gradId})`} />
      <polyline
        points={linePts}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={lastX} cy={lastY} r="2.2" fill={color} />
    </svg>
  );
}

export function BroadcastDeck({
  telemetry,
  advanceSignal = 0,
  resumeSignal = 0,
  activeMapLens = 'live',
  onActiveSlideChange,
  controlledSlide = null,
  autoCyclePaused = false,
  disabledSlides = [],
}: BroadcastDeckProps) {
  const {
    connectionState,
    rows,
    loadingHistorical,
    anomalies,
    cloudflareOutages,
    flappiestNetworks,
    flappingCountries,
    flappingNetworkCount,
    flappingMinCount,
    flappingHalfHourMinCount,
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
    flappiestChangedAtMs,
    metricHistory,
    mitigationCountries,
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
  const worstIpv6Countries = useMemo(() => {
    const topCodes = new Set(topIpv6Countries.map((c) => c.countryCode));
    const build = (minTotal: number) =>
      countryNetworkStats
        .filter((c) => c.countryCode && !topCodes.has(c.countryCode) && c.ipv4Prefixes + c.ipv6Prefixes >= minTotal)
        .map((c) => {
          const total = c.ipv4Prefixes + c.ipv6Prefixes;
          return {
            countryCode: c.countryCode,
            ipv6Prefixes: c.ipv6Prefixes,
            totalPrefixes: total,
            sharePct: (c.ipv6Prefixes / total) * 100,
          };
        })
        .sort((a, b) => a.sharePct - b.sharePct || b.totalPrefixes - a.totalPrefixes)
        .slice(0, 4);
    const large = build(500);
    return large.length >= 4 ? large : build(100);
  }, [countryNetworkStats, topIpv6Countries]);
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
  const weekCutoff = new Date(nowMs - 6 * 86_400_000).toISOString().slice(0, 10);
  // Expire entries past the 7-day UTC window even if the viewer stays disconnected across midnight.
  const vulnerabilities = useMemo(
    () =>
      catalog?.vulnerabilities.filter((v) => v.dateAdded >= weekCutoff && v.dateAdded <= today) ?? [],
    [catalog, today, weekCutoff],
  );
  const hasVulnerabilities = vulnerabilities.length > 0 || !!catalog?.weekly?.length;
  const seizures = telemetry.seizures ?? [];
  const dnsSeizureAgencies = telemetry.dnsSeizureAgencies ?? [];
  const hasSeizures = seizures.length > 0 || dnsSeizureAgencies.length > 0;
  const latencyLinks = telemetry.latencyLinks ?? [];
  const hasLatency = latencyLinks.length > 0;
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

  const effectivePinnedSlide = controlledSlide ?? pinnedSlide;

  const availableSet = useMemo(() => {
    const disabled = new Set<SlideId>(disabledSlides);
    const s = new Set<SlideId>();
    if (hasStatesReady) s.add('states');
    // Alerts now live permanently as outskirt cards on the map; only include alert slides if explicitly URL-pinned
    if (pinnedSlide === 'disruptions' && hasDisruptions) s.add('disruptions');
    if (pinnedSlide === 'warnings' && hasWarnings) s.add('warnings');
    if (hasFlappiest) s.add('flappiest');
    if (hasMitigations || effectivePinnedSlide === 'ddos') s.add('ddos');
    if (hasSeizures || effectivePinnedSlide === 'seizures') s.add('seizures');
    if (hasLatency || effectivePinnedSlide === 'latency') s.add('latency');
    if (hasVulnerabilities || effectivePinnedSlide === 'vulnerabilities') s.add('vulnerabilities');
    if (hasCountries) s.add('countries');
    if (hasRpki) s.add('rpki');
    if (hasIpv6) s.add('ipv6');
    if (hasBackbone) s.add('backbone');
    // Keep states as a single fallback placeholder only when no other slide has data yet
    if (s.size === 0) s.add('states');

    // Apply coordinator auto-rotate lens filter (never hides an explicitly pinned slide)
    const filtered = new Set<SlideId>();
    for (const id of s) {
      if (!disabled.has(id) || id === effectivePinnedSlide) {
        filtered.add(id);
      }
    }
    if (effectivePinnedSlide) filtered.add(effectivePinnedSlide);
    return filtered.size > 0 ? filtered : s;
  }, [
    pinnedSlide,
    effectivePinnedSlide,
    disabledSlides,
    hasStatesReady,
    hasDisruptions,
    hasWarnings,
    hasFlappiest,
    hasMitigations,
    hasSeizures,
    hasLatency,
    hasVulnerabilities,
    hasCountries,
    hasRpki,
    hasIpv6,
    hasBackbone,
  ]);

  const [manualMode, setManualMode] = useState(false);
  const [rotation, setRotation] = useState<Rotation>({ slide: 'states' });
  const [phase, setPhase] = useState<TransitionPhase>('idle');
  const [slideEpoch, setSlideEpoch] = useState(0);
  const lastAdvance = useRef(advanceSignal);
  const lastResume = useRef(resumeSignal);
  const current = effectivePinnedSlide && availableSet.has(effectivePinnedSlide)
    ? { slide: effectivePinnedSlide }
    : availableSet.has(rotation.slide) ? rotation : nextSlide(rotation, availableSet, manualMode);
  const upcoming = nextSlide(current, availableSet, manualMode);
  const canRotate = !effectivePinnedSlide && !manualMode && !autoCyclePaused && upcoming.slide !== current.slide;
  const activeDurationMs = connectionState === 'demo' ? 16_800 : 24_000;
  const contentFading = phase === 'morphing';
  const displayedSlide = phase === 'shifting' ? upcoming.slide : current.slide;
  const displayedDisruptionSlice = activeCloudflareEntries.slice(0, ALERTS_PER_PAGE);
  const displayedWarningSlice = activeBgpEntries.slice(0, ALERTS_PER_PAGE);

  // The dots are a preview. Generating them never consumes a turn.
  const visibleQueue = [{ ...current, uid: slideEpoch }];
  const count = QUEUE_VISIBLE_COUNT + Number(phase !== 'idle');
  if (upcoming.slide !== current.slide) {
    for (let i = 1; i < count; i++) {
      const next = nextSlide(visibleQueue[i - 1], availableSet, manualMode);
      if (manualMode && next.slide === current.slide) break;
      visibleQueue.push({ ...next, uid: slideEpoch + i });
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    onActiveSlideChange?.(displayedSlide);
  }, [displayedSlide, onActiveSlideChange]);

  useEffect(() => {
    if (lastAdvance.current === advanceSignal && lastResume.current === resumeSignal) return;
    const advance = lastAdvance.current !== advanceSignal;
    lastAdvance.current = advanceSignal;
    lastResume.current = resumeSignal;
    setPinnedSlide(null);
    setManualMode(advance);
    setRotation(advance ? nextSlide(current, availableSet, true) : current);
    setPhase('idle');
    setSlideEpoch((n) => n + 1);
  }, [advanceSignal, resumeSignal, availableSet, current]);

  // Keep the dwell timer independent of live events and changes to future slides.
  useEffect(() => {
    if (!canRotate) {
      setPhase('idle');
      return;
    }
    if (phase === 'shifting') return;
    const timer = window.setTimeout(() => {
      setPhase(phase === 'idle' ? 'morphing' : 'shifting');
    }, phase === 'idle' ? activeDurationMs : 320);
    return () => window.clearTimeout(timer);
  }, [canRotate, activeDurationMs, phase]);

  useEffect(() => {
    if (phase !== 'shifting') return;
    const timer = window.setTimeout(() => {
      setRotation({ slide: upcoming.slide, lastPanel: upcoming.lastPanel });
      setSlideEpoch((n) => n + 1);
      setPhase('idle');
    }, 320);
    return () => window.clearTimeout(timer);
  }, [phase, upcoming.slide, upcoming.lastPanel]);

  const meta = SLIDE_META[displayedSlide];
  const isFlappyAnimating =
    displayedSlide === 'flappiest' &&
    flappiestChangedAtMs > 0 &&
    nowMs - flappiestChangedAtMs < 3000;

  const flappiestLeader = flappiestNetworks[0];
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

  // Derived time-series arrays from 24h metricHistory
  const rpkiV4HistoryPct = useMemo(
    () =>
      metricHistory
        .filter((p) => p.rpkiValidIpv4 + p.rpkiInvalidIpv4 + p.rpkiNotFoundIpv4 > 0n)
        .map((p) => {
          const t = Number(p.rpkiValidIpv4 + p.rpkiInvalidIpv4 + p.rpkiNotFoundIpv4);
          return (Number(p.rpkiValidIpv4) / t) * 100;
        }),
    [metricHistory],
  );
  const rpkiV6HistoryPct = useMemo(
    () =>
      metricHistory
        .filter((p) => p.rpkiValidIpv6 + p.rpkiInvalidIpv6 + p.rpkiNotFoundIpv6 > 0n)
        .map((p) => {
          const t = Number(p.rpkiValidIpv6 + p.rpkiInvalidIpv6 + p.rpkiNotFoundIpv6);
          return (Number(p.rpkiValidIpv6) / t) * 100;
        }),
    [metricHistory],
  );
  const volatilityHistoryPct = useMemo(
    () => metricHistory.map((p) => p.globalVolatilityPct),
    [metricHistory],
  );
  const volatility24hExtremes = useMemo(() => {
    let worst: { code: string; pct: number } | null = null;
    let best: { code: string; pct: number } | null = null;
    for (const p of metricHistory) {
      if (p.worstCountryCode && (!worst || p.worstCountryPct > worst.pct)) {
        worst = { code: p.worstCountryCode, pct: p.worstCountryPct };
      }
      if (p.bestCountryCode && (!best || p.bestCountryPct < best.pct)) {
        best = { code: p.bestCountryCode, pct: p.bestCountryPct };
      }
    }
    return { worst, best };
  }, [metricHistory]);
  const flapCyclesHistory = useMemo(
    () => metricHistory.map((p) => p.flappingCycles5m),
    [metricHistory],
  );
  const backboneTotals = useMemo(() => {
    let cables = 0;
    let landings = 0;
    let capacityTbps = 0;
    let members = 0;
    let facilities = 0;
    for (const r of regionalBackbone) {
      cables += r.submarineCables;
      landings += r.landingPoints;
      capacityTbps += r.peeringCapacityTbps;
      members += r.peeringMembers;
      facilities += r.facilityCount;
    }
    return { cables, landings, capacityTbps, members, facilities };
  }, [regionalBackbone]);
  const totalFlapCycles5m = useMemo(
    () => flappingCountries.reduce((sum, c) => sum + c.flapCount, 0),
    [flappingCountries],
  );
  const maxLeaderFlaps5m = useMemo(
    () => Math.max(1, ...flappiestNetworks.slice(0, 3).map((n) => Math.round(n.eventRate * 300))),
    [flappiestNetworks],
  );

  const stageAnimClass = contentFading ? 'deck-slide-exit' : 'deck-slide-enter';

  return (
    <section
      data-snow-surface="deck"
      className="hud-panel relative rounded-[0.55rem] h-[9.6rem] w-full overflow-hidden"
    >
      {/* Subtle thematic top-edge sweep on panel transitions */}
      <div
        key={`accent-${displayedSlide}-${slideEpoch}`}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] deck-accent-sweep z-20"
        style={{
          background: `linear-gradient(90deg, transparent 0%, ${meta.dot} 48%, transparent 100%)`,
        }}
      />

      {/* Unified Lower-Third Layout: Left Title/Summary + Middle Content + Right Stats/Visualizations */}
      <div className="relative min-w-0 h-full overflow-hidden">
        <div className="grid grid-cols-[23.5rem_1fr] h-full px-[1.15rem] py-[0.46rem] gap-[1.15rem]">
          {/* Left Context Column: Title, Queue Progress, Summary */}
          <div className="border-r hud-divider pr-[1.05rem] py-[0.1rem] flex flex-col gap-[0.32rem] min-w-0">
            <div className="flex items-center justify-between gap-[0.5rem]">
              <div
                key={`title-${displayedSlide}`}
                className={`flex items-center gap-[0.48rem] min-w-0 ${stageAnimClass}`}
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

              {/* Persistent Schedule & Progress Dots */}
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

                    const isIdleFillingPill =
                      phase === 'idle' && idx === 0 && !effectivePinnedSlide && !manualMode && !autoCyclePaused;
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
                key={`trend-${displayedSlide}`}
                className={`min-h-0 flex-1 ${stageAnimClass}`}
              >
                <VulnerabilityTrend weeks={trend.weekly} cached={trend.refreshFailed} />
              </div>
            ) : (
              <p
                key={`summary-${displayedSlide}`}
                className={`text-deck-body leading-[1.22] text-[#c2d6ea] ${stageAnimClass}`}
              >
                {displayedSlide === 'flappiest' && flappingNetworkCount !== undefined && (
                  <span className="block mb-[0.18rem] text-deck-body leading-tight font-semibold text-[#ffca7a]">
                    <span className="font-mono-num font-bold">
                      {flappingNetworkCount.toLocaleString('en-US')}
                    </span>
                    {flappingNetworkCount === 1 ? ' network qualifies' : ' networks qualify'}
                  </span>
                )}
                {displayedSlide === 'ddos' && (mitigations.length > 0 || (mitigationPrefixCount ?? 0) > 0) && (
                  <span className="block mb-[0.18rem] text-deck-body leading-tight font-bold text-[#e7c7ff]">
                    {[
                      mitigations.length > 0
                        ? `${mitigations.length.toLocaleString('en-US')} ${mitigations.length === 1 ? 'ASN' : 'ASNs'}`
                        : '',
                      mitigationPrefixCount !== undefined && mitigationPrefixCount > 0
                        ? `${mitigationPrefixCount.toLocaleString('en-US')} ${mitigationPrefixCount === 1 ? 'prefix' : 'prefixes'}`
                        : '',
                      'last 5 min',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
                {displayedSlide === 'flappiest'
                  ? `Routes withdrawing and returning force global routers to recompute paths. At least ${flappingHalfHourMinCount} confirmed flaps in 30 minutes, including ${flappingMinCount} or more in the last 5 minutes.`
                  : meta.explainer}
                {displayedSlide === 'vulnerabilities' && catalog?.refreshFailed && catalog.updatedAt > 0n && (
                  <span className="text-[#ffca7a]"> · Cached</span>
                )}
              </p>
            )}

            {activeLegend && (
              <div
                key={`legend-${displayedSlide}`}
                className={`mt-auto flex items-center gap-[0.45rem] font-mono-num text-deck-label uppercase tracking-[0.04em] text-[#8ea8c4] ${stageAnimClass}`}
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

          {/* Wide Middle + Right Stage (Content + Stats/Visualizations) */}
          <div
            key={`stage-${displayedSlide}`}
            className={`min-w-0 flex flex-col justify-center ${
              displayedSlide === 'states' ? 'overflow-visible' : 'overflow-hidden'
            } ${stageAnimClass}`}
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
              <div className="grid grid-cols-[minmax(0,0.94fr)_minmax(0,1.06fr)_minmax(18.5rem,0.82fr)] gap-x-[0.8rem] items-stretch h-full">
                <StateBreakdownColumn rows={leftStateRows} maxRate={maxRate} withDivider />
                <StateBreakdownColumn rows={rightStateRows} maxRate={maxRate} />
                <StreamStatsBlock telemetry={telemetry} />
              </div>
            )}

            {displayedSlide === 'ddos' && (
              <MitigationPanel
                hasMitigations={hasMitigations}
                breakdown={mitigationPrefixCount === undefined ? undefined : telemetry.mitigationBreakdown}
                activeAsnCount={mitigations.length}
                activePrefixCount={mitigationPrefixCount}
                countries={mitigationCountries}
                metricHistory={metricHistory}
              />
            )}

            {displayedSlide === 'seizures' && (
              <SeizurePanel seizures={seizures} dnsAgencies={dnsSeizureAgencies} />
            )}

            {displayedSlide === 'latency' && (
              <LatencyPanel links={latencyLinks} source={telemetry.latencySource} />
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
                  No networks currently meet both thresholds.
                </p>
              ) : (
                <div className="grid grid-cols-[1.55fr_1fr] gap-x-[1.15rem] items-center h-full">
                  <table className="w-full table-fixed text-right leading-none border-collapse" aria-label="Networks ranked by flaps in the last five minutes">
                    <colgroup>
                      <col className="w-[1.65rem]" />
                      <col />
                      <col className="w-[7.2rem]" />
                      <col className="w-[6.9rem]" />
                      <col className="w-[6.3rem]" />
                    </colgroup>
                    <thead className="font-mono-num text-deck-label text-[#a5bdd6] uppercase tracking-[0.04em]">
                      <tr className="h-[1.35rem]">
                        <th scope="col" className="text-left pb-[0.2rem]">#</th>
                        <th scope="col" className="text-left pr-[0.85rem] pb-[0.2rem]">Network</th>
                        <th scope="col" className="text-[#ffca7a] whitespace-nowrap pl-[0.9rem] pr-[0.75rem] pb-[0.2rem] border-l border-white/[0.08]" aria-sort="descending">5m Flaps</th>
                        <th scope="col" className="whitespace-nowrap pl-[0.9rem] pr-[0.75rem] pb-[0.2rem] border-l border-white/[0.08]">24h Flaps</th>
                        <th scope="col" className="whitespace-nowrap pl-[0.9rem] pb-[0.2rem] border-l border-white/[0.08]">Duration</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flappiestNetworks.slice(0, 3).map((net, idx) => {
                        const asn = `AS${net.asn}`;
                        const hasName = net.networkName && net.networkName !== asn;
                        const flaps5m = Math.round(net.eventRate * 300);
                        const barPct = Math.max(8, Math.min(100, (flaps5m / maxLeaderFlaps5m) * 100));
                        return (
                          <tr key={net.asn} className="h-[2.1rem] border-t hud-divider">
                            <td className={`text-left font-mono-num text-deck-value font-bold ${idx === 0 ? 'text-[#ffca7a]' : 'text-[#8ea8c4]'}`}>
                              {idx === 0 && isFlappyAnimating ? (
                                <img src="/assets/flappy.png" alt="New leader" className="w-[1.25rem] animate-flappy-hop" />
                              ) : idx + 1}
                            </td>
                            <th scope="row" className="text-left pr-[0.85rem]">
                              <div className="flex items-baseline gap-[0.42rem] text-deck-body text-[#f4f8fd]">
                                <span className="truncate">{hasName ? net.networkName : asn}</span>
                                {hasName && <span className="font-mono-num text-deck-detail text-[#9eb6cf] shrink-0">{asn}</span>}
                              </div>
                              {net.prefix && (
                                <div className="mt-[0.08rem] font-mono-num text-deck-label font-medium text-[#a5bdd6] truncate">
                                  {net.prefix}
                                </div>
                              )}
                            </th>
                            <td className="font-mono-num text-deck-emphasis font-bold text-[#ffca7a] pl-[0.9rem] pr-[0.75rem] border-l border-white/[0.08]">
                              <div className="relative py-[0.12rem] px-[0.3rem]">
                                <span
                                  aria-hidden="true"
                                  className="absolute inset-y-0 right-0 rounded-[0.16rem] pointer-events-none"
                                  style={{
                                    width: `${barPct}%`,
                                    background: 'linear-gradient(270deg, rgba(255,176,66,0.22) 0%, rgba(255,176,66,0.03) 100%)',
                                  }}
                                />
                                <span className="relative z-10">{flaps5m.toLocaleString('en-US')}</span>
                              </div>
                            </td>
                            <td className="font-mono-num text-deck-body text-[#e2eefb] pl-[0.9rem] pr-[0.75rem] border-l border-white/[0.08]">
                              {net.flapCount.toLocaleString('en-US')}
                            </td>
                            <td className="font-mono-num text-deck-value text-[#bed1e5] pl-[0.9rem] border-l border-white/[0.08]">
                              {formatDurationSinceUnix(net.flappingSince, nowMs) || '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  <div className="border-l hud-divider pl-[1.05rem] h-full min-h-0 flex flex-col justify-between min-w-0 py-[0.12rem]">
                    <MetricTrendChart
                      title="Global flap churn (24h)"
                      subtitle={
                        totalFlapCycles5m > 0
                          ? `${totalFlapCycles5m.toLocaleString('en-US')} cycles / 5m`
                          : `${Math.round(flappiestLeader.eventRate * 300).toLocaleString('en-US')} peak / 5m`
                      }
                      series={[{ label: 'Cycles', color: '#ffa033', values: flapCyclesHistory }]}
                      decimals={0}
                      minFloor={0}
                      emptyLabel={
                        flappingCountries.length > 0
                          ? `${flappingCountries.length} active regions · ${totalFlapCycles5m.toLocaleString('en-US')} flaps / 5m`
                          : 'Tracking 5-min flap churn…'
                      }
                      footerLeft={
                        flappingCountries.length > 0
                          ? `Top: ${flappingCountries
                              .filter((c) => c.countryCode)
                              .slice(0, 3)
                              .map((c) => `${c.countryCode} (${c.networkCount})`)
                              .join(' · ')}`
                          : `Leader: AS${flappiestLeader.asn}`
                      }
                      footerRight={
                        flappingNetworkCount !== undefined
                          ? `${flappingNetworkCount.toLocaleString('en-US')} ASNs`
                          : ''
                      }
                    />
                  </div>
                </div>
              ))}

            {displayedSlide === 'countries' && topCountries.length === 0 && (
              <div className={`grid ${volatilityHistoryPct.length >= 2 ? 'grid-cols-[1.2fr_1fr]' : 'grid-cols-1'} gap-x-[1.15rem] items-center h-full`}>
                <p className="text-center text-deck-emphasis text-[#c2d6ea]">
                  {hasCountries
                    ? `Countries with anomalous prefixes in the last 10 minutes · ${volatileCountries.filter((c) => c.eventCount > 0).length} of ${volatileCountries.length}`
                    : 'Waiting for regional routing data.'}
                </p>
                {volatilityHistoryPct.length >= 2 && (
                  <div className="border-l hud-divider pl-[1.05rem] h-full min-h-0 py-[0.12rem]">
                    <MetricTrendChart
                      title="Global volatility (24h)"
                      series={[{ label: 'Churn', color: '#ff6b4a', values: volatilityHistoryPct }]}
                      unit="%"
                      decimals={1}
                      minFloor={0}
                      footerLeft={
                        volatility24hExtremes.worst
                          ? `24h Worst: ${volatility24hExtremes.worst.code} ${volatility24hExtremes.worst.pct.toFixed(1)}%`
                          : undefined
                      }
                      footerRight={
                        volatility24hExtremes.best
                          ? `24h Best: ${volatility24hExtremes.best.code} ${volatility24hExtremes.best.pct.toFixed(2)}%`
                          : undefined
                      }
                    />
                  </div>
                )}
              </div>
            )}

            {displayedSlide === 'countries' && topCountries.length > 0 && (
              <div className="grid grid-cols-[1.35fr_1fr] gap-x-[1.15rem] items-center h-full">
                <div className="grid grid-cols-2 gap-x-[1.25rem] gap-y-[0.42rem] items-center content-center">
                  {topCountries.map((c) => {
                    const pct = Math.max(0, Math.min(100, c.percentage));
                    const barWidth = Math.max(8, Math.min(100, (pct / maxCountryPct) * 100));
                    const tone = volatilityTone(pct);
                    const barGradient = tone === 'crimson'
                      ? 'linear-gradient(90deg, #d91e3a 0%, #ff5c6c 100%)'
                      : tone === 'amber'
                        ? 'linear-gradient(90deg, #e05a14 0%, #ff9933 100%)'
                        : 'linear-gradient(90deg, #149c5e 0%, #2ee8a5 100%)';
                    const lineColor = tone === 'crimson' ? '#ff5c6c' : tone === 'amber' ? '#ff9933' : '#2ee8a5';
                    const valueColor = tone === 'crimson' ? '#ff7a88' : tone === 'amber' ? '#ffad5c' : '#6bffc8';
                    const hist = c.historyPct && c.historyPct.length >= 2 ? c.historyPct : null;
                    return (
                      <div key={c.countryCode} className="space-y-[0.14rem] min-w-0">
                        <div className="flex items-baseline justify-between gap-[0.4rem] text-deck-body">
                          <span className="text-[#f4f8fd] font-semibold leading-[1.18] truncate min-w-0">
                            {countryNameFromCode(c.countryCode)}
                            <span className="font-mono-num text-deck-detail text-[#8ea8c4] ml-[0.3rem] whitespace-nowrap">
                              {c.countryCode}
                            </span>
                          </span>
                          <span
                            className="font-mono-num text-deck-detail font-semibold shrink-0"
                            style={{ color: valueColor }}
                          >
                            {formatShortNumber(c.eventCount)} · {pct.toFixed(1)}%
                          </span>
                        </div>
                        {hist ? (
                          <CountryVolatilitySparkline
                            values={hist}
                            color={lineColor}
                            gradId={`cv-spark-${c.countryCode}`}
                          />
                        ) : (
                          <div className="h-[0.34rem] w-full rounded-full bg-[#091322] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-[width] duration-700"
                              style={{ width: `${barWidth}%`, background: barGradient }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="border-l hud-divider pl-[1.05rem] h-full min-h-0 flex flex-col justify-between min-w-0 py-[0.12rem]">
                  <MetricTrendChart
                    title="Volatility over time (24h)"
                    series={[{ label: 'Global', color: '#ff6b4a', values: volatilityHistoryPct }]}
                    unit="%"
                    decimals={1}
                    minFloor={0}
                    emptyLabel={`${volatileCountries.filter((c) => c.eventCount > 0).length} of ${volatileCountries.length} regions active`}
                    footerLeft={
                      volatility24hExtremes.worst
                        ? `Worst 24h: ${volatility24hExtremes.worst.code} ${volatility24hExtremes.worst.pct.toFixed(1)}%`
                        : `${volatileCountries.length} monitored`
                    }
                    footerRight={
                      volatility24hExtremes.best
                        ? `Best 24h: ${volatility24hExtremes.best.code} ${volatility24hExtremes.best.pct.toFixed(2)}%`
                        : ''
                    }
                  />
                </div>
              </div>
            )}

            {displayedSlide === 'rpki' && (
              <div className="grid grid-cols-[1.45fr_1fr] gap-x-[1.15rem] items-center h-full">
                <div className="flex flex-col justify-center gap-[0.68rem] min-w-0">
                  {hasV4Rpki && (
                    <RpkiRowMeter
                      protocol="IPv4"
                      accent="#19f7a8"
                      valid={rpki.validIpv4}
                      invalid={rpki.invalidIpv4}
                      notFound={rpki.notFoundIpv4}
                    />
                  )}
                  {hasV6Rpki && (
                    <RpkiRowMeter
                      protocol="IPv6"
                      accent="#5fd4ff"
                      valid={rpki.validIpv6}
                      invalid={rpki.invalidIpv6}
                      notFound={rpki.notFoundIpv6}
                    />
                  )}
                </div>

                <div className="border-l hud-divider pl-[1.05rem] h-full min-h-0 flex flex-col justify-between min-w-0 py-[0.12rem]">
                  <MetricTrendChart
                    title="RPKI Valid Share (24h)"
                    series={[
                      { label: 'v4', color: '#19f7a8', values: rpkiV4HistoryPct },
                      { label: 'v6', color: '#5fd4ff', values: rpkiV6HistoryPct, fill: false },
                    ]}
                    unit="%"
                    decimals={1}
                    minFloor={0}
                    maxCeil={100}
                    footerLeft={`${formatShortNumber(rpki.invalidIpv4 + rpki.invalidIpv6)} invalid routes`}
                    footerRight={`${formatShortNumber(rpki.validIpv4 + rpki.validIpv6)} valid`}
                  />
                </div>
              </div>
            )}

            {displayedSlide === 'ipv6' && (
              <div className="grid grid-cols-[0.88fr_1.06fr_1.06fr] gap-x-[1.05rem] items-center h-full">
                <div className="flex flex-col justify-center gap-[0.42rem] min-w-0 border-r hud-divider pr-[0.95rem] h-full">
                  <div className="flex items-baseline justify-between font-mono-num">
                    <span className="text-deck-value font-bold tracking-[0.04em] text-[#f4f8fd]">
                      Global IPv6 Share
                    </span>
                    <span className="text-deck-title font-bold text-[#76e8ff]">
                      {globalIpv6Pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-[0.48rem] w-full rounded-full bg-[#091322] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-[width] duration-700"
                      style={{
                        width: `${Math.max(4, Math.min(100, globalIpv6Pct))}%`,
                        background: 'linear-gradient(90deg, #6b52e8 0%, #76e8ff 100%)',
                        boxShadow: '0 0 10px rgba(118, 232, 255, 0.35)',
                      }}
                    />
                  </div>
                  <div className="flex items-baseline justify-between font-mono-num text-deck-label text-[#9eb6cf]">
                    <span>
                      <span className="text-[#c8b8ff] font-semibold">
                        {formatShortNumber(ipv6PrefixCount)}
                      </span>{' '}
                      IPv6
                    </span>
                    <span>
                      <span className="text-[#d5e5f5] font-semibold">
                        {formatShortNumber(ipv4PrefixCount)}
                      </span>{' '}
                      IPv4
                    </span>
                  </div>
                </div>

                <div className="flex flex-col justify-center gap-[0.38rem] min-w-0">
                  <div className="flex items-baseline justify-between font-display text-deck-label font-bold uppercase tracking-[0.06em] text-[#76e8ff]">
                    <span>Highest Adoption</span>
                    <span className="font-mono-num font-normal text-[#8ea8c4] normal-case tracking-normal">
                      prefix share
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-[0.9rem] gap-y-[0.46rem] content-center min-w-0">
                    {topIpv6Countries.map((c) => {
                      const barW = Math.max(8, Math.min(100, (c.sharePct / maxIpv6CountryPct) * 100));
                      return (
                        <div key={c.countryCode} className="space-y-[0.16rem] min-w-0">
                          <div className="flex items-baseline justify-between gap-[0.35rem] text-deck-detail">
                            <span className="text-[#f4f8fd] font-semibold leading-[1.18] truncate min-w-0">
                              {countryNameFromCode(c.countryCode)}
                              <span className="font-mono-num text-deck-label text-[#8ea8c4] ml-[0.25rem] whitespace-nowrap">
                                {c.countryCode}
                              </span>
                            </span>
                            <span className="font-mono-num text-deck-detail font-semibold text-[#76e8ff] shrink-0">
                              {c.sharePct.toFixed(1)}%
                            </span>
                          </div>
                          <div className="h-[0.28rem] w-full rounded-full bg-[#091322] overflow-hidden">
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

                <div className="border-l hud-divider pl-[1.05rem] flex flex-col justify-center gap-[0.38rem] min-w-0 h-full">
                  <div className="flex items-baseline justify-between font-display text-deck-label font-bold uppercase tracking-[0.06em] text-[#ff9e64]">
                    <span>Lowest Adoption</span>
                    <span className="font-mono-num font-normal text-[#8ea8c4] normal-case tracking-normal">
                      500+ prefixes
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-[0.9rem] gap-y-[0.46rem] content-center min-w-0">
                    {worstIpv6Countries.map((c) => {
                      const barW = Math.max(4, Math.min(100, (c.sharePct / maxIpv6CountryPct) * 100));
                      return (
                        <div key={c.countryCode} className="space-y-[0.16rem] min-w-0">
                          <div className="flex items-baseline justify-between gap-[0.35rem] text-deck-detail">
                            <span className="text-[#f4f8fd] font-semibold leading-[1.18] truncate min-w-0">
                              {countryNameFromCode(c.countryCode)}
                              <span className="font-mono-num text-deck-label text-[#8ea8c4] ml-[0.25rem] whitespace-nowrap">
                                {c.countryCode}
                              </span>
                            </span>
                            <span className="font-mono-num text-deck-detail font-semibold text-[#ff9e64] shrink-0">
                              {c.sharePct.toFixed(1)}%
                            </span>
                          </div>
                          <div className="h-[0.28rem] w-full rounded-full bg-[#091322] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-[width] duration-700"
                              style={{
                                width: `${barW}%`,
                                background: 'linear-gradient(90deg, #ff5d5d 0%, #ff9e64 100%)',
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {displayedSlide === 'backbone' && (
              regionalBackbone.length > 0 || !hasBackbone ? (
                <div className="grid grid-cols-[1.65fr_1fr] gap-x-[1.05rem] items-center h-full">
                  <BackboneDiagram />

                  <div className="border-l hud-divider pl-[1rem] h-full flex flex-col justify-between py-[0.08rem] min-w-0 font-mono-num">
                    <div className="grid grid-cols-2 gap-x-[0.8rem] gap-y-[0.28rem] pb-[0.24rem]">
                      <div className="min-w-0">
                        <div className="text-deck-label uppercase tracking-[0.05em] text-[#8ea8c4]">Subsea Cables</div>
                        <div className="text-deck-emphasis font-bold text-[#6ce0ff] leading-tight">
                          {backboneTotals.cables > 0 ? backboneTotals.cables.toLocaleString('en-US') : '609'}
                          <span className="text-deck-label font-normal text-[#9eb6cf] ml-[0.28rem]">
                            / {backboneTotals.landings > 0 ? backboneTotals.landings.toLocaleString('en-US') : '1,780'} landings
                          </span>
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-deck-label uppercase tracking-[0.05em] text-[#8ea8c4]">IXP Peering</div>
                        <div className="text-deck-emphasis font-bold text-[#c8a6ff] leading-tight">
                          {backboneTotals.capacityTbps > 0 ? `${Math.round(backboneTotals.capacityTbps).toLocaleString('en-US')} Tbps` : '—'}
                        </div>
                      </div>
                    </div>

                    {upstreamTransits.length > 0 && (
                      <div className="flex-1 border-t hud-divider flex items-center justify-between gap-[0.4rem] text-deck-detail">
                        <span className="text-[#8ea8c4] text-deck-label uppercase shrink-0">Top Transit</span>
                        <span className="text-[#eef5fd] font-semibold truncate">
                          {upstreamTransits[0].asName || `AS${upstreamTransits[0].asn}`}
                        </span>
                        <span className="text-[#d4a6ff] font-bold shrink-0">
                          {upstreamTransits[0].percentage.toFixed(1)}%
                        </span>
                      </div>
                    )}

                    <div className="pt-[0.22rem] border-t hud-divider flex items-center justify-between gap-[0.45rem] text-deck-label text-[#9eb6cf]">
                      {maxPrependedPath ? (
                        <span className="truncate">
                          Max prepend: <strong className="text-[#ffda85]">{maxPrependedPath.prependCount}x</strong> ({maxPrependedPath.pathLength} hops)
                        </span>
                      ) : (
                        <span className="truncate">
                          {backboneTotals.members.toLocaleString('en-US')} IXP members
                        </span>
                      )}
                      {largestOrgName && largestOrgIpv4Count > 0n && (
                        <span className="shrink-0 text-[#76e8ff] font-semibold">
                          {formatShortNumber(largestOrgIpv4Count)} top org
                        </span>
                      )}
                    </div>
                  </div>
                </div>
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
