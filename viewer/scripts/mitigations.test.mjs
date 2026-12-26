import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { create } from '@bufbuild/protobuf';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { CloudflareOutageOverlay } = await vite.ssrLoadModule('/src/components/CloudflareOutageOverlay.tsx');
const { MitigationMarkers } = await vite.ssrLoadModule('/src/components/MitigationMarkers.tsx');
const { createInitialTelemetry, mapSummaryResponse } = await vite.ssrLoadModule('/src/grpc/liveMapClient.ts');
const { GetSummaryResponseSchema } = await vite.ssrLoadModule('/src/gen/livemap/v1/livemap_pb.ts');
const { BroadcastDeck } = await vite.ssrLoadModule('/src/components/BroadcastDeck.tsx');
const { placeMitigations } = await vite.ssrLoadModule('/src/engine/mitigationLayout.ts');
const { nextSlide } = await vite.ssrLoadModule('/src/engine/slideRotation.ts');
const view = { camera: { cx: 0, cy: 0, zoom: 1 }, mapScale: 0.8, aspect: 16 / 9 };
const marker = {
  asn: 64496, asName: 'Example', prefixCount: 3, geo: { lat: 0, lon: 45 },
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 300),
};
const recentPrefixes = [
  { cidr: '203.0.113.7/32', originCount: 2, expiresAt: marker.expiresAt },
  { cidr: '2001:db8::/48', originCount: 1, expiresAt: marker.expiresAt },
];

test('map cards list recent prefixes with their distinct origin counts from the summary', () => {
  const summary = create(GetSummaryResponseSchema, { mitigations: [{ ...marker, recentPrefixes }] });
  const { mitigations } = mapSummaryResponse(summary, createInitialTelemetry('', false), Date.now());
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items: mitigations, panel: true }));
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Example AS64496 2 of 3 prefixes Origin ASNs 203\.0\.113\.7\/32 2 2001:db8::\/48 1/);
  assert.match(html, /aria-label="AS64496 · Example, DDoS Mitigation, 2 of 3 prefixes, 203\.0\.113\.7\/32, 2 origin ASNs, 2001:db8::\/48, 1 origin ASN"/);
});

test('a long IPv6 preview gets both lines and keeps the prefix length', () => {
  const cidr = '2001:db8:1234:abcd:ab12:cd34:ef56:7890/128';
  const items = [{ ...marker, recentPrefixes: [{ ...recentPrefixes[0], cidr }, recentPrefixes[1]] }];
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, panel: true }));
  assert.ok(html.includes('>' + cidr + '<'));
  assert.match(html, />1 of 3 prefixes</);
  assert.doesNotMatch(html, /2001:db8::\/48/);
});

test('an expired origin count disappears even while its network remains active', () => {
  const items = [{ ...marker, recentPrefixes: [{ ...recentPrefixes[0], expiresAt: 1n }] }];
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, panel: true }));
  assert.match(html, />3 prefixes</);
  assert.doesNotMatch(html, /203\.0\.113|Origin ASNs|0 of/);
});

test('other live panels show accessible shields without visible text or mitigation lines', () => {
  const summary = create(GetSummaryResponseSchema, {
    mitigations: [{ ...marker, recentPrefixes }, { ...marker, asn: 64497, prefixCount: 1, geo: { lat: 20, lon: -50 } }],
  });
  const telemetry = mapSummaryResponse(summary, createInitialTelemetry('', false), Date.now());
  assert.equal(telemetry.anomalies.length, 0);
  assert.equal(telemetry.lastAnomalyAddedAtMs, 0);
  const html = renderToStaticMarkup(createElement(CloudflareOutageOverlay, {
    ...view, outages: [], anomalies: [], mitigations: telemetry.mitigations, outskirtCards: true,
  }));
  assert.equal(html.match(/role="img"/g)?.length, 2);
  assert.match(html, /aria-label="AS64496 · Example, DDoS Mitigation · 3 prefixes"/);
  assert.equal(html.replace(/<[^>]*>/g, '').trim(), '');
  assert.doesNotMatch(html, /<polyline/);
  const cleared = mapSummaryResponse(create(GetSummaryResponseSchema), telemetry, Date.now());
  assert.deepEqual(cleared.mitigations, []);
});

