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

  const counts = new Map();
  for (const ch of channels) {
    const gid = ch.group || 'uncategorized';
    counts.set(gid, (counts.get(gid) || 0) + 1);
  }

  const prevAddGroup = els.addChannelGroup.value || 'uncategorized';
  els.addChannelGroup.replaceChildren();
  for (const g of groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    els.addChannelGroup.appendChild(opt);
  }
  if (groups.some((g) => g.id === prevAddGroup)) {
    els.addChannelGroup.value = prevAddGroup;
  }

  const prevFilter = selectedGroupFilter;
  els.channelGroupFilter.replaceChildren();
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All categories';
  els.channelGroupFilter.appendChild(allOpt);
  for (const g of groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    els.channelGroupFilter.appendChild(opt);
  }
  if ([...els.channelGroupFilter.options].some((o) => o.value === prevFilter)) {
    els.channelGroupFilter.value = prevFilter;
  } else {
    selectedGroupFilter = 'all';
    els.channelGroupFilter.value = 'all';
  }

  els.groupsList.replaceChildren();
  for (const group of groups) {
    const pill = document.createElement('div');
    pill.className = `group-pill${group.enabled === false ? ' is-disabled' : ''}`;

    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = group.enabled !== false;
    cb.addEventListener('change', async () => {
      try {
        const res = await sendMessage({
          type: 'TOGGLE_GROUP',
          groupId: group.id,
          enabled: cb.checked
        });
        currentSettings = res.settings;
        renderAll();
        setStatus(
          `${group.name} ${cb.checked ? 'enabled' : 'disabled'}.`,
          'ok'
        );
      } catch (err) {
        cb.checked = !cb.checked;
        setStatus(`Error toggling category: ${err.message}`, 'error');
      }
    });

    const nameSpan = document.createElement('span');
    nameSpan.textContent = group.name;

    const countSpan = document.createElement('span');
    countSpan.className = 'group-count';
    countSpan.textContent = `${counts.get(group.id) || 0}`;

    label.appendChild(cb);
    label.appendChild(nameSpan);
    label.appendChild(countSpan);
    pill.appendChild(label);

    if (group.id !== 'uncategorized') {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-del';
      delBtn.title = `Delete ${group.name}`;
      delBtn.textContent = '×';
      delBtn.addEventListener('click', async () => {
        try {
          const res = await sendMessage({ type: 'DELETE_GROUP', groupId: group.id });
          currentSettings = res.settings;
          renderAll();
          setStatus(`Deleted category ${group.name}. Channels moved to Uncategorized.`, 'neutral');
        } catch (err) {
          setStatus(`Error deleting category: ${err.message}`, 'error');
        }
      });
      pill.appendChild(delBtn);
    }

    els.groupsList.appendChild(pill);
  }
}

