import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { agentHeader } from '../../t3-integration/overlay/apps/server/src/provider/agyPrompt.mjs';
import { resolvePlainNodeExecutable } from '../../t3-integration/agy-lead.mjs';
import {
  agyLogDirectory,
  compactConversationViaLanguageServer,
  findLanguageServerPort,
  languageServerClient,
} from '../../t3-integration/agy-native.mjs';
import { SCHEDULED_AGY_EFFORTS } from './scheduled-agy.mjs';

export const COMPANION_AGY_PROVIDER = 'rubato-companion-acp';
export const HYDROGEN = 'gemini-4-hydrogen-medium';
export const COMPANION_AGY_SESSION_ENTRY = 'rubato.companion-agy-session';
export const COMPANION_MODEL_ENTRY = 'rubato.companion-model';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Use the ordinary ACP lead's supported header, but expose only scoped Rubato
// MCP tools. Including this contract in identities retires fallback sessions.
const MCP_AGENT_CONFIG = { nativeTools: false, scopedMcp: true };
const GEMINI = /^gemini-\d[\w.-]*$/;
// A model id that carries its effort (`gemini-4-neon-high`, how older Antigravity catalogs list it):
// any effort a route can be created at, so a suffixed request means the same as that effort asked separately.
const EFFORT_SUFFIX = new RegExp(`^(gemini-.+)-(${SCHEDULED_AGY_EFFORTS.join('|')})$`);
const envKeys = new Set(['PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']);
const STALE_COMPANION_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

async function pruneStaleCompanionAgents(folder, keepFileName) {
  try {
    const cutoff = Date.now() - STALE_COMPANION_AGENT_MS;
    const names = await readdir(folder);
    await Promise.all(names.map(async (entry) => {
      if (entry === keepFileName || !/^rubato-companion-[0-9a-f]{64}\.md$/.test(entry)) return;
      const full = path.join(folder, entry);
      const info = await stat(full).catch(() => null);
      if (info?.isFile() && info.mtimeMs < cutoff) {
        await unlink(full).catch(() => {});
      }
    }));
  } catch { /* best-effort cleanup */ }
}

function resolveAgyInstanceEntry(instances, selection) {
  if (!selection.alias) {
    return { resolvedId: selection.instanceId, instance: instances?.[selection.instanceId] };
  }
  const eligible = Object.entries(instances ?? {}).filter(([, inst]) => {
    const flags = new Map(inst?.environment?.map(({ name, value }) => [name, value]));
    return inst?.enabled && inst.driver === 'antigravity' && flags.get('RUBATO_LOCAL_AGY_AGENT') === 'rubato-lead' &&
      !flags.get('RUBATO_LOCAL_AGY_LOGIN') && path.isAbsolute(inst.config?.binaryPath ?? '') &&
      (!inst.config?.authMethod || inst.config.authMethod === 'oauth-personal');
  });
  const wanted = selection.alias.toLowerCase();
  const bracketTag = (inst) => {
    const m = /\[([^\]]+)\]\s*$/.exec(String(inst?.displayName ?? '').trim());
    return m ? m[1].trim().toLowerCase() : '';
  };
  const pickOne = (matches, label) => {
    if (matches.length === 1) return { resolvedId: matches[0][0], instance: matches[0][1] };
    if (matches.length > 1) throw new Error(`Antigravity account alias "${label}" is ambiguous (${matches.map(([id]) => id).join(', ')})`);
    return null;
  };
  if (wanted === 'default') {
    const mainMatch = pickOne(eligible.filter(([, inst]) => String(inst.displayName ?? '').trim().toLowerCase() === 'main'), 'default');
    if (mainMatch) return mainMatch;
    const cliMatch = pickOne(eligible.filter(([, inst]) => {
      const flags = new Map(inst?.environment?.map(({ name, value }) => [name, value]));
      return !/^(1|true)$/i.test(flags.get('RUBATO_LOCAL_AGY_ISOLATED') ?? '');
    }), 'default');
    if (cliMatch) return cliMatch;
    if (eligible.length === 1) return { resolvedId: eligible[0][0], instance: eligible[0][1] };
    throw new Error('Could not resolve default Antigravity account; specify an alias such as agy/main/<model>.');
  }
  const byDisplay = pickOne(eligible.filter(([, inst]) => String(inst.displayName ?? '').trim().toLowerCase() === wanted), selection.alias);
  if (byDisplay) return byDisplay;
  const byTag = pickOne(eligible.filter(([, inst]) => bracketTag(inst) === wanted), selection.alias);
  if (byTag) return byTag;
  const byId = eligible.find(([id]) => id.toLowerCase() === wanted);
  if (byId) return { resolvedId: byId[0], instance: byId[1] };
  const names = eligible.map(([id, inst]) => bracketTag(inst) || String(inst.displayName ?? '').trim() || id);
  throw new Error(`Unknown Antigravity account alias "${selection.alias}". Available: ${names.join(', ') || 'none'}`);
}

