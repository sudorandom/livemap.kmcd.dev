export const TELEMETRY_PAGES = [
  {
    id: 'disruptions',
    slug: 'alerts',
    href: '/alerts/',
    label: 'Alerts & Outages',
    shortLabel: 'Alerts',
    group: 'incidents',
    dot: '#f25563',
    blurb: 'Verified outages and live BGP routing alerts',
  },
  {
    id: 'seizures',
    slug: 'seizures',
    href: '/seizures/',
    label: 'Law Enforcement Seizures',
    shortLabel: 'Seizures',
    group: 'incidents',
    dot: '#f6c453',
    blurb: 'BGP IP sinkholes and DNS domain seizures',
  },
  {
    id: 'flappiest',
    slug: 'flappy',
    href: '/flappy/',
    label: 'Flappy Networks',
    shortLabel: 'Flappy Networks',
    group: 'incidents',
    dot: '#f5a63d',
    blurb: 'Chronic route withdrawals and link flaps',
  },
  {
    id: 'ddos',
    slug: 'ddos',
    href: '/ddos/',
    label: 'DDoS Mitigation',
    shortLabel: 'DDoS Mitigation',
    group: 'incidents',
    dot: '#b388ff',
    blurb: 'RFC 7999 BGP blackhole communities',
  },
  {
    id: 'vulnerabilities',
    slug: 'cves',
    href: '/cves/',
    label: 'Exploited CVEs',
    shortLabel: 'Exploited CVEs',
    group: 'incidents',
    dot: '#f47295',
    blurb: 'CISA Known Exploited Vulnerabilities',
  },
  {
    id: 'volatility',
    slug: 'volatility',
    href: '/volatility/',
    label: 'Regional Volatility',
    shortLabel: 'Regional Volatility',
    group: 'metrics',
    dot: '#f4704f',
    blurb: 'Countries experiencing elevated route churn',
  },
  {
    id: 'rpki',
    slug: 'rpki',
    href: '/rpki/',
    label: 'RPKI Security',
    shortLabel: 'RPKI Security',
    group: 'metrics',
    dot: '#2fd997',
    blurb: 'Cryptographic route origin validation',
  },
  {
    id: 'ipv6',
    slug: 'ipv6',
    href: '/ipv6/',
    label: 'IPv6 Adoption',
    shortLabel: 'IPv6 Adoption',
    group: 'metrics',
    dot: '#7b9dff',
    blurb: 'IPv6 share of globally routed prefixes',
  },
  {
    id: 'backbone',
    slug: 'backbone',
    href: '/backbone/',
    label: 'Internet Backbone',
    shortLabel: 'Internet Backbone',
    group: 'metrics',
    dot: '#58ccf5',
    blurb: 'Peering hubs, IXPs, and submarine cables',
  },
];

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function buildDropdownItem(page, currentPath) {
  const link = createEl('a', 'nav-dropdown-item');
  link.href = page.href;
  link.dataset.telemetryId = page.id;
  const isActive = currentPath === page.href || currentPath === page.href.slice(0, -1);
  if (isActive) {
    link.classList.add('is-active');
    link.setAttribute('aria-current', 'page');
  }

  const dot = createEl('span', 'nav-dropdown-dot');
  dot.style.background = page.dot;
  dot.setAttribute('aria-hidden', 'true');

  const copy = createEl('span', 'nav-dropdown-copy');
  const titleRow = createEl('span', 'nav-dropdown-title-row');
  titleRow.append(createEl('span', 'nav-dropdown-title', page.label));
  const badge = createEl('span', 'nav-dropdown-badge mono');
  badge.hidden = true;
  titleRow.append(badge);
  copy.append(titleRow, createEl('span', 'nav-dropdown-blurb', page.blurb));

  link.append(dot, copy);
  return link;
}

export function updateNavTelemetryBadges({ alertsCount = 0, alertsSevere = false } = {}) {
  const alertsLink = document.querySelector('.nav-dropdown-item[data-telemetry-id="disruptions"]');
  if (alertsLink) {
    const badge = alertsLink.querySelector('.nav-dropdown-badge');
    if (badge) {
      if (alertsCount > 0) {
        badge.hidden = false;
        badge.textContent = String(alertsCount);
        badge.className = alertsSevere
          ? 'nav-dropdown-badge snap-tab-badge is-red mono'
          : 'nav-dropdown-badge snap-tab-badge is-amber mono';
      } else {
        badge.hidden = true;
      }
    }
  }
}

