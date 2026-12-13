import { create } from '@bufbuild/protobuf';
import {
  Classification,
  FlappiestNetworkStatsSchema,
  RPKIStatus,
} from '../gen/livemap/v1/livemap_pb';
import { getClassificationMeta, SUMMARY_DISPLAY_ORDER } from '../engine/classifications';
import type { PulseSmoothingBuffer } from '../engine/pulseBuffer';
import { mergeAnomaly, type CriticalAnomalyItem, type TelemetrySnapshot } from './liveMapClient';

interface HubNode {
  lat: number;
  lon: number;
  weight: number;
  city: string;
  country: string;
}

const GLOBAL_HUBS: HubNode[] = [
  { lat: 50.11, lon: 8.68, weight: 15, city: 'Frankfurt', country: 'DE' },
  { lat: 39.04, lon: -77.49, weight: 16, city: 'Ashburn', country: 'US' },
  { lat: 52.37, lon: 4.89, weight: 13, city: 'Amsterdam', country: 'NL' },
  { lat: 51.51, lon: -0.13, weight: 13, city: 'London', country: 'GB' },
  { lat: 37.34, lon: -121.89, weight: 12, city: 'San Jose', country: 'US' },
  { lat: 40.71, lon: -74.01, weight: 11, city: 'New York', country: 'US' },
  { lat: 35.68, lon: 139.69, weight: 11, city: 'Tokyo', country: 'JP' },
  { lat: 1.35, lon: 103.82, weight: 10, city: 'Singapore', country: 'SG' },
  { lat: -23.55, lon: -46.63, weight: 9, city: 'Sao Paulo', country: 'BR' },
  { lat: 48.86, lon: 2.35, weight: 8, city: 'Paris', country: 'FR' },
  { lat: 33.75, lon: -84.39, weight: 7, city: 'Atlanta', country: 'US' },
  { lat: 32.78, lon: -96.80, weight: 7, city: 'Dallas', country: 'US' },
  { lat: 41.88, lon: -87.63, weight: 7, city: 'Chicago', country: 'US' },
  { lat: 22.32, lon: 114.17, weight: 8, city: 'Hong Kong', country: 'HK' },
  { lat: 37.57, lon: 126.98, weight: 7, city: 'Seoul', country: 'KR' },
  { lat: -33.87, lon: 151.21, weight: 6, city: 'Sydney', country: 'AU' },
  { lat: 19.08, lon: 72.88, weight: 7, city: 'Mumbai', country: 'IN' },
  { lat: 28.61, lon: 77.21, weight: 6, city: 'New Delhi', country: 'IN' },
  { lat: 55.76, lon: 37.62, weight: 6, city: 'Moscow', country: 'RU' },
  { lat: 59.33, lon: 18.07, weight: 5, city: 'Stockholm', country: 'SE' },
  { lat: 40.42, lon: -3.70, weight: 5, city: 'Madrid', country: 'ES' },
  { lat: 45.46, lon: 9.19, weight: 5, city: 'Milan', country: 'IT' },
  { lat: 25.20, lon: 55.27, weight: 5, city: 'Dubai', country: 'AE' },
  { lat: -26.20, lon: 28.05, weight: 4, city: 'Johannesburg', country: 'ZA' },
  { lat: -34.60, lon: -58.38, weight: 4, city: 'Buenos Aires', country: 'AR' },
  { lat: 19.43, lon: -99.13, weight: 5, city: 'Mexico City', country: 'MX' },
  { lat: 43.65, lon: -79.38, weight: 6, city: 'Toronto', country: 'CA' },
  { lat: 47.61, lon: -122.33, weight: 6, city: 'Seattle', country: 'US' },
  { lat: -6.21, lon: 106.85, weight: 5, city: 'Jakarta', country: 'ID' },
  { lat: 25.76, lon: -80.19, weight: 5, city: 'Miami', country: 'US' },
  { lat: 30.04, lon: 31.24, weight: 3, city: 'Cairo', country: 'EG' },
  { lat: 6.52, lon: 3.38, weight: 3, city: 'Lagos', country: 'NG' },
  { lat: 4.71, lon: -74.07, weight: 4, city: 'Bogota', country: 'CO' },
  { lat: -33.45, lon: -70.67, weight: 3, city: 'Santiago', country: 'CL' },
];

const TOTAL_WEIGHT = GLOBAL_HUBS.reduce((sum, h) => sum + h.weight, 0);

function pickWeightedHub(): HubNode {
  let r = Math.random() * TOTAL_WEIGHT;
  for (const h of GLOBAL_HUBS) {
    r -= h.weight;
    if (r <= 0) return h;
  }
  return GLOBAL_HUBS[0];
}

