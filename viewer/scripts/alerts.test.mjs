import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { mergeAnomaly } = await vite.ssrLoadModule('/src/grpc/liveMapClient.ts');
const now = 1_000_000;
const alert = { id: 'as100', asn: 100, lat: 50, lon: 10, timestampMs: now, classification: 2, alertType: 2 };

test('late warm-up and expired copies cannot replace a live warning', () => {
  for (const age of [0, 60_000, 180_000, 600_000]) {
    const result = mergeAnomaly([alert], { ...alert, timestampMs: now - age }, now);
    assert.deepEqual(result, { list: [alert], isNew: false });
  }
});

test('nearby distinct targets survive, and only the matching target refreshes', () => {
  const other = { ...alert, id: 'as200', asn: 200 };
  const both = mergeAnomaly([alert], other, now);
  assert.equal(both.isNew, true);
  assert.equal(both.list.length, 2);
  const refresh = { ...alert, timestampMs: now + 1000 };
  const updated = mergeAnomaly(both.list, refresh, now + 1000);
  assert.deepEqual(updated, { list: [refresh, other], isNew: false });
  const expired = mergeAnomaly(updated.list, other, now + 180_000);
  assert.deepEqual(expired.list, [refresh]);
});
