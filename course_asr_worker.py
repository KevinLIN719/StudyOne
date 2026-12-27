"""Course transcription in the external read-only Python/model environment.

Parent API: transcribe(validated_read_only_file, cancel=event, timeout=7200,
                       language=None) -> {ok, segments, language, duration_s}.
Segments are [{start_s, end_s, text}]. Caller serializes its own transcript and
checkpoints after return. This layer never writes Track data. Exceptions match
course_capture_worker.run_worker; GPU busy raises gpu_lease.GpuBusy.
The GPU lease encloses child startup, inference and Job teardown. No CPU/model
download fallback. Live GPU throughput/accuracy requires integration acceptance.
"""
from pathlib import Path

from course_capture_worker import (EXTERNAL as EXTERNAL, asr_environment, main, media_preflight,
                                   require_media_ready, run_worker)
from gpu_lease import GPU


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