const DEMO_ANOMALIES: Omit<CriticalAnomalyItem, 'id' | 'timestampMs'>[] = [
  {
    classification: Classification.OUTAGE,
    typeLabel: 'OUTAGE',
    impactLine: '184.2K IPv4 IPs · 412 IPv6 Prefixes (+380%)',
    detailLabel: 'Location',
    detailValue: 'Marseille, France across 14 networks',
    uiHex: '#ff5252',
    priority: 4,
    resolved: false,
    lat: 43.3,
    lon: 5.37,
    shortLabel: 'Marseille',
  },
  {
    classification: Classification.ROUTE_LEAK,
    typeLabel: 'ROUTE LEAK',
    impactLine: '62.5K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS13335 CLOUDFLARENET',
    secondaryLabel: 'Leaker',
    secondaryValue: 'AS264575 V.TAL REDE NEUTRA',
    leakerRpki: RPKIStatus.RPKI_STATUS_INVALID,
    victimRpki: RPKIStatus.RPKI_STATUS_VALID,
    prefixesSummary: '104.16.0.0/16 · Sao Paulo, BR',
    uiHex: '#ff5c6c',
    priority: 4,
    resolved: false,
    lat: -23.55,
    lon: -46.63,
    shortLabel: 'Sao Paulo',
  },
  {
    classification: Classification.HIJACK,
    typeLabel: 'HIJACK',
    impactLine: '16.4K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS15169 GOOGLE',
    secondaryLabel: 'Origin',
    secondaryValue: 'AS4134 CHINANET-BACKBONE',
    leakerRpki: RPKIStatus.RPKI_STATUS_INVALID,
    victimRpki: RPKIStatus.RPKI_STATUS_VALID,
    prefixesSummary: '8.8.8.0/24 · Tokyo, JP',
    uiHex: '#ff475c',
    priority: 4,
    resolved: false,
    lat: 35.68,
    lon: 139.69,
    shortLabel: 'Tokyo',
  },
  {
    classification: Classification.OUTAGE,
    typeLabel: 'OUTAGE',
    impactLine: '128.0K IPv4 IPs · 290 IPv6 Prefixes (+295%)',
    detailLabel: 'Location',
    detailValue: 'Ashburn, United States across 9 networks',
    uiHex: '#ff5252',
    priority: 4,
    resolved: false,
    lat: 39.04,
    lon: -77.49,
    shortLabel: 'Ashburn',
  },
  {
    classification: Classification.ROUTE_LEAK,
    typeLabel: 'ROUTE LEAK',
    impactLine: '49.2K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS1221 TELSTRA',
    secondaryLabel: 'Leaker',
    secondaryValue: 'AS45899 VNPT CORP',
    leakerRpki: RPKIStatus.RPKI_STATUS_INVALID,
    victimRpki: RPKIStatus.RPKI_STATUS_VALID,
    prefixesSummary: '203.0.113.0/18 · Sydney, AU',
    uiHex: '#ff5c6c',
    priority: 4,
    resolved: false,
    lat: -33.87,
    lon: 151.21,
    shortLabel: 'Sydney',
  },
];

/**
 * Offline simulation generator for visually tuning the 4K broadcast display
 * without requiring a live RIS Live / RouteViews collector.
 */
export class DemoStreamRunner {
  private readonly pulseBuffer: PulseSmoothingBuffer;
  private readonly onUpdate: (updater: (prev: TelemetrySnapshot) => TelemetrySnapshot) => void;
  private eventTimer: number | null = null;
  private summaryTimer: number | null = null;
  private tickCount = 0;
  private summaryTicks = 0;
  private anomalyCursor = 3;
  private flapSwap = false;

  constructor(
    pulseBuffer: PulseSmoothingBuffer,
    onUpdate: (updater: (prev: TelemetrySnapshot) => TelemetrySnapshot) => void,
  ) {
    this.pulseBuffer = pulseBuffer;
    this.onUpdate = onUpdate;
  }

