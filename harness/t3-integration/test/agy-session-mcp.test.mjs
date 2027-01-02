import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultCacheStamp, handleMcpRequest, listToolsWithCache } from '../agy-mcp-server.mjs';
import {
  agyLeadAlwaysLoadTools,
  agyMemberAlwaysLoadTools,
  BACKGROUND_WAIT_TOOL_NAME,
  collectSessionPendingWork,
  deliverAgyChildMedia,
  createBackgroundMailbox,
  createReconnectableLinkClient,
  extractTeamMessageIds,
  formatMailboxNotice,
  resolveTaskStateDir,
  withBackgroundWait,
  formatAgyBackgroundNotice,
  installAgyBackgroundNotifier,
  isAgyTeamMemberEnv,
  isSessionRecordTool,
  normalizeAgyToolEnv,
  openAgyBridgeSessionManager,
  readAgyChildWakeConfig,
  readPersistedAgyOrigin,
  savePersistedAgyOrigin,
  stableBackgroundNoticeId,
  syncAgyTurnBoundary,
  formatAgyChildWakePayload,
  withSlimToolDescription,
} from '../agy-native-tools.mjs';
import { SLIM_DESCRIPTIONS, slimToolDescription } from '../../pi-runtime/features/parity-gaps/slim.mjs';
import {
  AGENT_DISPATCH_BLOCK,
  ALLOCATION_NOTE_TOOL,
  MODEL_GUIDE_REFRESH_BLOCK,
  installModelGuideRuntime,
} from '../../pi-runtime/features/session-link/model-guide-runtime.mjs';
import { QUOTA_SPREAD_END, QUOTA_SPREAD_START } from '../../pi-runtime/features/session-link/agent-allocation.mjs';
import {
  BROKEN_ENV_TOOL_DESCRIPTION,
  REPORT_BROKEN_ENV_TOOL,
  createBrokenEnvTool,
} from '../../pi-runtime/features/prompt-rules/broken-env.mjs';
import { createSessionMcpTools, listDirectSessionMcpTools, listSessionMcpTools, nativeReadAllowed, openSessionMcpEndpoint } from '../../pi-runtime/features/provider-execution/session-mcp.mjs';
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from '../../pi-runtime/features/tool-search/tool.mjs';

const schema = { type: 'object', properties: { value: { type: 'string' } } };
const tool = name => ({ name, description: `Native ${name}`, parameters: schema });
const request = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });

test('the ordinary read projection does not leak through search or mutate the native session', async () => {
  const tools = ['eval', 'read', 'tool_search'].map(tool);
  const flags = new Map();
  const session = {
    getCallableToolNames: () => tools.map(t => t.name), getAllTools: () => tools,
    extensionRunner: { getFlagValues: () => flags },
  };
  assert.ok(nativeReadAllowed(session));
  flags.set('permission', 'read:private=deny');
  assert.equal(nativeReadAllowed(session), false);
  flags.clear();
  flags.set('permission-preset', 'ask');
  assert.equal(nativeReadAllowed(session), false);
  const scoped = createSessionMcpTools({
    listTools: () => listSessionMcpTools(session, { nativeRead: true }),
    deferredInvoker: true,
    executeTool: async name => {
      assert.equal(name, 'tool_search');
      return { content: [], details: { activated: ['read'] } };
    },
  });
  const search = await scoped.call('tool_search', { query: 'read' });
  assert.deepEqual(JSON.parse(search.content[0].text).tools, []);
  assert.match(scoped.list().find(t => t.name === 'eval').description, /tool\.read/);
  assert.equal(listSessionMcpTools(session).find(t => t.name === 'eval').description, tool('eval').description);
  assert.ok(listDirectSessionMcpTools(session).some(t => t.name === 'read'));
});

test('native media planning can only probe through the authorized read, never return a second reader', async () => {
  const read = { ...tool('read'), parameters: { type: 'object', properties: {
    path: { type: 'string' }, estimateOnly: { type: 'boolean' }, fps: { type: 'number' },
  } } };
  const tools = [read];
  const session = { getCallableToolNames: () => tools.map(t => t.name), getAllTools: () => tools };
  const calls = [];
  const mcp = createSessionMcpTools({
    listTools: () => listSessionMcpTools(session, { nativeRead: true }),
    deferredInvoker: true, alwaysLoad: ['media_plan'],
    executeTool: async (name, args) => {
      calls.push([name, args]);
      return { content: [{ type: 'text', text: 'estimate' }] };
    },
  });
  assert.deepEqual(mcp.list().map(t => t.name), ['media_plan', 'call_tool']);
  const plan = await mcp.call('media_plan', { path: 'sample.mp4', fps: 60, estimateOnly: false });
  assert.equal(plan.content[0].text, 'estimate');
  assert.deepEqual(calls, [['read', { path: 'sample.mp4', fps: 60, estimateOnly: true }]]);
  await mcp.call('media_plan', { path: 'sample.mp4', offset: 1, prepareAudio: 'wav' });
  assert.deepEqual(calls[1], ['read', { path: 'sample.mp4', offset: 1, layers: 'audio', audioFormat: 'wav' }]);
  await mcp.call('media_plan', { path: 'sample.mp4', offset: 10, limit: 60, fps: 1, resolution: 'high', prepareVideo: true });
  assert.deepEqual(calls[2], ['read', { path: 'sample.mp4', offset: 10, limit: 60, fps: 1, resolution: 'high', prepareVideo: true }]);
  assert.equal(mcp.list()[0].inputSchema.properties.prepareVideo.type, 'boolean');
  assert.equal((await mcp.call('call_tool', { name: 'read' })).isError, true);
  tools.length = 0;
  assert.equal((await mcp.call('media_plan', { path: 'sample.mp4' })).isError, true);
  assert.equal(calls.length, 3);
});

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
    getCallableToolNames: () => ['read', 'bash', 'apply_patch', 'tool_search', 'memory_search', 'session_read', 'notes_write_file', 'new_context'],
    getAllTools: () => [
      definition('read'),
      definition('bash'),
      definition('apply_patch'),
      definition('tool_search'),
      definition('memory_search'),
      definition('session_read'),
      definition('notes_write_file'),
      definition('new_context'),
      definition('browser_agent', 'search'),
      definition('private', 'hidden'),
    ],
  };
  assert.deepEqual(agyLeadAlwaysLoadTools(session), ['read', 'bash', 'apply_patch', 'tool_search', 'memory_search', 'session_read']);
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
  for (const name of ['notes_write_file', 'notes_read_file', 'notes_list_files_by_prefix', 'notes_search_contents', 'notes_append_to_file', 'new_context', 'get_context_remaining']) {
    assert.equal(isSessionRecordTool(name), true, name);
  }
  for (const name of ['read', 'bash', 'session_list', 'session_read', 'session_search', 'memory_search', 'todo']) assert.equal(isSessionRecordTool(name), false, name);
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

