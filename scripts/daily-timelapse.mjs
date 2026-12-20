#!/usr/bin/env node
/**
 * Render a 24-hour BGP heatmap timelapse video from the viewer + collector
 * and optionally upload it to YouTube via the YouTube Data API v3.
 *
 * Usage:
 *   node scripts/daily-timelapse.mjs --endpoint http://127.0.0.1:50051 --hours 24 --out /tmp/daily
 *   node scripts/daily-timelapse.mjs --endpoint http://127.0.0.1:50051 --upload --dry-run
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    endpoint: 'http://127.0.0.1:50051',
    hours: 24,
    frames: 24,
    fps: 24,
    durationSec: 45,
    outDir: path.join(ROOT, 'snapshots', 'daily'),
    musicDir: path.join(ROOT, 'music', 'out'),
    upload: false,
    dryRun: false,
    privacy: 'public',
    title: '',
    description: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--endpoint') opts.endpoint = argv[++i];
    else if (a === '--hours') opts.hours = Number(argv[++i]) || 24;
    else if (a === '--frames') opts.frames = Number(argv[++i]) || 24;
    else if (a === '--fps') opts.fps = Number(argv[++i]) || 24;
    else if (a === '--duration') opts.durationSec = Number(argv[++i]) || 45;
    else if (a === '--out') opts.outDir = path.resolve(argv[++i]);
    else if (a === '--music-dir') opts.musicDir = path.resolve(argv[++i]);
    else if (a === '--upload') opts.upload = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--privacy') opts.privacy = argv[++i] || 'public';
    else if (a === '--title') opts.title = argv[++i] || '';
    else if (a === '--description') opts.description = argv[++i] || '';
  }
  return opts;
}

function runCmd(cmd, args, cwd = ROOT) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with status ${code}`));
    });
  });
}

function pickMusicTrack(musicDir) {
  if (!fs.existsSync(musicDir)) return null;
  const mp3s = fs.readdirSync(musicDir).filter((f) => f.endsWith('.mp3')).sort();
  if (!mp3s.length) return null;
  const dayOfYear = Math.floor(Date.now() / 86_400_000);
  return path.join(musicDir, mp3s[dayOfYear % mp3s.length]);
}

async function getYoutubeAccessToken() {
  if (process.env.YOUTUBE_ACCESS_TOKEN) {
    return process.env.YOUTUBE_ACCESS_TOKEN;
  }
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  const refreshToken = process.env.YOUTUBE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Set YOUTUBE_ACCESS_TOKEN or (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) to upload.',
    );
  }
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!resp.ok) {
    throw new Error(`YouTube OAuth refresh failed: ${resp.status} ${await resp.text()}`);
  }
  const data = await resp.json();
  return data.access_token;
}

async function uploadToYouTube({ videoPath, title, description, privacy }) {
  const token = await getYoutubeAccessToken();
  const stat = fs.statSync(videoPath);
  const metadata = {
    snippet: {
      title,
      description,
      tags: ['BGP', 'internet map', 'timelapse', 'heatmap', 'networking', 'cybersecurity', 'livemap'],
      categoryId: '28',
    },
    status: {
      privacyStatus: privacy,
      selfDeclaredMadeForKids: false,
    },
  };

  const initResp = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(stat.size),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify(metadata),
    },
  );
  if (!initResp.ok) {
    throw new Error(`YouTube resumable init failed: ${initResp.status} ${await initResp.text()}`);
  }
  const uploadUrl = initResp.headers.get('location');
  if (!uploadUrl) {
    throw new Error('YouTube resumable upload did not return a Location header');
  }

  const videoBytes = fs.readFileSync(videoPath);
  const uploadResp = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Length': String(stat.size),
      'Content-Type': 'video/mp4',
    },
    body: videoBytes,
  });
  if (!uploadResp.ok) {
    throw new Error(`YouTube upload failed: ${uploadResp.status} ${await uploadResp.text()}`);
  }
  const result = await uploadResp.json();
  console.log(`Uploaded to YouTube: https://youtu.be/${result.id}`);
  return result;
}

async function main() {
  const opts = parseArgs(process.argv);
  const dateStr = new Date().toISOString().slice(0, 10);
  const runDir = path.join(opts.outDir, dateStr);
  const framesDir = path.join(runDir, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });

  const windowSec = Math.max(300, Math.round((opts.hours * 3600) / Math.max(1, opts.frames)));
  const outMp4 = path.join(runDir, `livemap-heatmap-${dateStr}.mp4`);
  const title = opts.title || `Global Internet BGP Heatmap Timelapse (${dateStr})`;
  const description =
    opts.description ||
    [
      `24-hour global BGP routing heatmap and outage timelapse for ${dateStr}.`,
      '',
      'Watch live 24/7 in 4K: https://livemap.kmcd.dev/',
      'Interactive submarine cables & IXPs: https://map.kmcd.dev/',
      'Source code: https://github.com/sudorandom/livemap.kmcd.dev',
    ].join('\n');

  console.log(`Daily timelapse target: ${outMp4}`);
  if (opts.dryRun) {
    console.log(JSON.stringify({ date: dateStr, outMp4, title, windowSec, upload: opts.upload }, null, 2));
    return;
  }

  // Capture heatmap snapshot frame(s) via viewer/scripts/snapshot.mjs
  const snapshotScript = path.join(ROOT, 'viewer', 'scripts', 'snapshot.mjs');
  await runCmd('node', [
    snapshotScript,
    '--endpoint',
    opts.endpoint,
    '--window',
    String(opts.hours * 3600),
    '--out',
    framesDir,
  ]);

  const images = fs
    .readdirSync(framesDir)
    .filter((f) => /\.(png|jpe?g)$/i.test(f))
    .sort()
    .map((f) => path.join(framesDir, f));
  if (!images.length) {
    throw new Error(`No snapshot frames generated in ${framesDir}`);
  }

  const audioTrack = pickMusicTrack(opts.musicDir);
  const ffArgs = ['-y'];
  if (images.length === 1) {
    ffArgs.push('-loop', '1', '-t', String(opts.durationSec), '-i', images[0]);
  } else {
    const listFile = path.join(runDir, 'frames.txt');
    const secPerFrame = (opts.durationSec / images.length).toFixed(3);
    const lines = images.flatMap((img) => [`file '${img}'`, `duration ${secPerFrame}`]);
    lines.push(`file '${images[images.length - 1]}'`);
    fs.writeFileSync(listFile, lines.join('\n') + '\n');
    ffArgs.push('-f', 'concat', '-safe', '0', '-i', listFile);
  }

  if (audioTrack) {
    ffArgs.push('-i', audioTrack, '-shortest', '-af', `afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(1, opts.durationSec - 2.5)}:d=2.5`);
  }

  ffArgs.push(
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(opts.fps),
    '-crf',
    '18',
    '-preset',
    'medium',
    '-movflags',
    '+faststart',
  );
  if (audioTrack) {
    ffArgs.push('-c:a', 'aac', '-b:a', '192k');
  }
  ffArgs.push(outMp4);

  await runCmd('ffmpeg', ffArgs);
  console.log(`Rendered daily heatmap video: ${outMp4}`);

  if (opts.upload) {
    await uploadToYouTube({ videoPath: outMp4, title, description, privacy: opts.privacy });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
