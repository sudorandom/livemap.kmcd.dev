export const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
export const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
export const LIVE_URL = `${CHANNEL_URL}/live`;
export const TWITCH_CHANNEL = 'sudorandom';
export const TWITCH_URL = `https://www.twitch.tv/${TWITCH_CHANNEL}`;

const YT_SCRIPT_TIMEOUT_MS = 6_000;
const YT_PLAYBACK_TIMEOUT_MS = 4_500;
const TWITCH_SCRIPT_TIMEOUT_MS = 6_000;
const TWITCH_EVENT_TIMEOUT_MS = 5_000;

export function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createPipIcon(pathD) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.width = '0.88rem';
  svg.style.height = '0.88rem';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

export function setStatusBadge(mode) {
  const statusDot = document.getElementById('status-dot');
  const statusPill = document.getElementById('status-pill');
  if (statusDot) statusDot.className = `status-dot is-${mode}`;
  if (statusPill) {
    statusPill.className = `status-pill is-${mode}`;
    if (mode === 'live') {
      statusPill.textContent = 'LIVE NOW';
    } else if (mode === 'offline') {
      statusPill.textContent = 'OFFLINE';
    } else {
      statusPill.textContent = 'CHECKING';
    }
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

/**
 * Probes YouTube then Twitch completely client-side inside `hostEl`.
 * Invokes `onChecking()`, `onLive({ platform, title, watchUrl, element })`, or `onOffline()`.
 */
export function createLiveStreamController({ hostEl, onChecking, onLive, onOffline }) {
  let activeCleanup = null;
  let detectGeneration = 0;

  function cleanup() {
    if (typeof activeCleanup === 'function') {
      const fn = activeCleanup;
      activeCleanup = null;
      try {
        fn();
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  async function probeYouTube(gen) {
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
      hostEl.prepend(iframe);

      const teardown = () => {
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
        teardown();
        resolve(false);
      };

      const promote = () => {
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
        activeCleanup = teardown;
        setStatusBadge('live');
        onLive?.({ platform: 'youtube', title, watchUrl, element: iframe });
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
                const state =
                  typeof event.target.getPlayerState === 'function'
                    ? event.target.getPlayerState()
                    : -1;
                if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) {
                  promote();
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
                promote();
              } else if (isLive && event.data === YT.PlayerState.ENDED) {
                void detect();
              }
            },
            onError() {
              if (gen !== detectGeneration) return;
              if (isLive) {
                void detect();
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

  async function probeTwitch(gen) {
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
      hostEl.prepend(probeHost);

      const teardown = () => {
        probeHost.remove();
      };

      const fail = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        teardown();
        resolve(false);
      };

      const promote = () => {
        if (settled) return;
        settled = true;
        isLive = true;
        window.clearTimeout(timeout);

        probeHost.classList.remove('is-probing');
        activeCleanup = teardown;
        setStatusBadge('live');
        onLive?.({
          platform: 'twitch',
          title: 'Live Global BGP Map on Twitch',
          watchUrl: TWITCH_URL,
          element: probeHost,
        });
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
            promote();
          });
          player.addEventListener(Twitch.Player.OFFLINE, () => {
            if (gen !== detectGeneration) return;
            if (isLive) {
              cleanup();
              setStatusBadge('offline');
              onOffline?.();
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
    cleanup();
    if (preview === 'live' || preview === 'youtube') {
      const iframe = createEl('iframe', 'stage-iframe');
      iframe.src = buildYouTubeVideoEmbedUrl('Gho5-XkHhEo');
      iframe.title = 'Digital Pulse: Real-Time Global Internet Map [4K]';
      iframe.allow =
        'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allowFullscreen = true;
      hostEl.replaceChildren(iframe);
      activeCleanup = () => iframe.remove();
      setStatusBadge('live');
      onLive?.({ platform: 'youtube', title: iframe.title, watchUrl: LIVE_URL, element: iframe });
      return true;
    }
    if (preview === 'twitch') {
      const iframe = createEl('iframe', 'stage-iframe');
      iframe.src = buildTwitchEmbedUrl(TWITCH_CHANNEL);
      iframe.title = 'Live Global BGP Map on Twitch';
      iframe.allow = 'autoplay; fullscreen; picture-in-picture';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allowFullscreen = true;
      hostEl.replaceChildren(iframe);
      activeCleanup = () => iframe.remove();
      setStatusBadge('live');
      onLive?.({ platform: 'twitch', title: iframe.title, watchUrl: TWITCH_URL, element: iframe });
      return true;
    }
    if (preview === 'offline') {
      setStatusBadge('offline');
      onOffline?.();
      return true;
    }
    return false;
  }

  async function detect() {
    const gen = ++detectGeneration;
    cleanup();

    const params = new URLSearchParams(window.location.search);
    const preview = params.get('preview');
    if (preview && mountPreview(preview)) {
      return;
    }

    setStatusBadge('checking');
    onChecking?.();

    if (await probeYouTube(gen)) return;
    if (gen !== detectGeneration) return;

    if (await probeTwitch(gen)) return;
    if (gen !== detectGeneration) return;

    setStatusBadge('offline');
    onOffline?.();
  }

  return { detect, cleanup };
}
