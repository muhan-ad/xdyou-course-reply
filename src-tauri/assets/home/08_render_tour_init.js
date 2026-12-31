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

    const aiScrollOn = state.activeTab === 'ai_extract' || state.activeTab === 'ai_summary';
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

    bindEvents();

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

  function showTourAuthorNoteModal() {
    document.getElementById('xrh-tour-author-modal')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'xrh-tour-author-modal';
    wrap.className = 'xrh-alert-backdrop';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483650;background:rgba(9,9,11,0.52);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px;';
    wrap.innerHTML = `
      <div class="xrh-alert-dialog" role="dialog" aria-modal="true" style="width:540px;max-width:92vw;background:#ffffff;border:1px solid #e4e4e7;border-radius:16px;padding:28px 30px 24px;box-shadow:0 28px 70px rgba(9,9,11,0.28),0 6px 18px rgba(9,9,11,0.10);color:#09090b;">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
          <div style="width:36px;height:36px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe;color:#2563eb;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;flex-shrink:0;">慕</div>
          <div>
            <div style="font-size:18px;font-weight:700;color:#09090b;letter-spacing:-0.02em;line-height:1.2;">慕寒说：</div>
            <div style="font-size:12px;color:#71717a;margin-top:2px;">来自开发者的一点使用建议</div>
          </div>
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;font-size:14px;line-height:1.78;color:#18181b;display:flex;flex-direction:column;gap:10px;">
          <p style="margin:0;">应用基于西电智课平台搭建，最核心最实用的功能就是根据字幕自动总结课程内容，以及PPT提取。</p>
          <p style="margin:0;">应用还提供了多账号登录的功能，也就是说你可以借学长学姐的账号，提前分析一下课程重点、考点，或者你觉得哪个老师水平比较高上课划重点比较多，也可以借一下同学的账号，当然课程要求这种视具体老师而定。</p>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:18px;">
          <button type="button" id="xrh-tour-author-ok" class="xrh-btn xrh-btn-primary" style="min-width:110px;">我知道了</button>
        </div>
      </div>
    `;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('#xrh-tour-author-ok')?.addEventListener('click', close);
    document.body.appendChild(wrap);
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
        showTourAuthorNoteModal();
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
          await getInvoke()?.('delete_ppt_history', { id, accountKey: state.accountKey }).catch(() => {});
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
        if (resp?.ok) showToast(`已导出 PDF 至：${resp.pdfPath || resp.dir || '默认位置'}`, 'success');
        else showToast(resp?.error || '导出失败', 'error');
      } catch (err) {
        showToast(`导出失败：${err}`, 'error');
      }
    });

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
          const res = await invoke('save_text_file', { filename: fname, content: resp.vtt, customPick: true });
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
          if (mod.running) {
            showToast('当前有任务正在生成，暂不可切换预览', 'info');
            return;
          }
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
          mod.resultMd = hit.content;
          mod.reasoningMd = '';
          mod.previewHidden = false;
          render();
        });
      });
      root.querySelector(`#xrh-ai-run-${kind}`)?.addEventListener('click', () => {
        if (kind === 'extract') runAiExtractTask();
        else runAiSummaryTask();
      });
      root.querySelector(`#xrh-ai-cancel-${kind}`)?.addEventListener('click', () => {
        mod.cancelled = true;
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
      root.querySelector(`#xrh-ai-export-${kind}`)?.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === mod.courseKey);
        const name = `${sanitizeFilename(c?.courseName || '课程')}_${kind === 'extract' ? 'AI要点提取' : '字幕归纳总结'}.md`;
        downloadMarkdown(name, mod.resultMd);
      });
      root.querySelector(`#xrh-ai-export-as-${kind}`)?.addEventListener('click', () => {
        const c = state.courses.find((x) => x.key === mod.courseKey);
        const name = `${sanitizeFilename(c?.courseName || '课程')}_${kind === 'extract' ? 'AI要点提取' : '字幕归纳总结'}.md`;
        const invoke = getInvoke();
        if (invoke) {
          invoke('save_text_file', { filename: name, content: mod.resultMd, customPick: true })
            .then((res) => { if (res?.ok && res.message) showToast(res.message, 'success'); })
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
            content: resolved,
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
    root.querySelector('#xrh-hv-saveas')?.addEventListener('click', () => {
      const hv = state.histViewer;
      if (!hv) return;
      const fname = `${sanitizeFilename(hv.title || hv.courseName || '历史记录')}.md`;
      getInvoke()?.('save_text_file', { filename: fname, content: hv.content || '', customPick: true })
        .then((res) => { if (res?.ok && res.message) showToast(res.message, 'success'); })
        .catch(() => {});
    });
    root.querySelectorAll('[data-hm-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hmView;
        const k = btn.dataset.hmKind;
        const m = k === 'extract' ? state.aiExtract : state.aiSummary;
        const item = (m.history || []).find((h) => h.id === id);
        if (item) {
          // Completely isolated viewer state — NEVER mutates state.aiExtract or state.aiSummary!
          state.histViewer = {
            id: item.id,
            kind: k,
            courseName: item.courseName,
            title: item.title,
            content: item.content,
            liveIds: Array.isArray(item.liveIds) ? item.liveIds.map(String) : [],
          };
          state.activeTab = 'ai_history_view';
          render();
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
          const fname = `${sanitizeFilename(item.title)}.md`;
          getInvoke()?.('save_text_file', { filename: fname, content: item.content, customPick: true })
            .then((res) => { if (res?.ok && res.message) showToast(res.message, 'success'); })
            .catch(() => {});
        }
      });
    });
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
        state.aiExtract.tags[cb.dataset.aiTag] = Boolean(cb.checked);
      });
    });
    root.querySelector('#xrh-ai-custom')?.addEventListener('input', (e) => {
      state.aiExtract.customPrompt = e.target.value;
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
    const curTab = state.activeTab === 'ai_summary' ? 'ai_summary' : state.activeTab === 'ai_history_view' ? 'ai_history_view' : 'ai_extract';
    const curMod = curTab === 'ai_summary' ? state.aiSummary : state.aiExtract;
    try {
      sessionStorage.setItem('xrh_restore_ai_state', JSON.stringify({
        activeTab: curTab,
        courseKey: curMod.courseKey || '',
        selectedIds: curMod.selectedIds || [],
        focusedTaskId: curMod.focusedTaskId || null,
        activeHistoryId: curMod.activeHistoryId || null,
        histViewer: curTab === 'ai_history_view' ? state.histViewer : null,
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
  });

  document.addEventListener('click', (e) => {
    if (state.semesterDropdownOpen && !e.target.closest('.xrh-dd')) {
      state.semesterDropdownOpen = false;
      render();
    }
  });

  window.addEventListener('xrh-accounts-changed', async () => {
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
          state.histViewer = restoreSaved.histViewer;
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
