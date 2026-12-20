import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildSmoothedTimelapseFrames,
  exportSnapshotPng,
  sampleCubicBSplineHeatmapFrames,
  type KeyedHeatmapFrame,
} from '../engine/aggregateField';
import {
  analyzeTimelapseHistory,
  findActiveMilestone,
} from '../engine/timelapseInsights';
import { buildDemoHistoryFrames } from '../grpc/demoStream';
import { fetchActivityHistory, type SnapshotBundle } from '../grpc/liveMapClient';
import { GLOBAL_CAMERA } from '../renderer/mollweide';
import { WebGLMapRenderer } from '../renderer/WebGLMapRenderer';
import { activeAlertCountries, CloudflareOutageOverlay, computePlacedAlerts } from './CloudflareOutageOverlay';
import { TimelapseLegend } from './TimelapseLegend';
import { TimelapseMomentBanner } from './TimelapseMomentBanner';

const TIMELAPSE_MAP_SCALE = 0.85;
const TIMELAPSE_Y_OFFSET = 0.0;

export interface TimelapseConfig {
  endpoint: string;
  demo: boolean;
  hours: number;
  bucketSeconds: number;
  framesPerSecond: number;
  durationSec?: number;
  loop: boolean;
  autoplay: boolean;
  solar: boolean;
  cities: boolean;
  legend: boolean;
  stressAlerts?: boolean;
}

