import { projectMollweide, type CameraState } from '../renderer/mollweide';

/** Representative geographic centroids (lat, lon) for ISO-3166-1 alpha-2 country codes. */
export const COUNTRY_CENTROIDS: Record<string, [number, number]> = {
  AF: [33.9, 67.7], AL: [41.1, 20.1], DZ: [28.0, 1.6], AO: [-11.2, 17.8],
  AR: [-38.4, -63.6], AM: [40.1, 45.0], AU: [-25.3, 133.8], AT: [47.5, 14.5],
  AZ: [40.1, 47.6], BS: [25.0, -77.4], BH: [26.0, 50.5], BD: [23.7, 90.4],
  BY: [53.7, 27.9], BE: [50.5, 4.5], BZ: [17.2, -88.5], BJ: [9.3, 2.3],
  BT: [27.5, 90.4], BO: [-16.3, -63.6], BA: [43.9, 17.7], BW: [-22.3, 24.7],
  BR: [-14.2, -51.9], BN: [4.5, 114.7], BG: [42.7, 25.5], BF: [12.2, -1.6],
  BI: [-3.4, 29.9], KH: [12.6, 105.0], CM: [7.4, 12.4], CA: [56.1, -106.3],
  CV: [16.5, -23.0], CF: [6.6, 20.9], TD: [15.5, 18.7], CL: [-35.7, -71.5],
  CN: [35.9, 104.2], CO: [4.6, -74.3], KM: [-11.6, 43.3], CG: [-0.2, 15.8],
  CD: [-4.0, 21.8], CR: [9.7, -83.8], CI: [7.5, -5.5], HR: [45.1, 15.2],
  CU: [21.5, -77.8], CY: [35.1, 33.4], CZ: [49.8, 15.5], DK: [56.3, 9.5],
  DJ: [11.8, 42.6], DO: [18.7, -70.2], EC: [-1.8, -78.2], EG: [26.8, 30.8],
  SV: [13.8, -88.9], GQ: [1.7, 10.3], ER: [15.2, 39.8], EE: [58.6, 25.0],
  SZ: [-26.5, 31.5], ET: [9.1, 40.5], FJ: [-17.7, 178.1], FI: [61.9, 25.7],
  FR: [46.2, 2.2], GA: [-0.8, 11.6], GM: [13.4, -15.3], GE: [42.3, 43.4],
  DE: [51.2, 10.5], GH: [7.9, -1.0], GR: [39.1, 21.8], GL: [71.7, -42.6],
  GT: [15.8, -90.2], GN: [9.9, -9.7], GW: [11.8, -15.2], GY: [4.9, -58.9],
  HT: [19.0, -72.3], HN: [15.2, -86.2], HK: [22.3, 114.2], HU: [47.2, 19.5],
  IS: [64.9, -19.0], IN: [20.6, 79.0], ID: [-0.8, 113.9], IR: [32.4, 53.7],
  IQ: [33.2, 43.7], IE: [53.4, -8.2], IL: [31.0, 34.9], IT: [41.9, 12.6],
  JM: [18.1, -77.3], JP: [36.2, 138.3], JO: [30.6, 36.2], KZ: [48.0, 66.9],
  KE: [-0.0, 37.9], KW: [29.3, 47.5], KG: [41.2, 74.8], LA: [19.9, 102.5],
  LV: [56.9, 24.6], LB: [33.9, 35.9], LS: [-29.6, 28.2], LR: [6.4, -9.4],
  LY: [26.3, 17.2], LT: [55.2, 23.9], LU: [49.8, 6.1], MG: [-18.8, 46.9],
  MW: [-13.3, 34.3], MY: [4.2, 102.0], MV: [3.2, 73.2], ML: [17.6, -4.0],
  MT: [35.9, 14.4], MR: [21.0, -10.9], MU: [-20.3, 57.6], MX: [23.6, -102.6],
  MD: [47.4, 28.4], MN: [46.9, 103.8], ME: [42.7, 19.4], MA: [31.8, -7.1],
  MZ: [-18.7, 35.5], MM: [21.9, 95.9], NA: [-22.9, 18.5], NP: [28.4, 84.1],
  NL: [52.1, 5.3], NZ: [-40.9, 174.9], NI: [12.9, -85.2], NE: [17.6, 8.1],
  NG: [9.1, 8.7], KP: [40.3, 127.5], MK: [41.6, 21.7], NO: [60.5, 8.5],
  OM: [21.5, 55.9], PK: [30.4, 69.3], PS: [31.9, 35.2], PA: [8.5, -80.8],
  PG: [-6.3, 143.9], PY: [-23.4, -58.4], PE: [-9.2, -75.0], PH: [12.9, 121.8],
  PL: [51.9, 19.1], PT: [39.4, -8.2], PR: [18.2, -66.6], QA: [25.4, 51.2],
  RO: [45.9, 25.0], RU: [61.5, 105.3], RW: [-1.9, 29.9], SA: [23.9, 45.1],
  SN: [14.5, -14.5], RS: [44.0, 21.0], SL: [8.5, -11.8], SG: [1.4, 103.8],
  SK: [48.7, 19.7], SI: [46.2, 15.0], SO: [5.2, 46.2], ZA: [-30.6, 22.9],
  KR: [35.9, 127.8], SS: [6.9, 31.3], ES: [40.5, -3.7], LK: [7.9, 80.8],
  SD: [15.6, 30.2], SR: [3.9, -56.0], SE: [60.1, 18.6], CH: [46.8, 8.2],
  SY: [34.8, 39.0], TW: [23.7, 121.0], TJ: [38.9, 71.3], TZ: [-6.4, 34.9],
  TH: [15.9, 100.9], TL: [-8.9, 125.7], TG: [8.6, 0.8], TT: [10.7, -61.2],
  TN: [33.9, 9.5], TR: [39.0, 35.2], TM: [39.0, 59.6], UG: [1.4, 32.3],
  UA: [48.4, 31.2], AE: [23.4, 53.8], GB: [55.4, -3.4], US: [39.8, -98.6],
  UY: [-32.5, -55.8], UZ: [41.4, 64.6], VE: [6.4, -66.6], VN: [14.1, 108.3],
  YE: [15.6, 48.5], ZM: [-13.1, 27.8], ZW: [-19.0, 29.2],
  // City-states, microstates, and small island territories (<65px on country-ids.png)
  AD: [42.5, 1.5], AG: [17.1, -61.8], AI: [18.2, -63.1], AS: [-14.3, -170.7],
  AW: [12.5, -70.0], AX: [60.2, 19.9], BB: [13.2, -59.5], BL: [17.9, -62.8],
  BM: [32.3, -64.8], BQ: [12.2, -68.3], CK: [-21.2, -159.8], CW: [12.2, -69.0],
  DM: [15.4, -61.4], FO: [62.0, -6.8], GD: [12.1, -61.7], GG: [49.5, -2.6],
  GI: [36.1, -5.4], GP: [16.3, -61.5], GU: [13.4, 144.8], IM: [54.2, -4.5],
  IO: [-7.3, 72.4], JE: [49.2, -2.1], KI: [1.4, 173.0], KN: [17.3, -62.7],
  KY: [19.3, -81.3], LC: [13.9, -61.0], LI: [47.2, 9.6], MC: [43.7, 7.4],
  MF: [18.1, -63.1], MH: [7.1, 171.2], MO: [22.2, 113.5], MP: [15.2, 145.7],
  MQ: [14.6, -61.0], MS: [16.7, -62.2], NF: [-29.0, 168.0], NR: [-0.5, 166.9],
  NU: [-19.1, -169.9], PF: [-17.7, -149.4], PM: [46.9, -56.3], PN: [-25.1, -130.1],
  PW: [7.5, 134.6], RE: [-21.1, 55.5], SC: [-4.7, 55.5], SH: [-16.0, -5.7],
  SM: [43.9, 12.5], ST: [0.2, 6.6], SX: [18.0, -63.1], TC: [21.8, -71.8],
  TO: [-21.2, -175.2], TV: [-8.5, 179.2], VA: [41.9, 12.5], VC: [13.3, -61.2],
  VG: [18.4, -64.6], VI: [18.3, -64.9], WF: [-13.3, -176.2], WS: [-13.8, -172.1],
  YT: [-12.8, 45.2],
};

