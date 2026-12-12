export interface MollweidePoint {
  /** Normalized Mollweide X in [-2, 2] */
  mx: number;
  /** Normalized Mollweide Y in [-1, 1] */
  my: number;
}

export interface TourRegion {
  id: string;
  name: string;
  lat: number;
  lon: number;
  zoom: number;
  mx: number;
  my: number;
}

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

function makeRegion(id: string, name: string, lat: number, lon: number, zoom: number): TourRegion {
  const { mx, my } = projectMollweide(lat, lon);
  return { id, name, lat, lon, zoom, mx, my };
}

export const TOUR_REGIONS: TourRegion[] = [
  makeRegion('na', 'NORTH AMERICA', 37.0, -96.0, 2.55),
  makeRegion('sa', 'SOUTH AMERICA', -20.0, -60.0, 2.25),
  makeRegion('eu', 'EUROPE', 48.5, 13.0, 3.15),
  makeRegion('apac', 'ASIA-PACIFIC', 16.0, 114.0, 2.05),
];

export interface CameraState {
  cx: number;
  cy: number;
  zoom: number;
  activeRegionIndex: number;
  activeRegionName: string | null;
}

export class TourCameraController {
  public cx = 0;
  public cy = 0;
  public zoom = 1;
  private targetCx = 0;
  private targetCy = 0;
  private targetZoom = 1;

  public activeRegionIndex = -1;
  private manualStartMs: number | null = null;
  private offsetMs = 0;
  private pinnedRegion = false;
  private eventFocus: {
    mx: number;
    my: number;
    zoom: number;
    label: string;
    untilMs: number;
  } | null = null;
  private readonly stayDurationMs = 12_000;
  private readonly autoTourEnabled: boolean;
  private readonly autoCycleMs = 180_000; // Every 3 minutes in auto-tour mode

  constructor(autoTour = false) {
    this.autoTourEnabled = autoTour;
  }

  public startManualTour(nowMs: number): void {
    this.pinnedRegion = false;
    this.eventFocus = null;
    this.manualStartMs = nowMs;
    this.offsetMs = 0;
  }

  public stopTour(): void {
    this.pinnedRegion = false;
    this.eventFocus = null;
    this.manualStartMs = null;
    this.offsetMs = 0;
    this.activeRegionIndex = -1;
    this.targetCx = 0;
    this.targetCy = 0;
    this.targetZoom = 1;
  }

  public focusEvent(
    lat: number,
    lon: number,
    label: string,
    nowMs: number,
    holdMs = 11_000,
  ): void {
    if (this.pinnedRegion || this.manualStartMs !== null) return;
    const { mx, my } = projectMollweide(lat, lon);
    this.eventFocus = {
      mx,
      my,
      zoom: 2.55,
      label,
      untilMs: nowMs + holdMs,
    };
  }

  public focusRegionById(regionId: string): void {
    const idx = TOUR_REGIONS.findIndex((r) => r.id === regionId.toLowerCase());
    if (idx < 0) return;
    const reg = TOUR_REGIONS[idx];
    this.pinnedRegion = true;
    this.manualStartMs = null;
    this.activeRegionIndex = idx;
    this.cx = reg.mx;
    this.cy = reg.my;
    this.zoom = reg.zoom;
    this.targetCx = reg.mx;
    this.targetCy = reg.my;
    this.targetZoom = reg.zoom;
  }

  public skipNext(nowMs: number): void {
    this.pinnedRegion = false;
    const totalTourMs = TOUR_REGIONS.length * this.stayDurationMs;
    if (this.manualStartMs === null) {
      this.manualStartMs = nowMs;
      this.offsetMs = 0;
      return;
    }
    const elapsed = nowMs - this.manualStartMs + this.offsetMs;
    if (elapsed >= totalTourMs) {
      this.stopTour();
      return;
    }
    const currentIdx = Math.floor(elapsed / this.stayDurationMs);
    const nextElapsed = (currentIdx + 1) * this.stayDurationMs;
    this.offsetMs += nextElapsed - elapsed;
  }

  public update(nowMs: number, dtSec: number): boolean {
    if (this.pinnedRegion) return false;
    const totalTourMs = TOUR_REGIONS.length * this.stayDurationMs;
    let desiredIdx = -1;

    if (this.eventFocus) {
      if (nowMs < this.eventFocus.untilMs) {
        this.targetCx = this.eventFocus.mx;
        this.targetCy = this.eventFocus.my;
        this.targetZoom = this.eventFocus.zoom;
        this.activeRegionIndex = -1;
      } else {
        this.eventFocus = null;
        this.targetCx = 0;
        this.targetCy = 0;
        this.targetZoom = 1;
      }
    } else if (this.manualStartMs !== null) {
      const elapsed = nowMs - this.manualStartMs + this.offsetMs;
      if (elapsed >= 0 && elapsed < totalTourMs) {
        desiredIdx = Math.floor(elapsed / this.stayDurationMs);
      } else {
        this.manualStartMs = null;
        this.offsetMs = 0;
      }
    } else if (this.autoTourEnabled) {
      const cyclePos = nowMs % this.autoCycleMs;
      if (cyclePos < totalTourMs) {
        desiredIdx = Math.floor(cyclePos / this.stayDurationMs);
      }
    }

    if (!this.eventFocus && desiredIdx !== this.activeRegionIndex) {
      this.activeRegionIndex = desiredIdx;
      if (desiredIdx >= 0 && desiredIdx < TOUR_REGIONS.length) {
        const reg = TOUR_REGIONS[desiredIdx];
        this.targetCx = reg.mx;
        this.targetCy = reg.my;
        this.targetZoom = reg.zoom;
      } else {
        this.targetCx = 0;
        this.targetCy = 0;
        this.targetZoom = 1;
      }
    }

    // Frame-rate independent smooth exponential camera easing
    const k = 1 - Math.exp(-Math.min(dtSec, 0.1) * 2.2);
    const prevCx = this.cx;
    const prevCy = this.cy;
    const prevZoom = this.zoom;

    if (
      this.targetZoom === 1 &&
      Math.abs(this.zoom - 1) < 0.0015 &&
      Math.abs(this.cx) < 0.0015 &&
      Math.abs(this.cy) < 0.0015
    ) {
      this.zoom = 1;
      this.cx = 0;
      this.cy = 0;
    } else {
      this.cx += (this.targetCx - this.cx) * k;
      this.cy += (this.targetCy - this.cy) * k;
      this.zoom += (this.targetZoom - this.zoom) * k;
    }

    return (
      Math.abs(this.cx - prevCx) > 1e-6 ||
      Math.abs(this.cy - prevCy) > 1e-6 ||
      Math.abs(this.zoom - prevZoom) > 1e-6
    );
  }

  public getState(): CameraState {
    if (this.eventFocus) {
      return {
        cx: this.cx,
        cy: this.cy,
        zoom: this.zoom,
        activeRegionIndex: -1,
        activeRegionName: this.eventFocus.label,
      };
    }
    const region =
      this.activeRegionIndex >= 0 && this.activeRegionIndex < TOUR_REGIONS.length
        ? TOUR_REGIONS[this.activeRegionIndex]
        : null;
    return {
      cx: this.cx,
      cy: this.cy,
      zoom: this.zoom,
      activeRegionIndex: this.activeRegionIndex,
      activeRegionName: region ? region.name : null,
    };
  }
}
