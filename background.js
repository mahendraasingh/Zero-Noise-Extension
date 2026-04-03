/**
 * CleanTube background service worker (Manifest V3).
 * Handles extension lifecycle, RSS feed fetching & caching in chrome.storage.local,
 * 30-minute background refresh via chrome.alarms, and message passing.
 */

import {
  initDefaultSettings,
  getSettings,
  saveSettings,
  updateSettings,
  addChannel,
  removeChannel,
  updateChannel,
  getFeedCache,
  saveFeedCache,
  getWatchedVideos,
  setVideoWatched,
  getLikedVideos,
  setVideoLiked,
  getWatchLater,
  setVideoWatchLater,
  LOCAL_KEYS
} from './utils/storage.js';
import { resolveChannel } from './utils/channelResolver.js';
import {
  fetchChannelFeed,
  fetchAllChannelFeeds,
  fetchChannelVideosEnriched,
  searchYouTubeVideos
} from './utils/rss.js';
import { STARTER_GROUPS, STARTER_CHANNELS } from './utils/starterChannels.js';
import { fetchYouTubeSubscriptions } from './utils/subscriptions.js';

const REFRESH_ALARM_NAME = 'zeronoise-refresh-feeds';
const DEFAULT_REFRESH_MINUTES = 30;
const STARTER_PACK_KEY = 'starterPackVersion';
const SUBSCRIPTIONS_SYNC_KEY = 'subscriptionsSyncState';
const SUBSCRIPTIONS_SYNC_TTL_MS = 10 * 60 * 1000;

let activeRefreshPromise = null;
let activeSyncPromise = null;

async function ensureRefreshAlarm(minutesOverride) {
  const settings = await getSettings();
  const minutes = Math.max(
    1,
    Number(minutesOverride ?? settings.feed?.autoRefreshMinutes ?? DEFAULT_REFRESH_MINUTES) || DEFAULT_REFRESH_MINUTES
  );

  const existing = await chrome.alarms.get(REFRESH_ALARM_NAME);
  if (existing && existing.periodInMinutes === minutes) {
    return;
  }

  await chrome.alarms.clear(REFRESH_ALARM_NAME);
  chrome.alarms.create(REFRESH_ALARM_NAME, {
    delayInMinutes: minutes,
    periodInMinutes: minutes
  });
}

async function purgeLegacyStarterChannels() {
  const starterIds = new Set(STARTER_CHANNELS.map((c) => c.id));
  const starterGroupIds = new Set(STARTER_GROUPS.map((g) => g.id));

  const settings = await updateSettings((current) => {
    const remainingChannels = (current.channels || []).filter((c) => !starterIds.has(c.id));
    const usedGroupIds = new Set(remainingChannels.map((c) => c.group || 'uncategorized'));
    const remainingGroups = (current.groups || []).filter(
      (g) => g.id === 'uncategorized' || !starterGroupIds.has(g.id) || usedGroupIds.has(g.id)
    );
    current.channels = remainingChannels;
    current.groups = remainingGroups;
    return current;
  });

  const prevCache = await getFeedCache();
  const allowedIds = new Set((settings.channels || []).map((c) => c.id));
  const nextVideos = {};
  for (const [id, list] of Object.entries(prevCache.videosByChannel || {})) {
    if (allowedIds.has(id)) nextVideos[id] = list;
  }
  const nextErrors = {};
  for (const [id, err] of Object.entries(prevCache.errors || {})) {
    if (allowedIds.has(id)) nextErrors[id] = err;
  }
  await saveFeedCache({
    ...prevCache,
    videosByChannel: nextVideos,
    errors: nextErrors
  });

  return settings;
}

