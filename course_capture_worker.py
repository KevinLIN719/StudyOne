"""Controlled same-handle video probe/capture. No external path reopening.

Integration contract (parent-side):
    with track.resolve_track_asset(aid, "video") as (asset, file):
        result = run_worker(file, {"timestamps": [12.5, 30]}, cancel=event)
An empty timestamps list probes only. Returns ok/duration_s/codec/width/height
and frames [{requested_s, actual_s, png_base64}]. Max 8 frames, each <=1920x1080.
The caller must use its authorized asset resolver and keep the file open.
No source path is sent to the worker; no output path is accepted from requests.
ValueError: invalid handle/options; TimeoutError: deadline; RuntimeError: cancel,
missing runtime or decoder error. All paths close the Job before temp cleanup.
This subprocess containment is not an OS sandbox for arbitrary student code.
"""
import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time

from gpu_lease import ProcessTree

ROOT = Path(__file__).resolve().parent
EXTERNAL = Path(r"D:\Projects\LecturePipeline")
_SPAWN_LOCK = threading.Lock()
PREFLIGHT_TIMEOUT = 15

# Public diagnostics are selected locally, never copied from exceptions/stderr.
_CHECKS = {
    "python_missing": ("python", "Set STUDYONE_ASR_PYTHON to a local Python interpreter, or configure STUDYONE_ASR_ROOT."),
    "python_ready": ("python", "Configured Python interpreter started successfully."),
    "decode_missing": ("decode", "Install working PyAV and Pillow with audio/video decoders in the configured interpreter."),
    "decode_ready": ("decode", "Local audio decoding and video decoder/image support are available."),
    "asr_missing": ("asr", "Install compatible faster-whisper and CTranslate2 in the configured interpreter."),
    "asr_ready": ("asr", "Local ASR runtime imports successfully."),
    "weights_missing": ("weights", "Set STUDYONE_ASR_MODEL to a complete local faster-whisper model directory (model.bin, config.json, tokenizer.json, vocabulary.json or vocabulary.txt). Downloads are disabled."),
    "weights_ready": ("weights", "Required local model files are readable; model loading/inference was not tested."),
    "device_missing": ("device", "Provide a CUDA device and compatible CTranslate2/CUDA runtime supporting int8_float16; no CPU fallback is used."),
    "device_ready": ("device", "CUDA device reports int8_float16 support; inference was not tested."),
    "probe_timeout": ("probe", "Media preflight timed out; check the configured interpreter and local runtime."),
    "probe_failed": ("probe", "Media preflight could not run; check the configured interpreter, local dependencies and temporary-directory permissions."),
}


def asr_environment(*, python=None, model=None):
    """Resolve trusted overrides, then env, then the short-ASR directory layout.

    Resolve per call so environment changes do not require module reloads.
    These paths are internal configuration, never public diagnostics.
    """
    root = Path(os.environ.get("STUDYONE_ASR_ROOT") or EXTERNAL)
    return (Path(python or os.environ.get("STUDYONE_ASR_PYTHON") or
                 root / ".venv/Scripts/python.exe").resolve(),
            Path(model or os.environ.get("STUDYONE_ASR_MODEL") or
                 root / "models/turbo").resolve())


def _check(code):
    name, message = _CHECKS[code]
    return {"name": name, "ready": code.endswith("_ready"), "code": code, "message": message}


def _report(checks):
    return {"ready": bool(checks) and all(c["ready"] for c in checks), "checks": checks}


def require_media_ready(report):
    """Fail with locally selected safe, actionable diagnostics."""
    if not report.get("ready"):
        code = next((c.get("code") for c in report.get("checks", []) if not c.get("ready")),
                    "probe_failed")
        if code not in _CHECKS:
            code = "probe_failed"
        raise RuntimeError(code + ": " + _CHECKS[code][1])


