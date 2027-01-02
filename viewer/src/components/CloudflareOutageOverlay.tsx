import { cardLeaderPoints, placeCardRow } from '../engine/cardRows';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertType, Classification, RPKIStatus, type MitigationMarker } from '../gen/livemap/v1/livemap_pb';
import { COUNTRY_CENTROIDS, geoToViewportPercent } from '../engine/countryCentroids';
import { COUNTRY_TO_ID } from '../engine/countryIds';
import {
  getAnomalyScaleInfo,
  getCloudflareOutageScaleInfo,
  type OutageScaleTier,
} from '../engine/timelapseInsights';
import { formatOutageNetworksSummary } from '../engine/outageGrouping';
import {
  countryNameFromCode,
  extractCountryCode,
  hasAlertCoordinates,
  type CloudflareOutageItem,
  type CriticalAnomalyItem,
} from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';
import { MitigationMarkers } from './MitigationMarkers';

export interface MapAlertsOverlayProps {
  outages: CloudflareOutageItem[];
  anomalies: CriticalAnomalyItem[];
  mitigations?: MitigationMarker[];
  camera: CameraState;
  mapScale: number;
  aspect: number;
  yOffset?: number;
  fullFrame?: boolean;
  staticPins?: boolean;
  showAllAlerts?: boolean;
  /** Route rich alert callout cards to the map outskirts with non-overlapping elbow leaders */
  outskirtCards?: boolean;
  /** Animate new alert arrival (fade in/out/in) and resolved alert departure (fade out) */
  animateLifecycle?: boolean;
}

export function formatOutageCause(cause: string): string {
  switch (cause.toUpperCase()) {
    case 'CABLE_CUT':
      return 'CABLE CUT';
    case 'POWER_OUTAGE':
      return 'POWER OUTAGE';
    case 'GOVERNMENT_DIRECTED':
      return 'GOV SHUTDOWN';
    case 'WEATHER':
      return 'WEATHER';
    case 'MILITARY_ACTION':
      return 'MILITARY ACTION';
    case 'TECHNICAL_PROBLEM':
      return 'TECH OUTAGE';
    case 'CYBERATTACK':
      return 'CYBERATTACK';
    case 'TRAFFIC_ANOMALY':
      return 'TRAFFIC DROP';
    case 'UNKNOWN':
    case 'UNSPECIFIED':
    case '':
      return 'OUTAGE';
    default:
      return cause.replace(/_/g, ' ').toUpperCase();
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

type SnugPlacement = 'below' | 'above' | 'right' | 'left';

interface RawMarker {
  id: string;
  severity: 'alert' | 'warning';
  isOutage: boolean;
  isHijack: boolean;
  title: string;
  subtitle: string;
  scaleTier: OutageScaleTier;
  scaleTag: string;
  sourceLabel: string;
  detectionText: string;
  detailLine: string;
  metaLine: string;
  metaBadge?: string;
  hasLocation: boolean;
  xPct: number;
  yPct: number;
}

function buildCloudflareDetectionInfo(
  o: CloudflareOutageItem,
  title: string,
  severityLabel: string,
  scaleTag: string,
): {
  sourceLabel: string;
  detectionText: string;
  detailLine: string;
  metaLine: string;
  metaBadge?: string;
} {
  const isTrafficAnomaly = (o.source || '').toUpperCase() === 'TRAFFIC_ANOMALY';
  const detectionText = isTrafficAnomaly ? 'Traffic drop' : 'Verified';

  const description = o.description.trim();
  const cleanScope = o.scope.trim();
  const networksSummary = formatOutageNetworksSummary(o);
  const parts: string[] = [];

  if (o.asns.length > 1 && description) {
    // Keep the full incident description unobstructed when multiple networks are affected;
    // the network count surfaces cleanly in the bottom-right meta badge.
    parts.push(description);
  } else {
    if (networksSummary) {
      parts.push(networksSummary);
    }
    if (cleanScope && cleanScope.toLowerCase() !== title.toLowerCase()) {
      parts.push(cleanScope);
    } else if (description) {
      parts.push(description);
    }
  }

  const fallbackDetail =
    o.locations.length > 0 ? `${severityLabel} (${o.locations.join(', ')})` : severityLabel;

  const networkCountTag = o.asns.length > 1 ? `${o.asns.length} NETWORKS` : undefined;
  const metaBadge =
    networkCountTag && networkCountTag !== scaleTag.toUpperCase() ? networkCountTag : undefined;

  return {
    sourceLabel: 'Cloudflare Radar',
    detectionText,
    detailLine: parts.join(' · ') || fallbackDetail,
    metaLine: severityLabel,
    metaBadge,
  };
}

function buildBgpDetectionInfo(
  a: CriticalAnomalyItem,
): { sourceLabel: string; detectionText: string; detailLine: string; metaLine: string } {
  const rpkiInvalid =
    a.leakerRpki === RPKIStatus.RPKI_STATUS_INVALID ||
    a.victimRpki === RPKIStatus.RPKI_STATUS_INVALID;

  let method = 'Routing anomaly';
  switch (a.classification) {
    case Classification.ROUTE_LEAK:
    case Classification.MINOR_ROUTE_LEAK:
      method = rpkiInvalid ? 'Valley-free leak · RPKI Invalid' : 'Valley-free path violation';
      break;
    case Classification.HIJACK:
      method = rpkiInvalid ? 'Origin mismatch · RPKI Invalid' : 'Unexpected origin ASN';
      break;
    case Classification.OUTAGE:
      method = 'Withdrawal event';
      break;
    case Classification.BOGON:
      method = 'Unallocated / bogon prefix';
      break;
    default:
      method = 'Control-plane anomaly';
  }

  const detailLine = a.secondaryValue
    ? `${a.detailValue} ← ${a.secondaryValue}`
    : a.detailValue || a.impactLine;
  const metaLine = a.prefixesSummary
    ? `${a.impactLine} · ${a.prefixesSummary.split(' · ')[0]}`
    : a.impactLine;

  return {
    sourceLabel: 'BGP',
    detectionText: method,
    detailLine,
    metaLine,
  };
}

export interface PlacedMarker extends RawMarker {
  snug: SnugPlacement | null;
  labelX: number | null;
  labelY: number | null;
  needsLeader: boolean;
}

function boxesOverlap(a: Box, b: Box, padX = 0.35, padY = 0.3): boolean {
  return (
    a.left - padX < b.right &&
    a.right + padX > b.left &&
    a.top - padY < b.bottom &&
    a.bottom + padY > b.top
  );
}

const COUNTRY_NAME_TO_CODE: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const code of Object.keys({ ...COUNTRY_TO_ID, ...COUNTRY_CENTROIDS })) {
    const name = countryNameFromCode(code).toLowerCase();
    if (name && name !== code.toLowerCase()) {
      map.set(name, code);
    }
  }
  return map;
})();

