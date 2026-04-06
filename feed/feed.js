/**
 * YouTube-style custom feed controller for CleanTube.
 * Pure helpers live in `utils/feedUtils.js` and are re-exported here for convenience.
 */
import {
  formatRelativeTime,
  formatDuration,
  formatViews,
  getVideoFrameIndex,
  applyThumbnailImage,
  buildFeedItems
} from '../utils/feedUtils.js';
import { fetchAllChannelFeeds, searchYouTubeVideos } from '../utils/rss.js';
import { saveFeedCache } from '../utils/storage.js';

export {
  formatRelativeTime,
  formatDuration,
  formatViews,
  getVideoFrameIndex,
  applyThumbnailImage,
  buildFeedItems
};

if (
  typeof document !== 'undefined' &&
  document.getElementById('feedContainer') &&
  typeof chrome !== 'undefined' &&
  chrome.runtime
) {
  const els = {
    layout: document.querySelector('.layout'),
    menuToggleBtn: document.getElementById('menuToggleBtn'),
    brandHomeLink: document.getElementById('brandHomeLink'),
    searchForm: document.getElementById('searchForm'),
    searchInput: document.getElementById('searchInput'),
    thumbnailToggleBtn: document.getElementById('thumbnailToggleBtn'),
    thumbnailToggleLabel: document.getElementById('thumbnailToggleLabel'),
    refreshBtn: document.getElementById('refreshBtn'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    navHomeBtn: document.getElementById('navHomeBtn'),
    navLikedBtn: document.getElementById('navLikedBtn'),
    navHistoryBtn: document.getElementById('navHistoryBtn'),
    navWatchLaterBtn: document.getElementById('navWatchLaterBtn'),
    sidebarChannels: document.getElementById('sidebarChannels'),
    sidebarCategories: document.getElementById('sidebarCategories'),
    channelHeader: document.getElementById('channelHeader'),
    channelHeaderAvatarWrap: document.getElementById('channelHeaderAvatarWrap'),
    channelHeaderName: document.getElementById('channelHeaderName'),
    channelHeaderMeta: document.getElementById('channelHeaderMeta'),
    channelExternalLink: document.getElementById('channelExternalLink'),
    channelTabLatest: document.getElementById('channelTabLatest'),
    channelTabPopular: document.getElementById('channelTabPopular'),
    chipBar: document.getElementById('chipBar'),
    chipList: document.getElementById('chipList'),
    filtersDrawerBtn: document.getElementById('filtersDrawerBtn'),
    filtersDrawer: document.getElementById('filtersDrawer'),
    hideWatchedCheckbox: document.getElementById('hideWatchedCheckbox'),
    sortSelect: document.getElementById('sortSelect'),
    viewSelect: document.getElementById('viewSelect'),
    markAllWatchedBtn: document.getElementById('markAllWatchedBtn'),
    syncStatus: document.getElementById('syncStatus'),
    errorBanner: document.getElementById('errorBanner'),
    feedContainer: document.getElementById('feedContainer')
  };

  const urlParams = new URLSearchParams(window.location.search);

  let state = {
    settings: null,
    cache: { videosByChannel: {}, errors: {}, lastFetchedAt: 0 },
    watchedMap: {},
    likedMap: {},
    watchLaterMap: {},
    navMode: 'home',       // 'home' | 'history' | 'liked' | 'watchLater'
    selectedChannelId: urlParams.get('channel') || '',
    groupFilter: 'all',
    searchQuery: urlParams.get('q') || '',
    hideWatched: !urlParams.get('channel'),
    sortOverride: '',
    enrichedChannels: new Set(),
    sessionSeed: Math.floor(Math.random() * 100000),
    youtubeSearch: {
      active: false,
      query: '',
      loading: false,
      error: '',
      videos: [],
      sort: 'relevance'
    }
  };

  if (state.searchQuery) {
    els.searchInput.value = state.searchQuery;
  }
  if (!state.hideWatched) {
    els.hideWatchedCheckbox.checked = false;
  }

  const PAGE_SIZE = 36;
  let currentRenderedItems = [];
  let visibleLimit = PAGE_SIZE;
  let loadMoreObserver = null;

  function sendMessage(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error(response?.error || 'Request failed.'));
          return;
        }
        resolve(response);
      });
    });
  }

  function applyTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', mode);
  }

  function createAvatarEl(channel, sizeClass, fallbackClass) {
    const makeFallback = () => {
      const span = document.createElement('span');
      span.className = fallbackClass;
      const letter = (channel?.name || channel?.handle || 'C')
        .replace(/^@/, '')
        .charAt(0)
        .toUpperCase();
      span.textContent = letter || 'C';
      return span;
    };

    if (!channel?.avatar) {
      return makeFallback();
    }

    const img = document.createElement('img');
    img.className = sizeClass;
    img.src = channel.avatar;
    img.alt = channel.name || '';
    img.loading = 'lazy';
    img.addEventListener('error', () => img.replaceWith(makeFallback()));
    return img;
  }

  function getActiveSingleChannel() {
    const channels = state.settings?.channels || [];
    if (state.navMode !== 'home') return null;
    if (state.selectedChannelId) {
      return channels.find((c) => c.id === state.selectedChannelId) || null;
    }
    if (channels.length === 1) {
      return channels[0];
    }
    return null;
  }

  async function ensureSingleChannelEnriched(channel) {
    if (!channel || state.enrichedChannels.has(channel.id)) return;
    state.enrichedChannels.add(channel.id);
    try {
      const res = await sendMessage({
        type: 'GET_CHANNEL_VIDEOS',
        channelId: channel.id
      });
      if (res.cache) {
        state.cache = res.cache;
        renderAll();
      }
    } catch {
      // Keep cached RSS videos silently
    }
  }

  function clearYouTubeSearch({ keepInput = false } = {}) {
    state.youtubeSearch = {
      active: false,
      query: '',
      loading: false,
      error: '',
      videos: [],
      sort: 'relevance'
    };
    if (!keepInput) {
      state.searchQuery = '';
      els.searchInput.value = '';
    }
    if (window.location?.search) {
      window.history?.replaceState?.(null, '', 'feed.html');
    }
  }

  async function runYouTubeSearch(rawQuery) {
    const clean = String(rawQuery || '').trim();
    if (!clean) {
      clearYouTubeSearch();
      renderAll();
      return;
    }

    state.searchQuery = clean;
    els.searchInput.value = clean;
    window.history?.replaceState?.(null, '', `feed.html?q=${encodeURIComponent(clean)}`);
    state.navMode = 'home';
    state.selectedChannelId = '';
    state.groupFilter = 'all';
    state.youtubeSearch = {
      active: true,
      query: clean,
      loading: true,
      error: '',
      videos: [],
      sort: 'relevance'
    };
    renderAll();

    try {
      const res = await sendMessage({ type: 'SEARCH_YOUTUBE', query: clean });
      if (!state.youtubeSearch.active || state.youtubeSearch.query !== clean) return;
      let videos = Array.isArray(res.videos) ? res.videos : [];
      if (videos.length === 0) {
        try {
          const direct = await searchYouTubeVideos(clean);
          if (direct.length > 0) {
            videos = direct;
          }
        } catch {
          // Keep empty result
        }
      }
      state.youtubeSearch = {
        active: true,
        query: clean,
        loading: false,
        error: '',
        videos,
        sort: state.youtubeSearch.sort || 'relevance'
      };
      renderAll();
    } catch (err) {
      if (!state.youtubeSearch.active || state.youtubeSearch.query !== clean) return;
      try {
        const direct = await searchYouTubeVideos(clean);
        state.youtubeSearch = {
          active: true,
          query: clean,
          loading: false,
          error: '',
          videos: direct,
          sort: state.youtubeSearch.sort || 'relevance'
        };
      } catch {
        state.youtubeSearch = {
          active: true,
          query: clean,
          loading: false,
          error: err.message || 'Search failed.',
          videos: [],
          sort: 'relevance'
        };
      }
      renderAll();
    }
  }

  function selectHome() {
    clearYouTubeSearch();
    state.navMode = 'home';
    state.selectedChannelId = '';
    state.groupFilter = 'all';
    state.sortOverride = '';
    renderAll();
  }

  function selectChannel(channelId) {
    clearYouTubeSearch();
    state.navMode = 'home';
    state.selectedChannelId = channelId;
    state.groupFilter = 'all';
    state.hideWatched = false;
    els.hideWatchedCheckbox.checked = false;
    if (state.sortOverride === 'byChannel') {
      state.sortOverride = 'newest';
    }
    renderAll();
  }

  function openChannelFromCard(channel) {
    if (!channel?.id) return;
    const isSubscribed = (state.settings?.channels || []).some((c) => c.id === channel.id);
    if (isSubscribed) {
      selectChannel(channel.id);
    } else {
      window.open(
        `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`,
        '_blank',
        'noopener,noreferrer'
      );
    }
  }

  function renderSidebar() {
    const channels = state.settings?.channels || [];
    const groups = state.settings?.groups || [];
    const activeSingle = getActiveSingleChannel();

    els.navHomeBtn.classList.toggle(
      'active',
      state.navMode === 'home' && !state.selectedChannelId && state.groupFilter === 'all' && !state.youtubeSearch.active
    );
    els.navLikedBtn.classList.toggle('active', state.navMode === 'liked' && !state.youtubeSearch.active);
    els.navHistoryBtn.classList.toggle('active', state.navMode === 'history' && !state.youtubeSearch.active);
    els.navWatchLaterBtn.classList.toggle('active', state.navMode === 'watchLater' && !state.youtubeSearch.active);

    els.sidebarChannels.replaceChildren();
    for (const ch of channels) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nav-item${!state.youtubeSearch.active && activeSingle?.id === ch.id && state.selectedChannelId === ch.id ? ' active' : ''}`;
      btn.appendChild(createAvatarEl(ch, 'nav-avatar', 'nav-avatar-fallback'));
      const nameSpan = document.createElement('span');
      nameSpan.textContent = ch.name || ch.id;
      btn.appendChild(nameSpan);
      btn.addEventListener('click', () => selectChannel(ch.id));
      els.sidebarChannels.appendChild(btn);
    }

    els.sidebarCategories.replaceChildren();
    for (const group of groups) {
      if (group.enabled === false) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nav-item${!state.youtubeSearch.active && state.navMode === 'home' && !state.selectedChannelId && state.groupFilter === group.id ? ' active' : ''}`;
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>`;
      const span = document.createElement('span');
      span.textContent = group.name;
      btn.appendChild(span);
      btn.addEventListener('click', () => {
        clearYouTubeSearch();
        state.navMode = 'home';
        state.selectedChannelId = '';
        state.groupFilter = group.id;
        renderAll();
      });
      els.sidebarCategories.appendChild(btn);
    }
  }

  function renderChips() {
    if (state.youtubeSearch.active) {
      els.chipBar.hidden = false;
      els.chipList.replaceChildren();
      const makeSearchChip = (label, isActive, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chip${isActive ? ' active' : ''}`;
        btn.textContent = label;
        btn.addEventListener('click', onClick);
        return btn;
      };
      els.chipList.appendChild(
        makeSearchChip('Back to Feed', false, () => {
          clearYouTubeSearch();
          renderAll();
        })
      );
      els.chipList.appendChild(
        makeSearchChip('Relevance', state.youtubeSearch.sort === 'relevance', () => {
          state.youtubeSearch.sort = 'relevance';
          renderAll();
        })
      );
      els.chipList.appendChild(
        makeSearchChip('Latest', state.youtubeSearch.sort === 'newest', () => {
          state.youtubeSearch.sort = 'newest';
          renderAll();
        })
      );
      els.chipList.appendChild(
        makeSearchChip('Popular', state.youtubeSearch.sort === 'popular', () => {
          state.youtubeSearch.sort = 'popular';
          renderAll();
        })
      );
      return;
    }

    const activeSingle = getActiveSingleChannel();
    if (activeSingle || state.navMode !== 'home') {
      els.chipBar.hidden = Boolean(activeSingle);
      if (activeSingle) return;
    } else {
      els.chipBar.hidden = false;
    }

    const groups = (state.settings?.groups || []).filter((g) => g.enabled !== false);
    const activeSort = state.sortOverride || state.settings?.feed?.sortOrder || 'newest';

    els.chipList.replaceChildren();

    const makeChip = (label, isActive, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip${isActive ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      return btn;
    };

    if (state.navMode === 'history') {
      els.chipList.appendChild(makeChip('History', true, () => {}));
      return;
    }
    if (state.navMode === 'liked') {
      els.chipList.appendChild(makeChip('Liked videos', true, () => {}));
      return;
    }
    if (state.navMode === 'watchLater') {
      els.chipList.appendChild(makeChip('Watch later', true, () => {}));
      return;
    }

    if (state.searchQuery.trim()) {
      els.chipList.appendChild(
        makeChip(`Search YouTube for "${state.searchQuery.trim()}"`, false, () => {
          runYouTubeSearch(state.searchQuery);
        })
      );
    }

    els.chipList.appendChild(
      makeChip('All', state.groupFilter === 'all' && activeSort !== 'popular', () => {
        state.groupFilter = 'all';
        state.sortOverride = 'newest';
        renderAll();
      })
    );

    els.chipList.appendChild(
      makeChip('Latest', activeSort === 'newest' && state.groupFilter === 'all', () => {
        state.sortOverride = 'newest';
        renderAll();
      })
    );

    els.chipList.appendChild(
      makeChip('Popular', activeSort === 'popular', () => {
        state.sortOverride = 'popular';
        renderAll();
      })
    );

    for (const g of groups) {
      if (g.id === 'uncategorized') continue;
      els.chipList.appendChild(
        makeChip(g.name, state.groupFilter === g.id, () => {
          state.groupFilter = g.id;
          renderAll();
        })
      );
    }
  }

  function renderChannelHeader(channel, videoCount) {
    if (!channel) {
      els.channelHeader.hidden = true;
      return;
    }

    els.channelHeader.hidden = false;
    els.channelHeaderAvatarWrap.replaceChildren(
      createAvatarEl(channel, 'channel-header-avatar', 'channel-header-avatar-fallback')
    );
    els.channelHeaderName.textContent = channel.name || channel.id;

    const metaParts = [];
    if (channel.handle) metaParts.push(channel.handle);
    metaParts.push(`${videoCount} ${videoCount === 1 ? 'video' : 'videos'}`);
    els.channelHeaderMeta.textContent = metaParts.join(' · ');
    els.channelExternalLink.href = `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`;

    const activeSort = state.sortOverride || state.settings?.feed?.sortOrder || 'newest';
    const isPopular = activeSort === 'popular';
    els.channelTabLatest.classList.toggle('active', !isPopular);
    els.channelTabPopular.classList.toggle('active', isPopular);
  }

  function renderErrors() {
    const errorEntries = Object.values(state.cache?.errors || {});
    if (errorEntries.length === 0) {
      els.errorBanner.hidden = true;
      els.errorBanner.textContent = '';
      return;
    }

    els.errorBanner.hidden = false;
    const totalChannels = state.settings?.channels?.length || 0;
    const hasAnyVideos = Object.values(state.cache?.videosByChannel || {}).some(
      (list) => Array.isArray(list) && list.length > 0
    );

    if (!hasAnyVideos && totalChannels > 0 && errorEntries.length >= totalChannels) {
      els.errorBanner.textContent =
        'Unable to reach YouTube RSS feeds. Check your internet connection or VPN and click Refresh.';
      return;
    }

    if (errorEntries.length > 3) {
      const sample = errorEntries
        .slice(0, 3)
        .map((e) => e.channelName)
        .join(', ');
      els.errorBanner.textContent = `${errorEntries.length} channels could not be refreshed (${sample}, and ${errorEntries.length - 3} more).`;
      return;
    }

    const summary = errorEntries
      .map((e) => `${e.channelName}: ${e.message}`)
      .join(' · ');
    els.errorBanner.textContent = `Some channels could not be refreshed: ${summary}`;
  }

  function createVideoCard(video, channelMap, hideAvatar) {
    const channel = channelMap.get(video.channelId) || {
      id: video.channelId,
      name: video.channelName,
      avatar: video.channelAvatar
    };

    const card = document.createElement('article');
    card.className = `video-card${video.isWatched && state.navMode !== 'history' ? ' is-watched' : ''}`;

    const watchHref = video.watchUrl || `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`;

    const thumbBox = document.createElement('a');
    thumbBox.className = 'thumb-box';
    thumbBox.href = watchHref;
    thumbBox.addEventListener('click', () => markOpenedWatched(video.id));

    const img = document.createElement('img');
    const useRandomFrame = state.settings?.filters?.randomFrameThumbnails !== false;
    applyThumbnailImage(img, video, useRandomFrame, state.sessionSeed);
    img.alt = video.title;
    img.loading = 'lazy';
    thumbBox.appendChild(img);

    const durText = formatDuration(video.durationSeconds);
    if (durText) {
      const dur = document.createElement('span');
      dur.className = 'duration-badge';
      dur.textContent = durText;
      thumbBox.appendChild(dur);
    }

    const watchBtn = document.createElement('button');
    watchBtn.type = 'button';
    watchBtn.className = 'thumb-watch-btn';
    watchBtn.title = video.isWatched ? 'Mark as unwatched' : 'Mark as watched';
    watchBtn.setAttribute('aria-label', watchBtn.title);
    watchBtn.innerHTML = video.isWatched
      ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>'
      : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    watchBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleToggleWatched(video);
    });
    thumbBox.appendChild(watchBtn);

    const isSaved = Boolean(state.watchLaterMap[video.id]);
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = `thumb-watch-btn thumb-save-btn${isSaved ? ' is-saved' : ''}`;
    saveBtn.title = isSaved ? 'Remove from Watch later' : 'Save to Watch later';
    saveBtn.setAttribute('aria-label', saveBtn.title);
    saveBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 15"></polyline></svg>';
    saveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleToggleWatchLater(video);
    });
    thumbBox.appendChild(saveBtn);

    const details = document.createElement('div');
    details.className = 'card-details';

    if (!hideAvatar) {
      const avatarBtn = document.createElement('button');
      avatarBtn.type = 'button';
      avatarBtn.className = 'card-avatar-btn';
      avatarBtn.title = `Open ${channel.name}`;
      avatarBtn.appendChild(createAvatarEl(channel, 'card-avatar', 'card-avatar-fallback'));
      avatarBtn.addEventListener('click', () => openChannelFromCard(channel));
      details.appendChild(avatarBtn);
    }

    const textCol = document.createElement('div');
    textCol.className = 'card-text';

    const titleLink = document.createElement('a');
    titleLink.className = 'card-title';
    titleLink.href = watchHref;
    titleLink.textContent = video.title;
    titleLink.addEventListener('click', () => markOpenedWatched(video.id));
    textCol.appendChild(titleLink);

    if (!hideAvatar) {
      const chBtn = document.createElement('button');
      chBtn.type = 'button';
      chBtn.className = 'card-channel-link';
      chBtn.textContent = video.channelName;
      chBtn.addEventListener('click', () => openChannelFromCard(channel));
      textCol.appendChild(chBtn);
    }

    const metaParts = [];
    const viewsText = formatViews(video.views);
    if (viewsText) metaParts.push(viewsText);
    const timeText = video.publishedText || formatRelativeTime(video.publishedMs);
    if (timeText) metaParts.push(timeText);

    if (metaParts.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'card-meta';
      meta.textContent = metaParts.join(' · ');
      textCol.appendChild(meta);
    }

    details.appendChild(textCol);
    card.appendChild(thumbBox);
    card.appendChild(details);
    return card;
  }

  function renderFeed() {
    const channels = state.settings?.channels || [];
    const channelsCount = channels.length;
    const channelMap = new Map(channels.map((c) => [c.id, c]));
    const activeSingle = getActiveSingleChannel();
    const viewMode = state.settings?.feed?.viewMode === 'list' ? 'list' : 'grid';
    const sortOrder = state.sortOverride || state.settings?.feed?.sortOrder || 'newest';

    els.feedContainer.className = `video-grid${viewMode === 'list' ? ' is-list' : ''}`;
    els.feedContainer.replaceChildren();
    renderErrors();

    if (state.youtubeSearch.active) {
      renderChannelHeader(null, 0);
      if (state.youtubeSearch.loading) {
        els.syncStatus.textContent = `Searching YouTube for "${state.youtubeSearch.query}"...`;
        const loadingBox = document.createElement('div');
        loadingBox.className = 'empty-state';
        const h2 = document.createElement('h2');
        h2.textContent = `Searching YouTube for "${state.youtubeSearch.query}"`;
        const p = document.createElement('p');
        p.textContent = 'Fetching search results...';
        loadingBox.appendChild(h2);
        loadingBox.appendChild(p);
        els.feedContainer.appendChild(loadingBox);
        return;
      }

      if (state.youtubeSearch.error) {
        els.syncStatus.textContent = state.youtubeSearch.error;
        const errBox = document.createElement('div');
        errBox.className = 'empty-state';
        const h2 = document.createElement('h2');
        h2.textContent = 'Search failed';
        const p = document.createElement('p');
        p.textContent = state.youtubeSearch.error;
        errBox.appendChild(h2);
        errBox.appendChild(p);
        els.feedContainer.appendChild(errBox);
        return;
      }

      let searchItems = state.youtubeSearch.videos.map((v) => ({
        ...v,
        isWatched: Boolean(state.watchedMap[v.id])
      }));
      if (state.hideWatched) {
        searchItems = searchItems.filter((v) => !v.isWatched);
      }
      if (state.youtubeSearch.sort === 'newest') {
        searchItems.sort((a, b) => (b.publishedMs || 0) - (a.publishedMs || 0));
      } else if (state.youtubeSearch.sort === 'popular') {
        searchItems.sort((a, b) => (b.views || 0) - (a.views || 0));
      }

      currentRenderedItems = searchItems;
      els.markAllWatchedBtn.disabled = searchItems.every((v) => v.isWatched);
      els.syncStatus.textContent = `YouTube search · ${searchItems.length} results for "${state.youtubeSearch.query}"`;

      if (searchItems.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        const h2 = document.createElement('h2');
        h2.textContent = 'No search results found';
        const p = document.createElement('p');
        p.textContent = `No videos matched "${state.youtubeSearch.query}". Try a different search term.`;
        empty.appendChild(h2);
        empty.appendChild(p);
        els.feedContainer.appendChild(empty);
        return;
      }

      const frag = document.createDocumentFragment();
      for (const video of searchItems) {
        frag.appendChild(createVideoCard(video, channelMap, false));
      }
      els.feedContainer.appendChild(frag);
      return;
    }

    if (channelsCount === 0) {
      renderChannelHeader(null, 0);
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h2 = document.createElement('h2');
      h2.textContent = 'No channels added yet';
      const p = document.createElement('p');
      p.textContent = 'Add the YouTube channels you want to follow in Settings to build your feed.';
      const cta = document.createElement('a');
      cta.className = 'cta-btn';
      cta.href = '../dashboard/index.html';
      cta.textContent = 'Add channels';
      empty.appendChild(h2);
      empty.appendChild(p);
      empty.appendChild(cta);
      els.feedContainer.appendChild(empty);
      els.syncStatus.textContent = 'No channels configured';
      return;
    }

    if (activeSingle) {
      ensureSingleChannelEnriched(activeSingle);
    }

    const items = buildFeedItems({
      settings: state.settings,
      cache: state.cache,
      watchedMap: state.watchedMap,
      likedMap: state.likedMap,
      watchLaterMap: state.watchLaterMap,
      groupFilter: state.groupFilter,
      channelFilter: activeSingle?.id || '',
      navMode: state.navMode,
      sortOverride: state.sortOverride,
      searchQuery: state.searchQuery,
      hideWatched: state.hideWatched
    });

    currentRenderedItems = items;
    els.markAllWatchedBtn.disabled = items.every((v) => v.isWatched);
    renderChannelHeader(activeSingle, items.length);

    const syncedText = state.cache?.lastFetchedAt
      ? `Updated ${formatRelativeTime(state.cache.lastFetchedAt)}`
      : 'Not synced';
    els.syncStatus.textContent = `${syncedText} · ${items.length} videos`;

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h2 = document.createElement('h2');
      const noChannels = (state.settings?.channels?.length || 0) === 0;
      const emptyHeadings = {
        history: 'No watch history yet',
        liked: 'No liked videos yet',
        watchLater: 'No saved videos yet',
        home: noChannels ? 'No subscribed channels found' : 'No videos to show'
      };
      const emptyMsgs = {
        history: 'Videos you watch inside Zero Noise will appear here.',
        liked: 'Videos you like on the watch page will appear here.',
        watchLater: 'Videos you save to Watch later will appear here.',
        home: noChannels
          ? 'Sign in to YouTube in this browser and click Refresh, or add channels in Settings.'
          : 'Try adjusting your filters or refreshing the feed.'
      };
      h2.textContent = emptyHeadings[state.navMode] || emptyHeadings.home;
      const p = document.createElement('p');
      p.textContent = emptyMsgs[state.navMode] || emptyMsgs.home;
      empty.appendChild(h2);
      empty.appendChild(p);
      els.feedContainer.appendChild(empty);
      return;
    }

    visibleLimit = PAGE_SIZE;
    if (loadMoreObserver) {
      loadMoreObserver.disconnect();
      loadMoreObserver = null;
    }

    let renderedCount = 0;
    let lastChannelId = null;

    function appendNextBatch() {
      const nextSlice = items.slice(renderedCount, renderedCount + PAGE_SIZE);
      if (nextSlice.length === 0) return;

      const frag = document.createDocumentFragment();
      for (const video of nextSlice) {
        if (sortOrder === 'byChannel' && !activeSingle && video.channelId !== lastChannelId) {
          lastChannelId = video.channelId;
          const heading = document.createElement('h2');
          heading.className = 'grid-section-title';
          heading.textContent = video.channelName;
          frag.appendChild(heading);
        }
        frag.appendChild(createVideoCard(video, channelMap, Boolean(activeSingle)));
      }
      renderedCount += nextSlice.length;

      const existingMore = document.getElementById('loadMoreWrap');
      if (existingMore) {
        els.feedContainer.insertBefore(frag, existingMore);
      } else {
        els.feedContainer.appendChild(frag);
      }

      if (renderedCount >= items.length) {
        document.getElementById('loadMoreWrap')?.remove();
        if (loadMoreObserver) {
          loadMoreObserver.disconnect();
          loadMoreObserver = null;
        }
      }
    }

    appendNextBatch();

    if (renderedCount < items.length) {
      const moreWrap = document.createElement('div');
      moreWrap.id = 'loadMoreWrap';
      moreWrap.className = 'load-more-wrap';

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'yt-pill-btn';
      moreBtn.textContent = `Show more (${items.length - renderedCount} remaining)`;
      moreBtn.addEventListener('click', () => {
        appendNextBatch();
        moreBtn.textContent = `Show more (${items.length - renderedCount} remaining)`;
      });
      moreWrap.appendChild(moreBtn);
      els.feedContainer.appendChild(moreWrap);

      if (typeof IntersectionObserver !== 'undefined') {
        loadMoreObserver = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) {
              appendNextBatch();
              if (renderedCount < items.length) {
                moreBtn.textContent = `Show more (${items.length - renderedCount} remaining)`;
              }
            }
          },
          { rootMargin: '300px' }
        );
        loadMoreObserver.observe(moreWrap);
      }
    }
  }

  function renderThumbnailToggle() {
    if (!els.thumbnailToggleBtn) return;
    const isFrames = state.settings?.filters?.randomFrameThumbnails !== false;
    els.thumbnailToggleBtn.classList.toggle('is-active', isFrames);
    els.thumbnailToggleBtn.setAttribute('aria-pressed', String(isFrames));
    els.thumbnailToggleBtn.title = isFrames
      ? 'Random video frame thumbnails: On (click for original)'
      : 'Original creator thumbnails: On (click for random frames)';
    if (els.thumbnailToggleLabel) {
      els.thumbnailToggleLabel.textContent = isFrames ? 'Frames' : 'Thumbnails';
    }
  }

  function renderAll() {
    const feedCfg = state.settings?.feed || {};
    applyTheme(feedCfg.theme);
    renderThumbnailToggle();
    els.sortSelect.value = state.sortOverride || feedCfg.sortOrder || 'newest';
    els.viewSelect.value = feedCfg.viewMode === 'list' ? 'list' : 'grid';
    renderSidebar();
    renderChips();
    renderFeed();
  }

  function markOpenedWatched(videoId) {
    if (!videoId || state.watchedMap[videoId]) return;
    const nextMap = { ...state.watchedMap, [videoId]: Date.now() };
    state.watchedMap = nextMap;
    chrome.storage.local.set({ watchedVideos: nextMap }).catch(() => {});
  }

  async function handleMarkVisibleWatched() {
    const unwatched = currentRenderedItems.filter((v) => !v.isWatched);
    if (unwatched.length === 0) return;
    const nextMap = { ...state.watchedMap };
    const now = Date.now();
    for (const v of unwatched) {
      nextMap[v.id] = now;
    }
    state.watchedMap = nextMap;
    await chrome.storage.local.set({ watchedVideos: nextMap });
    renderAll();
  }

  async function handleToggleWatchLater(video) {
    const nextSaved = !state.watchLaterMap[video.id];
    try {
      const res = await sendMessage({
        type: 'SET_WATCH_LATER',
        videoId: video.id,
        saved: nextSaved
      });
      state.watchLaterMap = res.watchLater;
      renderAll();
    } catch (err) {
      els.syncStatus.textContent = err.message;
    }
  }

  async function handleToggleWatched(video) {
    const nextWatched = !video.isWatched;
    try {
      const res = await sendMessage({
        type: 'SET_WATCHED',
        videoId: video.id,
        watched: nextWatched
      });
      state.watchedMap = res.watched;
      renderAll();
    } catch (err) {
      els.syncStatus.textContent = err.message;
    }
  }

  async function loadFeed({ forceRefresh = false } = {}) {
    els.refreshBtn.disabled = true;
    els.refreshBtn.classList.add('is-spinning');
    try {
      if (forceRefresh) {
        state.enrichedChannels.clear();
        state.sessionSeed = Math.floor(Math.random() * 100000);
      }
      const res = await sendMessage({ type: 'GET_FEED', forceRefresh });
      state.settings = res.settings;
      state.cache = res.cache;
      state.watchedMap = res.watched || {};
      state.likedMap = res.liked || {};
      state.watchLaterMap = res.watchLater || {};

      // Fallback: if service worker fetch returned 0 videos with errors, retry from foreground tab
      const hasAnyVideos = Object.values(state.cache?.videosByChannel || {}).some(
        (list) => Array.isArray(list) && list.length > 0
      );
      if (!hasAnyVideos && (state.settings?.channels?.length || 0) > 0) {
        const directCache = await fetchAllChannelFeeds(state.settings.channels, { concurrency: 4 });
        if (Object.keys(directCache.videosByChannel).length > 0) {
          state.cache = directCache;
          await saveFeedCache(directCache);
        }
      }

      renderAll();
    } catch (err) {
      els.syncStatus.textContent = err.message;
    } finally {
      els.refreshBtn.disabled = false;
      els.refreshBtn.classList.remove('is-spinning');
    }
  }

  async function updateFeedPreference(patch) {
    try {
      const res = await sendMessage({ type: 'UPDATE_FEED_SETTINGS', feed: patch });
      state.settings = res.settings;
      renderAll();
    } catch (err) {
      els.syncStatus.textContent = err.message;
    }
  }

  function bindEvents() {
    els.menuToggleBtn.addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        els.layout.classList.toggle('sidebar-open-mobile');
      } else {
        els.layout.classList.toggle('sidebar-collapsed');
      }
    });

    els.brandHomeLink.addEventListener('click', (e) => {
      e.preventDefault();
      selectHome();
    });

    els.navHomeBtn.addEventListener('click', selectHome);

    els.navLikedBtn.addEventListener('click', () => {
      clearYouTubeSearch();
      state.navMode = 'liked';
      state.selectedChannelId = '';
      state.groupFilter = 'all';
      renderAll();
    });

    els.navHistoryBtn.addEventListener('click', () => {
      clearYouTubeSearch();
      state.navMode = 'history';
      state.selectedChannelId = '';
      state.groupFilter = 'all';
      renderAll();
    });

    els.navWatchLaterBtn.addEventListener('click', () => {
      clearYouTubeSearch();
      state.navMode = 'watchLater';
      state.selectedChannelId = '';
      state.groupFilter = 'all';
      renderAll();
    });

    els.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      runYouTubeSearch(els.searchInput.value);
    });

    els.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      if (state.youtubeSearch.active) {
        if (!e.target.value.trim()) {
          clearYouTubeSearch();
          renderAll();
        }
        return;
      }
      renderChips();
      renderFeed();
    });

    els.refreshBtn.addEventListener('click', () => {
      if (state.youtubeSearch.active) {
        runYouTubeSearch(state.youtubeSearch.query);
      } else {
        loadFeed({ forceRefresh: true });
      }
    });

    if (els.thumbnailToggleBtn) {
      els.thumbnailToggleBtn.addEventListener('click', async () => {
        const cur = state.settings?.filters?.randomFrameThumbnails !== false;
        const next = !cur;
        els.thumbnailToggleBtn.disabled = true;
        try {
          const res = await sendMessage({
            type: 'UPDATE_FILTERS',
            filters: { randomFrameThumbnails: next }
          });
          state.settings = res.settings;
          renderAll();
        } catch (err) {
          els.syncStatus.textContent = err.message;
        } finally {
          els.thumbnailToggleBtn.disabled = false;
        }
      });
    }

    els.themeToggleBtn.addEventListener('click', () => {
      const currentTheme = state.settings?.feed?.theme === 'light' ? 'light' : 'dark';
      updateFeedPreference({ theme: currentTheme === 'dark' ? 'light' : 'dark' });
    });

    els.filtersDrawerBtn.addEventListener('click', () => {
      const isHidden = els.filtersDrawer.hidden;
      els.filtersDrawer.hidden = !isHidden;
      els.filtersDrawerBtn.setAttribute('aria-expanded', String(isHidden));
      els.filtersDrawerBtn.classList.toggle('active', isHidden);
    });

    els.hideWatchedCheckbox.addEventListener('change', (e) => {
      state.hideWatched = e.target.checked;
      renderFeed();
    });

    els.sortSelect.addEventListener('change', (e) => {
      state.sortOverride = e.target.value;
      updateFeedPreference({ sortOrder: e.target.value });
    });

    els.viewSelect.addEventListener('change', (e) => {
      updateFeedPreference({ viewMode: e.target.value });
    });

    els.markAllWatchedBtn.addEventListener('click', handleMarkVisibleWatched);

    els.channelTabLatest.addEventListener('click', () => {
      state.sortOverride = 'newest';
      renderAll();
    });

    els.channelTabPopular.addEventListener('click', () => {
      state.sortOverride = 'popular';
      renderAll();
    });

    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        els.searchInput.focus();
      } else if (e.key === 'Escape' && document.activeElement === els.searchInput) {
        clearYouTubeSearch();
        els.searchInput.blur();
        renderAll();
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        if (changes.feedCache) {
          state.cache = changes.feedCache.newValue || { videosByChannel: {}, errors: {}, lastFetchedAt: 0 };
          renderAll();
        }
        if (changes.watchedVideos) {
          state.watchedMap = changes.watchedVideos.newValue || {};
          renderAll();
        }
        if (changes.likedVideos) {
          state.likedMap = changes.likedVideos.newValue || {};
          renderAll();
        }
        if (changes.watchLater) {
          state.watchLaterMap = changes.watchLater.newValue || {};
          renderAll();
        }
      } else if (areaName === 'sync') {
        loadFeed({ forceRefresh: false });
      }
    });
  }

  bindEvents();
  loadFeed({ forceRefresh: false }).then(() => {
    const initialQuery = urlParams.get('q');
    if (initialQuery && initialQuery.trim()) {
      runYouTubeSearch(initialQuery);
    }
  });
}
