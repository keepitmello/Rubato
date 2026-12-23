// Segno switched off can be turned on from the app's rail (intent companion-segno rev 8): the button
// shows, dimmed, whenever Segno is off — on a device that never turned it on too — and one click
// saves `enabled: true`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { companionRailAction } from '../overlay/apps/web/src/components/sidebar/rubatoCompanionRailAction.ts';
import { companionEdits } from '../companion-edits.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('an off companion can be turned on with or without an existing conversation', () => {
  for (const id of ['segno', 'other']) for (const threadId of [null, 'existing-thread']) {
    assert.deepEqual(companionRailAction({ id, threadId, settings: { enabled: false } }, 'environment'),
      { kind: 'enable', companionId: id, environmentId: 'environment' });
  }
});

test('a running companion opens only its own thread; missing connection or thread opens settings', () => {
  assert.equal(companionRailAction({ id: 'segno', threadId: null, settings: { enabled: true } }, 'env').kind, 'wait');
  const item = { id: 'other', threadId: 'own-thread', settings: { enabled: true } };
  assert.deepEqual(companionRailAction(item, 'environment'),
    { kind: 'open', companionId: 'other', environmentId: 'environment', threadId: 'own-thread' });
  assert.deepEqual(companionRailAction({ ...item, threadId: null }, 'environment'), { kind: 'settings', companionId: 'other' });
  assert.deepEqual(companionRailAction(item, null), { kind: 'settings', companionId: 'other' });
});

test('companion unread indicator is a left-edge pill matching the active rail bar', async () => {
  const rail = await readFile(
    path.join(here, '../overlay/apps/web/src/components/sidebar/RubatoProjectRail.tsx'),
    'utf8',
  );
  const unreadSpan = rail.match(/<span[^>]*data-rubato-unread-dot=""[^>]*\/>/);
  assert.ok(unreadSpan, 'expected data-rubato-unread-dot indicator in RubatoProjectRail.tsx');
  assert.match(unreadSpan[0], /-left-\[8px\]/);
  assert.match(unreadSpan[0], /h-2\.5 w-\[3px\]/);
  assert.match(unreadSpan[0], /rounded-r-full bg-primary/);
  assert.doesNotMatch(unreadSpan[0], /ring-sidebar/);
});

test('threadVisits patch advances visitedAt to latestRun.completedAt when it outpaces updatedAt', () => {
  const hunks = companionEdits['packages/client-runtime/src/state/threadVisits.ts'];
  assert.ok(Array.isArray(hunks) && hunks.length > 0, 'expected threadVisits.ts patch in companion-edits.mjs');
  const replacement = hunks[0][1];
  assert.match(replacement, /shell\.latestRun\?\.completedAt/);
  assert.match(replacement, /latestCompletedAtMs > updatedAtMs/);
});
