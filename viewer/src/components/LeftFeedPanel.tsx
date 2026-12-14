import { useEffect, useState } from 'react';
import { RPKIStatus } from '../gen/livemap/v1/livemap_pb';
import { formatShortNumber } from '../engine/classifications';
import { formatOutageCause } from './CloudflareOutageOverlay';
import {
  countryNameFromCode,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
  type TelemetrySnapshot,
} from '../grpc/liveMapClient';

interface LeftFeedPanelProps {
  telemetry: TelemetrySnapshot;
}

type FeedView = 'anomalies' | 'cloudflare' | 'flappiest' | 'countries' | 'backbone';

function formatElapsed(isoDate: string, nowMs: number): string {
  const start = Date.parse(isoDate);
  if (Number.isNaN(start)) return '';
  const diffMin = Math.max(1, Math.floor((nowMs - start) / 60_000));
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 48) return `${hrs}h ${diffMin % 60}m`;
  return `${Math.floor(hrs / 24)}d`;
}

function RpkiPill({ status }: { status?: RPKIStatus }) {
  if (!status) return null;
  if (status === RPKIStatus.RPKI_STATUS_VALID) {
    return (
      <span className="font-mono-num text-[0.68rem] font-bold px-[0.34rem] py-[0.06rem] rounded-[0.18rem] bg-[#00f5a0]/18 text-[#59ffc4] border border-[#00f5a0]/35 shrink-0">
        VALID
      </span>
    );
  }
  if (status === RPKIStatus.RPKI_STATUS_INVALID) {
    return (
      <span className="font-mono-num text-[0.68rem] font-bold px-[0.34rem] py-[0.06rem] rounded-[0.18rem] bg-[#ff3870]/22 text-[#ff82a5] border border-[#ff3870]/45 shrink-0">
        INVALID
      </span>
    );
  }
  return (
    <span className="font-mono-num text-[0.68rem] font-bold px-[0.34rem] py-[0.06rem] rounded-[0.18rem] bg-white/10 text-[#b6cadf] border border-white/16 shrink-0">
      UNKNOWN
    </span>
  );
}

function AnomalyRow({ item }: { item: CriticalAnomalyItem }) {
  return (
    <div className="py-[0.52rem] border-b hud-divider last:border-b-0">
      <div className="flex items-center justify-between gap-[0.55rem]">
        <div className="flex items-center gap-[0.45rem] shrink-0">
          <span
            className="inline-block w-[0.5rem] h-[0.5rem] rounded-full shrink-0"
            style={{
              backgroundColor: item.resolved ? '#00f5a0' : item.uiHex,
              boxShadow: `0 0 9px ${item.resolved ? '#00f5a0' : item.uiHex}`,
            }}
          />
          <span
            className="font-mono-num text-[0.8rem] font-bold tracking-[0.05em]"
            style={{ color: item.resolved ? '#59ffc4' : item.uiHex }}
          >
            {item.resolved ? `RESOLVED · ${item.typeLabel}` : item.typeLabel}
          </span>
        </div>
        <span className="font-mono-num text-[0.76rem] font-semibold text-[#84e3ff] truncate">
          {item.impactLine}
        </span>
      </div>

      <div className="mt-[0.3rem] space-y-[0.2rem] pl-[0.95rem] text-[0.84rem]">
        <div className="flex items-center gap-[0.42rem] min-w-0">
          <span className="text-[#a5bdd6] text-[0.76rem] font-medium shrink-0">
            {item.detailLabel}:
          </span>
          <RpkiPill status={item.victimRpki} />
          <span className="text-[#f4f8fd] font-semibold truncate min-w-0">{item.detailValue}</span>
        </div>

        {item.secondaryValue && (
          <div className="flex items-center gap-[0.42rem] min-w-0">
            <span className="text-[#a5bdd6] text-[0.76rem] font-medium shrink-0">
              {item.secondaryLabel}:
            </span>
            <RpkiPill status={item.leakerRpki} />
            <span className="text-[#ffda85] font-semibold truncate min-w-0">
              {item.secondaryValue}
            </span>
          </div>
        )}

        {item.prefixesSummary && (
          <div className="font-mono-num text-[0.74rem] text-[#b0c5db] truncate">
            {item.prefixesSummary}
          </div>
        )}
      </div>
    </div>
  );
}