async function syncYouTubeSubscriptions({ force = false } = {}) {
  if (activeSyncPromise && !force) {
    return activeSyncPromise;
  }

  const run = (async () => {
    const localData = await chrome.storage.local.get([STARTER_PACK_KEY, SUBSCRIPTIONS_SYNC_KEY]);
    const syncState = localData[SUBSCRIPTIONS_SYNC_KEY] || {};
    const migratedFromStarter = Boolean(syncState.migratedFromStarter);

    if (!migratedFromStarter) {
      if (localData[STARTER_PACK_KEY]) {
        await purgeLegacyStarterChannels();
      }
      await chrome.storage.local.set({
        [SUBSCRIPTIONS_SYNC_KEY]: { ...syncState, migratedFromStarter: true }
      });
    }

    const lastSyncedAt = Number(syncState.lastSyncedAt || 0);
    if (!force && migratedFromStarter && Date.now() - lastSyncedAt < SUBSCRIPTIONS_SYNC_TTL_MS) {
      return { settings: await getSettings(), signedIn: null, synced: false };
    }

    let subResult;
    try {
      subResult = await fetchYouTubeSubscriptions();
    } catch (err) {
      console.warn('[Zero Noise] Could not fetch YouTube subscriptions:', err);
      return { settings: await getSettings(), signedIn: false, synced: false, error: err.message };
    }

    if (!subResult.signedIn || subResult.channels.length === 0) {
      return { settings: await getSettings(), signedIn: subResult.signedIn, synced: false, count: 0 };
    }

    const nowIso = new Date().toISOString();
    const settings = await updateSettings((current) => {
      const existingMap = new Map((current.channels || []).map((c) => [c.id, c]));
      const nextChannels = subResult.channels.map((sub) => {
        const prev = existingMap.get(sub.id);
        return {
          ...sub,
          group: prev?.group || sub.group || 'uncategorized',
          addedAt: prev?.addedAt || nowIso
        };
      });

      const usedGroupIds = new Set(nextChannels.map((c) => c.group || 'uncategorized'));
      const starterGroupIds = new Set(STARTER_GROUPS.map((g) => g.id));
      current.channels = nextChannels;
      current.groups = (current.groups || []).filter(
        (g) => g.id === 'uncategorized' || !starterGroupIds.has(g.id) || usedGroupIds.has(g.id)
      );
      return current;
    });

    // Prune cached videos/errors from channels the user is no longer subscribed to
    const allowedIds = new Set(settings.channels.map((c) => c.id));
    const prevCache = await getFeedCache();
    const nextVideos = {};
    for (const [id, list] of Object.entries(prevCache.videosByChannel || {})) {
      if (allowedIds.has(id)) nextVideos[id] = list;
    }
    const nextErrors = {};
    for (const [id, err] of Object.entries(prevCache.errors || {})) {
      if (allowedIds.has(id)) nextErrors[id] = err;
    }
    await saveFeedCache({
      ...prevCache,
      videosByChannel: nextVideos,
      errors: nextErrors
    });

    await chrome.storage.local.set({
      [SUBSCRIPTIONS_SYNC_KEY]: {
        migratedFromStarter: true,
        lastSyncedAt: Date.now()
      }
    });

    return {
      settings,
      signedIn: true,
      synced: true,
      count: settings.channels.length
    };
  })();

  if (!force) {
    activeSyncPromise = run;
  }

  try {
    return await run;
  } finally {
    if (!force) {
      activeSyncPromise = null;
    }
  }
}

async function refreshAllFeeds() {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  activeRefreshPromise = (async () => {
    const [settings, prevCache] = await Promise.all([getSettings(), getFeedCache()]);
    const fresh = await fetchAllChannelFeeds(settings.channels, { concurrency: 8 });
    const mergedVideosByChannel = { ...fresh.videosByChannel };

    // Preserve previously cached videos for any channel that failed transiently
    for (const ch of settings.channels) {
      if (!mergedVideosByChannel[ch.id] && Array.isArray(prevCache.videosByChannel?.[ch.id])) {
        mergedVideosByChannel[ch.id] = prevCache.videosByChannel[ch.id];
      }
    }

    // Keep durations/extra videos from previously enriched channels when IDs overlap
    for (const [chId, freshList] of Object.entries(fresh.videosByChannel)) {
      const prevList = prevCache.videosByChannel?.[chId];
      if (!Array.isArray(prevList) || prevList.length === 0) continue;
      const prevById = new Map(prevList.map((v) => [v.id, v]));
      mergedVideosByChannel[chId] = freshList.map((v) => {
        const old = prevById.get(v.id);
        return old
          ? {
              ...v,
              durationSeconds: v.durationSeconds ?? old.durationSeconds,
              publishedText: old.publishedText || v.publishedText || ''
            }
          : v;
      });
    }

    const hasAnyVideos = Object.values(mergedVideosByChannel).some(
      (list) => Array.isArray(list) && list.length > 0
    );

    const nextCache = {
      videosByChannel: mergedVideosByChannel,
      errors: fresh.errors,
      lastFetchedAt: hasAnyVideos ? fresh.lastFetchedAt : 0,
      enrichedAtByChannel: prevCache.enrichedAtByChannel || {}
    };
    await saveFeedCache(nextCache);
    return nextCache;
  })();

  try {
    return await activeRefreshPromise;
  } finally {
    activeRefreshPromise = null;
  }
}

