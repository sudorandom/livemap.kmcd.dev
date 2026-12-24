import { initSoundtrackPlayer } from './player.js';
import { initSnapshotExplorer } from './snapshot.js';

const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const LIVE_URL = `${CHANNEL_URL}/live`;
const TWITCH_CHANNEL = 'sudorandom';
const TWITCH_URL = `https://www.twitch.tv/${TWITCH_CHANNEL}`;

const YT_SCRIPT_TIMEOUT_MS = 6_000;
const YT_PLAYBACK_TIMEOUT_MS = 4_500;
const TWITCH_SCRIPT_TIMEOUT_MS = 6_000;
const TWITCH_EVENT_TIMEOUT_MS = 5_000;

let activeCleanup = null;
let detectGeneration = 0;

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

function buildYouTubeLiveEmbedUrl() {
  const params = new URLSearchParams({
    channel: CHANNEL_ID,
    enablejsapi: '1',
    autoplay: '1',
    mute: '1',
    playsinline: '1',
    rel: '0',
    modestbranding: '1',
  });
  if (window.location.origin && window.location.origin !== 'null') {
    params.set('origin', window.location.origin);
  }
  return `https://www.youtube-nocookie.com/embed/live_stream?${params.toString()}`;
}

function buildYouTubeVideoEmbedUrl(videoId) {
  const params = new URLSearchParams({
    autoplay: '1',
    mute: '1',
    playsinline: '1',
    rel: '0',
    modestbranding: '1',
  });
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

function buildTwitchEmbedUrl(channel) {
  const params = new URLSearchParams({
    channel,
    parent: window.location.hostname || 'livemap.kmcd.dev',
    autoplay: 'true',
    muted: 'true',
  });
  return `https://player.twitch.tv/?${params.toString()}`;
}

function cleanupActivePlayer() {
  if (typeof activeCleanup === 'function') {
    const fn = activeCleanup;
    activeCleanup = null;
    try {
      fn();
    } catch {
      // Ignore player teardown errors.
    }
  }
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
  textWrap.appendChild(createEl('h1', 'stage-heading', heading));
  textWrap.appendChild(createEl('p', 'stage-copy', copy));

  const actions = createEl('div', 'stage-actions');
  const ytBtn = createEl('a', 'btn btn-primary', isOffline ? 'YouTube Channel' : 'Open on YouTube');
  ytBtn.href = isOffline ? CHANNEL_URL : LIVE_URL;
  ytBtn.target = '_blank';
  ytBtn.rel = 'noopener noreferrer';
  const twBtn = createEl('a', 'btn btn-ghost', isOffline ? 'Twitch Channel' : 'Watch on Twitch');
  twBtn.href = TWITCH_URL;
  twBtn.target = '_blank';
  twBtn.rel = 'noopener noreferrer';
  actions.append(ytBtn, twBtn);

  inner.append(textWrap, actions);
  overlay.appendChild(inner);
  els.stageMedia.replaceChildren(img, overlay);
}

function renderOfflineSlate() {
  cleanupActivePlayer();
  setStatusBadge('offline');
  renderPosterSlate({
    heading: 'Stream Offline',
    copy: 'The live 4K broadcast is currently off air on YouTube and Twitch. Explore map captures below or check either channel for upcoming streams.',
    isOffline: true,
  });
}

let ytApiPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('YouTube IFrame API timed out'));
    }, YT_SCRIPT_TIMEOUT_MS);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timer);
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // Ignore prior handler errors.
        }
      }
      resolve(window.YT);
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      window.clearTimeout(timer);
      ytApiPromise = null;
      reject(new Error('Failed to load YouTube IFrame API'));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

let twitchApiPromise = null;
function loadTwitchApi() {
  if (window.Twitch?.Player) return Promise.resolve(window.Twitch);
  if (twitchApiPromise) return twitchApiPromise;

  twitchApiPromise = new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      twitchApiPromise = null;
      reject(new Error('Twitch Embed API timed out'));
    }, TWITCH_SCRIPT_TIMEOUT_MS);

    const script = document.createElement('script');
    script.src = 'https://player.twitch.tv/js/embed/v1.js';
    script.async = true;
    script.onload = () => {
      window.clearTimeout(timer);
      if (window.Twitch?.Player) {
        resolve(window.Twitch);
      } else {
        twitchApiPromise = null;
        reject(new Error('Twitch Player unavailable'));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      twitchApiPromise = null;
      reject(new Error('Failed to load Twitch Embed API'));
    };
    document.head.appendChild(script);
  });

  return twitchApiPromise;
}

