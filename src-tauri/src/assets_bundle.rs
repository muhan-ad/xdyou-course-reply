const DESKTOP_SHIM_JS: &str = concat!(
    include_str!("../assets/shim/01_titlebar_nav.js"),
    include_str!("../assets/shim/02_settings_modal.js"),
    include_str!("../assets/shim/03_auth_boot.js")
);
const BRIDGE_JS: &str = include_str!("../assets/bridge.js");
const STYLES_CSS: &str = concat!(
    include_str!("../assets/styles/01_base.css"),
    include_str!("../assets/styles/02_ai_and_dropdown.css"),
    include_str!("../assets/styles/03_layout_redesign.css"),
    include_str!("../assets/styles/04_modals_toast_reasoning.css"),
    include_str!("../assets/styles/05_history_ppt_tour.css"),
    include_str!("../assets/styles/06_dark_mode.css")
);
const CONTENT_JS: &str = concat!(
    include_str!("../assets/home/01_state_markdown.js"),
    include_str!("../assets/home/02_courses_cache.js"),
    include_str!("../assets/home/03_ai_pipeline.js"),
    include_str!("../assets/home/04_subtitle_export.js"),
    include_str!("../assets/home/05_views_core.js"),
    include_str!("../assets/home/06_subtitle_gen.js"),
    include_str!("../assets/home/07_ppt_hub.js"),
    include_str!("../assets/home/08_render_tour_init.js")
);
const PLAYER_CSS: &str = concat!(
    include_str!("../assets/player.css"),
    include_str!("../assets/styles/06_dark_mode.css")
);
const PLAYER_JS: &str = concat!(
    include_str!("../assets/player/01_subtitles.js"),
    include_str!("../assets/player/02_ppt_panel.js"),
    include_str!("../assets/player/03_dual_player.js")
);
const PLAYER_CTRL_CSS: &str = include_str!("../assets/player_controls.css");
const PLAYER_CTRL_JS: &str = include_str!("../assets/player_controls.js");

fn inject_css_helper(css: &str, id: &str) -> String {
    let escaped = serde_json::to_string(css).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(() => {{ if (!document.getElementById('{id}')) {{ const s = document.createElement('style'); s.id = '{id}'; s.textContent = {escaped}; (document.head || document.documentElement).appendChild(s); }} }})();"
    )
}

fn build_init_script() -> String {
    let home_css = inject_css_helper(STYLES_CSS, "xrh-styles-css");
    let player_css = inject_css_helper(PLAYER_CSS, "xrhp-player-css");
    let ctrl_css = inject_css_helper(PLAYER_CTRL_CSS, "xrh-ctrl-css");

    format!(
        r#"
(() => {{
  const href = window.location.href || '';
  try {{ {DESKTOP_SHIM_JS} }} catch (e) {{ console.error('[XRH] shim error', e); }}

  if (href.startsWith('https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1')) {{
    // Prevent raw Chaoxing timetable flash when switching semesters / loading
    try {{
      const af = document.createElement('style');
      af.id = 'xrh-antiflash';
      af.textContent = 'html,body{{background:#f4f6fb !important;}} body > div.w_right{{opacity:0 !important;pointer-events:none !important;}}';
      (document.head || document.documentElement).appendChild(af);
    }} catch (e) {{}}
    try {{ {BRIDGE_JS} }} catch (e) {{ console.error('[XRH] bridge error', e); }}
    const mountHome = () => {{
      try {{ {home_css} }} catch (e) {{}}
      try {{ {CONTENT_JS} }} catch (e) {{ console.error('[XRH] content error', e); }}
    }};
    if (document.readyState === 'loading') {{
      document.addEventListener('DOMContentLoaded', mountHome, {{ once: true }});
    }} else {{
      mountHome();
    }}
  }}

  if (href.includes('/live/viewNewCourseLive1')) {{
    const mountPlayer = () => {{
      try {{ {player_css} }} catch (e) {{}}
      try {{ {PLAYER_JS} }} catch (e) {{ console.error('[XRH] player error', e); }}
    }};
    if (document.readyState === 'loading') {{
      document.addEventListener('DOMContentLoaded', mountPlayer, {{ once: true }});
    }} else {{
      mountPlayer();
    }}
  }}

  if (href.includes('/frontLive/playVideo2Keda')) {{
    const mountCtrl = () => {{
      try {{ {ctrl_css} }} catch (e) {{}}
      try {{ {PLAYER_CTRL_JS} }} catch (e) {{ console.error('[XRH] ctrl error', e); }}
    }};
    if (document.readyState === 'loading') {{
      document.addEventListener('DOMContentLoaded', mountCtrl, {{ once: true }});
    }} else {{
      mountCtrl();
    }}
  }}
}})();
"#
    )
}

