// ==================== Multi-Account Management ====================

#[derive(Serialize, Deserialize, Clone)]
struct StoredAccount {
    id: String,
    label: String,
    username: String,
    encrypted_password: String,
}

#[derive(Serialize, Deserialize, Default)]
struct AccountsStore {
    active_id: Option<String>,
    accounts: Vec<StoredAccount>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSummary {
    id: String,
    label: String,
    username: String,
    is_active: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountsListResponse {
    active_id: Option<String>,
    accounts: Vec<AccountSummary>,
}

#[derive(Serialize, Deserialize)]
struct LegacyCredentials {
    username: String,
    encrypted_password: String,
}

#[derive(Serialize)]
struct PlainCredentials {
    username: String,
    password: String,
}

fn load_accounts_store() -> AccountsStore {
    if let Ok(raw) = fs::read_to_string(accounts_file_path()) {
        if let Ok(store) = serde_json::from_str::<AccountsStore>(&raw) {
            return store;
        }
    }
    // Smooth migration from legacy single credentials.json
    if let Ok(raw) = fs::read_to_string(legacy_cred_path()) {
        if let Ok(old) = serde_json::from_str::<LegacyCredentials>(&raw) {
            let id = sanitize_key(&old.username);
            let store = AccountsStore {
                active_id: Some(id.clone()),
                accounts: vec![StoredAccount {
                    id,
                    label: "默认账号".to_string(),
                    username: old.username,
                    encrypted_password: old.encrypted_password,
                }],
            };
            let _ = save_accounts_store(&store);
            return store;
        }
    }
    AccountsStore::default()
}

fn save_accounts_store(store: &AccountsStore) -> Result<(), String> {
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(accounts_file_path(), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_accounts() -> AccountsListResponse {
    let store = load_accounts_store();
    let active = store.active_id.clone();
    let accounts = store
        .accounts
        .into_iter()
        .map(|a| AccountSummary {
            is_active: active.as_deref() == Some(a.id.as_str()),
            id: a.id,
            label: a.label,
            username: a.username,
        })
        .collect();
    AccountsListResponse {
        active_id: active,
        accounts,
    }
}

#[tauri::command]
fn save_account(
    username: String,
    password: String,
    label: Option<String>,
    set_active: Option<bool>,
) -> Result<AccountsListResponse, String> {
    let uname = username.trim().to_string();
    if uname.is_empty() || password.is_empty() {
        return Err("账号和密码不能为空".to_string());
    }
    let encrypted_password = dpapi_protect(&password)?;
    let mut store = load_accounts_store();
    let id = sanitize_key(&uname);
    let explicit_label = label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(existing) = store.accounts.iter_mut().find(|a| a.id == id || a.username == uname) {
        if let Some(lbl) = explicit_label {
            existing.label = lbl;
        }
        existing.encrypted_password = encrypted_password;
    } else {
        let lbl = explicit_label.unwrap_or_else(|| uname.clone());
        store.accounts.push(StoredAccount {
            id: id.clone(),
            label: lbl,
            username: uname,
            encrypted_password,
        });
    }
    if set_active.unwrap_or(true) || store.active_id.is_none() {
        store.active_id = Some(id);
    }
    save_accounts_store(&store)?;
    Ok(list_accounts())
}

#[tauri::command]
fn rename_account(id: String, label: String) -> Result<AccountsListResponse, String> {
    let lbl = label.trim().to_string();
    if lbl.is_empty() {
        return Err("用户名不能为空".to_string());
    }
    if lbl.chars().count() > 64 {
        return Err("用户名长度不能超过 64 个字符".to_string());
    }
    let mut store = load_accounts_store();
    let existing = store
        .accounts
        .iter_mut()
        .find(|a| a.id == id)
        .ok_or_else(|| "未找到指定账号".to_string())?;
    existing.label = lbl;
    save_accounts_store(&store)?;
    Ok(list_accounts())
}

#[tauri::command]
fn delete_account(id: String) -> Result<AccountsListResponse, String> {
    let mut store = load_accounts_store();
    store.accounts.retain(|a| a.id != id);
    if store.active_id.as_deref() == Some(id.as_str()) {
        store.active_id = store.accounts.first().map(|a| a.id.clone());
    }
    save_accounts_store(&store)?;
    Ok(list_accounts())
}

#[tauri::command]
fn switch_account(window: WebviewWindow, id: String) -> Result<(), String> {
    let mut store = load_accounts_store();
    if !store.accounts.iter().any(|a| a.id == id) {
        return Err("未找到指定账号".to_string());
    }
    store.active_id = Some(id);
    save_accounts_store(&store)?;

    // Clear browsing cookies/data for fresh SSO login with the newly active account
    let _ = window.clear_all_browsing_data();
    LOGIN_UI_SWITCHING.get_or_init(|| AtomicBool::new(false)).store(true, Ordering::Relaxed);
    LOGIN_UI_JUST_LOGGED_IN.get_or_init(|| AtomicBool::new(false)).store(true, Ordering::Relaxed);
    Ok(())
}

static LOGIN_UI_SWITCHING: OnceLock<AtomicBool> = OnceLock::new();
static LOGIN_UI_JUST_LOGGED_IN: OnceLock<AtomicBool> = OnceLock::new();
static LOGIN_UI_OVERLAY_UNTIL_MS: OnceLock<std::sync::atomic::AtomicU64> = OnceLock::new();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginUiFlags {
    switching: bool,
    just_logged_in: bool,
    overlay_remaining_ms: u64,
}

#[tauri::command]
fn get_onboarding_done() -> bool {
    app_data_root().join("onboarding_done.flag").exists()
}

#[tauri::command]
fn set_onboarding_done(done: bool) -> Result<(), String> {
    let p = app_data_root().join("onboarding_done.flag");
    if done {
        fs::write(p, "1").map_err(|e| e.to_string())?;
    } else if p.exists() {
        let _ = fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
fn read_guide_image(name: String) -> Result<String, String> {
    let (mime, bytes): (&str, &[u8]) = match name.as_str() {
        "home.jpg" => ("image/jpeg", include_bytes!("../assets/guide/home.jpg")),
        "player.jpg" => ("image/jpeg", include_bytes!("../assets/guide/player.jpg")),
        "ai_extract.jpg" => ("image/jpeg", include_bytes!("../assets/guide/ai_extract.jpg")),
        "ppt_hub.jpg" => ("image/jpeg", include_bytes!("../assets/guide/ppt_hub.jpg")),
        "ppt_filter.jpg" => ("image/jpeg", include_bytes!("../assets/guide/ppt_filter.jpg")),
        "sponsor.png" => ("image/png", include_bytes!("../assets/guide/sponsor.png")),
        _ => return Err(format!("未知教程图片: {name}")),
    };
    Ok(format!("data:{mime};base64,{}", base64_encode(bytes)))
}

#[tauri::command]
fn get_login_ui_flags(clear_switching: Option<bool>, clear_logged_in: Option<bool>) -> LoginUiFlags {
    let sw_flag = LOGIN_UI_SWITCHING.get_or_init(|| AtomicBool::new(false));
    let lg_flag = LOGIN_UI_JUST_LOGGED_IN.get_or_init(|| AtomicBool::new(false));
    let until_ms = LOGIN_UI_OVERLAY_UNTIL_MS.get_or_init(|| std::sync::atomic::AtomicU64::new(0));
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let switching = if clear_switching.unwrap_or(false) {
        sw_flag.swap(false, Ordering::Relaxed)
    } else {
        sw_flag.load(Ordering::Relaxed)
    };
    let just_logged_in = lg_flag.load(Ordering::Relaxed);
    if clear_logged_in.unwrap_or(false) && lg_flag.swap(false, Ordering::Relaxed) {
        // Start a persistent 5-second overlay window that survives mid-login redirects/reloads!
        until_ms.store(now_ms + 5000, Ordering::Relaxed);
    }
    let deadline = until_ms.load(Ordering::Relaxed);
    let overlay_remaining_ms = if deadline > now_ms { deadline - now_ms } else { 0 };
    LoginUiFlags { switching, just_logged_in, overlay_remaining_ms }
}

#[tauri::command]
fn get_active_account_credentials() -> Option<PlainCredentials> {
    let store = load_accounts_store();
    let active_id = store.active_id.as_deref()?;
    let acct = store.accounts.iter().find(|a| a.id == active_id)?;
    let password = dpapi_unprotect(&acct.encrypted_password).ok()?;
    Some(PlainCredentials {
        username: acct.username.clone(),
        password,
    })
}

// Legacy aliases kept for compatibility
#[tauri::command]
fn save_credentials(username: String, password: String) -> Result<(), String> {
    save_account(username, password, None, Some(true)).map(|_| ())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CredentialsStatus {
    has_credentials: bool,
    username: String,
}

#[tauri::command]
fn get_credentials_status() -> CredentialsStatus {
    let store = load_accounts_store();
    if let Some(active_id) = store.active_id.as_deref() {
        if let Some(acct) = store.accounts.iter().find(|a| a.id == active_id) {
            return CredentialsStatus {
                has_credentials: true,
                username: acct.username.clone(),
            };
        }
    }
    CredentialsStatus {
        has_credentials: false,
        username: String::new(),
    }
}

#[tauri::command]
fn load_credentials() -> Option<PlainCredentials> {
    get_active_account_credentials()
}

#[tauri::command]
fn clear_credentials() -> Result<(), String> {
    let store = load_accounts_store();
    if let Some(active_id) = store.active_id {
        let _ = delete_account(active_id);
    }
    Ok(())
}

