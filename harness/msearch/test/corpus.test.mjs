// What gets indexed: the selected corpus, linked folders once, exclusions, and stable names.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { corpusFiles, fileId, relPath } from '../src/corpus.mjs';
import { tempDir, write } from './helpers.mjs';

const configFor = (root, extra = {}) => loadConfig({ HOME: path.dirname(root), MSEARCH_ROOT: root, ...extra });

describe('corpus', () => {
  let tmp;
  beforeEach(() => { tmp = tempDir('msearch-corpus-'); });
  afterEach(() => tmp.cleanup());

  test('an include list selects files and folders, archives inside it included, extra excludes honored', () => {
    const root = tmp.dir;
    const included = [
      'memory/2026-01-01.md', 'memory/archive/2025.md', 'memory/legacy/original.md', 'memory/diary/2026-01-01.md',
      'USER.md', 'SOUL.md', 'MEMORY.md', 'COMPANION.md', 'TOOLS.md', 'IDENTITY.md', 'docs/txgame/current.md',
    ];
    const omitted = ['memory/diary/raw/private.md', 'memory/backups/copy.md', 'notes/permanent.md', 'docs/other.md', 'system.md'];
    for (const rel of [...included, ...omitted]) write(path.join(root, rel), rel);
    const sources = ['memory', 'docs/txgame', 'USER.md', 'SOUL.md', 'MEMORY.md', 'COMPANION.md', 'TOOLS.md', 'IDENTITY.md'];
    const config = configFor(root, { MSEARCH_INCLUDE: JSON.stringify(sources), MSEARCH_EXCLUDE: JSON.stringify(['diary/raw/']) });
    assert.deepEqual(new Set(corpusFiles(config).map((f) => f.rel)), new Set(included));
    write(path.join(root, 'memory/new.md'), 'new record');
    assert.ok(corpusFiles(config).some((f) => f.rel === 'memory/new.md'));
    unlinkSync(path.join(root, 'memory/new.md'));
    assert.ok(!corpusFiles(config).some((f) => f.rel === 'memory/new.md'));
  });

  test('absolute or parent include paths are refused', () => {
    assert.throws(() => configFor(tmp.dir, { MSEARCH_INCLUDE: '["../x"]' }), /relative paths/);
    assert.throws(() => configFor(tmp.dir, { MSEARCH_INCLUDE: '["/etc"]' }), /relative paths/);
  });

  test('.git, runtime and backups are excluded while store archive folders stay indexed for rank decay', () => {
    const root = tmp.dir;
    for (const rel of ['rubato/repo/decisions/live.md', 'rubato/repo/archive/decisions/old.md', 'user/repo/archive/constraints/old.md',
      'archive/decisions/direct.md', 'rubato/repo/.git/x.md', 'rubato/runtime/e.md', 'rubato/backups/f.md']) write(path.join(root, rel), '# doc\n');
    assert.deepEqual(corpusFiles(configFor(root)).map((f) => f.rel), [
      'archive/decisions/direct.md',
      'rubato/repo/archive/decisions/old.md',
      'rubato/repo/decisions/live.md',
      'user/repo/archive/constraints/old.md',
    ]);
  });

  test('a store without links indexes markdown only, hidden folders included, Upper.MD not', () => {
    const root = path.join(tmp.dir, 'memory');
    for (const rel of ['MEMORY.md', 'decisions/a.md', 'decisions/deep/b.md', '.hidden/c.md', 'notes.txt', 'x.md.bak', 'Upper.MD']) write(path.join(root, rel), '# x\n');
    mkdirSync(path.join(root, 'dir.md'));
    assert.deepEqual(corpusFiles(configFor(root)).map((f) => f.rel), ['.hidden/c.md', 'MEMORY.md', 'decisions/a.md', 'decisions/deep/b.md']);
  });
});

describe('linked folders', () => {
  let tmp;
  beforeEach(() => { tmp = tempDir('msearch-links-'); });
  afterEach(() => tmp.cleanup());

  test('a linked folder is indexed once even through a loop', () => {
    const root = path.join(tmp.dir, 'memory');
    write(path.join(root, 'own.md'), '# mine\n');
    const docs = path.join(tmp.dir, 'repo', 'docs', 'companies');
    write(path.join(docs, 'acme.md'), '# acme\n');
    mkdirSync(path.join(root, 'ref'), { recursive: true });
    symlinkSync(docs, path.join(root, 'ref', 'companies'), 'dir');
    symlinkSync(root, path.join(docs, 'back'), 'dir');
    const found = corpusFiles(configFor(root)).map((f) => f.rel).sort();
    assert.deepEqual(found, ['~/repo/docs/companies/acme.md', 'own.md'].sort());
  });

  test('two loops in one folder end and find each file once', () => {
    const root = path.join(tmp.dir, 'memory');
    write(path.join(root, 'a', 'n.md'), '# n\n');
    symlinkSync('..', path.join(root, 'a', 'up'), 'dir');
    symlinkSync('../a', path.join(root, 'a', 'self'), 'dir');
    assert.deepEqual(corpusFiles(configFor(root)).map((f) => f.rel), ['a/n.md']);
  });

  test('a linked file outside the root never shares a name with one inside', () => {
    const home = path.join(tmp.dir, 'home');
    const root = path.join(home, 'memory');
    write(path.join(root, 'work', 'context.md'), '# inside\n');
    write(path.join(home, 'work', 'context.md'), '# outside\n');
    mkdirSync(path.join(root, 'ref'), { recursive: true });
    symlinkSync(path.join(home, 'work'), path.join(root, 'ref', 'work'), 'dir');
    const config = loadConfig({ HOME: home, MSEARCH_ROOT: root });
    const names = corpusFiles(config).map((f) => f.rel).sort();
    assert.deepEqual(names, ['work/context.md', '~/work/context.md']);
    assert.equal(new Set(names.map(fileId)).size, 2);
    assert.equal(relPath(path.join(root, 'ref', 'work', 'context.md'), root, home), '~/work/context.md');
  });
});

test('names use forward slashes on every platform', () => {
  const tmp = tempDir();
  try {
    const root = tmp.dir;
    writeFileSync(path.join(root, 'a.md'), 'x');
    write(path.join(root, 'b', 'c.md'), 'x');
    assert.deepEqual(corpusFiles(configFor(root)).map((f) => f.rel), ['a.md', 'b/c.md']);
  } finally {
    tmp.cleanup();
  }
});