function resolveOutageCountry(
  o: CloudflareOutageItem,
): { code: string; isSubdivision: boolean } | null {
  // The collector can enrich an ASN with a city in a different country.
  // Prefer the incident's declared scope for country-wide alerts.
  const locations = o.locations.length ? o.locations : o.country ? [o.country] : [];
  // Do not arbitrarily pick the first country of a multi-country incident.
  if (new Set(locations.map(extractCountryCode).filter(Boolean)).size > 1) return null;
  for (const raw of locations) {
    const upper = raw.trim().toUpperCase();
    if (!upper) continue;
    const base = extractCountryCode(upper);
    if (COUNTRY_CENTROIDS[base] || COUNTRY_TO_ID[base]) {
      return { code: base, isSubdivision: locations.some(loc => loc.includes('-')) };
    }
  }

  // Fallback: inspect scope text (e.g. "Bogotá, CO" or "Bogotá, Colombia") when locations is empty
  const scope = o.scope.trim();
  if (scope) {
    const tailCode = scope.match(/(?:^|,\s*)([A-Z]{2})$/);
    if (tailCode && (COUNTRY_CENTROIDS[tailCode[1]] || COUNTRY_TO_ID[tailCode[1]])) {
      return { code: tailCode[1], isSubdivision: scope.includes(',') };
    }
    const parts = scope
      .toLowerCase()
      .split(/[,/()]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const code = COUNTRY_NAME_TO_CODE.get(parts[i]);
      if (code) {
        return { code, isSubdivision: parts.length > 1 };
      }
    }
  }

  return null;
}

function isCountryWide(o: CloudflareOutageItem, country: ReturnType<typeof resolveOutageCountry>): boolean {
  if (!country || country.isSubdivision) return false;
  const type = o.outageType?.toUpperCase();
  if (type === 'NATIONWIDE' || type === 'COUNTRY') return true;
  if (type !== 'LOCATION' || o.asns.length || o.city) return false;
  const scope = o.scope.trim().toLowerCase();
  return !scope || scope === country.code.toLowerCase() || scope === countryNameFromCode(country.code).toLowerCase();
}

export function activeAlertCountries(outages: CloudflareOutageItem[], anomalies: CriticalAnomalyItem[]): Set<string> {
  const countries = new Set<string>();
  for (const o of outages) {
    if (!o.ongoing) continue;
    const country = resolveOutageCountry(o);
    if (country && isCountryWide(o, country)) countries.add(country.code);
  }
  for (const a of anomalies) {
    if (!a.resolved && a.alertType === AlertType.BY_COUNTRY && a.countryCode) {
      countries.add(extractCountryCode(a.countryCode));
    }
  }
  return countries;
}

function formatOutageMarkerTitle(
  o: CloudflareOutageItem,
  code: string,
  isSubdivision: boolean,
): string {
  const countryName = countryNameFromCode(code);
  const scope = o.scope.trim();
  if (
    scope &&
    scope.length <= 24 &&
    scope.toLowerCase() !== countryName.toLowerCase() &&
    (o.source === 'TRAFFIC_ANOMALY' ||
      (isSubdivision && !/grid|outage|disruption|network|corridor|national/i.test(scope)))
  ) {
    return scope;
  }
  return countryName;
}

function makeCenteredBox(cx: number, cy: number, w: number, h: number): Box {
  return {
    left: cx - w / 2,
    right: cx + w / 2,
    top: cy - h / 2,
    bottom: cy + h / 2,
  };
}

