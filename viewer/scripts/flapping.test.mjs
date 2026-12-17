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

test('the panel uses the full count and leaves it out for older collectors', () => {
  const flappiestNetworkStats = [{ asn: 100 }, { asn: 200 }, { asn: 300 }];
  const panel = panelText({ flappiestNetworkStats, flappingNetworkCount: 1234 });
  assert.match(panel, /1,234 networks flapped in the last 5 min/);
  assert.match(panel, /AS100/);
  assert.doesNotMatch(panelText({ flappiestNetworkStats }), /flapped in the last 5 min/);
});

test('the panel reports activity below the ranking minimum and a confirmed zero', () => {
  const panel = panelText({ flappingNetworkCount: 1 });
  assert.match(panel, /1 network flapped in the last 5 min/);
  assert.match(panel, /five confirmed flaps in 24 hours/);
  assert.match(panelText({ flappingNetworkCount: 0 }), /0 networks flapped in the last 5 min/);
});
