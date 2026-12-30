"""Record corruption must stop opens and writes without changing original bytes."""
import io
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import server
import store
import workspace_store as ws


class StoreRecordSafetyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.sha = "a" * 64
        token = ws.ACTIVE.set(None)
        self.addCleanup(ws.ACTIVE.reset, token)
        replacement = patch.object(store, "STORE_DIR", str(self.root))
        replacement.start()
        self.addCleanup(replacement.stop)

    def record(self):
        return Path(store.store_path(self.sha))

    def assert_blocked(self, raw, *, unreadable=False):
        path = self.record()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        def check():
            for operation in (lambda: store.load(self.sha),
                              lambda: store.merge(self.sha, {"notes": []}),
                              lambda: store.save(self.sha, {"parse": {}}),
                              lambda: server._open_locked(self.sha, "unused.pdf", "unused.pdf")):
                with self.assertRaises(store.StoreRecordError):
                    operation()
        if unreadable:
            with patch("store.open", side_effect=PermissionError("locked")):
                check()
        else:
            check()
        self.assertEqual(path.read_bytes(), raw)
        self.assertEqual(list(path.parent.glob("*.tmp")), [])

    def test_invalid_records_preserve_bytes_for_all_write_and_open_paths(self):
        for raw in (b'{broken', b'[]', b'null', b'\xff',
                    json.dumps({"sha": "b" * 64, "notes": ["keep"]}).encode()):
            with self.subTest(raw=raw):
                self.assert_blocked(raw)

    def test_read_failure_preserves_bytes(self):
        self.assert_blocked(json.dumps({"sha": self.sha, "notes": ["keep"]}).encode(), unreadable=True)

    def test_workspace_save_has_same_guard_and_missing_file_can_be_created(self):
        context = ws.WorkspaceContext("books", self.root)
        token = ws.ACTIVE.set(context)
        self.addCleanup(ws.ACTIVE.reset, token)
        manifest = context.manifest(self.sha)
        ws.atomic_json(manifest, {"sha": self.sha, "generation": 1, "updated": 1})
        self.assertIsNone(store.load(self.sha))
        store.merge(self.sha, {"book_progress": {"page": 3}})
        self.assertEqual(store.load(self.sha)["book_progress"]["page"], 3)
        self.assert_blocked(b'{broken')
        self.assert_blocked(json.dumps({"sha": self.sha}).encode(), unreadable=True)

    def test_legacy_missing_record_can_be_created(self):
        self.assertIsNone(store.load(self.sha))
        store.merge(self.sha, {"file": "new.pdf"})
        self.assertEqual(store.load(self.sha)["file"], "new.pdf")

    def test_non_file_is_not_missing(self):
        self.record().mkdir()
        with self.assertRaises(store.StoreRecordError):
            store.save(self.sha, {})
        self.assertTrue(self.record().is_dir())

    def test_lists_mark_or_skip_damaged_record(self):
        self.record().write_bytes(b'[]')
        row = server.document_row({"sha": self.sha, "updated": 1})
        self.assertIn("record_error", row)
        self.assertIsNone(row["cached"])
        good = "b" * 64
        store.save(good, {"file": "good.pdf"})
        self.assertEqual([r["sha"] for r in store.library()], [good])
        self.assertEqual(self.record().read_bytes(), b'[]')

    def test_concurrent_merges_are_atomic_in_legacy_and_workspace(self):
        for workspace in (None, "books"):
            with self.subTest(workspace=workspace):
                context = ws.WorkspaceContext(workspace, self.root) if workspace else None
                token = ws.ACTIVE.set(context)
                try:
                    if context:
                        ws.atomic_json(context.manifest(self.sha), {"sha": self.sha, "generation": 1, "updated": 1})
                    store.save(self.sha, {"notes": []})
                    first_read, release, second_attempt, second_read = (threading.Event() for _ in range(4))
                    actual_lock, actual_load = ws.LOCK, store.load
                    errors = []

                    class ObservedLock:
                        def __enter__(self):
                            if threading.current_thread().name == "merge-second":
                                second_attempt.set()
                            actual_lock.acquire()

                        def __exit__(self, *exc):
                            actual_lock.release()

                    def load(sha):
                        data = actual_load(sha)
                        name = threading.current_thread().name
                        if name == "merge-first" and not first_read.is_set():
                            first_read.set()
                            if not release.wait(3):
                                raise AssertionError("merge test did not release first reader")
                        if name == "merge-second":
                            second_read.set()
                        return data

                    def merge(nid):
                        active = ws.ACTIVE.set(context)
                        try:
                            store.merge(self.sha, {"note": {"id": nid, "text": nid}})
                        except Exception as exc:
                            errors.append(exc)
                        finally:
                            ws.ACTIVE.reset(active)

                    with patch.object(ws, "LOCK", ObservedLock()), patch.object(store, "load", side_effect=load):
                        first = threading.Thread(target=merge, args=("first",), name="merge-first")
                        second = threading.Thread(target=merge, args=("second",), name="merge-second")
                        first.start()
                        try:
                            self.assertTrue(first_read.wait(2))
                            second.start()
                            self.assertTrue(second_attempt.wait(2))
                            self.assertFalse(second_read.is_set(), "second read passed first merge's lock")
                        finally:
                            release.set()
                            first.join(4)
                            if second.ident is not None:
                                second.join(4)
                        self.assertFalse(first.is_alive() or second.is_alive())
                    self.assertEqual(errors, [])
                    self.assertEqual({n["id"] for n in store.load(self.sha)["notes"]}, {"first", "second"})
                finally:
                    ws.ACTIVE.reset(token)

    def test_post_returns_clear_error_without_reparse_or_config_access(self):
        self.record().write_bytes(b'{broken')
        handler = object.__new__(server.Handler)
        handler.path = "/api/open"
        handler.headers = {"Content-Length": "2"}
        handler.rfile = io.BytesIO(b"{}")
        replies = []
        handler.send_json = lambda value, code=200: replies.append((value, code))
        with patch.object(server.Handler, "context", return_value=None), \
             patch.object(server.llm, "snapshot", return_value={}), \
             patch.object(server, "document", return_value=(self.sha, "unused.pdf", "unused.pdf")), \
             patch.object(server, "parse_cached", side_effect=AssertionError("must not parse")):
            handler.do_POST()
        self.assertEqual(replies[0][1], 409)
        self.assertEqual(replies[0][0]["code"], "store_record_error")
        self.assertIn("保护原笔记", replies[0][0]["error"])
        self.assertEqual(self.record().read_bytes(), b'{broken')


