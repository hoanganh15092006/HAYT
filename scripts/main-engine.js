(() => {
  'use strict';

  if (window.__ytProLiteV35 || location.pathname.startsWith('/live_chat')) return;
  window.__ytProLiteV35 = true;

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

  let pendingCount = 0;
  let flushTimer = 0;
  function countBlocked(n = 1) {
    pendingCount += n;
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        const total = pendingCount;
        pendingCount = 0;
        flushTimer = 0;
        window.dispatchEvent(new CustomEvent('yt-pro-blocked', { detail: total }));
      }, 4000);
    }
  }

  // =========================================================================
  // 1. COMPLETE PLAYER AD ELIMINATOR (Zero Playback Error, Zero Lag)
  //    - Preserves `adBreakHeartbeatParams` so SABR never errors out!
  //    - Neutralizes `onAbnormalityDetected` playback-error trigger!
  //    - Catches `/player`, `/get_watch` arrays, hover prefetch, Onesie & XHR!
  //    - Blocks YouTube's hidden-iframe `window.fetch` / `JSON.parse` bypass!
  // =========================================================================
  const AD_REGEX = /"(adPlacements|adSlots|playerAds)"/g;
  const TARGET_URL_RE = /\/(player|get_watch|playlist|resolve_url)|\/watch\?/;

  function pruneNode(p) {
    if (!p || typeof p !== 'object') return false;
    let hit = false;
    // IMPORTANT: Keep `adBreakHeartbeatParams` intact so SABR stream validation never fails!
    if (p.adPlacements !== undefined) {
      delete p.adPlacements;
      hit = true;
    }
    if (p.playerAds !== undefined) {
      delete p.playerAds;
      hit = true;
    }
    if (p.adSlots !== undefined) {
      delete p.adSlots;
      hit = true;
    }
    return hit;
  }

  function prunePayload(res) {
    if (!cfg.enabled || !cfg.adblock || !res || typeof res !== 'object') return res;
    let hit = false;

    if (Array.isArray(res)) {
      // `/youtubei/v1/get_watch` returns a root array `[{...}, { playerResponse: {...} }]`
      for (let i = 0; i < res.length; i++) {
        const item = res[i];
        if (item && typeof item === 'object') {
          if (pruneNode(item)) hit = true;
          if (item.playerResponse && pruneNode(item.playerResponse)) hit = true;
        }
      }
    } else {
      if (pruneNode(res)) hit = true;
      if (res.playerResponse && pruneNode(res.playerResponse)) hit = true;
      if (res.args?.raw_player_response && pruneNode(res.args.raw_player_response)) hit = true;
      // Hover thumbnail prefetch data (`/resolve_url` & watchEndpoint prefetch)
      const prefPR = res.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse;
      if (prefPR && pruneNode(prefPR)) hit = true;
      // Shorts ad entries
      const entries = res.entries || res.reelWatchSequenceResponse?.entries;
      if (Array.isArray(entries)) {
        for (let i = entries.length - 1; i >= 0; i--) {
          if (entries[i]?.command?.reelWatchEndpoint?.adClientParams?.isAd) {
            entries.splice(i, 1);
            hit = true;
          }
        }
      }
    }

    if (hit) countBlocked(1);
    return res;
  }

  function installWindowHooks(win) {
    if (!win || win.__ytProHooked) return;
    try {
      win.__ytProHooked = true;
    } catch (_) {
      return;
    }

    const fnToString = win.Function.prototype.toString;
    const masked = new WeakMap();
    const mask = (fn, orig) => {
      try {
        masked.set(fn, fnToString.call(orig));
      } catch (_) {}
      return fn;
    };

    try {
      win.Function.prototype.toString = mask(function toString() {
        const s = masked.get(this);
        return s !== undefined ? s : fnToString.call(this);
      }, fnToString);
    } catch (_) {}

    // A. Neutralize YouTube's `onAbnormalityDetected` promise callback (prevents error 282054944!)
    //    Cached via WeakSet so each function is inspected at most ONCE (~5ns thereafter, 0 GC!)
    try {
      const checkedFns = new WeakSet();
      const blockedFns = new WeakSet();
      const noop = function () {};
      const origThen = win.Promise.prototype.then;
      win.Promise.prototype.then = mask(function then(onFulfilled, onRejected) {
        if (cfg.enabled && cfg.adblock && typeof onFulfilled === 'function') {
          if (blockedFns.has(onFulfilled)) {
            onFulfilled = noop;
          } else if (!checkedFns.has(onFulfilled)) {
            checkedFns.add(onFulfilled);
            try {
              if (fnToString.call(onFulfilled).includes('onAbnormalityDetected')) {
                blockedFns.add(onFulfilled);
                onFulfilled = noop;
              }
            } catch (_) {}
          }
        }
        return origThen.call(this, onFulfilled, onRejected);
      }, origThen);
    } catch (_) {}

    // B. Hook JSON.parse in O(1) (catches Onesie decrypted streams + inline player JSON)
    try {
      const origParse = win.JSON.parse;
      win.JSON.parse = mask(function parse(text, reviver) {
        const res = origParse.call(this, text, reviver);
        if (cfg.enabled && cfg.adblock && res && typeof res === 'object') {
          prunePayload(res);
        }
        return res;
      }, origParse);
    } catch (_) {}

    // C. Hook Response.prototype.text & json for `/player`, `/get_watch`, `/playlist`, `/watch?`
    try {
      const origText = win.Response.prototype.text;
      win.Response.prototype.text = mask(async function text() {
        const raw = await origText.call(this);
        if (
          cfg.enabled &&
          cfg.adblock &&
          raw &&
          TARGET_URL_RE.test(this.url || '') &&
          (raw.includes('"adPlacements"') || raw.includes('"adSlots"') || raw.includes('"playerAds"'))
        ) {
          countBlocked(1);
          return raw.replace(AD_REGEX, '"no_ads"');
        }
        return raw;
      }, origText);

      const origJson = win.Response.prototype.json;
      win.Response.prototype.json = mask(async function json() {
        const res = await origJson.call(this);
        if (cfg.enabled && cfg.adblock && res && typeof res === 'object') {
          prunePayload(res);
        }
        return res;
      }, origJson);
    } catch (_) {}

    // D. Hook XMLHttpRequest for `/player`, `/get_watch`, `/watch?`, `/playlist`
    try {
      const origOpen = win.XMLHttpRequest.prototype.open;
      win.XMLHttpRequest.prototype.open = mask(function open(method, url, ...rest) {
        if (cfg.enabled && cfg.adblock && typeof url === 'string' && TARGET_URL_RE.test(url)) {
          this.addEventListener('readystatechange', () => {
            if (this.readyState === 4 && (this.responseType === '' || this.responseType === 'text')) {
              try {
                const raw = this.responseText;
                if (
                  raw &&
                  (raw.includes('"adPlacements"') ||
                    raw.includes('"adSlots"') ||
                    raw.includes('"playerAds"'))
                ) {
                  const clean = raw.replace(AD_REGEX, '"no_ads"');
                  Object.defineProperty(this, 'responseText', { value: clean, configurable: true });
                  Object.defineProperty(this, 'response', { value: clean, configurable: true });
                  countBlocked(1);
                }
              } catch (_) {}
            }
          });
        }
        return origOpen.call(this, method, url, ...rest);
      }, origOpen);
    } catch (_) {}
  }

  installWindowHooks(window);

  // Subframes (such as YouTube's temporary `about:blank` fetch-bypass iframes) only need the API hooks above!
  if (window !== window.top && !location.pathname.startsWith('/embed/')) return;

  // E. Prevent YouTube from stealing unhooked `fetch`/`JSON.parse` via a temporary `about:blank` iframe
  //    (covers both `iframe.contentWindow` and `Node.prototype.appendChild` -> `window.frames[i]`)!
  try {
    const iframeDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    if (iframeDesc?.get) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        configurable: true,
        enumerable: true,
        get() {
          const cw = iframeDesc.get.call(this);
          if (cw) {
            try {
              installWindowHooks(cw);
            } catch (_) {}
          }
          return cw;
        }
      });
    }
    const origAppend = Node.prototype.appendChild;
    Node.prototype.appendChild = function appendChild(child) {
      const res = origAppend.call(this, child);
      if (child && child.tagName === 'IFRAME') {
        try {
          if (child.contentWindow) installWindowHooks(child.contentWindow);
        } catch (_) {}
      }
      return res;
    };
  } catch (_) {}

  // F. Hook window.ytInitialPlayerResponse
  let initialPR = window.ytInitialPlayerResponse;
  if (initialPR && typeof initialPR === 'object') prunePayload(initialPR);
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get: () => initialPR,
      set(v) {
        initialPR = v && typeof v === 'object' ? prunePayload(v) : v;
      }
    });
  } catch (_) {}

  // =========================================================================
  // 2. BACKGROUND PLAY & NONSTOP (0% CPU)
  // =========================================================================
  const stopVis = (e) => {
    if (cfg.enabled && cfg.backgroundPlay) e.stopImmediatePropagation();
  };
  document.addEventListener('visibilitychange', stopVis, true);
  document.addEventListener('webkitvisibilitychange', stopVis, true);

  setInterval(() => {
    if (cfg.enabled && cfg.backgroundPlay && '_lact' in window) {
      window._lact = Date.now();
    }
  }, 50000);

  // =========================================================================
  // 3. INSTANT SSAP SERVER-STITCHED AD SEEK + #movie_player ENHANCEMENTS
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

  let boundPlayer = null;
  let boundVideo = null;
  let wasInAd = false;
  let userMuted = false;
  let lastQualityVid = '';
  const audioMap = new WeakMap();

  function getRealWatchVideoId() {
    if (location.pathname === '/watch') {
      return new URLSearchParams(location.search).get('v') || '';
    }
    return '';
  }

  function getMainLength() {
    try {
      return Number(boundPlayer?.getPlayerResponse?.()?.videoDetails?.lengthSeconds) || 0;
    } catch (_) {
      return 0;
    }
  }

  function isSSAPServerAd() {
    try {
      const stats = boundPlayer?.getStatsForNerds?.();
      return Boolean(stats?.debug_info?.startsWith?.('SSAP, AD'));
    } catch (_) {
      return false;
    }
  }

  function isAdNow() {
    if (!boundPlayer) return false;
    if (
      boundPlayer.classList.contains('ad-showing') ||
      boundPlayer.classList.contains('ad-interrupting')
    ) {
      return true;
    }
    try {
      if ((boundPlayer.getAdState?.() ?? -1) > 0) return true;
    } catch (_) {}
    return isSSAPServerAd();
  }

  function setAdCover(on) {
    if (!boundPlayer) return;
    if (on) {
      if (!boundPlayer.hasAttribute('data-ytpro-ad')) boundPlayer.setAttribute('data-ytpro-ad', '');
    } else if (boundPlayer.hasAttribute('data-ytpro-ad')) {
      boundPlayer.removeAttribute('data-ytpro-ad');
    }
  }

  function applyNormalSettings() {
    if (!boundPlayer || !cfg.enabled || isAdNow()) return;

    if (boundVideo) {
      const spd = Math.min(4, Math.max(0.25, Number(cfg.playbackSpeed) || 1));
      if (Math.abs(boundVideo.playbackRate - spd) > 0.01) {
        boundVideo.playbackRate = spd;
      }

      const gainVal = Math.max(1, (Number(cfg.volumeBoost) || 100) / 100);
      let node = audioMap.get(boundVideo);
      if (gainVal > 1.001 || node) {
        try {
          if (!node) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
              const ctx = new Ctx();
              const src = ctx.createMediaElementSource(boundVideo);
              const gain = ctx.createGain();
              src.connect(gain);
              gain.connect(ctx.destination);
              node = { ctx, gain };
              audioMap.set(boundVideo, node);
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
        const vid = getRealWatchVideoId() || boundPlayer.getVideoData?.()?.video_id || '';
        if (vid && vid !== lastQualityVid) {
          const avail = boundPlayer.getAvailableQualityLevels?.();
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
            boundPlayer.setPlaybackQualityRange?.(pick, pick);
            boundPlayer.setPlaybackQuality?.(pick);
            lastQualityVid = vid;
          }
        }
      } catch (_) {}
    }
  }

  function handlePlayerAdState() {
    if (!boundPlayer || !cfg.enabled || !cfg.adblock) {
      setAdCover(false);
      return;
    }

    if (!isAdNow()) {
      setAdCover(false);
      if (wasInAd) {
        wasInAd = false;
        if (boundVideo) boundVideo.muted = userMuted;
        applyNormalSettings();
      }
      return;
    }

    if (!wasInAd) {
      wasInAd = true;
      if (boundVideo) userMuted = boundVideo.muted;
      countBlocked(1);
    }

    setAdCover(true);
    if (boundVideo) boundVideo.muted = true;

    // 1. If server-stitched SSAP ad, seek directly past the ad's progress duration in 0ms!
    try {
      if (isSSAPServerAd()) {
        const prog = boundPlayer.getProgressState?.();
        if (prog && prog.duration > 0) {
          boundPlayer.seekTo?.(prog.duration);
          return;
        }
      }
    } catch (_) {}

    // 2. If separate short client ad stream slipped in, jump straight to its end
    if (boundVideo) {
      try {
        if (boundVideo.playbackRate !== 16) boundVideo.playbackRate = 16;
      } catch (_) {}
      const dur = boundVideo.duration;
      const mainLen = getMainLength();
      const isSeparateAd =
        Number.isFinite(dur) && dur > 0.3 && dur < 180 && (!mainLen || Math.abs(dur - mainLen) > 3);
      if (isSeparateAd) {
        const target = dur - 0.08;
        if (boundVideo.currentTime < target - 0.15) {
          try {
            boundVideo.currentTime = target;
          } catch (_) {}
        }
      }
      if (boundVideo.paused) boundVideo.play().catch(() => {});
    }
  }

  const playerObserver = new MutationObserver(handlePlayerAdState);

  // =========================================================================
  // 4. PICTURE-IN-PICTURE & CONTROLS
  // =========================================================================
  function showToast(msg) {
    let el = document.getElementById('yt-pro-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'yt-pro-toast';
      el.style.cssText =
        'position:fixed;bottom:28px;left:50%;transform:translateX(-50%);background:rgba(15,15,18,.92);color:#fff;border:1px solid rgba(245,158,11,.5);padding:8px 16px;border-radius:99px;font:500 13px Roboto,sans-serif;z-index:2147483647;pointer-events:none;transition:opacity .2s';
      document.body?.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.style.opacity = '0';
    }, 2000);
  }

  async function togglePiP() {
    const v =
      boundVideo ||
      document.querySelector('#movie_player video') ||
      document.querySelector('video');
    if (!v) return;
    try {
      v.removeAttribute('disablepictureinpicture');
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await v.requestPictureInPicture();
        showToast('Đã bật cửa sổ nổi PiP (Alt + P để thoát)');
      }
    } catch (_) {}
  }

  function mountPiPButton(player) {
    const controls = player.querySelector('.ytp-right-controls');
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

  function onVideoTimeUpdate() {
    if (!boundPlayer || !cfg.enabled || !cfg.adblock) return;
    if (isAdNow() || wasInAd) handlePlayerAdState();
  }

  function attachToPlayer() {
    const p = document.getElementById('movie_player');
    if (!p) return;

    if (p !== boundPlayer) {
      playerObserver.disconnect();
      boundPlayer = p;
      playerObserver.observe(p, { attributes: true, attributeFilter: ['class'] });
    }

    const v = p.querySelector('video.html5-main-video') || p.querySelector('video');
    if (v && v !== boundVideo) {
      if (boundVideo) {
        boundVideo.removeEventListener('loadedmetadata', handlePlayerAdState);
        boundVideo.removeEventListener('playing', handlePlayerAdState);
        boundVideo.removeEventListener('timeupdate', onVideoTimeUpdate);
      }
      boundVideo = v;
      boundVideo.addEventListener('loadedmetadata', handlePlayerAdState, { passive: true });
      boundVideo.addEventListener('playing', handlePlayerAdState, { passive: true });
      boundVideo.addEventListener('timeupdate', onVideoTimeUpdate, { passive: true });
    }

    mountPiPButton(p);
    handlePlayerAdState();
    applyNormalSettings();
  }

  document.addEventListener(
    'iron-overlay-opened',
    (e) => {
      if (!cfg.enabled) return;
      const t = e?.target;
      if (!t || typeof t.querySelector !== 'function') return;

      if (cfg.adblock) {
        const enf = t.matches?.('ytd-enforcement-message-view-model, yt-enforcement-message-view-model')
          ? t
          : t.querySelector('ytd-enforcement-message-view-model, yt-enforcement-message-view-model');
        if (enf) {
          (enf.closest('tp-yt-paper-dialog') || t).remove();
          const bd = document.querySelector('tp-yt-iron-overlay-backdrop.opened');
          if (bd) {
            bd.classList.remove('opened');
            bd.style.display = 'none';
          }
          document.body?.style?.removeProperty('overflow');
          boundPlayer?.playVideo?.();
          return;
        }
      }

      if (cfg.backgroundPlay) {
        const yt = t.querySelector('yt-you-there-renderer, ytmusic-you-there-renderer');
        if (yt) {
          yt.querySelector('button')?.click();
          boundPlayer?.playVideo?.();
        }
      }
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    'yt-navigate-finish',
    () => {
      lastQualityVid = '';
      attachToPlayer();
      setTimeout(attachToPlayer, 400);
    },
    { passive: true }
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachToPlayer, { once: true, passive: true });
  } else {
    attachToPlayer();
  }

  window.addEventListener('keydown', (e) => {
    if (!cfg.enabled) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyP') {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      togglePiP();
    }
  });

  window.addEventListener('yt-pro-config', (e) => {
    if (e?.detail && typeof e.detail === 'object') {
      Object.assign(cfg, e.detail);
      attachToPlayer();
    }
  });

  window.addEventListener('yt-pro-command', (e) => {
    if (e?.detail === 'TOGGLE_PIP') {
      togglePiP();
    } else if (e?.detail === 'SLEEP_PAUSE') {
      boundPlayer?.pauseVideo?.() || boundVideo?.pause();
      showToast('YT Pro: Đã tạm dừng video theo hẹn giờ ngủ');
    }
  });
})();
