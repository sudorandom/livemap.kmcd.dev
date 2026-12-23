import { useEffect, useRef } from 'react';
import type { SlideId } from './BroadcastDeck';

interface SnowOverlayProps {
  active: boolean;
  activeSlide: SlideId;
  hideUi?: boolean;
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

interface SurfaceBank {
  key: string;
  el: Element;
  isDeck: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
  bins: Float32Array;
  binWidth: number;
  maxDepth: number;
}

const MAX_SHED_CLUMPS = 420;
const SURFACE_SELECTOR = '[data-snow-surface], .hud-panel, [role="img"]';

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
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let scaleUnit = Math.max(0.75, Math.min(2.2, width / 1920));

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      scaleUnit = Math.max(0.75, Math.min(2.2, width / 1920));
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    // Build multi-depth snowflake pool
    const flakeCount = Math.round(240 + Math.min(120, (width * height) / 28000));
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
    const banks = new Map<string, SurfaceBank>();

    // Smooth wind state: prevailing breeze + organic gusts
    let simTime = Math.random() * 100;
    let currentWindX = 18 * scaleUnit;
    let gustTarget = 0;
    let gustTimer = 4 + Math.random() * 6;
    let lastKnockSignal = knockDeckSignalRef.current;
    let lastSurfaceScanMs = 0;

    const shedBankSnow = (bank: SurfaceBank, strength = 1.0) => {
      const { bins, binWidth, left, top } = bank;
      const stride = Math.max(1, Math.floor(bins.length / 46));
      for (let i = 0; i < bins.length; i += stride) {
        const h = bins[i];
        if (h < 1.1) continue;
        const count = h > 5 * scaleUnit ? 2 : 1;
        for (let c = 0; c < count; c++) {
          if (shedClumps.length >= MAX_SHED_CLUMPS) {
            shedClumps.shift();
          }
          const px = left + (i + 0.5) * binWidth + (Math.random() - 0.5) * binWidth;
          const py = top - Math.random() * h;
          shedClumps.push({
            x: px,
            y: py,
            vx: currentWindX * (0.45 + Math.random() * 0.55) + (Math.random() - 0.5) * 95 * scaleUnit * strength,
            vy: (-38 - Math.random() * 92) * scaleUnit * strength,
            radius: Math.min(4.8 * scaleUnit, (1.4 + h * 0.28 + Math.random() * 1.4) * scaleUnit),
            alpha: 0.85 + Math.random() * 0.15,
            life: 0,
            maxLife: 1.15 + Math.random() * 1.25,
          });
        }
      }
      bins.fill(0);
    };

