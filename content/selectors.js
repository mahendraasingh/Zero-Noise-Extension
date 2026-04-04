/**
 * Centralized YouTube DOM selectors for CleanTube.
 * Keeping all selectors in one config file makes maintenance straightforward
 * when YouTube updates its Polymer / Web Component markup.
 *
 * Loaded before `content/content.js` as a classic content script and attached
 * to `globalThis.CleanTubeSelectors`.
 */
(function initSelectors(root) {
  const SELECTORS = {
    // Shorts shelves, cards, and navigation links
    shortsShelves: [
      'ytd-reel-shelf-renderer',
      'ytd-rich-shelf-renderer[is-shorts]',
      'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
      'ytd-rich-section-renderer:has(a[href*="/shorts/"])',
      'grid-shelf-view-model:has(a[href*="/shorts/"])'
    ],
    shortsItems: [
      'ytm-shorts-lockup-view-model',
      'ytm-shorts-lockup-view-model-v2',
      'ytd-reel-item-renderer',
      'ytd-video-renderer:has(a[href*="/shorts/"])',
      'ytd-grid-video-renderer:has(a[href*="/shorts/"])',
      'ytd-rich-item-renderer:has(a[href*="/shorts/"])',
      'ytd-compact-video-renderer:has(a[href*="/shorts/"])'
    ],
    shortsNavEntries: [
      'ytd-guide-entry-renderer:has(a[title="Shorts"])',
      'ytd-guide-entry-renderer:has(a[href="/shorts"])',
      'ytd-mini-guide-entry-renderer:has(a[title="Shorts"])',
      'ytd-mini-guide-entry-renderer:has(a[href="/shorts"])',
      'yt-tab-shape[tab-title="Shorts"]',
      'tp-yt-paper-tab:has([tab-title="Shorts"])'
    ],

    // Home page recommendations feed
    homeFeed: [
      'ytd-browse[page-subtype="home"]',
      'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer'
    ],

    // Watch page related sidebar (preserves #playlist if watching a playlist)
    watchRelated: [
      '#secondary #related',
      'ytd-watch-next-secondary-results-renderer',
      '#secondary-inner > ytd-watch-next-secondary-results-renderer'
    ],
    watchSecondary: '#secondary',
    watchPlaylist: '#secondary #playlist, ytd-playlist-panel-renderer',

    // Watch page comments
    comments: [
      'ytd-comments#comments',
      '#comments'
    ],

    // Video player end-screens & up-next overlays
    endScreens: [
      '.ytp-ce-element',
      '.ytp-endscreen-content',
      '.html5-endscreen',
      '.ytp-videowall-still',
      '.ytp-suggestion-set',
      '.ytp-upnext'
    ],

    // Autoplay toggle button inside player controls
    autoplayToggleContainers: [
