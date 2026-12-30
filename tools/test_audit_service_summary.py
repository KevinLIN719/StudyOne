"""Service aggregation must retain track ownership without leaking task payloads."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import server
import workspace_store as ws


class AggregateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.context = ws.WorkspaceContext("code", self.root)
        self.handler = object.__new__(server.Handler)
        self.handler.local_study = lambda: True
        self.handler.context = lambda name: ws.WorkspaceContext(name, self.root)
        self.handler.send_json = lambda data, code=200: (code, data)

    def test_recent_sessions_include_same_session_id_in_separate_tracks(self):
        for tid, updated in [("one", 1), ("two", 2)]:
            base = self.context.state / "tracks" / tid
            ws.atomic_json(base / "track.json", {"track_id": tid, "title": tid})
            ws.atomic_json(base / "sessions" / ("a" * 32 + ".json"), {
                "course_id": f"track/{tid}/main", "session_id": "a" * 32,
                "updated_at": updated, "draft": "private", "turns": ["secret"],
            })
        rows = server.recent_course_sessions(self.context)
        self.assertEqual([r["track_id"] for r in rows], ["two", "one"])
        self.assertIn("track=two", rows[0]["href"])
        self.assertNotIn("secret", json.dumps(rows))
        self.assertNotIn("draft", json.dumps(rows))

    def test_all_scope_lists_custom_tutor_and_ingest_without_relaxing_detail(self):
        from types import SimpleNamespace
        row = {"workspace": "code", "doc_id": "one", "task_id": "b" * 32,
               "kind": "tutor", "status": "running", "updated_at": 1}
        pool = SimpleNamespace(summaries=lambda workspace=None, **kwargs: [row])
        with patch.object(server, "task_pool", return_value=pool):
            code, data = self.handler.task_get("/api/tasks", {"scope": ["all"]})
            self.assertEqual(code, 200)
            self.assertEqual(len(data["tasks"]), 1)
            self.assertEqual(data["tasks"][0]["track_id"], "one")
            self.assertIn("track=one", data["tasks"][0]["cancel_url"])
            _, scoped = self.handler.task_get("/api/tasks", {})
            self.assertEqual(scoped["tasks"], [])
        self.assertFalse(self.handler.task_matches_track("code", "one", None))

    def test_aggregate_pagination_and_active_filter(self):
        from types import SimpleNamespace
        rows = [{"workspace": "books", "doc_id": str(i), "task_id": f"{i:032x}",
                 "kind": "parse", "status": "running" if i == 0 else "completed", "updated_at": i}
                for i in range(120)]
        with patch.object(server, "task_pool", return_value=SimpleNamespace(summaries=lambda workspace=None, **kwargs: rows)):
            _, data = self.handler.task_get("/api/tasks", {"scope": ["all"], "limit": ["10"], "offset": ["10"]})
            self.assertEqual(len(data["tasks"]), 10)
            self.assertTrue(data["has_more"])
            _, active = self.handler.task_get("/api/tasks", {"scope": ["all"], "active": ["1"]})
            self.assertEqual(len(active["tasks"]), 1)

    def test_ingest_locator_retains_origin_and_local_guard(self):
        base = self.context.state / "tracks" / "course-a" / "lectures" / "lecture-a"
        ws.atomic_json(base / "manifest.json", {"status": "running", "inputs": {"secret": "private"}})
        from types import SimpleNamespace
        with patch.object(server, "task_pool", return_value=SimpleNamespace(summaries=lambda *a, **k: [])):
            _, data = self.handler.task_get("/api/tasks", {"scope": ["all"]})
            row, = data["tasks"]
            self.assertEqual(row["source"], "ingest")
            self.assertEqual(row["cancel_url"], "/api/workspaces/code/tracks/course-a/lectures/lecture-a/cancel")
            self.assertIn("lecture=lecture-a", row["href"])
            self.assertNotIn("private", json.dumps(row))
            self.handler.local_study = lambda: False
            self.assertEqual(self.handler.task_get("/api/tasks", {"scope": ["all"]})[0], 403)

    def test_health_declares_provider_without_keys_or_test_claim(self):
        self.handler.path = "/api/health"
        cfg = {"provider": "agy", "model": "example", "base": "agy://local", "key": "private-key"}
        with patch.object(server.llm, "snapshot", return_value={"text": cfg, "vision": cfg, "revision": "r"}), \
             patch.object(server.llm, "config", return_value=cfg), \
             patch.object(server.llm, "has_key", return_value=True), \
             patch.object(server.zhihu, "quota_hint", return_value={}):
            code, data = self.handler.do_GET()
        self.assertEqual(code, 200)
        self.assertEqual(data["text"]["provider"], "agy")
        self.assertFalse(data["text"]["connection_tested"])
        self.assertNotIn("private-key", json.dumps(data))

    def test_media_preflight_is_local_only_and_explicit(self):
        self.handler.path = "/api/media/status?asr=1"
        import course_capture_worker
        with patch.object(course_capture_worker, "media_preflight", return_value={"ready": False, "checks": []}) as check:
            code, _ = self.handler.do_GET()
            self.assertEqual(code, 200)
            check.assert_called_once_with(require_asr=True)
            check.reset_mock()
            self.handler.local_study = lambda: False
            self.assertEqual(self.handler.do_GET()[0], 403)
            check.assert_not_called()

    def test_workspace_summary_requires_local_study(self):
        self.handler.path = "/api/workspaces/summary"
        self.handler.local_study = lambda: False
        code, data = self.handler.do_GET()
        self.assertEqual(code, 403)
        self.assertIn("本机", data.get("error", ""))


if __name__ == "__main__":
    unittest.main()
