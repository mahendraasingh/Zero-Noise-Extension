/**
 * Storage helpers for CleanTube.
 * - Settings live in `chrome.storage.sync` (split by top-level key and chunked
 *   for `channels` so we stay well below Chrome's 8KB per-item sync quota).
 * - Cached feed data and watched-video history live in `chrome.storage.local`.
 */

const SYNC_CHUNK_BYTES = 6500;
const CHANNELS_META_KEY = 'channels_meta';
const CHANNELS_CHUNK_PREFIX = 'channels_chunk_';

export const DEFAULT_GROUPS = [
  { id: 'uncategorized', name: 'Uncategorized', enabled: true }
];

export const DEFAULT_FILTERS = {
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

export const DEFAULT_FEED_SETTINGS = {
  videosPerChannel: 15,
  maxAgeDays: 30,
  sortOrder: 'newest', // 'newest' | 'popular' | 'byChannel'
  viewMode: 'grid',    // 'grid' | 'list'
  theme: 'dark',       // 'dark' | 'light'
  autoRefreshMinutes: 30
};

export const DEFAULT_SETTINGS = {
  version: 1,
  channels: [],
  groups: DEFAULT_GROUPS,
  filters: DEFAULT_FILTERS,
  feed: DEFAULT_FEED_SETTINGS
};

export const LOCAL_KEYS = {
  CHANNELS: 'channelsList',
  FEED_CACHE: 'feedCache',
  WATCHED_VIDEOS: 'watchedVideos',
  LIKED_VIDEOS: 'likedVideos',
  WATCH_LATER: 'watchLater'
};

function getSyncArea(customArea) {
  return customArea || chrome.storage.sync;
}

function getLocalArea(customArea) {
  return customArea || chrome.storage.local;
}

/**
 * Splits a JSON-serializable array into chunks that fit within sync item quotas.
 */
function encodeChunkedChannels(channels) {
  const serialized = JSON.stringify(channels);
  const chunks = [];
  for (let i = 0; i < serialized.length; i += SYNC_CHUNK_BYTES) {
    chunks.push(serialized.slice(i, i + SYNC_CHUNK_BYTES));
  }
  const payload = {
    [CHANNELS_META_KEY]: { count: chunks.length, totalLength: channels.length }
  };
  chunks.forEach((chunk, index) => {
    payload[`${CHANNELS_CHUNK_PREFIX}${index}`] = chunk;
  });
  return payload;
}

/**
 * Reassembles chunked channels from `chrome.storage.sync` data.
 */
function decodeChunkedChannels(raw) {
  const meta = raw?.[CHANNELS_META_KEY];
  if (meta && typeof meta.count === 'number') {
    if (meta.count === 0) return [];
    let joined = '';
    for (let i = 0; i < meta.count; i++) {
      const part = raw[`${CHANNELS_CHUNK_PREFIX}${i}`];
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

  // Backward-compatible fallback if stored directly as `channels`
  return Array.isArray(raw?.channels) ? raw.channels : [];
}

/**
 * Normalizes and merges stored settings with defaults.
 */
export function normalizeSettings(raw = {}) {
  const channels = decodeChunkedChannels(raw);
  const groups = Array.isArray(raw.groups) && raw.groups.length > 0
    ? raw.groups.map((g) => ({
        id: String(g.id || g.name || 'uncategorized').toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
        name: String(g.name || 'Uncategorized'),
        enabled: g.enabled !== false
      }))
    : structuredClone(DEFAULT_GROUPS);

  // Ensure default group is always present
  if (!groups.some((g) => g.id === 'uncategorized')) {
    groups.unshift({ id: 'uncategorized', name: 'Uncategorized', enabled: true });
  }

  return {
    version: typeof raw.version === 'number' ? raw.version : DEFAULT_SETTINGS.version,
    channels,
    groups,
    filters: {
      ...DEFAULT_FILTERS,
      ...(raw.filters && typeof raw.filters === 'object' ? raw.filters : {}),
      keywordBlocklist: Array.isArray(raw.filters?.keywordBlocklist)
        ? raw.filters.keywordBlocklist
