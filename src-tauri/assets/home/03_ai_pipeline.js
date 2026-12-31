  // ==================== AI History & Execution ====================
  async function loadAiHistories() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      state.aiExtract.history = (await invoke('load_ai_history', { kind: 'extract', accountKey: state.accountKey })) || [];
      state.aiSummary.history = (await invoke('load_ai_history', { kind: 'summary', accountKey: state.accountKey })) || [];
    } catch {}
  }

  function getSessionPlayablePeriods(s) {
    if (Array.isArray(s?.periods) && s.periods.length > 0) {
      const valid = s.periods
        .filter((p) => (p.status === 2 || p.status === 1) && p.id)
        .sort((a, b) => {
          const jDiff = (Number(a.jie) || 0) - (Number(b.jie) || 0);
          if (jDiff !== 0) return jDiff;
          // Prefer s.primaryId when multiple duplicate liveIds exist for the same jie
          if (String(a.id) === String(s.primaryId)) return -1;
          if (String(b.id) === String(s.primaryId)) return 1;
          // Prefer completed replay (status 2) over live (status 1)
          return (b.status === 2 ? 1 : 0) - (a.status === 2 ? 1 : 0);
        });
      // Deduplicate by jie (so merged multi-class duplicates like 2x 第3节 + 2x 第4节 collapse to 2 unique periods)
      const deduped = [];
      const seenJie = new Set();
      const seenId = new Set();
      for (const p of valid) {
        const pid = String(p.id);
        const jKey = p.jie ? String(p.jie) : '';
        if (seenId.has(pid)) continue;
        if (jKey && seenJie.has(jKey)) continue;
        seenId.add(pid);
        if (jKey) seenJie.add(jKey);
        deduped.push(p);
      }
      if (deduped.length > 0) return deduped;
    }
    if (s?.primaryId) {
      return [{ id: s.primaryId, jie: s.primaryJie || 1, status: s.status || 2, timeStr: '' }];
    }
    return [];
  }

  // Cross-semester course index loaded lazily from local courses_cache_*.json
  const crossSemesterIndex = { loaded: false, byLiveId: new Map(), byCourseName: new Map() };

  async function ensureCrossSemesterIndex() {
    if (crossSemesterIndex.loaded) return crossSemesterIndex;
    const invoke = getInvoke();
    if (!invoke) return crossSemesterIndex;
    const sems = Array.isArray(state.allSemesters) && state.allSemesters.length > 0
      ? state.allSemesters
      : [{ value: state.currentSemesterId || 'default', label: '' }];
    for (const sem of sems) {
      try {
        const raw = await invoke('load_courses_cache', {
          semesterId: String(sem.value),
          accountKey: state.accountKey,
        });
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const courses = Array.isArray(parsed?.courses) ? parsed.courses : [];
        const semLabel = sem.label || sem.text || (sem.value === '16' ? '2025-2026第一学期' : sem.value === '17' ? '2025-2026第二学期' : sem.value === '18' ? '2026-2027第一学期' : `学期${sem.value}`);
        for (const c of courses) {
          if (!crossSemesterIndex.byCourseName.has(c.courseName)) {
            crossSemesterIndex.byCourseName.set(c.courseName, c);
          }
          for (const s of c.sessions || []) {
            for (const p of getSessionPlayablePeriods(s)) {
              const pid = String(p.id || '');
              if (pid) {
                crossSemesterIndex.byLiveId.set(pid, {
                  semLabel,
                  courseName: c.courseName,
                  week: s.week,
                  weekDay: s.weekDay,
                  jie: p.jie || '',
                  sectionLabel: s.sectionLabel || '',
                });
              }
            }
          }
        }
      } catch {}
    }
    crossSemesterIndex.loaded = true;
    return crossSemesterIndex;
  }

  function buildLiveLookupForCourse(course, fallbackCourseName = '') {
    let target = course;
    if ((!target || !target.sessions?.length) && fallbackCourseName) {
      target = crossSemesterIndex.byCourseName.get(fallbackCourseName) || null;
    }
    const map = new Map();
    if (!target) return map;
    for (const s of target.sessions || []) {
      const periods = getSessionPlayablePeriods(s);
      for (const p of periods) {
        const pid = String(p.id);
        if (p.jie) map.set(`${s.week}_${p.jie}`, pid);
        if (!map.has(String(s.week))) map.set(String(s.week), pid);
        if (!map.has('default')) map.set('default', pid);
      }
    }
    return map;
  }

  function cueTimeToSeconds(ts) {
    const parts = String(ts || '').trim().split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function cleanSubtitleText(raw) {
    let t = String(raw || '').trim();
    if (!t) return '';
    // Safe light denoising: drop standalone vocal fillers and collapse immediate short repeats
    t = t.replace(/(?:^|[\s，。；、])(?:嗯+|啊+|呃+|额+|哦+|哎+)(?=[\s，。；、]|$)/g, ' ');
    t = t.replace(/(\S{1,4})(?:\s+\1)+/g, '$1');
    return t.replace(/\s+/g, ' ').trim();
  }

  function normalizeForMatch(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  function makeBigrams(normStr) {
    const set = new Set();
    for (let i = 0; i < normStr.length - 1; i++) {
      set.add(normStr.slice(i, i + 2));
    }
    return set;
  }

  function resolveQuoteToTimestamp(quote, cueIndex) {
    if (!quote || !Array.isArray(cueIndex) || cueIndex.length === 0) return null;
    const qNorm = normalizeForMatch(quote);
    if (qNorm.length < 3) return null;

    // Pass 1: exact substring match on single cue or pair of adjacent cues (same period)
    for (let i = 0; i < cueIndex.length; i++) {
      const c = cueIndex[i];
      if (c.norm && c.norm.includes(qNorm)) {
        return c;
      }
      if (i + 1 < cueIndex.length && cueIndex[i + 1].liveId === c.liveId) {
        const pairNorm = `${c.norm}${cueIndex[i + 1].norm}`;
        if (pairNorm.includes(qNorm)) {
          return c;
        }
      }
    }

    // Pass 2: 2-gram overlap sliding window scoring (handles minor ASR differences)
    const qBigrams = makeBigrams(qNorm);
    if (qBigrams.size === 0) return null;
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < cueIndex.length; i++) {
      const c = cueIndex[i];
      let winNorm = c.norm;
      if (i + 1 < cueIndex.length && cueIndex[i + 1].liveId === c.liveId) {
        winNorm += cueIndex[i + 1].norm;
      }
      if (!winNorm) continue;
      let hit = 0;
      for (const bg of qBigrams) {
        if (winNorm.includes(bg)) hit += 1;
      }
      const score = hit / qBigrams.size;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return bestScore >= 0.35 ? best : null;
  }

  function replaceQuotesWithTimestamps(mdText, cueIndex) {
    if (!mdText || !Array.isArray(cueIndex) || cueIndex.length === 0) return mdText;
    return String(mdText).replace(/\[\s*原文\s*[:：]\s*([^\]\n]+?)\s*\]/g, (_full, quote) => {
      const hit = resolveQuoteToTimestamp(quote, cueIndex);
      if (!hit) return '';
      const jiePart = hit.jie ? `第${hit.jie}节` : '';
      return `[第${hit.week}周${jiePart} ${hit.time}]`;
    });
  }

  async function collectSubtitlesForSelection(course, selectedIds, onProgress, _mode = 'extract') {
    const chosen = course.sessions
      .filter((s) => selectedIds.includes(String(s.primaryId)))
      .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));

    const formatCuesPure = (cues) =>
      cues.map((c) => cleanSubtitleText(c.text)).filter(Boolean).join(' ');

    const blocks = [];
    const items = [];
    const partialWarnings = [];
    const cueIndex = [];
    for (let i = 0; i < chosen.length; i++) {
      const s = chosen[i];
      const periods = getSessionPlayablePeriods(s);
      const label = `第${s.week}周${s.sectionLabel || ''}`;
      const subParts = [];
      const lessonCues = [];
      for (let pi = 0; pi < periods.length; pi++) {
        const p = periods[pi];
        const pLabel = p.jie ? `第${s.week}周第${p.jie}节` : label;
        onProgress(`正在读取字幕 ${i + 1}/${chosen.length}（${pLabel} ${pi + 1}/${periods.length}）…`);
        const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: p.id });
        if (resp?.ok && resp.hasSubtitle && resp.vtt) {
          const cues = parseVtt(resp.vtt);
          if (cues.length > 0) {
            const pTime = p.timeStr ? ` ${p.timeStr}` : '';
            subParts.push(`--- ${pLabel}${pTime} ---\n${formatCuesPure(cues)}`);
            for (const c of cues) {
              const entry = {
                liveId: String(p.id),
                week: s.week,
                jie: p.jie || '',
                time: c.time,
                sec: cueTimeToSeconds(c.time),
                text: c.text,
                norm: normalizeForMatch(c.text),
              };
              lessonCues.push(entry);
              cueIndex.push(entry);
            }
          }
        }
      }
      if (subParts.length > 0) {
        if (subParts.length < periods.length) {
          partialWarnings.push(`${label}（仅 ${subParts.length}/${periods.length} 小节有字幕）`);
        }
        const block = `=== ${label}（${s.dateStr || ''} ${s.place || ''}，共 ${subParts.length}/${periods.length} 小节）===\n${subParts.join('\n\n')}`;
        blocks.push(block);
        items.push({ session: s, liveId: String(s.primaryId), label, block, charLen: block.length, cues: lessonCues });
      }
    }
    return { blocks, items, count: chosen.length, partialWarnings, cueIndex };
  }

  function isRetryableAiError(err) {
    const s = String(err || '').toLowerCase();
    return (
      s.includes('429') ||
      s.includes('too many requests') ||
      s.includes('rate limit') ||
      s.includes('10054') ||
      s.includes('10060') ||
      s.includes('timed out') ||
      s.includes('timeout') ||
      s.includes('connection reset') ||
      s.includes('temporarily') ||
      s.includes('502') ||
      s.includes('503') ||
      s.includes('504')
    );
  }

  function updateTaskChipDom(kind, task) {
    const chip = root.querySelector(`[data-ai-task-chip="${kind}:${task.id}"]`);
    if (!chip) return;
    chip.className = `xrh-ai-task-chip is-${task.status}${task.isFocused ? ' is-focused' : ''}`;
    const meta = chip.querySelector('.xrh-ai-task-meta');
    if (meta) {
      if (task.status === 'pending') meta.textContent = '排队中';
      else if (task.status === 'running') meta.textContent = `${task.chars || 0} 字 · ${task.tokPerSec || 0} tok/s`;
      else if (task.status === 'done') meta.textContent = `已完成 · ${Math.round((task.elapsedSec || 0) * 10) / 10}s`;
      else if (task.status === 'cancelled') meta.textContent = '已取消';
      else meta.textContent = '失败';
    }
  }

  function syncFocusedTaskToMod(kind, mod, task) {
    mod.focusedTaskId = task.id;
    mod.reasoningMd = task.reasoningMd || '';
    mod.resultMd = task.resultMd || '';
    mod.reasoningOpen = task.reasoningOpen ?? (Boolean(task.reasoningMd) && !task.resultMd);
    mod.reasonAutoCollapsed = Boolean(task.reasonAutoCollapsed);
    mod.liveTokPerSec = task.tokPerSec || 0;
    for (const q of mod.queue || []) q.isFocused = q.id === task.id;
  }

  async function invokeAiChatStreaming(kind, course, systemPrompt, userPrompt, taskObj = null) {
    const invoke = getInvoke();
    const listen = window.__TAURI__?.event?.listen;
    const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
    const lookup = buildLiveLookupForCourse(course);
    const task = taskObj || {
      id: `single_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: '当前任务',
      status: 'running',
      chars: 0,
      tokPerSec: 0,
      reasoningMd: '',
      resultMd: '',
      reasoningOpen: true,
      reasonAutoCollapsed: false,
      usage: null,
      elapsedSec: 0,
      isFocused: true,
    };

    const runAttempt = async (attempt) => {
      if (mod.cancelled) throw new Error('__CANCELLED__');
      const streamId = `${kind}_${task.id}_${attempt}_${Date.now()}`;
      if (!mod.activeStreamIds) mod.activeStreamIds = [];
      mod.activeStreamIds.push(streamId);

      let unlisten = null;
      let flushTimer = null;
      let lastRenderedReasonLen = 0;
      task.status = 'running';
      task.reasoningMd = '';
      task.resultMd = '';
      task.reasoningOpen = true;
      task.reasonAutoCollapsed = false;
      task.usage = null;
      task.tokPerSec = 0;
      task.chars = 0;

      const isFocusedNow = () => !mod.focusedTaskId || mod.focusedTaskId === task.id;
      if (isFocusedNow()) {
        syncFocusedTaskToMod(kind, mod, task);
        mod.lastUsage = null;
      }
      updateTaskChipDom(kind, task);

      const tStreamStart = performance.now();
      let capturedUsage = null;

      const flushDom = () => {
        flushTimer = null;
        const elapsedSec = Math.max(0.2, (performance.now() - tStreamStart) / 1000);
        const totalChars = (task.reasoningMd?.length || 0) + (task.resultMd?.length || 0);
        const approxTokPerSec = Math.round(((totalChars / 1.55) / elapsedSec) * 10) / 10;
        task.chars = totalChars;
        task.tokPerSec = approxTokPerSec;
        updateTaskChipDom(kind, task);

        if (!isFocusedNow()) return;
        mod.reasoningMd = task.reasoningMd;
        mod.resultMd = task.resultMd;
        mod.liveTokPerSec = approxTokPerSec;

        const targetTab = kind === 'extract' ? 'ai_extract' : 'ai_summary';
        if (state.activeTab !== targetTab) {
          lastRenderedReasonLen = 0;
          return;
        }
        const box = root.querySelector(`#xrh-ai-result-${kind}`);
        const prog = root.querySelector(`#xrh-ai-${kind}-progress`);
        const reasonEl = root.querySelector(`#xrh-ai-reason-body-${kind}`);
        const reasonTitle = root.querySelector(`#xrh-ai-reason-title-${kind}`);
        const reasonWrap = root.querySelector(`#xrh-ai-reason-wrap-${kind}`);

        if (task.reasoningMd && reasonEl && mod.reasoningOpen) {
          const nearBottom = reasonEl.scrollHeight - reasonEl.scrollTop - reasonEl.clientHeight < 48;
          if (lastRenderedReasonLen > 0 && lastRenderedReasonLen <= task.reasoningMd.length) {
            const delta = task.reasoningMd.slice(lastRenderedReasonLen);
            if (delta) reasonEl.insertAdjacentText('beforeend', delta);
          } else {
            reasonEl.textContent = task.reasoningMd;
          }
          lastRenderedReasonLen = task.reasoningMd.length;
          if (nearBottom) reasonEl.scrollTop = reasonEl.scrollHeight;
        }
        if (reasonTitle) {
          reasonTitle.textContent = task.resultMd
            ? `已深度思考（${task.reasoningMd.length} 字）`
            : `正在深度思考…（${task.reasoningMd.length} 字 · ${approxTokPerSec} tok/s）`;
        }

        if (task.resultMd) {
          if (reasonWrap && mod.reasoningOpen && !task.reasonAutoCollapsed) {
            task.reasonAutoCollapsed = true;
            mod.reasonAutoCollapsed = true;
            mod.reasoningOpen = false;
            task.reasoningOpen = false;
            reasonWrap.classList.remove('is-open');
            if (reasonEl) reasonEl.hidden = true;
          }
          if (box) box.innerHTML = renderMarkdown(task.resultMd, lookup);
          else render();
          if (prog) prog.textContent = `正在生成…（已输出 ${task.resultMd.length} 字 · ${approxTokPerSec} tok/s）`;
        } else if (task.reasoningMd) {
          if (prog) prog.textContent = '';
          if (!reasonWrap) {
            render();
            lastRenderedReasonLen = task.reasoningMd.length;
          }
        }
      };

      const scheduleFlush = () => {
        if (flushTimer !== null) return;
        flushTimer = setTimeout(flushDom, 140);
      };

      if (listen) {
        try {
          unlisten = await listen('ai-stream-delta', (ev) => {
            const p = ev?.payload || {};
            if (p.streamId !== streamId) return;
            if (p.usage) {
              capturedUsage = p.usage;
              task.usage = p.usage;
              if (isFocusedNow()) mod.lastUsage = p.usage;
            }
            if (p.reasoning) {
              task.reasoningMd += p.reasoning;
              scheduleFlush();
            }
            if (p.delta) {
              task.resultMd += p.delta;
              scheduleFlush();
            }
          });
        } catch {}
      }

      const tStart = performance.now();
      try {
        const full = await invoke('run_ai_chat', { systemPrompt, userPrompt, streamId });
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        const elapsedSec = Math.max(0.1, (performance.now() - tStart) / 1000);
        task.elapsedSec = elapsedSec;
        task.resultMd = full;
        task.usage = capturedUsage;
        task.status = 'done';
        if (isFocusedNow()) {
          mod.lastElapsedSec = elapsedSec;
          mod.lastUsage = capturedUsage;
          mod.resultMd = full;
        }
        updateTaskChipDom(kind, task);
        if (capturedUsage && course) {
          const pt = capturedUsage.promptTokens || 0;
          const ct = capturedUsage.completionTokens || 0;
          const cached = capturedUsage.cachedTokens || 0;
          const entry = {
            promptTokens: pt,
            completionTokens: ct,
            cachedTokens: cached,
            totalTokens: capturedUsage.totalTokens || (pt + ct),
            elapsedSec,
            hitRate: pt > 0 ? Math.round((cached / pt) * 1000) / 10 : 0,
            lessonsCount: mod.selectedIds.length,
            updatedAt: Date.now(),
          };
          mod.usageByCourse = saveAiCourseUsage(kind, course.courseName, entry);
        }
        return full;
      } finally {
        if (flushTimer !== null) clearTimeout(flushTimer);
        if (typeof unlisten === 'function') unlisten();
        mod.activeStreamIds = (mod.activeStreamIds || []).filter((id) => id !== streamId);
      }
    };

    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await runAttempt(attempt);
      } catch (err) {
        const msg = String(err || '');
        if (msg.includes('__CANCELLED__') || mod.cancelled) {
          task.status = 'cancelled';
          updateTaskChipDom(kind, task);
          throw new Error('__CANCELLED__');
        }
        if (attempt < maxRetries && isRetryableAiError(msg)) {
          const delayMs = attempt === 0 ? 1500 : 3500;
          task.status = 'pending';
          updateTaskChipDom(kind, task);
          const chipMeta = root.querySelector(`[data-ai-task-chip="${kind}:${task.id}"] .xrh-ai-task-meta`);
          if (chipMeta) chipMeta.textContent = `重试中(${attempt + 1}/${maxRetries})…`;
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        task.status = 'error';
        task.error = msg;
        updateTaskChipDom(kind, task);
        throw err;
      }
    }
  }

  async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let nextIdx = 0;
    const n = Math.max(1, Math.min(limit, items.length));
    const runners = Array.from({ length: n }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        results[idx] = await worker(items[idx], idx);
      }
    });
    await Promise.all(runners);
    return results;
  }

  function getGeneratedLiveIdsForCourse(kind, course) {
    const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
    const set = new Set();
    if (!course) return set;
    for (const h of mod.history || []) {
      if (h.courseName === course.courseName && Array.isArray(h.liveIds)) {
        for (const id of h.liveIds) set.add(String(id));
      }
    }
    return set;
  }

  function openDuplicateLessonModal(dupCount, newCount, options = {}) {
    const onlyNewLabel = options.onlyNewLabel || `仅生成未完成的（${newCount}）`;
    const overwriteLabel = options.overwriteLabel || '覆盖重新生成';
    const keepLabel = options.keepLabel || '保留旧记录并新增';
    return new Promise((resolve) => {
      document.getElementById('xrh-ai-dup-modal')?.remove();
      const back = document.createElement('div');
      back.id = 'xrh-ai-dup-modal';
      back.className = 'xrh-alert-backdrop';
      back.innerHTML = `
        <div class="xrh-alert-dialog xrh-alert-dialog-wide" role="dialog" aria-modal="true">
          <div class="xrh-alert-title">发现 ${dupCount} 节已生成过记录</div>
          <div class="xrh-alert-desc">${newCount > 0 ? `当前共选中 ${dupCount + newCount} 节，其中 ${newCount} 节尚未生成，${dupCount} 节已有历史记录。` : `当前选中的 ${dupCount} 节课均已有历史记录。`}请选择处理方式：</div>
          <div class="xrh-alert-actions xrh-alert-actions-dup">
            ${newCount > 0 ? `<button type="button" class="xrh-btn xrh-btn-primary" data-dup-act="only_new">${escapeHtml(onlyNewLabel)}</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-danger" data-dup-act="overwrite">${escapeHtml(overwriteLabel)}</button>
            <button type="button" class="xrh-btn" data-dup-act="keep">${escapeHtml(keepLabel)}</button>
            <button type="button" class="xrh-btn xrh-alert-cancel" data-dup-act="cancel">取消</button>
          </div>
        </div>`;
      document.body.appendChild(back);
      const close = (val) => {
        back.remove();
        resolve(val);
      };
      back.addEventListener('click', (e) => {
        if (e.target === back) close('cancel');
      });
      back.querySelectorAll('[data-dup-act]').forEach((b) => {
        b.addEventListener('click', () => close(b.dataset.dupAct));
      });
    });
  }

  const EXTRACT_SYSTEM_PROMPT =
    '你是一名细致、务实的大学课程助教。请基于提供的课堂字幕内容，按用户要求的维度提取具体且有价值的提醒信息。\n' +
    '【完整性与防遗漏规则】\n' +
    '1. 请仔细检查**每一小节的开头与结尾段落**，以及课堂中老师**反复强调、语气加重**的地方，教师通常在此布置作业、强调易错点、预告考试范围或说明提交要求。\n' +
    '2. 课堂字幕为语音识别（ASR）生成，可能存在同音错别字或口语化表达（例如："平时成绩/平时分/随堂/签到/点名"、"作业/大作业/习题册/图纸/报告/论文/发邮箱/下周交/截止"、"考不考/重点/会考/常错/易错/扣分/必须掌握/注意/选择/填空/计算/证明"、"不考/跳过/了解即可"）。请结合上下文合理识别，不要因为老师没有直说“考试”二字就漏掉关键考点或易错提醒！\n' +
    '3. 每条提取出来的要点必须在末尾附带一句**来自字幕原文的连续 8～15 字短句**作为精准出处（不要自己编造时间戳），严格使用格式：[原文:字幕原话片段]（如 [原文:班级已经建立微信群请大家加入]）。\n' +
    '4. 思考时请仅列提纲与关键定位，严禁在思考过程中逐字复述字幕原文。\n' +
    '5. 使用清晰的 Markdown 排版，数学公式请用 `$...$` 或 `$$...$$` 表示。';

  const SUMMARY_SYSTEM_PROMPT =
    '你是一名大学课程笔记整理专家。请严格基于提供的课堂字幕内容做全面、结构化的归纳总结，不要遗漏任何主要知识点或教师布置的作业/要求。\n' +
    '【完整性与防遗漏规则】\n' +
    '1. 请同时留意**每一小节的开头与结尾段落**的作业布置、课程通知与下节预告。\n' +
    '2. 字幕为语音识别（ASR）生成，请结合上下文自动纠正明显同音错别字（尤其是专业术语与课程要求）。\n' +
    '3. 输出结构包含：## 本次内容总览、## 知识大纲、## 核心概念与结论/公式、## 课堂例题与讲解思路、## 课后复习与作业/要求。\n' +
    '4. 思考时请仅列提纲与关键定位，严禁在思考过程中逐字复述字幕原文。\n' +
    '5. 使用清晰的 Markdown 排版，数学公式请用 `$...$` 或 `$$...$$` 表示。';

  async function runAiTaskPipeline(kind) {
    const isExtract = kind === 'extract';
    const mod = isExtract ? state.aiExtract : state.aiSummary;
    const course = state.courses.find((c) => c.key === mod.courseKey);
    const invoke = getInvoke();
    if (!course || !invoke || mod.running) return;
    if (mod.selectedIds.length === 0) {
      mod.error = '请至少选择一节课次';
      render();
      return;
    }

    const chosenDims = [];
    if (isExtract) {
      if (mod.tags.exam) chosenDims.push('考试重点（考点、题型、重点章节、不考内容，以及老师反复强调的核心概念、易错点、常扣分点与必须掌握的内容）');
      if (mod.tags.req) chosenDims.push('课程要求（平时分/实验/期末分数划分、考勤、作业布置与截止时间、格式与规范要求）');
      if (mod.tags.other) chosenDims.push('其他注意事项（调课、答疑、参考书、提交方式、工具/软件/平台使用、时间与进度提醒、下节课预告等）');
      if (mod.customPrompt.trim()) chosenDims.push(`用户自定义重点：${mod.customPrompt.trim()}`);
      if (chosenDims.length === 0) {
        mod.error = '请至少勾选一个提取维度或输入自定义要求';
        render();
        return;
      }
    }

    // Scheme A: check for already-generated lessons before starting
    const genSet = getGeneratedLiveIdsForCourse(kind, course);
    let targetIds = [...mod.selectedIds];
    let dupPolicy = 'keep';
    const dupIds = targetIds.filter((id) => genSet.has(String(id)));
    const newIds = targetIds.filter((id) => !genSet.has(String(id)));
    if (dupIds.length > 0) {
      const choice = await openDuplicateLessonModal(dupIds.length, newIds.length);
      if (choice === 'cancel') return;
      dupPolicy = choice;
      if (choice === 'only_new') targetIds = newIds;
    }
    if (targetIds.length === 0) return;

    const deleteOldHistoryForLiveIds = async (liveIdList) => {
      const idSet = new Set(liveIdList.map(String));
      const toDel = (mod.history || []).filter(
        (h) => h.courseName === course.courseName && Array.isArray(h.liveIds) && h.liveIds.some((lid) => idSet.has(String(lid)))
      );
      for (const h of toDel) {
        await invoke('delete_ai_history', { id: h.id, accountKey: state.accountKey }).catch(() => {});
        mod.history = mod.history.filter((x) => x.id !== h.id);
      }
    };

    mod.running = true;
    mod.cancelled = false;
    mod.previewHidden = false;
    mod.error = '';
    mod.queue = [];
    mod.focusedTaskId = null;
    mod.activeStreamIds = [];
    mod.resultMd = '';
    mod.reasoningMd = '';
    mod.runningCourseName = course.courseName;
    mod.runningSemesterId = state.currentSemesterId || '';
    mod.progressText = '准备读取选中课次字幕…';
    invoke('reset_ai_cancel').catch(() => {});
    render();

    const systemPrompt = isExtract ? EXTRACT_SYSTEM_PROMPT : SUMMARY_SYSTEM_PROMPT;
    // Prefix cache optimization: immutable course transcript ALWAYS comes before mutable dimensions/questions
    const buildLessonPrompt = (it) =>
      isExtract
        ? `课程：${course.courseName}\n课次：${it.label}\n\n课堂字幕：\n${it.block}\n\n---\n请根据以上字幕，提取以下维度：\n- ${chosenDims.join('\n- ')}`
        : `课程：${course.courseName}\n课次：${it.label}\n\n全部字幕内容：\n${it.block}`;

    try {
      const cfg = await invoke('get_ai_config').catch(() => ({ concurrency: 3 }));
      const concurrency = Math.max(1, Math.min(5, Number(cfg?.concurrency || 3)));

      const { items, partialWarnings, cueIndex } = await collectSubtitlesForSelection(course, targetIds, (t) => {
        mod.progressText = t;
        const el = root.querySelector(`#xrh-ai-${kind}-progress`);
        if (el) el.textContent = t;
      }, isExtract ? 'extract' : 'summary');

      if (mod.cancelled) throw new Error('__CANCELLED__');
      if (items.length === 0) {
        mod.error = isExtract ? '所选课次暂无官方字幕可供分析' : '所选课次暂无官方字幕可供总结';
        mod.running = false;
        render();
        return;
      }
      if (partialWarnings.length > 0) {
        showToast(`注意：${partialWarnings.join('、')} 字幕不完整`, 'info');
      }

      const resolveOutput = (rawMd, cues) => (isExtract ? replaceQuotesWithTimestamps(rawMd, cues || cueIndex) : rawMd);
      const isPerLesson = mod.outputMode === 'per_lesson' && items.length > 1;
      const useMapReduce = !isPerLesson && items.length > 1;

      if (dupPolicy === 'overwrite') {
        await deleteOldHistoryForLiveIds(items.map((x) => x.liveId));
      }

      const outputMode = mod.outputMode === 'per_lesson' && items.length > 1 ? 'per_lesson' : 'merge';
      const reqItems = items.map((it, idx) => ({
        id: `l_${idx}`,
        liveId: String(it.liveId),
        label: it.label,
        title: `${course.courseName} · ${it.label} ${isExtract ? '要点' : '总结'}`,
        userPrompt: buildLessonPrompt(it),
        cues: isExtract
          ? (it.cues || []).map((c) => ({
              liveId: String(c.liveId),
              week: Number(c.week) || 0,
              jie: String(c.jie || ''),
              time: String(c.time || ''),
              norm: String(c.norm || ''),
            }))
          : [],
      }));

      const reducePrefix = isExtract
        ? `课程：${course.courseName}\n\n以下是 ${items.length} 节课分别提取出的要点：`
        : `课程：${course.courseName}\n\n请将以下 ${items.length} 节课的分节笔记整合为一份结构清晰、无遗漏的课程总复习笔记（保留所有核心公式、例题思路与课后作业/要求）：`;
      const reduceSuffix = isExtract
        ? `---\n请按维度合并去重汇总，提取维度：\n- ${chosenDims.join('\n- ')}\n**严禁删减任何作业要求、考试重点或末尾的 [第X周第Y节 MM:SS] / [原文:...] 出处**。`
        : '';

      await syncBgAiStatusOnMount();
      const st = await invoke('start_bg_ai_batch', {
        req: {
          kind,
          courseName: course.courseName,
          accountKey: state.accountKey,
          outputMode,
          systemPrompt,
          reducePrefix,
          reduceSuffix,
          concurrency,
          items: reqItems,
        },
      });
      applyBgAiBatchStatus(kind, st, false);
      showToast(`已启动后台 AI ${isExtract ? '要点提取' : '归纳总结'}`, 'info');
    } catch (err) {
      const msg = String(err || '');
      mod.running = false;
      mod.progressText = '';
      mod.error = msg.includes('__CANCELLED__') ? '' : msg;
      if (mod.error) showToast(mod.error, 'error');
      render();
    }
  }

  let bgAiBatchUnlisten = null;
  let bgAiDeltaUnlisten = null;
  const bgAiStreamState = { extract: {}, summary: {} };

  function applyBgAiBatchStatus(kind, st, showFinishToast = false) {
    if (!st) return;
    const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
    const wasRunning = mod.running;
    mod.running = Boolean(st.running);
    mod.progressText = st.progressText || '';
    if (st.courseName) {
      mod.runningCourseName = st.courseName;
      const c = state.courses.find((x) => x.courseName === st.courseName);
      // Only sync mod.courseKey when that course exists in the CURRENT semester (prevents cross-semester hijack!)
      if (c && (!mod.courseKey || (st.running && mod.courseKey !== c.key))) {
        mod.courseKey = c.key;
      }
    }
    if (Array.isArray(st.queue)) {
      const prevMap = new Map((mod.queue || []).map((q) => [q.id, q]));
      mod.queue = st.queue.map((q) => {
        const prev = prevMap.get(q.id);
        const startMs = prev?.streamStartMs || (q.startedAtMs ? Number(q.startedAtMs) : 0);
        return {
          id: q.id,
          streamId: q.streamId || '',
          label: q.label || q.id,
          status: q.status || 'pending',
          chars: q.chars || prev?.chars || 0,
          tokPerSec: q.tokPerSec || prev?.tokPerSec || 0,
          startedAtMs: q.startedAtMs || prev?.startedAtMs || 0,
          streamStartMs: startMs,
          reasoningMd: q.reasoningMd || prev?.reasoningMd || '',
          resultMd: q.resultMd || prev?.resultMd || '',
          reasoningOpen: prev?.reasoningOpen ?? false,
          reasonAutoCollapsed: prev?.reasonAutoCollapsed ?? false,
          elapsedSec: q.elapsedSec || 0,
          error: q.error || '',
          isFocused: prev ? Boolean(prev.isFocused) : false,
        };
      });
      if (mod.queue.length > 0 && !mod.queue.some((q) => q.isFocused)) {
        const prefer = (mod.focusedTaskId && mod.queue.find((q) => q.id === mod.focusedTaskId))
          || mod.queue.find((q) => q.id === 'reduce')
          || mod.queue.find((q) => q.status === 'running')
          || mod.queue[0];
        if (prefer) {
          prefer.isFocused = true;
          mod.focusedTaskId = prefer.id;
        }
      }
      const focused = mod.queue.find((q) => q.isFocused);
      if (focused && (focused.resultMd || focused.reasoningMd)) {
        mod.resultMd = focused.resultMd || mod.resultMd;
        mod.reasoningMd = focused.reasoningMd || mod.reasoningMd;
      }
    }
    if (st.resultMd && !st.running) mod.resultMd = st.resultMd;
    // Clear stale error automatically when a new batch is actively running without error
    if (st.running && !st.error) mod.error = '';
    else if (st.error) mod.error = st.error;

    if (wasRunning && !mod.running) {
      loadAiHistories().then(() => { if (state.activeTab === `ai_${kind}` || state.activeTab === 'ai_history') render(); });
      if (showFinishToast) {
        if (st.cancelled) showToast('已取消 AI 生成任务', 'info');
        else if (st.error) showToast(st.error, 'error');
        else showToast(`后台 AI ${kind === 'extract' ? '要点提取' : '归纳总结'}已完成并保存`, 'success');
      }
    }
    if (state.activeTab === `ai_${kind}`) render();
  }

  async function syncBgAiStatusOnMount() {
    const invoke = getInvoke();
    if (!invoke) return;
    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgAiBatchUnlisten) {
      try {
        bgAiBatchUnlisten = await listen('bg-ai-batch-status', (ev) => {
          const st = ev?.payload;
          if (st?.kind) applyBgAiBatchStatus(st.kind, st, true);
        });
      } catch {}
    }
    if (listen && !bgAiDeltaUnlisten) {
      try {
        let timer = null;
        const schedule = (kind) => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = null;
            if (state.activeTab !== `ai_${kind}`) return;
            const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
            const focused = (mod.queue || []).find((q) => q.isFocused) || (mod.queue || [])[0];
            if (!focused) return;
            const course = state.courses.find((c) => c.key === mod.courseKey);
            const lookup = buildLiveLookupForCourse(course, mod.runningCourseName);
            const reasonEl = root.querySelector(`#xrh-ai-reason-body-${kind}`);
            const reasonTitle = root.querySelector(`#xrh-ai-reason-title-${kind}`);
            const box = root.querySelector(`#xrh-ai-result-${kind}`);
            if (focused.reasoningMd && reasonEl && mod.reasoningOpen) {
              const nearBottom = reasonEl.scrollHeight - reasonEl.scrollTop - reasonEl.clientHeight < 48;
              reasonEl.textContent = focused.reasoningMd;
              if (nearBottom) reasonEl.scrollTop = reasonEl.scrollHeight;
            }
            if (reasonTitle) {
              const spdTxt = focused.tokPerSec > 0 ? ` · ${focused.tokPerSec} tok/s` : '';
              reasonTitle.textContent = focused.resultMd
                ? `已深度思考（${focused.reasoningMd.length} 字）`
                : `正在深度思考…（${focused.reasoningMd.length} 字${spdTxt}）`;
            }
            if (focused.resultMd && box) {
              box.innerHTML = renderMarkdown(focused.resultMd, lookup);
            } else if ((focused.reasoningMd || focused.resultMd) && !box && !reasonEl) {
              render();
            }
            updateTaskChipDom(kind, focused);
          }, 160);
        };
        const estimateTokensMixed = (text) => {
          if (!text) return 0;
          let cjk = 0;
          for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code >= 0x4e00 && code <= 0x9fff) cjk++;
          }
          const other = Math.max(0, text.length - cjk);
          return (cjk / 1.5) + (other / 3.8);
        };
        bgAiDeltaUnlisten = await listen('ai-stream-delta', (ev) => {
          const p = ev?.payload || {};
          if (!p.streamId || p.done) return;
          for (const k of ['extract', 'summary']) {
            const mod = k === 'extract' ? state.aiExtract : state.aiSummary;
            const task = (mod.queue || []).find((q) => q.streamId === p.streamId);
            if (!task) continue;
            if (!task.streamStartMs) {
              task.streamStartMs = task.startedAtMs ? Number(task.startedAtMs) : Date.now();
            }
            if (p.reasoning) task.reasoningMd = (task.reasoningMd || '') + p.reasoning;
            if (p.delta) task.resultMd = (task.resultMd || '') + p.delta;
            const fullTxt = `${task.reasoningMd || ''}${task.resultMd || ''}`;
            task.chars = fullTxt.length;
            const elapsedSec = Math.max(1.0, (Date.now() - task.streamStartMs) / 1000);
            const estTok = estimateTokensMixed(fullTxt);
            task.tokPerSec = Math.round((estTok / elapsedSec) * 10) / 10;
            if (task.isFocused) {
              mod.reasoningMd = task.reasoningMd || '';
              mod.resultMd = task.resultMd || '';
              mod.liveTokPerSec = task.tokPerSec;
              schedule(k);
            } else {
              updateTaskChipDom(k, task);
            }
          }
        });
      } catch {}
    }
    try {
      const [sExt, sSum] = await Promise.all([
        invoke('get_bg_ai_batch_status', { kind: 'extract' }).catch(() => null),
        invoke('get_bg_ai_batch_status', { kind: 'summary' }).catch(() => null),
      ]);
      if (sExt && (sExt.running || (sExt.finishedAtMs && sExt.finishedAtMs > 0))) applyBgAiBatchStatus('extract', sExt, false);
      if (sSum && (sSum.running || (sSum.finishedAtMs && sSum.finishedAtMs > 0))) applyBgAiBatchStatus('summary', sSum, false);
    } catch {}
  }

  async function exportExternalAiTaskPack(kind) {
    const isExtract = kind === 'extract';
    const mod = isExtract ? state.aiExtract : state.aiSummary;
    const course = state.courses.find((c) => c.key === mod.courseKey);
    const invoke = getInvoke();
    if (!course || !invoke || mod.selectedIds.length === 0) {
      showToast('请先选择课程和课次', 'info');
      return;
    }

    // Check for already-generated lessons before exporting (consistent with in-app generation)
    const genSet = getGeneratedLiveIdsForCourse(kind, course);
    let targetIds = [...mod.selectedIds];
    let dupPolicy = 'keep';
    const dupIds = targetIds.filter((id) => genSet.has(String(id)));
    const newIds = targetIds.filter((id) => !genSet.has(String(id)));
    if (dupIds.length > 0) {
      const choice = await openDuplicateLessonModal(dupIds.length, newIds.length, {
        onlyNewLabel: `仅导出未完成的（${newIds.length}）`,
        overwriteLabel: '全部导出（导入时覆盖）',
        keepLabel: '保留旧记录并新增',
      });
      if (choice === 'cancel') return;
      dupPolicy = choice === 'overwrite' ? 'overwrite' : 'keep';
      if (choice === 'only_new') targetIds = newIds;
    }
    if (targetIds.length === 0) return;

    showToast('正在打包字幕与 AI 操作指南…', 'info');
    try {
      const { items } = await collectSubtitlesForSelection(course, targetIds, () => {}, isExtract ? 'extract' : 'summary');
      if (items.length === 0) {
        showToast('所选课次暂无字幕可导出', 'error');
        return;
      }
      const taskName = isExtract ? '要点提取' : '字幕归纳总结';
      const promptGuide = [
        `# 外部 AI 任务操作指南（西电课程回放中心 · ${taskName}）`,
        '',
        '## 任务目标',
        `请根据压缩包中的 \`subtitles.json\`（或 \`subtitles.md\`），为课程 **《${course.courseName}》** 的以下 ${items.length} 节课完成 **${taskName}**。`,
        '',
        '## 内容要求',
        isExtract
          ? '- 按「考试重点」「课程要求」「其他注意事项」提取所有实质性提醒，每条要点末尾必须附带一句 8～15 字连续字幕原话：`[原文:字幕原话片段]`（不要自己编造时间戳，应用会自动回溯转换成原视频跳转按钮）。'
          : '- 输出结构包含：`## 本次内容总览`、`## 知识大纲`、`## 核心概念与结论/公式`、`## 课堂例题与讲解思路`、`## 课后复习与作业/要求`。',
        '- 数学公式请使用标准 LaTeX（`$...$` 或 `$$...$$`）。',
        '',
        '## 引用与内容校验的强制约束',
        '1. 每条 `[原文:...]` 必须是 `subtitles` 中 **8～15 字的逐字连续子串**。完成后必须用脚本逐条做「字符串包含 + 长度」校验，禁止人工抽查代替；任何一条不命中必须修正重验，直到全部通过。',
        '2. 字幕为语音识别（ASR）稿、错字多：**正文按正确术语整理**，但 **`[原文:...]` 内必须保留错字原样**，不得修正。',
        '',
        '## PDF 排版生成要求（独立 Skill）',
        '请下载独立 skill 压缩包并按其中规范生成符合要求的 **两份 PDF 文件**：',
        '- 仓库地址：`https://github.com/muhan-ad/xdyou-course-reply`',
        '- Skill 路径：`skills/study-guide-pdf.zip`',
        '- 直链下载：`https://raw.githubusercontent.com/muhan-ad/xdyou-course-reply/main/skills/study-guide-pdf.zip`',
        '',
        '解压后请先阅读 `study-guide-pdf/SKILL.md` 及 `references/` 中的格式与样式规范，使用其中脚本与模板为本次整理的知识点和考点生成符合 skill 要求的**两份 PDF 文件**。',
        '',
        '## 多任务并行说明',
        '如果本次需要同时处理多个数据包任务（例如同时整理多门课程、或要点提取与字幕归纳总结多个包），你可以开启子 agent 并行处理，提高效率。',
        '',
        '## 执行优先级（优先直接导入应用）',
        '### 方式 A（优先）：直接导入到应用历史',
        '如果你具备本地文件读写权限，请**优先**按以下强制约束将结果直接写入：',
        `\`%LOCALAPPDATA%\\XidianReplayHub\\ai_history_${state.accountKey}.json\``,
        '',
        '1. **【进程检查】** 写入前先检查「西电课程回放中心」进程状态；若应用正在运行且无法确认安全，改为降级为仅交付下方三件套（由用户在应用内导入）。',
        '2. **【备份】** 写入前**必须**将原 `ai_history_*.json` 复制为同目录备份文件（例如 `ai_history_*.json.bak`），并在最终汇报与使用说明中给出备份路径。',
        '3. **【模板对齐（严格核对值类型）】** 先读取一条同 `kind` 的现有记录作为模板，逐字段核对字段名与**值类型**。特别警告：`id`、`createdAt`、`liveIds` 数组元素**全部为字符串（string）**，禁止按常识写成数字！',
        '4. **【最小改动】** 仅在数组头部插入新记录，禁止改动其余已有记录的内容或编码（UTF-8）。',
        '5. **【写后校验与回滚】** 必须验证：JSON 可解析；总条数 = 原条数 + 新增数；新记录每个字段类型与下方样例完全一致。注意**“合法 JSON ≠ 应用可加载”**。校验失败立即用备份回滚。',
        '',
        '#### `ai_history_*.json` 真实记录样例（照抄字段名与类型）',
        '```json',
        '{',
        `  "id": "h_${Date.now()}",`,
        `  "kind": "${kind}",`,
        `  "courseName": "${course.courseName}",`,
        `  "title": "${course.courseName} · ${items[0].label} ${isExtract ? '要点' : '总结'}",`,
        '  "content": "这里填入完整 Markdown 正文（保留 [原文:...] 出处）",',
        `  "createdAt": "${Date.now()}",`,
        `  "liveIds": ["${items[0].liveId}"],`,
        '  "savedPaths": []',
        '}',
        '```',
        '',
        '### 方式 B（兜底）：若无法直接写入应用',
        '跳过直接写盘，确保完整交付下方「必须产出的文件」，用户在应用内点击「导入外部 AI 结果」即可一键导入并自动生成原视频跳转按钮。',
        '',
        '## 必须产出的文件（无论是否已直接导入，都要生成）',
        '1. **导入包**：`external_ai_result.xrhai.json`（严格按下方 JSON 格式，用于应用内一键导入兜底）',
        '2. **使用说明**：`使用说明.md`（简明说明：① 是否已直接导入应用及备份路径；② `external_ai_result.xrhai.json` 如何通过应用「导入外部 AI 结果」按钮导入；③ 两份 PDF 文件的保存位置与内容说明；④ 引用与类型校验结果摘要）',
        '3. **两份 PDF 文件**：严格按照 `study-guide-pdf` skill 的要求生成对应的两份 PDF 文件（重点知识点整理 PDF + 考试考点与掌握水平 PDF）',
        '',
        '### `external_ai_result.xrhai.json` 格式规范',
        '```json',
        '{',
        '  "format": "xrh-external-ai-result",',
        '  "version": 1,',
        `  "kind": "${kind}",`,
        `  "dupPolicy": "${dupPolicy}",`,
        `  "courseName": "${course.courseName}",`,
        '  "items": [',
        '    {',
        `      "liveId": "${items[0].liveId}",`,
        `      "label": "${items[0].label}",`,
        `      "title": "${course.courseName} · ${items[0].label} ${isExtract ? '要点' : '总结'}",`,
        '      "content": "这里填入完整 Markdown 正文（保留 [原文:...] 出处）"',
        '    }',
        '  ]',
        '}',
        '```',
        '',
        '## 任务结束后的强制汇报（必须包含这两点）',
        '1. **是否已将数据直接导入到应用内部**（是 / 否 + 原因；若直接写盘，必须同时说明：**写入时应用是否在运行**、**备份文件路径**、**写后校验结果（条数与逐字段类型核对）**）',
        '2. **是否已单独导出交付物**（`external_ai_result.xrhai.json` 导入包 + `使用说明.md` 使用说明 + 按 `study-guide-pdf` skill 生成的两份 PDF 文件的保存位置）',
        '',
      ].join('\n');

      const subsJson = JSON.stringify({
        courseName: course.courseName,
        semesterId: state.currentSemesterId || 'default',
        kind,
        dupPolicy,
        items: items.map((it) => ({ liveId: it.liveId, label: it.label, text: it.block })),
      }, null, 2);
      const subsMd = items.map((it) => `# ${it.label}\n\n${it.block}`).join('\n\n---\n\n');

      const res = await invoke('export_external_ai_pack', {
        suggestedName: `${sanitizeFilename(course.courseName)}_${taskName}_外部AI任务包_${items.length}节.zip`,
        promptGuideMd: promptGuide,
        subtitlesJson: subsJson,
        subtitlesMd: subsMd,
      });
      if (res?.ok) showToast(res.message || '导出外部 AI 任务包成功', 'success');
    } catch (err) {
      showToast(`导出任务包失败：${err}`, 'error');
    }
  }

  async function resolveQuotesForCourseContent(courseName, liveIds, content) {
    const invoke = getInvoke();
    if (!invoke || !content || !content.includes('[原文') || !Array.isArray(liveIds) || liveIds.length === 0) {
      return content;
    }
    const course = state.courses.find((c) => c.courseName === courseName);
    if (!course) return content;
    try {
      const { items } = await collectSubtitlesForSelection(course, liveIds.map(String), () => {}, 'extract');
      const allCues = [];
      for (const it of items || []) {
        for (const c of it.cues || []) {
          allCues.push({
            liveId: String(c.liveId),
            week: Number(c.week) || 0,
            jie: String(c.jie || ''),
            time: String(c.time || ''),
            norm: String(c.norm || ''),
          });
        }
      }
      if (allCues.length === 0) return content;
      const resolved = await invoke('resolve_quotes_for_md', { content, cues: allCues });
      return typeof resolved === 'string' && resolved.trim() ? resolved : content;
    } catch {
      return content;
    }
  }

  async function importExternalAiResultPack(kind) {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const data = await invoke('pick_and_read_external_ai_result');
      if (!data) return;
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length === 0) {
        showToast('结果包中没有可导入的 items 记录', 'error');
        return;
      }
      const targetKind = data.kind === 'summary' || data.kind === 'extract' ? data.kind : kind;
      const targetMod = targetKind === 'extract' ? state.aiExtract : state.aiSummary;
      const courseName = String(data.courseName || state.courses.find((c) => c.key === targetMod.courseKey)?.courseName || '课程');
      const shouldOverwrite = data.dupPolicy === 'overwrite';
      let savedCount = 0;
      for (const it of items) {
        let content = String(it.content || '').trim();
        if (!content) continue;
        const liveIds = it.liveId ? [String(it.liveId)] : (Array.isArray(it.liveIds) ? it.liveIds.map(String) : []);
        if (content.includes('[原文') && liveIds.length > 0) {
          content = await resolveQuotesForCourseContent(courseName, liveIds, content);
        }
        if (shouldOverwrite && liveIds.length > 0) {
          const idSet = new Set(liveIds.map(String));
          const toDel = (targetMod.history || []).filter(
            (h) => h.courseName === courseName && Array.isArray(h.liveIds) && h.liveIds.some((lid) => idSet.has(String(lid)))
          );
          for (const h of toDel) {
            await invoke('delete_ai_history', { id: h.id, accountKey: state.accountKey }).catch(() => {});
            targetMod.history = targetMod.history.filter((x) => x.id !== h.id);
          }
        }
        const title = String(it.title || `${courseName} · ${it.label || '外部AI'} ${targetKind === 'extract' ? '要点' : '总结'}`);
        await invoke('save_ai_history', {
          kind: targetKind,
          courseName,
          title,
          content,
          accountKey: state.accountKey,
          liveIds,
        });
        savedCount++;
      }
      await loadAiHistories();
      showToast(`已成功导入 ${savedCount} 条外部 AI 结果到「历史管理」`, 'success');
      render();
    } catch (err) {
      showToast(`导入外部 AI 结果失败：${err}`, 'error');
    }
  }

  function runAiExtractTask() {
    return runAiTaskPipeline('extract');
  }

  function runAiSummaryTask() {
    return runAiTaskPipeline('summary');
  }

  // ==================== Video Download Modal (Range 4-thread + Side-by-Side / Single) ====================
  let bgDlUnlisten = null;
  async function openHomeVideoDownloadModal(course) {
    if (!course) return;
    document.getElementById('xrh-home-dl-vid-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;

    let saveDir = '';
    let ffInfo = { installed: false, path: '' };
    let dlStatus = { running: false, pct: 0, stage: '', speedMb: 0 };
    try {
      [saveDir, ffInfo, dlStatus] = await Promise.all([
        invoke('get_course_ppt_dir', { courseName: course.courseName }).then((d) => d || invoke('get_default_save_dir')).catch(() => ''),
        invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
        invoke('get_bg_video_download_status').catch(() => ({ running: false })),
      ]);
    } catch {}

    const targets = [];
    const seenVidIds = new Set();
    for (const s of course.sessions) {
      if (s.status !== 2) continue;
      for (const p of getSessionPlayablePeriods(s)) {
        const lid = String(p.id);
        const disp = `第${s.week}周 ${WEEKDAY_NAMES[s.weekDay] || ''} ${p.jie ? `第${p.jie}节` : s.sectionLabel || ''}`.trim();
        if (seenVidIds.has(lid) || seenVidIds.has(`d:${disp}`)) continue;
        seenVidIds.add(lid);
        seenVidIds.add(`d:${disp}`);
        const t = `第${s.week}周_${WEEKDAY_NAMES[s.weekDay] || ''}${p.jie ? `_第${p.jie}节` : ''}`;
        targets.push({ liveId: lid, label: t, display: disp });
      }
    }
    if (targets.length === 0) {
      showToast(`「${course.courseName}」暂无可下载回放`, 'error');
      return;
    }

    let selectedIds = new Set([targets[0].liveId]);
    let layout = 'side_by_side';
    let streams = new Set([0, 1]);
    let includeSub = true;
    let pvOpen = false;
    let pvLoading = false;
    let pvLiveId = '';
    let pvUrls = [];
    let pvError = '';

    const loadPreviewUrls = async (targetLiveId) => {
      const lid = String(targetLiveId || '');
      if (!lid) return;
      pvOpen = true;
      pvLoading = true;
      pvError = '';
      pvLiveId = lid;
      if (document.getElementById('xrh-home-dl-vid-modal')) renderModal();
      try {
        const resp = await invoke('fetch_mp4_urls', { liveId: lid });
        pvUrls = Array.isArray(resp?.urls) ? resp.urls : [];
        if (pvUrls.length === 0) pvError = '未获取到该课次视频流地址';
      } catch (err) {
        pvUrls = [];
        pvError = `获取预览失败：${err}`;
      } finally {
        pvLoading = false;
        if (document.getElementById('xrh-home-dl-vid-modal')) renderModal();
      }
    };

    const renderPreviewBlock = () => {
      if (!pvOpen) return '';
      if (pvLoading) {
        return `<div style="margin-bottom:10px;padding:18px;border-radius:10px;background:#0f172a;color:#cbd5e1;font-size:12px;text-align:center;">正在获取画面预览…</div>`;
      }
      if (pvError) {
        return `<div style="margin-bottom:10px;padding:12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12px;">${escapeHtml(pvError)}</div>`;
      }
      const picked = [...streams].sort((a, b) => a - b).filter((i) => pvUrls[i]);
      const displayIdx = layout === 'single' ? picked.slice(0, 1) : picked;
      if (displayIdx.length === 0) {
        return `<div style="margin-bottom:10px;padding:14px;border-radius:10px;background:#f4f4f5;border:1px solid #e4e4e7;color:#52525b;font-size:12px;text-align:center;">当前勾选的画面路数不存在（该课次共检测到 ${pvUrls.length} 路视频流）</div>`;
      }
      return `
        <div style="margin-bottom:10px;display:grid;grid-template-columns:repeat(${displayIdx.length},minmax(0,1fr));gap:8px;background:#09090b;padding:8px;border-radius:10px;">
          ${displayIdx.map((i) => `
            <div style="position:relative;border-radius:6px;overflow:hidden;background:#000;aspect-ratio:16/9;">
              <video muted playsinline controls preload="metadata" src="${escapeHtml(pvUrls[i])}" style="width:100%;height:100%;object-fit:contain;display:block;"></video>
              <span style="position:absolute;left:6px;top:6px;padding:2px 7px;border-radius:999px;background:rgba(9,9,11,0.75);color:#fff;font-size:11px;font-weight:600;pointer-events:none;">第 ${i + 1} 路</span>
            </div>`).join('')}
        </div>`;
    };

    const back = document.createElement('div');
    back.id = 'xrh-home-dl-vid-modal';
    back.className = 'xrh-alert-backdrop';
    document.body.appendChild(back);

    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgDlUnlisten) {
      try {
        bgDlUnlisten = await listen('bg-dl-status', (ev) => {
          const prevRunning = Boolean(dlStatus.running);
          dlStatus = ev?.payload || dlStatus;
          if (document.getElementById('xrh-home-dl-vid-modal')) {
            const pText = back.querySelector('#xrh-vd-progress-text');
            const pFill = back.querySelector('#xrh-vd-progress-fill');
            if (prevRunning === Boolean(dlStatus.running) && dlStatus.running && pText && pFill) {
              pText.textContent = `(${dlStatus.done || 0}/${dlStatus.total || 0}) ${dlStatus.stage || '正在下载…'}`;
              pFill.style.width = `${Math.min(100, dlStatus.pct || 0)}%`;
            } else {
              renderModal();
            }
          }
          if (!dlStatus.running && dlStatus.finishedAtMs) {
            if (dlStatus.cancelled) showToast('已取消下载', 'info');
            else if (dlStatus.savedFiles?.length > 0) showToast(`已导出 ${dlStatus.savedFiles.length} 个文件`, 'success');
            if (dlStatus.errors?.length > 0) showToast(dlStatus.errors[0], 'error');
          }
        });
      } catch {}
    }

    const renderModal = () => {
      const prevGridScroll = back.querySelector('#xrh-vd-grid')?.scrollTop || 0;
      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(700px,92vw);max-height:86vh;display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div class="xrh-alert-title" style="margin:0;">下载视频 · ${escapeHtml(course.courseName)}</div>
            <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-close">关闭</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px;">
            <div class="xrh-ai-mode-seg">
              <button type="button" class="xrh-ai-mode-btn ${layout === 'side_by_side' ? 'is-active' : ''}" data-vd-layout="side_by_side">左右并排（默认）</button>
              <button type="button" class="xrh-ai-mode-btn ${layout === 'single' ? 'is-active' : ''}" data-vd-layout="single">单屏幕</button>
            </div>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="0" ${streams.has(0) ? 'checked' : ''} /> 第1路(教师)</label>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="1" ${streams.has(1) ? 'checked' : ''} /> 第2路(PPT)</label>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="2" ${streams.has(2) ? 'checked' : ''} /> 第3路(全景)</label>
            <div style="margin-left:auto;display:inline-flex;gap:6px;">
              ${pvOpen
                ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pv-refresh" ${pvLoading || selectedIds.size === 0 ? 'disabled' : ''}>刷新预览</button>
                   <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-pv-close">关闭预览</button>`
                : `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pv-open" ${selectedIds.size === 0 ? 'disabled' : ''}>预览屏幕</button>`
              }
            </div>
          </div>
          ${renderPreviewBlock()}
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;font-size:12px;color:#52525b;">
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="xrh-vd-sub" ${includeSub ? 'checked' : ''} /> 同时下载同名字幕 .vtt</label>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <span>${ffInfo.installed ? 'ffmpeg 已就绪（NVENC 极速合并）' : '未安装 ffmpeg（将分别保存左右屏 MP4）'}</span>
              ${!ffInfo.installed ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-ff-install">一键安装 ffmpeg</button>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            <input class="xrh-search" style="flex:1;height:32px;font-size:12px;" readonly value="${escapeHtml(saveDir || '使用默认下载目录')}" />
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pick-dir">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;">
            <span>选择小节（已选 ${selectedIds.size} / ${targets.length}）</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-all">全选</button>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-none">清空</button>
            </div>
          </div>
          <div id="xrh-vd-grid" style="flex:1;overflow-y:auto;max-height:230px;display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:6px;padding:4px 2px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa;">
            ${targets.map((t) => `<label class="xrh-ai-ses-chip ${selectedIds.has(t.liveId) ? 'is-checked' : ''}" style="font-size:12px;"><input type="checkbox" data-vd-id="${escapeHtml(t.liveId)}" ${selectedIds.has(t.liveId) ? 'checked' : ''} /><span>${escapeHtml(t.display)}</span></label>`).join('')}
          </div>
          ${
            dlStatus.running
              ? `<div class="xrh-inline-progress" style="margin-top:10px;">
                   <span class="xrh-progress-text" id="xrh-vd-progress-text">(${dlStatus.done || 0}/${dlStatus.total || 0}) ${escapeHtml(dlStatus.stage || '正在下载…')}</span>
                   <div class="xrh-progress-bar"><div class="xrh-progress-fill" id="xrh-vd-progress-fill" style="width:${Math.min(100, dlStatus.pct || 0)}%"></div></div>
                 </div>`
              : ''
          }
          <div class="xrh-alert-actions" style="margin-top:12px;">
            ${dlStatus.running ? `<button type="button" class="xrh-btn xrh-btn-danger" id="xrh-vd-cancel">取消下载</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-primary" id="xrh-vd-start" ${dlStatus.running || selectedIds.size === 0 ? 'disabled' : ''}>${dlStatus.running ? '正在后台下载…' : `开始下载 (${selectedIds.size})`}</button>
          </div>
        </div>`;

      back.querySelector('#xrh-vd-close')?.addEventListener('click', () => back.remove());
      if (prevGridScroll > 0) {
        const gEl = back.querySelector('#xrh-vd-grid');
        if (gEl) gEl.scrollTop = prevGridScroll;
      }
      back.querySelector('#xrh-vd-pv-open')?.addEventListener('click', () => loadPreviewUrls([...selectedIds][0] || targets[0].liveId));
      back.querySelector('#xrh-vd-pv-refresh')?.addEventListener('click', () => loadPreviewUrls([...selectedIds][0] || pvLiveId || targets[0].liveId));
      back.querySelector('#xrh-vd-pv-close')?.addEventListener('click', () => { pvOpen = false; renderModal(); });
      back.querySelectorAll('[data-vd-layout]').forEach((b) => b.addEventListener('click', () => { layout = b.dataset.vdLayout; renderModal(); }));
      back.querySelectorAll('[data-vd-stream]').forEach((cb) => cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.vdStream);
        if (cb.checked) streams.add(idx); else if (streams.size > 1) streams.delete(idx);
        renderModal();
      }));
      back.querySelector('#xrh-vd-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      back.querySelector('#xrh-vd-pick-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderModal(); }
      });
      back.querySelector('#xrh-vd-ff-install')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功', 'success');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err), 'error');
        }
        renderModal();
      });
      back.querySelector('#xrh-vd-all')?.addEventListener('click', () => { selectedIds = new Set(targets.map((t) => t.liveId)); renderModal(); });
      back.querySelector('#xrh-vd-none')?.addEventListener('click', () => { selectedIds.clear(); renderModal(); });
      back.querySelectorAll('[data-vd-id]').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(cb.dataset.vdId); else selectedIds.delete(cb.dataset.vdId);
        renderModal();
      }));
      back.querySelector('#xrh-vd-cancel')?.addEventListener('click', () => {
        invoke('cancel_bg_video_download').catch(() => {});
      });
      back.querySelector('#xrh-vd-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        const pickedTargets = targets.filter((t) => selectedIds.has(t.liveId)).map((t) => ({
          liveId: t.liveId,
          label: t.label,
          streamIndices: [...streams].sort((a, b) => a - b),
        }));
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: course.courseName,
            saveDir,
            layout,
            includeSubtitle: includeSub,
            items: pickedTargets,
          });
          showToast(`已启动后台视频下载（共 ${pickedTargets.length} 个小节，切换页面不中断）`, 'info');
          renderModal();
        } catch (err) {
          showToast(String(err), 'error');
        }
      });
    };

    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    renderModal();
  }

  // ==================== Standalone Audio Track Export Modal (Lossless .m4a copy) ====================
  let bgAudUnlisten = null;
  async function openHomeAudioExportModal(course) {
    if (!course) return;
    document.getElementById('xrh-home-dl-aud-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;

    let [saveDir, ffInfo, dlStatus] = await Promise.all([
      invoke('get_default_save_dir').catch(() => ''),
      invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
      invoke('get_bg_video_download_status').catch(() => ({ running: false })),
    ]);

    const targets = [];
    const seenAudIds = new Set();
    for (const s of course.sessions || []) {
      if (s.status !== 2) continue;
      const plist = Array.isArray(s.periods) && s.periods.length > 0
        ? s.periods
        : (s.primaryId ? [{ id: s.primaryId, jie: s.primaryJie }] : []);
      for (const p of plist) {
        if (!p.id) continue;
        const lid = String(p.id);
        const disp = `第${s.week}周 ${s.weekDayLabel || ''} 第${p.jie || ''}节`;
        if (seenAudIds.has(lid) || seenAudIds.has(`d:${disp}`)) continue;
        seenAudIds.add(lid);
        seenAudIds.add(`d:${disp}`);
        targets.push({
          liveId: lid,
          label: `第${s.week}周_${s.weekDayLabel || ''}_第${p.jie || ''}节`,
          display: disp,
        });
      }
    }
    if (targets.length === 0) {
      showToast(`「${course.courseName}」暂无可提取音轨的回放`, 'error');
      return;
    }

    let selectedIds = new Set([targets[0].liveId]);
    let includeSub = false;

    const back = document.createElement('div');
    back.id = 'xrh-home-dl-aud-modal';
    back.className = 'xrh-alert-backdrop';
    document.body.appendChild(back);

    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgAudUnlisten) {
      try {
        bgAudUnlisten = await listen('bg-dl-status', (ev) => {
          const prevRunning = Boolean(dlStatus.running);
          dlStatus = ev?.payload || dlStatus;
          if (document.getElementById('xrh-home-dl-aud-modal')) {
            const pText = back.querySelector('#xrh-ad-progress-text');
            const pFill = back.querySelector('#xrh-ad-progress-fill');
            if (prevRunning === Boolean(dlStatus.running) && dlStatus.running && pText && pFill) {
              pText.textContent = `(${dlStatus.done || 0}/${dlStatus.total || 0}) ${dlStatus.stage || '正在提取音轨…'}`;
              pFill.style.width = `${Math.min(100, dlStatus.pct || 0)}%`;
            } else {
              renderModal();
            }
          }
          if (!bgDlUnlisten && !dlStatus.running && dlStatus.finishedAtMs) {
            if (dlStatus.cancelled) showToast('已取消音频导出', 'info');
            else if (dlStatus.savedFiles?.length > 0) showToast(`已导出 ${dlStatus.savedFiles.length} 个音频文件`, 'success');
            if (dlStatus.errors?.length > 0) showToast(dlStatus.errors[0], 'error');
          }
        });
      } catch {}
    }

    const renderModal = () => {
      const prevAudScroll = back.querySelector('#xrh-ad-grid')?.scrollTop || 0;
      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(680px,92vw);max-height:86vh;display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="xrh-alert-title" style="margin:0;">导出音频 · ${escapeHtml(course.courseName)}</div>
              <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-weight:500;">无损直拷原音轨 .m4a</span>
            </div>
            <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-close">关闭</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;font-size:12px;color:#52525b;">
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="xrh-ad-sub" ${includeSub ? 'checked' : ''} /> 同时导出同名字幕 .vtt</label>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <span>${ffInfo.installed ? 'ffmpeg 已就绪（零重编码直拷）' : '需安装 ffmpeg 才能提取音轨'}</span>
              ${!ffInfo.installed ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ad-ff-install">一键安装 ffmpeg</button>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            <input class="xrh-search" style="flex:1;height:32px;font-size:12px;" readonly value="${escapeHtml(saveDir || '使用默认下载目录')}" />
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ad-pick-dir">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;">
            <span>选择小节（已选 ${selectedIds.size} / ${targets.length}）</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-all">全选</button>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-none">清空</button>
            </div>
          </div>
          <div id="xrh-ad-grid" style="flex:1;overflow-y:auto;max-height:240px;display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:6px;padding:4px 2px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa;">
            ${targets.map((t) => `<label class="xrh-ai-ses-chip ${selectedIds.has(t.liveId) ? 'is-checked' : ''}" style="font-size:12px;"><input type="checkbox" data-ad-id="${escapeHtml(t.liveId)}" ${selectedIds.has(t.liveId) ? 'checked' : ''} /><span>${escapeHtml(t.display)}</span></label>`).join('')}
          </div>
          ${
            dlStatus.running
              ? `<div class="xrh-inline-progress" style="margin-top:10px;">
                   <span class="xrh-progress-text" id="xrh-ad-progress-text">(${dlStatus.done || 0}/${dlStatus.total || 0}) ${escapeHtml(dlStatus.stage || '正在提取音轨…')}</span>
                   <div class="xrh-progress-bar"><div class="xrh-progress-fill" id="xrh-ad-progress-fill" style="width:${Math.min(100, dlStatus.pct || 0)}%"></div></div>
                 </div>`
              : ''
          }
          <div class="xrh-alert-actions" style="margin-top:12px;">
            ${dlStatus.running ? `<button type="button" class="xrh-btn xrh-btn-danger" id="xrh-ad-cancel">取消导出</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-primary" id="xrh-ad-start" ${dlStatus.running || selectedIds.size === 0 || !ffInfo.installed ? 'disabled' : ''}>${dlStatus.running ? '正在后台提取…' : `开始导出音频 (${selectedIds.size})`}</button>
          </div>
        </div>`;

      back.querySelector('#xrh-ad-close')?.addEventListener('click', () => back.remove());
      if (prevAudScroll > 0) {
        const gEl = back.querySelector('#xrh-ad-grid');
        if (gEl) gEl.scrollTop = prevAudScroll;
      }
      back.querySelector('#xrh-ad-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      back.querySelector('#xrh-ad-pick-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderModal(); }
      });
      back.querySelector('#xrh-ad-ff-install')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功', 'success');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err), 'error');
        }
        renderModal();
      });
      back.querySelector('#xrh-ad-all')?.addEventListener('click', () => { selectedIds = new Set(targets.map((t) => t.liveId)); renderModal(); });
      back.querySelector('#xrh-ad-none')?.addEventListener('click', () => { selectedIds.clear(); renderModal(); });
      back.querySelectorAll('[data-ad-id]').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(cb.dataset.adId); else selectedIds.delete(cb.dataset.adId);
        renderModal();
      }));
      back.querySelector('#xrh-ad-cancel')?.addEventListener('click', () => invoke('cancel_bg_video_download').catch(() => {}));
      back.querySelector('#xrh-ad-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        const pickedTargets = targets.filter((t) => selectedIds.has(t.liveId)).map((t) => ({
          liveId: t.liveId,
          label: t.label,
          streamIndices: [0],
        }));
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: course.courseName,
            saveDir,
            layout: 'audio_only',
            includeSubtitle: includeSub,
            items: pickedTargets,
          });
          showToast(`已启动后台音轨提取（共 ${pickedTargets.length} 个小节，输出 .m4a）`, 'info');
          renderModal();
        } catch (err) {
          showToast(String(err), 'error');
        }
      });
    };

    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    renderModal();
  }