test('AGY child read attaches original audio and video by ACP, not an offloaded MCP path', async t => {
  const prompts = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    prompts.push({ path: req.url, auth: req.headers.authorization, blocks: JSON.parse(raw) });
    res.writeHead(prompts.length === 1 ? 204 : 409).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const child = { wakeUrl: `http://127.0.0.1:${server.address().port}/wake`, token: 'Bearer test-media' };
  const text = { type: 'text', text: 'read result' };
  const plain = { content: [text] };
  assert.equal(await deliverAgyChildMedia(plain, child), plain);
  const audio = { type: 'image', mimeType: 'audio/ogg', data: 'A'.repeat(200_000) };
  const video = { type: 'image', mimeType: 'video/mp4', data: 'B'.repeat(200_000) };
  const result = { content: [text, audio, video] };
  const reply = await deliverAgyChildMedia(result, child);
  assert.equal(prompts.length, 1);
  const [{ path, auth, blocks }] = prompts;
  assert.equal(path, '/media');
  assert.equal(auth, child.token);
  assert.deepEqual(blocks[1], { ...audio, type: 'audio' });
  assert.equal(blocks[2].resource.blob, video.data);
  assert.equal(blocks[2].resource.mimeType, video.mimeType);
  assert.deepEqual(reply.content.map(item => item.type), ['text', 'text']);
  assert.match(reply.content[1].text, /attached/);
  await assert.rejects(deliverAgyChildMedia(result, child), /409/);
});

test('AGY owners and standalone leads forward direct child messages only to /note, never to /wake or external notify', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ path: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(raw) });
    res.writeHead(204).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const token = 'Bearer test-child-note';
  const message = { customType: 'rubato.task.user-message', content: 'The user messaged st_a:\n\n잠깐 멈춰 줘.' };
  const local = [];
  const errors = [];
  const wakes = [];
  const approval = { RUBATO_AGY_APPROVAL_URL: `${origin}/form`, RUBATO_AGY_APPROVAL_TOKEN: 'Bearer lead' };
  for (const env of [
    { ...approval, RUBATO_AGY_CHILD_WAKE_URL: `${origin}/wake`, RUBATO_AGY_CHILD_WAKE_TOKEN: token },
    { RUBATO_AGY_CHILD_WAKE_URL: 'http://127.0.0.1:1/wake', RUBATO_AGY_CHILD_WAKE_TOKEN: token,
      RUBATO_AGY_CHILD_NOTE_URL: `${origin}/note` },
    approval,
    {}, // Without an approval channel the note stays local.
  ]) {
    const session = { async sendCustomMessage(note, options) { local.push({ note, options }); } };
    let knownThreadId;
    installAgyBackgroundNotifier({
      session, env, childWake: readAgyChildWakeConfig(env), getKnownThreadId: () => knownThreadId,
      getOrigin: () => ({ threadId: 'owner', runId: 'active' }),
      notify: (notice) => wakes.push(notice),
      onError: (error) => errors.push(error),
    });
    knownThreadId = 'lead-thread';
    await session.sendCustomMessage(message, { triggerTurn: false });
    await session.sendCustomMessage({ ...message, customType: 'unrelated' }, { triggerTurn: false });
  }
  const note = { path: '/note', method: 'POST', auth: token, body: { text: message.content, customType: message.customType } };
  assert.deepEqual(requests, [note, note, {
    ...note, auth: approval.RUBATO_AGY_APPROVAL_TOKEN, body: { ...note.body, threadId: 'lead-thread' },
  }]);
  assert.deepEqual(wakes, []);
  assert.deepEqual(errors, []);
  assert.equal(local.length, 8);
  assert.ok(local.every(({ options }) => options.triggerTurn === false));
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

