import { Classification } from '../gen/livemap/v1/livemap_pb';
import { formatShortNumber } from './classifications';
import {
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
  type SnapshotBundle,
} from '../grpc/liveMapClient';

export type OutageScaleTier = 1 | 2 | 3 | 4;

export interface OutageScaleInfo {
  tier: OutageScaleTier;
  /** Short pill suffix like "24.6K IPs", "18 IPv6", "NATIONWIDE", or "REGIONAL" */
  scaleTag: string;
  /** Human-readable impact grade for callout banners */
  severityLabel: string;
  /** Comparable numeric score for ranking the largest disruption of the day */
  rankScore: number;
}

function parseFormattedCount(text: string, regex: RegExp): number {
  const m = text.match(regex);
  if (!m) return 0;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num)) return 0;
  const unit = (m[2] || '').toUpperCase();
  if (unit === 'B') return num * 1_000_000_000;
  if (unit === 'M') return num * 1_000_000;
  if (unit === 'K') return num * 1_000;
  return num;
}

/**
 * Classifies a BGP anomaly's geographic/IP magnitude into a 1..4 visual scale tier.
 */
export function getAnomalyScaleInfo(a: CriticalAnomalyItem): OutageScaleInfo {
  const ipv4 =
    a.impactedIpv4Ips ??
    parseFormattedCount(a.impactLine, /([\d.]+)\s*([KMB])?\s*IPv4/i);
  const ipv6 =
    a.impactedIpv6Prefixes ??
    parseFormattedCount(a.impactLine, /([\d.]+)\s*([KMB])?\s*IPv6/i);

  let tier: OutageScaleTier = 1;
  if (ipv4 >= 100_000 || ipv6 >= 100) {
    tier = 4;
  } else if (ipv4 >= 20_000 || ipv6 >= 30) {
    tier = 3;
  } else if (ipv4 >= 5_000 || ipv6 >= 10) {
    tier = 2;
  }

  let scaleTag = '';
  if (ipv4 >= 256) {
    scaleTag = `${formatShortNumber(Math.round(ipv4))} IPs`;
  } else if (ipv6 > 0) {
    scaleTag = `${formatShortNumber(Math.round(ipv6))} IPv6`;
  }

  const severityLabel =
    tier === 4
      ? 'Massive Impact'
      : tier === 3
        ? 'Large Impact'
        : tier === 2
          ? 'Moderate Impact'
          : 'Localized';

  const rankScore = tier * 1_000_000 + ipv4 + ipv6 * 400;
  return { tier, scaleTag, severityLabel, rankScore };
}

/**
 * Classifies a Cloudflare Radar outage's scope into a 1..4 visual scale tier.
 */
export function getCloudflareOutageScaleInfo(o: CloudflareOutageItem): OutageScaleInfo {
  const typeUpper = (o.outageType || '').toUpperCase();
  const causeUpper = (o.outageCause || '').toUpperCase();

  let tier: OutageScaleTier = 2;
  let scaleTag = 'NETWORK';
  let severityLabel = 'Network Disruption';

  if (typeUpper === 'NATIONWIDE') {
    tier = 4;
    scaleTag = 'NATIONWIDE';
    severityLabel = 'Nationwide Outage';
  } else if (typeUpper === 'COUNTRY') {
    tier = 3;
    scaleTag = o.asns.length > 1 ? `${o.asns.length} NETWORKS` : 'COUNTRY';
    severityLabel = 'Country Outage';
  } else if (typeUpper === 'REGIONAL') {
    tier = 3;
    scaleTag = o.asns.length > 1 ? `${o.asns.length} NETWORKS` : 'REGIONAL';
    severityLabel = o.asns.length > 1 ? 'Multi-Network Outage' : 'Regional Outage';
  } else if (typeUpper === 'LOCATION' || typeUpper === 'TRAFFIC_ANOMALY') {
    tier = 2;
    scaleTag = o.asns.length > 1 ? `${o.asns.length} NETWORKS` : 'LOCATION';
    severityLabel = 'Traffic Drop';
  } else if (o.asns.length > 1) {
    tier = 3;
    scaleTag = `${o.asns.length} NETWORKS`;
    severityLabel = 'Multi-Network Outage';
  } else if (o.asns.length === 1) {
    tier = 2;
    scaleTag = `AS${o.asns[0]}`;
    severityLabel = 'Network Outage';
  }

  // Cable cuts and government shutdowns carry extra regional weight
  const causeBonus =
    causeUpper === 'CABLE_CUT' || causeUpper === 'GOVERNMENT_DIRECTED' ? 250_000 : 0;
  const rankScore = tier * 1_000_000 + causeBonus + o.locations.length * 40_000 + o.asns.length * 15_000;

  return { tier, scaleTag, severityLabel, rankScore };
}

