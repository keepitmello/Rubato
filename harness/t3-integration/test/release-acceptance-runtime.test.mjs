// Independent acceptance (intent rubato-desktop-releases rev 2, verifier): the packaged app runs its
// bundled engine from RUBATO_BUNDLE_DIR with no git checkout, no system Node and no launchd; window
// close keeps it; Quit drains and leaves no process behind; a live companion call blocks a restart;
// first launch retires the legacy LaunchAgents without touching user data.
//
// Everything runs in a temporary HOME with a fake launchctl/node on PATH. The live ~/.rubato*,
// /Applications/Rubato.app and the account's launchd are never reached.
//
// All engine tests use the same staged bundle. Copying workspace directories alone
// leaves Bun dependency symlinks pointing outside the temporary tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const integration = fileURLToPath(new URL('..', import.meta.url));
const repo = path.resolve(integration, '..', '..');
const ACCOUNT_HOME = realpathSync(userInfo().homedir);
const LIFECYCLE = path.join(integration, 'overlay/apps/desktop/src/rubato/RubatoEngineLifecycle.ts');
const TRAY = path.join(integration, 'overlay/apps/desktop/src/rubato/RubatoTray.ts');
const MIGRATION = path.join(integration, 'overlay/apps/desktop/src/rubato/RubatoLegacyMigration.ts');
const UNPACK = path.join(integration, 'overlay/apps/desktop/src/rubato/RubatoBundleUnpack.ts');
const ARCHIVER = path.join(repo, 'harness/rubato-pi/src/bundle-archive.mjs');
const LEGACY_LABELS = ['com.keepitmello.rubato.engine', 'com.keepitmello.rubato.gui-update'];
const posix = process.platform !== 'win32';
// The engine runs on the app's Electron in node mode. RUBATO_ACCEPT_ELECTRON names a real Electron
// binary to prove that; without it this Node stands in for it.
const ELECTRON = process.env.RUBATO_ACCEPT_ELECTRON || process.execPath;

// ---------------------------------------------------------------- isolation

/** A temporary HOME whose PATH has a recording launchctl and a `node` that must never run. */
function sandbox(t) {
  const home = realpathSync(mkdtempSync(path.join(posix ? '/tmp' : tmpdir(), 'rb-accept-rt-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.notEqual(home, ACCOUNT_HOME);
  const bin = path.join(home, 'fakebin');
  mkdirSync(bin, { recursive: true });
  const launchctlLog = path.join(home, 'launchctl.log');
  const nodeLog = path.join(home, 'system-node.log');
  writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh\necho "$@" >> '${launchctlLog}'\nexit 0\n`);
  writeFileSync(path.join(bin, 'node'), `#!/bin/sh\necho "$@" >> '${nodeLog}'\nexit 127\n`);
  chmodSync(path.join(bin, 'launchctl'), 0o755); chmodSync(path.join(bin, 'node'), 0o755);
  const env = { HOME: home, USERPROFILE: home, PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8' };
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return { home, bin, env, launchctl: path.join(bin, 'launchctl'), launchctlCalls: () => read(launchctlLog), systemNodeCalls: () => read(nodeLog) };
}

/**
 * Stands in for the running app's hold on its Electron profile. The engine only ever runs under
 * the app, so a child that starts the app binary without ELECTRON_RUN_AS_NODE loses Electron's
 * single-instance lock and quits at once. In a bare sandbox HOME nothing holds that lock: such a
 * child boots a whole second Rubato there, which starts a second engine on the same ~/.rubato-pi
 * and kills the first one ("Unable to update lock within the stale threshold"). A profile path
 * that is a file makes the lock fail the same way, before the app touches anything.
 * Known child of that kind until 0.1.7: the _ast_grep MCP server (command process.execPath), whose
 * env lost ELECTRON_RUN_AS_NODE to the MCP SDK default (now mcpSpawnEnv in pi-runtime mcp/service.mjs).
 */
function occupyAppProfile(box) {
  const appData = process.platform === 'darwin' ? path.join(box.home, 'Library', 'Application Support') : path.join(box.home, '.config');
  mkdirSync(appData, { recursive: true });
  writeFileSync(path.join(appData, 't3code-v2'), 'held by the running app (acceptance stand-in)\n');
}

// ---------------------------------------------------------------- the bundle

const STAGER = path.join(integration, 'packaging', 'stage-rubato-bundle.mjs');
function scratch(prefix) {
  const out = mkdtempSync(path.join(tmpdir(), prefix));
  process.on('exit', () => rmSync(out, { recursive: true, force: true }));
  return out;
}

/**
 * The bundle the release ships: RUBATO_ACCEPT_BUNDLE_DIR (already staged, engine included), else the
 * release staging step (packaging/stage-rubato-bundle.mjs) run here. Building the Pi engine takes
 * minutes, so unless RUBATO_ACCEPT_ENGINE_DIR names a built one, the stager gets a stand-in engine
 * shaped like installRubatoCandidate's output (rubato-install.json at its root).
 */
let shipped;
async function shippedBundle() {
  if (shipped) return shipped;
  if (process.env.RUBATO_ACCEPT_BUNDLE_DIR) return (shipped = { dir: realpathSync(process.env.RUBATO_ACCEPT_BUNDLE_DIR), engineStub: false });
  assert.ok(existsSync(STAGER), 'the release staging step (packaging/stage-rubato-bundle.mjs) has not landed');
  const { stageRubatoBundle } = await import(pathToFileURL(STAGER).href);
  const out = realpathSync(scratch('rb-accept-staged-'));
  const engineDir = process.env.RUBATO_ACCEPT_ENGINE_DIR;
  const stageTarget = process.platform === 'win32' ? 'win32-x64' : 'darwin-arm64';
  await stageRubatoBundle({ outputDir: out, target: stageTarget, version: '0.1.1', commit: 'acceptance', t3Commit: 'acceptance',
    ...(engineDir ? { engineDir } : { buildEngine: async ({ outputRoot }) => {
      mkdirSync(outputRoot, { recursive: true });
      writeFileSync(path.join(outputRoot, 'rubato-install.json'), JSON.stringify({ standIn: true }));
    } }) });
  return (shipped = { dir: out, engineStub: !engineDir });
}

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.name === 'node_modules') { visit(file, entry); continue; }
    visit(file, entry);
    if (entry.isDirectory()) walk(file, visit);
  }
}

/** Relative imports reachable from the entries that do not resolve to a file inside `root`. */
function importLeaks(root, entries) {
  const leaks = new Map();
  const seen = new Set();
  const stack = entries.map((entry) => path.join(root, entry));
  const pattern = /(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) { leaks.set(path.relative(root, file), 'missing'); continue; }
    if (!/\.(m?js|ts)$/.test(file) || file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier?.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), specifier);
      if (!target.startsWith(root + path.sep)) { leaks.set(path.relative(root, target), `outside the bundle, from ${path.relative(root, file)}`); continue; }
      if (!existsSync(target)) { leaks.set(path.relative(root, target), `missing, from ${path.relative(root, file)}`); continue; }
      stack.push(target);
    }
  }
  return Object.fromEntries(leaks);
}

