// ==================== Subtitle Generation (Independent of AI Model Config) ====================

fn subtitle_cache_dir() -> PathBuf {
    let dir = app_data_root().join("subtitles_cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn subtitle_cache_file(live_id: &str) -> PathBuf {
    subtitle_cache_dir().join(format!("{}.vtt", sanitize_key(live_id)))
}

fn subtitle_config_path() -> PathBuf {
    app_data_root().join("subtitle_config.json")
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct StoredSubtitleConfig {
    mode: String,           // "local" | "cloud"
    local_engine: String,   // "auto" | "faster-whisper" | "sensevoice"
    local_model: String,    // "auto" | "large-v3-turbo" | "medium" | "small" | "base" | "sensevoice-small"
    cloud_base_url: String,
    cloud_model: String,
    encrypted_cloud_api_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SubtitleConfigView {
    mode: String,
    local_engine: String,
    local_model: String,
    cloud_base_url: String,
    cloud_model: String,
    has_cloud_api_key: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HardwareInfo {
    has_nvidia: bool,
    gpu_name: String,
    vram_mb: u64,
    cpu_cores: usize,
    ram_gb: u64,
    tier: String,
    recommended_engine: String,
    recommended_model: String,
    summary: String,
}

fn load_stored_subtitle_config() -> StoredSubtitleConfig {
    let path = subtitle_config_path();
    let parsed = if path.exists() {
        match fs::read_to_string(&path) {
            Ok(s) => match serde_json::from_str::<StoredSubtitleConfig>(&s) {
                Ok(cfg) => Some(cfg),
                Err(e) => {
                    append_log_internal("ERROR", "storage", "subtitle_config", &format!("JSON 解析失败 ({}): {e}", path.display()));
                    None
                }
            },
            Err(e) => {
                append_log_internal("ERROR", "storage", "subtitle_config", &format!("读取失败 ({}): {e}", path.display()));
                None
            }
        }
    } else {
        None
    };
    parsed.unwrap_or(StoredSubtitleConfig {
        mode: "local".to_string(),
        local_engine: "auto".to_string(),
        local_model: "auto".to_string(),
        cloud_base_url: "https://api.siliconflow.cn/v1".to_string(),
        cloud_model: "FunAudioLLM/SenseVoiceSmall".to_string(),
        encrypted_cloud_api_key: String::new(),
    })
}

#[tauri::command]
fn get_subtitle_config() -> SubtitleConfigView {
    let c = load_stored_subtitle_config();
    SubtitleConfigView {
        mode: if c.mode == "cloud" { "cloud".to_string() } else { "local".to_string() },
        local_engine: if c.local_engine.is_empty() { "auto".to_string() } else { c.local_engine },
        local_model: if c.local_model.is_empty() { "auto".to_string() } else { c.local_model },
        cloud_base_url: if c.cloud_base_url.is_empty() { "https://api.siliconflow.cn/v1".to_string() } else { c.cloud_base_url },
        cloud_model: if c.cloud_model.is_empty() { "FunAudioLLM/SenseVoiceSmall".to_string() } else { c.cloud_model },
        has_cloud_api_key: !c.encrypted_cloud_api_key.is_empty(),
    }
}

#[tauri::command]
fn save_subtitle_config(
    mode: String,
    local_engine: String,
    local_model: String,
    cloud_base_url: String,
    cloud_model: String,
    cloud_api_key: Option<String>,
) -> Result<(), String> {
    let mut c = load_stored_subtitle_config();
    c.mode = if mode == "cloud" { "cloud".to_string() } else { "local".to_string() };
    c.local_engine = local_engine.trim().to_string();
    c.local_model = local_model.trim().to_string();
    c.cloud_base_url = cloud_base_url.trim().trim_end_matches('/').to_string();
    c.cloud_model = cloud_model.trim().to_string();
    if let Some(k) = cloud_api_key {
        let trimmed = k.trim();
        if !trimmed.is_empty() {
            c.encrypted_cloud_api_key = dpapi_protect(trimmed)?;
        }
    }
    let json = serde_json::to_string_pretty(&c).map_err(|e| e.to_string())?;
    let _ = fs::create_dir_all(app_data_root());
    fs::write(subtitle_config_path(), json).map_err(|e| e.to_string())
}

#[tauri::command]
async fn detect_local_hardware() -> HardwareInfo {
    tauri::async_runtime::spawn_blocking(|| {
        let cpu_cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let mut gpu_name = String::new();
        let mut vram_mb: u64 = 0;
        let mut has_nvidia = false;

        let mut nv_cmd = Command::new("nvidia-smi");
        nv_cmd.args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
        #[cfg(windows)]
        nv_cmd.creation_flags(0x08000000);
        if let Ok(out) = nv_cmd.output() {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some(line) = text.lines().next() {
                    let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
                    if parts.len() >= 2 {
                        has_nvidia = true;
                        gpu_name = parts[0].to_string();
                        vram_mb = parts[1].parse::<u64>().unwrap_or(0);
                    }
                }
            }
        }

        let mut ram_gb: u64 = 0;
        let mut ps_cmd = Command::new("powershell");
        ps_cmd.args(["-NoProfile", "-Command", "[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)"]);
        #[cfg(windows)]
        ps_cmd.creation_flags(0x08000000);
        if let Ok(out) = ps_cmd.output() {
            if out.status.success() {
                ram_gb = String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().unwrap_or(0);
            }
        }

        let (tier, engine, model, summary) = if has_nvidia && vram_mb >= 6000 {
            (
                "high".to_string(),
                "faster-whisper".to_string(),
                "large-v3-turbo".to_string(),
                format!("高性能档 · {} ({:.1} GB 显存)", gpu_name, vram_mb as f64 / 1024.0),
            )
        } else if has_nvidia && vram_mb >= 3500 {
            (
                "balanced".to_string(),
                "faster-whisper".to_string(),
                "medium".to_string(),
                format!("均衡档 · {} ({:.1} GB 显存)", gpu_name, vram_mb as f64 / 1024.0),
            )
        } else if cpu_cores >= 12 && ram_gb >= 15 {
            (
                "balanced".to_string(),
                "faster-whisper".to_string(),
                "small".to_string(),
                format!("均衡档 · {} 核 CPU / {} GB 内存", cpu_cores, ram_gb),
            )
        } else {
            (
                "light".to_string(),
                "faster-whisper".to_string(),
                "base".to_string(),
                format!("轻量档 · {} 核 CPU / {} GB 内存", cpu_cores, ram_gb),
            )
        };

        HardwareInfo {
            has_nvidia,
            gpu_name,
            vram_mb,
            cpu_cores,
            ram_gb,
            tier,
            recommended_engine: engine,
            recommended_model: model,
            summary,
        }
    })
    .await
    .unwrap_or(HardwareInfo {
        has_nvidia: false,
        gpu_name: String::new(),
        vram_mb: 0,
        cpu_cores: 4,
        ram_gb: 8,
        tier: "light".to_string(),
        recommended_engine: "faster-whisper".to_string(),
        recommended_model: "base".to_string(),
        summary: "轻量档（自动检测超时）".to_string(),
    })
}

fn sub_scan_cache_path(account_key: &str, semester_id: &str) -> PathBuf {
    app_data_root().join(format!(
        "sub_scan_{}_{}.json",
        sanitize_key(account_key),
        sanitize_key(semester_id)
    ))
}

#[tauri::command]
fn save_sub_scan_cache(semester_id: String, json: String, account_key: Option<String>) -> Result<(), String> {
    let acct = account_key.unwrap_or_else(|| "default".to_string());
    let _ = fs::create_dir_all(app_data_root());
    fs::write(sub_scan_cache_path(&acct, &semester_id), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_sub_scan_cache(semester_id: String, account_key: Option<String>) -> Result<Option<String>, String> {
    let acct = account_key.unwrap_or_else(|| "default".to_string());
    let p = sub_scan_cache_path(&acct, &semester_id);
    if !p.exists() {
        return Ok(None);
    }
    fs::read_to_string(p).map(Some).map_err(|e| e.to_string())
}

use std::sync::atomic::AtomicU32;

static SUB_GEN_CANCEL_FLAG: AtomicBool = AtomicBool::new(false);
static SUB_GEN_CHILD_PID: AtomicU32 = AtomicU32::new(0);

#[tauri::command]
fn reset_subtitle_gen_cancel() {
    SUB_GEN_CANCEL_FLAG.store(false, Ordering::Relaxed);
}

#[tauri::command]
fn cancel_subtitle_gen() {
    SUB_GEN_CANCEL_FLAG.store(true, Ordering::Relaxed);
    let pid = SUB_GEN_CHILD_PID.swap(0, Ordering::Relaxed);
    if pid > 0 {
        #[cfg(windows)]
        {
            let mut k = Command::new("taskkill");
            k.args(["/F", "/T", "/PID", &pid.to_string()]);
            k.creation_flags(0x08000000);
            let _ = k.status();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedSubtitleInfo {
    live_id: String,
    size_bytes: u64,
    updated_at_ms: u64,
    display_label: String,
}

fn build_all_accounts_subtitle_label_map() -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let root = app_data_root();
    let store = load_accounts_store();
    let mut acct_labels = std::collections::HashMap::new();
    for a in &store.accounts {
        acct_labels.insert(sanitize_key(&a.username), a.label.clone());
        acct_labels.insert(a.id.clone(), a.label.clone());
    }
    let Ok(rd) = fs::read_dir(&root) else {
        return map;
    };
    let mut cache_files: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("courses_cache_") && n.ends_with(".json"))
                    .unwrap_or(false)
        })
        .collect();
    // Prefer account-specific files over legacy default files
    cache_files.sort_by(|a, b| {
        let sa = a.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let sb = b.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let da = sa.contains("_default_");
        let db = sb.contains("_default_");
        da.cmp(&db).then_with(|| sa.cmp(sb))
    });

    for path in cache_files {
        let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let stem = fname.trim_start_matches("courses_cache_").trim_end_matches(".json");
        let (acct_key, sem_id) = match stem.rsplit_once('_') {
            Some((a, s)) => (a, s),
            None => ("", stem),
        };
        if acct_key == "default" {
            continue;
        }
        let user_label = acct_labels
            .get(acct_key)
            .cloned()
            .unwrap_or_else(|| if acct_key.is_empty() { String::new() } else { acct_key.to_string() });
        let sem_label = match sem_id {
            "16" => "2025-2026第一学期".to_string(),
            "17" => "2025-2026第二学期".to_string(),
            "18" => "2026-2027第一学期".to_string(),
            _ => format!("学期{sem_id}"),
        };
        let Ok(raw) = fs::read_to_string(&path) else { continue };
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) else { continue };
        let Some(courses) = parsed.get("courses").and_then(|v| v.as_array()) else { continue };
        for c in courses {
            let course_name = c.get("courseName").and_then(|v| v.as_str()).unwrap_or("");
            let Some(sessions) = c.get("sessions").and_then(|v| v.as_array()) else { continue };
            for s in sessions {
                let week = s.get("week").and_then(|v| v.as_u64()).unwrap_or(0);
                let wd = s.get("weekDayLabel").and_then(|v| v.as_str()).unwrap_or("");
                let sec = s.get("sectionLabel").and_then(|v| v.as_str()).unwrap_or("");
                let user_prefix = if user_label.is_empty() { String::new() } else { format!("[{user_label}] ") };
                let val_to_str = |v: &serde_json::Value| -> Option<String> {
                    if let Some(st) = v.as_str() {
                        Some(st.to_string())
                    } else if let Some(n) = v.as_u64() {
                        Some(n.to_string())
                    } else {
                        v.as_i64().map(|n| n.to_string())
                    }
                };
                if let Some(pid) = s.get("primaryId").and_then(val_to_str) {
                    map.entry(pid).or_insert_with(|| {
                        format!("{user_prefix}{sem_label} · {course_name} · 第{week}周 {wd} {sec}").trim().to_string()
                    });
                }
                if let Some(periods) = s.get("periods").and_then(|v| v.as_array()) {
                    for p in periods {
                        if let Some(id) = p.get("id").and_then(val_to_str) {
                            let jie = p.get("jie").and_then(val_to_str).unwrap_or_default();
                            let jie_txt = if jie.is_empty() { sec.to_string() } else { format!("第{jie}节") };
                            map.entry(id).or_insert_with(|| {
                                format!("{user_prefix}{sem_label} · {course_name} · 第{week}周 {wd} {jie_txt}").trim().to_string()
                            });
                        }
                    }
                }
            }
        }
    }
    map
}

#[tauri::command]
fn list_cached_subtitles() -> Vec<CachedSubtitleInfo> {
    let dir = subtitle_cache_dir();
    let Ok(rd) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let label_map = build_all_accounts_subtitle_label_map();
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("vtt") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() < 32 {
            continue;
        }
        let live_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if live_id.is_empty() {
            continue;
        }
        let updated_at_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let display_label = label_map
            .get(&live_id)
            .cloned()
            .unwrap_or_else(|| format!("课时 {live_id}"));
        out.push(CachedSubtitleInfo {
            live_id,
            size_bytes: meta.len(),
            updated_at_ms,
            display_label,
        });
    }
    out.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    out
}

#[tauri::command]
fn delete_cached_subtitle(live_id: String) -> Result<SimpleResult, String> {
    let p = subtitle_cache_file(&live_id);
    if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("删除本地字幕失败: {e}"))?;
    }
    Ok(SimpleResult {
        ok: true,
        message: Some("已删除本地字幕缓存".to_string()),
        error: None,
    })
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgSubBatchItem {
    live_id: String,
    label: String,
    video_url: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgSubTaskError {
    live_id: String,
    label: String,
    msg: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgSubTaskStatus {
    running: bool,
    cancelled: bool,
    done: usize,
    total: usize,
    current_live_id: String,
    current_label: String,
    pct: u32,
    msg: String,
    ok_live_ids: Vec<String>,
    errors: Vec<BgSubTaskError>,
    finished_at_ms: u64,
}

static BG_SUB_STATUS: OnceLock<Mutex<BgSubTaskStatus>> = OnceLock::new();

fn bg_sub_status() -> &'static Mutex<BgSubTaskStatus> {
    BG_SUB_STATUS.get_or_init(|| Mutex::new(BgSubTaskStatus::default()))
}

fn mark_sub_scan_cache_true(acct: &str, semester_id: &str, live_id: &str) {
    let p = sub_scan_cache_path(acct, semester_id);
    let mut root: serde_json::Value = fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({ "savedAt": 0, "statusMap": {} }));
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if let Some(obj) = root.as_object_mut() {
        obj.insert("savedAt".to_string(), serde_json::json!(now_ms));
        let map = obj
            .entry("statusMap".to_string())
            .or_insert_with(|| serde_json::json!({}));
        if let Some(m) = map.as_object_mut() {
            m.insert(live_id.to_string(), serde_json::json!(true));
        }
    }
    if let Ok(s) = serde_json::to_string(&root) {
        let _ = fs::create_dir_all(app_data_root());
        let _ = fs::write(p, s);
    }
}

#[tauri::command]
fn get_bg_subtitle_status() -> BgSubTaskStatus {
    bg_sub_status().lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn clear_bg_subtitle_status() {
    if let Ok(mut g) = bg_sub_status().lock() {
        if !g.running {
            *g = BgSubTaskStatus::default();
        }
    }
}

#[tauri::command]
async fn start_bg_subtitle_batch(
    window: WebviewWindow,
    items: Vec<BgSubBatchItem>,
    semester_id: String,
    account_key: Option<String>,
) -> Result<BgSubTaskStatus, String> {
    if items.is_empty() {
        return Err("没有待生成的课次".to_string());
    }
    {
        let mut g = bg_sub_status().lock().map_err(|e| e.to_string())?;
        if g.running {
            return Ok(g.clone());
        }
        *g = BgSubTaskStatus {
            running: true,
            cancelled: false,
            done: 0,
            total: items.len(),
            current_live_id: String::new(),
            current_label: String::new(),
            pct: 0,
            msg: "正在准备后台字幕生成…".to_string(),
            ok_live_ids: Vec::new(),
            errors: Vec::new(),
            finished_at_ms: 0,
        };
    }
    SUB_GEN_CANCEL_FLAG.store(false, Ordering::Relaxed);
    let acct = account_key.unwrap_or_else(|| "default".to_string());
    let win = window.clone();
    let total = items.len();

    tauri::async_runtime::spawn(async move {
        let mut prefetched_url: Option<(String, String)> = None;
        for (idx, item) in items.iter().enumerate() {
            if SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed) {
                break;
            }
            let cur_done = idx + 1;
            {
                if let Ok(mut g) = bg_sub_status().lock() {
                    g.done = cur_done;
                    g.current_live_id = item.live_id.clone();
                    g.current_label = item.label.clone();
                    g.pct = 0;
                    g.msg = format!("正在生成 {}（{}/{}）…", item.label, cur_done, total);
                    let _ = win.emit("bg-sub-status", g.clone());
                }
            }

            // Pick video URL from explicit input or previous prefetch
            let cur_url = item.video_url.clone().or_else(|| {
                if let Some((pid, u)) = prefetched_url.take() {
                    if pid == item.live_id { Some(u) } else { None }
                } else {
                    None
                }
            });

            // Pipeline overlap: prefetch next item's MP4 URL concurrently while current transcribes
            let prefetch_handle = if idx + 1 < items.len() && !SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed) {
                let next_id = items[idx + 1].live_id.clone();
                let next_win = win.clone();
                Some(tauri::async_runtime::spawn(async move {
                    let f = fetch_mp4_urls(next_win, next_id.clone(), None).await;
                    f.urls.into_iter().next().map(|u| (next_id, u))
                }))
            } else {
                None
            };

            let res = generate_subtitle_for_live(win.clone(), item.live_id.clone(), cur_url).await;

            if let Some(h) = prefetch_handle {
                if let Ok(Some(pair)) = h.await {
                    prefetched_url = Some(pair);
                }
            }

            match res {
                Ok(_) => {
                    mark_sub_scan_cache_true(&acct, &semester_id, &item.live_id);
                    if let Ok(mut g) = bg_sub_status().lock() {
                        g.ok_live_ids.push(item.live_id.clone());
                        g.pct = 100;
                        let _ = win.emit("bg-sub-status", g.clone());
                    }
                }
                Err(err) => {
                    if err.contains("__CANCELLED__") || SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Ok(mut g) = bg_sub_status().lock() {
                        g.errors.push(BgSubTaskError {
                            live_id: item.live_id.clone(),
                            label: item.label.clone(),
                            msg: err,
                        });
                        let _ = win.emit("bg-sub-status", g.clone());
                    }
                }
            }
        }
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if let Ok(mut g) = bg_sub_status().lock() {
            g.running = false;
            g.cancelled = SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed);
            g.finished_at_ms = now_ms;
            let _ = win.emit("bg-sub-status", g.clone());
        }
    });

    Ok(get_bg_subtitle_status())
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgAiJobStatus {
    active_count: usize,
    completed_count: usize,
    last_kind: String,
    last_title: String,
    last_error: String,
    finished_at_ms: u64,
}

