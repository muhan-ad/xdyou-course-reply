// ==================== Visual PPT Two-Stage Workflow ====================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PptPreviewResult {
    ok: bool,
    manifest_path: Option<String>,
    slides: Vec<serde_json::Value>,
    error: Option<String>,
}

#[tauri::command]
async fn start_ppt_preview(
    window: WebviewWindow,
    mp4_url: String,
    output_name: String,
    keep_brief: bool,
) -> Result<PptPreviewResult, String> {
    let Some(script_path) = find_extract_script() else {
        return Ok(PptPreviewResult {
            ok: false,
            manifest_path: None,
            slides: Vec::new(),
            error: Some("未找到 tools/extract_ppt.py".to_string()),
        });
    };

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let session_dir = app_data_root()
        .join("ppt_sessions")
        .join(format!("{}_{now_ms}", sanitize_key(&output_name)));
    let _ = fs::create_dir_all(&session_dir);

    let win = window.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("python");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.arg(&script_path)
            .arg(&mp4_url)
            .arg("--mode")
            .arg("preview")
            .arg("--json-progress")
            .arg("--session-dir")
            .arg(&session_dir)
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .env("PYTHONUNBUFFERED", "1");
        if keep_brief {
            cmd.arg("--keep-brief");
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| format!("启动提取进程失败: {e}"))?;
        let mut manifest_path: Option<String> = None;
        let mut slides: Vec<serde_json::Value> = Vec::new();
        let mut last_error: Option<String> = None;

        // Drain stderr concurrently on its own thread to prevent pipe deadlock
        let stderr_handle = child.stderr.take().map(|stderr| {
            std::thread::spawn(move || {
                let mut buf = String::new();
                let reader = BufReader::new(stderr);
                for line in reader.lines().flatten() {
                    if !buf.is_empty() {
                        buf.push('\n');
                    }
                    buf.push_str(&line);
                }
                buf
            })
        });

        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().flatten() {
                let trimmed = line.trim();
                if !trimmed.starts_with('{') {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    let _ = win.emit("ppt-progress", &val);
                    if val.get("stage").and_then(|s| s.as_str()) == Some("done") {
                        manifest_path = val
                            .get("manifest_path")
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_string());
                        if let Some(arr) = val.get("slides").and_then(|s| s.as_array()) {
                            slides = arr.clone();
                        }
                    } else if val.get("stage").and_then(|s| s.as_str()) == Some("error") {
                        last_error = val
                            .get("msg")
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_string());
                    }
                }
            }
        }

        let stderr_buf = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        let status = child.wait().map_err(|e| e.to_string())?;
        if status.success() && manifest_path.is_some() {
            Ok(PptPreviewResult {
                ok: true,
                manifest_path,
                slides,
                error: None,
            })
        } else {
            let detail = last_error.or_else(|| {
                let trimmed = stderr_buf.trim().to_string();
                if trimmed.is_empty() { None } else { Some(trimmed) }
            });
            Ok(PptPreviewResult {
                ok: false,
                manifest_path: None,
                slides: Vec::new(),
                error: detail.or_else(|| Some("PPT 预览提取失败".to_string())),
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    res
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PptExportResult {
    ok: bool,
    out_dir: Option<String>,
    pdf_path: Option<String>,
    md_path: Option<String>,
    message: Option<String>,
    error: Option<String>,
}

#[tauri::command]
async fn export_ppt_from_selection(
    course_name: String,
    manifest_path: String,
    selected_ids: Vec<String>,
    output_name: String,
    custom_pick: bool,
    vtt_content: Option<String>,
) -> Result<PptExportResult, String> {
    let current_default = get_course_ppt_dir(course_name.clone());
    let target_dir = if custom_pick || current_default.trim().is_empty() {
        let mut dialog = rfd::FileDialog::new().set_title("选择 PPT 保存文件夹");
        let init = PathBuf::from(&current_default);
        if init.exists() {
            dialog = dialog.set_directory(init);
        }
        let Some(picked) = dialog.pick_folder() else {
            return Ok(PptExportResult {
                ok: false,
                out_dir: None,
                pdf_path: None,
                md_path: None,
                message: None,
                error: Some("cancelled".to_string()),
            });
        };
        let picked_str = picked.to_string_lossy().to_string();
        // Update this course's default PPT save path automatically!
        let _ = set_course_ppt_dir(course_name, picked_str);
        picked
    } else {
        let p = PathBuf::from(&current_default);
        let _ = fs::create_dir_all(&p);
        p
    };

    let Some(script_path) = find_extract_script() else {
        return Ok(PptExportResult {
            ok: false,
            out_dir: None,
            pdf_path: None,
            md_path: None,
            message: None,
            error: Some("未找到 tools/extract_ppt.py".to_string()),
        });
    };

    let selected_json = serde_json::to_string(&selected_ids).map_err(|e| e.to_string())?;
    let mut temp_vtt: Option<PathBuf> = None;
    if let Some(vtt) = vtt_content.filter(|s| !s.trim().is_empty()) {
        let vtt_path = app_data_root().join("temp_export.vtt");
        let _ = fs::write(&vtt_path, vtt.as_bytes());
        temp_vtt = Some(vtt_path);
    }

    let out_dir_str = target_dir.to_string_lossy().to_string();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("python");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.arg(&script_path)
            .arg("--mode")
            .arg("export")
            .arg("--json-progress")
            .arg("--manifest")
            .arg(&manifest_path)
            .arg("--selected")
            .arg(&selected_json)
            .arg("--out-dir")
            .arg(&target_dir)
            .arg("-o")
            .arg(&output_name);
        if let Some(ref vp) = temp_vtt {
            cmd.arg("--vtt").arg(vp);
        }
        let out = cmd.output().map_err(|e| format!("启动导出失败: {e}"))?;
        if let Some(vp) = temp_vtt {
            let _ = fs::remove_file(vp);
        }

        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut pdf_path = None;
        let mut md_path = None;
        let mut err_msg = None;
        for line in stdout.lines() {
            let t = line.trim();
            if !t.starts_with('{') {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(t) {
                if val.get("stage").and_then(|s| s.as_str()) == Some("done") {
                    pdf_path = val.get("pdf_path").and_then(|s| s.as_str()).map(|s| s.to_string());
                    md_path = val.get("md_path").and_then(|s| s.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());
                } else if val.get("stage").and_then(|s| s.as_str()) == Some("error") {
                    err_msg = val.get("msg").and_then(|s| s.as_str()).map(|s| s.to_string());
                }
            }
        }

        if out.status.success() {
            Ok(PptExportResult {
                ok: true,
                out_dir: Some(out_dir_str.clone()),
                pdf_path,
                md_path,
                message: Some(format!("已导出到：{}", out_dir_str)),
                error: None,
            })
        } else {
            Ok(PptExportResult {
                ok: false,
                out_dir: Some(out_dir_str),
                pdf_path: None,
                md_path: None,
                message: None,
                error: err_msg.or_else(|| Some("PDF 导出失败".to_string())),
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    res
}

#[tauri::command]
async fn run_ppt_extract(
    mp4_url: String,
    output_name: String,
    keep_brief: bool,
    custom_pick: Option<bool>,
) -> Result<SimpleResult, String> {
    let want_pick = custom_pick.unwrap_or(false);
    let saved_default = fs::read_to_string(last_dir_file_path())
        .ok()
        .map(|s| PathBuf::from(s.trim().to_string()))
        .filter(|p| !p.as_os_str().is_empty() && p.exists());

    let picked_dir = if want_pick || saved_default.is_none() {
        let mut dialog = rfd::FileDialog::new().set_title("选择 PPT 保存文件夹");
        if let Some(ref d) = saved_default {
            dialog = dialog.set_directory(d);
        }
        let Some(dir) = dialog.pick_folder() else {
            return Ok(SimpleResult {
                ok: false,
                message: None,
                error: Some("cancelled".to_string()),
            });
        };
        dir
    } else {
        saved_default.unwrap()
    };

    let Some(script_path) = find_extract_script() else {
        return Ok(SimpleResult {
            ok: false,
            message: None,
            error: Some("未找到 tools/extract_ppt.py 脚本".to_string()),
        });
    };

    let mut cmd = Command::new("python");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.arg(&script_path)
        .arg(&mp4_url)
        .arg("-o")
        .arg(&output_name)
        .arg("--out-dir")
        .arg(&picked_dir);
    if keep_brief {
        cmd.arg("--keep-brief");
    }

    let out = tauri::async_runtime::spawn_blocking(move || cmd.output())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("启动 Python 失败: {e}"))?;

    if out.status.success() {
        Ok(SimpleResult {
            ok: true,
            message: Some(format!("PPT 提取完成！已保存到：{}", picked_dir.display())),
            error: None,
        })
    } else {
        Ok(SimpleResult {
            ok: false,
            message: None,
            error: Some(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiPptFilterResult {
    ok: bool,
    excluded_indices: Vec<usize>,
    reasons: std::collections::HashMap<String, String>,
    error: Option<String>,
    usage: AiPptFilterUsage,
}

#[tauri::command]
async fn ai_filter_ppt_slides(window: WebviewWindow, slides: Vec<String>) -> AiPptFilterResult {
    let total_slides = slides.len();
    if slides.is_empty() {
        return AiPptFilterResult {
            ok: true,
            excluded_indices: Vec::new(),
            reasons: std::collections::HashMap::new(),
            error: None,
            usage: AiPptFilterUsage::default(),
        };
    }
    let res = tauri::async_runtime::spawn_blocking(move || {
        let start_inst = std::time::Instant::now();
        let cfg = load_stored_ai_config();
        let follow = cfg.vision_follow_text.unwrap_or(true);
        let (base_url, model, api_key) = if follow {
            let k = if cfg.encrypted_api_key.is_empty() {
                String::new()
            } else {
                dpapi_unprotect(&cfg.encrypted_api_key).unwrap_or_default()
            };
            (
                cfg.base_url.trim().trim_end_matches('/').to_string(),
                cfg.model.trim().to_string(),
                k,
            )
        } else {
            let enc_vk = cfg.encrypted_vision_api_key.as_deref().unwrap_or("");
            let k = if !enc_vk.is_empty() {
                dpapi_unprotect(enc_vk).unwrap_or_default()
            } else if !cfg.encrypted_api_key.is_empty() {
                dpapi_unprotect(&cfg.encrypted_api_key).unwrap_or_default()
            } else {
                String::new()
            };
            let vb = cfg
                .vision_base_url
                .as_deref()
                .unwrap_or("")
                .trim()
                .trim_end_matches('/');
            let vm = cfg.vision_model.as_deref().unwrap_or("").trim();
            (
                if vb.is_empty() {
                    cfg.base_url.trim().trim_end_matches('/').to_string()
                } else {
                    vb.to_string()
                },
                if vm.is_empty() {
                    cfg.model.trim().to_string()
                } else {
                    vm.to_string()
                },
                k,
            )
        };
        if base_url.is_empty() || model.is_empty() {
            return AiPptFilterResult {
                ok: false,
                excluded_indices: Vec::new(),
                reasons: std::collections::HashMap::new(),
                error: Some("请先在「设置 → AI 模型配置」中配置支持视觉（Vision）的模型".to_string()),
                usage: AiPptFilterUsage::default(),
            };
        }

        let endpoint = format!("{base_url}/chat/completions");
        let chunk_size = 6usize;
        let chunks: Vec<(usize, Vec<String>)> = slides
            .chunks(chunk_size)
            .enumerate()
            .map(|(ci, c)| (ci * chunk_size, c.to_vec()))
            .collect();
        let workers = std::cmp::min(3usize, std::cmp::max(1usize, chunks.len()));
        let next_idx = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let done_slides = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let shared = std::sync::Arc::new(Mutex::new((
            Vec::<usize>::new(),
            std::collections::HashMap::<String, String>::new(),
            0u64, // prompt_tokens
            0u64, // completion_tokens
            0u64, // cached_tokens
            Option::<String>::None, // first error
        )));

        let mut handles = Vec::new();
        for _ in 0..workers {
            let next_idx = next_idx.clone();
            let done_slides = done_slides.clone();
            let shared = shared.clone();
            let chunks_ref = chunks.clone();
            let endpoint = endpoint.clone();
            let model = model.clone();
            let api_key = api_key.clone();
            let win = window.clone();

            handles.push(std::thread::spawn(move || {
                let agent = ureq::AgentBuilder::new()
                    .timeout_connect(std::time::Duration::from_secs(15))
                    .timeout_read(std::time::Duration::from_secs(60))
                    .build();

                loop {
                    let ci = next_idx.fetch_add(1, Ordering::Relaxed);
                    if ci >= chunks_ref.len() {
                        break;
                    }
                    let (offset, chunk) = &chunks_ref[ci];
                    let chunk_len = chunk.len();
                    let mut content: Vec<serde_json::Value> = Vec::new();
                    content.push(serde_json::json!({
                        "type": "text",
                        "text": "检查课堂截图，严格使用每张前的原编号。仅排除签到二维码、空白、非课件等废页，勿误删正常页。逐张在reasons转写清晰可见的题干、条件、选项、公式、图示、教师板书步骤；不补造或自行求解，模糊处注明。每张都返回。仅JSON：{\"exclude\":[废页编号],\"reasons\":{\"编号\":\"原文或废页原因\"}}。"
                    }));
                    for (j, path) in chunk.iter().enumerate() {
                        let idx = offset + j;
                        if let Ok(bytes) = fs::read(path) {
                            let mime = if path.to_lowercase().ends_with(".jpg") || path.to_lowercase().ends_with(".jpeg") {
                                "image/jpeg"
                            } else {
                                "image/png"
                            };
                            let data_url = format!("data:{mime};base64,{}", base64_encode(&bytes));
                            content.push(serde_json::json!({
                                "type": "text",
                                "text": format!("图片编号: {idx}")
                            }));
                            content.push(serde_json::json!({
                                "type": "image_url",
                                "image_url": { "url": data_url }
                            }));
                        }
                    }

                    // Try disabling reasoning/thinking first; auto-fallback on 400 if provider rejects it
                    let send_once = |disable_thinking: bool| -> Result<String, (u16, String)> {
                        let mut payload = serde_json::json!({
                            "model": model,
                            "temperature": 0.0,
                            "messages": [{ "role": "user", "content": content }]
                        });
                        if disable_thinking {
                            if let Some(obj) = payload.as_object_mut() {
                                obj.insert("thinking".to_string(), serde_json::json!({ "type": "disabled" }));
                                obj.insert("reasoning_effort".to_string(), serde_json::json!("none"));
                            }
                        }
                        let mut req = agent.post(&endpoint).set("Content-Type", "application/json");
                        if !api_key.is_empty() {
                            req = req.set("Authorization", &format!("Bearer {api_key}"));
                        }
                        let payload_str = serde_json::to_string(&payload).map_err(|e| (0u16, e.to_string()))?;
                        match req.send_string(&payload_str) {
                            Ok(r) => r.into_string().map_err(|e| (0u16, e.to_string())),
                            Err(ureq::Error::Status(code, r)) => {
                                let body = r.into_string().unwrap_or_default();
                                Err((code, format!("HTTP {code}: {}", &body.chars().take(240).collect::<String>())))
                            }
                            Err(e) => Err((0u16, e.to_string())),
                        }
                    };

                    let raw_text = match send_once(true) {
                        Ok(s) => s,
                        Err((400, _)) => match send_once(false) {
                            Ok(s) => s,
                            Err((_, msg)) => {
                                if let Ok(mut g) = shared.lock() {
                                    if g.5.is_none() {
                                        g.5 = Some(format!("AI 视觉筛选请求失败：{msg}"));
                                    }
                                }
                                done_slides.fetch_add(chunk_len, Ordering::Relaxed);
                                continue;
                            }
                        },
                        Err((_, msg)) => {
                            if let Ok(mut g) = shared.lock() {
                                if g.5.is_none() {
                                    g.5 = Some(format!("AI 视觉筛选请求失败（请确认模型支持图片输入）：{msg}"));
                                }
                            }
                            done_slides.fetch_add(chunk_len, Ordering::Relaxed);
                            continue;
                        }
                    };

                    let mut batch_excl: Vec<usize> = Vec::new();
                    let mut batch_reasons = std::collections::HashMap::<String, String>::new();
                    let mut b_pt = 0u64;
                    let mut b_ct = 0u64;
                    let mut b_ca = 0u64;
                    if let Ok(body) = serde_json::from_str::<serde_json::Value>(&raw_text) {
                        if let Some(u) = body.get("usage") {
                            b_pt = u.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            b_ct = u.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            b_ca = u
                                .pointer("/prompt_tokens_details/cached_tokens")
                                .or_else(|| u.get("prompt_cache_hit_tokens"))
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                        }
                        let txt = body
                            .pointer("/choices/0/message/content")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if let (Some(st), Some(en)) = (txt.find('{'), txt.rfind('}')) {
                            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&txt[st..=en]) {
                                if let Some(arr) = parsed.get("exclude").and_then(|v| v.as_array()) {
                                    for item in arr {
                                        if let Some(n) = item.as_u64() {
                                            let idx = n as usize;
                                            if idx < total_slides && !batch_excl.contains(&idx) {
                                                batch_excl.push(idx);
                                            }
                                        }
                                    }
                                }
                                if let Some(rmap) = parsed.get("reasons").and_then(|v| v.as_object()) {
                                    for (k, v) in rmap {
                                        if let Some(s) = v.as_str() {
                                            batch_reasons.insert(k.clone(), s.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }

                    let done_now = done_slides.fetch_add(chunk_len, Ordering::Relaxed) + chunk_len;
                    let total_excl_now = if let Ok(mut g) = shared.lock() {
                        for &idx in &batch_excl {
                            if !g.0.contains(&idx) {
                                g.0.push(idx);
                            }
                        }
                        for (k, v) in &batch_reasons {
                            g.1.insert(k.clone(), v.clone());
                        }
                        g.2 += b_pt;
                        g.3 += b_ct;
                        g.4 += b_ca;
                        g.0.len()
                    } else {
                        0
                    };

                    let _ = win.emit(
                        "ppt-ai-progress",
                        serde_json::json!({
                            "done": done_now,
                            "total": total_slides,
                            "excludedCount": total_excl_now,
                            "batchExcluded": batch_excl,
                            "batchReasons": batch_reasons,
                        }),
                    );
                }
            }));
        }

        for h in handles {
            let _ = h.join();
        }
        let duration_ms = start_inst.elapsed().as_millis() as u64;
        let (excluded, reasons, pt, ct, ca, first_err) = match shared.lock() {
            Ok(g) => (g.0.clone(), g.1.clone(), g.2, g.3, g.4, g.5.clone()),
            Err(_) => (Vec::new(), std::collections::HashMap::new(), 0, 0, 0, Some("状态锁异常".to_string())),
        };
        if pt > 0 || ct > 0 {
            record_ai_usage("vision_ppt", &model, pt, ct, ca, total_slides as u64, duration_ms);
        }
        let ok = first_err.is_none() || !excluded.is_empty() || pt > 0;
        AiPptFilterResult {
            ok,
            excluded_indices: excluded,
            reasons,
            error: first_err,
            usage: AiPptFilterUsage {
                model,
                image_count: total_slides,
                prompt_tokens: pt,
                completion_tokens: ct,
                cached_tokens: ca,
                duration_ms,
            },
        }
    })
    .await;

    res.unwrap_or_else(|e| AiPptFilterResult {
        ok: false,
        excluded_indices: Vec::new(),
        reasons: std::collections::HashMap::new(),
        error: Some(format!("AI 筛选任务异常：{e}")),
        usage: AiPptFilterUsage::default(),
    })
}

#[tauri::command]
fn export_ppt_filter_pack(
    suggested_name: String,
    course_name: String,
    slide_paths: Vec<String>,
) -> Result<SimpleResult, String> {
    if slide_paths.is_empty() {
        return Err("当前没有可导出的 PPT 截图".to_string());
    }
    let fname = if suggested_name.ends_with(".zip") {
        suggested_name
    } else {
        format!("{suggested_name}.zip")
    };
    let save_path = rfd::FileDialog::new()
        .set_title("导出外部 AI PPT 筛选包 (.zip)")
        .set_file_name(&fname)
        .add_filter("ZIP 压缩包", &["zip"])
        .save_file();
    let Some(zip_path) = save_path else {
        return Ok(SimpleResult { ok: false, message: None, error: Some("cancelled".to_string()) });
    };
    let tmp_dir = std::env::temp_dir().join(format!(
        "xrh_ppt_ext_{}",
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
    ));
    let slides_dir = tmp_dir.join("slides");
    let _ = fs::create_dir_all(&slides_dir);
    for (idx, p) in slide_paths.iter().enumerate() {
        let src = PathBuf::from(p);
        if src.exists() {
            let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("png");
            let dst = slides_dir.join(format!("{:03}.{}", idx, ext));
            let _ = fs::copy(&src, &dst);
        }
    }
    let prompt = format!(
        "# 外部 AI PPT 废页筛选指南\n\n\
         课程：**《{course_name}》**，共 **{}** 张截图（位于 `slides/` 目录，文件名即编号：`000`～`{:03}`）。\n\n\
         ## 任务\n\
         请逐张查看 `slides/` 里的截图，找出明显**不是有效 PPT 课件页**的废页（例如：签到二维码、Windows/macOS 桌面任务栏、黑屏/空白/过渡模糊帧、弹窗广告、嵌入视频画面）。\n\
         **严禁误删包含公式、文字、图表的正常 PPT 页。**\n\n\
         ## 必须产出的文件\n\
         请输出一个名为 **`ppt_filter_result.json`** 的 JSON 文件，严格使用如下格式（编号为整数，从 0 开始）：\n\n\
         ```json\n{{\n  \"format\": \"xrh-ppt-filter-result\",\n  \"version\": 1,\n  \"exclude\": [3, 12],\n  \"reasons\": {{\n    \"3\": \"签到二维码\",\n    \"12\": \"过渡模糊帧\"\n  }}\n}}\n```\n\n\
         如果全部正常，则 `\"exclude\": []`, `\"reasons\": {{}}`。\n\
         完成后将 `ppt_filter_result.json` 交给用户，用户在「西电课程回放中心」PPT 预览页点击 **「导入外部 AI 筛选结果」** 即可一键标灰复核。\n",
        slide_paths.len(),
        slide_paths.len().saturating_sub(1)
    );
    let _ = fs::write(tmp_dir.join("PROMPT_给AI的操作指南.md"), prompt.as_bytes());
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
            message: Some(format!("已导出外部 AI 筛选包（{} 张）：{}", slide_paths.len(), zip_path.display())),
            error: None,
        })
    } else {
        Err(format!("打包 ZIP 失败: {}", String::from_utf8_lossy(&out.stderr)))
    }
}

#[tauri::command]
fn pick_and_read_ppt_filter_result() -> Result<Option<serde_json::Value>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("导入外部 AI PPT 筛选结果 (.json)")
        .add_filter("JSON 文件", &["json"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取文件失败: {e}"))?;
    let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("JSON 格式无效: {e}"))?;
    Ok(Some(val))
}

// ==================== Background PPT Batch Manager & History ====================

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PptHistoryItem {
    id: String,
    course_name: String,
    live_id: String,
    label: String,
    manifest_path: String,
    slide_count: usize,
    created_at: String,
}

fn ppt_history_path(ak: &str) -> PathBuf {
    app_data_root().join(format!("ppt_history_{ak}.json"))
}

fn read_ppt_history(ak: &str) -> Vec<PptHistoryItem> {
    read_json_logged(&ppt_history_path(ak), &format!("ppt_history:{ak}"))
}

fn write_ppt_history(ak: &str, items: &[PptHistoryItem]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    fs::write(ppt_history_path(ak), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_ppt_history(account_key: Option<String>) -> Vec<PptHistoryItem> {
    let ak = active_account_key(account_key);
    read_ppt_history(&ak)
}

#[tauri::command]
fn delete_ppt_history(id: String, account_key: Option<String>) -> Result<(), String> {
    let ak = active_account_key(account_key);
    let mut items = read_ppt_history(&ak);
    items.retain(|i| i.id != id);
    write_ppt_history(&ak, &items)
}

#[tauri::command]
async fn load_ppt_manifest(manifest_path: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&manifest_path);
        if !p.exists() {
            return Err("未找到 PPT 预览清单文件（可能已被清理）".to_string());
        }
        let raw = fs::read_to_string(&p).map_err(|e| format!("读取清单失败: {e}"))?;
        let mut val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("解析清单失败: {e}"))?;
        let mut wrote_thumbs = false;
        // Ensure thumb data URLs exist when reopening history, caching them back to manifest.json once!
        if let Some(slides) = val.get_mut("slides").and_then(|v| v.as_array_mut()) {
            for s in slides.iter_mut() {
                let has_thumb = s.get("thumb").and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false);
                if !has_thumb {
                    if let Some(fp) = s.get("path").and_then(|v| v.as_str()).map(|x| x.to_string()) {
                        if let Ok(bytes) = fs::read(&fp) {
                            let url = format!("data:image/png;base64,{}", base64_encode(&bytes));
                            if let Some(obj) = s.as_object_mut() {
                                obj.insert("thumb".to_string(), serde_json::json!(url));
                                wrote_thumbs = true;
                            }
                        }
                    }
                }
            }
        }
        if wrote_thumbs {
            if let Ok(updated_json) = serde_json::to_string(&val) {
                let _ = fs::write(&p, updated_json);
            }
        }
        // Attach persisted AI filter results (if any) from sibling ai_filter.json
        let filter_path = p.parent().map(|d| d.join("ai_filter.json"));
        if let Some(fp) = filter_path {
            if fp.exists() {
                if let Ok(fraw) = fs::read_to_string(&fp) {
                    if let Ok(fval) = serde_json::from_str::<serde_json::Value>(&fraw) {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("aiExcludedMap".to_string(), fval);
                        }
                    }
                }
            }
        }
        Ok(val)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn save_ppt_ai_filter(manifest_path: String, excluded_map: serde_json::Value) -> Result<(), String> {
    let p = PathBuf::from(&manifest_path);
    let Some(dir) = p.parent() else {
        return Err("无效的清单路径".to_string());
    };
    let fp = dir.join("ai_filter.json");
    let json = serde_json::to_string_pretty(&excluded_map).map_err(|e| e.to_string())?;
    fs::write(&fp, json).map_err(|e| e.to_string())
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BgPptReqItem {
    live_id: String,
    label: String,
    mp4_url: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgPptTaskItem {
    id: String,
    live_id: String,
    label: String,
    status: String, // "pending" | "running" | "done" | "error" | "cancelled"
    pct: f64,
    msg: String,
    error: String,
    manifest_path: String,
    slide_count: usize,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BgPptBatchStatus {
    running: bool,
    cancelled: bool,
    course_name: String,
    items: Vec<BgPptTaskItem>,
    finished_at_ms: u64,
}

#[derive(Clone, Default)]
struct BgPptCtx {
    course_name: String,
    account_key: Option<String>,
    keep_brief: bool,
    reqs: Vec<BgPptReqItem>,
}

static BG_PPT_STATUS: OnceLock<Mutex<BgPptBatchStatus>> = OnceLock::new();
static BG_PPT_CANCEL: OnceLock<AtomicBool> = OnceLock::new();
static BG_PPT_CTX: OnceLock<Mutex<BgPptCtx>> = OnceLock::new();

fn bg_ppt_status() -> &'static Mutex<BgPptBatchStatus> {
    BG_PPT_STATUS.get_or_init(|| Mutex::new(BgPptBatchStatus::default()))
}
fn bg_ppt_cancel() -> &'static AtomicBool {
    BG_PPT_CANCEL.get_or_init(|| AtomicBool::new(false))
}
fn bg_ppt_ctx() -> &'static Mutex<BgPptCtx> {
    BG_PPT_CTX.get_or_init(|| Mutex::new(BgPptCtx::default()))
}

fn emit_bg_ppt(window: &WebviewWindow) {
    if let Ok(g) = bg_ppt_status().lock() {
        let _ = window.emit("bg-ppt-status", g.clone());
    }
}

fn run_one_bg_ppt_extract(
    window: &WebviewWindow,
    idx: usize,
    course_name: &str,
    ak: &str,
    keep_brief: bool,
    req: &BgPptReqItem,
) {
    let Some(script_path) = find_extract_script() else {
        if let Ok(mut g) = bg_ppt_status().lock() {
            if let Some(it) = g.items.get_mut(idx) {
                it.status = "error".to_string();
                it.error = "未找到 tools/extract_ppt.py".to_string();
            }
        }
        emit_bg_ppt(window);
        return;
    };

    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let session_dir = app_data_root()
        .join("ppt_sessions")
        .join(format!("{}_{now_ms}", sanitize_key(&format!("{}_{}", course_name, req.label))));
    let _ = fs::create_dir_all(&session_dir);

    let mut cmd = Command::new("python");
    cmd.arg(&script_path)
        .arg(&req.mp4_url)
        .arg("--mode")
        .arg("preview")
        .arg("--json-progress")
        .arg("--session-dir")
        .arg(&session_dir)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .env("PYTHONUNBUFFERED", "1");
    if keep_brief {
        cmd.arg("--keep-brief");
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if let Ok(mut g) = bg_ppt_status().lock() {
                if let Some(it) = g.items.get_mut(idx) {
                    it.status = "error".to_string();
                    it.error = format!("启动提取进程失败: {e}");
                }
            }
            emit_bg_ppt(window);
            return;
        }
    };

    let mut manifest_path = String::new();
    let mut slide_count = 0usize;
    let mut last_err = String::new();

    let stderr_handle = child.stderr.take().map(|stderr| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            for line in BufReader::new(stderr).lines().flatten() {
                if !buf.is_empty() { buf.push('\n'); }
                buf.push_str(&line);
            }
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().flatten() {
            if bg_ppt_cancel().load(Ordering::Relaxed) {
                let _ = child.kill();
                break;
            }
            let t = line.trim();
            if !t.starts_with('{') { continue; }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(t) {
                let pct = val.get("pct").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let msg = val.get("msg").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let stage = val.get("stage").and_then(|v| v.as_str()).unwrap_or("");
                if stage == "done" {
                    manifest_path = val.get("manifest_path").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    slide_count = val.get("slides").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
                } else if stage == "error" {
                    last_err = msg.clone();
                }
                if let Ok(mut g) = bg_ppt_status().lock() {
                    if let Some(it) = g.items.get_mut(idx) {
                        it.pct = pct;
                        it.msg = msg;
                    }
                }
                emit_bg_ppt(window);
            }
        }
    }

    let stderr_buf = stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();
    let status = child.wait();

    if bg_ppt_cancel().load(Ordering::Relaxed) {
        if let Ok(mut g) = bg_ppt_status().lock() {
            if let Some(it) = g.items.get_mut(idx) {
                it.status = "cancelled".to_string();
            }
        }
        emit_bg_ppt(window);
        return;
    }

    let ok = status.map(|s| s.success()).unwrap_or(false) && !manifest_path.is_empty();
    if ok {
        let mut hist = read_ppt_history(ak);
        let h_now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        hist.insert(
            0,
            PptHistoryItem {
                id: format!("ppt_{h_now}"),
                course_name: course_name.to_string(),
                live_id: req.live_id.clone(),
                label: req.label.clone(),
                manifest_path: manifest_path.clone(),
                slide_count,
                created_at: format!("{h_now}"),
            },
        );
        if hist.len() > 200 { hist.truncate(200); }
        let _ = write_ppt_history(ak, &hist);
        if let Ok(mut g) = bg_ppt_status().lock() {
            if let Some(it) = g.items.get_mut(idx) {
                it.status = "done".to_string();
                it.pct = 100.0;
                it.msg = format!("已完成 · {slide_count} 页");
                it.manifest_path = manifest_path;
                it.slide_count = slide_count;
            }
        }
    } else {
        let err_msg = if !last_err.is_empty() {
            last_err
        } else if !stderr_buf.trim().is_empty() {
            stderr_buf.trim().chars().take(240).collect()
        } else {
            "PPT 提取失败".to_string()
        };
        append_log_internal("ERROR", "bg_ppt", &req.label, &err_msg);
        if let Ok(mut g) = bg_ppt_status().lock() {
            if let Some(it) = g.items.get_mut(idx) {
                it.status = "error".to_string();
                it.error = err_msg;
            }
        }
    }
    emit_bg_ppt(window);
}

#[tauri::command]
fn get_bg_ppt_status() -> BgPptBatchStatus {
    bg_ppt_status().lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn cancel_bg_ppt_batch() {
    bg_ppt_cancel().store(true, Ordering::Relaxed);
    if let Ok(mut g) = bg_ppt_status().lock() {
        g.cancelled = true;
    }
}

#[tauri::command]
fn clear_bg_ppt_status() {
    if let Ok(mut g) = bg_ppt_status().lock() {
        if !g.running {
            *g = BgPptBatchStatus::default();
        }
    }
}

#[tauri::command]
fn start_bg_ppt_batch(
    window: WebviewWindow,
    course_name: String,
    account_key: Option<String>,
    keep_brief: bool,
    items: Vec<BgPptReqItem>,
) -> Result<BgPptBatchStatus, String> {
    if items.is_empty() {
        return Err("未选择需要提取的课次".to_string());
    }
    {
        let mut g = bg_ppt_status().lock().map_err(|e| e.to_string())?;
        if g.running {
            return Ok(g.clone());
        }
        let task_items: Vec<BgPptTaskItem> = items
            .iter()
            .map(|r| BgPptTaskItem {
                id: r.live_id.clone(),
                live_id: r.live_id.clone(),
                label: r.label.clone(),
                status: "pending".to_string(),
                pct: 0.0,
                msg: "排队中".to_string(),
                error: String::new(),
                manifest_path: String::new(),
                slide_count: 0,
            })
            .collect();
        *g = BgPptBatchStatus {
            running: true,
            cancelled: false,
            course_name: course_name.clone(),
            items: task_items,
            finished_at_ms: 0,
        };
    }
    bg_ppt_cancel().store(false, Ordering::Relaxed);
    if let Ok(mut c) = bg_ppt_ctx().lock() {
        *c = BgPptCtx {
            course_name: course_name.clone(),
            account_key: account_key.clone(),
            keep_brief,
            reqs: items.clone(),
        };
    }
    let ak = active_account_key(account_key);
    let win = window.clone();
    std::thread::spawn(move || {
        for (idx, req) in items.iter().enumerate() {
            if bg_ppt_cancel().load(Ordering::Relaxed) {
                if let Ok(mut g) = bg_ppt_status().lock() {
                    if let Some(it) = g.items.get_mut(idx) {
                        if it.status == "pending" { it.status = "cancelled".to_string(); }
                    }
                }
                continue;
            }
            if let Ok(mut g) = bg_ppt_status().lock() {
                if let Some(it) = g.items.get_mut(idx) {
                    it.status = "running".to_string();
                    it.msg = "正在启动抽帧…".to_string();
                }
            }
            emit_bg_ppt(&win);
            run_one_bg_ppt_extract(&win, idx, &course_name, &ak, keep_brief, req);
        }
        if let Ok(mut g) = bg_ppt_status().lock() {
            g.running = false;
            g.finished_at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        }
        emit_bg_ppt(&win);
    });
    Ok(get_bg_ppt_status())
}

#[tauri::command]
fn retry_bg_ppt_item(window: WebviewWindow, live_id: String) -> Result<BgPptBatchStatus, String> {
    let ctx = bg_ppt_ctx().lock().map_err(|e| e.to_string())?.clone();
    let Some(req) = ctx.reqs.iter().find(|r| r.live_id == live_id).cloned() else {
        return Err("未找到可重试的任务项".to_string());
    };
    let idx = {
        let mut g = bg_ppt_status().lock().map_err(|e| e.to_string())?;
        if g.running {
            return Err("当前已有 PPT 提取任务正在运行".to_string());
        }
        let Some(pos) = g.items.iter().position(|it| it.live_id == live_id) else {
            return Err("队列中未找到该任务".to_string());
        };
        g.running = true;
        g.cancelled = false;
        g.items[pos].status = "running".to_string();
        g.items[pos].pct = 0.0;
        g.items[pos].error = String::new();
        g.items[pos].msg = "正在重试抽帧…".to_string();
        pos
    };
    bg_ppt_cancel().store(false, Ordering::Relaxed);
    let ak = active_account_key(ctx.account_key);
    let win = window.clone();
    emit_bg_ppt(&win);
    std::thread::spawn(move || {
        run_one_bg_ppt_extract(&win, idx, &ctx.course_name, &ak, ctx.keep_brief, &req);
        if let Ok(mut g) = bg_ppt_status().lock() {
            g.running = false;
            g.finished_at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        }
        emit_bg_ppt(&win);
    });
    Ok(get_bg_ppt_status())
}

