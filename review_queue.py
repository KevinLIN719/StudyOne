"""Read-only review queues from records owned by one explicit workspace."""
import json
import math

import course_tracks
from urllib.parse import urlencode

import store
import workspace_store as workspaces


SUPPORTED = "\u652f\u6301"
PENDING = "pending"
PRIORITY = {"\u4e0d\u652f\u6301": 0, "\u90e8\u5206\u652f\u6301": 1, "\u4fe1\u606f\u4e0d\u8db3": 2, PENDING: 3}


def _dict(value):
    return value if isinstance(value, dict) else {}


def _rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def _text(value):
    return value if isinstance(value, str) else ""


def _number(value):
    if type(value) not in (int, float):
        return 0
    try:
        return value if math.isfinite(value) else 0
    except OverflowError:
        return 0


def _timestamp(value, fallback=0):
    """Positive values >= 1e11 are milliseconds; smaller values are Unix seconds.

    Invalid/nonpositive values use fallback under the same threshold assumption.
    """
    value = _number(value)
    if value <= 0:
        value = _number(fallback)
    if value <= 0:
        return 0
    return value / 1000 if value >= 1e11 else value


def _page(value):
    return value if type(value) is int and value > 0 else None


def _idx(value):
    return value if type(value) is int and value >= 0 else None


def _paragraphs(record):
    return {p["i"]: p for p in _rows(_dict(record.get("parse")).get("paras"))
            if _idx(p.get("i")) is not None}


def _location(item, paragraphs):
    idx = _idx(item.get("idx"))
    source = _dict(item.get("anchor_source")) or _dict(item.get("source"))
    page = _page(item.get("page")) or _page(source.get("page")) or _page(paragraphs.get(idx, {}).get("page"))
    return idx, page


def _item(kind, doc, record, source_id, text, *, idx=None, page=None, **extra):
    return {"kind": kind, "doc_id": doc["sha"], "document_name": _text(doc.get("name")),
            "source_id": str(source_id), "text": _text(text), "idx": idx, "page": page,
            "updated_at": _timestamp(record.get("updated")), **extra}


def _literature(doc, record):
    paragraphs = _paragraphs(record)
    claims = _rows(_dict(record.get("summary")).get("claims"))
    reviews = [r for r in _dict(record.get("claim_reviews")).values() if isinstance(r, dict)]
    items = []
    for index, claim in enumerate(claims):
        if not _text(claim.get("claim")):
            continue
        # All cached model reviews can coexist. A conflict stays visible for human review.
        matches = [r for r in reviews if r.get("idx") == claim.get("idx") and r.get("claim") == claim["claim"]]
        statuses = [r.get("status") for r in matches] or [_dict(claim.get("support_review")).get("status")]
        pending = [s if isinstance(s, str) and s in PRIORITY else PENDING for s in statuses if s != SUPPORTED]
        if not pending:
            continue
        status = min(pending, key=PRIORITY.__getitem__)
        selected = next((r for r in matches if r.get("status") == status), {})
        idx, page = _location(claim, paragraphs)
        evidence = next(iter(_rows(claim.get("evidence_sources"))), {})
        page = page or _page(evidence.get("page"))
        items.append(_item("summary_claim", doc, record, index, claim["claim"], idx=idx, page=page,
                           status=status, reason=_text(selected.get("reason")),
                           source_text=(_text(paragraphs.get(idx, {}).get("text")) or _text(selected.get("source_text"))
                                        or _text(evidence.get("quote"))),
                           quote=_text(claim.get("quote")) or _text(evidence.get("quote"))))
    for review_id, review in _dict(record.get("ask_reviews")).items():
        review = _dict(review)
        sources = {s["idx"]: s for s in _rows(review.get("sources")) if _idx(s.get("idx")) is not None}
        for index, claim in enumerate(_rows(review.get("items"))):
            if claim.get("status") == SUPPORTED or not _text(claim.get("claim")):
                continue
            idx, page = _location(claim, paragraphs)
            page = page or _page(sources.get(idx, {}).get("page"))
            status = claim.get("status")
            items.append(_item("ask_claim", doc, record, f"{review_id}:{index}", claim["claim"],
                               idx=idx, page=page, status=status if isinstance(status, str) and status in PRIORITY else PENDING,
                               ask_id=_text(review.get("ask_id")), reason=_text(claim.get("reason")),
                               source_text=_text(sources.get(idx, {}).get("text")) or _text(paragraphs.get(idx, {}).get("text")),
                               quote=_text(claim.get("quote"))))
    return items


def _books(doc, record):
    paragraphs = _paragraphs(record)
    items = []
    for field, kind in (("notes", "note"), ("highlights", "highlight")):
        for index, row in enumerate(_rows(record.get(field))):
            idx, page = _location(row, paragraphs)
            if page is not None:
                items.append(_item(kind, doc, record, row.get("id", index), row.get("text"), idx=idx, page=page))
    for index, row in enumerate(_rows(_dict(record.get("reading_bookmark")).get("bookmarks"))):
        page = _page(row.get("page"))
        if page is not None:
            items.append(_item("bookmark", doc, record, row.get("id", index), row.get("text"), page=page,
                               question=_text(row.get("question"))))
    progress = _dict(record.get("book_progress"))
    completed = progress.get("completed") if isinstance(progress.get("completed"), list) else []
    for chapter, recap in _dict(progress.get("recaps")).items():
        recap = _dict(recap)
        pages = recap.get("evidence_pages")
        for page in sorted({_page(p) for p in pages if _page(p) is not None}) if isinstance(pages, list) else []:
            items.append(_item("chapter_evidence", doc, record, f"{chapter}:{page}", recap.get("recap"),
                               page=page, chapter_id=str(chapter), summary=_text(recap.get("summary")),
                               completed=chapter in completed,
                               updated_at=_timestamp(recap.get("updated_at"), record.get("updated"))))
    return items


