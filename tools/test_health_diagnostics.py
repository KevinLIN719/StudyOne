"""Health diagnostics use only temporary metadata and expose no raw private values."""
import builtins
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import course_ingest
import health_diagnostics as health
import server
import workspace_store as ws
import workspace_tasks


SECRET = "C:/Users/Alice/private Bearer private-token"


class HealthDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.sha = "a" * 64

    def context(self, workspace):
        return ws.WorkspaceContext(workspace, self.root)

    def record(self, workspace, sha=None, raw=None):
        sha = sha or self.sha
        context = self.context(workspace)
        ws.atomic_json(context.manifest(sha), {"doc_id": sha, "sha": sha, "name": SECRET, "updated": 1})
        path = context.record(sha)
        ws.atomic_json(path, {"sha": sha, "notes": []})
        if raw is not None:
            path.write_bytes(raw)
        return path

    def lecture(self, lid, *, track="track-a", status="failed"):
        path = self.context("code").state / "tracks" / track / "lectures" / lid / "manifest.json"
        ws.atomic_json(path, {"track_id": track, "lec_id": lid, "status": status, "error": SECRET, "inputs": {"mode": "slides_only", "token": SECRET}, "checkpoint_key": "current"})
        return path

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() if p.is_file() else None
                for p in self.root.rglob("*")}

    def aggregate(self, rows=(), issues=0):
        with patch.object(ws.WorkspaceContext, "reconcile_deletes", side_effect=AssertionError("must not recover")), \
             patch.object(ws.WorkspaceContext, "documents", side_effect=AssertionError("must not enumerate with recovery")), \
             patch.object(ws, "atomic_json", side_effect=AssertionError("must not write")), \
             patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not start manager")), \
             patch.object(course_ingest, "CourseIngestManager", side_effect=AssertionError("must not recover course")), \
             patch.object(workspace_tasks, "TaskPool", side_effect=AssertionError("must use supplied task snapshot")), \
             patch.object(server.llm, "chat", side_effect=AssertionError("must not call model")):
            return health.aggregate(self.root, rows, issues)

    def test_empty_health_creates_no_files_or_directories(self):
        result = self.aggregate()
        self.assertTrue(result["healthy"])
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["tasks"], {"failed": 0, "abnormal": 0, "history_issues": 0})
        self.assertEqual(list(self.root.iterdir()), [])

    def test_bad_json_non_object_wrong_sha_and_orphan_record_are_isolated(self):
        self.record("literature")
        for index, raw in enumerate((b'{broken', b'[]', b'{"sha":"wrong"}', b'\xff')):
            self.record("books", sha=str(index + 1) * 64, raw=raw)
        orphan = self.context("books").record("b" * 64)
        orphan.write_bytes(b'[]')
        before = self.snapshot()
        result = self.aggregate()
        self.assertFalse(result["healthy"])
        self.assertEqual(result["workspaces"]["books"]["issue_count"], 5)
        self.assertEqual(result["workspaces"]["literature"]["issue_count"], 0)
        self.assertTrue(all(set(row) == {"workspace", "doc_id", "code"} for row in result["issues"]))
        self.assertTrue(all(row["code"] == "store_record_error" for row in result["issues"]))
        self.assertEqual(self.snapshot(), before)

    def test_unreadable_record_has_fixed_code_and_keeps_active_context(self):
        locked = self.record("books")
        self.record("literature")
        actual = builtins.open
        def read(path, *args, **kwargs):
            if Path(path) == locked:
                raise PermissionError(SECRET)
            return actual(path, *args, **kwargs)
        before = self.snapshot()
        original = self.context("literature")
        token = ws.ACTIVE.set(original)
        try:
            with patch("store.open", side_effect=read):
                result = self.aggregate()
            self.assertIs(ws.ACTIVE.get(), original)
        finally:
            ws.ACTIVE.reset(token)
        self.assertEqual(result["issues"], [{"workspace": "books", "doc_id": self.sha, "code": "store_record_error"}])
        public = json.dumps(result)
        self.assertNotIn("Alice", public)
        self.assertNotIn("private-token", public)
        self.assertEqual(self.snapshot(), before)

    def test_course_corruption_invalid_names_and_resumable_count(self):
        for index, status in enumerate(("failed", "interrupted", "cancelled", "draft_ready", "running")):
            self.lecture(f"lecture-{index}", status=status)
        base = self.lecture("bad-json").parent
        (base / "manifest.json").write_bytes(b'{broken')
        self.lecture("bad-status", status=[])
        state = self.context("code").state / "tracks/track-a/lectures/lecture-0/pipeline_state.json"
        state.write_bytes(b'[]')
        self.lecture("lecture-a", track="INVALID-PRIVATE")
        self.lecture("INVALID-SECRET")
        before = self.snapshot()
        result = self.aggregate()
        self.assertEqual(result["workspaces"]["code"]["resume_count"], 4)
        codes = [row["code"] for row in result["issues"]]
        self.assertEqual(codes.count("manifest_unreadable"), 2)
        self.assertIn("pipeline_state_unreadable", codes)
        self.assertIn("invalid_track_directory", codes)
        self.assertIn("invalid_lecture_directory", codes)
        public = json.dumps(result)
        for marker in ("INVALID-PRIVATE", "INVALID-SECRET", "private-token", "Alice", str(self.root)):
            self.assertNotIn(marker, public)
        self.assertEqual(self.snapshot(), before)

    def test_parseable_bad_pipeline_fields_and_bad_document_manifest(self):
        path = self.record("books")
        path.parent.parent.joinpath("documents", self.sha + ".json").write_bytes(b'[]')
        lecture = self.lecture("lecture-a")
        ws.atomic_json(lecture.parent / "pipeline_state.json", {"stage": [], "windows": []})
        before = self.snapshot()
        result = self.aggregate()
        self.assertEqual(self.snapshot(), before)
        self.assertIn("document_manifest_unreadable", [i["code"] for i in result["issues"]])
        self.assertIn("pipeline_state_unreadable", [i["code"] for i in result["issues"]])

    def test_incomplete_active_lectures_are_reported_without_repair(self):
        for index, change in enumerate(({"inputs": {}}, {"inputs": []}, {"checkpoint_key": ""}, {"checkpoint_key": None})):
            path = self.lecture(f"bad-active-{index}", status="running")
            row = json.loads(path.read_text())
            ws.atomic_json(path, {**row, **change})
        self.lecture("healthy-active", status="running")
        before = self.snapshot()
        result = self.aggregate()
        self.assertEqual(result["workspaces"]["code"]["issue_count"], 4)
        self.assertTrue(all(row["code"] == "manifest_unreadable" for row in result["issues"]))
        self.assertEqual(self.snapshot(), before)

    def test_task_counts_expose_no_payloads_or_diagnostic_details(self):
        rows = [{"workspace": "books", "status": "failed", "error": SECRET},
                {"workspace": "code", "status": "interrupted", "result": SECRET},
                {"workspace": "literature", "status": "cancelled"},
                {"workspace": "books", "status": []}, {"workspace": SECRET, "status": "failed"}, "bad row"]
        result = self.aggregate(rows, 2)
        self.assertEqual(result["tasks"], {"failed": 1, "abnormal": 6, "history_issues": 2})
        self.assertNotIn("private-token", json.dumps(result))
        self.assertFalse(result["healthy"])

    def test_health_scan_does_not_cross_workspaces_or_return_deleted_documents(self):
        self.record("books")
        context = self.context("books")
        ws.atomic_json(context.manifest(self.sha), {"doc_id": self.sha, "sha": self.sha, "updated": 1, "deleted": True})
        result = self.aggregate()
        self.assertEqual(result["workspaces"]["books"]["checked_records"], 0)
        self.assertEqual(result["workspaces"]["literature"]["checked_records"], 0)

    def request(self, local):
        handler = object.__new__(server.Handler)
        handler.path = "/api/workspaces/health-diagnostics"
        responses = []
        handler.send_json = lambda data, code=200: responses.append((data, code))
        with patch.object(server, "ROOT", str(self.root)), \
             patch.object(server.Handler, "local_study", return_value=local), \
             patch.object(server, "summary_tasks", return_value=([{"workspace": "books", "status": "failed"}], 1)) as snapshot:
            handler.do_GET()
        return responses[0], snapshot

    def test_explicit_diagnostics_refreshes_changed_and_deleted_task_history(self):
        path = self.context("books").state / "tasks/old.json"
        row = {"task_id": "old", "workspace": "books", "kind": "test", "doc_id": None,
               "status": "failed", "created_at": 1, "updated_at": 2, "error": None}
        ws.atomic_json(path, row)
        handler = object.__new__(server.Handler)
        handler.path = "/api/workspaces/health-diagnostics"
        replies = []
        handler.send_json = lambda data, code=200: replies.append(data)
        with patch.object(server, "ROOT", str(self.root)), patch.object(server, "_POOLS", {}), \
             patch.object(server, "_SUMMARY_POOLS", {}), patch.object(server.Handler, "local_study", return_value=True):
            handler.do_GET()
            self.assertEqual(replies[-1]["tasks"]["failed"], 1)
            ws.atomic_json(path, {**row, "status": "completed", "updated_at": 3})
            before = self.snapshot()
            handler.do_GET()
            self.assertEqual(replies[-1]["tasks"]["failed"], 0)
            self.assertEqual(self.snapshot(), before)
            path.unlink()
            handler.do_GET()
            self.assertEqual(replies[-1]["tasks"]["failed"], 0)

    def test_nonlocal_is_rejected_before_any_snapshot_or_scan(self):
        with patch.object(health, "aggregate", side_effect=AssertionError("must not read")):
            (result, status), snapshot = self.request(False)
        self.assertEqual(status, 403)
        snapshot.assert_not_called()
        self.assertEqual(set(result), {"error"})

    def test_local_endpoint_uses_readonly_task_snapshot(self):
        self.record("books", raw=b'{broken')
        before = self.snapshot()
        (result, status), snapshot = self.request(True)
        self.assertEqual(status, 200)
        snapshot.assert_called_once_with(include_diagnostics=True, refresh=True)
        self.assertEqual(result["tasks"]["failed"], 1)
        self.assertEqual(result["tasks"]["history_issues"], 1)
        self.assertEqual(result["workspaces"]["books"]["issue_count"], 1)
        json.dumps(result, allow_nan=False)
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
