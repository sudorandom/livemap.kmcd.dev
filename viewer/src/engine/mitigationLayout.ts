import { cardLeaderPoints, type CardEdge, type MapPoint } from './cardRows';

interface Slot {
  zone: 'row' | 'side' | 'pacific';
  cardLeft: number;
  cardCenterY: number;
  anchorX: number;
  anchorY: number;
  anchorEdge: CardEdge;
}

// Space the cards evenly along a run, leaving a gap between adjacent cards.
function centers(start: number, end: number, length: number, gap: number) {
  const count = Math.floor((end - start + gap) / (length + gap));
  if (count < 1) return [];
  const step = (end - start + gap) / count;
  return Array.from({ length: count }, (_, i) => start + (i + 0.5) * step - gap / 2);
}

const margin = 1.1;
const bottom = 80.1;

function perimeter(points: MapPoint[], aspect: number, size: number, height: number, dense = false) {
  const width = 16.2 * size;
  const h = height * size * aspect;
  const slots: Slot[] = [];
  // Both horizontal rows have equal priority. Leave the title and music
  // overlay clear, then use the Pacific margins once the rows are full.
  for (const x of centers(margin, 100 - margin, width, 1)) {
    slots.push({ zone: 'row', cardLeft: x - width / 2, cardCenterY: bottom - h / 2,
      anchorX: x, anchorY: bottom - h, anchorEdge: 'top' });
  }
  for (const x of centers(35.0, 79.0, width, 1)) {
    slots.push({ zone: 'row', cardLeft: x - width / 2, cardCenterY: 1.4 + h / 2,
      anchorX: x, anchorY: 1.4 + h, anchorEdge: 'bottom' });
  }
  for (const y of centers(11.4, bottom - h - 1.25, h, 0.75)) {
    slots.push({ zone: 'side', cardLeft: margin, cardCenterY: y,
      anchorX: margin + width, anchorY: y, anchorEdge: 'right' });
    slots.push({ zone: 'side', cardLeft: 100 - margin - width, cardCenterY: y,
      anchorX: 100 - margin - width, anchorY: y, anchorEdge: 'left' });
  }

  // A location near the edge of the projection needs space for its pin.
  const clear = (slot: Slot) => !points.some((p) => p.hasLocation &&
    Math.abs(p.xPct - slot.cardLeft - width / 2) < width / 2 + size &&
    Math.abs(p.yPct - slot.cardCenterY) < h / 2 + size * aspect);
  const available = slots.filter(clear);
  // Extend the left column into the South Pacific only on a crowded map.
  const pacific: Slot[] = [];
  if (dense && available.length < points.length) {
    const left = margin + width + 1.25;
    for (const y of centers(51, bottom - h - 1.25, h, 1).reverse()) {
      if (available.length + pacific.length >= points.length) break;
      const slot: Slot = { zone: 'pacific', cardLeft: left, cardCenterY: y,
        anchorX: left + width, anchorY: y, anchorEdge: 'right' };
      if (clear(slot)) pacific.push(slot);
    }
  }
  return { slots: available.concat(pacific), pacific, width, h, size };
}

export function placeMitigations<T extends MapPoint & { id: string; height?: number }>(
  points: T[], aspect: number, height: number,
) {
  const scale = Math.min(1, (16 / 9) / aspect);
  let layout = perimeter(points, aspect, scale * 1.12, height);
  if (layout.slots.length < points.length) {
    const compact = perimeter(points, aspect, scale * 0.95, height, true);
    if (compact.slots.length > layout.slots.length) layout = compact;
  }
  const { slots, size, width, h, pacific } = layout;

  // Input order decides who gets a card. Stable IDs preserve placement
  // when a telemetry refresh only changes the ranking.
  const selected = points.slice(0, slots.length).sort((a, b) =>
    Number(b.hasLocation) - Number(a.hasLocation) || a.id.localeCompare(b.id));
  const distance = (p: T, s: Slot) => p.hasLocation
    ? Math.hypot((p.xPct - s.anchorX) * aspect, p.yPct - s.anchorY)
    : 0;

  // Swap assignments when doing so shortens the leaders. This also untangles
  // crossing pairs and lets located networks take the closest unused slot.
  for (let pass = 0; pass < selected.length; pass++) {
    let changed = false;
    for (const [i, point] of selected.entries()) {
      if (!point.hasLocation) break;
      for (let j = i + 1; j < slots.length; j++) {
        const other = selected[j];
        // Never trade an occupied slot for a vacancy in a later zone.
        if (!other && slots[i].zone !== slots[j].zone) continue;
        const saving = distance(point, slots[i]) - distance(point, slots[j]) +
          (other ? distance(other, slots[j]) - distance(other, slots[i]) : 0);
        if (saving > 0.001) {
          [slots[i], slots[j]] = [slots[j], slots[i]];
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  const occupied = slots.slice(0, selected.length);
  const west = occupied.some((s) => s.zone === 'side' && s.anchorEdge === 'right' && s.anchorY > 50);
  const east = occupied.filter((s) => s.zone === 'side' && s.anchorEdge === 'left');
  const pacificTop = Math.min(...pacific.map((s) => s.cardCenterY - h / 2));
  const cards = occupied.map((reserved, i) => {
    const marker = selected[i];
    // Slots reserve the largest card. Keep the outside edges aligned and
    // attach the leader to this card's own inside edge.
    const cardHeight = (marker.height ?? height) * size * aspect;
    const shift = reserved.anchorEdge === 'top' ? h - cardHeight
      : reserved.anchorEdge === 'bottom' ? cardHeight - h : 0;
    const slot = { ...reserved, anchorY: reserved.anchorY + shift, cardCenterY: reserved.cardCenterY + shift / 2 };
    const { anchorX, anchorY, anchorEdge } = slot;
    const side = anchorEdge === 'left' || anchorEdge === 'right';
    // Pins in the Pacific can sit directly above or below a side card.
    if (side && marker.xPct >= slot.cardLeft && marker.xPct <= slot.cardLeft + width) {
      const above = marker.yPct < anchorY;
      const edge: CardEdge = above ? 'top' : 'bottom';
      return { marker, ...slot, channel: undefined, anchorEdge: edge,
        anchorX: slot.cardLeft + width / 2, anchorY: anchorY + (above ? -cardHeight : cardHeight) / 2 };
    }

    // Route corner connections through the gaps between neighboring cards.
    let channel;
    if (anchorEdge === 'top') {
      const left = pacific[0]?.anchorX ?? (west ? margin + width : 0);
      const right = 100 - margin - width;
      if (anchorX < left) {
        const inset = anchorX < margin + width ? 0.85 : 0.4;
        channel = { x: left + inset, y: reserved.anchorY - inset };
      } else if (anchorX > right && east.some((s) => s.anchorY > Math.max(50, marker.yPct))) {
        channel = { x: right - 2.2, y: reserved.anchorY - 0.7 };
      }
    } else if (slot.zone === 'side' && anchorEdge === 'right' && anchorY > pacificTop) {
      const inset = 0.4 + (anchorY - pacificTop) / h * 0.22;
      channel = { x: anchorX + inset, y: pacificTop - inset };
    }
    return { marker, ...slot, channel };
  });
  return {
    size,
    cards: cards.map((card) => ({
      ...card,
      points: card.marker.hasLocation ? cardLeaderPoints(card, aspect, 36) : '',
    })),
    overflow: points.slice(selected.length),
  };
}
