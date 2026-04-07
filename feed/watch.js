import {
  buildFeedItems,
  formatRelativeTime,
  formatDuration,
  formatViews,
  applyThumbnailImage
} from '../utils/feedUtils.js';
import {
  getSettings,
  updateSettings,
  getFeedCache,
  getWatchedVideos,
  setVideoWatched,
  getLikedVideos,
  setVideoLiked,
  getWatchLater,
  setVideoWatchLater
} from '../utils/storage.js';

const params = new URLSearchParams(window.location.search);
const currentVideoId = params.get('v') || '';
const hintChannelId = params.get('c') || '';

const els = {
  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  thumbnailToggleBtn: document.getElementById('thumbnailToggleBtn'),
  thumbnailToggleLabel: document.getElementById('thumbnailToggleLabel'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  playerFrame: document.getElementById('playerFrame'),
  videoTitle: document.getElementById('videoTitle'),
  channelLink: document.getElementById('channelLink'),
  channelAvatarWrap: document.getElementById('channelAvatarWrap'),
  channelName: document.getElementById('channelName'),
  channelHandle: document.getElementById('channelHandle'),
  likeBtn: document.getElementById('likeBtn'),
  likeBtnLabel: document.getElementById('likeBtnLabel'),
  watchLaterBtn: document.getElementById('watchLaterBtn'),
  watchLaterLabel: document.getElementById('watchLaterLabel'),
  shareBtn: document.getElementById('shareBtn'),
  watchedBtn: document.getElementById('watchedBtn'),
  watchedBtnLabel: document.getElementById('watchedBtnLabel'),
  openYouTubeLink: document.getElementById('openYouTubeLink'),
  videoMetaLine: document.getElementById('videoMetaLine'),
  videoDescription: document.getElementById('videoDescription'),
  toggleDescBtn: document.getElementById('toggleDescBtn'),
  upNextList: document.getElementById('upNextList'),
  scopeButtons: Array.from(document.querySelectorAll('[data-scope]')),
  sortButtons: Array.from(document.querySelectorAll('[data-sort]')),
  shareModal: document.getElementById('shareModal'),
  closeShareBtn: document.getElementById('closeShareBtn'),
  shareXLink: document.getElementById('shareXLink'),
  shareWhatsAppLink: document.getElementById('shareWhatsAppLink'),
  shareLinkedInLink: document.getElementById('shareLinkedInLink'),
  shareEmailLink: document.getElementById('shareEmailLink'),
  shareUrlInput: document.getElementById('shareUrlInput'),
  copyShareUrlBtn: document.getElementById('copyShareUrlBtn'),
  shareCopyStatus: document.getElementById('shareCopyStatus')
};

let state = {
  settings: null,
  cache: { videosByChannel: {}, errors: {}, lastFetchedAt: 0 },
  watchedMap: {},
  likedMap: {},
  watchLaterMap: {},
  scope: 'all',     // 'all' | 'channel'
  sort: 'newest',   // 'newest' | 'popular'
  currentVideo: null,
  currentChannel: null,
  sessionSeed: Math.floor(Math.random() * 100000)
};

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
  document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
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

function createAvatar(channel) {
  const makeFallback = () => {
    const span = document.createElement('span');
    span.className = 'card-avatar-fallback';
    const letter = (channel?.name || channel?.handle || 'C')
      .replace(/^@/, '')
      .charAt(0)