test('plain MCP clients get unrouted agent completions, with the result text, from background_wait', async () => {
  const mailbox = createBackgroundMailbox();
  const session = { sessionManager: { appendCustomMessageEntry() {} }, async sendCustomMessage() {} };
  installAgyBackgroundNotifier({
    session,
    getOrigin: async () => null,
    notify: async () => { throw new Error('no thread to notify'); },
    onUnrouted: message => { const text = formatMailboxNotice(message); if (text) mailbox.push(text); },
  });
  const inner = createSessionMcpTools({
    listTools: () => [tool('Agent')],
    async executeTool() { return { content: [{ type: 'text', text: 'spawned a1' }] }; },
  });
  const tools = withBackgroundWait(inner, mailbox);
  assert.deepEqual(tools.list().map(item => item.name), ['Agent', BACKGROUND_WAIT_TOOL_NAME]);
  // Plain clients ask before every unannotated tool, so lookups say they change nothing.
  assert.equal(tools.list()[0].annotations, undefined);
  assert.deepEqual(tools.list()[1].annotations, { readOnlyHint: true, destructiveHint: false });
  assert.deepEqual(await tools.call('Agent', { value: 'x' }), { content: [{ type: 'text', text: 'spawned a1' }] });

  const started = Date.now();
  const empty = await tools.call(BACKGROUND_WAIT_TOOL_NAME, { timeout_seconds: 0.05 });
  assert.ok(Date.now() - started >= 40);
  assert.match(empty.content[0].text, /Nothing finished/);

  const waiting = tools.call(BACKGROUND_WAIT_TOOL_NAME, { timeout_seconds: 30 });
  // The runtime batches wakes, so the agent completion arrives wrapped one level down.
  await session.sendCustomMessage({
    customType: 'rubato-runtime:wake',
    content: 'completed a1\nresult: /tmp/a1/0.txt',
    details: [{
      customType: 'rubato.task.completion',
      details: [{ agentId: 'a1', status: 'completed', final_response: 'pong 2026-12-02', final_response_file: '/tmp/a1/0.txt' }],
    }],
  }, { triggerTurn: true });
  const text = (await waiting).content[0].text;
  assert.match(text, /completed a1/);
  assert.match(text, /--- Result of a1 ---\npong 2026-12-02/);
  assert.match((await tools.call(BACKGROUND_WAIT_TOOL_NAME, { timeout_seconds: 0 })).content[0].text, /Nothing finished/);
});

test('background_wait drains notices that arrived before the call and stops on abort', async () => {
  const mailbox = createBackgroundMailbox({ limit: 2 });
  mailbox.push('one'); mailbox.push('two'); mailbox.push('three');
  assert.deepEqual(await mailbox.wait({ timeoutMs: 10_000 }), ['two', 'three']);
  const abort = new AbortController();
  const pending = mailbox.wait({ timeoutMs: 10_000, signal: abort.signal });
  abort.abort();
  assert.deepEqual(await pending, []);
});

