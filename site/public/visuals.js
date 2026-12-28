const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function div(className, text) {
  const node = document.createElement('div');
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function fmtShort(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(2)}K`;
  return Math.round(v).toLocaleString('en-US');
}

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

/* ============================================================================
   1. SEIZURES: Layer 7 (DNS) vs Layer 3 (BGP) Live Observed Comparison
   ============================================================================ */
export function buildSeizuresVisual({
  seizedAsns,
  ipBlocks,
  ipv4Ips,
  dnsDomains,
  zonesScanned,
  dnsAgenciesCount,
  bgpAgenciesCount,
}) {
  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Two Layers of Internet Seizures'),
    div(
      'tel-visual-caption',
      'Court orders cut off infrastructure at either the domain name layer or the IP routing layer',
    ),
  );
  wrap.append(head);

  const grid = div('seizure-layers-grid');

  function buildLayerCard({
    tone,
    layerTag,
    layerName,
    sourceTag,
    description,
    liveValue,
    liveDetail,
  }) {
    const card = div(`seizure-layer-card is-${tone}`);

    const main = div('seizure-layer-main');
    const top = div('seizure-layer-top');
    const badge = div(`seizure-layer-badge is-${tone}`);
    badge.append(
      div('seizure-layer-num mono', layerTag),
      div('seizure-layer-name', layerName),
    );
    top.append(badge, div('seizure-layer-source mono', sourceTag));

    const desc = document.createElement('p');
    desc.className = 'seizure-layer-desc';
    desc.textContent = description;
    main.append(top, desc);

    const liveBox = div(`seizure-layer-live is-${tone}`);
    liveBox.append(
      div('seizure-layer-live-kicker mono', 'LIVE OBSERVED'),
      div(`seizure-layer-live-val mono is-${tone}`, liveValue),
      div('seizure-layer-live-detail mono', liveDetail),
    );

    card.append(main, liveBox);
    return card;
  }

  grid.append(
    buildLayerCard({
      tone: 'cyan',
      layerTag: 'LAYER 7',
      layerName: 'DNS Name',
      sourceTag: 'ICANN CZDS',
      description:
        'Registries point seized domains to agency-run nameservers so visitors resolve a takedown notice instead of the original host.',
      liveValue: `${fmtShort(dnsDomains)} Seized Domains`,
      liveDetail: `${zonesScanned > 0 ? `${zonesScanned} CZDS zones` : 'Approved CZDS zones'} · ${Math.max(1, dnsAgenciesCount)} ${dnsAgenciesCount === 1 ? 'agency' : 'agencies'}`,
    }),
    buildLayerCard({
      tone: 'amber',
      layerTag: 'LAYER 3',
      layerName: 'BGP Route',
      sourceTag: 'RIR RDAP',
      description:
        'A heavier takedown targeting operators with large IP allocations: registries transfer whole IP blocks to a government ASN and route them into a sinkhole. Individual sites can still evade it by moving servers and updating DNS.',
      liveValue: `${fmtShort(ipBlocks)} IP Blocks`,
      liveDetail: `${fmtShort(ipv4Ips)} IPv4 addresses · ${fmtShort(seizedAsns)} former ${seizedAsns === 1 ? 'ASN' : 'ASNs'} · ${Math.max(1, bgpAgenciesCount)} seizing ${bgpAgenciesCount === 1 ? 'ASN' : 'ASNs'}`,
    }),
  );

  wrap.append(grid);
  return wrap;
}

/* ============================================================================
   2. ALERTS: 24-Hour Hourly BGP Alert Activity Timeline SVG
   ============================================================================ */
export function buildAlertsTimelineVisual(alerts, outages, refMs) {
  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  const ongoingCount = outages.filter((o) => o.ongoing).length;
  head.append(
    div('tel-visual-title', '24-Hour Routing Alert Cadence'),
    div(
      'tel-visual-caption',
      `${alerts.length} automated BGP alerts bucketed by UTC hour · ${ongoingCount} ongoing Cloudflare Radar ${ongoingCount === 1 ? 'outage' : 'outages'}`,
    ),
  );
  wrap.append(head);

  const nowHourMs = Math.floor(refMs / 3_600_000) * 3_600_000;
  const buckets = Array.from({ length: 24 }, (_, idx) => ({
    hourMs: nowHourMs - (23 - idx) * 3_600_000,
    critical: 0, // Hijack / Route Leak / Outage
    flap: 0,
    other: 0,
  }));

  for (const a of alerts) {
    const rawTs = Number(a.timestamp || 0);
    const tsMs = rawTs > 1e12 ? rawTs : rawTs * 1000;
    if (!tsMs) continue;
    const diffHours = Math.floor((nowHourMs + 3_599_999 - tsMs) / 3_600_000);
    const idx = 23 - diffHours;
    if (idx < 0 || idx >= 24) continue;
    const cls = String(a.classification || '').toUpperCase();
    if (cls.includes('HIJACK') || cls.includes('LEAK') || cls.includes('OUTAGE')) {
      buckets[idx].critical++;
    } else if (cls.includes('FLAP')) {
      buckets[idx].flap++;
    } else {
      buckets[idx].other++;
    }
  }

  const maxBucket = Math.max(2, ...buckets.map((b) => b.critical + b.flap + b.other));
  const W = 1080;
  const H = 186;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const slot = chartW / 24;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'tel-svg-chart',
    role: 'img',
    'aria-label': `24-hour BGP alert timeline across ${alerts.length} alerts`,
  });

  // Grid lines
  for (const frac of [0, 0.5, 1]) {
    const y = padT + chartH * (1 - frac);
    const labelVal = Math.round(maxBucket * frac);
    svg.append(
      svgEl('line', {
        x1: padL,
        y1: y,
        x2: W - padR,
        y2: y,
        stroke: frac === 0 ? 'rgba(148,179,214,0.28)' : 'rgba(148,179,214,0.12)',
      }),
    );
    svg.append(
      svgEl(
        'text',
        {
          x: padL - 10,
          y: y + 4,
          fill: '#9eb2ca',
          'text-anchor': 'end',
          'font-family': 'JetBrains Mono, monospace',
          'font-size': 12,
        },
        String(labelVal),
      ),
    );
  }

  buckets.forEach((b, i) => {
    const total = b.critical + b.flap + b.other;
    const x = padL + i * slot + 5;
    const barW = Math.max(8, slot - 10);
    const base = padT + chartH;

    // Subtle track slot so empty hours read cleanly
    svg.append(
      svgEl('rect', {
        x,
        y: base - 3,
        width: barW,
        height: 3,
        rx: 1.5,
        fill: 'rgba(148,179,214,0.12)',
      }),
    );

    let yCursor = base;
    for (const [val, color] of [
      [b.other, '#b388ff'],
      [b.flap, '#f5a63d'],
      [b.critical, '#f25563'],
    ]) {
      if (val <= 0) continue;
      const h = Math.max(5, (val / maxBucket) * chartH);
      yCursor -= h;
      const rect = svgEl('rect', {
        x,
        y: yCursor,
        width: barW,
        height: h,
        rx: 2.5,
        fill: color,
      });
      const hrStr = new Date(b.hourMs).toISOString().slice(11, 16) + ' UTC';
      rect.append(svgEl('title', {}, `${hrStr}: ${total} alert${total === 1 ? '' : 's'}`));
      svg.append(rect);
    }

    if (i % 4 === 0 || i === 23) {
      const hrLabel = new Date(b.hourMs).toISOString().slice(11, 16);
      svg.append(
        svgEl(
          'text',
          {
            x: x + barW / 2,
            y: H - 10,
            fill: '#9eb2ca',
            'text-anchor': 'middle',
            'font-family': 'JetBrains Mono, monospace',
            'font-size': 12,
          },
          i === 23 ? 'Now' : `${hrLabel}Z`,
        ),
      );
    }
  });

  const legend = div('tel-visual-legend mono');
  for (const [color, label] of [
    ['#f25563', 'Hijack / Leak / Outage'],
    ['#f5a63d', 'Link Flap'],
    ['#b388ff', 'DDoS / Path Hunting'],
  ]) {
    const item = div('tel-legend-item');
    const sw = div('tel-legend-swatch');
    sw.style.background = color;
    item.append(sw, div('', label));
    legend.append(item);
  }

  wrap.append(svg, legend);
  return wrap;
}

/* ============================================================================
   3. CVES: 52-Week CISA KEV Velocity Stacked Bar Chart SVG
   ============================================================================ */
export function buildCvesWeeklyVisual(weeks) {
  if (!Array.isArray(weeks) || weeks.length === 0) return null;

  const totals = weeks.map(
    (w) =>
      Number(w.critical || 0) +
      Number(w.high || 0) +
      Number(w.belowSeven || 0) +
      Number(w.unscored || 0),
  );
  const grandTotal = totals.reduce((a, b) => a + b, 0);
  const peak = Math.max(1, ...totals);

  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Trailing 12-Month CISA KEV Additions'),
    div(
      'tel-visual-caption',
      `${grandTotal.toLocaleString('en-US')} exploited vulnerabilities added across ${weeks.length} weeks, stacked by CVSS severity`,
    ),
  );
  wrap.append(head);

  const W = 1080;
  const H = 200;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const slot = chartW / weeks.length;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'tel-svg-chart',
    role: 'img',
    'aria-label': `Weekly CISA KEV additions over ${weeks.length} weeks totaling ${grandTotal} vulnerabilities`,
  });

  for (const frac of [0, 0.5, 1]) {
    const y = padT + chartH * (1 - frac);
    svg.append(
      svgEl('line', {
        x1: padL,
        y1: y,
        x2: W - padR,
        y2: y,
        stroke: frac === 0 ? 'rgba(148,179,214,0.28)' : 'rgba(148,179,214,0.12)',
      }),
    );
    svg.append(
      svgEl(
        'text',
        {
          x: padL - 10,
          y: y + 4,
          fill: '#9eb2ca',
          'text-anchor': 'end',
          'font-family': 'JetBrains Mono, monospace',
          'font-size': 12,
        },
        String(Math.round(peak * frac)),
      ),
    );
  }

  const colors = [
    ['unscored', '#64748b'],
    ['belowSeven', '#58ccf5'],
    ['high', '#f5a63d'],
    ['critical', '#f25563'],
  ];

  const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
  const lastIdx = weeks.length - 1;
  const labelSteps = new Set([
    0,
    Math.round(lastIdx * 0.25),
    Math.round(lastIdx * 0.5),
    Math.round(lastIdx * 0.75),
    lastIdx,
  ]);

  weeks.forEach((w, i) => {
    const x = padL + i * slot + 1.5;
    const barW = Math.max(4, slot - 3);
    let yCursor = padT + chartH;

    for (const [key, color] of colors) {
      const val = Number(w[key] || 0);
      if (val <= 0) continue;
      const h = Math.max(2, (val / peak) * chartH);
      yCursor -= h;
      const rect = svgEl('rect', {
        x,
        y: yCursor,
        width: barW,
        height: h,
        rx: 1.5,
        fill: color,
      });
      rect.append(svgEl('title', {}, `Week of ${w.weekStart || ''}: ${totals[i]} total (${val} ${key})`));
      svg.append(rect);
    }

    if (labelSteps.has(i) && w.weekStart) {
      const d = new Date(w.weekStart);
      const lbl = !Number.isNaN(d.getTime())
        ? `${monthFmt.format(d)} '${String(d.getUTCFullYear()).slice(-2)}`
        : w.weekStart;
      svg.append(
        svgEl(
          'text',
          {
            x: x + barW / 2,
            y: H - 10,
            fill: '#9eb2ca',
            'text-anchor': i === 0 ? 'start' : i === lastIdx ? 'end' : 'middle',
            'font-family': 'JetBrains Mono, monospace',
            'font-size': 12,
          },
          lbl,
        ),
      );
    }
  });

  const legend = div('tel-visual-legend mono');
  for (const [color, label] of [
    ['#f25563', 'Critical (9.0+)'],
    ['#f5a63d', 'High (7.0-8.9)'],
    ['#58ccf5', 'Medium / Low (<7.0)'],
    ['#64748b', 'Unscored'],
  ]) {
    const item = div('tel-legend-item');
    const sw = div('tel-legend-swatch');
    sw.style.background = color;
    item.append(sw, div('', label));
    legend.append(item);
  }

  wrap.append(svg, legend);
  return wrap;
}

