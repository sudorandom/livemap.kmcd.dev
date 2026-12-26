import type { PulseShape } from '../renderer/WebGLMapRenderer';

interface ShapeGlyphProps {
  shape: PulseShape;
  color: string;
  active: boolean;
  className?: string;
}

/**
 * Resolution-independent SVG glyphs matching the map signal shapes:
 * 0 = Shockwave Ring, 1 = Diamond/Square, 2 = Diagonal Breach X,
 * 3 = DDoS Mitigation Shield, 4 = Target Lock Reticle.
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
            d="M3.4 3.4 L14.6 14.6 M14.6 3.4 L3.4 14.6"
            fill="none"
            stroke={color}
            strokeWidth="2.4"
            strokeLinecap="square"
          />
          <circle cx="9" cy="9" r="1.5" fill="#ffffff" />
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
      {shape === 4 && (
        <>
          <rect
            x="3.6"
            y="3.6"
            width="10.8"
            height="10.8"
            fill={color}
            fillOpacity="0.12"
          />
          <path
            d="M2.6 6.2 V2.6 H6.2 M11.8 2.6 H15.4 V6.2 M15.4 11.8 V15.4 H11.8 M6.2 15.4 H2.6 V11.8"
            fill="none"
            stroke={color}
            strokeWidth="1.65"
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
          <path
            d="M9 1.4 V4.5 M9 13.5 V16.6 M1.4 9 H4.5 M13.5 9 H16.6"
            fill="none"
            stroke={color}
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <circle cx="9" cy="9" r="1.7" fill={color} />
        </>
      )}
    </svg>
  );
}
