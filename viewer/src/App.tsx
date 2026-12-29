import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BroadcastDeck, type SlideId } from './components/BroadcastDeck';
import { BroadcastTitleBadge } from './components/BroadcastHeader';
import { GuestVideoLayer } from './components/GuestVideoLayer';
import { SnowOverlay } from './components/SnowOverlay';
import { activeAlertCountries, CloudflareOutageOverlay } from './components/CloudflareOutageOverlay';
import { CoordinatorOverlays } from './components/CoordinatorOverlays';
import { FlappingMarkers } from './components/FlappingMarkers';
import { LatencyMeshOverlay } from './components/LatencyMeshOverlay';
import { SeizureMarkers } from './components/SeizureMarkers';
import { Ipv6LabelsOverlay } from './components/Ipv6LabelsOverlay';
import { MitigationMarkers } from './components/MitigationMarkers';
import { PeeringHubsOverlay } from './components/PeeringHubsOverlay';
import { RpkiLabelsOverlay } from './components/RpkiLabelsOverlay';
import { SnapshotView, type SnapshotConfig } from './components/SnapshotView';
import { TimelapseView, type TimelapseConfig } from './components/TimelapseView';
import { VerticalBroadcastLayout } from './components/VerticalBroadcastLayout';
import { VolatilityLabelsOverlay } from './components/VolatilityLabelsOverlay';
import { MicrostateDotsOverlay } from './components/MicrostateDotsOverlay';
import { buildChoroplethPalette, type MapLens } from './engine/choropleth';
import {
  nextThemeSelection,
  readThemeSelectionFromUrl,
  resolveActiveTheme,
  THEME_META,
  type ThemeId,
  type ThemeSelection,
} from './engine/themes';
import { PulseSmoothingBuffer } from './engine/pulseBuffer';
import {
  CoordinatorClient,
  type CoordinatorRemoteState,
} from './grpc/coordinatorClient';
import { DemoStreamRunner } from './grpc/demoStream';
import {
  ConnectLiveMapClient,
  createInitialTelemetry,
  type TelemetrySnapshot,
} from './grpc/liveMapClient';
import { GLOBAL_CAMERA } from './renderer/mollweide';
import { WebGLMapRenderer } from './renderer/WebGLMapRenderer';

interface ViewerConfig {
  endpoint: string;
  coordinatorUrl: string | null;
  sessionId: string;
  sessionMode: string;
  demo: boolean;
  hideUi: boolean;
  minimalUi: boolean;
  cleanMode: boolean;
  verticalMode: boolean;
  solar: boolean;
  cities: boolean;
  smoothingSec: number;
  targetFps: number;
  hudBlur: boolean;
  initialLensOverride: MapLens | 'auto';
  pinnedFromUrl: boolean;
  snapshot: SnapshotConfig | null;
  timelapse: TimelapseConfig | null;
}

