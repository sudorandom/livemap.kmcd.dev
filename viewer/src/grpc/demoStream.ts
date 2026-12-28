import { create } from '@bufbuild/protobuf';
import {
  Classification,
  FlappiestNetworkStatsSchema,
  FlappingCountrySchema,
  GetRecentVulnerabilitiesResponseSchema,
  MitigationBreakdownSchema,
  MitigationMarkerSchema,
  MitigationCountrySchema,
  RPKIStatus,
} from '../gen/livemap/v1/livemap_pb';
import { getClassificationMeta, SUMMARY_DISPLAY_ORDER } from '../engine/classifications';
import type { PulseSmoothingBuffer } from '../engine/pulseBuffer';
import { COUNTRY_TO_ID } from '../engine/countryIds';
import { REAL_DEMO_CITIES } from './demoCities';
import {
  DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT,
  DEFAULT_FLAPPING_MIN_COUNT,
  mergeAnomaly,
  type ActivityAggregatePoint,
  type CountryNetworkStatItem,
  type CriticalAnomalyItem,
  type PeeringHubItem,
  type RegionalBackboneItem,
  type SnapshotBundle,
  type TelemetrySnapshot,
} from './liveMapClient';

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
    impactLine: '14.3K IPv4 IPs · 18 IPv6 Prefixes (+240%)',
    detailLabel: 'Location',
    detailValue: 'Marseille, France across 4 networks',
    uiHex: '#ff5252',
    priority: 4,
    resolved: false,
    lat: 43.3,
    lon: 5.37,
    shortLabel: 'Marseille',
    impactedIpv4Ips: 14_300,
    impactedIpv6Prefixes: 18,
  },
  {
    classification: Classification.ROUTE_LEAK,
    typeLabel: 'ROUTE LEAK',
    impactLine: '24.6K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS13335 CLOUDFLARENET',
    secondaryLabel: 'Leaker',
    secondaryValue: 'AS264575 V.TAL REDE NEUTRA',
    leakerRpki: RPKIStatus.RPKI_STATUS_INVALID,
    victimRpki: RPKIStatus.RPKI_STATUS_VALID,
    prefixesSummary: '104.16.0.0/18 · Sao Paulo, BR',
    uiHex: '#ff5c6c',
    priority: 4,
    resolved: false,
    lat: -23.55,
    lon: -46.63,
    shortLabel: 'Sao Paulo',
    impactedIpv4Ips: 24_600,
  },
  {
    classification: Classification.HIJACK,
    typeLabel: 'HIJACK',
    impactLine: '1.0K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS2497 IIJ',
    secondaryLabel: 'Origin',
    secondaryValue: 'AS45899 VNPT CORP',
    leakerRpki: RPKIStatus.RPKI_STATUS_INVALID,
    victimRpki: RPKIStatus.RPKI_STATUS_VALID,
    prefixesSummary: '202.232.0.0/22 · Tokyo, JP',
    uiHex: '#ff475c',
    priority: 4,
    resolved: false,
    lat: 35.68,
    lon: 139.69,
    shortLabel: 'Tokyo',
    impactedIpv4Ips: 1_024,
  },
  {
    classification: Classification.OUTAGE,
    typeLabel: 'OUTAGE',
    impactLine: '8.2K IPv4 IPs · 12 IPv6 Prefixes (+190%)',
    detailLabel: 'Location',
    detailValue: 'Ashburn, United States across 3 networks',
    uiHex: '#ff5252',
    priority: 4,
    resolved: false,
    lat: 39.04,
    lon: -77.49,
    shortLabel: 'Ashburn',
    impactedIpv4Ips: 8_200,
    impactedIpv6Prefixes: 12,
  },
  {
    classification: Classification.ROUTE_LEAK,
    typeLabel: 'ROUTE LEAK',
    impactLine: '16.4K IPv4 IPs',
    detailLabel: 'Victim',
    detailValue: 'AS1221 TELSTRA',
    secondaryLabel: 'Leaker',
    secondaryValue: 'AS17974 PT TELEKOMUNIKASI',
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

// Realistic global per-country RPKI & IPv6 prefix shares for 4K simulation choropleths
// Tuple: [ISO-A2, totalPrefixes, rpkiValidRatio, ipv6PrefixRatio]
const DEMO_COUNTRY_SPECS: [string, number, number, number][] = [
  ['US', 240_000, 0.54, 0.28],
  ['CA', 28_000, 0.62, 0.24],
  ['MX', 14_000, 0.58, 0.22],
  ['BR', 112_000, 0.78, 0.42],
  ['AR', 16_000, 0.69, 0.26],
  ['CL', 9_200, 0.74, 0.29],
  ['CO', 11_000, 0.66, 0.24],
  ['PE', 6_400, 0.61, 0.20],
  ['VE', 3_200, 0.34, 0.08],
  ['EC', 5_100, 0.72, 0.27],
  ['UY', 2_800, 0.81, 0.34],
  ['BO', 1_900, 0.42, 0.11],
  ['PY', 2_100, 0.56, 0.16],
  ['GB', 48_000, 0.79, 0.32],
  ['DE', 56_000, 0.84, 0.44],
  ['FR', 42_000, 0.86, 0.46],
  ['NL', 36_000, 0.89, 0.39],
  ['BE', 11_000, 0.88, 0.48],
  ['ES', 24_000, 0.76, 0.21],
  ['IT', 26_000, 0.72, 0.19],
  ['PT', 8_500, 0.82, 0.31],
  ['CH', 16_000, 0.85, 0.37],
  ['AT', 12_000, 0.81, 0.33],
  ['SE', 18_000, 0.87, 0.35],
  ['NO', 11_000, 0.86, 0.34],
  ['FI', 10_500, 0.88, 0.41],
  ['DK', 9_800, 0.84, 0.28],
  ['IE', 9_400, 0.77, 0.29],
  ['PL', 29_000, 0.78, 0.27],
  ['CZ', 14_000, 0.82, 0.32],
  ['RO', 13_000, 0.74, 0.25],
  ['UA', 19_000, 0.68, 0.18],
  ['GR', 6_200, 0.71, 0.26],
  ['HU', 7_800, 0.79, 0.31],
  ['TR', 22_000, 0.52, 0.12],
  ['RU', 58_000, 0.64, 0.16],
  ['KZ', 5_400, 0.48, 0.10],
  ['IL', 9_600, 0.67, 0.24],
  ['SA', 12_000, 0.61, 0.28],
  ['AE', 10_200, 0.73, 0.31],
  ['EG', 7_400, 0.44, 0.11],
  ['MA', 3_600, 0.51, 0.09],
  ['DZ', 2_900, 0.38, 0.07],
  ['NG', 6_800, 0.59, 0.14],
  ['KE', 4_900, 0.68, 0.22],
  ['ZA', 18_000, 0.74, 0.25],
  ['ET', 1_600, 0.26, 0.06],
  ['SD', 1_200, 0.22, 0.05],
  ['YE', 900, 0.18, 0.04],
  ['IR', 11_000, 0.41, 0.12],
  ['IQ', 4_200, 0.33, 0.07],
  ['PK', 8_900, 0.46, 0.11],
  ['IN', 64_000, 0.63, 0.47],
  ['BD', 9_400, 0.57, 0.16],
  ['CN', 98_000, 0.49, 0.31],
  ['HK', 24_000, 0.76, 0.26],
  ['TW', 16_000, 0.79, 0.38],
  ['JP', 46_000, 0.77, 0.41],
  ['KR', 31_000, 0.71, 0.27],
  ['VN', 18_000, 0.83, 0.44],
  ['TH', 15_000, 0.75, 0.36],
  ['MY', 14_000, 0.78, 0.43],
  ['SG', 26_000, 0.84, 0.33],
  ['ID', 34_000, 0.72, 0.26],
  ['PH', 12_000, 0.64, 0.23],
  ['AU', 34_000, 0.81, 0.34],
  ['NZ', 9_200, 0.79, 0.32],
  ['MN', 1_800, 0.52, 0.15],
  ['MM', 2_400, 0.41, 0.14],
  ['UZ', 2_100, 0.37, 0.08],
  ['TZ', 2_200, 0.54, 0.13],
  ['GH', 2_600, 0.58, 0.14],
  ['AO', 1_900, 0.31, 0.07],
  ['MZ', 1_400, 0.36, 0.08],
  ['CD', 1_500, 0.29, 0.06],
  ['CM', 1_300, 0.34, 0.07],
  ['LY', 1_100, 0.24, 0.04],
  ['AF', 1_200, 0.27, 0.05],
  ['GL', 450, 0.68, 0.22],
  ['IS', 2_400, 0.86, 0.31],
  ['BG', 8_200, 0.76, 0.21],
  ['RS', 4_800, 0.66, 0.15],
  ['HR', 4_600, 0.74, 0.23],
  ['SK', 5_400, 0.79, 0.27],
  ['LT', 5_100, 0.83, 0.29],
  ['LV', 4_400, 0.81, 0.25],
  ['EE', 4_200, 0.85, 0.33],
];

const DEMO_LEADERS = [
  { countryCode: 'YE', eventCount: 68, percentage: 7.4 },
  { countryCode: 'SD', eventCount: 82, percentage: 5.8 },
  { countryCode: 'UA', eventCount: 384, percentage: 3.1 },
  { countryCode: 'BR', eventCount: 412, percentage: 2.8 },
  { countryCode: 'IN', eventCount: 318, percentage: 2.1 },
  { countryCode: 'ID', eventCount: 194, percentage: 1.7 },
  { countryCode: 'US', eventCount: 684, percentage: 1.2 },
  { countryCode: 'DE', eventCount: 142, percentage: 0.9 },
  { countryCode: 'FR', eventCount: 118, percentage: 0.6 },
  { countryCode: 'JP', eventCount: 92, percentage: 0.5 },
];

// Simulate the full color layer while keeping the same ranked examples.
const DEMO_VOLATILITY = Object.entries(COUNTRY_TO_ID).map(([countryCode, id]) => {
  const leader = DEMO_LEADERS.find((c) => c.countryCode === countryCode);
  if (leader) {
    return { ...leader, totalCount: Math.round(leader.eventCount * 100 / leader.percentage) };
  }
  const totalCount = 1000 + (id * 73) % 1200;
  const eventCount = id % 5;
  return { countryCode, totalCount, eventCount, percentage: eventCount * 100 / totalCount };
}).sort((a, b) => b.percentage - a.percentage);

const DEMO_COUNTRY_NETWORK_STATS: CountryNetworkStatItem[] = DEMO_COUNTRY_SPECS.map(
  ([countryCode, total, rpkiRatio, ipv6Ratio]) => {
    const ipv6Prefixes = Math.round(total * ipv6Ratio);
    const ipv4Prefixes = Math.max(1, total - ipv6Prefixes);
    const rpkiValid = Math.round(total * rpkiRatio);
    const rpkiInvalid = Math.max(1, Math.round(total * 0.004));
    const rpkiNotFound = Math.max(0, total - rpkiValid - rpkiInvalid);
    return {
      countryCode,
      rpkiValid,
      rpkiInvalid,
      rpkiNotFound,
      ipv4Prefixes,
      ipv6Prefixes,
    };
  },
);

/**
 * Offline simulation generator for visually tuning the 4K broadcast display
 * without requiring a live RIS Live / RouteViews collector.
 */
const DEMO_PEERING_HUBS: PeeringHubItem[] = [
  { city: 'New York', country: 'US', region: 'North America', lat: 40.6943, lon: -73.9249, capacityTbps: 49.8, memberCount: 279, facilityCount: 109 },
  { city: 'Cupertino', country: 'US', region: 'North America', lat: 37.3168, lon: -122.0466, capacityTbps: 42.8, memberCount: 83, facilityCount: 71 },
  { city: 'São Paulo', country: 'BR', region: 'South America', lat: -23.55, lon: -46.6333, capacityTbps: 203.1, memberCount: 77, facilityCount: 82 },
  { city: 'Fortaleza', country: 'BR', region: 'South America', lat: -3.7275, lon: -38.5275, capacityTbps: 42.4, memberCount: 23, facilityCount: 16 },
  { city: 'Amsterdam', country: 'NL', region: 'Europe', lat: 52.3728, lon: 4.8936, capacityTbps: 367.3, memberCount: 191, facilityCount: 95 },
  { city: 'Moscow', country: 'RU', region: 'Europe', lat: 55.7558, lon: 37.6172, capacityTbps: 35.7, memberCount: 105, facilityCount: 48 },
  { city: 'Johannesburg', country: 'ZA', region: 'Africa', lat: -26.0936, lon: 28.0064, capacityTbps: 39.7, memberCount: 43, facilityCount: 12 },
  { city: 'Lagos', country: 'NG', region: 'Africa', lat: 6.455, lon: 3.3841, capacityTbps: 9.2, memberCount: 40, facilityCount: 12 },
  { city: 'Tokyo', country: 'JP', region: 'Asia', lat: 35.6581, lon: 139.7514, capacityTbps: 109.2, memberCount: 117, facilityCount: 59 },
  { city: 'Singapore', country: 'SG', region: 'Asia', lat: 1.3, lon: 103.8, capacityTbps: 119.2, memberCount: 50, facilityCount: 51 },
  { city: 'Hong Kong', country: 'HK', region: 'Asia', lat: 22.3, lon: 114.2, capacityTbps: 76.5, memberCount: 180, facilityCount: 55 },
  { city: 'New Delhi', country: 'IN', region: 'Asia', lat: 28.6139, lon: 77.2089, capacityTbps: 16.5, memberCount: 142, facilityCount: 16 },
  { city: 'Sydney', country: 'AU', region: 'Oceania', lat: -33.8678, lon: 151.21, capacityTbps: 35.2, memberCount: 18, facilityCount: 15 },
];

const DEMO_REGIONAL_BACKBONE: RegionalBackboneItem[] = [
  { region: 'Europe', peeringCapacityTbps: 2107.4, peeringMembers: 10536, facilityCount: 1871, submarineCables: 293, landingPoints: 552 },
  { region: 'Asia', peeringCapacityTbps: 627.2, peeringMembers: 8016, facilityCount: 906, submarineCables: 236, landingPoints: 494 },
  { region: 'North America', peeringCapacityTbps: 545.1, peeringMembers: 10542, facilityCount: 1600, submarineCables: 206, landingPoints: 488 },
  { region: 'South America', peeringCapacityTbps: 412.9, peeringMembers: 5472, facilityCount: 541, submarineCables: 55, landingPoints: 130 },
  { region: 'Africa', peeringCapacityTbps: 100.2, peeringMembers: 1915, facilityCount: 163, submarineCables: 82, landingPoints: 125 },
  { region: 'Oceania', peeringCapacityTbps: 85.3, peeringMembers: 392, facilityCount: 149, submarineCables: 81, landingPoints: 143 },
];

function demoVulnerabilities(nowMs: number) {
  const offset = (new Date(nowMs).getUTCDay() + 6) % 7;
  const monday = nowMs - offset * 86_400_000;
  return create(GetRecentVulnerabilitiesResponseSchema, {
    updatedAt: BigInt(Math.floor(nowMs / 1000)),
    weekly: Array.from({ length: 53 }, (_, i) => ({
      weekStart: new Date(monday - (52 - i) * 7 * 86_400_000).toISOString().slice(0, 10),
      critical: i === 52 ? (offset ? 2 : 1) : 1 + (i * 3 % 7),
      high: i === 52 ? 1 : (i * 5 % 9) % 5,
      belowSeven: i === 52 ? Number(offset > 0) : 1 + (i * 7 % 13) % 3,
    })),
    vulnerabilities: [
      { name: 'Example Edge Gateway Authentication Bypass', vendorProject: 'EdgeCore', product: 'Gateway OS', score: 9.4 },
      { name: 'Example Mail Server Improper Access Control', vendorProject: 'MailGrid', product: 'SMTP Relay', score: 7.5 },
      { name: 'Example Desktop Client Out-of-Bounds Read', vendorProject: 'DeskSuite', product: 'Workspace', score: 9.8 },
      { name: 'Example Network Console Path Traversal', vendorProject: 'NetOps', product: 'Console', score: 6.3 },
      { name: 'Example VPN Concentrator Command Injection', vendorProject: 'TunnelGuard', product: 'SSL-VPN', score: 9.1 },
      { name: 'Example Load Balancer Deserialization Flaw', vendorProject: 'CloudEdge', product: 'ADC', score: 8.4 },
    ].map((item, i) => ({
      name: item.name,
      vendorProject: item.vendorProject,
      product: item.product,
      cveId: `DEMO-000${i + 1}`,
      cvssScore: item.score,
      dateAdded: new Date(nowMs - (i < 3 ? 0 : 86_400_000)).toISOString().slice(0, 10),
    })),
  });
}

export class DemoStreamRunner {
  private readonly pulseBuffer: PulseSmoothingBuffer;
  private readonly onUpdate: (updater: (prev: TelemetrySnapshot) => TelemetrySnapshot) => void;
  private eventTimer: number | null = null;
  private summaryTimer: number | null = null;
  private tickCount = 0;
  private summaryTicks = 0;
  private anomalyCursor = 3;
  private flapSwap = false;
  private readonly startSec = Math.floor(Date.now() / 1000);
  private leaderSinceSec = Math.floor(Date.now() / 1000) - (2 * 86400 + 6 * 3600 + 18 * 60);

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

        if (r < 0.022) {
          cls = Classification.FLAP;
          count = 2 + Math.floor(Math.random() * 8);
        } else if (r < (burstWave ? 0.30 : 0.18)) {
          cls = Classification.PATH_HUNTING;
          count = 3 + Math.floor(Math.random() * 14);
        }

        const spreadLat = hub.lat + (Math.random() - 0.5) * 4.5;
        const spreadLon = hub.lon + (Math.random() - 0.5) * 6.5;
        this.pulseBuffer.ingest(spreadLat, spreadLon, cls, count);
      }

      // Pace rare high-severity anomalies so demo mode clearly showcases errors (~3/s total)
      const rareRoll = Math.random();
      if (rareRoll < 0.28) {
        const hub = pickWeightedHub();
        const kindRoll = Math.random();
        const cls =
          kindRoll < 0.25
            ? Classification.HIJACK
            : kindRoll < 0.52
              ? Classification.OUTAGE
              : kindRoll < 0.78
                ? Classification.ROUTE_LEAK
                : Classification.DDOS_MITIGATION;
        this.pulseBuffer.ingest(
          hub.lat + (Math.random() - 0.5) * 2.5,
          hub.lon + (Math.random() - 0.5) * 3.5,
          cls,
          1 + Math.floor(Math.random() * 5),
        );
      }
    }, 90);

    this.summaryTimer = window.setInterval(() => {
      this.pushSummary();
    }, 1000);
  }

  private seedInitialPulses(): void {
    for (let i = 0; i < 140; i++) {
      const hub = pickWeightedHub();
      const r = Math.random();
      const cls =
        r < 0.025
          ? Classification.FLAP
          : r < 0.19
            ? Classification.PATH_HUNTING
            : Classification.DISCOVERY;
      this.pulseBuffer.ingest(
        hub.lat + (Math.random() - 0.5) * 5,
        hub.lon + (Math.random() - 0.5) * 7,
        cls,
        2 + Math.floor(Math.random() * 16),
      );
    }
    // Seed a few initial errors so demo mode immediately shows each anomaly shape
    for (const cls of [
      Classification.ROUTE_LEAK,
      Classification.OUTAGE,
      Classification.OUTAGE,
      Classification.HIJACK,
      Classification.HIJACK,
      Classification.DDOS_MITIGATION,
    ]) {
      const h = pickWeightedHub();
      this.pulseBuffer.ingest(h.lat, h.lon, cls, 3);
    }
  }

  private pushSummary(): void {
    const nowMs = Date.now();
    this.summaryTicks++;
    const jitter = (base: number, pct = 0.12) =>
      Math.max(0, base * (1 + (Math.random() - 0.5) * 2 * pct));

    // Periodic convergence wave synchronized with pulse bursts
    const waveFactor = Math.max(0, Math.sin(this.summaryTicks * 0.24));
    const huntingBoost = waveFactor > 0.72 ? 2.1 : 1.0 + waveFactor * 0.35;

    const rates: Record<Classification, number> = {
      [Classification.HIJACK]: jitter(0.4, 0.45),
      [Classification.ROUTE_LEAK]: jitter(1.2, 0.35),
      [Classification.OUTAGE]: jitter(0.8, 0.4),
      [Classification.FLAP]: jitter(255.0, 0.14),
      [Classification.PATH_HUNTING]: jitter(2650.0 * huntingBoost, 0.16),
      [Classification.DDOS_MITIGATION]: jitter(0.9, 0.35),
      [Classification.DISCOVERY]: jitter(14400.0 * (1 + waveFactor * 0.12), 0.09),
      [Classification.BOGON]: 0,
      [Classification.MINOR_ROUTE_LEAK]: 0,
      [Classification.UNSPECIFIED]: 0,
    };

    const baseCounts: Record<
      Classification,
      { asns: number; v4p: number; v4ip: bigint; v6p: number; total: bigint }
    > = {
      [Classification.HIJACK]: { asns: 2, v4p: 3, v4ip: 1_280n, v6p: 1, total: 18n },
      [Classification.ROUTE_LEAK]: { asns: 78, v4p: 94, v4ip: 51_200n, v6p: 158, total: 1_120n },
      [Classification.OUTAGE]: { asns: 4, v4p: 9, v4ip: 14_336n, v6p: 3, total: 64n },
      [Classification.FLAP]: { asns: 52, v4p: 39, v4ip: 25_600n, v6p: 54, total: 184_200n },
      [Classification.PATH_HUNTING]: { asns: 965, v4p: 1_680, v4ip: 3_880_000n, v6p: 2_980, total: 1_920_000n },
      [Classification.DDOS_MITIGATION]: { asns: 56, v4p: 284, v4ip: 312n, v6p: 2, total: 4_820n },
      [Classification.DISCOVERY]: { asns: 86_420, v4p: 1_084_200, v4ip: 2_910_000_000n, v6p: 298_400, total: 48_600_000n },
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
      this.leaderSinceSec = Math.floor(Date.now() / 1000);
    }

    const baseFlappiest = [
      create(FlappiestNetworkStatsSchema, {
        asn: 4134,
        networkName: 'CHINANET-BACKBONE',
        prefix: '240e:00ff:e020:100::/48',
        flapCount: 18_420,
        eventRate: this.flapSwap ? 9.8 : 14.6,
        flappingSince: BigInt(this.startSec - (3 * 86400 + 14 * 3600 + 25 * 60)),
        leaderSince: this.flapSwap ? 0n : BigInt(this.leaderSinceSec),
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 264575,
        networkName: 'V.TAL REDE NEUTRA',
        prefix: '2804:014c:6580:4020::/56',
        flapCount: 12_910,
        eventRate: this.flapSwap ? 14.6 : 9.8,
        flappingSince: BigInt(this.startSec - (19 * 3600 + 42 * 60)),
        leaderSince: this.flapSwap ? BigInt(this.leaderSinceSec) : 0n,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 45899,
        networkName: 'VNPT CORP',
        prefix: '14.160.0.0/18',
        flapCount: 9_840,
        eventRate: 7.4,
        flappingSince: BigInt(this.startSec - (6 * 3600 + 15 * 60)),
        leaderSince: 0n,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 9829,
        networkName: 'BSNL-NIB NATIONAL',
        prefix: '59.88.0.0/16',
        flapCount: 7_412,
        eventRate: 5.9,
        flappingSince: BigInt(this.startSec - 48 * 60),
        leaderSince: 0n,
      }),
      create(FlappiestNetworkStatsSchema, {
        asn: 17974,
        networkName: 'PT TELEKOMUNIKASI',
        prefix: '36.64.0.0/17',
        flapCount: 5_980,
        eventRate: 4.1,
        flappingSince: BigInt(this.startSec - (2 * 3600 + 10 * 60)),
        leaderSince: 0n,
      }),
    ];
    const flappiestNetworks = this.flapSwap
      ? [baseFlappiest[1], baseFlappiest[0], ...baseFlappiest.slice(2)]
      : baseFlappiest;

    const flapExpiry = BigInt(Math.floor(nowMs / 1000) + 300);
    function demoCountry(countryCode: string, leader: typeof baseFlappiest[number] | null,
      names: string[], counts: [number, number][], firstAsn: number) {
      // Each pair gives confirmed cycles in the last five and thirty minutes.
      const networks = counts.flatMap(([flapCount, halfHourCount], i) =>
        flapCount >= DEFAULT_FLAPPING_MIN_COUNT && halfHourCount >= DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT
          ? [{ asn: firstAsn + i, networkName: names[i] ?? '', flapCount }] : []);
      if (leader) {
        networks.unshift({
          asn: leader.asn, networkName: leader.networkName, flapCount: Math.round(leader.eventRate * 300),
        });
      }
      return create(FlappingCountrySchema, {
        countryCode, networkCount: networks.length, expiresAt: flapExpiry,
        flapCount: networks.reduce((sum, n) => sum + n.flapCount, 0),
        topNetworks: networks.slice(0, 3),
      });
    }
    const flappingCountries = [
      demoCountry('CN', baseFlappiest[0], ['Yangtze Fiber', 'Pearl Metro', 'Jade Transit', 'Eastlink'],
        [[224, 801], [152, 670], [108, 288], [72, 121], [49, 78], [38, 56], [29, 48], [22, 36], [7, 15], [3, 32]], 64520),
      demoCountry('BR', baseFlappiest[1], ['Serra Telecom', 'Sul Fibra', 'Rede Central', 'Orla Net'],
        [[182, 750], [136, 443], [95, 310], [63, 113], [35, 89], [18, 41], [12, 32], [7, 21]], 64530),
      demoCountry('IN', baseFlappiest[3], ['Deccan Fiber', 'Mumbai Metro', 'Ganga Telecom', 'Coral Link'],
        [[173, 525], [101, 306], [69, 104], [45, 97], [28, 92], [8, 30], [1, 38]], 64540),
      demoCountry('US', null, ['Pacific Edge', 'Prairie Transit', 'Bay Metro', 'Canyon Fiber', 'LakeNet'],
        [[345, 962], [189, 443], [147, 290], [92, 179], [48, 107], [23, 31], [8, 29]], 64550),
      demoCountry('VN', baseFlappiest[2], ['Mekong Fiber', 'Saigon Link', 'Lotus Transit', 'NorthNet'],
        [[97, 329], [63, 307], [32, 88], [16, 53], [4, 36]], 64560),
      demoCountry('DE', null, ['Rhine Networks', 'Alpine Fiber', 'Elbe Transit', 'MainNet', 'Spree Link'],
        [[162, 528], [117, 316], [62, 153], [33, 57], [5, 30]], 64570),
      demoCountry('ID', baseFlappiest[4], ['Java Fiber', 'Island Transit', 'Bali Metro'], [[78, 222], [40, 172], [8, 22]], 64580),
      demoCountry('ZA', null, ['Cape Transit', 'Highveld Fiber'], [[57, 166], [19, 53]], 64590),
    ];

    // Periodically inject a fresh located BGP alert (triggers smart-tour glide & pulse burst)
    const shouldInjectFreshAlert = this.summaryTicks > 1 && this.summaryTicks % 72 === 0;
    let freshAlertTpl: Omit<CriticalAnomalyItem, 'id' | 'timestampMs'> | null = null;
    if (shouldInjectFreshAlert) {
      freshAlertTpl = DEMO_ANOMALIES[this.anomalyCursor % DEMO_ANOMALIES.length];
      this.anomalyCursor++;
      if (freshAlertTpl.lat !== undefined && freshAlertTpl.lon !== undefined) {
        this.pulseBuffer.ingest(
          freshAlertTpl.lat,
          freshAlertTpl.lon,
          freshAlertTpl.classification,
          8,
        );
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
      const risShare = 0.58 + Math.sin(this.summaryTicks * 0.21) * 0.04;
      const risRate = totalRate * risShare;
      const rvRate = Math.max(0, totalRate - risRate);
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

      const seededMetricHistory =
        prev.metricHistory.length > 0
          ? prev.metricHistory
          : Array.from({ length: 48 }, (_, i) => {
              const frac = i / 47;
              const ts = Math.floor(nowMs / 1000) - (47 - i) * 1800;
              const wave = Math.sin(i * 0.35);
              const v4 = Math.round(1_082_000 + frac * 4400 + wave * 600);
              const v6 = Math.round(292_800 + frac * 5800 + Math.cos(i * 0.27) * 320);
              const rpkiV4Valid = BigInt(Math.round(598_000 + frac * 10_400 + wave * 900));
              const rpkiV4Invalid = BigInt(Math.round(4_650 - frac * 300 + Math.abs(wave) * 180));
              const rpkiV4NotFound = BigInt(v4) - rpkiV4Valid - rpkiV4Invalid;
              const rpkiV6Valid = BigInt(Math.round(181_500 + frac * 4_700 + wave * 400));
              const rpkiV6Invalid = BigInt(Math.round(1_260 - frac * 70 + Math.abs(wave) * 45));
              const rpkiV6NotFound = BigInt(v6) - rpkiV6Valid - rpkiV6Invalid;
              return {
                timestamp: ts,
                ipv4Prefixes: v4,
                ipv6Prefixes: v6,
                rpkiValidIpv4: rpkiV4Valid,
                rpkiInvalidIpv4: rpkiV4Invalid,
                rpkiNotFoundIpv4: rpkiV4NotFound > 0n ? rpkiV4NotFound : 0n,
                rpkiValidIpv6: rpkiV6Valid,
                rpkiInvalidIpv6: rpkiV6Invalid,
                rpkiNotFoundIpv6: rpkiV6NotFound > 0n ? rpkiV6NotFound : 0n,
                globalVolatilityPct: Number((2.4 + Math.max(0, Math.sin(i * 0.31)) * 1.9 + (i % 7 === 0 ? 0.8 : 0)).toFixed(2)),
                worstCountryCode: i % 12 < 6 ? 'SD' : 'YE',
                worstCountryPct: Number((18.5 + Math.sin(i * 0.4) * 5.2).toFixed(1)),
                bestCountryCode: i % 10 < 5 ? 'IS' : 'CH',
                bestCountryPct: Number((0.18 + Math.abs(Math.cos(i * 0.3)) * 0.14).toFixed(2)),
                mitigationPrefixes: Math.max(4, Math.round(11 + Math.sin(i * 0.42) * 6 + (i % 9 === 0 ? 5 : 0))),
                mitigationAsns: Math.max(2, Math.round(4 + Math.sin(i * 0.42) * 2)),
                flappingAsns: Math.max(2, Math.round(5 + Math.cos(i * 0.38) * 3)),
                flappingCycles5m: Math.max(45, Math.round(190 + Math.sin(i * 0.33) * 85)),
              };
            });

      return {
        ...prev,
        connectionState: 'demo',
        messagesPerSecond: totalRate,
        rateHistory: seededHistory,
        metricHistory: seededMetricHistory,
        sourceStats: [
          {
            source: 'RIS Live',
            messagesPerSecond: risRate,
            totalCount: BigInt(Math.round(this.summaryTicks * risRate * 1.4)),
          },
          {
            source: 'RouteViews',
            messagesPerSecond: rvRate,
            totalCount: BigInt(Math.round(this.summaryTicks * rvRate * 1.4)),
          },
        ],
        maxPrependedPath: {
          asn: 262589,
          asName: 'INTERNEXA BRASIL',
          prefix: '177.54.192.0/20',
          pathLength: 19,
          prependCount: 14,
        },
        asnCount: 86_520,
        ipv4PrefixCount: 1_086_400,
        ipv6PrefixCount: 298_600,
        ipv4Count: 2_913_972_728n,
        loadingHistorical: false,
        rows,
        rpki: {
          validIpv4: 608_400n,
          invalidIpv4: 4_350n,
          notFoundIpv4: 473_650n,
          validIpv6: 186_200n,
          invalidIpv6: 1_190n,
          notFoundIpv6: 111_210n,
        },
        flappiestNetworks,
        flappingCountries,
        flappingMinCount: DEFAULT_FLAPPING_MIN_COUNT,
        flappingHalfHourMinCount: DEFAULT_FLAPPING_HALF_HOUR_MIN_COUNT,
        flappingNetworkCount: flappingCountries.reduce((sum, c) => sum + c.networkCount, 0),
        topFlappiestAsn: topAsn,
        flappiestChangedAtMs,
        anomalies,
        vulnerabilityCatalog: prev.vulnerabilityCatalog?.vulnerabilities[0]?.dateAdded === new Date(nowMs).toISOString().slice(0, 10)
          ? prev.vulnerabilityCatalog
          : demoVulnerabilities(nowMs),
        mitigationBreakdown: create(MitigationBreakdownSchema, {
          standardOnly: 10, otherOnly: 4, both: 2,
          ipv4Hosts: 8, ipv4Blocks: 3, ipv6Hosts: 3, ipv6Blocks: 2,
        }),
        mitigationPrefixCount: 16,
        mitigationCountries: [
          { countryCode: 'SG', singleIps: 3, addressBlocks: 3, asns: [64496] },
          { countryCode: 'CH', singleIps: 2, addressBlocks: 2, asns: [64498] },
          { countryCode: 'DE', singleIps: 4, addressBlocks: 0, asns: [64498, 64500] },
          { countryCode: 'US', singleIps: 1, addressBlocks: 0, asns: [64497, 64500] },
          { countryCode: 'AU', singleIps: 1, addressBlocks: 0, asns: [64499] },
        ].map((country) => create(MitigationCountrySchema, {
          ...country, expiresAt: BigInt(Math.floor(nowMs / 1000) + 300),
        })),
        mitigations: [
          { asn: 64496, asName: 'Pacific Edge', lat: 1.35, lon: 103.82, v4: 5, len4: 24, v6: 1, len6: 64,
            prefixes: ['192.0.2.0/24', '2001:db8:10::/64'] },
          { asn: 64498, asName: 'Alpine Fiber', lat: 47.38, lon: 8.54, v4: 2, len4: 28, v6: 3, len6: 48,
            prefixes: ['2001:db8:20::/48', '198.51.100.32/28'] },
          { asn: 64500, asName: 'Rhine Networks', lat: 50.11, lon: 8.68, v4: 4, len4: 32, v6: 0, len6: 0,
            prefixes: ['203.0.113.7/32', '203.0.113.81/32'] },
          { asn: 64497, asName: 'Prairie Transit', lat: 41.88, lon: -87.63, v4: 1, len4: 32, v6: 0, len6: 0,
            prefixes: ['203.0.113.7/32'] },
          { asn: 64499, asName: 'Southern Cross', lat: -33.87, lon: 151.21, v4: 0, len4: 0, v6: 1, len6: 128,
            prefixes: ['2001:db8:30::1/128'] },
        ].map(({ asn, asName, lat, lon, v4, len4, v6, len6, prefixes }) => create(MitigationMarkerSchema, {
          asn, asName, geo: { lat, lon }, expiresAt: BigInt(Math.floor(nowMs / 1000) + 300),
          prefixCount: v4 + v6, ipv4PrefixCount: v4, ipv6PrefixCount: v6,
          largestIpv4PrefixLength: len4, largestIpv6PrefixLength: len6,
          recentPrefixes: prefixes.map((cidr) => ({
            cidr, originCount: cidr === '203.0.113.7/32' ? 2 : 1,
            expiresAt: BigInt(Math.floor(nowMs / 1000) + 300),
          })),
        })),
        lastAnomalyAddedAtMs,
        volatileCountries: DEMO_VOLATILITY,
        countryNetworkStats: DEMO_COUNTRY_NETWORK_STATS,
        peeringHubs: DEMO_PEERING_HUBS,
        regionalBackbone: DEMO_REGIONAL_BACKBONE,
        upstreamTransits: [
          { asn: 3356, asName: 'LEVEL3 / LUMEN', routeCount: 412_000, percentage: 18.4 },
          { asn: 174, asName: 'COGENT-174', routeCount: 368_000, percentage: 14.9 },
          { asn: 1299, asName: 'ARELION', routeCount: 318_000, percentage: 11.7 },
        ],
        largestOrgName: 'DoD Network Information Center',
        largestOrgIpv4Count: 214_820_000n,
        cloudflareConfigured: true,
        cloudflareUpdatedAt: Math.floor(nowMs / 1000),
        cloudflareLastErrorAt: 0,
        cloudflareRpcError: false,
        seizures: [
          {
            id: 'demo-seizure-218916',
            agencyAsn: 218916,
            agencyName: 'Fiscale Inlichtingen en Opsporingsdienst (FIOD)',
            agencyOrg: 'FIOD',
            agencyCountry: 'NL',
            seizedAsns: [
              {
                asn: 209847,
                name: 'WorkTitans B.V. (THE.Hosting)',
                prefixCount: 165,
                ipv4Ips: 42_240,
                totalIpv4Ips: 42_240,
                totalPrefixes: 165,
                seizedPct: 100,
                seizedAtTs: Math.floor(nowMs / 1000) - 14 * 86_400,
              },
              {
                asn: 33993,
                name: 'UFO Hosting LLC',
                prefixCount: 24,
                ipv4Ips: 6_144,
                totalIpv4Ips: 9_472,
                totalPrefixes: 37,
                seizedPct: 64.9,
                seizedAtTs: Math.floor(nowMs / 1000) - 14 * 86_400,
              },
              {
                asn: 212238,
                name: 'Proton Hosting Ltd',
                prefixCount: 8,
                ipv4Ips: 2_048,
                totalIpv4Ips: 8_192,
                totalPrefixes: 32,
                seizedPct: 25.0,
                seizedAtTs: Math.floor(nowMs / 1000) - 14 * 86_400,
              },
            ],
            prefixCount: 197,
            ipv4Ips: 50_432,
            ipv6Prefixes: 0,
            countries: ['NL', 'US', 'DE', 'FR', 'GB', 'MD', 'LV', 'JP', 'KZ', 'RU', 'CH', 'SE'],
            locations: [
              { city: 'Amsterdam', country: 'NL', lat: 52.37, lon: 4.89, prefixCount: 37 },
              { city: 'Ashburn', country: 'US', lat: 39.04, lon: -77.49, prefixCount: 14 },
              { city: 'Frankfurt', country: 'DE', lat: 50.11, lon: 8.68, prefixCount: 13 },
              { city: 'Chisinau', country: 'MD', lat: 47.01, lon: 28.86, prefixCount: 10 },
              { city: 'Riga', country: 'LV', lat: 56.95, lon: 24.11, prefixCount: 9 },
              { city: 'Tokyo', country: 'JP', lat: 35.68, lon: 139.65, prefixCount: 8 },
              { city: 'Paris', country: 'FR', lat: 48.86, lon: 2.35, prefixCount: 7 },
              { city: 'London', country: 'GB', lat: 51.51, lon: -0.13, prefixCount: 7 },
              { city: 'Almaty', country: 'KZ', lat: 43.24, lon: 76.88, prefixCount: 6 },
              { city: 'Moscow', country: 'RU', lat: 55.76, lon: 37.62, prefixCount: 6 },
              { city: 'Bern', country: 'CH', lat: 46.95, lon: 7.45, prefixCount: 5 },
              { city: 'Stockholm', country: 'SE', lat: 59.33, lon: 18.07, prefixCount: 5 },
            ],
            samplePrefixes: ['91.194.160.0/24', '185.242.85.0/24', '176.120.67.0/24'],
            confidence: 'rdap_confirmed',
            evidence: [
              'ASN registered to FIOD (Netherlands)',
              'RDAP 91.194.160.0 (name): NL-FIOD-SEIZED-NET',
            ],
            rdapUrls: ['https://rdap.org/ip/91.194.160.0'],
            firstSeenTs: Math.floor(nowMs / 1000) - 6 * 86_400,
            lastSeenTs: Math.floor(nowMs / 1000) - 1800,
            rdapCheckedTs: Math.floor(nowMs / 1000) - 600,
            seizedAtTs: Math.floor(nowMs / 1000) - 14 * 86_400,
          },
        ],
        dnsSeizureAgencies: [
          {
            agency: 'FBI / HSI / DOJ',
            agencyCountry: 'US',
            domainCount: 142,
            tlds: ['com', 'net', 'org', 'xyz'],
            nameservers: ['ns1.seizedservers.com', 'ns2.seizedservers.com'],
            latestSeizedTs: Math.floor(nowMs / 1000) - 3 * 86_400,
            lat: 38.9072,
            lon: -77.0369,
            city: 'Washington, D.C.',
          },
          {
            agency: 'U.S. Secret Service',
            agencyCountry: 'US',
            domainCount: 38,
            tlds: ['com', 'net', 'top'],
            nameservers: ['ns1.usssdomainseizure.com', 'ns2.usssdomainseizure.com'],
            latestSeizedTs: Math.floor(nowMs / 1000) - 9 * 86_400,
            lat: 38.9072,
            lon: -77.0369,
            city: 'Washington, D.C.',
          },
          {
            agency: 'Europol',
            agencyCountry: 'NL',
            domainCount: 24,
            tlds: ['com', 'org', 'info'],
            nameservers: ['ns1.operation-endgame.com'],
            latestSeizedTs: Math.floor(nowMs / 1000) - 18 * 86_400,
            lat: 52.0705,
            lon: 4.3007,
            city: 'The Hague',
          },
        ],
        dnsSeizedDomains: [
          {
            domain: 'example-darkmarket.com',
            tld: 'com',
            nameserver: 'ns1.seizedservers.com',
            agency: 'FBI / HSI / DOJ',
            agencyCountry: 'US',
            firstSeenTs: Math.floor(nowMs / 1000) - 3 * 86_400,
            lastSeenTs: Math.floor(nowMs / 1000) - 600,
            rdapStatus: 'serverHold',
            rdapUpdatedTs: Math.floor(nowMs / 1000) - 3 * 86_400,
            trafficRank: 18_329,
          },
        ],
        dnsZonesScanned: 12,
        dnsLastScanTs: Math.floor(nowMs / 1000) - 600,
        latencyHubs: [
          { id: 'lax', city: 'Los Angeles', country: 'US', region: 'North America', lat: 34.05, lon: -118.24 },
          { id: 'nyc', city: 'New York', country: 'US', region: 'North America', lat: 40.71, lon: -74.01 },
          { id: 'gru', city: 'São Paulo', country: 'BR', region: 'South America', lat: -23.55, lon: -46.63 },
          { id: 'lon', city: 'London', country: 'GB', region: 'Europe', lat: 51.51, lon: -0.13 },
          { id: 'fra', city: 'Frankfurt', country: 'DE', region: 'Europe', lat: 50.11, lon: 8.68 },
          { id: 'jnb', city: 'Johannesburg', country: 'ZA', region: 'Africa', lat: -26.2, lon: 28.05 },
          { id: 'bom', city: 'Mumbai', country: 'IN', region: 'Asia', lat: 19.08, lon: 72.88 },
          { id: 'sin', city: 'Singapore', country: 'SG', region: 'Asia', lat: 1.35, lon: 103.82 },
          { id: 'tyo', city: 'Tokyo', country: 'JP', region: 'Asia', lat: 35.68, lon: 139.65 },
          { id: 'syd', city: 'Sydney', country: 'AU', region: 'Oceania', lat: -33.87, lon: 151.21 },
        ],
        latencyLinks: [
          { fromId: 'lon', toId: 'fra', fromCity: 'London', toCity: 'Frankfurt', fromCountry: 'GB', toCountry: 'DE', fromRegion: 'Europe', toRegion: 'Europe', fromLat: 51.51, fromLon: -0.13, toLat: 50.11, toLon: 8.68, rttMs: 13.4, distanceKm: 638, fiberFloorMs: 6.4, vacuumFloorMs: 4.3, fiberRatio: 2.1, sampleCount: 18, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'lax', toId: 'nyc', fromCity: 'Los Angeles', toCity: 'New York', fromCountry: 'US', toCountry: 'US', fromRegion: 'North America', toRegion: 'North America', fromLat: 34.05, fromLon: -118.24, toLat: 40.71, toLon: -74.01, rttMs: 63.2, distanceKm: 3936, fiberFloorMs: 39.4, vacuumFloorMs: 26.3, fiberRatio: 1.6, sampleCount: 22, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'nyc', toId: 'lon', fromCity: 'New York', toCity: 'London', fromCountry: 'US', toCountry: 'GB', fromRegion: 'North America', toRegion: 'Europe', fromLat: 40.71, fromLon: -74.01, toLat: 51.51, toLon: -0.13, rttMs: 68.5, distanceKm: 5570, fiberFloorMs: 55.7, vacuumFloorMs: 37.2, fiberRatio: 1.23, sampleCount: 26, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'sin', toId: 'tyo', fromCity: 'Singapore', toCity: 'Tokyo', fromCountry: 'SG', toCountry: 'JP', fromRegion: 'Asia', toRegion: 'Asia', fromLat: 1.35, fromLon: 103.82, toLat: 35.68, toLon: 139.65, rttMs: 69.8, distanceKm: 5320, fiberFloorMs: 53.2, vacuumFloorMs: 35.5, fiberRatio: 1.31, sampleCount: 16, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'sin', toId: 'syd', fromCity: 'Singapore', toCity: 'Sydney', fromCountry: 'SG', toCountry: 'AU', fromRegion: 'Asia', toRegion: 'Oceania', fromLat: 1.35, fromLon: 103.82, toLat: -33.87, toLon: 151.21, rttMs: 92.4, distanceKm: 6300, fiberFloorMs: 63.0, vacuumFloorMs: 42.0, fiberRatio: 1.47, sampleCount: 14, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'tyo', toId: 'lax', fromCity: 'Tokyo', toCity: 'Los Angeles', fromCountry: 'JP', toCountry: 'US', fromRegion: 'Asia', toRegion: 'North America', fromLat: 35.68, fromLon: 139.65, toLat: 34.05, toLon: -118.24, rttMs: 104.2, distanceKm: 8815, fiberFloorMs: 88.2, vacuumFloorMs: 58.8, fiberRatio: 1.18, sampleCount: 19, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'nyc', toId: 'gru', fromCity: 'New York', toCity: 'São Paulo', fromCountry: 'US', toCountry: 'BR', fromRegion: 'North America', toRegion: 'South America', fromLat: 40.71, fromLon: -74.01, toLat: -23.55, toLon: -46.63, rttMs: 112.0, distanceKm: 7690, fiberFloorMs: 76.9, vacuumFloorMs: 51.3, fiberRatio: 1.46, sampleCount: 15, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'fra', toId: 'bom', fromCity: 'Frankfurt', toCity: 'Mumbai', fromCountry: 'DE', toCountry: 'IN', fromRegion: 'Europe', toRegion: 'Asia', fromLat: 50.11, fromLon: 8.68, toLat: 19.08, toLon: 72.88, rttMs: 118.6, distanceKm: 6570, fiberFloorMs: 65.7, vacuumFloorMs: 43.8, fiberRatio: 1.81, sampleCount: 12, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'syd', toId: 'lax', fromCity: 'Sydney', toCity: 'Los Angeles', fromCountry: 'AU', toCountry: 'US', fromRegion: 'Oceania', toRegion: 'North America', fromLat: -33.87, fromLon: 151.21, toLat: 34.05, toLon: -118.24, rttMs: 141.5, distanceKm: 12070, fiberFloorMs: 120.7, vacuumFloorMs: 80.5, fiberRatio: 1.17, sampleCount: 16, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'lon', toId: 'jnb', fromCity: 'London', toCity: 'Johannesburg', fromCountry: 'GB', toCountry: 'ZA', fromRegion: 'Europe', toRegion: 'Africa', fromLat: 51.51, fromLon: -0.13, toLat: -26.2, toLon: 28.05, rttMs: 152.0, distanceKm: 9070, fiberFloorMs: 90.7, vacuumFloorMs: 60.5, fiberRatio: 1.68, sampleCount: 13, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'fra', toId: 'sin', fromCity: 'Frankfurt', toCity: 'Singapore', fromCountry: 'DE', toCountry: 'SG', fromRegion: 'Europe', toRegion: 'Asia', fromLat: 50.11, fromLon: 8.68, toLat: 1.35, toLon: 103.82, rttMs: 162.4, distanceKm: 10280, fiberFloorMs: 102.8, vacuumFloorMs: 68.6, fiberRatio: 1.58, sampleCount: 20, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
          { fromId: 'gru', toId: 'jnb', fromCity: 'São Paulo', toCity: 'Johannesburg', fromCountry: 'BR', toCountry: 'ZA', fromRegion: 'South America', toRegion: 'Africa', fromLat: -23.55, fromLon: -46.63, toLat: -26.2, toLon: 28.05, rttMs: 224.0, distanceKm: 7440, fiberFloorMs: 74.4, vacuumFloorMs: 49.6, fiberRatio: 3.01, sampleCount: 10, measuredAt: Math.floor(nowMs / 1000), inMesh: true },
        ],
        latencyUpdatedAt: Math.floor(nowMs / 1000),
        latencySource: 'RIPE Atlas Anchors',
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

/** Deterministic PRNG so demo snapshots look rich and consistent on reload */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildDemoSnapshotBundle(windowSeconds = 300, stressAlerts = false): SnapshotBundle {
  const rand = mulberry32(20261216);
  const scale = Math.max(0.2, windowSeconds / 300);
  const events: ActivityAggregatePoint[] = [];

  for (let i = 0; i < REAL_DEMO_CITIES.length; i++) {
    const [lat, lon, weight] = REAL_DEMO_CITIES[i];
    // Keep ~68% of smaller cities active at any given moment, all major hubs active
    if (weight <= 3 && rand() > 0.55) continue;

    const baseCount = Math.max(2, Math.round((4 + weight * weight * 1.45 + rand() * 24) * scale));
    events.push({
      lat,
      lon,
      classification: Classification.DISCOVERY,
      count: baseCount,
    });

    // Realistic subset of hubs currently experiencing flaps or path hunting (~14%)
    if ((weight >= 10 && rand() < 0.24) || (weight >= 5 && rand() < 0.10)) {
      events.push({
        lat,
        lon,
        classification:
          rand() < 0.55
            ? Classification.FLAP
            : rand() < 0.82
              ? Classification.PATH_HUNTING
              : Classification.DDOS_MITIGATION,
        count: Math.max(4, Math.round((14 + weight * 9 + rand() * 36) * scale)),
      });
    }
  }

  // Critical anomaly focal zones aligned with active demo alerts
  const criticalSpots: [number, number, Classification, number][] = [
    [43.3, 5.37, Classification.OUTAGE, 85], // Marseille
    [-23.55, -46.63, Classification.ROUTE_LEAK, 110], // Sao Paulo
    [35.68, 139.69, Classification.HIJACK, 46], // Tokyo
    [12.9, 30.2, Classification.OUTAGE, 95], // Sudan
    [48.4, 31.2, Classification.OUTAGE, 72], // Ukraine
    [15.6, 48.5, Classification.OUTAGE, 64], // Yemen
  ];
  for (const [lat, lon, classification, count] of criticalSpots) {
    events.push({
      lat,
      lon,
      classification,
      count: Math.max(8, Math.round(count * scale)),
    });
  }

  const nowMs = Date.now();
  const anomalies: CriticalAnomalyItem[] = DEMO_ANOMALIES.slice(0, stressAlerts ? 4 : 3).map(
    (a, idx) => ({
      ...a,
      id: `demo-snap-alert-${idx}`,
      timestampMs: nowMs - idx * 90_000,
    }),
  );

  const cloudflareOutages = [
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
  ];

  if (stressAlerts) {
    cloudflareOutages.push(
      {
        id: 'demo-cf-4',
        source: 'ANNOTATION',
        outageCause: 'CABLE_CUT',
        outageType: 'REGIONAL',
        scope: 'West Africa coastal fiber',
        description: 'WACS subsea fiber disruption impacting regional transit',
        locations: ['NG'],
        asns: [29465],
        asName: 'MTN Nigeria',
        startDate: new Date(nowMs - 2.1 * 3600 * 1000).toISOString(),
        endDate: '',
        ongoing: true,
      },
      {
        id: 'demo-cf-5',
        source: 'ANNOTATION',
        outageCause: 'TECHNICAL_PROBLEM',
        outageType: 'NETWORK',
        scope: 'Global transit backbone',
        description: 'Multi-region control-plane disruption with no single country scope',
        locations: [],
        asns: [174],
        asName: 'Cogent Communications',
        startDate: new Date(nowMs - 0.8 * 3600 * 1000).toISOString(),
        endDate: '',
        ongoing: true,
      },
    );
    events.push({ lat: 9.08, lon: 8.68, classification: Classification.OUTAGE, count: Math.round(74 * scale) });
    events.push({ lat: 39.04, lon: -77.49, classification: Classification.OUTAGE, count: Math.round(68 * scale) });
  }

  return {
    windowSeconds,
    timestampSec: Math.floor(nowMs / 1000),
    events,
    anomalies,
    cloudflareOutages,
  };
}

interface DemoTurbulenceEpisode {
  cityIndices: number[];
  startFrame: number;
  durationFrames: number;
  peakCount: number;
  classification: Classification;
  phaseOffset: number;
}

/**
 * Generates a realistic 1m/5m BGP history sequence across 600 real global internet cities:
 *   - Exact real city coordinates & IP weights extracted from city-ips.png
 *   - Temporally correlated per-city AR(1) routing rates + 2-state Markov bursts for small ISPs
 *     (eliminates artificial frame-to-frame strobe flickering)
 *   - Diurnal solar-hour wave + subtle 03:00 local maintenance windows
 *   - Multi-minute localized flap/path-hunting/DDoS episodes & regional corridor ripples
 *   - Evolving outages, route leaks, and hijacks synced to alert callouts
 */
export function buildDemoHistoryFrames(
  hours = 24,
  bucketSeconds = 60,
  stressAlerts = false,
): SnapshotBundle[] {
  const totalSec = Math.max(600, Math.round(hours * 3600));
  const stepSec = Math.max(60, bucketSeconds);
  const frameCount = Math.min(1440, Math.max(12, Math.floor(totalSec / stepSec)));
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - frameCount * stepSec;
  const scale = Math.max(0.22, stepSec / 300);
  const cityCount = REAL_DEMO_CITIES.length;

  const initRand = mulberry32(20261218);

  // Per-city temporally correlated state (AR(1) baseline + Markov active gate for smaller hubs)
  const cityLevel = new Float32Array(cityCount);
  const cityActive = new Uint8Array(cityCount);
  const cityPhase = new Float32Array(cityCount);
  for (let c = 0; c < cityCount; c++) {
    const w = REAL_DEMO_CITIES[c][2];
    cityLevel[c] = 0.7 + initRand() * 0.6;
    cityActive[c] = w >= 4 || initRand() < 0.48 ? 1 : 0;
    cityPhase[c] = initRand() * Math.PI * 2;
  }

  // Pre-generate multi-minute turbulence episodes (both single-city flap storms and regional corridor ripples)
  const episodes: DemoTurbulenceEpisode[] = [];
  const episodeCount = Math.max(36, Math.round(frameCount * 0.065));
  for (let e = 0; e < episodeCount; e++) {
    // Bias slightly toward larger metros while allowing regional ISPs to flap too
    const centerIdx = Math.min(
      cityCount - 1,
      Math.floor(Math.pow(initRand(), 1.35) * cityCount),
    );
    const [cLat, cLon, cWeight] = REAL_DEMO_CITIES[centerIdx];
    const isCorridorRipple = initRand() < 0.22;
    const cityIndices = [centerIdx];
    if (isCorridorRipple) {
      for (let j = 0; j < cityCount && cityIndices.length < 6; j++) {
        if (j === centerIdx) continue;
        const [lat, lon] = REAL_DEMO_CITIES[j];
        if (Math.abs(lat - cLat) < 5.5 && Math.abs(lon - cLon) < 7.5 && initRand() < 0.45) {
          cityIndices.push(j);
        }
      }
    }

    const durationMin = isCorridorRipple ? 18 + initRand() * 35 : 8 + initRand() * 28;
    const durationFrames = Math.max(3, Math.round((durationMin * 60) / stepSec));
    // Ensure several episodes are already active near frame 0 so the timelapse opens richly
    const startFrame =
      e < 10
        ? -Math.floor(initRand() * Math.max(1, durationFrames * 0.5))
        : Math.floor(initRand() * Math.max(1, frameCount - Math.floor(durationFrames * 0.5)));
    const roll = initRand();
    const classification =
      roll < 0.58
        ? Classification.FLAP
        : roll < 0.86
          ? Classification.PATH_HUNTING
          : Classification.DDOS_MITIGATION;

    episodes.push({
      cityIndices,
      startFrame,
      durationFrames,
      peakCount: Math.round((32 + cWeight * 16 + initRand() * 110) * scale),
      classification,
      phaseOffset: initRand() * Math.PI * 2,
    });
  }

  // Persistent chronic flappers (a few ASNs always smolder slowly across hours in real RIS Live)
  const chronicFlappers: number[] = [];
  for (let k = 0; k < 8; k++) {
    chronicFlappers.push(Math.floor(initRand() * Math.min(180, cityCount)));
  }

  // Step AR(1) correlation factor scaled to bucket duration (~4-minute correlation half-life)
  const arAlpha = Math.min(0.65, 1 - Math.exp(-stepSec / 260));
  const markovFlipOn = Math.min(0.35, (stepSec / 60) * 0.045);
  const markovFlipOff = Math.min(0.35, (stepSec / 60) * 0.055);

  const frames: SnapshotBundle[] = [];
  for (let f = 0; f < frameCount; f++) {
    const tsSec = startSec + f * stepSec;
    const progress = f / Math.max(1, frameCount - 1);
    const utcHour = ((tsSec / 3600) % 24 + 24) % 24;
    const rand = mulberry32(20261216 + f * 7919);
    const events: ActivityAggregatePoint[] = [];

    for (let c = 0; c < cityCount; c++) {
      const [lat, lon, weight] = REAL_DEMO_CITIES[c];

      // Smoothly evolve small-city active state via Markov chain (multi-minute active bursts, no strobe)
      if (weight <= 3) {
        if (cityActive[c]) {
          if (rand() < markovFlipOff) cityActive[c] = 0;
        } else {
          if (rand() < markovFlipOn) cityActive[c] = 1;
        }
      }

      // Diurnal curve synced to local solar hour + mild 03:00 local maintenance swell
      const localHour = ((utcHour + lon / 15) % 24 + 24) % 24;
      const daytime = 0.5 + 0.5 * Math.cos(((localHour - 14.5) / 24) * Math.PI * 2);
      const maintDist = Math.min(Math.abs(localHour - 3), 24 - Math.abs(localHour - 3));
      const maintenance = Math.exp(-0.5 * (maintDist / 1.4) * (maintDist / 1.4)) * 0.28;
      const diurnal = 0.42 + 0.58 * daytime + maintenance;

      // Temporally correlated AR(1) routing volume (smooth waves + realistic ±12% minute variance)
      const target = diurnal * (0.74 + rand() * 0.52);
      cityLevel[c] = cityLevel[c] * (1 - arAlpha) + target * arAlpha;

      if (!cityActive[c]) continue;

      const minuteMicro = 0.90 + rand() * 0.20;
      const rawBase = (4 + weight * weight * 1.35) * cityLevel[c] * minuteMicro * scale;
      const count = Math.max(1, Math.round(rawBase));
      events.push({
        lat,
        lon,
        classification: Classification.DISCOVERY,
        count,
      });
    }

    // Chronic flappers smoldering slowly over long multi-hour undulations
    for (let k = 0; k < chronicFlappers.length; k++) {
      const cIdx = chronicFlappers[k];
      const [lat, lon, weight] = REAL_DEMO_CITIES[cIdx];
      const wave = 0.45 + 0.55 * Math.sin(progress * Math.PI * 4 + cityPhase[cIdx]);
      if (wave > 0.35) {
        events.push({
          lat,
          lon,
          classification: Classification.FLAP,
          count: Math.max(3, Math.round((16 + weight * 6) * wave * scale)),
        });
      }
    }

    // Multi-minute localized flap / path-hunting / DDoS episodes with smooth rise & cooling tail
    for (const ep of episodes) {
      if (f < ep.startFrame || f > ep.startFrame + ep.durationFrames) continue;
      const u = (f - ep.startFrame) / Math.max(1, ep.durationFrames);
      const envelope =
        Math.pow(Math.max(0.01, u), 0.55) * Math.pow(Math.max(0.01, 1 - u), 1.45) * 3.1;
      const rippleOsc = 0.84 + 0.16 * Math.sin(u * Math.PI * 5 + ep.phaseOffset);
      for (let i = 0; i < ep.cityIndices.length; i++) {
        const cIdx = ep.cityIndices[i];
        const [lat, lon] = REAL_DEMO_CITIES[cIdx];
        const atten = i === 0 ? 1.0 : 0.52;
        const count = Math.max(
          2,
          Math.round(ep.peakCount * Math.min(1.15, envelope) * rippleOsc * atten),
        );
        events.push({
          lat,
          lon,
          classification: ep.classification,
          count,
        });
      }
    }

    // Staggered realistic outages & routing anomalies evolving over the 24h timeline
    const anomalies: CriticalAnomalyItem[] = [];
    const cloudflareOutages = [];
    const tsMs = tsSec * 1000;

    if (stressAlerts || (progress >= 0.04 && progress <= 0.68)) {
      cloudflareOutages.push({
        id: 'demo-cf-sd',
        source: 'ANNOTATION',
        outageCause: 'POWER_OUTAGE',
        outageType: 'NATIONWIDE',
        scope: 'National grid disruption',
        description: '',
        locations: ['SD'],
        asns: [],
        asName: '',
        startDate: new Date(startSec * 1000).toISOString(),
        endDate: '',
        ongoing: true,
      });
      events.push({ lat: 12.9, lon: 30.2, classification: Classification.OUTAGE, count: Math.round(80 * scale) });
    }
    if (stressAlerts || (progress >= 0.18 && progress <= 0.85)) {
      cloudflareOutages.push({
        id: 'demo-cf-ye',
        source: 'ANNOTATION',
        outageCause: 'CABLE_CUT',
        outageType: 'REGIONAL',
        scope: 'Red Sea corridor',
        description: '',
        locations: ['YE'],
        asns: [30873],
        asName: 'YemenNet',
        startDate: new Date(startSec * 1000).toISOString(),
        endDate: '',
        ongoing: true,
      });
      events.push({ lat: 15.6, lon: 48.5, classification: Classification.OUTAGE, count: Math.round(70 * scale) });
    }
    if (stressAlerts || progress >= 0.44) {
      cloudflareOutages.push({
        id: 'demo-cf-ua',
        source: 'TRAFFIC_ANOMALY',
        outageCause: 'TRAFFIC_ANOMALY',
        outageType: 'LOCATION',
        scope: 'Ukraine',
        description: '',
        locations: ['UA'],
        asns: [],
        asName: '',
        startDate: new Date(startSec * 1000).toISOString(),
        endDate: '',
        ongoing: true,
      });
      events.push({ lat: 48.4, lon: 31.2, classification: Classification.OUTAGE, count: Math.round(68 * scale) });
    }
    if (stressAlerts || (progress >= 0.12 && progress <= 0.42)) {
      anomalies.push({ ...DEMO_ANOMALIES[1], id: 'demo-tl-br', timestampMs: tsMs });
      events.push({ lat: -23.55, lon: -46.63, classification: Classification.ROUTE_LEAK, count: Math.round(90 * scale) });
    }
    if (stressAlerts || (progress >= 0.56 && progress <= 0.88)) {
      anomalies.push({ ...DEMO_ANOMALIES[2], id: 'demo-tl-jp', timestampMs: tsMs });
      events.push({ lat: 35.68, lon: 139.69, classification: Classification.HIJACK, count: Math.round(60 * scale) });
    }
    if (stressAlerts) {
      anomalies.push({ ...DEMO_ANOMALIES[3], id: 'demo-tl-us', timestampMs: tsMs });
      cloudflareOutages.push(
        {
          id: 'demo-cf-ng',
          source: 'ANNOTATION',
          outageCause: 'CABLE_CUT',
          outageType: 'REGIONAL',
          scope: 'West Africa coastal fiber',
          description: '',
          locations: ['NG'],
          asns: [29465],
          asName: 'MTN Nigeria',
          startDate: new Date(startSec * 1000).toISOString(),
          endDate: '',
          ongoing: true,
        },
        {
          id: 'demo-cf-global',
          source: 'ANNOTATION',
          outageCause: 'TECHNICAL_PROBLEM',
          outageType: 'NETWORK',
          scope: 'Global transit backbone',
          description: '',
          locations: [],
          asns: [174],
          asName: 'Cogent Communications',
          startDate: new Date(startSec * 1000).toISOString(),
          endDate: '',
          ongoing: true,
        },
      );
      events.push({ lat: 39.04, lon: -77.49, classification: Classification.OUTAGE, count: Math.round(68 * scale) });
      events.push({ lat: 9.08, lon: 8.68, classification: Classification.OUTAGE, count: Math.round(74 * scale) });
    }

    frames.push({
      windowSeconds: stepSec,
      timestampSec: tsSec,
      events,
      anomalies,
      cloudflareOutages,
    });
  }

  return frames;
}
