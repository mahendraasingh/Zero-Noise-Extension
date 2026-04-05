import { getSettings, onSettingsChanged } from '../utils/storage.js';

const els = {
  tabs: Array.from(document.querySelectorAll('.tab')),
  panels: {
    channels: document.getElementById('panel-channels'),
    filters: document.getElementById('panel-filters'),
    feed: document.getElementById('panel-feed'),
    io: document.getElementById('panel-io')
  },
  channelCountBadge: document.getElementById('channelCountBadge'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),

  // Channels & Categories
  addForm: document.getElementById('addChannelForm'),
  channelInput: document.getElementById('channelInput'),
  addChannelGroup: document.getElementById('addChannelGroup'),
  addBtn: document.getElementById('addChannelBtn'),
  syncSubscriptionsBtn: document.getElementById('syncSubscriptionsBtn'),
  statusLog: document.getElementById('statusLog'),
  addGroupForm: document.getElementById('addGroupForm'),
  groupNameInput: document.getElementById('groupNameInput'),
  groupsList: document.getElementById('groupsList'),
  channelSearch: document.getElementById('channelSearch'),
  channelGroupFilter: document.getElementById('channelGroupFilter'),
  channelListMeta: document.getElementById('channelListMeta'),
  channelList: document.getElementById('channelList'),

  // Filters
  filterToggles: Array.from(document.querySelectorAll('.filter-toggle')),
  filtersStatus: document.getElementById('filtersStatus'),
  keywordForm: document.getElementById('keywordForm'),
  keywordInput: document.getElementById('keywordInput'),
  keywordList: document.getElementById('keywordList'),
  blockChannelForm: document.getElementById('blockChannelForm'),
  blockChannelInput: document.getElementById('blockChannelInput'),
  blockChannelBtn: document.getElementById('blockChannelBtn'),
  blockedChannelsList: document.getElementById('blockedChannelsList'),

  // Feed Settings
  feedSettingsForm: document.getElementById('feedSettingsForm'),
  feedVideosPerChannel: document.getElementById('feedVideosPerChannel'),
  feedMaxAgeDays: document.getElementById('feedMaxAgeDays'),
  feedSortOrder: document.getElementById('feedSortOrder'),
  feedViewMode: document.getElementById('feedViewMode'),
  feedAutoRefreshMinutes: document.getElementById('feedAutoRefreshMinutes'),
  refreshFeedNowBtn: document.getElementById('refreshFeedNowBtn'),
  feedSettingsStatus: document.getElementById('feedSettingsStatus'),

  // Backup & Data
  exportDownloadBtn: document.getElementById('exportDownloadBtn'),
  exportCopyBtn: document.getElementById('exportCopyBtn'),
  clearWatchedBtn: document.getElementById('clearWatchedBtn'),
  clearCacheBtn: document.getElementById('clearCacheBtn'),
  localStatsText: document.getElementById('localStatsText'),
  importFileInput: document.getElementById('importFileInput'),
  importJsonTextarea: document.getElementById('importJsonTextarea'),
  importApplyBtn: document.getElementById('importApplyBtn'),
  ioStatus: document.getElementById('ioStatus')
};

let currentSettings = null;
let searchQuery = '';
let selectedGroupFilter = 'all';

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', mode);
}

function setStatus(message, tone = 'neutral') {
  els.statusLog.className = 'status-text';
  if (tone === 'ok') els.statusLog.classList.add('is-ok');
  if (tone === 'error') els.statusLog.classList.add('is-error');
  if (tone === 'warn') els.statusLog.classList.add('is-warn');
  els.statusLog.textContent = message;
}

function setInlineStatus(el, msg, tone = 'neutral') {
  el.className = 'status-text';
  if (tone === 'ok') el.classList.add('is-ok');
  if (tone === 'error') el.classList.add('is-error');
  if (tone === 'warn') el.classList.add('is-warn');
  el.textContent = msg;
}

function sendMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response) {
        reject(new Error('No response from background service worker.'));
        return;
      }
      if (!response.ok) {
        reject(new Error(response.error || 'Unknown error.'));
        return;
      }
      resolve(response);
    });
  });
}

function switchTab(tabName) {
  for (const tab of els.tabs) {
    const active = tab.dataset.tab === tabName;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }

  for (const [name, panel] of Object.entries(els.panels)) {
    const active = name === tabName;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  }

  if (tabName === 'io') {
    refreshLocalStats();
  }
}

function createAvatarNode(channel) {
  const makeFallback = () => {
    const box = document.createElement('span');
    box.className = 'channel-avatar-fallback';
    const letter = (channel.name || channel.handle || 'C').replace(/^@/, '').charAt(0).toUpperCase();
    box.textContent = letter || 'C';
    return box;
  };

  if (!channel.avatar) {
    return makeFallback();
  }

  const img = document.createElement('img');
  img.className = 'channel-avatar';
  img.src = channel.avatar;
  img.alt = `${channel.name || channel.id} avatar`;
  img.loading = 'lazy';
  img.addEventListener('error', () => {
    img.replaceWith(makeFallback());
  });
  return img;
}

function renderGroups() {
  const groups = currentSettings?.groups || [];
  const channels = currentSettings?.channels || [];

