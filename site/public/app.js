import { initNavigation } from './nav.js';
import { initSnapshotTeaser } from './snapshot.js';
import {
  CHANNEL_URL,
  LIVE_URL,
  TWITCH_URL,
  createEl,
  createLiveStreamController,
  createPipIcon,
} from './stream.js';

let activeLivePlatform = null; // 'youtube' | 'twitch' | null
let stageScrolledPast = false;
let pipDismissed = false;

const els = {
  stageFrame: document.getElementById('stage-frame'),
  stageMedia: document.getElementById('stage-media'),
  stagePipReturn: document.getElementById('stage-pip-return'),
  stageModeTag: document.getElementById('stage-mode-tag'),
  stageCaption: document.getElementById('stage-caption'),
  stageBar: document.getElementById('stage-bar'),
  watchLink: document.getElementById('stage-watch-link'),
};

const pipMediaQuery = window.matchMedia('(min-width: 820px)');

function ensurePipBar(platform) {
  let bar = els.stageMedia.querySelector('.pip-bar');
  if (!bar) {
    bar = createEl('div', 'pip-bar');
    const labelWrap = createEl('div', 'pip-label');
    labelWrap.append(createEl('span', 'pip-dot'), createEl('span', 'pip-label-text'));

    const actions = createEl('div', 'pip-actions');
    const backBtn = createEl('button', 'pip-btn');
    backBtn.type = 'button';
    backBtn.title = 'Return to stream';
    backBtn.setAttribute('aria-label', 'Return to stream');
    backBtn.appendChild(createPipIcon('M12 19V5M5 12l7-7 7 7'));
    backBtn.addEventListener('click', () => {
      pipDismissed = false;
      els.stageFrame?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    const closeBtn = createEl('button', 'pip-btn');
    closeBtn.type = 'button';
    closeBtn.title = 'Dismiss Picture-in-Picture';
    closeBtn.setAttribute('aria-label', 'Dismiss Picture-in-Picture');
    closeBtn.appendChild(createPipIcon('M6 6l12 12M18 6L6 18'));
    closeBtn.addEventListener('click', () => {
      pipDismissed = true;
      updatePipState();
    });

    actions.append(backBtn, closeBtn);
    bar.append(labelWrap, actions);
    els.stageMedia.appendChild(bar);
  }
  const textEl = bar.querySelector('.pip-label-text');
  if (textEl) {
    textEl.textContent = platform === 'twitch' ? 'LIVE · TWITCH' : 'LIVE · YOUTUBE';
  }
}

function updatePipState() {
  const shouldPip =
    Boolean(activeLivePlatform) &&
    stageScrolledPast &&
    !pipDismissed &&
    pipMediaQuery.matches;

  if (shouldPip) {
    ensurePipBar(activeLivePlatform);
  }
  els.stageMedia.classList.toggle('is-pip', shouldPip);
  els.stageFrame?.classList.toggle('has-pip', shouldPip);
}

function initStreamPip() {
  if (!els.stageFrame || typeof IntersectionObserver === 'undefined') return;

  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      if (entry.isIntersecting) {
        stageScrolledPast = false;
        pipDismissed = false;
      } else {
        stageScrolledPast = entry.boundingClientRect.bottom < 80;
      }
      updatePipState();
    },
    { threshold: 0.12 },
  );
  observer.observe(els.stageFrame);

  pipMediaQuery.addEventListener('change', updatePipState);
  els.stagePipReturn?.addEventListener('click', () => {
    pipDismissed = true;
    updatePipState();
  });
}

function renderPosterSlate({ heading, copy, isOffline = false }) {
  els.stageMedia.classList.add('has-overlay');
  els.stageBar.hidden = true;

  const img = createEl('img', 'stage-poster');
  img.src = '/screenshots/live-pulses.jpg';
  img.alt = 'Real-time global BGP routing map preview';

  const overlay = createEl('div', 'stage-overlay');
  const inner = createEl('div', 'stage-overlay-inner');
  const textWrap = createEl('div', 'stage-overlay-text');
  textWrap.appendChild(createEl('h2', 'stage-heading', heading));
  textWrap.appendChild(createEl('p', 'stage-copy', copy));

  const actions = createEl('div', 'stage-actions');
  const ytBtn = createEl('a', 'btn btn-primary', isOffline ? 'YouTube Channel' : 'Open on YouTube');
  ytBtn.href = isOffline ? CHANNEL_URL : LIVE_URL;
  ytBtn.target = '_blank';
  ytBtn.rel = 'noopener noreferrer';
  const twBtn = createEl('a', 'btn btn-secondary', isOffline ? 'Twitch Channel' : 'Watch on Twitch');
  twBtn.href = TWITCH_URL;
  twBtn.target = '_blank';
  twBtn.rel = 'noopener noreferrer';
  actions.append(ytBtn, twBtn);

  inner.append(textWrap, actions);
  overlay.appendChild(inner);
  els.stageMedia.replaceChildren(img, overlay);
}

function initStageStream() {
  const controller = createLiveStreamController({
    hostEl: els.stageMedia,
    onChecking() {
      activeLivePlatform = null;
      updatePipState();
      renderPosterSlate({
        heading: 'Real-Time Global BGP Map',
        copy: 'Checking live stream status on YouTube and Twitch.',
        isOffline: false,
      });
    },
    onLive({ platform, title, watchUrl, element }) {
      els.stageMedia.classList.remove('has-overlay');
      for (const child of Array.from(els.stageMedia.children)) {
        if (child !== element && !child.classList.contains('pip-bar')) {
          child.remove();
        }
      }
      els.stageBar.hidden = false;
      els.stageModeTag.textContent = platform === 'twitch' ? 'ON AIR · TWITCH' : 'ON AIR · YOUTUBE';
      els.stageModeTag.classList.add('is-live');
      els.stageCaption.textContent = title;
      els.watchLink.href = platform === 'twitch' ? LIVE_URL : watchUrl;

      activeLivePlatform = platform;
      updatePipState();
    },
    onOffline() {
      activeLivePlatform = null;
      updatePipState();
      renderPosterSlate({
        heading: 'Stream Offline',
        copy: 'The live 4K broadcast is currently off air on YouTube and Twitch. Explore map captures below or check either channel for upcoming streams.',
        isOffline: true,
      });
    },
  });

  void controller.detect();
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

async function initMusicTeaser() {
  const metaEl = document.getElementById('music-teaser-meta');
  if (!metaEl) return;
  try {
    const res = await fetch('/soundtracks.json', { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return;
    const totalMins = Math.round(list.reduce((sum, t) => sum + Number(t.durationSec || 0), 0) / 60);
    metaEl.textContent = `${list.length} tracks · ~${totalMins} min · 192 kbps MP3 · .csd source`;
  } catch {
    // Keep default fallback meta text.
  }
}

if (window.location.hash === '#soundtracks') {
  window.location.replace('/music/');
}

initNavigation();
initGallery();
initStreamPip();
void initSnapshotTeaser();
void initMusicTeaser();
initStageStream();
