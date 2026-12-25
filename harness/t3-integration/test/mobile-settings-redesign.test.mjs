import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mobileEdits, mobileOverlays } from '../mobile/index.mjs';
import { mobileDefaultModelEdits } from '../mobile/default-model-edits.mjs';
import { mobileSettingsRedesignOverlays } from '../mobile/settings-redesign-edits.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const overlayRoot = path.join(here, '../overlay');

test('every mobile settings redesign overlay file exists on disk and is registered once', () => {
  const seen = new Set();
  for (const relative of mobileSettingsRedesignOverlays) {
    assert.equal(seen.has(relative), false, `duplicate overlay: ${relative}`);
    seen.add(relative);
    assert.equal(mobileOverlays.includes(relative), true, `missing from mobileOverlays: ${relative}`);
    assert.equal(
      existsSync(path.join(overlayRoot, relative)),
      true,
      `overlay file missing on disk: ${relative}`,
    );
  }
  for (const prefix of [
    'apps/mobile/src/features/rubato-settings-shell/',
    'apps/mobile/src/features/rubato-providers/',
    'apps/mobile/src/features/rubato-models/',
    'apps/mobile/src/features/rubato-ai-settings/',
    'apps/mobile/src/features/rubato-schedule/',
    'apps/mobile/src/features/rubato-memory/',
  ]) {
    assert.ok(
      mobileOverlays.some((file) => file.startsWith(prefix)),
      `expected overlays under ${prefix}`,
    );
  }
});

test('no duplicate anchors exist across mobile settings edit targets', () => {
  for (const target of [
    'apps/mobile/src/Stack.tsx',
    'apps/mobile/src/features/settings/SettingsRouteScreen.tsx',
    'apps/mobile/src/features/settings/components/settings-page-targets.ts',
    'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx',
    'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.test.tsx',
    'apps/mobile/src/i18n/I18nProvider.tsx',
  ]) {
    const changes = mobileEdits[target] ?? [];
    const anchors = new Set();
    for (const [anchor] of changes) {
      assert.equal(anchors.has(anchor), false, `duplicate anchor in ${target}: ${anchor.slice(0, 60)}`);
      anchors.add(anchor);
    }
  }
});

test('Default model is promoted out of Threads and T3 remnants are removed from server controls', () => {
  assert.deepEqual(mobileDefaultModelEdits, {});
  const serverEdits = (mobileEdits['apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx'] ?? [])
    .map(([, to]) => to)
    .join('\n');
  assert.match(serverEdits, /AutoCompactSettingsSection/);
  assert.match(serverEdits, /ThreadListVisibilitySettings/);
  assert.match(serverEdits, /RubatoBranchNamingSettings/);
  assert.match(serverEdits, /SettingsArchive/);
  assert.doesNotMatch(serverEdits, /DefaultModelSettingsSection/);
  assert.doesNotMatch(serverEdits, /enableAgentBrowserAccess/);
  assert.doesNotMatch(serverEdits, /branchNameInstructions/);

  const stackEdits = (mobileEdits['apps/mobile/src/Stack.tsx'] ?? [])
    .map(([, to]) => to)
    .join('\n');
  assert.match(stackEdits, /SettingsLabs:\s*createNativeStackScreen\(\{\s*screen:\s*SettingsEnvironmentMaintenanceRouteScreen/);
  assert.match(stackEdits, /SettingsScheduledTaskNew:\s*createNativeStackScreen\(\{\s*screen:\s*SettingsRubatoScheduleNewRouteScreen/);
  assert.match(stackEdits, /SettingsScheduledTaskEdit:\s*createNativeStackScreen\(\{\s*screen:\s*SettingsRubatoScheduleRouteScreen/);
});

test('rubatoI18n.ko.json includes Korean labels for all 4 mobile settings groups and screens', () => {
  const dict = JSON.parse(
    readFileSync(path.join(overlayRoot, 'packages/shared/src/rubatoI18n.ko.json'), 'utf8'),
  );
  for (const key of [
    'AI',
    'Tools & Connections',
    'Appearance & Alerts',
    'Dev & System',
    'Providers',
    'Models',
    'Companion',
    'Chat',
    'Sessions & Threads',
    'Scheduled tasks',
    'Memory',
    'Connections & Devices',
    'Voice',
    'Browser agent',
    'Display',
    'Lists & Tabs',
    'Notifications',
    'Projects',
    'Git & Worktrees',
    'Advanced',
    'About',
  ]) {
    assert.equal(typeof dict.exact[key], 'string', `missing Korean translation for ${key}`);
    assert.ok(dict.exact[key].length > 0, `empty Korean translation for ${key}`);
  }
});
