import { useEffect, useState } from 'react';
import type {
  CoordinatorOverlayState,
  CoordinatorPollState,
  CoordinatorTrackState,
} from '../grpc/coordinatorClient';
import { StreamPollOverlay } from './StreamPollOverlay';

interface CoordinatorOverlaysProps {
  overlay: CoordinatorOverlayState | null;
  track: CoordinatorTrackState | null;
  poll?: CoordinatorPollState | null;
  verticalMode?: boolean;
  showTrackOverlay: boolean;
  cleanMode: boolean;
}

export function CoordinatorOverlays({
  overlay,
  track,
  poll = null,
  verticalMode = false,
  showTrackOverlay,
  cleanMode,
}: CoordinatorOverlaysProps) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (cleanMode) return null;

  const overlayActive =
    overlay &&
    overlay.visible &&
    (overlay.title.trim().length > 0 || overlay.body.trim().length > 0) &&
    (overlay.expiresAt <= 0 || overlay.expiresAt > nowSec);

  const isCustomPos = overlay?.position === 'custom';
  const posClass = isCustomPos
    ? ''
    : (() => {
        switch (overlay?.position) {
          case 'top_left':
            return 'top-[3.5rem] left-[1rem]';
          case 'top_right':
            return 'top-[0.85rem] right-[1rem]';
          case 'top_center':
            return 'top-[0.85rem] left-1/2 -translate-x-1/2';
          case 'bottom_right':
            return 'bottom-[10.6rem] right-[1rem]';
          default:
            return 'bottom-[10.6rem] left-1/2 -translate-x-1/2';
        }
      })();

  return (
    <>
      {showTrackOverlay && track && track.title && (
        <div
          key={track.id}
          className="fixed top-[0.72rem] right-[1rem] z-30 hud-panel deck-slide-enter rounded-[0.42rem] px-[0.72rem] py-[0.3rem] flex items-center gap-[0.52rem] max-w-[22rem]"
          style={{ opacity: track.playing ? 1 : 0.65 }}
          role="status"
          aria-live="polite"
        >
          <span
            className="inline-flex items-end gap-[0.14rem] h-[0.86rem] shrink-0"
            aria-hidden="true"
          >
            <span
              className={`w-[0.17rem] h-full rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-1' : ''}`}
              style={{ transform: track.playing ? undefined : 'scaleY(0.34)', transformOrigin: 'bottom' }}
            />
            <span
              className={`w-[0.17rem] h-full rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-2' : ''}`}
              style={{ transform: track.playing ? undefined : 'scaleY(0.62)', transformOrigin: 'bottom' }}
            />
            <span
              className={`w-[0.17rem] h-full rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-3' : ''}`}
              style={{ transform: track.playing ? undefined : 'scaleY(0.46)', transformOrigin: 'bottom' }}
            />
            <span
              className={`w-[0.17rem] h-full rounded-[1px] bg-[#5fd4ff]${track.playing ? ' eq-bar-anim eq-bar-4' : ''}`}
              style={{ transform: track.playing ? undefined : 'scaleY(0.28)', transformOrigin: 'bottom' }}
            />
          </span>
          <span className="text-[0.96rem] font-semibold text-[#f4f8fd] truncate leading-snug">
            {track.title}
          </span>
        </div>
      )}

      {overlayActive && overlay && (
        <div
          className={`fixed z-30 ${posClass} hud-panel deck-slide-enter rounded-[0.48rem] px-[1.05rem] py-[0.55rem] max-w-[44rem]`}
          style={{
            borderColor: `${overlay.accentColor}66`,
            ...(isCustomPos
              ? {
                  left: `${Math.max(0, Math.min(92, overlay.xPct))}%`,
                  top: `${Math.max(0, Math.min(92, overlay.yPct))}%`,
                }
              : {}),
          }}
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-[0.5rem]">
            <span
              className="inline-block w-[0.44rem] h-[0.44rem] rounded-full shrink-0"
              style={{
                backgroundColor: overlay.accentColor,
                boxShadow: `0 0 8px ${overlay.accentColor}`,
              }}
            />
            {overlay.title && (
              <span
                className="font-display font-bold uppercase tracking-[0.05em] text-deck-value leading-none"
                style={{ color: overlay.accentColor }}
              >
                {overlay.title}
              </span>
            )}
          </div>
          {overlay.body && (
            <p className="text-deck-body font-medium text-[#eef5fd] leading-[1.25] mt-[0.18rem]">
              {overlay.body}
            </p>
          )}
        </div>
      )}

      <StreamPollOverlay poll={poll} verticalMode={verticalMode} cleanMode={cleanMode} />
    </>
  );
}
