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
