import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  RETAINED_MEDIA_MAX_AGE_MS,
  retainMediaFile,
  retainReplyMedia,
  retainedMediaPath,
  vacuumRetainedMedia,
} from '../home.mjs';

test('retainReplyMedia keeps both attached files and inline markdown images after source deletion', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-retain-'));
  try {
    const cacheDir = path.join(root, 'cache');
    const attached = path.join(root, '1365-final-list.png');
    const inline = path.join(root, 'inline-chart.webp');
    const ignored = path.join(root, 'notes.txt');
    writeFileSync(attached, 'png-bytes');
    writeFileSync(inline, 'webp-bytes');
    writeFileSync(ignored, 'plain-text');

    const kept = retainReplyMedia({
      text: `여기 결과!\n\n![차트](${inline})\n![무시](${ignored})`,
      files: [attached],
      dir: cacheDir,
    });

    assert.equal(kept.length, 2);
    rmSync(attached);
    rmSync(inline);

    const attachedCopy = retainedMediaPath(attached, cacheDir);
    const inlineCopy = retainedMediaPath(inline, cacheDir);
    assert.equal(readFileSync(attachedCopy, 'utf8'), 'png-bytes');
    assert.equal(readFileSync(inlineCopy, 'utf8'), 'webp-bytes');
    assert.equal(existsSync(retainedMediaPath(ignored, cacheDir)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('vacuumRetainedMedia removes copies older than 7 days and keeps newer ones', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-vacuum-'));
  try {
    const cacheDir = path.join(root, 'cache');
    const oldSrc = path.join(root, 'old.png');
    const freshSrc = path.join(root, 'fresh.png');
    writeFileSync(oldSrc, 'old');
    writeFileSync(freshSrc, 'fresh');

    const now = 1_800_000_000_000;
    const oldCopy = retainMediaFile(oldSrc, { dir: cacheDir, now: now - RETAINED_MEDIA_MAX_AGE_MS - 60_000 });
    const freshCopy = retainMediaFile(freshSrc, { dir: cacheDir, now: now - 60_000 });
    assert.ok(oldCopy && freshCopy);

    // Ensure mtime reflects the simulated ages.
    const expiredDate = new Date(now - RETAINED_MEDIA_MAX_AGE_MS - 60_000);
    utimesSync(oldCopy, expiredDate, expiredDate);

    const removed = vacuumRetainedMedia({ dir: cacheDir, maxAgeMs: RETAINED_MEDIA_MAX_AGE_MS, now, force: true });
    assert.equal(removed, 1);
    assert.equal(existsSync(oldCopy), false);
    assert.equal(existsSync(freshCopy), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
