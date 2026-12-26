import { Classification } from '../gen/livemap/v1/livemap_pb';
import { getClassificationMeta, normalizeClassification } from './classifications';
import { projectMollweide } from '../renderer/mollweide';
import type { WebGLMapRenderer } from '../renderer/WebGLMapRenderer';

interface QueuedPulse {
  lat: number;
  lon: number;
  classification: Classification;
  count: number;
  scheduledSec: number;
}

interface CityBucket {
  lat: number;
  lon: number;
  classification: Classification;
  count: number;
}

const MAX_QUEUE_SIZE = 120_000;
const MAX_CITY_BUCKETS = 8_192;
const BATCH_WINDOW_SEC = 0.1;

/**
 * Desynchronized jitter-smoothing buffer ported from Go's bgpengine.
 * Absorbs network bursts, interleaves geographic arrivals, and paces
 * pulses smoothly into the GPU ring buffer at 60fps.
 */
export class PulseSmoothingBuffer {
  private readonly cityMap = new Map<string, CityBucket>();
  private queue: QueuedPulse[] = [];
  private queueHead = 0;
  private nextBatchStartSec = 0;
  private lastFlushSec = 0;
  private firstFlushDone = false;
  private readonly smoothingWindowSec: number;

  public receivedEventsPerSec = 0;
  private recentCount = 0;
  private lastRateCheckSec = 0;

  constructor(smoothingWindowSec = 3.5) {
    this.smoothingWindowSec = smoothingWindowSec;
  }

  public ingest(lat: number, lon: number, rawClass: Classification, count: number): void {
    if ((lat === 0 && lon === 0) || count <= 0) return;
    const classification = normalizeClassification(rawClass);
    const capped = Math.min(count, 100);
    this.recentCount += count;

    // Quantize to ~1.1km grid to match Go's cityBuffer aggregation
    const qLat = Math.round(lat * 100) / 100;
    const qLon = Math.round(lon * 100) / 100;
    const key = `${qLat}|${qLon}|${classification}`;

    const existing = this.cityMap.get(key);
    if (existing) {
      existing.count += capped;
    } else if (this.cityMap.size < MAX_CITY_BUCKETS) {
      this.cityMap.set(key, { lat: qLat, lon: qLon, classification, count: capped });
    }
  }

  public resetOnTimeJump(nowSec: number): void {
    this.cityMap.clear();
    this.queue = [];
    this.queueHead = 0;
    this.nextBatchStartSec = nowSec;
    this.lastFlushSec = nowSec;
    this.firstFlushDone = false;
  }

  public tick(nowSec: number, renderer: WebGLMapRenderer): void {
    // Update smoothed incoming event rate every second
    if (nowSec - this.lastRateCheckSec >= 1.0) {
      const elapsed = Math.max(nowSec - this.lastRateCheckSec, 0.1);
      this.receivedEventsPerSec = this.recentCount / elapsed;
      this.recentCount = 0;
      this.lastRateCheckSec = nowSec;
    }

    // 1. Flush cityMap into shuffled scheduled pulses every 100ms
    if (nowSec - this.lastFlushSec >= BATCH_WINDOW_SEC && this.cityMap.size > 0) {
      this.lastFlushSec = nowSec;
      const batch = Array.from(this.cityMap.values());
      this.cityMap.clear();

      // Fisher-Yates shuffle to break geographic clustering
      for (let i = batch.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = batch[i];
        batch[i] = batch[j];
        batch[j] = tmp;
      }

      const activeQueued = this.queue.length - this.queueHead;
      if (activeQueued < MAX_QUEUE_SIZE) {
        const effectiveWindow = this.firstFlushDone ? this.smoothingWindowSec : 0.1;
        this.firstFlushDone = true;
        let startSec = nowSec + effectiveWindow;
        if (startSec < this.nextBatchStartSec) {
          startSec = this.nextBatchStartSec;
        }
        if (startSec - nowSec > this.smoothingWindowSec + 1.0) {
          startSec = nowSec + effectiveWindow;
        }
        const spacing = BATCH_WINDOW_SEC / Math.max(batch.length, 1);
        for (let i = 0; i < batch.length; i++) {
          const item = batch[i];
          this.queue.push({
            lat: item.lat,
            lon: item.lon,
            classification: item.classification,
            count: item.count,
            scheduledSec: startSec + i * spacing,
          });
        }
        this.nextBatchStartSec = startSec + BATCH_WINDOW_SEC;
      }
    }

    // 2. Drain scheduled pulses ready for emission into GPU ring buffer
    const pending = this.queue.length - this.queueHead;
    const maxPerFrame = pending > 8000 ? 1200 : 320;
    let emitted = 0;

    while (this.queueHead < this.queue.length && emitted < maxPerFrame) {
      const item = this.queue[this.queueHead];
      if (item.scheduledSec > nowSec && pending < 50_000) {
        break;
      }
      this.queueHead++;

      // Drop stale items if backlog exceeds 10s
      if (nowSec - item.scheduledSec > 10.0) {
        continue;
      }

      const meta = getClassificationMeta(item.classification);
      const isCritical = meta.tier === 'critical';
      // Keep rare critical events tightly anchored to their epicenter while fanning dense routine hubs
      const jitterSpan = isCritical ? 0.45 : 1.15;
      const jitterLat = item.lat + (Math.random() - 0.5) * jitterSpan;
      const jitterLon = item.lon + (Math.random() - 0.5) * jitterSpan;
      const { mx, my } = projectMollweide(jitterLat, jitterLon);

      // Normalized Mollweide radius (height = 2.0 units) scaled cleanly by severity
      const baseRad = meta.baseRadius;
      const growth = baseRad * (isCritical ? 0.38 : 0.92);
      const maxRadius = Math.min(
        meta.maxRadius,
        baseRad + Math.log(Math.max(1, item.count)) * growth,
      );
      const [minDur, maxDur] = meta.durationSec;
      const duration = minDur + Math.random() * (maxDur - minDur);

      renderer.addPulse(
        mx,
        my,
        nowSec,
        duration,
        maxRadius,
        meta.shape,
        meta.gpuRgb[0],
        meta.gpuRgb[1],
        meta.gpuRgb[2],
        meta.gpuIntensity,
      );

      // Emit a subtle staggered echo ring for critical anomalies
      if (meta.waves > 1) {
        for (let w = 1; w < meta.waves; w++) {
          const delaySec = w * 0.48;
          // Pair anamorphic flares (Hijack) and target locks (Outage) with a crisp radial shockwave ring
          const echoShape = meta.shape === 2 || meta.shape === 4 ? 0 : meta.shape;
          const echoRadius = maxRadius * (1.0 + w * 0.16);
          const echoDuration = duration * 0.85;
          const echoIntensity = meta.gpuIntensity * Math.pow(0.50, w);
          renderer.addPulse(
            mx,
            my,
            nowSec + delaySec,
            echoDuration,
            echoRadius,
            echoShape,
            meta.gpuRgb[0],
            meta.gpuRgb[1],
            meta.gpuRgb[2],
            echoIntensity,
          );
        }
      }
      emitted++;
    }

    // Compact array head promptly to keep memory flat
    if (this.queueHead > 1024 && this.queueHead >= this.queue.length / 2) {
      this.queue = this.queue.slice(this.queueHead);
      this.queueHead = 0;
    }
  }
}