  public start(): void {
    this.seedInitialPulses();
    this.pushSummary();

    this.eventTimer = window.setInterval(() => {
      this.tickCount++;
      const burstWave = Math.sin(this.tickCount * 0.14) > 0.72;
      const countPerTick = burstWave ? 52 : 28;

      for (let i = 0; i < countPerTick; i++) {
        const hub = pickWeightedHub();
        const r = Math.random();
        let cls = Classification.DISCOVERY;
        let count = 1 + Math.floor(Math.random() * 8);

        if (r < 0.012) {
          cls = Classification.HIJACK;
          count = 2 + Math.floor(Math.random() * 5);
        } else if (r < 0.032) {
          cls = Classification.ROUTE_LEAK;
          count = 4 + Math.floor(Math.random() * 12);
        } else if (r < 0.065) {
          cls = Classification.OUTAGE;
          count = 6 + Math.floor(Math.random() * 18);
        } else if (r < 0.21) {
          cls = Classification.FLAP;
          count = 3 + Math.floor(Math.random() * 15);
        } else if (r < (burstWave ? 0.54 : 0.36)) {
          cls = Classification.PATH_HUNTING;
          count = 4 + Math.floor(Math.random() * 20);
        } else if (r < 0.40) {
          cls = Classification.DDOS_MITIGATION;
          count = 2 + Math.floor(Math.random() * 6);
        }

        const spreadLat = hub.lat + (Math.random() - 0.5) * 4.5;
        const spreadLon = hub.lon + (Math.random() - 0.5) * 6.5;
        this.pulseBuffer.ingest(spreadLat, spreadLon, cls, count);
      }
    }, 90);

    this.summaryTimer = window.setInterval(() => {
      this.pushSummary();
    }, 1000);
  }

  private seedInitialPulses(): void {
    for (let i = 0; i < 160; i++) {
      const hub = pickWeightedHub();
      const r = Math.random();
      const cls =
        r < 0.04
          ? Classification.HIJACK
          : r < 0.12
            ? Classification.OUTAGE
            : r < 0.28
              ? Classification.FLAP
              : r < 0.52
                ? Classification.PATH_HUNTING
                : Classification.DISCOVERY;
      this.pulseBuffer.ingest(
        hub.lat + (Math.random() - 0.5) * 5,
        hub.lon + (Math.random() - 0.5) * 7,
        cls,
        3 + Math.floor(Math.random() * 25),
      );
    }
  }