export function TimelapseView({ config }: { config: TimelapseConfig }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGLMapRenderer | null>(null);
  const splatCacheRef = useRef<KeyedHeatmapFrame[]>([]);
  const playheadRef = useRef(0);
  const renderedIndexRef = useRef(-1);
  const simClockRef = useRef(0);
  const playingRef = useRef(config.autoplay);
  const speedRef = useRef(config.framesPerSecond);

  const [demoMode, setDemoMode] = useState(config.demo);
  const [showLegend, setShowLegend] = useState(config.legend);
  const [frames, setFrames] = useState<SnapshotBundle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [assetsReady, setAssetsReady] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(config.autoplay);
  const [speedFps, setSpeedFps] = useState(config.framesPerSecond);
  const [aspect, setAspect] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth / Math.max(1, window.innerHeight) : 16 / 9,
  );

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    speedRef.current = speedFps;
  }, [speedFps]);

  // Initialize centered WebGL2 renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: WebGLMapRenderer;
    try {
      renderer = new WebGLMapRenderer(canvas, {
        mapScale: TIMELAPSE_MAP_SCALE,
        yOffset: TIMELAPSE_Y_OFFSET,
        preserveDrawingBuffer: true,
      });
    } catch (err) {
      setError(`WebGL2 unavailable: ${String(err)}`);
      return;
    }

    rendererRef.current = renderer;
    renderer.setCamera(GLOBAL_CAMERA.cx, GLOBAL_CAMERA.cy, GLOBAL_CAMERA.zoom);
    renderer.setSolarEnabled(config.solar);
    renderer.setCityIpsEnabled(config.cities);

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      renderer.resize(w, h, window.devicePixelRatio || 1);
      setAspect(w / Math.max(1, h));
      renderer.render(simClockRef.current);
    };

    handleResize();
    window.addEventListener('resize', handleResize);

    let cancelled = false;
    const base = config.endpoint.replace(/\/+$/, '');
    const loadCityIps = async () => {
      if (!config.cities) return;
      if (!config.demo) {
        try {
          await renderer.loadCityIpsTexture(`${base}/assets/city-ips.png`);
          return;
        } catch {
          // Fallback to bundled texture
        }
      }
      await renderer.loadCityIpsTexture('/assets/city-ips.png').catch(() => {});
    };

    void Promise.allSettled([
      renderer.loadElevationTexture('/assets/earth-relief.png'),
      renderer.loadCountryIdTexture('/assets/country-ids.png'),
      renderer.loadSubmarineCables('/assets/cables.bin'),
      loadCityIps(),
    ]).then(() => {
      if (cancelled) return;
      renderer.render(simClockRef.current);
      setAssetsReady(true);
    });

    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      rendererRef.current = null;
      renderer.dispose();
    };
  }, [config.cities, config.demo, config.endpoint, config.solar]);

  // Load stored history frames from collector (or synthetic 24h history in demo mode)
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);

    const load = async () => {
      try {
        const list = demoMode
          ? buildDemoHistoryFrames(config.hours, config.bucketSeconds, Boolean(config.stressAlerts))
          : await fetchActivityHistory(
              config.endpoint,
              { hours: config.hours, bucketSeconds: config.bucketSeconds },
              ac.signal,
            );
        if (ac.signal.aborted) return;
        splatCacheRef.current = buildSmoothedTimelapseFrames(list);
        playheadRef.current = 0;
        if (config.durationSec && list.length > 1) {
          const autoSpeed = Math.max(0.5, (list.length - 1) / config.durationSec);
          speedRef.current = autoSpeed;
          setSpeedFps(autoSpeed);
        }
        setFrames(list);
        setActiveIndex(0);
        setLoading(false);
      } catch (err) {
        if (ac.signal.aborted) return;
        setError(`Failed to load activity history: ${String(err)}`);
        setLoading(false);
      }
    };

    void load();
    return () => ac.abort();
  }, [config.bucketSeconds, config.endpoint, config.hours, config.stressAlerts, demoMode]);

  // Smooth 60fps fluid-fire replay loop syncing C2 B-spline heat sources + GPU advection + solar terminator
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !assetsReady || frames.length === 0) return;

    let rafId = 0;
    let lastMs = performance.now();

    const drawAt = (pos: number, simSec: number) => {
      const maxIdx = frames.length - 1;
      const clamped = Math.max(0, Math.min(maxIdx, pos));
      const idxA = Math.floor(clamped);
      const idxB = Math.min(maxIdx, idxA + 1);
      const frac = clamped - idxA;

      const frameA = frames[idxA];
      const frameB = frames[idxB];
      const tsFloat = frameA.timestampSec + (frameB.timestampSec - frameA.timestampSec) * frac;

      // Update solar terminator continuously every frame so the day/night shadow glides with zero stutter
      renderer.updateSolarPosition(new Date(tsFloat * 1000));

      const splats = sampleCubicBSplineHeatmapFrames(splatCacheRef.current, clamped, config.loop);
      renderer.setHeatmapSplats(splats);
      const nearestIdx = Math.round(clamped);
      if (nearestIdx !== renderedIndexRef.current) {
        renderedIndexRef.current = nearestIdx;
        const frame = frames[nearestIdx];
        renderer.setAlertCountries(activeAlertCountries(frame.cloudflareOutages, frame.anomalies), true);
        setActiveIndex(nearestIdx);
      }
      renderer.render(simSec);
    };

    renderedIndexRef.current = -1;
    renderer.resetHeatmapField();
    drawAt(playheadRef.current, simClockRef.current);

    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;

      if (playingRef.current) {
        simClockRef.current += dtSec;
        if (frames.length > 1) {
          let next = playheadRef.current + dtSec * speedRef.current;
          const maxIdx = frames.length - 1;
          if (next >= maxIdx) {
            if (config.loop) {
              next = next % maxIdx;
            } else {
              next = maxIdx;
              playingRef.current = false;
              setPlaying(false);
            }
          }
          playheadRef.current = next;
        }
        drawAt(playheadRef.current, simClockRef.current);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [assetsReady, config.loop, frames]);

  const activeFrame = frames[activeIndex] ?? null;

  useEffect(() => {
    const ready = assetsReady && !loading && frames.length > 0;
    const done =
      !config.loop &&
      ready &&
      (frames.length <= 1 || (activeIndex >= frames.length - 1 && !playing));
    (
      window as unknown as {
        __livemapTimelapse?: {
          ready: boolean;
          done: boolean;
          loading: boolean;
          frames: number;
          index: number;
          error: string | null;
        };
      }
    ).__livemapTimelapse = {
      ready,
      done,
      loading,
      frames: frames.length,
      index: activeIndex,
      error,
    };
  }, [activeIndex, assetsReady, config.loop, error, frames.length, loading, playing]);

  const insights = useMemo(
    () => analyzeTimelapseHistory(frames, config.bucketSeconds),
    [frames, config.bucketSeconds],
  );

  const activeMilestone = useMemo(
    () => findActiveMilestone(insights.milestones, activeIndex, speedFps),
    [insights.milestones, activeIndex, speedFps],
  );

  const placedMarkers = useMemo(() => {
    if (!activeFrame) return [];
    return computePlacedAlerts({
      outages: activeFrame.cloudflareOutages,
      anomalies: activeFrame.anomalies,
      camera: GLOBAL_CAMERA,
      mapScale: TIMELAPSE_MAP_SCALE,
      aspect,
      yOffset: TIMELAPSE_Y_OFFSET,
      fullFrame: true,
      showAllAlerts: true,
    });
  }, [activeFrame, aspect]);

  const seekTo = (idx: number) => {
    if (frames.length === 0) return;
    const clamped = Math.max(0, Math.min(frames.length - 1, idx));
    playheadRef.current = clamped;
    setActiveIndex(clamped);
    const frame = frames[clamped];
    const renderer = rendererRef.current;
    if (renderer) {
      renderedIndexRef.current = clamped;
      renderer.setAlertCountries(activeAlertCountries(frame.cloudflareOutages, frame.anomalies), true);
      renderer.updateSolarPosition(new Date(frame.timestampSec * 1000));
      const splats = sampleCubicBSplineHeatmapFrames(splatCacheRef.current, clamped, config.loop);
      renderer.resetHeatmapField();
      renderer.setHeatmapSplats(splats);
      renderer.render(simClockRef.current);
    }
  };

  // Keyboard controls: Space play/pause, Left/Right step, [ / ] speed, D toggle demo, P save frame PNG
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'ArrowRight') {
        setPlaying(false);
        seekTo(Math.round(playheadRef.current) + 1);
      } else if (e.key === 'ArrowLeft') {
        setPlaying(false);
        seekTo(Math.round(playheadRef.current) - 1);
      } else if (key === 'd') {
        setDemoMode((v) => !v);
      } else if (key === 'l') {
        setShowLegend((v) => !v);
      } else if (key === 'm' && insights.milestones.length > 0) {
        const next =
          insights.milestones.find((ms) => ms.frameIndex > Math.round(playheadRef.current)) ??
          insights.milestones[0];
        seekTo(next.frameIndex);
      } else if (e.key === ']') {
        setSpeedFps((s) => Math.min(30, Math.round(s * 1.5)));
      } else if (e.key === '[') {
        setSpeedFps((s) => Math.max(1, Math.round(s / 1.5)));
      } else if (key === 'p' || key === 's') {
        const canvas = canvasRef.current;
        if (canvas && activeFrame) {
          rendererRef.current?.render(simClockRef.current);
          exportSnapshotPng(canvas, placedMarkers, activeFrame.timestampSec, activeFrame.windowSeconds);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#03060c]">
      <canvas ref={canvasRef} className="block w-full h-full" />

      {activeFrame && (
        <CloudflareOutageOverlay
          outages={activeFrame.cloudflareOutages}
          anomalies={activeFrame.anomalies}
          camera={GLOBAL_CAMERA}
          mapScale={TIMELAPSE_MAP_SCALE}
          aspect={aspect}
          yOffset={TIMELAPSE_Y_OFFSET}
          fullFrame={true}
          staticPins={true}
          showAllAlerts={true}
          outskirtCards={true}
          animateLifecycle={true}
        />
      )}

      {showLegend && <TimelapseMomentBanner active={activeMilestone} />}

      {activeFrame && showLegend && (
        <TimelapseLegend
          timestampSec={activeFrame.timestampSec}
          demoMode={demoMode}
          insights={insights}
          activeIndex={activeIndex}
          totalFrames={frames.length}
        />
      )}

      {error && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-auto">
          <div className="flex flex-col items-center gap-3 rounded-md bg-[#060c18]/92 border border-[#ff475c]/45 px-6 py-4 text-sm text-[#ffb3bc] font-mono max-w-xl text-center">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setDemoMode(true)}
              className="px-3.5 py-1.5 rounded bg-[#5fd4ff]/20 hover:bg-[#5fd4ff]/30 border border-[#5fd4ff]/45 text-[#9ce7ff] text-xs uppercase tracking-wider cursor-pointer"
            >
              Play 24h Demo Timelapse (D)
            </button>
          </div>
        </div>
      )}

      {!loading && !error && frames.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-auto">
          <div className="flex flex-col items-center gap-3 rounded-md bg-[#060c18]/92 border border-[#5fd4ff]/30 px-6 py-4 text-sm text-[#b7cde3] font-mono text-center">
            <span>No recorded activity frames yet. The collector records a frame every 60 seconds.</span>
            <button
              type="button"
              onClick={() => setDemoMode(true)}
              className="px-3.5 py-1.5 rounded bg-[#5fd4ff]/20 hover:bg-[#5fd4ff]/30 border border-[#5fd4ff]/45 text-[#9ce7ff] text-xs uppercase tracking-wider cursor-pointer"
            >
              Play 24h Demo Timelapse (D)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
