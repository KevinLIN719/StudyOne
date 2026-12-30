"""Course transcription in the external read-only Python/model environment.

Parent API: transcribe(validated_read_only_file, cancel=event, timeout=7200,
                       language=None) -> {ok, segments, language, duration_s}.
Segments are [{start_s, end_s, text}]. Caller serializes its own transcript and
checkpoints after return. This layer never writes Track data. Exceptions match
course_capture_worker.run_worker; GPU busy raises gpu_lease.GpuBusy.
The GPU lease encloses child startup, inference and Job teardown. No CPU/model
download fallback. Live GPU throughput/accuracy requires integration acceptance.
"""
import os
from pathlib import Path
import site
import sys

from course_capture_worker import (EXTERNAL as EXTERNAL, asr_environment, main, media_preflight,
                                   require_media_ready, run_worker)
from gpu_lease import GPU

_DLL_HANDLES = []


def _register_cuda_dlls():
    """Expose venv-bundled nvidia/*/bin DLLs (cuBLAS/cuDNN) on Windows."""
    if os.name != "nt":
        return
    roots = []
    for raw in (*(site.getsitepackages() if hasattr(site, "getsitepackages") else ()),
                str(Path(sys.prefix) / "Lib" / "site-packages")):
        p = Path(raw)
        if p.is_dir() and p not in roots:
            roots.append(p)
    added = []
    existing = os.environ.get("PATH", "").split(os.pathsep)
    existing_lower = {entry.lower() for entry in existing if entry}
    for root in roots:
        nvidia = root / "nvidia"
        if not nvidia.is_dir():
            continue
        for bin_dir in sorted(nvidia.glob("*/bin")):
            if not bin_dir.is_dir():
                continue
            text = str(bin_dir)
            if hasattr(os, "add_dll_directory"):
                try:
                    _DLL_HANDLES.append(os.add_dll_directory(text))
                except OSError:
                    pass
            if text.lower() not in existing_lower:
                added.append(text)
                existing_lower.add(text.lower())
    if added:
        os.environ["PATH"] = os.pathsep.join(added + existing)


def transcribe(file, *, cancel=None, timeout=7200, language=None, python=None, model=None):
    try:
        python, model = asr_environment(python=python, model=model)
    except (OSError, ValueError):
        require_media_ready({"ready": False, "checks": [{"code": "probe_failed"}]})
    require_media_ready(media_preflight(require_asr=True, python=python, model=model, cancel=cancel))
    with GPU.long(cancel=cancel):
        return run_worker(file, {"language": language,
                               "model": str(model)},
                          script=Path(__file__), python=python, cancel=cancel, timeout=timeout)


def recognize(file, request):
    _register_cuda_dlls()
    from faster_whisper import WhisperModel
    model = Path(request["model"])
    if not (model / "model.bin").is_file():
        raise ValueError("本地转录权重不可用，禁止下载回退")
    language = request.get("language")
    if language not in (None, "en", "zh", "yue"):
        raise ValueError("不支持的转录语言")
    engine = WhisperModel(str(model), device="cuda", compute_type="int8_float16",
                          local_files_only=True)
    segments, info = engine.transcribe(file, language=language, vad_filter=True, beam_size=5)
    rows = [{"start_s": s.start, "end_s": s.end, "text": s.text.strip()} for s in segments]
    return {"ok": True, "segments": rows, "language": info.language,
            "duration_s": info.duration}


if __name__ == "__main__":
    main(recognize)
