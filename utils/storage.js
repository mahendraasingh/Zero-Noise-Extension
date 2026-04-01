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
        : [],
      blockedChannels: Array.isArray(raw.filters?.blockedChannels)
        ? raw.filters.blockedChannels
        : []
    },
    feed: {
      ...DEFAULT_FEED_SETTINGS,
      ...(raw.feed && typeof raw.feed === 'object' ? raw.feed : {})
    }
  };
}

/**
 * Reads all CleanTube settings from `chrome.storage.sync`.
 */
export async function getSettings(syncArea) {
  const area = getSyncArea(syncArea);
  const raw = await area.get(null);
  const settings = normalizeSettings(raw);

  if (!syncArea && typeof chrome !== 'undefined' && chrome.storage?.local) {
    const localRes = await chrome.storage.local.get(LOCAL_KEYS.CHANNELS);
    if (Array.isArray(localRes[LOCAL_KEYS.CHANNELS])) {
      settings.channels = localRes[LOCAL_KEYS.CHANNELS];
    }
  }

  return settings;
}

let syncWriteQueue = Promise.resolve();

function enqueueSyncWrite(task) {
  const run = syncWriteQueue.then(task);
  syncWriteQueue = run.catch(() => {});
  return run;
}

async function saveSettingsInternal(settings, syncArea) {
  const area = getSyncArea(syncArea);
  const normalized = normalizeSettings({
    ...settings,
    channels: undefined // normalized below via direct assignment
  });
  normalized.channels = Array.isArray(settings.channels) ? settings.channels : [];

  const useLocalForChannels = !syncArea && typeof chrome !== 'undefined' && chrome.storage?.local;
  const existing = await area.get(null);
  const oldChunkKeys = Object.keys(existing).filter(
    (key) => key.startsWith(CHANNELS_CHUNK_PREFIX) || key === CHANNELS_META_KEY || key === 'channels'
  );

  if (useLocalForChannels) {
    await chrome.storage.local.set({ [LOCAL_KEYS.CHANNELS]: normalized.channels });
    if (oldChunkKeys.length > 0) {
      await area.remove(oldChunkKeys);
    }
    await area.set({
      version: normalized.version,
      groups: normalized.groups,
      filters: normalized.filters,
      feed: normalized.feed
    });
    return normalized;
  }

  const channelPayload = encodeChunkedChannels(normalized.channels);
  const newChunkKeys = new Set(Object.keys(channelPayload));
  const keysToRemove = oldChunkKeys.filter((k) => !newChunkKeys.has(k));

  if (keysToRemove.length > 0) {
    await area.remove(keysToRemove);
  }

  await area.set({
    version: normalized.version,
    groups: normalized.groups,
    filters: normalized.filters,
    feed: normalized.feed,
    ...channelPayload
  });

  return normalized;
}

/**
 * Saves full settings to `chrome.storage.sync`, cleaning up stale channel chunks.
 */
export async function saveSettings(settings, syncArea) {
  return enqueueSyncWrite(() => saveSettingsInternal(settings, syncArea));
}

/**
 * Ensures default settings exist on first install without overwriting existing user data.
 */
export async function initDefaultSettings(syncArea) {
  const area = getSyncArea(syncArea);
  const existing = await area.get(['version', 'groups', 'filters', 'feed']);
  if (existing.version === undefined) {
    return saveSettings(structuredClone(DEFAULT_SETTINGS), area);
  }
  return getSettings(area);
}

/**
 * Applies a pure updater function to current settings and persists the result.
 */
export async function updateSettings(updater, syncArea) {
  return enqueueSyncWrite(async () => {
    const current = await getSettings(syncArea);
    const next = await updater(structuredClone(current));
    return saveSettingsInternal(next, syncArea);
  });
}

/**
 * Adds a resolved channel if its `id` is not already saved.
 */
export async function addChannel(channel, syncArea) {
  if (!channel || !channel.id) {
    throw new Error('Channel object must include a valid id.');
  }

  let added = false;
  const updated = await updateSettings((settings) => {
    const exists = settings.channels.some((c) => c.id === channel.id);
    if (exists) {
      return settings;
    }

    const groupId = channel.group || 'uncategorized';
    if (!settings.groups.some((g) => g.id === groupId)) {
