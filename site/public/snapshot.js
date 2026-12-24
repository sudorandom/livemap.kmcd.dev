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
    dot: '#ff3b4e',
    placeholder: 'Filter outages or alerts by country, ASN, network, or type...',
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
    dot: '#ffa033',
    placeholder: 'Filter by ASN, network name, or prefix...',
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
    dot: '#d296ff',
    placeholder: 'Filter by ASN, network name, or prefix...',
    explainer:
      'BGP blackhole community tags (RFC 7999) asking upstream peers to drop attack traffic before it saturates a link. Each prefix is counted once.',
    references: [
      { label: 'RFC 7999: BLACKHOLE Community', href: 'https://datatracker.ietf.org/doc/html/rfc7999' },
      { label: 'Cloudflare: BGP Blackhole Routing', href: 'https://www.cloudflare.com/learning/ddos/glossary/ddos-blackhole-routing/' },
    ],
  },
  {
    id: 'vulnerabilities',
    label: 'CVEs',
    dot: '#ff809e',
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
    dot: '#ff6b4a',
    placeholder: 'Filter by country name or ISO code...',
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
    dot: '#00f5a0',
    placeholder: 'Filter any country by name or ISO code...',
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
    placeholder: 'Filter any country by name or ISO code...',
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
    dot: '#5fd4ff',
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
  const container = el('div', 'snap-view');
  const toolbar = el('div', 'snap-toolbar');
  const input = el('input', 'snap-search');
  input.type = 'search';
  input.placeholder = placeholder || 'Filter...';
  input.setAttribute('aria-label', placeholder || 'Filter rows');
  const countEl = el('span', 'snap-count mono');
  toolbar.append(input, countEl);

  const scroller = el('div', 'snap-scroll');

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
  }

  input.addEventListener('input', () => update(input.value));
  update('');

  if (totalCount > 5) {
    container.append(toolbar, scroller);
  } else {
    container.append(scroller);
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
          tdTarget.append(
            el('div', 'snap-cell-primary', targetParts.join(' · ') || locParts.join(', ') || 'Global'),
          );
          if (targetParts.length > 0 && locParts.length > 0) {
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

async function fetchSnapshot() {
  const params = new URLSearchParams(window.location.search);
  const override = params.get('snapshot');
  if (override === 'demo') return buildDemoSnapshot();

  const url = override || DEFAULT_SNAPSHOT_URL;
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || typeof json !== 'object' || !json.globals) return null;
    return json;
  } catch {
    return null;
  }
}

export async function initSnapshotExplorer() {
  const section = document.getElementById('snapshot-section');
  const tabsEl = document.getElementById('snapshot-tabs');
  const panelEl = document.getElementById('snapshot-panel');
  const updatedEl = document.getElementById('snapshot-updated');
  const globalsEl = document.getElementById('snapshot-globals');
  if (!section || !tabsEl || !panelEl) return;

  const data = await fetchSnapshot();
  if (!data) return;

  section.hidden = false;

  if (updatedEl) {
    const mins = Math.max(1, Math.round((data.intervalSeconds || 600) / 60));
    const ago = fmtRelativeTime(data.generatedAt);
    updatedEl.textContent = ago
      ? `Updated ${ago} · Refreshes every ${mins} min`
      : `Refreshes every ${mins} min`;
  }

  if (globalsEl && data.globals) {
    globalsEl.replaceChildren();
    for (const [label, val, cls] of [
      ['ASNs', fmtShort(data.globals.asnCount), ''],
      ['IPv4', fmtShort(data.globals.ipv4PrefixCount), 'is-cyan'],
      ['IPv6', fmtShort(data.globals.ipv6PrefixCount), 'is-purple'],
    ]) {
      const chip = el('div', 'snap-global-chip');
      chip.append(
        el('span', `snap-global-val mono ${cls}`.trim(), val),
        el('span', 'snap-global-key', label),
      );
      globalsEl.append(chip);
    }
  }

  const refMs = parseTimestampMs(data.generatedAt) || Date.now();
  const ongoingDisruptions = (Array.isArray(data.disruptions) ? data.disruptions : []).filter(
    (d) => d.ongoing,
  ).length;
  const activeAlertCount = (Array.isArray(data.alerts) ? data.alerts : []).filter((a) =>
    isRecentAlert(a, refMs),
  ).length;
  const totalAlertBadge = ongoingDisruptions + activeAlertCount;

  let activeId = TABS[0].id;
  const tabButtons = new Map();

  function renderActive(tabId) {
    activeId = tabId;
    const tab = TABS.find((t) => t.id === tabId) || TABS[0];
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
  }

  tabsEl.replaceChildren();
  for (const tab of TABS) {
    const btn = el('button', 'snap-tab');
    btn.type = 'button';
    btn.role = 'tab';
    btn.id = `snap-tab-${tab.id}`;
    btn.setAttribute('aria-controls', 'snapshot-panel');
    const dot = el('span', 'snap-dot');
    dot.style.background = tab.dot;
    btn.append(dot, el('span', '', tab.label));
    if (tab.id === 'disruptions' && totalAlertBadge > 0) {
      const badgeCls = ongoingDisruptions > 0 ? 'snap-tab-badge is-red mono' : 'snap-tab-badge is-amber mono';
      btn.append(el('span', badgeCls, String(totalAlertBadge)));
    }
    btn.addEventListener('click', () => renderActive(tab.id));
    tabsEl.append(btn);
    tabButtons.set(tab.id, btn);
  }

  renderActive(activeId);
}
