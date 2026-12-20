import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { watchLaterChange, matchesLegacyGroup, LEGACY_WATCH_LATER_GROUP } from '../overlay/packages/contracts/src/rubatoWatchLater.ts';
import { watchLaterEdits, watchLaterOverlays } from '../watch-later-edits.mjs';
import { integrationEdits, integrationOverlays } from '../apply.mjs';

test('marking and removing Watch Later moves the thread, not its session or ordinary group', () => {
  for (const provider of ['rubato-pi', 'agy-acp']) for (const companion of [true, false]) {
    const thread = {
      provider, companion, pinnedAt: 1, pinOrderKey: 'a', snoozedUntil: 1000, snoozedAt: 10,
      settledOverride: 'settled', settledAt: 1, group: { id: 'work', name: 'Work' },
    };
    const saved = { ...thread, ...watchLaterChange(thread, true, 12) };
    assert.equal(saved.watchLater, true);
    assert.equal(saved.settledOverride, 'active');
    for (const field of ['settledAt', 'pinnedAt', 'pinOrderKey', 'snoozedUntil', 'snoozedAt']) {
      assert.equal(saved[field], null);
    }
    assert.deepEqual(watchLaterChange(saved, true, 20), {});
    assert.deepEqual(watchLaterChange(saved, undefined, 20), {});
    assert.deepEqual(watchLaterChange(thread, false, 20), {});
    const active = { ...saved, ...watchLaterChange(saved, false, 21) };
    assert.equal(active.watchLater, false);
    assert.equal(active.unsettledAt, 21);
    assert.equal(active.group, thread.group);
    assert.equal(active.companion, companion);
    assert.equal(active.provider, provider);
  }
});

test('a stale migration cannot claim a renamed group or a thread that moved', () => {
  const old = { id: 'old', name: LEGACY_WATCH_LATER_GROUP };
  assert.equal(matchesLegacyGroup(old, old.id), true);
  assert.equal(matchesLegacyGroup({ ...old, name: 'Watch Later 2' }, old.id), false);
  assert.equal(matchesLegacyGroup({ ...old, id: 'new' }, old.id), false);
  assert.equal(matchesLegacyGroup(null, old.id), false);
});

test('idle archive excludes saved threads even after the cutoff; old payloads remain eligible', async () => {
  const src = await readFile(new URL('../overlay/apps/server/src/RubatoThreadAutoArchive.ts', import.meta.url), 'utf8');
  const clause = src.match(/AND (json_extract\(t\.payload_json, '\$\.watchLater'\)[^\n]+)/)?.[1];
  assert.ok(clause);
  const db = new DatabaseSync(':memory:');
  try {
    const test = db.prepare(`SELECT 1 FROM (SELECT ? AS payload_json) t WHERE ${clause}`);
    assert.equal(test.get(JSON.stringify({ watchLater: true })), undefined);
    assert.ok(test.get(JSON.stringify({ watchLater: false })));
    assert.ok(test.get('{}'));
  } finally {
    db.close();
  }
});

test('Watch Later installs both snapshot builders, the live patch, and the client command', () => {
  for (const file of watchLaterOverlays) assert.ok(integrationOverlays.includes(file));
  for (const [file, edits] of Object.entries(watchLaterEdits)) {
    for (const edit of edits) assert.ok(integrationEdits[file].includes(edit));
  }
});
