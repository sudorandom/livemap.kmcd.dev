import { useEffect, useRef, useState } from 'react';
import type {
  CoordinatorGuestFeedState,
  CoordinatorGuestSignal,
} from '../grpc/coordinatorClient';

interface GuestVideoLayerProps {
  guestFeed: CoordinatorGuestFeedState | null;
  verticalMode: boolean;
  sessionId: string;
  registerSignalHandler: (handler: ((sig: CoordinatorGuestSignal) => void) | null) => void;
  sendSignal: (sig: CoordinatorGuestSignal) => void;
  onStreamReadyChange?: (ready: boolean) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export function GuestVideoLayer({
  guestFeed,
  verticalMode,
  sessionId,
  registerSignalHandler,
  sendSignal,
  onStreamReadyChange,
}: GuestVideoLayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const publisherIdRef = useRef<string>('');
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const [hasStream, setHasStream] = useState(false);

  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;
  const onReadyRef = useRef(onStreamReadyChange);
  onReadyRef.current = onStreamReadyChange;

  const cleanupPeer = () => {
    pendingIceRef.current = [];
    publisherIdRef.current = '';
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore close errors
      }
      pcRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setHasStream(false);
    onReadyRef.current?.(false);
  };

  useEffect(() => {
    const handleSignal = async (sig: CoordinatorGuestSignal) => {
      if (sig.kind === 'publisher_ended') {
        cleanupPeer();
        return;
      }

      if (sig.kind === 'offer') {
        cleanupPeer();
        publisherIdRef.current = sig.publisherId;
        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;

        pc.onicecandidate = (ev) => {
          if (!ev.candidate) return;
          sendSignalRef.current({
            publisherId: sig.publisherId,
            viewerSessionId: sessionId,
            kind: 'ice',
            payloadJson: JSON.stringify(ev.candidate.toJSON()),
          });
        };

        pc.ontrack = (ev) => {
          const stream = ev.streams[0] ?? new MediaStream([ev.track]);
          const el = videoRef.current;
          if (el) {
            el.srcObject = stream;
            el.muted = true;
            void el.play().catch(() => {});
          }
          setHasStream(true);
          onReadyRef.current?.(true);
        };

        pc.onconnectionstatechange = () => {
          const st = pc.connectionState;
          if (st === 'failed' || st === 'closed') {
            cleanupPeer();
          }
        };

        try {
          const offer = JSON.parse(sig.payloadJson) as RTCSessionDescriptionInit;
          await pc.setRemoteDescription(offer);
          for (const cand of pendingIceRef.current) {
            try {
              await pc.addIceCandidate(cand);
            } catch {
              // ignore stale candidate
            }
          }
          pendingIceRef.current = [];
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          sendSignalRef.current({
            publisherId: sig.publisherId,
            viewerSessionId: sessionId,
            kind: 'answer',
            payloadJson: JSON.stringify(answer),
          });
        } catch (err) {
          console.warn('[GuestVideo] Failed to answer WebRTC offer:', err);
          cleanupPeer();
        }
        return;
      }

      if (sig.kind === 'ice') {
        try {
          const cand = JSON.parse(sig.payloadJson) as RTCIceCandidateInit;
          const pc = pcRef.current;
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(cand);
          } else {
            pendingIceRef.current.push(cand);
          }
        } catch {
          // ignore malformed ICE
        }
      }
    };

    registerSignalHandler((sig) => {
      void handleSignal(sig);
    });
    return () => {
      registerSignalHandler(null);
      cleanupPeer();
    };
  }, [registerSignalHandler, sessionId]);

  useEffect(() => {
    if (!guestFeed?.active) {
      cleanupPeer();
    }
  }, [guestFeed?.active]);

  const active = Boolean(guestFeed?.active && guestFeed?.videoActive);
  const layout = active ? guestFeed?.layout ?? 'camera_pip' : 'map_only';
  const corner = guestFeed?.pipCorner ?? 'bottom_right';
  const scalePct = Math.max(16, Math.min(48, guestFeed?.pipScalePct ?? 28));
  const label = guestFeed?.label?.trim() ?? '';
  const mirror = Boolean(guestFeed?.mirror);
  const showVisible = active && hasStream && layout !== 'map_only';

  const pipPositionStyle = (): React.CSSProperties => {
    if (verticalMode) {
      return {
        top: '5.2rem',
        right: '1rem',
        width: '44vw',
      };
    }
    const base: React.CSSProperties = {
      width: `${scalePct}vw`,
    };
    if (corner === 'top_left') {
      base.top = '3.6rem';
      base.left = '1.2rem';
    } else if (corner === 'top_right') {
      base.top = '3.6rem';
      base.right = '1.2rem';
    } else if (corner === 'bottom_left') {
      base.bottom = '11.2rem';
      base.left = '1.2rem';
    } else {
      base.bottom = '11.2rem';
      base.right = '1.2rem';
    }
    return base;
  };

  const isFullPrimary = layout === 'map_pip' || layout === 'camera_full';

  const containerStyle: React.CSSProperties = !showVisible
    ? {
        position: 'fixed',
        width: '2px',
        height: '2px',
        opacity: 0,
        pointerEvents: 'none',
        zIndex: -1,
      }
    : isFullPrimary
      ? {
          position: 'fixed',
          inset: 0,
          zIndex: 10,
          backgroundColor: '#03060c',
          transition: 'opacity 260ms ease',
        }
      : {
          position: 'fixed',
          zIndex: 35,
          aspectRatio: '16 / 9',
          borderRadius: '0.72rem',
          overflow: 'hidden',
          backgroundColor: '#040812',
          border: '1.5px solid rgba(95, 212, 255, 0.42)',
          boxShadow: '0 18px 46px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(10, 18, 32, 0.8)',
          transition: 'all 320ms cubic-bezier(0.22, 1, 0.36, 1)',
          ...pipPositionStyle(),
        };

  return (
    <div style={containerStyle} aria-hidden={!showVisible}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={isFullPrimary ? 'w-full h-full object-contain' : 'w-full h-full object-cover'}
        style={mirror ? { transform: 'scaleX(-1)' } : undefined}
      />
      {showVisible && label && (
        <div
          className="absolute bottom-[0.55rem] left-[0.65rem] flex items-center gap-[0.42rem] rounded-[0.36rem] px-[0.55rem] py-[0.2rem]"
          style={{
            background: 'rgba(6, 12, 22, 0.76)',
            border: '1px solid rgba(95, 212, 255, 0.28)',
            backdropFilter: 'blur(6px)',
          }}
        >
          <span
            className="inline-block w-[0.44rem] h-[0.44rem] rounded-full bg-[#ff475c]"
            style={{ boxShadow: '0 0 8px rgba(255, 71, 92, 0.9)' }}
          />
          <span className="font-display text-[0.76rem] font-semibold uppercase tracking-[0.06em] text-[#eef5fd] leading-none">
            {label}
          </span>
        </div>
      )}
    </div>
  );
}
