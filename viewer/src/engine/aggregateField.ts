import { Classification } from '../gen/livemap/v1/livemap_pb';
import type { PlacedMarker } from '../components/CloudflareOutageOverlay';
import {
  extractCountryCode,
  type ActivityAggregatePoint,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
} from '../grpc/liveMapClient';
import { COUNTRY_CENTROIDS } from './countryCentroids';
import { projectMollweide } from '../renderer/mollweide';
import type { HeatmapSplatPoint } from '../renderer/WebGLMapRenderer';

type HeatChannel = 0 | 1 | 2; // 0=base activity, 1=turbulence (flap/hunting/ddos), 2=critical

function channelForClassification(c: Classification): HeatChannel {
  switch (c) {
    case Classification.BOGON:
    case Classification.HIJACK:
    case Classification.ROUTE_LEAK:
    case Classification.MINOR_ROUTE_LEAK:
    case Classification.OUTAGE:
      return 2;
    case Classification.FLAP:
    case Classification.PATH_HUNTING:
    case Classification.DDOS_MITIGATION:
      return 1;
    case Classification.DISCOVERY:
    default:
      return 0;
  }
}

interface CellAccumulator {
  sumLat: number;
  sumLon: number;
  count: number;
  channel: HeatChannel;
}

/**
 * Converts windowed 1m/5m BGP aggregate events + active alert locations into
 * smooth 3-channel Gaussian splats for the continuous 2-pass GPU thermal heatmap.
 */
export function buildHeatmapSplats(
  events: ActivityAggregatePoint[],
  anomalies: CriticalAnomalyItem[],
  cloudflareOutages: CloudflareOutageItem[],
): HeatmapSplatPoint[] {
  const cells = new Map<string, CellAccumulator>();

  // Fine 0.25-degree spatial binning preserves distinct neighboring metro hubs
  const addCell = (lat: number, lon: number, channel: HeatChannel, count: number) => {
    if (count <= 0 || (lat === 0 && lon === 0)) return;
    const latBin = Math.round(lat * 4);
    const lonBin = Math.round(lon * 4);
    const key = `${channel}:${latBin}:${lonBin}`;
    const existing = cells.get(key);
    if (existing) {
      existing.sumLat += lat * count;
      existing.sumLon += lon * count;
      existing.count += count;
    } else {
      cells.set(key, {
        sumLat: lat * count,
        sumLon: lon * count,
        count,
        channel,
      });
    }
  };

  for (const ev of events) {
    if (ev.count <= 0 || (ev.lat === 0 && ev.lon === 0)) continue;
    const ch = channelForClassification(ev.classification);
    addCell(ev.lat, ev.lon, ch, ev.count);
  }

  // Ensure every active Cloudflare outage and located BGP alert produces a clear crimson thermal peak
  const ensureCriticalPeak = (lat: number, lon: number, boostCount: number) => {
    if (lat === 0 && lon === 0) return;
    const latBin = Math.round(lat * 4);
    const lonBin = Math.round(lon * 4);
    const key = `2:${latBin}:${lonBin}`;
    const existing = cells.get(key);
    if (existing) {
      if (existing.count < boostCount) {
        const delta = boostCount - existing.count;
        existing.sumLat += lat * delta;
        existing.sumLon += lon * delta;
        existing.count = boostCount;
      }
    } else {
      cells.set(key, {
        sumLat: lat * boostCount,
        sumLon: lon * boostCount,
        count: boostCount,
        channel: 2,
      });
    }
  };

  for (const o of cloudflareOutages) {
    if (!o.ongoing) continue;
    if (o.lat !== undefined && o.lon !== undefined && (o.lat !== 0 || o.lon !== 0)) {
      ensureCriticalPeak(o.lat, o.lon, 95);
      continue;
    }
    const rawCode = o.country || o.locations[0] || '';
    const cc = extractCountryCode(rawCode);
    const centroid = cc ? COUNTRY_CENTROIDS[cc] : undefined;
    if (centroid) {
      ensureCriticalPeak(centroid[0], centroid[1], 95);
    }
  }

  for (const a of anomalies) {
    if (a.resolved || a.lat === undefined || a.lon === undefined) continue;
    ensureCriticalPeak(a.lat, a.lon, 75);
  }

  // Normalize log density per channel so 1m and 5m windows produce a balanced thermal gradient
  const maxLogByChannel: [number, number, number] = [4.6, 3.9, 3.6];
  for (const cell of cells.values()) {
    const l = Math.log1p(cell.count);
    if (l > maxLogByChannel[cell.channel]) {
      maxLogByChannel[cell.channel] = l;
    }
  }

  // Adapt splat gain to active cell density so 4,500-cell real live feeds and 400-cell demo feeds
  // both sit in the same balanced dynamic range without saturating dense continents
  const densityScale = Math.min(1.0, Math.pow(900 / Math.max(900, cells.size), 0.35));

  const splats: HeatmapSplatPoint[] = [];
  for (const cell of cells.values()) {
    const lat = cell.sumLat / cell.count;
    const lon = cell.sumLon / cell.count;
    const { mx, my } = projectMollweide(lat, lon);
    const norm = Math.min(1, Math.log1p(cell.count) / maxLogByChannel[cell.channel]);
    // Power curve keeps low-volume background towns subtle so major hubs and storms stand out
    const shaped = Math.pow(norm, 1.25);

    if (cell.channel === 0) {
      splats.push({
        mx,
        my,
        radius: 0.0105 + 0.0135 * shaped,
        softness: 0.62,
        baseWeight: (0.14 + 0.68 * shaped) * densityScale,
        turbulenceWeight: 0,
        criticalWeight: 0,
      });
    } else if (cell.channel === 1) {
      splats.push({
        mx,
        my,
        radius: 0.0095 + 0.0125 * shaped,
        softness: 0.68,
        baseWeight: 0,
        turbulenceWeight: (0.16 + 0.82 * shaped) * densityScale,
        criticalWeight: 0,
      });
    } else {
      splats.push({
        mx,
        my,
        radius: 0.0125 + 0.0145 * shaped,
        softness: 0.70,
        baseWeight: 0,
        turbulenceWeight: 0,
        criticalWeight: 0.55 + 0.85 * shaped,
      });
    }
  }

  return splats;
}

