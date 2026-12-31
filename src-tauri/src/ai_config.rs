// ==================== AI Config, Models, Chat & History ====================

#[derive(Serialize, Deserialize, Default)]
struct StoredAiConfig {
    base_url: String,
    model: String,
    encrypted_api_key: String,
    #[serde(default)]
    concurrency: Option<u32>,
    #[serde(default)]
    reasoning_effort: Option<String>,
    #[serde(default)]
    vision_follow_text: Option<bool>,
    #[serde(default)]
    vision_base_url: Option<String>,
    #[serde(default)]
    vision_model: Option<String>,
    #[serde(default)]
    encrypted_vision_api_key: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiConfigResponse {
    base_url: String,
    model: String,
    has_api_key: bool,
    concurrency: u32,
    reasoning_effort: String,
    vision_follow_text: bool,
    vision_base_url: String,
    vision_model: String,
    has_vision_api_key: bool,
}

fn load_stored_ai_config() -> StoredAiConfig {
    read_json_logged(&ai_config_path(), "ai_config")
}

fn normalize_ai_concurrency(val: Option<u32>) -> u32 {
    match val.unwrap_or(3) {
        1 => 1,
        2 => 2,
        5 => 5,
        _ => 3,
    }
}

fn normalize_reasoning_effort(val: Option<&str>) -> String {
    match val.unwrap_or("default").trim() {
        "low" => "low".to_string(),
        "off" => "off".to_string(),
        _ => "default".to_string(),
    }
}

#[tauri::command]
fn get_ai_config() -> AiConfigResponse {
    let cfg = load_stored_ai_config();
    AiConfigResponse {
        base_url: if cfg.base_url.is_empty() {
            "https://api.deepseek.com/v1".to_string()
        } else {
            cfg.base_url
        },
        model: cfg.model,
        has_api_key: !cfg.encrypted_api_key.is_empty(),
        concurrency: normalize_ai_concurrency(cfg.concurrency),
        reasoning_effort: normalize_reasoning_effort(cfg.reasoning_effort.as_deref()),
        vision_follow_text: cfg.vision_follow_text.unwrap_or(true),
        vision_base_url: cfg.vision_base_url.unwrap_or_default(),
        vision_model: cfg.vision_model.unwrap_or_default(),
        has_vision_api_key: cfg
            .encrypted_vision_api_key
            .as_deref()
            .map(|s| !s.is_empty())
            .unwrap_or(false),
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn save_ai_config(
    base_url: String,
    model: String,
    api_key: Option<String>,
    concurrency: Option<u32>,
    reasoning_effort: Option<String>,
    vision_follow_text: Option<bool>,
    vision_base_url: Option<String>,
    vision_model: Option<String>,
    vision_api_key: Option<String>,
) -> Result<(), String> {
    let mut cfg = load_stored_ai_config();
    cfg.base_url = base_url.trim().trim_end_matches('/').to_string();
    cfg.model = model.trim().to_string();
    if let Some(k) = api_key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        cfg.encrypted_api_key = dpapi_protect(&k)?;
    }
    if concurrency.is_some() {
        cfg.concurrency = Some(normalize_ai_concurrency(concurrency));
    }
    if let Some(eff) = reasoning_effort {
        cfg.reasoning_effort = Some(normalize_reasoning_effort(Some(&eff)));
    }
    if let Some(follow) = vision_follow_text {
        cfg.vision_follow_text = Some(follow);
    }
    if let Some(vb) = vision_base_url {
        cfg.vision_base_url = Some(vb.trim().trim_end_matches('/').to_string());
    }
    if let Some(vm) = vision_model {
        cfg.vision_model = Some(vm.trim().to_string());
    }
    if let Some(vk) = vision_api_key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        cfg.encrypted_vision_api_key = Some(dpapi_protect(&vk)?);
    }
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(ai_config_path(), json).map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_ai_models(
    base_url: String,
    api_key: Option<String>,
) -> Result<Vec<String>, String> {
    let clean_base = base_url.trim().trim_end_matches('/').to_string();
    if clean_base.is_empty() {
        return Err("请先填写 API Base URL".to_string());
    }
    let stored = load_stored_ai_config();
    let key = api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if stored.encrypted_api_key.is_empty() {
                None
            } else {
                dpapi_unprotect(&stored.encrypted_api_key).ok()
            }
        })
        .unwrap_or_default();

