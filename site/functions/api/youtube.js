const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const YOUTUBE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie:
    'SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+917',
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\u00a0/g, ' ');
}

function cleanText(str) {
  return decodeHtmlEntities(String(str || '')).replace(/\s+/g, ' ').trim();
}

export function parseLiveHtml(html) {
  if (!html) return { live: false, video: null };

  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] || '';
  const watchMatch = canonical.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  const isLiveNow = /"isLiveNow"\s*:\s*true/.test(html);
  const isLive = isLiveNow || (Boolean(watchMatch) && /"isLive"\s*:\s*true/.test(html));

  if (!isLive || !watchMatch) {
    return { live: false, video: null };
  }

  const id = watchMatch[1];
  const rawTitle =
    html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ||
    html.match(/<meta name="title" content="([^"]+)"/)?.[1] ||
    'Live Global BGP Map';

  return {
    live: true,
    video: {
      id,
      title: cleanText(rawTitle),
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
    },
  };
}

async function fetchTextWithTimeout(url, timeoutMs = 8000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: YOUTUBE_HEADERS,
      redirect: 'follow',
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchYouTubeChannelState() {
  const liveHtml = await fetchTextWithTimeout(`${CHANNEL_URL}/live`);
  const blockedOrFailed =
    !liveHtml ||
    liveHtml.includes('consent.youtube.com') ||
    liveHtml.includes('action="https://consent.google.com');
  const liveInfo = blockedOrFailed ? { live: false, video: null } : parseLiveHtml(liveHtml);

  return {
    channelId: CHANNEL_ID,
    channelUrl: CHANNEL_URL,
    live: liveInfo.live,
    liveVideo: liveInfo.video,
    ...(blockedOrFailed ? { transientError: true } : {}),
    checkedAt: new Date().toISOString(),
  };
}

export async function onRequestGet(context) {
  const cacheUrl = new URL(context.request.url);
  cacheUrl.search = '';
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  const cache = typeof caches !== 'undefined' ? caches.default : null;

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const payload = await fetchYouTubeChannelState();
  const isLive = Boolean(payload.live && payload.liveVideo?.id);
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Only cache positive live responses; never pin a transient offline/consent hiccup
      // into a Cloudflare PoP or mobile browser cache.
      'Cache-Control': isLive
        ? 'public, max-age=30, s-maxage=60, stale-while-revalidate=120'
        : 'no-store',
    },
  });

  if (isLive && cache && typeof context.waitUntil === 'function') {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
