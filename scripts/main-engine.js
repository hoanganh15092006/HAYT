(() => {
  'use strict';

  if (window.__ytProLiteV31 || location.pathname.startsWith('/live_chat')) return;
  window.__ytProLiteV31 = true;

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
  // 1. ULTRA-TARGETED /youtubei/v1/player ONLY SANITIZER
  //    - NO global JSON.parse hook (0% scroll/UI/comment lag!)
  //    - NO network blocking (0 ERR_BLOCKED_BY_CLIENT penalty!)
  //    - Runs ONLY ONCE per video so ads & "Bỏ qua" button never even load!
  // =========================================================================
  function stripPlayerAds(obj) {
    if (!cfg.enabled || !cfg.adblock || !obj || typeof obj !== 'object') return obj;
    let stripped = 0;

    const targets = [obj, obj.playerResponse];
    for (let i = 0; i < targets.length; i++) {
      const p = targets[i];
      if (!p || typeof p !== 'object') continue;
      if (p.adPlacements !== undefined) {
        delete p.adPlacements;
        stripped++;
      }
      if (p.playerAds !== undefined) {
        delete p.playerAds;
        stripped++;
      }
      if (p.adSlots !== undefined) {
        delete p.adSlots;
        stripped++;
      }
      if (p.adBreakHeartbeatParams !== undefined) {
        delete p.adBreakHeartbeatParams;
        stripped++;
      }
      const msg = p.auxiliaryUi?.messageRenderers;
      if (msg && typeof msg === 'object') {
        delete msg.bkaEnforcementMessageViewModel;
        delete msg.enforcementMessageViewModel;
      }
    }

    if (stripped > 0) countBlocked(1);
    return obj;
  }

  // Hook window.ytInitialPlayerResponse (initial /watch load — runs 1 time)
  let initialPR = window.ytInitialPlayerResponse;
  if (initialPR && typeof initialPR === 'object') stripPlayerAds(initialPR);
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get: () => initialPR,
      set(v) {
        initialPR = v && typeof v === 'object' ? stripPlayerAds(v) : v;
      }
    });
  } catch (_) {}

  // Hook Response.prototype.text & json ONLY for `/youtubei/v1/player` (SPA video switch — runs 1 time per video)
  // YouTube reads `/youtubei/v1/player` via response.text(), so catching it here avoids hooking JSON.parse!
  const origResText = Response.prototype.text;
  Response.prototype.text = async function text() {
    const raw = await origResText.call(this);
    if (
      cfg.enabled &&
      cfg.adblock &&
      this.url &&
      this.url.includes('/youtubei/v1/player') &&
      raw &&
      raw.includes('adPlacements')
    ) {
      try {
        const parsed = JSON.parse(raw);
        stripPlayerAds(parsed);
        return JSON.stringify(parsed);
      } catch (_) {}
    }
    return raw;
  };

  const origResJson = Response.prototype.json;
  Response.prototype.json = async function json() {
    const data = await origResJson.call(this);
    if (cfg.enabled && cfg.adblock && this.url && this.url.includes('/youtubei/v1/player')) {
      stripPlayerAds(data);
    }
    return data;
  };

  // Also cover XMLHttpRequest ONLY when URL is `/youtubei/v1/player` (0 overhead on all other XHRs)
  const origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
    if (cfg.enabled && cfg.adblock && typeof url === 'string' && url.includes('/youtubei/v1/player')) {
      this.addEventListener('readystatechange', () => {
        if (this.readyState === 4 && (this.responseType === '' || this.responseType === 'text')) {
          try {
            const raw = this.responseText;
            if (raw && raw.includes('adPlacements')) {
              const parsed = JSON.parse(raw);
              stripPlayerAds(parsed);
              const clean = JSON.stringify(parsed);
              Object.defineProperty(this, 'responseText', { value: clean, configurable: true });
              Object.defineProperty(this, 'response', { value: clean, configurable: true });
            }
          } catch (_) {}
        }
      });
    }
    return origXhrOpen.call(this, method, url, ...rest);
  };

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
  // 3. FALLBACK #movie_player AUTO-SKIPPER (NO `isTrusted` CLICK NEEDED!)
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
  let reloadedInterstitialVid = '';
  const audioMap = new WeakMap();

  function getRealWatchVideoId() {
    if (location.pathname === '/watch') {
      return new URLSearchParams(location.search).get('v') || '';
    }
    return '';
  }

  function applyNormalSettings() {
    if (!boundPlayer || !cfg.enabled) return;
    if (
      boundPlayer.classList.contains('ad-showing') ||
      boundPlayer.classList.contains('ad-interrupting')
    ) {
      return;
    }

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
    if (!boundPlayer || !cfg.enabled || !cfg.adblock) return;

    const isAd =
      boundPlayer.classList.contains('ad-showing') ||
      boundPlayer.classList.contains('ad-interrupting');

    if (!isAd) {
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

    // Try internal YouTube player skip APIs first
    try {
      boundPlayer.skipAd?.();
      boundPlayer.finishAd?.();
    } catch (_) {}

    // Bypass static post-ad interstitial ("Bỏ qua" screen where YouTube blocks untrusted .click())
    const realVid = getRealWatchVideoId();
    if (
      realVid &&
      reloadedInterstitialVid !== realVid &&
      boundPlayer.querySelector('.ytp-ad-action-interstitial')
    ) {
      reloadedInterstitialVid = realVid;
      try {
        boundPlayer.loadVideoById?.(realVid);
        return;
      } catch (_) {}
    }

    // Fast-end ad stream naturally (duration - 0.12 at 16x fires genuine native `ended` event!)
    if (boundVideo) {
      boundVideo.muted = true;
      try {
        boundVideo.playbackRate = 16;
      } catch (_) {}
      const dur = boundVideo.duration;
      if (Number.isFinite(dur) && dur > 0.3) {
        const targetTime = dur - 0.12;
        if (boundVideo.currentTime < targetTime - 0.2) {
          try {
            boundVideo.currentTime = targetTime;
          } catch (_) {}
        }
        if (boundVideo.paused) {
          boundVideo.play().catch(() => {});
        }
      }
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
    if (
      boundPlayer &&
      cfg.enabled &&
      cfg.adblock &&
      (boundPlayer.classList.contains('ad-showing') ||
        boundPlayer.classList.contains('ad-interrupting'))
    ) {
      handlePlayerAdState();
    }
  }

  function attachToPlayer() {
    const p = document.getElementById('movie_player');
    if (!p) return;

    const v = p.querySelector('video.html5-main-video') || p.querySelector('video');
    if (v && v !== boundVideo) {
      if (boundVideo) {
        boundVideo.removeEventListener('loadedmetadata', handlePlayerAdState);
        boundVideo.removeEventListener('timeupdate', onVideoTimeUpdate);
      }
      boundVideo = v;
      boundVideo.addEventListener('loadedmetadata', handlePlayerAdState, { passive: true });
      boundVideo.addEventListener('timeupdate', onVideoTimeUpdate, { passive: true });
    }

    if (p !== boundPlayer) {
      playerObserver.disconnect();
      boundPlayer = p;
      playerObserver.observe(p, { attributes: true, attributeFilter: ['class'] });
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
      reloadedInterstitialVid = '';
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
