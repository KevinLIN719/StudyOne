"""Workspace document publication and historical library access."""
import json
import math
import os
import re
import shutil
import tempfile
import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import store

WORKSPACES = ("literature", "books", "code")
ROOT = Path(__file__).resolve().parent
LOCK = threading.RLock()
ACTIVE = ContextVar("studyone_workspace", default=None)
TASK = ContextVar("studyone_document_task", default=None)
DOCUMENTS = ContextVar("studyone_document_generations", default=None)
SHA = re.compile(r"[0-9a-f]{64}")


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(value, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


@dataclass(frozen=True)
class WorkspaceContext:
    workspace: str
    root: Path

    def __post_init__(self):
        if self.workspace not in WORKSPACES:
            raise ValueError("无效工作区")

    @staticmethod
    def isolated(path):
        if path.resolve() != path:
            raise ValueError("工作区目录不允许链接到其他位置")
        return path

    @property
    def state(self):
        return self.isolated(self.root / "store" / "workspaces" / self.workspace)

    @property
    def files(self):
        return self.isolated(self.root / "data" / "workspaces" / self.workspace / "files")

    def manifest(self, doc_id):
        if not isinstance(doc_id, str) or not SHA.fullmatch(doc_id):
            raise ValueError("无效文档 ID")
        return self.isolated(self.state / "documents" / (doc_id + ".json"))

    def record(self, doc_id):
        self.manifest(doc_id)  # Apply the same ownership identifier validation.
        return self.isolated(self.state / "records" / (doc_id + ".json"))

    def lookup(self, doc_id, *, deleted=False):
        try:
            item = json.loads(self.manifest(doc_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(item, dict) or "updated" not in item:
            return None
        return item if deleted or not item.get("deleted") else None

    @property
    def trash_state(self):
        return self.isolated(self.state / ".delete_journal")

    @property
    def trash_files(self):
        return self.isolated(self.files / ".trash")

    def _delete_entry(self, jpath):
        """Validate journal paths before any recovery I/O, including older A/B entries."""
        entry = json.loads(self.isolated(jpath).read_text(encoding="utf-8"))
        doc_id, gen = entry["doc_id"], entry["generation"]
        self.manifest(doc_id)
        if type(gen) is not int or gen < 1 or type(entry.get("keep")) is not bool:
            raise ValueError("Invalid delete generation or keep option")
        token = f"{doc_id}-{gen}"
        if jpath.name != token + ".json":
            raise ValueError("Delete journal identity mismatch")
        full = self.isolated(Path(entry["orig_file"]))
        if (not full.is_relative_to(self.files / doc_id / str(gen))
                or full.parent != self.files / doc_id / str(gen)):
            # Restored publications may retain the original physical generation path.
            original = entry.get("original_manifest", {})
            if (not full.is_relative_to(self.files / doc_id)
                    or self.root / original.get("path", "") != full):
                raise ValueError("Delete source outside its document")
        expected_file = (full.parent / ".delete-trash" / (token + ".pdf")
                         if entry.get("version") == 2 else self.trash_files / (token + ".pdf"))
        staged = self.isolated(Path(entry["staged_file"]))
        if staged != expected_file:
            raise ValueError("Invalid staged file path")
        rec = self.record(doc_id)
        staged_rec = None
        if entry.get("staged_record"):
            staged_rec = self.isolated(Path(entry["staged_record"]))
            expected_rec = (rec.parent / ".trash" / (token + ".record")
                            if entry.get("version") == 2 else self.trash_state / (token + ".record.json"))
            if staged_rec != expected_rec or Path(entry["orig_record"]) != rec or entry["keep"]:
                raise ValueError("Invalid staged record path")
        if entry.get("state") not in ("staging", "committed", "recovering"):
            raise ValueError("Invalid delete state")
        if entry.get("version") == 2:
            original = entry.get("original_manifest")
            record = entry.get("original_record")
            if (not isinstance(original, dict) or original.get("doc_id") != doc_id
                    or original.get("sha") != doc_id or original.get("generation") != gen
                    or original.get("deleted") or self.root / original.get("path", "") != full):
                raise ValueError("Original manifest identity mismatch")
            if record is not None and (not isinstance(record, dict) or record.get("sha") != doc_id):
                raise ValueError("Original record identity mismatch")
        return entry, full, staged, rec, staged_rec

    def _rollback_delete(self, jpath, full, staged, rec, staged_rec):
        # Never discard evidence when either rollback fails or a destination conflicts.
        for source, target in ((staged_rec, rec), (staged, full)):
            if source is not None and source.exists():
                if target.exists():
                    raise ValueError("Recovery destination already exists")
                target.parent.mkdir(parents=True, exist_ok=True)
                os.replace(source, target)
        if not full.is_file():
            raise ValueError("Neither original nor staged document exists")
        jpath.unlink()

    def _finish_recovery(self, jpath, entry, full, staged, rec, staged_rec):
        restored = entry["recovery_manifest"]
        original = entry["original_manifest"]
        if (restored != {**original, "generation": entry["generation"] + 1}
                or original.get("doc_id") != entry["doc_id"]
                or original.get("generation") != entry["generation"]
                or self.root / original.get("path", "") != full):
            raise ValueError("Recovery manifest identity mismatch")
        current = self.lookup(entry["doc_id"], deleted=True)
        if current != restored and (not current or not current.get("deleted")
                                    or current.get("generation") != entry["generation"]):
            raise ValueError("Document changed since deletion")
        if staged.exists():
            if full.exists():
                raise ValueError("Recovery destination already exists")
            if store.sha_of(staged) != entry["doc_id"]:
                raise ValueError("Staged document identity mismatch")
            os.replace(staged, full)
        if not full.is_file() or store.sha_of(full) != entry["doc_id"]:
            raise ValueError("Recovery document missing or changed")
        if current != restored:
            if not entry["keep"] and entry.get("original_record") is not None:
                atomic_json(rec, entry["original_record"])
            atomic_json(self.manifest(entry["doc_id"]), restored)
        if staged_rec is not None:
            staged_rec.unlink(missing_ok=True)
        jpath.unlink()
        return restored

    def recovery_report(self):
        """Read-only journal inventory. Committed deletes retain bytes until recovery.

        `entries` expose document/generation/state/recoverability, never full notes.
        `issues` include corrupt journals, conflicts, and incomplete staged material.
        No file is restored, removed, or rewritten by this method.
        """
        entries, issues = [], []
        with LOCK:
            for jpath in sorted(self.trash_state.glob("*.json")):
                if jpath.name.endswith(".record.json"):
                    continue  # Sidecar from the older A/B journal format.
                try:
                    entry, _full, staged, _rec, staged_rec = self._delete_entry(jpath)
                    current = self.lookup(entry["doc_id"], deleted=True)
                    committed = bool(current and current.get("deleted")
                                     and current.get("generation") == entry["generation"])
                    valid_file = staged.is_file() and store.sha_of(staged) == entry["doc_id"]
                    recoverable = valid_file and committed and bool(entry.get("original_manifest"))
                    row = {key: entry.get(key) for key in ("doc_id", "generation", "keep", "state")}
                    row.update(committed=committed, recoverable=recoverable,
                               journal=jpath.relative_to(self.root).as_posix())
                    entries.append(row)
                    if committed and (not staged.is_file() or (staged_rec is not None and not staged_rec.is_file())):
                        raise ValueError("Committed deletion has missing staged material")
                    if staged.exists() and not valid_file:
                        raise ValueError("Staged document identity mismatch")
                    if staged_rec is not None and staged_rec.exists():
                        record = _audit_json(staged_rec)
                        if record.get("sha") != entry["doc_id"] or (entry.get("version") == 2 and record != entry["original_record"]):
                            raise ValueError("Staged record identity/content mismatch")
                except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                    issues.append({"journal": jpath.relative_to(self.root).as_posix(), "error": str(exc)})
        return {"healthy": not issues, "entries": entries, "issues": issues}

    def reconcile_deletes(self):
        """Retry interrupted rollback/recovery; retain committed deletes for explicit undo.

        Returns the recovery report plus actions/errors. Errors leave journals intact
        for a later retry after a sharing violation, write failure, or restart.
        The manifest tombstone is the delete commit point, not the journal status.
        """
        actions, errors = [], []
        with LOCK:
            for jpath in sorted(self.trash_state.glob("*.json")):
                if jpath.name.endswith(".record.json"):
                    continue
                try:
                    entry, full, staged, rec, staged_rec = self._delete_entry(jpath)
                    current = self.lookup(entry["doc_id"], deleted=True)
                    if entry["state"] == "recovering":
                        self._finish_recovery(jpath, entry, full, staged, rec, staged_rec)
                        action = "recovered"
                    elif current and current.get("deleted") and current.get("generation") == entry["generation"]:
                        action = "retained"
                    elif entry["state"] == "committed":
                        action = "superseded"  # Never restore over a newer publication.
                    else:
                        if not current or current.get("generation") != entry["generation"]:
                            raise ValueError("Cannot rollback against a missing or different generation")
                        self._rollback_delete(jpath, full, staged, rec, staged_rec)
                        action = "rolled_back"
                    actions.append({"doc_id": entry["doc_id"], "generation": entry["generation"], "action": action})
                except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                    errors.append({"journal": jpath.name, "error": str(exc)})
        report = self.recovery_report()
        return {**report, "healthy": report["healthy"] and not errors, "actions": actions, "errors": errors}

    def recover_delete(self, doc_id, generation):
        """Explicit undo for a retained deletion, preserving complete records.

        Recovery advances generation to reject stale background writes. It never
        overwrites a newer publication. Interrupted recovery is restart-retryable.
        No server route is installed here; callers choose when to expose undo.
        """
        self.manifest(doc_id)
        if type(generation) is not int or generation < 1:
            raise ValueError("Invalid generation")
        with LOCK:
            jpath = self.trash_state / f"{doc_id}-{generation}.json"
            entry, full, staged, rec, staged_rec = self._delete_entry(jpath)
            if entry["state"] != "recovering":
                current = self.lookup(doc_id, deleted=True)
                if not current or not current.get("deleted") or current.get("generation") != generation:
                    raise ValueError("Document changed since deletion")
                if not entry.get("original_manifest") or not staged.is_file() or full.exists():
                    raise ValueError("Recovery unavailable or destination occupied")
                entry = {**entry, "state": "recovering", "recovery_manifest": {
                    **entry["original_manifest"], "generation": generation + 1}}
                atomic_json(jpath, entry)
            return self._finish_recovery(jpath, entry, full, staged, rec, staged_rec)

    def _access(self):
        path = self.isolated(self.state / "access.json")
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(value, dict):
                raise ValueError("Invalid access map")
            return {key: stamp for key, stamp in value.items()
                    if SHA.fullmatch(key) and type(stamp) in (int, float) and math.isfinite(stamp)}
        except FileNotFoundError:
            return {}

    def purge_delete(self, doc_id, generation):
        """Explicitly discard a committed delete's undo material (no secure erase).

        Never touches the active document/record, including newer publications.
        Retry after cleanup errors; the journal remains until all staged bytes go.
        keep=False removes the live record at delete time, but complete record
        snapshots remain in the journal until this method succeeds.
        """
        self.manifest(doc_id)
        if type(generation) is not int or generation < 1:
            raise ValueError("Invalid generation")
        with LOCK:
            jpath = self.trash_state / f"{doc_id}-{generation}.json"
            entry, _full, staged, _rec, staged_rec = self._delete_entry(jpath)
            current = self.lookup(doc_id, deleted=True)
            if (entry["state"] == "recovering" or not current
                    or current.get("generation", 0) < generation
                    or (current.get("generation") == generation and not current.get("deleted"))):
                raise ValueError("Only committed deletions can be purged")
            staged.unlink(missing_ok=True)
            if staged_rec is not None:
                staged_rec.unlink(missing_ok=True)
            jpath.unlink()
            return {"doc_id": doc_id, "generation": generation, "purged": True}

    def touch_access(self, doc_id):
        """Call only after successful explicit open; publication timestamps stay intact."""
        with LOCK:
            self.resolve(doc_id)  # Must be live, owned, and backed by a real file.
            access = self._access()
            access[doc_id] = time.time()
            atomic_json(self.isolated(self.state / "access.json"), access)
            return access[doc_id]

    def documents(self):
        self.reconcile_deletes()
        access = self._access()
        return sorted(
            ({**entry, "last_accessed": access.get(path.stem, entry["updated"])}
             for path in (self.state / "documents").glob("*.json")
             if SHA.fullmatch(path.stem) and (entry := self.lookup(path.stem))),
            key=lambda item: (item["last_accessed"], item["updated"]), reverse=True,
        )

    def resolve(self, doc_id=None, path=None):
        if doc_id is None:
            if not isinstance(path, str):
                raise ValueError("缺少文档 ID 或路径")
            absolute = (self.root / path).resolve()
            if not absolute.is_relative_to(self.files.resolve()):
                raise ValueError("文档不属于当前工作区")
            doc_id = absolute.relative_to(self.files.resolve()).parts[0]
        item = self.lookup(doc_id)
        if not item:
            raise ValueError("文档不属于当前工作区")
        full = (self.root / item["path"]).resolve()
        if (not full.is_relative_to(self.files.resolve()) or not full.is_file()
                or (path is not None and (self.root / path).resolve() != full)):
            raise ValueError("文档路径无效")
        return item, full

    def publish(self, name, source, legacy_record=None, expected_sha=None):
        if self.workspace == "code":
            raise ValueError("代码区不接收 PDF")
        self.files.mkdir(parents=True, exist_ok=True)
        staged = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.files, delete=False) as handle:
                staged = Path(handle.name)
                shutil.copyfileobj(source, handle)
                handle.flush()
                os.fsync(handle.fileno())
            sha = store.sha_of(staged)
            if expected_sha is not None and expected_sha != sha:
                raise ValueError("旧文件已变更，请重新导入")
            with LOCK:
                previous = self.lookup(sha, deleted=True)
                if previous and not previous.get("deleted"):
                    return {**previous, "already_exists": True}
                generation = previous["generation"] + 1 if previous else 1
                name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .") or "upload.pdf"
                if len(name) > 150:
                    name = name[:146] + ".pdf"
                destination = self.files / sha / str(generation) / name
                self.isolated(destination).parent.mkdir(parents=True, exist_ok=True)
                kb = round(staged.stat().st_size / 1024)
                path = destination.relative_to(self.root).as_posix()
                item = dict(doc_id=sha, sha=sha, generation=generation, name=name,
                            path=path, kb=kb, updated=time.time())
                os.replace(staged, destination)
                record_path = self.record(sha)
                if legacy_record is not None and not record_path.exists():
                    atomic_json(record_path, {**legacy_record, "path": path,
                                              "file": name, "sha": sha})
                if record_path.exists():
                    record = json.loads(record_path.read_text(encoding="utf-8"))
                    atomic_json(record_path, {**record, "path": path, "file": name})
                atomic_json(self.manifest(sha), item)
                return {**item, "already_exists": False}
        finally:
            if staged is not None:
                staged.unlink(missing_ok=True)

    def delete(self, item, full, keep):
        """Stage a deletion using same-volume renames and a durable intent journal.

        Both keep choices retain undo material; keep=False hides the live record,
        keep=True leaves it in place. No automatic destructive trash purge occurs.
        Returns doc_id/generation/recoverable and optional journal write warning.
        Legacy deletion remains the parent server's responsibility.
        """
        if type(keep) is not bool:
            raise ValueError("Invalid keep option")
        with LOCK:
            self.reconcile_deletes()
            doc_id, gen = item["doc_id"], item["generation"]
            current, actual = self.resolve(doc_id)
            if current["generation"] != gen or Path(full) != actual:
                raise ValueError("Document changed or path does not belong to document")
            token = f"{doc_id}-{gen}"
            jpath = self.trash_state / f"{token}.json"
            if jpath.exists():
                raise ValueError("Previous deletion requires recovery")
            # Place staged bytes alongside their source, even if store/data are
            # mounted on different volumes. os.replace never falls back to copy.
            staged = self.isolated(actual.parent / ".delete-trash" / f"{token}.pdf")
            rec = self.record(doc_id)
            record = json.loads(rec.read_text(encoding="utf-8")) if rec.exists() else None
            if record is not None and (not isinstance(record, dict) or record.get("sha") != doc_id):
                raise ValueError("Record identity mismatch")
            staged_rec = self.isolated(rec.parent / ".trash" / f"{token}.record") if rec.exists() and not keep else None
            staged.parent.mkdir(parents=True, exist_ok=True)
            if staged_rec is not None:
                staged_rec.parent.mkdir(parents=True, exist_ok=True)
            if staged.exists() or (staged_rec is not None and staged_rec.exists()):
                raise ValueError("Staged deletion already exists")
            journal = dict(version=2, doc_id=doc_id, generation=gen, keep=keep,
                           state="staging", orig_file=str(actual), staged_file=str(staged),
                           orig_record=str(rec) if staged_rec else "",
                           staged_record=str(staged_rec) if staged_rec else "",
                           original_manifest=current, original_record=record, ts=time.time())
            atomic_json(jpath, journal)
            try:
                os.replace(actual, staged)
                if staged_rec is not None:
                    os.replace(rec, staged_rec)
                # Sole commit point. Never roll back physical files after this succeeds.
                atomic_json(self.manifest(doc_id), {**current, "deleted": True})
            except Exception:
                try:
                    self._rollback_delete(jpath, actual, staged, rec, staged_rec)
                except (OSError, ValueError):
                    pass  # Keep journal and staged material for restart recovery.
                raise
            result = dict(doc_id=doc_id, generation=gen, recoverable=True, keep_records=keep)
            try:
                atomic_json(jpath, {**journal, "state": "committed"})
            except OSError as exc:
                result["warning"] = str(exc)  # Tombstone already committed; intent remains durable.
            return result


def _legacy_entry(root, jpath):
    entry = _audit_json(jpath)
    sha = entry["sha"]
    token = jpath.stem
    if (not isinstance(sha, str) or not SHA.fullmatch(sha)
            or not re.fullmatch(re.escape(sha) + r"(?:-[a-f0-9]{32})?", token)):
        raise ValueError("Legacy journal identity mismatch")
    if type(entry.get("keep")) is not bool or entry.get("state") not in ("staging", "committed", "recovering"):
        raise ValueError("Invalid legacy journal state")
    full = WorkspaceContext.isolated(Path(entry["orig_file"]))
    if full.parent not in (root / "papers", root / "papers/imported") or full.suffix.lower() != ".pdf":
        raise ValueError("Legacy document outside allowed library")
    staged = WorkspaceContext.isolated(Path(entry["staged_file"]))
    if staged != full.parent / ".delete-trash" / (token + ".pdf"):
        raise ValueError("Invalid legacy staged path")
    rec = WorkspaceContext.isolated(root / "store" / (sha[:12] + ".json"))
    original = entry.get("original_record")
    if original is not None and (not isinstance(original, dict) or original.get("sha") != sha):
        raise ValueError("Legacy journal record identity mismatch")
    return entry, full, staged, rec


def _legacy_rollback(root, jpath, entry, full, staged, rec):
    sha = entry["sha"]
    # Restore the process marker even when a sharing violation blocks disk rollback.
    if entry.get("previous_removed"):
        store._REMOVED_RECORDS.add(sha)
    else:
        store._REMOVED_RECORDS.discard(sha)
    candidate = staged if staged.exists() else full
    if not candidate.is_file() or store.sha_of(candidate) != sha:
        raise ValueError("Legacy recovery content identity mismatch")
    if staged.exists() and full.exists():
        raise ValueError("Legacy recovery destination already exists")
    if not entry["keep"] and entry.get("original_record") is not None:
        if entry["state"] == "recovering" and rec.exists() and _audit_json(rec) != entry["original_record"]:
            raise ValueError("Legacy record changed since deletion")
        atomic_json(rec, entry["original_record"])
    # Share the non-overwriting, retryable rename/journal completion helper.
    WorkspaceContext._rollback_delete(None, jpath, full, staged, rec, None)


def legacy_recovery_report(root):
    """Read-only legacy journal inventory; same report shape as recovery_report()."""
    root = Path(root).resolve()
    entries, issues = [], []
    with LOCK:
        directory = WorkspaceContext.isolated(root / "store/.legacy_delete_journal")
        for jpath in sorted(directory.glob("*.json")):
            try:
                entry, _full, staged, _rec = _legacy_entry(root, jpath)
                entries.append(dict(sha=entry["sha"], deletion_id=jpath.stem, keep=entry["keep"], state=entry["state"],
                                    recoverable=staged.is_file(), journal=jpath.relative_to(root).as_posix()))
                if entry["state"] == "committed" and not staged.is_file():
                    raise ValueError("Legacy staged file missing")
                if staged.is_file() and store.sha_of(staged) != entry["sha"]:
                    raise ValueError("Legacy staged file identity mismatch")
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                issues.append(dict(journal=jpath.relative_to(root).as_posix(), error=str(exc)))
    return dict(healthy=not issues, entries=entries, issues=issues)


def legacy_reconcile_deletes(root):
    """Call before legacy access at startup; retry failed rollbacks and explicit undo.

    Committed deletion bytes remain recoverable. Reinstates in-process write blocks
    for keep=False. No dependency on global STORE_DIR or ACTIVE during recovery.
    """
    root = Path(root).resolve()
    actions, errors = [], []
    with LOCK:
        directory = WorkspaceContext.isolated(root / "store/.legacy_delete_journal")
        for jpath in sorted(directory.glob("*.json")):
            try:
                entry, full, staged, rec = _legacy_entry(root, jpath)
                if entry["state"] != "committed":
                    _legacy_rollback(root, jpath, entry, full, staged, rec)
                    action = "rolled_back"
                else:
                    if not entry["keep"]:
                        store._REMOVED_RECORDS.add(entry["sha"])
                    action = "retained"
                actions.append(dict(sha=entry["sha"], action=action))
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                errors.append(dict(journal=jpath.name, error=str(exc)))
        report = legacy_recovery_report(root)
        return {**report, "healthy": report["healthy"] and not errors, "actions": actions, "errors": errors}


def _legacy_journal(root, sha, deletion_id):
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError("Invalid legacy SHA")
    directory = WorkspaceContext.isolated(root / "store/.legacy_delete_journal")
    if deletion_id is not None:
        if not isinstance(deletion_id, str) or not re.fullmatch(re.escape(sha) + r"(?:-[a-f0-9]{32})?", deletion_id):
            raise ValueError("Invalid legacy deletion ID")
        return WorkspaceContext.isolated(directory / (deletion_id + ".json"))
    matches = sorted(path for path in directory.glob(sha + "*.json")
                     if re.fullmatch(re.escape(sha) + r"(?:-[a-f0-9]{32})?", path.stem))
    if len(matches) != 1:
        raise ValueError("Specify deletion_id from legacy_recovery_report when zero or multiple deletions match")
    return WorkspaceContext.isolated(matches[0])


def legacy_recover_delete(root, sha, deletion_id=None):
    """Explicit legacy undo; choose deletion_id from report if SHA has several copies.

    Never overwrites an existing file at the old path or a changed active record.
    """
    root = Path(root).resolve()
    with LOCK:
        jpath = _legacy_journal(root, sha, deletion_id)
        entry, full, staged, rec = _legacy_entry(root, jpath)
        if entry["state"] != "recovering":
            if entry["state"] != "committed" or full.exists():
                raise ValueError("Legacy recovery unavailable or destination occupied")
            entry = {**entry, "state": "recovering"}
            atomic_json(jpath, entry)
        _legacy_rollback(root, jpath, entry, full, staged, rec)
        return {"ok": True, "keep_records": entry["keep"]}


def legacy_delete(root, full, sha, keep):
    """Transaction for the parent's legacy delete_paper implementation.

    Signature: legacy_delete(root, full, sha, keep) -> {ok, keep_records}.
    Requires ACTIVE=None and store.store_path(sha) owned by root/store. Stages
    the PDF alongside its source; journals the complete reading record before
    invoking store.delete(sha, block_updates=True). Failed record/commit writes
    restore the original record, PDF, and previous _REMOVED_RECORDS membership.
    If rollback itself fails, durable intent is retained for startup reconciliation.
    """
    root = Path(root).resolve()
    if ACTIVE.get() is not None or type(keep) is not bool or not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError("Invalid legacy delete context/options")
    full = WorkspaceContext.isolated(Path(full))
    if (full.parent not in (root / "papers", root / "papers/imported")
            or full.suffix.lower() != ".pdf" or not full.is_file()):
        raise ValueError("Legacy path outside allowed library")
    rec = WorkspaceContext.isolated(root / "store" / (sha[:12] + ".json"))
    if Path(store.store_path(sha)).absolute() != rec:
        raise ValueError("Legacy record belongs to another store")
    with LOCK:
        legacy_reconcile_deletes(root)
        if store.sha_of(full) != sha:
            raise ValueError("Legacy document identity mismatch")
        for previous in (root / "store/.legacy_delete_journal").glob("*.json"):
            prior, prior_full, _prior_staged, _prior_rec = _legacy_entry(root, previous)
            if prior_full == full and prior["state"] != "committed":
                raise ValueError("Legacy deletion already pending")
        token = sha + "-" + uuid4().hex
        jpath = WorkspaceContext.isolated(root / "store/.legacy_delete_journal" / (token + ".json"))
        staged = WorkspaceContext.isolated(full.parent / ".delete-trash" / (token + ".pdf"))
        original = _audit_json(rec) if rec.exists() else None
        if original is not None and original.get("sha") != sha:
            raise ValueError("Legacy record identity mismatch")
        entry = dict(sha=sha, keep=keep, state="staging", orig_file=str(full),
                     staged_file=str(staged), original_record=original,
                     previous_removed=sha in store._REMOVED_RECORDS, ts=time.time())
        staged.parent.mkdir(parents=True, exist_ok=True)
        atomic_json(jpath, entry)
        try:
            os.replace(full, staged)
            if not keep:
                store.delete(sha, block_updates=True)
            atomic_json(jpath, {**entry, "state": "committed"})
        except Exception:
            try:
                _legacy_rollback(root, jpath, entry, full, staged, rec)
            except (OSError, ValueError):
                pass
            raise
        return {"ok": True, "keep_records": keep}


def legacy_purge_delete(root, sha, deletion_id=None):
    """Discard a committed legacy deletion's staged PDF and full record journal.

    No secure erase claim; keep=False is logical removal until explicit purge.
    Does not unlink or rewrite a replacement document or active record.
    """
    root = Path(root).resolve()
    with LOCK:
        jpath = _legacy_journal(root, sha, deletion_id)
        entry, _full, staged, _rec = _legacy_entry(root, jpath)
        if entry["state"] != "committed":
            raise ValueError("Only committed legacy deletions can be purged")
        staged.unlink(missing_ok=True)
        jpath.unlink()
        return {"sha": sha, "purged": True}


def legacy_path(root, path):
    if not isinstance(path, str) or not path.startswith("papers/"):
        raise ValueError("无效旧库路径")
    full = (root / path).resolve()
    base = (root / "papers").resolve()
    if (not base.is_relative_to(root.resolve()) or not full.is_relative_to(base)
            or full.suffix.lower() != ".pdf" or not full.is_file()):
        raise ValueError("找不到旧库 PDF")
    return full


def legacy_item(root, path):
    full = legacy_path(root, path)
    sha = store.sha_of(full)
    try:
        record = json.loads((root / "store" / (sha[:12] + ".json")).read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        record = None
    if not isinstance(record, dict) or record.get("sha") != sha:
        record = None
    data = record or {}
    item = dict(legacy_path=path, name=full.name, kb=round(full.stat().st_size / 1024),
                sha=sha, has_record=record is not None, pages=(data.get("parse") or {}).get("pages"),
                notes=len(data.get("notes") or []), asks=len(data.get("asks") or []),
                annots=len(data.get("annots") or []),
                suggested_workspace="books" if (data.get("parse") or {}).get("ocr_book")
                or full.name.lower().startswith("craig-") else "literature",
                imported_in=[ws for ws in WORKSPACES[:2] if WorkspaceContext(ws, root).lookup(sha)])
    return item, full, record


def legacy_library(root):
    items = []
    for full in sorted((root / "papers").rglob("*")):
        if full.suffix.lower() != ".pdf":
            continue
        try:
            items.append(legacy_item(root, full.relative_to(root).as_posix())[0])
        except (ValueError, OSError):
            continue
    return items


def _audit_json(path):
    value = json.loads(WorkspaceContext.isolated(path).read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def backup_audit(root):
    """Read-only completeness/identity diagnostics; never runs recovery or hides errors.

    healthy means all enumerated local assets and external identities checked cleanly,
    not that a backup archive exists. missing_items also includes identity mismatches;
    diagnostic_errors makes incomplete scans unhealthy. recovery inventories staged
    bytes which must be backed up with store/, data/workspaces/, and papers/.
    Linked files are checked through CourseTrack's authorization/handle identity
    rules; uploads use their full content digest, not the linked-file fingerprint.
    """
    root = Path(root).resolve()
    missing, external, errors = [], [], []
    counts = dict(literature=0, books=0, course_uploads=0, course_linked=0, legacy=0)
    recovery = {}

    def error(path, exc):
        errors.append({"path": str(path.relative_to(root)), "error": str(exc)})

    def check_file(full, base, digest, row, size=None):
        try:
            WorkspaceContext.isolated(full)
            if not full.is_relative_to(base):
                raise ValueError("Asset path outside owned directory")
            if not full.is_file():
                missing.append({**row, "reason": "missing_file"})
            elif ((size is not None and full.stat().st_size != size)
                  or store.sha_of(full) != digest):
                missing.append({**row, "reason": "identity_mismatch"})
        except (OSError, ValueError) as exc:
            missing.append({**row, "reason": "unreadable_or_invalid_path", "error": str(exc)})

    with LOCK:
        for name in ("literature", "books"):
            ctx = WorkspaceContext(name, root)
            recovery[name] = ctx.recovery_report()
            for path in sorted((ctx.state / "documents").glob("*.json")):
                try:
                    item = _audit_json(path)
                    doc_id = path.stem
                    if (not SHA.fullmatch(doc_id) or item.get("doc_id") != doc_id
                            or item.get("sha") != doc_id or type(item.get("generation")) is not int
                            or item["generation"] < 1 or "updated" not in item):
                        raise ValueError("Document manifest identity/schema mismatch")
                    rec = ctx.record(doc_id)
                    if rec.exists() and _audit_json(rec).get("sha") != doc_id:
                        raise ValueError("Document record identity mismatch")
                    if item.get("deleted"):
                        continue
                    counts[name] += 1
                    full = root / item["path"]
                    check_file(full, ctx.files / doc_id, doc_id,
                               dict(kind="workspace_document", workspace=name, doc_id=doc_id,
                                    name=item.get("name", ""), expected_path=item["path"], has_record=rec.is_file()))
                except (OSError, ValueError, KeyError, TypeError) as exc:
                    error(path, exc)
        recovery["legacy"] = legacy_recovery_report(root)
        for full in sorted((root / "papers").rglob("*")):
            if full.suffix.lower() != ".pdf" or ".delete-trash" in full.parts:
                continue
            try:
                WorkspaceContext.isolated(full)
                sha = store.sha_of(full)
                counts["legacy"] += 1
                rec = root / "store" / (sha[:12] + ".json")
                if rec.exists() and _audit_json(rec).get("sha") != sha:
                    raise ValueError("Legacy record identity mismatch")
            except (OSError, ValueError) as exc:
                error(full, exc)
        tracks = root / "store/workspaces/code/tracks"
        try:
            if tracks.exists():
                import course_tracks
                ctx = WorkspaceContext("code", root)
                for tdir in sorted(tracks.iterdir()):
                    if not tdir.is_dir():
                        continue
                    try:
                        meta = _audit_json(tdir / "track.json")
                        if meta.get("track_id") != tdir.name:
                            raise ValueError("Track identity mismatch")
                        track = course_tracks.CourseTrack(ctx, tdir.name)
                        apath = tdir / "assets.json"
                        assets = _audit_json(apath) if apath.exists() else {}
                    except (OSError, ValueError, KeyError, TypeError) as exc:
                        error(tdir, exc)
                        continue
                    for aid, asset in sorted(assets.items()):
                        try:
                            if (not re.fullmatch(r"[a-f0-9]{32}", aid) or not isinstance(asset, dict)
                                    or asset.get("asset_id") != aid):
                                raise ValueError("Asset identity/schema mismatch")
                            stype, kind = asset["source_type"], asset["kind"]
                            if kind not in ("pdf", "video", "transcript") or stype not in ("linked", "upload", "snapshot", "youtube"):
                                raise ValueError("Unsupported asset source/kind")
                            if stype == "youtube" and kind == "video":
                                continue  # Remote reference; there is no local video blob.
                            if stype == "linked":
                                counts["course_linked"] += 1
                                try:
                                    with track.resolve_track_asset(aid, kind):
                                        pass
                                except course_tracks.CourseError as exc:
                                    external.append(dict(track_id=track.track_id, asset_id=aid, kind=kind,
                                                         display_name=asset.get("display_name", ""), code=exc.code, error=str(exc)))
                            else:
                                counts["course_uploads"] += 1
                                digest, size = asset["asset_version"], asset["size_bytes"]
                                if not isinstance(digest, str) or not SHA.fullmatch(digest) or type(size) is not int or size < 0:
                                    raise ValueError("Missing upload content identity")
                                blob = track.blob_path(aid)
                                check_file(blob, track.uploads, digest,
                                           dict(kind="course_upload", workspace="code", track_id=track.track_id,
                                                asset_id=aid, asset_kind=kind, name=asset.get("display_name", ""),
                                                expected_path=blob.relative_to(root).as_posix()), size)
                        except Exception as exc:
                            # Unexpected provider/scan exceptions are diagnostics, never success.
                            error(tdir / "assets.json", exc)
        except Exception as exc:
            error(tracks, exc)
    return dict(
        healthy=not missing and not external and not errors and all(r["healthy"] for r in recovery.values()),
        required_paths=[
            dict(path="store/", contains="Records, course progress, settings/credentials, access maps and recovery journals", present=(root / "store").is_dir()),
            dict(path="data/workspaces/", contains="Document originals, course uploads/snapshots and staged deletions", present=(root / "data/workspaces").is_dir()),
            dict(path="papers/", contains="Legacy PDFs and same-volume staged deletions", present=(root / "papers").is_dir())],
        separate_items=["External authorized course files: back up separately and reauthorize/verify identities after restore",
                        "Browser localStorage drafts and reading position", ".env and private private-courses/tutor/ if used"],
        checked_counts=counts, missing_items=missing, external_issues=external,
        diagnostic_errors=errors, recovery=recovery)
