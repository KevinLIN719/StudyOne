"""Phase 2B YouTube URL validation, public transcript ingestion, and supplement links."""

from __future__ import annotations

import hashlib
import html
import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

import course_tracks
import workspace_store
from course_tracks import read_json
from workspace_store import atomic_json

_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_ALLOWED_HOSTS = frozenset({
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtu.be",
    "www.youtube-nocookie.com",
})
_MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024
_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyOne/2.0"


def parse_youtube_url(url: str) -> dict:
    """Strictly validate a YouTube URL and return normalized video metadata."""
    raw = str(url or "").strip()
    if not raw or len(raw) > 2048:
        raise course_tracks.CourseError("请输入有效的 YouTube 视频链接", 400, "invalid_youtube_url")
    if _VIDEO_ID_RE.fullmatch(raw):
        vid = raw
    else:
        parsed = urllib.parse.urlsplit(raw)
        if parsed.scheme not in ("http", "https"):
            raise course_tracks.CourseError("仅支持 http/https YouTube 链接", 400, "invalid_youtube_url")
        host = (parsed.hostname or "").lower()
        if host not in _ALLOWED_HOSTS:
            raise course_tracks.CourseError("仅支持 youtube.com 或 youtu.be 链接", 400, "invalid_youtube_url")
        vid = ""
        path_parts = [p for p in parsed.path.split("/") if p]
        if host == "youtu.be":
            vid = path_parts[0] if path_parts else ""
        elif parsed.path == "/watch":
            vid = (urllib.parse.parse_qs(parsed.query).get("v") or [""])[0]
        elif len(path_parts) >= 2 and path_parts[0] in ("embed", "shorts", "live"):
            vid = path_parts[1]
        if not _VIDEO_ID_RE.fullmatch(vid):
            raise course_tracks.CourseError("无法从链接中识别合法的 YouTube 视频 ID", 400, "invalid_youtube_url")
    return {
        "video_id": vid,
        "canonical_url": f"https://www.youtube.com/watch?v={vid}",
        "embed_url": f"https://www.youtube-nocookie.com/embed/{vid}?enablejsapi=1&rel=0",
    }


def _validate_youtube_fetch_url(url: str) -> str:
    parsed = urllib.parse.urlsplit(str(url or "").strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not (
        host in _ALLOWED_HOSTS or host.endswith(".youtube.com") or host.endswith(".googlevideo.com")
    ):
        raise course_tracks.CourseError("拒绝访问非 YouTube 域名", 400, "disallowed_host")
    return url


class _SafeYouTubeRedirectHandler(urllib.request.HTTPRedirectHandler):
    max_redirections = 3

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        _validate_youtube_fetch_url(resolved)
        return super().redirect_request(req, fp, code, msg, headers, resolved)


def _http_get_text(url: str, timeout: int = 15) -> str:
    _validate_youtube_fetch_url(url)
    opener = urllib.request.build_opener(_SafeYouTubeRedirectHandler())
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT, "Accept-Language": "en,zh-CN;q=0.8"})
    with opener.open(req, timeout=timeout) as resp:
        _validate_youtube_fetch_url(resp.geturl())
        raw = resp.read(_MAX_TRANSCRIPT_BYTES)
    return raw.decode("utf-8", errors="replace")


def _format_ts(seconds: float) -> str:
    total = max(0, int(seconds))
    hrs, rem = divmod(total, 3600)
    mins, secs = divmod(rem, 60)
    return f"{hrs:02d}:{mins:02d}:{secs:02d}"


def _extract_caption_tracks(watch_html: str) -> tuple[str, list[dict]]:
    title_m = re.search(r"<title>(.*?)</title>", watch_html, re.IGNORECASE | re.DOTALL)
    title = html.unescape(title_m.group(1)).strip() if title_m else ""
    if title.endswith(" - YouTube"):
        title = title[:-10].strip()

    marker = '"captionTracks":'
    idx = watch_html.find(marker)
    if idx < 0:
        return title, []
    start = watch_html.find("[", idx + len(marker))
    if start < 0:
        return title, []
    depth = 0
    in_str = False
    escaped = False
    end = -1
    for pos in range(start, min(len(watch_html), start + 200_000)):
        ch = watch_html[pos]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    end = pos + 1
                    break
    if end < 0:
        return title, []
    try:
        tracks = json.loads(watch_html[start:end])
    except ValueError:
        return title, []
    return title, [t for t in tracks if isinstance(t, dict) and t.get("baseUrl")]


def _pick_caption_track(tracks: list[dict]) -> dict | None:
    if not tracks:
        return None

    def score(tr: dict) -> tuple[int, int]:
        lang = str(tr.get("languageCode") or "").lower()
        is_asr = str(tr.get("kind") or "") == "asr"
        lang_rank = 0 if lang.startswith("en") else (1 if lang.startswith("zh") else 2)
        return (1 if is_asr else 0, lang_rank)

    return sorted(tracks, key=score)[0]


