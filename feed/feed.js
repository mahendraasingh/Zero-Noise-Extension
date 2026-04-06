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