test('expired, missing and overlapping positions do not obscure active alerts', () => {
  const items = [
    { ...marker, geo: undefined },
    { ...marker, expiresAt: 1n },
    { ...marker, geo: { lat: 0, lon: 0 } },
    marker,
    { ...marker, asn: 64497 },
  ];
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items, alerts: [{ hasLocation: true, xPct: 50, yPct: 43.5 }], connections: [],
  }));
  assert.equal(html.match(/role="img"/g)?.length, 1);
  assert.match(html, /AS64496/);
  assert.doesNotMatch(html, /AS64497/);
});

test('a compact shield avoids an alert connector', () => {
  const connections = [61.25].map((x) => ({
    marker: { hasLocation: true, xPct: x, yPct: 20 }, anchorX: x, anchorY: 72,
  }));
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items: [marker], alerts: [], connections,
  }));
  assert.equal(html, '');
});

function panelMarkup(mitigations, mitigationPrefixCount, mitigationBreakdown, mitigationCountries = []) {
  const summary = create(GetSummaryResponseSchema, {
    mitigations,
    mitigationPrefixCount,
    mitigationBreakdown,
    mitigationCountries,
  });
  const telemetry = mapSummaryResponse(summary, createInitialTelemetry('', false), Date.now());
  globalThis.window = { location: { search: '?slide=ddos' } };
  try {
    return renderToStaticMarkup(createElement(BroadcastDeck, { telemetry }));
  } finally {
    delete globalThis.window;
  }
}

const breakdown = {
  standardOnly: 6, otherOnly: 3, both: 1,
  ipv4Hosts: 5, ipv4Blocks: 2, ipv6Hosts: 2, ipv6Blocks: 1,
};

test('the panel compares tags and most targeted countries across all five-minute prefixes without repeating ASNs', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ ...marker, asn: 64496 + i, prefixCount: 1 }));
  const countries = [
    { countryCode: 'US', singleIps: 4, addressBlocks: 2, asns: [64496, 64497], expiresAt: marker.expiresAt },
    { countryCode: 'DE', singleIps: 3, addressBlocks: 1, asns: [64498], expiresAt: marker.expiresAt },
  ];
  const html = panelMarkup(items, 10, breakdown, countries);
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /10 ASNs · 10 prefixes · last 5 min/);
  assert.match(text, /65535:666 only 6 Other :666 only 3 Both tags 1/);
  assert.match(text, /Most targeted countries/);
  assert.match(text, /United States US 6/);
  assert.match(text, /Germany DE 4/);
  assert.doesNotMatch(text, /AS64496|Example/);
  const tagSection = html.slice(html.indexOf('Prefixes by blackhole tag'), html.indexOf('Most targeted countries'));
  const bars = [...tagSection.matchAll(/width:([\d.]+)%;background:/g)];
  assert.deepEqual(bars.map((bar) => Number(bar[1])), [60, 30, 10]);
});

test('missing or stale breakdowns never imply zero activity', () => {
  assert.match(panelMarkup([marker], 3), /Prefix breakdown unavailable/);
  const stale = panelMarkup([marker, { ...marker, asn: 4, expiresAt: 1n }], 10, breakdown);
  assert.match(stale, /Prefix breakdown unavailable/);
  assert.doesNotMatch(stale, /10 prefixes|Both tags/);
  assert.match(panelMarkup([], 0, {}), /No recent mitigation signals/);
});