export type KeyedHeatmapFrame = Map<string, HeatmapSplatPoint>;

function quantile(values: number[], q: number, floorVal: number): number {
  if (values.length === 0) return floorVal;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)));
  return Math.max(floorVal, sorted[idx]);
}

/**
 * Builds keyed spatial splat maps for a timelapse sequence with:
 *   1. Sequence-locked centroids per spatial bin (eliminates inter-minute coordinate jitter),
 *   2. Sliding 2-tick rolling average (prev + current, stride 1) so abrupt spikes smooth over 2 ticks,
 *   3. Robust p98.5 global normalization per channel (prevents one spike from dimming 24h),
 *   4. C2-smooth cubic B-spline sampling via `sampleCubicBSplineHeatmapFrames` feeding the GPU fluid field.
 */
export function buildSmoothedTimelapseFrames(
  frames: {
    timestampSec?: number;
    windowSeconds?: number;
    events: ActivityAggregatePoint[];
    anomalies: CriticalAnomalyItem[];
    cloudflareOutages: CloudflareOutageItem[];
  }[],
): KeyedHeatmapFrame[] {
  if (frames.length === 0) return [];

  // Pass 1: Bin each frame into 0.25-deg cells and accumulate sequence-wide stable centroids
  const rawMaps: Map<string, CellAccumulator>[] = [];
  const globalCentroids = new Map<string, { sumLat: number; sumLon: number; totalCount: number }>();

  for (const frame of frames) {
    const cells = new Map<string, CellAccumulator>();
    const addCell = (lat: number, lon: number, channel: HeatChannel, count: number) => {
      if (count <= 0 || (lat === 0 && lon === 0)) return;
      const latBin = Math.round(lat * 4);
      const lonBin = Math.round(lon * 4);
      const key = `${channel}:${latBin}:${lonBin}`;
      const existing = cells.get(key);
      if (existing) {
        existing.sumLat += lat * count;
        existing.sumLon += lon * count;
        existing.count += count;
      } else {
        cells.set(key, { sumLat: lat * count, sumLon: lon * count, count, channel });
      }
    };

    for (const ev of frame.events) {
      if (ev.count <= 0 || (ev.lat === 0 && ev.lon === 0)) continue;
      const ch = channelForClassification(ev.classification);
      addCell(ev.lat, ev.lon, ch, ev.count);
    }

    const ensureCritical = (lat: number, lon: number, boost: number) => {
      if (lat === 0 && lon === 0) return;
      const key = `2:${Math.round(lat * 4)}:${Math.round(lon * 4)}`;
      const existing = cells.get(key);
      if (existing) {
        if (existing.count < boost) {
          const delta = boost - existing.count;
          existing.sumLat += lat * delta;
          existing.sumLon += lon * delta;
          existing.count = boost;
        }
      } else {
        cells.set(key, { sumLat: lat * boost, sumLon: lon * boost, count: boost, channel: 2 });
      }
    };

    for (const o of frame.cloudflareOutages) {
      if (!o.ongoing) continue;
      if (o.lat !== undefined && o.lon !== undefined && (o.lat !== 0 || o.lon !== 0)) {
        ensureCritical(o.lat, o.lon, 95);
      } else {
        const cc = extractCountryCode(o.country || o.locations[0] || '');
        const c = cc ? COUNTRY_CENTROIDS[cc] : undefined;
        if (c) ensureCritical(c[0], c[1], 95);
      }
    }
    for (const a of frame.anomalies) {
      if (a.resolved || a.lat === undefined || a.lon === undefined) continue;
      ensureCritical(a.lat, a.lon, 75);
    }

    for (const [key, cell] of cells) {
      const g = globalCentroids.get(key);
      if (g) {
        g.sumLat += cell.sumLat;
        g.sumLon += cell.sumLon;
        g.totalCount += cell.count;
      } else {
        globalCentroids.set(key, {
          sumLat: cell.sumLat,
          sumLon: cell.sumLon,
          totalCount: cell.count,
        });
      }
    }
    rawMaps.push(cells);
  }

  // Pass 1b: Sliding 2-tick rolling window (prev + current, stride 1) so abrupt changes average over two ticks
  // (e.g., at 1-minute resolution, each tick renders the rolling 2-minute average advancing 1 minute at a time)
  let nominalStepSec = frames[0]?.windowSeconds ?? 60;
  if (frames.length >= 2) {
    const deltas: number[] = [];
    for (let i = 1; i < frames.length; i++) {
      const prevTs = frames[i - 1].timestampSec;
      const curTs = frames[i].timestampSec;
      if (prevTs !== undefined && curTs !== undefined && curTs > prevTs) {
        deltas.push(curTs - prevTs);
      }
    }
    if (deltas.length > 0) {
      deltas.sort((a, b) => a - b);
      nominalStepSec = Math.max(30, deltas[Math.floor(deltas.length / 2)]);
    }
  }
  const maxMergeGapSec = nominalStepSec * 1.75;

  const rolledMaps: Map<string, { count: number; channel: HeatChannel }>[] = [];
  const logSamples: [number[], number[], number[]] = [[], [], []];

  for (let i = 0; i < rawMaps.length; i++) {
    const cur = rawMaps[i];
    const prevTs = i > 0 ? frames[i - 1].timestampSec : undefined;
    const curTs = frames[i].timestampSec;
    const canBlendPrev =
      i > 0 &&
      (prevTs === undefined || curTs === undefined || curTs - prevTs <= maxMergeGapSec);

    const merged = new Map<string, { count: number; channel: HeatChannel }>();
    if (!canBlendPrev) {
      for (const [key, cell] of cur) {
        merged.set(key, { count: cell.count, channel: cell.channel });
      }
    } else {
      const prev = rawMaps[i - 1];
      for (const [key, cell] of prev) {
        merged.set(key, { count: cell.count * 0.5, channel: cell.channel });
      }
      for (const [key, cell] of cur) {
        const existing = merged.get(key);
        if (existing) {
          existing.count += cell.count * 0.5;
        } else {
          merged.set(key, { count: cell.count * 0.5, channel: cell.channel });
        }
      }
    }

    for (const entry of merged.values()) {
      logSamples[entry.channel].push(Math.log1p(entry.count));
    }
    rolledMaps.push(merged);
  }

  // Pre-project stable sequence-wide Mollweide coordinates per cell key
  const stablePos = new Map<string, { mx: number; my: number }>();
  for (const [key, g] of globalCentroids) {
    stablePos.set(key, projectMollweide(g.sumLat / g.totalCount, g.sumLon / g.totalCount));
  }

  // Robust p98.5 ceiling keeps dynamic range vibrant even when one minute has a massive BGP storm
  const normCeil: [number, number, number] = [
    quantile(logSamples[0], 0.985, 4.2),
    quantile(logSamples[1], 0.985, 3.6),
    quantile(logSamples[2], 0.985, 3.4),
  ];

  // Sequence-wide density scale so live multi-thousand-cell feeds keep crisp continental relief
  const avgCellsPerFrame =
    rolledMaps.reduce((acc, m) => acc + m.size, 0) / Math.max(1, rolledMaps.length);
  const densityScale = Math.min(1.0, Math.pow(900 / Math.max(900, avgCellsPerFrame), 0.35));

  // Pass 2: Convert each rolled frame into normalized heat source splats at stable geographic positions
  const keyedFrames: KeyedHeatmapFrame[] = [];
  for (const cells of rolledMaps) {
    const frameMap: KeyedHeatmapFrame = new Map();
    for (const [key, cell] of cells) {
      const pos = stablePos.get(key);
      if (!pos) continue;
      const norm = Math.min(1.15, Math.log1p(cell.count) / normCeil[cell.channel]);
      const shaped = Math.pow(Math.min(1, norm), 1.25);
      const boost = Math.max(0, norm - 1) * 0.34;

      if (cell.channel === 0) {
        frameMap.set(key, {
          mx: pos.mx,
          my: pos.my,
          radius: 0.0105 + 0.0135 * shaped,
          softness: 0.62,
          baseWeight: (0.14 + 0.68 * shaped + boost * 0.28) * densityScale,
          turbulenceWeight: 0,
          criticalWeight: 0,
        });
      } else if (cell.channel === 1) {
        frameMap.set(key, {
          mx: pos.mx,
          my: pos.my,
          radius: 0.0095 + 0.0125 * shaped,
          softness: 0.68,
          baseWeight: 0,
          turbulenceWeight: (0.16 + 0.82 * shaped + boost * 0.32) * densityScale,
          criticalWeight: 0,
        });
      } else {
        frameMap.set(key, {
          mx: pos.mx,
          my: pos.my,
          radius: 0.0125 + 0.0145 * shaped,
          softness: 0.70,
          baseWeight: 0,
          turbulenceWeight: 0,
          criticalWeight: 0.55 + 0.85 * shaped + boost * 0.34,
        });
      }
    }
    keyedFrames.push(frameMap);
  }

  return keyedFrames;
}

