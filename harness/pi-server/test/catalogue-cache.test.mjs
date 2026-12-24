import { existsSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CATALOGUE_REFRESH_MS, catalogueInputs, startSessionServer } from '../src/host.mjs';
import { claudeSetupTokenPath } from '../../rubato-pi/src/anthropic-setup-token.mjs';
import { SessionClient } from '../src/client.mjs';
import { ensureModelsConfig, OPENGATEWAY_FLASH_ECO_MODEL_ID, OPENGATEWAY_PROVIDER_ID, sessionDefaultsLookCurrent } from '../../rubato-pi/src/session-defaults.mjs';
import { readFile, mkdir } from 'node:fs/promises';

test('a folder model list is answered from the last one while its inputs are unchanged, rebuilt behind it when old, and waited for after a sign-in change', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-catalogue-cache-'));
  const auth = path.join(root, 'auth.json');
  await writeFile(auth, '{}');
  let boots = 0;
  let models = [{ provider: 'anthropic', id: 'claude-opus-5-5' }];
  const workerFactory = () => ({
    runtime: { session: {} },
    async start() { boots += 1; return { model: null, thinkingLevel: 'low' }; },
    async request(command) { return command.type === 'get_available_models' ? { models } : { commands: [] }; },
    async stop() {},
  });
  let clock = 1_000_000;
  const serverId = randomUUID();
  const socketPath = path.join(root, 'pi.sock');
  const service = await startSessionServer({ sessionsDir: path.join(root, 's'), socketPath, serverId, pollMs: 0, idleMs: null,
    workerFactory, inputsOf: () => [auth], now: () => clock });
  const client = await new SessionClient({ socketPath, serverId }).connect();
  t.after(async () => { await client.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  const ids = async () => (await client.catalogue(root)).models.map((model) => model.id);

  assert.deepEqual(await ids(), ['claude-opus-5-5']);
  assert.deepEqual(await ids(), ['claude-opus-5-5']);
  assert.equal(boots, 1, 'the second ask is answered from the kept list');

  models = [{ provider: 'anthropic', id: 'claude-opus-5-5' }, { provider: 'agy', id: 'main/gemini-4-neon' }];
  clock += CATALOGUE_REFRESH_MS;
  assert.deepEqual(await ids(), ['claude-opus-5-5'], 'an old list still answers at once');
  for (let i = 0; i < 50 && boots < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(boots, 2, 'and is rebuilt behind the answer');
  assert.equal((await ids()).length, 2);

  models = [{ provider: 'openai-codex', id: 'gpt-6-astra' }];
  await writeFile(auth, '{"signedIn":true}');
  assert.deepEqual(await ids(), ['gpt-6-astra'], 'a changed sign-in waits for a new list');
});

test('a pasted Claude setup-token, which adds the [sub] rows, makes the kept list stale', () => {
  const env = { HOME: '/home/someone' };
  const inputs = catalogueInputs('/home/someone/.pi/agent/sessions', '/work', env);
  assert.ok(inputs.includes(claudeSetupTokenPath(env, env.HOME)), 'the default setup-token file');
  const moved = { ...env, RUBATO_CLAUDE_SETUP_TOKEN_FILE: '/elsewhere/token' };
  assert.ok(catalogueInputs('/home/someone/.pi/agent/sessions', '/work', moved).includes('/elsewhere/token'));
});

test('editing rubato.jsonc reconciles models.json during catalogue reload without thrashing', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-catalogue-reconcile-'));
  const home = path.join(root, 'home');
  const agentDir = path.join(home, '.rubato-pi', 'agent');
  const rubatoConfig = path.join(home, '.rubato', 'rubato.jsonc');
  const modelsFile = path.join(agentDir, 'models.json');
  const settingsFile = path.join(agentDir, 'settings.json');
  await mkdir(path.join(home, '.rubato'), { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await writeFile(rubatoConfig, '{}');
  await writeFile(settingsFile, JSON.stringify({
    defaultProvider: 'anthropic',
    defaultModel: 'claude-opus-5-6',
    tips: false,
    hideThinkingBlock: true,
    disabledBuiltinExtensions: ['claude-sdk-oauth', 'cursor-cli-oauth', 'anthropic-web-search', 'websearch'],
    retry: { maxRetries: 5, modelFallback: false },
    promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: 300 },
  }));
  ensureModelsConfig(agentDir, { home });

  let reconciles = 0;
  let boots = 0;
  const workerFactory = () => ({
    runtime: { session: {} },
    async start() { boots += 1; return { model: null, thinkingLevel: 'low' }; },
    async request(command) {
      if (command.type === 'get_available_models') {
        const parsed = JSON.parse(await readFile(modelsFile, 'utf8'));
        return { models: parsed.providers[OPENGATEWAY_PROVIDER_ID].models.map((m) => ({ ...m, provider: OPENGATEWAY_PROVIDER_ID })) };
      }
      return { commands: [] };
    },
    async stop() {},
  });
  const serverId = randomUUID();
  const socketPath = path.join(root, 'pi.sock');
  const service = await startSessionServer({
    sessionsDir: path.join(agentDir, 'sessions'),
    socketPath,
    serverId,
    pollMs: 0,
    idleMs: null,
    workerFactory,
    inputsOf: () => [rubatoConfig, modelsFile, settingsFile],
    onBeforeCatalogueProbe: () => {
      if (!sessionDefaultsLookCurrent(agentDir, { home })) {
        reconciles += 1;
        ensureModelsConfig(agentDir, { home });
      }
    },
  });
  const client = await new SessionClient({ socketPath, serverId }).connect();
  t.after(async () => { await client.close(); await service.close(); await rm(root, { recursive: true, force: true }); });

  const ids = async () => (await client.catalogue(root)).models.map((m) => m.id);
  assert.ok(!(await ids()).includes('deepseek/live-custom'));
  assert.equal(boots, 1);
  assert.equal(reconciles, 0);

  // Live rubato.jsonc edit adds custom model -> single reconcile + new stamp cached -> no loop.
  await writeFile(rubatoConfig, JSON.stringify({
    providers: {
      customModels: {
        opengateway: [{ id: 'deepseek/live-custom', baseId: OPENGATEWAY_FLASH_ECO_MODEL_ID, name: 'Live Custom' }],
      },
    },
  }));
  assert.ok((await ids()).includes('deepseek/live-custom'));
  assert.equal(reconciles, 1);
  assert.equal(boots, 2);
  assert.ok((await ids()).includes('deepseek/live-custom'));
  assert.equal(reconciles, 1, 'cached post-reconcile stamp must not loop');
  assert.equal(boots, 2);
});

test('an expired registration is evicted, cannot overwrite its retry, and boots no worker', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-catalogue-deadline-'));
  const serverId = randomUUID();
  const socketPath = path.join(root, 'pi.sock');
  const stale = Promise.withResolvers();
  let firstSignal, calls = 0;
  const value = id => ({ model: null, models: [{ provider: 'fixture', id }], commands: [] });
  const service = await startSessionServer({ sessionsDir: path.join(root, 's'), socketPath, serverId, pollMs: 0,
    workerFactory() { assert.fail('registration must not start an RPC worker'); },
    catalogueTimeoutMs: 50,
    readCatalogue(cwd, signal) {
      assert.equal(cwd, root);
      if (++calls === 1) { firstSignal = signal; return stale.promise; }
      return value('fresh');
    } });
  const client = await new SessionClient({ socketPath, serverId }).connect();
  t.after(async () => { await client.close(); await service.close(); await rm(root, { recursive: true, force: true }); });
  await assert.rejects(client.catalogue(root), /registration timed out/);
  assert.ok(firstSignal.aborted);
  assert.deepEqual(await client.catalogue(root), value('fresh'));
  stale.resolve(value('expired'));
  assert.deepEqual(await client.catalogue(root), value('fresh'));
  assert.equal(calls, 2);
});

test('standalone probe timeout removes its directory only after the worker releases it', async t => {
  await import('@earendil-works/pi-coding-agent'); // Exclude cold import from the short deadline.
  const root = await mkdtemp(path.join(tmpdir(), 'rb-probe-stop-'));
  const serverId = randomUUID();
  const socketPath = path.join(root, 'pi.sock');
  const stopping = Promise.withResolvers();
  const release = Promise.withResolvers();
  const start = Promise.withResolvers();
  let file, stops = 0;
  const service = await startSessionServer({ sessionsDir: path.join(root, 's'), socketPath, serverId, pollMs: 0,
    catalogueTimeoutMs: 500,
    workerFactory(metadata) {
      file = metadata.file;
      return {
        start: () => start.promise,
        async stop() {
          stops++;
          start.reject(new Error('stopped'));
          stopping.resolve();
          await release.promise;
        },
      };
    } });
  const client = await new SessionClient({ socketPath, serverId }).connect();
  t.after(async () => {
    release.resolve();
    await client.close(); await service.close(); await rm(root, { recursive: true, force: true });
  });
  await assert.rejects(client.catalogue(root), /registration timed out/);
  assert.ok(file);
  await stopping.promise;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(await readFile(file));
  release.resolve();
  const directory = path.dirname(file);
  for (let i = 0; i < 100 && existsSync(directory); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(stops, 1);
  assert.equal(existsSync(directory), false);
});
