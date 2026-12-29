import { DashboardStream, rpc } from './rpcClient';
import { GuestStudioPublisher, type GuestStudioRuntimeState } from './guestStudio';

const SLIDES = [
  { id: '', label: 'Auto Rotation', dot: '#5fd4ff' },
  { id: 'states', label: 'BGP Events', dot: '#b0b0b0' },
  { id: 'flappiest', label: 'Flappiest', dot: '#ffa033' },
  { id: 'ddos', label: 'DDoS Mitigation', dot: '#d296ff' },
  { id: 'seizures', label: 'Seizures', dot: '#f6c453' },
  { id: 'latency', label: 'Ping Looking Glass', dot: '#38bdf8' },
  { id: 'vulnerabilities', label: 'Exploited CVEs', dot: '#ff809e' },
  { id: 'countries', label: 'Volatility', dot: '#ff6b4a' },
  { id: 'rpki', label: 'RPKI', dot: '#00f5a0' },
  { id: 'ipv6', label: 'IPv6', dot: '#7b9dff' },
  { id: 'backbone', label: 'Backbone', dot: '#5fd4ff' },
];

const STYLE_BADGE = {
  deep_house: ['Deep House', 'is-house'],
  ambient: ['Ambient', 'is-ambient'],
  chill_beats: ['Chill Beats', 'is-chill'],
  lofi_girl: ['Lo-Fi Study', 'is-lofi'],
  lofi_boy: ['Nocturnal Lo-Fi', 'is-lofi'],
  synth_lofi: ['Lo-Fi Synth', 'is-lofi'],
  downtempo: ['Downtempo', 'is-lofi'],
  smooth_jazz: ['Smooth Jazz', 'is-jazz'],
  acid_house: ['Acid House', 'is-acid'],
  tech_noir: ['Tech Noir', 'is-acid'],
  hacker: ['Hacker Synth', 'is-hacker'],
  suspense: ['Suspense', 'is-suspense'],
};

const PLATFORM_META = {
  youtube: {
    label: 'YouTube',
    cls: 'is-youtube',
    svg: '<svg class="plat-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff3b4e" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8z"/><polygon fill="#ffffff" points="9.6 15.6 15.8 12 9.6 8.4 9.6 15.6"/></svg>',
  },
  twitch: {
    label: 'Twitch',
    cls: 'is-twitch',
    svg: '<svg class="plat-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#a970ff" d="M4.3 2 2 5.9v14.2h5.2V23l3.1-2.9h4.6L21 14V2H4.3zm14.7 11-3.1 3.1h-5l-2.7 2.5v-2.5H4.9V4.2h14.1V13z"/><rect fill="#a970ff" x="14.2" y="7" width="2" height="5.2"/><rect fill="#a970ff" x="9.6" y="7" width="2" height="5.2"/></svg>',
  },
  file: {
    label: 'File',
    cls: 'is-system',
    svg: '<svg class="plat-icon" viewBox="0 0 24 24" fill="none" stroke="#8ea8c4" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  },
  fake: {
    label: 'Test',
    cls: 'is-system',
    svg: '<svg class="plat-icon" viewBox="0 0 24 24" fill="none" stroke="#5fd4ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  },
  system: {
    label: 'Bot',
    cls: 'is-system',
    svg: '<svg class="plat-icon" viewBox="0 0 24 24" fill="none" stroke="#5fd4ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/></svg>',
  },
};

function renderPlatformBadge(kind) {
  const key = String(kind || 'system').toLowerCase();
  const meta = PLATFORM_META[key] || { label: key.toUpperCase(), cls: 'is-system', svg: '' };
  return `<span class="plat-tag ${meta.cls}">${meta.svg}<span>${escapeHtml(meta.label)}</span></span>`;
}

const READINESS_ICONS = {
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
};

function setReadinessPill(id, subId, level, text) {
  const el = $(id);
  if (!el) return;
  el.className = `readiness-pill is-${level}`;
  const icon = el.querySelector('.readiness-icon');
  if (icon) icon.innerHTML = READINESS_ICONS[level] || READINESS_ICONS.warn;
  if ($(subId)) $(subId).textContent = text;
}

let latestStatus = null;
let latestChat = [];
let latestEvents = [];
let lastDraftPost = null;
let lastPreviewCapturedAt = 0;
let lastPreviewVCapturedAt = 0;
let editableRotatingTitles = [];
let editingOutputId = null;
let outNameManuallyEdited = false;
let refreshInFlight = false;
let pollTick = 0;
const expandedOutputLogIds = new Set();
const collapsedEmbedOutputIds = new Set();
const expandedLogEventIds = new Set();
let selectedPipelineNode = null;
let lastPipelineEdgeSpecs = [];
let lastDetailOutputId = null;
let formsHydrated = false;
let currentRoute = '/';
let chatPlatformFilter = '';
let logCategoryFilter = '';
let savedVolumeBeforeMute = 0.85;
let activeOverlayLayout: 'normal' | 'vertical' = 'normal';
const overlayDrafts: Record<'normal' | 'vertical', {
  title: string;
  body: string;
  position: string;
  accent_color: string;
  x_pct: number;
  y_pct: number;
  minutes: number;
}> = {
  normal: { title: '', body: '', position: 'above_deck', accent_color: '#5fd4ff', x_pct: 50, y_pct: 75, minutes: 0 },
  vertical: { title: '', body: '', position: 'above_deck', accent_color: '#5fd4ff', x_pct: 50, y_pct: 75, minutes: 0 },
};

const $ = (id: string): any => document.getElementById(id);

const TOAST_ICONS = {
  info: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  success: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  warn: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  error: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
};

function inferToastKind(msg) {
  const s = String(msg || '').toLowerCase();
  if (s.startsWith('error') || s.includes('failed') || s.includes('invalid')) return 'error';
  if (s.includes('already in progress') || s.includes('blocked') || s.includes('skipped') || s.includes('missing')) return 'warn';
  if (s.includes('saved') || s.includes('started') || s.includes('stopped') || s.includes('updated') || s.includes('synced') || s.includes('added') || s.includes('published') || s.includes('captured')) return 'success';
  return 'info';
}

function showToast(msg: any, explicitKind?: string) {
  const stack = $('toast-stack');
  if (!stack || !msg) return;
  const text = String(msg).trim();
  if (!text) return;
  const kind = explicitKind || inferToastKind(text);

  // Deduplicate identical active toast by resetting its dismiss timer
  const existing = (Array.from(stack.children) as any[]).find(
    (node) => node.dataset.toastMsg === text && !node.classList.contains('is-leaving'),
  );
  if (existing && existing._resetTimer) {
    existing._resetTimer();
    return;
  }

  // Keep at most 4 toasts stacked
  while (stack.children.length >= 4) {
    stack.firstElementChild.remove();
  }

  const item = document.createElement('div') as any;
  item.className = `toast is-${kind}`;
  item.dataset.toastMsg = text;
  item.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  item.innerHTML = `
    ${TOAST_ICONS[kind] || TOAST_ICONS.info}
    <div class="toast-msg">${escapeHtml(text)}</div>
    <button type="button" class="toast-close" aria-label="Dismiss notification">&times;</button>
  `;

  const dismiss = () => {
    if (item.classList.contains('is-leaving')) return;
    window.clearTimeout(item._timer);
    item.classList.add('is-leaving');
    window.setTimeout(() => item.remove(), 140);
  };

  const durationMs = kind === 'error' ? 0 : 4200;
  item._resetTimer = () => {
    window.clearTimeout(item._timer);
    if (durationMs > 0) {
      item._timer = window.setTimeout(dismiss, durationMs);
    }
  };

  item.querySelector('.toast-close').addEventListener('click', dismiss);
  item.addEventListener('mouseenter', () => window.clearTimeout(item._timer));
  item.addEventListener('mouseleave', () => item._resetTimer());

  stack.appendChild(item);
  item._resetTimer();
}

function confirmAction(title: string, message: string, okLabel = 'Confirm', isDanger = true): Promise<boolean> {
  const dlg = $('confirm-dialog') as HTMLDialogElement | null;
  if (!dlg || typeof dlg.showModal !== 'function') {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  $('confirm-dialog-title').textContent = title;
  $('confirm-dialog-msg').textContent = message;
  const okBtn = $('confirm-dialog-ok') as HTMLButtonElement;
  const cancelBtn = $('confirm-dialog-cancel') as HTMLButtonElement;
  okBtn.textContent = okLabel;
  okBtn.className = `btn ${isDanger ? 'btn-danger' : 'btn-primary'}`;

  return new Promise((resolve) => {
    const cleanup = (result: boolean) => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onCancel);
      if (dlg.open) dlg.close();
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = (ev?: Event) => {
      ev?.preventDefault();
      cleanup(false);
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onCancel);
    dlg.showModal();
    cancelBtn.focus();
  });
}

function fmtVolumeReadout(volPct: number): string {
  const pct = Math.max(0, Math.round(volPct));
  if (pct <= 0) return '0% (-∞ dB)';
  const db = 20 * Math.log10(pct / 100);
  const sign = db > 0.05 ? '+' : '';
  return `${pct}% (${sign}${db.toFixed(1)} dB)`;
}

function fmtLevelDb(levelDb: number | undefined, playing: boolean): { text: string; cls: string } {
  if (!playing || levelDb === undefined || !Number.isFinite(levelDb) || levelDb <= -90) {
    return { text: '-∞ dBFS', cls: 'badge is-neutral mono' };
  }
  const text = `${levelDb.toFixed(1)} dBFS`;
  const cls = levelDb >= -3 ? 'badge is-warn mono' : 'badge is-live mono';
  return { text, cls };
}

function fmtBytesGb(bytes) {
  if (!bytes) return '0.0';
  return (bytes / 1024 ** 3).toFixed(1);
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function fmtUptime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// --- Client-Side 5-Tab Router (with legacy route aliases) ---
let activeActivityTab: 'chat' | 'logs' = 'chat';
let lastConnectedAt = 0;
let lastSlideKey = '';
let lastPlaylistKey = '';

const CHAT_PLATFORMS = new Set(['youtube', 'twitch', 'system']);
const LOG_CATEGORIES = new Set(['stream', 'human', 'browser', 'audio', 'digest', 'upload']);

function buildActivityUrl(tab: 'chat' | 'logs'): string {
  const qs = new URLSearchParams();
  if (tab === 'chat') {
    if (chatPlatformFilter && CHAT_PLATFORMS.has(chatPlatformFilter)) {
      qs.set('platform', chatPlatformFilter);
    }
    const q = ($('chat-search')?.value || '').trim();
    if (q) qs.set('q', q);
  } else {
    if (logCategoryFilter && LOG_CATEGORIES.has(logCategoryFilter)) {
      qs.set('category', logCategoryFilter);
    }
    const q = ($('log-search')?.value || '').trim();
    if (q) qs.set('q', q);
  }
  const suffix = qs.toString();
  return `/activity/${tab}${suffix ? `?${suffix}` : ''}`;
}

function syncActivityUrl(push = false) {
  if (currentRoute !== '/activity') return;
  const nextUrl = buildActivityUrl(activeActivityTab);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl !== nextUrl) {
    if (push) window.history.pushState({}, '', nextUrl);
    else window.history.replaceState({}, '', nextUrl);
  }
}

function applyActivityFiltersFromUrl(tab: 'chat' | 'logs') {
  const qs = new URLSearchParams(window.location.search);
  if (tab === 'chat') {
    const plat = (qs.get('platform') || '').toLowerCase();
    chatPlatformFilter = CHAT_PLATFORMS.has(plat) ? plat : '';
    document.querySelectorAll<HTMLElement>('#chat-filters .chip-btn').forEach((b) => {
      b.classList.toggle('is-active', (b.dataset.chatPlat || '') === chatPlatformFilter);
    });
    if ($('chat-search')) $('chat-search').value = qs.get('q') || '';
  } else {
    const cat = (qs.get('category') || '').toLowerCase();
    logCategoryFilter = LOG_CATEGORIES.has(cat) ? cat : '';
    document.querySelectorAll<HTMLElement>('#log-filters .chip-btn').forEach((b) => {
      b.classList.toggle('is-active', (b.dataset.logCat || '') === logCategoryFilter);
    });
    if ($('log-search')) $('log-search').value = qs.get('q') || '';
  }
}

function setActivityTab(tab: 'chat' | 'logs', updateUrl = true) {
  activeActivityTab = tab;
  document.querySelectorAll<HTMLElement>('#activity-subnav .seg-tab').forEach((btn) => {
    const active = btn.dataset.actTab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll<HTMLElement>('#page-activity .sub-pane').forEach((pane) => {
    pane.classList.toggle('is-active', pane.dataset.actPane === tab);
  });
  if (updateUrl) {
    syncActivityUrl(true);
  }
  if (tab === 'chat') {
    markChatSeen();
    updateChatNavBadge();
    requestAnimationFrame(() => {
      if (chatAutoFollow) scrollChatToBottom(false);
    });
  }
}

const DESTINATIONS_TABS = new Set(['input', 'outputs', 'metadata', 'accounts', 'recaps']);

function resolveRoute(raw: string): {
  page: string;
  url: string;
  destTab?: string;
  actTab?: 'chat' | 'logs';
  selectAudio?: boolean;
  selectControl?: boolean;
} {
  const path = (raw || '/').replace(/\/+$/, '') || '/';
  if (path === '/layout' || path === '/stage') {
    return { page: '/', url: '/', selectControl: true };
  }
  if (path === '/music' || path === '/audio') return { page: '/', url: '/', selectAudio: true };
  if (path === '/streams' || path === '/destinations') {
    return { page: '/destinations', url: '/destinations/input', destTab: 'input' };
  }
  if (path.startsWith('/destinations/') || path.startsWith('/streams/')) {
    const sub = path.split('/')[2] || '';
    const tab = DESTINATIONS_TABS.has(sub) ? sub : 'input';
    return { page: '/destinations', url: `/destinations/${tab}`, destTab: tab };
  }
  if (path === '/chat' || path === '/activity' || path === '/activity/chat') {
    return { page: '/activity', url: '/activity/chat', actTab: 'chat' };
  }
  if (path === '/logs' || path === '/activity/logs') {
    return { page: '/activity', url: '/activity/logs', actTab: 'logs' };
  }
  return { page: '/', url: '/' };
}

function navigateTo(route, push = true) {
  const resolved = resolveRoute(route || '/');
  currentRoute = resolved.page;
  if (push) {
    const nextUrl = resolved.page === '/activity' ? buildActivityUrl(resolved.actTab || 'chat') : resolved.url;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
  } else if (window.location.pathname !== resolved.url) {
    window.history.replaceState({}, '', `${resolved.url}${window.location.search}`);
  }
  document.querySelectorAll<HTMLElement>('.page').forEach((sec) => {
    sec.classList.toggle('is-active', sec.dataset.page === resolved.page);
  });
  document.querySelectorAll<HTMLElement>('[data-route]').forEach((el) => {
    if (el.classList.contains('nav-tab')) {
      const isAct = el.dataset.route === resolved.page;
      el.classList.toggle('is-active', isAct);
      if (isAct) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
  });
  if (resolved.page === '/') {
    if (resolved.selectAudio) {
      selectedPipelineNode = { type: 'audio', id: 'audio' };
      if (latestStatus) renderStatus(latestStatus);
    } else if (resolved.selectControl) {
      selectedPipelineNode = { type: 'control', id: 'control' };
      if (latestStatus) renderStatus(latestStatus);
      syncVisualStage();
    }
    requestAnimationFrame(drawPipelineEdges);
  }
  if (resolved.page === '/destinations') {
    setStreamsTab(resolved.destTab || 'input', false);
  }
  if (resolved.page === '/activity') {
    const tab = resolved.actTab || 'chat';
    if (!push) {
      applyActivityFiltersFromUrl(tab);
    }
    setActivityTab(tab, false);
    if (tab === 'chat') renderChat();
    else renderEvents();
  }
}

function openLiveControlSection(sectionKey?: 'onair' | 'overlay' | 'program' | 'polls' | 'pip') {
  if (currentRoute !== '/') {
    navigateTo('/', true);
  }
  selectedPipelineNode = { type: 'control', id: 'control' };
  if (latestStatus) {
    renderPipelineAndDetails(latestStatus);
  } else {
    const ctrlEl = $('node-detail-control');
    if (ctrlEl) ctrlEl.hidden = false;
  }
  if (sectionKey) {
    const sec = document.querySelector<HTMLDetailsElement>(
      `#ctrl-accordion-stack details[data-ctrl-section="${sectionKey}"]`,
    );
    if (sec) {
      sec.open = true;
      requestAnimationFrame(() => {
        syncVisualStage();
        sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      return;
    }
  }
  requestAnimationFrame(() => {
    syncVisualStage();
    $('node-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

document.querySelectorAll<HTMLElement>('#activity-subnav .seg-tab').forEach((btn) => {
  btn.addEventListener('click', () => setActivityTab(btn.dataset.actTab === 'logs' ? 'logs' : 'chat', true));
});

document.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement | null;
  const link = target?.closest<HTMLElement>('a[data-route]');
  if (!link) return;
  ev.preventDefault();
  const targetRoute =
    (link.dataset.route === '/streams' || link.dataset.route === '/destinations') && link.dataset.stab
      ? `/destinations/${link.dataset.stab}`
      : link.dataset.route;
  navigateTo(targetRoute, true);
});

window.addEventListener('popstate', () => {
  navigateTo(window.location.pathname, false);
});

// --- Visual Layout & Overlay Stage Preview ---
function saveCurrentOverlayDraft() {
  overlayDrafts[activeOverlayLayout] = {
    title: $('ov-title')?.value ?? '',
    body: $('ov-body')?.value ?? '',
    position: $('ov-position')?.value || 'above_deck',
    accent_color: $('ov-color')?.value || '#5fd4ff',
    x_pct: Math.max(0, Math.min(95, Number($('ov-x-pct')?.value) || 0)),
    y_pct: Math.max(0, Math.min(95, Number($('ov-y-pct')?.value) || 0)),
    minutes: Number($('ov-minutes')?.value) || 0,
  };
}

function loadOverlayDraftIntoForm(layout: 'normal' | 'vertical') {
  const d = overlayDrafts[layout];
  if ($('ov-title')) $('ov-title').value = d.title;
  if ($('ov-body')) $('ov-body').value = d.body;
  if ($('ov-position')) $('ov-position').value = d.position;
  if ($('ov-color')) $('ov-color').value = d.accent_color;
  if ($('ov-x-pct')) $('ov-x-pct').value = String(Math.round(d.x_pct * 10) / 10);
  if ($('ov-y-pct')) $('ov-y-pct').value = String(Math.round(d.y_pct * 10) / 10);
  if ($('ov-minutes')) $('ov-minutes').value = String(d.minutes);
}

function updateOverlayTabChrome() {
  const isVert = activeOverlayLayout === 'vertical';
  document.querySelectorAll<HTMLElement>('#ov-layout-tabs .ov-layout-tab').forEach((tab) => {
    const active = tab.dataset.ovLayout === activeOverlayLayout;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  if ($('btn-ov-submit')) $('btn-ov-submit').textContent = isVert ? 'Show on 9:16' : 'Show on 16:9';
  if ($('btn-ov-copy')) $('btn-ov-copy').textContent = isVert ? 'Copy to 16:9' : 'Copy to 9:16';

  const activeServerOv = isVert ? latestStatus?.vertical_overlay : latestStatus?.overlay;
  if ($('overlay-badge')) {
    $('overlay-badge').textContent = activeServerOv?.visible ? 'Visible' : 'Hidden';
    $('overlay-badge').className = `badge ${activeServerOv?.visible ? 'is-live' : 'is-neutral'}`;
  }
  if ($('ov-tab-dot-normal')) $('ov-tab-dot-normal').hidden = !latestStatus?.overlay?.visible;
  if ($('ov-tab-dot-vertical')) $('ov-tab-dot-vertical').hidden = !latestStatus?.vertical_overlay?.visible;
}

function setActiveOverlayLayout(layout: 'normal' | 'vertical') {
  if (layout === activeOverlayLayout) return;
  saveCurrentOverlayDraft();
  activeOverlayLayout = layout;
  loadOverlayDraftIntoForm(layout);
  updateOverlayTabChrome();
  syncVisualStage();
}

function isStageVertical(): boolean {
  return activeOverlayLayout === 'vertical' || !!$('chk-vertical-mode')?.checked;
}

function isCtrlSectionOpen(key: string): boolean {
  const el = document.querySelector<HTMLDetailsElement>(
    `#ctrl-accordion-stack details[data-ctrl-section="${key}"]`,
  );
  return !!el?.open;
}

function guestLayoutLabel(layout: string): string {
  switch (layout) {
    case 'map_only':
      return 'Map Only';
    case 'map_pip':
      return 'Map in PiP';
    case 'camera_full':
      return 'Full Camera';
    default:
      return 'Camera PiP';
  }
}

function syncVisualStage() {
  const canvas = $('stage-canvas');
  if (!canvas) return;
  const clean = !!$('chk-clean-mode')?.checked;
  const vertical = isStageVertical();
  const showTrack = $('chk-track-overlay')?.checked !== false;

  canvas.classList.toggle('is-vertical', vertical);
  if ($('stage-res-badge')) {
    $('stage-res-badge').textContent = vertical ? '1080 × 1920 · 9:16 Vertical' : '3840 × 2160 · 16:9 4K';
  }
  $('btn-stage-aspect-16x9')?.classList.toggle('is-active', !vertical);
  $('btn-stage-aspect-9x16')?.classList.toggle('is-active', vertical);

  const stageImg = $('stage-live-img') as HTMLImageElement | null;
  const mapPipImg = $('pv-map-pip-img') as HTMLImageElement | null;
  const pv = vertical ? latestStatus?.preview?.vertical : latestStatus?.preview?.horizontal;
  const nextFrameSrc =
    pv?.available && pv?.captured_at
      ? `${vertical ? '/api/preview-vertical.jpg' : '/api/preview.jpg'}?t=${pv.captured_at}`
      : '';
  if (stageImg) {
    if (nextFrameSrc) {
      if (stageImg.dataset.lastSrc !== nextFrameSrc) {
        stageImg.dataset.lastSrc = nextFrameSrc;
        stageImg.src = nextFrameSrc;
      }
      stageImg.hidden = false;
    } else {
      stageImg.hidden = true;
    }
  }
  if (mapPipImg) {
    if (nextFrameSrc) {
      if (mapPipImg.dataset.lastSrc !== nextFrameSrc) {
        mapPipImg.dataset.lastSrc = nextFrameSrc;
        mapPipImg.src = nextFrameSrc;
      }
      mapPipImg.hidden = false;
    } else {
      mapPipImg.hidden = true;
    }
  }

  // On-Air Studio live preview on stage viewport
  const gst = typeof guestStudio !== 'undefined' ? guestStudio.getState() : {
    previewing: false,
    onAir: false,
    screenSharing: false,
    muted: false,
    peerCount: 0,
    videoActive: false,
    audioActive: false,
    statusText: 'Preview off',
  };
  const gLayout = activeGuestLayout || 'camera_pip';
  const gCorner = $('onair-corner')?.value || 'bottom_right';
  const gScale = Math.max(16, Math.min(48, Number($('onair-scale')?.value ?? 28)));
  const gLabel = ($('onair-label')?.value || '').trim();
  const gMirror = !!$('onair-mirror')?.checked;
  const gHudFull = $('onair-hud-full')?.checked !== false;
  const onAirOpen = isCtrlSectionOpen('onair');
  const showGuestOnStage = gLayout !== 'map_only' && (gst.onAir || gst.previewing || onAirOpen);
  const isFullCam = showGuestOnStage && gLayout === 'camera_full';
  const isMapPip = showGuestOnStage && gLayout === 'map_pip';
  const isCamPip = showGuestOnStage && gLayout === 'camera_pip';

  const guestFullEl = $('pv-guest-full');
  const guestFullVid = $('pv-guest-full-video') as HTMLVideoElement | null;
  const guestFullPh = $('pv-guest-full-placeholder');
  if (guestFullEl) {
    guestFullEl.hidden = !(isFullCam || isMapPip);
    if (guestFullVid) guestFullVid.style.transform = gMirror ? 'scaleX(-1)' : '';
    if (guestFullPh) guestFullPh.hidden = gst.videoActive;
  }

  const mapPipBox = $('pv-map-pip-box');
  if (mapPipBox) {
    mapPipBox.hidden = !isMapPip;
    if (isMapPip) {
      mapPipBox.className = `pv-map-pip-box corner-${gCorner}`;
      mapPipBox.style.width = `${gScale}%`;
    }
  }

  const guestPipBox = $('pv-guest-pip-box');
  const guestPipVid = $('pv-guest-pip-video') as HTMLVideoElement | null;
  const guestPipPh = $('pv-guest-pip-placeholder');
  const guestPipTag = $('pv-guest-pip-tag');
  const guestPipLabel = $('pv-guest-pip-label');
  if (guestPipBox) {
    guestPipBox.hidden = !isCamPip;
    if (isCamPip) {
      guestPipBox.className = `pv-guest-pip-box corner-${gCorner}${gst.onAir ? ' is-live' : ''}`;
      guestPipBox.style.width = `${gScale}%`;
      if (guestPipVid) guestPipVid.style.transform = gMirror ? 'scaleX(-1)' : '';
      if (guestPipPh) guestPipPh.hidden = gst.videoActive;
      if (guestPipTag) {
        guestPipTag.textContent = gst.onAir ? 'ON AIR' : gst.previewing ? 'PREVIEW' : 'CAMERA PIP';
        guestPipTag.className = `pv-guest-pip-tag${gst.onAir ? ' is-live' : ''}`;
      }
      if (guestPipLabel) {
        guestPipLabel.textContent = gLabel || 'Host';
        guestPipLabel.hidden = !gLabel;
      }
    }
  }

  const hideStandardHud = clean || isFullCam;
  $('pv-brand-badge').hidden = clean || (isFullCam && !gHudFull);
  $('pv-deck').hidden = hideStandardHud || isMapPip;
  $('pv-track-pill').hidden = hideStandardHud || !showTrack;

  const activeSlideId = latestStatus?.view?.active_slide || '';
  const slideMeta = SLIDES.find((s) => s.id === activeSlideId) || SLIDES[0];
  $('pv-deck-dot').style.backgroundColor = slideMeta.dot;
  $('pv-deck-title').textContent = (activeSlideId ? slideMeta.label : 'BGP EVENTS').toUpperCase();
  $('pv-deck-mode').textContent = latestStatus?.view?.auto_cycle ? 'AUTO' : 'PINNED';

  const curTrack = latestStatus?.audio?.playlist?.[latestStatus?.audio?.current_index];
  $('pv-track-name').textContent = curTrack ? curTrack.title : 'Procedural Synth Radio';

  // Custom Overlay preview
  saveCurrentOverlayDraft();
  const pos = $('ov-position').value || 'above_deck';
  const title = $('ov-title').value.trim();
  const body = $('ov-body').value.trim();
  const accent = $('ov-color').value || '#5fd4ff';
  const xPct = Math.max(0, Math.min(95, Number($('ov-x-pct')?.value) || 0));
  const yPct = Math.max(0, Math.min(95, Number($('ov-y-pct')?.value) || 0));
  const ovBox = $('pv-overlay-box');
  const activeServerOv = activeOverlayLayout === 'vertical' ? latestStatus?.vertical_overlay : latestStatus?.overlay;
  const hasDraft = title.length > 0 || body.length > 0;
  const showPreview = !hideStandardHud && (activeServerOv?.visible || hasDraft);
  const overlaySectionOpen = isCtrlSectionOpen('overlay');

  if ($('ov-coords-row')) {
    $('ov-coords-row').hidden = pos !== 'custom';
  }

  // Only show placement hotspots when actively positioning an Overlay Message
  document.querySelectorAll<HTMLElement>('.pv-hotspot').forEach((h) => {
    h.classList.toggle('is-selected', h.dataset.ovPos === pos);
    h.hidden = hideStandardHud || !overlaySectionOpen;
  });

  if (showPreview && hasDraft) {
    ovBox.hidden = false;
    if (pos === 'custom') {
      ovBox.className = 'pv-overlay-box is-custom';
      ovBox.style.left = `${xPct}%`;
      ovBox.style.top = `${yPct}%`;
      ovBox.style.right = '';
      ovBox.style.bottom = '';
      ovBox.style.transform = '';
    } else {
      ovBox.className = `pv-overlay-box pos-${pos}`;
      ovBox.style.left = '';
      ovBox.style.top = '';
      ovBox.style.right = '';
      ovBox.style.bottom = '';
      ovBox.style.transform = '';
    }
    ovBox.style.borderColor = `${accent}99`;
    $('pv-overlay-dot').style.backgroundColor = accent;
    $('pv-overlay-title').textContent = title;
    $('pv-overlay-title').style.color = accent;
    $('pv-overlay-body').textContent = body;
  } else {
    ovBox.hidden = true;
  }

  // Swatch active ring
  document.querySelectorAll<HTMLElement>('#ov-swatches .swatch').forEach((s) => {
    s.classList.toggle('is-active', (s.dataset.color || '').toLowerCase() === accent.toLowerCase());
  });

  // Periodic Stream Poll preview on stage viewport (matches real viewer bottom-left / vertical top)
  const pollBox = $('pv-poll-box');
  if (pollBox) {
    const pollEnabled = !!$('poll-enabled')?.checked;
    const ap = latestStatus?.active_poll || {};
    const isPollOpen = ap.phase === 'open';
    const isPollReveal = ap.phase === 'reveal';
    const showPoll = !hideStandardHud && !isMapPip && (isPollOpen || isPollReveal || pollEnabled);
    pollBox.hidden = !showPoll;
    if (showPoll) {
      const nowSec = Math.floor(Date.now() / 1000);
      pollBox.className = `pv-poll-box${isPollReveal ? ' is-reveal' : isPollOpen ? ' is-live' : ' is-sample'}`;
      const kickerEl = $('pv-poll-kicker');
      const timerEl = $('pv-poll-timer');
      const qEl = $('pv-poll-question');
      const ansWrap = $('pv-poll-answer');
      const optsWrap = $('pv-poll-options');

      if (isPollOpen) {
        const rem = Math.max(0, (ap.closes_at || 0) - nowSec);
        if (kickerEl) kickerEl.textContent = 'LIVE POLL';
        if (timerEl) timerEl.textContent = fmtTime(rem);
        if (qEl) qEl.textContent = ap.question || 'Active poll';
        if (ansWrap) ansWrap.hidden = true;
        if (optsWrap) {
          const opts = Array.isArray(ap.options) ? ap.options : [];
          const totalVotes = Number(ap.total_votes || 0);
          optsWrap.hidden = false;
          optsWrap.innerHTML = opts
            .map((opt: any, idx: number) => {
              const votes = Number(opt.votes || 0);
              const pct = totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0;
              return `<div class="pv-poll-opt"><span class="pv-poll-opt-fill" style="width:${pct}%"></span><span class="pv-poll-opt-lbl"><em class="mono">${idx + 1}</em>${escapeHtml(opt.label || '')}</span>${totalVotes > 0 ? `<span class="pv-poll-opt-pct mono">${pct}%</span>` : ''}</div>`;
            })
            .join('');
        }
      } else if (isPollReveal) {
        const rem = Math.max(0, (ap.reveal_until || 0) - nowSec);
        if (kickerEl) kickerEl.textContent = 'POLL ANSWER';
        if (timerEl) timerEl.textContent = fmtTime(rem);
        if (qEl) qEl.textContent = ap.question || '';
        if (ansWrap) {
          ansWrap.hidden = false;
          if ($('pv-poll-answer-headline')) $('pv-poll-answer-headline').textContent = ap.answer_headline || '';
          if ($('pv-poll-answer-detail')) $('pv-poll-answer-detail').textContent = ap.answer_detail || '';
        }
        if (optsWrap) optsWrap.hidden = true;
      } else {
        const rem = Math.max(0, (ap.next_poll_at || 0) - nowSec);
        const mins = rem > 0 ? Math.ceil(rem / 60) : Number($('poll-interval')?.value || 30);
        if (kickerEl) kickerEl.textContent = 'POLL PREVIEW';
        if (timerEl) timerEl.textContent = `next ~${mins}m`;
        if (qEl) qEl.textContent = 'What is the live round-trip ping between New York and Frankfurt?';
        if (ansWrap) ansWrap.hidden = true;
        if (optsWrap) {
          optsWrap.hidden = false;
          optsWrap.innerHTML = ['45 - 65 ms', '65 - 85 ms', '85 - 105 ms', '105 - 125 ms']
            .map(
              (lbl, idx) =>
                `<div class="pv-poll-opt"><span class="pv-poll-opt-lbl"><em class="mono">${idx + 1}</em>${lbl}</span></div>`,
            )
            .join('');
        }
      }
    }
  }

  // PiP preview box (mapped from 3840x2160 or 1080x1920 coordinates)
  const pipEnabled = !!$('pip-enabled')?.checked;
  const pipBox = $('pv-pip-box');
  if (pipEnabled && !isFullCam) {
    const canvasW = vertical ? 1080 : 3840;
    const canvasH = vertical ? 1920 : 2160;
    const w = Math.max(320, Number($('pip-w').value) || 960);
    const h = Math.max(180, Number($('pip-h-in').value) || 540);
    const x = Math.max(0, Math.min(canvasW - w, Number($('pip-x').value) || 0));
    const y = Math.max(0, Math.min(canvasH - h, Number($('pip-y').value) || 0));
    const op = Number($('pip-opacity').value) || 100;

    pipBox.hidden = false;
    pipBox.style.left = `${(x / canvasW) * 100}%`;
    pipBox.style.top = `${(y / canvasH) * 100}%`;
    pipBox.style.width = `${Math.min(100, (w / canvasW) * 100)}%`;
    pipBox.style.height = `${Math.min(100, (h / canvasH) * 100)}%`;
    pipBox.style.opacity = String(op / 100);
    $('pv-pip-dims').textContent = `${w}×${h}`;
    $('pv-pip-url').textContent = $('pip-url').value.trim() || 'Enter website URL...';
  } else if (pipBox) {
    pipBox.hidden = true;
  }

  // Keep collapsed accordion summary lines fresh
  if ($('ctrl-sum-onair')) {
    const micTxt = gst.muted ? 'Mic muted' : `${$('onair-gain')?.value || 100}% mic`;
    $('ctrl-sum-onair').textContent = gst.onAir
      ? `${guestLayoutLabel(gLayout)} · ${gst.peerCount} viewer${gst.peerCount === 1 ? '' : 's'} · ${micTxt}`
      : gst.previewing
        ? `Previewing ${guestLayoutLabel(gLayout)} · ${micTxt}`
        : `${guestLayoutLabel(gLayout)} · Camera, OBS virtual cam, or screen + mic`;
  }
  if ($('ctrl-sum-overlay')) {
    $('ctrl-sum-overlay').textContent = activeServerOv?.visible
      ? `Live on ${activeOverlayLayout === 'vertical' ? '9:16' : '16:9'}: ${activeServerOv.title || activeServerOv.body || 'Banner active'}`
      : hasDraft
        ? `Draft ready: ${title || body}`
        : 'Draggable banner callouts for 16:9 and 9:16 layouts';
  }
  if ($('ctrl-sum-program')) {
    const disabledSet = new Set<string>(latestStatus?.view?.disabled_slides || []);
    const totalLenses = SLIDES.filter((s) => s.id !== '').length;
    const enabledCount = SLIDES.filter((s) => s.id !== '' && !disabledSet.has(s.id)).length;
    $('ctrl-sum-program').textContent = clean
      ? 'Clean Map (No HUD)'
      : activeSlideId
        ? `Pinned: ${slideMeta.label} · ${enabledCount}/${totalLenses} in auto-rotate`
        : `Auto-rotating ${enabledCount} of ${totalLenses} lenses`;
  }
  if ($('ctrl-sum-polls')) {
    const pollEnabled = !!$('poll-enabled')?.checked;
    const ap = latestStatus?.active_poll || {};
    $('ctrl-sum-polls').textContent =
      ap.phase === 'open'
        ? `Open now: ${ap.question || 'Active poll'}`
        : ap.phase === 'reveal'
          ? `Revealing answer: ${ap.answer_headline || ''}`
          : pollEnabled
            ? `Every ${$('poll-interval')?.value || 30} min · ${$('poll-duration')?.value || 5} min open`
            : 'Automatic polls paused';
  }
  if ($('ctrl-sum-pip')) {
    const urlVal = ($('pip-url')?.value || '').trim();
    $('ctrl-sum-pip').textContent = pipEnabled
      ? `${urlVal || 'Website PiP'} · ${$('pip-w')?.value || 960}×${$('pip-h-in')?.value || 540}`
      : 'GPU-composited web window overlaid on the broadcast';
  }
}

// Drag Custom Overlay box directly on the visual stage (click opens Overlay controls)
(() => {
  let dragging = false;
  let moved = false;
  let offsetX = 0;
  let offsetY = 0;
  let downX = 0;
  let downY = 0;

  $('pv-overlay-box').addEventListener('pointerdown', (ev) => {
    dragging = true;
    moved = false;
    downX = ev.clientX;
    downY = ev.clientY;
    const boxRect = $('pv-overlay-box').getBoundingClientRect();
    offsetX = ev.clientX - boxRect.left;
    offsetY = ev.clientY - boxRect.top;
    $('pv-overlay-box').setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });

  window.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 4) moved = true;
    const canvasRect = $('stage-canvas').getBoundingClientRect();
    const boxRect = $('pv-overlay-box').getBoundingClientRect();
    const maxLeft = Math.max(0, canvasRect.width - boxRect.width);
    const maxTop = Math.max(0, canvasRect.height - boxRect.height);
    const pxLeft = Math.max(0, Math.min(maxLeft, ev.clientX - canvasRect.left - offsetX));
    const pxTop = Math.max(0, Math.min(maxTop, ev.clientY - canvasRect.top - offsetY));
    const xPct = Math.round((pxLeft / canvasRect.width) * 1000) / 10;
    const yPct = Math.round((pxTop / canvasRect.height) * 1000) / 10;
    $('ov-position').value = 'custom';
    $('ov-x-pct').value = String(xPct);
    $('ov-y-pct').value = String(yPct);
    syncVisualStage();
  });

  window.addEventListener('pointerup', () => {
    if (dragging && !moved) {
      openLiveControlSection('overlay');
    }
    dragging = false;
  });
})();

// Drag PiP box directly on the visual stage (click opens PiP controls)
(() => {
  let dragging = false;
  let moved = false;
  let startClientX = 0;
  let startClientY = 0;
  let startX = 0;
  let startY = 0;

  $('pv-pip-box').addEventListener('pointerdown', (ev) => {
    dragging = true;
    moved = false;
    startClientX = ev.clientX;
    startClientY = ev.clientY;
    startX = Number($('pip-x').value) || 0;
    startY = Number($('pip-y').value) || 0;
    $('pv-pip-box').setPointerCapture(ev.pointerId);
  });

  window.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    if (Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) > 4) moved = true;
    const rect = $('stage-canvas').getBoundingClientRect();
    const vertical = isStageVertical();
    const canvasW = vertical ? 1080 : 3840;
    const canvasH = vertical ? 1920 : 2160;
    const w = Number($('pip-w').value) || 960;
    const h = Number($('pip-h-in').value) || 540;
    const dx = ((ev.clientX - startClientX) / rect.width) * canvasW;
    const dy = ((ev.clientY - startClientY) / rect.height) * canvasH;
    $('pip-x').value = String(Math.round(Math.max(0, Math.min(canvasW - w, startX + dx))));
    $('pip-y').value = String(Math.round(Math.max(0, Math.min(canvasH - h, startY + dy))));
    $('pip-position').value = 'custom';
    syncVisualStage();
  });

  window.addEventListener('pointerup', () => {
    if (dragging && !moved) {
      openLiveControlSection('pip');
    }
    dragging = false;
  });
})();

// --- Horizontal Broadcast Pipeline Graph & Inspector ---
function normalizeVariantKey(v) {
  const s = String(v || 'standard').toLowerCase();
  if (s === 'vertical') return 'vertical';
  if (s === 'clean') return 'clean';
  return 'standard';
}

function variantMeta(variant) {
  const key = normalizeVariantKey(variant);
  if (key === 'vertical') {
    return { key, title: 'Vertical (9:16)', short: '9:16 Portrait' };
  }
  if (key === 'clean') {
    return { key, title: 'Clean (No HUD)', short: 'Clean Canvas' };
  }
  return { key, title: 'Standard (16:9)', short: '16:9 Broadcast' };
}

function inferSessionVariant(s) {
  if (s.variant) return normalizeVariantKey(s.variant);
  const mode = String(s.mode || '').toLowerCase();
  if (mode.includes('vertical')) return 'vertical';
  if (mode.includes('clean')) return 'clean';
  return 'standard';
}

function resolveBrowserCollectorUrl(rawUrl, configuredOrigin) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isLoopback = (h) => h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
    const pageOrigin = (window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : ''
    ).replace(/\/+$/, '');
    const proxyOrigin = pageOrigin || String(configuredOrigin || '').replace(/\/+$/, '');
    if (proxyOrigin) {
      const originUrl = new URL(proxyOrigin);
      const isRemoteOrHttps = !isLoopback(originUrl.hostname) || originUrl.protocol === 'https:';
      if (isRemoteOrHttps && (isLoopback(parsed.hostname) || (originUrl.protocol === 'https:' && parsed.protocol === 'http:'))) {
        return proxyOrigin;
      }
    }
  } catch {
    // keep raw value
  }
  return trimmed;
}

function formatDestinationHost(summary, kind) {
  const raw = String(summary || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (!raw) return kind === 'fake' ? 'Simulated encoder' : '';
  try {
    if (/^[a-z]+:\/\//i.test(raw)) {
      const parsed = new URL(raw);
      return parsed.host || raw;
    }
  } catch {
    // fallback to raw path for local recordings
  }
  return raw;
}

function formatBitrateLabel(kbps) {
  const n = Number(kbps || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)} Mbps`;
  return `${n} kbps`;
}

function extractYoutubeVideoId(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,32}$/.test(v)) return v;
    const pathMatch = parsed.pathname.match(/^\/(?:live|embed|shorts)\/([a-zA-Z0-9_-]{6,32})/);
    if (pathMatch) return pathMatch[1];
    if (parsed.hostname.includes('youtu.be')) {
      const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{6,32}$/.test(seg)) return seg;
    }
  } catch {
    if (/^[a-zA-Z0-9_-]{6,32}$/.test(raw)) return raw;
  }
  return '';
}

function resolveBroadcastEmbed(
  o: any,
  keysInfo: any,
): { src: string; label: string; vertical: boolean } | null {
  const kind = String(o?.kind || '').toLowerCase();
  const [rw, rh] = String(o?.resolution || '1920x1080')
    .split('x')
    .map((n) => parseInt(n, 10) || 0);
  const vertical = String(o?.variant || '').toLowerCase() === 'vertical' || (rh > 0 && rh > rw);

  if (kind === 'youtube') {
    const vid = extractYoutubeVideoId(o?.live_url || '');
    if (vid) {
      return {
        src: `https://www.youtube.com/embed/${encodeURIComponent(vid)}?autoplay=1&mute=1&playsinline=1&rel=0`,
        label: `YouTube Live Embed · ${vid}`,
        vertical,
      };
    }
    const channelId = String(keysInfo?.youtube_channel_id || '').trim();
    if (channelId) {
      return {
        src: `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(channelId)}&autoplay=1&mute=1&playsinline=1`,
        label: `YouTube Channel Live Embed`,
        vertical,
      };
    }
    return null;
  }

  if (kind === 'twitch') {
    const channel = String(keysInfo?.twitch_channel || '')
      .trim()
      .replace(/^#/, '')
      .toLowerCase();
    if (!channel) return null;
    const parent = window.location.hostname || 'localhost';
    return {
      src: `https://player.twitch.tv/?channel=${encodeURIComponent(channel)}&parent=${encodeURIComponent(parent)}&muted=true&autoplay=true`,
      label: `Twitch Live Embed · #${channel}`,
      vertical,
    };
  }

  return null;
}

function makePipelineNodeButton(opts) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `pipeline-node is-tone-${opts.tone}${opts.selected ? ' is-selected' : ''}`;
  btn.dataset.nodeType = opts.type;
  btn.dataset.nodeId = opts.id;
  btn.setAttribute('aria-pressed', String(!!opts.selected));
  btn.innerHTML = `
    ${opts.portIn ? '<span class="pipeline-port is-in" aria-hidden="true"></span>' : ''}
    ${opts.portOut ? '<span class="pipeline-port is-out" aria-hidden="true"></span>' : ''}
    <div class="pnode-top">
      <div class="pnode-title-wrap">
        ${opts.prefixHtml || ''}
        <span class="pnode-title">${escapeHtml(opts.title)}</span>
      </div>
      <span class="pnode-pill is-${opts.tone}">
        <span class="pnode-pill-dot" aria-hidden="true"></span>
        <span>${escapeHtml(opts.pill)}</span>
      </span>
    </div>
    <div class="pnode-sub mono">${escapeHtml(opts.sub)}</div>
  `;
  btn.addEventListener('click', () => {
    selectedPipelineNode = { type: opts.type, id: opts.id };
    if (latestStatus) {
      renderPipelineAndDetails(latestStatus);
    }
  });
  return btn;
}

