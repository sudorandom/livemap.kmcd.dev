import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from '@bufbuild/protobuf';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { AlertSchema, AlertType } = await vite.ssrLoadModule('/src/gen/livemap/v1/livemap_pb.ts');
const { CloudflareOutageOverlay, activeAlertCountries } = await vite.ssrLoadModule('/src/components/CloudflareOutageOverlay.tsx');
const { COUNTRY_CENTROIDS, geoToViewportPercent } = await vite.ssrLoadModule('/src/engine/countryCentroids.ts');
const { mergeAnomaly, alertToAnomaly } = await vite.ssrLoadModule('/src/grpc/liveMapClient.ts');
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

const view = { camera: { cx: 0, cy: 0, zoom: 1 }, mapScale: 0.8, aspect: 16 / 9 };

function renderAlerts(anomalies, outages = [], fullFrame = false) {
  return renderToStaticMarkup(createElement(CloudflareOutageOverlay, {
    ...view, fullFrame, outages, anomalies, outskirtCards: true, showAllAlerts: true,
  }));
}
const outage = {
  ongoing: true, id: 'cf', scope: 'Network disruption', description: '', locations: [], asns: [],
  asName: 'Metro Transit', outageCause: 'CABLE_CUT', outageType: 'REGIONAL',
};
const anomaly = (fields) => alertToAnomaly(create(AlertSchema, {
  eventsCount: 2, timestamp: 100n, classification: 2, ...fields,
}));

test('country alerts use the centroid for both BGP and Cloudflare when coordinates are absent', () => {
  const bgp = anomaly({ alertType: AlertType.BY_COUNTRY, country: 'DK' });
  const point = geoToViewportPercent(...COUNTRY_CENTROIDS.DK, view.camera, view.mapScale, view.aspect);
  for (const html of [renderAlerts([bgp]), renderAlerts([], [{ ...outage, locations: ['DK'] }])]) {
    assert.match(html, /Denmark/);
    assert.ok(html.includes(`<polyline points="${point.xPct},${point.yPct} `));
  }
});

test('country-wide alerts connect to the highlighted country even with an enriched city point', () => {
  const location = { lat: 50, lon: 10, city: 'Other city', country: 'DE' };
  const bgp = anomaly({ alertType: AlertType.BY_COUNTRY, country: 'DK', location });
  const national = { ...outage, ...location, outageType: 'NATIONWIDE', locations: ['dk'] };
  assert.deepEqual([...activeAlertCountries([national], [bgp])], ['DK']);
  const { xPct, yPct } = geoToViewportPercent(...COUNTRY_CENTROIDS.DK, view.camera, view.mapScale, view.aspect);
  for (const html of [renderAlerts([bgp]), renderAlerts([], [national])]) {
    assert.match(html, /Denmark/);
    assert.ok(html.includes(`<polyline points="${xPct},${yPct} `));
  }
});

test('only active country-wide incidents highlight polygons', () => {
  const national = { ...outage, outageType: 'NATIONWIDE', locations: ['SD'] };
  const traffic = { ...outage, outageType: 'LOCATION', scope: 'Ukraine', locations: ['UA'] };
  const bgp = anomaly({ alertType: AlertType.BY_COUNTRY, country: 'BR' });
  assert.deepEqual([...activeAlertCountries([national, traffic], [bgp])], ['SD', 'UA', 'BR']);
  assert.deepEqual([...activeAlertCountries([
    { ...national, ongoing: false }, { ...national, locations: ['DE','US'] },
    { ...traffic, locations: ['UA-30'] }, { ...traffic, scope: 'Kyiv' },
    { ...traffic, asns: [64500] }, { ...outage, locations: ['YE'] }, outage,
  ], [{ ...bgp, resolved: true }, { ...bgp, alertType: AlertType.BY_ASN }])], []);
});

test('unlocated and multi-country alerts stay visible without invented pins or lines', () => {
  const bgp = anomaly({ alertType: AlertType.BY_ASN, asn: 64496, location: { lat: 0, lon: 0 } });
  for (const fullFrame of [false, true]) {
    const html = renderAlerts([bgp], [outage, { ...outage, id: 'wide', asName: 'Wide', locations: ['DE','US'] }], fullFrame);
    assert.match(html, /AS64496/);
    assert.match(html, /Metro Transit/);
    assert.match(html, /Wide/);
    assert.doesNotMatch(html, /polyline|animate-ping|NaN|h-\[0\.48rem\]/);
  }
});

test('a seventh unlocated alert can use a free edge when the horizontal rows are full', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({
    ...alert, id: String(i), shortLabel: 'Located ' + i, typeLabel: 'Outage', lat: 20 + i, impactLine: '50K IPv4',
  }));
  const html = renderAlerts([...items, { id: 'extra', shortLabel: 'Unlocated', typeLabel: 'Outage', impactLine: '2 Events' }]);
  assert.match(html, /Unlocated/);
  assert.equal(html.match(/<polyline /g)?.length, 12);
});
