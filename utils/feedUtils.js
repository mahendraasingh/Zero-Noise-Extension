/**
 * Pure feed formatting, random video frame thumbnail selection, and feed filtering/sorting helpers.
 * Safe to import from any extension page or Node.js test with zero DOM side effects.
 */

export function formatRelativeTime(timestampMs, nowMs = Date.now()) {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} ${mins === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  const weeks = Math.floor(days / 7);
  if (days < 30) return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} ${months === 1 ? 'month' : 'months'} ago`;
  const years = Math.floor(days / 365);
  return `${years} ${years === 1 ? 'year' : 'years'} ago`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatViews(views) {
  if (!Number.isFinite(views) || views < 0) return '';
  if (views >= 1e9) return `${(views / 1e9).toFixed(1).replace(/\.0$/, '')}B views`;
  if (views >= 1e6) return `${(views / 1e6).toFixed(1).replace(/\.0$/, '')}M views`;
  if (views >= 1e3) return `${(views / 1e3).toFixed(views >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K views`;
  return `${views} ${views === 1 ? 'view' : 'views'}`;
}

/**
 * Deterministically picks frame 1, 2, or 3 from a video ID + session seed
 * so thumbnails stay random across sessions without flickering during UI re-renders.
 */
export function getVideoFrameIndex(videoId, seed = 0) {
  const str = `${videoId || ''}:${seed}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 3) + 1;
}

/**
 * Sets a random video frame thumbnail (hq1/hq2/hq3.jpg) with automatic fallbacks.
 */
export function applyThumbnailImage(img, video, useRandomFrame = true, seed = 0) {
  const original =
    video.thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg`;

  if (!useRandomFrame || !video?.id) {
    img.src = original;
    return;
  }

  const frame = getVideoFrameIndex(video.id, seed);
  const encodedId = encodeURIComponent(video.id);
  const candidates = [
    `https://i.ytimg.com/vi/${encodedId}/hq${frame}.jpg`,
    `https://i.ytimg.com/vi/${encodedId}/${frame}.jpg`,
    original
  ];

  let step = 0;
  img.src = candidates[0];
  img.addEventListener('error', () => {
    step += 1;
    if (step < candidates.length) {
      img.src = candidates[step];
    }
  });
}

/**
 * Builds the filtered, sorted list of feed videos from cached channel feeds.
 */
export function buildFeedItems({
  settings,
  cache,
  watchedMap = {},
  likedMap = {},
  watchLaterMap = {},
  groupFilter = 'all',
  channelFilter = '',
  navMode = 'home',
  sortOverride = '',
  searchQuery = '',
  hideWatched = true,
  nowMs = Date.now()
}) {
  const channels = settings?.channels || [];
  const groups = settings?.groups || [];
  const filters = settings?.filters || {};
  const feedCfg = settings?.feed || {};

  const enabledGroupIds = new Set(
    groups.filter((g) => g.enabled !== false).map((g) => g.id)
  );
  const groupNameById = new Map(groups.map((g) => [g.id, g.name]));

  const blockedChannelIds = new Set(
    (filters.blockedChannels || []).map((b) => (typeof b === 'string' ? b : b.id))
  );
  const keywords = (filters.keywordBlocklist || [])
    .map((k) => String(k).trim().toLowerCase())
    .filter(Boolean);

  const isSingleChannelMode =
    navMode === 'home' && (Boolean(channelFilter) || channels.length === 1);
  const liftLimits = isSingleChannelMode || navMode !== 'home';

  const videosPerChannel = liftLimits
    ? Infinity
    : Math.max(1, Number(feedCfg.videosPerChannel) || 15);

  const maxAgeDays = liftLimits ? 0 : Number(feedCfg.maxAgeDays ?? 30);
  const cutoffMs = maxAgeDays > 0 ? nowMs - maxAgeDays * 86400 * 1000 : 0;
  const query = searchQuery.trim().toLowerCase();

  const items = [];

  for (const channel of channels) {
    if (blockedChannelIds.has(channel.id)) continue;
    if (channelFilter && channel.id !== channelFilter) continue;

    const chGroup = channel.group || 'uncategorized';
    if (!channelFilter && navMode === 'home') {
      if (groupFilter === 'all') {
        if (enabledGroupIds.size > 0 && !enabledGroupIds.has(chGroup)) continue;
      } else if (chGroup !== groupFilter) {
        continue;
      }
    }

    const rawVideos = cache?.videosByChannel?.[channel.id] || [];
    const sortedChannelVideos = [...rawVideos].sort(
      (a, b) => (b.publishedMs || 0) - (a.publishedMs || 0)
    );

    let keptForChannel = 0;
    for (const video of sortedChannelVideos) {
      if (keptForChannel >= videosPerChannel) break;
      if (filters.blockShorts && video.isShort) continue;
      if (cutoffMs > 0 && video.publishedMs && video.publishedMs < cutoffMs) continue;

      const titleLower = (video.title || '').toLowerCase();
      if (keywords.length > 0 && keywords.some((kw) => titleLower.includes(kw))) {
        continue;
      }

      const watchedAt = watchedMap[video.id] || 0;
      const isWatched = Boolean(watchedAt);
      const likedAt = likedMap[video.id] || 0;
      const savedAt = watchLaterMap[video.id] || 0;

      if (navMode === 'history') {
        if (!isWatched) continue;
      } else if (navMode === 'liked') {
        if (!likedAt) continue;
      } else if (navMode === 'watchLater') {
        if (!savedAt) continue;
      } else if (hideWatched && isWatched) {
        continue;
      }

      if (query) {
        const hay = `${video.title || ''} ${channel.name || video.channelName || ''}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }

      keptForChannel += 1;
      items.push({
        ...video,
        channelName: channel.name || video.channelName || channel.id,
        channelAvatar: channel.avatar || '',
        channelGroupId: chGroup,
        channelGroupName: groupNameById.get(chGroup) || chGroup,
        isWatched,
        watchedAt,
        likedAt,
        savedAt
      });
    }
  }

  if (navMode === 'history') {
    items.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
    return items;
  }
  if (navMode === 'liked') {
    items.sort((a, b) => (b.likedAt || 0) - (a.likedAt || 0));
    return items;
  }
  if (navMode === 'watchLater') {
    items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return items;
  }

  const sortOrder = sortOverride || feedCfg.sortOrder || 'newest';
  if (sortOrder === 'popular') {
    items.sort((a, b) => {
      const viewDiff = (b.views || 0) - (a.views || 0);
      if (viewDiff !== 0) return viewDiff;
      return (b.publishedMs || 0) - (a.publishedMs || 0);
    });
  } else if (sortOrder === 'byChannel') {
    items.sort((a, b) => {
      const nameCmp = (a.channelName || '').localeCompare(b.channelName || '');
      if (nameCmp !== 0) return nameCmp;
      return (b.publishedMs || 0) - (a.publishedMs || 0);
    });
  } else {
    items.sort((a, b) => (b.publishedMs || 0) - (a.publishedMs || 0));
  }

  return items;
}