test('background_wait reads agent results from the task store even after a server restart', async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'agy-bgwait-'));
  try {
    const stateDir = resolveTaskStateDir(workspace);
    const write = (id, record) => {
      mkdirSync(path.join(stateDir, 'tasks'), { recursive: true });
      writeFileSync(path.join(stateDir, 'tasks', `${id}.json`), JSON.stringify(record));
    };
    write('st_done', { status: 'completed', final_response: 'pong 2026-12-02' });
    write('st_run', { status: 'running' });
    // A fresh server: empty mailbox, nothing in memory about either agent.
    const inner = createSessionMcpTools({ listTools: () => [], async executeTool() { throw new Error('unused'); } });
    const tools = withBackgroundWait(inner, createBackgroundMailbox(), { taskStateDir: stateDir });
    assert.ok(tools.list().find(item => item.name === BACKGROUND_WAIT_TOOL_NAME).inputSchema.properties.agent_ids);

    const pending = tools.call(BACKGROUND_WAIT_TOOL_NAME, { agent_ids: ['st_done', 'st_run'], timeout_seconds: 5 });
    setTimeout(() => write('st_run', { status: 'failed', error_message: 'model refused' }), 200);
    const text = (await pending).content[0].text;
    assert.match(text, /--- st_done: completed ---\npong 2026-12-02/);
    assert.match(text, /--- st_run: failed ---\nmodel refused/);
    assert.doesNotMatch(text, /still running/);

    write('st_slow', { status: 'running' });
    const started = Date.now();
    const slow = (await tools.call(BACKGROUND_WAIT_TOOL_NAME, { agent_ids: ['st_slow', '../x'], timeout_seconds: 0.3 })).content[0].text;
    assert.ok(Date.now() - started >= 250);
    assert.match(slow, /st_slow: still running/);
    assert.match(slow, /\.\.\/x: not an agent id/);
    assert.match(slow, /call background_wait again/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('tools/list answers from the last good list when the live registry is slow', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-list-cache-'));
  const cachePath = path.join(dir, 'cache', 'list.json');
  const opts = { cachePath, stamp: 'v1' };
  const slowList = (tools, ms = 40) => async () => { await new Promise(r => setTimeout(r, ms)); return tools; };
  try {
    assert.deepEqual(await listToolsWithCache(async () => [{ name: 'a' }], { ...opts, waitMs: 1000 }), [{ name: 'a' }]);
    assert.deepEqual(JSON.parse(readFileSync(cachePath, 'utf8')), { stamp: 'v1', tools: [{ name: 'a' }] });
    let release;
    const slowLive = new Promise(resolve => { release = resolve; });
    assert.deepEqual(await listToolsWithCache(() => slowLive, { ...opts, waitMs: 20 }), [{ name: 'a' }]);
    release([{ name: 'b' }]);
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && JSON.parse(readFileSync(cachePath, 'utf8')).tools?.[0]?.name !== 'b') {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(JSON.parse(readFileSync(cachePath, 'utf8')).tools, [{ name: 'b' }]);
    // A list saved by other server code is never served.
    assert.deepEqual(await listToolsWithCache(slowList([{ name: 'c' }]), { cachePath, stamp: 'v2', waitMs: 10 }), [{ name: 'c' }]);
    rmSync(cachePath);
    assert.deepEqual(await listToolsWithCache(slowList([{ name: 'd' }]), { ...opts, waitMs: 10 }), [{ name: 'd' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readAgyChildWakeConfig validates loopback wake/awaiting URLs and formatAgyChildWakePayload preserves customType', () => {
  assert.equal(readAgyChildWakeConfig({}), null);
  assert.equal(
    readAgyChildWakeConfig({ RUBATO_AGY_CHILD_WAKE_URL: 'http://evil.example/wake', RUBATO_AGY_CHILD_WAKE_TOKEN: 'Bearer x' }),
    null,
  );
  assert.deepEqual(
    readAgyChildWakeConfig({
      RUBATO_AGY_CHILD_WAKE_URL: 'http://127.0.0.1:41234/wake',
      RUBATO_AGY_CHILD_WAKE_TOKEN: 'Bearer tok',
      RUBATO_AGY_CHILD_AWAITING_URL: 'http://127.0.0.1:41234/awaiting',
    }),
    {
      wakeUrl: 'http://127.0.0.1:41234/wake',
      token: 'Bearer tok',
      awaitingUrl: 'http://127.0.0.1:41234/awaiting',
    },
  );
  const payload = formatAgyChildWakePayload({
    customType: 'senpi-terminal:notification',
    content: 'Background bash finished (exit 0).',
  });
  assert.equal(payload.customType, 'senpi-terminal:notification');
  assert.match(payload.text, /Background bash finished/);
  assert.match(payload.text, /not a new user instruction/);
});

test('Agent replies point plain clients at background_wait with the new agent id', async () => {
  const inner = createSessionMcpTools({
    listTools: () => [tool('Agent')],
    async executeTool() { return { content: [{ type: 'text', text: 'Started agent pong check (st_01a232c5, running). Completion status is automatically delivered.' }] }; },
  });
  const tools = withBackgroundWait(inner, createBackgroundMailbox(), { taskStateDir: '/nonexistent' });
  const result = await tools.call('Agent', { value: 'x' });
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].text, 'To get the result, call background_wait with agent_ids ["st_01a232c5"].');
});

test('normalizeAgyToolEnv preserves team member role and sets RUBATO_MEMBER_TOOLS_ONLY', () => {
  const memberEnv = normalizeAgyToolEnv(
    { RUBATO_TASK_MEMBER: 'run-1::owner', RUBATO_PI_ROLE: 'verifier' },
    '/tmp/home',
    '/tmp/agent',
  );
  assert.equal(isAgyTeamMemberEnv(memberEnv), true);
  assert.equal(memberEnv.RUBATO_PI_ROLE, 'verifier');
  assert.equal(memberEnv.RUBATO_MEMBER_TOOLS_ONLY, '1');

  const defaultMember = normalizeAgyToolEnv(
    { RUBATO_TASK_MEMBER: 'run-1::owner' },
    '/tmp/home',
    '/tmp/agent',
  );
  assert.equal(defaultMember.RUBATO_PI_ROLE, 'owner');

  const leadEnv = normalizeAgyToolEnv({}, '/tmp/home', '/tmp/agent');
  assert.equal(isAgyTeamMemberEnv(leadEnv), false);
  assert.equal(leadEnv.RUBATO_PI_ROLE, 'lead');
  assert.equal(leadEnv.RUBATO_MEMBER_TOOLS_ONLY, undefined);
});

test('installAgyBackgroundNotifier retries team wakes and records session entry only after delivery succeeds', async () => {
  const appended = [];
  const delivered = [];
  const errors = [];
  let attempts = 0;
  const session = {
    sessionManager: {
      appendCustomMessageEntry(customType, content, display, details) {
        appended.push({ customType, content, display, details });
      },
    },
    async sendCustomMessage() {},
  };
  installAgyBackgroundNotifier({
    session,
    getOrigin: async () => ({ threadId: 't-agy-1', runId: 'run-9' }),
    notify: async (notice) => {
      attempts += 1;
      if (attempts < 2) throw new Error('transient socket error');
      delivered.push(notice);
    },
    onError: (err) => errors.push(err.message),
    retryMs: 10,
    maxRetries: 5,
  });
  await session.sendCustomMessage(
    {
      customType: 'rubato.team.message',
      content: [{ type: 'text', text: 'Team batch ready' }],
      display: false,
      details: { messageId: 'msg-42' },
    },
    { triggerTurn: true },
  );
  assert.equal(attempts, 2);
  assert.equal(errors.length, 1);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].id, 'agy-team:msg-42');
  assert.equal(appended.length, 1);
  assert.equal(appended[0].details.messageId, 'msg-42');
});

test('persisted AGY origin round-trips across restarts', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-origin-'));
  try {
    assert.equal(readPersistedAgyOrigin(dir, 'thread-1'), null);
    assert.equal(savePersistedAgyOrigin(dir, { threadId: 'thread-1', runId: 'run-7' }), true);
    assert.deepEqual(readPersistedAgyOrigin(dir, 'thread-1'), { threadId: 'thread-1', runId: 'run-7' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeAgyToolEnv never assigns lead role to standalone AGY child wake environments', () => {
  const childEnv = normalizeAgyToolEnv(
    {
      RUBATO_AGY_CHILD_WAKE_URL: 'http://127.0.0.1:41234/wake',
      RUBATO_AGY_CHILD_WAKE_TOKEN: 'Bearer tok',
    },
    '/tmp/home',
    '/tmp/agent',
  );
  assert.equal(childEnv.RUBATO_PI_ROLE, 'agent');

  const coercedLead = normalizeAgyToolEnv(
    {
      RUBATO_AGY_CHILD_WAKE_URL: 'http://127.0.0.1:41234/wake',
      RUBATO_AGY_CHILD_WAKE_TOKEN: 'Bearer tok',
      RUBATO_PI_ROLE: 'lead',
    },
    '/tmp/home',
    '/tmp/agent',
  );
  assert.equal(coercedLead.RUBATO_PI_ROLE, 'agent');
});

test('collectSessionPendingWork aggregates awaited wakes and all *.pending-work handlers', async () => {
  const session = {
    extensionRunner: {
      extensions: [
        {
          rpcHandlers: new Map([
            ['rubato.terminal.awaited-wakes', async () => ({ items: [{ id: 'bash_1', description: 'build' }] })],
            ['rubato.terminal.pending-work', async () => ({ active: 1, undelivered: 0, watching: 2, runningBackgrounds: 3 })],
          ]),
        },
        {
          rpcHandlers: new Map([
            ['rubato.task.pending-work', async () => ({ active: 2, undelivered: 1 })],
            ['rubato.codemode.pending-work', async () => ({ active: 1, undelivered: 0 })],
          ]),
        },
      ],
    },
  };
  assert.deepEqual(await collectSessionPendingWork(session), {
    items: [{ id: 'bash_1', description: 'build' }],
    active: 4,
    undelivered: 1,
    watching: 2,
    runningBackgrounds: 3,
  });
});

test('batched rubato-runtime:wake team notices use deterministic ids, never persist when unrouted, and retry past maxRetries', async () => {
  const batched = {
    customType: 'rubato-runtime:wake',
    content: 'Teammate finished verification.',
    display: false,
    details: [
      { customType: 'rubato.team.message', details: { messageId: 'msg-b2' } },
      { customType: 'rubato.team.message', details: { messageIds: ['msg-b1', 'msg-b2'] } },
    ],
  };
  assert.deepEqual(extractTeamMessageIds(batched), ['msg-b2', 'msg-b1']);
  assert.equal(stableBackgroundNoticeId(batched), 'agy-team:msg-b1,msg-b2');
  assert.equal(stableBackgroundNoticeId(batched), stableBackgroundNoticeId(batched));

  const appended = [];
  const delivered = [];
  let originCalls = 0;
  let notifyCalls = 0;
  const session = {
    sessionManager: {
      appendCustomMessageEntry(...args) {
        appended.push(args);
      },
    },
    async sendCustomMessage() {},
  };
  installAgyBackgroundNotifier({
    session,
    getOrigin: async () => {
      originCalls += 1;
      return originCalls < 2 ? null : { threadId: 't-batch', runId: 'r-batch' };
    },
    notify: async (notice) => {
      notifyCalls += 1;
      // Fail past maxRetries=2 to prove durable team wakes never abandon delivery.
      if (notifyCalls < 4) throw new Error('engine restarting');
      delivered.push(notice);
    },
    retryMs: 5,
    maxRetries: 2,
  });
  await session.sendCustomMessage(batched, { triggerTurn: true });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].id, 'agy-team:msg-b1,msg-b2');
  assert.equal(appended.length, 1);

  // Non-durable wake must reject on retry exhaustion instead of masquerading as success.
  const nonDurableSession = {
    sessionManager: { appendCustomMessageEntry() {} },
    async sendCustomMessage() {},
  };
  installAgyBackgroundNotifier({
    session: nonDurableSession,
    getOrigin: async () => ({ threadId: 't-non', runId: 'r-non' }),
    notify: async () => { throw new Error('permanent failure'); },
    retryMs: 5,
    maxRetries: 2,
  });
  await assert.rejects(
    nonDurableSession.sendCustomMessage(
      { customType: 'senpi-terminal:notification', content: 'done', display: false },
      { triggerTurn: true },
    ),
    /permanent failure/,
  );
});

test('native Pi and AGY ACP regular + companion expose identical slim descriptions without all-caps boosters', () => {
  const rawTools = [
    { name: 'Agent', description: 'Verbose stock Agent prose MUST be replaced', parameters: schema },
    { name: 'team_create', description: 'Verbose stock team_create prose MUST be replaced', parameters: schema },
    { name: 'bash', description: 'Verbose stock bash prose', parameters: schema },
    { name: 'todo', description: 'Verbose stock todo prose', parameters: schema },
    { name: 'monitor', description: 'Verbose stock monitor prose', parameters: schema },
    { name: 'reply', description: 'Send a message to the user.', parameters: schema },
  ];
  const regularMcp = createSessionMcpTools({
    listTools: () => rawTools.map(entry => withSlimToolDescription(entry)),
    executeTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  });
  // Companion AGY ACP reads session.getAllTools(), which parity-gaps patches via slimToolDescription.
  const companionSession = {
    getCallableToolNames: () => ['Agent', 'bash', 'reply'],
    getAllTools: () => rawTools
      .filter(entry => ['Agent', 'bash', 'reply'].includes(entry.name))
      .map(entry => ({ ...entry, description: slimToolDescription(entry.name, entry.description), exposure: 'direct' })),
    getToolDefinition: () => undefined,
  };
  const companionMcp = createSessionMcpTools({
    listTools: () => listSessionMcpTools(companionSession),
    executeTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  });

  const pressurePattern = /\b(MUST|NEVER|ALWAYS|CRITICAL|IMPORTANT)\b/;
  for (const listed of regularMcp.list()) {
    const expected = slimToolDescription(listed.name, rawTools.find(t => t.name === listed.name).description);
    assert.equal(listed.description, expected, `regular AGY ACP matches native Pi for ${listed.name}`);
    assert.doesNotMatch(listed.description, pressurePattern, `${listed.name} has no all-caps pressure boosters`);
    assert.doesNotMatch(listed.description, /Model allocation from Settings/, `${listed.name} must not carry dynamic allocation suffix`);
  }
  for (const listed of companionMcp.list()) {
    const expected = slimToolDescription(listed.name, rawTools.find(t => t.name === listed.name).description);
    assert.equal(listed.description, expected, `companion AGY ACP matches native Pi for ${listed.name}`);
    assert.doesNotMatch(listed.description, pressurePattern, `companion ${listed.name} has no all-caps pressure boosters`);
    assert.doesNotMatch(listed.description, /Model allocation from Settings/, `companion ${listed.name} must not carry dynamic allocation suffix`);
  }
  // Already-slimmed tools from patched session.getAllTools() are idempotent through withSlimToolDescription.
  const alreadySlimAgent = { name: 'Agent', description: slimToolDescription('Agent', 'raw'), parameters: schema };
  assert.equal(withSlimToolDescription(alreadySlimAgent).description, alreadySlimAgent.description);
  assert.equal(withSlimToolDescription({ name: 'bash', description: 'raw' }).description, SLIM_DESCRIPTIONS.bash);
  assert.match(defaultCacheStamp(), /parity-gaps\/slim\.mjs:/);
});

test('AGY in-memory session (empty branch) enforces model-guide injection, pre-read gate, mid-window refresh, and deferred note tool', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-agy-mg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'agent-allocation.json');
  const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath };
  const rawSkill = readFileSync(path.join(import.meta.dirname, '../../skills/model-guide/SKILL.md'), 'utf8');

  const handlers = {};
  const registered = new Map();
  const pi = {
    on: (name, fn) => (handlers[name] ??= []).push(fn),
    registerTool: (tool) => registered.set(tool.name, tool),
  };
  installModelGuideRuntime(pi, { env, configPath, connected: new Set(['anthropic']) });
  // AGY ACP runs an in-memory session whose branch is always empty ([]).
  const agyCtx = { sessionManager: { getBranch: () => [] } };
  const callHook = event => handlers.tool_call[0](event, agyCtx);
  const resultHook = event => handlers.tool_result.map(fn => fn(event, agyCtx)).find(Boolean);

  assert.equal((await callHook({ toolName: 'Agent', toolCallId: 'a1', input: {} }))?.reason, AGENT_DISPATCH_BLOCK);
  await callHook({ toolName: 'read', toolCallId: 'r1', input: { path: '~/.agents/skills/dispatching/SKILL.md' } });
  resultHook({ toolName: 'read', toolCallId: 'r1', isError: false, content: [{ type: 'text', text: 'ok' }] });
  await callHook({ toolName: 'read', toolCallId: 'r2', input: { path: '~/.agents/skills/model-guide/SKILL.md' } });
  const injected = resultHook({ toolName: 'read', toolCallId: 'r2', isError: false, content: [{ type: 'text', text: rawSkill }] });
  assert.match(injected.content[0].text, /- Primary models: anthropic\/claude-opus-5-6 \(high\)/);
  const quotaMatch = rawSkill.match(new RegExp(`${QUOTA_SPREAD_START}([\\s\\S]*?)${QUOTA_SPREAD_END}`));
  assert.ok(quotaMatch, 'model-guide/SKILL.md defines quota spread markers');
  const quotaBlock = quotaMatch[1].trim();
  assert.ok(quotaBlock.length > 0);
  assert.equal(injected.content[0].text.includes(quotaBlock), false, 'considerQuota defaults to false');
  assert.match(injected.content[0].text, /Quota-aware selection is off in Settings › Models/);
  assert.equal(await callHook({ toolName: 'Agent', toolCallId: 'a2', input: {} }), undefined);

  // Saving a note via deferred tool updates config and triggers model-guide-only refresh on next spawn.
  const noteTool = registered.get(ALLOCATION_NOTE_TOOL);
  assert.ok(noteTool && noteTool.exposure === undefined);
  await noteTool.execute('n1', { action: 'add', text: 'AGY standing preference.' });
  assert.equal((await callHook({ toolName: 'team_create', toolCallId: 't1', input: {} }))?.reason, MODEL_GUIDE_REFRESH_BLOCK);
  await callHook({ toolName: 'read', toolCallId: 'r3', input: { path: '~/.agents/skills/model-guide/SKILL.md' } });
  const refreshed = resultHook({ toolName: 'read', toolCallId: 'r3', isError: false, content: [{ type: 'text', text: rawSkill }] });
  assert.match(refreshed.content[0].text, /- Note: AGY standing preference\./);
  assert.equal(await callHook({ toolName: 'team_create', toolCallId: 't2', input: {} }), undefined);
});