export type TimelapseMilestoneKind =
  | 'peak_updates'
  | 'quietest_minute'
  | 'peak_flaps';

export interface TimelapseMilestone {
  id: string;
  frameIndex: number;
  timestampSec: number;
  kind: TimelapseMilestoneKind;
  badge: string;
  headline: string;
  metric: string;
  detail?: string;
  accentHex: string;
  scaleTier?: OutageScaleTier;
  priority: number;
}

export type AlertSeverityLevel = 'none' | 'warning' | 'alert';

export interface TimelapseSparkPoint {
  frameIndex: number;
  totalUpdates: number;
  flapUpdates: number;
  totalNorm: number;
  flapNorm: number;
  isIncomplete: boolean;
  maxAlertTier: number;
  /** Highest active alert severity on this frame: red ('alert') > orange ('warning') > 'none' */
  topAlertSeverity: AlertSeverityLevel;
}

export interface TimelapseInsights {
  series: TimelapseSparkPoint[];
  milestones: TimelapseMilestone[];
  alertFirstSeenFrame: Record<string, number>;
  medianUpdates: number;
  peakUpdates: number;
  minUpdates: number;
  incompleteCount: number;
  peakFrameIndex: number;
  quietestFrameIndex: number;
}

function formatUtcTimeShort(timestampSec: number): string {
  const d = new Date(timestampSec * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function quantileOf(values: number[], q: number): number {
  if (values.length === 0) return 1;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)));
  return sorted[idx];
}

/**
 * Analyzes an entire loaded timelapse sequence to:
 *  1. Filter out zeros, partial edge frames, and collector-gap incomplete minutes
 *  2. Build a clean normalized 24h activity sparkline series
 *  3. Extract interesting points of the day (peak updates, quietest minute, peak flaps, major outages)
 */