    const scanSurfaces = () => {
      if (hideUi) {
        banks.clear();
        return;
      }
      const nodes = document.querySelectorAll(SURFACE_SELECTOR);
      const seen = new Set<string>();
      const binWidth = Math.max(6, Math.round(7 * scaleUnit));
      const maxDepth = Math.round(10.5 * scaleUnit);

      nodes.forEach((el, idx) => {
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
      const edgeTaper = (idx: number) => {
        const edgeDist = Math.min(idx, bins.length - 1 - idx);
        return edgeDist < 3 ? 0.35 + edgeDist * 0.22 : 1.0;
      };
      // Gaussian splash across 3 neighboring bins for organic rounded snowdrifts
      const weights = [0.22, 0.55, 1.0, 0.55, 0.22];
      for (let offset = -2; offset <= 2; offset++) {
        const idx = center + offset;
        if (idx < 0 || idx >= bins.length) continue;
        const cap = maxDepth * edgeTaper(idx);
        bins[idx] = Math.min(cap, bins[idx] + amount * weights[offset + 2]);
      }
      // Subtle lateral relaxation (snow avalanches gently off steep peaks)
      for (let i = Math.max(1, center - 3); i <= Math.min(bins.length - 2, center + 3); i++) {
        const avg = (bins[i - 1] + bins[i] * 2 + bins[i + 1]) * 0.25;
        bins[i] = bins[i] * 0.72 + avg * 0.28;
      }
    };

    let rafId = 0;
    let lastFrameMs = performance.now();

    const frame = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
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

      // Evolve wind field: layered low-frequency breeze + occasional gust swells
      gustTimer -= dt;
      if (gustTimer <= 0) {
        gustTimer = 5 + Math.random() * 9;
        gustTarget = (Math.random() < 0.7 ? 1 : -0.6) * (25 + Math.random() * 55) * scaleUnit;
      } else if (gustTimer < 2.2) {
        gustTarget *= 0.96;
      }
      const baseBreeze =
        (Math.sin(simTime * 0.17) * 26 + Math.sin(simTime * 0.43 + 1.4) * 14 + 14) * scaleUnit;
      const targetWindX = baseBreeze + gustTarget;
      currentWindX += (targetWindX - currentWindX) * Math.min(1, dt * 1.15);

      ctx.clearRect(0, 0, width, height);

      // 1. Update & render falling snowflakes
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const prevY = f.y;
        const flutter = Math.sin(simTime * f.flutterFreq + f.flutterPhase) * f.flutterAmp;
        const localWind = currentWindX * (0.45 + f.depth * 0.75) + flutter;
        // Horizontal drag toward local wind vector
        const drag = 1.6 + (1 - f.depth) * 1.4;
        f.vx += (localWind - f.vx) * Math.min(1, dt * drag);
        // Gentle vertical updraft/downdraft modulation during gusts
        const targetVy = f.baseVy + Math.cos(simTime * f.flutterFreq * 0.7 + f.flutterPhase) * 6 * scaleUnit;
        f.vy += (targetVy - f.vy) * Math.min(1, dt * 2.5);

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
              const surfaceY = bank.top - bank.bins[binIdx] * 0.55;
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

        if (f.radius > 2.3 * scaleUnit) {
          // Soft bokeh glow for near snowflakes
          const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius * 1.55);
          grad.addColorStop(0, `rgba(246, 251, 255, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(218, 238, 255, ${(alpha * 0.55).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(200, 230, 255, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.radius * 1.55, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(238, 247, 255, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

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

          ctx.save();
          // Smooth snowdrift path hugging the top border of the panel
          ctx.beginPath();
          const startX = left + 2;
          const endX = left + bw - 2;
          ctx.moveTo(startX, top + 1.5 * scaleUnit);
          for (let i = 0; i < bins.length; i++) {
            const px = left + (i + 0.5) * binWidth;
            const py = top - bins[i];
            if (i === 0) {
              ctx.lineTo(px, py);
            } else {
              const prevX = left + (i - 0.5) * binWidth;
              const prevY = top - bins[i - 1];
              const midX = (prevX + px) * 0.5;
              const midY = (prevY + py) * 0.5;
              ctx.quadraticCurveTo(prevX, prevY, midX, midY);
            }
          }
          ctx.lineTo(endX, top + 1.5 * scaleUnit);
          ctx.closePath();

          // Soft snow gradient: bright frost white on top, cool glacier tint at base
          const grad = ctx.createLinearGradient(0, top - bank.maxDepth, 0, top + 2 * scaleUnit);
          grad.addColorStop(0, 'rgba(252, 254, 255, 0.96)');
          grad.addColorStop(0.7, 'rgba(228, 241, 255, 0.92)');
          grad.addColorStop(1, 'rgba(176, 210, 242, 0.68)');
          ctx.fillStyle = grad;
          ctx.shadowColor = 'rgba(150, 208, 255, 0.35)';
          ctx.shadowBlur = 4 * scaleUnit;
          ctx.fill();

          // Subtle crisp highlight along the ridge crest
          ctx.shadowBlur = 0;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
          ctx.lineWidth = Math.max(0.8, 0.9 * scaleUnit);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3. Update & render knocked-off snow clumps
      for (let i = shedClumps.length - 1; i >= 0; i--) {
        const c = shedClumps[i];
        c.life += dt;
        if (c.life >= c.maxLife || c.y > height + 24) {
          shedClumps.splice(i, 1);
          continue;
        }
        c.vx += (currentWindX * 0.85 - c.vx) * Math.min(1, dt * 1.4);
        c.vy += 380 * scaleUnit * dt; // Gravity pulls knocked-off snow down
        c.x += c.vx * dt;
        c.y += c.vy * dt;

        const fade = Math.max(0, 1 - c.life / c.maxLife);
        ctx.fillStyle = `rgba(244, 250, 255, ${(c.alpha * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.radius * (0.65 + 0.35 * fade), 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(frame);
    };

    scanSurfaces();
    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [active, hideUi]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-40 w-full h-full pointer-events-none"
    />
  );
}
