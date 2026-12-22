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

function decodeJsonString(raw) {
  if (!raw) return '';
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw.replace(/\\u0026/g, '&');
  }
}

function isBlockedHtml(html) {
  if (!html) return true;
  return (
    html.includes('consent.youtube.com') ||
    html.includes('action="https://consent.google.com') ||
    html.includes('sorry/index') ||
    /"status"\s*:\s*"LOGIN_REQUIRED"/.test(html) ||
    html.includes("Sign in to confirm you\\u2019re not a bot") ||
    html.includes("Sign in to confirm you're not a bot")
  );
}

export function parseLiveHtml(html) {
  if (!html) return { live: false, video: null };

  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] || '';
  const watchId =
    canonical.match(/[?&]v=([a-zA-Z0-9_-]{11})/)?.[1] ||
    html.match(/"liveStreamabilityRenderer"\s*:\s*\{"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/)?.[1] ||
    html.match(/"videoDetails"\s*:\s*\{"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/)?.[1] ||
    null;

  const isLive =
    /"isLiveNow"\s*:\s*true/.test(html) ||
    /"isLiveHeadPlayable"\s*:\s*true/.test(html) ||
    (Boolean(watchId) && /"isLive"\s*:\s*true/.test(html));

  if (!isLive || !watchId) {
    return { live: false, video: null };
  }

  const rawTitle =
    html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ||
    html.match(/<meta name="title" content="([^"]+)"/)?.[1] ||
    'Live Global BGP Map';

  return {
    live: true,
    video: {
      id: watchId,
      title: cleanText(rawTitle),
      url: `https://www.youtube.com/watch?v=${watchId}`,
      thumbnail: `https://i.ytimg.com/vi/${watchId}/hq720.jpg`,
    },
  };
}

export function parseStreamsHtml(html) {
  if (!html) return { live: false, video: null };

  const badgeIdx = html.indexOf('THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE');
  if (badgeIdx !== -1) {
    const chunk = html.slice(badgeIdx, badgeIdx + 8000);
    const id =
      chunk.match(/"animationActivationTargetId"\s*:\s*"([a-zA-Z0-9_-]{11})"/)?.[1] ||
      chunk.match(/"addedVideoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/)?.[1] ||
      null;
    if (id) {
      const rawTitle = chunk.match(
        /"lockupMetadataViewModel"\s*:\s*\{"title"\s*:\s*\{"content"\s*:\s*"((?:[^"\\]|\\.)+)"\}/,
      )?.[1];
      return {
        live: true,
        video: {
          id,
          title: cleanText(decodeJsonString(rawTitle) || 'Live Global BGP Map'),
          url: `https://www.youtube.com/watch?v=${id}`,
          thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
        },
      };
    }
  }

  // Fallback for classic videoRenderer schema
  const classicMatch = html.match(
    /"videoRenderer"\s*:\s*\{"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"[\s\S]{0,4000}?"style"\s*:\s*"LIVE"/,
  );
  if (classicMatch) {
    const id = classicMatch[1];
    const rawTitle = classicMatch[0].match(/"title"\s*:\s*\{"runs"\s*:\s*\[\{"text"\s*:\s*"((?:[^"\\]|\\.)+)"\}/)?.[1];
    return {
      live: true,
      video: {
        id,
        title: cleanText(decodeJsonString(rawTitle) || 'Live Global BGP Map'),
        url: `https://www.youtube.com/watch?v=${id}`,
        thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
      },
    };
  }

  return { live: false, video: null };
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
  const liveBlocked = isBlockedHtml(liveHtml);
  const liveInfo = liveBlocked ? { live: false, video: null } : parseLiveHtml(liveHtml);
  if (liveInfo.live && liveInfo.video?.id) {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: true,
      liveVideo: liveInfo.video,
      source: 'live',
      checkedAt: new Date().toISOString(),
    };
  }

  // Fallback to /streams browse page, which is less likely to trigger player LOGIN_REQUIRED checks.
  const streamsHtml = await fetchTextWithTimeout(`${CHANNEL_URL}/streams`);
  const streamsBlocked = isBlockedHtml(streamsHtml);
  const streamsInfo = streamsBlocked ? { live: false, video: null } : parseStreamsHtml(streamsHtml);
  if (streamsInfo.live && streamsInfo.video?.id) {
    return {
      channelId: CHANNEL_ID,
      channelUrl: CHANNEL_URL,
      live: true,
      liveVideo: streamsInfo.video,
      source: 'streams',
      checkedAt: new Date().toISOString(),
    };
  }

  const transientError = liveBlocked || streamsBlocked;
  return {
    channelId: CHANNEL_ID,
    channelUrl: CHANNEL_URL,
    live: false,
    liveVideo: null,
    ...(transientError ? { transientError: true } : {}),
    source: transientError ? 'blocked' : 'offline',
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
