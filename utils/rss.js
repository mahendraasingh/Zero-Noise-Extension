/**
 * YouTube public Atom RSS feed fetcher & parser (no API key required).
 * Uses pure JS string parsing instead of DOMParser so it runs identically
 * inside Manifest V3 service workers, extension pages, and Node.js tests.
 */

import { decodeHtmlEntities } from './channelResolver.js';

const RSS_BASE = 'https://www.youtube.com/feeds/videos.xml?channel_id=';

function stripCdata(str) {
  if (!str) return '';
  return str.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');
}

function extractTagText(block, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const match = block.match(re);
  if (!match) return '';
  return decodeHtmlEntities(stripCdata(match[1]).trim());
}

function extractAttr(block, tagName, attrName) {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedAttr = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRe = new RegExp(`<${escapedTag}\\b([^>]*)/?>`, 'i');
  const tagMatch = block.match(tagRe);
  if (!tagMatch) return '';
  const attrRe = new RegExp(`\\b${escapedAttr}\\s*=\\s*["']([^"']*)["']`, 'i');
  const attrMatch = tagMatch[1].match(attrRe);
  return attrMatch ? decodeHtmlEntities(attrMatch[1]) : '';
}

/**
 * Parses a YouTube channel Atom XML string into normalized video items.
 */
export function parseRssXml(xml, channelMeta = {}) {
  if (!xml || typeof xml !== 'string') {
    throw new Error('Empty RSS response.');
  }

  if (!/<feed[\s>]/i.test(xml)) {
    throw new Error('Invalid YouTube RSS XML payload.');
  }

  const headerBlock = xml.split(/<entry[\s>]/i)[0] || '';
  const feedTitle = extractTagText(headerBlock, 'title');
  const channelId =
    channelMeta.id ||
    extractTagText(headerBlock, 'yt:channelId') ||
    '';
  const channelName = channelMeta.name || feedTitle || channelId;

  const entryMatches = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  const videos = [];

  for (const entry of entryMatches) {
    const videoId = extractTagText(entry, 'yt:videoId');
    if (!videoId) continue;

    const entryChannelId = extractTagText(entry, 'yt:channelId') || channelId;
    const title =
      extractTagText(entry, 'media:title') ||
      extractTagText(entry, 'title') ||
      '(untitled)';

    const authorBlock = entry.match(/<author[\s>][\s\S]*?<\/author>/i)?.[0] || '';
    const authorName =
      extractTagText(authorBlock, 'name') ||
      channelName ||
      entryChannelId;

    const rawLink = extractAttr(entry, 'link', 'href');
    const isShort = /\/shorts\//i.test(rawLink);
    const url = rawLink || `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;

    const publishedAt =
      extractTagText(entry, 'published') ||
      extractTagText(entry, 'updated') ||
      '';
    const publishedMs = publishedAt ? Date.parse(publishedAt) : 0;

    const thumbnail =
      extractAttr(entry, 'media:thumbnail', 'url') ||
      `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;

    const viewsRaw = extractAttr(entry, 'media:statistics', 'views');
    const views = viewsRaw ? Number.parseInt(viewsRaw, 10) : null;

    const durationRaw =
      extractAttr(entry, 'yt:duration', 'seconds') ||
      extractAttr(entry, 'media:content', 'duration');
    const durationSeconds = durationRaw ? Number.parseInt(durationRaw, 10) : null;

    const description = extractTagText(entry, 'media:description').slice(0, 1200);

    videos.push({
      id: videoId,
      channelId: entryChannelId,
      channelName: authorName,
      title,
      description,
      url,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      thumbnail,
      publishedAt,
      publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
      isShort,
      views: Number.isFinite(views) ? views : null,
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null
    });
  }

  return {
    channelId,
    channelName,
    videos
  };
}

/**
 * Fetches and parses the RSS feed for a single channel.
 */
