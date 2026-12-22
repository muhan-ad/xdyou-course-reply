/**
 * Desktop Content script for Xidian Replay Hub (studentSelectCourse1)
 * - Left sidebar navigation: 课程回放 / 非课程回放 / AI 要点提取 / 字幕归纳总结 / 刷新全部周次 / 账号与设置
 * - Custom styled semester dropdown + silent empty-semester filtering (cached per account)
 * - Per-account persistent course cache (0ms instant load)
 * - Two completely independent AI modules with Markdown rendering, clickable timestamps, history & .md export
 */
(() => {
  if (window.__XRH_CONTENT_LOADED__) return;
  window.__XRH_CONTENT_LOADED__ = true;

  const BRIDGE_SOURCE = 'xrh-bridge';
  const CONTENT_SOURCE = 'xrh-content';
  const WEEKDAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const ACCENT_PALETTE = [
    '#2563eb', '#4f46e5', '#0891b2', '#059669', '#7c3aed',
    '#d97706', '#db2777', '#0d9488', '#e11d48', '#4338ca',
  ];

  const originalRoot = document.querySelector('body > div.w_right');
  const semesterSelect = document.getElementById('semesterList');
  if (!originalRoot || !semesterSelect) return;

  const state = {
    params: null,
    accountKey: 'default',
    accountLabel: '',
    loading: false,
    progressDone: 0,
    progressTotal: 0,
    error: null,
    notice: '',
    activeTab: 'courses', // 'courses' | 'noncourse' | 'ai_extract' | 'ai_summary'
    selectedCourseKey: null,
    searchQuery: '',
    statusFilter: 'all',
    sortOrder: 'asc',
    courses: [],
    nonCourses: [],
    stats: { totalCourses: 0, totalSessions: 0, replaySessions: 0, upcomingSessions: 0, liveSessions: 0 },
    allSemesters: [],
    visibleSemesters: [],
    currentSemesterId: '',
    semesterDropdownOpen: false,
    semesterFiltering: false,
    loadToken: 0,
    mainFadeAnim: false,
    watchProgressMap: {},
    maxWeek: 30,
    exportingCourseKey: null,
    exportDone: 0,
    exportTotal: 0,
    // Independent AI module state: AI 要点提取
    aiExtract: {
      courseKey: '',
      selectedIds: [],
      tags: { exam: true, req: true, other: true },
      customPrompt: '',
      running: false,
      progressText: '',
      error: '',
      resultMd: '',
      reasoningMd: '',
      reasoningOpen: false,
      reasonAutoCollapsed: false,
      cancelled: false,
      queue: [],
      focusedTaskId: null,
      activeStreamIds: [],
      lastUsage: null,
      usageByCourse: {},
      history: [],
      activeHistoryId: null,
    },
    // Independent AI module state: 字幕归纳总结
    aiSummary: {
      courseKey: '',
      selectedIds: [],
      running: false,
      progressText: '',
      error: '',
      resultMd: '',
      reasoningMd: '',
      reasoningOpen: false,
      reasonAutoCollapsed: false,
      cancelled: false,
      queue: [],
      focusedTaskId: null,
      activeStreamIds: [],
      lastUsage: null,
      usageByCourse: {},
      history: [],
      activeHistoryId: null,
    },
    // Independent Subtitle Generation state
    pptHub: {
      subTab: 'extract', // 'extract' | 'history'
      courseKey: null,
      selectedIds: [],
      keepBrief: true,
      streamIdx: 1,
      running: false,
      starting: false,
      items: [],
      history: [],
      preview: null, // { liveId, label, courseName, manifestPath, slides }
      previewSelectedIds: [],
      aiExcludedMap: {},
      aiFiltering: false,
      aiProgText: '',
      aiLastUsage: '',
      screenUrls: [],
      screenPreviewLoading: false,
      screenPreviewError: '',
    },
    subGen: {
      scanning: false,
      scanDone: 0,
      scanTotal: 0,
      statusMap: {}, // { [liveId]: boolean (true = has subtitle) }
      hasScanned: false,
      selectedIds: [],
      expandedKeys: [],
      generating: false,
      genDone: 0,
      genTotal: 0,
      genPct: 0,
      genMsg: '',
      errors: [], // [{ label, msg }]
      error: '',
      notice: '',
    },
  };

  function getInvoke() {
    return window.__TAURI__?.core?.invoke || window.__TAURI__?.tauri?.invoke || null;
  }

  function postToBridge(type, payload) {
    window.postMessage({ source: CONTENT_SOURCE, type, payload }, window.location.origin);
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

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sanitizeFilename(name) {
    return String(name || 'export').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  function hashColor(key) {
    let h = 0;
    const s = String(key || 'course');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return ACCENT_PALETTE[h % ACCENT_PALETTE.length];
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateTime(timeObj) {
    if (!timeObj) return { dateStr: '', timeStr: '', fullDate: '', ts: 0 };
    if (typeof timeObj.time === 'number') {
      const d = new Date(timeObj.time);
      return {
        dateStr: `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
        timeStr: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
        fullDate: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
        ts: timeObj.time,
      };
    }
    if (typeof timeObj.month === 'number' && typeof timeObj.date === 'number') {
      const y = typeof timeObj.year === 'number' ? timeObj.year + 1900 : '';
      const dateStr = `${pad2(timeObj.month + 1)}-${pad2(timeObj.date)}`;
      const timeStr = `${pad2(timeObj.hours || 0)}:${pad2(timeObj.minutes || 0)}`;
      return { dateStr, timeStr, fullDate: y ? `${y}-${dateStr}` : dateStr, ts: 0 };
    }
    return { dateStr: '', timeStr: '', fullDate: '', ts: 0 };
  }

  function parseVtt(vttText) {
    if (!vttText) return [];
    const lines = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const cues = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line || /^WEBVTT/i.test(line) || /^NOTE\b/i.test(line) || /^STYLE\b/i.test(line)) {
        i++;
        continue;
      }
      let timeLine = line;
      if (!line.includes('-->') && i + 1 < lines.length && lines[i + 1].includes('-->')) timeLine = lines[++i].trim();
      if (!timeLine.includes('-->')) {
        i++;
        continue;
      }
      const startRaw = timeLine.split('-->')[0].trim().split('.')[0];
      const textLines = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        const cleaned = lines[i].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (cleaned) textLines.push(cleaned);
        i++;
      }
      const text = textLines.join(' ').trim();
      if (text && (!cues.length || cues[cues.length - 1].text !== text)) cues.push({ time: startRaw, text });
    }
    return cues;
  }

  function parseTimeToSeconds(raw) {
    const parts = String(raw || '').trim().split(':').map((n) => Number(n) || 0);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  function downloadMarkdown(filename, content) {
    const invoke = getInvoke();
    if (invoke) {
      invoke('save_text_file', { filename, content, customPick: false })
        .then((res) => {
          if (res?.ok && res.message) {
            state.notice = res.message;
            render();
          }
        })
        .catch(() => fallbackBlobDownload(filename, content));
      return;
    }
    fallbackBlobDownload(filename, content);
  }

  function fallbackBlobDownload(filename, content) {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Lightweight safe Markdown renderer with optional clickable [第X周第Y节 MM:SS] -> video jump buttons
  function renderLatex(rawExpr, isBlock = false) {
    const readGroup = (str, idx) => {
      while (idx < str.length && str[idx] === ' ') idx++;
      if (idx >= str.length) return ['', idx];
      if (str[idx] === '{') {
        let depth = 1;
        let i = idx + 1;
        while (i < str.length && depth > 0) {
          if (str[i] === '{') depth++;
          else if (str[i] === '}') depth--;
          i++;
        }
        return [str.slice(idx + 1, i - 1), i];
      }
      if (str[idx] === '\\') {
        const m = str.slice(idx).match(/^\\[a-zA-Z]+|^\\./);
        if (m) return [m[0], idx + m[0].length];
      }
      return [str[idx], idx + 1];
    };

    const SYMBOLS = {
      '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ', '\\delta': 'δ',
      '\\epsilon': 'ε', '\\varepsilon': 'ε', '\\zeta': 'ζ', '\\eta': 'η',
      '\\theta': 'θ', '\\vartheta': 'ϑ', '\\iota': 'ι', '\\kappa': 'κ',
      '\\lambda': 'λ', '\\mu': 'μ', '\\nu': 'ν', '\\xi': 'ξ',
      '\\pi': 'π', '\\rho': 'ρ', '\\sigma': 'σ', '\\tau': 'τ',
      '\\upsilon': 'υ', '\\phi': 'φ', '\\varphi': 'φ', '\\chi': 'χ',
      '\\psi': 'ψ', '\\omega': 'ω',
      '\\Gamma': 'Γ', '\\Delta': 'Δ', '\\Theta': 'Θ', '\\Lambda': 'Λ',
      '\\Xi': 'Ξ', '\\Pi': 'Π', '\\Sigma': 'Σ', '\\Phi': 'Φ',
      '\\Psi': 'Ψ', '\\Omega': 'Ω',
      '\\int': '∫', '\\iint': '∬', '\\iiint': '∭', '\\oint': '∮',
      '\\sum': '∑', '\\prod': '∏', '\\partial': '∂', '\\nabla': '∇',
      '\\infty': '∞', '\\cdot': '·', '\\times': '×', '\\div': '÷',
      '\\pm': '±', '\\mp': '∓', '\\approx': '≈', '\\equiv': '≡',
      '\\neq': '≠', '\\ne': '≠', '\\leq': '≤', '\\le': '≤',
      '\\geq': '≥', '\\ge': '≥', '\\ll': '≪', '\\gg': '≫',
      '\\to': '→', '\\rightarrow': '→', '\\leftarrow': '←',
      '\\Rightarrow': '⇒', '\\Leftarrow': '⇐', '\\Leftrightarrow': '⇔',
      '\\propto': '∝', '\\perp': '⊥', '\\parallel': '∥',
      '\\circ': '°', '\\degree': '°', '\\in': '∈', '\\notin': '∉',
      '\\subset': '⊂', '\\subseteq': '⊆', '\\cup': '∪', '\\cap': '∩',
      '\\forall': '∀', '\\exists': '∃', '\\ldots': '…', '\\cdots': '⋯',
      '\\quad': ' ', '\\qquad': '  ', '\\,': ' ', '\\;': ' ', '\\!': '',
      '\\left': '', '\\right': '', '\\big': '', '\\Big': '', '\\bigl': '', '\\bigr': '',
      '\\sin': '<span class="xrh-math-rm">sin</span>',
      '\\cos': '<span class="xrh-math-rm">cos</span>',
      '\\tan': '<span class="xrh-math-rm">tan</span>',
      '\\cot': '<span class="xrh-math-rm">cot</span>',
      '\\ln': '<span class="xrh-math-rm">ln</span>',
      '\\log': '<span class="xrh-math-rm">log</span>',
      '\\exp': '<span class="xrh-math-rm">exp</span>',
      '\\lim': '<span class="xrh-math-rm">lim</span>',
      '\\max': '<span class="xrh-math-rm">max</span>',
      '\\min': '<span class="xrh-math-rm">min</span>',
      '\\{': '{', '\\}': '}', '\\ ': ' ',
    };

    const convert = (s) => {
      let res = '';
      let i = 0;
      while (i < s.length) {
        const ch = s[i];
        if (ch === '\\') {
          const cmdMatch = s.slice(i).match(/^\\[a-zA-Z]+|^\\[^a-zA-Z]/);
          if (!cmdMatch) { i++; continue; }
          const cmd = cmdMatch[0];
          i += cmd.length;
          if (cmd === '\\frac' || cmd === '\\dfrac' || cmd === '\\tfrac') {
            const [num, i1] = readGroup(s, i);
            const [den, i2] = readGroup(s, i1);
            res += `<span class="xrh-math-frac"><span class="xrh-math-num">${convert(num)}</span><span class="xrh-math-den">${convert(den)}</span></span>`;
            i = i2;
          } else if (cmd === '\\sqrt') {
            const [rad, i1] = readGroup(s, i);
            res += `<span class="xrh-math-rad">√<span class="xrh-math-sqrt">${convert(rad)}</span></span>`;
            i = i1;
          } else if (cmd === '\\vec' || cmd === '\\overrightarrow') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-vec">${convert(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\hat') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-hat">${convert(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\bar' || cmd === '\\overline') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-bar">${convert(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\text' || cmd === '\\mathrm' || cmd === '\\textrm') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-rm">${escapeHtml(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\mathbf' || cmd === '\\boldsymbol' || cmd === '\\bm') {
            const [inner, i1] = readGroup(s, i);
            res += `<strong class="xrh-math-rm">${convert(inner)}</strong>`;
            i = i1;
          } else if (Object.prototype.hasOwnProperty.call(SYMBOLS, cmd)) {
            res += SYMBOLS[cmd];
          } else {
            res += escapeHtml(cmd.slice(1));
          }
        } else if (ch === '^') {
          const [sup, i1] = readGroup(s, i + 1);
          res += `<sup>${convert(sup)}</sup>`;
          i = i1;
        } else if (ch === '_') {
          const [sub, i1] = readGroup(s, i + 1);
          res += `<sub>${convert(sub)}</sub>`;
          i = i1;
        } else if (ch === '{') {
          const [grp, i1] = readGroup(s, i);
          res += convert(grp);
          i = i1;
        } else if (ch === '-') {
          res += '−';
          i++;
        } else {
          res += escapeHtml(ch);
          i++;
        }
      }
      return res;
    };

    const html = convert(String(rawExpr || '').trim());
    return isBlock ? `<div class="xrh-math-block">${html}</div>` : `<span class="xrh-math-inline">${html}</span>`;
  }

  function renderMarkdown(mdText, liveLookupMap) {
    // Pre-extract multiline display math blocks (\[ ... \] and $$ ... $$) before line splitting
    const blockTokens = [];
    const pre = String(mdText || '')
      .replace(/\r\n/g, '\n')
      .replace(/\\\[([\s\S]*?)\\\]/g, (_m, expr) => {
        const key = `\u0000B${blockTokens.length}\u0000`;
        blockTokens.push(renderLatex(expr, true));
        return `\n${key}\n`;
      })
      .replace(/\$\$([\s\S]*?)\$\$/g, (_m, expr) => {
        const key = `\u0000B${blockTokens.length}\u0000`;
        blockTokens.push(renderLatex(expr, true));
        return `\n${key}\n`;
      });
    const lines = pre.split('\n');
    const out = [];
    let inList = false;
    const closeList = () => {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    };

    const formatInline = (txt) => {
      // Stash inline code and LaTeX math tokens before HTML escaping
      const tokens = [];
      let work = String(txt || '');
      work = work.replace(/`([^`]+)`/g, (_m, code) => {
        const key = `\u0000T${tokens.length}\u0000`;
        tokens.push(`<code>${escapeHtml(code)}</code>`);
        return key;
      });
      work = work.replace(/\\\(([\s\S]*?)\\\)/g, (_m, expr) => {
        const key = `\u0000T${tokens.length}\u0000`;
        tokens.push(renderLatex(expr, false));
        return key;
      });
      work = work.replace(/\$\$([^$]+)\$\$/g, (_m, expr) => {
        const key = `\u0000T${tokens.length}\u0000`;
        tokens.push(renderLatex(expr, true));
        return key;
      });
      work = work.replace(/\$([^$\n]+?)\$/g, (_m, expr) => {
        if (!/[\\^_{}=+\-*/a-zA-Z]/.test(expr)) return _m;
        const key = `\u0000T${tokens.length}\u0000`;
        tokens.push(renderLatex(expr, false));
        return key;
      });

      let s = escapeHtml(work);
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      if (liveLookupMap) {
        // Match [第X周第Y节 MM:SS] or [第X周第Y节 HH:MM:SS]
        s = s.replace(/\[?(第\s*(\d+)\s*周(?:[：:\s]*第?\s*(\d+(?:[-~]\d+)?)\s*节)?\s+(\d{1,2}:\d{2}(?::\d{2})?))\]?/g, (full, label, wk, jie, ts) => {
          const sec = parseTimeToSeconds(ts);
          const jieKey = jie ? `${wk}_${String(jie).split(/[-~]/)[0]}` : '';
          const liveId = (jieKey && liveLookupMap.get(jieKey)) || liveLookupMap.get(String(wk)) || liveLookupMap.get('default') || '';
          if (!liveId) return `<span class="xrh-ts-chip">${label}</span>`;
          return `<button type="button" class="xrh-ts-jump" data-jump-live="${escapeHtml(liveId)}" data-jump-sec="${sec}" title="点击跳转至回放 ${ts}">&#9654; ${label}</button>`;
        });
      }
      s = s.replace(/\u0000T(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] || '');
      s = s.replace(/\u0000B(\d+)\u0000/g, (_m, idx) => blockTokens[Number(idx)] || '');
      return s;
    };

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        closeList();
        continue;
      }
      if (/^---+$/.test(line)) {
        closeList();
        out.push('<hr>');
        continue;
      }
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        closeList();
        const lvl = hm[1].length;
        out.push(`<h${lvl}>${formatInline(hm[2])}</h${lvl}>`);
        continue;
      }
      if (line.startsWith('> ')) {
        closeList();
        out.push(`<blockquote>${formatInline(line.slice(2))}</blockquote>`);
        continue;
      }
      if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
        if (!inList) {
          out.push('<ul>');
          inList = true;
        }
        out.push(`<li>${formatInline(line.replace(/^([-*]|\d+\.)\s+/, ''))}</li>`);
        continue;
      }
      closeList();
      out.push(`<p>${formatInline(line)}</p>`);
    }
    closeList();
    return out.join('\n');
  }

  function readPageMetadata() {
    state.allSemesters = Array.from(semesterSelect.options).map((opt) => ({
      value: opt.value,
      label: opt.textContent.trim(),
    }));
    state.currentSemesterId = semesterSelect.value;
    // Only show current semester until filtered cache resolves (prevents flashing all 17 empty semesters)
    const cur = state.allSemesters.find((s) => s.value === state.currentSemesterId);
    state.visibleSemesters = cur ? [cur] : [...state.allSemesters];

    const weekItems = Array.from(document.querySelectorAll('.w_putime_wrap li.weekNum'));
    if (weekItems.length > 0) {
      const vals = weekItems.map((el) => Number(el.getAttribute('value'))).filter((n) => n > 0);
      if (vals.length > 0) state.maxWeek = Math.max(...vals);
    }

    state.nonCourses = Array.from(document.querySelectorAll('.w_bot_wrap li.w_bot_li')).map((li) => ({
      title: li.querySelector('.w_bot_r_tit')?.textContent.trim() || '未命名回放',
      meta: li.querySelector('.w_two_tit')?.textContent.trim() || '',
      href: li.querySelector('.w_toLive a')?.getAttribute('href') || '',
      img: li.querySelector('img')?.getAttribute('src') || '',
    })).filter((item) => item.href || item.title);
  }

  async function refreshAccountIdentity() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const resp = await invoke('list_accounts');
      const active = (resp?.accounts || []).find((a) => a.isActive);
      if (active) {
        state.accountKey = active.id;
        state.accountLabel = active.label || active.username;
      } else {
        state.accountKey = 'default';
        state.accountLabel = '';
      }
    } catch {
      // ignore
    }
  }

