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
  if (s === 'HIJACK' || raw === 5) return { label: 'BGP Hijack', cls: 'is-red' };
  if (s === 'ROUTE_LEAK' || raw === 4) return { label: 'Route Leak', cls: 'is-red' };
  if (s === 'OUTAGE' || raw === 3) return { label: 'Outage', cls: 'is-red' };
  if (s === 'FLAP' || raw === 2) return { label: 'Link Flap', cls: 'is-amber' };
  if (s === 'HUNTING' || raw === 6) return { label: 'Path Hunting', cls: 'is-purple' };
  if (s === 'DDOS_MITIGATION' || raw === 7) return { label: 'DDoS Mitigation', cls: 'is-purple' };
  return { label: s || 'BGP Alert', cls: 'is-cyan' };
}

const TABS = [
  {
    id: 'disruptions',
    label: 'Alerts',
    dot: '#f25563',
    placeholder: 'Filter alerts by network, ASN, or country...',
    explainer:
      'Verified internet outages from Cloudflare Radar alongside automated routing alerts spotted in RIPE RIS and RouteViews feeds (route leaks, hijacks, and sudden prefix drops).',
    references: [
      { label: 'Cloudflare Radar Outage Center', href: 'https://radar.cloudflare.com/outage-center' },
      { label: 'RIPE NCC RIS Live', href: 'https://ris-live.ripe.net/' },
      { label: 'BGP Guide (bgp.kmcd.dev)', href: 'https://bgp.kmcd.dev/' },
    ],
  },
  {
    id: 'flappiest',
    label: 'Flappy Networks',
    dot: '#f5a63d',
    placeholder: 'Filter by ASN, network, or prefix...',
    explainer:
      'Networks ranked by confirmed route flaps over five minutes. Two collectors must each observe a prefix withdraw and return three times in three minutes.',
    references: [
      { label: 'RFC 2439: BGP Route Flap Damping', href: 'https://datatracker.ietf.org/doc/html/rfc2439' },
      { label: 'BGP Routing Guide (bgp.kmcd.dev)', href: 'https://bgp.kmcd.dev/' },
    ],
  },
  {
    id: 'ddos',
    label: 'DDoS Mitigation',
    dot: '#b388ff',
    placeholder: 'Filter by ASN, network, or prefix...',
    explainer:
      'BGP blackhole community tags (RFC 7999) asking upstream peers to drop attack traffic before it saturates a link. Each prefix is counted once.',
    references: [
      { label: 'RFC 7999: BLACKHOLE Community', href: 'https://datatracker.ietf.org/doc/html/rfc7999' },
      { label: 'Cloudflare: BGP Blackhole Routing', href: 'https://www.cloudflare.com/learning/ddos/glossary/ddos-blackhole-routing/' },
    ],
  },
  {
    id: 'seizures',
    label: 'Seizures',
    dot: '#f6c453',
    placeholder: 'Filter by ASN, network, IP block, country, or agency...',
    explainer:
      'Courts and law enforcement dismantle bulletproof hosting or botnet infrastructure by seizing IP allocations at Regional Internet Registries. Agencies then re-announce those prefixes from a government ASN into a sinkhole, cutting off operators while capturing or dropping traffic.',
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
  {
    id: 'vulnerabilities',
    label: 'CVEs',
    dot: '#f47295',
    placeholder: 'Filter by CVE ID, vendor, or product...',
    explainer:
      'Recent additions to CISA’s Known Exploited Vulnerabilities (KEV) catalog, tracking flaws actively abused in the wild alongside weekly severity trends.',
    references: [
      { label: 'CISA KEV Catalog', href: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog' },
      { label: 'NIST National Vulnerability Database', href: 'https://nvd.nist.gov/' },
    ],
  },
  {
    id: 'volatility',
    label: 'Regional Volatility',
    dot: '#f4704f',
    placeholder: 'Filter by country or ISO code...',
    explainer:
      'Countries ranked by the share of announced prefixes experiencing unusual routing churn from power outages, fiber cuts, or maintenance.',
    references: [
      { label: 'RIPE NCC Routing Information Service', href: 'https://www.ripe.net/analyse/internet-measurements/routing-information-service-ris/' },
      { label: 'University of Oregon RouteViews', href: 'https://www.routeviews.org/' },
    ],
  },
  {
    id: 'rpki',
    label: 'RPKI Security',
    dot: '#2fd997',
    placeholder: 'Filter by country or ISO code...',
    explainer:
      'Resource Public Key Infrastructure (RPKI) uses cryptographic Route Origin Authorizations (ROAs) to verify whether an ASN is authorized to announce a prefix.',
    references: [
      { label: 'RFC 6480: RPKI Architecture', href: 'https://datatracker.ietf.org/doc/html/rfc6480' },
      { label: 'Cloudflare: What is RPKI?', href: 'https://www.cloudflare.com/learning/network-layer/what-is-rpki/' },
      { label: 'NIST RPKI Monitor', href: 'https://rpki-monitor.antd.nist.gov/' },
    ],
  },
  {
    id: 'ipv6',
    label: 'IPv6 Adoption',
    dot: '#7b9dff',
    placeholder: 'Filter by country or ISO code...',
    explainer:
      'Share of globally routed prefixes using IPv6 versus IPv4 by country. Adoption varies sharply by regional carrier policy and address scarcity.',
    references: [
      { label: 'RFC 8200: IPv6 Specification', href: 'https://datatracker.ietf.org/doc/html/rfc8200' },
      { label: 'APNIC Labs IPv6 Measurements', href: 'https://stats.labs.apnic.net/ipv6' },
      { label: 'Google IPv6 Statistics', href: 'https://www.google.com/intl/en/ipv6/statistics.html' },
    ],
  },
  {
    id: 'backbone',
    label: 'Internet Backbone',
    dot: '#58ccf5',
    placeholder: 'Filter by city, country, or region...',
    explainer:
      'Regional peering exchange capacity, colocation facilities, and submarine fiber cable landings carrying intercontinental traffic.',
    cta: {
      title: 'map.kmcd.dev ↗',
      subtitle: 'Interactive submarine cable & IXP map',
      href: 'https://map.kmcd.dev/',
    },
    references: [
      { label: 'PeeringDB (Global IXPs & Facilities)', href: 'https://www.peeringdb.com/' },
      { label: 'TeleGeography Submarine Cable Map', href: 'https://www.submarinecablemap.com/' },
    ],
  },
];

function renderEmpty(text) {
  return el('p', 'snap-empty', text);
}

/**
 * Wraps a list/table body with a filter input, live row count, and scrollable viewport.
 */
function buildFilterableView({ totalCount, placeholder, emptyText, renderContent }) {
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

  const container = el('div', 'snap-view');
  const toolbar = el('div', 'snap-toolbar');
  const searchWrap = el('div', 'snap-search-wrap');
  const input = el('input', 'snap-search');
  input.type = 'search';
  input.placeholder = placeholder || 'Filter...';
  input.setAttribute('aria-label', placeholder || 'Filter rows');
  searchWrap.append(buildSearchIcon(), input);
  const countEl = el('span', 'snap-count mono');
  toolbar.append(searchWrap, countEl);

  const scrollWrap = el('div', 'snap-scroll-wrap');
  const scroller = el('div', 'snap-scroll');
  scrollWrap.append(scroller);

  function syncScrollFade() {
    const canScroll = scroller.scrollHeight - scroller.clientHeight > 6;
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
    scrollWrap.classList.toggle('has-more', canScroll && !atBottom);
  }
  scroller.addEventListener('scroll', syncScrollFade, { passive: true });

  function update(rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    const { node, matchedCount } = renderContent(q);
    countEl.textContent = q
      ? `${matchedCount.toLocaleString('en-US')} / ${totalCount.toLocaleString('en-US')}`
      : `${totalCount.toLocaleString('en-US')} total`;
    if (matchedCount === 0) {
      scroller.replaceChildren(renderEmpty(q ? `No matches for "${rawQuery.trim()}".` : emptyText));
    } else {
      scroller.replaceChildren(node);
    }
    scroller.scrollTop = 0;
    requestAnimationFrame(syncScrollFade);
  }

  input.addEventListener('input', () => update(input.value));
  update('');

  if (totalCount > 5) {
    container.append(toolbar, scrollWrap);
  } else {
    container.append(scrollWrap);
  }
  return container;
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

function renderDisruptionsAndAlerts(data, tab) {
  const outages = Array.isArray(data.disruptions) ? data.disruptions : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const refMs = parseTimestampMs(data.generatedAt) || Date.now();
  const totalCount = outages.length + alerts.length;

  if (totalCount === 0) {
    return renderEmpty('No active disruptions or recent BGP routing alerts in this snapshot.');
  }

  return buildFilterableView({
    totalCount,
    placeholder: tab.placeholder,
    emptyText: 'No active disruptions or recent BGP routing alerts.',
    renderContent(q) {
      const filteredOutages = q
        ? outages.filter((item) => {
            const hay = [
              item.scope,
              item.asName,
              item.outageCause,
              item.description,
              item.country,
              countryName(item.country),
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            return hay.includes(q);
          })
        : outages;

      const filteredAlerts = q
        ? alerts.filter((a) => {
            const badge = formatAlertClass(a.classification);
            const hay = [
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
              .toLowerCase();
            return hay.includes(q);
          })
        : alerts;

      const matchedCount = filteredOutages.length + filteredAlerts.length;
      const stack = el('div', 'snap-combined-stack');

      if (filteredOutages.length > 0) {
        const block = el('div', 'snap-subblock');
        const subhead = el('div', 'snap-subhead');
        subhead.append(
          el('h4', 'snap-subhead-title', 'Verified Outages'),
          el('span', 'snap-pill is-red mono', String(filteredOutages.length)),
        );
        block.append(subhead);

        const list = el('div', 'snap-card-list');
        for (const item of filteredOutages) {
          const card = el('article', 'snap-event-card');
          const head = el('div', 'snap-event-head');
          const title = el('h5', 'snap-event-title', item.scope || item.asName || 'Internet Outage');
          const badges = el('div', 'snap-badges');
          badges.append(
            item.ongoing
              ? el('span', 'snap-pill is-red', 'Ongoing')
              : el('span', 'snap-pill is-muted', 'Resolved'),
          );
          if (item.outageCause) {
            badges.append(el('span', 'snap-pill is-amber', formatOutageCause(item.outageCause)));
          }
          head.append(title, badges);
          card.append(head);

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
        stack.append(block);
      }

      if (filteredAlerts.length > 0) {
        const block = el('div', 'snap-subblock');
        const subhead = el('div', 'snap-subhead');
        subhead.append(
          el('h4', 'snap-subhead-title', 'Automated BGP Alerts (Past 24h)'),
          el('span', 'snap-pill is-amber mono', String(filteredAlerts.length)),
        );
        block.append(subhead);

        const table = el('table', 'snap-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Type', ''],
          ['Target', ''],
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
          const tdType = el('td');
          const typeWrap = el('div', 'snap-badges');
          typeWrap.append(el('span', `snap-pill ${badge.cls}`, badge.label));
          if (isRecentAlert(a, refMs)) {
            typeWrap.append(el('span', 'snap-pill is-red', 'Recent'));
          }
          tdType.append(typeWrap);

          const targetParts = [];
          if (a.asName) targetParts.push(a.asName);
          if (a.asn) targetParts.push(`AS${a.asn}`);
          if (a.organization && !a.asName) targetParts.push(a.organization);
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
          if ((a.asName || a.organization) && locParts.length > 0) {
            tdTarget.append(el('div', 'snap-sub-line', locParts.join(', ')));
          }

          tr.append(
            tdType,
            tdTarget,
            el('td', 'is-num mono', formatAlertImpact(a)),
            el('td', 'is-num mono snap-muted', fmtRelativeTime(a.timestamp) || '--'),
          );
          tbody.append(tr);
        }
        table.append(tbody);
        block.append(table);
        stack.append(block);
      }

      return { node: stack, matchedCount };
    },
  });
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

function renderSeizures(data, tab) {
  const seizures = Array.isArray(data.seizures) ? data.seizures : [];
  const dnsObj = data.dnsSeizures && typeof data.dnsSeizures === 'object' ? data.dnsSeizures : {};
  const dnsAgencies = Array.isArray(dnsObj.agencies) ? dnsObj.agencies : [];
  const dnsDomains = Array.isArray(dnsObj.domains) ? dnsObj.domains : [];
  const totalDnsDomains = dnsAgencies.reduce((acc, a) => acc + Number(a.domainCount || 0), 0);
  if (!seizures.length && !dnsAgencies.length) {
    return renderEmpty('No active law enforcement BGP or DNS seizures in this snapshot.');
  }

  const seizedAsnCount = countSeizedAsns(seizures);
  const totalPrefixes = seizures.reduce((acc, s) => acc + Number(s.prefixCount || 0), 0);
  const totalIpv4Ips = seizures.reduce((acc, s) => acc + Number(s.ipv4Ips || 0), 0);
  const uniqueCountries = new Set();
  for (const s of seizures) {
    for (const cc of Array.isArray(s.countries) ? s.countries : []) {
      const clean = String(cc || '').trim().toUpperCase();
      if (clean) uniqueCountries.add(clean);
    }
  }

  // Group seized IP blocks under each affected network (and any unattributed remainder)
  const networkRows = [];
  let totalDetailedPrefixes = 0;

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

    totalDetailedPrefixes += normalizedPrefixes.length;

    const prefixesByAsn = new Map();
    for (const p of normalizedPrefixes) {
      const list = prefixesByAsn.get(p.formerAsn);
      if (list) {
        list.push(p);
      } else {
        prefixesByAsn.set(p.formerAsn, [p]);
      }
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
        isUnattributed: false,
        isAgencyFallback: true,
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

  const expandedKeys = new Set();

  const frag = document.createDocumentFragment();
  const kpis = el('div', 'snap-kpi-row');
  const kpiItems = [
    ['Seized ASNs', fmtShort(seizedAsnCount)],
    ['Seized Prefixes', fmtShort(totalPrefixes)],
    ['IPv4 Addresses', fmtShort(totalIpv4Ips)],
    ['Former Countries', fmtShort(uniqueCountries.size)],
  ];
  if (totalDnsDomains > 0) {
    kpiItems.push(['DNS Domains', fmtShort(totalDnsDomains)]);
  }
  for (const [k, v] of kpiItems) {
    const box = el('div', 'snap-kpi');
    box.append(el('span', 'snap-kpi-val mono', v), el('span', 'snap-kpi-key', k));
    kpis.append(box);
  }
  frag.append(kpis);

  function prefixMatchesQuery(p, q) {
    const hay = [p.cidr, p.country, p.country ? countryName(p.country) : '', p.city]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  }

  function networkMetaMatchesQuery(n, q) {
    const hay = [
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
      .toLowerCase();
    return hay.includes(q);
  }

  function buildPrefixDetailRow(n, visiblePrefixes, q) {
    const detailTr = el('tr', 'snap-detail-row');
    detailTr.id = `seizure-blocks-${n.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const td = el('td', 'snap-detail-cell');
    td.colSpan = 6;

    const panel = el('div', 'snap-detail-panel');
    const bar = el('div', 'snap-detail-bar');
    const countLabel =
      q && visiblePrefixes.length !== n.prefixes.length
        ? `${visiblePrefixes.length.toLocaleString('en-US')} matching of ${n.prefixes.length.toLocaleString('en-US')} seized IP blocks`
        : `${visiblePrefixes.length.toLocaleString('en-US')} seized IP ${visiblePrefixes.length === 1 ? 'block' : 'blocks'}`;
    bar.append(el('span', 'snap-detail-title mono', countLabel));

    const rowCountries = new Set();
    for (const p of visiblePrefixes) {
      if (p.country) rowCountries.add(p.country);
    }
    if (rowCountries.size > 0) {
      bar.append(
        el(
          'span',
          'snap-detail-meta mono',
          `${rowCountries.size} ${rowCountries.size === 1 ? 'country' : 'countries'}`,
        ),
      );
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

  frag.append(
    buildFilterableView({
      totalCount: totalDetailedPrefixes || networkRows.length,
      placeholder: tab.placeholder,
      emptyText: 'No matching seized networks or IP blocks.',
      renderContent(q) {
        const entries = [];
        let matchedBlocks = 0;

        for (const n of networkRows) {
          if (!q) {
            entries.push({
              net: n,
              visiblePrefixes: n.prefixes,
              autoExpand: false,
            });
            matchedBlocks += n.prefixes.length;
            continue;
          }

          const metaHit = networkMetaMatchesQuery(n, q);
          const matchingPrefixes = n.prefixes.filter((p) => prefixMatchesQuery(p, q));
          if (metaHit || matchingPrefixes.length > 0) {
            const visiblePrefixes = matchingPrefixes.length > 0 ? matchingPrefixes : n.prefixes;
            entries.push({
              net: n,
              visiblePrefixes,
              autoExpand: matchingPrefixes.length > 0 && !metaHit,
            });
            matchedBlocks += visiblePrefixes.length || 1;
          }
        }

        const netBlock = el('div', 'snap-subblock');
        const subhead = el('div', 'snap-subhead');
        subhead.append(
          el('h4', 'snap-subhead-title', 'BGP IP Seizures · Affected Networks'),
          el('span', 'snap-pill is-amber mono', String(entries.length)),
        );
        netBlock.append(subhead);

        const tableWrap = el('div', 'snap-table-wrap');
        const table = el('table', 'snap-table snap-seizure-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Network', ''],
          ['Blocks Seized', 'is-num'],
          ['IPv4 IPs', 'is-num'],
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
          }

          const pctStr =
            n.seizedPct !== null
              ? `${n.seizedPct >= 99.5 ? '100' : Math.round(n.seizedPct)}%`
              : '';
          const blocksText =
            n.totalBlocks > 0
              ? `${fmtShort(n.seizedBlocks)} / ${fmtShort(n.totalBlocks)} (${pctStr})`
              : pctStr
                ? `${fmtShort(n.seizedBlocks)} (${pctStr})`
                : fmtShort(n.seizedBlocks);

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
            el('td', 'is-num mono snap-accent-amber', blocksText),
            el('td', 'is-num mono', n.ipv4Ips > 0 ? fmtShort(n.ipv4Ips) : '--'),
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
              if (!detailTr.isConnected) {
                tr.after(detailTr);
              }
            } else if (detailTr && detailTr.isConnected) {
              detailTr.remove();
            }
          }

          function handleToggle() {
            const nextOpen = !open;
            if (nextOpen) {
              expandedKeys.add(n.key);
            } else {
              expandedKeys.delete(n.key);
            }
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
        netBlock.append(tableWrap);

        const wrapEl = el('div', 'snap-combined-stack');
        if (entries.length > 0) {
          wrapEl.append(netBlock);
        }

        let matchedDnsCount = 0;
        if (dnsAgencies.length > 0) {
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
              matchedDnsCount += Number(a.domainCount || agencyDomains.length);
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
              matchedDnsCount += matchedDoms.length > 0 ? matchedDoms.length : Number(a.domainCount || 1);
            }
          }

          if (dnsEntries.length > 0) {
            const dnsBlock = el('div', 'snap-subblock');
            const dnsHead = el('div', 'snap-subhead');
            const zonesNote =
              Number(dnsObj.zonesScanned || 0) > 0
                ? ` · ${Number(dnsObj.zonesScanned)} zones`
                : '';
            dnsHead.append(
              el('h4', 'snap-subhead-title', `DNS Domain Seizures · ICANN CZDS${zonesNote}`),
              el('span', 'snap-pill is-cyan mono', fmtShort(totalDnsDomains)),
            );
            dnsBlock.append(dnsHead);

            const dnsTableWrap = el('div', 'snap-table-wrap');
            const dnsTable = el('table', 'snap-table snap-seizure-table');
            const dnsThead = el('thead');
            const dnsHr = el('tr');
            for (const [label, cls] of [
              ['Seizing Agency', ''],
              ['Domains', 'is-num'],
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

              const tldStr =
                Array.isArray(a.tlds) && a.tlds.length
                  ? a.tlds.slice(0, 5).map((t) => `.${t}`).join('  ')
                  : '--';

              const tdAct = el('td', 'is-action');
              const btn = el('button', 'snap-expand-btn');
              btn.type = 'button';
              btn.setAttribute('aria-controls', dId);
              const lbl = el('span', 'snap-expand-label');
              btn.append(lbl, buildChevronIcon());
              tdAct.append(btn);

              dtr.append(
                tdAg,
                el('td', 'is-num mono snap-accent-cyan', fmtShort(Number(a.domainCount || 0))),
                el('td', 'mono snap-muted snap-nowrap', tldStr),
                tdAct,
              );

              let domDetailTr = null;
              let isOpen = false;
              const formatTrafficRank = (rank) => {
                const r = Number(rank || 0);
                if (!r) return '';
                if (r < 10_000) return `#${r.toLocaleString('en-US')}`;
                if (r < 100_000) return `#${(r / 1000).toFixed(1)}K`;
                return `#${Math.round(r / 1000)}K`;
              };
              const setDnsOpen = (next) => {
                isOpen = next;
                dtr.classList.toggle('is-expanded', isOpen);
                btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
                lbl.textContent = isOpen
                  ? 'Hide'
                  : de.domains.length > 0
                    ? `Top ${de.domains.length}`
                    : 'Details';
                if (isOpen) {
                  if (!domDetailTr) {
                    domDetailTr = el('tr', 'snap-detail-row');
                    domDetailTr.id = dId;
                    const td = el('td', 'snap-detail-cell');
                    td.colSpan = 4;
                    const panel = el('div', 'snap-detail-panel');
                    const bar = el('div', 'snap-detail-bar');
                    const totalAgCount = Number(a.domainCount || de.domains.length);
                    const shownCount = de.domains.length;
                    const elidedCount = Math.max(0, totalAgCount - shownCount);
                    const barTitle =
                      shownCount > 0
                        ? `${shownCount.toLocaleString('en-US')} top-traffic ${shownCount === 1 ? 'domain' : 'domains'} · Tranco Top 1M`
                        : 'No seized domains in Tranco Top 1M';
                    bar.append(el('span', 'snap-detail-title mono', barTitle));
                    if (Array.isArray(a.nameservers) && a.nameservers.length > 0) {
                      bar.append(el('span', 'snap-detail-meta mono', a.nameservers[0]));
                    }
                    panel.append(bar);
                    if (shownCount > 0) {
                      const sc = el('div', 'snap-detail-scroll');
                      const grid = el('div', 'snap-domain-grid');
                      for (const dom of de.domains) {
                        const cell = el('div', 'snap-domain-item');
                        const main = el('div', 'snap-domain-main');
                        const rankLabel = formatTrafficRank(dom.trafficRank);
                        if (rankLabel) {
                          const rankEl = el('span', 'snap-domain-rank mono', rankLabel);
                          rankEl.title = `Tranco Top 1M rank #${Number(dom.trafficRank).toLocaleString('en-US')}`;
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
                    if (!q && elidedCount > 0) {
                      const elidedText =
                        shownCount > 0
                          ? `+ ${elidedCount.toLocaleString('en-US')} lower-traffic seized ${elidedCount === 1 ? 'domain' : 'domains'} elided (outside Tranco Top 1M)`
                          : `${totalAgCount.toLocaleString('en-US')} seized ${totalAgCount === 1 ? 'domain' : 'domains'} elided (none in Tranco Top 1M)`;
                      panel.append(el('div', 'snap-domain-elided mono', elidedText));
                    } else if (shownCount === 0) {
                      panel.append(
                        el('p', 'snap-detail-empty', 'No matching Tranco Top 1M domains for this agency.'),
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
            dnsBlock.append(dnsTableWrap);
            dnsBlock.append(
              el(
                'p',
                'snap-czds-note',
                'Aggregate counts derived from ICANN CZDS zone files; listed domains cross-referenced with Tranco Top 1M. Not for unsolicited messaging or automated registry queries.',
              ),
            );
            wrapEl.append(dnsBlock);
          }
        }

        const bgpMatched = totalDetailedPrefixes > 0 ? matchedBlocks : entries.length;
        return {
          node: wrapEl,
          matchedCount: bgpMatched + matchedDnsCount,
        };
      },
    }),
  );
  return frag;
}

function renderFlappiest(data, tab) {
  const fl = data.flappiest || {};
  const nets = Array.isArray(fl.networks) ? fl.networks : [];
  if (!nets.length) return renderEmpty('No networks currently meet the flapping threshold.');

  return buildFilterableView({
    totalCount: nets.length,
    placeholder: tab.placeholder,
    emptyText: 'No networks currently meet the flapping threshold.',
    renderContent(q) {
      const indexed = nets.map((net, idx) => ({ net, rank: idx + 1 }));
      const filtered = q
        ? indexed.filter(({ net }) => {
            const hay = [`AS${net.asn}`, net.networkName, net.prefix].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(q);
          })
        : indexed;

      const table = el('table', 'snap-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['#', 'is-num'],
        ['Network', ''],
        ['Flaps (5m)', 'is-num'],
        ['Flaps (24h)', 'is-num'],
        ['Streak', 'is-num'],
      ]) {
        hr.append(el('th', cls, label));
      }
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      for (const { net, rank } of filtered) {
        const tr = el('tr');
        const tdNet = el('td');
        const asnLabel = `AS${net.asn}`;
        const hasName = net.networkName && net.networkName !== asnLabel;
        const line1 = el('div', 'snap-cell-primary');
        line1.append(el('span', '', hasName ? net.networkName : asnLabel));
        if (hasName) line1.append(el('span', 'snap-sub-inline mono', asnLabel));
        tdNet.append(line1);
        if (net.prefix) tdNet.append(el('div', 'snap-sub-line mono', net.prefix));

        const flaps5m = Math.round(Number(net.eventRate || 0) * 300);
        tr.append(
          el('td', 'is-num mono snap-muted', String(rank)),
          tdNet,
          el('td', 'is-num mono snap-accent-amber', fmtShort(flaps5m)),
          el('td', 'is-num mono', fmtShort(net.flapCount)),
          el('td', 'is-num mono snap-muted', net.flappingSince ? fmtDuration(net.flappingSince) : '--'),
        );
        tbody.append(tr);
      }
      table.append(tbody);
      return { node: table, matchedCount: filtered.length };
    },
  });
}

function renderDdos(data, tab) {
  const ddos = data.ddos || {};
  const networks = Array.isArray(ddos.networks) ? ddos.networks : [];
  if (!networks.length) {
    return renderEmpty('No active BGP blackhole mitigations observed in this window.');
  }

  const frag = document.createDocumentFragment();
  const bd = ddos.breakdown;
  if (bd || ddos.prefixCount) {
    const kpis = el('div', 'snap-kpi-row');
    const items = [
      ['Blackholed Prefixes', fmtShort(ddos.prefixCount || 0)],
      ['Active Origin ASNs', fmtShort(networks.length)],
      ...(bd?.singleIpPrefixes ? [['Host /32 & /128', fmtShort(bd.singleIpPrefixes)]] : []),
      ...(bd?.blockPrefixes ? [['Address Blocks', fmtShort(bd.blockPrefixes)]] : []),
    ];
    for (const [k, v] of items) {
      const box = el('div', 'snap-kpi');
      box.append(el('span', 'snap-kpi-val mono', v), el('span', 'snap-kpi-key', k));
      kpis.append(box);
    }
    frag.append(kpis);
  }

  frag.append(
    buildFilterableView({
      totalCount: networks.length,
      placeholder: tab.placeholder,
      emptyText: 'No active BGP blackhole mitigations observed.',
      renderContent(q) {
        const filtered = q
          ? networks.filter((net) => {
              const cidrs = (net.recentPrefixes || []).map((p) => p.cidr).join(' ');
              const hay = [`AS${net.asn}`, net.asName, cidrs].filter(Boolean).join(' ').toLowerCase();
              return hay.includes(q);
            })
          : networks;

        const table = el('table', 'snap-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Origin Network', ''],
          ['Prefixes', 'is-num'],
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
          const firstCidr = net.recentPrefixes?.[0]?.cidr;
          if (firstCidr) tdNet.append(el('div', 'snap-sub-line mono', firstCidr));

          tr.append(
            tdNet,
            el('td', 'is-num mono snap-accent-purple', fmtShort(net.prefixCount)),
            el('td', 'is-num mono', fmtShort(net.ipv4PrefixCount)),
            el('td', 'is-num mono', fmtShort(net.ipv6PrefixCount)),
          );
          tbody.append(tr);
        }
        table.append(tbody);
        return { node: table, matchedCount: filtered.length };
      },
    }),
  );
  return frag;
}

function renderVulnerabilities(data, tab) {
  const vulns = data.vulnerabilities || {};
  const items = Array.isArray(vulns.items) ? vulns.items : [];
  if (!items.length) return renderEmpty('No recent CISA KEV entries in this snapshot.');

  return buildFilterableView({
    totalCount: items.length,
    placeholder: tab.placeholder,
    emptyText: 'No recent CISA KEV entries in this snapshot.',
    renderContent(q) {
      const filtered = q
        ? items.filter((v) => {
            const hay = [v.cveId, v.vendorProject, v.product, v.name, v.dateAdded]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            return hay.includes(q);
          })
        : items;

      const table = el('table', 'snap-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [label, cls] of [
        ['CVE', ''],
        ['Vendor & Vulnerability', ''],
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
        const tdId = el('td', 'mono');
        const link = el('a', 'snap-ext-link', v.cveId || 'CVE');
        link.href = `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(v.cveId || '')}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdId.append(link);

        const tdDesc = el('td');
        const title = [v.vendorProject, v.product].filter(Boolean).join(' ');
        tdDesc.append(el('div', 'snap-cell-primary', title || v.name || 'Vulnerability'));
        if (v.name && title) tdDesc.append(el('div', 'snap-sub-line', v.name));

        const score = typeof v.cvssScore === 'number' ? v.cvssScore : null;
        const tdScore = el('td', 'is-num');
        if (score !== null) {
          const cls = score >= 9 ? 'is-red' : score >= 7 ? 'is-amber' : 'is-cyan';
          tdScore.append(el('span', `snap-pill ${cls} mono`, score.toFixed(1)));
        } else {
          tdScore.append(el('span', 'snap-muted mono', '--'));
        }

        tr.append(tdId, tdDesc, tdScore, el('td', 'is-num mono snap-muted', v.dateAdded || '--'));
        tbody.append(tr);
      }
      table.append(tbody);
      return { node: table, matchedCount: filtered.length };
    },
  });
}

function renderFilterableBarTable(rows, { placeholder, valueFmt, barColor, secondaryFmt, maxFixed }) {
  if (!rows.length) return renderEmpty('No regional data available in this snapshot.');
  const indexed = rows.map((r, idx) => ({ ...r, rank: idx + 1 }));
  const maxVal = maxFixed || Math.max(0.1, ...rows.map((r) => r.value));

  return buildFilterableView({
    totalCount: indexed.length,
    placeholder,
    emptyText: 'No regional data available in this snapshot.',
    renderContent(q) {
      const filtered = q
        ? indexed.filter((r) => {
            const hay = `${r.label} ${r.code || ''}`.toLowerCase();
            return hay.includes(q);
          })
        : indexed;

      const list = el('div', 'snap-bar-list');
      for (const r of filtered) {
        const row = el('div', 'snap-bar-row');
        const rank = el('span', 'snap-bar-rank mono', String(r.rank));
        const label = el('div', 'snap-bar-label');
        label.append(el('span', 'snap-cell-primary', r.label));
        if (r.code) label.append(el('span', 'snap-sub-inline mono', r.code));
        if (secondaryFmt) label.append(el('span', 'snap-sub-inline mono', secondaryFmt(r)));

        const track = el('div', 'snap-bar-track');
        const fill = el('div', 'snap-bar-fill');
        fill.style.width = `${Math.max(1.5, Math.min(100, (r.value / maxVal) * 100)).toFixed(1)}%`;
        fill.style.background = barColor;
        track.append(fill);

        const val = el('span', 'snap-bar-val mono', valueFmt(r.value));
        row.append(rank, label, track, val);
        list.append(row);
      }
      return { node: list, matchedCount: filtered.length };
    },
  });
}

function renderVolatility(data, tab) {
  const countries = Array.isArray(data.volatility?.countries) ? data.volatility.countries : [];
  return renderFilterableBarTable(
    countries.map((c) => ({
      label: countryName(c.countryCode),
      code: c.countryCode,
      value: Number(c.percentage || 0),
      events: c.eventCount,
      total: c.totalCount,
    })),
    {
      placeholder: tab.placeholder,
      valueFmt: (v) => `${v.toFixed(1)}%`,
      barColor: 'linear-gradient(90deg, rgba(255,107,74,0.85), rgba(255,160,51,0.9))',
      secondaryFmt: (r) => `${fmtShort(r.events)} / ${fmtShort(r.total)}`,
    },
  );
}

function renderRpki(data, tab) {
  const r = data.rpki || {};
  const v4Total = (r.validIpv4 || 0) + (r.invalidIpv4 || 0) + (r.notFoundIpv4 || 0);
  const v6Total = (r.validIpv6 || 0) + (r.invalidIpv6 || 0) + (r.notFoundIpv6 || 0);

  const frag = document.createDocumentFragment();
  if (v4Total > 0 || v6Total > 0) {
    const meters = el('div', 'snap-rpki-meters');
    for (const [label, valid, invalid, notFound, total] of [
      ['Global IPv4', r.validIpv4 || 0, r.invalidIpv4 || 0, r.notFoundIpv4 || 0, v4Total],
      ['Global IPv6', r.validIpv6 || 0, r.invalidIpv6 || 0, r.notFoundIpv6 || 0, v6Total],
    ]) {
      if (total <= 0) continue;
      const vp = (valid / total) * 100;
      const ip = (invalid / total) * 100;
      const np = (notFound / total) * 100;

      const box = el('div', 'snap-rpki-box');
      const head = el('div', 'snap-rpki-head');
      head.append(
        el('span', 'snap-cell-primary', label),
        el('span', 'mono snap-accent-green', `${vp.toFixed(1)}% valid`),
      );
      const bar = el('div', 'snap-stacked-bar');
      const segV = el('div', 'snap-seg-valid');
      segV.style.width = `${vp.toFixed(2)}%`;
      const segN = el('div', 'snap-seg-unknown');
      segN.style.width = `${np.toFixed(2)}%`;
      const segI = el('div', 'snap-seg-invalid');
      segI.style.width = `${ip.toFixed(2)}%`;
      bar.append(segV, segN, segI);

      const foot = el(
        'div',
        'snap-rpki-foot mono',
        `Valid ${fmtShort(valid)} · Not Found ${fmtShort(notFound)} · Invalid ${fmtShort(invalid)}`,
      );
      box.append(head, bar, foot);
      meters.append(box);
    }
    frag.append(meters);
  }

  const countries = Array.isArray(r.countries)
    ? r.countries
    : Array.isArray(r.topCountries)
      ? r.topCountries
      : [];

  frag.append(
    renderFilterableBarTable(
      countries.map((c) => ({
        label: countryName(c.countryCode),
        code: c.countryCode,
        value: Number(c.validPct || 0),
        total: c.total,
      })),
      {
        placeholder: tab.placeholder,
        maxFixed: 100,
        valueFmt: (v) => `${v.toFixed(1)}%`,
        barColor: 'linear-gradient(90deg, rgba(0,245,160,0.75), rgba(95,212,255,0.85))',
        secondaryFmt: (row) => `${fmtShort(row.total)} prefixes`,
      },
    ),
  );
  return frag;
}

function renderIpv6(data, tab) {
  const g = data.globals || {};
  const total = (g.ipv4PrefixCount || 0) + (g.ipv6PrefixCount || 0);
  const globalPct = total > 0 ? ((g.ipv6PrefixCount || 0) / total) * 100 : 0;

  const frag = document.createDocumentFragment();
  if (total > 0) {
    const kpis = el('div', 'snap-kpi-row');
    for (const [k, v] of [
      ['Global IPv6 Prefix Share', `${globalPct.toFixed(1)}%`],
      ['IPv6 Prefixes', fmtShort(g.ipv6PrefixCount)],
      ['IPv4 Prefixes', fmtShort(g.ipv4PrefixCount)],
    ]) {
      const box = el('div', 'snap-kpi');
      box.append(el('span', 'snap-kpi-val mono', v), el('span', 'snap-kpi-key', k));
      kpis.append(box);
    }
    frag.append(kpis);
  }

  const countries = Array.isArray(data.ipv6?.countries)
    ? data.ipv6.countries
    : Array.isArray(data.ipv6?.topCountries)
      ? data.ipv6.topCountries
      : [];

  frag.append(
    renderFilterableBarTable(
      countries.map((c) => ({
        label: countryName(c.countryCode),
        code: c.countryCode,
        value: Number(c.sharePct || 0),
        v6: c.ipv6Prefixes,
      })),
      {
        placeholder: tab.placeholder,
        valueFmt: (v) => `${v.toFixed(1)}%`,
        barColor: 'linear-gradient(90deg, rgba(123,157,255,0.8), rgba(194,133,255,0.9))',
        secondaryFmt: (row) => `${fmtShort(row.v6)} IPv6`,
      },
    ),
  );
  return frag;
}

function renderBackbone(data, tab) {
  const regions = Array.isArray(data.backbone?.regions) ? data.backbone.regions : [];
  const hubs = Array.isArray(data.backbone?.hubs) ? data.backbone.hubs : [];
  if (!regions.length && !hubs.length) {
    return renderEmpty('No backbone peering data available in this snapshot.');
  }

  if (hubs.length) {
    return buildFilterableView({
      totalCount: hubs.length,
      placeholder: tab.placeholder,
      emptyText: 'No peering hubs available.',
      renderContent(q) {
        const filtered = q
          ? hubs.filter((h) => {
              const hay = [h.city, h.country, countryName(h.country), h.region]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
              return hay.includes(q);
            })
          : hubs;

        const table = el('table', 'snap-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, cls] of [
          ['Peering Hub', ''],
          ['Region', ''],
          ['Capacity', 'is-num'],
          ['Members', 'is-num'],
          ['Facilities', 'is-num'],
        ]) {
          hr.append(el('th', cls, label));
        }
        thead.append(hr);
        table.append(thead);

        const tbody = el('tbody');
        for (const h of filtered) {
          const tr = el('tr');
          tr.append(
            el('td', 'snap-cell-primary', `${h.city || ''}${h.country ? `, ${countryName(h.country)}` : ''}`),
            el('td', 'snap-muted', h.region || '--'),
            el('td', 'is-num mono snap-accent-cyan', `${Number(h.capacityTbps || 0).toFixed(1)} Tbps`),
            el('td', 'is-num mono', fmtShort(h.memberCount)),
            el('td', 'is-num mono', fmtShort(h.facilityCount)),
          );
          tbody.append(tr);
        }
        table.append(tbody);
        return { node: table, matchedCount: filtered.length };
      },
    });
  }

  const scroller = el('div', 'snap-scroll');
  const table = el('table', 'snap-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const [label, cls] of [
    ['Region', ''],
    ['Peering Capacity', 'is-num'],
    ['Submarine Cables', 'is-num'],
    ['Landing Points', 'is-num'],
  ]) {
    hr.append(el('th', cls, label));
  }
  thead.append(hr);
  table.append(thead);

  const tbody = el('tbody');
  for (const r of regions) {
    const tr = el('tr');
    tr.append(
      el('td', 'snap-cell-primary', r.region || '--'),
      el('td', 'is-num mono snap-accent-cyan', `${Number(r.peeringCapacityTbps || 0).toFixed(1)} Tbps`),
      el('td', 'is-num mono', fmtShort(r.submarineCables)),
      el('td', 'is-num mono', fmtShort(r.landingPoints)),
    );
    tbody.append(tr);
  }
  table.append(tbody);
  scroller.append(table);
  return scroller;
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
        impactedIpv4Ips: 10496,
        eventsCount: 19,
        timestamp: nowSec - 5400,
        live: false,
      },
    ],
    flappiest: {
      totalNetworks: 8,
      networks: [
        { asn: 64500, networkName: 'Example Regional ISP', eventRate: 0.45, flapCount: 812, prefix: '203.0.113.0/24', flappingSince: nowSec - 5400 },
      ],
    },
    ddos: {
      prefixCount: 312,
      breakdown: { singleIpPrefixes: 244, blockPrefixes: 68 },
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
          { cidr: '185.242.85.0/24', country: 'DE', city: 'Frankfurt', formerAsn: 209847 },
          { cidr: '91.199.212.0/24', country: 'NL', city: 'Amsterdam', formerAsn: 209847 },
          { cidr: '45.141.84.0/24', country: 'US', city: 'Ashburn', formerAsn: 33993 },
        ],
        seizedAsns: [
          { asn: 209847, name: 'WorkTitans B.V. (THE.Hosting)', prefixCount: 165, ipv4Ips: 42240, totalIpv4Ips: 42240, totalPrefixes: 165, seizedPct: 100 },
          { asn: 33993, name: 'UFO Hosting LLC', prefixCount: 24, ipv4Ips: 6144, totalIpv4Ips: 9472, totalPrefixes: 37, seizedPct: 64.9 },
        ],
        locations: [
          { city: 'Frankfurt', country: 'DE', lat: 50.11, lon: 8.68, prefixCount: 41 },
          { city: 'Amsterdam', country: 'NL', lat: 52.37, lon: 4.9, prefixCount: 34 },
          { city: 'Ashburn', country: 'US', lat: 39.04, lon: -77.49, prefixCount: 28 },
          { city: 'London', country: 'GB', lat: 51.51, lon: -0.13, prefixCount: 19 },
        ],
        evidence: ['RDAP 185.242.85.0 (netname): NL-FIOD-SEIZED-NET'],
        rdapUrls: ['https://rdap.db.ripe.net/ip/185.242.85.0'],
        firstSeenTs: nowSec - 86400,
        lastSeenTs: nowSec - 120,
      },
    ],
    vulnerabilities: {
      items: [
        { cveId: 'CVE-2026-0001', vendorProject: 'ExampleVendor', product: 'EdgeGateway', name: 'Remote code execution in management interface', cvssScore: 9.8, dateAdded: '2026-12-20' },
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
        .map(([code, , sharePct, , ipv6Prefixes]) => ({
          countryCode: code,
          sharePct,
          ipv6Prefixes,
        })),
    },
    backbone: {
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

function resolveTabIdFromHash() {
  const raw = window.location.hash.replace(/^#/, '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'alerts') return 'disruptions';
  if (raw === 'flappy') return 'flappiest';
  if (raw === 'cves') return 'vulnerabilities';
  const match = TABS.find((t) => t.id === raw);
  return match ? match.id : null;
}

function hashSlugForTab(tabId) {
  if (tabId === 'disruptions') return 'alerts';
  if (tabId === 'vulnerabilities') return 'cves';
  return tabId;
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

  // Animated circular countdown ring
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
  if (!globalsEl && !badgeEl && !seizuresBadgeEl) return;

  const data = await fetchSnapshot();
  if (!data) return;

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

export async function initSnapshotExplorer({ fullPage = false } = {}) {
  const section = document.getElementById('snapshot-section');
  const tabsEl = document.getElementById('snapshot-tabs');
  const panelEl = document.getElementById('snapshot-panel');
  const updatedEl = document.getElementById('snapshot-updated');
  const globalsEl = document.getElementById('snapshot-globals');
  if (!section || !tabsEl || !panelEl) return;

  let data = await fetchSnapshot();
  if (!data) {
    if (fullPage) {
      if (updatedEl) updatedEl.textContent = 'Collector snapshot is temporarily unavailable.';
      panelEl.replaceChildren(
        renderEmpty('Could not load the latest telemetry snapshot. Refresh in a moment or check the live stream.'),
      );
    }
    return;
  }

  section.hidden = false;

  let activeId = resolveTabIdFromHash() || TABS[0].id;
  const tabButtons = new Map();

  function updateAlertsTabBadge() {
    const btn = tabButtons.get('disruptions');
    if (btn) {
      btn.querySelector('.snap-tab-badge')?.remove();
      const refMs = parseTimestampMs(data.generatedAt) || Date.now();
      const ongoingDisruptions = (Array.isArray(data.disruptions) ? data.disruptions : []).filter(
        (d) => d.ongoing,
      ).length;
      const activeAlertCount = (Array.isArray(data.alerts) ? data.alerts : []).filter((a) =>
        isRecentAlert(a, refMs),
      ).length;
      const totalAlertBadge = ongoingDisruptions + activeAlertCount;
      if (totalAlertBadge > 0) {
        const badgeCls = ongoingDisruptions > 0 ? 'snap-tab-badge is-red mono' : 'snap-tab-badge is-amber mono';
        btn.append(el('span', badgeCls, String(totalAlertBadge)));
      }
    }

    const seizureBtn = tabButtons.get('seizures');
    if (seizureBtn) {
      seizureBtn.querySelector('.snap-tab-badge')?.remove();
      const seizureCount = countSeizedAsns(Array.isArray(data.seizures) ? data.seizures : []);
      if (seizureCount > 0) {
        seizureBtn.append(el('span', 'snap-tab-badge is-amber mono', String(seizureCount)));
      }
    }
  }

  function renderActive(tabId, { syncHash = false, preserveQuery = false } = {}) {
    const prevInput = preserveQuery ? panelEl.querySelector('.snap-search') : null;
    const savedQuery = prevInput ? prevInput.value : '';

    activeId = tabId;
    const tab = TABS.find((t) => t.id === tabId) || TABS[0];
    if (syncHash && fullPage) {
      const slug = hashSlugForTab(tab.id);
      window.history.replaceState(null, '', `#${slug}`);
    }
    for (const [id, btn] of tabButtons.entries()) {
      const selected = id === tab.id;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.classList.toggle('is-active', selected);
    }

    const layout = el('div', 'snap-panel-layout');
    const intro = el('div', 'snap-panel-intro');
    const headingRow = el('div', 'snap-panel-title-row');
    const dot = el('span', 'snap-dot');
    dot.style.background = tab.dot;
    headingRow.append(dot, el('h3', 'snap-panel-title', tab.label));
    intro.append(headingRow, el('p', 'snap-panel-explainer', tab.explainer));

    if (tab.cta) {
      const cta = el('a', 'snap-cta-card');
      cta.href = tab.cta.href;
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
      cta.append(
        el('span', 'snap-cta-title', tab.cta.title),
        el('span', 'snap-cta-sub', tab.cta.subtitle),
      );
      intro.append(cta);
    }

    if (Array.isArray(tab.references) && tab.references.length > 0) {
      const refsWrap = el('div', 'snap-refs');
      refsWrap.append(el('span', 'snap-refs-label', 'Further Reading'));
      const refList = el('ul', 'snap-refs-list');
      for (const ref of tab.references) {
        const li = el('li');
        const link = el('a', 'snap-ref-link', `${ref.label} ↗`);
        link.href = ref.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.append(link);
        refList.append(li);
      }
      refsWrap.append(refList);
      intro.append(refsWrap);
    }

    const body = el('div', 'snap-panel-body');
    const renderer = RENDERERS[tab.id];
    body.append(renderer ? renderer(data, tab) : renderEmpty('No data available.'));

    layout.append(intro, body);
    panelEl.replaceChildren(layout);

    if (savedQuery) {
      const nextInput = panelEl.querySelector('.snap-search');
      if (nextInput) {
        nextInput.value = savedQuery;
        nextInput.dispatchEvent(new Event('input'));
      }
    }
  }

  tabsEl.replaceChildren();
  for (const tab of TABS) {
    const btn = el('button', 'snap-tab');
    btn.type = 'button';
    btn.role = 'tab';
    btn.id = `snap-tab-${tab.id}`;
    btn.setAttribute('aria-controls', 'snapshot-panel');
    btn.style.setProperty('--tab-accent', tab.dot);
    btn.append(el('span', '', tab.label));
    btn.addEventListener('click', () => renderActive(tab.id, { syncHash: true }));
    tabsEl.append(btn);
    tabButtons.set(tab.id, btn);
  }

  renderGlobalsChips(globalsEl, data.globals);
  updateAlertsTabBadge();

  const widget = createRefreshWidget(updatedEl, {
    showButton: true,
    async onRefresh(manual) {
      widget?.setFetching(true);
      const next = await fetchSnapshot({ bustCache: true });
      widget?.setFetching(false);
      if (next) {
        const isFresh = next.generatedAt !== data.generatedAt;
        data = next;
        renderGlobalsChips(globalsEl, data.globals);
        updateAlertsTabBadge();
        if (isFresh) {
          renderActive(activeId, { preserveQuery: true });
        }
        widget?.updateData(data, { isFreshUpdate: isFresh || manual });
      } else {
        widget?.updateData(data);
      }
    },
  });
  widget?.updateData(data);

  if (fullPage) {
    window.addEventListener('hashchange', () => {
      const target = resolveTabIdFromHash();
      if (target && target !== activeId) {
        renderActive(target);
      }
    });
  }

  renderActive(activeId);
}
