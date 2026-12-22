// ==================== Full Background AI Batch Manager (Survives Page Navigation) ====================

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgAiCue {
    live_id: String,
    week: u32,
    #[serde(default)]
    jie: String,
    time: String,
    norm: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BgAiBatchItem {
    id: String,
    live_id: String,
    label: String,
    title: String,
    user_prompt: String,
    #[serde(default)]
    cues: Vec<BgAiCue>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BgAiBatchRequest {
    kind: String, // "extract" | "summary"
    course_name: String,
    account_key: Option<String>,
    output_mode: String, // "merge" | "per_lesson"
    system_prompt: String,
    reduce_prefix: Option<String>,
    reduce_suffix: Option<String>,
    concurrency: Option<usize>,
    items: Vec<BgAiBatchItem>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgAiUsage {
    prompt_tokens: u64,
    completion_tokens: u64,
    cached_tokens: u64,
    total_tokens: u64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgAiQueueItem {
    id: String,
    stream_id: String,
    label: String,
    status: String, // "pending" | "running" | "done" | "error" | "cancelled"
    chars: usize,
    tok_per_sec: f64,
    started_at_ms: u64,
    reasoning_md: String,
    result_md: String,
    error: String,
    usage: Option<BgAiUsage>,
    elapsed_sec: f64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgAiBatchStatus {
    running: bool,
    cancelled: bool,
    kind: String,
    course_name: String,
    output_mode: String,
    progress_text: String,
    error: String,
    queue: Vec<BgAiQueueItem>,
    result_md: String,
    saved_ids: Vec<String>,
    finished_at_ms: u64,
}

static BG_AI_EXTRACT_STATUS: OnceLock<Mutex<BgAiBatchStatus>> = OnceLock::new();
static BG_AI_SUMMARY_STATUS: OnceLock<Mutex<BgAiBatchStatus>> = OnceLock::new();
static BG_AI_EXTRACT_CANCEL: AtomicBool = AtomicBool::new(false);
static BG_AI_SUMMARY_CANCEL: AtomicBool = AtomicBool::new(false);

fn bg_ai_batch_slot(kind: &str) -> (&'static Mutex<BgAiBatchStatus>, &'static AtomicBool) {
    if kind == "summary" {
        (
            BG_AI_SUMMARY_STATUS.get_or_init(|| Mutex::new(BgAiBatchStatus::default())),
            &BG_AI_SUMMARY_CANCEL,
        )
    } else {
        (
            BG_AI_EXTRACT_STATUS.get_or_init(|| Mutex::new(BgAiBatchStatus::default())),
            &BG_AI_EXTRACT_CANCEL,
        )
    }
}

fn norm_for_match_rust(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn resolve_quote_to_cue<'a>(quote: &str, cues: &'a [BgAiCue]) -> Option<&'a BgAiCue> {
    let q_norm = norm_for_match_rust(quote);
    if q_norm.chars().count() < 3 || cues.is_empty() {
        return None;
    }
    // Pass 1: exact substring match on single cue or adjacent pair (same liveId)
    for i in 0..cues.len() {
        let c = &cues[i];
        if !c.norm.is_empty() && c.norm.contains(&q_norm) {
            return Some(c);
        }
        if i + 1 < cues.len() && cues[i + 1].live_id == c.live_id {
            let pair = format!("{}{}", c.norm, cues[i + 1].norm);
            if pair.contains(&q_norm) {
                return Some(c);
            }
        }
    }
    // Pass 2: 2-gram overlap scoring
    let q_chars: Vec<char> = q_norm.chars().collect();
    if q_chars.len() < 2 {
        return None;
    }
    let mut q_bigrams = HashSet::new();
    for w in q_chars.windows(2) {
        q_bigrams.insert(format!("{}{}", w[0], w[1]));
    }
    if q_bigrams.is_empty() {
        return None;
    }
    let mut best: Option<&BgAiCue> = None;
    let mut best_score = 0.0f64;
    for i in 0..cues.len() {
        let c = &cues[i];
        let win = if i + 1 < cues.len() && cues[i + 1].live_id == c.live_id {
            format!("{}{}", c.norm, cues[i + 1].norm)
        } else {
            c.norm.clone()
        };
        if win.is_empty() {
            continue;
        }
        let hit = q_bigrams.iter().filter(|bg| win.contains(bg.as_str())).count();
        let score = hit as f64 / q_bigrams.len() as f64;
        if score > best_score {
            best_score = score;
            best = Some(c);
        }
    }
    if best_score >= 0.35 { best } else { None }
}

fn resolve_quotes_in_md(md: &str, cues: &[BgAiCue]) -> String {
    if md.is_empty() || cues.is_empty() {
        return md.to_string();
    }
    let mut out = String::with_capacity(md.len());
    let mut rest = md;
    while let Some(pos) = rest.find("[原文") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        if let Some(close) = after.find(']') {
            let inner = &after[1..close];
            let quote = inner
                .split_once(':')
                .or_else(|| inner.split_once('：'))
                .map(|(_, q)| q.trim())
                .unwrap_or("");
            if let Some(hit) = resolve_quote_to_cue(quote, cues) {
                let jie_part = if hit.jie.is_empty() {
                    String::new()
                } else {
                    format!("第{}节", hit.jie)
                };
                out.push_str(&format!("[第{}周{} {}]", hit.week, jie_part, hit.time));
            }
            rest = &after[close + 1..];
        } else {
            out.push_str(after);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

fn is_retryable_ai_err(msg: &str) -> bool {
    let s = msg.to_lowercase();
    s.contains("429")
        || s.contains("too many requests")
        || s.contains("rate limit")
        || s.contains("10054")
        || s.contains("10060")
        || s.contains("timed out")
        || s.contains("timeout")
        || s.contains("502")
        || s.contains("503")
        || s.contains("504")
}

#[tauri::command]
fn resolve_quotes_for_md(content: String, cues: Vec<BgAiCue>) -> String {
    resolve_quotes_in_md(&content, &cues)
}

#[tauri::command]
fn update_ai_history_content(
    id: String,
    content: String,
    account_key: Option<String>,
) -> Result<AiHistoryItem, String> {
    let ak = active_account_key(account_key);
    let (mut items, _skipped) = read_ai_history_checked(&ak)?;
    let mut updated: Option<AiHistoryItem> = None;
    for it in items.iter_mut() {
        if it.id == id {
            it.content = content.clone();
            updated = Some(it.clone());
            break;
        }
    }
    let item = updated.ok_or_else(|| format!("未找到历史记录 {id}"))?;
    write_ai_history(&ak, &items)?;
    append_log_internal(
        "INFO",
        "storage",
        "ai_history",
        &format!("已更新历史记录跳转时间 {}（{}）", item.id, item.title),
    );
    Ok(item)
}

#[tauri::command]
fn get_bg_ai_batch_status(kind: String) -> BgAiBatchStatus {
    let (slot, _) = bg_ai_batch_slot(&kind);
    slot.lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn clear_bg_ai_batch_status(kind: String) {
    let (slot, _) = bg_ai_batch_slot(&kind);
    if let Ok(mut g) = slot.lock() {
        if !g.running {
            *g = BgAiBatchStatus::default();
        }
    }
}

#[tauri::command]
fn cancel_bg_ai_batch(kind: String) {
    let (slot, cancel_flag) = bg_ai_batch_slot(&kind);
    cancel_flag.store(true, Ordering::Relaxed);
    if let Ok(g) = slot.lock() {
        for q in &g.queue {
            if !q.stream_id.is_empty() {
                if let Ok(mut s) = cancelled_streams().lock() {
                    s.insert(q.stream_id.clone());
                }
            }
        }
    }
}

async fn run_ai_chat_with_retry_bg(
    win: WebviewWindow,
    kind: &str,
    idx: usize,
    system_prompt: String,
    user_prompt: String,
    stream_id: String,
) -> Result<(String, f64), String> {
    let (slot, cancel_flag) = bg_ai_batch_slot(kind);
    let max_retries = 2usize;
    for attempt in 0..=max_retries {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("__CANCELLED__".to_string());
        }
        let sid = format!("{stream_id}_a{attempt}");
        let start_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        if let Ok(mut g) = slot.lock() {
            if let Some(q) = g.queue.get_mut(idx) {
                q.stream_id = sid.clone();
                q.status = "running".to_string();
                if q.started_at_ms == 0 {
                    q.started_at_ms = start_ms;
                }
            }
            let _ = win.emit("bg-ai-batch-status", g.clone());
        }
        let t0 = std::time::Instant::now();
        match run_ai_chat(win.clone(), system_prompt.clone(), user_prompt.clone(), Some(sid)).await {
            Ok(txt) => {
                let elapsed = t0.elapsed().as_secs_f64().max(0.1);
                return Ok((txt, elapsed));
            }
            Err(err) => {
                if err.contains("__CANCELLED__") || cancel_flag.load(Ordering::Relaxed) {
                    return Err("__CANCELLED__".to_string());
                }
                if attempt < max_retries && is_retryable_ai_err(&err) {
                    let wait = if attempt == 0 { 1500 } else { 3500 };
                    std::thread::sleep(Duration::from_millis(wait));
                    continue;
                }
                append_log_internal("ERROR", "ai_batch", kind, &err);
                return Err(err);
            }
        }
    }
    Err("AI 请求重试后仍失败".to_string())
}

#[derive(Clone, Default)]
struct BgAiBatchCtx {
    course_name: String,
    account_key: Option<String>,
    system_prompt: String,
    items: Vec<BgAiBatchItem>,
}

static BG_AI_EXTRACT_CTX: OnceLock<Mutex<BgAiBatchCtx>> = OnceLock::new();
static BG_AI_SUMMARY_CTX: OnceLock<Mutex<BgAiBatchCtx>> = OnceLock::new();

fn bg_ai_ctx_slot(kind: &str) -> &'static Mutex<BgAiBatchCtx> {
    if kind == "summary" {
        BG_AI_SUMMARY_CTX.get_or_init(|| Mutex::new(BgAiBatchCtx::default()))
    } else {
        BG_AI_EXTRACT_CTX.get_or_init(|| Mutex::new(BgAiBatchCtx::default()))
    }
}

#[tauri::command]
async fn retry_bg_ai_item(
    window: WebviewWindow,
    kind: String,
    item_id: String,
) -> Result<BgAiBatchStatus, String> {
    let k = if kind == "summary" { "summary".to_string() } else { "extract".to_string() };
    let ctx = bg_ai_ctx_slot(&k).lock().map(|g| g.clone()).unwrap_or_default();
    let Some(item) = ctx.items.iter().find(|it| it.id == item_id).cloned() else {
        return Err("未找到该失败任务的原始字幕上下文，请重新勾选生成".to_string());
    };
    let (slot, cancel_flag) = bg_ai_batch_slot(&k);
    let idx_opt = slot.lock().ok().and_then(|g| g.queue.iter().position(|q| q.id == item_id));
    let Some(idx) = idx_opt else {
        return Err("任务队列中未找到该课次".to_string());
    };
    cancel_flag.store(false, Ordering::Relaxed);
    AI_CANCEL_ALL.store(false, Ordering::Relaxed);
    let sid = format!(
        "bg_{k}_retry_{}_{}",
        item_id,
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
    );
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    if let Ok(mut g) = slot.lock() {
        g.running = true;
        g.error.clear();
        if let Some(q) = g.queue.get_mut(idx) {
            q.status = "running".to_string();
            q.stream_id = sid.clone();
            q.error.clear();
            q.chars = 0;
            q.tok_per_sec = 0.0;
            q.started_at_ms = now_ms;
            q.reasoning_md.clear();
            q.result_md.clear();
        }
        let _ = window.emit("bg-ai-batch-status", g.clone());
    }
    let win = window.clone();
    let k_spawn = k.clone();
    tauri::async_runtime::spawn(async move {
        let (slot, _) = bg_ai_batch_slot(&k_spawn);
        let is_extract = k_spawn == "extract";
        match run_ai_chat_with_retry_bg(
            win.clone(),
            &k_spawn,
            idx,
            ctx.system_prompt.clone(),
            item.user_prompt.clone(),
            sid,
        )
        .await
        {
            Ok((raw, elapsed)) => {
                let resolved = if is_extract {
                    resolve_quotes_in_md(&raw, &item.cues)
                } else {
                    raw
                };
                let saved_hist_id = save_ai_history(
                    k_spawn.clone(),
                    ctx.course_name.clone(),
                    item.title.clone(),
                    resolved.clone(),
                    ctx.account_key.clone(),
                    Some(vec![item.live_id.clone()]),
                    None,
                )
                .ok()
                .map(|s| s.id);
                let mut stat_snap: Option<(f64, u64, u64, u64, f64)> = None;
                if let Ok(mut g) = slot.lock() {
                    if let Some(ref sid_saved) = saved_hist_id {
                        g.saved_ids.push(sid_saved.clone());
                    }
                    if let Some(q) = g.queue.get_mut(idx) {
                        q.status = "done".to_string();
                        q.result_md = resolved.clone();
                        q.chars = resolved.chars().count();
                        q.elapsed_sec = (elapsed * 10.0).round() / 10.0;
                        q.tok_per_sec = ((q.chars as f64 / 2.2) / elapsed.max(0.5) * 10.0).round() / 10.0;
                        stat_snap = Some((
                            q.elapsed_sec,
                            q.usage.as_ref().map(|u| u.prompt_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.completion_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.cached_tokens).unwrap_or(0),
                            q.tok_per_sec,
                        ));
                    }
                    g.running = g.queue.iter().any(|q| q.status == "running" || q.status == "pending");
                    if !g.running {
                        g.finished_at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
                    }
                    let _ = win.emit("bg-ai-batch-status", g.clone());
                }
                if let (Some(sid_saved), Some((el, pt, ct, ca, spd))) = (saved_hist_id, stat_snap) {
                    let ak_stat = ctx.account_key.as_deref().unwrap_or("default");
                    record_hist_gen_stat(ak_stat, &sid_saved, el, pt, ct, ca, spd);
                }
            }
            Err(err) => {
                if let Ok(mut g) = slot.lock() {
                    if let Some(q) = g.queue.get_mut(idx) {
                        q.status = if err.contains("__CANCELLED__") { "cancelled".to_string() } else { "error".to_string() };
                        q.error = err.clone();
                    }
                    if !err.contains("__CANCELLED__") {
                        g.error = err;
                    }
                    g.running = g.queue.iter().any(|q| q.status == "running" || q.status == "pending");
                    let _ = win.emit("bg-ai-batch-status", g.clone());
                }
            }
        }
    });
    Ok(get_bg_ai_batch_status(k))
}

#[tauri::command]
fn export_external_ai_pack(
    suggested_name: String,
    prompt_guide_md: String,
    subtitles_json: String,
    subtitles_md: String,
) -> Result<SimpleResult, String> {
    let fname = if suggested_name.ends_with(".zip") {
        suggested_name
    } else {
        format!("{suggested_name}.zip")
    };
    let save_path = rfd::FileDialog::new()
        .set_title("导出外部 AI 任务包 (.zip)")
        .set_file_name(&fname)
        .add_filter("ZIP 压缩包", &["zip"])
        .save_file();
    let Some(zip_path) = save_path else {
        return Ok(SimpleResult { ok: false, message: None, error: Some("cancelled".to_string()) });
    };
    let tmp_dir = std::env::temp_dir().join(format!(
        "xrh_ext_ai_{}",
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
    ));
    let _ = fs::create_dir_all(&tmp_dir);
    fs::write(tmp_dir.join("PROMPT_给AI的操作指南.md"), prompt_guide_md.as_bytes()).map_err(|e| e.to_string())?;
    fs::write(tmp_dir.join("subtitles.json"), subtitles_json.as_bytes()).map_err(|e| e.to_string())?;
    fs::write(tmp_dir.join("subtitles.md"), subtitles_md.as_bytes()).map_err(|e| e.to_string())?;

    let src_glob = format!("{}\\*", tmp_dir.to_string_lossy());
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &format!(
            "Compress-Archive -Path '{}' -DestinationPath '{}' -Force",
            src_glob.replace('\'', "''"),
            zip_path.to_string_lossy().replace('\'', "''")
        ),
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd.output().map_err(|e| format!("打包 ZIP 失败: {e}"))?;
    let _ = fs::remove_dir_all(&tmp_dir);
    if out.status.success() && zip_path.exists() {
        Ok(SimpleResult {
            ok: true,
            message: Some(format!("已导出外部 AI 任务包：{}", zip_path.display())),
            error: None,
        })
    } else {
        Err(format!("打包 ZIP 失败: {}", String::from_utf8_lossy(&out.stderr)))
    }
}

#[tauri::command]
fn pick_and_read_external_ai_result() -> Result<Option<serde_json::Value>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("导入外部 AI 结果包 (.xrhai.json / .json)")
        .add_filter("外部 AI 结果包", &["json", "xrhai"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取结果包失败: {e}"))?;
    let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("JSON 格式无效: {e}"))?;
    Ok(Some(val))
}

#[tauri::command]
async fn start_bg_ai_batch(
    window: WebviewWindow,
    req: BgAiBatchRequest,
) -> Result<BgAiBatchStatus, String> {
    if req.items.is_empty() {
        return Err("请至少选择一节课次".to_string());
    }
    let kind = if req.kind == "summary" {
        "summary".to_string()
    } else {
        "extract".to_string()
    };
    let (slot, cancel_flag) = bg_ai_batch_slot(&kind);
    let init_queue: Vec<BgAiQueueItem> = req
        .items
        .iter()
        .enumerate()
        .map(|(i, it)| BgAiQueueItem {
            id: it.id.clone(),
            stream_id: format!("bg_{kind}_{i}_{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
            label: it.label.clone(),
            status: "pending".to_string(),
            ..Default::default()
        })
        .collect();
    {
        let mut g = slot.lock().map_err(|e| e.to_string())?;
        if g.running {
            return Ok(g.clone());
        }
        *g = BgAiBatchStatus {
            running: true,
            cancelled: false,
            kind: kind.clone(),
            course_name: req.course_name.clone(),
            output_mode: req.output_mode.clone(),
            progress_text: format!("正在后台启动 {} 节课分析…", req.items.len()),
            error: String::new(),
            queue: init_queue.clone(),
            result_md: String::new(),
            saved_ids: Vec::new(),
            finished_at_ms: 0,
        };
    }
    cancel_flag.store(false, Ordering::Relaxed);
    AI_CANCEL_ALL.store(false, Ordering::Relaxed);
    if let Ok(mut c) = bg_ai_ctx_slot(&kind).lock() {
        *c = BgAiBatchCtx {
            course_name: req.course_name.clone(),
            account_key: req.account_key.clone(),
            system_prompt: req.system_prompt.clone(),
            items: req.items.clone(),
        };
    }
    let win = window.clone();
    let kind_ret = kind.clone();

    tauri::async_runtime::spawn(async move {
        let (slot, cancel_flag) = bg_ai_batch_slot(&kind);
        let cfg = load_stored_ai_config();
        let conc = req
            .concurrency
            .unwrap_or_else(|| normalize_ai_concurrency(cfg.concurrency) as usize)
            .clamp(1, 5)
            .min(req.items.len());
        let is_per_lesson = req.output_mode == "per_lesson" && req.items.len() > 1;
        let is_extract = kind == "extract";
        let all_cues: Vec<BgAiCue> = req.items.iter().flat_map(|it| it.cues.clone()).collect();
        let total = req.items.len();
        let done_ctr = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let next_idx = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let outputs: std::sync::Arc<Mutex<Vec<Option<(BgAiBatchItem, String)>>>> =
            std::sync::Arc::new(Mutex::new(vec![None; total]));

        let mut handles = Vec::new();
        for _ in 0..conc {
            let win_c = win.clone();
            let kind_c = kind.clone();
            let items_c = req.items.clone();
            let sys_c = req.system_prompt.clone();
            let course_c = req.course_name.clone();
            let ak_c = req.account_key.clone();
            let init_q = init_queue.clone();
            let done_c = done_ctr.clone();
            let next_c = next_idx.clone();
            let out_c = outputs.clone();
            handles.push(tauri::async_runtime::spawn(async move {
                let (slot, cancel_flag) = bg_ai_batch_slot(&kind_c);
                loop {
                    let i = next_c.fetch_add(1, Ordering::Relaxed);
                    if i >= total {
                        break;
                    }
                    if cancel_flag.load(Ordering::Relaxed) {
                        if let Ok(mut g) = slot.lock() {
                            if let Some(q) = g.queue.get_mut(i) {
                                q.status = "cancelled".to_string();
                            }
                        }
                        break;
                    }
                    let it = &items_c[i];
                    let sid = init_q[i].stream_id.clone();
                    match run_ai_chat_with_retry_bg(
                        win_c.clone(),
                        &kind_c,
                        i,
                        sys_c.clone(),
                        it.user_prompt.clone(),
                        sid,
                    )
                    .await
                    {
                        Ok((raw, elapsed)) => {
                            let resolved = if is_extract {
                                resolve_quotes_in_md(&raw, &it.cues)
                            } else {
                                raw
                            };
                            let d = done_c.fetch_add(1, Ordering::Relaxed) + 1;
                            let saved_hist_id = if is_per_lesson || total == 1 {
                                save_ai_history(
                                    kind_c.clone(),
                                    course_c.clone(),
                                    it.title.clone(),
                                    resolved.clone(),
                                    ak_c.clone(),
                                    Some(vec![it.live_id.clone()]),
                                    None,
                                )
                                .ok()
                                .map(|s| s.id)
                            } else {
                                None
                            };
                            if let Ok(mut m) = out_c.lock() {
                                m[i] = Some((it.clone(), resolved.clone()));
                            }
                            let mut stat_snap: Option<(f64, u64, u64, u64, f64)> = None;
                            if let Ok(mut g) = slot.lock() {
                                if let Some(ref sid_saved) = saved_hist_id {
                                    g.saved_ids.push(sid_saved.clone());
                                }
                                if let Some(q) = g.queue.get_mut(i) {
                                    q.status = "done".to_string();
                                    q.result_md = resolved;
                                    q.chars = q.result_md.chars().count();
                                    q.elapsed_sec = (elapsed * 10.0).round() / 10.0;
                                    q.tok_per_sec = ((q.chars as f64 / 1.55) / elapsed.max(0.2) * 10.0).round() / 10.0;
                                    stat_snap = Some((
                            q.elapsed_sec,
                            q.usage.as_ref().map(|u| u.prompt_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.completion_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.cached_tokens).unwrap_or(0),
                            q.tok_per_sec,
                        ));
                                }
                                g.progress_text = format!("已完成 {d} / {total} 节（并发 {conc}）…");
                                let _ = win_c.emit("bg-ai-batch-status", g.clone());
                            }
                            if let (Some(sid_saved), Some((el, pt, ct, ca, spd))) = (saved_hist_id, stat_snap) {
                                let ak_stat = ak_c.as_deref().unwrap_or("default");
                                record_hist_gen_stat(ak_stat, &sid_saved, el, pt, ct, ca, spd);
                            }
                        }
                        Err(err) => {
                            if let Ok(mut g) = slot.lock() {
                                if let Some(q) = g.queue.get_mut(i) {
                                    q.status = if err.contains("__CANCELLED__") {
                                        "cancelled".to_string()
                                    } else {
                                        "error".to_string()
                                    };
                                    q.error = err;
                                }
                                let _ = win_c.emit("bg-ai-batch-status", g.clone());
                            }
                        }
                    }
                }
            }));
        }

        for h in handles {
            let _ = h.await;
        }

        let cancelled = cancel_flag.load(Ordering::Relaxed);
        let ok_list: Vec<(BgAiBatchItem, String)> = outputs
            .lock()
            .map(|v| v.iter().filter_map(|x| x.clone()).collect())
            .unwrap_or_default();

        if !cancelled && !ok_list.is_empty() {
            if total == 1 {
                let final_md = ok_list[0].1.clone();
                if let Ok(mut g) = slot.lock() {
                    g.result_md = final_md;
                }
            } else if is_per_lesson {
                let combined = ok_list
                    .iter()
                    .map(|(it, md)| format!("# {}\n\n{}", it.label, md))
                    .collect::<Vec<_>>()
                    .join("\n\n---\n\n");
                if let Ok(mut g) = slot.lock() {
                    g.result_md = combined;
                }
            } else {
                // Merge mode: Reduce phase!
                let reduce_idx = {
                    let mut g = slot.lock().unwrap();
                    let rid = g.queue.len();
                    g.queue.push(BgAiQueueItem {
                        id: "reduce".to_string(),
                        stream_id: format!("bg_{kind}_reduce_{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
                        label: "汇总合并".to_string(),
                        status: "pending".to_string(),
                        ..Default::default()
                    });
                    g.progress_text = format!("正在合并汇总全部 {} 节…", ok_list.len());
                    let _ = win.emit("bg-ai-batch-status", g.clone());
                    rid
                };
                let joined = ok_list
                    .iter()
                    .map(|(it, md)| format!("=== {} ===\n{}", it.label, md))
                    .collect::<Vec<_>>()
                    .join("\n\n---\n\n");
                let reduce_prompt = format!(
                    "{}\n\n{}\n\n{}",
                    req.reduce_prefix.unwrap_or_default(),
                    joined,
                    req.reduce_suffix.unwrap_or_default()
                );
                let sid = slot
                    .lock()
                    .ok()
                    .and_then(|g| g.queue.get(reduce_idx).map(|q| q.stream_id.clone()))
                    .unwrap_or_else(|| format!("bg_{kind}_reduce"));
                match run_ai_chat_with_retry_bg(
                    win.clone(),
                    &kind,
                    reduce_idx,
                    req.system_prompt.clone(),
                    reduce_prompt,
                    sid,
                )
                .await
                {
                    Ok((raw_merged, elapsed)) => {
                        let merged = if is_extract {
                            resolve_quotes_in_md(&raw_merged, &all_cues)
                        } else {
                            raw_merged
                        };
                        let title = format!(
                            "{} · {} 节{}",
                            req.course_name,
                            ok_list.len(),
                            if is_extract { "要点" } else { "完整总结" }
                        );
                        let live_ids: Vec<String> = ok_list.iter().map(|(it, _)| it.live_id.clone()).collect();
                        let saved_id = save_ai_history(
                            kind.clone(),
                            req.course_name.clone(),
                            title,
                            merged.clone(),
                            req.account_key.clone(),
                            Some(live_ids),
                            None,
                        )
                        .ok()
                        .map(|s| s.id);
                        let mut stat_snap: Option<(f64, u64, u64, u64, f64)> = None;
                        if let Ok(mut g) = slot.lock() {
                            if let Some(ref id) = saved_id {
                                g.saved_ids.push(id.clone());
                            }
                            if let Some(q) = g.queue.get_mut(reduce_idx) {
                                q.status = "done".to_string();
                                q.result_md = merged.clone();
                                q.chars = merged.chars().count();
                                q.elapsed_sec = (elapsed * 10.0).round() / 10.0;
                                stat_snap = Some((
                            q.elapsed_sec,
                            q.usage.as_ref().map(|u| u.prompt_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.completion_tokens).unwrap_or(0),
                            q.usage.as_ref().map(|u| u.cached_tokens).unwrap_or(0),
                            q.tok_per_sec,
                        ));
                            }
                            g.result_md = merged;
                        }
                        if let (Some(id), Some((el, pt, ct, ca, spd))) = (saved_id, stat_snap) {
                            let ak_stat = req.account_key.as_deref().unwrap_or("default");
                            record_hist_gen_stat(ak_stat, &id, el, pt, ct, ca, spd);
                        }
                    }
                    Err(err) => {
                        if let Ok(mut g) = slot.lock() {
                            if !err.contains("__CANCELLED__") {
                                g.error = err.clone();
                            }
                            if let Some(q) = g.queue.get_mut(reduce_idx) {
                                q.status = "error".to_string();
                                q.error = err;
                            }
                        }
                    }
                }
            }
        } else if !cancelled && ok_list.is_empty() {
            if let Ok(mut g) = slot.lock() {
                g.error = g
                    .queue
                    .iter()
                    .find(|q| !q.error.is_empty())
                    .map(|q| q.error.clone())
                    .unwrap_or_else(|| "所有课次均生成失败".to_string());
            }
        }

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if let Ok(mut g) = slot.lock() {
            g.running = false;
            g.cancelled = cancel_flag.load(Ordering::Relaxed);
            g.progress_text = String::new();
            g.finished_at_ms = now_ms;
            let _ = win.emit("bg-ai-batch-status", g.clone());
        }
    });

    Ok(get_bg_ai_batch_status(kind_ret))
}
