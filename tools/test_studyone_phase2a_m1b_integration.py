"""Integration tests for Phase 2A-M1b Mode A ASR and Pass B keyframe visual verification."""

import base64
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import course_asr_worker
import course_capture_worker
import course_ingest
import course_tracks
import llm
import workspace_store

# Minimal valid 1x1 transparent PNG
_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)


class Phase2AM1bIntegrationTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name).resolve()
        self.ctx = workspace_store.WorkspaceContext("code", self.root)
        info = course_tracks.CourseTrack.create(self.ctx, {"track_id": "m1b-course", "title": "M1b Course"})
        self.track = course_tracks.CourseTrack(self.ctx, info["track_id"])

        # Seed a dummy local upload video asset directly into the track
        vid_id = "a" * 32
        blob = self.track.blob_path(vid_id)
        blob.parent.mkdir(parents=True, exist_ok=True)
        blob.write_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
        workspace_store.atomic_json(self.track.state / "assets.json", {
            vid_id: {
                "asset_id": vid_id,
                "track_id": self.track.track_id,
                "kind": "video",
                "source_type": "upload",
                "display_name": "lec01.mp4",
                "size_bytes": 24,
                "duration_s": 120.0,
                "browser_playable": True,
                "video_codec": "avc1",
                "audio_codec": "mp4a",
                "asset_version": "sha256:dummy",
                "status": "ready",
                "created_at": 1700000000.0,
            }
        })
        self.video_id = vid_id

    def tearDown(self):
        self._tmp.cleanup()

    def test_mode_a_prepare_uses_asr_worker_and_caches_checkpoint(self):
        calls = []

        def fake_transcribe(file, *, cancel=None, timeout=7200, language=None, **kwargs):
            self.assertFalse(file.writable())
            calls.append(language)
            return {
                "ok": True,
                "language": "en",
                "duration_s": 120.0,
                "segments": [
                    {"start_s": 0.0, "end_s": 18.0, "text": "Today we introduce polymorphism."},
                    {"start_s": 18.0, "end_s": 42.0, "text": "Dynamic dispatch resolves overridden methods."},
                ],
            }

        row = {
            "lec_id": "lec-mode-a",
            "checkpoint_key": "ck-1",
            "inputs": {
                "mode": "video_slides",
                "pdf_asset_id": None,
                "transcript_asset_id": None,
                "video_asset_id": self.video_id,
                "page_range": None,
                "asr_language": "en",
            },
        }
        checkpoints = self.track.lecture("lec-mode-a") / "checkpoints" / "ck-1"
        checkpoints.mkdir(parents=True, exist_ok=True)
        with patch.object(course_asr_worker, "transcribe", side_effect=fake_transcribe):
            audio, slides, oral, windows, pairing, _notes = course_ingest._prepare(
                self.track, row, cancel=threading.Event(), checkpoints=checkpoints
            )
            self.assertEqual(len(calls), 1)
            self.assertEqual(slides, [])
            self.assertEqual(len(oral), 2)
            self.assertEqual(len(windows), 1)
            self.assertEqual(pairing, "matched")
            self.assertAlmostEqual(audio["material_end"], 120.0)

            # Second call hits cached asr_transcript.json without re-invoking GPU ASR
            _a2, _s2, oral2, _w2, _p2, _n2 = course_ingest._prepare(
                self.track, row, cancel=threading.Event(), checkpoints=checkpoints
            )
            self.assertEqual(len(calls), 1)
            self.assertEqual(len(oral2), 2)

    def test_pass_b_captures_keyframes_and_runs_vision_verification(self):
        base = self.track.lecture("lec-pass-b")
        checkpoints = base / "checkpoints" / "ck-b"
        checkpoints.mkdir(parents=True, exist_ok=True)
        status_path = base / "pipeline_state.json"
        status = {"checkpoint_key": "ck-b", "windows": {}}
        evidence = {
            "lec-pass-b:tr:1": {
                "evidence_id": "lec-pass-b:tr:1",
                "kind": "transcript",
                "start_s": 25.0,
                "end_s": 40.0,
                "text": "Look at the whiteboard diagram.",
            }
        }
        units = [{"title": "Intro", "text": "Base", "source": "teacher_oral", "evidence_ids": ["lec-pass-b:tr:1"]}]
        verify = [{"text": "Whiteboard diagram details", "evidence_ids": ["lec-pass-b:tr:1"]}]

        class DummyRun:
            track = self.track
            lecture = "lec-pass-b"
            cancelled = threading.Event()
            config = {"model": "m"}
            vision_config = {"model": "v"}

        row = {"inputs": {"video_asset_id": self.video_id, "enable_pass_b": True}}

        def fake_capture(file, request, *, cancel=None, timeout=180, **kwargs):
            self.assertFalse(file.writable())
            self.assertEqual(request["timestamps"], [25.0])
            return {
                "ok": True,
                "duration_s": 120.0,
                "frames": [
                    {"requested_s": 25.0, "actual_s": 25.2, "png_base64": base64.b64encode(_TINY_PNG).decode("ascii")}
                ],
            }

        def fake_vision_chat(messages, **kwargs):
            self.assertEqual(kwargs.get("cfg"), {"model": "v"})
            payload = json.loads(messages[-1]["content"][0]["text"].split("\n\n", 1)[1])
            frame_id = payload["keyframes"][0]["evidence_id"]
            return json.dumps({
                "verified_units": [{
                    "title": "Whiteboard Stack Layout",
                    "text": "Stack grows downward with top pointer.",
                    "source": "slide_text",
                    "evidence_ids": [frame_id],
                }]
            }), {}

        with patch.object(course_capture_worker, "run_worker", side_effect=fake_capture), \
             patch.object(llm, "chat", side_effect=fake_vision_chat):
            result = course_ingest._run_pass_b(
                DummyRun(), row, base, checkpoints, status_path, status, evidence, units, verify
            )
        self.assertEqual(result, "completed")
        frame, = [ev for ev in evidence.values() if ev["kind"] == "keyframe"]
        self.assertIn(frame["frame_version"], frame["evidence_id"])
        self.assertEqual((base / "frames" / frame["frame_name"]).read_bytes(), _TINY_PNG)
        self.assertEqual(len(units), 2)
        self.assertEqual(units[1]["title"], "Whiteboard Stack Layout")

        # Disabled toggle cleanly skips Pass B
        disabled_row = {"inputs": {"video_asset_id": self.video_id, "enable_pass_b": False}}
        self.assertEqual(
            course_ingest._run_pass_b(
                DummyRun(), disabled_row, base, checkpoints, status_path, status, evidence, units, verify
            ),
            "disabled",
        )


if __name__ == "__main__":
    unittest.main()
