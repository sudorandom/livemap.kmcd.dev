import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { consolidateCloudflareOutages } from '../engine/outageGrouping';
import {
  AlertType,
  Classification,
  LiveMapService,
  RPKIStatus,
  type Alert,
  type CloudflareOutage,
  type FlappiestNetworkStats,
  type FlappingCountry,
  type GetRecentVulnerabilitiesResponse,
  type GetSummaryResponse,
  type MetricHistoryPoint,
  type MitigationBreakdown,
  type MitigationMarker,
  type MitigationCountry,
} from '../gen/livemap/v1/livemap_pb';
import {
  formatShortNumber,
  getClassificationMeta,
  normalizeClassification,
  SUMMARY_DISPLAY_ORDER,
} from '../engine/classifications';
import type { PulseSmoothingBuffer } from '../engine/pulseBuffer';
import type { PulseShape } from '../renderer/WebGLMapRenderer';
import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'demo';

export interface ClassificationSummaryRow {
  type: Classification;
  name: string;
  uiHex: string;
  shape: PulseShape;
  priority: number;
  rate: number;
  asnCount: number;
  ipv4PrefixCount: number;
  ipv4Count: bigint;
  ipv6PrefixCount: number;
  totalCount: bigint;
}

export interface RpkiSnapshot {
  validIpv4: bigint;
  invalidIpv4: bigint;
  notFoundIpv4: bigint;
  validIpv6: bigint;
  invalidIpv6: bigint;
  notFoundIpv6: bigint;
}

export interface CriticalAnomalyItem {
  id: string;
  timestampMs: number;
  classification: Classification;
  typeLabel: string;
  impactLine: string;
  detailLabel: string;
  detailValue: string;
  locationSummary?: string;
  secondaryLabel?: string;
  secondaryValue?: string;
  leakerRpki?: RPKIStatus;
  victimRpki?: RPKIStatus;
  prefixesSummary?: string;
  uiHex: string;
  priority: number;
  resolved: boolean;
  lat?: number;
  lon?: number;
  shortLabel?: string;
  alertType?: AlertType;
  asn?: number;
  asnCount?: number;
  countryCode?: string;
  impactedIpv4Ips?: number;
  impactedIpv6Prefixes?: number;
}

export interface RateHistoryPoint {
  total: number;
  hunting: number;
}

export interface EventSourceStat {
  source: string;
  messagesPerSecond: number;
  totalCount: bigint;
}

export interface MaxPrependInfo {
  asn: number;
  asName: string;
  prefix: string;
  pathLength: number;
  prependCount: number;
}

export interface VolatileCountryItem {
  totalCount: number;
  countryCode: string;
  eventCount: number;
  percentage: number;
  historyPct?: number[];
}

export interface CountryNetworkStatItem {
  countryCode: string;
  rpkiValid: number;
  rpkiInvalid: number;
  rpkiNotFound: number;
  ipv4Prefixes: number;
  ipv6Prefixes: number;
}

export interface PeeringHubItem {
  city: string;
  country: string;
  region: string;
  lat: number;
  lon: number;
  capacityTbps: number;
  memberCount: number;
  facilityCount: number;
}

export interface RegionalBackboneItem {
  region: string;
  peeringCapacityTbps: number;
  peeringMembers: number;
  facilityCount: number;
  submarineCables: number;
  landingPoints: number;
}

export interface UpstreamTransitItem {
  asn: number;
  asName: string;
  routeCount: number;
  percentage: number;
}

export interface CloudflareOutageItem {
  id: string;
  source: string;
  outageCause: string;
  outageType: string;
  scope: string;
  description: string;
  locations: string[];
  asns: number[];
  asName: string;
  startDate: string;
  endDate: string;
  ongoing: boolean;
  lat?: number;
  lon?: number;
  city?: string;
  country?: string;
}

export const DEFAULT_FLAPPING_MIN_COUNT = 5;
export const DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT = 30;

export interface MetricHistoryItem {
  timestamp: number;
  ipv4Prefixes: number;
  ipv6Prefixes: number;
  rpkiValidIpv4: bigint;
  rpkiInvalidIpv4: bigint;
  rpkiNotFoundIpv4: bigint;
  rpkiValidIpv6: bigint;
  rpkiInvalidIpv6: bigint;
  rpkiNotFoundIpv6: bigint;
  globalVolatilityPct: number;
  worstCountryCode: string;
  worstCountryPct: number;
  bestCountryCode: string;
  bestCountryPct: number;
  mitigationPrefixes: number;
  mitigationAsns: number;
  flappingAsns: number;
  flappingCycles5m: number;
}

export interface SeizedAsnItem {
  asn: number;
  name: string;
  prefixCount: number;
  ipv4Ips?: number;
  totalIpv4Ips?: number;
  totalPrefixes?: number;
  seizedPct?: number;
  seizedAtTs?: number;
}

export interface SeizureLocationItem {
  city: string;
  country: string;
  lat: number;
  lon: number;
  prefixCount: number;
}

export interface DnsSeizedDomainItem {
  domain: string;
  tld: string;
  nameserver: string;
  agency: string;
  agencyCountry: string;
  firstSeenTs: number;
  lastSeenTs: number;
  rdapStatus: string;
  rdapUpdatedTs: number;
  trafficRank: number;
}

export interface DnsSeizureAgencyItem {
  agency: string;
  agencyCountry: string;
  domainCount: number;
  tlds: string[];
  nameservers: string[];
  latestSeizedTs: number;
  lat: number;
  lon: number;
  city: string;
}

