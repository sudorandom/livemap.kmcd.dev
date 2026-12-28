import { useMemo } from 'react';
import type { LatencyLinkItem } from '../grpc/liveMapClient';
import { rttColor } from './LatencyMeshOverlay';

interface LatencyPanelProps {
  links: LatencyLinkItem[];
  source: string;
}

/**
 * Lower-third BroadcastDeck body for the Ping Looking Glass slide.
 * Shows curated intercontinental routes with measured RTT vs the theoretical
 * optical-fiber physics floor (light in glass travels at ~2/3 c, ~10 ms RTT per 1,000 km).
 */
export function LatencyPanel({ links, source }: LatencyPanelProps) {
  const { featured, avgRatio } = useMemo(() => {
    const mesh = links.filter((l) => l.inMesh);
    const pool = mesh.length > 0 ? mesh : links;
    if (pool.length === 0) {
      return {
        featured: [] as LatencyLinkItem[],
        avgRatio: 0,
      };
    }

    const sorted = [...pool].sort((a, b) => a.rttMs - b.rttMs);
    const ratioSum = sorted.reduce((acc, l) => acc + (l.fiberRatio || 1), 0);

    // Pick 4 representative routes spanning fast -> transatlantic -> long-haul -> antipodal
    const picked: LatencyLinkItem[] = [];
    const pickIdx = (i: number) => {
      const item = sorted[Math.max(0, Math.min(sorted.length - 1, i))];
      if (item && !picked.some((p) => p.fromId === item.fromId && p.toId === item.toId)) {
        picked.push(item);
      }
    };
    if (sorted.length <= 4) {
      for (const l of sorted) picked.push(l);
    } else {
      pickIdx(0);
      pickIdx(Math.floor(sorted.length * 0.34));
      pickIdx(Math.floor(sorted.length * 0.68));
      pickIdx(sorted.length - 1);
    }

    return {
      featured: picked,
      avgRatio: ratioSum / sorted.length,
    };
  }, [links]);

  if (featured.length === 0) {
    return (
      <p className="text-center text-deck-emphasis text-[#c2d6ea]">
        Sampling live RIPE Atlas anchor pings across global peering hubs...
      </p>
    );
  }

  const maxRtt = Math.max(200, ...featured.map((l) => l.rttMs));
  const detourPct = Math.max(0, Math.round((avgRatio - 1) * 100));

  return (
    <div className="grid grid-cols-[1.68fr_1fr] gap-x-[1.25rem] items-center h-full">
      {/* Middle Section: Comparative global route table (Measured RTT vs 2/3 c Fiber Minimum) */}
      <table
        className="w-full table-fixed text-right leading-[1.2]"
        aria-label="Global intercontinental ping measurements versus optical fiber minimum"
      >
        <colgroup>
          <col />
          <col className="w-[5.2rem]" />
          <col className="w-[5.6rem]" />
          <col className="w-[9.2rem]" />
        </colgroup>
        <thead>
          <tr className="border-b hud-divider font-mono-num text-deck-label font-semibold text-[#9bb3cc] uppercase">
            <th className="text-left font-semibold pb-[0.2rem] pr-[0.6rem]">Route</th>
            <th className="font-semibold pb-[0.2rem] px-[0.4rem]">Dist</th>
            <th className="font-semibold pb-[0.2rem] px-[0.4rem]">Fiber Min</th>
            <th className="font-semibold pb-[0.2rem] pl-[0.5rem] text-[#7dd3fc]">Live Ping</th>
          </tr>
        </thead>
        <tbody>
          {featured.map((link) => {
            const color = rttColor(link.rttMs);
            const rttPct = Math.max(8, Math.min(100, (link.rttMs / maxRtt) * 100));
            const floorPct = Math.max(4, Math.min(rttPct, (link.fiberFloorMs / maxRtt) * 100));
            return (
              <tr
                key={`${link.fromId}-${link.toId}`}
                className="border-b border-[rgba(132,180,230,0.08)] last:border-b-0"
              >
                <td className="text-left py-[0.2rem] pr-[0.6rem] truncate">
                  <span className="text-deck-body font-bold text-[#f4f8fd]">
                    {link.fromCity} ↔ {link.toCity}
                  </span>
                </td>
                <td className="py-[0.2rem] px-[0.4rem] font-mono-num text-deck-label text-[#a8c0d8] whitespace-nowrap">
                  {Math.round(link.distanceKm).toLocaleString('en-US')} km
                </td>
                <td className="py-[0.2rem] px-[0.4rem] font-mono-num text-deck-label text-[#c6daf0] whitespace-nowrap">
                  {Math.round(link.fiberFloorMs)} ms
                </td>
                <td className="py-[0.2rem] pl-[0.5rem]">
                  <div className="flex items-center justify-end gap-[0.45rem]">
                    <div
                      className="relative flex-1 h-[0.42rem] rounded-[0.15rem] bg-[rgba(148,179,214,0.14)] overflow-hidden"
                      aria-hidden="true"
                    >
                      {/* Actual measured RTT bar */}
                      <div
                        className="absolute inset-y-0 left-0 rounded-[0.15rem]"
                        style={{
                          width: `${rttPct}%`,
                          backgroundColor: `${color}55`,
                          borderRight: `2px solid ${color}`,
                        }}
                      />
                      {/* Theoretical 2/3 c optical fiber physics floor marker */}
                      <div
                        className="absolute inset-y-0 left-0 rounded-l-[0.15rem] bg-[#e2f2ff]/65"
                        style={{ width: `${floorPct}%` }}
                      />
                    </div>
                    <span
                      className="font-mono-num text-deck-value font-bold tabular-nums whitespace-nowrap w-[3.6rem] text-right"
                      style={{ color }}
                    >
                      {Math.round(link.rttMs)} ms
                    </span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Right Section: Clean 3-row fiber vs real-world summary */}
      <div className="flex flex-col justify-center h-full pl-[1.1rem] border-l hud-divider">
        <div className="flex items-baseline justify-between pb-[0.2rem] border-b hud-divider font-mono-num text-deck-label font-semibold text-[#9bb3cc] uppercase">
          <span>Fiber vs. Reality</span>
          <span className="text-[#7dd3fc]">{source || 'RIPE Atlas'}</span>
        </div>

        <div className="flex flex-col divide-y divide-[rgba(132,180,230,0.08)]">
          <div className="flex items-baseline justify-between gap-[0.6rem] py-[0.34rem]">
            <span className="text-deck-label text-[#b4cce6]">Speed in glass</span>
            <span className="font-mono-num text-deck-value font-bold text-[#7dd3fc] whitespace-nowrap">
              ~10ms per 1,000 km
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-[0.6rem] py-[0.34rem]">
            <span className="text-deck-label text-[#b4cce6]">Avg cable &amp; hop detour</span>
            <span className="font-mono-num text-deck-value font-bold text-[#f4f8fd] whitespace-nowrap">
              +{detourPct}% over ideal
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
