"""Discussion preferences are explicit booleans and never touch real settings."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import llm


class DiscussionPreferences(unittest.TestCase):
    def test_default_only_titles_first_turn(self):
        with patch.object(llm, "_SETTINGS", {}):
            self.assertEqual(llm.discussion_preferences(), {"retitle_interval": 0})
            self.assertIs(llm.settings_info()["discussion_retitle"], False)

    def test_boolean_roundtrip_and_unrelated_save(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(llm, "SETTINGS_PATH", Path(directory) / "settings.json"), \
                patch.object(llm, "_SETTINGS", {}):
            llm.save_settings({"discussion_retitle": True})
            self.assertEqual(llm.discussion_preferences(), {"retitle_interval": 4})
            llm.save_settings({"model": "fixture"})
            self.assertIs(llm.settings_info()["discussion_retitle"], True)
            llm.save_settings({"discussion_retitle": False})
            self.assertEqual(llm.discussion_preferences(), {"retitle_interval": 0})

    def test_invalid_boolean_never_written(self):
        with patch.object(llm, "_SETTINGS", {}), patch.object(llm, "_write_path") as path:
            for value in ("false", 1, None, [], {}):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    llm.save_settings({"discussion_retitle": value})
            path.assert_not_called()


if __name__ == "__main__":
    unittest.main()
