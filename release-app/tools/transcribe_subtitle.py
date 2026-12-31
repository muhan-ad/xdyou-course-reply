#!/usr/bin/env python3
"""
Subtitle generator for Xidian Replay Hub (local faster-whisper / sensevoice or OpenAI-compatible cloud API).
Outputs standard WebVTT (.vtt) with JSON progress lines for the desktop app.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

JSON_PROGRESS = False


def emit(stage: str, pct: float, message: str, **extra) -> None:
    if JSON_PROGRESS:
        payload = {"stage": stage, "pct": round(float(pct), 1), "message": message, **extra}
        print(json.dumps(payload, ensure_ascii=False), flush=True)
    else:
        print(f"[{stage}] {pct:5.1f}% {message}", flush=True)


def fmt_vtt_ts(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    h = ms_total // 3600000
    rem = ms_total % 3600000
    m = rem // 60000
    rem = rem % 60000
    s = rem // 1000
    ms = rem % 1000
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def auto_pick_device_and_model(requested_model: str) -> tuple[str, str, str]:
    """Return (device, compute_type, model_name)."""
    has_cuda = False
    try:
        import ctranslate2  # type: ignore

        has_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        has_cuda = False

    if requested_model and requested_model != "auto":
        model = requested_model
    else:
        model = "large-v3-turbo" if has_cuda else "small"

    if has_cuda:
        return "cuda", "float16", model
    return "cpu", "int8", model


def resolve_model_path(model_name: str, models_dir: str) -> str:
    if models_dir:
        candidate = Path(models_dir) / model_name
        if candidate.is_dir() and any(candidate.iterdir()):
            return str(candidate)
    return model_name


def run_download_model(model_req: str, models_dir: str, use_mirror: bool) -> int:
    try:
        from faster_whisper.utils import _MODELS  # type: ignore
        from huggingface_hub import snapshot_download  # type: ignore
    except ImportError as exc:
        emit("error", 0, f"缺少依赖（{sys.executable}）：{exc}")
        return 1

    if use_mirror:
        os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"

    _, _, model_name = auto_pick_device_and_model(model_req)
    repo_id = _MODELS.get(model_name, model_name)
    out_dir = Path(models_dir) / model_name if models_dir else Path(model_name)
    out_dir.mkdir(parents=True, exist_ok=True)

    mirror_label = "hf-mirror 国内镜像" if use_mirror else "HuggingFace 官方"
    emit("download", 10, f"正在通过 {mirror_label} 下载模型 {model_name}…")

    snapshot_download(
        repo_id=repo_id,
        local_dir=str(out_dir),
        local_dir_use_symlinks=False,
    )
    emit("done", 100, f"模型 {model_name} 下载完成", model=model_name, path=str(out_dir))
    return 0


_NVIDIA_DLL_HANDLES = {}

def register_nvidia_dll_dirs() -> None:
    """Expose pip-installed nvidia-cublas-cu12 / nvidia-cudnn-cu12 DLL folders on Windows."""
    if os.name != "nt":
        return
    try:
        import site

        roots = []
        try:
            roots.extend(site.getsitepackages())
        except Exception:
            pass
        try:
            usp = site.getusersitepackages()
            if usp:
                roots.append(usp)
        except Exception:
            pass
        extra_paths = []
        for r in roots:
            nv = Path(r) / "nvidia"
            if not nv.is_dir():
                continue
            for sub in ("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc"):
                b = nv / sub / "bin"
                if b.is_dir():
                    b_str = str(b.resolve())
                    extra_paths.append(b_str)
                    try:
                        if b_str not in _NVIDIA_DLL_HANDLES:
                            _NVIDIA_DLL_HANDLES[b_str] = os.add_dll_directory(b_str)
                    except Exception:
                        pass
        if extra_paths:
            cur_path = os.environ.get("PATH", "")
            os.environ["PATH"] = os.pathsep.join(extra_paths + ([cur_path] if cur_path else []))
    except Exception:
        pass


def is_cublas_available() -> bool:
    if os.name != "nt":
        return True
    register_nvidia_dll_dirs()
    try:
        import ctypes

        ctypes.WinDLL("cublas64_12.dll")
        return True
    except OSError:
        return False


def run_install_cuda_libs() -> int:
    import subprocess

    emit("install", 15, "正在应用内补齐 CUDA 12 加速库（nvidia-cublas-cu12 / nvidia-cudnn-cu12）…")
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "nvidia-cublas-cu12",
            "nvidia-cudnn-cu12",
            "-i",
            "https://pypi.tuna.tsinghua.edu.cn/simple",
        ],
        capture_output=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode == 0:
        emit("done", 100, "CUDA 12 加速库安装完成")
        return 0
    err = (proc.stderr or proc.stdout or "").strip()
    emit("error", 0, f"安装 CUDA 加速库失败：{err[-300:] if err else '未知错误'}")
    return 1


def run_local_faster_whisper(source: str, out_vtt: Path, model_req: str, models_dir: str = "", use_mirror: bool = False) -> int:
    if use_mirror:
        os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
    register_nvidia_dll_dirs()
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError as exc:
        emit("error", 0, f"faster-whisper 导入失败（{sys.executable}）：{exc}。请在「设置 → 字幕生成」点击「一键安装」。")
        return 1

    # Compatibility shim for PyAV 19+ which removed `metadata_errors` from C builtin av.open()
    try:
        import av  # type: ignore

        if not getattr(av.open, "_xrh_patched", False):
            _orig_av_open = av.open

            def _patched_av_open(*args, **kwargs):
                kwargs.pop("metadata_errors", None)
                return _orig_av_open(*args, **kwargs)

            _patched_av_open._xrh_patched = True  # type: ignore[attr-defined]
            av.open = _patched_av_open
    except Exception:
        pass

    device, compute_type, model_name = auto_pick_device_and_model(model_req)
    if device == "cuda" and not is_cublas_available():
        emit(
            "error",
            0,
            "缺少 CUDA 12 加速库（cublas64_12.dll），请在「设置 → 字幕生成」点击「一键补齐 CUDA 加速库」后重试",
            code="missing_cuda_libs",
        )
        return 1

    model_source = resolve_model_path(model_name, models_dir)
    emit("loading", 5, f"正在加载模型 {model_name}（{device} / {compute_type}）…")
    model = WhisperModel(model_source, device=device, compute_type=compute_type)

    emit("transcribe", 12, "正在流式识别语音并生成时间戳…")

    def _extract_wav_tolerant(src_url: str, wav_path: Path) -> None:
        """Fallback: decode audio to 16kHz mono WAV while skipping corrupt packets."""
        import av  # type: ignore

        in_container = av.open(src_url, options={"reconnect": "1", "reconnect_streamed": "1", "reconnect_delay_max": "3"})
        try:
            if not in_container.streams.audio:
                raise RuntimeError("视频中没有音轨")
            a_stream = in_container.streams.audio[0]
            out_container = av.open(str(wav_path), mode="w")
            try:
                out_stream = out_container.add_stream("pcm_s16le", rate=16000)
                out_stream.layout = "mono"
                resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
                for packet in in_container.demux(a_stream):
                    if packet.dts is None:
                        continue
                    try:
                        frames = packet.decode()
                    except Exception:
                        continue
                    for frame in frames:
                        try:
                            resampled = resampler.resample(frame)
                            if not isinstance(resampled, list):
                                resampled = [resampled]
                            for rf in resampled:
                                for out_pkt in out_stream.encode(rf):
                                    out_container.mux(out_pkt)
                        except Exception:
                            continue
                for out_pkt in out_stream.encode(None):
                    out_container.mux(out_pkt)
            finally:
                out_container.close()
        finally:
            in_container.close()

    def _run_transcribe(active_model, media_source=None):
        segs, inf = active_model.transcribe(
            media_source if media_source is not None else source,
            beam_size=5,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500},
        )
        dur = float(getattr(inf, "duration", 0.0) or 0.0)
        out_lines = ["WEBVTT", ""]
        cnt = 0
        last_b = -1
        for seg in segs:
            text = (seg.text or "").strip()
            if not text:
                continue
            out_lines.append(f"{fmt_vtt_ts(seg.start)} --> {fmt_vtt_ts(seg.end)}")
            out_lines.append(text)
            out_lines.append("")
            cnt += 1
            if dur > 0:
                pct = min(98.0, 12.0 + (float(seg.end) / dur) * 86.0)
                bucket = int(pct // 3)
                if bucket != last_b:
                    last_b = bucket
                    emit("transcribe", pct, f"已识别 {fmt_vtt_ts(seg.end).split('.')[0]} / {fmt_vtt_ts(dur).split('.')[0]}（{cnt} 条）")
        return out_lines, cnt

    try:
        lines, count = _run_transcribe(model)
    except Exception as exc:
        err_low = str(exc).lower()
        if device == "cuda" and any(k in err_low for k in ("cublas", "cudnn", "cuda", ".dll")):
            emit(
                "error",
                0,
                f"缺少 CUDA 12 加速库（{exc}），请在「设置 → 字幕生成」点击「一键补齐 CUDA 加速库」后重试",
                code="missing_cuda_libs",
            )
            return 1
        if any(k in err_low for k in ("avcodec_send_packet", "operation not permitted", "invalid data", "errno 1")):
            emit("transcribe", 10, "检测到音频异常数据包，正在启用容错模式跳过坏包重试…")
            tmp_wav = Path(tempfile.gettempdir()) / f"xrh_sub_tol_{os.getpid()}.wav"
            try:
                _extract_wav_tolerant(source, tmp_wav)
                lines, count = _run_transcribe(model, str(tmp_wav))
            finally:
                try:
                    if tmp_wav.exists():
                        tmp_wav.unlink()
                except Exception:
                    pass
        else:
            raise

    out_vtt.parent.mkdir(parents=True, exist_ok=True)
    out_vtt.write_text("\n".join(lines), encoding="utf-8")
    emit("done", 100, f"字幕生成完成，共 {count} 条")
    return 0


def run_cloud_transcription(source: str, out_vtt: Path, base_url: str, model: str, api_key: str) -> int:
    try:
        import requests  # type: ignore
    except ImportError:
        emit("error", 0, "未安装 requests，请执行：pip install requests")
        return 1

    emit("download", 10, "正在准备音频数据用于云端转写…")
    with tempfile.TemporaryDirectory(prefix="xrh_sub_") as tmpdir:
        audio_path = Path(tmpdir) / "audio.mp3"
        # Try PyAV / ffmpeg extraction if source is URL or video
        extracted = False
        try:
            import av  # type: ignore

            container = av.open(source)
            out_container = av.open(str(audio_path), mode="w")
            in_stream = next(s for s in container.streams if s.type == "audio")
            out_stream = out_container.add_stream("mp3", rate=16000)
            for frame in container.decode(in_stream):
                for packet in out_stream.encode(frame):
                    out_container.mux(packet)
            for packet in out_stream.encode():
                out_container.mux(packet)
            out_container.close()
            container.close()
            extracted = True
        except Exception:
            extracted = False

        if not extracted:
            # Fallback: download stream into temp file directly (deleted on exit)
            req = urllib.request.Request(source, headers={"User-Agent": "Mozilla/5.0", "Referer": "http://newes.chaoxing.com/"})
            audio_path = Path(tmpdir) / "input.mp4"
            with urllib.request.urlopen(req, timeout=90) as resp, open(audio_path, "wb") as f:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)

        emit("transcribe", 45, f"正在调用云端接口 ({model})…")
        endpoint = base_url.rstrip("/") + "/audio/transcriptions"
        with open(audio_path, "rb") as af:
            resp = requests.post(
                endpoint,
                headers={"Authorization": f"Bearer {api_key}"},
                data={"model": model, "response_format": "vtt"},
                files={"file": (audio_path.name, af, "application/octet-stream")},
                timeout=300,
            )
        if resp.status_code >= 400:
            emit("error", 0, f"云端接口返回 HTTP {resp.status_code}: {resp.text[:240]}")
            return 1

        text = resp.text.strip()
        if "-->" not in text:
            # Some APIs return JSON {"text": "..."}
            try:
                j = resp.json()
                plain = (j.get("text") or "").strip()
                if plain:
                    text = f"WEBVTT\n\n00:00:00.000 --> 00:59:59.000\n{plain}\n"
            except Exception:
                pass
        if "-->" not in text:
            emit("error", 0, "云端返回内容不包含有效字幕时间戳")
            return 1
        if not text.upper().startswith("WEBVTT"):
            text = "WEBVTT\n\n" + text

        out_vtt.parent.mkdir(parents=True, exist_ok=True)
        out_vtt.write_text(text, encoding="utf-8")
        emit("done", 100, "云端字幕生成完成")
        return 0


def main() -> int:
    global JSON_PROGRESS
    parser = argparse.ArgumentParser(description="生成西电课程回放 WebVTT 字幕")
    parser.add_argument("source", nargs="?", default="", help="MP4 URL 或本地文件路径")
    parser.add_argument("--action", choices=["transcribe", "download-model", "install-cuda-libs"], default="transcribe")
    parser.add_argument("--out-vtt", default="", help="输出 .vtt 文件路径")
    parser.add_argument("--models-dir", default="", help="本地模型缓存目录")
    parser.add_argument("--use-mirror", action="store_true", help="使用 hf-mirror 国内镜像下载模型")
    parser.add_argument("--mode", choices=["local", "cloud"], default="local")
    parser.add_argument("--engine", default="auto")
    parser.add_argument("--model", default="auto")
    parser.add_argument("--cloud-base-url", default="")
    parser.add_argument("--cloud-model", default="")
    parser.add_argument("--json-progress", action="store_true")
    args = parser.parse_args()
    JSON_PROGRESS = args.json_progress

    try:
        if args.action == "download-model":
            return run_download_model(args.model, args.models_dir, args.use_mirror)
        if args.action == "install-cuda-libs":
            return run_install_cuda_libs()
        if not args.source or not args.out_vtt:
            emit("error", 0, "缺少视频源或输出字幕路径")
            return 1
        out_vtt = Path(args.out_vtt)
        if args.mode == "cloud":
            api_key = os.environ.get("XRH_SUB_CLOUD_KEY", "").strip()
            if not api_key:
                emit("error", 0, "缺少云端字幕 API Key")
                return 1
            return run_cloud_transcription(args.source, out_vtt, args.cloud_base_url, args.cloud_model, api_key)
        return run_local_faster_whisper(args.source, out_vtt, args.model, args.models_dir, args.use_mirror)
    except Exception as exc:
        emit("error", 0, str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