/* ============================================================================
   SHARED ARC GAUGE + COUNTRY DISTRIBUTION HISTOGRAM (RPKI & IPv6)
   ============================================================================ */
function buildArcGaugeSvg(pct, { color, label, sub }) {
  const r = 48;
  const cx = 64;
  const cy = 64;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const dash = (clamped / 100) * circ;

  const box = div('tel-gauge-card');
  const svg = svgEl('svg', {
    viewBox: '0 0 128 128',
    class: 'tel-gauge-svg',
    role: 'img',
    'aria-label': `${label}: ${clamped.toFixed(1)}%`,
  });

  svg.append(
    svgEl('circle', {
      cx,
      cy,
      r,
      fill: 'none',
      stroke: 'rgba(148,179,214,0.16)',
      'stroke-width': 10,
    }),
  );
  svg.append(
    svgEl('circle', {
      cx,
      cy,
      r,
      fill: 'none',
      stroke: color,
      'stroke-width': 10,
      'stroke-linecap': 'round',
      'stroke-dasharray': `${dash.toFixed(1)} ${circ.toFixed(1)}`,
      transform: `rotate(-90 ${cx} ${cy})`,
    }),
  );
  svg.append(
    svgEl(
      'text',
      {
        x: cx,
        y: cy + 6,
        fill: '#f4f7fb',
        'text-anchor': 'middle',
        'font-family': 'JetBrains Mono, monospace',
        'font-size': 21,
        'font-weight': 700,
      },
      `${clamped.toFixed(1)}%`,
    ),
  );

  const meta = div('tel-gauge-meta');
  meta.append(div('tel-gauge-label', label), div('tel-gauge-sub mono', sub));
  box.append(svg, meta);
  return box;
}