export interface SeizureItem {
  id: string;
  agencyAsn: number;
  agencyName: string;
  agencyOrg: string;
  agencyCountry: string;
  seizedAsns: SeizedAsnItem[];
  prefixCount: number;
  ipv4Ips: number;
  ipv6Prefixes: number;
  countries: string[];
  locations: SeizureLocationItem[];
  samplePrefixes: string[];
  confidence: string;
  evidence: string[];
  rdapUrls: string[];
  firstSeenTs: number;
  lastSeenTs: number;
  rdapCheckedTs: number;
  seizedAtTs?: number;
}

export interface TelemetrySnapshot {
  connectionState: ConnectionState;
  endpoint: string;
  messagesPerSecond: number;
  asnCount: number;
  ipv4PrefixCount: number;
  ipv6PrefixCount: number;
  ipv4Count: bigint;
  loadingHistorical: boolean;
  maxLagSeconds: number;
  rows: ClassificationSummaryRow[];
  rpki: RpkiSnapshot;
  flappiestNetworks: FlappiestNetworkStats[];
  flappingCountries: FlappingCountry[];
  flappingNetworkCount: number | undefined;
  flappingMinCount: number;
  flappingHalfHourMinCount: number;
  flappiestChangedAtMs: number;
  topFlappiestAsn: number;
  anomalies: CriticalAnomalyItem[];
  mitigations: MitigationMarker[];
  mitigationCountries: MitigationCountry[];
  mitigationPrefixCount: number | undefined;
  mitigationBreakdown?: MitigationBreakdown;
  lastAnomalyAddedAtMs: number;
  volatileCountries: VolatileCountryItem[];
  countryNetworkStats: CountryNetworkStatItem[];
  peeringHubs: PeeringHubItem[];
  regionalBackbone: RegionalBackboneItem[];
  upstreamTransits: UpstreamTransitItem[];
  maxPrependedPath: MaxPrependInfo | null;
  largestOrgName: string;
  largestOrgIpv4Count: bigint;
  rateHistory: RateHistoryPoint[];
  metricHistory: MetricHistoryItem[];
  sourceStats: EventSourceStat[];
  vulnerabilityCatalog: Pick<GetRecentVulnerabilitiesResponse, 'vulnerabilities' | 'weekly' | 'updatedAt' | 'refreshFailed'> | null;
  cloudflareOutages: CloudflareOutageItem[];
  cloudflareConfigured: boolean;
  cloudflareUpdatedAt: number;
  cloudflareLastErrorAt: number;
  cloudflareRpcError: boolean;
  seizures: SeizureItem[];
  dnsSeizureAgencies: DnsSeizureAgencyItem[];
  dnsSeizedDomains: DnsSeizedDomainItem[];
  dnsZonesScanned: number;
  dnsLastScanTs: number;
  latencyHubs: LatencyHubItem[];
  latencyLinks: LatencyLinkItem[];
  latencyUpdatedAt: number;
  latencySource: string;
}

export interface LatencyHubItem {
  id: string;
  city: string;
  country: string;
  region: string;
  lat: number;
  lon: number;
}

export interface LatencyLinkItem {
  fromId: string;
  toId: string;
  fromCity: string;
  toCity: string;
  fromCountry: string;
  toCountry: string;
  fromRegion: string;
  toRegion: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  rttMs: number;
  distanceKm: number;
  fiberFloorMs: number;
  vacuumFloorMs: number;
  fiberRatio: number;
  sampleCount: number;
  measuredAt: number;
  inMesh: boolean;
}

export function createInitialTelemetry(endpoint: string, isDemo: boolean): TelemetrySnapshot {
  return {
    connectionState: isDemo ? 'demo' : 'connecting',
    endpoint,
    messagesPerSecond: 0,
    asnCount: 0,
    ipv4PrefixCount: 0,
    ipv6PrefixCount: 0,
    ipv4Count: 0n,
    loadingHistorical: false,
    maxLagSeconds: 0,
    rows: SUMMARY_DISPLAY_ORDER.map((type) => {
      const meta = getClassificationMeta(type);
      return {
        type,
        name: meta.name,
        uiHex: meta.uiHex,
        shape: meta.shape,
        priority: meta.priority,
        rate: 0,
        asnCount: 0,
        ipv4PrefixCount: 0,
        ipv4Count: 0n,
        ipv6PrefixCount: 0,
        totalCount: 0n,
      };
    }),
    rpki: {
      validIpv4: 0n,
      invalidIpv4: 0n,
      notFoundIpv4: 0n,
      validIpv6: 0n,
      invalidIpv6: 0n,
      notFoundIpv6: 0n,
    },
    flappiestNetworks: [],
    flappingCountries: [],
    flappingNetworkCount: undefined,
    flappingMinCount: DEFAULT_FLAPPING_MIN_COUNT,
    flappingHalfHourMinCount: DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT,
    flappiestChangedAtMs: 0,
    topFlappiestAsn: 0,
    anomalies: [],
    mitigations: [],
    mitigationCountries: [],
    mitigationPrefixCount: undefined,
    lastAnomalyAddedAtMs: 0,
    volatileCountries: [],
    countryNetworkStats: [],
    peeringHubs: [],
    regionalBackbone: [],
    upstreamTransits: [],
    maxPrependedPath: null,
    largestOrgName: '',
    largestOrgIpv4Count: 0n,
    rateHistory: [],
    metricHistory: [],
    sourceStats: [],
    vulnerabilityCatalog: null,
    cloudflareOutages: [],
    cloudflareConfigured: false,
    cloudflareUpdatedAt: 0,
    cloudflareLastErrorAt: 0,
    cloudflareRpcError: false,
    seizures: [],
    dnsSeizureAgencies: [],
    dnsSeizedDomains: [],
    dnsZonesScanned: 0,
    dnsLastScanTs: 0,
    latencyHubs: [],
    latencyLinks: [],
    latencyUpdatedAt: 0,
    latencySource: '',
  };
}