test('one tagged prefix occupies a full bar and omits zero-count buckets', () => {
  const html = panelMarkup([{ ...marker, prefixCount: 1 }], 1, { standardOnly: 1, ipv6Hosts: 1 });
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(html, /width:100%;background:/);
  assert.match(text, /65535:666 only 1/);
  assert.doesNotMatch(text, /Other :666 only|Both tags|0 active|0 block/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

function layout(count, yPct = 43.5, aspect = view.aspect) {
  const anchors = Array.from({ length: count }, (_, i) => ({
    id: String(1000 + i), xPct: 50, yPct, hasLocation: true,
  }));
  return placeMitigations(anchors, aspect, 5.05);
}

test('geography selects either horizontal row before using the Pacific margins', () => {
  assert.equal(layout(1, 23).cards[0].anchorEdge, 'bottom');
  assert.equal(layout(1, 60).cards[0].anchorEdge, 'top');
  const seven = layout(7).cards;
  assert.equal(seven.filter(c => c.anchorEdge === 'top').length, 5);
  assert.equal(seven.filter(c => c.anchorEdge === 'bottom').length, 2);
  assert.equal(layout(12).cards.filter(c => c.zone === 'side').length, 5);
  assert.equal(layout(24).cards.filter(c => c.zone === 'pacific').length, 2);
});

test('cards leave room for the HUD, the deck and one another at every density', () => {
  for (const aspect of [4 / 3, 16 / 9, 21 / 9]) {
    for (const count of [1, 5, 8, 12, 20, 21, 25, 50]) {
      const { cards, size, overflow } = layout(count, 43.5, aspect);
      assert.equal(cards.length + overflow.length, count);
      const width = 16.2 * size;
      const height = 5.05 * aspect * size;
      for (const [i, card] of cards.entries()) {
        assert.ok(card.cardLeft >= 1 && card.cardLeft + width <= 99);
        assert.ok(card.cardCenterY - height / 2 >= 1 && card.cardCenterY + height / 2 < 80.2);
        if (card.cardCenterY - height / 2 < 10) {
          assert.ok(card.cardLeft >= 35.0 && card.cardLeft + width <= 79.0);
        }
        assert.ok(cards.slice(i + 1).every(other =>
          Math.abs(card.cardLeft - other.cardLeft) >= width ||
          Math.abs(card.cardCenterY - other.cardCenterY) >= height));
      }
    }
  }
});

test('a busy map keeps the shared pin and only draws short two-bend connectors', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ ...marker, recentPrefixes, asn: 1000 + i }));
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, panel: true }));
  assert.equal(html.match(/role="img"/g)?.length, 20);
  assert.doesNotMatch(html, /<ellipse |Showing /);
  assert.equal(html.match(/viewBox="0 0 24 24"/g)?.length, 1);
  const leaders = [...html.matchAll(/<polyline points="([^"]+)" stroke="#d296ff"/g)];
  assert.ok(leaders.length > 0 && leaders.length < 20);
  const ends = new Set();
  for (const [, points] of leaders) {
    const path = points.split(' ');
    assert.equal(new Set(path).size, 4);
    const [x, y] = path[0].split(',').map(Number);
    assert.ok(Math.abs(x - 61.25) < 1e-6 && Math.abs(y - 43.5) < 1e-6);
    ends.add(path.at(-1));
  }
  assert.equal(ends.size, leaders.length);
});

test('overflow uses prefix rank, shows the count and keeps dots for unlabelled networks', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ ...marker, recentPrefixes, asn: 1000 + i }));
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, panel: true }));
  assert.match(html, /Showing 22 of 30 ASNs by prefix count/);
  assert.match(html, /AS1021/);
  assert.doesNotMatch(html, /AS1022/);
  assert.equal(html.match(/<ellipse /g)?.length, 8);
});

test('live and full-frame alert cards share two-bend connectors', () => {
  for (const fullFrame of [false, true]) {
    const html = renderToStaticMarkup(createElement(CloudflareOutageOverlay, {
      ...view, fullFrame, outages: [], outskirtCards: true, showAllAlerts: true,
      anomalies: [{ id: 'bgp', lat: 20, lon: -30, shortLabel: 'Test alert', classification: 2,
        impactLine: '256 IPv4', typeLabel: 'Outage' }],
    }));
    const strokes = [...html.matchAll(/<polyline points="([^"]+)"/g)];
    assert.equal(strokes.length, 2);
    assert.equal(strokes[0][1], strokes[1][1]);
    assert.equal(new Set(strokes[0][1].split(' ')).size, 4);
  }
});