function buildPercentileHistogramSvg(values, { title, color, unit = '%' }) {
  // 10 buckets: 0-10%, 10-20%, ..., 90-100%
  const buckets = Array(10).fill(0);
  for (const v of values) {
    const idx = Math.max(0, Math.min(9, Math.floor(v / 10)));
    buckets[idx]++;
  }
  const peak = Math.max(1, ...buckets);

  const box = div('tel-hist-card');
  box.append(div('tel-hist-title', title));

  const W = 960;
  const H = 188;
  const padL = 36;
  const padR = 14;
  const padT = 22;
  const padB = 30;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const slot = chartW / 10;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'tel-svg-chart',
    role: 'img',
    'aria-label': title,
  });

  svg.append(
    svgEl('line', {
      x1: padL,
      y1: padT + chartH,
      x2: W - padR,
      y2: padT + chartH,
      stroke: 'rgba(148,179,214,0.28)',
    }),
  );

  buckets.forEach((count, i) => {
    const x = padL + i * slot + 10;
    const barW = slot - 20;
    const h = count > 0 ? Math.max(8, (count / peak) * chartH) : 2;
    const y = padT + chartH - h;
    const rect = svgEl('rect', {
      x,
      y,
      width: barW,
      height: h,
      rx: 4,
      fill: count > 0 ? color : 'rgba(148,179,214,0.14)',
      'fill-opacity': count > 0 ? 0.86 : 1,
    });
    rect.append(
      svgEl('title', {}, `${i * 10}-${(i + 1) * 10}${unit}: ${count} ${count === 1 ? 'country' : 'countries'}`),
    );
    svg.append(rect);

    if (count > 0) {
      svg.append(
        svgEl(
          'text',
          {
            x: x + barW / 2,
            y: y - 7,
            fill: '#e6effa',
            'text-anchor': 'middle',
            'font-family': 'JetBrains Mono, monospace',
            'font-size': 13,
            'font-weight': 600,
          },
          String(count),
        ),
      );
    }

    svg.append(
      svgEl(
        'text',
        {
          x: x + barW / 2,
          y: H - 8,
          fill: '#9eb2ca',
          'text-anchor': 'middle',
          'font-family': 'JetBrains Mono, monospace',
          'font-size': 12.5,
        },
        `${i * 10}-${(i + 1) * 10}%`,
      ),
    );
  });

  box.append(svg);
  return box;
}

