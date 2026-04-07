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
      .toUpperCase();
    span.textContent = letter || 'C';
    return span;
  };

  if (!channel?.avatar) return makeFallback();
  const img = document.createElement('img');
  img.className = 'card-avatar';
  img.src = channel.avatar;
  img.alt = channel.name || '';
  img.addEventListener('error', () => img.replaceWith(makeFallback()));
  return img;
}

function findCurrentVideo() {
  const channels = state.settings?.channels || [];
  const channelMap = new Map(channels.map((c) => [c.id, c]));

  for (const [chId, list] of Object.entries(state.cache?.videosByChannel || {})) {
    const match = (list || []).find((v) => v.id === currentVideoId);
    if (match) {
      return {
        video: match,
        channel: channelMap.get(match.channelId || chId) || {
          id: match.channelId || chId,
          name: match.channelName || 'YouTube Channel',
          handle: '',
          avatar: ''
        }
      };
    }
  }

  return {
    video: {
      id: currentVideoId,
      channelId: hintChannelId,
      channelName: channelMap.get(hintChannelId)?.name || 'YouTube Video',
      title: 'Playing Video',
      description: '',
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(currentVideoId)}`
    },
    channel: channelMap.get(hintChannelId) || null
  };
}

function renderActionStates() {
  const isLiked = Boolean(state.likedMap[currentVideoId]);
  els.likeBtn.classList.toggle('is-active', isLiked);
  els.likeBtn.setAttribute('aria-pressed', String(isLiked));
  els.likeBtnLabel.textContent = isLiked ? 'Liked' : 'Like';

  const isSaved = Boolean(state.watchLaterMap[currentVideoId]);
  els.watchLaterBtn.classList.toggle('is-active', isSaved);
  els.watchLaterBtn.setAttribute('aria-pressed', String(isSaved));
  els.watchLaterLabel.textContent = isSaved ? 'Saved' : 'Watch later';

  const isWatched = Boolean(state.watchedMap[currentVideoId]);
  els.watchedBtn.classList.toggle('is-active', isWatched);
  els.watchedBtn.setAttribute('aria-pressed', String(isWatched));
  els.watchedBtnLabel.textContent = isWatched ? 'Watched' : 'Mark watched';
}

function renderVideoDetails() {
  const { video, channel } = findCurrentVideo();
  state.currentVideo = video;
  state.currentChannel = channel;

  document.title = video.title ? `${video.title} - Zero Noise` : 'Zero Noise';
  els.videoTitle.textContent = video.title || 'YouTube Video';

  const chId = channel?.id || video.channelId || '';
  els.channelLink.href = chId ? `feed.html?channel=${encodeURIComponent(chId)}` : 'feed.html';
  els.channelAvatarWrap.replaceChildren(createAvatar(channel || { name: video.channelName }));
  els.channelName.textContent = channel?.name || video.channelName || 'Channel';
  els.channelHandle.textContent = channel?.handle || '';

  els.openYouTubeLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(currentVideoId)}`;

  const metaParts = [];
  const viewsText = formatViews(video.views);
  if (viewsText) metaParts.push(viewsText);
  const timeText = video.publishedText || formatRelativeTime(video.publishedMs);
  if (timeText) metaParts.push(timeText);
  els.videoMetaLine.textContent = metaParts.join(' · ') || 'Zero Noise player';

  const desc = (video.description || '').trim();
  els.videoDescription.textContent = desc || 'No description available in feed.';
  if (desc.length > 220 || desc.split('\n').length > 3) {
    els.toggleDescBtn.hidden = false;
  } else {
    els.toggleDescBtn.hidden = true;
    els.videoDescription.classList.remove('collapsed');
  }

  renderActionStates();
}

function renderUpNext() {
  for (const btn of els.scopeButtons) {
    btn.classList.toggle('active', btn.dataset.scope === state.scope);
  }
  for (const btn of els.sortButtons) {
    btn.classList.toggle('active', btn.dataset.sort === state.sort);
  }

  const channelFilter =
    state.scope === 'channel' && state.currentChannel?.id
      ? state.currentChannel.id
      : '';

  const items = buildFeedItems({
    settings: state.settings,
    cache: state.cache,
    watchedMap: state.watchedMap,
    channelFilter,
    navMode: 'home',
    sortOverride: state.sort,
    hideWatched: false
  });

  els.upNextList.replaceChildren();

  const filtered = items.filter((v) => v.id !== currentVideoId);
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No other videos available for this filter.';
    els.upNextList.appendChild(empty);
    return;
  }

  for (const video of filtered.slice(0, 20)) {
    const card = document.createElement('a');
    card.className = 'upnext-card';
    card.href = `watch.html?v=${encodeURIComponent(video.id)}&c=${encodeURIComponent(video.channelId || '')}`;

    const thumb = document.createElement('div');
    thumb.className = 'upnext-thumb';
    const img = document.createElement('img');
    const useRandomFrame = state.settings?.filters?.randomFrameThumbnails !== false;
    applyThumbnailImage(img, video, useRandomFrame, state.sessionSeed);
    img.alt = video.title;
    img.loading = 'lazy';
    thumb.appendChild(img);

    const durText = formatDuration(video.durationSeconds);
    if (durText) {
      const dur = document.createElement('span');
      dur.className = 'duration-badge';
      dur.textContent = durText;
      thumb.appendChild(dur);
    }

    const info = document.createElement('div');
    info.className = 'upnext-info';

    const title = document.createElement('div');
    title.className = 'upnext-video-title';
    title.textContent = video.title;

    const channel = document.createElement('div');
    channel.className = 'upnext-channel';
    channel.textContent = video.channelName;

    const metaParts = [];
    const viewsText = formatViews(video.views);
    if (viewsText) metaParts.push(viewsText);
    const timeText = video.publishedText || formatRelativeTime(video.publishedMs);
    if (timeText) metaParts.push(timeText);

    const meta = document.createElement('div');
    meta.className = 'upnext-meta';
    meta.textContent = metaParts.join(' · ');

    info.appendChild(title);
    info.appendChild(channel);
    info.appendChild(meta);

    card.appendChild(thumb);
    card.appendChild(info);
    els.upNextList.appendChild(card);
  }
}

