"""Temporary-data and simulated-network coverage for Round 4 resilience."""
import errno
import http.client
import io
import json
from pathlib import Path
import socket
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request

import course_ingest as ingest
import discussion
import llm
import server
import store
import workspace_store as ws


SECRET = "C:/Users/Alice/private Bearer private-token"
CFG = {"model": "test", "base": "https://example.invalid/v1", "key": "dummy-test-key"}


class CourseResilienceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.context = ws.WorkspaceContext("code", self.root)

    def manifest(self, lecture, raw=None):
        path = self.context.state / "tracks/track-a/lectures" / lecture / "manifest.json"
        ws.atomic_json(path, {"status": "queued", "checkpoint_key": "current", "inputs": {"mode": "slides_only"}})
        if raw is not None:
            path.write_bytes(raw)
        return path

    def test_startup_isolates_corruption_io_and_preserves_original_bytes(self):
        damaged = []
        for index, raw in enumerate((b'{broken', b'[]', b'null', b'\xff', b'{"status":[]}')):
            damaged.append((self.manifest(f"bad-{index}", raw), raw))
        locked = self.manifest("locked")
        locked_before = locked.read_bytes()
        healthy = self.manifest("healthy")
        state = healthy.parent / "pipeline_state.json"
        state.write_bytes(b'{broken state')
        actual = ingest.read_json
        def read(path, *args):
            if path == locked:
                raise PermissionError(SECRET)
            return actual(path, *args)
        with patch.object(ingest, "read_json", side_effect=read), self.assertLogs(ingest.__name__, level="WARNING") as logs:
            manager = ingest.CourseIngestManager(self.context)
        self.assertTrue(manager._worker.is_alive())
        self.assertEqual(json.loads(healthy.read_text())["status"], "interrupted")
        self.assertEqual(locked.read_bytes(), locked_before)
        self.assertEqual(state.read_bytes(), b'{broken state')
        for path, raw in damaged:
            self.assertEqual(path.read_bytes(), raw)
        self.assertNotIn("Alice", " ".join(logs.output))
        self.assertNotIn("private-token", " ".join(logs.output))

    def test_startup_validates_identity_and_required_fields_preserving_legacy_ids(self):
        healthy = self.manifest("legacy-valid")
        invalid = []
        for index, changes in enumerate(({"inputs": None}, {"checkpoint_key": ""}, {"track_id": "other-track"},
                                         {"lec_id": "other-lecture"}, {"inputs": {"mode": "unknown"}})):
            path = self.manifest(f"invalid-{index}")
            data = json.loads(path.read_text())
            ws.atomic_json(path, {**data, **changes})
            invalid.append((path, path.read_bytes()))
        path = self.manifest("missing-required", b'{"status":"running"}')
        invalid.append((path, path.read_bytes()))
        with self.assertLogs(ingest.__name__, level="WARNING"):
            manager = ingest.CourseIngestManager(self.context)
        self.assertTrue(manager._worker.is_alive())
        self.assertEqual(json.loads(healthy.read_text())["status"], "interrupted")
        for path, raw in invalid:
            self.assertEqual(path.read_bytes(), raw)

    def test_historical_manifest_recovers_while_damaged_records_stay_unchanged(self):
        # Fields follow the original Phase 2A writer (777d270), before vision dependencies.
        path = self.manifest("historical-lecture")
        historical = {"track_id": "track-a", "lec_id": "historical-lecture", "title": "Legacy",
                      "inputs": {"mode": "slides_only", "lec_id": "historical-lecture", "pdf_asset_id": "legacy-pdf"},
                      "asset_ids": ["legacy-pdf"], "config_revision": "legacy",
                      "pass_b_status": "deferred_to_m1b", "checkpoint_key": "a" * 64,
                      "checkpoint_model_sig": "legacy-signature", "checkpoint_options": {"title": "Legacy"},
                      "run_generation": 1, "retry_token": None, "error": None}
        incomplete = self.manifest("incomplete-record", b'{"status":"running"}')
        corrupt = self.manifest("corrupt-record", b'{broken')
        originals = {p: p.read_bytes() for p in (incomplete, corrupt)}
        for status in ("queued", "running", "cancelling"):
            with self.subTest(status=status):
                ws.atomic_json(path, {**historical, "status": status})
                with self.assertLogs(ingest.__name__, level="WARNING"):
                    manager = ingest.CourseIngestManager(self.context)
                self.assertTrue(manager._worker.is_alive())
                self.assertEqual(json.loads(path.read_text()), {**historical, "status": "interrupted"})
                self.assertEqual(manager.jobs, {})
                for damaged, raw in originals.items():
                    self.assertEqual(damaged.read_bytes(), raw)

    def test_submit_and_cancel_accept_corrupt_pipeline_without_rewriting_it(self):
        from tools.test_studyone_phase2a import Phase2A
        for raw in (b'{broken', b'[]', b'{"windows":[]}'):
            with self.subTest(raw=raw):
                fixture = Phase2A()
                fixture.setUp()
                self.addCleanup(fixture.doCleanups)
                manager = ingest.CourseIngestManager(fixture.context)
                pdf = fixture.pdf()["asset_id"]
                state = fixture.track.lecture("target-lecture") / "pipeline_state.json"
                ws.atomic_json(state, {})
                state.write_bytes(raw)
                entered, release = threading.Event(), threading.Event()
                def build(run, row):
                    entered.set()
                    if not release.wait(4):
                        raise AssertionError("test did not release worker")
                with patch.object(ingest, "_build", side_effect=build), \
                     self.assertLogs(ingest.__name__, level="WARNING"):
                    try:
                        result = manager.submit(fixture.track, {"lec_id": "target-lecture", "title": "Test",
                            "mode": "slides_only", "pdf_asset_id": pdf}, fixture.config)
                        self.assertEqual(result["status"], "queued")
                        self.assertEqual(result["pipeline"], {})
                        self.assertTrue(entered.wait(2))
                        cancelled = manager.cancel(fixture.track, "target-lecture")
                        self.assertEqual(cancelled["status"], "cancelling")
                        self.assertEqual(cancelled["pipeline"], {})
                    finally:
                        release.set()
                        with manager.changed:
                            self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=3))
                self.assertTrue(manager._worker.is_alive())
                self.assertEqual(state.read_bytes(), raw)
                self.assertEqual(manager.status(fixture.track, "target-lecture")["status"], "cancelled")

    def test_worker_survives_error_reporting_and_cancel_cleanup_failures(self):
        for mode in ("manifest", "cancel", "state", "writefail"):
            with self.subTest(mode=mode):
                bad = self.manifest("bad-" + mode)
                good = self.manifest("good-" + mode)
                manager = ingest.CourseIngestManager(self.context)
                finished = threading.Event()
                track = SimpleNamespace(track_id="track-a", lecture=lambda lecture: bad.parent if lecture.startswith("bad") else good.parent)
                bad_run = ingest.Run(track, "bad-" + mode, {}, threading.Event())
                good_run = ingest.Run(track, "good-" + mode, {}, threading.Event())
                actual_write = ingest.atomic_json
                def write(path, data):
                    if mode == "writefail" and path == bad and data.get("status") == "failed":
                        raise PermissionError(SECRET)
                    return actual_write(path, data)
                def build(run, row):
                    if run is bad_run:
                        if mode in ("manifest", "cancel"):
                            bad.write_bytes(b'{damaged while building')
                        if mode == "state":
                            (bad.parent / "pipeline_state.json").write_bytes(b'[]')
                        if mode == "cancel":
                            run.cancelled.set()
                        raise RuntimeError(SECRET)
                    self.assertIs(llm._TASK_CANCEL.get(), good_run.cancelled)
                    actual_write(good, {**row, "status": "draft_ready"})
                    finished.set()
                with patch.object(ingest, "_build", side_effect=build), \
                     patch.object(ingest, "atomic_json", side_effect=write), \
                     self.assertLogs(ingest.__name__, level="WARNING") as logs:
                    with manager.changed:
                        for run in (bad_run, good_run):
                            manager.jobs[(track.track_id, run.lecture)] = run
                            manager.pending.append(run)
                        manager.changed.notify_all()
                        self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=4))
                self.assertTrue(finished.is_set())
                self.assertTrue(manager._worker.is_alive())
                self.assertEqual(json.loads(good.read_text())["status"], "draft_ready")
                if mode in ("manifest", "cancel"):
                    self.assertEqual(bad.read_bytes(), b'{damaged while building')
                if mode == "state":
                    self.assertEqual((bad.parent / "pipeline_state.json").read_bytes(), b'[]')
                    self.assertEqual(json.loads(bad.read_text())["status"], "failed")
                self.assertNotIn("Alice", " ".join(logs.output))
                self.assertNotIn("private-token", " ".join(logs.output))