test('AGY ACP exposes report_broken_environment directly for teammates/unattended runs and via search for interactive leads', () => {
  const interactiveTool = createBrokenEnvTool({ env: {} });
  const unattendedTool = createBrokenEnvTool({ env: { RUBATO_UNATTENDED: '1' } });
  assert.equal(interactiveTool.exposure, 'search');
  assert.equal(unattendedTool.exposure, 'direct');
  assert.equal(withSlimToolDescription(interactiveTool).description, SLIM_DESCRIPTIONS[REPORT_BROKEN_ENV_TOOL]);
  assert.equal(withSlimToolDescription(interactiveTool).description, BROKEN_ENV_TOOL_DESCRIPTION);
  assert.match(withSlimToolDescription(interactiveTool).description, /Fix issues within your own scope directly instead of reporting them\./);

  const makeSession = (brokenTool, { exposure = brokenTool.exposure, callable = ['read'] } = {}) => ({
    getCallableToolNames: () => callable,
    getAllTools: () => [
      { name: 'read', description: 'Read a file.', parameters: schema, exposure: 'direct' },
      { ...brokenTool, exposure, allowLazyActivation: true },
    ],
    getToolDefinition: () => undefined,
  });

  // Interactive lead: searchable, NOT always-loaded
  const leadSession = makeSession(interactiveTool);
  assert.equal(agyLeadAlwaysLoadTools(leadSession, {}).includes(REPORT_BROKEN_ENV_TOOL), false);
  assert.equal(listSessionMcpTools(leadSession).some(t => t.name === REPORT_BROKEN_ENV_TOOL), true);

  // Unattended lead/worker: always-loaded whether tool-search classifies it as search or direct
  const unattendedSearchSession = makeSession(unattendedTool, { exposure: 'search' });
  const unattendedDirectSession = makeSession(unattendedTool, { exposure: 'direct', callable: ['read', REPORT_BROKEN_ENV_TOOL] });
  assert.equal(agyLeadAlwaysLoadTools(unattendedSearchSession, { RUBATO_UNATTENDED: '1' }).includes(REPORT_BROKEN_ENV_TOOL), true);
  assert.equal(agyLeadAlwaysLoadTools(unattendedDirectSession, { RUBATO_UNATTENDED: '1' }).includes(REPORT_BROKEN_ENV_TOOL), true);

  // AGY team member: always-loaded via TEAM_MEMBER_DIRECT_TOOLS
  assert.equal(agyMemberAlwaysLoadTools(makeSession(interactiveTool)).includes(REPORT_BROKEN_ENV_TOOL), true);
});

