const els = {
  enabled: document.getElementById('enabledToggle'),
  statusLabel: document.getElementById('statusLabel'),
  tabBlocked: document.getElementById('tabBlocked'),
  totalBlocked: document.getElementById('totalBlocked'),
  pipTriggerBtn: document.getElementById('pipTriggerBtn'),
  adblock: document.getElementById('adblockToggle'),
  bgPlay: document.getElementById('bgPlayToggle'),
  pipBtn: document.getElementById('pipBtnToggle'),
  proBadge: document.getElementById('proBadgeToggle'),
  quality: document.getElementById('qualitySelect'),
  speedValue: document.getElementById('speedValue'),
  speedPresets: document.getElementById('speedPresets'),
  volumeValue: document.getElementById('volumeValue'),
  volumeRange: document.getElementById('volumeRange'),
  sleepStatus: document.getElementById('sleepStatus'),
  sleepButtons: document.getElementById('sleepButtons'),
  resetStatsBtn: document.getElementById('resetStatsBtn')
};

const DEFAULTS = {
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

let currentSleepEndTime = 0;

function fmt(n) {
  return (Number(n) || 0).toLocaleString('vi-VN');
}

function updateMasterLabel(enabled) {
  els.enabled.checked = enabled;
  if (enabled) {
    els.statusLabel.textContent = 'Đang kích hoạt mọi tính năng';
    els.statusLabel.className = 'status active';
  } else {
    els.statusLabel.textContent = 'Đã tạm tắt tiện ích';
    els.statusLabel.className = 'status paused';
  }
}

function highlightSpeed(speed) {
  const num = Number(speed) || 1;
  els.speedValue.textContent = `${num}x`;
  for (const btn of els.speedPresets.querySelectorAll('button')) {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.speed) - num) < 0.01);
  }
}

function renderSleepCountdown() {
  if (!currentSleepEndTime || currentSleepEndTime <= Date.now()) {
    els.sleepStatus.textContent = 'Đang tắt';
    for (const btn of els.sleepButtons.querySelectorAll('button')) {
      btn.classList.toggle('active', btn.dataset.min === '0');
    }
    return;
  }
  const remainSec = Math.max(0, Math.ceil((currentSleepEndTime - Date.now()) / 1000));
  const mins = Math.floor(remainSec / 60);
  const secs = String(remainSec % 60).padStart(2, '0');
  els.sleepStatus.textContent = `Còn ${mins}:${secs}`;
}

function init() {
  chrome.storage.local.get(DEFAULTS, (data) => {
    updateMasterLabel(data.enabled !== false);
    els.adblock.checked = data.adblock !== false;
    els.bgPlay.checked = data.backgroundPlay !== false;
    els.pipBtn.checked = data.pipButton !== false;
    els.proBadge.checked = data.proBadge !== false;
    els.quality.value = data.preferredQuality || 'hd1080';
    highlightSpeed(data.playbackSpeed || 1);

    const vol = Number(data.volumeBoost) || 100;
    els.volumeRange.value = String(vol);
    els.volumeValue.textContent = `${vol}%`;

    els.totalBlocked.textContent = fmt(data.totalBlocked);
    currentSleepEndTime = Number(data.sleepEndTime) || 0;
    renderSleepCountdown();
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tabId = tabs?.[0]?.id;
    if (typeof tabId !== 'number') return;
    chrome.runtime.sendMessage({ type: 'GET_TAB_COUNT', tabId }, (res) => {
      if (!chrome.runtime.lastError && res) {
        els.tabBlocked.textContent = fmt(res.tabBlocked);
      }
    });
  });
}

els.enabled.addEventListener('change', () => {
  const enabled = els.enabled.checked;
  updateMasterLabel(enabled);
  chrome.storage.local.set({ enabled });
});

els.adblock.addEventListener('change', () => {
  chrome.storage.local.set({ adblock: els.adblock.checked });
});

els.bgPlay.addEventListener('change', () => {
  chrome.storage.local.set({ backgroundPlay: els.bgPlay.checked });
});

els.pipBtn.addEventListener('change', () => {
  chrome.storage.local.set({ pipButton: els.pipBtn.checked });
});

els.proBadge.addEventListener('change', () => {
  chrome.storage.local.set({ proBadge: els.proBadge.checked });
});

els.quality.addEventListener('change', () => {
  chrome.storage.local.set({ preferredQuality: els.quality.value });
});

els.speedPresets.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-speed]');
  if (!btn) return;
  const playbackSpeed = Number(btn.dataset.speed) || 1;
  highlightSpeed(playbackSpeed);
  chrome.storage.local.set({ playbackSpeed });
});

els.volumeRange.addEventListener('input', () => {
  const volumeBoost = Number(els.volumeRange.value) || 100;
  els.volumeValue.textContent = `${volumeBoost}%`;
  chrome.storage.local.set({ volumeBoost });
});

els.pipTriggerBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tabId = tabs?.[0]?.id;
    if (typeof tabId === 'number') {
      chrome.tabs
        .sendMessage(tabId, { type: 'PRO_COMMAND', command: 'TOGGLE_PIP' })
        .catch(() => {});
    }
  });
});

els.sleepButtons.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-min]');
  if (!btn) return;
  const minutes = Number(btn.dataset.min) || 0;
  for (const b of els.sleepButtons.querySelectorAll('button')) {
    b.classList.toggle('active', b === btn);
  }
  chrome.runtime.sendMessage({ type: 'SET_SLEEP_TIMER', minutes }, (res) => {
    if (!chrome.runtime.lastError && res) {
      currentSleepEndTime = Number(res.sleepEndTime) || 0;
      renderSleepCountdown();
    }
  });
});

els.resetStatsBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'RESET_STATS' }, () => {
    els.tabBlocked.textContent = '0';
    els.totalBlocked.textContent = '0';
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.totalBlocked) {
    els.totalBlocked.textContent = fmt(changes.totalBlocked.newValue);
  }
  if (changes.sleepEndTime) {
    currentSleepEndTime = Number(changes.sleepEndTime.newValue) || 0;
    renderSleepCountdown();
  }
});

setInterval(renderSleepCountdown, 1000);
init();
