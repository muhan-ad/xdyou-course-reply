/**
 * Enhanced Video.js controls injected inside:
 * *://newes.chaoxing.com/xidianpj/frontLive/playVideo2Keda* (all_frames: true)
 *
 * Enhancements:
 * 1. Single-click video area to play/pause (220ms delay to avoid fighting dblclick).
 * 2. Double-click video area to toggle fullscreen.
 * 3. Add 3x and 5x speed options to every Video.js playback rate menu (synced across dual views).
 * 4. Hover / drag preview thumbnail frame above the progress bar using a muted preview <video>.
 */
(() => {
  if (window.__XRH_CTRL_LOADED__) return;
  window.__XRH_CTRL_LOADED__ = true;

  const EXTRA_RATES = [3, 5];
  const CLICK_DELAY_MS = 220;

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function showMiniHud(container, text) {
    let hud = container.querySelector('.xrh-mini-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.className = 'xrh-mini-hud';
      container.appendChild(hud);
    }
    hud.textContent = text;
    hud.classList.add('is-show');
    clearTimeout(hud._timer);
    hud._timer = setTimeout(() => hud.classList.remove('is-show'), 900);
  }

  function isInteractiveControl(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(
      target.closest(
        '.vjs-control-bar, .vjs-menu, .vjs-big-play-button, .vjs-modal-dialog, button, a, input'
      )
    );
  }

  function setGlobalPlaybackRate(rate, activeContainer) {
    const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
    videos.forEach((v) => {
      try {
        v.playbackRate = rate;
      } catch {
        // ignore unsupported rates
      }
    });

    // Update menu visual states & rate label
    document.querySelectorAll('.video-js').forEach((p) => {
      const label = p.querySelector('.vjs-playback-rate-value');
      if (label) label.textContent = `${rate}x`;
      p.querySelectorAll('.vjs-playback-rate .vjs-menu-item').forEach((item) => {
        const txt = (item.textContent || '').trim();
        const match = parseFloat(txt) === rate;
        item.classList.toggle('vjs-selected', match);
        item.setAttribute('aria-checked', match ? 'true' : 'false');
      });
    });

    if (activeContainer) {
      showMiniHud(activeContainer, `倍速 ${rate}x`);
    }
  }

  function enhanceRateMenu(playerEl) {
    const menuContent = playerEl.querySelector('.vjs-playback-rate .vjs-menu-content');
    if (!menuContent || menuContent.dataset.xrhRatesAdded === '1') return;
    menuContent.dataset.xrhRatesAdded = '1';

    // Determine existing rates
    const existing = new Set(
      Array.from(menuContent.querySelectorAll('.vjs-menu-item'))
        .map((li) => parseFloat((li.textContent || '').trim()))
        .filter((n) => !Number.isNaN(n))
    );

    // Build custom 3x / 5x items (prepend so highest speeds sit at top like Video.js)
    const toAdd = [...EXTRA_RATES].filter((r) => !existing.has(r)).sort((a, b) => b - a);
    const firstItem = menuContent.firstElementChild;

    toAdd.forEach((rate) => {
      const li = document.createElement('li');
      li.className = 'vjs-menu-item xrh-custom-rate-item';
      li.setAttribute('role', 'menuitemradio');
      li.setAttribute('aria-disabled', 'false');
      li.setAttribute('aria-checked', 'false');
      li.setAttribute('tabindex', '-1');
      li.dataset.xrhRate = String(rate);
      li.innerHTML =
        `<span class="vjs-menu-item-text">${rate}x</span>` +
        `<span class="vjs-control-text" aria-live="polite"></span>`;

      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setGlobalPlaybackRate(rate, playerEl);
        // Close menu cleanly
        const btn = playerEl.querySelector('.vjs-playback-rate .vjs-menu-button');
        const menu = playerEl.querySelector('.vjs-playback-rate .vjs-menu');
        if (menu) menu.classList.remove('vjs-lock-showing');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });

      if (firstItem) {
        menuContent.insertBefore(li, firstItem);
      } else {
        menuContent.appendChild(li);
      }
    });

    // Also keep custom selected state accurate when native items are clicked
    menuContent.addEventListener('click', (e) => {
      const item = e.target.closest('.vjs-menu-item');
      if (!item || item.classList.contains('xrh-custom-rate-item')) return;
      const r = parseFloat((item.textContent || '').trim());
      if (!Number.isNaN(r)) {
        setTimeout(() => setGlobalPlaybackRate(r, playerEl), 0);
      }
    });
  }

  function isMainPlayer(playerEl) {
    const all = Array.from(document.querySelectorAll('.video-js'));
    if (all.length <= 1) return true;
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    const myArea = rectOf(playerEl);
    const maxArea = Math.max(...all.map(rectOf));
    return maxArea > 0 && myArea >= maxArea * 0.85;
  }

  function enhanceClickGestures(playerEl, videoEl) {
    if (playerEl.dataset.xrhClickBound === '1') return;
    playerEl.dataset.xrhClickBound = '1';

    let clickTimer = null;

    playerEl.addEventListener('click', (e) => {
      if (isInteractiveControl(e.target)) return;
      // Clicking the smaller secondary screen swaps views — do NOT pause/play
      if (!isMainPlayer(playerEl)) return;

      // Wait briefly to distinguish single-click from double-click
      if (clickTimer) {
        clearTimeout(clickTimer);
        clickTimer = null;
        return;
      }

      clickTimer = setTimeout(() => {
        clickTimer = null;
        // Re-check in case a view swap occurred during the delay
        if (!videoEl || !isMainPlayer(playerEl)) return;
        if (videoEl.paused) {
          videoEl.play().catch(() => {});
          showMiniHud(playerEl, '播放');
        } else {
          videoEl.pause();
          showMiniHud(playerEl, '暂停');
        }
      }, CLICK_DELAY_MS);
    });

    playerEl.addEventListener('dblclick', (e) => {
      if (isInteractiveControl(e.target)) return;
      e.preventDefault();
      e.stopPropagation();

      if (clickTimer) {
        clearTimeout(clickTimer);
        clickTimer = null;
      }

      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl) {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      } else {
        if (playerEl.requestFullscreen) {
          playerEl.requestFullscreen().catch(() => {});
        } else if (playerEl.webkitRequestFullscreen) {
          playerEl.webkitRequestFullscreen();
        }
      }
    });

    // Mouse wheel over video adjusts volume (±5% per notch)
    playerEl.addEventListener(
      'wheel',
      (e) => {
        if (!videoEl || e.target.closest('.vjs-menu')) return;
        e.preventDefault();
        e.stopPropagation();

        // In dual-screen mode, adjust the main/active audio video
        const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
        const targetVideo =
          videos.find((v) => !v.muted) || (isMainPlayer(playerEl) ? videoEl : videos[0] || videoEl);
        if (!targetVideo) return;

        const step = 0.05;
        const delta = e.deltaY < 0 ? step : -step;
        let nextVol = targetVideo.muted ? (delta > 0 ? step : 0) : targetVideo.volume + delta;
        nextVol = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));

        targetVideo.volume = nextVol;
        targetVideo.muted = nextVol === 0;

        const pct = Math.round(nextVol * 100);
        showMiniHud(playerEl, nextVol === 0 ? '静音' : `音量 ${pct}%`);
      },
      { passive: false }
    );
  }

  function enhanceProgressPreview(playerEl, videoEl) {
    const progressEl = playerEl.querySelector('.vjs-progress-control');
    if (!progressEl || progressEl.dataset.xrhPreviewBound === '1') return;
    progressEl.dataset.xrhPreviewBound = '1';

    const previewBox = document.createElement('div');
    previewBox.className = 'xrh-preview-box';
    previewBox.innerHTML = `
      <div class="xrh-preview-frame-wrap">
        <video class="xrh-preview-video" muted playsinline preload="metadata"></video>
        <div class="xrh-preview-loading">预览加载中…</div>
      </div>
      <div class="xrh-preview-time">00:00</div>
    `;
    playerEl.appendChild(previewBox);

    const previewVideo = previewBox.querySelector('.xrh-preview-video');
    const previewTimeEl = previewBox.querySelector('.xrh-preview-time');
    const previewLoadingEl = previewBox.querySelector('.xrh-preview-loading');

    let currentSrc = '';
    let lastSeekAt = 0;
    let pendingTime = null;
    let seekTimer = null;

    function ensurePreviewSource() {
      const src = videoEl.currentSrc || videoEl.getAttribute('src') || '';
      if (src && src !== currentSrc) {
        currentSrc = src;
        previewVideo.src = src;
        previewVideo.load();
      }
    }

    function applySeek(targetTime) {
      if (!previewVideo.src || !Number.isFinite(targetTime)) return;
      if (previewVideo.readyState < 1) {
        pendingTime = targetTime;
        return;
      }
      try {
        previewLoadingEl.classList.add('is-visible');
        previewVideo.currentTime = Math.max(0, Math.min(targetTime, (previewVideo.duration || targetTime) - 0.1));
      } catch {
        // ignore seek errors before metadata is ready
      }
    }

    previewVideo.addEventListener('loadedmetadata', () => {
      if (pendingTime !== null) {
        const t = pendingTime;
        pendingTime = null;
        applySeek(t);
      }
    });

    previewVideo.addEventListener('seeked', () => {
      previewLoadingEl.classList.remove('is-visible');
    });

    function handleMove(clientX) {
      const duration = videoEl.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;

      ensurePreviewSource();

      const holder = progressEl.querySelector('.vjs-progress-holder') || progressEl;
      const rect = holder.getBoundingClientRect();
      if (!rect.width) return;

      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const targetTime = ratio * duration;

      previewTimeEl.textContent = formatTime(targetTime);
      previewBox.classList.add('is-show');

      // Position above progress bar, clamped inside player bounds
      const playerRect = playerEl.getBoundingClientRect();
      const boxW = previewBox.offsetWidth || 192;
      const relX = clientX - playerRect.left;
      const left = Math.max(8, Math.min(playerRect.width - boxW - 8, relX - boxW / 2));
      previewBox.style.left = `${left}px`;

      // Throttle seeks to keep scrubbing smooth
      const now = Date.now();
      if (now - lastSeekAt > 110) {
        lastSeekAt = now;
        applySeek(targetTime);
      } else {
        clearTimeout(seekTimer);
        seekTimer = setTimeout(() => {
          lastSeekAt = Date.now();
          applySeek(targetTime);
        }, 120);
      }
    }

    function hidePreview() {
      clearTimeout(seekTimer);
      previewBox.classList.remove('is-show');
    }

    progressEl.addEventListener('mousemove', (e) => handleMove(e.clientX));
    progressEl.addEventListener('mousedown', (e) => handleMove(e.clientX));
    progressEl.addEventListener('mouseleave', hidePreview);
    window.addEventListener('mouseup', () => {
      if (!progressEl.matches(':hover')) hidePreview();
    });
  }

  function collectVideoStreams() {
    const players = Array.from(document.querySelectorAll('.video-js'));
    const streams = [];
    const seen = new Set();
    players.forEach((p) => {
      const v = p.querySelector('video:not(.xrh-preview-video)');
      if (!v) return;
      const src = v.currentSrc || v.getAttribute('src') || v.querySelector('source')?.src || '';
      if (!src || src.startsWith('blob:') || seen.has(src)) return;
      seen.add(src);
      const r = p.getBoundingClientRect();
      streams.push({
        url: src,
        isMain: isMainPlayer(p),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    });
    // Sort main (largest) screen first
    streams.sort((a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0));
    return streams;
  }

  let lastPostedStreamsKey = '';

  function postVideoStreams(force = false) {
    try {
      const streams = collectVideoStreams();
      if (streams.length === 0 || !window.parent || window.parent === window) return;
      const key = streams.map((s) => `${s.isMain ? '1' : '0'}:${s.url}`).join('|');
      if (!force && key === lastPostedStreamsKey) return;
      lastPostedStreamsKey = key;
      window.parent.postMessage(
        { source: 'xrh-player-iframe', type: 'VIDEO_STREAMS', payload: { streams } },
        '*'
      );
    } catch {
      // ignore cross-origin post errors
    }
  }

  function isTypingTarget(target) {
    if (!target) return false;
    const tag = (target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
  }

  let arrowRightHoldTimer = null;
  let arrowRightBoosting = false;
  let arrowRightPending = false;
  let prevRateBeforeBoost = 1;

  function startSpeedBoost() {
    if (arrowRightBoosting) return;
    const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
    if (videos.length === 0) return;
    prevRateBeforeBoost = videos[0].playbackRate || 1;
    arrowRightBoosting = true;
    const players = Array.from(document.querySelectorAll('.video-js'));
    const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];
    setGlobalPlaybackRate(3, null);
    if (mainPlayer) showMiniHud(mainPlayer, '长按 3x 加速中');
  }

  function stopSpeedBoost() {
    arrowRightPending = false;
    if (arrowRightHoldTimer) {
      clearTimeout(arrowRightHoldTimer);
      arrowRightHoldTimer = null;
    }
    if (!arrowRightBoosting) return false;
    arrowRightBoosting = false;
    const players = Array.from(document.querySelectorAll('.video-js'));
    const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];
    setGlobalPlaybackRate(prevRateBeforeBoost, mainPlayer);
    return true;
  }

  let pendingSeekBase = null;
  let pendingSeekDelta = 0;
  let seekCommitTimer = null;
  let secondarySyncHandler = null;

  function seekVideosBy(deltaSec, mainPlayer, mainVideo, videos) {
    const mainDur = mainVideo.duration;
    if (!Number.isFinite(mainDur) || mainDur <= 0) {
      if (mainPlayer) showMiniHud(mainPlayer, '视频尚未就绪');
      return;
    }

    // First tap in a burst anchors to the real currentTime; rapid follow-up taps accumulate
    if (pendingSeekBase === null) {
      pendingSeekBase = Number.isFinite(mainVideo.currentTime) ? mainVideo.currentTime : 0;
      pendingSeekDelta = 0;
    }

    pendingSeekDelta += deltaSec;

    let maxSafe = Math.max(0, mainDur - 1.0);
    if (mainVideo.seekable && mainVideo.seekable.length > 0) {
      const sEnd = mainVideo.seekable.end(mainVideo.seekable.length - 1);
      if (Number.isFinite(sEnd) && sEnd > 2) {
        maxSafe = Math.min(maxSafe, sEnd - 1.0);
      }
    }

    const target = Math.max(0, Math.min(maxSafe, pendingSeekBase + pendingSeekDelta));

    // Show immediate responsive HUD with cumulative delta
    if (mainPlayer) {
      const sign = pendingSeekDelta >= 0 ? '快进' : '快退';
      showMiniHud(
        mainPlayer,
        `${sign} ${Math.abs(pendingSeekDelta)}s · ${formatTime(pendingSeekBase)} → ${formatTime(target)}`
      );
    }

    // Coalesce rapid taps into ONE actual seek so the MP4 server never gets competing Range requests
    clearTimeout(seekCommitTimer);
    seekCommitTimer = setTimeout(() => {
      seekCommitTimer = null;
      const finalTarget = target;
      pendingSeekBase = null;
      pendingSeekDelta = 0;

      // Cancel any previous pending secondary sync listener
      if (secondarySyncHandler) {
        mainVideo.removeEventListener('seeked', secondarySyncHandler);
        secondarySyncHandler = null;
      }

      const others = videos.filter((v) => v !== mainVideo);
      if (others.length > 0) {
        secondarySyncHandler = () => {
          mainVideo.removeEventListener('seeked', secondarySyncHandler);
          secondarySyncHandler = null;
          const actual = Number.isFinite(mainVideo.currentTime) ? mainVideo.currentTime : finalTarget;
          others.forEach((v) => {
            if (v.readyState < 1) return;
            const vDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : mainDur;
            const vTarget = Math.max(0, Math.min(Math.max(0, vDur - 1.0), actual));
            if (Math.abs((v.currentTime || 0) - vTarget) > 1.5) {
              try {
                v.currentTime = vTarget;
              } catch {
                // ignore
              }
            }
          });
        };
        mainVideo.addEventListener('seeked', secondarySyncHandler, { once: true });
      }

      try {
        mainVideo.currentTime = finalTarget;
      } catch {
        // ignore invalid seek
      }
    }, 220);
  }

  function handlePlaybackCommand(cmd) {
    const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
    if (videos.length === 0) return;

    const players = Array.from(document.querySelectorAll('.video-js'));
    const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];
    const mainVideo =
      mainPlayer?.querySelector('video:not(.xrh-preview-video)') || videos[0];

    if (cmd === 'toggle_play') {
      const shouldPlay = mainVideo.paused;
      videos.forEach((v) => {
        if (shouldPlay) v.play().catch(() => {});
        else v.pause();
      });
      if (mainPlayer) showMiniHud(mainPlayer, shouldPlay ? '播放' : '暂停');
    } else if (cmd === 'seek_back') {
      seekVideosBy(-15, mainPlayer, mainVideo, videos);
    } else if (cmd === 'seek_forward') {
      seekVideosBy(15, mainPlayer, mainVideo, videos);
    } else if (cmd === 'right_down') {
      if (!arrowRightPending && !arrowRightBoosting) {
        arrowRightPending = true;
        arrowRightHoldTimer = setTimeout(() => {
          arrowRightHoldTimer = null;
          startSpeedBoost();
        }, 300);
      }
    } else if (cmd === 'right_up') {
      if (!arrowRightPending && !arrowRightBoosting) return;
      const wasBoost = stopSpeedBoost();
      if (!wasBoost) {
        seekVideosBy(15, mainPlayer, mainVideo, videos);
      }
    }
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) handlePlaybackCommand('toggle_play');
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) handlePlaybackCommand('seek_back');
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) handlePlaybackCommand('right_down');
      }
    },
    true
  );

  document.addEventListener(
    'keyup',
    (e) => {
      if (e.code === 'ArrowRight') {
        if (arrowRightPending || arrowRightBoosting) {
          e.preventDefault();
          e.stopPropagation();
          handlePlaybackCommand('right_up');
        }
      }
    },
    true
  );

  window.addEventListener('blur', () => {
    stopSpeedBoost();
  });

  let pendingInitialSeek = null;
  let pendingInitialIsAuto = false;
  let initialSeekApplied = false;

  function sendSeekAck() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'xrh-player-iframe', type: 'SEEK_TO_ACK' }, '*');
      }
    } catch {}
  }

  function applyInitialSeekIfReady() {
    if (pendingInitialSeek === null) return;
    if (pendingInitialIsAuto && initialSeekApplied) {
      pendingInitialSeek = null;
      sendSeekAck();
      return;
    }
    const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
    if (videos.length === 0) return;
    const players = Array.from(document.querySelectorAll('.video-js'));
    const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];
    const mainVideo = mainPlayer?.querySelector('video:not(.xrh-preview-video)') || videos[0];
    if (!mainVideo || mainVideo.readyState < 1 || !Number.isFinite(mainVideo.duration) || mainVideo.duration <= 0) {
      if (mainVideo && !mainVideo.dataset.xrhInitialSeekListening) {
        mainVideo.dataset.xrhInitialSeekListening = '1';
        mainVideo.addEventListener('loadedmetadata', () => {
          delete mainVideo.dataset.xrhInitialSeekListening;
          applyInitialSeekIfReady();
        }, { once: true });
      }
      return;
    }
    const rawTarget = pendingInitialSeek;
    const isAuto = pendingInitialIsAuto;
    pendingInitialSeek = null;
    if (isAuto) {
      initialSeekApplied = true;
      sendSeekAck();
      // If saved progress is already at/near the end of the lesson, start from 0 instead of jumping to the end
      if (mainVideo.duration > 30 && rawTarget >= mainVideo.duration - 10) {
        if (mainPlayer) showMiniHud(mainPlayer, '上次已看完，从头播放');
        return;
      }
    }
    const target = Math.max(0, Math.min(Math.max(0, mainVideo.duration - 1), rawTarget));
    videos.forEach((v) => {
      try {
        v.currentTime = target;
      } catch {}
    });
    if (mainPlayer) showMiniHud(mainPlayer, `已跳转至 ${formatTime(target)}`);
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.source !== 'xrh-player-parent') return;
    if (msg.type === 'REQUEST_VIDEO_STREAMS') {
      postVideoStreams(true);
    } else if (msg.type === 'PLAYBACK_CMD' && msg.payload?.cmd) {
      handlePlaybackCommand(msg.payload.cmd);
    } else if (msg.type === 'SEEK_TO' && Number.isFinite(Number(msg.payload?.seconds))) {
      const isAuto = Boolean(msg.payload?.initial);
      if (isAuto && initialSeekApplied) {
        sendSeekAck();
        return;
      }
      pendingInitialSeek = Number(msg.payload.seconds);
      pendingInitialIsAuto = isAuto;
      applyInitialSeekIfReady();
    }
  });

  let autoPlayAttempted = false;

  function tryAutoPlay() {
    if (autoPlayAttempted) return;
    const videos = Array.from(document.querySelectorAll('video:not(.xrh-preview-video)'));
    if (videos.length === 0) return;
    // Wait until at least one video has a source loaded
    const hasSrc = videos.some((v) => v.currentSrc || v.getAttribute('src'));
    if (!hasSrc) return;

    autoPlayAttempted = true;
    const players = Array.from(document.querySelectorAll('.video-js'));
    const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];

    let blocked = false;
    const attempts = videos.map((v) =>
      v.play().catch((err) => {
        if (err && err.name === 'NotAllowedError') blocked = true;
      })
    );

    Promise.all(attempts).then(() => {
      if (blocked && mainPlayer) {
        showMiniHud(mainPlayer, '点击画面或按空格开始播放');
      }
    });
  }

  let lastReportedSec = -1;

  function reportWatchProgress(force = false) {
    try {
      const players = Array.from(document.querySelectorAll('.video-js'));
      const mainPlayer = players.find((p) => isMainPlayer(p)) || players[0];
      const v = mainPlayer?.querySelector('video:not(.xrh-preview-video)');
      if (!v || !Number.isFinite(v.currentTime) || !Number.isFinite(v.duration) || v.duration <= 0) return;
      const sec = Math.floor(v.currentTime);
      if (!force && Math.abs(sec - lastReportedSec) < 5) return;
      lastReportedSec = sec;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          {
            source: 'xrh-player-iframe',
            type: 'WATCH_PROGRESS',
            payload: { seconds: sec, duration: Math.floor(v.duration) },
          },
          '*'
        );
      }
    } catch {}
  }

  function enhanceAllPlayers() {
    document.querySelectorAll('.video-js').forEach((playerEl) => {
      const videoEl = playerEl.querySelector('video:not(.xrh-preview-video)');
      if (!videoEl) return;
      enhanceClickGestures(playerEl, videoEl);
      enhanceRateMenu(playerEl);
      enhanceProgressPreview(playerEl, videoEl);
      if (!videoEl.dataset.xrhProgressBound) {
        videoEl.dataset.xrhProgressBound = '1';
        videoEl.addEventListener('timeupdate', () => reportWatchProgress(false));
        videoEl.addEventListener('pause', () => reportWatchProgress(true));
      }
    });
    postVideoStreams();
    tryAutoPlay();
  }

  // Run immediately and watch for dynamically initialized Video.js players
  enhanceAllPlayers();

  const observer = new MutationObserver(() => enhanceAllPlayers());
  observer.observe(document.body, { childList: true, subtree: true });

  // Safety retries while Video.js finishes building control bars
  let tries = 0;
  const timer = setInterval(() => {
    enhanceAllPlayers();
    if (++tries >= 20) clearInterval(timer);
  }, 500);
})();
