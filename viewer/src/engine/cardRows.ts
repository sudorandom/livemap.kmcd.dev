export interface MapPoint {
  hasLocation: boolean;
  xPct: number;
  yPct: number;
}

export type CardEdge = 'top' | 'bottom' | 'left' | 'right';

// Keep short, straight ends at the pin and card with a diagonal between them.
// The same geometry works on side cards by exchanging the two axes.
export function cardLeaderPoints(
  { marker, anchorX, anchorY, anchorEdge, channel }: {
    marker: MapPoint; anchorX: number; anchorY: number; anchorEdge: CardEdge;
    channel?: { x: number; y: number };
  },
  aspect: number,
  maxHeightPct = Infinity,
) {
  const { xPct: x, yPct: y } = marker;
  const side = anchorEdge === 'left' || anchorEdge === 'right';
  const delta = side ? anchorX - x : anchorY - y;
  const step = Math.sign(delta) * Math.min(Math.abs(delta) * 0.22, side ? 1.6 : 1.6 * aspect);
  const first = channel ?? (side ? { x: x + step, y } : { x, y: y + step });
  const second = side
    ? { x: channel?.x ?? anchorX - step, y: anchorY }
    : { x: anchorX, y: channel?.y ?? anchorY - step };
  // Measure the actual three segments in viewport-height units, including
  // detours around adjacent cards. Both the stroke and its dot use this result.
  if (Number.isFinite(maxHeightPct)) {
    const length = Math.hypot((first.x - x) * aspect, first.y - y)
      + Math.hypot((second.x - first.x) * aspect, second.y - first.y)
      + Math.hypot((anchorX - second.x) * aspect, anchorY - second.y);
    if (length > maxHeightPct) return '';
  }
  return `${x},${y} ${first.x},${first.y} ${second.x},${second.y} ${anchorX},${anchorY}`;
}

/**
 * Solves a 1D non-overlapping horizontal row of cards clamped within [leftBound, rightBound]
 * while keeping cards aligned as closely as possible to their geographic xPct.
 */
function solveHorizontalRow(
  items: MapPoint[],
  leftBound: number,
  rightBound: number,
  baseCardW: number,
  baseGap: number,
): { xs: number[]; cardW: number } {
  const availW = rightBound - leftBound;
  const neededW = items.length * baseCardW + Math.max(0, items.length - 1) * baseGap;
  const scale = neededW > availW ? availW / neededW : 1;
  const cardW = baseCardW * scale;
  const minStep = (baseCardW + baseGap) * scale;
  const halfW = cardW / 2;

  const xs = items.map((m, idx) => {
    const targetX = m.hasLocation ? m.xPct : rightBound - halfW - idx * 0.01;
    return Math.max(leftBound + halfW, Math.min(rightBound - halfW, targetX));
  });

  // Forward pass: push right on horizontal overlap
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] < xs[i - 1] + minStep) {
      xs[i] = xs[i - 1] + minStep;
    }
  }

  // Backward pass: clamp right edge and push left cleanly
  const maxX = rightBound - halfW;
  if (xs[xs.length - 1] > maxX) {
    xs[xs.length - 1] = maxX;
  }
  for (let i = xs.length - 2; i >= 0; i--) {
    if (xs[i] > xs[i + 1] - minStep) {
      xs[i] = xs[i + 1] - minStep;
    }
  }

  // Final left clamp
  const minX = leftBound + halfW;
  if (xs[0] < minX) {
    xs[0] = minX;
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] < xs[i - 1] + minStep) {
        xs[i] = xs[i - 1] + minStep;
      }
    }
  }

  return { xs, cardW };
}

interface CardRow {
  left: number;
  right: number;
  width: number;
  gap: number;
  centerY: number;
  halfHeight: number;
  anchorEdge: 'top' | 'bottom';
}

// Place cards in geographic order. All coordinates are viewport percentages.
export function placeCardRow<T extends MapPoint>(items: T[], row: CardRow) {
  if (!items.length) return [];
  const { left, right, width, gap, centerY, halfHeight, anchorEdge } = row;
  const { xs, cardW } = solveHorizontalRow(items, left, right, width, gap);
  const anchorY = centerY + (anchorEdge === 'bottom' ? halfHeight : -halfHeight);
  return items.map((marker, i) => {
    const cardLeft = xs[i] - cardW / 2;
    const anchorX = marker.hasLocation
      ? Math.max(cardLeft + 2, Math.min(cardLeft + cardW - 2, (marker.xPct + xs[i]) / 2))
      : xs[i];
    return {
      marker, anchorEdge, cardLeft, cardCenterY: centerY, cardWidth: cardW,
      anchorX, anchorY,
      anchorDotXPct: ((anchorX - cardLeft) / cardW) * 100,
    };
  });
}