// ---------------------------------------------------------------- processes

function processTable() {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  return out.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
}
function descendants(pid) {
  const table = processTable();
  const found = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of table) if (found.has(parent) && !found.has(child)) { found.add(child); grew = true; }
  }
  found.delete(pid);
  return [...found];
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Starts `cli.mjs` the way the packaged app does: Electron's own Node, from the bundle. */
function startPackagedEngine(t, box, dir, extraArgs = [], extraEnv = {}) {
  const cli = path.join(dir, 'harness/pi-server/src/cli.mjs');
  const child = spawn(ELECTRON, [cli, '--supervised', ...extraArgs], {
    cwd: box.home, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...box.env, ELECTRON_RUN_AS_NODE: '1', RUBATO_BUNDLE_DIR: dir, RUBATO_ENGINE_OWNER: 'app', ...extraEnv },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  const ready = (async () => {
    for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
      for (const line of output.split('\n')) {
        if (!line.startsWith('{')) continue;
        try { const value = JSON.parse(line); if (value.socketPath || value.descriptorPath) return value; } catch {}
      }
      if (child.exitCode !== null) break;
      await delay(100);
    }
    return null;
  })();
  return { child, ready, exited, output: () => output };
}

// ================================================================ contract

test('a Windows first launch unpacks before the connecting window opens, and boots the runtime before the server starts', async () => {
  const { integrationEdits } = await import(pathToFileURL(path.join(integration, 'apply.mjs')).href);
  const edits = integrationEdits['apps/desktop/src/app/DesktopApp.ts'] ?? [];
  // Edits apply in order, each [anchor, addition] inserting before its anchor (apply.mjs).
  const splashAt = edits.findIndex(([, to, mode]) => mode === 'replace' && to.includes('yield* desktopWindow.showConnectingSplash;'));
  const unpackAt = edits.findIndex(([, addition, mode]) => mode !== 'replace' && addition.includes('prepareRubatoBundleForApp()'));
  const bootAt = edits.findIndex(([, addition, mode]) => mode !== 'replace' && addition.includes('bootPackagedRubato('));
  assert.ok(splashAt >= 0 && unpackAt > splashAt, 'the unpack step is anchored on the connecting window apply.mjs puts in place');
  assert.ok(edits[splashAt][1].endsWith(edits[unpackAt][0]), 'the unpack step lands right before the connecting window');
  assert.match(edits[bootAt][0], /yield\* primaryBackend\.start;/, 'the boot lands right before the server starts');
  assert.doesNotMatch(edits[bootAt][1], /prepareRubatoBundleForApp/, 'the archive is prepared once, before the connecting window');
});

test('one runtime path resolver honours RUBATO_BUNDLE_DIR', () => {
  const found = spawnSync('grep', ['-rl', '--include=*.mjs', '--include=*.ts', 'RUBATO_BUNDLE_DIR', 'harness/rubato-pi/src', 'harness/pi-server/src',
    'harness/t3-integration/src', 'harness/t3-integration/overlay'], { cwd: repo, encoding: 'utf8' });
  const sources = found.stdout.trim().split('\n').filter((file) => file && !/\.test\./.test(file));
  assert.ok(sources.length > 0, 'no production module reads RUBATO_BUNDLE_DIR yet');
});

const SHIPPED_ENTRIES = ['harness/pi-server/src/cli.mjs', 'harness/t3-integration/src/bridge.mjs', 'harness/t3-integration/src/app/service.mjs',
  'harness/companion/settings.mjs', 'harness/rubato-pi/src/runtime-paths.mjs'];

test('packaged Rubato control has its live catalog, config writer and QR encoder without a checkout', { timeout: 300_000 }, async () => {
  const { dir } = await shippedBundle();
  const home = scratch('rb-control-');
  const env = { HOME: home, USERPROFILE: home, PATH: '', RUBATO_BUNDLE_DIR: dir };
  const cli = path.join(dir, 'harness/scripts/rubato-control.mjs');
  const invoke = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8' }));
  assert.ok(invoke('show').domains.phone.operations.pair);
  invoke('change', 'config', 'set', JSON.stringify({ path: ['language'], value: 'ko' }));
  assert.equal(invoke('show', 'config').values.language, 'ko');
  const qr = await import(pathToFileURL(path.join(dir, 'harness/scripts/control/connections-qr.mjs')));
  assert.equal(qr.loadQrEncoder()('test').toString('ascii', 1, 4), 'PNG');
});

test('the shipped library searches offline with only bundle read permission', { timeout: 300_000 }, async t => {
  const { dir } = await shippedBundle();
  const home = realpathSync(scratch('rb-library-empty-'));
  const info = JSON.parse(readFileSync(path.join(dir, 'bundle.json'), 'utf8'));
  const library = JSON.parse(readFileSync(path.join(dir, 'library.json'), 'utf8'));
  assert.equal(library.version, info.version);
  assert.equal(library.commit, info.commit);
  assert.ok(library.articles.every(article => !('cases' in article)));
  assert.equal(existsSync(path.join(dir, 'docs/library')), false);
  const probes = [
    ['꿈이 받아쓰기랑 상관없다던데 고친 단어는 어떻게 배워?', 'dictation-dream'],
    ['Does Dream learn a corrected word for dictation?', 'dictation-dream'],
    ['Why does Rubato keep the harness light?', 'lightweight-harness'],
    ['혼자 개발하는데 굳이 여러 명이 같이 해야 돼?', 'team-choice'],
    ['When would I use a team instead of a subagent?', 'team-choice'],
    ['이 결정은 기억이랑 의도 기록 중 어디에 남겨?', 'memory-habits'],
    ['폰에 깔았는데 컴퓨터랑 연결이 안 돼', 'phone-pairing'],
    ['How do I know whether Dream found nothing new or actually failed?', 'dream-failure'],
    ['어젯밤 드림이 실패했나?', 'dream-results'],
    ['What does the Guide model setting control now?', 'ask-rubato'],
    ['Can Rubato predict the stock market?', null],
  ];
  const entry = pathToFileURL(path.join(dir, 'harness/scripts/library.mjs')).href;
  // No child process, network, HOME, source checkout or writable files in the search process.
  const script = `
    const started = performance.now();
    const { searchLibrary } = await import(${JSON.stringify(entry)});
    const times = [], samples = [];
    for (const [question] of ${JSON.stringify(probes)}) {
      const result = searchLibrary(question);
      samples.push({ version: result.version, commit: result.commit, results: result.results });
      if (samples.length === 1) times.push(performance.now() - started);
      for (let i = 0; i < 10; i++) {
        const before = performance.now();
        searchLibrary(question);
        times.push(performance.now() - before);
      }
    }
    console.log(JSON.stringify({ samples, times }));`;
  const { samples, times } = JSON.parse(execFileSync(process.execPath,
    ['--permission', `--allow-fs-read=${dir}`, '--input-type=module', '-e', script],
    { encoding: 'utf8', cwd: home, env: { HOME: home, USERPROFILE: home, PATH: '' } }));
  const cold = times.shift();
  const p95 = times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)];
  t.diagnostic(`Search cold: ${cold.toFixed(2)} ms; warm p95: ${p95.toFixed(2)} ms (${times.length} queries)`);
  assert.ok(cold < 2000 && p95 < 100);
  for (const [i, { version, commit, results }] of samples.entries()) {
    const [question, id] = probes[i];
    assert.equal(version, info.version);
    assert.equal(commit, info.commit);
    assert.ok(results.length <= 3);
    if (!id) assert.deepEqual(results, []);
    else {
      const hit = results.find(article => article.id === id);
      assert.ok(hit, `${question}: ${results.map(row => row.id)}`);
      assert.ok(hit.sources.length);
      assert.equal(hit.text, library.articles.find(article => article.id === id).text);
      if (id === 'dictation-dream') assert.equal(results[0].id, id);
    }
  }
});

