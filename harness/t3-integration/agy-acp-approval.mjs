// Official AGY keeps the model and tool execution. This stdio adapter gives its
// Rubato MCP child a way to ask the existing ACP client's user-input handler.
import { spawn } from 'node:child_process';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { validExternalOrigin } from '../pi-server/src/external-follow.mjs';
import { createSpeedIndexStore, resolveSpeedIndexAgentDir } from '../rubato-pi/src/speed-index-store.mjs';
import { createAgySpeedTracker, defaultAgySpeedStateDir } from './src/agy-speed.mjs';

const SESSION_OPEN_METHODS = new Set(['session/new', 'session/load', 'session/resume']);
const RUBATO_LEAD_AGENT = 'rubato-lead';
const RUBATO_TOOLS_NAME = 'rubato-tools';

function argValue(args, flag) {
  const eq = `${flag}=`;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && typeof args[i + 1] === 'string') return args[i + 1];
    if (typeof args[i] === 'string' && args[i].startsWith(eq)) return args[i].slice(eq.length);
  }
  return undefined;
}

async function agentUsesRubatoTools(agent, geminiDir, home) {
  if (!agent) return false;
  if (agent === RUBATO_LEAD_AGENT || agent.startsWith('rubato-lead-') || agent.startsWith('rubato-prompt-')) {
    return true;
  }
  const candidates = [path.join(geminiDir, 'config', 'agents', `${agent}.md`)];
  const defaultAgents = path.join(home, '.gemini', 'config', 'agents', `${agent}.md`);
  if (defaultAgents !== candidates[0]) candidates.push(defaultAgents);
  for (const file of candidates) {
    try {
      const raw = await readFile(file, 'utf8');
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
      if (!match) continue;
      const fm = match[1];
      if (
        /^\s*inheritMcp:\s*true\b/m.test(fm)
        || /^\s*-\s*(?:name:\s*)?(?:'rubato-tools'|"rubato-tools"|rubato-tools(?![\w-]))/m.test(fm)
        || /^\s*mcpServers:\s*\[[^\]]*(?:'rubato-tools'|"rubato-tools"|(?<![\w-])rubato-tools(?![\w-]))[^\]]*\]/m.test(fm)
      ) {
        return true;
      }
      return false;
    } catch { /* try next candidate */ }
  }
  return false;
}

async function readRubatoToolsMcp(args, home) {
  const agent = argValue(args, '--agent');
  const geminiDir = argValue(args, '--gemini-dir') || path.join(home, '.gemini');
  if (!(await agentUsesRubatoTools(agent, geminiDir, home))) return undefined;
  try {
    const raw = await readFile(path.join(geminiDir, 'config', 'mcp_config.json'), 'utf8');
    const entry = JSON.parse(raw)?.mcpServers?.[RUBATO_TOOLS_NAME];
    if (!entry || typeof entry !== 'object' || entry.disabled === true) return undefined;
    if (typeof entry.command !== 'string' || !entry.command.trim()) return undefined;
    const entryArgs = Array.isArray(entry.args) ? entry.args.filter((item) => typeof item === 'string') : [];
    const entryEnv = entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)
      ? Object.entries(entry.env)
          .filter(([, value]) => typeof value === 'string')
          .map(([name, value]) => ({ name, value }))
      : [];
    return { name: RUBATO_TOOLS_NAME, command: entry.command, args: entryArgs, env: entryEnv };
  } catch {
    return undefined;
  }
}

