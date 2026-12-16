const CHANNEL_ID = 'UCA9eO4Gt-Ua6lAEGzWQHQFA';
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const YOUTUBE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+917',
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

function extractInitialDataJson(html) {
  if (!html) return null;
  const markers = ['var ytInitialData = ', 'window["ytInitialData"] = '];
  for (const marker of markers) {
    const start = html.indexOf(marker);
    if (start === -1) continue;
    const jsonStart = html.indexOf('{', start + marker.length);
    if (jsonStart === -1) continue;
    const scriptEnd = html.indexOf('</script>', jsonStart);
    if (scriptEnd === -1) continue;
    let slice = html.slice(jsonStart, scriptEnd).trim();
    if (slice.endsWith(';')) slice = slice.slice(0, -1);
    try {
      return JSON.parse(slice);
    } catch {
      // Try next marker
    }
  }
  return null;
}

function parseLockupViewModel(vm) {
  const id = vm?.contentId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(id)) return null;

  const metaVm = vm?.metadata?.lockupMetadataViewModel;
  const title = cleanText(metaVm?.title?.content || 'Global BGP Map Stream');

  let duration = '';
  let isLive = false;
  const overlays = vm?.contentImage?.thumbnailViewModel?.overlays || [];
  for (const ov of overlays) {
    const badges = ov?.thumbnailBottomOverlayViewModel?.badges || [];
    for (const b of badges) {
      const badge = b?.thumbnailBadgeViewModel;
      if (!badge) continue;
      const text = cleanText(badge.text || '');
      const style = String(badge.badgeStyle || '');
      if (style.includes('LIVE') || text.toUpperCase() === 'LIVE') {
        isLive = true;
      } else if (text && !duration) {
        duration = text;
      }
    }
  }

  let views = '';
  let published = '';
  const rows = metaVm?.metadata?.contentMetadataViewModel?.metadataRows || [];
  for (const row of rows) {
    for (const part of row?.metadataParts || []) {
      const label = cleanText(part?.accessibilityLabel || part?.text?.content || '');
      if (!label) continue;
      if (/watching/i.test(label)) {
        isLive = true;
        views = label;
      } else if (/view/i.test(label)) {
        views = label;
      } else if (/streamed|ago|scheduled/i.test(label)) {
        published = cleanText(part?.text?.content || label);
      }
    }
  }

  return {
    id,
    title,
    duration,
    published,
    views,
    isLive,
    thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
    url: `https://www.youtube.com/watch?v=${id}`,
  };
}

function parseVideoRenderer(v) {
  const id = v?.videoId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(id)) return null;

  const title = cleanText(
    v?.title?.runs?.map((r) => r.text).join('') || v?.title?.simpleText || 'Global BGP Map Stream',
  );
  const duration = cleanText(v?.lengthText?.simpleText || '');
  const published = cleanText(v?.publishedTimeText?.simpleText || '');
  const views = cleanText(
    v?.shortViewCountText?.simpleText ||
      v?.viewCountText?.simpleText ||
      v?.viewCountText?.runs?.map((r) => r.text).join('') ||
      '',
  );
  const isLive =
    (v?.badges || []).some((b) =>
      String(b?.metadataBadgeRenderer?.style || '').includes('LIVE'),
    ) ||
    (v?.thumbnailOverlays || []).some(
      (o) => o?.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE',
    ) ||
    /watching/i.test(views);

  return {
    id,
    title,
    duration,
    published,
    views,
    isLive,
    thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
    url: `https://www.youtube.com/watch?v=${id}`,
  };
}

export function parseStreamsHtml(html) {
  const data = extractInitialDataJson(html);
  if (!data) return [];

  const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
  const selectedTab = tabs.find((t) => t?.tabRenderer?.selected) || tabs[0];
  const contents = selectedTab?.tabRenderer?.content?.richGridRenderer?.contents || [];

  const videos = [];
  const seen = new Set();

  for (const item of contents) {
    const content = item?.richItemRenderer?.content;
    if (!content) continue;
    const parsed = content.lockupViewModel
      ? parseLockupViewModel(content.lockupViewModel)
      : content.videoRenderer
        ? parseVideoRenderer(content.videoRenderer)
        : null;
    if (parsed && !seen.has(parsed.id)) {
      seen.add(parsed.id);
      videos.push(parsed);
      if (videos.length >= 9) break;
    }
  }

  return videos;
}

export function parseAtomFeed(xml) {
  if (!xml || !xml.includes('<entry>')) return [];
  const entries = xml.split('<entry>').slice(1);
  const videos = [];
  for (const entry of entries) {
    const id = entry.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/)?.[1];
    if (!id) continue;
    const title = cleanText(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || 'Global BGP Map');
    const publishedIso = entry.match(/<published>([^<]+)<\/published>/)?.[1] || '';
    const published = publishedIso ? publishedIso.slice(0, 10) : '';
    videos.push({
      id,
      title,
      duration: '',
      published,
      views: '',
      isLive: false,
      thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
      url: `https://www.youtube.com/watch?v=${id}`,
    });
    if (videos.length >= 8) break;
  }
  return videos;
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
  const [liveHtml, streamsHtml] = await Promise.all([
    fetchTextWithTimeout(`${CHANNEL_URL}/live`),
    fetchTextWithTimeout(`${CHANNEL_URL}/streams`),
  ]);

  const liveInfo = parseLiveHtml(liveHtml);
  let streamItems = parseStreamsHtml(streamsHtml);

  if (streamItems.length === 0) {
    const rssXml = await fetchTextWithTimeout(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`,
      6000,
    );
    streamItems = parseAtomFeed(rssXml);
  }

  const liveFromGrid = streamItems.find((v) => v.isLive) || null;
  const isLive = Boolean(liveInfo.live || liveFromGrid);
  const liveVideo = liveInfo.video || (liveFromGrid ? {
    id: liveFromGrid.id,
    title: liveFromGrid.title,
    url: liveFromGrid.url,
    thumbnail: liveFromGrid.thumbnail,
  } : null);

  const recordings = streamItems
    .filter((v) => !v.isLive && v.id !== liveVideo?.id)
    .slice(0, 6);

  return {
    channelId: CHANNEL_ID,
    channelUrl: CHANNEL_URL,
    live: isLive,
    liveVideo,
    recordings,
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
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
    },
  });

  if (cache && typeof context.waitUntil === 'function') {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