export function analyzeTimelapseHistory(
  frames: SnapshotBundle[],
  bucketSeconds: number,
): TimelapseInsights {
  if (frames.length === 0) {
    return {
      series: [],
      milestones: [],
      alertFirstSeenFrame: {},
      medianUpdates: 0,
      peakUpdates: 0,
      minUpdates: 0,
      incompleteCount: 0,
      peakFrameIndex: -1,
      quietestFrameIndex: -1,
    };
  }

  // Pass 1: Aggregate raw per-frame counts
  const rawTotals = new Float64Array(frames.length);
  const rawFlaps = new Float64Array(frames.length);
  const rawCells = new Int32Array(frames.length);
  const maxAlertTiers = new Uint8Array(frames.length);
  // 0 = none, 1 = warning (orange BGP alert), 2 = alert (red Cloudflare outage)
  const topSeverities = new Uint8Array(frames.length);

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    let total = 0;
    let flaps = 0;
    for (const ev of f.events) {
      if (ev.count <= 0) continue;
      total += ev.count;
      if (
        ev.classification === Classification.FLAP ||
        ev.classification === Classification.PATH_HUNTING ||
        ev.classification === Classification.DDOS_MITIGATION
      ) {
        flaps += ev.count;
      }
    }
    rawTotals[i] = total;
    rawFlaps[i] = flaps;
    rawCells[i] = f.events.length;

    let maxTier = 0;
    let sevRank = 0;
    for (const o of f.cloudflareOutages) {
      if (!o.ongoing) continue;
      const info = getCloudflareOutageScaleInfo(o);
      if (info.tier > maxTier) maxTier = info.tier;
      if (2 > sevRank) sevRank = 2;
    }
    for (const a of f.anomalies) {
      if (a.resolved) continue;
      const info = getAnomalyScaleInfo(a);
      if (info.tier > maxTier) maxTier = info.tier;
      if (1 > sevRank) sevRank = 1;
    }
    maxAlertTiers[i] = maxTier;
    topSeverities[i] = sevRank;
  }

  // Pass 2: Detect collector dropouts / zeros / partial edge minutes
  const nonZeroTotals: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (rawTotals[i] > 0 && rawCells[i] >= 4) {
      nonZeroTotals.push(rawTotals[i]);
    }
  }
  const medianUpdates = medianOf(nonZeroTotals);
  const incompleteFlags = new Uint8Array(frames.length);
  let incompleteCount = 0;

  for (let i = 0; i < frames.length; i++) {
    const total = rawTotals[i];
    const cells = rawCells[i];
    let incomplete = false;

    if (total <= 0 || cells < 4) {
      incomplete = true;
    } else if (
      bucketSeconds > 60 &&
      frames[i].windowSeconds > 0 &&
      frames[i].windowSeconds < bucketSeconds * 0.75
    ) {
      // Partial multi-minute bucket (e.g. only 1 of 2 minutes recorded at an edge or reconnect)
      incomplete = true;
    } else if (medianUpdates > 0) {
      // Severe dropout compared to median minute volume indicates a collector reconnect/stall
      if (total < medianUpdates * 0.30) {
        incomplete = true;
      }
      // Partial leading or trailing bucket
      if ((i === 0 || i === frames.length - 1) && total < medianUpdates * 0.65) {
        incomplete = true;
      }
      // Frame right after a timestamp gap where collector only captured part of the window
      if (i > 0) {
        const dt = frames[i].timestampSec - frames[i - 1].timestampSec;
        if (dt > bucketSeconds * 1.75 && total < medianUpdates * 0.72) {
          incomplete = true;
        }
      }
    }

    if (incomplete) {
      incompleteFlags[i] = 1;
      incompleteCount++;
    }
  }

  // Pass 3: Compute clean sparkline scale & find Peak Updates, Quietest Minute, and Peak Flap Storm
  const validTotals: number[] = [];
  const validFlaps: number[] = [];
  let peakFrameIndex = -1;
  let peakUpdates = -1;
  let quietestFrameIndex = -1;
  let minUpdates = Number.POSITIVE_INFINITY;
  let peakFlapIndex = -1;
  let peakFlaps = -1;

  for (let i = 0; i < frames.length; i++) {
    if (incompleteFlags[i]) continue;
    const total = rawTotals[i];
    const flaps = rawFlaps[i];
    validTotals.push(total);
    validFlaps.push(flaps);

    if (total > peakUpdates) {
      peakUpdates = total;
      peakFrameIndex = i;
    }
    if (total < minUpdates) {
      minUpdates = total;
      quietestFrameIndex = i;
    }
    if (flaps > peakFlaps) {
      peakFlaps = flaps;
      peakFlapIndex = i;
    }
  }

  if (peakFrameIndex < 0) {
    peakUpdates = 0;
    minUpdates = 0;
  }

  const p98Total = Math.max(1, quantileOf(validTotals, 0.98));
  const p02Total = validTotals.length > 0 ? quantileOf(validTotals, 0.02) : 0;
  // Baseline-zoomed sparkline floor makes real diurnal hills and quiet troughs clearly legible
  const sparkFloor = p98Total > p02Total * 1.15 ? p02Total * 0.88 : 0;
  const sparkSpan = Math.max(1, p98Total - sparkFloor);
  const p98Flap = Math.max(1, quantileOf(validFlaps, 0.98));
  const perMinScale = 60 / Math.max(1, bucketSeconds);

  const series: TimelapseSparkPoint[] = [];
  for (let i = 0; i < frames.length; i++) {
    const isIncomplete = incompleteFlags[i] === 1;
    const sevRank = topSeverities[i];
    const topAlertSeverity: AlertSeverityLevel =
      sevRank === 2 ? 'alert' : sevRank === 1 ? 'warning' : 'none';
    series.push({
      frameIndex: i,
      totalUpdates: Math.round(rawTotals[i] * perMinScale),
      flapUpdates: Math.round(rawFlaps[i] * perMinScale),
      totalNorm: isIncomplete
        ? 0
        : Math.max(0.06, Math.min(1, (rawTotals[i] - sparkFloor) / sparkSpan)),
      flapNorm: isIncomplete ? 0 : Math.min(1, rawFlaps[i] / p98Flap),
      isIncomplete,
      maxAlertTier: maxAlertTiers[i],
      topAlertSeverity,
    });
  }

  // Pass 4: Record first-seen frame per alert ID for onset tracking
  const alertFirstSeenFrame: Record<string, number> = {};
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    for (const o of f.cloudflareOutages) {
      if (!o.ongoing) continue;
      if (alertFirstSeenFrame[o.id] === undefined) {
        alertFirstSeenFrame[o.id] = i;
      }
    }
    for (const a of f.anomalies) {
      if (a.resolved) continue;
      if (alertFirstSeenFrame[a.id] === undefined) {
        alertFirstSeenFrame[a.id] = i;
      }
    }
  }

  // Pass 5: Assemble well-spaced global activity milestones (peak volume, quietest complete minute, peak flap storm)
  const milestones: TimelapseMilestone[] = [];
  const minGapFrames = Math.max(8, Math.round(frames.length * 0.045));

  const isNearExisting = (frameIdx: number) =>
    milestones.some((m) => Math.abs(m.frameIndex - frameIdx) < minGapFrames);

  // 1. Peak Updates (highest priority volume highlight)
  if (peakFrameIndex >= 0 && validTotals.length >= 6) {
    const perMin = Math.round(peakUpdates * perMinScale);
    const pctAbove =
      medianUpdates > 0 ? Math.round(((peakUpdates - medianUpdates) / medianUpdates) * 100) : 0;
    milestones.push({
      id: `peak-updates-${peakFrameIndex}`,
      frameIndex: peakFrameIndex,
      timestampSec: frames[peakFrameIndex].timestampSec,
      kind: 'peak_updates',
      badge: 'PEAK ACTIVITY',
      headline: `${formatShortNumber(perMin)} updates/min`,
      metric: pctAbove > 0 ? `+${pctAbove}% vs median` : formatUtcTimeShort(frames[peakFrameIndex].timestampSec),
      detail: formatUtcTimeShort(frames[peakFrameIndex].timestampSec),
      accentHex: '#38d2ff',
      priority: 5,
    });
  }

  // 2. Quietest Complete Minute
  if (
    quietestFrameIndex >= 0 &&
    validTotals.length >= 6 &&
    quietestFrameIndex !== peakFrameIndex &&
    !isNearExisting(quietestFrameIndex)
  ) {
    const perMin = Math.round(minUpdates * perMinScale);
    const pctBelow =
      medianUpdates > 0 ? Math.round(((medianUpdates - minUpdates) / medianUpdates) * 100) : 0;
    milestones.push({
      id: `quietest-${quietestFrameIndex}`,
      frameIndex: quietestFrameIndex,
      timestampSec: frames[quietestFrameIndex].timestampSec,
      kind: 'quietest_minute',
      badge: bucketSeconds <= 60 ? 'QUIETEST MINUTE' : 'QUIETEST PERIOD',
      headline: `${formatShortNumber(perMin)} updates/min`,
      metric: pctBelow > 0 ? `-${pctBelow}% vs median` : formatUtcTimeShort(frames[quietestFrameIndex].timestampSec),
      detail: formatUtcTimeShort(frames[quietestFrameIndex].timestampSec),
      accentHex: '#92a8ff',
      priority: 4,
    });
  }

  // 3. Peak Flap / Turbulence Storm
  const medianFlaps = medianOf(validFlaps);
  if (
    peakFlapIndex >= 0 &&
    peakFlaps > Math.max(15, medianFlaps * 1.45) &&
    !isNearExisting(peakFlapIndex)
  ) {
    const flapsPerMin = Math.round(peakFlaps * perMinScale);
    milestones.push({
      id: `peak-flaps-${peakFlapIndex}`,
      frameIndex: peakFlapIndex,
      timestampSec: frames[peakFlapIndex].timestampSec,
      kind: 'peak_flaps',
      badge: 'PEAK FLAP STORM',
      headline: `${formatShortNumber(flapsPerMin)} flaps/min`,
      metric: formatUtcTimeShort(frames[peakFlapIndex].timestampSec),
      accentHex: '#ffaa30',
      priority: 4,
    });
  }

  milestones.sort((a, b) => a.frameIndex - b.frameIndex);

  return {
    series,
    milestones,
    alertFirstSeenFrame,
    medianUpdates: Math.round(medianUpdates * perMinScale),
    peakUpdates: Math.round(peakUpdates * perMinScale),
    minUpdates: Math.round(minUpdates * perMinScale),
    incompleteCount,
    peakFrameIndex,
    quietestFrameIndex,
  };
}