export function computePlacedAlerts({
  outages,
  anomalies,
  camera,
  mapScale,
  aspect,
  yOffset = 0.13,
  fullFrame = false,
  showAllAlerts = false,
  outskirtCards = false,
}: Omit<MapAlertsOverlayProps, 'staticPins'>): PlacedMarker[] {
  const maxMarkers = showAllAlerts ? Number.POSITIVE_INFINITY : 5;
  const rawMarkers: RawMarker[] = [];

  // Country-scoped alerts can use the country's centroid. Other alerts
  // keep their card even when no geographic point can be established.
  function project(item: { lat?: number; lon?: number }, country?: string, countryWide = false) {
    const centroid = country && COUNTRY_CENTROIDS[extractCountryCode(country)];
    const coords = countryWide && centroid ? centroid
      : hasAlertCoordinates(item) ? [item.lat, item.lon] : centroid;
    return coords ? geoToViewportPercent(coords[0], coords[1], camera, mapScale, aspect, yOffset) : null;
  }
  const seenCfKeys = new Set<string>();
  for (const o of outages) {
    if (rawMarkers.length >= maxMarkers) break;
    if (!o.ongoing) continue;
    const resolved = resolveOutageCountry(o);
    const countryWide = isCountryWide(o, resolved);
    const pos = project(o, resolved?.code, countryWide);
    if (!pos && !outskirtCards) continue;
    const title = countryWide && resolved ? countryNameFromCode(resolved.code) : o.city?.trim() ||
      (o.country ? countryNameFromCode(o.country) : '') ||
      (resolved ? formatOutageMarkerTitle(o, resolved.code, resolved.isSubdivision) : '') ||
      o.asName?.trim() || (o.asns.length ? `AS${o.asns[0]}` : '') || o.scope.trim() || 'Global Network';
    const key = pos && hasAlertCoordinates(o)
      ? `geo:${Math.round(o.lat * 2)},${Math.round(o.lon * 2)}:${title.toLowerCase()}`
      : `unlocated-cf:${o.id}`;
    if (seenCfKeys.has(key)) continue;
    seenCfKeys.add(key);
    const scaleInfo = getCloudflareOutageScaleInfo(o);
    rawMarkers.push({
      id: o.id,
      severity: 'alert',
      isOutage: true,
      isHijack: false,
      title,
      subtitle: formatOutageCause(o.outageCause),
      scaleTier: scaleInfo.tier,
      scaleTag: scaleInfo.scaleTag,
      ...buildCloudflareDetectionInfo(o, title, scaleInfo.severityLabel, scaleInfo.scaleTag),
      hasLocation: !!pos,
      xPct: pos?.xPct ?? 0,
      yPct: pos?.yPct ?? 0,
    });
  }

  const seenBgpKeys = new Set<string>();
  for (const a of anomalies) {
    if (rawMarkers.length >= maxMarkers) break;
    if (a.resolved) continue;
    const countryWide = a.alertType === AlertType.BY_COUNTRY;
    const pos = project(a, countryWide ? a.countryCode : undefined, countryWide);
    if (!pos && !outskirtCards) continue;
    const title = a.shortLabel || a.detailValue || 'BGP Alert';
    const key = pos && hasAlertCoordinates(a)
      ? `${Math.round(a.lat * 2)},${Math.round(a.lon * 2)}:${title}:${a.typeLabel}`
      : `unlocated-bgp:${a.id}`;
    if (seenBgpKeys.has(key)) continue;
    seenBgpKeys.add(key);
    const scaleInfo = getAnomalyScaleInfo(a);
    rawMarkers.push({
      id: a.id,
      severity: 'warning',
      isOutage: a.classification === Classification.OUTAGE,
      isHijack: a.classification === Classification.HIJACK || a.classification === Classification.BOGON,
      title,
      subtitle: a.typeLabel,
      scaleTier: scaleInfo.tier,
      scaleTag: scaleInfo.scaleTag,
      ...buildBgpDetectionInfo(a),
      hasLocation: !!pos,
      xPct: pos?.xPct ?? 0,
      yPct: pos?.yPct ?? 0,
    });
  }

  if (rawMarkers.length === 0) return [];

  // Reserve HUD zones and marker dots separately so a marker never collides with its own dot
  const occupiedLabelBoxes: Box[] = fullFrame
    ? []
    : [
        // Top-left broadcast badge
        { left: 0, right: 34.5, top: 0, bottom: 8.2 },
      ];
  const dotBoxes: { ownerId: string; box: Box }[] = rawMarkers
    .filter((m) => m.hasLocation)
    .map((m) => ({
      ownerId: m.id,
      box: {
        left: m.xPct - 0.65,
        right: m.xPct + 0.65,
        top: m.yPct - 1.0,
        bottom: m.yPct + 1.0,
      },
    }));

  const placed: PlacedMarker[] = rawMarkers.map((m) => {
    if (!m.hasLocation) {
      return {
        ...m,
        snug: null,
        labelX: null,
        labelY: null,
        needsLeader: false,
      };
    }
    // Tightly calibrated 4K pill bounding box including optional scale tag + 4-bar magnitude meter
    const scaleExtra = m.scaleTag ? m.scaleTag.length + 3 : 0;
    const charCount = m.title.length + m.subtitle.length + scaleExtra + 5;
    const wPct = Math.max(5.8, charCount * 0.34 + 1.25);
    const hPct = 2.65;
    const halfW = wPct / 2;
    const halfH = hPct / 2;

    // Ring 0 uses exact CSS edge-anchoring right beside the proportional beacon halo
    const ringClearY = 1.0 + m.scaleTier * 0.16;
    const ringClearX = 0.62 + m.scaleTier * 0.14;
    const snugCandidates: { snug: SnugPlacement; box: Box }[] = [
      {
        snug: 'below',
        box: makeCenteredBox(m.xPct, m.yPct + ringClearY + halfH, wPct, hPct),
      },
      {
        snug: 'above',
        box: makeCenteredBox(m.xPct, m.yPct - ringClearY - halfH, wPct, hPct),
      },
      {
        snug: 'right',
        box: makeCenteredBox(m.xPct + ringClearX + halfW, m.yPct, wPct, hPct),
      },
      {
        snug: 'left',
        box: makeCenteredBox(m.xPct - ringClearX - halfW, m.yPct, wPct, hPct),
      },
    ];

    const topMin = fullFrame ? 8.2 : 7.2;
    const bottomMax = fullFrame ? 90.5 : 74.0;
    const fitsCleanly = (box: Box): boolean => {
      if (box.left < 1.5 || box.right > 98.5 || box.top < topMin || box.bottom > bottomMax) {
        return false;
      }
      const hitsLabel = occupiedLabelBoxes.some((b) => boxesOverlap(box, b, 0.35, 0.3));
      if (hitsLabel) return false;
      return !dotBoxes.some((d) => d.ownerId !== m.id && boxesOverlap(box, d.box, 0.2, 0.2));
    };

    for (const c of snugCandidates) {
      if (fitsCleanly(c.box)) {
        occupiedLabelBoxes.push(c.box);
        return {
          ...m,
          snug: c.snug,
          labelX: null,
          labelY: null,
          needsLeader: false,
        };
      }
    }

    // Ring 1..2: tight local radial fan-out with hairline leader only when Ring 0 collides
    const displacedCandidates: { cx: number; cy: number }[] = [
      // Tight diagonals
      { cx: m.xPct + 0.75 + halfW, cy: m.yPct + 1.25 + halfH },
      { cx: m.xPct - 0.75 - halfW, cy: m.yPct + 1.25 + halfH },
      { cx: m.xPct + 0.75 + halfW, cy: m.yPct - 1.25 - halfH },
      { cx: m.xPct - 0.75 - halfW, cy: m.yPct - 1.25 - halfH },
      // Short cardinals & diagonals (capped so labels stay anchored near their real location)
      { cx: m.xPct, cy: m.yPct + 2.6 + halfH },
      { cx: m.xPct, cy: m.yPct - 2.6 - halfH },
      { cx: m.xPct + 2.1 + halfW, cy: m.yPct },
      { cx: m.xPct - 2.1 - halfW, cy: m.yPct },
      { cx: m.xPct + 1.9 + halfW, cy: m.yPct + 2.4 + halfH },
      { cx: m.xPct - 1.9 - halfW, cy: m.yPct + 2.4 + halfH },
      { cx: m.xPct + 1.9 + halfW, cy: m.yPct - 2.4 - halfH },
      { cx: m.xPct - 1.9 - halfW, cy: m.yPct - 2.4 - halfH },
    ];

    for (const c of displacedCandidates) {
      const box = makeCenteredBox(c.cx, c.cy, wPct, hPct);
      if (fitsCleanly(box)) {
        occupiedLabelBoxes.push(box);
        return {
          ...m,
          snug: null,
          labelX: c.cx,
          labelY: c.cy,
          needsLeader: true,
        };
      }
    }

    return {
      ...m,
      snug: null,
      labelX: null,
      labelY: null,
      needsLeader: false,
    };
  });
  return placed;
}

const OUTSKIRT_MARGIN_X = 1.1;
const FULLFRAME_TOP_LEFT_BOUND = 13.5; // Keep far corners open while giving 3 wide timelapse cards room
const FULLFRAME_TOP_RIGHT_BOUND = 86.5;
const BROADCAST_TOP_LEFT_BOUND = 35.0; // Clearance for livemap.kmcd.dev + status + UTC clock + alert badge
const BROADCAST_TOP_RIGHT_BOUND = 79.5; // Clearance for music overlay
const FULLFRAME_TOP_ROW_Y = 11.4; // Clears enlarged top moment banner cleanly
const FULLFRAME_BOTTOM_SHELF_Y = 85.4; // Clears enlarged timelapse legend bar cleanly
const BROADCAST_TOP_ROW_Y = 6.0;
const BROADCAST_BOTTOM_SHELF_Y = 75.5; // Sits snugly over Antarctica right above BroadcastDeck
const CARD_HALF_H_PCT = 4.6; // Approx half-height of broadcast-legible card in % at 16:9