function CloudflareOutageRow({ item, nowMs }: { item: CloudflareOutageItem; nowMs: number }) {
  const locText =
    item.locations.length > 0
      ? item.locations.map(countryNameFromCode).slice(0, 2).join(', ')
      : item.scope || 'Global';

  const asnText =
    item.asns.length > 0
      ? item.asName
        ? `AS${item.asns[0]} ${item.asName}`
        : `AS${item.asns[0]}`
      : '';

  const elapsed = formatElapsed(item.ongoing ? item.startDate : item.endDate || item.startDate, nowMs);

  return (
    <div className="py-[0.52rem] border-b hud-divider last:border-b-0">
      <div className="flex items-center justify-between gap-[0.55rem]">
        <div className="flex items-center gap-[0.45rem] min-w-0">
          <span
            className="inline-block w-[0.5rem] h-[0.5rem] rounded-full shrink-0"
            style={{
              backgroundColor: item.ongoing ? '#ff8533' : '#7b92ab',
              boxShadow: item.ongoing ? '0 0 9px #ff8533' : 'none',
            }}
          />
          <span
            className="font-mono-num text-[0.76rem] font-bold tracking-[0.05em] truncate"
            style={{ color: item.ongoing ? '#ffae70' : '#a8bfd6' }}
          >
            {item.ongoing ? 'ONGOING' : 'RESOLVED'} · {formatOutageCause(item.outageCause)}
          </span>
        </div>
        {elapsed && (
          <span className="font-mono-num text-[0.74rem] font-medium text-[#b0c5db] shrink-0">
            {item.ongoing ? elapsed : `${elapsed} ago`}
          </span>
        )}
      </div>

      <div className="mt-[0.26rem] pl-[0.95rem] space-y-[0.16rem]">
        <div className="text-[0.86rem] font-semibold text-[#f4f8fd] truncate">
          {locText}
          {item.scope && item.scope.toLowerCase() !== locText.toLowerCase() ? (
            <span className="text-[#b6cae0] font-normal"> · {item.scope}</span>
          ) : null}
        </div>
        {asnText && (
          <div className="font-mono-num text-[0.76rem] font-medium text-[#ffda85] truncate">
            {asnText}
          </div>
        )}
        {item.description && (
          <div className="text-[0.76rem] text-[#aec3d9] truncate">{item.description}</div>
        )}
      </div>
    </div>
  );
}

