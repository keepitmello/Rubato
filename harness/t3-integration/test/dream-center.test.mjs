import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { registryPath, companionEnv } from '../../companion/registry.mjs';
import { recordComponentHealth } from '../../companion/health.mjs';
import { createMemoryService, USER_STORE, handleMemoryRequest } from '../src/memory/service.mjs';
import { readUserDreamConfig } from '../src/memory/dream-config.mjs';

async function put(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof data === 'string' ? data : JSON.stringify(data));
}
async function device(t, { realCli = false } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'dream-center-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'memory');
  const cwd = path.join(home, 'project');
  await mkdir(cwd);
  const extra = path.join(home, 'other');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: root,
    RUBATO_PROMPTS_DIR: path.resolve(import.meta.dirname, '../../prompts'),
    RUBATO_PI_CODING_AGENT_DIR: path.join(home, 'agent'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig') };
  await put(registryPath(env), { companions: [{ id: 'other', title: 'Second', home: extra, memoryAgent: 'other' }] });
  const cli = path.join(home, 'cli.mjs');
  await put(cli, `import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (args[0] === 'memory' && args[1] === 'authority') {
      let text = ''; for await (const chunk of process.stdin) text += chunk;
      writeFileSync('remote.json', text); console.log(JSON.stringify({status:'queued'}));
    } else {
      writeFileSync('called.json', JSON.stringify(args));
      setTimeout(() => console.log(JSON.stringify({runs:[{status:'noop'}]})), 150);
    }`);
  const service = createMemoryService({ env, rubato: realCli ? undefined : [process.execPath, cli] });
  const post = async (action, input = {}) => {
    const result = await handleMemoryRequest(service, new Request(`http://localhost/rubato/memory/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }));
    const data = await result.json();
    if (!result.ok) throw Object.assign(new Error(data.error.message), { status: result.status });
    return data;
  };
  const target = async (kind, id) => (await post('dream-center')).targets.find(t => t.kind === kind && t.companionId === id);
  const finished = async (kind, id) => {
    const until = Date.now() + 45000;
    while (Date.now() < until) {
      const row = await target(kind, id);
      if (!row.running && row.lastStatus) return row;
      await delay(50);
    }
    assert.fail(`Did not finish: ${kind} ${id}`);
  };
  return { home, cwd, root, env, extra, post, target, finished, user: path.join(root, 'agents', USER_STORE, 'runtime', 'dream') };
}

test('effective switch defaults on, edits the active profile in JSONC and honors the process override', async t => {
  const { home, env, post } = await device(t);
  assert.equal((await post('dream-center')).selfImprovementEnabled, true);
  env.RUBATO_PROFILE = 'owner';
  const config = path.join(home, '.rubato', 'rubato.jsonc');
  await put(config, `{// keep this\n"profiles":{"owner":{"[senpi]":{"memory":{"dream":{"self_improvement":{"enabled":false}}}}}}}`);
  assert.equal((await post('dream-center')).selfImprovementEnabled, false);
  await assert.rejects(post('config', { selfImprovementEnabled: 'true' }), { status: 400 });
  await post('config', { selfImprovementEnabled: true });
  assert.equal(readUserDreamConfig(env).config.profiles.owner['[senpi]'].memory.dream.self_improvement.enabled, true);
  assert.match(await readFile(config, 'utf8'), /keep this/);
  assert.equal((await post('dream-center')).selfImprovementEnabled, true);
  env.RUBATO_DISABLE_SKILL_PROPOSALS = '1';
  const result = await post('dream-center');
  assert.equal(result.selfImprovementEnabled, false);
  assert.equal(result.selfImprovementDisabledByEnv, true);
});

test('all homes, scoped overrides, shared lock, failed docs attempts and last failed user run', async t => {
  const { home, env, extra, post, user } = await device(t);
  await put(path.join(home, '.rubato', 'rubato.jsonc'), { memory: { dream: { models: ['test/default'] } } });
  await put(path.join(extra, 'settings.json'), { enabled: true, dream: { models: [{ model: 'test/own', reasoning: 'high' }], docs: { cadence: 'weekly', roots: [{ mode: 'edit', path: './notes' }] } } });
  const at = '2026-01-03T00:00:00.000Z';
  await put(path.join(extra, 'dream', 'dream.lock'), { pid: process.pid, runId: 'dream-active' });
  await put(path.join(extra, 'dream', 'state.json'), { blocks: { docs: { lastAt: '2025-01-01' } } });
  recordComponentHealth('docs', { ok: false, details: { status: 'failed' }, at, error: 'missing folder' }, companionEnv('other', env));
  await put(path.join(user, 'inputs.json'), { lastAt: '2025-01-01', failedAt: at, lastRunId: 'user-dream-now', lastStatus: 'failed' });
  await put(path.join(user, 'runs/user-dream-now/run.json'), { reason: 'no model' });
  const { targets } = await post('dream-center');
  assert.equal(targets.length, 5);
  const [shared, segno, segnoDocs, other, docs] = targets;
  assert.equal(shared.lastAt, at); assert.equal(shared.error, 'no model');
  assert.equal(segno.enabled, false); assert.equal(segnoDocs.enabled, false);
  assert.equal(segno.models[0].model, 'test/default'); assert.equal(segno.customModels, false);
  assert.equal(other.title, 'Second'); assert.equal(other.running, true);
  assert.deepEqual(other.models, [{ model: 'test/own', thinking: 'high' }]); assert.equal(other.customModels, true);
  assert.equal(docs.running, false); assert.equal(docs.enabled, true);
  assert.equal(docs.lastAt, at); assert.equal(docs.error, 'missing folder');
  await assert.rejects(post('dream-now', { kind: 'docs', companionId: 'other' }), { status: 409 });
  await put(path.join(extra, 'dream', 'dream.lock'), { pid: process.pid });
  assert.equal((await post('dream-center')).targets.at(-1).running, true);
});

test('manual user runs the user CLI without a project or companion; concurrent launches cannot truncate output', async t => {
  const { home, post, finished } = await device(t);
  const run = () => post('dream-now', { kind: 'user' });
  const results = await Promise.allSettled([run(), run()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  assert.equal((await finished('user')).lastStatus, 'noop');
  assert.deepEqual(JSON.parse(await readFile(path.join(home, 'called.json'))), ['dream', '--user', '--json']);
});

test('manual docs and memory execute the registered private runners, without touching the built-in home', async t => {
  const { home, post, extra, finished } = await device(t);
  for (const input of [{ kind: 'docs' }, { kind: 'companion', companionId: '../other' }, { kind: 'other' }, { kind: 'user', companionId: 'other' }, { kind: 'docs', companionId: 'other' }]) {
    await assert.rejects(post('dream-now', input), { status: 400 });
  }
  await put(path.join(extra, 'settings.json'), { enabled: true, dream: { docs: { cadence: 'off', roots: [{ mode: 'edit', path: './missing' }] } } });
  for (const kind of ['docs', 'companion']) {
    assert.deepEqual(await post('dream-now', { kind, companionId: 'other' }), { ok: true });
    const row = await finished(kind, 'other');
    const healthPath = path.join(extra, 'health.json');
    assert.ok(existsSync(healthPath), row.error);
    const health = JSON.parse(await readFile(healthPath)).components[kind === 'docs' ? 'docs' : 'dream'];
    assert.ok(health, row.error);
    const run = JSON.parse(await readFile(path.join(extra, 'dream/runs', health.details.runId, 'run.json')));
    assert.equal(run.manual, true);
    assert.equal(row.lastStatus, run.status);
    if (kind === 'docs') assert.equal(row.error, 'no root could be opened');
  }
  assert.equal(existsSync(path.join(home, '.rubato/companion/dream')), false);
});

test('a client reads only shared status and requests the host queue, never local user history or private diagnostics', async t => {
  const host = await device(t), client = await device(t);
  const pair = { hostId: 'device-a', clientId: 'device-b' };
  await put(path.join(host.home, '.rubato/rubato.jsonc'), { memory: { enabled: false } });
  const { route } = await host.post('work-link', { ...pair, projects: [{ id: 'pair', cwd: host.cwd }] });
  await client.post('work-link', { ...pair, route, projects: [{ id: 'pair', cwd: client.cwd }] });
  async function relay() {
    const { packet } = await client.post('work-poll', { ...pair, projects: ['pair'] });
    const result = await host.post('work-execute', { packet });
    await client.post('work-reply', { grant: route.id, request: packet.id, packet: result.packet });
  }
  await put(path.join(host.user, 'inputs.json'), { failedAt: '2026-01-03', lastRunId: 'user-dream-now', lastStatus: 'failed' });
  await put(path.join(host.user, 'runs/user-dream-now/run.json'), { reason: 'private diagnostic' });
  const [shared] = await Promise.all([client.target('user'), relay()]);
  assert.equal(shared.enabled, false); assert.equal(shared.lastStatus, 'failed'); assert.match(shared.error, /memory host/);
  const [result] = await Promise.all([client.post('dream-now', { kind: 'user' }), relay()]);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(JSON.parse(await readFile(path.join(host.home, 'remote.json'))).operation, { op: 'dream-user', force: true });
  assert.equal(existsSync(client.user), false); assert.equal(existsSync(path.join(client.home, 'called.json')), false);
});

test('manual AGY-only dreams complete an ACP turn in their own workspace, without resolving a native engine', { skip: process.platform === 'win32' }, async t => {
  const { home, env, extra, post, finished, user } = await device(t, { realCli: true });
  await put(registryPath(env), { companions: [{ id: 'other', title: 'Second', home: extra, memoryAgent: 'other', madeInApp: true }] });
  const binaryPath = path.join(home, 'agy');
  await put(binaryPath, `#!/usr/bin/env node
    const fs = require('node:fs');
    const { createInterface } = require('node:readline');
    const configOptions = [{ id: 'model', currentValue: 'fixture' }];
    createInterface({ input: process.stdin }).on('line', line => {
      const { method, id } = JSON.parse(line);
      if (method === 'session/prompt') fs.writeFileSync((process.env.DREAM_OUT_DIR || process.env.OUT_DIR) + '/result.json', JSON.stringify({status:'done',maintenance:'done',scenes:[]}));
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId:'fixture', configOptions, stopReason:'end_turn' } }));
    });`);
  await chmod(binaryPath, 0o700);
  await put(path.join(home, '.rubato/t3-home/userdata/settings.json'), { providerInstances: {
    'agy-rubato-lead-sub': { enabled: true, driver: 'antigravity', displayName: 'main',
      config: { binaryPath, authMethod: 'oauth-personal' }, environment: [
        { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }, { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
      ] },
  } });
  await put(path.join(extra, 'notes/test.md'), 'test');
  await put(path.join(extra, 'settings.json'), { enabled: true, dream: { models: ['agy/agy-rubato-lead-sub/fixture'],
    docs: { cadence: 'off', roots: [{ mode: 'edit', path: './notes' }] } } });
  for (const kind of ['docs', 'companion']) {
    await post('dream-now', { kind, companionId: 'other' });
    const row = await finished(kind, 'other');
    const health = JSON.parse(await readFile(path.join(extra, 'health.json'))).components[kind === 'docs' ? 'docs' : 'dream'];
    const run = JSON.parse(await readFile(path.join(extra, 'dream/runs', health.details.runId, 'run.json')));
    assert.equal(run.attempts?.[0]?.ok, true, JSON.stringify(run));
    assert.equal(row.lastStatus, 'done', row.error);
  }
  await post('config', { models: [{ model: 'agy/agy-rubato-lead-sub/fixture' }], selfImprovementEnabled: false });
  await post('dream-now', { kind: 'user' });
  const row = await finished('user');
  assert.equal(row.lastStatus, 'noop', row.error);
  const ledger = JSON.parse(await readFile(path.join(user, 'inputs.json')));
  const record = JSON.parse(await readFile(path.join(user, 'runs', ledger.lastRunId, 'run.json')));
  assert.equal(record.attempts[0].ok, true);
  assert.equal(record.model, 'agy/agy-rubato-lead-sub/fixture');
});

test('manual native launches the configured staged CLI with the provider extension and an isolated run directory', async t => {
  const { home, env, extra, finished } = await device(t);
  await put(registryPath(env), { companions: [{ id: 'other', title: 'Second', home: extra, memoryAgent: 'other', madeInApp: true }] });
  const engine = path.join(home, 'engine');
  await put(path.join(engine, 'rubato-features/child-runtime/provider-extension.mjs'), '');
  await put(path.join(engine, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'), `
    if (!process.argv.includes('-e') || process.env.RUBATO_CONTEXT_MODE !== 'summary') process.exit(1);
    require('node:fs').writeFileSync(process.env.DREAM_OUT_DIR + '/result.json', JSON.stringify({status:'done',maintenance:'done'}));`);
  await put(path.join(extra, 'settings.json'), { enabled: true, dream: { models: ['test/native'] } });
  const actual = createMemoryService({ env: { ...env, RUBATO_PI_ENGINE_DIR: engine } });
  await actual.handle('dream-now', { kind: 'companion', companionId: 'other' });
  const row = await finished('companion', 'other');
  assert.equal(row.lastStatus, 'done', row.error);
});