function readConfigFromUrl(): ViewerConfig {
  const params = new URLSearchParams(window.location.search);
  const envEndpoint =
    (import.meta.env.VITE_CONNECT_URL as string | undefined) ||
    (import.meta.env.VITE_GRPC_WEB_URL as string | undefined) ||
    'http://127.0.0.1:50051';

  const parseBool = (key: string, fallback = false): boolean => {
    const v = params.get(key);
    if (v === null) return fallback;
    return v === '' || v === '1' || v === 'true' || v === 'yes';
  };

  const smoothingRaw = Number.parseFloat(params.get('smoothing') ?? '');
  const isDemo = parseBool('demo', false);
  const smoothingSec =
    Number.isFinite(smoothingRaw) && smoothingRaw >= 0 && smoothingRaw <= 30
      ? smoothingRaw
      : isDemo
        ? 0.45
        : 3.5;

  const fpsRaw = Number.parseInt(params.get('fps') ?? '', 10);
  const targetFps =
    Number.isFinite(fpsRaw) && fpsRaw >= 15 && fpsRaw <= 120 ? fpsRaw : 30;

  const lensRaw = params.get('lens');
  const initialLensOverride: MapLens | 'auto' =
    lensRaw === 'live' ||
    lensRaw === 'rpki' ||
    lensRaw === 'ipv6' ||
    lensRaw === 'volatility' ||
    lensRaw === 'seizures' ||
    lensRaw === 'latency' ||
    lensRaw === 'backbone'
      ? lensRaw
      : 'auto';
  const pinnedFromUrl = params.has('slide') || params.has('lens');
  const endpoint = params.get('endpoint') || envEndpoint;
  const solar = parseBool('solar', true);
  const cities = parseBool('cities', true);

  const modeRaw = (params.get('mode') || '').toLowerCase();
  let snapshot: SnapshotConfig | null = null;
  let timelapse: TimelapseConfig | null = null;
  if (modeRaw === 'timelapse' || modeRaw === 'replay') {
    const hoursRaw = Number.parseFloat(params.get('hours') ?? '');
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 && hoursRaw <= 72 ? hoursRaw : 24;
    const bucketRaw = Number.parseInt(params.get('bucket') ?? params.get('window') ?? '', 10);
    const defaultBucket = Math.min(1800, Math.max(60, Math.round((hours * 3600) / 288)));
    const bucketSeconds =
      Number.isFinite(bucketRaw) && bucketRaw >= 60 && bucketRaw <= 3600 ? bucketRaw : defaultBucket;
    const speedRaw = Number.parseFloat(params.get('speed') ?? params.get('fps') ?? '');
    const framesPerSecond =
      Number.isFinite(speedRaw) && speedRaw >= 0.5 && speedRaw <= 60 ? speedRaw : 6;
    const durRaw = Number.parseFloat(params.get('duration') ?? '');
    const durationSec =
      Number.isFinite(durRaw) && durRaw >= 10 && durRaw <= 180 ? durRaw : undefined;
    timelapse = {
      endpoint,
      demo: isDemo,
      hours,
      bucketSeconds,
      framesPerSecond,
      durationSec,
      loop: parseBool('loop', true),
      autoplay: parseBool('autoplay', true),
      solar,
      cities,
      legend: parseBool('legend', true),
      stressAlerts: parseBool('stress', false),
    };
  } else if (modeRaw === 'snapshot' || parseBool('snapshot', false)) {
    const winRaw = Number.parseInt(params.get('window') ?? '', 10);
    const windowSeconds =
      Number.isFinite(winRaw) && winRaw >= 10 && winRaw <= 300 ? winRaw : 300;
    const refreshRaw = Number.parseInt(params.get('refresh') ?? '', 10);
    const refreshSeconds =
      Number.isFinite(refreshRaw) && refreshRaw >= 10 ? refreshRaw : 0;
    snapshot = {
      endpoint,
      demo: isDemo,
      windowSeconds,
      solar,
      cities,
      download: parseBool('download', false),
      refreshSeconds,
      solarTimeIso: params.get('time'),
      stressAlerts: parseBool('stress', false),
    };
  }

  const coordinatorUrl =
    params.get('coordinator') ||
    (import.meta.env.VITE_COORDINATOR_URL as string | undefined) ||
    null;
  const sessionId =
    params.get('session') ||
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `viewer-${Date.now()}`);
  const cleanMode = parseBool('clean', false);
  const verticalMode = (params.get('layout') || '').toLowerCase() === 'vertical' || parseBool('vertical', false);
  const sessionMode =
    params.get('sessionMode') ||
    (cleanMode
      ? 'browser:clean'
      : isDemo
        ? verticalMode
          ? 'browser:demo-vertical'
          : 'browser:demo'
        : verticalMode
          ? 'browser:vertical'
          : 'browser:live');

  return {
    endpoint,
    coordinatorUrl,
    sessionId,
    sessionMode,
    demo: isDemo,
    hideUi: parseBool('hideUi', false) || cleanMode,
    minimalUi: parseBool('minimalUi', false),
    cleanMode,
    verticalMode,
    solar,
    cities,
    smoothingSec,
    targetFps,
    hudBlur: parseBool('blur', false),
    initialLensOverride,
    pinnedFromUrl,
    snapshot,
    timelapse,
  };
}

export function App() {
  const initialConfig = useMemo(() => readConfigFromUrl(), []);
  if (initialConfig.timelapse) {
    return <TimelapseView config={initialConfig.timelapse} />;
  }
  if (initialConfig.snapshot) {
    return <SnapshotView config={initialConfig.snapshot} />;
  }
  return <BroadcastApp initialConfig={initialConfig} />;
}

