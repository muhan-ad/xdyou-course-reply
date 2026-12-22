  // ==================== Visual PPT Panel (Zero CLI!) ====================
  async function loadCoursePptDir() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      state.pptSaveDir = (await invoke('get_course_ppt_dir', { courseName: meta.courseName })) || '';
    } catch {}
  }

  function analyzeVideoFrameForPpt(videoEl) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) return null;
    try {
      const W = 160;
      const H = 90;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(videoEl, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;

      let flatCount = 0;
      let totalPairs = 0;
      let edgeSum = 0;
      const colorSet = new Set();

      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (x % 2 === 0 && y % 2 === 0) {
            colorSet.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
          }
          if (x + 1 < W) {
            const j = i + 4;
            const d = Math.abs(r - data[j]) + Math.abs(g - data[j + 1]) + Math.abs(b - data[j + 2]);
            totalPairs++;
            if (d <= 8) flatCount++;
            edgeSum += d;
          }
        }
      }

      const flatRatio = totalPairs ? flatCount / totalPairs : 0; // Digital PPT has huge flat solid stretches
      const colorSparsity = 1 - Math.min(1, colorSet.size / 650); // PPT uses far fewer quantized colors than classroom
      const score = flatRatio * 0.65 + colorSparsity * 0.35;
      const thumb = canvas.toDataURL('image/jpeg', 0.72);
      return { score, flatRatio, colorCount: colorSet.size, thumb };
    } catch {
      return null;
    }
  }

  function detectPptStreamAndThumbs() {
    const videos = [np.primary, np.secondary].filter(Boolean);
    if (videos.length === 0) return;
    const thumbs = [];
    const scores = [];
    let allReady = true;
    videos.forEach((v, idx) => {
      const res = analyzeVideoFrameForPpt(v);
      if (res) {
        thumbs[idx] = res.thumb;
        scores[idx] = res.score;
      } else {
        allReady = false;
        thumbs[idx] = state.pptStreamThumbs[idx] || '';
        scores[idx] = null;
      }
    });
    state.pptStreamThumbs = thumbs;
    if (scores.length === 2 && scores[0] !== null && scores[1] !== null) {
      state.pptDetectedScores = scores;
      const diff = scores[0] - scores[1];
      if (Math.abs(diff) >= 0.06) {
        state.pptDetectedIdx = diff > 0 ? 0 : 1;
      } else {
        state.pptDetectedIdx = null;
      }
    }
    return allReady;
  }

  function updatePptPreviewCountersInPlace() {
    const selectedCount = state.pptSelectedIds.size;
    const totalCount = state.pptSlides.length;
    const countEl = pptCard.querySelector('#xrhp-ppt-sel-count');
    if (countEl) countEl.textContent = `${selectedCount} / ${totalCount}`;
    const btnDef = pptCard.querySelector('#xrhp-ppt-export-default');
    const btnCus = pptCard.querySelector('#xrhp-ppt-export-custom');
    if (btnDef) btnDef.disabled = selectedCount === 0;
    if (btnCus) btnCus.disabled = selectedCount === 0;
  }

  function toggleSlideSelectedInPlace(id) {
    if (state.pptSelectedIds.has(id)) state.pptSelectedIds.delete(id);
    else state.pptSelectedIds.add(id);
    const checked = state.pptSelectedIds.has(id);
    if (checked && state.pptAiExcludedMap && state.pptAiExcludedMap[id] !== undefined) {
      delete state.pptAiExcludedMap[id];
    }
    const tile = pptCard.querySelector(`.xrhp-slide-tile[data-slide-id="${CSS.escape(id)}"]`);
    if (tile) {
      tile.classList.toggle('is-selected', checked);
      tile.classList.toggle('is-excluded', !checked);
      if (checked) {
        tile.classList.remove('is-ai-excluded');
        tile.querySelector('.xrhp-slide-ai-tag')?.remove();
      }
      const ck = tile.querySelector('.xrhp-slide-check');
      if (ck) ck.innerHTML = checked ? '&#10003;' : '';
    }
    updatePptPreviewCountersInPlace();
  }

  function openSlideLightbox(startIdx) {
    const slides = state.pptSlides;
    if (!slides || slides.length === 0) return;
    let idx = Math.max(0, Math.min(slides.length - 1, startIdx));
    document.getElementById('xrhp-lightbox')?.remove();

    const lb = document.createElement('div');
    lb.id = 'xrhp-lightbox';
    lb.className = 'xrhp-lightbox';

    function renderLb() {
      const s = slides[idx];
      const checked = state.pptSelectedIds.has(s.id);
      lb.innerHTML = `
        <div class="xrhp-lb-top">
          <span>#${idx + 1} / ${slides.length} · ${escapeHtml(s.time_label || '')}${s.is_brief ? ' · 闪现页' : ''}</span>
          <div style="display:flex;gap:8px;">
            <button type="button" id="xrhp-lb-toggle" class="xrhp-btn xrhp-btn-sm ${checked ? 'xrhp-btn-primary' : 'xrhp-btn-secondary'}">${checked ? '已保留（点击排除）' : '已排除（点击保留）'}</button>
            <button type="button" id="xrhp-lb-close" class="xrhp-btn xrhp-btn-sm xrhp-btn-secondary">关闭 (Esc)</button>
          </div>
        </div>
        <div class="xrhp-lb-stage">
          <button type="button" id="xrhp-lb-prev" class="xrhp-lb-nav" ${idx === 0 ? 'disabled' : ''}>‹</button>
          <img id="xrhp-lb-img" src="${s.thumb}" alt="第${idx + 1}页预览" />
          <button type="button" id="xrhp-lb-next" class="xrhp-lb-nav" ${idx === slides.length - 1 ? 'disabled' : ''}>›</button>
        </div>
      `;
      // Load crisp full-resolution PNG from disk asynchronously (replaces low-res grid thumb!)
      const invoke = getInvoke();
      const targetIdx = idx;
      if (invoke && s.path) {
        invoke('read_image_data_url', { path: s.path })
          .then((dataUrl) => {
            if (dataUrl && idx === targetIdx && lb.isConnected) {
              const imgEl = lb.querySelector('#xrhp-lb-img');
              if (imgEl) imgEl.src = dataUrl;
            }
          })
          .catch(() => {});
      }
      lb.querySelector('#xrhp-lb-close')?.addEventListener('click', closeLb);
      lb.querySelector('#xrhp-lb-prev')?.addEventListener('click', () => { if (idx > 0) { idx--; renderLb(); } });
      lb.querySelector('#xrhp-lb-next')?.addEventListener('click', () => { if (idx < slides.length - 1) { idx++; renderLb(); } });
      lb.querySelector('#xrhp-lb-toggle')?.addEventListener('click', () => {
        toggleSlideSelectedInPlace(s.id);
        renderLb();
      });
    }

    function onKey(e) {
      if (e.key === 'Escape') closeLb();
      else if (e.key === 'ArrowLeft' && idx > 0) { idx--; renderLb(); }
      else if (e.key === 'ArrowRight' && idx < slides.length - 1) { idx++; renderLb(); }
    }
    function closeLb() {
      document.removeEventListener('keydown', onKey, true);
      lb.remove();
    }
    lb.addEventListener('click', (e) => {
      if (e.target === lb || e.target.classList.contains('xrhp-lb-stage')) closeLb();
    });
    document.addEventListener('keydown', onKey, true);
    // IMPORTANT: mount inside #xrhp-root so body.xrhp-active > *:not(#xrhp-root) never hides it!
    root.appendChild(lb);
    renderLb();
  }

  function renderPptCard() {
    if (!pptCard) return;
    pptCard.hidden = !state.pptOpen;
    if (!state.pptOpen) return;

    let bodyHtml = '';

    if (state.mp4Loading) {
      bodyHtml = `<div class="xrhp-sub-state">正在读取当前播放器的视频画面…</div>`;
    } else if (state.mp4Error) {
      bodyHtml = `<div class="xrhp-sub-state is-warn">${escapeHtml(state.mp4Error)} <button id="xrhp-ppt-retry" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button" style="margin-left:8px;">重试</button></div>`;
    } else if (state.pptStage === 'extracting') {
      bodyHtml = `
        <div class="xrhp-ppt-progress-box">
          <div class="xrhp-ppt-prog-top">
            <span>${escapeHtml(state.pptStatusMsg || '正在处理视频流…')}</span>
            <strong>${Math.round(state.pptPct)}%</strong>
          </div>
          <div class="xrhp-ppt-prog-bar"><div class="xrhp-ppt-prog-fill" style="width:${Math.min(100, Math.max(0, state.pptPct))}%"></div></div>
        </div>`;
    } else if (state.pptStage === 'preview') {
      const selectedCount = state.pptSelectedIds.size;
      const totalCount = state.pptSlides.length;
      const gridHtml = state.pptSlides
        .map((s, idx) => {
          const checked = state.pptSelectedIds.has(s.id);
          const aiReason = state.pptAiExcludedMap?.[s.id];
          const isAiExcluded = !checked && aiReason !== undefined;
          return `
            <div class="xrhp-slide-tile ${checked ? 'is-selected' : 'is-excluded'} ${isAiExcluded ? 'is-ai-excluded' : ''}" data-slide-id="${escapeHtml(s.id)}" ${isAiExcluded && aiReason ? `title="AI 辅助筛选：${escapeHtml(aiReason)}"` : ''}>
              <div class="xrhp-slide-img-wrap">
                <img src="${s.thumb}" alt="第${idx + 1}页" loading="lazy" />
                <span class="xrhp-slide-check">${checked ? '&#10003;' : ''}</span>
                <button type="button" class="xrhp-slide-zoom" data-zoom-idx="${idx}" title="放大预览">预览</button>
                ${s.is_brief ? '<span class="xrhp-slide-brief-tag">闪现页</span>' : ''}
                ${isAiExcluded ? `<span class="xrhp-slide-ai-tag" title="${escapeHtml(aiReason || 'AI 判定为疑似废页')}">AI 辅助筛选</span>` : ''}
              </div>
              <div class="xrhp-slide-meta">#${idx + 1} · ${escapeHtml(s.time_label || '')}${isAiExcluded && aiReason ? ` · <span class="xrhp-slide-ai-reason">${escapeHtml(aiReason)}</span>` : ''}</div>
            </div>`;
        })
        .join('');

      bodyHtml = `
        <div class="xrhp-ppt-preview-head">
          <span>点击卡片可删去废页，点「预览」放大查看，已选 <strong id="xrhp-ppt-sel-count">${selectedCount} / ${totalCount}</strong> 页</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <button id="xrhp-ppt-run-ai-filter" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button" ${state.pptAiFiltering || totalCount === 0 ? 'disabled' : ''}>${state.pptAiFiltering ? escapeHtml(state.pptAiProgText || 'AI 筛选中…') : '开始进行AI筛选'}</button>
            <button id="xrhp-ppt-ext-export" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button" title="导出一个压缩包供第三方 AI 进行处理" ${totalCount === 0 ? 'disabled' : ''}>导出筛选包</button>
            <button id="xrhp-ppt-ext-import" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button" ${totalCount === 0 ? 'disabled' : ''}>导入筛选结果</button>
            <button id="xrhp-ppt-sel-all" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">全选</button>
            <button id="xrhp-ppt-sel-none" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">清空</button>
          </div>
        </div>
        <div style="font-size:11px;color:#71717a;margin:-4px 0 8px;">提示：「导出筛选包」会导出一个压缩包供第三方 AI 进行处理，处理完成后点「导入筛选结果」即可一键标灰。</div>
        ${state.pptAiFiltering ? `<div id="xrhp-ppt-ai-prog" class="xrhp-ppt-ai-prog">${escapeHtml(state.pptAiProgText || '正在并发识图筛选…')}</div>` : ''}
        ${!state.pptAiFiltering && state.pptAiLastUsage ? `<div class="xrhp-ppt-ai-usage">${escapeHtml(state.pptAiLastUsage)}</div>` : ''}
        <div class="xrhp-ppt-grid">${gridHtml}</div>
        <div class="xrhp-ppt-savepath">保存至：<code>${escapeHtml(state.pptSaveDir || '默认位置')}</code></div>
        <div class="xrhp-ppt-actions">
          <button id="xrhp-ppt-export-default" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" type="button" ${selectedCount === 0 ? 'disabled' : ''}>导出最终 PDF</button>
          <button id="xrhp-ppt-export-custom" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button" ${selectedCount === 0 ? 'disabled' : ''}>另存到…</button>
          <button id="xrhp-ppt-restart" class="xrhp-btn xrhp-btn-ghost xrhp-btn-sm" type="button">重新抽帧</button>
        </div>
        ${state.pptError ? `<div class="xrhp-sub-state is-warn" style="margin-top:10px;">${escapeHtml(state.pptError)}</div>` : ''}`;
    } else if (state.pptStage === 'exporting') {
      bodyHtml = `<div class="xrhp-sub-state">正在合成高清无水印 PDF，请稍候…</div>`;
    } else if (state.pptStage === 'done') {
      bodyHtml = `
        <div class="xrhp-ppt-done">
          <div class="xrhp-ppt-done-txt">导出完成！已保存至：<code>${escapeHtml(state.pptExportedDir || state.pptSaveDir)}</code></div>
          <div class="xrhp-ppt-actions" style="margin-top:10px;">
            <button id="xrhp-ppt-open-folder" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" type="button">打开保存文件夹</button>
            <button id="xrhp-ppt-back-preview" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">返回预览重新筛选</button>
          </div>
        </div>`;
    } else {
      // idle setup panel: single large preview video + 1st/2nd/3rd stream selector (default 2nd = PPT)
      if (state.pptSelectedIdx < 0 || state.pptSelectedIdx >= state.mp4Urls.length) {
        state.pptSelectedIdx = state.mp4Urls.length >= 2 ? 1 : 0;
      }
      const selectorHtml = state.mp4Urls
        .map((_, idx) => {
          const active = idx === state.pptSelectedIdx;
          const base = state.mp4Urls.length >= 2 ? `第 ${idx + 1} 路${idx === 1 ? '（默认 PPT）' : ''}` : '当前画面';
          const isDet = state.pptDetectedIdx === idx && state.mp4Urls.length >= 2;
          return `<button type="button" class="xrhp-ppt-stream-btn ${active ? 'is-active' : ''}" data-stream-idx="${idx}">${escapeHtml(base)}${isDet ? ' · 识别为PPT' : ''}</button>`;
        })
        .join('');

      const mismatch =
        state.mp4Urls.length >= 2 &&
        state.pptDetectedIdx !== null &&
        state.pptDetectedIdx !== state.pptSelectedIdx;
      const detLabel = `第 ${(state.pptDetectedIdx ?? 0) + 1} 路`;
      const selLabel = `第 ${state.pptSelectedIdx + 1} 路`;
      const mismatchBanner = mismatch
        ? `<div class="xrhp-ppt-detect-warn">
             <span>自动识别到「${detLabel}」更可能是 PPT 画面（当前选中「${selLabel}」）</span>
             <button type="button" id="xrhp-ppt-switch-detected" class="xrhp-btn xrhp-btn-sm xrhp-btn-primary">切换到${detLabel}</button>
           </div>`
        : '';

      const curTime = np.primary && Number.isFinite(np.primary.currentTime) ? np.primary.currentTime : 0;
      const selUrl = state.mp4Urls[state.pptSelectedIdx] || '';
      const selThumb = state.pptStreamThumbs[state.pptSelectedIdx] || '';
      const previewCardsHtml = state.mp4Urls.length > 0
        ? `<div class="xrhp-ppt-single-pv">
             ${selThumb
               ? `<img src="${selThumb}" alt="第 ${state.pptSelectedIdx + 1} 路预览" />`
               : `<video class="xrhp-ppt-pv-video" muted playsinline preload="metadata" data-pv-time="${curTime}" src="${escapeHtml(selUrl)}"></video>`}
             <span class="xrhp-ppt-pv-label">当前预览：第 ${state.pptSelectedIdx + 1} 路${state.pptSelectedIdx === 1 ? '（默认 PPT）' : ''}</span>
           </div>`
        : '';

      bodyHtml = `
        ${mismatchBanner}
        ${previewCardsHtml}
        <div class="xrhp-ppt-streams">${selectorHtml || '<span class="xrhp-sub-desc">尚未检测到视频画面，请先播放 1 秒后点刷新。</span>'}</div>
        <div class="xrhp-ppt-opts">
          <label class="xrhp-ppt-check"><input id="xrhp-ppt-keep-brief" type="checkbox" ${state.pptKeepBrief ? 'checked' : ''} /> 保留快速闪现页（防漏页）</label>
          ${state.hasSubtitle ? `<label class="xrhp-ppt-check"><input id="xrhp-ppt-with-vtt" type="checkbox" ${state.pptWithVtt ? 'checked' : ''} /> 同时生成 PPT 与字幕对照笔记</label>` : ''}
        </div>
        <div class="xrhp-ppt-savepath">保存至：<code>${escapeHtml(state.pptSaveDir || '请在左下角设置中配置默认位置')}</code></div>
        <div class="xrhp-ppt-actions">
          <button id="xrhp-ppt-start" class="xrhp-btn xrhp-btn-primary xrhp-btn-sm" type="button" ${state.mp4Urls.length === 0 ? 'disabled' : ''}>开始提取 PPT</button>
          <button id="xrhp-ppt-change-dir" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">修改保存路径</button>
          <button id="xrhp-ppt-retry" class="xrhp-btn xrhp-btn-ghost xrhp-btn-sm" type="button">刷新预览与识别</button>
        </div>
        ${state.pptError ? `<div class="xrhp-sub-state is-warn" style="margin-top:10px;">${escapeHtml(state.pptError)}</div>` : ''}`;
    }

    pptCard.innerHTML = `
      <div class="xrhp-ppt-modal-backdrop" id="xrhp-ppt-backdrop">
        <div class="xrhp-ppt-modal-dialog">
          <div class="xrhp-sub-header">
            <div><h3>提取 PPT</h3></div>
            <button id="xrhp-ppt-close" class="xrhp-btn xrhp-btn-secondary xrhp-btn-sm" type="button">关闭</button>
          </div>
          <div class="xrhp-ppt-modal-body">${bodyHtml}</div>
        </div>
      </div>
    `;

    pptCard.querySelector('#xrhp-ppt-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'xrhp-ppt-backdrop' && state.pptStage !== 'extracting' && state.pptStage !== 'exporting') {
        state.pptOpen = false;
        renderPptCard();
      }
    });
    pptCard.querySelectorAll('.xrhp-ppt-pv-card').forEach((card) => {
      card.addEventListener('click', () => {
        state.pptSelectedIdx = Number(card.dataset.pvIdx) || 0;
        renderPptCard();
      });
    });
    // Seek live fallback preview <video> elements to current playback time so users see the exact frame!
    pptCard.querySelectorAll('.xrhp-ppt-pv-video').forEach((v) => {
      const t = Number(v.dataset.pvTime) || 0;
      const seekOnce = () => {
        if (t > 0 && Number.isFinite(v.duration) && v.duration > 1) {
          try { v.currentTime = Math.min(v.duration - 1, t); } catch {}
        }
      };
      if (v.readyState >= 1) seekOnce();
      else v.addEventListener('loadedmetadata', seekOnce, { once: true });
    });

    pptCard.querySelector('#xrhp-ppt-close')?.addEventListener('click', () => { state.pptOpen = false; renderPptCard(); });
    pptCard.querySelector('#xrhp-ppt-retry')?.addEventListener('click', () => { detectPptStreamAndThumbs(); fetchMp4ForPptPanel(); });
    pptCard.querySelector('#xrhp-ppt-switch-detected')?.addEventListener('click', () => {
      if (state.pptDetectedIdx !== null) {
        state.pptSelectedIdx = state.pptDetectedIdx;
        renderPptCard();
      }
    });
    pptCard.querySelectorAll('.xrhp-ppt-stream-btn').forEach((b) => {
      b.addEventListener('click', () => { state.pptSelectedIdx = Number(b.dataset.streamIdx) || 0; renderPptCard(); });
    });
    pptCard.querySelector('#xrhp-ppt-keep-brief')?.addEventListener('change', (e) => { state.pptKeepBrief = Boolean(e.target.checked); });
    pptCard.querySelector('#xrhp-ppt-ai-filter')?.addEventListener('change', (e) => { state.pptAiFilter = Boolean(e.target.checked); });
    pptCard.querySelector('#xrhp-ppt-with-vtt')?.addEventListener('change', (e) => { state.pptWithVtt = Boolean(e.target.checked); });

    pptCard.querySelector('#xrhp-ppt-change-dir')?.addEventListener('click', async () => {
      const invoke = getInvoke();
      if (!invoke) return;
      const picked = await invoke('pick_default_save_dir').catch(() => null);
      if (picked) {
        await invoke('set_course_ppt_dir', { courseName: meta.courseName, dir: picked }).catch(() => {});
        state.pptSaveDir = picked;
        showToast('已更新本课程默认 PPT 保存路径');
        renderPptCard();
      }
    });

    pptCard.querySelector('#xrhp-ppt-start')?.addEventListener('click', startPptPreview);
    pptCard.querySelector('#xrhp-ppt-restart')?.addEventListener('click', () => { state.pptStage = 'idle'; state.pptError = ''; renderPptCard(); });
    pptCard.querySelector('#xrhp-ppt-back-preview')?.addEventListener('click', () => { state.pptStage = 'preview'; renderPptCard(); });

    pptCard.querySelectorAll('.xrhp-slide-zoom').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openSlideLightbox(Number(btn.dataset.zoomIdx) || 0);
      });
    });
    pptCard.querySelectorAll('.xrhp-slide-tile').forEach((tile) => {
      tile.addEventListener('click', (e) => {
        if (e.target.closest('.xrhp-slide-zoom')) return;
        toggleSlideSelectedInPlace(tile.dataset.slideId);
      });
    });
    pptCard.querySelector('#xrhp-ppt-run-ai-filter')?.addEventListener('click', runAiFilterOnPreviewSlides);
    pptCard.querySelector('#xrhp-ppt-ext-export')?.addEventListener('click', async () => {
      const invoke = getInvoke();
      if (!invoke) return;
      const slidePaths = state.pptSlides.map((s) => s.path || s.filePath || '').filter(Boolean);
      if (slidePaths.length === 0) {
        showToast('未找到可导出的截图');
        return;
      }
      try {
        const res = await invoke('export_ppt_filter_pack', {
          suggestedName: `${sanitizeFilename(meta.courseName)}-${getCurrentFileLabel()}-PPT筛选包.zip`,
          courseName: meta.courseName,
          slidePaths,
        });
        if (res?.ok) showToast(res.message || '导出外部 AI 筛选包成功');
      } catch (err) {
        showToast(`导出筛选包失败：${err}`);
      }
    });
    pptCard.querySelector('#xrhp-ppt-ext-import')?.addEventListener('click', async () => {
      const invoke = getInvoke();
      if (!invoke) return;
      try {
        const data = await invoke('pick_and_read_ppt_filter_result');
        if (!data) return;
        const excl = Array.isArray(data.exclude) ? data.exclude : [];
        const reasons = data.reasons || {};
        let marked = 0;
        excl.forEach((n) => {
          const idx = Number(n);
          const s = state.pptSlides[idx];
          if (!s) return;
          state.pptAiExcludedMap[s.id] = String(reasons[String(idx)] || '外部 AI 判定废页');
          if (state.pptSelectedIds.has(s.id)) {
            state.pptSelectedIds.delete(s.id);
            marked++;
          }
        });
        renderPptCard();
        showToast(`已导入外部 AI 筛选结果：标灰 ${excl.length} 张（取消勾选 ${marked} 张）`);
      } catch (err) {
        showToast(`导入筛选结果失败：${err}`);
      }
    });
    pptCard.querySelector('#xrhp-ppt-sel-all')?.addEventListener('click', () => {
      state.pptSelectedIds = new Set(state.pptSlides.map((s) => s.id));
      state.pptAiExcludedMap = {};
      pptCard.querySelectorAll('.xrhp-slide-tile').forEach((t) => {
        t.classList.add('is-selected');
        t.classList.remove('is-excluded', 'is-ai-excluded');
        t.querySelector('.xrhp-slide-ai-tag')?.remove();
        const ck = t.querySelector('.xrhp-slide-check');
        if (ck) ck.innerHTML = '&#10003;';
      });
      updatePptPreviewCountersInPlace();
    });
    pptCard.querySelector('#xrhp-ppt-sel-none')?.addEventListener('click', () => {
      state.pptSelectedIds = new Set();
      pptCard.querySelectorAll('.xrhp-slide-tile').forEach((t) => {
        t.classList.remove('is-selected');
        t.classList.add('is-excluded');
        const ck = t.querySelector('.xrhp-slide-check');
        if (ck) ck.innerHTML = '';
      });
      updatePptPreviewCountersInPlace();
    });
    pptCard.querySelector('#xrhp-ppt-export-default')?.addEventListener('click', () => exportSelectedSlides(false));
    pptCard.querySelector('#xrhp-ppt-export-custom')?.addEventListener('click', () => exportSelectedSlides(true));
    pptCard.querySelector('#xrhp-ppt-open-folder')?.addEventListener('click', () => {
      const target = state.pptExportedDir || state.pptSaveDir;
      if (target) getInvoke()?.('open_folder', { path: target }).catch(() => {});
    });
  }

  async function runAiFilterOnPreviewSlides() {
    const invoke = getInvoke();
    if (!invoke || state.pptAiFiltering || !state.pptSlides || state.pptSlides.length === 0) return;
    const slidePaths = state.pptSlides.map((s) => s.path || s.filePath || '').filter(Boolean);
    if (slidePaths.length === 0) {
      showToast('未找到可供 AI 识别的课件图片路径');
      return;
    }
    if (slidePaths.length > 80) {
      const batches = Math.ceil(slidePaths.length / 6);
      const ok = window.confirm(
        `当前共有 ${slidePaths.length} 张截图（预计分 ${batches} 批发送给识图模型），数量较多可能是因为 PPT 内嵌视频或高频切页。确认继续全部发送吗？`
      );
      if (!ok) return;
    }

    state.pptAiFiltering = true;
    state.pptAiProgText = `AI 筛选中… 0 / ${slidePaths.length} 张`;
    state.pptAiLastUsage = null;
    state.pptError = '';
    renderPptCard();

    const markExcludedBatch = (indices, reasonsObj) => {
      let changed = false;
      (indices || []).forEach((idx) => {
        const s = state.pptSlides[idx];
        if (!s) return;
        const r = String(reasonsObj?.[String(idx)] || '疑似非课件页');
        state.pptAiExcludedMap[s.id] = r;
        if (state.pptSelectedIds.has(s.id)) {
          state.pptSelectedIds.delete(s.id);
        }
        const tile = pptCard.querySelector(`.xrhp-slide-tile[data-slide-id="${CSS.escape(s.id)}"]`);
        if (tile) {
          tile.classList.remove('is-selected');
          tile.classList.add('is-excluded', 'is-ai-excluded');
          tile.setAttribute('title', `AI 辅助筛选：${r}`);
          const ck = tile.querySelector('.xrhp-slide-check');
          if (ck) ck.innerHTML = '';
          if (!tile.querySelector('.xrhp-slide-ai-tag')) {
            const wrap = tile.querySelector('.xrhp-slide-img-wrap');
            if (wrap) {
              const tag = document.createElement('span');
              tag.className = 'xrhp-slide-ai-tag';
              tag.textContent = 'AI 辅助筛选';
              tag.title = r;
              wrap.appendChild(tag);
            }
          }
        }
        changed = true;
      });
      if (changed) updatePptPreviewCountersInPlace();
    };

    const listen = getListen();
    let unlisten = null;
    if (listen) {
      try {
        unlisten = await listen('ppt-ai-progress', (ev) => {
          const p = ev?.payload || {};
          state.pptAiProgText = `AI 筛选中… ${p.done || 0} / ${p.total || slidePaths.length} 张 · 已标灰 ${p.excludedCount || 0} 张`;
          const btn = pptCard.querySelector('#xrhp-ppt-run-ai-filter');
          const bar = pptCard.querySelector('#xrhp-ppt-ai-prog');
          if (btn) btn.textContent = state.pptAiProgText;
          if (bar) bar.textContent = state.pptAiProgText;
          markExcludedBatch(p.batchExcluded, p.batchReasons);
        });
      } catch {}
    }

    try {
      const fRes = await invoke('ai_filter_ppt_slides', { slides: slidePaths });
      if (fRes?.usage && (fRes.usage.promptTokens > 0 || fRes.usage.completionTokens > 0)) {
        const u = fRes.usage;
        const sec = ((u.durationMs || 0) / 1000).toFixed(1);
        state.pptAiLastUsage = `本次识图：${u.imageCount || slidePaths.length} 张 · 输入 ${u.promptTokens} · 输出 ${u.completionTokens}${u.cachedTokens ? ` · 缓存 ${u.cachedTokens}` : ''} tokens · 耗时 ${sec}s（模型：${u.model || '-'}）`;
      }
      if (fRes?.ok && Array.isArray(fRes.excludedIndices) && fRes.excludedIndices.length > 0) {
        markExcludedBatch(fRes.excludedIndices, fRes.reasons || {});
        showToast(`AI 辅助筛选已标灰 ${fRes.excludedIndices.length} 张疑似废页，可点击任意卡片恢复`);
      } else if (!fRes?.ok && fRes?.error) {
        state.pptError = fRes.error;
        showToast(fRes.error);
      } else {
        showToast('AI 筛选完成，未发现明显废页');
      }
    } catch (fe) {
      state.pptError = `AI 筛选失败：${fe}`;
      showToast(state.pptError);
    } finally {
      if (typeof unlisten === 'function') unlisten();
      state.pptAiFiltering = false;
      state.pptAiProgText = '';
      renderPptCard();
    }
  }

  async function startPptPreview() {
    const invoke = getInvoke();
    const mp4Url = state.mp4Urls[state.pptSelectedIdx] || state.mp4Urls[0] || '';
    if (!invoke || !mp4Url) return;

    state.pptStage = 'extracting';
    state.pptPct = 0;
    state.pptStatusMsg = '正在准备提取…';
    state.pptError = '';
    renderPptCard();

    const listen = getListen();
    let unlisten = null;
    if (listen) {
      try {
        unlisten = await listen('ppt-progress', (ev) => {
          const p = ev?.payload || {};
          state.pptPct = Number(p.pct) || state.pptPct;
          state.pptStatusMsg = p.msg || state.pptStatusMsg;
          const bar = pptCard.querySelector('.xrhp-ppt-prog-fill');
          const txt = pptCard.querySelector('.xrhp-ppt-prog-top span');
          const pctEl = pptCard.querySelector('.xrhp-ppt-prog-top strong');
          if (bar) bar.style.width = `${Math.min(100, Math.max(0, state.pptPct))}%`;
          if (txt) txt.textContent = state.pptStatusMsg;
          if (pctEl) pctEl.textContent = `${Math.round(state.pptPct)}%`;
        });
      } catch {}
    }

    try {
      const label = getCurrentFileLabel() || '当前课次';
      const liveId = String(meta.liveId || Date.now());
      // Run via persistent Rust background PPT batch so exiting the player page NEVER cancels it!
      let bgUnlisten = null;
      if (listen) {
        try {
          bgUnlisten = await listen('bg-ppt-status', (ev) => {
            const st = ev?.payload;
            const it = (st?.items || []).find((x) => String(x.liveId) === liveId) || st?.items?.[0];
            if (!it) return;
            state.pptPct = Number(it.pct) || state.pptPct;
            state.pptStatusMsg = it.msg || state.pptStatusMsg;
            const bar = pptCard.querySelector('.xrhp-ppt-prog-fill');
            const txt = pptCard.querySelector('.xrhp-ppt-prog-top span');
            const pctEl = pptCard.querySelector('.xrhp-ppt-prog-top strong');
            if (bar) bar.style.width = `${Math.min(100, Math.max(0, state.pptPct))}%`;
            if (txt) txt.textContent = state.pptStatusMsg;
            if (pctEl) pctEl.textContent = `${Math.round(state.pptPct)}%`;
          });
        } catch {}
      }
      await invoke('start_bg_ppt_batch', {
        courseName: meta.courseName || '课程',
        accountKey: meta.accountKey || null,
        keepBrief: state.pptKeepBrief,
        items: [{ liveId, label, mp4Url }],
      });
      showToast('已转入后台提取 PPT（可在「PPT 提取」查看）');
      // Wait for this background task to finish so preview opens automatically if still on this page
      const finalItem = await new Promise((resolve) => {
        const timer = setInterval(async () => {
          try {
            const st = await invoke('get_bg_ppt_status');
            const it = (st?.items || []).find((x) => String(x.liveId) === liveId) || st?.items?.[0];
            if (!st?.running || (it && (it.status === 'done' || it.status === 'error' || it.status === 'cancelled'))) {
              clearInterval(timer);
              resolve(it || null);
            }
          } catch {
            clearInterval(timer);
            resolve(null);
          }
        }, 800);
      });
      if (typeof bgUnlisten === 'function') bgUnlisten();
      if (finalItem?.status === 'done' && finalItem.manifestPath) {
        const manifest = await invoke('load_ppt_manifest', { manifestPath: finalItem.manifestPath }).catch(() => null);
        state.pptManifestPath = finalItem.manifestPath;
        state.pptSlides = Array.isArray(manifest?.slides) ? manifest.slides : [];
        state.pptAiExcludedMap = {};
        state.pptSelectedIds = new Set(state.pptSlides.filter((s) => !s.is_brief).map((s) => s.id));
        if (state.pptSelectedIds.size === 0) state.pptSelectedIds = new Set(state.pptSlides.map((s) => s.id));
        state.pptStage = 'preview';
      } else {
        state.pptStage = 'idle';
        state.pptError = finalItem?.error || (finalItem?.status === 'cancelled' ? '已取消' : '提取失败，请检查 Python 依赖是否已安装。');
      }
    } catch (err) {
      state.pptStage = 'idle';
      state.pptError = String(err);
    } finally {
      if (typeof unlisten === 'function') unlisten();
      renderPptCard();
    }
  }

  async function exportSelectedSlides(customPick) {
    const invoke = getInvoke();
    if (!invoke || !state.pptManifestPath || state.pptSelectedIds.size === 0) return;

    state.pptStage = 'exporting';
    state.pptError = '';
    renderPptCard();

    try {
      const baseName = sanitizeFilename(`${meta.courseName}-${getCurrentFileLabel()}`);
      const resp = await invoke('export_ppt_from_selection', {
        courseName: meta.courseName,
        manifestPath: state.pptManifestPath,
        selectedIds: Array.from(state.pptSelectedIds),
        outputName: baseName,
        customPick: Boolean(customPick),
        vttContent: state.pptWithVtt && state.hasSubtitle ? state.rawVtt : null,
      });
      if (resp?.ok) {
        if (resp.outDir) {
          state.pptExportedDir = resp.outDir;
          // Sync updated per-course default path in UI!
          state.pptSaveDir = resp.outDir;
        }
        state.pptExportedPdf = resp.pdfPath || '';
        state.pptStage = 'done';
        showToast(customPick ? '已导出并更新本课程默认保存路径' : 'PPT PDF 导出完成');
      } else if (resp?.error === 'cancelled') {
        state.pptStage = 'preview';
      } else {
        state.pptStage = 'preview';
        state.pptError = resp?.error || 'PDF 导出失败';
      }
    } catch (err) {
      state.pptStage = 'preview';
      state.pptError = String(err);
    }
    renderPptCard();
  }

