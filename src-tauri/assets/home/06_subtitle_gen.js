  // ==================== Subtitle Generation Scanner & Runner ====================
  async function loadSubScanCache() {
    const invoke = getInvoke();
    if (!invoke) return false;
    try {
      const raw = await invoke('load_sub_scan_cache', {
        semesterId: state.currentSemesterId || 'default',
        accountKey: state.accountKey,
      });
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.statusMap && typeof parsed.statusMap === 'object') {
        state.subGen.statusMap = parsed.statusMap;
        // Check if any playable period is missing from stale cache (auto-backfill!)
        let hasUnscanned = false;
        for (const c of state.courses) {
          for (const s of c.sessions) {
            if (s.status !== 2) continue;
            for (const p of getSessionPlayablePeriods(s)) {
              const pid = String(p.id || '');
              if (pid && !Object.prototype.hasOwnProperty.call(parsed.statusMap, pid)) {
                hasUnscanned = true;
                break;
              }
            }
            if (hasUnscanned) break;
          }
          if (hasUnscanned) break;
        }
        state.subGen.hasScanned = !hasUnscanned;
        return !hasUnscanned;
      }
    } catch {}
    return false;
  }

  function saveSubScanCache() {
    const invoke = getInvoke();
    if (!invoke) return;
    const payload = JSON.stringify({ savedAt: Date.now(), statusMap: state.subGen.statusMap });
    invoke('save_sub_scan_cache', {
      semesterId: state.currentSemesterId || 'default',
      json: payload,
      accountKey: state.accountKey,
    }).catch(() => {});
  }

  async function scanAllSubtitles(force = false) {
    const sg = state.subGen;
    if (sg.scanning) return;
    if (!force && !sg.hasScanned) {
      await loadSubScanCache();
      render();
    }
    if (sg.generating) return;
    const allPlayable = [];
    const seenIds = new Set();
    state.courses.forEach((c) => {
      c.sessions.forEach((s) => {
        if (s.status !== 2) return;
        for (const p of getSessionPlayablePeriods(s)) {
          const pid = String(p.id || '');
          if (pid && !seenIds.has(pid)) {
            seenIds.add(pid);
            allPlayable.push(pid);
          }
        }
      });
    });
    if (allPlayable.length === 0) return;

    // Incremental scan:
    // - Auto scan (force=false): only scan brand-new sessions (statusMap[pid] === undefined)
    // - Manual rescan (force=true): keep confirmed 'true' sessions, only rescan missing (false) & new (undefined)
    const targets = force
      ? allPlayable.filter((pid) => sg.statusMap[pid] !== true)
      : allPlayable.filter((pid) => !Object.prototype.hasOwnProperty.call(sg.statusMap, pid));
    if (targets.length === 0) {
      if (force) showToast('所有可回放小节均已具备字幕，无需重复扫描', 'success');
      return;
    }

    sg.scanning = true;
    sg.scanDone = 0;
    sg.scanTotal = targets.length;
    sg.error = '';
    sg.notice = '';
    render();

    const invoke = getInvoke();
    let cursor = 0;
    async function worker() {
      while (cursor < targets.length) {
        const liveId = targets[cursor++];
        try {
          const resp = await invoke('fetch_subtitle_for_live', { liveId, workDetailId: null });
          sg.statusMap[liveId] = Boolean(resp && resp.hasSubtitle);
        } catch {
          sg.statusMap[liveId] = false;
        } finally {
          sg.scanDone++;
          const txt = root.querySelector('#xrh-sg-scan-text');
          const fill = root.querySelector('#xrh-sg-scan-fill');
          const pct = sg.scanTotal ? Math.round((sg.scanDone / sg.scanTotal) * 100) : 0;
          if (txt) txt.textContent = `正在检测字幕 ${sg.scanDone} / ${sg.scanTotal} (${pct}%)`;
          if (fill) fill.style.width = `${pct}%`;
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, () => worker()));
    sg.scanning = false;
    sg.hasScanned = true;
    saveSubScanCache();
    render();
  }

  let subProgressUnlisten = null;
  async function ensureSubProgressListener() {
    if (subProgressUnlisten) return;
    const listen = window.__TAURI__?.event?.listen;
    if (!listen) return;
    try {
      subProgressUnlisten = await listen('subtitle-progress', (evt) => {
        const p = evt.payload || {};
        state.subGen.genPct = Number(p.pct) || 0;
        state.subGen.genMsg = p.message || '';
        const fill = root.querySelector('#xrh-sg-gen-fill');
        const txt = root.querySelector('#xrh-sg-gen-text');
        if (fill) fill.style.width = `${Math.min(100, state.subGen.genPct)}%`;
        if (txt) txt.textContent = `(${state.subGen.genDone}/${state.subGen.genTotal}) ${state.subGen.genMsg}`;
      });
    } catch {}
  }

  function sessionMissingPeriods(s, statusMap) {
    const periods = getSessionPlayablePeriods(s);
    return periods.filter((p) => statusMap[String(p.id)] === false);
  }

  function findSessionByPrimaryId(primaryId) {
    const target = String(primaryId || '');
    for (const c of state.courses) {
      for (const s of c.sessions) {
        if (String(s.primaryId || '') === target) return { course: c, session: s };
        for (const p of getSessionPlayablePeriods(s)) {
          if (String(p.id) === target) return { course: c, session: s };
        }
      }
    }
    return null;
  }

  function labelForLiveId(liveId) {
    const target = String(liveId || '');
    const curSem = (state.allSemesters || []).find((x) => String(x.value) === String(state.currentSemesterId));
    const curSemLabel = curSem?.label || curSem?.text || (state.currentSemesterId === '16' ? '2025-2026第一学期' : state.currentSemesterId === '17' ? '2025-2026第二学期' : state.currentSemesterId === '18' ? '2026-2027第一学期' : '');
    for (const c of state.courses) {
      for (const s of c.sessions) {
        const periods = getSessionPlayablePeriods(s);
        for (const p of periods) {
          if (String(p.id) === target) {
            const t = `第${s.week}周 ${WEEKDAY_NAMES[s.weekDay] || ''}${p.jie ? ` 第${p.jie}节` : ''}`.trim();
            return `${curSemLabel ? `${curSemLabel} · ` : ''}${c.courseName} · ${t}`;
          }
        }
      }
    }
    const cross = crossSemesterIndex.byLiveId.get(target);
    if (cross) {
      const t = `第${cross.week}周 ${WEEKDAY_NAMES[cross.weekDay] || ''}${cross.jie ? ` 第${cross.jie}节` : ''}`.trim();
      return `${cross.semLabel ? `${cross.semLabel} · ` : ''}${cross.courseName} · ${t}`;
    }
    return `课时 ${liveId}`;
  }

  async function refreshCachedSubtitlesList() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const list = await invoke('list_cached_subtitles');
      state.subGen.cachedList = Array.isArray(list) ? list : [];
    } catch {
      state.subGen.cachedList = [];
    }
  }

  let bgSubStatusUnlisten = null;
  function applyBgSubStatus(st, showFinishToast = false) {
    if (!st) return;
    const sg = state.subGen;
    const wasRunning = sg.generating;
    sg.generating = Boolean(st.running);
    sg.genDone = Number(st.done) || 0;
    sg.genTotal = Number(st.total) || 0;
    sg.genPct = Number(st.pct) || 0;
    if (st.msg) sg.genMsg = st.msg;
    if (Array.isArray(st.okLiveIds)) {
      for (const id of st.okLiveIds) sg.statusMap[String(id)] = true;
    }
    if (Array.isArray(st.errors)) {
      sg.errors = st.errors.map((e) => ({ liveId: String(e.liveId || ''), label: e.label || e.liveId, msg: e.msg || '生成失败' }));
    }
    if (wasRunning && !sg.generating) {
      refreshCachedSubtitlesList().then(() => { if (state.activeTab === 'sub_gen') render(); });
      sg.selectedIds = sg.selectedIds.filter((selId) => {
        const found = findSessionByPrimaryId(selId);
        if (!found) return false;
        return sessionMissingPeriods(found.session, sg.statusMap).length > 0;
      });
      if (showFinishToast) {
        const okCnt = Array.isArray(st.okLiveIds) ? st.okLiveIds.length : 0;
        const errCnt = Array.isArray(st.errors) ? st.errors.length : 0;
        if (st.cancelled) showToast(okCnt > 0 ? `已取消生成（已完成 ${okCnt} 个小节并保存）` : '已取消字幕生成', 'info');
        else if (okCnt > 0) showToast(`已生成 ${okCnt} 个小节字幕并缓存到本地`, 'success');
        if (!st.cancelled && errCnt > 0) showToast(`有 ${errCnt} 个小节生成失败，请查看详情`, 'error');
      }
      saveSubScanCache();
    }
    const fill = root.querySelector('#xrh-sg-gen-fill');
    const txt = root.querySelector('#xrh-sg-gen-text');
    if (sg.generating && fill && txt) {
      fill.style.width = `${Math.min(100, sg.genPct)}%`;
      txt.textContent = `(${sg.genDone}/${sg.genTotal}) ${sg.genMsg}`;
    } else if (wasRunning !== sg.generating) {
      render();
    }
  }

  async function syncBgSubStatusOnMount() {
    const invoke = getInvoke();
    if (!invoke) return;
    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgSubStatusUnlisten) {
      try {
        bgSubStatusUnlisten = await listen('bg-sub-status', (ev) => {
          applyBgSubStatus(ev?.payload, true);
        });
      } catch {}
    }
    try {
      const st = await invoke('get_bg_subtitle_status');
      if (st && (st.running || (st.finishedAtMs && st.finishedAtMs > 0))) {
        applyBgSubStatus(st, false);
        if (st.running) render();
      }
    } catch {}
  }

  async function runGenerateSelectedSubtitles() {
    const sg = state.subGen;
    if (sg.generating || sg.selectedIds.length === 0) return;
    await ensureSubProgressListener();
    await syncBgSubStatusOnMount();

    // Expand each selected session into ALL missing periods (fixes half-lesson generation!)
    const expandedQueue = [];
    const seenPid = new Set();
    for (const selId of sg.selectedIds) {
      const found = findSessionByPrimaryId(selId);
      if (!found) {
        if (!seenPid.has(String(selId))) {
          seenPid.add(String(selId));
          expandedQueue.push({ liveId: String(selId), label: labelForLiveId(selId), videoUrl: null });
        }
        continue;
      }
      const periods = getSessionPlayablePeriods(found.session);
      const missingPeriods = periods.filter((p) => sg.statusMap[String(p.id)] !== true);
      const targets = missingPeriods.length > 0 ? missingPeriods : periods;
      for (const p of targets) {
        const pid = String(p.id);
        if (!seenPid.has(pid)) {
          seenPid.add(pid);
          expandedQueue.push({ liveId: pid, label: labelForLiveId(pid), videoUrl: null });
        }
      }
    }

    const invoke = getInvoke();
    if (!invoke || expandedQueue.length === 0) return;
    sg.generating = true;
    sg.cancelled = false;
    sg.genDone = 0;
    sg.genTotal = expandedQueue.length;
    sg.genPct = 0;
    sg.genMsg = '正在启动后台字幕生成…';
    sg.errors = [];
    sg.error = '';
    sg.notice = '';
    render();

    try {
      const st = await invoke('start_bg_subtitle_batch', {
        items: expandedQueue,
        semesterId: state.currentSemesterId || 'default',
        accountKey: state.accountKey,
      });
      applyBgSubStatus(st, false);
      showToast(`已启动后台字幕生成（共 ${expandedQueue.length} 个小节）`, 'info');
    } catch (err) {
      sg.generating = false;
      sg.error = String(err || '启动后台字幕生成失败');
      showToast(sg.error, 'error');
      render();
    }
  }

