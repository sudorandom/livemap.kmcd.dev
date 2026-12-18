const REPO_BASE = 'https://github.com/sudorandom/livemap.kmcd.dev';
const TRACK_SOURCE_BASE = `${REPO_BASE}/blob/main/music/tracks`;
const AUDIO_BASE = '/audio';
const VOLUME_STORAGE_KEY = 'livemap.soundtrack.volume';

export const SOUNDTRACKS = [
  {
    slug: 'Submarine_Fiber_Pulse',
    title: 'Submarine Fiber Pulse',
    genre: 'Deep House / Electronica',
    styleLabel: 'Deep House',
    badgeClass: 'is-house',
    bpm: 122,
    key: 'Fm',
    durationSec: 300,
    sizeLabel: '6.9 MB',
  },
  {
    slug: 'Midnight_Backbone_Suite',
    title: 'Midnight Backbone Suite',
    genre: 'Progressive Electronica / Ambient House',
    styleLabel: 'Ambient House',
    badgeClass: 'is-house',
    bpm: 118,
    key: 'Em',
    durationSec: 632,
    sizeLabel: '14 MB',
  },
  {
    slug: 'Solar_Terminator_LoFi',
    title: 'Solar Terminator Lo-Fi',
    genre: 'Lo-Fi Synth',
    styleLabel: 'Lo-Fi Synth',
    badgeClass: 'is-lofi',
    bpm: 86,
    key: 'Cm',
    durationSec: 304,
    sizeLabel: '7.0 MB',
  },
  {
    slug: 'Packet_Loss_at_3AM',
    title: 'Packet Loss at 3AM',
    genre: 'Ambient Lo-Fi / Downtempo',
    styleLabel: 'Downtempo',
    badgeClass: 'is-lofi',
    bpm: 92,
    key: 'Gm',
    durationSec: 305,
    sizeLabel: '7.0 MB',
  },
  {
    slug: 'Convergence_Wave',
    title: 'Convergence Wave',
    genre: 'Progressive Acid House',
    styleLabel: 'Acid House',
    badgeClass: 'is-acid',
    bpm: 124,
    key: 'Am',
    durationSec: 303,
    sizeLabel: '7.0 MB',
  },
  {
    slug: 'Autonomous_System_Zero',
    title: 'Autonomous System Zero',
    genre: 'Dark Synth / Electronic',
    styleLabel: 'Tech Noir',
    badgeClass: 'is-acid',
    bpm: 112,
    key: 'Dm',
    durationSec: 302,
    sizeLabel: '6.9 MB',
  },
  {
    slug: 'Zero_Day_Intrusion',
    title: 'Zero Day Intrusion',
    genre: 'Dark Synth / Suspense',
    styleLabel: 'Suspense',
    badgeClass: 'is-suspense',
    bpm: 118,
    key: 'Cm',
    durationSec: 303,
    sizeLabel: '6.9 MB',
  },
  {
    slug: 'Route_Hijack_Protocol',
    title: 'Route Hijack Protocol',
    genre: 'Dark Synth / Suspense',
    styleLabel: 'Suspense',
    badgeClass: 'is-suspense',
    bpm: 108,
    key: 'F#m',
    durationSec: 295,
    sizeLabel: '6.8 MB',
  },
  {
    slug: 'Silent_Exfiltration',
    title: 'Silent Exfiltration',
    genre: 'Dark Synth / Suspense',
    styleLabel: 'Suspense',
    badgeClass: 'is-suspense',
    bpm: 96,
    key: 'Bm',
    durationSec: 302,
    sizeLabel: '6.9 MB',
  },
  {
    slug: 'Blackout_Cascade_Suite',
    title: 'Blackout Cascade Suite',
    genre: 'Dark Synth / Suspense',
    styleLabel: 'Suspense Suite',
    badgeClass: 'is-suspense',
    bpm: 114,
    key: 'Dm',
    durationSec: 553,
    sizeLabel: '13 MB',
  },
];

