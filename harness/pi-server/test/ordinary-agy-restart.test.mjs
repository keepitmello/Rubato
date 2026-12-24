import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { serveProfile } from '../src/profile-server.mjs';
import { SessionClient } from '../src/client.mjs';
import { HYDROGEN } from '../src/companion-agy.mjs';

// Skipped unless RUBATO_TEST_CANDIDATE points at a built runtime (pi-runtime build-candidate.mjs).
const candidate = process.env.RUBATO_TEST_CANDIDATE;

test('an ordinary thread keeps its Antigravity model and effort across an engine restart, with or without messages yet',
  { skip: !candidate, timeout: 45_000 }, async t => {
    const root = await mkdtemp('/tmp/rbagy-ord-');
    // A signed-in default model, as on a real machine: opening falls back to it before AGY is registered.
    const env = {
      HOME: root, RUBATO_T3_STATE_DIR: path.join(root, 't3'), PI_OFFLINE: '1', ANTHROPIC_API_KEY: 'test-key',
      RUBATO_PROMPTS_DIR: path.resolve(import.meta.dirname, '../../prompts'),
    };
    const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    let engine, client;
    t.after(async () => {
      await client?.close();
      await engine?.close();
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true });
    });
    const instanceId = 'agy-fixture';
    await mkdir(env.RUBATO_T3_STATE_DIR);
    await writeFile(path.join(env.RUBATO_T3_STATE_DIR, 'settings.json'), JSON.stringify({ providerInstances: {
      [instanceId]: { driver: 'antigravity', enabled: true, config: { binaryPath: path.join(root, 'never-run-agy') },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }] },
    } }));
    const agentDir = path.join(root, 'agent');
    const socketPath = path.join(root, 'engine.sock');
    async function start() {
      engine = await serveProfile({ agentDir, socketPath, runtimeRoot: candidate, onError: error => t.diagnostic(error.message) });
      client = await new SessionClient({ socketPath, serverId: engine.serverId, timeoutMs: 10_000 }).connect();
    }
    async function restart() { await client.close(); await engine.close(); await start(); }
    await start();
    const { sessionId } = await client.create({ cwd: root, title: 'Ordinary AGY' });
    await client.attach(sessionId);
    const modelId = `${instanceId}/${HYDROGEN}`;
    const catalogue = await client.catalogue(root);
    const row = catalogue.models.find(model => model.provider === 'agy' && model.id.startsWith(`${instanceId}/`));
    assert.equal(row?.agyAccount.instanceId, instanceId);
    assert.equal(typeof row.startThinkingLevel, 'string');
    const chosen = await client.command({ type: 'set_model', provider: 'agy', modelId });
    assert.equal(chosen.provider, 'agy');
    await client.command({ type: 'set_thinking_level', level: 'high' });
    const level = (await client.command({ type: 'get_state' })).thinkingLevel;

    await restart();
    await client.attach(sessionId);
    const state = await client.command({ type: 'get_state' });
    assert.deepEqual([state.model.provider, state.model.id], ['agy', modelId], 'an empty thread is not moved to the default model');
    assert.equal(state.thinkingLevel, level);
  });