test('agyLeadAlwaysLoadTools keeps session_list and session_search direct only when registered directly', () => {
  const schema = { type: 'object', properties: {} };
  const withSessionTools = {
    getCallableToolNames: () => ['read', 'tool_search', 'memory_search', 'session_list', 'session_search'],
    getAllTools: () => [
      { name: 'read', description: 'Read.', parameters: schema, exposure: 'direct' },
      { name: 'tool_search', description: 'Search tools.', parameters: schema, exposure: 'direct' },
      { name: 'memory_search', description: 'Search memory.', parameters: schema, exposure: 'direct' },
      { name: 'session_list', description: 'List sessions.', parameters: schema, exposure: 'direct' },
      { name: 'session_search', description: 'Search sessions.', parameters: schema, exposure: 'direct' },
      { name: 'session_read', description: 'Read session.', parameters: schema, exposure: 'search' },
    ],
    getToolDefinition: () => undefined,
  };
  assert.deepEqual(
    agyLeadAlwaysLoadTools(withSessionTools),
    ['read', 'tool_search', 'memory_search', 'session_list', 'session_search'],
  );

  // When externalLeadTools is disabled, sessionLink is absent so session_* tools are not registered.
  const withoutSessionTools = {
    getCallableToolNames: () => ['read', 'tool_search', 'memory_search'],
    getAllTools: () => [
      { name: 'read', description: 'Read.', parameters: schema, exposure: 'direct' },
      { name: 'tool_search', description: 'Search tools.', parameters: schema, exposure: 'direct' },
      { name: 'memory_search', description: 'Search memory.', parameters: schema, exposure: 'direct' },
    ],
    getToolDefinition: () => undefined,
  };
  assert.deepEqual(agyLeadAlwaysLoadTools(withoutSessionTools), ['read', 'tool_search', 'memory_search']);
});

