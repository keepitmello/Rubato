import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mobileEdits, mobileOverlays } from '../mobile/index.mjs';
import { mobileDefaultModelEdits } from '../mobile/default-model-edits.mjs';
import {
  mobileSettingsRedesignEdits,
  mobileSettingsRedesignOverlays,
} from '../mobile/settings-redesign-edits.mjs';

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
    'apps/mobile/src/components/ui/ScreenScrollView.tsx',
    'apps/mobile/src/features/settings/SettingsRouteScreen.tsx',
    'apps/mobile/src/features/settings/components/SettingsScreen.tsx',
    'apps/mobile/src/features/settings/components/SettingsSection.tsx',
    'apps/mobile/src/features/settings/components/SettingsRow.tsx',
    'apps/mobile/src/features/settings/components/SettingsProjectOverridesSection.tsx',
    'apps/mobile/src/features/settings/components/BranchNamingSettings.tsx',
    'apps/mobile/src/features/settings/components/settings-page-targets.ts',
    'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx',
    'apps/mobile/src/i18n/I18nProvider.tsx',
    'apps/mobile/src/i18n/initializeI18n.ts',
  ]) {
    const changes = mobileEdits[target] ?? [];
    const anchors = new Set();
    for (const [anchor] of changes) {
      assert.equal(anchors.has(anchor), false, `duplicate anchor in ${target}: ${anchor.slice(0, 60)}`);
      anchors.add(anchor);
    }
  }
});

test('mobile settings redesign keeps upstream edit anchors thin and pin-bump resilient', () => {
  assert.equal(
    mobileSettingsRedesignEdits['apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.test.tsx'],
    undefined,
    'upstream SettingsServerControlsRouteScreen.test.tsx should require zero edits',
  );
  for (const [target, edits] of Object.entries(mobileSettingsRedesignEdits)) {
    const maxAllowedLines = target === 'apps/mobile/src/Stack.tsx' ? 3 : 1;
    for (const [anchor] of edits) {
      const lines = anchor.replace(/\n$/, '').split('\n').length;
      assert.ok(
        lines <= maxAllowedLines,
        `anchor in ${target} spans ${lines} lines (limit ${maxAllowedLines}): ${anchor.slice(0, 80)}`,
      );
    }
  }
});

test('Default model is promoted out of Threads and composite screens compose upstream routes', () => {
  assert.deepEqual(mobileDefaultModelEdits, {});

  // Server controls route file gets only the tiny ManagedPolicyNotice gate (no big JSX rewrites).
  const serverEdits = (mobileEdits['apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx'] ?? [])
    .map(([, to]) => to)
    .join('\n');
  assert.match(serverEdits, /useRubatoSuppressChromeNotice/);
  assert.doesNotMatch(serverEdits, /DefaultModelSettingsSection/);
  assert.doesNotMatch(serverEdits, /enableAgentBrowserAccess/);
  assert.doesNotMatch(serverEdits, /branchNameInstructions/);

  // BranchNamingSettings delegates to RubatoBranchNamingSettings at its primitive entry.
  const branchEdits = (mobileEdits['apps/mobile/src/features/settings/components/BranchNamingSettings.tsx'] ?? [])
    .map(([, to]) => to)
    .join('\n');
  assert.match(branchEdits, /RubatoBranchNamingSettings/);

  // Composite pages compose real upstream route screens + Rubato sections.
  const compositeSource = readFileSync(
    path.join(
      overlayRoot,
      'apps/mobile/src/features/rubato-settings-shell/RubatoMobileCompositeSettingsPages.tsx',
    ),
    'utf8',
  );
  for (const symbol of [
    'AutoCompactSettingsSection',
    'ThreadListVisibilitySettings',
    'SettingsArchive',
    'SettingsFollowUpRouteScreen',
    'SettingsKeyboardRouteScreen',
    'SettingsAppearanceRouteScreen',
    'SettingsNavigationRouteScreen',
    'SettingsProjectGroupingRouteScreen',
    'SettingsThreadsRouteScreen',
    'SettingsEnvironmentSourceControlRouteScreen',
    'SettingsWorktreesRouteScreen',
    'SettingsEnvironmentMaintenanceRouteScreen',
  ]) {
    assert.match(compositeSource, new RegExp(`\\b${symbol}\\b`), `composite pages must compose ${symbol}`);
  }

  const stackEdits = (mobileEdits['apps/mobile/src/Stack.tsx'] ?? [])
    .map(([, to]) => to)
    .join('\n');
  assert.match(stackEdits, /SettingsLabs:\s*createNativeStackScreen\(\{\s*screen:\s*RubatoAdvancedSettingsRouteScreen/);
  assert.match(stackEdits, /SettingsThreads:\s*createNativeStackScreen\(\{\s*screen:\s*RubatoSessionsAndThreadsRouteScreen/);
  assert.match(stackEdits, /SettingsEnvironmentSourceControl:\s*createNativeStackScreen\(\{\s*screen:\s*RubatoGitAndWorktreesRouteScreen/);
  assert.match(stackEdits, /SettingsWorktrees:\s*createNativeStackScreen\(\{\s*screen:\s*RubatoGitAndWorktreesRouteScreen/);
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
