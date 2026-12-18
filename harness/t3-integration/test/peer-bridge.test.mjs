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

test('registerPeerTools registers 9 deferred (exposure: search) tools, defaults background:true/operation:link, and passes sessionFile', async () => {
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
  }

  const ctx = { sessionManager: { getSessionFile: () => '/tmp/session-abc.jsonl' } };
  const delegateTool = registered.find((t) => t.name === 'peer_delegate');
  const delegateRes = await delegateTool.execute('call-1', {
    environmentId: 'win-desktop',
    task: 'Open Notepad via computer_use and verify it launches.',
  }, undefined, undefined, ctx);
  assert.equal(delegateRes.isError, undefined);
  assert.match(delegateRes.content[0].text, /task-1/);
  assert.deepEqual(calls[0], {
    action: 'delegate',
    params: {
      background: true,
      environmentId: 'win-desktop',
      task: 'Open Notepad via computer_use and verify it launches.',
      sessionFile: '/tmp/session-abc.jsonl',
    },
  });

  const cancelTool = registered.find((t) => t.name === 'peer_task_cancel');
  const cancelRes = await cancelTool.execute('call-2', { taskId: 'task-1' }, undefined, undefined, ctx);
  assert.equal(cancelRes.isError, true);
  assert.match(cancelRes.content[0].text, /peer_task_cancel failed: Task already finished/);

  const workLocTool = registered.find((t) => t.name === 'peer_work_location');
  const linkRes = await workLocTool.execute('call-3', {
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
      sourceWorkspaceRoot: '/Users/wy/Github-repos/demo',
      targetEnvironmentId: 'WY-DESKTOP',
      targetWorkspaceRoot: '/home/keepi/code/demo',
      sessionFile: '/tmp/session-abc.jsonl',
    },
  });
});
