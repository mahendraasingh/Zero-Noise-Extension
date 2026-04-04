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
      '.ytp-autonav-toggle-button-container'
    ],
    autoplayButton: '.ytp-autonav-toggle-button[aria-checked="true"]',

    // Topbar notification bell
    notificationBell: [
      'ytd-notification-topbar-button-renderer'
    ],

    // Sidebar Explore / Trending / promotional entries
    exploreLinks: [
      'ytd-guide-entry-renderer:has(a[href="/feed/trending"])',
      'ytd-guide-entry-renderer:has(a[href="/feed/explore"])',
      'ytd-guide-entry-renderer:has(a[href="/gaming"])',
      'ytd-guide-entry-renderer:has(a[href="/podcasts"])',
      'ytd-guide-entry-renderer:has(a[href*="/feed/storefront"])',
      'ytd-guide-entry-renderer:has(a[href*="/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ"])',
      'ytd-guide-section-renderer:has(a[href="/feed/trending"])',
      'ytd-guide-section-renderer:has(a[href="/gaming"])'
    ],

    // Video / channel containers for search, channel, and browse pages (Phase 4)
    videoRenderers: [
      'ytd-video-renderer',
      'ytd-rich-item-renderer',
      'ytd-grid-video-renderer',
      'ytd-compact-video-renderer',
      'ytd-playlist-renderer',
      'ytd-channel-renderer',
      'ytd-radio-renderer',
      'yt-lockup-view-model'
    ],
    searchResultsRoot: 'ytd-search #contents ytd-section-list-renderer',
    searchShelvesToHideInWhitelist: [
      'ytd-search ytd-shelf-renderer',
      'ytd-search ytd-horizontal-card-list-renderer',
      'ytd-search ytd-reel-shelf-renderer',
      'ytd-search ytd-ad-slot-renderer'
    ],
    channelPageRoot: 'ytd-browse[page-subtype="channels"]',
    channelPageContents: 'ytd-browse[page-subtype="channels"] #contents.ytd-section-list-renderer, ytd-browse[page-subtype="channels"] ytd-rich-grid-renderer, ytd-browse[page-subtype="channels"] ytd-tabbed-page-header',
    channelPageVideos: 'ytd-browse[page-subtype="channels"] #primary, ytd-browse[page-subtype="channels"] ytd-two-column-browse-results-renderer',
    channelLinkInCard: [
      'ytd-channel-name a',
      '#channel-info a[href*="/@"]',
      '#channel-info a[href*="/channel/"]',
      '#text-container a[href*="/@"]',
      '#text-container a[href*="/channel/"]',
      'a.yt-simple-endpoint[href^="/@"]',
      'a.yt-simple-endpoint[href^="/channel/"]',
      'a[href^="/@"]',
      'a[href^="/channel/"]'
    ],
    channelNameInCard: [
      'ytd-channel-name #text',
      'ytd-channel-name yt-formatted-string',
      '#channel-title #text',
      '#channel-info #text'
    ],
    videoTitleInCard: [
      '#video-title',
      'a#video-title-link',
      'h3 a',
      '.yt-lockup-metadata-view-model__title'
    ]
  };

  root.CleanTubeSelectors = SELECTORS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
