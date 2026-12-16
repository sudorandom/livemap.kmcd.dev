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

  // Coarse 0.5-degree spatial binning per channel keeps regional heat accumulation balanced
  const addCell = (lat: number, lon: number, channel: HeatChannel, count: number) => {
    if (count <= 0 || (lat === 0 && lon === 0)) return;
    const latBin = Math.round(lat * 2);
    const lonBin = Math.round(lon * 2);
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
    // Anomalies also contribute slightly to the underlying base routing heat field
    if (ch > 0) {
      addCell(ev.lat, ev.lon, 0, Math.max(1, Math.round(ev.count * 0.45)));
    }
  }

  // Ensure every active Cloudflare outage and located BGP alert produces a clear crimson thermal peak
  const ensureCriticalPeak = (lat: number, lon: number, boostCount: number) => {
    if (lat === 0 && lon === 0) return;
    const latBin = Math.round(lat * 2);
    const lonBin = Math.round(lon * 2);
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

  const splats: HeatmapSplatPoint[] = [];
  for (const cell of cells.values()) {
    const lat = cell.sumLat / cell.count;
    const lon = cell.sumLon / cell.count;
    const { mx, my } = projectMollweide(lat, lon);
    const norm = Math.min(1, Math.log1p(cell.count) / maxLogByChannel[cell.channel]);
    const shaped = Math.pow(norm, 0.88);

    if (cell.channel === 0) {
      splats.push({
        mx,
        my,
        radius: 0.045 + 0.048 * shaped,
        softness: 0.45,
        baseWeight: 0.10 + 0.32 * shaped,
        turbulenceWeight: 0,
        criticalWeight: 0,
      });
    } else if (cell.channel === 1) {
      splats.push({
        mx,
        my,
        radius: 0.034 + 0.036 * shaped,
        softness: 0.62,
        baseWeight: 0,
        turbulenceWeight: 0.18 + 0.42 * shaped,
        criticalWeight: 0,
      });
    } else {
      splats.push({
        mx,
        my,
        radius: 0.030 + 0.034 * shaped,
        softness: 0.72,
        baseWeight: 0,
        turbulenceWeight: 0,
        criticalWeight: 0.42 + 0.72 * shaped,
      });
    }
  }

  return splats;
}

export type KeyedHeatmapFrame = Map<string, HeatmapSplatPoint>;

/**
 * Builds keyed spatial splat maps for an entire timelapse sequence with a shared
 * global normalization scale and a subtle 3-frame temporal Gaussian filter ([0.2, 0.6, 0.2])
 * so minute-to-minute transitions flow smoothly without abrupt flashing or brightness jumps.
 */
