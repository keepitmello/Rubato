import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSidebarBlockItems, resolveSidebarBlockOrder, watchLaterDrop } from '../overlay/apps/web/src/components/sidebar/rubatoSidebarBlocks.ts';

const saved = { kind: 'thread', section: 'watchLater', key: 'remote:t' };
function list(watchLater, order) {
  return buildSidebarBlockItems({
    order: resolveSidebarBlockOrder(order), watchLater,
    recent: false, title: false, pinned: [], active: [], working: [], settled: [], settledMore: false,
  });
}

test('Watch Later stays above the pins, including on devices with the old section order', () => {
  assert.deepEqual(list([], []).map(item => item.marker), [
    'watch-later-header', 'pinned-header', 'pinned-divider', 'active-placeholder',
    'working-header', 'settled-header', 'settled-placeholder',
  ]);
  const items = list([saved], ['snoozed', 'working', 'threads']);
  assert.equal(items[0].marker, 'watch-later-header');
  assert.equal(items[1], saved);
  assert.ok(items.every(item => item.marker !== 'snoozed-header'));
});

test('the header accepts a release without any visible rows, and the expanded hit area ends before pins', () => {
  const next = { matches: () => false, getBoundingClientRect: () => ({ top: 42 }) };
  const header = { nextElementSibling: next, getBoundingClientRect: () => ({ left: 10, right: 200, top: 10, bottom: 42 }) };
  const list = { querySelector: () => header, getBoundingClientRect: () => ({ bottom: 400 }) };
  for (const source of ['active', 'working', 'settled', 'pinned']) {
    assert.equal(watchLaterDrop(list, {x: 50, y: 20}, source, false), true);
  }
  assert.equal(watchLaterDrop(list, {x: 202, y: 20}, 'active', false), null);
  assert.equal(watchLaterDrop(list, {x: 50, y: 20}, undefined, false), null);
  assert.equal(watchLaterDrop(list, {x: 50, y: 45}, 'active', false), null);
  next.getBoundingClientRect = () => ({ top: 100 });
  header.nextElementSibling = { matches: () => true, nextElementSibling: next };
  assert.equal(watchLaterDrop(list, {x: 50, y: 90}, 'settled', false), true);
  assert.equal(watchLaterDrop(list, {x: 50, y: 100}, 'watchLater', false), null);
  assert.equal(watchLaterDrop(list, {x: 50, y: 100}, 'watchLater', true), false);
});

test('the applied sidebar keeps saved rows on the regular render path and updates metadata on drop', { skip: !process.env.T3_SOURCE }, async () => {
  const sidebar = await readFile(`${process.env.T3_SOURCE}/apps/web/src/components/Sidebar.tsx`, 'utf8');
  assert.doesNotMatch(sidebar, /case "snoozed-header"|`Snoozed`/);
  assert.match(sidebar, /watchLater: rowsOf\(visibleSnoozedThreads, "watchLater"\)/);
  assert.match(sidebar, /setSidebarWatchLater\(scopeThreadRef\(thread.environmentId, thread.id\), watchLater\)/);
  assert.match(sidebar, /input: \{ threadId: activeThread.id, watchLater: false \}/);
  assert.match(sidebar, /snoozeEnvironmentIds: new Set<EnvironmentId>\(\)/);
});
