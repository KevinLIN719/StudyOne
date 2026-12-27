"""Real temporary filesystem regressions; never use the project's data directory.

Run: python -m unittest tools.test_workspace_recovery -v
"""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import course_tracks
import store
import workspace_store as ws


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.ctx = ws.WorkspaceContext("literature", self.root)

    def publish(self, content=b"%PDF-test", ctx=None):
        ctx = ctx or self.ctx
        item = ctx.publish("test.pdf", io.BytesIO(content))
        record = dict(sha=item["sha"], notes=[{"text": "full note"}],
                      asks=[{"answer": "answer"}], annots={"1": ["mark"]},
                      parse={"pages": [1, 2]}, book_progress={"chapter": 3})
        ws.atomic_json(ctx.record(item["doc_id"]), record)
        return item, self.root / item["path"], record

    def journals(self):
        return list(self.ctx.trash_state.glob("*.json"))

    def test_recent_access_separate_and_owned(self):
        with patch.object(ws.time, "time", return_value=10):
            older, full, _ = self.publish(b"older")
        with patch.object(ws.time, "time", return_value=20):
            newer, _, _ = self.publish(b"newer")
        manifest = self.ctx.manifest(older["doc_id"]).read_bytes()
        pdf = full.read_bytes()
        self.assertEqual(self.ctx.documents()[0]["doc_id"], newer["doc_id"])
        self.assertFalse((self.ctx.state / "access.json").exists())
        with patch.object(ws.time, "time", return_value=30):
            self.ctx.touch_access(older["doc_id"])
        self.assertEqual(self.ctx.documents()[0]["last_accessed"], 30)
        self.assertEqual(self.ctx.documents()[0]["doc_id"], older["doc_id"])
        self.assertEqual(self.ctx.manifest(older["doc_id"]).read_bytes(), manifest)
        self.assertEqual(full.read_bytes(), pdf)
        with self.assertRaises(ValueError):
            ws.WorkspaceContext("books", self.root).touch_access(older["doc_id"])

    def test_server_successful_open_marks_recent_without_changing_original(self):
        import server
        with patch.object(ws.time, "time", return_value=10):
            older, full, _ = self.publish(b"older")
        with patch.object(ws.time, "time", return_value=20):
            newer, _, _ = self.publish(b"newer")
        # An uncached open exercises the real server function without parse migration.
        self.ctx.record(older["doc_id"]).unlink()
        manifest = self.ctx.manifest(older["doc_id"]).read_bytes()
        content = full.read_bytes()
        token = ws.ACTIVE.set(self.ctx)
        try:
            self.assertEqual(self.ctx.documents()[0]["doc_id"], newer["doc_id"])
            with patch.object(ws.time, "time", return_value=30):
                opened = server.open_paper({"doc_id": older["doc_id"]})
            self.assertEqual(opened["sha"], older["doc_id"])
            self.assertEqual(self.ctx.documents()[0]["doc_id"], older["doc_id"])
            self.assertEqual(self.ctx.manifest(older["doc_id"]).read_bytes(), manifest)
            self.assertEqual(full.read_bytes(), content)
            access = (self.ctx.state / "access.json").read_bytes()
            with self.assertRaises(ValueError):
                server.open_paper({"doc_id": "0" * 64})
            self.assertEqual((self.ctx.state / "access.json").read_bytes(), access)
        finally:
            ws.ACTIVE.reset(token)

    def test_delete_restore_full_record_both_choices_and_generation(self):
        for keep in (True, False):
            with self.subTest(keep=keep):
                item, full, record = self.publish(str(keep).encode())
                report = self.ctx.delete(item, full, keep)
                self.assertTrue(report["recoverable"])
                self.assertFalse(full.exists())
                self.assertEqual(self.ctx.record(item["doc_id"]).exists(), keep)
                fresh = ws.WorkspaceContext("literature", self.root)
                self.assertTrue(fresh.reconcile_deletes()["healthy"])
                restored = fresh.recover_delete(item["doc_id"], item["generation"])
                self.assertGreater(restored["generation"], item["generation"])
                self.assertEqual(fresh.resolve(item["doc_id"])[1].read_bytes(), str(keep).encode())
                self.assertEqual(json.loads(fresh.record(item["doc_id"]).read_text()), record)

    def test_manifest_failure_and_locked_rollback_retains_journal_for_restart(self):
        item, full, record = self.publish()
        replace = os.replace
        atomic = ws.atomic_json

        def fail_manifest(path, value):
            if path == self.ctx.manifest(item["doc_id"]):
                raise PermissionError("manifest locked")
            return atomic(path, value)

        def fail_rollback(src, dst):
            if Path(dst) == full:
                raise PermissionError("file locked on rollback")
            return replace(src, dst)

        with patch.object(ws, "atomic_json", side_effect=fail_manifest), patch.object(ws.os, "replace", side_effect=fail_rollback):
            with self.assertRaises(PermissionError):
                self.ctx.delete(item, full, False)
        self.assertTrue(self.journals())
        report = ws.WorkspaceContext("literature", self.root).reconcile_deletes()
        self.assertTrue(report["healthy"], report)
        self.assertTrue(full.exists())
        self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), record)
        self.assertFalse(self.ctx.lookup(item["doc_id"]).get("deleted"))

    def test_commit_journal_write_failure_does_not_undo_committed_manifest(self):
        item, full, _ = self.publish()
        atomic = ws.atomic_json

        def fail_commit(path, value):
            if path.parent == self.ctx.trash_state and value.get("state") == "committed":
                raise PermissionError("journal locked")
            return atomic(path, value)

        with patch.object(ws, "atomic_json", side_effect=fail_commit):
            result = self.ctx.delete(item, full, False)
        self.assertTrue(result["recoverable"])
        self.assertIsNone(self.ctx.lookup(item["doc_id"]))
        self.assertFalse(full.exists())
        self.assertTrue(self.ctx.reconcile_deletes()["healthy"])
        self.ctx.recover_delete(item["doc_id"], item["generation"])
        self.assertTrue(full.exists())

    def test_locked_initial_move_is_non_destructive(self):
        item, full, record = self.publish()
        replace = os.replace

        def locked(src, dst):
            if Path(src) == full:
                raise PermissionError("locked PDF")
            return replace(src, dst)

        with patch.object(ws.os, "replace", side_effect=locked):
            with self.assertRaises(PermissionError):
                self.ctx.delete(item, full, False)
        self.assertTrue(full.exists())
        self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), record)
        self.assertTrue(self.ctx.lookup(item["doc_id"]))

    def test_no_overwrite_after_republish(self):
        item, full, _ = self.publish()
        self.ctx.delete(item, full, False)
        replacement, _, _ = self.publish()
        with self.assertRaises(ValueError):
            self.ctx.recover_delete(item["doc_id"], item["generation"])
        self.assertEqual(self.ctx.lookup(item["doc_id"])["generation"], replacement["generation"])

    def test_wrong_full_and_invalid_keep_rejected(self):
        item, full, _ = self.publish()
        unrelated = self.root / "unrelated.pdf"
        unrelated.write_bytes(b"unrelated")
        for path, keep in ((unrelated, False), (full, "false")):
            with self.assertRaises(ValueError):
                self.ctx.delete(item, path, keep)
        self.assertEqual(unrelated.read_bytes(), b"unrelated")
        self.assertTrue(full.exists())

    def test_recovery_cleanup_retry_preserves_later_record_changes(self):
        item, full, record = self.publish()
        self.ctx.delete(item, full, False)
        unlink = Path.unlink
        jpath = self.ctx.trash_state / f'{item["doc_id"]}-1.json'

        def locked(path, *args, **kwargs):
            if path == jpath:
                raise PermissionError("journal cleanup locked")
            return unlink(path, *args, **kwargs)

        with patch.object(Path, "unlink", new=locked):
            with self.assertRaises(PermissionError):
                self.ctx.recover_delete(item["doc_id"], 1)
        changed = {**record, "notes": [{"text": "new after recovery"}]}
        ws.atomic_json(self.ctx.record(item["doc_id"]), changed)
        self.assertTrue(self.ctx.reconcile_deletes()["healthy"])
        self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), changed)

    def test_recovery_write_failure_then_new_process_finishes(self):
        item, full, record = self.publish()
        self.ctx.delete(item, full, False)
        atomic = ws.atomic_json

        def locked(path, value):
            if path == self.ctx.manifest(item["doc_id"]):
                raise PermissionError("recovery manifest locked")
            return atomic(path, value)

        with patch.object(ws, "atomic_json", side_effect=locked):
            with self.assertRaises(PermissionError):
                self.ctx.recover_delete(item["doc_id"], 1)
        script = 'from pathlib import Path; import workspace_store as w,sys; r=w.WorkspaceContext("literature",Path(sys.argv[1])).reconcile_deletes(); assert r["healthy"],r'
        result = subprocess.run([sys.executable, "-c", script, str(self.root)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.ctx.lookup(item["doc_id"])["generation"], 2)
        self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), record)

    def test_purge_old_delete_cannot_change_new_publication(self):
        item, full, _ = self.publish()
        self.ctx.delete(item, full, False)
        replacement, newfull, record = self.publish()
        self.ctx.purge_delete(item["doc_id"], 1)
        self.assertEqual(self.ctx.lookup(item["doc_id"]), {k: v for k, v in replacement.items() if k != "already_exists"})
        self.assertTrue(newfull.is_file())
        self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), record)
        self.assertFalse(self.journals())

    @unittest.skipUnless(os.name == "nt", "Windows sharing violation")
    def test_real_windows_pdf_and_record_locks_rollback(self):
        import ctypes
        from ctypes import wintypes
        create = ctypes.windll.kernel32.CreateFileW
        create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                           wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
        create.restype = wintypes.HANDLE
        close = ctypes.windll.kernel32.CloseHandle
        close.argtypes = (wintypes.HANDLE,)
        item, full, record = self.publish()
        for locked in (full, self.ctx.record(item["doc_id"])):
            with self.subTest(locked=locked):
                handle = create(str(locked), 0x80000000, 1, None, 3, 0x80, None)
                self.assertNotEqual(handle, wintypes.HANDLE(-1).value)
                try:
                    with self.assertRaises(PermissionError):
                        self.ctx.delete(item, full, False)
                finally:
                    close(handle)
                self.assertTrue(self.ctx.reconcile_deletes()["healthy"])
                self.assertTrue(full.is_file())
                self.assertEqual(json.loads(self.ctx.record(item["doc_id"]).read_text()), record)

    def test_damaged_or_forged_journal_reported_without_touching_external(self):
        self.ctx.trash_state.mkdir(parents=True)
        victim = self.root / "outside.txt"
        victim.write_text("safe")
        ws.atomic_json(self.ctx.trash_state / ("a" * 64 + "-1.json"),
                       dict(doc_id="a" * 64, generation=1, state="committed",
                            staged_file=str(victim), orig_file=str(victim)))
        (self.ctx.trash_state / "broken.json").write_text("{")
        report = self.ctx.reconcile_deletes()
        self.assertFalse(report["healthy"])
        self.assertEqual(victim.read_text(), "safe")

    def test_backup_checks_hash_books_and_reports_corrupt_metadata(self):
        lit, full, _ = self.publish()
        book, bfull, _ = self.publish(b"book", ws.WorkspaceContext("books", self.root))
        full.write_bytes(b"wrong PDF content")
        bfull.unlink()
        (self.ctx.state / "documents" / ("f" * 64 + ".json")).write_text("{")
        report = ws.backup_audit(self.root)
        self.assertFalse(report["healthy"])
        self.assertTrue(any(x.get("doc_id") == lit["doc_id"] and x["reason"] == "identity_mismatch" for x in report["missing_items"]))
        self.assertTrue(any(x.get("doc_id") == book["doc_id"] for x in report["missing_items"]))
        self.assertTrue(report["diagnostic_errors"])

    def test_backup_is_readonly_and_reports_pending_recovery(self):
        item, full, _ = self.publish()
        self.ctx.delete(item, full, False)
        before = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        report = ws.backup_audit(self.root)
        after = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        self.assertEqual(before, after)
        self.assertTrue(report["recovery"]["literature"]["entries"])
        self.assertIn("data/workspaces/", [p["path"] for p in report["required_paths"]])

    def test_backup_detects_corrupt_retained_delete_bytes(self):
        item, full, _ = self.publish()
        self.ctx.delete(item, full, False)
        journal = json.loads(self.journals()[0].read_text())
        Path(journal["staged_file"]).write_bytes(b"damaged staged original")
        self.assertFalse(ws.backup_audit(self.root)["healthy"])

    def make_track(self):
        ctx = ws.WorkspaceContext("code", self.root)
        course_tracks.CourseTrack.create(ctx, {"track_id": "test-track", "title": "test"})
        return course_tracks.CourseTrack(ctx, "test-track")

    def test_course_upload_content_identity_and_broken_catalog(self):
        track = self.make_track()
        aid = "a" * 32
        blob = track.blob_path(aid)
        blob.parent.mkdir(parents=True)
        blob.write_bytes(b"corrupt")
        ws.atomic_json(track.state / "assets.json", {aid: dict(asset_id=aid, kind="transcript", source_type="upload", size_bytes=7, asset_version="0" * 64)})
        report = ws.backup_audit(self.root)
        self.assertFalse(report["healthy"])
        self.assertEqual(report["missing_items"][0]["reason"], "identity_mismatch")
        (track.state / "assets.json").write_text("{")
        report = ws.backup_audit(self.root)
        self.assertFalse(report["healthy"])
        self.assertTrue(report["diagnostic_errors"])

    def test_external_identity_revocation_and_scan_errors(self):
        import llm
        track = self.make_track()
        source = self.root / "external" / "video.mp4"
        source.parent.mkdir()
        source.write_bytes(b"video bytes")
        with source.open("rb") as handle:
            identity = course_tracks.file_identity(handle)
            version = course_tracks.fingerprint(handle, identity["size_bytes"])
        aid = "b" * 32
        ws.atomic_json(track.state / "assets.json", {aid: dict(asset_id=aid, kind="video", source_type="linked", source_path=str(source), asset_version=version, **identity)})
        with patch.object(llm, "authorized_course_roots", return_value=[str(source.parent)]):
            self.assertTrue(ws.backup_audit(self.root)["healthy"])
            source.write_bytes(b"other bytes")
            self.assertFalse(ws.backup_audit(self.root)["healthy"])
        with patch.object(llm, "authorized_course_roots", return_value=[]):
            report = ws.backup_audit(self.root)
            self.assertEqual(report["external_issues"][0]["code"], "asset_root_revoked")
        with patch.object(course_tracks.CourseTrack, "resolve_track_asset", side_effect=RuntimeError("unexpected scan failure")):
            self.assertFalse(ws.backup_audit(self.root)["healthy"])

    def legacy(self):
        full = self.root / "papers" / "imported" / "old.pdf"
        full.parent.mkdir(parents=True)
        full.write_bytes(b"legacy PDF")
        sha = store.sha_of(full)
        record = dict(sha=sha, notes=[{"text": "original"}], book_progress={"chapter": 4})
        ws.atomic_json(self.root / "store" / (sha[:12] + ".json"), record)
        self.addCleanup(store._REMOVED_RECORDS.discard, sha)
        return full, sha, record

    def test_legacy_record_failure_restores_file_records_and_removed_marker(self):
        full, sha, record = self.legacy()
        delete = store.delete

        def fail_after_delete(*args, **kwargs):
            delete(*args, **kwargs)
            raise PermissionError("record operation failed")

        with patch.object(store, "STORE_DIR", str(self.root / "store")), patch.object(store, "delete", side_effect=fail_after_delete):
            with self.assertRaises(PermissionError):
                ws.legacy_delete(self.root, full, sha, False)
        self.assertTrue(full.is_file())
        self.assertEqual(json.loads((self.root / "store" / (sha[:12] + ".json")).read_text()), record)
        self.assertNotIn(sha, store._REMOVED_RECORDS)

    def test_legacy_interrupted_rollback_then_restart(self):
        full, sha, record = self.legacy()
        replace = os.replace

        def locked(src, dst):
            if Path(dst) == full:
                raise PermissionError("rollback locked")
            return replace(src, dst)

        with patch.object(store, "STORE_DIR", str(self.root / "store")), patch.object(store, "delete", side_effect=PermissionError("record locked")), patch.object(ws.os, "replace", side_effect=locked):
            with self.assertRaises(PermissionError):
                ws.legacy_delete(self.root, full, sha, False)
        self.assertFalse(full.exists())
        self.assertTrue(ws.legacy_reconcile_deletes(self.root)["healthy"])
        self.assertTrue(full.exists())
        self.assertEqual(json.loads((self.root / "store" / (sha[:12] + ".json")).read_text()), record)

    def test_legacy_both_keep_choices_and_validation(self):
        full, sha, record = self.legacy()
        with patch.object(store, "STORE_DIR", str(self.root / "store")):
            with self.assertRaises(ValueError):
                ws.legacy_delete(self.root, full, "0" * 64, False)
            for keep in (True, False):
                with self.subTest(keep=keep):
                    result = ws.legacy_delete(self.root, full, sha, keep)
                    self.assertEqual(result, {"ok": True, "keep_records": keep})
                    self.assertFalse(full.exists())
                    self.assertEqual((self.root / "store" / (sha[:12] + ".json")).exists(), keep)
                    self.assertTrue(ws.legacy_reconcile_deletes(self.root)["healthy"])
                    ws.legacy_recover_delete(self.root, sha)
                    self.assertTrue(full.exists())
                    self.assertEqual(json.loads((self.root / "store" / (sha[:12] + ".json")).read_text()), record)

    def test_server_legacy_delete_invokes_transaction_and_rolls_back(self):
        import server
        full, sha, record = self.legacy()
        original = full.read_bytes()
        delete = store.delete

        def failed(*args, **kwargs):
            delete(*args, **kwargs)
            raise PermissionError("record failed after removal")

        with patch.object(server, "ROOT", str(self.root)), patch.object(server, "PAPERS_DIR", str(self.root / "papers")), patch.object(server, "DEMO", False), patch.object(store, "STORE_DIR", str(self.root / "store")), patch.object(store, "_REMOVED_RECORDS", set()), patch.object(ws, "legacy_delete", wraps=ws.legacy_delete) as transaction:
            with patch.object(store, "delete", side_effect=failed):
                with self.assertRaises(PermissionError):
                    server.delete_paper({"path": "papers/imported/old.pdf", "keep_records": False})
            transaction.assert_called_once_with(self.root, full, sha, False)
            self.assertEqual(full.read_bytes(), original)
            self.assertEqual(store.load(sha), record)
            self.assertNotIn(sha, store._REMOVED_RECORDS)
            self.assertEqual(server.delete_paper({"path": "papers/imported/old.pdf", "keep_records": False}), {"ok": True, "keep_records": False})
            self.assertFalse(full.exists())

    def test_legacy_duplicate_content_copies_can_both_be_deleted(self):
        full, sha, _ = self.legacy()
        copy = self.root / "papers" / "copy.pdf"
        copy.write_bytes(full.read_bytes())
        with patch.object(store, "STORE_DIR", str(self.root / "store")):
            ws.legacy_delete(self.root, full, sha, True)
            ws.legacy_delete(self.root, copy, sha, False)
        self.assertFalse(full.exists())
        self.assertFalse(copy.exists())
        self.assertEqual(len(ws.legacy_recovery_report(self.root)["entries"]), 2)

    def test_legacy_purge_keeps_replacement_and_current_record(self):
        full, sha, record = self.legacy()
        with patch.object(store, "STORE_DIR", str(self.root / "store")):
            ws.legacy_delete(self.root, full, sha, False)
            full.write_bytes(b"replacement")
            changed = {**record, "notes": [{"text": "new"}]}
            ws.atomic_json(self.root / "store" / (sha[:12] + ".json"), changed)
            ws.legacy_purge_delete(self.root, sha)
            self.assertEqual(full.read_bytes(), b"replacement")
            self.assertEqual(json.loads((self.root / "store" / (sha[:12] + ".json")).read_text()), changed)

    def test_legacy_commit_writefailure_preserves_preexisting_removed_marker(self):
        full, sha, record = self.legacy()
        store._REMOVED_RECORDS.add(sha)
        atomic = ws.atomic_json

        def locked(path, value):
            if path.parent.name == ".legacy_delete_journal" and value.get("state") == "committed":
                raise PermissionError("commit journal locked")
            return atomic(path, value)

        with patch.object(store, "STORE_DIR", str(self.root / "store")), patch.object(ws, "atomic_json", side_effect=locked):
            with self.assertRaises(PermissionError):
                ws.legacy_delete(self.root, full, sha, False)
        self.assertTrue(full.exists())
        self.assertEqual(json.loads((self.root / "store" / (sha[:12] + ".json")).read_text()), record)
        self.assertIn(sha, store._REMOVED_RECORDS)


if __name__ == "__main__":
    unittest.main()