function drawPipelineEdges() {
  const graphEl = $('pipeline-graph');
  const svgEl = $('pipeline-edges');
  if (!graphEl || !svgEl) return;
  const gRect = graphEl.getBoundingClientRect();
  if (gRect.width <= 0 || gRect.height <= 0) return;

  svgEl.setAttribute('viewBox', `0 0 ${gRect.width} ${gRect.height}`);
  const svgNs = 'http://www.w3.org/2000/svg';
  const frag = document.createDocumentFragment();

  const findPortCenter = (type, id, side) => {
    const node = graphEl.querySelector(
      `.pipeline-node[data-node-type="${CSS.escape(type)}"][data-node-id="${CSS.escape(id)}"]`,
    );
    if (!node) return null;
    const r = node.getBoundingClientRect();
    const x = side === 'out' ? r.right - gRect.left : r.left - gRect.left;
    const y = r.top + r.height / 2 - gRect.top;
    return { x, y };
  };

  for (const edge of lastPipelineEdgeSpecs) {
    const a = findPortCenter(edge.fromType, edge.fromId, 'out');
    const b = findPortCenter(edge.toType, edge.toId, 'in');
    if (!a || !b) continue;
    const spanX = Math.max(8, b.x - a.x);
    const dx = spanX * 0.46;
    const d =
      Math.abs(a.y - b.y) < 3
        ? `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} L ${b.x.toFixed(1)} ${a.y.toFixed(1)}`
        : `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${(a.x + dx).toFixed(1)} ${a.y.toFixed(1)}, ${(b.x - dx).toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;

    const base = document.createElementNS(svgNs, 'path');
    base.setAttribute('d', d);
    base.setAttribute(
      'class',
      `pipeline-edge is-${edge.tone}${edge.highlighted ? ' is-highlighted' : ''}`,
    );
    frag.appendChild(base);

    if (edge.tone === 'live') {
      const flow = document.createElementNS(svgNs, 'path');
      flow.setAttribute('d', d);
      flow.setAttribute('class', 'pipeline-edge is-flow');
      frag.appendChild(flow);
    }
  }

  svgEl.replaceChildren(frag);
}

function renderPipelineAndDetails(st) {
  const col = st.collector || {};
  const br = st.browser || {};
  const outputs = st.outputs || [];
  const sessions = Array.isArray(br.sessions) ? br.sessions : [];

  // Determine which viewer variant nodes exist (always standard + vertical, plus clean if used)
  const variantKeys = ['standard', 'vertical'];
  const usesClean =
    outputs.some((o) => normalizeVariantKey(o.variant) === 'clean') ||
    sessions.some((s) => inferSessionVariant(s) === 'clean');
  if (usesClean) variantKeys.push('clean');

  // Ensure selection is valid and smart on initial load
  if (!selectedPipelineNode) {
    const notableOut =
      outputs.find((o) => String(o.state).toLowerCase() === 'error') ||
      outputs.find((o) => String(o.state).toLowerCase() === 'running') ||
      outputs[0];
    selectedPipelineNode = notableOut
      ? { type: 'broadcast', id: notableOut.id }
      : { type: 'collector', id: 'collector' };
  } else if (
    selectedPipelineNode.type === 'broadcast' &&
    !outputs.some((o) => o.id === selectedPipelineNode.id)
  ) {
    selectedPipelineNode = outputs[0]
      ? { type: 'broadcast', id: outputs[0].id }
      : { type: 'collector', id: 'collector' };
  } else if (
    selectedPipelineNode.type === 'viewer' &&
    !variantKeys.includes(selectedPipelineNode.id)
  ) {
    selectedPipelineNode = { type: 'viewer', id: 'standard' };
  }

  const isSelected = (type, id) =>
    selectedPipelineNode && selectedPipelineNode.type === type && selectedPipelineNode.id === id;

  // --- Column 1: Collector (always 1 node) ---
  const rateText = `${Math.round(col.messages_per_second || 0).toLocaleString()} msg/s`;
  let colTone = 'warn';
  let colPill = 'CHECKING';
  let colSub = 'Connecting...';
  if (col.reachable) {
    if (col.loading_historical) {
      colTone = 'warn';
      colPill = 'WARMING UP';
    } else {
      colTone = 'ok';
      colPill = 'ONLINE';
    }
    colSub = `${rateText} · ${col.latency_ms || 0} ms`;
  } else if (col.last_checked_at) {
    colTone = 'err';
    colPill = 'OFFLINE';
    colSub = 'Collector unreachable';
  }

  const colIcon = `<span class="pnode-plat" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg></span>`;
  const colWrap = $('graph-col-collector');
  if (colWrap) {
    colWrap.replaceChildren(
      makePipelineNodeButton({
        type: 'collector',
        id: 'collector',
        title: 'BGP Collector',
        prefixHtml: colIcon,
        pill: colPill,
        tone: colTone,
        sub: colSub,
        portIn: false,
        portOut: true,
        selected: isSelected('collector', 'collector'),
      }),
    );
  }

  // --- Column 1 (lower section): Live Control (feeds Viewers + Audio Mixer) ---
  const gst = typeof guestStudio !== 'undefined' ? guestStudio.getState() : {
    previewing: false,
    onAir: false,
    screenSharing: false,
    muted: false,
    peerCount: 0,
    videoActive: false,
    audioActive: false,
    statusText: 'Preview off',
  };
  const pollActive = st.active_poll?.phase === 'open' || st.active_poll?.phase === 'reveal';
  const ovActive = !!st.overlay?.visible || !!st.vertical_overlay?.visible;
  const pipActive = !!st.pip?.enabled;
  let ctrlTone = 'info';
  let ctrlPill = 'READY';
  if (gst.onAir) {
    ctrlTone = 'err';
    ctrlPill = 'ON AIR';
  } else if (gst.previewing) {
    ctrlTone = 'info';
    ctrlPill = 'PREVIEW';
  } else if (pollActive) {
    ctrlTone = 'ok';
    ctrlPill = st.active_poll?.phase === 'open' ? 'POLL OPEN' : 'REVEAL';
  } else if (ovActive || pipActive) {
    ctrlTone = 'ok';
    ctrlPill = 'ACTIVE';
  }
  const ctrlParts: string[] = [];
  if (gst.onAir) ctrlParts.push(guestLayoutLabel(activeGuestLayout));
  else if (gst.previewing) ctrlParts.push(`Preview: ${guestLayoutLabel(activeGuestLayout)}`);
  if (ovActive) ctrlParts.push('Overlay');
  if (pipActive) ctrlParts.push('PiP');
  if (st.poll_config?.enabled) ctrlParts.push('Polls On');
  if (!ctrlParts.length) {
    ctrlParts.push(st.view?.auto_cycle ? 'Auto-Cycle' : 'Pinned Slide');
  }
  const ctrlSub = ctrlParts.join(' · ');
  const ctrlIcon = `<span class="pnode-plat" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg></span>`;
  const ctrlWrap = $('graph-col-control');
  if (ctrlWrap) {
    ctrlWrap.replaceChildren(
      makePipelineNodeButton({
        type: 'control',
        id: 'control',
        title: 'Live Control',
        prefixHtml: ctrlIcon,
        pill: ctrlPill,
        tone: ctrlTone,
        sub: ctrlSub,
        portIn: false,
        portOut: true,
        selected: isSelected('control', 'control'),
      }),
    );
  }

  // --- Column 2: Viewers (one node per view variant) ---
  const viewerWrap = $('graph-col-viewers');
  const viewerStates = new Map();
  if ($('graph-viewers-count')) $('graph-viewers-count').textContent = String(variantKeys.length);
  if (viewerWrap) {
    viewerWrap.replaceChildren();
    variantKeys.forEach((vKey) => {
      const meta = variantMeta(vKey);
      const vSessions = sessions.filter((s) => inferSessionVariant(s) === vKey);
      const vStream = vSessions.filter((s) => !!s.is_stream || String(s.mode || '').startsWith('output:'));
      const vTabs = vSessions.filter((s) => !(!!s.is_stream || String(s.mode || '').startsWith('output:')));
      const vErr = vSessions.find((s) => s.last_error)?.last_error || '';
      const vLagSess = vStream.find((s) => s.lagging) || vTabs.find((s) => s.lagging) || null;
      const vLagReason = vLagSess ? vLagSess.lag_reason || 'Render falling behind' : '';
      const primaryPool = vStream.length > 0 ? vStream : vTabs;
      const vFps = primaryPool.reduce((mx, s) => Math.max(mx, s.fps || 0), 0);
      const vHeapMb = Math.round(
        primaryPool.reduce((acc, s) => acc + (s.heap_bytes || 0), 0) / (1024 * 1024),
      );

      let tone = 'muted';
      let pill = 'IDLE';
      let sub = '0 streams · 0 tabs';
      if (vErr) {
        tone = 'err';
        pill = 'ERROR';
        sub = vErr;
      } else if (!br.hosted_viewer_ready) {
        tone = 'err';
        pill = 'MISSING';
        sub = 'Viewer bundle missing';
      } else if (vStream.length > 0 && vStream.some((s) => s.lagging)) {
        tone = 'warn';
        pill = 'LAGGING';
        sub = `${vLagReason} · ${vHeapMb} MB`;
      } else if (vStream.length > 0) {
        tone = 'ok';
        pill = vStream.length === 1 ? '1 STREAM' : `${vStream.length} STREAMS`;
        const tabNote = vTabs.length > 0 ? ` · +${vTabs.length} tab${vTabs.length === 1 ? '' : 's'}` : '';
        sub = `${Math.round(vFps)} FPS · ${vHeapMb} MB${tabNote}`;
      } else if (vTabs.length > 0 && vTabs.some((s) => s.lagging)) {
        tone = 'warn';
        pill = 'SLOW TAB';
        sub = `${vLagReason} · ${vHeapMb} MB`;
      } else if (vTabs.length > 0) {
        tone = 'info';
        pill = vTabs.length === 1 ? '1 TAB' : `${vTabs.length} TABS`;
        sub = `${Math.round(vFps)} FPS · ${vHeapMb} MB`;
      }

      viewerStates.set(vKey, {
        meta,
        vSessions,
        vStream,
        vTabs,
        vErr,
        vLagReason,
        vFps,
        vHeapMb,
        tone,
        pill,
      });

      const viewerIcon = vKey === 'vertical'
        ? `<span class="pnode-plat" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/></svg></span>`
        : `<span class="pnode-plat" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="18" x2="12" y2="21"/></svg></span>`;

      viewerWrap.appendChild(
        makePipelineNodeButton({
          type: 'viewer',
          id: vKey,
          title: meta.title,
          prefixHtml: viewerIcon,
          pill,
          tone,
          sub,
          portIn: true,
          portOut: true,
          selected: isSelected('viewer', vKey),
        }),
      );
    });
  }

  // --- Column 2 (lower section): Audio Feed ---
  const audioWrap = $('graph-col-audio');
  const aud = st.audio || {};
  const audPlaylist = aud.playlist || [];
  const audCur = audPlaylist[aud.current_index] || null;
  const audVolPct = Math.round((aud.volume ?? 0.85) * 100);
  const audMuted = audVolPct <= 0;
  const audPlaying = !!aud.playing;
  const audLevel = fmtLevelDb(aud.level_db, audPlaying && !audMuted);
  const audTone = !audPlaying ? 'muted' : audMuted ? 'warn' : 'ok';
  const audPill = !audPlaying ? 'PAUSED' : audMuted ? 'MUTED' : 'PLAYING';
  const audSub = audCur
    ? `${audCur.title} · ${audLevel.text} · ${audVolPct}%`
    : `${audPlaylist.length} tracks`;
  const audioIcon = `<span class="pnode-plat" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>`;
  if (audioWrap) {
    audioWrap.replaceChildren(
      makePipelineNodeButton({
        type: 'audio',
        id: 'audio',
        title: 'Soundtrack Mixer',
        prefixHtml: audioIcon,
        pill: audPill,
        tone: audTone,
        sub: audSub,
        portIn: true,
        portOut: true,
        selected: isSelected('audio', 'audio'),
      }),
    );
  }

  // --- Column 3: Broadcasts (one node per configured output) ---
  const bcastWrap = $('graph-col-broadcasts');
  if ($('graph-broadcasts-count')) $('graph-broadcasts-count').textContent = String(outputs.length);
  const edgeSpecs = [];

  // Collector -> Viewers edges & Live Control -> Viewers edges
  variantKeys.forEach((vKey) => {
    const vs = viewerStates.get(vKey);
    let edgeTone = 'muted';
    if (colTone === 'err') {
      edgeTone = 'err';
    } else if (vs && vs.tone === 'warn') {
      edgeTone = 'warn';
    } else if (colTone === 'ok' && vs && vs.vStream.length > 0) {
      edgeTone = 'live';
    } else if (colTone === 'ok' && vs && vs.vTabs.length > 0) {
      edgeTone = 'info';
    } else if (colTone === 'warn') {
      edgeTone = 'warn';
    }
    edgeSpecs.push({
      fromType: 'collector',
      fromId: 'collector',
      toType: 'viewer',
      toId: vKey,
      tone: edgeTone,
      highlighted: isSelected('collector', 'collector') || isSelected('viewer', vKey),
    });

    // Live Control -> Viewer (overlays, program, polls, camera/screen WebRTC video, PiP)
    const ctrlToViewerTone = gst.onAir
      ? 'err'
      : ovActive || pipActive || pollActive || gst.previewing
        ? 'live'
        : vs && (vs.vStream.length > 0 || vs.vTabs.length > 0)
          ? 'info'
          : 'muted';
    edgeSpecs.push({
      fromType: 'control',
      fromId: 'control',
      toType: 'viewer',
      toId: vKey,
      tone: ctrlToViewerTone,
      highlighted: isSelected('control', 'control') || isSelected('viewer', vKey),
    });
  });

  // Live Control -> Soundtrack Mixer (On-Air mic PCM feeds the audio mixer with music ducking)
  const ctrlToAudioTone =
    gst.onAir && gst.audioActive && !gst.muted
      ? 'err'
      : gst.onAir && gst.muted
        ? 'warn'
        : gst.previewing && gst.audioActive
          ? 'info'
          : 'muted';
  edgeSpecs.push({
    fromType: 'control',
    fromId: 'control',
    toType: 'audio',
    toId: 'audio',
    tone: ctrlToAudioTone,
    highlighted: isSelected('control', 'control') || isSelected('audio', 'audio'),
  });

  if (bcastWrap) {
    bcastWrap.replaceChildren();
    if (!outputs.length) {
      const empty = document.createElement('div');
      empty.className = 'pnode-empty mono';
      empty.innerHTML = `
        <span>No broadcasts configured</span>
        <a href="/destinations/outputs" data-route="/destinations/outputs" class="btn btn-primary btn-sm">+ Add Output</a>
      `;
      bcastWrap.appendChild(empty);
    } else {
      const orderedOutputs = [...outputs].sort((a, b) => {
        const ai = variantKeys.indexOf(normalizeVariantKey(a.variant));
        const bi = variantKeys.indexOf(normalizeVariantKey(b.variant));
        return ai - bi;
      });
      orderedOutputs.forEach((o) => {
        const stateKey = String(o.state || 'Stopped').toLowerCase();
        const isRunning = stateKey === 'running';
        const isLagging = isRunning && !!o.lagging;
        const isNominal = isRunning && !isLagging && !o.last_error;
        const kindTag = String(o.kind || 'fake').toLowerCase();
        const needsKey = kindTag === 'youtube' || kindTag === 'twitch';
        const outVariant = normalizeVariantKey(o.variant);
        const speedNum = Number(o.speed || 0);
        const targetFps = o.target_fps || o.fps || 30;

        let tone = 'muted';
        let pill = stateKey.toUpperCase();
        let edgeTone = 'muted';
        const platformIssue = outputPlatformIssue(o);
        const queueIssue = outputQueueIssue(o);
        if (isRunning && o.in_standby_slate && !o.last_error) {
          tone = 'warn';
          pill = 'STAND BY';
          edgeTone = 'warn';
        } else if (stateKey === 'error') {
          tone = 'err';
          pill = 'ERROR';
          edgeTone = 'err';
        } else if (platformIssue) {
          tone = platformIssue.tone;
          pill = platformIssue.pill;
          edgeTone = 'err';
        } else if (queueIssue?.tone === 'err') {
          tone = 'err';
          pill = queueIssue.pill;
          edgeTone = 'err';
        } else if (isLagging) {
          tone = 'warn';
          pill = speedNum > 0 && speedNum < 0.94 ? `BEHIND ${speedNum.toFixed(2)}x` : 'LAGGING';
          edgeTone = 'warn';
        } else if (queueIssue) {
          tone = 'warn';
          pill = queueIssue.pill;
          edgeTone = 'warn';
        } else if (isNominal) {
          tone = 'ok';
          pill = 'NOMINAL';
          edgeTone = 'live';
        } else if (stateKey === 'starting' || stateKey === 'reconnecting') {
          tone = 'warn';
          pill = stateKey.toUpperCase();
          edgeTone = 'warn';
        }

        const speedSuffix = speedNum > 0 ? ` · ${speedNum.toFixed(2)}x` : '';
        const viewerNum = Number(o.viewer_count || 0);
        const viewerSuffix = isRunning && needsKey ? ` · ${viewerNum.toLocaleString()} watching` : '';
        const fpsStr = isLagging && o.fps > 0 && o.fps < targetFps ? `${o.fps}/${targetFps}p` : `${o.fps}p`;
        const oauthCanKey =
          (kindTag === 'youtube' && (st.keys?.youtube_oauth_set || st.keys?.youtube_refresh_set)) ||
          (kindTag === 'twitch' && (st.keys?.twitch_oauth_set || st.keys?.twitch_refresh_set));
        const sub = isRunning
          ? `${o.resolution.replace('x', '×')} · ${fpsStr} · ${formatBitrateLabel(o.bitrate_kbps)}${speedSuffix}${viewerSuffix}`
          : needsKey && !o.key_configured && !oauthCanKey
            ? 'Stream key missing'
            : `${o.resolution.replace('x', '×')} · Stopped`;

        const pMeta = PLATFORM_META[kindTag];
        const miniIcon = pMeta && pMeta.svg
          ? `<span class="pnode-plat ${pMeta.cls}" aria-hidden="true">${pMeta.svg}</span>`
          : '';

        bcastWrap.appendChild(
          makePipelineNodeButton({
            type: 'broadcast',
            id: o.id,
            title: o.name,
            prefixHtml: miniIcon,
            pill,
            tone,
            sub,
            portIn: true,
            portOut: false,
            selected: isSelected('broadcast', o.id),
          }),
        );

        edgeSpecs.push({
          fromType: 'viewer',
          fromId: outVariant,
          toType: 'broadcast',
          toId: o.id,
          tone: edgeTone,
          highlighted: isSelected('viewer', outVariant) || isSelected('broadcast', o.id),
        });
        if (kindTag !== 'fake') {
          const audioEdgeTone = isRunning && audPlaying && !audMuted
            ? 'live'
            : isRunning && audMuted
              ? 'warn'
              : 'muted';
          edgeSpecs.push({
            fromType: 'audio',
            fromId: 'audio',
            toType: 'broadcast',
            toId: o.id,
            tone: audioEdgeTone,
            highlighted: isSelected('audio', 'audio') || isSelected('broadcast', o.id),
          });
        }
      });
    }
  }

  lastPipelineEdgeSpecs = edgeSpecs;
  requestAnimationFrame(drawPipelineEdges);

  // Header warning pill whenever any viewer or broadcast is not keeping up
  const lagBanner = $('pipeline-lag-banner');
  if (lagBanner) {
    const warnings = [];
    viewerStates.forEach((vs) => {
      if (vs.vStream.some((s) => s.lagging) && vs.vLagReason) {
        warnings.push(`${vs.meta.title}: ${vs.vLagReason}`);
      }
    });
    outputs.forEach((o) => {
      if (String(o.state || '').toLowerCase() === 'running' && !!o.lagging) {
        warnings.push(`${o.name}: ${o.lag_reason || `${o.recent_dropped_frames ?? 0} drops in the last 60s`}`);
      }
    });
    if (warnings.length > 0) {
      lagBanner.hidden = false;
      lagBanner.textContent = `Not keeping up · ${warnings.join(' | ')}`;
    } else {
      lagBanner.hidden = true;
      lagBanner.textContent = '';
    }
  }

  // --- Selected Node Details Panel ---
  renderSelectedNodeDetails(st, { colTone, colPill, rateText, viewerStates, ctrlTone, ctrlPill, ctrlSub });
}

function renderSelectedNodeDetails(st, ctx) {
  const headEl = $('node-detail-head');
  const splitEl = $('node-detail-split');
  const stageEl = $('node-detail-stage');
  const bodyEl = $('node-detail-body');
  const logsEl = $('node-detail-logs');
  if (!headEl || !bodyEl || !logsEl || !selectedPipelineNode) return;

  const col = st.collector || {};
  const br = st.browser || {};
  const outputs = st.outputs || [];
  const configuredOrigin = (st.public_origin || '').replace(/\/+$/, '');
  const originUrl = configuredOrigin || (window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '');
  const collectorUrl = resolveBrowserCollectorUrl(col.url, configuredOrigin);
  const makeViewerUrl = (params) => {
    const q = new URLSearchParams(params);
    if (originUrl) q.set('coordinator', originUrl);
    return `/viewer/?${q.toString()}`;
  };

  let headHtml = '';
  let bodyHtml = '';
  let showLogs = false;
  let logText = '';
  let currentBroadcastId = null;
  let previewOrientation: 'horizontal' | 'vertical' | null = null;
  let embedSpec: {
    id: string;
    src: string;
    title: string;
    label: string;
    vertical: boolean;
  } | null = null;

  if (selectedPipelineNode.type === 'collector') {
    const feedState = col.reachable
      ? col.loading_historical
        ? 'Warming up historical state'
        : 'Streaming live BGP updates'
      : 'Unreachable';
    headHtml = `
      <div class="detail-head">
        <div class="detail-head-main">
          <span class="detail-type-tag">Collector</span>
          <h3 class="detail-title">BGP Collector</h3>
          <span class="pnode-pill is-${ctx.colTone}">
            <span class="pnode-pill-dot" aria-hidden="true"></span>
            <span>${escapeHtml(ctx.colPill)}</span>
          </span>
          <span class="detail-sub mono">${escapeHtml(col.url || 'http://127.0.0.1:50051')} · ${col.latency_ms || 0} ms</span>
        </div>
      </div>
    `;
    bodyHtml = `
      <div class="detail-side-label">Collector Telemetry</div>
      <div class="detail-rows">
        <div class="detail-row">
          <span class="detail-row-k">BGP Throughput</span>
          <strong class="detail-row-v mono">${escapeHtml(ctx.rateText)}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">IPv4 Prefixes</span>
          <strong class="detail-row-v mono">${(col.ipv4_prefix_count || 0).toLocaleString()}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">IPv6 Prefixes</span>
          <strong class="detail-row-v mono">${(col.ipv6_prefix_count || 0).toLocaleString()}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Tracked ASNs</span>
          <strong class="detail-row-v mono">${(col.asn_count || 0).toLocaleString()}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Max Lag</span>
          <strong class="detail-row-v mono">${col.max_lag_seconds || 0}s</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Feed State</span>
          <strong class="detail-row-v">${escapeHtml(feedState)}</strong>
        </div>
      </div>
      ${renderDetailQueuesHtml((st.queues || []).filter((q) => q.group === 'collector'), 'Collector Queues')}
      ${!col.reachable && col.last_error ? `<div class="service-error mono">${escapeHtml(col.last_error)}. Verify the collector service is running and reachable.</div>` : ''}
    `;
  } else if (selectedPipelineNode.type === 'viewer') {
    const vKey = selectedPipelineNode.id;
    previewOrientation = vKey === 'vertical' ? 'vertical' : 'horizontal';
    const vs = ctx.viewerStates.get(vKey) || {
      meta: variantMeta(vKey),
      vSessions: [],
      vStream: [],
      vTabs: [],
      vErr: '',
      vFps: 0,
      vHeapMb: 0,
      tone: 'muted',
      pill: 'IDLE',
    };
    const liveParams: Record<string, string> = collectorUrl ? { endpoint: collectorUrl } : {};
    const demoParams: Record<string, string> = { demo: '1' };
    if (vKey === 'vertical') {
      liveParams.layout = 'vertical';
      demoParams.layout = 'vertical';
    } else if (vKey === 'clean') {
      liveParams.clean = '1';
      demoParams.clean = '1';
    }
    const liveHref = makeViewerUrl(liveParams);
    const demoHref = makeViewerUrl(demoParams);
    const workerTxt = br.streamer_connected
      ? `Detached (PID ${br.streamer_pid || '?'})`
      : br.capture_mode === 'Fake'
        ? 'Fake (Test)'
        : 'In-Process';

    const chipsHtml = vs.vSessions.length
      ? `<div class="detail-side-section">
          <div class="detail-side-label">Connected Sessions</div>
          <div class="viewer-sessions-list">${vs.vSessions
            .map((s) => {
              const isStream = !!s.is_stream || String(s.mode || '').startsWith('output:');
              const label = s.label || (isStream ? 'Stream Output' : 'Browser Tab');
              const mb = Math.round((s.heap_bytes || 0) / (1024 * 1024));
              const roleTag = isStream ? 'STREAM' : 'TAB';
              const warnCls = s.lagging ? ' is-warn' : '';
              const lagTxt = s.lagging && s.lag_reason ? ` · ${escapeHtml(s.lag_reason)}` : '';
              return `<div class="viewer-session-chip${isStream ? ' is-stream' : ' is-tab'}${warnCls}${s.last_error ? ' is-err' : ''}"><span class="viewer-session-main"><span class="viewer-session-dot"></span><span class="viewer-session-role">${roleTag}</span><span class="viewer-session-name">${escapeHtml(label)}</span></span><span class="viewer-session-stat">${Math.round(s.fps || 0)} fps · ${mb} MB${lagTxt}</span></div>`;
            })
            .join('')}</div>
        </div>`
      : '<div class="detail-sub mono">No active stream viewers or browser tabs connected for this view variant.</div>';

    const renderHealthVal = vs.vErr
      ? 'Error'
      : vs.vLagReason
        ? 'Lagging'
        : vs.vSessions.length > 0
          ? 'Keeping up'
          : 'Idle';
    const renderHealthCls = vs.vErr
      ? 'is-err'
      : vs.vLagReason
        ? 'is-warn'
        : vs.vSessions.length > 0
          ? 'is-good'
          : '';

    headHtml = `
      <div class="detail-head">
        <div class="detail-head-main">
          <span class="detail-type-tag">Viewer Variant</span>
          <h3 class="detail-title">${escapeHtml(vs.meta.title)}</h3>
          <span class="pnode-pill is-${vs.tone}">
            <span class="pnode-pill-dot" aria-hidden="true"></span>
            <span>${escapeHtml(vs.pill)}</span>
          </span>
          <span class="detail-sub mono">${escapeHtml(vs.meta.short)}</span>
        </div>
        <div class="detail-actions">
          <a href="${liveHref}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">Open Live &nearr;</a>
          <a href="${demoHref}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Open Demo &nearr;</a>
          <button type="button" class="btn btn-secondary btn-sm" data-reload-browser title="Gracefully reload the off-screen capture browser without dropping RTMP">Reload Browser</button>
          <button type="button" class="btn btn-secondary btn-sm" data-open-control-node>Live Control</button>
        </div>
      </div>
    `;
    bodyHtml = `
      <div class="detail-side-label">Viewer Telemetry</div>
      <div class="detail-rows">
        <div class="detail-row">
          <span class="detail-row-k">Render Health</span>
          <strong class="detail-row-v ${renderHealthCls}">${renderHealthVal}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Stream Viewers</span>
          <strong class="detail-row-v mono">${vs.vStream.length > 0 ? `${vs.vStream.length} active` : '0'}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Browser Tabs</span>
          <strong class="detail-row-v mono">${vs.vTabs.length > 0 ? `${vs.vTabs.length} open` : '0'}</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Render FPS</span>
          <strong class="detail-row-v mono ${vs.vLagReason ? 'is-warn' : ''}">${Math.round(vs.vFps)} FPS</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">JS Heap</span>
          <strong class="detail-row-v mono">${vs.vHeapMb} MB</strong>
        </div>
        <div class="detail-row">
          <span class="detail-row-k">Media Worker</span>
          <strong class="detail-row-v mono">${escapeHtml(workerTxt)}</strong>
        </div>
      </div>
      ${vs.vLagReason ? `<div class="output-warn mono">Rendering not keeping up: ${escapeHtml(vs.vLagReason)}.</div>` : ''}
      ${chipsHtml}
      ${vs.vErr ? `<div class="service-error mono">${escapeHtml(vs.vErr)}</div>` : ''}
    `;
  } else if (selectedPipelineNode.type === 'control') {
    headHtml = `
      <div class="detail-head">
        <div class="detail-head-main">
          <span class="detail-type-tag">Live Inputs</span>
          <h3 class="detail-title">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
            <span>Live Control</span>
          </h3>
          <span class="pnode-pill is-${ctx.ctrlTone || 'info'}">
            <span class="pnode-pill-dot" aria-hidden="true"></span>
            <span>${escapeHtml(ctx.ctrlPill || 'READY')}</span>
          </span>
          <span class="detail-sub mono">${escapeHtml(ctx.ctrlSub || 'Stage overlays, camera/mic, polls & PiP')} · Video &rarr; Viewers · Mic &rarr; Audio Mixer</span>
        </div>
      </div>
    `;
  } else if (selectedPipelineNode.type === 'audio') {
    const aud = st.audio || {};
    const playlist = aud.playlist || [];
    const volPct = Math.round((aud.volume ?? 0.85) * 100);
    const muted = volPct <= 0;
    const playing = !!aud.playing;
    const tone = !playing ? 'muted' : muted ? 'warn' : 'ok';
    const pill = !playing ? 'PAUSED' : muted ? 'MUTED' : 'PLAYING';
    const fadeSec = ((aud.crossfade_ms || 3500) / 1000).toFixed(1);
    headHtml = `
      <div class="node-detail-title-group">
        <span class="node-detail-kicker">Audio Feed</span>
        <strong class="node-detail-title">Soundtrack Mixer</strong>
        <span class="pnode-pill is-${tone}">${pill}</span>
        <span class="node-detail-meta mono">${playlist.length} tracks · ${fadeSec}s crossfade</span>
      </div>
    `;
  } else if (selectedPipelineNode.type === 'broadcast') {
    const o = outputs.find((item) => item.id === selectedPipelineNode.id);
    if (o) {
      currentBroadcastId = o.id;
      const stateKey = String(o.state || 'Stopped').toLowerCase();
      const isRunning = stateKey === 'running';
      const isActive = isRunning || stateKey === 'starting' || stateKey === 'reconnecting';
      const isLagging = isRunning && !!o.lagging;
      const isNominal = isRunning && !isLagging && !o.last_error;
      const speedNum = Number(o.speed || 0);
      const targetFps = o.target_fps || o.fps || 30;
      const platformIssue = outputPlatformIssue(o);
      const queueIssue = outputQueueIssue(o);
      const tone =
        isRunning && o.in_standby_slate && !o.last_error
          ? 'warn'
          : stateKey === 'error'
            ? 'err'
            : platformIssue
              ? platformIssue.tone
              : queueIssue?.tone === 'err'
                ? 'err'
                : isLagging
                  ? 'warn'
                  : queueIssue
                    ? 'warn'
                    : isNominal
                      ? 'ok'
                      : stateKey === 'starting' || stateKey === 'reconnecting'
                        ? 'warn'
                        : 'muted';
      const pill =
        platformIssue
          ? platformIssue.pill
          : isRunning && o.in_standby_slate && !o.last_error
            ? 'STAND BY SLATE'
            : queueIssue?.tone === 'err'
              ? queueIssue.pill
              : isLagging
                ? speedNum > 0 && speedNum < 0.94
                  ? `BEHIND ${speedNum.toFixed(2)}x`
                  : 'LAGGING'
                : queueIssue
                  ? queueIssue.pill
                  : isNominal
                    ? 'NOMINAL'
                    : stateKey.toUpperCase();
      const speedText = isRunning
        ? speedNum > 0
          ? `${speedNum.toFixed(2)}x`
          : 'Warming up'
        : 'Idle';
      const speedCls = !isRunning || speedNum <= 0
        ? ''
        : speedNum < 0.85
          ? 'is-err'
          : speedNum < 0.94
            ? 'is-warn'
            : 'is-good';
      const fpsBelow = isRunning && o.fps > 0 && o.fps < targetFps * 0.85;
      const videoSpecText = isRunning && o.fps !== targetFps
        ? `${o.resolution.replace('x', '×')} · ${o.fps}/${targetFps}p`
        : `${o.resolution.replace('x', '×')} · ${o.fps}p`;
      const kindTag = String(o.kind || 'fake').toLowerCase();
      const needsKey = kindTag === 'youtube' || kindTag === 'twitch';
      const vis = String(o.visibility || 'public').toLowerCase();
      const visCls = vis === 'unlisted' ? 'is-unlisted' : vis === 'private' ? 'is-private' : '';
      const uptimeSec = isRunning && o.started_at ? Math.max(0, Math.floor(Date.now() / 1000) - o.started_at) : 0;
      const destLabel = formatDestinationHost(o.target_summary, kindTag);
      const rawDest = String(o.target_summary || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      const oauthCanKey =
        (kindTag === 'youtube' && (st.keys?.youtube_oauth_set || st.keys?.youtube_refresh_set)) ||
        (kindTag === 'twitch' && (st.keys?.twitch_oauth_set || st.keys?.twitch_refresh_set));
      const recentDrops = o.recent_dropped_frames ?? 0;
      const totalDrops = o.dropped_frames || 0;
      const dropsVal = isRunning
        ? totalDrops > 0
          ? `${recentDrops}/min · ${totalDrops} total`
          : recentDrops > 0
            ? `${recentDrops} drops/min`
            : '0 drops/min'
        : needsKey && !o.key_configured && !oauthCanKey
          ? 'Key missing'
          : needsKey && !o.key_configured && oauthCanKey
            ? 'OAuth auto-key'
            : 'Idle';
      const dropsCls = isRunning
        ? recentDrops > 15
          ? 'is-warn'
          : 'is-good'
        : needsKey && !o.key_configured && !oauthCanKey
          ? 'is-warn'
          : '';

      const watchUrl = (() => {
        if (o.live_url) return o.live_url;
        const keysInfo = st.keys || {};
        if (kindTag === 'youtube') {
          return keysInfo.youtube_channel_id
            ? `https://www.youtube.com/channel/${encodeURIComponent(keysInfo.youtube_channel_id)}/live`
            : 'https://studio.youtube.com/';
        }
        if (kindTag === 'twitch') {
          return keysInfo.twitch_channel
            ? `https://www.twitch.tv/${encodeURIComponent(keysInfo.twitch_channel)}`
            : 'https://dashboard.twitch.tv/';
        }
        return '';
      })();
      const watchLabel = kindTag === 'youtube'
        ? (o.live_url || st.keys?.youtube_channel_id ? 'Watch Live &nearr;' : 'YouTube Studio &nearr;')
        : (st.keys?.twitch_channel ? 'Watch Live &nearr;' : 'Twitch Dashboard &nearr;');

      const hasDebugLogs = !!(o.last_command || (o.recent_logs && o.recent_logs.length));
      if (stateKey === 'error' && hasDebugLogs && !expandedOutputLogIds.has(o.id)) {
        expandedOutputLogIds.add(o.id);
      }
      const logOpen = expandedOutputLogIds.has(o.id);
      showLogs = hasDebugLogs && logOpen;
      logText = [
        o.last_command ? `$ ${o.last_command}` : '',
        o.last_exit_code != null ? `Exit code: ${o.last_exit_code}` : '',
        ...(o.recent_logs || []),
      ]
        .filter(Boolean)
        .join('\n');

      const iconPlay = '<svg class="btn-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
      const iconStop = '<svg class="btn-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
      const iconRefresh = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
      const iconKey = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
      const iconLogs = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
      const iconEdit = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';
      const iconExternal = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';
      const iconEnd = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>';
      const iconPlayer = '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>';

      const embedCandidate = resolveBroadcastEmbed(o, st.keys || {});
      const embedOpen = !!embedCandidate && !collapsedEmbedOutputIds.has(o.id);
      if (embedOpen && embedCandidate) {
        embedSpec = {
          id: o.id,
          src: embedCandidate.src,
          title: `${o.name} Live Player`,
          label: embedCandidate.label,
          vertical: embedCandidate.vertical,
        };
      }

      const primaryControls = isActive
        ? `
          <button type="button" class="btn btn-secondary btn-sm" data-detail-act="restart" data-out-id="${escapeHtml(o.id)}" data-out-name="${escapeHtml(o.name)}" title="Restart encoder">${iconRefresh}<span>Restart</span></button>
          <button type="button" class="btn btn-danger btn-sm" data-detail-act="stop" data-out-id="${escapeHtml(o.id)}" data-out-name="${escapeHtml(o.name)}" title="Stop encoder (keeps YouTube broadcast reusable)">${iconStop}<span>Stop</span></button>
        `
        : needsKey && !o.key_configured && !oauthCanKey
          ? `<a href="/destinations/outputs" data-route="/destinations/outputs" class="btn btn-amber btn-sm">${iconKey}<span>Add Stream Key</span></a>`
          : `<button type="button" class="btn btn-primary btn-sm" data-detail-act="start" data-out-id="${escapeHtml(o.id)}" data-out-name="${escapeHtml(o.name)}" title="Start stream">${iconPlay}<span>Start</span></button>`;

      const endBroadcastBtn =
        kindTag === 'youtube' && oauthCanKey
          ? `<button type="button" class="btn btn-danger btn-sm" data-detail-act="end-broadcast" data-out-id="${escapeHtml(o.id)}" data-out-name="${escapeHtml(o.name)}" title="Stop encoder and permanently end the live YouTube broadcast so the next Start creates a new one">${iconEnd}<span>End Stream</span></button>`
          : '';

      const watchLabelClean = watchLabel.replace(/\s*&nearr;\s*$/, '');

      const ytVisibilityUnenforced =
        kindTag === 'youtube' &&
        vis !== 'public' &&
        !(st.keys?.youtube_oauth_set || st.keys?.youtube_refresh_set);

      headHtml = `
        <div class="detail-head">
          <div class="detail-head-main">
            <span class="detail-type-tag">Broadcast</span>
            ${renderPlatformBadge(kindTag)}
            <h3 class="detail-title">${escapeHtml(o.name)}</h3>
            ${needsKey ? `<span class="vis-pill ${visCls}">${escapeHtml(vis)}</span>` : ''}
            ${needsKey && !o.key_configured && !oauthCanKey ? '<span class="output-key-warn">No Key</span>' : ''}
            <span class="pnode-pill is-${tone}">
              <span class="pnode-pill-dot" aria-hidden="true"></span>
              <span>${escapeHtml(pill)}</span>
            </span>
            ${isRunning ? `<span class="output-uptime mono">Up ${fmtUptime(uptimeSec)}</span>` : ''}
          </div>
          <div class="detail-actions">
            ${primaryControls}
            ${endBroadcastBtn}
            ${embedCandidate ? `<button type="button" class="btn btn-secondary btn-sm" data-toggle-detail-embed="${escapeHtml(o.id)}">${iconPlayer}<span>${embedOpen ? 'Hide Player' : 'Player'}</span></button>` : ''}
            ${watchUrl ? `<a href="${watchUrl}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">${iconExternal}<span>${watchLabelClean}</span></a>` : ''}
            ${hasDebugLogs ? `<button type="button" class="btn btn-secondary btn-sm" data-toggle-detail-logs="${escapeHtml(o.id)}">${iconLogs}<span>${logOpen ? 'Hide Logs' : 'Logs'}</span></button>` : ''}
            <a href="/destinations/outputs" data-route="/destinations/outputs" class="btn btn-secondary btn-sm">${iconEdit}<span>Edit</span></a>
          </div>
        </div>
      `;
      bodyHtml = `
        <div class="detail-side-label">Broadcast Telemetry</div>
        <div class="detail-rows">
          ${needsKey ? `<div class="detail-row">
            <span class="detail-row-k">Viewers</span>
            <strong class="detail-row-v mono ${isRunning && (o.viewer_count || 0) > 0 ? 'is-good' : ''}">${isRunning ? Number(o.viewer_count || 0).toLocaleString() : 'Offline'}</strong>
          </div>` : ''}
          <div class="detail-row">
            <span class="detail-row-k">Video</span>
            <strong class="detail-row-v mono ${fpsBelow ? 'is-warn' : ''}">${escapeHtml(videoSpecText)}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-row-k">Encode Speed</span>
            <strong class="detail-row-v mono ${speedCls}">${speedText}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-row-k">Bitrate</span>
            <strong class="detail-row-v mono">${formatBitrateLabel(o.bitrate_kbps)}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-row-k">Dropped Frames</span>
            <strong class="detail-row-v mono ${dropsCls}">${dropsVal}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-row-k">View Variant</span>
            <strong class="detail-row-v">${escapeHtml(variantMeta(o.variant).title)}</strong>
          </div>
          <div class="detail-row">
            <span class="detail-row-k">Destination</span>
            <strong class="detail-row-v mono" title="${escapeHtml(rawDest)}">${escapeHtml(destLabel || 'Configured target')}</strong>
          </div>
        </div>
        ${isRunning ? renderDetailQueuesHtml(o.queues || [], 'Output Queues') : ''}
        ${queueIssue ? `<div class="${queueIssue.tone === 'err' ? 'output-err' : 'output-warn'} mono">${escapeHtml(queueIssue.detail)}</div>` : ''}
        ${platformIssue ? `<div class="output-err mono">${escapeHtml(platformIssue.detail)}</div>` : ''}
        ${ytVisibilityUnenforced ? `<div class="output-warn mono">Visibility (${escapeHtml(vis)}) cannot be enforced over RTMP without YouTube OAuth. <a href="/destinations/accounts" data-route="/destinations/accounts" class="output-live-link">Connect YouTube OAuth &rarr;</a> or set default privacy in YouTube Studio.</div>` : ''}
        ${isLagging ? `<div class="output-warn mono">Stream not keeping up: ${escapeHtml(o.lag_reason || `${o.recent_dropped_frames ?? 0} dropped frames in the last 60s`)}. Viewers may experience buffering.</div>` : ''}
        ${o.last_error ? `<div class="output-err mono">${escapeHtml(o.last_error)}</div>` : ''}
      `;
    }
  }

  if (headEl._lastHtml !== headHtml) {
    headEl.innerHTML = headHtml;
    headEl._lastHtml = headHtml;
  }
  if (bodyEl._lastHtml !== bodyHtml) {
    bodyEl.innerHTML = bodyHtml;
    bodyEl._lastHtml = bodyHtml;
  }

  const hasMedia = !!previewOrientation || !!embedSpec;
  const isAudioNode = selectedPipelineNode.type === 'audio';
  const isControlNode = selectedPipelineNode.type === 'control';
  const audioPanelEl = $('node-detail-audio');
  if (audioPanelEl) {
    audioPanelEl.hidden = !isAudioNode;
  }
  const controlPanelEl = $('node-detail-control');
  if (controlPanelEl) {
    const wasHidden = controlPanelEl.hidden;
    controlPanelEl.hidden = !isControlNode;
    if (isControlNode && wasHidden) {
      requestAnimationFrame(syncVisualStage);
    }
  }
  const audioQueuesEl: any = $('audio-detail-queues');
  if (audioQueuesEl) {
    if (isAudioNode) {
      const audioQs = (st.queues || []).filter((q) => q.group === 'streamer');
      const audioQHtml = audioQs.length
        ? `<span class="audio-queues-strip-label">Queues</span><div class="audio-queues-strip-items">${audioQs.map(renderQueueMeterRowHtml).join('')}</div>`
        : '';
      audioQueuesEl.hidden = !audioQHtml;
      if (audioQueuesEl._lastHtml !== audioQHtml) {
        audioQueuesEl.innerHTML = audioQHtml;
        audioQueuesEl._lastHtml = audioQHtml;
      }
    } else {
      audioQueuesEl.hidden = true;
    }
  }
  if (splitEl) {
    splitEl.hidden = isAudioNode || isControlNode;
    splitEl.classList.toggle('has-media', hasMedia);
  }
  if (stageEl) {
    stageEl.hidden = !hasMedia || isAudioNode || isControlNode;
  }

  // Live Stream Preview drawer: shown only when a Viewer node is selected in the pipeline graph
  const previewWrap = $('node-detail-preview');
  const slotH = $('live-preview-h-slot');
  const slotV = $('live-preview-v-slot');
  if (previewWrap) {
    previewWrap.hidden = !previewOrientation;
    if (slotH) slotH.hidden = previewOrientation !== 'horizontal';
    if (slotV) slotV.hidden = previewOrientation !== 'vertical';
  }

  // Persistent embedded YouTube / Twitch player: stays mounted across 1s status polls
  const embedEl: any = $('node-detail-embed');
  if (embedEl) {
    if (embedSpec) {
      const embedKey = `${embedSpec.id}|${embedSpec.src}|${embedSpec.vertical ? 'v' : 'h'}`;
      if (embedEl.hidden) {
        embedEl.hidden = false;
      }
      if (embedEl._lastEmbedKey !== embedKey) {
        embedEl._lastEmbedKey = embedKey;
        embedEl.innerHTML = `
          <div class="detail-embed-head">
            <span class="detail-embed-label">${escapeHtml(embedSpec.label)}</span>
          </div>
          <div class="detail-embed-frame${embedSpec.vertical ? ' is-vertical' : ''}">
            <iframe
              src="${escapeHtml(embedSpec.src)}"
              title="${escapeHtml(embedSpec.title)}"
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowfullscreen
              referrerpolicy="strict-origin-when-cross-origin"
            ></iframe>
          </div>
        `;
      }
    } else {
      if (!embedEl.hidden) {
        embedEl.hidden = true;
      }
      if (embedEl._lastEmbedKey) {
        embedEl._lastEmbedKey = '';
        embedEl.innerHTML = '';
      }
    }
  }

  // Persistent log drawer: preserves scroll position and text selection across 1s polls
  const switchedOutput = currentBroadcastId !== lastDetailOutputId;
  lastDetailOutputId = currentBroadcastId;
  const wasHidden = logsEl.hidden;
  if (logsEl.hidden !== !showLogs) {
    logsEl.hidden = !showLogs;
  }
  if (showLogs && (logsEl.textContent !== logText || switchedOutput)) {
    const wasAtBottom =
      wasHidden ||
      switchedOutput ||
      logsEl.scrollHeight - logsEl.scrollTop - logsEl.clientHeight <= 18;
    const prevScrollTop = logsEl.scrollTop;
    logsEl.textContent = logText;
    logsEl.scrollTop = wasAtBottom ? logsEl.scrollHeight : prevScrollTop;
  }
}