test('the shipped bundle is import-closed: every module the engine and bridge load ships with it', { timeout: 300_000 }, async t => {
  const { dir } = await shippedBundle();
  const info = JSON.parse(readFileSync(path.join(dir, 'bundle.json'), 'utf8'));
  for (const key of ['version', 'commit', 't3Commit', 'platform', 'arch', 'builtAt']) assert.ok(info[key], `bundle.json.${key}`);
  assert.deepEqual(importLeaks(dir, SHIPPED_ENTRIES), {}, 'relative imports that do not resolve inside the bundle');
  // Found by path, not by import.
  const byPath = ['packages/schedule-core/src/index.mjs', 'packages/rubato-config-core/package.json', 'harness/pi-runtime/pi-version.mjs',
    'harness/pi-runtime/features/child-runtime/stock-rpc-runtime.mjs', 'harness/t3-integration/write-gui-settings.mjs'];
  assert.deepEqual(byPath.filter((relative) => !existsSync(path.join(dir, relative))), [], 'modules found by path are missing');
  const stage = path.join(dir, 'engine/pi/rubato-pi-stage.json');
  if (info.platform !== 'win32' || !existsSync(stage) || JSON.parse(readFileSync(stage)).deployed?.schema !== 2) return;
  // These paths cross process/ASAR boundaries. Static closure alone cannot
  // tell whether a moved worker, native resolver or service facade still works.
  const workers = ['ipc/job_proc_lazy_main.js', 'ipc/inference_proc_lazy_main.js', 'inference/eot/runner.js']
    .map(file => `harness/companion/call-agent/node_modules/@livekit/agents/dist/${file}`);
  for (const file of [...workers, 'engine/pi/rubato-features/codemode/src/kernels/js/worker-entry.js',
    'engine/pi/rubato-features/codemode/src/kernels/js/inline-worker-entry.js']) assert.ok(existsSync(path.join(dir, file)), file);
  const imports = ['harness/t3-integration/src/bridge.mjs', 'harness/t3-integration/src/voice/runtime.mjs',
    'harness/t3-integration/src/companion/apps.mjs', 'harness/scheduler/src/launchd.mjs',
    'harness/pi-server/src/hosted-runtime.mjs', 'harness/msearch/msearch.mjs', 'packages/model-core/src/index.ts',
    'packages/rubato-config-core/src/index.ts', 'harness/pi-runtime/features/media-tools/src/research/cua-health.mjs',
    'harness/pi-runtime/features/media-tools/src/research/desktop-process.mjs', 'harness/t3-integration/agy-native-tools.mjs',
    'engine/pi/rubato-features/media-tools/src/webfetch/content.js', 'engine/pi/rubato-features/remote-surface/protocol.mjs'];
  if (process.platform === 'win32') imports.push(...workers, 'harness/companion/call-agent/agent.mjs');
  const urls = imports.map(file => pathToFileURL(path.join(dir, file)).href);
  const appsUrl = pathToFileURL(path.join(dir, 'harness/t3-integration/src/companion/apps.mjs')).href;
  const box = sandbox(t);
  execFileSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', '--input-type=module', '-e',
    `for (const url of ${JSON.stringify(urls)}) await import(url);
    const { serveApp } = await import(${JSON.stringify(appsUrl)});
    const sdk = await serveApp(new Request('http://localhost/rubato/companion-apps/_sdk.js'));
    const kit = await serveApp(new Request('http://localhost/rubato/companion-apps/_kit.css'));
    const sdkText = await sdk.text();
    const kitText = await kit.text();
    if (sdk.status !== 200 || !sdkText.includes('window.RubatoApp') || sdkText.includes('__rbRequire')) throw new Error('Invalid packaged app-sdk.js');
    if (kit.status !== 200 || kitText.trim().length === 0) throw new Error('Invalid packaged app-kit.css');`],
    { cwd: box.home, env: { ...box.env, RUBATO_BUNDLE_DIR: dir }, timeout: 30_000 });
});

test('the shipped bundle puts the engine where the runtime resolver looks for it', { timeout: 300_000 }, async () => {
  const { dir } = await shippedBundle();
  const { resolveRuntimePaths } = await import(pathToFileURL(path.join(repo, 'harness/rubato-pi/src/runtime-paths.mjs')).href);
  const paths = resolveRuntimePaths({ env: { HOME: '/tmp/nobody', RUBATO_BUNDLE_DIR: dir } });
  assert.equal(paths.mode, 'packaged');
  assert.ok(existsSync(path.join(paths.engine.piRoot, 'rubato-install.json')), `the Pi candidate is at ${path.relative(dir, paths.engine.piRoot)}/ (rubato-install.json): ${readdirSync(path.join(dir, 'engine')).join(', ')}`);
  assert.ok(existsSync(paths.engine.pluginDir) && readdirSync(paths.engine.pluginDir).length > 0, `the runtime plugin ships at ${path.relative(dir, paths.engine.pluginDir)}/`);
  for (const key of ['piServerCli', 'bridgeModule']) assert.ok(existsSync(paths[key]), `${key} ships: ${paths[key]}`);
});

test('the shipped bundle carries no .git, no links out and no build-machine paths', { timeout: 300_000 }, async () => {
  const { dir } = await shippedBundle();
  const problems = [];
  walk(dir, (file, entry) => {
    if (entry.name === '.git') problems.push(`git metadata: ${path.relative(dir, file)}`);
    if (lstatSync(file).isSymbolicLink()) {
      const target = path.resolve(path.dirname(file), readlinkSync(file));
      if (!target.startsWith(dir + path.sep)) problems.push(`link out of the bundle: ${path.relative(dir, file)} -> ${target}`);
    }
    if (entry.isFile() && /\.(m?js|json|sh|ts)$/.test(entry.name) && !file.includes(`${path.sep}node_modules${path.sep}`)) {
      const text = readFileSync(file, 'utf8');
      if (text.includes(repo)) problems.push(`build checkout path baked in: ${path.relative(dir, file)}`);
      if (text.includes(path.join(ACCOUNT_HOME, '.rubato'))) problems.push(`account ~/.rubato path baked in: ${path.relative(dir, file)}`);
    }
  });
  assert.deepEqual(problems, []);
});

