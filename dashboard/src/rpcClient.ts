import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  CaptureEngine,
  CaptureMode,
  CoordinatorService,
  DashboardClientMessageSchema,
  OutputState,
  OverlayPosition,
  PipPosition,
  type AudioState,
  type BrowserSessionStatus,
  type ChatMessage,
  type ChatNotifyConfig,
  type CollectorHealth,
  type ConfiguredOutput,
  type CoordinatorStatus,
  type DailyPost,
  type DailyScheduleConfig,
  type DashboardClientMessage,
  type DualPreviewMeta,
  type EventLogEntry,
  type GuestFeedConfig,
  type OutputStatus,
  type OverlayMessageConfig,
  type PipConfig,
  type PollConfig,
  type ActivePollState,
  type PreviewMeta,
  type QueueMetric,
  type ResourceSlice,
  type StreamKeysStatus,
  type StreamMetadataConfig,
  type SystemStatus,
  type TimelapseScheduleConfig,
  type TimelapseStatus,
  type TrackInfo,
  type ViewerSessionInfo,
  type ViewState,
} from '../../viewer/src/gen/coordinator/v1/coordinator_pb';

const transport = createConnectTransport({
  baseUrl: '',
});

export const coordinatorClient = createClient(CoordinatorService, transport);

// --- Proto <-> Dashboard view-model converters (preserves exact camel/snake shapes used by DOM renderer) ---

function outputStateLabel(s: OutputState): string {
  switch (s) {
    case OutputState.STARTING:
      return 'Starting';
    case OutputState.RUNNING:
      return 'Running';
    case OutputState.RECONNECTING:
      return 'Reconnecting';
    case OutputState.ERROR:
      return 'Error';
    default:
      return 'Stopped';
  }
}

function captureEngineLabel(e: CaptureEngine): string {
  switch (e) {
    case CaptureEngine.GSTREAMER_WPE:
      return 'GstreamerWpe';
    case CaptureEngine.CAGE_CHROMIUM:
      return 'CageChromium';
    case CaptureEngine.MACOS_SCK_VT:
      return 'MacosSckVt';
    case CaptureEngine.CHROME_FFMPEG:
      return 'ChromeFfmpeg';
    case CaptureEngine.WAYLAND_DMABUF:
      return 'WaylandDmabuf';
    case CaptureEngine.FAKE:
      return 'Fake';
    default:
      return 'ChromeFfmpeg';
  }
}

function captureModeLabel(m: CaptureMode): string {
  return m === CaptureMode.FAKE ? 'Fake' : 'Browser';
}

