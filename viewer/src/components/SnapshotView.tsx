import { useEffect, useMemo, useRef, useState } from 'react';
import { buildHeatmapSplats, exportSnapshotPng } from '../engine/aggregateField';
import { buildDemoSnapshotBundle } from '../grpc/demoStream';
import { fetchSnapshotBundle, type SnapshotBundle } from '../grpc/liveMapClient';
import { GLOBAL_CAMERA } from '../renderer/mollweide';
import { WebGLMapRenderer } from '../renderer/WebGLMapRenderer';
import { activeAlertCountries, CloudflareOutageOverlay, computePlacedAlerts } from './CloudflareOutageOverlay';

const SNAPSHOT_MAP_SCALE = 0.85;
const SNAPSHOT_Y_OFFSET = 0.0;

declare global {
  interface Window {
    __SNAPSHOT_READY__?: {
      ok: boolean;
      timestampSec: number;
      windowSeconds: number;
      eventCount: number;
      alertCount: number;
      error?: string;
    };
  }
}

export interface SnapshotConfig {
  endpoint: string;
  demo: boolean;
  windowSeconds: number;
  solar: boolean;
  cities: boolean;
  download: boolean;
  refreshSeconds: number;
  solarTimeIso: string | null;
  stressAlerts?: boolean;
}

