#!/usr/bin/env node
/**
 * One-shot headless snapshot capture for livemap.kmcd.dev timelapse frames.
 *
 * Serves viewer/dist on an ephemeral localhost port (unless --viewer-url is set),
 * opens ?mode=snapshot in headless Chrome via CDP, waits for window.__SNAPSHOT_READY__,
 * writes a crisp PNG (or JPEG), and exits cleanly.
 *
 * Examples:
 *   node viewer/scripts/snapshot.mjs --out snapshots/
 *   node viewer/scripts/snapshot.mjs --endpoint http://127.0.0.1:50051 --window 300 --width 3840 --height 2160 --out snapshots/
 *   node viewer/scripts/snapshot.mjs --demo --width 1920 --height 1080 --out /tmp/preview.png
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function parseArgs(argv) {
  const opts = {
    endpoint: 'http://127.0.0.1:50051',
    viewerUrl: null,
    windowSeconds: 300,
    width: 3840,
    height: 2160,
    out: 'snapshots',
    format: 'png',
    quality: 92,
    demo: false,
    solar: true,
    cities: true,
    time: null,
    timeoutMs: 25_000,
    chrome: process.env.CHROME_PATH || null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--endpoint') opts.endpoint = next();
    else if (arg === '--viewer-url') opts.viewerUrl = next();
    else if (arg === '--window') opts.windowSeconds = Number.parseInt(next(), 10) || 300;
    else if (arg === '--width') opts.width = Number.parseInt(next(), 10) || 3840;
    else if (arg === '--height') opts.height = Number.parseInt(next(), 10) || 2160;
    else if (arg === '--out' || arg === '-o') opts.out = next();
    else if (arg === '--format') opts.format = next() === 'jpeg' ? 'jpeg' : 'png';
    else if (arg === '--quality') opts.quality = Number.parseInt(next(), 10) || 92;
    else if (arg === '--demo') opts.demo = true;
    else if (arg === '--no-solar') opts.solar = false;
    else if (arg === '--no-cities') opts.cities = false;
    else if (arg === '--time') opts.time = next();
    else if (arg === '--timeout') opts.timeoutMs = Number.parseInt(next(), 10) || 25_000;
    else if (arg === '--chrome') opts.chrome = next();
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node viewer/scripts/snapshot.mjs [options]

Options:
  --endpoint <url>    Collector ConnectRPC URL (default: http://127.0.0.1:50051)
  --viewer-url <url>  Existing viewer URL (default: serves viewer/dist automatically)
  --window <secs>     Aggregate window in seconds, 10..300 (default: 300)
  --width <px>        Snapshot width (default: 3840)
  --height <px>       Snapshot height (default: 2160)
  --out <path>        Output file (.png/.jpg) or directory (default: snapshots)
  --format <fmt>      png or jpeg (default: png)
  --quality <1-100>   JPEG quality when --format jpeg (default: 92)
  --demo              Use deterministic demo aggregate data
  --no-solar          Disable day/night solar shading
  --no-cities         Disable night-side city IP lights
  --time <iso>        Override solar timestamp (ISO-8601)
  --timeout <ms>      Max wait for snapshot readiness (default: 25000)
  --chrome <path>     Path to Chrome/Chromium executable`);
      process.exit(0);
    }
  }
  return opts;
}

function findChrome(override) {
  const candidates = [
    override,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    'Could not find Chrome/Chromium. Set CHROME_PATH or pass --chrome /path/to/chrome.',
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function startStaticServer(rootDir) {
  if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
    throw new Error(`viewer/dist not found at ${rootDir}. Run "just viewer-build" first.`);
  }
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(reqUrl.pathname);
      if (rel === '/') rel = '/index.html';
      const filePath = path.resolve(rootDir, '.' + rel);
      if (!filePath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function resolveOutputPath(outArg, format, timestampSec) {
  const ext = format === 'jpeg' ? '.jpg' : '.png';
  const looksLikeFile = /\.(png|jpe?g)$/i.test(outArg);
  if (looksLikeFile) {
    fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
    return path.resolve(outArg);
  }
  const dir = path.resolve(outArg);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date(timestampSec * 1000).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return path.join(dir, `livemap-${stamp}Z${ext}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromePath = findChrome(opts.chrome);

  let staticSrv = null;
  let baseUrl = opts.viewerUrl;
  if (!baseUrl) {
    staticSrv = await startStaticServer(DIST_DIR);
    baseUrl = staticSrv.url;
  }

  const cdpPort = await getFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'livemap-snap-'));

  const target = new URL(baseUrl);
  target.searchParams.set('mode', 'snapshot');
  target.searchParams.set('endpoint', opts.endpoint);
  target.searchParams.set('window', String(opts.windowSeconds));
  if (opts.demo) target.searchParams.set('demo', '1');
  if (!opts.solar) target.searchParams.set('solar', '0');
  if (!opts.cities) target.searchParams.set('cities', '0');
  if (opts.time) target.searchParams.set('time', opts.time);

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let ws = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
        const pages = await res.json();
        const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // Chrome still booting
      }
      await sleep(150);
    }
    if (!wsUrl) throw new Error('Timed out waiting for headless Chrome DevTools Protocol');

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, (msg) => {
          if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
          else resolve(msg.result);
        });
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: opts.width,
      height: opts.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.navigate', { url: target.toString() });

    const deadline = Date.now() + opts.timeoutMs;
    let readyInfo = null;
    while (Date.now() < deadline) {
      const evalRes = await send('Runtime.evaluate', {
        expression: 'window.__SNAPSHOT_READY__ ? JSON.stringify(window.__SNAPSHOT_READY__) : null',
        returnByValue: true,
      });
      const val = evalRes?.result?.value;
      if (typeof val === 'string') {
        readyInfo = JSON.parse(val);
        break;
      }
      await sleep(150);
    }
    if (!readyInfo) {
      throw new Error(`Timed out after ${opts.timeoutMs}ms waiting for snapshot readiness`);
    }
    if (!readyInfo.ok) {
      throw new Error(`Snapshot failed inside viewer: ${readyInfo.error || 'unknown error'}`);
    }

    const shotParams =
      opts.format === 'jpeg'
        ? { format: 'jpeg', quality: opts.quality }
        : { format: 'png' };
    const shot = await send('Page.captureScreenshot', shotParams);
    const outPath = resolveOutputPath(opts.out, opts.format, readyInfo.timestampSec);
    fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
    console.log(
      `Saved ${opts.width}x${opts.height} snapshot (${readyInfo.windowSeconds}s window, ${readyInfo.eventCount} aggregate cells, ${readyInfo.alertCount} alerts) -> ${outPath}`,
    );
  } finally {
    try {
      ws?.close();
    } catch {}
    chrome.kill('SIGTERM');
    staticSrv?.server.close();
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