function fmtQueueValue(val: number, unit: string): string {
  const n = Math.max(0, Number(val) || 0);
  if (unit === 'bytes') {
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${Math.round(n)} B`;
  }
  return Math.round(n).toLocaleString();
}

function queuePct(q: { current: number; capacity: number }): number {
  if (!q.capacity || q.capacity <= 0) return 0;
  return Math.min(100, Math.max(0, (q.current / q.capacity) * 100));
}

function isPrefetchBuffer(q: { id?: string }): boolean {
  return q.id === 'audio_ring' || q.id === 'coord_audio_fifo';
}

function renderQueueMeterRowHtml(q: { id?: string; label: string; current: number; capacity: number; unit: string }): string {
  const pct = queuePct(q);
  const pctRounded = pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
  const stateCls = isPrefetchBuffer(q)
    ? ''
    : pct >= 90
      ? ' is-err'
      : pct >= 75
        ? ' is-warn'
        : '';
  const valText = `${fmtQueueValue(q.current, q.unit)} / ${fmtQueueValue(q.capacity, q.unit)} (${pctRounded})`;
  return `
    <div class="sys-flat-meter">
      <div class="sys-flat-meter-head">
        <span class="stacked-k">${escapeHtml(q.label)}</span>
        <span class="stacked-v mono${stateCls}">${escapeHtml(valText)}</span>
      </div>
      <div class="meter"><div class="meter-fill${stateCls}" style="width:${pct.toFixed(1)}%"></div></div>
    </div>
  `;
}

function renderDetailQueuesHtml(queues: any[], heading: string): string {
  if (!queues || !queues.length) return '';
  return `
    <div class="detail-queues">
      <div class="detail-side-label">${escapeHtml(heading)}</div>
      ${queues.map(renderQueueMeterRowHtml).join('')}
    </div>
  `;
}

function renderHostCoordinatorQueues(st: any) {
  const el: any = $('host-coord-queues');
  if (!el) return;
  const coordQs = (Array.isArray(st.queues) ? st.queues : []).filter((q) => q.group === 'coordinator');
  if (!coordQs.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const html = `
    <div class="detail-side-label">Coordinator Queues</div>
    <div class="sys-coord-queues-grid">
      ${coordQs.map(renderQueueMeterRowHtml).join('')}
    </div>
  `;
  if (el._lastHtml !== html) {
    el.innerHTML = html;
    el._lastHtml = html;
  }
}

// --- Status Hydration ---
function renderStatus(st) {
  latestStatus = st;
  coordinatorDisconnected = false;
  document.body.removeAttribute('data-loading');
  lastConnectedAt = Date.now();
  $('conn-dot').className = 'status-dot';
  const connLbl = $('conn-label');
  if (connLbl) {
    connLbl.hidden = true;
    connLbl.textContent = '';
    connLbl.className = 'conn-label';
  }
  if ($('conn-banner')) $('conn-banner').hidden = true;
  updateDynamicFavicon();

  const setMeter = (barId: string, pct: number) => {
    const el = $(barId);
    if (!el) return;
    const clamped = Math.min(100, Math.max(0, pct));
    el.style.width = `${clamped}%`;
    el.className = `meter-fill${clamped >= 90 ? ' is-err' : clamped >= 75 ? ' is-warn' : ''}`;
  };

  const setStackedMeter = (
    meterId: string,
    legendId: string,
    valueId: string,
    totalPct: number,
    slices: Array<{ id: string; label: string; percent: number }>,
    opts?: {
      valueText?: string;
      formatLegend?: (pct: number) => string;
      formatTooltip?: (pct: number) => string;
    },
  ) => {
    const clamped = Math.min(100, Math.max(0, totalPct));
    const valEl = $(valueId);
    if (valEl) {
      valEl.textContent = opts?.valueText ?? `${Math.round(clamped)}%`;
      valEl.className = `stacked-v mono${clamped >= 90 ? ' is-err' : clamped >= 75 ? ' is-warn' : ''}`;
    }

    const container = $(meterId);
    const legend = $(legendId);
    if (!container) return;

    const valid = Array.isArray(slices) ? slices.filter((s) => (s.percent || 0) >= 0.2) : [];
    if (valid.length === 0) {
      const cls = `meter-fill${clamped >= 90 ? ' is-err' : clamped >= 75 ? ' is-warn' : ''}`;
      container.innerHTML = `<div class="${cls}" style="width:${clamped}%"></div>`;
      if (legend) {
        legend.hidden = true;
        legend.innerHTML = '';
      }
      return;
    }

    container.innerHTML = valid
      .map((s) => {
        const w = Math.min(100, Math.max(0, s.percent));
        const segId = escapeHtml(s.id || 'other');
        const label = escapeHtml(s.label || s.id || 'Other');
        const tip = opts?.formatTooltip ? opts.formatTooltip(w) : `${w.toFixed(1)}%`;
        return `<div class="meter-seg seg-${segId}" style="width:${w.toFixed(2)}%" title="${label}: ${escapeHtml(tip)}"></div>`;
      })
      .join('');

    if (legend) {
      legend.hidden = false;
      legend.innerHTML = valid
        .map((s) => {
          const segId = escapeHtml(s.id || 'other');
          const label = escapeHtml(s.label || s.id || 'Other');
          const valText = opts?.formatLegend
            ? opts.formatLegend(s.percent)
            : `${s.percent >= 10 ? Math.round(s.percent).toString() : s.percent.toFixed(1)}%`;
          return `<span class="sys-breakdown-item mono"><i class="seg-dot seg-${segId}"></i>${label} ${escapeHtml(valText)}</span>`;
        })
        .join('');
    }
  };

  const sys = st.system || {};
  const hostLine = `${sys.hostname || 'host'} · ${sys.os || ''}`;
  if ($('host-meta')) $('host-meta').textContent = hostLine;
  if ($('sys-host-meta')) $('sys-host-meta').textContent = hostLine;

  const cpuPct = Math.min(100, Math.max(0, sys.cpu_percent || 0));
  setStackedMeter('bar-cpu', 'sys-cpu-breakdown', 'sys-cpu', cpuPct, sys.cpu_breakdown || []);
  if ($('sys-cpu-sub')) $('sys-cpu-sub').textContent = sys.os || 'Host CPU';
  if ($('sys-uptime')) $('sys-uptime').textContent = fmtUptime(sys.uptime_seconds);

  const memTotalBytes = sys.memory_total_bytes || 0;
  const memPct = memTotalBytes ? (sys.memory_used_bytes / memTotalBytes) * 100 : 0;
  const fmtMemSlice = (pct: number) => {
    const bytes = (pct / 100) * memTotalBytes;
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(1)}G`;
    return `${Math.round(bytes / (1024 * 1024))}M`;
  };
  setStackedMeter('bar-mem', 'sys-mem-breakdown', 'sys-mem-pct', memPct, sys.memory_breakdown || [], {
    valueText: `${fmtBytesGb(sys.memory_used_bytes)} / ${fmtBytesGb(memTotalBytes)} GB (${Math.round(memPct)}%)`,
    formatLegend: memTotalBytes ? fmtMemSlice : undefined,
    formatTooltip: memTotalBytes ? (pct) => `${fmtMemSlice(pct)} (${pct.toFixed(1)}%)` : undefined,
  });

  const gpuPct = Math.min(100, Math.max(0, sys.gpu_percent || 0));
  setStackedMeter('bar-gpu', 'sys-gpu-breakdown', 'sys-gpu', gpuPct, sys.gpu_breakdown || []);

  const diskPct = sys.disk_total_bytes ? (sys.disk_used_bytes / sys.disk_total_bytes) * 100 : 0;
  if ($('sys-disk-pct')) {
    $('sys-disk-pct').textContent = sys.disk_total_bytes
      ? `${fmtBytesGb(sys.disk_used_bytes)} / ${fmtBytesGb(sys.disk_total_bytes)} GB (${Math.round(diskPct)}%)`
      : '--';
  }
  setMeter('bar-disk', diskPct);
  const tempStr = sys.gpu_temp_c > 0 ? ` · ${sys.gpu_temp_c.toFixed(0)}°C` : '';
  const vramStr = sys.gpu_vram_total_bytes
    ? ` · ${fmtBytesGb(sys.gpu_vram_used_bytes)}/${fmtBytesGb(sys.gpu_vram_total_bytes)}G`
    : '';
  if ($('sys-gpu-meta')) $('sys-gpu-meta').textContent = `${sys.gpu_name || 'GPU'}${tempStr}${vramStr}`;

  const col = st.collector || {};
  const br = st.browser || {};
  const sessions = Array.isArray(br.sessions) ? br.sessions : [];
  const streamSessions = sessions.filter((s) => !!s.is_stream || String(s.mode || '').startsWith('output:'));
  const browserSessions = sessions.filter((s) => !(!!s.is_stream || String(s.mode || '').startsWith('output:')));
  const streamCount = br.stream_viewer_count ?? streamSessions.length;
  const browserCount = br.browser_viewer_count ?? browserSessions.length;
  const heapMb = Math.round((br.viewer_heap_bytes || 0) / (1024 * 1024));
  const fpsRounded = Math.round(br.viewer_fps || 0);

  if ($('sys-heap-val')) $('sys-heap-val').textContent = `${heapMb} MB`;
  if ($('sys-viewer-fps-sub')) {
    const parts = [
      `${fpsRounded} FPS`,
      streamCount > 0 ? `${streamCount} stream${streamCount === 1 ? '' : 's'}` : '',
      browserCount > 0 ? `${browserCount} tab${browserCount === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    $('sys-viewer-fps-sub').textContent = parts.join(' · ');
  }
  if ($('sys-worker-val')) {
    $('sys-worker-val').textContent = br.streamer_connected
      ? `PID ${br.streamer_pid || '?'}`
      : br.capture_mode === 'Fake'
        ? 'Fake'
        : 'In-Process';
  }
  if ($('sys-worker-sub')) {
    $('sys-worker-sub').textContent = br.streamer_connected
      ? br.streamer_outdated
        ? 'Update available · click Restart'
        : `Detached · ${br.capture_mode === 'Fake' ? 'Fake' : (br.capture_engine || 'auto')}`
      : `Engine: ${br.capture_mode === 'Fake' ? 'Fake' : (br.capture_engine || 'auto')}`;
  }
  if ($('btn-reload-viewer-outdated')) {
    $('btn-reload-viewer-outdated').hidden = !br.viewer_outdated;
  }
  if ($('btn-restart-streamer')) {
    $('btn-restart-streamer').hidden = !(br.streamer_connected && br.streamer_outdated);
  }

  renderHostCoordinatorQueues(st);

  const configuredOrigin = (st.public_origin || '').replace(/\/+$/, '');
  const originUrl = configuredOrigin || (window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '');
  const collectorUrl = resolveBrowserCollectorUrl(col.url, configuredOrigin);
  const makeViewerUrl = (params) => {
    const q = new URLSearchParams(params);
    if (originUrl) q.set('coordinator', originUrl);
    return `/viewer/?${q.toString()}`;
  };
  const liveNormalUrl = collectorUrl
    ? makeViewerUrl({ endpoint: collectorUrl })
    : '/viewer/';
  const liveVerticalUrl = collectorUrl
    ? makeViewerUrl({ endpoint: collectorUrl, layout: 'vertical' })
    : '/viewer/?layout=vertical';
  const demoNormalUrl = makeViewerUrl({ demo: '1' });
  const demoVerticalUrl = makeViewerUrl({ demo: '1', layout: 'vertical' });

  const setViewerLink = (id, href, display) => {
    const a = $(id);
    const lbl = $(`${id}-url`);
    if (a) a.href = href;
    if (lbl) lbl.textContent = display;
  };
  setViewerLink('link-viewer-live-normal', liveNormalUrl, liveNormalUrl);
  setViewerLink('link-viewer-live-vertical', liveVerticalUrl, liveVerticalUrl);
  setViewerLink('link-viewer-demo-normal', demoNormalUrl, demoNormalUrl);
  setViewerLink('link-viewer-demo-vertical', demoVerticalUrl, demoVerticalUrl);

  if ($('browser-health-pill')) {
    $('browser-health-pill').textContent = streamCount > 0
      ? `Streams: ${streamCount} · ${fpsRounded} fps`
      : browserCount > 0
        ? `Tabs: ${browserCount} · Engine: ${br.capture_mode === 'Fake' ? 'Fake' : (br.capture_engine || 'auto')}`
        : `Engine: ${br.capture_mode === 'Fake' ? 'Fake' : (br.capture_engine || 'auto')}`;
  }

  const view = st.view || {};
  const slideMeta = SLIDES.find((s) => s.id === (view.active_slide || '')) || SLIDES[0];
  const viewTitle = view.clean_mode
    ? 'Clean Map'
    : `${slideMeta.label}${view.auto_cycle ? '' : ' (Pinned)'}`;
  const aud = st.audio || {};
  const playlist = aud.playlist || [];
  const cur = playlist[aud.current_index] || null;
  const nxt = playlist[aud.next_index] || null;
  const outputs = st.outputs || [];
  if ($('sys-program-panel')) {
    $('sys-program-panel').textContent = viewTitle;
  }
  if ($('sys-program-track')) {
    $('sys-program-track').textContent = cur ? cur.title : 'Paused';
  }

  // 1. Dual Live Stream Previews (16:9 Horizontal + 9:16 Vertical at very top)
  const previews = st.previews || { horizontal: st.preview || {}, vertical: {} };
  const pvH = previews.horizontal || {};
  const pvV = previews.vertical || {};
  const nowSecPv = Math.floor(Date.now() / 1000);

  const formatPreviewLabel = (src: string, age: number) => {
    const s = String(src || '').toLowerCase();
    const tag = s.includes('cdp') ? 'Live' : s.includes('browser') ? 'Snap' : 'Cap';
    return `${tag} · ${age}s`;
  };

  const pvHImg = $('live-preview-h-img');
  const pvHEmpty = $('live-preview-h-empty');
  if (pvH.available && pvH.captured_at) {
    if (pvH.captured_at !== lastPreviewCapturedAt) {
      lastPreviewCapturedAt = pvH.captured_at;
      pvHImg.src = `/api/preview.jpg?orientation=horizontal&t=${pvH.captured_at}`;
    }
    pvHImg.hidden = false;
    pvHEmpty.hidden = true;
    const age = Math.max(0, nowSecPv - pvH.captured_at);
    $('preview-h-meta').textContent = formatPreviewLabel(pvH.source, age);
  } else {
    pvHImg.hidden = true;
    pvHEmpty.hidden = false;
    $('preview-h-meta').textContent = pvH.last_error ? 'Unavailable' : 'Pending';
    if (pvH.last_error) pvHEmpty.textContent = pvH.last_error;
  }

  const pvVImg = $('live-preview-v-img');
  const pvVEmpty = $('live-preview-v-empty');
  if (pvV.available && pvV.captured_at) {
    if (pvV.captured_at !== lastPreviewVCapturedAt) {
      lastPreviewVCapturedAt = pvV.captured_at;
      pvVImg.src = `/api/preview.jpg?orientation=vertical&t=${pvV.captured_at}`;
    }
    pvVImg.hidden = false;
    pvVEmpty.hidden = true;
    const age = Math.max(0, nowSecPv - pvV.captured_at);
    $('preview-v-meta').textContent = formatPreviewLabel(pvV.source, age);
  } else {
    pvVImg.hidden = true;
    pvVEmpty.hidden = false;
    $('preview-v-meta').textContent = pvV.last_error ? 'Unavailable' : 'Pending';
    if (pvV.last_error) pvVEmpty.textContent = pvV.last_error;
  }

  const latestCap = Math.max(pvH.captured_at || 0, pvV.captured_at || 0);
  $('preview-meta').textContent = latestCap
    ? `Updated ${Math.max(0, nowSecPv - latestCap)}s ago`
    : 'Waiting for capture...';

  // 2 & 3. Horizontal Pipeline Graph + Selected Item Details Panel
  renderPipelineAndDetails(st);
  renderViewerCountPill(outputs);

  // Configured Outputs Management List on /destinations
  renderConfiguredOutputsList(outputs);

  const runningOutputs = outputs.filter((o) => String(o.state || '').toLowerCase() === 'running');
  if ($('btn-bulk-restart')) $('btn-bulk-restart').hidden = runningOutputs.length < 2;
  if ($('btn-restart-active-outputs')) {
    $('btn-restart-active-outputs').hidden = runningOutputs.length === 0;
    $('btn-restart-active-outputs').textContent = `Restart Active Outputs (${runningOutputs.length})`;
  }

  // Unified Lens Rotation & Pinning Controls (only rebuild when active slide or disabled list changes)
  const slideKey = String(view.active_slide || '');
  const disabledSlides: string[] = Array.isArray(view.disabled_slides) ? view.disabled_slides : [];
  const disabledSet = new Set(disabledSlides);
  const selectableSlides = SLIDES.filter((s) => s.id !== '');
  const enabledCount = selectableSlides.filter((s) => !disabledSet.has(s.id)).length;
  const renderKey = `${slideKey}|${disabledSlides.slice().sort().join(',')}`;

  if ($('btn-lens-autorotate')) {
    $('btn-lens-autorotate').classList.toggle('is-active', slideKey === '' && !!view.auto_cycle);
  }
  if ($('lens-rotation-count')) {
    $('lens-rotation-count').textContent = `${enabledCount} of ${selectableSlides.length} lenses in rotation`;
  }
  if ($('btn-lens-enable-all')) {
    $('btn-lens-enable-all').hidden = disabledSet.size === 0;
  }

  const slideWrap = $('slide-buttons');
  if (slideWrap && (renderKey !== lastSlideKey || !slideWrap.children.length)) {
    lastSlideKey = renderKey;
    slideWrap.replaceChildren();
    selectableSlides.forEach((s) => {
      const isEnabled = !disabledSet.has(s.id);
      const isPinned = slideKey === s.id;
      const item = document.createElement('div');
      item.className = `lens-chip${isPinned ? ' is-pinned' : ''}${!isEnabled ? ' is-disabled' : ''}`;

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'lens-chip-check';
      chk.checked = isEnabled;
      chk.setAttribute('aria-label', `Include ${s.label} in auto-rotate`);
      chk.title = isEnabled ? `Remove ${s.label} from auto-rotate` : `Include ${s.label} in auto-rotate`;
      chk.addEventListener('change', () => {
        if (!latestStatus) return;
        const curDisabled = new Set<string>(latestStatus.view?.disabled_slides || []);
        if (chk.checked) {
          curDisabled.delete(s.id);
        } else {
          const remaining = selectableSlides.filter((x) => x.id !== s.id && !curDisabled.has(x.id)).length;
          if (remaining === 0) {
            chk.checked = true;
            showToast('At least one lens must remain enabled for auto-rotate.', 'warn');
            return;
          }
          curDisabled.add(s.id);
        }
        pushView({
          ...latestStatus.view,
          map_lens: 'auto',
          disabled_slides: Array.from(curDisabled),
          set_disabled_slides: true,
        });
      });

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'lens-chip-pin';
      pinBtn.title = isPinned ? `Unpin ${s.label} and resume auto-rotate` : `Pin ${s.label} on air`;
      pinBtn.innerHTML = `
        <span class="lens-chip-dot" style="background:${s.dot}" aria-hidden="true"></span>
        <span class="lens-chip-name">${escapeHtml(s.label)}</span>
        ${isPinned ? '<svg class="lens-pin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>' : ''}
      `;
      pinBtn.addEventListener('click', () => {
        if (!latestStatus) return;
        if (isPinned) {
          pushView({
            ...latestStatus.view,
            active_slide: '',
            auto_cycle: true,
            map_lens: 'auto',
          });
        } else {
          pushView({
            ...latestStatus.view,
            active_slide: s.id,
            auto_cycle: false,
            map_lens: 'auto',
          });
        }
      });

      item.append(chk, pinBtn);
      slideWrap.appendChild(item);
    });
  }
  if ($('btn-cycle-toggle-lbl')) {
    $('btn-cycle-toggle-lbl').textContent = view.auto_cycle ? 'Pause Auto-Cycle' : 'Resume Auto-Cycle';
  } else if ($('btn-cycle-toggle')) {
    $('btn-cycle-toggle').textContent = view.auto_cycle ? 'Pause Auto-Cycle' : 'Resume Auto-Cycle';
  }
  $('layout-cycle-pill').textContent = slideKey
    ? `Pinned: ${(SLIDES.find((s) => s.id === slideKey)?.label || slideKey)}`
    : view.auto_cycle
      ? `Auto (${enabledCount}/${selectableSlides.length})`
      : 'Paused';
  $('layout-cycle-pill').className = `badge ${view.auto_cycle && !slideKey ? 'is-live' : 'is-warn'}`;
  $('chk-track-overlay').checked = view.show_track_overlay !== false;
  $('chk-clean-mode').checked = !!view.clean_mode;
  $('chk-vertical-mode').checked = !!view.vertical_mode;

  updateOverlayTabChrome();
  $('pip-badge').textContent = st.pip?.enabled ? 'Active' : 'Off';
  $('pip-badge').className = `badge ${st.pip?.enabled ? 'is-live' : 'is-neutral'}`;

  // Soundtrack Mixer
  if ($('audio-track-count')) $('audio-track-count').textContent = String(playlist.length);
  $('aud-toggle-icon').innerHTML = aud.playing
    ? '<rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" />'
    : '<polygon points="7 5 20 12 7 19 7 5" />';
  $('aud-shuffle').classList.add('is-active');
  $('aud-shuffle').setAttribute('aria-pressed', 'true');
  $('aud-title').textContent = cur ? cur.title : 'No tracks found in music/out/';
  const [styleLabel] = STYLE_BADGE[cur?.style] || [cur?.style || 'Ready', 'is-neutral'];
  $('aud-style-badge').textContent = styleLabel;
  $('aud-style-badge').className = 'badge is-neutral';
  $('aud-meta').textContent = cur ? cur.genre : 'Add MP3s to music/out/';
  $('aud-next-up').textContent = nxt && nxt.id !== cur?.id ? `Up next: ${nxt.title}` : '';
  $('aud-cur-time').textContent = fmtTime(aud.position_sec);
  $('aud-dur-time').textContent = cur ? fmtTime(cur.duration_sec) : '0:00';
  const pct = cur?.duration_sec ? Math.min(100, (aud.position_sec / cur.duration_sec) * 100) : 0;
  $('aud-progress-fill').style.width = `${pct}%`;

  const volPct = Math.round((aud.volume ?? 0.85) * 100);
  if (document.activeElement !== $('aud-vol')) {
    $('aud-vol').value = String(volPct);
    $('aud-vol-lbl').textContent = fmtVolumeReadout(volPct);
  }
  const lvlEl = $('aud-level-db');
  if (lvlEl) {
    const lvl = fmtLevelDb(aud.level_db, !!aud.playing);
    lvlEl.textContent = lvl.text;
    lvlEl.className = lvl.cls;
  }
  if (document.activeElement !== $('aud-fade')) {
    $('aud-fade').value = String(aud.crossfade_ms ?? 3500);
  }

  const plKey = `${aud.current_index}:${aud.playing ? 1 : 0}:${playlist.map((t) => t.id).join(',')}`;
  const plEl = $('aud-playlist');
  if (plEl && (plKey !== lastPlaylistKey || !plEl.children.length)) {
    lastPlaylistKey = plKey;
    plEl.replaceChildren();
    playlist.forEach((t, idx) => {
      const isCur = idx === aud.current_index;
      const isPlayingThis = isCur && aud.playing;
      const [lbl] = STYLE_BADGE[t.style] || [t.style || 'Track', 'is-neutral'];
      const li = document.createElement('li');
      li.className = `track-row${isCur ? ' is-current' : ''}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'track-row-btn';
      if (isCur) btn.setAttribute('aria-current', 'true');
      btn.innerHTML = `
        <span class="track-play-cell">
          ${isPlayingThis
            ? '<span class="eq-bars" aria-hidden="true"><span></span><span></span><span></span></span>'
            : String(idx + 1).padStart(2, '0')}
        </span>
        <span class="track-info">
          <span class="track-name">${escapeHtml(t.title)}</span>
          <span class="track-genre">${escapeHtml(t.genre)}</span>
        </span>
        <span class="badge is-neutral">${escapeHtml(lbl)}</span>
        <span class="track-dur">${fmtTime(t.duration_sec)}</span>
      `;
      btn.addEventListener('click', async () => {
        try {
          if (isCur) {
            await rpc.controlAudio({ action: 'toggle' });
          } else {
            await rpc.controlAudio({ action: 'select_track', track_id: t.id });
          }
          await refreshAll();
        } catch (e: any) {
          showToast(`Audio error: ${e?.message || e}`, 'error');
        }
      });
      li.appendChild(btn);
      plEl.appendChild(li);
    });
  }

  // Account OAuth status badges & /streams rail live counters
  const k = st.keys || {};
  const setOAuthBadge = (id, connected, hasRefresh) => {
    const el = $(id);
    if (!el) return;
    el.textContent = connected ? (hasRefresh ? 'CONNECTED · AUTO-REFRESH' : 'CONNECTED') : 'NOT CONNECTED';
    el.classList.toggle('is-set', !!connected);
  };
  const setAppBadge = (id, configured) => {
    const el = $(id);
    if (!el) return;
    el.textContent = configured ? 'APP READY' : 'NOT CONFIGURED';
    el.classList.toggle('is-set', !!configured);
  };
  setOAuthBadge('k-yto-state', k.youtube_oauth_set, k.youtube_refresh_set);
  setOAuthBadge('k-two-state', k.twitch_oauth_set, k.twitch_refresh_set);
  setAppBadge('yt-app-state', k.youtube_client_configured);
  setAppBadge('tw-app-state', k.twitch_client_configured);

  const ytConn = !!k.youtube_oauth_set;
  if ($('btn-yt-oauth')) $('btn-yt-oauth').textContent = ytConn ? 'Reconnect Google' : 'Connect with Google';
  if ($('btn-yt-discover')) $('btn-yt-discover').hidden = !ytConn;
  if ($('btn-yt-disconnect')) $('btn-yt-disconnect').hidden = !ytConn;
  if ($('yt-connected-bar')) {
    $('yt-connected-bar').hidden = !ytConn;
    $('yt-discovered-name').textContent = k.youtube_channel_title || (k.youtube_channel_id ? 'YouTube Channel' : 'Channel not discovered yet');
    $('yt-discovered-id').textContent = k.youtube_channel_id ? k.youtube_channel_id : '';
  }

  const twConn = !!k.twitch_oauth_set;
  if ($('btn-tw-oauth')) $('btn-tw-oauth').textContent = twConn ? 'Reconnect Twitch' : 'Connect with Twitch';
  if ($('btn-tw-discover')) $('btn-tw-discover').hidden = !twConn;
  if ($('btn-tw-disconnect')) $('btn-tw-disconnect').hidden = !twConn;
  if ($('tw-connected-bar')) {
    $('tw-connected-bar').hidden = !twConn;
    $('tw-discovered-name').textContent = k.twitch_channel ? `twitch.tv/${k.twitch_channel}` : 'Channel not discovered yet';
  }

  const originBase = (st.public_origin || '').replace(/\/+$/, '') || (
    window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://127.0.0.1:50052'
  );
  if ($('yt-redirect-uri')) $('yt-redirect-uri').textContent = `${originBase}/api/oauth/youtube/callback`;
  if ($('tw-redirect-uri')) $('tw-redirect-uri').textContent = `${originBase}/api/oauth/twitch/callback`;
  if ($('net-origin-note')) {
    $('net-origin-note').textContent = st.public_origin
      ? `Active origin: ${st.public_origin}`
      : `Auto-detected: ${originBase}`;
  }
  if ($('btn-net-clear')) {
    $('btn-net-clear').hidden = !(st.public_hostname && st.public_hostname.trim());
  }

  const authReady = (k.youtube_oauth_set ? 1 : 0) + (k.twitch_oauth_set ? 1 : 0);
  if ($('stab-input-pill')) {
    const isFakeInput = String(br.capture_mode || '').toLowerCase() === 'fake' || String(br.capture_engine || '').toLowerCase() === 'fake';
    $('stab-input-pill').textContent = isFakeInput ? 'FAKE' : 'LIVE';
    $('stab-input-pill').classList.toggle('is-on', !isFakeInput);
  }
  if ($('stab-outputs-count')) $('stab-outputs-count').textContent = String(outputs.length);
  if ($('stab-rules-count')) {
    const rotOn = !!st.metadata?.title_rotation_enabled && (editableRotatingTitles.length > 0 || (st.metadata?.rotating_titles?.length ?? 0) > 0);
    const rotCount = editableRotatingTitles.length || (st.metadata?.rotating_titles?.length ?? 0);
    $('stab-rules-count').textContent = rotOn ? `${rotCount}` : 'OFF';
    $('stab-rules-count').classList.toggle('is-on', rotOn);
  }
  if ($('stab-auth-count')) {
    $('stab-auth-count').textContent = `${authReady}/2`;
    $('stab-auth-count').classList.toggle('is-on', authReady === 2);
  }
  const sched = st.daily_schedule || {};
  if ($('stab-recap-pill')) {
    const pubOn = !!sched.publishing_enabled;
    $('stab-recap-pill').textContent = pubOn ? 'ON' : 'OFF';
    $('stab-recap-pill').classList.toggle('is-on', pubOn);
  }

  const pcfgLive = st.poll_config || {};
  const ap = st.active_poll || {};
  const pollBadge = $('poll-badge');
  const pollStatusEl = $('poll-status-text');
  const btnPollReveal = $('btn-poll-reveal');
  const btnPollCancel = $('btn-poll-cancel');
  if (pollBadge && pollStatusEl) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (ap.phase === 'open') {
      const rem = Math.max(0, (ap.closes_at || 0) - nowSec);
      const mins = Math.floor(rem / 60);
      const secs = String(rem % 60).padStart(2, '0');
      pollBadge.textContent = `Open · ${mins}:${secs}`;
      pollBadge.className = 'badge is-ok';
      const votePart = ap.total_votes > 0 ? ` · ${ap.total_votes} votes` : '';
      pollStatusEl.textContent = `${ap.question || 'Active poll'}${votePart}`;
      if (btnPollReveal) btnPollReveal.hidden = false;
      if (btnPollCancel) btnPollCancel.hidden = false;
    } else if (ap.phase === 'reveal') {
      pollBadge.textContent = 'Revealing';
      pollBadge.className = 'badge is-info';
      pollStatusEl.textContent = `Answer: ${ap.answer_headline || ''}`;
      if (btnPollReveal) btnPollReveal.hidden = true;
      if (btnPollCancel) btnPollCancel.hidden = false;
    } else if (pcfgLive.enabled) {
      const rem = Math.max(0, (ap.next_poll_at || 0) - nowSec);
      const mins = Math.ceil(rem / 60);
      pollBadge.textContent = 'Enabled';
      pollBadge.className = 'badge is-ok';
      pollStatusEl.textContent =
        rem > 0
          ? `Next automatic poll in ~${mins} min (every ${pcfgLive.interval_minutes || 30} min).`
          : `Automatic polls enabled (every ${pcfgLive.interval_minutes || 30} min).`;
      if (btnPollReveal) btnPollReveal.hidden = true;
      if (btnPollCancel) btnPollCancel.hidden = true;
    } else {
      pollBadge.textContent = 'Off';
      pollBadge.className = 'badge is-neutral';
      pollStatusEl.textContent = 'Periodic polls are paused.';
      if (btnPollReveal) btnPollReveal.hidden = true;
      if (btnPollCancel) btnPollCancel.hidden = true;
    }
  }

  const ncfgLive = st.chat_notify || {};
  const ntfyBadge = $('ntfy-badge');
  if (ntfyBadge) {
    if (ncfgLive.enabled && ncfgLive.ntfy_url) {
      ntfyBadge.textContent = 'On';
      ntfyBadge.className = 'badge is-ok';
    } else if (ncfgLive.ntfy_url) {
      ntfyBadge.textContent = 'Paused';
      ntfyBadge.className = 'badge is-neutral';
    } else {
      ntfyBadge.textContent = 'Off';
      ntfyBadge.className = 'badge is-neutral';
    }
  }
  const ntfyTokenNote = $('ntfy-token-note');
  if (ntfyTokenNote) {
    ntfyTokenNote.textContent = ncfgLive.token_set ? 'saved (leave blank to keep)' : 'optional, write-only';
  }

  if (!formsHydrated) {
    formsHydrated = true;
    const ov = st.overlay || {};
    overlayDrafts.normal = {
      title: ov.title || '',
      body: ov.body || '',
      position: ov.position || 'above_deck',
      accent_color: ov.accent_color || '#5fd4ff',
      x_pct: Number.isFinite(ov.x_pct) ? ov.x_pct : 50,
      y_pct: Number.isFinite(ov.y_pct) ? ov.y_pct : 75,
      minutes: 0,
    };
    const vov = st.vertical_overlay || {};
    overlayDrafts.vertical = {
      title: vov.title || '',
      body: vov.body || '',
      position: vov.position || 'above_deck',
      accent_color: vov.accent_color || '#5fd4ff',
      x_pct: Number.isFinite(vov.x_pct) ? vov.x_pct : 50,
      y_pct: Number.isFinite(vov.y_pct) ? vov.y_pct : 75,
      minutes: 0,
    };
    loadOverlayDraftIntoForm(activeOverlayLayout);
    updateOverlayTabChrome();

    const pip = st.pip || {};
    $('pip-enabled').checked = !!pip.enabled;
    $('pip-url').value = pip.url || '';
    $('pip-position').value = pip.position || 'top_right';
    $('pip-w').value = pip.width || 960;
    $('pip-h-in').value = pip.height || 540;
    $('pip-x').value = pip.x ?? 2760;
    $('pip-y').value = pip.y ?? 120;
    $('pip-opacity').value = String(Math.round((pip.opacity ?? 1) * 100));
    $('pip-op-lbl').textContent = `${Math.round((pip.opacity ?? 1) * 100)}%`;

    const pcfg = st.poll_config || {};
    if ($('poll-enabled')) $('poll-enabled').checked = pcfg.enabled !== false;
    if ($('poll-interval')) $('poll-interval').value = String(pcfg.interval_minutes || 30);
    if ($('poll-duration')) $('poll-duration').value = String(Math.max(1, Math.round((pcfg.duration_seconds || 300) / 60)));
    if ($('poll-yt')) $('poll-yt').checked = pcfg.post_youtube !== false;
    if ($('poll-tw')) $('poll-tw').checked = pcfg.post_twitch !== false;

    const ncfg = st.chat_notify || {};
    if ($('ntfy-enabled')) $('ntfy-enabled').checked = !!ncfg.enabled;
    if ($('ntfy-url')) $('ntfy-url').value = ncfg.ntfy_url || '';
    if ($('ntfy-yt')) $('ntfy-yt').checked = ncfg.notify_youtube !== false;
    if ($('ntfy-tw')) $('ntfy-tw').checked = ncfg.notify_twitch !== false;
    if ($('ntfy-errors')) $('ntfy-errors').checked = ncfg.notify_stream_errors !== false;
    if ($('ntfy-skip-cmds')) $('ntfy-skip-cmds').checked = ncfg.ignore_commands !== false;
    if ($('ntfy-cooldown')) $('ntfy-cooldown').value = String(ncfg.cooldown_seconds ?? 10);

    const gcfg = st.guest_feed || {};
    applyGuestConfigToForm(gcfg);

    const meta = st.metadata || {};
    $('meta-yt-title').value = meta.youtube_title || '';
    if ($('net-hostname')) $('net-hostname').value = st.public_hostname || '';

    const brInit = st.browser || {};
    if ($('cap-mode')) {
      const m = String(brInit.capture_mode || 'Browser').toLowerCase();
      $('cap-mode').value = m === 'fake' ? 'fake' : 'browser';
    }
    if ($('cap-engine')) {
      const engMap = {
        ChromeFfmpeg: 'chrome-ffmpeg',
        WaylandDmabuf: 'wayland-dmabuf',
        GstreamerWpe: 'gstreamer-wpe',
        MacosSckVt: 'macos-sck-vt',
        Fake: 'fake',
      };
      $('cap-engine').value = engMap[brInit.capture_engine] || 'auto';
    }
    $('meta-yt-desc').value = meta.youtube_description || '';
    $('meta-yt-tags').value = (meta.youtube_tags || []).join(', ');
    $('meta-tw-title').value = meta.twitch_title || '';
    $('meta-tw-cat').value = meta.twitch_category || '';
    $('meta-tw-tags').value = (meta.twitch_tags || []).join(', ');
    $('meta-autolike').checked = !!meta.auto_like_youtube;
    if ($('rot-enabled')) $('rot-enabled').checked = !!meta.title_rotation_enabled;
    if ($('rot-minutes')) $('rot-minutes').value = String(meta.title_rotation_minutes || 60);
    editableRotatingTitles = Array.isArray(meta.rotating_titles) ? [...meta.rotating_titles] : [];
    renderRotatingTitles();

    if ($('k-tw-chan')) $('k-tw-chan').value = k.twitch_channel || '';
    if ($('yt-oauth-setup') && !k.youtube_oauth_set && !k.youtube_client_configured) {
      $('yt-oauth-setup').open = true;
    }

    $('sch-enabled').checked = !!sched.publishing_enabled;
    $('sch-auto').checked = !!sched.auto_publish;
    $('sch-hour').value = String(sched.publish_hour_utc ?? 23);
    $('sch-yt').checked = !!sched.publish_youtube;
    $('sch-tw').checked = sched.publish_twitch !== false;
    $('sch-webhook').value = sched.webhook_url || '';
    syncPublishingEnabledUI();

    const tlSched = st.timelapse_schedule || {};
    if ($('tl-enabled')) {
      $('tl-enabled').checked = !!tlSched.enabled;
      $('tl-auto-upload').checked = !!tlSched.auto_upload;
      $('tl-hour').value = String(tlSched.hour_utc ?? 0);
      $('tl-hours').value = String(tlSched.hours || 24);
      $('tl-dur').value = String(tlSched.duration_sec || 45);
      $('tl-privacy').value = tlSched.privacy || 'unlisted';
      syncTimelapseScheduleUI();
    }
  }

  renderTimelapseStatus(st.timelapse_status);

  syncVisualStage();
}