async function getFeedWithCache({ forceRefresh = false, allowBackgroundRefresh = true } = {}) {
  await syncYouTubeSubscriptions({ force: forceRefresh });
  const [settings, existingCache, watched, liked, watchLater] = await Promise.all([
    getSettings(),
    getFeedCache(),
    getWatchedVideos(),
    getLikedVideos(),
    getWatchLater()
  ]);

  const ttlMinutes = Math.max(1, Number(settings.feed?.autoRefreshMinutes) || DEFAULT_REFRESH_MINUTES);
  const ttlMs = ttlMinutes * 60 * 1000;
  const ageMs = existingCache.lastFetchedAt ? Date.now() - existingCache.lastFetchedAt : Infinity;
  const hasChannels = settings.channels.length > 0;
  const hasCachedVideos = Object.keys(existingCache.videosByChannel || {}).length > 0;

  const missingAnyChannel = settings.channels.some(
    (ch) => !existingCache.videosByChannel?.[ch.id] && !existingCache.errors?.[ch.id]
  );

  let cache = existingCache;
  if (hasChannels && forceRefresh) {
    cache = await refreshAllFeeds();
  } else if (hasChannels && allowBackgroundRefresh && (ageMs > ttlMs || missingAnyChannel)) {
    if (!hasCachedVideos) {
      cache = await refreshAllFeeds();
    } else {
      // Stale-while-revalidate: return cached feed instantly and refresh asynchronously
      refreshAllFeeds().catch(() => {});
    }
  }

  return { cache, settings, watched, liked, watchLater };
}

async function openOrFocusFeedTab() {
  const feedUrl = chrome.runtime.getURL('feed/feed.html');
  const existingTabs = await chrome.tabs.query({ url: feedUrl });
  if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
    await chrome.tabs.update(existingTabs[0].id, { active: true });
    if (existingTabs[0].windowId !== undefined) {
      await chrome.windows.update(existingTabs[0].windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url: feedUrl });
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await initDefaultSettings();
    await syncYouTubeSubscriptions({ force: true });
    await ensureRefreshAlarm();
    // Pre-warm cache immediately after install/reload without blocking
    refreshAllFeeds().catch(() => {});
  } catch (err) {
    console.error('[Zero Noise] Failed onInstalled setup:', err);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await ensureRefreshAlarm();
  } catch (err) {
    console.error('[Zero Noise] Failed onStartup setup:', err);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== REFRESH_ALARM_NAME) return;
  try {
    const settings = await getSettings();
    if (settings.channels.length > 0) {
      await refreshAllFeeds();
    }
  } catch (err) {
    console.error('[Zero Noise] Scheduled RSS refresh failed:', err);
  }
});

// Clicking the toolbar icon opens the custom Hacker News-style feed.
chrome.action.onClicked.addListener(() => {
  openOrFocusFeedTab().catch((err) => {
    console.error('[Zero Noise] Failed to open feed tab:', err);
  });
});

