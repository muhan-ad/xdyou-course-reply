  // ==================== Standalone PPT Management Hub ====================
  let bgPptUnlisten = null, xrhPptBatchContext = null;
  function xrhSyncCompletedPpt(st) {
    const ctx = xrhPptBatchContext;
    if (!ctx || st?.courseName !== ctx.courseName) return;
    for (const it of st.items || []) if (it.status === 'done' && it.manifestPath && ctx.variants[it.liveId]) {
      xrhSharedPptPut({courseName:ctx.courseName,liveId:String(it.liveId),label:it.label,manifestPath:it.manifestPath,slideCount:it.slideCount,source:'manual',...ctx.variants[it.liveId]},ctx.account);
    }
  }
  async function syncBgPptStatusOnMount() {
    const invoke = getInvoke();
    if (!invoke) return;
    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgPptUnlisten) {
      try {
        bgPptUnlisten = await listen('bg-ppt-status', (ev) => {
          const st = ev?.payload;
          if (!st) return;
          xrhSyncCompletedPpt(st);
          const prevRunning = state.pptHub.running;
          const prevItems = state.pptHub.items || [];
          const nextItems = Array.isArray(st.items) ? st.items : [];
          const statusChanged =
            prevRunning !== Boolean(st.running) ||
            prevItems.length !== nextItems.length ||
            nextItems.some((it, i) => prevItems[i]?.status !== it.status || prevItems[i]?.liveId !== it.liveId);
          state.pptHub.running = Boolean(st.running);
          state.pptHub.items = nextItems;
          if (prevRunning && !state.pptHub.running) {
            loadPptHistoryList().then(() => { if (state.activeTab === 'ppt_hub') render(); });
            showToast('后台 PPT 提取队列已结束', 'success');
          } else if (statusChanged) {
            if (state.activeTab === 'ppt_hub') render();
          } else if (state.activeTab === 'ppt_hub') {
            // Update progress percentage in place so dropdowns/course switching are never disrupted!
            for (const it of nextItems) {
              const metaEl = root.querySelector(`[data-ph-q-meta="${CSS.escape(String(it.liveId))}"]`);
              if (metaEl && it.status === 'running') {
                metaEl.textContent = `${Math.round(it.pct || 0)}%`;
              }
            }
          }
        });
      } catch {}
    }
    try {
      const st = await invoke('get_bg_ppt_status');
      if (st && (st.running || (st.items && st.items.length > 0))) {
        state.pptHub.running = Boolean(st.running);
        state.pptHub.items = Array.isArray(st.items) ? st.items : [];
      }
    } catch {}
  }

  async function loadPptHistoryList() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const list = await invoke('load_ppt_history', { accountKey: state.accountKey });
      state.pptHub.history = xrhSharedPptHistory(Array.isArray(list) ? list : []);
    } catch {}
  }

  async function openPptManifestPreview(manifestPath, metaInfo) {
    const invoke = getInvoke();
    if (!invoke || !manifestPath) return;
    state.pptHub.preview = {
      manifestPath,
      loading: true,
      slides: [],
      courseName: metaInfo.courseName || '',
      label: metaInfo.label || '',
      liveId: String(metaInfo.liveId || ''),
    };
    render();
    try {
      const data = await invoke('load_ppt_manifest', { manifestPath });
      const slides = Array.isArray(data?.slides) ? data.slides : [];
      const savedMap = data?.aiExcludedMap && typeof data.aiExcludedMap === 'object' ? { ...data.aiExcludedMap } : {};
      const defaultSel = slides.filter((s) => !s.is_brief && savedMap[s.id] === undefined).map((s) => s.id);
      state.pptHub.preview = {
        manifestPath,
        loading: false,
        slides,
        courseName: metaInfo.courseName || '',
        label: metaInfo.label || '',
        liveId: String(metaInfo.liveId || ''),
      };
      state.pptHub.previewSelectedIds = defaultSel.length > 0 ? defaultSel : slides.filter((s) => savedMap[s.id] === undefined).map((s) => s.id);
      state.pptHub.aiExcludedMap = savedMap;
      state.pptHub.aiLastUsage = '';
      render();
    } catch (err) {
      state.pptHub.preview = null;
      showToast(`打开 PPT 预览失败：${err}`, 'error');
      render();
    }
  }

  function persistPptHubAiFilter() {
    const pv = state.pptHub.preview;
    if (!pv?.manifestPath) return;
    getInvoke()?.('save_ppt_ai_filter', {
      manifestPath: pv.manifestPath,
      excludedMap: state.pptHub.aiExcludedMap || {},
    }).catch(() => {});
  }

  async function startPptHubBatch() {
    const ph = state.pptHub;
    const invoke = getInvoke();
    const course = state.courses.find((c) => c.key === ph.courseKey);
    if (!invoke || !course || ph.running || ph.starting || ph.selectedIds.length === 0) return;
    ph.starting = true;
    render();
    try {
      const reqItems = [], reused = [], variants = {}, seen = new Set();
      const nativeRows = await invoke('load_ppt_history',{accountKey:state.accountKey}).catch(()=>[]);
      const streamIdx = Number(ph.streamIdx), keepBrief = Boolean(ph.keepBrief);
      for (const lid of ph.selectedIds) {
        const ses = course.sessions.find(x => String(x.primaryId) === String(lid));
        const periods = ses ? getSessionPlayablePeriods(ses) : [{id:lid}];
        for (const p of periods) {
          const liveId = String(p.id); if (seen.has(liveId)) continue; seen.add(liveId);
          const lbl = ses ? `第${ses.week}周 ${ses.weekDayLabel || ''} 第${p.jie || ses.primaryJie || '?'}节`.trim() : `课时 ${liveId}`;
          const hit = await xrhFindReusablePpt(course.courseName,liveId,streamIdx,keepBrief,nativeRows);
          if (hit) {
            xrhSharedPptPut({...hit.row,slideCount:hit.slides.length});
            reused.push({liveId,label:lbl,manifestPath:hit.row.manifestPath,slideCount:hit.slides.length,status:'done',msg:'已复用'});
            continue;
          }
          const mp4Resp = await invoke('fetch_mp4_urls', {liveId}).catch(()=>null);
          const urls = Array.isArray(mp4Resp?.urls) ? mp4Resp.urls : [];
          const effective = urls[streamIdx] ? streamIdx : urls[1] ? 1 : 0, picked = urls[effective];
          if (!picked) { showToast(`${lbl}：未获取到视频流地址，已跳过`,'error'); continue; }
          variants[liveId] = {streamIdx:effective,keepBrief};
          reqItems.push({liveId,label:lbl,mp4Url:picked});
        }
      }
      if (reused.length) { await loadPptHistoryList(); showToast(`已复用 ${reused.length} 节已有 PPT，无需重新提取`); }
      if (!reqItems.length) {
        if (reused.length) ph.items = reused;
        else showToast('所选课次均无法获取视频流地址','error');
        return;
      }
      xrhPptBatchContext = {account:state.accountKey,courseName:course.courseName,variants};
      await syncBgPptStatusOnMount();
      const st = await invoke('start_bg_ppt_batch', {
        courseName: course.courseName,
        accountKey: state.accountKey,
        keepBrief: Boolean(ph.keepBrief),
        items: reqItems,
      });
      ph.running = Boolean(st?.running);
      ph.items = Array.isArray(st?.items) ? st.items : [];
      xrhSyncCompletedPpt(st);
      showToast(`已启动后台 PPT 提取（共 ${reqItems.length} 节）`, 'success');
    } catch (err) {
      showToast(`启动 PPT 提取失败：${err}`, 'error');
    } finally {
      ph.starting = false;
      render();
    }
  }

  async function runPptHubAiFilter() {
    const ph = state.pptHub;
    const pv = ph.preview;
    const invoke = getInvoke();
    if (!invoke || !pv || ph.aiFiltering || !pv.slides.length) return;
    const slidePaths = pv.slides.map((s) => s.path || s.filePath || '').filter(Boolean);
    if (slidePaths.length === 0) return;
    if (slidePaths.length > 80) {
      const batches = Math.ceil(slidePaths.length / 6);
      if (!window.confirm(`当前共有 ${slidePaths.length} 张截图（预计分 ${batches} 批发送），确认继续全部发送吗？`)) return;
    }
    ph.aiFiltering = true;
    ph.aiProgText = `AI 筛选中… 0 / ${slidePaths.length} 张`;
    ph.aiLastUsage = '';
    render();
    let unlisten = null;
    const listen = window.__TAURI__?.event?.listen;
    if (listen) {
      try {
        unlisten = await listen('ppt-ai-progress', (ev) => {
          const p = ev?.payload || {};
          ph.aiProgText = `AI 筛选中… ${p.done || 0} / ${p.total || slidePaths.length} 张 · 已标灰 ${p.excludedCount || 0} 张`;
          const selSet = new Set(ph.previewSelectedIds);
          (p.batchExcluded || []).forEach((idx) => {
            const s = pv.slides[idx];
            if (!s) return;
            ph.aiExcludedMap[s.id] = String(p.batchReasons?.[String(idx)] || '疑似非课件页');
            selSet.delete(s.id);
          });
          ph.previewSelectedIds = [...selSet];
          if (state.activeTab === 'ppt_hub') render();
        });
      } catch {}
    }
    try {
      const fRes = await invoke('ai_filter_ppt_slides', { slides: slidePaths });
      if (fRes?.usage && (fRes.usage.promptTokens > 0 || fRes.usage.completionTokens > 0)) {
        const u = fRes.usage;
        ph.aiLastUsage = `本次识图：${u.imageCount || slidePaths.length} 张 · 输入 ${u.promptTokens} · 输出 ${u.completionTokens}${u.cachedTokens ? ` · 缓存 ${u.cachedTokens}` : ''} tokens · 耗时 ${((u.durationMs || 0) / 1000).toFixed(1)}s（模型：${u.model || '-'}）`;
      }
      if (fRes?.ok && Array.isArray(fRes.excludedIndices) && fRes.excludedIndices.length > 0) {
        const selSet = new Set(ph.previewSelectedIds);
        fRes.excludedIndices.forEach((idx) => {
          const s = pv.slides[idx];
          if (!s) return;
          ph.aiExcludedMap[s.id] = String(fRes.reasons?.[String(idx)] || '疑似非课件页');
          selSet.delete(s.id);
        });
        ph.previewSelectedIds = [...selSet];
        persistPptHubAiFilter();
        showToast(`AI 辅助筛选已标灰 ${fRes.excludedIndices.length} 张疑似废页`, 'success');
      } else if (!fRes?.ok && fRes?.error) {
        showToast(fRes.error, 'error');
      } else {
        showToast('AI 筛选完成，未发现明显废页', 'success');
      }
    } catch (err) {
      showToast(`AI 筛选失败：${err}`, 'error');
    } finally {
      if (typeof unlisten === 'function') unlisten();
      ph.aiFiltering = false;
      ph.aiProgText = '';
      render();
    }
  }

  function openPptSlideLightbox(startIdx) {
    const pv = state.pptHub.preview;
    const slides = pv?.slides || [];
    if (!slides.length) return;
    document.getElementById('xrh-ph-lightbox')?.remove();
    let curIdx = Math.max(0, Math.min(slides.length - 1, Number(startIdx) || 0));

    const lb = document.createElement('div');
    lb.id = 'xrh-ph-lightbox';
    lb.className = 'xrh-alert-backdrop';
    lb.style.cssText = 'position:fixed;inset:0;z-index:2147483650;background:rgba(9,9,11,0.86);backdrop-filter:blur(4px);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;gap:12px;';

    const close = () => {
      lb.remove();
      window.removeEventListener('keydown', onKey);
    };

    const syncGridTile = (sid, isNowSel) => {
      const tile = root.querySelector(`[data-ph-slide="${CSS.escape(sid)}"]`);
      if (tile) {
        tile.classList.toggle('is-selected', isNowSel);
        tile.classList.toggle('is-excluded', !isNowSel);
        if (isNowSel) {
          tile.classList.remove('is-ai-excluded');
          tile.querySelector('.xrh-ph-ai-tag')?.remove();
        }
        const chk = tile.querySelector('.xrh-ph-check');
        if (chk) chk.innerHTML = isNowSel ? '&#10003;' : '';
      }
      const cntEl = root.querySelector('#xrh-ph-sel-count');
      if (cntEl) cntEl.textContent = `已选 ${(state.pptHub.previewSelectedIds || []).length} / ${slides.length} 页`;
      const pdfBtn = root.querySelector('#xrh-ph-export-pdf');
      if (pdfBtn) pdfBtn.disabled = (state.pptHub.previewSelectedIds || []).length === 0;
    };

    const renderLb = () => {
      const s = slides[curIdx];
      const selSet = new Set(state.pptHub.previewSelectedIds || []);
      const isSel = selSet.has(s.id);
      const aiReason = state.pptHub.aiExcludedMap?.[s.id];
      lb.innerHTML = `
        <div style="width:min(1080px,94vw);display:flex;align-items:center;justify-content:space-between;gap:10px;color:#fff;font-size:13px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>#${curIdx + 1} / ${slides.length}</strong>
            <span style="color:#d4d4d8;">${escapeHtml(s.time_label || '')}</span>
            ${!isSel && aiReason ? `<span style="padding:2px 8px;border-radius:999px;background:rgba(124,58,237,0.85);font-size:11px;">AI 辅助筛选：${escapeHtml(aiReason)}</span>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="xrh-btn xrh-btn-sm ${isSel ? 'xrh-btn-secondary' : 'xrh-btn-primary'}" id="xrh-lb-toggle">${isSel ? '标为废页 (Space)' : '恢复保留 (Space)'}</button>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-lb-prev" ${curIdx <= 0 ? 'disabled' : ''}>← 上一页</button>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-lb-next" ${curIdx >= slides.length - 1 ? 'disabled' : ''}>下一页 →</button>
            <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-lb-close" style="color:#fff;">关闭 (Esc)</button>
          </div>
        </div>
        <div style="max-width:94vw;max-height:80vh;display:flex;align-items:center;justify-content:center;">
          <img id="xrh-lb-img" src="${s.thumb || ''}" alt="第${curIdx + 1}页" style="max-width:94vw;max-height:80vh;border-radius:10px;box-shadow:0 24px 60px rgba(0,0,0,0.5);background:#000;object-fit:contain;${isSel ? '' : 'opacity:0.65;filter:grayscale(0.5);'}" />
        </div>`;

      lb.querySelector('#xrh-lb-close')?.addEventListener('click', close);
      lb.querySelector('#xrh-lb-prev')?.addEventListener('click', () => { if (curIdx > 0) { curIdx--; renderLb(); } });
      lb.querySelector('#xrh-lb-next')?.addEventListener('click', () => { if (curIdx < slides.length - 1) { curIdx++; renderLb(); } });
      lb.querySelector('#xrh-lb-toggle')?.addEventListener('click', () => {
        const set = new Set(state.pptHub.previewSelectedIds || []);
        const nextSel = !set.has(s.id);
        if (nextSel) { set.add(s.id); delete state.pptHub.aiExcludedMap[s.id]; }
        else set.delete(s.id);
        state.pptHub.previewSelectedIds = [...set];
        persistPptHubAiFilter();
        syncGridTile(s.id, nextSel);
        renderLb();
      });

      const fullPath = s.path || s.filePath || '';
      if (fullPath && !s._fullDataUrl) {
        const reqIdx = curIdx;
        getInvoke()?.('read_image_data_url', { path: fullPath })
          .then((url) => {
            if (!url) return;
            s._fullDataUrl = url;
            if (lb.isConnected && curIdx === reqIdx) {
              const imgEl = lb.querySelector('#xrh-lb-img');
              if (imgEl) imgEl.src = url;
            }
          })
          .catch(() => {});
      } else if (s._fullDataUrl) {
        const imgEl = lb.querySelector('#xrh-lb-img');
        if (imgEl) imgEl.src = s._fullDataUrl;
      }
    };

    const onKey = (ev) => {
      if (!lb.isConnected) { window.removeEventListener('keydown', onKey); return; }
      if (ev.key === 'Escape') { ev.preventDefault(); close(); }
      else if (ev.key === 'ArrowLeft' && curIdx > 0) { ev.preventDefault(); curIdx--; renderLb(); }
      else if (ev.key === 'ArrowRight' && curIdx < slides.length - 1) { ev.preventDefault(); curIdx++; renderLb(); }
      else if (ev.key === ' ') { ev.preventDefault(); lb.querySelector('#xrh-lb-toggle')?.click(); }
    };

    lb.addEventListener('click', (e) => { if (e.target === lb) close(); });
    window.addEventListener('keydown', onKey);
    document.body.appendChild(lb);
    renderLb();
  }

  function renderPptHubPreviewPanel() {
    const ph = state.pptHub;
    const pv = ph.preview;
    if (!pv) return '';
    const selSet = new Set(ph.previewSelectedIds || []);
    const slidesHtml = (pv.slides || [])
      .map((s, idx) => {
        const checked = selSet.has(s.id);
        const aiReason = ph.aiExcludedMap?.[s.id];
        const isAiExcl = !checked && aiReason !== undefined;
        return `
          <div class="xrh-ph-tile ${checked ? 'is-selected' : 'is-excluded'} ${isAiExcl ? 'is-ai-excluded' : ''}" data-ph-slide="${escapeHtml(s.id)}" ${isAiExcl ? `title="AI 辅助筛选：${escapeHtml(aiReason)}"` : ''}>
            <div class="xrh-ph-img-wrap">
              <img src="${s.thumb || ''}" alt="第${idx + 1}页" loading="lazy" />
              <span class="xrh-ph-check">${checked ? '&#10003;' : ''}</span>
              ${s.is_brief ? '<span class="xrh-ph-brief-tag">闪现页</span>' : ''}
              ${isAiExcl ? '<span class="xrh-ph-ai-tag">AI 辅助筛选</span>' : ''}
            </div>
            <div class="xrh-ph-meta" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#${idx + 1} · ${escapeHtml(s.time_label || '')}${isAiExcl && aiReason ? ` · <span style="color:#7c3aed;font-weight:600;">${escapeHtml(aiReason)}</span>` : ''}</span>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" data-ph-zoom-idx="${idx}" style="height:22px;padding:0 7px;font-size:11px;flex-shrink:0;">预览</button>
            </div>
          </div>`;
      })
      .join('');
    return `
      <div class="xrh-ph-modal-backdrop" id="xrh-ph-pv-backdrop">
        <div class="xrh-ph-modal-dialog" role="dialog" aria-modal="true">
          <div class="xrh-ph-modal-head">
            <div>
              <strong style="font-size:15px;color:#09090b;">预览筛选 · ${escapeHtml(pv.courseName)} · ${escapeHtml(pv.label)}</strong>
              <span class="xrh-hm-stat" id="xrh-ph-sel-count" style="margin-left:8px;">已选 ${selSet.size} / ${pv.slides.length} 页</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-ai-filter" ${ph.aiFiltering ? 'disabled' : ''}>${ph.aiFiltering ? escapeHtml(ph.aiProgText || 'AI 筛选中…') : '开始进行AI筛选'}</button>
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-ext-export" title="导出一个压缩包供第三方 AI 进行处理">导出筛选包</button>
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-ext-import">导入筛选结果</button>
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-sel-all">全选</button>
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-sel-none">清空</button>
              <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" id="xrh-ph-export-pdf" ${selSet.size === 0 ? 'disabled' : ''}>导出最终 PDF</button>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ph-close-pv">关闭</button>
            </div>
          </div>
          <div class="xrh-ph-modal-body">
            <div style="font-size:11px;color:#71717a;margin-bottom:8px;">提示：「导出筛选包」会导出一个压缩包供第三方 AI 进行处理，处理完成后点「导入筛选结果」即可一键标灰。点击任意卡片可切换选中状态。</div>
            ${pv.loading ? `<div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:64px 0;color:#52525b;font-size:13px;"><div class="xrh-spinner" style="width:20px;height:20px;"></div><span>正在读取缩略图预览…</span></div>` : ''}
            ${ph.aiFiltering ? `<div class="xrhp-ppt-ai-prog" style="margin-bottom:10px;padding:7px 11px;border-radius:8px;background:#f5f3ff;border:1px solid #ddd6fe;color:#6d28d9;font-size:12px;">${escapeHtml(ph.aiProgText)}</div>` : ''}
            ${!ph.aiFiltering && ph.aiLastUsage ? `<div class="xrhp-ppt-ai-usage" style="margin-bottom:10px;padding:6px 11px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;color:#475569;font-size:12px;">${escapeHtml(ph.aiLastUsage)}</div>` : ''}
            ${pv.loading ? '' : `<div class="xrh-ph-grid">${slidesHtml}</div>`}
          </div>
        </div>
      </div>`;
  }

  function renderPptHubView() {
    const ph = state.pptHub;
    if (ph.subTab === 'history') {
      const autoRows = xrhAutoPptHistory().filter(r => !(ph.history || []).some(h => h.pdfPath === r.pdfPath)).map((r) => `<article class="xrh-hm-item-card is-blue"><div class="xrh-hm-item-title">${escapeHtml(r.courseName)} · ${escapeHtml(r.label)}</div><div class="xrh-hm-stat" style="overflow-wrap:anywhere;">${escapeHtml(r.pdfPath)}</div>${r.dir ? `<button class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-auto-ppt-dir="${escapeHtml(r.dir)}">打开保存目录</button>` : ''}</article>`).join('');
      const rows = (ph.history || [])
        .map(
          (h) => `
          <article class="xrh-hm-item-card is-blue">
            <div class="xrh-hm-item-top">
              <span class="xrh-hm-badge is-blue">${h.source === 'ai' ? 'PPT · AI讲解' : 'PPT'}</span>
              <span class="xrh-hm-stat">${h.slideCount ? h.slideCount + ' 页' : '已有课件'}</span>
            </div>
            <div class="xrh-hm-item-title">${escapeHtml(h.courseName)} · ${escapeHtml(h.label)}</div>
            <div class="xrh-hm-item-actions">
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-ph-hist-open="${escapeHtml(h.id)}">预览筛选</button>
              ${h.dir ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-auto-ppt-dir="${escapeHtml(h.dir)}">打开保存目录</button>` : ''}
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-hm-del" data-ph-hist-del="${escapeHtml(h.id)}">删除</button>
            </div>
          </article>`
        )
        .join('');
      return `
        <div class="xrh-sg-card">
          <div class="xrh-sg-head">
            <div class="xrh-sg-course-name" style="font-size:14px;">已提取的 PPT 记录（${(ph.history || []).length}）</div>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-hist-refresh">刷新</button>
          </div>
          ${rows ? `<div class="xrh-hm-subgrid">${rows}</div>` : '<div class="xrh-hm-empty">暂无 PPT 提取历史记录</div>'}
          ${autoRows ? `<div class="xrh-sg-head" style="margin-top:18px;"><div class="xrh-sg-course-name">AI 讲解自动保存的 PPT PDF</div></div><div class="xrh-hm-subgrid">${autoRows}</div>` : ''}
        </div>
        ${renderPptHubPreviewPanel()}`;
    }

    if (!ph.courseKey || !state.courses.some((c) => c.key === ph.courseKey)) {
      ph.courseKey = state.courses[0]?.key || null;
      ph.selectedIds = [];
    }
    const course = state.courses.find((c) => c.key === ph.courseKey) || null;
    const playable = course
      ? [...course.sessions].filter((s) => s.status === 2 && s.primaryId).sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)))
      : [];
    const histByLive = new Map();
    for (const h of ph.history || []) {
      if (course && h.courseName === course.courseName && !histByLive.has(String(h.liveId))) {
        histByLive.set(String(h.liveId), h);
      }
    }
    const options = state.courses.map((c) => `<option value="${escapeHtml(c.key)}" ${c.key === ph.courseKey ? 'selected' : ''}>${escapeHtml(c.courseName)}</option>`).join('');
    const chipsHtml = playable.length === 0
      ? '<div class="xrh-muted" style="font-size:12px;">该课程暂无可回放课次</div>'
      : playable.map((s) => {
          const checked = ph.selectedIds.includes(String(s.primaryId));
          const records = getSessionPlayablePeriods(s).map(p=>histByLive.get(String(p.id))).filter(Boolean);
          const hist = records[0];
          return `
            <label class="xrh-ai-ses-chip ${checked ? 'is-checked' : ''} ${hist ? 'is-generated' : ''}">
              <input type="checkbox" data-ph-ses="1" value="${escapeHtml(s.primaryId)}" ${checked ? 'checked' : ''} />
              <span>第${s.week}周 ${escapeHtml(s.weekDayLabel)} ${escapeHtml(s.sectionLabel)}</span>
              ${hist ? `<button type="button" class="xrh-ai-ses-prev-btn" data-ph-hist-open="${escapeHtml(hist.id)}">预览${records.length > 1 ? ` (${records.length})` : ''}</button>` : ''}
            </label>`;
        }).join('');

    const queueHtml = (ph.items || []).length === 0
      ? ''
      : `<div class="xrh-ai-task-queue" style="margin-top:12px;">
          ${ph.items.map((it) => {
            const stCls = it.status === 'done' ? 'is-done' : it.status === 'error' ? 'is-error' : it.status === 'running' ? 'is-running' : '';
            const actHtml = it.status === 'done'
              ? `<button type="button" class="xrh-ai-ses-prev-btn" data-ph-q-open="${escapeHtml(it.liveId)}">预览</button>`
              : it.status === 'error'
                ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" style="padding:1px 6px;font-size:11px;margin-left:auto;" data-ph-q-retry="${escapeHtml(it.liveId)}">重试</button>`
                : '';
            const statusText = it.status === 'running' ? `${Math.round(it.pct || 0)}%` : it.status === 'done' ? `${it.slideCount}页` : it.status === 'error' ? '失败' : it.status === 'cancelled' ? '已取消' : '排队中';
            return `<div class="xrh-ai-task-chip ${stCls}" title="${escapeHtml(it.error || it.msg || '')}">
              <span class="xrh-ai-task-dot"></span>
              <span class="xrh-ai-task-lbl">${escapeHtml(it.label)}</span>
              <span class="xrh-ai-task-meta" data-ph-q-meta="${escapeHtml(it.liveId)}">${escapeHtml(statusText)}</span>
              ${actHtml}
            </div>`;
          }).join('')}
        </div>`;

    return `
      <div class="xrh-ai-card">
        <div class="xrh-ai-block">
          <div class="xrh-ai-label">选择课程</div>
          <div style="display:flex;gap:8px;align-items:center;">
            <select id="xrh-ph-course" class="xrh-select" style="flex:1;">${options}</select>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-all">全选</button>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-none">清空</button>
          </div>
        </div>
        <div class="xrh-ai-block">
          <div class="xrh-ai-label">选择课次（已选 ${ph.selectedIds.length} / ${playable.length} 节）</div>
          <div class="xrh-ai-ses-grid">${chipsHtml}</div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:10px;">
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:#3f3f46;cursor:pointer;">
              <input id="xrh-ph-keep-brief" type="checkbox" ${ph.keepBrief ? 'checked' : ''} />
              保留快速闪现页（防漏页）
            </label>
            <select id="xrh-ph-stream" class="xrh-select" style="width:auto;height:30px;padding:2px 10px;font-size:12px;">
              <option value="1" ${ph.streamIdx === 1 ? 'selected' : ''}>默认第 2 路（PPT 屏）</option>
              <option value="0" ${ph.streamIdx === 0 ? 'selected' : ''}>第 1 路（讲台/主屏）</option>
              <option value="2" ${ph.streamIdx === 2 ? 'selected' : ''}>第 3 路（备选）</option>
            </select>
            ${
              (ph.screenUrls || []).length > 0
                ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-load-screen" ${ph.screenPreviewLoading || ph.selectedIds.length === 0 ? 'disabled' : ''}>${ph.screenPreviewLoading ? '刷新中…' : '刷新预览'}</button>
                   <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ph-close-screen">关闭预览</button>`
                : `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-load-screen" ${ph.screenPreviewLoading || ph.selectedIds.length === 0 ? 'disabled' : ''}>${ph.screenPreviewLoading ? '加载预览…' : '屏幕预览'}</button>`
            }
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" id="xrh-ph-start" ${ph.running || ph.starting || ph.selectedIds.length === 0 ? 'disabled' : ''}>${ph.starting ? '获取流地址…' : ph.running ? '正在后台提取…' : '开始提取 PPT'}</button>
            ${ph.running ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ph-cancel">取消</button>` : ''}
          </div>
        </div>
        ${ph.screenPreviewError ? `<div style="margin-top:8px;font-size:12px;color:#b91c1c;">${escapeHtml(ph.screenPreviewError)}</div>` : ''}
        ${
          (ph.screenUrls || []).length > 0
            ? `<div class="xrh-ph-stream-preview">
                 ${ph.screenUrls.slice(0, 3).map((u, idx) => `
                   <div class="xrh-ph-stream-card ${ph.streamIdx === idx ? 'is-active' : ''}" data-ph-pick-stream="${idx}">
                     <video muted playsinline preload="metadata" src="${escapeHtml(u)}"></video>
                     <div class="xrh-ph-stream-lbl">第 ${idx + 1} 路${idx === 1 ? '（默认 PPT）' : ''}${ph.streamIdx === idx ? ' · 已选' : ''}</div>
                   </div>`).join('')}
               </div>`
            : ''
        }
      </div>
      ${queueHtml}
      ${renderPptHubPreviewPanel()}`;
  }

  function renderSubGenView() {
    const sg = state.subGen;
    const selSet = new Set(sg.selectedIds);
    const expSet = new Set(sg.expandedKeys);

    const missingGroups = [];
    let totalMissing = 0;
    state.courses.forEach((c) => {
      const replaySessions = c.sessions.filter((s) => s.status === 2 && s.primaryId);
      const missing = replaySessions.filter((s) => sessionMissingPeriods(s, sg.statusMap).length > 0);
      if (missing.length > 0) {
        totalMissing += missing.length;
        missingGroups.push({ course: c, totalReplay: replaySessions.length, missing });
      }
    });

    const scanPct = sg.scanTotal ? Math.round((sg.scanDone / sg.scanTotal) * 100) : 0;

    const groupsHtml = missingGroups.map((g) => {
      const cKey = g.course.key;
      const isExp = expSet.has(cKey);
      const missIds = g.missing.map((s) => String(s.primaryId));
      const allChecked = missIds.every((id) => selSet.has(id));
      const pickedCnt = missIds.filter((id) => selSet.has(id)).length;
      const itemsHtml = isExp
        ? `<div class="xrh-sg-lesson-grid">${g.missing
            .map((s) => {
              const id = String(s.primaryId);
              const allP = getSessionPlayablePeriods(s);
              const missP = sessionMissingPeriods(s, sg.statusMap);
              const missTag = allP.length > 1 && missP.length > 0 ? `（缺 ${missP.length}/${allP.length} 小节）` : '';
              const label = `第${s.week}周 ${WEEKDAY_NAMES[s.weekDay] || ''} ${s.sectionLabel || (s.section ? `第${s.section}节` : '')}${missTag}`.trim();
              return `<div class="xrh-sg-lesson-card ${selSet.has(id) ? 'is-checked' : ''}">
                <label class="xrh-sg-lesson-check">
                  <input type="checkbox" data-sg-id="${escapeHtml(id)}" ${selSet.has(id) ? 'checked' : ''} />
                  <span>${escapeHtml(label)}</span>
                </label>
                <button type="button" class="xrh-sg-view-btn" data-sg-play="${escapeHtml(id)}">查看</button>
              </div>`;
            })
            .join('')}</div>`
        : '';
      return `
        <div class="xrh-sg-card">
          <div class="xrh-sg-head">
            <label class="xrh-sg-course-pick">
              <input type="checkbox" data-sg-course="${escapeHtml(cKey)}" ${allChecked ? 'checked' : ''} />
              <span class="xrh-sg-course-name">${escapeHtml(g.course.courseName)}</span>
            </label>
            <div class="xrh-sg-head-right">
              <span class="xrh-sg-badge">缺少 ${g.missing.length} / ${g.totalReplay} 节${pickedCnt > 0 ? ` · 已选 ${pickedCnt}` : ''}</span>
              <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-sg-expand="${escapeHtml(cKey)}">${isExp ? '收起' : '展开'}</button>
            </div>
          </div>
          ${itemsHtml}
        </div>`;
    }).join('');

    const subTab = sg.subTab === 'cached' ? 'cached' : 'missing';
    const cachedList = Array.isArray(sg.cachedList) ? sg.cachedList : [];
    const formatSize = (bytes) => {
      const b = Number(bytes) || 0;
      if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
      if (b >= 1024) return `${Math.round(b / 1024)} KB`;
      return `${b} B`;
    };
    const cachedHtml = cachedList.length === 0
      ? `<div class="xrh-empty"><p class="xrh-empty-title">暂无本地已生成的字幕文件</p></div>`
      : `<div class="xrh-sg-list">${cachedList.map((item) => {
          const rawLbl = item.displayLabel || labelForLiveId(item.liveId);
          const lbl = rawLbl.startsWith('[') ? rawLbl : (state.accountLabel ? `[${state.accountLabel}] ${rawLbl}` : rawLbl);
          const dt = item.updatedAtMs ? new Date(item.updatedAtMs).toLocaleString('zh-CN') : '';
          return `
            <div class="xrh-sg-card">
              <div class="xrh-sg-head">
                <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                  <span class="xrh-sg-course-name" style="font-size:14px;">${escapeHtml(lbl)}</span>
                  <span class="xrh-hm-stat">${formatSize(item.sizeBytes)}${dt ? ` · ${escapeHtml(dt)}` : ''}</span>
                </div>
                <div class="xrh-sg-head-right" style="gap:6px;">
                  <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-sg-play="${escapeHtml(item.liveId)}">查看</button>
                  <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-sg-cached-save="${escapeHtml(item.liveId)}">另存为…</button>
                  <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-hm-del" data-sg-cached-del="${escapeHtml(item.liveId)}">删除</button>
                </div>
              </div>
            </div>`;
        }).join('')}</div>`;

    return `
      <div class="xrh-sg-toolbar">
        <div class="xrh-sg-toolbar-left">
          <div class="xrh-ai-mode-seg" role="tablist" aria-label="字幕视图切换">
            <button type="button" class="xrh-ai-mode-btn ${subTab === 'missing' ? 'is-active' : ''}" data-sg-subtab="missing">缺失字幕（${totalMissing}）</button>
            <button type="button" class="xrh-ai-mode-btn ${subTab === 'cached' ? 'is-active' : ''}" data-sg-subtab="cached">已生成管理（${cachedList.length}）</button>
          </div>
          ${
            subTab === 'missing'
              ? `<button type="button" id="xrh-sg-gen-btn" class="xrh-btn xrh-btn-primary" ${sg.generating || sg.scanning || sg.selectedIds.length === 0 ? 'disabled' : ''}>
                   ${sg.generating ? '正在生成…' : `生成字幕 (${sg.selectedIds.length})`}
                 </button>
                 ${sg.generating ? `<button type="button" id="xrh-sg-cancel-btn" class="xrh-btn xrh-btn-danger">取消生成</button>` : ''}
                 <button type="button" id="xrh-sg-select-all" class="xrh-btn xrh-btn-secondary" ${totalMissing === 0 || sg.scanning || sg.generating ? 'disabled' : ''}>全选缺失</button>
                 <button type="button" id="xrh-sg-clear-sel" class="xrh-btn xrh-btn-secondary" ${sg.selectedIds.length === 0 || sg.generating ? 'disabled' : ''}>清空</button>`
              : `<button type="button" id="xrh-sg-export-pack" class="xrh-btn xrh-btn-primary" ${cachedList.length === 0 ? 'disabled' : ''}>导出分享包</button>
                 <button type="button" id="xrh-sg-import-pack" class="xrh-btn xrh-btn-secondary">导入分享包</button>`
          }
        </div>
        <div class="xrh-sg-toolbar-right">
          ${subTab === 'missing' ? `<button type="button" id="xrh-sg-rescan" class="xrh-btn xrh-btn-secondary" ${sg.scanning || sg.generating ? 'disabled' : ''}>重新检测</button>` : `<button type="button" id="xrh-sg-refresh-cached" class="xrh-btn xrh-btn-secondary">刷新列表</button>`}
          <button type="button" id="xrh-sg-open-cfg" class="xrh-btn xrh-btn-ghost">字幕设置</button>
        </div>
      </div>

      ${
        sg.scanning
          ? `<div class="xrh-inline-progress" style="margin-bottom:14px;">
               <span id="xrh-sg-scan-text" class="xrh-progress-text">正在检测字幕 ${sg.scanDone} / ${sg.scanTotal} (${scanPct}%)</span>
               <div class="xrh-progress-bar"><div id="xrh-sg-scan-fill" class="xrh-progress-fill" style="width:${scanPct}%"></div></div>
             </div>`
          : ''
      }
      ${
        sg.generating
          ? `<div class="xrh-inline-progress" style="margin-bottom:14px;">
               <span id="xrh-sg-gen-text" class="xrh-progress-text">(${sg.genDone}/${sg.genTotal}) ${escapeHtml(sg.genMsg)}</span>
               <div class="xrh-progress-bar"><div id="xrh-sg-gen-fill" class="xrh-progress-fill" style="width:${Math.min(100, sg.genPct)}%"></div></div>
             </div>`
          : ''
      }
      ${sg.notice ? `<div style="display:none;" data-sg-toast="${escapeHtml(sg.notice)}"></div>` : ''}
      ${
        !sg.generating && sg.errors && sg.errors.length > 0
          ? `<div class="xrh-sg-err-card" role="alert">
               <div class="xrh-sg-err-head">
                 <span>以下 ${sg.errors.length} 个小节字幕生成失败</span>
                 <div style="display:flex;gap:8px;align-items:center;">
                   ${sg.errors.some((e) => e.liveId) ? `<button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" id="xrh-sg-retry-all">全部重试</button>` : ''}
                   <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-sg-err-close" aria-label="关闭">×</button>
                 </div>
               </div>
               <div class="xrh-sg-err-list">
                 ${sg.errors.map((e) => `
                   <div class="xrh-sg-err-row">
                     <div style="min-width:0;flex:1;">
                       <strong style="color:#991b1b;">${escapeHtml(e.label)}</strong>
                       <span style="color:#b91c1c;margin-left:6px;word-break:break-all;">${escapeHtml(e.msg)}</span>
                     </div>
                     ${e.liveId ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-sg-retry-one="${escapeHtml(e.liveId)}">重试</button>` : ''}
                   </div>`).join('')}
               </div>
             </div>`
          : sg.error
            ? `<div style="display:none;" data-sg-err-toast="${escapeHtml(sg.error)}"></div>`
            : ''
      }

      ${
        subTab === 'cached'
          ? cachedHtml
          : sg.hasScanned && !sg.scanning && missingGroups.length === 0
            ? `<div class="xrh-empty"><p class="xrh-empty-title">当前学期所有可回放课程均已具备字幕</p></div>`
            : `<div class="xrh-sg-list">${groupsHtml}</div>`
      }
    `;
  }

  function getAiGenStatsStore() {
    const ak = state.accountKey || 'default';
    if (!window.__xrhAiGenStatsCache) window.__xrhAiGenStatsCache = {};
    if (!window.__xrhAiGenStatsCache[ak]) {
      let stats = {};
      let extract = {};
      let summary = {};
      try { stats = JSON.parse(localStorage.getItem(`xrh_ai_gen_stats_${ak}`) || '{}') || {}; } catch {}
      try { extract = JSON.parse(localStorage.getItem(`xrh_ai_usage_${ak}_extract`) || '{}') || {}; } catch {}
      try { summary = JSON.parse(localStorage.getItem(`xrh_ai_usage_${ak}_summary`) || '{}') || {}; } catch {}
      window.__xrhAiGenStatsCache[ak] = { stats, extract, summary };
    }
    return window.__xrhAiGenStatsCache[ak];
  }

  function persistAiGenStatsStore() {
    const ak = state.accountKey || 'default';
    const store = getAiGenStatsStore();
    try { localStorage.setItem(`xrh_ai_gen_stats_${ak}`, JSON.stringify(store.stats || {})); } catch {}
    try { localStorage.setItem(`xrh_ai_usage_${ak}_extract`, JSON.stringify(store.extract || {})); } catch {}
    try { localStorage.setItem(`xrh_ai_usage_${ak}_summary`, JSON.stringify(store.summary || {})); } catch {}
    getInvoke()?.('save_ai_gen_stats', {
      accountKey: ak,
      content: JSON.stringify(store),
    }).catch(() => {});
  }

  async function hydrateAiGenStats() {
    const ak = state.accountKey || 'default';
    const invoke = getInvoke();
    const cur = getAiGenStatsStore();
    if (!invoke) return cur;
    try {
      const raw = await invoke('load_ai_gen_stats', { accountKey: ak });
      const parsed = JSON.parse(raw || '{}');
      const diskStats = parsed && typeof parsed.stats === 'object' ? parsed.stats : {};
      const diskExt = parsed && typeof parsed.extract === 'object' ? parsed.extract : {};
      const diskSum = parsed && typeof parsed.summary === 'object' ? parsed.summary : {};
      // Merge disk + any localStorage leftovers (disk wins on key conflict so account switch never loses data)
      const merged = {
        stats: { ...(cur.stats || {}), ...diskStats },
        extract: { ...(cur.extract || {}), ...diskExt },
        summary: { ...(cur.summary || {}), ...diskSum },
      };
      window.__xrhAiGenStatsCache[ak] = merged;
      const hadLocalExtra =
        Object.keys(cur.stats || {}).length > Object.keys(diskStats).length ||
        Object.keys(cur.extract || {}).length > Object.keys(diskExt).length ||
        Object.keys(cur.summary || {}).length > Object.keys(diskSum).length;
      if (hadLocalExtra) persistAiGenStatsStore();
      return merged;
    } catch {
      return cur;
    }
  }

  function loadHistGenStats() {
    return getAiGenStatsStore().stats || {};
  }

  function showConfirmDeleteHistDialog(title, onConfirm) {
    document.getElementById('xrh-hm-confirm-del')?.remove();
    const back = document.createElement('div');
    back.id = 'xrh-hm-confirm-del';
    back.className = 'xrh-alert-backdrop';
    back.innerHTML = `
      <div class="xrh-alert-dialog" role="alertdialog" aria-modal="true">
        <h3 class="xrh-alert-title">确认删除这条记录？</h3>
        <p class="xrh-alert-desc">将永久删除「${escapeHtml(title)}」及其关联的本地导出文件，此操作无法撤销。</p>
        <div class="xrh-alert-actions">
          <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hm-del-cancel">取消</button>
          <button type="button" class="xrh-btn xrh-btn-sm" id="xrh-hm-del-ok" style="background:#dc2626;color:#fff;border-color:#dc2626;">确认删除</button>
        </div>
      </div>`;
    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    back.querySelector('#xrh-hm-del-cancel')?.addEventListener('click', () => back.remove());
    back.querySelector('#xrh-hm-del-ok')?.addEventListener('click', () => {
      back.remove();
      onConfirm();
    });
    document.body.appendChild(back);
  }

  function showGenPreviewModal(course, allHist) {
    document.getElementById('xrh-hm-preview-modal')?.remove();
    const extIds = new Set();
    const sumIds = new Set();
    allHist.filter((h) => h.courseName === course.courseName).forEach((h) => {
      const target = h.kind === 'extract' ? extIds : sumIds;
      (h.liveIds || []).forEach((id) => target.add(String(id)));
    });
    const playable = [...course.sessions]
      .filter((s) => (s.status === 2 || s.status === 1) && s.primaryId)
      .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));

    const extDoneCount = playable.filter((s) => extIds.has(String(s.primaryId))).length;
    const sumDoneCount = playable.filter((s) => sumIds.has(String(s.primaryId))).length;

    const buildChipGrid = (idSet, activeClass) => {
      if (playable.length === 0) return '<div class="xrh-hm-empty">暂无可回放课次</div>';
      return `<div class="xrh-gp-chip-grid">${playable.map((s) => {
        const done = idSet.has(String(s.primaryId));
        const lbl = `第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim();
        return `<div class="xrh-gp-chip ${done ? activeClass : 'is-todo'}">
          <span class="xrh-gp-check">${done ? '&#10003;' : ''}</span>
          <span>${escapeHtml(lbl)}</span>
        </div>`;
      }).join('')}</div>`;
    };

    const back = document.createElement('div');
    back.id = 'xrh-hm-preview-modal';
    back.className = 'xrh-alert-backdrop';
    back.innerHTML = `
      <div class="xrh-alert-dialog" style="width:min(880px, 94vw);max-height:82vh;display:flex;flex-direction:column;gap:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h3 class="xrh-alert-title" style="margin:0;">生成总预览 · ${escapeHtml(course.courseName)}</h3>
          <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hm-pv-close">关闭</button>
        </div>
        <div style="overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding-right:4px;">
          <section class="xrh-gp-section">
            <div class="xrh-gp-head">
              <span class="xrh-gp-title is-blue">要点提取</span>
              <span class="xrh-hm-badge is-blue">已生成 ${extDoneCount} / ${playable.length} 节</span>
            </div>
            ${buildChipGrid(extIds, 'is-blue-done')}
          </section>
          <section class="xrh-gp-section">
            <div class="xrh-gp-head">
              <span class="xrh-gp-title is-green">字幕归纳总结</span>
              <span class="xrh-hm-badge is-green">已生成 ${sumDoneCount} / ${playable.length} 节</span>
            </div>
            ${buildChipGrid(sumIds, 'is-green-done')}
          </section>
        </div>
      </div>`;
    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    back.querySelector('#xrh-hm-pv-close')?.addEventListener('click', () => back.remove());
    document.body.appendChild(back);
  }

  function showQuotaPreviewModal(course, generated) {
    document.getElementById('xrh-hm-quota-modal')?.remove();
    const store = getAiGenStatsStore();
    const stats = store.stats || {};
    const extMap = store.extract || {};
    const sumMap = store.summary || {};

    const resolveStat = (h) => {
      let st = stats[h.id] || null;
      if (!st) {
        const fb = (h.kind === 'extract' ? extMap : sumMap)[h.courseName];
        if (fb && (fb.promptTokens || fb.completionTokens || fb.cachedTokens)) {
          const pt = fb.promptTokens || 0;
          const ct = fb.completionTokens || 0;
          const cached = fb.cachedTokens || 0;
          const elSec = Math.round((Number(fb.elapsedSec) || 0) * 10) / 10;
          st = {
            elapsedSec: elSec,
            promptTokens: pt,
            completionTokens: ct,
            cachedTokens: cached,
            hitRate: pt > 0 ? Math.round((cached / pt) * 1000) / 10 : 0,
            tokPerSec: elSec > 0 && ct > 0 ? Math.round((ct / elSec) * 10) / 10 : 0,
          };
        }
      }
      return st;
    };

    const renderSection = (items, title, badgeCls) => {
      const cards = items.length === 0
        ? `<div class="xrh-hm-empty" style="padding:10px 4px;">暂无${title}记录</div>`
        : `<div class="xrh-quota-card-grid">${items.map((h) => {
            const st = resolveStat(h);
            const shortTitle = h.title.replace(`${course.courseName} · `, '').trim() || h.title;
            return `
              <div class="xrh-quota-card ${badgeCls}">
                <div class="xrh-quota-card-head">
                  <span class="xrh-quota-card-title" title="${escapeHtml(h.title)}">${escapeHtml(shortTitle)}</span>
                  <span class="xrh-hm-badge ${badgeCls}">${st ? `${st.hitRate}%` : '—'}</span>
                </div>
                <div class="xrh-quota-card-metrics">
                  <div><span>用时</span><strong>${st?.elapsedSec ? `${st.elapsedSec}s` : '—'}</strong></div>
                  <div><span>速度</span><strong>${st?.tokPerSec ? `${st.tokPerSec}` : '—'}</strong></div>
                  <div><span>输入</span><strong>${st ? st.promptTokens : '—'}</strong></div>
                  <div><span>输出</span><strong>${st ? st.completionTokens : '—'}</strong></div>
                  <div><span>缓存命中</span><strong>${st ? st.cachedTokens : '—'}</strong></div>
                  <div><span>命中率</span><strong>${st ? `${st.hitRate}%` : '—'}</strong></div>
                </div>
              </div>`;
          }).join('')}</div>`;
      return `
        <div class="xrh-quota-sec">
          <div class="xrh-quota-sec-head">
            <strong style="font-size:13.5px;color:${badgeCls === 'is-blue' ? '#1d4ed8' : '#047857'};">${title}</strong>
            <span class="xrh-hm-badge ${badgeCls}">${items.length} 条</span>
          </div>
          ${cards}
        </div>`;
    };

    const extItems = generated.filter((h) => h.kind === 'extract');
    const sumItems = generated.filter((h) => h.kind === 'summary');

    // Compute overall total quota summary across all records of this course
    let totalPt = 0, totalCt = 0, totalCached = 0, sumElapsed = 0, sumSpeed = 0, statCnt = 0, speedCnt = 0;
    for (const h of generated) {
      const st = resolveStat(h);
      if (!st) continue;
      statCnt += 1;
      totalPt += Number(st.promptTokens) || 0;
      totalCt += Number(st.completionTokens) || 0;
      totalCached += Number(st.cachedTokens) || 0;
      if (st.elapsedSec) sumElapsed += Number(st.elapsedSec) || 0;
      if (st.tokPerSec) { sumSpeed += Number(st.tokPerSec) || 0; speedCnt += 1; }
    }
    const avgElapsed = statCnt > 0 ? Math.round((sumElapsed / statCnt) * 10) / 10 : 0;
    const avgSpeed = speedCnt > 0 ? Math.round((sumSpeed / speedCnt) * 10) / 10 : 0;
    const totalHitRate = totalPt > 0 ? Math.round((totalCached / totalPt) * 1000) / 10 : 0;

    const totalBarHtml = `
      <div class="xrh-quota-total-bar">
        <div class="xrh-quota-total-item"><span>平均用时</span><strong>${avgElapsed ? `${avgElapsed}s` : '—'}</strong></div>
        <div class="xrh-quota-total-item"><span>平均速度</span><strong>${avgSpeed ? `${avgSpeed} tok/s` : '—'}</strong></div>
        <div class="xrh-quota-total-item"><span>总输入</span><strong>${totalPt}</strong></div>
        <div class="xrh-quota-total-item"><span>总输出</span><strong>${totalCt}</strong></div>
        <div class="xrh-quota-total-item"><span>总缓存命中</span><strong>${totalCached}</strong></div>
        <div class="xrh-quota-total-item"><span>总命中率</span><strong style="color:#2563eb;">${totalPt > 0 ? `${totalHitRate}%` : '—'}</strong></div>
      </div>`;

    const back = document.createElement('div');
    back.id = 'xrh-hm-quota-modal';
    back.className = 'xrh-alert-backdrop';
    back.innerHTML = `
      <div class="xrh-alert-dialog" style="width:min(880px, 94vw);max-height:84vh;display:flex;flex-direction:column;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <h3 class="xrh-alert-title" style="margin:0;">额度预览 · ${escapeHtml(course.courseName)}</h3>
          <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hm-qt-close">关闭</button>
        </div>
        <div style="overflow:auto;display:flex;flex-direction:column;gap:14px;">
          ${totalBarHtml}
          ${renderSection(extItems, '要点提取', 'is-blue')}
          ${renderSection(sumItems, '字幕归纳总结', 'is-green')}
        </div>
      </div>`;
    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    back.querySelector('#xrh-hm-qt-close')?.addEventListener('click', () => back.remove());
    document.body.appendChild(back);
  }

  // Dedicated read-only History Viewer page (completely isolated from state.aiExtract / state.aiSummary)
  function renderAiHistoryViewerPage() {
    const hv = state.histViewer;
    if (!hv || !hv.id) {
      return `<div class="xrh-empty"><p class="xrh-empty-title">未选择历史记录</p><button type="button" class="xrh-btn xrh-btn-secondary" data-hv-back="1">&larr; 返回历史管理</button></div>`;
    }
    const isExtract = hv.kind === 'extract';
    const course = state.courses.find((c) => c.courseName === hv.courseName) || null;
    const playable = course
      ? [...course.sessions].filter((s) => (s.status === 2 || s.status === 1) && s.primaryId).sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)))
      : [];
    const selSet = new Set((hv.liveIds || []).map(String));
    const histKindList = hv.kind === 'summary' ? (state.aiSummary.history || []) : (state.aiExtract.history || []);
    const histForSession = (s) => {
      const ids = [String(s.primaryId), ...((s.periods || []).map((p) => String(p.id)))];
      return histKindList.find((h) => h.courseName === hv.courseName && (h.liveIds || []).some((id) => ids.includes(String(id))));
    };
    const lookup = xrhShareLookup(hv,course);
    const allNotes = [
      ...(state.aiExtract.history || []).map((h) => ({ kind: 'extract', item: h })),
      ...(state.aiSummary.history || []).map((h) => ({ kind: 'summary', item: h })),
    ];
    const hvIds = new Set((hv.liveIds || []).map(String));
    let hvPeers = hvIds.size ? allNotes.filter((p) => p.item.courseName === hv.courseName && (p.item.liveIds || []).some((id) => hvIds.has(String(id)))) : [];
    if (!hvPeers.some((p) => p.kind === hv.kind && String(p.item.id) === String(hv.id))) hvPeers.push({ kind: hv.kind, item: hv });
    hvPeers.sort((a, b) => (Number(a.item.createdAt || 0) - Number(b.item.createdAt || 0)) || String(a.item.id).localeCompare(String(b.item.id)));
    const fmtNoteTime = (ms) => {
      const d = new Date(Number(ms) || 0);
      if (!Number(ms) || !Number.isFinite(d.getTime())) return '';
      const p2 = (n) => String(n).padStart(2, '0');
      return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
    };
    const mixedNoteKinds = new Set(hvPeers.map((p) => p.kind)).size > 1;
    const noteTabsHtml = hvPeers.length > 1 ? `<div class="xrh-hv-note-tabs" role="tablist" aria-label="同一课次的多份笔记">${hvPeers.map((p, i) => {
      const active = p.kind === hv.kind && String(p.item.id) === String(hv.id);
      const tm = fmtNoteTime(p.item.createdAt);
      const label = `${mixedNoteKinds ? (p.kind === 'summary' ? '总结' : '要点') : '笔记'} ${i + 1}${tm ? ' · ' + tm : ''}`;
      return `<button type="button" class="xrh-hv-note-tab ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-hv-note-id="${escapeHtml(p.item.id)}" data-hv-note-kind="${p.kind}" title="${escapeHtml(p.item.title || '')}">${escapeHtml(label)}</button>`;
    }).join('')}</div>` : '';
    const chipsHtml = playable.length === 0
      ? `<div class="xrh-muted" style="font-size:12px;">${hv.liveIds?.length ? `涵盖 ${hv.liveIds.length} 节课次` : '暂无课次信息'}</div>`
      : playable.map((s) => {
          const checked = selSet.has(String(s.primaryId));
          const target = checked ? null : histForSession(s);
          const cls = checked ? 'is-checked' : target ? 'is-hist-switchable' : 'is-hist-disabled';
          const attrs = target ? ` data-hv-lesson="${escapeHtml(s.primaryId)}" role="button" tabindex="0" title="点击切换到该课次的历史记录"` : (checked ? '' : ' title="该课次暂无历史记录"');
          return `
            <label class="xrh-ai-ses-chip ${cls}"${attrs}>
              <input type="checkbox" ${checked ? 'checked' : ''} disabled />
              <span>第${s.week}周 ${escapeHtml(s.weekDayLabel)} ${escapeHtml(s.sectionLabel)}</span>
            </label>`;
        }).join('');

    return `
      <div class="xrh-ai-layout is-single ${isExtract ? 'is-extract' : 'is-summary'}">
        <div class="xrh-ai-main">
          <div class="xrh-ai-card">
            <div class="xrh-hm-detail-bar" style="margin-bottom:14px;">
              <div style="display:flex;align-items:center;gap:12px;min-width:0;">
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hv-back="1">&larr; 返回历史管理</button>
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="xrh-hm-badge ${isExtract ? 'is-blue' : 'is-green'}">${isExtract ? '要点提取' : '归纳总结'}</span>
                    <strong style="font-size:15px;color:#09090b;">${escapeHtml(hv.title || hv.courseName)}</strong>
                  </div>
                  <div class="xrh-hm-stat" style="margin-top:2px;">${escapeHtml(hv.courseName || '')} · ${hv.shareData ? `分享笔记 · ${hv.shareData.slides.length} 张 PPT` : '只读历史记录（与当前生成任务完全隔离）'}</div>
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
                ${(hv.content || '').includes('[原文') && (hv.liveIds || []).length > 0 ? `<button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" id="xrh-hv-resolve">解析跳转时间</button>` : ''}
                ${hv.returnTab && hv.returnTab !== 'ai_extract' ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hv-ai="${hv.returnTab}">返回生成页</button>` : ''}
                <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" data-hv-ai="ai_extract">跳到 AI 总结</button>
                ${isExtract || xrhNotePptEnabled(hv) || hv.shareData?.slides?.length ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hv-ppt">${xrhNotePptEnabled(hv) ? '不附 PPT' : '附上 PPT'}</button>` : ''}
                 <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hv-share">分享总结</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hv-saveas">另存为…</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-hv-rename">重命名</button>
              </div>
            </div>
            <div class="xrh-ai-block" style="margin-bottom:0;">
              <div class="xrh-ai-label">已涵盖课次（${selSet.size} / ${playable.length || selSet.size} 节）</div>
              <div class="xrh-ai-ses-grid">${chipsHtml}</div>
            </div>
          </div>
          ${noteTabsHtml}
          <div class="xrh-ai-card xrh-ai-result md-body">${renderMarkdown(hv.content || '', lookup)}</div>
        </div>
      </div>
    `;
  }

  function renderAiHistoryPage() {
    const allHist = [
      ...(state.aiExtract.history || []).map((h) => ({ ...h, kind: 'extract' })),
      ...(state.aiSummary.history || []).map((h) => ({ ...h, kind: 'summary' })),
    ];
    const dirMap = state.courseSaveDirs || {};

    // Detail view for a selected course
    if (state.histSelectedCourseKey) {
      const c = state.courses.find((x) => x.key === state.histSelectedCourseKey);
      if (c) {
        const generated = allHist.filter((h) => h.courseName === c.courseName);
        const genLiveIds = new Set();
        generated.forEach((h) => (h.liveIds || []).forEach((id) => genLiveIds.add(String(id))));
        const playable = [...c.sessions]
          .filter((s) => (s.status === 2 || s.status === 1) && s.primaryId)
          .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));
        const ungenerated = playable.filter((s) => !genLiveIds.has(String(s.primaryId)));
        const saveDir = dirMap[c.courseName] || '';

        const genExtracts = generated.filter((h) => h.kind === 'extract');
        const genSummaries = generated.filter((h) => h.kind === 'summary');
        const bulkMode = Boolean(state.histBulkMode) && generated.length > 0;
        const validKeys = new Set(generated.map((h) => `${h.kind}:${h.id}`));
        const selSet = new Set(bulkMode ? (state.histSelectedIds || []).filter((k) => validKeys.has(k)) : []);
        state.histSelectedIds = [...selSet];

        const renderHistCards = (items, badgeClass, badgeText) => {
          if (items.length === 0) return `<div class="xrh-hm-empty">暂无${badgeText}记录</div>`;
          // Expand multi-lesson records (e.g. "2 节要点") into individual per-lesson cards that open the parent record
          const expanded = [];
          const sessionById = new Map();
          for (const s of c.sessions || []) {
            if (s.primaryId) sessionById.set(String(s.primaryId), s);
            for (const p of getSessionPlayablePeriods(s)) sessionById.set(String(p.id), s);
          }
          for (const h of items) {
            const lids = Array.isArray(h.liveIds) ? h.liveIds.map(String) : [];
            if (lids.length > 1 && !h.xrhCustomTitle) {
              for (const lid of lids) {
                const s = sessionById.get(lid);
                const sLbl = s ? `第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim() : `课时 ${lid}`;
                expanded.push({
                  h,
                  displayTitle: `${c.courseName} · ${sLbl} ${h.kind === 'extract' ? '要点' : '总结'}`,
                  tagText: `合集 · ${lids.length} 节`,
                });
              }
            } else {
              expanded.push({
                h,
                displayTitle: h.title,
                 tagText: lids.length > 1 ? `合集 · ${lids.length} 节` : (lids.length === 1 ? '1 节' : ''),
              });
            }
          }
          return `<div class="xrh-hm-subgrid">${expanded.map(({ h, displayTitle, tagText }) => {
            const key = `${h.kind}:${h.id}`;
            const checked = selSet.has(key);
            return `
            <article class="xrh-hm-item-card ${badgeClass} ${checked ? 'is-selected' : ''} ${bulkMode ? 'is-bulk-selectable' : ''}" ${bulkMode ? `data-hm-card-sel="${escapeHtml(key)}"` : ''}>
              <div class="xrh-hm-item-top">
                ${
                  bulkMode
                    ? `<label class="xrh-hm-check-wrap" title="选择以批量删除">
                         <input type="checkbox" class="xrh-hm-check" data-hm-sel="${escapeHtml(key)}" ${checked ? 'checked' : ''} />
                         <span class="xrh-hm-badge ${badgeClass}">${badgeText}</span>
                       </label>`
                    : `<span class="xrh-hm-badge ${badgeClass}">${badgeText}</span>`
                }
                <span class="xrh-hm-stat">${escapeHtml(tagText)}</span>
              </div>
              <div class="xrh-hm-item-title">${escapeHtml(displayTitle)}</div>
              <div class="xrh-hm-item-actions">
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-view="${escapeHtml(h.id)}" data-hm-kind="${h.kind}">查看</button>
                 <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-saveas="${escapeHtml(h.id)}" data-hm-kind="${h.kind}">另存为…</button>
                 <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" data-hm-rename="${escapeHtml(h.id)}" data-hm-kind="${h.kind}">重命名</button>
                <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-hm-del" data-hm-del="${escapeHtml(h.id)}" data-hm-kind="${h.kind}">删除</button>
              </div>
            </article>`;
          }).join('')}</div>`;
        };

        const ungenCardsHtml = ungenerated.length
          ? `<div class="xrh-hm-subgrid">${ungenerated.map((s) => {
              const lbl = `第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim();
              return `
                <article class="xrh-hm-item-card is-todo">
                  <div class="xrh-hm-item-top">
                    <span class="xrh-hm-badge is-muted">未生成</span>
                  </div>
                  <div class="xrh-hm-item-title is-muted">${escapeHtml(lbl)}</div>
                  <div class="xrh-hm-item-actions">
                    <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-go="${escapeHtml(c.key)}" data-hm-live="${escapeHtml(s.primaryId)}">去生成</button>
                  </div>
                </article>`;
            }).join('')}</div>`
          : `<div class="xrh-hm-empty">全部可回放课次均已生成</div>`;

        return `
          <div class="xrh-hm-detail">
            <div class="xrh-hm-detail-bar">
              <div class="xrh-hm-course-head" style="flex-direction:row;align-items:center;gap:12px;">
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-back="1">&larr; 返回</button>
                <div>
                  <div class="xrh-sg-course-name">${escapeHtml(c.courseName)}</div>
                  <div class="xrh-hm-stat">要点提取 ${genExtracts.length} 条 · 归纳总结 ${genSummaries.length} 条 · 未生成 ${ungenerated.length} 节</div>
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" data-hm-share-import="1">导入分享总结</button><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-share-batch="1">批量导入</button><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-share-export="1">批量分享</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-refresh="1">刷新</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-preview="${escapeHtml(c.key)}">生成预览</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-quota="${escapeHtml(c.key)}">额度预览</button>
                <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-setdir="${escapeHtml(c.courseName)}" title="${escapeHtml(saveDir || '使用全局默认路径')}">默认保存路径</button>
                ${generated.length > 0 && !bulkMode ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-bulk-enter="1">批量删除</button>` : ''}
              </div>
            </div>
            ${
              bulkMode
                ? `<div class="xrh-hm-bulk-bar ${selSet.size > 0 ? 'has-sel' : ''}">
                     <div class="xrh-hm-bulk-left">
                       <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-sel-all="${escapeHtml(c.key)}">${selSet.size === generated.length ? '取消全选' : `全选（${generated.length}）`}</button>
                       ${selSet.size > 0 ? `<button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" data-hm-sel-clear="1">清空</button><span class="xrh-hm-stat">已选 ${selSet.size} 条</span>` : '<span class="xrh-hm-stat">勾选需要删除的记录</span>'}
                     </div>
                     <div class="xrh-hm-bulk-left">
                       ${selSet.size > 0 ? `<button type="button" class="xrh-btn xrh-btn-danger xrh-btn-sm" data-hm-del-bulk="1">删除已选（${selSet.size}）</button>` : ''}
                       <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-bulk-exit="1">取消</button>
                     </div>
                   </div>`
                : ''
            }
            ${saveDir ? `<div class="xrh-hm-dir" style="margin-bottom:12px;">保存至：<code>${escapeHtml(saveDir)}</code></div>` : ''}

            <section class="xrh-sg-card xrh-hm-section">
              <div class="xrh-sg-head">
                <div class="xrh-sg-course-name" style="font-size:14px;">要点提取</div>
                <span class="xrh-hm-stat">${genExtracts.length} 条</span>
              </div>
              ${renderHistCards(genExtracts, 'is-blue', '要点提取')}
            </section>

            <section class="xrh-sg-card xrh-hm-section">
              <div class="xrh-sg-head">
                <div class="xrh-sg-course-name" style="font-size:14px;">归纳总结</div>
                <span class="xrh-hm-stat">${genSummaries.length} 条</span>
              </div>
              ${renderHistCards(genSummaries, 'is-green', '归纳总结')}
            </section>

            <section class="xrh-sg-card xrh-hm-section">
              <div class="xrh-sg-head">
                <div class="xrh-sg-course-name" style="font-size:14px;">未生成</div>
                <span class="xrh-hm-stat">${ungenerated.length} 节</span>
              </div>
              ${ungenCardsHtml}
            </section>
          </div>`;
      }
      state.histSelectedCourseKey = null;
    }

    // Overview: clean 3-column course cards with dual progress bars (要点 blue / 归纳 green)
    const cards = state.courses
      .map((c) => {
        const generated = allHist.filter((h) => h.courseName === c.courseName);
        const extIds = new Set();
        const sumIds = new Set();
        generated.forEach((h) => {
          const targetSet = h.kind === 'extract' ? extIds : sumIds;
          (h.liveIds || []).forEach((id) => targetSet.add(String(id)));
        });
        const playableList = c.sessions.filter((s) => (s.status === 2 || s.status === 1) && s.primaryId);
        const playableCount = playableList.length;
        const extDone = playableList.filter((s) => extIds.has(String(s.primaryId))).length;
        const sumDone = playableList.filter((s) => sumIds.has(String(s.primaryId))).length;
        const extPct = playableCount > 0 ? Math.round((extDone / playableCount) * 100) : 0;
        const sumPct = playableCount > 0 ? Math.round((sumDone / playableCount) * 100) : 0;
        const html = `
          <article class="xrh-course-card xrh-hm-course-card" data-hm-open="${escapeHtml(c.key)}">
            <div class="xrh-card-body">
              <div class="xrh-card-top">
                <div class="xrh-card-head-left">
                  <h2 class="xrh-card-title">${escapeHtml(c.courseName)}</h2>
                </div>
              </div>
              <div class="xrh-hm-dual-bars">
                <div class="xrh-hm-bar-row">
                  <span class="xrh-hm-bar-lbl is-blue">要点</span>
                  <div class="xrh-hm-bar-track"><div class="xrh-hm-bar-fill is-blue" style="width:${extPct}%"></div></div>
                  <span class="xrh-hm-bar-cnt">${extDone}/${playableCount}</span>
                </div>
                <div class="xrh-hm-bar-row">
                  <span class="xrh-hm-bar-lbl is-green">归纳</span>
                  <div class="xrh-hm-bar-track"><div class="xrh-hm-bar-fill is-green" style="width:${sumPct}%"></div></div>
                  <span class="xrh-hm-bar-cnt">${sumDone}/${playableCount}</span>
                </div>
              </div>
            </div>
          </article>`;
        return { html, cnt: extDone + sumDone };
      })
      .sort((a, b) => b.cnt - a.cnt)
      .map((x) => x.html)
      .join('');

    const other = allHist.filter(h => h.shareData && !state.courses.some(c => c.courseName === h.courseName));
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
        <span class="xrh-hm-stat">共 ${allHist.length} 条历史记录 · 切换至此页会自动从本地重新加载</span>
        <div style="display:flex;gap:8px;"><button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" data-hm-share-import="1">导入分享总结</button><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-share-batch="1">批量导入</button><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-share-export="1">批量分享</button><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-refresh="1">刷新</button></div>
      </div>
      ${other.length ? `<section class="xrh-sg-card xrh-hm-section"><div class="xrh-sg-course-name">分享笔记（其他课程）</div>${other.map(h=>`<div class="xrh-hm-row"><span>${escapeHtml(h.courseName)} · ${escapeHtml(h.title)}</span><button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-hm-kind="${h.kind}" data-hm-view="${escapeHtml(h.id)}">查看</button><button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-hm-del" data-hm-kind="${h.kind}" data-hm-del="${escapeHtml(h.id)}">删除</button></div>`).join('')}</section>` : ''}
      <div class="xrh-course-grid">${cards || '<div class="xrh-empty"><p class="xrh-empty-title">暂无课程数据</p></div>'}</div>`;
  }