function isVerticalResolution(resolution: string): boolean {
  const parts = String(resolution || '1920x1080').toLowerCase().split('x').map(Number);
  return (parts[1] || 0) > (parts[0] || 0);
}

function resolutionShortLabel(resolution: string): string {
  const parts = String(resolution || '1920x1080').toLowerCase().split('x').map(Number);
  const w = parts[0] || 1920;
  const h = parts[1] || 1080;
  const maxDim = Math.max(w, h);
  if (maxDim >= 3840) return '4K';
  if (maxDim >= 2560) return '1440p';
  if (maxDim >= 1920) return '1080p';
  if (maxDim >= 1280) return '720p';
  if (maxDim >= 854) return '480p';
  return '360p';
}

function recommendedBitrateKbps(kind: string, resolution: string, fps: number): number {
  const k = String(kind || 'youtube').toLowerCase();
  const is60 = Number(fps) >= 50;
  const parts = String(resolution || '1920x1080').toLowerCase().split('x').map(Number);
  const maxDim = Math.max(parts[0] || 1920, parts[1] || 1080);

  if (k === 'twitch') {
    if (maxDim >= 1920) return 5500;
    if (maxDim >= 1280) return is60 ? 4500 : 3500;
    if (maxDim >= 854) return is60 ? 2200 : 1500;
    return is60 ? 1200 : 800;
  }
  if (k === 'fake') {
    if (maxDim >= 3840) return 12000;
    if (maxDim >= 1920) return 4000;
    if (maxDim >= 1280) return 2500;
    if (maxDim >= 854) return 1200;
    return 800;
  }
  if (maxDim >= 3840) return is60 ? 35000 : 23500;
  if (maxDim >= 2560) return is60 ? 14000 : 10000;
  if (maxDim >= 1920) return is60 ? 9000 : 6000;
  if (maxDim >= 1280) return is60 ? 5000 : 3500;
  if (maxDim >= 854) return is60 ? 2500 : 1500;
  return is60 ? 1200 : 800;
}

