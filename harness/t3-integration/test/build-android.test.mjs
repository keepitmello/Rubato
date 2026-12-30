import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { androidRuntime } from '../mobile/android-runtime.mjs';
import { NEW_AUDIOSWITCH_DEP, OLD_AUDIOSWITCH_DEP } from '../mobile/patch-livekit-android.mjs';

const buildAndroid = fileURLToPath(new URL('../mobile/build-android.sh', import.meta.url));
const pin = JSON.parse(readFileSync(fileURLToPath(new URL('../upstream.json', import.meta.url)), 'utf8')).upstreamCommit;

// Runs build-android.sh against a fake T3 tree with stub tools on PATH. The stub gradlew writes
// a release APK and records its arguments; adb is present only when `device` is set. keytool is a
// stub that writes the keystore; with `keys` the signing folder already holds one.
const FINGERPRINT = JSON.stringify({ sources: [{ type: 'dir', filePath: '../../node_modules/.pnpm/x@1_abc/node_modules/x', hash: 'h1' }] });
function run(t, { mode = '--apk', fail = false, device = false, abis, keys = false, extraEnv, withProfile = false, withCcache = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-build-android-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const mobile = path.join(root, 't3-mobile');
  const out = path.join(home, '.rubato/t3-mobile-build');
  const android = path.join(mobile, 'apps/mobile/android');
  const sdk = path.join(root, 'sdk');
  const signing = path.join(home, '.rubato/signing/android');
  const jdk = path.join(root, 'jdk');
  mkdirSync(path.join(jdk, 'bin'), { recursive: true });
  if (keys) {
    mkdirSync(signing, { recursive: true });
    writeFileSync(path.join(signing, 'keystore.properties'), 'storeFile=rubato-release.jks\nstorePassword=kept\nkeyAlias=rubato\nkeyPassword=kept\n');
  }
  mkdirSync(path.join(mobile, 'apps/mobile'), { recursive: true });
  // A module built by an earlier build: gone before the runtime version is taken, and after.
  mkdirSync(path.join(mobile, 'apps/mobile/modules/t3-native-controls/android/build'), { recursive: true });
  writeFileSync(path.join(mobile, 'apps/mobile/modules/t3-native-controls/android/build/classes.jar'), 'old');
  // Stub installed @livekit/react-native 3.1.0 Android files so build-android.sh's PR #474 patcher runs for real.
  const lkAndroid = path.join(mobile, 'apps/mobile/node_modules/@livekit/react-native/android');
  mkdirSync(path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/audio'), { recursive: true });
  writeFileSync(path.join(lkAndroid, 'build.gradle'), `dependencies {\n  ${OLD_AUDIOSWITCH_DEP}\n}\n`);
  writeFileSync(
    path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/LivekitReactNativeModule.kt'),
    'class LivekitReactNativeModule {\n    override fun invalidate() {\n        LiveKitReactNative.invalidate(reactApplicationContext)\n    }\n}\n',
  );
  writeFileSync(
    path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/audio/AudioSwitchManager.java'),
    'package com.livekit.reactnative.audio;\npublic class AudioSwitchManager { void start() { new AudioSwitch(); } }\n',
  );
  writeFileSync(path.join(mobile, '.git'), 'gitdir: elsewhere\n');
  writeFileSync(path.join(mobile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');

  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(path.join(sdk, 'platform-tools'), { recursive: true });
  const stub = (file, body) => {
    writeFileSync(file, `#!/bin/bash\n${body}\n`);
    chmodSync(file, 0o755);
  };
  stub(path.join(bin, 'git'), `[ "$3" = rev-parse ] && [ "$4" = HEAD ] && { echo ${pin}; exit 0; }; exit 0`);
  stub(path.join(bin, 'node'), `case "$1" in *apply.mjs) echo '{ "compatible": true }';; *) exec "${process.execPath}" "$@";; esac`);
  // prebuild writes android/ with a gradlew that "builds" the APK.
  stub(path.join(jdk, 'bin/keytool'), `echo "$*" > "${path.join(root, 'keytool.args')}"
while [ $# -gt 0 ]; do [ "$1" = -keystore ] && touch "$2"; shift; done`);
  stub(path.join(bin, 'corepack'), `[ "$2" = install ] && { mkdir -p node_modules; echo "$*" > "${path.join(root, 'install.args')}"; }
if [ "$3" = expo-updates ] && [ "$4" = fingerprint:generate ]; then
  echo "\${RUBATO_ANDROID_RUNTIME:-unset} $([ -e modules/t3-native-controls/android/build ] && echo stale || echo clean)" > "${path.join(root, 'fingerprint.env')}"
  echo '${FINGERPRINT}'
fi
if [ "$3" = expo ] && [ "$4" = prebuild ]; then
  echo "\${RUBATO_ANDROID:-} \${RUBATO_ANDROID_RUNTIME:-}" > "${path.join(root, 'prebuild.env')}"
  mkdir -p android/app
  echo '    applicationId "com.example.rubato"' > android/app/build.gradle
  printf '%s' '# @generated end expo-build-properties' > android/app/proguard-rules.pro
  cat > android/gradlew <<'G'
#!/bin/bash
echo "$*" >> "${path.join(root, 'gradle.args')}"
cp app/proguard-rules.pro "${path.join(root, 'proguard.txt')}"
count_file="${path.join(root, 'gradle.count')}"
count=$(( $(cat "$count_file" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$count_file"
if [ "\${STUB_GRADLE_FAIL:-}" = 1 ]; then
  echo '* What went wrong:'
  exit 1
fi
if [ "\${STUB_GRADLE_TRANSIENT_ONCE:-}" = 1 ] && [ "$count" -eq 1 ]; then
  echo "* What went wrong:"
  echo "Plugin [id: 'org.gradle.toolchains.foojay-resolver-convention', version: '1.0.0'] was not found"
  exit 1
fi
mkdir -p app/build/outputs/apk/release app/build/intermediates
${withProfile ? 'mkdir -p build/reports/profile && printf "%s" "<table><tr><td>:app:compileReleaseKotlin</td><td class=\\"numeric\\">4m12.30s</td><td></td></tr></table>" > build/reports/profile/profile-test.html' : ''}
echo apk > app/build/outputs/apk/release/app-release.apk
G
  chmod +x android/gradlew
fi
exit 0`);
  if (withCcache) stub(path.join(bin, 'ccache'), 'echo "cache hit (direct) 42"; exit 0');
  if (device) stub(path.join(sdk, 'platform-tools/adb'), `echo "$*" >> "${path.join(root, 'adb.calls')}"
[ "$4" = resolve-activity ] && printf 'priority=0 preferredOrder=0\\r\\ncom.example.rubato/.MainActivity\\r\\n'
exit 0`);

  const result = spawnSync('bash', [buildAndroid, mode], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      JAVA_HOME: jdk, ANDROID_HOME: sdk,
      RUBATO_T3_MOBILE: mobile,
      RUBATO_MOBILE_WORKTREE: '1',
      STUB_GRADLE_FAIL: fail ? '1' : '',
      ...(abis ? { RUBATO_ANDROID_ABIS: abis } : {}),
      ...(extraEnv ?? {}),
    },
  });
  const read = (name) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8').trim() : '');
  return { result, out, android, lkAndroid, signing, gradle: read('gradle.args'), adb: read('adb.calls'), install: read('install.args'),
    proguard: read('proguard.txt'), prebuildEnv: read('prebuild.env'), fingerprintEnv: read('fingerprint.env'), keytool: read('keytool.args') };
}

const hostAbi = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';

test('an APK build keeps the APK and its log, and no native tree', (t) => {
  const { result, out, android, lkAndroid, signing, gradle, install, proguard, prebuildEnv, fingerprintEnv, keytool } = run(t);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(path.join(out, 'Rubato.apk')));
  assert.ok(existsSync(path.join(out, 'android.log')));
  assert.ok(!existsSync(android), 'android/ is removed');
  assert.match(gradle, new RegExp(`^:app:assembleRelease -PreactNativeArchitectures=${hostAbi} `));
  assert.match(install, new RegExp(`--os=${process.platform}`));
  assert.match(result.stdout, /^apk: .+Rubato\.apk$/m);
  // LiveKit Android PR #474 patch is applied before fingerprinting and Gradle.
  assert.ok(readFileSync(path.join(lkAndroid, 'build.gradle'), 'utf8').includes(NEW_AUDIOSWITCH_DEP));
  assert.match(
    readFileSync(path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/LivekitReactNativeModule.kt'), 'utf8'),
    /audioManager\.release\(\)/,
  );
  assert.match(
    readFileSync(path.join(lkAndroid, 'src/main/java/com/livekit/reactnative/audio/AudioSwitchManager.java'), 'utf8'),
    /CommDeviceAudioSwitch/,
  );
  // LiveKit's WebRTC survives R8, and only in the Android tree (not app.config.ts, the iPhone fingerprint).
  assert.match(proguard, /^-keep class livekit\.org\.webrtc\.\*\* \{ \*; \}$/m);
  assert.match(proguard, /^-dontwarn livekit\.org\.jni_zero\.\*\*$/m);
  assert.match(proguard, /^-keep class com\.twilio\.audioswitch\.\*\* \{ \*; \}$/m);
  assert.match(proguard, /^-keep class com\.livekit\.reactnative\.\*\* \{ \*; \}$/m);
  assert.match(proguard, /^-keep class io\.livekit\.reactnative\.expo\.\*\* \{ \*; \}$/m);
  assert.match(proguard, /^-keep class expo\.modules\.rubatocall\.\*\* \{ \*; \}$/m);
  // Rubato's Android id and icons switch on for this build only (shell-edits.mjs, app.config.ts), with the
  // runtime version taken from the tree before it carries one, keyed past pnpm's store paths.
  assert.equal(prebuildEnv, `1 ${androidRuntime(JSON.parse(FINGERPRINT))}`);
  assert.equal(fingerprintEnv, 'unset clean');
  assert.ok(!existsSync(path.join(android, '../modules/t3-native-controls/android/build')), 'no module build left behind');
  // The first build makes Rubato's signing key; the release build is signed with it and numbered.
  assert.match(keytool, /-genkeypair .*-alias rubato .*-validity 36500/);
  assert.match(readFileSync(path.join(signing, 'keystore.properties'), 'utf8'), /^storeFile=rubato-release\.jks\nstorePassword=[0-9a-f]{48}\n/);
  assert.match(result.stderr, /Made the Android signing key/);
  const code = Number(/-PrubatoVersionCode=(\d+)/.exec(gradle)?.[1]);
  assert.ok(Math.abs(code - Date.now() / 60_000) < 5, gradle);
  assert.match(gradle, new RegExp(`-PrubatoSigning=${path.join(signing, 'keystore.properties').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  // What the desktop offers to paired phones.
  const info = JSON.parse(readFileSync(path.join(out, 'Rubato.json'), 'utf8'));
  assert.equal(info.versionCode, code);
  assert.equal(info.runtime, androidRuntime(JSON.parse(FINGERPRINT)));
  assert.equal(info.sha256, createHash('sha256').update(readFileSync(path.join(out, 'Rubato.apk'))).digest('hex'));
  assert.equal(info.size, statSync(path.join(out, 'Rubato.apk')).size);
});

test('a signing key already made is kept, never made again', (t) => {
  const { result, signing, keytool, gradle } = run(t, { keys: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(keytool, '');
  assert.match(readFileSync(path.join(signing, 'keystore.properties'), 'utf8'), /storePassword=kept/);
  assert.match(gradle, /-PrubatoSigning=/);
});

// Pnpm cuts its store folder names shorter on Windows; the same package must give the same runtime.
test('the Android runtime version is the same for a package at a Mac and a Windows store path', () => {
  const at = (where) => ({ sources: [{ type: 'dir', filePath: where, hash: 'h1' }, { type: 'file', filePath: 'assets/rubato/icon.png', hash: 'h2' }] });
  const mac = androidRuntime(at('../../node_modules/.pnpm/@expo+log-box@58.0.15_@expo+dom-webview@58.0.2_expo@58.0.23_7e73ee4f/node_modules/@expo/log-box'));
  assert.equal(androidRuntime(at('..\\..\\node_modules\\.pnpm\\@expo+log-box@58.0.15_@expo_7e73ee4f\\node_modules\\@expo\\log-box')), mac);
  assert.equal(androidRuntime(at('node_modules/@expo/log-box')), mac);
  assert.notEqual(androidRuntime({ sources: [{ type: 'dir', filePath: 'node_modules/@expo/log-box', hash: 'h3' }] }), mac);
});

test('the Android runtime version bumps when Android-only R8 rules or build inputs change', () => {
  const fp = JSON.parse(FINGERPRINT);
  const base = androidRuntime(fp, [{ type: 'rubato-android-build', id: 'rubato-proguard-rules.pro', hash: 'h1' }]);
  const changed = androidRuntime(fp, [{ type: 'rubato-android-build', id: 'rubato-proguard-rules.pro', hash: 'h2' }]);
  assert.notEqual(base, changed);
  assert.notEqual(androidRuntime(fp), androidRuntime(fp, []));
});

test('a failed build removes the native tree and keeps the log', (t) => {
  const { result, out, android, gradle } = run(t, { fail: true, extraEnv: { RUBATO_GRADLE_RETRY_DELAY_SECS: '0' } });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(existsSync(path.join(out, 'android.log')));
  assert.ok(!existsSync(android), 'android/ is removed');
  assert.equal(gradle.split('\n').filter(Boolean).length, 1, 'non-transient failures do not retry');
});

test('a transient Gradle plugin resolution failure retries once with --refresh-dependencies and succeeds', (t) => {
  const { result, out, android, gradle } = run(t, {
    extraEnv: {
      STUB_GRADLE_TRANSIENT_ONCE: '1',
      RUBATO_GRADLE_RETRY_DELAY_SECS: '0',
    },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(path.join(out, 'Rubato.apk')));
  assert.ok(!existsSync(android), 'android/ is removed');
  const calls = gradle.split('\n').filter(Boolean);
  assert.equal(calls.length, 2, 'retries once on transient resolution error');
  assert.doesNotMatch(calls[0], /--refresh-dependencies/);
  assert.match(calls[1], /--refresh-dependencies/);
  assert.match(result.stderr, /transient Gradle resolution failure/);
});

test('with a device attached the APK is installed and its launcher activity opened', (t) => {
  const { result, adb } = run(t, { device: true, abis: 'arm64-v8a,x86_64' });
  assert.equal(result.status, 0, result.stderr);
  const calls = adb.split('\n');
  assert.equal(calls[0], 'get-state');
  assert.match(calls[1], /^install -r .+Rubato\.apk$/);
  assert.equal(calls[2], 'shell cmd package resolve-activity --brief com.example.rubato');
  assert.equal(calls[3], 'shell am start -n com.example.rubato/.MainActivity');
});

test('CI Gradle flags (--build-cache, --profile, -PrubatoCcache) pass through and preserve profile report across cleanup', (t) => {
  const { result, out, android, gradle } = run(t, {
    withProfile: true,
    withCcache: true,
    extraEnv: {
      RUBATO_GRADLE_BUILD_CACHE: '1',
      RUBATO_GRADLE_PROFILE: '1',
      RUBATO_ANDROID_CCACHE: '1',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(android), 'android/ is still removed by cleanup');
  assert.match(gradle, /--build-cache/);
  assert.match(gradle, /--profile/);
  assert.match(gradle, /-PrubatoCcache=\S+ccache/);
  assert.ok(existsSync(path.join(out, 'gradle-profile/profile-test.html')), 'profile report survives cleanup');
  assert.match(result.stderr, /:app:compileReleaseKotlin/);
});

test('warming compiles native and JVM dependencies without creating a key or exporting an APK', (t) => {
  const { result, out, gradle, adb, signing, keytool } = run(t, {
    mode: '--warm-cache', device: true, withCcache: true,
    extraEnv: { RUBATO_GRADLE_BUILD_CACHE: '1', RUBATO_ANDROID_CCACHE: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(gradle, /^:app:mergeReleaseNativeLibs :app:compileReleaseJavaWithJavac /);
  assert.match(gradle, /--build-cache/);
  assert.match(gradle, /-PrubatoCcache=/);
  assert.doesNotMatch(gradle, /rubatoSigning|assembleRelease/);
  assert.equal(keytool, '');
  assert.equal(adb, '');
  assert.ok(!existsSync(signing));
  for (const name of ['Rubato.apk', 'Rubato.json']) assert.ok(!existsSync(path.join(out, name)));
});

test('the build script stays executable', () => {
  assert.ok(statSync(buildAndroid).mode & 0o100);
});

test('the default branch warms the same narrow Android cache tags restore', async (t) => {
  const { createRequire } = await import('node:module');
  const yaml = createRequire(new URL('../../pi-server/package.json', import.meta.url))('yaml');
  const load = (file) => yaml.parse(readFileSync(new URL(`../../../.github/${file}`, import.meta.url), 'utf8'));
  const warm = load('workflows/android-cache-warm.yml');
  const job = warm.jobs['warm-android'];
  const release = load('workflows/desktop-release.yml').jobs['build-android'];
  assert.deepEqual(warm.on.push.branches, ['rubato/base']);
  assert.match(job.if, /github.ref == 'refs\/heads\/rubato\/base'/);
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|--apk|upload-artifact/);
  assert.ok(job.steps.some(step => step.run?.includes('build-android.sh --warm-cache')));
  const setup = (j) => j.steps.find(step => step.id === 'android-setup').uses;
  assert.equal(setup(job), setup(release));
  const save = (j) => j.steps.find(step => step.uses?.endsWith('/android-release-save'));
  assert.deepEqual(save(job).with, save(release).with);
  assert.match(save(release).if, /github.ref == 'refs\/heads\/rubato\/base'/);
  const action = load('actions/android-release-setup/action.yml');
  const warmSetup = job.steps.find(step => step.id === 'android-setup');
  const apkSetup = release.steps.find(step => step.id === 'android-setup');
  assert.equal(warmSetup.with?.['warm-only'], 'true');
  assert.equal(apkSetup.with?.['warm-only'] ?? action.inputs['warm-only'].default, 'false');
  const probe = action.runs.steps.find(step => step.id === 'restore');
  assert.equal(probe.with['lookup-only'], "${{ inputs.warm-only == 'true' }}");
  const fallback = action.runs.steps.find(step => step.id === 'warm-fallback');
  assert.equal(fallback.if, "${{ inputs.warm-only == 'true' && steps.restore.outputs.cache-matched-key != '' && steps.restore.outputs.cache-hit == 'false' }}");
  assert.equal(fallback.with.key, '${{ steps.restore.outputs.cache-matched-key }}');
  assert.equal(fallback.with.path, probe.with.path);
  for (const step of action.runs.steps.filter(step => step.run && step.id !== 'paths')) {
    assert.equal(step.if, "${{ inputs.warm-only != 'true' || steps.restore.outputs.cache-hit != 'true' }}",
      `APK builds and cold warmers need ${step.name}; an exact warm hit does not`);
  }
  const paths = action.runs.steps.find(step => step.id === 'paths').run;
  assert.deepEqual(paths.match(/\$HOME\/[^"\n]+/g), ['$HOME/.gradle/caches/build-cache-1', '$HOME/.cache/ccache']);
  const key = action.runs.steps.find(step => step.id === 'restore').with.key;
  const manifest = 'harness/t3-integration/upstream.json';
  assert.ok(warm.on.push.paths.includes(manifest));
  for (const file of warm.on.push.paths.filter(p => p !== manifest)) assert.ok(key.includes(file));
  assert.ok(!key.includes(manifest), 'server overlay target hashes must not invalidate the Android compiler cache');
  assert.ok(key.includes('${{ steps.paths.outputs.pin }}'));
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-android-cache-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.dirname(path.join(dir, manifest)), { recursive: true });
  const output = path.join(dir, 'output');
  function projectedPin(upstreamCommit, targets) {
    writeFileSync(path.join(dir, manifest), JSON.stringify({ upstreamCommit, targets }));
    writeFileSync(output, '');
    const step = spawnSync('bash', ['-e', '-c', paths], { cwd: dir, env: { ...process.env, GITHUB_OUTPUT: output } });
    assert.equal(step.status, 0, String(step.stderr));
    return readFileSync(output, 'utf8').match(/^pin=(.+)$/m)?.[1];
  }
  assert.equal(projectedPin('pin1', {}), 'pin1');
  assert.equal(projectedPin('pin1', { 'apps/server/ShellStream.ts': 'hash' }), 'pin1');
  assert.equal(projectedPin('pin2', {}), 'pin2');
});
