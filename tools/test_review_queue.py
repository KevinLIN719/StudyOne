"""Workspace-isolated, non-mutating review aggregation and HTTP access tests."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import review_queue
import server
import store
import workspace_store as ws


class ReviewQueueTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.lit = ws.WorkspaceContext("literature", self.root)
        self.books = ws.WorkspaceContext("books", self.root)
        self.sha = "a" * 64

    def write(self, context, sha=None, **record):
        sha = sha or self.sha
        ws.atomic_json(context.manifest(sha), {"doc_id": sha, "sha": sha, "name": "sample.pdf",
                                              "generation": 1, "updated": 5})
        ws.atomic_json(context.record(sha), {"sha": sha, "updated": 10, **record})
        return context.record(sha)

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_empty_queue_creates_no_directory(self):
        self.assertEqual(review_queue.aggregate(self.lit),
                         {"workspace": "literature", "items": [], "total": 0, "errors": []})
        self.assertEqual(list(self.root.iterdir()), [])

    def test_literature_claim_states_ask_reviews_and_stable_priority(self):
        supported = review_queue.SUPPORTED
        partial = "\u90e8\u5206\u652f\u6301"
        unsupported = "\u4e0d\u652f\u6301"
        self.write(self.lit, parse={"paras": [{"i": 0, "page": 4}, {"i": 1, "page": 5}]},
                   summary={"claims": [{"idx": 0, "claim": "pending", "quote": "original"},
                                       {"idx": 1, "claim": "verified", "support_review": {"status": supported}},
                                       {"idx": 0, "claim": "checked"},
                                       {"idx": 1, "claim": "conflicting"}]},
                   claim_reviews={"ok": {"idx": 0, "claim": "checked", "status": supported},
                                  "yes": {"idx": 1, "claim": "conflicting", "status": supported},
                                  "no": {"idx": 1, "claim": "conflicting", "status": partial}},
                   ask_reviews={"r": {"ask_id": "ask1", "sources": [{"idx": 8, "page": 9}],
                                      "items": [{"idx": 8, "claim": "bad answer", "status": unsupported,
                                                 "reason": "no evidence", "quote": "quoted"},
                                                {"idx": 1, "claim": "good answer", "status": supported}]}})
        before = self.snapshot()
        with patch.object(ws.WorkspaceContext, "reconcile_deletes", side_effect=AssertionError("must not recover")), \
             patch.object(ws, "atomic_json", side_effect=AssertionError("must not write")):
            result = review_queue.aggregate(self.lit)
        self.assertEqual([i["text"] for i in result["items"]], ["bad answer", "conflicting", "pending"])
        self.assertEqual([i["page"] for i in result["items"]], [9, 5, 4])
        self.assertTrue(all(i["href"] == "/literature?doc=" + self.sha for i in result["items"]))
        self.assertEqual(self.snapshot(), before)

    def test_books_extract_notes_highlights_bookmarks_and_chapter_evidence(self):
        self.write(self.books, parse={"paras": [{"i": 2, "page": 6}]},
                   notes=[{"id": "n", "idx": 2, "text": "note"},
                          {"id": "old", "source": {"page": 7}, "text": "old note"}],
                   highlights=[{"id": "h", "page": 8, "text": "highlight"}],
                   reading_bookmark={"bookmarks": [{"id": "b", "page": 9, "question": "why?"}]},
                   book_progress={"completed": ["chapter-1"], "recaps": {
                       "chapter-1": {"summary": "summary", "recap": "my recap", "updated_at": 1700000000000,
                                     "evidence_pages": [10, 10, 11, -1, True, "12"]}}})
        before = self.snapshot()
        result = review_queue.aggregate(self.books)
        self.assertEqual(result["total"], 6)
        self.assertEqual([r["page"] for r in result["items"]], [10, 11, 6, 7, 8, 9])
        recap = result["items"][0]
        self.assertEqual((recap["updated_at"], recap["completed"], recap["chapter_id"]), (1700000000, True, "chapter-1"))
        self.assertEqual(result["items"][-1]["question"], "why?")
        self.assertTrue(all(r["href"].startswith("/books?doc=") for r in result["items"]))
        self.assertEqual(self.snapshot(), before)

    def test_book_page_evidence_survives_absent_paragraphs(self):
        self.write(self.books, highlights=[{"id": "h", "page": 4, "text": "highlight"}],
                   reading_bookmark={"bookmarks": [{"page": 5, "question": "why"}]},
                   book_progress={"recaps": {"c": {"evidence_pages": [6], "recap": "recap"}}})
        result = review_queue.aggregate(self.books)
        self.assertEqual([(r["kind"], r["page"]) for r in result["items"]],
                         [("highlight", 4), ("bookmark", 5), ("chapter_evidence", 6)])

    def test_recap_seconds_milliseconds_and_missing_timestamps(self):
        for value in (None, 0, -1, False, "bad", float("nan"), 1700000000, 1700000000000):
            with self.subTest(value=value):
                recap = {"evidence_pages": [1]}
                if value is not None:
                    recap["updated_at"] = value
                self.write(self.books, updated=1600000000, book_progress={"recaps": {"c": recap}})
                result = review_queue.aggregate(self.books)
                expected = 1700000000 if type(value) is int and value > 0 else 1600000000
                self.assertEqual(result["items"][0]["updated_at"], expected)
        self.assertEqual(review_queue._timestamp(1e17), 1e14)
        self.assertEqual(review_queue._timestamp(1e11), 1e8)
        self.assertEqual(review_queue._timestamp(1e11 - 1), 1e11 - 1)

    def test_claim_original_text_falls_back_to_review_and_evidence_sources(self):
        partial = "\u90e8\u5206\u652f\u6301"
        self.write(self.lit, summary={"claims": [
            {"idx": 0, "claim": "reviewed", "evidence_sources": [{"page": 7, "quote": "evidence quote"}]},
            {"idx": 1, "claim": "unreviewed", "evidence_sources": [{"page": 8, "quote": "original quote"}]}]},
            claim_reviews={"r": {"idx": 0, "claim": "reviewed", "status": partial, "source_text": "review source"}})
        items = {r["text"]: r for r in review_queue.aggregate(self.lit)["items"]}
        self.assertEqual((items["reviewed"]["source_text"], items["reviewed"]["page"], items["reviewed"]["quote"]),
                         ("review source", 7, "evidence quote"))
        self.assertEqual((items["unreviewed"]["source_text"], items["unreviewed"]["page"]), ("original quote", 8))

    def test_bad_records_marked_and_missing_records_skipped_without_writes(self):
        for index, raw in enumerate((b'{broken', b'[]', b'{"sha":"wrong"}')):
            path = self.write(self.books, sha=str(index + 1) * 64)
            path.write_bytes(raw)
        self.write(self.books, notes=[{"page": 2, "text": "healthy"}])
        missing = self.write(self.books, sha="f" * 64)
        missing.unlink()
        before = self.snapshot()
        result = review_queue.aggregate(self.books)
        self.assertEqual(result["total"], 1)
        self.assertEqual(len(result["errors"]), 3)
        self.assertTrue(all(r["code"] == "store_record_error" for r in result["errors"]))
        self.assertEqual(self.snapshot(), before)

    def test_io_failure_isolated_from_healthy_record(self):
        self.write(self.books, notes=[{"page": 2, "text": "healthy"}])
        self.write(self.books, sha="b" * 64)
        actual = store.load
        def load(sha):
            if sha == "b" * 64:
                raise store.StoreRecordError("locked")
            return actual(sha)
        with patch.object(store, "load", side_effect=load):
            result = review_queue.aggregate(self.books)
        self.assertEqual((result["total"], len(result["errors"])), (1, 1))

    def test_same_doc_in_different_workspaces_and_active_context_restored(self):
        self.write(self.lit, summary={"claims": [{"idx": 0, "claim": "literature only"}]})
        self.write(self.books, notes=[{"page": 2, "text": "books only"}])
        token = ws.ACTIVE.set(self.books)
        try:
            lit = review_queue.aggregate(self.lit)
            self.assertIs(ws.ACTIVE.get(), self.books)
            books = review_queue.aggregate(self.books)
            self.assertEqual([r["text"] for r in lit["items"]], ["literature only"])
            self.assertEqual([r["text"] for r in books["items"]], ["books only"])
            with self.assertRaises(ValueError):
                review_queue.aggregate(ws.WorkspaceContext("code", self.root))
            self.assertIs(ws.ACTIVE.get(), self.books)
        finally:
            ws.ACTIVE.reset(token)

    def test_malformed_optional_fields_do_not_break_other_items(self):
        self.write(self.books, notes=[None, {}, {"page": True}, {"page": 3, "text": "valid"}],
                   highlights={}, reading_bookmark=[], book_progress={"recaps": {"x": {"evidence_pages": {}}}},
                   updated=10 ** 500)
        self.assertEqual(review_queue.aggregate(self.books)["total"], 1)
        self.write(self.lit, summary={"claims": [None, {"claim": "valid", "idx": []}]},
                   claim_reviews={"x": None}, ask_reviews={"x": {"items": [{}]}}, parse=[])
        self.assertEqual(review_queue.aggregate(self.lit)["total"], 1)

    def request(self, path, *, local=True):
        handler = object.__new__(server.Handler)
        handler.path = path
        replies = []
        handler.send_json = lambda value, code=200: replies.append((value, code))
        with patch.object(server.Handler, "context", side_effect=lambda workspace: ws.WorkspaceContext(workspace, self.root)), \
             patch.object(server.Handler, "local_study", return_value=local):
            handler.do_GET()
        return replies[0]

    def test_http_routes_access_and_workspace_claim_guards(self):
        self.write(self.books, notes=[{"page": 2, "text": "book"}])
        self.assertEqual(self.request("/api/workspaces/books/review-queue")[0]["total"], 1)
        self.assertEqual(self.request("/api/workspaces/literature/review-queue")[0]["total"], 0)
        with patch.object(review_queue, "aggregate", side_effect=AssertionError("must not read")):
            self.assertEqual(self.request("/api/workspaces/books/review-queue", local=False)[1], 403)
            self.assertEqual(self.request("/api/workspaces/books/review-queue?workspace=literature")[1], 400)
        self.assertEqual(self.request("/api/workspaces/code/review-queue")[1], 400)
        self.assertEqual(self.request("/api/workspaces/invalid/review-queue")[1], 400)


if __name__ == "__main__":
    unittest.main()