function renderChannels() {
  const channels = currentSettings?.channels || [];
  const groups = currentSettings?.groups || [];
  const total = channels.length;
  els.channelCountBadge.textContent = `${total} ${total === 1 ? 'channel' : 'channels'}`;

  const q = searchQuery.trim().toLowerCase();
  const filtered = channels.filter((c) => {
    if (selectedGroupFilter !== 'all' && (c.group || 'uncategorized') !== selectedGroupFilter) {
      return false;
    }
    if (!q) return true;
    const hay = `${c.name || ''} ${c.handle || ''} ${c.id || ''} ${c.group || ''}`.toLowerCase();
    return hay.includes(q);
  });

  els.channelListMeta.textContent =
    q || selectedGroupFilter !== 'all'
      ? `${filtered.length} of ${total} channels`
      : `${total} ${total === 1 ? 'channel' : 'channels'}`;

  els.channelList.replaceChildren();

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      total === 0
        ? 'No channels added yet. Paste a YouTube channel URL, @handle, or ID above.'
        : 'No saved channels match your search or category filter.';
    els.channelList.appendChild(empty);
    return;
  }

  const ordered = [...filtered].reverse();

  for (const channel of ordered) {
    const row = document.createElement('div');
    row.className = 'channel-row';

    const main = document.createElement('div');
    main.className = 'channel-main';
    main.appendChild(createAvatarNode(channel));

    const info = document.createElement('div');
    info.className = 'channel-info';

    const titleLine = document.createElement('div');
    titleLine.className = 'channel-title-line';

    const nameLink = document.createElement('a');
    nameLink.className = 'channel-name';
    nameLink.href = `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`;
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';
    nameLink.textContent = channel.name || channel.id;
    titleLine.appendChild(nameLink);

    if (channel.handle) {
      const handleSpan = document.createElement('span');
      handleSpan.className = 'channel-handle';
      handleSpan.textContent = channel.handle;
      titleLine.appendChild(handleSpan);
    }

    const sub = document.createElement('div');
    sub.className = 'channel-sub';

    const idBtn = document.createElement('button');
    idBtn.type = 'button';
    idBtn.className = 'channel-id-btn';
    idBtn.title = 'Copy channel ID';
    idBtn.textContent = channel.id;
    idBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(channel.id);
        setStatus(`Copied ${channel.id} (${channel.name}).`, 'ok');
      } catch {
        setStatus(`Channel ID: ${channel.id}`, 'neutral');
      }
    });
    sub.appendChild(idBtn);

    info.appendChild(titleLine);
    info.appendChild(sub);
    main.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'channel-actions';

    const groupSelect = document.createElement('select');
    groupSelect.className = 'select-input select-inline';
    groupSelect.title = 'Channel category';
    for (const g of groups) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.name;
      groupSelect.appendChild(opt);
    }
    groupSelect.value = groups.some((g) => g.id === channel.group)
      ? channel.group
      : 'uncategorized';

    groupSelect.addEventListener('change', async () => {
      try {
        const res = await sendMessage({
          type: 'SET_CHANNEL_GROUP',
          channelId: channel.id,
          group: groupSelect.value
        });
        currentSettings = res.settings;
        renderAll();
        setStatus(`Moved ${channel.name} to ${groupSelect.selectedOptions[0]?.textContent}.`, 'ok');
      } catch (err) {
        setStatus(`Failed to update category: ${err.message}`, 'error');
      }
    });
    actions.appendChild(groupSelect);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-danger-ghost';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => handleRemoveChannel(channel));
    actions.appendChild(removeBtn);

    row.appendChild(main);
    row.appendChild(actions);
    els.channelList.appendChild(row);
  }
}

function renderFilters() {
  const filters = currentSettings?.filters || {};
  for (const checkbox of els.filterToggles) {
    const key = checkbox.dataset.filter;
    if (key) {
      checkbox.checked = Boolean(filters[key]);
    }
  }

  const keywords = filters.keywordBlocklist || [];
  els.keywordList.replaceChildren();
  if (keywords.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'meta-count';
    empty.textContent = 'No blocked keywords.';
    els.keywordList.appendChild(empty);
  } else {
    keywords.forEach((kw, idx) => {
      const chip = document.createElement('span');
      chip.className = 'kw-chip';
      chip.appendChild(document.createTextNode(kw));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-del';
      delBtn.textContent = '×';
      delBtn.title = `Remove ${kw}`;
      delBtn.addEventListener('click', async () => {
        const next = keywords.filter((_, i) => i !== idx);
        await saveFilterPatch({ keywordBlocklist: next }, `Removed keyword "${kw}".`);
      });

      chip.appendChild(delBtn);
      els.keywordList.appendChild(chip);
    });
  }

  const blocked = filters.blockedChannels || [];
  els.blockedChannelsList.replaceChildren();
  if (blocked.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No blocked channels.';
    els.blockedChannelsList.appendChild(empty);
  } else {
    blocked.forEach((entry, idx) => {
      const row = document.createElement('div');
      row.className = 'blocked-row';

      const left = document.createElement('div');
      const label = typeof entry === 'string' ? entry : entry.name || entry.handle || entry.id;
      const meta =
        typeof entry === 'object'
          ? [entry.handle, entry.id].filter(Boolean).join(' · ')
          : '';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = label;
      left.appendChild(nameSpan);

      if (meta && meta !== label) {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'blocked-meta';
        metaSpan.textContent = meta;
        left.appendChild(metaSpan);
      }

      const unblockBtn = document.createElement('button');
      unblockBtn.type = 'button';
      unblockBtn.className = 'btn-danger-ghost';
      unblockBtn.textContent = 'Unblock';
      unblockBtn.addEventListener('click', async () => {
        try {
          const res = await sendMessage({ type: 'UNBLOCK_CHANNEL', index: idx });
          currentSettings = res.settings;
          renderFilters();
          setInlineStatus(els.filtersStatus, `Unblocked ${label}.`, 'ok');
        } catch (err) {
          setInlineStatus(els.filtersStatus, err.message, 'error');
        }
      });

      row.appendChild(left);
      row.appendChild(unblockBtn);
      els.blockedChannelsList.appendChild(row);
    });
  }
}

