import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const overlay = new URL('../overlay/', import.meta.url);
const applied = (rel) => readFile(join(process.env.T3_SOURCE, rel), 'utf8');
const skip = { skip: !process.env.T3_SOURCE };

test('keep-running-in-tray is suppressed in RUBATO_HIDDEN_SETTINGS so both Labs row and search omit it', async () => {
  const surface = await readFile(
    new URL('apps/web/src/components/settings/rubatoSettingsSurface.ts', overlay),
    'utf8',
  );
  assert.match(surface, /"keep-running-in-tray"/);
});

test('applied tree keeps RubatoTray always resident on packaged Rubato and blocks duplicate upstream DesktopTray', skip, async () => {
  const [labs, layout, search, desktopApp, clientSettings, desktopTray, desktopWindow] = await Promise.all([
    applied('apps/web/src/components/settings/LabsSettingsPanel.tsx'),
    applied('apps/web/src/components/settings/settingsLayout.tsx'),
    applied('apps/web/src/components/settings/useAvailableSettingsSearchItems.ts'),
    applied('apps/desktop/src/app/DesktopApp.ts'),
    applied('apps/desktop/src/ipc/methods/clientSettings.ts'),
    applied('apps/desktop/src/window/DesktopTray.ts'),
    applied('apps/desktop/src/window/DesktopWindow.ts'),
  ]);
  assert.match(labs, /searchableSetting\("keep-running-in-tray"\)/);
  assert.match(layout, /RUBATO_HIDDEN_SETTINGS\.has\(props\.id\)\) return null/);
  assert.match(search, /rubatoSettingsSearchItems\(/);
  assert.match(desktopApp, /if \(!isPackagedRubato\(\)\) \{\s*yield\* Effect\.forkScoped\(tray\.initialize/);
  assert.match(clientSettings, /if \(!isPackagedRubato\(\)\) yield\* tray\.configure\(settings\.keepRunningInTray\)/);
  assert.match(desktopTray, /!isPackagedRubato\(\) && Option\.isSome\(stored\) && stored\.value\.keepRunningInTray \? applyEnabled : Effect\.void/);
  assert.match(desktopTray, /!isPackagedRubato\(\) && enabled \? applyEnabled : applyDisabled/);
  assert.match(desktopWindow, /attachRubatoResidency/);
});