function openShareModal() {
  const shareUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(currentVideoId)}`;
  const shareTitle = state.currentVideo?.title || 'Watch on YouTube';
  els.shareUrlInput.value = shareUrl;
  els.shareCopyStatus.textContent = '';

  const encUrl = encodeURIComponent(shareUrl);
  const encText = encodeURIComponent(shareTitle);

  els.shareXLink.href = `https://twitter.com/intent/tweet?url=${encUrl}&text=${encText}`;
  els.shareWhatsAppLink.href = `https://wa.me/?text=${encText}%20${encUrl}`;
  els.shareLinkedInLink.href = `https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}`;
  els.shareEmailLink.href = `mailto:?subject=${encText}&body=${encUrl}`;

  els.shareModal.hidden = false;
}

function bindEvents() {
  els.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = els.searchInput.value.trim();
    window.location.href = q
      ? `feed.html?q=${encodeURIComponent(q)}`
      : 'feed.html';
  });

  els.themeToggleBtn.addEventListener('click', async () => {
    const cur = state.settings?.feed?.theme === 'light' ? 'light' : 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    state.settings = await updateSettings((s) => {
      s.feed = { ...s.feed, theme: next };
      return s;
    });
    applyTheme(next);
  });

  if (els.thumbnailToggleBtn) {
    els.thumbnailToggleBtn.addEventListener('click', async () => {
      const cur = state.settings?.filters?.randomFrameThumbnails !== false;
      const next = !cur;
      els.thumbnailToggleBtn.disabled = true;
      try {
        state.settings = await updateSettings((s) => {
          s.filters = { ...s.filters, randomFrameThumbnails: next };
          return s;
        });
        renderThumbnailToggle();
        renderUpNext();
      } finally {
        els.thumbnailToggleBtn.disabled = false;
      }
    });
  }

  els.likeBtn.addEventListener('click', async () => {
    const next = !state.likedMap[currentVideoId];
    state.likedMap = await setVideoLiked(currentVideoId, next);
    renderActionStates();
  });

  els.watchLaterBtn.addEventListener('click', async () => {
    const next = !state.watchLaterMap[currentVideoId];
    state.watchLaterMap = await setVideoWatchLater(currentVideoId, next);
    renderActionStates();
  });

  els.watchedBtn.addEventListener('click', async () => {
    const next = !state.watchedMap[currentVideoId];
    state.watchedMap = await setVideoWatched(currentVideoId, next);
    renderActionStates();
  });

  els.shareBtn.addEventListener('click', openShareModal);
  els.closeShareBtn.addEventListener('click', () => {
    els.shareModal.hidden = true;
  });
  els.shareModal.addEventListener('click', (e) => {
    if (e.target === els.shareModal) els.shareModal.hidden = true;
  });

  els.copyShareUrlBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.shareUrlInput.value);
      els.shareCopyStatus.textContent = 'Link copied to clipboard.';
    } catch {
      els.shareCopyStatus.textContent = 'Select and copy the link above.';
    }
  });

  els.toggleDescBtn.addEventListener('click', () => {
    const collapsed = els.videoDescription.classList.toggle('collapsed');
    els.toggleDescBtn.textContent = collapsed ? 'Show more' : 'Show less';
  });

  for (const btn of els.scopeButtons) {
    btn.addEventListener('click', () => {
      state.scope = btn.dataset.scope;
      renderUpNext();
    });
  }

  for (const btn of els.sortButtons) {
    btn.addEventListener('click', () => {
      state.sort = btn.dataset.sort;
      renderUpNext();
    });
  }
}

async function init() {
  if (!currentVideoId) {
    window.location.replace('feed.html');
    return;
  }

  bindEvents();

  els.playerFrame.src = `https://www.youtube.com/embed/${encodeURIComponent(currentVideoId)}?autoplay=1&rel=0&playsinline=1`;

  const [settings, cache, watched, liked, watchLater] = await Promise.all([
    getSettings(),
    getFeedCache(),
    getWatchedVideos(),
    getLikedVideos(),
    getWatchLater()
  ]);

  state.settings = settings;
  state.cache = cache;
  state.watchedMap = watched || {};
  state.likedMap = liked || {};
  state.watchLaterMap = watchLater || {};

  applyTheme(state.settings?.feed?.theme);
  renderThumbnailToggle();
  renderVideoDetails();
  renderUpNext();

  // Automatically record video as watched
  if (!state.watchedMap[currentVideoId]) {
    setVideoWatched(currentVideoId, true)
      .then((nextWatched) => {
        state.watchedMap = nextWatched;
        renderActionStates();
      })
      .catch(() => {});
  }
}

init().catch((err) => {
  els.videoTitle.textContent = `Unable to load video: ${err.message}`;
});
