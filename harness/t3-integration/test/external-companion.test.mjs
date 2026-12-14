import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gateway } from '../src/external-companion/service.mjs';
import { setup } from '../src/external-companion/setup.mjs';
import { search } from '../src/external-companion/search.mjs';
import { BLOCK_HEADER } from '../../msearch/src/intent.mjs';
import { listCompanions, listExternalCompanions } from '../../companion/registry.mjs';

function fixture(t) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'rb-external-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, RUBATO_COMPANIONS_FILE: path.join(HOME, 'companions.json') };
  const calls = [];
  const io = {
    signal: () => ({ hasPending: true, seq: 3, private: 'NOT FOR HOOK' }),
    followed: () => [], call: (...args) => { calls.push(args); return { ok: true }; },
    remove: id => calls.push(['remove', id]), resume: id => calls.push(['resume', id]),
  };
  const app = gateway('env-a', env);
  const admin = (input, service = app) => service.handle(new Request('http://local/rubato/external-companions',
    input ? { method: 'POST', body: JSON.stringify(input) } : {}), io, true);
  const request = (route, headers, method, body, service = app) => service.handle(new Request('http://local/rubato/external-companion/' + route, { method, body, headers }), io, false);
  return { calls, env, admin, request };
}
const create = { action: 'create', title: 'Muse', preset: 'muse' };
const bearer = token => ({ authorization: `Bearer ${token}` });
const hook = token => ({ 'X-Rubato-Signal-Token': token });
const rpc = (method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

test('only environment-scoped hashes persist; rotate, disable and delete revoke between requests', async t => {
  const { env, admin, request, calls } = fixture(t);
  const local = listCompanions(env);
  const issued = await admin(create);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const { id, tokens } = await issued.json();
  assert.notEqual(tokens.mcpToken, tokens.signalToken);
  assert.deepEqual(listCompanions(env), local);
  const disk = readFileSync(env.RUBATO_COMPANIONS_FILE, 'utf8');
  assert.ok(!disk.includes(tokens.mcpToken) && !disk.includes(tokens.signalToken));
  assert.equal(listExternalCompanions('env-b', env).length, 0);
  const url = `${id}/mcp`;
  const auth = bearer(tokens.mcpToken);
  assert.equal((await request(url, auth, 'POST', rpc('initialize'), gateway('env-b', env))).status, 404);
  assert.equal((await request(url, auth, 'POST', rpc('initialize'))).status, 200);
  const rotation = await admin({ action: 'rotate', id });
  assert.equal(rotation.headers.get('cache-control'), 'no-store');
  const fresh = (await rotation.json()).tokens;
  assert.equal((await request(url, auth, 'POST', rpc('tools/call'))).status, 401);
  assert.equal((await request(`${id}/signal`, hook(tokens.signalToken), 'GET')).status, 401);
  const poll = () => request(`${id}/signal`, hook(fresh.signalToken), 'GET');
  assert.equal((await poll()).status, 200);
  await admin({ action: 'update', id, enabled: false, title: 'New name' });
  assert.equal((await poll()).status, 404);
  await admin({ action: 'update', id, enabled: true });
  const list = await (await admin()).json();
  assert.equal(list.companions[0].title, 'New name');
  assert.ok(list.companions[0].lastSignalAt && list.companions[0].lastMcpAt);
  assert.doesNotMatch(JSON.stringify(list), /token/i);
  await admin({ action: 'delete', id });
  assert.deepEqual(calls, [['resume', id], ['remove', id]]);
  assert.equal((await poll()).status, 404);
  assert.equal((await admin({ ...create, preset: 'invalid' })).status, 400);
});

test('header-only machine auth, browser rejection, protocol limits and zero payload signal', async t => {
  const { admin, request } = fixture(t);
  const { id, tokens: { mcpToken, signalToken } } = await (await admin(create)).json();
  const url = `${id}/mcp`, signal = `${id}/signal`;
  for (const headers of [{}, { cookie: 'session=local' }, bearer(signalToken), hook(signalToken)])
    assert.equal((await request(url, headers, 'POST')).status, 401);
  for (const headers of [{}, bearer(mcpToken), hook(mcpToken)]) assert.equal((await request(signal, headers, 'GET')).status, 401);
  assert.equal((await request(signal + '?token=bad', hook(signalToken), 'GET')).status, 401);
  assert.equal((await request(url, { ...bearer(mcpToken), origin: 'null' }, 'POST')).status, 403);
  assert.equal((await request(signal, { ...hook(signalToken), origin: 'http://local' }, 'GET')).status, 403);
  for (const method of ['GET', 'DELETE']) assert.equal((await request(url, bearer(mcpToken), method)).status, 405);
  assert.equal((await request(url, bearer(mcpToken), 'POST', ' '.repeat(65537))).status, 413);
  const response = await request(signal, hook(signalToken), 'GET');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { hasPending: true, seq: 3 });
});