class StreamResponse:
    def __init__(self, lines, error=None):
        self.lines, self.error = lines, error

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def __iter__(self):
        yield from self.lines
        if self.error:
            raise self.error


def event(content="", finish=None):
    return b'data: ' + json.dumps({"choices": [{"delta": {"content": content}, "finish_reason": finish}]}).encode() + b'\n'


class Handler:
    def __init__(self):
        self.wfile = io.BytesIO()
        self.connection = SimpleNamespace(settimeout=lambda value: None)

    def local_study(self):
        return True

    def send_json(self, data, code=200):
        return data, code

    def send_response(self, code):
        pass

    def send_header(self, *args):
        pass

    def end_headers(self):
        pass


class DiscussionCompletionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        token = ws.ACTIVE.set(None)
        self.addCleanup(ws.ACTIVE.reset, token)
        replace = patch.object(store, "STORE_DIR", temp.name)
        replace.start()
        self.addCleanup(replace.stop)
        self.sha = "a" * 64
        store.save(self.sha, {"asks": [], "notes": [], "discussion_sessions": {}})

    def send(self, response):
        handler = Handler()
        parsed = {"paras": [{"i": 0, "text": "original source", "page": 1}]}
        with patch.object(server, "paper_sha", return_value=(self.sha, "unused.pdf", "unused.pdf")), \
             patch.object(server, "reader_parse", return_value=parsed), \
             patch.object(llm, "config", return_value=CFG), patch.object(llm, "retrieve", return_value=[]), \
             patch.object(llm, "_open", return_value=response), \
             patch.object(discussion, "schedule_title") as title:
            discussion.handle(handler, {"action": "send", "question": "explain"})
        return [json.loads(line) for line in handler.wfile.getvalue().splitlines()], title

    def test_eof_without_completion_never_persists_partial_answer(self):
        events, title = self.send(StreamResponse([event("partial")]))
        book = store.load(self.sha)
        self.assertEqual(book["asks"], [])
        self.assertTrue(all(not row["messages"] for row in book["discussion_sessions"].values()))
        self.assertTrue(any(e.get("incomplete") for e in events))
        self.assertFalse(any("record" in e for e in events))
        self.assertTrue(any(e.get("delta") == "partial" for e in events))
        title.assert_not_called()

    def test_read_timeout_and_truncated_finish_do_not_persist(self):
        for response in (StreamResponse([event("partial")], TimeoutError(SECRET)),
                         StreamResponse([event("partial", "length")]),
                         StreamResponse([event("partial", "content_filter")]),
                         StreamResponse([event("partial")], http.client.IncompleteRead(b"tail")),
                         StreamResponse([event("partial"), b'data: {broken\n'])):
            with self.subTest(response=response):
                events, title = self.send(response)
                self.assertEqual(store.load(self.sha)["asks"], [])
                self.assertTrue(any(e.get("incomplete") for e in events))
                self.assertNotIn("private-token", json.dumps(events))
                title.assert_not_called()

    def test_explicit_error_then_done_never_saves_partial_or_exposes_error_body(self):
        failure = b'data: ' + json.dumps({"error": {"message": SECRET}}).encode() + b'\n'
        events, title = self.send(StreamResponse([event("partial"), failure, b'data: [DONE]\n']))
        book = store.load(self.sha)
        self.assertEqual(book["asks"], [])
        self.assertTrue(all(not row["messages"] for row in book["discussion_sessions"].values()))
        self.assertTrue(any(row.get("incomplete") for row in events))
        self.assertFalse(any("record" in row for row in events))
        self.assertNotIn("private-token", json.dumps(events))
        title.assert_not_called()

    def test_stop_or_done_allows_complete_answer_to_be_saved(self):
        for lines in ([event("complete #0", "stop")], [event("complete #0"), b'data: [DONE]\n']):
            with self.subTest(lines=lines):
                store.save(self.sha, {"asks": [], "notes": [], "discussion_sessions": {}})
                events, title = self.send(StreamResponse(lines))
                self.assertEqual([r["a"] for r in store.load(self.sha)["asks"]], ["complete #0"])
                self.assertTrue(any("record" in e for e in events))
                title.assert_called_once()