/**
 * Evaluates a C2-continuous Uniform Cubic B-Spline across 4 neighboring timelapse frames.
 * Unlike piecewise smoothstep (whose derivative drops to zero at every minute boundary, causing
 * visible pulsing/stuttering), a cubic B-spline maintains smooth velocity and acceleration across
 * every minute transition with strictly non-negative weights (zero ringing or negative dips).
 */
export function sampleCubicBSplineHeatmapFrames(
  frames: KeyedHeatmapFrame[],
  playhead: number,
  loop: boolean,
): HeatmapSplatPoint[] {
  const n = frames.length;
  if (n === 0) return [];
  if (n === 1) return Array.from(frames[0].values());

  const idxAt = (idx: number): number => {
    if (loop) return ((idx % n) + n) % n;
    return Math.max(0, Math.min(n - 1, idx));
  };

  const baseIdx = Math.floor(playhead);
  const t = Math.max(0, Math.min(1, playhead - baseIdx));
  const omt = 1 - t;
  const t2 = t * t;
  const t3 = t2 * t;

  const w0 = (omt * omt * omt) / 6;
  const w1 = (3 * t3 - 6 * t2 + 4) / 6;
  const w2 = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6;
  const w3 = t3 / 6;

  const f0 = frames[idxAt(baseIdx - 1)];
  const f1 = frames[idxAt(baseIdx)];
  const f2 = frames[idxAt(baseIdx + 1)];
  const f3 = frames[idxAt(baseIdx + 2)];

  const acc = new Map<
    string,
    {
      mx: number;
      my: number;
      softness: number;
      weightedRadius: number;
      presence: number;
      baseWeight: number;
      turbulenceWeight: number;
      criticalWeight: number;
    }
  >();

  const accumulate = (frame: KeyedHeatmapFrame, w: number) => {
    if (w <= 1e-5) return;
    for (const [key, p] of frame) {
      const existing = acc.get(key);
      if (existing) {
        existing.weightedRadius += p.radius * w;
        existing.presence += w;
        existing.baseWeight += p.baseWeight * w;
        existing.turbulenceWeight += p.turbulenceWeight * w;
        existing.criticalWeight += p.criticalWeight * w;
      } else {
        acc.set(key, {
          mx: p.mx,
          my: p.my,
          softness: p.softness,
          weightedRadius: p.radius * w,
          presence: w,
          baseWeight: p.baseWeight * w,
          turbulenceWeight: p.turbulenceWeight * w,
          criticalWeight: p.criticalWeight * w,
        });
      }
    }
  };

  accumulate(f0, w0);
  accumulate(f1, w1);
  accumulate(f2, w2);
  accumulate(f3, w3);

  const out: HeatmapSplatPoint[] = [];
  for (const item of acc.values()) {
    const avgRadius = item.weightedRadius / Math.max(item.presence, 1e-4);
    const radiusScale = 0.78 + 0.22 * Math.min(1, item.presence);
    out.push({
      mx: item.mx,
      my: item.my,
      radius: avgRadius * radiusScale,
      softness: item.softness,
      baseWeight: item.baseWeight,
      turbulenceWeight: item.turbulenceWeight,
      criticalWeight: item.criticalWeight,
    });
  }

  return out;
}

