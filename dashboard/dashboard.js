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
