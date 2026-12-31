fn app_data_root() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(base).join("XidianReplayHub");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn sanitize_key(raw: &str) -> String {
    let s: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if s.is_empty() {
        "default".to_string()
    } else {
        s
    }
}

fn legacy_cred_path() -> PathBuf {
    app_data_root().join("credentials.json")
}
fn accounts_file_path() -> PathBuf {
    app_data_root().join("accounts.json")
}
fn last_dir_file_path() -> PathBuf {
    app_data_root().join("last_dir.txt")
}
fn course_ppt_dirs_path() -> PathBuf {
    app_data_root().join("course_ppt_dirs.json")
}
fn ai_config_path() -> PathBuf {
    app_data_root().join("ai_config.json")
}
fn ai_history_path(account_key: &str) -> PathBuf {
    app_data_root().join(format!("ai_history_{}.json", sanitize_key(account_key)))
}

fn dirs_fallback_downloads() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let dl = PathBuf::from(profile).join("Downloads");
        if dl.exists() {
            return dl;
        }
    }
    app_data_root()
}

fn find_extract_script() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let p1 = parent.join("tools").join("extract_ppt.py");
            if p1.exists() {
                return Some(p1);
            }
        }
    }
    let fallback = PathBuf::from(
        r"C:\Users\13238\.gemini\antigravity\scratch\xidian-replay-desktop\tools\extract_ppt.py",
    );
    if fallback.exists() {
        return Some(fallback);
    }
    None
}

// ==================== DPAPI Helpers ====================

fn dpapi_protect(plain: &str) -> Result<String, String> {
    let ps = format!(
        "$p = ConvertTo-SecureString -String '{}' -AsPlainText -Force; ConvertFrom-SecureString $p",
        plain.replace('\'', "''")
    );
    let mut cmd = Command::new("powershell");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("调用 DPAPI 失败: {e}"))?;
    if !out.status.success() {
        return Err("DPAPI 加密失败".to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn dpapi_unprotect(cipher: &str) -> Result<String, String> {
    let ps = format!(
        "$s = ConvertTo-SecureString '{}'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))",
        cipher.replace('\'', "''")
    );
    let mut cmd = Command::new("powershell");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("调用 DPAPI 失败: {e}"))?;
    if !out.status.success() {
        return Err("DPAPI 解密失败".to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .trim_end_matches(&['\r', '\n'][..])
        .to_string())
}

// ==================== Detailed Local Error Logging ====================

fn logs_dir() -> PathBuf {
    let d = app_data_root().join("logs");
    let _ = fs::create_dir_all(&d);
    d
}

fn today_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Civil date from unix seconds (UTC+8)
    let z = ((secs + 8 * 3600) / 86400) as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if m <= 2 { y + 1 } else { y };
    format!("{yr:04}-{m:02}-{d:02}")
}

fn now_ts_str() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_sec = dur.as_secs() + 8 * 3600;
    let ms = dur.subsec_millis();
    let s = total_sec % 60;
    let m = (total_sec / 60) % 60;
    let h = (total_sec / 3600) % 24;
    format!("{} {:02}:{:02}:{:02}.{:03}", today_ymd(), h, m, s, ms)
}

fn redact_secrets(raw: &str) -> String {
    let mut s = raw.to_string();
    // Redact Bearer / sk- keys and auth_key query params
    for pat in ["auth_key=", "token=", "apikey=", "api_key=", "sk-"] {
        let mut out = String::new();
        let mut rest = s.as_str();
        while let Some(pos) = rest.find(pat) {
            let end_prefix = pos + pat.len();
            out.push_str(&rest[..end_prefix]);
            let after = &rest[end_prefix..];
            let val_len = after
                .find(|c: char| matches!(c, '&' | ' ' | '"' | '\'' | '\n' | '\r' | ')' | ']'))
                .unwrap_or(after.len());
            if pat == "sk-" && val_len < 12 {
                out.push_str(&after[..val_len]);
            } else {
                out.push_str("***REDACTED***");
            }
            rest = &after[val_len..];
        }
        out.push_str(rest);
        s = out;
    }
    s
}

static LOG_WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn append_log_internal(level: &str, source: &str, context: &str, message: &str) {
    let lock = LOG_WRITE_LOCK.get_or_init(|| Mutex::new(()));
    let _g = lock.lock();
    let path = logs_dir().join(format!("app_{}.log", today_ymd()));
    let line = format!(
        "[{}] [{}] [{}] [{}] {}\n",
        now_ts_str(),
        level.to_uppercase(),
        source,
        context.replace('\n', " "),
        redact_secrets(message).replace('\r', "")
    );
    use std::io::Write;
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
    }
}

fn cleanup_old_logs() {
    let dir = logs_dir();
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs(7 * 86400))
        .unwrap_or(UNIX_EPOCH);
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) == Some("log") {
                if let Ok(m) = entry.metadata().and_then(|md| md.modified()) {
                    if m < cutoff {
                        let _ = fs::remove_file(p);
                    }
                }
            }
        }
    }
}

fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        append_log_internal("ERROR", "rust_panic", "panic", &format!("{info}"));
        prev(info);
    }));
}

#[tauri::command]
fn append_log(level: String, source: String, context: Option<String>, message: String) {
    append_log_internal(
        &level,
        &source,
        context.as_deref().unwrap_or(""),
        &message,
    );
}

#[tauri::command]
fn get_logs_dir() -> String {
    logs_dir().to_string_lossy().to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TodayLogSummary {
    path: String,
    total_lines: usize,
    error_count: usize,
    summary_text: String,
}

#[tauri::command]
fn get_today_error_summary() -> TodayLogSummary {
    let path = logs_dir().join(format!("app_{}.log", today_ymd()));
    let text = fs::read_to_string(&path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    let errs: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| l.contains("[ERROR]") || l.contains("[WARN]"))
        .collect();
    let tail_start = errs.len().saturating_sub(80);
    let summary_text = if errs.is_empty() {
        "今日暂无错误或警告记录。".to_string()
    } else {
        errs[tail_start..].join("\n")
    };
    TodayLogSummary {
        path: path.to_string_lossy().to_string(),
        total_lines: lines.len(),
        error_count: errs.len(),
        summary_text,
    }
}

#[tauri::command]
fn clear_old_logs() -> Result<SimpleResult, String> {
    let dir = logs_dir();
    let today_name = format!("app_{}.log", today_ymd());
    let mut removed = 0usize;
    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) == Some("log")
                && p.file_name().and_then(|s| s.to_str()) != Some(today_name.as_str())
            {
                if fs::remove_file(&p).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(SimpleResult {
        ok: true,
        message: Some(format!("已清理 {removed} 个旧日志文件")),
        error: None,
    })
}

#[tauri::command]
fn open_logs_folder() -> Result<(), String> {
    open_folder(logs_dir().to_string_lossy().to_string())
}

