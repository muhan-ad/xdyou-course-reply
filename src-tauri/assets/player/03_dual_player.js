  // ==================== Native Single-Timeline Dual-Screen Player ====================
  const NP_RATES = [0.75, 1, 1.25, 1.5, 2, 3, 5];
  const np = {
    mounted: false,
    fallback: false,
    stage: null,
    primary: null,
    secondary: null,
    layout: 'both', // 'both' | 'a' | 'b'
    subEnabled: (() => { try { return localStorage.getItem('xrh_sub_enabled') !== '0'; } catch { return true; } })(),
    subSize: (() => { try { return localStorage.getItem('xrh_sub_size') || 'md'; } catch { return 'md'; } })(),
    rate: 1,
    dragging: false,
    initialSeekDone: false,
    lastSavedSec: -1,
    hudEl: null,
    hudTimer: null,
    idleTimer: null,
    syncTimer: null,
    rightDown: false,
    rightHoldTimer: null,
    boosting: false,
    prevRate: 1,
    pendingSeekBase: null,
    pendingSeekDelta: 0,
    seekCommitTimer: null,
    ui: {},
  };

  function formatPlayerTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function showNpHud(text) {
    if (!np.hudEl) return;
    np.hudEl.textContent = text;
    np.hudEl.classList.add('is-show');
    clearTimeout(np.hudTimer);
    np.hudTimer = setTimeout(() => np.hudEl?.classList.remove('is-show'), 950);
  }

  function getNpDuration() {
    const p = np.primary;
    const s = np.secondary;
    const pd = p && Number.isFinite(p.duration) && p.duration > 0 ? p.duration : 0;
    const sd = s && Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 0;
    if (pd > 0 && sd > 0) return Math.min(pd, sd);
    return pd || sd || 0;
  }

  function getNpSafeMax() {
    const d = getNpDuration();
    return d > 2 ? d - 1.0 : d;
  }

  function syncSecondaryToPrimary(force = false) {
    const p = np.primary;
    const s = np.secondary;
    if (!p || !s || s.readyState < 1) return;
    if (!force && (p.paused || np.dragging || s.seeking)) return;
    const sd = Number.isFinite(s.duration) && s.duration > 0 ? s.duration : getNpDuration();
    if (!sd || sd <= 0) return;
    const target = Math.max(0, Math.min(Math.max(0, sd - 1.0), p.currentTime || 0));
    const drift = Math.abs((s.currentTime || 0) - target);
    if (force || drift > 0.8) {
      try {
        s.currentTime = target;
      } catch {}
    }
    if (s.playbackRate !== p.playbackRate) {
      try { s.playbackRate = p.playbackRate; } catch {}
    }
    if (p.paused && !s.paused) s.pause();
    else if (!p.paused && s.paused && s.readyState >= 2) s.play().catch(() => {});
  }

  function saveNpProgress(force = false) {
    const p = np.primary;
    if (!p || !currentLiveId || !meta.courseName) return;
    const dur = Math.floor(getNpDuration());
    if (dur <= 0 || !Number.isFinite(p.currentTime)) return;
    const sec = Math.max(0, Math.min(dur, Math.floor(p.currentTime)));
    if (!force && Math.abs(sec - np.lastSavedSec) < 5) return;
    np.lastSavedSec = sec;
    const record = {
      liveId: String(currentLiveId),
      shortTitle: currentItem ? currentItem.shortTitle : getCurrentFileLabel(),
      seconds: sec,
      duration: dur,
      updatedAt: Date.now(),
    };
    getInvoke()?.('save_watch_progress', { courseName: meta.courseName, record }).catch(() => {});
  }

  function setNpRate(rate, showHud = true) {
    np.rate = rate;
    if (np.primary) try { np.primary.playbackRate = rate; } catch {}
    if (np.secondary) try { np.secondary.playbackRate = rate; } catch {}
    if (np.ui.rateLabel) np.ui.rateLabel.textContent = `${rate}x`;
    np.ui.rateMenu?.querySelectorAll('[data-rate]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.rate) === rate);
    });
    if (showHud) showNpHud(`倍速 ${rate}x`);
  }

  function updateNpControlsUI() {
    const p = np.primary;
    if (!p) return;
    const dur = getNpDuration();
    const cur = Math.max(0, Math.min(dur || p.currentTime || 0, p.currentTime || 0));
    if (np.ui.playBtn) {
      np.ui.playBtn.innerHTML = p.paused
        ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
      np.ui.playBtn.title = p.paused ? '播放 (空格)' : '暂停 (空格)';
    }
    if (np.ui.timeText) {
      np.ui.timeText.textContent = `${formatPlayerTime(cur)} / ${formatPlayerTime(dur)}`;
    }
    if (!np.dragging && dur > 0) {
      const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
      if (np.ui.fill) np.ui.fill.style.width = `${pct}%`;
      if (np.ui.thumb) np.ui.thumb.style.left = `${pct}%`;
    }
    if (dur > 0 && p.buffered && p.buffered.length > 0 && np.ui.buffered) {
      const bEnd = p.buffered.end(p.buffered.length - 1);
      np.ui.buffered.style.width = `${Math.max(0, Math.min(100, (bEnd / dur) * 100))}%`;
    }
    if (np.ui.volSlider) {
      np.ui.volSlider.value = p.muted ? '0' : String(p.volume);
    }
    if (np.ui.volBtn) {
      const muted = p.muted || p.volume === 0;
      np.ui.volBtn.innerHTML = muted
        ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
    }
    if (np.stage) {
      np.stage.classList.toggle('is-paused', p.paused);
    }
  }

  function seekNpAbsolute(targetSec, showHud = false) {
    const p = np.primary;
    if (!p) return;
    const maxSafe = getNpSafeMax();
    if (!Number.isFinite(maxSafe) || maxSafe <= 0) return;
    const target = Math.max(0, Math.min(maxSafe, targetSec));
    try { p.currentTime = target; } catch {}
    syncSecondaryToPrimary(true);
    updateNpControlsUI();
    if (showHud) showNpHud(`已跳转至 ${formatPlayerTime(target)}`);
  }

  function seekNpBy(deltaSec) {
    const p = np.primary;
    if (!p) return;
    const maxSafe = getNpSafeMax();
    if (!Number.isFinite(maxSafe) || maxSafe <= 0) {
      showNpHud('视频尚未就绪');
      return;
    }
    if (np.pendingSeekBase === null) {
      np.pendingSeekBase = Number.isFinite(p.currentTime) ? p.currentTime : 0;
      np.pendingSeekDelta = 0;
    }
    np.pendingSeekDelta += deltaSec;
    const target = Math.max(0, Math.min(maxSafe, np.pendingSeekBase + np.pendingSeekDelta));
    const sign = np.pendingSeekDelta >= 0 ? '快进' : '快退';
    showNpHud(`${sign} ${Math.abs(np.pendingSeekDelta)}s · ${formatPlayerTime(np.pendingSeekBase)} → ${formatPlayerTime(target)}`);
    clearTimeout(np.seekCommitTimer);
    np.seekCommitTimer = setTimeout(() => {
      np.seekCommitTimer = null;
      np.pendingSeekBase = null;
      np.pendingSeekDelta = 0;
      seekNpAbsolute(target, false);
    }, 180);
  }

  function toggleNpPlay() {
    const p = np.primary;
    if (!p) return;
    if (p.paused) {
      p.play().catch(() => {});
      if (np.secondary && np.secondary.readyState >= 1) {
        syncSecondaryToPrimary(true);
        np.secondary.play().catch(() => {});
      }
      showNpHud('播放');
    } else {
      p.pause();
      np.secondary?.pause();
      saveNpProgress(true);
      showNpHud('暂停');
    }
    updateNpControlsUI();
  }

  function startNpBoost() {
    if (np.boosting || !np.primary) return;
    np.prevRate = np.rate;
    np.boosting = true;
    setNpRate(3, false);
    showNpHud('长按 3x 加速中');
  }

  function stopNpBoost() {
    np.rightDown = false;
    if (np.rightHoldTimer) {
      clearTimeout(np.rightHoldTimer);
      np.rightHoldTimer = null;
    }
    if (!np.boosting) return false;
    np.boosting = false;
    setNpRate(np.prevRate, true);
    return true;
  }

  function setNpLayout(layout, showHud = true) {
    if (!np.stage) return;
    if (!np.secondary) layout = 'a';
    np.layout = layout;
    np.stage.dataset.layout = layout;
    np.ui.layoutBtns?.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.layout === layout);
    });
    if (showHud) {
      const label = layout === 'both' ? '双屏并排' : layout === 'a' ? '仅看左屏' : '仅看右屏';
      showNpHud(label);
    }
  }

  function updateNpSubtitleOverlay() {
    const el = np.ui.subOverlay;
    if (!el || !np.primary) return;
    if (!np.subEnabled || !state.cues || state.cues.length === 0) {
      el.textContent = '';
      el.hidden = true;
      return;
    }
    const t = np.primary.currentTime || 0;
    const cues = state.cues;
    // Binary search for latest cue with startSec <= t
    let lo = 0, hi = cues.length - 1, found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((cues[mid].startSec ?? 0) <= t) {
        found = cues[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found && t <= (found.endSec ?? (found.startSec + 5))) {
      el.textContent = found.text;
      el.dataset.size = np.subSize;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function applyNpSubtitlePrefs() {
    try {
      localStorage.setItem('xrh_sub_enabled', np.subEnabled ? '1' : '0');
      localStorage.setItem('xrh_sub_size', np.subSize);
    } catch {}
    if (np.ui.subBtn) np.ui.subBtn.classList.toggle('is-active', np.subEnabled);
    if (np.ui.subToggleBtn) np.ui.subToggleBtn.textContent = np.subEnabled ? '关闭字幕' : '开启字幕';
    np.ui.subSizeBtns?.forEach((b) => b.classList.toggle('is-active', b.dataset.subSize === np.subSize));
    updateNpSubtitleOverlay();
  }

  function toggleNpFullscreen() {
    if (!np.stage) return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else {
      if (np.stage.requestFullscreen) np.stage.requestFullscreen().catch(() => {});
      else if (np.stage.webkitRequestFullscreen) np.stage.webkitRequestFullscreen();
    }
  }

  function bumpNpControlsVisible() {
    if (!np.stage) return;
    np.stage.classList.remove('is-idle');
    clearTimeout(np.idleTimer);
    if (np.primary && !np.primary.paused) {
      np.idleTimer = setTimeout(() => np.stage?.classList.add('is-idle'), 2400);
    }
  }

  function streamPrefKey() {
    return `xrh_stream_pref_${meta.courseName || 'default'}`;
  }

  function loadCourseStreamPref(total) {
    const defLeft = 0;
    const defRight = total >= 2 ? 1 : -1;
    try {
      const raw = localStorage.getItem(streamPrefKey());
      if (!raw) return { leftIdx: defLeft, rightIdx: defRight };
      const obj = JSON.parse(raw);
      const l = Number.isInteger(obj?.leftIdx) && obj.leftIdx >= 0 && obj.leftIdx < total ? obj.leftIdx : defLeft;
      const r = total >= 2
        ? (Number.isInteger(obj?.rightIdx) && obj.rightIdx >= 0 && obj.rightIdx < total ? obj.rightIdx : defRight)
        : -1;
      return { leftIdx: l, rightIdx: r };
    } catch {
      return { leftIdx: defLeft, rightIdx: defRight };
    }
  }

  function saveCourseStreamPref(leftIdx, rightIdx) {
    try {
      localStorage.setItem(streamPrefKey(), JSON.stringify({ leftIdx, rightIdx }));
    } catch {}
  }

  function mountNativePlayer(urls) {
    if (np.mounted || !urls || urls.length === 0) return;
    np.mounted = true;
    np.urls = [...urls];
    const pref = loadCourseStreamPref(urls.length);
    np.leftIdx = pref.leftIdx;
    np.rightIdx = pref.rightIdx;

    // Immediately unload the old Chaoxing iframe so its ping-pong sync script & Range requests stop completely!
    try { viewFrame.src = 'about:blank'; } catch {}
    viewFrame.style.display = 'none';

    const hasDual = urls.length >= 2;
    const primaryUrl = urls[np.leftIdx];
    const secondaryUrl = hasDual && np.rightIdx >= 0 ? urls[np.rightIdx] : null;

    playerSlot.innerHTML = `
      <div class="xrhp-np-stage ${hasDual ? 'has-dual' : ''}" id="xrhp-np-stage" data-layout="both">
        <div class="xrhp-np-grid">
          <div class="xrhp-np-pane xrhp-np-pane-a" id="xrhp-np-pane-a">
            <video class="xrhp-np-video" id="xrhp-np-v1" playsinline preload="auto" src="${escapeHtml(primaryUrl)}"></video>
          </div>
          ${hasDual ? `
          <div class="xrhp-np-pane xrhp-np-pane-b" id="xrhp-np-pane-b">
            <video class="xrhp-np-video" id="xrhp-np-v2" muted playsinline preload="auto" src="${escapeHtml(secondaryUrl)}"></video>
          </div>` : ''}
        </div>

        <div class="xrhp-np-hud" id="xrhp-np-hud"></div>
        <div class="xrhp-np-zoom-hint" id="xrhp-np-zoom-hint">Ctrl+滚轮 缩放 · Ctrl+拖动 平移 · Ctrl+P 还原</div>
        <div class="xrhp-np-sub-overlay" id="xrhp-np-sub-overlay" data-size="${escapeHtml(np.subSize)}" hidden></div>

        <div class="xrhp-np-controls" id="xrhp-np-controls">
          <div class="xrhp-np-progress-wrap" id="xrhp-np-progress-wrap">
            <div class="xrhp-np-progress-tip" id="xrhp-np-progress-tip">00:00</div>
            <div class="xrhp-np-progress-track">
              <div class="xrhp-np-progress-buffered" id="xrhp-np-buffered"></div>
              <div class="xrhp-np-progress-fill" id="xrhp-np-fill"></div>
              <div class="xrhp-np-progress-thumb" id="xrhp-np-thumb"></div>
            </div>
          </div>

          <div class="xrhp-np-bar">
            <div class="xrhp-np-bar-left">
              <button type="button" class="xrhp-np-btn" id="xrhp-np-play" title="播放 (空格)"></button>
              <span class="xrhp-np-time" id="xrhp-np-time">00:00 / 00:00</span>
            </div>

            <div class="xrhp-np-bar-right">
              <div class="xrhp-np-vol">
                <button type="button" class="xrhp-np-btn" id="xrhp-np-vol-btn" title="静音"></button>
                <input type="range" class="xrhp-np-vol-slider" id="xrhp-np-vol-slider" min="0" max="1" step="0.05" value="1" />
              </div>

              <div class="xrhp-np-sub-wrap">
                <button type="button" class="xrhp-np-btn xrhp-np-sub-btn ${np.subEnabled ? 'is-active' : ''}" id="xrhp-np-sub-btn" title="字幕设置">字幕</button>
                <div class="xrhp-np-sub-menu" id="xrhp-np-sub-menu" hidden>
                  <button type="button" class="xrhp-np-sub-toggle" id="xrhp-np-sub-toggle">${np.subEnabled ? '关闭字幕' : '开启字幕'}</button>
                  <div class="xrhp-np-sub-sizes">
                    <button type="button" data-sub-size="sm" class="${np.subSize === 'sm' ? 'is-active' : ''}">小</button>
                    <button type="button" data-sub-size="md" class="${np.subSize === 'md' ? 'is-active' : ''}">中</button>
                    <button type="button" data-sub-size="lg" class="${np.subSize === 'lg' ? 'is-active' : ''}">大</button>
                  </div>
                </div>
              </div>

              <div class="xrhp-np-rate-wrap">
                <button type="button" class="xrhp-np-btn xrhp-np-rate-btn" id="xrhp-np-rate-btn">1x</button>
                <div class="xrhp-np-rate-menu" id="xrhp-np-rate-menu" hidden>
                  ${[...NP_RATES].reverse().map((r) => `<button type="button" data-rate="${r}" class="${r === 1 ? 'is-active' : ''}">${r}x</button>`).join('')}
                </div>
              </div>

              ${hasDual ? `
              <button type="button" class="xrhp-np-btn xrhp-np-sub-btn" id="xrhp-np-src-btn" title="选择左右屏视频源">画面源</button>
              <div class="xrhp-np-layout-seg" id="xrhp-np-layout-seg">
                <button type="button" data-layout="both" class="is-active">双屏</button>
                <button type="button" data-layout="a">左屏</button>
                <button type="button" data-layout="b">右屏</button>
              </div>` : ''}
              <button type="button" class="xrhp-np-btn" id="xrhp-np-fs-btn" title="全屏 (双击画面)">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    np.stage = playerSlot.querySelector('#xrhp-np-stage');
    np.primary = playerSlot.querySelector('#xrhp-np-v1');
    np.secondary = hasDual ? playerSlot.querySelector('#xrhp-np-v2') : null;
    np.hudEl = playerSlot.querySelector('#xrhp-np-hud');
    np.ui = {
      playBtn: playerSlot.querySelector('#xrhp-np-play'),
      timeText: playerSlot.querySelector('#xrhp-np-time'),
      progressWrap: playerSlot.querySelector('#xrhp-np-progress-wrap'),
      progressTip: playerSlot.querySelector('#xrhp-np-progress-tip'),
      buffered: playerSlot.querySelector('#xrhp-np-buffered'),
      fill: playerSlot.querySelector('#xrhp-np-fill'),
      thumb: playerSlot.querySelector('#xrhp-np-thumb'),
      volBtn: playerSlot.querySelector('#xrhp-np-vol-btn'),
      volSlider: playerSlot.querySelector('#xrhp-np-vol-slider'),
      subBtn: playerSlot.querySelector('#xrhp-np-sub-btn'),
      subMenu: playerSlot.querySelector('#xrhp-np-sub-menu'),
      subToggleBtn: playerSlot.querySelector('#xrhp-np-sub-toggle'),
      subSizeBtns: playerSlot.querySelectorAll('[data-sub-size]'),
      subOverlay: playerSlot.querySelector('#xrhp-np-sub-overlay'),
      rateBtn: playerSlot.querySelector('#xrhp-np-rate-btn'),
      rateLabel: playerSlot.querySelector('#xrhp-np-rate-btn'),
      rateMenu: playerSlot.querySelector('#xrhp-np-rate-menu'),
      layoutBtns: playerSlot.querySelectorAll('#xrhp-np-layout-seg [data-layout]'),
      fsBtn: playerSlot.querySelector('#xrhp-np-fs-btn'),
      paneA: playerSlot.querySelector('#xrhp-np-pane-a'),
      paneB: playerSlot.querySelector('#xrhp-np-pane-b'),
    };

    const p = np.primary;
    const s = np.secondary;

    // Strict ONE-WAY primary -> secondary events
    p.addEventListener('loadedmetadata', () => {
      updateNpControlsUI();
      if (!np.initialSeekDone && initialJumpSec !== null && initialJumpSec > 0) {
        np.initialSeekDone = true;
        const dur = getNpDuration();
        if (dur > 30 && initialJumpSec >= dur - 10) {
          showNpHud('上次已看完，从头播放');
        } else {
          const t = Math.max(0, Math.min(Math.max(0, dur - 1), initialJumpSec));
          try { p.currentTime = t; } catch {}
          syncSecondaryToPrimary(true);
          showNpHud(`已跳转至 ${formatPlayerTime(t)}`);
        }
      }
      p.play().then(() => {
        if (s && s.readyState >= 1) s.play().catch(() => {});
      }).catch((err) => {
        if (err && err.name === 'NotAllowedError') showNpHud('点击画面或按空格开始播放');
      });
    });

    p.addEventListener('timeupdate', () => {
      updateNpControlsUI();
      updateNpSubtitleOverlay();
      saveNpProgress(false);
    });
    p.addEventListener('progress', updateNpControlsUI);
    p.addEventListener('play', () => {
      if (s && s.readyState >= 1 && s.paused) {
        syncSecondaryToPrimary(true);
        s.play().catch(() => {});
      }
      updateNpControlsUI();
      bumpNpControlsVisible();
    });
    p.addEventListener('pause', () => {
      s?.pause();
      saveNpProgress(true);
      updateNpControlsUI();
      np.stage?.classList.remove('is-idle');
    });
    p.addEventListener('seeked', () => {
      syncSecondaryToPrimary(true);
      updateNpControlsUI();
      updateNpSubtitleOverlay();
    });
    p.addEventListener('volumechange', updateNpControlsUI);
    p.addEventListener('ended', () => {
      s?.pause();
      saveNpProgress(true);
      updateNpControlsUI();
      np.stage?.classList.remove('is-idle');
    });

    if (s) {
      s.addEventListener('loadedmetadata', () => {
        try { s.playbackRate = np.rate; } catch {}
        syncSecondaryToPrimary(true);
        updateNpControlsUI();
      });
    }

    // Gentle ONE-WAY drift correction ONLY while playing (never while paused!)
    np.syncTimer = setInterval(() => {
      if (np.primary && !np.primary.paused && !np.dragging) {
        syncSecondaryToPrimary(false);
      }
    }, 1000);

    // Click gestures: click either pane = play/pause, dblclick = fullscreen
    let clickTimer = null;
    function bindPaneZoomPan(paneEl) {
      if (!paneEl) return;
      paneEl.style.overflow = 'hidden';
      const zs = { scale: 1, tx: 0, ty: 0, dragging: false, startX: 0, startY: 0, baseTx: 0, baseTy: 0, justPanned: false };
      paneEl._zoomState = zs;

      const getVideo = () => paneEl.querySelector('video');
      const clampPan = () => {
        const w = paneEl.clientWidth || 1;
        const h = paneEl.clientHeight || 1;
        const maxTx = Math.max(0, (w * (zs.scale - 1)) / 2);
        const maxTy = Math.max(0, (h * (zs.scale - 1)) / 2);
        zs.tx = Math.max(-maxTx, Math.min(maxTx, zs.tx));
        zs.ty = Math.max(-maxTy, Math.min(maxTy, zs.ty));
      };
      const applyTransform = () => {
        const v = getVideo();
        if (!v) return;
        v.style.transformOrigin = 'center center';
        v.style.transition = zs.dragging ? 'none' : 'transform 0.08s ease-out';
        v.style.transform = zs.scale <= 1.001 ? '' : `translate(${zs.tx}px, ${zs.ty}px) scale(${zs.scale})`;
        paneEl.style.cursor = zs.dragging ? 'grabbing' : (zs.scale > 1.001 ? 'grab' : '');
      };
      zs.reset = () => {
        zs.scale = 1;
        zs.tx = 0;
        zs.ty = 0;
        zs.dragging = false;
        applyTransform();
      };
      zs.reclamp = () => {
        if (zs.scale <= 1.001) { zs.reset(); return; }
        clampPan();
        applyTransform();
      };

      paneEl.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.deltaY < 0 ? 0.25 : -0.25;
        const nextScale = Math.max(1, Math.min(4, Math.round((zs.scale + step) * 100) / 100));
        if (nextScale === zs.scale) return;
        zs.scale = nextScale;
        if (zs.scale <= 1.001) {
          zs.scale = 1;
          zs.tx = 0;
          zs.ty = 0;
        } else {
          clampPan();
        }
        applyTransform();
        showNpHud(zs.scale === 1 ? '画面已还原 1×' : `画面缩放 ${zs.scale.toFixed(2).replace(/\.00$/, '')}×`);
        bumpNpControlsVisible();
      }, { passive: false });

      paneEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !e.ctrlKey || zs.scale <= 1.001) return;
        if (e.target.closest('.xrhp-np-controls')) return;
        e.preventDefault();
        e.stopPropagation();
        zs.dragging = true;
        zs.justPanned = false;
        zs.startX = e.clientX;
        zs.startY = e.clientY;
        zs.baseTx = zs.tx;
        zs.baseTy = zs.ty;
        try { paneEl.setPointerCapture(e.pointerId); } catch {}
        applyTransform();
      });

      paneEl.addEventListener('pointermove', (e) => {
        if (!zs.dragging) return;
        const dx = e.clientX - zs.startX;
        const dy = e.clientY - zs.startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) zs.justPanned = true;
        zs.tx = zs.baseTx + dx;
        zs.ty = zs.baseTy + dy;
        clampPan();
        applyTransform();
      });

      const endDrag = (e) => {
        if (!zs.dragging) return;
        zs.dragging = false;
        try { paneEl.releasePointerCapture(e.pointerId); } catch {}
        applyTransform();
        if (zs.justPanned) {
          setTimeout(() => { zs.justPanned = false; }, 120);
        }
      };
      paneEl.addEventListener('pointerup', endDrag);
      paneEl.addEventListener('pointercancel', endDrag);
    }

    function bindPaneClick(paneEl) {
      if (!paneEl) return;
      paneEl.addEventListener('click', (e) => {
        if (e.target.closest('.xrhp-np-controls')) return;
        if (paneEl._zoomState?.justPanned || (e.ctrlKey && paneEl._zoomState?.scale > 1.001)) return;
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
          return;
        }
        clickTimer = setTimeout(() => {
          clickTimer = null;
          toggleNpPlay();
        }, 210);
      });
      paneEl.addEventListener('dblclick', (e) => {
        if (e.target.closest('.xrhp-np-controls')) return;
        e.preventDefault();
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
        toggleNpFullscreen();
      });
    }
    bindPaneZoomPan(np.ui.paneA);
    bindPaneZoomPan(np.ui.paneB);
    bindPaneClick(np.ui.paneA);
    bindPaneClick(np.ui.paneB);

    // Mouse wheel volume (±5%) — active ONLY in fullscreen mode so normal scrolling scrolls the page
    np.stage.addEventListener('wheel', (e) => {
      if (e.ctrlKey) return;
      if (!document.fullscreenElement) return;
      if (e.target.closest('.xrhp-np-rate-menu')) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      let nextVol = p.muted ? (delta > 0 ? 0.05 : 0) : p.volume + delta;
      nextVol = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      p.volume = nextVol;
      p.muted = nextVol === 0;
      showNpHud(nextVol === 0 ? '静音' : `音量 ${Math.round(nextVol * 100)}%`);
      bumpNpControlsVisible();
    }, { passive: false });

    np.stage.addEventListener('mousemove', bumpNpControlsVisible);
    np.stage.addEventListener('mouseleave', () => {
      if (np.primary && !np.primary.paused) np.stage?.classList.add('is-idle');
    });

    // Control bar buttons
    np.ui.playBtn.addEventListener('click', toggleNpPlay);
    np.ui.volBtn.addEventListener('click', () => {
      p.muted = !p.muted;
      showNpHud(p.muted ? '静音' : `音量 ${Math.round(p.volume * 100)}%`);
    });
    const applyVol = (val) => {
      const v = Math.max(0, Math.min(1, Number(val)));
      if (!Number.isFinite(v)) return;
      p.volume = v;
      p.muted = v === 0;
    };
    np.ui.volSlider.addEventListener('pointerdown', (e) => e.stopPropagation());
    np.ui.volSlider.addEventListener('mousedown', (e) => e.stopPropagation());
    np.ui.volSlider.addEventListener('click', (e) => e.stopPropagation());
    np.ui.volSlider.addEventListener('input', (e) => applyVol(e.target.value));
    np.ui.volSlider.addEventListener('change', (e) => applyVol(e.target.value));
    np.ui.subBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      np.ui.rateMenu.hidden = true;
      np.ui.subMenu.hidden = !np.ui.subMenu.hidden;
    });
    np.ui.subToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      np.subEnabled = !np.subEnabled;
      applyNpSubtitlePrefs();
      showNpHud(np.subEnabled ? '字幕已开启' : '字幕已关闭');
    });
    np.ui.subSizeBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        np.subSize = btn.dataset.subSize;
        applyNpSubtitlePrefs();
      });
    });
    np.ui.rateBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      np.ui.subMenu.hidden = true;
      np.ui.rateMenu.hidden = !np.ui.rateMenu.hidden;
    });
    np.ui.rateMenu.querySelectorAll('[data-rate]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        np.ui.rateMenu.hidden = true;
        setNpRate(Number(btn.dataset.rate), true);
      });
    });
    document.addEventListener('click', (e) => {
      if (np.ui.rateMenu && !np.ui.rateMenu.hidden && !e.target.closest('.xrhp-np-rate-wrap')) {
        np.ui.rateMenu.hidden = true;
      }
      if (np.ui.subMenu && !np.ui.subMenu.hidden && !e.target.closest('.xrhp-np-sub-wrap')) {
        np.ui.subMenu.hidden = true;
      }
    });
    np.ui.layoutBtns?.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setNpLayout(btn.dataset.layout, true);
      });
    });
    playerSlot.querySelector('#xrhp-np-src-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openStreamSourceModal();
    });
    np.ui.fsBtn.addEventListener('click', toggleNpFullscreen);
    applyNpSubtitlePrefs();

    // Scrubber drag & hover timestamp (NO hidden preview video = zero competing Range requests!)
    const wrap = np.ui.progressWrap;
    function ratioFromClientX(clientX) {
      const rect = wrap.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    }
    function showTipAt(clientX) {
      const dur = getNpDuration();
      if (dur <= 0) return;
      const ratio = ratioFromClientX(clientX);
      np.ui.progressTip.textContent = formatPlayerTime(ratio * dur);
      np.ui.progressTip.style.left = `${ratio * 100}%`;
      np.ui.progressTip.classList.add('is-show');
      if (np.dragging) {
        np.ui.fill.style.width = `${ratio * 100}%`;
        np.ui.thumb.style.left = `${ratio * 100}%`;
      }
    }
    wrap.addEventListener('mousemove', (e) => showTipAt(e.clientX));
    wrap.addEventListener('mouseleave', () => {
      if (!np.dragging) np.ui.progressTip.classList.remove('is-show');
    });
    wrap.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      np.dragging = true;
      showTipAt(e.clientX);
      const onMove = (ev) => showTipAt(ev.clientX);
      const onUp = (ev) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const dur = getNpDuration();
        const ratio = ratioFromClientX(ev.clientX);
        np.dragging = false;
        np.ui.progressTip.classList.remove('is-show');
        if (dur > 0) seekNpAbsolute(ratio * dur, false);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    updateNpControlsUI();
    bumpNpControlsVisible();
  }

  function applyNpStreamSelection(nextLeftIdx, nextRightIdx, silent = false) {
    if (!np.urls || np.urls.length === 0) return;
    const p = np.primary;
    const s = np.secondary;
    if (!p) return;
    const curTime = Number.isFinite(p.currentTime) ? p.currentTime : 0;
    const wasPaused = p.paused;
    const curRate = np.rate || 1;

    np.leftIdx = Math.max(0, Math.min(np.urls.length - 1, nextLeftIdx));
    if (s && nextRightIdx >= 0 && nextRightIdx < np.urls.length) {
      np.rightIdx = nextRightIdx;
    }

    const leftUrl = np.urls[np.leftIdx];
    const rightUrl = s && np.rightIdx >= 0 ? np.urls[np.rightIdx] : null;

    if (leftUrl && p.getAttribute('src') !== leftUrl) {
      p.src = leftUrl;
      p.load();
      p.addEventListener('loadedmetadata', () => {
        try { p.playbackRate = curRate; } catch {}
        if (curTime > 0 && Number.isFinite(p.duration) && p.duration > 1) {
          try { p.currentTime = Math.min(p.duration - 1, curTime); } catch {}
        }
        if (!wasPaused) p.play().catch(() => {});
      }, { once: true });
    }
    if (s && rightUrl && s.getAttribute('src') !== rightUrl) {
      s.src = rightUrl;
      s.load();
      s.addEventListener('loadedmetadata', () => {
        try { s.playbackRate = curRate; } catch {}
        if (curTime > 0 && Number.isFinite(s.duration) && s.duration > 1) {
          try { s.currentTime = Math.min(s.duration - 1, curTime); } catch {}
        }
        if (!wasPaused) s.play().catch(() => {});
      }, { once: true });
    }
    if (!silent) {
      saveCourseStreamPref(np.leftIdx, np.rightIdx);
      showNpHud(`左屏：第${np.leftIdx + 1}路 · 右屏：第${(np.rightIdx >= 0 ? np.rightIdx : 0) + 1}路`);
    }
  }

  function openStreamSourceModal() {
    const urls = np.urls && np.urls.length > 0 ? np.urls : state.mp4Urls;
    if (!urls || urls.length === 0) return;
    document.getElementById('xrhp-src-modal')?.remove();

    let draftLeft = np.leftIdx ?? 0;
    let draftRight = np.rightIdx >= 0 ? np.rightIdx : (urls.length >= 2 ? 1 : 0);
    const curTime = np.primary && Number.isFinite(np.primary.currentTime) ? np.primary.currentTime : 0;

    const m = document.createElement('div');
    m.id = 'xrhp-src-modal';
    m.className = 'xrhp-ppt-modal-backdrop';

    function renderSrcModal() {
      // Strictly order bottom cards: Left first, Right second, unassigned after
      const orderedIndices = [];
      if (draftLeft >= 0 && draftLeft < urls.length) orderedIndices.push(draftLeft);
      if (urls.length >= 2 && draftRight >= 0 && draftRight < urls.length && !orderedIndices.includes(draftRight)) {
        orderedIndices.push(draftRight);
      }
      for (let i = 0; i < urls.length; i++) {
        if (!orderedIndices.includes(i)) orderedIndices.push(i);
      }

      const topPreviewHtml = `
        <div class="xrhp-src-preview-section">
          <div class="xrhp-src-section-title">双屏效果预览</div>
          <div class="xrhp-src-dual-preview ${urls.length < 2 ? 'is-single' : ''}">
            <div class="xrhp-src-pv-pane">
              <video class="xrhp-src-vid" muted playsinline preload="metadata" data-pv-time="${curTime}" src="${escapeHtml(urls[draftLeft])}"></video>
              <span class="xrhp-src-badge is-left xrhp-src-pv-tag">左屏 · 第 ${draftLeft + 1} 路</span>
            </div>
            ${urls.length >= 2 ? `
            <div class="xrhp-src-pv-pane">
              <video class="xrhp-src-vid" muted playsinline preload="metadata" data-pv-time="${curTime}" src="${escapeHtml(urls[draftRight])}"></video>
              <span class="xrhp-src-badge is-right xrhp-src-pv-tag">右屏 · 第 ${draftRight + 1} 路</span>
            </div>` : ''}
          </div>
        </div>
      `;

      const cards = orderedIndices.map((idx) => {
        const u = urls[idx];
        const isL = idx === draftLeft;
        const isR = idx === draftRight;
        return `
          <div class="xrhp-src-card ${isL || isR ? 'is-assigned' : ''}">
            <div class="xrhp-src-vid-wrap">
              <video class="xrhp-src-vid" muted playsinline preload="metadata" data-pv-time="${curTime}" src="${escapeHtml(u)}"></video>
              <span class="xrhp-ppt-pv-label">第 ${idx + 1} 路</span>
              <div class="xrhp-src-badges">
                ${isL ? '<span class="xrhp-src-badge is-left">左屏</span>' : ''}
                ${isR ? '<span class="xrhp-src-badge is-right">右屏</span>' : ''}
                ${!isL && !isR ? '<span class="xrhp-src-badge is-unassigned">未设置</span>' : ''}
              </div>
            </div>
            <div class="xrhp-src-btns">
              <button type="button" class="xrhp-btn xrhp-btn-sm ${isL ? 'xrhp-btn-primary' : 'xrhp-btn-secondary'}" data-set-left="${idx}">设为左屏</button>
              <button type="button" class="xrhp-btn xrhp-btn-sm ${isR ? 'xrhp-btn-primary' : 'xrhp-btn-secondary'}" data-set-right="${idx}">设为右屏</button>
            </div>
          </div>`;
      }).join('');

      m.innerHTML = `
        <div class="xrhp-ppt-modal-dialog xrhp-src-dialog" style="width:${urls.length >= 3 ? 'min(920px, 92vw)' : 'min(820px, 92vw)'};min-height:0;">
          <div class="xrhp-sub-header">
            <div><h3>视频源设置（共 ${urls.length} 路）</h3></div>
            <button type="button" id="xrhp-src-close" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm">取消</button>
          </div>
          ${topPreviewHtml}
          <div class="xrhp-src-section-title" style="margin-top:14px;">分配视频源（左屏 → 右屏 → 未设置）</div>
          <div class="xrhp-src-grid">${cards}</div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button type="button" id="xrhp-src-apply" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm">应用设置</button>
          </div>
        </div>
      `;

      m.querySelectorAll('.xrhp-src-vid').forEach((v) => {
        const t = Number(v.dataset.pvTime) || 0;
        const doSeek = () => {
          if (t > 0 && Number.isFinite(v.duration) && v.duration > 1) {
            try { v.currentTime = Math.min(v.duration - 1, t); } catch {}
          }
        };
        if (v.readyState >= 1) doSeek();
        else v.addEventListener('loadedmetadata', doSeek, { once: true });
      });

      m.querySelector('#xrhp-src-close')?.addEventListener('click', () => m.remove());
      m.querySelectorAll('[data-set-left]').forEach((b) => {
        b.addEventListener('click', () => { draftLeft = Number(b.dataset.setLeft); renderSrcModal(); });
      });
      m.querySelectorAll('[data-set-right]').forEach((b) => {
        b.addEventListener('click', () => { draftRight = Number(b.dataset.setRight); renderSrcModal(); });
      });
      m.querySelector('#xrhp-src-apply')?.addEventListener('click', () => {
        applyNpStreamSelection(draftLeft, draftRight);
        m.remove();
      });
    }

    m.addEventListener('click', (e) => { if (e.target === m) m.remove(); });
    // Mount inside active fullscreen element so the modal stays visible in fullscreen mode
    (document.fullscreenElement || root).appendChild(m);
    renderSrcModal();
  }

  function fallbackToOriginalIframe() {
    if (np.mounted || np.fallback) return;
    np.fallback = true;
    playerSlot.innerHTML = '';
    viewFrame.style.display = '';
    playerSlot.appendChild(viewFrame);
  }

  async function initNativePlayerStreams() {
    try {
      const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_MP4_URLS', liveId: currentLiveId, workDetailId: currentWorkDetailId });
      if (resp?.ok && resp.urls?.length > 0) {
        const curLen = Array.isArray(state.mp4Urls) ? state.mp4Urls.length : 0;
        if (!np.mounted || resp.urls.length > curLen) {
          state.mp4Urls = resp.urls;
          state.mp4Loading = false;
          state.mp4Error = null;
          if (!np.mounted) {
            mountNativePlayer(resp.urls);
          } else {
            // Upgrade already-mounted player with fuller stream list and re-apply saved course preference
            np.urls = [...resp.urls];
            const pref = loadCourseStreamPref(np.urls.length);
            if (pref.leftIdx !== np.leftIdx || pref.rightIdx !== np.rightIdx) {
              applyNpStreamSelection(pref.leftIdx, pref.rightIdx, true);
            }
          }
          if (state.pptOpen) renderPptCard();
        }
        return;
      }
    } catch {}
    // Wait briefly in case hidden viewFrame posts VIDEO_STREAMS
    setTimeout(() => {
      if (!np.mounted) {
        if (state.mp4Urls.length > 0) mountNativePlayer(state.mp4Urls);
        else fallbackToOriginalIframe();
      }
    }, 3500);
  }

  // Receive live MP4 stream URLs & watch progress (fallback when iframe is active)
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.source !== 'xrh-player-iframe') return;
    if (msg.type === 'WATCH_PROGRESS' && msg.payload && !np.mounted) {
      const sec = Math.max(0, Math.floor(Number(msg.payload.seconds) || 0));
      const dur = Math.max(0, Math.floor(Number(msg.payload.duration) || 0));
      if (currentLiveId && meta.courseName) {
        const record = {
          liveId: String(currentLiveId),
          shortTitle: currentItem ? currentItem.shortTitle : getCurrentFileLabel(),
          seconds: sec,
          duration: dur,
          updatedAt: Date.now(),
        };
        getInvoke()?.('save_watch_progress', { courseName: meta.courseName, record }).catch(() => {});
      }
      return;
    }
    if (msg.type !== 'VIDEO_STREAMS') return;
    const urls = (msg.payload?.streams || []).map((s) => s.url).filter(Boolean);
    if (urls.length === 0) return;
    if (urls.length > state.mp4Urls.length) {
      state.mp4Urls = urls;
      if (np.mounted) {
        np.urls = [...urls];
        const pref = loadCourseStreamPref(np.urls.length);
        if (pref.leftIdx !== np.leftIdx || pref.rightIdx !== np.rightIdx) {
          applyNpStreamSelection(pref.leftIdx, pref.rightIdx, true);
        }
      }
    }
    state.mp4Loading = false;
    state.mp4Error = null;
    if (!np.mounted && !np.fallback) mountNativePlayer(state.mp4Urls);
    if (state.pptOpen) renderPptCard();
  });

  async function fetchMp4ForPptPanel() {
    state.mp4Loading = true;
    state.mp4Error = null;
    renderPptCard();
    try { viewFrame.contentWindow?.postMessage({ source: 'xrh-player-parent', type: 'REQUEST_VIDEO_STREAMS' }, '*'); } catch {}
    await new Promise((r) => setTimeout(r, 350));
    if (state.mp4Urls.length > 0) { state.mp4Loading = false; renderPptCard(); return; }
    const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_MP4_URLS', liveId: currentLiveId, workDetailId: currentWorkDetailId });
    state.mp4Loading = false;
    if (resp?.ok && resp.urls?.length > 0) state.mp4Urls = resp.urls;
    else state.mp4Error = resp?.error || '未能自动读取视频流地址，请先播放 1 秒后再点刷新。';
    renderPptCard();
  }

  root.querySelector('#xrhp-toggle-ppt')?.addEventListener('click', async () => {
    state.pptOpen = !state.pptOpen;
    if (state.pptOpen) {
      await loadCoursePptDir();
      if (state.mp4Urls.length >= 2 && state.pptSelectedIdx >= state.mp4Urls.length) state.pptSelectedIdx = 1;
      detectPptStreamAndThumbs();
      if (state.mp4Urls.length === 0 && !state.mp4Loading) fetchMp4ForPptPanel();
      else renderPptCard();
    } else {
      renderPptCard();
    }
  });

  async function loadCurrentSubtitle() {
    state.subtitleLoading = true;
    state.subtitleError = null;
    renderSubtitleCard();
    const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: currentLiveId, workDetailId: currentWorkDetailId });
    state.subtitleLoading = false;
    if (!resp?.ok) { state.subtitleError = resp?.error || '请求失败'; state.hasSubtitle = false; state.cues = []; }
    else if (resp.hasSubtitle && resp.vtt) { state.rawVtt = resp.vtt; state.cues = parseVtt(resp.vtt); state.hasSubtitle = state.cues.length > 0; }
    else { state.rawVtt = ''; state.hasSubtitle = false; state.cues = []; }
    renderSubtitleCard();
    updateNpSubtitleOverlay();
    if (state.pptOpen) renderPptCard();
  }

  async function openPlayerVideoDownloadModal() {
    document.getElementById('xrhp-dl-vid-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;
    let saveDir = '';
    let ffInfo = { installed: false, path: '' };
    let dlStatus = { running: false, pct: 0, stage: '' };
    try {
      [saveDir, ffInfo, dlStatus] = await Promise.all([
        invoke('get_course_ppt_dir', { courseName: meta.courseName }).then((d) => d || invoke('get_default_save_dir')).catch(() => ''),
        invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
        invoke('get_bg_video_download_status').catch(() => ({ running: false })),
      ]);
    } catch {}
    const curLiveId = String(meta.liveId || currentItem?.liveId || '');
    const curLabel = currentItem?.shortTitle || meta.title || `课时_${curLiveId}`;
    let layout = 'side_by_side';
    let streams = new Set([0, 1]);
    let includeSub = true;
    let previewUrls = Array.isArray(state.mp4Urls) ? [...state.mp4Urls] : [];
    let previewLoading = false;

    const m = document.createElement('div');
    m.id = 'xrhp-dl-vid-modal';
    m.className = 'xrhp-ppt-modal-backdrop';
    m.addEventListener('click', (e) => { if (e.target === m) m.remove(); });

    const renderPreviewHtml = () => {
      if (previewLoading) {
        return `<div style="padding:20px;text-align:center;font-size:12px;color:#71717a;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">正在加载画面预览…</div>`;
      }
      if (!previewUrls || previewUrls.length === 0) {
        return `<div style="padding:14px;text-align:center;font-size:12px;color:#71717a;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">暂未获取到视频流预览</div>`;
      }
      const chosen = Array.from(streams).sort((a, b) => a - b).filter((i) => previewUrls[i]);
      const displayIdx = layout === 'single' ? chosen.slice(0, 1) : chosen;
      if (displayIdx.length === 0) return '';
      const curT = np.primary && Number.isFinite(np.primary.currentTime) ? np.primary.currentTime : 0;
      return `
        <div style="display:grid;grid-template-columns:repeat(${displayIdx.length},minmax(0,1fr));gap:8px;background:#0f172a;padding:8px;border-radius:10px;">
          ${displayIdx.map((i) => `
            <div style="position:relative;border-radius:6px;overflow:hidden;background:#000;aspect-ratio:16/9;">
              <video class="xrhp-vd-pv-video" muted playsinline preload="metadata" data-pv-time="${curT}" src="${escapeHtml(previewUrls[i])}" style="width:100%;height:100%;object-fit:contain;display:block;"></video>
              <span style="position:absolute;left:6px;top:6px;padding:2px 7px;border-radius:999px;background:rgba(15,23,42,0.75);color:#fff;font-size:11px;font-weight:600;">第 ${i + 1} 路</span>
            </div>`).join('')}
        </div>`;
    };

    const renderM = () => {
      m.innerHTML = `
        <div class="xrhp-ppt-modal-dialog" style="width:min(720px,94vw);height:auto;">
          <div class="xrhp-sub-header" style="padding:14px 20px;border-bottom:1px solid #e4e4e7;margin:0;">
            <div><h3 style="margin:0;">下载视频 · ${escapeHtml(curLabel)}</h3></div>
            <button type="button" class="xrhp-btn xrhp-btn-ghost xrhp-btn-sm" id="xrhp-vd-close">关闭</button>
          </div>
          <div style="padding:16px 20px;display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
              <button type="button" class="xrhp-btn xrhp-btn-sm ${layout === 'side_by_side' ? 'xrhp-btn-primary' : 'xrhp-btn-secondary'}" data-pvd-layout="side_by_side">左右并排（默认）</button>
              <button type="button" class="xrhp-btn xrhp-btn-sm ${layout === 'single' ? 'xrhp-btn-primary' : 'xrhp-btn-secondary'}" data-pvd-layout="single">单屏幕</button>
              <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;"><input type="checkbox" data-pvd-stream="0" ${streams.has(0) ? 'checked' : ''} /> 第1路</label>
              <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;"><input type="checkbox" data-pvd-stream="1" ${streams.has(1) ? 'checked' : ''} /> 第2路</label>
              <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;"><input type="checkbox" data-pvd-stream="2" ${streams.has(2) ? 'checked' : ''} /> 第3路</label>
            </div>
            ${renderPreviewHtml()}
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;">
              <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="xrhp-vd-sub" ${includeSub ? 'checked' : ''} /> 同时下载同名字幕 .vtt</label>
              <span>${ffInfo.installed ? 'ffmpeg 已就绪' : '未安装 ffmpeg（将分存左右屏）'}</span>
              ${!ffInfo.installed ? `<button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-vd-ff">一键安装</button>` : ''}
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input style="flex:1;height:32px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;" readonly value="${escapeHtml(saveDir || '未选择目录')}" />
              <button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-vd-dir">更改位置…</button>
            </div>
            ${dlStatus.running ? `<div style="font-size:12px;color:#1d4ed8;">${escapeHtml(dlStatus.stage || '正在下载…')} (${dlStatus.pct || 0}%)</div>` : ''}
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
              ${dlStatus.running ? `<button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-vd-cancel">取消下载</button>` : ''}
              <button type="button" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" id="xrhp-vd-start" ${dlStatus.running || !curLiveId ? 'disabled' : ''}>${dlStatus.running ? '正在后台下载…' : '开始下载'}</button>
            </div>
          </div>
        </div>`;
      m.querySelector('#xrhp-vd-close')?.addEventListener('click', () => m.remove());
      m.querySelectorAll('.xrhp-vd-pv-video').forEach((v) => {
        const t = Number(v.dataset.pvTime) || 0;
        const seekOnce = () => {
          if (t > 0 && Number.isFinite(v.duration) && v.duration > 1) {
            try { v.currentTime = Math.min(v.duration - 1, t); } catch {}
          }
        };
        if (v.readyState >= 1) seekOnce();
        else v.addEventListener('loadedmetadata', seekOnce, { once: true });
      });
      m.querySelectorAll('[data-pvd-layout]').forEach((b) => b.addEventListener('click', () => { layout = b.dataset.pvdLayout; renderM(); }));
      m.querySelectorAll('[data-pvd-stream]').forEach((cb) => cb.addEventListener('change', () => {
        const i = Number(cb.dataset.pvdStream);
        if (cb.checked) streams.add(i); else if (streams.size > 1) streams.delete(i);
        renderM();
      }));
      m.querySelector('#xrhp-vd-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      m.querySelector('#xrhp-vd-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderM(); }
      });
      m.querySelector('#xrhp-vd-ff')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err));
        }
        renderM();
      });
      m.querySelector('#xrhp-vd-cancel')?.addEventListener('click', () => invoke('cancel_bg_video_download').catch(() => {}));
      m.querySelector('#xrhp-vd-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: meta.courseName || '课程',
            saveDir,
            layout,
            includeSubtitle: includeSub,
            items: [{ liveId: curLiveId, label: sanitizeFilename(curLabel), streamIndices: [...streams].sort((a, b) => a - b) }],
          });
          showToast('已启动后台多线程下载');
          m.remove();
        } catch (err) {
          showToast(`启动下载失败：${err}`);
        }
      });
    };
    (document.fullscreenElement || root).appendChild(m);
    renderM();
    if (previewUrls.length === 0 && curLiveId) {
      previewLoading = true;
      renderM();
      invoke('fetch_mp4_urls', { liveId: curLiveId })
        .then((r) => {
          previewUrls = Array.isArray(r?.urls) ? r.urls : [];
        })
        .catch(() => {})
        .finally(() => {
          previewLoading = false;
          if (m.isConnected) renderM();
        });
    }
  }

  async function openPlayerAudioExportModal() {
    document.getElementById('xrhp-dl-aud-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;
    const curLiveId = getCurrentLiveId();
    const curEntry = directory.find((d) => String(d.liveId) === String(curLiveId));
    const curLabel = curEntry ? curEntry.label : `课时_${curLiveId || 'live'}`;
    let [saveDir, ffInfo, dlStatus] = await Promise.all([
      invoke('get_default_save_dir').catch(() => ''),
      invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
      invoke('get_bg_video_download_status').catch(() => ({ running: false })),
    ]);
    let includeSub = false;

    const m = document.createElement('div');
    m.id = 'xrhp-dl-aud-modal';
    m.className = 'xrhp-ppt-modal-backdrop';
    m.addEventListener('click', (e) => { if (e.target === m) m.remove(); });

    const renderM = () => {
      m.innerHTML = `
        <div class="xrhp-ppt-modal-dialog" style="width:min(540px,94vw);height:auto;">
          <div class="xrhp-sub-header" style="padding:14px 20px;border-bottom:1px solid #e4e4e7;margin:0;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;">导出音频 · ${escapeHtml(curLabel)}</h3>
              <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-weight:500;">无损直拷 .m4a</span>
            </div>
            <button type="button" class="xrhp-btn xrhp-btn-ghost xrhp-btn-sm" id="xrhp-ad-close">关闭</button>
          </div>
          <div style="padding:16px 20px;display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;">
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="xrhp-ad-sub" ${includeSub ? 'checked' : ''} /> 同时导出同名字幕 .vtt</label>
              <div style="display:inline-flex;align-items:center;gap:6px;">
                <span>${ffInfo.installed ? 'ffmpeg 已就绪' : '需安装 ffmpeg'}</span>
                ${!ffInfo.installed ? `<button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-ad-ff">一键安装</button>` : ''}
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input style="flex:1;height:32px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;" readonly value="${escapeHtml(saveDir || '未选择目录')}" />
              <button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-ad-dir">更改位置…</button>
            </div>
            ${dlStatus.running ? `<div style="font-size:12px;color:#1d4ed8;">${escapeHtml(dlStatus.stage || '正在提取音轨…')} (${dlStatus.pct || 0}%)</div>` : ''}
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
              ${dlStatus.running ? `<button type="button" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" id="xrhp-ad-cancel">取消导出</button>` : ''}
              <button type="button" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" id="xrhp-ad-start" ${dlStatus.running || !curLiveId || !ffInfo.installed ? 'disabled' : ''}>${dlStatus.running ? '正在后台提取…' : '开始导出音频'}</button>
            </div>
          </div>
        </div>`;
      m.querySelector('#xrhp-ad-close')?.addEventListener('click', () => m.remove());
      m.querySelector('#xrhp-ad-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      m.querySelector('#xrhp-ad-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderM(); }
      });
      m.querySelector('#xrhp-ad-ff')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err));
        }
        renderM();
      });
      m.querySelector('#xrhp-ad-cancel')?.addEventListener('click', () => invoke('cancel_bg_video_download').catch(() => {}));
      m.querySelector('#xrhp-ad-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: meta.courseName || '课程',
            saveDir,
            layout: 'audio_only',
            includeSubtitle: includeSub,
            items: [{ liveId: curLiveId, label: sanitizeFilename(curLabel), streamIndices: [0] }],
          });
          showToast('已启动后台无损音轨提取 (.m4a)');
          m.remove();
        } catch (err) {
          showToast(`启动导出失败：${err}`);
        }
      });
    };
    (document.fullscreenElement || root).appendChild(m);
    renderM();
  }

  async function openDownloadSubtitleModal() {
    document.getElementById('xrhp-dl-sub-modal')?.remove();
    const invoke = getInvoke();
    let saveDir = state.pptSaveDir || '';
    if (!saveDir && invoke) {
      try { saveDir = (await invoke('get_default_save_dir')) || ''; } catch {}
    }

    const playable = directory.filter((d) => d.playable && d.liveId);
    let mode = state.hasSubtitle ? 'current' : 'select';
    let selectedIds = new Set(currentLiveId ? [String(currentLiveId)] : playable.map((d) => String(d.liveId)));

    const m = document.createElement('div');
    m.id = 'xrhp-dl-sub-modal';
    m.className = 'xrhp-ppt-modal-backdrop';

    function renderDlModal() {
      const checksHtml = playable.map((d) => {
        const id = String(d.liveId);
        const checked = selectedIds.has(id);
        return `<label class="xrhp-dl-chip ${checked ? 'is-checked' : ''}">
          <input type="checkbox" data-dl-live="${escapeHtml(id)}" ${checked ? 'checked' : ''} />
          <span>${escapeHtml(d.shortTitle || `课时 ${id}`)}</span>
        </label>`;
      }).join('');

      m.innerHTML = `
        <div class="xrhp-ppt-modal-dialog" style="width:min(720px, 92vw);min-height:0;">
          <div class="xrhp-sub-header">
            <div><h3>下载字幕</h3></div>
            <button type="button" id="xrhp-dl-close" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm">取消</button>
          </div>
          <div class="xrhp-dl-seg">
            <button type="button" class="xrhp-dl-seg-btn ${mode === 'current' ? 'is-active' : ''}" data-dl-mode="current" ${!state.hasSubtitle ? 'disabled' : ''}>下载本节</button>
            <button type="button" class="xrhp-dl-seg-btn ${mode === 'select' ? 'is-active' : ''}" data-dl-mode="select">下载指定课次</button>
          </div>
          <div class="xrhp-dl-body">
          ${mode === 'select' ? `
            <div style="display:flex;align-items:center;justify-content:space-between;margin:10px 0 8px;flex-shrink:0;">
              <span style="font-size:12px;color:#71717a;">已选 ${selectedIds.size} / ${playable.length} 节</span>
              <div style="display:flex;gap:6px;">
                <button type="button" id="xrhp-dl-all" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm">全选</button>
                <button type="button" id="xrhp-dl-none" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm">清空</button>
              </div>
            </div>
            <div class="xrhp-dl-grid">${checksHtml || '<div class="xrhp-sub-state">暂无可回放课次</div>'}</div>
          ` : `
            <div style="padding:16px;border:1px solid #e4e4e7;border-radius:10px;background:#fafafa;margin-top:12px;font-size:13px;color:#3f3f46;line-height:1.7;">
              <div>将导出当前课次：<strong>${escapeHtml(meta.courseName)} - ${escapeHtml(getCurrentFileLabel())}</strong></div>
              <div style="color:#71717a;font-size:12px;margin-top:4px;">共 ${state.cues.length} 条字幕 · Markdown 格式（.md）</div>
            </div>
          `}
          </div>
          <div class="xrhp-dl-path-row">
            <span class="xrhp-dl-path-txt">保存位置：<code>${escapeHtml(saveDir || '桌面/默认目录')}</code></span>
            <button type="button" id="xrhp-dl-pick-dir" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button type="button" id="xrhp-dl-start" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" ${mode === 'select' && selectedIds.size === 0 ? 'disabled' : ''}>开始下载</button>
          </div>
        </div>
      `;

      m.querySelector('#xrhp-dl-close')?.addEventListener('click', () => m.remove());
      m.querySelectorAll('[data-dl-mode]').forEach((b) => {
        b.addEventListener('click', () => { mode = b.dataset.dlMode; renderDlModal(); });
      });
      m.querySelectorAll('[data-dl-live]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const id = cb.dataset.dlLive;
          if (cb.checked) selectedIds.add(id); else selectedIds.delete(id);
          renderDlModal();
        });
      });
      m.querySelector('#xrhp-dl-all')?.addEventListener('click', () => {
        selectedIds = new Set(playable.map((d) => String(d.liveId)));
        renderDlModal();
      });
      m.querySelector('#xrhp-dl-none')?.addEventListener('click', () => {
        selectedIds = new Set();
        renderDlModal();
      });
      m.querySelector('#xrhp-dl-pick-dir')?.addEventListener('click', async () => {
        if (!invoke) return;
        const picked = await invoke('pick_default_save_dir').catch(() => null);
        if (picked) { saveDir = picked; renderDlModal(); }
      });
      m.querySelector('#xrhp-dl-start')?.addEventListener('click', async () => {
        if (mode === 'current') {
          const fileLabel = getCurrentFileLabel();
          const filename = `${sanitizeFilename(meta.courseName)}-${sanitizeFilename(fileLabel)}.md`;
          const md = [
            `# ${meta.courseName}-${fileLabel}`, '',
            `- 教师：${meta.teacher || '未知'}`,
            `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
            `- 字幕条数：${state.cues.length}`, '',
            '## 字幕内容', '',
            cuesToMarkdownLines(state.cues), '',
          ].join('\n');
          if (invoke && saveDir) {
            try {
              const res = await invoke('save_text_file', { dir: saveDir, filename, content: md, customPick: false });
              if (res && res.ok) showToast(res.message || `已保存至：${saveDir}\\${filename}`);
              else showToast(`保存失败：${res?.error || '未知错误'}`);
            } catch {
              downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
              showToast(`已下载字幕：${filename}`);
            }
          } else {
            downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
            showToast(`已下载字幕：${filename}`);
          }
          m.remove();
        } else {
          const targetItems = playable.filter((d) => selectedIds.has(String(d.liveId)));
          if (targetItems.length === 0) return;
          m.remove();
          state.exportingAll = true; state.exportDone = 0; state.exportTotal = targetItems.length; renderSubtitleCard();
          const results = new Array(targetItems.length);
          let cursor = 0;
          async function worker() {
            while (cursor < targetItems.length) {
              const idx = cursor++;
              const item = targetItems[idx];
              const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: item.liveId });
              results[idx] = resp?.ok && resp.hasSubtitle && resp.vtt ? { item, cues: parseVtt(resp.vtt), error: null } : { item, cues: [], error: resp?.ok ? null : resp?.error || '读取失败' };
              state.exportDone++;
              renderSubtitleCard();
            }
          }
          await Promise.all([worker(), worker(), worker()]);
          const withSub = results.filter((r) => r && r.cues.length > 0);
          const sections = results.map((r) => {
            if (!r) return '';
            const head = `## ${r.item.shortTitle}`;
            if (r.error) return `${head}\n\n> 读取失败：${r.error}`;
            if (r.cues.length === 0) return `${head}\n\n> 暂无官方字幕`;
            return `${head}\n\n${cuesToMarkdownLines(r.cues)}`;
          });
          const filename = `${sanitizeFilename(meta.courseName)}_字幕汇总(${targetItems.length}节).md`;
          const md = [`# ${meta.courseName} - 课程字幕汇总`, '', `- 导出时间：${new Date().toLocaleString('zh-CN')}`, `- 已提取字幕：${withSub.length} / ${targetItems.length} 节`, '', '---', '', sections.join('\n\n---\n\n'), ''].join('\n');
          if (invoke && saveDir) {
            try {
              const res = await invoke('save_text_file', { dir: saveDir, filename, content: md, customPick: false });
              if (res && res.ok) showToast(res.message || `已保存至：${saveDir}\\${filename}`);
              else showToast(`保存失败：${res?.error || '未知错误'}`);
            } catch {
              downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
              showToast(`已下载字幕汇总：${filename}`);
            }
          } else {
            downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
            showToast(`已下载字幕汇总：${filename}`);
          }
          state.exportingAll = false; renderSubtitleCard();
        }
      });
    }

    m.addEventListener('click', (e) => { if (e.target === m) m.remove(); });
    (document.fullscreenElement || root).appendChild(m);
    renderDlModal();
  }

  async function exportAllCourseSubtitles() {
    if (state.exportingAll) return;
    const playable = directory.filter((d) => d.playable && d.liveId);
    if (playable.length === 0) { showToast('当前目录没有可回放的课时'); return; }
    state.exportingAll = true; state.exportDone = 0; state.exportTotal = playable.length; renderSubtitleCard();
    const results = new Array(playable.length);
    let cursor = 0;
    async function worker() {
      while (cursor < playable.length) {
        const idx = cursor++;
        const item = playable[idx];
        const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: item.liveId });
        results[idx] = resp?.ok && resp.hasSubtitle && resp.vtt ? { item, cues: parseVtt(resp.vtt), error: null } : { item, cues: [], error: resp?.ok ? null : resp?.error || '读取失败' };
        state.exportDone++;
        const btn = subtitleCard.querySelector('#xrhp-export-all');
        if (btn) btn.textContent = `提取中 (${state.exportDone}/${state.exportTotal})…`;
      }
    }
    await Promise.all(Array.from({ length: 3 }, () => worker()));
    const withSub = results.filter((r) => r.cues.length > 0);
    const sections = results.map((r) => `## ${r.item.shortTitle}（${r.item.rawTitle}）\n\n${r.cues.length > 0 ? cuesToMarkdownLines(r.cues) : '> 本节暂无官方字幕'}`);
    const md = [`# ${meta.courseName} - 全课程字幕汇总`, '', `- 导出时间：${new Date().toLocaleString('zh-CN')}`, `- 已提取字幕：${withSub.length} / ${playable.length} 节`, '', '---', '', sections.join('\n\n---\n\n'), ''].join('\n');
    downloadTextFile(`${sanitizeFilename(meta.courseName)}_全课字幕.md`, md, 'text/markdown;charset=utf-8');
    state.exportingAll = false; renderSubtitleCard();
  }

  // Global keyboard shortcuts (drives native player directly; falls back to iframe postMessage if needed)
  function sendPlaybackCmd(cmd) {
    if (np.mounted) {
      if (cmd === 'toggle_play') toggleNpPlay();
      else if (cmd === 'seek_back') seekNpBy(-15);
      else if (cmd === 'right_down') {
        if (!np.rightDown && !np.boosting) {
          np.rightDown = true;
          np.rightHoldTimer = setTimeout(() => {
            np.rightHoldTimer = null;
            startNpBoost();
          }, 300);
        }
      } else if (cmd === 'right_up') {
        if (!np.rightDown && !np.boosting) return;
        const wasBoost = stopNpBoost();
        if (!wasBoost) seekNpBy(15);
      }
      return;
    }
    try { viewFrame.contentWindow?.postMessage({ source: 'xrh-player-parent', type: 'PLAYBACK_CMD', payload: { cmd } }, '*'); } catch {}
  }
  document.addEventListener('fullscreenchange', () => {
    // Reset pan offset on fullscreen <-> windowed transition so shrunk viewport never shows blank margins
    const panes = [np?.ui?.paneA, np?.ui?.paneB].filter(Boolean);
    for (const pe of panes) {
      const zs = pe._zoomState;
      if (zs && (zs.scale > 1.001 || zs.tx !== 0 || zs.ty !== 0)) {
        zs.tx = 0;
        zs.ty = 0;
        if (typeof zs.reclamp === 'function') zs.reclamp();
      }
    }
  });
  window.addEventListener('blur', () => { stopNpBoost(); });
  let outerRightDown = false;
  document.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'p' || e.key === 'P' || e.code === 'KeyP')) {
      e.preventDefault();
      const panes = [np?.ui?.paneA, np?.ui?.paneB].filter(Boolean);
      const anyZoomed = panes.some((pe) => pe._zoomState && pe._zoomState.scale > 1.001);
      if (anyZoomed) {
        panes.forEach((pe) => pe._zoomState?.reset?.());
        showNpHud('画面已还原 1×');
        bumpNpControlsVisible();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) sendPlaybackCmd('toggle_play'); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); if (!e.repeat) sendPlaybackCmd('seek_back'); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); if (!e.repeat) { outerRightDown = true; sendPlaybackCmd('right_down'); } }
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.code === 'ArrowRight' && outerRightDown) { outerRightDown = false; e.preventDefault(); sendPlaybackCmd('right_up'); }
  }, true);

  function refreshDirectory() {
    const next = parseDirectory();
    if (next.length === 0) return false;
    directory = next;
    saveCachedDirectory(meta.courseName, directory);
    currentItem = directory.find((d) => d.isCurrent) || null;
    const countEl = root.querySelector('#xrhp-dir-count');
    if (countEl) countEl.textContent = `共 ${directory.length} 节`;
    if (currentItem) {
      const titleRow = root.querySelector('.xrhp-title-row');
      if (titleRow && !titleRow.querySelector('.xrhp-current-tag')) {
        const tag = document.createElement('span');
        tag.className = 'xrhp-current-tag';
        tag.textContent = currentItem.shortTitle;
        titleRow.appendChild(tag);
      }
    }
    renderDirectory();
    renderSubtitleCard();
    return true;
  }

  // Boot
  mountPlayerLayout();
  root.querySelectorAll('.xrhp-header-actions a[href]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const href = a.getAttribute('href');
      const ov = document.createElement('div');
      ov.className = 'xrhp-nav-overlay';
      ov.innerHTML = `<div class="xrhp-spinner"></div><span>${a.textContent.includes('AI') ? '正在返回 AI 总结…' : '正在返回课程中心…'}</span>`;
      document.body.appendChild(ov);
      setTimeout(() => { window.location.href = href; }, 90);
    });
  });
  renderDirectory();
  loadCurrentSubtitle();
  initNativePlayerStreams();

  let dirObserver = null;
  const watchTarget = document.querySelector('.w_vidio_foot') || document.querySelector('.w_foot_main') || origList;
  if (watchTarget) {
    dirObserver = new MutationObserver(() => { if (refreshDirectory()) dirObserver.disconnect(); });
    dirObserver.observe(watchTarget, { childList: true, subtree: true });
  }
  let dirRetries = 0;
  const dirTimer = setInterval(() => {
    if (dirRetries >= 25) { clearInterval(dirTimer); dirObserver?.disconnect(); return; }
    dirRetries++;
    if (parseDirectory().length > 0) {
      refreshDirectory();
      clearInterval(dirTimer);
      dirObserver?.disconnect();
    }
  }, 400);
})();