/**
 * Finds the active story milestone at the current replay playhead, scaling the
 * visibility window by playback speed so every callout stays legible for ~3.6 seconds.
 */
export function findActiveMilestone(
  milestones: TimelapseMilestone[],
  playhead: number,
  speedFps: number,
): { milestone: TimelapseMilestone; opacity: number } | null {
  if (milestones.length === 0) return null;

  const holdSec = 3.6;
  const fadeSec = 0.55;
  const windowFrames = Math.max(3, speedFps * holdSec);
  const fadeFrames = Math.max(1, speedFps * fadeSec);
  const leadFrames = Math.max(0.5, speedFps * 0.25);

  let best: { milestone: TimelapseMilestone; opacity: number; score: number } | null = null;

  for (const m of milestones) {
    const delta = playhead - m.frameIndex;
    if (delta < -leadFrames || delta > windowFrames) continue;

    let opacity = 1;
    if (delta < 0) {
      opacity = 1 - Math.abs(delta) / leadFrames;
    } else if (delta > windowFrames - fadeFrames) {
      opacity = Math.max(0, (windowFrames - delta) / fadeFrames);
    }

    const score = m.priority * 10 - Math.abs(delta);
    if (!best || score > best.score) {
      best = { milestone: m, opacity: Math.max(0, Math.min(1, opacity)), score };
    }
  }

  return best ? { milestone: best.milestone, opacity: best.opacity } : null;
}
