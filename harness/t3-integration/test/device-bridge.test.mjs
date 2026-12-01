import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callDeviceBridge, readLocalBridge } from '../src/device-client.mjs';
import { registerDeviceTools } from '../../pi-runtime/features/media-tools/src/research/device.mjs';

test('device-client reads local bridge file and sends bearer-authenticated POST requests', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rubato-device-bridge-'));
  const bridgePath = path.join(dir, 't3-local-bridge.json');
  try {
    writeFileSync(bridgePath, JSON.stringify({ url: 'http://127.0.0.1:41234/', token: 'secret-token' }));
    assert.deepEqual(readLocalBridge(bridgePath), { url: 'http://127.0.0.1:41234', token: 'secret-token' });

    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ devices: [{ id: 'sim-1', name: 'iPhone 16' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const res = await callDeviceBridge('list', { hostId: 'local' }, { bridgePath, fetchImpl });
    assert.equal(res.ok, true);
    assert.equal(seen[0].url, 'http://127.0.0.1:41234/rubato/device/list');
    assert.equal(seen[0].init.headers.authorization, 'Bearer secret-token');
    assert.deepEqual(JSON.parse(seen[0].init.body), { hostId: 'local' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registerDeviceTools registers 4 deferred (exposure: search) tools that call the bridge', async () => {
  const registered = [];
  const pi = { registerTool: (tool) => registered.push(tool) };
  const calls = [];
  registerDeviceTools(pi, {
    callBridge: async (action, params) => {
      calls.push({ action, params });
      if (action === 'open') return { ok: true, data: { device: { name: 'iPhone 16' }, quickStart: 'agent-device open app' } };
      if (action === 'screenshot') return { ok: true, data: { path: '/tmp/shot.png', width: 390, height: 844 } };
      return { ok: true, data: { devices: [] } };
    },
  });

  assert.deepEqual(registered.map((t) => t.name), ['device_list', 'device_open', 'device_screenshot', 'device_close']);
  for (const tool of registered) {
    assert.equal(tool.exposure, 'search', `${tool.name} must stay deferred behind tool_search`);
  }

  const openRes = await registered[1].execute('id1', { platform: 'ios' });
  assert.match(openRes.content[0].text, /iPhone 16/);
  assert.match(openRes.content[0].text, /agent-device open app/);

  const shotRes = await registered[2].execute('id2', {});
  assert.match(shotRes.content[0].text, /\/tmp\/shot\.png/);
  assert.deepEqual(calls.map((c) => c.action), ['open', 'screenshot']);
});
