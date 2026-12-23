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

test('authenticated notes wait quietly for the next matching ACP prompt and appear only once', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', fixture],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await reader.next()).value);
  const { url, token } = await next();
  const note = async (body, headers) => (await fetch(new URL('/note', url), {
    method: 'POST', headers: { authorization: token, ...headers }, body: JSON.stringify(body),
  })).status;
  assert.equal(await note({ text: 'bad' }, { authorization: 'wrong' }), 403);
  assert.equal(await note({ text: 'bad' }, { origin: 'https://example.com' }), 403);
  assert.equal(await note({ text: '  ' }), 400);
  assert.equal(await note({ text: 'bad', threadId: 3 }), 400);
  assert.equal(await note({ text: '한'.repeat(48_000) }), 413);
  assert.equal(await note({ text: 'first', threadId: 'a' }), 204);
  assert.equal(await note({ text: 'other', threadId: 'b' }), 204);
  assert.equal(await note({ text: 'second' }), 204);
  // An echo of this marker must be the first line: no injected wake, prompt or elicitation.
  const marker = { method: 'ping', id: 0 };
  peer.stdin.write(`${JSON.stringify(marker)}\n`);
  assert.deepEqual(await next(), marker);
  const prompt = async (id, threadId, prompt) => {
    const params = { sessionId: 'native', prompt,
      _meta: { rubato: { backgroundOrigin: { threadId, runId: `run-${id}` } } } };
    peer.stdin.write(`${JSON.stringify({ method: 'session/prompt', id, params })}\n`);
    return (await next()).params;
  };
  const blocks = [{ type: 'text', text: 'user' }, { type: 'image', data: 'AA==', mimeType: 'image/png' }];
  assert.deepEqual(await prompt(1, 'a', blocks), { sessionId: 'native', prompt: [
    { type: 'text', text: 'first' }, { type: 'text', text: 'second' }, ...blocks,
  ] });
  assert.deepEqual((await prompt(2, 'a', blocks)).prompt, blocks);
  assert.equal((await prompt(3, 'b', 'next')).prompt, 'other\n\nnext');
  assert.equal((await prompt(4, 'b', 'again')).prompt, 'again');
  const burst = Array.from({ length: 21 }, (_, index) => ({ type: 'text', text: `note ${index}` }));
  for (const entry of burst) assert.equal(await note(entry), 204);
  peer.stdin.write(`${JSON.stringify({ method: 'session/prompt', id: 5, params: { sessionId: 'native', prompt: blocks } })}\n`);
  assert.deepEqual((await next()).params.prompt, [...burst.slice(1), ...blocks]);
});

test('only the active ACP prompt supplies a private background origin; it never reaches agy', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', fixture],
    { env: { ...process.env }, stdio: ['pipe', 'pipe', 'inherit'] });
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

test('a --login run keeps going after its code arrives and the client input closes', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-login-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  // Stands in for agy's Google code exchange, which finishes after the code line and stdin close.
  const login = `let code = '';
process.stdin.on('data', chunk => { code += chunk; });
process.stdin.on('end', () => setTimeout(() => { process.stdout.write('saved ' + code.trim() + '\\n'); }, 300));`;
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', login, '--', '--login'],
    { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  let stdout = '';
  peer.stdout.on('data', chunk => { stdout += chunk; });
  peer.stdin.end('4/code-from-google\n');
  const exitCode = await new Promise(resolve => peer.once('close', resolve));
  assert.equal(stdout, 'saved 4/code-from-google\n');
  assert.equal(exitCode, 0);
});