// Zero pairs are protobuf defaults. A single zero is valid on the equator or prime meridian.
export function hasAlertCoordinates(point: { lat?: number; lon?: number }): point is { lat: number; lon: number } {
  const { lat, lon } = point;
  return lat !== undefined && lon !== undefined && Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);
}

export function mapCloudflareOutage(o: CloudflareOutage): CloudflareOutageItem {
  return {
    id: o.id,
    source: o.source,
    outageCause: o.outageCause,
    outageType: o.outageType,
    scope: o.scope,
    description: o.description,
    locations: o.locations,
    asns: o.asns,
    asName: o.asName,
    startDate: o.startDate,
    endDate: o.endDate,
    ongoing: o.ongoing,
    lat: hasAlertCoordinates(o) ? o.lat : undefined,
    lon: hasAlertCoordinates(o) ? o.lon : undefined,
    city: o.city || undefined,
    country: o.country || undefined,
  };
}

const REGION_DISPLAY =
  typeof Intl !== 'undefined' && 'DisplayNames' in Intl
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

/**
 * Extracts the ISO-3166-1 alpha-2 country code from either a plain country code ("CO")
 * or an ISO-3166-2 subdivision code ("CO-DC", "US-CA").
 */
export function extractCountryCode(code: string): string {
  if (!code) return '';
  const trimmed = code.trim().toUpperCase();
  const dashIdx = trimmed.indexOf('-');
  return dashIdx > 0 ? trimmed.slice(0, dashIdx) : trimmed;
}

const COUNTRY_NAME_OVERRIDES: Record<string, string> = {
  PS: 'Palestine',
};

export function countryNameFromCode(code: string): string {
  if (!code) return 'Unknown';
  const base = extractCountryCode(code);
  if (COUNTRY_NAME_OVERRIDES[base]) {
    return COUNTRY_NAME_OVERRIDES[base];
  }
  try {
    return REGION_DISPLAY?.of(base) ?? base;
  } catch {
    return base;
  }
}

const BGP_WARNING_TTL_MS = 3 * 60 * 1000;
const BGP_RECONCILE_GRACE_MS = 40 * 1000;