export async function fetchChannelFeed(channel, fetchImpl = globalThis.fetch) {
  if (!channel?.id) {
    throw new Error('Channel id is required to fetch RSS.');
  }

  const rssUrl = `${RSS_BASE}${encodeURIComponent(channel.id)}`;

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const fetchOpts = { method: 'GET' };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      fetchOpts.signal = AbortSignal.timeout(10000);
    }

    try {
      const response = await fetchImpl(rssUrl, fetchOpts);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching RSS for ${channel.name || channel.id}`);
      }
      const xml = await response.text();
      return parseRssXml(xml, channel);
    } catch (err) {
      lastError = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  throw lastError;
}

/**
 * Fetches RSS feeds for all provided channels with bounded concurrency.
 * Never rejects if individual channels fail; records per-channel errors instead.
 */
export async function fetchAllChannelFeeds(
  channels,
  { concurrency = 5, fetchImpl = globalThis.fetch } = {}
) {
  const videosByChannel = {};
  const errors = {};
  const queue = Array.isArray(channels) ? [...channels] : [];

  if (queue.length === 0) {
    return { videosByChannel, errors, lastFetchedAt: Date.now() };
  }

  const workerCount = Math.min(Math.max(1, concurrency), queue.length);

  async function worker() {
    while (queue.length > 0) {
      const channel = queue.shift();
      if (!channel) break;
      try {
        const parsed = await fetchChannelFeed(channel, fetchImpl);
        videosByChannel[channel.id] = parsed.videos;
      } catch (err) {
        errors[channel.id] = {
          channelName: channel.name || channel.id,
          message: err instanceof Error ? err.message : String(err)
        };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    videosByChannel,
    errors,
    lastFetchedAt: Date.now()
  };
}

/**
 * Parses a duration string like "12:07" or "1:04:22" into seconds.
 */
export function parseDurationTextToSeconds(text) {
  if (!text || typeof text !== 'string') return null;
  const parts = text.trim().split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/**
 * Parses view text like "1,234,567 views" or "18.1M views" into an integer.
 */
export function parseViewsText(text) {
  if (!text || typeof text !== 'string') return null;
  const cleaned = text.replace(/views?/i, '').trim().replace(/,/g, '');
  const match = cleaned.match(/^([\d.]+)\s*([KMB])?$/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(match[2] || '').toUpperCase()] || 1;
  return Math.round(num * mult);
}

/**
 * Estimates a millisecond timestamp from relative publish text (e.g. "3 weeks ago").
 */
export function parseRelativeTimeToMs(text, nowMs = Date.now()) {
  if (!text || typeof text !== 'string') return 0;
  const m = text.match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i);
  if (!m) return 0;
  const val = Number.parseInt(m[1], 10);
  const unit = m[2].toLowerCase();
  const unitMs = {
    second: 1000,
    minute: 60 * 1000,
    hour: 3600 * 1000,
    day: 86400 * 1000,
    week: 7 * 86400 * 1000,
    month: 30 * 86400 * 1000,
    year: 365 * 86400 * 1000
  }[unit];
  return unitMs ? nowMs - val * unitMs : 0;
}

export function extractBalancedJson(source, marker) {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function collectVideoRenderers(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out);
    return out;
  }

  if (node.videoRenderer && node.videoRenderer.videoId) {
    out.push(node.videoRenderer);
  } else if (node.gridVideoRenderer && node.gridVideoRenderer.videoId) {
    out.push(node.gridVideoRenderer);
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectVideoRenderers(val, out);
    }
  }
  return out;
}

/**
 * Extracts video items (with durations & view counts) from a YouTube channel /videos HTML page.
 */
export function parseChannelVideosHtml(html, channelMeta = {}, nowMs = Date.now()) {
  if (!html || typeof html !== 'string') return [];

  const initialData =
    extractBalancedJson(html, 'var ytInitialData =') ||
    extractBalancedJson(html, 'window["ytInitialData"] =') ||
    extractBalancedJson(html, '"ytInitialData":');

  if (!initialData) return [];

  const renderers = collectVideoRenderers(initialData);
  const seen = new Set();
  const videos = [];

  for (const r of renderers) {
    const videoId = r.videoId;
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);

    const title =
      r.title?.runs?.map((run) => run.text).join('') ||
      r.title?.simpleText ||
      '';
    if (!title) continue;

    const lengthText =
      r.lengthText?.simpleText ||
      r.thumbnailOverlays?.find((o) => o.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ||
      '';
    const durationSeconds = parseDurationTextToSeconds(lengthText);

    const viewText = r.viewCountText?.simpleText || r.shortViewCountText?.simpleText || '';
    const views = parseViewsText(viewText);

    const publishedText = r.publishedTimeText?.simpleText || '';
    const publishedMs = parseRelativeTimeToMs(publishedText, nowMs);

    const thumbs = r.thumbnail?.thumbnails || [];
    const thumbnail =
      thumbs[thumbs.length - 1]?.url ||
      `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;

    videos.push({
      id: videoId,
      channelId: channelMeta.id || '',
      channelName: channelMeta.name || '',
      title,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      thumbnail: thumbnail.startsWith('//') ? `https:${thumbnail}` : thumbnail,
      publishedAt: '',
      publishedText,
      publishedMs,
      isShort: false,
      views,
      durationSeconds
    });
  }

  return videos;
}

/**
 * Merges RSS videos (exact ISO publish dates) with channel /videos HTML entries
 * (durations and additional older/popular videos).
 */