function defaultOutputNameFor(kind, variant, resolution) {
  const isVert = variant === 'vertical' || isVerticalResolution(resolution);
  const resLbl = resolutionShortLabel(resolution);
  if (kind === 'youtube') {
    return isVert ? `YouTube Vertical ${resLbl}` : `YouTube ${resLbl}`;
  }
  if (kind === 'twitch') {
    return isVert ? `Twitch Vertical ${resLbl}` : `Twitch ${resLbl}`;
  }
  if (kind === 'file') return `Local Recording (${resLbl})`;
  return `Test Stream (${resLbl})`;
}

function openAddOutputDrawer(preset?: any) {
  editingOutputId = null;
  outNameManuallyEdited = false;
  const form = $('add-output-form');
  form.hidden = false;
  if ($('out-drawer-title')) $('out-drawer-title').textContent = 'New Stream Output';
  if ($('out-submit-btn')) $('out-submit-btn').textContent = 'Create Output';
  $('out-key').placeholder = 'Per-output stream key (never returned)';
  $('out-key').value = '';
  if (preset) {
    $('out-kind').value = preset.kind;
    $('out-variant').value = preset.variant;
    syncNewOutputDefaults();
    $('out-name').value = preset.name;
    if (preset.resolution) $('out-res').value = preset.resolution;
    if (preset.bitrate) $('out-bitrate').value = String(preset.bitrate);
    if ($('out-fps')) $('out-fps').value = String(preset.fps || 30);
    if (preset.kind === 'youtube' || preset.kind === 'twitch') {
      $('out-key').focus();
    } else {
      $('out-target').focus();
    }
  } else {
    $('out-kind').value = 'youtube';
    $('out-variant').value = 'standard';
    if ($('out-visibility')) $('out-visibility').value = 'public';
    if ($('out-fps')) $('out-fps').value = '30';
    syncNewOutputDefaults();
    $('out-name').focus();
  }
}

function openEditOutputDrawer(o) {
  editingOutputId = o.id;
  outNameManuallyEdited = true;
  const cfg = (latestStatus?.configured_outputs || []).find((c) => c.id === o.id);
  const form = $('add-output-form');
  form.hidden = false;
  if ($('out-drawer-title')) $('out-drawer-title').textContent = `Edit Output: ${o.name}`;
  if ($('out-submit-btn')) $('out-submit-btn').textContent = 'Save Changes';
  const kind = String(cfg?.kind || o.kind || 'youtube').toLowerCase();
  const res = cfg?.resolution || o.resolution || '3840x2160';
  const fpsVal = (cfg?.fps || o.target_fps || o.fps) >= 50 ? 60 : 30;
  const cleanTarget = (cfg?.target_url || String(o.target_summary || '').replace(/\s*\([^)]*\)\s*$/, '')).trim();
  $('out-kind').value = kind;
  $('out-variant').value = String(cfg?.variant || o.variant || 'standard').toLowerCase();
  syncOutputFormVisibility();
  $('out-name').value = cfg?.name || o.name || '';
  $('out-res').value = res;
  if ($('out-fps')) $('out-fps').value = String(fpsVal);
  $('out-bitrate').value = String(cfg?.bitrate_kbps || recommendedBitrateKbps(kind, res, fpsVal));
  if ($('out-visibility')) $('out-visibility').value = String(cfg?.visibility || o.visibility || 'public').toLowerCase();
  $('out-target').value = cleanTarget;
  $('out-key').value = '';
  $('out-key').placeholder = o.key_configured
    ? 'Leave blank to keep existing stream key'
    : 'Paste stream key (write-only)';
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('out-name').focus();
}

function renderViewerCountPill(outputs: any[]) {
  const pill = $('viewers-pill');
  const totalEl = $('viewers-total');
  const lblEl = $('viewers-lbl');
  const liveEl = $('viewers-pop-live');
  const listEl = $('viewers-pop-list');
  if (!pill || !totalEl || !listEl) return;

  const streamOutputs = (outputs || []).filter((o) => {
    const k = String(o.kind || '').toLowerCase();
    return k === 'youtube' || k === 'twitch';
  });
  const liveOutputs = streamOutputs.filter((o) => String(o.state || '').toLowerCase() === 'running');
  const totalViewers = liveOutputs.reduce((acc, o) => acc + Number(o.viewer_count || 0), 0);

  totalEl.textContent = totalViewers.toLocaleString();
  if (lblEl) lblEl.textContent = totalViewers === 1 ? 'viewer' : 'viewers';
  pill.classList.toggle('is-live', liveOutputs.length > 0);
  if (liveEl) liveEl.textContent = `${liveOutputs.length}/${streamOutputs.length} live`;

  listEl.replaceChildren();
  if (!streamOutputs.length) {
    const li = document.createElement('li');
    li.className = 'viewers-pop-empty';
    li.textContent = 'No YouTube or Twitch streams configured.';
    listEl.appendChild(li);
    return;
  }

  const sorted = [...streamOutputs].sort((a, b) => {
    const aLive = String(a.state || '').toLowerCase() === 'running' ? 1 : 0;
    const bLive = String(b.state || '').toLowerCase() === 'running' ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    return Number(b.viewer_count || 0) - Number(a.viewer_count || 0);
  });

  sorted.forEach((o) => {
    const isLive = String(o.state || '').toLowerCase() === 'running';
    const kind = String(o.kind || 'system').toLowerCase();
    const pMeta = PLATFORM_META[kind];
    const iconHtml = pMeta?.svg || '';
    const count = isLive ? Number(o.viewer_count || 0) : 0;

    const li = document.createElement('li');
    li.className = 'viewers-pop-row';
    li.innerHTML = `
      <span class="viewers-pop-name${isLive ? '' : ' is-offline'}">
        <span class="viewers-pop-dot${isLive ? ' is-live' : ''}" aria-hidden="true"></span>
        ${iconHtml}
        <span>${escapeHtml(o.name)}</span>
      </span>
      <span class="viewers-pop-count mono${count === 0 ? ' is-zero' : ''}">${isLive ? count.toLocaleString() : 'Off'}</span>
    `;
    listEl.appendChild(li);
  });

  if (streamOutputs.length > 1) {
    const tot = document.createElement('li');
    tot.className = 'viewers-pop-row viewers-pop-total';
    tot.innerHTML = `
      <span>Total Watching</span>
      <span class="mono">${totalViewers.toLocaleString()}</span>
    `;
    listEl.appendChild(tot);
  }
}