export function mapSummaryResponse(
  resp: GetSummaryResponse,
  prev: TelemetrySnapshot,
  nowMs: number,
): TelemetrySnapshot {
  const rowMap = new Map<Classification, ClassificationSummaryRow>();
  for (const type of SUMMARY_DISPLAY_ORDER) {
    const meta = getClassificationMeta(type);
    rowMap.set(type, {
      type,
      name: meta.name,
      uiHex: meta.uiHex,
      shape: meta.shape,
      priority: meta.priority,
      rate: 0,
      asnCount: 0,
      ipv4PrefixCount: 0,
      ipv4Count: 0n,
      ipv6PrefixCount: 0,
      totalCount: 0n,
    });
  }

  for (const pc of resp.classificationCounts) {
    let ct = normalizeClassification(pc.classification);
    if (ct === Classification.MINOR_ROUTE_LEAK) {
      ct = Classification.ROUTE_LEAK;
    } else if (ct === Classification.BOGON) {
      ct = Classification.DISCOVERY;
    }
    const entry = rowMap.get(ct);
    if (!entry) continue;
    entry.rate += pc.messagesPerSecond;
    entry.totalCount += pc.totalCount;
    entry.asnCount += pc.asnCount;
    entry.ipv4PrefixCount += pc.ipv4PrefixCount;
    entry.ipv6PrefixCount += pc.ipv6PrefixCount;
    entry.ipv4Count += pc.ipv4Count;
  }

  const rows = Array.from(rowMap.values()).sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.totalCount !== b.totalCount) return a.totalCount > b.totalCount ? -1 : 1;
    return b.rate - a.rate;
  });

  const flappingMinCount = resp.flappingMinCount || DEFAULT_FLAPPING_MIN_COUNT;
  const flappingHalfHourMinCount = resp.flappingHalfHourMinCount || DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT;
  const hasBothWindows = resp.flappingMinCount > 0 && resp.flappingHalfHourMinCount > 0;
  // Older collectors only report five-minute and daily counts. Only the
  // five-minute count can prove both minimums, and truncated country lists
  // cannot recover the qualifying totals.
  const minimum = hasBothWindows ? flappingMinCount : Math.max(flappingMinCount, flappingHalfHourMinCount);
  const flappiest = resp.flappiestNetworkStats
    .filter(n => Math.round(n.eventRate * 300) >= minimum)
    .slice(0, 8);
  const topAsn = flappiest.length > 0 ? flappiest[0].asn : 0;
  const flappiestChangedAtMs =
    prev.topFlappiestAsn !== 0 && topAsn !== 0 && topAsn !== prev.topFlappiestAsn
      ? nowMs
      : prev.flappiestChangedAtMs;

  // Expire stale BGP warnings (3m TTL) and clear warnings once live BGP summary reports 0 active prefixes & ~0/s rate
  const anomalyCutoff = nowMs - BGP_WARNING_TTL_MS;
  const anomalies = prev.anomalies.filter((a) => {
    if (a.timestampMs <= anomalyCutoff) return false;
    if (!resp.loadingHistorical && nowMs - a.timestampMs > BGP_RECONCILE_GRACE_MS) {
      const row = rowMap.get(a.classification);
      if (
        row &&
        row.ipv4PrefixCount === 0 &&
        row.ipv6PrefixCount === 0 &&
        row.rate < 0.05
      ) {
        return false;
      }
    }
    return true;
  });

  const huntingRate = rowMap.get(Classification.PATH_HUNTING)?.rate ?? 0;
  const nextHistory = [
    ...prev.rateHistory,
    { total: resp.messagesPerSecond, hunting: huntingRate },
  ].slice(-75);

  const maxPrependedPath =
    resp.maxPrependedPath && resp.maxPrependedPath.prependCount >= 2
      ? {
          asn: resp.maxPrependedPath.asn,
          asName: resp.maxPrependedPath.asName,
          prefix: resp.maxPrependedPath.prefix,
          pathLength: resp.maxPrependedPath.pathLength,
          prependCount: resp.maxPrependedPath.prependCount,
        }
      : null;

  return {
    ...prev,
    anomalies,
    mitigations: resp.mitigations,
    mitigationCountries: resp.mitigationCountries,
    mitigationPrefixCount: resp.mitigationPrefixCount,
    mitigationBreakdown: resp.mitigationBreakdown,
    maxPrependedPath,
    largestOrgName: resp.largestOrgName || prev.largestOrgName,
    largestOrgIpv4Count:
      resp.largestOrgIpv4Count > 0n ? resp.largestOrgIpv4Count : prev.largestOrgIpv4Count,
    rateHistory: nextHistory,
    sourceStats: resp.sourceStats.map((s) => ({
      source: s.source,
      messagesPerSecond: s.messagesPerSecond,
      totalCount: s.totalCount,
    })),
    messagesPerSecond: resp.messagesPerSecond,
    asnCount: resp.asnCount,
    ipv4PrefixCount: resp.ipv4PrefixCount,
    ipv6PrefixCount: resp.ipv6PrefixCount,
    ipv4Count: resp.ipv4Count,
    loadingHistorical: resp.loadingHistorical,
    maxLagSeconds: resp.maxLagSeconds,
    rows,
    rpki: {
      validIpv4: resp.rpkiValidIpv4,
      invalidIpv4: resp.rpkiInvalidIpv4,
      notFoundIpv4: resp.rpkiNotFoundIpv4,
      validIpv6: resp.rpkiValidIpv6,
      invalidIpv6: resp.rpkiInvalidIpv6,
      notFoundIpv6: resp.rpkiNotFoundIpv6,
    },
    flappiestNetworks: flappiest,
    flappingMinCount,
    flappingHalfHourMinCount,
    flappingCountries: hasBothWindows ? resp.flappingCountries : [],
    flappingNetworkCount: hasBothWindows || resp.flappingNetworkCount === 0
      ? resp.flappingNetworkCount : undefined,
    topFlappiestAsn: topAsn,
    flappiestChangedAtMs,
    volatileCountries: resp.topVolatileCountries.map((c) => ({
      totalCount: c.totalCount,
      countryCode: c.countryCode,
      eventCount: c.eventCount,
      percentage: c.percentage,
      historyPct: c.historyPct,
    })),
    countryNetworkStats:
      resp.countryNetworkStats.length > 0
        ? resp.countryNetworkStats.map((c) => ({
            countryCode: c.countryCode,
            rpkiValid: c.rpkiValid,
            rpkiInvalid: c.rpkiInvalid,
            rpkiNotFound: c.rpkiNotFound,
            ipv4Prefixes: c.ipv4Prefixes,
            ipv6Prefixes: c.ipv6Prefixes,
          }))
        : prev.countryNetworkStats,
    peeringHubs:
      resp.peeringHubs.length > 0
        ? resp.peeringHubs.map((h) => ({
            city: h.city,
            country: h.country,
            region: h.region,
            lat: h.lat,
            lon: h.lon,
            capacityTbps: h.capacityTbps,
            memberCount: h.memberCount,
            facilityCount: h.facilityCount,
          }))
        : prev.peeringHubs,
    regionalBackbone:
      resp.regionalBackbone.length > 0
        ? resp.regionalBackbone.map((r) => ({
            region: r.region,
            peeringCapacityTbps: r.peeringCapacityTbps,
            peeringMembers: r.peeringMembers,
            facilityCount: r.facilityCount,
            submarineCables: r.submarineCables,
            landingPoints: r.landingPoints,
          }))
        : prev.regionalBackbone,
    upstreamTransits: resp.topUpstreamTransits.slice(0, 5).map((u) => ({
      asn: u.asn,
      asName: u.asName,
      routeCount: u.routeCount,
      percentage: u.percentage,
    })),
    metricHistory:
      resp.metricHistory.length > 0
        ? resp.metricHistory.map((p: MetricHistoryPoint) => ({
            timestamp: Number(p.timestamp),
            ipv4Prefixes: p.ipv4Prefixes,
            ipv6Prefixes: p.ipv6Prefixes,
            rpkiValidIpv4: p.rpkiValidIpv4,
            rpkiInvalidIpv4: p.rpkiInvalidIpv4,
            rpkiNotFoundIpv4: p.rpkiNotFoundIpv4,
            rpkiValidIpv6: p.rpkiValidIpv6,
            rpkiInvalidIpv6: p.rpkiInvalidIpv6,
            rpkiNotFoundIpv6: p.rpkiNotFoundIpv6,
            globalVolatilityPct: p.globalVolatilityPct,
            worstCountryCode: p.worstCountryCode,
            worstCountryPct: p.worstCountryPct,
            bestCountryCode: p.bestCountryCode,
            bestCountryPct: p.bestCountryPct,
            mitigationPrefixes: p.mitigationPrefixes,
            mitigationAsns: p.mitigationAsns,
            flappingAsns: p.flappingAsns,
            flappingCycles5m: p.flappingCycles5m,
          }))
        : prev.metricHistory,
  };
}

