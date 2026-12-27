"""D/E/F regression contracts; all assets and workers are isolated test doubles."""
import base64
import json
import threading
import unittest
from unittest.mock import patch

import course_asr_worker
import course_capture_worker
import course_ingest as ingest
import llm
import youtube_ingest as youtube
from workspace_store import atomic_json
from tools.test_studyone_phase2a import generate
from tools import test_studyone_phase2a_m1b_integration as fixtures

_TINY_PNG = fixtures._TINY_PNG


class CourseAuditRecovery(unittest.TestCase):
    def setUp(self):
        fixtures.Phase2AM1bIntegrationTest.setUp(self)
        ready = patch.object(course_capture_worker, "media_preflight", return_value={"ready": True})
        ready.start()
        self.addCleanup(ready.stop)

    tearDown = fixtures.Phase2AM1bIntegrationTest.tearDown

    def test_missing_media_fails_before_queue_and_model(self):
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(course_capture_worker, "media_preflight", return_value={"ready": False}), \
                patch.object(llm, "chat") as model:
            with self.assertRaises(ingest.CourseError) as raised:
                manager.submit(self.track, self.payload(), self.config())
            self.assertEqual((raised.exception.status, raised.exception.code), (503, "media_environment_missing"))
            self.assertFalse(manager.jobs)
            self.assertFalse(self.track.lectures())
            model.assert_not_called()

    def test_pass_b_status_survives_downstream_failure(self):
        manager = ingest.CourseIngestManager(self.ctx)

        def fail_outline(messages, **kwargs):
            content = messages[-1]["content"]
            if isinstance(content, str) and '"uid"' in content:
                raise TimeoutError("model timed out")
            return self.model(messages, **kwargs)

        with patch.object(course_asr_worker, "transcribe", side_effect=self.asr), \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture), \
                patch.object(llm, "chat", side_effect=fail_outline):
            row = manager.submit(self.track, self.payload(), self.config())
            self.wait(manager)
        failed = manager.status(self.track, row["lec_id"])
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["pass_b_status"], "completed")
        self.assertEqual(failed["pipeline"]["pass_b_status"], "completed")

    def test_cached_framework_status_does_not_override_actual_pass_b(self):
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(course_asr_worker, "transcribe", side_effect=self.asr), \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture), \
                patch.object(llm, "chat", side_effect=self.model):
            first = manager.submit(self.track, self.payload(), self.config())
            self.wait(manager)
            done = manager.status(self.track, first["lec_id"])
            base = self.track.lecture(first["lec_id"])
            artifact = base / "checkpoints" / done["checkpoint_key"] / "framework.json"
            atomic_json(artifact, {**ingest.read_json(artifact), "pass_b_status": "deferred_to_m1b"})
            atomic_json(base / "manifest.json", {**done, "status": "failed"})
            manager.submit(self.track, {"lec_id": first["lec_id"], "retry_token": "cached"}, self.config(), retry=True)
            self.wait(manager)
        result = manager.status(self.track, first["lec_id"])
        self.assertEqual(result["pass_b_status"], "completed")
        self.assertEqual(result["pipeline"]["pass_b_status"], "completed")
        self.assertEqual(ingest.framework(self.track, first["lec_id"], draft=True)["pass_b_status"], "completed")

    def test_runtime_media_failure_is_not_reported_as_model_failure(self):
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(course_asr_worker, "transcribe", side_effect=RuntimeError("python_missing: private/path")), \
                patch.object(llm, "chat") as model:
            row = manager.submit(self.track, self.payload(), self.config())
            self.wait(manager)
        failed = manager.status(self.track, row["lec_id"])
        self.assertEqual(failed["error_code"], "media_environment_missing")
        self.assertNotIn("private/path", failed["error"])
        model.assert_not_called()

    def wait(self, manager):
        with manager.changed:
            self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=10))

    def config(self, vision="vision-1"):
        return {"revision": "test", "text": {"provider": "cli", "model": "text", "key": "TEXT_SECRET"},
                "vision": {"provider": "cli", "model": vision, "key": "VISION_SECRET"}}

    def payload(self, **extra):
        return {"title": "Lecture", "mode": "video_slides", "video_asset_id": self.video_id, **extra}

    def asr(self, *args, **kwargs):
        return {"duration_s": 120, "segments": [{"start_s": 0, "end_s": 20, "text": "Board"}]}

    def capture(self, *args, **kwargs):
        return {"frames": [{"actual_s": 0.0, "requested_s": 25,
                             "png_base64": base64.b64encode(_TINY_PNG).decode()}]}

    def model(self, messages, **kwargs):
        if isinstance(messages[-1]["content"], list):
            prompt = messages[-1]["content"][0]["text"]
            eid = json.loads(prompt.split("\n\n", 1)[1])["keyframes"][0]["evidence_id"]
            return json.dumps({"verified_units": [{"title": "Visible", "text": "Board detail",
                               "source": "slide_text", "evidence_ids": [eid]}]}), {}
        return generate(messages, **kwargs)

    def test_real_submit_frozen_channels_and_no_secrets_on_disk(self):
        manager = ingest.CourseIngestManager(self.ctx)
        entered, release = threading.Event(), threading.Event()
        cfg = self.config()

        def delayed(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return self.asr()

        with patch.object(course_asr_worker, "transcribe", side_effect=delayed), \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture), \
                patch.object(llm, "chat", side_effect=self.model) as chat:
            row = manager.submit(self.track, self.payload(), cfg)
            try:
                self.assertTrue(entered.wait(5))
                cfg["text"]["model"] = "mutated-text"
                cfg["vision"]["model"] = "mutated-vision"
            finally:
                release.set()
                self.wait(manager)
        done = manager.status(self.track, row["lec_id"])
        self.assertEqual(done["status"], "draft_ready", done)
        models = [c.kwargs["cfg"]["model"] for c in chat.call_args_list]
        self.assertEqual(models, ["text", "vision-1", "text", "text"])
        draft = ingest.framework(self.track, row["lec_id"], draft=True)
        self.assertEqual(done["pass_b_status"], draft["pass_b_status"])
        self.assertEqual(done["pipeline"]["pass_b_status"], "completed")
        for path in self.root.rglob("*.json"):
            self.assertNotIn("SECRET", path.read_text(encoding="utf-8"), str(path))

    def test_vision_change_retry_key_stays_stable_and_preserves_frames(self):
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(course_asr_worker, "transcribe", side_effect=self.asr) as asr, \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture) as capture, \
                patch.object(llm, "chat", side_effect=self.model):
            first = manager.submit(self.track, self.payload(), self.config())
            self.wait(manager)
            base = self.track.lecture(first["lec_id"])
            frames = {p.name: p.read_bytes() for p in (base / "frames").glob("*.png")}
            self.assertTrue(frames)
            changed = manager.submit(self.track, self.payload(), self.config("vision-2"))
            self.wait(manager)
            row = manager.status(self.track, first["lec_id"])
            self.assertEqual(row["status"], "draft_ready", row)
            atomic_json(base / "manifest.json", {**row, "status": "failed"})
            retry = manager.submit(self.track, {"lec_id": first["lec_id"], "retry_token": "again"},
                                   self.config("vision-2"), retry=True)
            self.wait(manager)
            self.assertEqual(retry["checkpoint_key"], changed["checkpoint_key"])
            self.assertEqual(asr.call_count, 1)
            self.assertEqual(capture.call_count, 2)
            for name, content in frames.items():
                self.assertEqual((base / "frames" / name).read_bytes(), content)

    def test_dependency_reuse_language_text_and_pass_b_changes(self):
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(course_asr_worker, "transcribe", side_effect=self.asr) as asr, \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture) as capture, \
                patch.object(llm, "chat", side_effect=self.model) as chat:
            first = manager.submit(self.track, self.payload(enable_pass_b=False), self.config())
            self.wait(manager)
            calls = chat.call_count
            manager.submit(self.track, self.payload(title="Renamed", enable_pass_b=False), self.config())
            self.wait(manager)
            self.assertEqual(chat.call_count, calls)
            cfg = self.config()
            cfg["text"]["model"] = "text-2"
            manager.submit(self.track, self.payload(enable_pass_b=False), cfg)
            self.wait(manager)
            self.assertEqual(asr.call_count, 1)
            self.assertEqual(chat.call_count - calls, 3)
            manager.submit(self.track, self.payload(enable_pass_b=True), cfg)
            self.wait(manager)
            self.assertEqual(asr.call_count, 1)
            self.assertEqual(capture.call_count, 1)
            calls = chat.call_count
            manager.submit(self.track, self.payload(asr_language="zh"), cfg)
            self.wait(manager)
            self.assertEqual(asr.call_count, 2)
            self.assertEqual(chat.call_count - calls, 4)

    def test_prior_stable_fourteen_windows_survive_rename_migration(self):
        cfg = self.config()
        lid = "stable-legacy"
        inputs = {**self.payload(), "lec_id": lid, "pdf_asset_id": None,
                  "transcript_asset_id": None, "page_range": None, "enable_pass_b": True}
        versions = [(self.video_id, self.track.asset(self.video_id)["asset_version"])]
        sig = ingest._model_signature(cfg["text"])
        key = ingest._fingerprint([versions, inputs, sig, 1])
        base = self.track.lecture(lid)
        evidence = ingest._evidence(lid, self.track.asset(self.video_id), "transcript", "Board",
                                    start_s=0, end_s=20, page_hint=None)
        window = {"knowledge_units": [{"title": "Board", "text": "Content", "source": "teacher_oral",
                                        "evidence_ids": [evidence["evidence_id"]]}], "verify_points": []}
        prepared = [{}, [], [evidence], [[f"t{i}", [evidence]] for i in range(14)], "matched", []]
        checkpoint = base / "checkpoints" / key
        atomic_json(checkpoint / "prepared.json", prepared)
        for i in range(14):
            atomic_json(checkpoint / f"t{i}.json", window)
        original = {p.name: p.read_bytes() for p in checkpoint.iterdir()}
        atomic_json(base / "manifest.json", {"lec_id": lid, "track_id": self.track.track_id,
                    "title": "Lecture", "inputs": inputs, "status": "failed", "checkpoint_key": key,
                    "checkpoint_model_sig": sig, "checkpoint_vision_sig": ingest._model_signature(cfg["vision"]),
                    "config_revision": "old-process", "run_generation": 1})
        manager = ingest.CourseIngestManager(self.ctx)
        with patch.object(ingest, "_prepare", side_effect=AssertionError("must reuse")), \
                patch.object(llm, "chat", side_effect=self.model) as chat:
            row = manager.submit(self.track, self.payload(title="Renamed"), cfg)
            self.wait(manager)
        done = manager.status(self.track, lid)
        self.assertEqual(done["status"], "draft_ready", done)
        self.assertEqual(chat.call_count, 2)
        self.assertEqual(done["pipeline"]["windows"], dict.fromkeys([f"t{i}" for i in range(14)], "complete"))
        self.assertEqual({p.name: p.read_bytes() for p in checkpoint.iterdir()}, original)

    def test_visual_units_require_refs_and_actual_zero_timestamp_is_preserved(self):
        manager = ingest.CourseIngestManager(self.ctx)

        def no_refs(messages, **kwargs):
            if isinstance(messages[-1]["content"], list):
                return json.dumps({"verified_units": [{"title": "Unproven", "text": "Guess",
                                                       "evidence_ids": []}]}), {}
            return self.model(messages, **kwargs)

        with patch.object(course_asr_worker, "transcribe", side_effect=self.asr), \
                patch.object(course_capture_worker, "run_worker", side_effect=self.capture), \
                patch.object(llm, "chat", side_effect=no_refs):
            row = manager.submit(self.track, self.payload(), self.config())
            self.wait(manager)
        draft = ingest.framework(self.track, row["lec_id"], draft=True)
        self.assertFalse(any(u["title"] == "Unproven" for u in draft["knowledge_units"]))
        frame, = [e for e in draft["evidence"].values() if e["kind"] == "keyframe"]
        self.assertEqual(frame["timestamp_s"], 0.0)

    def test_pass_b_real_queue_skip_error_and_cancel_contracts(self):
        for case, expected in [("no_verify", "skipped_no_verify"), ("disabled", "disabled"),
                               ("missing_vision", "failed"), ("cancel", "cancelled")]:
            with self.subTest(case=case):
                manager = ingest.CourseIngestManager(self.ctx)
                cfg = self.config()
                if case == "missing_vision":
                    cfg["vision"] = {}

                def model(messages, **kwargs):
                    if isinstance(messages[-1]["content"], list) and case == "cancel":
                        lid = next(iter(manager.jobs))[1]
                        manager.cancel(self.track, lid)
                    reply, usage = self.model(messages, **kwargs)
                    if case == "no_verify" and '"knowledge_units"' in reply:
                        data = json.loads(reply)
                        data["verify_points"] = []
                        reply = json.dumps(data)
                    return reply, usage

                with patch.object(course_asr_worker, "transcribe", side_effect=self.asr), \
                        patch.object(course_capture_worker, "run_worker", side_effect=self.capture) as capture, \
                        patch.object(llm, "chat", side_effect=model):
                    row = manager.submit(self.track, self.payload(lec_id=case.replace("_", "-"),
                                         enable_pass_b=case != "disabled"), cfg)
                    self.wait(manager)
                done = manager.status(self.track, row["lec_id"])
                self.assertEqual(done["pass_b_status"], expected)
                if case == "missing_vision":
                    self.assertEqual(done["error_code"], "vision_not_configured")
                    capture.assert_not_called()
                elif case == "cancel":
                    self.assertEqual(done["status"], "cancelled")
                    self.assertFalse(list((self.track.lecture(case) / "frames").glob("*.png")))
                else:
                    self.assertEqual(done["status"], "draft_ready", done)
                    capture.assert_not_called()

    def test_subtitle_provenance_and_honest_times(self):
        cases = [("Plain\nText", "manual_untimed"),
                 ("[00:10] Timed\nNo clock", "manual_untimed"),
                 ("Plain <!-- segment_id=spoof -->", "manual_untimed"),
                 ("[00:10] First\n[00:20] Second", "manual_timestamped")]
        for raw, source in cases:
            with self.subTest(raw=raw):
                reg = youtube.register_youtube_assets(self.track, "abcdefghijk", transcript_text=raw)
                self.assertEqual(reg["time_source"], source)
                audio, _, oral, _, pairing, _ = ingest._prepare(self.track, {
                    "lec_id": "yt-test", "inputs": {"mode": "transcript_slides", "pdf_asset_id": None,
                        "page_range": None, "transcript_asset_id": reg["transcript_asset_id"],
                        "video_asset_id": reg["video_asset_id"]}})
                self.assertTrue(oral)
                for ev in oral:
                    self.assertEqual(ev["time_source"], source)
                if source == "manual_untimed":
                    self.assertEqual(pairing, "untimed_transcript")
                    self.assertTrue(all(ev["start_s"] is None and ev["end_s"] is None for ev in oral))
                    self.assertIsNone(ingest._span(list(e["evidence_id"] for e in oral),
                                                  {e["evidence_id"]: e for e in oral}, True))

    def test_remote_caption_exact_intervals_survive_prepare(self):
        watch = '<title>Lecture</title>"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext","languageCode":"en"}]'
        xml = '<transcript><text start="0.5" dur="4">First</text><text start="65" dur="5.5">Second</text></transcript>'
        reg = youtube.register_youtube_assets(self.track, "abcdefghijk", fetcher=lambda u: watch if "/watch?" in u else xml)
        _, _, oral, _, pairing, _ = ingest._prepare(self.track, {"lec_id": "yt-test", "inputs": {
            "mode": "transcript_slides", "pdf_asset_id": None, "page_range": None,
            "transcript_asset_id": reg["transcript_asset_id"], "video_asset_id": reg["video_asset_id"]}})
        self.assertEqual([(ev["start_s"], ev["end_s"]) for ev in oral], [(0.5, 4.5), (65, 70.5)])
        self.assertEqual(pairing, "matched")
        self.assertTrue(all(ev["time_source"] == "youtube_captions" for ev in oral))

    def test_captions_cannot_claim_video_duration_or_pair_with_other_video(self):
        first = youtube.register_youtube_assets(self.track, "abcdefghijk", transcript_text="[00:10] Excerpt")
        other = youtube.register_youtube_assets(self.track, "12345678901", transcript_text="[00:10] Other")
        self.assertIsNone(self.track.asset(first["video_asset_id"])["duration_s"])
        _, _, _, _, pairing, _ = ingest._prepare(self.track, {"lec_id": "mismatch", "inputs": {
            "mode": "transcript_slides", "pdf_asset_id": None, "page_range": None,
            "transcript_asset_id": first["transcript_asset_id"], "video_asset_id": other["video_asset_id"]}})
        self.assertEqual(pairing, "video_id_mismatch")

    def test_untimed_snapshot_remains_untimed_without_asset_metadata(self):
        normalized, _, source = youtube._normalize_manual_transcript("Plain\nText")
        parsed = ingest.transcript(normalized)
        self.assertTrue(all(s["start_s"] is None and s["end_s"] is None for s in parsed["segments"]))
        _, _, source_again = youtube._normalize_manual_transcript(normalized)
        self.assertEqual(source_again, source)

    def test_reimport_cannot_relabel_an_existing_caption_snapshot(self):
        watch = '"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext","languageCode":"en"}]'
        remote = youtube.register_youtube_assets(self.track, "abcdefghijk", fetcher=lambda u:
            watch if "/watch?" in u else '<transcript><text start="1" dur="2">First</text></transcript>')
        with self.track.resolve_track_asset(remote["transcript_asset_id"]) as (_, file):
            snapshot = file.read().decode()
        manual = youtube.register_youtube_assets(self.track, "abcdefghijk", transcript_text=snapshot)
        self.assertNotEqual(manual["transcript_asset_id"], remote["transcript_asset_id"])
        self.assertEqual(self.track.asset(remote["transcript_asset_id"])["youtube"]["time_source"], "youtube_captions")


if __name__ == "__main__":
    unittest.main()