const MESSAGE_HANDLERS = {
  async PING() {
    return { phase: 5, status: 'ready' };
  },

  async GET_SETTINGS() {
    const { settings } = await syncYouTubeSubscriptions();
    return { settings };
  },

  async SYNC_SUBSCRIPTIONS() {
    const result = await syncYouTubeSubscriptions({ force: true });
    if (result.settings.channels.length > 0) {
      await refreshAllFeeds();
    }
    return result;
  },

  async RESOLVE_CHANNEL(message) {
    const channel = await resolveChannel(message.input);
    return { channel };
  },

  async RESOLVE_AND_ADD_CHANNEL(message) {
    const channel = await resolveChannel(message.input);
    if (message.group) {
      channel.group = message.group;
    }
    const result = await addChannel(channel);

    // Warm cache for the newly added channel immediately
    if (result.added) {
      const cache = await getFeedCache();
      const nextCache = {
        videosByChannel: { ...(cache.videosByChannel || {}) },
        errors: { ...(cache.errors || {}) },
        lastFetchedAt: cache.lastFetchedAt || Date.now()
      };
      try {
        const parsed = await fetchChannelFeed(channel);
        nextCache.videosByChannel[channel.id] = parsed.videos;
        delete nextCache.errors[channel.id];
      } catch (err) {
        nextCache.errors[channel.id] = {
          channelName: channel.name || channel.id,
          message: err instanceof Error ? err.message : String(err)
        };
      }
      await saveFeedCache(nextCache);
    }

    return {
      channel,
      added: result.added,
      settings: result.settings
    };
  },

  async REMOVE_CHANNEL(message) {
    const settings = await removeChannel(message.channelId);
    const cache = await getFeedCache();
    if (cache.videosByChannel?.[message.channelId] || cache.errors?.[message.channelId]) {
      const nextCache = {
        videosByChannel: { ...(cache.videosByChannel || {}) },
        errors: { ...(cache.errors || {}) },
        lastFetchedAt: cache.lastFetchedAt || 0
      };
      delete nextCache.videosByChannel[message.channelId];
      delete nextCache.errors[message.channelId];
      await saveFeedCache(nextCache);
    }
    return { settings };
  },

  async GET_FEED(message) {
    return getFeedWithCache({
      forceRefresh: Boolean(message.forceRefresh),
      allowBackgroundRefresh: message.allowBackgroundRefresh !== false
    });
  },

  async SEARCH_YOUTUBE(message) {
    const query = String(message.query || '').trim();
    if (!query) {
      return { query: '', videos: [] };
    }

    const [rawVideos, settings] = await Promise.all([
      searchYouTubeVideos(query),
      getSettings()
    ]);

    const filters = settings.filters || {};
    const blockedIds = new Set(
      (filters.blockedChannels || []).map((b) => (typeof b === 'string' ? b : b.id)).filter(Boolean)
    );
    const blockedHandles = new Set(
      (filters.blockedChannels || [])
        .map((b) => (typeof b === 'object' ? b.handle?.toLowerCase() : ''))
        .filter(Boolean)
    );
    const blockedNames = new Set(
      (filters.blockedChannels || [])
        .map((b) => (typeof b === 'string' ? b.toLowerCase() : b.name?.toLowerCase()))
        .filter(Boolean)
    );
    const keywords = (filters.keywordBlocklist || [])
      .map((k) => String(k).trim().toLowerCase())
      .filter(Boolean);

    const videos = rawVideos.filter((v) => {
      if (filters.blockShorts && v.isShort) return false;
      if (v.channelId && blockedIds.has(v.channelId)) return false;
      if (v.channelHandle && blockedHandles.has(v.channelHandle.toLowerCase())) return false;
      if (v.channelName && blockedNames.has(v.channelName.toLowerCase())) return false;
      if (keywords.length > 0) {
        const titleLower = (v.title || '').toLowerCase();
        if (keywords.some((kw) => titleLower.includes(kw))) return false;
      }
      return true;
    });

    return { query, videos };
  },

  async GET_CHANNEL_VIDEOS(message) {
    const channelId = message.channelId;
    if (!channelId) {
      throw new Error('Channel ID is required.');
    }
    const [settings, cache] = await Promise.all([getSettings(), getFeedCache()]);
    const lastEnrichedAt = cache.enrichedAtByChannel?.[channelId] || 0;
    const cachedChannelVideos = cache.videosByChannel?.[channelId] || [];

    // Skip network HTML fetch if already enriched within 30 minutes
    if (cachedChannelVideos.length > 0 && Date.now() - lastEnrichedAt < 30 * 60 * 1000) {
      return { cache, videos: cachedChannelVideos };
    }

    const channel = settings.channels.find((c) => c.id === channelId) || {
      id: channelId,
      name: channelId
    };

    let rssVideos = cachedChannelVideos;
    if (rssVideos.length === 0) {
      try {
        const parsed = await fetchChannelFeed(channel);
        rssVideos = parsed.videos;
      } catch {
        // Ignore if RSS fails; try HTML enrichment below
      }
    }

    const enriched = await fetchChannelVideosEnriched(channel, rssVideos);
    const nextCache = {
      videosByChannel: { ...(cache.videosByChannel || {}), [channelId]: enriched },
      errors: { ...(cache.errors || {}) },
      lastFetchedAt: cache.lastFetchedAt || Date.now(),
      enrichedAtByChannel: {
        ...(cache.enrichedAtByChannel || {}),
        [channelId]: Date.now()
      }
    };
    if (enriched.length > 0) {
      delete nextCache.errors[channelId];
    }
    await saveFeedCache(nextCache);
    return { cache: nextCache, videos: enriched };
  },

  async REFRESH_FEED() {
    const cache = await refreshAllFeeds();
    return { cache };
  },

  async SET_WATCHED(message) {
    const watched = await setVideoWatched(message.videoId, message.watched !== false);
    return { watched };
  },

  async SET_LIKED(message) {
    const liked = await setVideoLiked(message.videoId, message.liked !== false);
    return { liked };
  },

  async SET_WATCH_LATER(message) {
    const watchLater = await setVideoWatchLater(message.videoId, message.saved !== false);
    return { watchLater };
  },

  async UPDATE_FEED_SETTINGS(message) {
    const patch = message.feed || {};
    const settings = await updateSettings((current) => {
      current.feed = {
        ...current.feed,
        ...patch
      };
      return current;
    });
    if (patch.autoRefreshMinutes !== undefined) {
      await ensureRefreshAlarm(settings.feed.autoRefreshMinutes);
    }
    return { settings };
  },

  async UPDATE_FILTERS(message) {
    const patch = message.filters || {};
    const settings = await updateSettings((current) => {
      current.filters = {
        ...current.filters,
        ...patch
      };
      return current;
    });
    return { settings };
  },

  async ADD_GROUP(message) {
    const name = String(message.name || '').trim();
    if (!name) {
      throw new Error('Group name cannot be empty.');
    }
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'group';
    const settings = await updateSettings((current) => {
      if (current.groups.some((g) => g.id === id || g.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`Group "${name}" already exists.`);
      }
      current.groups.push({ id, name, enabled: true });
      return current;
    });
    return { settings, groupId: id };
  },

  async TOGGLE_GROUP(message) {
    const settings = await updateSettings((current) => {
      current.groups = current.groups.map((g) =>
        g.id === message.groupId ? { ...g, enabled: Boolean(message.enabled) } : g
      );
      return current;
    });
    return { settings };
  },

  async DELETE_GROUP(message) {
    if (!message.groupId || message.groupId === 'uncategorized') {
      throw new Error('Cannot delete the default Uncategorized group.');
    }
    const settings = await updateSettings((current) => {
      current.groups = current.groups.filter((g) => g.id !== message.groupId);
      current.channels = current.channels.map((ch) =>
        ch.group === message.groupId ? { ...ch, group: 'uncategorized' } : ch
      );
      return current;
    });
    return { settings };
  },

  async SET_CHANNEL_GROUP(message) {
    const settings = await updateChannel(message.channelId, {
      group: message.group || 'uncategorized'
    });
    return { settings };
  },

  async RESOLVE_AND_BLOCK_CHANNEL(message) {
    const raw = String(message.input || '').trim();
    if (!raw) {
      throw new Error('Enter a channel URL, @handle, UC... ID, or channel name.');
    }

    let entry;
    try {
      const resolved = await resolveChannel(raw);
      entry = {
        id: resolved.id,
        name: resolved.name,
        handle: resolved.handle || ''
      };
    } catch {
      // Allow plain name/handle/ID fallback if offline or not resolvable
      if (/^UC[A-Za-z0-9_-]{22}$/.test(raw)) {
        entry = { id: raw, name: raw, handle: '' };
      } else if (raw.startsWith('@')) {
        entry = { id: '', name: raw, handle: raw };
      } else {
        entry = { id: '', name: raw, handle: '' };
      }
    }

    const settings = await updateSettings((current) => {
      const list = Array.isArray(current.filters.blockedChannels)
        ? current.filters.blockedChannels
        : [];
      const exists = list.some((b) => {
        if (typeof b === 'string') return b.toLowerCase() === raw.toLowerCase();
        return (
          (entry.id && b.id === entry.id) ||
          (entry.handle && b.handle?.toLowerCase() === entry.handle.toLowerCase()) ||
          (entry.name && b.name?.toLowerCase() === entry.name.toLowerCase())
        );
      });
      if (!exists) {
        list.push(entry);
      }
      current.filters.blockedChannels = list;
      return current;
    });

    return { settings, entry };
  },

  async UNBLOCK_CHANNEL(message) {
    const index = Number(message.index);
    const settings = await updateSettings((current) => {
      const list = Array.isArray(current.filters.blockedChannels)
        ? current.filters.blockedChannels
        : [];
      current.filters.blockedChannels = list.filter((_, i) => i !== index);
      return current;
    });
    return { settings };
  },

  async IMPORT_SETTINGS(message) {
    const data = message.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Imported JSON must be an object.');
    }
    if (data.channels !== undefined && !Array.isArray(data.channels)) {
      throw new Error('Invalid JSON: "channels" must be an array.');
    }

    const sanitizedChannels = (data.channels || [])
      .filter((c) => c && typeof c.id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(c.id))
      .map((c) => ({
        id: c.id,
        name: String(c.name || c.id),
        handle: String(c.handle || ''),
        avatar: String(c.avatar || ''),
        group: String(c.group || 'uncategorized'),
        addedAt: c.addedAt || new Date().toISOString()
      }));

    const settings = await saveSettings({
      version: typeof data.version === 'number' ? data.version : 1,
      channels: sanitizedChannels,
      groups: Array.isArray(data.groups) ? data.groups : undefined,
      filters: data.filters && typeof data.filters === 'object' ? data.filters : undefined,
      feed: data.feed && typeof data.feed === 'object' ? data.feed : undefined
    });

    await ensureRefreshAlarm(settings.feed?.autoRefreshMinutes);
    await saveFeedCache({ videosByChannel: {}, lastFetchedAt: 0, errors: {} });
    if (settings.channels.length > 0) {
      await refreshAllFeeds();
    }

    return { settings };
  },

  async CLEAR_WATCHED() {
    await chrome.storage.local.remove(LOCAL_KEYS.WATCHED_VIDEOS);
    return { watchedCount: 0 };
  },

  async CLEAR_CACHE() {
    await saveFeedCache({ videosByChannel: {}, lastFetchedAt: 0, errors: {} });
    return {};
  },

  async GET_STATS() {
    const [cache, watched] = await Promise.all([getFeedCache(), getWatchedVideos()]);
    const cachedVideoCount = Object.values(cache.videosByChannel || {}).reduce(
      (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
      0
    );
    return {
      watchedCount: Object.keys(watched || {}).length,
      cachedVideoCount,
      lastFetchedAt: cache.lastFetchedAt || 0
    };
  },

  async OPEN_DASHBOARD() {
    await chrome.runtime.openOptionsPage();
    return {};
  }
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = message && MESSAGE_HANDLERS[message.type];
  if (!handler) {
    return false;
  }

  handler(message)
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    });

  return true;
});
