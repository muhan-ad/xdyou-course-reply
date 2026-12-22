// ==================== Directories & File Save ====================

#[tauri::command]
fn get_default_save_dir() -> String {
    fs::read_to_string(last_dir_file_path())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn set_default_save_dir(dir: String) -> Result<String, String> {
    let trimmed = dir.trim().to_string();
    if trimmed.is_empty() {
        let p = last_dir_file_path();
        if p.exists() {
            let _ = fs::remove_file(p);
        }
        return Ok(String::new());
    }
    let p = PathBuf::from(&trimmed);
    if !p.exists() {
        fs::create_dir_all(&p).map_err(|e| format!("无法创建目录: {e}"))?;
    }
    fs::write(last_dir_file_path(), trimmed.as_bytes()).map_err(|e| e.to_string())?;
    Ok(trimmed)
}

#[tauri::command]
fn pick_default_save_dir() -> Option<String> {
    let mut dialog = rfd::FileDialog::new().set_title("选择默认保存文件夹");
    if let Ok(saved) = fs::read_to_string(last_dir_file_path()) {
        let p = PathBuf::from(saved.trim());
        if p.exists() {
            dialog = dialog.set_directory(p);
        }
    }
    let picked = dialog.pick_folder()?;
    let s = picked.to_string_lossy().to_string();
    let _ = fs::write(last_dir_file_path(), s.as_bytes());
    Some(s)
}

fn read_json_logged<T: serde::de::DeserializeOwned + Default>(path: &PathBuf, label: &str) -> T {
    if !path.exists() {
        return T::default();
    }
    let raw = match fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) => {
            append_log_internal("ERROR", "storage", label, &format!("读取文件失败 ({}): {e}", path.display()));
            return T::default();
        }
    };
    match serde_json::from_str::<T>(&raw) {
        Ok(v) => v,
        Err(e) => {
            append_log_internal("ERROR", "storage", label, &format!("JSON 解析失败 ({}): {e}", path.display()));
            T::default()
        }
    }
}

fn load_course_ppt_dirs_map() -> BTreeMap<String, String> {
    read_json_logged(&course_ppt_dirs_path(), "course_ppt_dirs")
}

fn save_course_ppt_dirs_map(map: &BTreeMap<String, String>) {
    if let Ok(json) = serde_json::to_string_pretty(map) {
        let _ = fs::write(course_ppt_dirs_path(), json);
    }
}

#[tauri::command]
fn get_course_ppt_dir(course_name: String) -> String {
    let map = load_course_ppt_dirs_map();
    if let Some(d) = map.get(course_name.trim()) {
        if !d.trim().is_empty() {
            return d.clone();
        }
    }
    let global = get_default_save_dir();
    if !global.is_empty() {
        return global;
    }
    dirs_fallback_downloads().to_string_lossy().to_string()
}

#[tauri::command]
fn set_course_ppt_dir(course_name: String, dir: String) -> Result<String, String> {
    let mut map = load_course_ppt_dirs_map();
    let key = course_name.trim().to_string();
    let val = dir.trim().to_string();
    if val.is_empty() {
        map.remove(&key);
    } else {
        fs::create_dir_all(&val).map_err(|e| format!("无法创建目录: {e}"))?;
        map.insert(key, val.clone());
    }
    save_course_ppt_dirs_map(&map);
    Ok(val)
}

#[derive(Serialize)]
struct SimpleResult {
    ok: bool,
    message: Option<String>,
    error: Option<String>,
}

