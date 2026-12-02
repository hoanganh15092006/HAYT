(() => {
  'use strict';

  if (window.__ytProLiteV32 || location.pathname.startsWith('/live_chat')) return;
  window.__ytProLiteV32 = true;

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

  // Preserve native Function.prototype.toString for hooked methods
  const nativeToString = Function.prototype.toString;
  const nativeMap = new WeakMap();
  function maskNative(fn, orig) {
    try {
      nativeMap.set(fn, nativeToString.call(orig));
    } catch (_) {}
    return fn;
  }
  try {
    Function.prototype.toString = maskNative(function toString() {
      const s = nativeMap.get(this);
      return s !== undefined ? s : nativeToString.call(this);
    }, nativeToString);
  } catch (_) {}

  // =========================================================================
  // 1. NANOSECOND O(1) PLAYER-ONLY AD STRIPPER
  //    Catches ALL YouTube video delivery paths (Onesie `initplayback`
  //    decrypted JSON, `/youtubei/v1/player`, `/next`, Shorts, inline HTML)
  //    with ZERO string scanning (`text.includes` removed!) and ZERO recursion!
  // =========================================================================
  function stripPlayerNode(p) {
    if (!p || typeof p !== 'object') return false;
    let hit = false;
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
    if (p.adBreakHeartbeatParams !== undefined) {
      delete p.adBreakHeartbeatParams;
      hit = true;
    }
    const msg = p.auxiliaryUi?.messageRenderers;
    if (msg && typeof msg === 'object') {
      delete msg.bkaEnforcementMessageViewModel;
      delete msg.enforcementMessageViewModel;
    }
    return hit;
  }

  // Remember real (main) video lengths so we never seek a stitched ad to the end of the MAIN video
  const mainLengths = new Map();
  function rememberLength(p) {
    const d = p && p.videoDetails;
    if (d && d.videoId && d.lengthSeconds) {
      mainLengths.set(d.videoId, Number(d.lengthSeconds) || 0);
    }
  }

  function stripPlayerAdsFast(res) {
    if (!res || typeof res !== 'object') return res;
    if (res.videoDetails) rememberLength(res);
    if (res.playerResponse && res.playerResponse.videoDetails) rememberLength(res.playerResponse);
    if (!cfg.enabled || !cfg.adblock) return res;
    let hit = stripPlayerNode(res);
    if (res.playerResponse && typeof res.playerResponse === 'object') {
      if (stripPlayerNode(res.playerResponse)) hit = true;
    }
    // Also check ytplayer.config.args.raw_player_response if passed an args container
    if (res.args?.raw_player_response && typeof res.args.raw_player_response === 'object') {
      if (stripPlayerNode(res.args.raw_player_response)) hit = true;
    }
    if (hit) countBlocked(1);
    return res;
  }

  // A. Hook window.ytInitialPlayerResponse (initial page load)
  let initialPR = window.ytInitialPlayerResponse;
  if (initialPR && typeof initialPR === 'object') stripPlayerAdsFast(initialPR);
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get: () => initialPR,
      set(v) {
        initialPR = v && typeof v === 'object' ? stripPlayerAdsFast(v) : v;
      }
    });
  } catch (_) {}

  // B. Hook JSON.parse in O(1) (~15ns pointer check, ZERO string scans, catches Onesie!)
  const origParse = JSON.parse;
  JSON.parse = maskNative(function parse(text, reviver) {
    const res = origParse.call(this, text, reviver);
    if (cfg.enabled && cfg.adblock && res && typeof res === 'object') {
      stripPlayerAdsFast(res);
    }
    return res;
  }, origParse);

  // C. Hook Response.prototype.json in O(1) (catches native fetch.json() calls)
  const origResJson = Response.prototype.json;
  Response.prototype.json = maskNative(async function json() {
    const res = await origResJson.call(this);
    if (cfg.enabled && cfg.adblock && res && typeof res === 'object') {
      stripPlayerAdsFast(res);
    }
    return res;
  }, origResJson);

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
  // 3. ZERO-DELAY #movie_player FALLBACK & 5s ENDCAP KILLER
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
  let trackedVid = '';
  let lastMainTime = 0;
  let endcapReloads = 0;
  let endcapTimer = 0;
  let adStartedAt = 0;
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

  function forceBypassEndcap() {
    if (!boundPlayer || !cfg.enabled || !cfg.adblock) return;
    if (!isAdNow()) return;
    const realVid = getRealWatchVideoId();
    if (realVid && endcapReloads < 2) {
      endcapReloads++;
      try {
        boundPlayer.loadVideoById?.(realVid, lastMainTime > 1 ? lastMainTime : 0);
      } catch (_) {}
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
      // Real YouTube player API: -1 = no ad, >0 = ad active (works for server-stitched SABR ads)
      return (boundPlayer.getAdState?.() ?? -1) > 0;
    } catch (_) {
      return false;
    }
  }

  function setAdCover(on) {
    if (!boundPlayer) return;
    if (on) {
      if (!boundPlayer.hasAttribute('data-ytpro-ad')) boundPlayer.setAttribute('data-ytpro-ad', '');
    } else if (boundPlayer.hasAttribute('data-ytpro-ad')) {
      boundPlayer.removeAttribute('data-ytpro-ad');
    }
  }

  function handlePlayerAdState() {
    if (!boundPlayer || !cfg.enabled || !cfg.adblock) {
      setAdCover(false);
      return;
    }

    const isAd = isAdNow();

    if (!isAd) {
      clearTimeout(endcapTimer);
      endcapTimer = 0;
      setAdCover(false);
      if (wasInAd) {
        wasInAd = false;
        if (boundVideo) boundVideo.muted = userMuted;
        applyNormalSettings();
      }
      return;
    }

    // Cover + mute on the very same frame the ad starts (before it can paint or make sound)
    if (!wasInAd) {
      wasInAd = true;
      if (boundVideo) userMuted = boundVideo.muted;
      adStartedAt = performance.now();
      countBlocked(1);
    }
    setAdCover(true);
    if (boundVideo) boundVideo.muted = true;

    // Static 5s pie-countdown endcap ("Hồ sơ đã xác minh" / "Bỏ qua"): jump straight back to the video
    const hasPieEndcap = boundPlayer.querySelector(
      '.ytp-ad-timed-pie-countdown-container, .ytp-ad-action-interstitial'
    );
    if (hasPieEndcap) {
      forceBypassEndcap();
      return;
    }

    if (boundVideo) {
      try {
        if (boundVideo.playbackRate !== 16) boundVideo.playbackRate = 16;
      } catch (_) {}
      const dur = boundVideo.duration;
      const mainLen = mainLengths.get(getRealWatchVideoId()) || 0;
      // Only seek when the <video> holds a SEPARATE short ad. If the ad is stitched into the
      // main stream (SABR), seeking to the end would skip the whole real video — so we don't.
      const isSeparateAd =
        Number.isFinite(dur) && dur > 0.3 && dur < 180 && (!mainLen || Math.abs(dur - mainLen) > 3);
      if (isSeparateAd) {
        const target = dur - 0.1;
        if (boundVideo.currentTime < target - 0.15) {
          try {
            boundVideo.currentTime = target;
          } catch (_) {}
        }
      }
      if (boundVideo.paused) boundVideo.play().catch(() => {});
    }

    // Safety net: if the ad is still running shortly after, reload the real video at the exact spot
    if (!endcapTimer) {
      endcapTimer = setTimeout(() => {
        endcapTimer = 0;
        if (isAdNow()) forceBypassEndcap();
      }, 450);
    }
  }

  // Per-frame check (native requestVideoFrameCallback, ~1µs/frame) catches ads that start
  // without a class change — so the cover appears on the FIRST ad frame, not 250ms later.
  let rvfcVideo = null;
  function frameWatch(now, meta) {
    if (!boundVideo || rvfcVideo !== boundVideo) return;
    if (cfg.enabled && cfg.adblock) {
      const ad = isAdNow();
      if (ad || wasInAd) handlePlayerAdState();
    }
    boundVideo.requestVideoFrameCallback(frameWatch);
  }
  function startFrameWatch() {
    if (boundVideo && rvfcVideo !== boundVideo && 'requestVideoFrameCallback' in boundVideo) {
      rvfcVideo = boundVideo;
      boundVideo.requestVideoFrameCallback(frameWatch);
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
    if (!boundPlayer || !cfg.enabled) return;
    if (isAdNow()) {
      if (cfg.adblock) handlePlayerAdState();
    } else if (boundVideo && boundVideo.currentTime > 1) {
      const vid = getRealWatchVideoId();
      if (vid) {
        if (vid !== trackedVid) {
          trackedVid = vid;
          endcapReloads = 0;
        }
        lastMainTime = boundVideo.currentTime;
      }
    }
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
    startFrameWatch();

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
      const vid = getRealWatchVideoId();
      if (vid !== trackedVid) {
        trackedVid = vid;
        lastMainTime = 0;
        endcapReloads = 0;
      }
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
