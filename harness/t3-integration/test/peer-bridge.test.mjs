import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callPeerBridge } from '../src/device-client.mjs';
import { registerPeerTools } from '../../pi-runtime/features/media-tools/src/research/peer.mjs';

test('peer-bridge client sends bearer-authenticated POST requests to /rubato/peer/:action', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rubato-peer-bridge-'));
  const bridgePath = path.join(dir, 't3-local-bridge.json');
  try {
    writeFileSync(bridgePath, JSON.stringify({ url: 'http://127.0.0.1:41234/', token: 'peer-secret' }));
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ linkedEnvironments: [{ environmentId: 'win-1', label: 'WY@Desktop', reachable: true }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const res = await callPeerBridge('links', {}, { bridgePath, fetchImpl });
    assert.equal(res.ok, true);
    assert.equal(seen[0].url, 'http://127.0.0.1:41234/rubato/peer/links');
    assert.equal(seen[0].init.headers.authorization, 'Bearer peer-secret');
    assert.deepEqual(JSON.parse(seen[0].init.body), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the nine deferred peer tools bind the engine session, not a model-selected thread or transcript path', async () => {
  const registered = [];
  const pi = { registerTool: (tool) => registered.push(tool) };
  const calls = [];
  registerPeerTools(pi, {
    callBridge: async (action, params) => {
      calls.push({ action, params });
      if (action === 'delegate') {
        return { ok: true, data: { taskId: 'task-1', status: 'running', childThreadId: 'remote-thread-1' } };
      }
      if (action === 'work_location') {
        return { ok: true, data: { key: 'proj-1', createdRemoteProject: true, memorySynced: true } };
      }
      if (action === 'cancel') {
        return { ok: false, error: 'Task already finished' };
      }
      return { ok: true, data: { linkedEnvironments: [] } };
    },
  });

  assert.deepEqual(
    registered.map((t) => t.name),
    [
      'peer_links',
      'peer_capabilities',
      'peer_delegate',
      'peer_task_status',
      'peer_task_cancel',
      'peer_thread_read',
      'peer_thread_send',
      'peer_projects',
      'peer_work_location',
    ],
  );
  for (const tool of registered) {
    assert.equal(tool.exposure, 'search', `${tool.name} must stay deferred behind tool_search`);
    assert.equal('threadId' in tool.parameters.properties, false);
  }

  const ctx = { sessionManager: { getSessionId: () => 'engine-session', getSessionFile: () => '/tmp/session-abc.jsonl' } };
  const delegateTool = registered.find((t) => t.name === 'peer_delegate');
  const delegateRes = await delegateTool.execute('call-1', {
    environmentId: 'win-desktop',
    projectId: 'windows-home',
    threadId: 'another-conversation',
    sessionId: 'not-the-caller',
    task: 'Open Notepad via computer_use and verify it launches.',
  }, undefined, undefined, ctx);
  assert.equal(delegateRes.isError, undefined);
  assert.match(delegateRes.content[0].text, /task-1/);
  assert.deepEqual(calls.find((c) => c.action === 'delegate'), {
    action: 'delegate',
    params: {
      background: true,
      environmentId: 'win-desktop',
      projectId: 'windows-home',
      task: 'Open Notepad via computer_use and verify it launches.',
      sessionId: 'engine-session',
    },
  });

  const cancelTool = registered.find((t) => t.name === 'peer_task_cancel');
  const cancelRes = await cancelTool.execute('call-2', { taskId: 'task-1' }, undefined, undefined, ctx);
  assert.equal(cancelRes.isError, true);
  assert.match(cancelRes.content[0].text, /peer_task_cancel failed: Task already finished/);

  const workLocTool = registered.find((t) => t.name === 'peer_work_location');
  for (const operation of ['connect', 'prefer', 'sync', 'pause_sync', 'resume_sync', 'move']) {
    assert.ok(workLocTool.parameters.properties.operation.anyOf.some(choice => choice.const === operation));
    const args = { operation, sourceProjectId: 'book', targetEnvironmentId: 'Desktop', targetWorkspaceRoot: '/home/user/book' };
    await workLocTool.execute(operation, args, undefined, undefined, ctx);
    assert.deepEqual(calls.at(-1), { action: 'work_location', params: { ...args, sessionId: 'engine-session' } });
  }
  assert.equal(workLocTool.parameters.properties.syncFiles.type, 'boolean');
  const linkRes = await workLocTool.execute('call-3', {
    syncFiles: false,
    sourceWorkspaceRoot: '/Users/wy/Github-repos/demo',
    targetEnvironmentId: 'WY-DESKTOP',
    targetWorkspaceRoot: '/home/keepi/code/demo',
  }, undefined, undefined, ctx);
  assert.equal(linkRes.isError, undefined);
  assert.match(linkRes.content[0].text, /"memorySynced": true/);
  assert.deepEqual(calls.at(-1), {
    action: 'work_location',
    params: {
      operation: 'link',
      syncFiles: false,
      sourceWorkspaceRoot: '/Users/wy/Github-repos/demo',
      targetEnvironmentId: 'WY-DESKTOP',
      targetWorkspaceRoot: '/home/keepi/code/demo',
      sessionId: 'engine-session',
    },
  });
});

test('AGY bridge sessions forward their own app ID, even without a transcript', async () => {
  const tools = new Map();
  registerPeerTools({ registerTool: tool => tools.set(tool.name, tool) }, {
    callBridge: async (action, params) => ({ ok: true, data: { action, params } }),
  });
  const ctx = { sessionManager: { getSessionId: () => 'app-thread' } };
  const search = { search: 'neon' };
  const result = await tools.get('peer_links').execute('list', search, undefined, undefined, ctx);
  assert.deepEqual(result.details, { action: 'links', params: { sessionId: 'app-thread', ...search } });
  assert.deepEqual(search, { search: 'neon' });
  const task = { environmentId: 'linked', task: '진행해 줘', background: false };
  const delegated = await tools.get('peer_delegate').execute('start', task, undefined, undefined, ctx);
  assert.deepEqual(delegated.details.params, { sessionId: 'app-thread', ...task });
  assert.equal('projectId' in delegated.details.params, false);
});

test('peer_delegate defaults to standard tier when model is omitted, escalates on tier deep, and skips links when model is explicit', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rubato-peer-tier-'));
  const allocPath = path.join(dir, 'agent-allocation.json');
  try {
    writeFileSync(allocPath, JSON.stringify({
      version: 1,
      seats: {
        leadLight: { models: [{ model: 'agy/gemini-helium', effort: 'high' }] },
        leadMain: { models: [{ model: 'openai-codex/gpt-6.3-astra', effort: 'high' }] },
      },
    }));
    const calls = [];
    const tools = new Map();
    registerPeerTools({ registerTool: (tool) => tools.set(tool.name, tool) }, {
      env: { ...process.env, RUBATO_AGENT_ALLOCATION_CONFIG: allocPath },
      callBridge: async (action, params) => {
        calls.push({ action, params });
        if (action === 'links') {
          return {
            ok: true,
            data: {
              links: [{
                environmentId: 'win-1',
                providers: [{
                  providerInstanceId: 'rubato',
                  driverKind: 'rubato',
                  models: ['agy/agy-rubato-lead/gemini-helium', 'openai-codex/gpt-6.3-astra'],
                }],
              }],
            },
          };
        }
        return { ok: true, data: { taskId: `t-${calls.length}`, status: 'running' } };
      },
    });
    const ctx = { sessionManager: { getSessionId: () => 'caller-1' } };
    const delegate = tools.get('peer_delegate');

    await delegate.execute('c1', { environmentId: 'win-1', task: 'routine check' }, undefined, undefined, ctx);
    const firstDelegate = calls.find((c) => c.action === 'delegate');
    assert.equal(firstDelegate.params.model, 'agy/agy-rubato-lead/gemini-helium');
    assert.equal(firstDelegate.params.providerInstanceId, 'rubato');
    assert.equal('tier' in firstDelegate.params, false);

    calls.length = 0;
    await delegate.execute('c2', { environmentId: 'win-1', tier: 'deep', task: 'deep design' }, undefined, undefined, ctx);
    const secondDelegate = calls.find((c) => c.action === 'delegate');
    assert.equal(secondDelegate.params.model, 'openai-codex/gpt-6.3-astra');
    assert.equal('tier' in secondDelegate.params, false);

    calls.length = 0;
    await delegate.execute('c3', { environmentId: 'win-1', model: 'openai-codex/gpt-6.3-astra', task: 'explicit' }, undefined, undefined, ctx);
    assert.deepEqual(calls.map((c) => c.action), ['delegate']);
    assert.equal(calls[0].params.model, 'openai-codex/gpt-6.3-astra');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