function trackStreamUrl(track) {
  return `${AUDIO_BASE}/${track.slug}.mp3`;
}

function trackDownloadUrl(track) {
  return `${AUDIO_BASE}/${track.slug}.mp3?download=1`;
}

function trackSourceUrl(track) {
  return `${TRACK_SOURCE_BASE}/${track.slug}.csd`;
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function createSvgIcon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');

  if (kind === 'play') {
    svg.setAttribute('fill', 'currentColor');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', '7 5 20 12 7 19 7 5');
    svg.appendChild(poly);
    return svg;
  }

  if (kind === 'pause') {
    svg.setAttribute('fill', 'currentColor');
    const r1 = document.createElementNS(ns, 'rect');
    r1.setAttribute('x', '6');
    r1.setAttribute('y', '5');
    r1.setAttribute('width', '4');
    r1.setAttribute('height', '14');
    r1.setAttribute('rx', '1');
    const r2 = document.createElementNS(ns, 'rect');
    r2.setAttribute('x', '14');
    r2.setAttribute('y', '5');
    r2.setAttribute('width', '4');
    r2.setAttribute('height', '14');
    r2.setAttribute('rx', '1');
    svg.append(r1, r2);
    return svg;
  }

  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const addPath = (d) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  };

  if (kind === 'code') {
    addPath('M16 18l6-6-6-6');
    addPath('M8 6l-6 6 6 6');
  } else if (kind === 'download') {
    addPath('M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4');
    addPath('M7 10l5 5 5-5');
    addPath('M12 15V3');
  } else if (kind === 'volume') {
    addPath('M11 5L6 9H2v6h4l5 4V5z');
    addPath('M15.54 8.46a5 5 0 0 1 0 7.07');
    addPath('M19.07 4.93a10 10 0 0 1 0 14.14');
  } else if (kind === 'muted') {
    addPath('M11 5L6 9H2v6h4l5 4V5z');
    addPath('M23 9l-6 6');
    addPath('M17 9l6 6');
  }

  return svg;
}

