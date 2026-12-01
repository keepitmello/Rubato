import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleMcpRequest } from '../agy-mcp-server.mjs';
import {
  agyLeadAlwaysLoadTools,
  createReconnectableLinkClient,
  formatAgyBackgroundNotice,
  installAgyBackgroundNotifier,
  isSessionRecordTool,
  openAgyBridgeSessionManager,
  syncAgyTurnBoundary,
} from '../agy-native-tools.mjs';
import { createSessionMcpTools, listDirectSessionMcpTools, listSessionMcpTools, openSessionMcpEndpoint } from '../../pi-runtime/features/provider-execution/session-mcp.mjs';
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from '../../pi-runtime/features/tool-search/tool.mjs';

const schema = { type: 'object', properties: { value: { type: 'string' } } };
const tool = name => ({ name, description: `Native ${name}`, parameters: schema });
const request = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });

test('MCP serves the bound session only, including authority changes after tools/list', async () => {
  let allowed = [tool('reply')];
  const calls = [];
  const sessionTools = createSessionMcpTools({
    listTools: () => allowed,
    async executeTool(...args) { calls.push(args); return { content: [{ type: 'text', text: 'sent' }], details: { private: true } }; },
  });
  const dispatch = (method, params) => handleMcpRequest(request(method, params), { sessionTools });
  assert.deepEqual((await dispatch('tools/list')).result.tools, [
    { name: 'reply', description: 'Native reply', inputSchema: schema },
  ]);
  assert.equal((await dispatch('tools/call', { name: 'memory_search' })).result.isError, true);
  assert.equal((await dispatch('tools/call', { name: 'reply', arguments: [] })).result.isError, true);
  assert.deepEqual((await dispatch('tools/call', { name: 'reply', arguments: { value: 'hi' } })).result,
    { content: [{ type: 'text', text: 'sent' }] });
  allowed = [];
  assert.equal((await dispatch('tools/call', { name: 'reply' })).result.isError, true);
  assert.deepEqual(calls, [['reply', { value: 'hi' }, { signal: undefined, activateInactiveTool: true }]]);
});

test('both roles expose lazy native tools, not the other role or hidden tools', () => {
  const definition = (name, exposure = 'direct') => ({ ...tool(name), exposure });
  const make = (callable, tools) => ({ getCallableToolNames: () => callable, getAllTools: () => tools,
    getToolDefinition: name => tools.find(tool => tool.name === name) });
  const lead = make(['read'], [definition('read'), definition('team_create', 'search'), definition('private', 'hidden')]);
  const companion = make(['reply'], [definition('reply'), definition('companion_settings', 'search'), definition('private', 'hidden')]);
  assert.deepEqual(listSessionMcpTools(lead).map(tool => tool.name), ['read', 'team_create']);
  assert.deepEqual(listSessionMcpTools(companion).map(tool => tool.name), ['reply', 'companion_settings']);
});

test('agy lead always-loads Rubato direct tools and skips deferred and session-record tools', () => {
  const definition = (name, exposure = 'direct') => ({ ...tool(name), exposure });
  const session = {
    getCallableToolNames: () => ['read', 'bash', 'apply_patch', 'tool_search', 'memory_search', 'history_read_item', 'notes_write_file', 'new_context'],
    getAllTools: () => [
      definition('read'),
      definition('bash'),
      definition('apply_patch'),
      definition('tool_search'),
      definition('memory_search'),
      definition('history_read_item'),
      definition('notes_write_file'),
      definition('new_context'),
      definition('browser_agent', 'search'),
      definition('private', 'hidden'),
    ],
  };
  assert.deepEqual(agyLeadAlwaysLoadTools(session), ['read', 'bash', 'apply_patch', 'tool_search', 'memory_search']);
});

test('MCP-owned search tools are callable before discovery without exposing hidden or activation-blocked tools', () => {
  const definitions = [
    { ...tool('external_searchable'), exposure: 'direct', mcpExposure: 'search' },
    { ...tool('external_hidden'), exposure: 'hidden', mcpExposure: 'search' },
    { ...tool('external_blocked'), exposure: 'direct', mcpExposure: 'search', allowLazyActivation: false },
    { ...tool('extension_blocked'), exposure: 'search', allowLazyActivation: false },
    { ...tool('inactive_direct'), exposure: 'direct' },
  ];
  const session = {
    getCallableToolNames: () => [],
    // getAllTools intentionally has no mcpExposure: that belongs to the MCP definition.
    getAllTools: () => definitions.map(({ mcpExposure, ...info }) => info),
    getToolDefinition: name => definitions.find(tool => tool.name === name),
  };
  assert.deepEqual(listSessionMcpTools(session).map(({ name }) => name), ['external_searchable']);
});