function overlayPosToString(p: OverlayPosition): string {
  switch (p) {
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

function stringToOverlayPos(s: string): OverlayPosition {
  switch (s) {
    case 'top_left':
      return OverlayPosition.TOP_LEFT;
    case 'top_right':
      return OverlayPosition.TOP_RIGHT;
    case 'bottom_right':
      return OverlayPosition.BOTTOM_RIGHT;
    case 'top_center':
      return OverlayPosition.TOP_CENTER;
    case 'custom':
      return OverlayPosition.CUSTOM;
    default:
      return OverlayPosition.ABOVE_DECK;
  }
}

function pipPosToString(p: PipPosition): string {
  switch (p) {
    case PipPosition.TOP_LEFT:
      return 'top_left';
    case PipPosition.BOTTOM_RIGHT:
      return 'bottom_right';
    case PipPosition.BOTTOM_LEFT:
      return 'bottom_left';
    case PipPosition.CUSTOM:
      return 'custom';
    default:
      return 'top_right';
  }
}

function stringToPipPos(s: string): PipPosition {
  switch (s) {
    case 'top_left':
      return PipPosition.TOP_LEFT;
    case 'bottom_right':
      return PipPosition.BOTTOM_RIGHT;
    case 'bottom_left':
      return PipPosition.BOTTOM_LEFT;
    case 'custom':
      return PipPosition.CUSTOM;
    default:
      return PipPosition.TOP_RIGHT;
  }
}

function mapTrack(t?: TrackInfo) {
  if (!t) return null;
  return {
    id: t.id,
    title: t.title,
    genre: t.genre,
    style: t.style,
    bpm: t.bpm,
    duration_sec: t.durationSec,
    file_path: t.filePath,
  };
}

function mapAudio(a?: AudioState) {
  const playlist = (a?.playlist ?? []).map((t) => mapTrack(t)!);
  const curId = a?.currentTrack?.id || '';
  const nxtId = a?.nextTrack?.id || '';
  const curIdx = curId ? Math.max(0, playlist.findIndex((t) => t.id === curId)) : 0;
  const nxtIdx = nxtId ? Math.max(0, playlist.findIndex((t) => t.id === nxtId)) : 0;
  return {
    playing: !!a?.playing,
    volume: a?.volume ?? 0.85,
    shuffle: !!a?.shuffle,
    crossfade_ms: a?.crossfadeMs ?? 3500,
    current_index: curIdx,
    next_index: nxtIdx,
    position_sec: a?.positionSec ?? 0,
    level_db: a?.levelDb ?? -96,
    playlist,
  };
}

function mapResourceSlices(slices?: ResourceSlice[]) {
  return (slices ?? []).map((sl) => ({
    id: sl.id,
    label: sl.label,
    percent: sl.percent,
  }));
}

function mapSystem(s?: SystemStatus) {
  return {
    cpu_percent: s?.cpuPercent ?? 0,
    memory_used_bytes: Number(s?.memoryUsedBytes ?? 0n),
    memory_total_bytes: Number(s?.memoryTotalBytes ?? 0n),
    gpu_percent: s?.gpuPercent ?? 0,
    gpu_temp_c: s?.gpuTempC ?? 0,
    gpu_vram_used_bytes: Number(s?.gpuVramUsedBytes ?? 0n),
    gpu_vram_total_bytes: Number(s?.gpuVramTotalBytes ?? 0n),
    gpu_name: s?.gpuName ?? '',
    hostname: s?.hostname ?? '',
    os: s?.os ?? '',
    uptime_seconds: Number(s?.uptimeSeconds ?? 0n),
    disk_used_bytes: Number(s?.diskUsedBytes ?? 0n),
    disk_total_bytes: Number(s?.diskTotalBytes ?? 0n),
    cpu_breakdown: mapResourceSlices(s?.cpuBreakdown),
    gpu_breakdown: mapResourceSlices(s?.gpuBreakdown),
    memory_breakdown: mapResourceSlices(s?.memoryBreakdown),
  };
}

function mapCollector(c?: CollectorHealth) {
  return {
    url: c?.url ?? '',
    reachable: !!c?.reachable,
    loading_historical: !!c?.loadingHistorical,
    latency_ms: c?.latencyMs ?? 0,
    messages_per_second: c?.messagesPerSecond ?? 0,
    ipv4_prefix_count: c?.ipv4PrefixCount ?? 0,
    ipv6_prefix_count: c?.ipv6PrefixCount ?? 0,
    asn_count: c?.asnCount ?? 0,
    max_lag_seconds: c?.maxLagSeconds ?? 0,
    last_checked_at: Number(c?.lastCheckedAt ?? 0n),
    last_ok_at: Number(c?.lastOkAt ?? 0n),
    last_error: c?.lastError ?? '',
  };
}

function mapQueue(q: QueueMetric) {
  return {
    id: q.id,
    label: q.label,
    group: q.group,
    current: Number(q.current),
    capacity: Number(q.capacity),
    unit: q.unit || 'items',
  };
}

function mapOutput(o: OutputStatus) {
  return {
    id: o.id,
    kind: o.kind || 'fake',
    name: o.name,
    variant: o.variant || 'standard',
    visibility: o.visibility || 'public',
    state: outputStateLabel(o.state),
    resolution: o.resolution,
    fps: o.fps,
    target_fps: o.targetFps || o.fps,
    bitrate_kbps: o.bitrateKbps,
    speed: o.speed,
    dropped_frames: Number(o.droppedFrames),
    recent_dropped_frames: Number(o.recentDroppedFrames),
    started_at: Number(o.startedAt),
    last_error: o.lastError,
    key_configured: o.keyConfigured,
    target_summary: o.targetSummary,
    last_command: o.lastCommand,
    last_exit_code: o.lastExitCode ?? null,
    recent_logs: [...o.recentLogs],
    in_standby_slate: o.inStandbySlate,
    lagging: o.lagging,
    lag_reason: o.lagReason,
    live_url: o.liveUrl,
    viewer_count: o.viewerCount,
    platform_status: o.platformStatus,
    platform_health: o.platformHealth,
    queues: (o.queues ?? []).map(mapQueue),
  };
}

function mapConfiguredOutput(c: ConfiguredOutput) {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    resolution: c.resolution,
    fps: c.fps,
    bitrate_kbps: c.bitrateKbps,
    variant: c.variant,
    target_url: c.targetUrl,
    visibility: c.visibility,
  };
}

function mapView(v?: ViewState) {
  return {
    active_slide: v?.activeSlide ?? '',
    auto_cycle: v ? v.autoCycle : true,
    map_lens: v?.mapLens ?? 'auto',
    clean_mode: !!v?.cleanMode,
    vertical_mode: !!v?.verticalMode,
    show_track_overlay: v ? v.showTrackOverlay : true,
    disabled_slides: Array.isArray(v?.disabledSlides) ? [...v.disabledSlides] : [],
  };
}

function mapOverlay(o?: OverlayMessageConfig) {
  return {
    visible: !!o?.visible,
    title: o?.title ?? '',
    body: o?.body ?? '',
    position: overlayPosToString(o?.position ?? OverlayPosition.ABOVE_DECK),
    expires_at: Number(o?.expiresAt ?? 0n),
    accent_color: o?.accentColor || '#5fd4ff',
    x_pct: Number.isFinite(o?.xPct) ? (o?.xPct ?? 50) : 50,
    y_pct: Number.isFinite(o?.yPct) ? (o?.yPct ?? 75) : 75,
    layout: o?.layout || 'normal',
  };
}

function mapPip(p?: PipConfig) {
  return {
    enabled: !!p?.enabled,
    url: p?.url ?? '',
    position: pipPosToString(p?.position ?? PipPosition.TOP_RIGHT),
    x: p?.x ?? 2760,
    y: p?.y ?? 120,
    width: p?.width ?? 960,
    height: p?.height ?? 540,
    opacity: p?.opacity ?? 1,
  };
}

function mapMetadata(m?: StreamMetadataConfig) {
  return {
    youtube_title: m?.youtubeTitle ?? '',
    youtube_description: m?.youtubeDescription ?? '',
    youtube_tags: [...(m?.youtubeTags ?? [])],
    twitch_title: m?.twitchTitle ?? '',
    twitch_category: m?.twitchCategory ?? '',
    twitch_tags: [...(m?.twitchTags ?? [])],
    auto_like_youtube: m ? m.autoLikeYoutube : true,
    title_rotation_enabled: !!m?.titleRotationEnabled,
    title_rotation_minutes: m?.titleRotationMinutes || 60,
    rotating_titles: [...(m?.rotatingTitles ?? [])],
    schedule_rules: (m?.scheduleRules ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      trigger_type: r.triggerType,
      trigger_expr: r.triggerExpr,
      youtube_title: r.youtubeTitle,
      twitch_title: r.twitchTitle,
      enabled: r.enabled,
    })),
  };
}