def media_preflight(require_asr=False, *, python=None, model=None, cancel=None):
    """Bounded offline capability check, safe for a parent Mode A gate.

    Returns {ready, checks: [{name, ready, code, message}]}; never includes paths
    or third-party exception text. ASR checks inspect files and device support,
    without constructing a Whisper model or running inference. No result cache.
    """
    if cancel and cancel.is_set():
        raise RuntimeError("任务已取消")
    try:
        python, model = asr_environment(python=python, model=model)
        if not python.is_file():
            return _report([_check("python_missing")])
        import wave
        temp_root = ROOT / "tmp/course-workers"
        temp_root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="preflight-", dir=temp_root) as tmp:
            sample = Path(tmp) / "probe.wav"
            with wave.open(str(sample), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\0\0" * 160)
            with sample.open("rb") as file:
                result = _run_worker(file, {"require_asr": bool(require_asr), "model": str(model)},
                                     python=python, script=Path(__file__), cancel=cancel,
                                     timeout=PREFLIGHT_TIMEOUT, preflight=True)
        expected = ["decode"] + (["asr", "weights", "device"] if require_asr else [])
        rows = result.get("checks", [])
        if (not isinstance(rows, list) or len(rows) != len(expected)
                or any(not isinstance(row, dict) or row.get("code") not in _CHECKS
                       or _CHECKS[row["code"]][0] != name
                       for name, row in zip(expected, rows))):
            return _report([_check("probe_failed")])
        return _report([_check("python_ready")] + [_check(row["code"]) for row in rows])
    except TimeoutError:
        return _report([_check("probe_timeout")])
    except Exception:
        if cancel and cancel.is_set():
            raise RuntimeError("任务已取消") from None
        return _report([_check("probe_failed")])


def _probe(file, request):
    checks = []
    try:
        import av
        from PIL import Image
        with av.open(file) as container:
            frame = next(container.decode(audio=0))
            if frame.samples <= 0:
                raise ValueError("empty probe")
        for codec in ("h264", "mpeg4"):
            av.CodecContext.create(codec, "r")
        Image.new("RGB", (1, 1))
        checks.append(_check("decode_ready"))
    except Exception:
        checks.append(_check("decode_missing"))
    if request.get("require_asr"):
        ct2 = None
        try:
            import faster_whisper  # noqa: F401 -- import only, no model loading
            import ctranslate2 as ct2
            checks.append(_check("asr_ready"))
        except Exception:
            checks.append(_check("asr_missing"))
        try:
            model = Path(request["model"])
            for name in ("model.bin", "config.json", "tokenizer.json"):
                with (model / name).open("rb") as source:
                    if name == "model.bin":
                        if not source.read(1):
                            raise ValueError("empty weights")
                    elif not isinstance(json.load(source), dict):
                        raise ValueError("invalid model metadata")
            vocabulary = model / "vocabulary.json"
            if not vocabulary.is_file():
                vocabulary = model / "vocabulary.txt"
            with vocabulary.open("rb") as source:
                if not source.read(1):
                    raise ValueError("empty vocabulary")
            checks.append(_check("weights_ready"))
        except Exception:
            checks.append(_check("weights_missing"))
        try:
            if ct2 is None or ct2.get_cuda_device_count() < 1:
                raise ValueError("CUDA unavailable")
            if "int8_float16" not in ct2.get_supported_compute_types("cuda", 0):
                raise ValueError("compute type unavailable")
            checks.append(_check("device_ready"))
        except Exception:
            checks.append(_check("device_missing"))
    return {"ok": True, **_report(checks)}


def run_worker(file, request, *, python=None, script=None, cancel=None, timeout=120):
    """Caller keeps its validated read-only binary file open until return.

    Windows duplicates only that handle into the child. Python/script overrides
    are trusted integration/test parameters, never HTTP payload fields.
    """
    # Explicit trusted test/integration runtimes preserve the low-level handle
    # contract. transcribe performs its own ASR preflight before taking the GPU.
    try:
        if python is None and script is None:
            # Freeze the selected interpreter for both the check and execution.
            python, _ = asr_environment()
            require_media_ready(media_preflight(python=python, cancel=cancel))
        return _run_worker(file, request, python=python, script=script, cancel=cancel, timeout=timeout)
    except TimeoutError:
        raise
    except OSError:
        raise RuntimeError("worker_io_failed: Check media handle and temporary-directory permissions.") from None


def _run_worker(file, request, *, python=None, script=None, cancel=None, timeout=120,
                preflight=False):
    if file.writable() or not file.seekable():
        raise ValueError("需要已校验、只读且可 seek 的媒体句柄")
    if cancel and cancel.is_set():
        raise RuntimeError("任务已取消")
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("Worker timeout must be finite and positive")
    python, _ = asr_environment(python=python)
    script = Path(script or __file__).resolve()
    if not python.is_file():
        raise RuntimeError("python_missing: " + _CHECKS["python_missing"][1])
    temp_root = ROOT / "tmp/course-workers"
    temp_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="media-", dir=temp_root) as tmp:
        env = dict(os.environ)
        env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", HF_HUB_OFFLINE="1",
                   TRANSFORMERS_OFFLINE="1")
        for key in ("TEMP", "TMP", "TMPDIR", "HF_HOME", "XDG_CACHE_HOME", "TORCH_HOME", "CUDA_CACHE_PATH"):
            env[key] = tmp
        options = {}
        fd = os.dup(file.fileno())
        try:
            with _SPAWN_LOCK:
                if os.name == "nt":
                    import msvcrt
                    raw = msvcrt.get_osfhandle(fd)
                    os.set_handle_inheritable(raw, True)
                    startup = subprocess.STARTUPINFO()
                    startup.lpAttributeList = {"handle_list": [raw]}
                    options["startupinfo"] = startup
                    arg = str(raw)
                else:
                    options["pass_fds"] = (fd,)
                    arg = str(fd)
                command = [str(python), "-B", str(script), "--handle", arg]
                if preflight:
                    command.append("--preflight")
                tree = ProcessTree(command,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, cwd=tmp, env=env, **options)
        except OSError:
            raise RuntimeError("worker_start_failed: Check the configured interpreter and temporary-directory permissions.") from None
        finally:
            os.close(fd)
        with tree:
            proc = tree.proc
            payload = json.dumps(request).encode("utf-8")
            deadline = time.monotonic() + timeout
            while True:
                if cancel and cancel.is_set():
                    raise RuntimeError("任务已取消")
                if time.monotonic() >= deadline:
                    raise TimeoutError("课程 Worker 超时")
                try:
                    out, _err = proc.communicate(payload, timeout=.1)
                    break
                except subprocess.TimeoutExpired:
                    payload = None
            if proc.returncode:
                raise RuntimeError("worker_failed: Check local media dependencies and input format.")
            try:
                result = json.loads(out)
            except (ValueError, UnicodeError):
                raise RuntimeError("worker_protocol_error: Media worker returned an invalid response.") from None
            if not isinstance(result, dict) or not result.get("ok"):
                raise RuntimeError("worker_failed: Check local media dependencies and input format.")
            return result


