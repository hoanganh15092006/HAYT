(() => {
  'use strict';

  if (location.pathname.startsWith('/live_chat')) return;

  const DEFAULTS = {
    enabled: true,
    adblock: true,
    backgroundPlay: true,
    pipButton: true,
    proBadge: true,
    preferredQuality: 'hd1080',
    playbackSpeed: 1.0,
    volumeBoost: 100
  };

  function syncAttributes(s) {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.ytProEnabled = s.enabled === false ? 'false' : 'true';
    root.dataset.ytProAdblock = s.adblock === false ? 'false' : 'true';
    root.dataset.ytProBadge = s.proBadge === false ? 'false' : 'true';
  }

  function pushConfig(s) {
    if (document.documentElement) {
      syncAttributes(s);
    } else {
      document.addEventListener('DOMContentLoaded', () => syncAttributes(s), { once: true });
    }
    window.dispatchEvent(new CustomEvent('yt-pro-config', { detail: s }));
  }

  pushConfig(DEFAULTS);

  function loadAndPush() {
    try {
      chrome.storage.local.get(DEFAULTS, (res) => {
        if (!chrome.runtime.lastError && res) pushConfig(res);
      });
    } catch (_) {}
  }

  loadAndPush();

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      // Ignore pure counter ticks so we don't re-dispatch config on every blocked ad!
      const keys = Object.keys(changes);
      if (keys.length === 1 && (keys[0] === 'totalBlocked' || keys[0] === 'sleepEndTime')) {
        return;
      }
      loadAndPush();
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'PRO_COMMAND' && msg.command) {
        window.dispatchEvent(new CustomEvent('yt-pro-command', { detail: msg.command }));
        sendResponse({ ok: true });
      }
      return false;
    });
  } catch (_) {}

  window.addEventListener('yt-pro-blocked', (e) => {
    const count = Number(e?.detail) || 1;
    try {
      chrome.runtime.sendMessage({ type: 'AD_BLOCKED', count }).catch(() => {});
    } catch (_) {}
  });
})();