function mapViewerSession(s: ViewerSessionInfo) {
  return {
    session_id: s.sessionId,
    mode: s.mode,
    is_stream: s.isStream,
    variant: s.variant,
    label: s.label,
    fps: s.fps,
    heap_bytes: Number(s.heapBytes),
    last_heartbeat_at: Number(s.lastHeartbeatAt),
    last_error: s.lastError,
    ready: s.ready,
    lagging: s.lagging,
    lag_reason: s.lagReason,
    build_id: s.buildId,
  };
}

function mapBrowser(b?: BrowserSessionStatus) {
  return {
    active_session_id: b?.activeSessionId ?? '',
    standby_session_id: b?.standbySessionId ?? '',
    active_started_at: Number(b?.activeStartedAt ?? 0n),
    switchover_interval_minutes: b?.switchoverIntervalMinutes ?? 360,
    switchover_in_progress: !!b?.switchoverInProgress,
    viewer_fps: b?.viewerFps ?? 0,
    viewer_heap_bytes: Number(b?.viewerHeapBytes ?? 0n),
    last_viewer_error: b?.lastViewerError ?? '',
    last_heartbeat_at: Number(b?.lastHeartbeatAt ?? 0n),
    capture_engine: captureEngineLabel(b?.captureEngine ?? CaptureEngine.CHROME_FFMPEG),
    capture_mode: captureModeLabel(b?.captureMode ?? CaptureMode.BROWSER),
    viewer_url: b?.viewerUrl ?? '',
    effective_viewer_url: b?.effectiveViewerUrl ?? '',
    hosted_viewer_ready: !!b?.hostedViewerReady,
    viewer_connected: !!b?.viewerConnected,
    viewer_count: b?.viewerCount ?? 0,
    stream_viewer_count: b?.streamViewerCount ?? 0,
    browser_viewer_count: b?.browserViewerCount ?? 0,
    sessions: (b?.sessions ?? []).map(mapViewerSession),
    streamer_connected: !!b?.streamerConnected,
    streamer_pid: b?.streamerPid ?? null,
    streamer_outdated: !!b?.streamerOutdated,
    viewer_build_id: b?.viewerBuildId ?? '',
    viewer_outdated: !!b?.viewerOutdated,
  };
}

function mapKeys(k?: StreamKeysStatus) {
  return {
    youtube_key_set: !!k?.youtubeKeySet,
    twitch_key_set: !!k?.twitchKeySet,
    youtube_oauth_set: !!k?.youtubeOauthSet,
    youtube_refresh_set: !!k?.youtubeRefreshSet,
    youtube_client_configured: !!k?.youtubeClientConfigured,
    twitch_oauth_set: !!k?.twitchOauthSet,
    twitch_refresh_set: !!k?.twitchRefreshSet,
    twitch_client_configured: !!k?.twitchClientConfigured,
    youtube_channel_id: k?.youtubeChannelId ?? '',
    youtube_channel_title: k?.youtubeChannelTitle ?? '',
    twitch_channel: k?.twitchChannel ?? '',
    file_output_path: k?.fileOutputPath ?? '',
  };
}

function mapPreview(p?: PreviewMeta) {
  return {
    available: !!p?.available,
    captured_at: Number(p?.capturedAt ?? 0n),
    source: p?.source ?? '',
    interval_sec: p?.intervalSec ?? 1,
    last_error: p?.lastError ?? '',
  };
}

function mapDualPreview(d?: DualPreviewMeta) {
  return {
    horizontal: mapPreview(d?.horizontal),
    vertical: mapPreview(d?.vertical),
  };
}

