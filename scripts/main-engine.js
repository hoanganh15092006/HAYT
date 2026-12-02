(() => {
  'use strict';

  if (window.__ytProSuiteInstalled) return;
  window.__ytProSuiteInstalled = true;

  const config = {
    enabled: true,
    adblock: true,
    backgroundPlay: true,
    pipButton: true,
    proBadge: true,
    preferredQuality: 'hd1080',
    playbackSpeed: 1.0,
    volumeBoost: 100
  };

  // Sync config from isolated content script bridge
  window.addEventListener('yt-pro-config', (e) => {
    const next = e?.detail;
    if (!next || typeof next !== 'object') return;
    Object.assign(config, next);
    applyPlaybackEnhancements();
    syncPiPButton();
  });

  // Handle direct commands from Popup / Background (PiP toggle, Sleep Timer pause)
  window.addEventListener('yt-pro-command', (e) => {
    const cmd = e?.detail?.command;
    if (cmd === 'TOGGLE_PIP') {
      togglePictureInPicture();
    } else if (cmd === 'SLEEP_PAUSE') {
      pauseForSleepTimer();
    }
  });

  // Throttled ad-blocked counter reporter
  let pendingBlocked = 0;
  let reportTimer = null;
  function reportBlocked(count = 1) {
    if (count <= 0) return;
    pendingBlocked += count;
    if (!reportTimer) {
      reportTimer = setTimeout(() => {
        const total = pendingBlocked;
        pendingBlocked = 0;
        reportTimer = null;
        window.dispatchEvent(
          new CustomEvent('yt-pro-blocked', { detail: { count: total } })
        );
      }, 600);
    }
  }

  // =========================================================================
  // 1. STEALTH NATIVE FUNCTION SPOOFING
  // =========================================================================
  const nativeToString = Function.prototype.toString;
  const spoofedFns = new WeakMap();

  function markNative(wrappedFn, originalFn) {
    try {
      spoofedFns.set(wrappedFn, nativeToString.call(originalFn));
    } catch (_) {}
    return wrappedFn;
  }

  try {
    const patchedToString = function toString() {
      if (spoofedFns.has(this)) return spoofedFns.get(this);
      return nativeToString.call(this);
    };
    markNative(patchedToString, nativeToString);
    Function.prototype.toString = patchedToString;
  } catch (_) {}

  // =========================================================================
  // 2. BACKGROUND PLAY & NONSTOP IDLE PREVENTION
  // =========================================================================
  document.addEventListener(
    'visibilitychange',
    (e) => {
      if (config.enabled && config.backgroundPlay) {
        e.stopImmediatePropagation();
      }
    },
    true
  );

  document.addEventListener(
    'webkitvisibilitychange',
    (e) => {
      if (config.enabled && config.backgroundPlay) {
        e.stopImmediatePropagation();
      }
    },
    true
  );

  try {
    const origHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    const origVis = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');

    if (origHidden?.get) {
      Object.defineProperty(Document.prototype, 'hidden', {
        configurable: true,
        enumerable: true,
        get() {
          if (config.enabled && config.backgroundPlay) return false;
          return origHidden.get.call(this);
        }
      });
    }
    if (origVis?.get) {
      Object.defineProperty(Document.prototype, 'visibilityState', {
        configurable: true,
        enumerable: true,
        get() {
          if (config.enabled && config.backgroundPlay) return 'visible';
          return origVis.get.call(this);
        }
      });
    }
  } catch (_) {}

  // Keep YouTube's internal last-active timestamp (_lact) fresh so NonStop never pauses
  setInterval(() => {
    if (config.enabled && config.backgroundPlay) {
      try {
        if ('_lact' in window) {
          window._lact = Date.now();
        }
      } catch (_) {}
    }
  }, 25000);

  // =========================================================================
  // 3. PAYLOAD SANITIZER (AD-FREE + PREMIUM UPSELL + NONSTOP)
  // =========================================================================
  const PLAYER_AD_KEYS = [
    'adPlacements',
    'playerAds',
    'adSlots',
    'adBreakHeartbeatParams'
  ];

  const AD_AND_UPSELL_RENDERERS = new Set([
    'adSlotRenderer',
    'inFeedAdLayoutRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer',
    'compactPromotedVideoRenderer',
    'bannerPromoRenderer',
    'statementBannerRenderer',
    'mastheadAdRenderer',
    'mealbarPromoRenderer',
    'playerLegacyDesktopWatchAdsRenderer',
    'brandVideoSingletonRenderer',
    'brandVideoShelfRenderer',
    'actionCompanionAdRenderer',
    'displayAdRenderer'
  ]);

  const SKIP_KEYS = new Set([
    'streamingData',
    'storyboards',
    'captions',
    'microformat',
    'annotations',
    'cards',
    'attestation',
    'frameworkUpdates',
    'loggingContext',
    'responseContext'
  ]);

  function isRemovableItem(item) {
    if (!item || typeof item !== 'object') return false;
    for (const key of Object.keys(item)) {
      if (AD_AND_UPSELL_RENDERERS.has(key)) return true;
    }
    if (item.richItemRenderer?.content && isRemovableItem(item.richItemRenderer.content)) {
      return true;
    }
    return false;
  }

  function sanitizePayload(root) {
    if (!config.enabled || !root || typeof root !== 'object') return root;

    let removed = 0;
    const seen = new WeakSet();

    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 14 || seen.has(node)) return;
      seen.add(node);

      if (Array.isArray(node)) {
        if (config.adblock) {
          for (let i = node.length - 1; i >= 0; i--) {
            if (isRemovableItem(node[i])) {
              node.splice(i, 1);
              removed++;
            } else {
              walk(node[i], depth + 1);
            }
          }
        } else {
          for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        }
        return;
      }

      if (config.adblock) {
        for (const adKey of PLAYER_AD_KEYS) {
          if (adKey in node && node[adKey] !== undefined) {
            delete node[adKey];
            removed++;
          }
        }

        const msgRenderers = node.auxiliaryUi?.messageRenderers;
        if (msgRenderers && typeof msgRenderers === 'object') {
          if ('bkaEnforcementMessageViewModel' in msgRenderers) {
            delete msgRenderers.bkaEnforcementMessageViewModel;
            removed++;
          }
          if ('enforcementMessageViewModel' in msgRenderers) {
            delete msgRenderers.enforcementMessageViewModel;
            removed++;
          }
          if ('upsellDialogRenderer' in msgRenderers) {
            delete msgRenderers.upsellDialogRenderer;
          }
        }

        if (node.openPopupConfig?.supportedPopups) {
          node.openPopupConfig.supportedPopups.adBlockMessageViewModel = false;
        }
      }

      // Strip NonStop "Are you still watching?" idle interrupt payloads
      if (config.backgroundPlay) {
        if ('youThereRenderer' in node) delete node.youThereRenderer;
        if ('youThereData' in node) delete node.youThereData;
      }

      for (const key of Object.keys(node)) {
        if (SKIP_KEYS.has(key)) continue;
        if (config.adblock && AD_AND_UPSELL_RENDERERS.has(key)) {
          delete node[key];
          removed++;
          continue;
        }
        const val = node[key];
        if (val && typeof val === 'object') {
          walk(val, depth + 1);
        }
      }
    }

    try {
      walk(root, 0);
      if (removed > 0) reportBlocked(removed);
    } catch (_) {}

    return root;
  }

  function hookGlobalProperty(propName) {
    let internalValue = window[propName];
    if (internalValue && typeof internalValue === 'object') {
      sanitizePayload(internalValue);
    }
    try {
      Object.defineProperty(window, propName, {
        configurable: true,
        enumerable: true,
        get() {
          return internalValue;
        },
        set(newValue) {
          internalValue =
            newValue && typeof newValue === 'object'
              ? sanitizePayload(newValue)
              : newValue;
        }
      });
    } catch (_) {}
  }

  hookGlobalProperty('ytInitialPlayerResponse');
  hookGlobalProperty('ytInitialData');

  const origJsonParse = JSON.parse;
  JSON.parse = markNative(function parse(text, reviver) {
    const parsed = origJsonParse.call(this, text, reviver);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof text === 'string' &&
      (text.includes('adPlacements') ||
        text.includes('playerAds') ||
        text.includes('adSlots') ||
        text.includes('adSlotRenderer') ||
        text.includes('mealbarPromoRenderer') ||
        text.includes('youThere') ||
        text.includes('EnforcementMessageViewModel') ||
        text.includes('promotedSparkles'))
    ) {
      sanitizePayload(parsed);
    }
    return parsed;
  }, origJsonParse);

  const origResponseJson = Response.prototype.json;
  Response.prototype.json = markNative(async function json() {
    const data = await origResponseJson.call(this);
    if (data && typeof data === 'object') {
      const url = this.url || '';
      if (!url || url.includes('/youtubei/v1/')) {
        sanitizePayload(data);
      }
    }
    return data;
  }, origResponseJson);

  // =========================================================================
  // 4. AUTO-HD QUALITY, CUSTOM PLAYBACK SPEED & VOLUME BOOSTER
  // =========================================================================
  const QUALITY_ORDER = [
    'highres',
    'hd2880',
    'hd2160',
    'hd1440',
    'hd1080',
    'hd720',
    'large',
    'medium',
    'small',
    'tiny'
  ];

  let lastQualityVideoId = null;

  function applyAutoQuality(player) {
    if (!config.enabled || !player || config.preferredQuality === 'auto') return;
    try {
      const videoData = typeof player.getVideoData === 'function' ? player.getVideoData() : null;
      const videoId = videoData?.video_id || location.search;
      const available =
        typeof player.getAvailableQualityLevels === 'function'
          ? player.getAvailableQualityLevels()
          : [];
      if (!Array.isArray(available) || available.length === 0) return;

      let chosen = null;
      if (config.preferredQuality === 'max') {
        chosen = available[0];
      } else {
        const targetIdx = QUALITY_ORDER.indexOf(config.preferredQuality);
        if (targetIdx !== -1) {
          for (let i = targetIdx; i < QUALITY_ORDER.length; i++) {
            if (available.includes(QUALITY_ORDER[i])) {
              chosen = QUALITY_ORDER[i];
              break;
            }
          }
        }
        if (!chosen) chosen = available[0];
      }

      if (chosen && videoId !== lastQualityVideoId) {
        if (typeof player.setPlaybackQualityRange === 'function') {
          player.setPlaybackQualityRange(chosen, chosen);
        }
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality(chosen);
        }
        lastQualityVideoId = videoId;
      }
    } catch (_) {}
  }

  // Web Audio GainNode booster (lazily initialized only when volumeBoost > 100%)
  const audioBoostMap = new WeakMap();

  function applyVolumeBoost(video) {
    if (!video) return;
    const targetGain = config.enabled ? Math.max(1, (Number(config.volumeBoost) || 100) / 100) : 1;
    let entry = audioBoostMap.get(video);

    if (targetGain <= 1.001 && !entry) {
      return; // Keep native audio untouched unless boost is requested
    }

    try {
      if (!entry) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(video);
        const gainNode = ctx.createGain();
        source.connect(gainNode);
        gainNode.connect(ctx.destination);
        entry = { ctx, gainNode };
        audioBoostMap.set(video, entry);
      }
      if (entry.ctx.state === 'suspended') {
        entry.ctx.resume().catch(() => {});
      }
      entry.gainNode.gain.value = targetGain;
    } catch (_) {}
  }

  function applyPlaybackEnhancements() {
    const player = document.getElementById('movie_player');
    if (!player) return;

    const isAd =
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting');
    if (isAd) return;

    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    if (video) {
      if (config.enabled) {
        const desiredSpeed = Math.min(4, Math.max(0.25, Number(config.playbackSpeed) || 1));
        if (Math.abs(video.playbackRate - desiredSpeed) > 0.01) {
          video.playbackRate = desiredSpeed;
        }
      }
      applyVolumeBoost(video);
    }

    applyAutoQuality(player);
  }

  // =========================================================================
  // 5. FLOATING PICTURE-IN-PICTURE (PiP) + IN-PLAYER BUTTON + TOAST
  // =========================================================================
  function showToast(message) {
    let toast = document.getElementById('yt-pro-suite-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'yt-pro-suite-toast';
      toast.style.cssText = [
        'position:fixed',
        'bottom:28px',
        'left:50%',
        'transform:translateX(-50%)',
        'background:rgba(15,15,18,0.94)',
        'color:#fff',
        'border:1px solid rgba(245,158,11,0.5)',
        'padding:10px 18px',
        'border-radius:999px',
        'font-family:Roboto,Arial,sans-serif',
        'font-size:13px',
        'font-weight:500',
        'z-index:2147483647',
        'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
        'pointer-events:none',
        'transition:opacity 0.25s ease'
      ].join(';');
      document.body?.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.opacity = '1';
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
      toast.style.opacity = '0';
    }, 2400);
  }

  async function togglePictureInPicture() {
    const video =
      document.querySelector('#movie_player video.html5-main-video') ||
      document.querySelector('video');
    if (!video) return;

    try {
      video.removeAttribute('disablepictureinpicture');
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
        showToast('YT Pro: Đã bật cửa sổ nổi (Alt + P để thoát)');
      }
    } catch (_) {
      showToast('Hãy mở một video đang phát để bật cửa sổ nổi PiP');
    }
  }

  function pauseForSleepTimer() {
    const player = document.getElementById('movie_player');
    const video = document.querySelector('video');
    try {
      if (player && typeof player.pauseVideo === 'function') {
        player.pauseVideo();
      } else if (video) {
        video.pause();
      }
      showToast('YT Pro Suite: Đã tạm dừng phát theo hẹn giờ ngủ');
    } catch (_) {}
  }

  // Keyboard shortcut Alt + P for quick Picture-in-Picture
  window.addEventListener('keydown', (e) => {
    if (!config.enabled) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyP') {
      const activeTag = document.activeElement?.tagName || '';
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
        return;
      }
      e.preventDefault();
      togglePictureInPicture();
    }
  });

  function syncPiPButton() {
    const rightControls = document.querySelector('#movie_player .ytp-right-controls');
    if (!rightControls) return;

    let btn = document.getElementById('yt-pro-pip-btn');
    if (!config.enabled || !config.pipButton) {
      if (btn) btn.style.display = 'none';
      return;
    }

    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'yt-pro-pip-btn';
      btn.className = 'ytp-button';
      btn.type = 'button';
      btn.title = 'Cửa sổ nổi PiP (Alt + P) — YT Pro Suite';
      btn.setAttribute('aria-label', 'Picture in Picture');
      btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;vertical-align:top;';

      // Build SVG via DOM APIs (safe under YouTube Trusted Types CSP!)
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '24');
      svg.setAttribute('height', '24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', '#ffffff');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');

      const outerRect = document.createElementNS(svgNS, 'rect');
      outerRect.setAttribute('x', '2');
      outerRect.setAttribute('y', '4');
      outerRect.setAttribute('width', '20');
      outerRect.setAttribute('height', '15');
      outerRect.setAttribute('rx', '2');

      const innerRect = document.createElementNS(svgNS, 'rect');
      innerRect.setAttribute('x', '11');
      innerRect.setAttribute('y', '11');
      innerRect.setAttribute('width', '9');
      innerRect.setAttribute('height', '6');
      innerRect.setAttribute('rx', '1');
      innerRect.setAttribute('fill', '#f59e0b');
      innerRect.setAttribute('stroke', '#f59e0b');

      svg.appendChild(outerRect);
      svg.appendChild(innerRect);
      btn.appendChild(svg);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePictureInPicture();
      });

      rightControls.insertBefore(btn, rightControls.firstChild);
    } else {
      btn.style.display = 'inline-flex';
    }
  }

  // =========================================================================
  // 6. ZERO-FRAME AD GUARD, ANTI-ENFORCEMENT & NONSTOP DIALOG AUTO-CONFIRM
  // =========================================================================
  let wasInAd = false;
  let savedMute = null;

  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    '.ytp-ad-overlay-close-button'
  ].join(', ');

  function runPlayerAndDialogGuards() {
    if (!config.enabled) return;

    const player = document.getElementById('movie_player');
    if (player && config.adblock) {
      const isAd =
        player.classList.contains('ad-showing') ||
        player.classList.contains('ad-interrupting');
      const video = player.querySelector('video.html5-main-video') || player.querySelector('video');

      if (isAd) {
        if (!wasInAd && video) {
          savedMute = video.muted;
          wasInAd = true;
          reportBlocked(1);
        }
        if (video) video.muted = true;

        try {
          if (typeof player.skipAd === 'function') player.skipAd();
          if (typeof player.finishAd === 'function') player.finishAd();
        } catch (_) {}

        for (const btn of player.querySelectorAll(SKIP_SELECTORS)) {
          try {
            btn.click();
          } catch (_) {}
        }

        if (video && Number.isFinite(video.duration) && video.duration > 0) {
          try {
            if (video.currentTime < video.duration - 0.05) {
              video.currentTime = video.duration;
            }
            video.playbackRate = 16;
          } catch (_) {}
        }
      } else if (wasInAd) {
        wasInAd = false;
        if (video && savedMute !== null) {
          video.muted = savedMute;
          savedMute = null;
        }
        applyPlaybackEnhancements();
      }
    }

    // Dismiss Anti-Adblock Enforcement Dialog
    if (config.adblock) {
      const enforcement = document.querySelector(
        'ytd-enforcement-message-view-model, yt-enforcement-message-view-model'
      );
      if (enforcement) {
        const dialog = enforcement.closest('tp-yt-paper-dialog');
        if (dialog) dialog.remove();
        else enforcement.remove();

        const backdrop = document.querySelector('tp-yt-iron-overlay-backdrop.opened');
        if (backdrop) {
          backdrop.classList.remove('opened');
          backdrop.style.display = 'none';
        }
        document.body?.style?.removeProperty('overflow');
        document.documentElement?.style?.removeProperty('overflow');
        try {
          player?.playVideo?.();
        } catch (_) {}
        reportBlocked(1);
      }
    }

    // NonStop: Auto-confirm ONLY "Video paused. Continue watching?" idle dialogs
    if (config.backgroundPlay) {
      const youThereEls = document.querySelectorAll(
        'yt-you-there-renderer, ytmusic-you-there-renderer'
      );
      for (const el of youThereEls) {
        const btn = el.querySelector('button');
        if (btn && el.offsetParent !== null) {
          try {
            btn.click();
            player?.playVideo?.();
          } catch (_) {}
        }
      }

      const confirmDialogs = document.querySelectorAll('yt-confirm-dialog-renderer');
      for (const dlg of confirmDialogs) {
        if (dlg.offsetParent === null) continue;
        const text = (dlg.textContent || '').toLowerCase();
        const isIdlePrompt =
          text.includes('continue watching') ||
          text.includes('video paused') ||
          text.includes('tiếp tục xem') ||
          text.includes('video đã tạm dừng');
        if (!isIdlePrompt) continue;

        const confirmBtn = dlg.querySelector('#confirm-button button');
        if (confirmBtn) {
          try {
            confirmBtn.click();
            player?.playVideo?.();
          } catch (_) {}
        }
      }
    }

    syncPiPButton();
  }

  let rafPending = false;
  function scheduleGuard() {
    if (rafPending || !config.enabled) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      runPlayerAndDialogGuards();
      applyPlaybackEnhancements();
    });
  }

  function initObserver() {
    const root = document.documentElement || document;
    if (!root) return;
    const obs = new MutationObserver(() => {
      if (config.enabled) scheduleGuard();
    });
    obs.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
  }

  if (document.documentElement) {
    initObserver();
  } else {
    document.addEventListener('DOMContentLoaded', initObserver, { once: true });
  }

  window.addEventListener('yt-navigate-finish', () => {
    lastQualityVideoId = null;
    setTimeout(scheduleGuard, 150);
    setTimeout(applyPlaybackEnhancements, 600);
  });

  window.addEventListener('yt-page-data-updated', scheduleGuard, { passive: true });
})();
