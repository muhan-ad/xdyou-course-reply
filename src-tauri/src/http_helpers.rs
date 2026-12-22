// ==================== Window Controls (Frameless) ====================

#[tauri::command]
fn window_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: WebviewWindow) -> Result<bool, String> {
    let is_max = window.is_maximized().map_err(|e| e.to_string())?;
    if is_max {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn window_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_start_dragging(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

// ==================== HTTP Helpers ====================

fn collect_cookie_header(window: &WebviewWindow, url_str: &str) -> String {
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    let origins = [
        url_str,
        "https://newesxidian.chaoxing.com/",
        "https://newes.chaoxing.com/",
        "http://newes.chaoxing.com/",
    ];
    for origin in origins {
        if let Ok(parsed) = origin.parse::<tauri::Url>() {
            if let Ok(cookies) = window.cookies_for_url(parsed) {
                for c in cookies {
                    map.entry(c.name().to_string())
                        .or_insert_with(|| c.value().to_string());
                }
            }
        }
    }
    map.into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn http_get_with_cookies_ref(cookie_header: &str, url: &str, referer: &str) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(6))
        .timeout_read(Duration::from_secs(12))
        .timeout(Duration::from_secs(15))
        .build();
    let mut req = agent
        .get(url)
        .set(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        )
        .set("Referer", referer);
    if !cookie_header.is_empty() {
        req = req.set("Cookie", cookie_header);
    }
    let resp = req.call().map_err(|e| format!("HTTP 请求失败: {e}"))?;
    resp.into_string().map_err(|e| format!("读取响应失败: {e}"))
}

fn http_get_with_cookies(cookie_header: &str, url: &str) -> Result<String, String> {
    http_get_with_cookies_ref(cookie_header, url, "https://newesxidian.chaoxing.com/")
}

fn extract_work_detail_id(html: &str) -> Option<String> {
    let marker = "workDetailId=";
    let pos = html.find(marker)?;
    let rest = &html[pos + marker.len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() { None } else { Some(digits) }
}

fn url_path_key(url: &str) -> String {
    url.split('?').next().unwrap_or(url).to_string()
}

fn extract_mp4_urls(html: &str) -> Vec<String> {
    // Decode double-encoding first (%25 -> %), then single URL encoding & HTML/JSON escapes
    let normalized = html
        .replace("%25", "%")
        .replace("\\/", "/")
        .replace("&amp;", "&")
        .replace("\\u0026", "&")
        .replace("%3A", ":")
        .replace("%3a", ":")
        .replace("%2F", "/")
        .replace("%2f", "/")
        .replace("%3F", "?")
        .replace("%3f", "?")
        .replace("%3D", "=")
        .replace("%3d", "=")
        .replace("%26", "&")
        .replace("%2C", ",")
        .replace("%2c", ",")
        .replace("%7B", "{")
        .replace("%7b", "{")
        .replace("%7D", "}")
        .replace("%7d", "}")
        .replace("%22", "\"")
        .replace("%27", "'");
    let mut urls: Vec<String> = Vec::new();
    let mut seen_paths: Vec<String> = Vec::new();
    let mut push_url = |candidate: &str| {
        let trimmed = candidate.trim();
        let lower = trimmed.to_lowercase();
        let is_media = lower.contains(".mp4") || lower.contains(".m3u8");
        if is_media && (trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
            let pkey = url_path_key(trimmed);
            if !seen_paths.iter().any(|p| p == &pkey) {
                seen_paths.push(pkey);
                urls.push(trimmed.to_string());
            }
        }
    };

    // 1. Prefer canonical Chaoxing videoPath order: teacherTrack, pptVideo, studentFull
    //    so default left/right stays Teacher + PPT and the 3rd camera is Student.
    for key in ["\"teacherTrack\"", "\"pptVideo\"", "\"studentFull\""] {
        let mut pos = 0usize;
        while let Some(rel) = normalized[pos..].find(key) {
            let after_key = pos + rel + key.len();
            let rest = normalized[after_key..].trim_start();
            if let Some(after_colon) = rest.strip_prefix(':') {
                let after_ws = after_colon.trim_start();
                if let Some(after_quote) = after_ws.strip_prefix('"') {
                    if let Some(end) = after_quote.find('"') {
                        push_url(&after_quote[..end]);
                    }
                }
            }
            pos = after_key;
        }
    }

    // 2. Fallback scan for any additional unnamed MP4/M3U8 streams
    for scheme in ["https://", "http://"] {
        let mut start = 0;
        while let Some(rel) = normalized[start..].find(scheme) {
            let s = start + rel;
            let end = normalized[s..]
                .find(|c: char| matches!(c, '"' | '\'' | '<' | '>' | '\\' | ' ' | '\n' | '\r' | ')' | '}' | ']' | ',' | ';'))
                .map(|e| s + e)
                .unwrap_or(normalized.len());
            push_url(&normalized[s..end]);
            start = end;
        }
    }
    urls
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SubtitleResponse {
    ok: bool,
    live_id: String,
    work_detail_id: Option<String>,
    has_subtitle: bool,
    vtt: String,
    error: Option<String>,
}

#[tauri::command]
async fn fetch_subtitle_for_live(
    window: WebviewWindow,
    live_id: String,
    work_detail_id: Option<String>,
) -> SubtitleResponse {
    let page_url = format!(
        "{BASE_PLAYER_ORIGIN}/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId={live_id}"
    );
    let cookie_header = collect_cookie_header(&window, &page_url);

    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut wd = work_detail_id.filter(|s| !s.is_empty());
        if wd.is_none() {
            match http_get_with_cookies(&cookie_header, &page_url) {
                Ok(html) => wd = extract_work_detail_id(&html),
                Err(err) => {
                    return SubtitleResponse {
                        ok: false,
                        live_id,
                        work_detail_id: None,
                        has_subtitle: false,
                        vtt: String::new(),
                        error: Some(err),
                    };
                }
            }
        }
        let Some(wd_id) = wd else {
            return SubtitleResponse {
                ok: true,
                live_id,
                work_detail_id: None,
                has_subtitle: false,
                vtt: String::new(),
                error: None,
            };
        };
        let vtt_url = format!(
            "{BASE_PLAYER_ORIGIN}/xidianpj/smartSupervisor/getVideoSubtitles2Vtt?workDetailId={wd_id}"
        );
        let official = match http_get_with_cookies(&cookie_header, &vtt_url) {
            Ok(text) => {
                let trimmed = text.trim().to_string();
                let has_cue = trimmed.contains("-->");
                SubtitleResponse {
                    ok: true,
                    live_id: live_id.clone(),
                    work_detail_id: Some(wd_id),
                    has_subtitle: has_cue,
                    vtt: if has_cue { trimmed } else { String::new() },
                    error: None,
                }
            }
            Err(err) => SubtitleResponse {
                ok: false,
                live_id: live_id.clone(),
                work_detail_id: Some(wd_id),
                has_subtitle: false,
                vtt: String::new(),
                error: Some(err),
            },
        };
        if official.has_subtitle {
            return official;
        }
        // Fallback to locally/cloud-generated subtitle cache if present
        let cached_path = subtitle_cache_file(&live_id);
        if let Ok(cached_vtt) = fs::read_to_string(&cached_path) {
            let trimmed = cached_vtt.trim().to_string();
            if trimmed.contains("-->") {
                return SubtitleResponse {
                    ok: true,
                    live_id,
                    work_detail_id: official.work_detail_id,
                    has_subtitle: true,
                    vtt: trimmed,
                    error: None,
                };
            }
        }
        official
    })
    .await;

    res.unwrap_or_else(|e| SubtitleResponse {
        ok: false,
        live_id: String::new(),
        work_detail_id: None,
        has_subtitle: false,
        vtt: String::new(),
        error: Some(e.to_string()),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Mp4Response {
    ok: bool,
    live_id: String,
    work_detail_id: Option<String>,
    urls: Vec<String>,
    error: Option<String>,
}

fn extract_view_frame_src(html: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let idx = lower.find("id=\"viewframe\"")
        .or_else(|| lower.find("id='viewframe'"))
        .or_else(|| lower.find("playvideo2keda"))?;
    let start_bound = idx.saturating_sub(200);
    let end_bound = (idx + 600).min(html.len());
    let slice = &html[start_bound..end_bound];
    let s_low = slice.to_lowercase();
    let src_pos = s_low.find("src=\"")
        .or_else(|| s_low.find("src='"))?;
    let quote = slice.as_bytes()[src_pos + 4] as char;
    let rest = &slice[src_pos + 5..];
    let end = rest.find(quote)?;
    let raw = rest[..end].replace("&amp;", "&").trim().to_string();
    if raw.is_empty() {
        return None;
    }
    if raw.starts_with("http://") || raw.starts_with("https://") {
        Some(raw)
    } else if raw.starts_with("//") {
        Some(format!("http:{raw}"))
    } else if raw.starts_with('/') {
        Some(format!("{BASE_PLAYER_ORIGIN}{raw}"))
    } else {
        Some(format!("{BASE_PLAYER_ORIGIN}/{raw}"))
    }
}

fn strip_html_text(html: &str, max_chars: usize) -> String {
    let body_start = html.to_lowercase().find("<body").unwrap_or(0);
    let mut out = String::new();
    let mut in_tag = false;
    for ch in html[body_start..].chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            '\r' | '\n' | '\t' if !in_tag => {
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            c if !in_tag => out.push(c),
            _ => {}
        }
        if out.chars().count() >= max_chars {
            break;
        }
    }
    out.trim().to_string()
}

#[tauri::command]
async fn fetch_mp4_urls(
    window: WebviewWindow,
    live_id: String,
    work_detail_id: Option<String>,
) -> Mp4Response {
    let page_url = format!(
        "{BASE_PLAYER_ORIGIN}/xidianpj/live/viewNewCourseLive1?isStudent=1&liveId={live_id}"
    );
    let cookie_header = collect_cookie_header(&window, &page_url);

    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut wd = work_detail_id.filter(|s| !s.is_empty());
        let mut last_html_len = 0usize;
        let mut exact_iframe_url: Option<String> = None;

        let mut merged_urls: Vec<String> = Vec::new();
        let mut seen_paths: Vec<String> = Vec::new();
        let mut merge_into = |found: Vec<String>| -> usize {
            for u in found {
                let pk = url_path_key(&u);
                if !seen_paths.iter().any(|p| p == &pk) {
                    seen_paths.push(pk);
                    merged_urls.push(u);
                }
            }
            merged_urls.len()
        };

        if let Ok(html) = http_get_with_cookies_ref(&cookie_header, &page_url, "https://newesxidian.chaoxing.com/") {
            last_html_len = html.len();
            merge_into(extract_mp4_urls(&html));
            if wd.is_none() {
                wd = extract_work_detail_id(&html);
            }
            exact_iframe_url = extract_view_frame_src(&html);
        }

        let wd_q = wd.as_deref().map(|id| format!("&workDetailId={id}")).unwrap_or_default();
        let mut candidates: Vec<String> = Vec::new();
        if let Some(u) = exact_iframe_url.clone() {
            candidates.push(u.clone());
            if u.starts_with("http://") {
                candidates.push(u.replacen("http://", "https://", 1));
            }
        }
        candidates.push(format!("{BASE_PLAYER_ORIGIN}/xidianpj/frontLive/playVideo2Keda?liveId={live_id}&status=0&isshowpl=0&noLiveStream=0{wd_q}"));
        candidates.push(format!("https://newes.chaoxing.com/xidianpj/frontLive/playVideo2Keda?liveId={live_id}&status=0&isshowpl=0&noLiveStream=0{wd_q}"));
        candidates.push(format!("{BASE_PLAYER_ORIGIN}/xidianpj/frontLive/playVideo2Keda?liveId={live_id}&status=2&isshowpl=0&noLiveStream=0{wd_q}"));

        let mut last_err: Option<String> = None;
        let mut sample_hint = String::new();
        let mut transcoding = false;
        for player_url in candidates {
            match http_get_with_cookies_ref(&cookie_header, &player_url, &page_url) {
                Ok(html) => {
                    last_html_len = html.len();
                    if html.contains("视频回看生成中") {
                        transcoding = true;
                        continue;
                    }
                    let found = extract_mp4_urls(&html);
                    if !found.is_empty() {
                        let count = merge_into(found);
                        // Stop once we have collected 3+ streams (teacher, PPT, student)
                        if count >= 3 {
                            break;
                        }
                        continue;
                    }
                    if sample_hint.is_empty() {
                        let norm = html.replace("\\/", "/").replace("&amp;", "&");
                        if let Some(pos) = norm.find("kdlbptvideo").or_else(|| norm.find("videoUrl")).or_else(|| norm.find("playUrl")) {
                            let st = pos.saturating_sub(20);
                            let en = (pos + 160).min(norm.len());
                            sample_hint = norm[st..en].replace(['\r', '\n', '\t'], " ").trim().to_string();
                        } else {
                            sample_hint = strip_html_text(&html, 120);
                        }
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }
        if !merged_urls.is_empty() {
            return Mp4Response {
                ok: true,
                live_id,
                work_detail_id: wd,
                urls: merged_urls,
                error: None,
            };
        }
        Mp4Response {
            ok: false,
            live_id,
            work_detail_id: wd.clone(),
            urls: Vec::new(),
            error: Some(if transcoding {
                "学校视频回看仍在生成中（一般需 1-3 天），完成后才能生成字幕".to_string()
            } else {
                last_err.unwrap_or_else(|| {
                    format!(
                        "未解析到视频流（wd={}, 长度={}, 片段: {}）",
                        wd.as_deref().unwrap_or("none"),
                        last_html_len,
                        sample_hint
                    )
                })
            }),
        }
    })
    .await;

    res.unwrap_or_else(|e| Mp4Response {
        ok: false,
        live_id: String::new(),
        work_detail_id: None,
        urls: Vec::new(),
        error: Some(e.to_string()),
    })
}