function renderConfiguredOutputsList(outputs) {
  const ul = $('configured-outputs-list');
  if (!ul) return;
  // Preserve open inline key editor so periodic status polling never closes it mid-edit
  if (ul.contains(document.activeElement) || ul.querySelector('.inline-key-editor:not([hidden])')) {
    return;
  }
  ul.replaceChildren();
  if (!outputs.length) {
    const li = document.createElement('li');
    li.className = 'entity-empty';
    li.innerHTML = `
      <div class="entity-empty-title">No stream outputs configured yet</div>
      <div class="entity-empty-sub">Add one or more destinations below. You can run multiple YouTube or Twitch outputs simultaneously with separate keys and layouts.</div>
      <div class="preset-row">
        <button type="button" class="btn btn-secondary btn-sm" data-preset="yt4k">+ YouTube 4K</button>
        <button type="button" class="btn btn-secondary btn-sm" data-preset="ytvert">+ YouTube Vertical (9:16)</button>
        <button type="button" class="btn btn-secondary btn-sm" data-preset="twitch">+ Twitch 1080p</button>
        <button type="button" class="btn btn-secondary btn-sm" data-preset="file">+ Local File</button>
      </div>
    `;
    const presets = {
      yt4k: { name: 'YouTube 4K Main', kind: 'youtube', variant: 'standard', resolution: '3840x2160', bitrate: 18000 },
      ytvert: { name: 'YouTube Vertical', kind: 'youtube', variant: 'vertical', resolution: '1080x1920', bitrate: 6000 },
      twitch: { name: 'Twitch 1080p', kind: 'twitch', variant: 'standard', resolution: '1920x1080', bitrate: 6000 },
      file: { name: 'Local MP4 Capture', kind: 'file', variant: 'clean', resolution: '3840x2160', bitrate: 18000 },
    };
    li.querySelectorAll<HTMLElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => openAddOutputDrawer(presets[btn.dataset.preset || '']));
    });
    ul.appendChild(li);
    return;
  }
  outputs.forEach((o) => {
    const kind = String(o.kind || 'fake').toLowerCase();
    const needsKey = kind === 'youtube' || kind === 'twitch';
    const keysInfo = latestStatus?.keys || {};
    const oauthReady =
      (kind === 'youtube' && (keysInfo.youtube_oauth_set || keysInfo.youtube_refresh_set)) ||
      (kind === 'twitch' && (keysInfo.twitch_oauth_set || keysInfo.twitch_refresh_set));
    const running = String(o.state || '').toLowerCase() === 'running';
    const vis = String(o.visibility || 'public').toLowerCase();
    const visCls = vis === 'unlisted' ? 'is-unlisted' : vis === 'private' ? 'is-private' : '';
    const keyBadgeCls = o.key_configured || oauthReady ? 'is-set' : 'is-missing';
    const keyBadgeLabel = o.key_configured
      ? oauthReady ? 'OAUTH KEY' : 'KEY SET'
      : oauthReady ? 'AUTO-KEY READY' : 'KEY MISSING';
    const li = document.createElement('li');
    li.className = 'entity-row';
    const cleanTarget = String(o.target_summary || '').replace(/\s*\([^)]*\)\s*$/, '');
    li.innerHTML = `
      <div class="entity-row-main">
        <div class="entity-info">
          <div class="entity-title-line">
            ${renderPlatformBadge(kind)}
            <span class="entity-name">${escapeHtml(o.name)}</span>
            <span class="entity-specs mono">${escapeHtml(o.resolution)} · ${escapeHtml(o.variant)}</span>
            ${needsKey ? `<span class="vis-pill ${visCls}">${escapeHtml(vis)}</span>` : ''}
            ${needsKey ? `<em class="key-badge ${keyBadgeCls}">${keyBadgeLabel}</em>` : ''}
            ${(() => {
              const pi = outputPlatformIssue(o);
              if (pi) return `<span class="state-pill is-error">${escapeHtml(pi.pill)}</span>`;
              const qi = outputQueueIssue(o);
              if (qi) return `<span class="state-pill ${qi.tone === 'err' ? 'is-error' : 'is-warn'}">${escapeHtml(qi.pill)}</span>`;
              return running ? '<span class="state-pill is-running">NOMINAL</span>' : '';
            })()}
          </div>
          <div class="entity-sub mono">${escapeHtml(cleanTarget)}</div>
        </div>
        <div class="entity-actions">
          ${needsKey ? `<select class="vis-select" data-vis-select aria-label="Stream visibility">
            <option value="public" ${vis === 'public' ? 'selected' : ''}>Public</option>
            <option value="unlisted" ${vis === 'unlisted' ? 'selected' : ''}>Unlisted</option>
            <option value="private" ${vis === 'private' ? 'selected' : ''}>Private</option>
          </select>` : ''}
          ${oauthReady ? '<button type="button" class="btn btn-secondary btn-sm" data-provision-key title="Provision or refresh stream key via OAuth">Sync Key</button>' : ''}
          <button type="button" class="btn btn-secondary btn-sm" data-edit-out>Edit</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-out>Remove</button>
        </div>
      </div>
    `;
    const provBtn = li.querySelector('[data-provision-key]') as any;
    if (provBtn) {
      provBtn.addEventListener('click', async () => {
        provBtn.disabled = true;
        provBtn.textContent = 'Syncing...';
        try {
          const res = await rpc.provisionOutputKey(o.id);
          showToast(res.message || 'Synced stream key', res.ok === false ? 'error' : 'success');
          await refreshAll();
        } catch (e: any) {
          showToast(`Error: ${e.message}`, 'error');
          provBtn.disabled = false;
          provBtn.textContent = 'Sync Key';
        }
      });
    }
    const visSel = li.querySelector('[data-vis-select]') as any;
    if (visSel) {
      visSel.addEventListener('change', async () => {
        const res = await rpc.updateOutputVisibility(o.id, visSel.value);
        showToast(res.message || `Visibility set to ${visSel.value}`, res.ok === false ? 'error' : 'success');
        await refreshAll();
      });
    }
    li.querySelector('[data-edit-out]')?.addEventListener('click', () => {
      openEditOutputDrawer(o);
    });
    li.querySelector('[data-del-out]')?.addEventListener('click', async () => {
      const ok = await confirmAction(
        `Remove "${o.name}"?`,
        'This deletes the stream destination and any saved RTMP key for this output.',
        'Remove Output',
        true,
      );
      if (!ok) return;
      try {
        await rpc.deleteOutput(o.id);
        if (editingOutputId === o.id) {
          editingOutputId = null;
          $('add-output-form').hidden = true;
        }
        showToast(`Removed ${o.name}`, 'info');
        await refreshAll();
      } catch (e: any) {
        showToast(`Error removing output: ${e?.message || e}`, 'error');
      }
    });
    ul.appendChild(li);
  });
}

function setKeyBadge(id, isSet) {
  const el = $(id);
  el.textContent = isSet ? 'CONFIGURED' : 'NOT SET';
  el.className = `key-badge${isSet ? ' is-set' : ''}`;
}

async function pushView(next) {
  await rpc.controlView(next);
  showToast('Viewer updated');
  await refreshAll();
}

const CHAT_SEEN_IDS_KEY = 'livemap_chat_seen_ids';
const CHAT_SEEN_TS_KEY = 'livemap_chat_seen_ts';
const KNOWN_BOT_AUTHORS = new Set([
  'livemap-bot',
  'alert-feed',
  'nightbot',
  'streamelements',
  'streamlabs',
  'moobot',
  'fossabot',
  'wizebot',
]);

function isOwnChannelAuthor(authorRaw: string, badgeRaw: string): boolean {
  const badge = String(badgeRaw || '').trim().toUpperCase();
  if (badge === 'OWNER' || badge === 'BOT' || badge === 'POLL') return true;
  const author = String(authorRaw || '').trim().toLowerCase();
  if (!author) return true;
  const authorBare = author.replace(/^@/, '');
  const tw = String(latestStatus?.keys?.twitch_channel || '')
    .trim()
    .replace(/^#/, '')
    .toLowerCase();
  if (tw && (author === tw || authorBare === tw)) return true;
  const ytTitle = String(latestStatus?.keys?.youtube_channel_title || '')
    .trim()
    .toLowerCase();
  if (ytTitle) {
    const baseName = ytTitle.split('(')[0].trim();
    if (baseName && (author === baseName || authorBare === baseName)) return true;
    const handleMatch = ytTitle.match(/\((@?[^)]+)\)/);
    if (handleMatch) {
      const handleBare = handleMatch[1].trim().replace(/^@/, '');
      if (handleBare && authorBare === handleBare) return true;
    }
  }
  return false;
}

function isHumanChatMessage(m: any): boolean {
  if (!m) return false;
  const plat = String(m.platform || 'system').toLowerCase();
  if (plat === 'system' || plat === 'bot') return false;
  const badge = String(m.author_badge || '').trim().toUpperCase();
  if (badge === 'BOT' || badge === 'CVE' || badge === 'OUTAGE' || badge === 'INFO' || badge === 'POLL' || badge === 'OWNER') {
    return false;
  }
  const author = String(m.author || '').trim().toLowerCase();
  if (!author || KNOWN_BOT_AUTHORS.has(author)) return false;
  if (isOwnChannelAuthor(author, badge)) return false;
  const text = String(m.text || '').trim();
  if (text.startsWith('[POLL ANSWER]') || text.startsWith('[LIVE POLL')) return false;
  return true;
}

function loadSeenChatState(): { ts: number; ids: Set<string> } {
  let ts = 0;
  const ids = new Set<string>();
  try {
    ts = Number(localStorage.getItem(CHAT_SEEN_TS_KEY) || '0') || 0;
    const raw = JSON.parse(localStorage.getItem(CHAT_SEEN_IDS_KEY) || '[]');
    if (Array.isArray(raw)) {
      raw.forEach((id) => {
        if (typeof id === 'string' && id) ids.add(id);
      });
    }
  } catch {
    // ignore storage errors
  }
  return { ts, ids };
}

function markChatSeen() {
  const prev = loadSeenChatState();
  let maxTs = prev.ts;
  const ids = new Set<string>(prev.ids);
  for (const m of latestChat) {
    if (!isHumanChatMessage(m)) continue;
    const mts = Number(m.timestamp || 0);
    if (mts > maxTs) maxTs = mts;
    if (m.id) ids.add(String(m.id));
  }
  // Keep stored ID list bounded while keeping the high-water timestamp exact
  const trimmedIds = Array.from(ids).slice(-250);
  try {
    localStorage.setItem(CHAT_SEEN_TS_KEY, String(maxTs));
    localStorage.setItem(CHAT_SEEN_IDS_KEY, JSON.stringify(trimmedIds));
  } catch {
    // ignore storage errors
  }
}

function outputPlatformIssue(o: any): { pill: string; tone: 'err' | 'warn'; detail: string } | null {
  if (String(o?.state || '').toLowerCase() !== 'running') return null;
  const ps = String(o?.platform_status || '').toLowerCase();
  if (ps === 'no_data') {
    return {
      pill: 'NO DATA',
      tone: 'err',
      detail: o.platform_health || 'Platform reports no ingest data from encoder',
    };
  }
  if (ps === 'preparing') {
    return {
      pill: 'PREPARING',
      tone: 'err',
      detail: o.platform_health || 'Broadcast is stuck in Preparing Stream on platform',
    };
  }
  if (ps === 'bad') {
    return {
      pill: 'INGEST ERR',
      tone: 'err',
      detail: o.platform_health || 'Platform reports bad ingest health',
    };
  }
  if (ps === 'ended') {
    return {
      pill: 'ENDED',
      tone: 'err',
      detail: o.platform_health || 'Platform broadcast has ended',
    };
  }
  return null;
}

function outputQueueIssue(o: any): { pill: string; tone: 'err' | 'warn'; detail: string } | null {
  if (String(o?.state || '').toLowerCase() !== 'running') return null;
  const queues: any[] = Array.isArray(o?.queues) ? o.queues : [];
  let worst: { q: any; pct: number } | null = null;
  for (const q of queues) {
    if (isPrefetchBuffer(q)) continue;
    const pct = queuePct(q);
    if (pct >= 75 && (!worst || pct > worst.pct)) {
      worst = { q, pct };
    }
  }
  if (!worst) return null;
  const pctRounded = Math.round(worst.pct);
  const label = String(worst.q.label || worst.q.id || 'Queue');
  const full = worst.pct >= 90;
  return {
    pill: full ? 'QUEUE FULL' : 'QUEUE HIGH',
    tone: full ? 'err' : 'warn',
    detail: `${label} is at ${pctRounded}% (${fmtQueueValue(worst.q.current, worst.q.unit)} / ${fmtQueueValue(worst.q.capacity, worst.q.unit)}). Output pipeline may be back-pressured.`,
  };
}

let lastUnreadChatCount = 0;
let coordinatorDisconnected = false;
let lastFaviconKey = '';

function updateDynamicFavicon() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;

  const outputs: any[] = latestStatus?.outputs || [];
  const sessions: any[] = latestStatus?.browser?.sessions || [];
  const hasOutputError = outputs.some((o) => {
    const st = String(o?.state || '').toUpperCase();
    if (st === 'ERROR' || st === 'RECONNECTING') return true;
    if (outputPlatformIssue(o)) return true;
    if (outputQueueIssue(o)?.tone === 'err') return true;
    if (st === 'RUNNING' && Boolean(o?.lagging)) return true;
    const speed = Number(o?.speed || o?.encode_speed || 0);
    return st === 'RUNNING' && speed > 0 && speed < 0.94;
  });
  const hasCollectorErr = Boolean(latestStatus?.collector && !latestStatus.collector.reachable);
  const hasViewerLag = sessions.some((s) => s?.is_stream && s?.lagging);
  const hasError = coordinatorDisconnected || hasOutputError || hasCollectorErr || hasViewerLag;
  const isLive = outputs.some((o) => String(o?.state || '').toUpperCase() === 'RUNNING');

  let key = isLive ? 'live' : 'idle';
  if (hasError) key = 'error';
  else if (lastUnreadChatCount > 0) key = 'chat';

  if (key === lastFaviconKey) return;
  lastFaviconKey = key;

  let svg: string;
  if (hasError) {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect x="2" y="2" width="60" height="60" rx="14" fill="#26090e" stroke="#ef4444" stroke-width="4" />
      <circle cx="28" cy="36" r="18" fill="none" stroke="#f87171" stroke-width="3" />
      <ellipse cx="28" cy="36" rx="8.5" ry="18" fill="none" stroke="#f87171" stroke-width="2.4" opacity="0.85" />
      <line x1="10.5" y1="36" x2="45.5" y2="36" stroke="#f87171" stroke-width="2.4" opacity="0.85" />
      <circle cx="46" cy="18" r="16" fill="#26090e" />
      <circle cx="46" cy="18" r="13.5" fill="#ef4444" />
      <rect x="43.8" y="9.5" width="4.4" height="10.5" rx="2.2" fill="#ffffff" />
      <circle cx="46" cy="24.5" r="2.4" fill="#ffffff" />
    </svg>`;
  } else if (lastUnreadChatCount > 0) {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect x="2" y="2" width="60" height="60" rx="14" fill="#0b1220" stroke="#293b57" stroke-width="3" />
      <circle cx="30" cy="34" r="19" fill="none" stroke="#38bdf8" stroke-width="3" />
      <ellipse cx="30" cy="34" rx="9" ry="19" fill="none" stroke="#38bdf8" stroke-width="2.4" opacity="0.85" />
      <line x1="11.5" y1="34" x2="48.5" y2="34" stroke="#38bdf8" stroke-width="2.4" opacity="0.85" />
      <path d="M15 24.5 Q30 28.5 45 24.5" fill="none" stroke="#38bdf8" stroke-width="2" opacity="0.65" />
      <path d="M15 43.5 Q30 39.5 45 43.5" fill="none" stroke="#38bdf8" stroke-width="2" opacity="0.65" />
      <circle cx="48" cy="16" r="11.5" fill="#0b1220" />
      <circle cx="48" cy="16" r="8.5" fill="#f59e0b" />
    </svg>`;
  } else {
    const dotColor = isLive ? '#22c55e' : '#64748b';
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect x="2" y="2" width="60" height="60" rx="14" fill="#0b1220" stroke="#293b57" stroke-width="3" />
      <circle cx="30" cy="34" r="19" fill="none" stroke="#38bdf8" stroke-width="3" />
      <ellipse cx="30" cy="34" rx="9" ry="19" fill="none" stroke="#38bdf8" stroke-width="2.4" opacity="0.85" />
      <line x1="11.5" y1="34" x2="48.5" y2="34" stroke="#38bdf8" stroke-width="2.4" opacity="0.85" />
      <path d="M15 24.5 Q30 28.5 45 24.5" fill="none" stroke="#38bdf8" stroke-width="2" opacity="0.65" />
      <path d="M15 43.5 Q30 39.5 45 43.5" fill="none" stroke="#38bdf8" stroke-width="2" opacity="0.65" />
      <circle cx="48" cy="16" r="9.5" fill="#0b1220" />
      <circle cx="48" cy="16" r="6.5" fill="${dotColor}" />
    </svg>`;
  }
  link.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function updateChatNavBadge() {
  const badge = $('nav-chat-badge');
  if (!badge) return;
  if (currentRoute === '/activity' && activeActivityTab === 'chat') {
    markChatSeen();
    lastUnreadChatCount = 0;
    badge.hidden = true;
    badge.textContent = '';
    updateDynamicFavicon();
    return;
  }
  const seen = loadSeenChatState();
  let unread = 0;
  for (const m of latestChat) {
    if (!isHumanChatMessage(m)) continue;
    const id = m.id ? String(m.id) : '';
    const mts = Number(m.timestamp || 0);
    if (id && seen.ids.has(id)) continue;
    if (seen.ts > 0 && mts > 0 && mts < seen.ts) continue;
    unread += 1;
  }
  lastUnreadChatCount = unread;
  badge.hidden = unread === 0;
  badge.textContent = '';
  updateDynamicFavicon();
}

let chatAutoFollow = true;
let chatPausedNewCount = 0;
let chatInitialized = false;
let chatKnownIds = new Set<string>();
let chatSuppressScroll = false;

function updateChatJumpPill() {
  const btn = $('btn-chat-jump');
  if (!btn) return;
  if (chatAutoFollow) {
    btn.hidden = true;
    btn.classList.remove('has-new');
    return;
  }
  btn.hidden = false;
  if (chatPausedNewCount > 0) {
    btn.textContent = `${chatPausedNewCount} new message${chatPausedNewCount === 1 ? '' : 's'} · Jump to latest ↓`;
    btn.classList.add('has-new');
  } else {
    btn.textContent = 'Chat paused · Jump to latest ↓';
    btn.classList.remove('has-new');
  }
}

function scrollChatToBottom(smooth = false) {
  const ul = $('chat-feed');
  if (!ul || ul.clientHeight === 0) return;
  chatSuppressScroll = true;
  if (smooth) {
    ul.scrollTo({ top: ul.scrollHeight, behavior: 'smooth' });
  } else {
    ul.scrollTop = ul.scrollHeight;
  }
  requestAnimationFrame(() => {
    chatSuppressScroll = false;
  });
}

function renderChat() {
  updateChatNavBadge();

  const query = ($('chat-search')?.value || '').trim().toLowerCase();
  const filtered = latestChat.filter((m) => {
    const plat = (m.platform || 'system').toLowerCase();
    if (chatPlatformFilter && plat !== chatPlatformFilter) return false;
    if (query && !`${m.author} ${m.text}`.toLowerCase().includes(query)) return false;
    return true;
  });

  const visibleSlice = filtered.slice(-150);
  if (chatInitialized && !chatAutoFollow) {
    let added = 0;
    for (const m of visibleSlice) {
      const key = m.id ? String(m.id) : `${m.timestamp}:${m.author}:${m.text}`;
      if (!chatKnownIds.has(key)) added += 1;
    }
    if (added > 0) chatPausedNewCount += added;
  }
  chatKnownIds = new Set(
    visibleSlice.map((m) => (m.id ? String(m.id) : `${m.timestamp}:${m.author}:${m.text}`)),
  );
  chatInitialized = true;

  const ul = $('chat-feed');
  const prevScrollTop = ul.scrollTop;
  ul.replaceChildren();
  if (!visibleSlice.length) {
    const li = document.createElement('li');
    li.className = 'chat-empty';
    li.innerHTML = `
      <div>No matching chat messages yet.</div>
      <a href="/destinations/accounts" data-route="/destinations/accounts" class="btn btn-secondary btn-sm">Configure Twitch / YouTube OAuth</a>
    `;
    ul.appendChild(li);
    chatAutoFollow = true;
    chatPausedNewCount = 0;
    updateChatJumpPill();
    return;
  }

  visibleSlice.forEach((m) => {
    const li = document.createElement('li');
    li.className = 'chat-item';
    const plat = (m.platform || 'system').toLowerCase();
    const time = new Date((m.timestamp || 0) * 1000).toISOString().slice(11, 19);
    const role = m.author_badge ? ` [${m.author_badge}]` : '';
    li.innerHTML = `
      <span class="chat-time mono">${time}</span>
      ${renderPlatformBadge(plat)}
      <span><strong>${escapeHtml(m.author)}${escapeHtml(role)}:</strong> ${escapeHtml(m.text)}</span>
    `;
    ul.appendChild(li);
  });

  if (chatAutoFollow) {
    scrollChatToBottom(false);
    requestAnimationFrame(() => {
      if (chatAutoFollow) scrollChatToBottom(false);
    });
  } else {
    chatSuppressScroll = true;
    ul.scrollTop = prevScrollTop;
    requestAnimationFrame(() => {
      chatSuppressScroll = false;
    });
  }
  updateChatJumpPill();
}

function formatEventDetails(raw) {
  if (!raw || raw === '{}') return '';
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return String(raw);
  }
  if (!parsed || typeof parsed !== 'object') return '';
  const parts = [];
  if (parsed.command) parts.push(`$ ${parsed.command}`);
  if (parsed.exit_code !== undefined && parsed.exit_code !== null) {
    parts.push(`Exit code: ${parsed.exit_code}`);
  }
  if (parsed.last_error) parts.push(`Error: ${parsed.last_error}`);
  if (Array.isArray(parsed.stderr_tail) && parsed.stderr_tail.length) {
    parts.push('--- stderr ---');
    parts.push(...parsed.stderr_tail);
  }
  if (parts.length) return parts.join('\n');
  const keys = Object.keys(parsed);
  if (!keys.length) return '';
  return JSON.stringify(parsed, null, 2);
}

function renderEvents() {
  const query = ($('log-search')?.value || '').trim().toLowerCase();
  const tbody = $('event-log-body');
  // Preserve text selection while user is copying stderr or log lines
  const sel = window.getSelection();
  if (sel && sel.toString().length > 0 && tbody.contains(sel.anchorNode)) return;
  tbody.replaceChildren();
  const filtered = latestEvents.filter((e) => {
    if (
      query &&
      !`${e.level || ''} ${e.category} ${e.actor} ${e.message} ${e.details_json || ''}`
        .toLowerCase()
        .includes(query)
    ) {
      return false;
    }
    return true;
  });
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="table-empty">No log entries found.</td></tr>';
    return;
  }
  filtered.slice(0, 120).forEach((e) => {
    const tr = document.createElement('tr');
    const time = new Date(e.timestamp * 1000).toISOString().replace('T', ' ').slice(0, 19);
    const level = String(e.level || 'info').toLowerCase();
    const lvlCls = level === 'error' ? 'is-error' : level === 'warn' ? 'is-warn' : 'is-info';
    const detailText = formatEventDetails(e.details_json);
    const isOpen = expandedLogEventIds.has(e.id);
    tr.innerHTML = `
      <td class="mono log-time">${time}</td>
      <td><span class="level-badge ${lvlCls}">${escapeHtml(level)}</span></td>
      <td class="mono">${escapeHtml(e.category)}</td>
      <td class="mono log-actor">${escapeHtml(e.actor)}</td>
      <td>
        <div>${escapeHtml(e.message)}</div>
        ${detailText ? `<details class="log-details" ${isOpen ? 'open' : ''}><summary>Inspect details</summary><pre class="log-stderr-box">${escapeHtml(detailText)}</pre></details>` : ''}
      </td>
    `;
    const det = tr.querySelector<HTMLDetailsElement>('.log-details');
    if (det) {
      det.addEventListener('toggle', () => {
        if (det.open) expandedLogEventIds.add(e.id);
        else expandedLogEventIds.delete(e.id);
      });
    }
    tbody.appendChild(tr);
  });
}

function markCoordinatorDisconnected() {
  coordinatorDisconnected = true;
  updateDynamicFavicon();
  $('conn-dot').className = 'status-dot is-err';
  const connLbl = $('conn-label');
  if (connLbl) {
    connLbl.hidden = false;
    connLbl.textContent = 'Disconnected';
    connLbl.className = 'conn-label is-err';
  }
  if ($('conn-banner')) {
    const ago = lastConnectedAt ? ` (last update ${Math.max(1, Math.round((Date.now() - lastConnectedAt) / 1000))}s ago)` : '';
    if ($('conn-banner-text')) {
      $('conn-banner-text').textContent = `Connection to coordinator lost${ago}. Telemetry and stream controls may be stale.`;
    }
    $('conn-banner').hidden = false;
  }
}

const dashboardStream = new DashboardStream({
  getInitialLogCategory: () => logCategoryFilter,
  onSnapshot: ({ status, chat, events }) => {
    latestChat = chat;
    latestEvents = events;
    renderStatus(status);
    renderChat();
    renderEvents();
  },
  onStatus: (st) => {
    renderStatus(st);
  },
  onChatMessage: (msg) => {
    if (msg.id && latestChat.some((m) => m.id === msg.id)) return;
    latestChat = [...latestChat, msg].slice(-100);
    renderChat();
  },
  onEventLog: (entry) => {
    if (entry.id && latestEvents.some((e) => e.id === entry.id)) return;
    latestEvents = [entry, ...latestEvents].slice(0, 150);
    renderEvents();
  },
  onEventSnapshot: (events) => {
    latestEvents = events;
    renderEvents();
  },
  onDisconnect: () => {
    markCoordinatorDisconnected();
  },
});

async function refreshAll(statusOnly = false) {
  if (dashboardStream.requestStatus()) {
    return;
  }
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    if (statusOnly) {
      const st = await rpc.getStatus();
      renderStatus(st);
    } else {
      const [st, chat, events] = await Promise.all([
        rpc.getStatus(),
        rpc.getChatHistory(100),
        rpc.getEventLog(150, logCategoryFilter),
      ]);
      latestChat = chat;
      latestEvents = events;
      renderStatus(st);
      renderChat();
      renderEvents();
    }
  } catch {
    markCoordinatorDisconnected();
  } finally {
    refreshInFlight = false;
  }
}

$('btn-conn-retry')?.addEventListener('click', () => {
  dashboardStream.reconnectNow();
  void refreshAll(false);
});

$('btn-chat-jump')?.addEventListener('click', () => {
  chatAutoFollow = true;
  chatPausedNewCount = 0;
  updateChatJumpPill();
  scrollChatToBottom(true);
});

$('chat-feed')?.addEventListener('scroll', () => {
  if (chatSuppressScroll) return;
  const ul = $('chat-feed');
  if (!ul || ul.clientHeight === 0) return;
  const nearBottom = ul.scrollHeight - ul.scrollTop - ul.clientHeight <= 24;
  if (nearBottom) {
    if (!chatAutoFollow || chatPausedNewCount > 0) {
      chatAutoFollow = true;
      chatPausedNewCount = 0;
      updateChatJumpPill();
    }
  } else if (chatAutoFollow) {
    chatAutoFollow = false;
    updateChatJumpPill();
  }
});

// --- Event Wiring ---
$('btn-capture-now').addEventListener('click', async () => {
  const btn = $('btn-capture-now') as HTMLButtonElement;
  btn.disabled = true;
  try {
    showToast('Capturing 16:9 and 9:16 previews...', 'info');
    const meta = await rpc.capturePreview();
    const okH = meta?.horizontal?.available;
    const okV = meta?.vertical?.available;
    showToast(okH || okV ? 'Captured live previews' : (meta?.horizontal?.last_error || 'Capture failed'), okH || okV ? 'success' : 'error');
    await refreshAll();
  } catch (e: any) {
    showToast(`Capture error: ${e?.message || e}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

// /destinations sub-navigation rail
function setStreamsTab(tab: string, updateUrl = true) {
  const safeTab = DESTINATIONS_TABS.has(tab) ? tab : 'input';
  document.querySelectorAll<HTMLElement>('#streams-subnav .settings-nav-item').forEach((btn) => {
    const active = btn.dataset.stab === safeTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll<HTMLElement>('#page-streams .settings-pane').forEach((pane) => {
    pane.classList.toggle('is-active', pane.dataset.spane === safeTab);
  });
  if (updateUrl) {
    const nextUrl = `/destinations/${safeTab}`;
    if (window.location.pathname !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
  }
}

document.querySelectorAll<HTMLElement>('#streams-subnav .settings-nav-item').forEach((btn) => {
  btn.addEventListener('click', () => setStreamsTab(btn.dataset.stab || 'input', true));
});

$('btn-toggle-add-output').addEventListener('click', () => {
  const form = $('add-output-form');
  if (form.hidden) {
    openAddOutputDrawer();
  } else {
    form.hidden = true;
  }
});

$('btn-cancel-add-output').addEventListener('click', () => {
  editingOutputId = null;
  $('add-output-form').hidden = true;
});

function syncOutputFormVisibility() {
  const kind = $('out-kind').value;
  const keyWrap = $('out-key-wrap');
  const visWrap = $('out-visibility-wrap');
  const targetGrid = $('out-target-grid');
  const isRtmp = kind === 'youtube' || kind === 'twitch';
  $('out-target-label').textContent = isRtmp ? 'RTMP Ingest URL' : kind === 'file' ? 'Output File Path' : 'Sink Target';
  keyWrap.hidden = !isRtmp;
  if (visWrap) visWrap.hidden = !isRtmp;
  targetGrid.classList.toggle('is-single', !isRtmp);
}

function syncRecommendedBitrate() {
  const kind = $('out-kind').value;
  const res = $('out-res').value;
  const fps = Number($('out-fps')?.value) || 30;
  $('out-bitrate').value = String(recommendedBitrateKbps(kind, res, fps));
}

function syncNewOutputDefaults() {
  const kind = $('out-kind').value;
  const variant = $('out-variant').value;
  const targetInput = $('out-target');
  syncOutputFormVisibility();
  if (kind === 'youtube') {
    if (!editingOutputId || !targetInput.value.trim()) {
      targetInput.value = 'rtmps://a.rtmps.youtube.com/live2';
    }
    $('out-res').value = variant === 'vertical' ? '1080x1920' : '3840x2160';
  } else if (kind === 'twitch') {
    if (!editingOutputId || !targetInput.value.trim()) {
      targetInput.value = 'rtmp://live.twitch.tv/app';
    }
    $('out-res').value = variant === 'vertical' ? '1080x1920' : '1920x1080';
  } else if (kind === 'file') {
    if (!editingOutputId || !targetInput.value.trim()) {
      targetInput.value = '/tmp/livemap_capture.mp4';
    }
    $('out-res').value = variant === 'vertical' ? '1080x1920' : '3840x2160';
  } else {
    if (!editingOutputId || !targetInput.value.trim()) {
      targetInput.value = 'null';
    }
    $('out-res').value = variant === 'vertical' ? '1080x1920' : '1920x1080';
  }
  syncRecommendedBitrate();
  if (!editingOutputId && !outNameManuallyEdited) {
    $('out-name').value = defaultOutputNameFor(kind, variant, $('out-res').value);
  }
}

$('out-name').addEventListener('input', () => {
  outNameManuallyEdited = $('out-name').value.trim().length > 0;
});

$('out-kind').addEventListener('change', syncNewOutputDefaults);
$('out-variant').addEventListener('change', () => {
  if (editingOutputId) {
    // When editing an existing output, keep name/URL but smart-adjust resolution and bitrate if switching to/from vertical
    const v = $('out-variant').value;
    if (v === 'vertical' && !isVerticalResolution($('out-res').value)) {
      $('out-res').value = '1080x1920';
    } else if (v !== 'vertical' && isVerticalResolution($('out-res').value)) {
      $('out-res').value = $('out-kind').value === 'twitch' ? '1920x1080' : '3840x2160';
    }
    syncRecommendedBitrate();
  } else {
    syncNewOutputDefaults();
  }
});
$('out-res').addEventListener('change', () => {
  syncRecommendedBitrate();
  if (!editingOutputId && !outNameManuallyEdited) {
    $('out-name').value = defaultOutputNameFor($('out-kind').value, $('out-variant').value, $('out-res').value);
  }
});
$('out-fps')?.addEventListener('change', syncRecommendedBitrate);

$('network-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const val = ($('net-hostname')?.value || '').trim();
  const res = await rpc.updateNetworkConfig(val);
  showToast(
    res.public_origin
      ? `Public hostname saved (${res.public_origin})`
      : 'Public hostname cleared (auto-detect enabled)',
    'success',
  );
  await refreshAll();
});

$('btn-net-clear')?.addEventListener('click', async () => {
  if ($('net-hostname')) $('net-hostname').value = '';
  await rpc.updateNetworkConfig('');
  showToast('Public hostname cleared (auto-detect enabled)');
  await refreshAll();
});

$('capture-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    const mode = $('cap-mode').value;
    const engine = mode === 'fake' ? 'fake' : $('cap-engine').value;
    await rpc.updateCaptureConfig(mode, engine);
    showToast('Capture source saved. Click Restart Active Outputs to apply.', 'success');
    await refreshAll();
  } catch (e: any) {
    showToast(`Failed to save capture source: ${e?.message || e}`, 'error');
  }
});

async function restartAllRunningOutputs(triggerBtn?: HTMLButtonElement | null) {
  const running = (latestStatus?.outputs || []).filter((o: any) => String(o.state || '').toLowerCase() === 'running');
  if (!running.length) return showToast('No active outputs to restart', 'info');
  const ok = await confirmAction(
    `Restart ${running.length} active stream${running.length === 1 ? '' : 's'}?`,
    `This restarts: ${running.map((o: any) => o.name).join(', ')}. Viewers may see a brief reconnect.`,
    'Restart Active Outputs',
    true,
  );
  if (!ok) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    for (const o of running) {
      await rpc.outputAction(o.id, 'restart');
    }
    showToast(`Restarted ${running.length} active output${running.length === 1 ? '' : 's'}`, 'success');
    await refreshAll();
  } catch (e: any) {
    showToast(`Error restarting outputs: ${e?.message || e}`, 'error');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

$('btn-bulk-restart')?.addEventListener('click', () => restartAllRunningOutputs($('btn-bulk-restart')));
$('btn-restart-active-outputs')?.addEventListener('click', () => restartAllRunningOutputs($('btn-restart-active-outputs')));

$('cap-mode').addEventListener('change', () => {
  if ($('cap-mode').value === 'browser' && $('cap-engine').value === 'fake') {
    $('cap-engine').value = 'auto';
  }
});

$('add-output-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload = {
    name: $('out-name').value.trim(),
    kind: $('out-kind').value,
    variant: $('out-variant').value,
    resolution: $('out-res').value,
    fps: Number($('out-fps')?.value) || 30,
    bitrate_kbps: Number($('out-bitrate').value) || 6000,
    visibility: $('out-visibility')?.value || 'public',
    target_url: $('out-target').value.trim(),
    stream_key: $('out-key').value.trim() || undefined,
  };
  if (editingOutputId) {
    const res = await rpc.updateOutput(editingOutputId, payload);
    editingOutputId = null;
    $('out-key').value = '';
    $('add-output-form').hidden = true;
    showToast(res.message || 'Stream output updated', 'success');
  } else {
    await rpc.createOutput(payload);
    $('out-name').value = '';
    $('out-key').value = '';
    $('add-output-form').hidden = true;
    showToast('Stream output added', 'success');
  }
  await refreshAll();
});

