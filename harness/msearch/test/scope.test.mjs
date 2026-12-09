// The store rule (same as packages/memory-core/src/identity/project.ts) and the default search scopes.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import {
  EMPTY_PROJECT, inScopes, NO_STORE, resolveStore, sanitizeToSlug, searchScopes, shortHash, USER_STORE,
} from '../src/scope.mjs';
import { gitRepo, tempDir } from './helpers.mjs';

describe('resolveStore', () => {
  let tmp;
  let agents;
  let home;
  beforeEach(() => {
    tmp = tempDir('msearch-scope-');
    agents = path.join(tmp.dir, 'memory', 'agents');
    home = path.join(tmp.dir, 'home');
    mkdirSync(home);
  });
  afterEach(() => tmp.cleanup());
  const record = (store, roots) => {
    mkdirSync(path.join(agents, store), { recursive: true });
    writeFileSync(path.join(agents, store, 'store.json'), JSON.stringify({ roots }));
  };

  test('a git subfolder resolves to the root store and creates nothing', () => {
    const repo = gitRepo(path.join(tmp.dir, 'work', 'Hash-Game'));
    mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
    assert.equal(resolveStore(path.join(repo, 'src', 'deep'), agents, home), 'hash-game');
    assert.equal(require_exists(agents), false);
  });

  test('same-basename repos get distinct names', () => {
    const first = gitRepo(path.join(tmp.dir, 'a', 'app'));
    const second = gitRepo(path.join(tmp.dir, 'b', 'app'));
    record('app', [first]);
    assert.equal(resolveStore(first, agents, home), 'app');
    assert.equal(resolveStore(second, agents, home), `app-${shortHash(second)}`);
  });

  test('a store.json root wins over the basename', () => {
    const repo = gitRepo(path.join(tmp.dir, 'renamed-checkout'));
    record('shared', [repo]);
    assert.equal(resolveStore(repo, agents, home), 'shared');
  });

  test('home resolves to home and a folder below it does not', () => {
    mkdirSync(path.join(home, 'Downloads'));
    assert.equal(resolveStore(home, agents, home), 'home');
    assert.equal(resolveStore(path.join(home, 'Downloads'), agents, home), null);
  });

  test('a plain folder has no store', () => {
    const plain = path.join(tmp.dir, 'scratch');
    mkdirSync(plain);
    assert.equal(resolveStore(plain, agents, home), null);
  });

  test('the folder config name wins over the repository', () => {
    const repo = gitRepo(path.join(tmp.dir, 'rubato-lab'));
    mkdirSync(path.join(repo, '.rubato'));
    writeFileSync(path.join(repo, '.rubato', 'rubato.jsonc'), '{\n  // shared\n  "memory": { "agent": "rubato" }\n}\n');
    assert.equal(resolveStore(repo, agents, home), 'rubato');
  });
});

function require_exists(p) {
  try { return Boolean(require_stat(p)); } catch { return false; }
}
import { statSync as require_stat } from 'node:fs';

test('slug matches the engine rule', () => {
  assert.equal(sanitizeToSlug('élan'), 'elan');
  assert.equal(sanitizeToSlug('漢字'), 'agent');
  assert.equal(sanitizeToSlug(' -x- '), 'x');
});

describe('searchScopes', () => {
  test('default is the current store and the user store', () => {
    const { scopes, notice } = searchScopes('rubato', ['rubato', USER_STORE]);
    assert.deepEqual([...scopes].sort(), ['rubato', USER_STORE].sort());
    assert.equal(notice, null);
  });
  test('no store means the user store only, with a notice', () => {
    const { scopes, notice } = searchScopes(null, []);
    assert.deepEqual([...scopes], [USER_STORE]);
    assert.equal(notice, NO_STORE);
  });
  test('an unindexed project still searches it and says so', () => {
    const { scopes, notice } = searchScopes('fresh', [USER_STORE]);
    assert.ok(scopes.has('fresh'));
    assert.equal(notice, EMPTY_PROJECT);
  });
  test('-a, --scope and -u', () => {
    assert.equal(searchScopes('x', [], { everything: true }).scopes, null);
    assert.deepEqual([...searchScopes('x', [], { scope: 'other' }).scopes], ['other']);
    assert.deepEqual([...searchScopes('x', [], { userOnly: true }).scopes], [USER_STORE]);
  });
  test('inScopes reads the first path segment', () => {
    assert.equal(inScopes('rubato/repo/decisions/a.md', new Set(['rubato'])), true);
    assert.equal(inScopes('other/repo/a.md', new Set(['rubato'])), false);
    assert.equal(inScopes('anything', null), true);
  });
});
