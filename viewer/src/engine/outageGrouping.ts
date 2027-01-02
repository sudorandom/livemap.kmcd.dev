import type { CloudflareOutageItem } from '../grpc/liveMapClient';

function baseCountryCode(raw: string | undefined): string {
  const clean = (raw || '').trim().toUpperCase();
  if (!clean) return '';
  return clean.split('-')[0] || '';
}

function outageCountries(o: CloudflareOutageItem): Set<string> {
  const out = new Set<string>();
  for (const loc of o.locations) {
    const code = baseCountryCode(loc);
    if (code) out.add(code);
  }
  if (out.size === 0 && o.country) {
    const code = baseCountryCode(o.country);
    if (code) out.add(code);
  }
  return out;
}

function hasSubdivisionLocation(o: CloudflareOutageItem): boolean {
  return o.locations.some((loc) => loc.includes('-'));
}

function isAreaScopedAnnotation(o: CloudflareOutageItem): boolean {
  if (hasSubdivisionLocation(o)) return false;
  const t = (o.outageType || '').trim().toUpperCase();
  return t === 'NATIONWIDE' || t === 'COUNTRY' || t === 'REGIONAL' || t === 'LOCATION';
}

function sharesAsn(a: CloudflareOutageItem, b: CloudflareOutageItem): boolean {
  if (a.asns.length === 0 || b.asns.length === 0) return false;
  const set = new Set(a.asns);
  return b.asns.some((asn) => set.has(asn));
}

function sharesExactSubdivision(a: CloudflareOutageItem, b: CloudflareOutageItem): boolean {
  const aSubs = new Set(
    a.locations.filter((l) => l.includes('-')).map((l) => l.trim().toUpperCase()),
  );
  if (aSubs.size === 0) return false;
  return b.locations.some((l) => aSubs.has(l.trim().toUpperCase()));
}

function annotationCoversAnomaly(ann: CloudflareOutageItem, anom: CloudflareOutageItem): boolean {
  if (ann.ongoing !== anom.ongoing) return false;
  if (sharesAsn(ann, anom)) return true;
  if (sharesExactSubdivision(ann, anom)) return true;
  if (isAreaScopedAnnotation(ann)) {
    const annCountries = outageCountries(ann);
    const anomCountries = outageCountries(anom);
    if (annCountries.size > 0 && anomCountries.size > 0) {
      for (const c of anomCountries) {
        if (!annCountries.has(c)) return false;
      }
      return true;
    }
  }
  return false;
}

function pickEarliestDate(a: string, b: string): string {
  const ta = a.trim();
  const tb = b.trim();
  if (!ta) return tb;
  if (!tb) return ta;
  return tb < ta ? tb : ta;
}

function anomalyLocationGroupKey(o: CloudflareOutageItem): string | null {
  const normalized = o.locations
    .map((l) => l.trim().toUpperCase())
    .filter(Boolean);
  if (normalized.length === 1) return normalized[0];
  if (normalized.length === 0) {
    const c = baseCountryCode(o.country);
    return c || null;
  }
  const bases = new Set(normalized.map(baseCountryCode));
  if (bases.size === 1 && !normalized.some((l) => l.includes('-'))) {
    return Array.from(bases)[0] || null;
  }
  return null;
}

/**
 * Mirrors collector-side Cloudflare Radar outage grouping so live views, snapshots,
 * and historical timelapse frames all display one grouped incident per outage.
 */
