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
  /** Base normalized Mollweide radius for GPU pulse */
  baseRadius: number;
  /** Maximum normalized Mollweide radius cap */
  maxRadius: number;
  /** Pulse lifetime range [minSec, maxSec] */
  durationSec: [number, number];
  /** Number of concentric shockwave waves (1 = single pulse, 2-3 = multi-ring impact) */
  waves: number;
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
    shape: 2, // Anamorphic flare (has 1.85x shader scale) + shockwave rings
    gpuRgb: [1.0, 0.08, 0.14],
    gpuIntensity: 1.35,
    baseRadius: 0.032,
    maxRadius: 0.19,
    durationSec: [4.2, 5.6],
    waves: 3,
    uiHex: '#ff475c',
    tier: 'critical',
  },
  [Classification.ROUTE_LEAK]: {
    type: Classification.ROUTE_LEAK,
    name: 'Route Leak',
    shortName: 'ROUTE LEAK',
    priority: 4,
    shape: 1, // Diamond/square
    gpuRgb: [1.0, 0.10, 0.16],
    gpuIntensity: 1.25,
    baseRadius: 0.030,
    maxRadius: 0.185,
    durationSec: [3.4, 4.6],
    waves: 3,
    uiHex: '#ff5c6c',
    tier: 'critical',
  },
  [Classification.MINOR_ROUTE_LEAK]: {
    type: Classification.MINOR_ROUTE_LEAK,
    name: 'Minor Route Leak',
    shortName: 'MINOR LEAK',
    priority: 3,
    shape: 1,
    gpuRgb: [1.0, 0.16, 0.22],
    gpuIntensity: 1.05,
    baseRadius: 0.025,
    maxRadius: 0.16,
    durationSec: [2.8, 3.8],
    waves: 2,
    uiHex: '#ff707c',
    tier: 'critical',
  },
  [Classification.OUTAGE]: {
    type: Classification.OUTAGE,
    name: 'Outage',
    shortName: 'OUTAGE',
    priority: 4,
    shape: 0, // Expanding shockwave rings
    gpuRgb: [1.0, 0.10, 0.10],
    gpuIntensity: 1.32,
    baseRadius: 0.035,
    maxRadius: 0.21,
    durationSec: [4.0, 5.4],
    waves: 3,
    uiHex: '#ff5252',
    tier: 'critical',
  },
  [Classification.BOGON]: {
    type: Classification.BOGON,
    name: 'Bogon / Martian',
    shortName: 'BOGON',
    priority: 3,
    shape: 2,
    gpuRgb: [1.0, 0.10, 0.24],
    gpuIntensity: 1.10,
    baseRadius: 0.026,
    maxRadius: 0.16,
    durationSec: [3.2, 4.2],
    waves: 2,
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
    gpuIntensity: 0.55,
    baseRadius: 0.0145,
    maxRadius: 0.12,
    durationSec: [1.6, 2.3],
    waves: 1,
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
    gpuIntensity: 0.20,
    baseRadius: 0.012,
    maxRadius: 0.10,
    durationSec: [1.4, 2.0],
    waves: 1,
    uiHex: '#c285ff',
    tier: 'policy',
  },
  [Classification.DDOS_MITIGATION]: {
    type: Classification.DDOS_MITIGATION,
    name: 'DDoS Mitigation',
    shortName: 'DDOS MITIG.',
    priority: 1,
    shape: 3, // Triangle
    gpuRgb: [0.78, 0.38, 1.0],
    gpuIntensity: 0.40,
    baseRadius: 0.018,
    maxRadius: 0.125,
    durationSec: [2.0, 2.8],
    waves: 1,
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
    gpuIntensity: 0.13,
    baseRadius: 0.0085,
    maxRadius: 0.085,
    durationSec: [1.1, 1.7],
    waves: 1,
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
    gpuIntensity: 0.13,
    baseRadius: 0.0085,
    maxRadius: 0.085,
    durationSec: [1.1, 1.7],
    waves: 1,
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