const MAX_TOP_ROW_CARDS_FULLFRAME = 3;
const MAX_TOP_ROW_CARDS_BROADCAST = 2;
const MAX_BOTTOM_ROW_CARDS = 4;

/**
 * Places rich alert callout cards into two land-free horizontal rows:
 *   - Top row: up to 3 wide cards in timelapse/snapshot (x = 13.5%..86.5%), or 2 in live broadcast
 *     (x = 24.5%..78.0%) to clear the top-left badge and top-right music overlay
 *   - Bottom row: up to 4 wide cards (x = 1.1%..98.9%) over Antarctica & Southern Ocean
 * Prioritizes active & highest-impact alerts so every card stays wide and broadcast-legible,
 * sorts monotonically left-to-right so elbow leaders stay untangled, and prevents overlap.
 */
function computeOutskirtCards(
  markers: PlacedMarker[],
  fullFrame: boolean,
  retainedIds?: Set<string>,
) {
  if (markers.length === 0) return [];

  const maxTopCards = fullFrame ? MAX_TOP_ROW_CARDS_FULLFRAME : MAX_TOP_ROW_CARDS_BROADCAST;
  const maxOutskirtCards = maxTopCards + MAX_BOTTOM_ROW_CARDS;
  const topRowY = fullFrame ? FULLFRAME_TOP_ROW_Y : BROADCAST_TOP_ROW_Y;
  const bottomShelfY = fullFrame ? FULLFRAME_BOTTOM_SHELF_Y : BROADCAST_BOTTOM_SHELF_Y;
  const northCutoffY = fullFrame ? 36 : 31;

  // Keep up to maxOutskirtCards highest-impact alerts (preferring active over holding/fading)
  const ranked =
    markers.length > maxOutskirtCards
      ? [...markers]
          .sort((a, b) => {
            const aRet = retainedIds?.has(a.id) ? 1 : 0;
            const bRet = retainedIds?.has(b.id) ? 1 : 0;
            if (aRet !== bRet) return aRet - bRet;
            if (b.scaleTier !== a.scaleTier) return b.scaleTier - a.scaleTier;
            if (a.severity !== b.severity) return a.severity === 'alert' ? -1 : 1;
            return 0;
          })
      : markers;
  const prioritized = ranked.slice(0, maxOutskirtCards);

  const located = prioritized.filter((m) => m.hasLocation);
  const unlocated = prioritized.filter((m) => !m.hasLocation);

  // Route up to maxTopCards northern-hemisphere alerts to the top row; rest go to the bottom shelf
  const northCandidates = located
    .filter((m) => m.yPct < northCutoffY)
    .sort((a, b) => a.yPct - b.yPct);
  const topSet = new Set(northCandidates.slice(0, maxTopCards));

  const topRow = located.filter((m) => topSet.has(m)).sort((a, b) => a.xPct - b.xPct);
  const bottomLocated = located.filter((m) => !topSet.has(m)).sort((a, b) => a.xPct - b.xPct);

  // Place unlocated alerts in the top row if bottom is full, otherwise append to the bottom shelf
  const topUnlocated: PlacedMarker[] = [];
  const bottomUnlocated: PlacedMarker[] = [];
  for (const m of unlocated) {
    if (topRow.length + topUnlocated.length < maxTopCards && bottomLocated.length >= MAX_BOTTOM_ROW_CARDS) {
      topUnlocated.push(m);
    } else if (bottomLocated.length + bottomUnlocated.length < MAX_BOTTOM_ROW_CARDS) {
      bottomUnlocated.push(m);
    } else if (topRow.length + topUnlocated.length < maxTopCards) {
      topUnlocated.push(m);
    }
  }

  // If bottom row exceeds MAX_BOTTOM_ROW_CARDS, spill northernmost alert(s) up to top row
  while (
    bottomLocated.length + bottomUnlocated.length > MAX_BOTTOM_ROW_CARDS &&
    topRow.length + topUnlocated.length < maxTopCards
  ) {
    const northernmostIdx = bottomLocated.reduce(
      (best, cur, idx) => (cur.yPct < bottomLocated[best].yPct ? idx : best),
      0,
    );
    const moved = bottomLocated.splice(northernmostIdx, 1)[0];
    if (!moved) break;
    topRow.push(moved);
    topRow.sort((a, b) => a.xPct - b.xPct);
  }

  const finalTop = [...topRow, ...topUnlocated].slice(0, maxTopCards);
  const finalBottom = [...bottomLocated, ...bottomUnlocated].slice(0, MAX_BOTTOM_ROW_CARDS);

  const topCardW =
    finalTop.length === 1
      ? 33.5
      : fullFrame
        ? finalTop.length === 2
          ? 29.0
          : 23.2
        : 21.6;
  const bottomCardW =
    finalBottom.length === 1
      ? 33.5
      : finalBottom.length === 2
        ? 29.0
        : finalBottom.length === 3
          ? 26.0
          : 23.6;

  const wrapsDetail = (list: PlacedMarker[], cardW: number) =>
    list.some((m) => m.detailLine.length > Math.floor((cardW - 2.0) / 0.52));
  const topWraps = wrapsDetail(finalTop, topCardW);
  const bottomWraps = wrapsDetail(finalBottom, bottomCardW);
  const effectiveTopY = !fullFrame && topWraps ? topRowY + 0.9 : topRowY;
  const effectiveBottomY = !fullFrame && bottomWraps ? bottomShelfY - 0.6 : bottomShelfY;

  const cards = [
    ...placeCardRow(finalTop, {
      left: fullFrame ? FULLFRAME_TOP_LEFT_BOUND : BROADCAST_TOP_LEFT_BOUND,
      right: fullFrame ? FULLFRAME_TOP_RIGHT_BOUND : BROADCAST_TOP_RIGHT_BOUND,
      width: topCardW,
      gap: 1.1,
      centerY: effectiveTopY,
      halfHeight: CARD_HALF_H_PCT + (topWraps ? 0.7 : 0),
      anchorEdge: 'bottom',
    }),
    ...placeCardRow(finalBottom, {
      left: OUTSKIRT_MARGIN_X,
      right: 100 - OUTSKIRT_MARGIN_X,
      width: bottomCardW,
      gap: 1.1,
      centerY: effectiveBottomY,
      halfHeight: CARD_HALF_H_PCT + (bottomWraps ? 0.7 : 0),
      anchorEdge: 'top',
    }),
  ];

  // A low-volume alert with no pin would otherwise disappear entirely on a
  // full map. Use free space at the edges without covering an active leader.
  const extra = ranked.slice(maxOutskirtCards).filter(m => !m.hasLocation && !retainedIds?.has(m.id));
  for (const y of [bottomShelfY - 13, topRowY + 13, bottomShelfY - 26]) {
    for (const left of [OUTSKIRT_MARGIN_X, 100 - OUTSKIRT_MARGIN_X - 23.6]) {
      const marker = extra[0];
      if (!marker) return cards;
      const box = makeCenteredBox(left + 11.8, y, 23.6, 12);
      if (cards.some(({ marker: m, anchorX, anchorY }) => m.hasLocation && boxesOverlap(box, {
        left: Math.min(m.xPct, anchorX), right: Math.max(m.xPct, anchorX),
        top: Math.min(m.yPct, anchorY), bottom: Math.max(m.yPct, anchorY),
      }))) continue;
      cards.push(...placeCardRow([marker], {
        left, right: left + 23.6, width: 23.6, gap: 0,
        centerY: y, halfHeight: CARD_HALF_H_PCT, anchorEdge: 'top',
      }));
      extra.shift();
    }
  }
  return cards;
}