  private pushSummary(): void {
    const nowMs = Date.now();
    this.summaryTicks++;
    const jitter = (base: number, pct = 0.12) =>
      Math.max(0, base * (1 + (Math.random() - 0.5) * 2 * pct));

    // Periodic convergence wave synchronized with pulse bursts
    const waveFactor = Math.max(0, Math.sin(this.summaryTicks * 0.24));
    const huntingBoost = waveFactor > 0.72 ? 2.4 : 1.0 + waveFactor * 0.45;

    const rates: Record<Classification, number> = {
      [Classification.HIJACK]: jitter(0.8, 0.4),
      [Classification.ROUTE_LEAK]: jitter(3.4, 0.3),
      [Classification.OUTAGE]: jitter(11.6, 0.25),
      [Classification.FLAP]: jitter(184.2, 0.15),
      [Classification.PATH_HUNTING]: jitter(412.5 * huntingBoost, 0.18),
      [Classification.DDOS_MITIGATION]: jitter(14.8, 0.2),
      [Classification.DISCOVERY]: jitter(1940.0 * (1 + waveFactor * 0.15), 0.12),
      [Classification.BOGON]: 0,
      [Classification.MINOR_ROUTE_LEAK]: 0,
      [Classification.UNSPECIFIED]: 0,
    };

    const baseCounts: Record<
      Classification,
      { asns: number; v4p: number; v4ip: bigint; v6p: number; total: bigint }
    > = {
      [Classification.HIJACK]: { asns: 4, v4p: 7, v4ip: 16_384n, v6p: 2, total: 142n },
      [Classification.ROUTE_LEAK]: { asns: 19, v4p: 48, v4ip: 62_464n, v6p: 11, total: 1_840n },
      [Classification.OUTAGE]: { asns: 83, v4p: 312, v4ip: 428_032n, v6p: 94, total: 9_620n },
      [Classification.FLAP]: { asns: 1_420, v4p: 4_810, v4ip: 3_940_000n, v6p: 1_190, total: 284_100n },
      [Classification.PATH_HUNTING]: { asns: 6_840, v4p: 28_400, v4ip: 42_100_000n, v6p: 7_220, total: 892_400n },
      [Classification.DDOS_MITIGATION]: { asns: 47, v4p: 112, v4ip: 28_672n, v6p: 18, total: 14_320n },
      [Classification.DISCOVERY]: { asns: 76_412, v4p: 942_180, v4ip: 3_180_000_000n, v6p: 218_400, total: 18_420_000n },
      [Classification.BOGON]: { asns: 0, v4p: 0, v4ip: 0n, v6p: 0, total: 0n },
      [Classification.MINOR_ROUTE_LEAK]: { asns: 0, v4p: 0, v4ip: 0n, v6p: 0, total: 0n },
      [Classification.UNSPECIFIED]: { asns: 0, v4p: 0, v4ip: 0n, v6p: 0, total: 0n },
    };

    const rows = SUMMARY_DISPLAY_ORDER.map((type) => {
      const meta = getClassificationMeta(type);
      const b = baseCounts[type];
      return {
        type,
        name: meta.name,
        uiHex: meta.uiHex,
        shape: meta.shape,
        priority: meta.priority,
        rate: rates[type],
        asnCount: b.asns,
        ipv4PrefixCount: b.v4p,
        ipv4Count: b.v4ip,
        ipv6PrefixCount: b.v6p,
        totalCount: b.total,
      };
    });

    // Periodically swap #1 flappiest leader so the flappy animation triggers in demo mode
    if (this.summaryTicks > 0 && this.summaryTicks % 45 === 0) {
      this.flapSwap = !this.flapSwap;
    }

    const baseFlappiest = [
      create(FlappiestNetworkStatsSchema, {
        asn: 4134,
        networkName: 'CHINANET-BACKBONE',
        prefix: '116.224.0.0/16',
        flapCount: 18_420,
        eventRate: 14.6,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 264575,
        networkName: 'V.TAL REDE NEUTRA',
        prefix: '177.84.128.0/20',
        flapCount: 12_910,
        eventRate: 9.8,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 45899,
        networkName: 'VNPT CORP',
        prefix: '14.160.0.0/18',
        flapCount: 9_840,
        eventRate: 7.4,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 9829,
        networkName: 'BSNL-NIB NATIONAL',
        prefix: '59.88.0.0/16',
        flapCount: 7_412,
        eventRate: 5.9,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 17974,
        networkName: 'PT TELEKOMUNIKASI',
        prefix: '36.64.0.0/17',
        flapCount: 5_980,
        eventRate: 4.1,
      }),
    ];
    const flappiestNetworks = this.flapSwap
      ? [baseFlappiest[1], baseFlappiest[0], ...baseFlappiest.slice(2)]
      : baseFlappiest;

    // Periodically inject a fresh located BGP alert (triggers smart-tour glide & pulse burst)
    const shouldInjectFreshAlert = this.summaryTicks > 1 && this.summaryTicks % 32 === 0;
    let freshAlertTpl: Omit<CriticalAnomalyItem, 'id' | 'timestampMs'> | null = null;
    if (shouldInjectFreshAlert) {
      freshAlertTpl = DEMO_ANOMALIES[this.anomalyCursor % DEMO_ANOMALIES.length];
      this.anomalyCursor++;
      if (freshAlertTpl.lat !== undefined && freshAlertTpl.lon !== undefined) {
        for (let i = 0; i < 12; i++) {
          this.pulseBuffer.ingest(
            freshAlertTpl.lat + (Math.random() - 0.5) * 1.5,
            freshAlertTpl.lon + (Math.random() - 0.5) * 1.5,
            freshAlertTpl.classification,
            18,
          );
        }
      }
    }

    this.onUpdate((prev) => {
      let anomalies = prev.anomalies;
      let lastAnomalyAddedAtMs = prev.lastAnomalyAddedAtMs;

      if (anomalies.length === 0) {
        for (let i = 0; i < 3; i++) {
          const tpl = DEMO_ANOMALIES[i];
          anomalies = mergeAnomaly(
            anomalies,
            {
              ...tpl,
              id: `demo-anom-${i}`,
              timestampMs: nowMs - i * 45_000,
            },
            nowMs,
          ).list;
        }
      } else if (freshAlertTpl) {
        const idx = (this.anomalyCursor - 1) % DEMO_ANOMALIES.length;
        anomalies = mergeAnomaly(
          anomalies,
          {
            ...freshAlertTpl,
            id: `demo-anom-${idx}`,
            timestampMs: nowMs,
          },
          nowMs,
        ).list;
        lastAnomalyAddedAtMs = nowMs;
      }

      const topAsn = flappiestNetworks[0].asn;
      const flappiestChangedAtMs =
        prev.topFlappiestAsn !== 0 && topAsn !== prev.topFlappiestAsn
          ? nowMs
          : prev.flappiestChangedAtMs;

      const totalRate = Object.values(rates).reduce((a, b) => a + b, 0);
      const huntingRate = rates[Classification.PATH_HUNTING];
      const seededHistory =
        prev.rateHistory.length === 0
          ? Array.from({ length: 45 }, (_, i) => {
              const wave = Math.sin(i * 0.25) * 0.18 + Math.cos(i * 0.11) * 0.1;
              return {
                total: totalRate * (0.92 + wave),
                hunting: huntingRate * (0.85 + Math.max(0, Math.sin(i * 0.28)) * 0.65),
              };
            })
          : [...prev.rateHistory, { total: totalRate, hunting: huntingRate }].slice(-75);

      return {
        ...prev,
        connectionState: 'demo',
        messagesPerSecond: totalRate,
        rateHistory: seededHistory,
        maxPrependedPath: {
          asn: 262589,
          asName: 'INTERNEXA BRASIL',
          prefix: '177.54.192.0/20',
          pathLength: 19,
          prependCount: 14,
        },
        asnCount: 76_842,
        ipv4PrefixCount: 956_420,
        ipv6PrefixCount: 221_840,
        loadingHistorical: false,
        rows,
        rpki: {
          validIpv4: 538_000n,
          invalidIpv4: 9_400n,
          notFoundIpv4: 409_020n,
          validIpv6: 141_200n,
          invalidIpv6: 1_950n,
          notFoundIpv6: 78_690n,
        },
        flappiestNetworks,
        topFlappiestAsn: topAsn,
        flappiestChangedAtMs,
        anomalies,
        lastAnomalyAddedAtMs,
        volatileCountries: [
          { countryCode: 'BR', eventCount: 4120, percentage: 18.4 },
          { countryCode: 'US', eventCount: 3890, percentage: 17.3 },
          { countryCode: 'IN', eventCount: 2640, percentage: 11.8 },
          { countryCode: 'DE', eventCount: 1920, percentage: 8.6 },
          { countryCode: 'ID', eventCount: 1480, percentage: 6.6 },
        ],
        upstreamTransits: [
          { asn: 3356, asName: 'LEVEL3 / LUMEN', routeCount: 412_000, percentage: 18.4 },
          { asn: 174, asName: 'COGENT-174', routeCount: 368_000, percentage: 14.9 },
          { asn: 1299, asName: 'ARELION', routeCount: 318_000, percentage: 11.7 },
        ],
        largestOrgName: 'DoD Network Information Center',
        largestOrgIpv4Count: 214_820_000n,
        cloudflareConfigured: true,
        cloudflareOutages: [
          {
            id: 'demo-cf-1',
            source: 'ANNOTATION',
            outageCause: 'CABLE_CUT',
            outageType: 'REGIONAL',
            scope: 'Red Sea / Aden corridor',
            description: 'Submarine fiber cut affecting international transit capacity',
            locations: ['YE'],
            asns: [30873],
            asName: 'YemenNet',
            startDate: new Date(nowMs - 3.6 * 3600 * 1000).toISOString(),
            endDate: '',
            ongoing: true,
          },
          {
            id: 'demo-cf-2',
            source: 'ANNOTATION',
            outageCause: 'POWER_OUTAGE',
            outageType: 'NATIONWIDE',
            scope: 'National grid disruption',
            description: 'Widespread power grid outage impacting regional ISPs',
            locations: ['SD'],
            asns: [],
            asName: '',
            startDate: new Date(nowMs - 7.2 * 3600 * 1000).toISOString(),
            endDate: '',
            ongoing: true,
          },
          {
            id: 'demo-cf-3',
            source: 'TRAFFIC_ANOMALY',
            outageCause: 'TRAFFIC_ANOMALY',
            outageType: 'LOCATION',
            scope: 'Ukraine',
            description: '',
            locations: ['UA'],
            asns: [],
            asName: '',
            startDate: new Date(nowMs - 1.4 * 3600 * 1000).toISOString(),
            endDate: '',
            ongoing: true,
          },
          {
            id: 'demo-cf-4',
            source: 'ANNOTATION',
            outageCause: 'TECHNICAL_PROBLEM',
            outageType: 'NETWORK',
            scope: 'AS28573 Claro S.A.',
            description: 'Regional routing disruption recovered',
            locations: ['BR'],
            asns: [28573],
            asName: 'Claro S.A.',
            startDate: new Date(nowMs - 11 * 3600 * 1000).toISOString(),
            endDate: new Date(nowMs - 8.5 * 3600 * 1000).toISOString(),
            ongoing: false,
          },
        ],
      };
    });
  }

  public stop(): void {
    if (this.eventTimer !== null) window.clearInterval(this.eventTimer);
    if (this.summaryTimer !== null) window.clearInterval(this.summaryTimer);
    this.eventTimer = null;
    this.summaryTimer = null;
  }
}
