#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AiHistoryItem {
    #[serde(deserialize_with = "deserialize_string_or_number")]
    id: String,
    kind: String, // "extract" | "summary"
    course_name: String,
    title: String,
    content: String,
    #[serde(deserialize_with = "deserialize_string_or_number")]
    created_at: String,
    #[serde(default, deserialize_with = "deserialize_vec_string_or_number")]
    live_ids: Vec<String>,
    #[serde(default)]
    saved_paths: Vec<String>,
}

fn backup_corrupt_ai_history(path: &PathBuf, ak: &str) -> Option<PathBuf> {
    let bak = path.with_file_name(format!("ai_history_{ak}.json.corrupt.bak"));
    match fs::copy(path, &bak) {
        Ok(_) => {
            append_log_internal(
                "WARN",
                "storage",
                "ai_history",
                &format!("检测到历史记录文件损坏，已自动备份至 {}", bak.display()),
            );
            Some(bak)
        }
        Err(e) => {
            append_log_internal(
                "ERROR",
                "storage",
                "ai_history",
                &format!("备份损坏的历史记录文件失败 ({}): {e}", path.display()),
            );
            None
        }
    }
}

fn read_ai_history_checked(ak: &str) -> Result<(Vec<AiHistoryItem>, usize), String> {
    let path = ai_history_path(ak);
    if !path.exists() {
        return Ok((Vec::new(), 0));
    }
    let raw = fs::read_to_string(&path).map_err(|e| {
        let msg = format!("读取历史记录文件失败 ({}): {e}", path.display());
        append_log_internal("ERROR", "storage", "ai_history", &msg);
        msg
    })?;
    let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
        let bak_info = backup_corrupt_ai_history(&path, ak)
            .map(|p| format!("，已自动备份至 {}", p.display()))
            .unwrap_or_default();
        let msg = format!("历史记录 JSON 解析失败 ({}): {e}{bak_info}", path.display());
        append_log_internal("ERROR", "storage", "ai_history", &msg);
        msg
    })?;
    let arr = match val {
        serde_json::Value::Array(a) => a,
        other => {
            let bak_info = backup_corrupt_ai_history(&path, ak)
                .map(|p| format!("，已自动备份至 {}", p.display()))
                .unwrap_or_default();
            let msg = format!(
                "历史记录根节点不是数组 ({})，实际为 {}{bak_info}",
                path.display(),
                match other {
                    serde_json::Value::Object(_) => "object",
                    serde_json::Value::String(_) => "string",
                    serde_json::Value::Number(_) => "number",
                    serde_json::Value::Bool(_) => "bool",
                    serde_json::Value::Null => "null",
                    serde_json::Value::Array(_) => "array",
                }
            );
            append_log_internal("ERROR", "storage", "ai_history", &msg);
            return Err(msg);
        }
    };
    let mut items = Vec::with_capacity(arr.len());
    let mut skipped = 0usize;
    for (idx, elem) in arr.into_iter().enumerate() {
        match serde_json::from_value::<AiHistoryItem>(elem) {
            Ok(it) => items.push(it),
            Err(e) => {
                skipped += 1;
                append_log_internal(
                    "ERROR",
                    "storage",
                    "ai_history",
                    &format!("第 {idx} 条历史记录格式异常，已跳过 ({}): {e}", path.display()),
                );
            }
        }
    }
    if skipped > 0 {
        append_log_internal(
            "WARN",
            "storage",
            "ai_history",
            &format!("历史记录加载完成：有效 {} 条，跳过异常 {} 条", items.len(), skipped),
        );
    }
    Ok((items, skipped))
}

fn read_ai_history(ak: &str) -> Vec<AiHistoryItem> {
    read_ai_history_checked(ak).map(|(items, _)| items).unwrap_or_default()
}

fn write_ai_history(ak: &str, items: &[AiHistoryItem]) -> Result<(), String> {
    let path = ai_history_path(ak);
    let tmp = path.with_file_name(format!("ai_history_{ak}.json.tmp"));
    let json = serde_json::to_string_pretty(items).map_err(|e| {
        let msg = format!("序列化历史记录失败: {e}");
        append_log_internal("ERROR", "storage", "ai_history", &msg);
        msg
    })?;
    fs::write(&tmp, &json).map_err(|e| {
        let msg = format!("写入历史记录临时文件失败 ({}): {e}", tmp.display());
        append_log_internal("ERROR", "storage", "ai_history", &msg);
        msg
    })?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        let msg = format!("替换历史记录文件失败 ({}): {e}", path.display());
        append_log_internal("ERROR", "storage", "ai_history", &msg);
        msg
    })?;
    Ok(())
}

#[tauri::command]
fn load_ai_history(kind: Option<String>, account_key: Option<String>) -> Vec<AiHistoryItem> {
    let ak = active_account_key(account_key);
    let items = read_ai_history(&ak);
    match kind {
        Some(k) if !k.is_empty() => items.into_iter().filter(|i| i.kind == k).collect(),
        _ => items,
    }
}

