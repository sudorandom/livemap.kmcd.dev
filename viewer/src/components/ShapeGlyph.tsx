import type { PulseShape } from '../renderer/WebGLMapRenderer';

interface ShapeGlyphProps {
  shape: PulseShape;
  color: string;
  active: boolean;
}

/**
 * Resolution-independent SVG glyphs matching the exact WebGL2 pulse SDF shapes:
 * 0 = Shockwave Ring, 1 = Diamond/Square, 2 = 4-Point Diffraction Flare, 3 = Triangle.
 */
export function ShapeGlyph({ shape, color, active }: ShapeGlyphProps) {
  const opacity = active ? 1 : 0.28;

  return (
    <svg
      viewBox="0 0 18 18"
      className="w-[1.08rem] h-[1.08rem] shrink-0"
      style={{ opacity }}
      aria-hidden="true"
    >
      {shape === 0 && (
        <>
          <circle cx="9" cy="9" r="6.2" fill="none" stroke={color} strokeWidth="1.8" />
          <circle cx="9" cy="9" r="2.2" fill={color} />
        </>
      )}
      {shape === 1 && (
        <>
          <polygon
            points="9,2.2 15.8,9 9,15.8 2.2,9"
            fill="none"
            stroke={color}
            strokeWidth="1.8"
            strokeLinejoin="miter"
          />
          <rect x="7.4" y="7.4" width="3.2" height="3.2" transform="rotate(45 9 9)" fill={color} />
        </>
      )}
      {shape === 2 && (
        <g>
          <path
            d="M9 1.2 L10.3 7.7 L16.8 9 L10.3 10.3 L9 16.8 L7.7 10.3 L1.2 9 L7.7 7.7 Z"
            fill={color}
          />
          <circle cx="9" cy="9" r="1.9" fill="#ffffff" />
        </g>
      )}
      {shape === 3 && (
        <>
          <polygon
            points="9,2.4 15.6,14.4 2.4,14.4"
            fill="none"
            stroke={color}
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <circle cx="9" cy="10.8" r="1.8" fill={color} />
        </>
      )}
    </svg>
  );
}