export function LeftFeedPanel({ telemetry }: LeftFeedPanelProps) {
  const {
    anomalies,
    cloudflareOutages,
    flappiestNetworks,
    volatileCountries,
    upstreamTransits,
    maxPrependedPath,
    largestOrgName,
    largestOrgIpv4Count,
    ipv4PrefixCount,
    ipv6PrefixCount,
    lastAnomalyAddedAtMs,
    flappiestChangedAtMs,
  } = telemetry;

  const totalPrefixes = ipv4PrefixCount + ipv6PrefixCount;
  const ipv6SharePct = totalPrefixes > 0 ? (ipv6PrefixCount / totalPrefixes) * 100 : 0;
  const hasBackbone =
    upstreamTransits.length > 0 ||
    maxPrependedPath !== null ||
    (largestOrgName.length > 0 && largestOrgIpv4Count > 0n);
  const activeCloudflare = cloudflareOutages.filter((o) => o.ongoing);
  const featuredCloudflare = activeCloudflare.slice(0, 3);
  const featuredBgpAnomalies = anomalies.slice(0, Math.max(0, 3 - featuredCloudflare.length));
  const hasMajorAnomalies = featuredCloudflare.length > 0 || featuredBgpAnomalies.length > 0;
  const hasExtraCloudflareView =
    cloudflareOutages.some((o) => !o.ongoing) || activeCloudflare.length > 3;

  const [activeView, setActiveView] = useState<FeedView>('anomalies');
  const [fading, setFading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const available: FeedView[] = [];
    if (hasMajorAnomalies) available.push('anomalies');
    if (hasExtraCloudflareView) available.push('cloudflare');
    if (flappiestNetworks.length > 0) available.push('flappiest');
    if (volatileCountries.length > 0) available.push('countries');
    if (hasBackbone) available.push('backbone');
    if (available.length === 0) return;

    const isDemo = telemetry.connectionState === 'demo';
    const rotateMs = isDemo ? 10_000 : 24_000;
    const priorityHoldMs = isDemo ? 7_000 : 15_000;

    const recentAnomaly =
      hasMajorAnomalies && Date.now() - lastAnomalyAddedAtMs < priorityHoldMs;
    if (recentAnomaly && activeView !== 'anomalies') {
      setActiveView('anomalies');
      return;
    }

    if (!available.includes(activeView)) {
      setActiveView(available[0]);
      return;
    }

    if (available.length === 1) return;

    let fadeTimer: number | undefined;
    const timer = window.setInterval(() => {
      if (hasMajorAnomalies && Date.now() - lastAnomalyAddedAtMs < priorityHoldMs) {
        return;
      }
      setFading(true);
      fadeTimer = window.setTimeout(() => {
        setActiveView((curr) => {
          const idx = available.indexOf(curr);
          return available[(idx + 1) % available.length];
        });
        setFading(false);
      }, 320);
    }, rotateMs);

    return () => {
      window.clearInterval(timer);
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
    };
  }, [
    telemetry.connectionState,
    hasMajorAnomalies,
    hasExtraCloudflareView,
    flappiestNetworks.length,
    volatileCountries.length,
    hasBackbone,
    lastAnomalyAddedAtMs,
    activeView,
  ]);

  const hasAnything =
    hasMajorAnomalies ||
    hasExtraCloudflareView ||
    flappiestNetworks.length > 0 ||
    volatileCountries.length > 0 ||
    hasBackbone;
  if (!hasAnything) return null;

  const isFlappyAnimating =
    activeView === 'flappiest' &&
    flappiestChangedAtMs > 0 &&
    nowMs - flappiestChangedAtMs < 3000;

  const title =
    activeView === 'anomalies'
      ? 'Major Routing Anomalies'
      : activeView === 'cloudflare'
        ? 'Cloudflare Radar Outages'
        : activeView === 'flappiest'
          ? 'Top Flappiest Networks (24H)'
          : activeView === 'countries'
            ? 'Regional Route Volatility'
            : 'Global Backbone Insights';

  const dotColor =
    activeView === 'anomalies'
      ? '#ff475c'
      : activeView === 'cloudflare'
        ? '#ff8533'
        : activeView === 'flappiest'
          ? '#ffa033'
          : activeView === 'countries'
            ? '#ff6b4a'
            : '#c285ff';

  return (
    <section
      className="hud-panel rounded-[0.5rem] px-[1.05rem] py-[0.7rem] w-[29rem] max-h-[22rem] flex flex-col overflow-hidden transition-opacity duration-300"
      style={{ opacity: fading ? 0 : 1 }}
    >
      <div className="flex items-center justify-between pb-[0.52rem] mb-[0.35rem] border-b hud-divider shrink-0">
        <div className="flex items-center gap-[0.55rem]">
          <span
            className="w-[0.52rem] h-[0.52rem] rounded-full"
            style={{ backgroundColor: dotColor, boxShadow: `0 0 9px ${dotColor}` }}
          />
          <h2 className="font-display font-bold tracking-[0.07em] text-[1.12rem] uppercase text-[#f4f8fd] leading-none">
            {title}
          </h2>
        </div>

        <div className="flex items-center gap-[0.34rem]">
          {(['anomalies', 'cloudflare', 'flappiest', 'countries', 'backbone'] as FeedView[]).map((v) => {
            const exists =
              (v === 'anomalies' && hasMajorAnomalies) ||
              (v === 'cloudflare' && hasExtraCloudflareView) ||
              (v === 'flappiest' && flappiestNetworks.length > 0) ||
              (v === 'countries' && volatileCountries.length > 0) ||
              (v === 'backbone' && hasBackbone);
            if (!exists) return null;
            return (
              <span
                key={v}
                className="h-[0.28rem] rounded-full transition-all duration-300"
                style={{
                  width: activeView === v ? '1.05rem' : '0.32rem',
                  backgroundColor: activeView === v ? dotColor : 'rgba(154, 192, 230, 0.34)',
                }}
              />
            );
          })}
        </div>
      </div>

      <div className="overflow-hidden flex-1 min-h-0">
        {activeView === 'anomalies' && (
          <div className="flex flex-col">
            {featuredCloudflare.map((item) => (
              <CloudflareOutageRow key={item.id} item={item} nowMs={nowMs} />
            ))}
            {featuredBgpAnomalies.map((item) => (
              <AnomalyRow key={item.id} item={item} />
            ))}
          </div>
        )}

        {activeView === 'cloudflare' && (
          <div className="flex flex-col">
            {cloudflareOutages.slice(0, 3).map((item) => (
              <CloudflareOutageRow key={item.id} item={item} nowMs={nowMs} />
            ))}
          </div>
        )}

        {activeView === 'flappiest' && (
          <div className="relative">
            {isFlappyAnimating ? (
              <div className="h-[11.5rem] flex flex-col items-center justify-center gap-[0.65rem]">
                <img
                  src="/assets/flappy.png"
                  alt="New flappiest network leader"
                  className="w-[3.6rem] h-auto animate-flappy-hop drop-shadow-[0_0_12px_rgba(255,160,51,0.5)]"
                />
                <span className="font-mono-num text-[0.84rem] font-bold text-[#ffca7a] tracking-[0.06em]">
                  NEW #1 FLAPPIEST NETWORK · AS{flappiestNetworks[0]?.asn}
                </span>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-[rgba(132,180,230,0.16)]">
                {flappiestNetworks.slice(0, 4).map((net, idx) => (
                  <div key={`${net.asn}-${net.prefix}-${idx}`} className="py-[0.46rem]">
                    <div className="flex items-baseline justify-between gap-[0.55rem]">
                      <span className="font-mono-num text-[0.86rem] font-bold text-[#f4f8fd] truncate">
                        <span className="text-[#9cb5cf] mr-[0.4rem]">{idx + 1}.</span>
                        {net.prefix || `AS${net.asn}`}
                      </span>
                      <span className="font-mono-num text-[0.8rem] font-semibold text-[#ffc56b] shrink-0">
                        {formatShortNumber(net.flapCount)} flaps
                        {net.eventRate >= 0.05 ? ` (${net.eventRate.toFixed(1)}/s)` : ''}
                      </span>
                    </div>
                    <div className="text-[0.8rem] text-[#b6cae0] pl-[1.3rem] truncate mt-[0.1rem]">
                      {net.networkName && net.networkName !== `AS${net.asn}`
                        ? `${net.networkName} (AS${net.asn})`
                        : `AS${net.asn}`}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeView === 'countries' && (
          <div className="flex flex-col gap-[0.55rem] py-[0.35rem]">
            {volatileCountries.slice(0, 4).map((c) => {
              const pct = Math.max(0, Math.min(100, c.percentage));
              const barWidth = Math.max(4, pct);
              const barGradient =
                pct >= 50
                  ? 'linear-gradient(90deg, #d91e3a 0%, #ff5c6c 100%)'
                  : pct >= 20
                    ? 'linear-gradient(90deg, #e05a14 0%, #ff9933 100%)'
                    : 'linear-gradient(90deg, #c98218 0%, #ffca57 100%)';
              const valueColor =
                pct >= 50 ? '#ff7a88' : pct >= 20 ? '#ffad5c' : '#ffd57a';
              return (
                <div key={c.countryCode} className="space-y-[0.22rem]">
                  <div className="flex items-baseline justify-between text-[0.86rem]">
                    <span className="text-[#f4f8fd] font-semibold">
                      {countryNameFromCode(c.countryCode)}
                      <span className="font-mono-num text-[0.74rem] text-[#9eb6cf] ml-[0.4rem]">
                        {c.countryCode}
                      </span>
                    </span>
                    <span
                      className="font-mono-num text-[0.82rem] font-semibold"
                      style={{ color: valueColor }}
                    >
                      {formatShortNumber(c.eventCount)} · {pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-[0.36rem] w-full rounded-full bg-[#091322] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-[width] duration-700"
                      style={{
                        width: `${barWidth}%`,
                        background: barGradient,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {activeView === 'backbone' && (
          <div className="flex flex-col gap-[0.42rem] py-[0.18rem]">
            {upstreamTransits.length > 0 && (
              <div className="flex flex-col gap-[0.38rem]">
                <div className="font-mono-num text-[0.68rem] font-bold tracking-[0.06em] text-[#a5bdd6] uppercase">
                  Top Upstream Transits
                </div>
                {upstreamTransits.slice(0, 3).map((t) => {
                  const maxTransitPct = Math.max(1, upstreamTransits[0]?.percentage ?? 1);
                  const barWidth = Math.max(10, Math.min(100, (t.percentage / maxTransitPct) * 100));
                  return (
                    <div key={t.asn} className="space-y-[0.14rem]">
                      <div className="flex items-baseline justify-between gap-[0.5rem] text-[0.8rem]">
                        <span className="text-[#f4f8fd] font-semibold truncate">
                          {t.asName || `AS${t.asn}`}
                          <span className="font-mono-num text-[0.7rem] text-[#9eb6cf] ml-[0.35rem]">
                            AS{t.asn}
                          </span>
                        </span>
                        <span className="font-mono-num text-[0.76rem] font-semibold text-[#d4a6ff] shrink-0">
                          {t.percentage.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-[0.26rem] w-full rounded-full bg-[#091322] overflow-hidden">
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
            )}

            <div
              className={`flex flex-col divide-y divide-[rgba(132,180,230,0.14)]${
                upstreamTransits.length > 0 ? ' border-t hud-divider pt-[0.12rem]' : ''
              }`}
            >
              {maxPrependedPath && (
                <div className="py-[0.32rem]">
                  <div className="flex items-baseline justify-between gap-[0.5rem]">
                    <span className="font-mono-num text-[0.68rem] font-bold tracking-[0.05em] text-[#a5bdd6] uppercase">
                      Longest AS-Path Prepend
                    </span>
                    <span className="font-mono-num text-[0.74rem] font-bold text-[#ffda85] shrink-0">
                      {maxPrependedPath.prependCount}x ({maxPrependedPath.pathLength} hops)
                    </span>
                  </div>
                  <div className="text-[0.78rem] text-[#eef5fd] font-medium truncate mt-[0.08rem]">
                    AS{maxPrependedPath.asn}
                    {maxPrependedPath.asName ? ` ${maxPrependedPath.asName}` : ''} ·{' '}
                    <span className="font-mono-num text-[#9edfff]">{maxPrependedPath.prefix}</span>
                  </div>
                </div>
              )}

              {largestOrgName && largestOrgIpv4Count > 0n && (
                <div className="py-[0.32rem]">
                  <div className="flex items-baseline justify-between gap-[0.5rem]">
                    <span className="font-mono-num text-[0.68rem] font-bold tracking-[0.05em] text-[#a5bdd6] uppercase">
                      Largest IPv4 Holder
                    </span>
                    <span className="font-mono-num text-[0.74rem] font-bold text-[#6ce0ff] shrink-0">
                      {formatShortNumber(largestOrgIpv4Count)} IPs
                    </span>
                  </div>
                  <div className="text-[0.78rem] text-[#eef5fd] font-medium truncate mt-[0.08rem]">
                    {largestOrgName}
                  </div>
                </div>
              )}

              {totalPrefixes > 0 && (
                <div className="py-[0.32rem]">
                  <div className="flex items-baseline justify-between gap-[0.5rem]">
                    <span className="font-mono-num text-[0.68rem] font-bold tracking-[0.05em] text-[#a5bdd6] uppercase">
                      IPv6 Routing Table Share
                    </span>
                    <span className="font-mono-num text-[0.74rem] font-bold text-[#59ffc4] shrink-0">
                      {ipv6SharePct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="font-mono-num text-[0.74rem] text-[#b6cae0] truncate mt-[0.08rem]">
                    {formatShortNumber(ipv6PrefixCount)} IPv6 / {formatShortNumber(totalPrefixes)}{' '}
                    total prefixes
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
