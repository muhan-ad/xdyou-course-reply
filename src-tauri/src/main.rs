#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const HOME_URL: &str = "https://newesxidian.chaoxing.com/frontLive/studentSelectCourse1";
const BASE_PLAYER_ORIGIN: &str = "http://newes.chaoxing.com";

include!("assets_bundle.rs");
include!("core.rs");
include!("http_helpers.rs");
include!("accounts.rs");
include!("caches.rs");
include!("ai_config.rs");
include!("ai_history.rs");
include!("ppt_hub.rs");
include!("subtitle.rs");
include!("video_dl.rs");
include!("ai_batch.rs");
include!("backup.rs");

fn main() {
    install_panic_hook();
    cleanup_old_logs();
    append_log_internal("INFO", "rust", "app_start", "西电课程回放中心启动");
    let data_dir = app_data_root().join("webview2");
    let _ = fs::create_dir_all(&data_dir);
    let init_script = build_init_script();

    tauri::Builder::default()
        .setup(move |app| {
            let start_url: tauri::Url = HOME_URL.parse().expect("valid home url");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
                .title("西电课程回放中心")
                .inner_size(1360.0, 860.0)
                .min_inner_size(980.0, 640.0)
                .center()
                .decorations(false)
                .data_directory(data_dir.clone())
                .additional_browser_args("--disable-features=HttpsFirstBalancedModeAutoEnable,HttpsUpgrades,HttpsFirstModeV2,HttpsFirstModeV2ForEngagedSites --allow-running-insecure-content --autoplay-policy=no-user-gesture-required")
                .initialization_script(&init_script)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_start_dragging,
            fetch_subtitle_for_live,
            fetch_mp4_urls,
            list_accounts,
            save_account,
            rename_account,
            delete_account,
            switch_account,
            get_active_account_credentials,
            save_credentials,
            get_credentials_status,
            load_credentials,
            clear_credentials,
            get_default_save_dir,
            set_default_save_dir,
            pick_default_save_dir,
            get_course_ppt_dir,
            set_course_ppt_dir,
            save_text_file,
            open_folder,
            save_courses_cache,
            load_courses_cache,
            save_semesters_cache,
            load_semesters_cache,
            save_watch_progress,
            load_watch_progress,
            save_ai_config,
            get_ai_config,
            fetch_ai_models,
            run_ai_chat,
            cancel_ai_chat,
            reset_ai_cancel,
            cancel_subtitle_gen,
            reset_subtitle_gen_cancel,
            list_cached_subtitles,
            delete_cached_subtitle,
            start_bg_subtitle_batch,
            get_bg_subtitle_status,
            clear_bg_subtitle_status,
            get_bg_ai_status,
            clear_bg_ai_status,
            start_bg_ai_single,
            load_ai_history,
            save_ai_history,
            rename_ai_history,
            delete_ai_history,
            start_ppt_preview,
            export_ppt_from_selection,
            run_ppt_extract,
            get_subtitle_config,
            save_subtitle_config,
            detect_local_hardware,
            save_sub_scan_cache,
            load_sub_scan_cache,
            generate_subtitle_for_live,
            read_image_data_url,
            ai_filter_ppt_slides,
            get_subtitle_env_status,
            install_subtitle_deps,
            install_cuda_libs,
            download_subtitle_model,
            append_log,
            get_logs_dir,
            get_today_error_summary,
            clear_old_logs,
            open_logs_folder,
            check_ffmpeg_status,
            install_ffmpeg,
            start_bg_video_download,
            get_bg_video_download_status,
            cancel_bg_video_download,
            export_subtitle_pack,
            pick_and_read_subtitle_pack,
            import_subtitle_pack_entries,
            start_bg_ai_batch,
            get_bg_ai_batch_status,
            cancel_bg_ai_batch,
            clear_bg_ai_batch_status,
            retry_bg_ai_item,
            export_external_ai_pack,
            pick_and_read_external_ai_result,
            export_app_backup,
            import_app_backup,
            get_ai_usage_stats,
            clear_ai_usage_stats,
            get_ai_pricing_config,
            save_ai_pricing_config,
            export_ppt_filter_pack,
            pick_and_read_ppt_filter_result,
            start_bg_ppt_batch,
            get_bg_ppt_status,
            cancel_bg_ppt_batch,
            clear_bg_ppt_status,
            retry_bg_ppt_item,
            load_ppt_history,
            delete_ppt_history,
            load_ppt_manifest,
            save_ppt_ai_filter,
            get_login_ui_flags,
            read_guide_image,
            get_onboarding_done,
            set_onboarding_done,
            load_ai_gen_stats,
            save_ai_gen_stats,
            resolve_quotes_for_md,
            update_ai_history_content,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
