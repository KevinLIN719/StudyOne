"""Offline media preflight regressions; no model loading or inference."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import course_capture_worker as media
import course_asr_worker as asr


class PreflightTests(unittest.TestCase):
    def test_missing_interpreter_is_actionable_and_private(self):
        with patch.dict(os.environ, {"STUDYONE_ASR_PYTHON": "private-secret/missing.exe"}):
            result = media.media_preflight(require_asr=True)
        self.assertFalse(result["ready"])
        self.assertIn("python_missing", json.dumps(result))
        self.assertIn("STUDYONE_ASR_PYTHON", json.dumps(result))
        self.assertNotIn("private-secret", json.dumps(result))

    def test_dynamic_environment_and_explicit_precedence(self):
        with patch.dict(os.environ, {"STUDYONE_ASR_ROOT": "runtime",
                                     "STUDYONE_ASR_PYTHON": sys.executable,
                                     "STUDYONE_ASR_MODEL": "weights"}):
            python, model = media.asr_environment()
            self.assertEqual(python, Path(sys.executable).resolve())
            self.assertEqual(model, Path("weights").resolve())
            self.assertEqual(media.asr_environment(model="override")[1],
                             Path("override").resolve())
        with patch.dict(os.environ, {"STUDYONE_ASR_ROOT": "other",
                                     "STUDYONE_ASR_PYTHON": "", "STUDYONE_ASR_MODEL": ""}):
            python, model = media.asr_environment()
            self.assertEqual(python, Path("other/.venv/Scripts/python.exe").resolve())
            self.assertEqual(model, Path("other/models/turbo").resolve())

    def test_probe_uses_readonly_synthetic_handle_and_bounded_worker(self):
        seen = {}
        def worker(file, request, **kwargs):
            self.assertFalse(file.writable())
            self.assertEqual(file.read(4), b"RIFF")
            seen.update(kwargs)
            seen["file"] = file
            return {"ok": True, "ready": True, "checks": [media._check("decode_ready")]}
        with patch.object(media, "_run_worker", side_effect=worker):
            result = media.media_preflight(python=sys.executable)
        self.assertTrue(result["ready"])
        self.assertTrue(seen["preflight"])
        self.assertLessEqual(seen["timeout"], 15)
        self.assertTrue(seen["file"].closed)
        self.assertFalse(Path(seen["file"].name).exists())

    def test_probe_errors_and_untrusted_output_are_private(self):
        for error in (RuntimeError("secret /private/file"), TimeoutError("secret")):
            with self.subTest(error=type(error)), patch.object(media, "_run_worker", side_effect=error):
                result = media.media_preflight(python=sys.executable)
            self.assertFalse(result["ready"])
            self.assertNotIn("secret", json.dumps(result))
        with patch.object(media, "_run_worker", return_value={"ok": True, "ready": True,
                          "checks": [{"name": "decode", "ready": False,
                                      "code": "secret", "message": "/private/file"}]}):
            result = media.media_preflight(python=sys.executable)
        self.assertFalse(result["ready"])
        self.assertNotIn("private", json.dumps(result))

    def test_transcribe_fails_before_gpu_lease(self):
        report = {"ready": False, "checks": [{"name": "weights", "ready": False,
                  "code": "weights_missing", "message": "Configure STUDYONE_ASR_MODEL."}]}
        with patch.object(asr, "media_preflight", return_value=report), \
             patch.object(asr.GPU, "long") as lease, patch.object(asr, "run_worker") as worker:
            with self.assertRaisesRegex(RuntimeError, "weights_missing"):
                asr.transcribe(None)
        lease.assert_not_called()
        worker.assert_not_called()

    def test_transcribe_explicit_overrides_used_for_preflight_and_worker(self):
        with patch.object(asr, "media_preflight", return_value={"ready": True, "checks": []}) as check, \
             patch.object(asr.GPU, "long"), patch.object(asr, "run_worker", return_value={"ok": True}) as worker:
            asr.transcribe(None, python=sys.executable, model="local-weights")
        self.assertTrue(check.call_args.kwargs["require_asr"])
        self.assertEqual(check.call_args.kwargs["python"], Path(sys.executable).resolve())
        self.assertEqual(worker.call_args.args[1]["model"], str(Path("local-weights").resolve()))

    def test_default_capture_fails_before_source_or_spawn(self):
        report = {"ready": False, "checks": [{"name": "decode", "ready": False,
                  "code": "decode_missing", "message": "Install PyAV in configured runtime."}]}
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "source"
            source.write_bytes(b"original")
            with source.open("rb") as file, patch.object(media, "media_preflight", return_value=report), \
                 patch.object(media, "_run_worker") as worker:
                with self.assertRaisesRegex(RuntimeError, "decode_missing"):
                    media.run_worker(file, {})
                self.assertEqual(file.tell(), 0)
            worker.assert_not_called()
            self.assertEqual(source.read_bytes(), b"original")

    def test_explicit_test_worker_skips_dependency_preflight(self):
        with patch.object(media, "media_preflight") as check, \
             patch.object(media, "_run_worker", return_value={"ok": True}):
            media.run_worker(None, {}, python=sys.executable, script=__file__)
        check.assert_not_called()

    def test_worker_filesystem_errors_are_private(self):
        with patch.object(media, "_run_worker", side_effect=PermissionError("/private/secret")):
            with self.assertRaisesRegex(RuntimeError, "worker_io_failed") as caught:
                media.run_worker(None, {}, python=sys.executable)
        self.assertNotIn("secret", str(caught.exception))

    def test_pre_cancelled_probe_never_spawns(self):
        import threading
        cancel = threading.Event()
        cancel.set()
        with patch.object(media, "_run_worker") as worker:
            with self.assertRaisesRegex(RuntimeError, "取消"):
                media.media_preflight(python=sys.executable, cancel=cancel)
        worker.assert_not_called()

    def test_probe_missing_decoder_reports_safe_check(self):
        with patch.dict(sys.modules, {"av": None}):
            report = media._probe(io.BytesIO(b"bad"), {"require_asr": False})
        self.assertFalse(report["ready"])
        self.assertEqual(report["checks"][0]["code"], "decode_missing")

    def test_weights_and_device_checked_without_model_construction(self):
        container = types.SimpleNamespace(decode=lambda **kwargs: iter([types.SimpleNamespace(samples=160)]))
        context = unittest.mock.MagicMock()
        context.__enter__.return_value = container
        av = types.SimpleNamespace(open=lambda file: context,
                                   CodecContext=types.SimpleNamespace(create=lambda *args: None))
        ct2 = types.SimpleNamespace(get_cuda_device_count=lambda: 1,
                                   get_supported_compute_types=lambda *args: {"int8_float16"})
        whisper = types.SimpleNamespace(WhisperModel=unittest.mock.Mock(side_effect=AssertionError("no warmup")))
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, {
                "av": av, "faster_whisper": whisper, "ctranslate2": ct2}):
            model = Path(tmp)
            request = {"require_asr": True, "model": str(model)}
            report = media._probe(io.BytesIO(), request)
            self.assertIn("weights_missing", [c["code"] for c in report["checks"]])
            for name, content in (("model.bin", b"fake"), ("config.json", b"{}"),
                                  ("tokenizer.json", b"{}"), ("vocabulary.txt", b"test")):
                (model / name).write_bytes(content)
            report = media._probe(io.BytesIO(), request)
            self.assertTrue(report["ready"])
            ct2.get_cuda_device_count = lambda: 0
            report = media._probe(io.BytesIO(), request)
            self.assertEqual(report["checks"][-1]["code"], "device_missing")
            ct2.get_cuda_device_count = lambda: 1
            ct2.get_supported_compute_types = lambda *args: {"float32"}
            report = media._probe(io.BytesIO(), request)
            self.assertEqual(report["checks"][-1]["code"], "device_missing")
            whisper.WhisperModel.assert_not_called()

    def test_real_controlled_health_probe_is_structured_and_cleans_temp(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "ROOT", Path(tmp)):
            report = media.media_preflight(python=sys.executable)
            self.assertIn("ready", report)
            self.assertTrue(report["checks"])
            self.assertNotIn(str(Path(tmp)), json.dumps(report))
            self.assertEqual(list((Path(tmp) / "tmp/course-workers").iterdir()), [])

    def test_probe_deadline_kills_child_before_temp_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source, script = root / "source", root / "sleep.py"
            source.write_bytes(b"original")
            script.write_text("import time; time.sleep(60)", encoding="utf-8")
            with source.open("rb") as file, patch.object(media, "ROOT", root):
                with self.assertRaises(TimeoutError):
                    media._run_worker(file, {}, python=sys.executable, script=script,
                                      preflight=True, timeout=.2)
                self.assertFalse(file.closed)
            self.assertEqual(list((root / "tmp/course-workers").iterdir()), [])
            self.assertEqual(source.read_bytes(), b"original")

    def test_worker_stderr_and_error_json_do_not_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            source, script = Path(tmp) / "source", Path(tmp) / "fail.py"
            source.write_bytes(b"original")
            for body in ("import sys; sys.stderr.write('/secret/token'); sys.exit(1)",
                         "print('{\"ok\": false, \"error\": \"/secret/token\"}')",
                         "print('invalid /secret/token')"):
                script.write_text(body, encoding="utf-8")
                with source.open("rb") as file:
                    with self.assertRaises(RuntimeError) as caught:
                        media.run_worker(file, {}, python=sys.executable, script=script)
                self.assertNotIn("secret", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
