import { useEffect, useRef } from 'react';
import type { SlideId } from './BroadcastDeck';

interface SnowOverlayProps {
  active: boolean;
  activeSlide: SlideId;
  hideUi?: boolean;
  targetFps?: number;
}

interface Snowflake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseVy: number;
  radius: number;
  depth: number; // 0.25 (far) .. 1.0 (near)
  flutterPhase: number;
  flutterFreq: number;
  flutterAmp: number;
  alpha: number;
  twinklePhase: number;
}

interface ShedClump {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  life: number;
  maxLife: number;
}

interface ShedCurtain {
  left: number;
  binWidth: number;
  startInset: number;
  endInset: number;
  width: number;
  baseYs: Float32Array;
  heights: Float32Array;
  offsetsY: Float32Array;
  vys: Float32Array;
  offsetsX: Float32Array;
  gravityScale: Float32Array;
  life: number;
  maxLife: number;
}

interface WindGust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radiusX: number;
  radiusY: number;
  strengthX: number;
  strengthY: number;
  swirl: number;
  life: number;
  maxLife: number;
}

interface SurfaceBank {
  key: string;
  el: Element;
  isDeck: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
  radiusTL: number;
  radiusTR: number;
  bins: Float32Array;
  binWidth: number;
  maxDepth: number;
}

function parseCornerRadius(raw: string, maxR: number): number {
  const val = Number.parseFloat(raw);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.min(val, maxR);
}

/** Exact Y coordinate of a rounded-rectangle panel's top border at horizontal position `px`. */
function surfaceTopY(bank: SurfaceBank, px: number): number {
  const { left, top, width, radiusTL, radiusTR } = bank;
  const fromLeft = px - left;
  if (radiusTL > 0 && fromLeft < radiusTL) {
    const dx = radiusTL - Math.max(0, fromLeft);
    return top + radiusTL - Math.sqrt(Math.max(0, radiusTL * radiusTL - dx * dx));
  }
  const fromRight = left + width - px;
  if (radiusTR > 0 && fromRight < radiusTR) {
    const dx = radiusTR - Math.max(0, fromRight);
    return top + radiusTR - Math.sqrt(Math.max(0, radiusTR * radiusTR - dx * dx));
  }
  return top;
}

const MAX_SHED_CLUMPS = 280;
const MAX_SHED_CURTAINS = 16;
const SURFACE_SELECTOR = '[data-snow-surface], .hud-panel';

function surfaceKeyForElement(el: Element, idx: number): string {
  const explicit = el.getAttribute('data-snow-surface');
  if (explicit) return explicit;
  const aria = el.getAttribute('aria-label');
  if (aria) return `aria:${aria.slice(0, 48)}`;
  if (el.tagName === 'HEADER') return 'header-badge';
  return `panel:${idx}`;
}

