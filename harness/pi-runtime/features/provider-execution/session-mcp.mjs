import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

// The external model cannot see the bound Rubato session's tool activation.
// Discovery must carry the selected call schemas, not promise a new client tool set.
const CALL_TOOL_NAME = 'call_tool';
const MEDIA_PLAN = Symbol('native-media-plan');
const CALL_TOOL_DEFINITION = Object.freeze({
  name: CALL_TOOL_NAME,
  description: 'Call a deferred Rubato tool discovered via tool_search (or any tool in this session not directly declared). '
    + 'Pass the tool\'s bare name (for example "session_delete" or "memory") and its arguments object.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 1, description: 'Bare tool name returned by tool_search.' },
      arguments: { type: 'object', description: 'Tool arguments object matching the tool\'s inputSchema.' },
    },
  },
});

function toolDefinition(tool, { deferredInvoker = false } = {}) {
  return {
    name: tool.name,
    description: tool.name === 'tool_search'
      ? 'Search tools by capability and return matching names, descriptions and input schemas. '
        + (deferredInvoker
          ? 'Call a returned tool directly if it is declared on this MCP server, or via call_tool({ name, arguments }) for deferred tools; no separate activation is needed. '
          : 'Call a returned tool directly through this MCP server; no separate activation is needed. ')
        + 'If you already know a tool and its inputs, call it without searching.'
      : tool.description,
    inputSchema: tool.parameters,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

// A provider's built-in reader cannot enforce the session's custom file rules.
export function nativeReadAllowed(session) {
  const flags = session?.extensionRunner?.getFlagValues();
  return Boolean(flags && !flags.get('permission') &&
    (!flags.get('permission-preset') || flags.get('permission-preset') === 'full-access') &&
    listDirectSessionMcpTools(session).some(tool => tool.name === 'read'));
}

// ACP may ask for a single file outside the workspace. Apply the same
// pre-execution decision as a Rubato read, without reading the file twice.
export async function authorizeNativeRead(session, toolCallId, path) {
  if (!nativeReadAllowed(session) || !session.agent.beforeToolCall) return false;
  const args = { path };
  const toolCall = { type: 'toolCall', name: 'read', id: toolCallId, arguments: args };
  const result = await session.agent.beforeToolCall({ toolCall, args });
  return !result?.block && args.path === path;
}

/** Include Rubato's lazily discoverable tools, not just this turn's loaded tools. */
export function listSessionMcpTools(session, { nativeRead = false } = {}) {
  const callable = new Set(session.getCallableToolNames());
  const tools = session.getAllTools().filter(tool => tool.exposure !== 'hidden' &&
    (callable.has(tool.name) || (tool.allowLazyActivation !== false &&
      // MCP owns its search catalog separately from extension search exposure.
      (tool.exposure === 'search' || session.getToolDefinition(tool.name)?.mcpExposure === 'search'))));
  // Project only the MCP inventory, including search and call_tool authorization.
  // The kernel still calls session.executeTool('read') with the normal policy.
  if (!nativeRead) return tools;
  const projected = tools.filter(tool => tool.name !== 'read').map(tool => tool.name !== 'eval' ? tool : {
    ...tool,
    description: `${tool.description}\nInside a cell, read(path) and tool.read({path, offset, limit}) read text. ` +
      'The native read_file (including media) is a separate agent tool, not a cell function.',
  });
  const fields = tools.find(tool => tool.name === 'read')?.parameters?.properties;
  if (fields?.estimateOnly && callable.has('read')) {
    projected.push({
      name: 'media_plan', [MEDIA_PLAN]: true,
      description: 'Video/audio metadata, token estimate, and temporary clip preparation for native read_file. ' +
        'read_file opens audio and videos up to ~30 MB directly without a plan. ' +
        'Because AGY inlines the full raw file bytes per request regardless of VideoOptions, a single video over ~30 MB or multiple large media files read in parallel can exceed the request wire budget and be silently omitted: read large media one at a time, and use prepareVideo to cut lossless MP4/WebM segments for native read_file.',
      parameters: { type: 'object', required: ['path'], additionalProperties: false, properties: {
        path: fields.path, offset: fields.offset, limit: fields.limit, fps: fields.fps, layers: fields.layers,
        resolution: { type: 'string', enum: ['low', 'high'], description: 'Native video MediaResolution' },
        prepareAudio: { type: 'string', enum: ['mp3', 'wav'], description: 'Instead of an estimate alone, prepare a temporary MP3 or PCM WAV of this interval for read_file. Audio only; expires after this turn.' },
        prepareVideo: { type: 'boolean', description: 'Instead of an estimate alone, cut a lossless temporary MP4/WebM segment (under ~30 MB) of this interval for native read_file. Video only; expires after this turn.' },
      } },
    });
  }
  return projected;
}

/** Only this session's directly callable tools (excludes deferred search-only tools). */
export function listDirectSessionMcpTools(session) {
  const callable = new Set(session.getCallableToolNames());
  return session.getAllTools().filter(tool => tool.exposure !== 'hidden' && callable.has(tool.name));
}

// MCP-facing view of one live native session. The host supplies both capabilities;
// a client cannot select the session, its cwd, or a different tool executor.
export function createSessionMcpTools({ listTools, listDirectTools, executeTool, signal, alwaysLoad = [], deferredInvoker = false }) {
  if (typeof listTools !== 'function' || typeof executeTool !== 'function') {
    throw new TypeError('Session MCP needs a bound tool inventory and executor');
  }
  const denied = text => ({ isError: true, content: [{ type: 'text', text }] });
  const isVisibleTool = tool => Boolean(tool && /^[A-Za-z0-9_.-]{1,128}$/.test(tool.name) && tool.parameters?.type === 'object');
  function visibleTools() {
    return listTools().filter(isVisibleTool)
      // Discovery/activation must not reorder an otherwise identical model
      // tool prefix. Authority is still re-evaluated on every call.
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  }
  async function call(name, args = {}, options = {}) {
    const signals = [signal, options.signal].filter(Boolean);
    const activeSignal = signals.length === 2 ? AbortSignal.any(signals) : signals[0];
    activeSignal?.throwIfAborted();
    if (deferredInvoker && name === CALL_TOOL_NAME) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) return denied('Tool arguments must be an object');
      const target = typeof args.name === 'string' ? args.name.trim() : '';
      if (!target || target === CALL_TOOL_NAME) return denied('call_tool requires a valid target tool name');
      const targetArgs = args.arguments === undefined ? {} : args.arguments;
      return call(target, targetArgs, options);
    }
    // Check current authority at execution time, not just during discovery.
    const selected = listTools().find(tool => tool?.name === name && isVisibleTool(tool));
    if (!selected) {
      return denied('Tool not available in this session');
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return denied('Tool arguments must be an object');
    try {
      const execution = { signal: activeSignal, activateInactiveTool: true };
      // Same read authorization, path resolution and meter as a local read.
      // Never re-expose the underlying tool via call_tool.
      let result;
      if (selected[MEDIA_PLAN]) {
        const { path, offset, limit, fps, layers, resolution, prepareAudio, prepareVideo } = args;
        const interval = { path, ...(offset != null && { offset }), ...(limit != null && { limit }) };
        const view = prepareAudio === 'wav' || prepareAudio === 'mp3'
          ? { layers: 'audio', audioFormat: prepareAudio }
          : prepareVideo === true
            ? { ...(fps != null && { fps }), ...(layers && { layers }), ...(resolution && { resolution }), prepareVideo: true }
          : { ...(fps != null && { fps }), ...(layers && { layers }), ...(resolution && { resolution }), estimateOnly: true };
        result = await executeTool('read', { ...interval, ...view }, execution);
      } else {
        result = await executeTool(name, args, execution);
      }
      activeSignal?.throwIfAborted();
      if (name === 'tool_search' && !result.isError && Array.isArray(result.details?.activated)) {
        // Use the search owner's bounded selection, plus any already-active visible tools whose
        // exact name was queried (tool_search only activates deferred tools, so without this a
        // model querying "session_create" or "edit" could mistake an active tool for missing).
        const available = new Map(visibleTools().map(tool => [tool.name, tool]));
        const queryTokens = String(args?.query ?? '').toLowerCase().split(/[^a-z0-9_.-]+/).filter(Boolean);
        const directMatches = queryTokens.filter(token => available.has(token) && token !== 'tool_search');
        const tools = [...new Set([...directMatches, ...result.details.activated])]
          .map(toolName => available.get(toolName)).filter(Boolean).map(t => toolDefinition(t, { deferredInvoker }));
        return { content: [{ type: 'text', text: JSON.stringify({
          instructions: tools.length
            ? (deferredInvoker
              ? 'Call a returned tool directly if it is declared on this MCP server, or call it via call_tool({ name, arguments }) using its bare name and inputSchema. No further search or activation is needed.'
              : 'Call these tools directly through this MCP server using their names and inputSchema. No further search or activation is needed.')
            : 'No callable tools matched. Try a different query.',
          tools,
        }) }] };
      }
      return {
        content: result.content.map(item => {
          if (item.type === 'image') return { type: 'image', data: item.data, mimeType: item.mimeType };
          if (item.type === 'text') return { type: 'text', text: item.text };
          return { type: 'text', text: '[Unsupported tool result content]' };
        }),
        ...(result.isError ? { isError: true } : {}),
      };
    } catch (error) {
      activeSignal?.throwIfAborted();
      return denied(error instanceof Error ? error.message : 'Tool execution failed');
    }
  }
  return {
    list() {
      const visible = visibleTools();
      if (!deferredInvoker) {
        return visible.map(tool => ({
          ...toolDefinition(tool),
          ...(alwaysLoad.includes(tool.name) ? { _meta: { 'antigravity/alwaysLoad': true } } : {}),
        }));
      }
      // agy declares a session-supplied server's alwaysLoad tools on session/new but every listed
      // tool on load/resume, and the declarations lead the cached prefix. So list a fixed set
      // (the alwaysLoad names, else the direct tools), all marked alwaysLoad; the rest go via call_tool.
      const fixedNames = alwaysLoad.length > 0 ? new Set(alwaysLoad)
        : typeof listDirectTools === 'function' ? new Set(listDirectTools().map(tool => tool.name))
          : null;
      const listed = visible
        .filter(tool => !fixedNames || fixedNames.has(tool.name))
        .map(tool => ({
          ...toolDefinition(tool, { deferredInvoker: true }),
          _meta: { 'antigravity/alwaysLoad': true },
        }));
      if (!listed.some(tool => tool.name === CALL_TOOL_NAME)) {
        listed.push({ ...CALL_TOOL_DEFINITION, _meta: { 'antigravity/alwaysLoad': true } });
      }
      return listed;
    },
    call,
  };
}

export async function handleSessionMcpRequest({ id, method, params } = {}, tools) {
  const result = value => ({ jsonrpc: '2.0', id: id ?? null, result: value });
  switch (method) {
    case 'initialize':
      return result({ protocolVersion: params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} }, serverInfo: { name: 'rubato-session', version: '1.0.0' } });
    case 'ping': return result({});
    case 'tools/list': return result({ tools: tools.list() });
    case 'tools/call': return result(await tools.call(params?.name, params?.arguments));
    default:
      if (id != null) return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

/**
 * Private streamable HTTP endpoint bound to one native session. Its owner closes it
 * at the end of a turn or a retained connection, according to that provider's lifecycle.
 * The credential exists only in the launch-time MCP config. No caller-controlled name,
 * cwd, or session ID selects authority.
 */
export async function openSessionMcpEndpoint({ listTools, listDirectTools, executeTool, signal, alwaysLoad, deferredInvoker }) {
  signal?.throwIfAborted();
  const active = new AbortController();
  const tools = createSessionMcpTools({ listTools, listDirectTools, executeTool, signal: active.signal, alwaysLoad, deferredInvoker });
  const token = `Bearer ${randomBytes(32).toString('base64url')}`;
  const expected = Buffer.from(token);
  const server = createServer(async (request, response) => {
    const status = (code) => { response.writeHead(code); response.end(); };
    const provided = Buffer.from(request.headers.authorization ?? '');
    if (request.headers.origin || request.headers.host !== `127.0.0.1:${server.address()?.port}` ||
        provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return status(403);
    }
    if (request.url !== '/mcp') return status(404);
    if (request.method !== 'POST') return status(405);
    if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) return status(415);
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        if ((size += chunk.length) > 1024 * 1024) return status(413);
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return status(400); }
      if (input?.jsonrpc !== '2.0' || typeof input.method !== 'string') return status(400);
      const result = await handleSessionMcpRequest(input, tools);
      if (result === undefined) return status(202);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result));
    } catch {
      status(active.signal.aborted ? 410 : 500);
    }
  });
  const close = () => {
    signal?.removeEventListener('abort', close);
    active.abort();
    server.close();
    server.closeAllConnections();
  };
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) {
    close();
    signal.throwIfAborted();
  }
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    headers: [{ name: 'Authorization', value: token }],
    close,
  };
}