export function initSoundtrackPlayer() {
  const sectionEl = document.getElementById('soundtracks');
  const tracklistEl = document.getElementById('tracklist');
  if (!sectionEl || !tracklistEl) return;

  const ui = {
    playBtn: document.getElementById('audio-play'),
    prevBtn: document.getElementById('audio-prev'),
    nextBtn: document.getElementById('audio-next'),
    shuffleBtn: document.getElementById('audio-shuffle'),
    repeatBtn: document.getElementById('audio-repeat'),
    muteBtn: document.getElementById('audio-mute'),
    volumeSlider: document.getElementById('audio-volume'),
    titleEl: document.getElementById('deck-track-title'),
    styleEl: document.getElementById('deck-track-style'),
    metaEl: document.getElementById('deck-track-meta'),
    statusEl: document.getElementById('deck-status-msg'),
    currentTimeEl: document.getElementById('audio-current-time'),
    durationEl: document.getElementById('audio-duration'),
    seekBar: document.getElementById('audio-seek'),
    bufferedEl: document.getElementById('audio-buffered'),
    progressEl: document.getElementById('audio-progress'),
    thumbEl: document.getElementById('audio-thumb'),
    sourceLink: document.getElementById('deck-source-link'),
    downloadLink: document.getElementById('deck-download-link'),
    visualizer: document.getElementById('deck-visualizer'),
    miniPlayer: document.getElementById('mini-player'),
    miniPlayBtn: document.getElementById('mini-play'),
    miniNextBtn: document.getElementById('mini-next'),
    miniTitleEl: document.getElementById('mini-title'),
    miniTimeEl: document.getElementById('mini-time'),
    miniProgressEl: document.getElementById('mini-progress'),
    miniJumpBtn: document.getElementById('mini-jump'),
  };

  const audio = new Audio();
  audio.preload = 'metadata';
  audio.crossOrigin = 'anonymous';

  const preloader = new Audio();
  preloader.preload = 'auto';
  preloader.crossOrigin = 'anonymous';

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  const playerState = {
    index: 0,
    loadedIndex: -1,
    playing: false,
    loading: false,
    shuffle: false,
    repeatOne: false,
    muted: false,
    volume: 0.85,
    seeking: false,
    preloadedSlug: '',
    sectionVisible: true,
    hasStartedPlayback: false,
  };

  try {
    const savedVol = Number.parseFloat(window.localStorage.getItem(VOLUME_STORAGE_KEY) || '');
    if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) {
      playerState.volume = savedVol;
    }
  } catch {
    // Ignore storage access failures in private browsing
  }
  audio.volume = playerState.volume;
  ui.volumeSlider.value = String(playerState.volume);

  // Lazy Web Audio analyser for live reactive bars on the deck
  let audioCtx = null;
  let analyser = null;
  let freqData = null;
  let vizRaf = 0;

  function ensureAnalyser() {
    if (reducedMotion || analyser || !ui.visualizer) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      audioCtx = new AudioCtx();
      const src = audioCtx.createMediaElementSource(audio);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.78;
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
      freqData = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      analyser = null;
    }
  }

  function drawVisualizer(active) {
    if (!ui.visualizer) return;
    const ctx = ui.visualizer.getContext('2d');
    if (!ctx) return;
    const w = ui.visualizer.width;
    const h = ui.visualizer.height;
    ctx.clearRect(0, 0, w, h);

    const bars = 16;
    const gap = 3;
    const barW = Math.floor((w - (bars - 1) * gap) / bars);
    const totalW = bars * barW + (bars - 1) * gap;
    const startX = Math.floor((w - totalW) / 2);

    if (active && analyser && freqData) {
      analyser.getByteFrequencyData(freqData);
    }

    for (let i = 0; i < bars; i++) {
      let norm = 0.08;
      if (active && freqData) {
        const bin = Math.min(freqData.length - 1, Math.floor(i * 1.35) + 1);
        norm = Math.max(0.1, freqData[bin] / 255);
      }
      const barH = Math.max(3, Math.round(norm * (h - 4)));
      const x = startX + i * (barW + gap);
      const y = h - barH;
      ctx.fillStyle = active ? `rgba(95, 212, 255, ${0.42 + norm * 0.56})` : 'rgba(132, 180, 230, 0.24)';
      ctx.fillRect(x, y, barW, barH);
    }
  }

  function startVisualizerLoop() {
    if (reducedMotion || vizRaf) return;
    const tick = () => {
      if (!playerState.playing) {
        vizRaf = 0;
        drawVisualizer(false);
        return;
      }
      drawVisualizer(true);
      vizRaf = window.requestAnimationFrame(tick);
    };
    vizRaf = window.requestAnimationFrame(tick);
  }

  function stopVisualizerLoop() {
    if (vizRaf) {
      window.cancelAnimationFrame(vizRaf);
      vizRaf = 0;
    }
    drawVisualizer(false);
  }

  function setStatus(message, isError = false) {
    ui.statusEl.textContent = message;
    ui.statusEl.className = isError ? 'deck-status-msg is-error' : 'deck-status-msg';
  }

  function getNextIndex(step = 1) {
    if (SOUNDTRACKS.length <= 1) return 0;
    if (playerState.shuffle) {
      let next = playerState.index;
      for (let tries = 0; tries < 6 && next === playerState.index; tries++) {
        next = Math.floor(Math.random() * SOUNDTRACKS.length);
      }
      return next;
    }
    return (playerState.index + step + SOUNDTRACKS.length) % SOUNDTRACKS.length;
  }

  function preloadNextTrack() {
    if (playerState.repeatOne) return;
    const nextTrack = SOUNDTRACKS[getNextIndex(1)];
    if (!nextTrack || playerState.preloadedSlug === nextTrack.slug) return;
    playerState.preloadedSlug = nextTrack.slug;
    preloader.src = trackStreamUrl(nextTrack);
    preloader.load();
  }

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: 'livemap.kmcd.dev',
        album: 'BGP Live Stream Sessions',
        artwork: [
          {
            src: '/hotlink-ok/og-image.jpg',
            sizes: '1200x630',
            type: 'image/jpeg',
          },
        ],
      });
      navigator.mediaSession.playbackState = playerState.playing ? 'playing' : 'paused';
    } catch {
      // Ignore unsupported MediaMetadata errors
    }
  }

  function updatePlayButtons() {
    const icon = playerState.playing ? 'pause' : 'play';
    const label = playerState.playing ? 'Pause track' : 'Play track';
    ui.playBtn.replaceChildren(createSvgIcon(icon));
    ui.playBtn.setAttribute('aria-label', label);
    ui.playBtn.classList.toggle('is-loading', playerState.loading);
    ui.miniPlayBtn.replaceChildren(createSvgIcon(icon));
    ui.miniPlayBtn.setAttribute('aria-label', label);
  }

  function updateVolumeIcon() {
    const isMuted = playerState.muted || playerState.volume <= 0.001;
    ui.muteBtn.replaceChildren(createSvgIcon(isMuted ? 'muted' : 'volume'));
    ui.muteBtn.setAttribute('aria-label', isMuted ? 'Unmute audio' : 'Mute audio');
  }

  function updateMiniPlayerVisibility() {
    const shouldShow = playerState.hasStartedPlayback && !playerState.sectionVisible;
    ui.miniPlayer.hidden = !shouldShow;
  }

  function updateProgressUI(currentSec, durationSec) {
    const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : SOUNDTRACKS[playerState.index].durationSec;
    const cur = Math.max(0, Math.min(dur, Number.isFinite(currentSec) ? currentSec : 0));
    const pct = dur > 0 ? (cur / dur) * 100 : 0;

    ui.currentTimeEl.textContent = formatTime(cur);
    ui.durationEl.textContent = formatTime(dur);
    ui.progressEl.style.width = `${pct.toFixed(2)}%`;
    ui.thumbEl.style.left = `${pct.toFixed(2)}%`;
    ui.seekBar.setAttribute('aria-valuenow', String(Math.round(pct)));
    ui.seekBar.setAttribute('aria-valuetext', `${formatTime(cur)} of ${formatTime(dur)}`);
    ui.miniProgressEl.style.width = `${pct.toFixed(2)}%`;
    ui.miniTimeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  }

  function updateBufferedUI() {
    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0 || audio.buffered.length === 0) {
      ui.bufferedEl.style.width = '0%';
      return;
    }
    const end = audio.buffered.end(audio.buffered.length - 1);
    ui.bufferedEl.style.width = `${Math.min(100, (end / dur) * 100).toFixed(2)}%`;
  }

  function syncDeckHeader() {
    const track = SOUNDTRACKS[playerState.index];
    ui.titleEl.textContent = track.title;
    ui.styleEl.textContent = track.styleLabel;
    ui.styleEl.className = `track-badge ${track.badgeClass}`;
    ui.metaEl.textContent = `${track.bpm} BPM · ${track.key} · ${formatTime(track.durationSec)} · 192 kbps MP3 (${track.sizeLabel})`;
    ui.sourceLink.href = trackSourceUrl(track);
    ui.downloadLink.href = trackDownloadUrl(track);
    ui.downloadLink.setAttribute('download', `${track.slug}.mp3`);
    ui.miniTitleEl.textContent = track.title;
    if (playerState.loadedIndex !== playerState.index) {
      updateProgressUI(0, track.durationSec);
      ui.bufferedEl.style.width = '0%';
    }
    updateMediaSession(track);
  }

  function renderTracklist() {
    tracklistEl.replaceChildren();

    SOUNDTRACKS.forEach((track, idx) => {
      const isCurrent = idx === playerState.index;
      const isPlayingThis = isCurrent && playerState.playing;
      const li = document.createElement('li');
      li.className = `track-row${isCurrent ? ' is-current' : ''}${isPlayingThis ? ' is-playing' : ''}`;
      li.dataset.index = String(idx);

      const playCell = document.createElement('button');
      playCell.type = 'button';
      playCell.className = 'track-play-cell';
      playCell.setAttribute(
        'aria-label',
        isPlayingThis ? `Pause ${track.title}` : `Play ${track.title}`,
      );

      const numSpan = document.createElement('span');
      numSpan.className = 'track-index-num';
      numSpan.textContent = String(idx + 1).padStart(2, '0');
      playCell.appendChild(numSpan);

      const iconWrap = document.createElement('span');
      iconWrap.className = 'track-play-icon';
      if (isPlayingThis) {
        const eq = document.createElement('span');
        eq.className = 'eq-bars';
        eq.setAttribute('aria-hidden', 'true');
        eq.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
        const pauseHover = createSvgIcon('pause');
        pauseHover.classList.add('pause-hover-icon');
        iconWrap.append(eq, pauseHover);
      } else {
        iconWrap.appendChild(createSvgIcon('play'));
      }
      playCell.appendChild(iconWrap);

      const info = document.createElement('div');
      info.className = 'track-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'track-name';
      nameEl.textContent = track.title;
      const genreEl = document.createElement('span');
      genreEl.className = 'track-genre';
      genreEl.textContent = track.genre;
      info.append(nameEl, genreEl);

      const badge = document.createElement('span');
      badge.className = `track-badge ${track.badgeClass}`;
      badge.textContent = track.styleLabel;

      const tech = document.createElement('span');
      tech.className = 'track-tech';
      tech.textContent = `${track.bpm} BPM · ${track.key}`;

      const dur = document.createElement('span');
      dur.className = 'track-dur';
      dur.textContent = formatTime(track.durationSec);

      const actions = document.createElement('div');
      actions.className = 'track-actions';

      const srcLink = document.createElement('a');
      srcLink.className = 'track-link';
      srcLink.href = trackSourceUrl(track);
      srcLink.target = '_blank';
      srcLink.rel = 'noopener noreferrer';
      srcLink.title = `View Csound source (${track.slug}.csd)`;
      srcLink.setAttribute('aria-label', `View Csound source for ${track.title}`);
      srcLink.append(createSvgIcon('code'), Object.assign(document.createElement('span'), { textContent: '.csd' }));

      const dlLink = document.createElement('a');
      dlLink.className = 'track-link is-download';
      dlLink.href = trackDownloadUrl(track);
      dlLink.setAttribute('download', `${track.slug}.mp3`);
      dlLink.title = `Download ${track.title} (${track.sizeLabel} MP3)`;
      dlLink.setAttribute('aria-label', `Download ${track.title} MP3`);
      dlLink.append(createSvgIcon('download'), Object.assign(document.createElement('span'), { textContent: 'MP3' }));

      actions.append(srcLink, dlLink);
      li.append(playCell, info, badge, tech, dur, actions);

      li.addEventListener('click', (ev) => {
        if (ev.target.closest('a')) return;
        if (idx === playerState.index) {
          void togglePlayPause();
        } else {
          void playTrackAt(idx);
        }
      });

      tracklistEl.appendChild(li);
    });
  }

  async function playTrackAt(idx) {
    const safeIdx = ((idx % SOUNDTRACKS.length) + SOUNDTRACKS.length) % SOUNDTRACKS.length;
    const track = SOUNDTRACKS[safeIdx];
    playerState.index = safeIdx;
    playerState.preloadedSlug = '';
    setStatus('');
    syncDeckHeader();

    if (playerState.loadedIndex !== safeIdx) {
      playerState.loadedIndex = safeIdx;
      playerState.loading = true;
      updatePlayButtons();
      audio.src = trackStreamUrl(track);
      audio.load();
    }

    ensureAnalyser();
    if (audioCtx && audioCtx.state === 'suspended') {
      try {
        await audioCtx.resume();
      } catch {
        // Ignore resume rejection
      }
    }

    try {
      await audio.play();
      playerState.playing = true;
      playerState.loading = false;
      playerState.hasStartedPlayback = true;
      setStatus('');
      updatePlayButtons();
      renderTracklist();
      updateMiniPlayerVisibility();
      updateMediaSession(track);
      startVisualizerLoop();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      playerState.playing = false;
      playerState.loading = false;
      setStatus('Audio unavailable right now. Use MP3 or .csd links to access the track.', true);
      updatePlayButtons();
      renderTracklist();
    }
  }

  async function togglePlayPause() {
    if (playerState.playing) {
      audio.pause();
      return;
    }
    await playTrackAt(playerState.index);
  }

  function seekToFraction(frac) {
    const clamped = Math.max(0, Math.min(1, frac));
    const dur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : SOUNDTRACKS[playerState.index].durationSec;
    const targetSec = clamped * dur;
    updateProgressUI(targetSec, dur);
    if (playerState.loadedIndex === playerState.index && Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = targetSec;
    }
  }

  // Audio element events
  audio.addEventListener('playing', () => {
    playerState.playing = true;
    playerState.loading = false;
    playerState.hasStartedPlayback = true;
    setStatus('');
    updatePlayButtons();
    renderTracklist();
    updateMiniPlayerVisibility();
    updateMediaSession(SOUNDTRACKS[playerState.index]);
    startVisualizerLoop();
  });

  audio.addEventListener('pause', () => {
    playerState.playing = false;
    playerState.loading = false;
    updatePlayButtons();
    renderTracklist();
    stopVisualizerLoop();
    updateMediaSession(SOUNDTRACKS[playerState.index]);
  });

  audio.addEventListener('waiting', () => {
    if (playerState.playing) {
      playerState.loading = true;
      setStatus('Buffering...');
      updatePlayButtons();
    }
  });

  audio.addEventListener('canplay', () => {
    playerState.loading = false;
    if (ui.statusEl.textContent === 'Buffering...') setStatus('');
    updatePlayButtons();
  });

  audio.addEventListener('timeupdate', () => {
    if (playerState.seeking) return;
    updateProgressUI(audio.currentTime, audio.duration);
    if (Number.isFinite(audio.duration) && audio.duration > 0 && audio.duration - audio.currentTime <= 15) {
      preloadNextTrack();
    }
  });

  audio.addEventListener('progress', updateBufferedUI);
  audio.addEventListener('loadedmetadata', () => {
    updateProgressUI(audio.currentTime, audio.duration);
    updateBufferedUI();
  });

  audio.addEventListener('ended', () => {
    if (playerState.repeatOne) {
      audio.currentTime = 0;
      void audio.play();
      return;
    }
    void playTrackAt(getNextIndex(1));
  });

  audio.addEventListener('error', () => {
    playerState.playing = false;
    playerState.loading = false;
    setStatus('Track stream unavailable right now. Download MP3 or inspect the .csd source.', true);
    updatePlayButtons();
    renderTracklist();
    stopVisualizerLoop();
  });

  // Transport controls
  ui.playBtn.addEventListener('click', () => {
    void togglePlayPause();
  });
  ui.miniPlayBtn.addEventListener('click', () => {
    void togglePlayPause();
  });
  ui.prevBtn.addEventListener('click', () => {
    if (audio.currentTime > 3 && playerState.loadedIndex === playerState.index) {
      audio.currentTime = 0;
      updateProgressUI(0, audio.duration);
      return;
    }
    void playTrackAt(getNextIndex(-1));
  });
  ui.nextBtn.addEventListener('click', () => {
    void playTrackAt(getNextIndex(1));
  });
  ui.miniNextBtn.addEventListener('click', () => {
    void playTrackAt(getNextIndex(1));
  });

  ui.shuffleBtn.addEventListener('click', () => {
    playerState.shuffle = !playerState.shuffle;
    ui.shuffleBtn.setAttribute('aria-pressed', String(playerState.shuffle));
    playerState.preloadedSlug = '';
  });

  ui.repeatBtn.addEventListener('click', () => {
    playerState.repeatOne = !playerState.repeatOne;
    ui.repeatBtn.setAttribute('aria-pressed', String(playerState.repeatOne));
  });

  ui.muteBtn.addEventListener('click', () => {
    playerState.muted = !playerState.muted;
    audio.muted = playerState.muted;
    updateVolumeIcon();
  });

  ui.volumeSlider.addEventListener('input', () => {
    const val = Number.parseFloat(ui.volumeSlider.value);
    if (!Number.isFinite(val)) return;
    playerState.volume = Math.max(0, Math.min(1, val));
    playerState.muted = playerState.volume === 0;
    audio.volume = playerState.volume;
    audio.muted = playerState.muted;
    updateVolumeIcon();
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(playerState.volume));
    } catch {
      // Ignore storage write errors
    }
  });

  // Scrubbing via pointer drag + keyboard arrows
  function pointerToFrac(ev) {
    const rect = ui.seekBar.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  }

  ui.seekBar.addEventListener('pointerdown', (ev) => {
    playerState.seeking = true;
    ui.seekBar.classList.add('is-dragging');
    ui.seekBar.setPointerCapture?.(ev.pointerId);
    seekToFraction(pointerToFrac(ev));
  });

  ui.seekBar.addEventListener('pointermove', (ev) => {
    if (!playerState.seeking) return;
    seekToFraction(pointerToFrac(ev));
  });

  const finishSeek = (ev) => {
    if (!playerState.seeking) return;
    seekToFraction(pointerToFrac(ev));
    playerState.seeking = false;
    ui.seekBar.classList.remove('is-dragging');
  };
  ui.seekBar.addEventListener('pointerup', finishSeek);
  ui.seekBar.addEventListener('pointercancel', finishSeek);

  ui.seekBar.addEventListener('keydown', (ev) => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : SOUNDTRACKS[playerState.index].durationSec;
    if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      seekToFraction((audio.currentTime + 5) / dur);
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      seekToFraction((audio.currentTime - 5) / dur);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      seekToFraction(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      seekToFraction(1);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      void togglePlayPause();
    }
  });

  ui.miniJumpBtn.addEventListener('click', () => {
    sectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Wire OS Media Session action handlers
  if ('mediaSession' in navigator) {
    const bindAction = (name, fn) => {
      try {
        navigator.mediaSession.setActionHandler(name, fn);
      } catch {
        // Unsupported action in this browser
      }
    };
    bindAction('play', () => void playTrackAt(playerState.index));
    bindAction('pause', () => audio.pause());
    bindAction('previoustrack', () => void playTrackAt(getNextIndex(-1)));
    bindAction('nexttrack', () => void playTrackAt(getNextIndex(1)));
    bindAction('seekto', (details) => {
      if (details.seekTime !== undefined && Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = Math.max(0, Math.min(audio.duration, details.seekTime));
        updateProgressUI(audio.currentTime, audio.duration);
      }
    });
  }

  // Show slim pinned mini-player only when scrolled away while music has been started
  if ('IntersectionObserver' in window) {
    const obs = new IntersectionObserver(
      (entries) => {
        playerState.sectionVisible = entries.some((e) => e.isIntersecting);
        updateMiniPlayerVisibility();
      },
      { threshold: 0.08 },
    );
    obs.observe(sectionEl);
  }

  syncDeckHeader();
  updatePlayButtons();
  updateVolumeIcon();
  renderTracklist();
  drawVisualizer(false);
}
