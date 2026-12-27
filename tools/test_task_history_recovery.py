"""Audit I regressions. All histories are synthetic and live in temporary roots."""
import gc
import json
from pathlib import Path
import tempfile
import time
import tracemalloc
import unittest
from unittest.mock import patch

import workspace_tasks as wt


class TaskHistoryRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="studyone-history-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.maxDiff = 500

    def write(self, filename="old", workspace="books", **changes):
        row = dict(task_id=filename, workspace=workspace, kind="test", doc_id=None,
                   status="completed", created_at=1.0, updated_at=2.0,
                   error=None, result={"text": "saved"})
        row.update(changes)
        path = self.root / workspace / "tasks" / (filename + ".json")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(row), encoding="utf-8")
        return path

    def test_bad_json_and_schema_quarantine_preserves_bytes_and_other_workspaces(self):
        good = self.write("healthy", "code")
        bad_values = [b'{"truncated":', b'[]', b'{"unexpected":1}',
                      json.dumps(dict(task_id="wrong", workspace="books", kind="x",
                                      status="completed", created_at=1, updated_at=2)).encode(),
                      b'\xff\xfe', b'{"task_id":"bad","workspace":"books","kind":[],"status":"completed"}']
        originals = []
        for index, data in enumerate(bad_values):
            path = self.root / "books" / "tasks" / f"bad{index}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            originals.append(data)
        pool = wt.TaskPool(self.root)
        self.assertEqual([r["task_id"] for r in pool.summaries()], ["healthy"])
        self.assertEqual(len(pool.recovery_diagnostics), len(originals))
        preserved = []
        for diagnostic in pool.recovery_diagnostics:
            self.assertTrue(diagnostic["error"])
            preserved.append(Path(diagnostic["quarantine_path"]).read_bytes())
        self.assertCountEqual(preserved, originals)
        self.assertTrue(good.exists())
        self.assertEqual(wt.TaskPool(self.root).recovery_diagnostics, [])
        task = pool.submit("code", "healthy", lambda task: "ok")
        self.wait_finished(pool, task.task_id)
        self.assertEqual(pool.detail(task.task_id, 0)["result"], "ok")

    def test_schema_validation_does_not_accept_cross_workspace_or_unsafe_ids(self):
        invalid = [dict(task_id="../escape"),
                   dict(created_at="yesterday"), dict(updated_at=float("nan")),
                   dict(status="invented"), dict(deltas={}), dict(error=[]),
                   dict(doc_generation=True), dict(doc_id=[]), dict(extra="unknown"),
                   dict(created_at=10 ** 1000)]
        for index, changes in enumerate(invalid):
            self.write(f"bad{index}", **changes)
        path = self.write("cross")
        row = json.loads(path.read_text(encoding="utf-8"))
        row["workspace"] = "code"
        path.write_text(json.dumps(row), encoding="utf-8")
        pool = wt.TaskPool(self.root)
        self.assertEqual(pool.summaries(), [])
        self.assertEqual(len(pool.recovery_diagnostics), len(invalid) + 1)

    def test_quarantine_failure_and_interruption_write_failure_do_not_block_startup(self):
        corrupt = self.write("bad")
        corrupt.write_text("{broken", encoding="utf-8")
        running = self.write("running", status="queued")
        original = running.read_bytes()
        with patch.object(Path, "rename", side_effect=PermissionError("locked")), \
             patch.object(wt, "atomic_json", side_effect=OSError("read only")), \
             self.assertLogs(wt.LOGGER, level="WARNING"):
            pool = wt.TaskPool(self.root)
        self.assertEqual(pool.detail("running", 0)["status"], "interrupted")
        self.assertEqual(running.read_bytes(), original)
        self.assertEqual(corrupt.read_text(encoding="utf-8"), "{broken")
        self.assertEqual(len(pool.recovery_diagnostics), 2)
        self.assertTrue(any(row.get("quarantine_error") == "locked" for row in pool.recovery_diagnostics))

    def test_transient_history_read_failure_preserves_file_and_allows_retry(self):
        path = self.write()
        pool = wt.TaskPool(self.root)
        with patch.object(Path, "read_text", side_effect=PermissionError("locked")), \
             self.assertLogs(wt.LOGGER, level="WARNING"):
            with self.assertRaises(ValueError):
                pool.detail("old", 0)
        self.assertTrue(path.exists())
        self.assertEqual(pool.detail("old", 0)["result"], {"text": "saved"})

    def test_failure_and_queued_cancel_are_archived_with_error_details_on_disk(self):
        pool = wt.TaskPool(self.root)
        def fail(task):
            task.emit("before failure")
            raise RuntimeError("specific error")
        task = pool.submit("books", "fail", fail)
        self.wait_finished(pool, task.task_id)
        self.assertEqual(pool.summaries()[0]["error"], "任务失败")
        self.assertEqual(pool.detail(task.task_id, 0)["error"], "specific error")
        self.assertFalse(getattr(pool.get(task.task_id), "deltas", []))
        pool.capacity = 0
        queued = pool.submit("books", "cancel", lambda task: None)
        pool.cancel(queued.task_id)
        self.assertEqual(pool.detail(queued.task_id, 0)["status"], "cancelled")
        self.assertFalse(pool.queues["books"])

    def test_old_format_and_interrupted_recovery_keep_payload_on_disk(self):
        path = self.write("legacy", status="running", result={"large": "x" * 10000},
                          deltas=["first", "second"], doc_generation=7)
        pool = wt.TaskPool(self.root)
        self.assertEqual(pool.get("legacy").status, "interrupted")
        self.assertIsNone(getattr(pool.get("legacy"), "result", None))
        self.assertFalse(getattr(pool.get("legacy"), "deltas", []))
        detail = pool.detail("legacy", 1, "books")
        self.assertEqual(detail["deltas"], ["second"])
        self.assertEqual(detail["cursor"], 2)
        self.assertEqual(detail["result"], {"large": "x" * 10000})
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["doc_generation"], 7)
        self.assertEqual(wt.TaskPool(self.root).detail("legacy", 0)["status"], "interrupted")
        with self.assertRaises(KeyError):
            pool.detail("legacy", 0, "code")
        with self.assertRaises(ValueError):
            pool.detail("legacy", -1)

    def test_detail_is_on_demand_and_does_not_cache_result(self):
        path = self.write()
        pool = wt.TaskPool(self.root)
        with patch.object(Path, "read_text", side_effect=AssertionError("summary read payload")):
            self.assertEqual(len(pool.summaries("books", offset=0, limit=20)), 1)
        self.assertEqual(pool.detail("old", 0)["result"], {"text": "saved"})
        row = json.loads(path.read_text(encoding="utf-8"))
        row["result"] = {"text": "updated"}
        path.write_text(json.dumps(row), encoding="utf-8")
        self.assertEqual(pool.detail("old", 0)["result"], {"text": "updated"})
        self.assertIsNone(getattr(pool.get("old"), "result", None))

    def wait_finished(self, pool, task_id):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with pool.lock:
                if pool.get(task_id).status not in ("queued", "running") and not sum(pool.running.values()):
                    return
            time.sleep(.005)
        self.fail("task did not finish")

    def test_completion_releases_results_and_deltas_and_preserves_detail(self):
        pool = wt.TaskPool(self.root)
        def operation(task):
            task.emit("a" * 10000)
            task.emit("b")
            return {"large": "z" * 100000}
        task = pool.submit("books", "large", operation)
        self.wait_finished(pool, task.task_id)
        self.assertIsNone(getattr(pool.get(task.task_id), "result", None))
        self.assertFalse(getattr(pool.get(task.task_id), "deltas", []))
        self.assertIsNone(task.result)
        self.assertEqual(task.deltas, [])
        detail = pool.detail(task.task_id, 1)
        self.assertEqual(detail["result"], {"large": "z" * 100000})
        self.assertEqual(detail["deltas"], ["b"])
        self.assertEqual(wt.TaskPool(self.root).detail(task.task_id, 0)["cursor"], 2)

    def test_pagination_legacy_shape_active_filter_and_bounds(self):
        for index in range(7):
            self.write(str(index))
        pool = wt.TaskPool(self.root, capacity=0)
        task = pool.submit("code", "queued", lambda _: None)
        all_rows = pool.summaries()
        self.assertIsInstance(all_rows, list)
        self.assertEqual(len(all_rows), 8)
        self.assertEqual(pool.summaries(offset=2, limit=3), all_rows[2:5])
        self.assertEqual(pool.summaries("books", offset=1, limit=2), pool.summaries("books")[1:3])
        self.assertEqual(pool.summaries(active_only=True), [task.summary()])
        self.assertEqual(pool.summaries(limit=0), [])
        self.assertEqual(pool.summaries(offset=100), [])
        for args in [dict(offset=-1), dict(limit=-1), dict(limit=True), dict(offset="1")]:
            with self.assertRaises(ValueError):
                pool.summaries(**args)
        self.assertEqual(pool.cancel(task.task_id)["status"], "cancelled")
        self.assertEqual(pool.summaries(active_only=True), [])

    def test_10000_histories_startup_memory_and_paginated_response_bound(self):
        # 80 MB payload on disk; tracing starts after fixture creation. No fsync in fixture setup.
        payload = "x" * 8192
        for index in range(10000):
            self.write(f"h{index:05}", result=payload)
        gc.collect()
        tracemalloc.start()
        try:
            start = time.monotonic()
            pool = wt.TaskPool(self.root)
            elapsed = time.monotonic() - start
            gc.collect()
            retained, peak = tracemalloc.get_traced_memory()
            page = pool.summaries("books", offset=5000, limit=50)
            response = json.dumps({"tasks": page}).encode()
        finally:
            tracemalloc.stop()
        print(f"\n10000 histories: startup={elapsed:.3f}s retained={retained / 1048576:.2f}MiB "
              f"peak={peak / 1048576:.2f}MiB response={len(response)} bytes", flush=True)
        self.assertEqual(len(pool.tasks), 10000)
        self.assertEqual(len(page), 50)
        self.assertLess(elapsed, 45)
        self.assertLess(retained, 20 * 1048576)
        self.assertLess(peak, 30 * 1048576)
        self.assertLess(len(response), 20000)
        with patch.object(Path, "read_text", side_effect=AssertionError("payload read")):
            self.assertEqual(len(pool.summaries()), 10000)
            self.assertEqual(pool.summaries(active_only=True), [])


if __name__ == "__main__":
    unittest.main()
