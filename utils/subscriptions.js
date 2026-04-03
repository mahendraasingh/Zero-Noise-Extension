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
    });
  }

  const cont = node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
  if (typeof cont === 'string' && cont) {
    continuations.push(cont);
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectChannelRenderers(val, channelsMap, continuations);
    }
  }
}

function collectChannelsFromSubscriptionFeed(node, channelsMap) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectChannelsFromSubscriptionFeed(item, channelsMap);
    }
    return;
  }

  const vr = node.videoRenderer || node.gridVideoRenderer;
  if (vr) {
    const run = vr.ownerText?.runs?.[0] || vr.longBylineText?.runs?.[0] || vr.shortBylineText?.runs?.[0];
    const browseId = run?.navigationEndpoint?.browseEndpoint?.browseId;
    if (browseId && CHANNEL_ID_RE.test(browseId)) {
      const thumbs =
        vr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails;
      const rawAvatar = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : '';
      addChannelToMap(channelsMap, {
        id: browseId,
        name: run?.text || browseId,
        handle: extractHandle(vr),
        avatar: rawAvatar
      });
    }
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectChannelsFromSubscriptionFeed(val, channelsMap);
    }
  }
}

function detectSignedIn(html) {
  const ytcfg = extractBalancedJson(html, 'ytcfg.set(');
  if (ytcfg && typeof ytcfg.LOGGED_IN === 'boolean') {
    return {
      signedIn: ytcfg.LOGGED_IN,
      apiKey: ytcfg.INNERTUBE_API_KEY || '',
      clientVersion: ytcfg.INNERTUBE_CLIENT_VERSION || '2.20240101.00.00'
    };
  }
  const loggedInMatch = html.match(/"LOGGED_IN"\s*:\s*(true|false)/);
  const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
  const clientVerMatch = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
  return {
    signedIn: loggedInMatch ? loggedInMatch[1] === 'true' : null,
    apiKey: apiKeyMatch ? apiKeyMatch[1] : '',
    clientVersion: clientVerMatch ? clientVerMatch[1] : '2.20240101.00.00'
  };
}

function parseInitialData(html) {
  return (
    extractBalancedJson(html, 'var ytInitialData =') ||
    extractBalancedJson(html, 'window["ytInitialData"] =') ||
    extractBalancedJson(html, '"ytInitialData":')
  );
}

/**
 * Fetches the user's YouTube subscriptions from /feed/channels
 * (falling back to /feed/subscriptions if needed).
 * Returns `{ signedIn, channels }`.
 */
export async function fetchYouTubeSubscriptions({ maxPages = 10 } = {}) {
  const res = await fetch('https://www.youtube.com/feed/channels', {
    credentials: 'include',
    headers: {
      Accept: 'text/html,application/xhtml+xml'
    }
  });

  if (!res.ok) {
    throw new Error(`Failed to load YouTube subscriptions (HTTP ${res.status}).`);
  }

  const html = await res.text();
  const { signedIn, apiKey, clientVersion } = detectSignedIn(html);
  const initialData = parseInitialData(html);

  const channelsMap = new Map();
  let continuations = [];

  if (initialData) {
    collectChannelRenderers(initialData, channelsMap, continuations);
  }

  // Follow continuation tokens if the user has more than ~100 subscriptions
  let page = 1;
  const seenTokens = new Set();
  while (continuations.length > 0 && apiKey && page < maxPages) {
    const token = continuations.shift();
    if (!token || seenTokens.has(token)) continue;
    seenTokens.add(token);

    try {
      const nextRes = await fetch(
        `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion
              }
            },
            continuation: token
          })
        }
      );
      if (!nextRes.ok) break;
      const nextData = await nextRes.json();
      const nextContinuations = [];
      collectChannelRenderers(nextData, channelsMap, nextContinuations);
      continuations.push(...nextContinuations);
      page += 1;
    } catch {
      break;
    }
  }

  // Fallback: if /feed/channels yielded 0 channels, try /feed/subscriptions
  if (channelsMap.size === 0) {
    try {
      const subRes = await fetch('https://www.youtube.com/feed/subscriptions', {
        credentials: 'include',
        headers: { Accept: 'text/html,application/xhtml+xml' }
      });
      if (subRes.ok) {
        const subHtml = await subRes.text();
        const subData = parseInitialData(subHtml);
        if (subData) {
          collectChannelsFromSubscriptionFeed(subData, channelsMap);
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  const channels = Array.from(channelsMap.values());
  const isSignedIn = signedIn === true || channels.length > 0;
  return {
    signedIn: isSignedIn,
    channels
  };
}
