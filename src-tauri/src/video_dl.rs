// ==================== FFmpeg Detection & One-Click Install ====================

fn find_ffmpeg_exe() -> Option<PathBuf> {
    let mut cmd = Command::new("where");
    cmd.arg("ffmpeg");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = s.lines().map(|l| l.trim()).find(|l| !l.is_empty()) {
                let p = PathBuf::from(first);
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    let local_bin = app_data_root().join("bin").join("ffmpeg.exe");
    if local_bin.exists() {
        return Some(local_bin);
    }
    // Check common winget location
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        let winget_pkgs = PathBuf::from(local_app).join("Microsoft").join("WinGet").join("Packages");
        if let Ok(rd) = fs::read_dir(winget_pkgs) {
            for e in rd.flatten() {
                if e.file_name().to_string_lossy().to_lowercase().contains("ffmpeg") {
                    let cand = e.path().join("bin").join("ffmpeg.exe");
                    if cand.exists() {
                        return Some(cand);
                    }
                    if let Ok(sub) = fs::read_dir(e.path()) {
                        for se in sub.flatten() {
                            let c2 = se.path().join("bin").join("ffmpeg.exe");
                            if c2.exists() {
                                return Some(c2);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FfmpegStatus {
    installed: bool,
    path: String,
    version: String,
}

#[tauri::command]
fn check_ffmpeg_status() -> FfmpegStatus {
    if let Some(p) = find_ffmpeg_exe() {
        let mut cmd = Command::new(&p);
        cmd.arg("-version");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let ver = cmd
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").to_string())
            .unwrap_or_default();
        FfmpegStatus {
            installed: true,
            path: p.to_string_lossy().to_string(),
            version: ver,
        }
    } else {
        FfmpegStatus {
            installed: false,
            path: String::new(),
            version: String::new(),
        }
    }
}

#[tauri::command]
async fn install_ffmpeg() -> Result<SimpleResult, String> {
    if find_ffmpeg_exe().is_some() {
        return Ok(SimpleResult {
            ok: true,
            message: Some("ffmpeg 已安装".to_string()),
            error: None,
        });
    }
    tauri::async_runtime::spawn_blocking(|| {
        append_log_internal("INFO", "ffmpeg", "install", "开始通过 winget 安装 Gyan.FFmpeg");
        let mut cmd = Command::new("winget");
        cmd.args([
            "install",
            "--id",
            "Gyan.FFmpeg",
            "-e",
            "--accept-source-agreements",
            "--accept-package-agreements",
            "--silent",
        ]);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let out = cmd.output().map_err(|e| {
            let msg = format!("启动 winget 失败（请确认系统已安装 winget）: {e}");
            append_log_internal("ERROR", "ffmpeg", "install", &msg);
            msg
        })?;
        if out.status.success() || find_ffmpeg_exe().is_some() {
            Ok(SimpleResult {
                ok: true,
                message: Some("ffmpeg 安装成功，现在支持左右并排极速合成".to_string()),
                error: None,
            })
        } else {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = format!(
                "winget 安装失败：{}",
                if !stderr.is_empty() { stderr } else { stdout }
            );
            append_log_internal("ERROR", "ffmpeg", "install", &msg);
            Err(msg)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// ==================== Range 4-Thread Video Downloader & Merge ====================

static BG_DL_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BgVideoDownloadItem {
    live_id: String,
    label: String,
    #[serde(default)]
    stream_indices: Vec<usize>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgVideoDownloadStatus {
    running: bool,
    cancelled: bool,
    done: usize,
    total: usize,
    current_label: String,
    stage: String,
    pct: u32,
    speed_mb: f64,
    saved_files: Vec<String>,
    errors: Vec<String>,
    finished_at_ms: u64,
}

static BG_DL_STATUS: OnceLock<Mutex<BgVideoDownloadStatus>> = OnceLock::new();

fn bg_dl_status() -> &'static Mutex<BgVideoDownloadStatus> {
    BG_DL_STATUS.get_or_init(|| Mutex::new(BgVideoDownloadStatus::default()))
}

#[tauri::command]
fn get_bg_video_download_status() -> BgVideoDownloadStatus {
    bg_dl_status().lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn cancel_bg_video_download() {
    BG_DL_CANCEL.store(true, Ordering::Relaxed);
}

fn sanitize_filename_rust(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn download_file_range(
    url: &str,
    dest: &Path,
    win: &WebviewWindow,
    label: &str,
) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(12))
        .timeout_read(Duration::from_secs(60))
        .build();

    // Probe total size & range support
    let probe = agent
        .get(url)
        .set("Range", "bytes=0-0")
        .call()
        .ok();
    let mut total_bytes: u64 = 0;
    let mut supports_range = false;
    if let Some(r) = probe {
        if r.status() == 206 {
            supports_range = true;
            if let Some(cr) = r.header("Content-Range") {
                if let Some(sz) = cr.rsplit('/').next().and_then(|s| s.parse::<u64>().ok()) {
                    total_bytes = sz;
                }
            }
        } else if let Some(cl) = r.header("Content-Length").and_then(|s| s.parse::<u64>().ok()) {
            total_bytes = cl;
        }
    }

    let emit_prog = |downloaded: u64, total: u64, elapsed_s: f64| {
        let pct = if total > 0 {
            ((downloaded as f64 / total as f64) * 100.0).min(100.0) as u32
        } else {
            0
        };
        let speed_mb = if elapsed_s > 0.05 {
            (downloaded as f64 / (1024.0 * 1024.0)) / elapsed_s
        } else {
            0.0
        };
        if let Ok(mut g) = bg_dl_status().lock() {
            g.pct = pct;
            g.speed_mb = (speed_mb * 10.0).round() / 10.0;
            g.stage = format!("正在下载 {label}（{:.1} MB/s）", g.speed_mb);
            let _ = win.emit("bg-dl-status", g.clone());
        }
    };

    let t0 = std::time::Instant::now();

    if supports_range && total_bytes > 2 * 1024 * 1024 {
        let threads = 4usize;
        let chunk_size = (total_bytes + threads as u64 - 1) / threads as u64;
        let downloaded = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let part_paths: Vec<PathBuf> = (0..threads)
            .map(|i| dest.with_extension(format!("part{i}")))
            .collect();

        let mut handles = Vec::new();
        for i in 0..threads {
            let start = i as u64 * chunk_size;
            if start >= total_bytes {
                continue;
            }
            let end = ((i + 1) as u64 * chunk_size - 1).min(total_bytes - 1);
            let u = url.to_string();
            let pp = part_paths[i].clone();
            let dl_ctr = downloaded.clone();
            let win_c = win.clone();
            let lbl_c = label.to_string();
            let t_start = t0;
            handles.push(std::thread::spawn(move || -> Result<(), String> {
                use std::io::Write;
                let a = ureq::AgentBuilder::new()
                    .timeout_connect(Duration::from_secs(12))
                    .timeout_read(Duration::from_secs(60))
                    .build();
                let resp = a
                    .get(&u)
                    .set("Range", &format!("bytes={start}-{end}"))
                    .call()
                    .map_err(|e| format!("分片 {i} 请求失败: {e}"))?;
                let mut reader = resp.into_reader();
                let mut f = fs::File::create(&pp).map_err(|e| format!("创建临时分片失败: {e}"))?;
                let mut buf = vec![0u8; 128 * 1024];
                let mut last_emit = std::time::Instant::now();
                loop {
                    if BG_DL_CANCEL.load(Ordering::Relaxed) {
                        return Err("__CANCELLED__".to_string());
                    }
                    let n = reader.read(&mut buf).map_err(|e| format!("读取分片 {i} 失败: {e}"))?;
                    if n == 0 {
                        break;
                    }
                    f.write_all(&buf[..n]).map_err(|e| format!("写入分片 {i} 失败: {e}"))?;
                    let total_now = dl_ctr.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
                    if last_emit.elapsed() >= Duration::from_millis(220) {
                        last_emit = std::time::Instant::now();
                        let pct = ((total_now as f64 / total_bytes as f64) * 100.0).min(100.0) as u32;
                        let spd = (total_now as f64 / (1024.0 * 1024.0)) / t_start.elapsed().as_secs_f64().max(0.1);
                        if let Ok(mut g) = bg_dl_status().lock() {
                            g.pct = pct;
                            g.speed_mb = (spd * 10.0).round() / 10.0;
                            g.stage = format!("正在多线程下载 {lbl_c}（{:.1} MB/s）", g.speed_mb);
                            let _ = win_c.emit("bg-dl-status", g.clone());
                        }
                    }
                }
                Ok(())
            }));
        }

        let mut err_opt = None;
        for h in handles {
            match h.join() {
                Ok(Ok(())) => {}
                Ok(Err(e)) => err_opt = Some(e),
                Err(_) => err_opt = Some("分片下载线程异常".to_string()),
            }
        }
        if let Some(err) = err_opt {
            for pp in &part_paths {
                let _ = fs::remove_file(pp);
            }
            return Err(err);
        }

        // Merge parts into destination file
        let mut out_f = fs::File::create(dest).map_err(|e| format!("创建目标文件失败: {e}"))?;
        for pp in &part_paths {
            if pp.exists() {
                let mut pf = fs::File::open(pp).map_err(|e| e.to_string())?;
                std::io::copy(&mut pf, &mut out_f).map_err(|e| e.to_string())?;
                let _ = fs::remove_file(pp);
            }
        }
        emit_prog(total_bytes, total_bytes, t0.elapsed().as_secs_f64());
        return Ok(());
    }

    // Fallback: single-stream download
    let resp = agent.get(url).call().map_err(|e| format!("下载请求失败: {e}"))?;
    let mut reader = resp.into_reader();
    let mut out_f = fs::File::create(dest).map_err(|e| format!("创建目标文件失败: {e}"))?;
    let mut buf = vec![0u8; 128 * 1024];
    let mut dl: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    loop {
        if BG_DL_CANCEL.load(Ordering::Relaxed) {
            let _ = fs::remove_file(dest);
            return Err("__CANCELLED__".to_string());
        }
        let n = reader.read(&mut buf).map_err(|e| format!("读取视频流失败: {e}"))?;
        if n == 0 {
            break;
        }
        use std::io::Write;
        out_f.write_all(&buf[..n]).map_err(|e| format!("写入文件失败: {e}"))?;
        dl += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(250) {
            last_emit = std::time::Instant::now();
            emit_prog(dl, total_bytes, t0.elapsed().as_secs_f64());
        }
    }
    Ok(())
}

fn merge_side_by_side(ffmpeg: &Path, left: &Path, right: &Path, output: &Path) -> Result<(), String> {
    // Prefer h264_nvenc (RTX 5070 hardware encoding), fallback to libx264
    let run_ff = |vcodec: &str| -> Result<(), String> {
        let mut cmd = Command::new(ffmpeg);
        cmd.args([
            "-y",
            "-i",
            &left.to_string_lossy(),
            "-i",
            &right.to_string_lossy(),
            "-filter_complex",
            "[0:v]scale=-2:720[v0];[1:v]scale=-2:720[v1];[v0][v1]hstack=inputs=2[v]",
            "-map",
            "[v]",
            "-map",
            "0:a?",
            "-c:v",
            vcodec,
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            &output.to_string_lossy(),
        ]);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let out = cmd.output().map_err(|e| format!("启动 ffmpeg 失败: {e}"))?;
        if out.status.success() && output.exists() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).lines().rev().take(3).collect::<Vec<_>>().join(" "))
        }
    };
    if run_ff("h264_nvenc").is_ok() {
        return Ok(());
    }
    run_ff("libx264").map_err(|e| format!("左右并排合成失败: {e}"))
}

fn extract_audio_copy(ffmpeg: &Path, input: &Path, output: &Path) -> Result<(), String> {
    let run_ff = |extra_args: &[&str]| -> Result<(), String> {
        let mut cmd = Command::new(ffmpeg);
        cmd.arg("-y").arg("-i").arg(input.to_string_lossy().as_ref()).arg("-vn");
        cmd.args(extra_args);
        cmd.arg("-movflags").arg("+faststart").arg(output.to_string_lossy().as_ref());
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let out = cmd.output().map_err(|e| format!("启动 ffmpeg 提取音轨失败: {e}"))?;
        if out.status.success() && output.exists() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr)
                .lines()
                .rev()
                .take(3)
                .collect::<Vec<_>>()
                .join(" "))
        }
    };
    // Prefer zero-reencode lossless audio stream copy; fallback to AAC only if container rejects codec
    if run_ff(&["-c:a", "copy"]).is_ok() {
        return Ok(());
    }
    run_ff(&["-c:a", "aac", "-b:a", "128k"]).map_err(|e| format!("音轨提取失败: {e}"))
}

#[tauri::command]
async fn start_bg_video_download(
    window: WebviewWindow,
    course_name: String,
    save_dir: String,
    layout: String, // "side_by_side" | "single"
    include_subtitle: bool,
    items: Vec<BgVideoDownloadItem>,
) -> Result<BgVideoDownloadStatus, String> {
    if items.is_empty() {
        return Err("请至少选择一节课次".to_string());
    }
    {
        let mut g = bg_dl_status().lock().map_err(|e| e.to_string())?;
        if g.running {
            return Ok(g.clone());
        }
        *g = BgVideoDownloadStatus {
            running: true,
            cancelled: false,
            done: 0,
            total: items.len(),
            current_label: String::new(),
            stage: "正在准备视频下载…".to_string(),
            pct: 0,
            speed_mb: 0.0,
            saved_files: Vec::new(),
            errors: Vec::new(),
            finished_at_ms: 0,
        };
    }
    BG_DL_CANCEL.store(false, Ordering::Relaxed);
    let target_dir = PathBuf::from(save_dir.trim());
    let _ = fs::create_dir_all(&target_dir);
    let win = window.clone();

    tauri::async_runtime::spawn(async move {
        let ff = find_ffmpeg_exe();
        for (idx, item) in items.iter().enumerate() {
            if BG_DL_CANCEL.load(Ordering::Relaxed) {
                break;
            }
            if let Ok(mut g) = bg_dl_status().lock() {
                g.done = idx + 1;
                g.current_label = item.label.clone();
                g.stage = format!("正在解析 {} 视频地址…", item.label);
                g.pct = 0;
                let _ = win.emit("bg-dl-status", g.clone());
            }

            let fetched = fetch_mp4_urls(win.clone(), item.live_id.clone(), None).await;
            if fetched.urls.is_empty() {
                let err = format!("{}：未解析到视频流", item.label);
                append_log_internal("ERROR", "video_dl", &item.live_id, &err);
                if let Ok(mut g) = bg_dl_status().lock() {
                    g.errors.push(err);
                }
                continue;
            }

            let base_name = sanitize_filename_rust(&format!("{}_{}", course_name, item.label));
            let picked: Vec<usize> = if item.stream_indices.is_empty() {
                if layout == "side_by_side" { vec![0, 1] } else { vec![1] }
            } else {
                item.stream_indices.clone()
            };

            if layout == "audio_only" {
                let Some(ref ff_exe) = ff else {
                    let msg = format!("{}：提取音轨需要 ffmpeg，请先点击「一键安装 ffmpeg」", item.label);
                    append_log_internal("ERROR", "video_dl", &item.live_id, &msg);
                    if let Ok(mut g) = bg_dl_status().lock() { g.errors.push(msg); }
                    break;
                };
                let si = picked.first().copied().unwrap_or(0).min(fetched.urls.len() - 1);
                let u = fetched.urls[si].clone();
                let tmp_mp4 = target_dir.join(format!("{base_name}_tmp_audio.mp4"));
                let out_m4a = target_dir.join(format!("{base_name}.m4a"));
                let tmp_c = tmp_mp4.clone();
                let win_c = win.clone();
                let lbl_c = format!("{} (准备音频数据)", item.label);
                let dl_r = tauri::async_runtime::spawn_blocking(move || download_file_range(&u, &tmp_c, &win_c, &lbl_c)).await;
                match dl_r {
                    Ok(Ok(())) => {
                        if let Ok(mut g) = bg_dl_status().lock() {
                            g.stage = format!("正在直拷提取 {} 音轨 (.m4a)…", item.label);
                            g.pct = 98;
                            let _ = win.emit("bg-dl-status", g.clone());
                        }
                        let ff_c = ff_exe.clone();
                        let in_c = tmp_mp4.clone();
                        let out_c = out_m4a.clone();
                        let ex_r = tauri::async_runtime::spawn_blocking(move || extract_audio_copy(&ff_c, &in_c, &out_c)).await;
                        let _ = fs::remove_file(&tmp_mp4);
                        match ex_r {
                            Ok(Ok(())) => {
                                if let Ok(mut g) = bg_dl_status().lock() {
                                    g.saved_files.push(out_m4a.to_string_lossy().to_string());
                                }
                            }
                            Ok(Err(e)) => {
                                let msg = format!("{}：{e}", item.label);
                                append_log_internal("ERROR", "video_dl", &item.live_id, &msg);
                                if let Ok(mut g) = bg_dl_status().lock() { g.errors.push(msg); }
                            }
                            Err(_) => {}
                        }
                    }
                    Ok(Err(e)) => {
                        let _ = fs::remove_file(&tmp_mp4);
                        if e.contains("__CANCELLED__") { break; }
                        let msg = format!("{}：{e}", item.label);
                        append_log_internal("ERROR", "video_dl", &item.live_id, &msg);
                        if let Ok(mut g) = bg_dl_status().lock() { g.errors.push(msg); }
                    }
                    Err(_) => {
                        let _ = fs::remove_file(&tmp_mp4);
                    }
                }
            } else if layout == "side_by_side" && picked.len() >= 2 && fetched.urls.len() > 1 {
                let li = picked[0].min(fetched.urls.len() - 1);
                let ri = picked[1].min(fetched.urls.len() - 1);
                let left_url = fetched.urls[li].clone();
                let right_url = fetched.urls[ri].clone();
                let left_p = target_dir.join(format!("{base_name}_左屏.mp4"));
                let right_p = target_dir.join(format!("{base_name}_右屏.mp4"));
                let win_c = win.clone();
                let l_lbl = format!("{} (左屏)", item.label);
                let r_lbl = format!("{} (右屏)", item.label);

                let dl_res = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
                    download_file_range(&left_url, &left_p, &win_c, &l_lbl)?;
                    download_file_range(&right_url, &right_p, &win_c, &r_lbl)?;
                    Ok(())
                })
                .await;

                if let Ok(Ok(())) = dl_res {
                    let left_p2 = target_dir.join(format!("{base_name}_左屏.mp4"));
                    let right_p2 = target_dir.join(format!("{base_name}_右屏.mp4"));
                    if let Some(ref ff_exe) = ff {
                        let out_p = target_dir.join(format!("{base_name}_双屏.mp4"));
                        if let Ok(mut g) = bg_dl_status().lock() {
                            g.stage = format!("正在左右并排合成 {}…", item.label);
                            g.pct = 98;
                            let _ = win.emit("bg-dl-status", g.clone());
                        }
                        let ff_c = ff_exe.clone();
                        let lp = left_p2.clone();
                        let rp = right_p2.clone();
                        let op = out_p.clone();
                        let m_res = tauri::async_runtime::spawn_blocking(move || merge_side_by_side(&ff_c, &lp, &rp, &op)).await;
                        if let Ok(Ok(())) = m_res {
                            let _ = fs::remove_file(&left_p2);
                            let _ = fs::remove_file(&right_p2);
                            if let Ok(mut g) = bg_dl_status().lock() {
                                g.saved_files.push(out_p.to_string_lossy().to_string());
                            }
                        } else {
                            let msg = format!("{}：合成失败，已保留左右屏原文件", item.label);
                            append_log_internal("WARN", "video_dl", &item.live_id, &msg);
                            if let Ok(mut g) = bg_dl_status().lock() {
                                g.saved_files.push(left_p2.to_string_lossy().to_string());
                                g.saved_files.push(right_p2.to_string_lossy().to_string());
                                g.errors.push(msg);
                            }
                        }
                    } else {
                        if let Ok(mut g) = bg_dl_status().lock() {
                            g.saved_files.push(left_p2.to_string_lossy().to_string());
                            g.saved_files.push(right_p2.to_string_lossy().to_string());
                        }
                    }
                } else if let Ok(Err(e)) = dl_res {
                    if e.contains("__CANCELLED__") { break; }
                    let msg = format!("{}：{e}", item.label);
                    append_log_internal("ERROR", "video_dl", &item.live_id, &msg);
                    if let Ok(mut g) = bg_dl_status().lock() { g.errors.push(msg); }
                }
            } else {
                for si in picked {
                    if BG_DL_CANCEL.load(Ordering::Relaxed) { break; }
                    if si >= fetched.urls.len() { continue; }
                    let u = fetched.urls[si].clone();
                    let dest = target_dir.join(format!("{base_name}_第{}路.mp4", si + 1));
                    let dest_c = dest.clone();
                    let win_c = win.clone();
                    let lbl_c = format!("{} (第{}路)", item.label, si + 1);
                    let r = tauri::async_runtime::spawn_blocking(move || download_file_range(&u, &dest_c, &win_c, &lbl_c)).await;
                    match r {
                        Ok(Ok(())) => {
                            if let Ok(mut g) = bg_dl_status().lock() {
                                g.saved_files.push(dest.to_string_lossy().to_string());
                            }
                        }
                        Ok(Err(e)) => {
                            if e.contains("__CANCELLED__") { break; }
                            let msg = format!("{}：{e}", item.label);
                            append_log_internal("ERROR", "video_dl", &item.live_id, &msg);
                            if let Ok(mut g) = bg_dl_status().lock() { g.errors.push(msg); }
                        }
                        Err(_) => {}
                    }
                }
            }

            // Optional: co-download matching .vtt subtitle file
            if include_subtitle && !BG_DL_CANCEL.load(Ordering::Relaxed) {
                let sub_p = subtitle_cache_file(&item.live_id);
                let out_vtt = if layout == "side_by_side" {
                    target_dir.join(format!("{base_name}_双屏.vtt"))
                } else {
                    target_dir.join(format!("{base_name}.vtt"))
                };
                if sub_p.exists() && fs::metadata(&sub_p).map(|m| m.len() > 32).unwrap_or(false) {
                    let _ = fs::copy(&sub_p, &out_vtt);
                } else {
                    let s = fetch_subtitle_for_live(win.clone(), item.live_id.clone(), None).await;
                    if s.has_subtitle && !s.vtt.trim().is_empty() {
                        let _ = fs::write(&out_vtt, s.vtt.as_bytes());
                    }
                }
            }
        }
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        if let Ok(mut g) = bg_dl_status().lock() {
            g.running = false;
            g.cancelled = BG_DL_CANCEL.load(Ordering::Relaxed);
            g.pct = if g.cancelled { g.pct } else { 100 };
            g.stage = if g.cancelled { "已取消下载".to_string() } else { "下载完成".to_string() };
            g.finished_at_ms = now_ms;
            let _ = win.emit("bg-dl-status", g.clone());
        }
    });

    Ok(get_bg_video_download_status())
}

