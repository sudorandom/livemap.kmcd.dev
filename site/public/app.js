import { initSoundtrackPlayer } from './player.js';

const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const LIVE_URL = `${CHANNEL_URL}/live`;
const TWITCH_URL = 'https://www.twitch.tv/sudorandom';
const POLL_INTERVAL_MS = 90_000;

let currentVideoId;

const els = {
  statusDot: document.getElementById('status-dot'),
  statusPill: document.getElementById('status-pill'),
  stageMedia: document.getElementById('stage-media'),
  stageModeTag: document.getElementById('stage-mode-tag'),
  stageCaption: document.getElementById('stage-caption'),
  stageBar: document.getElementById('stage-bar'),
  watchLink: document.getElementById('stage-watch-link'),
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

function renderStage(video) {
  els.stageMedia.classList.remove('has-overlay');
  els.stageMedia.replaceChildren();
  els.stageBar.hidden = !video;

  if (video) {
    const iframe = createEl('iframe', 'stage-iframe');
    iframe.src = buildEmbedUrl(video.id, { autoplay: true, mute: true });
    iframe.title = video.title || 'Live Global BGP Map Stream';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;
    els.stageMedia.appendChild(iframe);

    els.stageModeTag.textContent = 'ON AIR';
    els.stageModeTag.classList.add('is-live');
    els.stageCaption.textContent = iframe.title;
    els.watchLink.href = video.url || LIVE_URL;
    return;
  }

  // Default offline slate
  const img = createEl('img', 'stage-poster');
  img.src = '/screenshots/live-pulses.jpg';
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
  const twBtn = createEl('a', 'btn btn-ghost', 'Twitch Channel');
  twBtn.href = TWITCH_URL;
  twBtn.target = '_blank';
  twBtn.rel = 'noopener noreferrer';
  actions.append(ytBtn, twBtn);

  inner.append(textWrap, actions);
  overlay.appendChild(inner);
  els.stageMedia.appendChild(overlay);
}

function initGallery() {
  const dialog = document.getElementById('lightbox');
  const tiles = document.querySelectorAll('#screenshots-grid .media-tile');
  const image = document.getElementById('capture-image');
  const title = document.getElementById('capture-title');
  const caption = document.getElementById('capture-caption');
  const original = document.getElementById('capture-original');
  const count = document.getElementById('capture-count');
  let index = 0;

  function showCapture(next) {
    index = (next + tiles.length) % tiles.length;
    const tile = tiles[index];
    title.textContent = tile.querySelector('.media-title').textContent;
    caption.textContent = tile.querySelector('.media-desc').textContent;
    count.textContent = `${index + 1} / ${tiles.length}`;
    original.href = tile.href;
    image.alt = title.textContent;
    image.src = tile.href;
  }

  tiles.forEach((tile, i) => {
    tile.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      showCapture(i);
      dialog.showModal();
    });
  });

  document.getElementById('capture-prev').addEventListener('click', () => showCapture(index - 1));
  document.getElementById('capture-next').addEventListener('click', () => showCapture(index + 1));
  document.getElementById('capture-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') showCapture(index - 1);
    if (event.key === 'ArrowRight') showCapture(index + 1);
  });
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
    const res = await fetch('/api/youtube', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: false,
      liveVideo: null,
      transientError: true,
    };
  }
}

let initialTransientRetries = 0;
const MAX_INITIAL_RETRIES = 3;
const RETRY_DELAY_MS = 3_000;

async function loadAndApply() {
  const data = await fetchStatus();
  if (data.transientError) {
    if (currentVideoId) {
      return;
    }
    if (initialTransientRetries < MAX_INITIAL_RETRIES) {
      initialTransientRetries += 1;
      window.setTimeout(loadAndApply, RETRY_DELAY_MS);
      return;
    }
  } else {
    initialTransientRetries = 0;
  }
  const video = data.live && data.liveVideo?.id ? data.liveVideo : null;
  setStatusBadge(video ? 'live' : 'offline');

  // Keep the player mounted during routine status checks.
  const videoId = video?.id ?? null;
  if (videoId !== currentVideoId) {
    currentVideoId = videoId;
    renderStage(video);
  }
}

initGallery();
initSoundtrackPlayer();
void loadAndApply();
window.setInterval(loadAndApply, POLL_INTERVAL_MS);