export function alertToAnomaly(alert: Alert): CriticalAnomalyItem | null {
  if (
    alert.impactedIpv4Ips <= 0n &&
    alert.impactedIpv6Prefixes <= 0 &&
    alert.eventsCount <= 0
  ) {
    return null;
  }

  let ct = normalizeClassification(alert.classification);
  if (ct === Classification.MINOR_ROUTE_LEAK) {
    ct = Classification.ROUTE_LEAK;
  }
  const meta = getClassificationMeta(ct);

  const impactParts: string[] = [];
  if (alert.impactedIpv4Ips > 0n) {
    impactParts.push(`${formatShortNumber(alert.impactedIpv4Ips)} IPv4 IPs`);
  }
  if (alert.impactedIpv6Prefixes > 0) {
    impactParts.push(`${formatShortNumber(alert.impactedIpv6Prefixes)} IPv6 Prefixes`);
  }
  if (impactParts.length === 0) {
    impactParts.push(`${formatShortNumber(alert.eventsCount)} Events`);
  }

  let detailLabel = 'Scope';
  let detailValue = 'Global';
  let locationSummary: string | undefined;

  const formatAlertLocation = (): string | undefined => {
    const city = alert.location?.city?.trim();
    const code = (alert.location?.country || alert.country || '').trim();
    const countryName = code ? countryNameFromCode(code) : '';
    if (city && countryName) return `${city}, ${countryName}`;
    if (city) return city;
    if (countryName) return countryName;
    return undefined;
  };

  switch (alert.alertType) {
    case AlertType.BY_LOCATION:
      detailLabel = 'Location';
      if (alert.location?.city) {
        detailValue = `${alert.location.city}, ${countryNameFromCode(alert.location.country)}`;
      } else if (alert.location && hasAlertCoordinates(alert.location)) {
        detailValue = `${alert.location.lat.toFixed(1)}, ${alert.location.lon.toFixed(1)}`;
      }
      break;
    case AlertType.BY_ASN:
      detailLabel = 'Network';
      detailValue = alert.asName ? `AS${alert.asn} ${alert.asName}` : `AS${alert.asn}`;
      locationSummary = formatAlertLocation();
      break;
    case AlertType.BY_ORGANIZATION:
      detailLabel = 'Organization';
      detailValue = alert.organization || 'Unknown Org';
      locationSummary = formatAlertLocation();
      break;
    case AlertType.BY_COUNTRY:
      detailLabel = 'Country';
      detailValue = countryNameFromCode(alert.country);
      break;
  }

  if (alert.asnCount > 1) {
    detailValue += ` across ${alert.asnCount} networks`;
  }

  const tsSec = Number(alert.timestamp);
  if (!Number.isFinite(tsSec) || tsSec <= 0) return null;
  const tsMs = tsSec * 1000;
  const targetKey =
    alert.alertType === AlertType.BY_LOCATION && alert.location
      ? `${alert.location.lat.toFixed(1)}:${alert.location.lon.toFixed(1)}`
      : alert.alertType === AlertType.BY_ASN
        ? `as${alert.asn}`
        : alert.alertType === AlertType.BY_COUNTRY
          ? alert.country
          : alert.organization || 'global';

  const point = alert.location && hasAlertCoordinates(alert.location) ? alert.location : undefined;
  const countryCode = (alert.country || alert.location?.country || '').toUpperCase();
  const centroid = alert.alertType === AlertType.BY_COUNTRY ? COUNTRY_CENTROIDS[countryCode] : undefined;
  let shortLabel = detailValue;
  if (alert.alertType === AlertType.BY_COUNTRY) {
    shortLabel = countryNameFromCode(countryCode);
  } else if (point) {
    shortLabel = point.city || (countryCode ? countryNameFromCode(countryCode) : detailValue);
  } else if (alert.asn > 0) {
    shortLabel = `AS${alert.asn}`;
  }

  const pctIncrease = Math.round(alert.percentageIncrease);
  const impactLine =
    pctIncrease > 0
      ? `${impactParts.join(' · ')} (+${pctIncrease}%)`
      : impactParts.join(' · ');

  return {
    id: `alert-${alert.alertType}-${ct}-${targetKey}`,
    timestampMs: tsMs,
    classification: ct,
    typeLabel: meta.shortName,
    impactLine,
    detailLabel,
    detailValue,
    locationSummary,
    uiHex: meta.uiHex,
    priority: meta.priority,
    resolved: false,
    lat: centroid?.[0] ?? point?.lat,
    lon: centroid?.[1] ?? point?.lon,
    shortLabel,
    alertType: alert.alertType,
    asn: alert.asn || undefined,
    asnCount: alert.asnCount || 1,
    countryCode: countryCode || undefined,
    impactedIpv4Ips: alert.impactedIpv4Ips > 0n ? Number(alert.impactedIpv4Ips) : undefined,
    impactedIpv6Prefixes: alert.impactedIpv6Prefixes > 0 ? alert.impactedIpv6Prefixes : undefined,
  };
}

export function mergeAnomaly(
  list: CriticalAnomalyItem[],
  item: CriticalAnomalyItem,
  nowMs: number,
): { list: CriticalAnomalyItem[]; isNew: boolean } {
  const cutoff = nowMs - BGP_WARNING_TTL_MS;
  // The collector resolves scope overlap using actual prefixes. Proximity alone
  // would merge unrelated networks sharing a city or country centroid.
  const fresh = list.filter((a) => a.timestampMs > cutoff);
  const existing = fresh.find((a) => a.id === item.id);
  if (item.timestampMs <= cutoff || (existing && existing.timestampMs >= item.timestampMs)) {
    return { list: fresh, isNew: false };
  }
  const isNew = !existing;
  const next = [item, ...fresh.filter((a) => a.id !== item.id)];
  next.sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return b.timestampMs - a.timestampMs;
  });
  return { list: next, isNew };
}

