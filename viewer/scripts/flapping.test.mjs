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
const { FlappingMarkers } = await vite.ssrLoadModule('/src/components/FlappingMarkers.tsx');
const { BroadcastDeck } = await vite.ssrLoadModule('/src/components/BroadcastDeck.tsx');
const { createInitialTelemetry, mapSummaryResponse } = await vite.ssrLoadModule('/src/grpc/liveMapClient.ts');
const { GetSummaryResponseSchema } = await vite.ssrLoadModule('/src/gen/livemap/v1/livemap_pb.ts');

function panelText(summary) {
  const response = create(GetSummaryResponseSchema, summary);
  const telemetry = mapSummaryResponse(response, createInitialTelemetry('', false), Date.now());
  globalThis.window = { location: { search: '?slide=flappiest' } };
  try {
    return renderToStaticMarkup(createElement(BroadcastDeck, { telemetry })).replace(/<[^>]*>/g, '');
  } finally {
    delete globalThis.window;
  }
}

const thresholds = { flappingMinCount: 5, flappingHalfHourMinCount: 30 };

test('the panel explains both rolling minimums and uses the full qualifying count', () => {
  const flappiestNetworkStats = [{ asn: 100, eventRate: 5 / 300, flapCount: 30 }];
  const panel = panelText({ ...thresholds, flappiestNetworkStats, flappingNetworkCount: 1234 });
  assert.match(panel, /1,234 networks qualify/);
  assert.match(panel, /At least 30 confirmed flaps in 30 minutes, including 5 or more in the last 5 minutes/);
  assert.match(panel, /AS100/);
  const empty = panelText({ ...thresholds, flappingNetworkCount: 0 });
  assert.match(empty, /No networks currently meet both thresholds/);
});

test('older collectors can only prove both minimums with the recent count', () => {
  for (const flappingMinCount of [0, 5]) {
    const summary = { flappingMinCount, flappingHalfHourMinCount: 0, flappingNetworkCount: 50,
      flappingCountries: [country], flappiestNetworkStats: [
        { asn: 100, eventRate: 30 / 300, flapCount: 30 },
        { asn: 200, eventRate: 5 / 300, flapCount: 9999 },
        { asn: 300, eventRate: 1 / 300, flapCount: 500 },
      ] };
    const panel = panelText(summary);
    assert.match(panel, /AS100/);
    assert.doesNotMatch(panel, /AS200|AS300|50 networks/);
    assert.equal(mapMarkup(summary), '');
  }
});

function mapMarkup(summary) {
  const response = create(GetSummaryResponseSchema, { ...thresholds, ...summary });
  const telemetry = mapSummaryResponse(response, createInitialTelemetry('', false), Date.now());
  return renderToStaticMarkup(createElement(FlappingMarkers, {
    countries: telemetry.flappingCountries, camera: { cx: 0, cy: 0, zoom: 1 }, mapScale: 0.8, aspect: 16 / 9,
  }));
}

const country = {
  countryCode: 'DK', networkCount: 6, flapCount: 1234,
  topNetworks: ['Metro Transit', 'Fiber', 'Transit', 'Edge', 'Telecom'].map((networkName, i) => ({
    asn: 64496 + i, networkName, flapCount: [1000, 100, 70, 53, 10][i],
  })),
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 300),
};

test('the map includes qualifying networks beyond the top three', () => {
  const html = mapMarkup({ flappingCountries: [country], flappingNetworkCount: 6 });
  assert.match(html, /Denmark, Flapping networks, 6 networks, 1,234 flaps in 5 min, AS64496 Metro Transit 1,000 flaps/);
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /\+3 more ASNs AS64496 Metro Transit 1,000/);
  assert.match(text, /AS64498 Transit 70/);
  assert.doesNotMatch(html, /AS64499|AS64500/);
  const leader = html.match(/<polyline points="([^"]+)" stroke="#ffb454"/);
  assert.equal(leader[1].split(' ').length, 4);
  assert.doesNotMatch(html, /DDoS|NaN/);
});

test('one unknown network gets a card without an invented pin or connector', () => {
  const html = mapMarkup({ flappingCountries: [{
    ...country, countryCode: '', networkCount: 1, flapCount: 5,
    topNetworks: [{ asn: 64496, networkName: 'AS64496', flapCount: 5 }],
  }] });
  assert.match(html, /Unknown country, Flapping networks, 1 network, 5 flaps in 5 min, AS64496/);
  assert.doesNotMatch(html, /polyline|circle|AS64496, AS64496|NaN/);
});

test('expired or empty countries and leaderboard-only collectors leave the map clear', () => {
  assert.equal(mapMarkup({ flappiestNetworkStats: [{ asn: 64496 }], flappingNetworkCount: 1 }), '');
  assert.equal(mapMarkup({ flappingCountries: [{ ...country, expiresAt: 1n }, { ...country, networkCount: 0 }] }), '');
});

test('more than eight countries use compact three-network cards and the side slots', () => {
  const codes = ['CA', 'US', 'BR', 'DE', 'DK', 'JP', 'AU', 'ZA', 'VN', 'CN', 'AR', 'IN'];
  const html = mapMarkup({ flappingCountries: codes.map(countryCode => ({ ...country, countryCode })) });
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.equal(html.match(/role="img"/g)?.length, codes.length);
  assert.equal(text.match(/\+3 more ASNs/g)?.length, codes.length);
  assert.equal(text.match(/AS64498 Transit 70/g)?.length, codes.length);
  assert.doesNotMatch(text, /AS64499|AS64500/);
});

test('the three leaders share labeled columns with exact five-minute and daily counts', () => {
  const panel = panelText({ flappiestNetworkStats: [100, 200, 300, 400].map(asn => ({
    asn, eventRate: 14.6, flapCount: 18420, prefix: '192.0.2.0/24',
  })) });
  assert.match(panel, /NetworkFlaps · 5 minFlaps · 24 hFlapping for/);
  assert.match(panel, /AS100192\.0\.2\.0\/244,38018,420/);
  assert.match(panel, /AS300/);
  assert.doesNotMatch(panel, /AS400|Ranked #1 for|K\/5m/);
});