/* ============================================================================
   4. RPKI: Dual IPv4/IPv6 Validation Rings + Country Adoption Histogram
   ============================================================================ */
export function buildRpkiVisual(rpki) {
  const v4Total = (rpki.validIpv4 || 0) + (rpki.invalidIpv4 || 0) + (rpki.notFoundIpv4 || 0);
  const v6Total = (rpki.validIpv6 || 0) + (rpki.invalidIpv6 || 0) + (rpki.notFoundIpv6 || 0);
  const v4Pct = v4Total > 0 ? ((rpki.validIpv4 || 0) / v4Total) * 100 : 0;
  const v6Pct = v6Total > 0 ? ((rpki.validIpv6 || 0) / v6Total) * 100 : 0;
  const countries = Array.isArray(rpki.countries) ? rpki.countries : [];

  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Global RPKI Validation & Country Spread'),
    div(
      'tel-visual-caption',
      'Share of globally routed prefixes backed by a cryptographically valid ROA, plus how countries distribute across adoption tiers',
    ),
  );
  wrap.append(head);

  const grid = div('tel-visual-split');
  const gauges = div('tel-gauges-pair');
  gauges.append(
    buildArcGaugeSvg(v4Pct, {
      color: '#2fd997',
      label: 'Global IPv4 Valid',
      sub: `${fmtShort(rpki.validIpv4)} / ${fmtShort(v4Total)}`,
    }),
    buildArcGaugeSvg(v6Pct, {
      color: '#58ccf5',
      label: 'Global IPv6 Valid',
      sub: `${fmtShort(rpki.validIpv6)} / ${fmtShort(v6Total)}`,
    }),
  );
  grid.append(
    gauges,
    buildPercentileHistogramSvg(
      countries.map((c) => Number(c.validPct || 0)),
      { title: 'Countries by RPKI Valid Share (0% to 100%)', color: '#2fd997' },
    ),
  );
  wrap.append(grid);
  return wrap;
}

