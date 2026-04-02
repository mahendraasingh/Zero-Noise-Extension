/**
 * Resolves a YouTube channel URL, @handle, or UC... channel ID into
 * structured channel metadata ({ id, name, handle, avatar, url })
 * by fetching and parsing the public YouTube channel page (no API key).
 */

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const CHANNEL_ID_IN_TEXT_RE = /UC[A-Za-z0-9_-]{22}/;

/**
 * Decodes common HTML entities and numeric character references.
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Unescapes JSON string escape sequences (such as \u0026 or \/).
 */
function unescapeJsonString(str) {
  if (!str) return '';
  try {
    return JSON.parse(`"${str.replace(/"/g, '\\"')}"`);
  } catch {
    return str.replace(/\\u0026/g, '&').replace(/\\\//g, '/');
  }
}

/**
 * Parses raw user input (channel URL, @handle, or UC... channel ID)
 * into a canonical fetch target.
 */
export function parseChannelInput(rawInput) {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Please enter a YouTube channel URL, @handle, or channel ID.');
  }

  // 1. Direct UC... channel ID
  if (CHANNEL_ID_RE.test(trimmed)) {
    return {
      kind: 'channelId',
      channelId: trimmed,
      handle: '',
      fetchUrl: `https://www.youtube.com/channel/${trimmed}`
    };
  }

  // 2. @handle (or bare handle without spaces/slashes)
  if (trimmed.startsWith('@')) {
    const cleanHandle = trimmed.split(/[/?#]/)[0];
    if (cleanHandle.length < 2) {
      throw new Error('Invalid @handle.');
    }
    return {
      kind: 'handle',
      channelId: '',
      handle: cleanHandle,
      fetchUrl: `https://www.youtube.com/${cleanHandle}`
    };
  }

  // 3. URL (with or without protocol)
  const looksLikeUrl =
    /^https?:\/\//i.test(trimmed) ||
    /^(?:www\.|m\.)?youtube\.com\//i.test(trimmed);

  if (looksLikeUrl) {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed;
    try {
      parsed = new URL(withProtocol);
    } catch {
      throw new Error('Invalid URL format.');
    }

    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('youtube.com')) {
      throw new Error('URL must be a youtube.com channel link.');
    }

    // RSS feed URL: /feeds/videos.xml?channel_id=UC...
    const feedChannelId = parsed.searchParams.get('channel_id');
    if (feedChannelId && CHANNEL_ID_RE.test(feedChannelId)) {
      return {
        kind: 'channelId',
        channelId: feedChannelId,
        handle: '',
        fetchUrl: `https://www.youtube.com/channel/${feedChannelId}`
      };
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      throw new Error('Please paste a specific channel URL, not the YouTube homepage.');
    }

    const first = segments[0];

    if (first === 'watch' || first === 'shorts' || first === 'playlist' || first === 'results') {
      throw new Error('Please paste a channel URL, @handle, or UC... channel ID (not a video/search link).');
    }

    if (first.startsWith('@')) {
      return {
        kind: 'handle',
        channelId: '',
        handle: first,
        fetchUrl: `https://www.youtube.com/${first}`
      };
    }

    if (first === 'channel' && segments[1] && CHANNEL_ID_RE.test(segments[1])) {
      return {
        kind: 'channelId',
        channelId: segments[1],
        handle: '',
        fetchUrl: `https://www.youtube.com/channel/${segments[1]}`
      };
    }

    if ((first === 'c' || first === 'user') && segments[1]) {
      return {
        kind: 'legacyPath',
        channelId: '',
        handle: '',
        fetchUrl: `https://www.youtube.com/${first}/${segments[1]}`
      };
    }

    // Custom root URL like youtube.com/SomeChannel
    return {
      kind: 'legacyPath',
      channelId: '',
      handle: '',
      fetchUrl: `https://www.youtube.com/${first}`
    };
  }

  // 4. Bare handle without @ (no spaces, no slashes, no dots)
  if (/^[A-Za-z0-9._-]{3,60}$/.test(trimmed)) {
    const handle = `@${trimmed}`;
    return {
      kind: 'handle',
      channelId: '',
      handle,
      fetchUrl: `https://www.youtube.com/${handle}`
    };
  }

  throw new Error('Unrecognized format. Paste a channel URL, @handle, or UC... channel ID.');
}

/**
 * Extracts channel metadata from a YouTube channel HTML document.
 */
export function parseChannelHtml(html, fallback = {}) {
  if (!html || typeof html !== 'string') {
    throw new Error('Empty response received from YouTube.');
  }

  // Check for YouTube consent gate or bot-block page
  if (
    html.includes('consent.youtube.com') &&
    !html.includes('channelMetadataRenderer') &&
    !html.includes('rel="canonical"')
  ) {
    throw new Error('YouTube returned a consent page; try pasting the UC... channel ID directly.');
  }

  // 1. Extract channel ID in priority order to avoid picking up featured/related channels
  const idPatterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})["']/i,
    /<link[^>]+type=["']application\/rss\+xml["'][^>]+channel_id=(UC[A-Za-z0-9_-]{22})/i,
    /<meta[^>]+itemprop=["']identifier["'][^>]+content=["'](UC[A-Za-z0-9_-]{22})["']/i,
    /"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/,
    /"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/
  ];

  let channelId = fallback.channelId || '';
  for (const re of idPatterns) {
    const match = html.match(re);
    if (match?.[1] && CHANNEL_ID_RE.test(match[1])) {
      channelId = match[1];
      break;
    }
  }

  if (!channelId || !CHANNEL_ID_RE.test(channelId)) {
    throw new Error('Could not find a valid YouTube channel ID on that page.');
  }

  // 2. Extract channel title / name
  const namePatterns = [
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i,
    /<meta[^>]+itemprop=["']name["'][^>]+content=["']([^"']+)["']/i,
    /"channelMetadataRenderer"\s*:\s*\{[^}]*?"title"\s*:\s*"((?:[^"\\]|\\.)+)"/
  ];

  let name = '';
  for (const re of namePatterns) {
    const match = html.match(re);
    if (match?.[1]) {
      name = re.source.includes('channelMetadataRenderer')
        ? unescapeJsonString(match[1])
        : decodeHtmlEntities(match[1]);
      break;
    }
  }

  if (!name) {
    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (titleMatch?.[1]) {
      name = decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*YouTube\s*$/i, '').trim();
    }
  }

  // 3. Extract avatar URL
  const avatarPatterns = [
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
    /"avatar"\s*:\s*\{"thumbnails"\s*:\s*\[\{"url"\s*:\s*"((?:[^"\\]|\\.)+)"/
  ];

  let avatar = '';
  for (const re of avatarPatterns) {
    const match = html.match(re);
    if (match?.[1]) {
      avatar = re.source.includes('"avatar"')
        ? unescapeJsonString(match[1])
        : decodeHtmlEntities(match[1]);
      if (avatar.startsWith('//')) {
        avatar = `https:${avatar}`;
      }
      break;
    }
  }

  // 4. Extract @handle if present
  let handle = fallback.handle || '';
  const vanityMatch = html.match(
    /"vanityChannelUrl"\s*:\s*"https?:\\?\/\\?\/(?:www\.)?youtube\.com\\?\/(@[^"\\\/]+)"/i
  );
  if (vanityMatch?.[1]) {
    handle = unescapeJsonString(vanityMatch[1]);
  } else {
    const canonicalHandleMatch = html.match(
      /<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/(@[^"'\/]+)["']/i
    );
    if (canonicalHandleMatch?.[1]) {
      handle = decodeHtmlEntities(canonicalHandleMatch[1]);
    }
  }

  return {
    id: channelId,
    name: name || handle || channelId,
    handle,
    avatar,
    url: `https://www.youtube.com/channel/${channelId}`
  };
}

/**
 * Fallback parser for YouTube's public RSS feed XML when only a channel ID is known
 * and HTML scraping is blocked or unavailable.
 */
export function parseChannelRssFallback(xml, channelId) {
  const titleMatch = xml.match(/<feed[\s\S]*?<title>([\s\S]*?)<\/title>/i);
  const name = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1].trim()) : channelId;
  return {
    id: channelId,
    name: name || channelId,
    handle: '',
    avatar: '',
    url: `https://www.youtube.com/channel/${channelId}`
  };
}