export interface LiveMapStreamCallbacks {
  onTelemetryUpdate: (updater: (prev: TelemetrySnapshot) => TelemetrySnapshot) => void;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class ConnectLiveMapClient {
  private readonly endpoint: string;
  private readonly pulseBuffer: PulseSmoothingBuffer;
  private readonly callbacks: LiveMapStreamCallbacks;
  private abortController: AbortController | null = null;
  private stopped = false;
  private readonly lastAlertBurstAt = new Map<string, number>();

  constructor(
    endpoint: string,
    pulseBuffer: PulseSmoothingBuffer,
    callbacks: LiveMapStreamCallbacks,
  ) {
    this.endpoint = endpoint;
    this.pulseBuffer = pulseBuffer;
    this.callbacks = callbacks;
  }

  public start(): void {
    this.stopped = false;
    void this.connectionLoop();
  }

  public stop(): void {
    this.stopped = true;
    this.abortController?.abort();
    this.abortController = null;
    this.lastAlertBurstAt.clear();
  }

  private async connectionLoop(): Promise<void> {
    let backoffMs = 1000;

    while (!this.stopped) {
      const ac = new AbortController();
      this.abortController = ac;

      const transport = createConnectTransport({
        baseUrl: this.endpoint,
        useBinaryFormat: true,
      });
      const client = createClient(LiveMapService, transport);

      try {
        // Initial summary probe confirms live connectivity
        const initialSummary = await client.getSummary({}, { signal: ac.signal });
        backoffMs = 1000;

        this.callbacks.onTelemetryUpdate((prev) => ({
          ...mapSummaryResponse(initialSummary, prev, Date.now()),
          connectionState: 'live',
        }));

        // Populate recent aggregated alerts on connect (without interrupting current panel view)
        void client
          .getRecentAlerts({ liveOnly: true }, { signal: ac.signal })
          .then((res) => {
            const nowMs = Date.now();
            this.callbacks.onTelemetryUpdate((prev) => {
              let anomalies = prev.anomalies;
              for (const alert of res.alerts) {
                const item = alertToAnomaly(alert);
                if (item) anomalies = mergeAnomaly(anomalies, item, nowMs).list;
              }
              return { ...prev, anomalies };
            });
          })
          .catch(() => {
            // Optional warm-up call
          });

        // Run background polls alongside the event and alert streams
        await Promise.race([
          this.pollSummary(client, ac.signal),
          this.pollCloudflareOutages(client, ac.signal),
          this.pollVulnerabilities(client, ac.signal),
          this.pollSeizures(client, ac.signal),
          this.pollLatencyMesh(client, ac.signal),
          this.consumeEvents(client, ac.signal),
          this.consumeAlerts(client, ac.signal),
        ]);
      } catch (err) {
        if (this.stopped || ac.signal.aborted) break;
        console.warn(
          `[Connect] Stream disconnected from ${this.endpoint}. Reconnecting in ${backoffMs}ms:`,
          err,
        );
      } finally {
        ac.abort();
      }

      if (this.stopped) break;

      this.callbacks.onTelemetryUpdate((prev) => ({
        ...prev,
        connectionState: 'reconnecting',
      }));

      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 15_000);
    }
  }

