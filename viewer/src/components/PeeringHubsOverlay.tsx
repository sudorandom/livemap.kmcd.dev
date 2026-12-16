import { geoToViewportPercent } from '../engine/countryCentroids';
import type { PeeringHubItem, RegionalBackboneItem } from '../grpc/liveMapClient';
import type { CameraState } from '../renderer/mollweide';

interface PeeringHubsOverlayProps {
  hubs: PeeringHubItem[];
  regionalBackbone: RegionalBackboneItem[];
  visible: boolean;
  camera: CameraState;
  mapScale: number;
  aspect: number;
}

const REGION_ANCHORS: Record<string, [number, number]> = {
  'North America': [40.0, -99.0],
  'South America': [-14.0, -58.0],
  Europe: [50.0, 14.0],
  Africa: [3.0, 20.0],
  Asia: [34.0, 96.0],
  Oceania: [-25.0, 134.0],
};

function formatTbps(tbps: number): string {
  if (tbps >= 100) {
    return `${Math.round(tbps).toLocaleString('en-US')} TBPS`;
  }
  return `${tbps.toFixed(1)} TBPS`;
}

/**
 * Renders per-region aggregate public peering capacity and submarine cable
 * interconnect callouts over the 6 inhabited continents when the Internet Backbone
 * lens is active.
 */
export function PeeringHubsOverlay({
  regionalBackbone,
  visible,
  camera,
  mapScale,
  aspect,
}: PeeringHubsOverlayProps) {
  if (!visible || regionalBackbone.length === 0) return null;

  const placed = regionalBackbone
    .map((r) => {
      const anchor = REGION_ANCHORS[r.region];
      if (!anchor) return null;
      const pos = geoToViewportPercent(anchor[0], anchor[1], camera, mapScale, aspect);
      if (!pos) return null;
      return {
        region: r.region,
        tbps: formatTbps(r.peeringCapacityTbps),
        cables: `${r.submarineCables} CABLES`,
        xPct: pos.xPct,
        yPct: pos.yPct,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (placed.length === 0) return null;

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {placed.map((m) => (
        <div
          key={`region-backbone-${m.region}`}
          className="absolute -translate-x-1/2 -translate-y-1/2 inline-flex flex-col items-center gap-[0.14rem] whitespace-nowrap rounded-[0.28rem] px-[0.52rem] py-[0.26rem] bg-[#060c18]/90 shadow-[0_8px_20px_rgba(0,0,0,0.75)] border border-[rgba(95,212,255,0.48)]"
          style={{ left: `${m.xPct}%`, top: `${m.yPct}%` }}
        >
          <span className="font-display font-bold text-[0.64rem] tracking-[0.06em] text-[#f5f9ff] uppercase leading-none">
            {m.region}
          </span>
          <div className="inline-flex items-center gap-[0.28rem] font-mono-num text-[0.52rem] font-semibold tracking-[0.04em] leading-none">
            <span className="text-[#7ce0ff]">{m.tbps}</span>
            <span className="text-[#6f89a8]">·</span>
            <span className="text-[#c9abff]">{m.cables}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
