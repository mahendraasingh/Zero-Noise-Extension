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
