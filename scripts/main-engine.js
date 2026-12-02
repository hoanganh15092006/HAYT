(() => {
  'use strict';

  // Fast exit for auxiliary YouTube sub-routes (e.g. live chat frame)
  if (window.__ytProV2 || location.pathname.startsWith('/live_chat')) return;
  window.__ytProV2 = true;

  const cfg = {
    enabled: true,
    adblock: true,
    backgroundPlay: true,
    pipButton: true,
    proBadge: true,
    preferredQuality: 'hd1080',
    playbackSpeed: 1.0,
    volumeBoost: 100
  };

  // Batch blocked-ad telemetry (3s window) so Service Worker stays asleep
  let pendingBlocked = 0;
  let flushTimer = 0;

  function addBlocked(n) {
    if (n <= 0) return;
    pendingBlocked += n;
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        const count = pendingBlocked;
        pendingBlocked = 0;
        flushTimer = 0;
        window.dispatchEvent(new CustomEvent('yt-pro-blocked', { detail: count }));
      }, 3000);
    }
  }

  // =========================================================================
  // 1. STEALTH NATIVE FUNCTION SPOOFING (O(1) WeakMap)
  // =========================================================================
  const nativeToString = Function.prototype.toString;
  const nativeSigs = new WeakMap();

  function asNative(fn, orig) {
    try {
      nativeSigs.set(fn, nativeToString.call(orig));
    } catch (_) {}
    return fn;
  }

  try {
    Function.prototype.toString = asNative(function toString() {
      const sig = nativeSigs.get(this);
      return sig !== undefined ? sig : nativeToString.call(this);
    }, nativeToString);
  } catch (_) {}

  // =========================================================================
  // 2. O(1) ZERO-ALLOCATION PAYLOAD SANITIZER (NO RECURSION, NO Object.keys)
  // =========================================================================
  function isAdSlotItem(item) {
    if (!item || typeof item !== 'object') return false;
    if (
      item.adSlotRenderer ||
      item.inFeedAdLayoutRenderer ||
      item.promotedSparklesWebRenderer ||
      item.promotedSparklesTextSearchRenderer ||
      item.promotedVideoRenderer ||
      item.compactPromotedVideoRenderer ||
      item.bannerPromoRenderer ||
      item.statementBannerRenderer ||
      item.brandVideoSingletonRenderer ||
      item.brandVideoShelfRenderer ||
      item.searchPyvRenderer ||
      item.playerLegacyDesktopWatchAdsRenderer
    ) {
      return true;
    }
    const richContent = item.richItemRenderer?.content;
    if (
      richContent &&
      (richContent.adSlotRenderer ||
        richContent.inFeedAdLayoutRenderer ||
        richContent.promotedSparklesWebRenderer)
    ) {
      return true;
    }
    const secContent = item.richSectionRenderer?.content;
    if (
      secContent &&
      (secContent.statementBannerRenderer ||
        secContent.bannerPromoRenderer ||
        secContent.brandVideoShelfRenderer)
    ) {
      return true;
    }
    return false;
  }

  function cleanFlatList(arr) {
    if (!cfg.adblock || !Array.isArray(arr)) return 0;
    let count = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (isAdSlotItem(arr[i])) {
        arr.splice(i, 1);
        count++;
      }
    }
    return count;
  }

  function cleanPlayerNode(p) {
    if (!p || typeof p !== 'object') return 0;
    let count = 0;

    if (cfg.adblock) {
      if (p.adPlacements !== undefined) {
        delete p.adPlacements;
        count++;
      }
      if (p.playerAds !== undefined) {
        delete p.playerAds;
        count++;
      }
      if (p.adSlots !== undefined) {
        delete p.adSlots;
        count++;
      }
      if (p.adBreakHeartbeatParams !== undefined) {
        delete p.adBreakHeartbeatParams;
        count++;
      }

      const msg = p.auxiliaryUi?.messageRenderers;
      if (msg && typeof msg === 'object') {
        if (msg.bkaEnforcementMessageViewModel !== undefined) {
          delete msg.bkaEnforcementMessageViewModel;
          count++;
        }
        if (msg.enforcementMessageViewModel !== undefined) {
          delete msg.enforcementMessageViewModel;
          count++;
        }
        if (msg.upsellDialogRenderer !== undefined) {
          delete msg.upsellDialogRenderer;
        }
      }
    }

    if (Array.isArray(p.messages)) {
      for (let i = p.messages.length - 1; i >= 0; i--) {
        const m = p.messages[i];
        if (!m) continue;
        if ((cfg.adblock && m.mealbarPromoRenderer) || (cfg.backgroundPlay && m.youThereRenderer)) {
          p.messages.splice(i, 1);
        }
      }
    }

    return count;
  }

  function sanitizeFast(data) {
    if (!cfg.enabled || !data || typeof data !== 'object') return data;
    let removed = 0;

    // 1. Direct player fields (ytInitialPlayerResponse or /youtubei/v1/player)
    removed += cleanPlayerNode(data);
    if (data.playerResponse && typeof data.playerResponse === 'object') {
      removed += cleanPlayerNode(data.playerResponse);
    }

    if (cfg.adblock && data.openPopupConfig?.supportedPopups) {
      data.openPopupConfig.supportedPopups.adBlockMessageViewModel = false;
    }

    // 2. Direct browse / home richGrid paths
    const browseTabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs;
    if (Array.isArray(browseTabs)) {
      for (let t = 0; t < browseTabs.length; t++) {
        const rg = browseTabs[t]?.tabRenderer?.content?.richGridRenderer;
        if (rg) {
          if (cfg.adblock && rg.masthead !== undefined) {
            delete rg.masthead;
            removed++;
          }
          removed += cleanFlatList(rg.contents);
        }
      }
    }

    // 3. Direct watch-next sidebar path
    const watchResults =
      data.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results;
    if (watchResults) {
      removed += cleanFlatList(watchResults);
    }
    if (cfg.adblock && data.playerOverlays?.playerOverlayRenderer?.adLayoutLoggingData) {
      delete data.playerOverlays.playerOverlayRenderer.adLayoutLoggingData;
    }

    // 4. Direct search results path
    const searchSections =
      data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (Array.isArray(searchSections)) {
      for (let s = 0; s < searchSections.length; s++) {
        const sec = searchSections[s];
        if (cfg.adblock && sec?.adSlotRenderer) {
          searchSections.splice(s, 1);
          s--;
          removed++;
          continue;
        }
        removed += cleanFlatList(sec?.itemSectionRenderer?.contents);
      }
    }

    // 5. Infinite scroll continuation batches
    const actions = data.onResponseReceivedActions || data.onResponseReceivedEndpoints;
    if (Array.isArray(actions)) {
      for (let a = 0; a < actions.length; a++) {
        const act = actions[a];
        if (!act) continue;
        removed += cleanFlatList(act.appendContinuationItemsAction?.continuationItems);
        removed += cleanFlatList(act.reloadContinuationItemsCommand?.continuationItems);
      }
    }

    if (removed > 0) addBlocked(removed);
    return data;
  }

  function hookGlobalProp(name) {
    let val = window[name];
    if (val && typeof val === 'object') sanitizeFast(val);
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: () => val,
        set(next) {
          val = next && typeof next === 'object' ? sanitizeFast(next) : next;
        }
      });
    } catch (_) {}
  }

  hookGlobalProp('ytInitialPlayerResponse');
  hookGlobalProp('ytInitialData');

  const origParse = JSON.parse;
  JSON.parse = asNative(function parse(text, reviver) {
    const res = origParse.call(this, text, reviver);
    if (
      cfg.enabled &&
      res &&
      typeof res === 'object' &&
      typeof text === 'string' &&
      text.length > 60 &&
      (text.includes('adPlacements') ||
        text.includes('adSlots') ||
        text.includes('adSlotRenderer') ||
        text.includes('playerAds') ||
        text.includes('EnforcementMessage') ||
        text.includes('mealbarPromo') ||
        text.includes('youThere'))
    ) {
      sanitizeFast(res);
    }
    return res;
  }, origParse);

  const origResJson = Response.prototype.json;
  Response.prototype.json = asNative(async function json() {
    const data = await origResJson.call(this);
    if (cfg.enabled && data && typeof data === 'object') {
      const u = this.url || '';
      if (!u || u.includes('/youtubei/v1/')) {
        sanitizeFast(data);
      }
    }
    return data;
  }, origResJson);

  // =========================================================================
  // 3. BACKGROUND PLAY & NONSTOP IDLE PREVENTION (0% CPU)
  // =========================================================================
  const blockVis = (e) => {
    if (cfg.enabled && cfg.backgroundPlay) e.stopImmediatePropagation();
  };
  document.addEventListener('visibilitychange', blockVis, true);
  document.addEventListener('webkitvisibilitychange', blockVis, true);

  try {
    const descHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    const descVis = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    if (descHidden?.get) {
      Object.defineProperty(Document.prototype, 'hidden', {
        configurable: true,
        enumerable: true,
        get() {
          return cfg.enabled && cfg.backgroundPlay ? false : descHidden.get.call(this);
        }
      });
    }
    if (descVis?.get) {
      Object.defineProperty(Document.prototype, 'visibilityState', {
        configurable: true,
        enumerable: true,
        get() {
          return cfg.enabled && cfg.backgroundPlay ? 'visible' : descVis.get.call(this);
        }
      });
    }
  } catch (_) {}

  // Lightweight 45s activity timestamp refresh (1 single integer assignment)
  setInterval(() => {
    if (cfg.enabled && cfg.backgroundPlay && '_lact' in window) {
      window._lact = Date.now();
    }
  }, 45000);

  // =========================================================================
  // 4. AUTO-HD, SPEED, LAZY WEB-AUDIO GAIN & PiP
  // =========================================================================
  const QUALITIES = [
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

  let appliedQualityVid = '';
  const audioNodes = new WeakMap();

  function applyEnhancements(player) {
    const p = player || document.getElementById('movie_player');
    if (!p || !cfg.enabled) return;
    if (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')) return;

    const video = p.querySelector('video.html5-main-video') || p.querySelector('video');
    if (video) {
      const targetSpeed = Math.min(4, Math.max(0.25, Number(cfg.playbackSpeed) || 1));
      if (Math.abs(video.playbackRate - targetSpeed) > 0.01) {
        video.playbackRate = targetSpeed;
      }

      const gainVal = Math.max(1, (Number(cfg.volumeBoost) || 100) / 100);
      let node = audioNodes.get(video);
      if (gainVal > 1.001 || node) {
        try {
          if (!node) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
              const ctx = new Ctx();
              const src = ctx.createMediaElementSource(video);
              const gain = ctx.createGain();
              src.connect(gain);
              gain.connect(ctx.destination);
              node = { ctx, gain };
              audioNodes.set(video, node);
            }
          }
          if (node) {
            if (node.ctx.state === 'suspended') node.ctx.resume().catch(() => {});
            node.gain.gain.value = gainVal;
          }
        } catch (_) {}
      }
    }

    if (cfg.preferredQuality !== 'auto') {
      try {
        const vid = p.getVideoData?.()?.video_id || location.search;
        if (vid && vid !== appliedQualityVid) {
          const avail = p.getAvailableQualityLevels?.();
          if (Array.isArray(avail) && avail.length > 0) {
            let pick = avail[0];
            if (cfg.preferredQuality !== 'max') {
              const idx = QUALITIES.indexOf(cfg.preferredQuality);
              if (idx !== -1) {
                for (let i = idx; i < QUALITIES.length; i++) {
                  if (avail.includes(QUALITIES[i])) {
                    pick = QUALITIES[i];
                    break;
                  }
                }
              }
            }
            p.setPlaybackQualityRange?.(pick, pick);
            p.setPlaybackQuality?.(pick);
            appliedQualityVid = vid;
          }
        }
      } catch (_) {}
    }
  }

  function showToast(text) {
    let el = document.getElementById('yt-pro-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'yt-pro-toast';
      el.style.cssText =
        'position:fixed;bottom:28px;left:50%;transform:translateX(-50%);background:rgba(15,15,18,.94);color:#fff;border:1px solid rgba(245,158,11,.5);padding:9px 16px;border-radius:99px;font:500 13px Roboto,sans-serif;z-index:2147483647;pointer-events:none;transition:opacity .2s';
      document.body?.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.style.opacity = '0';
    }, 2200);
  }

  async function togglePiP() {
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
      showToast('Hãy mở một video đang phát để bật PiP');
    }
  }

  function ensurePiPButton(player) {
    const p = player || document.getElementById('movie_player');
    if (!p) return;
    const controls = p.querySelector('.ytp-right-controls');
    if (!controls) return;

    let btn = document.getElementById('yt-pro-pip-btn');
    if (!cfg.enabled || !cfg.pipButton) {
      if (btn) btn.style.display = 'none';
      return;
    }
    if (btn) {
      btn.style.display = 'inline-flex';
      return;
    }

    btn = document.createElement('button');
    btn.id = 'yt-pro-pip-btn';
    btn.className = 'ytp-button';
    btn.type = 'button';
    btn.title = 'Cửa sổ nổi PiP (Alt + P)';
    btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;vertical-align:top';

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', '#fff');
    svg.setAttribute('stroke-width', '2');

    const r1 = document.createElementNS(ns, 'rect');
    r1.setAttribute('x', '2');
    r1.setAttribute('y', '4');
    r1.setAttribute('width', '20');
    r1.setAttribute('height', '15');
    r1.setAttribute('rx', '2');

    const r2 = document.createElementNS(ns, 'rect');
    r2.setAttribute('x', '11');
    r2.setAttribute('y', '11');
    r2.setAttribute('width', '9');
    r2.setAttribute('height', '6');
    r2.setAttribute('rx', '1');
    r2.setAttribute('fill', '#f59e0b');
    r2.setAttribute('stroke', '#f59e0b');

    svg.append(r1, r2);
    btn.appendChild(svg);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePiP();
    });
    controls.insertBefore(btn, controls.firstChild);
  }

  // =========================================================================
  // 5. TARGETED #movie_player CLASS OBSERVER (subtree: FALSE -> 0% SCROLL CPU)
  // =========================================================================
  let observedPlayer = null;
  let wasAd = false;
  let preAdMute = null;

  const playerClassObserver = new MutationObserver(() => {
    if (!cfg.enabled || !cfg.adblock || !observedPlayer) return;
    const isAd =
      observedPlayer.classList.contains('ad-showing') ||
      observedPlayer.classList.contains('ad-interrupting');
    if (!isAd && !wasAd) return;

    const video =
      observedPlayer.querySelector('video.html5-main-video') ||
      observedPlayer.querySelector('video');

    if (isAd) {
      if (!wasAd && video) {
        preAdMute = video.muted;
        wasAd = true;
        addBlocked(1);
      }
      if (video) video.muted = true;
      try {
        observedPlayer.skipAd?.();
        observedPlayer.finishAd?.();
      } catch (_) {}

      const skipBtn = observedPlayer.querySelector(
        '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button'
      );
      if (skipBtn) skipBtn.click();

      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        try {
          if (video.currentTime < video.duration - 0.05) video.currentTime = video.duration;
          video.playbackRate = 16;
        } catch (_) {}
      }
    } else if (wasAd) {
      wasAd = false;
      if (video && preAdMute !== null) {
        video.muted = preAdMute;
        preAdMute = null;
      }
      applyEnhancements(observedPlayer);
    }
  });

  function bindPlayer() {
    const p = document.getElementById('movie_player');
    if (!p) return;
    if (p !== observedPlayer) {
      playerClassObserver.disconnect();
      observedPlayer = p;
      // ONLY watch #movie_player's own `class` attribute — ZERO subtree overhead!
      playerClassObserver.observe(p, { attributes: true, attributeFilter: ['class'] });
    }
    ensurePiPButton(p);
    applyEnhancements(p);
  }

  // =========================================================================
  // 6. EVENT-DRIVEN DIALOG HANDLER (NO DOM POLLING!)
  // =========================================================================
  function handleDialogOpened(e) {
    if (!cfg.enabled) return;
    const target = e?.target;
    if (!target || typeof target.querySelector !== 'function') return;

    // 1. Enforcement anti-adblock popup
    if (cfg.adblock) {
      const enf = target.matches?.('ytd-enforcement-message-view-model, yt-enforcement-message-view-model')
        ? target
        : target.querySelector('ytd-enforcement-message-view-model, yt-enforcement-message-view-model');
      if (enf) {
        const dlg = enf.closest('tp-yt-paper-dialog') || target;
        dlg.remove();
        const backdrop = document.querySelector('tp-yt-iron-overlay-backdrop.opened');
        if (backdrop) {
          backdrop.classList.remove('opened');
          backdrop.style.display = 'none';
        }
        document.body?.style?.removeProperty('overflow');
        document.documentElement?.style?.removeProperty('overflow');
        observedPlayer?.playVideo?.();
        addBlocked(1);
        return;
      }
    }

    // 2. NonStop idle "Continue watching?" dialog
    if (cfg.backgroundPlay) {
      const youThere = target.querySelector('yt-you-there-renderer, ytmusic-you-there-renderer');
      if (youThere) {
        youThere.querySelector('button')?.click();
        observedPlayer?.playVideo?.();
        return;
      }

      const confirmDlg = target.matches?.('yt-confirm-dialog-renderer')
        ? target
        : target.querySelector('yt-confirm-dialog-renderer');
      if (confirmDlg) {
        const txt = (confirmDlg.textContent || '').toLowerCase();
        if (
          txt.includes('continue watching') ||
          txt.includes('video paused') ||
          txt.includes('tiếp tục xem') ||
          txt.includes('video đã tạm dừng')
        ) {
          confirmDlg.querySelector('#confirm-button button')?.click();
          observedPlayer?.playVideo?.();
        }
      }
    }
  }

  document.addEventListener('iron-overlay-opened', handleDialogOpened, {
    capture: true,
    passive: true
  });

  // Lifecycle & Shortcut Listeners
  window.addEventListener(
    'yt-navigate-finish',
    () => {
      appliedQualityVid = '';
      bindPlayer();
      setTimeout(bindPlayer, 400);
    },
    { passive: true }
  );

  window.addEventListener('yt-page-data-updated', bindPlayer, { passive: true });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindPlayer, { once: true, passive: true });
  } else {
    bindPlayer();
  }

  window.addEventListener('keydown', (e) => {
    if (!cfg.enabled) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyP') {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
        return;
      }
      e.preventDefault();
      togglePiP();
    }
  });

  // Config & Command Listeners from Isolated Bridge
  window.addEventListener('yt-pro-config', (e) => {
    if (e?.detail && typeof e.detail === 'object') {
      Object.assign(cfg, e.detail);
      bindPlayer();
    }
  });

  window.addEventListener('yt-pro-command', (e) => {
    const cmd = e?.detail;
    if (cmd === 'TOGGLE_PIP') {
      togglePiP();
    } else if (cmd === 'SLEEP_PAUSE') {
      observedPlayer?.pauseVideo?.() || document.querySelector('video')?.pause();
      showToast('YT Pro Suite: Đã tạm dừng phát theo hẹn giờ ngủ');
    }
  });
})();