test('the engine boots from the shipped bundle alone', { skip: !posix && 'POSIX', timeout: 300_000 }, async (t) => {
  const { dir, engineStub } = await shippedBundle();
  const box = sandbox(t);
  // What the desktop app does before it starts its engine (RubatoEngineLifecycle.ts): sync the
  // bundled prompts/skills into HOME and pass the packaged env, so the Pi engine is the bundle's
  // engine/pi and not the sandbox HOME's.
  const { resolveRuntimePaths, packagedRuntimeEnv, syncBundledAssets } = await import(pathToFileURL(path.join(dir, 'harness/rubato-pi/src/runtime-paths.mjs')).href);
  const appPaths = resolveRuntimePaths({ env: { ...box.env, RUBATO_BUNDLE_DIR: dir } });
  await syncBundledAssets(appPaths);
  const appEnv = packagedRuntimeEnv(appPaths);
  occupyAppProfile(box);
  const engine = startPackagedEngine(t, box, dir, [], appEnv);
  const descriptor = await engine.ready;
  assert.ok(descriptor, `engine did not come up from the shipped bundle${engineStub ? ' (stand-in Pi engine; set RUBATO_ACCEPT_ENGINE_DIR for a built one)' : ''}\n${engine.output().slice(-3000)}`);
  if (!engineStub) {
    // pi-server can come up while the Pi engine it loads per folder cannot: v0.1.5/0.1.6 shipped
    // yaml without dist/doc, the descriptor still appeared, and every model list failed with
    // "Cannot find module '../doc/directives.js'". The catalogue is the first call that loads it.
    const { SessionClient } = await import(pathToFileURL(path.join(dir, 'harness/pi-server/src/client.mjs')).href);
    const client = await new SessionClient({ socketPath: descriptor.socketPath, serverId: descriptor.serverId, timeoutMs: 120_000 }).connect();
    try {
      const catalogue = await client.catalogue(box.home).catch((error) => assert.fail(`catalogue failed from the shipped bundle: ${error.message}\n${engine.output().slice(-3000)}`));
      assert.ok(Array.isArray(catalogue?.models), `catalogue has a model list: ${JSON.stringify(catalogue).slice(0, 500)}`);
    } finally { await client.close(); }
  }
  engine.child.kill('SIGTERM');
  assert.equal((await engine.exited).code, 0);
});

// ================================================================ packaged engine

test('the bundled engine starts from RUBATO_BUNDLE_DIR with Electron node mode, no system Node and no launchd, and a stop leaves nothing behind',
  { skip: !posix && 'process-tree check is POSIX here; Windows runs it in CI', timeout: 180_000 }, async (t) => {
    const box = sandbox(t);
    const { dir } = await shippedBundle();
    const engine = startPackagedEngine(t, box, dir);
    const descriptor = await engine.ready;
    assert.ok(descriptor, `engine (${dir}) did not come up\n${engine.output().slice(-4000)}`);
    const described = JSON.stringify(descriptor);
    assert.ok(described.includes(box.home), `profile lives in the sandbox HOME: ${described}`);
    assert.ok(!described.includes(path.join(ACCOUNT_HOME, '.rubato')), 'never the account\'s ~/.rubato*');
    assert.equal(box.systemNodeCalls(), '', 'nothing ran `node` from PATH');
    assert.equal(box.launchctlCalls(), '', 'nothing called launchctl');
    assert.ok(!existsSync(path.join(box.home, 'Library', 'LaunchAgents')) ||
      readdirSync(path.join(box.home, 'Library', 'LaunchAgents')).every((name) => !name.startsWith('com.keepitmello.rubato')), 'no LaunchAgent written');
    await delay(2000); // let resident services spawn what they spawn
    const tree = descendants(engine.child.pid);
    engine.child.kill('SIGTERM');
    const result = await Promise.race([engine.exited, delay(60_000).then(() => 'still running')]);
    assert.notEqual(result, 'still running', `SIGTERM did not end the engine\n${engine.output().slice(-3000)}`);
    assert.equal(result.code, 0, engine.output().slice(-3000));
    await delay(1500);
    assert.deepEqual(tree.filter(alive), [], 'no orphaned child processes');
    const server = path.join(box.home, '.rubato-pi', 'agent', 'server');
    assert.equal(existsSync(path.join(server, 'owner.lock')), false, 'profile lock released');
    assert.equal(existsSync(path.join(server, 'pi.sock')), false, 'socket removed');
  });

// ================================================================ app-owned lifecycle (Electron main, run in Node with fakes)
// RubatoEngineLifecycle.ts takes its Electron-side services as deps (createEngineLifecycle), so its
// supervision, stop and call guard run here against real processes.

async function load(file, names) {
  assert.ok(existsSync(file), `${path.relative(repo, file)} has not landed`);
  let module;
  try { module = await import(pathToFileURL(file).href); }
  catch (error) { assert.fail(`${path.basename(file)} must load without a running Electron (inject electron services): ${error.message}`); }
  for (const name of names) assert.equal(typeof module[name], 'function', `${path.basename(file)} exports ${name}()`);
  return module;
}

async function callControl(t, live) {
  const server = createServer((request, response) => {
    if (request.url === '/live') response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(live()));
    else response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

/** createEngineLifecycle deps as the app makes them, with this sandbox's env and optional overrides. */
function lifecycleDeps(mod, env, overrides = {}) {
  const lines = [];
  return { lines, deps: {
    env, platform: process.platform, execPath: ELECTRON, resourcesPath: undefined, spawn,
    loadResolver: async (bundleDir) => import(pathToFileURL(path.join(bundleDir, 'harness', 'rubato-pi', 'src', 'runtime-paths.mjs')).href),
    fetch: globalThis.fetch, killTree: mod.killProcessTree, log: (line) => lines.push(line),
    backoff: { initialMs: 1_000, maxMs: 30_000, maxFailures: 6, stableMs: 60_000 },
    stopTimeoutMs: 190_000, callCheckTimeoutMs: 1_500, ...overrides } };
}

test('a live or ringing companion call blocks an automatic restart; no call, or no call service, allows it', async (t) => {
  const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'startBundledEngine', 'stopBundledEngine', 'canRestartNow', 'killProcessTree']);
  let calls = [{ id: 'call-1', companion: 'roo', status: 'active' }];
  const base = await callControl(t, () => calls);
  const box = sandbox(t);
  const ask = (control) => mod.createEngineLifecycle(lifecycleDeps(mod, { ...box.env, RUBATO_CALL_CONTROL: control }).deps).canRestartNow();
  assert.equal(await ask(base), false, 'restart refused during an active call');
  calls = [{ id: 'call-2', companion: 'roo', status: 'ringing' }];
  assert.equal(await ask(base), false, 'restart refused while a call rings');
  calls = [];
  assert.equal(await ask(base), true, 'restart allowed with no call');
  assert.equal(await ask('http://127.0.0.1:9'), true, 'no call service means no call');
});

