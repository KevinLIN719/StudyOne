"""Explicit read-only local metadata diagnostics; never recover or repair user data."""
import json
from pathlib import Path

import course_tracks
import store
import workspace_store as workspaces
import workspace_tasks


RESUMABLE = {"failed", "interrupted", "cancelled", "draft_ready"}
LECTURE_STATUSES = RESUMABLE | {"queued", "running", "cancelling", "published", "complete"}
READ_ERRORS = (OSError, ValueError, RecursionError)


def _issue(issues, workspace, code, **identity):
    # Only caller-validated identifiers and fixed codes enter the response.
    issues.append({"workspace": workspace, **identity, "code": code})


def _object(context, path):
    value = json.loads(context.isolated(path).read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Expected object")
    return value


def _record_state(context, issues):
    candidates = set()
    for directory in ("documents", "records"):
        for path in context.isolated(context.state / directory).glob("*.json"):
            if workspaces.SHA.fullmatch(path.stem):
                candidates.add(path.stem)
            else:
                _issue(issues, context.workspace, "invalid_record_identifier")
    checked = 0
    token = workspaces.ACTIVE.set(context)
    try:
        for doc_id in sorted(candidates):
            try:
                owner = _object(context, context.manifest(doc_id))
                if owner.get("deleted"):
                    continue
                if owner.get("sha") != doc_id or owner.get("doc_id", doc_id) != doc_id:
                    raise ValueError("Manifest identity mismatch")
            except FileNotFoundError:
                pass  # Orphan records remain diagnosable without publishing a document.
            except READ_ERRORS:
                _issue(issues, context.workspace, "document_manifest_unreadable", doc_id=doc_id)
            checked += 1
            try:
                store.load(doc_id)  # Missing record is allowed for an unparsed document.
            except store.StoreRecordError:
                _issue(issues, context.workspace, "store_record_error", doc_id=doc_id)
            except READ_ERRORS:
                _issue(issues, context.workspace, "store_record_error", doc_id=doc_id)
    finally:
        workspaces.ACTIVE.reset(token)
    return {"checked_records": checked}


def _directories(context, path):
    directory = context.isolated(path)
    if not directory.exists():
        return []
    return sorted(p for p in directory.iterdir() if p.is_dir())


def _course_state(context, issues):
    checked, resumable = 0, 0
    for track in _directories(context, context.state / "tracks"):
        try:
            course_tracks.identifier(track.name)
            context.isolated(track)
        except READ_ERRORS:
            _issue(issues, "code", "invalid_track_directory")
            continue
        try:
            lectures = _directories(context, track / "lectures")
        except READ_ERRORS:
            _issue(issues, "code", "lecture_directory_unreadable", track_id=track.name)
            continue
        for lecture in lectures:
            try:
                course_tracks.identifier(lecture.name)
                context.isolated(lecture)
            except READ_ERRORS:
                _issue(issues, "code", "invalid_lecture_directory", track_id=track.name)
                continue
            checked += 1
            identity = {"track_id": track.name, "lec_id": lecture.name}
            try:
                row = _object(context, lecture / "manifest.json")
                status = row.get("status")
                if (not isinstance(status, str) or status not in LECTURE_STATUSES
                        or row.get("track_id", track.name) != track.name
                        or row.get("lec_id", lecture.name) != lecture.name):
                    raise ValueError("Invalid manifest fields")
                if status in {"queued", "running", "cancelling"}:
                    inputs, checkpoint = row.get("inputs"), row.get("checkpoint_key")
                    if (not isinstance(inputs, dict)
                            or inputs.get("mode") not in ("slides_only", "video_slides", "transcript_slides")
                            or not isinstance(checkpoint, str) or not checkpoint):
                        raise ValueError("Incomplete active lecture manifest")
                resumable += status in RESUMABLE
            except READ_ERRORS:
                _issue(issues, "code", "manifest_unreadable", **identity)
            try:
                state = _object(context, lecture / "pipeline_state.json")
                if (("stage" in state and not isinstance(state["stage"], str))
                        or ("checkpoint_key" in state and not isinstance(state["checkpoint_key"], str))
                        or ("windows" in state and not isinstance(state["windows"], dict))):
                    raise ValueError("Invalid pipeline fields")
            except FileNotFoundError:
                pass  # A lecture need not have begun processing yet.
            except READ_ERRORS:
                _issue(issues, "code", "pipeline_state_unreadable", **identity)
    return {"lecture_count": checked, "resume_count": resumable}


def _task_state(rows, history_issues):
    history_issues = history_issues if type(history_issues) is int and history_issues >= 0 else 0
    failed, abnormal = 0, history_issues
    for row in rows:
        if not isinstance(row, dict):
            abnormal += 1
            continue
        workspace, status = row.get("workspace"), row.get("status")
        if (not isinstance(workspace, str) or workspace not in workspaces.WORKSPACES
                or not isinstance(status, str) or status not in workspace_tasks.STATUSES):
            abnormal += 1
            continue
        failed += status == "failed"
        abnormal += status == "interrupted"
    return {"failed": failed, "abnormal": abnormal, "history_issues": history_issues}


def aggregate(root, task_rows=(), task_issue_count=0):
    """Scan only on explicit request. Task input must come from a read-only cache snapshot."""
    root = Path(root).resolve()
    issues, spaces = [], {}
    with workspaces.LOCK:
        for workspace in workspaces.WORKSPACES:
            context = workspaces.WorkspaceContext(workspace, root)
            try:
                spaces[workspace] = _course_state(context, issues) if workspace == "code" else _record_state(context, issues)
            except READ_ERRORS:
                _issue(issues, workspace, "workspace_unreadable")
                spaces[workspace] = ({"lecture_count": 0, "resume_count": 0} if workspace == "code"
                                     else {"checked_records": 0})
            spaces[workspace]["issue_count"] = sum(item["workspace"] == workspace for item in issues)
    tasks = _task_state(task_rows, task_issue_count)
    return {"healthy": not issues and tasks["failed"] == 0 and tasks["abnormal"] == 0,
            "workspaces": spaces, "tasks": tasks, "issues": issues}