function mapDailySchedule(s?: DailyScheduleConfig) {
  return {
    publishing_enabled: !!s?.publishingEnabled,
    auto_publish: !!s?.autoPublish,
    publish_hour_utc: s?.publishHourUtc ?? 23,
    publish_youtube: s ? s.publishYoutube : false,
    publish_twitch: s ? s.publishTwitch : true,
    webhook_url: s?.webhookUrl ?? '',
  };
}

function mapPollConfig(c?: PollConfig) {
  return {
    enabled: c ? !!c.enabled : true,
    interval_minutes: c?.intervalMinutes || 30,
    duration_seconds: c?.durationSeconds || 300,
    reveal_seconds: c?.revealSeconds || 30,
    post_youtube: c ? !!c.postYoutube : true,
    post_twitch: c ? !!c.postTwitch : true,
  };
}

function mapChatNotify(c?: ChatNotifyConfig) {
  return {
    enabled: !!c?.enabled,
    ntfy_url: c?.ntfyUrl ?? '',
    notify_youtube: c ? !!c.notifyYoutube : true,
    notify_twitch: c ? !!c.notifyTwitch : true,
    ignore_commands: c ? !!c.ignoreCommands : true,
    cooldown_seconds: c?.cooldownSeconds ?? 10,
    token_set: !!c?.tokenSet,
    notify_stream_errors: c ? !!c.notifyStreamErrors : true,
  };
}

function mapGuestFeed(g?: GuestFeedConfig) {
  return {
    active: !!g?.active,
    layout: g?.layout || 'camera_pip',
    pip_corner: g?.pipCorner || 'bottom_right',
    pip_scale_pct: g?.pipScalePct || 28,
    label: g?.label ?? 'Kevin',
    mirror: !!g?.mirror,
    duck_db: typeof g?.duckDb === 'number' ? g.duckDb : -14,
    mic_gain: typeof g?.micGain === 'number' && g.micGain > 0 ? g.micGain : 1.0,
    audio_delay_ms: g?.audioDelayMs ?? 150,
    audio_muted: !!g?.audioMuted,
    video_active: !!g?.videoActive,
    audio_active: !!g?.audioActive,
    publisher_id: g?.publisherId ?? '',
    connected_viewers: g?.connectedViewers ?? 0,
    show_hud_on_full: g ? !!g.showHudOnFull : true,
  };
}

function mapActivePoll(p?: ActivePollState) {
  return {
    id: p?.id ?? '',
    category: p?.category ?? '',
    phase: p?.phase || 'idle',
    question: p?.question ?? '',
    options: (p?.options ?? []).map((o) => ({ text: o.text, votes: o.votes })),
    correct_index: p?.correctIndex ?? 0,
    answer_headline: p?.answerHeadline ?? '',
    answer_detail: p?.answerDetail ?? '',
    total_votes: p?.totalVotes ?? 0,
    opened_at: Number(p?.openedAt ?? 0n),
    closes_at: Number(p?.closesAt ?? 0n),
    reveal_until: Number(p?.revealUntil ?? 0n),
    next_poll_at: Number(p?.nextPollAt ?? 0n),
    youtube_active: !!p?.youtubeActive,
    twitch_active: !!p?.twitchActive,
  };
}

function mapTimelapseSchedule(s?: TimelapseScheduleConfig) {
  return {
    enabled: !!s?.enabled,
    hour_utc: s?.hourUtc ?? 0,
    auto_upload: !!s?.autoUpload,
    privacy: s?.privacy || 'unlisted',
    hours: s?.hours || 24,
    duration_sec: s?.durationSec || 45,
  };
}

function mapTimelapseStatus(s?: TimelapseStatus) {
  return {
    state: s?.state || 'idle',
    progress_pct: s?.progressPct ?? 0,
    status_message: s?.statusMessage ?? '',
    last_file_name: s?.lastFileName ?? '',
    last_file_size_bytes: Number(s?.lastFileSizeBytes ?? 0n),
    last_rendered_at: Number(s?.lastRenderedAt ?? 0n),
    last_duration_sec: s?.lastDurationSec ?? 45,
    last_hours: s?.lastHours ?? 24,
    last_youtube_url: s?.lastYoutubeUrl ?? '',
    last_error: s?.lastError ?? '',
    dry_run: !!s?.dryRun,
  };
}

function mapChat(m: ChatMessage) {
  return {
    id: m.id,
    platform: m.platform,
    author: m.author,
    author_badge: m.authorBadge,
    text: m.text,
    timestamp: Number(m.timestamp),
    is_command: m.isCommand,
  };
}

function mapEvent(e: EventLogEntry) {
  return {
    id: Number(e.id),
    timestamp: Number(e.timestamp),
    category: e.category,
    level: e.level,
    actor: e.actor,
    message: e.message,
    details_json: e.detailsJson,
  };
}