#[tauri::command]
fn save_text_file(
    filename: String,
    content: String,
    custom_pick: Option<bool>,
    dir: Option<String>,
) -> Result<SimpleResult, String> {
    let custom = custom_pick.unwrap_or(false);
    let explicit_dir = dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let target_dir = if custom {
        let mut dialog = rfd::FileDialog::new().set_title("选择保存文件夹");
        if let Ok(saved) = fs::read_to_string(last_dir_file_path()) {
            let p = PathBuf::from(saved.trim());
            if p.exists() {
                dialog = dialog.set_directory(p);
            }
        }
        match dialog.pick_folder() {
            Some(d) => d,
            None => {
                return Ok(SimpleResult {
                    ok: false,
                    message: None,
                    error: Some("cancelled".to_string()),
                });
            }
        }
    } else if let Some(d_str) = explicit_dir {
        let p = PathBuf::from(&d_str);
        let _ = fs::create_dir_all(&p);
        p
    } else if let Ok(saved) = fs::read_to_string(last_dir_file_path()) {
        let p = PathBuf::from(saved.trim());
        if !saved.trim().is_empty() {
            let _ = fs::create_dir_all(&p);
            p
        } else {
            dirs_fallback_downloads()
        }
    } else {
        dirs_fallback_downloads()
    };

    let full_path = target_dir.join(&filename);
    fs::write(&full_path, content.as_bytes()).map_err(|e| format!("保存文件失败: {e}"))?;
    Ok(SimpleResult {
        ok: true,
        message: Some(format!("已保存到：{}", full_path.display())),
        error: None,
    })
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        return Err("文件夹不存在".to_string());
    }
    Command::new("explorer")
        .arg(&p)
        .spawn()
        .map_err(|e| format!("打开文件夹失败: {e}"))?;
    Ok(())
}

// ==================== Per-Account Caches ====================

fn active_account_key(override_key: Option<String>) -> String {
    if let Some(k) = override_key.filter(|s| !s.trim().is_empty()) {
        return sanitize_key(&k);
    }
    let store = load_accounts_store();
    sanitize_key(store.active_id.as_deref().unwrap_or("default"))
}

fn cache_file_path(account_key: &str, semester_id: &str) -> PathBuf {
    app_data_root().join(format!(
        "courses_cache_{}_{}.json",
        sanitize_key(account_key),
        sanitize_key(semester_id)
    ))
}

fn semesters_cache_path(account_key: &str) -> PathBuf {
    app_data_root().join(format!(
        "semesters_cache_{}.json",
        sanitize_key(account_key)
    ))
}

#[tauri::command]
fn save_courses_cache(
    semester_id: String,
    json: String,
    account_key: Option<String>,
) -> Result<(), String> {
    let ak = active_account_key(account_key);
    fs::write(cache_file_path(&ak, &semester_id), json.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_courses_cache(semester_id: String, account_key: Option<String>) -> Option<String> {
    let ak = active_account_key(account_key);
    fs::read_to_string(cache_file_path(&ak, &semester_id)).ok()
}

#[tauri::command]
fn save_semesters_cache(json: String, account_key: Option<String>) -> Result<(), String> {
    let ak = active_account_key(account_key);
    fs::write(semesters_cache_path(&ak), json.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_semesters_cache(account_key: Option<String>) -> Option<String> {
    let ak = active_account_key(account_key);
    fs::read_to_string(semesters_cache_path(&ak)).ok()
}

fn watch_progress_path(account_key: &str) -> PathBuf {
    app_data_root().join(format!(
        "watch_progress_{}.json",
        sanitize_key(account_key)
    ))
}

#[tauri::command]
fn load_watch_progress(account_key: Option<String>) -> BTreeMap<String, serde_json::Value> {
    let ak = active_account_key(account_key);
    read_json_logged(&watch_progress_path(&ak), &format!("watch_progress:{ak}"))
}

#[tauri::command]
fn save_watch_progress(
    course_name: String,
    record: serde_json::Value,
    account_key: Option<String>,
) -> Result<(), String> {
    let ak = active_account_key(account_key);
    let mut map = load_watch_progress(Some(ak.clone()));
    map.insert(course_name.trim().to_string(), record);
    let json = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    fs::write(watch_progress_path(&ak), json).map_err(|e| e.to_string())
}

