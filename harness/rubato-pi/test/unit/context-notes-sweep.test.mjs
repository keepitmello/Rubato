import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { databasePath, removeStaleDatabases, DATABASE_RETENTION_MS } from '../../src/context-notes/store.mjs';

test('background sweep yields, closes old SQLite handles before deletion, and skips busy or recent records', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rb-notes-sweep-'));
  let active;
  t.after(() => { active?.close(); rmSync(root, { recursive: true, force: true }); });
  const paths = Array.from({ length: 24 }, (_, i) => databasePath(root, String(i)));
  mkdirSync(dirname(paths[0]));
  for (const file of paths) {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE notes(x)');
    db.close();
    utimesSync(file, 1, 1);
  }
  active = new DatabaseSync(paths[0]);
  active.exec('BEGIN IMMEDIATE; INSERT INTO notes VALUES (1)');
  utimesSync(`${paths[0]}-wal`, 1, 1);
  utimesSync(paths[1], new Date(), new Date());
  const pending = removeStaleDatabases(root, { now: DATABASE_RETENTION_MS + 5000 });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(paths.some((file, i) => i > 1 && existsSync(file)));
  assert.deepEqual(new Set(await pending), new Set(paths.slice(2)));
  assert.ok(existsSync(paths[0]) && existsSync(paths[1]));
  for (const file of paths.slice(2)) for (const suffix of ['', '-wal', '-shm']) assert.ok(!existsSync(file + suffix));
});
