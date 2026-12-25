import http from 'node:http';
import { createInterface } from 'node:readline';

// AGY's stdio child knows only its local capability, never how to find a Rubato session.
const url = new URL(process.env.RUBATO_SESSION_MCP_URL || '');
const authorization = process.env.RUBATO_SESSION_MCP_BEARER || '';
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp' ||
    !authorization.startsWith('Bearer ')) throw new Error('Missing local Rubato MCP capability');

// Use node:http with timeout: 0 instead of fetch (undici's 300s headersTimeout would abort
// long-running tools or open user-input/approval dialogs).
const inFlight = new Set();
const inFlightById = new Map();
const cancelledIds = new Set();
const pendingTasks = new Set();

function postJson(body, id) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      timeout: 0,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        authorization,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    inFlight.add(req);
    if (id !== undefined) inFlightById.set(id, req);
    req.on('close', () => {
      inFlight.delete(req);
      if (id !== undefined && inFlightById.get(id) === req) inFlightById.delete(id);
    });
    req.end(body);
  });
}

// A client may write its requests and close stdin while it still reads the answers, so the end of
// stdin alone ends nothing. Once AGY itself is gone (this process was orphaned) no answer can reach
// it: drop the requests still waiting (the engine sees them close) so this process ends with AGY
// instead of with its slowest tool.
const parent = process.ppid;
const parentGone = () => {
  if (process.ppid !== parent) return true;
  try { process.kill(parent, 0); return false; } catch (error) { return error?.code !== 'EPERM'; }
};
let closed = false;
let initDone = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.once('close', () => {
  const watch = setInterval(() => {
    if (!parentGone()) return;
    clearInterval(watch);
    closed = true;
    for (const req of inFlight) req.destroy();
  }, 250);
  watch.unref();
});
for await (const line of lines) {
  if (closed) break;
  if (!line.trim()) continue;
  let parsed;
  try { parsed = JSON.parse(line); } catch { parsed = undefined; }
  if (parsed?.method === 'notifications/cancelled') {
    const requestId = parsed.params?.requestId;
    if (requestId !== undefined) {
      const req = inFlightById.get(requestId);
      if (req) {
        cancelledIds.add(requestId);
        req.destroy();
      }
    }
    continue;
  }
  const id = parsed?.id;
  const isInit = parsed?.method === 'initialize';
  const waitForInit = initDone;
  // Dispatch concurrently so a slow or timed-out tool call never head-of-line blocks
  // cancellations or subsequent MCP tool calls on the same session.
  const task = (async () => {
    try {
      if (!isInit) await waitForInit;
      if (closed) return;
      const response = await postJson(line, id);
      if (id !== undefined && cancelledIds.delete(id)) return;
      if (response.status === 202) return;
      if (response.status < 200 || response.status >= 300) throw new Error('Rubato session MCP is unavailable');
      if (!closed) process.stdout.write(`${JSON.stringify(JSON.parse(response.body))}\n`);
    } catch {
      if (id !== undefined && cancelledIds.delete(id)) return;
      if (id !== undefined && !closed) process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0', id, error: { code: -32000, message: 'Rubato session MCP is unavailable' },
      })}\n`);
    }
  })();
  if (isInit) initDone = task;
  pendingTasks.add(task);
  task.finally(() => pendingTasks.delete(task));
}
await Promise.allSettled([...pendingTasks]);