static BG_AI_STATUS: OnceLock<Mutex<BgAiJobStatus>> = OnceLock::new();

fn bg_ai_status() -> &'static Mutex<BgAiJobStatus> {
    BG_AI_STATUS.get_or_init(|| Mutex::new(BgAiJobStatus::default()))
}

#[tauri::command]
fn get_bg_ai_status() -> BgAiJobStatus {
    bg_ai_status().lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn clear_bg_ai_status() {
    if let Ok(mut g) = bg_ai_status().lock() {
        if g.active_count == 0 {
            *g = BgAiJobStatus::default();
        }
    }
}

#[tauri::command]
async fn start_bg_ai_single(
    window: WebviewWindow,
    system_prompt: String,
    user_prompt: String,
    stream_id: String,
    kind: String,
    course_name: String,
    title: String,
    account_key: Option<String>,
    live_ids: Option<Vec<String>>,
) -> Result<(), String> {
    {
        if let Ok(mut g) = bg_ai_status().lock() {
            g.active_count += 1;
            g.last_kind = kind.clone();
            g.last_title = title.clone();
            g.last_error.clear();
        }
    }
    let win = window.clone();
    tauri::async_runtime::spawn(async move {
        let res = run_ai_chat(win.clone(), system_prompt, user_prompt, Some(stream_id.clone())).await;
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        match res {
            Ok(content) => {
                let _ = save_ai_history(
                    kind.clone(),
                    course_name,
                    title.clone(),
                    content,
                    account_key,
                    live_ids,
                    None,
                );
                if let Ok(mut g) = bg_ai_status().lock() {
                    g.active_count = g.active_count.saturating_sub(1);
                    g.completed_count += 1;
                    g.last_kind = kind;
                    g.last_title = title;
                    g.finished_at_ms = now_ms;
                    let _ = win.emit("bg-ai-status", g.clone());
                }
            }
            Err(err) => {
                if let Ok(mut g) = bg_ai_status().lock() {
                    g.active_count = g.active_count.saturating_sub(1);
                    if !err.contains("__CANCELLED__") {
                        g.last_error = err;
                    }
                    g.finished_at_ms = now_ms;
                    let _ = win.emit("bg-ai-status", g.clone());
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn generate_subtitle_for_live(
    window: WebviewWindow,
    live_id: String,
    video_url: Option<String>,
) -> Result<SimpleResult, String> {
    if SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed) {
        return Err("__CANCELLED__".to_string());
    }
    let cfg = load_stored_subtitle_config();
    let script_path = find_extract_script()
        .map(|p| p.parent().unwrap_or_else(|| Path::new(".")).join("transcribe_subtitle.py"))
        .ok_or_else(|| "找不到 transcribe_subtitle.py".to_string())?;
    if !script_path.exists() {
        return Err(format!("找不到字幕生成脚本: {}", script_path.display()));
    }

    // Resolve MP4 URL if not provided
    let mp4_url = if let Some(u) = video_url.filter(|s| !s.is_empty()) {
        u
    } else {
        let fetched = fetch_mp4_urls(window.clone(), live_id.clone(), None).await;
        if let Some(first) = fetched.urls.into_iter().next() {
            first
        } else {
            return Err(fetched.error.unwrap_or_else(|| "未能获取该课时的视频流地址，请确认登录态有效".to_string()));
        }
    };

    let out_vtt = subtitle_cache_file(&live_id);
    let models_dir = subtitle_models_dir();
    let mode = cfg.mode.clone();
    let engine = cfg.local_engine.clone();
    let model = cfg.local_model.clone();
    let cloud_base_url = cfg.cloud_base_url.clone();
    let cloud_model = cfg.cloud_model.clone();
    let cloud_api_key = if mode == "cloud" && !cfg.encrypted_cloud_api_key.is_empty() {
        dpapi_unprotect(&cfg.encrypted_cloud_api_key).unwrap_or_default()
    } else {
        String::new()
    };

    if mode == "cloud" && cloud_api_key.is_empty() {
        return Err("请先在「设置 → 字幕生成」中填写云端 API Key".to_string());
    }

    let win = window.clone();
    let live_id_evt = live_id.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("python");
        cmd.arg("-u")
            .arg(&script_path)
            .arg(&mp4_url)
            .arg("--out-vtt")
            .arg(&out_vtt)
            .arg("--models-dir")
            .arg(&models_dir)
            .arg("--use-mirror")
            .arg("--mode")
            .arg(&mode)
            .arg("--engine")
            .arg(&engine)
            .arg("--model")
            .arg(&model)
            .arg("--json-progress")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if mode == "cloud" {
            cmd.arg("--cloud-base-url")
                .arg(&cloud_base_url)
                .arg("--cloud-model")
                .arg(&cloud_model)
                .env("XRH_SUB_CLOUD_KEY", &cloud_api_key);
        }

        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let mut child = cmd.spawn().map_err(|e| format!("启动 Python 失败: {e}"))?;
        SUB_GEN_CHILD_PID.store(child.id(), Ordering::Relaxed);
        let stderr = child.stderr.take();
        let stderr_handle = std::thread::spawn(move || {
            let mut buf = String::new();
            if let Some(se) = stderr {
                let mut r = BufReader::new(se);
                let _ = r.read_to_string(&mut buf);
            }
            buf
        });

        let mut last_err = String::new();
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if let Ok(mut val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("liveId".to_string(), serde_json::Value::String(live_id_evt.clone()));
                    }
                    if val.get("stage").and_then(|v| v.as_str()) == Some("error") {
                        last_err = val.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    }
                    let _ = win.emit("subtitle-progress", val);
                }
            }
        }

        let status = child.wait().map_err(|e| e.to_string())?;
        SUB_GEN_CHILD_PID.store(0, Ordering::Relaxed);
        let stderr_text = stderr_handle.join().unwrap_or_default();
        if SUB_GEN_CANCEL_FLAG.load(Ordering::Relaxed) {
            let _ = fs::remove_file(&out_vtt);
            return Err("__CANCELLED__".to_string());
        }
        if status.success() && out_vtt.exists() {
            Ok(SimpleResult {
                ok: true,
                message: Some("字幕生成完成并已缓存".to_string()),
                error: None,
            })
        } else {
            let msg = if !last_err.is_empty() {
                last_err
            } else {
                stderr_text.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ")
            };
            Err(if msg.is_empty() { "字幕生成失败".to_string() } else { msg })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn subtitle_models_dir() -> PathBuf {
    let dir = app_data_root().join("models");
    let _ = fs::create_dir_all(&dir);
    dir
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SubtitleEnvStatus {
    faster_whisper_installed: bool,
    has_nvidia: bool,
    cuda_libs_installed: bool,
    python_path: String,
    models_dir: String,
    downloaded_models: Vec<String>,
}

#[tauri::command]
async fn get_subtitle_env_status() -> SubtitleEnvStatus {
    tauri::async_runtime::spawn_blocking(|| {
        let models_dir = subtitle_models_dir();
        let mut downloaded_models = Vec::new();
        if let Ok(entries) = fs::read_dir(&models_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_dir() && fs::read_dir(&p).map(|mut it| it.next().is_some()).unwrap_or(false) {
                    if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                        downloaded_models.push(name.to_string());
                    }
                }
            }
        }
        downloaded_models.sort();

        // Check NVIDIA presence via nvidia-smi
        let mut nv_cmd = Command::new("nvidia-smi");
        nv_cmd.args(["--query-gpu=name", "--format=csv,noheader"]);
        #[cfg(windows)]
        nv_cmd.creation_flags(0x08000000);
        let has_nvidia = nv_cmd.output().map(|o| o.status.success() && !o.stdout.is_empty()).unwrap_or(false);

        let check_py = r#"
import sys, os, site, ctypes
from pathlib import Path
print(sys.executable)
fw = False
try:
    import faster_whisper
    fw = True
except Exception:
    pass
cuda_ok = False
if os.name == 'nt':
    roots = []
    try: roots.extend(site.getsitepackages())
    except Exception: pass
    try:
        u = site.getusersitepackages()
        if u: roots.append(u)
    except Exception: pass
    dll_handles = []
    for r in roots:
        for sub in ('cublas', 'cudnn', 'cuda_runtime', 'cuda_nvrtc'):
            b = Path(r) / 'nvidia' / sub / 'bin'
            if b.is_dir():
                try: dll_handles.append(os.add_dll_directory(str(b.resolve())))
                except Exception: pass
    try:
        ctypes.WinDLL('cublas64_12.dll')
        cuda_ok = True
    except OSError:
        cuda_ok = False
else:
    cuda_ok = True
print('FW=' + ('1' if fw else '0'))
print('CUDA=' + ('1' if cuda_ok else '0'))
"#;

        let mut cmd = Command::new("python");
        cmd.args(["-c", check_py]);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let (installed, cuda_ok, py_path) = match cmd.output() {
            Ok(out) => {
                let s = String::from_utf8_lossy(&out.stdout);
                let mut lines = s.lines();
                let exe = lines.next().unwrap_or("python").trim().to_string();
                (s.contains("FW=1"), s.contains("CUDA=1"), exe)
            }
            Err(_) => (false, false, "未找到 python".to_string()),
        };

        SubtitleEnvStatus {
            faster_whisper_installed: installed,
            has_nvidia,
            cuda_libs_installed: cuda_ok,
            python_path: py_path,
            models_dir: models_dir.display().to_string(),
            downloaded_models,
        }
    })
    .await
    .unwrap_or(SubtitleEnvStatus {
        faster_whisper_installed: false,
        has_nvidia: false,
        cuda_libs_installed: false,
        python_path: String::new(),
        models_dir: String::new(),
        downloaded_models: Vec::new(),
    })
}

#[tauri::command]
async fn install_cuda_libs(window: WebviewWindow) -> Result<SimpleResult, String> {
    let script_path = find_extract_script()
        .map(|p| p.parent().unwrap_or_else(|| Path::new(".")).join("transcribe_subtitle.py"))
        .ok_or_else(|| "找不到 transcribe_subtitle.py".to_string())?;
    let win = window.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("python");
        cmd.arg("-u")
            .arg(&script_path)
            .arg("--action")
            .arg("install-cuda-libs")
            .arg("--json-progress")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let mut child = cmd.spawn().map_err(|e| format!("启动安装失败: {e}"))?;
        let stderr = child.stderr.take();
        let stderr_handle = std::thread::spawn(move || {
            let mut buf = String::new();
            if let Some(se) = stderr {
                let mut r = BufReader::new(se);
                let _ = r.read_to_string(&mut buf);
            }
            buf
        });

        let mut last_err = String::new();
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                    if val.get("stage").and_then(|v| v.as_str()) == Some("error") {
                        last_err = val.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    }
                    let _ = win.emit("subtitle-setup-progress", val);
                }
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let stderr_text = stderr_handle.join().unwrap_or_default();
        if status.success() {
            Ok(SimpleResult {
                ok: true,
                message: Some("CUDA 12 加速库安装完成".to_string()),
                error: None,
            })
        } else {
            let msg = if !last_err.is_empty() {
                last_err
            } else {
                stderr_text.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ")
            };
            Err(if msg.is_empty() { "CUDA 加速库安装失败".to_string() } else { msg })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_subtitle_deps(window: WebviewWindow) -> Result<SimpleResult, String> {
    let win = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = win.emit(
            "subtitle-setup-progress",
            serde_json::json!({ "stage": "install", "pct": 15, "message": "正在应用内安装 faster-whisper…" }),
        );
        let mut cmd = Command::new("python");
        cmd.args([
            "-m", "pip", "install", "faster-whisper",
            "-i", "https://pypi.tuna.tsinghua.edu.cn/simple",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let out = cmd.output().map_err(|e| format!("启动 pip 失败: {e}"))?;
        if out.status.success() {
            let _ = win.emit(
                "subtitle-setup-progress",
                serde_json::json!({ "stage": "done", "pct": 100, "message": "faster-whisper 安装完成" }),
            );
            Ok(SimpleResult {
                ok: true,
                message: Some("faster-whisper 安装完成".to_string()),
                error: None,
            })
        } else {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            Err(if err.is_empty() { "安装失败".to_string() } else { err })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn download_subtitle_model(
    window: WebviewWindow,
    model: String,
    use_mirror: bool,
) -> Result<SimpleResult, String> {
    let script_path = find_extract_script()
        .map(|p| p.parent().unwrap_or_else(|| Path::new(".")).join("transcribe_subtitle.py"))
        .ok_or_else(|| "找不到 transcribe_subtitle.py".to_string())?;
    if !script_path.exists() {
        return Err(format!("找不到脚本: {}", script_path.display()));
    }
    let models_dir = subtitle_models_dir();
    let win = window.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("python");
        cmd.arg("-u")
            .arg(&script_path)
            .arg("--action")
            .arg("download-model")
            .arg("--model")
            .arg(&model)
            .arg("--models-dir")
            .arg(&models_dir)
            .arg("--json-progress")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if use_mirror {
            cmd.arg("--use-mirror");
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let mut child = cmd.spawn().map_err(|e| format!("启动下载失败: {e}"))?;
        let stderr = child.stderr.take();
        let stderr_handle = std::thread::spawn(move || {
            let mut buf = String::new();
            if let Some(se) = stderr {
                let mut r = BufReader::new(se);
                let _ = r.read_to_string(&mut buf);
            }
            buf
        });

        let mut last_err = String::new();
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                    if val.get("stage").and_then(|v| v.as_str()) == Some("error") {
                        last_err = val.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    }
                    let _ = win.emit("subtitle-setup-progress", val);
                }
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let stderr_text = stderr_handle.join().unwrap_or_default();
        if status.success() {
            Ok(SimpleResult {
                ok: true,
                message: Some("模型下载完成".to_string()),
                error: None,
            })
        } else {
            let msg = if !last_err.is_empty() {
                last_err
            } else {
                stderr_text.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ")
            };
            Err(if msg.is_empty() { "模型下载失败".to_string() } else { msg })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) & 63] as char);
        out.push(TABLE[(n >> 12) & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n & 63] as char } else { '=' });
    }
    out
}

#[tauri::command]
fn read_image_data_url(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("图片不存在".to_string());
    }
    let bytes = fs::read(&p).map_err(|e| e.to_string())?;
    let mime = match p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)))
}

// ==================== Subtitle Share Pack (.xrhsub) ====================

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SubtitlePackItem {
    live_id: String,
    course_name: String,
    #[serde(default)]
    week: u32,
    #[serde(default)]
    week_day: u32,
    #[serde(default)]
    jie: u32,
    #[serde(default)]
    date_str: String,
    #[serde(default)]
    section_label: String,
    vtt: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SubtitleSharePack {
    format: String,
    version: u32,
    semester_id: String,
    items: Vec<SubtitlePackItem>,
}

#[tauri::command]
fn export_subtitle_pack(
    suggested_name: String,
    semester_id: String,
    items: Vec<SubtitlePackItem>,
) -> Result<SimpleResult, String> {
    if items.is_empty() {
        return Err("没有可导出的字幕".to_string());
    }
    let mut loaded_items = Vec::new();
    for mut it in items {
        if it.vtt.trim().is_empty() {
            let p = subtitle_cache_file(&it.live_id);
            if p.exists() {
                if let Ok(txt) = fs::read_to_string(&p) {
                    if txt.len() > 32 {
                        it.vtt = txt;
                    }
                }
            }
        }
        if !it.vtt.trim().is_empty() {
            loaded_items.push(it);
        }
    }
    if loaded_items.is_empty() {
        return Err("所选字幕文件内容为空".to_string());
    }
    let fname = if suggested_name.ends_with(".xrhsub") {
        suggested_name
    } else {
        format!("{suggested_name}.xrhsub")
    };
    let save_path = rfd::FileDialog::new()
        .set_title("导出字幕分享包 (.xrhsub)")
        .set_file_name(&fname)
        .add_filter("西电字幕分享包", &["xrhsub", "json"])
        .save_file();
    let Some(path) = save_path else {
        return Ok(SimpleResult {
            ok: false,
            message: None,
            error: Some("cancelled".to_string()),
        });
    };
    let pack = SubtitleSharePack {
        format: "xrh-subtitle-pack".to_string(),
        version: 1,
        semester_id,
        items: loaded_items,
    };
    let json = serde_json::to_string(&pack).map_err(|e| e.to_string())?;
    fs::write(&path, json.as_bytes()).map_err(|e| format!("写入分享包失败: {e}"))?;
    Ok(SimpleResult {
        ok: true,
        message: Some(format!("已导出 {} 节字幕至：{}", pack.items.len(), path.display())),
        error: None,
    })
}

#[tauri::command]
fn pick_and_read_subtitle_pack() -> Result<Option<SubtitleSharePack>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("导入字幕分享包 (.xrhsub)")
        .add_filter("西电字幕分享包", &["xrhsub", "json"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取分享包失败: {e}"))?;
    let pack: SubtitleSharePack =
        serde_json::from_str(&raw).map_err(|e| format!("分享包格式无效: {e}"))?;
    if pack.format != "xrh-subtitle-pack" || pack.items.is_empty() {
        return Err("不是有效的西电字幕分享包文件".to_string());
    }
    Ok(Some(pack))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportSubEntry {
    live_id: String,
    vtt: String,
}

#[tauri::command]
fn import_subtitle_pack_entries(
    semester_id: String,
    account_key: Option<String>,
    entries: Vec<ImportSubEntry>,
) -> Result<SimpleResult, String> {
    let acct = account_key.unwrap_or_else(|| "default".to_string());
    let mut imported = 0usize;
    for en in entries {
        if en.live_id.trim().is_empty() || en.vtt.trim().is_empty() {
            continue;
        }
        let p = subtitle_cache_file(&en.live_id);
        fs::write(&p, en.vtt.as_bytes()).map_err(|e| format!("写入字幕失败: {e}"))?;
        mark_sub_scan_cache_true(&acct, &semester_id, &en.live_id);
        imported += 1;
    }
    Ok(SimpleResult {
        ok: true,
        message: Some(format!("已成功导入 {imported} 节字幕到本地缓存")),
        error: None,
    })
}