test('the ACP bridge never adds extra servers to session opens', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-open-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const existing = { name: 'other', command: 'other', args: [], env: [] };
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', 'process.stdin.pipe(process.stdout)'],
    { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  for (const method of ['session/new', 'session/load', 'session/resume', 'session/prompt']) {
    peer.stdin.write(JSON.stringify({ id: 1, method, params: { mcpServers: [existing] } }) + '\n');
    const { params } = JSON.parse((await reader.next()).value);
    assert.deepEqual(params.mcpServers, [existing], method);
  }
  peer.stdin.end();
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

test('the ACP adapter holds the first rubato-lead prompt until rubato-tools signals ready', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-ready-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.gemini', 'config'), { recursive: true });
  await writeFile(
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { 'rubato-tools': { command: process.execPath, args: ['mcp.mjs'], disabled: false } } }),
  );
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  const peer = spawn(
    process.execPath,
    [bridge, process.execPath, '-e', fixture, '--', '--agent', 'rubato-lead'],
    { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await reader.next()).value);
  const { url, token } = await next();
  const readyUrl = new URL('/mcp-ready', url);

  let promptDelivered = false;
  const deliveredPromise = next().then((msg) => { promptDelivered = true; return msg; });
  peer.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } }) + '\n');

  await new Promise((r) => setTimeout(r, 150));
  assert.equal(promptDelivered, false, 'first prompt waits until rubato-tools finishes tools/list');
  assert.equal((await fetch(readyUrl, { method: 'POST', headers: { authorization: 'Bearer wrong' } })).status, 403);
  assert.equal(promptDelivered, false, 'unauthorized /mcp-ready does not release the gate');

  const ok = await fetch(readyUrl, { method: 'POST', headers: { authorization: token } });
  assert.equal(ok.status, 204);
  const forwarded = await deliveredPromise;
  assert.equal(forwarded.method, 'session/prompt');
  assert.equal(forwarded.id, 1);
});

test('the ACP adapter strips t3-code and leaves rubato-tools to mcp_config.json on session open', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-preload-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.gemini', 'config'), { recursive: true });
  await writeFile(
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        'rubato-tools': {
          command: '/Applications/Rubato.app/Contents/MacOS/Rubato',
          args: ['/app/agy-mcp-server.mjs'],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          disabled: false,
        },
      },
    }),
  );
  const fixture = `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      process.stdout.write(line + '\\n');
    }
  `;
  const peer = spawn(
    process.execPath,
    [bridge, process.execPath, '-e', fixture, '--', '--agent', 'rubato-lead'],
    { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  for (const [id, method] of [[1, 'session/new'], [2, 'session/load']]) {
    peer.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { cwd: home, mcpServers: [{ name: 't3-code', command: 'node', args: ['t3.mjs'], env: [] }] },
    }) + '\n');
    const opened = JSON.parse((await reader.next()).value);
    assert.deepEqual(opened.params.mcpServers, [], method);
  }
});

test('runStdioServer warms up on initialize and notifies after tools/list', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const events = [];
  const lines = [];
  output.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim()) lines.push(JSON.parse(line));
    }
  });
  const done = runStdioServer(input, output, {
    onInitialize: () => events.push('init'),
    onToolsListed: () => events.push(`listed:${lines.length}`),
    sessionTools: {
      list: async () => [{ name: 'bash', description: 'run', inputSchema: { type: 'object', properties: {} } }],
      call: async () => ({ content: [], isError: false }),
    },
  });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  input.end();
  await done;
  assert.deepEqual(events, ['init', 'listed:2']);
  assert.equal(lines[1].result.tools[0].name, 'bash');
});

