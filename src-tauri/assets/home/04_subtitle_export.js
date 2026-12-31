  // ==================== Subtitle Share Pack (.xrhsub) ====================
  function findCoursePeriodMeta(liveId) {
    const tid = String(liveId || '');
    for (const c of state.courses) {
      for (const s of c.sessions) {
        for (const p of getSessionPlayablePeriods(s)) {
          if (String(p.id) === tid) {
            return {
              liveId: tid,
              courseName: c.courseName,
              week: Number(s.week) || 0,
              weekDay: Number(s.weekDay) || 0,
              jie: Number(p.jie) || 0,
              dateStr: s.dateStr || '',
              sectionLabel: s.sectionLabel || '',
            };
          }
        }
      }
    }
    return { liveId: tid, courseName: '', week: 0, weekDay: 0, jie: 0, dateStr: '', sectionLabel: '' };
  }

  async function exportSubtitleSharePack() {
    const invoke = getInvoke();
    const list = state.subGen.cachedList || [];
    if (!invoke || list.length === 0) {
      showToast('暂无本地已生成的字幕可导出', 'info');
      return;
    }
    const items = list.map((it) => ({ ...findCoursePeriodMeta(it.liveId), vtt: '' }));
    try {
      const res = await invoke('export_subtitle_pack', {
        suggestedName: `西电字幕分享包_${items.length}节`,
        semesterId: state.currentSemesterId || 'default',
        items,
      });
      if (res?.ok) showToast(res.message || '导出字幕分享包成功', 'success');
    } catch (err) {
      showToast(`导出分享包失败：${err}`, 'error');
    }
  }

  async function importSubtitleSharePack() {
    const invoke = getInvoke();
    if (!invoke) return;
    let pack = null;
    try {
      pack = await invoke('pick_and_read_subtitle_pack');
    } catch (err) {
      showToast(`读取分享包失败：${err}`, 'error');
      return;
    }
    if (!pack || !Array.isArray(pack.items) || pack.items.length === 0) return;

    // 2-level auto-matching: exact liveId first -> courseName + week/weekDay/jie/dateStr fallback
    const localPeriods = [];
    const localById = new Map();
    for (const c of state.courses) {
      for (const s of c.sessions) {
        for (const p of getSessionPlayablePeriods(s)) {
          const entry = {
            liveId: String(p.id),
            courseName: c.courseName,
            week: Number(s.week) || 0,
            weekDay: Number(s.weekDay) || 0,
            jie: Number(p.jie) || 0,
            dateStr: s.dateStr || '',
            label: `${c.courseName} · 第${s.week}周 ${WEEKDAY_NAMES[s.weekDay] || ''}${p.jie ? ` 第${p.jie}节` : ''}`.trim(),
          };
          localPeriods.push(entry);
          localById.set(entry.liveId, entry);
        }
      }
    }

    const matched = pack.items.map((it) => {
      let target = localById.get(String(it.liveId));
      let matchType = 'ID精确';
      if (!target && it.courseName) {
        target = localPeriods.find((lp) =>
          lp.courseName === it.courseName &&
          lp.week === Number(it.week) &&
          lp.jie === Number(it.jie) &&
          (lp.weekDay === Number(it.weekDay) || (it.dateStr && lp.dateStr === it.dateStr))
        );
        matchType = '课程特征';
      }
      const exists = target ? state.subGen.statusMap[target.liveId] === true : false;
      return {
        item: it,
        target,
        matchType: target ? matchType : '未匹配',
        exists,
        checked: Boolean(target && !exists), // Default: check ONLY locally missing!
      };
    });

    const back = document.createElement('div');
    back.id = 'xrh-sub-import-modal';
    back.className = 'xrh-alert-backdrop';
    document.body.appendChild(back);

    const renderImport = () => {
      const prevImpScroll = back.querySelector('#xrh-imp-list')?.scrollTop || 0;
      const selCnt = matched.filter((m) => m.checked && m.target).length;
      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(680px,92vw);max-height:84vh;display:flex;flex-direction:column;">
          <div class="xrh-alert-title">导入字幕分享包（共 ${matched.length} 节）</div>
          <div class="xrh-alert-desc">默认仅勾选「本地缺失」课次；本地已有字幕默认跳过，可手动勾选覆盖。</div>
          <div id="xrh-imp-list" style="flex:1;overflow-y:auto;max-height:300px;display:flex;flex-direction:column;gap:6px;padding:6px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa;margin-top:8px;">
            ${matched.map((m, idx) => `
              <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:7px;background:#fff;border:1px solid #e4e4e7;font-size:12.5px;opacity:${m.target ? 1 : 0.55};">
                <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;">
                  <input type="checkbox" data-imp-idx="${idx}" ${m.checked ? 'checked' : ''} ${m.target ? '' : 'disabled'} />
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.target ? m.target.label : `${m.item.courseName || '未知课程'} · 第${m.item.week || '?'}周 (${m.item.liveId})`)}</span>
                </span>
                <span style="font-size:11px;white-space:nowrap;color:${!m.target ? '#ef4444' : m.exists ? '#d97706' : '#059669'};">${!m.target ? '未匹配' : m.exists ? `已有(${m.matchType})` : `缺失(${m.matchType})`}</span>
              </label>`).join('')}
          </div>
          <div class="xrh-alert-actions" style="margin-top:12px;">
            <button type="button" class="xrh-btn xrh-btn-primary" id="xrh-imp-ok" ${selCnt === 0 ? 'disabled' : ''}>导入已选（${selCnt}）</button>
            <button type="button" class="xrh-btn" id="xrh-imp-cancel">取消</button>
          </div>
        </div>`;
      back.querySelector('#xrh-imp-cancel')?.addEventListener('click', () => back.remove());
      if (prevImpScroll > 0) {
        const lEl = back.querySelector('#xrh-imp-list');
        if (lEl) lEl.scrollTop = prevImpScroll;
      }
      back.querySelectorAll('[data-imp-idx]').forEach((cb) => cb.addEventListener('change', () => {
        matched[Number(cb.dataset.impIdx)].checked = cb.checked;
        renderImport();
      }));
      back.querySelector('#xrh-imp-ok')?.addEventListener('click', async () => {
        const entries = matched
          .filter((m) => m.checked && m.target)
          .map((m) => ({ liveId: m.target.liveId, vtt: m.item.vtt }));
        if (entries.length === 0) return;
        try {
          const res = await invoke('import_subtitle_pack_entries', {
            semesterId: state.currentSemesterId || 'default',
            accountKey: state.accountKey,
            entries,
          });
          for (const e of entries) state.subGen.statusMap[e.liveId] = true;
          saveSubScanCache();
          await refreshCachedSubtitlesList();
          showToast(res?.message || `已导入 ${entries.length} 节字幕`, 'success');
          back.remove();
          render();
        } catch (err) {
          showToast(`导入失败：${err}`, 'error');
        }
      });
    };
    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    renderImport();
  }

  // ==================== Batch Export Subtitles ====================
  async function openHomeDownloadSubtitleModal(course) {
    if (!course) return;
    document.getElementById('xrh-home-dl-sub-modal')?.remove();
    const invoke = getInvoke();
    let saveDir = '';
    if (invoke) {
      try {
        saveDir = (await invoke('get_course_ppt_dir', { courseName: course.courseName })) || (await invoke('get_default_save_dir')) || '';
      } catch {}
    }

    const targets = [...course.sessions]
      .filter((s) => (s.status === 2 || s.status === 1) && s.primaryId)
      .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));

    if (targets.length === 0) {
      showToast(`「${course.courseName}」暂无可回放课时`, 'error');
      return;
    }

    let selectedIds = new Set(targets.map((s) => String(s.primaryId)));
    const back = document.createElement('div');
    back.id = 'xrh-home-dl-sub-modal';
    back.className = 'xrh-alert-backdrop';

    function renderHomeDl() {
      const prevDlScroll = back.querySelector('.xrh-dl-grid')?.scrollTop || 0;
      const checksHtml = targets.map((s) => {
        const id = String(s.primaryId);
        const checked = selectedIds.has(id);
        const lbl = `第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim();
        return `<label class="xrh-dl-chip ${checked ? 'is-checked' : ''}">
          <input type="checkbox" data-hdl-live="${escapeHtml(id)}" ${checked ? 'checked' : ''} />
          <span>${escapeHtml(lbl)}</span>
        </label>`;
      }).join('');

      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(720px, 92vw);display:flex;flex-direction:column;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <h3 class="xrh-alert-title" style="margin:0;">下载字幕 · ${escapeHtml(course.courseName)}</h3>
            <button type="button" id="xrh-hdl-close" class="xrh-btn xrh-btn-secondary xrh-btn-sm">取消</button>
          </div>
          <div class="xrh-dl-body">
            <div style="display:flex;align-items:center;justify-content:space-between;margin:6px 0 8px;flex-shrink:0;">
              <span style="font-size:12px;color:#71717a;">已选 ${selectedIds.size} / ${targets.length} 节</span>
              <div style="display:flex;gap:6px;">
                <button type="button" id="xrh-hdl-all" class="xrh-btn xrh-btn-secondary xrh-btn-sm">全选</button>
                <button type="button" id="xrh-hdl-none" class="xrh-btn xrh-btn-secondary xrh-btn-sm">清空</button>
              </div>
            </div>
            <div class="xrh-dl-grid">${checksHtml}</div>
          </div>
          <div class="xrh-dl-path-row">
            <span class="xrh-dl-path-txt">保存位置：<code>${escapeHtml(saveDir || '默认下载目录')}</code></span>
            <button type="button" id="xrh-hdl-pick-dir" class="xrh-btn xrh-btn-secondary xrh-btn-sm">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button type="button" id="xrh-hdl-start" class="xrh-btn xrh-btn-primary xrh-btn-sm" ${selectedIds.size === 0 ? 'disabled' : ''}>开始下载 (${selectedIds.size})</button>
          </div>
        </div>`;

      back.querySelector('#xrh-hdl-close')?.addEventListener('click', () => back.remove());
      if (prevDlScroll > 0) {
        const gEl = back.querySelector('.xrh-dl-grid');
        if (gEl) gEl.scrollTop = prevDlScroll;
      }
      back.querySelectorAll('[data-hdl-live]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const id = cb.dataset.hdlLive;
          if (cb.checked) selectedIds.add(id); else selectedIds.delete(id);
          renderHomeDl();
        });
      });
      back.querySelector('#xrh-hdl-all')?.addEventListener('click', () => {
        selectedIds = new Set(targets.map((s) => String(s.primaryId)));
        renderHomeDl();
      });
      back.querySelector('#xrh-hdl-none')?.addEventListener('click', () => {
        selectedIds = new Set();
        renderHomeDl();
      });
      back.querySelector('#xrh-hdl-pick-dir')?.addEventListener('click', async () => {
        if (!invoke) return;
        const picked = await invoke('pick_default_save_dir').catch(() => null);
        if (picked) { saveDir = picked; renderHomeDl(); }
      });
      back.querySelector('#xrh-hdl-start')?.addEventListener('click', async () => {
        const chosen = targets.filter((s) => selectedIds.has(String(s.primaryId)));
        if (chosen.length === 0) return;
        back.remove();
        state.exportingCourseKey = course.key;
        state.exportDone = 0;
        state.exportTotal = chosen.length;
        render();

        const results = new Array(chosen.length);
        let cursor = 0;
        async function worker() {
          while (cursor < chosen.length) {
            const idx = cursor++;
            const s = chosen[idx];
            const periods = getSessionPlayablePeriods(s);
            const periodTexts = [];
            let firstErr = null;
            for (const p of periods) {
              const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: p.id });
              if (resp?.ok && resp.hasSubtitle && resp.vtt) {
                const cues = parseVtt(resp.vtt);
                const cleaned = cues.map((c) => cleanSubtitleText(c.text)).filter(Boolean).join(' ');
                if (cleaned) {
                  periodTexts.push(periods.length > 1 && p.jie ? `### 第${p.jie}节\n\n${cleaned}` : cleaned);
                }
              } else if (!resp?.ok && !firstErr) {
                firstErr = resp?.error || '读取失败';
              }
            }
            results[idx] = periodTexts.length > 0
              ? { session: s, text: periodTexts.join('\n\n'), error: null }
              : { session: s, text: '', error: firstErr };
            state.exportDone++;
            root.querySelectorAll(`[data-export-key="${CSS.escape(course.key)}"]`).forEach((b) => {
              b.textContent = `${state.exportDone}/${state.exportTotal}`;
            });
          }
        }
        await Promise.all(Array.from({ length: 3 }, () => worker()));

        const withSub = results.filter((r) => r.text);
        const sections = results.map((r) => {
          const s = r.session;
          const heading = `## 第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim();
          if (r.text) return `${heading}\n\n${r.text}`;
          return `${heading}\n\n> ${r.error ? '提取失败：' + r.error : '本节暂无字幕'}`;
        });
        const filename = chosen.length === 1
          ? `${sanitizeFilename(course.courseName)}_第${chosen[0].week}周${sanitizeFilename(chosen[0].sectionLabel || '')}.md`
          : `${sanitizeFilename(course.courseName)}_字幕汇总(${chosen.length}节).md`;
        const md = [
          `# ${course.courseName} - 课程字幕`,
          '',
          sections.join('\n\n---\n\n'),
          '',
        ].join('\n');

        if (invoke && saveDir) {
          try {
            const res = await invoke('save_text_file', { dir: saveDir, filename, content: md, customPick: false });
            if (res && res.ok) showToast(res.message || `已保存至：${saveDir}\\${filename}`, 'success');
            else showToast(`保存失败：${res?.error || '未知错误'}`, 'error');
          } catch {
            downloadMarkdown(filename, md);
            showToast(`「${course.courseName}」字幕已导出：${withSub.length}/${chosen.length} 节含官方字幕`, 'success');
          }
        } else {
          downloadMarkdown(filename, md);
          showToast(`「${course.courseName}」字幕已导出：${withSub.length}/${chosen.length} 节含官方字幕`, 'success');
        }
        state.exportingCourseKey = null;
        render();
      });
    }

    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    document.body.appendChild(back);
    renderHomeDl();
  }

  async function exportCourseSubtitles(course) {
    if (!course || state.exportingCourseKey) return;
    const targets = [...course.sessions]
      .filter((s) => (s.status === 2 || s.status === 1) && s.primaryId)
      .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));

    if (targets.length === 0) {
      state.notice = `「${course.courseName}」暂无可回放课时`;
      render();
      return;
    }

    state.exportingCourseKey = course.key;
    state.exportDone = 0;
    state.exportTotal = targets.length;
    state.notice = '';
    render();

    const results = new Array(targets.length);
    let cursor = 0;
    async function worker() {
      while (cursor < targets.length) {
        const idx = cursor++;
        const s = targets[idx];
        const periods = getSessionPlayablePeriods(s);
        const periodTexts = [];
        let firstErr = null;
        for (const p of periods) {
          const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: p.id });
          if (resp?.ok && resp.hasSubtitle && resp.vtt) {
            const cues = parseVtt(resp.vtt);
            const cleaned = cues.map((c) => cleanSubtitleText(c.text)).filter(Boolean).join(' ');
            if (cleaned) {
              periodTexts.push(periods.length > 1 && p.jie ? `### 第${p.jie}节\n\n${cleaned}` : cleaned);
            }
          } else if (!resp?.ok && !firstErr) {
            firstErr = resp?.error || '读取失败';
          }
        }
        results[idx] = periodTexts.length > 0
          ? { session: s, text: periodTexts.join('\n\n'), error: null }
          : { session: s, text: '', error: firstErr };
        state.exportDone++;
        root.querySelectorAll(`[data-export-key="${CSS.escape(course.key)}"]`).forEach((b) => {
          b.textContent = `提取字幕 (${state.exportDone}/${state.exportTotal})…`;
        });
      }
    }
    await Promise.all(Array.from({ length: 3 }, () => worker()));

    const withSub = results.filter((r) => r.text);
    const sections = results.map((r) => {
      const s = r.session;
      const heading = `## 第${s.week}周 ${s.weekDayLabel || ''} ${s.sectionLabel || ''}`.trim();
      if (r.text) return `${heading}\n\n${r.text}`;
      return `${heading}\n\n> ${r.error ? '提取失败：' + r.error : '本节暂无字幕'}`;
    });

    const md = [
      `# ${course.courseName} - 全课程字幕`,
      '',
      sections.join('\n\n---\n\n'),
      '',
    ].join('\n');

    downloadMarkdown(`${sanitizeFilename(course.courseName)}_全课字幕.md`, md);
    state.exportingCourseKey = null;
    state.notice = `「${course.courseName}」字幕已导出：${withSub.length}/${targets.length} 节含官方字幕`;
    render();
  }

