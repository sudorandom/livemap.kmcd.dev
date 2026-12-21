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
const { BroadcastDeck } = await vite.ssrLoadModule('/src/components/BroadcastDeck.tsx');
const { VolatilityLabelsOverlay } = await vite.ssrLoadModule('/src/components/VolatilityLabelsOverlay.tsx');
const { createInitialTelemetry, mapSummaryResponse } = await vite.ssrLoadModule('/src/grpc/liveMapClient.ts');
const { GetSummaryResponseSchema } = await vite.ssrLoadModule('/src/gen/livemap/v1/livemap_pb.ts');
const { buildChoroplethPalette } = await vite.ssrLoadModule('/src/engine/choropleth.ts');
const { COUNTRY_TO_ID } = await vite.ssrLoadModule('/src/engine/countryIds.ts');
const { GLOBAL_CAMERA } = await vite.ssrLoadModule('/src/renderer/mollweide.ts');

function render(topVolatileCountries) {
  const response = create(GetSummaryResponseSchema, { topVolatileCountries });
  const telemetry = mapSummaryResponse(response, createInitialTelemetry('', false), Date.now());
  const { volatileCountries } = telemetry;
  const panel = renderToStaticMarkup(createElement(BroadcastDeck, { telemetry }));
  const labels = renderToStaticMarkup(createElement(VolatilityLabelsOverlay, {
    volatileCountries, visible: true, camera: GLOBAL_CAMERA, mapScale: 0.8, aspect: 16 / 9,
  }));
  const palette = buildChoroplethPalette('volatility', [], volatileCountries);
  const color = (code) => palette.slice(COUNTRY_TO_ID[code] * 4, COUNTRY_TO_ID[code] * 4 + 4);
  return { panel, labels, color };
}

const quiet = { countryCode: 'DK', totalCount: 1000, eventCount: 0, percentage: 0 };

test('the automatic rotation distinguishes calm measurements from missing data', () => {
  assert.doesNotMatch(render([]).panel, /Regional Volatility/);
  const { panel, labels, color } = render([quiet]);
  assert.match(panel, /Regional Volatility/);
  assert.match(panel, /0 of 1/);
  assert.equal(labels, '');
  assert.notDeepEqual(color('DK'), color('FR'));
});

test('volatility map colors and leaderboard share the same minimum sample floor and rank by percentage', () => {
  const { panel, labels, color } = render([
    { countryCode: 'US', totalCount: 20, eventCount: 5, percentage: 25 },
    { countryCode: 'DE', totalCount: 1000, eventCount: 5, percentage: 0.5 },
    { countryCode: 'FR', totalCount: 1000, eventCount: 1, percentage: 0.1 },
    quiet,
  ]);
  assert.match(panel, /Regional Volatility/);
  assert.match(panel, /United States.*Germany/);
  assert.match(labels, /United States/i);
  assert.match(labels, /Germany/i);
  assert.doesNotMatch(panel + labels, /France|Denmark/i);
  assert.deepEqual(color('FR'), color('DK'));
  assert.notDeepEqual(color('US'), color('DE'));
});

test('volatility uses green, orange and red while leaving missing measurements neutral', () => {
  const { color } = render([
    { ...quiet, countryCode: 'US', percentage: 6, eventCount: 60 },
    { ...quiet, countryCode: 'FR', percentage: 2, eventCount: 20 },
    quiet,
  ]);
  const [r, g, b] = color('DK');
  assert.ok(g > r && g > b);
  const [orangeR, orangeG, orangeB] = color('FR');
  assert.ok(orangeR > orangeG && orangeG > 100 && orangeG > orangeB);
  const [redR, redG, redB] = color('US');
  assert.ok(redR > 230 && redG < 60 && redB < 60);
  assert.notDeepEqual(color('DE'), color('DK'));
});
