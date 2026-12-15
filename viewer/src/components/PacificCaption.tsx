import { useEffect, useRef, useState } from 'react';
import { geoToViewportPercent } from '../engine/countryCentroids';
import type { CameraState } from '../renderer/mollweide';

interface CaptionPhrase {
  lead: string;
  body: string;
  linkLabel?: string;
}

const PACIFIC_PHRASES: CaptionPhrase[] = [
  {
    lead: "The internet's map is never finished.",
    body: 'Every second, routers redraw the topology as paths open, drift, and vanish.',
  },
  {
    lead: 'Any single link can go dark.',
    body: 'When fiber cuts or a router drops out, neighboring networks steer traffic around the break.',
  },
  {
    lead: 'Routes follow cost and policy.',
    body: 'Two cities close on the map can still detour when contracts favor another neighbor.',
  },
  {
    lead: 'Free peering meets paid transit.',
    body: 'Networks peer to swap traffic freely as equals, or buy paid transit to cross the gaps.',
  },
  {
    lead: 'Cables and exchanges carry every hop.',
    body: 'Explore the interactive map at ',
    linkLabel: 'map.kmcd.dev',
  },
  {
    lead: 'No single company runs the internet.',
    body: 'Over eighty thousand independent networks agree on routes through constant neighbor updates.',
  },
  {
    lead: 'Replies often take a different path.',
    body: 'Each network picks its own outbound route, so traffic can leave by one carrier and return by another.',
  },
  {
    lead: 'One IP can live in a hundred cities.',
    body: 'Anycast lets routers steer your packets to the nearest server announcing that same prefix.',
  },
  {
    lead: 'Bad news travels fast, then echoes.',
    body: 'When a major route vanishes, routers test backup paths one by one until the graph settles.',
  },
  {
    lead: 'One typo can pull traffic off course.',
    body: 'A single bad announcement can ripple worldwide in seconds until neighboring networks filter it out.',
  },
  {
    lead: 'BGP began on neighbor trust.',
    body: 'Today, cryptographic RPKI records help networks prove who actually owns an IP block.',
  },
  {
    lead: 'Core routers forward block by block.',
    body: 'They group addresses into over a million prefixes, never tracking individual phones or laptops.',
  },
  {
    lead: 'The internet meets in crowded rooms.',
    body: 'At exchange points, hundreds of networks plug into shared switches to trade traffic locally.',
  },
  {
    lead: 'IPv4 ran out of room years ago.',
    body: 'IPv4 blocks trade like real estate while IPv6 gradually expands the global routing table.',
  },
  {
    lead: 'Light slows down inside fiber glass.',
    body: 'Packets travel at roughly two-thirds the speed of light, setting a hard floor on ocean latency.',
  },
  {
    lead: 'Powered by open internet telemetry.',
    body: 'Live BGP feeds from RIPE RIS Live and RouteViews, with outage reports from Cloudflare Radar.',
  },
];

function shuffleIndices(length: number, avoidFirst?: number): number[] {
  const order = Array.from({ length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (avoidFirst !== undefined && order.length > 1 && order[0] === avoidFirst) {
    const swapIdx = 1 + Math.floor(Math.random() * (order.length - 1));
    [order[0], order[swapIdx]] = [order[swapIdx], order[0]];
  }
  return order;
}

const ROTATE_INTERVAL_MS = 26_000;
const FADE_DURATION_MS = 1_100;

interface PacificCaptionProps {
  camera: CameraState;
  mapScale: number;
  aspect: number;
  advanceSignal?: number;
}

/**
 * Quiet, cartographic rotating caption anchored in the open Eastern Pacific basin.
 * Fades out smoothly during zoomed regional flyovers so it stays tied to the global view.
 */
export function PacificCaption({
  camera,
  mapScale,
  aspect,
  advanceSignal = 0,
}: PacificCaptionProps) {
  const [deck, setDeck] = useState<{ order: number[]; pos: number }>(() => ({
    order: shuffleIndices(PACIFIC_PHRASES.length),
    pos: 0,
  }));
  const [visible, setVisible] = useState(true);
  const lastSignalRef = useRef(advanceSignal);

  const advanceDeck = () => {
    setDeck((prev) => {
      const nextPos = prev.pos + 1;
      if (nextPos < prev.order.length) {
        return { order: prev.order, pos: nextPos };
      }
      const lastShown = prev.order[prev.pos];
      return {
        order: shuffleIndices(PACIFIC_PHRASES.length, lastShown),
        pos: 0,
      };
    });
  };

  useEffect(() => {
    if (advanceSignal === lastSignalRef.current) return;
    lastSignalRef.current = advanceSignal;
    advanceDeck();
    setVisible(true);
  }, [advanceSignal]);

  useEffect(() => {
    let swapTimer: number | undefined;
    const interval = window.setInterval(() => {
      setVisible(false);
      swapTimer = window.setTimeout(() => {
        advanceDeck();
        setVisible(true);
      }, FADE_DURATION_MS);
    }, ROTATE_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);
      if (swapTimer !== undefined) window.clearTimeout(swapTimer);
    };
  }, [advanceSignal]);

  const pos = geoToViewportPercent(-36, -130, camera, mapScale, aspect);
  if (!pos) return null;

  const zoomVisible = camera.zoom < 1.18;
  const phrase = PACIFIC_PHRASES[deck.order[deck.pos]];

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
        className="w-[21rem] text-center transition-opacity ease-in-out"
        style={{
          opacity: visible ? 1 : 0,
          transitionDuration: `${FADE_DURATION_MS}ms`,
          textShadow: '0 2px 12px rgba(2, 6, 14, 0.92), 0 1px 3px rgba(0, 0, 0, 0.85)',
        }}
      >
        <p className="font-display italic font-medium tracking-[0.03em] text-[1.06rem] leading-[1.32] text-[#d4e6f8]/88">
          {phrase.lead}
        </p>
        <p className="mt-[0.28rem] max-w-[18.5rem] mx-auto text-[0.84rem] font-normal tracking-[0.015em] leading-[1.38] text-[#9ebbd8]/80">
          {phrase.body}
          {phrase.linkLabel && (
            <span className="font-mono-num font-medium text-[#d4e6f8]/92">
              {phrase.linkLabel}
            </span>
          )}
        </p>
      </div>
    </div>
  );
}