test('fresh Muse handshake for each tool and strict schema allowlist', async t => {
  const { admin, request, calls } = fixture(t);
  const { id, tokens } = await (await admin(create)).json();
  const post = body => request(`${id}/mcp`, bearer(tokens.mcpToken), 'POST', body);
  const { result: { tools } } = await (await post(rpc('tools/list'))).json();
  assert.equal(tools.length, 11);
  for (const { name, inputSchema } of tools) {
    const init = await (await post(rpc('initialize', { protocolVersion: '2025-06-18' }))).json();
    assert.equal(init.result.protocolVersion, '2025-06-18');
    const notice = await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    assert.equal(notice.status, 202); assert.equal(await notice.text(), '');
    const args = Object.fromEntries(inputSchema.required.map(k => [k, 'value']));
    const result = await (await post(rpc('tools/call', { name, arguments: args }))).json();
    assert.equal(result.result.content[0].text, '{"ok":true}');
  }
  for (const args of [{ path: '/tmp' }, { mode: 'steer' }, { targetRunId: 'wrong' }]) {
    const result = await (await post(rpc('tools/call', { name: 'send_to_lead', arguments: { leadId: 'a', requestId: 'b', text: 'hi', ...args } }))).json();
    assert.equal(result.error.code, -32602);
  }
  assert.equal(calls.length, 11);
});

test('search passes literal queries, refuses unregistered stores and reserves intent space', async t => {
  const { env } = fixture(t);
  const root = path.join(env.HOME, 'workspace');
  mkdirSync(path.join(root, '.rubato'), { recursive: true });
  writeFileSync(path.join(root, '.rubato', 'rubato.jsonc'), JSON.stringify({ memory: { agent: 'my-store' } }));
  for (const workspace of [undefined, root]) {
    const result = await search('--literal', workspace, 3, { env, run: async (cmd, args, options) => {
      assert.equal(cmd, process.execPath); assert.equal(options.shell, false);
      assert.deepEqual(args.slice(1), [...(workspace ? ['--scope', 'my-store'] : ['--all']), '-k', '3', '--', '--literal']);
      return { stdout: `memory ${'x'.repeat(10000)}\n${BLOCK_HEADER}\nmatched intent` };
    } });
    assert.ok(result.length <= 8000 && result.includes('matched intent') && result.startsWith('memory'));
  }
  await assert.rejects(search('test', env.HOME, 3, { env }), /No project store/);
});

test('setup checks root proxy and actual HTTPS port before offering secret-free URLs', async () => {
  const read = port => async args => JSON.stringify(args[0] === 'status'
    ? { BackendState: 'Running', Self: { Online: true, DNSName: 'node.test.' } }
    : { Web: { 'node.test:7443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } } });
  for (const preset of ['muse', 'generic']) {
    assert.equal((await setup('id', preset, 9000, 7443, read(9001))).prompt, null);
    assert.equal((await setup('id', preset, 9000, 443, read(9000))).ready, false);
    const result = await setup('id', preset, 9000, 7443, read(9000));
    assert.equal(result.mcpUrl, 'https://node.test:7443/rubato/external-companion/id/mcp');
    assert.match(result.prompt, /X-Rubato-Signal-Token/); assert.doesNotMatch(result.prompt, /\?token=/);
  }
});
