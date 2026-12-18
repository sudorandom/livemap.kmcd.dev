import { initSoundtrackPlayer } from './player.js';

const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const LIVE_URL = `${CHANNEL_URL}/live`;
const POLL_INTERVAL_MS = 90_000;

const SCREENSHOTS = [
  {
    id: 'live-pulses',
    src: '/screenshots/live-pulses.jpg',
    title: 'Live BGP Pulses',
    caption: 'Real-time routing chatter, link flaps, and crimson route leaks over submarine cables.',
  },
  {
    id: 'internet-backbone',
    src: '/screenshots/internet-backbone.jpg',
    title: 'Internet Backbone & IXPs',
    caption: 'Regional public peering capacity, submarine cable interconnects, and major IXP hubs.',
  },
  {
    id: 'regional-volatility',
    src: '/screenshots/regional-volatility.jpg',
    title: 'Regional Volatility',
    caption: 'Country-level routing churn highlighting the most volatile regions and major networks.',
  },
  {
    id: 'rpki-security',
    src: '/screenshots/rpki-security.jpg',
    title: 'RPKI Route Security',
    caption: 'Global share of cryptographically signed IPv4 and IPv6 prefixes across each country.',
  },
];

const state = {
  channel: null,
  /** @type {{ kind: 'live' | 'screenshot' | 'offline', id?: string }} */
  activeView: { kind: 'offline' },
};

