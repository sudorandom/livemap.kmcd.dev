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
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 75),
};

test('a summary without alerts can show shields, labeling only significant groups', () => {
  const summary = create(GetSummaryResponseSchema, {
    mitigations: [marker, { ...marker, asn: 64497, prefixCount: 1, geo: { lat: 20, lon: -50 } }],
  });
  const telemetry = mapSummaryResponse(summary, createInitialTelemetry('', false), Date.now());
  assert.equal(telemetry.anomalies.length, 0);
  assert.equal(telemetry.lastAnomalyAddedAtMs, 0);
  const html = renderToStaticMarkup(createElement(CloudflareOutageOverlay, {
    ...view, outages: [], anomalies: [], mitigations: telemetry.mitigations, outskirtCards: true,
  }));
  assert.equal(html.match(/role="img"/g)?.length, 2);
  assert.match(html, />AS64496 · Example</);
  assert.match(html, />DDoS Mitigation · 3 prefixes</);
  assert.doesNotMatch(html, />AS64497/);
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

test('a label can shift to fit between two alert connectors', () => {
  const connections = [47.5, 66].map((x) => ({
    marker: { hasLocation: true, xPct: x, yPct: 20 }, anchorX: x, anchorY: 72,
  }));
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items: [marker], alerts: [], connections,
  }));
  assert.match(html, />DDoS Mitigation · 3 prefixes</);
  assert.match(html, /left:calc\(50% \+ -3.2rem\)/);
});

function panelMarkup(mitigations, mitigationPrefixCount) {
  const summary = create(GetSummaryResponseSchema, { mitigations, mitigationPrefixCount });
  const telemetry = mapSummaryResponse(summary, createInitialTelemetry('', false), Date.now());
  globalThis.window = { location: { search: '?slide=ddos' } };
  try {
    return renderToStaticMarkup(createElement(BroadcastDeck, { telemetry }));
  } finally {
    delete globalThis.window;
  }
}

function panelText(mitigations, mitigationPrefixCount) {
  return panelMarkup(mitigations, mitigationPrefixCount).replace(/<[^>]*>/g, ' ');
}

test('a lone network keeps the second column empty', () => {
  const html = panelMarkup([{ ...marker, ipv4PrefixCount: 1, largestIpv4PrefixLength: 32, prefixCount: 1 }], 1);
  assert.match(html, /<ol\b[^>]*class="[^"]*grid-cols-2[^"]*">/);
  assert.equal(html.match(/<li\b/g)?.length, 1);
});

test('the DDoS panel gives names a full line and room to wrap in two-row layouts', () => {
  const networks = Array.from({ length: 6 }, (_, i) => ({
    ...marker, asn: 64500 + i, asName: 'Example Regional Internet Services and Communications',
    ipv4PrefixCount: 1, largestIpv4PrefixLength: 32,
  }));
  for (const count of [1, 2, 3, 4]) {
    const html = panelMarkup(networks.slice(0, count), count);
    assert.equal(html.match(/basis-full line-clamp-2/g)?.length, count);
    assert.equal(html.match(/>1 prefix</g)?.length, count);
  }
  const dense = panelMarkup(networks, 6);
  assert.doesNotMatch(dense, /basis-full line-clamp-2/);
  assert.equal(dense.match(/<li\b/g)?.length, 6);
});

test('network bars share a prefix-count scale across families and pages', () => {
  const html = panelMarkup([
    ...[24, 25, 26, 32].map((length, i) => ({
      ...marker, asn: 10 + i, prefixCount: i === 3 ? 10 : 2,
      ipv4PrefixCount: i === 3 ? 10 : 2, largestIpv4PrefixLength: length,
    })),
    { ...marker, asn: 20, prefixCount: 5, ipv6PrefixCount: 5, largestIpv6PrefixLength: 48 },
  ], 21);
  const bars = [...html.matchAll(/<li\b.*?width:([\d.]+)%;.*?<\/li>/g)];
  assert.deepEqual(bars.map((bar) => Number(bar[1])), [20, 20, 20, 50]);
  assert.doesNotMatch(html, /AS13|Largest block/);
  assert.match(html, />1\/2</);
});

test('the DDoS panel ranks each family by widest block, then count, and uses distinct totals', () => {
  const text = panelText([
    { ...marker, asn: 1, prefixCount: 6, ipv4PrefixCount: 5, largestIpv4PrefixLength: 32, ipv6PrefixCount: 1, largestIpv6PrefixLength: 48 },
    { ...marker, asn: 2, prefixCount: 1, ipv4PrefixCount: 1, largestIpv4PrefixLength: 24 },
    { ...marker, asn: 3, prefixCount: 3, ipv4PrefixCount: 2, largestIpv4PrefixLength: 32, ipv6PrefixCount: 1, largestIpv6PrefixLength: 128 },
  ], 9);
  assert.match(text, /DDoS Mitigation\s+3 ASNs · 9 prefixes · last 75 s\s+To block a DDoS flood/);
  assert.doesNotMatch(text, /A request alone cannot confirm an attack/);
  assert.doesNotMatch(text, /IPv[46]\s+\/\d+/);
  assert.match(text, /AS2\s+1 prefix.*AS1\s+5 prefixes.*AS3\s+2 prefixes.*AS1\s+1 prefix.*AS3\s+1 prefix/);
  assert.match(text, /blackhole tags in BGP/);
  assert.match(panelText([], 0), /0 ASNs · 0 prefixes/);
  const stale = panelText([marker, { ...marker, asn: 4, expiresAt: 1n }], 5);
  assert.match(stale, /1 ASN · last 75 s/);
  assert.doesNotMatch(stale, /AS4|5 prefixes/);
});

test('full view labels every active ASN even at the same location and above the old cap', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ ...marker, asn: 1000 + i, prefixCount: 1 }));
  items.push({ ...marker, asn: 2000, geoExpiresAt: 1n }, { ...marker, asn: 3000, expiresAt: 1n });
  const html = renderToStaticMarkup(createElement(MitigationMarkers, {
    ...view, items, showAll: true,
  }));
  assert.equal(html.match(/role="img"/g)?.length, 101);
  assert.equal(html.match(/>DDoS Mitigation · 1 prefix</g)?.length, 100);
  assert.match(html, />AS2000 · Example</);
  assert.match(html, />No location · 3 prefixes</);
  assert.doesNotMatch(html, /AS3000/);
  const positions = [...html.matchAll(/role="img"[^>]+style="left:([^;]+);top:([^;]+)/g)];
  assert.equal(new Set(positions.map((m) => m[1] + ',' + m[2])).size, 101);
});
