# 西电课程回放中心 (Xidian Replay Hub)

西电智课平台：下载，回放，提取字幕，归纳课程重点，提取ppt

## 主要功能

- **课程回放与多屏播放**：查看全部课程回放，支持多倍速、目录样式优化、多线程视频下载与字幕下载。
- **AI 总结与要点提取**：根据字幕内容后台并发提取考试重点、课程要求与知识点总结，支持原文回溯跳转时间戳；支持导出 `.zip` 任务包交由外部 AI 处理后导入。
- **PPT 提取管理系统**：后台抽帧提取视频 PPT，支持并发识图 AI 辅助筛选，自动导出高清 PDF。
- **字幕生成**：扫描缺失字幕，支持调用本地 `faster-whisper`（CPU / CUDA 12）或云端接口批量生成、原地重试与 `.xrhsub` 分享包导入导出。
- **多账号与数据安全**：多账号登录管理，可以用别人的账号，下载别人的课程。

## 技术栈

- **桌面壳**：Tauri v2（复用 Windows WebView2）
- **后端**：Rust（`tauri`, `serde`, `serde_json`, `ureq`, `rfd`）
- **前端**：零打包器原生 HTML/CSS/JS（编译期 `include_str!` 直嵌）
- **工具链**：Python（`extract_ppt.py`、`transcribe_subtitle.py`）+ `ffmpeg`

## 本地构建

```powershell
# 开发调试构建
cargo build --manifest-path src-tauri/Cargo.toml

# 正式发布构建（已启用体积优化）
cargo build --release --manifest-path src-tauri/Cargo.toml
```

构建完成后，将 `src-tauri/target/release/xidian-replay-desktop.exe` 复制到 `release-app/西电课程回放中心.exe` 即可（运行时需保留同级 `tools/` 目录）。

## 说明

- 本项目所有用户数据（账号、历史记录、缓存、统计、日志）均保存在 `%LOCALAPPDATA%\XidianReplayHub\`，与程序目录分离，覆盖更新不会丢失数据。
- 欢迎在应用内 **设置 → 赞赏支持** 请慕寒喝杯奶茶 ☕。