    let url = format!("{clean_base}/models");
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .build();
        let mut req = agent.get(&url);
        if !key.is_empty() {
            req = req.set("Authorization", &format!("Bearer {key}"));
        }
        let resp = req.call().map_err(|e| format!("获取模型列表失败: {e}"))?;
        let text = resp.into_string().map_err(|e| format!("读取响应失败: {e}"))?;
        let val: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("解析响应失败: {e}"))?;
        let mut models: Vec<String> = val
            .get("data")
            .and_then(|d| d.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.get("id").and_then(|id| id.as_str()).map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        models.sort();
        models.dedup();
        Ok(models)
    })
    .await
    .map_err(|e| e.to_string())?
}

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

static AI_CANCEL_ALL: AtomicBool = AtomicBool::new(false);
static AI_CANCELLED_STREAMS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn cancelled_streams() -> &'static Mutex<HashSet<String>> {
    AI_CANCELLED_STREAMS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_ai_cancelled(stream_id: &str) -> bool {
    if AI_CANCEL_ALL.load(Ordering::Relaxed) {
        return true;
    }
    if stream_id.is_empty() {
        return false;
    }
    cancelled_streams()
        .lock()
        .map(|s| s.contains(stream_id))
        .unwrap_or(false)
}

fn clear_stream_cancel(stream_id: &str) {
    if !stream_id.is_empty() {
        if let Ok(mut s) = cancelled_streams().lock() {
            s.remove(stream_id);
        }
    }
}