test('ordinary and companion MCP inventories have a stable order without freezing authority', async () => {
  for (const names of [['read', 'team_create', 'tool_search'], ['reply', 'companion_settings', 'inbox_list']]) {
    let inventory = names.map(tool);
    const tools = createSessionMcpTools({ listTools: () => inventory,
      executeTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }) });
    const first = tools.list();
    inventory = inventory.toReversed();
    assert.deepEqual(tools.list(), first);
    inventory = inventory.filter(item => item.name !== names[0]);
    assert.equal((await tools.call(names[0])).isError, true);
    assert.equal(tools.list().some(item => item.name === names[0]), false);
  }
});

test('MCP search returns the selected tools with complete call schemas, not the whole catalog', async () => {
  const definitions = ['selected_read', 'selected_write', 'selected_status', 'other_search', 'unrelated'].map(tool);
  definitions[0].description = 'Read selected lines. '.repeat(12);
  definitions[0].parameters = {
    type: 'object',
    required: ['path', 'ranges'],
    properties: {
      path: { type: 'string' },
      ranges: { type: 'array', items: { type: 'object', required: ['start'],
        properties: { start: { type: 'integer' }, end: { type: 'integer' } } } },
    },
  };
  const matches = definitions.slice(0, -1).map(definition => ({
    name: definition.name,
    doc: { ...definition, registrationId: `private:${definition.name}` },
  }));
  let activated;
  const search = createToolSearchTool({
    search: () => matches,
    activate: found => activated = found.map(({ name }) => name),
  });
  const calls = [];
  const tools = createSessionMcpTools({
    listTools: () => [search, ...definitions],
    alwaysLoad: [TOOL_SEARCH_TOOL_NAME],
    executeTool: async (name, args, options) => {
      calls.push({ name, args, options });
      if (name === TOOL_SEARCH_TOOL_NAME) return search.execute('search', args);
      return { content: [{ type: 'text', text: 'done' }] };
    },
  });
  const before = tools.list();
  assert.match(before.find(({ name }) => name === TOOL_SEARCH_TOOL_NAME).description, /input schemas/);
  assert.deepEqual(before.filter(item => item._meta?.['antigravity/alwaysLoad']).map(item => item.name),
    [TOOL_SEARCH_TOOL_NAME]);
  const found = await tools.call(TOOL_SEARCH_TOOL_NAME, { query: 'selected work' });
  const payload = JSON.parse(found.content[0].text);
  assert.deepEqual(payload.tools.map(({ name }) => name), activated);
  assert.deepEqual(payload.tools[0], {
    name: definitions[0].name, description: definitions[0].description, inputSchema: definitions[0].parameters,
  });
  assert.match(payload.instructions, /directly/);
  assert.doesNotMatch(found.content[0].text, /other_search|unrelated|private:|marker|not active/);
  assert.deepEqual(tools.list(), before, 'search does not add schemas to the always-loaded prefix');
  const args = { path: '/work/file.ts', ranges: [{ start: 2, end: 4 }] };
  await tools.call(payload.tools[0].name, args);
  assert.deepEqual(calls.map(({ name }) => name), [TOOL_SEARCH_TOOL_NAME, payload.tools[0].name]);
  assert.deepEqual(calls[1].args, args);
  assert.equal(calls[1].options.activateInactiveTool, true);
});

test('MCP search only describes tools still callable after discovery, and rechecks before execution', async () => {
  let allowed = [tool(TOOL_SEARCH_TOOL_NAME), tool('kept'), tool('removed')];
  const calls = [];
  const tools = createSessionMcpTools({
    listTools: () => allowed,
    executeTool: async (name) => {
      calls.push(name);
      allowed = allowed.filter(item => item.name !== 'removed');
      return { content: [{ type: 'text', text: 'Activated removed and kept' }],
        details: { activated: ['removed', 'kept', 'hidden'] } };
    },
  });
  const found = await tools.call(TOOL_SEARCH_TOOL_NAME, { query: 'work' });
  const payload = JSON.parse(found.content[0].text);
  assert.deepEqual(payload.tools, [{ name: 'kept', description: 'Native kept', inputSchema: schema }]);
  assert.doesNotMatch(found.content[0].text, /removed|hidden/);
  allowed = allowed.filter(item => item.name !== 'kept');
  assert.equal((await tools.call('kept')).isError, true);
  assert.deepEqual(calls, [TOOL_SEARCH_TOOL_NAME]);
});

