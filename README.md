# 西电课程回放中心 (Xidian Replay Hub)
 <p>&emsp;&emsp;大家好，我是慕寒，这是我继物理实验报告应用之后第二个针对西电学生优化学习体验的应用，主要功能围绕**西电课程回放平台**。</p>
 <p>&emsp;&emsp;在AI发展到如今这个地步的当下，西电课程回放平台的字幕，可以对我们的复习或学习起到很大的帮助作用，我自己在实际使用后发现，结合PPT和老师上课时的字幕可以提高自己学习的效率。</p>
 <p>&emsp;&emsp;首先简单说明一下为什么这个字幕这么有用：主要原因是现在AI可以对这些几十万字乃至上百万的字幕进行归纳总结,从其中可以提炼出**课程的要求、考试的考点和每一章的重点**，这些都是非常重要的原始资料，投喂给AI之后不仅可以**直接询问他们课程的内容**，还可以让他们生成相对应的**知识总结或者是 PPT 之类的**。</p>
 <p>&emsp;&emsp;此外，这个应用还有**下载视频、下载字幕、下载音频、提取PPT、多账号登录管理**等实用的功能，你甚至可以提前去借一下学长的账号，下载你以后要学习的课程的字幕文件</p>
 <p>**冷知识**：<br/>
   &emsp;&emsp;课程回放的字幕是从**2025~2026学年第二学期起的课程**才会有的，在此之前的课程需要自己想办法去提取，我提供了一种方法：在设置中可以下载本地的字幕转换工具。<br/>
   &emsp;&emsp;另外，每个人所能看到的课程回放是有**时间限制**的，最多只能看**上两个学期的课程回放**，也就是课程回放的**有效时间是一年左右**，比如大三的学生看不了自己大一的课程回放。</p>
   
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


## 下载方式
1.复制给ai：为我下载GitHub上的https://github.com/muhan-ad/xdyou-course-reply ，安装到我的本地，创建桌面快捷方式
2.在[安装包发布页](https://github.com/muhan-ad/xdyou-course-reply/releases) ，下载最新的windows安装包（exe后缀）


## 说明

- 本项目所有用户数据（账号、历史记录、缓存、统计、日志）均保存在 `%LOCALAPPDATA%\XidianReplayHub\`，与程序目录分离，覆盖更新不会丢失数据。
- 欢迎在应用内 **设置 → 赞赏支持** 请慕寒喝杯奶茶 ☕。
