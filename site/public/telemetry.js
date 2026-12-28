import { initNavigation } from './nav.js';
import { createEl, createLiveStreamController, createPipIcon } from './stream.js';
import { initTelemetryPage } from './snapshot.js';

function initDockedMiniPlayer() {
  const hostEl = document.getElementById('data-pip-player');
  if (!hostEl) return;

  let dismissed = false;
  let controller = null;

  function ensurePipBar(platform) {
    let bar = hostEl.querySelector('.pip-bar');
    if (!bar) {
      bar = createEl('div', 'pip-bar');
      const labelWrap = createEl('div', 'pip-label');
      labelWrap.append(createEl('span', 'pip-dot'), createEl('span', 'pip-label-text'));

      const actions = createEl('div', 'pip-actions');
      const fullLink = createEl('a', 'pip-btn');
      fullLink.href = '/';
      fullLink.title = 'Open full stream';
      fullLink.setAttribute('aria-label', 'Open full stream');
      fullLink.appendChild(createPipIcon('M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7'));

      const closeBtn = createEl('button', 'pip-btn');
      closeBtn.type = 'button';
      closeBtn.title = 'Close mini-player';
      closeBtn.setAttribute('aria-label', 'Close mini-player');
      closeBtn.appendChild(createPipIcon('M6 6l12 12M18 6L6 18'));
      closeBtn.addEventListener('click', () => {
        dismissed = true;
        hostEl.classList.remove('is-pip', 'is-visible');
        hostEl.classList.add('is-hidden-probe');
        controller?.cleanup();
      });

      actions.append(fullLink, closeBtn);
      bar.append(labelWrap, actions);
      hostEl.append(bar);
    }
    const textEl = bar.querySelector('.pip-label-text');
    if (textEl) {
      textEl.textContent = platform === 'twitch' ? 'LIVE · TWITCH' : 'LIVE · YOUTUBE';
    }
  }

  controller = createLiveStreamController({
    hostEl,
    onChecking() {
      hostEl.classList.remove('is-pip', 'is-visible');
      hostEl.classList.add('is-hidden-probe');
    },
    onLive({ platform, element }) {
      if (dismissed) {
        controller.cleanup();
        return;
      }
      for (const child of Array.from(hostEl.children)) {
        if (child !== element && !child.classList.contains('pip-bar')) {
          child.remove();
        }
      }
      ensurePipBar(platform);
      hostEl.classList.remove('is-hidden-probe');
      hostEl.classList.add('is-pip', 'is-visible');
    },
    onOffline() {
      hostEl.classList.remove('is-pip', 'is-visible');
      hostEl.classList.add('is-hidden-probe');
    },
  });

  void controller.detect();
}

initNavigation();
const pageId = document.body.dataset.telemetryPage || 'disruptions';
void initTelemetryPage(pageId);
initDockedMiniPlayer();
