import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  CoordinatorService,
  OverlayPosition,
  type ViewerCommand,
} from '../gen/coordinator/v1/coordinator_pb';
import type { SlideId } from '../engine/slideRotation';
import type { MapLens } from '../engine/choropleth';

export interface CoordinatorOverlayState {
  visible: boolean;
  title: string;
  body: string;
  position: 'above_deck' | 'top_left' | 'top_right' | 'bottom_right' | 'top_center' | 'custom';
  expiresAt: number;
  accentColor: string;
  xPct: number;
  yPct: number;
}

export interface CoordinatorTrackState {
  id: string;
  title: string;
  genre: string;
  style: string;
  bpm: number;
  playing: boolean;
}

export interface CoordinatorRemoteState {
  connected: boolean;
  controlledSlide: SlideId | null;
  autoCyclePaused: boolean;
  mapLens: MapLens | 'auto' | null;
  cleanMode: boolean;
  verticalMode: boolean;
  showTrackOverlay: boolean;
  overlay: CoordinatorOverlayState | null;
  verticalOverlay: CoordinatorOverlayState | null;
  track: CoordinatorTrackState | null;
}

const VALID_SLIDES = new Set<string>([
  'disruptions',
  'warnings',
  'states',
  'flappiest',
  'ddos',
  'vulnerabilities',
  'countries',
  'rpki',
  'ipv6',
  'backbone',
]);

function mapOverlayPosition(pos: OverlayPosition): CoordinatorOverlayState['position'] {
  switch (pos) {
    case OverlayPosition.TOP_LEFT:
      return 'top_left';
    case OverlayPosition.TOP_RIGHT:
      return 'top_right';
    case OverlayPosition.BOTTOM_RIGHT:
      return 'bottom_right';
    case OverlayPosition.TOP_CENTER:
      return 'top_center';
    case OverlayPosition.CUSTOM:
      return 'custom';
    default:
      return 'above_deck';
  }
}

function parseCommand(cmd: ViewerCommand): Omit<CoordinatorRemoteState, 'connected'> {
  const view = cmd.view;
  const rawSlide = view?.activeSlide ?? '';
  const controlledSlide = VALID_SLIDES.has(rawSlide) ? (rawSlide as SlideId) : null;
  const rawLens = view?.mapLens ?? '';
  const mapLens =
    rawLens === 'live' ||
    rawLens === 'rpki' ||
    rawLens === 'ipv6' ||
    rawLens === 'volatility' ||
    rawLens === 'backbone' ||
    rawLens === 'auto'
      ? rawLens
      : null;

  const overlay = cmd.overlay
    ? {
        visible: cmd.overlay.visible,
        title: cmd.overlay.title,
        body: cmd.overlay.body,
        position: mapOverlayPosition(cmd.overlay.position),
        expiresAt: Number(cmd.overlay.expiresAt),
        accentColor: cmd.overlay.accentColor || '#5fd4ff',
        xPct: Number.isFinite(cmd.overlay.xPct) ? cmd.overlay.xPct : 50,
        yPct: Number.isFinite(cmd.overlay.yPct) ? cmd.overlay.yPct : 75,
      }
    : null;

  const verticalOverlay = cmd.verticalOverlay
    ? {
        visible: cmd.verticalOverlay.visible,
        title: cmd.verticalOverlay.title,
        body: cmd.verticalOverlay.body,
        position: mapOverlayPosition(cmd.verticalOverlay.position),
        expiresAt: Number(cmd.verticalOverlay.expiresAt),
        accentColor: cmd.verticalOverlay.accentColor || '#5fd4ff',
        xPct: Number.isFinite(cmd.verticalOverlay.xPct) ? cmd.verticalOverlay.xPct : 50,
        yPct: Number.isFinite(cmd.verticalOverlay.yPct) ? cmd.verticalOverlay.yPct : 75,
      }
    : null;

  const track = cmd.currentTrack?.title
    ? {
        id: cmd.currentTrack.id,
        title: cmd.currentTrack.title,
        genre: cmd.currentTrack.genre,
        style: cmd.currentTrack.style,
        bpm: cmd.currentTrack.bpm,
        playing: cmd.audioPlaying,
      }
    : null;

  return {
    controlledSlide,
    autoCyclePaused: view ? !view.autoCycle : false,
    mapLens,
    cleanMode: view?.cleanMode ?? false,
    verticalMode: view?.verticalMode ?? false,
    showTrackOverlay: view ? view.showTrackOverlay : true,
    overlay,
    verticalOverlay,
    track,
  };
}

