// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- test fixtures use real temp files and timestamps
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  RETAINED_MEDIA_MAX_AGE_MS,
  drainMediaRetention,
  extractAbsoluteMarkdownMediaPaths,
  findRetainedMediaFile,
  retainMarkdownMedia,
  retainMediaFile,
  vacuumRetainedMedia,
} from "./RubatoMediaRetain.ts";

describe("RubatoMediaRetain", () => {
  it("retains markdown images and falls back to the retained copy after source deletion", async () => {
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

      await drainMediaRetention();
      rmSync(shot);
      const fallback = findRetainedMediaFile(shot, { dir: cacheDir });
      expect(fallback).toBe(retained[0]);
      expect(readFileSync(fallback!, "utf8")).toBe("fake-png");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("expires retained files after 7 days on lookup and vacuum", async () => {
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

      await drainMediaRetention();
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

  it("queues one destination per path, enforces size limits and vacuums asynchronously", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "rubato-server-queue-"));
    try {
      const dir = path.join(root, "cache");
      const now = Date.now();
      const source = path.join(root, "old.png");
      writeFileSync(source, "old");
      const older = now - RETAINED_MEDIA_MAX_AGE_MS - 1;
      const old = retainMediaFile(source, { dir, now: older });
      expect(existsSync(dir)).toBe(false);
      await drainMediaRetention();
      expect(existsSync(old!)).toBe(true);
      const paths = Array.from({ length: 12 }, (_, i) => path.join(root, `${i}.png`));
      for (const file of paths) {
        writeFileSync(file, file);
        const dest = retainMediaFile(file, { dir, now });
        expect(retainMediaFile(file, { dir, now: older })).toBe(dest);
      }
      const huge = path.join(root, "huge.png");
      writeFileSync(huge, "oversized");
      retainMediaFile(huge, { dir, maxBytes: 2 });
      retainMediaFile(path.join(root, "absent.png"), { dir });
      expect(retainMediaFile("relative.png", { dir })).toBeNull();
      await drainMediaRetention();
      expect(existsSync(old!)).toBe(false);
      expect(readdirSync(dir)).toHaveLength(paths.length);
      for (const file of paths) expect(readFileSync(findRetainedMediaFile(file, { dir, now })!, "utf8")).toBe(file);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
