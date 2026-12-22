/**
 * MAIN-world bridge script for https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1
 *
 * Responsibilities (strictly read-only):
 * 1. Passively observe XHR / fetch calls to /frontLive/listStudentCourseLivePage
 *    to capture fid, userId, termYear, termId, type.
 * 2. Fallback: parse those parameters from inline <script> text or window globals.
 * 3. Forward playback clicks to the page's native viewCourseLive(id, status, jie).
 */
(() => {
  if (window.__XRH_BRIDGE_LOADED__) return;
  window.__XRH_BRIDGE_LOADED__ = true;

  const SOURCE = 'xrh-bridge';
  const TARGET = 'xrh-content';

  let capturedParams = null;
  let autoTriggeredWeek = false;

  function emit(type, payload) {
    window.postMessage({ source: SOURCE, type, payload }, window.location.origin);
  }

  function extractParamsFromUrl(urlStr) {
    if (!urlStr || !urlStr.includes('listStudentCourseLivePage')) return null;
    try {
      const url = new URL(urlStr, window.location.origin);
      const fid = url.searchParams.get('fid');
      const userId = url.searchParams.get('userId');
      const termYear = url.searchParams.get('termYear');
      const termId = url.searchParams.get('termId');
      const type = url.searchParams.get('type') || '1';
      if (fid && userId && termYear && termId) {
        return { fid, userId, termYear, termId, type };
      }
    } catch {
      // ignore malformed URLs
    }
    return null;
  }

  function handleCandidateUrl(urlStr) {
    const params = extractParamsFromUrl(urlStr);
    if (params) {
      capturedParams = params;
      emit('PARAMS_CAPTURED', params);
    }
  }

  // Hook XMLHttpRequest.open (jQuery 1.9 uses XHR)
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (typeof url === 'string') {
        handleCandidateUrl(url);
      }
    } catch {
      // never break host page requests
    }
    return origOpen.apply(this, arguments);
  };

  // Hook fetch as well in case the page changes
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch;
    window.fetch = function (input) {
      try {
        const urlStr = typeof input === 'string' ? input : input?.url;
        if (urlStr) handleCandidateUrl(urlStr);
      } catch {
        // never break host page requests
      }
      return origFetch.apply(this, arguments);
    };
  }

  // Scan PerformanceResourceTiming entries in case XHR ran before listener attached
  function scanPerformanceEntries() {
    if (capturedParams) return capturedParams;
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i]?.name || '';
        const params = extractParamsFromUrl(name);
        if (params) {
          capturedParams = params;
          return capturedParams;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  // Fallback parser from inline scripts / page globals / changeWeek source
  function scanScriptsForParams() {
    if (capturedParams) return capturedParams;

    const parts = Array.from(document.querySelectorAll('script:not([src])')).map(
      (s) => s.textContent || ''
    );
    if (typeof window.changeWeek === 'function') {
      try {
        parts.push(window.changeWeek.toString());
      } catch {
        // ignore
      }
    }
    const combined = parts.join('\n');

    const urlMatch = combined.match(/listStudentCourseLivePage[^"'`\s]*/);
    if (urlMatch) {
      const fromUrl = extractParamsFromUrl('/frontLive/' + urlMatch[0].replace(/^\/+/, ''));
      if (fromUrl) {
        capturedParams = fromUrl;
        return capturedParams;
      }
    }

    const pick = (patterns) => {
      for (const re of patterns) {
        const m = combined.match(re);
        if (m && m[1]) return m[1].trim();
      }
      return null;
    };

    const fid = pick([
      /[?&]fid=([0-9]+)/,
      /\bfid\s*[:=]\s*['"]?([0-9]+)['"]?/,
    ]);
    const userId = pick([
      /[?&]userId=([0-9]+)/,
      /\buserId\s*[:=]\s*['"]?([0-9]+)['"]?/,
    ]);
    const termYear = pick([
      /[?&]termYear=([0-9]{4})/,
      /\btermYear\s*[:=]\s*['"]?([0-9]{4})['"]?/,
    ]);
    const termId = pick([
      /[?&]termId=([0-9]+)/,
      /\btermId\s*[:=]\s*['"]?([0-9]+)['"]?/,
    ]);
    const type = pick([
      /[?&]type=([0-9]+)/,
      /\btype\s*[:=]\s*['"]?([0-9]+)['"]?/,
    ]) || '1';

    if (fid && userId && termYear && termId) {
      capturedParams = { fid, userId, termYear, termId, type };
      return capturedParams;
    }

    return null;
  }

  // Listen for requests from isolated content script
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== TARGET) return;

    if (msg.type === 'REQUEST_PARAMS') {
      const params =
        capturedParams || scanPerformanceEntries() || scanScriptsForParams();
      if (params) {
        emit('PARAMS_CAPTURED', params);
      } else {
        // Auto-trigger host page's changeWeek() once so its own XHR reveals exact params
        if (!autoTriggeredWeek && typeof window.changeWeek === 'function') {
          autoTriggeredWeek = true;
          try {
            const txt = document.querySelector('.w_pull_time')?.textContent || '';
            const m = txt.match(/(\d+)/);
            const weekNum = m ? Number(m[1]) : 1;
            window.changeWeek(weekNum > 0 ? weekNum : 1);
          } catch {
            // ignore
          }
        }
        emit('PARAMS_MISSING', null);
      }
    } else if (msg.type === 'PLAY_COURSE') {
      const { id, status, jie } = msg.payload || {};
      if (typeof window.viewCourseLive === 'function') {
        try {
          window.viewCourseLive(id, status, jie);
        } catch (err) {
          emit('PLAY_ERROR', { message: String(err) });
        }
      } else {
        // Fallback direct URL pattern observed on Xidian Chaoxing
        const fallbackUrl = `http://newes.chaoxing.com/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId=${encodeURIComponent(id)}`;
        window.open(fallbackUrl, '_blank', 'noopener');
      }
    } else if (msg.type === 'CHANGE_SEMESTER') {
      const { semesterId } = msg.payload || {};
      const sel = document.getElementById('semesterList');
      if (sel && semesterId != null) {
        sel.value = String(semesterId);
        if (typeof window.changeSemester === 'function') {
          window.changeSemester();
        } else {
          window.location.href = `/frontLive/studentSelectCourse1?semesterId=${encodeURIComponent(semesterId)}`;
        }
      }
    }
  });
})();