#[tauri::command]
fn save_ai_history(
    kind: String,
    course_name: String,
    title: String,
    content: String,
    account_key: Option<String>,
    live_ids: Option<Vec<String>>,
    saved_paths: Option<Vec<String>>,
) -> Result<AiHistoryItem, String> {
    let ak = active_account_key(account_key);
    let (mut items, _skipped) = read_ai_history_checked(&ak)?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let item = AiHistoryItem {
        id: format!("h_{now_ms}"),
        kind,
        course_name,
        title,
        content,
        created_at: format!("{now_ms}"),
        live_ids: live_ids.unwrap_or_default(),
        saved_paths: saved_paths.unwrap_or_default(),
    };
    items.insert(0, item.clone());
    if items.len() > 200 {
        items.truncate(200);
    }
    write_ai_history(&ak, &items)?;
    append_log_internal(
        "INFO",
        "storage",
        "ai_history",
        &format!("已保存历史记录 {}（{}），当前共 {} 条", item.id, item.title, items.len()),
    );
    Ok(item)
}

#[tauri::command]
fn rename_ai_history(id: String, title: String, account_key: Option<String>) -> Result<AiHistoryItem, String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 512 {
        return Err("历史记录名称不能为空或超过 512 字".to_string());
    }
    let ak = active_account_key(account_key);
    let (mut items, _) = read_ai_history_checked(&ak)?;
    let item = items.iter_mut().find(|i| i.id == id).ok_or_else(|| "没有找到历史记录".to_string())?;
    item.title = title.to_string();
    let updated = item.clone();
    write_ai_history(&ak, &items)?;
    Ok(updated)
}

#[tauri::command]
fn delete_ai_history(id: String, account_key: Option<String>) -> Result<(), String> {
    let ak = active_account_key(account_key);
    let (mut items, _skipped) = read_ai_history_checked(&ak)?;
    let before = items.len();
    // Physically delete any exported local .md files tied to this history record!
    for it in items.iter().filter(|i| i.id == id) {
        for p in &it.saved_paths {
            let fp = PathBuf::from(p);
            if fp.exists() && fp.is_file() {
                let _ = fs::remove_file(&fp);
            }
        }
    }
    items.retain(|i| i.id != id);
    write_ai_history(&ak, &items)?;
    append_log_internal(
        "INFO",
        "storage",
        "ai_history",
        &format!("已删除历史记录 {}，条数 {} -> {}", id, before, items.len()),
    );
    Ok(())
}

fn ai_gen_stats_path(account_key: &str) -> PathBuf {
    app_data_root().join(format!("ai_gen_stats_{}.json", sanitize_key(account_key)))
}

#[tauri::command]
fn load_ai_gen_stats(account_key: Option<String>) -> String {
    let ak = active_account_key(account_key);
    let path = ai_gen_stats_path(&ak);
    match fs::read_to_string(&path) {
        Ok(raw) => {
            if serde_json::from_str::<serde_json::Value>(&raw)
                .map(|v| v.is_object())
                .unwrap_or(false)
            {
                raw
            } else {
                "{}".to_string()
            }
        }
        Err(_) => "{}".to_string(),
    }
}

#[tauri::command]
fn save_ai_gen_stats(account_key: Option<String>, content: String) -> Result<(), String> {
    let ak = active_account_key(account_key);
    let parsed: serde_json::Value =
        serde_json::from_str(&content).map_err(|e| format!("统计 JSON 格式错误: {e}"))?;
    if !parsed.is_object() {
        return Err("统计 JSON 必须为对象".to_string());
    }
    let path = ai_gen_stats_path(&ak);
    let tmp = path.with_extension("json.tmp");
    let pretty = serde_json::to_string_pretty(&parsed).map_err(|e| e.to_string())?;
    fs::write(&tmp, pretty).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(())
}

fn record_hist_gen_stat(
    account_key: &str,
    hist_id: &str,
    elapsed_sec: f64,
    prompt_tokens: u64,
    completion_tokens: u64,
    cached_tokens: u64,
    tok_per_sec: f64,
) {
    if hist_id.is_empty() {
        return;
    }
    let ak = sanitize_key(account_key);
    let path = ai_gen_stats_path(&ak);
    let mut root: serde_json::Value = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .filter(|v: &serde_json::Value| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    if !root.get("stats").map(|v| v.is_object()).unwrap_or(false) {
        root["stats"] = serde_json::json!({});
    }
    let hit_rate = if prompt_tokens > 0 {
        ((cached_tokens as f64 / prompt_tokens as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };
    let el_round = (elapsed_sec * 10.0).round() / 10.0;
    let spd_round = if tok_per_sec > 0.0 {
        (tok_per_sec * 10.0).round() / 10.0
    } else if el_round > 0.0 && completion_tokens > 0 {
        ((completion_tokens as f64 / el_round) * 10.0).round() / 10.0
    } else {
        0.0
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    root["stats"][hist_id] = serde_json::json!({
        "elapsedSec": el_round,
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "cachedTokens": cached_tokens,
        "hitRate": hit_rate,
        "tokPerSec": spd_round,
        "createdAt": now_ms,
    });
    let tmp = path.with_extension("json.tmp");
    if let Ok(pretty) = serde_json::to_string_pretty(&root) {
        if fs::write(&tmp, pretty).is_ok() {
            let _ = fs::rename(&tmp, &path).map_err(|_| {
                let _ = fs::remove_file(&tmp);
            });
        }
    }
}

