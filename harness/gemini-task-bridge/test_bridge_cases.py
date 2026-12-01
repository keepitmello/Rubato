#!/usr/bin/env python3
"""Regression unit tests for gemini-task-bridge prompt framing and reply extraction."""
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import gemini_task_bridge as tb


class TestBridgeCases(unittest.TestCase):
    def test_local_prompt_is_slim_and_echo_immune(self):
        p = tb.build_framed_prompt(
            "20261201-120000-abcdef",
            "rt_carbon_123456",
            None,
            "Read 데이터.txt",
            Path("/tmp/out.json"),
            adapter="local",
        )
        self.assertIn("[[T3_BRIDGE_START:20261201-120000-abcdef]]", p)
        self.assertNotIn("[[T3_BRIDGE_DONE:20261201-120000-abcdef]]", p)
        self.assertNotIn("outbox", p)
        self.assertNotIn("Auto-Dispatch", p)
        self.assertIn("--- TASK ---\nRead 데이터.txt", p)

    def test_extract_strips_accordion_and_ui_chrome(self):
        raw = (
            "Providing requested pong word response\n"
            "expand_more\n"
            "search_activity\n"
            "Working on it..\n"
            "pong\n"
            "Rename this chat\n"
            "[[T3_BRIDGE_DONE:t1]]"
        )
        ok, msg = tb.extract_gemini_reply(raw, "t1")
        self.assertTrue(ok)
        self.assertEqual(msg, "pong")

    def test_extract_preserves_markdown_table_and_code_block(self):
        body = (
            "| A | B |\n"
            "|---|---|\n"
            "| 1 | 2 |\n"
            "```python\n"
            'print("CODE_WIDGET_OK")\n'
            "```"
        )
        raw = f"Generating table and code\nexpand_more\n{body}\n[[T3_BRIDGE_DONE:t2]]"
        ok, msg = tb.extract_gemini_reply(raw, "t2")
        self.assertTrue(ok)
        self.assertEqual(msg, body)

    def test_extract_followup_turn_excludes_prior_turn(self):
        chunks = [
            "Topic: demo\nReply only with: READY",
            "READY",
            "[[T3_BRIDGE_START:t1]]\n--- TASK ---\nturn 1",
            "TURN1_OUTPUT\n[[T3_BRIDGE_DONE:t1]]",
            "[[T3_BRIDGE_START:t2]]\n--- TASK ---\nturn 2",
            "Thinking it through",
            "expand_more",
            "TURN2_OUTPUT\n[[T3_BRIDGE_DONE:t2]]",
        ]
        ok, msg = tb.extract_gemini_reply("\n".join(chunks), "t2", current_chunks=chunks)
        self.assertTrue(ok)
        self.assertEqual(msg, "TURN2_OUTPUT")


if __name__ == "__main__":
    unittest.main()


class TestUnicodeNormalization(unittest.TestCase):
    def test_nfc_matches_apfs_nfd_korean_folder_names(self):
        import unicodedata
        import bridge_ax

        nfc = "gemini-test-한글 폴더"
        nfd = unicodedata.normalize("NFD", nfc)
        self.assertNotEqual(nfc, nfd)
        self.assertEqual(bridge_ax._nfc(nfc), bridge_ax._nfc(nfd))
        self.assertIn(bridge_ax._nfc(nfc), bridge_ax._nfc(f"Allow Gemini to access files in {nfd}?"))