test('missing or expired geography never draws a line to an invented location', () => {
  const items = [
    { ...marker, asn: 10, geoExpiresAt: 1n },
    { ...marker, asn: 11, geo: undefined },
    { ...marker, asn: 12, expiresAt: 1n },
  ];
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items, panel: true,
  }));
  assert.equal(html.match(/role="img"/g)?.length, 2);
  assert.equal(html.match(/>No location</g)?.length, 2);
  assert.doesNotMatch(html, /AS12|<polyline|<ellipse|<path/);
});

test('country cards join AS names and keep distinct totals from the complete collector window', () => {
  const snapshot = create(GetSummaryResponseSchema, {
    mitigations: [
      { ...marker, recentPrefixes },
      { ...marker, asn: 64497, asName: 'Metro' },
    ],
    mitigationCountries: [
      { countryCode: 'DK', singleIps: 4, addressBlocks: 2, asns: [64496, 64497], expiresAt: marker.expiresAt },
      { countryCode: '', singleIps: 1, addressBlocks: 0, asns: [64496], expiresAt: marker.expiresAt },
      { countryCode: 'DE', singleIps: 1, asns: [64496], expiresAt: 1n },
    ],
  });
  const telemetry = mapSummaryResponse(snapshot, createInitialTelemetry('', false), Date.now());
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items: telemetry.mitigations, panel: true, countries: telemetry.mitigationCountries,
  }));
  assert.equal(html.match(/role="img"/g)?.length, 2);
  assert.equal(html.match(/<polyline /g)?.length, 2);
  assert.doesNotMatch(html, /Germany|203\.0\.113/);
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Denmark 6 prefixes 4 single IPs · 2 blocks AS64496 Example AS64497 Metro/);
  assert.match(text, /Unknown country 1 prefix 1 single IP AS64496 Example/);
  assert.doesNotMatch(text, /0 blocks|0 single/);
});

test('state takes every other turn and all eight available panels get one equal turn', () => {
  const others = ['flappiest', 'ddos', 'seizures', 'vulnerabilities', 'countries', 'rpki', 'ipv6', 'backbone'];
  const available = new Set(['states', ...others]);
  let current = { slide: 'states' };
  const rotation = [];
  for (let i = 0; i < 32; i++) {
    rotation.push(current.slide);
    current = nextSlide(current, available);
  }
  assert.deepEqual(rotation, [...others, ...others].flatMap(id => ['states', id]));
  available.delete('ddos');
  available.delete('seizures');
  assert.equal(nextSlide({ slide: 'states', lastPanel: 'flappiest' }, available).slide, 'vulnerabilities');
  assert.equal(nextSlide({ slide: 'flappiest' }, available, true).slide, 'vulnerabilities');
  assert.equal(nextSlide({ slide: 'states' }, new Set(['states'])).slide, 'states');
});

test('DDoS country cards show three ranked ASNs, keep totals and fit each list', () => {
  const items = [104, 103, 102, 101].map(asn => ({ ...marker, asn, asName: 'Metro' }));
  const countries = [
    { countryCode: 'DK', asns: [104, 103, 102, 101], singleIps: 7, addressBlocks: 2, expiresAt: marker.expiresAt },
    { countryCode: 'ZA', asns: [104], singleIps: 1, addressBlocks: 0, expiresAt: marker.expiresAt },
  ];
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, countries, panel: true }));
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Denmark 9 prefixes 7 single IPs · 2 blocks \+1 more ASN AS104 Metro AS103 Metro AS102 Metro/);
  assert.doesNotMatch(html, /AS101|height:[\d.]+em/);
  assert.match(text, /South Africa 1 prefix 1 single IP AS104 Metro/);
  assert.doesNotMatch(text, /0 blocks|0 single/);
});

test('short cards move their connector to the actual edge and keep the outside margin', () => {
  const aspect = 16 / 9;
  for (const yPct of [21, 60]) {
    const { cards } = placeMitigations([{ id: 'ZA', hasLocation: true, xPct: 50, yPct, height: 4.06 }], aspect, 5.98);
    const card = cards[0];
    const expected = yPct === 21 ? 1.4 + 4.06 * 1.12 * aspect : 80.1 - 4.06 * 1.12 * aspect;
    assert.ok(Math.abs(card.anchorY - expected) < 1e-6);
    assert.ok(card.points.endsWith(',' + card.anchorY));
  }
});
