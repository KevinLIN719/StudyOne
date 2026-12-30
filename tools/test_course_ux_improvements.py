"""Regression tests for PDF page_count, lecture/asset rename, and multi-PDF auto-matching."""
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import course_ingest
import course_tracks
import llm
import pymupdf
from workspace_store import WorkspaceContext
from tools.test_studyone_phase2a import generate, mp4


def pdf_bytes(pages):
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


class CourseUxImprovementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.project = self.root / "project"
        self.courses = self.root / "courses"
        self.project.mkdir()
        self.courses.mkdir()
        self.settings = patch.object(llm, "_SETTINGS", {"authorized_course_roots": [str(self.courses)]})
        self.settings.start()
        self.addCleanup(self.settings.stop)
        context = WorkspaceContext("code", self.project)
        course_tracks.CourseTrack.create(context, {"track_id": "ml", "title": "Machine Learning"})
        self.track = course_tracks.CourseTrack(context, "ml")

    def test_pdf_page_count_recorded_and_backfilled(self):
        raw = pdf_bytes(["Slide 1 intro", "Slide 2 math", "Slide 3 summary"])
        uploaded = self.track.upload("pdf", "deck.pdf", io.BytesIO(raw), len(raw))
        self.assertEqual(uploaded["page_count"], 3)

        # Simulate legacy asset missing page_count and verify public_assets backfills it.
        assets = self.track.assets()
        assets[uploaded["asset_id"]].pop("page_count", None)
        course_tracks.atomic_json(self.track.state / "assets.json", assets)
        listed = self.track.public_assets()
        self.assertEqual(listed[0]["page_count"], 3)

    def test_rename_lecture_and_asset_keeps_disk_link_intact(self):
        video_path = self.courses / "录制文件.mp4"
        video_path.write_bytes(mp4())
        vid = self.track.link({"kind": "video", "path": str(video_path), "display_name": "录制文件"})
        txt = b"[00:00:01] Hello gradient descent.\n"
        tr = self.track.upload("transcript", "t.txt", io.BytesIO(txt), len(txt))
        manager = course_ingest.CourseIngestManager(self.track.context)
        with patch.object(llm, "chat", side_effect=generate):
            row = manager.submit(self.track, {
                "mode": "transcript_slides",
                "title": "录制文件",
                "transcript_asset_id": tr["asset_id"],
                "video_asset_id": vid["asset_id"],
                "enable_pass_b": False,
            }, {"revision": "r1", "text": {"provider": "cli"}, "vision": {}})
            with manager.changed:
                self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=10))

        renamed = course_ingest.rename_lecture(self.track, row["lec_id"], "第1讲 机器学习导论")
        self.assertEqual(renamed["title"], "第1讲 机器学习导论")
        self.assertEqual(manager.status(self.track, row["lec_id"])["title"], "第1讲 机器学习导论")
        self.assertEqual(self.track.asset(vid["asset_id"], "video")["display_name"], "第1讲 机器学习导论")
        self.assertTrue(video_path.exists())
        with self.track.resolve_track_asset(vid["asset_id"], "video") as (_, file):
            self.assertEqual(file.read(), mp4())

    def test_auto_pdf_library_matches_multiple_pdfs_across_windows(self):
        pdf1 = pdf_bytes([
            "Lecture 1 Gradient Descent optimization learning rate convergence",
            "Lecture 1 Stochastic gradient descent mini batch updates",
        ])
        pdf2 = pdf_bytes([
            "Lecture 2 Support Vector Machine margin hyperplane kernel trick",
            "Lecture 2 Soft margin slack variables hinge loss regularization",
        ])
        a1 = self.track.upload("pdf", "lec1.pdf", io.BytesIO(pdf1), len(pdf1))
        a2 = self.track.upload("pdf", "lec2.pdf", io.BytesIO(pdf2), len(pdf2))
        transcript_bytes = (
            "[00:01:00] Today we finish gradient descent optimization and learning rate convergence from last week."
            " <!-- segment_id=seg-1 start_s=60 end_s=120 -->\n"
            "[00:15:00] Now we move to support vector machine margin hyperplane and kernel trick."
            " <!-- segment_id=seg-2 start_s=900 end_s=960 -->\n"
        ).encode("utf-8")
        tr = self.track.upload("transcript", "mix.txt", io.BytesIO(transcript_bytes), len(transcript_bytes))
        manager = course_ingest.CourseIngestManager(self.track.context)
        with patch.object(llm, "chat", side_effect=generate):
            row = manager.submit(self.track, {
                "mode": "transcript_slides",
                "title": "Cross-PDF Lecture",
                "pdf_asset_id": "auto",
                "transcript_asset_id": tr["asset_id"],
                "enable_pass_b": False,
            }, {"revision": "r1", "text": {"provider": "cli"}, "vision": {}})
            with manager.changed:
                self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=10))
        status = manager.status(self.track, row["lec_id"])
        self.assertEqual(status["status"], "draft_ready")
        fw = course_ingest.framework(self.track, row["lec_id"], draft=True)
        self.assertIn(a1["asset_id"], fw["pdf_asset_ids"])
        self.assertIn(a2["asset_id"], fw["pdf_asset_ids"])

    def test_out_of_order_publish_auto_reconciles_stage_and_prereq_chain(self):
        # Publish lec1 as stage-1, then simulate lec2 and lec3 both generated against stage-1.
        manager = course_ingest.CourseIngestManager(self.track.context)

        def build_lec(title, text):
            raw = pdf_bytes([text])
            asset = self.track.upload("pdf", f"{title}.pdf", io.BytesIO(raw), len(raw))
            with patch.object(llm, "chat", side_effect=generate):
                row = manager.submit(self.track, {
                    "mode": "slides_only",
                    "title": title,
                    "pdf_asset_id": asset["asset_id"],
                    "enable_pass_b": False,
                }, {"revision": "r1", "text": {"provider": "cli"}, "vision": {}})
                with manager.changed:
                    self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=10))
                return row["lec_id"]

        lec1 = build_lec("Lecture 1", "Intro ML concepts")
        fw1 = course_ingest.framework(self.track, lec1, draft=True)
        course_ingest.confirm_framework(self.track, lec1, {
            "expected_draft_version": fw1["draft_version"],
            "stage_id": "stage-1",
            "stage_title": "阶段 1 · 导论基础",
        })
        with self.track.release() as (ptr1, _, g1):
            rel1 = ptr1["release_id"]
            lec1_node = g1["nodes"][0]["node_id"]

        # Both lec2 and lec3 are generated before either is published (both target stage-2).
        lec2 = build_lec("Lecture 2", "Python basics and NumPy")
        lec3 = build_lec("Lecture 3", "Pandas and visualization")
        for lid, stitle in ((lec2, "阶段 2 · Python 基础"), (lec3, "阶段 2 · Pandas 可视化")):
            fw = course_ingest.framework(self.track, lid, draft=True)
            dfile = self.track.lecture(lid) / "drafts" / fw["draft_version"] / "framework.json"
            fw_raw = course_tracks.read_json(dfile)
            fw_raw["recommended_stage_id"] = "stage-2"
            fw_raw["recommended_stage_title"] = stitle
            fw_raw["based_on_release_id"] = rel1
            fw_raw["intended_new_stage"] = True
            fw_raw["edges"] = [*fw_raw["edges"], {"from": lec1_node, "to": fw_raw["nodes"][0]["node_id"]}]
            course_tracks.atomic_json(dfile, fw_raw)

        # Publish lec2 first -> occupies stage-2.
        fw2 = course_ingest.framework(self.track, lec2, draft=True)
        self.assertEqual(fw2["stage_recommendation"]["stage_id"], "stage-2")
        course_ingest.confirm_framework(self.track, lec2, {"expected_draft_version": fw2["draft_version"]})

        # Now preview & publish lec3 -> must auto-bump to stage-3 and chain after lec2!
        fw3 = course_ingest.framework(self.track, lec3, draft=True)
        rec3 = fw3["stage_recommendation"]
        self.assertTrue(rec3["reconciled"])
        self.assertEqual(rec3["stage_id"], "stage-3")
        self.assertTrue(rec3["stage_title"].startswith("阶段 3"))
        course_ingest.confirm_framework(self.track, lec3, {"expected_draft_version": fw3["draft_version"]})

        with self.track.release() as (_, _, g_final):
            by_lec = {}
            for row in g_final["nodes"]:
                by_lec.setdefault(row["lec_id"], set()).add(row["stage_id"])
            self.assertEqual(by_lec[lec1], {"stage-1"})
            self.assertEqual(by_lec[lec2], {"stage-2"})
            self.assertEqual(by_lec[lec3], {"stage-3"})
            lec2_ids = {r["node_id"] for r in g_final["nodes"] if r["lec_id"] == lec2}
            lec3_ids = {r["node_id"] for r in g_final["nodes"] if r["lec_id"] == lec3}
            self.assertTrue(any(e["from"] in lec2_ids and e["to"] in lec3_ids for e in g_final["edges"]))


if __name__ == "__main__":
    unittest.main()