test('AGY pins a detached job to the starting run; Stop retires late exits even without a T3 destination', async () => {
  for (const mailbox of [false, true]) {
    const events = new Map(), delivered = [];
    let runId = 'old';
    const session = { async abort() {}, resourceLoader: { eventBus: { on(name, fn) { events.set(name, fn); } } } };
    installAgyBackgroundNotifier({
      session,
      getOrigin: async () => mailbox ? null : { threadId: 't', runId },
      notify: async notice => delivered.push(notice.runId),
      onUnrouted: mailbox ? async message => delivered.push(message.content) : undefined,
    });
    const start = key => events.get('rubato.background.started')({ key });
    const finish = key => session.sendCustomMessage({ customType: 'senpi-codemode:detached-eval',
      content: key, details: { backgroundNoticeKey: key } }, { triggerTurn: true });
    start('eval:a');
    runId = 'next';
    start('eval:a');
    await session.abort('system');
    await finish('eval:a');
    start('eval:b');
    await session.abort();
    runId = 'fresh';
    await finish('eval:b');
    start('eval:c');
    await finish('eval:c');
    assert.deepEqual(delivered, mailbox ? ['eval:a', 'eval:c'] : ['old', 'fresh']);
  }
});

test('AGY does not acknowledge unrouted task completions and retracts implicit report keys', async () => {
  const events = new Map(), sent = [], cancelled = [], recorded = [];
  let origin = null;
  const session = { resourceLoader: { eventBus: { on(name, fn) { events.set(name, fn); } } },
    sessionManager: { appendCustomMessageEntry(type) { recorded.push(type); } } };
  installAgyBackgroundNotifier({
    session, getOrigin: async () => origin, notify: async notice => sent.push(notice.id),
    cancelNotice: async notice => cancelled.push(notice.id),
  });
  const task = { customType: 'rubato-runtime:wake', content: 'done',
    details: [{ customType: 'rubato.task.completion', details: [{ agentId: 'a', runEpoch: 2 }] }] };
  const send = message => session.sendCustomMessage(message, { triggerTurn: true });
  await send(task);
  assert.deepEqual(recorded, []);
  origin = { threadId: 't', runId: 'r' };
  await send(task);
  await send(task);
  await send({ customType: 'rubato:research-completion', content: 'done', details: { id: 'b' } });
  await send({ customType: 'rubato.team.message', content: 'hi', details: { messageId: 'c' } });
  for (const key of ['task:a@2', 'research:b', 'mail:c']) events.get('rubato.background.consumed')({ key });
  assert.equal(sent.length, 3);
  assert.deepEqual(cancelled, sent);
});

