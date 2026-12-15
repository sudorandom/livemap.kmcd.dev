import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  AlertType,
  Classification,
  LiveMapService,
  RPKIStatus,
  type Alert,
  type CloudflareOutage,
  type FlappiestNetworkStats,
  type GetSummaryResponse,
} from '../gen/livemap/v1/livemap_pb';
import {
  formatShortNumber,
  getClassificationMeta,
  normalizeClassification,
  SUMMARY_DISPLAY_ORDER,
} from '../engine/classifications';
import { COUNTRY_CENTROIDS } from '../engine/countryCentroids';
import type { PulseSmoothingBuffer } from '../engine/pulseBuffer';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'demo';

export interface ClassificationSummaryRow {
  type: Classification;
  name: string;
  uiHex: string;
  shape: 0 | 1 | 2 | 3;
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
  countryCode: string;
  eventCount: number;
  percentage: number;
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
  flappiestChangedAtMs: number;
  topFlappiestAsn: number;
  anomalies: CriticalAnomalyItem[];
  lastAnomalyAddedAtMs: number;
  volatileCountries: VolatileCountryItem[];
  upstreamTransits: UpstreamTransitItem[];
  maxPrependedPath: MaxPrependInfo | null;
  largestOrgName: string;
  largestOrgIpv4Count: bigint;
  rateHistory: RateHistoryPoint[];
  sourceStats: EventSourceStat[];
  cloudflareOutages: CloudflareOutageItem[];
  cloudflareConfigured: boolean;
  cloudflareUpdatedAt: number;
  cloudflareLastErrorAt: number;
  cloudflareRpcError: boolean;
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
    flappiestChangedAtMs: 0,
    topFlappiestAsn: 0,
    anomalies: [],
    lastAnomalyAddedAtMs: 0,
    volatileCountries: [],
    upstreamTransits: [],
    maxPrependedPath: null,
    largestOrgName: '',
    largestOrgIpv4Count: 0n,
    rateHistory: [],
    sourceStats: [],
    cloudflareOutages: [],
    cloudflareConfigured: false,
    cloudflareUpdatedAt: 0,
    cloudflareLastErrorAt: 0,
    cloudflareRpcError: false,
  };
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
  };
}

const REGION_DISPLAY =
  typeof Intl !== 'undefined' && 'DisplayNames' in Intl
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

export function countryNameFromCode(code: string): string {
  if (!code) return 'Unknown';
  try {
    return REGION_DISPLAY?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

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

  const flappiest = resp.flappiestNetworkStats.slice(0, 8);
  const topAsn = flappiest.length > 0 ? flappiest[0].asn : 0;
  const flappiestChangedAtMs =
    prev.topFlappiestAsn !== 0 && topAsn !== 0 && topAsn !== prev.topFlappiestAsn
      ? nowMs
      : prev.flappiestChangedAtMs;

  // Expire anomalies older than 10 minutes (matching Go's updateMetrics)
  const anomalyCutoff = nowMs - 10 * 60 * 1000;
  const anomalies = prev.anomalies.filter((a) => a.timestampMs > anomalyCutoff);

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
    topFlappiestAsn: topAsn,
    flappiestChangedAtMs,
    volatileCountries: resp.topVolatileCountries.slice(0, 6).map((c) => ({
      countryCode: c.countryCode,
      eventCount: c.eventCount,
      percentage: c.percentage,
    })),
    upstreamTransits: resp.topUpstreamTransits.slice(0, 5).map((u) => ({
      asn: u.asn,
      asName: u.asName,
      routeCount: u.routeCount,
      percentage: u.percentage,
    })),
  };
}

