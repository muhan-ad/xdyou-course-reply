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

  const xrhAiPptCache = {};
  const xrhAiPptVision = {};
  const xrhAiPptManifestByLive = {};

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
      tags: { exam: false, req: false, other: false, ppt: false, pptVision: false },
      customPrompt: '',
      outputMode: 'per_lesson',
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
      outputMode: 'per_lesson',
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
      keepBrief: false,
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
      xrhSaveTextUnique({ filename, content, customPick: false })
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
      while (idx < str.length && /\s/.test(str[idx])) idx++;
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
      '\\Longrightarrow':'⟹','\\Longleftarrow':'⟸','\\Longleftrightarrow':'⟺','\\longleftarrow':'⟵','\\longleftrightarrow':'⟷',
      '\\leftrightarrow':'↔','\\mapsto':'↦','\\longmapsto':'⟼','\\uparrow':'↑','\\downarrow':'↓',
      '\\updownarrow':'↕','\\Uparrow':'⇑','\\Downarrow':'⇓','\\Updownarrow':'⇕','\\hookrightarrow':'↪',
      '\\hookleftarrow':'↩','\\nearrow':'↗','\\searrow':'↘','\\nwarrow':'↖','\\swarrow':'↙',
      '\\gets':'←','\\implies':'⟹','\\impliedby':'⟸','\\iff':'⟺','\\leadsto':'⇝',
      '\\rightsquigarrow':'⇝',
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
      '\\det':'<span class="xrh-math-rm">det</span>','\\hline':'',
      '\\max': '<span class="xrh-math-rm">max</span>',
      '\\min': '<span class="xrh-math-rm">min</span>',
      '\\{': '{', '\\}': '}', '\\ ': ' ',
      '\\langle':'⟨','\\rangle':'⟩','\\lvert':'|','\\rvert':'|','\\vert':'|','\\mid':'∣','\\lVert':'‖','\\rVert':'‖','\\Vert':'‖',
      '\\hbar':'ℏ','\\ell':'ℓ','\\dagger':'†','\\sim':'∼','\\simeq':'≃','\\otimes':'⊗','\\oplus':'⊕','\\dots':'…','\\infty':'∞',
      '\\displaystyle':'','\\textstyle':'','\\limits':'','\\nolimits':'','\\notag':'','\\nonumber':'',
      '\\angle':'∠','\\odot':'⊙','\\gtrsim':'≳','\\lesssim':'≲','\\longrightarrow':'⟶','\\rm':'','\\bf':'','\\it':'','\\&':'&amp;',
      '\\arctan':'<span class="xrh-math-rm">arctan</span>','\\arcsin':'arcsin','\\arccos':'arccos','\\sinh':'sinh','\\cosh':'cosh','\\tanh':'tanh','\\Re':'ℜ','\\Im':'ℑ',
    };

    const envHtml=(env,body)=>{
      if(env==='cases'&&!body.includes('\\\\'))body=body.replace(/\\(?=\s+[^&\\]*&)/g,'\\\\');
      const rows=[['']];let depth=0,nested=0,last=0;
      const re=/\\(?:begin|end)\{[^{}]+\}|\\\\(?:\s*\[[^\]]*\])?|\\[{}&]|[{}&]/g;let m;
      while(m=re.exec(body)){
        const t=m[0],row=rows[rows.length-1];
        if(t.startsWith('\\begin'))nested++;
        else if(t.startsWith('\\end'))nested--;
        else if(t==='{')depth++;
        else if(t==='}')depth--;
        else if(!depth&&!nested&&(t==='&'||t.startsWith('\\\\'))){
          row[row.length-1]+=body.slice(last,m.index);last=re.lastIndex;
          if(t==='&')row.push('');else rows.push(['']);
        }
      }
      const row=rows[rows.length-1];row[row.length-1]+=body.slice(last);
      const clean=rows.filter(r=>r.some(x=>x.replace(/\\hline\b/g,'').trim()));
      const align=/^(align|split)/.test(env);
      const table='<span style="display:inline-table;vertical-align:middle;text-align:left">'+clean.map(r=>'<span style="display:table-row">'+r.map((x,j)=>'<span style="display:table-cell;padding:.15em .28em;'+(/^\s*\\hline\b/.test(r[0])?'border-top:1px solid currentColor;':'')+'text-align:'+(align&&j%2===0?'right':'left')+'">'+convert(x.trim())+'</span>').join('')+'</span>').join('')+'</span>';
      const pair={cases:['{',''],pmatrix:['(',')'],bmatrix:['[',']'],Bmatrix:['{','}'],vmatrix:['|','|'],Vmatrix:['‖','‖']}[env]||['',''];
      const delim=x=>x?'<span style="font-size:'+Math.max(1.5,1.28*clean.length)+'em;line-height:1;transform:scaleX(.72)">'+x+'</span>':'';
      return '<span style="display:inline-flex;vertical-align:middle;align-items:center">'+delim(pair[0])+table+delim(pair[1])+'</span>';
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
          if((cmd==='\\left'||cmd==='\\right')&&s[i]==='.')i++;
          else if (cmd === '\\begin') {
            const [env,at]=readGroup(s,i), re=/\\(begin|end)\{([^{}]+)\}/g;re.lastIndex=at;let depth=1,m;
            while(m=re.exec(s)){depth+=m[1]==='begin'?1:-1;if(!depth)break;}
            if(m&&m[2]===env&&/^(cases|aligned\*?|align\*?|alignedat|gather(?:ed)?\*?|split|equation\*?|array|[pbBvV]?matrix|smallmatrix)$/.test(env)){
              const start=env==='array'||env==='alignedat'?readGroup(s,at)[1]:at;
              res+=envHtml(env,s.slice(start,m.index));i=re.lastIndex;
            }else{res+=escapeHtml(cmd+'{'+env+'}');i=at;}
          } else if(cmd==='\\boxed'||cmd==='\\fbox'){
            const [inner,at]=readGroup(s,i);res+='<span style="display:inline-block;border:1px solid currentColor;padding:.15em .3em">'+convert(inner)+'</span>';i=at;
          } else if (cmd === '\\frac' || cmd === '\\dfrac' || cmd === '\\tfrac') {
            const [num, i1] = readGroup(s, i);
            const [den, i2] = readGroup(s, i1);
            res += `<span class="xrh-math-frac"><span class="xrh-math-num">${convert(num)}</span><span class="xrh-math-den">${convert(den)}</span></span>`;
            i = i2;
          } else if (cmd === '\\sqrt') {
            const rt=s.slice(i).match(/^\[([^\]]+)\]/);
            if(rt){res+='<sup>'+convert(rt[1])+'</sup>';i+=rt[0].length;}
            const [rad, i1] = readGroup(s, i);
            res += `<span class="xrh-math-rad">√<span class="xrh-math-sqrt">${convert(rad)}</span></span>`;
            i = i1;
          } else if (cmd === '\\vec' || cmd === '\\overrightarrow') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-vec">${convert(inner)}</span>`;
            i = i1;
          } else if(cmd==='\\dot'||cmd==='\\ddot'||cmd==='\\tilde'||cmd==='\\widetilde'){
            const [inner,at]=readGroup(s,i);
            const mark=cmd==='\\dot'?'·':cmd==='\\ddot'?'··':'~';
            res+='<span style="position:relative;display:inline-block;padding-top:.22em"><span style="position:absolute;left:50%;top:-.38em;transform:translateX(-50%);line-height:1">'+mark+'</span>'+convert(inner)+'</span>';i=at;
          } else if (cmd === '\\hat'||cmd==='\\widehat') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-hat">${convert(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\bar' || cmd === '\\overline') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-bar">${convert(inner)}</span>`;
            i = i1;
          } else if(cmd==='\\mathbb'||cmd==='\\mathcal'||cmd==='\\mathfrak'||cmd==='\\mathit'||cmd==='\\mathsf'||cmd==='\\mathtt'){
            const [inner,at]=readGroup(s,i),bb={R:'ℝ',C:'ℂ',N:'ℕ',Z:'ℤ',Q:'ℚ',H:'ℍ'};
            res+=cmd==='\\mathbb'&&bb[inner]?bb[inner]:convert(inner);i=at;
          } else if(cmd==='\\tag'||cmd==='\\bra'||cmd==='\\ket'||cmd==='\\braket'||cmd==='\\substack'){
            const [inner,at]=readGroup(s,i);
            res+=cmd==='\\substack'?envHtml('gathered',inner):cmd==='\\tag'?' ('+convert(inner)+')':(cmd==='\\ket'?'|':'⟨')+convert(inner)+(cmd==='\\bra'?'|':'⟩');i=at;
          } else if(cmd==='\\binom'){
            const [a,j]=readGroup(s,i),[b,k]=readGroup(s,j);res+=envHtml('pmatrix',a+'\\\\'+b);i=k;
          } else if(cmd==='\\overset'||cmd==='\\underset'||cmd==='\\stackrel'){
            const [a,j]=readGroup(s,i),[b,k]=readGroup(s,j);res+='<span style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle">'+(cmd==='\\underset'?convert(b)+'<small>'+convert(a)+'</small>':'<small>'+convert(a)+'</small>'+convert(b))+'</span>';i=k;
          } else if (cmd === '\\text' || cmd === '\\mathrm' || cmd === '\\textrm' || cmd === '\\operatorname') {
            const [inner, i1] = readGroup(s, i);
            res += `<span class="xrh-math-rm">${escapeHtml(inner)}</span>`;
            i = i1;
          } else if (cmd === '\\mathbf' || cmd === '\\boldsymbol' || cmd === '\\bm') {
            const [inner, i1] = readGroup(s, i);
            res += `<strong class="xrh-math-rm">${convert(inner)}</strong>`;
            i = i1;
          } else if (cmd === '\\xrightarrow' || cmd === '\\xleftarrow' || cmd === '\\xRightarrow' || cmd === '\\xLeftarrow' || cmd === '\\xleftrightarrow' || cmd === '\\xLeftrightarrow' || cmd === '\\xmapsto') {
            let below = '', above = '';
            while (i < s.length && /\s/.test(s[i])) i++;
            if (s[i] === '[') { const j = s.indexOf(']', i); if (j > 0) { below = s.slice(i + 1, j); i = j + 1; } }
            while (i < s.length && /\s/.test(s[i])) i++;
            if (s[i] === '{') { const [g, at] = readGroup(s, i); above = g; i = at; }
            const arrow = { '\\xrightarrow': '⟶', '\\xleftarrow': '⟵', '\\xRightarrow': '⟹', '\\xLeftarrow': '⟸', '\\xleftrightarrow': '⟷', '\\xLeftrightarrow': '⟺', '\\xmapsto': '⟼' }[cmd];
            res += '<span style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 .12em;line-height:1.05">' + (above ? '<small style="font-size:.72em">' + convert(above) + '</small>' : '') + '<span style="font-size:1.05em">' + arrow + '</span>' + (below ? '<small style="font-size:.72em">' + convert(below) + '</small>' : '') + '</span>';
          } else if (Object.prototype.hasOwnProperty.call(SYMBOLS, cmd)) {
            res += SYMBOLS[cmd];
          } else {
            res += escapeHtml(cmd);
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

    const expr=String(rawExpr||'').trim()
      .replace(/(?<!\\)\b(begin|end)\s*\{?(cases|aligned|align|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix)\}?/g,(_,a,b)=>'\\'+a+'{'+b+'}')
      .replace(/(?<!\\)\b(langle|rangle|hbar)\b/g,'\\$1')
      .replace(/\*\*([^*\n]+)\*\*/g,'\\mathbf{$1}');
    const html = convert(expr);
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

      let s = escapeHtml(work).replace(/\[\s*原文\s*[:：]\s*[^\]\n]+\]/g, '');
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

    // Split only real column delimiters; preserve pipes in inline math/code and escaped pipes.
    const tableCells = raw => {
      const line = raw.trim();
      if (!line.includes('|')) return null;
      let cells = [''], mode = '', pipes = 0, lastPipe = -1;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i], next = line[i + 1];
        if (ch === '\\' && next) {
          if (!mode && next === '(') mode = ')';
          else if (mode === ')' && next === ')') mode = '';
          cells[cells.length - 1] += !mode && next === '|' ? '|' : ch + next;
          i++; continue;
        }
        if (ch === '`' && (!mode || mode === '`')) mode = mode ? '' : '`';
        else if (ch === '$' && (!mode || mode === '$')) mode = mode ? '' : '$';
        if (ch === '|' && !mode) { cells.push(''); pipes++; lastPipe = i; }
        else cells[cells.length - 1] += ch;
      }
      if (!pipes || mode) return null;
      if (line[0] === '|') cells.shift();
      if (lastPipe === line.length - 1) cells.pop();
      return cells.length > 1 ? cells.map(v => v.trim()) : null;
    };
    const nextNonblank = i => { while (i < lines.length && !lines[i].trim()) i++; return i; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const header = tableCells(line);
      if (header) {
        const sepAt = nextNonblank(i + 1);
        const sep = tableCells(lines[sepAt] || '');
        if (sep?.length === header.length && sep.every(v => /^:?-{3,}:?$/.test(v))) {
          closeList();
          const align = sep.map(v => v.endsWith(':') ? (v.startsWith(':') ? 'center' : 'right') : 'left');
          const row = (cells, tag) => '<tr>' + cells.map((v,j) => `<${tag} style="border:1px solid #8885;padding:.5em .65em;text-align:${align[j]};vertical-align:top;${tag==='th'?'background:#8881;font-weight:600':''}">${formatInline(v)}</${tag}>`).join('') + '</tr>';
          const rows = []; let end = sepAt;
          for (let j = nextNonblank(end + 1); j < lines.length; j = nextNonblank(end + 1)) {
            const cells = tableCells(lines[j]);
            if (!cells || cells.length !== header.length || cells.every(v => /^:?-{3,}:?$/.test(v))) break;
            rows.push(row(cells,'td')); end = j;
          }
          out.push('<div class="xrh-md-table" style="overflow-x:auto;margin:.6em 0"><table style="border-collapse:collapse;width:100%;font-size:inherit"><thead>' + row(header,'th') + '</thead><tbody>' + rows.join('') + '</tbody></table></div>');
          i = end; continue;
        }
      }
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


  // 另存为时弹出文件名输入框，允许自定义文件名
  function xrhPromptFileName(defaultName, renameOnly = false) {
    return new Promise((resolve) => {
      const safe = String(defaultName || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      const back = document.createElement('div');
      back.className = 'xrh-alert-backdrop';
      back.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:20px;';
      const box = document.createElement('div');
      box.style.cssText = 'width:min(460px,92vw);background:#fff;border:1px solid #e4e4e7;border-radius:14px;padding:20px 22px;color:#09090b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;';
      box.innerHTML = `
        <div style="font-size:16px;font-weight:600;margin-bottom:4px;">${renameOnly ? '重命名历史记录' : '另存为'}</div>
        <div style="font-size:12px;color:#71717a;margin-bottom:12px;">${renameOnly ? '仅修改应用内的历史记录名称，不会删除或改动已导出的文件。' : '自定义文件名，下一步选择保存文件夹；重名会自动加 (1)、(2) 不覆盖原文件。'}</div>
        <input id="xrh-save-name-input" type="text" value="${safe}" style="width:100%;height:36px;padding:0 11px;border:1px solid #d4d4d8;border-radius:8px;font-size:13px;color:#09090b;background:#fff;outline:none;box-sizing:border-box;" />
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button id="xrh-save-name-cancel" type="button" style="height:34px;padding:0 14px;border-radius:8px;border:1px solid #e4e4e7;background:#fff;color:#09090b;font-size:12.5px;cursor:pointer;">取消</button>
          <button id="xrh-save-name-ok" type="button" style="height:34px;padding:0 14px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;">${renameOnly ? '保存名称' : '选择文件夹并保存'}</button>
        </div>`;
      back.appendChild(box);
      document.body.appendChild(back);
      const input = box.querySelector('#xrh-save-name-input');
      const finish = (val) => {
        back.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(val);
      };
      const submit = () => {
        let v = (input.value || '').trim();
        if (!v) { input.focus(); return; }
        v = v.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim();
        finish(v);
      };
      const onKey = (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        else if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      document.addEventListener('keydown', onKey, true);
      box.querySelector('#xrh-save-name-ok').addEventListener('click', submit);
      box.querySelector('#xrh-save-name-cancel').addEventListener('click', () => finish(null));
      back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
      setTimeout(() => {
        try {
          input.focus();
          const dot = input.value.lastIndexOf('.');
          input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        } catch {}
      }, 30);
    });
  }

  window.__xrhPromptFileName = xrhPromptFileName;

  // 保存文本文件：重名时自动追加 (1)/(2)…，不覆盖已有文件
  async function xrhSaveTextUnique(opts) {
    const invoke = getInvoke();
    if (!invoke) return { ok: false, error: 'Tauri IPC 未就绪' };
    let filename = String(opts?.filename || '未命名.txt');
    const content = opts?.content ?? '';
    let targetDir = String(opts?.dir || '').trim();
    let restoreDir = null;
    if (opts?.customPick) {
      const customName = await xrhPromptFileName(filename);
      if (!customName) return { ok: false, error: 'cancelled' };
      filename = opts?.requireJson && !/\.json$/i.test(customName) ? customName + ".json" : customName;
      try { restoreDir = await invoke('get_default_save_dir'); } catch { restoreDir = ''; }
      let picked = null;
      try { picked = await invoke('pick_default_save_dir'); } catch {}
      if (!picked) return { ok: false, error: 'cancelled' };
      targetDir = String(picked).trim();
    } else if (!targetDir) {
      try { targetDir = String((await invoke('get_default_save_dir')) || '').trim(); } catch {}
    }
    const notExists = async (full) => {
      try {
        await invoke('read_image_data_url', { path: full });
        return false;
      } catch (err) {
        return String(err || '').includes('图片不存在');
      }
    };
    const pickUnique = async (dir) => {
      const dot = filename.lastIndexOf('.');
      const base = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : '';
      const sep = /[\\/]$/.test(dir) ? '' : '\\';
      for (let i = 0; i < 100; i++) {
        const name = i === 0 ? filename : `${base} (${i})${ext}`;
        if (await notExists(dir + sep + name)) return name;
      }
      return `${base}_${Date.now()}${ext}`;
    };
    try {
      if (targetDir) {
        const uniqueName = await pickUnique(targetDir);
        const res = await invoke('save_text_file', { dir: targetDir, filename: uniqueName, content, customPick: false });
        return { ...res, filename: uniqueName, requestedFilename: filename };
      }
      const dot = filename.lastIndexOf('.');
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const alt = (dot > 0 ? filename.slice(0, dot) : filename) + '_' + stamp + (dot > 0 ? filename.slice(dot) : '');
      const res = await invoke('save_text_file', { filename: alt, content, customPick: false });
      return { ...res, filename: alt, requestedFilename: filename };
    } finally {
      if (opts?.customPick && restoreDir !== null) {
        try { await invoke('set_default_save_dir', { dir: restoreDir || '' }); } catch {}
      }
    }
  }

