/**
 * Desktop Content script for course replay page (viewNewCourseLive1)
 * - Right sticky directory formatted strictly as "第1周：周4" with sessionStorage cache (no flicker!)
 * - Collapsible subtitle panel with direct desktop save + HTTP-safe copy + batch export
 * - Timestamp deep-link support (#xrh_t=<seconds>) forwarded to player_controls.js
 * - Fully visual, zero-CLI PPT workflow:
 *   select stream -> live progress bar -> in-app thumbnail preview grid (delete junk slides) ->
 *   export PDF to per-course default path (updated automatically on "另存到…") + open folder
 */
(() => {
  if (window.__XRH_PLAYER_LOADED__) return;
  window.__XRH_PLAYER_LOADED__ = true;

  const viewFrame = document.getElementById('viewFrame');
  const origList = document.getElementById('signleCourseList');
  if (!viewFrame) return;

  const getInvoke = () => window.__TAURI__?.core?.invoke || window.__TAURI__?.tauri?.invoke || null;
  const getListen = () => window.__TAURI__?.event?.listen || null;

  const urlParams = new URLSearchParams(window.location.search);
  const currentLiveId = urlParams.get('liveId') || '';
  const frameSrc = viewFrame.getAttribute('src') || '';
  const wdMatch = frameSrc.match(/workDetailId=(\d+)/i);
  const currentWorkDetailId = wdMatch ? wdMatch[1] : null;

  // Parse optional timestamp jump (#xrh_t=123&xrh_from=ai)
  const rawHash = window.location.hash || '';
  const hashMatch = rawHash.match(/xrh_t=(\d+)/);
  const initialJumpSec = hashMatch ? Number(hashMatch[1]) : null;
  const fromAiSummary = rawHash.includes('xrh_from=ai');

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sanitizeFilename(name) {
    return String(name || 'course-subtitles').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  function formatShortLabel(rawText) {
    const t = String(rawText || '').trim();
    const m = t.match(/第\s*(\d+)\s*周\s*[：:]\s*周\s*([0-9一二三四五六日天])/);
    if (m) return `第${m[1]}周：周${m[2]}`;
    const parts = t.split(/[：:]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return `${parts[0]}：${parts[1]}`;
    return t || '未命名课时';
  }

  function parseMetadata() {
    const metaItems = Array.from(document.querySelectorAll('.w_top_vidio_ul li'))
      .map((li) => li.textContent.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    let courseName = '课程回放';
    let teacher = '';
    const chips = [];
    for (const item of metaItems) {
      const mCourse = item.match(/^课程[：:]\s*(.+)$/);
      if (mCourse) { courseName = mCourse[1].trim(); continue; }
      const mTeacher = item.match(/^教师[：:]\s*(.+)$/);
      if (mTeacher) teacher = mTeacher[1].trim();
      chips.push(item);
    }
    return { courseName, teacher, chips };
  }

  function dirCacheKey(courseName) {
    return `xrh_dir_cache_${courseName}`;
  }

  function loadCachedDirectory(courseName) {
    try {
      const raw = sessionStorage.getItem(dirCacheKey(courseName));
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.map((item) => ({
        ...item,
        isCurrent: Boolean(item.liveId && currentLiveId && item.liveId === currentLiveId),
      }));
    } catch {
      return [];
    }
  }

  function saveCachedDirectory(courseName, list) {
    try {
      sessionStorage.setItem(dirCacheKey(courseName), JSON.stringify(list));
    } catch {}
  }

  function findDirectoryListEl() {
    return (
      document.getElementById('signleCourseList') ||
      document.querySelector('ul.w_foot_course') ||
      document.querySelector('.w_foot_main ul')
    );
  }

  function parseDirectory() {
    const listEl = findDirectoryListEl();
    if (!listEl) return [];
    const items = Array.from(listEl.querySelectorAll('li'));
    return items.map((li, idx) => {
      const rawTitle = li.querySelector('p.fl')?.textContent.trim() || `课时 ${idx + 1}`;
      const shortTitle = formatShortLabel(rawTitle);
      const linkEl = li.querySelector('a.w_live_btn') || li.querySelector('a');
      const href = linkEl?.getAttribute('href') || '';
      const linkText = linkEl?.textContent.trim() || '';
      let liveId = null;
      let status = 0;
      const mJs = href.match(/viewCourseLive\(\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)['"]?/);
      const mUrl = href.match(/[?&]liveId=(\d+)/);
      if (mJs) {
        liveId = mJs[1];
        status = Number(mJs[2]);
      } else if (mUrl) {
        liveId = mUrl[1];
        status = linkText.includes('直播') ? 1 : 2;
      } else if (linkText.includes('回放')) status = 2;
      else if (linkText.includes('直播')) status = 1;

      return {
        index: idx + 1,
        rawTitle,
        shortTitle,
        liveId,
        status,
        playable: Boolean(liveId && (status === 2 || status === 1)),
        isCurrent: Boolean(liveId && currentLiveId && liveId === currentLiveId),
      };
    });
  }

  function parseVttTime(ts) {
    const clean = String(ts || '').trim().replace(',', '.');
    const parts = clean.split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function parseVtt(vttText) {
    if (!vttText) return [];
    const lines = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const cues = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line || /^WEBVTT/i.test(line) || /^NOTE\b/i.test(line) || /^STYLE\b/i.test(line)) { i++; continue; }
      let timeLine = line;
      if (!line.includes('-->') && i + 1 < lines.length && lines[i + 1].includes('-->')) timeLine = lines[++i].trim();
      if (!timeLine.includes('-->')) { i++; continue; }
      const timeParts = timeLine.split('-->');
      const startPart = (timeParts[0] || '').trim();
      const endPart = (timeParts[1] || '').trim().split(/\s+/)[0];
      const startRaw = startPart.split('.')[0];
      const startSec = parseVttTime(startPart);
      const endSec = parseVttTime(endPart);
      const textLines = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        const cleaned = lines[i].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (cleaned) textLines.push(cleaned);
        i++;
      }
      const text = textLines.join(' ').trim();
      if (text && (!cues.length || cues[cues.length - 1].text !== text)) {
        cues.push({ time: startRaw, startSec, endSec: endSec > startSec ? endSec : startSec + 4, text });
      }
    }
    return cues;
  }

  function cuesToMarkdownLines(cues) {
    return cues.map((c) => `- **[${c.time}]** ${c.text}`).join('\n');
  }

  function downloadTextFile(filename, content, mimeType) {
    const invoke = getInvoke();
    if (invoke) {
      xrhSaveTextUnique({ filename, content, customPick: false })
        .then((res) => { if (res?.ok && res.message) showToast(res.message); })
        .catch(() => fallbackDownload(filename, content, mimeType));
      return;
    }
    fallbackDownload(filename, content, mimeType);
  }

  function fallbackDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function legacyCopy(text) {
    let intercepted = false;
    const onCopy = (e) => {
      try { e.clipboardData.setData('text/plain', text); e.preventDefault(); intercepted = true; } catch {}
    };
    try {
      document.addEventListener('copy', onCopy, true);
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:0;left:0;width:2px;height:2px;padding:0;border:0;outline:none;box-shadow:none;background:transparent;opacity:0.01;z-index:-1;';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      document.removeEventListener('copy', onCopy, true);
      return Boolean(ok || intercepted);
    } catch {
      document.removeEventListener('copy', onCopy, true);
      return false;
    }
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(resp || { ok: false, error: '无响应' });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  const meta = parseMetadata();
  let directory = parseDirectory();
  if (directory.length > 0) {
    saveCachedDirectory(meta.courseName, directory);
  } else {
    directory = loadCachedDirectory(meta.courseName);
  }
  let currentItem = directory.find((d) => d.isCurrent) || null;

  const state = {
    subtitleLoading: true,
    hasSubtitle: false,
    cues: [],
    rawVtt: '',
    subtitleError: null,
    subtitleExpanded: false,
    searchQuery: '',
    exportingAll: false,
    exportDone: 0,
    exportTotal: 0,
    mp4Loading: false,
    mp4Urls: [],
    mp4Error: null,
    // Visual PPT workflow state
    pptOpen: false,
    pptSelectedIdx: 1, // Default to 右屏 (PPT screen) when dual streams exist
    pptKeepBrief: true,
    pptAiFilter: false,
    pptAiFiltering: false,
    pptAiProgText: '',
    pptAiLastUsage: null,
    pptAiExcludedMap: {}, // slide.id -> short AI reason string
    pptDetectedIdx: null, // auto-detected PPT stream index (0 or 1)
    pptDetectedScores: null,
    pptStreamThumbs: [], // live dataURL snapshots for 左屏 / 右屏
    pptWithVtt: true,
    pptSaveDir: '',
    pptStage: 'idle', // 'idle' | 'extracting' | 'preview' | 'exporting' | 'done'
    pptPct: 0,
    pptStatusMsg: '',
    pptManifestPath: '',
    pptSlides: [],
    pptSelectedIds: new Set(),
    pptExportedDir: '',
    pptExportedPdf: '',
    pptError: '',
  };

  function getCurrentFileLabel() {
    if (currentItem && currentItem.rawTitle) {
      const mWeek = currentItem.rawTitle.match(/第\s*(\d+)\s*周/);
      const mJie = currentItem.rawTitle.match(/第\s*(\d+(?:[-~]\d+)?)\s*节/);
      if (mWeek && mJie) return `第${mWeek[1]}周第${mJie[1]}节`;
      if (mWeek) return `第${mWeek[1]}周`;
      return currentItem.shortTitle;
    }
    const mProg = meta.chips.join(' ').match(/进度[：:]\s*第\s*(\d+)/);
    if (mProg) return `第${mProg[1]}周`;
    return `live-${currentLiveId}`;
  }

  const root = document.createElement('div');
  root.id = 'xrhp-root';
  root.innerHTML = `
    <div class="xrhp-shell">
      <header class="xrhp-header">
        <div class="xrhp-title-group">
          <div class="xrhp-title-row">
            <h1 class="xrhp-course-title">${escapeHtml(meta.courseName)}</h1>
            ${currentItem ? `<span class="xrhp-current-tag">${escapeHtml(currentItem.shortTitle)}</span>` : ''}
          </div>
          <div class="xrhp-meta-chips">
            ${meta.chips.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}
          </div>
        </div>
        <div class="xrhp-header-actions">
          ${fromAiSummary ? `<a class="xrhp-btn xrhp-btn-secondary" href="https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1#xrh_restore_ai=1">← 返回 AI 总结</a>` : ''}
          <a class="xrhp-btn xrhp-btn-secondary" href="https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1">← 课程中心</a>
        </div>
      </header>

      <div class="xrhp-layout">
        <main class="xrhp-main">
          <div class="xrhp-player-card" id="xrhp-player-slot"></div>
          <section class="xrhp-ppt-card" id="xrhp-ppt-card" hidden></section>
          <section class="xrhp-subtitle-card" id="xrhp-subtitle-card"></section>
        </main>

        <aside class="xrhp-sidebar">
          <div class="xrhp-sidebar-header">
            <h2>课程目录</h2>
            <span id="xrhp-dir-count">共 ${directory.length} 节</span>
          </div>
          <div class="xrhp-dir-list" id="xrhp-dir-list"></div>
        </aside>
      </div>
    </div>
    <div id="xrhp-toast" class="xrhp-toast"></div>
  `;

  document.body.insertBefore(root, document.body.firstChild);
  const playerSlot = root.querySelector('#xrhp-player-slot');
  const pptCard = root.querySelector('#xrhp-ppt-card');
  const subtitleCard = root.querySelector('#xrhp-subtitle-card');
  const dirListEl = root.querySelector('#xrhp-dir-list');
  const toastEl = root.querySelector('#xrhp-toast');

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 2600);
  }

  function mountPlayerLayout() {
    document.body.classList.add('xrhp-active');
    // Keep viewFrame hidden during MP4 URL discovery; once native player mounts it is unloaded to about:blank
    if (viewFrame.parentElement !== playerSlot) {
      playerSlot.appendChild(viewFrame);
    }
    viewFrame.style.display = 'none';
    playerSlot.innerHTML = `<div class="xrhp-np-loading"><div class="xrhp-spinner"></div><span>正在加载无水印视频流…</span></div>`;
    playerSlot.appendChild(viewFrame);
  }

  function renderDirectory() {
    if (directory.length === 0) {
      dirListEl.innerHTML = `<div class="xrhp-dir-empty">暂无目录数据</div>`;
      return;
    }
    dirListEl.innerHTML = directory
      .map((item) => {
        const statusCls = item.isCurrent ? 'is-current' : item.status === 2 ? 'is-replay' : item.status === 1 ? 'is-live' : 'is-upcoming';
        const statusText = item.isCurrent ? '播放中' : item.status === 2 ? '可回放' : item.status === 1 ? '直播中' : '未开始';
        return `
          <button class="xrhp-dir-item ${item.isCurrent ? 'is-active' : ''} ${!item.playable ? 'is-disabled' : ''}"
            data-live-id="${escapeHtml(item.liveId || '')}" ${!item.playable ? 'disabled' : ''} title="${escapeHtml(item.rawTitle)}">
            <span class="xrhp-dir-label">${escapeHtml(item.shortTitle)}</span>
            <span class="xrhp-dir-status ${statusCls}">${statusText}</span>
          </button>`;
      })
      .join('');

    dirListEl.querySelectorAll('.xrhp-dir-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.liveId;
        if (!id || id === currentLiveId) return;
        window.location.href = `/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId=${encodeURIComponent(id)}`;
      });
    });

    const activeEl = dirListEl.querySelector('.xrhp-dir-item.is-active');
    if (activeEl) activeEl.scrollIntoView({ block: 'center', behavior: 'auto' });
  }

  function parseCueTimeToSec(timeStr) {
    const clean = String(timeStr || '').trim().replace(',', '.');
    const parts = clean.split(':').map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function renderCueRowsHtml(list) {
    if (!list || list.length === 0) return `<div class="xrhp-sub-state">没有匹配的字幕内容</div>`;
    return list.map((c) => {
      const sec = Math.max(0, Math.floor(parseCueTimeToSec(c.time)));
      return `<div class="xrhp-cue-row" data-cue-sec="${sec}" title="点击跳转至 ${escapeHtml(c.time)}"><span class="xrhp-cue-time">${escapeHtml(c.time)}</span><span class="xrhp-cue-text">${escapeHtml(c.text)}</span></div>`;
    }).join('');
  }

  function renderSubtitleCard() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = q ? state.cues.filter((c) => c.text.toLowerCase().includes(q) || c.time.includes(q)) : state.cues;
    const exportAllLabel = state.exportingAll ? `提取中 (${state.exportDone}/${state.exportTotal})…` : '提取全课字幕';

    let bodyHtml = '';
    if (state.subtitleLoading) {
      bodyHtml = `<div class="xrhp-sub-state">正在读取本节官方字幕…</div>`;
    } else if (state.subtitleError) {
      bodyHtml = `<div class="xrhp-sub-state is-warn">读取字幕失败：${escapeHtml(state.subtitleError)}</div>`;
    } else if (!state.hasSubtitle) {
      bodyHtml = `<div class="xrhp-sub-state">本节课暂无官方字幕</div>`;
    } else if (!state.subtitleExpanded) {
      bodyHtml = `
        <button id="xrhp-expand-bar" class="xrhp-sub-collapsed-bar" type="button" style="display:flex;align-items:center;justify-content:space-between;">
          <span>已收起 · 共 ${state.cues.length} 条字幕</span>
          <span style="color:#2563eb;font-weight:600;font-size:12px;">展开字幕</span>
        </button>`;
    } else {
      bodyHtml = `
        <div class="xrhp-sub-search-row" style="justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:180px;">
            <input id="xrhp-sub-search" class="xrhp-input" type="search" placeholder="搜索字幕关键词…" value="${escapeHtml(state.searchQuery)}" />
            <span class="xrhp-sub-count">共 ${filtered.length} 条</span>
          </div>
          <button id="xrhp-toggle-sub-inline" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">收起字幕</button>
        </div>
        <div class="xrhp-cue-list">
          ${renderCueRowsHtml(filtered)}
        </div>`;
    }

    const subOpen = Boolean(state.hasSubtitle && state.subtitleExpanded);
    document.documentElement.classList.toggle('xrhp-sub-open', subOpen);
    document.body.classList.toggle('xrhp-sub-open', subOpen);

    subtitleCard.innerHTML = `
      <div class="xrhp-sub-header">
        <div><h3>课程字幕</h3></div>
        <div class="xrhp-sub-actions">
          <button id="xrhp-open-dl-sub" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" ${!state.hasSubtitle && directory.length === 0 ? 'disabled' : ''}>${state.exportingAll ? exportAllLabel : '下载字幕'}</button>
          <button id="xrhp-open-dl-vid" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">下载视频</button>
          <button id="xrhp-open-dl-aud" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">导出音频</button>
        </div>
      </div>
      ${bodyHtml}
    `;

    const toggleSub = () => { state.subtitleExpanded = !state.subtitleExpanded; renderSubtitleCard(); };
    subtitleCard.querySelector('#xrhp-toggle-sub-inline')?.addEventListener('click', toggleSub);
    subtitleCard.querySelector('#xrhp-expand-bar')?.addEventListener('click', toggleSub);

    subtitleCard.querySelector('#xrhp-open-dl-sub')?.addEventListener('click', () => {
      openDownloadSubtitleModal();
    });
    subtitleCard.querySelector('#xrhp-open-dl-vid')?.addEventListener('click', () => {
      openPlayerVideoDownloadModal();
    });
    subtitleCard.querySelector('#xrhp-open-dl-aud')?.addEventListener('click', () => {
      openPlayerAudioExportModal();
    });
    subtitleCard.querySelector('#xrhp-toggle-ppt-sub')?.addEventListener('click', async () => {
      state.pptOpen = !state.pptOpen;
      if (state.pptOpen) {
        await loadCoursePptDir();
        if (state.mp4Urls.length >= 2 && (state.pptSelectedIdx < 0 || state.pptSelectedIdx >= state.mp4Urls.length)) {
          state.pptSelectedIdx = 1;
        }
        detectPptStreamAndThumbs();
        if (state.mp4Urls.length === 0 && !state.mp4Loading) fetchMp4ForPptPanel();
        else renderPptCard();
      } else {
        renderPptCard();
      }
    });

    const cueListEl = subtitleCard.querySelector('.xrhp-cue-list');
    if (cueListEl) {
      cueListEl.addEventListener('click', (e) => {
        const row = e.target.closest('.xrhp-cue-row[data-cue-sec]');
        if (!row) return;
        const sec = Number(row.dataset.cueSec);
        if (!Number.isFinite(sec)) return;
        if (np.mounted && np.primary) {
          seekNpAbsolute(sec, true);
          playerSlot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
          try {
            viewFrame.contentWindow?.postMessage({ source: 'xrh-player-parent', type: 'SEEK_TO', seconds: sec }, '*');
          } catch {}
          playerSlot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }

    const searchInput = subtitleCard.querySelector('#xrhp-sub-search');
    if (searchInput) {
      let composing = false;
      const updateCueListOnly = () => {
        const q = state.searchQuery.trim().toLowerCase();
        const filtered = q ? state.cues.filter((c) => c.text.toLowerCase().includes(q) || c.time.includes(q)) : state.cues;
        const countEl = subtitleCard.querySelector('.xrhp-sub-count');
        const listEl = subtitleCard.querySelector('.xrhp-cue-list');
        if (countEl) countEl.textContent = `共 ${filtered.length} 条`;
        if (listEl) listEl.innerHTML = renderCueRowsHtml(filtered);
      };
      searchInput.addEventListener('compositionstart', () => { composing = true; });
      searchInput.addEventListener('compositionend', (e) => {
        composing = false;
        state.searchQuery = e.target.value;
        updateCueListOnly();
      });
      searchInput.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        state.searchQuery = e.target.value;
        updateCueListOnly();
      });
    }
  }


  // 另存为时弹出文件名输入框，允许自定义文件名
  function xrhPromptFileName(defaultName) {
    return new Promise((resolve) => {
      const safe = String(defaultName || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      const back = document.createElement('div');
      back.className = 'xrh-alert-backdrop';
      back.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:20px;';
      const box = document.createElement('div');
      box.style.cssText = 'width:min(460px,92vw);background:#fff;border:1px solid #e4e4e7;border-radius:14px;padding:20px 22px;color:#09090b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;';
      box.innerHTML = `
        <div style="font-size:16px;font-weight:600;margin-bottom:4px;">另存为</div>
        <div style="font-size:12px;color:#71717a;margin-bottom:12px;">自定义文件名，下一步选择保存文件夹；重名会自动加 (1)、(2) 不覆盖原文件。</div>
        <input id="xrh-save-name-input" type="text" value="${safe}" style="width:100%;height:36px;padding:0 11px;border:1px solid #d4d4d8;border-radius:8px;font-size:13px;color:#09090b;background:#fff;outline:none;box-sizing:border-box;" />
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button id="xrh-save-name-cancel" type="button" style="height:34px;padding:0 14px;border-radius:8px;border:1px solid #e4e4e7;background:#fff;color:#09090b;font-size:12.5px;cursor:pointer;">取消</button>
          <button id="xrh-save-name-ok" type="button" style="height:34px;padding:0 14px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;">选择文件夹并保存</button>
        </div>`;
      back.appendChild(box);
      document.body.appendChild(back);
      const input = box.querySelector('#xrh-save-name-input');
      const finish = (val) => {
        back.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(val);
      };
      const submit = () => {
        let v = (input.value || '').trim();
        if (!v) { input.focus(); return; }
        v = v.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim();
        finish(v);
      };
      const onKey = (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        else if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      document.addEventListener('keydown', onKey, true);
      box.querySelector('#xrh-save-name-ok').addEventListener('click', submit);
      box.querySelector('#xrh-save-name-cancel').addEventListener('click', () => finish(null));
      back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
      setTimeout(() => {
        try {
          input.focus();
          const dot = input.value.lastIndexOf('.');
          input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        } catch {}
      }, 30);
    });
  }

  // 保存文本文件：重名时自动追加 (1)/(2)…，不覆盖已有文件
  async function xrhSaveTextUnique(opts) {
    const invoke = getInvoke();
    if (!invoke) return { ok: false, error: 'Tauri IPC 未就绪' };
    let filename = String(opts?.filename || '未命名.txt');
    const content = opts?.content ?? '';
    let targetDir = String(opts?.dir || '').trim();
    let restoreDir = null;
    if (opts?.customPick) {
      const customName = await xrhPromptFileName(filename);
      if (!customName) return { ok: false, error: 'cancelled' };
      filename = customName;
      try { restoreDir = await invoke('get_default_save_dir'); } catch { restoreDir = ''; }
      let picked = null;
      try { picked = await invoke('pick_default_save_dir'); } catch {}
      if (!picked) return { ok: false, error: 'cancelled' };
      targetDir = String(picked).trim();
    } else if (!targetDir) {
      try { targetDir = String((await invoke('get_default_save_dir')) || '').trim(); } catch {}
    }
    const notExists = async (full) => {
      try {
        await invoke('read_image_data_url', { path: full });
        return false;
      } catch (err) {
        return String(err || '').includes('图片不存在');
      }
    };
    const pickUnique = async (dir) => {
      const dot = filename.lastIndexOf('.');
      const base = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : '';
      const sep = /[\\/]$/.test(dir) ? '' : '\\';
      for (let i = 0; i < 100; i++) {
        const name = i === 0 ? filename : `${base} (${i})${ext}`;
        if (await notExists(dir + sep + name)) return name;
      }
      return `${base}_${Date.now()}${ext}`;
    };
    try {
      if (targetDir) {
        const uniqueName = await pickUnique(targetDir);
        return await invoke('save_text_file', { dir: targetDir, filename: uniqueName, content, customPick: false });
      }
      const dot = filename.lastIndexOf('.');
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const alt = (dot > 0 ? filename.slice(0, dot) : filename) + '_' + stamp + (dot > 0 ? filename.slice(dot) : '');
      return await invoke('save_text_file', { filename: alt, content, customPick: false });
    } finally {
      if (opts?.customPick && restoreDir !== null) {
        try { await invoke('set_default_save_dir', { dir: restoreDir || '' }); } catch {}
      }
    }
  }

