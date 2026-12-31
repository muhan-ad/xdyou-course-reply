  // ==================== Rendering ====================
  const root = document.createElement('div');
  root.id = 'xrh-root';
  document.body.insertBefore(root, document.body.firstChild);
  document.body.classList.add('xrh-active');

  function updateProgressOnly() {
    const fill = root.querySelector('.xrh-progress-fill');
    const txt = root.querySelector('.xrh-progress-text');
    const pct = state.progressTotal ? Math.round((state.progressDone / state.progressTotal) * 100) : 0;
    if (fill) fill.style.width = `${pct}%`;
    if (txt) txt.textContent = `正在扫描第 ${state.progressDone} / ${state.progressTotal} 周课程 (${pct}%)`;
  }

  function renderSemesterDropdown() {
    const list = state.visibleSemesters.length > 0 ? state.visibleSemesters : state.allSemesters;
    const current = list.find((s) => s.value === state.currentSemesterId) || list[0];
    const itemsHtml = list
      .map(
        (s) => `
        <button type="button" class="xrh-dd-item ${s.value === state.currentSemesterId ? 'is-active' : ''}" data-sem-val="${escapeHtml(s.value)}">
          <span>${escapeHtml(s.label)}</span>
          ${s.value === state.currentSemesterId ? '<span class="xrh-dd-check">&#10003;</span>' : ''}
        </button>`
      )
      .join('');

    return `
      <div class="xrh-dd">
        <button id="xrh-dd-trigger" class="xrh-dd-trigger ${state.semesterDropdownOpen ? 'is-open' : ''}" type="button">
          <span>${escapeHtml(current?.label || '选择学期')}</span>
          <span class="xrh-dd-caret">&#9662;</span>
        </button>
        ${state.semesterDropdownOpen ? `<div class="xrh-dd-menu">${itemsHtml}${state.semesterFiltering ? '<div class="xrh-dd-foot">正在过滤空学期…</div>' : ''}</div>` : ''}
      </div>
    `;
  }

  // Crisp Lucide outline icons (16×16 stroke=1.75)
  const ICONS = {
    brand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="15" x="2" y="7" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>',
    playFill: '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>',
    sparkles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>',
    fileText: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
    captions: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="14" x="3" y="5" rx="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>',
  };

  function renderLeftSidebar() {
    const nonCourseCount = state.nonCourses.length;
    const avatarChar = (state.accountLabel || '我').trim().charAt(0).toUpperCase();
    return `
      <aside class="xrh-left-nav">
        <div class="xrh-left-brand">
          <span class="xrh-brand-icon">${ICONS.brand}</span>
          <span>西电课程回放</span>
        </div>
        <nav class="xrh-left-menu">
          <div class="xrh-nav-group-label">工作台</div>
          <button class="xrh-nav-item ${state.activeTab === 'courses' ? 'is-active' : ''}" data-nav-tab="courses" type="button">
            <span class="xrh-nav-main">${ICONS.play}<span>课程回放</span></span>
            <span class="xrh-nav-count">${state.courses.length}</span>
          </button>
          <div class="xrh-nav-group-label">智能工具</div>
          <button class="xrh-nav-item ${state.activeTab === 'ai_extract' || state.activeTab === 'ai_summary' ? 'is-active' : ''}" data-nav-tab="ai_extract" type="button">
            <span class="xrh-nav-main">${ICONS.sparkles}<span>AI 总结与提取</span></span>
          </button>
          <button class="xrh-nav-item ${state.activeTab === 'sub_gen' ? 'is-active' : ''}" data-nav-tab="sub_gen" type="button">
            <span class="xrh-nav-main">${ICONS.captions}<span>字幕生成</span></span>
          </button>
          <button class="xrh-nav-item ${state.activeTab === 'ppt_hub' ? 'is-active' : ''}" data-nav-tab="ppt_hub" type="button">
            <span class="xrh-nav-main"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/></svg><span>PPT 提取</span></span>
          </button>
          <div class="xrh-nav-group-label">数据</div>
          <button id="xrh-refresh-btn" class="xrh-nav-item" type="button" ${state.loading ? 'disabled' : ''}>
            <span class="xrh-nav-main">${ICONS.refresh}<span>${state.loading ? '正在同步…' : '刷新全部周次'}</span></span>
          </button>
        </nav>
        <div class="xrh-left-footer">
          ${
            state.accountLabel
              ? `<button id="xrh-switch-acct-btn" class="xrh-acct-card-nav" type="button" title="切换账号">
                  <span class="xrh-acct-avatar">${escapeHtml(avatarChar)}</span>
                  <span class="xrh-acct-name">${escapeHtml(state.accountLabel)}</span>
                  <span class="xrh-acct-switch-tag">切换</span>
                </button>`
              : ''
          }
          <button id="xrh-open-settings" class="xrh-nav-item" type="button">
            <span class="xrh-nav-main">${ICONS.settings}<span>设置</span></span>
          </button>
        </div>
      </aside>
    `;
  }

  let toastTimer = null;
  function showToast(msg, type = 'success') {
    if (!msg) return;
    if (type === 'error') {
      try {
        getInvoke()?.('append_log', {
          level: 'ERROR',
          source: 'toast',
          context: state.activeTab || 'home',
          message: String(msg),
        }).catch(() => {});
      } catch {}
    }
    document.getElementById('xrh-toast-box')?.remove();
    const t = document.createElement('div');
    t.id = 'xrh-toast-box';
    t.className = `xrh-toast-pop is-${type}`;
    t.innerHTML = `
      <span class="xrh-toast-dot"></span>
      <span class="xrh-toast-msg">${escapeHtml(msg)}</span>
      <button type="button" class="xrh-toast-close" aria-label="关闭">&times;</button>
    `;
    const dismiss = () => {
      t.classList.add('is-leaving');
      setTimeout(() => t.remove(), 180);
    };
    t.querySelector('.xrh-toast-close')?.addEventListener('click', dismiss);
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(dismiss, 4500);
  }

  function renderAiHeaderTabs() {
    const isHist = state.activeTab === 'ai_history' || state.activeTab === 'ai_history_view';
    return `<div class="xrh-filter-group">
      <button class="xrh-filter-btn ${state.activeTab === 'ai_extract' ? 'is-active' : ''}" data-nav-tab="ai_extract" type="button">要点提取</button>
      <button class="xrh-filter-btn ${state.activeTab === 'ai_summary' ? 'is-active' : ''}" data-nav-tab="ai_summary" type="button">字幕归纳总结</button>
      <button class="xrh-filter-btn ${isHist ? 'is-active' : ''}" data-nav-tab="ai_history" type="button">历史管理</button>
    </div>`;
  }

  function renderHeader() {
    const titles = {
      courses: state.selectedCourseKey ? '课程目录' : '课程回放',
      ai_extract: 'AI 总结与提取',
      ai_summary: 'AI 总结与提取',
      ai_history: 'AI 历史管理',
      ai_history_view: 'AI 历史查看',
      sub_gen: '字幕生成',
      ppt_hub: 'PPT 提取',
    };
    const isAi = state.activeTab === 'ai_extract' || state.activeTab === 'ai_summary' || state.activeTab === 'ai_history' || state.activeTab === 'ai_history_view';
    const pptHeaderTabs = state.activeTab === 'ppt_hub'
      ? `<div class="xrh-filter-group">
           <button class="xrh-filter-btn ${state.pptHub.subTab !== 'history' ? 'is-active' : ''}" data-ppt-subtab="extract" type="button">批量提取</button>
           <button class="xrh-filter-btn ${state.pptHub.subTab === 'history' ? 'is-active' : ''}" data-ppt-subtab="history" type="button">历史管理</button>
         </div>`
      : '';
    const rightHtml =
      state.activeTab === 'courses'
        ? renderSemesterDropdown()
        : isAi
          ? `<div style="display:flex;align-items:center;gap:10px;">${renderSemesterDropdown()}${renderAiHeaderTabs()}</div>`
          : state.activeTab === 'ppt_hub'
            ? `<div style="display:flex;align-items:center;gap:10px;">${renderSemesterDropdown()}${pptHeaderTabs}</div>`
            : '';
    return `
      <header class="xrh-header">
        <div class="xrh-brand">
          <h1 class="xrh-title">${titles[state.activeTab] || '课程回放'}</h1>
        </div>
        <div class="xrh-header-actions">${rightHtml}</div>
      </header>
    `;
  }

  function renderStats() {
    const { totalCourses, totalSessions, replaySessions, upcomingSessions } = state.stats;
    return `
      <div class="xrh-stats-bar">
        <div class="xrh-stat-cell">
          <div class="xrh-stat-meta"><span class="xrh-stat-label">本学期课程</span><span class="xrh-stat-ico">${ICONS.book}</span></div>
          <span class="xrh-stat-value">${totalCourses}</span>
        </div>
        <div class="xrh-stat-cell">
          <div class="xrh-stat-meta"><span class="xrh-stat-label">总课时场次</span><span class="xrh-stat-ico">${ICONS.calendar}</span></div>
          <span class="xrh-stat-value">${totalSessions}</span>
        </div>
        <div class="xrh-stat-cell">
          <div class="xrh-stat-meta"><span class="xrh-stat-label">可观看回放</span><span class="xrh-stat-ico is-blue">${ICONS.check}</span></div>
          <span class="xrh-stat-value is-blue">${replaySessions}</span>
        </div>
        <div class="xrh-stat-cell">
          <div class="xrh-stat-meta"><span class="xrh-stat-label">尚未开始</span><span class="xrh-stat-ico">${ICONS.clock}</span></div>
          <span class="xrh-stat-value">${upcomingSessions}</span>
        </div>
      </div>
    `;
  }

  function renderToolbar() {
    return `
      <div class="xrh-toolbar">
        <div class="xrh-search-wrap">
          <span class="xrh-search-ico">${ICONS.search}</span>
          <input id="xrh-search" class="xrh-search" type="search" placeholder="搜索课程名或教室…" value="${escapeHtml(state.searchQuery)}" />
        </div>
        <div class="xrh-filter-group">
          <button class="xrh-filter-btn ${state.statusFilter === 'all' ? 'is-active' : ''}" data-filter="all">全部</button>
          <button class="xrh-filter-btn ${state.statusFilter === 'replay' ? 'is-active' : ''}" data-filter="replay">可回放</button>
          <button class="xrh-filter-btn ${state.statusFilter === 'upcoming' ? 'is-active' : ''}" data-filter="upcoming">未开始</button>
        </div>
      </div>
    `;
  }

  function getFilteredCourses() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.courses.filter((c) => {
      if (state.statusFilter === 'replay' && c.replayCount === 0) return false;
      if (state.statusFilter === 'upcoming' && c.upcomingCount === 0) return false;
      if (!q) return true;
      return [c.courseName, ...c.sessions.map((s) => s.place)].join(' ').toLowerCase().includes(q);
    });
  }

  async function loadWatchProgress() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const map = await invoke('load_watch_progress', { accountKey: state.accountKey });
      if (map && typeof map === 'object') state.watchProgressMap = map;
    } catch {}
  }

  function formatShortTime(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function renderCourseGrid() {
    const courses = getFilteredCourses();
    if (courses.length === 0) return `<div class="xrh-empty"><p class="xrh-empty-title">没有找到符合条件的课程</p></div>`;
    return `<div class="xrh-course-grid">${courses
      .map((c) => {
        const replayPct = Math.round((c.replayCount / (c.sessions.length || 1)) * 100);
        const latest = c.latestReplay;
        const wp = state.watchProgressMap[c.courseName];
        const hasResume = Boolean(wp && wp.liveId);
        const wpDur = hasResume ? Math.max(0, Math.floor(Number(wp.duration) || 0)) : 0;
        const rawResumeSec = hasResume ? Math.max(0, Math.floor(Number(wp.seconds) || 0)) : 0;
        const wpFinished = hasResume && wpDur > 30 && rawResumeSec >= wpDur - 10;
        const resumeLiveId = hasResume ? String(wp.liveId) : latest ? String(latest.primaryId) : '';
        const resumeSec = wpFinished ? 0 : rawResumeSec;
        const infoLine = hasResume
          ? wpFinished
            ? `上次已看完 · ${escapeHtml(wp.shortTitle || '')}`
            : `${escapeHtml(wp.shortTitle || '')} · ${formatShortTime(resumeSec)}`
          : latest
            ? `第${latest.week}周 ${escapeHtml(latest.dateStr)} ${escapeHtml(latest.weekDayLabel)}`
            : '暂无可回放课时';
        return `
          <article class="xrh-course-card" data-course-key="${escapeHtml(c.key)}" style="--xrh-accent:${c.color}">
            <div class="xrh-card-body">
              <div class="xrh-card-top">
                <div class="xrh-card-head-left">
                  <h2 class="xrh-card-title">${escapeHtml(c.courseName)}</h2>
                </div>
              </div>
              <div class="xrh-card-progress-row">
                <div class="xrh-mini-bar"><div class="xrh-mini-bar-fill" style="width:${replayPct}%"></div></div>
                <span class="xrh-pct-txt">${replayPct}%</span>
              </div>
              <div class="xrh-latest-info ${!hasResume && !latest ? 'xrh-muted' : ''}">
                ${ICONS.clock}<span>${infoLine}</span>
              </div>
            </div>
            <div class="xrh-card-footer-bar">
              ${resumeLiveId ? `<button class="xrh-btn xrh-btn-primary xrh-btn-sm xrh-resume-play" data-resume-live="${escapeHtml(resumeLiveId)}" data-resume-sec="${resumeSec}">${ICONS.playFill}<span>播放</span></button>` : '<span></span>'}
              <div class="xrh-card-footer-right">
                ${c.replayCount > 0 ? `<button class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-dl-video-course" data-dl-video-key="${escapeHtml(c.key)}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span>下载</span></button>` : ''}
                ${c.replayCount > 0 ? `<button class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-dl-audio-course" data-dl-audio-key="${escapeHtml(c.key)}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/></svg><span>音频</span></button>` : ''}
                <button class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-open-detail" data-course-key="${escapeHtml(c.key)}">${ICONS.list}<span>目录</span></button>
                ${c.replayCount > 0 ? `<button class="xrh-btn xrh-btn-ghost xrh-btn-sm xrh-export-course" data-export-key="${escapeHtml(c.key)}" ${state.exportingCourseKey ? 'disabled' : ''}>${ICONS.captions}<span>${state.exportingCourseKey === c.key ? `${state.exportDone}/${state.exportTotal}` : '字幕'}</span></button>` : ''}
              </div>
            </div>
          </article>`;
      })
      .join('')}</div>`;
  }

  function renderCourseDetail(course) {
    let sessions = [...course.sessions];
    if (state.statusFilter === 'replay') sessions = sessions.filter((s) => s.status === 2);
    if (state.statusFilter === 'upcoming') sessions = sessions.filter((s) => s.status === 0);
    sessions.sort((a, b) => {
      const diff = a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay);
      return state.sortOrder === 'desc' ? -diff : diff;
    });

    const rows = sessions.length === 0
      ? `<div class="xrh-empty"><p class="xrh-empty-title">当前筛选下没有课时记录</p></div>`
      : sessions.map((s) => {
          const info = statusInfo(s.status);
          return `
            <div class="xrh-session-row">
              <div class="xrh-session-date">
                <span class="xrh-week-tag">第${s.week}周</span>
                <span class="xrh-date-main">${escapeHtml(s.dateStr || s.fullDate)} ${escapeHtml(s.weekDayLabel)}</span>
              </div>
              <div class="xrh-session-info">
                <div class="xrh-session-title">${escapeHtml(s.sectionLabel || '课程')} ${s.timeLabel ? `<span class="xrh-session-time">${escapeHtml(s.timeLabel)}</span>` : ''}</div>
                <div class="xrh-session-meta">${s.place ? `教室：${escapeHtml(s.place)}` : '地点未标注'}</div>
              </div>
              <div class="xrh-session-actions">
                <span class="xrh-badge ${info.cls}">${info.label}</span>
                ${s.status === 2 || s.status === 1 ? `<button class="xrh-btn xrh-btn-primary xrh-btn-sm" data-play-id="${escapeHtml(s.primaryId)}" data-play-status="${escapeHtml(s.status)}" data-play-jie="${escapeHtml(s.primaryJie)}">${s.status === 1 ? '进入直播' : '观看回放'}</button>` : `<button class="xrh-btn xrh-btn-disabled xrh-btn-sm" disabled>未开始</button>`}
              </div>
            </div>`;
        }).join('');

    return `
      <section class="xrh-detail" style="--xrh-accent:${course.color}">
        <div class="xrh-detail-header">
          <button id="xrh-back-btn" class="xrh-btn xrh-btn-secondary xrh-btn-sm">← 返回课程列表</button>
          <div class="xrh-detail-title-block">
            <h2 class="xrh-detail-title">${escapeHtml(course.courseName)}</h2>
          </div>
          <div class="xrh-detail-controls">
            ${course.replayCount > 0 ? `<button class="xrh-btn xrh-btn-primary xrh-btn-sm xrh-export-course" data-export-key="${escapeHtml(course.key)}" ${state.exportingCourseKey ? 'disabled' : ''}>${state.exportingCourseKey === course.key ? `提取字幕 (${state.exportDone}/${state.exportTotal})…` : '提取全部字幕'}</button>` : ''}
            <button id="xrh-sort-btn" class="xrh-btn xrh-btn-secondary xrh-btn-sm">排序：${state.sortOrder === 'desc' ? '最新在前' : '最早在前'}</button>
          </div>
        </div>
        <div class="xrh-session-list">${rows}</div>
      </section>`;
  }

  function renderAiView(kind) {
    const isExtract = kind === 'extract';
    const mod = isExtract ? state.aiExtract : state.aiSummary;
    const course = state.courses.find((c) => c.key === mod.courseKey) || state.courses[0] || null;
    const playable = course
      ? [...course.sessions].filter((s) => (s.status === 2 || s.status === 1) && s.primaryId).sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)))
      : [];

    const courseOpts = state.courses.map((c) => `<option value="${escapeHtml(c.key)}" ${course && c.key === course.key ? 'selected' : ''}>${escapeHtml(c.courseName)}</option>`).join('');
    const isHistView = Boolean(mod.viewingHistory && mod.activeHistoryId);
    const lockedAttr = (mod.running || isHistView) ? 'disabled' : '';
    const genSet = isHistView ? new Set() : getGeneratedLiveIdsForCourse(kind, course);
    const sessionChecks = playable.length === 0
      ? `<div class="xrh-muted" style="font-size:12px;">该课程暂无可回放课次</div>`
      : playable.map((s) => {
          const checked = mod.selectedIds.includes(String(s.primaryId));
          const histDim = isHistView && !checked;
          const isGen = genSet.has(String(s.primaryId));
          return `
            <label class="xrh-ai-ses-chip ${checked ? 'is-checked' : ''} ${mod.running && !isGen ? 'is-locked' : ''} ${histDim ? 'is-hist-disabled' : ''} ${isGen ? 'is-generated' : ''}" ${isGen ? 'title="该课次已有生成记录"' : ''}>
              <input type="checkbox" data-ai-ses="${kind}" value="${escapeHtml(s.primaryId)}" ${checked ? 'checked' : ''} ${lockedAttr} />
              <span>第${s.week}周 ${escapeHtml(s.weekDayLabel)} ${escapeHtml(s.sectionLabel)}</span>
              ${isGen ? `<button type="button" class="xrh-ai-ses-prev-btn" data-ai-ses-preview="${kind}:${escapeHtml(s.primaryId)}" title="预览该课次已生成内容">预览</button>` : ''}
            </label>`;
        }).join('');

    const outMode = mod.outputMode === 'merge' ? 'merge' : 'per_lesson';
    const modeToggleHtml = `
      <div class="xrh-ai-mode-seg" role="radiogroup" aria-label="汇总方式">
        <button type="button" class="xrh-ai-mode-btn ${outMode === 'merge' ? 'is-active' : ''}" data-ai-out-mode="${kind}:merge" ${lockedAttr}>合并总结</button>
        <button type="button" class="xrh-ai-mode-btn ${outMode === 'per_lesson' ? 'is-active' : ''}" data-ai-out-mode="${kind}:per_lesson" ${lockedAttr}>每节单独总结</button>
      </div>`;
    const dimsHtml = isHistView
      ? ''
      : isExtract
        ? `
          <div class="xrh-ai-block ${mod.running ? 'is-locked' : ''}">
            <div class="xrh-ai-label">提取重点维度</div>
            <div class="xrh-ai-tags-row">
              <div class="xrh-ai-tags">
                <label class="xrh-ai-tag"><input type="checkbox" data-ai-tag="exam" ${mod.tags.exam ? 'checked' : ''} ${lockedAttr} /> 考试重点</label>
                <label class="xrh-ai-tag"><input type="checkbox" data-ai-tag="req" ${mod.tags.req ? 'checked' : ''} ${lockedAttr} /> 课程要求</label>
                <label class="xrh-ai-tag"><input type="checkbox" data-ai-tag="other" ${mod.tags.other ? 'checked' : ''} ${lockedAttr} /> 其他注意事项</label>
                <label class="xrh-ai-tag" title="提取并保存 PPT 截图，按教师字幕出处匹配配图。"><input type="checkbox" data-ai-tag="ppt" ${mod.tags.ppt ? 'checked' : ''} ${lockedAttr} /> 结合 PPT 讲题</label>
                <label class="xrh-ai-tag" title="默认关闭。开启后调用配置的识图模型补全题目、公式和图示，增加 Token 用量；关闭仍保留 PPT 原图。" ${xrhWantsPpt(mod) ? '' : 'style="opacity:.55"'}><input type="checkbox" data-ai-tag="pptVision" ${xrhWantsPpt(mod) && mod.tags.pptVision ? 'checked' : ''} ${xrhWantsPpt(mod) ? lockedAttr : 'disabled'} /> 同时调用 PPT 识图</label>
              </div>
              ${modeToggleHtml}
            </div>
            <input id="xrh-ai-custom" class="xrh-search" style="width:100%;margin-top:8px;" type="text" value="${escapeHtml(mod.customPrompt)}" placeholder="自定义要求（可粘贴题目文字，或输入想提取的重点）" ${lockedAttr} />
          </div>`
        : `
          <div class="xrh-ai-block ${mod.running ? 'is-locked' : ''}">
            <div class="xrh-ai-tags-row">
              <div class="xrh-ai-label" style="margin:0;">生成模式</div>
              ${modeToggleHtml}
            </div>
          </div>`;

    const lookup = isExtract ? buildLiveLookupForCourse(course) : null;

    const topRowHtml = isHistView
      ? `
        <div class="xrh-ai-row" style="align-items:center;justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:12px;">
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-ai-exit-hist="${kind}">&larr; 返回历史管理</button>
            <span style="font-size:15px;font-weight:700;color:#18181b;">${escapeHtml(course?.courseName || '')}</span>
          </div>
          <button id="xrh-ai-export-as-${kind}" type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm">另存为…</button>
        </div>`
      : `
        <div class="xrh-ai-row">
          <div style="flex:1;min-width:200px;">
            <div class="xrh-ai-label">选择课程</div>
            <select id="xrh-ai-course-${kind}" class="xrh-select" style="width:100%;" ${lockedAttr}>${courseOpts}</select>
          </div>
          <div style="display:flex;gap:8px;align-items:flex-end;">
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-ai-sel-all="${kind}" ${lockedAttr}>全选</button>
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-ai-sel-none="${kind}" ${lockedAttr}>清空</button>
          </div>
        </div>`;

    const actionsHtml = isHistView
      ? ''
      : `
        <div class="xrh-ai-actions">
          <button id="xrh-ai-run-${kind}" type="button" class="xrh-btn xrh-btn-primary" ${mod.running ? 'disabled' : ''}>
            ${mod.running ? '正在生成…' : isExtract ? '开始提取要点' : '生成完整总结'}
          </button>
          ${mod.running ? `<button id="xrh-ai-cancel-${kind}" type="button" class="xrh-btn xrh-btn-secondary">取消生成</button>` : ''}
          ${!mod.running && mod.resultMd ? `<button id="xrh-ai-export-as-${kind}" type="button" class="xrh-btn xrh-btn-secondary">另存为…</button>` : ''}
          <button type="button" class="xrh-btn xrh-btn-secondary" data-ai-ext-export="${kind}" ${mod.selectedIds.length === 0 || mod.extExporting ? 'disabled' : ''}>${mod.extExporting ? '正在打包…' : '导出给外部 AI'}</button>
          <button type="button" class="xrh-btn xrh-btn-secondary" data-ai-ext-copy-prompt="${kind}">一键复制提示词</button>
          <button type="button" class="xrh-btn xrh-btn-secondary" data-ai-ext-import="${kind}">导入外部 AI 结果</button>
          <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ai-open-cfg-${kind}">配置 AI 模型</button>
          <span id="xrh-ai-${kind}-ext-progress" class="xrh-ai-ext-progress" style="${mod.extExporting ? '' : 'display:none;'}">
            <span class="xrh-spinner" style="width:14px;height:14px;border-width:2px;flex-shrink:0;"></span>
            <span class="xrh-ai-ext-progress-text">${escapeHtml(mod.extExportProgress || '')}</span>
            <span class="xrh-ai-ext-progress-track"><span class="xrh-ai-ext-progress-fill" style="width:${Math.max(0, Math.min(100, Number(mod.extExportPercent) || 0))}%;"></span></span>
            <span class="xrh-ai-ext-progress-pct">${Math.max(0, Math.min(100, Number(mod.extExportPercent) || 0))}%</span>
          </span>
          ${mod.running && !mod.reasoningMd ? `<span id="xrh-ai-${kind}-progress" class="xrh-ai-progress-txt">${escapeHtml(mod.progressText)}</span>` : ''}
        </div>
        <div style="margin-top:6px;font-size:12px;color:#71717a;">提示：把导出的数据包发给 AI，并复制提示词即可。</div>`;

    const focusedTask = (mod.queue || []).find((t) => t.isFocused);
    const failedBannerHtml = focusedTask && focusedTask.status === 'error'
      ? `<div class="xrh-alert xrh-ai-err-bar" style="margin-top:12px;margin-bottom:0;">
           <span><strong>${escapeHtml(focusedTask.label)}</strong> 失败：${escapeHtml(focusedTask.error || '请求异常')}</span>
           <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
             <button type="button" class="xrh-btn xrh-btn-primary xrh-btn-sm" data-ai-retry-item="${kind}:${escapeHtml(focusedTask.id)}">重试此节</button>
           </div>
         </div>`
      : (mod.error
          ? `<div class="xrh-alert xrh-ai-err-bar" style="margin-top:12px;margin-bottom:0;">
               <span>${escapeHtml(mod.error)}</span>
               <button type="button" class="xrh-ai-err-close" data-ai-dismiss-err="${kind}" title="关闭提示">&times;</button>
             </div>`
          : '');

    return `
      <div class="xrh-ai-layout is-single ${isExtract ? 'is-extract' : 'is-summary'}">
        <div class="xrh-ai-main">
          <div class="xrh-ai-card">
            ${topRowHtml}

            <div class="xrh-ai-block">
              <div class="xrh-ai-label">${isHistView ? `已涵盖课次（${mod.selectedIds.length} / ${playable.length} 节）` : `选择课次（已选 ${mod.selectedIds.length} / ${playable.length} 节）`}</div>
              <div class="xrh-ai-ses-grid">${sessionChecks}</div>
            </div>

            ${dimsHtml}

            ${actionsHtml}
            ${failedBannerHtml}
          </div>

          ${
            Array.isArray(mod.queue) && mod.queue.length > 1
              ? `<div class="xrh-ai-task-queue">
                   ${mod.queue.map((t) => {
                     const meta =
                       t.status === 'pending' ? '排队中'
                       : t.status === 'running' ? `${t.chars || 0} 字 · ${t.tokPerSec || 0} tok/s`
                       : t.status === 'done' ? `已完成 · ${Math.round((t.elapsedSec || 0) * 10) / 10}s`
                       : t.status === 'cancelled' ? '已取消'
                       : '失败';
                     return `<button type="button" class="xrh-ai-task-chip is-${t.status}${t.isFocused ? ' is-focused' : ''}" data-ai-task-chip="${kind}:${escapeHtml(t.id)}">
                       <span class="xrh-ai-task-dot"></span>
                       <span class="xrh-ai-task-label">${escapeHtml(t.label)}</span>
                       <span class="xrh-ai-task-meta">${meta}</span>
                     </button>`;
                   }).join('')}
                 </div>`
              : ''
          }

          ${
            mod.previewHidden
              ? (mod.resultMd || mod.reasoningMd || mod.running
                  ? `<div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
                       <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-ai-show-preview="${kind}">显示输出预览</button>
                     </div>`
                  : '')
              : `
                ${
                  mod.reasoningMd
                    ? `<div id="xrh-ai-reason-wrap-${kind}" class="xrh-reason-card ${mod.reasoningOpen ? 'is-open' : ''}">
                         <button type="button" class="xrh-reason-head" data-toggle-reason="${kind}">
                           <span class="xrh-reason-ico ${mod.running && !mod.resultMd ? 'is-pulse' : ''}">${ICONS.sparkles}</span>
                           <span id="xrh-ai-reason-title-${kind}" class="xrh-reason-title">${mod.resultMd ? `已深度思考（${mod.reasoningMd.length} 字）` : `正在深度思考…（${mod.reasoningMd.length} 字）`}</span>
                           <svg class="xrh-reason-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                         </button>
                         <div id="xrh-ai-reason-body-${kind}" class="xrh-reason-body" ${mod.reasoningOpen ? '' : 'hidden'}>${escapeHtml(mod.reasoningMd)}</div>
                       </div>`
                    : ''
                }
                ${
                  mod.resultMd || (mod.running && !mod.reasoningMd)
                    ? `<div class="xrh-ai-result-wrap">
                         <div class="xrh-ai-result-bar">
                           <span class="xrh-hm-stat">${mod.running ? '正在生成预览' : '输出结果预览'}</span>
                           <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" data-ai-close-preview="${kind}">${mod.running ? '隐藏预览' : '关闭预览'}</button>
                         </div>
                         <div id="xrh-ai-result-${kind}" class="xrh-ai-card xrh-ai-result md-body">${
                           mod.resultMd
                             ? renderMarkdown(mod.resultMd, lookup)
                             : `<div class="xrh-ai-waiting">
                                  <div class="xrh-ai-waiting-head"><span class="xrh-mini-spinner"></span><span>正在思考与生成…</span></div>
                                  <div class="xrh-skel-line" style="width:72%;height:12px;"></div>
                                  <div class="xrh-skel-line" style="width:94%;height:12px;"></div>
                                  <div class="xrh-skel-line" style="width:58%;height:12px;"></div>
                                </div>`
                         }</div>
                       </div>`
                    : (!mod.running && !mod.reasoningMd ? `<div class="xrh-empty"><p class="xrh-empty-title">${isExtract ? '选择课次与关注维度后，AI 会逐条提取并标注可点击的时间戳出处' : '选择课次后，AI 会对全部字幕做完整结构化归纳总结'}</p></div>` : '')
                }
              `
          }
        </div>
      </div>
    `;
  }