/**
 * Countries and territories too small (<65 pixels on the 4096x2048 choropleth mask)
 * to read clearly as filled land polygons on the global projection. Rendered as
 * gradient-colored dots on choropleth lenses (Volatility, IPv6, RPKI).
 */
export const MICROSTATE_CODES: ReadonlySet<string> = new Set([
  'AD', 'AG', 'AI', 'AS', 'AW', 'AX', 'BB', 'BH', 'BL', 'BM', 'BN', 'BQ',
  'CK', 'CV', 'CW', 'DM', 'FM', 'FO', 'GD', 'GG', 'GI', 'GP', 'GU', 'HK',
  'IM', 'IO', 'JE', 'KI', 'KM', 'KN', 'KY', 'LC', 'LI', 'LU', 'MC', 'MF',
  'MH', 'MO', 'MP', 'MQ', 'MS', 'MT', 'MU', 'MV', 'NF', 'NR', 'NU', 'PF',
  'PM', 'PN', 'PW', 'RE', 'SC', 'SG', 'SH', 'SM', 'ST', 'SX', 'TC', 'TO',
  'TT', 'TV', 'VA', 'VC', 'VG', 'VI', 'WF', 'WS', 'YT',
]);

/**
 * Projects (lat, lon) through the exact Mollweide + camera transform used by MAP_FRAG
 * into viewport percentages [0..100] (top-left origin). Returns null if offscreen.
 */
export function geoToViewportPercent(
  lat: number,
  lon: number,
  camera: CameraState,
  mapScale: number,
  aspect: number,
  yOffset = 0.13,
): { xPct: number; yPct: number } | null {
  const { mx, my } = projectMollweide(lat, lon);
  const halfH = 1 / mapScale;
  const halfW = halfH * Math.max(aspect, 0.1);

  const camRelX = (mx - camera.cx) * camera.zoom;
  const camRelY = (my - camera.cy) * camera.zoom;

  const ndcX = camRelX / halfW;
  const ndcY = camRelY / halfH + yOffset;

  if (ndcX < -0.96 || ndcX > 0.96 || ndcY < -0.96 || ndcY > 0.96) {
    return null;
  }

  return {
    xPct: (ndcX * 0.5 + 0.5) * 100,
    yPct: (0.5 - ndcY * 0.5) * 100,
  };
}