test('runStdioServer waits for tools/list flush before onToolsListed and skips it on error', async () => {
  const input = new PassThrough();
  const events = [];
  let releaseWrite;
  const output = {
    write(chunk, cb) {
      const msg = JSON.parse(chunk);
      if (msg.id === 2) {
        events.push('write-start');
        releaseWrite = () => {
          events.push('write-flushed');
          cb();
        };
        return false;
      }
      cb();
      return true;
    },
  };
  const done = runStdioServer(input, output, {
    onToolsListed: () => events.push('listed'),
    sessionTools: {
      list: async () => [{ name: 'bash', description: 'run', inputSchema: { type: 'object', properties: {} } }],
      call: async () => ({ content: [], isError: false }),
    },
  });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  for (let i = 0; i < 50 && !releaseWrite; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events, ['write-start']);
  releaseWrite();
  input.end();
  await done;
  assert.deepEqual(events, ['write-start', 'write-flushed', 'listed']);

  // Error path must not fire onToolsListed.
  const errInput = new PassThrough();
  const errOutput = new PassThrough();
  let listedOnError = false;
  const errDone = runStdioServer(errInput, errOutput, {
    onToolsListed: () => { listedOnError = true; },
    sessionTools: {
      list: async () => { throw new Error('boot failed'); },
      call: async () => ({ content: [], isError: false }),
    },
  });
  errInput.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  errInput.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  errInput.end();
  await errDone;
  assert.equal(listedOnError, false);
});

test('runStdioServer executes concurrent tools/call and ping without head-of-line blocking', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const replies = [];
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
  output.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim()) replies.push(JSON.parse(line));
    }
  });
  const done = runStdioServer(input, output, {
    sessionTools: {
      list: async () => [],
      call: async (name) => {
        if (name === 'slow') {
          await slowGate;
          return { content: [{ type: 'text', text: 'slow-done' }] };
        }
        return { content: [{ type: 'text', text: 'fast-done' }] };
      },
    },
  });
  const send = (msg) => input.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  send({ id: 2, method: 'tools/call', params: { name: 'slow', arguments: {} } });
  send({ id: 3, method: 'tools/call', params: { name: 'fast', arguments: {} } });
  send({ id: 4, method: 'ping' });

  // Wait until fast tool and ping have both answered while slow is still blocked.
  for (let i = 0; i < 50 && replies.length < 3; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(replies.map((r) => r.id).sort((a, b) => a - b), [1, 3, 4]);
  releaseSlow();
  input.end();
  await done;
  assert.equal(replies.length, 4);
  assert.equal(replies.find((r) => r.id === 2).result.content[0].text, 'slow-done');
});

test('the ACP adapter queues concurrent approval forms in FIFO order instead of returning 409', { timeout: 10_000 }, async t => {
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `
    import { createInterface } from 'node:readline';
    const url = process.env.RUBATO_AGY_APPROVAL_URL;
    const token = process.env.RUBATO_AGY_APPROVAL_TOKEN;
    const submit = message => fetch(url, {
      method: 'POST',
      headers: { authorization: token },
      body: JSON.stringify({ message, requestedSchema: { type: 'object', properties: { answer: { type: 'boolean' } } } }),
    }).then(async r => ({ status: r.status, body: await r.json() }));
    for await (const line of createInterface({ input: process.stdin })) {
      const { id } = JSON.parse(line);
      const [first, second] = await Promise.all([submit('First form'), submit('Second form')]);
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { first, second } }));
      break;
    }
  `;
  const peer = spawn(process.execPath, [bridge, process.execPath, '--input-type=module', '-e', fixture], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const send = record => peer.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
  const next = async () => JSON.parse((await reader.next()).value);
  send({ id: 1, method: 'session/prompt', params: { sessionId: 'room-queue', prompt: [] } });
  const req1 = await next();
  assert.equal(req1.method, 'elicitation/create');
  send({ id: req1.id, result: { action: 'accept', content: { answer: true } } });
  const req2 = await next();
  assert.equal(req2.method, 'elicitation/create');
  assert.notEqual(req1.params.message, req2.params.message);
  send({ id: req2.id, result: { action: 'accept', content: { answer: false } } });
  const final = await next();
  assert.equal(final.result.first.status, 200);
  assert.equal(final.result.second.status, 200);
  assert.deepEqual(
    [final.result.first.body.content.answer, final.result.second.body.content.answer].sort(),
    [false, true],
  );
});

test('the ACP adapter also holds the first prompt for hashed lead/prompt snapshot agents until rubato-tools is ready', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-snap-ready-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.gemini', 'config'), { recursive: true });
  await writeFile(
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { 'rubato-tools': { command: process.execPath, args: ['mcp.mjs'], disabled: false } } }),
  );
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  for (const agentName of ['rubato-lead-0123456789abcdef', 'rubato-prompt-fedcba9876543210']) {
    const peer = spawn(
      process.execPath,
      [bridge, process.execPath, '-e', fixture, '--', '--agent', agentName],
      { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] },
    );
    t.after(() => peer.kill());
    const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await reader.next()).value);
    const { url, token } = await next();
    const readyUrl = new URL('/mcp-ready', url);

    let delivered = false;
    const deliveredPromise = next().then((msg) => { delivered = true; return msg; });
    peer.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } }) + '\n');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(delivered, false, `${agentName} must hold first prompt until /mcp-ready`);

    const ok = await fetch(readyUrl, { method: 'POST', headers: { authorization: token } });
    assert.equal(ok.status, 204);
    const forwarded = await deliveredPromise;
    assert.equal(forwarded.method, 'session/prompt');
    peer.kill();
  }
});

