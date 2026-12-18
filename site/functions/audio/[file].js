const ALLOWED_TRACKS = new Set([
  'Autonomous_System_Zero.mp3',
  'Blackout_Cascade_Suite.mp3',
  'Convergence_Wave.mp3',
  'Midnight_Backbone_Suite.mp3',
  'Packet_Loss_at_3AM.mp3',
  'Route_Hijack_Protocol.mp3',
  'Silent_Exfiltration.mp3',
  'Solar_Terminator_LoFi.mp3',
  'Submarine_Fiber_Pulse.mp3',
  'Zero_Day_Intrusion.mp3',
]);

function resolveFilename(params) {
  const raw = Array.isArray(params?.file) ? params.file.join('/') : String(params?.file || '');
  if (!ALLOWED_TRACKS.has(raw)) return null;
  return raw;
}

function parseSingleByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { invalid: true };

  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return { invalid: true };

  let start;
  let end;
  if (!startRaw) {
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startRaw, 10);
    end = endRaw ? Number.parseInt(endRaw, 10) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true };
  }

  end = Math.min(end, totalSize - 1);
  return { offset: start, length: end - start + 1, start, end };
}

function buildAudioHeaders(object, filename, isDownload) {
  const headers = new Headers();
  headers.set('Content-Type', object.httpMetadata?.contentType || 'audio/mpeg');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  if (object.httpEtag) {
    headers.set('ETag', object.httpEtag);
  }
  if (isDownload) {
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
  }
  return headers;
}

async function handleAudioRequest(context, isHead) {
  const filename = resolveFilename(context.params);
  if (!filename) {
    return new Response('Track not found', { status: 404 });
  }

  const bucket = context.env?.SOUNDTRACKS;
  if (!bucket) {
    return new Response('Soundtracks R2 bucket binding (SOUNDTRACKS) is not configured.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const url = new URL(context.request.url);
  const isDownload = url.searchParams.get('download') === '1';

  if (isHead) {
    const headObj = await bucket.head(filename);
    if (!headObj) {
      return new Response(null, { status: 404 });
    }
    const headers = buildAudioHeaders(headObj, filename, isDownload);
    headers.set('Content-Length', String(headObj.size));
    return new Response(null, { status: 200, headers });
  }

  const rangeHeader = context.request.headers.get('Range');
  if (rangeHeader) {
    const headObj = await bucket.head(filename);
    if (!headObj) {
      return new Response('Track not found', { status: 404 });
    }
    const parsed = parseSingleByteRange(rangeHeader, headObj.size);
    if (parsed?.invalid) {
      return new Response('Requested range not satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${headObj.size}` },
      });
    }
    if (parsed) {
      const rangedObj = await bucket.get(filename, {
        range: { offset: parsed.offset, length: parsed.length },
      });
      if (!rangedObj) {
        return new Response('Track not found', { status: 404 });
      }
      const headers = buildAudioHeaders(rangedObj, filename, isDownload);
      headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${headObj.size}`);
      headers.set('Content-Length', String(parsed.length));
      return new Response(rangedObj.body, { status: 206, headers });
    }
  }

  const object = await bucket.get(filename);
  if (!object) {
    return new Response('Track not found', { status: 404 });
  }

  const headers = buildAudioHeaders(object, filename, isDownload);
  headers.set('Content-Length', String(object.size));
  return new Response(object.body, { status: 200, headers });
}

export async function onRequestGet(context) {
  return handleAudioRequest(context, false);
}

export async function onRequestHead(context) {
  return handleAudioRequest(context, true);
}
