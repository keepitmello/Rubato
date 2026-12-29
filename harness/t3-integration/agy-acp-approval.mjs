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
import { allocationConfigStamp, readAllocation, readCachedQuotaLine, renderLiveAllocationForModelGuide } from '../pi-runtime/features/session-link/agent-allocation.mjs';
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
  env = process.env, platform = process.platform, mcpReadyTimeoutMs = 20_000, mcpSettleMs = 300 } = {}) {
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
  // One MCP connection has no session selector. Never expose an ambiguous session.
  const windows = new Map(), permissions = new Map(), prompts = new Map(), active = new Map();
  const waiting = new Map();
  const blocked = sid => [...permissions.values()].some(request => request.sid === sid);
  const defer = (sid, dispatch) => {
    if (!waiting.has(sid)) waiting.set(sid, []);
    waiting.get(sid).push(dispatch);
  };
  const drain = (sid, ready) => {
    const queue = waiting.get(sid);
    waiting.delete(sid);
    for (const dispatch of queue ?? []) dispatch(ready);
  };
  let generation = 0;
  const newWindow = () => ({ dispatching: false, modelGuideStamp: null, windowGeneration: generation++, reads: new Map() });
  const clearReads = sid => {
    drain(sid, false);
    windows.get(sid)?.reads.clear();
    for (const [id, request] of permissions) if (request.sid === sid) permissions.delete(id);
  };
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
    if (req.headers.origin !== undefined ||
        candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return reject(403);
    if (req.url === '/mcp-ready' && req.method === 'POST') {
      finishMcpReady(mcpSettleMs);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/skill-reads' && req.method === 'GET') {
      if (active.size !== 1) return reject(409);
      const { dispatching, modelGuideStamp, windowGeneration } = windows.get(active.keys().next().value);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ dispatching, modelGuideStamp, windowGeneration }));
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
    const headlessLinux = platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
    const childEnv = {
      ...env,
      ...(headlessLinux ? {
        AGY_ACP_FORCE_FILE_STORAGE: env.AGY_ACP_FORCE_FILE_STORAGE ?? '1',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1',
        SSH_CONNECTION: env.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 0',
      } : {}),
      RUBATO_AGY_APPROVAL_URL: `http://127.0.0.1:${server.address().port}/form`, RUBATO_AGY_APPROVAL_TOKEN: token,
    };
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: childEnv });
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
    const observe = ({ method, params, id }) => {
      const sid = params?.sessionId;
      const window = windows.get(sid);
      if (!window) return;
      const update = params.update;
      if (method === 'session/update' && ['compaction', 'compaction_update'].includes(update?.sessionUpdate)) {
        const next = newWindow();
        for (const key of window.reads.keys()) next.reads.set(key, { finished: true });
        windows.set(sid, next);
        return;
      }
      const prompt = active.get(sid);
      if (!prompt) return;
      const permission = method === 'session/request_permission';
      if (permission) permissions.set(id, { sid });
      if (!permission && (method !== 'session/update' || !['tool_call', 'tool_call_update'].includes(update?.sessionUpdate))) return;
      const call = permission ? params.toolCall : update;
      const key = call?.toolCallId;
      if (typeof key !== 'string' || !key) return;
      const entry = window.reads.get(key) ?? {};
      if (entry.finished) return;
      if (permission) {
        // Pending, cancelled and unknown options all fail closed.
        entry.pending = (entry.pending ?? 0) + 1;
        const allowed = (Array.isArray(params.options) ? params.options : []).filter(o => ['allow_once', 'allow_always'].includes(o?.optionKind ?? o?.kind))
          .map(o => o.optionId).filter(value => typeof value === 'string' && value);
        permissions.set(id, { sid, entry, allowed });
        window.reads.set(key, entry);
        return;
      }
      if (call.kind === 'read') entry.read = true;
      if (typeof call.rawInput?.Path === 'string') entry.path = call.rawInput.Path;
      if (!['completed', 'failed', 'cancelled'].includes(call.status)) {
        if (entry.read || entry.path) window.reads.set(key, entry);
        return;
      }
      // A repeated completion must not evade a denial or steer the same guide twice.
      if (entry.read || entry.pending || entry.denied) window.reads.set(key, { finished: true });
      else window.reads.delete(key);
      if (!entry.read || entry.pending || entry.denied || call.status !== 'completed' || call.sessionUpdate !== 'tool_call_update') return;
      const skill = /(?:^|\/)(dispatching|model-guide)\/SKILL\.md$/.exec(entry.path?.replaceAll('\\', '/'))?.[1];
      if (skill === 'dispatching') window.dispatching = true;
      if (skill !== 'model-guide' || !child.stdin.writable) return;
      const dispatch = ready => {
        if (!ready || !child.stdin.writable || window !== windows.get(sid) || !active.has(sid)) return;
        try { sendGuide(active.get(sid), window); } catch { /* optional settings */ }
      };
      if (blocked(sid)) defer(sid, dispatch);
      else dispatch(true);
    };
    const sendGuide = (prompt, window) => {
      const { sid } = prompt;
      const stamp = allocationConfigStamp({ env });
      const text = renderLiveAllocationForModelGuide(readAllocation({ env }).allocation, { quotaLine: readCachedQuotaLine({ env }) });
      const next = { id: `${prefix}${++sequence}`, sid, turnId: prompt.turnId, previousId: prompt.id, stamp, window };
      write(child.stdin, { jsonrpc: '2.0', id: next.id, method: 'session/prompt',
        params: { sessionId: sid, prompt: [{ type: 'text', text }] } });
      prompt.next = next;
      prompts.set(next.id, next);
      active.set(sid, next);
    };
    const forward = async (line, resumed = false) => {
      let wire;
      try { wire = JSON.parse(line); } catch { child.stdin.write(`${line}\n`); return; }
      if (!wire.method && permissions.has(wire.id)) {
        const request = permissions.get(wire.id);
        const { sid, entry, allowed } = request;
        const outcome = wire.result?.outcome;
        if (entry) {
          entry.pending--;
          if (wire.error || outcome?.outcome !== 'selected' || !allowed.includes(outcome.optionId)) entry.denied = true;
        }
        speed?.fromClient(wire);
        child.stdin.write(`${line}\n`, error => {
          if (permissions.get(wire.id) !== request) return;
          permissions.delete(wire.id);
          if (!blocked(sid)) drain(sid, !error && child.stdin.writable);
        });
        return;
      }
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
      if (!resumed) speed?.fromClient(wire);
      if (wire.method === 'session/prompt' && typeof wire.params?.sessionId === 'string') {
        if (waitMcp && !resumed) {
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
        const sid = wire.params.sessionId;
        // Never await here: the answer and cancellation share this client queue.
        if (active.has(sid) && blocked(sid)) {
          defer(sid, ready => {
            if (ready && active.has(sid)) void forward(line, true).catch(() => {});
            else write(output, { jsonrpc: '2.0', id: wire.id, result: { stopReason: 'cancelled' } });
          });
          return;
        }
        if (!windows.has(sid)) windows.set(sid, newWindow());
        const route = { id: wire.id, turnId: wire.id, sid };
        prompts.set(wire.id, route);
        active.set(sid, route);
        turnIds.set(wire.id, sid);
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
        active.delete(wire.params?.sessionId);
        clearReads(wire.params?.sessionId);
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
      // Raw tool payloads can themselves contain chunk notifications. Only
      // bypass the parser for an id-less update with a single discriminator.
      if (!speed && !line.includes('"id"') && /"method"\s*:\s*"session\/update"/.test(line) &&
          line.indexOf('"sessionUpdate"') === line.lastIndexOf('"sessionUpdate"') &&
          /"sessionUpdate"\s*:\s*"(?:agent_message_chunk|agent_thought_chunk|user_message_chunk)"/.test(line)) {
        output.write(`${line}\n`);
        return;
      }
      let wire;
      try {
        wire = JSON.parse(line);
      } catch {}
      if (wire) {
        if (wire.method) {
          try { observe(wire); } catch { /* keep forwarding even when live settings are unavailable */ }
        } else if (prompts.has(wire.id)) {
          const route = prompts.get(wire.id);
          prompts.delete(wire.id);
          const { sid, turnId, next } = route;
          const absorbed = !wire.error && wire.result?.stopReason === 'end_turn';
          // Unlink an unabsorbed guide, even when another guide was queued
          // behind it while permissions drained. The client still owns its ID.
          const previous = prompts.get(route.previousId);
          if (wire.error && previous && previous.next === route) {
            previous.next = next;
            if (next) next.previousId = previous.id;
            if (active.get(sid) === route) active.set(sid, previous);
            return;
          }
          if (route.window && route.window.modelGuideStamp === route.stamp &&
              (wire.error || wire.result?.stopReason === 'cancelled')) route.window.modelGuideStamp = null;
          if (route.previousReply && /can't add this prompt|waiting for a permission or question answer/i.test(wire.error?.message)) {
            wire = route.previousReply;
            line = JSON.stringify(wire);
          }
          // A live steer ends the old wire prompt, not the client's turn. Each
          // client steer has its own turnId and still gets exactly one reply.
          if (next) {
            next.previousReply = wire;
            if (absorbed && turnIds.has(turnId) && prompts.has(next.id)) {
              next.window.modelGuideStamp = next.stamp;
            }
            return;
          }
          cancel(turnId);
          if (active.get(sid) === route) {
            // A client steer can fail or finish before the prompt it interrupted.
            // Map insertion order selects the newest still-live wire request.
            const fallback = [...prompts.values()].findLast(other =>
              other.sid === sid && !other.next && turnIds.has(other.turnId));
            if (fallback) active.set(sid, fallback);
            else {
              active.delete(sid);
              clearReads(sid);
            }
          }
          if (wire.id !== turnId) {
            wire.id = turnId;
            line = JSON.stringify(wire);
          }
        }
        speed?.fromAgent(wire);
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
