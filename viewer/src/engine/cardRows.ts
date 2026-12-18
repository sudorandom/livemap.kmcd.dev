interface MapPoint {
  hasLocation: boolean;
  xPct: number;
  yPct: number;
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
  const above = anchorEdge === 'bottom';
  const anchorY = centerY + (above ? halfHeight : -halfHeight);
  return items.map((marker, i) => {
    const cardLeft = xs[i] - cardW / 2;
    const anchorX = marker.hasLocation
      ? Math.max(cardLeft + 2, Math.min(cardLeft + cardW - 2, marker.xPct))
      : xs[i];
    const elbowY = above
      ? Math.max(anchorY + 0.4, Math.min(marker.yPct - 1.4, anchorY + 2.4))
      : Math.max(marker.yPct + 1.5, anchorY - 2.4);
    return {
      marker, anchorEdge, cardLeft, cardCenterY: centerY, cardWidth: cardW,
      anchorX, anchorY, elbowX: anchorX, elbowY,
      anchorDotXPct: ((anchorX - cardLeft) / cardW) * 100,
    };
  });
}
