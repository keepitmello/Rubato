"""Tests for git-history recency, archive exclusion, per-document scoring, and age stamps."""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import msearch_config as config

HERE = Path(__file__).resolve().parent


def _load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


try:
    indexer = _load("memory_index_test_mod", "memory-index.py")
    search = _load("memory_search_test_mod", "memory-search.py")
except ImportError:
    indexer = None
    search = None


class ArchiveExclusionTest(unittest.TestCase):
    def test_store_archive_folder_is_excluded_from_corpus(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            live = root / "rubato/repo/decisions/live.md"
            archived = root / "rubato/repo/archive/decisions/old.md"
            user_archived = root / "user/repo/archive/constraints/old.md"
            top_archived = root / "archive/decisions/direct.md"
            for p in (live, archived, user_archived, top_archived):
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("# doc\n", encoding="utf-8")
            with mock.patch.object(config, "CORPUS_PATHS", None):
                found = {p.relative_to(root).as_posix() for p in config.corpus_files(root)}
            self.assertEqual(found, {"rubato/repo/decisions/live.md"})


@unittest.skipIf(indexer is None, "memory-index dependencies are not installed")
class GitAgeAndChunkingTest(unittest.TestCase):
    def _git(self, repo: Path, *args: str, env: dict[str, str] | None = None) -> None:
        full_env = {**os.environ, **(env or {})}
        subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=full_env)

    def test_git_substantive_mtime_skips_no_bump_and_translate_commits(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self._git(repo, "init")
            self._git(repo, "config", "user.email", "test@example.com")
            self._git(repo, "config", "user.name", "Test")

            doc = repo / "decisions" / "cache.md"
            doc.parent.mkdir(parents=True, exist_ok=True)
            doc.write_text("---\ndescription: Cache rule\n---\n\n## Conclusion\n- Keep prefix.\n", encoding="utf-8")
            self._git(repo, "add", ".")
            t1 = 1_700_000_000
            self._git(
                repo, "commit", "-m", "record cache rule",
                env={"GIT_AUTHOR_DATE": f"{t1} +0000", "GIT_COMMITTER_DATE": f"{t1} +0000"},
            )

            # Maintenance commit with Rubato-No-Bump-Age trailer should not bump age.
            doc.write_text("---\ndescription: Cache rule\n---\n\n## Conclusion\n- Keep prefix clean.\n", encoding="utf-8")
            self._git(repo, "add", ".")
            t2 = 1_710_000_000
            self._git(
                repo, "commit", "-m", "dream: tidy cache rule\n\nRubato-No-Bump-Age: true",
                env={"GIT_AUTHOR_DATE": f"{t2} +0000", "GIT_COMMITTER_DATE": f"{t2} +0000"},
            )

            # Historical translation commit should not bump age either.
            doc.write_text("---\ndescription: Cache rule (en)\n---\n\n## Conclusion\n- Keep prefix clean.\n", encoding="utf-8")
            self._git(repo, "add", ".")
            t3 = 1_720_000_000
            self._git(
                repo, "commit", "-m", "dream: translate 1 record(s) into English (batch 1/1)",
                env={"GIT_AUTHOR_DATE": f"{t3} +0000", "GIT_COMMITTER_DATE": f"{t3} +0000"},
            )

            indexer._git_root_cache.clear()
            indexer._git_mtime_cache.clear()
            self.assertEqual(int(indexer.git_substantive_mtime(doc)), t1)

            # A substantive commit updates the age.
            doc.write_text("---\ndescription: Cache rule updated\n---\n\n## Conclusion\n- Keep prefix + model.\n", encoding="utf-8")
            self._git(repo, "add", ".")
            t4 = 1_730_000_000
            self._git(
                repo, "commit", "-m", "update cache rule after incident",
                env={"GIT_AUTHOR_DATE": f"{t4} +0000", "GIT_COMMITTER_DATE": f"{t4} +0000"},
            )
            indexer._git_mtime_cache.clear()
            self.assertEqual(int(indexer.git_substantive_mtime(doc)), t4)

    def test_frontmatter_description_and_chunk_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            doc = Path(tmp) / "huge.md"
            sections = "\n\n".join(f"## Section {i}\n" + ("word " * 800) for i in range(10))
            content = (
                '---\ndescription: "Why cache prefix stays fixed"\n---\n\n'
                "# Cache Prefix\n\n## Conclusion\n- Keep it fixed.\n\n"
                + sections
            )
            doc.write_text(content, encoding="utf-8")
            chunks = indexer.chunk_markdown(content, doc)
            self.assertLessEqual(len(chunks), indexer.MAX_CHUNKS_PER_FILE)
            self.assertEqual(chunks[0].chunk_idx, "summary")
            self.assertEqual(chunks[0].description, "Why cache prefix stays fixed")
            self.assertIn("Why cache prefix stays fixed", chunks[0].content)


@unittest.skipIf(search is None, "memory-search dependencies are not installed")
class RankingAndFormattingTest(unittest.TestCase):
    def test_dedupe_collapses_per_document_and_excludes_archive(self) -> None:
        items = [
            {"rel_path": "rubato/repo/archive/decisions/old.md", "section": "Summary", "content": "old", "key": ""},
            {"rel_path": "rubato/repo/decisions/a.md", "section": "Summary", "content": "first chunk", "key": ""},
            {"rel_path": "rubato/repo/decisions/a.md", "section": "Rationale", "content": "second chunk", "key": ""},
            {"rel_path": "rubato/repo/decisions/b.md", "section": "Summary", "content": "other doc", "key": ""},
        ]
        out = search.dedupe_results(items, limit=5)
        self.assertEqual([m["rel_path"] for m in out], ["rubato/repo/decisions/a.md", "rubato/repo/decisions/b.md"])

    def test_strong_semantic_match_rescued_beyond_slot_zero(self) -> None:
        candidates = [
            {"rel_path": "a.md", "rank_score": 9.0, "rank_reasons": ["token_overlap=1/4"], "_vector_checked": True, "_semantic_distance": 0.75},
            {"rel_path": "b.md", "rank_score": 7.5, "rank_reasons": [], "_vector_checked": True, "_semantic_distance": 0.42, "_semantic_document_gap": 0.05},
        ]
        trusted = search.trusted_results(candidates)
        self.assertEqual([m["rel_path"] for m in trusted], ["b.md"])

    def test_format_context_includes_age_stamp_and_verification_cue(self) -> None:
        ten_days_ago = (datetime.now(timezone.utc) - timedelta(days=10)).timestamp()
        rendered = search.format_context(
            [
                {
                    "title": "cache-key",
                    "section": "Conclusion",
                    "rel_path": "rubato/repo/decisions/cache-key.md",
                    "mtime": str(ten_days_ago),
                    "content": "Keep the prefix stable.",
                }
            ],
            include_paths=True,
        )
        self.assertIn(search.VERIFY_CUE, rendered)
        self.assertIn("[rubato/repo/decisions/cache-key.md] (updated 10d ago)", rendered)


if __name__ == "__main__":
    unittest.main()