/* ============================================================================
   5. IPV6: Global Share Ring + Country Adoption Distribution Histogram
   ============================================================================ */
export function buildIpv6Visual(globals, countries) {
  const v4 = Number(globals.ipv4PrefixCount || 0);
  const v6 = Number(globals.ipv6PrefixCount || 0);
  const total = v4 + v6;
  const pct = total > 0 ? (v6 / total) * 100 : 0;

  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Global IPv6 Prefix Share & Country Spread'),
    div(
      'tel-visual-caption',
      'Proportion of announced BGP prefixes using IPv6 globally and how individual countries distribute across adoption tiers',
    ),
  );
  wrap.append(head);

  const grid = div('tel-visual-split is-single-gauge');
  grid.append(
    buildArcGaugeSvg(pct, {
      color: '#b388ff',
      label: 'Global IPv6 Prefixes',
      sub: `${fmtShort(v6)} IPv6 of ${fmtShort(total)} total`,
    }),
    buildPercentileHistogramSvg(
      countries.map((c) => Number(c.sharePct || 0)),
      { title: 'Countries by IPv6 Prefix Share (0% to 100%)', color: '#7b9dff' },
    ),
  );
  wrap.append(grid);
  return wrap;
}

/* ============================================================================
   SHARED HORIZONTAL RANKED BAR CHART SVG (Volatility, Flappy, DDoS, Backbone)
   ============================================================================ */