// Keep the outgoing overlay mounted until it fades. The WebGL lens already
// blends independently, and telemetry refreshes must not restart the fade.
function OverlayLayer({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [retained, setRetained] = useState(active);
  useEffect(() => {
    if (active) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    const timer = window.setTimeout(() => setRetained(false), 350);
    return () => window.clearTimeout(timer);
  }, [active, retained]);
  if (!active && !retained) return null;
  return (
    <div className={`absolute inset-0 ${active ? 'overlay-enter' : 'overlay-exit'}`} aria-hidden={!active}>
      {children}
    </div>
  );
}

function BroadcastApp({ initialConfig }: { initialConfig: ViewerConfig }) {

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGLMapRenderer | null>(null);
  const bufferRef = useRef<PulseSmoothingBuffer>(
    new PulseSmoothingBuffer(initialConfig.smoothingSec),
  );

  const [demoMode, setDemoMode] = useState(initialConfig.demo);
  const [hideUi, setHideUi] = useState(initialConfig.hideUi);
  const [minimalUi, setMinimalUi] = useState(initialConfig.minimalUi);
  const [panelAdvanceSignal, setPanelAdvanceSignal] = useState(0);
  const [panelResumeSignal, setPanelResumeSignal] = useState(0);
  const [activeSlide, setActiveSlide] = useState<SlideId>('states');
  const [themeSelection, setThemeSelection] = useState<ThemeSelection>(() =>
    readThemeSelectionFromUrl(),
  );
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() =>
    resolveActiveTheme(readThemeSelectionFromUrl(), new Date()),
  );

  // Keep active theme synced with selection and re-evaluate calendar schedule every minute.
  useEffect(() => {
    setActiveTheme(resolveActiveTheme(themeSelection, new Date()));
    if (themeSelection !== 'auto') return;
    const id = window.setInterval(() => {
      setActiveTheme(resolveActiveTheme('auto', new Date()));
    }, 60_000);
    return () => window.clearInterval(id);
  }, [themeSelection]);

  const themeMeta = THEME_META[activeTheme];
  const [lensOverride, setLensOverride] = useState<MapLens | 'auto'>(
    initialConfig.initialLensOverride,
  );
  const firstLensAppliedRef = useRef(false);
  const [contextEpoch, setContextEpoch] = useState(0);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [aspect, setAspect] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth / Math.max(1, window.innerHeight) : 16 / 9,
  );

  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(() =>
    createInitialTelemetry(initialConfig.endpoint, initialConfig.demo),
  );
  const [remoteState, setRemoteState] = useState<CoordinatorRemoteState>({
    connected: false,
    controlledSlide: null,
    autoCyclePaused: false,
    mapLens: null,
    disabledSlides: [],
    cleanMode: initialConfig.cleanMode,
    verticalMode: initialConfig.verticalMode,
    showTrackOverlay: !initialConfig.cleanMode,
    overlay: null,
    verticalOverlay: null,
    track: null,
    activePoll: null,
    guestFeed: null,
  });
  const [guestStreamReady, setGuestStreamReady] = useState(false);
  const c2Ref = useRef<CoordinatorClient | null>(null);
  const guestSignalHandlerRef = useRef<
    ((sig: import('./grpc/coordinatorClient').CoordinatorGuestSignal) => void) | null
  >(null);
  const registerGuestSignalHandler = useCallback(
    (handler: ((sig: import('./grpc/coordinatorClient').CoordinatorGuestSignal) => void) | null) => {
      guestSignalHandlerRef.current = handler;
    },
    [],
  );
  const sendGuestSignal = useCallback(
    (sig: import('./grpc/coordinatorClient').CoordinatorGuestSignal) => {
      c2Ref.current?.sendGuestSignal(sig);
    },
    [],
  );
  const activeSlideRef = useRef<SlideId>(activeSlide);
  const measuredFpsRef = useRef<number>(initialConfig.targetFps);
  const lastErrorRef = useRef<string>('');
  activeSlideRef.current = activeSlide;

  useEffect(() => {
    const onErr = (ev: ErrorEvent) => {
      lastErrorRef.current = ev.message || 'Runtime error';
    };
    window.addEventListener('error', onErr);
    return () => window.removeEventListener('error', onErr);
  }, []);

  // Optional resilient connection to Rust coordinator (map continues working normally if offline)
  useEffect(() => {
    if (!initialConfig.coordinatorUrl) return;
    const c2 = new CoordinatorClient(
      initialConfig.coordinatorUrl,
      initialConfig.sessionId,
      initialConfig.sessionMode,
      setRemoteState,
      {
        getFps: () => measuredFpsRef.current,
        getActiveSlide: () => activeSlideRef.current,
        getLastError: () => lastErrorRef.current,
      },
      (sig) => {
        guestSignalHandlerRef.current?.(sig);
      },
    );
    c2Ref.current = c2;
    c2.start();
    return () => {
      c2Ref.current = null;
      c2.stop();
    };
  }, [initialConfig.coordinatorUrl, initialConfig.sessionId, initialConfig.sessionMode]);

  const [isPortraitWindow, setIsPortraitWindow] = useState(
    () => window.innerHeight > window.innerWidth * 1.15,
  );
  useEffect(() => {
    const onResize = () => setIsPortraitWindow(window.innerHeight > window.innerWidth * 1.15);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveHideUi = hideUi || remoteState.cleanMode;
  const effectiveVertical =
    !effectiveHideUi && (initialConfig.verticalMode || remoteState.verticalMode || isPortraitWindow);

  useEffect(() => {
    if (remoteState.mapLens) {
      setLensOverride(remoteState.mapLens);
    }
  }, [remoteState.mapLens]);

  const showToast = (text: string) => {
    setToast({ id: Date.now(), text });
  };

  // Initialize GPU WebGL2 renderer & paced animation loop (with context-loss recovery)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let contextLost = false;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      console.warn('[Renderer] WebGL2 context lost; pausing render loop.');
    };
    const onContextRestored = () => {
      console.info('[Renderer] WebGL2 context restored; reinitializing renderer.');
      setContextEpoch((n) => n + 1);
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);

    let renderer: WebGLMapRenderer;
    try {
      renderer = new WebGLMapRenderer(canvas);
    } catch (err) {
      console.error('[Renderer] Failed to initialize WebGL2:', err);
      setWebglError('Graphics renderer is temporarily unavailable.');
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      return;
    }

    const buffer = bufferRef.current;

    rendererRef.current = renderer;
    renderer.setCamera(GLOBAL_CAMERA.cx, GLOBAL_CAMERA.cy, GLOBAL_CAMERA.zoom);
    renderer.setSolarEnabled(initialConfig.solar);
    renderer.setCityIpsEnabled(initialConfig.cities);

    const solarTimer = window.setInterval(() => {
      renderer.updateSolarPosition(new Date());
    }, 60_000);

    const handleResize = () => {
      const parent = canvas.parentElement;
      const w = parent && parent.clientWidth > 0 ? parent.clientWidth : window.innerWidth;
      const h = parent && parent.clientHeight > 0 ? parent.clientHeight : window.innerHeight;
      renderer.resize(w, h, window.devicePixelRatio || 1);
      setAspect(w / Math.max(1, h));
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    const ro =
      typeof ResizeObserver !== 'undefined' && canvas.parentElement
        ? new ResizeObserver(() => handleResize())
        : null;
    if (ro && canvas.parentElement) {
      ro.observe(canvas.parentElement);
    }

    void renderer.loadElevationTexture('/assets/earth-relief.png').catch((err) => {
      console.error('Failed to load earth elevation/bathymetry texture:', err);
    });
    void renderer.loadCountryIdTexture('/assets/country-ids.png').catch((err) => {
      console.error('Failed to load country ID lookup texture:', err);
    });
    void renderer.loadSubmarineCables('/assets/cables.bin').catch((err) => {
      console.error('Failed to load submarine cables:', err);
    });

    let rafId = 0;
    const startOriginMs = performance.now();
    let lastRenderMs = startOriginMs;
    const minFrameMs = initialConfig.targetFps >= 60 ? 0 : 1000 / initialConfig.targetFps - 1.5;

    // Reset pulse buffer clock to match this renderer's startOriginMs (important after context restore)
    buffer.resetOnTimeJump(0);

    const frame = (nowMs: number) => {
      rafId = window.requestAnimationFrame(frame);
      if (contextLost) return;

      const dtMs = nowMs - lastRenderMs;
      if (minFrameMs > 0 && dtMs < minFrameMs) {
        return;
      }
      lastRenderMs = nowMs;
      const nowSec = (nowMs - startOriginMs) / 1000;

      // Time-jump recovery after OS sleep or background tab throttling
      if (dtMs > 8000) {
        buffer.resetOnTimeJump(nowSec);
        renderer.clearPulses();
      }

      buffer.tick(nowSec, renderer);
      renderer.render(nowSec);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(solarTimer);
      window.removeEventListener('resize', handleResize);
      ro?.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [contextEpoch, effectiveVertical, initialConfig.solar, initialConfig.cities, initialConfig.targetFps]);

  // Load & daily-refresh rasterized city IP and peering layers (preferring collector in live mode without double-decoding)
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;

    if (demoMode) {
      void renderer.loadCityIpsTexture('/assets/city-ips.png').catch((err) => {
        console.error('Failed to load city IP texture:', err);
      });
      void renderer.loadPeeringCitiesTexture('/assets/peering-cities.png').catch((err) => {
        console.error('Failed to load peering cities texture:', err);
      });
      return;
    }

    const base = initialConfig.endpoint.replace(/\/+$/, '');
    let loadedFallbackCity = false;
    let loadedFallbackPeer = false;

    const refreshFromCollector = () => {
      const current = rendererRef.current;
      if (!current) return;
      const cacheBust = Date.now();
      if (base) {
        void current
          .loadCityIpsTexture(`${base}/assets/city-ips.png?t=${cacheBust}`)
          .catch(() => {
            if (!loadedFallbackCity) {
              loadedFallbackCity = true;
              void current.loadCityIpsTexture('/assets/city-ips.png').catch(() => {});
            }
          });
        void current
          .loadPeeringCitiesTexture(`${base}/assets/peering-cities.png?t=${cacheBust}`)
          .catch(() => {
            if (!loadedFallbackPeer) {
              loadedFallbackPeer = true;
              void current.loadPeeringCitiesTexture('/assets/peering-cities.png').catch(() => {});
            }
          });
      } else {
        if (!loadedFallbackCity) {
          loadedFallbackCity = true;
          void current.loadCityIpsTexture('/assets/city-ips.png').catch(() => {});
        }
        if (!loadedFallbackPeer) {
          loadedFallbackPeer = true;
          void current.loadPeeringCitiesTexture('/assets/peering-cities.png').catch(() => {});
        }
      }
    };
    refreshFromCollector();
    const dailyTimer = window.setInterval(refreshFromCollector, 24 * 60 * 60 * 1000);
    return () => window.clearInterval(dailyTimer);
  }, [demoMode, initialConfig.endpoint, contextEpoch, effectiveVertical]);

  // Connect either to the Rust ConnectRPC backend or the offline demo generator
  useEffect(() => {
    const buffer = bufferRef.current;
    if (!buffer) return;

    if (demoMode) {
      setTelemetry(createInitialTelemetry(initialConfig.endpoint, true));
      const runner = new DemoStreamRunner(buffer, setTelemetry);
      runner.start();
      return () => runner.stop();
    }

    setTelemetry(createInitialTelemetry(initialConfig.endpoint, false));
    const client = new ConnectLiveMapClient(initialConfig.endpoint, buffer, {
      onTelemetryUpdate: setTelemetry,
    });
    client.start();
    return () => client.stop();
  }, [demoMode, initialConfig.endpoint]);

  // Broadcast producer keyboard shortcuts (non-interactive on-screen display)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();

      if (key === 'm') {
        setMinimalUi((prev) => {
          const next = !prev;
          showToast(next ? 'MINIMAL HUD' : 'FULL HUD');
          return next;
        });
      } else if (key === 'h') {
        setHideUi((prev) => {
          const next = !prev;
          if (!next) showToast('HUD VISIBLE');
          return next;
        });
      } else if (key === 'n') {
        setPanelAdvanceSignal((n) => n + 1);
      } else if (key === 'r') {
        setPanelResumeSignal((n) => n + 1);
        showToast('AUTO ROTATION RESUMED');
      } else if (key === 'e') {
        const preset = rendererRef.current?.cycleReliefPreset();
        if (preset) showToast(preset.label);
      } else if (key === 'c') {
        const preset = rendererRef.current?.cycleCablePreset();
        if (preset) showToast(preset.label);
      } else if (key === 'i') {
        const enabled = rendererRef.current?.toggleCityIps();
        if (enabled !== undefined) showToast(enabled ? 'CITY IP LAYER: ON' : 'CITY IP LAYER: OFF');
      } else if (key === 'v') {
        const order: (MapLens | 'auto')[] = [
          'auto',
          'rpki',
          'ipv6',
          'volatility',
          'seizures',
          'latency',
          'backbone',
          'live',
        ];
        setLensOverride((prev) => {
          const next = order[(order.indexOf(prev) + 1) % order.length];
          showToast(`MAP LENS: ${next.toUpperCase()}`);
          return next;
        });
      } else if (key === 't') {
        setThemeSelection((prev) => {
          const next = nextThemeSelection(prev);
          const resolved = resolveActiveTheme(next, new Date());
          showToast(
            next === 'auto'
              ? `THEME: AUTO (${THEME_META[resolved].label})`
              : `THEME: ${THEME_META[resolved].label}`,
          );
          return next;
        });
      } else if (key === 's') {
        const enabled = rendererRef.current?.toggleSolar();
        if (enabled !== undefined) showToast(enabled ? 'SOLAR TERMINATOR: ON' : 'SOLAR TERMINATOR: OFF');
      } else if (key === 'd') {
        setDemoMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const desiredMapLens: MapLens = useMemo(() => {
    if (lensOverride !== 'auto') return lensOverride;
    if (activeSlide === 'rpki') return 'rpki';
    if (activeSlide === 'ipv6') return 'ipv6';
    if (activeSlide === 'countries') return 'volatility';
    if (
      activeSlide === 'seizures' &&
      (telemetry.seizures.length > 0 || telemetry.dnsSeizureAgencies.length > 0)
    ) {
      return 'seizures';
    }
    if (activeSlide === 'latency' && telemetry.latencyLinks.length > 0) return 'latency';
    if (activeSlide === 'backbone') return 'backbone';
    return 'live';
  }, [
    lensOverride,
    activeSlide,
    telemetry.seizures.length,
    telemetry.dnsSeizureAgencies.length,
    telemetry.latencyLinks.length,
  ]);

  const activeChoroplethLut = useMemo(
    () =>
      buildChoroplethPalette(
        desiredMapLens,
        telemetry.countryNetworkStats,
        telemetry.volatileCountries,
        telemetry.seizures,
        telemetry.dnsSeizureAgencies,
      ),
    [
      desiredMapLens,
      telemetry.countryNetworkStats,
      telemetry.volatileCountries,
      telemetry.seizures,
      telemetry.dnsSeizureAgencies,
    ],
  );

  const showMitigationMap = !minimalUi && activeSlide === 'ddos';
  const showFlappingMap = !minimalUi && activeSlide === 'flappiest' && telemetry.flappingCountries.length > 0;
  const isBackboneLens = desiredMapLens === 'backbone';
  const isLatencyLens = desiredMapLens === 'latency';
  const effectiveMapLens: MapLens = isBackboneLens
    ? 'backbone'
    : isLatencyLens
      ? 'latency'
      : activeChoroplethLut
        ? desiredMapLens
        : 'live';

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const immediate = initialConfig.pinnedFromUrl && !firstLensAppliedRef.current;
    if (activeChoroplethLut || isBackboneLens) firstLensAppliedRef.current = true;
    renderer.setChoroplethPalette(activeChoroplethLut, immediate);
    renderer.setBackboneMode(isBackboneLens, immediate);
  }, [activeChoroplethLut, isBackboneLens, contextEpoch, initialConfig.pinnedFromUrl]);

  const showAlerts = !hideUi && effectiveMapLens === 'live' && !showMitigationMap && !showFlappingMap;
  useEffect(() => {
    rendererRef.current?.setAlertCountries(
      showAlerts ? activeAlertCountries(telemetry.cloudflareOutages, telemetry.anomalies) : [],
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
  }, [showAlerts, telemetry.cloudflareOutages, telemetry.anomalies, contextEpoch]);

  if (webglError) {
    return (
      <main className="w-screen h-screen bg-[#03060c] flex items-center justify-center p-8">
        <div className="hud-panel rounded-[0.5rem] px-[1.8rem] py-[1.3rem] max-w-lg text-center space-y-[0.45rem]">
          <h1 className="font-display text-[1.45rem] font-bold text-[#ff5c6c] uppercase tracking-[0.08em]">
            Visualization Offline
          </h1>
          <p className="text-[0.95rem] text-[#c2d5e8]">{webglError}</p>
        </div>
      </main>
    );
  }

  const mapStage = (
    <>
      {/* Full-bleed GPU WebGL2 Elevation, Bathymetry, Submarine Cables, Pulses & Bloom Canvas */}
      <canvas ref={canvasRef} className="block w-full h-full" />

      {!effectiveHideUi && !effectiveVertical && (
        <>
          <OverlayLayer active={effectiveMapLens === 'live' && showMitigationMap}>
            <MitigationMarkers
              panel
              items={telemetry.mitigations}
              countries={telemetry.mitigationCountries}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'live' && showFlappingMap}>
            <FlappingMarkers
              countries={telemetry.flappingCountries}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={showAlerts}>
            <CloudflareOutageOverlay
              outages={telemetry.cloudflareOutages}
              anomalies={telemetry.anomalies}
              mitigations={telemetry.mitigations}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
              showAllAlerts outskirtCards animateLifecycle
            />
          </OverlayLayer>
          <OverlayLayer active={isBackboneLens}>
            <PeeringHubsOverlay
              visible
              hubs={telemetry.peeringHubs}
              regionalBackbone={telemetry.regionalBackbone}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer
            active={
              effectiveMapLens === 'ipv6' ||
              effectiveMapLens === 'rpki' ||
              effectiveMapLens === 'volatility' ||
              effectiveMapLens === 'seizures'
            }
          >
            <MicrostateDotsOverlay
              lens={effectiveMapLens}
              countryStats={telemetry.countryNetworkStats}
              volatileCountries={telemetry.volatileCountries}
              seizures={telemetry.seizures}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'seizures'}>
            <SeizureMarkers
              visible
              seizures={telemetry.seizures}
              dnsAgencies={telemetry.dnsSeizureAgencies}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'latency'}>
            <LatencyMeshOverlay
              visible
              hubs={telemetry.latencyHubs}
              links={telemetry.latencyLinks}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'ipv6'}>
            <Ipv6LabelsOverlay
              visible
              countryStats={telemetry.countryNetworkStats}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'rpki'}>
            <RpkiLabelsOverlay
              visible
              countryStats={telemetry.countryNetworkStats}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
          <OverlayLayer active={effectiveMapLens === 'volatility'}>
            <VolatilityLabelsOverlay
              visible
              volatileCountries={telemetry.volatileCountries}
              camera={GLOBAL_CAMERA}
              mapScale={rendererRef.current?.getMapScale() ?? 0.80}
              aspect={aspect}
            />
          </OverlayLayer>
        </>
      )}
    </>
  );

  if (effectiveVertical) {
    return (
      <div
        className={`relative w-screen h-screen overflow-hidden bg-[#03060c] pointer-events-none${
          initialConfig.hudBlur ? ' hud-blur' : ''
        }${themeMeta.className ? ` ${themeMeta.className}` : ''}`}
      >
        <VerticalBroadcastLayout
          telemetry={telemetry}
          activeMapLens={effectiveMapLens}
          onActiveSlideChange={setActiveSlide}
          controlledSlide={remoteState.controlledSlide}
          autoCyclePaused={remoteState.autoCyclePaused}
          disabledSlides={remoteState.disabledSlides}
          track={remoteState.track}
          showTrackOverlay={remoteState.showTrackOverlay}
          mapSlot={mapStage}
        />
        <CoordinatorOverlays
          overlay={remoteState.verticalOverlay}
          track={null}
          poll={remoteState.activePoll}
          verticalMode
          showTrackOverlay={false}
          cleanMode={false}
        />
        <SnowOverlay
          active={themeMeta.hasSnow}
          activeSlide={activeSlide}
          targetFps={initialConfig.targetFps}
        />
        <GuestVideoLayer
          guestFeed={remoteState.guestFeed}
          verticalMode
          sessionId={initialConfig.sessionId}
          registerSignalHandler={registerGuestSignalHandler}
          sendSignal={sendGuestSignal}
          onStreamReadyChange={setGuestStreamReady}
        />
      </div>
    );
  }

  const guestActiveLayout =
    remoteState.guestFeed?.active && remoteState.guestFeed?.videoActive && guestStreamReady
      ? remoteState.guestFeed.layout
      : 'map_only';
  const isMapInPip = guestActiveLayout === 'map_pip';
  const isCameraFull = guestActiveLayout === 'camera_full';
  const showHudInGuestMode = !isCameraFull || Boolean(remoteState.guestFeed?.showHudOnFull);

  const mapPipScale = Math.max(16, Math.min(48, remoteState.guestFeed?.pipScalePct ?? 28)) / 100;
  const mapPipCorner = remoteState.guestFeed?.pipCorner ?? 'bottom_right';
  const mapStageWrapStyle: React.CSSProperties = isMapInPip
    ? (() => {
        const mx = 1.6;
        const my = 3.2;
        const topClear = 7.4;
        const wPct = mapPipScale * 100;
        const hPct = mapPipScale * 100;
        const tx =
          mapPipCorner === 'top_left' || mapPipCorner === 'bottom_left' ? mx : 100 - wPct - mx;
        const ty =
          mapPipCorner === 'top_left' || mapPipCorner === 'top_right'
            ? topClear
            : 100 - hPct - my;
        return {
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          transformOrigin: 'top left',
          transform: `translate(${tx}vw, ${ty}vh) scale(${mapPipScale})`,
          borderRadius: `${Math.round(14 / mapPipScale)}px`,
          outline: `${Math.max(2, Math.round(2 / mapPipScale))}px solid rgba(95, 212, 255, 0.45)`,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.78)',
          overflow: 'hidden',
          zIndex: 25,
          backgroundColor: '#03060c',
          transition: 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease',
        };
      })()
    : {
        position: 'absolute',
        inset: 0,
        zIndex: 1,
        opacity: isCameraFull ? 0 : 1,
        transition: 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease',
      };

  return (
    <div
      className={`relative w-screen h-screen overflow-hidden bg-[#03060c] pointer-events-none${
        initialConfig.hudBlur ? ' hud-blur' : ''
      }${themeMeta.className ? ` ${themeMeta.className}` : ''}`}
    >
      {/* Live WebRTC On-Air Camera / OBS Feed Layer */}
      <GuestVideoLayer
        guestFeed={remoteState.guestFeed}
        verticalMode={false}
        sessionId={initialConfig.sessionId}
        registerSignalHandler={registerGuestSignalHandler}
        sendSignal={sendGuestSignal}
        onStreamReadyChange={setGuestStreamReady}
      />

      {/* Full-bleed Map Stage (or smoothly scaled into corner PiP when Map-in-PiP mode is active) */}
      <div style={mapStageWrapStyle}>
        {mapStage}
      </div>

      {/* Coordinator Overlays: Soundtrack Title + Custom Producer Banner + Stream Poll */}
      <CoordinatorOverlays
        overlay={showHudInGuestMode ? remoteState.overlay : null}
        track={remoteState.track}
        poll={showHudInGuestMode ? remoteState.activePoll : null}
        showTrackOverlay={remoteState.showTrackOverlay && !effectiveHideUi && showHudInGuestMode}
        cleanMode={effectiveHideUi}
      />

      {/* Broadcast HUD Layer */}
      {!effectiveHideUi && showHudInGuestMode && (
        <div className="absolute inset-0 z-20 px-[1rem] py-[0.7rem] flex flex-col justify-between">
          {/* Top Row: Compact Title + Alerts (top-left) + Transient Hotkey Toast (top-right) */}
          <div className="flex items-start justify-between gap-[1rem]">
            <div className="flex flex-col items-start gap-[0.75rem]">
              <BroadcastTitleBadge telemetry={telemetry} />
            </div>

            <div className="flex flex-col items-end gap-[0.55rem]">
              {toast && (
                <div
                  key={toast.id}
                  className="hud-panel animate-toast rounded-[0.4rem] px-[0.9rem] py-[0.42rem] font-mono-num text-[0.76rem] font-semibold tracking-[0.08em] text-[#e8f2fc]"
                >
                  {toast.text}
                </div>
              )}
            </div>
          </div>

          {/* Stream-Safe Reconnecting Slate (endpoint logged to console only) */}
          {telemetry.connectionState === 'reconnecting' && !minimalUi && !isMapInPip && !isCameraFull && (
            <div className="self-center hud-panel rounded-[0.5rem] px-[1.6rem] py-[0.95rem] border-[#ff475c]/50 text-center">
              <div className="font-display font-bold text-[1.35rem] tracking-[0.1em] text-[#ff6678] uppercase">
                Reconnecting Live Feed
              </div>
              <div className="text-[0.88rem] font-medium text-[#c5d7ea] mt-[0.22rem]">
                Waiting for global BGP telemetry stream
              </div>
            </div>
          )}

          {/* Unified Low-Profile Broadcast Lower-Third Deck */}
          {!minimalUi && !isMapInPip && !isCameraFull && (
            <BroadcastDeck
              telemetry={telemetry}
              advanceSignal={panelAdvanceSignal}
              resumeSignal={panelResumeSignal}
              activeMapLens={effectiveMapLens}
              onActiveSlideChange={setActiveSlide}
              controlledSlide={remoteState.controlledSlide}
              autoCyclePaused={remoteState.autoCyclePaused}
              disabledSlides={remoteState.disabledSlides}
            />
          )}
        </div>
      )}

      <SnowOverlay
        active={themeMeta.hasSnow && !isCameraFull}
        activeSlide={activeSlide}
        hideUi={effectiveHideUi}
        targetFps={initialConfig.targetFps}
      />
    </div>
  );
}