test('approval bridge recognizes inline YAML mcpServers: [rubato-tools] in custom agents', { timeout: 10_000 }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-inline-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.gemini', 'config', 'agents'), { recursive: true });
  await writeFile(
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { 'rubato-tools': { command: process.execPath, args: ['mcp.mjs'], disabled: false } } }),
  );
  await writeFile(
    path.join(home, '.gemini', 'config', 'agents', 'custom-inline.md'),
    '---\nname: custom-inline\nmcpServers: [rubato-tools]\n---\nHello\n',
  );
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    process.stdin.pipe(process.stdout);`;
  const peer = spawn(
    process.execPath,
    [bridge, process.execPath, '-e', fixture, '--', '--agent', 'custom-inline'],
    { env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  t.after(() => peer.kill());
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await reader.next()).value);
  const { url, token } = await next();
  const readyUrl = new URL('/mcp-ready', url);

  let delivered = false;
  const deliveredPromise = next().then((msg) => { delivered = true; return msg; });
  peer.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } }) + '\n');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(delivered, false, 'custom-inline with inline mcpServers: [rubato-tools] must wait for /mcp-ready');

  const ok = await fetch(readyUrl, { method: 'POST', headers: { authorization: token } });
  assert.equal(ok.status, 204);
  const forwarded = await deliveredPromise;
  assert.equal(forwarded.method, 'session/prompt');
  peer.kill();
});

test('native skill steering preserves client prompt IDs, denial, cancellation and window boundaries', { timeout: 10000 }, async t => {
  const { allocationConfigStamp } = await import('../../pi-runtime/features/session-link/agent-allocation.mjs');
  const home = await mkdtemp(path.join(tmpdir(), 'approval-skills-'));
  const configPath = path.join(home, 'allocation.json');
  await writeFile(configPath, JSON.stringify({ rules: [{ kind: 'note', text: 'live bridge setting' }] }));
  const bridge = fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url));
  // Pass test frames through the child as ACP events; echo real requests in envelopes.
  const fixture = `console.log(JSON.stringify({url:process.env.RUBATO_AGY_APPROVAL_URL,token:process.env.RUBATO_AGY_APPROVAL_TOKEN}));
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const wire = JSON.parse(line);
      console.log(JSON.stringify(wire.agent ?? {echo: wire}));
    });`;
  const peer = spawn(process.execPath, [bridge, process.execPath, '-e', fixture], {
    env: { ...process.env, HOME: home, RUBATO_SPEED_INDEX: '0', RUBATO_AGENT_ALLOCATION_CONFIG: configPath }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(async () => { peer.kill(); await rm(home, { recursive: true, force: true }); });
  const reader = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await reader.next()).value);
  const { url, token } = await next();
  const get = headers => fetch(new URL('/skill-reads', url), { headers: { authorization: token, ...headers } });
  const snapshot = async () => (await get()).json();
  const send = wire => peer.stdin.write(`${JSON.stringify(wire)}\n`);
  const client = async wire => { send(wire); assert.deepEqual(await next(), { echo: wire }); };
  const agent = async wire => { send({ agent: wire }); assert.deepEqual(await next(), wire); };
  const sessionId = 'active';
  const prompt = id => client({ id, method: 'session/prompt', params: { sessionId, prompt: [] } });
  const update = update => agent({ method: 'session/update', params: { sessionId, update } });
  const finish = (id, stopReason = 'end_turn') => ({ id, result: { stopReason } });
  const read = async (toolCallId, skill, status = 'completed', permission) => {
    const rawInput = { Path: `~/.gemini/config/skills/${skill}/SKILL.md` };
    await update({ sessionUpdate: 'tool_call', toolCallId, kind: 'read', ...(skill === 'dispatching' ? { rawInput } : {}) });
    if (permission) {
      await agent({ id: 90, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId }, options: [
        { kind: 'allow_once', optionId: 'ok' }, { kind: 'reject_once', optionId: 'no' },
      ] } });
      await client({ id: 90, result: { outcome: permission } });
    }
    await update({ sessionUpdate: 'tool_call_update', toolCallId, status, rawOutput: { sessionUpdate: 'agent_message_chunk' },
      ...(skill === 'model-guide' ? { rawInput } : {}) });
  };
  const guide = async id => {
    await read(id, 'model-guide');
    const { echo } = await next();
    assert.equal(echo.method, 'session/prompt');
    assert.equal(echo.params.sessionId, sessionId);
    assert.match(echo.params.prompt[0].text, /live bridge setting/);
    return echo.id;
  };
  await prompt(1);
  assert.equal((await get({ authorization: 'bad' })).status, 403);
  assert.equal((await get({ origin: 'https://example.org' })).status, 403);
  await read('denied', 'dispatching', 'completed', { outcome: 'selected', optionId: 'no' });
  await update({ sessionUpdate: 'tool_call_update', toolCallId: 'denied', kind: 'read',
    rawInput: { Path: '/skills/dispatching/SKILL.md' }, status: 'completed' });
  await read('cancel', 'model-guide', 'completed', { outcome: 'cancelled' });
  await read('bad', 'model-guide', 'failed');
  assert.deepEqual(await snapshot(), { dispatching: false, modelGuideStamp: null, windowGeneration: 0 });
  await update({ sessionUpdate: 'tool_call', toolCallId: 'in-flight', kind: 'read', rawInput: { Path: '/dispatching/SKILL.md' } });
  await prompt('interrupted');
  await agent({ id: 'interrupted', error: { code: -1, message: 'busy' } });
  assert.equal((await get()).status, 200);
  await prompt('early');
  await agent(finish('early'));
  await update({ sessionUpdate: 'tool_call_update', toolCallId: 'in-flight', status: 'completed' });
  assert.equal((await snapshot()).dispatching, true);
  await read('dispatch', 'dispatching', 'completed', { outcome: 'selected', optionId: 'ok' });
  const first = await guide('guide1');
  assert.equal((await snapshot()).modelGuideStamp, null);
  send({ agent: finish(1) });
  const second = await guide('guide2');
  send({ agent: finish(first) });
  await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'continued' } });
  assert.deepEqual(await snapshot(), { dispatching: true, modelGuideStamp: allocationConfigStamp({ configPath }), windowGeneration: 0 });
  await prompt('user-steer');
  const nestedResult = { stopReason: 'end_turn', data: { sessionUpdate: 'agent_message_chunk' } };
  send({ agent: { id: second, result: nestedResult } });
  assert.deepEqual(await next(), { id: 1, result: nestedResult });
  await update({ sessionUpdate: 'compaction_update' });
  assert.deepEqual(await snapshot(), { dispatching: false, modelGuideStamp: null, windowGeneration: 1 });
  const rejected = await guide('guide3');
  send({ agent: finish('user-steer') });
  const error = { code: -1, message: 'rejected' };
  send({ agent: { id: rejected, error } });
  assert.deepEqual(await next(), { id: 'user-steer', error });
  await prompt(3);
  assert.equal((await snapshot()).modelGuideStamp, null);
  const cancelled = await guide('guide4');
  await client({ method: 'session/cancel', params: { sessionId } });
  send({ agent: finish(3) });
  send({ agent: finish(cancelled, 'cancelled') });
  assert.deepEqual(await next(), finish(3, 'cancelled'));
  await prompt(4);
  assert.equal((await snapshot()).modelGuideStamp, null);
  await update({ sessionUpdate: 'compaction' });
  assert.equal((await snapshot()).windowGeneration, 2);
  const unabsorbed = await guide('guide5');
  send({ agent: { id: unabsorbed, error } });
  await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'still running' } });
  assert.equal((await snapshot()).modelGuideStamp, null);
  const older = await guide('older');
  send({ agent: finish(4) });
  await prompt(5);
  await writeFile(configPath, JSON.stringify({ rules: [{ kind: 'note', text: 'new live bridge setting' }] }));
  const newer = await guide('newer');
  send({ agent: finish(5) });
  send({ agent: finish(older, 'cancelled') });
  assert.deepEqual(await next(), finish(4, 'cancelled'));
  assert.equal((await snapshot()).modelGuideStamp, allocationConfigStamp({ configPath }));
  send({ agent: finish(newer) });
  assert.deepEqual(await next(), finish(5));

  await prompt(6);
  await update({ sessionUpdate: 'compaction' });
  const hold = id => agent({ id, method: 'session/request_permission', params: { sessionId,
    toolCall: { toolCallId: `parallel-${id}`, name: 'read_file', kind: 'read', rawInput: { Path: '/screen.png' } },
    options: [{ kind: 'allow_once', optionId: 'ok' }] } });
  const answer = id => client({ id, result: { outcome: { outcome: 'selected', optionId: 'ok' } } });
  await hold(91);
  await hold(92);
  await read('parallel-guide', 'model-guide');
  await answer(92);
  await answer(91);
  const { echo: live } = await next();
  assert.match(live.params.prompt[0].text, /live bridge setting/);
  const busy = { code: -1, message: "Can't add this prompt to session active: the running prompt is waiting for a permission or question answer" };
  send({ agent: { id: live.id, error: busy } });
  await hold(93);
  assert.equal((await snapshot()).modelGuideStamp, null);
  send({ id: 7, method: 'session/prompt', params: { sessionId, prompt: [] } });
  await answer(93);
  assert.equal((await next()).echo.id, 7);
  await agent(finish(6));
  await agent(finish(7));

  await prompt(8);
  await hold(94);
  await read('cancel-before-flush', 'model-guide');
  send({ id: 9, method: 'session/prompt', params: { sessionId, prompt: [] } });
  send({ method: 'session/cancel', params: { sessionId } });
  assert.deepEqual(await next(), { jsonrpc: '2.0', ...finish(9, 'cancelled') });
  assert.equal((await next()).echo.method, 'session/cancel');
  await answer(94);
  await agent(finish(8, 'cancelled'));
  await prompt(10);
  await hold(95);
  await read('parallel-a', 'model-guide');
  await read('parallel-b', 'model-guide');
  await answer(95);
  const firstLive = (await next()).echo.id;
  const secondLive = (await next()).echo.id;
  send({ agent: { id: firstLive, error: busy } });
  send({ agent: { id: secondLive, error: busy } });
  await agent(finish(10));
  await prompt(11);
  const late = await guide('late-rejection');
  send({ agent: finish(11) });
  send({ agent: { id: late, error: busy } });
  assert.deepEqual(await next(), finish(11));
  await prompt(12);
  assert.equal((await snapshot()).modelGuideStamp, null);
  await agent(finish(12));
});
