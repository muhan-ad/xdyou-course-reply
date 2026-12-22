#[tauri::command]
fn export_app_backup() -> Result<SimpleResult, String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let date_tag = today_ymd();
    let default_name = format!("西电课程回放中心_数据备份_{date_tag}.zip");
    let save_path = rfd::FileDialog::new()
        .set_title("一键备份应用数据 (.zip)")
        .set_file_name(&default_name)
        .add_filter("ZIP 备份包", &["zip"])
        .save_file();
    let Some(zip_path) = save_path else {
        return Ok(SimpleResult { ok: false, message: None, error: Some("cancelled".to_string()) });
    };
    let root = app_data_root();
    let tmp_dir = std::env::temp_dir().join(format!("xrh_backup_{ts}"));
    let _ = fs::create_dir_all(&tmp_dir);
    let mut copied_files: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let name = match p.file_name().and_then(|n| n.to_str()) {
                Some(n) => n.to_string(),
                None => continue,
            };
            let include = name.ends_with(".json") || name == "last_dir.txt";
            if !include {
                continue;
            }
            if fs::copy(&p, tmp_dir.join(&name)).is_ok() {
                copied_files.push(name);
            }
        }
    }
    let meta = serde_json::json!({
        "format": "xrh-app-backup",
        "version": 1,
        "createdAt": format!("{ts}"),
        "fileCount": copied_files.len(),
        "files": copied_files,
    });
    let _ = fs::write(
        tmp_dir.join("backup_meta.json"),
        serde_json::to_string_pretty(&meta).unwrap_or_default(),
    );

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
    let out = cmd.output().map_err(|e| format!("打包备份失败: {e}"))?;
    let _ = fs::remove_dir_all(&tmp_dir);
    if out.status.success() && zip_path.exists() {
        let msg = format!("已备份 {} 个数据文件至：{}", meta["fileCount"], zip_path.display());
        append_log_internal("INFO", "backup", "export", &msg);
        Ok(SimpleResult { ok: true, message: Some(msg), error: None })
    } else {
        let err = format!("打包备份失败: {}", String::from_utf8_lossy(&out.stderr));
        append_log_internal("ERROR", "backup", "export", &err);
        Err(err)
    }
}

#[tauri::command]
fn import_app_backup() -> Result<SimpleResult, String> {
    let picked = rfd::FileDialog::new()
        .set_title("选择应用数据备份包 (.zip)")
        .add_filter("ZIP 备份包", &["zip"])
        .pick_file();
    let Some(zip_path) = picked else {
        return Ok(SimpleResult { ok: false, message: None, error: Some("cancelled".to_string()) });
    };
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!("xrh_restore_{ts}"));
    let _ = fs::create_dir_all(&tmp_dir);
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &format!(
            "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
            zip_path.to_string_lossy().replace('\'', "''"),
            tmp_dir.to_string_lossy().replace('\'', "''")
        ),
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd.output().map_err(|e| format!("解压备份失败: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_dir_all(&tmp_dir);
        let err = format!("解压备份失败: {}", String::from_utf8_lossy(&out.stderr));
        append_log_internal("ERROR", "backup", "import", &err);
        return Err(err);
    }

    let root = app_data_root();
    let pre_bak = root.join(format!("pre_restore_bak_{ts}"));
    let _ = fs::create_dir_all(&pre_bak);
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.ends_with(".json") || name == "last_dir.txt" {
                        let _ = fs::copy(&p, pre_bak.join(name));
                    }
                }
            }
        }
    }

    let mut restored = 0usize;
    if let Ok(entries) = fs::read_dir(&tmp_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name == "backup_meta.json" {
                continue;
            }
            if !(name.ends_with(".json") || name == "last_dir.txt") {
                continue;
            }
            if fs::copy(&p, root.join(name)).is_ok() {
                restored += 1;
            }
        }
    }
    let _ = fs::remove_dir_all(&tmp_dir);
    if restored == 0 {
        let err = "备份包中没有可恢复的数据文件（*.json）".to_string();
        append_log_internal("ERROR", "backup", "import", &err);
        return Err(err);
    }
    let msg = format!("已恢复 {restored} 个数据文件（恢复前原数据已自动备份至 {}）", pre_bak.display());
    append_log_internal("INFO", "backup", "import", &msg);
    Ok(SimpleResult { ok: true, message: Some(msg), error: None })
}

