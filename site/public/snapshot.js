import { updateNavTelemetryBadges } from './nav.js';
import {
  buildAlertsTimelineVisual,
  buildBackboneVisual,
  buildCvesWeeklyVisual,
  buildDdosVisual,
  buildFlappyVisual,
  buildIpv6Visual,
  buildRpkiVisual,
  buildSeizuresVisual,
  buildVolatilityVisual,
} from './visuals.js';

const DEFAULT_SNAPSHOT_URL = 'https://data.livemap.kmcd.dev/summary.json';

const regionNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

function countryName(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return 'Unknown';
  if (c.length === 2 && regionNames) {
    try {
      return regionNames.of(c) || c;
    } catch {
      return c;
    }
  }
  return c;
}

function fmtShort(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(2)}K`;
  return Math.round(v).toLocaleString('en-US');
}

function parseTimestampMs(isoOrUnix) {
  if (typeof isoOrUnix === 'number') {
    return isoOrUnix > 1e12 ? isoOrUnix : isoOrUnix * 1000;
  }
  if (typeof isoOrUnix === 'string') {
    const trimmed = isoOrUnix.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 1e12 ? n : n * 1000;
    }
    return Date.parse(trimmed);
  }
  return 0;
}

function fmtRelativeTime(isoOrUnix) {
  const ts = parseTimestampMs(isoOrUnix);
  if (!ts || Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function fmtDuration(startIsoOrUnix) {
  const ts = parseTimestampMs(startIsoOrUnix);
  if (!ts || Number.isNaN(ts)) return '';
  const mins = Math.max(1, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ${mins % 60}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatOutageCause(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Outage';
  return s
    .replace(/^OUTAGE_CAUSE_/, '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatAlertClass(raw) {
  const s = String(raw || '').replace(/^CLASSIFICATION_/, '').toUpperCase();
  if (s === 'HIJACK' || raw === 5) return { key: 'hijack', label: 'BGP Hijack', cls: 'is-red' };
  if (s === 'ROUTE_LEAK' || raw === 4) return { key: 'leak', label: 'Route Leak', cls: 'is-red' };
  if (s === 'OUTAGE' || raw === 3) return { key: 'outage', label: 'Outage', cls: 'is-red' };
  if (s === 'FLAP' || raw === 2) return { key: 'flap', label: 'Link Flap', cls: 'is-amber' };
  if (s === 'HUNTING' || raw === 6) return { key: 'hunting', label: 'Path Hunting', cls: 'is-purple' };
  if (s === 'DDOS_MITIGATION' || raw === 7) return { key: 'ddos', label: 'DDoS Mitigation', cls: 'is-purple' };
  return { key: 'other', label: s || 'BGP Alert', cls: 'is-cyan' };
}

function formatTrafficRank(rank) {
  const r = Number(rank || 0);
  if (!r) return '';
  if (r < 10_000) return `#${r.toLocaleString('en-US')}`;
  if (r < 100_000) return `#${(r / 1000).toFixed(1)}K`;
  return `#${Math.round(r / 1000)}K`;
}

function formatSeizureDate(ts) {
  const n = Number(ts || 0);
  if (!Number.isFinite(n) || n <= 0) return '--';
  const d = new Date(n * 1000);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const PAGES = {
  disruptions: {
    id: 'disruptions',
    label: 'Alerts & Outages',
    dot: '#f25563',
    placeholder: 'Filter alerts by network, ASN, city, or country...',
    explainer:
      'Verified internet outages from Cloudflare Radar alongside automated routing alerts detected in RIPE RIS and RouteViews feeds (route leaks, hijacks, and sudden prefix withdrawals).',
    howItWorks: [
      'Two independent feeds power this page. Cloudflare Radar publishes human-verified outages backed by traffic drops and official annotations, while the Rust collector scans live BGP updates from RIPE RIS and RouteViews to catch routing incidents in real time.',
      'Automated alerts trigger on sudden mass prefix withdrawals, suspicious origin ASN changes, and unexpected valley-free route leaks. Transient single-peer blips are filtered out so only multi-collector anomalies surface here.',
    ],
    sources: ['Cloudflare Radar', 'RIPE RIS Live', 'RouteViews'],
    references: [
      { label: 'Cloudflare Radar Outage Center', href: 'https://radar.cloudflare.com/outage-center' },
      { label: 'RIPE NCC RIS Live', href: 'https://ris-live.ripe.net/' },
      { label: 'BGP Guide (bgp.kmcd.dev)', href: 'https://bgp.kmcd.dev/' },
    ],
  },
  flappiest: {
    id: 'flappiest',
    label: 'Flappy Networks',
    dot: '#f5a63d',
    placeholder: 'Filter by ASN, network name, or prefix...',
    explainer:
      'Networks ranked by confirmed route flaps over five minutes. Two collectors must each observe a prefix withdraw and return three times within three minutes.',
    howItWorks: [
      'A route flap happens when a prefix repeatedly disappears from the global routing table and comes back moments later. Unstable optics, failing power, or misconfigured BGP session timers can cause a single router to flood global peers with thousands of updates.',
      'To avoid false alarms from noisy single-peer collectors, a network only qualifies here after at least two independent route collectors observe three full withdraw-and-announce cycles within a three-minute window.',
    ],
    sources: ['RIPE RIS Live', 'RouteViews'],
    references: [
      { label: 'RFC 2439: BGP Route Flap Damping', href: 'https://datatracker.ietf.org/doc/html/rfc2439' },
      { label: 'BGP Routing Guide (bgp.kmcd.dev)', href: 'https://bgp.kmcd.dev/' },
    ],
  },
  ddos: {
    id: 'ddos',
    label: 'DDoS Mitigation',
    dot: '#b388ff',
    placeholder: 'Filter by ASN, network name, country, or CIDR...',
    explainer:
      'Active BGP blackhole community tags (RFC 7999) asking upstream transit peers to drop attack traffic before it saturates a link. Each prefix is counted once.',
    howItWorks: [
      'During a volumetric flood, an operator can announce a targeted /32 IPv4 host or /128 IPv6 host tagged with the well-known 65535:666 BLACKHOLE community. Upstream transit providers drop packets bound for that address at the network edge, sacrificing one IP to keep the rest of the network online.',
      'The collector inspects live BGP community attributes across all global peers and deduplicates announcements so each targeted host or prefix is counted once, regardless of how many collectors hear it.',
    ],
    sources: ['RIPE RIS Live', 'RouteViews', 'RFC 7999'],
    references: [
      { label: 'RFC 7999: BLACKHOLE Community', href: 'https://datatracker.ietf.org/doc/html/rfc7999' },
      { label: 'Cloudflare: BGP Blackhole Routing', href: 'https://www.cloudflare.com/learning/ddos/glossary/ddos-blackhole-routing/' },
    ],
  },
  seizures: {
    id: 'seizures',
    label: 'Law Enforcement Seizures',
    dot: '#f6c453',
    placeholder: 'Filter network, ASN, IP, country, or domain...',
    explainer:
      'Active internet takedowns tracked across two layers: IP address space re-assigned to government sinkhole ASNs at Regional Internet Registries, and seized domains delegated to law enforcement nameservers in ICANN zone files.',
    howItWorks: [
      'Courts dismantle cybercrime and bulletproof hosting infrastructure at two distinct layers of the internet. At the DNS layer, registries point seized domain names to agency-controlled nameservers such as seizedservers.com or fbi.seized.gov, cutting off visitors by name and serving a seizure banner.',
      'BGP IP space seizures are a far more aggressive move aimed at established, fraudulent hosting operators with large IP allocations. Regional Internet Registries re-assign entire IP blocks to a government ASN (such as Dutch FIOD AS218916), pulling every server and hard-coded IP in those ranges straight into a sinkhole. Even so, an IP seizure is incomplete on its own: tenants hosted on those blocks can still bring domains back online elsewhere by changing their DNS records to point away from the sinkholed address space.',
      'Domain counts come from daily streaming scans of approved ICANN CZDS zone files, cross-referenced with Tranco web traffic rankings and RDAP registry update timestamps. IP space seizures are confirmed via RIR RDAP records and attributed back to former hosting ASNs using RIPEstat historical routing data.',
    ],
    sources: ['ICANN CZDS', 'RIPEstat', 'RIR RDAP', 'Tranco'],
    references: [
      {
        label: 'RIPE NCC: Handling Law Enforcement Orders (ripe-836)',
        href: 'https://www.ripe.net/publications/docs/ripe-836/',
      },
      {
        label: 'RIPE NCC: Law Enforcement Requests Report (ripe-854)',
        href: 'https://www.ripe.net/publications/docs/ripe-854/',
      },
      {
        label: 'Shadowserver: Sinkhole Infrastructure & Reporting',
        href: 'https://www.shadowserver.org/what-we-do/network-reporting/sinkhole-http-events-report/',
      },
      {
        label: 'Europol European Cybercrime Centre (EC3)',
        href: 'https://www.europol.europa.eu/about-europol/european-cybercrime-centre-ec3',
      },
    ],
  },
  vulnerabilities: {
    id: 'vulnerabilities',
    label: 'Exploited CVEs',
    dot: '#f47295',
    placeholder: 'Filter by CVE ID, vendor, product, or description...',
    explainer:
      'Recent additions to CISA’s Known Exploited Vulnerabilities (KEV) catalog, tracking flaws confirmed to be actively abused in the wild.',
    howItWorks: [
      'Thousands of CVEs are disclosed every year, yet only a small fraction see confirmed exploitation in real intrusions. CISA maintains the Known Exploited Vulnerabilities catalog to track flaws with active attack evidence, prioritized for immediate patching.',
      'The collector polls CISA KEV alongside NIST NVD CVSS scores, charting weekly addition velocity over the trailing 12 months so surges in critical network-edge and infrastructure bugs stand out immediately.',
    ],
    sources: ['CISA KEV', 'NIST NVD'],
    references: [
      { label: 'CISA KEV Catalog', href: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog' },
      { label: 'NIST National Vulnerability Database', href: 'https://nvd.nist.gov/' },
    ],
  },
  volatility: {
    id: 'volatility',
    label: 'Regional Volatility',
    dot: '#f4704f',
    placeholder: 'Filter by country name or ISO code...',
    explainer:
      'Countries ranked by the share of announced prefixes experiencing unusual routing churn from power outages, submarine fiber cuts, or carrier maintenance.',
    howItWorks: [
      'Normal BGP background chatter touches a tiny fraction of a country’s prefixes in any short window. When a national power grid drops, a coastal cable breaks, or a state firewall alters routing policy, a sudden percentage of that country’s announced prefixes withdraws or shifts paths at once.',
      'Each prefix is geolocated using IP-to-country mapping and tracked against its country’s total routed table size so small nations with sharp disruptions surface alongside major internet markets.',
    ],
    sources: ['RIPE RIS Live', 'RouteViews', 'DB-IP'],
    references: [
      { label: 'RIPE NCC Routing Information Service', href: 'https://www.ripe.net/analyse/internet-measurements/routing-information-service-ris/' },
      { label: 'University of Oregon RouteViews', href: 'https://www.routeviews.org/' },
    ],
  },
  rpki: {
    id: 'rpki',
    label: 'RPKI Route Security',
    dot: '#2fd997',
    placeholder: 'Filter by country name or ISO code...',
    explainer:
      'Resource Public Key Infrastructure (RPKI) uses cryptographic Route Origin Authorizations (ROAs) so routers can verify whether an ASN is authorized to announce a prefix.',
    howItWorks: [
      'Classic BGP operates on trust: any network can announce any IP block, accidentally or maliciously. RPKI fixes origin validation by letting address holders publish cryptographically signed Route Origin Authorizations (ROAs) declaring which ASN is permitted to originate each prefix.',
      'Every live IPv4 and IPv6 route observed in the collector’s routing table is validated against active RPKI VRPs and classified as Valid, Not Found (no ROA published), or Invalid (conflicting origin ASN or prefix length).',
    ],
    sources: ['RPKI Relying Party', 'RIPE RIS', 'RouteViews'],
    references: [
      { label: 'RFC 6480: RPKI Architecture', href: 'https://datatracker.ietf.org/doc/html/rfc6480' },
      { label: 'Cloudflare: What is RPKI?', href: 'https://www.cloudflare.com/learning/network-layer/what-is-rpki/' },
      { label: 'NIST RPKI Monitor', href: 'https://rpki-monitor.antd.nist.gov/' },
    ],
  },
  ipv6: {
    id: 'ipv6',
    label: 'IPv6 Adoption',
    dot: '#7b9dff',
    placeholder: 'Filter by country name or ISO code...',
    explainer:
      'Share of globally routed prefixes using IPv6 versus IPv4 by country. Adoption varies sharply by regional carrier policy and IPv4 address scarcity.',
    howItWorks: [
      'This view measures routing-table IPv6 share: the percentage of distinct globally announced BGP prefixes in each country that are IPv6 rather than IPv4. Because a single /32 IPv6 allocation can serve millions of end users, prefix share differs from end-user traffic share measured by Google or APNIC.',
      'Comparing prefix share across countries highlights where networks actively partition and route native IPv6 address space versus regions still relying heavily on legacy IPv4 blocks and carrier-grade NAT.',
    ],
    sources: ['RIPE RIS', 'RouteViews', 'DB-IP'],
    references: [
      { label: 'RFC 8200: IPv6 Specification', href: 'https://datatracker.ietf.org/doc/html/rfc8200' },
      { label: 'APNIC Labs IPv6 Measurements', href: 'https://stats.labs.apnic.net/ipv6' },
      { label: 'Google IPv6 Statistics', href: 'https://www.google.com/intl/en/ipv6/statistics.html' },
    ],
  },
  backbone: {
    id: 'backbone',
    label: 'Internet Backbone',
    dot: '#58ccf5',
    placeholder: 'Filter hubs by city, country, or region...',
    explainer:
      'Regional peering exchange capacity, colocation facilities, and submarine fiber cable landings carrying intercontinental internet traffic.',
    cta: {
      title: 'Open map.kmcd.dev',
      href: 'https://map.kmcd.dev/',
    },
    howItWorks: [
      'Most internet traffic never touches a satellite. Intercontinental packets travel through undersea optical fiber cables landing at coastal stations and meet inside dense metropolitan Internet Exchange Points (IXPs) like Frankfurt, Ashburn, Amsterdam, and Singapore.',
      'Regional and metro figures aggregate public exchange port capacity, member counts, and colocation facilities from PeeringDB alongside submarine cable landing data curated for map.kmcd.dev.',
    ],
    sources: ['PeeringDB', 'TeleGeography', 'map.kmcd.dev'],
    references: [
      { label: 'PeeringDB (Global IXPs & Facilities)', href: 'https://www.peeringdb.com/' },
      { label: 'TeleGeography Submarine Cable Map', href: 'https://www.submarinecablemap.com/' },
    ],
  },
};

function renderEmpty(text) {
  return el('p', 'snap-empty', text);
}

function buildSearchIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'snap-search-icon');
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('cx', '11');
  c.setAttribute('cy', '11');
  c.setAttribute('r', '7');
  const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  l.setAttribute('x1', '16.5');
  l.setAttribute('y1', '16.5');
  l.setAttribute('x2', '21');
  l.setAttribute('y2', '21');
  svg.append(c, l);
  return svg;
}

function buildChevronIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'snap-expand-chevron');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  p.setAttribute('points', '4 6 8 10 12 6');
  svg.append(p);
  return svg;
}