test('Quit stops the app-owned bundled engine through a drain, without killing it, and leaves no process behind',
  { skip: !posix && 'POSIX process tree', timeout: 240_000 }, async (t) => {
    const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'killProcessTree']);
    const box = sandbox(t);
    const { dir } = await shippedBundle();
    const { deps, lines } = lifecycleDeps(mod, { ...box.env, RUBATO_BUNDLE_DIR: dir }, { stopTimeoutMs: 30_000 });
    const lifecycle = mod.createEngineLifecycle(deps);
    t.after(() => lifecycle.stop({ force: true }).catch(() => {}));
    const started = await lifecycle.start();
    assert.equal(started.status, 'running', `packaged mode from RUBATO_BUNDLE_DIR: ${JSON.stringify(started)}\n${lines.join('\n')}`);
    const pid = started.pid;
    const server = path.join(box.home, '.rubato-pi', 'agent', 'server');
    const log = () => { try { return readFileSync(path.join(box.home, '.rubato-pi', 'agent', 'logs', 'pi-server.log'), 'utf8').slice(-4000); } catch { return lines.join('\n'); } };
    for (const deadline = Date.now() + 90_000; Date.now() < deadline && !existsSync(path.join(server, 'pi.sock')) && alive(pid);) await delay(200);
    assert.ok(existsSync(path.join(server, 'pi.sock')), `the engine serves its profile in the sandbox HOME\n${log()}`);
    assert.equal(lifecycle.state().status, 'running');
    await delay(2000);
    const tree = [pid, ...descendants(pid)];
    const result = await lifecycle.stop({ drain: true });
    assert.deepEqual(result, { stopped: true, killed: false }, `a drained stop ends the engine on its own\n${log()}`);
    await delay(1500);
    assert.deepEqual(tree.filter(alive), [], 'engine and its children are gone after Quit');
    assert.equal(existsSync(path.join(server, 'owner.lock')), false, 'profile lock released');
    assert.equal(box.systemNodeCalls(), '', 'nothing ran node from PATH');
    assert.equal(box.launchctlCalls(), '', 'nothing called launchctl');
  });

/** Every file, folder and link under `root` with what it holds: a file's SHA-256 and mode, a link's target. */
function treeOf(root, skip = new Set()) {
  const out = {};
  walk(root, (file, entry) => {
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (skip.has(relative)) return;
    const info = lstatSync(file);
    if (info.isSymbolicLink()) out[relative] = `link -> ${readlinkSync(file)}`;
    else if (info.isDirectory()) out[relative] = 'dir';
    else out[relative] = `${createHash('sha256').update(readFileSync(file)).digest('hex')} ${(info.mode & 0o111) ? 'x' : '-'}`;
  });
  return out;
}

test('a Windows build\'s runtime archive (packaging\'s packBundleArchive) unpacks on first launch and the app boots its engine from it',
  { skip: !posix && 'POSIX process tree; the unpack itself runs in the desktop unit tests on Windows CI', timeout: 300_000 }, async (t) => {
    const { dir } = await shippedBundle();
    const box = sandbox(t);
    const { packBundleArchive } = await import(pathToFileURL(ARCHIVER).href);
    const resources = path.join(box.home, 'Programs', 'Rubato', 'resources');
    const packed = await packBundleArchive(dir, { archivePath: path.join(resources, 'rubato-bundle.tar.zst'),
      manifestPath: path.join(resources, 'rubato-bundle.json') });
    const unpack = await load(UNPACK, ['prepareArchivedBundle', 'planArchivedBundle']);
    const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'bootPackagedRubato', 'killProcessTree']);
    const env = { ...box.env, LOCALAPPDATA: path.join(box.home, 'AppData', 'Local') };
    const phases = new Set();
    let done = 0;
    const ui = { progress: (progress) => phases.add(progress.phase), fail: async (error) => assert.fail(`unpack failed: ${error.message}`), done: () => { done += 1; } };
    const { deps, lines } = lifecycleDeps(mod, env, { resourcesPath: resources, stopTimeoutMs: 30_000 });
    const lifecycle = mod.createEngineLifecycle(deps);
    t.after(() => lifecycle.stop({ force: true }).catch(() => {}));
    // The app's order (bundled-runtime-edits.mjs): the archive step, then the boot.
    const unpackStarted = Date.now();
    const prepared = await unpack.prepareArchivedBundle({ env, resourcesPath: resources, createUi: () => ui });
    const unpackMs = Date.now() - unpackStarted;
    assert.equal(prepared.status, 'ready');
    const boot = await mod.bootPackagedRubato({
      serverSettingsPath: path.join(box.home, 't3', 'userdata', 'settings.json'), lifecycle, env, runNode: async () => 0,
    });
    const target = path.join(env.LOCALAPPDATA, 'Rubato', 'rt', packed.sha256.slice(0, 12));
    assert.equal(boot.mode, 'packaged');
    assert.equal(env.RUBATO_BUNDLE_DIR, target, 'the app hands the unpacked runtime on as RUBATO_BUNDLE_DIR');
    assert.ok(phases.has('extracting') && done === 1, `the window followed the unpack: ${[...phases]} done=${done}`);
    assert.ok(existsSync(path.join(target, unpack.FILE_INDEX)), 'the archive includes its runtime file index');
    assert.deepEqual(treeOf(target, new Set([unpack.READY_MARKER, unpack.FILE_INDEX])), treeOf(dir),
      'the unpacked runtime payload is the staged bundle, byte for byte');
    console.log(`# unpacked ${packed.fileCount} entries (${(packed.archiveBytes / 1e6).toFixed(1)} MB archive) in ${unpackMs} ms`);

    // Every later reader finds it the same way, also without RUBATO_BUNDLE_DIR (runtime-paths.mjs inside it).
    const { resolveRuntimePaths } = await import(pathToFileURL(path.join(target, 'harness/rubato-pi/src/runtime-paths.mjs')).href);
    const { RUBATO_BUNDLE_DIR: _pinned, ...unpinned } = env;
    assert.equal(resolveRuntimePaths({ env: unpinned, resourcesPath: resources }).bundleDir, target);
    assert.equal(resolveRuntimePaths({ env, resourcesPath: resources }).mode, 'packaged');
    assert.equal(unpack.planArchivedBundle({ env: unpinned, resourcesPath: resources }).kind, 'ready', 'the next launch takes the fast path');

    // And the engine the app starts runs from there.
    const started = await boot.engineStarted;
    assert.equal(started?.status, 'running', `${JSON.stringify(started)}\n${lines.join('\n')}`);
    const server = path.join(box.home, '.rubato-pi', 'agent', 'server');
    const log = () => { try { return readFileSync(path.join(box.home, '.rubato-pi', 'agent', 'logs', 'pi-server.log'), 'utf8').slice(-4000); } catch { return lines.join('\n'); } };
    for (const deadline = Date.now() + 90_000; Date.now() < deadline && !existsSync(path.join(server, 'pi.sock')) && alive(started.pid);) await delay(200);
    assert.ok(existsSync(path.join(server, 'pi.sock')), `the engine from the unpacked runtime serves its profile\n${log()}`);
    assert.ok(lines.some((line) => line.includes(path.join(target, 'harness', 'pi-server', 'src', 'cli.mjs'))), lines.join('\n'));
    assert.deepEqual(await lifecycle.stop({ drain: true }), { stopped: true, killed: false }, log());
    assert.equal(box.systemNodeCalls(), '', 'nothing ran node from PATH');
  });

