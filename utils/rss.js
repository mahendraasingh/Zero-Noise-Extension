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