function buildToolbar({ placeholder, filters = [], sorts = [], initialFilter = 'all', initialSort = null, onChange }) {
  const toolbar = el('div', 'tel-toolbar');
  const left = el('div', 'tel-toolbar-left');

  const searchWrap = el('div', 'snap-search-wrap');
  const input = el('input', 'snap-search');
  input.type = 'search';
  input.placeholder = placeholder || 'Filter...';
  input.setAttribute('aria-label', placeholder || 'Filter rows');
  searchWrap.append(buildSearchIcon(), input);
  left.append(searchWrap);

  let activeFilter = initialFilter;
  let activeSort = initialSort;
  const filterBtns = new Map();
  const sortBtns = new Map();

  if (filters.length > 0) {
    const group = el('div', 'tel-chip-group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Filter category');
    for (const f of filters) {
      const btn = el('button', 'tel-chip');
      btn.type = 'button';
      btn.append(el('span', '', f.label));
      if (typeof f.count === 'number') {
        btn.append(el('span', 'tel-chip-count mono', String(f.count)));
      }
      btn.classList.toggle('is-active', f.id === activeFilter);
      btn.setAttribute('aria-pressed', f.id === activeFilter ? 'true' : 'false');
      btn.addEventListener('click', () => {
        activeFilter = f.id;
        for (const [id, b] of filterBtns.entries()) {
          const on = id === activeFilter;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        emit();
      });
      filterBtns.set(f.id, btn);
      group.append(btn);
    }
    left.append(group);
  }

  const right = el('div', 'tel-toolbar-right');
  if (sorts.length > 0) {
    const sortGroup = el('div', 'tel-seg-control');
    sortGroup.setAttribute('role', 'group');
    sortGroup.setAttribute('aria-label', 'Sort order');
    for (const s of sorts) {
      const btn = el('button', 'tel-seg-btn');
      btn.type = 'button';
      btn.textContent = s.label;
      btn.classList.toggle('is-active', s.id === activeSort);
      btn.setAttribute('aria-pressed', s.id === activeSort ? 'true' : 'false');
      btn.addEventListener('click', () => {
        activeSort = s.id;
        for (const [id, b] of sortBtns.entries()) {
          const on = id === activeSort;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        emit();
      });
      sortBtns.set(s.id, btn);
      sortGroup.append(btn);
    }
    right.append(sortGroup);
  }

  const countEl = el('span', 'snap-count mono');
  right.append(countEl);
  toolbar.append(left, right);

  function emit() {
    onChange({
      query: String(input.value || '').trim().toLowerCase(),
      rawQuery: String(input.value || '').trim(),
      filter: activeFilter,
      sort: activeSort,
      countEl,
    });
  }

  input.addEventListener('input', emit);

  return {
    node: toolbar,
    input,
    countEl,
    emit,
    setQuery(val) {
      input.value = val;
      emit();
    },
  };
}

function isRecentAlert(a, refMs) {
  if (typeof a.live === 'boolean') return a.live;
  const ts = parseTimestampMs(a.timestamp);
  const v4 = Number(a.impactedIpv4Ips || 0);
  const v6 = Number(a.impactedIpv6Prefixes || 0);
  if (v4 <= 0 && v6 <= 0) return false;
  if (!ts || Number.isNaN(ts)) return false;
  return refMs - ts <= 30 * 60_000;
}

function formatAlertImpact(a) {
  const v4 = Number(a.impactedIpv4Ips || 0);
  const v6 = Number(a.impactedIpv6Prefixes || 0);
  const parts = [];
  if (v4 > 0) parts.push(`${fmtShort(v4)} IPv4 IPs`);
  if (v6 > 0) parts.push(`${fmtShort(v6)} IPv6 prefixes`);
  if (parts.length === 0) {
    const ev = Number(a.eventsCount || 0);
    parts.push(ev > 0 ? `${fmtShort(ev)} events` : '--');
  }
  const pct = Math.round(Number(a.percentageIncrease || 0));
  return pct > 0 ? `${parts.join(' · ')} (+${pct}%)` : parts.join(' · ');
}

function extractSeizureRdapBadge(s) {
  for (const ev of Array.isArray(s.evidence) ? s.evidence : []) {
    if (typeof ev === 'string' && ev.startsWith('RDAP ')) {
      const idx = ev.indexOf(': ');
      if (idx > 0) {
        const val = ev.slice(idx + 2).trim();
        if (val.length > 0 && val.length <= 32) return val;
      }
    }
  }
  return '';
}

function shortAgencyName(s) {
  const org = String(s.agencyOrg || '').trim();
  if (org && org.length <= 18) return org;
  const name = String(s.agencyName || '').trim();
  const paren = name.match(/\(([A-Z0-9-]{2,10})\)/);
  if (paren) return paren[1];
  return name || `AS${s.agencyAsn}`;
}

function countSeizedAsns(seizures) {
  const asns = new Set();
  for (const s of seizures) {
    for (const victim of Array.isArray(s.seizedAsns) ? s.seizedAsns : []) {
      if (victim.asn) asns.add(victim.asn);
    }
  }
  return asns.size > 0 ? asns.size : seizures.length;
}

/* ============================================================================
   1. ALERTS & OUTAGES (/alerts/)
   ============================================================================ */
function renderDisruptionsAndAlerts(data, page) {
  const outages = Array.isArray(data.disruptions) ? data.disruptions : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const refMs = parseTimestampMs(data.generatedAt) || Date.now();
  const ongoingOutages = outages.filter((o) => o.ongoing).length;
  const recentAlerts = alerts.filter((a) => isRecentAlert(a, refMs)).length;
  const impactedV4 = alerts.reduce((acc, a) => acc + Number(a.impactedIpv4Ips || 0), 0);

  const summary = [
    { value: String(ongoingOutages), label: 'Ongoing Outages', tone: ongoingOutages > 0 ? 'red' : '' },
    { value: String(recentAlerts), label: 'Recent BGP Alerts', tone: recentAlerts > 0 ? 'amber' : '' },
    { value: fmtShort(alerts.length), label: 'Alerts (Past 24h)' },
    { value: impactedV4 > 0 ? fmtShort(impactedV4) : '--', label: 'Impacted IPv4 IPs' },
  ];

  const totalCount = outages.length + alerts.length;
  if (totalCount === 0) {
    return {
      summary,
      body: renderEmpty('No active disruptions or recent BGP routing alerts in this snapshot.'),
    };
  }

  const classCounts = new Map();
  for (const a of alerts) {
    const key = formatAlertClass(a.classification).key;
    classCounts.set(key, (classCounts.get(key) || 0) + 1);
  }

  const filters = [
    { id: 'all', label: 'All', count: totalCount },
    ...(outages.length ? [{ id: 'verified', label: 'Outages', count: outages.length }] : []),
    ...(classCounts.get('hijack') ? [{ id: 'hijack', label: 'Hijacks', count: classCounts.get('hijack') }] : []),
    ...(classCounts.get('leak') ? [{ id: 'leak', label: 'Route Leaks', count: classCounts.get('leak') }] : []),
    ...(classCounts.get('outage') ? [{ id: 'outage', label: 'Prefix Drops', count: classCounts.get('outage') }] : []),
    ...(classCounts.get('flap') ? [{ id: 'flap', label: 'Flaps', count: classCounts.get('flap') }] : []),
  ];

  const container = el('div', 'tel-stack');
  if (alerts.length > 0 || outages.length > 0) {
    container.append(buildAlertsTimelineVisual(alerts, outages, refMs));
  }
  const resultsHost = el('div', 'tel-stack');

  const tb = buildToolbar({
    placeholder: page.placeholder,
    filters,
    initialFilter: 'all',
    onChange({ query: q, rawQuery, filter, countEl }) {
      const showOutages = filter === 'all' || filter === 'verified';
      const showAlerts = filter !== 'verified';

      const filteredOutages = showOutages
        ? outages.filter((item) => {
            if (!q) return true;
            return [
              item.scope,
              item.asName,
              item.outageCause,
              item.description,
              item.country,
              countryName(item.country),
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(q);
          })
        : [];

      const filteredAlerts = showAlerts
        ? alerts.filter((a) => {
            const badge = formatAlertClass(a.classification);
            if (filter !== 'all' && badge.key !== filter) return false;
            if (!q) return true;
            return [
              badge.label,
              a.asName,
              a.asn ? `AS${a.asn}` : '',
              a.organization,
              a.country,
              countryName(a.country),
              a.location?.city,
              countryName(a.location?.country),
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(q);
          })
        : [];

      const matched = filteredOutages.length + filteredAlerts.length;
      countEl.textContent =
        q || filter !== 'all'
          ? `${matched.toLocaleString('en-US')} / ${totalCount.toLocaleString('en-US')}`
          : `${totalCount.toLocaleString('en-US')} events`;

      if (matched === 0) {
        resultsHost.replaceChildren(
          renderEmpty(rawQuery ? `No alerts matching "${rawQuery}".` : 'No alerts in this category.'),
        );
        return;
      }

      const frag = document.createDocumentFragment();

      if (filteredOutages.length > 0) {
        const block = el('section', 'tel-section');
        const head = el('div', 'tel-section-head');
        const headLeft = el('div', 'tel-section-title-group');
        headLeft.append(
          el('h2', 'tel-section-title', 'Verified Outages'),
          el('span', 'snap-pill is-red mono', String(filteredOutages.length)),
        );
        head.append(headLeft, el('span', 'tel-section-sub', 'Cloudflare Radar annotations and traffic anomalies'));
        block.append(head);

        const list = el('div', 'snap-card-list');
        for (const item of filteredOutages) {
          const card = el('article', 'snap-event-card');
          const cHead = el('div', 'snap-event-head');
          const title = el('h3', 'snap-event-title', item.scope || item.asName || 'Internet Outage');
          const badges = el('div', 'snap-badges');
          badges.append(
            item.ongoing
              ? el('span', 'snap-pill is-red', 'Ongoing')
              : el('span', 'snap-pill is-muted', 'Resolved'),
          );
          if (item.outageCause) {
            badges.append(el('span', 'snap-pill is-amber', formatOutageCause(item.outageCause)));
          }
          cHead.append(title, badges);
          card.append(cHead);

          if (item.description) {
            card.append(el('p', 'snap-event-desc', item.description));
          }

          const meta = el('div', 'snap-event-meta mono');
          const parts = [];
          if (item.asName) parts.push(item.asName);
          if (item.startDate) {
            parts.push(
              item.ongoing
                ? `Active ${fmtDuration(item.startDate)}`
                : `Started ${fmtRelativeTime(item.startDate)}`,
            );
          }
          if (parts.length) meta.append(el('span', '', parts.join(' · ')));
          if (item.linkedUrl) {
            const link = el('a', 'snap-ext-link', 'Cloudflare Radar ↗');
            link.href = item.linkedUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            meta.append(link);
          }
          card.append(meta);
          list.append(card);
        }
        block.append(list);
        frag.append(block);
      }

      if (filteredAlerts.length > 0) {
        const block = el('section', 'tel-section');
        const head = el('div', 'tel-section-head');
        const headLeft = el('div', 'tel-section-title-group');
        headLeft.append(
          el('h2', 'tel-section-title', 'Automated BGP Alerts'),
          el('span', 'snap-pill is-amber mono', String(filteredAlerts.length)),
        );
        head.append(headLeft, el('span', 'tel-section-sub', 'Detected from RIPE RIS Live and RouteViews over the past 24 hours'));
        block.append(head);

        const wrap = el('div', 'tel-table-card');
        const tableWrap = el('div', 'snap-table-wrap');
        const table = el('table', 'snap-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Type', ''],
          ['Target Network', ''],
          ['Location', ''],
          ['Estimated Impact', 'is-num'],
          ['Detected', 'is-num'],
        ]) {
          hr.append(el('th', cls, label));
        }
        thead.append(hr);
        table.append(thead);

        const tbody = el('tbody');
        for (const a of filteredAlerts) {
          const tr = el('tr');
          const badge = formatAlertClass(a.classification);
          const tdType = el('td', 'snap-nowrap');
          const typeWrap = el('div', 'snap-badges');
          typeWrap.append(el('span', `snap-pill ${badge.cls}`, badge.label));
          if (isRecentAlert(a, refMs)) {
            typeWrap.append(el('span', 'snap-pill is-red', 'Recent'));
          }
          tdType.append(typeWrap);

          const locParts = [];
          if (a.location?.city) locParts.push(a.location.city);
          const countryCode = a.country || a.location?.country;
          if (countryCode) locParts.push(countryName(countryCode));

          const tdTarget = el('td');
          const primaryLine = el('div', 'snap-cell-primary');
          const mainName = a.asName || a.organization || locParts.join(', ') || 'Global';
          primaryLine.append(el('span', '', mainName));
          if (a.asn) {
            primaryLine.append(el('span', 'snap-sub-inline mono', `AS${a.asn}`));
          }
          tdTarget.append(primaryLine);

          tr.append(
            tdType,
            tdTarget,
            el('td', 'snap-muted', locParts.join(', ') || '--'),
            el('td', 'is-num mono', formatAlertImpact(a)),
            el('td', 'is-num mono snap-muted', fmtRelativeTime(a.timestamp) || '--'),
          );
          tbody.append(tr);
        }
        table.append(tbody);
        tableWrap.append(table);
        wrap.append(tableWrap);
        block.append(wrap);
        frag.append(block);
      }

      resultsHost.replaceChildren(frag);
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return { summary, body: container };
}

/* ============================================================================
   2. LAW ENFORCEMENT SEIZURES (/seizures/)
   ============================================================================ */
function renderSeizures(data, page) {
  const seizures = Array.isArray(data.seizures) ? data.seizures : [];
  const dnsObj = data.dnsSeizures && typeof data.dnsSeizures === 'object' ? data.dnsSeizures : {};
  const dnsAgencies = Array.isArray(dnsObj.agencies) ? dnsObj.agencies : [];
  const dnsDomains = Array.isArray(dnsObj.domains) ? dnsObj.domains : [];
  const totalDnsDomains = dnsAgencies.reduce((acc, a) => acc + Number(a.domainCount || 0), 0);
  const zonesScanned = Number(dnsObj.zonesScanned || 0);

  const seizedAsnCount = countSeizedAsns(seizures);
  const totalPrefixes = seizures.reduce((acc, s) => acc + Number(s.prefixCount || 0), 0);
  const totalIpv4Ips = seizures.reduce((acc, s) => acc + Number(s.ipv4Ips || 0), 0);

  // Build normalized BGP network rows + aggregate country counts across all seized blocks
  const networkRows = [];
  const countryBlockCounts = new Map();

  for (const s of seizures) {
    const agencyShort = shortAgencyName(s);
    const agencyFull = s.agencyName || s.agencyOrg || `AS${s.agencyAsn}`;
    const rdapTag = extractSeizureRdapBadge(s);
    const rdapUrl = Array.isArray(s.rdapUrls) && s.rdapUrls[0] ? s.rdapUrls[0] : '';
    const seizedAsns = Array.isArray(s.seizedAsns) ? s.seizedAsns : [];

    const detailedPrefixes = Array.isArray(s.prefixes) ? s.prefixes : [];
    const normalizedPrefixes =
      detailedPrefixes.length > 0
        ? detailedPrefixes.map((p) => ({
            cidr: p.cidr,
            country: String(p.country || '').trim().toUpperCase(),
            city: String(p.city || '').trim(),
            formerAsn: Number(p.formerAsn || 0),
            seizedAtTs: Number(p.seizedAtTs || s.seizedAtTs || 0),
          }))
        : Array.isArray(s.samplePrefixes)
          ? s.samplePrefixes.map((cidr) => ({
              cidr,
              country: '',
              city: '',
              formerAsn: 0,
              seizedAtTs: Number(s.seizedAtTs || 0),
            }))
          : [];

    for (const p of normalizedPrefixes) {
      if (p.country) {
        countryBlockCounts.set(p.country, (countryBlockCounts.get(p.country) || 0) + 1);
      }
    }

    const prefixesByAsn = new Map();
    for (const p of normalizedPrefixes) {
      const list = prefixesByAsn.get(p.formerAsn);
      if (list) list.push(p);
      else prefixesByAsn.set(p.formerAsn, [p]);
    }

    const attributedAsns = new Set();
    let attributedIpv4Ips = 0;

    for (const v of seizedAsns) {
      attributedAsns.add(v.asn);
      const vIps = Number(v.ipv4Ips || 0);
      attributedIpv4Ips += vIps;
      const seizedBlocks = Number(v.prefixCount || 0);
      const totalBlocks = Number(v.totalPrefixes || 0);
      const pct =
        typeof v.seizedPct === 'number' && Number.isFinite(v.seizedPct)
          ? Math.max(0, Math.min(100, v.seizedPct))
          : totalBlocks > 0
            ? Math.max(0, Math.min(100, (seizedBlocks / totalBlocks) * 100))
            : null;
      const rowPrefixes = prefixesByAsn.get(v.asn) || [];
      const rowCountries = new Map();
      for (const p of rowPrefixes) {
        if (p.country) rowCountries.set(p.country, (rowCountries.get(p.country) || 0) + 1);
      }
      networkRows.push({
        key: `${s.agencyAsn}:${v.asn}`,
        asn: v.asn,
        name: v.name || `AS${v.asn}`,
        seizedBlocks,
        totalBlocks,
        ipv4Ips: vIps,
        seizedPct: pct,
        seizedAtTs: Number(v.seizedAtTs || s.seizedAtTs || 0),
        agencyAsn: s.agencyAsn,
        agencyShort,
        agencyFull,
        agencyCountry: s.agencyCountry || '',
        rdapTag,
        rdapUrl,
        prefixes: rowPrefixes,
        countries: Array.from(rowCountries.entries()).sort((a, b) => b[1] - a[1]),
        isUnattributed: false,
      });
    }

    if (seizedAsns.length === 0) {
      networkRows.push({
        key: `${s.agencyAsn}:agency`,
        asn: s.agencyAsn,
        name: agencyFull,
        seizedBlocks: Number(s.prefixCount || normalizedPrefixes.length),
        totalBlocks: 0,
        ipv4Ips: Number(s.ipv4Ips || 0),
        seizedPct: null,
        seizedAtTs: Number(s.seizedAtTs || 0),
        agencyAsn: s.agencyAsn,
        agencyShort,
        agencyFull,
        agencyCountry: s.agencyCountry || '',
        rdapTag,
        rdapUrl,
        prefixes: normalizedPrefixes,
        countries: [],
        isUnattributed: false,
      });
    } else {
      const unassigned = normalizedPrefixes.filter((p) => !attributedAsns.has(p.formerAsn));
      if (unassigned.length > 0) {
        networkRows.push({
          key: `${s.agencyAsn}:unattributed`,
          asn: 0,
          name: 'Unattributed Blocks',
          seizedBlocks: unassigned.length,
          totalBlocks: 0,
          ipv4Ips: Math.max(0, Number(s.ipv4Ips || 0) - attributedIpv4Ips),
          seizedPct: null,
          seizedAtTs: Number(s.seizedAtTs || 0),
          agencyAsn: s.agencyAsn,
          agencyShort,
          agencyFull,
          agencyCountry: s.agencyCountry || '',
          rdapTag,
          rdapUrl,
          prefixes: unassigned,
          countries: [],
          isUnattributed: true,
        });
      }
    }
  }

  networkRows.sort(
    (a, b) =>
      Number(a.isUnattributed) - Number(b.isUnattributed) ||
      b.seizedBlocks - a.seizedBlocks ||
      b.ipv4Ips - a.ipv4Ips,
  );

  // Fallback country count from seizure.countries if detailed prefixes were omitted
  const uniqueCountries = new Set(countryBlockCounts.keys());
  for (const s of seizures) {
    for (const cc of Array.isArray(s.countries) ? s.countries : []) {
      const clean = String(cc || '').trim().toUpperCase();
      if (clean) uniqueCountries.add(clean);
    }
  }

  const rankedDnsDomains = [...dnsDomains]
    .filter((d) => Number(d.trafficRank || 0) > 0)
    .sort((a, b) => Number(a.trafficRank) - Number(b.trafficRank));

  const datedDnsDomains = [...dnsDomains]
    .filter((d) => Number(d.rdapUpdatedTs || 0) > 0)
    .sort(
      (a, b) =>
        Number(b.rdapUpdatedTs || 0) - Number(a.rdapUpdatedTs || 0) ||
        a.domain.localeCompare(b.domain),
    );
  const recentDnsDomains =
    datedDnsDomains.length > 0
      ? datedDnsDomains
      : [...dnsDomains]
          .filter((d) => Number(d.firstSeenTs || 0) > 0)
          .sort(
            (a, b) =>
              Number(b.firstSeenTs || 0) - Number(a.firstSeenTs || 0) ||
              a.domain.localeCompare(b.domain),
          );

  const summary = [
    { value: fmtShort(seizedAsnCount), label: 'Seized ASNs', tone: 'amber' },
    { value: fmtShort(totalPrefixes), label: 'BGP IP Blocks', tone: 'amber' },
    { value: fmtShort(totalIpv4Ips), label: 'IPv4 Space' },
    { value: fmtShort(uniqueCountries.size), label: 'Former Countries' },
    ...(totalDnsDomains > 0
      ? [
          {
            value: fmtShort(totalDnsDomains),
            label: 'Seized Domains',
            sub: zonesScanned > 0 ? `${zonesScanned} CZDS zones` : 'ICANN CZDS',
            tone: 'cyan',
          },
        ]
      : []),
  ];

  if (!seizures.length && !dnsAgencies.length) {
    return {
      summary,
      body: renderEmpty('No active law enforcement BGP or DNS seizures in this snapshot.'),
    };
  }

  const expandedKeys = new Set();

  const container = el('div', 'tel-stack');
  container.append(
    buildSeizuresVisual({
      seizedAsns: seizedAsnCount,
      ipBlocks: totalPrefixes,
      ipv4Ips: totalIpv4Ips,
      dnsDomains: totalDnsDomains,
      zonesScanned,
      dnsAgenciesCount: dnsAgencies.length,
      bgpAgenciesCount: seizures.length,
    }),
  );
  const resultsHost = el('div', 'tel-stack');

  const filters = [
    { id: 'all', label: 'All Seizures' },
    ...(dnsAgencies.length ? [{ id: 'dns', label: 'DNS Domains', count: totalDnsDomains }] : []),
    ...(networkRows.length ? [{ id: 'bgp', label: 'IP Space', count: totalPrefixes }] : []),
  ];

  function prefixMatches(p, q) {
    if (!q) return true;
    return [p.cidr, p.country, p.country ? countryName(p.country) : '', p.city]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q);
  }

  function networkMetaMatches(n, q) {
    if (!q) return true;
    return [
      n.asn ? `AS${n.asn}` : '',
      n.name,
      n.isUnattributed ? 'unattributed unknown' : '',
      `AS${n.agencyAsn}`,
      n.agencyShort,
      n.agencyFull,
      n.agencyCountry,
      countryName(n.agencyCountry),
      n.rdapTag,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q);
  }

  function buildPrefixDetailRow(n, visiblePrefixes, q) {
    const detailTr = el('tr', 'snap-detail-row');
    detailTr.id = `seizure-blocks-${n.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const td = el('td', 'snap-detail-cell');
    td.colSpan = 7;

    const panel = el('div', 'snap-detail-panel');
    const bar = el('div', 'snap-detail-bar');
    const countLabel =
      q && visiblePrefixes.length !== n.prefixes.length
        ? `${visiblePrefixes.length.toLocaleString('en-US')} matching of ${n.prefixes.length.toLocaleString('en-US')} seized IP blocks`
        : `${visiblePrefixes.length.toLocaleString('en-US')} seized IP ${visiblePrefixes.length === 1 ? 'block' : 'blocks'}`;
    bar.append(el('span', 'snap-detail-title mono', countLabel));

    const rowCountryCounts = new Map();
    for (const p of visiblePrefixes) {
      if (p.country) rowCountryCounts.set(p.country, (rowCountryCounts.get(p.country) || 0) + 1);
    }
    if (rowCountryCounts.size > 0) {
      const topC = Array.from(rowCountryCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([code, cnt]) => `${code} ${cnt}`)
        .join(' · ');
      const extra = rowCountryCounts.size > 6 ? ` · +${rowCountryCounts.size - 6} more` : '';
      bar.append(el('span', 'snap-detail-meta mono', `${topC}${extra}`));
    }
    panel.append(bar);

    if (visiblePrefixes.length === 0) {
      panel.append(el('p', 'snap-detail-empty', 'No individual IP blocks recorded in this snapshot.'));
    } else {
      const innerScroll = el('div', 'snap-detail-scroll');
      const innerTable = el('table', 'snap-table snap-detail-table');
      const innerThead = el('thead');
      const innerHr = el('tr');
      for (const [label, cls] of [
        ['IP Block', ''],
        ['Origin Country', ''],
        ['City', ''],
        ['Seized', 'is-num'],
      ]) {
        innerHr.append(el('th', cls, label));
      }
      innerThead.append(innerHr);
      innerTable.append(innerThead);

      const innerTbody = el('tbody');
      for (const p of visiblePrefixes) {
        const ptr = el('tr');
        const countryLabel = p.country ? `${countryName(p.country)} (${p.country})` : 'Unknown';
        ptr.append(
          el('td', 'snap-cell-primary mono', p.cidr),
          el('td', '', countryLabel),
          el('td', 'snap-muted', p.city || '--'),
          el('td', 'is-num mono snap-muted', formatSeizureDate(p.seizedAtTs)),
        );
        innerTbody.append(ptr);
      }
      innerTable.append(innerTbody);
      innerScroll.append(innerTable);
      panel.append(innerScroll);
    }

    td.append(panel);
    detailTr.append(td);
    return detailTr;
  }

  const tb = buildToolbar({
    placeholder: page.placeholder,
    filters,
    initialFilter: 'all',
    onChange({ query: q, rawQuery, filter, countEl }) {
      const showBgp = filter === 'all' || filter === 'bgp';
      const showDns = filter === 'all' || filter === 'dns';

      const frag = document.createDocumentFragment();
      let matchedSections = 0;
      let bgpSectionNode = null;
      let dnsSectionNode = null;

      // ---- SECTION 1 (PROMINENT TOP HIGHLIGHT): TOP SEIZED DOMAINS + MOST RECENTLY SEIZED ----
      if (showDns && (rankedDnsDomains.length > 0 || recentDnsDomains.length > 0)) {
        const domainMatches = (d) =>
          [d.domain, d.agency, d.tld, d.nameserver].filter(Boolean).join(' ').toLowerCase().includes(q);
        const visibleTop = q ? rankedDnsDomains.filter(domainMatches) : rankedDnsDomains;
        const visibleRecent = q ? recentDnsDomains.filter(domainMatches) : recentDnsDomains;

        if (visibleTop.length > 0 || visibleRecent.length > 0) {
          matchedSections++;
          const highlightsGrid = el(
            'div',
            visibleTop.length > 0 && visibleRecent.length > 0
              ? 'seizure-highlights-grid'
              : 'seizure-highlights-grid is-single',
          );

          if (visibleTop.length > 0) {
            const topSec = el('section', 'tel-section');
            const topHead = el('div', 'tel-section-head');
            const topHeadLeft = el('div', 'tel-section-title-group');
            topHeadLeft.append(el('h2', 'tel-section-title', 'Top Seized Domains'));
            const hiddenTotal = Math.max(0, totalDnsDomains - rankedDnsDomains.length);
            const topSub =
              hiddenTotal > 0
                ? `Ranked by web traffic · ${hiddenTotal.toLocaleString('en-US')} lower-traffic domains omitted`
                : 'Ranked by web traffic';
            topHead.append(topHeadLeft, el('span', 'tel-section-sub', topSub));
            topSec.append(topHead);

            const card = el('div', 'tel-table-card seizure-top-card');
            const tableWrap = el('div', 'snap-table-wrap');
            const table = el('table', 'snap-table');
            const thead = el('thead');
            const hr = el('tr');
            for (const [label, cls] of [
              ['Rank', ''],
              ['Domain', ''],
              ['Seizing Agency', ''],
              ['Sinkhole Nameserver', ''],
              ['Updated', 'is-num'],
            ]) {
              hr.append(el('th', cls, label));
            }
            thead.append(hr);
            table.append(thead);

            const tbody = el('tbody');
            for (const dom of visibleTop.slice(0, 12)) {
              const tr = el('tr');
              const tdRank = el('td', 'snap-nowrap');
              const rankBadge = el('span', 'snap-domain-rank mono', formatTrafficRank(dom.trafficRank));
              rankBadge.title = `Tranco rank #${Number(dom.trafficRank).toLocaleString('en-US')}`;
              tdRank.append(rankBadge);

              tr.append(
                tdRank,
                el('td', 'snap-cell-primary mono', dom.domain),
                el('td', 'snap-nowrap', dom.agency || '--'),
                el('td', 'mono snap-muted', dom.nameserver || '--'),
                el(
                  'td',
                  'is-num mono snap-muted',
                  Number(dom.rdapUpdatedTs || 0) > 0 ? formatSeizureDate(dom.rdapUpdatedTs) : '--',
                ),
              );
              tbody.append(tr);
            }
            table.append(tbody);
            tableWrap.append(table);
            card.append(tableWrap);
            topSec.append(card);
            highlightsGrid.append(topSec);
          }

          if (visibleRecent.length > 0) {
            const recSec = el('section', 'tel-section');
            const recHead = el('div', 'tel-section-head');
            const recHeadLeft = el('div', 'tel-section-title-group');
            recHeadLeft.append(el('h2', 'tel-section-title', 'Most Recently Seized'));
            recHead.append(
              recHeadLeft,
              el('span', 'tel-section-sub', 'Ordered by latest registry update date'),
            );
            recSec.append(recHead);

            const card = el('div', 'tel-table-card');
            const tableWrap = el('div', 'snap-table-wrap');
            const table = el('table', 'snap-table');
            const thead = el('thead');
            const hr = el('tr');
            for (const [label, cls] of [
              ['Domain', ''],
              ['Seizing Agency', ''],
              ['Sinkhole Nameserver', ''],
              ['Updated', 'is-num'],
            ]) {
              hr.append(el('th', cls, label));
            }
            thead.append(hr);
            table.append(thead);

            const tbody = el('tbody');
            for (const dom of visibleRecent.slice(0, 12)) {
              const tr = el('tr');
              const tdDom = el('td');
              const domLine = el('div', 'snap-domain-main');
              domLine.append(el('span', 'snap-cell-primary mono', dom.domain));
              const rankLabel = formatTrafficRank(dom.trafficRank);
              if (rankLabel) {
                const rankBadge = el('span', 'snap-domain-rank mono', rankLabel);
                rankBadge.title = `Tranco rank #${Number(dom.trafficRank).toLocaleString('en-US')}`;
                domLine.append(rankBadge);
              }
              tdDom.append(domLine);

              const ts = Number(dom.rdapUpdatedTs || 0) || Number(dom.firstSeenTs || 0);
              tr.append(
                tdDom,
                el('td', 'snap-nowrap', dom.agency || '--'),
                el('td', 'mono snap-muted', dom.nameserver || '--'),
                el('td', 'is-num mono snap-accent-amber', formatSeizureDate(ts)),
              );
              tbody.append(tr);
            }
            table.append(tbody);
            tableWrap.append(table);
            card.append(tableWrap);
            recSec.append(card);
            highlightsGrid.append(recSec);
          }

          frag.append(highlightsGrid);
        }
      }

      // ---- SECTION 2: BGP IP SPACE SEIZURES ----
      let matchedBgpBlocks = 0;
      if (showBgp && networkRows.length > 0) {
        const entries = [];
        for (const n of networkRows) {
          if (!q) {
            entries.push({ net: n, visiblePrefixes: n.prefixes, autoExpand: false });
            matchedBgpBlocks += n.seizedBlocks;
            continue;
          }
          const matchingPrefixes = n.prefixes.filter((p) => prefixMatches(p, q));
          const metaHit = networkMetaMatches(n, q);
          if (metaHit || matchingPrefixes.length > 0) {
            const vis = matchingPrefixes.length > 0 && !metaHit ? matchingPrefixes : n.prefixes;
            entries.push({
              net: n,
              visiblePrefixes: vis,
              autoExpand: matchingPrefixes.length > 0 && !metaHit,
            });
            matchedBgpBlocks += vis.length || n.seizedBlocks;
          }
        }

        if (entries.length > 0) {
          matchedSections++;
          const bgpSec = el('section', 'tel-section');
          const head = el('div', 'tel-section-head');
          const headLeft = el('div', 'tel-section-title-group');
          headLeft.append(
            el('h2', 'tel-section-title', 'IP Space Seizures'),
            el('span', 'snap-pill is-amber mono', `${entries.length} ${entries.length === 1 ? 'network' : 'networks'}`),
          );
          head.append(
            headLeft,
            el('span', 'tel-section-sub', 'Prefixes re-announced by law enforcement ASNs and confirmed via RIR RDAP'),
          );
          bgpSec.append(head);

          const card = el('div', 'tel-table-card');
          const tableWrap = el('div', 'snap-table-wrap');
          const table = el('table', 'snap-table snap-seizure-table');
          const thead = el('thead');
          const hr = el('tr');
          for (const [label, cls] of [
            ['Affected Network', ''],
            ['Share Seized', ''],
            ['IPv4 Space', 'is-num'],
            ['Countries', ''],
            ['Seized', 'is-num'],
            ['Agency', ''],
            ['', 'is-action'],
          ]) {
            hr.append(el('th', cls, label));
          }
          thead.append(hr);
          table.append(thead);

          const tbody = el('tbody');
          for (const entry of entries) {
            const n = entry.net;
            const tr = el('tr', 'snap-expandable-row');
            const detailId = `seizure-blocks-${n.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
            const isInitiallyOpen = entry.autoExpand || expandedKeys.has(n.key);

            const tdNet = el('td');
            const asnTag = n.asn ? `AS${n.asn}` : '';
            const hasName = n.name && n.name !== asnTag;
            const line1 = el('div', 'snap-cell-primary');
            line1.append(el('span', '', hasName ? n.name : asnTag));
            if (hasName && asnTag) line1.append(el('span', 'snap-sub-inline mono', asnTag));
            tdNet.append(line1);
            if (n.isUnattributed) {
              tdNet.append(el('div', 'snap-sub-line mono', 'Former ASN unknown'));
            } else if (n.rdapTag) {
              tdNet.append(el('div', 'snap-sub-line mono', n.rdapTag));
            }

            const tdShare = el('td', 'snap-nowrap');
            const shareWrap = el('div', 'seizure-share-cell');
            const pctVal = n.seizedPct !== null ? Math.max(0, Math.min(100, n.seizedPct)) : null;
            const pctStr = pctVal !== null ? `${pctVal >= 99.5 ? '100' : Math.round(pctVal)}%` : '';
            const countStr =
              n.totalBlocks > 0
                ? `${fmtShort(n.seizedBlocks)} / ${fmtShort(n.totalBlocks)}`
                : `${fmtShort(n.seizedBlocks)} ${n.seizedBlocks === 1 ? 'block' : 'blocks'}`;

            const shareNums = el('div', 'seizure-share-nums mono');
            shareNums.append(el('span', 'snap-accent-amber', countStr));
            if (pctStr) shareNums.append(el('span', 'seizure-share-pct', pctStr));
            shareWrap.append(shareNums);

            if (pctVal !== null) {
              const track = el('div', 'seizure-meter-track');
              const fill = el('div', 'seizure-meter-fill is-amber');
              fill.style.width = `${Math.max(3, pctVal).toFixed(1)}%`;
              track.append(fill);
              shareWrap.append(track);
            }
            tdShare.append(shareWrap);

            const tdCountries = el('td', 'snap-nowrap');
            if (n.countries.length > 0) {
              const codes = n.countries.slice(0, 3).map(([code]) => code).join(', ');
              const extra = n.countries.length > 3 ? ` +${n.countries.length - 3}` : '';
              tdCountries.append(el('span', 'mono snap-muted', `${codes}${extra}`));
            } else {
              tdCountries.append(el('span', 'mono snap-muted', '--'));
            }

            const tdAgency = el('td', 'snap-nowrap');
            const agencyLine = el('div', 'snap-agency-inline');
            agencyLine.append(el('span', 'snap-cell-primary', n.agencyShort));
            if (n.agencyCountry) {
              agencyLine.append(el('span', 'snap-sub-inline mono', n.agencyCountry));
            }
            if (n.rdapUrl) {
              const link = el('a', 'snap-ext-link snap-sub-inline', 'RDAP ↗');
              link.href = n.rdapUrl;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              link.addEventListener('click', (e) => e.stopPropagation());
              agencyLine.append(link);
            }
            tdAgency.append(agencyLine);

            const tdAction = el('td', 'is-action');
            const toggleBtn = el('button', 'snap-expand-btn');
            toggleBtn.type = 'button';
            toggleBtn.setAttribute('aria-controls', detailId);
            const btnText = el('span', 'snap-expand-label');
            toggleBtn.append(btnText, buildChevronIcon());
            tdAction.append(toggleBtn);

            tr.append(
              tdNet,
              tdShare,
              el('td', 'is-num mono', n.ipv4Ips > 0 ? fmtShort(n.ipv4Ips) : '--'),
              tdCountries,
              el('td', 'is-num mono snap-muted', formatSeizureDate(n.seizedAtTs)),
              tdAgency,
              tdAction,
            );

            let detailTr = null;
            let open = false;

            function setExpanded(nextOpen) {
              open = nextOpen;
              tr.classList.toggle('is-expanded', open);
              toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
              const blockCount = entry.visiblePrefixes.length;
              btnText.textContent = open ? 'Hide' : 'Blocks';
              toggleBtn.setAttribute(
                'aria-label',
                `${open ? 'Hide' : 'Show'} ${blockCount} seized IP blocks for ${n.name}`,
              );
              if (open) {
                if (!detailTr) {
                  detailTr = buildPrefixDetailRow(n, entry.visiblePrefixes, q);
                }
                if (!detailTr.isConnected) tr.after(detailTr);
              } else if (detailTr && detailTr.isConnected) {
                detailTr.remove();
              }
            }

            function handleToggle() {
              const nextOpen = !open;
              if (nextOpen) expandedKeys.add(n.key);
              else expandedKeys.delete(n.key);
              setExpanded(nextOpen);
            }

            toggleBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              handleToggle();
            });
            tr.addEventListener('click', (e) => {
              if (e.target.closest('a, button')) return;
              handleToggle();
            });

            tbody.append(tr);
            setExpanded(isInitiallyOpen);
          }

          table.append(tbody);
          tableWrap.append(table);
          card.append(tableWrap);
          bgpSec.append(card);
          bgpSectionNode = bgpSec;
        }
      }

      // ---- SECTION 3: DNS DOMAIN SEIZURES BY AGENCY (ICANN CZDS) ----
      let matchedDnsDomains = 0;
      if (showDns && dnsAgencies.length > 0) {
        const domainsByAgency = new Map();
        for (const d of dnsDomains) {
          const list = domainsByAgency.get(d.agency);
          if (list) list.push(d);
          else domainsByAgency.set(d.agency, [d]);
        }

        const dnsEntries = [];
        for (const a of dnsAgencies) {
          const agencyDomains = domainsByAgency.get(a.agency) || [];
          if (!q) {
            dnsEntries.push({ agency: a, domains: agencyDomains, autoExpand: false });
            matchedDnsDomains += Number(a.domainCount || agencyDomains.length);
            continue;
          }
          const agencyHay = [
            a.agency,
            a.agencyCountry,
            countryName(a.agencyCountry),
            ...(a.tlds || []),
            ...(a.nameservers || []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          const matchedDoms = agencyDomains.filter((d) =>
            [d.domain, d.tld, d.nameserver, d.agency]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(q),
          );
          if (agencyHay.includes(q) || matchedDoms.length > 0) {
            dnsEntries.push({
              agency: a,
              domains: matchedDoms.length > 0 ? matchedDoms : agencyDomains,
              autoExpand: matchedDoms.length > 0 && !agencyHay.includes(q),
            });
            matchedDnsDomains += matchedDoms.length > 0 ? matchedDoms.length : Number(a.domainCount || 1);
          }
        }

        if (dnsEntries.length > 0) {
          matchedSections++;
          const dnsSec = el('section', 'tel-section');
          const dnsHead = el('div', 'tel-section-head');
          const dnsHeadLeft = el('div', 'tel-section-title-group');
          dnsHeadLeft.append(
            el('h2', 'tel-section-title', 'DNS Seizures by Agency'),
            el('span', 'snap-pill is-cyan mono', `${fmtShort(totalDnsDomains)} domains`),
          );
          const zoneSubtitle =
            zonesScanned > 0
              ? `Authoritative NS delegations to seizure sinkholes across ${zonesScanned.toLocaleString('en-US')} ICANN CZDS zones`
              : 'Authoritative NS delegations to law enforcement seizure nameservers';
          dnsHead.append(dnsHeadLeft, el('span', 'tel-section-sub', zoneSubtitle));
          dnsSec.append(dnsHead);

          const maxAgencyCount = Math.max(
            1,
            ...dnsEntries.map((de) => Number(de.agency.domainCount || 0)),
          );

          const dnsCard = el('div', 'tel-table-card');
          const dnsTableWrap = el('div', 'snap-table-wrap');
          const dnsTable = el('table', 'snap-table snap-seizure-table');
          const dnsThead = el('thead');
          const dnsHr = el('tr');
          for (const [label, cls] of [
            ['Seizing Agency', ''],
            ['Seized Domains', ''],
            ['Top TLDs', ''],
            ['', 'is-action'],
          ]) {
            dnsHr.append(el('th', cls, label));
          }
          dnsThead.append(dnsHr);
          dnsTable.append(dnsThead);

          const dnsTbody = el('tbody');
          for (const de of dnsEntries) {
            const a = de.agency;
            const dtr = el('tr', 'snap-expandable-row');
            const dKey = `dns:${a.agency}`;
            const dId = `dns-seizures-${a.agency.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
            const openInit = de.autoExpand || expandedKeys.has(dKey);
            const agCount = Number(a.domainCount || 0);

            const tdAg = el('td');
            const agLine = el('div', 'snap-cell-primary');
            agLine.append(el('span', '', a.agency));
            if (a.agencyCountry) {
              agLine.append(el('span', 'snap-sub-inline mono', a.agencyCountry));
            }
            tdAg.append(agLine);
            if (Array.isArray(a.nameservers) && a.nameservers.length > 0) {
              tdAg.append(el('div', 'snap-sub-line mono', a.nameservers.slice(0, 2).join(', ')));
            }

            const tdCount = el('td', 'snap-nowrap');
            const countWrap = el('div', 'seizure-share-cell');
            const sharePct = totalDnsDomains > 0 ? Math.round((agCount / totalDnsDomains) * 100) : 0;
            const barPct = Math.max(3, Math.round((agCount / maxAgencyCount) * 100));
            const countNums = el('div', 'seizure-share-nums mono');
            countNums.append(
              el('span', 'snap-accent-cyan', fmtShort(agCount)),
              el('span', 'seizure-share-pct', `${sharePct}%`),
            );
            const track = el('div', 'seizure-meter-track');
            const fill = el('div', 'seizure-meter-fill is-cyan');
            fill.style.width = `${barPct}%`;
            track.append(fill);
            countWrap.append(countNums, track);
            tdCount.append(countWrap);

            const tdTlds = el('td');
            if (Array.isArray(a.tlds) && a.tlds.length > 0) {
              const chipList = el('div', 'seizure-tld-chips');
              for (const t of a.tlds.slice(0, 6)) {
                chipList.append(el('span', 'seizure-tld-chip mono', `.${t}`));
              }
              tdTlds.append(chipList);
            } else {
              tdTlds.append(el('span', 'mono snap-muted', '--'));
            }

            const tdAct = el('td', 'is-action');
            const btn = el('button', 'snap-expand-btn');
            btn.type = 'button';
            btn.setAttribute('aria-controls', dId);
            const lbl = el('span', 'snap-expand-label');
            btn.append(lbl, buildChevronIcon());
            tdAct.append(btn);

            dtr.append(tdAg, tdCount, tdTlds, tdAct);

            let domDetailTr = null;
            let isOpen = false;
            const setDnsOpen = (next) => {
              isOpen = next;
              dtr.classList.toggle('is-expanded', isOpen);
              btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
              lbl.textContent = isOpen
                ? 'Hide'
                : de.domains.length > 0
                  ? `Show ${de.domains.length}`
                  : 'Details';
              if (isOpen) {
                if (!domDetailTr) {
                  domDetailTr = el('tr', 'snap-detail-row');
                  domDetailTr.id = dId;
                  const td = el('td', 'snap-detail-cell');
                  td.colSpan = 4;
                  const panel = el('div', 'snap-detail-panel');
                  const bar = el('div', 'snap-detail-bar');
                  const shownCount = de.domains.length;
                  const hiddenCount = Math.max(0, agCount - shownCount);
                  const barTitle =
                    shownCount === 0
                      ? 'No domains listed for this agency'
                      : hiddenCount === 0
                        ? `Showing all ${shownCount.toLocaleString('en-US')} seized ${shownCount === 1 ? 'domain' : 'domains'}`
                        : `Showing ${shownCount.toLocaleString('en-US')} of ${agCount.toLocaleString('en-US')} seized domains`;
                  bar.append(el('span', 'snap-detail-title mono', barTitle));
                  if (Array.isArray(a.nameservers) && a.nameservers.length > 0) {
                    bar.append(el('span', 'snap-detail-meta mono', a.nameservers[0]));
                  }
                  panel.append(bar);
                  if (shownCount > 0) {
                    const orderedDoms = [...de.domains].sort((x, y) => {
                      const xr = Number(x.trafficRank || 0);
                      const yr = Number(y.trafficRank || 0);
                      if (xr > 0 && yr > 0) return xr - yr;
                      if (xr > 0) return -1;
                      if (yr > 0) return 1;
                      const xd = Number(x.rdapUpdatedTs || 0);
                      const yd = Number(y.rdapUpdatedTs || 0);
                      if (xd !== yd) return yd - xd;
                      return String(x.domain || '').localeCompare(String(y.domain || ''));
                    });
                    const sc = el('div', 'snap-detail-scroll');
                    const grid = el('div', 'snap-domain-grid');
                    for (const dom of orderedDoms) {
                      const cell = el('div', 'snap-domain-item');
                      const main = el('div', 'snap-domain-main');
                      const rankLabel = formatTrafficRank(dom.trafficRank);
                      if (rankLabel) {
                        const rankEl = el('span', 'snap-domain-rank mono', rankLabel);
                        rankEl.title = `Tranco rank #${Number(dom.trafficRank).toLocaleString('en-US')}`;
                        main.append(rankEl);
                      }
                      main.append(el('span', 'snap-domain-name mono', dom.domain));
                      cell.append(main);
                      if (Number(dom.rdapUpdatedTs || 0) > 0) {
                        cell.append(
                          el('span', 'snap-domain-date mono', formatSeizureDate(dom.rdapUpdatedTs)),
                        );
                      }
                      grid.append(cell);
                    }
                    sc.append(grid);
                    panel.append(sc);
                  }
                  if (!q && hiddenCount > 0) {
                    const summaryText =
                      shownCount > 0
                        ? `+ ${hiddenCount.toLocaleString('en-US')} additional seized ${hiddenCount === 1 ? 'domain' : 'domains'} not shown`
                        : `${agCount.toLocaleString('en-US')} seized ${agCount === 1 ? 'domain' : 'domains'}`;
                    panel.append(el('div', 'snap-domain-elided mono', summaryText));
                  } else if (shownCount === 0) {
                    panel.append(
                      el('p', 'snap-detail-empty', 'No matching domains for this agency.'),
                    );
                  }
                  td.append(panel);
                  domDetailTr.append(td);
                }
                if (!domDetailTr.isConnected) dtr.after(domDetailTr);
              } else if (domDetailTr && domDetailTr.isConnected) {
                domDetailTr.remove();
              }
            };
            const toggleDns = () => {
              const next = !isOpen;
              if (next) expandedKeys.add(dKey);
              else expandedKeys.delete(dKey);
              setDnsOpen(next);
            };
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              toggleDns();
            });
            dtr.addEventListener('click', (e) => {
              if (e.target.closest('a, button')) return;
              toggleDns();
            });
            dnsTbody.append(dtr);
            setDnsOpen(openInit);
          }

          dnsTable.append(dnsTbody);
          dnsTableWrap.append(dnsTable);
          dnsCard.append(dnsTableWrap);
          dnsSec.append(dnsCard);
          dnsSec.append(
            el(
              'p',
              'snap-czds-note',
              'Aggregate counts derived from ICANN CZDS zone files; listed domains cross-referenced with Tranco Top 1M. Not for unsolicited messaging or automated registry queries.',
            ),
          );
          dnsSectionNode = dnsSec;
        }
      }

      if (dnsSectionNode) frag.append(dnsSectionNode);
      if (bgpSectionNode) frag.append(bgpSectionNode);

      const totalMatched = matchedBgpBlocks + matchedDnsDomains;
      const grandTotal = totalPrefixes + totalDnsDomains;
      countEl.textContent =
        q || filter !== 'all'
          ? `${totalMatched.toLocaleString('en-US')} / ${grandTotal.toLocaleString('en-US')}`
          : `${grandTotal.toLocaleString('en-US')} seized resources`;

      if (matchedSections === 0) {
        resultsHost.replaceChildren(
          renderEmpty(rawQuery ? `No seizures matching "${rawQuery}".` : 'No matching seized networks or domains.'),
        );
      } else {
        resultsHost.replaceChildren(frag);
      }
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return { summary, body: container };
}

