import { useId } from 'react';

// The center strand of the cutaway continues into the magnified fiber.
const strands = [
  { color: '#b394ff', end: 30 },
  { color: '#48e4bb', end: 41 },
  { color: '#ffbf63', end: 53 },
  { color: '#6edbff', end: 65 },
  { color: '#dc92ff', end: 76 },
];
const fiberRay = 'M248 53 L320 53';
const ray = 'M382 53 L402 40 442 66 482 40 522 66 562 40 602 66 642 40 682 66 717 43.25';

export function BackboneDiagram() {
  const id = useId();
  return (
    <svg
      viewBox="0 0 720 106"
      className="w-full h-full min-h-0 font-mono-num"
      role="img"
      aria-label="Inside a subsea cable. A jacket, steel armor, copper tube and gel surround the optical fibers. A magnified fiber shows a light pulse reflecting at the boundary between the glass core and cladding."
    >
      <defs>
        <marker id={id + '-arrow'} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="14"
          refX="8" refY="7" orient="auto">
          <path d="M2 2L8 7 2 12" fill="none" stroke="#ffbf63" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
        <linearGradient id={id + '-jacket'} x2="0" y2="1">
          <stop stopColor="#284362" />
          <stop offset=".22" stopColor="#597b9d" />
          <stop offset=".52" stopColor="#233f62" />
          <stop offset=".9" stopColor="#0d1a2c" />
          <stop offset="1" stopColor="#284460" />
        </linearGradient>
        <linearGradient id={id + '-steel'} x2="0" y2="1">
          <stop stopColor="#435972" />
          <stop offset=".3" stopColor="#d4e4f2" />
          <stop offset=".65" stopColor="#687f9b" />
          <stop offset="1" stopColor="#27364c" />
        </linearGradient>
        <pattern id={id + '-wires'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(27)">
          <path d="M1 0V6" stroke="#0a1a2d" strokeWidth="2" opacity=".8" />
          <path d="M3 0V6" stroke="#e9f4ff" opacity=".48" />
        </pattern>
        <linearGradient id={id + '-copper'} x2="0" y2="1">
          <stop stopColor="#ae552e" />
          <stop offset=".28" stopColor="#ffcf96" />
          <stop offset=".5" stopColor="#e58749" />
          <stop offset=".92" stopColor="#843820" />
          <stop offset="1" stopColor="#dc8256" />
        </linearGradient>
        <linearGradient id={id + '-glass'} x2="0" y2="1">
          <stop stopColor="#227a9c" />
          <stop offset=".5" stopColor="#0d2d46" />
          <stop offset="1" stopColor="#1c607f" />
        </linearGradient>
      </defs>

      {/* A stepped cutaway with a visible rim between successive layers. */}
      <g transform="translate(0 53)">
        <path d="M10 -23H74V23H10A6 23 0 0 1 10 -23Z" fill={`url(#${id}-jacket)`} stroke="#6388ad" />
        <ellipse cx="74" rx="6" ry="23" fill="#0b182a" stroke="#8eb2d8" />
        <path d="M74 -18H136V18H74A4 18 0 0 1 74 -18Z" fill={`url(#${id}-steel)`} />
        <path d="M74 -18H136V18H74A4 18 0 0 1 74 -18Z" fill={`url(#${id}-wires)`} />
        <ellipse cx="136" rx="5" ry="18" fill="#253448" stroke="#a8bfd5" />
        <path d="M136 -13H198V13H136A3 13 0 0 1 136 -13Z" fill={`url(#${id}-copper)`} />
        <ellipse cx="198" rx="4" ry="13" fill="#7a321d" stroke="#ffa66b" />
        <path d="M198 -9H248V9H198A2 9 0 0 1 198 -9Z" fill={`url(#${id}-glass)`} stroke="#58bde3" />
        <ellipse cx="248" rx="3" ry="9" fill="#0b263e" stroke="#7ee1ff" />
      </g>
      {strands.map(({ color, end }, i) => (
        <path key={color} d={`M248 ${47 + 3 * i} C278 ${47 + 3 * i} 287 ${end} 320 ${end}`}
          stroke={color} strokeWidth="2" strokeLinecap="round" fill="none" />
      ))}
      <g fill="none" strokeLinecap="round">
        <path d={fiberRay} stroke="#ffb24c" opacity=".24" strokeWidth="5" />
        <path
          d={fiberRay}
          pathLength="100"
          className="backbone-pulse-fiber"
          stroke="#fff9db"
          strokeWidth="3.2"
          strokeDasharray="24 120"
        />
      </g>

      {/* Magnify one strand. The ray meets each boundary at the same angle. */}
      <path d="M325 48L382 31V75L325 58Z" fill="#5fd4ff" opacity=".06" />
      <path d="M325 48L382 31M325 58L382 75" stroke="#82b6d6" strokeDasharray="3 3" />
      <circle cx="320" cy="53" r="7" stroke="#a9d8fa" fill="none" />
      <circle cx="320" cy="53" r="5" className="backbone-pulse-reticle" fill="#ffdf94" opacity="0" />
      <circle cx="320" cy="53" r="2.5" fill="#ffcc78" />
      <rect x="382" y="31" width="320" height="44" fill="#382862" stroke="#b096ff" />
      <rect x="382" y="40" width="320" height="26" fill={`url(#${id}-glass)`} stroke="#64ddff" />
      {[382, 702].map(x => (
        <g key={x}>
          <ellipse cx={x} cy="53" rx="5" ry="22" fill="#241842" stroke="#b096ff" />
          <ellipse cx={x} cy="53" rx="3" ry="13" fill="#0f3247" stroke="#64ddff" />
        </g>
      ))}
      <g fill="none" strokeLinejoin="round" strokeLinecap="round">
        <path d={ray} stroke="#ffb24c" opacity=".18" strokeWidth="6" />
        <path d={ray} stroke="#ffbf63" strokeWidth="2" markerEnd={`url(#${id}-arrow)`} />
        <path d={ray} pathLength="100" className="backbone-pulse" stroke="#fff9db" strokeWidth="3.5" strokeDasharray="5 120" />
      </g>

      <g fontSize="12" fontWeight="600" letterSpacing=".4" textAnchor="middle">
        <text x="39" y="14" fill="#bdd5ec">JACKET</text>
        <text x="105" y="101" fill="#d0dfef">STEEL ARMOR</text>
        <text x="166" y="14" fill="#ffac74">COPPER TUBE</text>
        <text x="222" y="101" fill="#7ce0ff">SEALING GEL</text>
        <text x="284" y="14" fill="#e1edfc">OPTICAL FIBERS</text>
        <text x="422" y="14" fill="#c6afff">CLADDING</text>
        <text x="463" y="101" fill="#7ce0ff">GLASS CORE</text>
        <text x="587" y="14" fill="#ffcc80">TOTAL INTERNAL REFLECTION</text>
        <text x="643" y="101" fill="#ffcc80">LIGHT PATH</text>
      </g>
      <g fill="none" strokeWidth="1.2">
        <path d="M39 18V30M105 71V87M284 18V23L295 33" stroke="#acc7e0" />
        <path d="M166 18V40" stroke="#ffac74" />
        <path d="M222 62V87M463 87V73L477 59" stroke="#7ce0ff" />
        <path d="M422 18V35" stroke="#c6afff" />
        <path d="M562 18V40M643 87V73L622 53" stroke="#ffcc80" />
      </g>
      <circle cx="562" cy="40" r="3" fill="#fff2cc" />
    </svg>
  );
}
