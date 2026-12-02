const SLEEP_ALARM_NAME = 'yt-pro-sleep-timer';
const DNR_RULESET_ID = 'yt_ad_telemetry';

const DEFAULT_CONFIG = {
  enabled: true,
  adblock: true,
  backgroundPlay: true,
  pipButton: true,
  proBadge: true,
  preferredQuality: 'hd1080',
  playbackSpeed: 1.0,
  volumeBoost: 100,
  totalBlocked: 0,
  sleepEndTime: 0
};

function syncDnrRuleset(enabled, adblock) {
  const shouldEnable = enabled !== false && adblock !== false;
  chrome.declarativeNetRequest
    .updateEnabledRulesets(
      shouldEnable
        ? { enableRulesetIds: [DNR_RULESET_ID] }
        : { disableRulesetIds: [DNR_RULESET_ID] }
    )
    .catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(DEFAULT_CONFIG, (current) => {
    const merged = { ...DEFAULT_CONFIG, ...current };
    chrome.storage.local.set(merged);
    syncDnrRuleset(merged.enabled, merged.adblock);
  });
  chrome.action.setBadgeBackgroundColor({ color: '#d97706' }).catch(() => {});
});

function formatBadge(n) {
  if (!n || n <= 0) return '';
  return n > 999 ? '999+' : String(n);
}

const tabKey = (tabId) => `t_${tabId}`;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'AD_BLOCKED') {
    const delta = Math.max(1, Number(msg.count) || 1);
    const tabId = sender?.tab?.id;

    chrome.storage.local.get({ enabled: true, totalBlocked: 0 }, async (data) => {
      if (data.enabled === false) {
        sendResponse({ ok: false });
        return;
      }

      const nextTotal = (Number(data.totalBlocked) || 0) + delta;
      chrome.storage.local.set({ totalBlocked: nextTotal });

      if (typeof tabId === 'number') {
        const key = tabKey(tabId);
        const sess = await chrome.storage.session.get({ [key]: 0 });
        const nextTab = (Number(sess[key]) || 0) + delta;
        await chrome.storage.session.set({ [key]: nextTab });
        chrome.action.setBadgeBackgroundColor({ tabId, color: '#d97706' }).catch(() => {});
        chrome.action.setBadgeText({ tabId, text: formatBadge(nextTab) }).catch(() => {});
      }
      sendResponse({ ok: true, totalBlocked: nextTotal });
    });
    return true;
  }

  if (msg?.type === 'GET_TAB_COUNT') {
    if (typeof msg.tabId !== 'number') {
      sendResponse({ tabBlocked: 0 });
      return false;
    }
    const key = tabKey(msg.tabId);
    chrome.storage.session.get({ [key]: 0 }, (sess) => {
      sendResponse({ tabBlocked: Number(sess[key]) || 0 });
    });
    return true;
  }

  if (msg?.type === 'SET_SLEEP_TIMER') {
    const minutes = Number(msg.minutes) || 0;
    chrome.alarms.clear(SLEEP_ALARM_NAME, () => {
      if (minutes > 0) {
        const sleepEndTime = Date.now() + minutes * 60 * 1000;
        chrome.alarms.create(SLEEP_ALARM_NAME, { delayInMinutes: minutes });
        chrome.storage.local.set({ sleepEndTime }, () => {
          sendResponse({ ok: true, sleepEndTime });
        });
      } else {
        chrome.storage.local.set({ sleepEndTime: 0 }, () => {
          sendResponse({ ok: true, sleepEndTime: 0 });
        });
      }
    });
    return true;
  }

  if (msg?.type === 'RESET_STATS') {
    chrome.storage.session.clear(() => {
      chrome.storage.local.set({ totalBlocked: 0 }, () => {
        sendResponse({ ok: true });
      });
    });
    return true;
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== SLEEP_ALARM_NAME) return;
  chrome.storage.local.set({ sleepEndTime: 0 });
  chrome.tabs.query(
    { url: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'] },
    (tabs) => {
      for (const tab of tabs || []) {
        if (typeof tab.id === 'number') {
          chrome.tabs
            .sendMessage(tab.id, { type: 'PRO_COMMAND', command: 'SLEEP_PAUSE' })
            .catch(() => {});
        }
      }
    }
  );
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    chrome.storage.session.remove(tabKey(tabId)).catch(() => {});
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(tabKey(tabId)).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.enabled || changes.adblock) {
    chrome.storage.local.get({ enabled: true, adblock: true }, (cfg) => {
      syncDnrRuleset(cfg.enabled, cfg.adblock);
    });
  }
});