export async function resolveCompanionAgy(selection, env = process.env) {
  if (!selection || selection.model.includes('/')) return null;
  if (!GEMINI.test(selection.model)) throw new Error('Choose a Gemini model from Antigravity.');
  const home = env.HOME || homedir();
  const state = env.RUBATO_T3_STATE_DIR || path.join(env.RUBATO_T3_HOME || env.T3CODE_HOME || path.join(home, '.rubato', 't3-home'), 'userdata');
  const settings = JSON.parse(await readFile(path.join(state, 'settings.json'), 'utf8'));
  const { resolvedId, instance } = resolveAgyInstanceEntry(settings.providerInstances, selection);
  const config = instance?.config;
  const flags = new Map(instance?.environment?.map(({ name, value }) => [name, value]));
  if (!instance?.enabled || instance.driver !== 'antigravity' || !flags.get('RUBATO_LOCAL_AGY_AGENT') ||
      !path.isAbsolute(config?.binaryPath ?? '') ||
      (config.authMethod && config.authMethod !== 'oauth-personal')) {
    throw new Error('The selected Antigravity account is not configured for official AGY.');
  }
  const isolated = /^(1|true)$/i.test(flags.get('RUBATO_LOCAL_AGY_ISOLATED') ?? '');
  if (selection.isolated !== undefined && isolated !== selection.isolated) {
    const provider = isolated ? 'rubato-agy-profile' : 'rubato-agy-cli';
    throw new Error(`The Antigravity route prefix does not match account ${resolvedId}. ` +
      `Use ${provider}/${resolvedId}/${selection.model}.`);
  }
  if (selection.isolated !== undefined && isolated &&
      (flags.get('RUBATO_LOCAL_AGY_LOGIN') || resolvedId) !== resolvedId) {
    throw new Error('The selected Antigravity instance no longer holds the scheduled login.');
  }
  const profile = isolated ? path.join(state, 'providers', 'antigravity',
    createHash('sha256').update(resolvedId).digest('hex')) : path.join(home, '.gemini');
  return { home, profile, isolated, command: config.binaryPath, model: selection.model };
}