def aggregate(context):
    """No reconciliation, publication, model calls or legacy fallback is allowed here."""
    if not isinstance(context, workspaces.WorkspaceContext) or context.workspace not in ("literature", "books"):
        raise ValueError("\u590d\u4e60\u6e05\u5355\u4ec5\u652f\u6301\u6587\u732e\u6216\u4e66\u7c4d\u5de5\u4f5c\u533a")
    items, errors = [], []
    with workspaces.LOCK:
        token = workspaces.ACTIVE.set(context)
        try:
            # documents() reconciles delete journals, so deliberately enumerate read-only.
            for path in sorted((context.state / "documents").glob("*.json")):
                if not workspaces.SHA.fullmatch(path.stem):
                    continue
                doc = context.lookup(path.stem)
                if not doc or doc.get("sha") != path.stem:
                    continue
                try:
                    record = store.load(path.stem)
                except store.StoreRecordError as exc:
                    errors.append({"doc_id": path.stem, "code": "store_record_error", "error": str(exc)})
                    continue
                if record is None:
                    continue
                extractor = _literature if context.workspace == "literature" else _books
                for item in extractor(doc, record):
                    item["href"] = "/" + context.workspace + "?" + urlencode({"doc": path.stem})
                    items.append(item)
        finally:
            workspaces.ACTIVE.reset(token)
    items.sort(key=lambda item: (PRIORITY.get(item.get("status"), 4), -item["updated_at"],
                                 item["doc_id"], item["page"] or 0, item["kind"], item["source_id"]))
    return {"workspace": context.workspace, "items": items, "total": len(items), "errors": errors}


RESUMABLE = {"failed", "interrupted", "cancelled", "draft_ready"}
STAGES = {"prepare", "transcribe", "pass_a", "pass_b", "pass_c_outline", "pass_c_exercises", "complete"}
ERROR_SUMMARIES = {
    "failed": "\u8bb2\u6b21\u751f\u6210\u5931\u8d25\uff0c\u53ef\u68c0\u67e5\u6750\u6599\u4e0e\u6a21\u578b\u540e\u7eed\u529e",
    "interrupted": "\u4e0a\u6b21\u751f\u6210\u5df2\u4e2d\u65ad\uff0c\u53ef\u4ece\u5df2\u6709\u65ad\u70b9\u7eed\u529e",
    "cancelled": "\u8bb2\u6b21\u751f\u6210\u5df2\u53d6\u6d88\uff0c\u53ef\u91cd\u65b0\u7eed\u529e",
    "draft_ready": "\u8349\u7a3f\u5df2\u5c31\u7eea\uff0c\u5f85\u68c0\u67e5\u5e76\u53d1\u5e03",
}


def _read_object(context, path):
    value = json.loads(context.isolated(path).read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Expected an object")
    return value


def resume(context):
    """Read course state without constructing a manager or recovering interrupted jobs."""
    if not isinstance(context, workspaces.WorkspaceContext) or context.workspace != "code":
        raise ValueError("\u8bb2\u6b21\u7eed\u529e\u6e05\u5355\u4ec5\u652f\u6301\u8bfe\u7a0b\u5de5\u4f5c\u533a")
    items, errors = [], []
    with workspaces.LOCK:
        for path in sorted((context.state / "tracks").glob("*/lectures/*/manifest.json")):
            tid, lid = path.parents[2].name, path.parent.name
            try:
                course_tracks.identifier(tid)
                course_tracks.identifier(lid)
            except ValueError:
                errors.append({"code": "invalid_identifier"})
                continue
            identity = {"track_id": tid, "lec_id": lid}
            try:
                row = _read_object(context, path)
                if row.get("track_id", tid) != tid or row.get("lec_id", lid) != lid:
                    raise ValueError("Manifest identity mismatch")
                modified = path.stat().st_mtime
            except (OSError, ValueError):
                errors.append({**identity, "code": "manifest_unreadable"})
                continue
            status = row.get("status")
            if not isinstance(status, str) or status not in RESUMABLE:
                continue
            stage = row.get("stage")
            try:
                state = _read_object(context, path.parent / "pipeline_state.json")
            except FileNotFoundError:
                state = {}
            except (OSError, ValueError):
                errors.append({**identity, "code": "pipeline_state_unreadable"})
                state = {}
            checkpoint = row.get("checkpoint_key")
            if isinstance(checkpoint, str) and checkpoint and state.get("checkpoint_key") == checkpoint:
                stage = state.get("stage", stage)
            items.append({**identity, "status": status,
                          "stage": stage if isinstance(stage, str) and stage in STAGES else None,
                          # Never serialize raw error, error_code, title, inputs or model config.
                          "error_summary": ERROR_SUMMARIES[status],
                          "updated_at": _timestamp(row.get("updated_at"), modified),
                          "href": "/learn?" + urlencode({"track": tid, "lecture": lid})})
    items.sort(key=lambda row: (-row["updated_at"], row["track_id"], row["lec_id"]))
    return {"workspace": "code", "items": items, "total": len(items), "errors": errors}
