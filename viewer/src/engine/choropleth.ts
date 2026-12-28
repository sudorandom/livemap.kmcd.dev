import { COUNTRY_TO_ID } from './countryIds';
import type {
  CountryNetworkStatItem,
  DnsSeizureAgencyItem,
  SeizureItem,
  VolatileCountryItem,
} from '../grpc/liveMapClient';

export type MapLens = 'live' | 'rpki' | 'ipv6' | 'volatility' | 'seizures' | 'latency' | 'backbone';

interface ColorStop {
  t: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

function sampleRamp(stops: ColorStop[], tRaw: number): [number, number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t <= stops[0].t) {
    const s = stops[0];
    return [s.r, s.g, s.b, s.a];
  }
  for (let i = 1; i < stops.length; i++) {
    const prev = stops[i - 1];
    const next = stops[i];
    if (t <= next.t) {
      const span = Math.max(1e-5, next.t - prev.t);
      const u = (t - prev.t) / span;
      return [
        Math.round(prev.r + (next.r - prev.r) * u),
        Math.round(prev.g + (next.g - prev.g) * u),
        Math.round(prev.b + (next.b - prev.b) * u),
        Math.round(prev.a + (next.a - prev.a) * u),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last.r, last.g, last.b, last.a];
}

// RPKI valid share: 0% (muted rose-slate) -> 35% (warm amber-slate) -> 62% (rich teal) -> 90%+ (vivid emerald)
const RPKI_STOPS: ColorStop[] = [
  { t: 0.0, r: 88, g: 52, b: 64, a: 215 },
  { t: 0.32, r: 122, g: 98, b: 62, a: 215 },
  { t: 0.58, r: 24, g: 136, b: 126, a: 222 },
  { t: 0.86, r: 22, g: 214, b: 146, a: 238 },
  { t: 1.0, r: 64, g: 245, b: 178, a: 245 },
];

// IPv6 prefix share (0%..45%+): deep navy-slate -> indigo -> violet -> luminous cyan
const IPV6_STOPS: ColorStop[] = [
  { t: 0.0, r: 34, g: 48, b: 74, a: 205 },
  { t: 0.25, r: 66, g: 78, b: 168, a: 218 },
  { t: 0.55, r: 124, g: 92, b: 235, a: 228 },
  { t: 0.85, r: 74, g: 184, b: 250, a: 238 },
  { t: 1.0, r: 118, g: 232, b: 255, a: 245 },
];

// Measured volatility runs from green through orange to red. Unmeasured
// countries retain the neutral base land color.
const VOLATILITY_STOPS: ColorStop[] = [
  { t: 0, r: 20, g: 156, b: 94, a: 225 },
  { t: 0.15, r: 70, g: 183, b: 89, a: 228 },
  { t: 0.46, r: 250, g: 144, b: 34, a: 235 },
  { t: 0.75, r: 246, g: 67, b: 43, a: 244 },
  { t: 1, r: 255, g: 36, b: 48, a: 250 },
];

// Law enforcement seizure footprint: soft bronze (1-2 blocks) -> amber -> bright gold
const SEIZURE_STOPS: ColorStop[] = [
  { t: 0.0, r: 102, g: 76, b: 36, a: 215 },
  { t: 0.28, r: 172, g: 122, b: 38, a: 226 },
  { t: 0.64, r: 238, g: 178, b: 56, a: 238 },
  { t: 1.0, r: 255, g: 224, b: 122, a: 248 },
];

export function seizureCountryTotals(
  seizures: SeizureItem[],
): { code: string; blocks: number }[] {
  const counts = new Map<string, number>();
  for (const s of seizures) {
    const seenFromLocations = new Set<string>();
    if (Array.isArray(s.locations) && s.locations.length > 0) {
      for (const loc of s.locations) {
        const cc = (loc.country || '').trim().toUpperCase();
        if (!cc) continue;
        seenFromLocations.add(cc);
        counts.set(cc, (counts.get(cc) ?? 0) + Math.max(1, loc.prefixCount || 1));
      }
    }
    for (const ccRaw of s.countries ?? []) {
      const cc = ccRaw.trim().toUpperCase();
      if (!cc || seenFromLocations.has(cc)) continue;
      counts.set(cc, (counts.get(cc) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([code, blocks]) => ({ code, blocks }))
    .sort((a, b) => b.blocks - a.blocks || a.code.localeCompare(b.code));
}

export function volatilityTone(percentage: number) {
  return percentage < 1 ? 'emerald' : percentage < 4 ? 'amber' : 'crimson';
}

function fillBaseLand(out: Uint8Array, r: number, g: number, b: number, a: number): void {
  // Entry 0 = ocean (transparent); 1..255 = muted default land for countries with no data
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  for (let id = 1; id < 256; id++) {
    const o = id * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
  }
}

// The collector ranks all measured countries by percentage. Keep the original
// sample minimums and shortlist for callouts, independent of the color layer.
export function volatilityLeaders(countries: VolatileCountryItem[]): VolatileCountryItem[] {
  return [...countries]
    .filter((c) => c.eventCount >= 2 && c.totalCount >= 15 && c.percentage > 0)
    .sort((a, b) => b.percentage - a.percentage || b.eventCount - a.eventCount)
    .slice(0, 40);
}

export function buildChoroplethPalette(
  lens: MapLens,
  countryNetworkStats: CountryNetworkStatItem[],
  volatileCountries: VolatileCountryItem[],
  seizures: SeizureItem[] = [],
  dnsAgencies: DnsSeizureAgencyItem[] = [],
): Uint8Array | null {
  if (lens === 'live' || lens === 'backbone') return null;

  const lut = new Uint8Array(256 * 4);

  if (lens === 'seizures') {
    const totals = seizureCountryTotals(seizures);
    const dnsByCountry = new Map<string, number>();
    for (const a of dnsAgencies) {
      const cc = (a.agencyCountry || '').trim().toUpperCase();
      if (!cc || a.domainCount <= 0) continue;
      dnsByCountry.set(cc, (dnsByCountry.get(cc) ?? 0) + a.domainCount);
    }
    if (totals.length === 0 && dnsByCountry.size === 0) return null;
    fillBaseLand(lut, 24, 34, 48, 178);
    const maxBlocks = Math.max(1, totals[0]?.blocks ?? 1);
    const maxDomains = Math.max(1, ...dnsByCountry.values());
    const shadedCodes = new Set<string>();
    let populated = 0;
    for (const { code, blocks } of totals) {
      const id = COUNTRY_TO_ID[code];
      if (!id) continue;
      const norm =
        maxBlocks <= 1
          ? 0.8
          : Math.pow(Math.min(1, blocks / maxBlocks), 0.45);
      const [r, g, b, a] = sampleRamp(SEIZURE_STOPS, norm);
      const o = id * 4;
      lut[o] = r;
      lut[o + 1] = g;
      lut[o + 2] = b;
      lut[o + 3] = a;
      shadedCodes.add(code);
      populated++;
    }
    for (const [code, domains] of dnsByCountry.entries()) {
      if (shadedCodes.has(code)) continue;
      const id = COUNTRY_TO_ID[code];
      if (!id) continue;
      const norm =
        maxDomains <= 1
          ? 0.65
          : Math.pow(Math.min(1, domains / maxDomains), 0.45);
      const [r, g, b, a] = sampleRamp(IPV6_STOPS, 0.4 + norm * 0.55);
      const o = id * 4;
      lut[o] = r;
      lut[o + 1] = g;
      lut[o + 2] = b;
      lut[o + 3] = a;
      populated++;
    }
    return populated > 0 ? lut : null;
  }

  if (lens === 'rpki') {
    fillBaseLand(lut, 30, 42, 58, 175);
    let populated = 0;
    for (const c of countryNetworkStats) {
      const id = COUNTRY_TO_ID[c.countryCode.toUpperCase()];
      if (!id) continue;
      const total = c.rpkiValid + c.rpkiInvalid + c.rpkiNotFound;
      if (total < 5) continue;
      const ratio = c.rpkiValid / total;
      const [r, g, b, a] = sampleRamp(RPKI_STOPS, ratio);
      const o = id * 4;
      lut[o] = r;
      lut[o + 1] = g;
      lut[o + 2] = b;
      lut[o + 3] = a;
      populated++;
    }
    return populated > 0 ? lut : null;
  }

  if (lens === 'ipv6') {
    fillBaseLand(lut, 28, 38, 56, 175);
    let populated = 0;
    for (const c of countryNetworkStats) {
      const id = COUNTRY_TO_ID[c.countryCode.toUpperCase()];
      if (!id) continue;
      const total = c.ipv4Prefixes + c.ipv6Prefixes;
      if (total < 5) continue;
      const share = c.ipv6Prefixes / total;
      // Scale 0..45% IPv6 prefix share smoothly across full ramp
      const norm = Math.min(1, share / 0.45);
      const [r, g, b, a] = sampleRamp(IPV6_STOPS, norm);
      const o = id * 4;
      lut[o] = r;
      lut[o + 1] = g;
      lut[o + 2] = b;
      lut[o + 3] = a;
      populated++;
    }
    return populated > 0 ? lut : null;
  }

  // Volatility lens (use the same 2+ events / 15+ prefixes floor as volatilityLeaders
  // so orange/red countries on the map always match the bottom rankings)
  fillBaseLand(lut, 26, 36, 50, 180);
  let populated = 0;
  for (const c of volatileCountries) {
    const id = COUNTRY_TO_ID[c.countryCode.toUpperCase()];
    if (!id) continue;
    const effectivePct = c.eventCount >= 2 && c.totalCount >= 15 ? c.percentage : 0;
    // Scale 0..6% anomalous prefix share with a gentle curve so 1-3% spikes glow clearly
    const norm = Math.pow(Math.min(1, effectivePct / 6.0), 0.72);
    const [r, g, b, a] = sampleRamp(VOLATILITY_STOPS, norm);
    const o = id * 4;
    lut[o] = r;
    lut[o + 1] = g;
    lut[o + 2] = b;
    lut[o + 3] = a;
    populated++;
  }
  return populated > 0 ? lut : null;
}

export interface LensDotSample {
  code: string;
  rgb: string;
  r: number;
  g: number;
  b: number;
  /** True when the country is elevated/noteworthy (e.g. amber/red volatility) and merits a stronger halo. */
  elevated: boolean;
}

/**
 * Computes exact gradient colors for a set of microstate/small-country codes using the
 * same color stops and thresholds as `buildChoroplethPalette`.
 */
export function buildMicrostateLensDots(
  lens: MapLens,
  codes: ReadonlySet<string>,
  countryNetworkStats: CountryNetworkStatItem[],
  volatileCountries: VolatileCountryItem[],
  seizures: SeizureItem[] = [],
): LensDotSample[] {
  if (lens === 'live' || lens === 'backbone') return [];
  const out: LensDotSample[] = [];

  if (lens === 'seizures') {
    const totals = seizureCountryTotals(seizures);
    if (totals.length === 0) return [];
    const maxBlocks = Math.max(1, totals[0].blocks);
    for (const { code, blocks } of totals) {
      if (!codes.has(code)) continue;
      const norm =
        maxBlocks <= 1
          ? 0.8
          : Math.pow(Math.min(1, blocks / maxBlocks), 0.45);
      const [r, g, b] = sampleRamp(SEIZURE_STOPS, norm);
      out.push({ code, rgb: `rgb(${r}, ${g}, ${b})`, r, g, b, elevated: blocks >= 3 });
    }
    return out;
  }

  if (lens === 'rpki') {
    for (const c of countryNetworkStats) {
      const code = c.countryCode.toUpperCase();
      if (!codes.has(code)) continue;
      const total = c.rpkiValid + c.rpkiInvalid + c.rpkiNotFound;
      if (total < 5) continue;
      const ratio = c.rpkiValid / total;
      const [r, g, b] = sampleRamp(RPKI_STOPS, ratio);
      out.push({ code, rgb: `rgb(${r}, ${g}, ${b})`, r, g, b, elevated: ratio >= 0.85 || ratio < 0.25 });
    }
    return out;
  }

  if (lens === 'ipv6') {
    for (const c of countryNetworkStats) {
      const code = c.countryCode.toUpperCase();
      if (!codes.has(code)) continue;
      const total = c.ipv4Prefixes + c.ipv6Prefixes;
      if (total < 5) continue;
      const share = c.ipv6Prefixes / total;
      const norm = Math.min(1, share / 0.45);
      const [r, g, b] = sampleRamp(IPV6_STOPS, norm);
      out.push({ code, rgb: `rgb(${r}, ${g}, ${b})`, r, g, b, elevated: share >= 0.3 });
    }
    return out;
  }

  // Volatility lens
  for (const c of volatileCountries) {
    const code = c.countryCode.toUpperCase();
    if (!codes.has(code)) continue;
    const effectivePct = c.eventCount >= 2 && c.totalCount >= 15 ? c.percentage : 0;
    const norm = Math.pow(Math.min(1, effectivePct / 6.0), 0.72);
    const [r, g, b] = sampleRamp(VOLATILITY_STOPS, norm);
    out.push({ code, rgb: `rgb(${r}, ${g}, ${b})`, r, g, b, elevated: effectivePct >= 1.0 });
  }
  return out;
}

export const LENS_LEGEND: Record<
  Exclude<MapLens, 'live'>,
  { label: string; lowLabel: string; highLabel: string; gradient: string }
> = {
  rpki: {
    label: 'RPKI Valid Share',
    lowLabel: '0%',
    highLabel: '100%',
    gradient: 'linear-gradient(90deg, #583440 0%, #7a623e 32%, #18887e 60%, #16d692 88%, #40f5b2 100%)',
  },
  ipv6: {
    label: 'IPv6 Prefix Share',
    lowLabel: '0%',
    highLabel: '45%+',
    gradient: 'linear-gradient(90deg, #22304a 0%, #424ea8 28%, #7c5ceb 58%, #4ab8fa 86%, #76e8ff 100%)',
  },
  volatility: {
    label: 'Anomalous Prefixes',
    lowLabel: 'Calm',
    highLabel: '6%+',
    gradient: `linear-gradient(90deg, ${VOLATILITY_STOPS.map(({ t, r, g, b }) =>
      `rgb(${r}, ${g}, ${b}) ${t * 100}%`).join(', ')})`,
  },
  seizures: {
    label: 'Former Hosting Footprint',
    lowLabel: '1 block',
    highLabel: 'Highest',
    gradient: `linear-gradient(90deg, ${SEIZURE_STOPS.map(({ t, r, g, b }) =>
      `rgb(${r}, ${g}, ${b}) ${t * 100}%`).join(', ')})`,
  },
  latency: {
    label: 'Live Round-Trip Ping',
    lowLabel: '< 70 ms',
    highLabel: '220+ ms',
    gradient: 'linear-gradient(90deg, #34d399 0%, #38bdf8 38%, #fbbf24 72%, #fb7185 100%)',
  },
  backbone: {
    label: 'Peering & Cables',
    lowLabel: 'Regional',
    highLabel: 'Tier-1 IXP',
    gradient: 'linear-gradient(90deg, #4b38d4 0%, #a95cff 55%, #ffe6ff 100%)',
  },
};