class BusinessRetrySafetyTests(unittest.TestCase):
    def parsed(self):
        return {"title": "Test", "file": "test.pdf", "pages": 1,
                "paras": [{"i": 0, "page": 1, "kind": "body", "text": "Original evidence."}]}

    def test_three_business_entrypoints_propagate_unknown_without_retry(self):
        for name in ("map", "summary", "annotation"):
            with self.subTest(name=name):
                unknown = llm.ModelResultUnknown()
                with patch.object(llm, "config", return_value=CFG), \
                     patch.object(llm, "chat", side_effect=unknown) as model:
                    with self.assertRaises(llm.ModelResultUnknown) as raised:
                        if name == "map":
                            llm._map_notes(self.parsed(), 10000)
                        elif name == "summary":
                            llm.jump1(self.parsed(), budget_override=10000)
                        else:
                            llm.annotate_batch(self.parsed(), [0])
                self.assertIs(raised.exception, unknown)
                self.assertEqual(model.call_count, 1)

    def test_unknown_on_map_retry_is_not_swallowed_or_followed_by_another_chunk(self):
        parsed = self.parsed()
        parsed["paras"].append({"i": 1, "page": 1, "kind": "body", "text": "Second evidence."})
        unknown = llm.ModelResultUnknown()
        with patch.object(llm, "MAP_CHUNK", 1), \
             patch.object(llm, "chat", side_effect=[("not-json", {}), unknown]) as model:
            with self.assertRaises(llm.ModelResultUnknown):
                llm._map_notes(parsed, 10000)
        self.assertEqual(model.call_count, 2)

    def test_known_completed_invalid_json_still_allows_retry(self):
        with patch.object(llm, "chat", side_effect=[("not-json", {}), ('{"points":[],"numbers":[],"terms":[]}', {})]) as model:
            notes, _, _ = llm._map_notes(self.parsed(), 10000)
        self.assertEqual(model.call_count, 2)
        self.assertFalse(notes[0].get("failed"))


