# 西电课程回放中心 (Xidian Replay Hub)

西电智课平台：下载回放，字幕下载，归纳课程重点，提取ppt，下载课程音频

## 主要功能

- **课程回放与多屏播放**：查看全部课程回放，支持多倍速、目录样式优化、多线程视频下载与字幕下载。
- **AI 总结与要点提取**：根据字幕内容后台并发提取考试重点、课程要求与知识点总结，支持原文回溯跳转时间戳；支持导出 `.zip` 任务包交由外部 AI 处理后导入。
- **PPT 提取管理系统**：后台抽帧提取视频 PPT，支持并发识图 AI 辅助筛选，自动导出高清 PDF。（效果可能参差不齐的，待调整）
- **字幕生成**：扫描缺失字幕，支持调用本地字幕生成工具或云端接口批量生成、原地重试与分享包的导入导出。
- **音频导出**: 注意，西电回放平台只有25-26学年第二学期起的课程有字幕，并且回放的可查看范围是一年内，也就是大三的时候就看不了大一的课程回放了，借学长的账号下载字幕的时候需要算好时间点。
- **多账号与数据安全**：多账号登录管理，可以用别人的账号，下载别人的课程。
- **关于音频导出**: 这个功能是为了方便大家通过音频得到字幕的，导出的音频你可以自己想办法处理，受限于平台的机制，我暂时做不到兼顾效率的情况下单独导出音频，只能通过先下载视频再分离音频的方式导出。

## 功能预览
<img width="2040" height="1290" alt="image" src="https://github.com/user-attachments/assets/e0c0bd85-6e98-461a-aa03-4f4ce03eb360" />
<img width="2040" height="1290" alt="image" src="https://github.com/user-attachments/assets/26b8cac6-3ecb-4b87-847e-e634cc085a84" />
<img width="2040" height="1290" alt="粘贴图片_1798696374_ead1cf_打码" src="https://github.com/user-attachments/assets/ba20df5e-ed6f-453f-a847-88867209d48c" />
<img width="2040" height="1290" alt="image" src="https://github.com/user-attachments/assets/8edfebda-c8d1-4042-9c18-6f1733275cc0" />
<img width="2040" height="1290" alt="image" src="https://github.com/user-attachments/assets/414c5a3a-c50b-485a-a0e1-6438af1533e4" />


## 技术栈

- **桌面壳**：Tauri 
- **后端**：Rust
- **前端**：HTML/CSS/JS
- **工具链**：Python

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