/** A stand-in engine: starts a grandchild, records each start, crashes or ignores a stop when asked to. */
function stubEngine(box, { crash = false, stubborn = false } = {}) {
  const dir = path.join(box.home, 'stub');
  mkdirSync(dir, { recursive: true });
  const starts = path.join(dir, 'starts.log');
  const cli = path.join(dir, 'cli.mjs');
  writeFileSync(cli, [
    "import { appendFileSync } from 'node:fs'; import { spawn } from 'node:child_process';",
    `appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');`,
    crash ? 'process.exit(3);' : '',
    "const grandchild = spawn('/bin/sleep', ['120'], { stdio: 'ignore' });",
    stubborn ? "process.on('SIGTERM', () => {}); process.on('message', () => {});"
      : "const end = () => { grandchild.kill(); process.exit(0); }; process.on('SIGTERM', end); process.on('message', end);",
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  const paths = { mode: 'packaged', bundleDir: dir, manifest: { version: '0.1.1', commit: 'stub' }, stateDir: path.join(box.home, '.rubato-pi'),
    agentDir: path.join(box.home, '.rubato-pi', 'agent'),
    harnessDir: dir, piServerCli: cli, bridgeModule: path.join(dir, 'bridge.mjs') };
  const resolver = { resolveRuntimePaths: () => paths, packagedRuntimeEnv: () => ({}), syncBundledAssets: async () => {} };
  const count = () => (existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n').filter(Boolean).length : 0);
  return { dir, resolver, count };
}

test('an engine that keeps crashing is restarted with backoff, then left stopped', { timeout: 60_000 }, async (t) => {
  const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'killProcessTree']);
  const box = sandbox(t);
  const stub = stubEngine(box, { crash: true });
  const { deps } = lifecycleDeps(mod, { ...box.env, RUBATO_BUNDLE_DIR: stub.dir }, {
    loadResolver: async () => stub.resolver, backoff: { initialMs: 50, maxMs: 400, maxFailures: 3, stableMs: 60_000 } });
  const lifecycle = mod.createEngineLifecycle(deps);
  t.after(() => lifecycle.stop({ force: true }).catch(() => {}));
  await lifecycle.start();
  for (const deadline = Date.now() + 20_000; Date.now() < deadline && lifecycle.state().status !== 'failed';) await delay(50);
  assert.equal(lifecycle.state().status, 'failed');
  assert.equal(stub.count(), 4, 'first start plus maxFailures restarts, no more');
  await delay(1500);
  assert.equal(stub.count(), 4, 'no restart after giving up');
});

test('a stop the engine ignores ends in a kill of its whole process group within the limit',
  { skip: !posix && 'POSIX process group', timeout: 60_000 }, async (t) => {
    const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'killProcessTree']);
    const box = sandbox(t);
    const stub = stubEngine(box, { stubborn: true });
    const { deps } = lifecycleDeps(mod, { ...box.env, RUBATO_BUNDLE_DIR: stub.dir }, { loadResolver: async () => stub.resolver, stopTimeoutMs: 1_500 });
    const lifecycle = mod.createEngineLifecycle(deps);
    t.after(() => lifecycle.stop({ force: true }).catch(() => {}));
    const { pid } = await lifecycle.start();
    for (const deadline = Date.now() + 10_000; Date.now() < deadline && descendants(pid).length === 0;) await delay(50);
    const tree = [pid, ...descendants(pid)];
    assert.ok(tree.length >= 2, 'the stand-in engine started its child');
    const t0 = Date.now();
    const result = await lifecycle.stop({ drain: true });
    assert.equal(result.killed, true);
    assert.ok(Date.now() - t0 < 10_000, `stop took ${Date.now() - t0} ms`);
    await delay(500);
    assert.deepEqual(tree.filter(alive), [], 'no orphan: the grandchild went with the group');
    assert.equal(stub.count(), 1, 'a stopped engine is not restarted');
  });

test('a cooperative engine stops on the drain request with its child, and is not restarted', { skip: !posix && 'POSIX', timeout: 60_000 }, async (t) => {
  const mod = await load(LIFECYCLE, ['createEngineLifecycle', 'killProcessTree']);
  const box = sandbox(t);
  const stub = stubEngine(box);
  const { deps } = lifecycleDeps(mod, { ...box.env, RUBATO_BUNDLE_DIR: stub.dir }, { loadResolver: async () => stub.resolver, stopTimeoutMs: 5_000 });
  const lifecycle = mod.createEngineLifecycle(deps);
  t.after(() => lifecycle.stop({ force: true }).catch(() => {}));
  const { pid } = await lifecycle.start();
  for (const deadline = Date.now() + 10_000; Date.now() < deadline && descendants(pid).length === 0;) await delay(50);
  const tree = [pid, ...descendants(pid)];
  assert.deepEqual(await lifecycle.stop({ drain: true }), { stopped: true, killed: false });
  await delay(500);
  assert.deepEqual(tree.filter(alive), []);
  assert.equal(lifecycle.state().status, 'stopped');
  assert.equal(stub.count(), 1);
});

// ---------------------------------------------------------------- tray / menu bar residency

const closeEvent = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
const menuItems = (menu) => (menu?.items ?? []).filter((item) => item && item.type !== 'separator');

function fakeElectron() {
  const trays = [];
  const image = () => ({ isEmpty: () => false, resize() { return this; }, setTemplateImage() {} });
  class Tray extends EventEmitter {
    constructor() { super(); this.menu = null; this.destroyed = false; trays.push(this); }
    setContextMenu(menu) { this.menu = menu; } setToolTip() {} popUpContextMenu() {} destroy() { this.destroyed = true; }
  }
  const app = new EventEmitter();
  app.quitCalls = 0;
  // Electron emits before-quit when quit() starts.
  app.quit = () => { app.quitCalls += 1; app.emit('before-quit', closeEvent()); };
  app.focus = () => {};
  app.dock = { show() {} };
  const autoUpdater = new EventEmitter();
  return { trays, electron: { app, Tray, Menu: { buildFromTemplate: (items) => ({ items }) }, nativeImage: { createFromPath: image }, autoUpdater } };
}

function fakeWindow() {
  const window = new EventEmitter();
  window.hidden = 0; window.shown = 0;
  window.hide = () => { window.hidden += 1; };
  window.show = () => { window.shown += 1; };
  window.focus = () => {}; window.restore = () => {};
  window.isDestroyed = () => false; window.isMinimized = () => false;
  return window;
}

async function resident(t, platform = 'darwin') {
  const mod = await load(TRAY, ['attachRubatoResidency', 'resetRubatoTrayForTest']);
  mod.resetRubatoTrayForTest();
  t.after(() => mod.resetRubatoTrayForTest());
  const { trays, electron } = fakeElectron();
  const window = fakeWindow();
  let checks = 0;
  mod.attachRubatoResidency(window, electron, { platform, iconPath: '/nonexistent/trayTemplate.png', checkForUpdates: () => { checks += 1; } });
  return { mod, trays, electron, window, checks: () => checks };
}