/**
 * Linearly morphs matching spatial cells between two timelapse frames (used for direct seeks).
 */
export function morphKeyedHeatmapFrames(
  a: KeyedHeatmapFrame,
  b: KeyedHeatmapFrame,
  tRaw: number,
): HeatmapSplatPoint[] {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t <= 0.001) return Array.from(a.values());
  if (t >= 0.999) return Array.from(b.values());

  const inv = 1 - t;
  const out: HeatmapSplatPoint[] = [];

  for (const [key, pa] of a) {
    const pb = b.get(key);
    if (pb) {
      out.push({
        mx: pa.mx * inv + pb.mx * t,
        my: pa.my * inv + pb.my * t,
        radius: pa.radius * inv + pb.radius * t,
        softness: pa.softness,
        baseWeight: pa.baseWeight * inv + pb.baseWeight * t,
        turbulenceWeight: pa.turbulenceWeight * inv + pb.turbulenceWeight * t,
        criticalWeight: pa.criticalWeight * inv + pb.criticalWeight * t,
      });
    } else {
      out.push({
        mx: pa.mx,
        my: pa.my,
        radius: pa.radius * (0.78 + 0.22 * inv),
        softness: pa.softness,
        baseWeight: pa.baseWeight * inv,
        turbulenceWeight: pa.turbulenceWeight * inv,
        criticalWeight: pa.criticalWeight * inv,
      });
    }
  }

  for (const [key, pb] of b) {
    if (a.has(key)) continue;
    out.push({
      mx: pb.mx,
      my: pb.my,
      radius: pb.radius * (0.78 + 0.22 * t),
      softness: pb.softness,
      baseWeight: pb.baseWeight * t,
      turbulenceWeight: pb.turbulenceWeight * t,
      criticalWeight: pb.criticalWeight * t,
    });
  }

  return out;
}

