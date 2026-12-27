"""Tombstoned discussions are never replayed by open/save/review endpoints."""
import copy
import io
import unittest
from unittest.mock import patch

import server
import store
from tools import test_notebook_records as fixtures


class DiscussionBundleFilter(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.NotebookRecordTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.live = {"id": "live", "q": "visible", "a": "answer"}
        self.deleted = {"id": "gone", "q": "private removed", "a": "removed answer"}
        self.fixture.save(parse=self.fixture.parsed)
        data = store.load(self.fixture.sha)
        data.update(asks=[self.live, self.deleted], discussion_sessions={
            "s1": {"id": "s1", "title": "Visible", "messages": [self.live]},
            "s2": {"id": "s2", "title": "Deleted", "deleted": True, "messages": [self.deleted]},
        }, ask_reviews={"rev-gone": {"id": "rev-gone", "ask_id": "gone"}})
        store.save(self.fixture.sha, data)
        self.original = copy.deepcopy(store.load(self.fixture.sha))

    def test_open_bundle_filters_without_destructive_migration(self):
        with patch.object(server.m1_parse, "refresh_caption_geometry", return_value=False):
            bundle = server.open_paper({"path": "papers/test.pdf"})["bundle"]
        self.assertEqual([r["id"] for r in bundle["asks"]], ["live"])
        self.assertNotIn("s2", bundle["discussion_sessions"])
        self.assertNotIn("rev-gone", bundle["ask_reviews"])
        saved = store.load(self.fixture.sha)
        self.assertEqual(saved["asks"], self.original["asks"])
        self.assertTrue(saved["discussion_sessions"]["s2"]["deleted"])

    def test_save_bundle_filters_deleted_asks_and_count(self):
        result = self.fixture.save(parse=self.fixture.parsed)
        self.assertEqual(result["counts"]["asks"], 1)
        self.assertEqual([r["id"] for r in result["reading_bundle"]["asks"]], ["live"])

    def test_deleted_ask_cannot_be_reviewed(self):
        class Handler:
            wfile = io.BytesIO()

            def send_json(self, data, status=200):
                return data, status

        with patch.object(server.ask_check, "review") as review:
            data, code = server.Handler.dispatch_post(Handler(), "/api/ask-check", {
                "path": "papers/test.pdf", "ask_id": "gone"})
        self.assertEqual(code, 400)
        self.assertIn("删除", data["error"])
        review.assert_not_called()

    def test_pre_discussion_records_without_ids_survive_save(self):
        book = store.load(self.fixture.sha)
        legacy = {"q": "legacy question", "a": "legacy answer"}
        book["asks"].append(legacy)
        store.save(self.fixture.sha, book)
        result = self.fixture.save(parse=self.fixture.parsed)
        self.assertIn(legacy, result["reading_bundle"]["asks"])
        self.assertEqual(result["counts"]["asks"], 2)


if __name__ == "__main__":
    unittest.main()
