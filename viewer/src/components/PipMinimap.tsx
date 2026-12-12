import type { CameraState } from '../renderer/mollweide';

interface PipMinimapProps {
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

/**
 * Picture-in-Picture global locator that smoothly appears during regional
 * cinematic tour zooms, displaying the active camera viewport rectangle
 * over a Mollweide reference silhouette.
 */
export function PipMinimap({ camera, mapScale, aspect }: PipMinimapProps) {
  if (camera.zoom <= 1.06) return null;

  // Compute viewport width/height in normalized Mollweide coords ([-2..2] x [-1..1])
  const halfH = 1 / mapScale / camera.zoom;
  const halfW = halfH * aspect;

  // Map Mollweide [-2..2] x [-1..1] into SVG viewBox [0..200] x [0..100]
  const toSvgX = (mx: number) => ((mx + 2) / 4) * 200;
  const toSvgY = (my: number) => ((1 - my) / 2) * 100;

  const rx = Math.max(2, toSvgX(camera.cx - halfW));
  const ry = Math.max(2, toSvgY(camera.cy + halfH));
  const rw = Math.min(196 - rx, (halfW * 2 / 4) * 200);
  const rh = Math.min(96 - ry, (halfH * 2 / 2) * 100);

  const opacity = Math.min(1, (camera.zoom - 1.06) / 0.35);

  return (
    <div
      className="hud-panel rounded-[0.42rem] p-[0.55rem] w-[14.5rem] transition-opacity duration-300"
      style={{ opacity }}
    >
      <div className="relative w-full aspect-[2/1] overflow-hidden rounded-[0.25rem] bg-[#040a15]">
        <svg viewBox="0 0 200 100" className="w-full h-full">
          <defs>
            <clipPath id="pip-mollweide-clip">
              <ellipse cx="100" cy="50" rx="97" ry="48.5" />
            </clipPath>
          </defs>

          <ellipse
            cx="100"
            cy="50"
            rx="97"
            ry="48.5"
            fill="#071324"
            stroke="rgba(96, 152, 206, 0.35)"
            strokeWidth="1"
          />

          <image
            href="/assets/earth-relief.png"
            x="3"
            y="1.5"
            width="194"
            height="97"
            preserveAspectRatio="none"
            clipPath="url(#pip-mollweide-clip)"
            opacity="0.32"
            style={{ filter: 'grayscale(1) contrast(1.3) brightness(0.75)' }}
          />

          {/* Subtle equator & meridian lines */}
          <g clipPath="url(#pip-mollweide-clip)" stroke="rgba(104, 160, 214, 0.18)" strokeWidth="0.6">
            <line x1="0" y1="50" x2="200" y2="50" />
            <line x1="100" y1="0" x2="100" y2="100" />
            <ellipse cx="100" cy="50" rx="48.5" ry="48.5" fill="none" />
          </g>

          {/* Active camera viewport reticle */}
          <rect
            x={rx}
            y={ry}
            width={Math.max(8, rw)}
            height={Math.max(5, rh)}
            fill="rgba(255, 71, 92, 0.14)"
            stroke="#ff475c"
            strokeWidth="1.5"
            rx="1.5"
          />
        </svg>
      </div>

      <div className="mt-[0.42rem] flex items-center justify-between font-mono-num text-[0.78rem]">
        <span className="text-[#f4f8fd] font-bold tracking-[0.07em]">
          {camera.activeRegionName ?? 'REGIONAL VIEW'}
        </span>
        <span className="text-[#a5bdd6] font-semibold">{camera.zoom.toFixed(1)}x</span>
      </div>
    </div>
  );
}