test('MCP search reports no callable matches without claiming client-side activation', async () => {
  const search = createToolSearchTool({ search: () => [], activate: () => [] });
  const tools = createSessionMcpTools({
    listTools: () => [search],
    executeTool: (_name, args) => search.execute('search', args),
  });
  const found = JSON.parse((await tools.call(TOOL_SEARCH_TOOL_NAME, { query: 'missing' })).content[0].text);
  assert.deepEqual(found.tools, []);
  assert.match(found.instructions, /No callable tools matched/);
});

test('MCP search preserves execution errors instead of turning stale matches into success', async () => {
  const denied = { isError: true, content: [{ type: 'text', text: 'Approval denied' }],
    details: { activated: ['reply'] } };
  const tools = createSessionMcpTools({
    listTools: () => [tool(TOOL_SEARCH_TOOL_NAME), tool('reply')],
    executeTool: async () => denied,
  });
  assert.deepEqual(await tools.call(TOOL_SEARCH_TOOL_NAME, { query: 'reply' }),
    { isError: true, content: denied.content });
});

test('MCP returns native rejection and does not run tools after turn cancellation', async () => {
  const abort = new AbortController();
  let count = 0;
  const sessionTools = createSessionMcpTools({
    listTools: () => [tool('reply')],
    signal: abort.signal,
    async executeTool() { count++; throw new Error('Approval denied'); },
  });
  assert.deepEqual(await sessionTools.call('reply'), { isError: true, content: [{ type: 'text', text: 'Approval denied' }] });
  abort.abort();
  await assert.rejects(sessionTools.call('reply'), { name: 'AbortError' });
  assert.equal(count, 1);
});

test('provider MCP endpoints isolate turns and close on cancellation', async () => {
  const abort = new AbortController();
  const executeTool = async () => ({ content: [{ type: 'text', text: 'ok' }] });
  const a = await openSessionMcpEndpoint({ listTools: () => [tool('reply')], executeTool, signal: abort.signal });
  const b = await openSessionMcpEndpoint({ listTools: () => [tool('schedule')], executeTool });
  const send = (endpoint, source = endpoint, method = 'tools/list', params) => fetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...Object.fromEntries(source.headers.map(({ name, value }) => [name, value])) },
    body: JSON.stringify(request(method, params)),
  });
  try {
    assert.equal((await send(a, b)).status, 403);
    const list = await (await send(a)).json();
    assert.deepEqual(list.result.tools.map(({ name }) => name), ['reply']);
    const cross = await (await send(a, a, 'tools/call', { name: 'schedule' })).json();
    assert.equal(cross.result.isError, true);
    abort.abort();
    await assert.rejects(send(a));
    assert.equal((await send(b)).status, 200);
  } finally {
    a.close();
    b.close();
  }
});

test('the in-memory bridge session hides tools that need a saved transcript', () => {
  for (const name of ['notes_write_file', 'notes_read_file', 'history_list_items', 'history_read_item', 'new_context', 'get_context_remaining']) {
    assert.equal(isSessionRecordTool(name), true, name);
  }
  for (const name of ['read', 'bash', 'session_list', 'memory_search', 'todo']) assert.equal(isSessionRecordTool(name), false, name);
});

