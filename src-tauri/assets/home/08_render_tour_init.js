  // 生成“第几周第几节”标签（按课次 id 或 fallback 文本匹配）
  function xrhLessonTagOf(liveIds, courseName, fallbackText) {
    const ids = new Set((liveIds || []).map(String));
    let sessions = [];
    if (ids.size) {
      for (const c of state.courses || []) {
        const hit = (c.sessions || []).filter((s) => ids.has(String(s.primaryId)));
        if (hit.length) { sessions = hit; break; }
      }
      if (!sessions.length && courseName) {
        const c = (state.courses || []).find((x) => x.courseName === courseName);
        if (c) sessions = (c.sessions || []).filter((s) => ids.has(String(s.primaryId)));
      }
    }
    sessions.sort((a, b) => (a.week - b.week) || (a.weekDay - b.weekDay));
    let labels = [...new Set(sessions.map((s) => `第${s.week}周${s.sectionLabel || ''}`).filter(Boolean))];
    if (!labels.length && fallbackText) {
      const m = String(fallbackText).match(/第\s*\d+\s*周\s*第[0-9\-~、]+节?/g);
      if (m) labels = [...new Set(m.map((x) => x.replace(/\s+/g, '')))];
    }
    if (!labels.length) return '';
    if (labels.length <= 3) return labels.join('_');
    return `${labels[0]}等${labels.length}节`;
  }
  function xrhAiLessonTag(mod, course) {
    let tag = xrhLessonTagOf(mod?.selectedIds, course?.courseName, '');
    if (!tag && mod?.resultMd && Array.isArray(mod.history)) {
      const hit = mod.history.find((h) => h && h.content === mod.resultMd);
      if (hit) tag = xrhLessonTagOf(hit.liveIds, hit.courseName || course?.courseName, hit.title || '');
    }
    if (!tag) {
      const q = (mod?.queue || []).map((t) => t.label).filter(Boolean);
      if (q.length) tag = [...new Set(q)].slice(0, 3).join('_');
    }
    return tag;
  }

  // ==================== PPT 图文对照展示 ====================
  const xrhPptLazyTried = new Set();
  let xrhPptExtractChain = Promise.resolve();
  function xrhFmtPptSec(sec) {
    const t = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s2 = t % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(s2)}` : `${p(m)}:${p(s2)}`;
  }
  const xrhPptFullCache = new Map();
  async function xrhPptFullImage(slide) {
    if (slide?.sharedImage && xrhShareImageOk(slide.thumb)) return slide.thumb;
    if (!slide?.path) return null;
    if (!xrhPptFullCache.has(slide.path)) {
      if (xrhPptFullCache.size >= 8) xrhPptFullCache.delete(xrhPptFullCache.keys().next().value);
      xrhPptFullCache.set(slide.path, Promise.resolve().then(() => getInvoke()?.('read_image_data_url', {path:slide.path})).then(v => typeof v === 'string' && v.startsWith('data:image/') ? v : null).catch(() => null));
    }
    return await xrhPptFullCache.get(slide.path);
  }
  function xrhOpenPptLightbox(slide) {
    if (!slide?.thumb && !slide?.path) return;
    document.querySelector('.xrh-ppt-lightbox')?.remove();
    const lb = document.createElement('div');
    lb.className = 'xrh-ppt-lightbox';
    lb.innerHTML = '<div class="xrh-ppt-lightbox-toolbar"><span>正在读取原图…</span><button data-zoom="fit">适应窗口</button><button data-zoom="actual">原始尺寸</button><button data-zoom="out">−</button><button data-zoom="in">＋</button><button data-zoom="close">关闭 ×</button></div><div class="xrh-ppt-lightbox-stage"><img alt="PPT 原始截图"></div>';
    const im = lb.querySelector('img'), label = lb.querySelector('span');
    if (slide.thumb) im.src = slide.thumb;
    let zoom = 1;
    const fit = () => { zoom=1; im.style.width='100%'; im.style.height='100%'; };
    fit();
    const close = () => { lb.remove(); document.removeEventListener('keydown', onEsc); };
    const onEsc = (ev) => { if (ev.key === 'Escape') close(); };
    lb.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
      const action=b.dataset.zoom;
      if(action==='close') close(); else if(action==='fit') fit();
      else if(action==='actual') { im.style.width=im.naturalWidth+'px'; im.style.height='auto'; }
      else { zoom=Math.max(.5, Math.min(4, zoom+(action==='in'?.25:-.25))); im.style.width=(zoom*100)+'%'; im.style.height='auto'; }
    }));
    lb.addEventListener('click', e => { if(e.target===lb) close(); });
    document.addEventListener('keydown', onEsc);
    document.body.appendChild(lb);
    xrhPptFullImage(slide).then(src=>{if(!lb.isConnected)return;if(src){im.src=src;label.textContent='PPT 原始截图';}else label.textContent='原图不可用 · 当前为缩略图';});
  }
  // ==================== 可拖动 / 缩放 / 移动的悬浮窗 ====================
  const xrhFloatGeoKey = 'xrh_float_geo_v2';
  let xrhFloatLayerEl = null;
  function xrhFloatLayer() {
    if (!xrhFloatLayerEl || !xrhFloatLayerEl.isConnected) {
      xrhFloatLayerEl = document.createElement('div');
      xrhFloatLayerEl.id = 'xrh-float-layer';
      xrhFloatLayerEl.style.setProperty('display', 'block', 'important');
      document.body.appendChild(xrhFloatLayerEl);
    }
    return xrhFloatLayerEl;
  }
  function xrhReadFloatGeos() {
    try { return JSON.parse(localStorage.getItem(xrhFloatGeoKey) || '{}') || {}; } catch { return {}; }
  }
  function xrhSaveFloatGeo(id, geo) {
    try {
      const all = xrhReadFloatGeos();
      all[id] = geo;
      localStorage.setItem(xrhFloatGeoKey, JSON.stringify(all));
    } catch {}
  }
  const xrhPptSlotGeoKey = 'xrh_float_ppt_slots_v1';
  function xrhReadPptSlotGeos() {
    try {
      const list = JSON.parse(localStorage.getItem(xrhPptSlotGeoKey) || '[]');
      return Array.isArray(list) ? list.slice(0, 3) : [];
    } catch { return []; }
  }
  function xrhSavePptSlotGeo(slot, geo) {
    try {
      const list = xrhReadPptSlotGeos();
      list[slot] = { left: geo.left, top: geo.top, width: geo.width };
      localStorage.setItem(xrhPptSlotGeoKey, JSON.stringify(list));
    } catch {}
  }
  function xrhMakeFloatWindow(win, opts) {
    const { id, width = 420, minW = 160, maxW = 1700, defaultLeft, defaultTop, savedGeo, onGeo } = opts || {};
    const vw = () => window.innerWidth || 1200;
    const vh = () => window.innerHeight || 800;
    const geos = xrhReadFloatGeos();
    const geo = savedGeo || geos[id] || {};
    let curW = Math.max(minW, Math.min(maxW, Number(geo.width) || width));
    let left = Number.isFinite(geo.left) ? geo.left : (defaultLeft != null ? defaultLeft : vw() - curW - 24);
    let top = Number.isFinite(geo.top) ? geo.top : (defaultTop != null ? defaultTop : 90);
    left = Math.max(-curW * 0.6, Math.min(vw() - 70, left));
    top = Math.max(36, Math.min(vh() - 50, top));
    win.style.position = 'fixed';
    win.style.zIndex = '2147483200';
    win.style.width = curW + 'px';
    win.style.left = left + 'px';
    win.style.top = top + 'px';
    const persist = () => {
      const g = { left, top, width: curW };
      xrhSaveFloatGeo(id, g);
      try { onGeo?.(g); } catch {}
    };
    const header = win.querySelector('.xrh-float-head');
    const startDrag = (e) => {
      if (e.button !== 0) return;
      const sx = e.clientX, sy = e.clientY, ox = left, oy = top;
      let moved = false;
      const onMove = (ev) => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (!moved && Math.abs(dx) + Math.abs(dy) > 4) {
          moved = true;
          win.style.userSelect = 'none';
        }
        if (!moved) return;
        left = Math.max(-curW * 0.6, Math.min(vw() - 48, ox + dx));
        top = Math.max(0, Math.min(vh() - 32, oy + dy));
        win.style.left = left + 'px';
        win.style.top = top + 'px';
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove, true);
        document.removeEventListener('pointerup', onUp, true);
        win.style.userSelect = '';
        persist();
        if (moved) {
          win.dataset.dragged = '1';
          setTimeout(() => { try { delete win.dataset.dragged; } catch {} }, 60);
        }
      };
      document.addEventListener('pointermove', onMove, true);
      document.addEventListener('pointerup', onUp, true);
    };
    header?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, select, input, a')) return;
      e.preventDefault();
      startDrag(e);
    });
    const setWidth = (w) => {
      curW = Math.max(minW, Math.min(maxW, Math.round(w)));
      left = Math.max(-curW * 0.6, Math.min(vw() - 48, left));
      win.style.width = curW + 'px';
      win.style.left = left + 'px';
      persist();
    };
    const zoomStep = (factor) => setWidth(curW * factor);
    win.addEventListener('wheel', (e) => {
      if (e.target.closest('select, input')) return;
      e.preventDefault();
      e.stopPropagation();
      zoomStep(e.deltaY < 0 ? 1.08 : 1 / 1.08);
    }, { passive: false });
    const startResize = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX, sy = e.clientY;
      const rect = win.getBoundingClientRect();
      const sw = rect.width || curW, sh = Math.max(1, rect.height || 1);
      const aspect = sw / sh;
      const onMove = (ev) => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        const cx = dx, cy = dy * aspect;
        const delta = Math.abs(cx) >= Math.abs(cy) ? cx : cy;
        setWidth(sw + delta);
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove, true);
        document.removeEventListener('pointerup', onUp, true);
      };
      document.addEventListener('pointermove', onMove, true);
      document.addEventListener('pointerup', onUp, true);
    };
    // 视频/图片区域也可以按住拖动（避开视频底部控制条；右下角 34px 用于调大小）
    const mediaBody = win.querySelector('.xrh-float-body');
    mediaBody?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, select, input, a, .xrh-float-resize')) return;
      const bodyRect = mediaBody.getBoundingClientRect();
      if (e.clientX > bodyRect.right - 34 && e.clientY > bodyRect.bottom - 34) {
        startResize(e);
        return;
      }
      if (e.target.tagName === 'VIDEO') {
        const r = e.target.getBoundingClientRect();
        if (e.clientY > r.bottom - 56) return;
      }
      startDrag(e);
    });
    win.addEventListener('click', (e) => {
      if (win.dataset.dragged === '1') { e.preventDefault(); e.stopPropagation(); }
    }, true);
    const handle = win.querySelector('.xrh-float-resize');
    handle?.addEventListener('pointerdown', startResize);
    return { win, getWidth: () => curW, setWidth, zoomStep, getGeo: () => ({ left, top, width: curW }), persist, close: () => { persist(); try { win.remove(); } catch {} } };
  }
  let xrhPptPinScope = '';
  const xrhPptPins = new Map();
  const xrhPptFloatEls = new Map();
  function xrhCloseAllPptFloats() {
    for (const [, entry] of xrhPptFloatEls) { try { entry.close(); } catch {} }
    xrhPptFloatEls.clear();
  }
  function xrhAttachPptDock(box, figures) {
    if (!figures.length && !xrhPptPins.size && !box.querySelector('.xrh-ts-jump')) return;
    const grid = document.createElement('div'), dock = document.createElement('aside');
    grid.className = 'xrh-ppt-reading-grid'; dock.className = 'xrh-ppt-dock';
    dock.innerHTML = '<div class="xrh-ppt-dock-body"><div class="xrh-ppt-pin-section"><div class="xrh-ppt-dock-head"><strong></strong><button type="button" data-clear-pins>全部取消</button></div><div class="xrh-ppt-pin-grid"></div></div><div class="xrh-ppt-replay-slot"></div></div>';
    const bar = document.createElement('div');
    bar.className = 'xrh-replay-mode';
    bar.innerHTML = '<label><input type="checkbox"> 点击时间戳时弹出老师讲解悬浮窗</label>';
    const mode = bar.querySelector('input'), slot = dock.querySelector('.xrh-ppt-replay-slot'), pinSection = dock.querySelector('.xrh-ppt-pin-section');
    const hv = state.activeTab === 'ai_history_view' ? state.histViewer : null;
    const mod = state.activeTab === 'ai_summary' ? state.aiSummary : state.aiExtract;
    const md = hv ? hv.content : mod.resultMd;
    if (String(md || '').split('\n').some(l => (l.match(xrhCitationPattern()) || []).length >= 3)) {
      const repair = document.createElement('button');
      repair.type = 'button'; repair.className = 'xrh-ts-repair'; repair.textContent = '按原字幕校准聚集的出处';
      repair.onclick = async () => {
        repair.disabled = true; repair.textContent = '正在读取原字幕…';
        try {
          const result = await xrhRealignCitations(md, hv?.courseName || state.courses.find(c => c.key === mod.courseKey)?.courseName);
          if (!repair.isConnected) return;
          if (result.count) {
            if (hv) hv.content = result.text; else mod.resultMd = result.text;
            render(); showToast(`已校准 ${result.count} 处回放；不确定的出处维持原位`);
          } else showToast('没有找到足够可靠的对应字幕，原出处未改动', 'info');
        } catch { showToast('无法读取原字幕，原出处未改动', 'error'); }
        finally { repair.disabled = false; repair.textContent = '按原字幕校准聚集的出处'; }
      };
      bar.prepend(repair);
    }

    mode.onchange = () => { xrhReplayMode = mode.checked; if (!mode.checked) xrhClosePinnedReplay(); refresh(); };
    box.before(grid); grid.append(bar, dock, box);
    const title = dock.querySelector('strong'), list = dock.querySelector('.xrh-ppt-pin-grid');
    const refresh = () => {
      const count = xrhPptPins.size;
      dock.hidden = !count;
      pinSection.hidden = !count; slot.hidden = true;
      mode.checked = xrhReplayMode;
      dock.classList.remove('has-replay');
      title.textContent = count ? `已固定 ${count} / 3 张 PPT（悬浮窗可拖动 · 滚轮缩放）` : '';
      list.style.display = 'none';
      // 让固定的 PPT 以可拖动、可缩放、可任意移动的悬浮窗显示
      for (const [key, entry] of [...xrhPptFloatEls.entries()]) {
        if (!xrhPptPins.has(key)) { try { entry.close(); } catch {} xrhPptFloatEls.delete(key); }
      }
      let fi = 0;
      for (const [key, slide] of xrhPptPins) {
        if (xrhPptFloatEls.has(key)) {
          const t = xrhPptFloatEls.get(key).win.querySelector('.xrh-float-title');
          if (t) t.textContent = '固定 PPT · ' + (slide.timeLabel || xrhFmtPptSec(slide.startSec));
          fi++;
          continue;
        }
        const win = document.createElement('div');
        win.className = 'xrh-float-win xrh-ppt-float';
        win.innerHTML = '<div class="xrh-float-head"><span class="xrh-float-title"></span><div class="xrh-float-actions"><button type="button" data-zout title="缩小">−</button><button type="button" data-zin title="放大">＋</button><button type="button" data-fit title="重置大小">1:1</button><button type="button" data-close title="取消固定">×</button></div></div><div class="xrh-float-body"><img alt="固定的 PPT" draggable="false" /><div class="xrh-float-resize" title="拖动调整大小"></div></div>';
        win.querySelector('.xrh-float-title').textContent = '固定 PPT · ' + (slide.timeLabel || xrhFmtPptSec(slide.startSec));
        const image = win.querySelector('img');
        if (slide.thumb) image.src = slide.thumb;
        xrhPptFullImage(slide).then(src => { if (src && image.isConnected) image.src = src; });
        image.addEventListener('click', () => xrhOpenPptLightbox(slide));
        xrhFloatLayer().appendChild(win);
        const usedSlots = new Set([...xrhPptFloatEls.values()].map((e) => e.slot));
        let slot = 0;
        while (usedSlots.has(slot) && slot < 2) slot++;
        const slotGeos = xrhReadPptSlotGeos();
        const fh = xrhMakeFloatWindow(win, {
          id: 'ppt:' + key,
          width: 420,
          minW: 160,
          maxW: 1700,
          defaultLeft: 24 + fi * 30,
          defaultTop: 96 + fi * 36,
          savedGeo: slotGeos[slot] || null,
          onGeo: (g) => xrhSavePptSlotGeo(slot, g),
        });
        fh.slot = slot;
        win.querySelector('[data-zout]').onclick = () => fh.zoomStep(1 / 1.15);
        win.querySelector('[data-zin]').onclick = () => fh.zoomStep(1.15);
        win.querySelector('[data-fit]').onclick = () => fh.setWidth(420);
        win.querySelector('[data-close]').onclick = () => { xrhPptPins.delete(key); refresh(); };
        xrhPptFloatEls.set(key, fh);
        fi++;
      }
      figures.forEach(fig => {
        const active = xrhPptPins.has(fig._xrhPpt.key), button = fig.querySelector('button');
        button.textContent = active ? '取消固定' : '固定此页';
        button.setAttribute('aria-pressed', String(active));
      });
    };
    dock.querySelector('[data-clear-pins]').onclick = () => { xrhPptPins.clear(); refresh(); };
    figures.forEach(fig => {
      const {key, slide} = fig._xrhPpt;
      fig.querySelector('button').onclick = () => {
        if (xrhPptPins.has(key)) xrhPptPins.delete(key);
        else if (xrhPptPins.size >= 3) { showToast('最多固定 3 张 PPT，请先取消一张', 'info'); return; }
        else xrhPptPins.set(key, slide);
        refresh();
      };
    });
    xrhReplayRefresh = refresh;
    refresh();
  }
  function xrhCitationPattern() { return /\[第\s*(\d+)\s*周\s*第?\s*(\d+(?:[-~]\d+)?)\s*节\s+(\d{1,2}:\d{2}(?::\d{2})?)\]/g; }
  async function xrhRealignCitations(md, courseName) {
    const lines = String(md).split('\n'), lookup = buildLiveLookupForCourse(state.courses.find(c => c.courseName === courseName), courseName), cache = new Map();
    let count = 0, boundary = 0;
    const words = l => makeBigrams(normalizeForMatch(l.replace(xrhCitationPattern(), '')));
    for (let i = 0; i < lines.length; i++) {
      if (/^#{1,4}\s/.test(lines[i])) boundary = i + 1;
      const matches = [...lines[i].matchAll(xrhCitationPattern())];
      if (matches.length < 3) { if (matches.length) boundary = i + 1; continue; }
      if (lines[i].slice(matches[0].index).replace(xrhCitationPattern(), '').trim()) { boundary = i + 1; continue; }
      const options = [];
      for (let k = Math.max(boundary, i - 65); k <= i; k++) {
        if (!/^[\s>*-]*(?:[^$\\#]|$)/.test(lines[k])) continue;
        const grams = words(lines[k]); if (grams.size >= 8) options.push({k, grams});
      }
      const stay = [];
      const seen = new Set();
      for (const m of matches) {
        if (seen.has(m[0])) continue; seen.add(m[0]);
        const id = lookup.get(m[1] + '_' + m[2].split(/[-~]/)[0]);
        if (!id) { stay.push(m[0]); continue; }
        if (!cache.has(id)) {
          const r = await sendRuntimeMessage({type:'XRH_FETCH_SUBTITLE_FOR_LIVE',liveId:id}).catch(() => null);
          cache.set(id, r?.vtt ? parseVtt(r.vtt) : []);
        }
        const sec = parseTimeToSeconds(m[3]);
        const cue = makeBigrams(normalizeForMatch(cache.get(id).filter(c => Math.abs(cueTimeToSeconds(c.time) - sec) <= 12).map(c => c.text).join('')));
        const ranked = options.map(o => {
          let n = 0; for (const g of cue) if (o.grams.has(g)) n++;
          return {k:o.k,n,score:n/Math.max(1,Math.min(cue.size,o.grams.size))};
        }).sort((a,b) => b.n-a.n || b.score-a.score);
        const best = ranked[0];
        if (best && best.k < i && best.n >= 6 && best.score >= .18 && best.n >= (ranked[1]?.n || 0) + 3) {
          lines[best.k] += ' ' + m[0]; count++;
        } else stay.push(m[0]);
      }
      lines[i] = lines[i].slice(0,matches[0].index).trimEnd() + (stay.length ? ' ' + stay.join(' ') : '');
      boundary = i + 1;
    }
    return {text:lines.join('\n'),count};
  }
  // 老师讲解：点击时间戳默认弹出可拖动/缩放的悬浮视频窗，点「完整回放」才跳转
  let xrhReplayMode = true, xrhReplayPanel = null, xrhReplayRefresh = () => {};
  let xrhTeacherFloat = null;
  function xrhClosePinnedReplay() {
    if (xrhTeacherFloat) {
      const { win, video, handle } = xrhTeacherFloat;
      try { handle?.persist?.(); } catch {}
      try { video.pause(); video.removeAttribute('src'); video.load(); } catch {}
      try { win.remove(); } catch {}
      xrhTeacherFloat = null;
    }
    xrhReplayPanel = null;
  }
  function xrhStartPinnedReplay(liveId, sec, label) {
    const cleanLabel = String(label || '').replace(/^▶\s*/, '').trim();
    if (xrhTeacherFloat) {
      const tf = xrhTeacherFloat;
      tf.title.textContent = '老师讲解 · ' + cleanLabel;
      if (tf.liveId === String(liveId)) {
        try {
          const v = tf.video;
          v.dataset.targetSec = String(sec);
          if (Number.isFinite(v.duration) && v.duration > 0) v.currentTime = Math.min(sec, Math.max(0, v.duration - 0.1));
          tf.status.hidden = true;
          v.play().catch(() => {});
        } catch {}
        return;
      }
      tf.liveId = String(liveId);
      tf.loadUrls(String(liveId), sec);
      return;
    }
    const win = document.createElement('div');
    win.className = 'xrh-float-win xrh-teacher-float';
    win.innerHTML = '<div class="xrh-float-head"><span class="xrh-float-title"></span><div class="xrh-float-actions"><select aria-label="选择机位"></select><button type="button" data-full title="打开完整回放页">完整回放</button><button type="button" data-close title="关闭">×</button></div></div><div class="xrh-float-body"><video controls playsinline preload="metadata"></video><div class="xrh-float-resize" title="拖动调整大小"></div></div><span class="xrh-float-status">正在加载课堂回放…</span>';
    const titleEl = win.querySelector('.xrh-float-title'), select = win.querySelector('select'), video = win.querySelector('video'), status = win.querySelector('.xrh-float-status');
    titleEl.textContent = '老师讲解 · ' + cleanLabel;
    xrhFloatLayer().appendChild(win);
    const handle = xrhMakeFloatWindow(win, {
      id: 'teacher',
      width: 480,
      minW: 220,
      maxW: 1700,
      defaultLeft: Math.max(20, (window.innerWidth || 1200) - 520),
      defaultTop: Math.max(80, (window.innerHeight || 800) - 400),
    });
    const tf = { win, title: titleEl, select, video, status, liveId: String(liveId), handle };
    const showStatus = (msg) => { status.textContent = msg; status.hidden = !msg; };
    tf.loadUrls = async (lid, targetSec) => {
      showStatus('正在加载课堂回放…');
      try {
        const resp = await getInvoke()?.('fetch_mp4_urls', { liveId: lid, workDetailId: null });
        if (xrhTeacherFloat !== tf) return;
        const urls = Array.isArray(resp?.urls) ? resp.urls.filter(u => /^https?:\/\//i.test(u)).slice(0, 2) : [];
        if (!urls.length) throw new Error(resp?.error || '无视频流');
        select.replaceChildren();
        urls.forEach((u, i) => { const opt = document.createElement('option'); opt.value = String(i); opt.textContent = i === 0 ? '机位 1（教师）' : '机位 ' + (i + 1); select.add(opt); });
        const defIdx = urls.length > 1 ? 1 : 0;
        select.value = String(defIdx);
        select.onchange = () => { video.dataset.targetSec = String(video.currentTime || targetSec || 0); video.src = urls[Number(select.value)]; };
        video.dataset.targetSec = String(targetSec || 0);
        video.src = urls[defIdx];
      } catch (err) {
        if (xrhTeacherFloat === tf) showStatus('获取回放失败：' + (err?.message || err) + '（可点「完整回放」）');
      }
    };
    video.addEventListener('loadedmetadata', () => {
      const t = Number(video.dataset.targetSec) || 0;
      try { video.currentTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(t, Math.max(0, video.duration - 0.1)) : t; } catch {}
      status.hidden = true;
      video.play().catch(() => {});
    });
    video.addEventListener('error', () => showStatus('此机位暂时无法内嵌播放，可换机位或点「完整回放」。'));
    win.querySelector('[data-full]').onclick = () => xrhOpenReplayAt(String(liveId), Math.floor(video.currentTime || sec));
    win.querySelector('[data-close]').onclick = () => { xrhClosePinnedReplay(); xrhReplayRefresh(); };
    xrhTeacherFloat = tf;
    xrhReplayPanel = null;
    xrhReplayRefresh();
    tf.loadUrls(String(liveId), sec);
  }
  async function xrhLazyLoadPptManifest(courseName, liveId) {
    const invoke = getInvoke();
    if (!invoke) return false;
    const resolved = xrhResolveLessonByLive(liveId);
    const primaryId = String(liveId);
    const cn = courseName || resolved?.course?.courseName || '';
    const cacheInto = (slides, mp) => {
      if (!slides.length) return false;
      xrhAiPptCache[liveId] = slides;
      if (mp) {
        xrhAiPptManifestByLive[liveId] = mp;
      }
      return true;
    };
    let map = {};
    try { map = JSON.parse(localStorage.getItem('xrh_ai_ppt_map') || '{}') || {}; } catch {}
    let manifestPath = map[xrhPptMapKey(cn, primaryId)] || map[xrhPptMapKey('', primaryId)] || '';
    if (!manifestPath) {
      for (const k of Object.keys(map)) {
        if (k.endsWith('||' + primaryId)) { manifestPath = map[k]; break; }
      }
    }
    const shared = await xrhFindReusablePpt(cn,liveId,1,false);
    if (shared && cacheInto(shared.slides,shared.row.manifestPath)) return true;
    if (manifestPath) {
      try {
        const data = await invoke('load_ppt_manifest', { manifestPath });
        if (cacheInto(xrhNormalizePptSlides(data?.slides), manifestPath)) return true;
      } catch {}
    }
    try {
      const hist = await invoke('load_ppt_history', { accountKey: state.accountKey });
      if (Array.isArray(hist)) {
        for (const lid of [String(liveId)]) {
          const hit = hist.find((h) => String(h.liveId) === lid && (!h.courseName || !cn || h.courseName === cn))
            || hist.find((h) => String(h.liveId) === lid);
          if (hit?.manifestPath) {
            const data = await invoke('load_ppt_manifest', { manifestPath: hit.manifestPath });
            if (cacheInto(xrhNormalizePptSlides(data?.slides), hit.manifestPath)) return true;
          }
        }
      }
    } catch {}
    if (state.activeTab === 'ai_history_view' && xrhNotePptEnabled(state.histViewer) && !(window.__xrhPptAutoTried ||= new Set()).has(liveId)) {
      window.__xrhPptAutoTried.add(liveId);
      const cObj = resolved?.course || state.courses.find((c) => c.courseName === cn);
      if (cObj) {
        const session = resolved?.session;
        const period = (session?.periods || []).find((x) => String(x.id) === String(liveId));
        const tag = session ? `第${session.week}周 第${period?.jie || '?'}节` : '该节';
        const job = xrhPptExtractChain.then(async () => {
          showToast(`正在补提取${tag}的 PPT 截图（约 20–60 秒）…`);
          const slides = await xrhGetSlidesForLesson(cObj, { primaryId: liveId, week: session?.week || 0, sectionLabel: ` 第${period?.jie || '?'}节` }, {}, 0, 1);
          if (slides?.length) { cacheInto(slides, xrhPptLoadMap()[xrhPptMapKey(cn, liveId)] || ''); showToast(`已补齐${tag}的 PPT 截图`, 'success'); return true; }
          return false;
        }).catch(() => false);
        xrhPptExtractChain = job;
        if (await job) return true;
      }
    }
    return false;
  }
  function xrhDecoratePptSlides() {
    const tab = state.activeTab;
    if (tab !== 'ai_extract' && tab !== 'ai_summary' && tab !== 'ai_history_view') { xrhClosePinnedReplay(); xrhCloseAllPptFloats(); return; }
    const activeKind = tab === 'ai_summary' ? 'summary' : tab === 'ai_history_view' ? (state.histViewer?.kind === 'summary' ? 'summary' : 'extract') : 'extract';
    const mod = activeKind === 'summary' ? state.aiSummary : state.aiExtract;
    if (mod?.running && tab !== 'ai_history_view' && !(mod.queue || []).some(t => t.isFocused && t.status === 'done')) return;
    const scope = [state.accountKey, tab, state.histViewer?.id || mod?.activeHistoryId || mod?.courseKey, tab === 'ai_history_view' ? state.histViewer?.content : mod?.resultMd].join('\u0000');
    if (scope !== xrhPptPinScope) { xrhPptPinScope = scope; xrhPptPins.clear(); xrhCloseAllPptFloats(); xrhClosePinnedReplay(); }
    const allowPpt=tab==='ai_history_view'?xrhNotePptEnabled(state.histViewer):activeKind==='extract'&&xrhResultPptEnabled(mod);
    if(!allowPpt){xrhPptPins.clear();xrhCloseAllPptFloats();return;}
    const course = (tab === 'ai_history_view' ? state.courses.find(c => c.courseName === state.histViewer?.courseName) : state.courses.find(c => c.key === mod?.courseKey))
      || (tab !== 'ai_history_view' ? state.courses.find((c) => c.courseName === (mod?.history?.find((h) => h.content === mod?.resultMd)?.courseName || '')) : null);
    const courseName = course?.courseName || (tab === 'ai_history_view' ? state.histViewer?.courseName : mod.runningCourseName) || '';
    const boxes = root.querySelectorAll('.xrh-ai-result');
    boxes.forEach((box) => {
      const used = new Set();
      const figures=[], sectionLast = new Map();
      const headings=[...box.querySelectorAll('h1,h2,h3,h4')];
      const findSection=(el)=>{let best=null;for(const h of headings){if(h===el)break;if(h.compareDocumentPosition(el)&4)best=h;else break;}return best;};
      box.querySelectorAll('.xrh-ts-jump').forEach((btn) => {
        const liveId = String(btn.dataset.jumpLive || '');
        const sec = Number(btn.dataset.jumpSec) || 0;
        if (!liveId) return;
        const shared = tab === 'ai_history_view' && state.histViewer?.shareData?.slides?.length ? state.histViewer.shareData : null;
        const slides = shared ? shared.slides.filter(s => s.liveId === liveId) : xrhValidPptSlides(liveId);
        if (!slides || !slides.length) {
          if (shared) return;
          if (!xrhPptLazyTried.has(liveId)) {
            xrhPptLazyTried.add(liveId);
            xrhLazyLoadPptManifest(courseName, liveId).then((ok) => { if (ok) { try { render(); } catch {} } else xrhPptLazyTried.delete(liveId); }).catch(() => xrhPptLazyTried.delete(liveId));
          }
          return;
        }
        let hit = slides.find((s) => sec >= s.startSec && sec <= s.endSec);
        if (!hit) {
          const prev = slides.filter((s) => s.startSec <= sec);
          hit = prev.length ? prev[prev.length - 1] : slides[0];
        }
        if (!hit || !hit.thumb) return;
        const head = findSection(btn);
        const secId = head ? 'h' + headings.indexOf(head) : 'root';
        const key = liveId + ':' + hit.id + ':' + secId;
        if (used.has(key)) return;
        used.add(key);
        const fig = document.createElement('figure');
        fig.className = 'xrh-ai-ppt-fig';
        const img = document.createElement('img');
        img.alt = 'PPT 截图';
        img.loading = 'lazy';
        img.addEventListener('click', () => xrhOpenPptLightbox(hit));
        img.addEventListener('load', () => xrhPptFullImage(hit).then(src=>{if(src && img.isConnected && img.src !== src)img.src=src;}),{once:true});
        img.src = hit.thumb;
        const cap = document.createElement('figcaption');
        const capL = document.createElement('span');
        capL.textContent = `PPT 图文对照 · ${hit.timeLabel || xrhFmtPptSec(hit.startSec)}`;
        const capR = document.createElement('button');
        capR.type='button'; capR.textContent = '固定此页';
        cap.appendChild(capL);
        cap.appendChild(capR);
        fig.appendChild(img);
        fig.appendChild(cap);
        fig._xrhPpt = {slide:hit,key}; figures.push(fig);
        const anchor=head?(sectionLast.get(head)||head):box.firstChild;
        if(head){anchor.insertAdjacentElement('afterend',fig);sectionLast.set(head,fig);}else box.insertBefore(fig,anchor);
      });
      xrhAttachPptDock(box,figures);
    });
  }

  function xrhResolveLessonByLive(liveId) {
    for (const c of state.courses || []) {
      for (const s of c.sessions || []) {
        if (String(s.primaryId) === String(liveId) || (s.periods || []).some((p) => String(p.id) === String(liveId))) {
          return { course: c, session: s, primaryId: String(s.primaryId) };
        }
      }
    }
    return null;
  }
  async function xrhEnrichMdWithPpt(mdText, course, courseName, allowPpt=false) {
    const text = String(mdText || '');
    if (!text || !allowPpt) return text;
    const lookup = course ? buildLiveLookupForCourse(course) : new Map();
    const re = /第\s*(\d+)\s*周\s*第?\s*(\d+(?:[-~]\d+)?)\s*节\s+(\d{1,2}:\d{2}(?::\d{2})?)/g;
    const occ = [];
    let m;
    while ((m = re.exec(text))) {
      const wk = m[1], jieRaw = m[2], ts = m[3];
      const jieKey = `${wk}_${String(jieRaw).split(/[-~]/)[0]}`;
      const liveId = (lookup && (lookup.get(jieKey) || lookup.get(wk))) || '';
      occ.push({ index: m.index, lineEnd: text.indexOf('\n', m.index), liveId, sec: parseTimeToSeconds(ts), ts });
    }
    if (!occ.length) return text;
    const liveIds = [...new Set(occ.map((o) => o.liveId).filter(Boolean))];
    for (const lid of liveIds) {
      if (!xrhAiPptCache[lid]) await xrhLazyLoadPptManifest(courseName || course?.courseName || '', lid);
    }
    const used = new Set();
    const inserts = [];
    for (const o of occ) {
      const slides = xrhValidPptSlides(o.liveId);
      if (!slides || !slides.length) continue;
      let hit = slides.find((s) => o.sec >= s.startSec && o.sec <= s.endSec);
      if (!hit) {
        const prev = slides.filter((s) => s.startSec <= o.sec);
        hit = prev.length ? prev[prev.length - 1] : slides[0];
      }
      if (!hit || !hit.path) continue;
      const key = o.liveId + ':' + hit.id;
      if (used.has(key)) continue;
      used.add(key);
      const url = 'file:///' + hit.path.replace(/\\/g, '/').replace(/ /g, '%20');
      inserts.push({ lineEnd: o.lineEnd, imgMd: `![PPT 图文对照 · ${hit.timeLabel || o.ts}](${url})` });
    }
    if (!inserts.length) return text;
    inserts.sort((a, b) => b.lineEnd - a.lineEnd);
    let out = text;
    for (const ins of inserts) {
      const pos = ins.lineEnd < 0 ? out.length : ins.lineEnd + 1;
      out = out.slice(0, pos) + '\n' + ins.imgMd + '\n' + out.slice(pos);
    }
    return out;
  }

  function render() {
    const prevTab = render._lastTab;
    const curGridKey = state.activeTab === 'ai_extract'
      ? `extract:${state.aiExtract.courseKey || ''}`
      : state.activeTab === 'ai_summary'
        ? `summary:${state.aiSummary.courseKey || ''}`
        : state.activeTab === 'sub_gen'
          ? `sub_gen:${state.subGen.activeCourseKey || ''}`
          : '';
    const prevGridEl = root.querySelector('.xrh-ai-ses-grid');
    const shouldRestoreGridScroll = Boolean(prevGridEl && curGridKey && render._lastGridKey === curGridKey && prevTab === state.activeTab);
    const savedGridScrollTop = shouldRestoreGridScroll ? prevGridEl.scrollTop : 0;
    const prevPptBody = root.querySelector('.xrh-ph-modal-body');
    const savedPptScrollTop = prevPptBody ? prevPptBody.scrollTop : 0;
    const sameViewKey = prevTab === state.activeTab && render._lastSelectedCourseKey === state.selectedCourseKey;
    const savedWinScrollY = sameViewKey ? (window.scrollY || document.documentElement.scrollTop || 0) : 0;
    const selectedCourse = state.selectedCourseKey ? state.courses.find((c) => c.key === state.selectedCourseKey) || null : null;
    const pct = state.progressTotal ? Math.round((state.progressDone / state.progressTotal) * 100) : 0;

    let mainContent = '';
    if (state.activeTab === 'ai_extract') {
      mainContent = renderAiView('extract');
    } else if (state.activeTab === 'ai_summary') {
      mainContent = renderAiView('summary');
    } else if (state.activeTab === 'ai_history') {
      mainContent = renderAiHistoryPage();
    } else if (state.activeTab === 'ai_history_view') {
      mainContent = renderAiHistoryViewerPage();
    } else if (state.activeTab === 'sub_gen') {
      mainContent = renderSubGenView();
    } else if (state.activeTab === 'ppt_hub') {
      mainContent = renderPptHubView();
    } else if (state.loading && state.courses.length === 0) {
      mainContent = renderSkeletonGrid();
    } else if (!state.params && state.courses.length === 0) {
      mainContent = `<div class="xrh-loading-box"><div class="xrh-spinner"></div><p class="xrh-progress-text">正在初始化课程数据…</p></div>`;
    } else if (selectedCourse) {
      mainContent = renderCourseDetail(selectedCourse);
    } else {
      mainContent = renderCourseGrid();
    }

    const aiScrollOn = state.activeTab === 'ai_extract' || state.activeTab === 'ai_summary' || state.activeTab === 'ai_history_view';
    document.documentElement.classList.toggle('xrh-ai-scroll-on', aiScrollOn);
    document.body.classList.toggle('xrh-ai-scroll-on', aiScrollOn);

    const showStats = state.activeTab === 'courses';
    const showToolbar = state.activeTab === 'courses' && !selectedCourse;

    root.innerHTML = `
      <div class="xrh-app-layout">
        ${renderLeftSidebar()}
        <div class="xrh-shell">
          ${renderHeader()}
          ${showStats ? renderStats() : ''}
          ${state.loading && state.courses.length > 0 ? `<div class="xrh-inline-progress"><span class="xrh-progress-text">正在同步第 ${state.progressDone} / ${state.progressTotal} 周 (${pct}%)</span><div class="xrh-progress-bar"><div class="xrh-progress-fill" style="width:${pct}%"></div></div></div>` : ''}
          ${state.error ? `<div class="xrh-alert">${escapeHtml(state.error)}</div>` : ''}
          ${showToolbar ? renderToolbar() : ''}
          <main class="xrh-main${state.mainFadeAnim ? ' xrh-main-fade' : ''}">${mainContent}</main>
        </div>
      </div>`;
    // Filtered ancestors create their own stacking context; keep the preview
    // outside the filtered app layout so it is themed exactly once.
    const pptPreview = root.querySelector('#xrh-ph-pv-backdrop');
    if (pptPreview) root.appendChild(pptPreview);

    bindEvents();
    try { xrhDecoratePptSlides(); } catch {}

    render._lastTab = state.activeTab;
    render._lastGridKey = curGridKey;
    render._lastSelectedCourseKey = state.selectedCourseKey;
    if (shouldRestoreGridScroll && savedGridScrollTop > 0) {
      const nextGridEl = root.querySelector('.xrh-ai-ses-grid');
      if (nextGridEl) nextGridEl.scrollTop = savedGridScrollTop;
    }
    if (savedPptScrollTop > 0) {
      const nextPptBody = root.querySelector('.xrh-ph-modal-body');
      if (nextPptBody) nextPptBody.scrollTop = savedPptScrollTop;
    }
    if (sameViewKey && savedWinScrollY > 0) {
      window.scrollTo(0, savedWinScrollY);
    }
  }

  function openRefreshConfirmModal() {
    document.getElementById('xrh-confirm-modal')?.remove();
    const m = document.createElement('div');
    m.id = 'xrh-confirm-modal';
    m.className = 'xrh-confirm-backdrop';
    m.innerHTML = `
      <div class="xrh-confirm-dialog">
        <h3 class="xrh-confirm-title">确认刷新全部周次？</h3>
        <p class="xrh-confirm-desc">将重新扫描当前学期的所有周次课程并更新本地缓存。</p>
        <div class="xrh-confirm-actions">
          <button type="button" id="xrh-confirm-cancel" class="xrh-btn xrh-btn-secondary">取消</button>
          <button type="button" id="xrh-confirm-ok" class="xrh-btn xrh-btn-primary">确认刷新</button>
        </div>
      </div>
    `;
    const close = () => m.remove();
    m.addEventListener('click', (e) => { if (e.target === m) close(); });
    m.querySelector('#xrh-confirm-cancel')?.addEventListener('click', close);
    m.querySelector('#xrh-confirm-ok')?.addEventListener('click', () => {
      close();
      if (state.params) loadAllWeeks();
      else postToBridge('REQUEST_PARAMS', null);
    });
    root.appendChild(m);
  }

  // Refresh data immediately after Settings backup restore
  window.addEventListener('xrh-backup-restored', async () => {
    await Promise.all([loadAiHistories(), loadWatchProgress()]);
    render();
  });

  // ==================== Spotlight Onboarding Tour (Driver.js style + In-Memory Demo Course) ====================
  const ONBOARDING_KEY = 'xrh_onboarding_v1_done';
  const DEMO_COURSE_KEY = '__xrh_demo_course__';
  let tourActive = false;
  let tourStepIdx = 0;

  function makeDemoCourse() {
    return {
      key: DEMO_COURSE_KEY,
      courseId: DEMO_COURSE_KEY,
      courseCode: 'DEMO',
      courseName: '示例课程 · 高等数学（模拟）',
      departmentName: '新手引导示例',
      teachClazzName: '示例班级',
      color: '#2563eb',
      rawPeriods: [],
      sessions: [
        {
          week: 1,
          weekDay: 1,
          weekDayLabel: '周一',
          dateStr: '09-07',
          fullDate: '2026-09-07',
          startTs: 1,
          sectionLabel: '第1-2节',
          timeLabel: '08:30 - 10:05',
          place: 'B-101（示例）',
          status: 2,
          primaryId: '__demo_live_1__',
          primaryJie: 1,
          periods: [
            { id: '__demo_live_1__', jie: 1, status: 2, timeStr: '08:30' },
            { id: '__demo_live_2__', jie: 2, status: 2, timeStr: '09:20' },
          ],
        },
      ],
      replayCount: 1,
      liveCount: 0,
      upcomingCount: 0,
      latestReplay: { week: 1, dateStr: '09-07', weekDayLabel: '周一', sectionLabel: '第1-2节' },
      isDemo: true,
    };
  }

  function removeDemoCourse() {
    const before = state.courses.length;
    state.courses = state.courses.filter((c) => c.key !== DEMO_COURSE_KEY);
    return state.courses.length !== before;
  }

  function getTourSteps() {
    return [
      {
        selector: null,
        title: '欢迎使用西电课程回放中心',
        desc: '快速了解核心功能',
      },
      {
        selector: '[data-nav-tab="courses"]',
        title: '课程回放与第三屏幕',
        desc: '查看课程回放，多倍速播放，目录样式优化',
      },
      {
        selector: `[data-play-key="${DEMO_COURSE_KEY}"]`,
        fallbackSelector: '.xrh-course-card',
        title: '示例课程卡片',
        desc: '支持多线程下载视频，下载字幕，查看目录',
      },
      {
        selector: '[data-nav-tab="ai_extract"]',
        title: 'AI 总结与提取',
        desc: '根据字幕内容自动提取考试重点、课程要求，归纳总结课堂上提到的知识点，可导出数据包借助外部AI处理',
      },
      {
        selector: '[data-nav-tab="sub_gen"]',
        title: '字幕生成',
        desc: '缺少字幕的视频可以调用本地工具进行提取',
      },
      {
        selector: '[data-nav-tab="ppt_hub"]',
        title: 'PPT 提取管理系统',
        desc: '抽帧视频提取PPT，AI辅助筛选，也可导出数据包供外部AI处理',
      },
      {
        selector: '#xrh-open-settings',
        fallbackSelector: '.xrh-left-footer',
        title: '设置与图文教程',
        desc: '在「设置」中可独立配置文字/识图模型、查看峰谷计价用量统计、一键备份/恢复数据。想重看本引导或查阅真实界面图文说明，随时打开「设置 → 教程」。',
      },
    ];
  }

  function cleanupTourDom() {
    document.getElementById('xrh-tour-shield')?.remove();
    document.getElementById('xrh-tour-spot')?.remove();
    document.getElementById('xrh-tour-pop')?.remove();
  }

  function endOnboardingTour(markDone = true) {
    tourActive = false;
    cleanupTourDom();
    if (markDone) {
      try { localStorage.setItem(ONBOARDING_KEY, '1'); } catch {}
      getInvoke()?.('set_onboarding_done', { done: true }).catch(() => {});
    }
    if (removeDemoCourse()) render();
    window.removeEventListener('resize', positionTourStep);
    window.removeEventListener('keydown', onTourKeydown);
  }

  function onTourKeydown(e) {
    if (!tourActive) return;
    if (e.key === 'Escape') endOnboardingTour(true);
    else if (e.key === 'ArrowRight') { tourStepIdx = Math.min(getTourSteps().length - 1, tourStepIdx + 1); positionTourStep(); }
    else if (e.key === 'ArrowLeft') { tourStepIdx = Math.max(0, tourStepIdx - 1); positionTourStep(); }
  }

  function positionTourStep() {
    if (!tourActive) return;
    const steps = getTourSteps();
    const step = steps[tourStepIdx];
    if (!step) return;

    let shield = document.getElementById('xrh-tour-shield');
    if (!shield) {
      shield = document.createElement('div');
      shield.id = 'xrh-tour-shield';
      shield.className = 'xrh-tour-click-shield';
      document.body.appendChild(shield);
    }
    let spot = document.getElementById('xrh-tour-spot');
    if (!spot) {
      spot = document.createElement('div');
      spot.id = 'xrh-tour-spot';
      spot.className = 'xrh-tour-spotlight';
      document.body.appendChild(spot);
    }
    let pop = document.getElementById('xrh-tour-pop');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'xrh-tour-pop';
      pop.className = 'xrh-tour-popover';
      document.body.appendChild(pop);
    }

    const target = step.selector
      ? (document.querySelector(step.selector) || (step.fallbackSelector ? document.querySelector(step.fallbackSelector) : null))
      : null;

    const isFirst = tourStepIdx === 0;
    const isLast = tourStepIdx === steps.length - 1;
    pop.innerHTML = `
      <div class="xrh-tour-step-badge">${isFirst ? '新手引导' : `步骤 ${tourStepIdx} / ${steps.length - 1}`}</div>
      <h4 class="xrh-tour-title">${escapeHtml(step.title)}</h4>
      <p class="xrh-tour-desc">${escapeHtml(step.desc)}</p>
      <div class="xrh-tour-footer">
        <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-tour-skip">跳过</button>
        <div style="display:flex;gap:6px;">
          ${!isFirst ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-tour-prev">上一步</button>` : ''}
          <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" id="xrh-tour-next">${isLast ? '完成' : isFirst ? '开始 30 秒引导' : '下一步'}</button>
        </div>
      </div>
    `;
    pop.querySelector('#xrh-tour-skip')?.addEventListener('click', () => endOnboardingTour(true));
    pop.querySelector('#xrh-tour-prev')?.addEventListener('click', () => { tourStepIdx = Math.max(0, tourStepIdx - 1); positionTourStep(); });
    pop.querySelector('#xrh-tour-next')?.addEventListener('click', () => {
      if (isLast) {
        endOnboardingTour(true);
      } else {
        tourStepIdx++;
        positionTourStep();
      }
    });

    if (target) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = target.getBoundingClientRect();
      const pad = 6;
      spot.style.display = 'block';
      spot.style.top = `${Math.max(4, r.top - pad)}px`;
      spot.style.left = `${Math.max(4, r.left - pad)}px`;
      spot.style.width = `${r.width + pad * 2}px`;
      spot.style.height = `${r.height + pad * 2}px`;

      const popW = 360;
      const popH = pop.offsetHeight || 190;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = r.right + 16;
      let top = r.top;
      if (left + popW > vw - 16) left = Math.max(16, r.left);
      if (r.right < vw * 0.45 && r.right + 16 + popW <= vw - 16) {
        top = Math.min(vh - popH - 16, Math.max(16, r.top));
      } else {
        top = r.bottom + 16;
        if (top + popH > vh - 16) top = Math.max(16, r.top - popH - 16);
      }
      pop.style.transform = 'none';
      pop.style.left = `${Math.max(16, Math.min(vw - popW - 16, left))}px`;
      pop.style.top = `${Math.max(16, Math.min(vh - popH - 16, top))}px`;
    } else {
      spot.style.display = 'block';
      spot.style.top = '50%';
      spot.style.left = '50%';
      spot.style.width = '0px';
      spot.style.height = '0px';
      pop.style.left = '50%';
      pop.style.top = '50%';
      pop.style.transform = 'translate(-50%, -50%)';
    }
  }

  function startOnboardingTour() {
    state.activeTab = 'courses';
    state.selectedCourseKey = null;
    if (!state.courses.some((c) => c.key === DEMO_COURSE_KEY)) {
      state.courses.unshift(makeDemoCourse());
    }
    tourActive = true;
    tourStepIdx = 0;
    try {
      render();
    } catch (err) {
      getInvoke()?.('append_log', { level: 'ERROR', source: 'onboarding', context: 'render', message: String(err) }).catch(() => {});
    }
    window.addEventListener('resize', positionTourStep);
    window.addEventListener('keydown', onTourKeydown);
    positionTourStep();
    setTimeout(positionTourStep, 120);
    getInvoke()?.('append_log', { level: 'INFO', source: 'onboarding', context: 'start', message: '新手引导已启动' }).catch(() => {});
  }

  window.__xrhStartOnboarding = startOnboardingTour;
  window.addEventListener('xrh-start-onboarding', startOnboardingTour);

  // Guard demo course buttons so clicking them never triggers real API calls
  root.addEventListener('click', (e) => {
    const demoBtn = e.target.closest(`[data-play-key="${DEMO_COURSE_KEY}"], [data-dir-key="${DEMO_COURSE_KEY}"], [data-export-key="${DEMO_COURSE_KEY}"], [data-dl-video-key="${DEMO_COURSE_KEY}"], [data-dl-audio-key="${DEMO_COURSE_KEY}"]`);
    if (demoBtn) {
      e.preventDefault();
      e.stopPropagation();
      showToast('这是新手引导示例课程，退出引导后即可操作真实课程', 'info');
    }
  }, true);

  // Persistent delegated navigation handler so sidebar/tab clicks never get lost during re-renders
  root.addEventListener('click', (e) => {
    const navBtn = e.target.closest('[data-nav-tab]');
    if (!navBtn || !root.contains(navBtn)) return;
    const nextTab = navBtn.dataset.navTab;
    if (!nextTab) return;
    e.preventDefault();
    if (nextTab === 'ai_extract' && state.aiExtract.viewingHistory) state.aiExtract.viewingHistory = false;
    if (nextTab === 'ai_summary' && state.aiSummary.viewingHistory) state.aiSummary.viewingHistory = false;
    state.activeTab = nextTab;
    state.selectedCourseKey = null;
    state.semesterDropdownOpen = false;
    try {
      render();
    } catch (err) {
      showToast(`切换页面异常：${err}`, 'error');
    }
    if (state.activeTab === 'ai_history') {
      loadAiHistories().then(() => {
        if (state.activeTab === 'ai_history') render();
      });
    }
    if (state.activeTab === 'ppt_hub') {
      syncBgPptStatusOnMount();
      loadPptHistoryList().then(() => { if (state.activeTab === 'ppt_hub') render(); });
    }
    if (state.activeTab === 'sub_gen' && !state.subGen.scanning) {
      syncBgSubStatusOnMount();
      refreshCachedSubtitlesList().then(() => { if (state.activeTab === 'sub_gen') render(); });
      scanAllSubtitles(false);
    }
  });

  function xrhOpenHistoryNote(kind, item, returnTab = '') {
    state.histViewer = {...item, kind, returnTab, liveIds: (item.liveIds || []).map(String)};
    state.activeTab = 'ai_history_view';
    render();
  }
  function xrhJumpFromNote(tab) {
    const hv = state.histViewer;
    if (!hv || !['ai_extract', 'ai_summary'].includes(tab)) return;
    const mod = tab === 'ai_summary' ? state.aiSummary : state.aiExtract;
    // Preserve an in-flight or previously selected generation task when returning to it.
    if (!mod.running && tab !== hv.returnTab) {
      const c = state.courses.find(x => x.courseName === hv.courseName);
      if (c) {
        mod.courseKey = c.key;
        const ids = new Set((hv.liveIds || []).map(String));
        mod.selectedIds = (c.sessions || []).filter(x => ids.has(String(x.primaryId)) || (x.periods || []).some(p => ids.has(String(p.id)))).map(x => String(x.primaryId));
        mod.resultMd = ''; mod.reasoningMd = ''; mod.activeHistoryId = null;
        mod.queue = []; mod.focusedTaskId = null; mod.error = ''; mod.previewHidden = false;
      }
    }
    state.activeTab = tab;
    state.histViewer = null;
    render();
  }

  function bindEvents() {
    // Nav tabs are handled via persistent delegated listener on `root` above.

    // PPT Hub bindings
    root.querySelectorAll('[data-ppt-subtab]').forEach((b) => {
      b.addEventListener('click', () => {
        state.pptHub.subTab = b.dataset.pptSubtab || 'extract';
        if (state.pptHub.subTab === 'history') loadPptHistoryList().then(() => render());
        else render();
      });
    });
    root.querySelectorAll('[data-open-ppt-key]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        state.pptHub.courseKey = b.dataset.openPptKey;
        state.pptHub.selectedIds = [];
        state.pptHub.subTab = 'extract';
        state.activeTab = 'ppt_hub';
        state.selectedCourseKey = null;
        syncBgPptStatusOnMount();
        loadPptHistoryList().then(() => render());
        render();
      });
    });
    root.querySelector('#xrh-ph-course')?.addEventListener('change', (e) => {
      state.pptHub.courseKey = e.target.value;
      state.pptHub.selectedIds = [];
      render();
    });
    root.querySelector('#xrh-ph-all')?.addEventListener('click', () => {
      const c = state.courses.find((x) => x.key === state.pptHub.courseKey);
      if (!c) return;
      state.pptHub.selectedIds = c.sessions.filter((s) => s.status === 2 && s.primaryId).map((s) => String(s.primaryId));
      render();
    });
    root.querySelector('#xrh-ph-none')?.addEventListener('click', () => {
      state.pptHub.selectedIds = [];
      render();
    });
    root.querySelectorAll('[data-ph-ses]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const v = cb.value;
        if (cb.checked) {
          if (!state.pptHub.selectedIds.includes(v)) state.pptHub.selectedIds.push(v);
        } else {
          state.pptHub.selectedIds = state.pptHub.selectedIds.filter((x) => x !== v);
        }
        render();
      });
    });
    root.querySelector('#xrh-ph-keep-brief')?.addEventListener('change', (e) => {
      state.pptHub.keepBrief = Boolean(e.target.checked);
    });
    root.querySelector('#xrh-ph-stream')?.addEventListener('change', (e) => {
      state.pptHub.streamIdx = Number(e.target.value) || 0;
      render();
    });
    root.querySelector('#xrh-ph-load-screen')?.addEventListener('click', async () => {
      const ph = state.pptHub;
      const lid = ph.selectedIds[0];
      if (!lid) return;
      ph.screenPreviewLoading = true;
      ph.screenPreviewError = '';
      render();
      try {
        const resp = await getInvoke()?.('fetch_mp4_urls', { liveId: String(lid) });
        const urls = Array.isArray(resp?.urls) ? resp.urls : [];
        if (urls.length === 0) ph.screenPreviewError = '未获取到该课次视频流地址';
        ph.screenUrls = urls;
      } catch (err) {
        ph.screenPreviewError = `获取预览失败：${err}`;
      } finally {
        ph.screenPreviewLoading = false;
        render();
      }
    });
    root.querySelector('#xrh-ph-close-screen')?.addEventListener('click', () => {
      state.pptHub.screenUrls = [];
      state.pptHub.screenPreviewError = '';
      render();
    });
    root.querySelectorAll('[data-ph-pick-stream]').forEach((card) => {
      card.addEventListener('click', () => {
        state.pptHub.streamIdx = Number(card.dataset.phPickStream) || 0;
        render();
      });
    });
    root.querySelector('#xrh-ph-pv-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'xrh-ph-pv-backdrop') {
        state.pptHub.preview = null;
        render();
      }
    });
    root.querySelector('#xrh-ph-start')?.addEventListener('click', startPptHubBatch);
    root.querySelector('#xrh-ph-cancel')?.addEventListener('click', () => {
      getInvoke()?.('cancel_bg_ppt_batch').catch(() => {});
      showToast('已请求取消 PPT 提取队列', 'info');
    });
    root.querySelectorAll('[data-ph-q-open]').forEach((b) => {
      b.addEventListener('click', () => {
        const it = state.pptHub.items.find((x) => x.liveId === b.dataset.phQOpen);
        if (it?.manifestPath) openPptManifestPreview(it.manifestPath, { courseName: state.courses.find((c) => c.key === state.pptHub.courseKey)?.courseName || '', label: it.label, liveId: it.liveId });
      });
    });
    root.querySelectorAll('[data-ph-q-retry]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          const st = await getInvoke()?.('retry_bg_ppt_item', { liveId: b.dataset.phQRetry });
          if (st) { state.pptHub.running = Boolean(st.running); state.pptHub.items = st.items || []; }
          showToast('已启动原地重试', 'info');
          render();
        } catch (err) {
          showToast(`重试失败：${err}`, 'error');
        }
      });
    });
    root.querySelectorAll('[data-ph-hist-open]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const h = state.pptHub.history.find((x) => x.id === b.dataset.phHistOpen);
        if (h?.manifestPath) openPptManifestPreview(h.manifestPath, h);
      });
    });
    root.querySelectorAll('[data-ph-hist-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.phHistDel;
        const h = state.pptHub.history.find((x) => x.id === id);
        const desc = h ? `${h.courseName} · ${h.label}` : '该条 PPT 提取记录';
        showConfirmDeleteHistDialog(desc, async () => {
          if (h) { xrhForgetSharedPpt(h); for (const nativeId of h.nativeIds || []) await getInvoke()?.('delete_ppt_history',{id:nativeId,accountKey:state.accountKey}).catch(()=>{}); }
          await loadPptHistoryList();
          showToast('已删除 PPT 记录', 'success');
          render();
        });
      });
    });
    root.querySelector('#xrh-ph-hist-refresh')?.addEventListener('click', async () => {
      await loadPptHistoryList();
      showToast('PPT 历史记录已刷新', 'success');
      render();
    });
    root.querySelectorAll('[data-ph-zoom-idx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPptSlideLightbox(Number(btn.dataset.phZoomIdx) || 0);
      });
    });
    root.querySelectorAll('[data-ph-slide]').forEach((tile) => {
      tile.addEventListener('click', (e) => {
        if (e.target.closest('[data-ph-zoom-idx]')) return;
        const sid = tile.dataset.phSlide;
        const set = new Set(state.pptHub.previewSelectedIds || []);
        const isNowSel = !set.has(sid);
        if (isNowSel) {
          set.add(sid);
          delete state.pptHub.aiExcludedMap[sid];
        } else {
          set.delete(sid);
        }
        state.pptHub.previewSelectedIds = [...set];
        persistPptHubAiFilter();
        // Update card DOM in-place so scroll position never jumps back to top
        tile.classList.toggle('is-selected', isNowSel);
        tile.classList.toggle('is-excluded', !isNowSel);
        if (isNowSel) {
          tile.classList.remove('is-ai-excluded');
          tile.querySelector('.xrh-ph-ai-tag')?.remove();
        }
        const chk = tile.querySelector('.xrh-ph-check');
        if (chk) chk.innerHTML = isNowSel ? '&#10003;' : '';
        const total = (state.pptHub.preview?.slides || []).length;
        const cntEl = root.querySelector('#xrh-ph-sel-count');
        if (cntEl) cntEl.textContent = `已选 ${set.size} / ${total} 页`;
        const pdfBtn = root.querySelector('#xrh-ph-export-pdf');
        if (pdfBtn) pdfBtn.disabled = set.size === 0;
      });
    });
    root.querySelector('#xrh-ph-sel-all')?.addEventListener('click', () => {
      state.pptHub.previewSelectedIds = (state.pptHub.preview?.slides || []).map((s) => s.id);
      state.pptHub.aiExcludedMap = {};
      persistPptHubAiFilter();
      render();
    });
    root.querySelector('#xrh-ph-sel-none')?.addEventListener('click', () => {
      state.pptHub.previewSelectedIds = [];
      render();
    });
    root.querySelector('#xrh-ph-close-pv')?.addEventListener('click', () => {
      state.pptHub.preview = null;
      render();
    });
    root.querySelector('#xrh-ph-ai-filter')?.addEventListener('click', runPptHubAiFilter);
    root.querySelector('#xrh-ph-ext-export')?.addEventListener('click', async () => {
      const pv = state.pptHub.preview;
      if (!pv) return;
      const slidePaths = pv.slides.map((s) => s.path || s.filePath || '').filter(Boolean);
      try {
        const res = await getInvoke()?.('export_ppt_filter_pack', {
          suggestedName: `${sanitizeFilename(pv.courseName)}-${sanitizeFilename(pv.label)}-PPT筛选包.zip`,
          courseName: pv.courseName,
          slidePaths,
        });
        if (res?.ok) showToast(res.message || '已导出外部 AI 筛选包', 'success');
      } catch (err) {
        showToast(`导出失败：${err}`, 'error');
      }
    });
    root.querySelector('#xrh-ph-ext-import')?.addEventListener('click', async () => {
      const pv = state.pptHub.preview;
      if (!pv) return;
      try {
        const data = await getInvoke()?.('pick_and_read_ppt_filter_result');
        if (!data) return;
        const excl = Array.isArray(data.exclude) ? data.exclude : [];
        const selSet = new Set(state.pptHub.previewSelectedIds);
        excl.forEach((n) => {
          const s = pv.slides[Number(n)];
          if (!s) return;
          state.pptHub.aiExcludedMap[s.id] = String(data.reasons?.[String(Number(n))] || '外部 AI 判定废页');
          selSet.delete(s.id);
        });
        state.pptHub.previewSelectedIds = [...selSet];
        persistPptHubAiFilter();
        showToast(`已导入外部 AI 筛选结果：标灰 ${excl.length} 张`, 'success');
        render();
      } catch (err) {
        showToast(`导入失败：${err}`, 'error');
      }
    });
    root.querySelector('#xrh-ph-export-pdf')?.addEventListener('click', async () => {
      const pv = state.pptHub.preview;
      if (!pv || !state.pptHub.previewSelectedIds.length) return;
      try {
        const resp = await getInvoke()?.('export_ppt_from_selection', {
          courseName: pv.courseName,
          manifestPath: pv.manifestPath,
          selectedIds: state.pptHub.previewSelectedIds,
          outputName: sanitizeFilename(`${pv.courseName}-${pv.label}`),
          customPick: false,
          vttContent: null,
        });
        if (resp?.ok) { if (resp.pdfPath) xrhSharedPptPut({courseName:pv.courseName,liveId:pv.liveId,label:pv.label,manifestPath:pv.manifestPath,pdfPath:resp.pdfPath,dir:resp.outDir || ''}); showToast(`已导出 PDF 至：${resp.pdfPath || resp.dir || '默认位置'}`, 'success'); }
        else showToast(resp?.error || '导出失败', 'error');
      } catch (err) {
        showToast(`导出失败：${err}`, 'error');
      }
    });
    root.querySelectorAll('[data-auto-ppt-dir]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await getInvoke()?.('open_folder', {path:btn.dataset.autoPptDir}); }
      catch (err) { showToast(`打开目录失败：${err}`, 'error'); }
    }));

    // Subtitle generation view bindings
    root.querySelector('#xrh-sg-open-cfg')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('xrh-open-settings', { detail: { tab: 'subtitle' } }));
    });
    root.querySelector('#xrh-sg-rescan')?.addEventListener('click', () => scanAllSubtitles(true));
    root.querySelector('#xrh-sg-gen-btn')?.addEventListener('click', () => runGenerateSelectedSubtitles());
    root.querySelector('#xrh-sg-cancel-btn')?.addEventListener('click', () => {
      state.subGen.cancelled = true;
      getInvoke()?.('cancel_subtitle_gen').catch(() => {});
    });
    const retrySubtitleItems = async (itemsToRetry) => {
      const sg = state.subGen;
      const invoke = getInvoke();
      if (!invoke || sg.generating || !itemsToRetry.length) return;
      await ensureSubProgressListener();
      await syncBgSubStatusOnMount();
      const retryIds = new Set(itemsToRetry.map((x) => String(x.liveId)));
      sg.generating = true;
      sg.cancelled = false;
      sg.genDone = 0;
      sg.genTotal = itemsToRetry.length;
      sg.genPct = 0;
      sg.genMsg = '正在重试失败小节…';
      sg.errors = (sg.errors || []).filter((e) => !retryIds.has(String(e.liveId)));
      sg.error = '';
      render();
      try {
        const st = await invoke('start_bg_subtitle_batch', {
          items: itemsToRetry.map((it) => ({ liveId: String(it.liveId), label: it.label || labelForLiveId(it.liveId), videoUrl: null })),
          semesterId: state.currentSemesterId || 'default',
          accountKey: state.accountKey,
        });
        applyBgSubStatus(st, false);
        showToast(`已启动原地重试（共 ${itemsToRetry.length} 个小节）`, 'info');
      } catch (err) {
        sg.generating = false;
        showToast(`重试启动失败：${err}`, 'error');
        render();
      }
    };
    root.querySelector('#xrh-sg-err-close')?.addEventListener('click', () => {
      state.subGen.errors = [];
      render();
    });
    root.querySelector('#xrh-sg-retry-all')?.addEventListener('click', () => {
      const list = (state.subGen.errors || []).filter((e) => e.liveId);
      retrySubtitleItems(list);
    });
    root.querySelectorAll('[data-sg-retry-one]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lid = btn.dataset.sgRetryOne;
        const found = (state.subGen.errors || []).find((e) => String(e.liveId) === String(lid));
        retrySubtitleItems([{ liveId: lid, label: found?.label || labelForLiveId(lid) }]);
      });
    });
    root.querySelectorAll('[data-sg-subtab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const t = btn.dataset.sgSubtab;
        state.subGen.subTab = t;
        if (t === 'cached') await refreshCachedSubtitlesList();
        render();
      });
    });
    root.querySelector('#xrh-sg-refresh-cached')?.addEventListener('click', async () => {
      await refreshCachedSubtitlesList();
      render();
    });
    root.querySelector('#xrh-sg-export-pack')?.addEventListener('click', () => exportSubtitleSharePack());
    root.querySelector('#xrh-sg-import-pack')?.addEventListener('click', () => importSubtitleSharePack());
    root.querySelectorAll('[data-sg-cached-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const liveId = btn.dataset.sgCachedSave;
        const invoke = getInvoke();
        if (!invoke) return;
        try {
          const resp = await invoke('fetch_subtitle_for_live', { liveId, workDetailId: null });
          if (!resp?.vtt) { showToast('未能读取该字幕内容', 'error'); return; }
          const fname = `${sanitizeFilename(labelForLiveId(liveId))}.vtt`;
          const res = await xrhSaveTextUnique({ filename: fname, content: resp.vtt, customPick: true });
          if (res?.ok) showToast(res.message || `已保存：${fname}`, 'success');
        } catch (err) {
          showToast(`导出失败：${err}`, 'error');
        }
      });
    });
    root.querySelectorAll('[data-sg-cached-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const liveId = btn.dataset.sgCachedDel;
        showConfirmDeleteHistDialog(`${labelForLiveId(liveId)} 的本地字幕`, async () => {
          try {
            await getInvoke()?.('delete_cached_subtitle', { liveId });
            state.subGen.statusMap[liveId] = false;
            saveSubScanCache();
            await refreshCachedSubtitlesList();
            showToast('已删除本地字幕缓存', 'success');
            render();
          } catch (err) {
            showToast(`删除失败：${err}`, 'error');
          }
        });
      });
    });
    root.querySelector('#xrh-sg-select-all')?.addEventListener('click', () => {
      const ids = [];
      state.courses.forEach((c) => {
        c.sessions.forEach((s) => {
          const id = String(s.primaryId || '');
          if (s.status === 2 && id && sessionMissingPeriods(s, state.subGen.statusMap).length > 0) ids.push(id);
        });
      });
      state.subGen.selectedIds = ids;
      render();
    });
    root.querySelector('#xrh-sg-clear-sel')?.addEventListener('click', () => {
      state.subGen.selectedIds = [];
      render();
    });
    root.querySelectorAll('[data-sg-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.sgExpand;
        const set = new Set(state.subGen.expandedKeys);
        if (set.has(k)) set.delete(k); else set.add(k);
        state.subGen.expandedKeys = Array.from(set);
        render();
      });
    });
    root.querySelectorAll('[data-sg-course]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cKey = cb.dataset.sgCourse;
        const course = state.courses.find((c) => c.key === cKey);
        if (!course) return;
        const missIds = course.sessions
          .filter((s) => s.status === 2 && s.primaryId && sessionMissingPeriods(s, state.subGen.statusMap).length > 0)
          .map((s) => String(s.primaryId));
        const set = new Set(state.subGen.selectedIds);
        missIds.forEach((id) => { if (cb.checked) set.add(id); else set.delete(id); });
        state.subGen.selectedIds = Array.from(set);
        render();
      });
    });
    root.querySelectorAll('[data-sg-id]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.sgId;
        const set = new Set(state.subGen.selectedIds);
        if (cb.checked) set.add(id); else set.delete(id);
        state.subGen.selectedIds = Array.from(set);
        render();
      });
    });

    root.querySelector('#xrh-open-settings')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('xrh-open-settings', { detail: { tab: 'storage' } }));
    });
    root.querySelector('#xrh-switch-acct-btn')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('xrh-open-settings', { detail: { tab: 'accounts' } }));
    });
    root.querySelector('#xrh-refresh-btn')?.addEventListener('click', () => {
      openRefreshConfirmModal();
    });

    // Custom semester dropdown
    root.querySelector('#xrh-dd-trigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      state.semesterDropdownOpen = !state.semesterDropdownOpen;
      render();
    });
    root.querySelectorAll('[data-sem-val]').forEach((item) => {
      item.addEventListener('click', () => {
        switchSemester(item.dataset.semVal);
      });
    });

    // Search & filter (only match home status filter buttons, never AI nav tabs!)
    root.querySelectorAll('.xrh-filter-btn[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statusFilter = btn.dataset.filter;
        render();
      });
    });
    const searchInput = root.querySelector('#xrh-search');
    if (searchInput) {
      let composing = false;
      const applyCourseSearch = (val, pos) => {
        state.searchQuery = val;
        render();
        const next = root.querySelector('#xrh-search');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch {}
        }
      };
      searchInput.addEventListener('compositionstart', () => { composing = true; });
      searchInput.addEventListener('compositionend', (e) => {
        composing = false;
        applyCourseSearch(e.target.value, e.target.selectionStart);
      });
      searchInput.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        applyCourseSearch(e.target.value, e.target.selectionStart);
      });
    }

    // Course detail & cards
    root.querySelector('#xrh-back-btn')?.addEventListener('click', () => { state.selectedCourseKey = null; render(); });
    root.querySelector('#xrh-sort-btn')?.addEventListener('click', () => { state.sortOrder = state.sortOrder === 'desc' ? 'asc' : 'desc'; render(); });
    // Show smooth transition overlay when jumping to replay player (AI runs persistently in Rust, no warning popup needed!)
    const navigateToPlayerWithTransition = (url) => {
      const ov = document.createElement('div');
      ov.className = 'xrh-nav-overlay';
      ov.innerHTML = `<div class="xrh-spinner"></div><span>正在进入播放页…</span>`;
      document.body.appendChild(ov);
      setTimeout(() => { window.location.href = url; }, 60);
    };

    const showConfirmLeaveAiDialog = (onConfirm) => {
      document.getElementById('xrh-ai-leave-confirm')?.remove();
      const back = document.createElement('div');
      back.id = 'xrh-ai-leave-confirm';
      back.className = 'xrh-alert-backdrop';
      back.innerHTML = `
        <div class="xrh-alert-dialog" role="alertdialog" aria-modal="true">
          <h3 class="xrh-alert-title">后台 AI 任务仍在运行</h3>
          <p class="xrh-alert-desc">跳转播放页会中断当前正在进行的 AI 总结/提取任务，确定要离开吗？</p>
          <div class="xrh-alert-actions">
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-leave-cancel">留在当前页</button>
            <button type="button" class="xrh-btn xrh-btn-sm" id="xrh-leave-ok" style="background:#dc2626;color:#fff;border-color:#dc2626;">仍要跳转</button>
          </div>
        </div>`;
      back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
      back.querySelector('#xrh-leave-cancel')?.addEventListener('click', () => back.remove());
      back.querySelector('#xrh-leave-ok')?.addEventListener('click', () => { back.remove(); onConfirm(); });
      document.body.appendChild(back);
    };

    root.querySelectorAll('.xrh-resume-play').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const liveId = btn.dataset.resumeLive;
        const sec = Number(btn.dataset.resumeSec) || 0;
        const hash = sec > 0 ? `#xrh_t=${sec}` : '';
        navigateToPlayerWithTransition(`http://newes.chaoxing.com/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId=${encodeURIComponent(liveId)}${hash}`);
      });
    });
    root.querySelectorAll('.xrh-quick-play').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        postToBridge('PLAY_COURSE', { id: Number(btn.dataset.id), status: Number(btn.dataset.status), jie: Number(btn.dataset.jie) });
      });
    });
    root.querySelectorAll('.xrh-export-course').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const c = state.courses.find((x) => x.key === btn.dataset.exportKey);
        if (c) openHomeDownloadSubtitleModal(c);
      });
    });
    root.querySelectorAll('[data-dl-video-key]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const c = state.courses.find((x) => x.key === btn.dataset.dlVideoKey);
        if (c) openHomeVideoDownloadModal(c);
      });
    });
    root.querySelectorAll('.xrh-dl-audio-course').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const c = state.courses.find((x) => x.key === btn.dataset.dlAudioKey);
        if (c) openHomeAudioExportModal(c);
      });
    });
    root.querySelectorAll('.xrh-open-detail').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.selectedCourseKey = btn.dataset.courseKey;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
    root.querySelectorAll('.xrh-course-card').forEach((card) => {
      card.addEventListener('click', () => {
        if (!card.dataset.courseKey) return;
        state.selectedCourseKey = card.dataset.courseKey;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
    root.querySelectorAll('[data-play-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!btn.disabled) postToBridge('PLAY_COURSE', { id: Number(btn.dataset.playId), status: Number(btn.dataset.playStatus), jie: Number(btn.dataset.playJie) });
      });
    });

    // AI module bindings (extract + summary)
    for (const kind of ['extract', 'summary']) {
      const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
      root.querySelector(`#xrh-ai-course-${kind}`)?.addEventListener('change', (e) => {
        mod.courseKey = e.target.value;
        mod.selectedIds = [];
        render();
      });
      root.querySelector(`[data-ai-sel-all="${kind}"]`)?.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === mod.courseKey);
        if (c) mod.selectedIds = c.sessions.filter((s) => (s.status === 2 || s.status === 1) && s.primaryId).map((s) => String(s.primaryId));
        render();
      });
      root.querySelector(`[data-ai-sel-none="${kind}"]`)?.addEventListener('click', () => {
        mod.selectedIds = [];
        render();
      });
      root.querySelectorAll(`[data-ai-ses="${kind}"]`).forEach((cb) => {
        cb.addEventListener('change', () => {
          const val = cb.value;
          if (cb.checked) {
            if (!mod.selectedIds.includes(val)) mod.selectedIds.push(val);
          } else {
            mod.selectedIds = mod.selectedIds.filter((x) => x !== val);
          }
          render();
        });
      });
      root.querySelectorAll(`[data-ai-ses-preview^="${kind}:"]`).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const val = btn.dataset.aiSesPreview.slice(kind.length + 1);
          const curCourse = state.courses.find((c) => c.key === mod.courseKey);
          if (!curCourse) return;
          const hit = (mod.history || []).find(
            (h) => h.courseName === curCourse.courseName && Array.isArray(h.liveIds) && h.liveIds.some((lid) => String(lid) === String(val))
          );
          if (!hit || !hit.content) {
            showToast('未找到该课次的生成记录', 'info');
            return;
          }
          xrhOpenHistoryNote(kind, hit, `ai_${kind}`);
        });
      });
      root.querySelector(`#xrh-ai-run-${kind}`)?.addEventListener('click', () => {
        if (kind === 'extract') runAiExtractTask();
        else runAiSummaryTask();
      });
      root.querySelector(`#xrh-ai-cancel-${kind}`)?.addEventListener('click', () => {
        mod.cancelled = true;
        mod.preparing = false;
        getInvoke()?.('cancel_bg_ai_batch', { kind }).catch(() => {});
        mod.running = false;
        mod.progressText = '';
        for (const t of mod.queue || []) {
          if (t.status === 'pending' || t.status === 'running') t.status = 'cancelled';
        }
        render();
      });
      root.querySelectorAll(`[data-ai-task-chip^="${kind}:"]`).forEach((chip) => {
        chip.addEventListener('click', () => {
          const id = chip.dataset.aiTaskChip.slice(kind.length + 1);
          const task = (mod.queue || []).find((t) => t.id === id);
          if (!task) return;
          syncFocusedTaskToMod(kind, mod, task);
          render();
        });
      });
      root.querySelector(`#xrh-ai-export-${kind}`)?.addEventListener('click', async () => {
        const c = state.courses.find((x) => x.key === mod.courseKey);
        const tag = xrhAiLessonTag(mod, c);
        const pairedEl = kind === 'extract' ? root.querySelector('.xrh-ai-result .xrh-ai-ppt-fig') && root.querySelector('.xrh-ai-result') : null;
        if (pairedEl) { await window.__xrhExportPairedPdf(c?.courseName || '', tag, pairedEl, false); return; }
        const name = `${sanitizeFilename(c?.courseName || '课程')}${tag ? '_' + sanitizeFilename(tag) : ''}_${kind === 'extract' ? 'AI要点提取' : '字幕归纳总结'}.md`;
        const md = kind === 'extract' ? await xrhEnrichMdWithPpt(mod.resultMd, c, c?.courseName || '', xrhResultPptEnabled(mod)) : mod.resultMd;
        downloadMarkdown(name, md);
      });
      root.querySelector(`#xrh-ai-export-as-${kind}`)?.addEventListener('click', async () => {
        const c = state.courses.find((x) => x.key === mod.courseKey);
        const tag = xrhAiLessonTag(mod, c);
        const pairedEl = kind === 'extract' ? root.querySelector('.xrh-ai-result .xrh-ai-ppt-fig') && root.querySelector('.xrh-ai-result') : null;
        const account = state.accountKey;
        const matches = (mod.history || []).filter((h) => h.content === mod.resultMd && (!c || h.courseName === c.courseName));
        const item = (mod.viewingHistory && mod.activeHistoryId ? (mod.history || []).find((h) => h.id === mod.activeHistoryId) : null) || (matches.length === 1 ? matches[0] : null);
        if (pairedEl) { const res=await window.__xrhExportPairedPdf(c?.courseName || '',tag,pairedEl,true,item?.xrhCustomTitle?item.title:undefined); if(item && res?.ok){await xrhApplySavedHistoryName(kind,item.id,res,account);render();}return; }
        const name = xrhHistoryExportFilename(item, `${sanitizeFilename(c?.courseName || '课程')}${tag ? '_' + sanitizeFilename(tag) : ''}_${kind === 'extract' ? 'AI要点提取' : '字幕归纳总结'}.md`);
        const invoke = getInvoke();
        if (invoke) {
          const md = kind === 'extract' ? await xrhEnrichMdWithPpt(mod.resultMd, c, c?.courseName || '', xrhResultPptEnabled(mod)) : mod.resultMd;
          xrhSaveTextUnique({ filename: name, content: md, customPick: true })
            .then(async (res) => { if (res?.ok) { if (item) await xrhApplySavedHistoryName(kind, item.id, res, account); showToast(res.message || '已保存', 'success'); render(); } })
            .catch(() => {});
        }
      });
      root.querySelector(`#xrh-ai-open-cfg-${kind}`)?.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('xrh-open-settings', { detail: { tab: 'ai' } }));
      });
    }

    // Reasoning card smooth toggle
    root.querySelectorAll('[data-toggle-reason]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.toggleReason;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        m.reasoningOpen = !m.reasoningOpen;
        const wrap = root.querySelector(`#xrh-ai-reason-wrap-${k}`);
        const body = root.querySelector(`#xrh-ai-reason-body-${k}`);
        if (wrap) wrap.classList.toggle('is-open', m.reasoningOpen);
        if (body) body.hidden = !m.reasoningOpen;
      });
    });

    // Dedicated AI History Manager page bindings
    // AI history management card-grid / detail actions
    root.querySelectorAll('[data-hm-open]').forEach((card) => {
      card.addEventListener('click', () => {
        state.histSelectedCourseKey = card.dataset.hmOpen;
        state.histSelectedIds = [];
        state.histBulkMode = false;
        render();
      });
    });
    root.querySelectorAll('[data-hm-refresh="1"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await loadAiHistories();
          showToast('历史记录已刷新', 'success');
        } finally {
          render();
        }
      });
    });
    root.querySelectorAll('[data-hm-back]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histSelectedCourseKey = null;
        state.histSelectedIds = [];
        state.histBulkMode = false;
        render();
      });
    });
    root.querySelectorAll('[data-hm-bulk-enter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histBulkMode = true;
        state.histSelectedIds = [];
        render();
      });
    });
    root.querySelectorAll('[data-hm-bulk-exit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histBulkMode = false;
        state.histSelectedIds = [];
        render();
      });
    });
    root.querySelectorAll('[data-hm-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.hmExpand;
        const set = new Set(state.histExpandedKeys || []);
        if (set.has(k)) set.delete(k); else set.add(k);
        state.histExpandedKeys = Array.from(set);
        render();
      });
    });
    root.querySelectorAll('[data-hm-setdir]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cname = btn.dataset.hmSetdir;
        const invoke = getInvoke();
        if (!invoke) return;
        const picked = await invoke('pick_default_save_dir').catch(() => null);
        if (picked) {
          await invoke('set_course_ppt_dir', { courseName: cname, dir: picked }).catch(() => {});
          state.courseSaveDirs = { ...(state.courseSaveDirs || {}), [cname]: picked };
          showToast(`已更新《${cname}》默认保存路径`, 'success');
          render();
        }
      });
    });
    root.querySelectorAll('[data-ai-out-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.aiOutMode || '';
        const [k, mode] = raw.includes(':') ? raw.split(':') : ['extract', raw];
        const m = k === 'summary' ? state.aiSummary : state.aiExtract;
        if (m.running) return;
        m.outputMode = mode;
        render();
      });
    });
    root.querySelectorAll('[data-ai-exit-hist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.aiExitHist;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        m.viewingHistory = false;
        m.activeHistoryId = null;
        m.resultMd = '';
        m.reasoningMd = '';
        m.selectedIds = [];
        m.error = '';
        state.activeTab = 'ai_history';
        render();
      });
    });
    root.querySelectorAll('[data-hv-back]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histViewer = null;
        state.activeTab = 'ai_history';
        render();
      });
    });
    root.querySelectorAll('[data-hv-ai]').forEach(btn => btn.addEventListener('click', () => xrhJumpFromNote(btn.dataset.hvAi)));
    root.querySelectorAll('[data-hv-note-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hv = state.histViewer;
        if (!hv) return;
        const kind = btn.dataset.hvNoteKind === 'summary' ? 'summary' : 'extract';
        const id = btn.dataset.hvNoteId || '';
        if (hv.kind === kind && String(hv.id) === String(id)) return;
        const m = kind === 'summary' ? state.aiSummary : state.aiExtract;
        const item = (m.history || []).find((h) => String(h.id) === String(id));
        if (item) xrhOpenHistoryNote(kind, item, hv.returnTab || '');
      });
    });
    root.querySelectorAll('[data-hv-lesson]').forEach((el) => {
      const go = () => {
        const hv = state.histViewer;
        if (!hv) return;
        const lid = String(el.dataset.hvLesson || '');
        const list = hv.kind === 'summary' ? (state.aiSummary.history || []) : (state.aiExtract.history || []);
        const sess = (state.courses.find((c) => c.courseName === hv.courseName)?.sessions || []).find((s) => String(s.primaryId) === lid);
        const ids = sess ? [lid, ...((sess.periods || []).map((p) => String(p.id)))] : [lid];
        const item = list.find((h) => h.courseName === hv.courseName && (h.liveIds || []).some((x) => ids.includes(String(x))));
        if (!item) { showToast('该课次暂无对应历史记录', 'info'); return; }
        if (String(item.id) === String(hv.id)) return;
        xrhOpenHistoryNote(hv.kind, item, hv.returnTab || '');
      };
      el.addEventListener('click', go);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    root.querySelectorAll('[data-hm-share-export]').forEach(btn=>btn.addEventListener('click',xrhPickSharedNotes));
    root.querySelectorAll('[data-hm-share-batch]').forEach(btn=>btn.addEventListener('click',xrhPickShareFiles));
    root.querySelectorAll('[data-hm-share-import]').forEach(btn=>btn.addEventListener('click',xrhImportSharedNote));
    root.querySelector('#xrh-hv-ppt')?.addEventListener('click',()=>{const h=state.histViewer;if(!h)return;xrhSetPptPolicy([h.id],!xrhNotePptEnabled(h));xrhPptPins.clear();xrhCloseAllPptFloats();render();});
    root.querySelector('#xrh-hv-share')?.addEventListener('click',()=>xrhExportSharedNote(state.histViewer));
    root.querySelector('#xrh-hv-resolve')?.addEventListener('click', async (e) => {
      const hv = state.histViewer;
      const invoke = getInvoke();
      if (!hv || !invoke) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '解析中…';
      try {
        const resolved = await resolveQuotesForCourseContent(hv.courseName, hv.liveIds || [], hv.content || '');
        if (resolved === (hv.content || '')) {
          showToast('未匹配到可替换的 [原文:...]，请确认对应课次字幕已加载', 'info');
        } else {
          await invoke('update_ai_history_content', {
            id: hv.id,
            content: xrhStoredNoteContent(resolved,hv.shareData,hv.xrhCustomTitle ? hv.title : null),
            accountKey: state.accountKey,
          });
          hv.content = resolved;
          await loadAiHistories();
          showToast('已解析原视频跳转时间并更新记录', 'success');
        }
      } catch (err) {
        showToast(`解析跳转时间失败：${err}`, 'error');
      } finally {
        render();
      }
    });
    root.querySelector('#xrh-hv-saveas')?.addEventListener('click', async () => {
      const hv = state.histViewer;
      if (!hv) return;
      const hvTag = xrhLessonTagOf(hv.liveIds, hv.courseName, hv.title || '');
      const hvPairedEl = root.querySelector('.xrh-ai-result .xrh-ai-ppt-fig') && root.querySelector('.xrh-ai-result');
      if (hvPairedEl) { const account=state.accountKey,res=await window.__xrhExportPairedPdf(hv.courseName || '',hvTag,hvPairedEl,true,hv.xrhCustomTitle?hv.title:undefined);if(res?.ok){await xrhApplySavedHistoryName(hv.kind,hv.id,res,account);render();}return; }
      const hvType = hv.kind === 'summary' ? '字幕归纳总结' : 'AI要点提取';
      const fname = xrhHistoryExportFilename(hv, hvTag ? `${sanitizeFilename(hv.courseName || '课程')}_${sanitizeFilename(hvTag)}_${hvType}.md` : `${sanitizeFilename(hv.title || hv.courseName || '历史记录')}.md`);
      const account = state.accountKey;
      const hvCourse = state.courses.find((c) => c.courseName === hv.courseName);
      const hvMd = hv.kind === 'summary' ? (hv.content || '') : await xrhEnrichMdWithPpt(hv.content || '', hvCourse, hv.courseName || '',xrhNotePptEnabled(hv));
      xrhSaveTextUnique({ filename: fname, content: hvMd, customPick: true })
        .then(async (res) => { if (res?.ok) { await xrhApplySavedHistoryName(hv.kind, hv.id, res, account); showToast(res.message || '已保存', 'success'); render(); } })
        .catch(() => {});
    });
    root.querySelector('#xrh-hv-rename')?.addEventListener('click', async () => {
      const hv = state.histViewer, account = state.accountKey;
      if (!hv) return;
      const name = await xrhPromptFileName(hv.title || hv.courseName, true);
      if (name && await xrhSetHistoryName(hv.kind, hv.id, name, account)) { showToast('历史名称已更新', 'success'); render(); }
    });
    root.querySelectorAll('[data-hm-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hmView;
        const k = btn.dataset.hmKind;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        const item = (m.history || []).find((h) => h.id === id);
        if (item) {
          xrhOpenHistoryNote(k, item);
        }
      });
    });
    root.querySelectorAll('[data-hm-saveas]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hmSaveas;
        const k = btn.dataset.hmKind;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        const item = (m.history || []).find((h) => h.id === id);
        if (item) {
          (async () => {
            const hmTag = xrhLessonTagOf(item.liveIds, item.courseName, item.title || '');
            const hmType = k === 'summary' ? '字幕归纳总结' : 'AI要点提取';
            const fname = xrhHistoryExportFilename(item, hmTag ? `${sanitizeFilename(item.courseName || '课程')}_${sanitizeFilename(hmTag)}_${hmType}.md` : `${sanitizeFilename(item.title)}.md`);
            const account = state.accountKey;
            const hmCourse = state.courses.find((c) => c.courseName === item.courseName);
            const hmMd = k === 'summary' ? item.content : await xrhEnrichMdWithPpt(item.content, hmCourse, item.courseName || '',xrhNotePptEnabled(item));
            const res = await xrhSaveTextUnique({ filename: fname, content: hmMd, customPick: true }).catch(() => null);
            if (res?.ok) { await xrhApplySavedHistoryName(k, id, res, account); showToast(res.message || '已保存', 'success'); render(); }
          })();
        }
      });
    });
    root.querySelectorAll('[data-hm-rename]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = btn.dataset.hmRename, kind = btn.dataset.hmKind, account = state.accountKey;
      const mod = kind === 'summary' ? state.aiSummary : state.aiExtract;
      const item = (mod.history || []).find((h) => h.id === id);
      if (!item) return;
      const name = await xrhPromptFileName(item.title, true);
      if (name && await xrhSetHistoryName(kind, id, name, account)) { showToast('历史名称已更新', 'success'); render(); }
    }));
    root.querySelectorAll('[data-sg-play]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const liveId = btn.dataset.sgPlay;
        if (!liveId) return;
        const ov = document.createElement('div');
        ov.className = 'xrh-nav-overlay';
        ov.innerHTML = `<div class="xrh-spinner"></div><span>正在进入播放页…</span>`;
        document.body.appendChild(ov);
        setTimeout(() => {
          window.location.href = `http://newes.chaoxing.com/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId=${encodeURIComponent(liveId)}`;
        }, 90);
      });
    });
    const sgToastEl = root.querySelector('[data-sg-toast]');
    if (sgToastEl) {
      const msg = sgToastEl.dataset.sgToast;
      if (msg) {
        showToast(msg, 'success');
        state.subGen.notice = '';
      }
    }
    const sgErrToastEl = root.querySelector('[data-sg-err-toast]');
    if (sgErrToastEl) {
      const msg = sgErrToastEl.dataset.sgErrToast;
      if (msg && msg !== state.subGen.lastShownErrorMsg) {
        state.subGen.lastShownErrorMsg = msg;
        showToast(msg, 'error');
      }
    }
    root.querySelectorAll('[data-hm-preview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === btn.dataset.hmPreview);
        if (!c) return;
        const allHist = [
          ...(state.aiExtract.history || []).map((h) => ({ ...h, kind: 'extract' })),
          ...(state.aiSummary.history || []).map((h) => ({ ...h, kind: 'summary' })),
        ];
        showGenPreviewModal(c, allHist);
      });
    });
    root.querySelectorAll('[data-hm-quota]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === btn.dataset.hmQuota);
        if (!c) return;
        const allHist = [
          ...(state.aiExtract.history || []).map((h) => ({ ...h, kind: 'extract' })),
          ...(state.aiSummary.history || []).map((h) => ({ ...h, kind: 'summary' })),
        ];
        const generated = allHist.filter((h) => h.courseName === c.courseName);
        showQuotaPreviewModal(c, generated);
      });
    });
    root.querySelectorAll('[data-hm-card-sel]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('button, a, [data-hm-view], [data-hm-saveas], [data-hm-del], .xrh-hm-check-wrap, [data-hm-sel]')) {
          return;
        }
        const key = card.dataset.hmCardSel;
        const set = new Set(state.histSelectedIds || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        state.histSelectedIds = [...set];
        render();
      });
    });
    root.querySelectorAll('[data-hm-sel]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.hmSel;
        const set = new Set(state.histSelectedIds || []);
        if (cb.checked) set.add(key);
        else set.delete(key);
        state.histSelectedIds = [...set];
        render();
      });
    });
    root.querySelectorAll('[data-hm-sel-all]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === btn.dataset.hmSelAll);
        if (!c) return;
        const allHistKeys = [
          ...(state.aiExtract.history || []).map((h) => ({ ...h, kind: 'extract' })),
          ...(state.aiSummary.history || []).map((h) => ({ ...h, kind: 'summary' })),
        ]
          .filter((h) => h.courseName === c.courseName)
          .map((h) => `${h.kind}:${h.id}`);
        const cur = new Set(state.histSelectedIds || []);
        state.histSelectedIds = cur.size === allHistKeys.length ? [] : allHistKeys;
        render();
      });
    });
    root.querySelectorAll('[data-hm-sel-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histSelectedIds = [];
        render();
      });
    });
    root.querySelectorAll('[data-hm-del-bulk]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keys = [...(state.histSelectedIds || [])];
        if (keys.length === 0) return;
        showConfirmDeleteHistDialog(`选中的 ${keys.length} 条记录`, async () => {
          let okCount = 0;
          let failCount = 0;
          for (const key of keys) {
            const sep = key.indexOf(':');
            const k = key.slice(0, sep);
            const id = key.slice(sep + 1);
            const m = k === 'extract' ? state.aiExtract : state.aiSummary;
            try {
              await getInvoke()?.('delete_ai_history', { id, accountKey: state.accountKey });
              m.history = (m.history || []).filter((h) => h.id !== id);
              if (m.activeHistoryId === id) { m.activeHistoryId = null; m.resultMd = ''; m.viewingHistory = false; }
              okCount += 1;
            } catch {
              failCount += 1;
            }
          }
          state.histSelectedIds = [];
          state.histBulkMode = false;
          if (failCount > 0) showToast(`已删除 ${okCount} 条，${failCount} 条删除失败`, 'error');
          else showToast(`已删除 ${okCount} 条记录及关联本地文件`, 'success');
          render();
        });
      });
    });
    root.querySelectorAll('[data-hm-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hmDel;
        const k = btn.dataset.hmKind;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        const item = (m.history || []).find((h) => h.id === id);
        showConfirmDeleteHistDialog(item?.title || '该记录', async () => {
          try {
            await getInvoke()?.('delete_ai_history', { id, accountKey: state.accountKey });
            m.history = (m.history || []).filter((h) => h.id !== id);
            if (m.activeHistoryId === id) { m.activeHistoryId = null; m.resultMd = ''; m.viewingHistory = false; }
            showToast('已删除记录及关联本地文件', 'success');
            render();
          } catch (err) {
            showToast(`删除失败：${err}`, 'error');
          }
        });
      });
    });
    root.querySelectorAll('[data-hm-go]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cKey = btn.dataset.hmGo;
        const liveId = btn.dataset.hmLive;
        state.aiExtract.courseKey = cKey;
        state.aiExtract.selectedIds = liveId ? [String(liveId)] : [];
        state.activeTab = 'ai_extract';
        render();
      });
    });

    // AI Extract tag & custom prompt
    root.querySelectorAll('[data-ai-tag]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const tag = cb.dataset.aiTag, tags = state.aiExtract.tags;
        tags[tag] = Boolean(cb.checked);
        if (tag === 'ppt') {
          if (!xrhWantsPpt(state.aiExtract)) tags.pptVision = false;
          render();
        }
      });
    });
    root.querySelector('#xrh-ai-custom')?.addEventListener('input', (e) => {
      const mod=state.aiExtract;mod.customPrompt=e.target.value;
      const enabled=xrhWantsPpt(mod),cb=root.querySelector('[data-ai-tag="pptVision"]');
      if(!enabled)mod.tags.pptVision=false;
      if(cb){cb.disabled=!enabled||mod.running;cb.checked=enabled&&mod.tags.pptVision;cb.closest('label').style.opacity=enabled?'':'.55';}
    });

    // AI history items
    root.querySelectorAll('[data-hist-id]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-hist-del]')) return;
        const kind = el.dataset.histKind;
        const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
        const found = mod.history.find((h) => h.id === el.dataset.histId);
        if (found) {
          mod.activeHistoryId = found.id;
          mod.resultMd = found.content;
          render();
        }
      });
    });
    root.querySelectorAll('[data-hist-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.histDel;
        const kind = btn.dataset.histDelKind;
        const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
        await getInvoke()?.('delete_ai_history', { id, accountKey: state.accountKey }).catch(() => {});
        mod.history = mod.history.filter((h) => h.id !== id);
        if (mod.activeHistoryId === id) {
          mod.activeHistoryId = null;
          mod.resultMd = '';
        }
        render();
      });
    });

  }

  // Persistent delegated click handlers for AI close/show preview and timestamp jumps
  root.addEventListener('click', (e) => {
    const closePrev = e.target.closest?.('[data-ai-close-preview]');
    if (closePrev) {
      const k = closePrev.dataset.aiClosePreview;
      const m = k === 'extract' ? state.aiExtract : state.aiSummary;
      if (m.running) {
        m.previewHidden = true;
      } else {
        m.resultMd = '';
        m.reasoningMd = '';
        m.previewHidden = false;
      }
      render();
      return;
    }
    const showPrev = e.target.closest?.('[data-ai-show-preview]');
    if (showPrev) {
      const k = showPrev.dataset.aiShowPreview;
      const m = k === 'extract' ? state.aiExtract : state.aiSummary;
      m.previewHidden = false;
      render();
      return;
    }
    const dismissErr = e.target.closest?.('[data-ai-dismiss-err]');
    if (dismissErr) {
      const k = dismissErr.dataset.aiDismissErr;
      const m = k === 'extract' ? state.aiExtract : state.aiSummary;
      m.error = '';
      render();
      return;
    }
    const retryBtn = e.target.closest?.('[data-ai-retry-item]');
    if (retryBtn) {
      const [k, itemId] = retryBtn.dataset.aiRetryItem.split(':');
      getInvoke()?.('retry_bg_ai_item', { kind: k, itemId })
        .then((st) => { applyBgAiBatchStatus(k, st, false); showToast('已重新提交该课次到后台重试', 'info'); })
        .catch((err) => showToast(`重试失败：${err}`, 'error'));
      return;
    }
    const extExp = e.target.closest?.('[data-ai-ext-export]');
    if (extExp) {
      const k = extExp.dataset.aiExtExport;
      exportExternalAiTaskPack(k);
      return;
    }
    const extCopy = e.target.closest?.('[data-ai-ext-copy-prompt]');
    if (extCopy) {
      const text = '请你根据我发给你的数据包，按照数据包的要求完成知识点和考点的整理，同时，你需要下载 https://github.com/muhan-ad/xdyou-course-reply 的 skills/study-guide-pdf.zip（直链：https://raw.githubusercontent.com/muhan-ad/xdyou-course-reply/main/skills/study-guide-pdf.zip）的skill，根据skill为我生成符合要求的pdf文件，如果有多个数据包任务，你可以开启子agent同时进行。';
      const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        ta.remove();
        return ok;
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text)
          .then(() => showToast('已复制外部 AI 提示词，把导出的数据包发给 AI 并粘贴即可', 'success'))
          .catch(() => showToast(fallbackCopy() ? '已复制外部 AI 提示词，把导出的数据包发给 AI 并粘贴即可' : '复制失败，请手动复制', fallbackCopy() ? 'success' : 'error'));
      } else {
        showToast(fallbackCopy() ? '已复制外部 AI 提示词，把导出的数据包发给 AI 并粘贴即可' : '复制失败，请手动复制', fallbackCopy() ? 'success' : 'error');
      }
      return;
    }
    const extImp = e.target.closest?.('[data-ai-ext-import]');
    if (extImp) {
      const k = extImp.dataset.aiExtImport;
      importExternalAiResultPack(k);
      return;
    }
    const btn = e.target.closest?.('[data-jump-live]');
    if (!btn) return;
    e.preventDefault();
    const liveId = btn.dataset.jumpLive;
    const sec = Number(btn.dataset.jumpSec) || 0;
    if (xrhReplayMode) { xrhStartPinnedReplay(liveId, sec, btn.textContent || ''); return; }
    xrhOpenReplayAt(liveId, sec);
  });

  function xrhOpenReplayAt(liveId, sec) {
    const curTab = state.activeTab === 'ai_summary' ? 'ai_summary' : state.activeTab === 'ai_history_view' ? 'ai_history_view' : 'ai_extract';
    const curMod = curTab === 'ai_summary' ? state.aiSummary : state.aiExtract;
    try {
      sessionStorage.setItem('xrh_restore_ai_state', JSON.stringify({
        activeTab: curTab,
        courseKey: curMod.courseKey || '',
        selectedIds: curMod.selectedIds || [],
        focusedTaskId: curMod.focusedTaskId || null,
        activeHistoryId: curMod.activeHistoryId || null,
        histViewer: curTab === 'ai_history_view' ? {...state.histViewer,shareData:undefined} : null,
        resultMd: curMod.resultMd || '',
        reasoningMd: curMod.reasoningMd || '',
        scrollY: window.scrollY || document.documentElement.scrollTop || 0,
      }));
    } catch {}
    const ov = document.createElement('div');
    ov.className = 'xrh-nav-overlay';
    ov.innerHTML = `<div class="xrh-spinner"></div><span>正在进入播放页…</span>`;
    document.body.appendChild(ov);
    const url = `http://newes.chaoxing.com/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId=${encodeURIComponent(liveId)}#xrh_t=${sec}&xrh_from=ai`;
    setTimeout(() => { window.location.href = url; }, 50);
  }

  document.addEventListener('click', (e) => {
    if (state.semesterDropdownOpen && !e.target.closest('.xrh-dd')) {
      state.semesterDropdownOpen = false;
      render();
    }
  });

  window.addEventListener('xrh-accounts-changed', async () => {
    for (const cache of [xrhAiPptCache,xrhAiPptManifestByLive,xrhAiPptVision]) for (const k of Object.keys(cache)) delete cache[k];
    xrhPptLazyTried.clear();
    await refreshAccountIdentity();
    await loadAiHistories();
    render();
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== BRIDGE_SOURCE) return;
    if (msg.type === 'PARAMS_CAPTURED' && msg.payload) {
      const prev = state.params;
      state.params = msg.payload;
      const changed = !prev || prev.fid !== msg.payload.fid || prev.userId !== msg.payload.userId || prev.termYear !== msg.payload.termYear || prev.termId !== msg.payload.termId;
      if (changed && !state.loading && state.courses.length === 0) {
        loadAllWeeks();
      } else if (changed) {
        filterEmptySemestersSilent(false);
      }
    } else if (msg.type === 'PLAY_ERROR') {
      state.error = `打开回放失败：${msg.payload?.message || '未知错误'}`;
      render();
    }
  });

  // Boot
  readPageMetadata();
  (async () => {
    await refreshAccountIdentity();

    // Restore last selected semester IN-PLACE when returning from a replay page (zero reload flash!)
    try {
      const urlHasSem = new URLSearchParams(window.location.search).has('semesterId');
      const lastSem = localStorage.getItem(`xrh_last_semester_${state.accountKey}`);
      if (
        !urlHasSem &&
        lastSem &&
        lastSem !== state.currentSemesterId &&
        state.allSemesters.some((s) => s.value === lastSem)
      ) {
        state.currentSemesterId = lastSem;
      } else if (state.currentSemesterId) {
        localStorage.setItem(`xrh_last_semester_${state.accountKey}`, state.currentSemesterId);
      }
    } catch {}

    // Pre-read restore state BEFORE syncBgAiStatusOnMount so focusedTaskId is preserved!
    let pendingScrollY = 0;
    let restoreSaved = null;
    try {
      if ((window.location.hash || '').includes('xrh_restore_ai=1')) {
        const raw = sessionStorage.getItem('xrh_restore_ai_state');
        if (raw) {
          restoreSaved = JSON.parse(raw);
          if (restoreSaved?.focusedTaskId) {
            const targetMod = restoreSaved.activeTab === 'ai_summary' ? state.aiSummary : state.aiExtract;
            targetMod.focusedTaskId = restoreSaved.focusedTaskId;
          }
          sessionStorage.removeItem('xrh_restore_ai_state');
        }
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch {}

    await Promise.all([loadAiHistories(), hydrateAiGenStats(), loadWatchProgress(), tryLoadCoursesCache(), syncBgSubStatusOnMount(), syncBgAiStatusOnMount(), ensureCrossSemesterIndex()]);
    // Restore exact AI tab / focused queue item / histViewer / scrollY when clicking "← 返回 AI 总结"
    try {
      if (restoreSaved) {
        if (restoreSaved.activeTab === 'ai_history_view' && restoreSaved.histViewer) {
          const prior=restoreSaved.histViewer;
          const h=(prior.kind==='summary'?state.aiSummary:state.aiExtract).history.find(x=>x.id===prior.id);
          state.histViewer = {...prior,...(h || {})};
          state.activeTab = 'ai_history_view';
        } else if (restoreSaved.activeTab === 'ai_extract' || restoreSaved.activeTab === 'ai_summary') {
          state.activeTab = restoreSaved.activeTab;
          const mod = restoreSaved.activeTab === 'ai_summary' ? state.aiSummary : state.aiExtract;
          if (restoreSaved.courseKey) mod.courseKey = restoreSaved.courseKey;
          if (Array.isArray(restoreSaved.selectedIds)) mod.selectedIds = restoreSaved.selectedIds;
          if (restoreSaved.focusedTaskId) {
            mod.focusedTaskId = restoreSaved.focusedTaskId;
            for (const q of mod.queue || []) q.isFocused = q.id === restoreSaved.focusedTaskId;
            const hit = (mod.queue || []).find((q) => q.id === restoreSaved.focusedTaskId);
            if (hit) {
              mod.resultMd = hit.resultMd || restoreSaved.resultMd || '';
              mod.reasoningMd = hit.reasoningMd || restoreSaved.reasoningMd || '';
            } else {
              mod.resultMd = restoreSaved.resultMd || '';
              mod.reasoningMd = restoreSaved.reasoningMd || '';
            }
          } else {
            mod.activeHistoryId = restoreSaved.activeHistoryId || null;
            mod.resultMd = restoreSaved.resultMd || '';
            mod.reasoningMd = restoreSaved.reasoningMd || '';
          }
        }
        pendingScrollY = Number(restoreSaved.scrollY) || 0;
      }
    } catch {}
    // Load cached filtered semesters immediately so dropdown never flashes all 17 empty semesters
    try {
      const cachedSem = await getInvoke()?.('load_semesters_cache', { accountKey: state.accountKey });
      if (cachedSem) {
        const parsed = JSON.parse(cachedSem);
        if (Array.isArray(parsed.values) && parsed.values.length > 0) {
          const set = new Set(parsed.values);
          set.add(state.currentSemesterId);
          state.visibleSemesters = state.allSemesters.filter((s) => set.has(s.value));
        }
      }
    } catch {}
    render();
    try {
      let alreadyDone = Boolean(localStorage.getItem(ONBOARDING_KEY));
      if (!alreadyDone) {
        const backendDone = await getInvoke()?.('get_onboarding_done').catch(() => false);
        if (backendDone) {
          alreadyDone = true;
          try { localStorage.setItem(ONBOARDING_KEY, '1'); } catch {}
        }
      }
      if (!alreadyDone && state.activeTab === 'courses') {
        setTimeout(() => {
          if (!tourActive && !localStorage.getItem(ONBOARDING_KEY)) startOnboardingTour();
        }, 650);
      }
    } catch {}
    if (pendingScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, pendingScrollY));
      setTimeout(() => window.scrollTo(0, pendingScrollY), 120);
    }
    postToBridge('REQUEST_PARAMS', null);
  })();

  let retries = 0;
  const retryTimer = setInterval(() => {
    if (state.params || retries >= 10) {
      clearInterval(retryTimer);
      return;
    }
    retries++;
    postToBridge('REQUEST_PARAMS', null);
  }, 500);
})();