type AlertCardPhase = 'active' | 'holding' | 'fading';

interface RetainedAlertEntry {
  marker: PlacedMarker;
  phase: 'holding' | 'fading';
  connectionFading: boolean;
}

interface AlertTimers {
  disconnect?: number;
  hold?: number;
  fade?: number;
}

const ALERT_MIN_VISIBLE_MS = 2600;
const ALERT_DISCONNECT_MS = 340;
const ALERT_EXIT_MS = 600;

function clearAlertTimers(timers: AlertTimers | undefined): void {
  if (!timers) return;
  if (timers.disconnect !== undefined) window.clearTimeout(timers.disconnect);
  if (timers.hold !== undefined) window.clearTimeout(timers.hold);
  if (timers.fade !== undefined) window.clearTimeout(timers.fade);
}

/**
 * Projects ongoing Cloudflare Radar outages (red) and active live BGP alerts (amber)
 * onto the Mollweide map with snug dot-anchored placement, or rich outskirt callout
 * cards placed in land-free perimeter zones (top row & Southern Ocean/Antarctica).
 *
 * Lifecycle:
 *   - New alerts fade in cleanly (no blinking).
 *   - When an alert clears, its map beacon and leader line disconnect immediately,
 *     while the card stays visible until it has been on screen for at least 2.6s,
 *     then fades out smoothly.
 */