  private async pollSummary(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      await sleepAbortable(800, signal);
      if (signal.aborted) return;
      const resp = await client.getSummary({}, { signal });
      const nowMs = Date.now();
      this.callbacks.onTelemetryUpdate((prev) => ({
        ...mapSummaryResponse(resp, prev, nowMs),
        connectionState: 'live',
      }));
    }
  }

  private async pollVulnerabilities(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      let syncing = false;
      try {
        const catalog = await client.getRecentVulnerabilities({}, { signal, timeoutMs: 15_000 });
        if (signal.aborted) return;
        syncing = !catalog.updatedAt && !catalog.refreshFailed;
        this.callbacks.onTelemetryUpdate((prev) => ({ ...prev, vulnerabilityCatalog: catalog }));
      } catch {
        if (signal.aborted) return;
        // An older collector or a failed catalog request must never restart the BGP streams.
        this.callbacks.onTelemetryUpdate((prev) => ({
          ...prev,
          vulnerabilityCatalog: {
            vulnerabilities: prev.vulnerabilityCatalog?.vulnerabilities ?? [],
            weekly: prev.vulnerabilityCatalog?.weekly ?? [],
            updatedAt: prev.vulnerabilityCatalog?.updatedAt ?? 0n,
            refreshFailed: true,
          },
        }));
      }
      await sleepAbortable(syncing ? 3_000 : 5 * 60_000, signal);
    }
  }

  private async pollCloudflareOutages(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    const fetchOnce = async (): Promise<boolean> => {
      try {
        const resp = await client.getCloudflareOutages({}, { signal });
        const activeOutages = consolidateCloudflareOutages(
          resp.outages.map(mapCloudflareOutage).filter((o) => o.ongoing),
        );
        this.callbacks.onTelemetryUpdate((prev) => ({
          ...prev,
          cloudflareConfigured: resp.configured,
          cloudflareUpdatedAt: Number(resp.updatedAt),
          cloudflareLastErrorAt: Number(resp.lastErrorAt),
          cloudflareRpcError: false,
          cloudflareOutages: activeOutages,
        }));
        // Keep polling briskly while collector is finishing its initial startup fetch
        return resp.configured && resp.updatedAt === 0n && resp.lastErrorAt === 0n;
      } catch {
        // Non-fatal: collector may not have CLOUDFLARE_API_TOKEN configured or older binary
        this.callbacks.onTelemetryUpdate((prev) => ({
          ...prev,
          cloudflareRpcError: true,
        }));
        return false;
      }
    };

    let syncing = await fetchOnce();
    while (!signal.aborted) {
      await sleepAbortable(syncing ? 3_000 : 60_000, signal);
      if (signal.aborted) return;
      syncing = await fetchOnce();
    }
  }

  private async pollSeizures(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    const fetchOnce = async () => {
      try {
        const resp = await client.getSeizures({}, { signal });
        const items: SeizureItem[] = resp.seizures.map((s) => ({
          id: s.id,
          agencyAsn: s.agencyAsn,
          agencyName: s.agencyName,
          agencyOrg: s.agencyOrg,
          agencyCountry: s.agencyCountry,
          seizedAsns: s.seizedAsns.map((a) => ({
            asn: a.asn,
            name: a.name,
            prefixCount: a.prefixCount,
            ipv4Ips: Number(a.ipv4Ips),
            totalIpv4Ips: Number(a.totalIpv4Ips),
            totalPrefixes: a.totalPrefixes,
            seizedPct: a.seizedPct,
            seizedAtTs: Number(a.seizedAtTs),
          })),
          prefixCount: s.prefixCount,
          ipv4Ips: Number(s.ipv4Ips),
          ipv6Prefixes: s.ipv6Prefixes,
          countries: [...s.countries],
          locations: s.locations.map((l) => ({
            city: l.city,
            country: l.country,
            lat: l.lat,
            lon: l.lon,
            prefixCount: l.prefixCount,
          })),
          samplePrefixes: [...s.samplePrefixes],
          confidence: s.confidence,
          evidence: [...s.evidence],
          rdapUrls: [...s.rdapUrls],
          firstSeenTs: Number(s.firstSeenTs),
          lastSeenTs: Number(s.lastSeenTs),
          rdapCheckedTs: Number(s.rdapCheckedTs),
          seizedAtTs: Number(s.seizedAtTs),
        }));
        const dnsSeizureAgencies: DnsSeizureAgencyItem[] = resp.dnsSeizureAgencies.map((a) => ({
          agency: a.agency,
          agencyCountry: a.agencyCountry,
          domainCount: a.domainCount,
          tlds: [...a.tlds],
          nameservers: [...a.nameservers],
          latestSeizedTs: Number(a.latestSeizedTs),
          lat: a.lat,
          lon: a.lon,
          city: a.city,
        }));
        const dnsSeizedDomains: DnsSeizedDomainItem[] = resp.dnsSeizedDomains.map((d) => ({
          domain: d.domain,
          tld: d.tld,
          nameserver: d.nameserver,
          agency: d.agency,
          agencyCountry: d.agencyCountry,
          firstSeenTs: Number(d.firstSeenTs),
          lastSeenTs: Number(d.lastSeenTs),
          rdapStatus: d.rdapStatus,
          rdapUpdatedTs: Number(d.rdapUpdatedTs),
          trafficRank: d.trafficRank,
        }));
        this.callbacks.onTelemetryUpdate((prev) => ({
          ...prev,
          seizures: items,
          dnsSeizureAgencies,
          dnsSeizedDomains,
          dnsZonesScanned: resp.dnsZonesScanned,
          dnsLastScanTs: Number(resp.dnsLastScanTs),
        }));
      } catch {
        // Non-fatal: older collectors may not implement GetSeizures yet
      }
    };

    await fetchOnce();
    while (!signal.aborted) {
      await sleepAbortable(60_000, signal);
      if (signal.aborted) return;
      await fetchOnce();
    }
  }

  private async pollLatencyMesh(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    const fetchOnce = async () => {
      try {
        const resp = await client.getLatencyMesh({}, { signal });
        const hubs: LatencyHubItem[] = resp.hubs.map((h) => ({
          id: h.id,
          city: h.city,
          country: h.country,
          region: h.region,
          lat: h.lat,
          lon: h.lon,
        }));
        const links: LatencyLinkItem[] = resp.links.map((l) => ({
          fromId: l.fromId,
          toId: l.toId,
          fromCity: l.fromCity,
          toCity: l.toCity,
          fromCountry: l.fromCountry,
          toCountry: l.toCountry,
          fromRegion: l.fromRegion,
          toRegion: l.toRegion,
          fromLat: l.fromLat,
          fromLon: l.fromLon,
          toLat: l.toLat,
          toLon: l.toLon,
          rttMs: l.rttMs,
          distanceKm: l.distanceKm,
          fiberFloorMs: l.fiberFloorMs,
          vacuumFloorMs: l.vacuumFloorMs,
          fiberRatio: l.fiberRatio,
          sampleCount: l.sampleCount,
          measuredAt: Number(l.measuredAt),
          inMesh: l.inMesh,
        }));
        this.callbacks.onTelemetryUpdate((prev) => ({
          ...prev,
          latencyHubs: hubs,
          latencyLinks: links,
          latencyUpdatedAt: Number(resp.updatedAt),
          latencySource: resp.source || 'RIPE Atlas',
        }));
      } catch {
        // Non-fatal: older collectors may not implement GetLatencyMesh yet
      }
    };

    await fetchOnce();
    while (!signal.aborted) {
      await sleepAbortable(60_000, signal);
      if (signal.aborted) return;
      await fetchOnce();
    }
  }

  private async consumeEvents(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    for await (const resp of client.subscribeEvents({}, { signal })) {
      for (const ev of resp.events) {
        if (!ev.geo) continue;
        this.pulseBuffer.ingest(ev.geo.lat, ev.geo.lon, ev.classification, ev.count);
      }
    }
  }

  private async consumeAlerts(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    for await (const resp of client.streamAlerts({}, { signal })) {
      if (!resp.alert) continue;
      const item = alertToAnomaly(resp.alert);
      if (!item) continue;
      const nowMs = Date.now();
      if (item.timestampMs <= nowMs - BGP_WARNING_TTL_MS) continue;
      this.callbacks.onTelemetryUpdate((prev) => {
        const merged = mergeAnomaly(prev.anomalies, item, nowMs);
        return {
          ...prev,
          anomalies: merged.list,
          lastAnomalyAddedAtMs: merged.isNew ? nowMs : prev.lastAnomalyAddedAtMs,
        };
      });
      const prevBurstAt = this.lastAlertBurstAt.get(item.id) ?? 0;
      if (item.lat !== undefined && item.lon !== undefined && nowMs - prevBurstAt >= 60_000) {
        this.lastAlertBurstAt.set(item.id, nowMs);
        if (this.lastAlertBurstAt.size > 128) {
          for (const [k, ts] of this.lastAlertBurstAt) {
            if (nowMs - ts > 20 * 60 * 1000) this.lastAlertBurstAt.delete(k);
          }
        }
        this.pulseBuffer.ingest(item.lat, item.lon, item.classification, 12);
      }
    }
  }
}

