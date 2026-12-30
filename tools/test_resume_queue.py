"""Read-only course continuation queue: state, access, isolation and redaction."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import course_ingest
import review_queue
import server
import workspace_store as ws


class ResumeQueueTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.context = ws.WorkspaceContext("code", self.root)

    def manifest(self, track="track-a", lecture="lecture-a", **changes):
        path = self.context.state / "tracks" / track / "lectures" / lecture / "manifest.json"
        ws.atomic_json(path, {"track_id": track, "lec_id": lecture, "status": "failed", **changes})
        return path

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() if p.is_file() else None
                for p in self.root.rglob("*")}

    def test_empty_queue_has_no_side_effects_or_manager_construction(self):
        with patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not start")), \
             patch.object(course_ingest, "CourseIngestManager", side_effect=AssertionError("must not recover")):
            self.assertEqual(review_queue.resume(self.context),
                             {"workspace": "code", "items": [], "total": 0, "errors": []})
        self.assertEqual(list(self.root.iterdir()), [])

    def test_status_filter_stage_checkpoint_and_seconds_sorting(self):
        for index, status in enumerate(("failed", "interrupted", "cancelled", "draft_ready",
                                        "queued", "running", "cancelling", "published", "complete")):
            self.manifest(lecture=f"lecture-{index}", status=status, updated_at=1700000000 + index)
        path = self.context.state / "tracks/track-a/lectures/lecture-0/manifest.json"
        row = json.loads(path.read_text(encoding="utf-8"))
        ws.atomic_json(path, {**row, "updated_at": 1700000010000, "checkpoint_key": "current"})
        ws.atomic_json(path.parent / "pipeline_state.json", {"checkpoint_key": "current", "stage": "pass_c_outline"})
        before = self.snapshot()
        with patch.object(ws, "atomic_json", side_effect=AssertionError("must not write")), \
             patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not start")), \
             patch.object(course_ingest, "CourseIngestManager", side_effect=AssertionError("must not recover")):
            result = review_queue.resume(self.context)
        self.assertEqual([r["status"] for r in result["items"]], ["failed", "draft_ready", "cancelled", "interrupted"])
        self.assertEqual(result["items"][0]["updated_at"], 1700000010)
        self.assertEqual(result["items"][0]["stage"], "pass_c_outline")
        self.assertEqual(result["items"][0]["href"], "/learn?track=track-a&lecture=lecture-0")
        self.assertEqual(self.snapshot(), before)

    def test_missing_timestamp_uses_file_mtime_and_stale_pipeline_is_ignored(self):
        path = self.manifest(checkpoint_key="current", stage="prepare")
        os.utime(path, (1700000000, 1700000000))
        ws.atomic_json(path.parent / "pipeline_state.json", {"checkpoint_key": "old", "stage": "pass_b"})
        item = review_queue.resume(self.context)["items"][0]
        self.assertEqual(item["updated_at"], 1700000000)
        self.assertEqual(item["stage"], "prepare")

    def test_corrupt_manifest_invalid_directory_and_identity_mismatch_are_isolated(self):
        for index, raw in enumerate((b'{broken', b'[]', b'null', b'\xff')):
            path = self.manifest(lecture=f"bad-{index}")
            path.write_bytes(raw)
        self.manifest(track="InvalidTrack")
        self.manifest(lecture="wrong-identity", lec_id="different-lecture")
        self.manifest(lecture="bad-status", status=["failed"])
        self.manifest(lecture="healthy")
        before = self.snapshot()
        result = review_queue.resume(self.context)
        self.assertEqual([r["lec_id"] for r in result["items"]], ["healthy"])
        self.assertEqual(len(result["errors"]), 6)
        self.assertEqual(self.snapshot(), before)
        self.assertNotIn(str(self.root), json.dumps(result))

    def test_raw_paths_credentials_and_stage_text_are_not_serialized(self):
        secret = "Bearer secret-token /home/alice/private C:\\Users\\Alice\\private https://user:pass@example.com/?key=secret"
        path = self.manifest(error=secret, error_code=secret, title=secret, inputs={"path": secret},
                             stage=secret, checkpoint_key="key")
        ws.atomic_json(path.parent / "pipeline_state.json", {"checkpoint_key": "key", "stage": secret})
        result = review_queue.resume(self.context)
        public = json.dumps(result)
        for marker in ("secret-token", "/home/alice", "Alice", "example.com", "key=secret"):
            self.assertNotIn(marker, public)
        self.assertIsNone(result["items"][0]["stage"])
        self.assertTrue(result["items"][0]["error_summary"])

    def test_corrupt_optional_pipeline_keeps_resumable_item(self):
        path = self.manifest()
        (path.parent / "pipeline_state.json").write_bytes(b'{broken')
        result = review_queue.resume(self.context)
        self.assertEqual((result["total"], len(result["errors"])), (1, 1))
        self.assertEqual(result["errors"][0]["code"], "pipeline_state_unreadable")

    def request(self, path, local=True):
        handler = object.__new__(server.Handler)
        handler.path = path
        replies = []
        handler.send_json = lambda value, code=200: replies.append((value, code))
        with patch.object(server.Handler, "context", side_effect=lambda workspace: ws.WorkspaceContext(workspace, self.root)), \
             patch.object(server.Handler, "local_study", return_value=local), \
             patch.object(server, "course_ingest_manager", side_effect=AssertionError("must not start")), \
             patch.object(course_ingest, "CourseIngestManager", side_effect=AssertionError("must not recover")):
            handler.do_GET()
        return replies[0]

    def test_http_local_gate_and_workspace_rejection(self):
        self.manifest()
        self.assertEqual(self.request("/api/workspaces/code/resume-queue")[0]["total"], 1)
        with patch.object(review_queue, "resume", side_effect=AssertionError("must not read")):
            self.assertEqual(self.request("/api/workspaces/code/resume-queue", local=False)[1], 403)
            self.assertEqual(self.request("/api/workspaces/code/resume-queue?workspace=books")[1], 400)
        for workspace in ("literature", "books", "invalid"):
            self.assertEqual(self.request(f"/api/workspaces/{workspace}/resume-queue")[1], 400)
            if workspace != "invalid":
                with self.assertRaises(ValueError):
                    review_queue.resume(ws.WorkspaceContext(workspace, self.root))

    def test_literature_state_is_not_included(self):
        context = ws.WorkspaceContext("literature", self.root)
        ws.atomic_json(context.state / "tracks/track-a/lectures/lecture-a/manifest.json", {"status": "failed"})
        self.assertEqual(review_queue.resume(self.context)["total"], 0)


if __name__ == "__main__":
    unittest.main()
