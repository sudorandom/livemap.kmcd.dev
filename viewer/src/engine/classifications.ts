import { Classification } from '../gen/livemap/v1/livemap_pb';
import type { PulseShape } from '../renderer/WebGLMapRenderer';

export interface ClassificationMeta {
  type: Classification;
  name: string;
  shortName: string;
  priority: number;
  shape: PulseShape;
  /** GPU linear-ish RGB [0..1] for additive pulse rendering */
  gpuRgb: [number, number, number];
  /** Base alpha multiplier for additive blending */
  gpuIntensity: number;
  /** Crisp UI text/swatch hex */
  uiHex: string;
  /** Tier grouping for broadcast readability */
  tier: 'critical' | 'bad' | 'policy' | 'discovery';
}

export const CLASSIFICATION_META: Record<Classification, ClassificationMeta> = {
  [Classification.HIJACK]: {
    type: Classification.HIJACK,
    name: 'BGP Hijack',
    shortName: 'HIJACK',
    priority: 4,
    shape: 2, // Anamorphic flare
    gpuRgb: [1.0, 0.14, 0.24],
    gpuIntensity: 0.78,
    uiHex: '#ff475c',
    tier: 'critical',
  },
  [Classification.ROUTE_LEAK]: {
    type: Classification.ROUTE_LEAK,
    name: 'Route Leak',
    shortName: 'ROUTE LEAK',
    priority: 4,
    shape: 1, // Diamond/square
    gpuRgb: [1.0, 0.18, 0.28],
    gpuIntensity: 0.72,
    uiHex: '#ff5c6c',
    tier: 'critical',
  },
  [Classification.MINOR_ROUTE_LEAK]: {
    type: Classification.MINOR_ROUTE_LEAK,
    name: 'Minor Route Leak',
    shortName: 'MINOR LEAK',
    priority: 3,
    shape: 1,
    gpuRgb: [1.0, 0.28, 0.34],
    gpuIntensity: 0.78,
    uiHex: '#ff707c',
    tier: 'critical',
  },
  [Classification.OUTAGE]: {
    type: Classification.OUTAGE,
    name: 'Outage',
    shortName: 'OUTAGE',
    priority: 4,
    shape: 0, // Expanding ring
    gpuRgb: [1.0, 0.22, 0.22],
    gpuIntensity: 0.74,
    uiHex: '#ff5252',
    tier: 'critical',
  },
  [Classification.BOGON]: {
    type: Classification.BOGON,
    name: 'Bogon / Martian',
    shortName: 'BOGON',
    priority: 3,
    shape: 2,
    gpuRgb: [1.0, 0.15, 0.35],
    gpuIntensity: 0.85,
    uiHex: '#ff4d79',
    tier: 'critical',
  },
  [Classification.FLAP]: {
    type: Classification.FLAP,
    name: 'Link Flap',
    shortName: 'FLAP',
    priority: 2,
    shape: 0,
    gpuRgb: [1.0, 0.56, 0.12],
    gpuIntensity: 0.56,
    uiHex: '#ffa033',
    tier: 'bad',
  },
  [Classification.PATH_HUNTING]: {
    type: Classification.PATH_HUNTING,
    name: 'Path Hunting',
    shortName: 'PATH HUNTING',
    priority: 1,
    shape: 0,
    gpuRgb: [0.68, 0.32, 1.0],
    gpuIntensity: 0.45,
    uiHex: '#c285ff',
    tier: 'policy',
  },
  [Classification.DDOS_MITIGATION]: {
    type: Classification.DDOS_MITIGATION,
    name: 'DDoS Mitigation',
    shortName: 'DDOS MITIG.',
    priority: 1,
    shape: 3, // Triangle
    gpuRgb: [0.76, 0.38, 1.0],
    gpuIntensity: 0.72,
    uiHex: '#d296ff',
    tier: 'policy',
  },
  [Classification.DISCOVERY]: {
    type: Classification.DISCOVERY,
    name: 'Discovery',
    shortName: 'DISCOVERY',
    priority: 0,
    shape: 0,
    gpuRgb: [0.08, 0.74, 1.0],
    gpuIntensity: 0.30,
    uiHex: '#5fd4ff',
    tier: 'discovery',
  },
  [Classification.UNSPECIFIED]: {
    type: Classification.UNSPECIFIED,
    name: 'Discovery',
    shortName: 'DISCOVERY',
    priority: 0,
    shape: 0,
    gpuRgb: [0.08, 0.74, 1.0],
    gpuIntensity: 0.30,
    uiHex: '#5fd4ff',
    tier: 'discovery',
  },
};

export const SUMMARY_DISPLAY_ORDER: Classification[] = [
  Classification.HIJACK,
  Classification.ROUTE_LEAK,
  Classification.OUTAGE,
  Classification.FLAP,
  Classification.PATH_HUNTING,
  Classification.DDOS_MITIGATION,
  Classification.DISCOVERY,
];

export function normalizeClassification(c: Classification): Classification {
  if (c === Classification.UNSPECIFIED) return Classification.DISCOVERY;
  return c;
}

export function getClassificationMeta(c: Classification): ClassificationMeta {
  return CLASSIFICATION_META[c] ?? CLASSIFICATION_META[Classification.DISCOVERY];
}

export function formatShortNumber(val: number | bigint): string {
  const n = typeof val === 'bigint' ? Number(val) : val;
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toString();
}

export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0.0';
  if (rate >= 1000) return `${(rate / 1000).toFixed(1)}k`;
  return rate.toFixed(1);
}

export function estimatePrefixIpv4Size(prefix: string): number {
  if (!prefix || prefix.includes(':')) return 0;
  const parts = prefix.split('/');
  if (parts.length !== 2) return 0;
  const mask = Number.parseInt(parts[1], 10);
  if (Number.isNaN(mask) || mask < 0 || mask > 32) return 0;
  return Math.pow(2, 32 - mask);
}