const els = {
  statusDot: document.getElementById('status-dot'),
  statusPill: document.getElementById('status-pill'),
  liveBanner: document.getElementById('live-alert-banner'),
  switchToLiveBtn: document.getElementById('switch-to-live-btn'),
  stageFrame: document.getElementById('stage-frame'),
  stageMedia: document.getElementById('stage-media'),
  stageModeTag: document.getElementById('stage-mode-tag'),
  stageCaption: document.getElementById('stage-caption'),
  stageBarActions: document.getElementById('stage-bar-actions'),
  screenshotsGrid: document.getElementById('screenshots-grid'),
};

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildEmbedUrl(videoId, { autoplay = true, mute = false } = {}) {
  const params = new URLSearchParams({
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
  });
  if (autoplay) params.set('autoplay', '1');
  if (mute) params.set('mute', '1');
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

function setStatusBadge(mode) {
  els.statusDot.className = `status-dot is-${mode}`;
  els.statusPill.className = `status-pill is-${mode}`;
  if (mode === 'live') {
    els.statusPill.textContent = 'LIVE NOW';
  } else if (mode === 'offline') {
    els.statusPill.textContent = 'OFFLINE';
  } else {
    els.statusPill.textContent = 'CHECKING';
  }
}

function renderStageBar({ tag, tagClass = '', caption, watchUrl, showReturnLive = false }) {
  els.stageBarActions.parentElement.hidden = false;
  els.stageModeTag.textContent = tag;
  els.stageModeTag.className = `mono-tag ${tagClass}`.trim();
  els.stageCaption.textContent = caption;

  els.stageBarActions.replaceChildren();
  if (showReturnLive) {
    const returnBtn = createEl('button', 'btn btn-live', 'Return to Live');
    returnBtn.type = 'button';
    returnBtn.addEventListener('click', () => {
      selectView({ kind: 'live' });
    });
    els.stageBarActions.appendChild(returnBtn);
  }

  const link = createEl('a', 'bar-link');
  link.href = watchUrl || LIVE_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.appendChild(document.createTextNode('Open in YouTube'));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-sm');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p1.setAttribute('d', 'M7 17L17 7');
  const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p2.setAttribute('d', 'M7 7h10v10');
  svg.append(p1, p2);
  link.appendChild(svg);
  els.stageBarActions.appendChild(link);
}

function renderStage() {
  const ch = state.channel;
  const view = state.activeView;
  els.stageMedia.classList.remove('has-overlay');
  els.stageMedia.replaceChildren();

  if (view.kind === 'live' && ch?.live && ch.liveVideo?.id) {
    const iframe = createEl('iframe', 'stage-iframe');
    iframe.src = buildEmbedUrl(ch.liveVideo.id, { autoplay: true, mute: true });
    iframe.title = ch.liveVideo.title || 'Live Global BGP Map Stream';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;
    els.stageMedia.appendChild(iframe);

    renderStageBar({
      tag: 'ON AIR',
      tagClass: 'is-live',
      caption: ch.liveVideo.title || 'Real-Time Global Internet Map [4K]',
      watchUrl: ch.liveVideo.url || LIVE_URL,
      showReturnLive: false,
    });
    return;
  }

  if (view.kind === 'screenshot') {
    const shot = SCREENSHOTS.find((s) => s.id === view.id) || SCREENSHOTS[0];
    const img = createEl('img', 'stage-poster');
    img.src = shot.src;
    img.alt = `${shot.title}: ${shot.caption}`;
    els.stageMedia.appendChild(img);

    renderStageBar({
      tag: '4K CAPTURE',
      caption: `${shot.title} · ${shot.caption}`,
      watchUrl: LIVE_URL,
      showReturnLive: Boolean(ch?.live),
    });
    return;
  }

  // Default offline slate
  const img = createEl('img', 'stage-poster');
  img.src = SCREENSHOTS[0].src;
  img.alt = 'Real-time global BGP routing map preview';
  els.stageMedia.appendChild(img);
  els.stageMedia.classList.add('has-overlay');

  const overlay = createEl('div', 'stage-overlay');
  const inner = createEl('div', 'stage-overlay-inner');
  const textWrap = createEl('div', 'stage-overlay-text');
  textWrap.appendChild(createEl('h1', 'stage-heading', 'Stream Offline'));
  textWrap.appendChild(
    createEl(
      'p',
      'stage-copy',
      'The live 4K broadcast is currently off air. Explore map captures below or check the YouTube channel for upcoming streams.',
    ),
  );

  const actions = createEl('div', 'stage-actions');
  const ytBtn = createEl('a', 'btn btn-primary', 'YouTube Channel');
  ytBtn.href = CHANNEL_URL;
  ytBtn.target = '_blank';
  ytBtn.rel = 'noopener noreferrer';
  actions.appendChild(ytBtn);

  inner.append(textWrap, actions);
  overlay.appendChild(inner);
  els.stageMedia.appendChild(overlay);

  // Offline slate already shows the status and actions, so hide the redundant stage bar
  els.stageBarActions.parentElement.hidden = true;
}

function renderScreenshots() {
  els.screenshotsGrid.replaceChildren();

  for (const shot of SCREENSHOTS) {
    const isActive = state.activeView.kind === 'screenshot' && state.activeView.id === shot.id;
    const btn = createEl('button', `media-tile${isActive ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      selectView({ kind: 'screenshot', id: shot.id }, { scrollToStage: true });
    });

    const thumbWrap = createEl('div', 'media-thumb-wrap');
    const img = createEl('img', 'media-thumb');
    img.src = shot.src;
    img.alt = shot.title;
    img.loading = 'lazy';
    thumbWrap.appendChild(img);

    if (isActive) {
      thumbWrap.appendChild(createEl('span', 'media-play-pill', 'Viewing'));
    }

    const body = createEl('div', 'media-body');
    body.appendChild(createEl('h3', 'media-title', shot.title));
    body.appendChild(createEl('p', 'media-desc', shot.caption));

    btn.append(thumbWrap, body);
    els.screenshotsGrid.appendChild(btn);
  }
}

function selectView(nextView, { scrollToStage = false } = {}) {
  state.activeView = nextView;
  if (nextView.kind === 'live') {
    els.liveBanner.hidden = true;
  }
  renderStage();
  renderScreenshots();
  if (scrollToStage) {
    els.stageFrame.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function fetchStatus() {
  const params = new URLSearchParams(window.location.search);
  const preview = params.get('preview');
  if (preview === 'live') {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: true,
      liveVideo: {
        id: 'Gho5-XkHhEo',
        title: 'Digital Pulse: Real-Time Global Internet Map [4K]',
        url: LIVE_URL,
      },
    };
  }
  if (preview === 'offline') {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: false,
      liveVideo: null,
    };
  }

  try {
    const res = await fetch('/api/youtube', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: false,
      liveVideo: null,
    };
  }
}

async function loadAndApply(isInitial = false) {
  const prevLive = Boolean(state.channel?.live);
  const data = await fetchStatus();
  state.channel = data;

  setStatusBadge(data.live ? 'live' : 'offline');

  if (isInitial) {
    state.activeView = data.live && data.liveVideo ? { kind: 'live' } : { kind: 'offline' };
    renderStage();
  } else if (!prevLive && data.live && data.liveVideo) {
    if (state.activeView.kind === 'offline') {
      state.activeView = { kind: 'live' };
      renderStage();
    } else {
      els.liveBanner.hidden = false;
    }
  } else if (prevLive && !data.live && state.activeView.kind === 'live') {
    state.activeView = { kind: 'offline' };
    renderStage();
  }

  renderScreenshots();
}

els.switchToLiveBtn.addEventListener('click', () => {
  selectView({ kind: 'live' }, { scrollToStage: true });
});

renderScreenshots();
initSoundtrackPlayer();
void loadAndApply(true);
window.setInterval(() => {
  void loadAndApply(false);
}, POLL_INTERVAL_MS);