export function CloudflareOutageOverlay({
  outages,
  anomalies,
  mitigations,
  camera,
  mapScale,
  aspect,
  yOffset = 0.13,
  fullFrame = false,
  staticPins = false,
  showAllAlerts = false,
  outskirtCards = false,
  animateLifecycle = true,
}: MapAlertsOverlayProps) {
  const placed = useMemo(
    () =>
      computePlacedAlerts({
        outages,
        anomalies,
        camera,
        mapScale,
        aspect,
        yOffset,
        fullFrame,
        showAllAlerts,
        outskirtCards,
      }),
    [anomalies, aspect, camera, fullFrame, mapScale, outages, outskirtCards, showAllAlerts, yOffset],
  );

  const prevActiveRef = useRef<Map<string, PlacedMarker>>(new Map());
  const shownAtMsRef = useRef<Map<string, number>>(new Map());
  const timersRef = useRef<Map<string, AlertTimers>>(new Map());
  const [retainedMap, setRetainedMap] = useState<Map<string, RetainedAlertEntry>>(() => new Map());

  useEffect(() => {
    if (!animateLifecycle) {
      prevActiveRef.current = new Map();
      shownAtMsRef.current.clear();
      for (const t of timersRef.current.values()) clearAlertTimers(t);
      timersRef.current.clear();
      setRetainedMap((old) => (old.size > 0 ? new Map() : old));
      return;
    }

    const now = Date.now();
    const currActive = new Map<string, PlacedMarker>();
    for (const m of placed) {
      currActive.set(m.id, m);
      if (!shownAtMsRef.current.has(m.id)) {
        shownAtMsRef.current.set(m.id, now);
      }
    }

    const prev = prevActiveRef.current;
    const newlyGone: [string, PlacedMarker][] = [];
    for (const [id, marker] of prev) {
      if (!currActive.has(id)) {
        newlyGone.push([id, marker]);
      }
    }

    const reappeared: string[] = [];
    for (const id of currActive.keys()) {
      if (timersRef.current.has(id)) {
        reappeared.push(id);
      }
    }

    if (newlyGone.length > 0 || reappeared.length > 0) {
      // Manage timers outside the state updater so React StrictMode double-invocations stay pure
      const entriesToAdd: [string, RetainedAlertEntry][] = [];

      for (const id of reappeared) {
        clearAlertTimers(timersRef.current.get(id));
        timersRef.current.delete(id);
      }

      for (const [id, marker] of newlyGone) {
        clearAlertTimers(timersRef.current.get(id));
        const shownAt = shownAtMsRef.current.get(id) ?? now;
        const holdRemainingMs = Math.max(0, ALERT_MIN_VISIBLE_MS - (now - shownAt));
        const initialPhase: 'holding' | 'fading' = holdRemainingMs > 0 ? 'holding' : 'fading';

        entriesToAdd.push([
          id,
          {
            marker,
            phase: initialPhase,
            connectionFading: true,
          },
        ]);

        const entryTimers: AlertTimers = {};

        // Disconnect leader line and map beacon immediately on alert clearance
        entryTimers.disconnect = window.setTimeout(() => {
          const curTimers = timersRef.current.get(id);
          if (curTimers) curTimers.disconnect = undefined;
          setRetainedMap((cur) => {
            const existing = cur.get(id);
            if (!existing || !existing.connectionFading) return cur;
            const updated = new Map(cur);
            updated.set(id, { ...existing, connectionFading: false });
            return updated;
          });
        }, ALERT_DISCONNECT_MS);

        const scheduleFadeCleanup = () => {
          const curTimers = timersRef.current.get(id) ?? entryTimers;
          curTimers.fade = window.setTimeout(() => {
            timersRef.current.delete(id);
            shownAtMsRef.current.delete(id);
            setRetainedMap((cur) => {
              if (!cur.has(id)) return cur;
              const pruned = new Map(cur);
              pruned.delete(id);
              return pruned;
            });
          }, ALERT_EXIT_MS);
          timersRef.current.set(id, curTimers);
        };

        if (holdRemainingMs > 0) {
          entryTimers.hold = window.setTimeout(() => {
            const curTimers = timersRef.current.get(id);
            if (curTimers) curTimers.hold = undefined;
            setRetainedMap((cur) => {
              const existing = cur.get(id);
              if (!existing || existing.phase === 'fading') return cur;
              const updated = new Map(cur);
              updated.set(id, { ...existing, phase: 'fading' });
              return updated;
            });
            scheduleFadeCleanup();
          }, holdRemainingMs);
          timersRef.current.set(id, entryTimers);
        } else {
          timersRef.current.set(id, entryTimers);
          scheduleFadeCleanup();
        }
      }

      setRetainedMap((old) => {
        const next = new Map(old);
        for (const id of reappeared) {
          next.delete(id);
        }
        for (const [id, entry] of entriesToAdd) {
          next.set(id, entry);
        }
        return next;
      });
    }

    prevActiveRef.current = currActive;
  }, [animateLifecycle, placed]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers.values()) clearAlertTimers(t);
      timers.clear();
    };
  }, []);

  const activeIds = useMemo(() => new Set(placed.map((m) => m.id)), [placed]);

  const retainedEntries = useMemo(() => {
    if (!animateLifecycle || retainedMap.size === 0) return [];
    const list: RetainedAlertEntry[] = [];
    for (const [id, entry] of retainedMap) {
      if (!activeIds.has(id)) list.push(entry);
    }
    return list;
  }, [activeIds, animateLifecycle, retainedMap]);

  const retainedIds = useMemo(
    () => new Set(retainedEntries.map((e) => e.marker.id)),
    [retainedEntries],
  );

  const phaseById = useMemo(() => {
    const map = new Map<string, { phase: AlertCardPhase; showConnection: boolean; connectionFading: boolean }>();
    for (const m of placed) {
      map.set(m.id, { phase: 'active', showConnection: true, connectionFading: false });
    }
    for (const e of retainedEntries) {
      map.set(e.marker.id, {
        phase: e.phase,
        showConnection: e.connectionFading,
        connectionFading: e.connectionFading,
      });
    }
    return map;
  }, [placed, retainedEntries]);

  const combinedMarkers = useMemo(
    () => [...placed, ...retainedEntries.map((e) => e.marker)],
    [placed, retainedEntries],
  );

  // Solve outskirt layout across active + held/fading cards together so cards never overlap
  const outskirtPlacements = useMemo(
    () => (outskirtCards ? computeOutskirtCards(combinedMarkers, fullFrame, retainedIds) : []),
    [combinedMarkers, fullFrame, outskirtCards, retainedIds],
  );

  if (combinedMarkers.length === 0 && !mitigations?.length) return null;

  const hasLeaders =
    outskirtCards ||
    combinedMarkers.some((m) => m.needsLeader && m.labelX !== null && m.labelY !== null);

  const cardLifecycleClass = (phase: AlertCardPhase) =>
    !animateLifecycle ? '' : phase === 'fading' ? 'animate-alert-leave' : 'animate-alert-arrive';

  const connectionLifecycleClass = (connectionFading: boolean) =>
    !animateLifecycle ? '' : connectionFading ? 'animate-alert-disconnect' : 'animate-alert-arrive';

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {/* Hairline SVG leader connectors (disconnect immediately when alert clears) */}
      {hasLeaders && (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        >
          {outskirtCards
            ? outskirtPlacements.map((placement) => {
                const m = placement.marker;
                const state = phaseById.get(m.id);
                if (!m.hasLocation || !state?.showConnection) return null;
                const isAlert = m.severity === 'alert';
                const stroke = isAlert ? 'rgba(255, 68, 76, 0.72)' : 'rgba(255, 174, 72, 0.68)';
                const points = cardLeaderPoints(placement, aspect);
                return (
                  <g
                    key={`outskirt-leader-${m.id}`}
                    className={connectionLifecycleClass(state.connectionFading)}
                  >
                    <polyline
                      points={points}
                      fill="none"
                      stroke="rgba(3, 6, 12, 0.85)"
                      strokeWidth="3.0"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    <polyline
                      points={points}
                      fill="none"
                      stroke={stroke}
                      strokeWidth="1.4"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })
            : combinedMarkers.map((m) => {
                const state = phaseById.get(m.id);
                if (
                  !m.hasLocation ||
                  !m.needsLeader ||
                  m.labelX === null ||
                  m.labelY === null ||
                  !state?.showConnection
                ) {
                  return null;
                }
                const stroke =
                  m.severity === 'alert' ? 'rgba(255, 68, 68, 0.55)' : 'rgba(255, 176, 72, 0.50)';
                return (
                  <line
                    key={`leader-${m.id}`}
                    className={connectionLifecycleClass(state.connectionFading)}
                    x1={m.xPct}
                    y1={m.yPct}
                    x2={m.labelX}
                    y2={m.labelY}
                    stroke={stroke}
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
        </svg>
      )}

      {mitigations && mitigations.length > 0 && (
        <MitigationMarkers
          items={mitigations}
          camera={camera}
          mapScale={mapScale}
          aspect={aspect}
          alerts={combinedMarkers}
          connections={outskirtPlacements}
        />
      )}

      {/* Proportional-scale beacon halos & dots (located alerts only; disconnect immediately on clearance) */}
      {(outskirtCards ? outskirtPlacements.map((p) => p.marker) : combinedMarkers).map((m) => {
        const state = phaseById.get(m.id);
        if (!m.hasLocation || !state?.showConnection) return null;
        const isAlert = m.severity === 'alert';
        const dotBg = isAlert ? '#ff1f1f' : '#ffa033';
        const ringBorder = isAlert ? 'rgba(255, 42, 42, 0.72)' : 'rgba(255, 162, 54, 0.65)';
        const haloFill = isAlert ? 'rgba(255, 30, 38, 0.14)' : 'rgba(255, 152, 40, 0.12)';
        const glow = isAlert ? 'rgba(255, 31, 31, 0.92)' : 'rgba(255, 160, 51, 0.82)';
        const outerRem = [1.05, 1.45, 2.0, 2.65][m.scaleTier - 1];
        const innerRem = [0, 0, 1.25, 1.68][m.scaleTier - 1];
        const dotRem = [0.40, 0.46, 0.52, 0.58][m.scaleTier - 1];
        const lockRem = [1.55, 1.95, 2.45, 3.05][m.scaleTier - 1];
        const hijackPinRem = [1.2, 1.5, 1.85, 2.25][m.scaleTier - 1];
        const lockStroke = isAlert ? '#ff424c' : '#ffad42';
        const lockDur = m.scaleTier >= 3 ? '3.1s' : '2.6s';

        return (
          <div
            key={`dot-${m.id}`}
            className={`absolute -translate-x-1/2 -translate-y-1/2 ${connectionLifecycleClass(state.connectionFading)}`}
            style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
          >
            {m.isOutage ? (
              <div
                className="relative flex items-center justify-center"
                style={{ '--lock-dur': lockDur } as React.CSSProperties}
              >
                <svg
                  viewBox="0 0 32 32"
                  className="overflow-visible"
                  style={{
                    width: `${lockRem}rem`,
                    height: `${lockRem}rem`,
                    filter: `drop-shadow(0 0 ${m.scaleTier >= 3 ? 6 : 4}px ${glow})`,
                  }}
                  aria-hidden="true"
                >
                  {/* Subtle HUD lock wash inside the locked frame */}
                  <rect
                    x="7"
                    y="7"
                    width="18"
                    height="18"
                    fill={dotBg}
                    fillOpacity={m.scaleTier >= 3 ? 0.14 : 0.10}
                  />

                  {/* Expanding corner-bracket confirmation ping at the lock-on frame */}
                  {!staticPins && (
                    <path
                      className="target-lock-ping"
                      d="M5.5 11 V5.5 H11 M21 5.5 H26.5 V11 M26.5 21 V26.5 H21 M11 26.5 H5.5 V21"
                      fill="none"
                      stroke="#ffe6e2"
                      strokeWidth="1.4"
                      strokeLinecap="square"
                    />
                  )}

                  {/* Four converging & rotating corner L-brackets */}
                  <path
                    className={staticPins ? undefined : 'target-lock-brackets'}
                    d="M5.5 11.5 V5.5 H11.5 M20.5 5.5 H26.5 V11.5 M26.5 20.5 V26.5 H20.5 M11.5 26.5 H5.5 V20.5"
                    fill="none"
                    stroke={lockStroke}
                    strokeWidth="2.1"
                    strokeLinecap="square"
                    strokeLinejoin="miter"
                  />

                  {/* Counter-rotating inner segmented reticle (4 diagonal arcs) */}
                  <g
                    className={staticPins ? undefined : 'target-lock-ring'}
                    fill="none"
                    stroke={lockStroke}
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    opacity="0.82"
                  >
                    <path d="M18.6 9.9 A6.6 6.6 0 0 1 22.1 13.4" />
                    <path d="M22.1 18.6 A6.6 6.6 0 0 1 18.6 22.1" />
                    <path d="M13.4 22.1 A6.6 6.6 0 0 1 9.9 18.6" />
                    <path d="M9.9 13.4 A6.6 6.6 0 0 1 13.4 9.9" />
                  </g>

                  {/* Cardinal N/S/E/W crosshair ticks */}
                  <path
                    className={staticPins ? undefined : 'target-lock-ticks'}
                    d="M16 2.5 V8 M16 24 V29.5 M2.5 16 H8 M24 16 H29.5"
                    fill="none"
                    stroke={lockStroke}
                    strokeWidth="1.65"
                    strokeLinecap="round"
                  />

                  {/* Center lock pip */}
                  <circle
                    className={staticPins ? undefined : 'target-lock-core'}
                    cx="16"
                    cy="16"
                    r={m.scaleTier >= 3 ? 2.7 : 2.35}
                    fill={dotBg}
                    stroke="#ffe8e2"
                    strokeWidth="1.05"
                  />
                </svg>
              </div>
            ) : m.isHijack ? (
              <div className="relative flex items-center justify-center">
                <svg
                  viewBox="0 0 32 32"
                  className="overflow-visible"
                  style={{
                    width: `${hijackPinRem}rem`,
                    height: `${hijackPinRem}rem`,
                    filter: `drop-shadow(0 0 ${m.scaleTier >= 3 ? 6 : 4}px rgba(255, 71, 92, 0.92))`,
                  }}
                  aria-hidden="true"
                >
                  {!staticPins && (
                    <path
                      className="hijack-x-echo"
                      d="M6.5 6.5 L25.5 25.5 M25.5 6.5 L6.5 25.5"
                      fill="none"
                      stroke="#ff8a98"
                      strokeWidth="2.1"
                      strokeLinecap="square"
                    />
                  )}
                  <path
                    className={staticPins ? undefined : 'hijack-x-body'}
                    d="M6.5 6.5 L25.5 25.5 M25.5 6.5 L6.5 25.5"
                    fill="none"
                    stroke="#ff475c"
                    strokeWidth="3.6"
                    strokeLinecap="square"
                  />
                  <circle
                    className={staticPins ? undefined : 'hijack-x-core'}
                    cx="16"
                    cy="16"
                    r="2.4"
                    fill="#ffffff"
                  />
                </svg>
              </div>
            ) : (
              <div className="relative flex items-center justify-center">
                {m.scaleTier >= 3 && (
                  <span
                    className="absolute rounded-full"
                    style={{
                      width: `${outerRem}rem`,
                      height: `${outerRem}rem`,
                      backgroundColor: haloFill,
                      boxShadow: `0 0 ${m.scaleTier === 4 ? 18 : 12}px ${haloFill}`,
                    }}
                  />
                )}
                {staticPins ? (
                  <>
                    <span
                      className="absolute rounded-full border"
                      style={{
                        width: `${outerRem}rem`,
                        height: `${outerRem}rem`,
                        borderColor: ringBorder,
                        opacity: m.scaleTier >= 3 ? 0.72 : 0.62,
                      }}
                    />
                    {innerRem > 0 && (
                      <span
                        className="absolute rounded-full border opacity-55"
                        style={{
                          width: `${innerRem}rem`,
                          height: `${innerRem}rem`,
                          borderColor: ringBorder,
                        }}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <span
                      className="absolute rounded-full border animate-ping"
                      style={{
                        width: `${outerRem}rem`,
                        height: `${outerRem}rem`,
                        borderColor: ringBorder,
                        animationDuration: m.scaleTier >= 3 ? '2.2s' : '1.85s',
                      }}
                    />
                    {innerRem > 0 && (
                      <span
                        className="absolute rounded-full border opacity-60"
                        style={{
                          width: `${innerRem}rem`,
                          height: `${innerRem}rem`,
                          borderColor: ringBorder,
                        }}
                      />
                    )}
                  </>
                )}
                <span
                  className="rounded-full border border-[#ffe8e2]"
                  style={{
                    width: `${dotRem}rem`,
                    height: `${dotRem}rem`,
                    backgroundColor: dotBg,
                    boxShadow: `0 0 12px ${glow}`,
                  }}
                />
              </div>
            )}
          </div>
        );
      })}

      {/* Outskirt rich callout cards (timelapse/snapshot/live) OR snug in-map pills */}
      {outskirtCards
        ? outskirtPlacements.map(({ marker: m, anchorEdge, cardLeft, cardCenterY, cardWidth, anchorDotXPct }) => {
            const state = phaseById.get(m.id);
            const phase: AlertCardPhase = state?.phase ?? 'active';
            const showAnchorDot = m.hasLocation && Boolean(state?.showConnection);
            const isAlert = m.severity === 'alert';
            const accentHex = isAlert ? '#ff4650' : '#ffaa38';
            const borderCol = isAlert ? 'rgba(255, 60, 70, 0.62)' : 'rgba(255, 168, 58, 0.56)';
            const subColor = isAlert ? '#ff7a82' : '#ffd08a';

            const anchorDotStyle: React.CSSProperties = {
              backgroundColor: accentHex,
              boxShadow: `0 0 10px ${accentHex}`,
              [anchorEdge]: '-0.24rem',
              left: `${anchorDotXPct}%`,
              transform: 'translateX(-50%)',
            };

            return (
              <div
                key={`outskirt-card-${m.id}`}
                data-snow-surface={`alert:${m.id}`}
                className={`absolute rounded-[0.54rem] border bg-[#050b16]/94 px-[0.92rem] py-[0.66rem] transition-[left,width] duration-300 ease-out ${cardLifecycleClass(phase)}`}
                style={{
                  top: `${cardCenterY}%`,
                  left: `${cardLeft}%`,
                  width: `${cardWidth}%`,
                  transform: 'translateY(-50%)',
                  borderColor: borderCol,
                  boxShadow: '0 12px 30px rgba(0, 0, 0, 0.80)',
                }}
              >
                {/* Leader anchor dot on card perimeter edge (disconnects when alert clears) */}
                {showAnchorDot && (
                  <span
                    aria-hidden="true"
                    className={`absolute h-[0.48rem] w-[0.48rem] rounded-full border border-[#eef6ff]/85 ${connectionLifecycleClass(Boolean(state?.connectionFading))}`}
                    style={anchorDotStyle}
                  />
                )}

                {/* Top header: scale meter + location + alert type + scale tag */}
                <div className="flex items-center justify-between gap-[0.46rem] min-w-0">
                  <div className="flex items-center gap-[0.44rem] min-w-0">
                    <span
                      className="inline-flex items-end gap-[0.10rem] h-[0.88rem] shrink-0"
                      aria-hidden="true"
                    >
                      {[0.38, 0.54, 0.70, 0.88].map((barH, idx) => (
                        <span
                          key={idx}
                          className="inline-block w-[0.16rem] rounded-[0.04rem]"
                          style={{
                            height: `${barH}rem`,
                            backgroundColor:
                              idx < m.scaleTier ? accentHex : 'rgba(130, 154, 180, 0.25)',
                          }}
                        />
                      ))}
                    </span>
                    <span className="font-display font-bold text-[1.12rem] tracking-[0.04em] text-[#f7fafe] uppercase leading-none truncate">
                      {m.title}
                    </span>
                    <span className="text-[#6f89a8] text-[0.90rem] leading-none shrink-0">·</span>
                    <span
                      className="font-mono-num text-[0.90rem] font-semibold tracking-[0.04em] uppercase leading-none truncate"
                      style={{ color: subColor }}
                    >
                      {m.subtitle}
                    </span>
                  </div>

                  {m.scaleTag && (
                    <span className="rounded bg-[#0f1d31]/94 border border-[#6ea2d6]/34 px-[0.44rem] py-[0.16rem] font-mono-num text-[0.78rem] font-semibold tracking-[0.04em] text-[#e2effc] leading-none shrink-0">
                      {m.scaleTag}
                    </span>
                  )}
                </div>

                {/* Middle line: target network / scope / IP impact */}
                <div className="mt-[0.38rem] font-mono-num text-[0.86rem] text-[#dceaf7] leading-[1.28] line-clamp-2">
                  {m.detailLine}
                </div>

                {/* Bottom line: detection source & method */}
                <div className="mt-[0.34rem] flex items-center justify-between gap-[0.36rem] border-t border-[#7aa8d8]/20 pt-[0.32rem] min-w-0">
                  <span className="font-mono-num text-[0.75rem] font-medium uppercase tracking-[0.05em] text-[#96b8da] truncate">
                    {m.sourceLabel} · {m.detectionText}
                  </span>
                  {m.metaBadge && (
                    <span className="font-mono-num text-[0.74rem] font-semibold uppercase tracking-[0.04em] text-[#d2e4f6] shrink-0">
                      {m.metaBadge}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        : combinedMarkers.map((m) => {
            if (!m.hasLocation || (!m.snug && (m.labelX === null || m.labelY === null))) return null;
            const phase: AlertCardPhase = phaseById.get(m.id)?.phase ?? 'active';
            const isAlert = m.severity === 'alert';
            const pillBorder = isAlert ? 'rgba(255, 42, 42, 0.68)' : 'rgba(255, 160, 51, 0.54)';
            const subColor = isAlert ? '#ff6b6b' : '#ffd08f';
            const barActive = isAlert ? '#ff424c' : '#ffad42';
            const vOff = 0.56 + m.scaleTier * 0.14;
            const hOff = 0.62 + m.scaleTier * 0.14;

            const posStyle: React.CSSProperties = m.snug
              ? {
                  left: `${m.xPct}%`,
                  top: `${m.yPct}%`,
                  transform:
                    m.snug === 'below'
                      ? `translate(-50%, ${vOff.toFixed(2)}rem)`
                      : m.snug === 'above'
                        ? `translate(-50%, calc(-100% - ${vOff.toFixed(2)}rem))`
                        : m.snug === 'right'
                          ? `translate(${hOff.toFixed(2)}rem, -50%)`
                          : `translate(calc(-100% - ${hOff.toFixed(2)}rem), -50%)`,
                }
              : {
                  left: `${m.labelX}%`,
                  top: `${m.labelY}%`,
                  transform: 'translate(-50%, -50%)',
                };

            return (
              <div
                key={`label-${m.id}`}
                className={`absolute inline-flex items-center gap-[0.3rem] whitespace-nowrap rounded-[0.28rem] px-[0.46rem] py-[0.20rem] bg-[#060c18]/92 shadow-[0_6px_16px_rgba(0,0,0,0.72)] border ${cardLifecycleClass(phase)}`}
                style={{
                  borderColor: pillBorder,
                  ...posStyle,
                }}
              >
                {/* 4-bar outage scale meter */}
                <span
                  className="inline-flex items-end gap-[0.07rem] h-[0.58rem] mr-[0.04rem]"
                  aria-hidden="true"
                >
                  {[0.24, 0.35, 0.46, 0.58].map((barH, idx) => (
                    <span
                      key={idx}
                      className="inline-block w-[0.10rem] rounded-[0.04rem]"
                      style={{
                        height: `${barH}rem`,
                        backgroundColor: idx < m.scaleTier ? barActive : 'rgba(130, 154, 180, 0.25)',
                      }}
                    />
                  ))}
                </span>
                <span className="font-display font-bold text-[0.92rem] tracking-[0.04em] text-[#f7fafe] uppercase leading-none">
                  {m.title}
                </span>
                <span className="text-[#829ab4] text-[0.78rem] leading-none">·</span>
                <span
                  className="font-mono-num text-[0.78rem] font-semibold tracking-[0.04em] leading-none"
                  style={{ color: subColor }}
                >
                  {m.subtitle}
                </span>
                {m.scaleTag && (
                  <>
                    <span className="text-[#627b96] text-[0.72rem] leading-none">·</span>
                    <span className="font-mono-num text-[0.74rem] font-semibold tracking-[0.04em] text-[#d6e6f7] leading-none">
                      {m.scaleTag}
                    </span>
                  </>
                )}
              </div>
            );
          })}
    </div>
  );
}
