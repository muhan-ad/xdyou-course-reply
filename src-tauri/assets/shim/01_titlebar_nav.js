(() => {
  if (window.__XRH_DESKTOP_SHIM__) return;
  window.__XRH_DESKTOP_SHIM__ = true;

  const SSO_LOGIN_URL =
    'https://ids.xidian.edu.cn/authserver/login?service=https://xdspoc.fanya.chaoxing.com/sso/xdspoc';
  const TIMETABLE_URL =
    'https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1';

  // ==================== Light / Dark Theme + Appearance Params ====================
  const XRH_THEME_KEY = 'xrh_theme';
  const XRH_APPEARANCE_KEY = 'xrh_appearance_v2';
  const XRH_APPEARANCE_DEFAULT = { b: 1, c: 1, s: 1, bg: '#16171b', bar: '#d97706' };
  function isThemePage() {
    const h = location.href || '';
    return h.includes('chaoxing.com') && !h.includes('xdspoc');
  }
  function readTheme() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)xrh_theme=(dark|light)/);
      if (m) return m[1];
    } catch {}
    try {
      return localStorage.getItem(XRH_THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {}
    return 'light';
  }
  function readAppearance() {
    const cfg = { ...XRH_APPEARANCE_DEFAULT };
    let str = '';
    try {
      const m = document.cookie.match(/(?:^|;\s*)xrh_appearance_v2=([^;]+)/);
      if (m) str = decodeURIComponent(m[1]);
    } catch {}
    if (!str) {
      try { str = localStorage.getItem(XRH_APPEARANCE_KEY) || ''; } catch {}
    }
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object') {
        const num = (v, lo, hi, def) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
        };
        const hex = (v, def) => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toLowerCase() : def);
        cfg.b = num(obj.b, 0.85, 1, cfg.b);
        cfg.c = num(obj.c, 0.85, 1, cfg.c);
        cfg.s = num(obj.s, 0.8, 1, cfg.s);
        cfg.bg = hex(obj.bg, cfg.bg);
        cfg.bar = hex(obj.bar, cfg.bar);
      }
    } catch {}
    return cfg;
  }
  function saveAppearance(cfg) {
    const str = JSON.stringify(cfg);
    try {
      document.cookie =
        XRH_APPEARANCE_KEY + '=' + encodeURIComponent(str) + '; domain=.chaoxing.com; path=/; max-age=31536000; SameSite=Lax';
    } catch {}
    try { localStorage.setItem(XRH_APPEARANCE_KEY, str); } catch {}
  }
  function applyAppearance() {
    const cfg = readAppearance();
    try {
      const st = document.documentElement.style;
      st.setProperty('--xrh-dark-bg', cfg.bg);
      st.setProperty('--xrh-db', String(cfg.b));
      st.setProperty('--xrh-dc', String(cfg.c));
      st.setProperty('--xrh-ds', String(cfg.s));
      st.setProperty('--xrh-db-inv', String(+(1 / cfg.b).toFixed(4)));
      st.setProperty('--xrh-dc-inv', String(+(1 / cfg.c).toFixed(4)));
      st.setProperty('--xrh-ds-inv', String(cfg.s > 0.03 ? +(1 / cfg.s).toFixed(3) : 30));
      st.setProperty('--xrh-bar', cfg.bar);
      const early = document.getElementById('xrh-dark-early');
      if (early) early.textContent = 'html.xrh-dark,html.xrh-dark body{background:' + cfg.bg + ' !important;}';
    } catch {}
  }
  function resetAppearance() {
    saveAppearance({ ...XRH_APPEARANCE_DEFAULT });
    applyAppearance();
  }
  function applyTheme(theme) {
    const dark = theme === 'dark' && isThemePage();
    try {
      applyAppearance();
      document.documentElement.classList.toggle('xrh-dark', dark);
      let early = document.getElementById('xrh-dark-early');
      if (dark && !early) {
        early = document.createElement('style');
        early.id = 'xrh-dark-early';
        early.textContent =
          'html.xrh-dark,html.xrh-dark body{background:' + readAppearance().bg + ' !important;}';
        (document.head || document.documentElement).appendChild(early);
      }
      const btn = document.getElementById('xrh-theme-toggle');
      if (btn) btn.title = dark ? '切换到浅色模式' : '切换到深色模式';
    } catch {}
  }
  function setTheme(theme, persist = true) {
    if (persist) {
      try {
        document.cookie =
          'xrh_theme=' + theme + '; domain=.chaoxing.com; path=/; max-age=31536000; SameSite=Lax';
      } catch {}
      try {
        localStorage.setItem(XRH_THEME_KEY, theme);
      } catch {}
    }
    applyTheme(theme);
  }
  function initTheme() {
    applyAppearance();
    applyTheme(readTheme());
  }
  function toggleTheme() {
    setTheme(readTheme() === 'dark' ? 'light' : 'dark');
  }
  if (document.documentElement) initTheme();
  else document.addEventListener('DOMContentLoaded', initTheme, { once: true });

  function getInvoke() {
    return window.__TAURI__?.core?.invoke || window.__TAURI__?.tauri?.invoke || null;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Provide chrome.runtime.sendMessage backed by Tauri invoke
  if (!window.chrome) window.chrome = {};
  if (!window.chrome.runtime) window.chrome.runtime = {};
  window.chrome.runtime.lastError = null;
  window.chrome.runtime.sendMessage = function (msg, callback) {
    const invoke = getInvoke();
    if (!invoke) {
      window.chrome.runtime.lastError = { message: 'Tauri IPC 未就绪' };
      if (typeof callback === 'function') callback({ ok: false, error: 'Tauri IPC 未就绪' });
      return;
    }

    let promise;
    if (msg && msg.type === 'XRH_FETCH_SUBTITLE_FOR_LIVE') {
      promise = invoke('fetch_subtitle_for_live', {
        liveId: String(msg.liveId || ''),
        workDetailId: msg.workDetailId ? String(msg.workDetailId) : null,
      });
    } else if (msg && msg.type === 'XRH_FETCH_MP4_URLS') {
      promise = invoke('fetch_mp4_urls', {
        liveId: String(msg.liveId || ''),
        workDetailId: msg.workDetailId ? String(msg.workDetailId) : null,
      });
    } else {
      promise = Promise.resolve({ ok: false, error: '不支持的消息类型' });
    }

    promise
      .then((res) => {
        window.chrome.runtime.lastError = null;
        if (typeof callback === 'function') callback(res);
      })
      .catch((err) => {
        const errMsg = String(err);
        window.chrome.runtime.lastError = { message: errMsg };
        if (typeof callback === 'function') callback({ ok: false, error: errMsg });
      });
  };

  // ==================== Frameless Window Title Bar ====================
  function mountTitleBar() {
    if (window.top !== window) return;
    if (!document.body) return;

    if (!document.getElementById('xrh-titlebar-style')) {
      const st = document.createElement('style');
      st.id = 'xrh-titlebar-style';
      st.textContent = `
        #xrh-titlebar {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          height: 32px;
          z-index: 2147483000;
          display: flex !important;
          align-items: center;
          justify-content: space-between;
          background: #ffffff;
          border-bottom: 1px solid #e4e4e7;
          user-select: none;
          -webkit-user-select: none;
          font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
        }
        #xrh-titlebar-drag {
          flex: 1;
          height: 100%;
          display: flex;
          align-items: center;
          padding-left: 14px;
          font-size: 12px;
          font-weight: 500;
          color: #52525b;
          cursor: default;
        }
        #xrh-titlebar-controls {
          display: flex;
          height: 100%;
        }
        .xrh-win-btn {
          width: 46px;
          height: 100%;
          border: none;
          background: transparent;
          color: #09090b;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: default;
          transition: background-color 0.1s ease, color 0.1s ease;
        }
        .xrh-win-btn svg {
          width: 10px;
          height: 10px;
          pointer-events: none;
        }
        .xrh-win-btn:hover {
          background: #f4f4f5;
        }
        .xrh-win-btn:active {
          background: #e4e4e7;
        }
        .xrh-win-btn.is-close:hover {
          background: #e81123;
          color: #ffffff;
        }
        .xrh-win-btn.is-close:active {
          background: #c50f1f;
          color: #ffffff;
        }
        html.xrh-dark #xrh-theme-toggle {
          color: #fbbf24;
        }
        body.xrh-has-titlebar {
          padding-top: 32px !important;
        }
        body.xrh-has-titlebar .xrh-left-nav {
          top: 32px !important;
          height: calc(100vh - 32px) !important;
        }
        body.xrh-has-titlebar .xrhp-sidebar {
          top: 48px !important;
        }
      `;
      (document.head || document.documentElement).appendChild(st);
    }

    let bar = document.getElementById('xrh-titlebar');
    if (bar) {
      // Keep titlebar directly on body so root.innerHTML = ... never destroys it
      if (bar.parentElement !== document.body) {
        document.body.appendChild(bar);
      }
      return;
    }

    bar = document.createElement('div');
    bar.id = 'xrh-titlebar';
    const themeBtnHtml = isThemePage()
      ? `<button id="xrh-theme-toggle" class="xrh-win-btn" type="button" title="切换到深色模式" aria-label="切换深色/浅色模式"><svg style="width:15px;height:15px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg></button>`
      : '';
    bar.innerHTML = `
      <div id="xrh-titlebar-drag" data-tauri-drag-region>西电课程回放中心</div>
      <div id="xrh-titlebar-controls">
        ${themeBtnHtml}
        <button id="xrh-win-min" class="xrh-win-btn" type="button" title="最小化" aria-label="最小化">
          <svg viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" stroke-width="1"/></svg>
        </button>
        <button id="xrh-win-max" class="xrh-win-btn" type="button" title="最大化" aria-label="最大化">
          <svg viewBox="0 0 10 10" fill="none"><rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" stroke-width="1"/></svg>
        </button>
        <button id="xrh-win-close" class="xrh-win-btn is-close" type="button" title="关闭" aria-label="关闭">
          <svg viewBox="0 0 10 10"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" stroke-width="1"/></svg>
        </button>
      </div>
    `;
    document.body.appendChild(bar);
    document.body.classList.add('xrh-has-titlebar');

    const invoke = getInvoke();
    bar.querySelector('#xrh-theme-toggle')?.addEventListener('click', toggleTheme);
    initTheme();
    bar.querySelector('#xrh-win-min')?.addEventListener('click', () => invoke?.('window_minimize'));
    bar.querySelector('#xrh-win-max')?.addEventListener('click', () => invoke?.('window_toggle_maximize'));
    bar.querySelector('#xrh-win-close')?.addEventListener('click', () => invoke?.('window_close'));
    bar.querySelector('#xrh-titlebar-drag')?.addEventListener('mousedown', (e) => {
      if (e.button === 0 && e.detail === 1) {
        invoke?.('window_start_dragging');
      }
    });
    bar.querySelector('#xrh-titlebar-drag')?.addEventListener('dblclick', () => invoke?.('window_toggle_maximize'));
  }

  // ==================== Navigation & Referer Fix ====================
  function navigateNoReferrer(url) {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noreferrer';
    a.referrerPolicy = 'no-referrer';
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
  }

  const origWindowOpen = window.open;
  window.open = function (url) {
    if (typeof url === 'string' && url && !url.startsWith('javascript:')) {
      let fullUrl = url;
      try {
        fullUrl = new URL(url, window.location.href).href;
      } catch {
        // ignore
      }
      if (fullUrl.includes('ids.xidian.edu.cn')) navigateNoReferrer(fullUrl);
      else window.location.href = fullUrl;
      return window;
    }
    return origWindowOpen ? origWindowOpen.apply(this, arguments) : null;
  };

  document.addEventListener(
    'click',
    (e) => {
      const a = e.target?.closest?.('a[target="_blank"]');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('javascript:') || href.startsWith('#')) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const fullUrl = new URL(href, window.location.href).href;
        if (fullUrl.includes('ids.xidian.edu.cn')) navigateNoReferrer(fullUrl);
        else window.location.href = fullUrl;
      } catch {
        window.location.href = href;
      }
    },
    true
  );

  // ==================== Toast Helper ====================
  function showShimToast(msg) {
    const host = document.getElementById('xrh-root') || document.getElementById('xrhp-root') || document.body;
    if (!host) return;
    let el = document.getElementById('xrh-shim-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'xrh-shim-toast';
      el.style.cssText =
        'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#fff;padding:9px 18px;border-radius:10px;font-size:13px;font-weight:500;box-shadow:0 10px 24px rgba(15,23,42,.25);transition:opacity .2s;';
      host.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.style.opacity = '0';
    }, 2800);
  }


  // 将“PPT 图文对照讲解”结果导出为 PDF（HTML -> Edge headless 打印为 PDF）
  window.__xrhExportPairedPdf = async function (courseName, tag, resultEl, usePrompt) {
    const invoke = getInvoke();
    if (!invoke || !resultEl) { showShimToast('没有可导出的内容'); return { ok: false, error: '无导出内容' }; }
    const cn = String(courseName || '课程').trim() || '课程';
    const tg = String(tag || '').trim();
    const clean = (v) => String(v || '').trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ');
    const suggest = clean(`${cn}${tg ? '_' + tg : ''}_AI图文讲题对照.pdf`);
    let outName = suggest;
    if (usePrompt) {
      const ask = window.__xrhPromptFileName;
      const val = ask ? await ask(suggest) : window.prompt('PDF 文件名', suggest);
      if (!val) return { ok: false, error: 'cancelled' };
      outName = clean(val) || suggest;
      if (!/\.pdf$/i.test(outName)) outName += '.pdf';
    }
    const clone = resultEl.cloneNode(true);
    clone.querySelectorAll('button').forEach((b) => {
      if (b.classList.contains('xrh-ts-jump')) {
        const s = document.createElement('span');
        s.className = 'xrh-ts-jump';
        s.textContent = b.textContent;
        b.replaceWith(s);
      } else b.remove();
    });
    clone.querySelectorAll('img').forEach((im) => { im.removeAttribute('loading'); im.style.filter = 'none'; im.style.opacity = '1'; });
    const styles = document.getElementById('xrh-styles-css')?.textContent || '';
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const title = `${cn}${tg ? ' · ' + tg : ''} · AI 图文讲题对照`;
    const printCss = '@page{size:A4;margin:12mm 10mm}html,body{background:#fff!important;margin:0!important;padding:0!important}body{font-family:"Microsoft YaHei","SimSun",-apple-system,"Segoe UI",sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}.xrh-pdf-head{font-size:20px;font-weight:700;margin:0 0 4px;color:#000}.xrh-pdf-sub{font-size:11px;color:#666;margin:0 0 12px;padding-bottom:8px;border-bottom:1px solid #d4d4d8}.xrh-pdf-doc{font-size:13px;line-height:1.7;color:#111}.xrh-pdf-doc :is(h1,h2,h3,h4,strong){color:#000!important}.xrh-pdf-doc .xrh-ts-jump{display:inline;border:none!important;background:none!important;color:#1d4ed8!important;padding:0!important;font:inherit!important;box-shadow:none!important}.xrh-pdf-doc .xrh-ai-ppt-fig{display:block!important;float:none!important;clear:both!important;width:100%!important;max-width:100%!important;margin:10px 0 14px!important;padding:6px!important;background:#f8fafc!important;border:1px solid #ddd!important;break-inside:avoid;page-break-inside:avoid}.xrh-pdf-doc .xrh-ai-ppt-fig img{display:block!important;width:100%!important;height:auto!important;max-height:none!important;filter:none!important;opacity:1!important}.xrh-pdf-doc .xrh-ai-ppt-fig figcaption{display:flex;justify-content:space-between;font-size:11px;color:#555!important}.xrh-pdf-doc .xrh-math-block{background:#f7f7f7!important;border:1px solid #eee!important}.xrh-pdf-doc li{break-inside:avoid;page-break-inside:avoid}';
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${styles}\n${printCss}</style></head><body><h1 class="xrh-pdf-head">${esc(title)}</h1><div class="xrh-pdf-sub">导出时间：${esc(new Date().toLocaleString('zh-CN'))}</div><div class="xrh-pdf-doc xrh-ai-result md-body">${clone.innerHTML}</div></body></html>`;
    let dir = '';
    try { dir = String((await invoke('get_logs_dir')) || '').trim(); } catch {}
    if (!dir) { showShimToast('无法获取临时目录'); return { ok: false, error: '无法获取临时目录' }; }
    const sep = /[\\/]$/.test(dir) ? '' : '\\';
    const stamp = Date.now();
    const htmlFile = `__xrh_ai_pdf_${stamp}.html`, manFile = `__xrh_ai_pdf_${stamp}.json`;
    try {
      await invoke('save_text_file', { dir, filename: htmlFile, content: html, customPick: false });
      await invoke('save_text_file', { dir, filename: manFile, content: JSON.stringify({ xrh_ai_pdf: true, html_path: dir + sep + htmlFile, output_name: outName }), customPick: false });
      const res = await invoke('export_ppt_from_selection', { courseName: cn, manifestPath: dir + sep + manFile, selectedIds: [], outputName: outName, customPick: !!usePrompt, vttContent: null });
      if (res?.ok) {
        showShimToast(`已导出 PDF：${res.pdfPath || outName}`);
        return { ok: true, pdfPath: res.pdfPath || '' };
      }
      const err = String(res?.error || 'PDF 导出失败');
      if (err !== 'cancelled') showShimToast(`导出 PDF 失败：${err}`);
      return { ok: false, error: err };
    } catch (err) {
      showShimToast(`导出 PDF 失败：${err}`);
      return { ok: false, error: String(err) };
    }
  };
