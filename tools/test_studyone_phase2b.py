"""Unit tests for Phase 2B YouTube ingestion, SSRF guard, and supplement links."""

import tempfile
import unittest
import urllib.request
from pathlib import Path

import course_ingest
import course_tracks
import workspace_store
import youtube_ingest


class Phase2BYouTubeTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name).resolve()
        self.ctx = workspace_store.WorkspaceContext("code", self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def test_parse_youtube_url_valid_and_ssrf_rejected(self):
        for url in (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?t=42",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123",
            "dQw4w9WgXcQ",
        ):
            meta = youtube_ingest.parse_youtube_url(url)
            self.assertEqual(meta["video_id"], "dQw4w9WgXcQ")
            self.assertIn("youtube-nocookie.com/embed/dQw4w9WgXcQ", meta["embed_url"])

        for bad in (
            "",
            "http://127.0.0.1:8765/watch?v=dQw4w9WgXcQ",
            "https://evil.example.com/watch?v=dQw4w9WgXcQ",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "https://www.youtube.com/watch?v=short",
        ):
            with self.assertRaises(course_tracks.CourseError, msg=bad):
                youtube_ingest.parse_youtube_url(bad)

    def test_fetch_and_register_youtube_assets_into_track(self):
        track_info = course_tracks.CourseTrack.create(self.ctx, {"track_id": "cs-yt", "title": "CS YouTube"})
        track = course_tracks.CourseTrack(self.ctx, track_info["track_id"])

        watch_html = (
            "<html><title>Java Interfaces Explained - YouTube</title>"
            '<script>var x={"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc12345678&lang=en","languageCode":"en"}]};</script>'
            "</html>"
        )
        caption_xml = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<transcript><text start="0.5" dur="4.0">Welcome to Java interfaces.</text>'
            '<text start="65.0" dur="5.5">Polymorphism &amp; contracts.</text></transcript>'
        )

        def fake_fetch(u):
            return watch_html if "/watch?" in u else caption_xml

        reg = youtube_ingest.register_youtube_assets(
            track,
            "https://youtu.be/abc12345678",
            fetcher=fake_fetch,
        )
        self.assertEqual(reg["video_id"], "abc12345678")
        self.assertEqual(reg["title"], "Java Interfaces Explained")
        self.assertAlmostEqual(reg["duration_s"], 70.5, places=1)

        with track.resolve_track_asset(reg["transcript_asset_id"], "transcript") as (row, fh):
            content = fh.read().decode("utf-8")
            self.assertIn("[00:00:00] Welcome to Java interfaces.", content)
            self.assertIn("[00:01:05] Polymorphism & contracts.", content)
            self.assertEqual(row["source_type"], "youtube")
            parsed_audio = course_ingest.transcript(content)
            self.assertEqual(len(parsed_audio["segments"]), 2)

        with track.resolve_track_asset(reg["video_asset_id"], "video") as (vrow, vfh):
            self.assertIsNone(vfh)
            self.assertEqual(vrow["youtube"]["video_id"], "abc12345678")
            pub = course_tracks.public_asset(vrow)
            self.assertEqual(pub["youtube"]["video_id"], "abc12345678")

        # Verify PDF-less YouTube lecture passes course_ingest._prepare directly
        row_stub = {
            "lec_id": "yt-lec-1",
            "inputs": {
                "mode": "transcript_slides",
                "pdf_asset_id": None,
                "transcript_asset_id": reg["transcript_asset_id"],
                "video_asset_id": reg["video_asset_id"],
                "page_range": None,
            },
        }
        _audio, slides, oral, windows, pairing, _notes = course_ingest._prepare(track, row_stub)
        self.assertEqual(slides, [])
        self.assertEqual(len(oral), 2)
        self.assertEqual(len(windows), 1)
        self.assertEqual(pairing, "matched")

    def test_redirect_handler_blocks_ssrf_and_manual_transcript_works(self):
        handler = youtube_ingest._SafeYouTubeRedirectHandler()
        req = urllib.request.Request("https://www.youtube.com/watch?v=abc12345678")
        for bad_target in ("http://127.0.0.1:8765/api/settings", "https://evil.example.com/captions"):
            with self.assertRaises(course_tracks.CourseError):
                handler.redirect_request(req, None, 302, "Found", {}, bad_target)

        track_info = course_tracks.CourseTrack.create(self.ctx, {"track_id": "cs-yt-man", "title": "Manual YT"})
        track = course_tracks.CourseTrack(self.ctx, track_info["track_id"])
        reg = youtube_ingest.register_youtube_assets(
            track,
            "https://youtu.be/dQw4w9WgXcQ",
            title="Manual Caption Lecture",
            transcript_text="First concept explanation\nSecond concept with code example",
        )
        with track.resolve_track_asset(reg["transcript_asset_id"], "transcript") as (_row, fh):
            parsed = course_ingest.transcript(fh.read().decode("utf-8"))
            self.assertEqual(len(parsed["segments"]), 2)

    def test_supplement_links_crud(self):
        self.assertIsNone(youtube_ingest.get_supplement(self.ctx, "D1/main"))
        rec = youtube_ingest.set_supplement(self.ctx, "D1/main", "https://youtu.be/dQw4w9WgXcQ", "HTTP 基础拓展")
        self.assertEqual(rec["video_id"], "dQw4w9WgXcQ")
        loaded = youtube_ingest.get_supplement(self.ctx, "D1/main")
        self.assertEqual(loaded["title"], "HTTP 基础拓展")

        res = youtube_ingest.delete_supplement(self.ctx, "D1/main")
        self.assertTrue(res["removed"])
        self.assertIsNone(youtube_ingest.get_supplement(self.ctx, "D1/main"))


if __name__ == "__main__":
    unittest.main()