export function buildSmoothedTimelapseFrames(
  frames: {
    events: ActivityAggregatePoint[];
    anomalies: CriticalAnomalyItem[];
    cloudflareOutages: CloudflareOutageItem[];
  }[],
): KeyedHeatmapFrame[] {
  if (frames.length === 0) return [];

  // Pass 1: Build raw 0.5-deg binned cell maps per frame and compute a shared normalization ceiling
  const rawMaps: Map<string, CellAccumulator>[] = [];
  const globalMaxLog: [number, number, number] = [4.6, 3.9, 3.6];

  for (const frame of frames) {
    const cells = new Map<string, CellAccumulator>();
    const addCell = (lat: number, lon: number, channel: HeatChannel, count: number) => {
      if (count <= 0 || (lat === 0 && lon === 0)) return;
      const latBin = Math.round(lat * 2);
      const lonBin = Math.round(lon * 2);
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
      if (ch > 0) addCell(ev.lat, ev.lon, 0, Math.max(1, Math.round(ev.count * 0.45)));
    }

    const ensureCritical = (lat: number, lon: number, boost: number) => {
      if (lat === 0 && lon === 0) return;
      const key = `2:${Math.round(lat * 2)}:${Math.round(lon * 2)}`;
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

    for (const cell of cells.values()) {
      const l = Math.log1p(cell.count);
      if (l > globalMaxLog[cell.channel]) globalMaxLog[cell.channel] = l;
    }
    rawMaps.push(cells);
  }

  // Pass 2: Convert each frame with a 3-frame temporal Gaussian kernel [0.22, 0.56, 0.22]
  const keyedFrames: KeyedHeatmapFrame[] = [];
  for (let i = 0; i < rawMaps.length; i++) {
    const prev = i > 0 ? rawMaps[i - 1] : rawMaps[i];
    const curr = rawMaps[i];
    const next = i < rawMaps.length - 1 ? rawMaps[i + 1] : rawMaps[i];

    const unionKeys = new Set<string>([...prev.keys(), ...curr.keys(), ...next.keys()]);
    const frameMap: KeyedHeatmapFrame = new Map();

    for (const key of unionKeys) {
      const cPrev = prev.get(key);
      const cCurr = curr.get(key);
      const cNext = next.get(key);
      const ref = cCurr ?? cPrev ?? cNext;
      if (!ref) continue;

      const smoothCount =
        (cPrev?.count ?? 0) * 0.22 + (cCurr?.count ?? 0) * 0.56 + (cNext?.count ?? 0) * 0.22;
      if (smoothCount < 0.5) continue;

      const lat = ref.sumLat / ref.count;
      const lon = ref.sumLon / ref.count;
      const { mx, my } = projectMollweide(lat, lon);
      const norm = Math.min(1, Math.log1p(smoothCount) / globalMaxLog[ref.channel]);
      const shaped = Math.pow(norm, 0.88);

      if (ref.channel === 0) {
        frameMap.set(key, {
          mx,
          my,
          radius: 0.045 + 0.048 * shaped,
          softness: 0.45,
          baseWeight: 0.10 + 0.32 * shaped,
          turbulenceWeight: 0,
          criticalWeight: 0,
        });
      } else if (ref.channel === 1) {
        frameMap.set(key, {
          mx,
          my,
          radius: 0.034 + 0.036 * shaped,
          softness: 0.62,
          baseWeight: 0,
          turbulenceWeight: 0.18 + 0.42 * shaped,
          criticalWeight: 0,
        });
      } else {
        frameMap.set(key, {
          mx,
          my,
          radius: 0.030 + 0.034 * shaped,
          softness: 0.72,
          baseWeight: 0,
          turbulenceWeight: 0,
          criticalWeight: 0.42 + 0.72 * shaped,
        });
      }
    }
    keyedFrames.push(frameMap);
  }

  return keyedFrames;
}

/**
 * Morphs matching spatial cells smoothly between consecutive timelapse frames using
 * cubic smoothstep easing so hotspots breathe, swell, and fade without double-blob dips.
 */
export function morphKeyedHeatmapFrames(
  a: KeyedHeatmapFrame,
  b: KeyedHeatmapFrame,
  tRaw: number,
): HeatmapSplatPoint[] {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t <= 0.001) return Array.from(a.values());
  if (t >= 0.999) return Array.from(b.values());

  // Cubic smoothstep eases transitions smoothly across frame boundaries
  const s = t * t * (3 - 2 * t);
  const inv = 1 - s;
  const out: HeatmapSplatPoint[] = [];

  for (const [key, pa] of a) {
    const pb = b.get(key);
    if (pb) {
      out.push({
        mx: pa.mx * inv + pb.mx * s,
        my: pa.my * inv + pb.my * s,
        radius: pa.radius * inv + pb.radius * s,
        softness: pa.softness,
        baseWeight: pa.baseWeight * inv + pb.baseWeight * s,
        turbulenceWeight: pa.turbulenceWeight * inv + pb.turbulenceWeight * s,
        criticalWeight: pa.criticalWeight * inv + pb.criticalWeight * s,
      });
    } else {
      out.push({
        mx: pa.mx,
        my: pa.my,
        radius: pa.radius * (0.72 + 0.28 * inv),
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
      radius: pb.radius * (0.72 + 0.28 * s),
      softness: pb.softness,
      baseWeight: pb.baseWeight * s,
      turbulenceWeight: pb.turbulenceWeight * s,
      criticalWeight: pb.criticalWeight * s,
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
