import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const buildAndroid = fileURLToPath(new URL('../mobile/build-android.sh', import.meta.url));
const pin = JSON.parse(readFileSync(fileURLToPath(new URL('../upstream.json', import.meta.url)), 'utf8')).upstreamCommit;

// Runs build-android.sh against a fake T3 tree with stub tools on PATH. The stub gradlew writes
// a release APK and records its arguments; adb is present only when `device` is set.
function run(t, { fail = false, device = false, abis } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-build-android-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const mobile = path.join(root, 't3-mobile');
  const out = path.join(home, '.rubato/t3-mobile-build');
  const android = path.join(mobile, 'apps/mobile/android');
  const sdk = path.join(root, 'sdk');
  mkdirSync(path.join(mobile, 'apps/mobile'), { recursive: true });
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
  stub(path.join(bin, 'corepack'), `[ "$2" = install ] && { mkdir -p node_modules; echo "$*" > "${path.join(root, 'install.args')}"; }
if [ "$3" = expo ] && [ "$4" = prebuild ]; then
  echo "\${RUBATO_ANDROID:-}" > "${path.join(root, 'prebuild.env')}"
  mkdir -p android/app
  echo '    applicationId "com.example.rubato"' > android/app/build.gradle
  cat > android/gradlew <<'G'
#!/bin/bash
echo "$*" > "${path.join(root, 'gradle.args')}"
cp app/proguard-rules.pro "${path.join(root, 'proguard.txt')}"
[ "\${STUB_GRADLE_FAIL:-}" = 1 ] && { echo '* What went wrong:'; exit 1; }
mkdir -p app/build/outputs/apk/release app/build/intermediates
echo apk > app/build/outputs/apk/release/app-release.apk
G
  chmod +x android/gradlew
fi
exit 0`);
  stub(path.join(bin, 'sips'), 'exit 0');
  if (device) stub(path.join(sdk, 'platform-tools/adb'), `echo "$*" >> "${path.join(root, 'adb.calls')}"
[ "$4" = resolve-activity ] && printf 'priority=0 preferredOrder=0\\r\\ncom.example.rubato/.MainActivity\\r\\n'
exit 0`);

  const result = spawnSync('bash', [buildAndroid, '--apk'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      JAVA_HOME: '/jdk', ANDROID_HOME: sdk,
      RUBATO_T3_MOBILE: mobile,
      RUBATO_MOBILE_WORKTREE: '1',
      STUB_GRADLE_FAIL: fail ? '1' : '',
      ...(abis ? { RUBATO_ANDROID_ABIS: abis } : {}),
    },
  });
  const read = (name) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8').trim() : '');
  return { result, out, android, gradle: read('gradle.args'), adb: read('adb.calls'), install: read('install.args'), proguard: read('proguard.txt'), prebuildEnv: read('prebuild.env') };
}

const hostAbi = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';

test('an APK build keeps the APK and its log, and no native tree', (t) => {
  const { result, out, android, gradle, install, proguard, prebuildEnv } = run(t);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(path.join(out, 'Rubato.apk')));
  assert.ok(existsSync(path.join(out, 'android.log')));
  assert.ok(!existsSync(android), 'android/ is removed');
  assert.match(gradle, new RegExp(`^assembleRelease -PreactNativeArchitectures=${hostAbi} `));
  assert.match(install, new RegExp(`--os=${process.platform}`));
  assert.match(result.stdout, /^apk: .+Rubato\.apk$/m);
  // LiveKit's WebRTC survives R8, and only in the Android tree (not app.config.ts, the iPhone fingerprint).
  assert.match(proguard, /-keep class livekit\.org\.webrtc\.\*\* \{ \*; \}/);
  assert.match(proguard, /-dontwarn livekit\.org\.jni_zero\.\*\*/);
  // Rubato's Android id and icons switch on for this build only (shell-edits.mjs, app.config.ts).
  assert.equal(prebuildEnv, '1');
});

test('a failed build removes the native tree and keeps the log', (t) => {
  const { result, out, android } = run(t, { fail: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(existsSync(path.join(out, 'android.log')));
  assert.ok(!existsSync(android), 'android/ is removed');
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

test('the build script stays executable', () => {
  assert.ok(statSync(buildAndroid).mode & 0o100);
});