test('closing the window hides it to the menu bar and keeps the app; the menu opens, checks for updates and quits', async (t) => {
  const r = await resident(t);
  assert.equal(r.trays.length, 1, 'one menu bar icon');
  const items = menuItems(r.trays[0].menu);
  const item = (pattern) => items.find((entry) => pattern.test(String(entry.label ?? '')));
  for (const want of [/open|열기/i, /update|업데이트/i, /quit|종료/i]) assert.ok(item(want), `menu has ${want}: ${items.map((i) => i.label)}`);
  const close = closeEvent();
  r.window.emit('close', close);
  assert.equal(close.defaultPrevented, true, 'closing the window does not close the app');
  assert.equal(r.window.hidden, 1);
  assert.equal(r.electron.app.quitCalls, 0, 'the app (and its engine) keeps running');
  item(/open|열기/i).click();
  assert.ok(r.window.shown >= 1, 'Open brings the window back');
  item(/update|업데이트/i).click();
  assert.equal(r.checks(), 1, 'Check for Updates runs the updater check');
  item(/quit|종료/i).click();
  assert.equal(r.electron.app.quitCalls, 1, 'Quit quits');
  const after = closeEvent();
  r.window.emit('close', after);
  assert.equal(after.defaultPrevented, false, 'once quitting, the window closes for real');
});

test('Cmd-Q and an update install also let the window close', async (t) => {
  const cmdQ = await resident(t);
  cmdQ.electron.app.emit('before-quit', closeEvent());
  const close = closeEvent();
  cmdQ.window.emit('close', close);
  assert.equal(close.defaultPrevented, false, 'Cmd-Q closes the window');
  const update = await resident(t);
  update.electron.autoUpdater.emit('before-quit-for-update');
  const closing = closeEvent();
  update.window.emit('close', closing);
  assert.equal(closing.defaultPrevented, false, 'an update install closes the window');
});

test('a Windows tray icon opens the window on click, and a second window adds no second icon', async (t) => {
  const r = await resident(t, 'win32');
  r.window.emit('close', closeEvent());
  r.trays[0].emit('click');
  assert.ok(r.window.shown >= 1);
  r.mod.attachRubatoResidency(fakeWindow(), r.electron, { platform: 'win32', iconPath: '/x.ico', checkForUpdates: () => {} });
  assert.equal(r.trays.length, 1);
});

// ---------------------------------------------------------------- legacy launchd migration

