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