function buildHorizontalChartSvg(
  items,
  { valueFmt, barColor, ariaLabel, baseline, labelWidth = 175, maxLabelChars = 22, viewWidth = 1040 },
) {
  if (!items.length) return null;
  const maxVal = Math.max(0.1, ...items.map((x) => x.value));
  const rowH = 32;
  const padL = labelWidth;
  const padR = 96;
  const padT = 8;
  const padB = 12;
  const W = viewWidth;
  const H = padT + padB + items.length * rowH;
  const barAreaW = W - padL - padR;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'tel-svg-chart',
    role: 'img',
    'aria-label': ariaLabel,
  });

  if (typeof baseline === 'number' && baseline > 0 && baseline < maxVal) {
    const bx = padL + (baseline / maxVal) * barAreaW;
    svg.append(
      svgEl('line', {
        x1: bx,
        y1: padT,
        x2: bx,
        y2: H - padB,
        stroke: 'rgba(148,179,214,0.42)',
        'stroke-dasharray': '4 4',
      }),
    );
  }

  items.forEach((item, idx) => {
    const y = padT + idx * rowH;
    const w = Math.max(6, (item.value / maxVal) * barAreaW);

    const lbl =
      item.label.length > maxLabelChars ? `${item.label.slice(0, maxLabelChars - 1)}…` : item.label;
    svg.append(
      svgEl(
        'text',
        {
          x: padL - 14,
          y: y + 20,
          fill: '#e6effa',
          'text-anchor': 'end',
          'font-family': 'Barlow, sans-serif',
          'font-size': 14,
          'font-weight': 600,
        },
        lbl,
      ),
    );

    svg.append(
      svgEl('rect', {
        x: padL,
        y: y + 9,
        width: barAreaW,
        height: 12,
        rx: 6,
        fill: 'rgba(148,179,214,0.1)',
      }),
    );

    const rect = svgEl('rect', {
      x: padL,
      y: y + 9,
      width: w,
      height: 12,
      rx: 6,
      fill: typeof barColor === 'function' ? barColor(item, idx) : barColor,
    });
    rect.append(svgEl('title', {}, `${item.label}: ${valueFmt(item.value)}`));
    svg.append(rect);

    svg.append(
      svgEl(
        'text',
        {
          x: padL + barAreaW + 12,
          y: y + 20,
          fill: '#f4f7fb',
          'text-anchor': 'start',
          'font-family': 'JetBrains Mono, monospace',
          'font-size': 13.5,
          'font-weight': 600,
        },
        valueFmt(item.value),
      ),
    );
  });

  return svg;
}

/* ============================================================================
   6. VOLATILITY: Top 8 Most Volatile Countries vs Median Baseline
   ============================================================================ */
export function buildVolatilityVisual(countries) {
  if (!countries.length) return null;
  const top = countries.slice(0, 8);
  const sortedVals = [...countries].map((c) => Number(c.percentage || 0)).sort((a, b) => a - b);
  const median = sortedVals[Math.floor(sortedVals.length / 2)] || 0;

  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Highest Routing Churn Right Now'),
    div(
      'tel-visual-caption',
      `Top ${top.length} countries by churning prefix share · dashed line marks global median (${median.toFixed(1)}%)`,
    ),
  );
  wrap.append(head);

  const svg = buildHorizontalChartSvg(
    top.map((c) => ({ label: countryName(c.countryCode), value: Number(c.percentage || 0) })),
    {
      valueFmt: (v) => `${v.toFixed(1)}%`,
      barColor: (item) => (item.value >= 5 ? '#f25563' : '#f5a63d'),
      ariaLabel: 'Top countries by BGP routing volatility percentage',
      baseline: median,
    },
  );
  if (svg) wrap.append(svg);
  return wrap;
}

/* ============================================================================
   7. FLAPPY: Top Flapping Networks 5-Minute Velocity Chart
   ============================================================================ */
export function buildFlappyVisual(networks) {
  if (!networks.length) return null;
  const top = networks.slice(0, 7);
  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', '5-Minute Route Flap Leaders'),
    div(
      'tel-visual-caption',
      'Confirmed route withdrawals and re-announcements over the trailing five-minute window',
    ),
  );
  wrap.append(head);

  const svg = buildHorizontalChartSvg(
    top.map((n) => {
      const asn = `AS${n.asn}`;
      const label =
        n.networkName && n.networkName !== asn ? `${n.networkName} (${asn})` : asn;
      return {
        label,
        value: Math.round(Number(n.eventRate || 0) * 300),
      };
    }),
    {
      valueFmt: (v) => `${fmtShort(v)} / 5m`,
      barColor: '#f5a63d',
      ariaLabel: 'Top flapping Autonomous Systems by 5-minute flap count',
      labelWidth: 360,
      maxLabelChars: 44,
    },
  );
  if (svg) wrap.append(svg);
  return wrap;
}

/* ============================================================================
   8. DDOS: Host vs Block Gauge + Top Targeted Countries Bar Chart
   ============================================================================ */
