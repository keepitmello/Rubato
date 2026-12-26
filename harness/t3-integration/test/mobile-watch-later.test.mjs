import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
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
    assert.match(header, /useRememberThreadSearch/);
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
  const helper = readFileSync(
    new URL('../overlay/apps/mobile/src/features/rubato-shell/rubatoThreadRowActions.ts', import.meta.url),
    'utf8',
  );
  const menu = helper.split('const menuActions: MenuAction[] = [')[1].split('];')[0];
  assert.deepEqual([...menu.matchAll(/id: "([^"]+)"/g)].map((match) => match[1]),
    ['settle', 'watch-later', 'pin', 'select', 'rename', 'archive']);
  assert.doesNotMatch(menu, /subactions|delete/);
  const source = applied('threads/thread-list-items.tsx').split('export const ThreadListRow =')[1];
  assert.match(source, /buildRubatoThreadRowActions\(/);
  assert.match(source, /actions=\{\s*triageOnly\s*\?\s*rubatoRow\.menuActions/);
  assert.match(source, /onPressAction=\{rubatoRow\.handleMenuAction\}/);
  assert.match(source, /fullSwipeAction="primary"[\s\S]*primaryAction=\{rubatoRow\.primaryAction\}\s+secondaryAction=\{rubatoRow\.secondaryAction\}/);
  assert.doesNotMatch(source, /<CustomSnoozeSheet|onDelete=\{handleDelete\}/);
});

test('full swipe settles active and saved rows; the second button saves or restores', options, () => {
  const helper = readFileSync(
    new URL('../overlay/apps/mobile/src/features/rubato-shell/rubatoThreadRowActions.ts', import.meta.url),
    'utf8',
  );
  const body = stripTypeScriptTypes(
    helper
      .replace(/^import[^\n]*\n/gm, '')
      .replace(/^export /gm, ''),
  );
  const build = runInNewContext(`${body}\nbuildRubatoThreadRowActions`, {
    threadCanArchive: () => true,
  });
  for (const [variant, watchLater, settlementSupported, first, second] of [
    ['card', false, true, 'Settle', 'Later'],
    ['folder', true, true, 'Settle', 'Unsave'],
    ['slim', false, true, 'Unsettle', 'Later'],
    ['folder', true, false, 'Unsave', undefined],
  ]) {
    const calls = [];
    const thread = { environmentId: 'e', id: 't', watchLater, title: 'sample', pinnedAt: null };
    const row = build({
      thread, variant, inFolder: variant === 'folder', groupEnd: true, snoozedRow: false,
      canOperateThread: true, triageOnly: false, settlementSupported, pinningSupported: true,
      copy: (key) => key,
      onSettleThread: (r) => calls.push(['Settle', r]),
      onUnsettleThread: (r) => calls.push(['Unsettle', r]),
      onWatchLater: ([r], save) => calls.push([save ? 'Later' : 'Unsave', r]),
      onPinThread: () => {}, onUnpinThread: () => {}, onRenameThread: () => {}, onArchiveThread: () => {},
    });
    assert.deepEqual([row.primaryAction?.label, row.secondaryAction?.label], [first, second]);
    row.primaryAction?.onPress();
    row.secondaryAction?.onPress();
    assert.deepEqual(calls, [first, second].filter(Boolean).map((label) => [label, thread]));
  }
});

test('the single-line folder surface draws the native rail and ends the drawer before pins', options, () => {
  const helper = readFileSync(
    new URL('../overlay/apps/mobile/src/features/rubato-shell/rubatoThreadRowActions.ts', import.meta.url),
    'utf8',
  );
  assert.match(helper, /const savedChild = saved && input\.inFolder/);
  assert.match(helper, /savedChild && input\.groupEnd \? "mb-2"/);
  const source = applied('threads/thread-list-items.tsx');
  assert.match(source, /const savedChild = rubatoRow\.savedChild/);
  assert.match(source, /style=\{slimStyle\}\s*>\s*\{savedChild \? \(\s*<ThreadGroupRail end=\{props.groupEnd === true\}/);
  assert.match(source, /savedChild \? "text-\[15px\]"[\s\S]*?numberOfLines=\{1\}/);
  for (const file of ['home/HomeScreen.tsx', 'threads/ThreadNavigationSidebar.tsx']) {
    assert.match(applied(file), /variant=\{item.item.variant\}[\s\S]*?groupEnd=\{item.item.groupEnd\}/);
  }
});

test('multi-select keeps both directions for mixed sets and never offers delete', options, () => {
  const model = readFileSync(
    new URL('../overlay/apps/mobile/src/features/rubato-shell/rubatoSelectionBarModel.ts', import.meta.url),
    'utf8',
  );
  for (const id of ['pin', 'unpin', 'unsettle', 'remove', 'archive']) assert.ok(model.includes('id: "' + id + '"'));
  assert.doesNotMatch(model, /snooze|regenerate|mark-unread|delete/i);
  const bar = applied('threads/ThreadListSelectionBar.tsx').split('function ThreadListSelectionBar(')[1];
  assert.match(bar, /buildRubatoSelectionBarModel\(/);
  assert.match(bar, /props\.onWatchLater\(rubato\.save\)/);
});