/**
 * Composites the WebGL2 canvas + alert pins/pills onto an offscreen 2D canvas and
 * triggers a browser PNG download (used by `?mode=snapshot&download=1` or pressing `S`).
 */
export function exportSnapshotPng(
  glCanvas: HTMLCanvasElement,
  markers: PlacedMarker[],
  timestampSec: number,
  windowSeconds: number,
): void {
  const width = glCanvas.width;
  const height = glCanvas.height;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) return;

  ctx.drawImage(glCanvas, 0, 0, width, height);

  // Match viewport-relative sizing from viewer/src/index.css (1rem ~= 0.0155 * min(w, h) at 1080p/4K)
  const rem = Math.max(12, Math.min(width, height) * 0.025);

  // 1. Hairline leader connectors
  for (const m of markers) {
    if (!m.needsLeader || m.labelX === null || m.labelY === null) continue;
    const x1 = (m.xPct / 100) * width;
    const y1 = (m.yPct / 100) * height;
    const x2 = (m.labelX / 100) * width;
    const y2 = (m.labelY / 100) * height;
    ctx.save();
    ctx.strokeStyle =
      m.severity === 'alert' ? 'rgba(255, 68, 68, 0.55)' : 'rgba(255, 176, 72, 0.50)';
    ctx.lineWidth = Math.max(1.5, rem * 0.065);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  // 2. Beacon dots + crisp static outer halo rings
  for (const m of markers) {
    const x = (m.xPct / 100) * width;
    const y = (m.yPct / 100) * height;
    const isAlert = m.severity === 'alert';
    const dotBg = isAlert ? '#ff1f1f' : '#ffa033';
    const ringBorder = isAlert ? 'rgba(255, 36, 36, 0.65)' : 'rgba(255, 160, 51, 0.60)';
    const glow = isAlert ? 'rgba(255, 31, 31, 0.90)' : 'rgba(255, 160, 51, 0.80)';

    ctx.save();
    ctx.strokeStyle = ringBorder;
    ctx.lineWidth = Math.max(1.25, rem * 0.05);
    ctx.beginPath();
    ctx.arc(x, y, rem * 0.58, 0, Math.PI * 2);
    ctx.stroke();

    ctx.shadowColor = glow;
    ctx.shadowBlur = rem * 0.6;
    ctx.fillStyle = dotBg;
    ctx.beginPath();
    ctx.arc(x, y, rem * 0.22, 0, Math.PI * 2);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffe8e2';
    ctx.lineWidth = Math.max(1, rem * 0.045);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Non-overlapping callout pills
  const titlePx = Math.round(rem * 0.58);
  const subPx = Math.round(rem * 0.50);
  const padX = rem * 0.38;
  const padY = rem * 0.16;
  const gap = rem * 0.24;
  const radius = rem * 0.24;

  for (const m of markers) {
    if (!m.snug && (m.labelX === null || m.labelY === null)) continue;
    const isAlert = m.severity === 'alert';
    const borderCol = isAlert ? 'rgba(255, 42, 42, 0.65)' : 'rgba(255, 160, 51, 0.52)';
    const subCol = isAlert ? '#ff6b6b' : '#ffd08f';
    const titleText = m.title.toUpperCase();
    const subText = m.subtitle.toUpperCase();

    ctx.save();
    ctx.font = `700 ${titlePx}px "Barlow Condensed", "Barlow", sans-serif`;
    const titleW = ctx.measureText(titleText).width;
    ctx.font = `600 ${subPx}px "JetBrains Mono", ui-monospace, monospace`;
    const dotW = ctx.measureText('·').width;
    const subW = ctx.measureText(subText).width;

    const pillW = padX * 2 + titleW + gap + dotW + gap + subW;
    const pillH = Math.max(titlePx, subPx) + padY * 2 + rem * 0.12;

    const dotX = (m.xPct / 100) * width;
    const dotY = (m.yPct / 100) * height;
    let left: number;
    let top: number;
    if (m.snug === 'below') {
      left = dotX - pillW / 2;
      top = dotY + rem * 0.62;
    } else if (m.snug === 'above') {
      left = dotX - pillW / 2;
      top = dotY - pillH - rem * 0.62;
    } else if (m.snug === 'right') {
      left = dotX + rem * 0.68;
      top = dotY - pillH / 2;
    } else if (m.snug === 'left') {
      left = dotX - pillW - rem * 0.68;
      top = dotY - pillH / 2;
    } else {
      left = ((m.labelX ?? m.xPct) / 100) * width - pillW / 2;
      top = ((m.labelY ?? m.yPct) / 100) * height - pillH / 2;
    }

    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = rem * 0.55;
    ctx.shadowOffsetY = rem * 0.2;
    ctx.fillStyle = 'rgba(6, 12, 24, 0.92)';
    ctx.beginPath();
    ctx.roundRect(left, top, pillW, pillH, radius);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = Math.max(1, rem * 0.045);
    ctx.stroke();

    const midY = top + pillH / 2;
    ctx.textBaseline = 'middle';
    let cx = left + padX;
    ctx.font = `700 ${titlePx}px "Barlow Condensed", "Barlow", sans-serif`;
    ctx.fillStyle = '#f7fafe';
    ctx.fillText(titleText, cx, midY + 0.5);
    cx += titleW + gap;

    ctx.font = `600 ${subPx}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillStyle = '#829ab4';
    ctx.fillText('·', cx, midY);
    cx += dotW + gap;

    ctx.fillStyle = subCol;
    ctx.fillText(subText, cx, midY);
    ctx.restore();
  }

  const stamp = new Date(timestampSec * 1000).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const link = document.createElement('a');
  link.download = `livemap-${windowSeconds}s-${stamp}Z.png`;
  link.href = out.toDataURL('image/png');
  link.click();
}