export function mergeChannelVideos(rssVideos = [], pageVideos = []) {
  const byId = new Map();

  for (const v of rssVideos) {
    byId.set(v.id, { ...v });
  }

  for (const pv of pageVideos) {
    const existing = byId.get(pv.id);
    if (existing) {
      byId.set(pv.id, {
        ...existing,
        durationSeconds: existing.durationSeconds ?? pv.durationSeconds,
        views: existing.views ?? pv.views,
        publishedText: pv.publishedText || existing.publishedText || '',
        thumbnail: existing.thumbnail || pv.thumbnail
      });
    } else {
      byId.set(pv.id, pv);
    }
  }

  return Array.from(byId.values());
}

/**
 * Fetches additional channel videos (latest + popular) from the public channel /videos page
 * and merges them with cached RSS videos. Falls back to rssVideos if HTML fetch fails.
 */
export async function fetchChannelVideosEnriched(
  channel,
  rssVideos = [],
  fetchImpl = globalThis.fetch
) {
  if (!channel?.id) return rssVideos;

  const base = `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}/videos`;
  const urls = [base, `${base}?view=0&sort=p`];

  const pages = await Promise.all(
    urls.map(async (url) => {
      try {
        const opts = {
          method: 'GET',
          credentials: 'omit',
          headers: { Accept: 'text/html,application/xhtml+xml' }
        };
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          opts.signal = AbortSignal.timeout(8000);
        }
        const res = await fetchImpl(url, opts);
        if (!res.ok) return [];
        const html = await res.text();
        return parseChannelVideosHtml(html, channel);
      } catch {
        return [];
      }
    })
  );

  return mergeChannelVideos(rssVideos, pages.flat());
}

/**
 * Parses YouTube's /results?search_query=... HTML into ranked video results.
 */
export function parseYouTubeSearchHtml(html, nowMs = Date.now()) {
  if (!html || typeof html !== 'string') return [];

  const initialData =
    extractBalancedJson(html, 'var ytInitialData =') ||
    extractBalancedJson(html, 'window["ytInitialData"] =') ||
    extractBalancedJson(html, '"ytInitialData":');

  if (!initialData) return [];

  const renderers = collectVideoRenderers(initialData);
  const seen = new Set();
  const videos = [];

  for (const r of renderers) {
    const videoId = r.videoId;
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);

    const title =
      r.title?.runs?.map((run) => run.text).join('') ||
      r.title?.simpleText ||
      '';
    if (!title) continue;

    const navUrl = r.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '';
    const overlayStyle = r.thumbnailOverlays?.find(
      (o) => o.thumbnailOverlayTimeStatusRenderer?.style
    )?.thumbnailOverlayTimeStatusRenderer?.style;
    const isShort = /\/shorts\//i.test(navUrl) || overlayStyle === 'SHORTS';

    const lengthText =
      r.lengthText?.simpleText ||
      r.thumbnailOverlays?.find((o) => o.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ||
      '';
    const durationSeconds = parseDurationTextToSeconds(lengthText);

    const ownerRun =
      r.ownerText?.runs?.[0] ||
      r.longBylineText?.runs?.[0] ||
      r.shortBylineText?.runs?.[0] ||
      null;
    const channelName = ownerRun?.text || 'YouTube';
    const channelId =
      ownerRun?.navigationEndpoint?.browseEndpoint?.browseId || '';
    const channelUrl =
      ownerRun?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '';
    const channelHandleMatch = channelUrl.match(/\/(@[^/?#]+)/);
    const channelHandle = channelHandleMatch?.[1] || '';

    const avatarThumbs =
      r.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails || [];
    let channelAvatar = avatarThumbs[avatarThumbs.length - 1]?.url || '';
    if (channelAvatar.startsWith('//')) {
      channelAvatar = `https:${channelAvatar}`;
    }

    const viewText = r.viewCountText?.simpleText || r.shortViewCountText?.simpleText || '';
    const views = parseViewsText(viewText);

    const publishedText = r.publishedTimeText?.simpleText || '';
    const publishedMs = parseRelativeTimeToMs(publishedText, nowMs);

    const thumbs = r.thumbnail?.thumbnails || [];
    let thumbnail =
      thumbs[thumbs.length - 1]?.url ||
      `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
    if (thumbnail.startsWith('//')) {
      thumbnail = `https:${thumbnail}`;
    }

    videos.push({
      id: videoId,
      channelId,
      channelName,
      channelHandle,
      channelAvatar,
      title,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      thumbnail,
      publishedAt: '',
      publishedText,
      publishedMs,
      isShort,
      views,
      durationSeconds
    });
  }

  return videos;
}

/**
 * Queries YouTube's public search page using YouTube's search algorithm.
 */
export async function searchYouTubeVideos(query, fetchImpl = globalThis.fetch) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`;
  const response = await fetchImpl(searchUrl, {
    method: 'GET',
    headers: {
      Accept: 'text/html,application/xhtml+xml'
    }
  });

  if (!response.ok) {
    throw new Error(`YouTube search returned HTTP ${response.status}.`);
  }

  const html = await response.text();
  return parseYouTubeSearchHtml(html);
}
