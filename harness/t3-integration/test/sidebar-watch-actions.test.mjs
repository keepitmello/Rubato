import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sidebarIntegrationEdits } from '../sidebar-integration-edits.mjs';

const web = 'apps/web/src/components/';
const overlay = new URL('../overlay/' + web, import.meta.url);
const applied = (file) => readFile(join(process.env.T3_SOURCE, web, file), 'utf8');
const skip = { skip: !process.env.T3_SOURCE };

test('sidebar owns the watch actions for both layout families', async () => {
  const changes = sidebarIntegrationEdits[web + 'sidebar/SidebarThreadRow.tsx'];
  const additions = changes.map(([, text]) => text).join('\n');
  assert.equal(additions.match(/\{quickActions\}/g)?.length, 2);
  assert.match(additions, /<RubatoQuickActions/);
  const helper = await readFile(new URL('sidebar/useRubatoThreadRow.tsx', overlay), 'utf8');
  assert.equal(helper.match(/<button\b/g)?.length, 2);
  assert.match(helper, /<BookmarkIcon/);
  assert.match(helper, /settled \? props\.onUnsettleClick : props\.onSettleClick/);
  assert.match(helper, /props\.onWatchLater\?\.\(threadRef, !thread\.watchLater\)/);
});

test('card and compact rows share two actions and only the title starts a double-click rename', skip, async () => {
  const row = await applied('sidebar/SidebarThreadRow.tsx');
  assert.doesNotMatch(row, /RubatoThreadGroupMenuButton/);
  assert.equal(row.match(/\{quickActions\}/g)?.length, 2);
  assert.match(row, /\{quickActions\}\s+\{true \|\| !hoverControlRenders \? null :/);
  assert.match(row, /\{quickActions\}\s+\{false && hasStatusSlotControls \?/);
  assert.match(row, /false && props\.pinningSupported && canOperateThread && !sortable\?\.isDragging \?/);
  assert.equal(row.match(/onDoubleClick=\{handleDoubleClick\}/g)?.length, 1);
  assert.match(row, /onDoubleClick=\{handleDoubleClick\}\s+dir=\{textDirection\(thread.title\)\}/);
  assert.match(row, /const handleDoubleClick[\s\S]*?props.preview[\s\S]*?readEnvironmentScope[\s\S]*?onStartRename\(threadRef, thread.title\)/);
});

test('menu paths never discard or delete, including selection, groups and unsent drafts', skip, async () => {
  const sidebar = await applied('Sidebar.tsx');
  const menu = await applied('threadActionMenu.logic.ts');
  const draft = await applied('sidebar/SidebarDraftBlock.tsx');
  const group = await applied('sidebar/SidebarThreadGroup.tsx');
  const actions = await readFile(new URL('sidebar/rubatoSidebarActions.ts', overlay), 'utf8');
  const rubatoMenu = await readFile(new URL('rubatoThreadActionMenu.ts', overlay), 'utf8');
  assert.doesNotMatch(rubatoMenu, /id: "(?:snooze|unsnooze|delete|discard)"/);
  assert.match(menu, /return buildRubatoSidebarThreadMenuItems\(/);
  assert.match(menu, /item\.id !== "snooze" && item\.id !== "unsnooze" && item\.id !== "delete"/);
  assert.match(draft, /\{false && \(\s*<SharedTooltipTrigger[\s\S]*?Discard draft/);
  assert.match(group, /\{false && \(snoozed \?/);
  assert.match(group, /props\.onWatchLater\(!allWatching\)/);
  assert.match(sidebar, /input: \{ threadId: ref.threadId, watchLater \}/);
  assert.match(sidebar, /clicked\.value === "project-settings"[\s\S]*?openProjectSettings\(projectGroup, \{\s+environmentId: thread.environmentId/);
  const selection = sidebar.slice(sidebar.indexOf('const handleMultiSelectContextMenu'), sidebar.indexOf('const handleDraftContextMenu'));
  assert.match(selection, /return showRubatoMultiSelectMenu\(/);
  assert.ok(selection.indexOf('return showRubatoMultiSelectMenu(') < selection.indexOf('const settlingThreads ='));
  assert.doesNotMatch(actions, /snooze|mark-unread|regenerate-title|deleteThread/i);
  assert.match(actions, /!canArchive\(thread\)[\s\S]*?await input\.archiveThread\(/);
  assert.match(actions, /input\.setSidebarWatchLater\(ref, !allWatching\)/);
});