function renderFeedSettings() {
  const feed = currentSettings?.feed || {};
  els.feedVideosPerChannel.value = String(feed.videosPerChannel ?? 15);
  els.feedMaxAgeDays.value = String(feed.maxAgeDays ?? 30);
  els.feedSortOrder.value = ['newest', 'popular', 'byChannel'].includes(feed.sortOrder)
    ? feed.sortOrder
    : 'newest';
  els.feedViewMode.value = feed.viewMode === 'list' ? 'list' : 'grid';
  els.feedAutoRefreshMinutes.value = String(feed.autoRefreshMinutes ?? 30);
}

function renderAll() {
  applyTheme(currentSettings?.feed?.theme);
  renderGroups();
  renderChannels();
  renderFilters();
  renderFeedSettings();
}

async function saveFilterPatch(patch, okMessage) {
  try {
    const res = await sendMessage({ type: 'UPDATE_FILTERS', filters: patch });
    currentSettings = res.settings;
    renderFilters();
    setInlineStatus(els.filtersStatus, okMessage, 'ok');
  } catch (err) {
    setInlineStatus(els.filtersStatus, err.message, 'error');
  }
}

function parseBulkChannelTokens(raw) {
  // Strip markdown link targets like [https://www.youtube.com/@foo](https://www.google.com/...)
  const cleaned = raw.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  const tokens = cleaned
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return Array.from(new Set(tokens));
}

