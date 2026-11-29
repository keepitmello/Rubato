import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { handleMcpRequest, runStdioServer } from '../agy-mcp-server.mjs';
import { createAgyToolUi, readAgyOrigin } from '../agy-native-tools.mjs';
import { fileURLToPath } from 'node:url';

test('only the active ACP prompt supplies a private background origin; it never reaches agy', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', fixture],
    { env: { ...process.env, RUBATO_AGY_NATIVE_DIR: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await reader.next()).value);
  const { url, token } = await next();
  const env = { RUBATO_AGY_APPROVAL_URL: url, RUBATO_AGY_APPROVAL_TOKEN: token };
  const endpoint = new URL('/origin', url);
  assert.equal((await fetch(endpoint, { headers: { authorization: 'wrong' } })).status, 403);
  await assert.rejects(readAgyOrigin(env), /active|409/);
  const origin = { threadId: 'parent', runId: 'run-1' };
  peer.stdin.write(JSON.stringify({ id: 1, method: 'session/prompt', params: {
    sessionId: 'native', prompt: [], _meta: { other: true, rubato: { backgroundOrigin: origin, keep: 'yes' } },
  } }) + '\n');
  const forwarded = await next();
  assert.deepEqual(forwarded.params._meta, { other: true, rubato: { keep: 'yes' } });
  assert.deepEqual(await readAgyOrigin(env), origin);
  peer.stdin.write(JSON.stringify({ method: 'session/cancel', params: { sessionId: 'native' } }) + '\n');
  await next();
  await assert.rejects(readAgyOrigin(env), /active|409/);
  const prompt = id => peer.stdin.write(JSON.stringify({ id, method: 'session/prompt',
    params: { sessionId: 'native', prompt: [], _meta: { rubato: { backgroundOrigin: origin } } } }) + '\n');
  prompt(2);
  await next();
  prompt(3);
  await next();
  await assert.rejects(readAgyOrigin(env), /active|409/, 'overlapping prompts never guess the parent');
  peer.stdin.write(JSON.stringify({ id: 2, result: { stopReason: 'end_turn' } }) + '\n');
  await next();
  assert.deepEqual(await readAgyOrigin(env), origin);
  peer.stdin.write(JSON.stringify({ id: 3, result: { stopReason: 'end_turn' } }) + '\n');
  await next();
  await assert.rejects(readAgyOrigin(env), /active|409/, 'a finished prompt cannot bind later work');
  assert.equal(await readAgyOrigin({}), null, 'standalone clients do not promise an app wake');
});

test('the ACP bridge adds only the locally installed exploration server to session opens', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-fast-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, '.rubato', 'local', 'agy-fast');
  await mkdir(dir, { recursive: true });
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const existing = { name: 'other', command: 'other', args: [], env: [] };
  for (const installed of [false, true]) {
    if (installed) await writeFile(path.join(dir, 'node-path'), process.execPath);
    const peer = spawn(process.execPath, [bridge, process.execPath, '-e', 'process.stdin.pipe(process.stdout)'],
      { env: { ...process.env, HOME: home, RUBATO_AGY_NATIVE_DIR: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => peer.kill());
    const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
    for (const method of ['session/new', 'session/load', 'session/resume', 'session/fork', 'session/prompt']) {
      peer.stdin.write(JSON.stringify({ id: 1, method, params: { mcpServers: [existing] } }) + '\n');
      const { params } = JSON.parse((await reader.next()).value);
      assert.deepEqual(params.mcpServers, installed && method !== 'session/prompt' ? [existing, {
        name: 'agy_fast', command: process.execPath,
        args: [path.join(dir, 'mcp-server.mjs'), '--tools=batch_search,quick_outline,read_slices'], env: [],
      }] : [existing]);
    }
    peer.stdin.end();
  }
});

test('actual stdio round-trip resumes only the matching, explicitly accepted form', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const reader = createInterface({ input: output })[Symbol.asyncIterator]();
  const send = record => input.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
  const next = async () => JSON.parse((await reader.next()).value);
  const session = new AbortController();
  let writes = 0;
  const server = runStdioServer(input, output, {}, async (message, opts) => {
    if (message.method !== 'tools/call') return handleMcpRequest(message, opts);
    const approved = await createAgyToolUi({}, opts.elicit, session.signal)
      .confirm('Permission required', 'Write a fixture file', { signal: opts.signal });
    if (approved) writes++;
    return { jsonrpc: '2.0', id: message.id, result: { approved } };
  });
  send({ method: 'initialize', id: 1, params: { capabilities: { elicitation: { form: {} } } } });
  assert.equal((await next()).id, 1);
  for (const [id, action, answer, expected] of [
    [2, 'accept', true, true], [3, 'accept', 'true', false], [4, 'decline', true, false],
  ]) {
    send({ method: 'tools/call', id });
    const form = await next();
    assert.equal(form.method, 'elicitation/create');
    assert.match(form.params.message, /Write a fixture file/);
    send({ id: form.id, result: { action, content: { answer } } });
    assert.deepEqual((await next()).result, { approved: expected });
  }
  send({ method: 'tools/call', id: 5 });
  const fifth = await next();
  send({ method: 'notifications/cancelled', params: { requestId: 5 } });
  assert.equal((await next()).params.requestId, fifth.id);
  send({ id: fifth.id, result: { action: 'accept', content: { answer: true } } });
  send({ method: 'ping', id: 6 });
  assert.equal((await next()).id, 6);
  assert.equal(writes, 1);
  input.end();
  await server;
  output.end();
});

test('the ACP adapter binds approval to the active session and rejects a wrong token', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `
    import { createInterface } from 'node:readline';
    const url = process.env.RUBATO_AGY_APPROVAL_URL;
    const token = process.env.RUBATO_AGY_APPROVAL_TOKEN;
    const submit = bearer => fetch(url, {method:'POST', headers:{authorization:bearer}, body:JSON.stringify({
      message:'Approve temporary fixture', requestedSchema:{type:'object', properties:{answer:{type:'boolean'}}}
    })});
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method} = JSON.parse(line);
      const denied = await submit('Bearer invalid');
      const granted = await submit(token);
      console.log(JSON.stringify({jsonrpc:'2.0', id, result:{
        wrongToken:denied.status, result:await granted.json()
      }}));
      break;
    }
  `;
  const peer = spawn(process.execPath, [bridge, process.execPath, '--input-type=module', '-e', fixture], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const send = record => peer.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
  const next = async () => JSON.parse((await reader.next()).value);
  send({ id: 1, method: 'session/prompt', params: { sessionId: 'room-fixture', prompt: [] } });
  const request = await next();
  assert.equal(request.method, 'elicitation/create');
  assert.equal(request.params.sessionId, 'room-fixture');
  assert.equal(request.params.message, 'Approve temporary fixture');
  send({ id: request.id, result: { action: 'accept', content: { answer: true } } });
  assert.deepEqual(await next(), { jsonrpc: '2.0', id: 1, result: {
    wrongToken: 403, result: { action: 'accept', content: { answer: true } },
  } });
});
