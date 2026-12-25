import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PROXY = fileURLToPath(new URL('../src/agy-stdio-proxy.mjs', import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function engine(t, answerAfterMs) {
  let received;
  const arrived = new Promise((resolve) => { received = resolve; });
  const state = { aborted: false, arrived };
  const server = createServer((req, res) => {
    req.resume();
    res.on('close', () => { if (!res.writableFinished) state.aborted = true; });
    received();
    if (answerAfterMs !== undefined) setTimeout(() => res.end('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}'), answerAfterMs);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  state.env = { ...process.env, RUBATO_SESSION_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`, RUBATO_SESSION_MCP_BEARER: 'Bearer test' };
  return state;
}
const REQUEST = '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n';

test('a client that writes its request and closes stdin still gets the answer', async (t) => {
  const link = await engine(t, 200);
  const child = spawn(process.execPath, [PROXY], { env: link.env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const exited = new Promise((resolve) => child.once('close', resolve));
  child.stdin.end(REQUEST);
  assert.equal(await exited, 0);
  assert.match(out, /"ok":true/);
  assert.equal(link.aborted, false);
});

test('the proxy ends with AGY: once its parent is gone it drops a request still waiting on the engine', async (t) => {
  const link = await engine(t);
  // A stand-in for AGY that starts the proxy on its own stdin and then dies.
  const agy = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const proxy = spawn(process.execPath, [${JSON.stringify(PROXY)}], { stdio: ['inherit', 'ignore', 'inherit'] });
    console.log(proxy.pid);
    setInterval(() => {}, 1000);`], { env: link.env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => agy.kill('SIGKILL'));
  const pid = Number(await new Promise((resolve) => agy.stdout.once('data', (chunk) => resolve(String(chunk).trim()))));
  t.after(() => { if (alive(pid)) process.kill(pid, 'SIGKILL'); });
  agy.stdin.write(REQUEST);
  await link.arrived;
  agy.kill('SIGKILL');
  agy.stdin.end();
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(100);
  assert.equal(alive(pid), false, 'the proxy exited without waiting for the answer');
  assert.equal(link.aborted, true, 'the engine saw the request close');
});

test('concurrent requests do not head-of-line block and notifications/cancelled aborts an in-flight call', async (t) => {
  const aborted = [];
  let slowSeen;
  const slowArrived = new Promise((resolve) => { slowSeen = resolve; });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.on('close', () => { if (!res.writableFinished) aborted.push(body.id); });
    if (body.id === 1) {
      slowSeen();
      return; // intentionally hangs until cancelled
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { fast: body.id } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { ...process.env, RUBATO_SESSION_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`, RUBATO_SESSION_MCP_BEARER: 'Bearer test' };
  const child = spawn(process.execPath, [PROXY], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());

  const lines = [];
  let buf = '';
  const waitForLine = (count) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${count} lines; got ${JSON.stringify(lines)}`)), 3000);
    const check = () => {
      if (lines.length >= count) { clearTimeout(timer); resolve(); }
      else setTimeout(check, 20);
    };
    check();
  });
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });

  // Request 1 hangs, request 2 arrives right behind it and must answer immediately without blocking.
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  await slowArrived;
  child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/call"}\n');
  await waitForLine(1);
  assert.deepEqual(lines[0], { jsonrpc: '2.0', id: 2, result: { fast: 2 } });

  // Cancel request 1, then send request 3: engine must see request 1 abort and proxy must emit no response for id 1.
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}\n');
  child.stdin.write('{"jsonrpc":"2.0","id":3,"method":"tools/call"}\n');
  await waitForLine(2);
  assert.deepEqual(lines[1], { jsonrpc: '2.0', id: 3, result: { fast: 3 } });
  for (let i = 0; i < 20 && !aborted.includes(1); i++) await sleep(20);
  assert.deepEqual(aborted, [1]);
  child.stdin.end();
  const exited = new Promise((resolve) => child.once('close', resolve));
  assert.equal(await exited, 0);
  assert.equal(lines.some((entry) => entry.id === 1), false, 'cancelled request emits no response or error');
});