async function probeYouTubeLive(gen) {
  let YT;
  try {
    YT = await loadYouTubeApi();
  } catch {
    return false;
  }
  if (gen !== detectGeneration) return false;

  return new Promise((resolve) => {
    let settled = false;
    let isLive = false;
    let player = null;

    const iframe = createEl('iframe', 'stage-iframe is-probing');
    iframe.src = buildYouTubeLiveEmbedUrl();
    iframe.title = 'Live Global BGP Map Stream';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;
    // Mount behind the poster/overlay so YouTube's offline slate is never flashed.
    els.stageMedia.prepend(iframe);

    const teardownProbe = () => {
      try {
        player?.destroy?.();
      } catch {
        // Ignore teardown errors.
      }
      iframe.remove();
    };

    const fail = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(overallTimer);
      window.clearTimeout(readyTimer);
      teardownProbe();
      resolve(false);
    };

    const promoteToLive = () => {
      if (settled) return;
      settled = true;
      isLive = true;
      window.clearTimeout(overallTimer);
      window.clearTimeout(readyTimer);

      const data = typeof player?.getVideoData === 'function' ? player.getVideoData() : null;
      const title = data?.title || 'Live Global BGP Map Stream';
      const watchUrl = data?.video_id
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(data.video_id)}`
        : LIVE_URL;

      iframe.classList.remove('is-probing');
      iframe.title = title;
      els.stageMedia.classList.remove('has-overlay');
      for (const child of Array.from(els.stageMedia.children)) {
        if (child !== iframe) child.remove();
      }

      setStatusBadge('live');
      els.stageBar.hidden = false;
      els.stageModeTag.textContent = 'ON AIR · YOUTUBE';
      els.stageModeTag.classList.add('is-live');
      els.stageCaption.textContent = title;
      els.watchLink.href = watchUrl;

      activeCleanup = teardownProbe;
      resolve(true);
    };

    let readyTimer = null;
    const overallTimer = window.setTimeout(fail, YT_SCRIPT_TIMEOUT_MS + YT_PLAYBACK_TIMEOUT_MS);

    try {
      player = new YT.Player(iframe, {
        events: {
          onReady(event) {
            if (settled || gen !== detectGeneration) return;
            try {
              event.target.mute();
              event.target.playVideo();
            } catch {
              // Ignore autoplay errors.
            }
            readyTimer = window.setTimeout(() => {
              if (settled) return;
              const state = typeof event.target.getPlayerState === 'function'
                ? event.target.getPlayerState()
                : -1;
              if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) {
                promoteToLive();
              } else {
                fail();
              }
            }, YT_PLAYBACK_TIMEOUT_MS);
          },
          onStateChange(event) {
            if (gen !== detectGeneration) return;
            if (
              event.data === YT.PlayerState.PLAYING ||
              event.data === YT.PlayerState.BUFFERING
            ) {
              promoteToLive();
            } else if (isLive && event.data === YT.PlayerState.ENDED) {
              // Stream ended while watching; re-evaluate fallback chain.
              void detectAndMountStream();
            }
          },
          onError() {
            if (gen !== detectGeneration) return;
            if (isLive) {
              void detectAndMountStream();
            } else {
              fail();
            }
          },
        },
      });
    } catch {
      fail();
    }
  });
}

async function probeTwitchLive(gen) {
  let Twitch;
  try {
    Twitch = await loadTwitchApi();
  } catch {
    return false;
  }
  if (gen !== detectGeneration) return false;

  return new Promise((resolve) => {
    let settled = false;
    let isLive = false;

    const probeHost = createEl('div', 'stage-probe is-probing');
    els.stageMedia.prepend(probeHost);

    const teardownProbe = () => {
      probeHost.remove();
    };

    const fail = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      teardownProbe();
      resolve(false);
    };

    const promoteToLive = () => {
      if (settled) return;
      settled = true;
      isLive = true;
      window.clearTimeout(timeout);

      probeHost.classList.remove('is-probing');
      els.stageMedia.classList.remove('has-overlay');
      for (const child of Array.from(els.stageMedia.children)) {
        if (child !== probeHost) child.remove();
      }

      setStatusBadge('live');
      els.stageBar.hidden = false;
      els.stageModeTag.textContent = 'ON AIR · TWITCH';
      els.stageModeTag.classList.add('is-live');
      els.stageCaption.textContent = 'Live Global BGP Map on Twitch';
      els.watchLink.href = LIVE_URL;

      activeCleanup = teardownProbe;
      resolve(true);
    };

    const timeout = window.setTimeout(fail, TWITCH_EVENT_TIMEOUT_MS);

    try {
      const player = new Twitch.Player(probeHost, {
        width: '100%',
        height: '100%',
        channel: TWITCH_CHANNEL,
        parent: [window.location.hostname || 'livemap.kmcd.dev'],
        autoplay: true,
        muted: true,
      });

      player.addEventListener(Twitch.Player.READY, () => {
        if (gen !== detectGeneration) return;
        player.addEventListener(Twitch.Player.ONLINE, () => {
          if (gen !== detectGeneration) return;
          promoteToLive();
        });
        player.addEventListener(Twitch.Player.OFFLINE, () => {
          if (gen !== detectGeneration) return;
          if (isLive) {
            renderOfflineSlate();
          } else {
            fail();
          }
        });
      });
    } catch {
      fail();
    }
  });
}

function mountPreview(preview) {
  cleanupActivePlayer();
  if (preview === 'live' || preview === 'youtube') {
    const iframe = createEl('iframe', 'stage-iframe');
    iframe.src = buildYouTubeVideoEmbedUrl('Gho5-XkHhEo');
    iframe.title = 'Digital Pulse: Real-Time Global Internet Map [4K]';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;
    els.stageMedia.classList.remove('has-overlay');
    els.stageMedia.replaceChildren(iframe);
    setStatusBadge('live');
    els.stageBar.hidden = false;
    els.stageModeTag.textContent = 'ON AIR · YOUTUBE';
    els.stageModeTag.classList.add('is-live');
    els.stageCaption.textContent = iframe.title;
    els.watchLink.href = LIVE_URL;
    return true;
  }
  if (preview === 'twitch') {
    const iframe = createEl('iframe', 'stage-iframe');
    iframe.src = buildTwitchEmbedUrl(TWITCH_CHANNEL);
    iframe.title = 'Live Global BGP Map on Twitch';
    iframe.allow = 'autoplay; fullscreen; picture-in-picture';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;
    els.stageMedia.classList.remove('has-overlay');
    els.stageMedia.replaceChildren(iframe);
    setStatusBadge('live');
    els.stageBar.hidden = false;
    els.stageModeTag.textContent = 'ON AIR · TWITCH';
    els.stageModeTag.classList.add('is-live');
    els.stageCaption.textContent = iframe.title;
    els.watchLink.href = LIVE_URL;
    return true;
  }
  if (preview === 'offline') {
    renderOfflineSlate();
    return true;
  }
  return false;
}

async function detectAndMountStream() {
  const gen = ++detectGeneration;
  cleanupActivePlayer();

  const params = new URLSearchParams(window.location.search);
  const preview = params.get('preview');
  if (preview && mountPreview(preview)) {
    return;
  }

  setStatusBadge('checking');
  renderPosterSlate({
    heading: 'Real-Time Global BGP Map',
    copy: 'Checking live stream status on YouTube and Twitch.',
    isOffline: false,
  });

  if (await probeYouTubeLive(gen)) return;
  if (gen !== detectGeneration) return;

  if (await probeTwitchLive(gen)) return;
  if (gen !== detectGeneration) return;

  renderOfflineSlate();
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

initGallery();
initSoundtrackPlayer();
void initSnapshotExplorer();
void detectAndMountStream();
