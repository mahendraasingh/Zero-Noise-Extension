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
  let currentMatchers = buildFilterMatchers(currentSettings);
  let sweepScheduled = false;
  let lastRecordedWatchId = '';
  let watchFeedScope = 'all';   // 'all' | 'channel'
  let watchFeedSort = 'newest'; // 'newest' | 'popular'
  let lastWatchRenderKey = '';
  const watchSessionSeed = Math.floor(Math.random() * 100000);

  if (window.location.pathname === '/' && !window.location.search.includes('v=')) {
    document.documentElement.classList.add('ct-pending-home');
  }

  function applyRootClasses(filters) {
    const html = document.documentElement;
    if (!html) return;
    html.classList.remove('ct-pending-home');
    html.classList.toggle('ct-block-shorts', Boolean(filters.blockShorts));
    html.classList.toggle('ct-hide-home-recs', Boolean(filters.hideHomeRecommendations));
    html.classList.toggle('ct-hide-sidebar', Boolean(filters.hideRelatedSidebar));
    html.classList.toggle('ct-hide-comments', Boolean(filters.hideComments));
    html.classList.toggle('ct-hide-endscreens', Boolean(filters.hideEndScreens));
    html.classList.toggle('ct-hide-autoplay', Boolean(filters.disableAutoplay));
    html.classList.toggle('ct-hide-bell', Boolean(filters.hideNotificationBell));
    html.classList.toggle('ct-hide-explore', Boolean(filters.hideExploreTrending));
  }

  function checkAndRedirect() {
    const target = getRedirectTarget(window.location.href, currentMatchers.filters, FEED_URL);
    if (target && target !== window.location.href) {
      window.location.replace(target);
      return true;
    }
    return false;
  }

  function hideMatchingElements(selectorList) {
    if (!Array.isArray(selectorList) || selectorList.length === 0) return;
    for (const sel of selectorList) {
      try {
        const nodes = document.querySelectorAll(sel);
        for (const node of nodes) {
          node.classList.add('ct-hidden');
        }
      } catch {
        // Ignore unsupported pseudo-selectors gracefully
      }
    }
  }

  function extractCardInfo(card) {
    let title = '';
    for (const sel of SELECTORS.videoTitleInCard || []) {
      const el = card.querySelector(sel);
      if (el?.textContent?.trim()) {
        title = el.textContent.trim();
        break;
      }
    }

    let channelId = '';
    let handle = '';
    for (const sel of SELECTORS.channelLinkInCard || []) {
      const link = card.querySelector(sel);
      const href = link?.getAttribute('href');
      if (href) {
        const ref = extractChannelRefFromHref(href);
        if (ref.channelId) channelId = ref.channelId;
        if (ref.handle) handle = ref.handle;
        if (channelId || handle) break;
      }
    }

    // For ytd-channel-renderer on search pages, check the main channel link too
    if (!channelId && !handle && card.tagName.toLowerCase() === 'ytd-channel-renderer') {
      const mainLink = card.querySelector('a#main-link');
      const ref = extractChannelRefFromHref(mainLink?.getAttribute('href') || '');
      channelId = ref.channelId;
      handle = ref.handle;
    }

    let channelName = '';
    for (const sel of SELECTORS.channelNameInCard || []) {
      const el = card.querySelector(sel);
      if (el?.textContent?.trim()) {
        channelName = el.textContent.trim();
        break;
      }
    }

    return { title, channelId, handle, channelName };
  }

  function upsertBanner(id, anchorParent, insertBeforeNode, htmlText, linkHref, linkLabel) {
    if (!anchorParent) return;
    let banner = document.getElementById(id);
    if (!banner) {
      banner = document.createElement('div');
      banner.id = id;
      banner.className = 'ct-banner';
      if (insertBeforeNode && insertBeforeNode.parentElement === anchorParent) {
        anchorParent.insertBefore(banner, insertBeforeNode);
      } else {
        anchorParent.prepend(banner);
      }
    }

    banner.replaceChildren();
    const msgWrap = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = '[Zero Noise] ';
    msgWrap.appendChild(strong);
    msgWrap.appendChild(document.createTextNode(htmlText));
    banner.appendChild(msgWrap);

    if (linkHref && linkLabel) {
      const a = document.createElement('a');
      a.className = 'ct-banner-link';
      a.href = linkHref;
      a.textContent = linkLabel;
      banner.appendChild(a);
    }
  }

  function removeBanner(id) {
    document.getElementById(id)?.remove();
  }

  function enforceSearchFiltering() {
    if (window.location.pathname !== '/results') {
      removeBanner('ct-search-banner');
      return;
    }

    const searchRoot = document.querySelector('ytd-search');
    if (!searchRoot) return;

    if (currentMatchers.whitelistOnlyMode) {
      hideMatchingElements(SELECTORS.searchShelvesToHideInWhitelist);
    }

    const cardSelector = (SELECTORS.videoRenderers || []).join(', ');
    if (!cardSelector) return;

    const cards = searchRoot.querySelectorAll(cardSelector);
    let total = 0;
    let shown = 0;

    for (const card of cards) {
      if (card.parentElement?.closest('.ct-hidden')) continue;
      total += 1;
      const info = extractCardInfo(card);
      const hide = shouldHideVideoCard(info, currentMatchers, {
        applyWhitelist: currentMatchers.whitelistOnlyMode
      });
      card.classList.toggle('ct-hidden', hide);
      if (!hide) shown += 1;
    }

    if (currentMatchers.whitelistOnlyMode) {
      const container =
        document.querySelector(SELECTORS.searchResultsRoot) ||
        searchRoot.querySelector('#contents') ||
        searchRoot;
      upsertBanner(
        'ct-search-banner',
        container,
        container.firstElementChild,
        `Whitelist mode active — showing ${shown} of ${total} results from allowed channels.`,
        DASHBOARD_URL,
        '[manage channels]'
      );
    } else {
      removeBanner('ct-search-banner');
    }
  }

  function enforceChannelPageFiltering() {
    const path = window.location.pathname;
    const isChannelRoute = /^\/(@[^/]+|channel\/UC[A-Za-z0-9_-]{22}|c\/[^/]+|user\/[^/]+)/.test(path);
    if (!isChannelRoute) {
      removeBanner('ct-channel-banner');
      return;
    }

    const browse = document.querySelector(SELECTORS.channelPageRoot || 'ytd-browse[page-subtype="channels"]');
    if (!browse) return;

    const metaChannelId = document.querySelector('meta[itemprop="identifier"]')?.getAttribute('content') || '';
    const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
    const verdict = isChannelPageAllowed(
      {
        pathname: path,
        metaChannelId,
        canonicalHref,
        pageTitle: document.title
      },
      currentMatchers
    );

    const contentContainer = browse.querySelector(
      SELECTORS.channelPageVideos || '#primary, ytd-two-column-browse-results-renderer'
    );

    if (!verdict.allowed) {
      if (contentContainer) {
        contentContainer.classList.add('ct-hidden');
      }
      const msg =
        verdict.reason === 'blocked'
          ? 'This channel is on your Blocked Channels list.'
          : 'Whitelist-only mode is active and this channel is not in your allowed channels.';
      upsertBanner('ct-channel-banner', browse, browse.firstElementChild, msg, FEED_URL, 'Back to Zero Noise');
      return;
    }

    if (contentContainer) {
      contentContainer.classList.remove('ct-hidden');
    }
    removeBanner('ct-channel-banner');
  }

  function enforceGeneralCardFiltering() {
    if (window.location.pathname === '/results') return;

    const cardSelector = (SELECTORS.videoRenderers || []).join(', ');
    if (!cardSelector) return;

    const applyWhitelist =
      currentMatchers.whitelistOnlyMode && window.location.pathname === '/watch';

    const cards = document.querySelectorAll(cardSelector);
    for (const card of cards) {
      const info = extractCardInfo(card);
      const hide = shouldHideVideoCard(info, currentMatchers, { applyWhitelist });
      if (hide) {
        card.classList.add('ct-hidden');
      }
    }
  }

  function formatCompactViews(views) {
    if (!Number.isFinite(views) || views < 0) return '';
    if (views >= 1e9) return `${(views / 1e9).toFixed(1).replace(/\.0$/, '')}B views`;
    if (views >= 1e6) return `${(views / 1e6).toFixed(1).replace(/\.0$/, '')}M views`;
    if (views >= 1e3) return `${(views / 1e3).toFixed(views >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K views`;
    return `${views} views`;
  }

  function formatRelTime(timestampMs) {
    if (!timestampMs || !Number.isFinite(timestampMs)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
    if (sec < 60) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const d = Math.floor(hr / 24);
    if (d < 7) return `${d}d ago`;
    const w = Math.floor(d / 7);
    if (d < 30) return `${w}w ago`;
    const mo = Math.floor(d / 30);
    if (mo < 12) return `${mo}mo ago`;
    return `${Math.floor(d / 365)}y ago`;
  }

  function formatDur(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
