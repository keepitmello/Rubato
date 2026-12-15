import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const overlayWeb = path.join(here, '../overlay/apps/web/src/components/sidebar');
const applied = (relative) => readFile(path.join(process.env.T3_SOURCE, relative), 'utf8');
const skip = { skip: !process.env.T3_SOURCE };

test('overlay replaces legacy rubato thread folders with native T3 thread groups', async () => {
  const [rail, picker, scope] = await Promise.all([
    readFile(path.join(overlayWeb, 'RubatoProjectRail.tsx'), 'utf8'),
    readFile(path.join(overlayWeb, 'RubatoProjectPicker.tsx'), 'utf8'),
    readFile(path.join(overlayWeb, 'rubatoThreadGroupScope.tsx'), 'utf8'),
  ]);
  assert.ok(!rail.includes('rubatoThreadFolders'), 'rail must not reference legacy rubatoThreadFolders');
  assert.ok(!picker.includes('rubatoThreadFolders'), 'picker must not reference legacy rubatoThreadFolders');
  assert.ok(rail.includes('useRubatoThreadGroups'), 'rail reads native T3 thread groups');
  assert.ok(picker.includes('data-rubato-group-row='), 'picker renders thread group rows');
  assert.ok(scope.includes('data-rubato-row-group-button='), 'scope exports hover row group button');
  assert.ok(scope.includes('data-rubato-group-scope-label='), 'scope exports focused group header');
});

test('applied tree enables T3 threadGroupsEnabled by default', skip, async () => {
  const settings = await applied('packages/contracts/src/settings.ts');
  assert.match(
    settings,
    /threadGroupsEnabled:\s*Schema\.Boolean\.pipe\(Schema\.withDecodingDefault\(Effect\.succeed\(true\)\)\)/,
  );
  assert.ok(!settings.includes('rubatoThreadFolders'), 'legacy rubatoThreadFolders schema removed');
});

test('applied Sidebar wires single-group focus, header jump, and row group button', skip, async () => {
  const [sidebar, groupHeader, row] = await Promise.all([
    applied('apps/web/src/components/Sidebar.tsx'),
    applied('apps/web/src/components/sidebar/SidebarThreadGroup.tsx'),
    applied('apps/web/src/components/sidebar/SidebarThreadRow.tsx'),
  ]);

  assert.ok(!sidebar.includes('rubatoThreadFolders'), 'Sidebar no longer imports legacy folders');
  assert.ok(sidebar.includes('rubatoThreadGroup !== null'), 'Sidebar narrows to focused thread group');
  assert.ok(sidebar.includes('onFocusGroup:'), 'Sidebar passes onFocusGroup to home group headers');
  assert.ok(sidebar.includes('threadGroupsEnabled='), 'Sidebar passes threadGroupsEnabled to thread rows');

  assert.ok(groupHeader.includes('data-rubato-group-focus-button='), 'group header renders Focus group button');
  assert.ok(groupHeader.includes('Focus group'), 'group header menu includes Focus group action');

  const rowButtonMatches = row.match(/<RubatoThreadGroupMenuButton/g) ?? [];
  assert.equal(rowButtonMatches.length, 2, 'hover group button renders in both outline/slim and card row layouts');
});