export function SnowOverlay({
  active,
  activeSlide,
  hideUi = false,
  targetFps = 60,
}: SnowOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevSlideRef = useRef<SlideId>(activeSlide);
  const knockDeckSignalRef = useRef(0);

  // Trigger a snow knock-off burst on the lower-third deck whenever the active panel switches.
  useEffect(() => {
    if (!active) {
      prevSlideRef.current = activeSlide;
      return;
    }
    if (prevSlideRef.current !== activeSlide) {
      prevSlideRef.current = activeSlide;
      knockDeckSignalRef.current += 1;
    }
  }, [active, activeSlide]);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let backingScale = 1;
    let scaleUnit = Math.max(0.75, Math.min(2.2, width / 1920));

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      // Cap backing buffer to <=1920px wide (CSS scales to 4K smoothly for soft snow)
      // to cut GPU pixel fill & VRAM by 4x on 4K broadcast captures.
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      backingScale = Math.min(dpr, 1920 / Math.max(1, width));
      scaleUnit = Math.max(0.75, Math.min(2.2, width / 1920));
      canvas.width = Math.max(1, Math.round(width * backingScale));
      canvas.height = Math.max(1, Math.round(height * backingScale));
      ctx.setTransform(backingScale, 0, 0, backingScale, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    // Pre-render offscreen snowflake sprites once to avoid per-frame radial gradients & paths.
    const makeSprite = (size: number, soft: boolean): HTMLCanvasElement => {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      if (g) {
        const half = size / 2;
        const grad = g.createRadialGradient(half, half, 0, half, half, half);
        if (soft) {
          grad.addColorStop(0, 'rgba(248, 252, 255, 1)');
          grad.addColorStop(0.5, 'rgba(220, 240, 255, 0.58)');
          grad.addColorStop(1, 'rgba(200, 230, 255, 0)');
        } else {
          grad.addColorStop(0, 'rgba(244, 250, 255, 1)');
          grad.addColorStop(0.72, 'rgba(234, 245, 255, 0.85)');
          grad.addColorStop(1, 'rgba(220, 238, 255, 0)');
        }
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);
      }
      return c;
    };
    const crispSprite = makeSprite(16, false);
    const bokehSprite = makeSprite(32, true);

    // Build multi-depth snowflake pool
    const flakeCount = Math.round(180 + Math.min(70, (width * height) / 48000));
    const flakes: Snowflake[] = [];
    const spawnFlake = (randomY: boolean): Snowflake => {
      const r = Math.random();
      // Weighted toward distant/mid flakes for natural atmospheric depth
      const depth = r < 0.45 ? 0.28 + Math.random() * 0.25 : r < 0.82 ? 0.55 + Math.random() * 0.25 : 0.82 + Math.random() * 0.22;
      const radius = (0.95 + depth * 2.55) * scaleUnit;
      const baseVy = (26 + depth * 64 + Math.random() * 14) * scaleUnit;
      return {
        x: Math.random() * (width + 160) - 80,
        y: randomY ? Math.random() * height : -12 - Math.random() * 48,
        vx: (Math.random() - 0.5) * 18 * scaleUnit,
        vy: baseVy,
        baseVy,
        radius,
        depth,
        flutterPhase: Math.random() * Math.PI * 2,
        flutterFreq: 0.7 + Math.random() * 1.4,
        flutterAmp: (8 + depth * 18) * scaleUnit,
        alpha: 0.28 + depth * 0.62,
        twinklePhase: Math.random() * Math.PI * 2,
      };
    };
    for (let i = 0; i < flakeCount; i++) {
      flakes.push(spawnFlake(true));
    }

    const shedClumps: ShedClump[] = [];
    const shedCurtains: ShedCurtain[] = [];
    const gusts: WindGust[] = [];
    const banks = new Map<string, SurfaceBank>();

    // Spatially-varying wind field + localized traveling gust cells
    let simTime = Math.random() * 100;
    let nextGustIn = 1.2 + Math.random() * 2.5;
    let lastKnockSignal = knockDeckSignalRef.current;
    let lastSurfaceScanMs = 0;

    const spawnGust = (): WindGust => {
      const dir = Math.random() < 0.68 ? 1 : -1;
      const radiusX = (180 + Math.random() * 240) * scaleUnit;
      const radiusY = (110 + Math.random() * 170) * scaleUnit;
      const startX =
        Math.random() < 0.55
          ? dir > 0
            ? -radiusX * 0.4
            : width + radiusX * 0.4
          : Math.random() * width;
      return {
        x: startX,
        y: (0.08 + Math.random() * 0.84) * height,
        vx: dir * (135 + Math.random() * 165) * scaleUnit,
        vy: (Math.random() - 0.5) * 42 * scaleUnit,
        radiusX,
        radiusY,
        strengthX: dir * (110 + Math.random() * 145) * scaleUnit,
        strengthY: (Math.random() - 0.6) * 48 * scaleUnit, // Slight updraft bias in gusts
        swirl: (Math.random() - 0.5) * 70 * scaleUnit,
        life: 0,
        maxLife: 3.8 + Math.random() * 4.4,
      };
    };

    const sampleLocalWind = (px: number, py: number): { wx: number; wy: number } => {
      // Normalized spatial coordinates so wind eddies vary smoothly across the frame
      const nx = px / Math.max(1, width);
      const ny = py / Math.max(1, height);

      // Layered non-uniform ambient eddies (no single uniform direction across the whole screen)
      let wx =
        (Math.sin(nx * 3.7 + simTime * 0.27) * 24 +
          Math.cos(ny * 4.9 - simTime * 0.34 + nx * 1.8) * 18 +
          Math.sin((nx - ny) * 6.2 + simTime * 0.51) * 11 +
          8) *
        scaleUnit;
      let wy =
        (Math.cos(nx * 4.4 - simTime * 0.29) * 9 +
          Math.sin(ny * 3.8 + simTime * 0.41) * 7) *
        scaleUnit;

      // Add localized traveling gust pockets with elliptical Gaussian falloff + eddy swirl
      for (let i = 0; i < gusts.length; i++) {
        const g = gusts[i];
        const dx = (px - g.x) / g.radiusX;
        const dy = (py - g.y) / g.radiusY;
        const distSq = dx * dx + dy * dy;
        if (distSq >= 3.2) continue;
        const env = Math.sin(Math.PI * (g.life / g.maxLife));
        const falloff = Math.exp(-distSq * 1.15) * env;
        wx += (g.strengthX - dy * g.swirl) * falloff;
        wy += (g.strengthY + dx * g.swirl * 0.55) * falloff;
      }

      return { wx, wy };
    };

    const shedBankSnow = (bank: SurfaceBank, strength = 1.0) => {
      const { bins, binWidth, left, width: bw } = bank;
      let maxH = 0;
      for (let i = 0; i < bins.length; i++) {
        if (bins[i] > maxH) maxH = bins[i];
      }
      if (maxH < 0.6 * scaleUnit) {
        bins.fill(0);
        return;
      }

      const n = bins.length;
      const baseYs = new Float32Array(n);
      const heights = new Float32Array(n);
      const offsetsY = new Float32Array(n);
      const vys = new Float32Array(n);
      const offsetsX = new Float32Array(n);
      const gravityScale = new Float32Array(n);

      const p1 = Math.random() * Math.PI * 2;
      const p2 = Math.random() * Math.PI * 2;
      const p3 = Math.random() * Math.PI * 2;

      for (let i = 0; i < n; i++) {
        const px = left + (i + 0.5) * binWidth;
        baseYs[i] = surfaceTopY(bank, px);
        heights[i] = bins[i];
        // Smoothly varying initial slump speed across the continuous snowdrift (never upward)
        const u = i / Math.max(1, n - 1);
        const wave =
          0.5 +
          0.28 * Math.sin(u * Math.PI * 3.2 + p1) +
          0.16 * Math.cos(u * Math.PI * 6.8 + p2) +
          0.08 * Math.sin(u * Math.PI * 13.5 + p3);
        const weightFactor = 0.72 + 0.45 * (bins[i] / Math.max(1, maxH));
        vys[i] = (4 + Math.max(0, wave) * 26 * strength) * scaleUnit;
        gravityScale[i] = (0.78 + Math.max(0, wave) * 0.44) * weightFactor;
      }

      if (shedCurtains.length >= MAX_SHED_CURTAINS) {
        shedCurtains.shift();
      }
      shedCurtains.push({
        left,
        binWidth,
        startInset: Math.max(2, bank.radiusTL * 0.22),
        endInset: Math.max(2, bank.radiusTR * 0.22),
        width: bw,
        baseYs,
        heights,
        offsetsY,
        vys,
        offsetsX,
        gravityScale,
        life: 0,
        maxLife: 1.05 + Math.random() * 0.45,
      });

      bins.fill(0);
    };

    const spillSideClump = (bank: SurfaceBank, side: -1 | 1, sizeScale = 1.0) => {
      const edgeX =
        side < 0
          ? bank.left + Math.max(1, bank.radiusTL * 0.22)
          : bank.left + bank.width - Math.max(1, bank.radiusTR * 0.22);
      const edgeY = surfaceTopY(bank, edgeX) + 0.5 * scaleUnit;
      const { wx } = sampleLocalWind(edgeX, edgeY);

      // Soft powdery wisps trickling gently off the rounded corner
      const count = 2 + Math.floor(Math.random() * 2);
      for (let k = 0; k < count; k++) {
        if (shedClumps.length >= MAX_SHED_CLUMPS) {
          shedClumps.shift();
        }
        shedClumps.push({
          x: edgeX + side * (0.6 + Math.random() * 2.4) * scaleUnit,
          y: edgeY + (Math.random() - 0.3) * 2 * scaleUnit,
          vx: side * (8 + Math.random() * 14) * scaleUnit + wx * 0.32,
          vy: (10 + Math.random() * 22) * scaleUnit,
          radius: (0.7 + Math.random() * 0.95) * scaleUnit * sizeScale,
          alpha: 0.45 + Math.random() * 0.3,
          life: 0,
          maxLife: 0.6 + Math.random() * 0.55,
        });
      }
    };

    const scanSurfaces = () => {
      if (hideUi) {
        banks.clear();
        return;
      }
      const nodes = document.querySelectorAll(SURFACE_SELECTOR);
      const seen = new Set<string>();
      const binWidth = Math.max(6, Math.round(7 * scaleUnit));
      const panelMaxDepth = Math.round(10.5 * scaleUnit);
      const deckMaxDepth = Math.round(18.5 * scaleUnit);

      nodes.forEach((el, idx) => {
        // Skip elements nested inside another snow surface (e.g. charts/cards inside the deck)
        if (el.parentElement?.closest(SURFACE_SELECTOR)) return;
        const rect = el.getBoundingClientRect();
        // Skip hidden, tiny, or offscreen elements
        if (rect.width < 60 || rect.height < 20) return;
        if (rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) return;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) < 0.15) {
          return;
        }

        const key = surfaceKeyForElement(el, idx);
        seen.add(key);
        const isDeck =
          el.getAttribute('data-snow-surface') === 'deck' ||
          (rect.width > width * 0.55 && rect.bottom > height * 0.86);
        const maxDepth = isDeck ? deckMaxDepth : panelMaxDepth;
        const maxR = Math.min(rect.width * 0.5, rect.height * 0.5);
        const radiusTL = parseCornerRadius(style.borderTopLeftRadius, maxR);
        const radiusTR = parseCornerRadius(style.borderTopRightRadius, maxR);

        const existing = banks.get(key);
        if (existing) {
          const moved =
            Math.abs(existing.left - rect.left) > 10 ||
            Math.abs(existing.top - rect.top) > 10 ||
            Math.abs(existing.width - rect.width) > 16;
          if (moved) {
            shedBankSnow(existing, 0.9);
            const binCount = Math.max(8, Math.ceil(rect.width / binWidth));
            existing.bins = new Float32Array(binCount);
            existing.binWidth = rect.width / binCount;
          }
          existing.el = el;
          existing.isDeck = isDeck;
          existing.left = rect.left;
          existing.top = rect.top;
          existing.width = rect.width;
          existing.height = rect.height;
          existing.radiusTL = radiusTL;
          existing.radiusTR = radiusTR;
          existing.maxDepth = maxDepth;
        } else {
          const binCount = Math.max(8, Math.ceil(rect.width / binWidth));
          banks.set(key, {
            key,
            el,
            isDeck,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            radiusTL,
            radiusTR,
            bins: new Float32Array(binCount),
            binWidth: rect.width / binCount,
            maxDepth,
          });
        }
      });

      // Any panel that disappeared sheds its snow into the air!
      for (const [key, bank] of banks.entries()) {
        if (!seen.has(key)) {
          shedBankSnow(bank, 0.85);
          banks.delete(key);
        }
      }
    };

    const depositSnow = (bank: SurfaceBank, hitX: number, amount: number) => {
      const { bins, binWidth, left, maxDepth } = bank;
      const center = Math.floor((hitX - left) / binWidth);
      if (center < 0 || center >= bins.length) return;
      const effectiveAmount = bank.isDeck ? amount * 1.38 : amount;
      const edgeTaper = (idx: number) => {
        const px = left + (idx + 0.5) * binWidth;
        const fromLeft = px - left;
        const fromRight = left + bank.width - px;
        let cornerFactor = 1.0;
        if (bank.radiusTL > 2 && fromLeft < bank.radiusTL) {
          cornerFactor = Math.min(cornerFactor, Math.max(0.08, fromLeft / bank.radiusTL));
        }
        if (bank.radiusTR > 2 && fromRight < bank.radiusTR) {
          cornerFactor = Math.min(cornerFactor, Math.max(0.08, fromRight / bank.radiusTR));
        }
        const edgeDist = Math.min(idx, bins.length - 1 - idx);
        const endFactor = edgeDist < 3 ? 0.35 + edgeDist * 0.22 : 1.0;
        return Math.min(cornerFactor, endFactor);
      };
      // Gaussian splash across 5 neighboring bins for organic rounded snowdrifts
      const weights = [0.22, 0.55, 1.0, 0.55, 0.22];
      let spilledLeft = false;
      let spilledRight = false;
      for (let offset = -2; offset <= 2; offset++) {
        const idx = center + offset;
        if (idx < 0 || idx >= bins.length) continue;
        const cap = maxDepth * edgeTaper(idx);
        const nextVal = bins[idx] + effectiveAmount * weights[offset + 2];
        if (nextVal > cap && cap > 0.6 * scaleUnit) {
          if (idx <= 2 && !spilledLeft) spilledLeft = true;
          else if (idx >= bins.length - 3 && !spilledRight) spilledRight = true;
        }
        bins[idx] = Math.min(cap, nextVal);
      }
      // Subtle lateral relaxation (snow avalanches gently off steep peaks)
      for (let i = Math.max(1, center - 3); i <= Math.min(bins.length - 2, center + 3); i++) {
        const avg = (bins[i - 1] + bins[i] * 2 + bins[i + 1]) * 0.25;
        bins[i] = bins[i] * 0.72 + avg * 0.28;
      }
      // Excess snow near panel edges slides off the sides
      if (spilledLeft && Math.random() < 0.45) {
        bins[0] = Math.max(0, bins[0] - 0.3 * scaleUnit);
        spillSideClump(bank, -1, bank.isDeck ? 1.15 : 0.95);
      }
      if (spilledRight && Math.random() < 0.45) {
        bins[bins.length - 1] = Math.max(0, bins[bins.length - 1] - 0.3 * scaleUnit);
        spillSideClump(bank, 1, bank.isDeck ? 1.15 : 0.95);
      }
    };

    let rafId = 0;
    let lastFrameMs = performance.now();
    const minFrameIntervalMs = targetFps >= 58 ? 0 : 1000 / Math.max(15, targetFps) - 1.5;

    const frame = (nowMs: number) => {
      rafId = window.requestAnimationFrame(frame);
      if (minFrameIntervalMs > 0 && nowMs - lastFrameMs < minFrameIntervalMs) {
        return;
      }
      const dt = Math.min(0.06, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      simTime += dt;

      if (nowMs - lastSurfaceScanMs > 280) {
        lastSurfaceScanMs = nowMs;
        scanSurfaces();
      }

      // If the lower-third broadcast deck switched slides, knock off its accumulated snow
      if (knockDeckSignalRef.current !== lastKnockSignal) {
        lastKnockSignal = knockDeckSignalRef.current;
        for (const bank of banks.values()) {
          if (bank.isDeck) {
            shedBankSnow(bank, 1.15);
          }
        }
      }

      // Advance localized traveling gust cells
      nextGustIn -= dt;
      if (nextGustIn <= 0 && gusts.length < 3) {
        gusts.push(spawnGust());
        nextGustIn = 2.4 + Math.random() * 3.8;
      }
      for (let i = gusts.length - 1; i >= 0; i--) {
        const g = gusts[i];
        g.life += dt;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
        if (g.life >= g.maxLife) {
          gusts.splice(i, 1);
        }
      }

      // Wind sweeping across snow-covered panels lifts spindrift wisps and spills snow off edges
      if (!hideUi && shedClumps.length < MAX_SHED_CLUMPS - 8) {
        for (const bank of banks.values()) {
          const midX = bank.left + bank.width * 0.5;
          const { wx } = sampleLocalWind(midX, bank.top);
          const absWx = Math.abs(wx);
          if (gusts.length > 0 && absWx > 78 * scaleUnit && Math.random() < dt * 8) {
            const binIdx = Math.floor(Math.random() * bank.bins.length);
            const h = bank.bins[binIdx];
            if (h > 2.2 * scaleUnit) {
              bank.bins[binIdx] = Math.max(0, h - 0.35 * scaleUnit);
              const sx = bank.left + (binIdx + 0.5) * bank.binWidth;
              shedClumps.push({
                x: sx,
                y: surfaceTopY(bank, sx) - h,
                vx: wx * (0.7 + Math.random() * 0.45),
                vy: (-18 - Math.random() * 34) * scaleUnit,
                radius: (1.0 + Math.random() * 1.4) * scaleUnit,
                alpha: 0.65 + Math.random() * 0.25,
                life: 0,
                maxLife: 0.7 + Math.random() * 0.7,
              });
            }
          }
          // Gentle wind-driven spill off the downwind edge of panels
          if (absWx > 24 * scaleUnit && Math.random() < dt * (0.9 + Math.min(3.5, absWx / (35 * scaleUnit)))) {
            const side: -1 | 1 = wx >= 0 ? 1 : -1;
            const edgeIdx =
              side < 0
                ? Math.min(2, bank.bins.length - 1)
                : Math.max(0, bank.bins.length - 3);
            if (bank.bins[edgeIdx] > 1.4 * scaleUnit) {
              bank.bins[edgeIdx] = Math.max(0, bank.bins[edgeIdx] - 0.3 * scaleUnit);
              spillSideClump(bank, side, bank.isDeck ? 1.1 : 0.9);
            }
          }
        }
      }

      ctx.clearRect(0, 0, width, height);

      // 1. Update & render falling snowflakes
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const prevY = f.y;
        const flutter = Math.sin(simTime * f.flutterFreq + f.flutterPhase) * f.flutterAmp;
        const { wx, wy } = sampleLocalWind(f.x, f.y);
        const depthScale = 0.42 + f.depth * 0.78;
        const localWindX = wx * depthScale + flutter;
        // Horizontal drag toward local spatially-varying wind vector
        const drag = 1.65 + (1 - f.depth) * 1.5;
        f.vx += (localWindX - f.vx) * Math.min(1, dt * drag);
        // Vertical terminal velocity modulated by local updrafts/eddies + flutter
        const targetVy =
          f.baseVy +
          wy * depthScale +
          Math.cos(simTime * f.flutterFreq * 0.7 + f.flutterPhase) * 6 * scaleUnit;
        f.vy += (targetVy - f.vy) * Math.min(1, dt * 2.4);

        f.x += f.vx * dt;
        f.y += f.vy * dt;

        // Check landing on UI panels (mid & foreground flakes accumulate on panel top edges)
        let landed = false;
        if (!hideUi && f.depth > 0.44 && f.vy > 0) {
          for (const bank of banks.values()) {
            if (f.x >= bank.left + 2 && f.x <= bank.left + bank.width - 2) {
              const binIdx = Math.min(
                bank.bins.length - 1,
                Math.max(0, Math.floor((f.x - bank.left) / bank.binWidth)),
              );
              const surfaceY = surfaceTopY(bank, f.x) - bank.bins[binIdx] * 0.55;
              if (prevY <= surfaceY + 4 && f.y >= surfaceY) {
                // Only capture a fraction so snow drifts past panels naturally too
                if (Math.random() < 0.62) {
                  depositSnow(bank, f.x, (0.42 + f.radius * 0.18) * scaleUnit);
                  landed = true;
                  break;
                }
              }
            }
          }
        }

        if (landed || f.y > height + 16) {
          flakes[i] = spawnFlake(false);
          continue;
        }
        if (f.x > width + 80) f.x = -70;
        else if (f.x < -80) f.x = width + 70;

        const twinkle = 0.85 + 0.15 * Math.sin(simTime * 2.4 + f.twinklePhase);
        const alpha = f.alpha * twinkle;
        const isBokeh = f.radius > 2.3 * scaleUnit;
        const drawR = isBokeh ? f.radius * 1.55 : f.radius * 1.2;
        ctx.globalAlpha = alpha;
        ctx.drawImage(
          isBokeh ? bokehSprite : crispSprite,
          f.x - drawR,
          f.y - drawR,
          drawR * 2,
          drawR * 2,
        );
      }
      ctx.globalAlpha = 1;

      // 2. Render accumulated snow banks along the top edge of UI panels
      if (!hideUi) {
        for (const bank of banks.values()) {
          const { bins, binWidth, left, top, width: bw } = bank;
          let hasSnow = false;
          for (let i = 0; i < bins.length; i++) {
            if (bins[i] > 0.35) {
              hasSnow = true;
              break;
            }
          }
          if (!hasSnow) continue;

          // Smooth snowdrift path hugging the rounded top border of the panel
          const startInset = Math.max(2, bank.radiusTL * 0.22);
          const endInset = Math.max(2, bank.radiusTR * 0.22);
          const startX = left + startInset;
          const endX = left + bw - endInset;
          const basePad = 1.4 * scaleUnit;
          const maxCornerDrop = Math.max(bank.radiusTL, bank.radiusTR);

          ctx.beginPath();
          ctx.moveTo(startX, surfaceTopY(bank, startX) + basePad);

          let firstPt = true;
          let prevX = startX;
          let prevY = surfaceTopY(bank, startX);
          for (let i = 0; i < bins.length; i++) {
            const px = left + (i + 0.5) * binWidth;
            if (px < startX || px > endX) continue;
            const py = surfaceTopY(bank, px) - bins[i];
            if (firstPt) {
              ctx.lineTo(px, py);
              firstPt = false;
            } else {
              const midX = (prevX + px) * 0.5;
              const midY = (prevY + py) * 0.5;
              ctx.quadraticCurveTo(prevX, prevY, midX, midY);
            }
            prevX = px;
            prevY = py;
          }
          ctx.lineTo(endX, surfaceTopY(bank, endX) + basePad);

          // Trace back along the panel's rounded top contour so snow hugs curved corners
          const rightCornerStart = left + bw - bank.radiusTR;
          if (bank.radiusTR > 2 && endX > rightCornerStart) {
            const steps = 6;
            for (let s = 1; s <= steps; s++) {
              const x = endX - ((endX - rightCornerStart) * s) / steps;
              ctx.lineTo(x, surfaceTopY(bank, x) + basePad);
            }
          }
          const leftCornerEnd = left + bank.radiusTL;
          if (bank.radiusTL > 2 && startX < leftCornerEnd) {
            ctx.lineTo(leftCornerEnd, top + basePad);
            const steps = 6;
            for (let s = 1; s <= steps; s++) {
              const x = leftCornerEnd - ((leftCornerEnd - startX) * s) / steps;
              ctx.lineTo(x, surfaceTopY(bank, x) + basePad);
            }
          }
          ctx.closePath();

          // Soft snow gradient: bright frost white on top, cool glacier tint at base
          const grad = ctx.createLinearGradient(
            0,
            top - bank.maxDepth,
            0,
            top + Math.min(maxCornerDrop * 0.65, 16 * scaleUnit) + 2 * scaleUnit,
          );
          grad.addColorStop(0, 'rgba(252, 254, 255, 0.96)');
          grad.addColorStop(0.7, 'rgba(228, 241, 255, 0.92)');
          grad.addColorStop(1, 'rgba(176, 210, 242, 0.68)');
          ctx.fillStyle = grad;
          ctx.fill();

          // Subtle crisp highlight along the ridge crest
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
          ctx.lineWidth = Math.max(0.8, 0.9 * scaleUnit);
          ctx.stroke();
        }
      }

      // 3. Update & render continuous slumping snow curtains dissolving into powder
      for (let cIdx = shedCurtains.length - 1; cIdx >= 0; cIdx--) {
        const c = shedCurtains[cIdx];
        c.life += dt;
        if (c.life >= c.maxLife) {
          shedCurtains.splice(cIdx, 1);
          continue;
        }
        const t = c.life / c.maxLife;
        const n = c.heights.length;
        const midX = c.left + c.width * 0.5;
        const midY = c.baseYs[Math.floor(n * 0.5)] + c.offsetsY[Math.floor(n * 0.5)];
        const { wx } = sampleLocalWind(midX, midY);

        for (let i = 0; i < n; i++) {
          c.vys[i] += 235 * scaleUnit * c.gravityScale[i] * dt;
          c.offsetsY[i] += c.vys[i] * dt;
          c.offsetsX[i] += wx * (0.28 + 0.22 * c.gravityScale[i]) * dt;
        }
        // Soft lateral coupling so the falling snow stretches like a cohesive powder curtain
        for (let i = 1; i < n - 1; i++) {
          c.offsetsY[i] =
            c.offsetsY[i] * 0.84 + (c.offsetsY[i - 1] + c.offsetsY[i + 1]) * 0.08;
        }

        // Continuously dissolve fine powder snowflakes out of the falling snowdrift
        const powderRate = Math.min(8, Math.ceil((n / 18) * (1 - t * 0.5)));
        for (let p = 0; p < powderRate; p++) {
          if (shedClumps.length >= MAX_SHED_CLUMPS) break;
          if (Math.random() > dt * 28) continue;
          const bi = Math.floor(Math.random() * n);
          const h = c.heights[bi];
          if (h < 0.7 * scaleUnit) continue;
          const px = c.left + (bi + 0.5) * c.binWidth + c.offsetsX[bi];
          const py = c.baseYs[bi] + c.offsetsY[bi] - Math.random() * h;
          shedClumps.push({
            x: px + (Math.random() - 0.5) * c.binWidth,
            y: py,
            vx: wx * (0.4 + Math.random() * 0.35) + (Math.random() - 0.5) * 18 * scaleUnit,
            vy: c.vys[bi] * (0.45 + Math.random() * 0.35),
            radius: (0.75 + Math.random() * 1.15) * scaleUnit,
            alpha: (0.45 + Math.random() * 0.35) * (1 - t * 0.5),
            life: 0,
            maxLife: 0.45 + Math.random() * 0.45,
          });
        }

        // Soft fade and slight vertical fluffing as the snow disperses in air
        const alpha = Math.pow(Math.max(0, 1 - t), 1.35);
        const fluff = 1 + t * 0.45;
        const startX = c.left + c.startInset;
        const endX = c.left + c.width - c.endInset;
        const basePad = (1.4 + t * 2.2) * scaleUnit;

        const drawRibbon = (padY: number, fillStyle: string) => {
          ctx.beginPath();
          let started = false;
          let prevX = 0;
          let prevTopY = 0;
          const keptIdx: number[] = [];

          for (let i = 0; i < n; i++) {
            const rawX = c.left + (i + 0.5) * c.binWidth;
            if (rawX < startX || rawX > endX) continue;
            keptIdx.push(i);
            const px = rawX + c.offsetsX[i];
            const topY = c.baseYs[i] + c.offsetsY[i] - c.heights[i] * fluff - padY;
            if (!started) {
              ctx.moveTo(px, c.baseYs[i] + c.offsetsY[i] + basePad + padY);
              ctx.lineTo(px, topY);
              started = true;
            } else {
              const mx = (prevX + px) * 0.5;
              const my = (prevTopY + topY) * 0.5;
              ctx.quadraticCurveTo(prevX, prevTopY, mx, my);
            }
            prevX = px;
            prevTopY = topY;
          }
          if (keptIdx.length < 2) return;
          ctx.lineTo(prevX, prevTopY);

          // Trace soft undulating underside back right-to-left (no rigid straight line)
          for (let k = keptIdx.length - 1; k >= 0; k--) {
            const i = keptIdx[k];
            const px = c.left + (i + 0.5) * c.binWidth + c.offsetsX[i];
            const botY = c.baseYs[i] + c.offsetsY[i] + basePad + padY;
            if (k === keptIdx.length - 1) {
              ctx.lineTo(px, botY);
            } else {
              const nextI = keptIdx[k + 1];
              const nx = c.left + (nextI + 0.5) * c.binWidth + c.offsetsX[nextI];
              const nBotY = c.baseYs[nextI] + c.offsetsY[nextI] + basePad + padY;
              ctx.quadraticCurveTo(nx, nBotY, (nx + px) * 0.5, (nBotY + botY) * 0.5);
            }
          }
          ctx.closePath();
          ctx.fillStyle = fillStyle;
          ctx.fill();
        };

        // Feathered outer powder halo + soft inner snow fill (zero crisp ice stroke)
        ctx.globalAlpha = alpha * 0.35;
        drawRibbon(2.2 * scaleUnit, 'rgba(225, 240, 255, 0.7)');
        ctx.globalAlpha = alpha * 0.88;
        drawRibbon(0, 'rgba(242, 248, 255, 0.94)');
        ctx.globalAlpha = 1;
      }

      // 4. Update & render fine powder dust & spindrift wisps
      for (let i = shedClumps.length - 1; i >= 0; i--) {
        const c = shedClumps[i];
        c.life += dt;
        if (c.life >= c.maxLife || c.y > height + 24) {
          shedClumps.splice(i, 1);
          continue;
        }
        const { wx } = sampleLocalWind(c.x, c.y);
        c.vx += (wx * 0.85 - c.vx) * Math.min(1, dt * 1.5);
        c.vy += 380 * scaleUnit * dt; // Gravity pulls knocked-off snow down
        c.x += c.vx * dt;
        c.y += c.vy * dt;

        const fade = Math.max(0, 1 - c.life / c.maxLife);
        const r = c.radius * (0.75 + 0.35 * fade);
        ctx.globalAlpha = c.alpha * fade;
        ctx.drawImage(crispSprite, c.x - r, c.y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;
    };

    scanSurfaces();
    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [active, hideUi, targetFps]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-40 w-full h-full pointer-events-none"
    />
  );
}