async function handleAddChannel(event) {
  event.preventDefault();
  const raw = els.channelInput.value.trim();
  if (!raw) return;

  const tokens = parseBulkChannelTokens(raw);
  const group = els.addChannelGroup.value || 'uncategorized';

  els.addBtn.disabled = true;
  els.channelInput.disabled = true;

  if (tokens.length === 1) {
    setStatus(`Resolving ${tokens[0]}...`, 'neutral');
    try {
      const res = await sendMessage({
        type: 'RESOLVE_AND_ADD_CHANNEL',
        input: tokens[0],
        group
      });
      currentSettings = res.settings;
      renderAll();

      if (res.added) {
        els.channelInput.value = '';
        setStatus(`Added ${res.channel.name} (${res.channel.id}).`, 'ok');
      } else {
        setStatus(`${res.channel.name} is already in your list.`, 'warn');
      }
    } catch (err) {
      setStatus(err.message, 'error');
    } finally {
      els.addBtn.disabled = false;
      els.channelInput.disabled = false;
      els.channelInput.focus();
    }
    return;
  }

  let addedCount = 0;
  let dupCount = 0;
  let failedCount = 0;

  for (let i = 0; i < tokens.length; i++) {
    setStatus(`Resolving ${i + 1} of ${tokens.length}: ${tokens[i]}...`, 'neutral');
    try {
      const res = await sendMessage({
        type: 'RESOLVE_AND_ADD_CHANNEL',
        input: tokens[i],
        group
      });
      currentSettings = res.settings;
      if (res.added) addedCount += 1;
      else dupCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  renderAll();
  els.addBtn.disabled = false;
  els.channelInput.disabled = false;
  if (addedCount > 0) els.channelInput.value = '';
  setStatus(
    `Added ${addedCount} channels (${dupCount} already saved, ${failedCount} failed).`,
    failedCount > 0 && addedCount === 0 ? 'error' : 'ok'
  );
  els.channelInput.focus();
}

async function handleAddGroup(event) {
  event.preventDefault();
  const name = els.groupNameInput.value.trim();
  if (!name) return;

  try {
    const res = await sendMessage({ type: 'ADD_GROUP', name });
    currentSettings = res.settings;
    els.groupNameInput.value = '';
    renderAll();
    setStatus(`Created category ${name}.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleRemoveChannel(channel) {
  try {
    const res = await sendMessage({
      type: 'REMOVE_CHANNEL',
      channelId: channel.id
    });
    currentSettings = res.settings;
    renderAll();
    setStatus(`Removed ${channel.name || channel.id}.`, 'neutral');
  } catch (err) {
    setStatus(`Failed to remove channel: ${err.message}`, 'error');
  }
}

async function handleFilterToggle(checkbox) {
  const key = checkbox.dataset.filter;
  if (!key) return;
  checkbox.disabled = true;
  try {
    const res = await sendMessage({
      type: 'UPDATE_FILTERS',
      filters: { [key]: checkbox.checked }
    });
    currentSettings = res.settings;
    renderFilters();
    setInlineStatus(els.filtersStatus, 'Filter settings saved.', 'ok');
  } catch (err) {
    checkbox.checked = !checkbox.checked;
    setInlineStatus(err.message, 'error');
  } finally {
    checkbox.disabled = false;
  }
}

async function handleAddKeywords(event) {
  event.preventDefault();
  const raw = els.keywordInput.value.trim();
  if (!raw) return;

  const incoming = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (incoming.length === 0) return;

  const existing = currentSettings?.filters?.keywordBlocklist || [];
  const merged = Array.from(new Set([...existing, ...incoming]));
  els.keywordInput.value = '';
  await saveFilterPatch(
    { keywordBlocklist: merged },
    `Added ${incoming.length} keyword${incoming.length === 1 ? '' : 's'} to blocklist.`
  );
}

async function handleBlockChannel(event) {
  event.preventDefault();
  const raw = els.blockChannelInput.value.trim();
  if (!raw) return;

  els.blockChannelBtn.disabled = true;
  try {
    const res = await sendMessage({ type: 'RESOLVE_AND_BLOCK_CHANNEL', input: raw });
    currentSettings = res.settings;
    els.blockChannelInput.value = '';
    renderFilters();
    setInlineStatus(els.filtersStatus, `Blocked ${res.entry.name || res.entry.id}.`, 'ok');
  } catch (err) {
    setInlineStatus(els.filtersStatus, err.message, 'error');
  } finally {
    els.blockChannelBtn.disabled = false;
  }
}

async function handleSaveFeedSettings(event) {
  event.preventDefault();
  const patch = {
    videosPerChannel: Math.max(1, Math.min(50, Number(els.feedVideosPerChannel.value) || 15)),
    maxAgeDays: Math.max(0, Number(els.feedMaxAgeDays.value) || 0),
    sortOrder: ['newest', 'popular', 'byChannel'].includes(els.feedSortOrder.value)
      ? els.feedSortOrder.value
      : 'newest',
    viewMode: els.feedViewMode.value === 'list' ? 'list' : 'grid',
    autoRefreshMinutes: Math.max(5, Math.min(720, Number(els.feedAutoRefreshMinutes.value) || 30))
  };

  try {
    const res = await sendMessage({ type: 'UPDATE_FEED_SETTINGS', feed: patch });
    currentSettings = res.settings;
    renderFeedSettings();
    setInlineStatus(els.feedSettingsStatus, 'Feed settings saved.', 'ok');
  } catch (err) {
    setInlineStatus(els.feedSettingsStatus, err.message, 'error');
  }
}

async function handleSyncSubscriptions() {
  els.syncSubscriptionsBtn.disabled = true;
  setStatus('Syncing your YouTube subscriptions...', 'neutral');
  try {
    const res = await sendMessage({ type: 'SYNC_SUBSCRIPTIONS' });
    if (res.settings) {
      currentSettings = res.settings;
      renderAll();
    }
    if (res.signedIn === false) {
      setStatus('Sign in to YouTube in this browser first, then click Sync Subscriptions.', 'error');
    } else {
      setStatus(`Synced ${res.count ?? currentSettings?.channels?.length ?? 0} subscribed channels from YouTube.`, 'ok');
    }
  } catch (err) {
    setStatus(`Sync failed: ${err.message}`, 'error');
  } finally {
    els.syncSubscriptionsBtn.disabled = false;
  }
}

async function handleRefreshFeedNow() {
  els.refreshFeedNowBtn.disabled = true;
  setInlineStatus(els.feedSettingsStatus, 'Refreshing video cache...', 'neutral');
  try {
    const res = await sendMessage({ type: 'REFRESH_FEED' });
    const count = Object.values(res.cache?.videosByChannel || {}).reduce(
      (sum, list) => sum + list.length,
      0
    );
    const errCount = Object.keys(res.cache?.errors || {}).length;
    const errText = errCount > 0 ? ` (${errCount} errors)` : '';
    setInlineStatus(
      els.feedSettingsStatus,
      `Cached ${count} videos${errText}.`,
      errCount > 0 ? 'error' : 'ok'
    );
  } catch (err) {
    setInlineStatus(els.feedSettingsStatus, `Refresh failed: ${err.message}`, 'error');
  } finally {
    els.refreshFeedNowBtn.disabled = false;
  }
}

function buildExportPayload() {
  return {
    version: currentSettings?.version ?? 1,
    exportedAt: new Date().toISOString(),
    channels: currentSettings?.channels || [],
    groups: currentSettings?.groups || [],
    filters: currentSettings?.filters || {},
    feed: currentSettings?.feed || {}
  };
}

function handleDownloadExport() {
  const json = JSON.stringify(buildExportPayload(), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const dateStr = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `zeronoise-settings-${dateStr}.json`;
  a.click();
  URL.revokeObjectURL(url);
  setInlineStatus(els.ioStatus, 'Settings JSON downloaded.', 'ok');
}

async function handleCopyExport() {
  const json = JSON.stringify(buildExportPayload(), null, 2);
  try {
    await navigator.clipboard.writeText(json);
    setInlineStatus(els.ioStatus, 'Settings JSON copied to clipboard.', 'ok');
  } catch (err) {
    setInlineStatus(els.ioStatus, err.message, 'error');
  }
}

async function handleImportFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    els.importJsonTextarea.value = text;
    setInlineStatus(els.ioStatus, `Loaded ${file.name}. Click Import Settings to apply.`, 'neutral');
  } catch (err) {
    setInlineStatus(els.ioStatus, err.message, 'error');
  }
}

async function handleApplyImport() {
  const raw = els.importJsonTextarea.value.trim();
  if (!raw) {
    setInlineStatus(els.ioStatus, 'Paste JSON or choose a file first.', 'error');
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    setInlineStatus(els.ioStatus, `Invalid JSON: ${err.message}`, 'error');
    return;
  }

  els.importApplyBtn.disabled = true;
  setInlineStatus(els.ioStatus, 'Importing settings and refreshing feed...', 'neutral');
  try {
    const res = await sendMessage({ type: 'IMPORT_SETTINGS', data: parsed });
    currentSettings = res.settings;
    renderAll();
    await refreshLocalStats();
    setInlineStatus(
      els.ioStatus,
      `Imported ${currentSettings.channels.length} channels and ${currentSettings.groups.length} categories.`,
      'ok'
    );
  } catch (err) {
    setInlineStatus(els.ioStatus, `Import failed: ${err.message}`, 'error');
  } finally {
    els.importApplyBtn.disabled = false;
  }
}

async function refreshLocalStats() {
  try {
    const stats = await sendMessage({ type: 'GET_STATS' });
    const synced = stats.lastFetchedAt
      ? new Date(stats.lastFetchedAt).toLocaleString()
      : 'Never';
    els.localStatsText.textContent = `${stats.cachedVideoCount} cached videos · ${stats.watchedCount} watched videos · Last sync: ${synced}`;
  } catch {
    els.localStatsText.textContent = 'Unable to read local stats.';
  }
}

async function handleClearWatched() {
  try {
    await sendMessage({ type: 'CLEAR_WATCHED' });
    await refreshLocalStats();
    setInlineStatus(els.ioStatus, 'Cleared watch history.', 'ok');
  } catch (err) {
    setInlineStatus(els.ioStatus, err.message, 'error');
  }
}

async function handleClearCache() {
  try {
    await sendMessage({ type: 'CLEAR_CACHE' });
    await refreshLocalStats();
    setInlineStatus(els.ioStatus, 'Cleared local video cache.', 'ok');
  } catch (err) {
    setInlineStatus(els.ioStatus, err.message, 'error');
  }
}

async function init() {
  for (const tab of els.tabs) {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  }

  els.themeToggleBtn.addEventListener('click', async () => {
    const cur = currentSettings?.feed?.theme === 'light' ? 'light' : 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    try {
      const res = await sendMessage({ type: 'UPDATE_FEED_SETTINGS', feed: { theme: next } });
      currentSettings = res.settings;
      applyTheme(next);
    } catch (err) {
      setStatus(`Failed to save theme: ${err.message}`, 'error');
    }
  });

  els.addForm.addEventListener('submit', handleAddChannel);
  els.addGroupForm.addEventListener('submit', handleAddGroup);
  els.channelSearch.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderChannels();
  });
  els.channelGroupFilter.addEventListener('change', (e) => {
    selectedGroupFilter = e.target.value;
    renderChannels();
  });

  for (const checkbox of els.filterToggles) {
    checkbox.addEventListener('change', () => handleFilterToggle(checkbox));
  }
  els.keywordForm.addEventListener('submit', handleAddKeywords);
  els.blockChannelForm.addEventListener('submit', handleBlockChannel);

  els.feedSettingsForm.addEventListener('submit', handleSaveFeedSettings);
  els.refreshFeedNowBtn.addEventListener('click', handleRefreshFeedNow);
  els.syncSubscriptionsBtn.addEventListener('click', handleSyncSubscriptions);

  els.exportDownloadBtn.addEventListener('click', handleDownloadExport);
  els.exportCopyBtn.addEventListener('click', handleCopyExport);
  els.importFileInput.addEventListener('change', handleImportFile);
  els.importApplyBtn.addEventListener('click', handleApplyImport);
  els.clearWatchedBtn.addEventListener('click', handleClearWatched);
  els.clearCacheBtn.addEventListener('click', handleClearCache);

  try {
    const res = await sendMessage({ type: 'GET_SETTINGS' });
    currentSettings = res.settings;
  } catch {
    currentSettings = await getSettings();
  }
  renderAll();
  refreshLocalStats();

  onSettingsChanged(async () => {
    currentSettings = await getSettings();
    renderAll();
  });
}

init().catch((err) => {
  setStatus(`Initialization failed: ${err.message}`, 'error');
});
