import { useEffect, useState } from 'react';
import { geoToViewportPercent } from '../engine/countryCentroids';
import type { CameraState } from '../renderer/mollweide';

interface CaptionPhrase {
  lead: string;
  body: string;
}

const PACIFIC_PHRASES: CaptionPhrase[] = [
  {
    lead: "The internet's map is never finished.",
    body: 'Paths shift and flow across the globe, second by second.',
  },
  {
    lead: 'Tens of thousands of independent networks, talking nonstop.',
    body: 'Every pulse is a route announced, shifted, or lost.',
  },
  {
    lead: 'Red marks a broken or leaked route; orange is a flapping link.',
    body: 'Everything in blue is normal routing traffic.',
  },
  {
    lead: 'Waves of purple mean routers are testing alternate paths.',
    body: 'Sometimes a broken link. Often just engineers steering traffic elsewhere.',
  },
  {
    lead: 'Much of the internet still runs on trust between neighbors.',
    body: 'Cryptographic checks are slowly catching up, prefix by prefix.',
  },
];

const ROTATE_INTERVAL_MS = 26_000;
const FADE_DURATION_MS = 1_100;

interface PacificCaptionProps {
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Quiet, cartographic rotating caption anchored in the open Eastern Pacific basin.
 * Fades out smoothly during zoomed regional flyovers so it stays tied to the global view.
 */
export function PacificCaption({ camera, mapScale, aspect }: PacificCaptionProps) {
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    let swapTimer: number | undefined;
    const interval = window.setInterval(() => {
      setVisible(false);
      swapTimer = window.setTimeout(() => {
        setIndex((prev) => (prev + 1) % PACIFIC_PHRASES.length);
        setVisible(true);
      }, FADE_DURATION_MS);
    }, ROTATE_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);
      if (swapTimer !== undefined) window.clearTimeout(swapTimer);
    };
  }, []);

  const pos = geoToViewportPercent(-26, -135, camera, mapScale, aspect);
  if (!pos) return null;

  const zoomVisible = camera.zoom < 1.18;
  const phrase = PACIFIC_PHRASES[index];

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 transition-opacity duration-1000 ease-in-out"
      style={{
        left: `${pos.xPct}%`,
        top: `${pos.yPct}%`,
        opacity: zoomVisible ? 1 : 0,
      }}
    >
      <div
        className="w-[18.5rem] text-center transition-opacity ease-in-out"
        style={{
          opacity: visible ? 1 : 0,
          transitionDuration: `${FADE_DURATION_MS}ms`,
          textShadow: '0 2px 12px rgba(2, 6, 14, 0.92), 0 1px 3px rgba(0, 0, 0, 0.85)',
        }}
      >
        <p className="font-display italic font-medium tracking-[0.03em] text-[1.06rem] leading-[1.32] text-[#d4e6f8]/88">
          {phrase.lead}
        </p>
        <p className="mt-[0.28rem] text-[0.84rem] font-normal tracking-[0.015em] leading-[1.38] text-[#9ebbd8]/80">
          {phrase.body}
        </p>
      </div>

      {/* Subtle cartographic phase ticks */}
      <div className="mt-[0.55rem] flex items-center justify-center gap-[0.38rem]">
        {PACIFIC_PHRASES.map((_, i) => (
          <span
            key={i}
            className="h-[2px] rounded-full transition-all duration-700"
            style={{
              width: i === index ? '1.1rem' : '0.32rem',
              backgroundColor:
                i === index ? 'rgba(164, 206, 246, 0.55)' : 'rgba(128, 168, 212, 0.22)',
            }}
          />
        ))}
      </div>
    </div>
  );
}