$('btn-cycle-toggle').addEventListener('click', () => {
  if (!latestStatus) return;
  const v = latestStatus.view;
  pushView({ ...v, auto_cycle: !v.auto_cycle, active_slide: !v.auto_cycle ? '' : v.active_slide, map_lens: 'auto' });
});

$('btn-lens-autorotate')?.addEventListener('click', () => {
  if (!latestStatus) return;
  pushView({ ...latestStatus.view, active_slide: '', auto_cycle: true, map_lens: 'auto' });
});

$('btn-lens-enable-all')?.addEventListener('click', () => {
  if (!latestStatus) return;
  pushView({
    ...latestStatus.view,
    map_lens: 'auto',
    disabled_slides: [],
    set_disabled_slides: true,
  });
});

['chk-track-overlay', 'chk-clean-mode', 'chk-vertical-mode'].forEach((id) => {
  $(id)?.addEventListener('change', () => {
    syncVisualStage();
    if (!latestStatus) return;
    pushView({
      ...latestStatus.view,
      show_track_overlay: $('chk-track-overlay').checked,
      clean_mode: $('chk-clean-mode').checked,
      vertical_mode: $('chk-vertical-mode').checked,
      map_lens: 'auto',
    });
  });
});

// Live stage preview updates while typing/dragging
['ov-title', 'ov-body', 'ov-position', 'ov-color', 'ov-x-pct', 'ov-y-pct', 'pip-enabled', 'pip-url', 'pip-w', 'pip-h-in', 'pip-x', 'pip-y', 'poll-enabled', 'poll-interval', 'poll-duration'].forEach((id) => {
  $(id)?.addEventListener('input', syncVisualStage);
  $(id)?.addEventListener('change', syncVisualStage);
});

// Stage toolbar 16:9 / 9:16 preview aspect switcher
document.querySelectorAll<HTMLElement>('[data-stage-aspect]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextLayout = btn.dataset.stageAspect === 'vertical' ? 'vertical' : 'normal';
    if ($('chk-vertical-mode')) $('chk-vertical-mode').checked = nextLayout === 'vertical';
    setActiveOverlayLayout(nextLayout);
    syncVisualStage();
  });
});

// Clicking any element on the Stage Viewport opens its control section
document.querySelectorAll<HTMLElement>('#stage-canvas [data-open-ctrl]').forEach((node) => {
  node.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const key = node.dataset.openCtrl as 'onair' | 'overlay' | 'program' | 'polls' | 'pip' | undefined;
    if (key) openLiveControlSection(key);
  });
});

// Sync viewport hotspots / camera preview whenever collapsible sections toggle
document.querySelectorAll<HTMLDetailsElement>('#ctrl-accordion-stack details.ctrl-section').forEach((det) => {
  det.addEventListener('toggle', () => {
    syncVisualStage();
  });
});

document.querySelectorAll<HTMLElement>('#ov-layout-tabs .ov-layout-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const layout = tab.dataset.ovLayout === 'vertical' ? 'vertical' : 'normal';
    setActiveOverlayLayout(layout);
  });
});

$('btn-ov-copy')?.addEventListener('click', () => {
  saveCurrentOverlayDraft();
  const src = overlayDrafts[activeOverlayLayout];
  const destKey: 'normal' | 'vertical' = activeOverlayLayout === 'vertical' ? 'normal' : 'vertical';
  overlayDrafts[destKey] = {
    ...overlayDrafts[destKey],
    title: src.title,
    body: src.body,
    accent_color: src.accent_color,
    minutes: src.minutes,
  };
  setActiveOverlayLayout(destKey);
  showToast(
    destKey === 'vertical'
      ? 'Copied to Vertical (9:16). Drag to position, then click Show on 9:16.'
      : 'Copied to Normal (16:9). Drag to position, then click Show on 16:9.',
    'info',
  );
});

$('pip-opacity').addEventListener('input', () => {
  $('pip-op-lbl').textContent = `${$('pip-opacity').value}%`;
  syncVisualStage();
});

document.querySelectorAll<HTMLElement>('.pv-hotspot').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('ov-position').value = btn.dataset.ovPos;
    syncVisualStage();
  });
});

document.querySelectorAll<HTMLElement>('#ov-swatches .swatch').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('ov-color').value = btn.dataset.color;
    syncVisualStage();
  });
});

document.querySelectorAll<HTMLElement>('[data-pip-snap]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const corner = btn.dataset.pipSnap;
    const vertical = isStageVertical();
    const canvasW = vertical ? 1080 : 3840;
    const canvasH = vertical ? 1920 : 2160;
    const w = Number($('pip-w').value) || 960;
    const h = Number($('pip-h-in').value) || 540;
    const margin = 96;
    const bottomClear = 360;
    let x = margin;
    let y = margin;
    if (corner === 'top_right') { x = canvasW - w - margin; y = margin; }
    else if (corner === 'bottom_left') { x = margin; y = canvasH - h - bottomClear; }
    else if (corner === 'bottom_right') { x = canvasW - w - margin; y = canvasH - h - bottomClear; }
    $('pip-position').value = corner;
    $('pip-x').value = String(Math.max(0, x));
    $('pip-y').value = String(Math.max(0, y));
    $('pip-enabled').checked = true;
    syncVisualStage();
  });
});

$('overlay-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  saveCurrentOverlayDraft();
  const mins = Number($('ov-minutes').value) || 0;
  const targetLabel = activeOverlayLayout === 'vertical' ? '9:16 Vertical' : '16:9 Normal';
  try {
    await rpc.setOverlay({
      visible: true,
      title: $('ov-title').value,
      body: $('ov-body').value,
      position: $('ov-position').value,
      accent_color: $('ov-color').value,
      expires_at: mins > 0 ? Math.floor(Date.now() / 1000) + mins * 60 : 0,
      x_pct: Math.max(0, Math.min(95, Number($('ov-x-pct')?.value) || 0)),
      y_pct: Math.max(0, Math.min(95, Number($('ov-y-pct')?.value) || 0)),
      layout: activeOverlayLayout,
    });
    showToast(`Overlay pushed to ${targetLabel}`, 'success');
    await refreshAll();
  } catch (e: any) {
    showToast(`Failed to push overlay: ${e?.message || e}`, 'error');
  }
});

$('btn-ov-clear').addEventListener('click', async () => {
  const targetLabel = activeOverlayLayout === 'vertical' ? '9:16 Vertical' : '16:9 Normal';
  try {
    await rpc.setOverlay({
      visible: false,
      title: '',
      body: '',
      position: $('ov-position').value,
      accent_color: $('ov-color').value,
      expires_at: 0,
      x_pct: Math.max(0, Math.min(95, Number($('ov-x-pct')?.value) || 0)),
      y_pct: Math.max(0, Math.min(95, Number($('ov-y-pct')?.value) || 0)),
      layout: activeOverlayLayout,
    });
    showToast(`${targetLabel} overlay hidden (draft preserved)`, 'info');
    await refreshAll();
  } catch (e: any) {
    showToast(`Failed to hide overlay: ${e?.message || e}`, 'error');
  }
});

$('btn-ov-reset')?.addEventListener('click', () => {
  $('ov-title').value = '';
  $('ov-body').value = '';
  saveCurrentOverlayDraft();
  syncVisualStage();
  showToast('Overlay draft cleared', 'info');
});

$('pip-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await rpc.setPip({
    enabled: $('pip-enabled').checked,
    url: $('pip-url').value,
    position: $('pip-position').value || 'custom',
    width: Number($('pip-w').value) || 960,
    height: Number($('pip-h-in').value) || 540,
    x: Number($('pip-x').value) || 0,
    y: Number($('pip-y').value) || 0,
    opacity: (Number($('pip-opacity').value) || 100) / 100,
  });
  showToast('PiP layout applied');
  await refreshAll();
});

// Audio deck wiring
$('aud-prev').addEventListener('click', async () => { await rpc.controlAudio({ action: 'prev' }); await refreshAll(); });
$('aud-toggle').addEventListener('click', async () => { await rpc.controlAudio({ action: 'toggle' }); await refreshAll(); });
$('aud-next').addEventListener('click', async () => { await rpc.controlAudio({ action: 'next' }); await refreshAll(); });
$('aud-shuffle').addEventListener('click', async () => {
  await rpc.controlAudio({ action: 'toggle_shuffle' });
  showToast('Reshuffled next track');
  await refreshAll();
});
$('aud-mute').addEventListener('click', async () => {
  const curVol = latestStatus?.audio?.volume ?? 0.85;
  if (curVol > 0.01) {
    savedVolumeBeforeMute = curVol;
    await rpc.controlAudio({ action: 'set_volume', volume: 0 });
  } else {
    await rpc.controlAudio({ action: 'set_volume', volume: savedVolumeBeforeMute || 0.85 });
  }
  await refreshAll();
});
$('aud-vol').addEventListener('input', (ev) => {
  $('aud-vol-lbl').textContent = fmtVolumeReadout(Number((ev.target as any).value));
});
$('aud-vol').addEventListener('change', async (ev) => {
  const pct = Number((ev.target as any).value);
  $('aud-vol-lbl').textContent = fmtVolumeReadout(pct);
  await rpc.controlAudio({ action: 'set_volume', volume: pct / 100 });
  await refreshAll();
});
$('aud-fade').addEventListener('change', async (ev) => {
  await rpc.controlAudio({ action: 'noop', crossfade_ms: Number((ev.target as any).value) });
  showToast(`Crossfade set to ${(Number((ev.target as any).value) / 1000).toFixed(1)}s`);
  await refreshAll();
});

function renderRotatingTitles() {
  const ul = $('rot-titles-list');
  if (!ul) return;
  if ($('stab-rules-count')) {
    const on = !!$('rot-enabled')?.checked && editableRotatingTitles.length > 0;
    $('stab-rules-count').textContent = on ? String(editableRotatingTitles.length) : 'OFF';
    $('stab-rules-count').classList.toggle('is-on', on);
  }
  ul.replaceChildren();
  if (!editableRotatingTitles.length) {
    const li = document.createElement('li');
    li.className = 'entity-empty';
    li.innerHTML = `
      <div class="entity-empty-title">No rotating titles yet</div>
      <div class="entity-empty-sub">Add 2 or more titles above to cycle through them automatically.</div>
    `;
    ul.appendChild(li);
    return;
  }
  editableRotatingTitles.forEach((title, idx) => {
    const li = document.createElement('li');
    li.className = 'entity-row';
    li.innerHTML = `
      <div class="entity-row-main">
        <div class="entity-info">
          <div class="entity-title-line">
            <span class="rot-index mono">#${idx + 1}</span>
            <span class="entity-name">${escapeHtml(title)}</span>
          </div>
        </div>
        <div class="entity-actions">
          <button type="button" class="btn btn-danger btn-sm" data-del-rot="${idx}">Remove</button>
        </div>
      </div>
    `;
    li.querySelector('[data-del-rot]').addEventListener('click', () => {
      editableRotatingTitles.splice(idx, 1);
      renderRotatingTitles();
      if ($('rules-dirty-note')) $('rules-dirty-note').textContent = 'Unsaved changes. Click Save Rotation.';
    });
    ul.appendChild(li);
  });
}

function addRotatingTitleFromInput() {
  const inp = $('rot-new-title');
  const title = (inp?.value || '').trim();
  if (!title) return showToast('Enter a title to add', 'warn');
  editableRotatingTitles.push(title);
  inp.value = '';
  if ($('rot-enabled') && editableRotatingTitles.length >= 2) {
    $('rot-enabled').checked = true;
  }
  renderRotatingTitles();
  if ($('rules-dirty-note')) $('rules-dirty-note').textContent = 'Unsaved changes. Click Save Rotation.';
}

$('btn-add-rot-title').addEventListener('click', addRotatingTitleFromInput);
$('rot-new-title').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    addRotatingTitleFromInput();
  }
});
$('rot-enabled').addEventListener('change', () => {
  renderRotatingTitles();
  if ($('rules-dirty-note')) $('rules-dirty-note').textContent = 'Unsaved changes. Click Save Rotation.';
});

function syncPublishingEnabledUI() {
  const enabled = $('sch-enabled').checked;
  const ctrl = $('sch-controls') as HTMLElement;
  ctrl.classList.toggle('is-disabled-block', !enabled);
  (ctrl as any).inert = !enabled;
  $('btn-pub-digest').disabled = !enabled;
  $('btn-pub-digest').title = enabled ? 'Publish daily recap now' : 'Enable daily recap publishing first';
}

$('sch-enabled').addEventListener('change', syncPublishingEnabledUI);

function syncTimelapseScheduleUI() {
  const enabled = !!$('tl-enabled')?.checked;
  const ctrl = $('tl-sched-controls') as HTMLElement | null;
  if (ctrl) {
    ctrl.classList.toggle('is-disabled-block', !enabled);
    (ctrl as any).inert = !enabled;
  }
}

if ($('tl-enabled')) {
  $('tl-enabled').addEventListener('change', syncTimelapseScheduleUI);
}

