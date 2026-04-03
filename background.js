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
