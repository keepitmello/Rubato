import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CATALOGUE_REFRESH_MS, catalogueInputs, startSessionServer } from '../src/host.mjs';
import { claudeSetupTokenPath } from '../../rubato-pi/src/anthropic-setup-token.mjs';
import { SessionClient } from '../src/client.mjs';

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