function renderTimelapseStatus(tl: any) {
  const pill = $('tl-state-pill');
  const box = $('tl-status-box');
  if (!pill || !box) return;
  const state = String(tl?.state || 'idle').toLowerCase();
  const pct = Number(tl?.progress_pct || 0);
  const busy = state === 'rendering' || state === 'uploading';
  const fileName = String(tl?.last_file_name || '');
  const sizeBytes = Number(tl?.last_file_size_bytes || 0);
  const renderedAt = Number(tl?.last_rendered_at || 0);
  const ytUrl = String(tl?.last_youtube_url || '');
  const errMsg = String(tl?.last_error || '');
  const statusMsg = String(tl?.status_message || '');

  pill.className = 'key-badge';
  if (state === 'ready') {
    pill.classList.add('is-set');
    pill.textContent = ytUrl ? 'UPLOADED' : 'READY';
  } else if (busy) {
    pill.classList.add('is-missing');
    pill.textContent = `${state.toUpperCase()} ${pct}%`;
  } else if (state === 'error') {
    pill.classList.add('is-error');
    pill.textContent = 'FAILED';
  } else {
    pill.textContent = 'IDLE';
  }

  if ($('btn-upload-dry')) $('btn-upload-dry').disabled = busy;
  if ($('btn-upload-live')) $('btn-upload-live').disabled = busy;

  const hasContent = busy || !!statusMsg || !!fileName || !!errMsg;
  box.hidden = !hasContent;
  if (!hasContent) return;

  $('tl-status-msg').textContent = statusMsg || (fileName ? `Latest render: ${fileName}` : '');
  $('tl-progress-pct').textContent = busy ? `${pct}%` : '';

  const track = $('tl-progress-track');
  const fill = $('tl-progress-fill');
  track.hidden = !busy;
  if (busy) {
    fill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  }

  const artRow = $('tl-artifact-row');
  if (fileName && !busy) {
    artRow.hidden = false;
    const mb = sizeBytes > 0 ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB` : '';
    const when = renderedAt > 0 ? new Date(renderedAt * 1000).toLocaleString() : '';
    const dur = Number(tl?.last_duration_sec || 0);
    const hrs = Number(tl?.last_hours || 24);
    $('tl-artifact-meta').textContent = [fileName, mb, `${hrs}h / ${dur}s`, when].filter(Boolean).join(' · ');
    const dlUrl = `/api/timelapse/${encodeURIComponent(fileName)}`;
    $('tl-download-link').setAttribute('href', dlUrl);
    $('tl-download-link').setAttribute('download', fileName);
    $('tl-preview-link').setAttribute('href', `${dlUrl}?inline=1`);
    const ytLink = $('tl-youtube-link');
    if (ytUrl) {
      ytLink.hidden = false;
      ytLink.setAttribute('href', ytUrl);
    } else {
      ytLink.hidden = true;
    }
  } else {
    artRow.hidden = true;
  }

  const errEl = $('tl-error-msg');
  if (errMsg && !busy) {
    errEl.hidden = false;
    errEl.textContent = errMsg;
  } else {
    errEl.hidden = true;
  }
}

// Metadata, Keys & Daily Publishing wiring
async function saveMetadataAndRules() {
  const splitTags = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);
  await rpc.updateMetadata({
    youtube_title: $('meta-yt-title').value,
    youtube_description: $('meta-yt-desc').value,
    youtube_tags: splitTags($('meta-yt-tags').value),
    twitch_title: $('meta-tw-title').value,
    twitch_category: $('meta-tw-cat').value,
    twitch_tags: splitTags($('meta-tw-tags').value),
    auto_like_youtube: $('meta-autolike').checked,
    title_rotation_enabled: !!$('rot-enabled')?.checked,
    title_rotation_minutes: Math.max(5, Number($('rot-minutes')?.value) || 60),
    rotating_titles: editableRotatingTitles,
  });
  if ($('rules-dirty-note')) $('rules-dirty-note').textContent = 'Saved and synced to connected platforms.';
  showToast('Titles and rotation saved', 'success');
  await refreshAll();
}

$('meta-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await saveMetadataAndRules();
});

$('btn-save-rules').addEventListener('click', async () => {
  await saveMetadataAndRules();
});

// OAuth Connect, App Setup, Auto-Discovery & Disconnect handlers
document.querySelectorAll<HTMLElement>('[data-copy-target]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = $(btn.dataset.copyTarget || '');
    if (!target || !target.textContent) return;
    try {
      await navigator.clipboard.writeText(target.textContent);
      showToast('Copied redirect URI to clipboard', 'success');
    } catch {
      showToast('Copy failed; select and copy manually', 'warn');
    }
  });
});

$('btn-yt-oauth').addEventListener('click', () => {
  if (!latestStatus?.keys?.youtube_client_configured) {
    if ($('yt-oauth-setup')) $('yt-oauth-setup').open = true;
    showToast('Enter your Google OAuth Client ID and Secret below first (or set YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET)', 'warn');
    return;
  }
  window.location.href = '/api/oauth/youtube/start';
});

$('btn-yt-discover').addEventListener('click', async () => {
  try {
    const res = await rpc.discoverChannel('youtube');
    showToast(res.message || 'Channel lookup finished', res.ok ? 'success' : 'error');
    await refreshAll();
  } catch (e: any) {
    showToast(`Error: ${e.message}`, 'error');
  }
});

$('btn-yt-disconnect').addEventListener('click', async () => {
  const ok = await confirmAction(
    'Disconnect YouTube account?',
    'YouTube broadcast automation, chat sync, and OAuth stream-key discovery will stop until you reconnect.',
    'Disconnect YouTube',
    true,
  );
  if (!ok) return;
  try {
    await rpc.disconnectAccount('youtube');
    showToast('Disconnected YouTube account', 'info');
    await refreshAll();
  } catch (e: any) {
    showToast(`Error: ${e.message}`, 'error');
  }
});

$('yt-app-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload: Record<string, string> = {};
  if ($('k-yt-cid').value.trim()) payload.youtube_client_id = $('k-yt-cid').value.trim();
  if ($('k-yt-csec').value.trim()) payload.youtube_client_secret = $('k-yt-csec').value.trim();
  if (!Object.keys(payload).length) {
    showToast('Enter a Client ID or Client Secret to save', 'warn');
    return;
  }
  await rpc.updateStreamKeys(payload);
  $('k-yt-cid').value = '';
  $('k-yt-csec').value = '';
  if ($('yt-oauth-setup')) $('yt-oauth-setup').open = false;
  showToast('Google OAuth app credentials saved. Click Connect with Google to authorize.', 'success');
  await refreshAll();
});

$('yt-manual-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const tok = $('k-yto').value.trim();
  if (!tok) {
    showToast('Paste a YouTube OAuth token first', 'warn');
    return;
  }
  const summary = await rpc.updateStreamKeys({ youtube_oauth_token: tok });
  $('k-yto').value = '';
  const chNote = summary.youtube_channel_title || summary.youtube_channel_id;
  showToast(
    chNote ? `YouTube token saved · discovered ${chNote}` : 'YouTube token saved (write-only)',
    'success',
  );
  await refreshAll();
});

$('btn-tw-oauth').addEventListener('click', () => {
  if (!latestStatus?.keys?.twitch_client_configured) {
    if ($('tw-oauth-setup')) $('tw-oauth-setup').open = true;
    showToast('Enter your Twitch Client ID and Client Secret below first (or set TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET)', 'warn');
    return;
  }
  window.location.href = '/api/oauth/twitch/start';
});

$('btn-tw-discover').addEventListener('click', async () => {
  try {
    const res = await rpc.discoverChannel('twitch');
    showToast(res.message || 'Channel lookup finished', res.ok ? 'success' : 'error');
    await refreshAll();
  } catch (e: any) {
    showToast(`Error: ${e.message}`, 'error');
  }
});

$('btn-tw-disconnect').addEventListener('click', async () => {
  const ok = await confirmAction(
    'Disconnect Twitch account?',
    'Twitch IRC chat, title sync, and announcements will stop until you reconnect.',
    'Disconnect Twitch',
    true,
  );
  if (!ok) return;
  try {
    await rpc.disconnectAccount('twitch');
    showToast('Disconnected Twitch account', 'info');
    await refreshAll();
  } catch (e: any) {
    showToast(`Error: ${e.message}`, 'error');
  }
});

$('tw-app-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload: Record<string, string> = {};
  if ($('k-tw-cid').value.trim()) payload.twitch_client_id = $('k-tw-cid').value.trim();
  if ($('k-tw-csec').value.trim()) payload.twitch_client_secret = $('k-tw-csec').value.trim();
  if (!Object.keys(payload).length) {
    showToast('Enter a Twitch Client ID or Client Secret to save', 'warn');
    return;
  }
  await rpc.updateStreamKeys(payload);
  $('k-tw-cid').value = '';
  $('k-tw-csec').value = '';
  if ($('tw-oauth-setup')) $('tw-oauth-setup').open = false;
  showToast('Twitch OAuth app credentials saved. Click Connect with Twitch to authorize.', 'success');
  await refreshAll();
});

$('tw-manual-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload: Record<string, string> = {};
  if ($('k-two').value.trim()) payload.twitch_oauth_token = $('k-two').value.trim();
  if ($('k-tw-chan').value.trim()) payload.twitch_channel = $('k-tw-chan').value.trim();
  if (!Object.keys(payload).length) {
    showToast('Enter a Twitch token or channel name first', 'warn');
    return;
  }
  const summary = await rpc.updateStreamKeys(payload);
  $('k-two').value = '';
  showToast(
    summary.twitch_channel ? `Twitch credentials saved (${summary.twitch_channel})` : 'Twitch credentials saved',
    'success',
  );
  await refreshAll();
});

function displayDigestResponse(res) {
  const post = res.post || res;
  lastDraftPost = post;
  const outEl = $('digest-outcome');
  if (post.worth_publishing === false) {
    const reason = post.skip_reason || 'No noteworthy events met publishing criteria.';
    $('digest-preview').textContent = `No post generated.\n\nReason: ${reason}`;
    outEl.hidden = false;
    outEl.textContent = `Blocked from auto-publishing: ${reason}`;
    return;
  }
  $('digest-preview').textContent = post.youtube_post
    ? `${post.youtube_post}\n\n---\nTWITCH:\n${post.twitch_post}`
    : JSON.stringify(res, null, 2);
  if (res.outcome) {
    outEl.hidden = false;
    outEl.textContent = `YouTube: ${res.outcome.youtube}\nTwitch: ${res.outcome.twitch}\nWebhook: ${res.outcome.webhook}`;
  } else {
    outEl.hidden = true;
  }
}

$('btn-gen-digest').addEventListener('click', async () => {
  const res = await rpc.generateDailyPost(true, false);
  displayDigestResponse(res);
  showToast('Draft recap generated');
});

$('btn-pub-digest').addEventListener('click', async () => {
  const ok = await confirmAction(
    'Publish daily recap now?',
    'This sends today\'s recap live to all enabled destinations (YouTube, Twitch, and webhook).',
    'Publish Live',
    false,
  );
  if (!ok) return;
  try {
    const res = await rpc.generateDailyPost(false, true);
    displayDigestResponse(res);
    showToast(res.outcome?.published_any ? 'Daily recap published' : 'Publish attempted (check status banner)', res.outcome?.published_any ? 'success' : 'warn');
    await refreshAll();
  } catch (e: any) {
    showToast(`Publish failed: ${e?.message || e}`, 'error');
  }
});

$('btn-copy-yt').addEventListener('click', async () => {
  if (!lastDraftPost?.youtube_post) return showToast('Generate a draft first');
  await navigator.clipboard.writeText(lastDraftPost.youtube_post);
  showToast('Copied YouTube post');
});

$('btn-copy-tw').addEventListener('click', async () => {
  if (!lastDraftPost?.twitch_post) return showToast('Generate a draft first');
  await navigator.clipboard.writeText(lastDraftPost.twitch_post);
  showToast('Copied Twitch post');
});

$('schedule-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await rpc.updateDailySchedule({
    publishing_enabled: $('sch-enabled').checked,
    auto_publish: $('sch-auto').checked,
    publish_hour_utc: Number($('sch-hour').value) || 23,
    publish_youtube: $('sch-yt').checked,
    publish_twitch: $('sch-tw').checked,
    webhook_url: $('sch-webhook').value,
  });
  syncPublishingEnabledUI();
  showToast('Daily publishing settings saved');
  await refreshAll();
});

$('timelapse-schedule-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await rpc.updateTimelapseSchedule({
    enabled: $('tl-enabled').checked,
    hour_utc: Number($('tl-hour').value) || 0,
    auto_upload: $('tl-auto-upload').checked,
    privacy: $('tl-privacy').value || 'unlisted',
    hours: Number($('tl-hours').value) || 24,
    duration_sec: Number($('tl-dur').value) || 45,
  });
  syncTimelapseScheduleUI();
  showToast('Timelapse schedule saved');
  await refreshAll();
});

async function savePollSettings(toastLabel: string) {
  await rpc.updatePollConfig({
    enabled: !!$('poll-enabled')?.checked,
    interval_minutes: Number($('poll-interval')?.value) || 30,
    duration_seconds: Math.max(30, (Number($('poll-duration')?.value) || 5) * 60),
    reveal_seconds: 30,
    post_youtube: !!$('poll-yt')?.checked,
    post_twitch: !!$('poll-tw')?.checked,
  });
  showToast(toastLabel);
  await refreshAll();
}

$('poll-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await savePollSettings('Poll settings saved');
});

$('poll-enabled')?.addEventListener('change', async () => {
  const on = !!$('poll-enabled')?.checked;
  await savePollSettings(on ? 'Periodic stream polls enabled' : 'Periodic stream polls paused');
});

$('btn-poll-start')?.addEventListener('click', async () => {
  await rpc.controlPoll('start_now');
  showToast('Started new stream poll');
  await refreshAll();
});

$('btn-poll-reveal')?.addEventListener('click', async () => {
  await rpc.controlPoll('reveal_now');
  showToast('Closed poll and revealing answer');
  await refreshAll();
});

$('btn-poll-cancel')?.addEventListener('click', async () => {
  await rpc.controlPoll('cancel');
  showToast('Cancelled active poll');
  await refreshAll();
});

$('ntfy-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const tok = ($('ntfy-token')?.value || '').trim();
  const saved = await rpc.updateChatNotifyConfig({
    enabled: !!$('ntfy-enabled')?.checked,
    ntfy_url: ($('ntfy-url')?.value || '').trim(),
    notify_youtube: !!$('ntfy-yt')?.checked,
    notify_twitch: !!$('ntfy-tw')?.checked,
    notify_stream_errors: !!$('ntfy-errors')?.checked,
    ignore_commands: !!$('ntfy-skip-cmds')?.checked,
    cooldown_seconds: Math.max(0, Number($('ntfy-cooldown')?.value ?? 10)),
    access_token: tok || undefined,
  });
  if ($('ntfy-url')) $('ntfy-url').value = saved.ntfy_url || '';
  if ($('ntfy-token')) $('ntfy-token').value = '';
  showToast(saved.enabled ? 'Phone alerts saved and enabled' : 'Phone alert settings saved', 'success');
  await refreshAll();
});

$('btn-ntfy-test')?.addEventListener('click', async () => {
  try {
    const res = await rpc.testChatNotify();
    showToast(res.message || (res.ok ? 'Test notification sent' : 'Notification failed'), res.ok ? 'success' : 'error');
  } catch (e: any) {
    showToast(`Test notification failed: ${e?.message || e}`, 'error');
  }
});

// --- On-Air Studio (WebRTC camera/OBS/screen + PCM mic with music ducking) ---
let activeGuestLayout = 'camera_pip';
let guestConfigPushTimer: number | null = null;

function applyGuestConfigToForm(gcfg: any) {
  if (!gcfg) return;
  activeGuestLayout = gcfg.layout || 'camera_pip';
  document.querySelectorAll('#onair-layout-group [data-guest-layout]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-guest-layout') === activeGuestLayout);
  });
  if ($('onair-corner')) $('onair-corner').value = gcfg.pip_corner || 'bottom_right';
  if ($('onair-label')) $('onair-label').value = gcfg.label ?? 'Kevin';
  if ($('onair-scale')) {
    const pct = Math.max(16, Math.min(48, Number(gcfg.pip_scale_pct ?? 28)));
    $('onair-scale').value = String(pct);
    if ($('onair-scale-lbl')) $('onair-scale-lbl').textContent = `${pct}%`;
  }
  if ($('onair-duck')) {
    const db = Math.max(-36, Math.min(0, Math.round(Number(gcfg.duck_db ?? -14))));
    $('onair-duck').value = String(db);
    if ($('onair-duck-lbl')) $('onair-duck-lbl').textContent = `${db} dB`;
  }
  if ($('onair-gain')) {
    const gainPct = Math.max(0, Math.min(200, Math.round(Number(gcfg.mic_gain ?? 1.0) * 100)));
    $('onair-gain').value = String(gainPct);
    if ($('onair-gain-lbl')) $('onair-gain-lbl').textContent = `${gainPct}%`;
  }
  if ($('onair-delay')) {
    const ms = Math.max(0, Math.min(600, Number(gcfg.audio_delay_ms ?? 150)));
    $('onair-delay').value = String(ms);
    if ($('onair-delay-lbl')) $('onair-delay-lbl').textContent = `${ms} ms`;
  }
  if ($('onair-mirror')) $('onair-mirror').checked = !!gcfg.mirror;
  if ($('onair-hud-full')) $('onair-hud-full').checked = gcfg.show_hud_on_full !== false;
  const pv = $('onair-preview-video') as HTMLVideoElement | null;
  if (pv) pv.style.transform = $('onair-mirror')?.checked ? 'scaleX(-1)' : '';
}

function readGuestConfigFromForm() {
  return {
    layout: activeGuestLayout,
    pip_corner: $('onair-corner')?.value || 'bottom_right',
    pip_scale_pct: Number($('onair-scale')?.value ?? 28),
    label: ($('onair-label')?.value || '').trim(),
    mirror: !!$('onair-mirror')?.checked,
    duck_db: Number($('onair-duck')?.value ?? -14),
    mic_gain: Number($('onair-gain')?.value ?? 100) / 100,
    audio_delay_ms: Number($('onair-delay')?.value ?? 150),
    audio_muted: guestStudio.getState().muted,
    show_hud_on_full: $('onair-hud-full')?.checked !== false,
  };
}

function scheduleGuestConfigPush(immediate = false) {
  if (guestConfigPushTimer !== null) {
    window.clearTimeout(guestConfigPushTimer);
    guestConfigPushTimer = null;
  }
  const push = () => {
    void rpc.setGuestFeedConfig(readGuestConfigFromForm()).catch((e) => {
      showToast(`Failed to update On-Air layout: ${e?.message || e}`, 'error');
    });
  };
  if (immediate) {
    push();
  } else {
    guestConfigPushTimer = window.setTimeout(push, 120);
  }
}

const MIC_ON_ICON = '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>';
const MIC_OFF_ICON = '<line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" y1="19" x2="12" y2="22"/>';

function renderGuestStudioState(st: GuestStudioRuntimeState) {
  const badge = $('onair-badge');
  if (badge) {
    if (st.onAir) {
      badge.textContent = 'ON AIR';
      badge.className = 'badge is-danger';
    } else if (st.previewing) {
      badge.textContent = 'Preview';
      badge.className = 'badge is-live';
    } else {
      badge.textContent = 'Off Air';
      badge.className = 'badge is-neutral';
    }
  }
  if ($('onair-preview-placeholder')) $('onair-preview-placeholder').hidden = st.videoActive;
  if ($('onair-live-tag')) $('onair-live-tag').hidden = !st.onAir;
  if ($('onair-status-text')) $('onair-status-text').textContent = st.statusText;
  if ($('btn-onair-go')) $('btn-onair-go').hidden = st.onAir;
  if ($('btn-onair-stop')) $('btn-onair-stop').hidden = !st.onAir;
  if ($('btn-onair-preview-lbl')) {
    $('btn-onair-preview-lbl').textContent = st.previewing ? 'Stop Preview' : 'Start Preview';
  }
  if ($('btn-onair-screen-lbl')) {
    $('btn-onair-screen-lbl').textContent = st.screenSharing ? 'Switch to Camera' : 'Share Screen';
  }
  const muteBtn = $('btn-onair-mute') as HTMLButtonElement | null;
  if (muteBtn) {
    muteBtn.disabled = !st.previewing && !st.onAir;
  }
  if ($('btn-onair-mute-lbl')) {
    $('btn-onair-mute-lbl').textContent = st.muted ? 'Unmute Mic' : 'Mute Mic';
  }

  // Viewport-fixed floating On-Air dock (always visible whenever sending/previewing audio or video)
  const dock = $('floating-onair-dock');
  const activeFeed = st.onAir || st.previewing;
  if (dock) {
    dock.hidden = !activeFeed;
    dock.classList.toggle('is-onair', st.onAir);
    dock.classList.toggle('is-preview', !st.onAir && st.previewing);
    document.body.classList.toggle('has-floating-onair', activeFeed);
  }
  if ($('floating-onair-av-fallback')) {
    $('floating-onair-av-fallback').hidden = st.videoActive;
  }
  const flVid = $('floating-onair-video') as HTMLVideoElement | null;
  if (flVid) {
    flVid.hidden = !st.videoActive;
    flVid.style.transform = $('onair-mirror')?.checked ? 'scaleX(-1)' : '';
  }
  if ($('floating-onair-pill')) {
    $('floating-onair-pill').textContent = st.onAir ? 'ON AIR' : 'PREVIEW';
  }
  if ($('floating-onair-meta')) {
    const lay = guestLayoutLabel(activeGuestLayout);
    $('floating-onair-meta').textContent = st.onAir
      ? `${lay} · ${st.peerCount}v`
      : lay;
  }
  const flMute = $('btn-floating-mute') as HTMLButtonElement | null;
  if (flMute) {
    flMute.classList.toggle('is-muted', st.muted);
    flMute.setAttribute('aria-label', st.muted ? 'Unmute microphone' : 'Mute microphone');
    flMute.title = st.muted ? 'Unmute microphone' : 'Mute microphone';
  }
  if ($('floating-mute-icon')) {
    $('floating-mute-icon').innerHTML = st.muted ? MIC_OFF_ICON : MIC_ON_ICON;
  }
  const flStop = $('btn-floating-stop') as HTMLButtonElement | null;
  if (flStop) {
    flStop.setAttribute('aria-label', st.onAir ? 'End On Air' : 'Stop Preview');
    flStop.title = st.onAir ? 'End On Air' : 'Stop Preview';
  }

  // Keep stage viewport preview and pipeline node badge synchronized
  syncVisualStage();
  if (latestStatus) {
    renderPipelineAndDetails(latestStatus);
  }
}

const guestStudio = new GuestStudioPublisher({
  onStateChange: renderGuestStudioState,
  onLevelChange: (pct) => {
    const fill = $('onair-vu-fill');
    if (fill) fill.style.width = `${pct}%`;
    const flFill = $('floating-onair-vu');
    if (flFill) flFill.style.width = `${pct}%`;
  },
  onError: (msg) => showToast(msg, 'error'),
});

guestStudio.attachPreviewElement($('onair-preview-video') as HTMLVideoElement | null);
guestStudio.attachPreviewElement($('pv-guest-pip-video') as HTMLVideoElement | null);
guestStudio.attachPreviewElement($('pv-guest-full-video') as HTMLVideoElement | null);
guestStudio.attachPreviewElement($('floating-onair-video') as HTMLVideoElement | null);

async function populateGuestDevices() {
  try {
    const { cameras, mics } = await guestStudio.listDevices();
    const camSel = $('onair-cam-select') as HTMLSelectElement | null;
    const micSel = $('onair-mic-select') as HTMLSelectElement | null;
    if (camSel) {
      const prev = camSel.value;
      camSel.replaceChildren();
      const def = document.createElement('option');
      def.value = '';
      def.textContent = cameras.length ? 'Default camera' : 'Grant camera access to list devices';
      camSel.appendChild(def);
      cameras.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Camera ${idx + 1}`;
        camSel.appendChild(opt);
      });
      if (prev) camSel.value = prev;
    }
    if (micSel) {
      const prev = micSel.value;
      micSel.replaceChildren();
      const def = document.createElement('option');
      def.value = '';
      def.textContent = mics.length ? 'Default microphone' : 'Grant mic access to list devices';
      micSel.appendChild(def);
      mics.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Microphone ${idx + 1}`;
        micSel.appendChild(opt);
      });
      if (prev) micSel.value = prev;
    }
  } catch {
    // ignore before permission grant
  }
}

void populateGuestDevices();

$('btn-onair-refresh-devs')?.addEventListener('click', () => {
  void populateGuestDevices();
});

$('btn-onair-preview')?.addEventListener('click', async () => {
  if (guestStudio.getState().previewing) {
    guestStudio.stopPreview();
    return;
  }
  try {
    await guestStudio.startPreview({
      videoDeviceId: $('onair-cam-select')?.value || undefined,
      audioDeviceId: $('onair-mic-select')?.value || undefined,
      screenShare: false,
    });
    await populateGuestDevices();
  } catch (e: any) {
    showToast(`Preview failed: ${e?.message || e}`, 'error');
  }
});

$('btn-onair-screen')?.addEventListener('click', async () => {
  const currentlySharing = guestStudio.getState().screenSharing;
  try {
    await guestStudio.startPreview({
      videoDeviceId: $('onair-cam-select')?.value || undefined,
      audioDeviceId: $('onair-mic-select')?.value || undefined,
      screenShare: !currentlySharing,
    });
    await populateGuestDevices();
  } catch (e: any) {
    showToast(`Screen share failed: ${e?.message || e}`, 'error');
  }
});

$('onair-cam-select')?.addEventListener('change', async () => {
  if (!guestStudio.getState().previewing) return;
  try {
    await guestStudio.startPreview({
      videoDeviceId: $('onair-cam-select')?.value || undefined,
      audioDeviceId: $('onair-mic-select')?.value || undefined,
      screenShare: false,
    });
  } catch (e: any) {
    showToast(`Camera switch failed: ${e?.message || e}`, 'error');
  }
});

$('onair-mic-select')?.addEventListener('change', async () => {
  if (!guestStudio.getState().previewing) return;
  try {
    await guestStudio.startPreview({
      videoDeviceId: $('onair-cam-select')?.value || undefined,
      audioDeviceId: $('onair-mic-select')?.value || undefined,
      screenShare: guestStudio.getState().screenSharing,
    });
  } catch (e: any) {
    showToast(`Microphone switch failed: ${e?.message || e}`, 'error');
  }
});

$('btn-onair-go')?.addEventListener('click', async () => {
  try {
    if (activeGuestLayout === 'map_only') {
      activeGuestLayout = 'camera_pip';
      document.querySelectorAll('#onair-layout-group [data-guest-layout]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-guest-layout') === activeGuestLayout);
      });
    }
    await rpc.setGuestFeedConfig(readGuestConfigFromForm());
    await guestStudio.goOnAir({
      videoDeviceId: $('onair-cam-select')?.value || undefined,
      audioDeviceId: $('onair-mic-select')?.value || undefined,
      screenShare: guestStudio.getState().screenSharing,
    });
    await populateGuestDevices();
    showToast('You are now ON AIR', 'success');
  } catch (e: any) {
    showToast(`Could not go On Air: ${e?.message || e}`, 'error');
  }
});

const handleEndOnAir = () => {
  if (guestStudio.getState().onAir) {
    guestStudio.stopOnAir();
    showToast('On-Air broadcast ended', 'info');
  } else {
    guestStudio.stopPreview();
    showToast('Preview stopped', 'info');
  }
};
$('btn-onair-stop')?.addEventListener('click', handleEndOnAir);
$('btn-floating-stop')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  handleEndOnAir();
});

const handleToggleMute = () => {
  const next = !guestStudio.getState().muted;
  guestStudio.setMuted(next);
  scheduleGuestConfigPush(true);
};
$('btn-onair-mute')?.addEventListener('click', handleToggleMute);
$('btn-floating-mute')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  handleToggleMute();
});

$('floating-onair-open')?.addEventListener('click', () => {
  openLiveControlSection('onair');
});
$('floating-onair-open')?.addEventListener('keydown', (ev: KeyboardEvent) => {
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    openLiveControlSection('onair');
  }
});

document.querySelectorAll('#onair-layout-group [data-guest-layout]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeGuestLayout = btn.getAttribute('data-guest-layout') || 'camera_pip';
    document.querySelectorAll('#onair-layout-group [data-guest-layout]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-guest-layout') === activeGuestLayout);
    });
    syncVisualStage();
    scheduleGuestConfigPush(true);
  });
});

$('onair-corner')?.addEventListener('change', () => {
  syncVisualStage();
  scheduleGuestConfigPush(true);
});
$('onair-label')?.addEventListener('input', () => {
  syncVisualStage();
  scheduleGuestConfigPush(false);
});
$('onair-mirror')?.addEventListener('change', () => {
  const mirror = $('onair-mirror')?.checked ? 'scaleX(-1)' : '';
  ['onair-preview-video', 'pv-guest-pip-video', 'pv-guest-full-video', 'floating-onair-video'].forEach((id) => {
    const pv = $(id) as HTMLVideoElement | null;
    if (pv) pv.style.transform = mirror;
  });
  syncVisualStage();
  scheduleGuestConfigPush(true);
});
$('onair-hud-full')?.addEventListener('change', () => {
  syncVisualStage();
  scheduleGuestConfigPush(true);
});
$('onair-scale')?.addEventListener('input', () => {
  if ($('onair-scale-lbl')) $('onair-scale-lbl').textContent = `${$('onair-scale').value}%`;
  syncVisualStage();
  scheduleGuestConfigPush(false);
});
$('onair-duck')?.addEventListener('input', () => {
  if ($('onair-duck-lbl')) $('onair-duck-lbl').textContent = `${$('onair-duck').value} dB`;
  scheduleGuestConfigPush(false);
});
$('onair-gain')?.addEventListener('input', () => {
  if ($('onair-gain-lbl')) $('onair-gain-lbl').textContent = `${$('onair-gain').value}%`;
  syncVisualStage();
  scheduleGuestConfigPush(false);
});
$('onair-delay')?.addEventListener('input', () => {
  if ($('onair-delay-lbl')) $('onair-delay-lbl').textContent = `${$('onair-delay').value} ms`;
  scheduleGuestConfigPush(false);
});

$('btn-upload-dry').addEventListener('click', async () => {
  const hours = Number($('tl-hours')?.value) || 24;
  const dur = Number($('tl-dur')?.value) || 45;
  const res = await rpc.triggerDailyUpload(true, hours, dur, '');
  showToast(res.message || 'Test MP4 render started', res.ok ? 'info' : 'error');
  await refreshAll();
});

$('btn-upload-live').addEventListener('click', async () => {
  const hours = Number($('tl-hours')?.value) || 24;
  const dur = Number($('tl-dur')?.value) || 45;
  const privacy = $('tl-privacy')?.value || 'unlisted';
  const ok = await confirmAction(
    'Render and upload 24h timelapse?',
    `This renders a ${dur}s MP4 from the last ${hours}h and uploads it to YouTube as "${privacy}".`,
    'Render & Upload',
    false,
  );
  if (!ok) return;
  try {
    const res = await rpc.triggerDailyUpload(false, hours, dur, privacy);
    showToast(res.message || 'Heatmap video render & upload started', res.ok ? 'info' : 'error');
    await refreshAll();
  } catch (e: any) {
    showToast(`Upload failed: ${e?.message || e}`, 'error');
  }
});

// Chat & Log filters
document.querySelectorAll<HTMLElement>('#chat-filters .chip-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    chatPlatformFilter = btn.dataset.chatPlat || '';
    document.querySelectorAll('#chat-filters .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    syncActivityUrl(true);
    renderChat();
  });
});
$('chat-search').addEventListener('input', () => {
  syncActivityUrl(false);
  renderChat();
});

document.querySelectorAll<HTMLElement>('#log-filters .chip-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    logCategoryFilter = btn.dataset.logCat || '';
    document.querySelectorAll('#log-filters .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    syncActivityUrl(true);
    if (!dashboardStream.setLogCategory(logCategoryFilter)) {
      void refreshAll();
    }
  });
});
$('log-search').addEventListener('input', () => {
  syncActivityUrl(false);
  renderEvents();
});

async function handleReloadBrowser(btn: HTMLButtonElement) {
  const ok = await confirmAction(
    'Reload capture browser?',
    'This reloads the off-screen map renderer to pick up the latest viewer bundle. Active RTMP encoders stay up, though frames may pause briefly.',
    'Reload Browser',
    false,
  );
  if (!ok) return;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Reloading…';
  try {
    const res = await rpc.triggerBrowserSwitchover();
    showToast(res.message || 'Browser reload started', 'success');
    await refreshAll();
  } catch (e: any) {
    showToast(`Browser reload failed: ${e?.message || e}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

$('btn-reload-viewer-outdated')?.addEventListener('click', (ev) => {
  void handleReloadBrowser(ev.currentTarget as HTMLButtonElement);
});

// Delegated actions inside Selected Node Details panel + SVG edge resize observer
const detailPanel = $('node-detail-panel');
if (detailPanel) {
  detailPanel.addEventListener('click', async (ev) => {
    const openCtrlBtn = ev.target.closest('button[data-open-control-node]');
    if (openCtrlBtn) {
      openLiveControlSection();
      return;
    }

    const reloadBrowserBtn = ev.target.closest('button[data-reload-browser]') as HTMLButtonElement | null;
    if (reloadBrowserBtn) {
      await handleReloadBrowser(reloadBrowserBtn);
      return;
    }

    const actBtn = ev.target.closest('button[data-detail-act]');
    if (actBtn) {
      const action = actBtn.dataset.detailAct;
      const outId = actBtn.dataset.outId;
      const outName = actBtn.dataset.outName || outId;
      if (action === 'end-broadcast') {
        const confirmed = await confirmAction(
          `End live broadcast for "${outName}"?`,
          'This stops the encoder and marks the broadcast complete on YouTube. The next Start will create a new broadcast.',
          'End Broadcast',
          true,
        );
        if (!confirmed) return;
      } else if (action === 'stop' || action === 'restart') {
        const confirmed = await confirmAction(
          `${action === 'stop' ? 'Stop' : 'Restart'} "${outName}"?`,
          action === 'stop'
            ? 'This stops the RTMP encoder for this destination.'
            : 'This restarts the RTMP encoder. Viewers may see a brief reconnect.',
          action === 'stop' ? 'Stop Stream' : 'Restart Stream',
          action === 'stop',
        );
        if (!confirmed) return;
      }
      const allBtns = detailPanel.querySelectorAll('button[data-detail-act]');
      allBtns.forEach((b) => { b.disabled = true; });
      try {
        const res = await rpc.outputAction(outId, action);
        showToast(res.message || `${action} ${outName}`, res.ok === false ? 'error' : 'success');
        await refreshAll();
      } catch (e: any) {
        showToast(`Error: ${e.message}`, 'error');
        allBtns.forEach((b: any) => { b.disabled = false; });
      }
      return;
    }
    const embedBtn = ev.target.closest('button[data-toggle-detail-embed]');
    if (embedBtn) {
      const outId = embedBtn.dataset.toggleDetailEmbed;
      if (collapsedEmbedOutputIds.has(outId)) {
        collapsedEmbedOutputIds.delete(outId);
      } else {
        collapsedEmbedOutputIds.add(outId);
      }
      if (latestStatus) {
        renderPipelineAndDetails(latestStatus);
      }
      return;
    }
    const logBtn = ev.target.closest('button[data-toggle-detail-logs]');
    if (logBtn) {
      const outId = logBtn.dataset.toggleDetailLogs;
      if (expandedOutputLogIds.has(outId)) {
        expandedOutputLogIds.delete(outId);
      } else {
        expandedOutputLogIds.add(outId);
      }
      if (latestStatus) {
        renderPipelineAndDetails(latestStatus);
      }
    }
  });
}

const btnRestartStreamer = $('btn-restart-streamer');
if (btnRestartStreamer) {
  btnRestartStreamer.addEventListener('click', async () => {
    btnRestartStreamer.disabled = true;
    btnRestartStreamer.textContent = 'Restarting Streamer...';
    try {
      const res = await rpc.restartStreamer();
      showToast(res.message || 'Restarted livemap-streamer', res.ok === false ? 'error' : 'success');
      await refreshAll();
    } catch (e: any) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      btnRestartStreamer.disabled = false;
      btnRestartStreamer.textContent = 'Streamer Outdated · Restart';
    }
  });
}

const pipelineGraphEl = $('pipeline-graph');
if (pipelineGraphEl && typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => requestAnimationFrame(drawPipelineEdges)).observe(pipelineGraphEl);
}
window.addEventListener('resize', () => requestAnimationFrame(drawPipelineEdges));

// Global Operator Keyboard Shortcuts
document.addEventListener('keydown', (ev) => {
  const target = ev.target as HTMLElement | null;
  const inInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (ev.key === 'Escape') {
    const drawer = $('add-output-form');
    if (drawer && !drawer.hidden) {
      drawer.hidden = true;
      editingOutputId = null;
    }
    return;
  }
  if (inInput || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === '1') navigateTo('/', true);
  else if (ev.key === '2') navigateTo('/destinations', true);
  else if (ev.key === '3') navigateTo('/activity', true);
  else if (ev.key === 'c' && currentRoute === '/') openLiveControlSection();
  else if (ev.key === '/' && currentRoute === '/activity') {
    ev.preventDefault();
    const input = activeActivityTab === 'logs' ? $('log-search') : $('chat-search');
    input?.focus();
  } else if (ev.key === ' ' && currentRoute === '/' && selectedPipelineNode?.type === 'audio') {
    ev.preventDefault();
    $('aud-toggle')?.click();
  }
});

// Boot (honor ?tab=... and ?oauth=... / ?oauth_err=... callback params)
(() => {
  const qs = new URLSearchParams(window.location.search);
  const tab = qs.get('tab');
  const initialPath =
    (window.location.pathname === '/streams' || window.location.pathname === '/destinations') && tab && DESTINATIONS_TABS.has(tab)
      ? `/destinations/${tab}`
      : window.location.pathname;
  navigateTo(initialPath, false);
  const oauthOk = qs.get('oauth');
  const oauthErr = qs.get('oauth_err');
  const ch = qs.get('channel');
  if (oauthOk === 'youtube_ok') {
    showToast(ch ? `Connected YouTube: ${ch}` : 'Connected YouTube account via OAuth', 'success');
  } else if (oauthOk === 'twitch_ok') {
    showToast(ch ? `Connected Twitch: ${ch}` : 'Connected Twitch account via OAuth', 'success');
  } else if (oauthErr) {
    showToast(`OAuth error: ${oauthErr}`, 'error');
  }
  if (tab || oauthOk || oauthErr) {
    window.history.replaceState({}, '', window.location.pathname);
  }
})();
dashboardStream.start();
