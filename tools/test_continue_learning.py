"""Continue-learning summary, read-only history and legacy corruption regression."""
import json
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import server
import store
import workspace_store as ws
import workspace_tasks


class ContinueLearningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.handler = object.__new__(server.Handler)
        self.handler.context = lambda workspace: ws.WorkspaceContext(workspace, self.root)
        self.handler.local_study = lambda: True
        self.sha = "a" * 64

    def document(self, workspace, updated, visited=None, sha=None):
        context = self.handler.context(workspace)
        sha = sha or self.sha
        ws.atomic_json(context.manifest(sha), {"doc_id": sha, "sha": sha, "name": "sample.pdf",
                                             "updated": updated, "generation": 1})
        if visited is not None:
            access = context.state / "access.json"
            ws.atomic_json(access, {**server._summary_json(access), sha: visited})

    def session(self, updated, visited=None):
        context = self.handler.context("code")
        sid = "b" * 32
        ws.atomic_json(context.state / "sessions" / (sid + ".json"),
                       {"session_id": sid, "course_id": "D1/http", "updated_at": updated,
                        "messages": ["Bearer secret-token"], "draft": "private body"})
        if visited is not None:
            ws.atomic_json(context.state / "session_access.json", {sid: visited})
        return sid

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() if p.is_file() else None
                for p in self.root.rglob("*")}

    def summary(self):
        import study
        with patch.object(server, "ROOT", str(self.root)), \
             patch.object(study, "courses", return_value={}), \
             patch.object(server, "_POOLS", {}), patch.object(server, "_SUMMARY_POOLS", {}), \
             patch.object(ws.WorkspaceContext, "reconcile_deletes", side_effect=AssertionError("must not recover")), \
             patch.object(ws, "atomic_json", side_effect=AssertionError("must not write")), \
             patch.object(workspace_tasks, "atomic_json", side_effect=AssertionError("must not recover tasks")), \
             patch.object(workspace_tasks.TaskPool, "_quarantine", side_effect=AssertionError("must not quarantine")), \
             patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not start manager")), \
             patch.object(server.llm, "snapshot", side_effect=AssertionError("must not configure model")):
            return self.handler.workspace_summary()

    def test_empty_summary_keeps_previous_shape_and_adds_null(self):
        before = self.snapshot()
        result = self.summary()
        self.assertIsNone(result["continue_learning"])
        self.assertEqual(set(result), {"workspaces", "legacy", "continue_learning"})
        self.assertEqual(set(result["workspaces"]), set(ws.WORKSPACES))
        self.assertEqual(result["workspaces"]["books"], {"doc_count": 0, "recent": [],
                         "tasks": {"queued": 0, "running": 0, "failed": 0}})
        self.assertEqual(result["legacy"], {"available": False, "pdf_count": 0, "store_count": 0})
        self.assertEqual(self.snapshot(), before)

    def test_latest_across_three_spaces_and_urls(self):
        for winner in ws.WORKSPACES:
            with self.subTest(winner=winner):
                self.document("literature", 1700000000, 1700000010000 if winner == "literature" else 1700000001)
                self.document("books", 1700000000, 1700000010 if winner == "books" else 1700000002)
                sid = self.session(1700000000, 1700000010 if winner == "code" else 1700000003)
                before = self.snapshot()
                result = self.summary()
                latest = result["continue_learning"]
                self.assertEqual(latest["workspace"], winner)
                self.assertEqual(latest["updated_at"], 1700000010)
                self.assertEqual(set(latest), {"workspace", "title", "updated_at", "href"})
                link = urlsplit(latest["href"])
                self.assertEqual(link.path, "/learn" if winner == "code" else "/" + winner)
                self.assertEqual(parse_qs(link.query),
                                 {"track": [server.course_tracks.BUILTIN], "course": ["D1/http"], "session": [sid]}
                                 if winner == "code" else {"doc": [self.sha]})
                self.assertEqual(self.snapshot(), before)

    def test_fixed_titles_and_validated_locators_do_not_expose_private_text(self):
        secret = "C:/Users/Alice/private Bearer secret-token"
        rows = {"books": [{"doc_id": self.sha, "name": secret, "path": secret, "updated": 10}],
                "code": [{"track_id": "track-a", "session_id": "b" * 32, "course_id": secret, "updated_at": 20}]}
        result = server.continue_learning(rows)
        self.assertEqual(result["workspace"], "books")
        self.assertNotIn("Alice", json.dumps(result))
        self.assertNotIn("secret-token", json.dumps(result))
        row = {"track_id": "track-a", "session_id": "b" * 32, "course_id": "track/track-a/node-a", "updated_at": 30}
        custom = server.continue_learning({"code": [row]})
        self.assertEqual(parse_qs(urlsplit(custom["href"]).query)["course"], ["track/track-a/node-a"])

    def test_invalid_time_falls_back_or_is_skipped_and_ties_are_stable(self):
        self.assertIsNone(server.continue_learning({"books": [{"doc_id": self.sha, "updated": -1}]}))
        rows = {"literature": [{"doc_id": self.sha, "updated": 10, "last_accessed": float("nan")}],
                "books": [{"doc_id": self.sha, "updated": 10}],
                "code": [{"updated_at": 10 ** 500}]}
        self.assertEqual(server.continue_learning(rows)["workspace"], "literature")
        self.assertEqual(server.continue_learning(rows)["updated_at"], 10)

    def test_all_recent_rows_considered_without_queue_scans(self):
        for index in range(7):
            self.document("books", index + 1, sha=str(index + 1) * 64)
        with patch.object(server, "ingest_task_summaries", return_value=[]), \
             patch("review_queue.aggregate", side_effect=AssertionError("must not scan review records")), \
             patch("review_queue.resume", side_effect=AssertionError("must not scan resume records")), \
             patch("health_diagnostics.aggregate", side_effect=AssertionError("must not scan health on home")):
            result = self.summary()
        self.assertEqual(result["workspaces"]["books"]["doc_count"], 7)
        self.assertEqual(len(result["workspaces"]["books"]["recent"]), 5)
        self.assertTrue(result["continue_learning"]["href"].endswith("7" * 64))

    def test_readonly_task_history_does_not_recover_or_quarantine(self):
        path = self.handler.context("books").state / "tasks/old.json"
        ws.atomic_json(path, {"task_id": "old", "workspace": "books", "kind": "test", "doc_id": None,
                              "status": "running", "created_at": 1, "updated_at": 2, "error": None})
        (path.parent / "broken.json").write_bytes(b'{broken')
        before = self.snapshot()
        with self.assertLogs(workspace_tasks.LOGGER, level="WARNING"):
            self.summary()
        self.assertEqual(self.snapshot(), before)

    def test_summary_task_snapshot_is_cached_and_live_pool_takes_precedence(self):
        root = self.handler.context("code").state.parent
        with patch.object(server, "ROOT", str(self.root)), \
             patch.object(server, "_POOLS", {}), patch.object(server, "_SUMMARY_POOLS", {}), \
             patch.object(workspace_tasks, "TaskPool", return_value=SimpleNamespace(summaries=lambda: [])) as constructor:
            self.assertEqual(server.summary_tasks(), [])
            self.assertEqual(server.summary_tasks(), [])
            constructor.assert_called_once_with(root, recover=False)
            server._POOLS[root] = SimpleNamespace(summaries=lambda: [{"workspace": "books", "status": "failed"}])
            self.assertEqual(server.summary_tasks()[0]["status"], "failed")

    def test_legacy_corrupt_record_is_marked_without_writing(self):
        papers = self.root / "papers"
        papers.mkdir()
        pdf = papers / "test.pdf"
        pdf.write_bytes(b"test pdf")
        records = self.root / "records"
        records.mkdir()
        sha = store.sha_of(pdf)
        bad = records / (sha[:12] + ".json")
        bad.write_bytes(b'{broken')
        token = ws.ACTIVE.set(None)
        try:
            before = self.snapshot()
            with patch.object(server, "ROOT", str(self.root)), patch.object(server, "PAPERS_DIR", str(papers)), \
                 patch.object(server, "IMPORT_DIR", str(papers / "imported")), patch.object(store, "STORE_DIR", str(records)):
                result = server.list_papers()
            self.assertEqual(len(result), 1)
            self.assertIsNone(result[0]["cached"])
            self.assertIn("record_error", result[0])
            self.assertEqual(self.snapshot(), before)
        finally:
            ws.ACTIVE.reset(token)

    def test_workspace_routes_reject_mismatches_before_calling_aggregators(self):
        handler = object.__new__(server.Handler)
        replies = []
        handler.send_json = lambda data, code=200: replies.append((data, code))
        with patch.object(server.Handler, "context", side_effect=self.handler.context), \
             patch.object(server.Handler, "local_study", return_value=True), \
             patch("review_queue.aggregate", side_effect=AssertionError("wrong workspace must not aggregate")), \
             patch("review_queue.resume", side_effect=AssertionError("wrong workspace must not resume")):
            for route in ("/api/workspaces/code/review-queue", "/api/workspaces/books/resume-queue",
                          "/api/workspaces/literature/resume-queue"):
                handler.path = route
                handler.do_GET()
                self.assertEqual(replies[-1][1], 400)

    def test_complete_summary_recent_arrays_are_sanitized(self):
        self.document("literature", 1700000000000)
        self.document("books", 1700000001)
        lit = self.handler.context("literature")
        books = self.handler.context("books")
        for context, name in ((lit, "C:/Users/Alice/private/safe.pdf"),
                              (books, "Bearer private-token.pdf")):
            path = context.manifest(self.sha)
            ws.atomic_json(path, {**server._summary_json(path), "name": name, "path": "C:/Users/Alice/private"})
        self.session(1700000002)
        context = self.handler.context("code")
        sid = "c" * 32
        ws.atomic_json(context.state / "sessions" / (sid + ".json"),
                       {"session_id": sid, "course_id": "https://user:password@example.com/private-token", "updated_at": 1700000010})
        with self.assertLogs(server.__name__, level="WARNING") as logs:
            result = self.summary()
        public = json.dumps(result, allow_nan=False)
        for marker in ("Alice", "C:/", "Bearer", "private-token", "password", "example.com", "private body"):
            self.assertNotIn(marker, public)
            self.assertNotIn(marker, " ".join(logs.output))
        self.assertEqual(result["workspaces"]["literature"]["recent"][0]["name"], "safe.pdf")
        self.assertEqual(result["workspaces"]["code"]["active_sessions"], 1)
        self.assertEqual(result["continue_learning"]["workspace"], "code")

    def test_all_returned_timestamps_are_normalized_and_finite(self):
        self.document("literature", 1700000000000, float("nan"))
        self.document("books", float("inf"), 1700000001000)
        self.session(float("nan"), float("inf"))
        result = self.summary()
        json.dumps(result, allow_nan=False)
        literature = result["workspaces"]["literature"]["recent"][0]
        books = result["workspaces"]["books"]["recent"][0]
        course = result["workspaces"]["code"]["recent"][0]
        self.assertEqual((literature["updated"], literature["last_accessed"]), (1700000000, 1700000000))
        self.assertEqual((books["updated"], books["last_accessed"]), (0, 1700000001))
        self.assertEqual((course["updated_at"], course["last_accessed"]), (0, 0))
        self.assertEqual(result["continue_learning"]["workspace"], "books")
        self.assertEqual(result["continue_learning"]["updated_at"], 1700000001)

    def test_large_timestamp_is_scaled_once_and_shared_with_continue_target(self):
        self.document("books", 1e17)
        result = self.summary()
        row = result["workspaces"]["books"]["recent"][0]
        self.assertEqual((row["updated"], row["last_accessed"]), (1e14, 1e14))
        self.assertEqual(result["continue_learning"]["updated_at"], row["last_accessed"])

    def test_parseable_bad_ingest_and_release_types_do_not_break_summary(self):
        self.document("books", 10)
        track = self.handler.context("code").state / "tracks/track-a"
        release = "d" * 32
        ws.atomic_json(track / "track.json", {"track_id": "track-a", "title": "private-token"})
        ws.atomic_json(track / "release.json", {"release_id": release})
        ws.atomic_json(track / "releases" / release / "manifest.json", {})
        graph = track / "releases" / release / "graph.json"
        ws.atomic_json(track / "lectures/bad-lecture/manifest.json", {"status": []})
        ws.atomic_json(track / "lectures/good-lecture/manifest.json", {"status": "failed"})
        for malformed in ({"nodes": None}, [], None):
            with self.subTest(malformed=malformed):
                ws.atomic_json(graph, malformed)
                with self.assertLogs(server.__name__, level="WARNING") as logs:
                    result = self.summary()
                self.assertEqual(result["workspaces"]["code"]["course_count"], 0)
                self.assertEqual(result["workspaces"]["code"]["tasks"]["failed"], 1)
                self.assertEqual(result["continue_learning"]["workspace"], "books")
                self.assertNotIn("private-token", " ".join(logs.output))
                json.dumps(result, allow_nan=False)

    def test_diagnostics_snapshot_returns_count_without_raw_diagnostics(self):
        pool = SimpleNamespace(summaries=lambda: [{"workspace": "books", "status": "failed"}],
                               recovery_diagnostics=[{"path": "C:/Users/Alice", "error": "private-token"}])
        root = self.handler.context("code").state.parent
        with patch.object(server, "ROOT", str(self.root)), patch.object(server, "_POOLS", {root: pool}):
            rows, count = server.summary_tasks(include_diagnostics=True)
        self.assertEqual((rows, count), ([{"workspace": "books", "status": "failed"}], 1))

    def test_send_json_never_emits_nan_or_unserializable_payload(self):
        for value in (float("nan"), float("inf"), object()):
            with self.subTest(value=value):
                handler = object.__new__(server.Handler)
                handler.wfile = io.BytesIO()
                codes = []
                handler.send_response = codes.append
                handler.send_header = lambda *args: None
                handler.end_headers = lambda: None
                with self.assertLogs(server.__name__, level="WARNING"):
                    handler.send_json({"value": value})
                self.assertEqual(codes, [500])
                result = json.loads(handler.wfile.getvalue())
                self.assertEqual(set(result), {"error"})
                json.dumps(result, allow_nan=False)

    def test_explicit_refresh_merges_live_active_tasks_without_reviving_stale_history(self):
        root = self.handler.context("code").state.parent
        path = root / "books/tasks/old.json"
        row = {"task_id": "old", "workspace": "books", "kind": "test", "doc_id": None,
               "status": "completed", "created_at": 1, "updated_at": 3, "error": None}
        ws.atomic_json(path, row)
        live_rows = [{**row, "status": "running", "updated_at": 2},
                     {**row, "task_id": "live-only", "status": "queued"},
                     {**row, "task_id": "deleted-history", "status": "failed"}]
        live = SimpleNamespace(summaries=lambda: live_rows, recovery_diagnostics=[])
        with patch.object(server, "ROOT", str(self.root)), patch.object(server, "_POOLS", {root: live}), \
             patch.object(server, "_SUMMARY_POOLS", {}):
            rows = server.summary_tasks(refresh=True)
            indexed = {r["task_id"]: r for r in rows}
            self.assertEqual(indexed["old"]["status"], "running")
            self.assertIn("live-only", indexed)
            self.assertNotIn("deleted-history", indexed)
            live_rows[0] = {**row, "updated_at": 2}
            rows = server.summary_tasks(refresh=True)
            self.assertEqual(next(r for r in rows if r["task_id"] == "old")["updated_at"], 3)

    def test_refresh_updates_history_issue_count_without_quarantine(self):
        root = self.handler.context("code").state.parent
        path = root / "books/tasks/broken.json"
        path.parent.mkdir(parents=True)
        with patch.object(server, "ROOT", str(self.root)), patch.object(server, "_POOLS", {}), \
             patch.object(server, "_SUMMARY_POOLS", {}):
            self.assertEqual(server.summary_tasks(include_diagnostics=True, refresh=True), ([], 0))
            path.write_bytes(b'{broken')
            before = self.snapshot()
            with self.assertLogs(workspace_tasks.LOGGER, level="WARNING"):
                rows, count = server.summary_tasks(include_diagnostics=True, refresh=True)
            self.assertEqual((rows, count), ([], 1))
            self.assertEqual(self.snapshot(), before)
            path.unlink()
            self.assertEqual(server.summary_tasks(include_diagnostics=True, refresh=True), ([], 0))

    def test_summary_http_local_gate_remains(self):
        handler = object.__new__(server.Handler)
        handler.path = "/api/workspaces/summary"
        responses = []
        handler.send_json = lambda data, code=200: responses.append((data, code))
        with patch.object(server.Handler, "local_study", return_value=False), \
             patch.object(server.Handler, "workspace_summary", side_effect=AssertionError("must not read")):
            handler.do_GET()
        self.assertEqual(responses[0][1], 403)


if __name__ == "__main__":
    unittest.main()
