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
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  function getWatchPageOwnerChannelId() {
    const ownerLink = document.querySelector(
      'ytd-video-owner-renderer a[href*="/channel/"], ytd-video-owner-renderer a[href*="/@"]'
    );
    const href = ownerLink?.getAttribute('href') || '';
    const ref = extractChannelRefFromHref(href);
    if (ref.channelId) return ref.channelId;
    if (ref.handle) {
      const ch = (currentSettings.channels || []).find(
        (c) => (c.handle || '').toLowerCase() === ref.handle
      );
      if (ch) return ch.id;
    }
    return '';
  }

  function buildSidebarSortedVideos(currentVideoId, currentChannelId) {
    const channels = currentSettings.channels || [];
    const groups = currentSettings.groups || [];
    const enabledGroups = new Set(groups.filter((g) => g.enabled !== false).map((g) => g.id));
    const useChannelScope = watchFeedScope === 'channel' && Boolean(currentChannelId);
    const items = [];

    for (const ch of channels) {
      if (currentMatchers.blockedIds.has(ch.id)) continue;
      if (useChannelScope && ch.id !== currentChannelId) continue;
      const chGroup = ch.group || 'uncategorized';
      if (!useChannelScope && enabledGroups.size > 0 && !enabledGroups.has(chGroup)) continue;

      const list = currentFeedCache?.videosByChannel?.[ch.id] || [];
      for (const v of list) {
        if (!v?.id || v.id === currentVideoId) continue;
        if (currentMatchers.filters.blockShorts && v.isShort) continue;
        const titleLower = (v.title || '').toLowerCase();
        if (
          currentMatchers.keywords.length > 0 &&
          currentMatchers.keywords.some((kw) => titleLower.includes(kw))
        ) {
          continue;
        }
        items.push({
          ...v,
          channelName: ch.name || v.channelName || ch.id
        });
      }
    }

    if (watchFeedSort === 'popular') {
      items.sort((a, b) => {
        const diff = (b.views || 0) - (a.views || 0);
        return diff !== 0 ? diff : (b.publishedMs || 0) - (a.publishedMs || 0);
      });
    } else {
      items.sort((a, b) => (b.publishedMs || 0) - (a.publishedMs || 0));
    }

    return items.slice(0, 24);
  }

  function renderCleanTubeWatchFeed(secondary, force = false) {
    const host = secondary.querySelector('#secondary-inner') || secondary;
    if (!host) return;

    const currentVideoId = new URLSearchParams(window.location.search).get('v') || '';
    const currentChannelId = getWatchPageOwnerChannelId();
    const renderKey = `${currentVideoId}|${currentChannelId}|${watchFeedScope}|${watchFeedSort}|${currentFeedCache?.lastFetchedAt || 0}|${(currentSettings.channels || []).length}|${currentMatchers.filters.randomFrameThumbnails !== false}`;

    let box = document.getElementById('ct-watch-feed');
    if (box && !force && lastWatchRenderKey === renderKey) {
      return;
    }
    lastWatchRenderKey = renderKey;

    if (!box) {
      box = document.createElement('div');
      box.id = 'ct-watch-feed';
      box.className = 'ct-watch-feed';
      const related = host.querySelector('#related, ytd-watch-next-secondary-results-renderer');
      if (related) {
        host.insertBefore(box, related);
      } else {
        host.appendChild(box);
      }
    }

    box.replaceChildren();

    const head = document.createElement('div');
    head.className = 'ct-watch-head';
    const title = document.createElement('h2');
    title.className = 'ct-watch-title';
    title.textContent = 'Your Feed';
    const homeLink = document.createElement('a');
    homeLink.className = 'ct-watch-home-link';
    homeLink.href = FEED_URL;
    homeLink.textContent = 'Open Zero Noise';
    head.appendChild(title);
    head.appendChild(homeLink);
    box.appendChild(head);

    const chips = document.createElement('div');
    chips.className = 'ct-watch-chips';
    const chipDefs = [
      { label: 'All channels', active: watchFeedScope === 'all', onClick: () => { watchFeedScope = 'all'; renderCleanTubeWatchFeed(secondary, true); } },
      { label: 'This channel', active: watchFeedScope === 'channel', onClick: () => { watchFeedScope = 'channel'; renderCleanTubeWatchFeed(secondary, true); } },
      { label: 'Latest', active: watchFeedSort === 'newest', onClick: () => { watchFeedSort = 'newest'; renderCleanTubeWatchFeed(secondary, true); } },
      { label: 'Popular', active: watchFeedSort === 'popular', onClick: () => { watchFeedSort = 'popular'; renderCleanTubeWatchFeed(secondary, true); } }
    ];
    for (const def of chipDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ct-watch-chip${def.active ? ' is-active' : ''}`;
      btn.textContent = def.label;
      btn.addEventListener('click', def.onClick);
      chips.appendChild(btn);
    }
    box.appendChild(chips);

    const list = document.createElement('div');
    list.className = 'ct-watch-list';
    const videos = buildSidebarSortedVideos(currentVideoId, currentChannelId);

    if (videos.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ct-watch-empty';
      const isSubscribed = Boolean(
        currentChannelId && (currentSettings.channels || []).some((c) => c.id === currentChannelId)
      );
      empty.textContent =
        watchFeedScope === 'channel'
          ? isSubscribed
            ? 'No cached videos found for this channel. Open Zero Noise to refresh.'
            : 'This channel is not in your subscribed list. Switch to All channels.'
          : 'No videos available yet. Open Zero Noise to refresh your feed.';
      list.appendChild(empty);
      box.appendChild(list);
      return;
    }

    const useRandomFrame = currentMatchers.filters.randomFrameThumbnails !== false;

    for (const v of videos) {
      const card = document.createElement('a');
      card.className = 'ct-watch-card';
      card.href = `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`;

      const thumb = document.createElement('div');
      thumb.className = 'ct-watch-thumb';
      const img = document.createElement('img');
      img.alt = v.title || '';
      img.loading = 'lazy';

      const originalThumb =
        v.thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/hqdefault.jpg`;
      if (useRandomFrame) {
        let h = 0;
        const s = `${v.id}:${watchSessionSeed}`;
        for (let i = 0; i < s.length; i++) {
          h = ((h << 5) - h + s.charCodeAt(i)) | 0;
        }
        const frame = (Math.abs(h) % 3) + 1;
        const candidates = [
          `https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/hq${frame}.jpg`,
          `https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/${frame}.jpg`,
          originalThumb
        ];
        let step = 0;
        img.src = candidates[0];
        img.addEventListener('error', () => {
          step += 1;
          if (step < candidates.length) img.src = candidates[step];
        });
      } else {
        img.src = originalThumb;
      }
      thumb.appendChild(img);

      const durText = formatDur(v.durationSeconds);
      if (durText) {
        const dur = document.createElement('span');
        dur.className = 'ct-watch-dur';
        dur.textContent = durText;
        thumb.appendChild(dur);
      }

      const info = document.createElement('div');
      info.className = 'ct-watch-info';
      const vt = document.createElement('div');
      vt.className = 'ct-watch-video-title';
      vt.textContent = v.title || '';
      const ch = document.createElement('div');
      ch.className = 'ct-watch-channel';
      ch.textContent = v.channelName || '';

      const metaParts = [];
      const viewsStr = formatCompactViews(v.views);
      if (viewsStr) metaParts.push(viewsStr);
      const timeStr = v.publishedText || formatRelTime(v.publishedMs);
      if (timeStr) metaParts.push(timeStr);
      const meta = document.createElement('div');
      meta.className = 'ct-watch-meta';
      meta.textContent = metaParts.join(' · ');

      info.appendChild(vt);
      info.appendChild(ch);
      info.appendChild(meta);

      card.appendChild(thumb);
      card.appendChild(info);
      list.appendChild(card);
    }

    box.appendChild(list);
  }

  function enforceWatchSidebar() {
    if (window.location.pathname !== '/watch') {
      document.getElementById('ct-watch-feed')?.remove();
      return;
    }

    const secondary = SELECTORS.watchSecondary
      ? document.querySelector(SELECTORS.watchSecondary)
      : null;
    if (!secondary) return;

    if (!currentMatchers.filters.hideRelatedSidebar) {
      secondary.classList.remove('ct-hidden');
      document.getElementById('ct-watch-feed')?.remove();
      return;
    }

    // Keep #secondary visible so CleanTube's sorted feed renders in place of YouTube's #related
    secondary.classList.remove('ct-hidden');
    renderCleanTubeWatchFeed(secondary);
  }

  function enforceDisableAutoplay() {
    if (!currentMatchers.filters.disableAutoplay || window.location.pathname !== '/watch') return;
    if (!SELECTORS.autoplayButton) return;
    const btn = document.querySelector(SELECTORS.autoplayButton);
    if (btn instanceof HTMLElement) {
      btn.click();
    }
  }

  function recordCurrentWatchVideo() {
    if (window.location.pathname !== '/watch') return;
    const videoId = new URLSearchParams(window.location.search).get('v');
    if (!videoId || videoId === lastRecordedWatchId) return;
    lastRecordedWatchId = videoId;
    try {
      chrome.runtime.sendMessage({
        type: 'SET_WATCHED',
        videoId,
        watched: true
      });
    } catch {
      // Ignore if context invalidated
    }
  }

  function rewriteThumbnailsToRandomFrames() {
    const enabled = currentMatchers.filters.randomFrameThumbnails !== false;
    const imgs = document.querySelectorAll('ytd-thumbnail img, yt-thumbnail-view-model img, img.yt-core-image');

    if (!enabled) {
      for (const img of imgs) {
        if (img.dataset.ctOrigSrc) {
          img.src = img.dataset.ctOrigSrc;
          delete img.dataset.ctOrigSrc;
          delete img.dataset.ctFrameDone;
        }
      }
      return;
    }

    for (const img of imgs) {
      if (img.dataset.ctFrameDone) continue;
      const src = img.getAttribute('src') || img.src || '';
      const match = src.match(/^https:\/\/i\d*\.ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/(?!hq[123]\.|[123]\.)/i);
      if (!match?.[1]) continue;

      const videoId = match[1];
      let hash = 0;
      for (let i = 0; i < videoId.length; i++) {
        hash = ((hash << 5) - hash + videoId.charCodeAt(i)) | 0;
      }
      const frame = (Math.abs(hash) % 3) + 1;

      img.dataset.ctOrigSrc = src;
      img.dataset.ctFrameDone = '1';
      img.addEventListener(
        'error',
        () => {
          if (img.dataset.ctOrigSrc) {
            img.src = img.dataset.ctOrigSrc;
          }
        },
        { once: true }
      );
      img.src = `https://i.ytimg.com/vi/${videoId}/hq${frame}.jpg`;
    }
  }

  function runDomSweep() {
    sweepScheduled = false;
    if (!document.body) return;

    if (currentMatchers.filters.blockShorts) {
      hideMatchingElements(SELECTORS.shortsShelves);
      hideMatchingElements(SELECTORS.shortsItems);
      hideMatchingElements(SELECTORS.shortsNavEntries);
    }

    if (currentMatchers.filters.hideExploreTrending) {
      hideMatchingElements(SELECTORS.exploreLinks);
    }

    enforceWatchSidebar();
    enforceDisableAutoplay();
    enforceSearchFiltering();
    enforceChannelPageFiltering();
    enforceGeneralCardFiltering();
    rewriteThumbnailsToRandomFrames();
    recordCurrentWatchVideo();
  }

  function scheduleSweep() {
    if (sweepScheduled) return;
    sweepScheduled = true;
    requestAnimationFrame(runDomSweep);
  }

  async function loadSettings() {
    try {
      const [raw, localRaw] = await Promise.all([
        chrome.storage.sync.get(null),
        chrome.storage.local.get(['feedCache'])
      ]);
      currentSettings = {
        channels: decodeChannelsFromRaw(raw),
        groups: Array.isArray(raw?.groups) ? raw.groups : [],
        filters: {
          ...DEFAULT_FILTERS,
          ...(raw?.filters && typeof raw.filters === 'object' ? raw.filters : {})
        }
      };
      currentFeedCache = localRaw?.feedCache || { videosByChannel: {}, lastFetchedAt: 0 };
    } catch {
      currentSettings = { channels: [], groups: [], filters: { ...DEFAULT_FILTERS } };
    }

    currentMatchers = buildFilterMatchers(currentSettings);
    applyRootClasses(currentMatchers.filters);
    if (!checkAndRedirect()) {
      scheduleSweep();
    }
  }

  const observer = new MutationObserver(() => {
    scheduleSweep();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src']
  });

  window.addEventListener('yt-navigate-finish', () => {
    if (!checkAndRedirect()) {
      scheduleSweep();
    }
  });

  window.addEventListener('yt-page-data-updated', () => {
    if (!checkAndRedirect()) {
      scheduleSweep();
    }
  });

  window.addEventListener('popstate', () => {
    if (!checkAndRedirect()) {
      scheduleSweep();
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.feedCache) {
      currentFeedCache = changes.feedCache.newValue || { videosByChannel: {}, lastFetchedAt: 0 };
      scheduleSweep();
      return;
    }
    if (areaName !== 'sync') return;
    document.querySelectorAll('.ct-hidden').forEach((el) => el.classList.remove('ct-hidden'));
    loadSettings();
  });

  loadSettings();
})(typeof globalThis !== 'undefined' ? globalThis : this);
