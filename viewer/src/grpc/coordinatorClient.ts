import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  CoordinatorService,
  OverlayPosition,
  ViewerClientMessageSchema,
  type ViewerClientMessage,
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

export interface CoordinatorPollOption {
  text: string;
  votes: number;
}

export interface CoordinatorPollState {
  id: string;
  category: string;
  phase: 'idle' | 'open' | 'reveal';
  question: string;
  options: CoordinatorPollOption[];
  correctIndex: number;
  answerHeadline: string;
  answerDetail: string;
  totalVotes: number;
  openedAt: number;
  closesAt: number;
  revealUntil: number;
  nextPollAt: number;
  youtubeActive: boolean;
  twitchActive: boolean;
}

export type GuestLayoutMode = 'map_only' | 'camera_pip' | 'map_pip' | 'camera_full';
export type GuestPipCorner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';

export interface CoordinatorGuestFeedState {
  active: boolean;
  layout: GuestLayoutMode;
  pipCorner: GuestPipCorner;
  pipScalePct: number;
  label: string;
  mirror: boolean;
  audioMuted: boolean;
  videoActive: boolean;
  audioActive: boolean;
  publisherId: string;
  connectedViewers: number;
  showHudOnFull: boolean;
}

export interface CoordinatorGuestSignal {
  publisherId: string;
  viewerSessionId: string;
  kind: string;
  payloadJson: string;
}

export interface CoordinatorRemoteState {
  connected: boolean;
  controlledSlide: SlideId | null;
  autoCyclePaused: boolean;
  mapLens: MapLens | 'auto' | null;
  disabledSlides: SlideId[];
  cleanMode: boolean;
  verticalMode: boolean;
  showTrackOverlay: boolean;
  overlay: CoordinatorOverlayState | null;
  verticalOverlay: CoordinatorOverlayState | null;
  track: CoordinatorTrackState | null;
  activePoll: CoordinatorPollState | null;
  guestFeed: CoordinatorGuestFeedState | null;
}

