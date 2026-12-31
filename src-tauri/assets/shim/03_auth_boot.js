  // ==================== Auth Flow + Remember Checkbox ====================
  async function commitPendingLoginCredsIfLoggedIn() {
    const invoke = getInvoke();
    if (!invoke) return;
    const raw = localStorage.getItem('xrh_pending_login_creds');
    if (!raw) return;
    localStorage.removeItem('xrh_pending_login_creds');
    try {
      const pending = JSON.parse(raw);
      if (pending && pending.remember && pending.username && pending.password) {
        await invoke('save_account', {
          username: pending.username,
          password: pending.password,
          label: null,
          setActive: true,
        });
        showShimToast('已自动保存账号用于续登（可在设置中管理）');
        window.dispatchEvent(new CustomEvent('xrh-accounts-changed'));
      }
    } catch {
      // ignore
    }
  }

  function injectRememberCheckboxOnSso(passInput, userInput) {
    if (document.getElementById('xrh-remember-wrap')) return;
    const wrap = document.createElement('label');
    wrap.id = 'xrh-remember-wrap';
    wrap.style.cssText =
      'display:inline-flex;align-items:center;gap:6px;margin:8px 0;font-size:12px;color:#334155;cursor:pointer;background:rgba(255,255,255,.92);padding:5px 10px;border-radius:8px;border:1px solid #cbd5e1;';
    wrap.innerHTML = `<input id="xrh-remember-cb" type="checkbox" checked /> 记住密码用于自动续登（Windows DPAPI 加密）`;
    const anchor = passInput.closest('div') || passInput.parentElement;
    anchor?.parentElement?.insertBefore(wrap, anchor.nextSibling);

    const capturePending = () => {
      const remember = Boolean(document.getElementById('xrh-remember-cb')?.checked);
      const username = (userInput.value || '').trim();
      const password = passInput.value || '';
      if (remember && username && password) {
        // localStorage 按域名隔离：SSO 页写入的 pending 凭据回课表页读不到，
        // 因此直接调用 Rust 的 save_account（DPAPI 加密）持久化，自动续登/切号才能生效
        getInvoke()?.('save_account', { username, password, label: null, setActive: true }).catch(() => {});
      } else {
        localStorage.removeItem('xrh_pending_login_creds');
      }
    };

    const form = passInput.closest('form');
    form?.addEventListener('submit', capturePending, true);
    document.addEventListener(
      'click',
      (e) => {
        const btn = e.target?.closest?.('button, input[type="submit"], a.login_btn, .auth_login_btn, #login_submit');
        if (btn) capturePending();
      },
      true
    );
  }

  async function handleAuthFlow() {
    if (window.top !== window) return;
    const href = window.location.href;
    const bodyText = (document.body?.innerText || '').trim();

    // 课表页与播放页（newes.chaoxing.com）登录失效时都会返回“请先登录”，统一处理；排除 SSO 跳转链路自身。
    if (!href.includes('ids.xidian.edu.cn') && !href.includes('xdspoc') && !href.includes('/frontLive/studentSelectCourse1')) {
      if (!document.getElementById('semesterList') && (bodyText.includes('请先登录') || bodyText.includes('未登录') || bodyText.includes('登录已失效') || bodyText.includes('会话已过期'))) {
        const lastJump = Number(sessionStorage.getItem('xrh_last_login_jump') || '0');
        if (Date.now() - lastJump > 4000) {
          sessionStorage.setItem('xrh_last_login_jump', String(Date.now()));
          getInvoke()?.('append_log', { level: 'INFO', source: 'auth', context: 'redirect_sso', message: '检测到未登录，正在跳转统一身份认证登录页' }).catch(() => {});
          navigateNoReferrer(SSO_LOGIN_URL);
        }
        return;
      }
    }

    if (href.includes('newesxidian.chaoxing.com/frontLive/studentSelectCourse1')) {
      const hasSemesterList = Boolean(document.getElementById('semesterList'));
      const needLogin =
        !hasSemesterList &&
        (bodyText.includes('请先登录') ||
          bodyText.includes('未登录') ||
          bodyText.includes('登录已失效') ||
          bodyText.includes('会话已过期'));
      if (needLogin) {
        const lastJump = Number(sessionStorage.getItem('xrh_last_login_jump') || '0');
        if (Date.now() - lastJump > 4000) {
          sessionStorage.setItem('xrh_last_login_jump', String(Date.now()));
          getInvoke()?.('append_log', { level: 'INFO', source: 'auth', context: 'redirect_sso', message: '检测到请先登录（兼容标题栏文本），正在跳转统一身份认证登录页' }).catch(() => {});
          navigateNoReferrer(SSO_LOGIN_URL);
        }
      } else if (hasSemesterList) {
        // Successfully logged in! Commit any staged SSO credentials now.
        commitPendingLoginCredsIfLoggedIn();
      }
      return;
    }

    if (
      (href.includes('xdspoc.xidian.edu.cn') || href.includes('xdspoc.fanya.chaoxing.com')) &&
      !document.querySelector('input[type="password"]')
    ) {
      const lastBack = Number(sessionStorage.getItem('xrh_last_timetable_jump') || '0');
      if (Date.now() - lastBack > 4000) {
        sessionStorage.setItem('xrh_last_timetable_jump', String(Date.now()));
        window.location.href = TIMETABLE_URL;
      }
      return;
    }

    if (href.includes('ids.xidian.edu.cn')) {
      const mountSsoRefreshFab = () => {
        if (document.getElementById('xrh-sso-refresh-fab')) return;
        const fab = document.createElement('button');
        fab.id = 'xrh-sso-refresh-fab';
        fab.type = 'button';
        fab.textContent = '刷新页面';
        fab.style.cssText =
          'position:fixed;right:18px;bottom:18px;z-index:2147483641;padding:7px 14px;border-radius:8px;border:1px solid #d4d4d8;background:#fff;color:#18181b;font-size:12px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.12);cursor:pointer;';
        fab.addEventListener('click', () => {
          sessionStorage.removeItem('xrh_auto_login_tried');
          window.location.reload();
        });
        document.body.appendChild(fab);
      };
      mountSsoRefreshFab();

      // Prominent waiting banner when switching account & awaiting auto-fill (cross-origin Rust flag!)
      const checkSwitchBanner = async () => {
        try {
          const flags = await getInvoke()?.('get_login_ui_flags', { clearSwitching: false, clearLoggedIn: false });
          if (flags?.switching && !document.getElementById('xrh-sso-switch-banner')) {
            const sb = document.createElement('div');
            sb.id = 'xrh-sso-switch-banner';
            sb.style.cssText =
              'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483642;display:flex;align-items:center;gap:10px;padding:11px 20px;border-radius:12px;background:#1d4ed8;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 28px rgba(29,78,216,0.35);';
            sb.innerHTML = `<span style="width:14px;height:14px;border:2px solid rgba(255,255,255,0.4);border-top-color:#fff;border-radius:50%;display:inline-block;animation:xrh-spin 0.8s linear infinite;"></span><span>正在切换账号，等待自动输入账号密码…</span>`;
            if (!document.getElementById('xrh-spin-kf')) {
              const st = document.createElement('style');
              st.id = 'xrh-spin-kf';
              st.textContent = '@keyframes xrh-spin{to{transform:rotate(360deg)}}';
              document.head.appendChild(st);
            }
            document.body.appendChild(sb);
          }
        } catch {}
      };
      checkSwitchBanner();

      const isVis = (el) => {
        if (!el || el.disabled || el.readOnly) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 10;
      };
      const setNativeValue = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      };
      const showSsoBanner = (msg, isWarn = true) => {
        let bar = document.getElementById('xrh-sso-banner');
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'xrh-sso-banner';
          bar.style.cssText =
            'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:2147483640;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;font-size:13px;font-weight:500;box-shadow:0 6px 20px rgba(0,0,0,0.14);';
          document.body.appendChild(bar);
        }
        bar.style.background = isWarn ? '#fffbeb' : '#eff6ff';
        bar.style.color = isWarn ? '#92400e' : '#1e40af';
        bar.style.border = isWarn ? '1px solid #fde68a' : '1px solid #bfdbfe';
        bar.textContent = msg;
      };

      // Avoid spawning duplicate polling loops if boot() re-checks handleAuthFlow()
      if (window.__xrhSsoDone || window.__xrhSsoTimer) return;
      let attempts = 0;
      let filledOnce = false;
      let inFlight = false;
      const stopSsoTimer = () => {
        if (window.__xrhSsoTimer) {
          clearInterval(window.__xrhSsoTimer);
          window.__xrhSsoTimer = null;
        }
      };
      const tryFillSso = async () => {
        if (filledOnce || inFlight) return;
        attempts++;
        if (attempts > 80) {
          stopSsoTimer();
          return;
        }
        if (!window.location.href.includes('ids.xidian.edu.cn')) {
          stopSsoTimer();
          return;
        }
        mountSsoRefreshFab();
        const passInput = Array.from(document.querySelectorAll('input[type="password"]')).find(isVis);
        if (!passInput) return;
        const formScope = passInput.closest('form') || document;
        const allTexts = Array.from(
          formScope.querySelectorAll('input[type="text"], input:not([type])')
        ).filter((el) => isVis(el) && el !== passInput && !/captcha|verify|code|短信|搜索|search/i.test(`${el.name} ${el.id} ${el.placeholder}`));
        const userInput =
          allTexts.find((el) => /用户名|学号|工号|user/i.test(`${el.placeholder} ${el.name} ${el.id}`)) ||
          allTexts[0] ||
          Array.from(document.querySelectorAll('input[type="text"], input:not([type])')).find(
            (el) => isVis(el) && el !== passInput && !/captcha|verify|code|短信|搜索|search/i.test(`${el.name} ${el.id} ${el.placeholder}`)
          );
        if (!userInput) return;

        injectRememberCheckboxOnSso(passInput, userInput);
        const invoke = getInvoke();
        if (!invoke) return;
        inFlight = true;
        try {
          const creds = await invoke('get_active_account_credentials');
          if (!creds || !creds.username || !creds.password) {
            showSsoBanner('尚未保存自动登录账号，可手动登录并勾选「记住密码」');
            filledOnce = true;
            window.__xrhSsoDone = true;
            stopSsoTimer();
            invoke('append_log', { level: 'INFO', source: 'sso_login', context: 'no_creds', message: '未找到已保存的自动登录凭据' }).catch(() => {});
            return;
          }
          filledOnce = true;
          window.__xrhSsoDone = true;
          stopSsoTimer();
          invoke('get_login_ui_flags', { clearSwitching: true, clearLoggedIn: false }).catch(() => {});
          document.getElementById('xrh-sso-switch-banner')?.remove();
          setNativeValue(userInput, creds.username);
          setNativeValue(passInput, creds.password);
          invoke('append_log', { level: 'INFO', source: 'sso_login', context: 'autofill_ok', message: '已自动填入账号和密码' }).catch(() => {});

          const captcha = Array.from(
            document.querySelectorAll('input[name*="captcha" i], input[id*="captcha" i], img[id*="captcha" i]')
          ).find(isVis);
          if (captcha) {
            showSsoBanner('已自动填入账号密码，检测到验证码，请手动完成验证并登录');
            invoke('append_log', { level: 'WARN', source: 'sso_login', context: 'captcha', message: '自动续登检测到验证码，等待用户手动验证' }).catch(() => {});
          } else if (!sessionStorage.getItem('xrh_auto_login_tried')) {
            sessionStorage.setItem('xrh_auto_login_tried', '1');
            const submitBtn = Array.from(
              formScope.querySelectorAll('button, input[type="submit"], a.login_btn, .auth_login_btn, #login_submit')
            ).find((b) => isVis(b) && (b.type === 'submit' || /登\s*录/.test(b.textContent || b.value || '')));
            if (submitBtn) {
              showSsoBanner('正在使用已保存账号自动登录…', false);
              setTimeout(() => submitBtn.click(), 120);
            } else {
              showSsoBanner('已填入账号密码，请点击「登录」按钮');
              invoke('append_log', { level: 'WARN', source: 'sso_login', context: 'submit_missing', message: 'SSO 页面未匹配到提交按钮选择器' }).catch(() => {});
            }
          } else {
            showSsoBanner('已自动填入账号密码（可点「登录」或右下角「刷新页面」重试）');
          }
        } catch (err) {
          invoke('append_log', { level: 'ERROR', source: 'sso_login', context: 'autofill', message: String(err) }).catch(() => {});
        } finally {
          inFlight = false;
        }
      };
      tryFillSso();
      window.__xrhSsoTimer = setInterval(tryFillSso, 250);
    }
  }

  function boot() {
    mountTitleBar();
    handleAuthFlow();
    // Re-check once after load settles in case "请先登录" renders asynchronously
    setTimeout(handleAuthFlow, 800);
    setTimeout(handleAuthFlow, 2000);
    setInterval(mountTitleBar, 800);
    // Auto-detect login completion / SPA redirect and return to timetable page
    let lastHref = window.location.href;
    setInterval(() => {
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        if (!lastHref.includes('ids.xidian.edu.cn')) {
          sessionStorage.removeItem('xrh_auto_login_tried');
          window.__xrhSsoDone = false;
        }
        handleAuthFlow();
      }
    }, 1000);
  }

  // Global error & unhandled rejection logging into Rust daily log file
  function reportJsError(source, msg) {
    try {
      const invoke = getInvoke();
      if (invoke) {
        invoke('append_log', {
          level: 'ERROR',
          source,
          context: location.pathname || '',
          message: String(msg || ''),
        }).catch(() => {});
      }
    } catch {}
  }
  window.addEventListener('error', (e) => {
    reportJsError('window_error', `${e.message || 'Unknown error'} @ ${e.filename || ''}:${e.lineno || 0}:${e.colno || 0}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    reportJsError('unhandled_rejection', r?.stack || r?.message || String(r || ''));
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
