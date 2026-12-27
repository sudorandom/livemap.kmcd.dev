import { useEffect, useState } from 'react';
import type { CoordinatorPollState } from '../grpc/coordinatorClient';

interface StreamPollOverlayProps {
  poll: CoordinatorPollState | null;
  verticalMode?: boolean;
  cleanMode?: boolean;
}

function formatCountdown(remainingSec: number): string {
  const s = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * On-screen broadcast poll overlay synchronized with YouTube Live Chat polls and Twitch chat.
 *
 * Strictly hides vote counts and percentage bars whenever `totalVotes === 0`, while still
 * revealing the real measured answer and explanation when the poll closes.
 */
export function StreamPollOverlay({
  poll,
  verticalMode = false,
  cleanMode = false,
}: StreamPollOverlayProps) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (cleanMode || !poll || poll.phase === 'idle' || !poll.question) {
    return null;
  }

  const isOpen = poll.phase === 'open';
  const isReveal = poll.phase === 'reveal';
  if (!isOpen && !isReveal) return null;

  if (isReveal && poll.revealUntil > 0 && nowSec > poll.revealUntil + 2) {
    return null;
  }

  const remainingSec = isOpen
    ? Math.max(0, poll.closesAt - nowSec)
    : Math.max(0, poll.revealUntil - nowSec);
  const hasVotes = poll.totalVotes > 0;

  const categoryBadge = (() => {
    switch (poll.category) {
      case 'ping':
        return 'PING CHECK';
      case 'faster_route':
        return 'ROUTE RACE';
      case 'live_bgp':
        return 'LIVE BGP';
      case 'physics':
        return 'FIBER & ROUTING';
      default:
        return 'STREAM POLL';
    }
  })();

  const posClass = verticalMode
    ? 'fixed top-[5.8rem] left-[1rem] right-[1rem] z-30'
    : 'fixed bottom-[10.85rem] left-[1rem] z-30 w-[23.5rem] max-w-[calc(100vw-2rem)]';

  return (
    <div
      key={`${poll.id}-${poll.phase}`}
      className={`${posClass} hud-panel deck-slide-enter rounded-[0.55rem] px-[0.95rem] py-[0.72rem] border`}
      style={{
        borderColor: isReveal ? 'rgba(52, 211, 153, 0.58)' : 'rgba(56, 189, 248, 0.5)',
        boxShadow: '0 14px 36px rgba(2, 7, 16, 0.78)',
      }}
      role="status"
      aria-live="polite"
    >
      {/* Header strip */}
      <div className="flex items-center justify-between gap-[0.5rem] mb-[0.38rem]">
        <div className="flex items-center gap-[0.42rem] min-w-0">
          <span
            className="inline-block w-[0.46rem] h-[0.46rem] rounded-full shrink-0"
            style={{
              backgroundColor: isReveal ? '#34d399' : '#38bdf8',
              boxShadow: isReveal ? '0 0 8px #34d399' : '0 0 8px #38bdf8',
            }}
          />
          <span
            className="font-display font-bold uppercase tracking-[0.07em] text-[0.78rem] leading-none"
            style={{ color: isReveal ? '#34d399' : '#7dd3fc' }}
          >
            {isReveal ? 'Poll Answer' : 'Live Poll'}
          </span>
          <span className="font-mono-num text-[0.68rem] uppercase tracking-[0.05em] text-[#8ea8c4] truncate">
            · {categoryBadge}
          </span>
        </div>

        <span className="font-mono-num text-[0.74rem] font-semibold text-[#cde2f8] tabular-nums shrink-0">
          {formatCountdown(remainingSec)}
        </span>
      </div>

      {/* Question */}
      <p className="text-[0.98rem] font-semibold text-[#f5f9ff] leading-[1.28] mb-[0.52rem]">
        {poll.question}
      </p>

      {/* Reveal answer callout */}
      {isReveal && poll.answerHeadline && (
        <div className="rounded-[0.38rem] bg-[rgba(16,185,129,0.14)] border border-[rgba(52,211,153,0.45)] px-[0.68rem] py-[0.48rem] mb-[0.48rem]">
          <div className="font-mono-num text-[0.66rem] font-semibold uppercase tracking-[0.06em] text-[#6ee7b7]">
            Measured Answer
          </div>
          <div className="text-[1.02rem] font-bold text-[#f2fff9] leading-snug mt-[0.08rem]">
            {poll.answerHeadline}
          </div>
          {poll.answerDetail && (
            <div className="font-mono-num text-[0.74rem] text-[#b9eed8] leading-snug mt-[0.16rem]">
              {poll.answerDetail}
            </div>
          )}
        </div>
      )}

      {/* Options list:
          - Always shown while poll is open
          - Shown on reveal ONLY when votes > 0 (so zero-vote polls reveal ONLY the answer, no voting results) */}
      {(isOpen || hasVotes) && poll.options.length > 0 && (
        <div className="flex flex-col gap-[0.32rem]">
          {poll.options.map((opt, idx) => {
            const isCorrect = isReveal && idx === poll.correctIndex;
            const pct =
              hasVotes && poll.totalVotes > 0
                ? Math.round((opt.votes / poll.totalVotes) * 100)
                : 0;
            return (
              <div
                key={`${poll.id}-opt-${idx}`}
                className="relative overflow-hidden rounded-[0.32rem] border px-[0.56rem] py-[0.32rem] flex items-center justify-between gap-[0.5rem]"
                style={{
                  borderColor: isCorrect
                    ? 'rgba(52, 211, 153, 0.72)'
                    : 'rgba(132, 180, 230, 0.2)',
                  backgroundColor: isCorrect
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'rgba(10, 20, 36, 0.66)',
                }}
              >
                {hasVotes && (
                  <div
                    className="absolute inset-y-0 left-0 pointer-events-none transition-[width] duration-500"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: isCorrect
                        ? 'rgba(52, 211, 153, 0.24)'
                        : 'rgba(56, 189, 248, 0.16)',
                    }}
                  />
                )}
                <div className="relative z-10 flex items-center gap-[0.46rem] min-w-0">
                  <span
                    className="font-mono-num text-[0.72rem] font-bold w-[1.15rem] h-[1.15rem] rounded-[0.2rem] inline-flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: isCorrect
                        ? 'rgba(52, 211, 153, 0.28)'
                        : 'rgba(148, 179, 214, 0.16)',
                      color: isCorrect ? '#a7f3d0' : '#cde2f8',
                    }}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className="text-[0.86rem] font-medium truncate"
                    style={{ color: isCorrect ? '#f2fff9' : '#e6f1fc' }}
                  >
                    {opt.text}
                  </span>
                </div>
                {hasVotes && (
                  <span
                    className="relative z-10 font-mono-num text-[0.76rem] font-bold tabular-nums shrink-0"
                    style={{ color: isCorrect ? '#6ee7b7' : '#9cc3e8' }}
                  >
                    {pct}%
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Footer: vote prompt while open, or vote total ONLY when totalVotes > 0 */}
      {isOpen && (
        <div className="mt-[0.45rem] flex items-center justify-between font-mono-num text-[0.7rem] text-[#8ea8c4]">
          <span>Vote in YouTube or Twitch chat</span>
          {hasVotes && (
            <span className="text-[#cde2f8] font-semibold">
              {poll.totalVotes} {poll.totalVotes === 1 ? 'vote' : 'votes'}
            </span>
          )}
        </div>
      )}
      {isReveal && hasVotes && (
        <div className="mt-[0.42rem] flex items-center justify-end font-mono-num text-[0.7rem] text-[#8ea8c4]">
          <span>
            {poll.totalVotes} {poll.totalVotes === 1 ? 'vote' : 'votes'} cast
          </span>
        </div>
      )}
    </div>
  );
}
