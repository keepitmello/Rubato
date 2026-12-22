// Real engine/socket/session journal and control towers; only model execution is deterministic RPC.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { companionEnv } from '../../companion/registry.mjs';
import { readState, writeSettings, writeState } from '../../companion/companion.mjs';
import { startControlTower } from '../../companion/control-tower.mjs';
import { SessionClient } from '../src/client.mjs';
import { workerEnv } from '../src/hosted-runtime.mjs';
import { serveProfile } from '../src/profile-server.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';
import { SessionFiles } from '../src/session-files.mjs';

test('two native control towers retain a legacy companion and a second private home over engine restart', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'mci-'));
  const env = { HOME: root, PATH: process.env.PATH,
    RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const home = path.join(root, 'original');
  mkdirSync(home);
  writeFileSync(path.join(home, 'permanent-note.md'), 'untouched material');
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [
    { id: 'other', title: 'Other', home, memoryAgent: 'other', layout: { resident: 'MEMORY.md' } },
  ] }));
  const segno = companionEnv('segno', env);
  const other = companionEnv('other', env);
  mkdirSync(segno.RUBATO_COMPANION_HOME, { recursive: true });
  writeSettings({ enabled: true, greetings: { enabled: false }, heartbeat: { enabled: false } }, segno);
  writeSettings({ enabled: true, greetings: { enabled: false }, heartbeat: { enabled: false } }, other);
  const beforeSettings = readFileSync(path.join(segno.RUBATO_COMPANION_HOME, 'settings.json'));
  const agentDir = path.join(root, 'agent');
  const sessions = path.join(agentDir, 'sessions');
  const files = new SessionFiles(sessions);
  const old = await files.create({ cwd: segno.RUBATO_COMPANION_HOME, title: 'Segno', companion: true });
  writeState({ sessionId: old.id, woke: { boundary: null } }, segno);
  const cliPath = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
  const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
  const errors = [];
  const wakes = [];
  let engine, towers = [];
  async function start() {
    engine = await serveProfile({ agentDir, socketPath: path.join(root, 's'),
      workerFactory: metadata => new RpcWorker(metadata, { cliPath, env: workerEnv(metadata, undefined, env) }),
      onError: error => errors.push(error) });
    towers = [segno, other].map(scoped => startControlTower({ env: scoped, defaultsDir, pollMs: 60_000,
      connect: async () => new SessionClient(engine.descriptor).connect(),
      notify: async (to, text, what) => wakes.push({ to, text, what }), onError: error => errors.push(error) }));
    await Promise.all(towers.map(tower => tower.ready));
  }
  async function stop() {
    await Promise.all(towers.map(tower => tower.close()));
    towers = [];
    await engine?.close(); engine = undefined;
  }
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }); });
  await start();
  assert.deepEqual(errors, []);
  const first = [readState(segno).sessionId, readState(other).sessionId];
  assert.equal(first[0], old.id, 'existing Segno conversation is not recreated');
  assert.notEqual(first[0], first[1]);
  const rows = engine.host.directory.value.sessions;
  assert.equal(rows.find(row => row.sessionId === first[0]).companionId, 'segno');
  assert.equal(rows.find(row => row.sessionId === first[1]).companionId, 'other');
  assert.equal(rows.find(row => row.sessionId === first[1]).cwd, realpathSync(home));
  const firstWake = wakes.find(item => item.to === first[1] && item.what === 'wake');
  assert.match(firstWake.text, /I just woke up\. It’s me, Other\./);
  assert.doesNotMatch(firstWake.text, /세뇨|Segno|memory\/MEMORY.md/);
  await stop();
  await start();
  assert.deepEqual([readState(segno).sessionId, readState(other).sessionId], first);
  assert.equal(engine.host.directory.value.sessions.length, 2, 'restart creates no duplicate conversation');
  assert.deepEqual(readFileSync(path.join(segno.RUBATO_COMPANION_HOME, 'settings.json')), beforeSettings);
  assert.equal(readFileSync(path.join(home, 'permanent-note.md'), 'utf8'), 'untouched material');
  assert.deepEqual(errors, []);
});

test('deleting an external or app-made companion stops its running resident services without restarting the engine (#54)', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'mci-remove-'));
  const extHome = path.join(root, 'external-home');
  mkdirSync(extHome, { recursive: true });
  writeFileSync(path.join(extHome, 'keep.md'), 'external data');
  const agentDir = path.join(root, 'agent');
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    RUBATO_PI_CODING_AGENT_DIR: agentDir,
    RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json'),
  };
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({
    companions: [
      { id: 'ext', title: 'External', home: extHome, memoryAgent: 'ext' },
    ],
  }));
  const extEnv = companionEnv('ext', env);
  writeSettings({ enabled: true, greetings: { enabled: false }, heartbeat: { enabled: false } }, extEnv);
  const beforeExtSettings = readFileSync(path.join(extHome, 'settings.json'), 'utf8');

  const prevEnv = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const faultModule = fileURLToPath(new URL('./fixtures/resident/fault.mjs', import.meta.url));
  const extMarker = path.join(root, 'ext-marker');
  const keepMarker = path.join(root, 'keep-marker');
  let engine;
  t.after(async () => {
    await engine?.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const cliPath = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
  engine = await serveProfile({
    agentDir,
    socketPath: path.join(root, 's.sock'),
    workerFactory: (metadata) => new RpcWorker(metadata, { cliPath, env: workerEnv(metadata, undefined, env) }),
    resident: [
      { name: 'companion:ext', module: faultModule, options: { marker: extMarker, companionId: 'ext' } },
      { name: 'companion-dream:ext', module: faultModule, options: { marker: path.join(root, 'ext-dream'), companionId: 'ext' } },
      { name: 'scheduler', module: faultModule, options: { marker: keepMarker } },
    ],
  });
  await engine.residents.ready;
  assert.equal(engine.residents.has('companion:ext'), true);
  assert.equal(engine.residents.has('companion-dream:ext'), true);

  const { createCompanionService } = await import('../../t3-integration/src/companion/service.mjs');
  const svc = createCompanionService({ env });
  const deleted = await svc.handle('delete', { companionId: 'ext' });
  assert.deepEqual(deleted, { ok: true, id: 'ext', removedHome: false });
  assert.equal(engine.residents.has('companion:ext'), false, 'external companion control tower stopped immediately');
  assert.equal(engine.residents.has('companion-dream:ext'), false, 'external companion dream stopped immediately');
  assert.equal(engine.residents.has('scheduler'), true, 'shared resident services stay running');
  assert.equal(readFileSync(path.join(extHome, 'settings.json'), 'utf8'), beforeExtSettings, 'external home settings untouched');
  assert.equal(readFileSync(path.join(extHome, 'keep.md'), 'utf8'), 'external data', 'external home files untouched');
});
