import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const t3Source = process.env.T3_SOURCE;
const skip = { skip: !t3Source };

test('minimap system-audio equalizer sync (#57213) and decorative playback animation (#55355) stay off by default', skip, () => {
  const settingsPath = join(t3Source, 'packages/contracts/src/settings.ts');
  const settings = readFileSync(settingsPath, 'utf8');

  // If upstream adds minimap equalizer or decorative playback animation flags, neither may default to true.
  const equalizerFields = settings.matchAll(
    /\b(\w*(?:equalizer|minimap\w*audio|minimap\w*wave|minimap\w*play|minimap\w*anim)\w*)\s*:[\s\S]{0,240}?Schema\.withDecodingDefault\(Effect\.succeed\((true|false)\)\)/gi,
  );
  for (const [, name, defaultValue] of equalizerFields) {
    assert.equal(defaultValue, 'false', `Client setting "${name}" must default to false in Rubato`);
  }

  const minimapPath = join(t3Source, 'apps/web/src/components/chat/TimelineMinimap.tsx');
  assert.equal(existsSync(minimapPath), true, 'TimelineMinimap.tsx should exist in the applied tree');
  const minimap = readFileSync(minimapPath, 'utf8');
  assert.doesNotMatch(
    minimap,
    /\b(?:systemAudio|captureAudio|audioCapture|equalizerSync)\b/i,
    'TimelineMinimap.tsx must not start unsolicited system-audio capture',
  );
  assert.doesNotMatch(
    minimap,
    /\b(?:decorativePlayback|minimapWaveAnimation|equalizerBars)\b/i,
    'TimelineMinimap.tsx must not enable decorative playback animation by default',
  );
});