class PostReplaySafetyTests(unittest.TestCase):
    def setUp(self):
        self.direct, self.proxy = Mock(), Mock()
        for name, value in (("_OPENER_DIRECT", self.direct), ("_OPENER_SYS", self.proxy)):
            replace = patch.object(llm, name, value)
            replace.start()
            self.addCleanup(replace.stop)
        for name, value in (("_has_system_proxy", True), ("_use_system_proxy", False)):
            replace = patch.object(llm, name, return_value=value)
            replace.start()
            self.addCleanup(replace.stop)

    def response(self, read_error=None):
        response = Mock()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        payload = json.dumps({"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]}).encode()
        response.read = Mock(side_effect=read_error, return_value=payload)
        return response

    def test_post_header_timeout_and_ambiguous_disconnect_send_only_once(self):
        for error in (TimeoutError(SECRET), urllib.error.URLError(TimeoutError(SECRET)),
                      ConnectionResetError(SECRET), http.client.RemoteDisconnected(SECRET),
                      urllib.error.URLError("ambiguous failure")):
            with self.subTest(error=error):
                self.direct.reset_mock()
                self.proxy.reset_mock()
                self.direct.open.side_effect = error
                with self.assertRaises(llm.ModelResultUnknown) as raised:
                    llm.chat([], cfg=CFG)
                self.assertNotIn("private-token", str(raised.exception))
                self.assertEqual(self.direct.open.call_count, 1)
                self.proxy.open.assert_not_called()

    def test_post_body_read_timeout_send_only_once(self):
        for error in (TimeoutError(SECRET), http.client.IncompleteRead(b'partial'),
                      urllib.error.URLError(ConnectionRefusedError(errno.ECONNREFUSED, "after headers"))):
            with self.subTest(error=error):
                self.direct.reset_mock()
                self.direct.open.return_value = self.response(error)
                with self.assertRaises(llm.ModelResultUnknown):
                    llm.chat([], cfg=CFG)
                self.assertEqual(self.direct.open.call_count, 1)
                self.proxy.open.assert_not_called()

    def test_dns_or_connection_refused_can_use_fallback(self):
        for error in (urllib.error.URLError(socket.gaierror(socket.EAI_NONAME, "DNS failed")),
                      urllib.error.URLError(ConnectionRefusedError(errno.ECONNREFUSED, "refused"))):
            with self.subTest(error=error):
                self.direct.reset_mock()
                self.proxy.reset_mock()
                self.direct.open.side_effect = error
                self.proxy.open.return_value = self.response()
                self.assertEqual(llm.chat([], cfg=CFG)[0], "ok")
                self.assertEqual(self.direct.open.call_count, 1)
                self.assertEqual(self.proxy.open.call_count, 1)

    def test_http_error_is_not_replayed(self):
        self.direct.open.side_effect = urllib.error.HTTPError(CFG["base"], 429, "busy", {}, io.BytesIO(b'busy'))
        with self.assertRaises(RuntimeError):
            llm.chat([], cfg=CFG)
        self.assertEqual(self.direct.open.call_count, 1)
        self.proxy.open.assert_not_called()

    def test_http_error_body_read_failure_raises_unknown_and_blocks_business_retry(self):
        def make_http_error(read_error):
            fp = Mock()
            fp.read = Mock(side_effect=read_error)
            return urllib.error.HTTPError(CFG["base"], 502, "bad gateway", {}, fp)

        for error in (TimeoutError(SECRET), http.client.IncompleteRead(b'partial')):
            with self.subTest(error=error):
                self.direct.reset_mock()
                self.proxy.reset_mock()
                self.direct.open.side_effect = make_http_error(error)
                with self.assertRaises(llm.ModelResultUnknown) as raised:
                    llm.chat([], cfg=CFG)
                self.assertNotIn("private-token", str(raised.exception))
                self.assertEqual(self.direct.open.call_count, 1)
                self.proxy.open.assert_not_called()

        parsed = {"title": "Test", "file": "test.pdf", "pages": 1,
                  "paras": [{"i": 0, "page": 1, "kind": "body", "text": "Original evidence."}]}
        for name in ("map", "summary", "annotation"):
            with self.subTest(entrypoint=name):
                self.direct.reset_mock()
                self.proxy.reset_mock()
                self.direct.open.side_effect = make_http_error(TimeoutError(SECRET))
                with patch.object(llm, "config", return_value=CFG):
                    with self.assertRaises(llm.ModelResultUnknown):
                        if name == "map":
                            llm._map_notes(parsed, 10000)
                        elif name == "summary":
                            llm.jump1(parsed, budget_override=10000)
                        else:
                            llm.annotate_batch(parsed, [0])
                self.assertEqual(self.direct.open.call_count, 1)
                self.proxy.open.assert_not_called()

    def test_redirect_followed_by_dns_failure_is_not_replayed(self):
        def redirect_failure(req, **kwargs):
            req.redirect_dict = {"https://redirect.invalid": 1}
            raise urllib.error.URLError(socket.gaierror(socket.EAI_NONAME, "DNS failed after response"))
        self.direct.open.side_effect = redirect_failure
        with self.assertRaises(llm.ModelResultUnknown):
            llm.chat([], cfg=CFG)
        self.proxy.open.assert_not_called()

    def test_get_retains_existing_fallback(self):
        self.direct.open.side_effect = TimeoutError("GET timeout")
        self.proxy.open.return_value = "response"
        self.assertEqual(llm._open(urllib.request.Request("https://example.invalid/status"), 1), "response")
        self.proxy.open.assert_called_once()


if __name__ == "__main__":
    unittest.main()