function mapDailyPost(p: DailyPost) {
  let outcome: any = null;
  if (p.outcomeJson) {
    try {
      outcome = JSON.parse(p.outcomeJson);
    } catch {
      outcome = null;
    }
  }
  return {
    post: {
      id: p.id,
      date: p.date,
      title: p.title,
      youtube_post: p.youtubePost,
      twitch_post: p.twitchPost,
      highlighted_events: [...p.highlightedEvents],
      published: p.published,
      created_at: Number(p.createdAt),
      worth_publishing: p.worthPublishing,
      skip_reason: p.skipReason || null,
    },
    outcome,
  };
}

function mapStatus(st: CoordinatorStatus) {
  return {
    timestamp: Number(st.timestamp),
    system: mapSystem(st.system),
    collector: mapCollector(st.collector),
    outputs: st.outputs.map(mapOutput),
    configured_outputs: st.configuredOutputs.map(mapConfiguredOutput),
    audio: mapAudio(st.audio),
    view: mapView(st.view),
    overlay: mapOverlay(st.overlay),
    vertical_overlay: mapOverlay(st.verticalOverlay),
    pip: mapPip(st.pip),
    metadata: mapMetadata(st.metadata),
    browser: mapBrowser(st.browser),
    keys: mapKeys(st.keys),
    daily_schedule: mapDailySchedule(st.dailySchedule),
    timelapse_schedule: mapTimelapseSchedule(st.timelapseSchedule),
    timelapse_status: mapTimelapseStatus(st.timelapseStatus),
    preview: mapPreview(st.preview),
    previews: mapDualPreview(st.previews),
    public_hostname: st.publicHostname,
    public_origin: st.publicOrigin,
    queues: (st.queues ?? []).map(mapQueue),
    poll_config: mapPollConfig(st.pollConfig),
    active_poll: mapActivePoll(st.activePoll),
    chat_notify: mapChatNotify(st.chatNotify),
    guest_feed: mapGuestFeed(st.guestFeed),
  };
}

export interface DashboardStreamCallbacks {
  getInitialLogCategory: () => string;
  onSnapshot: (data: { status: ReturnType<typeof mapStatus>; chat: ReturnType<typeof mapChat>[]; events: ReturnType<typeof mapEvent>[] }) => void;
  onStatus: (status: ReturnType<typeof mapStatus>) => void;
  onChatMessage: (msg: ReturnType<typeof mapChat>) => void;
  onEventLog: (entry: ReturnType<typeof mapEvent>) => void;
  onEventSnapshot: (events: ReturnType<typeof mapEvent>[]) => void;
  onDisconnect: () => void;
}

/**
 * Persistent bidirectional ConnectRPC WebSocket stream (`DashboardChannel`)
 * for real-time status, chat messages, and event log updates without polling.
 */
export class DashboardStream {
  private readonly cb: DashboardStreamCallbacks;
  private abortController: AbortController | null = null;
  private pushFn: ((init: MessageInitShape<typeof DashboardClientMessageSchema>) => void) | null = null;
  private closeQueueFn: (() => void) | null = null;
  private reconnectWake: (() => void) | null = null;
  private connected = false;
  private stopped = false;

  constructor(cb: DashboardStreamCallbacks) {
    this.cb = cb;
  }

  start(): void {
    if (!this.stopped && this.abortController) return;
    this.stopped = false;
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    this.closeQueueFn?.();
    this.closeQueueFn = null;
    this.pushFn = null;
    this.abortController?.abort();
    this.reconnectWake?.();
  }

  isConnected(): boolean {
    return this.connected && this.pushFn !== null;
  }

  requestStatus(): boolean {
    if (!this.isConnected()) return false;
    this.pushFn!({ payload: { case: 'requestStatus', value: true } });
    return true;
  }

  setLogCategory(category: string): boolean {
    if (!this.isConnected()) return false;
    this.pushFn!({ payload: { case: 'setLogCategory', value: category } });
    return true;
  }

  reconnectNow(): void {
    this.reconnectWake?.();
  }