export function SnapshotView({ config }: { config: SnapshotConfig }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGLMapRenderer | null>(null);
  const bundleRef = useRef<SnapshotBundle | null>(null);
  const downloadedRef = useRef(false);

  const [bundle, setBundle] = useState<SnapshotBundle | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [assetsReady, setAssetsReady] = useState(false);
  const [aspect, setAspect] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth / Math.max(1, window.innerHeight) : 16 / 9,
  );

  // Initialize centered WebGL2 renderer and load base cartographic layers
  useEffect(() => {
    window.__SNAPSHOT_READY__ = undefined;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: WebGLMapRenderer;
    try {
      renderer = new WebGLMapRenderer(canvas, {
        mapScale: SNAPSHOT_MAP_SCALE,
        yOffset: SNAPSHOT_Y_OFFSET,
        preserveDrawingBuffer: true,
      });
    } catch (err) {
      console.error('[Snapshot] Failed to initialize WebGL2:', err);
      setWebglError('WebGL2 is required for snapshot rendering.');
      window.__SNAPSHOT_READY__ = {
        ok: false,
        timestampSec: Math.floor(Date.now() / 1000),
        windowSeconds: config.windowSeconds,
        eventCount: 0,
        alertCount: 0,
        error: String(err),
      };
      return;
    }

    rendererRef.current = renderer;
    renderer.setCamera(GLOBAL_CAMERA.cx, GLOBAL_CAMERA.cy, GLOBAL_CAMERA.zoom);
    renderer.setSolarEnabled(config.solar);
    renderer.setCityIpsEnabled(config.cities);
    if (config.solarTimeIso) {
      const parsed = new Date(config.solarTimeIso);
      if (!Number.isNaN(parsed.getTime())) {
        renderer.updateSolarPosition(parsed);
      }
    } else {
      renderer.updateSolarPosition(new Date());
    }

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      renderer.resize(w, h, window.devicePixelRatio || 1);
      setAspect(w / Math.max(1, h));
      renderer.render(0);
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
          // Fall back to bundled texture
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
      renderer.render(0);
      setAssetsReady(true);
    });

    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      rendererRef.current = null;
      renderer.dispose();
    };
  }, [config.cities, config.demo, config.endpoint, config.solar, config.solarTimeIso, config.windowSeconds]);

  // Fetch 1m/5m aggregate activity + recent alerts + Cloudflare outages
  useEffect(() => {
    const ac = new AbortController();
    let timerId: number | null = null;

    const loadOnce = async () => {
      try {
        const nextBundle = config.demo
          ? buildDemoSnapshotBundle(config.windowSeconds, Boolean(config.stressAlerts))
          : await fetchSnapshotBundle(config.endpoint, config.windowSeconds, ac.signal);
        if (ac.signal.aborted) return;
        bundleRef.current = nextBundle;
        setBundle(nextBundle);
      } catch (err) {
        if (ac.signal.aborted) return;
        console.error('[Snapshot] Failed to load aggregate data:', err);
        const fallback: SnapshotBundle = {
          windowSeconds: config.windowSeconds,
          timestampSec: Math.floor(Date.now() / 1000),
          events: [],
          anomalies: [],
          cloudflareOutages: [],
        };
        bundleRef.current = fallback;
        setBundle(fallback);
      }
    };

    void loadOnce();
    if (config.refreshSeconds > 0) {
      timerId = window.setInterval(() => {
        void loadOnce();
      }, config.refreshSeconds * 1000);
    }

    return () => {
      ac.abort();
      if (timerId !== null) window.clearInterval(timerId);
    };
  }, [config.demo, config.endpoint, config.refreshSeconds, config.stressAlerts, config.windowSeconds]);

  const placedMarkers = useMemo(() => {
    if (!bundle) return [];
    return computePlacedAlerts({
      outages: bundle.cloudflareOutages,
      anomalies: bundle.anomalies,
      camera: GLOBAL_CAMERA,
      mapScale: SNAPSHOT_MAP_SCALE,
      aspect,
      yOffset: SNAPSHOT_Y_OFFSET,
      fullFrame: true,
      showAllAlerts: true,
    });
  }, [bundle, aspect]);

  // Upload GPU aggregate points, render deterministic frame, signal readiness, and optionally download PNG
  useEffect(() => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas || !assetsReady || !bundle) return;

    if (!config.solarTimeIso) {
      renderer.updateSolarPosition(new Date(bundle.timestampSec * 1000));
    }

    const splats = buildHeatmapSplats(
      bundle.events,
      bundle.anomalies,
      bundle.cloudflareOutages,
    );
    renderer.setAlertCountries(activeAlertCountries(bundle.cloudflareOutages, bundle.anomalies), true);
    renderer.resetHeatmapField();
    renderer.setHeatmapSplats(splats);
    renderer.render(0);

    let cancelled = false;
    const finalize = async () => {
      if (document.fonts && document.fonts.ready) {
        try {
          await document.fonts.ready;
        } catch {
          // Non-fatal
        }
      }
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        renderer.render(0);
        requestAnimationFrame(() => {
          if (cancelled) return;
          renderer.render(0);
          window.__SNAPSHOT_READY__ = {
            ok: true,
            timestampSec: bundle.timestampSec,
            windowSeconds: bundle.windowSeconds,
            eventCount: bundle.events.length,
            alertCount: placedMarkers.length,
          };
          if (config.download && !downloadedRef.current) {
            downloadedRef.current = true;
            exportSnapshotPng(canvas, placedMarkers, bundle.timestampSec, bundle.windowSeconds);
          }
        });
      });
    };

    void finalize();
    return () => {
      cancelled = true;
    };
  }, [assetsReady, bundle, config.download, config.solarTimeIso, placedMarkers]);

  // Press P or S in interactive snapshot preview to download a full-res composite PNG
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'p' || key === 's') {
        const canvas = canvasRef.current;
        const current = bundleRef.current;
        if (!canvas || !current) return;
        rendererRef.current?.render(0);
        exportSnapshotPng(canvas, placedMarkers, current.timestampSec, current.windowSeconds);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [placedMarkers]);

  if (webglError) {
    return (
      <main className="w-screen h-screen bg-[#03060c] flex items-center justify-center p-8">
        <p className="text-[#ff5c6c] font-mono text-sm">{webglError}</p>
      </main>
    );
  }

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#03060c]">
      <canvas ref={canvasRef} className="block w-full h-full" />

      {bundle && (
        <CloudflareOutageOverlay
          outages={bundle.cloudflareOutages}
          anomalies={bundle.anomalies}
          camera={GLOBAL_CAMERA}
          mapScale={SNAPSHOT_MAP_SCALE}
          aspect={aspect}
          yOffset={SNAPSHOT_Y_OFFSET}
          fullFrame={true}
          staticPins={true}
          showAllAlerts={true}
          outskirtCards={true}
          animateLifecycle={false}
        />
      )}
    </div>
  );
}
