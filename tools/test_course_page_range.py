"""Invalid PDF ranges must fail before enqueuing or calling any model."""
import unittest
from unittest.mock import patch

import course_ingest
from tools import test_studyone_phase2a as fixtures


class CoursePageRange(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.Phase2A()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.track = self.fixture.track
        self.pdf = self.fixture.pdf()

    def test_malformed_and_out_of_bounds_never_enqueue(self):
        manager = course_ingest.CourseIngestManager(self.fixture.context)
        with patch.object(course_ingest.llm, "chat") as model:
            for pages in ([1], [None, 1], [1, None], [2, 1], [0, 1], [True, 1],
                          [1, 2], [2, 2], "1-1", []):
                with self.subTest(pages=pages), self.assertRaises(course_ingest.CourseError):
                    manager.submit(self.track, {"title": "fixture", "mode": "slides_only",
                                               "pdf_asset_id": self.pdf["asset_id"],
                                               "page_range": pages}, self.fixture.config)
                self.assertFalse(manager.jobs)
                self.assertFalse(manager.pending)
            model.assert_not_called()

    def test_page_range_requires_pdf(self):
        transcript = self.fixture.doc("words.md", "A transcript without a PDF")
        manager = course_ingest.CourseIngestManager(self.fixture.context)
        with self.assertRaisesRegex(course_ingest.CourseError, "PDF"):
            manager.submit(self.track, {"title": "fixture", "mode": "transcript_slides",
                                       "transcript_asset_id": transcript["asset_id"],
                                       "page_range": [1, 1]}, self.fixture.config)
        self.assertFalse(manager.jobs)

    def test_valid_range_or_omission_keeps_original_semantics(self):
        for pages in (None, [1, 1]):
            with self.subTest(pages=pages):
                manager = course_ingest.CourseIngestManager(self.fixture.context)
                result = self.fixture.import_course(manager, extra={"page_range": pages,
                                                                    "enable_pass_b": False})
                self.assertEqual(result["status"], "draft_ready")


if __name__ == "__main__":
    unittest.main()
