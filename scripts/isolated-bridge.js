(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    adblock: true,
    backgroundPlay: true,
    pipButton: true,
    proBadge: true,
    preferredQuality: 'hd1080',
    playbackSpeed: 1.0,
    volumeBoost: 100
  };

  function applyDomAttributes(settings) {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.ytProEnabled = String(settings.enabled !== false);
    root.dataset.ytProAdblock = String(settings.adblock !== false);
    root.dataset.ytProBadge = String(settings.proBadge !== false);
  }

  function broadcastToMainWorld(settings) {
    if (document.documentElement) {
      applyDomAttributes(settings);
    } else {
      document.addEventListener(
        'DOMContentLoaded',
        () => applyDomAttributes(settings),
        { once: true }
      );
    }
    window.dispatchEvent(new CustomEvent('yt-pro-config', { detail: settings }));
  }

  // Apply defaults synchronously at document_start
  broadcastToMainWorld(DEFAULT_SETTINGS);

  function refreshSettings() {
    try {
      chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
        if (!chrome.runtime.lastError && stored) {
          broadcastToMainWorld(stored);
        }
      });
    } catch (_) {}
  }

  refreshSettings();

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') {
        refreshSettings();
      }
    });

    // Relay commands from Popup or Sleep Timer Service Worker to MAIN world
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'PRO_COMMAND' && msg.command) {
        window.dispatchEvent(
          new CustomEvent('yt-pro-command', { detail: { command: msg.command } })
        );
        sendResponse({ ok: true });
      }
      return false;
    });
  } catch (_) {}

  // Forward blocked ad events to background badge counter
  window.addEventListener('yt-pro-blocked', (e) => {
    const count = Number(e?.detail?.count) || 1;
    try {
      chrome.runtime.sendMessage({ type: 'AD_BLOCKED', count }).catch(() => {});
    } catch (_) {}
  });
})();