const VALID_SLIDES = new Set<string>([
  'disruptions',
  'warnings',
  'states',
  'flappiest',
  'ddos',
  'seizures',
  'latency',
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
    rawLens === 'seizures' ||
    rawLens === 'latency' ||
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

  const rawPoll = cmd.activePoll;
  const activePoll: CoordinatorPollState | null =
    rawPoll && (rawPoll.phase === 'open' || rawPoll.phase === 'reveal')
      ? {
          id: rawPoll.id,
          category: rawPoll.category,
          phase: rawPoll.phase,
          question: rawPoll.question,
          options: rawPoll.options.map((o) => ({ text: o.text, votes: o.votes })),
          correctIndex: rawPoll.correctIndex,
          answerHeadline: rawPoll.answerHeadline,
          answerDetail: rawPoll.answerDetail,
          totalVotes: rawPoll.totalVotes,
          openedAt: Number(rawPoll.openedAt),
          closesAt: Number(rawPoll.closesAt),
          revealUntil: Number(rawPoll.revealUntil),
          nextPollAt: Number(rawPoll.nextPollAt),
          youtubeActive: rawPoll.youtubeActive,
          twitchActive: rawPoll.twitchActive,
        }
      : null;

  const rawGuest = cmd.guestFeed;
  const guestLayout: GuestLayoutMode =
    rawGuest?.layout === 'map_only' ||
    rawGuest?.layout === 'camera_pip' ||
    rawGuest?.layout === 'map_pip' ||
    rawGuest?.layout === 'camera_full'
      ? rawGuest.layout
      : 'camera_pip';
  const guestCorner: GuestPipCorner =
    rawGuest?.pipCorner === 'top_left' ||
    rawGuest?.pipCorner === 'top_right' ||
    rawGuest?.pipCorner === 'bottom_left' ||
    rawGuest?.pipCorner === 'bottom_right'
      ? rawGuest.pipCorner
      : 'bottom_right';
  const guestFeed: CoordinatorGuestFeedState | null = rawGuest
    ? {
        active: rawGuest.active,
        layout: guestLayout,
        pipCorner: guestCorner,
        pipScalePct: rawGuest.pipScalePct || 28,
        label: rawGuest.label || '',
        mirror: rawGuest.mirror,
        audioMuted: rawGuest.audioMuted,
        videoActive: rawGuest.videoActive,
        audioActive: rawGuest.audioActive,
        publisherId: rawGuest.publisherId || '',
        connectedViewers: rawGuest.connectedViewers ?? 0,
        showHudOnFull: rawGuest.showHudOnFull,
      }
    : null;

  const disabledSlides: SlideId[] = Array.isArray(view?.disabledSlides)
    ? view.disabledSlides.filter((s): s is SlideId => VALID_SLIDES.has(s))
    : [];

  return {
    controlledSlide,
    autoCyclePaused: view ? !view.autoCycle : false,
    mapLens,
    disabledSlides,
    cleanMode: view?.cleanMode ?? false,
    verticalMode: view?.verticalMode ?? false,
    showTrackOverlay: view ? view.showTrackOverlay : true,
    overlay,
    verticalOverlay,
    track,
    activePoll,
    guestFeed,
  };
}

interface TelemetryProvider {
  getFps: () => number;
  getActiveSlide: () => string;
  getLastError: () => string;
}

/**
 * Resilient ConnectRPC client for CoordinatorService using ConnectRPC's
 * bidirectional WebSocket streaming RPC (`ViewerChannel`), so commands and
 * periodic browser telemetry share a single persistent WebSocket connection.
 * If the coordinator is offline or unreachable, the map viewer continues working
 * completely normally and silently retries with exponential backoff.
 */
function detectViewerBuildId(): string {
  if (typeof document === 'undefined') return '';
  const el = document.querySelector('script[src*="assets/index-"]');
  const src = el?.getAttribute('src') ?? '';
  const idx = src.indexOf('assets/');
  if (idx === -1) return '';
  return src.slice(idx + 'assets/'.length).split('?')[0] ?? '';
}

export class CoordinatorClient {
  private readonly endpoint: string;
  private readonly sessionId: string;
  private readonly mode: string;
  private readonly onState: (updater: (prev: CoordinatorRemoteState) => CoordinatorRemoteState) => void;
  private readonly telemetryProvider: TelemetryProvider;
  private readonly onGuestSignal?: (signal: CoordinatorGuestSignal) => void;
  private abortController: AbortController | null = null;
  private initialTelemetryTimer: number | null = null;
  private telemetryTimer: number | null = null;
  private closeRequestStream: (() => void) | null = null;
  private pushRequest: ((init: MessageInitShape<typeof ViewerClientMessageSchema>) => void) | null = null;
  private stopped = false;

  constructor(
    endpoint: string,
    sessionId: string,
    mode: string,
    onState: (updater: (prev: CoordinatorRemoteState) => CoordinatorRemoteState) => void,
    telemetryProvider: TelemetryProvider,
    onGuestSignal?: (signal: CoordinatorGuestSignal) => void,
  ) {
    this.endpoint = endpoint;
    this.sessionId = sessionId;
    this.mode = mode;
    this.onState = onState;
    this.telemetryProvider = telemetryProvider;
    this.onGuestSignal = onGuestSignal;
  }

  sendGuestSignal(signal: CoordinatorGuestSignal): void {
    if (this.stopped || !this.pushRequest) return;
    this.pushRequest({
      payload: {
        case: 'guestSignal',
        value: {
          publisherId: signal.publisherId,
          viewerSessionId: signal.viewerSessionId || this.sessionId,
          kind: signal.kind,
          payloadJson: signal.payloadJson,
        },
      },
    });
  }

  start(): void {
    this.stopped = false;
    const transport = createConnectTransport({
      baseUrl: this.endpoint,
      useBinaryFormat: false,
    });
    const client = createClient(CoordinatorService, transport);

    void this.runViewerChannel(client);
  }

  stop(): void {
    this.stopped = true;
    this.clearTelemetryTimers();
    this.pushRequest = null;
    this.closeRequestStream?.();
    this.closeRequestStream = null;
    this.abortController?.abort();
  }

  private clearTelemetryTimers(): void {
    if (this.initialTelemetryTimer !== null) {
      window.clearTimeout(this.initialTelemetryTimer);
      this.initialTelemetryTimer = null;
    }
    if (this.telemetryTimer !== null) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  private buildTelemetryMessage(): ViewerClientMessage {
    const perfMem = (performance as Performance & {
      memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
    }).memory;
    return create(ViewerClientMessageSchema, {
      payload: {
        case: 'telemetry',
        value: {
          sessionId: this.sessionId,
          ready: true,
          fps: this.telemetryProvider.getFps(),
          jsHeapUsedBytes: BigInt(Math.round(perfMem?.usedJSHeapSize ?? 0)),
          jsHeapLimitBytes: BigInt(Math.round(perfMem?.jsHeapSizeLimit ?? 0)),
          activeSlide: this.telemetryProvider.getActiveSlide(),
          lastError: this.telemetryProvider.getLastError(),
          timestamp: BigInt(Math.floor(Date.now() / 1000)),
        },
      },
    });
  }

  private createRequestQueue() {
    const buffer: ViewerClientMessage[] = [];
    let waiting: ((res: IteratorResult<ViewerClientMessage>) => void) | null = null;
    let closed = false;

    const push = (init: MessageInitShape<typeof ViewerClientMessageSchema>) => {
      if (closed) return;
      const msg = create(ViewerClientMessageSchema, init);
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: msg, done: false });
      } else {
        buffer.push(msg);
      }
    };

    const close = () => {
      if (closed) return;
      closed = true;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: undefined, done: true });
      }
    };

    const iterable: AsyncIterable<ViewerClientMessage> = {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<ViewerClientMessage>> {
            if (buffer.length > 0) {
              return Promise.resolve({ value: buffer.shift()!, done: false });
            }
            if (closed) {
              return Promise.resolve({ value: undefined, done: true });
            }
            return new Promise((resolve) => {
              waiting = resolve;
            });
          },
          return(): Promise<IteratorResult<ViewerClientMessage>> {
            close();
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };

    return { iterable, push, close };
  }

  private async runViewerChannel(
    client: ReturnType<typeof createClient<typeof CoordinatorService>>,
  ): Promise<void> {
    let backoffMs = 2000;
    while (!this.stopped) {
      this.abortController = new AbortController();
      const queue = this.createRequestQueue();
      this.closeRequestStream = queue.close;
      this.pushRequest = queue.push;

      // First message identifies this viewer session, mode, and bundle build ID over the bidi WebSocket.
      queue.push({
        payload: {
          case: 'hello',
          value: {
            sessionId: this.sessionId,
            mode: this.mode,
            buildId: detectViewerBuildId(),
          },
        },
      });

      // Ephemeral preview screenshot captures subscribe to layout/overlay state only
      // and never report telemetry or appear as active viewers.
      if (this.mode !== 'preview') {
        const pushTelemetry = () => {
          if (this.stopped) return;
          queue.push(this.buildTelemetryMessage());
        };
        this.initialTelemetryTimer = window.setTimeout(pushTelemetry, 1000);
        this.telemetryTimer = window.setInterval(pushTelemetry, 5000);
      }

      try {
        const stream = client.viewerChannel(queue.iterable, {
          signal: this.abortController.signal,
        });
        for await (const cmd of stream) {
          if (this.stopped) break;
          backoffMs = 2000;
          if (cmd.reload) {
            window.location.reload();
            return;
          }
          if (cmd.guestSignal && cmd.guestSignal.kind) {
            this.onGuestSignal?.({
              publisherId: cmd.guestSignal.publisherId || '',
              viewerSessionId: cmd.guestSignal.viewerSessionId || this.sessionId,
              kind: cmd.guestSignal.kind,
              payloadJson: cmd.guestSignal.payloadJson || '',
            });
            // Direct signaling-only packets omit `view` so we do not clobber HUD state.
            if (!cmd.view && !cmd.guestFeed) {
              continue;
            }
          }
          const parsed = parseCommand(cmd);
          this.onState(() => ({
            connected: true,
            ...parsed,
          }));
        }
      } catch {
        // Coordinator unreachable; keep viewer running normally and retry periodically
      } finally {
        this.clearTelemetryTimers();
        queue.close();
        if (this.closeRequestStream === queue.close) {
          this.closeRequestStream = null;
          this.pushRequest = null;
        }
      }

      if (this.stopped) break;
      this.onState((prev) => (prev.connected ? { ...prev, connected: false } : prev));
      await new Promise((r) => window.setTimeout(r, backoffMs));
      backoffMs = Math.min(30_000, Math.round(backoffMs * 1.6));
    }
  }
}