export function initFooter() {
  const footer = document.querySelector('footer.site-footer');
  if (!footer) return;

  const currentPath = window.location.pathname.endsWith('/')
    ? window.location.pathname
    : `${window.location.pathname}/`;

  const inner = createEl('div', 'footer-shell');

  const grid = createEl('div', 'footer-grid');

  // Column 1: Brand & Observatory summary
  const brandCol = createEl('div', 'footer-brand-col');
  const brandLink = createEl('a', 'footer-brand-mark');
  brandLink.href = '/';
  brandLink.append(
    createEl('span', 'footer-brand-dot'),
    createEl('span', 'footer-brand-name', 'livemap.kmcd.dev'),
  );
  const desc = createEl(
    'p',
    'footer-brand-desc',
    'A 24/7 global BGP routing observatory and 4K broadcast built in Rust and WebGL2. Live telemetry from 80,000+ autonomous networks, updated continuously.',
  );
  const metaLinks = createEl('div', 'footer-brand-links mono');
  for (const [label, href] of [
    ['Technical Writeup ↗', 'https://kmcd.dev/posts/live-internet-map/'],
    ['GitHub Source ↗', 'https://github.com/sudorandom/livemap.kmcd.dev'],
  ]) {
    const a = createEl('a', 'footer-meta-link', label);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    metaLinks.append(a);
  }
  brandCol.append(brandLink, desc, metaLinks);

  function buildLinkCol(heading, links) {
    const col = createEl('div', 'footer-col');
    col.append(createEl('h3', 'footer-col-heading mono', heading));
    const ul = createEl('ul', 'footer-col-list');
    for (const item of links) {
      const li = createEl('li');
      const a = createEl('a', 'footer-col-link');
      a.href = item.href;
      if (item.external) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      if (item.dot) {
        const dot = createEl('span', 'footer-link-dot');
        dot.style.background = item.dot;
        dot.setAttribute('aria-hidden', 'true');
        a.append(dot);
      }
      a.append(createEl('span', '', item.label));
      if (!item.external && (currentPath === item.href || currentPath === item.href.slice(0, -1))) {
        a.classList.add('is-current');
        a.setAttribute('aria-current', 'page');
      }
      li.append(a);
      ul.append(li);
    }
    col.append(ul);
    return col;
  }

  const activityCol = buildLinkCol(
    'Live Activity',
    TELEMETRY_PAGES.filter((p) => p.group === 'incidents').map((p) => ({
      label: p.label,
      href: p.href,
      dot: p.dot,
    })),
  );

  const metricsCol = buildLinkCol(
    'Global Metrics',
    TELEMETRY_PAGES.filter((p) => p.group === 'metrics').map((p) => ({
      label: p.label,
      href: p.href,
      dot: p.dot,
    })),
  );

  const ecosystemCol = buildLinkCol('Broadcast & More', [
    { label: 'Live 4K Stream', href: '/' },
    { label: 'Stream Soundtracks', href: '/music/' },
    { label: 'YouTube Live ↗', href: 'https://www.youtube.com/channel/UCA9eO4Gt-Ua6lAEGzWQHQFA', external: true },
    { label: 'Twitch Stream ↗', href: 'https://www.twitch.tv/sudorandom', external: true },
    { label: 'BGP Guide (bgp.kmcd.dev) ↗', href: 'https://bgp.kmcd.dev/', external: true },
    { label: 'Cable Map (map.kmcd.dev) ↗', href: 'https://map.kmcd.dev/', external: true },
  ]);

  grid.append(brandCol, activityCol, metricsCol, ecosystemCol);

  const bottom = createEl('div', 'footer-bottom');
  bottom.append(
    createEl(
      'p',
      'footer-sources',
      'Feeds: RIPE NCC RIS Live · RouteViews · Cloudflare Radar · ICANN CZDS · CISA KEV · PeeringDB · Tranco',
    ),
  );
  const authorLink = createEl('a', 'footer-author mono', 'Built by Kevin McDonald (kmcd.dev) ↗');
  authorLink.href = 'https://kmcd.dev/';
  authorLink.target = '_blank';
  authorLink.rel = 'noopener noreferrer';
  bottom.append(authorLink);

  inner.append(grid, bottom);
  footer.replaceChildren(inner);
}

export function initNavigation() {
  initFooter();
  const dropdown = document.querySelector('.nav-dropdown');
  if (!dropdown) return;
  const trigger = dropdown.querySelector('.nav-dropdown-trigger');
  let menu = dropdown.querySelector('.nav-dropdown-menu');
  if (!trigger) return;

  const currentPath = window.location.pathname.endsWith('/')
    ? window.location.pathname
    : `${window.location.pathname}/`;

  const isTelemetryPage = TELEMETRY_PAGES.some((p) => p.href === currentPath);
  if (isTelemetryPage) {
    trigger.classList.add('is-current');
  }

  if (!menu) {
    menu = createEl('div', 'nav-dropdown-menu');
    menu.id = 'telemetry-nav-menu';
    menu.setAttribute('role', 'menu');
    dropdown.append(menu);
  }
  trigger.setAttribute('aria-controls', menu.id);

  // Build structured two-group menu
  menu.replaceChildren();
  const grid = createEl('div', 'nav-dropdown-grid');

  const incidentsCol = createEl('div', 'nav-dropdown-group');
  incidentsCol.append(createEl('div', 'nav-dropdown-group-label mono', 'Live Activity'));
  for (const page of TELEMETRY_PAGES.filter((p) => p.group === 'incidents')) {
    const item = buildDropdownItem(page, currentPath);
    item.setAttribute('role', 'menuitem');
    incidentsCol.append(item);
  }

  const metricsCol = createEl('div', 'nav-dropdown-group');
  metricsCol.append(createEl('div', 'nav-dropdown-group-label mono', 'Global Metrics'));
  for (const page of TELEMETRY_PAGES.filter((p) => p.group === 'metrics')) {
    const item = buildDropdownItem(page, currentPath);
    item.setAttribute('role', 'menuitem');
    metricsCol.append(item);
  }

  grid.append(incidentsCol, metricsCol);
  menu.append(grid);

  let isOpen = false;
  function setOpen(next) {
    isOpen = next;
    dropdown.classList.toggle('is-open', isOpen);
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  }

  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!isOpen);
  });

  document.addEventListener('click', (e) => {
    if (isOpen && !dropdown.contains(e.target)) {
      setOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      setOpen(false);
      trigger.focus();
    }
  });

  // Allow keyboard down-arrow from trigger into first menu link
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true);
        menu.querySelector('a')?.focus();
      }
    }
  });

  menu.addEventListener('keydown', (e) => {
    const items = Array.from(menu.querySelectorAll('a'));
    const idx = items.indexOf(document.activeElement);
    if (idx === -1) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    }
  });
}