class TaskLocationAndIndexTests(unittest.TestCase):
    def test_document_task_links_select_document_and_keep_workspace(self):
        for workspace in ("books", "literature"):
            row = server.task_links({"workspace": workspace, "doc_id": "a" * 64, "task_id": "t"})
            link = urlsplit(row["href"])
            self.assertEqual(link.path, "/" + workspace)
            self.assertEqual(parse_qs(link.query), {"doc": ["a" * 64]})
            self.assertEqual(parse_qs(urlsplit(row["cancel_url"]).query), {"workspace": [workspace]})
        row = server.task_links({"workspace": "code", "doc_id": "ml", "task_id": "t"})
        self.assertEqual(parse_qs(urlsplit(row["href"]).query), {"track": ["ml"]})

    def test_active_index_tracks_submit_status_and_removal_without_history_scan(self):
        with tempfile.TemporaryDirectory() as temp:
            context = ws.WorkspaceContext("code", Path(temp).resolve())
            base = context.state / "tracks/ml/lectures/lecture1"
            base.mkdir(parents=True)
            manifest = base / "manifest.json"
            track = SimpleNamespace(lecture=lambda lec: base)
            manager = SimpleNamespace(jobs={})
            with patch.dict(server._COURSE_INGEST, {context.state: manager}, clear=True), \
                 patch.object(Path, "glob", side_effect=AssertionError("must not scan history")):
                self.assertEqual(server.ingest_task_summaries(context, active_only=True), [])
                manager.jobs[("ml", "lecture1")] = SimpleNamespace(track=track, lecture="lecture1")
                for status in ("queued", "running", "cancelling"):
                    ws.atomic_json(manifest, {"status": status})
                    rows = server.ingest_task_summaries(context, active_only=True)
                    self.assertEqual([(r["track_id"], r["lec_id"], r["status"]) for r in rows],
                                     [("ml", "lecture1", status)])
                ws.atomic_json(manifest, {"status": "failed"})
                self.assertEqual(server.ingest_task_summaries(context, active_only=True), [])
                manager.jobs.clear()
                self.assertEqual(server.ingest_task_summaries(context, active_only=True), [])
            self.assertEqual(server.ingest_task_summaries(context)[0]["status"], "failed")

    def test_failed_worker_exit_immediately_disappears_from_active_poll(self):
        with tempfile.TemporaryDirectory() as temp:
            context = ws.WorkspaceContext("code", Path(temp).resolve())
            base = context.state / "tracks/ml/lectures/lecture1"
            base.mkdir(parents=True)
            manager = SimpleNamespace(jobs={("ml", "lecture1"): SimpleNamespace(
                track=SimpleNamespace(lecture=lambda lec: base), lecture="lecture1")})
            with patch.dict(server._COURSE_INGEST, {context.state: manager}, clear=True):
                ws.atomic_json(base / "manifest.json", {"status": "running"})
                self.assertEqual(len(server.ingest_task_summaries(context, active_only=True)), 1)
                with ws.LOCK:
                    ws.atomic_json(base / "manifest.json", {"status": "failed"})
                    manager.jobs.clear()
                with patch.object(Path, "glob", side_effect=AssertionError("must not scan history")):
                    self.assertEqual(server.ingest_task_summaries(context, active_only=True), [])

    def test_active_poll_without_manager_does_not_start_recovery(self):
        with tempfile.TemporaryDirectory() as temp:
            context = ws.WorkspaceContext("code", Path(temp).resolve())
            with patch.dict(server._COURSE_INGEST, {}, clear=True), \
                 patch.object(Path, "glob", side_effect=AssertionError("must not scan")), \
                 patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not recover")):
                self.assertEqual(server.ingest_task_summaries(context, active_only=True), [])


if __name__ == "__main__":
    unittest.main()