export interface ActivityAggregatePoint {
  lat: number;
  lon: number;
  classification: Classification;
  count: number;
}

export interface SnapshotBundle {
  windowSeconds: number;
  timestampSec: number;
  events: ActivityAggregatePoint[];
  anomalies: CriticalAnomalyItem[];
  cloudflareOutages: CloudflareOutageItem[];
}

export async function fetchSnapshotBundle(
  endpoint: string,
  windowSeconds: number,
  signal?: AbortSignal,
): Promise<SnapshotBundle> {
  const transport = createConnectTransport({
    baseUrl: endpoint,
    useBinaryFormat: true,
  });
  const client = createClient(LiveMapService, transport);

  const [aggRes, alertsRes, cfRes] = await Promise.allSettled([
    client.getActivityAggregate({ windowSeconds }, { signal }),
    client.getRecentAlerts({ liveOnly: true }, { signal }),
    client.getCloudflareOutages({}, { signal }),
  ]);

  let resolvedWindow = windowSeconds || 300;
  let timestampSec = Math.floor(Date.now() / 1000);
  const events: ActivityAggregatePoint[] = [];

  if (aggRes.status === 'fulfilled') {
    resolvedWindow = aggRes.value.windowSeconds || resolvedWindow;
    if (aggRes.value.timestamp > 0n) {
      timestampSec = Number(aggRes.value.timestamp);
    }
    for (const ev of aggRes.value.events) {
      if (!ev.geo || ev.count === 0) continue;
      if (ev.geo.lat === 0 && ev.geo.lon === 0) continue;
      events.push({
        lat: ev.geo.lat,
        lon: ev.geo.lon,
        classification: normalizeClassification(ev.classification),
        count: ev.count,
      });
    }
  }

  let anomalies: CriticalAnomalyItem[] = [];
  if (alertsRes.status === 'fulfilled') {
    const nowMs = Date.now();
    for (const alert of alertsRes.value.alerts) {
      const item = alertToAnomaly(alert);
      if (!item) continue;
      const merged = mergeAnomaly(anomalies, item, nowMs);
      anomalies = merged.list;
    }
  }

  let cloudflareOutages: CloudflareOutageItem[] = [];
  if (cfRes.status === 'fulfilled') {
    cloudflareOutages = consolidateCloudflareOutages(
      cfRes.value.outages.map(mapCloudflareOutage).filter((o) => o.ongoing),
    );
  }

  return {
    windowSeconds: resolvedWindow,
    timestampSec,
    events,
    anomalies,
    cloudflareOutages,
  };
}

export async function fetchActivityHistory(
  endpoint: string,
  options: { hours?: number; bucketSeconds?: number; startTs?: number; endTs?: number } = {},
  signal?: AbortSignal,
): Promise<SnapshotBundle[]> {
  const transport = createConnectTransport({
    baseUrl: endpoint,
    useBinaryFormat: true,
  });
  const client = createClient(LiveMapService, transport);

  const nowSec = Math.floor(Date.now() / 1000);
  const endTs = options.endTs && options.endTs > 0 ? options.endTs : nowSec;
  const hours = options.hours && options.hours > 0 ? options.hours : 24;
  const startTs =
    options.startTs && options.startTs > 0 ? options.startTs : Math.max(0, endTs - Math.round(hours * 3600));
  const bucketSeconds = options.bucketSeconds && options.bucketSeconds >= 60 ? options.bucketSeconds : 60;

  const resp = await client.getActivityHistory(
    {
      startTs: BigInt(startTs),
      endTs: BigInt(endTs),
      bucketSeconds,
    },
    { signal },
  );

  const out: SnapshotBundle[] = [];
  for (const frame of resp.frames) {
    const tsSec = Number(frame.timestamp);
    const frameMs = tsSec * 1000;
    const events: ActivityAggregatePoint[] = [];
    for (const ev of frame.events) {
      if (!ev.geo || ev.count === 0) continue;
      if (ev.geo.lat === 0 && ev.geo.lon === 0) continue;
      events.push({
        lat: ev.geo.lat,
        lon: ev.geo.lon,
        classification: normalizeClassification(ev.classification),
        count: ev.count,
      });
    }

    let anomalies: CriticalAnomalyItem[] = [];
    for (const alert of frame.alerts) {
      const item = alertToAnomaly(alert);
      if (!item) continue;
      const merged = mergeAnomaly(anomalies, item, frameMs);
      anomalies = merged.list;
    }

    const cloudflareOutages = consolidateCloudflareOutages(
      frame.cloudflareOutages.map(mapCloudflareOutage).filter((o) => o.ongoing),
    );

    out.push({
      windowSeconds: frame.windowSeconds || resp.bucketSeconds || bucketSeconds,
      timestampSec: tsSec,
      events,
      anomalies,
      cloudflareOutages,
    });
  }

  return out;
}