#[tauri::command]
fn cancel_ai_chat(stream_id: Option<String>) {
    match stream_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(sid) => {
            if let Ok(mut s) = cancelled_streams().lock() {
                s.insert(sid);
            }
        }
        None => {
            AI_CANCEL_ALL.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
fn reset_ai_cancel() {
    AI_CANCEL_ALL.store(false, Ordering::Relaxed);
    if let Ok(mut s) = cancelled_streams().lock() {
        s.clear();
    }
}

#[tauri::command]
async fn run_ai_chat(
    window: WebviewWindow,
    system_prompt: String,
    user_prompt: String,
    stream_id: Option<String>,
) -> Result<String, String> {
    let sid = stream_id.unwrap_or_default();
    clear_stream_cancel(&sid);
    let cfg = load_stored_ai_config();
    let base_url = cfg.base_url.trim().trim_end_matches('/').to_string();
    let model = cfg.model.trim().to_string();
    if base_url.is_empty() || model.is_empty() {
        return Err("请先在左下角「设置 → AI 模型配置」中填写 Base URL 和模型名称".to_string());
    }
    let key = if cfg.encrypted_api_key.is_empty() {
        String::new()
    } else {
        dpapi_unprotect(&cfg.encrypted_api_key).unwrap_or_default()
    };

    let url = format!("{base_url}/chat/completions");
    let effort = normalize_reasoning_effort(cfg.reasoning_effort.as_deref());
    let ppt_detail = system_prompt.contains("PPT 对照详细讲解");
    let official_deepseek = base_url == "https://api.deepseek.com" || base_url.starts_with("https://api.deepseek.com/");
    let long_ppt_output = ppt_detail && official_deepseek;
    let mut body = serde_json::json!({
        "model": model,
        "temperature": 0.2,
        "stream": true,
        "stream_options": { "include_usage": true },
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]
    });
    if long_ppt_output {
        body["max_tokens"] = serde_json::json!(if effort == "off" { 32768 } else { 98304 });
    }
    if effort == "low" {
        body["reasoning_effort"] = serde_json::json!("low");
    } else if effort == "off" {
        body["reasoning_effort"] = serde_json::json!("none");
    }
    let win = window.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(12))
            .timeout_read(Duration::from_secs(180))
            .timeout(Duration::from_secs(if long_ppt_output { 1800 } else { 300 }))
            .build();
        let send_once = |payload: &serde_json::Value| -> Result<ureq::Response, ureq::Error> {
            let mut req = agent
                .post(&url)
                .set("Content-Type", "application/json")
                .set("Accept", "text/event-stream");
            if !key.is_empty() {
                req = req.set("Authorization", &format!("Bearer {key}"));
            }
            let body_str = serde_json::to_string(payload).unwrap_or_default();
            req.send_string(&body_str)
        };
        let resp = match send_once(&body) {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) if code == 400 && effort != "default" => {
                // Retry once without provider-specific reasoning_effort / using thinking.disabled
                let err_txt = r.into_string().unwrap_or_default();
                let low_err = err_txt.to_lowercase();
                if low_err.contains("reasoning") || low_err.contains("thinking") || low_err.contains("unknown") || low_err.contains("invalid") {
                    if let Some(obj) = body.as_object_mut() {
                        obj.remove("reasoning_effort");
                        if effort == "off" {
                            obj.insert("thinking".to_string(), serde_json::json!({ "type": "disabled" }));
                        }
                    }
                    match send_once(&body) {
                        Ok(r2) => r2,
                        Err(_) => {
                            if let Some(obj) = body.as_object_mut() {
                                obj.remove("thinking");
                            }
                            send_once(&body).map_err(|e2| format!("AI 请求失败: {e2}"))?
                        }
                    }
                } else {
                    return Err(format!("AI 请求失败 ({code}): {err_txt}"));
                }
            }
            Err(e) => {
                let s = e.to_string();
                return Err(if s.contains("10060") || s.to_lowercase().contains("timed out") {
                    "AI 请求超时（对方未在时限内响应），建议减少单次勾选的课次数或检查网络后重试".to_string()
                } else {
                    format!("AI 请求失败: {s}")
                });
            }
        };

        let content_type = resp.content_type().to_lowercase();
        let mut full_content = String::new();
        let mut usage_json = serde_json::Value::Null;

        let extract_usage = |val: &serde_json::Value| -> Option<serde_json::Value> {
            let u = val.get("usage")?;
            if u.is_null() {
                return None;
            }
            let prompt = u.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let completion = u.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cached = u
                .pointer("/prompt_tokens_details/cached_tokens")
                .or_else(|| u.get("prompt_cache_hit_tokens"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let total = u.get("total_tokens").and_then(|v| v.as_u64()).unwrap_or(prompt + completion);
            Some(serde_json::json!({
                "promptTokens": prompt,
                "completionTokens": completion,
                "cachedTokens": cached,
                "totalTokens": total,
            }))
        };

        if content_type.contains("text/event-stream") || content_type.contains("octet-stream") {
            let reader = BufReader::new(resp.into_reader());
            for line_res in reader.lines() {
                if is_ai_cancelled(&sid) {
                    clear_stream_cancel(&sid);
                    let _ = win.emit(
                        "ai-stream-delta",
                        serde_json::json!({ "streamId": sid, "delta": "", "done": true, "cancelled": true }),
                    );
                    return Err("__CANCELLED__".to_string());
                }
                let line = line_res.map_err(|e| {
                    let s = e.to_string();
                    if s.contains("10060") || s.to_lowercase().contains("timed out") {
                        "流式读取超时（对方连接长时间无新数据）".to_string()
                    } else {
                        format!("读取 AI 流式响应失败: {s}")
                    }
                })?;
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with(':') {
                    continue;
                }
                let data = if let Some(d) = trimmed.strip_prefix("data:") {
                    d.trim()
                } else {
                    continue;
                };
                if data == "[DONE]" {
                    break;
                }
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(data) {
                    if let Some(u) = extract_usage(&val) {
                        usage_json = u;
                    }
                    if let Some(reason) = val.pointer("/choices/0/delta/reasoning_content").and_then(|c| c.as_str()) {
                        if !reason.is_empty() {
                            let _ = win.emit(
                                "ai-stream-delta",
                                serde_json::json!({ "streamId": sid, "delta": "", "reasoning": reason, "done": false }),
                            );
                        }
                    }
                    if let Some(delta) = val.pointer("/choices/0/delta/content").and_then(|c| c.as_str()) {
                        if !delta.is_empty() {
                            full_content.push_str(delta);
                            let _ = win.emit(
                                "ai-stream-delta",
                                serde_json::json!({ "streamId": sid, "delta": delta, "done": false }),
                            );
                        }
                    } else if let Some(msg) = val.pointer("/choices/0/message/content").and_then(|c| c.as_str()) {
                        if !msg.is_empty() && full_content.is_empty() {
                            full_content.push_str(msg);
                            let _ = win.emit(
                                "ai-stream-delta",
                                serde_json::json!({ "streamId": sid, "delta": msg, "done": false }),
                            );
                        }
                    }
                }
            }
        } else {
            // Fallback for non-streaming endpoints that ignore `stream: true`
            let text = resp.into_string().map_err(|e| format!("读取 AI 响应失败: {e}"))?;
            // Some providers send SSE lines with text/plain or application/json header
            if text.contains("data:") {
                for line in text.lines() {
                    let trimmed = line.trim();
                    if let Some(data) = trimmed.strip_prefix("data:") {
                        let data = data.trim();
                        if data == "[DONE]" { break; }
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(data) {
                            if let Some(delta) = val.pointer("/choices/0/delta/content").and_then(|c| c.as_str()) {
                                full_content.push_str(delta);
                            }
                        }
                    }
                }
            }
            if full_content.is_empty() {
                let val: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("解析 AI 响应失败: {e}"))?;
                if let Some(u) = extract_usage(&val) {
                    usage_json = u;
                }
                full_content = val
                    .pointer("/choices/0/message/content")
                    .and_then(|c| c.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            if !full_content.is_empty() {
                let _ = win.emit(
                    "ai-stream-delta",
                    serde_json::json!({ "streamId": sid, "delta": full_content, "done": false }),
                );
            }
        }

        let _ = win.emit(
            "ai-stream-delta",
            serde_json::json!({ "streamId": sid, "delta": "", "done": true, "usage": usage_json }),
        );
        if !usage_json.is_null() {
            let p_tok = usage_json.get("promptTokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let c_tok = usage_json.get("completionTokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let ca_tok = usage_json.get("cachedTokens").and_then(|v| v.as_u64()).unwrap_or(0);
            if p_tok > 0 || c_tok > 0 {
                let kind_lbl = if sid.contains("sum") { "text_summary" } else { "text_extract" };
                record_ai_usage(kind_lbl, &model, p_tok, c_tok, ca_tok, 0, 0);
            }
        }
        if full_content.trim().is_empty() {
            Err("AI 返回内容为空".to_string())
        } else {
            Ok(full_content)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn deserialize_string_or_number<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = serde_json::Value::deserialize(deserializer)?;
    match val {
        serde_json::Value::String(s) => Ok(s),
        serde_json::Value::Number(n) => Ok(n.to_string()),
        other => Err(serde::de::Error::custom(format!("expected string or number, got {other}"))),
    }
}

fn deserialize_vec_string_or_number<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = serde_json::Value::deserialize(deserializer)?;
    match val {
        serde_json::Value::Array(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            for elem in arr {
                match elem {
                    serde_json::Value::String(s) => out.push(s),
                    serde_json::Value::Number(n) => out.push(n.to_string()),
                    other => {
                        return Err(serde::de::Error::custom(format!(
                            "expected string or number in array, got {other}"
                        )))
                    }
                }
            }
            Ok(out)
        }
        serde_json::Value::Null => Ok(Vec::new()),
        other => Err(serde::de::Error::custom(format!("expected array, got {other}"))),
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct AiUsageEntry {
    id: String,
    kind: String, // "text_extract" | "text_summary" | "vision_ppt"
    model: String,
    prompt_tokens: u64,
    completion_tokens: u64,
    cached_tokens: u64,
    image_count: u64,
    duration_ms: u64,
    created_at_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PricingTier {
    input: f64,  // per 1M tokens
    output: f64, // per 1M tokens
    cached: f64, // per 1M tokens
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ModelPricingConfig {
    currency: String, // "CNY" | "USD"
    peak: PricingTier,
    off_peak_enabled: bool,
    off_peak_start: String, // "HH:MM"
    off_peak_end: String,   // "HH:MM"
    off_peak: PricingTier,
}

impl Default for ModelPricingConfig {
    fn default() -> Self {
        Self {
            currency: "CNY".to_string(),
            peak: PricingTier { input: 2.0, output: 8.0, cached: 0.5 },
            off_peak_enabled: false,
            off_peak_start: "00:30".to_string(),
            off_peak_end: "08:30".to_string(),
            off_peak: PricingTier { input: 1.0, output: 4.0, cached: 0.25 },
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AiPricingConfig {
    text: ModelPricingConfig,
    vision: ModelPricingConfig,
    #[serde(default)]
    vision_follow_text: Option<bool>,
}

impl Default for AiPricingConfig {
    fn default() -> Self {
        Self {
            text: ModelPricingConfig::default(),
            vision: ModelPricingConfig::default(),
            vision_follow_text: Some(true),
        }
    }
}

fn ai_usage_stats_path() -> PathBuf {
    app_data_root().join("ai_usage_stats.json")
}

fn ai_pricing_config_path() -> PathBuf {
    app_data_root().join("ai_pricing_config.json")
}

fn usage_stats_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn record_ai_usage(
    kind: &str,
    model: &str,
    prompt_tokens: u64,
    completion_tokens: u64,
    cached_tokens: u64,
    image_count: u64,
    duration_ms: u64,
) {
    let _guard = usage_stats_lock().lock();
    let mut list: Vec<AiUsageEntry> = read_json_logged(&ai_usage_stats_path(), "ai_usage_stats");
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    list.insert(
        0,
        AiUsageEntry {
            id: format!("u_{now_ms}_{}", list.len()),
            kind: kind.to_string(),
            model: model.to_string(),
            prompt_tokens,
            completion_tokens,
            cached_tokens,
            image_count,
            duration_ms,
            created_at_ms: now_ms,
        },
    );
    if list.len() > 2000 {
        list.truncate(2000);
    }
    if let Ok(json) = serde_json::to_string_pretty(&list) {
        let _ = fs::write(ai_usage_stats_path(), json);
    }
}

#[tauri::command]
fn get_ai_usage_stats() -> Vec<AiUsageEntry> {
    read_json_logged(&ai_usage_stats_path(), "ai_usage_stats")
}

#[tauri::command]
fn clear_ai_usage_stats() -> Result<(), String> {
    let _guard = usage_stats_lock().lock();
    let p = ai_usage_stats_path();
    if p.exists() {
        fs::write(&p, "[]").map_err(|e| e.to_string())?;
    }
    append_log_internal("INFO", "usage", "clear", "已清空 AI 用量统计");
    Ok(())
}

#[tauri::command]
fn get_ai_pricing_config() -> AiPricingConfig {
    let p = ai_pricing_config_path();
    if p.exists() {
        read_json_logged(&p, "ai_pricing_config")
    } else {
        AiPricingConfig::default()
    }
}

#[tauri::command]
fn save_ai_pricing_config(config: AiPricingConfig) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(ai_pricing_config_path(), json).map_err(|e| e.to_string())
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct AiPptFilterUsage {
    model: String,
    image_count: usize,
    prompt_tokens: u64,
    completion_tokens: u64,
    cached_tokens: u64,
    duration_ms: u64,
}

