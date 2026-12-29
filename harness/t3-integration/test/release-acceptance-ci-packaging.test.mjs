// Independent acceptance (intent rubato-desktop-releases rev 2, verifier): the tag-triggered release
// workflow, the electron-builder config, the post-package smoke check and the standard updater wiring.
// Workflow steps run here for real under bash, with `${{ }}` expanded for a scenario and a recording
// `node` on PATH, so "what does a tag push without secrets do" is observed, not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const integration = fileURLToPath(new URL('..', import.meta.url));
const repo = path.resolve(integration, '..', '..');
const WORKFLOW = path.join(repo, '.github', 'workflows', 'desktop-release.yml');
const BUILDER = path.join(integration, 'packaging', 'electron-builder.rubato.mjs');
const VERIFY = path.join(integration, 'packaging', 'verify-desktop-package.mjs');
const RELEASE_UPDATES = path.join(integration, 'overlay', 'apps', 'desktop', 'src', 'updates', 'RubatoReleaseUpdates.ts');
const YAML = createRequire(path.join(repo, 'harness', 'pi-server', 'package.json'))('yaml');
const posix = process.platform !== 'win32';

function scratch(t, prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ================================================================ workflow

function workflow() {
  assert.ok(existsSync(WORKFLOW), '.github/workflows/desktop-release.yml has not landed');
  return YAML.parse(readFileSync(WORKFLOW, 'utf8'));
}

const jobOn = (wf, pattern) => Object.entries(wf.jobs).find(([, job]) => pattern.test(String(job['runs-on'])));
const stepNamed = (job, pattern) => job.steps.find((step) => pattern.test(step.name ?? '') && step.run);

/** `${{ expr }}` for a scenario: a tag push or a manual run, with or without secrets. */
function expand(text, ctx) {
  return String(text).replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expr) => {
    const secret = /^secrets\.(\w+)$/.exec(expr);
    if (secret) return ctx.secrets?.[secret[1]] ?? '';
    const known = {
      'steps.meta.outputs.version': ctx.version, 'steps.meta.outputs.tag': `v${ctx.version}`, 'steps.meta.outputs.t3_pin': 'pin',
      'inputs.version': ctx.inputsVersion ?? '', 'inputs.dry_run': ctx.dryRun ?? '', 'runner.temp': ctx.runnerTemp,
      'github.ref': ctx.ref ?? `refs/tags/v${ctx.version}`,
      'needs.preflight.outputs.tag': `v${ctx.version}`, 'steps.draft.outputs.tag': `v${ctx.version}`,
    };
    if (expr in known) return known[expr];
    if (expr === '!inputs.dry_run') return String(!(ctx.dryRun === 'true'));
    throw new Error(`unexpanded expression in workflow: ${expr}`);
  });
}

/** Runs one step's bash with a recording `node`/`pnpm` and returns its exit code and what node was asked to run. */
function runStep(t, step, ctx) {
  const home = scratch(t, 'rb-accept-ci-');
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  const calls = path.join(home, 'calls.log');
  for (const tool of ['node', 'pnpm']) {
    writeFileSync(path.join(bin, tool), `#!/bin/sh
printf '%s|CSC_LINK=%s|APPLE_API_KEY=%s\\n' "${tool} $*" "\${CSC_LINK:+set}" "\${APPLE_API_KEY:+set}" >> '${calls}'
case "$1" in *call-runtime.mjs) exit ${ctx.callExit ?? 0} ;; esac
exit ${tool === 'pnpm' ? ctx.pnpmExit ?? 0 : 0}
`);
    chmodSync(path.join(bin, tool), 0o755);
  }
  const runnerTemp = path.join(home, 'runner');
  mkdirSync(runnerTemp);
  const githubEnv = path.join(home, 'github.env');
  writeFileSync(githubEnv, '');
  const c = { ...ctx, runnerTemp };
  const stepEnv = Object.fromEntries(Object.entries(step.env ?? {}).map(([key, value]) => [key, expand(value, c)]));
  const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', expand(step.run, c)], {
    cwd: repo, encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, RUNNER_TEMP: runnerTemp, GITHUB_ENV: githubEnv,
      GITHUB_REF_TYPE: ctx.refType ?? 'tag', GITHUB_REF_NAME: `v${ctx.version}`, ...stepEnv },
  });
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return { status: result.status, output: result.stdout + result.stderr, calls: read(calls).trim().split('\n').filter(Boolean),
    githubEnv: read(githubEnv), runnerTemp };
}

test('the release workflow runs on version tags and by hand, and builds macOS arm64, Windows x64 and Android before one publish', () => {
  const wf = workflow();
  const on = wf.on ?? wf[true];
  assert.ok(on.push?.tags?.some((tag) => /^v\*\.\*\.\*$|^v\*$/.test(tag)), `tag trigger: ${JSON.stringify(on.push)}`);
  assert.ok('workflow_dispatch' in on);
  const [macName, mac] = jobOn(wf, /^macos/) ?? [];
  const [winName, win] = jobOn(wf, /^windows/) ?? [];
  assert.ok(mac && win, 'a macOS and a Windows job');
  const android = Object.entries(wf.jobs).find(([, job]) => job.steps.some((step) => /build-android\.sh/.test(step.run ?? '')));
  assert.ok(android, 'an Android job runs mobile/build-android.sh');
  assert.match(JSON.stringify(mac.steps), /--target darwin-arm64/);
  assert.match(JSON.stringify(win.steps), /--target win32-x64/);
  const publish = wf.jobs['publish-release'];
  assert.ok(publish, 'a publish-release job');
  assert.deepEqual([...publish.needs].sort(), ['preflight', macName, winName, android[0]].sort(), 'publish-release reconciles the plan and all three builds');
  for (const [label, job] of [['macOS', mac], ['Windows', win], ['Android', android[1]]]) {
    assert.doesNotMatch(JSON.stringify(job.steps), /gh release (create|upload|edit)/, `${label} build job must only upload workflow artifacts`);
  }
  assert.match(JSON.stringify(android[1].steps), /gh release download/, 'Android carry-forward from the previous tag stays');
  assert.match(JSON.stringify(android[1].steps), /upload-artifact/, 'Android job still hands its APK over as a workflow artifact');
});

test('macOS cannot package if either parallel dependency fails', { skip: !posix }, (t) => {
  const prep = stepNamed(workflow().jobs['build-macos'], /alongside T3/);
  assert.equal(runStep(t, prep, {}).status, 0);
  assert.equal(runStep(t, prep, { callExit: 42 }).status, 42);
  assert.equal(runStep(t, prep, { pnpmExit: 43 }).status, 43);
});

