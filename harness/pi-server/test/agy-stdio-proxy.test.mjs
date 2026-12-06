import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PROXY = fileURLToPath(new URL('../src/agy-stdio-proxy.mjs', import.meta.url));

test('the proxy ends with AGY: closing stdin drops a request still waiting on the engine', async (t) => {
  let received;
  const arrived = new Promise((resolve) => { received = resolve; });
  let aborted = false;
  const server = createServer((req) => { req.resume(); req.on('close', () => { aborted = true; }); received(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const child = spawn(process.execPath, [PROXY], {
    env: { ...process.env, RUBATO_SESSION_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`, RUBATO_SESSION_MCP_BEARER: 'Bearer test' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  const exited = new Promise((resolve) => child.once('close', resolve));
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  await arrived;
  child.stdin.end();
  const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('alive'), 3000))]);
  assert.notEqual(code, 'alive', 'the proxy exited without waiting for the answer');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(aborted, true, 'the engine saw the request close');
});
