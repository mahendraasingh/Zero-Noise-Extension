/**
 * CleanTube YouTube content script.
 * - Redirects youtube.com home -> CleanTube feed.html (when enabled)
 * - Redirects /shorts/ID -> /watch?v=ID (when blockShorts is enabled)
 * - Enforces visual hiding (Shorts, recommendations, sidebar, comments, end-screens, autoplay, bell, explore)
 * - Enforces Phase 4 whitelist-only mode on search/channel pages, keyword blocklist, and blocked channels
 * - Records watched videos on /watch?v=ID for CleanTube feed sync
 */
(function initCleanTubeContent(root) {
  const DEFAULT_FILTERS = {
    blockShorts: true,
    hideHomeRecommendations: true,
    hideRelatedSidebar: true,
    hideComments: false,
    hideEndScreens: true,
    disableAutoplay: true,
    hideNotificationBell: false,
    hideExploreTrending: true,
    randomFrameThumbnails: true,
    whitelistOnlyMode: false,
    keywordBlocklist: [],
    blockedChannels: []
  };

  function decodeChannelsFromRaw(raw) {
    const meta = raw?.channels_meta;
    if (meta && typeof meta.count === 'number') {
      if (meta.count === 0) return [];
      let joined = '';
      for (let i = 0; i < meta.count; i++) {
        const part = raw[`channels_chunk_${i}`];
        if (typeof part !== 'string') return [];
        joined += part;
      }
      try {
        const parsed = JSON.parse(joined);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return Array.isArray(raw?.channels) ? raw.channels : [];
  }

  function extractChannelRefFromHref(href) {
    if (!href || typeof href !== 'string') {
      return { channelId: '', handle: '' };
    }
    let path = href;
    try {
      if (/^https?:\/\//i.test(href)) {
        path = new URL(href).pathname;
      }
    } catch {
      // keep raw string
    }
    const idMatch = path.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/);
    const handleMatch = path.match(/\/(@[^/?#]+)/);
    return {
      channelId: idMatch?.[1] || '',
      handle: handleMatch?.[1] ? handleMatch[1].toLowerCase() : ''
    };
  }

  function buildFilterMatchers(settings) {
    const channels = Array.isArray(settings?.channels) ? settings.channels : [];
    const groups = Array.isArray(settings?.groups) ? settings.groups : [];
    const filters = { ...DEFAULT_FILTERS, ...(settings?.filters || {}) };

    const enabledGroups = new Set(
      groups.filter((g) => g.enabled !== false).map((g) => g.id)
    );

    const allowedIds = new Set();
    const allowedHandles = new Set();
    const allowedNames = new Set();

    for (const ch of channels) {
      if (!ch?.id) continue;
      const chGroup = ch.group || 'uncategorized';
      if (enabledGroups.size > 0 && !enabledGroups.has(chGroup)) continue;
      allowedIds.add(ch.id);
      if (ch.handle) {
        allowedHandles.add(ch.handle.toLowerCase());
      }
      if (ch.name) {
        allowedNames.add(ch.name.trim().toLowerCase());
      }
    }

    const blockedIds = new Set();
    const blockedHandles = new Set();
    const blockedNames = new Set();

    for (const entry of filters.blockedChannels || []) {
      if (typeof entry === 'string') {
        const val = entry.trim();
        if (/^UC[A-Za-z0-9_-]{22}$/.test(val)) blockedIds.add(val);
        else if (val.startsWith('@')) blockedHandles.add(val.toLowerCase());
        else if (val) blockedNames.add(val.toLowerCase());
      } else if (entry && typeof entry === 'object') {
        if (entry.id) blockedIds.add(entry.id);
        if (entry.handle) blockedHandles.add(entry.handle.toLowerCase());
        if (entry.name) blockedNames.add(entry.name.trim().toLowerCase());
      }
    }

    const keywords = (filters.keywordBlocklist || [])
      .map((k) => String(k).trim().toLowerCase())
      .filter(Boolean);

    return {
      filters,
      allowedIds,
      allowedHandles,
      allowedNames,
      blockedIds,
      blockedHandles,
      blockedNames,
      keywords,
      whitelistOnlyMode: Boolean(filters.whitelistOnlyMode)
    };
  }

  function matchesChannelSets({ channelId, handle, channelName }, ids, handles, names) {
    if (channelId && ids.has(channelId)) return true;
    if (handle && handles.has(handle.toLowerCase())) return true;
    if (channelName && names.has(channelName.trim().toLowerCase())) return true;
    return false;
  }

  /**
   * Determines whether a rendered video/channel card should be hidden.
   */
  function shouldHideVideoCard(cardInfo, matchers, { applyWhitelist = false } = {}) {
    const title = (cardInfo.title || '').toLowerCase();
    if (title && matchers.keywords.length > 0) {
      if (matchers.keywords.some((kw) => title.includes(kw))) {
        return true;
      }
    }

    if (
      matchesChannelSets(
        cardInfo,
        matchers.blockedIds,
        matchers.blockedHandles,
        matchers.blockedNames
      )
    ) {
      return true;
    }

    if (applyWhitelist && matchers.whitelistOnlyMode) {
      const hasAnyIdentity = Boolean(
        cardInfo.channelId || cardInfo.handle || cardInfo.channelName
      );
      if (!hasAnyIdentity) {
        return false;
      }
      const isAllowed = matchesChannelSets(
        cardInfo,
        matchers.allowedIds,
        matchers.allowedHandles,
        matchers.allowedNames
      );
      if (!isAllowed) {
        return true;
      }
    }

    return false;
  }

  /**
   * Determines whether a YouTube channel page is permitted under blocklist & whitelist mode.
   */
  function isChannelPageAllowed({ pathname, metaChannelId, canonicalHref, pageTitle }, matchers) {
    const urlRef = extractChannelRefFromHref(pathname || '');
    const canonicalRef = extractChannelRefFromHref(canonicalHref || '');
    const info = {
      channelId: metaChannelId || canonicalRef.channelId || urlRef.channelId,
      handle: urlRef.handle || canonicalRef.handle,
      channelName: (pageTitle || '').replace(/\s*-\s*YouTube\s*$/i, '').trim()
    };

    if (
      matchesChannelSets(
        info,
        matchers.blockedIds,
        matchers.blockedHandles,
        matchers.blockedNames
      )
    ) {
      return { allowed: false, reason: 'blocked', info };
    }

    if (matchers.whitelistOnlyMode) {
      const hasIdentity = Boolean(info.channelId || info.handle || info.channelName);
      if (
        hasIdentity &&
        !matchesChannelSets(
          info,
          matchers.allowedIds,
          matchers.allowedHandles,
          matchers.allowedNames
        )
      ) {
        return { allowed: false, reason: 'not_whitelisted', info };
      }
    }

    return { allowed: true, reason: '', info };
  }

  /**
   * Pure helper to determine if the current YouTube URL should redirect.
   */
  function getRedirectTarget(urlString, filters, feedPageUrl) {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      return null;
    }

    const f = { ...DEFAULT_FILTERS, ...(filters || {}) };

    if (f.blockShorts) {
      const shortsMatch = url.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
      if (shortsMatch?.[1]) {
        return `https://www.youtube.com/watch?v=${encodeURIComponent(shortsMatch[1])}`;
      }
    }

    if (
      f.hideHomeRecommendations &&
      feedPageUrl &&
      url.pathname === '/' &&
      !url.searchParams.has('v') &&
      !url.searchParams.has('search_query')
    ) {
      return feedPageUrl;
    }

    return null;
  }

  root.CleanTubeContent = {
    getRedirectTarget,
    extractChannelRefFromHref,
    buildFilterMatchers,
    shouldHideVideoCard,
    isChannelPageAllowed,
    decodeChannelsFromRaw
  };

  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof chrome === 'undefined' ||
    !chrome.storage
  ) {
    return;
  }

  const SELECTORS = root.CleanTubeSelectors || {};
  const FEED_URL = chrome.runtime.getURL('feed/feed.html');
  const DASHBOARD_URL = chrome.runtime.getURL('dashboard/index.html');

  let currentSettings = { channels: [], groups: [], filters: { ...DEFAULT_FILTERS } };
  let currentFeedCache = { videosByChannel: {}, lastFetchedAt: 0 };
