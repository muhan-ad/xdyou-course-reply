/**
 * Desktop shim for Tauri v2 WebView2.
 * - Custom frameless drag bar + minimize / maximize / close buttons
 * - chrome.runtime.sendMessage bridge -> Tauri invoke
 * - SSO login helper with default-checked "记住密码用于自动续登" (saved only after login succeeds!)
 * - Modern tabbed Settings modal: 存储位置 / 账号与自动登录 (多账号) / AI 模型配置 (获取模型 + 自定义模型)
 */
(() => {
  if (window.__XRH_DESKTOP_SHIM__) return;
  window.__XRH_DESKTOP_SHIM__ = true;

  const SSO_LOGIN_URL =
    'https://ids.xidian.edu.cn/authserver/login?service=https://xdspoc.fanya.chaoxing.com/sso/xdspoc';
  const TIMETABLE_URL =
    'https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1';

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
    bar.innerHTML = `
      <div id="xrh-titlebar-drag" data-tauri-drag-region>西电课程回放中心</div>
      <div id="xrh-titlebar-controls">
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