  private createRequestQueue() {
    const buffer: DashboardClientMessage[] = [];
    let waiting: ((res: IteratorResult<DashboardClientMessage>) => void) | null = null;
    let closed = false;

    const push = (init: MessageInitShape<typeof DashboardClientMessageSchema>) => {
      if (closed) return;
      const msg = create(DashboardClientMessageSchema, init);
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

    const iterable: AsyncIterable<DashboardClientMessage> = {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<DashboardClientMessage>> {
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
          return(): Promise<IteratorResult<DashboardClientMessage>> {
            close();
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };

    return { iterable, push, close };
  }

  private async run(): Promise<void> {
    let backoffMs = 1000;
    while (!this.stopped) {
      this.abortController = new AbortController();
      const queue = this.createRequestQueue();
      this.pushFn = queue.push;
      this.closeQueueFn = queue.close;

      queue.push({
        payload: {
          case: 'subscribe',
          value: {
            chatLimit: 100,
            eventLimit: 150,
            logCategory: this.cb.getInitialLogCategory(),
          },
        },
      });

      try {
        const stream = coordinatorClient.dashboardChannel(queue.iterable, {
          signal: this.abortController.signal,
        });
        for await (const ev of stream) {
          if (this.stopped) break;
          backoffMs = 1000;
          this.connected = true;
          switch (ev.payload.case) {
            case 'snapshot': {
              const snap = ev.payload.value;
              if (snap.status) {
                this.cb.onSnapshot({
                  status: mapStatus(snap.status),
                  chat: snap.chatMessages.map(mapChat),
                  events: snap.events.map(mapEvent),
                });
              }
              break;
            }
            case 'status':
              this.cb.onStatus(mapStatus(ev.payload.value));
              break;
            case 'chatMessage':
              this.cb.onChatMessage(mapChat(ev.payload.value));
              break;
            case 'eventLog':
              this.cb.onEventLog(mapEvent(ev.payload.value));
              break;
            case 'eventSnapshot':
              this.cb.onEventSnapshot(ev.payload.value.entries.map(mapEvent));
              break;
          }
        }
      } catch {
        // Reconnect with backoff
      } finally {
        this.connected = false;
        queue.close();
        if (this.pushFn === queue.push) this.pushFn = null;
        if (this.closeQueueFn === queue.close) this.closeQueueFn = null;
      }

      if (this.stopped) break;
      this.cb.onDisconnect();
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          this.reconnectWake = null;
          resolve();
        }, backoffMs);
        this.reconnectWake = () => {
          window.clearTimeout(timer);
          this.reconnectWake = null;
          resolve();
        };
      });
      backoffMs = Math.min(15_000, Math.round(backoffMs * 1.6));
    }
  }
}

// --- High-level typed RPC facade over the generated ConnectRPC client ---