export function alertToAnomaly(alert: Alert): CriticalAnomalyItem | null {
  if (alert.percentageIncrease <= 0) return null;
  if (alert.impactedIpv4Ips < 5000n && alert.impactedIpv6Prefixes < 500) return null;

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

  switch (alert.alertType) {
    case AlertType.BY_LOCATION:
      detailLabel = 'Location';
      if (alert.location?.city) {
        detailValue = `${alert.location.city}, ${countryNameFromCode(alert.location.country)}`;
      } else if (alert.location) {
        detailValue = `${alert.location.lat.toFixed(1)}, ${alert.location.lon.toFixed(1)}`;
      }
      break;
    case AlertType.BY_ASN:
      detailLabel = 'Network';
      detailValue = alert.asName ? `AS${alert.asn} ${alert.asName}` : `AS${alert.asn}`;
      if (alert.location?.city) {
        detailValue += ` (${alert.location.city}, ${alert.location.country})`;
      }
      break;
    case AlertType.BY_ORGANIZATION:
      detailLabel = 'Organization';
      detailValue = alert.organization || 'Unknown Org';
      if (alert.location?.city) {
        detailValue += ` (${alert.location.city}, ${alert.location.country})`;
      }
      break;
    case AlertType.BY_COUNTRY:
      detailLabel = 'Country';
      detailValue = countryNameFromCode(alert.country);
      break;
  }

  if (alert.asnCount > 1) {
    detailValue += ` across ${alert.asnCount} networks`;
  }

  const tsMs = Number(alert.timestamp) * 1000 || Date.now();
  const targetKey =
    alert.alertType === AlertType.BY_LOCATION && alert.location
      ? `${alert.location.lat.toFixed(1)}:${alert.location.lon.toFixed(1)}`
      : alert.alertType === AlertType.BY_ASN
        ? `as${alert.asn}`
        : alert.alertType === AlertType.BY_COUNTRY
          ? alert.country
          : alert.organization || 'global';

  let lat: number | undefined;
  let lon: number | undefined;
  let shortLabel = detailValue;

  if (alert.alertType === AlertType.BY_COUNTRY) {
    const code = (alert.country || alert.location?.country || '').toUpperCase();
    shortLabel = countryNameFromCode(code);
    if (alert.location && (alert.location.lat !== 0 || alert.location.lon !== 0)) {
      lat = alert.location.lat;
      lon = alert.location.lon;
    } else if (code && COUNTRY_CENTROIDS[code]) {
      lat = COUNTRY_CENTROIDS[code][0];
      lon = COUNTRY_CENTROIDS[code][1];
    }
  } else if (alert.location && (alert.location.lat !== 0 || alert.location.lon !== 0)) {
    lat = alert.location.lat;
    lon = alert.location.lon;
    shortLabel = alert.location.city || countryNameFromCode(alert.location.country);
  } else if (alert.country) {
    const c = COUNTRY_CENTROIDS[alert.country.toUpperCase()];
    if (c) {
      lat = c[0];
      lon = c[1];
      shortLabel = countryNameFromCode(alert.country);
    }
  } else if (alert.asn > 0) {
    shortLabel = `AS${alert.asn}`;
  }

  return {
    id: `alert-${alert.alertType}-${ct}-${targetKey}`,
    timestampMs: tsMs,
    classification: ct,
    typeLabel: meta.shortName,
    impactLine: `${impactParts.join(' · ')} (+${Math.round(alert.percentageIncrease)}%)`,
    detailLabel,
    detailValue,
    uiHex: meta.uiHex,
    priority: meta.priority,
    resolved: false,
    lat,
    lon,
    shortLabel,
  };
}

export function mergeAnomaly(
  list: CriticalAnomalyItem[],
  item: CriticalAnomalyItem,
  nowMs: number,
): { list: CriticalAnomalyItem[]; isNew: boolean } {
  const isNew = !list.some((a) => a.id === item.id);
  const filtered = list.filter((a) => {
    const ttlMs = a.priority >= 3 ? 12 * 60 * 1000 : 10 * 60 * 1000;
    return a.timestampMs > nowMs - ttlMs && a.id !== item.id;
  });
  const next = [item, ...filtered];
  next.sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return b.timestampMs - a.timestampMs;
  });
  return { list: next.slice(0, 20), isNew };
}

export interface LiveMapStreamCallbacks {
  onTelemetryUpdate: (updater: (prev: TelemetrySnapshot) => TelemetrySnapshot) => void;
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
          .getRecentAlerts({}, { signal: ac.signal })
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

        // Run summary polling + Cloudflare Radar polling + event stream + aggregated alert stream
        await Promise.race([
          this.pollSummary(client, ac.signal),
          this.pollCloudflareOutages(client, ac.signal),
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
      await new Promise((resolve) => setTimeout(resolve, 800));
      if (signal.aborted) return;
      const resp = await client.getSummary({}, { signal });
      const nowMs = Date.now();
      this.callbacks.onTelemetryUpdate((prev) => ({
        ...mapSummaryResponse(resp, prev, nowMs),
        connectionState: 'live',
      }));
    }
  }

  private async pollCloudflareOutages(
    client: ReturnType<typeof createClient<typeof LiveMapService>>,
    signal: AbortSignal,
  ): Promise<void> {
    const fetchOnce = async (): Promise<boolean> => {
      try {
        const resp = await client.getCloudflareOutages({}, { signal });
        const activeOutages = resp.outages
          .map(mapCloudflareOutage)
          .filter((o) => o.ongoing);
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
      await new Promise((resolve) => setTimeout(resolve, syncing ? 3_000 : 60_000));
      if (signal.aborted) return;
      syncing = await fetchOnce();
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
    try {
      for await (const resp of client.streamAlerts({}, { signal })) {
        if (!resp.alert) continue;
        const item = alertToAnomaly(resp.alert);
        if (!item) continue;
        const nowMs = Date.now();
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
    } catch {
      // Wait for primary stream to trigger reconnect if needed
      await new Promise(() => {});
    }
  }
}
