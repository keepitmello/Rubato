import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  NEW_AUDIOSWITCH_DEP,
  OLD_AUDIOSWITCH_DEP,
  patchLiveKitAndroid,
} from '../mobile/patch-livekit-android.mjs';

function makeLiveKitFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-patch-lk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = path.join(root, 'pnpm-store');
  const mobile = path.join(root, 'apps/mobile');
  const lkAndroid = path.join(mobile, 'node_modules/@livekit/react-native/android');
  mkdirSync(store, { recursive: true });
  mkdirSync(path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/audio'), { recursive: true });

  const storeGradle = path.join(store, 'build.gradle');
  const storeModule = path.join(store, 'LivekitReactNativeModule.kt');
  const storeManager = path.join(store, 'AudioSwitchManager.java');
  writeFileSync(storeGradle, `dependencies {\n  ${OLD_AUDIOSWITCH_DEP}\n}\n`);
  writeFileSync(
    storeModule,
    'class LivekitReactNativeModule {\n    override fun invalidate() {\n        LiveKitReactNative.invalidate(reactApplicationContext)\n    }\n}\n',
  );
  writeFileSync(
    storeManager,
    'package com.livekit.reactnative.audio;\npublic class AudioSwitchManager { void start() { new AudioSwitch(); } }\n',
  );

  // Simulate pnpm hardlinks from the global content-addressable store.
  linkSync(storeGradle, path.join(lkAndroid, 'build.gradle'));
  linkSync(storeModule, path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/LivekitReactNativeModule.kt'));
  linkSync(storeManager, path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/audio/AudioSwitchManager.java'));
  return { mobile, lkAndroid, storeGradle, storeModule, storeManager };
}

test('patchLiveKitAndroid applies PR #474 idempotently without mutating pnpm hardlink originals', (t) => {
  const f = makeLiveKitFixture(t);
  const first = patchLiveKitAndroid(f.mobile);
  assert.equal(first.changed.length, 3);

  assert.ok(readFileSync(path.join(f.lkAndroid, 'build.gradle'), 'utf8').includes(NEW_AUDIOSWITCH_DEP));
  assert.match(
    readFileSync(path.join(f.lkAndroid, 'src/main/java/com/livekit/reactnative/LivekitReactNativeModule.kt'), 'utf8'),
    /audioManager\.release\(\)/,
  );
  const manager = readFileSync(
    path.join(f.lkAndroid, 'src/main/java/com/livekit/reactnative/audio/AudioSwitchManager.java'),
    'utf8',
  );
  assert.match(manager, /CommDeviceAudioSwitch/);
  assert.match(manager, /AudioSwitchManagerThread/);
  assert.match(manager, /public synchronized void release\(\)/);

  // Hardlinked pnpm store originals remain untouched.
  assert.ok(readFileSync(f.storeGradle, 'utf8').includes(OLD_AUDIOSWITCH_DEP));
  assert.doesNotMatch(readFileSync(f.storeModule, 'utf8'), /audioManager\.release/);
  assert.doesNotMatch(readFileSync(f.storeManager, 'utf8'), /CommDeviceAudioSwitch/);

  // Second invocation is a clean no-op.
  const second = patchLiveKitAndroid(f.mobile);
  assert.deepEqual(second.changed, []);
});

test('patchLiveKitAndroid fails closed if upstream @livekit/react-native files changed unexpectedly', (t) => {
  const f = makeLiveKitFixture(t);
  rmSync(path.join(f.lkAndroid, 'build.gradle'));
  writeFileSync(path.join(f.lkAndroid, 'build.gradle'), 'dependencies { api "something-else" }\n');
  assert.throws(() => patchLiveKitAndroid(f.mobile), /Unexpected audioswitch dependency/);
});