export function consolidateCloudflareOutages(
  outages: CloudflareOutageItem[],
): CloudflareOutageItem[] {
  const annotations: CloudflareOutageItem[] = [];
  const rawAnomalies: CloudflareOutageItem[] = [];

  for (const o of outages) {
    const copy: CloudflareOutageItem = {
      ...o,
      locations: [...o.locations],
      asns: [...o.asns],
    };
    if ((copy.source || '').toUpperCase() === 'ANNOTATION') {
      annotations.push(copy);
    } else {
      rawAnomalies.push(copy);
    }
  }

  // Phase 1: Fold overlapping traffic anomalies into curated annotations
  const remaining: CloudflareOutageItem[] = [];
  for (const anom of rawAnomalies) {
    const ann = annotations.find((a) => annotationCoversAnomaly(a, anom));
    if (ann) {
      for (const asn of anom.asns) {
        if (!ann.asns.includes(asn)) ann.asns.push(asn);
      }
      if (!ann.asName.trim() && anom.asName.trim()) {
        ann.asName = anom.asName;
      }
      if (
        !ann.scope.trim() &&
        anom.scope.trim() &&
        (anom.outageType || '').toUpperCase() === 'LOCATION'
      ) {
        ann.scope = anom.scope;
      }
      if (ann.locations.length === 0 && anom.locations.length > 0) {
        ann.locations = [...anom.locations];
      }
      if (!(ann.country || '').trim() && (anom.country || '').trim()) {
        ann.country = anom.country;
      }
    } else {
      remaining.push(anom);
    }
  }

  // Phase 2: Deduplicate repeated ongoing anomalies for the same single ASN
  const deduped: CloudflareOutageItem[] = [];
  const byAsn = new Map<string, CloudflareOutageItem>();
  for (const anom of remaining) {
    if (anom.asns.length === 1 && (anom.outageType || '').toUpperCase() !== 'LOCATION') {
      const key = `${anom.ongoing ? 1 : 0}:${anom.asns[0]}`;
      const existing = byAsn.get(key);
      if (existing) {
        existing.startDate = pickEarliestDate(existing.startDate, anom.startDate);
        if (!existing.asName.trim() && anom.asName.trim()) existing.asName = anom.asName;
        if (
          !(existing.lat || 0) &&
          !(existing.lon || 0) &&
          ((anom.lat || 0) !== 0 || (anom.lon || 0) !== 0)
        ) {
          existing.lat = anom.lat;
          existing.lon = anom.lon;
          if (!(existing.city || '').trim()) existing.city = anom.city;
        }
        if (!(existing.country || '').trim() && (anom.country || '').trim()) {
          existing.country = anom.country;
        }
        for (const loc of anom.locations) {
          if (loc && !existing.locations.includes(loc)) existing.locations.push(loc);
        }
        continue;
      }
      byAsn.set(key, anom);
    }
    deduped.push(anom);
  }

  // Phase 3: Group multiple remaining traffic anomalies in the same location/country
  const groupOrder: string[] = [];
  const groups = new Map<string, CloudflareOutageItem[]>();
  const ungrouped: CloudflareOutageItem[] = [];

  for (const anom of deduped) {
    const locKey = anomalyLocationGroupKey(anom);
    if (!locKey) {
      ungrouped.push(anom);
      continue;
    }
    const gk = `${anom.ongoing ? 1 : 0}:${locKey}`;
    const list = groups.get(gk);
    if (list) {
      list.push(anom);
    } else {
      groupOrder.push(gk);
      groups.set(gk, [anom]);
    }
  }

  const consolidatedAnomalies: CloudflareOutageItem[] = [];
  for (const gk of groupOrder) {
    const items = groups.get(gk);
    if (!items || items.length === 0) continue;
    if (items.length === 1) {
      consolidatedAnomalies.push(items[0]);
      continue;
    }
    const locKey = gk.slice(2);
    const isSubdivision = locKey.includes('-');
    const hasLocationDrop = items.some((i) => (i.outageType || '').toUpperCase() === 'LOCATION');
    let scope =
      items.find((i) => (i.outageType || '').toUpperCase() === 'LOCATION' && i.scope.trim())
        ?.scope ||
      items.find((i) => i.scope.trim())?.scope ||
      '';
    const asns: number[] = [];
    let asName = '';
    let startDate = '';

    for (const item of items) {
      startDate = pickEarliestDate(startDate, item.startDate);
      for (const asn of item.asns) {
        if (!asns.includes(asn)) asns.push(asn);
      }
      if (!asName.trim() && item.asName.trim()) asName = item.asName;
      if (!scope.trim() && item.scope.trim()) scope = item.scope;
    }

    consolidatedAnomalies.push({
      id: `cf-group:${locKey}`,
      source: 'TRAFFIC_ANOMALY',
      outageCause: 'TRAFFIC_ANOMALY',
      outageType: hasLocationDrop && !isSubdivision ? 'COUNTRY' : 'REGIONAL',
      scope,
      description: '',
      locations: [locKey],
      asns,
      asName,
      startDate,
      endDate: '',
      ongoing: items[0].ongoing,
      lat: undefined,
      lon: undefined,
      city: undefined,
      country: baseCountryCode(locKey) || undefined,
    });
  }

  const out = [...annotations, ...consolidatedAnomalies, ...ungrouped];
  out.sort((a, b) => {
    if (a.ongoing !== b.ongoing) return a.ongoing ? -1 : 1;
    const aAnn = (a.source || '').toUpperCase() === 'ANNOTATION' ? 1 : 0;
    const bAnn = (b.source || '').toUpperCase() === 'ANNOTATION' ? 1 : 0;
    if (aAnn !== bAnn) return bAnn - aAnn;
    if (a.asns.length !== b.asns.length) return b.asns.length - a.asns.length;
    return b.startDate.localeCompare(a.startDate);
  });
  return out;
}

/**
 * Formats affected ASN/network info cleanly for single-ASN and grouped multi-ASN outages.
 */
export function formatOutageNetworksSummary(o: CloudflareOutageItem): string {
  const count = o.asns.length;
  if (count > 1) {
    if (o.asName.trim()) {
      return `${count} networks (${o.asName.trim()} +${count - 1})`;
    }
    const shown = o.asns.slice(0, 3).map((n) => `AS${n}`).join(', ');
    return count > 3 ? `${count} networks (${shown} +${count - 3})` : `${count} networks (${shown})`;
  }
  if (count === 1) {
    return o.asName.trim() ? `${o.asName.trim()} (AS${o.asns[0]})` : `AS${o.asns[0]}`;
  }
  return o.asName.trim();
}
