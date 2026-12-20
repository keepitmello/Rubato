import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mobileEdits } from '../mobile/index.mjs';
import { sidebarLookEdits } from '../sidebar-look-edits.mjs';

const pin = JSON.parse(readFileSync(new URL('../upstream.json', import.meta.url), 'utf8'));
function applied(relative) {
  const file = 'apps/mobile/src/features/' + relative;
  let text = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', pin.upstreamCommit + ':' + file], { encoding: 'utf8' });
  for (const [anchor, addition, mode] of [...(sidebarLookEdits[file] ?? []), ...mobileEdits[file]]) {
    assert.equal(text.split(anchor).length, 2, file + ': ' + anchor.slice(0, 75));
    text = text.replace(anchor, mode === 'replace' ? addition : addition + anchor);
  }
  return text;
}
const options = { skip: !process.env.T3_SOURCE };

test('one project chip includes visibility and environment choices even with no projects showing', options, () => {
  const filters = applied('home/ThreadListFilters.tsx');
  assert.equal(filters.match(/<ListFilterMenu/g)?.length, 1);
  assert.match(filters, /Projects shown/);
  assert.match(filters, /choice.onPress\(\)/);
  assert.match(filters, /props.onEnvironmentChange/);
  assert.doesNotMatch(filters, /ProjectVisibilityPill|ToggleSelectionMode|<Chip/);
  const home = applied('home/HomeScreen.tsx');
  assert.match(home, /!hasAnyThreads && !props.projectVisibilityActive/);
  assert.doesNotMatch(home, /Platform.OS === "ios" && workspace \? \(\s*<ThreadListFilters/);
  const side = applied('threads/ThreadNavigationSidebar.tsx');
  assert.match(side, /ListHeaderComponent=\{projectFilter\}/);
  assert.match(side, /\{projectFilter\}\s*\{listItems.length === 0/);
  for (const file of ['layout/workspace/WorkspaceListHeader.tsx', 'layout/workspace/WorkspaceListHeader.android.tsx']) {
    const header = applied(file);
    assert.match(header, /searchHistory.menu/);
    assert.doesNotMatch(header, /props.filter/);
  }
});

test('both thread surfaces render the drawer and pass the same metadata action', options, () => {
  for (const file of ['home/HomeScreen.tsx', 'threads/ThreadNavigationSidebar.tsx']) {
    const source = applied(file);
    assert.match(source, /<WatchLaterDrawer/);
    assert.match(source, /snoozeEnvironmentIds: NO_SNOOZE_SHELF/);
    assert.match(source, /onWatchLater=\{.*\.setWatchLater\}/);
  }
  const actions = applied('home/useThreadListActions.ts');
  assert.match(actions, /updateThreadMetadata\(\{\s*environmentId: thread.environmentId,\s*input: \{ threadId: thread.id, watchLater \}/);
});

test('six flat long-press actions and two safe swipe targets', options, () => {
  const source = applied('threads/thread-list-items.tsx').split('export const ThreadListRow =')[1];
  const menu = source.split('const menuActions: MenuAction[] = [')[1].split('];')[0];
  assert.deepEqual([...menu.matchAll(/id: "([^"]+)"/g)].map((match) => match[1]),
    ['settle', 'watch-later', 'pin', 'select', 'rename', 'archive']);
  assert.doesNotMatch(menu, /subactions|delete/);
  assert.match(source, /primaryAction = canSave \? laterAction : settleAction/);
  assert.match(source, /secondaryAction = canSave \? settleAction : null/);
  assert.doesNotMatch(source, /<CustomSnoozeSheet|onDelete=\{handleDelete\}|resolveThreadSwipeButtons/);
});

test('multi-select keeps both directions for mixed sets and never offers delete', options, () => {
  const bar = applied('threads/ThreadListSelectionBar.tsx').split('function ThreadListSelectionBar(')[1];
  for (const id of ['pin', 'unpin', 'unsettle', 'remove', 'archive']) assert.ok(bar.includes('id: "' + id + '"'));
  assert.match(bar, /props.onWatchLater\(save\)/);
  assert.doesNotMatch(bar, /snooze|regenerate|mark-unread|delete/i);
});