const PLIST = (label) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>${label}</string></dict></plist>\n`;

/** A checkout-era install in the sandbox: both legacy jobs loaded (per the fake launchctl), user data around them. */
function legacyInstall(box) {
  const agents = path.join(box.home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const loaded = path.join(box.home, 'loaded');
  mkdirSync(loaded, { recursive: true });
  for (const label of LEGACY_LABELS) { writeFileSync(path.join(agents, `${label}.plist`), PLIST(label)); writeFileSync(path.join(loaded, label), ''); }
  writeFileSync(path.join(agents, 'com.example.unrelated.plist'), PLIST('com.example.unrelated'));
  writeFileSync(path.join(loaded, 'com.example.unrelated'), '');
  // print succeeds for a loaded job; bootout unloads it.
  writeFileSync(box.launchctl, [
    '#!/bin/sh',
    `echo "$@" >> '${path.join(box.home, 'launchctl.log')}'`,
    'label="${2##*/}"',
    `case "$1" in print) [ -e '${loaded}/'"$label" ] ;; bootout) rm -f '${loaded}/'"$label" ;; *) exit 0 ;; esac`,
  ].join('\n') + '\n');
  const data = {
    '.rubato-pi/agent/auth.json': '{"anthropic":{"type":"oauth"}}',
    '.rubato-pi/agent/sessions/project/2026-12-01_s1.jsonl': '{"type":"message"}\n',
    '.rubato-pi/agent/settings.json': '{"theme":"dark"}',
    '.rubato/t3-home/userdata/state.sqlite': 'SQLITE-BYTES',
    '.rubato/t3-home/userdata/settings.json': '{"providerInstances":{}}',
    '.rubato/rubato.jsonc': '{ "memory": { "agent": "rubato" } }',
    '.rubato/memory/agents/rubato/repo/decisions/x.md': '# x\n',
    '.rubato/signing/android/keystore.properties': 'storeFile=rubato-release.jks\n',
  };
  for (const [relative, text] of Object.entries(data)) {
    mkdirSync(path.dirname(path.join(box.home, relative)), { recursive: true });
    writeFileSync(path.join(box.home, relative), text);
  }
  return { agents, loaded };
}

function digestTree(root, subdirs) {
  const hash = createHash('sha256');
  for (const sub of subdirs) {
    const base = path.join(root, sub);
    if (!existsSync(base)) continue;
    const files = [];
    walk(base, (file, entry) => { if (entry.isFile()) files.push(file); });
    for (const file of files.sort()) hash.update(path.relative(root, file)).update(readFileSync(file));
  }
  return hash.digest('hex');
}

function migrationDeps(mod, box, overrides = {}) {
  return { platform: 'darwin', home: box.home, accountHome: box.home, uid: 501,
    launchctl: mod.runLaunchctl({ RUBATO_LAUNCHCTL_BIN: box.launchctl }),
    exists: existsSync, remove: (file) => rmSync(file, { force: true }),
    writeReceipt: (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); },
    log: () => {}, ...overrides };
}

test('first packaged launch retires the legacy engine and updater jobs and keeps every byte of user data', async (t) => {
  const mod = await load(MIGRATION, ['migrateLegacyLaunchAgents', 'runLaunchctl']);
  const box = sandbox(t);
  const { agents, loaded } = legacyInstall(box);
  const userData = ['.rubato-pi/agent', '.rubato'];
  const before = digestTree(box.home, userData);
  const result = await mod.migrateLegacyLaunchAgents(migrationDeps(mod, box));
  assert.deepEqual([...result.removed].sort(), [...LEGACY_LABELS].sort());
  assert.deepEqual(result.failed, []);
  for (const label of LEGACY_LABELS) {
    assert.equal(existsSync(path.join(agents, `${label}.plist`)), false, `${label}.plist removed`);
    assert.equal(existsSync(path.join(loaded, label)), false, `${label} booted out of launchd`);
    assert.ok(box.launchctlCalls().includes(`bootout gui/501/${label}`));
  }
  assert.ok(existsSync(path.join(agents, 'com.example.unrelated.plist')), 'other LaunchAgents untouched');
  assert.ok(existsSync(path.join(loaded, 'com.example.unrelated')));
  assert.doesNotMatch(box.launchctlCalls(), /com\.example\.unrelated/);
  assert.equal(digestTree(box.home, userData), before, 'conversations, settings, auth, memory and signing keys unchanged');
  const again = await mod.migrateLegacyLaunchAgents(migrationDeps(mod, box));
  assert.deepEqual(again.removed, [], 'a second launch finds nothing to do');
  assert.equal(digestTree(box.home, userData), before);
});

test('a loaded legacy job whose plist is already gone is still booted out', async (t) => {
  const mod = await load(MIGRATION, ['migrateLegacyLaunchAgents', 'runLaunchctl']);
  const box = sandbox(t);
  const { agents, loaded } = legacyInstall(box);
  rmSync(path.join(agents, 'com.keepitmello.rubato.engine.plist'));
  await mod.migrateLegacyLaunchAgents(migrationDeps(mod, box));
  assert.equal(existsSync(path.join(loaded, 'com.keepitmello.rubato.engine')), false);
});

test('the legacy migration never reaches launchd off macOS or from a HOME that is not the account\'s', async (t) => {
  const mod = await load(MIGRATION, ['migrateLegacyLaunchAgents', 'migrateLegacyLaunchAgentsForApp', 'runLaunchctl']);
  const box = sandbox(t);
  const { agents } = legacyInstall(box);
  const windows = await mod.migrateLegacyLaunchAgents(migrationDeps(mod, box, { platform: 'win32' }));
  assert.equal(windows.skipped, 'platform');
  // The app's own entry, run from this sandbox HOME: the account's launchd must be out of reach.
  const app = await mod.migrateLegacyLaunchAgentsForApp({ ...box.env, RUBATO_LAUNCHCTL_BIN: box.launchctl });
  assert.equal(app.skipped, process.platform === 'darwin' ? 'not-account-home' : 'platform');
  for (const label of LEGACY_LABELS) assert.ok(existsSync(path.join(agents, `${label}.plist`)));
  assert.equal(box.launchctlCalls(), '');
});

// ================================================================ developer source mode

test('developer source mode (no bundle) still resolves the checkout and its engine CLI', () => {
  const result = spawnSync(process.execPath, [path.join(repo, 'harness/pi-server/src/cli.mjs'), '--help'],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpdir() }, timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage/);
});

test('Windows v2: a changed app can stage without vendor archives; both validators reject a redirected mount', async t => {
  const { packWindowsBundleV2 } = await import(pathToFileURL(ARCHIVER).href);
  const { validateCandidateStage } = await import('../../pi-runtime/features/rubato-components/validate-stage.mjs');
  const { prestageRubatoBundleV2, generationReady, runtimePackReady, verifyUnpackedStageIntegrity, packName, packStore,
    prepareArchivedBundle, runtimeBaseDir, READY_MARKER } = await load(UNPACK, ['prestageRubatoBundleV2']);
  const { cleanupRubatoUpdateLeftovers } = await load(path.join(path.dirname(UNPACK), 'RubatoUpdateCleanup.ts'), ['cleanupRubatoUpdateLeftovers']);
  const box = sandbox(t);
  const env = { ...box.env, LOCALAPPDATA: box.home };
  const base = runtimeBaseDir(env);
  const store = packStore(base);
  const src = path.join(box.home, 'src');
  const put = (name, text) => {
    const file = path.join(src, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return createHash('sha256').update(text).digest('hex');
  };
  const files = ['dist/main.js', 'dist/main.d.ts', 'dist/core/agent-session-services.js', 'dist/core/agent-session-services.d.ts'].map(hook => {
    const file = `node_modules/@earendil-works/pi-coding-agent/${hook}`;
    return { path: file, patches: [`runtime-factories/${hook}`], after: put(`engine/pi/${file}`, 'hook') };
  });
  const receipt = { files, addedFiles: [], binShims: [], packageSha256: put('engine/pi/package.json', '{}'),
    lockSha256: put('engine/pi/package-lock.json', '{}') };
  put('engine/pi/rubato-pi-stage.json', JSON.stringify(receipt));
  put('node_modules/keep/index.mjs', 'export default 1');
  put('harness/skills/test/SKILL.md', 'skill');
  put('harness/prompts/test.md', 'prompt');
  const build = async version => {
    put('bundle.json', JSON.stringify({ version, commit: 'local', platform: 'win32', arch: 'x64', builtAt: 'fixed' }));
    const outputDir = path.join(box.home, version);
    const { manifest, manifestPath } = await packWindowsBundleV2(src, { outputDir });
    const expectedSha256 = createHash('sha256').update(readFileSync(manifestPath)).digest('hex');
    return { manifest, outputDir, expectedSha256 };
  };
  const a = await build('1.0.0');
  const b = await build('1.0.1');
  const lines = [];
  const log = text => lines.push(JSON.parse(text));
  const stage = ({ outputDir, expectedSha256 }) => prestageRubatoBundleV2(outputDir, { env, log, expectedSha256 });
  await assert.rejects(stage({ ...a, expectedSha256: '0'.repeat(64) }), /digest mismatch/);
  const first = await stage(a);
  assert.equal(env.RUBATO_BUNDLE_DIR, undefined);
  assert.equal(await generationReady(first, a.manifest.sha256), true);
  const immutable = m => m.packs.filter(p => p.kind !== 'app');
  assert.deepEqual(immutable(a.manifest), immutable(b.manifest));
  for (const p of immutable(b.manifest)) {
    assert.ok(await runtimePackReady(path.join(store, packName(p)), p));
    rmSync(path.join(b.outputDir, p.file));
  }
  const second = await stage(b);
  assert.notEqual(first, second);
  assert.deepEqual(lines.at(-1).hits, immutable(b.manifest).map(p => p.kind));
  assert.deepEqual(lines.at(-1).writes, ['app']);
  assert.equal(lines.at(-1).files, b.manifest.packs.find(p => p.kind === 'app').fileCount);
  assert.equal(JSON.parse(readFileSync(path.join(second, READY_MARKER))).hardlinked, 0);
  const root = path.join(second, 'engine/pi');
  await validateCandidateStage(root, receipt);
  const options = { env, activeDir: second, installDir: path.join(box.home, 'Programs/Rubato'), tempDir: path.join(box.home, 'temp'), platform: 'win32' };
  const statePath = path.join(box.home, 'Rubato/fast-patch/fast-patch-state.json');
  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify({ previous: { bundleDir: first } }));
  await cleanupRubatoUpdateLeftovers(options);
  assert.ok(existsSync(first), 'rollback reference');
  writeFileSync(statePath, '{}');
  const lease = path.join(base, `.v2-lease-${process.pid}`);
  writeFileSync(lease, path.basename(first));
  await cleanupRubatoUpdateLeftovers(options);
  assert.ok(existsSync(first), 'live lease');
  rmSync(lease);
  const report = await cleanupRubatoUpdateLeftovers(options);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(first), false);
  assert.ok(await generationReady(second, b.manifest.sha256), 'retiring an app never walks shared mounts');
  assert.equal((await prepareArchivedBundle({ env: { ...env }, resourcesPath: b.outputDir, log })).unpacked, false);
  const point = path.join(root, 'node_modules');
  const other = path.join(box.home, 'wrong');
  mkdirSync(other);
  const { unlinkSync, symlinkSync } = await import('node:fs');
  unlinkSync(point);
  symlinkSync(other, point, 'junction');
  await assert.rejects(verifyUnpackedStageIntegrity(second, b.manifest.stageSha256), /mount/);
  await assert.rejects(validateCandidateStage(root, receipt), /escaped runtime/);
  assert.equal(await generationReady(second, b.manifest.sha256), false);
});