def parse_timedtext_xml(xml_text: str) -> tuple[str, float]:
    """Parse YouTube timedtext XML into course_ingest-compatible timestamped segments."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as exc:
        raise course_tracks.CourseError("字幕 XML 解析失败", 502, "youtube_caption_parse_error") from exc
    lines = []
    max_end = 0.0
    seq = 0
    for elem in root.iter("text"):
        txt = html.unescape("".join(elem.itertext())).replace("\n", " ").strip()
        txt = re.sub(r"\s+", " ", txt)
        if not txt:
            continue
        seq += 1
        try:
            start = float(elem.attrib.get("start") or 0.0)
            dur = float(elem.attrib.get("dur") or 0.0)
        except ValueError:
            raise course_tracks.CourseError("字幕时间范围无效", 502, "youtube_caption_parse_error") from None
        if not math.isfinite(start + dur) or start < 0 or dur < 0:
            raise course_tracks.CourseError("字幕时间范围无效", 502, "youtube_caption_parse_error")
        max_end = max(max_end, start + dur)
        lines.append(f"[{_format_ts(start)}] {txt} <!-- segment_id=yt-{seq:04d} start_s={start} end_s={start + dur} -->")
    if not lines:
        return "", 0.0
    header = f"材料时间范围：00:00:00–{_format_ts(max_end)}"
    return "\n".join([header, *lines]), max_end


_MANUAL_TS_LINE = re.compile(r"^\[(\d{1,4}:\d{2}(?::\d{2})?)\]\s*(.+)$")


def _normalize_manual_transcript(raw_text: str) -> tuple[str, float, str]:
    # A comment alone does not establish timing. Check every content line.
    from course_ingest import transcript, SEGMENT
    content = [line.strip() for line in raw_text.splitlines() if line.strip()
               and not line.strip().startswith(("#", "材料时间范围", "原始 PDF 文件名", "时间来源："))]
    if content and all(SEGMENT.fullmatch(line) for line in content):
        parsed = transcript(raw_text)
        return (raw_text, float(parsed["material_end"] or parsed["segments"][-1]["end_s"] or 0),
                parsed.get("time_source", "manual_timestamped"))
    lines = []
    seq = 0
    all_explicit_ts = True
    max_s = 0.0
    for line in raw_text.splitlines():
        clean = line.strip()
        if not clean:
            continue
        seq += 1
        m = _MANUAL_TS_LINE.match(clean)
        if m:
            parts = [int(p) for p in m.group(1).split(":")]
            if any(p >= 60 for p in parts[1:]):
                raise course_tracks.CourseError("字幕时间戳无效", 400, "invalid_transcript_timestamp")
            sec = parts[0] * 3600 + parts[1] * 60 + parts[2] if len(parts) == 3 else parts[0] * 60 + parts[1]
            max_s = max(max_s, float(sec))
            lines.append(f"[{_format_ts(sec)}] {m.group(2).strip()} <!-- segment_id=manual-{seq:04d} -->")
        else:
            all_explicit_ts = False
            lines.append(f"[00:00:00] {clean} <!-- segment_id=manual-{seq:04d} -->")
    if not lines:
        return "", 0.0, "manual_untimed"
    if all_explicit_ts:
        header = f"材料时间范围：00:00:00–{_format_ts(max_s)}"
        return "\n".join([header, *lines]), max_s, "manual_timestamped"
    # Plain untimed text: never fabricate fake 15s timestamps or a fake duration.
    return "\n".join(["时间来源：manual_untimed", *lines]), 0.0, "manual_untimed"


def fetch_youtube_transcript(video_id: str, *, fetcher=None, timeout: int = 15) -> dict:
    """Fetch public YouTube video title and timestamped transcript."""
    get_text = fetcher or (lambda u: _http_get_text(u, timeout=timeout))
    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        watch_html = get_text(watch_url)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise course_tracks.CourseError(
            "无法连接 YouTube 获取公开字幕，可检查网络或在导入框直接粘贴字幕文本",
            502,
            "youtube_fetch_failed",
        ) from exc
    title, tracks = _extract_caption_tracks(watch_html)
    chosen = _pick_caption_track(tracks)
    if not chosen:
        raise course_tracks.CourseError(
            "该 YouTube 视频未提供公开字幕，可在导入框粘贴字幕文本后继续构建",
            422,
            "youtube_no_captions",
        )
    caption_url = str(chosen["baseUrl"]).replace("\\u0026", "&")
    try:
        xml_text = get_text(caption_url)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise course_tracks.CourseError("拉取 YouTube 字幕流失败", 502, "youtube_fetch_failed") from exc
    transcript, duration_s = parse_timedtext_xml(xml_text)
    if not transcript.strip():
        raise course_tracks.CourseError("抓取到的 YouTube 字幕内容为空", 422, "youtube_empty_captions")
    return {
        "title": title or f"YouTube {video_id}",
        "language": str(chosen.get("languageCode") or ""),
        "transcript": transcript,
        "duration_s": round(duration_s, 1),
    }


def register_youtube_assets(track, url: str, *, title: str = "", transcript_text: str = "", fetcher=None) -> dict:
    """Register a YouTube video metadata record and immutable transcript snapshot into a Track."""
    meta = parse_youtube_url(url)
    video_id = meta["video_id"]
    manual_transcript = str(transcript_text or "").strip()
    if manual_transcript:
        norm_text, norm_dur, time_source = _normalize_manual_transcript(manual_transcript)
        fetched = {
            "title": str(title or "").strip() or f"YouTube {video_id}",
            "language": "manual",
            "transcript": norm_text,
            "duration_s": norm_dur,
            "time_source": time_source,
        }
    else:
        fetched = fetch_youtube_transcript(video_id, fetcher=fetcher)
        fetched["time_source"] = "youtube_captions"
        if str(title or "").strip():
            fetched["title"] = str(title).strip()

    transcript_bytes = fetched["transcript"].encode("utf-8")
    if len(transcript_bytes) > _MAX_TRANSCRIPT_BYTES:
        raise course_tracks.CourseError("逐字稿文本超过 2MB 限制", 400, "transcript_too_large")
    sha = hashlib.sha256(transcript_bytes).hexdigest()
    tr_asset_id = hashlib.sha256(
        f"yt-tr:{video_id}:{sha}:{fetched['time_source']}".encode("utf-8")).hexdigest()[:32]
    vid_asset_id = hashlib.sha256(f"yt-vid:{video_id}".encode("utf-8")).hexdigest()[:32]

    with workspace_store.LOCK:
        snap_path = track.blob_path(tr_asset_id)
        snap_path.parent.mkdir(parents=True, exist_ok=True)
        snap_path.write_bytes(transcript_bytes)

        assets = track.assets()
        now = time.time()
        assets[tr_asset_id] = {
            "asset_id": tr_asset_id,
            "track_id": track.track_id,
            "kind": "transcript",
            "source_type": "youtube",
            "display_name": f"{fetched['title']} (YouTube 字幕).md",
            "size_bytes": len(transcript_bytes),
            "sha256": sha,
            "asset_version": f"sha256:{sha[:16]}",
            "youtube": {
                **meta,
                "title": fetched["title"],
                "language": fetched["language"],
                "duration_s": fetched["duration_s"],
                "time_source": fetched["time_source"],
            },
            "status": "ready",
            "created_at": now,
        }
        assets[vid_asset_id] = {
            "asset_id": vid_asset_id,
            "track_id": track.track_id,
            "kind": "video",
            "source_type": "youtube",
            "display_name": f"{fetched['title']} (YouTube)",
            "size_bytes": 0,
            # A transcript's last cue is not the duration of its source video.
            "duration_s": None,
            "browser_playable": True,
            "video_codec": "youtube",
            "audio_codec": "youtube",
            "asset_version": f"yt:{video_id}",
            "youtube": {
                **meta,
                "title": fetched["title"],
                "duration_s": None,
            },
            "status": "ready",
            "created_at": now,
        }
        atomic_json(track.state / "assets.json", assets)

    return {
        "video_id": video_id,
        "title": fetched["title"],
        "canonical_url": meta["canonical_url"],
        "embed_url": meta["embed_url"],
        "duration_s": fetched["duration_s"],
        "duration_source": "transcript_extent",
        "language": fetched["language"],
        "time_source": fetched["time_source"],
        "transcript_asset_id": tr_asset_id,
        "video_asset_id": vid_asset_id,
    }


def _supplements_path(context):
    return context.isolated(context.state / "youtube_supplements.json")


def get_supplement(context, course_id: str) -> dict | None:
    cid = str(course_id or "").strip()
    if not cid:
        return None
    data = read_json(_supplements_path(context), {})
    row = data.get(cid)
    return dict(row) if isinstance(row, dict) else None


def list_supplements(context) -> dict:
    data = read_json(_supplements_path(context), {})
    return data if isinstance(data, dict) else {}


def set_supplement(context, course_id: str, url: str, title: str = "") -> dict:
    cid = str(course_id or "").strip()
    if not cid or len(cid) > 120:
        raise course_tracks.CourseError("课程节点编号无效", 400, "invalid_course_id")
    meta = parse_youtube_url(url)
    clean_title = str(title or "").strip()[:160] or f"拓展视频 · {meta['video_id']}"
    record = {
        "course_id": cid,
        "video_id": meta["video_id"],
        "canonical_url": meta["canonical_url"],
        "embed_url": meta["embed_url"],
        "title": clean_title,
        "updated_at": int(time.time()),
    }
    with workspace_store.LOCK:
        path = _supplements_path(context)
        data = read_json(path, {})
        if not isinstance(data, dict):
            data = {}
        data[cid] = record
        atomic_json(path, data)
    return record


def delete_supplement(context, course_id: str) -> dict:
    cid = str(course_id or "").strip()
    with workspace_store.LOCK:
        path = _supplements_path(context)
        data = read_json(path, {})
        if not isinstance(data, dict):
            data = {}
        removed = data.pop(cid, None) is not None
        atomic_json(path, data)
    return {"ok": True, "removed": removed, "course_id": cid}
