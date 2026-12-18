import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { canonicalFolder, mailbox, seal, unseal, writePrivate } from '../../msearch/src/authority.mjs';
import { executeLocalSearch } from '../../msearch/src/cli.mjs';
import { COMPANION_ALWAYS_LOAD, SESSION_ALWAYS_LOAD } from '../../pi-server/src/companion-agy.mjs';
import { createSessionMcpTools, handleSessionMcpRequest } from '../../pi-runtime/features/provider-execution/session-mcp.mjs';
import { handleMcpRequest } from '../agy-mcp-server.mjs';
import { agyLeadAlwaysLoadTools, READ_ONLY_TOOL_NAMES, withBackgroundWait } from '../agy-native-tools.mjs';

function makeMockSession(tools, executor) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  return {
    getAllTools: () => tools,
    getCallableToolNames: () => tools.filter((t) => t.exposure !== 'search').map((t) => t.name),
    getToolDefinition: (name) => byName.get(name),
    executeTool: async (name, args, options) => executor(name, args, options),
  };
}

const MEMORY_SESSION_TOOLS = [
  {
    name: 'tool_search',
    description: 'Search tools',
    exposure: 'direct',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'memory_search',
    description: 'Search memory',
    exposure: 'direct',
    parameters: { type: 'object', properties: { query: { type: 'string' }, scope: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'memory_read',
    description: 'Read matched memory file',
    exposure: 'direct',
    parameters: { type: 'object', properties: { path: { type: 'string' }, scope: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'memory',
    description: 'Edit memory file',
    exposure: 'search',
    parameters: { type: 'object', properties: { command: { type: 'string' }, reason: { type: 'string' }, scope: { type: 'string' } }, required: ['command', 'reason'] },
  },
  {
    name: 'memory_apply_patch',
    description: 'Patch memory files',
    exposure: 'search',
    parameters: { type: 'object', properties: { reason: { type: 'string' }, input: { type: 'string' }, scope: { type: 'string' } }, required: ['reason', 'input'] },
  },
  {
    name: 'companion_commit',
    description: 'Commit private companion home records',
    exposure: 'direct',
    parameters: { type: 'object', properties: { paths: { type: 'array' }, message: { type: 'string' } }, required: ['paths', 'message'] },
  },
  {
    name: 'reply',
    description: 'Reply to user',
    exposure: 'direct',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];

test('AGY normal and AGY companion expose memory_search and memory_read directly with readOnlyHint, and support deferred memory + memory_apply_patch via call_tool', async () => {
  assert.ok(COMPANION_ALWAYS_LOAD.includes('memory_search'));
  assert.ok(COMPANION_ALWAYS_LOAD.includes('memory_read'));
  assert.ok(SESSION_ALWAYS_LOAD.includes('memory_search'));
  assert.ok(SESSION_ALWAYS_LOAD.includes('memory_read'));
  assert.ok(READ_ONLY_TOOL_NAMES.has('memory_search'));
  assert.ok(READ_ONLY_TOOL_NAMES.has('memory_read'));

  const calls = [];
  const session = makeMockSession(MEMORY_SESSION_TOOLS, async (name, args) => {
    calls.push({ name, args });
    if (name === 'tool_search') {
      return { content: [{ type: 'text', text: 'activated' }], details: { activated: ['memory', 'memory_apply_patch'] } };
    }
    if (name === 'memory_search') {
      return { content: [{ type: 'text', text: '[proj/repo/decisions/a.md]\nmatch' }] };
    }
    if (name === 'memory_read') {
      return { content: [{ type: 'text', text: `[${args.path}]\nfull content` }] };
    }
    if (name === 'memory') {
      return { content: [{ type: 'text', text: `memory committed (${args.scope ?? 'project'})` }] };
    }
    if (name === 'memory_apply_patch') {
      return { content: [{ type: 'text', text: `memory_apply_patch committed (${args.scope ?? 'project'})` }] };
    }
    if (name === 'companion_commit') {
      return { content: [{ type: 'text', text: 'Committed local companion journal' }] };
    }
    return { content: [{ type: 'text', text: 'ok' }] };
  });

  // 1. AGY Normal: agyLeadAlwaysLoadTools includes both memory_search and memory_read, and withBackgroundWait marks both read-only.
  const leadAlwaysLoad = agyLeadAlwaysLoadTools(session);
  assert.ok(leadAlwaysLoad.includes('memory_search'));
  assert.ok(leadAlwaysLoad.includes('memory_read'));

  const normalMcp = withBackgroundWait(
    createSessionMcpTools({
      listTools: () => MEMORY_SESSION_TOOLS,
      executeTool: session.executeTool,
      alwaysLoad: SESSION_ALWAYS_LOAD,
      deferredInvoker: true,
    }),
    { wait: async () => [] },
  );

  const normalList = await handleSessionMcpRequest({ id: 1, method: 'tools/list' }, normalMcp);
  const normalByName = new Map(normalList.result.tools.map((t) => [t.name, t]));
  assert.equal(normalByName.get('memory_search')?.annotations?.readOnlyHint, true);
  assert.equal(normalByName.get('memory_read')?.annotations?.readOnlyHint, true);
  assert.ok(normalByName.has('call_tool'));

  // Drive full search -> read -> memory -> memory_apply_patch flow over AGY Normal MCP.
  const sRes = await handleSessionMcpRequest({
    id: 2, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'cache', scope: 'project' } },
  }, normalMcp);
  assert.match(sRes.result.content[0].text, /\[proj\/repo\/decisions\/a\.md\]/);

  const rRes = await handleSessionMcpRequest({
    id: 3, method: 'tools/call', params: { name: 'memory_read', arguments: { path: 'proj/repo/decisions/a.md' } },
  }, normalMcp);
  assert.match(rRes.result.content[0].text, /full content/);

  const mRes = await handleSessionMcpRequest({
    id: 4, method: 'tools/call', params: {
      name: 'call_tool',
      arguments: { name: 'memory', arguments: { command: 'create', reason: 'r', scope: 'project' } },
    },
  }, normalMcp);
  assert.match(mRes.result.content[0].text, /memory committed \(project\)/);

  const pRes = await handleSessionMcpRequest({
    id: 5, method: 'tools/call', params: {
      name: 'call_tool',
      arguments: { name: 'memory_apply_patch', arguments: { reason: 'r', input: '*** Begin Patch\n*** End Patch', scope: 'user' } },
    },
  }, normalMcp);
  assert.match(pRes.result.content[0].text, /memory_apply_patch committed \(user\)/);

  // 2. AGY Companion: COMPANION_ALWAYS_LOAD exposes memory_search, memory_read, and local companion_commit;
  // deferred memory + memory_apply_patch remain callable via call_tool for shared user memory.
  const companionMcp = createSessionMcpTools({
    listTools: () => MEMORY_SESSION_TOOLS,
    executeTool: session.executeTool,
    alwaysLoad: COMPANION_ALWAYS_LOAD,
    deferredInvoker: true,
  });
  const compList = await handleSessionMcpRequest({ id: 10, method: 'tools/list' }, companionMcp);
  const compNames = compList.result.tools.map((t) => t.name);
  assert.ok(compNames.includes('memory_search'));
  assert.ok(compNames.includes('memory_read'));
  assert.ok(compNames.includes('companion_commit'));
  assert.ok(compNames.includes('call_tool'));

  const compRead = await handleSessionMcpRequest({
    id: 11, method: 'tools/call', params: { name: 'memory_read', arguments: { path: 'user.shared/repo/prefs.md', scope: 'user' } },
  }, companionMcp);
  assert.match(compRead.result.content[0].text, /user\.shared\/repo\/prefs\.md/);

  const compWriteUser = await handleSessionMcpRequest({
    id: 12, method: 'tools/call', params: {
      name: 'call_tool',
      arguments: { name: 'memory', arguments: { command: 'create', reason: 'user fact', scope: 'user' } },
    },
  }, companionMcp);
  assert.match(compWriteUser.result.content[0].text, /memory committed \(user\)/);

  const compLocalJournal = await handleSessionMcpRequest({
    id: 13, method: 'tools/call', params: {
      name: 'companion_commit',
      arguments: { paths: ['diary/today.md'], message: 'local diary' },
    },
  }, companionMcp);
  assert.match(compLocalJournal.result.content[0].text, /Committed local companion journal/);
});

test('standalone agy-mcp-server memory_search invokes real msearch.mjs over shared authority and fails closed on corrupt authority.json', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-mcp-shared-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const hostMem = path.join(tmp, 'host-memory');
  const clientMem = path.join(tmp, 'client-memory');
  const clientCwd = path.join(tmp, 'client-proj');
  const home = path.join(tmp, 'home');
  mkdirSync(clientCwd, { recursive: true });
  mkdirSync(home, { recursive: true });

  const writeNote = (base, store, rel, title, body) => {
    const target = path.join(base, 'agents', store, 'repo', rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `---\ndescription: ${title}\n---\n# ${title}\n\n${body}\n`, 'utf8');
  };
  writeNote(hostMem, 'agy-host-store', 'decisions/prism.md', 'Prism echo 7312 design', 'prism echo 7312 authoritative host note');
  writeNote(hostMem, 'unrelated-store', 'decisions/secret.md', 'Prism echo 7312 secret', 'prism echo 7312 unrelated secret');
  for (let i = 0; i < 45; i += 1) writeNote(hostMem, 'agy-host-store', `notes/bg-${i}.md`, `Bg ${i}`, `filler ${i}`);

  const grant = {
    id: randomUUID(),
    key: randomBytes(32).toString('hex'),
    projects: [{ cwd: canonicalFolder(clientCwd), store: 'agy-host-store' }],
  };
  writePrivate(path.join(clientMem, 'sharing', 'authority.json'), { version: 1, mode: 'client', grants: [grant] });

  const hostEnv = {
    PATH: process.env.PATH,
    HOME: home,
    RUBATO_MEMORY_HOME: hostMem,
    RUBATO_CONFIG_PATH: path.join(home, 'nonexistent.jsonc'),
    RUBATO_AI_GATEWAY_URL: 'off',
    MSEARCH_RERANK: '0',
  };
  const dir = mailbox(clientMem, grant.id);
  mkdirSync(dir, { recursive: true });
  const handled = new Set();
  const timer = setInterval(async () => {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.request') || handled.has(file)) continue;
      handled.add(file);
      const id = file.slice(0, -'.request'.length);
      try {
        const packet = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
        const req = unseal(grant, packet, 'request');
        const scopes = new Set(['user.shared', ...(req.store ? [req.store] : [])]);
        const res = await executeLocalSearch({ query: req.operation.query, scopes, env: hostEnv, includeIntents: false });
        writePrivate(path.join(dir, `${id}.reply`), seal(grant, id, 'response', { value: { text: res.text, items: res.items, notice: null } }));
      } catch { /* ignore */ }
    }
  }, 15);
  t.after(() => clearInterval(timer));

  const clientEnv = {
    PATH: process.env.PATH,
    HOME: home,
    RUBATO_MEMORY_HOME: clientMem,
    RUBATO_CONFIG_PATH: path.join(home, 'nonexistent.jsonc'),
    RUBATO_AI_GATEWAY_URL: 'off',
    MSEARCH_RERANK: '0',
  };
  const ok = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'memory_search', arguments: { query: 'prism echo 7312', scope: 'all', cwd: clientCwd } },
  }, { env: clientEnv, cwd: () => clientCwd, findExecutable: async () => null });
  assert.equal(ok.result.isError, undefined);
  assert.match(ok.result.content[0].text, /\[agy-host-store\/repo\/decisions\/prism\.md\]/);
  assert.doesNotMatch(ok.result.content[0].text, /unrelated-store/);

  // Corrupt authority.json must fail closed without local fallback.
  writeFileSync(path.join(clientMem, 'sharing', 'authority.json'), '{broken', 'utf8');
  const fail = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'memory_search', arguments: { query: 'prism echo 7312', scope: 'all', cwd: clientCwd } },
  }, { env: clientEnv, cwd: () => clientCwd, findExecutable: async () => null });
  assert.equal(fail.result.isError, true);
  assert.match(fail.result.content[0].text, /Shared memory is unavailable/);
});