interface TelemetryProvider {
  getFps: () => number;
  getActiveSlide: () => string;
  getLastError: () => string;
}

/**
 * Resilient ConnectRPC client for CoordinatorService.
 * If the coordinator is offline or unreachable, the map viewer continues working
 * completely normally and silently retries with exponential backoff.
 */
export class CoordinatorClient {
  private readonly endpoint: string;
  private readonly sessionId: string;
  private readonly mode: string;
  private readonly onState: (updater: (prev: CoordinatorRemoteState) => CoordinatorRemoteState) => void;
  private readonly telemetryProvider: TelemetryProvider;
  private abortController: AbortController | null = null;
  private initialTelemetryTimer: number | null = null;
  private telemetryTimer: number | null = null;
  private stopped = false;

  constructor(
    endpoint: string,
    sessionId: string,
    mode: string,
    onState: (updater: (prev: CoordinatorRemoteState) => CoordinatorRemoteState) => void,
    telemetryProvider: TelemetryProvider,
  ) {
    this.endpoint = endpoint;
    this.sessionId = sessionId;
    this.mode = mode;
    this.onState = onState;
    this.telemetryProvider = telemetryProvider;
  }

  start(): void {
    this.stopped = false;
    const transport = createConnectTransport({
      baseUrl: this.endpoint,
      useBinaryFormat: false,
    });
    const client = createClient(CoordinatorService, transport);

    void this.runCommandStream(client);

    // Ephemeral preview screenshot captures subscribe to layout/overlay state only
    // and never report telemetry or appear as active viewers.
    if (this.mode === 'preview') {
      return;
    }

    const sendTelemetry = () => {
      if (this.stopped) return;
      const perfMem = (performance as Performance & {
        memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
      }).memory;
      void client
        .reportViewerTelemetry({
          sessionId: this.sessionId,
          ready: true,
          fps: this.telemetryProvider.getFps(),
          jsHeapUsedBytes: BigInt(Math.round(perfMem?.usedJSHeapSize ?? 0)),
          jsHeapLimitBytes: BigInt(Math.round(perfMem?.jsHeapSizeLimit ?? 0)),
          activeSlide: this.telemetryProvider.getActiveSlide(),
          lastError: this.telemetryProvider.getLastError(),
          timestamp: BigInt(Math.floor(Date.now() / 1000)),
        })
        .catch(() => {
          // Silently ignore while coordinator is offline
        });
    };

    this.initialTelemetryTimer = window.setTimeout(sendTelemetry, 1000);
    this.telemetryTimer = window.setInterval(sendTelemetry, 5000);
  }

  stop(): void {
    this.stopped = true;
    this.abortController?.abort();
    if (this.initialTelemetryTimer !== null) {
      window.clearTimeout(this.initialTelemetryTimer);
      this.initialTelemetryTimer = null;
    }
    if (this.telemetryTimer !== null) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  private async runCommandStream(
    client: ReturnType<typeof createClient<typeof CoordinatorService>>,
  ): Promise<void> {
    let backoffMs = 2000;
    while (!this.stopped) {
      this.abortController = new AbortController();
      try {
        const stream = client.subscribeViewerCommands(
          { sessionId: this.sessionId, mode: this.mode },
          { signal: this.abortController.signal },
        );
        for await (const cmd of stream) {
          if (this.stopped) break;
          backoffMs = 2000;
          if (cmd.reload) {
            window.location.reload();
            return;
          }
          const parsed = parseCommand(cmd);
          this.onState(() => ({
            connected: true,
            ...parsed,
          }));
        }
      } catch {
        // Coordinator unreachable; keep viewer running normally and retry periodically
      }

      if (this.stopped) break;
      this.onState((prev) => (prev.connected ? { ...prev, connected: false } : prev));
      await new Promise((r) => window.setTimeout(r, backoffMs));
      backoffMs = Math.min(30_000, Math.round(backoffMs * 1.6));
    }
  }
}
