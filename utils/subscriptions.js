/**
 * Fetches and parses the logged-in user's YouTube subscriptions from
 * https://www.youtube.com/feed/channels (with fallback to /feed/subscriptions).
 * No YouTube API key needed.
 */
import { extractBalancedJson } from './rss.js';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

function readText(node) {
  if (!node) return '';
  if (typeof node.simpleText === 'string') return node.simpleText.trim();
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => r.text || '').join('').trim();
  }
  return '';
}

function normalizeAvatarUrl(url) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

function extractHandle(renderer) {
  const canonical =
    renderer?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
    renderer?.longBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
    renderer?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
    '';
  if (canonical.startsWith('/@')) {
    return canonical.slice(1).split(/[/?#]/)[0];
  }
  const subText = readText(renderer?.subscriberCountText);
  if (subText.startsWith('@')) {
    return subText.split(/[/?#\s]/)[0];
  }
  return '';
}

function addChannelToMap(channelsMap, { id, name, handle, avatar }) {
  if (!id || !CHANNEL_ID_RE.test(id) || channelsMap.has(id)) return;
  channelsMap.set(id, {
    id,
    name: name || id,
    handle: handle || '',
    avatar: normalizeAvatarUrl(avatar),
    url: `https://www.youtube.com/channel/${id}`,
    group: 'uncategorized'
  });
}

function collectChannelRenderers(node, channelsMap, continuations) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectChannelRenderers(item, channelsMap, continuations);
    }
    return;
  }

  const ch = node.channelRenderer || node.gridChannelRenderer || node.compactChannelRenderer;
  if (ch && typeof ch.channelId === 'string' && CHANNEL_ID_RE.test(ch.channelId)) {
    const thumbs = ch.thumbnail?.thumbnails;
    const rawAvatar = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : '';
    addChannelToMap(channelsMap, {
      id: ch.channelId,
      name: readText(ch.title) || ch.channelId,
      handle: extractHandle(ch),
      avatar: rawAvatar
    });
  }

  // Fallback: guideEntryRenderer inside Subscriptions guide section
  const guide = node.guideEntryRenderer;
  const guideBrowseId = guide?.navigationEndpoint?.browseEndpoint?.browseId;
  if (guideBrowseId && CHANNEL_ID_RE.test(guideBrowseId)) {
    const thumbs = guide.thumbnail?.thumbnails;
    const rawAvatar = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : '';
    addChannelToMap(channelsMap, {
      id: guideBrowseId,
      name: readText(guide.formattedTitle) || guide.accessibility?.accessibilityData?.label || guideBrowseId,
      handle: extractHandle(guide),
      avatar: rawAvatar