/* ============================================================================
   3. FLAPPY NETWORKS (/flappy/)
   ============================================================================ */
function renderFlappiest(data, page) {
  const fl = data.flappiest || {};
  const nets = Array.isArray(fl.networks) ? fl.networks : [];
  const countries = Array.isArray(fl.countries) ? fl.countries : [];
  const max5m = nets.reduce((m, n) => Math.max(m, Math.round(Number(n.eventRate || 0) * 300)), 0);
  const longestStreak = nets.reduce((oldest, n) => {
    const ts = parseTimestampMs(n.flappingSince);
    return ts && (!oldest || ts < oldest) ? ts : oldest;
  }, 0);

  const summary = [
    { value: fmtShort(fl.totalNetworks || nets.length), label: 'Flapping Networks', tone: 'amber' },
    { value: max5m > 0 ? fmtShort(max5m) : '--', label: 'Peak 5m Flaps', tone: 'amber' },
    { value: longestStreak ? fmtDuration(longestStreak) : '--', label: 'Longest Streak' },
    { value: `≥${fl.minCount5m || 5} / 5m`, label: 'Confirmation Threshold' },
  ];

  if (!nets.length) {
    return { summary, body: renderEmpty('No networks currently meet the flapping threshold.') };
  }

  const container = el('div', 'tel-stack');
  const flappyVis = buildFlappyVisual(nets);
  if (flappyVis) container.append(flappyVis);
  const resultsHost = el('div', 'tel-stack');

  const indexed = nets.map((net, idx) => ({
    net,
    rank: idx + 1,
    flaps5m: Math.round(Number(net.eventRate || 0) * 300),
    flaps24h: Number(net.flapCount || 0),
    sinceMs: parseTimestampMs(net.flappingSince) || Infinity,
  }));

  const tb = buildToolbar({
    placeholder: page.placeholder,
    sorts: [
      { id: 'rate', label: '5m Flaps' },
      { id: 'total', label: '24h Flaps' },
      { id: 'streak', label: 'Longest Streak' },
    ],
    initialSort: 'rate',
    onChange({ query: q, rawQuery, sort, countEl }) {
      let filtered = q
        ? indexed.filter(({ net }) =>
            [`AS${net.asn}`, net.networkName, net.prefix].filter(Boolean).join(' ').toLowerCase().includes(q),
          )
        : [...indexed];

      if (sort === 'total') filtered.sort((a, b) => b.flaps24h - a.flaps24h);
      else if (sort === 'streak') filtered.sort((a, b) => a.sinceMs - b.sinceMs);
      else filtered.sort((a, b) => b.flaps5m - a.flaps5m);

      countEl.textContent = q
        ? `${filtered.length} / ${indexed.length}`
        : `${indexed.length} networks`;

      if (!filtered.length) {
        resultsHost.replaceChildren(renderEmpty(`No flapping networks matching "${rawQuery}".`));
        return;
      }

      const frag = document.createDocumentFragment();

      if (!q && countries.length > 0) {
        const strip = el('div', 'seizure-geo-strip');
        strip.append(el('span', 'seizure-geo-label mono', 'Top Flapping Countries'));
        const pills = el('div', 'seizure-geo-pills');
        const maxC = Math.max(1, ...countries.map((c) => Number(c.networkCount || c.flapCount || 1)));
        for (const c of countries.slice(0, 10)) {
          const val = Number(c.networkCount || c.flapCount || 0);
          const item = el('span', 'seizure-geo-chip is-static');
          item.style.setProperty('--geo-pct', `${Math.max(8, Math.round((val / maxC) * 100))}%`);
          item.append(
            el('span', 'seizure-geo-name', countryName(c.countryCode)),
            el('span', 'seizure-geo-count mono', fmtShort(val)),
          );
          pills.append(item);
        }
        strip.append(pills);
        frag.append(strip);
      }

      const card = el('div', 'tel-table-card');
      const tableWrap = el('div', 'snap-table-wrap');
      const table = el('table', 'snap-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['#', 'is-num'],
        ['Network', ''],
        ['Flap Rate (5m)', ''],
        ['Flaps (24h)', 'is-num'],
        ['Streak', 'is-num'],
      ]) {
        hr.append(el('th', cls, label));
      }
      thead.append(hr);
      table.append(thead);

      const peak5m = Math.max(1, max5m);
      const tbody = el('tbody');
      filtered.forEach(({ net, flaps5m, flaps24h }, i) => {
        const tr = el('tr');
        const tdNet = el('td');
        const asnLabel = `AS${net.asn}`;
        const hasName = net.networkName && net.networkName !== asnLabel;
        const line1 = el('div', 'snap-cell-primary');
        line1.append(el('span', '', hasName ? net.networkName : asnLabel));
        if (hasName) line1.append(el('span', 'snap-sub-inline mono', asnLabel));
        tdNet.append(line1);
        if (net.prefix) tdNet.append(el('div', 'snap-sub-line mono', net.prefix));

        const tdRate = el('td', 'snap-nowrap');
        const rateWrap = el('div', 'tel-inline-meter');
        const track = el('div', 'seizure-meter-track is-wide');
        const fill = el('div', 'seizure-meter-fill is-amber');
        fill.style.width = `${Math.max(3, Math.round((flaps5m / peak5m) * 100))}%`;
        track.append(fill);
        rateWrap.append(el('span', 'mono snap-accent-amber tel-meter-num', fmtShort(flaps5m)), track);
        tdRate.append(rateWrap);

        tr.append(
          el('td', 'is-num mono snap-muted', String(i + 1)),
          tdNet,
          tdRate,
          el('td', 'is-num mono', fmtShort(flaps24h)),
          el('td', 'is-num mono snap-muted', net.flappingSince ? fmtDuration(net.flappingSince) : '--'),
        );
        tbody.append(tr);
      });
      table.append(tbody);
      tableWrap.append(table);
      card.append(tableWrap);
      frag.append(card);
      resultsHost.replaceChildren(frag);
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return { summary, body: container };
}

/* ============================================================================
   4. DDOS MITIGATION (/ddos/)
   ============================================================================ */
function renderDdos(data, page) {
  const ddos = data.ddos || {};
  const networks = Array.isArray(ddos.networks) ? ddos.networks : [];
  const countries = Array.isArray(ddos.countries) ? ddos.countries : [];
  const bd = ddos.breakdown || {};
  const singleIps =
    Number(bd.singleIpPrefixes || 0) ||
    Number(bd.ipv4Hosts || 0) + Number(bd.ipv6Hosts || 0);
  const blocks =
    Number(bd.blockPrefixes || 0) ||
    Number(bd.ipv4Blocks || 0) + Number(bd.ipv6Blocks || 0);
  const totalPrefixes = Number(ddos.prefixCount || 0) || singleIps + blocks;

  const summary = [
    { value: fmtShort(totalPrefixes), label: 'Blackholed Prefixes', tone: 'purple' },
    { value: fmtShort(networks.length), label: 'Origin ASNs' },
    { value: singleIps > 0 ? fmtShort(singleIps) : '--', label: 'Host /32 & /128' },
    { value: blocks > 0 ? fmtShort(blocks) : '--', label: 'Address Blocks' },
  ];

  if (!networks.length) {
    return {
      summary,
      body: renderEmpty('No active BGP blackhole mitigations observed in this window.'),
    };
  }

  const container = el('div', 'tel-stack');

  const ddosVis = buildDdosVisual(ddos, singleIps, blocks);
  if (ddosVis) container.append(ddosVis);

  const resultsHost = el('div', 'tel-stack');
  const peakNet = Math.max(1, ...networks.map((n) => Number(n.prefixCount || 0)));

  const tb = buildToolbar({
    placeholder: page.placeholder,
    onChange({ query: q, rawQuery, countEl }) {
      const filtered = q
        ? networks.filter((net) => {
            const cidrs = (net.recentPrefixes || []).map((p) => p.cidr).join(' ');
            return [`AS${net.asn}`, net.asName, cidrs].filter(Boolean).join(' ').toLowerCase().includes(q);
          })
        : networks;

      countEl.textContent = q
        ? `${filtered.length} / ${networks.length}`
        : `${networks.length} origin ASNs`;

      if (!filtered.length) {
        resultsHost.replaceChildren(renderEmpty(`No origin networks matching "${rawQuery}".`));
        return;
      }

      const card = el('div', 'tel-table-card');
      const tableWrap = el('div', 'snap-table-wrap');
      const table = el('table', 'snap-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['Origin Network', ''],
        ['Recent Blackholed CIDR', ''],
        ['Blackholed Prefixes', ''],
        ['IPv4', 'is-num'],
        ['IPv6', 'is-num'],
      ]) {
        hr.append(el('th', cls, label));
      }
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      for (const net of filtered) {
        const tr = el('tr');
        const tdNet = el('td');
        const asnLabel = `AS${net.asn}`;
        const hasName = net.asName && net.asName !== asnLabel;
        const line1 = el('div', 'snap-cell-primary');
        line1.append(el('span', '', hasName ? net.asName : asnLabel));
        if (hasName) line1.append(el('span', 'snap-sub-inline mono', asnLabel));
        tdNet.append(line1);

        const firstCidr = net.recentPrefixes?.[0]?.cidr || '--';
        const tdPfx = el('td', 'snap-nowrap');
        const wrap = el('div', 'tel-inline-meter');
        const track = el('div', 'seizure-meter-track is-wide');
        const fill = el('div', 'seizure-meter-fill is-purple');
        fill.style.width = `${Math.max(3, Math.round((Number(net.prefixCount || 0) / peakNet) * 100))}%`;
        track.append(fill);
        wrap.append(el('span', 'mono snap-accent-purple tel-meter-num', fmtShort(net.prefixCount)), track);
        tdPfx.append(wrap);

        tr.append(
          tdNet,
          el('td', 'mono snap-muted', firstCidr),
          tdPfx,
          el('td', 'is-num mono', fmtShort(net.ipv4PrefixCount)),
          el('td', 'is-num mono', fmtShort(net.ipv6PrefixCount)),
        );
        tbody.append(tr);
      }
      table.append(tbody);
      tableWrap.append(table);
      card.append(tableWrap);
      resultsHost.replaceChildren(card);
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return { summary, body: container };
}

/* ============================================================================
   5. EXPLOITED CVES (/cves/)
   ============================================================================ */
function renderVulnerabilities(data, page) {
  const vulns = data.vulnerabilities || {};
  const items = Array.isArray(vulns.items) ? vulns.items : [];
  const critical = items.filter((v) => typeof v.cvssScore === 'number' && v.cvssScore >= 9).length;
  const high = items.filter((v) => typeof v.cvssScore === 'number' && v.cvssScore >= 7 && v.cvssScore < 9).length;
  const other = items.length - critical - high;
  const latestDate = items[0]?.dateAdded || '--';

  const summary = [
    { value: fmtShort(items.length), label: 'Recent CISA KEVs' },
    { value: String(critical), label: 'Critical (9.0+)', tone: critical > 0 ? 'red' : '' },
    { value: String(high), label: 'High (7.0-8.9)', tone: high > 0 ? 'amber' : '' },
    { value: latestDate, label: 'Latest Addition' },
  ];

  if (!items.length) {
    return { summary, body: renderEmpty('No recent CISA KEV entries in this snapshot.') };
  }

  const container = el('div', 'tel-stack');

  const weeklyVis = buildCvesWeeklyVisual(vulns.weekly);
  if (weeklyVis) {
    container.append(weeklyVis);
  } else {
    const total = items.length;
    const distCard = el('div', 'tel-split-card');
    const distHead = el('div', 'snap-rpki-head');
    distHead.append(
      el('span', 'snap-cell-primary', 'CVSS Severity Breakdown'),
      el('span', 'mono snap-muted', `${Math.round(((critical + high) / total) * 100)}% High or Critical`),
    );
    const bar = el('div', 'snap-stacked-bar');
    const segC = el('div', 'snap-seg-invalid');
    segC.style.width = `${((critical / total) * 100).toFixed(2)}%`;
    const segH = el('div', 'tel-seg-amber');
    segH.style.width = `${((high / total) * 100).toFixed(2)}%`;
    const segO = el('div', 'tel-seg-cyan');
    segO.style.width = `${((other / total) * 100).toFixed(2)}%`;
    bar.append(segC, segH, segO);
    const foot = el(
      'div',
      'snap-rpki-foot mono',
      `Critical 9.0+: ${critical} · High 7.0-8.9: ${high} · Medium / Unscored: ${other}`,
    );
    distCard.append(distHead, bar, foot);
    container.append(distCard);
  }

  const resultsHost = el('div', 'tel-stack');
  const tb = buildToolbar({
    placeholder: page.placeholder,
    filters: [
      { id: 'all', label: 'All', count: items.length },
      ...(critical ? [{ id: 'critical', label: 'Critical 9+', count: critical }] : []),
      ...(high ? [{ id: 'high', label: 'High 7-8.9', count: high }] : []),
      ...(other ? [{ id: 'other', label: 'Other', count: other }] : []),
    ],
    initialFilter: 'all',
    onChange({ query: q, rawQuery, filter, countEl }) {
      const filtered = items.filter((v) => {
        const s = typeof v.cvssScore === 'number' ? v.cvssScore : null;
        if (filter === 'critical' && (s === null || s < 9)) return false;
        if (filter === 'high' && (s === null || s < 7 || s >= 9)) return false;
        if (filter === 'other' && s !== null && s >= 7) return false;
        if (!q) return true;
        return [v.cveId, v.vendorProject, v.product, v.name, v.dateAdded]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q);
      });

      countEl.textContent =
        q || filter !== 'all' ? `${filtered.length} / ${items.length}` : `${items.length} vulnerabilities`;

      if (!filtered.length) {
        resultsHost.replaceChildren(
          renderEmpty(rawQuery ? `No CVEs matching "${rawQuery}".` : 'No CVEs in this severity tier.'),
        );
        return;
      }

      const card = el('div', 'tel-table-card');
      const tableWrap = el('div', 'snap-table-wrap');
      const table = el('table', 'snap-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['CVE ID', ''],
        ['Vendor & Product', ''],
        ['Vulnerability', ''],
        ['CVSS', 'is-num'],
        ['Added', 'is-num'],
      ]) {
        hr.append(el('th', cls, label));
      }
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      for (const v of filtered) {
        const tr = el('tr');
        const tdId = el('td', 'mono snap-nowrap');
        const link = el('a', 'snap-ext-link', v.cveId || 'CVE');
        link.href = `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(v.cveId || '')}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdId.append(link);

        const vendorProd = [v.vendorProject, v.product].filter(Boolean).join(' ');
        const tdVendor = el('td', 'snap-cell-primary', vendorProd || '--');
        const tdName = el('td', 'snap-muted', v.name || '--');

        const score = typeof v.cvssScore === 'number' ? v.cvssScore : null;
        const tdScore = el('td', 'is-num');
        if (score !== null) {
          const cls = score >= 9 ? 'is-red' : score >= 7 ? 'is-amber' : 'is-cyan';
          tdScore.append(el('span', `snap-pill ${cls} mono`, score.toFixed(1)));
        } else {
          tdScore.append(el('span', 'snap-muted mono', '--'));
        }

        tr.append(tdId, tdVendor, tdName, tdScore, el('td', 'is-num mono snap-muted', v.dateAdded || '--'));
        tbody.append(tr);
      }
      table.append(tbody);
      tableWrap.append(table);
      card.append(tableWrap);
      resultsHost.replaceChildren(card);
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return { summary, body: container };
}

/* ============================================================================
   SHARED COUNTRY LEADERBOARD BUILDER (Volatility, RPKI, IPv6)
   ============================================================================ */
function buildRankedBarSection(rows, { placeholder, sorts, initialSort, valueFmt, barColor, secondaryHeader, secondaryFmt, maxFixed }) {
  if (!rows.length) return renderEmpty('No regional data available in this snapshot.');

  const container = el('div', 'tel-stack');
  const resultsHost = el('div', 'tel-stack');

  const tb = buildToolbar({
    placeholder,
    sorts,
    initialSort,
    onChange({ query: q, rawQuery, sort, countEl }) {
      const sorted = [...rows];
      const sortDef = sorts.find((s) => s.id === sort);
      if (sortDef && typeof sortDef.compare === 'function') {
        sorted.sort(sortDef.compare);
      }
      const indexed = sorted.map((r, idx) => ({ ...r, rank: idx + 1 }));
      const filtered = q
        ? indexed.filter((r) => `${r.label} ${r.code || ''}`.toLowerCase().includes(q))
        : indexed;

      countEl.textContent = q
        ? `${filtered.length} / ${indexed.length}`
        : `${indexed.length} countries`;

      if (!filtered.length) {
        resultsHost.replaceChildren(renderEmpty(`No countries matching "${rawQuery}".`));
        return;
      }

      const maxVal = maxFixed || Math.max(0.1, ...rows.map((r) => r.value));
      const card = el('div', 'tel-table-card');
      const tableWrap = el('div', 'snap-table-wrap');
      const table = el('table', 'snap-table tel-leaderboard-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['#', 'is-num'],
        ['Country', ''],
        [secondaryHeader || 'Prefixes', 'is-num'],
        ['Distribution', 'tel-col-bar'],
        ['Share', 'is-num'],
      ]) {
        hr.append(el('th', cls, label));
      }
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      for (const r of filtered) {
        const tr = el('tr');
        const tdCountry = el('td', 'snap-nowrap');
        tdCountry.append(el('span', 'snap-cell-primary', r.label));
        if (r.code) tdCountry.append(el('span', 'snap-sub-inline mono', r.code));

        const tdBar = el('td', 'tel-col-bar');
        const track = el('div', 'snap-bar-track');
        const fill = el('div', 'snap-bar-fill');
        fill.style.width = `${Math.max(1.5, Math.min(100, (r.value / maxVal) * 100)).toFixed(1)}%`;
        fill.style.background = barColor;
        track.append(fill);
        tdBar.append(track);

        tr.append(
          el('td', 'is-num mono snap-muted', String(r.rank)),
          tdCountry,
          el('td', 'is-num mono snap-muted', secondaryFmt ? secondaryFmt(r) : '--'),
          tdBar,
          el('td', 'is-num mono snap-bar-val', valueFmt(r.value)),
        );
        tbody.append(tr);
      }
      table.append(tbody);
      tableWrap.append(table);
      card.append(tableWrap);
      resultsHost.replaceChildren(card);
    },
  });

  container.append(tb.node, resultsHost);
  tb.emit();
  return container;
}

/* ============================================================================
   6. REGIONAL VOLATILITY (/volatility/)
   ============================================================================ */
function renderVolatility(data, page) {
  const countries = Array.isArray(data.volatility?.countries) ? data.volatility.countries : [];
  const top = countries[0];
  const elevated = countries.filter((c) => Number(c.percentage || 0) >= 5).length;
  const totalEvents = countries.reduce((acc, c) => acc + Number(c.eventCount || 0), 0);

  const summary = [
    { value: String(countries.length), label: 'Countries Tracked' },
    {
      value: top ? `${Number(top.percentage || 0).toFixed(1)}%` : '--',
      label: 'Peak Volatility',
      sub: top ? countryName(top.countryCode) : '',
      tone: top && Number(top.percentage || 0) >= 5 ? 'red' : 'amber',
    },
    { value: String(elevated), label: 'Elevated (≥5%)', tone: elevated > 0 ? 'amber' : '' },
    { value: fmtShort(totalEvents), label: 'Churning Prefixes' },
  ];

  const rows = countries.map((c) => ({
    label: countryName(c.countryCode),
    code: c.countryCode,
    value: Number(c.percentage || 0),
    events: Number(c.eventCount || 0),
    total: Number(c.totalCount || 0),
  }));

  const wrap = el('div', 'tel-stack');
  const volVis = buildVolatilityVisual(countries);
  if (volVis) wrap.append(volVis);
  wrap.append(
    buildRankedBarSection(rows, {
      placeholder: page.placeholder,
      sorts: [
        { id: 'pct', label: 'Highest %', compare: (a, b) => b.value - a.value || b.events - a.events },
        { id: 'events', label: 'Most Churning', compare: (a, b) => b.events - a.events || b.value - a.value },
      ],
      initialSort: 'pct',
      valueFmt: (v) => `${v.toFixed(1)}%`,
      barColor: 'linear-gradient(90deg, rgba(255,107,74,0.85), rgba(255,160,51,0.9))',
      secondaryHeader: 'Affected / Total',
      secondaryFmt: (r) => `${fmtShort(r.events)} / ${fmtShort(r.total)}`,
    }),
  );

  return { summary, body: wrap };
}

/* ============================================================================
   7. RPKI ROUTE SECURITY (/rpki/)
   ============================================================================ */
function renderRpki(data, page) {
  const r = data.rpki || {};
  const v4Total = (r.validIpv4 || 0) + (r.invalidIpv4 || 0) + (r.notFoundIpv4 || 0);
  const v6Total = (r.validIpv6 || 0) + (r.invalidIpv6 || 0) + (r.notFoundIpv6 || 0);
  const v4Pct = v4Total > 0 ? ((r.validIpv4 || 0) / v4Total) * 100 : 0;
  const v6Pct = v6Total > 0 ? ((r.validIpv6 || 0) / v6Total) * 100 : 0;
  const totalInvalid = (r.invalidIpv4 || 0) + (r.invalidIpv6 || 0);
  const countries = Array.isArray(r.countries)
    ? r.countries
    : Array.isArray(r.topCountries)
      ? r.topCountries
      : [];

  const summary = [
    { value: v4Total > 0 ? `${v4Pct.toFixed(1)}%` : '--', label: 'Global IPv4 Valid', tone: 'green' },
    { value: v6Total > 0 ? `${v6Pct.toFixed(1)}%` : '--', label: 'Global IPv6 Valid', tone: 'green' },
    { value: fmtShort(totalInvalid), label: 'Invalid Routes', tone: totalInvalid > 0 ? 'red' : '' },
    { value: String(countries.length), label: 'Countries Tracked' },
  ];

  const container = el('div', 'tel-stack');

  if (v4Total > 0 || v6Total > 0) {
    container.append(buildRpkiVisual({ ...r, countries }));
  }

  const rows = countries.map((c) => ({
    label: countryName(c.countryCode),
    code: c.countryCode,
    value: Number(c.validPct || 0),
    total: Number(c.total || 0),
    invalid: Number(c.invalid || 0),
  }));

  container.append(
    buildRankedBarSection(rows, {
      placeholder: page.placeholder,
      sorts: [
        { id: 'high', label: 'Highest Valid %', compare: (a, b) => b.value - a.value || b.total - a.total },
        { id: 'low', label: 'Lowest Valid %', compare: (a, b) => a.value - b.value || b.total - a.total },
        { id: 'prefixes', label: 'Most Prefixes', compare: (a, b) => b.total - a.total || b.value - a.value },
      ],
      initialSort: 'high',
      maxFixed: 100,
      valueFmt: (v) => `${v.toFixed(1)}%`,
      barColor: 'linear-gradient(90deg, rgba(0,245,160,0.75), rgba(95,212,255,0.85))',
      secondaryHeader: 'Routed Prefixes',
      secondaryFmt: (row) => `${fmtShort(row.total)} prefixes`,
    }),
  );

  return { summary, body: container };
}

/* ============================================================================
   8. IPV6 ADOPTION (/ipv6/)
   ============================================================================ */
function renderIpv6(data, page) {
  const g = data.globals || {};
  const v4 = Number(g.ipv4PrefixCount || 0);
  const v6 = Number(g.ipv6PrefixCount || 0);
  const total = v4 + v6;
  const globalPct = total > 0 ? (v6 / total) * 100 : 0;
  const countries = Array.isArray(data.ipv6?.countries)
    ? data.ipv6.countries
    : Array.isArray(data.ipv6?.topCountries)
      ? data.ipv6.topCountries
      : [];
  const over25 = countries.filter((c) => Number(c.sharePct || 0) >= 25).length;

  const summary = [
    { value: total > 0 ? `${globalPct.toFixed(1)}%` : '--', label: 'Global IPv6 Share', tone: 'purple' },
    { value: fmtShort(v6), label: 'IPv6 Prefixes', tone: 'purple' },
    { value: fmtShort(v4), label: 'IPv4 Prefixes', tone: 'cyan' },
    {
      value: countries.length > 0 ? String(over25) : '--',
      label: 'Countries ≥ 25% IPv6',
      sub: countries.length > 0 ? `of ${countries.length} tracked` : '',
    },
  ];

  const container = el('div', 'tel-stack');

  if (total > 0) {
    container.append(buildIpv6Visual(g, countries));
  }

  const rows = countries.map((c) => ({
    label: countryName(c.countryCode),
    code: c.countryCode,
    value: Number(c.sharePct || 0),
    v6: Number(c.ipv6Prefixes || 0),
    v4: Number(c.ipv4Prefixes || 0),
  }));

  container.append(
    buildRankedBarSection(rows, {
      placeholder: page.placeholder,
      sorts: [
        { id: 'share', label: 'Highest IPv6 %', compare: (a, b) => b.value - a.value || b.v6 - a.v6 },
        { id: 'count', label: 'Most IPv6 Prefixes', compare: (a, b) => b.v6 - a.v6 || b.value - a.value },
      ],
      initialSort: 'share',
      valueFmt: (v) => `${v.toFixed(1)}%`,
      barColor: 'linear-gradient(90deg, rgba(123,157,255,0.82), rgba(194,133,255,0.92))',
      secondaryHeader: 'IPv6 / IPv4',
      secondaryFmt: (row) => (row.v4 > 0 ? `${fmtShort(row.v6)} / ${fmtShort(row.v4)}` : `${fmtShort(row.v6)} IPv6`),
    }),
  );

  return { summary, body: container };
}

/* ============================================================================
   9. INTERNET BACKBONE (/backbone/)
   ============================================================================ */
function renderBackbone(data, page) {
  const regions = Array.isArray(data.backbone?.regions) ? data.backbone.regions : [];
  const hubs = Array.isArray(data.backbone?.hubs) ? data.backbone.hubs : [];

  const totalTbps = regions.length
    ? regions.reduce((acc, r) => acc + Number(r.peeringCapacityTbps || 0), 0)
    : hubs.reduce((acc, h) => acc + Number(h.capacityTbps || 0), 0);
  const totalCables = regions.reduce((acc, r) => acc + Number(r.submarineCables || 0), 0);
  const totalLandings = regions.reduce((acc, r) => acc + Number(r.landingPoints || 0), 0);

  const summary = [
    { value: `${fmtShort(Math.round(totalTbps))} Tbps`, label: 'Peering Capacity', tone: 'cyan' },
    { value: fmtShort(hubs.length), label: 'Peering Hubs' },
    ...(totalCables > 0 ? [{ value: fmtShort(totalCables), label: 'Submarine Cables' }] : []),
    ...(totalLandings > 0 ? [{ value: fmtShort(totalLandings), label: 'Cable Landings' }] : []),
  ];

  if (!regions.length && !hubs.length) {
    return {
      summary,
      body: renderEmpty('No backbone peering data available in this snapshot.'),
    };
  }

  const container = el('div', 'tel-stack');

  const bbVis = buildBackboneVisual(regions, hubs);
  if (bbVis) container.append(bbVis);

  // Regional backbone overview table
  if (regions.length > 0) {
    const regSec = el('section', 'tel-section');
    const head = el('div', 'tel-section-head');
    const headLeft = el('div', 'tel-section-title-group');
    headLeft.append(
      el('h2', 'tel-section-title', 'Regional Backbone Capacity'),
      el('span', 'snap-pill is-cyan mono', `${regions.length} regions`),
    );
    head.append(headLeft, el('span', 'tel-section-sub', 'PeeringDB exchanges combined with TeleGeography submarine cable infrastructure'));
    regSec.append(head);

    const card = el('div', 'tel-table-card');
    const tableWrap = el('div', 'snap-table-wrap');
    const table = el('table', 'snap-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [label, cls] of [
      ['Region', ''],
      ['Peering Capacity', 'is-num'],
      ['IXP Members', 'is-num'],
      ['Facilities', 'is-num'],
      ['Submarine Cables', 'is-num'],
      ['Landing Points', 'is-num'],
    ]) {
      hr.append(el('th', cls, label));
    }
    thead.append(hr);
    table.append(thead);

    const sortedRegions = [...regions].sort(
      (a, b) => Number(b.peeringCapacityTbps || 0) - Number(a.peeringCapacityTbps || 0),
    );
    const tbody = el('tbody');
    for (const r of sortedRegions) {
      const tr = el('tr');
      tr.append(
        el('td', 'snap-cell-primary', r.region || '--'),
        el('td', 'is-num mono snap-accent-cyan', `${Number(r.peeringCapacityTbps || 0).toFixed(1)} Tbps`),
        el('td', 'is-num mono', fmtShort(r.peeringMembers)),
        el('td', 'is-num mono', fmtShort(r.facilityCount)),
        el('td', 'is-num mono', fmtShort(r.submarineCables)),
        el('td', 'is-num mono', fmtShort(r.landingPoints)),
      );
      tbody.append(tr);
    }
    table.append(tbody);
    tableWrap.append(table);
    card.append(tableWrap);
    regSec.append(card);
    container.append(regSec);
  }

  // Filterable Global Peering Hubs table with capacity bars
  if (hubs.length > 0) {
    const hubSec = el('section', 'tel-section');
    const head = el('div', 'tel-section-head');
    const headLeft = el('div', 'tel-section-title-group');
    headLeft.append(
      el('h2', 'tel-section-title', 'Global Peering Hubs'),
      el('span', 'snap-pill is-cyan mono', `${hubs.length} hubs`),
    );
    head.append(headLeft, el('span', 'tel-section-sub', 'Major interconnection metros ranked by public exchange capacity'));
    hubSec.append(head);

    const resultsHost = el('div', 'tel-stack');
    const peakTbps = Math.max(1, ...hubs.map((h) => Number(h.capacityTbps || 0)));

    const tb = buildToolbar({
      placeholder: page.placeholder,
      sorts: [
        { id: 'capacity', label: 'Capacity' },
        { id: 'members', label: 'Members' },
        { id: 'facilities', label: 'Facilities' },
      ],
      initialSort: 'capacity',
      onChange({ query: q, rawQuery, sort, countEl }) {
        let filtered = q
          ? hubs.filter((h) =>
              [h.city, h.country, countryName(h.country), h.region]
                .filter(Boolean)
                .join(' ')
                .toLowerCase()
                .includes(q),
            )
          : [...hubs];

        if (sort === 'members') filtered.sort((a, b) => Number(b.memberCount || 0) - Number(a.memberCount || 0));
        else if (sort === 'facilities') filtered.sort((a, b) => Number(b.facilityCount || 0) - Number(a.facilityCount || 0));
        else filtered.sort((a, b) => Number(b.capacityTbps || 0) - Number(a.capacityTbps || 0));

        countEl.textContent = q ? `${filtered.length} / ${hubs.length}` : `${hubs.length} hubs`;

        if (!filtered.length) {
          resultsHost.replaceChildren(renderEmpty(`No peering hubs matching "${rawQuery}".`));
          return;
        }

        const card = el('div', 'tel-table-card');
        const tableWrap = el('div', 'snap-table-wrap');
        const table = el('table', 'snap-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Peering Hub', ''],
          ['Region', ''],
          ['Exchange Capacity', ''],
          ['Members', 'is-num'],
          ['Facilities', 'is-num'],
        ]) {
          hr.append(el('th', cls, label));
        }
        thead.append(hr);
        table.append(thead);

        const tbody = el('tbody');
        for (const h of filtered) {
          const cap = Number(h.capacityTbps || 0);
          const tdCap = el('td', 'snap-nowrap');
          const wrap = el('div', 'tel-inline-meter');
          const track = el('div', 'seizure-meter-track is-wide');
          const fill = el('div', 'seizure-meter-fill is-cyan');
          fill.style.width = `${Math.max(3, Math.round((cap / peakTbps) * 100))}%`;
          track.append(fill);
          wrap.append(el('span', 'mono snap-accent-cyan tel-meter-num', `${cap.toFixed(1)} Tbps`), track);
          tdCap.append(wrap);

          const tr = el('tr');
          tr.append(
            el('td', 'snap-cell-primary', `${h.city || ''}${h.country ? `, ${countryName(h.country)}` : ''}`),
            el('td', 'snap-muted', h.region || '--'),
            tdCap,
            el('td', 'is-num mono', fmtShort(h.memberCount)),
            el('td', 'is-num mono', fmtShort(h.facilityCount)),
          );
          tbody.append(tr);
        }
        table.append(tbody);
        tableWrap.append(table);
        card.append(tableWrap);
        resultsHost.replaceChildren(card);
      },
    });

    hubSec.append(tb.node, resultsHost);
    tb.emit();
    container.append(hubSec);
  }

  return { summary, body: container };
}

const RENDERERS = {
  disruptions: renderDisruptionsAndAlerts,
  flappiest: renderFlappiest,
  ddos: renderDdos,
  seizures: renderSeizures,
  vulnerabilities: renderVulnerabilities,
  volatility: renderVolatility,
  rpki: renderRpki,
  ipv6: renderIpv6,
  backbone: renderBackbone,
};

function buildDemoSnapshot() {
  const nowSec = Math.floor(Date.now() / 1000);
  const demoCountries = [
    ['SE', 86.4, 34.2, 9100, 3100],
    ['NL', 84.1, 31.8, 22400, 7100],
    ['DE', 81.2, 34.1, 28400, 14800],
    ['BE', 79.8, 38.4, 8200, 3150],
    ['CH', 77.5, 29.6, 11300, 3340],
    ['FR', 76.2, 33.0, 24100, 7950],
    ['NO', 75.4, 28.1, 6900, 1940],
    ['DK', 74.9, 26.8, 6400, 1715],
    ['FI', 73.1, 27.5, 5800, 1595],
    ['GB', 70.6, 25.4, 39200, 9950],
    ['BR', 68.3, 35.7, 74500, 26600],
    ['JP', 64.0, 22.9, 29800, 6820],
    ['CA', 61.5, 24.3, 27400, 6650],
    ['AU', 59.8, 21.7, 21900, 4750],
    ['US', 56.4, 26.2, 241000, 63140],
    ['IN', 51.2, 30.8, 41200, 12690],
  ];
  return {
    version: 1,
    generatedAt: new Date(Date.now() - 180_000).toISOString(),
    intervalSeconds: 600,
    globals: {
      asnCount: 77420,
      ipv4PrefixCount: 958400,
      ipv6PrefixCount: 214600,
      flappingNetworkCount: 8,
      mitigationPrefixCount: 312,
    },
    disruptions: [
      {
        id: 'demo-1',
        scope: 'Red Sea Subsea Corridor',
        outageCause: 'CABLE_CUT',
        ongoing: true,
        description: 'Elevated latency and rerouted transit paths observed across East African and Middle Eastern links.',
        startDate: new Date(Date.now() - 3 * 3600_000).toISOString(),
        linkedUrl: 'https://radar.cloudflare.com/outage-center',
      },
    ],
    alerts: [
      {
        classification: 'ROUTE_LEAK',
        asn: 64512,
        asName: 'Example Transit',
        country: 'DE',
        location: { city: 'Frankfurt', country: 'DE' },
        impactedIpv4Ips: 168960,
        eventsCount: 42,
        percentageIncrease: 340,
        timestamp: nowSec - 420,
        live: true,
      },
      {
        classification: 'FLAP',
        asn: 64518,
        asName: 'Example Mobile',
        country: 'BR',
        location: { city: 'Sao Paulo', country: 'BR' },
        impactedIpv4Ips: 10496,
        eventsCount: 19,
        timestamp: nowSec - 5400,
        live: false,
      },
    ],
    flappiest: {
      totalNetworks: 8,
      minCount5m: 5,
      minCount30m: 30,
      countries: [
        { countryCode: 'US', networkCount: 3 },
        { countryCode: 'BR', networkCount: 2 },
        { countryCode: 'DE', networkCount: 1 },
      ],
      networks: [
        { asn: 64500, networkName: 'Example Regional ISP', eventRate: 0.45, flapCount: 812, prefix: '203.0.113.0/24', flappingSince: nowSec - 5400 },
      ],
    },
    ddos: {
      prefixCount: 312,
      breakdown: { ipv4Hosts: 212, ipv6Hosts: 32, ipv4Blocks: 58, ipv6Blocks: 10 },
      countries: [
        { countryCode: 'US', singleIps: 112, addressBlocks: 24 },
        { countryCode: 'DE', singleIps: 64, addressBlocks: 18 },
        { countryCode: 'SG', singleIps: 38, addressBlocks: 12 },
      ],
      networks: [
        { asn: 64501, asName: 'Example Hosting', prefixCount: 64, ipv4PrefixCount: 58, ipv6PrefixCount: 6, recentPrefixes: [{ cidr: '198.51.100.7/32' }] },
      ],
    },
    seizures: [
      {
        id: 'seizure:218916:demo',
        agencyAsn: 218916,
        agencyName: 'FIOD',
        agencyOrg: 'Fiscale Inlichtingen- en Opsporingsdienst',
        agencyCountry: 'NL',
        confidence: 'rdap_confirmed',
        prefixCount: 197,
        ipv4Ips: 50432,
        ipv6Prefixes: 0,
        countries: ['DE', 'NL', 'US', 'GB', 'FR', 'SG', 'RU', 'SE'],
        samplePrefixes: ['185.242.85.0/24', '91.199.212.0/24', '45.141.84.0/24'],
        prefixes: [
          { cidr: '185.242.85.0/24', country: 'DE', city: 'Frankfurt', formerAsn: 209847, seizedAtTs: nowSec - 14 * 86400 },
          { cidr: '91.199.212.0/24', country: 'NL', city: 'Amsterdam', formerAsn: 209847, seizedAtTs: nowSec - 14 * 86400 },
          { cidr: '45.141.84.0/24', country: 'US', city: 'Ashburn', formerAsn: 33993, seizedAtTs: nowSec - 14 * 86400 },
        ],
        seizedAsns: [
          { asn: 209847, name: 'WorkTitans B.V. (THE.Hosting)', prefixCount: 165, ipv4Ips: 42240, totalIpv4Ips: 42240, totalPrefixes: 165, seizedPct: 100, seizedAtTs: nowSec - 14 * 86400 },
          { asn: 33993, name: 'UFO Hosting LLC', prefixCount: 24, ipv4Ips: 6144, totalIpv4Ips: 9472, totalPrefixes: 37, seizedPct: 64.9, seizedAtTs: nowSec - 14 * 86400 },
        ],
        evidence: ['RDAP 185.242.85.0 (netname): NL-FIOD-SEIZED-NET'],
        rdapUrls: ['https://rdap.db.ripe.net/ip/185.242.85.0'],
        firstSeenTs: nowSec - 86400,
        lastSeenTs: nowSec - 120,
        seizedAtTs: nowSec - 14 * 86400,
      },
    ],
    dnsSeizures: {
      zonesScanned: 855,
      lastScanTs: nowSec - 600,
      agencies: [
        {
          agency: 'FBI / HSI / DOJ',
          agencyCountry: 'US',
          domainCount: 601,
          tlds: ['xyz', 'org', 'online', 'shop', 'top', 'live'],
          nameservers: ['ns1.seizedservers.com', 'ns2.seizedservers.com'],
        },
        {
          agency: 'FBI',
          agencyCountry: 'US',
          domainCount: 158,
          tlds: ['online', 'org', 'xyz', 'site', 'pro'],
          nameservers: ['ns1.fbi.seized.gov', 'ns2.fbi.seized.gov'],
        },
        {
          agency: 'U.S. Secret Service',
          agencyCountry: 'US',
          domainCount: 10,
          tlds: ['org', 'xyz', 'top'],
          nameservers: ['ns1.usssdomainseizure.com'],
        },
      ],
      domains: [
        { domain: 'b-ok.org', tld: 'org', nameserver: 'ns1.seizedservers.com', agency: 'FBI / HSI / DOJ', agencyCountry: 'US', trafficRank: 393547, rdapUpdatedTs: nowSec - 102 * 86400 },
        { domain: 'z-lib.org', tld: 'org', nameserver: 'ns1.seizedservers.com', agency: 'FBI / HSI / DOJ', agencyCountry: 'US', trafficRank: 556194, rdapUpdatedTs: nowSec - 127 * 86400 },
        { domain: 'gnews.org', tld: 'org', nameserver: 'ns1.fbi.seized.gov', agency: 'FBI', agencyCountry: 'US', trafficRank: 612193, rdapUpdatedTs: nowSec - 126 * 86400 },
        { domain: 'booksc.org', tld: 'org', nameserver: 'ns1.seizedservers.com', agency: 'FBI / HSI / DOJ', agencyCountry: 'US', trafficRank: 743629, rdapUpdatedTs: nowSec - 126 * 86400 },
        { domain: 'sportplus.live', tld: 'live', nameserver: 'ns1.seizedservers.com', agency: 'FBI / HSI / DOJ', agencyCountry: 'US', trafficRank: 960139, rdapUpdatedTs: 0 },
        { domain: 'darkmarket-mirror.xyz', tld: 'xyz', nameserver: 'ns1.seizedservers.com', agency: 'FBI / HSI / DOJ', agencyCountry: 'US', trafficRank: 0, rdapUpdatedTs: nowSec - 5 * 86400 },
        { domain: 'fastcardz.shop', tld: 'shop', nameserver: 'ns1.usssdomainseizure.com', agency: 'U.S. Secret Service', agencyCountry: 'US', trafficRank: 0, rdapUpdatedTs: nowSec - 12 * 86400 },
      ],
    },
    vulnerabilities: {
      weekly: Array.from({ length: 26 }, (_, i) => ({
        weekStart: new Date(Date.now() - (25 - i) * 7 * 86400_000).toISOString().slice(0, 10),
        critical: (i * 3) % 4,
        high: 1 + ((i * 5) % 5),
        belowSeven: i % 3 === 0 ? 1 : 0,
        unscored: i % 5 === 0 ? 1 : 0,
      })),
      items: [
        { cveId: 'CVE-2026-0001', vendorProject: 'ExampleVendor', product: 'EdgeGateway', name: 'Remote code execution in management interface', cvssScore: 9.8, dateAdded: '2026-12-20' },
        { cveId: 'CVE-2026-0002', vendorProject: 'ExampleCorp', product: 'CoreRouter', name: 'Authentication bypass in HTTP API', cvssScore: 8.1, dateAdded: '2026-12-18' },
      ],
    },
    volatility: {
      countries: [
        { countryCode: 'YE', percentage: 14.2, eventCount: 31, totalCount: 218 },
        { countryCode: 'SD', percentage: 9.6, eventCount: 19, totalCount: 198 },
        { countryCode: 'IQ', percentage: 6.4, eventCount: 44, totalCount: 688 },
      ],
    },
    rpki: {
      validIpv4: 540000,
      invalidIpv4: 4100,
      notFoundIpv4: 414300,
      validIpv6: 132000,
      invalidIpv6: 900,
      notFoundIpv6: 81700,
      countries: demoCountries.map(([code, validPct, , total]) => ({
        countryCode: code,
        validPct,
        total,
      })),
    },
    ipv6: {
      countries: [...demoCountries]
        .sort((a, b) => b[2] - a[2])
        .map(([code, , sharePct, total, ipv6Prefixes]) => ({
          countryCode: code,
          sharePct,
          ipv4Prefixes: total - ipv6Prefixes,
          ipv6Prefixes,
        })),
    },
    backbone: {
      regions: [
        { region: 'Europe', peeringCapacityTbps: 512.4, peeringMembers: 4820, facilityCount: 410, submarineCables: 184, landingPoints: 268 },
        { region: 'North America', peeringCapacityTbps: 389.2, peeringMembers: 3290, facilityCount: 385, submarineCables: 118, landingPoints: 162 },
        { region: 'Asia', peeringCapacityTbps: 294.8, peeringMembers: 2640, facilityCount: 290, submarineCables: 142, landingPoints: 224 },
      ],
      hubs: [
        { city: 'Frankfurt', country: 'DE', region: 'Europe', capacityTbps: 148.2, memberCount: 1120, facilityCount: 74 },
        { city: 'Ashburn', country: 'US', region: 'North America', capacityTbps: 121.5, memberCount: 890, facilityCount: 82 },
        { city: 'Amsterdam', country: 'NL', region: 'Europe', capacityTbps: 114.0, memberCount: 940, facilityCount: 68 },
        { city: 'London', country: 'GB', region: 'Europe', capacityTbps: 109.4, memberCount: 980, facilityCount: 71 },
        { city: 'Singapore', country: 'SG', region: 'Asia', capacityTbps: 88.6, memberCount: 610, facilityCount: 54 },
        { city: 'Tokyo', country: 'JP', region: 'Asia', capacityTbps: 82.1, memberCount: 540, facilityCount: 49 },
      ],
    },
  };
}

async function fetchSnapshot({ bustCache = false } = {}) {
  const params = new URLSearchParams(window.location.search);
  const override = params.get('snapshot');
  if (override === 'demo') return buildDemoSnapshot();
  const url = override || DEFAULT_SNAPSHOT_URL;
  try {
    const res = await fetch(url, {
      cache: bustCache ? 'no-store' : 'default',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || typeof json !== 'object' || !json.globals) return null;
    return json;
  } catch {
    return null;
  }
}

function renderGlobalsChips(container, globals) {
  if (!container || !globals) return;
  container.replaceChildren();
  for (const [label, val, cls, tip] of [
    ['ASNs', fmtShort(globals.asnCount), '', 'Distinct Autonomous Systems observed recently'],
    [
      'IPv4 Prefixes',
      fmtShort(globals.ipv4PrefixCount),
      'is-cyan',
      'Distinct IPv4 CIDR address blocks observed recently',
    ],
    [
      'IPv6 Prefixes',
      fmtShort(globals.ipv6PrefixCount),
      'is-purple',
      'Distinct IPv6 CIDR address blocks observed recently',
    ],
  ]) {
    const chip = el('div', 'snap-global-chip');
    chip.title = tip;
    chip.append(
      el('span', `snap-global-val mono ${cls}`.trim(), val),
      el('span', 'snap-global-key', label),
    );
    container.append(chip);
  }
}

function renderSummaryRail(container, items) {
  if (!container) return;
  container.replaceChildren();
  if (!Array.isArray(items) || items.length === 0) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const item of items) {
    const cell = el('div', 'tel-stat');
    const valCls = item.tone ? `tel-stat-val mono is-${item.tone}` : 'tel-stat-val mono';
    cell.append(el('span', valCls, item.value));
    const lbl = el('span', 'tel-stat-label', item.label);
    cell.append(lbl);
    if (item.sub) {
      cell.append(el('span', 'tel-stat-sub mono', item.sub));
    }
    container.append(cell);
  }
}

function renderReferencesStrip(container, page) {
  if (!container || !page) return;
  container.replaceChildren();
  container.className = 'tel-explainer-band';

  const proseCol = el('div', 'tel-explainer-prose');
  proseCol.append(el('h2', 'tel-explainer-heading', 'What you are looking at'));
  const paragraphs =
    Array.isArray(page.howItWorks) && page.howItWorks.length > 0
      ? page.howItWorks
      : [page.explainer];
  for (const text of paragraphs) {
    proseCol.append(el('p', 'tel-explainer-p', text));
  }

  const sideCol = el('div', 'tel-explainer-side');
  if (Array.isArray(page.sources) && page.sources.length > 0) {
    const srcBlock = el('div', 'tel-explainer-group');
    srcBlock.append(el('span', 'tel-refs-label mono', 'Data Sources'));
    const pills = el('div', 'tel-source-pills');
    for (const src of page.sources) {
      pills.append(el('span', 'tel-source-pill mono', src));
    }
    srcBlock.append(pills);
    sideCol.append(srcBlock);
  }

  if (Array.isArray(page.references) && page.references.length > 0) {
    const refBlock = el('div', 'tel-explainer-group');
    refBlock.append(el('span', 'tel-refs-label mono', 'Further Reading'));
    const ul = el('ul', 'tel-explainer-refs');
    for (const ref of page.references) {
      const li = el('li');
      const a = el('a', 'snap-ref-link', `${ref.label} ↗`);
      a.href = ref.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      li.append(a);
      ul.append(li);
    }
    refBlock.append(ul);
    sideCol.append(refBlock);
  }

  container.append(proseCol, sideCol);
}

function renderSkeleton(contentEl) {
  if (!contentEl) return;
  const wrap = el('div', 'tel-skeleton');
  wrap.setAttribute('aria-busy', 'true');
  wrap.setAttribute('aria-label', 'Loading telemetry snapshot');
  for (let i = 0; i < 6; i++) {
    wrap.append(el('div', 'tel-skeleton-row'));
  }
  contentEl.replaceChildren(wrap);
}

function syncNavBadgesFromData(data) {
  if (!data) return;
  const refMs = parseTimestampMs(data.generatedAt) || Date.now();
  const ongoing = (Array.isArray(data.disruptions) ? data.disruptions : []).filter((d) => d.ongoing).length;
  const recent = (Array.isArray(data.alerts) ? data.alerts : []).filter((a) => isRecentAlert(a, refMs)).length;
  const seizuresCount = countSeizedAsns(Array.isArray(data.seizures) ? data.seizures : []);
  updateNavTelemetryBadges({
    alertsCount: ongoing + recent,
    alertsSevere: ongoing > 0,
    seizuresCount,
  });
}

function fmtCountdown(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function createRefreshWidget(container, { showButton = false, onRefresh } = {}) {
  if (!container) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const radius = 6;
  const circumference = 2 * Math.PI * radius;

  const pill = el('div', 'snap-refresh-pill mono');

  const ringSvg = document.createElementNS(ns, 'svg');
  ringSvg.setAttribute('viewBox', '0 0 16 16');
  ringSvg.setAttribute('aria-hidden', 'true');
  ringSvg.setAttribute('class', 'snap-refresh-ring');
  const track = document.createElementNS(ns, 'circle');
  track.setAttribute('cx', '8');
  track.setAttribute('cy', '8');
  track.setAttribute('r', String(radius));
  track.setAttribute('class', 'snap-ring-track');
  const arc = document.createElementNS(ns, 'circle');
  arc.setAttribute('cx', '8');
  arc.setAttribute('cy', '8');
  arc.setAttribute('r', String(radius));
  arc.setAttribute('class', 'snap-ring-arc');
  arc.style.strokeDasharray = circumference.toFixed(2);
  arc.style.strokeDashoffset = circumference.toFixed(2);
  ringSvg.append(track, arc);

  const labelEl = el('span', 'snap-refresh-label', 'Auto-refresh');
  const sep1 = el('span', 'snap-refresh-sep', '·');
  const agoEl = el('span', 'snap-refresh-ago');
  const sep2 = el('span', 'snap-refresh-sep', '·');
  const nextEl = el('span', 'snap-refresh-next');

  pill.append(ringSvg, labelEl, sep1, agoEl, sep2, nextEl);

  let btn = null;
  if (showButton && typeof onRefresh === 'function') {
    btn = el('button', 'snap-refresh-btn');
    btn.type = 'button';
    btn.title = 'Check for fresh snapshot now';
    btn.setAttribute('aria-label', 'Refresh snapshot now');
    const iconSvg = document.createElementNS(ns, 'svg');
    iconSvg.setAttribute('viewBox', '0 0 24 24');
    iconSvg.setAttribute('fill', 'none');
    iconSvg.setAttribute('stroke', 'currentColor');
    iconSvg.setAttribute('stroke-width', '2.2');
    iconSvg.setAttribute('stroke-linecap', 'round');
    iconSvg.setAttribute('stroke-linejoin', 'round');
    iconSvg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6');
    iconSvg.appendChild(p);
    btn.appendChild(iconSvg);
    btn.addEventListener('click', () => void onRefresh(true));
    pill.append(btn);
  }

  container.replaceChildren(pill);

  let generatedMs = 0;
  let intervalSec = 600;
  let nextCheckMs = 0;
  let fetching = false;
  let justSyncedTimer = null;

  function setFetching(state) {
    fetching = state;
    pill.classList.toggle('is-fetching', state);
    if (btn) btn.disabled = state;
    if (state) {
      nextEl.textContent = 'Checking...';
    }
  }

  function flashSynced() {
    pill.classList.add('is-synced');
    window.clearTimeout(justSyncedTimer);
    justSyncedTimer = window.setTimeout(() => {
      pill.classList.remove('is-synced');
    }, 2400);
  }

  function updateData(data, { isFreshUpdate = false } = {}) {
    generatedMs = parseTimestampMs(data.generatedAt) || Date.now();
    intervalSec = Math.max(60, Number(data.intervalSeconds || 600));
    const dueMs = generatedMs + (intervalSec + 12) * 1000;
    nextCheckMs = dueMs > Date.now() + 10_000 ? dueMs : Date.now() + 60_000;
    if (isFreshUpdate) flashSynced();
    renderTick();
  }

  function renderTick() {
    if (document.hidden) return;
    const now = Date.now();
    const ageSec = generatedMs ? Math.max(0, (now - generatedMs) / 1000) : 0;
    const remSec = Math.max(0, (nextCheckMs - now) / 1000);
    const progress = Math.max(0.04, Math.min(1, 1 - remSec / intervalSec));

    arc.style.strokeDashoffset = (circumference * (1 - progress)).toFixed(2);
    agoEl.textContent = generatedMs ? `Updated ${fmtRelativeTime(generatedMs)}` : 'Live snapshot';
    if (!fetching) {
      nextEl.textContent = remSec > 0 ? `Next in ${fmtCountdown(remSec)}` : 'Refreshing...';
    }

    if (!fetching && typeof onRefresh === 'function' && now >= nextCheckMs && ageSec >= 30) {
      void onRefresh(false);
    }
  }

  const timer = window.setInterval(renderTick, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderTick();
  });

  return {
    updateData,
    setFetching,
    destroy: () => window.clearInterval(timer),
  };
}

export async function initSnapshotTeaser() {
  const globalsEl = document.getElementById('teaser-globals');
  const badgeEl = document.getElementById('teaser-alerts-badge');
  const seizuresBadgeEl = document.getElementById('teaser-seizures-badge');

  const data = await fetchSnapshot();
  if (!data) return;

  syncNavBadgesFromData(data);
  renderGlobalsChips(globalsEl, data.globals);

  if (badgeEl) {
    const refMs = parseTimestampMs(data.generatedAt) || Date.now();
    const ongoing = (Array.isArray(data.disruptions) ? data.disruptions : []).filter((d) => d.ongoing).length;
    const recent = (Array.isArray(data.alerts) ? data.alerts : []).filter((a) => isRecentAlert(a, refMs)).length;
    const count = ongoing + recent;
    if (count > 0) {
      badgeEl.hidden = false;
      badgeEl.textContent = String(count);
      badgeEl.className = ongoing > 0 ? 'snap-tab-badge is-red mono' : 'snap-tab-badge is-amber mono';
    } else {
      badgeEl.hidden = true;
    }
  }
  if (seizuresBadgeEl) {
    const seizureCount = countSeizedAsns(Array.isArray(data.seizures) ? data.seizures : []);
    if (seizureCount > 0) {
      seizuresBadgeEl.hidden = false;
      seizuresBadgeEl.textContent = String(seizureCount);
      seizuresBadgeEl.className = 'snap-tab-badge is-amber mono';
    } else {
      seizuresBadgeEl.hidden = true;
    }
  }
}

export async function initTelemetryPage(pageId) {
  const page = PAGES[pageId] || PAGES.disruptions;
  if (page.dot) {
    document.body.style.setProperty('--page-accent', page.dot);
  }
  const summaryEl = document.getElementById('telemetry-summary');
  const contentEl = document.getElementById('telemetry-content');
  const refsEl = document.getElementById('telemetry-refs');
  const refreshEl = document.getElementById('telemetry-refresh');
  const globalsEl = document.getElementById('telemetry-globals');

  renderReferencesStrip(refsEl, page);
  renderSkeleton(contentEl);

  let data = await fetchSnapshot();
  if (!data) {
    if (summaryEl) summaryEl.hidden = true;
    if (refreshEl) refreshEl.textContent = 'Snapshot temporarily unavailable.';
    if (contentEl) {
      contentEl.replaceChildren(
        renderEmpty('Could not load the latest collector snapshot. Refresh in a moment or check the live stream.'),
      );
    }
    return;
  }

  function renderPage({ preserveQuery = false } = {}) {
    const prevInput = preserveQuery ? contentEl?.querySelector('.snap-search') : null;
    const savedQuery = prevInput ? prevInput.value : '';

    const renderer = RENDERERS[page.id];
    const result = renderer ? renderer(data, page) : { summary: [], body: renderEmpty('No data available.') };
    renderSummaryRail(summaryEl, result.summary);
    if (contentEl) {
      contentEl.replaceChildren(result.body);
    }
    renderGlobalsChips(globalsEl, data.globals);
    syncNavBadgesFromData(data);

    if (savedQuery && contentEl) {
      const nextInput = contentEl.querySelector('.snap-search');
      if (nextInput) {
        nextInput.value = savedQuery;
        nextInput.dispatchEvent(new Event('input'));
      }
    }
  }

  renderPage();

  const widget = createRefreshWidget(refreshEl, {
    showButton: true,
    async onRefresh(manual) {
      widget?.setFetching(true);
      const next = await fetchSnapshot({ bustCache: true });
      widget?.setFetching(false);
      if (next) {
        const isFresh = next.generatedAt !== data.generatedAt;
        data = next;
        if (isFresh) {
          renderPage({ preserveQuery: true });
        } else {
          renderGlobalsChips(globalsEl, data.globals);
          syncNavBadgesFromData(data);
        }
        widget?.updateData(data, { isFreshUpdate: isFresh || manual });
      } else {
        widget?.updateData(data);
      }
    },
  });
  widget?.updateData(data);
}