test('deferredInvoker lists only the alwaysLoad tools plus call_tool, all alwaysLoad, and routes deferred calls with authority checks', async () => {
  // 'bash' is direct in the session but not alwaysLoad: agy would declare it only on resume, so it is not listed.
  const direct = [tool('reply'), tool('session_create'), tool(TOOL_SEARCH_TOOL_NAME), tool('bash')];
  const deferred = [tool('session_delete'), tool('memory')];
  const all = [...direct, ...deferred];
  const session = {
    getCallableToolNames: () => direct.map(t => t.name),
    getAllTools: () => [
      ...direct.map(t => ({ ...t, exposure: 'direct' })),
      ...deferred.map(t => ({ ...t, exposure: 'search' })),
      { ...tool('secret_hidden'), exposure: 'hidden' },
    ],
    getToolDefinition: name => all.find(t => t.name === name),
  };
  assert.deepEqual(listDirectSessionMcpTools(session).map(t => t.name), ['reply', 'session_create', TOOL_SEARCH_TOOL_NAME, 'bash']);
  const calls = [];
  const mcp = createSessionMcpTools({
    listTools: () => listSessionMcpTools(session),
    listDirectTools: () => listDirectSessionMcpTools(session),
    alwaysLoad: ['reply', 'session_create', TOOL_SEARCH_TOOL_NAME],
    deferredInvoker: true,
    executeTool: async (name, args, options) => {
      calls.push({ name, args, options });
      if (name === TOOL_SEARCH_TOOL_NAME) {
        return { content: [{ type: 'text', text: 'Activated session_delete' }], details: { activated: ['session_delete'] } };
      }
      return { content: [{ type: 'text', text: `ran:${name}:${args.value ?? ''}` }] };
    },
  });
  const listedNames = mcp.list().map(t => t.name);
  assert.deepEqual(listedNames, ['reply', 'session_create', TOOL_SEARCH_TOOL_NAME, 'call_tool']);
  assert.ok(mcp.list().every(t => t._meta?.['antigravity/alwaysLoad'] === true));
  assert.match(mcp.list().find(t => t.name === TOOL_SEARCH_TOOL_NAME).description, /call_tool/);

  const searchRes = await mcp.call(TOOL_SEARCH_TOOL_NAME, { query: 'session_delete' });
  const payload = JSON.parse(searchRes.content[0].text);
  assert.match(payload.instructions, /call_tool/);
  assert.deepEqual(payload.tools.map(t => t.name), ['session_delete']);

  const ok = await mcp.call('call_tool', { name: 'session_delete', arguments: { value: 'abc' } });
  assert.equal(ok.isError, undefined);
  assert.equal(ok.content[0].text, 'ran:session_delete:abc');
  assert.equal(calls.at(-1).name, 'session_delete');
  assert.equal(calls.at(-1).options.activateInactiveTool, true);

  const deniedHidden = await mcp.call('call_tool', { name: 'secret_hidden', arguments: {} });
  assert.equal(deniedHidden.isError, true);
  const deniedSelf = await mcp.call('call_tool', { name: 'call_tool', arguments: {} });
  assert.equal(deniedSelf.isError, true);
});

test('installAgyBackgroundNotifier routes triggerTurn background wakes without running an in-memory turn', async () => {
  const appended = [];
  const fallbackCalls = [];
  const delivered = [];
  const errors = [];
  let activeOrigin = { threadId: 'thread-agy-1', runId: 'run-1' };
  const session = {
    sessionManager: {
      appendCustomMessageEntry(customType, content, display, details) {
        appended.push({ customType, content, display, details });
      },
    },
    async sendCustomMessage(message, options) {
      fallbackCalls.push({ message, options });
    },
  };
  installAgyBackgroundNotifier({
    session,
    getOrigin: async () => activeOrigin,
    notify: async notice => { delivered.push(notice); },
    onError: error => { errors.push(error); },
  });

  await session.sendCustomMessage(
    {
      customType: 'rubato.task.completion',
      content: 'Agent a1 completed. Read /tmp/result.txt',
      display: false,
      details: [{ agentId: 'a1', status: 'completed' }],
    },
    { triggerTurn: true, deliverAs: 'steer' },
  );
  await session.sendCustomMessage(
    {
      customType: 'rubato.task.completion',
      content: 'Agent a2 failed.',
      display: false,
      details: [{ agentId: 'a2', status: 'failed' }],
    },
    { triggerTurn: true, deliverAs: 'steer' },
  );
  await session.sendCustomMessage(
    {
      customType: 'senpi-terminal:notification',
      content: '<system-reminder>Background terminal session b1 finished.</system-reminder>',
      display: false,
    },
    { triggerTurn: true, deliverAs: 'followUp' },
  );
  await session.sendCustomMessage(
    {
      customType: 'senpi-codemode:detached-eval',
      content: [{ type: 'text', text: 'Detached eval cell c1 finished.' }],
      display: false,
    },
    { triggerTurn: true, deliverAs: 'steer' },
  );
  // Non-waking custom message stays local and never triggers a turn or app notify.
  await session.sendCustomMessage(
    { customType: 'local.note', content: 'quiet note', display: false },
    { triggerTurn: false },
  );
  // Missing origin is safely ignored without throwing.
  activeOrigin = null;
  await session.sendCustomMessage(
    { customType: 'rubato.task.completion', content: 'Agent a3 completed.', display: false },
    { triggerTurn: true },
  );

  assert.equal(errors.length, 0);
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackCalls[0].options.triggerTurn, false);
  assert.equal(appended.length, 5);
  assert.equal(delivered.length, 4);
  assert.equal(delivered[0].threadId, 'thread-agy-1');
  assert.equal(delivered[0].runId, 'run-1');
  assert.equal(delivered[0].outcome, 'completed');
  assert.equal(delivered[0].summary, 'Background agent completed');
  assert.match(delivered[0].text, /Agent a1 completed/);
  assert.match(delivered[0].text, /not a new user instruction/);
  assert.equal(delivered[1].outcome, 'failed');
  assert.equal(delivered[1].summary, 'Background agent failed');
  assert.equal(delivered[2].summary, 'Background terminal finished');
  assert.equal(delivered[3].summary, 'Background eval finished');
  assert.match(delivered[3].text, /Detached eval cell c1 finished/);
});