export function buildDdosVisual(ddos, singleIps, blocks) {
  const countries = Array.isArray(ddos.countries) ? ddos.countries : [];
  if (singleIps + blocks === 0 && countries.length === 0) return null;

  const wrap = div('tel-visual-stage');
  const head = div('tel-visual-head');
  head.append(
    div('tel-visual-title', 'Active Blackhole Targets & Geography'),
    div(
      'tel-visual-caption',
      'Ratio of single-host (/32, /128) versus address-block blackholes alongside top targeted countries',
    ),
  );
  wrap.append(head);

  const grid = div('tel-visual-split is-single-gauge');
  const total = singleIps + blocks;
  const hostPct = total > 0 ? (singleIps / total) * 100 : 0;

  grid.append(
    buildArcGaugeSvg(hostPct, {
      color: '#b388ff',
      label: 'Single-Host Targets',
      sub: `${fmtShort(singleIps)} hosts · ${fmtShort(blocks)} blocks`,
    }),
  );

  if (countries.length > 0) {
    const rightBox = div('tel-hist-card');
    rightBox.append(div('tel-hist-title', 'Top Targeted Countries (Active Blackholes)'));
    const svg = buildHorizontalChartSvg(
      countries.slice(0, 6).map((c) => ({
        label: countryName(c.countryCode),
        value: Number(c.singleIps || 0) + Number(c.addressBlocks || 0),
      })),
      {
        valueFmt: (v) => fmtShort(v),
        barColor: '#b388ff',
        ariaLabel: 'Top countries by active DDoS blackhole targets',
      },
    );
    if (svg) rightBox.append(svg);
    grid.append(rightBox);
  }

  wrap.append(grid);
  return wrap;
}

/* ============================================================================
   9. BACKBONE: Regional Peering Capacity Comparison Chart
   ============================================================================ */
export function buildBackboneVisual(regions, hubs) {
  const source =
    regions.length > 0
      ? [...regions]
          .sort((a, b) => Number(b.peeringCapacityTbps || 0) - Number(a.peeringCapacityTbps || 0))
          .map((r) => ({
            label: r.region || 'Unknown',
            value: Number(r.peeringCapacityTbps || 0),
          }))
      : hubs.slice(0, 8).map((h) => ({
          label: `${h.city || ''}${h.country ? `, ${h.country}` : ''}`,
          value: Number(h.capacityTbps || 0),
        }));

  const wrap = div('backbone-showcase-grid');

  // Left card: Interactive map.kmcd.dev screenshot + CTA
  const mapCard = div('backbone-map-card');
  const imgLink = document.createElement('a');
  imgLink.className = 'backbone-map-thumb-link';
  imgLink.href = 'https://map.kmcd.dev/';
  imgLink.target = '_blank';
  imgLink.rel = 'noopener noreferrer';
  const img = document.createElement('img');
  img.src = '/screenshots/map-kmcd-dev.jpg';
  img.alt = 'Interactive submarine cable, landing station, and IXP map at map.kmcd.dev';
  img.className = 'backbone-map-img';
  img.loading = 'eager';
  imgLink.append(img);

  const mapFoot = div('backbone-map-foot');
  const mapCopy = div('backbone-map-copy');
  mapCopy.append(
    div('tel-visual-title', 'Interactive Submarine Cable & IXP Map'),
    div(
      'tel-visual-caption',
      'Inspect individual subsea cable routes, landing stations, and peering exchanges in 3D on map.kmcd.dev.',
    ),
  );
  const cta = document.createElement('a');
  cta.className = 'btn btn-primary backbone-map-cta';
  cta.href = 'https://map.kmcd.dev/';
  cta.target = '_blank';
  cta.rel = 'noopener noreferrer';
  cta.textContent = 'Explore map.kmcd.dev ↗';
  mapFoot.append(mapCopy, cta);
  mapCard.append(imgLink, mapFoot);
  wrap.append(mapCard);

  if (source.length > 0) {
    const chartCard = div('tel-visual-stage');
    const head = div('tel-visual-head');
    head.append(
      div(
        'tel-visual-title',
        regions.length > 0 ? 'Public Peering Capacity by Region' : 'Top Peering Hubs by Capacity',
      ),
      div('tel-visual-caption', 'Aggregate IXP port capacity reported through PeeringDB'),
    );
    chartCard.append(head);

    const svg = buildHorizontalChartSvg(source, {
      valueFmt: (v) => `${v.toFixed(1)} Tbps`,
      barColor: '#58ccf5',
      ariaLabel: 'Public internet peering capacity in terabits per second',
      labelWidth: 185,
      maxLabelChars: 24,
      viewWidth: 1040,
    });
    if (svg) chartCard.append(svg);
    wrap.append(chartCard);
  }

  return wrap;
}