def inherited_file(handle):
    if os.name == "nt":
        import msvcrt
        handle = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    file = os.fdopen(handle, "rb")
    if not file.seekable():
        file.close()
        raise ValueError("媒体不支持 seek，请上传副本")
    return file


def capture(file, request):
    import av
    import base64
    from io import BytesIO
    times = request.get("timestamps", [])
    if (not isinstance(times, list) or len(times) > 8
            or any(isinstance(t, bool) or not isinstance(t, (int, float))
                   or not math.isfinite(t) or t < 0 for t in times)):
        raise ValueError("截帧时间无效（最多 8 帧）")
    with av.open(file) as container:
        if not container.streams.video:
            raise ValueError("未找到视频流")
        stream = container.streams.video[0]
        duration = float(container.duration / av.time_base) if container.duration else None
        frames = []
        for timestamp in times:
            if duration is not None and timestamp >= duration:
                raise ValueError("截帧时间超出视频时长")
            container.seek(int(timestamp * av.time_base))
            for frame in container.decode(stream):
                if frame.time is not None and frame.time >= timestamp:
                    image = frame.to_image()
                    image.thumbnail((1920, 1080))
                    output = BytesIO()
                    image.save(output, format="PNG")
                    frames.append({"requested_s": timestamp, "actual_s": frame.time,
                                   "png_base64": base64.b64encode(output.getvalue()).decode("ascii")})
                    break
            else:
                raise ValueError("指定时间未找到视频帧")
        return {"ok": True, "duration_s": duration, "codec": stream.codec_context.name,
                "width": stream.width, "height": stream.height, "frames": frames}


def main(handler=capture):
    parser = argparse.ArgumentParser()
    parser.add_argument("--handle", type=int, required=True)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args()
    try:
        request = json.load(__import__("sys").stdin)
        with inherited_file(args.handle) as file:
            result = _probe(file, request) if args.preflight else handler(file, request)
    except Exception:
        result = {"ok": False, "error": "worker_failed"}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == "__main__":
    main()