export async function runAgyApprovalBridge(command, args, { input = process.stdin, output = process.stdout,
  env = process.env, mcpReadyTimeoutMs = 20_000, mcpSettleMs = 300 } = {}) {
  const home = env.HOME || homedir();
  const rubatoTools = await readRubatoToolsMcp(args, home);
  const waitMcp = Boolean(rubatoTools);
  const token = `Bearer ${randomUUID()}${randomUUID()}`;
  const prefix = `rubato-local-${randomUUID()}-`;
  let sequence = 0, child;
  let mcpReady = !waitMcp, mcpSettleTimer, resolveMcpReady;
  const mcpReadyPromise = mcpReady ? Promise.resolve() : new Promise((resolve) => { resolveMcpReady = resolve; });
  const finishMcpReady = (settle = 0) => {
    if (mcpReady) return;
    mcpReady = true;
    if (settle > 0) {
      mcpSettleTimer = setTimeout(() => { mcpSettleTimer = undefined; resolveMcpReady?.(); }, settle);
      mcpSettleTimer.unref?.();
    } else {
      resolveMcpReady?.();
    }
  };
  const releaseMcpWait = () => {
    clearTimeout(mcpSettleTimer);
    mcpSettleTimer = undefined;
    mcpReady = true;
    resolveMcpReady?.();
  };
  const pending = new Map(), turnIds = new Map(), origins = new Map();
  const formQueue = [];
  let notes = [];
  const write = (stream, value) => stream.write(`${JSON.stringify(value)}\n`);
  const startForm = (entry) => {
    const { turnId, sessionId, message, requestedSchema, res } = entry;
    if (res.destroyed) return;
    if (turnIds.get(turnId) !== sessionId) {
      res.writeHead(409);
      res.end();
      return;
    }
    const id = `${prefix}${++sequence}`;
    const finish = (result = { action: 'cancel' }) => {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      if (!res.destroyed) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      }
      drainFormQueue();
    };
    const timer = setTimeout(finish, 120_000);
    pending.set(id, { finish, turnId });
    res.once('close', () => finish());
    write(output, { jsonrpc: '2.0', id, method: 'elicitation/create',
      params: { mode: 'form', sessionId, message, requestedSchema } });
  };
  const drainFormQueue = () => {
    while (pending.size === 0 && formQueue.length > 0) {
      startForm(formQueue.shift());
    }
  };
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    const reject = (status) => { res.writeHead(status); res.end(); };
    const candidate = Buffer.from(auth);
    const expected = Buffer.from(token);
    if (req.headers.origin ||
        candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return reject(403);
    if (req.url === '/mcp-ready' && req.method === 'POST') {
      finishMcpReady(mcpSettleMs);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/origin' && req.method === 'GET') {
      if (turnIds.size !== 1) return reject(409);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(origins.get(turnIds.keys().next().value) ?? null));
      return;
    }
    const isNote = req.url === '/note';
    if ((!isNote && req.url !== '/form') || req.method !== 'POST') return reject(403);
    if (!isNote && turnIds.size !== 1) return reject(409);
    const [turnId, sessionId] = turnIds.entries().next().value ?? [];
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 128 * 1024) return reject(413);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (isNote) {
        const { text, threadId } = body;
        if (typeof text !== 'string' || !text.trim() ||
            (threadId !== undefined && (typeof threadId !== 'string' || !threadId.trim()))) return reject(400);
        notes.push({ text, threadId });
        if (notes.length > 20) notes.shift();
        res.writeHead(204).end();
        return;
      }
      const { message, requestedSchema } = body;
      if (typeof message !== 'string' || !message.trim() || message.length > 32_768 ||
          requestedSchema?.type !== 'object' || !requestedSchema.properties?.answer) return reject(400);
      if (turnIds.get(turnId) !== sessionId) return reject(409);
      const entry = { turnId, sessionId, message, requestedSchema, res };
      if (pending.size > 0) {
        formQueue.push(entry);
        res.once('close', () => {
          const idx = formQueue.indexOf(entry);
          if (idx !== -1) formQueue.splice(idx, 1);
        });
        return;
      }
      startForm(entry);
    } catch { reject(400); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...env,
      RUBATO_AGY_APPROVAL_URL: `http://127.0.0.1:${server.address().port}/form`, RUBATO_AGY_APPROVAL_TOKEN: token } });
    child.stdin.on('error', () => {});
    child.once('exit', releaseMcpWait);
    child.once('error', releaseMcpWait);
    const speed = env.RUBATO_SPEED_INDEX !== '0' && !process.env.NODE_TEST_CONTEXT
      ? createAgySpeedTracker({
          store: createSpeedIndexStore({
            agentDir: resolveSpeedIndexAgentDir(env, env.HOME || homedir())
              ?? path.join(env.HOME || homedir(), '.rubato-pi', 'agent'),
            autostartProbes: false,
            probesEnabled: false,
          }),
          stateDir: defaultAgySpeedStateDir(env, env.HOME || homedir()),
        })
      : null;
    const clientLines = createInterface({ input });
    const agentLines = createInterface({ input: child.stdout });
    const cancel = (turnId) => {
      turnIds.delete(turnId);
      origins.delete(turnId);
      for (let i = formQueue.length - 1; i >= 0; i -= 1) {
        if (formQueue[i].turnId === turnId) {
          const [dropped] = formQueue.splice(i, 1);
          if (!dropped.res.destroyed) {
            dropped.res.writeHead(200, { 'content-type': 'application/json' });
            dropped.res.end(JSON.stringify({ action: 'cancel' }));
          }
        }
      }
      for (const request of pending.values()) if (request.turnId === turnId) request.finish();
    };
    const forward = async (line) => {
      let wire;
      try { wire = JSON.parse(line); } catch { child.stdin.write(`${line}\n`); return; }
      if (!wire.method && typeof wire.id === 'string' && wire.id.startsWith(prefix)) {
        pending.get(wire.id)?.finish(wire.result);
        return;
      }
      // Strip T3 Code's built-in MCP server; Rubato's own servers come from mcp_config.json only.
      // agy drops session-supplied servers on session/new but attaches them on load (with every tool,
      // first in the list), so passing them here changed the request's tool prefix and broke the cache.
      if (SESSION_OPEN_METHODS.has(wire.method) && Array.isArray(wire.params?.mcpServers)) {
        const next = wire.params.mcpServers.filter(server => server?.name !== 't3-code');
        if (next.length !== wire.params.mcpServers.length) {
          wire.params.mcpServers = next;
          line = JSON.stringify(wire);
        }
      }
      speed?.fromClient(wire);
      if (wire.method === 'session/prompt' && typeof wire.params?.sessionId === 'string') {
        if (waitMcp) {
          if (!mcpReady) {
            let timer;
            await Promise.race([
              mcpReadyPromise,
              new Promise((resolve) => { timer = setTimeout(resolve, mcpReadyTimeoutMs); timer.unref?.(); }),
            ]);
            clearTimeout(timer);
          } else {
            await mcpReadyPromise;
          }
        }
        turnIds.set(wire.id, wire.params.sessionId);
        const meta = wire.params._meta?.rubato;
        const origin = meta?.backgroundOrigin;
        if (validExternalOrigin(origin)) origins.set(wire.id, { threadId: origin.threadId, runId: origin.runId });
        // A note must never start or steer a turn. Only piggyback on a real client prompt.
        const { prompt } = wire.params;
        const queued = [];
        if (notes.length && (Array.isArray(prompt) || typeof prompt === 'string')) {
          notes = notes.filter(({ text, threadId }) => {
            if (threadId && origin?.threadId && threadId !== origin.threadId) return true;
            queued.push(text);
            return false;
          });
          if (queued.length) {
            wire.params.prompt = Array.isArray(prompt)
              ? [...queued.map(text => ({ type: 'text', text })), ...prompt]
              : [...queued, prompt].join('\n\n');
          }
        }
        if (meta && Object.hasOwn(meta, 'backgroundOrigin')) {
          delete meta.backgroundOrigin;
          if (!Object.keys(meta).length) delete wire.params._meta.rubato;
          if (!Object.keys(wire.params._meta).length) delete wire.params._meta;
        }
        if (queued.length || origin !== undefined) line = JSON.stringify(wire);
      } else if (wire.method === 'session/cancel') {
        for (const [id, sid] of turnIds) if (sid === wire.params?.sessionId) cancel(id);
      }
      child.stdin.write(`${line}\n`);
    };
    // A cut or fork answers agy before the client's message goes on, so client messages keep their order.
    let forwarding = Promise.resolve();
    clientLines.on('line', line => {
      if (!mcpReady && line.includes('session/cancel')) releaseMcpWait();
      forwarding = forwarding.then(() => forward(line)).catch(() => {});
    });
    const deliver = async (line) => {
      // Fast-path streaming notifications (e.g. session/update) when speed tracking is inactive
      // and no turn response can match, avoiding per-chunk JSON.parse overhead.
      if (!speed && (turnIds.size === 0 || line.includes('"method":"session/update"'))) {
        output.write(`${line}\n`);
        return;
      }
      let wire;
      try {
        wire = JSON.parse(line);
      } catch {}
      if (wire) {
        speed?.fromAgent(wire);
        if (!wire.method && turnIds.has(wire.id)) cancel(wire.id);
      }
      output.write(`${line}\n`);
    };
    // A reply's end can wait on its saved batches, so agy messages keep their order behind it.
    // The bridge's own answers from agy settle at once: a cut waiting on them holds client lines, not these.
    let delivering = Promise.resolve();
    agentLines.on('line', line => { delivering = delivering.then(() => deliver(line)).catch(() => {}); });
    clientLines.once('close', () => {
      releaseMcpWait();
      // `--login` gets its code as the last line and then exchanges it with Google; stopping it on
      // that close lost every sign-in. Only an ACP session is stopped when its client goes away.
      forwarding.finally(() => { child.stdin.end(); if (!args.includes('--login')) child.kill(); });
    });
    const stop = () => child.kill();
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    try {
      return await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code) => resolve(code ?? 1));
      });
    } finally {
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
      clientLines.close();
      agentLines.close();
    }
  } finally {
    releaseMcpWait();
    while (formQueue.length > 0) {
      const dropped = formQueue.shift();
      if (!dropped.res.destroyed) {
        dropped.res.writeHead(200, { 'content-type': 'application/json' });
        dropped.res.end(JSON.stringify({ action: 'cancel' }));
      }
    }
    for (const request of pending.values()) request.finish();
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , command, ...args] = process.argv;
  process.exitCode = await runAgyApprovalBridge(command, args);
}