test('only a runner acquisition failure on the newest release retries unassigned Apple jobs up to 3 times', async () => {
  const wf = workflow();
  const retry = YAML.parse(readFileSync(path.join(path.dirname(WORKFLOW), 'retry-macos-release.yml'), 'utf8'));
  assert.deepEqual(retry.on.workflow_run.workflows, [wf.name]);
  const job = retry.jobs.retry;
  assert.match(job.if, /workflow_run\.conclusion == 'failure'/);
  assert.match(job.if, /workflow_run\.conclusion == 'cancelled'/);
  assert.match(job.if, /workflow_run\.run_attempt <= 3/);
  assert.match(job.if, /workflow_run\.event == 'push'/);
  assert.match(job.if, /head_repository\.full_name == github\.repository/);
  const AsyncFunction = (async () => {}).constructor;
  const decide = new AsyncFunction('github', 'context', job.steps[0].with.script);
  const repo = { owner: 'test', repo: 'app' };
  const run = { id: 10, workflow_id: 1, head_branch: 'v1.2.3', status: 'completed', run_attempt: 1 };
  const unavailable = 'The job was not acquired by Runner of type hosted even after multiple attempts';
  async function replay({ mac, ios, latest, runPatch, message = unavailable, iosMessage = unavailable, windows = 'success' } = {}) {
    const calls = [];
    const activeRun = { ...run, ...runPatch };
    const jobs = [
      { id: 20, name: wf.jobs['build-macos'].name, conclusion: 'cancelled', steps: [], runner_id: 0, ...mac },
      { id: 23, name: wf.jobs['build-ios'].name, conclusion: 'success', steps: [], runner_id: 0, ...ios },
      { id: 21, name: wf.jobs['build-windows'].name, conclusion: windows },
      { id: 22, name: wf.jobs['publish-release'].name, conclusion: 'skipped' },
    ];
    const actions = {
      listJobsForWorkflowRun: () => ({ data: { jobs } }),
      listWorkflowRuns: () => ({ data: { workflow_runs: [{ ...activeRun, ...latest }] } }),
    };
    const checks = { listAnnotations: ({ check_run_id }) => ({ data: [{ message: check_run_id === 23 ? iosMessage : message }] }) };
    await decide({ rest: { actions, checks }, request: (...args) => calls.push(args) },
      { repo, payload: { workflow_run: activeRun } });
    return calls;
  }
  assert.deepEqual(await replay(), [['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: 20 }]]);
  assert.deepEqual(await replay({ runPatch: { run_attempt: 2 } }),
    [['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: 20 }]]);
  assert.deepEqual(await replay({ runPatch: { run_attempt: 3 } }),
    [['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: 20 }]]);
  const ios = { conclusion: 'cancelled' };
  assert.deepEqual(await replay({ ios }), [['POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs', { ...repo, run_id: run.id }]]);
  assert.deepEqual(await replay({ mac: { conclusion: 'success' }, ios }),
    [['POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun', { ...repo, job_id: 23 }]]);
  for (const scenario of [
    { ios, iosMessage: 'Cancelled by user' }, { ios: { ...ios, steps: [{}] } }, { ios: { ...ios, runner_id: 5 } },
    { ios, windows: 'failure' }, { mac: { conclusion: 'success' } },
    { latest: { id: 11 } }, { latest: { run_attempt: 2 } }, { latest: { status: 'in_progress' } },
    { message: 'Cancelled by user' }, { mac: { runner_id: 5 } }, { mac: { steps: [{}] } },
    { mac: { conclusion: 'failure' } }, { windows: 'failure' },
  ]) assert.deepEqual(await replay(scenario), []);
});

test('Apple jobs start independently after preflight, release commits skip macOS PTY CI, and PREV_TAG skips unpublished tags', () => {
  const jobs = workflow().jobs;
  const ios = jobs['build-ios'];
  assert.equal(ios['runs-on'], 'macos-26');
  for (const platform of ['macos', 'ios']) {
    const job = jobs[`build-${platform}`];
    assert.deepEqual(job.needs, ['preflight']);
    assert.equal(job.if, `\${{ needs.preflight.outputs.run_${platform} == 'true' }}`);
  }
  assert.ok(!jobs['publish-release'].needs.includes('build-ios'));
  const cache = ios.steps.filter((step) => step.with?.path?.includes('RubatoXcodeCAS'));
  assert.equal(cache.length, 2);
  assert.equal(cache[0].with.key, cache[1].with.key);
  assert.doesNotMatch(JSON.stringify(cache), /xcode27/);

  const planStep = jobs.preflight.steps.find((step) => /resolve platform plan/i.test(step.name ?? ''));
  assert.match(planStep.run, /PUBLISHED_TAGS=/);
  assert.match(planStep.run, /select\(\.draft == false\)/);

  const piCi = YAML.parse(readFileSync(path.join(path.dirname(WORKFLOW), 'pi-runtime-ci.yml'), 'utf8'));
  assert.match(String(piCi.jobs['macos-native-pty'].if), /!startsWith\(github\.event\.head_commit\.message, 'Release v'\)/);
});

test('a tag release never publishes an unsigned macOS app (missing signing secrets fail the build)', { skip: !posix && 'bash' }, (t) => {
  const [, mac] = jobOn(workflow(), /^macos/);
  const build = stepNamed(mac, /build/i);
  const run = runStep(t, build, { version: '0.1.1', refType: 'tag', secrets: {} });
  const unsigned = run.calls.some((call) => /build-desktop-release\.mjs.*--unsigned/.test(call));
  assert.ok(run.status !== 0 || !unsigned,
    `a v0.1.1 tag push without CSC_LINK built an unsigned, unnotarized app and would publish it:\n${run.calls.join('\n')}`);
});

test('with signing secrets the macOS build signs and notarizes; a manual dry run may stay unsigned', { skip: !posix && 'bash' }, (t) => {
  const [, mac] = jobOn(workflow(), /^macos/);
  const build = stepNamed(mac, /build/i);
  const secrets = { CSC_LINK: 'base64-p12', CSC_KEY_PASSWORD: 'pw', APPLE_API_KEY: Buffer.from('fake-p8-key').toString('base64'), APPLE_API_KEY_ID: 'id', APPLE_API_ISSUER: 'issuer' };
  const signed = runStep(t, build, { version: '0.1.1', refType: 'tag', secrets });
  assert.equal(signed.status, 0, signed.output);
  const call = signed.calls.find((line) => /build-desktop-release\.mjs/.test(line));
  assert.ok(call && !/--unsigned|--no-notarize/.test(call), `signed build call: ${call}`);
  assert.match(call, /CSC_LINK=set\|APPLE_API_KEY=set/, 'signing and notarization secrets reach the build');
  assert.ok(signed.calls.some((line) => /verify-desktop-package\.mjs.*--target darwin-arm64.*--version 0\.1\.1/.test(line)), 'post-package smoke check runs');
  const dry = runStep(t, build, { version: '0.1.1', refType: 'branch', dryRun: 'true', secrets: {} });
  assert.equal(dry.status, 0, `a dry run without secrets still builds: ${dry.output}`);
});

test('the Android build restores Rubato\'s release keystore from secrets and refuses a release without it', { skip: !posix && 'bash' }, (t) => {
  const wf = workflow();
  const [, job] = Object.entries(wf.jobs).find(([, j]) => j.steps.some((step) => /build-android\.sh/.test(step.run ?? '')));
  const restore = job.steps.find((step) => /keystore|signing/i.test(step.name ?? '') && step.run);
  assert.ok(restore, 'a keystore restore step');
  const missing = runStep(t, restore, { version: '0.1.1', refType: 'tag', secrets: {} });
  assert.notEqual(missing.status, 0, 'a tag release without the keystore fails instead of signing with a new key');
  const b64 = (text) => Buffer.from(text).toString('base64');
  const props = 'storeFile=rubato-release.jks\nstorePassword=x\nkeyAlias=rubato\nkeyPassword=x\n';
  const restored = runStep(t, restore, { version: '0.1.1', refType: 'tag',
    secrets: { ANDROID_KEYSTORE_BASE64: b64('JKS-BYTES'), ANDROID_KEYSTORE_PROPERTIES_BASE64: b64(props) } });
  assert.equal(restored.status, 0, restored.output);
  const signing = /^RUBATO_ANDROID_SIGNING=(.+)$/m.exec(restored.githubEnv)?.[1];
  assert.ok(signing, 'RUBATO_ANDROID_SIGNING points build-android.sh at the restored folder');
  assert.equal(readFileSync(path.join(signing, 'rubato-release.jks'), 'utf8'), 'JKS-BYTES');
  assert.equal(readFileSync(path.join(signing, 'keystore.properties'), 'utf8'), props);
  for (const file of ['rubato-release.jks', 'keystore.properties']) assert.equal(statSync(path.join(signing, file)).mode & 0o077, 0, `${file} is private`);
  const build = job.steps.find((step) => /build-android\.sh/.test(step.run ?? ''));
  assert.doesNotMatch(build.run, /RUBATO_ANDROID_SIGNING=/, 'the build does not override the restored keystore');
});

test('the published release carries the updater feeds, installers and the Android APK with its Rubato.json', () => {
  const wf = workflow();
  const uploads = Object.values(wf.jobs).flatMap((job) => job.steps.filter((step) => /upload-artifact/.test(step.uses ?? '')).map((step) => String(step.with?.path ?? ''))).join('\n');
  for (const want of [/\*\.dmg/, /\*\.zip/, /latest-mac\.yml/, /\*\.exe/, /latest\.yml/, /\*\.blockmap/, /Rubato\.apk/, /Rubato\.json/])
    assert.match(uploads, want, `release assets include ${want}`);
  const publish = wf.jobs['publish-release'];
  const script = publish.steps.map((step) => step.run ?? '').join('\n');
  assert.doesNotMatch(script, /--prerelease/);
  assert.match(script, /gh release edit[^\n]*--draft=false --latest/, 'electron-updater (releaseType release) and the desktop APK fetch only see published releases, so the draft is flipped public');
  assert.equal(wf.permissions?.contents ?? publish.permissions?.contents, 'write');
});

test('no workflow step prints secret material', () => {
  const wf = workflow();
  for (const [name, job] of Object.entries(wf.jobs)) for (const step of job.steps) {
    const run = step.run ?? '';
    assert.doesNotMatch(run, /set -x|echo[^\n]*secrets\.|printf[^\n]*secrets\./, `${name} / ${step.name}`);
    assert.doesNotMatch(run, /\$\{\{\s*secrets\./, `${name} / ${step.name}: secrets go through env, not inline into the script`);
  }
});

// ================================================================ electron-builder config

async function builder() {
  assert.ok(existsSync(BUILDER), 'packaging/electron-builder.rubato.mjs has not landed');
  return import(pathToFileURL(BUILDER).href);
}

test('the macOS build is Rubato (app.rubato.t3), dmg + zip on arm64, ships Resources/rubato and publishes to keepitmello/Rubato', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const staged = scratch(t, 'rb-accept-staged-');
  const config = createRubatoBuilderConfig({ target: 'darwin-arm64', stagedRubatoDir: staged, outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  assert.equal(config.appId, 'app.rubato.t3');
  assert.equal(config.productName, 'Rubato');
  assert.deepEqual(config.publish, [{ provider: 'github', owner: 'keepitmello', repo: 'Rubato', releaseType: 'release' }]);
  assert.deepEqual(config.mac.target.map((entry) => [entry.target, entry.arch]), [['dmg', ['arm64']], ['zip', ['arm64']]]);
  assert.ok(config.extraResources.some((entry) => path.resolve(entry.from) === path.resolve(staged) && entry.to === 'rubato'), 'Resources/rubato');
  assert.doesNotMatch(JSON.stringify(config), /T3[ -]?Code|t3code|com\.t3tools/i, 'no T3 Code branding in the build');
  const unsigned = config.mac;
  assert.equal(unsigned.hardenedRuntime, false);
  const signed = createRubatoBuilderConfig({ target: 'darwin-arm64', stagedRubatoDir: staged, outputDir: scratch(t, 'rb-accept-out-'),
    env: { CSC_LINK: 'x', CSC_KEY_PASSWORD: 'y', APPLE_API_KEY: 'k', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 'j' } }).mac;
  assert.equal(signed.hardenedRuntime, true);
  assert.ok(signed.notarize, 'notarized when Apple API key secrets are present');
  const entitlements = readFileSync(signed.entitlements, 'utf8');
  for (const key of ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input'])
    assert.match(entitlements, new RegExp(key.replaceAll('.', '\\.')), `${key} (Electron JIT, voice input and companion calls)`);
  assert.ok(signed.extendInfo?.NSMicrophoneUsageDescription, 'microphone usage description');
});

test('the Windows build is a Rubato NSIS installer on x64 with the same GitHub feed', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const config = createRubatoBuilderConfig({ target: 'win32-x64', stagedRubatoDir: scratch(t, 'rb-accept-staged-'), outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  assert.equal(config.productName, 'Rubato');
  assert.equal(config.appId, 'app.rubato.t3');
  assert.deepEqual(config.win.target.map((entry) => [entry.target, entry.arch]), [['nsis', ['x64']]]);
  assert.deepEqual(config.publish, [{ provider: 'github', owner: 'keepitmello', repo: 'Rubato', releaseType: 'release' }]);
  assert.doesNotMatch(JSON.stringify(config), /T3[ -]?Code|t3code|com\.t3tools/i);
});

test('Windows builds a sibling slot without running the old uninstaller or touching the active app', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const config = createRubatoBuilderConfig({ target: 'win32-x64', stagedRubatoDir: scratch(t, 'rb-accept-staged-'), outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  assert.deepEqual(config.nsis.preCompressedFileExtensions, ['.zst']);
  const include = readFileSync(config.nsis.include, 'utf8');
  assert.match(include, /!macro customInit\s+!cd "\$\{RUBATO_SECTION_DIR\}"/);
  const section = readFileSync(path.join(path.dirname(config.nsis.include), 'nsis/installSection.nsh'), 'utf8');
  assert.doesNotMatch(section, /uninstallOldVersion|RMDir \/r|Get-CimInstance|Stop-Process|CHECK_APP_RUNNING/i);
  assert.match(section, /StrCpy \$previousSlot "\$INSTDIR"[\s\S]*StrCpy \$INSTDIR "\$INSTDIR\.rb"[\s\S]*Rename "\$INSTDIR"/);
  assert.match(section, /SetCompress off[\s\S]*Nsis7z::Extract[\s\S]*customFiles_x64[\s\S]*server\.asar[\s\S]*rubato-app\.tar\.zst[\s\S]*registryAddInstallInfo[\s\S]*customInstall[\s\S]*StartApp/);
  assert.match(section, /APP_INSTALLER_STORE_FILE/);
});

test('the Windows archive build ships all split packs and rubato-bundle.json while macOS stays unpacked', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const archiveDir = scratch(t, 'rb-accept-win-archive-');
  const winConfig = createRubatoBuilderConfig({ target: 'win32-x64', rubatoArchiveDir: archiveDir, outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  const { WINDOWS_PACK_MOUNTS, windowsPackFile } = await import('../../rubato-pi/src/bundle-archive.mjs');
  for (const kind of Object.keys(WINDOWS_PACK_MOUNTS)) assert.ok(winConfig.extraResources.some(entry => entry.to === windowsPackFile(kind)));
  assert.ok(winConfig.extraResources.some((entry) => entry.to === 'rubato-bundle.json'));
  assert.equal(winConfig.extraResources.some((entry) => entry.to === 'rubato' || entry.to === 'rubato/node_modules'), false);
});

// A hand-made ~/.rubato/Launch-Rubato.vbs on one install ran a path an update replaced, so the app
// stopped opening with "file not found". Install and update rewrite it to open the installed app.
test('the Windows installer points an existing Launch-Rubato.vbs at the installed app', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const config = createRubatoBuilderConfig({ target: 'win32-x64', stagedRubatoDir: scratch(t, 'rb-accept-staged-'), outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  const include = readFileSync(config.nsis.include, 'utf8');
  const install = include.match(/!macro customInstall\n([\s\S]*?)!macroend/)?.[1] ?? '';
  assert.match(install, /\$\{If\} \$\{FileExists\} "\$PROFILE\\\.rubato\\Launch-Rubato\.vbs"[\s\S]*GetTempFileName \$1 "\$PROFILE\\\.rubato"[\s\S]*FileOpen \$0 "\$1" w/);
  assert.match(install, /FileWrite \$0 `CreateObject\("WScript\.Shell"\)\.Run """\$appExe""", 1, False\$\\r\$\\n`\n\s*FileClose \$0[\s\S]*MoveFileExW\(w r1, w "\$PROFILE\\\.rubato\\Launch-Rubato\.vbs", i 9\)/);
});

// T3's desktop starts its backend from <app>/apps/server/dist/bin.mjs (resources/server.asar on
// Windows; DesktopEnvironment.ts at the pin). T3's own packaging assembles that staging app
// (scripts/build-desktop-artifact.ts); a package without it opens a window with no server.
test('the packaged app carries T3\'s backend where the desktop looks for it', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  for (const target of ['darwin-arm64', 'win32-x64']) {
    const config = createRubatoBuilderConfig({ target, stagedRubatoDir: scratch(t, 'rb-accept-staged-'), outputDir: scratch(t, 'rb-accept-out-'), env: {} });
    const text = JSON.stringify(config);
    const viaStaging = /apps\/server\/dist|server\.asar/.test(text) || /build-desktop-artifact/.test(readFileSync(path.join(integration, 'packaging', 'build-desktop-release.mjs'), 'utf8'));
    assert.ok(viaStaging, `${target}: nothing puts apps/server/dist/bin.mjs into the app (no files/extraResources for it, and T3's build-desktop-artifact staging is not used)`);
  }
});

test('the post-package smoke check fails a package that has no T3 backend inside', async (t) => {
  assert.ok(existsSync(VERIFY), 'packaging/verify-desktop-package.mjs has not landed');
  const { verifyDesktopPackage } = await import(pathToFileURL(VERIFY).href);
  // A Rubato.app that passes every identity, feed and bundle check, and has no app.asar.
  const app = path.join(scratch(t, 'rb-accept-app-'), 'Rubato.app');
  const resources = path.join(app, 'Contents', 'Resources');
  mkdirSync(resources, { recursive: true });
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleIdentifier</key><string>app.rubato.t3</string>'
    + '<key>CFBundleName</key><string>Rubato</string><key>CFBundleShortVersionString</key><string>0.1.1</string></dict></plist>');
  writeFileSync(path.join(resources, 'app-update.yml'), 'provider: github\nowner: keepitmello\nrepo: Rubato\n');
  const rubato = path.join(resources, 'rubato');
  for (const dir of ['engine', 'harness/pi-server', 'harness/rubato-pi', 'harness/t3-integration/src', 'harness/prompts/.build', 'harness/skills', 'harness/companion']) {
    mkdirSync(path.join(rubato, dir), { recursive: true });
    writeFileSync(path.join(rubato, dir, 'x.mjs'), '');
  }
  for (const role of ['lead', 'teammate', 'agent']) writeFileSync(path.join(rubato, 'harness/prompts/.build', `${role}.pi.md`), '#');
  writeFileSync(path.join(rubato, 'bundle.json'), JSON.stringify({ version: '0.1.1', commit: 'c', t3Commit: 't', platform: 'darwin', arch: 'arm64', builtAt: 'now' }));
  const result = await verifyDesktopPackage({ appPath: app, target: 'darwin-arm64', expectedVersion: '0.1.1' });
  assert.equal(result.ok, false, `smoke check passed a package with no T3 backend (no app.asar / apps/server/dist/bin.mjs): ${result.checks.join('; ')}`);
});

// ================================================================ standard updater wiring

// RubatoReleaseUpdates.ts imports electron-updater, which only the T3 tree has; a stand-in lets
// its drain and call-guard logic run here.
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === 'electron-updater') return { url: 'data:text/javascript,export const autoUpdater = { on() {} };', shortCircuit: true };
  return next(specifier, context);
}`)}`);

async function releaseUpdates() {
  assert.ok(existsSync(RELEASE_UPDATES), 'RubatoReleaseUpdates.ts has not landed');
  const mod = await import(pathToFileURL(RELEASE_UPDATES).href);
  mod.resetRubatoReleaseUpdateStateForTests?.();
  return mod;
}

function hooks(canRestart) {
  const events = [];
  return { events, hooks: {
    canRestartNow: async () => { events.push('check'); return canRestart; },
    stopBundledEngine: async (options) => { events.push(`stop:${JSON.stringify(options)}`); },
  } };
}

test('the update feed is keepitmello/Rubato GitHub Releases', async () => {
  const mod = await releaseUpdates();
  assert.deepEqual({ ...mod.RUBATO_GITHUB_RELEASE_FEED }, { provider: 'github', owner: 'keepitmello', repo: 'Rubato', releaseType: 'release' });
});

test('installing an update waits out a companion call, and otherwise drains the engine first', async () => {
  const mod = await releaseUpdates();
  const blocked = hooks(false);
  const refused = await mod.prepareForReleaseUpdateInstall(blocked.hooks);
  assert.equal(refused.allowed, false);
  assert.deepEqual(blocked.events, ['check'], 'no engine stop during a call');
  const free = hooks(true);
  free.hooks.terminateDetachedWorkers = async () => { free.events.push('cleanup-workers'); };
  assert.equal((await mod.prepareForReleaseUpdateInstall(free.hooks)).allowed, true);
  assert.deepEqual(free.events, ['check', 'stop:{"drain":true}', 'cleanup-workers']);
});

test('findDetachedBundleWorkers matches detached Rubato.app research workers and their child pi processes only', async () => {
  const mod = await releaseUpdates();
  const appBin = '/Applications/Rubato.app/Contents/MacOS/Rubato';
  const samplePs = [
    '  100     1   100 /Applications/Rubato.app/Contents/MacOS/Rubato',
    '  200     1   200 /Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/rubato/engine/pi/rubato-features/media-tools/src/research/ego-browser-run.mjs --prompt-file /tmp/p.md',
    '  201   200   201 pi',
    '  300     1   300 /Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/rubato/engine/pi/rubato-features/media-tools/src/research/cua-worker-run.mjs --prompt-file /tmp/c.md',
    '  400     1   400 /opt/homebrew/bin/node /Applications/Rubato.app/Contents/Resources/rubato/engine/pi/rubato-features/media-tools/src/research/ego-browser-run.mjs',
    '  500   100   100 /Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/app.asar/apps/server/dist/bin.mjs',
  ].join('\n');
  assert.deepEqual(mod.findDetachedBundleWorkers(samplePs, appBin, 100), [
    { pid: 200, pgid: 200 },
    { pid: 300, pgid: 300 },
    { pid: 201, pgid: 201 },
  ]);
});

test('Restart in a packaged app drains, then relaunches; it is refused during a call and outside a packaged app', async () => {
  const mod = await releaseUpdates();
  const order = [];
  const app = (isPackaged) => ({ isPackaged, relaunch: () => order.push('relaunch'), quit: () => order.push('quit') });
  assert.equal((await mod.restartPackagedRubatoApp(app(false), hooks(true).hooks)).accepted, false);
  assert.deepEqual(order, []);
  const call = hooks(false);
  assert.equal((await mod.restartPackagedRubatoApp(app(true), call.hooks)).accepted, false);
  assert.deepEqual(order, []);
  assert.ok(!call.events.some((event) => event.startsWith('stop')));
  const ok = hooks(true);
  ok.hooks.stopBundledEngine = async (options) => { order.push(`stop:${options.drain}`); };
  assert.equal((await mod.restartPackagedRubatoApp(app(true), ok.hooks)).accepted, true);
  assert.deepEqual(order, ['stop:true', 'relaunch', 'quit'], 'the engine is drained before the app quits');
});

test('Restart with a downloaded release installs it through the release updater instead of relaunching the old app', async () => {
  const mod = await releaseUpdates();
  const order = [];
  const app = { isPackaged: true, relaunch: () => order.push('relaunch'), quit: () => order.push('quit') };
  const ok = hooks(true);
  ok.hooks.stopBundledEngine = async (options) => { order.push(`stop:${options.drain}`); };
  ok.hooks.releaseUpdater = {
    getState: () => ({ phase: 'downloaded' }),
    install: async (source) => { order.push(`install:${source}`); return { accepted: true, state: null }; },
  };
  assert.equal((await mod.restartPackagedRubatoApp(app, ok.hooks)).accepted, true);
  assert.deepEqual(order, ['install:restart'], 'the updater drains and installs; no relaunch races the installer');
  // While installing, a restart is refused rather than racing it.
  ok.hooks.releaseUpdater.getState = () => ({ phase: 'installing' });
  const refused = await mod.restartPackagedRubatoApp(app, ok.hooks);
  assert.equal(refused.accepted, false);
  assert.match(refused.reason, /already installing/);
});

test('a packaged Rubato turns the T3 updater off and lends its backend shutdown to the release updater', async () => {
  const { integrationEdits } = await import(pathToFileURL(path.join(integration, 'apply.mjs')).href);
  const updates = integrationEdits['apps/desktop/src/updates/DesktopUpdates.ts'] ?? [];
  const additions = updates.map(([, addition]) => addition).join('\n');
  assert.match(additions, /return RUBATO_RELEASE_OWNS_UPDATES;/, 'T3 DesktopUpdates is disabled in a packaged Rubato');
  assert.match(additions, /registerRubatoReleaseShutdown\(/, 'T3 lends its backend and tunnel shutdown');
  assert.match(additions, /sshEnvironment\.closeAllTunnels/);
  assert.doesNotMatch(additions, /setAutoDownload\(|setAutoInstallOnAppQuit\(|prepareForReleaseUpdateInstall/, 'T3 no longer drives electron-updater for Rubato');
  // Windows install-on-quit lives in the release updater now (commit a8e7ec34c).
  const updater = readFileSync(path.join(integration, 'overlay/apps/desktop/src/updates/RubatoReleaseUpdater.ts'), 'utf8');
  assert.match(updater, /updater\.autoInstallOnAppQuit = !isMac;/);
  assert.match(updater, /updater\.autoDownload = false;/);
});

test('the release updater installs only after the engine drained and T3 backends stopped', async () => {
  const mod = await releaseUpdates();
  const order = [];
  mod.registerRubatoReleaseShutdown({
    prepare: async () => { order.push('t3-shutdown'); },
    recover: async () => { order.push('t3-recover'); },
  });
  const ok = hooks(true);
  ok.hooks.stopBundledEngine = async () => { order.push('engine-drain'); };
  ok.hooks.terminateDetachedWorkers = async () => { order.push('workers'); };
  assert.equal((await mod.prepareFullReleaseInstall(ok.hooks)).allowed, true);
  assert.deepEqual(order, ['engine-drain', 'workers', 't3-shutdown']);
  order.length = 0;
  const call = hooks(false);
  assert.equal((await mod.prepareFullReleaseInstall(call.hooks)).allowed, false);
  assert.deepEqual(order, [], 'a call stops nothing');
});

test('an install started elsewhere still drains the engine on before-quit-for-update', async () => {
  const mod = await releaseUpdates();
  const listeners = new Map();
  const updater = { on: (event, listener) => listeners.set(event, listener) };
  const stops = [];
  mod.registerBeforeQuitForUpdateHook(updater, { stopBundledEngine: async (options) => { stops.push(options); } });
  listeners.get('before-quit-for-update')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(stops, [{ drain: true }]);
});

test('the release updater is wired into the applied desktop app', async () => {
  const { integrationEdits, integrationOverlays } = await import(pathToFileURL(path.join(integration, 'apply.mjs')).href);
  const pinned = JSON.parse(readFileSync(path.join(integration, 'upstream.json'), 'utf8'));
  assert.ok(integrationOverlays.includes('apps/desktop/src/updates/RubatoReleaseUpdates.ts'), 'RubatoReleaseUpdates.ts is an overlay file');
  for (const file of ['RubatoEngineLifecycle.ts', 'RubatoTray.ts', 'RubatoLegacyMigration.ts'])
    assert.ok(integrationOverlays.includes(`apps/desktop/src/rubato/${file}`), `${file} is an overlay file`);
  assert.ok(integrationOverlays.includes('apps/desktop/src/updates/RubatoReleaseUpdater.ts'), 'RubatoReleaseUpdater.ts is an overlay file');
  const updates = integrationEdits['apps/desktop/src/updates/DesktopUpdates.ts'] ?? [];
  assert.ok(updates.some(([, addition]) => /registerRubatoReleaseShutdown/.test(addition)), 'DesktopUpdates lends its shutdown to the release updater');
  const windowEdits = integrationEdits['apps/desktop/src/window/DesktopWindow.ts'] ?? [];
  assert.ok(windowEdits.some(([, addition]) => /attachRubatoReleaseIpc\(Electron\)/.test(addition)), 'the first window attaches the release updater');
  const menuEdits = integrationEdits['apps/desktop/src/window/DesktopApplicationMenu.ts'] ?? [];
  assert.ok(menuEdits.some(([, addition]) => /checkRubatoReleaseFromMenu/.test(addition)), 'Check for Updates asks the release updater');
  assert.ok('apps/desktop/src/updates/DesktopUpdates.ts' in pinned.targets, 'upstream.json lists DesktopUpdates.ts with the pin hash');
});

test('packaged-mode desktop and server code never shells out through /bin/bash or /bin/sh', () => {
  const files = [
    RELEASE_UPDATES,
    ...[
      'RubatoEngineLifecycle.ts',
      'RubatoTray.ts',
      'RubatoLegacyMigration.ts',
      'RubatoBundleUnpack.ts',
      'RubatoUpdateSplash.ts',
      'RubatoUpdateSplashView.ts',
      'RubatoUpdateCleanup.ts',
    ].map((file) => path.join(integration, 'overlay/apps/desktop/src/rubato', file)),
    path.join(repo, 'harness/rubato-pi/src/runtime-paths.mjs'),
    path.join(repo, 'harness/rubato-pi/src/bundle-archive.mjs'),
    path.join(integration, 'src/app/android-release.mjs'),
  ];
  for (const file of files) {
    assert.ok(existsSync(file), `${path.relative(repo, file)} has not landed`);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /['"]\/bin\/(ba)?sh['"]/, path.relative(repo, file));
  }
});

// ================================================================ Settings › About in a packaged app

test('Settings › About in a packaged app shows the release from bundle.json and never runs the checkout updater', async (t) => {
  const { createAppService } = await import(pathToFileURL(path.join(integration, 'src/app/service.mjs')).href);
  const home = scratch(t, 'rb-accept-about-');
  const bundle = path.join(home, 'rubato');
  mkdirSync(bundle);
  writeFileSync(path.join(bundle, 'bundle.json'), JSON.stringify({ version: '0.1.1', commit: 'a1b2c3d4e5f6a7b8', t3Commit: '59651c1761f6',
    platform: process.platform, arch: process.arch, builtAt: '2026-12-01T00:00:00.000Z' }));
  const ran = path.join(home, 'runner-ran');
  mkdirSync(path.join(home, 'no-checkout'));
  const service = createAppService({ root: path.join(home, 'no-checkout'), env: { HOME: home, PATH: '/usr/bin:/bin', RUBATO_BUNDLE_DIR: bundle },
    runner: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(ran)}, '1')`] });
  const version = await service.handle('version');
  assert.equal(version.release, '0.1.1');
  assert.equal(version.revision, 'a1b2c3d4e5f6a7b8');
  await service.handle('restart').catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(existsSync(ran), false, 'a packaged app restarts through the app (drain + relaunch), not the checkout updater (gui-update.sh)');
});

test('one WSL archive serves both Windows packaging and release publishing', (t) => {
  const { jobs } = workflow();
  const archive = jobs['build-wsl'].steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with;
  const windows = jobs['build-windows'];
  const input = windows.steps.find(step => step.uses?.startsWith('actions/download-artifact@')).with;
  const installer = windows.steps.find(step => step.with?.name === 'release-windows-x64').with;
  const publish = jobs['publish-release'].steps.find(step => step.uses?.startsWith('actions/download-artifact@')).with;
  assert.equal(input.name, archive.name);
  assert.equal(stepNamed(windows, /verify Windows NSIS package/).env.RUBATO_WSL_RUNTIME_DIR, input.path);

  const work = scratch(t, 'rb-accept-wsl-assets-');
  const runner = path.join(work, 'runner');
  const files = { 'wsl/wsl-runtime.tar.gz': 'archive', 'wsl/wsl-runtime.tar.gz.sha256': 'checksum', 'release-windows/Rubato.exe': 'installer' };
  // Resolve the real upload paths and publish selector, not a hardcoded artifact layout.
  for (const artifact of [archive, installer]) {
    assert.ok(path.matchesGlob(artifact.name, publish.pattern), `publish must use ${artifact.name} directly`);
    for (const [source, content] of Object.entries(files)) {
      const patterns = expand(artifact.path, { runnerTemp: runner }).trim().split('\n');
      if (!patterns.some(pattern => path.matchesGlob(path.join(runner, source), pattern))) continue;
      const dir = path.join(work, 'downloads', artifact.name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, path.basename(source)), content);
    }
  }
  const windowsPaths = expand(installer.path, { runnerTemp: runner }).trim().split('\n');
  for (const basename of ['wsl-runtime.tar.gz', 'wsl-runtime.tar.gz.sha256']) {
    assert.ok(!windowsPaths.some(pattern => path.matchesGlob(path.join(runner, 'release-windows', basename), pattern)), 'must not re-upload WSL files');
  }
  assert.deepEqual([...new Set(windowsPaths.map(entry => path.dirname(entry)))], [path.join(runner, 'release-windows')]);
  execFileSync(process.execPath, [path.join(repo, 'scripts/stage-release-assets.mjs'), path.join(work, 'downloads'), path.join(work, 'out')]);
  for (const [source, content] of Object.entries(files)) {
    assert.equal(readFileSync(path.join(work, 'out', path.basename(source)), 'utf8'), content);
  }
});

test('publish-release builds a draft, uploads and verifies every asset, and only then flips it public in one step', () => {
  const publish = workflow().jobs['publish-release'];
  const download = publish.steps.findIndex((step) => step.uses?.startsWith('actions/download-artifact@'));
  assert.notEqual(download, -1);
  assert.notEqual(publish.steps[download].with['merge-multiple'], true, 'downloads must not silently overwrite duplicate names');
  const steps = publish.steps.map((step) => ({ name: step.name ?? '', run: step.run ?? '' }));
  const indexOf = (re) => steps.findIndex((step) => re.test(step.run));
  const stage = indexOf(/node scripts\/stage-release-assets\.mjs release-downloads release-assets/);
  const create = indexOf(/gh release create[^\n]*--draft|gh release create[\s\S]*?--draft/);
  const upload = indexOf(/gh release upload[\s\S]*--clobber/);
  const verify = steps.findIndex((step) => /latest-mac\.yml/.test(step.run) && /latest\.yml/.test(step.run) && /Rubato\.apk/.test(step.run));
  const publishIdx = indexOf(/gh release edit[^\n]*--draft=false/);
  assert.ok(stage > download && create > stage, 'artifacts are staged and validated before creating a draft');
  assert.ok(upload >= create, 'assets are uploaded after the draft exists');
  assert.ok(verify > upload, 'verification runs after upload');
  assert.ok(publishIdx > verify, 'publishing happens only after verification');
  assert.match(steps[publishIdx].run, /--draft=false --latest/);
  assert.equal(steps.filter((step) => /--draft=false/.test(step.run)).length, 1, 'exactly one public flip');
  assert.match(steps[create].run, /already public[\s\S]*exit 1/, 'a public release for the tag fails loudly instead of being mutated');
  assert.match(steps[verify].run, /GITHUB_REF_TYPE[\s\S]*REQUIRE_MAC="true"[\s\S]*REQUIRE_WIN="true"/, 'tag releases require both manifests');
  const cond = String(publish.if);
  assert.match(cond, /run_macos != 'true' \|\| needs\.build-macos\.result == 'success'/, 'planned macOS must succeed');
  assert.match(cond, /run_windows != 'true' \|\| needs\.build-windows\.result == 'success'/, 'planned Windows must succeed');
  assert.match(cond, /!inputs\.dry_run/);
});

test('a nested Windows artifact publishes only when every uploaded file is present on the draft', { skip: !posix && 'bash' }, (t) => {
  const { steps } = workflow().jobs['publish-release'];
  const version = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  const stage = stepNamed({ steps }, /^Stage release files/);
  const publishSteps = steps.slice(steps.indexOf(stage)).map(({ run }) => expand(run, { version }));
  for (const lostAsset of ['', 'Rubato-arm64.dmg.blockmap']) {
    const work = scratch(t, 'rb-accept-publish-');
    const nestedAssets = [
      'mac/Rubato-arm64.dmg', 'mac/Rubato-arm64.zip', 'mac/Rubato-arm64.dmg.blockmap', 'mac/latest-mac.yml',
      'win/release-windows/Rubato-x64.exe', 'win/release-windows/latest.yml',
      'win/wsl/wsl-runtime.tar.gz', 'win/wsl/wsl-runtime.tar.gz.sha256',
      'android/Rubato.apk', 'android/Rubato.json',
    ];
    for (const relative of nestedAssets) {
      const file = path.join(work, 'release-downloads', relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, relative);
    }
    mkdirSync(path.join(work, 'scripts'));
    writeFileSync(path.join(work, 'scripts', 'stage-release-assets.mjs'),
      readFileSync(path.join(repo, 'scripts', 'stage-release-assets.mjs')));
    writeFileSync(path.join(work, 'gh'), `#!/bin/sh
case "$1 $2" in
  'api repos/test/rubato/releases') ;;
  'release create') echo create >> calls ;;
  'release upload')
    echo upload >> calls
    shift 3
    for file; do
      test "$file" = --clobber && continue
      test -f "$file" || exit 1
      name="\${file##*/}"
      test "$name" = "$LOST_ASSET" || printf '%s\\n' "$name" >> remote
    done
    ;;
  'release view') echo verify >> calls; cat remote ;;
  'release edit') echo publish >> calls ;;
  *) exit 1 ;;
esac
`);
    chmodSync(path.join(work, 'gh'), 0o755);
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', publishSteps.join('\n')], {
      cwd: work, encoding: 'utf8',
      env: {
        PATH: `${work}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        GITHUB_REPOSITORY: 'test/rubato', GITHUB_OUTPUT: 'output', GITHUB_SHA: 'test-sha', GITHUB_REF_TYPE: 'tag',
        RUN_MACOS: 'true', RUN_WINDOWS: 'true', RUN_ANDROID: 'true', CARRY_ANDROID_FROM: '', LOST_ASSET: lostAsset,
      },
    });
    assert.equal(result.status, lostAsset ? 1 : 0, result.stdout + result.stderr);
    assert.equal(readFileSync(path.join(work, 'calls'), 'utf8'), `create\nupload\nverify\n${lostAsset ? '' : 'publish\n'}`);
    if (lostAsset) assert.ok(result.stdout.includes(`missing required asset: ${lostAsset}`));
  }
});


test('the packaged tray invokes the same interactive release check as the app menu', async () => {
  const { bundledRuntimeEdits } = await import('../bundled-runtime-edits.mjs');
  const additions = bundledRuntimeEdits['apps/desktop/src/window/DesktopWindow.ts'].map(([, code]) => code).join('\n');
  assert.match(additions, /import \{ checkRubatoReleaseFromMenu \} from "..\/updates\/RubatoReleaseUpdates.ts"/);
  assert.match(additions, /setRubatoUpdateCheck\(\(\) => void checkRubatoReleaseFromMenu\(Electron.dialog\)/);
  assert.doesNotMatch(additions, /checkRubatoUpdatesNow/);
});

test('failed shutdown must not hand a live installation to NSIS', async () => {
  const mod = await releaseUpdates();
  const failed = hooks(true).hooks;
  failed.stopBundledEngine = async () => ({ stopped: false, killed: true });
  await assert.rejects(mod.prepareFullReleaseInstall(failed), /still shutting down/);
  mod.registerRubatoReleaseShutdown({ prepare: async () => { throw new Error('busy'); }, recover: async () => {} });
  await assert.rejects(mod.prepareFullReleaseInstall(hooks(true).hooks), /busy/);
});

test('production release shutdown logs the backend or tunnel cause without consuming it', async () => {
  const { desktopReleaseEdits } = await import('../desktop-release-edits.mjs');
  const code = desktopReleaseEdits['apps/desktop/src/updates/DesktopUpdates.ts'].map(([, addition]) => addition).join('\n');
  const shutdown = code.match(/const rubatoReleaseShutdown = ([\s\S]+?)const rubatoReleaseRecover/)[1];
  assert.match(shutdown, /instance\.stop\([\s\S]*sshEnvironment\.closeAllTunnels[\s\S]*Effect\.tapCause\(\(cause\) =>\s*logUpdaterError/);
  assert.doesNotMatch(shutdown, /Effect\.catchCause/);
  assert.match(code, /prepare: \(\) => Effect\.runPromiseWith\(context\)\(rubatoReleaseShutdown\)/);
});

test('Windows publishes the canonical slot when possible, rolls back failed publication and tolerates a locked old folder', async (t) => {
  const { createRubatoBuilderConfig } = await builder();
  const config = createRubatoBuilderConfig({ target: 'win32-x64', stagedRubatoDir: scratch(t, 'rb-accept-staged-'), outputDir: scratch(t, 'rb-accept-out-'), env: {} });
  const section = readFileSync(path.join(path.dirname(config.nsis.include), 'nsis/installSection.nsh'), 'utf8');
  assert.match(section, /!insertmacro x64_app_files\s*IfErrors installFailed/);
  assert.match(section, /!ifmacrodef customFiles_x64\s*!insertmacro customFiles_x64\s*IfErrors installFailed\s*!endif/);
  const ordered = (...snippets) => {
    let offset = 0;
    for (const snippet of snippets) {
      const index = section.indexOf(snippet, offset);
      assert.notEqual(index, -1, `missing or misplaced NSIS step: ${snippet}`);
      offset = index + snippet.length;
    }
  };
  ordered('CreateFileW(', "?e'", 'Pop $1', '${If} $1 == 2', '${OrIf} $1 == 3', 'Goto previousExited',
    '${If} ${Silent}', '${If} $3 >= 240', 'Goto installFailed', '${ElseIf} $3 >= 8',
    'MB_RETRYCANCEL', '$(appCannotBeClosed)', 'IDRETRY waitPrevious IDCANCEL installCancelled');
  ordered('previousExited:', '${If} $INSTDIR != $canonicalSlot', 'Rename "$previousSlot" "$retiredSlot"', '${IfNot} ${Errors}', 'Rename "$INSTDIR" "$canonicalSlot"', '${If} ${Errors}',
    'Rename "$retiredSlot" "$previousSlot"', 'Goto installFailed', 'StrCpy $INSTDIR "$canonicalSlot"',
    'StrCpy $appExe', 'registryAddInstallInfo');
  ordered('${If} ${Silent}', '${AndIf} ${isUpdated}', 'SetPriorityClass(p -1, i 0x00004000)',
    'Nsis7z::Extract', 'registryAddInstallInfo', 'customInstall', '${AndIf} $previousSlot != $canonicalSlot',
    'ReadRegStr $4', '${If} $4 == $INSTDIR', 'Rename "$previousSlot" "$retiredSlot"', 'APP_INSTALLER_STORE_FILE',
    'HideWindow', '${If} ${Silent}', '${AndIf} ${isUpdated}', 'SetPriorityClass(p -1, i 0x00000020)', 'StartApp');
  ordered('StrCpy $launchLink "$appExe"', '${If} ${FileExists} "$newStartMenuLink"',
    'StrCpy $launchLink "$newStartMenuLink"', 'installFailed:', '${IfNot} ${Silent}',
    'MessageBox MB_OK|MB_ICONSTOP', 'installCancelled:', 'SetErrorLevel 2', 'Quit');
});

test('Windows cooperative shutdown matches only our worker entry point and executable', async () => {
  const { windowsWorkerPrompt } = await releaseUpdates();
  const exe = String.raw`C:\Program Files\Rubato\Rubato.exe`;
  const bundle = String.raw`C:\My User\Rubato\rt\123456abcdef`;
  const script = path.win32.join(bundle, 'engine/pi/rubato-features/media-tools/src/research/ego-browser-run.mjs');
  const prompt = String.raw`C:\User Name\task\prompt.md`;
  const node = path.win32.join(path.win32.dirname(exe), 'resources/engine/node.exe');
  const row = { ProcessId: 123, ExecutablePath: node, CommandLine: `"${node}" "${script}" --prompt-file "${prompt}" --tier main` };
  assert.equal(windowsWorkerPrompt(row, exe, bundle), prompt);
  assert.equal(windowsWorkerPrompt({ ...row, ExecutablePath: exe, CommandLine: row.CommandLine.replace(node, exe).replace('ego-browser', 'cua-worker') }, exe, bundle), prompt);
  assert.equal(windowsWorkerPrompt({ ...row, ExecutablePath: 'C:\\node.exe' }, exe, bundle), null);
  assert.equal(windowsWorkerPrompt({ ...row, CommandLine: `node.exe other.js ${row.CommandLine}` }, exe, bundle), null);
  assert.equal(windowsWorkerPrompt(row, exe, bundle + '-other'), null);
});


test('the Windows app ships its verifier inside app.asar and resolves updates before runtime startup', async t => {
  const { createRubatoBuilderConfig } = await builder();
  const stagedRubatoDir = scratch(t, 'rb-fixed-shell-');
  const config = createRubatoBuilderConfig({ target: 'win32-x64', stagedRubatoDir, env: {} });
  const fixed = config.files.find(entry => entry.to === 'rubato-fixed');
  assert.deepEqual(fixed.filter, ['fast-patch-manifest.mjs']);
  assert.equal(path.resolve(fixed.from), path.join(repo, 'harness/rubato-pi/src'));
  assert.ok(existsSync(path.join(fixed.from, fixed.filter[0])));
  assert.equal(config.extraResources.some(entry => entry.to === 'rubato-fixed'), false);
  const { integrationEdits, integrationOverlays } = await import('../apply.mjs');
  for (const name of ['RubatoFastPatch', 'RubatoFastPatchBootstrap']) {
    assert.ok(integrationOverlays.includes(`apps/desktop/src/updates/${name}.ts`));
  }
  const startup = integrationEdits['apps/desktop/src/app/DesktopApp.ts'];
  assert.ok(startup.some(([anchor, insertion]) => anchor.includes('logStartupInfo("app ready")') && insertion.includes('initializeRubatoPatch(')));
  const window = integrationEdits['apps/desktop/src/window/DesktopWindow.ts'];
  assert.ok(window.some(([, insertion]) => insertion.includes('attachPatchRenderer(window.webContents, applicationUrl)')));
});