export const rpc = {
  async getStatus() {
    const res = await coordinatorClient.getStatus({});
    return mapStatus(res);
  },

  async getChatHistory(limit = 100) {
    const res = await coordinatorClient.getChatHistory({ limit });
    return res.messages.map(mapChat);
  },

  async getEventLog(limit = 150, category = '') {
    const res = await coordinatorClient.getEventLog({ limit, category });
    return res.entries.map(mapEvent);
  },

  async capturePreview() {
    const res = await coordinatorClient.capturePreview({});
    return mapDualPreview(res);
  },

  async outputAction(id: string, action: string) {
    if (action === 'start') {
      const res = await coordinatorClient.startOutput({ id });
      return { ok: res.ok, message: res.message };
    }
    if (action === 'stop') {
      const res = await coordinatorClient.stopOutput({ id });
      return { ok: res.ok, message: res.message };
    }
    if (action === 'restart') {
      const res = await coordinatorClient.restartOutput({ id });
      return { ok: res.ok, message: res.message };
    }
    if (action === 'end-broadcast') {
      const res = await coordinatorClient.endOutputBroadcast({ id });
      return { ok: res.ok, message: res.message };
    }
    throw new Error(`Unknown output action: ${action}`);
  },

  async createOutput(payload: {
    name: string;
    kind: string;
    variant: string;
    resolution: string;
    fps: number;
    bitrate_kbps: number;
    visibility: string;
    target_url: string;
    stream_key?: string;
  }) {
    const res = await coordinatorClient.createOutput({
      id: '',
      name: payload.name,
      kind: payload.kind,
      variant: payload.variant,
      resolution: payload.resolution,
      fps: payload.fps,
      bitrateKbps: payload.bitrate_kbps,
      visibility: payload.visibility,
      targetUrl: payload.target_url,
      streamKey: payload.stream_key,
    });
    return mapOutput(res);
  },

  async updateOutput(
    id: string,
    payload: {
      name: string;
      kind: string;
      variant: string;
      resolution: string;
      fps: number;
      bitrate_kbps: number;
      visibility: string;
      target_url: string;
      stream_key?: string;
    },
  ) {
    const res = await coordinatorClient.updateOutput({
      id,
      name: payload.name,
      kind: payload.kind,
      variant: payload.variant,
      resolution: payload.resolution,
      fps: payload.fps,
      bitrateKbps: payload.bitrate_kbps,
      visibility: payload.visibility,
      targetUrl: payload.target_url,
      streamKey: payload.stream_key,
    });
    return { ok: res.ok, message: res.message, was_running: res.wasRunning };
  },

  async deleteOutput(id: string) {
    const res = await coordinatorClient.deleteOutput({ id });
    return { ok: res.ok, message: res.message };
  },

  async provisionOutputKey(id: string) {
    const res = await coordinatorClient.provisionOutputKey({ id });
    return { ok: res.ok, message: res.message };
  },

  async updateOutputVisibility(id: string, visibility: string) {
    const res = await coordinatorClient.updateOutputVisibility({ id, visibility });
    return { ok: res.ok, visibility: res.visibility, message: res.message };
  },

  async updateNetworkConfig(publicHostname: string) {
    const res = await coordinatorClient.updateNetworkConfig({ publicHostname });
    return {
      ok: res.ok,
      public_hostname: res.publicHostname,
      public_origin: res.publicOrigin,
    };
  },

  async updateCaptureConfig(captureMode: string, captureEngine: string) {
    const res = await coordinatorClient.updateCaptureConfig({
      captureMode,
      captureEngine,
    });
    return mapBrowser(res);
  },

  async triggerBrowserSwitchover() {
    const res = await coordinatorClient.triggerBrowserSwitchover({});
    return { ok: res.ok, message: res.message };
  },

  async restartStreamer() {
    const res = await coordinatorClient.restartStreamer({});
    return { ok: res.ok, message: res.message };
  },

  async controlAudio(cmd: {
    action: string;
    volume?: number;
    track_id?: string;
    crossfade_ms?: number;
  }) {
    const res = await coordinatorClient.controlAudio({
      action: cmd.action,
      volume: cmd.volume,
      trackId: cmd.track_id,
      crossfadeMs: cmd.crossfade_ms,
    });
    return mapAudio(res);
  },

  async controlView(next: {
    active_slide?: string;
    auto_cycle?: boolean;
    map_lens?: string;
    clean_mode?: boolean;
    vertical_mode?: boolean;
    show_track_overlay?: boolean;
    disabled_slides?: string[];
    set_disabled_slides?: boolean;
  }) {
    const res = await coordinatorClient.controlView({
      setSlide: next.active_slide,
      autoCycle: next.auto_cycle,
      mapLens: next.map_lens,
      cleanMode: next.clean_mode,
      verticalMode: next.vertical_mode,
      showTrackOverlay: next.show_track_overlay,
      disabledSlides: next.disabled_slides,
      setDisabledSlides: next.set_disabled_slides,
    });
    return mapView(res);
  },

  async setOverlay(cfg: {
    visible: boolean;
    title: string;
    body: string;
    position: string;
    accent_color: string;
    expires_at: number;
    x_pct?: number;
    y_pct?: number;
    layout?: 'normal' | 'vertical';
  }) {
    const res = await coordinatorClient.setOverlayMessage({
      visible: cfg.visible,
      title: cfg.title,
      body: cfg.body,
      position: stringToOverlayPos(cfg.position),
      accentColor: cfg.accent_color,
      expiresAt: BigInt(cfg.expires_at || 0),
      xPct: cfg.x_pct ?? 50,
      yPct: cfg.y_pct ?? 75,
      layout: cfg.layout || 'normal',
    });
    return mapOverlay(res);
  },

  async setPip(cfg: {
    enabled: boolean;
    url: string;
    position: string;
    width: number;
    height: number;
    x: number;
    y: number;
    opacity: number;
  }) {
    const res = await coordinatorClient.setPipConfig({
      enabled: cfg.enabled,
      url: cfg.url,
      position: stringToPipPos(cfg.position),
      width: cfg.width,
      height: cfg.height,
      x: cfg.x,
      y: cfg.y,
      opacity: cfg.opacity,
    });
    return mapPip(res);
  },

  async updateMetadata(cfg: {
    youtube_title: string;
    youtube_description: string;
    youtube_tags: string[];
    twitch_title: string;
    twitch_category: string;
    twitch_tags: string[];
    auto_like_youtube: boolean;
    title_rotation_enabled: boolean;
    title_rotation_minutes: number;
    rotating_titles: string[];
  }) {
    const res = await coordinatorClient.updateStreamMetadata({
      youtubeTitle: cfg.youtube_title,
      youtubeDescription: cfg.youtube_description,
      youtubeTags: cfg.youtube_tags,
      twitchTitle: cfg.twitch_title,
      twitchCategory: cfg.twitch_category,
      twitchTags: cfg.twitch_tags,
      autoLikeYoutube: cfg.auto_like_youtube,
      titleRotationEnabled: cfg.title_rotation_enabled,
      titleRotationMinutes: cfg.title_rotation_minutes,
      rotatingTitles: cfg.rotating_titles,
      scheduleRules: [],
    });
    return mapMetadata(res);
  },

  async updateStreamKeys(payload: {
    youtube_stream_key?: string;
    twitch_stream_key?: string;
    youtube_oauth_token?: string;
    youtube_refresh_token?: string;
    youtube_client_id?: string;
    youtube_client_secret?: string;
    twitch_oauth_token?: string;
    twitch_refresh_token?: string;
    twitch_client_id?: string;
    twitch_client_secret?: string;
    youtube_channel_id?: string;
    twitch_channel?: string;
    file_output_path?: string;
  }) {
    const res = await coordinatorClient.updateStreamKeys({
      youtubeStreamKey: payload.youtube_stream_key,
      twitchStreamKey: payload.twitch_stream_key,
      youtubeOauthToken: payload.youtube_oauth_token,
      youtubeRefreshToken: payload.youtube_refresh_token,
      youtubeClientId: payload.youtube_client_id,
      youtubeClientSecret: payload.youtube_client_secret,
      twitchOauthToken: payload.twitch_oauth_token,
      twitchRefreshToken: payload.twitch_refresh_token,
      twitchClientId: payload.twitch_client_id,
      twitchClientSecret: payload.twitch_client_secret,
      youtubeChannelId: payload.youtube_channel_id,
      twitchChannel: payload.twitch_channel,
      fileOutputPath: payload.file_output_path,
    });
    return mapKeys(res);
  },

  async discoverChannel(platform: 'youtube' | 'twitch') {
    const res = await coordinatorClient.discoverPlatformChannel({ platform });
    return {
      ok: res.ok,
      message: res.message,
      channel_id: res.channelId,
      channel_title: res.channelTitle,
      channel_handle: res.channelHandle,
    };
  },

  async disconnectAccount(platform: 'youtube' | 'twitch') {
    const res = await coordinatorClient.disconnectPlatformAccount({ platform });
    return mapKeys(res);
  },

  async generateDailyPost(dryRun: boolean, publish: boolean) {
    const res = await coordinatorClient.generateDailyPost({ dryRun, publish });
    return mapDailyPost(res);
  },

  async updateDailySchedule(cfg: {
    publishing_enabled: boolean;
    auto_publish: boolean;
    publish_hour_utc: number;
    publish_youtube: boolean;
    publish_twitch: boolean;
    webhook_url: string;
  }) {
    const res = await coordinatorClient.updateDailySchedule({
      publishingEnabled: cfg.publishing_enabled,
      autoPublish: cfg.auto_publish,
      publishHourUtc: cfg.publish_hour_utc,
      publishYoutube: cfg.publish_youtube,
      publishTwitch: cfg.publish_twitch,
      webhookUrl: cfg.webhook_url,
    });
    return mapDailySchedule(res);
  },

  async updateTimelapseSchedule(cfg: {
    enabled: boolean;
    hour_utc: number;
    auto_upload: boolean;
    privacy: string;
    hours: number;
    duration_sec: number;
  }) {
    const res = await coordinatorClient.updateTimelapseSchedule({
      enabled: cfg.enabled,
      hourUtc: cfg.hour_utc,
      autoUpload: cfg.auto_upload,
      privacy: cfg.privacy,
      hours: cfg.hours,
      durationSec: cfg.duration_sec,
    });
    return mapTimelapseSchedule(res);
  },

  async triggerDailyUpload(dryRun: boolean, hours = 24, durationSec = 45, privacy = '') {
    const res = await coordinatorClient.triggerDailyUpload({ dryRun, hours, durationSec, privacy });
    return { ok: res.ok, message: res.message };
  },

  async updatePollConfig(cfg: {
    enabled: boolean;
    interval_minutes: number;
    duration_seconds: number;
    reveal_seconds?: number;
    post_youtube: boolean;
    post_twitch: boolean;
  }) {
    const res = await coordinatorClient.updatePollConfig({
      enabled: cfg.enabled,
      intervalMinutes: cfg.interval_minutes,
      durationSeconds: cfg.duration_seconds,
      revealSeconds: cfg.reveal_seconds ?? 30,
      postYoutube: cfg.post_youtube,
      postTwitch: cfg.post_twitch,
    });
    return mapPollConfig(res);
  },

  async controlPoll(action: 'start_now' | 'reveal_now' | 'cancel') {
    const res = await coordinatorClient.controlPoll({ action });
    return mapActivePoll(res);
  },

  async updateChatNotifyConfig(cfg: {
    enabled: boolean;
    ntfy_url: string;
    notify_youtube: boolean;
    notify_twitch: boolean;
    ignore_commands: boolean;
    cooldown_seconds: number;
    notify_stream_errors: boolean;
    access_token?: string;
  }) {
    const res = await coordinatorClient.updateChatNotifyConfig({
      enabled: cfg.enabled,
      ntfyUrl: cfg.ntfy_url,
      notifyYoutube: cfg.notify_youtube,
      notifyTwitch: cfg.notify_twitch,
      ignoreCommands: cfg.ignore_commands,
      cooldownSeconds: cfg.cooldown_seconds,
      notifyStreamErrors: cfg.notify_stream_errors,
      accessToken: cfg.access_token || undefined,
    });
    return mapChatNotify(res);
  },

  async testChatNotify() {
    const res = await coordinatorClient.testChatNotify({});
    return { ok: res.ok, message: res.message };
  },

  async setGuestFeedConfig(cfg: {
    layout: string;
    pip_corner: string;
    pip_scale_pct: number;
    label: string;
    mirror: boolean;
    duck_db: number;
    mic_gain: number;
    audio_delay_ms: number;
    audio_muted: boolean;
    show_hud_on_full: boolean;
  }) {
    const res = await coordinatorClient.setGuestFeedConfig({
      layout: cfg.layout,
      pipCorner: cfg.pip_corner,
      pipScalePct: cfg.pip_scale_pct,
      label: cfg.label,
      mirror: cfg.mirror,
      duckDb: cfg.duck_db,
      micGain: cfg.mic_gain,
      audioDelayMs: cfg.audio_delay_ms,
      audioMuted: cfg.audio_muted,
      showHudOnFull: cfg.show_hud_on_full,
    });
    return mapGuestFeed(res);
  },
};
