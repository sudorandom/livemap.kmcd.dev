export interface MollweidePoint {
  /** Normalized Mollweide X in [-2, 2] */
  mx: number;
  /** Normalized Mollweide Y in [-1, 1] */
  my: number;
}

export interface CameraState {
  cx: number;
  cy: number;
  zoom: number;
}

export const GLOBAL_CAMERA: CameraState = {
  cx: 0,
  cy: 0,
  zoom: 1,
};

const DEG_TO_RAD = Math.PI / 180;

/**
 * Forward Mollweide projection into normalized ellipse coordinates:
 * mx in [-2, 2], my in [-1, 1], satisfying (mx/2)^2 + my^2 <= 1.
 */
export function projectMollweide(lat: number, lon: number): MollweidePoint {
  const clampedLat = Math.max(-89.5, Math.min(89.5, lat));
  const clampedLon = Math.max(-180, Math.min(180, lon));

  const latRad = clampedLat * DEG_TO_RAD;
  const lonRad = clampedLon * DEG_TO_RAD;
  const target = Math.PI * Math.sin(latRad);

  let theta = latRad;
  for (let i = 0; i < 10; i++) {
    const denom = 2 + 2 * Math.cos(2 * theta);
    if (Math.abs(denom) < 1e-9) break;
    const delta = (2 * theta + Math.sin(2 * theta) - target) / denom;
    theta -= delta;
    if (Math.abs(delta) < 1e-7) break;
  }

  const mx = (2 / Math.PI) * lonRad * Math.cos(theta);
  const my = Math.sin(theta);
  return { mx, my };
}
