import { initNavigation } from './nav.js';
import { initSoundtrackPlayer } from './player.js';
import { initSnapshotTeaser } from './snapshot.js';
import { createLiveStreamController } from './stream.js';

initNavigation();
initSoundtrackPlayer();
void initSnapshotTeaser();

// Check live status in the background so the topbar badge stays accurate, then immediately clean up the hidden probe.
const probeHost = document.getElementById('music-status-probe');
if (probeHost) {
  let controller = null;
  controller = createLiveStreamController({
    hostEl: probeHost,
    onLive() {
      controller?.cleanup();
    },
    onOffline() {
      controller?.cleanup();
    },
  });
  void controller.detect();
}
