import type { PulseShape } from '../renderer/WebGLMapRenderer';

interface ShapeGlyphProps {
  shape: PulseShape;
  color: string;
  active: boolean;
  className?: string;
}

/**
 * Resolution-independent SVG glyphs matching the map signal shapes:
 * 0 = Shockwave Ring, 1 = Diamond/Square, 2 = 4-Point Diffraction Flare, 3 = DDoS Mitigation Shield.
 */
export function ShapeGlyph({
  shape,
  color,
  active,
  className = 'w-[1.08rem] h-[1.08rem] shrink-0',
}: ShapeGlyphProps) {
  const opacity = active ? 1 : 0.28;

  return (
    <svg
      viewBox="0 0 18 18"
      className={className}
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
          <path
            d="M9 1.35 L15.5 3.9 V8.25 C15.5 11.9 12.6 14.8 9 16.65 C5.4 14.8 2.5 11.9 2.5 8.25 V3.9 Z"
            fill={color}
            fillOpacity="0.16"
            stroke={color}
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
          <circle cx="9" cy="8.9" r="1.75" fill={color} />
        </>
      )}
    </svg>
  );
}