test('formatAgyBackgroundNotice bounds oversized bodies and maps stopped agent status', () => {
  const notice = formatAgyBackgroundNotice(
    {
      customType: 'rubato.task.completion',
      content: 'x'.repeat(20_000),
      details: [{ agentId: 'a1', status: 'cancelled' }],
    },
    { threadId: 't1', runId: 'r1' },
    { id: 'fixed-id' },
  );
  assert.equal(notice.id, 'fixed-id');
  assert.equal(notice.outcome, 'stopped');
  assert.equal(notice.summary, 'Background agent stopped');
  assert.ok(notice.text.length < 13_000);
  assert.match(notice.text, /\[Notification truncated\]/);
  assert.equal(formatAgyBackgroundNotice({ content: '   ' }, { threadId: 't1', runId: 'r1' }), null);
});

test('createReconnectableLinkClient refreshes connection.json and retries once after engine restart', async () => {
  let generation = 1;
  const closed = [];
  const link = createReconnectableLinkClient({
    descriptorPath: '/unused/connection.json',
    initialDescriptor: { serverId: 'srv-1' },
    readDescriptorFn: async () => ({ serverId: `srv-${++generation}` }),
    createClient: (desc) => ({
      serverId: desc.serverId,
      client: { connected: false },
      async connect() { this.client.connected = true; },
      async close() { closed.push(this.serverId); this.client.connected = false; },
    }),
  });
  const first = await link.run(async (c) => {
    if (c.serverId === 'srv-1') {
      c.client.connected = false;
      throw new Error('socket disconnected');
    }
    return c.serverId;
  });
  assert.equal(first, 'srv-2');
  assert.deepEqual(closed, ['srv-1']);

  // Logical RPC errors must not trigger reconnect retries.
  await assert.rejects(
    () => link.run(async () => { throw new Error('This tool connection already belongs to another thread'); }),
    /another thread/,
  );
  assert.equal(generation, 2);
  await link.close();
  assert.deepEqual(closed, ['srv-1', 'srv-2']);
});

test('openAgyBridgeSessionManager persists a private bridge session file only when threadId is present', () => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'rb-agy-bridge-sm-'));
  try {
    const calls = [];
    const sdk = {
      SessionManager: {
        open(file, dir, ws) { calls.push({ mode: 'open', file, dir, ws }); return { file }; },
        inMemory(ws) { calls.push({ mode: 'memory', ws }); return { file: undefined }; },
      },
    };
    openAgyBridgeSessionManager({ sdk, agentDir, workspace: '/tmp/ws', threadId: null });
    assert.equal(calls[0].mode, 'memory');

    openAgyBridgeSessionManager({ sdk, agentDir, workspace: '/tmp/ws', threadId: 'thread:abc/1' });
    assert.equal(calls[1].mode, 'open');
    assert.match(calls[1].file, /agy-bridge-sessions\/thread_abc_1\.jsonl$/);
    assert.equal(existsSync(calls[1].file), true);
    const header = JSON.parse(readFileSync(calls[1].file, 'utf8').trim());
    assert.equal(header.type, 'session');
    assert.equal(header.id, 'thread:abc/1');
    assert.equal(header.cwd, '/tmp/ws');
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test('syncAgyTurnBoundary emits turn_end, external-boundary input, and agent_start on new runId only', async () => {
  const emitted = [];
  const session = {
    extensionRunner: {
      async emit(event) { emitted.push(event); },
    },
  };
  assert.equal(await syncAgyTurnBoundary(session, null, 'run-1'), 'run-1');
  assert.deepEqual(emitted.map((e) => e.type), ['input', 'agent_start']);
  assert.equal(emitted[0].source, 'external-boundary');

  // Same runId is a no-op.
  assert.equal(await syncAgyTurnBoundary(session, 'run-1', 'run-1'), 'run-1');
  assert.equal(emitted.length, 2);

  // Advancing runId emits turn_end for the prior run before starting the next.
  assert.equal(await syncAgyTurnBoundary(session, 'run-1', 'run-2'), 'run-2');
  assert.deepEqual(emitted.slice(2).map((e) => e.type), ['turn_end', 'input', 'agent_start']);
});
