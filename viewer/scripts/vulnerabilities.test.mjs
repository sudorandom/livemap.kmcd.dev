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

function renderCatalog(catalog, pinned = true) {
  const telemetry = createInitialTelemetry('', false);
  telemetry.vulnerabilityCatalog = catalog;
  const snapshot = mapSummaryResponse(create(GetSummaryResponseSchema), telemetry, Date.now());
  globalThis.window = { location: { search: pinned ? '?slide=vulnerabilities' : '' } };
  try {
    return renderToStaticMarkup(createElement(BroadcastDeck, { telemetry: snapshot }));
  } finally {
    delete globalThis.window;
  }
}

const entry = (daysAgo, id) => ({
  cveId: id,
  name: 'Example Gateway Access Control Vulnerability',
  dateAdded: new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10),
});

test('the deck shows only the last 7 days even if a cached response spans UTC midnight', () => {
  const html = renderCatalog({
    updatedAt: 123n, refreshFailed: true,
    vulnerabilities: [entry(0, 'CVE-A'), entry(1, 'CVE-B'), entry(6, 'CVE-E'), entry(7, 'CVE-C'), entry(-1, 'CVE-D')],
  });
  assert.match(html, /Cached/);
  assert.match(html, /CVE-A.*Today.*CVE-B.*Yesterday.*CVE-E.*6d ago/);
  assert.doesNotMatch(html, /CVE-C|CVE-D/);
});

test('a pinned deck distinguishes loading, failed refresh and an empty 7-day window', () => {
  assert.match(renderCatalog(null), /Checking the CISA catalog/);
  const empty = { updatedAt: 123n, vulnerabilities: [] };
  assert.match(renderCatalog({ ...empty, refreshFailed: true }), /CISA catalog unavailable/);
  assert.match(renderCatalog(empty), /No additions in the last 7 days/);
  assert.doesNotMatch(renderCatalog(empty, false), /Exploited CVEs/);
});

test('up to six entries appear, ordered by CVSS, then date, with unknown scores last', () => {
  const html = renderCatalog({
    updatedAt: 123n,
    vulnerabilities: [
      { ...entry(1, 'CVE-A'), cvssScore: 9.7 },
      entry(0, 'CVE-B'),
      { ...entry(0, 'CVE-C'), cvssScore: 0 },
      { ...entry(1, 'CVE-D'), cvssScore: 10 },
      { ...entry(0, 'CVE-E'), cvssScore: 9.7 },
      { ...entry(0, 'CVE-F'), cvssScore: 8.8 },
      { ...entry(0, 'CVE-G'), cvssScore: 7.4 },
    ],
  });
  assert.doesNotMatch(html, /\d+ today · \d+ yesterday/);
  assert.equal(html.match(/<li\b/g)?.length, 6);
  assert.match(html, /CVE-D.*CVSS 10\.0.*CVE-E.*CVSS 9\.7.*CVE-A.*CVSS 9\.7.*CVE-F.*CVSS 8\.8.*CVE-G.*CVSS 7\.4.*CVE-C.*CVSS 0\.0/);
  assert.doesNotMatch(html, /CVE-B/);
});

test('the summary stacks scores by week, formats prior years with apostrophe, and drops the global Events rail', () => {
  const weekly = Array.from({ length: 53 }, (_, i) => ({
    weekStart: new Date(Date.UTC(2025, 11, 15 + i * 7)).toISOString().slice(0, 10),
    critical: i === 0 ? 2 : 0,
    high: i === 0 ? 3 : 0,
    belowSeven: i === 52 ? 1 : 0,
    unscored: 0,
  }));
  const catalog = { weekly, updatedAt: 123n, vulnerabilities: [{ ...entry(1, 'CVE-A'), cvssScore: 5.3 }] };
  const html = renderCatalog(catalog);
  assert.match(html, /Exploited CVEs.*Weekly CISA additions.*6 in 12 months.*CVE-A/);
  assert.doesNotMatch(html, /CF Radar/);
  assert.match(html, /Dec &#x27;25|Dec '25/);
  assert.doesNotMatch(html, /Dec 26/);
  assert.doesNotMatch(html, /\d+ today · \d+ yesterday/);
  assert.equal(html.match(/<title>[^<]+ additions<\/title>/g)?.length, 53);
  const stack = html.match(/<title>[^<]+ · 5 additions<\/title>(.*?)<\/g>/)[1];
  const segments = [...stack.matchAll(/<rect [^>]*y="([^"]+)"[^>]*height="([^"]+)"/g)];
  assert.equal(segments.length, 2);
  assert.equal(Number(segments[0][1]) + Number(segments[0][2]), Number(segments[1][1]));
  assert.doesNotMatch(html, /9–10|7–8.9|Unscored/);
  weekly[0].unscored = 2;
  const partial = renderCatalog(catalog);
  assert.match(partial, /8 in 12 months/);
  assert.doesNotMatch(partial, /9–10|7–8.9|Unscored/);
  assert.match(partial, /7 additions<\/title><rect[^>]*><\/rect><rect[^>]*><\/rect><rect/);
  assert.doesNotMatch(partial, /NaN|Infinity/);
});
