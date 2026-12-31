#!/usr/bin/env python3
"""
Extract clean, watermark-free PPT slides from a Xidian Chaoxing MP4 stream or local file.

Supports three modes:
1. Standalone (default): download -> extract -> save PNGs + PDF (+ optional VTT notes).
2. --mode preview: download -> extract -> save PNGs + small JPEG thumbnails + manifest.json
   while streaming JSON progress lines to stdout (--json-progress) for the desktop UI.
3. --mode export: read manifest.json + user-selected slide filenames -> export final PDF
   (+ optional VTT notes) to the target directory.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
from contextlib import contextmanager
from urllib.parse import urlsplit, parse_qsl, urlencode
import json
import os
import re
import sys
import threading
import time
import traceback
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

# When the portable desktop app starts Python with redirected progress output,
# hide only its private console. Never hide a shared/interactive terminal.
if os.name == "nt" and "--json-progress" in sys.argv and not sys.stdout.isatty():
    try:
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.GetConsoleWindow.restype = ctypes.c_void_p
        processes = (ctypes.c_ulong * 2)()
        if kernel.GetConsoleProcessList(processes, 2) == 1:
            hwnd = kernel.GetConsoleWindow()
            if hwnd:
                ctypes.windll.user32.ShowWindow(ctypes.c_void_p(hwnd), 0)
    except Exception:
        pass

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def _deps_json_mode() -> bool:
    return "--json-progress" in sys.argv


def _deps_log(msg: str, pct: float = 0.0) -> None:
    if _deps_json_mode():
        print(json.dumps({"stage": "deps", "pct": pct, "msg": msg}, ensure_ascii=False), flush=True)
    else:
        print(f"[deps] {msg}", flush=True)


def _write_py_error_log(text: str) -> str:
    try:
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("TEMP") or "."
        d = Path(base) / "XidianReplayHub" / "logs"
        d.mkdir(parents=True, exist_ok=True)
        p = d / "ppt_extract_error.log"
        with open(p, "a", encoding="utf-8", errors="replace") as f:
            f.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} pid={os.getpid()} =====\n{text}\n")
        return str(p)
    except Exception:
        return ""


def _report_fatal(exc: BaseException) -> None:
    try:
        tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    except Exception:
        tb = repr(exc)
    logp = _write_py_error_log(tb)
    msg = f"{type(exc).__name__}: {exc}"[:600]
    if logp:
        msg += f"（详情见 {logp}）"
    try:
        if _deps_json_mode():
            print(json.dumps({"stage": "error", "pct": 0, "msg": msg}, ensure_ascii=False), flush=True)
    except Exception:
        pass
    try:
        print(msg, file=sys.stderr, flush=True)
    except Exception:
        pass


def _deps_fail(msg: str) -> None:
    if _deps_json_mode():
        print(json.dumps({"stage": "error", "pct": 0, "msg": msg}, ensure_ascii=False), flush=True)
    print(msg, file=sys.stderr, flush=True)
    raise SystemExit(1)


sys.excepthook = lambda et, e, tb: _report_fatal(e if e is not None else BaseException(et.__name__))
try:
    threading.excepthook = lambda args: _report_fatal(args.exc_value)
except Exception:
    pass


def _ensure_python_deps() -> None:
    """首次使用时自动安装缺失的第三方包（对方电脑只有裸 Python 也能直接用）。"""
    import importlib.util

    required = [
        ("cv2", "opencv-python"),
        ("numpy", "numpy"),
        ("PIL", "Pillow"),
    ]
    missing = [(mod, pkg) for mod, pkg in required if importlib.util.find_spec(mod) is None]
    if not missing:
        return

    names = "、".join(pkg for _, pkg in missing)
    _deps_log(f"首次运行需要安装图像处理组件：{names}（仅一次，请耐心等待）…", 1.0)

    import subprocess

    # 有些精简版 Python 没有 pip，先尝试 ensurepip 补上
    try:
        pip_chk = subprocess.run(
            [sys.executable, "-m", "pip", "--version"],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=60,
        )
        if pip_chk.returncode != 0:
            _deps_log("检测到缺少 pip，正在初始化…", 1.5)
            subprocess.run(
                [sys.executable, "-m", "ensurepip", "--upgrade"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=300,
            )
    except Exception:
        pass

    base = [sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--quiet"]
    pkgs = [pkg for _, pkg in missing]
    tuna = ["-i", "https://pypi.tuna.tsinghua.edu.cn/simple", "--trusted-host", "pypi.tuna.tsinghua.edu.cn"]
    aliyun = ["-i", "https://mirrors.aliyun.com/pypi/simple/", "--trusted-host", "mirrors.aliyun.com"]
    attempts = [
        base + pkgs + tuna,
        base + pkgs + ["--user"] + tuna,
        base + pkgs + aliyun,
        base + pkgs + ["--user"] + aliyun,
        base + pkgs,
        base + pkgs + ["--user"],
    ]
    last_err = ""
    for i, cmd in enumerate(attempts):
        _deps_log(f"正在安装依赖（第 {i + 1}/{len(attempts)} 次尝试）…", 2.0 + i * 0.5)
        try:
            proc = subprocess.run(
                cmd,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=900,
            )
        except Exception as err:
            last_err = str(err)
            continue
        if proc.returncode == 0:
            importlib.invalidate_caches()
            still = [mod for mod, _ in missing if importlib.util.find_spec(mod) is None]
            if not still:
                _deps_log("图像处理组件安装完成", 8.0)
                return
            last_err = "pip 执行成功但仍无法导入：" + ", ".join(still)
        else:
            tail = "\n".join((proc.stdout or "").strip().splitlines()[-3:])
            last_err = tail or f"pip 退出码 {proc.returncode}"

    script_dir = Path(__file__).resolve().parent
    _deps_fail(
        "自动安装 Python 依赖失败（" + last_err[-300:] + "）。"
        f"请联网后重试，或手动执行：\"{sys.executable}\" -m pip install -r \"{script_dir / 'requirements.txt'}\""
    )


try:
    _ensure_python_deps()
    import cv2
    import numpy as np
except SystemExit:
    raise
except BaseException as _deps_err:  # 任何初始化问题都给可读错误，不向用户抛 Python traceback
    _report_fatal(_deps_err)
    raise SystemExit(1)

try:
    import img2pdf
except Exception:
    img2pdf = None

try:
    from PIL import Image
except Exception:
    Image = None


JSON_PROGRESS = False


def emit(stage: str, pct: float, msg: str, **extra) -> None:
    if JSON_PROGRESS:
        payload = {"stage": stage, "pct": round(pct, 1), "msg": msg}
        payload.update(extra)
        print(json.dumps(payload, ensure_ascii=False), flush=True)
    else:
        print(f"[{stage}] {pct:5.1f}% {msg}", flush=True)


@dataclass
class SlideRecord:
    image: np.ndarray
    edge_mask: np.ndarray
    title_edge: np.ndarray
    start_sec: float
    end_sec: float
    updates: int = 1
    is_brief: bool = False


@dataclass
class VttCue:
    start_sec: float
    end_sec: float
    text: str


def format_ts(sec: float, sep: str = ":") -> str:
    total = max(0, int(round(sec)))
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    return f"{h:02d}{sep}{m:02d}{sep}{s:02d}"


def parse_vtt_time(raw: str) -> float:
    raw = raw.strip().replace(",", ".")
    parts = raw.split(":")
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    return 0.0


def load_vtt(vtt_path: Path) -> List[VttCue]:
    text = vtt_path.read_text(encoding="utf-8", errors="ignore")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    cues: List[VttCue] = []
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if not line or line.upper().startswith(("WEBVTT", "NOTE", "STYLE")):
            i += 1
            continue
        time_line = line
        if "-->" not in time_line and i + 1 < len(lines) and "-->" in lines[i + 1]:
            i += 1
            time_line = lines[i].strip()
        if "-->" not in time_line:
            i += 1
            continue
        left, right = time_line.split("-->", 1)
        start_sec = parse_vtt_time(left)
        end_sec = parse_vtt_time(right.split()[0])
        i += 1
        buf = []
        while i < len(lines) and lines[i].strip() != "":
            cleaned = re.sub(r"<[^>]+>", "", lines[i])
            cleaned = re.sub(r"\s+", " ", cleaned).strip()
            if cleaned:
                buf.append(cleaned)
            i += 1
        content = " ".join(buf).strip()
        if content:
            if not cues or cues[-1].text != content:
                cues.append(VttCue(start_sec=start_sec, end_sec=end_sec, text=content))
    return cues


def make_features(frame: np.ndarray, work_w: int = 320) -> Tuple[np.ndarray, np.ndarray, np.ndarray, float]:
    h, w = frame.shape[:2]
    scale = work_w / float(max(w, 1))
    work_h = max(1, int(round(h * scale)))
    small = cv2.resize(frame, (work_w, work_h), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    edges = cv2.Canny(gray, 60, 160)
    kernel = np.ones((3, 3), np.uint8)
    edge_mask = cv2.dilate(edges, kernel, iterations=1) > 0

    title_h = max(1, int(work_h * 0.18))
    title_edge = edge_mask[:title_h, :]
    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    return gray, edge_mask, title_edge, sharpness


def frame_diff_ratio(gray_a: np.ndarray, gray_b: np.ndarray) -> float:
    diff = cv2.absdiff(gray_a, gray_b)
    return float(np.mean(diff > 18))


def is_blank_frame(gray: np.ndarray, edge_mask: np.ndarray) -> bool:
    return float(np.std(gray)) < 10.0 or float(np.mean(edge_mask)) < 0.004


def compare_slides(prev: SlideRecord, edge_b: np.ndarray, title_b: np.ndarray) -> str:
    mask_a = prev.edge_mask
    count_a = int(np.sum(mask_a))
    count_b = int(np.sum(edge_b))
    if count_a < 20 and count_b < 20:
        return "same"
    if count_a < 20:
        return "new"

    overlap = int(np.sum(mask_a & edge_b))
    preserved_ratio = overlap / float(count_a)
    union = int(np.sum(mask_a | edge_b))
    iou = overlap / float(max(union, 1))

    t_a = prev.title_edge
    t_union = int(np.sum(t_a | title_b))
    t_overlap = int(np.sum(t_a & title_b))
    title_iou = (t_overlap / float(t_union)) if t_union > 15 else 1.0

    if iou > 0.88:
        return "same"
    if preserved_ratio >= 0.78 and count_b >= count_a * 0.92 and (title_iou >= 0.55 or preserved_ratio >= 0.86):
        return "reveal"
    if count_b < count_a and (overlap / float(max(count_b, 1))) >= 0.88 and title_iou >= 0.65:
        return "same"
    return "new"


def save_png_utf8(path: Path, image: np.ndarray) -> None:
    ok, buf = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError(f"Failed to encode PNG: {path}")
    path.write_bytes(buf.tobytes())


def make_thumb_data_url(image: np.ndarray, thumb_w: int = 320) -> str:
    h, w = image.shape[:2]
    scale = thumb_w / float(max(w, 1))
    th = max(1, int(round(h * scale)))
    small = cv2.resize(image, (thumb_w, th), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", small, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
    if not ok:
        return ""
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def download_stream_if_url(source: str, temp_dir: Path) -> Tuple[Path, bool]:
    if not re.match(r"^https?://", source, re.I):
        p = Path(source)
        if not p.exists():
            raise FileNotFoundError(f"找不到视频文件: {p}")
        return p, False

    temp_dir.mkdir(parents=True, exist_ok=True)
    target = temp_dir / "input_stream.mp4"
    emit("download", 0, "正在下载视频流…")

    req = urllib.request.Request(
        source,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
            ),
            "Referer": "http://newes.chaoxing.com/",
        },
    )
    last_emit = -1
    with urllib.request.urlopen(req, timeout=60) as resp, open(target, "wb") as f:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total > 0:
                pct = done * 100.0 / total
                bucket = int(pct // 3)
                if bucket != last_emit:
                    last_emit = bucket
                    emit("download", pct, f"正在下载视频流 {done / 1048576:.1f}/{total / 1048576:.1f} MB")
            else:
                emit("download", 0, f"正在下载视频流 {done / 1048576:.1f} MB")
    emit("download", 100, "视频下载完成")
    return target, True


def export_pdf(image_paths: List[Path], pdf_path: Path) -> None:
    if not image_paths:
        raise RuntimeError("没有可导出的 PPT 图片，请重新提取")
    if img2pdf is not None:
        pdf_bytes = img2pdf.convert([str(p) for p in image_paths])
        pdf_path.write_bytes(pdf_bytes)
        return
    if Image is not None:
        # Explicitly initialise all encoders: Pillow may have opened only PNGs
        # before its PDF writer looks up the JPEG encoder.
        Image.init()
        pil_imgs = [Image.open(p).convert("RGB") for p in image_paths]
        try:
            pil_imgs[0].save(pdf_path, format="PDF", save_all=True, append_images=pil_imgs[1:])
        finally:
            for img in pil_imgs:
                img.close()
        return
    raise RuntimeError("未安装 img2pdf 或 Pillow，无法合成 PDF")


def export_markdown_notes(
    entries: List[dict],
    slides_dir_name: str,
    cues: List[VttCue],
    md_path: Path,
    title: str,
) -> None:
    lines = [
        f"# {title} - PPT 与讲解对照笔记",
        "",
        f"- 导出页数：{len(entries)} 页",
        f"- 字幕条数：{len(cues)} 条",
        "",
        "---",
        "",
    ]
    for idx, entry in enumerate(entries, start=1):
        start_sec = float(entry.get("start_sec", 0))
        end_sec = float(entry.get("end_sec", start_sec))
        t_start = format_ts(start_sec)
        t_end = format_ts(end_sec)
        fname = entry["filename"]
        lines.append(f"## 第 {idx} 页（{t_start} - {t_end}）")
        lines.append("")
        lines.append(f"![第 {idx} 页]({slides_dir_name}/{fname})")
        lines.append("")
        matched = [c for c in cues if c.start_sec >= start_sec - 1.0 and c.start_sec <= end_sec + 1.0]
        if matched:
            lines.append("**本页讲解：**")
            lines.append("")
            for c in matched:
                lines.append(f"- **[{format_ts(c.start_sec)}]** {c.text}")
        else:
            lines.append("> 本页时间段暂无对应字幕。")
        lines.append("")
        lines.append("---")
        lines.append("")
    md_path.write_text("\n".join(lines), encoding="utf-8")


def _extract_segment(
    video_source: str,
    is_url: bool,
    start_frame: int,
    end_frame: Optional[int],
    native_fps: float,
    step_frames: int,
    stable_needed: int,
    keep_brief: bool,
    progress_cb=None,
) -> Tuple[List[SlideRecord], List[SlideRecord]]:
    cap = cv2.VideoCapture(video_source, cv2.CAP_FFMPEG) if is_url else cv2.VideoCapture(video_source)
    if not cap.isOpened():
        raise RuntimeError(f"无法打开视频流: {video_source}")
    if start_frame > 0:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

    final_slides: List[SlideRecord] = []
    brief_slides: List[SlideRecord] = []
    current_slide: Optional[SlideRecord] = None
    last_gray: Optional[np.ndarray] = None
    stable_count = 0
    last_stable_frame: Optional[np.ndarray] = None
    last_stable_edge: Optional[np.ndarray] = None
    last_stable_title: Optional[np.ndarray] = None
    last_stable_ts = 0.0
    last_brief_edge: Optional[np.ndarray] = None
    change_times: List[float] = []  # rolling timestamps of scene jumps for video-segment suppression
    in_video_segment = False
    video_settle_since: Optional[float] = None

    frame_idx = start_frame
    processed = 0
    last_report = 0

    while True:
        if end_frame is not None and frame_idx >= end_frame:
            break
        if frame_idx % step_frames != 0:
            if not cap.grab():
                break
            frame_idx += 1
            processed += 1
            continue

        ret, frame = cap.read()
        if not ret:
            break

        ts = frame_idx / native_fps
        gray, edge_mask, title_edge, sharpness = make_features(frame)

        if progress_cb and (processed - last_report) >= max(step_frames * 15, 300):
            progress_cb(processed - last_report, len(final_slides) + (1 if current_slide else 0), ts)
            last_report = processed

        if is_blank_frame(gray, edge_mask):
            last_gray = gray
            stable_count = 0
            frame_idx += 1
            processed += 1
            continue

        if last_gray is None:
            stable_count = 1
        else:
            diff = frame_diff_ratio(last_gray, gray)
            if diff < 0.008:
                stable_count += 1
                if in_video_segment:
                    if video_settle_since is None:
                        video_settle_since = ts
                    elif (ts - video_settle_since) >= 3.0:
                        in_video_segment = False
                        video_settle_since = None
                        change_times.clear()
            else:
                video_settle_since = None
                if diff >= 0.025:
                    change_times.append(ts)
                    cutoff = ts - 12.0
                    change_times = [t for t in change_times if t >= cutoff]
                    if len(change_times) >= 5:
                        in_video_segment = True
                if (
                    keep_brief
                    and not in_video_segment
                    and stable_count >= 2
                    and stable_count < stable_needed
                    and last_stable_frame is not None
                    and last_stable_edge is not None
                    and sharpness > 95.0
                ):
                    is_dup = False
                    if current_slide is not None:
                        if compare_slides(current_slide, last_stable_edge, last_stable_title) in ("same", "reveal"):
                            is_dup = True
                    if not is_dup and last_brief_edge is not None:
                        u = int(np.sum(last_brief_edge | last_stable_edge))
                        o = int(np.sum(last_brief_edge & last_stable_edge))
                        if u > 0 and (o / float(u)) > 0.78:
                            is_dup = True
                    if not is_dup:
                        brief_slides.append(
                            SlideRecord(
                                image=last_stable_frame.copy(),
                                edge_mask=last_stable_edge,
                                title_edge=last_stable_title,
                                start_sec=last_stable_ts,
                                end_sec=last_stable_ts,
                                is_brief=True,
                            )
                        )
                        last_brief_edge = last_stable_edge
                stable_count = 1

        last_gray = gray
        last_stable_frame = frame
        last_stable_edge = edge_mask
        last_stable_title = title_edge
        last_stable_ts = ts

        if stable_count >= stable_needed and not in_video_segment:
            if current_slide is None:
                current_slide = SlideRecord(
                    image=frame.copy(),
                    edge_mask=edge_mask,
                    title_edge=title_edge,
                    start_sec=ts,
                    end_sec=ts,
                )
            else:
                decision = compare_slides(current_slide, edge_mask, title_edge)
                if decision == "same":
                    current_slide.end_sec = ts
                elif decision == "reveal":
                    current_slide.image = frame.copy()
                    current_slide.edge_mask = edge_mask
                    current_slide.title_edge = title_edge
                    current_slide.end_sec = ts
                    current_slide.updates += 1
                else:
                    final_slides.append(current_slide)
                    current_slide = SlideRecord(
                        image=frame.copy(),
                        edge_mask=edge_mask,
                        title_edge=title_edge,
                        start_sec=ts,
                        end_sec=ts,
                    )

        frame_idx += 1
        processed += 1

    cap.release()
    if current_slide is not None:
        final_slides.append(current_slide)
    if progress_cb and processed > last_report:
        progress_cb(processed - last_report, len(final_slides), frame_idx / native_fps)
    return final_slides, brief_slides


def run_extraction(
    video_source: str,
    slides_dir: Path,
    fps: float = 1.0,
    min_stay: float = 1.0,
    keep_brief: bool = False,
) -> List[SlideRecord]:
    import concurrent.futures
    import threading

    is_url = bool(re.match(r"^https?://", video_source, re.I))
    if is_url:
        os.environ.setdefault(
            "OPENCV_FFMPEG_CAPTURE_OPTIONS",
            "reconnect;1|reconnect_streamed;1|reconnect_delay_max;3",
        )
        emit("extract", 0, "正在连接在线视频流（零落盘并发加速）…")
        probe = cv2.VideoCapture(video_source, cv2.CAP_FFMPEG)
    else:
        p = Path(video_source)
        if not p.exists():
            raise FileNotFoundError(f"找不到视频文件: {p}")
        video_source = str(p)
        probe = cv2.VideoCapture(video_source)

    if not probe.isOpened():
        raise RuntimeError(f"无法打开视频流: {video_source}")

    native_fps = probe.get(cv2.CAP_PROP_FPS) or 25.0
    total_frames = int(probe.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    probe.release()

    step_frames = max(1, int(round(native_fps / max(fps, 0.2))))
    stable_needed = max(1, int(round(min_stay * fps)))
    slides_dir.mkdir(parents=True, exist_ok=True)

    lock = threading.Lock()
    done_frames = 0
    found_counts = [0, 0]
    last_bucket = -1

    def make_cb(seg_idx: int):
        def _cb(delta_frames: int, seg_found: int, cur_ts: float):
            nonlocal done_frames, last_bucket
            with lock:
                done_frames += delta_frames
                found_counts[seg_idx] = seg_found
                if total_frames > 0:
                    pct = min(99.0, done_frames * 100.0 / total_frames)
                    bucket = int(pct // 3)
                    if bucket != last_bucket:
                        last_bucket = bucket
                        emit("extract", pct, f"正在流式抽帧去重 {int(pct)}% · 已发现 {sum(found_counts)} 页")
                else:
                    emit("extract", 0, f"正在流式抽帧去重 {format_ts(cur_ts)} · 已发现 {sum(found_counts)} 页")
        return _cb

    # Conservative 2-way parallel streaming for long videos (single seek per segment)
    final_slides: List[SlideRecord] = []
    brief_slides: List[SlideRecord] = []
    use_parallel = total_frames >= int(native_fps * 300)  # >= 5 minutes

    if use_parallel:
        mid = total_frames // 2
        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                f0 = pool.submit(_extract_segment, video_source, is_url, 0, mid, native_fps, step_frames, stable_needed, keep_brief, make_cb(0))
                f1 = pool.submit(_extract_segment, video_source, is_url, mid, None, native_fps, step_frames, stable_needed, keep_brief, make_cb(1))
                s0, b0 = f0.result()
                s1, b1 = f1.result()
            final_slides = s0 + s1
            brief_slides = b0 + b1
        except Exception:
            # Safe fallback to single-stream
            done_frames = 0
            found_counts = [0, 0]
            last_bucket = -1
            final_slides, brief_slides = _extract_segment(video_source, is_url, 0, None, native_fps, step_frames, stable_needed, keep_brief, make_cb(0))
    else:
        final_slides, brief_slides = _extract_segment(video_source, is_url, 0, None, native_fps, step_frames, stable_needed, keep_brief, make_cb(0))

    # Deduplicate boundary slide across segments
    deduped: List[SlideRecord] = []
    for rec in final_slides:
        if deduped:
            d = compare_slides(deduped[-1], rec.edge_mask, rec.title_edge)
            if d == "same":
                deduped[-1].end_sec = max(deduped[-1].end_sec, rec.end_sec)
                continue
            if d == "reveal":
                deduped[-1].image = rec.image
                deduped[-1].edge_mask = rec.edge_mask
                deduped[-1].title_edge = rec.title_edge
                deduped[-1].end_sec = max(deduped[-1].end_sec, rec.end_sec)
                continue
        deduped.append(rec)

    combined = deduped + brief_slides
    emit("extract", 100, f"去重完成：共 {len(deduped)} 页主 PPT" + (f" + {len(brief_slides)} 页闪现候选" if keep_brief else ""))
    return combined


def ppt_source_key(args) -> str:
    """Identify the actual video, without storing rotating credentials."""
    raw = args.source
    u = urlsplit(raw)
    if u.scheme.lower() in ("http", "https"):
        ignored = {"auth_key", "token", "access_token", "sign", "signature", "expires", "expire", "timestamp", "ts"}
        query = sorted((k, v) for k, v in parse_qsl(u.query, keep_blank_values=True) if k.lower() not in ignored)
        identity = [u.hostname or "", u.port, u.path, urlencode(query)]
    else:
        file = Path(raw).resolve()
        st = file.stat()
        identity = [str(file), st.st_size, st.st_mtime_ns]
    return hashlib.sha256(json.dumps([identity, args.fps, args.min_stay, 1], ensure_ascii=False).encode()).hexdigest()


@contextmanager
def ppt_source_lock(parent: Path, key: str):
    """Prevent duplicate extraction from concurrent AI and manual tasks."""
    parent.mkdir(parents=True, exist_ok=True)
    lock_file = parent / (".ppt-" + key + ".lock")
    with lock_file.open("a+b") as f:
        f.seek(0, 2)
        if f.tell() == 0:
            f.write(b"0")
            f.flush()
        f.seek(0)
        if os.name == "nt":
            import msvcrt
            while True:
                try:
                    f.seek(0)
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.5)
            try:
                yield
            finally:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)


def reusable_ppt_manifest(parent: Path, key: str, keep_brief: bool):
    candidates = []
    for meta_path in parent.glob("*/source.json"):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            if meta.get("extract_key") != key or not isinstance(meta.get("keep_brief"), bool):
                continue
            # A complete set including flash pages can serve the shorter set, not vice versa.
            if keep_brief and not meta["keep_brief"]:
                continue
            manifest = meta_path.parent / "manifest.json"
            candidates.append((meta["keep_brief"] == keep_brief, manifest.stat().st_mtime, manifest))
        except (OSError, ValueError, TypeError):
            continue
    for _, _, manifest in sorted(candidates, key=lambda t: (t[0], t[1]), reverse=True):
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            slides = data.get("slides", [])
            if not slides or any(not Path(s["path"]).is_file() or Path(s["path"]).stat().st_size == 0 for s in slides):
                continue
            preview = []
            for slide in slides:
                # Regenerate only thumbnail, never re-extract the video.
                thumb = slide.get("thumb")
                if not thumb:
                    im = cv2.imdecode(np.frombuffer(Path(slide["path"]).read_bytes(), dtype=np.uint8), cv2.IMREAD_COLOR)
                    if im is None:
                        raise ValueError("课件原图已损坏")
                    thumb = make_thumb_data_url(im)
                preview.append({**slide, "thumb": thumb})
            return manifest, preview
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return None


def mode_preview(args) -> int:
    session_dir = Path(args.session_dir)
    session_dir.mkdir(parents=True, exist_ok=True)
    key = ppt_source_key(args)
    with ppt_source_lock(session_dir.parent, key):
        cached = reusable_ppt_manifest(session_dir.parent, key, args.keep_brief)
        if cached:
            manifest_path, slides = cached
            emit("done", 100, f"已复用同一课件，共 {len(slides)} 张候选页", manifest_path=str(manifest_path), slides=slides)
            return 0
        return _mode_preview_new(args, key)


def _mode_preview_new(args, key: str) -> int:
    session_dir = Path(args.session_dir)
    session_dir.mkdir(parents=True, exist_ok=True)
    slides_dir = session_dir / "slides"

    slides = run_extraction(
        video_source=args.source,
        slides_dir=slides_dir,
        fps=args.fps,
        min_stay=args.min_stay,
        keep_brief=args.keep_brief,
    )
    manifest_slides = []
    preview_items = []
    for idx, s in enumerate(slides, start=1):
        prefix = "brief" if s.is_brief else "slide"
        fname = f"{prefix}_{idx:03d}_{format_ts(s.start_sec, '-')}_{format_ts(s.end_sec, '-')}.png"
        full_path = slides_dir / fname
        save_png_utf8(full_path, s.image)
        thumb = make_thumb_data_url(s.image)
        item = {
            "id": fname,
            "filename": fname,
            "path": str(full_path),
            "start_sec": round(s.start_sec, 1),
            "end_sec": round(s.end_sec, 1),
            "time_label": f"{format_ts(s.start_sec)} - {format_ts(s.end_sec)}",
            "is_brief": s.is_brief,
        }
        manifest_slides.append(item)
        preview_items.append({**item, "thumb": thumb})

    manifest_path = session_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "session_dir": str(session_dir),
                "slides_dir": str(slides_dir),
                "extract_key": key,
                "keep_brief": bool(args.keep_brief),
                "slides": manifest_slides,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    if not manifest_slides:
        raise RuntimeError("未提取到课件页面")
    (session_dir / "source.json").write_text(
        json.dumps({"extract_key": key, "keep_brief": bool(args.keep_brief)}),
        encoding="utf-8",
    )
    emit(
        "done",
        100,
        f"预览就绪，共 {len(manifest_slides)} 张候选页",
        manifest_path=str(manifest_path),
        slides=preview_items,
    )
    return 0


def existing_matching_ppt(out_dir: Path, chosen: List[dict]):
    """Reuse an exported PDF only if all original image bytes and order match."""
    signature = []
    for i, slide in enumerate(chosen, 1):
        src = Path(slide["path"])
        if not src.is_file():
            raise RuntimeError("缺少课件原图，请重新提取")
        name = f"{i:03d}_{format_ts(slide['start_sec'], '-')}_{format_ts(slide['end_sec'], '-')}.png"
        signature.append((name, hashlib.sha256(src.read_bytes()).digest()))
    for folder in out_dir.glob("*_slides"):
        if not folder.is_dir():
            continue
        pdf = out_dir / (folder.name[:-7] + ".pdf")
        try:
            if not pdf.is_file():
                continue
            with pdf.open("rb") as f:
                if f.read(5) != b"%PDF-":
                    continue
            names = sorted(p.name for p in folder.glob("*.png"))
            if names != [n for n, _ in signature]:
                continue
            if all(hashlib.sha256((folder/n).read_bytes()).digest() == digest for n,digest in signature):
                return pdf
        except OSError:
            continue
    return None


def _xrh_find_browser():
    import shutil
    cands = [
        shutil.which("msedge"), shutil.which("chrome"), shutil.which("chromium"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for c in cands:
        if c and Path(c).exists():
            return c
    return None


def _xrh_html_to_pdf(html_path: Path, pdf_path: Path) -> None:
    import subprocess, tempfile, shutil
    browser = _xrh_find_browser()
    if not browser:
        raise RuntimeError("未找到可用于生成 PDF 的 Edge 或 Chrome")
    try:
        if pdf_path.exists():
            pdf_path.unlink()
    except OSError:
        pass
    profile = tempfile.mkdtemp(prefix="xrh_pdf_")
    try:
        url = html_path.resolve().as_uri()
        base = [browser, "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                "--disable-extensions", f"--user-data-dir={profile}",
                "--no-pdf-header-footer", "--print-to-pdf-no-header",
                "--virtual-time-budget=6000", f"--print-to-pdf={pdf_path}"]
        proc = subprocess.run([base[0], "--headless=new"] + base[1:] + [url],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        if not pdf_path.exists() or pdf_path.stat().st_size < 500:
            proc = subprocess.run([base[0], "--headless"] + base[1:] + [url],
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        if not pdf_path.exists() or pdf_path.stat().st_size < 500:
            err = (proc.stderr or b"").decode("utf-8", "replace")[-300:]
            raise RuntimeError("生成 PDF 失败" + (": " + err.strip() if err.strip() else ""))
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def mode_export(args) -> int:
    manifest_path = Path(args.manifest)
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and data.get("xrh_ai_pdf"):
        html_path = Path(str(data.get("html_path") or ""))
        if not html_path.exists():
            raise RuntimeError("找不到待导出的图文内容文件")
        out_dir = Path(args.out_dir) if args.out_dir else html_path.parent
        out_dir.mkdir(parents=True, exist_ok=True)
        base_name = Path(args.output or data.get("output_name") or "AI图文讲题对照").name
        if base_name.lower().endswith(".pdf"):
            base_name = base_name[:-4]
        pdf_path = out_dir / f"{base_name}.pdf"
        n = 0
        while pdf_path.exists():
            n += 1
            pdf_path = out_dir / f"{base_name} ({n}).pdf"
        emit("export", 30, "正在生成图文对照 PDF…")
        _xrh_html_to_pdf(html_path, pdf_path)
        emit("done", 100, f"已导出 PDF：{pdf_path}", pdf_path=str(pdf_path), out_dir=str(out_dir), md_path="")
        return 0
    slides = data.get("slides", [])
    selected_set = set(json.loads(args.selected)) if args.selected else None
    chosen = [s for s in slides if selected_set is None or s["id"] in selected_set]
    if not chosen:
        raise RuntimeError("未选择任何 PPT 页面")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    base_name = Path(args.output or "course_ppt").name

    # Both the AI auto-save and hub export may reuse an exactly identical PDF
    # in the destination directory; explicit subtitle-note export remains distinct.
    if not args.vtt:
        existing_pdf = existing_matching_ppt(out_dir, chosen)
        if existing_pdf:
            emit("done", 100, f"已复用现有 PDF（{len(chosen)} 页）", pdf_path=str(existing_pdf), out_dir=str(out_dir), md_path="")
            return 0

    out_slides_dir = out_dir / f"{base_name}_slides"
    out_slides_dir.mkdir(parents=True, exist_ok=True)

    final_img_paths: List[Path] = []
    final_entries: List[dict] = []
    for idx, s in enumerate(chosen, start=1):
        src = Path(s["path"])
        if not src.is_file():
            raise RuntimeError("缺少课件原图，请重新提取")
        new_name = f"{idx:03d}_{format_ts(s['start_sec'], '-')}_{format_ts(s['end_sec'], '-')}.png"
        dst = out_slides_dir / new_name
        dst.write_bytes(src.read_bytes())
        final_img_paths.append(dst)
        final_entries.append({**s, "filename": new_name})

    pdf_path = out_dir / f"{base_name}.pdf"
    emit("export", 50, f"正在合成 {len(final_img_paths)} 页 PDF…")
    export_pdf(final_img_paths, pdf_path)

    md_path_str = ""
    if args.vtt:
        vtt_path = Path(args.vtt)
        if vtt_path.exists():
            cues = load_vtt(vtt_path)
            md_path = out_dir / f"{base_name}_PPT对照笔记.md"
            export_markdown_notes(final_entries, out_slides_dir.name, cues, md_path, base_name)
            md_path_str = str(md_path)

    emit(
        "done",
        100,
        f"已导出 {len(final_img_paths)} 页 PPT",
        pdf_path=str(pdf_path),
        out_dir=str(out_dir),
        md_path=md_path_str,
    )
    return 0


def mode_standalone(args) -> int:
    raw_output = args.output.strip() or "course_ppt"
    target_dir = Path(args.out_dir.strip()) if args.out_dir.strip() else None
    if target_dir is not None:
        target_dir.mkdir(parents=True, exist_ok=True)
        out_prefix = str(target_dir / Path(raw_output).name)
    else:
        out_prefix = raw_output

    slides_dir = Path(f"{out_prefix}_slides")
    slides = run_extraction(
        video_source=args.source,
        slides_dir=slides_dir,
        fps=args.fps,
        min_stay=args.min_stay,
        keep_brief=args.keep_brief,
    )
    main_slides = [s for s in slides if not s.is_brief]
    paths: List[Path] = []
    entries = []
    for idx, s in enumerate(main_slides, start=1):
        fname = f"{idx:03d}_{format_ts(s.start_sec, '-')}_{format_ts(s.end_sec, '-')}.png"
        p = slides_dir / fname
        save_png_utf8(p, s.image)
        paths.append(p)
        entries.append({"filename": fname, "start_sec": s.start_sec, "end_sec": s.end_sec})

    pdf_path = Path(f"{out_prefix}.pdf")
    export_pdf(paths, pdf_path)

    if args.vtt and Path(args.vtt).exists():
        cues = load_vtt(Path(args.vtt))
        export_markdown_notes(entries, slides_dir.name, cues, Path(f"{out_prefix}_PPT对照笔记.md"), Path(out_prefix).name)
    emit("done", 100, f"全部完成：{pdf_path}")
    return 0


def main() -> int:
    global JSON_PROGRESS
    parser = argparse.ArgumentParser(description="从西电智课 MP4 视频流提取无水印去重 PPT")
    parser.add_argument("source", nargs="?", default="", help="本地 MP4 路径，或带 auth_key 的在线 MP4 URL")
    parser.add_argument("--mode", choices=["standalone", "preview", "export"], default="standalone")
    parser.add_argument("--json-progress", action="store_true", help="输出 JSON 行进度事件")
    parser.add_argument("--session-dir", default="", help="preview 模式临时目录")
    parser.add_argument("--manifest", default="", help="export 模式 manifest.json 路径")
    parser.add_argument("--selected", default="", help="export 模式勾选的 JSON 数组")
    parser.add_argument("-o", "--output", default="course_ppt", help="输出文件名前缀（不含后缀）")
    parser.add_argument("--out-dir", default="", help="指定保存目录路径")
    parser.add_argument("--fps", type=float, default=1.0)
    parser.add_argument("--min-stay", type=float, default=1.0)
    parser.add_argument("--keep-brief", action="store_true")
    parser.add_argument("--vtt", default="")
    parser.add_argument("--keep-video", action="store_true")
    args = parser.parse_args()

    JSON_PROGRESS = bool(args.json_progress)
    try:
        if args.mode == "preview":
            return mode_preview(args)
        if args.mode == "export":
            return mode_export(args)
        return mode_standalone(args)
    except SystemExit:
        raise
    except BaseException as err:
        # 给出可读错误（含出错位置），完整堆栈写入本地日志文件，避免界面只看到“Traceback”
        try:
            log_text = "".join(traceback.format_exception(type(err), err, err.__traceback__))
        except Exception:
            log_text = repr(err)
        logp = _write_py_error_log(log_text)
        where = ""
        try:
            tb_list = traceback.extract_tb(err.__traceback__)
            if tb_list:
                fr = tb_list[-1]
                where = f" @ {os.path.basename(fr.filename)}:{fr.lineno} {fr.line or ''}".rstrip()
        except Exception:
            pass
        msg = f"{type(err).__name__}: {err}{where}"[:600]
        if logp:
            msg += f"（详情见 {logp}）"
        emit("error", 0, msg)
        return 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except BaseException as _fatal_err:
        _report_fatal(_fatal_err)
        raise SystemExit(1)