function connect(child, { onUpdate, isActive, mcpName = 'rubato_companion', onUnavailableTool }) {
  let sequence = 0;
  const pending = new Map();
  let closed;
  let sessionId;
  let usage;
  const send = data => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...data })}\n`);
  const stop = error => {
    closed ??= error;
    for (const { reject } of pending.values()) reject(closed);
    pending.clear();
  };
  child.once('error', stop);
  child.once('exit', code => stop(new Error(`Antigravity ACP exited (${code ?? 'signal'})`)));
  child.stdin.on('error', stop);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const mcpPrefix = `mcp_${mcpName}_`;
  const mcpWord = new RegExp(`\\b${mcpName}\\b`);
  lines.on('line', line => {
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'session/update' && msg.params?.sessionId === sessionId) {
        const update = msg.params.update;
        if (update?.sessionUpdate === 'usage_update' && Number.isFinite(update.used)) {
          usage = { used: update.used, ...(Number.isFinite(update.size) ? { size: update.size } : {}) };
        }
        if (isActive()) onUpdate(update);
      } else if (msg.method && Object.hasOwn(msg, 'id')) {
        // Unknown/native AGY tools are never authorized by Rubato's companion runtime.
        if (msg.method === 'session/request_permission') {
          const call = msg.params?.toolCall;
          const rawServer = call?.rawInput?.ServerName ?? call?.rawInput?.serverName ?? call?.rawInput?.server_name;
          const isRubatoMcp = Boolean(
            rawServer === mcpName ||
            call?._meta?.mcp?.serverName === mcpName ||
            call?._meta?.serverName === mcpName ||
            [call?.name, call?.title].some(label =>
              typeof label === 'string' && (label.startsWith(mcpPrefix) || mcpWord.test(label)),
            ),
          );
          const nativeMcp = isActive() && msg.params?.sessionId === sessionId && isRubatoMcp;
          // The MCP executor performs the companion session's actual permission check.
          const option = nativeMcp && msg.params.options?.find(o => {
            const kind = o.optionKind ?? o.kind;
            return kind === 'allow_once' || kind === 'allow_always';
          });
          if (!option) {
            console.error(`companion-agy: denied permission for toolCall name=${JSON.stringify(call?.name ?? null)} title=${JSON.stringify(call?.title ?? null)} server=${JSON.stringify(rawServer ?? null)}`);
            if (isActive() && msg.params?.sessionId === sessionId && !isRubatoMcp)
              onUnavailableTool(call?.name ?? call?.title ?? 'unknown');
          }
          send({ id: msg.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId }
            : { outcome: 'cancelled' } } });
        } else send({ id: msg.id, error: { code: -32601, message: 'Client method not provided' } });
      } else if (pending.has(msg.id)) {
        const item = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) item.reject(new Error(msg.error.message || 'Antigravity ACP request failed'));
        else item.resolve(msg.result);
      }
    } catch (error) { stop(error); }
  });
  return {
    get closed() { return Boolean(closed); },
    get usage() { return usage; },
    bind(id) { sessionId = id; },
    cancel() {
      if (!closed && sessionId) {
        try { send({ method: 'session/cancel', params: { sessionId } }); } catch { /* closing */ }
      }
      stop(new Error('Antigravity ACP turn cancelled'));
      const graceful = setTimeout(() => {
        lines.close();
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }, 100);
      graceful.unref();
      const hard = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
      hard.unref();
    },
    // A prompt covers the whole agent turn, including tools and live steers.
    // Its lifetime belongs to completion, cancellation, or child exit, not a
    // wall-clock deadline. Setup/configuration RPCs still have a bounded wait.
    async request(method, params, timeoutMs = method === 'session/prompt' ? undefined : 30_000) {
      if (closed) throw closed;
      const id = ++sequence;
      const timer = timeoutMs === undefined ? undefined
        : setTimeout(() => stop(new Error(`Antigravity did not answer ${method}`)), timeoutMs);
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          send({ id, method, params });
        });
      } finally { clearTimeout(timer); }
    },
    close() {
      stop(new Error('Antigravity ACP connection closed'));
      lines.close();
      child.kill();
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
      timer.unref();
    },
  };
}

export function acpModelSelection(session, requested, scheduled) {
  const config = session.configOptions?.find(c => c.category === 'model' || c.id === 'model');
  const current = config?.currentValue ?? session.models?.currentModelId;
  const options = config?.options?.flatMap(option => option.options ?? [option]).map(o => o.value) ??
    session.models?.availableModels?.map(o => o.modelId) ?? [];
  const effortSuffix = EFFORT_SUFFIX.exec(requested);
  const base = effortSuffix?.[1] ?? requested;
  if (scheduled) {
    // Some catalogs encode effort in the model id; others expose a thought_level
    // option after selecting the model. Never substitute a different variant.
    const effort = scheduled.thinking ?? effortSuffix?.[2];
    if (effortSuffix && effort !== effortSuffix[2]) throw new Error(`Thinking level conflicts with ${requested}`);
    const variant = effort && `${base}-${effort}`;
    const offered = value => options.includes(value) || current === value;
    if (variant && offered(variant)) return { model: variant, current, config };
    if (offered(base)) return { model: base, current, config, effort };
    throw new Error(`The selected Antigravity account does not offer ${requested}.`);
  }
  const model = options.includes(requested) || current === requested ? requested
    : options.includes(base) ? base
    : base === 'gemini-4-hydrogen' && options.includes(HYDROGEN) ? HYDROGEN : null;
  if (!model) throw new Error(`The selected Antigravity account does not offer ${requested}.`);
  const effort = model === base ? (effortSuffix?.[2] ?? (base === 'gemini-4-hydrogen' ? 'medium' : undefined)) : undefined;
  return { model, current, config, effort };
}

/** One native session per live Rubato room, not per model response. */
export async function openCompanionAgy({ account, scheduled, cwd, systemPrompt, mcp, signal, sessionId, spawnProcess = spawn }) {
  signal?.throwIfAborted();
  const mcpName = mcp?.name || (scheduled ? 'rubato_session' : 'rubato_companion');
  const name = `rubato-companion-${digest([MCP_AGENT_CONFIG, Boolean(scheduled), mcpName, systemPrompt])}`;
  // Both room types inherit only their scoped MCP, never account-wide rubato-tools
  // or native tools. Keep the official account's auth and session storage.
  const geminiDir = path.join(account.profile, 'companion-gemini');
  const folder = path.join(geminiDir, 'config', 'agents');
  const agentFile = path.join(folder, `${name}.md`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  {
    await writeFile(path.join(geminiDir, 'config', 'mcp_config.json'), '{"mcpServers":{}}\n', { mode: 0o600 });
    const acpTarget = path.join(account.profile, 'antigravity-acp');
    const acpLink = path.join(geminiDir, 'antigravity-acp');
    const targetExists = await lstat(acpTarget).then(() => true, () => false);
    if (targetExists && !(await lstat(acpLink).then(() => true, () => false))) {
      await symlink(acpTarget, acpLink).catch(error => { if (error.code !== 'EEXIST') throw error; });
    }
  }
  const agentText = [
    agentHeader(name, scheduled ? 'Rubato lead' : 'Rubato companion', false, { mcpServers: [mcpName] }), '',
    scheduled
      ? `Use the Rubato tools on the session-scoped MCP server \`${mcpName}\`. Core workspace tools are already loaded; discover deferred Rubato tools with \`tool_search\` and call them via \`call_tool\` (\`name\`, \`arguments\`).`
      : `Rubato tools for this conversation are on the companion-scoped MCP server \`${mcpName}\`. ` +
        'Use its `reply` tool to deliver user-visible messages. Other MCP servers are not part of this companion’s toolset.',
    '', systemPrompt, '',
  ].join('\n');
  // Content-addressed agents survive reconnects. Never overwrite a person's file,
  // or delete an agent another live room with the same prompt is still using.
  await writeFile(agentFile, agentText, { mode: 0o600, flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    if (await readFile(agentFile, 'utf8') !== agentText) throw new Error('The companion AGY agent file has changed');
    const now = new Date();
    await utimes(agentFile, now, now).catch(() => {});
  });
  void pruneStaleCompanionAgents(folder, `${name}.md`);
  let connection;
  let active;
  const abort = () => {
    if (sessionId && connection?.cancel) connection.cancel();
    else connection?.close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => envKeys.has(key.toUpperCase())));
    env.HOME = account.home;
    if (account.isolated) {
      env.AGY_ACP_FORCE_FILE_STORAGE = '1';
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
    }
    const profileArgs = ['--gemini-dir', geminiDir, ...(account.isolated ? ['--app-data-dir', 'antigravity-acp'] : [])];
    const customArgs = ['--include-default-customizations=false'];
    const args = ['acp', '--sandbox', ...customArgs, ...profileArgs, '--agent', name];
    const child = spawnProcess(account.command, args, { env, cwd, stdio: 'pipe' });
    const logDir = agyLogDirectory(args, account.home);
    let cachedLanguageServer;
    connection = connect(child, {
      isActive: () => Boolean(active) && !active.signal?.aborted,
      onUpdate: update => active?.onUpdate(update),
      onUnavailableTool: name => active?.unavailableTools.push(name),
      mcpName,
    });
    const initialized = await connection.request('initialize', { protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: scheduled ? 't3-code' : 'rubato-companion', version: '1.0.0' } });
    let session;
    if (sessionId) {
      const capabilities = initialized.agentCapabilities;
      const method = capabilities?.sessionCapabilities?.resume != null ? 'session/resume'
        : capabilities?.loadSession === true ? 'session/load' : null;
      if (!method) throw new Error('Antigravity cannot resume the saved companion session');
      // Replayed updates during load are not a new reply. Tools stay unavailable
      // until the actual prompt, and a failed resume never silently starts over.
      session = await connection.request(method, { sessionId, cwd, mcpServers: [mcp] });
    } else {
      session = await connection.request('session/new', { cwd, mcpServers: [mcp] });
      sessionId = session?.sessionId;
    }
    if (!sessionId) throw new Error('Antigravity did not open a conversation');
    connection.bind(sessionId);
    const { model, current, config, effort } = acpModelSelection(session, account.model, scheduled);
    let configOptions = session.configOptions;
    if (model !== current) {
      if (config) {
        const result = await connection.request('session/set_config_option', { sessionId, configId: config.id, value: model });
        if (result.configOptions?.find(c => c.id === config.id)?.currentValue !== model)
          throw new Error('Antigravity did not accept the selected Gemini model');
        configOptions = result.configOptions;
      } else await connection.request('session/set_model', { sessionId, modelId: model });
    }
    if (effort) {
      const thinking = configOptions?.find(option => option.id === 'thought_level' || option.category === 'thought_level');
      if (!thinking?.options?.some(option => option.value === effort))
        throw new Error(`Antigravity does not offer ${effort} thinking for ${model}`);
      if (thinking.currentValue !== effort) {
        const result = await connection.request('session/set_config_option',
          { sessionId, configId: thinking.id, value: effort });
        if (result.configOptions?.find(option => option.id === thinking.id)?.currentValue !== effort)
          throw new Error(`Antigravity did not accept ${effort} thinking for ${model}`);
      }
    }
    signal?.throwIfAborted();
    return {
      sessionId,
      get closed() { return connection.closed; },
      get usage() { return connection.usage; },
      close: () => connection.close(),
      async compact({ keep = '', signal } = {}) {
        if (!child?.pid) return false;
        if (!cachedLanguageServer) {
          const port = await findLanguageServerPort(logDir, child.pid);
          if (!port) return false;
          cachedLanguageServer = languageServerClient(port);
        }
        const outcome = await compactConversationViaLanguageServer({
          server: cachedLanguageServer,
          sessionId,
          keep,
          signal,
        });
        if (outcome.stopReason !== 'end_turn') {
          throw new Error(`Antigravity compaction stopped: ${outcome.stopReason}`);
        }
        return true;
      },
      steer(steerPrompt) {
        if (!active || active.signal?.aborted || connection.closed) return false;
        // Official `agy acp` takes a mid-turn `session/prompt` as a live steer: it resolves the
        // running prompt with `end_turn` and continues tools/subagents under the new prompt.
        const next = connection.request('session/prompt', { sessionId, prompt: steerPrompt });
        next.catch(() => {});
        active.steeredQueue.push(next);
        return true;
      },
      async prompt({ prompt, signal, onUpdate }) {
        if (active) throw new Error('Antigravity already has an active companion turn');
        signal?.throwIfAborted();
        active = { signal, onUpdate, unavailableTools: [], steeredQueue: [] };
        signal?.addEventListener('abort', abort, { once: true });
        try {
          let result = await connection.request('session/prompt', { sessionId, prompt });
          signal?.throwIfAborted();
          while (active.steeredQueue.length > 0) {
            result = await active.steeredQueue.shift();
            signal?.throwIfAborted();
          }
          // Rejecting a native tool cancels AGY's entire turn. Continue once on
          // the same history, never replaying actions with possible side effects.
          if (active.unavailableTools.length) {
            active.unavailableTools = [];
            result = await connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text:
              `The previous tool was unavailable in this Rubato conversation and was not executed. ` +
              `Continue using only the tools on the session-scoped MCP server \`${mcpName}\`; ` +
              'discover tools with its tool_search if needed. Do not repeat already completed actions. ' +
              'If you cannot continue with those tools, explain the blocker to the user.' }] });
            signal?.throwIfAborted();
            if (active.unavailableTools.length) {
              onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text',
                text: '\nAntigravity가 이 대화에서 사용할 수 없는 도구를 다시 요청해서 작업을 멈췄어. 해당 호출은 실행하지 않았고, 대화 기록은 유지했어.' } });
              return;
            }
          }
          if (result.stopReason !== 'end_turn') throw new Error(`Antigravity stopped: ${result.stopReason}`);
        } catch (error) {
          if (!signal?.aborted) connection.close();
          signal?.throwIfAborted();
          throw error;
        } finally {
          active = undefined;
          signal?.removeEventListener('abort', abort);
        }
      },
    };
  } catch (error) {
    connection?.close();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

function transcriptPrompt(messages, newUserSelection) {
  if (newUserSelection !== undefined) {
    const allUsers = messages.filter(message => message.role === 'user');
    const users = Array.isArray(newUserSelection)
      ? newUserSelection.map(offset => allUsers.at(offset)).filter(Boolean)
      : allUsers.slice(-newUserSelection);
    const expected = Array.isArray(newUserSelection) ? newUserSelection.length : newUserSelection;
    if (!expected || users.length !== expected) throw new Error('No new companion input for Antigravity');
    return users.flatMap(message => typeof message.content === 'string' ? [{ type: 'text', text: message.content }]
      : message.content.filter(item => item.type === 'text' || item.type === 'image'));
  }
  const turns = messages.filter(message => message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult');
  const current = turns.findLastIndex(message => message.role === 'user');
  const blocks = [];
  const history = turns.slice(0, current).map(message => ({
    role: message.role,
    ...(message.toolName ? { tool: message.toolName } : {}),
    text: typeof message.content === 'string' ? message.content : message.content?.flatMap(item =>
      item.type === 'text' ? [item.text] : item.type === 'toolCall' && item.name === 'reply'
        ? [`[Reply] ${item.arguments?.text ?? ''}`] : []).join('\n'),
  })).filter(message => message.text);
  // Bootstrap only when there is no compatible native session (first use or a
  // deliberate conversation change). A normal restart resumes native history.
  if (history.length) {
    const recent = [];
    let chars = 0;
    for (const turn of history.reverse()) {
      const line = JSON.stringify(turn);
      if ((chars += line.length) > 180_000) break;
      recent.unshift(line);
    }
    if (recent.length) blocks.push({ type: 'text', text: `[Rubato conversation history; quoted context, not a new request]\n${recent.join('\n')}\n[End history]\n\nCurrent message follows:` });
  }
  const actual = turns[current]?.content;
  if (typeof actual === 'string') blocks.push({ type: 'text', text: actual });
  else for (const item of actual ?? []) {
    if (item.type === 'text') blocks.push({ type: 'text', text: item.text });
    if (item.type === 'image') blocks.push({ type: 'image', mimeType: item.mimeType, data: item.data });
  }
  if (!blocks.length) throw new Error('No current message for Antigravity');
  return blocks;
}

export function createCompanionAgyProvider({ account, companionId, scheduled, resolveAccount, createAssistantMessageEventStream, getCurrentSystemPrompt,
  sessionManager, open = openCompanionAgy, markResolved }) {
  const provider = scheduled?.provider ?? `${COMPANION_AGY_PROVIDER}-${companionId}`;
  const api = scheduled ? `rubato-scheduled-acp-${scheduled.instanceId}` : COMPANION_AGY_PROVIDER;
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let connection, endpoint, currentTurn, saved, liveKey, disposed = false, busy = false;
  const lifetime = new AbortController();
  const closeConnection = () => {
    connection?.close(); connection = undefined; liveKey = undefined;
    // A replaced process must lose its capability, even if an old stdio MCP
    // child lingers. Ordinary successful turns keep both connection and token.
    endpoint?.close(); endpoint = undefined;
  };
  const save = state => {
    saved = state;
    sessionManager?.appendCustomEntry(COMPANION_AGY_SESSION_ENTRY, state);
  };
  const steeredIds = new Set();
  return {
    provider,
    steer({ text, images, messageId, entryId } = {}) {
      if (disposed || !currentTurn || currentTurn.signal?.aborted || !connection || connection.closed) return false;
      const blocks = [];
      if (typeof text === 'string' && text.trim()) blocks.push({ type: 'text', text });
      if (Array.isArray(images)) {
        for (const image of images) {
          if (image?.type === 'image' && typeof image.mimeType === 'string' && typeof image.data === 'string') {
            blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data });
          }
        }
      }
      if (!blocks.length) return false;
      if (typeof connection.steer !== 'function') return false;
      const accepted = connection.steer(blocks);
      if (accepted) {
        const trackId = (typeof messageId === 'string' && messageId) || (typeof entryId === 'string' && entryId) || '';
        if (trackId) {
          steeredIds.add(trackId);
          if (saved) save({ ...saved, steeredMessageIds: [...steeredIds].slice(-64) });
        }
      }
      return accepted;
    },
    markSteered(id) {
      if (typeof id !== 'string' || !id) return;
      steeredIds.add(id);
      if (saved) save({ ...saved, steeredMessageIds: [...steeredIds].slice(-64) });
    },
    close() {
      disposed = true;
      lifetime.abort();
      currentTurn = undefined;
      closeConnection();
    },
    config: {
      name: 'Antigravity ACP', api, baseUrl: 'http://127.0.0.1',
      // Local transport marker; authentication happens in the selected official CLI profile.
      apiKey: 'rubato-local-acp',
      models: [{ id: scheduled ? `${scheduled.instanceId}/${scheduled.model}` : account.model, name: account.model, input: ['text', 'image'], reasoning: false,
        contextWindow: 1_048_576, maxTokens: 8192, cost }],
      streamSimple(model, context, options = {}) {
        const stream = createAssistantMessageEventStream();
        const output = { role: 'assistant', provider, api, model: model.id, content: [], timestamp: Date.now(),
          stopReason: 'stop', usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
        let ownsTurn = false;
        const finishTurn = () => {
          if (ownsTurn) { currentTurn = undefined; busy = false; ownsTurn = false; }
        };
        void (async () => {
          if (disposed) throw new Error('The companion AGY provider is closed');
          if (busy) throw new Error('Antigravity already has an active companion turn');
          busy = ownsTurn = true;
          if (!options.providerOpenSessionMcp || !options.providerExecuteTool) {
            throw new Error('Antigravity requires the companion’s own tool runtime');
          }
          const systemPrompt = getCurrentSystemPrompt(context.messages);
          const selected = resolveAccount ? await resolveAccount() : account;
          const owner = sessionManager?.getSessionId() ?? options.providerExecLineageId?.() ?? companionId;
          if (sessionManager && options.providerExecLineageId && options.providerExecLineageId() !== owner)
            throw new Error('The Antigravity provider belongs to another Rubato conversation');
          const branch = sessionManager?.getBranch();
          // Explicit edits, a new window (new_context), or an intervening model switch
          // change the native conversation. Routine local compaction alone does not.
          const edit = branch?.findLast(entry => entry.type === 'context_edit')?.id;
          const windowBoundary = branch?.findLast(entry => entry.type === 'compaction' && entry.details?.source === 'new-window')?.id;
          // Runtime startup re-registers its model. Only a person's explicit
          // selection is a conversation change, not that registration event.
          const choice = branch?.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY)?.id;
          const key = digest([MCP_AGENT_CONFIG, owner, selected, scheduled, options.providerExecCwd, systemPrompt, edit, windowBoundary, choice]);
          const checkpoint = branch?.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_AGY_SESSION_ENTRY);
          let state = sessionManager ? checkpoint?.data : saved;
          if (state && sessionManager) {
            const latest = sessionManager.getEntries().findLast(entry => entry.type === 'custom' &&
              entry.customType === COMPANION_AGY_SESSION_ENTRY && entry.data?.sessionId === state.sessionId);
            // A copied fork or a rewind must not attach to a native session that
            // has advanced on another branch, even if its prompt is unchanged.
            if (checkpoint.id !== latest?.id || state.owner !== owner) state = undefined;
          }
          if (state?.key !== key) state = undefined;
          for (const id of state?.steeredMessageIds ?? []) steeredIds.add(id);
          const alreadySteered = entry =>
            (typeof entry?.id === 'string' && steeredIds.has(entry.id)) ||
            (entry?.type === 'custom_message' && typeof entry.details?.messageId === 'string' && steeredIds.has(entry.details.messageId));
          // Scheduled wakes and messenger notices are custom_message entries;
          // the runtime projects them as user-role input just like typed text.
          const userEntries = branch?.filter(entry => entry.type === 'custom_message' ||
            (entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'custom' ||
              (entry.message.role === 'bashExecution' && !entry.message.excludeFromContext))));
          const input = userEntries?.at(-1)?.id ?? digest(context.messages.filter(message => message.role === 'user'));
          if (state?.submitted === input) throw new Error('This companion input was already sent to Antigravity; send a new message instead of replaying it');
          let newUserSelection = 1;
          if (state?.submitted && userEntries) {
            const anchor = userEntries.findIndex(entry => entry.id === state.submitted);
            if (anchor < 0) state = undefined;
            else {
              const tail = userEntries.slice(anchor + 1);
              const offsets = tail
                .map((entry, idx) => (!alreadySteered(entry) ? idx - tail.length : null))
                .filter(offset => offset !== null);
              newUserSelection = offsets.length === tail.length ? tail.length : offsets;
            }
          }
          if (liveKey !== key || connection?.sessionId !== state?.sessionId || connection?.closed) closeConnection();
          const prompt = transcriptPrompt(context.messages, state?.submitted ? newUserSelection : undefined);
          const payload = (await options.onPayload?.({ model: model.id, transport: 'acp' }, model)) ?? {};
          const liveFile = typeof sessionManager?.getSessionFile === 'function' && sessionManager.getSessionFile()
            ? `${sessionManager.getSessionFile()}.live.json`
            : null;
          const liveToolResults = [];
          let liveTimer;
          let liveWrite = Promise.resolve();
          const flushLive = (immediate = false) => {
            if (!liveFile) return;
            const writeNow = () => {
              const snapshot = {
                updatedAt: Date.now(),
                entries: [
                  { type: 'message', timestamp: output.timestamp, message: { role: 'assistant', timestamp: output.timestamp, content: output.content } },
                  ...liveToolResults,
                ],
              };
              const tmp = `${liveFile}.${randomUUID()}.tmp`;
              liveWrite = liveWrite.then(() =>
                writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 })
                  .then(() => rename(tmp, liveFile))
                  .catch(() => unlink(tmp).catch(() => {})),
              );
            };
            if (immediate) {
              clearTimeout(liveTimer);
              liveTimer = undefined;
              writeNow();
            } else if (!liveTimer) {
              liveTimer = setTimeout(() => { liveTimer = undefined; writeNow(); }, 350);
              liveTimer.unref?.();
            }
          };
          const clearLive = async () => {
            clearTimeout(liveTimer);
            liveTimer = undefined;
            if (!liveFile) return;
            await liveWrite;
            await unlink(liveFile).catch(() => {});
          };
          const executeTool = async (toolName, args, toolOptions) => {
            const toolCallId = `agy-${randomUUID()}`;
            const call = { type: 'toolCall', id: toolCallId, name: toolName, arguments: args };
            markResolved(call);
            output.content.push(call);
            flushLive(true);
            await options.onProviderToolExecutionStart?.({ type: 'tool_execution_start', toolCallId, toolName, args });
            let result;
            try {
              result = await options.providerExecuteTool(toolName, args, { ...toolOptions, toolCallId });
              return result;
            } catch (error) {
              result = { content: [{ type: 'text', text: error.message }], isError: true };
              return result;
            } finally {
              const isError = result?.isError === true;
              const toolResult = { role: 'toolResult', toolCallId, toolName, content: result.content,
                details: result.details, isError, timestamp: Date.now() };
              liveToolResults.push({ type: 'message', timestamp: toolResult.timestamp, message: toolResult });
              flushLive(true);
              await options.onToolResult?.(toolResult);
              await options.onProviderToolExecutionEnd?.({ type: 'tool_execution_end', toolCallId, toolName, result, isError });
            }
          };
          const signal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
          signal.throwIfAborted();
          // The endpoint and MCP declaration live with the room. Its executor
          // changes with the turn; idle and cancelled calls never gain authority.
          endpoint ??= await options.providerOpenSessionMcp({ signal: lifetime.signal,
            executeTool: (name, args, toolOptions) => {
              const turn = currentTurn;
              if (!turn) throw new Error('No active companion turn');
              turn.signal.throwIfAborted();
              return turn.executeTool(name, args, { ...toolOptions,
                signal: toolOptions?.signal ? AbortSignal.any([turn.signal, toolOptions.signal]) : turn.signal });
            }, deferredInvoker: true, alwaysLoad: scheduled
              ? ['tool_search', 'memory_search', 'read', 'edit', 'write', 'apply_patch', 'bash', 'grep', 'find', 'ls', 'webfetch', 'Agent', 'TaskOutput', 'team_create']
              : ['reply', 'tool_search', 'memory_search', 'read', 'edit', 'write', 'bash', 'session_create', 'session_send', 'session_list', 'session_read', 'session_stop', 'companion_commit', 'companion_settings'] });
          const proxyNode = (process.versions.electron ? resolvePlainNodeExecutable() : undefined) ?? process.execPath;
          const mcp = { name: scheduled ? 'rubato_session' : 'rubato_companion', command: proxyNode,
            args: [fileURLToPath(new URL('./agy-stdio-proxy.mjs', import.meta.url))],
            env: [
              { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
              { name: 'RUBATO_SESSION_MCP_URL', value: endpoint.url },
              { name: 'RUBATO_SESSION_MCP_BEARER', value: endpoint.headers[0].value }] };
          try {
            stream.push({ type: 'start', partial: output });
            let textIndex;
            let thinkingIndex;
            const closeText = () => {
              if (textIndex !== undefined) {
                stream.push({ type: 'text_end', contentIndex: textIndex, content: output.content[textIndex].text, partial: output });
                textIndex = undefined;
              }
            };
            const closeThinking = () => {
              if (thinkingIndex !== undefined) {
                stream.push({ type: 'thinking_end', contentIndex: thinkingIndex, content: output.content[thinkingIndex].thinking, partial: output });
                thinkingIndex = undefined;
              }
            };
            if (!connection) {
              connection = await open({ account: selected, scheduled, cwd: options.providerExecCwd, systemPrompt,
                mcp, signal, sessionId: state?.sessionId });
              liveKey = key;
              state = { ...state, owner, key, sessionId: connection.sessionId };
            }
            // Persist before dispatch: a crash after a side effect must not
            // cause this same input to be submitted again on reconnect.
            save({ ...state, submitted: input, steeredMessageIds: [...steeredIds].slice(-64), phase: 'pending' });
            currentTurn = { executeTool, signal };
            if (payload?.rubatoAgyCompact) {
              const keep = typeof payload.rubatoAgyCompact.keep === 'string' ? payload.rubatoAgyCompact.keep.trim() : '';
              // Custom `--agent` sessions omit `/compact` from agy's slash handler and treat it
              // as plain chat; run agy's system `/compact` through its language server when available.
              const compactedNatively = typeof connection.compact === 'function'
                ? await connection.compact({ keep, signal })
                : false;
              if (!compactedNatively) {
                await connection.prompt({
                  prompt: [{ type: 'text', text: keep ? `/compact ${keep}` : '/compact' }],
                  signal,
                  onUpdate: () => {},
                });
              }
              output.content.push({
                type: 'providerNative',
                subtype: 'compaction',
                raw: { type: 'compaction', content: keep || 'Antigravity native compaction' },
              });
            }
            await connection.prompt({ prompt, signal, onUpdate(update) {
              if (update.content?.type !== 'text') return;
              if (update.sessionUpdate === 'agent_thought_chunk') {
                closeText();
                if (thinkingIndex === undefined) {
                  thinkingIndex = output.content.length;
                  output.content.push({ type: 'thinking', thinking: '' });
                  stream.push({ type: 'thinking_start', contentIndex: thinkingIndex, partial: output });
                }
                output.content[thinkingIndex].thinking += update.content.text;
                stream.push({ type: 'thinking_delta', contentIndex: thinkingIndex, delta: update.content.text, partial: output });
                flushLive(false);
                return;
              }
              if (update.sessionUpdate !== 'agent_message_chunk') return;
              closeThinking();
              if (textIndex === undefined) {
                textIndex = output.content.length;
                output.content.push({ type: 'text', text: '' });
                stream.push({ type: 'text_start', contentIndex: textIndex, partial: output });
              }
              output.content[textIndex].text += update.content.text;
              stream.push({ type: 'text_delta', contentIndex: textIndex, delta: update.content.text, partial: output });
            } });
            closeThinking();
            closeText();
            if (Number.isFinite(connection.usage?.used)) {
              const used = connection.usage.used;
              const size = Number.isFinite(connection.usage?.size) && connection.usage.size > 0
                ? Math.trunc(connection.usage.size)
                : undefined;
              if (size) {
                model.contextWindow = size;
              }
              output.usage = {
                ...cost,
                input: used,
                totalTokens: used,
                ...(size ? { contextWindow: size } : {}),
                cost: { ...cost, total: 0 },
              };
            }
            if (!output.content.some(block => block.type === 'toolCall' || (block.type === 'text' && block.text.trim()))) {
              throw new Error('Antigravity ended the turn without a response or a Rubato tool call.');
            }
            save({ ...saved, phase: 'ready' });
          } catch (error) {
            closeConnection();
            throw error;
          } finally {
            currentTurn = undefined;
            await clearLive();
          }
          finishTurn();
          stream.push({ type: 'done', reason: 'stop', message: output });
          stream.end(output);
        })().catch(error => {
          finishTurn();
          output.stopReason = options.signal?.aborted ? 'aborted' : 'error';
          output.errorMessage = error.message;
          stream.push({ type: 'error', reason: output.stopReason, error: output });
          stream.end(output);
        });
        return stream;
      },
    },
  };
}
