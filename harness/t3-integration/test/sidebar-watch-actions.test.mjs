import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sidebarIntegrationEdits } from '../sidebar-integration-edits.mjs';

const web = 'apps/web/src/components/';
const applied = (file) => readFile(join(process.env.T3_SOURCE, web, file), 'utf8');
const skip = { skip: !process.env.T3_SOURCE };

test('sidebar owns the watch actions for both layout families', () => {
  const changes = sidebarIntegrationEdits[web + 'sidebar/SidebarThreadRow.tsx'];
  const additions = changes.map(([, text]) => text).join('\n');
  assert.equal(additions.match(/\{quickActions\}/g)?.length, 2);
  assert.equal(additions.match(/<button\b/g)?.length, 2);
  assert.match(additions, /<BookmarkIcon/);
  assert.match(additions, /settled \? handleUnsettleClick : handleSettleClick/);
});

test('card and compact rows share two actions and only the title starts a double-click rename', skip, async () => {
  const row = await applied('sidebar/SidebarThreadRow.tsx');
  assert.doesNotMatch(row, /SnoozeMenuButton|RubatoThreadGroupMenuButton|Discard draft|handleUnpinClick/);
  assert.equal(row.match(/\{quickActions\}/g)?.length, 2);
  assert.equal(row.match(/onDoubleClick=\{handleDoubleClick\}/g)?.length, 1);
  assert.match(row, /onDoubleClick=\{handleDoubleClick\}\s+dir=\{textDirection\(thread.title\)\}/);
  assert.match(row, /const handleDoubleClick[\s\S]*?props.preview[\s\S]*?readEnvironmentScope[\s\S]*?onStartRename\(threadRef, thread.title\)/);
  assert.match(row, /props.onWatchLater\?\.\(threadRef, !thread.watchLater\)/);
});

test('menu paths never discard or delete, including selection, groups and unsent drafts', skip, async () => {
  const sidebar = await applied('Sidebar.tsx');
  const menu = await applied('threadActionMenu.logic.ts');
  const draft = await applied('sidebar/SidebarDraftBlock.tsx');
  const group = await applied('sidebar/SidebarThreadGroup.tsx');
  assert.doesNotMatch(menu, /id: "(?:snooze|unsnooze|delete|discard)"/);
  assert.doesNotMatch(sidebar + draft, /deleteThread\(|deleteSelectedThreadEntries|discardComposerDraft|Discard draft/);
  assert.doesNotMatch(group, /Snooze group|onSnooze|onWake/);
  assert.match(sidebar, /input: \{ threadId: ref.threadId, watchLater \}/);
  assert.match(sidebar, /case "project-settings":[\s\S]*?openProjectSettings\(projectGroup, \{\s+environmentId: thread.environmentId/);
  const selection = sidebar.slice(sidebar.indexOf('const handleMultiSelectContextMenu'), sidebar.indexOf('const handleDraftContextMenu'));
  assert.doesNotMatch(selection, /snooze|mark-unread|regenerate-title/i);
  assert.match(selection, /!canArchive\(thread\)[\s\S]*?await archiveThread\(/);
  assert.match(selection, /setSidebarWatchLater\(ref, !allWatching\)/);
});
