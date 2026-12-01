// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- test fixtures use real temp files and timestamps
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  RETAINED_MEDIA_MAX_AGE_MS,
  extractAbsoluteMarkdownMediaPaths,
  findRetainedMediaFile,
  retainMarkdownMedia,
  retainMediaFile,
  vacuumRetainedMedia,
} from "./RubatoMediaRetain.ts";

describe("RubatoMediaRetain", () => {
  it("retains markdown images and falls back to the retained copy after source deletion", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rubato-server-retain-"));
    try {
      const cacheDir = path.join(root, "cache");
      const shot = path.join(root, "1365-final-list.png");
      writeFileSync(shot, "fake-png");

      const paths = extractAbsoluteMarkdownMediaPaths(
        `완료!\n\n![12-10 접수](<${shot}>)\n![웹](https://example.com/a.png)`,
      );
      expect(paths).toEqual([shot]);

      const retained = retainMarkdownMedia(`![12-10 접수](<${shot}>)`, { dir: cacheDir });
      expect(retained).toHaveLength(1);

      rmSync(shot);
      const fallback = findRetainedMediaFile(shot, { dir: cacheDir });
      expect(fallback).toBe(retained[0]);
      expect(readFileSync(fallback!, "utf8")).toBe("fake-png");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("expires retained files after 7 days on lookup and vacuum", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rubato-server-vacuum-"));
    try {
      const cacheDir = path.join(root, "cache");
      const oldShot = path.join(root, "old.jpg");
      const newShot = path.join(root, "new.jpg");
      writeFileSync(oldShot, "old");
      writeFileSync(newShot, "new");

      const now = 1_800_000_000_000;
      const oldCopy = retainMediaFile(oldShot, { dir: cacheDir, now: now - RETAINED_MEDIA_MAX_AGE_MS - 10_000 });
      const newCopy = retainMediaFile(newShot, { dir: cacheDir, now: now - 10_000 });
      expect(oldCopy).not.toBeNull();
      expect(newCopy).not.toBeNull();

      const expired = new Date(now - RETAINED_MEDIA_MAX_AGE_MS - 10_000);
      utimesSync(oldCopy!, expired, expired);

      const removed = vacuumRetainedMedia({ dir: cacheDir, maxAgeMs: RETAINED_MEDIA_MAX_AGE_MS, now, force: true });
      expect(removed).toBe(1);
      expect(existsSync(oldCopy!)).toBe(false);
      expect(findRetainedMediaFile(oldShot, { dir: cacheDir, now })).toBeNull();
      expect(findRetainedMediaFile(newShot, { dir: cacheDir, now })).toBe(newCopy);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
