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

function panelMarkup(mitigations, mitigationPrefixCount, mitigationBreakdown) {
  const summary = create(GetSummaryResponseSchema, { mitigations, mitigationPrefixCount, mitigationBreakdown });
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

test('the panel compares tags and targets across all five-minute prefixes without repeating ASNs', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ ...marker, asn: 64496 + i, prefixCount: 1 }));
  const html = panelMarkup(items, 10, breakdown);
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /10 ASNs · 10 prefixes · last 5 min/);
  assert.match(text, /65535:666 only 6 Other :666 only 3 Both tags 1/);
  assert.match(text, /IPv4 IPv6 Single IP 5 2 Address block 2 1/);
  assert.doesNotMatch(text, /AS64496|Example/);
  const bars = [...html.slice(html.indexOf('Prefixes by blackhole tag')).matchAll(/width:([\d.]+)%;background:/g)];
  assert.deepEqual(bars.map((bar) => Number(bar[1])), [60, 30, 10, 50, 20, 20, 10]);
});

test('missing or stale breakdowns never imply zero activity', () => {
  assert.match(panelMarkup([marker], 3), /Prefix breakdown unavailable/);
  const stale = panelMarkup([marker, { ...marker, asn: 4, expiresAt: 1n }], 10, breakdown);
  assert.match(stale, /Prefix breakdown unavailable/);
  assert.doesNotMatch(stale, /10 prefixes|Both tags/);
  assert.match(panelMarkup([], 0, {}), /No recent mitigation signals/);
});

test('one tagged prefix can occupy a whole bar, with other buckets at zero', () => {
  const html = panelMarkup([{ ...marker, prefixCount: 1 }], 1, { standardOnly: 1, ipv6Hosts: 1 });
  assert.match(html, /width:100%;background:/);
  assert.match(html, /width:0%;background:/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test('a busy map connects only the current page and shares a pin for co-located networks', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ ...marker, recentPrefixes, asn: 1000 + i }));
  const html = renderToStaticMarkup(createElement(MitigationMarkers, { ...view, items, panel: true }));
  assert.equal(html.match(/role="img"/g)?.length, 6);
  assert.equal(html.match(/<ellipse /g)?.length, 14);
  assert.equal(html.match(/viewBox="0 0 24 24"/g)?.length, 1);
  assert.doesNotMatch(html, /AS1006|AS1019/);
  const leaders = [...html.matchAll(/<polyline points="([^"]+)" stroke="#d296ff"/g)];
  assert.equal(leaders.length, 6);
  const ends = new Set();
  for (const [, points] of leaders) {
    const [pin, , end] = points.split(' ');
    const [x, y] = pin.split(',').map(Number);
    assert.ok(Math.abs(x - 61.25) < 1e-6 && Math.abs(y - 43.5) < 1e-6);
    ends.add(end);
  }
  assert.equal(ends.size, 6);
  const positions = [...html.matchAll(/role="img"[^>]+style="left:([^%]+)%;top:([^%]+)%/g)];
  assert.equal(positions.length, 6);
  for (const [i, [, x, y]] of positions.entries()) {
    assert.ok(+y < 8 || (+y > 75 && +y < 81));
    assert.ok(+x >= 1 && +x + 17 <= 99);
    assert.ok(positions.slice(i + 1).every(([, x2, y2]) => y !== y2 || Math.abs(+x - +x2) >= 17));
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
