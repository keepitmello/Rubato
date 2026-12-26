import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { integrationEdits } from '../apply.mjs';
import { sidebarIntegrationEdits } from '../sidebar-integration-edits.mjs';

// The sidebar looks as on T3 v0.1.0 (sidebar-look-edits.mjs), read from an applied tree.
const applied = (relative) => readFile(path.join(process.env.T3_SOURCE, relative), 'utf8');
const skip = { skip: !process.env.T3_SOURCE };

test('sidebar seams target the pin, not the output of another feature edit', skip, async () => {
  const { upstreamCommit } = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  for (const file of ['apps/web/src/components/Sidebar.tsx', 'apps/web/src/components/sidebar/SidebarThreadRow.tsx']) {
    const original = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${upstreamCommit}:${file}`], { encoding: 'utf8' });
    assert.deepEqual(integrationEdits[file], sidebarIntegrationEdits[file], `${file}: keep a single edit owner`);
    for (const [anchor] of sidebarIntegrationEdits[file]) {
      assert.equal(original.split(anchor).length, 2, `${file}: ${anchor.slice(0, 80)}`);
    }
  }
});

test('a card keeps three lines with the pin beside the time', skip, async () => {
  const row = await applied('apps/web/src/components/sidebar/SidebarThreadRow.tsx');
  const card = row.slice(row.lastIndexOf('data-testid="sidebar-row-card"'));
  // One height for every card; the empty third line still carries the model logo.
  assert.match(card, /--sidebar-card-height/);
  assert.match(row, /keepLines: props\.layout\.keepLines\.length > 0 \? props\.layout\.keepLines : \["bottom"\]/);
  assert.doesNotMatch(card, /metaLineEmpty && "h-auto"/);
  // Top line tokens first, then the pin, then the status slot.
  const topLine = card.indexOf('{renderLine("top", topTokens.slice(leadingTopTokens))}');
  const pin = card.indexOf('{pinIndicator}');
  const status = card.indexOf('group/sidebar-status-slot');
  assert.ok(topLine > 0 && topLine < pin && pin < status, 'top tokens, pin, status in that order');
  assert.match(row, /shouldRecede \? "font-normal" : "font-medium"/);
  // The branch line is the faint gray.
  assert.match(row, /<span className="flex min-w-0 text-muted-foreground\/40">\{branchName\}<\/span>/);
});

test('settled rows fade to 70% and the open row has no light-theme rim', skip, async () => {
  const row = await applied('apps/web/src/components/sidebar/SidebarThreadRow.tsx');
  assert.match(row, /:text-secondary-label\/70",/);
  assert.doesNotMatch(row, /light:ring-sidebar-border\/70/);
});

test('a folded shelf header reads "Settled (4)" with v0.1.0 tones and an upward chevron', skip, async () => {
  const markers = await applied('apps/web/src/components/sidebar/SidebarListMarkers.tsx');
  assert.match(markers, /\{props\.toggle\.expanded \? props\.label : `\$\{props\.label\} \(\$\{props\.count\}\)`\}/);
  assert.doesNotMatch(markers, /accessory=\{<span className="font-normal tabular-nums">\{props\.count\}/);
  const header = await applied('apps/web/src/components/ui/collapsible-section-header.tsx');
  assert.match(header, /muted: \{ label: "text-sidebar-muted-foreground\/60", line: "bg-sidebar-border\/60" \}/);
  assert.match(header, /!expanded && "rotate-180"/);
});

test('the undo notice is a card at the top of the footer, which pads 4px top and bottom', skip, async () => {
  const chrome = await applied('apps/web/src/components/sidebar/SidebarChrome.tsx');
  assert.match(chrome, /<SidebarFooter className="@container">\n\s+<RubatoThreadUndoNotice \/>/);
  assert.doesNotMatch(chrome, /<SidebarThreadUndoNotice \/>/);
  const notice = await applied('apps/web/src/components/sidebar/RubatoThreadUndoNotice.tsx');
  assert.match(notice, /<Alert role="status" variant="sidebar">/);
  const sidebar = await applied('apps/web/src/components/ui/sidebar.tsx');
  assert.match(sidebar, /"flex flex-col gap-2 px-\[var\(--sidebar-content-inset\)\] py-1",/);
});

test('the narrow-window project picker keeps Rubato\'s order instead of lifting pinned projects', skip, async () => {
  const sidebar = await applied('apps/web/src/components/Sidebar.tsx');
  const scopeDecl = sidebar.slice(sidebar.indexOf('const scopeGroups ='), sidebar.indexOf('resolveSidebarProjectScope', sidebar.indexOf('const scopeGroups =')));
  assert.match(scopeDecl, /const scopeGroups = projectGroups\.filter\(\(group\) => !group\.archived\);/);
  assert.doesNotMatch(scopeDecl, /pickableProjectGroups/);
});

test('the narrow-window drawer and project picker keep v0.1.0\'s size and gear', skip, async () => {
  const ui = await applied('apps/web/src/components/ui/sidebar.tsx');
  assert.match(ui, /const SIDEBAR_WIDTH_MOBILE = "auto";/);
  const sidebar = await applied('apps/web/src/components/Sidebar.tsx');
  assert.match(sidebar, /anchorRef=\{rubatoSearchFieldRef\}/);
  assert.match(sidebar, /searchFieldRef=\{rubatoSearchFieldRef\}/);
  const scopeMenu = await applied('apps/web/src/components/sidebar/SidebarProjectScopeMenu.tsx');
  assert.match(scopeMenu, /anchor=\{anchorRef\}\n\s+collisionAvoidance=\{\{ side: "flip", align: "shift" \}\}\n\s+className="max-w-\[min\(18rem,var\(--available-width\)\)\] overflow-hidden"/);
  assert.doesNotMatch(scopeMenu, /<ProjectRowActions/);
  assert.match(scopeMenu, /<Button\n\s+className="ml-auto"\n\s+size="icon-xs"/);
  const header = await applied('apps/web/src/components/sidebar/SidebarThreadHeader.tsx');
  assert.match(header, /<div ref=\{searchFieldRef\} className="flex h-8 min-w-0 flex-1/);
});

test('thread cards hide the execution environment badge by default on desktop and mobile', skip, async () => {
  const desktopLayout = await applied('packages/shared/src/sidebarRowLayout.ts');
  assert.match(desktopLayout, /hidden: \["environment:wide", "branch:wide"\],/);
  assert.doesNotMatch(desktopLayout, /bottom: \[\s*"environment:wide"/);
  const mobileLayout = await applied('packages/client-runtime/src/threadRowLayout.ts');
  assert.match(mobileLayout, /hidden: \["environment:wide", "branch:wide", "terminals", "subagents", "issues"\],/);
  assert.doesNotMatch(mobileLayout, /bottom: \[\s*"environment:wide"/);
});

test('mobile thread rows keep titles legible and working status badges vivid', skip, async () => {
  const mobileItems = await applied('apps/mobile/src/features/threads/thread-list-items.tsx');
  assert.match(mobileItems, /const READ_TITLE_ALPHA = 0\.88;/);
  assert.match(mobileItems, /const WORKING_PROJECT_ICON_OPACITY = 0\.72;/);
  assert.doesNotMatch(mobileItems, /FADED_CARD_STYLE/);
  assert.match(mobileItems, /const titleWeightClassName = !recede \|\| !grouped \? "font-t3-semibold" : "font-t3-medium";/);
  assert.match(mobileItems, /<View style=\{syncDimmed \? SYNC_DIMMED_STYLE : undefined\}>/);
  assert.match(mobileItems, /style=\{content\.titleStyle\}/);
  assert.match(mobileItems, /content\.projectIconOpacity === undefined/);
});

test('the desktop only shelves standalone work and the phone keeps work inline', skip, async () => {
  const desktop = await applied('apps/web/src/components/Sidebar.tsx');
  const sharedList = await applied('packages/client-runtime/src/state/threadListLayout.ts');
  assert.match(desktop, /workingPlacement: "standalone"/);
  assert.match(sharedList, /workingPlacement: .*"inline"/);
  assert.match(desktop, /workingThreads.length \+ rubatoBlocks.leadCount/);
});
