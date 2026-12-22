  // ==================== Course Aggregation & Caching ====================
  function statusInfo(status) {
    if (status === 2) return { key: 'replay', label: '可回放', cls: 'xrh-badge-replay' };
    if (status === 1) return { key: 'live', label: '直播中', cls: 'xrh-badge-live' };
    return { key: 'upcoming', label: '未开始', cls: 'xrh-badge-upcoming' };
  }

  function aggregateCourses(rawEntries) {
    const seen = new Set();
    const clean = [];
    for (const item of rawEntries) {
      if (!item || item.isDeleted === 1) continue;
      const uid = `${item.id ?? ''}-${item.jie ?? ''}-${item.days ?? ''}-${item.courseId ?? ''}`;
      if (seen.has(uid)) continue;
      seen.add(uid);
      clean.push(item);
    }

    const courseMap = new Map();
    for (const item of clean) {
      const key = item.courseId ? `${item.courseId}-${item.teachClazzId || ''}` : String(item.courseName || 'unknown');
      if (!courseMap.has(key)) {
        courseMap.set(key, {
          key,
          courseId: item.courseId || '',
          courseCode: item.courseCode || '',
          courseName: item.courseName || '未命名课程',
          departmentName: item.departmentName || '',
          teachClazzName: item.teachClazzName || '',
          color: hashColor(key + (item.courseName || '')),
          rawPeriods: [],
          sessions: [],
          replayCount: 0,
          liveCount: 0,
          upcomingCount: 0,
          latestReplay: null,
        });
      }
      courseMap.get(key).rawPeriods.push(item);
    }

    let totalSessions = 0;
    let replaySessions = 0;
    let upcomingSessions = 0;
    let liveSessions = 0;

    const courses = Array.from(courseMap.values()).map((course) => {
      const sessionMap = new Map();
      for (const p of course.rawPeriods) {
        const sKey = [p.days ?? '', p.weekDay ?? '', p.section ?? p.jie ?? '', p.place ?? ''].join('|');
        if (!sessionMap.has(sKey)) sessionMap.set(sKey, []);
        sessionMap.get(sKey).push(p);
      }
      const sessions = Array.from(sessionMap.values()).map((periods) => {
        periods.sort((a, b) => (Number(a.jie) || 0) - (Number(b.jie) || 0));
        const first = periods[0];
        const last = periods[periods.length - 1];
        const startInfo = formatDateTime(first.startTime);
        const endInfo = formatDateTime(last.endTime);
        const jies = periods.map((x) => Number(x.jie)).filter((n) => !Number.isNaN(n) && n > 0);
        const sectionLabel = first.section
          ? `第${first.section}节`
          : jies.length > 1
            ? `第${jies[0]}-${jies[jies.length - 1]}节`
            : jies.length === 1
              ? `第${jies[0]}节`
              : '';
        const timeLabel = startInfo.timeStr && endInfo.timeStr ? `${startInfo.timeStr} - ${endInfo.timeStr}` : startInfo.timeStr || '';
        const hasReplay = periods.some((x) => x.status === 2);
        const hasLive = periods.some((x) => x.status === 1);
        const status = hasReplay ? 2 : hasLive ? 1 : 0;
        const primaryPeriod = periods.find((x) => x.status === 2) || periods.find((x) => x.status === 1) || first;

        const distinctPeriods = [];
        const seenIds = new Set();
        for (const x of periods) {
          const pid = `${x.id}-${x.jie}`;
          if (!seenIds.has(pid)) {
            seenIds.add(pid);
            distinctPeriods.push({ id: x.id, jie: x.jie, status: x.status, timeStr: formatDateTime(x.startTime).timeStr });
          }
        }
        return {
          week: Number(first.days) || 0,
          weekDay: Number(first.weekDay) || 0,
          weekDayLabel: WEEKDAY_NAMES[Number(first.weekDay)] || '',
          dateStr: startInfo.dateStr,
          fullDate: startInfo.fullDate,
          startTs: startInfo.ts,
          sectionLabel,
          timeLabel,
          place: first.place || '',
          status,
          primaryId: primaryPeriod.id,
          primaryJie: primaryPeriod.jie,
          periods: distinctPeriods,
        };
      });

      sessions.sort((a, b) => (a.startTs && b.startTs ? b.startTs - a.startTs : (b.week - a.week) || (b.weekDay - a.weekDay)));
      course.sessions = sessions;
      course.replayCount = sessions.filter((s) => s.status === 2).length;
      course.liveCount = sessions.filter((s) => s.status === 1).length;
      course.upcomingCount = sessions.filter((s) => s.status === 0).length;
      course.latestReplay = sessions.find((s) => s.status === 2) || null;
      totalSessions += sessions.length;
      replaySessions += course.replayCount;
      liveSessions += course.liveCount;
      upcomingSessions += course.upcomingCount;
      return course;
    });

    courses.sort((a, b) => {
      if (b.replayCount !== a.replayCount) return b.replayCount - a.replayCount;
      if (b.sessions.length !== a.sessions.length) return b.sessions.length - a.sessions.length;
      return a.courseName.localeCompare(b.courseName, 'zh-CN');
    });

    state.courses = courses;
    state.stats = { totalCourses: courses.length, totalSessions, replaySessions, liveSessions, upcomingSessions };
    ensureDefaultAiCourse();
  }

  function ensureDefaultAiCourse() {
    if (state.courses.length === 0) return;
    const first = state.courses[0];
    if (!state.aiExtract.courseKey || !state.courses.some((c) => c.key === state.aiExtract.courseKey)) {
      state.aiExtract.courseKey = first.key;
      state.aiExtract.selectedIds = [];
    }
    if (!state.aiSummary.courseKey || !state.courses.some((c) => c.key === state.aiSummary.courseKey)) {
      state.aiSummary.courseKey = first.key;
      state.aiSummary.selectedIds = [];
    }
  }

  function cacheKeyForSemester(semId) {
    return `xrh_courses_cache_${state.accountKey}_${semId || 'default'}`;
  }

  function applyCachedPayload(raw) {
    if (!raw) return false;
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed.courses) && parsed.courses.length > 0) {
        state.courses = parsed.courses;
        state.stats = parsed.stats || state.stats;
        ensureDefaultAiCourse();
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function persistCoursesCache(overrideSemId) {
    const semId = overrideSemId || state.currentSemesterId || 'default';
    const payload = JSON.stringify({ savedAt: Date.now(), courses: state.courses, stats: state.stats });
    try { localStorage.setItem(cacheKeyForSemester(semId), payload); } catch {}
    getInvoke()?.('save_courses_cache', { semesterId: semId, json: payload, accountKey: state.accountKey }).catch(() => {});
  }

  async function tryLoadCoursesCache() {
    const semId = state.currentSemesterId || 'default';
    try {
      if (applyCachedPayload(localStorage.getItem(cacheKeyForSemester(semId)))) return true;
    } catch {}
    const invoke = getInvoke();
    if (invoke) {
      try {
        const raw = await invoke('load_courses_cache', { semesterId: semId, accountKey: state.accountKey });
        if (applyCachedPayload(raw)) {
          try { localStorage.setItem(cacheKeyForSemester(semId), raw); } catch {}
          return true;
        }
      } catch {}
    }
    return false;
  }

  async function fetchWeek(week, overrideParams) {
    const p = overrideParams || state.params;
    const url =
      `/frontLive/listStudentCourseLivePage?fid=${encodeURIComponent(p.fid)}` +
      `&userId=${encodeURIComponent(p.userId)}` +
      `&week=${encodeURIComponent(week)}` +
      `&termYear=${encodeURIComponent(p.termYear)}` +
      `&termId=${encodeURIComponent(p.termId)}` +
      `&type=${encodeURIComponent(p.type || '1')}`;
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = (await resp.text()).trim();
    if (!text) return [];
    try {
      const data = JSON.parse(text);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  function getActiveFetchParams() {
    if (!state.params) return null;
    const sem = state.allSemesters.find((s) => s.value === state.currentSemesterId);
    const term = sem ? parseTermFromLabel(sem.label) : null;
    if (term) {
      return {
        fid: state.params.fid,
        userId: state.params.userId,
        termYear: term.termYear,
        termId: term.termId,
        type: state.params.type || '1',
      };
    }
    return state.params;
  }

  async function loadAllWeeks(overrideParams) {
    const fetchParams = overrideParams || getActiveFetchParams();
    if (!fetchParams) return;
    const myToken = ++state.loadToken;
    const targetSemId = state.currentSemesterId || 'default';
    state.loading = true;
    state.error = null;
    state.progressDone = 0;
    state.progressTotal = state.maxWeek;
    render();

    const weeks = Array.from({ length: state.maxWeek }, (_, i) => i + 1);
    const allEntries = [];
    let cursor = 0;
    let failedWeeks = 0;

    async function worker() {
      while (cursor < weeks.length) {
        if (myToken !== state.loadToken) return;
        const w = weeks[cursor++];
        try {
          const list = await fetchWeek(w, fetchParams);
          if (myToken !== state.loadToken) return;
          allEntries.push(...list);
        } catch {
          failedWeeks++;
        } finally {
          if (myToken === state.loadToken) {
            state.progressDone++;
            updateProgressOnly();
          }
        }
      }
    }

    await Promise.all(Array.from({ length: 5 }, () => worker()));
    if (myToken !== state.loadToken) return;
    aggregateCourses(allEntries);
    state.loading = false;
    state.mainFadeAnim = true;
    if (failedWeeks === weeks.length) {
      state.error = '拉取课程数据失败，请确认登录状态未过期后重试。';
    } else {
      persistCoursesCache(targetSemId);
      if (failedWeeks > 0) state.error = `有 ${failedWeeks} 个周次拉取失败，其余课程已正常显示。`;
    }
    render();
    state.mainFadeAnim = false;
    filterEmptySemestersSilent(true);
  }

  async function switchSemester(val) {
    if (!val || val === state.currentSemesterId) {
      state.semesterDropdownOpen = false;
      render();
      return;
    }
    state.semesterDropdownOpen = false;
    state.currentSemesterId = val;
    state.selectedCourseKey = null;
    state.error = null;
    state.notice = '';
    state.subGen.statusMap = {};
    state.subGen.hasScanned = false;
    state.subGen.errors = [];
    state.loadToken++; // cancel any in-flight load from the previous semester
    try { localStorage.setItem(`xrh_last_semester_${state.accountKey}`, val); } catch {}

    // Reset current list and check cache immediately (in-place, zero page reload!)
    const prevCourses = state.courses;
    const prevStats = state.stats;
    state.courses = [];
    const hasCache = await tryLoadCoursesCache();
    if (hasCache) {
      state.loading = false;
      state.mainFadeAnim = true;
      render();
      state.mainFadeAnim = false;
      return;
    }

    // No cache yet: show smooth shimmer skeleton cards while fetching in background
    if (!state.params) {
      state.courses = prevCourses;
      state.stats = prevStats;
      postToBridge('REQUEST_PARAMS', null);
      render();
      return;
    }
    state.stats = { totalCourses: 0, totalSessions: 0, replaySessions: 0, upcomingSessions: 0, liveSessions: 0 };
    loadAllWeeks(getActiveFetchParams());
  }

  function renderSkeletonGrid() {
    const cards = Array.from({ length: 6 }, () => `
      <div class="xrh-skel-card">
        <div class="xrh-skel-line xrh-skel-title"></div>
        <div class="xrh-skel-line xrh-skel-bar"></div>
        <div class="xrh-skel-line xrh-skel-meta"></div>
        <div class="xrh-skel-actions">
          <div class="xrh-skel-btn"></div>
          <div class="xrh-skel-btn xrh-skel-btn-sm"></div>
        </div>
      </div>`).join('');
    const pct = state.progressTotal ? Math.round((state.progressDone / state.progressTotal) * 100) : 0;
    return `
      <div class="xrh-inline-progress" style="margin-bottom:14px;">
        <span class="xrh-progress-text">正在切换学期 · 同步第 ${state.progressDone} / ${state.progressTotal} 周 (${pct}%)</span>
        <div class="xrh-progress-bar"><div class="xrh-progress-fill" style="width:${pct}%"></div></div>
      </div>
      <div class="xrh-grid">${cards}</div>`;
  }

  // ==================== Silent Empty Semester Filtering ====================
  function parseTermFromLabel(label) {
    const m = String(label || '').match(/(\d{4})-\d{4}年第([一二])学期/);
    if (!m) return null;
    return { termYear: m[1], termId: m[2] === '一' ? '1' : '2' };
  }

  async function filterEmptySemestersSilent(force = false) {
    if (!state.params || state.semesterFiltering) return;
    const invoke = getInvoke();
    if (!force && invoke) {
      try {
        const cachedRaw = await invoke('load_semesters_cache', { accountKey: state.accountKey });
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed.values) && parsed.values.length > 0) {
            const set = new Set(parsed.values);
            set.add(state.currentSemesterId);
            state.visibleSemesters = state.allSemesters.filter((s) => set.has(s.value));
            render();
            return;
          }
        }
      } catch {}
    }

    state.semesterFiltering = true;
    const kept = new Set([state.currentSemesterId]);
    const candidates = state.allSemesters.filter((s) => s.value !== state.currentSemesterId);
    const probeWeeks = [1, 5, 10];
    let idx = 0;

    async function worker() {
      while (idx < candidates.length) {
        const sem = candidates[idx++];
        const term = parseTermFromLabel(sem.label);
        if (!term) {
          kept.add(sem.value);
          continue;
        }
        try {
          let hasAny = false;
          for (const w of probeWeeks) {
            const list = await fetchWeek(w, {
              fid: state.params.fid,
              userId: state.params.userId,
              termYear: term.termYear,
              termId: term.termId,
              type: state.params.type || '1',
            });
            if (Array.isArray(list) && list.length > 0) {
              hasAny = true;
              break;
            }
          }
          if (hasAny) kept.add(sem.value);
        } catch {
          kept.add(sem.value);
        }
      }
    }

    await Promise.all(Array.from({ length: 3 }, () => worker()));
    state.visibleSemesters = state.allSemesters.filter((s) => kept.has(s.value));
    state.semesterFiltering = false;

    const payload = JSON.stringify({ savedAt: Date.now(), values: Array.from(kept) });
    invoke?.('save_semesters_cache', { json: payload, accountKey: state.accountKey }).catch(() => {});
    render();
  }