/**
 * Resolves a channel URL, @handle, or UC... channel ID using fetch().
 * Accepts an optional fetch implementation for testing.
 */
export async function resolveChannel(rawInput, fetchImpl = globalThis.fetch) {
  const target = parseChannelInput(rawInput);

  try {
    const response = await fetchImpl(target.fetchUrl, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Accept: 'text/html,application/xhtml+xml'
      }
    });

    if (!response.ok) {
      if (response.status === 404) {
        throw new Error('Channel not found (404). Check the URL, @handle, or ID.');
      }
      throw new Error(`YouTube returned HTTP ${response.status}.`);
    }

    const html = await response.text();
    const resolved = parseChannelHtml(html, {
      channelId: target.channelId,
      handle: target.handle
    });

    // Double check channel ID format
    if (!CHANNEL_ID_IN_TEXT_RE.test(resolved.id)) {
      throw new Error('Resolved channel ID appears invalid.');
    }

    return resolved;
  } catch (err) {
    // If we already know the UC... channel ID, fall back to the public RSS feed
    if (target.channelId && CHANNEL_ID_RE.test(target.channelId)) {
      try {
        const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${target.channelId}`;
        const rssRes = await fetchImpl(rssUrl, { method: 'GET', credentials: 'omit' });
        if (rssRes.ok) {
          const xml = await rssRes.text();
          return parseChannelRssFallback(xml, target.channelId);
        }
      } catch {
        // Ignore fallback failure and throw original error below
      }
    }
    throw err;
  }
}