test('AGY validates after destination lookup, deduplicates outstanding sends and retracts during acknowledgement', async () => {
  const destination = Promise.withResolvers();
  const started = Promise.withResolvers();
  const sent = Promise.withResolvers();
  const accepted = Promise.withResolvers();
  const events = new Map();
  const session = { resourceLoader: { eventBus: { on(name, fn) { events.set(name, fn); return () => events.delete(name); } } } };
  const deliveries = [], cancelled = [];
  installAgyBackgroundNotifier({
    session,
    getOrigin: () => { started.resolve(); return destination.promise; },
    notify: notice => { deliveries.push(notice); sent.resolve(); return accepted.promise; },
    cancelNotice: async notice => { await new Promise(resolve => setImmediate(resolve)); cancelled.push(notice.id); },
  });
  const submit = key => session.sendCustomMessage({ customType: 'senpi-terminal:notification', content: key,
    details: { backgroundNoticeKey: key } }, { triggerTurn: true });
  const read = key => events.get('rubato.background.consumed')({ key });
  const pending = Promise.all([submit('terminal:a'), submit('terminal:b'), submit('terminal:b')]);
  await started.promise;
  read('terminal:a');
  destination.resolve({ threadId: 't1', runId: 'r1' });
  await sent.promise;
  read('terminal:b');
  accepted.resolve();
  await pending;
  assert.deepEqual(deliveries.map(item => item.text.split('\n')[0]), ['terminal:b']);
  assert.deepEqual(cancelled, [deliveries[0].id]);
});

test('installAgyBackgroundNotifier drops pre-consumed wakes and retracts already-sent wakes on consumption', async () => {
  const listeners = new Map();
  const session = {
    resourceLoader: {
      eventBus: {
        on: (event, fn) => {
          (listeners.get(event) ?? listeners.set(event, []).get(event)).push(fn);
          return () => {};
        },
      },
    },
    sessionManager: { appendCustomMessageEntry: () => {} },
  };
  const emit = (event, payload) => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  };
  const delivered = [];
  const cancelled = [];
  installAgyBackgroundNotifier({
    session,
    getOrigin: async () => ({ threadId: 'thread-1', runId: 'run-1' }),
    notify: async (notice) => { delivered.push(notice); },
    cancelNotice: async (notice) => { cancelled.push(notice); },
  });

  // 1. Consumed BEFORE notify fires: pre-delivery stale gate drops it completely.
  emit('rubato.background.consumed', { key: 'terminal:bash_1' });
  await session.sendCustomMessage(
    { customType: 'senpi-terminal:notification', content: 'bash_1 done', display: false, details: { backgroundNoticeKey: 'terminal:bash_1' } },
    { triggerTurn: true },
  );
  assert.equal(delivered.length, 0);
  assert.equal(cancelled.length, 0);

  // 2. Delivered mid-turn, THEN consumed via bash_output: retracts the exact queued notice id.
  await session.sendCustomMessage(
    { customType: 'senpi-terminal:notification', content: 'bash_47 done', display: false, details: { backgroundNoticeKey: 'terminal:bash_47' } },
    { triggerTurn: true },
  );
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].id, /^agy-bg:[a-f0-9]+:terminal:bash_47$/);

  emit('rubato.background.consumed', { key: 'terminal:bash_47' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(cancelled, [{ id: delivered[0].id, threadId: 'thread-1', runId: 'run-1' }]);

  // 3. Multi-key eval batch retracts only once every key in the batch has been consumed.
  await session.sendCustomMessage(
    { customType: 'senpi-codemode:detached-eval', content: 'c1+c2', display: false, details: { backgroundNoticeKeys: ['eval:c1', 'eval:c2'] } },
    { triggerTurn: true },
  );
  assert.equal(delivered.length, 2);
  emit('rubato.background.consumed', { key: 'eval:c1' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(cancelled.length, 1, 'partial consumption must not retract the whole batch');
  emit('rubato.background.consumed', { key: 'eval:c2' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(cancelled.length, 2);
  assert.equal(cancelled[1].id, delivered[1].id);
});

test('child and approval MCP gates use only their own authenticated loopback snapshot', async t => {
  const { bindAgySkillReads } = await import('../agy-native-tools.mjs');
  const { allocationConfigStamp } = await import('../../pi-runtime/features/session-link/agent-allocation.mjs');
  const env = { HOME: '/nonexistent-rubato-test' };
  let granted = 'Bearer child';
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/skill-reads' || req.headers.authorization !== granted) return res.writeHead(403).end();
    res.end(JSON.stringify({ dispatching: true, modelGuideStamp: allocationConfigStamp({ env }), windowGeneration: 0 }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const gate = vars => {
    const sessionManager = {}, handlers = {};
    bindAgySkillReads(sessionManager, vars);
    installModelGuideRuntime({ on: (name, fn) => { handlers[name] = fn; } }, { env });
    return () => handlers.tool_call({ toolName: 'Agent' }, { sessionManager });
  };
  const approval = { RUBATO_AGY_APPROVAL_URL: `${url}/form`, RUBATO_AGY_APPROVAL_TOKEN: 'Bearer lead' };
  const lead = gate(approval);
  const child = gate({ ...approval, RUBATO_AGY_CHILD_WAKE_URL: `${url}/wake`, RUBATO_AGY_CHILD_WAKE_TOKEN: 'Bearer child' });
  assert.equal(await child(), undefined);
  assert.equal((await lead()).block, true);
  granted = 'Bearer lead';
  assert.equal(await lead(), undefined);
  assert.equal((await child()).block, true);
});
