const panels = ['flappiest', 'ddos', 'seizures', 'latency', 'vulnerabilities', 'countries', 'rpki', 'ipv6', 'backbone'] as const;
export type SlideId = 'disruptions' | 'warnings' | 'states' | typeof panels[number];
const manualOrder: SlideId[] = ['states', ...panels];

export interface Rotation {
  slide: SlideId;
  lastPanel?: SlideId;
}

// Only advance the round-robin cursor when a non-state panel actually runs.
// New measurements can change eligibility without resetting the cycle.
export function nextSlide(current: Rotation, available: ReadonlySet<SlideId>, manual = false): Rotation {
  if (!manual && current.slide !== 'states' && available.has('states')) {
    return { slide: 'states', lastPanel: current.slide };
  }
  const order: readonly SlideId[] = manual ? manualOrder : panels;
  const from = order.indexOf(current.slide === 'states' && !manual
    ? current.lastPanel ?? 'states' : current.slide);
  for (let offset = 1; offset <= order.length; offset++) {
    const slide = order[(from + offset) % order.length];
    if (available.has(slide)) return { slide, lastPanel: slide === 'states' ? current.slide : slide };
  }
  return { slide: 'states' };
}
