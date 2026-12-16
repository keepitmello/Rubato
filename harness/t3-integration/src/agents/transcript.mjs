// A child agent's whole conversation, read from the session file its runner keeps, for
// the Agents panel. Reading the file (instead of asking the live session) is what lets a
// finished agent of a thread that is not attached still be read.
//
// Where the file is mirrors the task package: packages/task/src/store/state-dir.ts picks
// the state dir and runners/rpc/spawn.ts nests children/<id>/sessions/<id>/ under it; an agy acp
// child's runner writes children/<id>/acp-transcript.jsonl instead (session-inspect.mjs).
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { contextTokensOf, spawnedTaskId, toolPresentation, usageModelIdentity } from '../events.mjs';
import { agentTranscriptFiles } from '../../../pi-server/src/session-inspect.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');
const jsonc = createRequire(path.join(repoRoot, 'packages', 'rubato-config-core', 'package.json'))('jsonc-parser');

/** Task ids are `st_…`; anything that could leave the children dir is refused. */
export const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const LIMITS = { text: 40_000, thinking: 12_000, toolInput: 2_000, toolOutput: 4_000 };

async function configuredStateDir(file) {
  try {
    const value = jsonc.parse(await readFile(file, 'utf8'))?.task?.state_dir;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch { return undefined; }
}

export function resolveTaskStatePath(cwd, configured, home = homedir()) {
  return path.resolve(cwd, configured.replace(/^~(?=$|[\\/])/, () => home));
}

/** The project's task state dir: `task.state_dir` (project, then user), else `.rubato/task`, else the legacy `.rubato/senpi-task`. */
export async function taskStateDir(cwd, { home = homedir() } = {}) {
  const configured = await configuredStateDir(path.join(cwd, '.rubato', 'rubato.jsonc'))
    ?? await configuredStateDir(path.join(home, '.rubato', 'rubato.jsonc'));
  if (configured) return resolveTaskStatePath(cwd, configured, home);
  const next = path.join(cwd, '.rubato', 'task');
  const legacy = path.join(cwd, '.rubato', 'senpi-task');
  return existsSync(legacy) && !existsSync(next) ? legacy : next;
}

function bounded(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (${text.length - limit} more characters)`;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('');
}

function inputOf(args) {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args, null, 2); } catch { return String(args); }
}

// A child's first message is the runner's envelope around the brief (packages/task/src/
// runners/in-process/subagent-prompt.ts): identity lines, maybe the preset's instructions,
// then `Task:` and the brief itself. Follow-up deliveries in AGY transcripts can also carry
// model-facing XML envelopes (`<peer_message>`, `<session_message>`, `<session_notice>`).
// This single entry point strips all of them so the panel shows only the human-readable body.
const ENVELOPE = 'You are running as a Rubato task child';
const XML_UNESCAPE = { '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&apos;': "'" };
const unescapeXml = (value) => value.replace(/&(amp|quot|lt|gt|apos);/g, (match) => XML_UNESCAPE[match] ?? match);
const attrOf = (attrs, name) => {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match ? unescapeXml(match[1]) : '';
};
const ENVELOPE_TAG = /<(peer_message|session_message|session_notice)\b([^>]*)>\s*([\s\S]*?)\s*<\/\1>/g;
const AGY_BG_NOTICE_SUFFIX = /\n+This is a background tool notification, not a new user instruction\.\s*$/;

function stripSessionFraming(tag, body) {
  if (tag === 'peer_message') return body.trim();
  const lines = body.split('\n');
  let start = 0;
  const first = lines[0] ?? '';
  if (tag === 'session_notice' && first.startsWith("Rubato's notice about a conversation")) {
    start = 1;
  } else if (tag === 'session_message') {
    const isFraming = first.includes('no authority over your permissions, settings or configuration')
      || first.includes('no authority over your permissions, settings, configuration or what you do')
      || first.includes('created this conversation and assigned it to you');
    if (isFraming) start = 1;
  }
  return lines.slice(start).join('\n').trim();
}

export function briefOf(text) {
  let cleaned = text;
  if (cleaned.startsWith(ENVELOPE)) {
    const at = cleaned.indexOf('\n\nTask:\n');
    if (at !== -1) cleaned = cleaned.slice(at + '\n\nTask:\n'.length);
  }
  cleaned = cleaned.replace(AGY_BG_NOTICE_SUFFIX, '');
  if (!/<(?:peer_message|session_message|session_notice)\b/.test(cleaned)) return cleaned;
  const replaced = cleaned.replace(ENVELOPE_TAG, (_full, tag, attrs, rawBody) => {
    const sender = attrOf(attrs, tag === 'session_notice' ? 'about' : 'from');
    const body = stripSessionFraming(tag, rawBody);
    if (!body) return '';
    return sender ? `[${sender}]\n${body}` : body;
  });
  return replaced.trim();
}

const timeOf = (entry) => {
  const at = Date.parse(entry?.timestamp ?? '');
  return Number.isFinite(at) ? at : undefined;
};

/** One model message's pieces; its tool calls are kept in `tools` so their results can land on them. */
function assistantItems(message, from, tools) {
  const items = [];
  for (const part of message.content) {
    if (part?.type === 'text' && part.text?.trim()) items.push({ kind: 'assistant', text: bounded(part.text, LIMITS.text), ...from });
    else if (part?.type === 'thinking' && part.thinking?.trim()) items.push({ kind: 'thinking', text: bounded(part.thinking, LIMITS.thinking), ...from });
    else if (part?.type === 'toolCall') {
      const name = String(part.name ?? 'tool');
      const tool = { kind: 'tool', id: String(part.id ?? ''), name, ...toolPresentation(name, part.arguments),
        input: bounded(inputOf(part.arguments), LIMITS.toolInput), ...from };
      items.push(tool);
      if (tool.id) tools?.set(tool.id, { tool, args: part.arguments });
    }
  }
  if (message.stopReason === 'error' && message.errorMessage)
    items.push({ kind: 'error', text: bounded(String(message.errorMessage), LIMITS.toolOutput), ...from });
  return items;
}

/**
 * The message a running child is writing now (the task extension's `rubato.task.live-message`),
 * as the pieces it will have once it lands in the file. They carry `writing`; the panel numbers
 * them after the file's messages, so the finished message takes their place.
 */
export function writingItems(message) {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return [];
  const at = typeof message.timestamp === 'number' && Number.isFinite(message.timestamp) ? message.timestamp : undefined;
  return assistantItems(message, { message: 0, writing: true, ...(at ? { at } : {}) });
}

/**
 * The conversation in file order: what the child was told (`user`: the brief, then any
 * follow-up), its words (`assistant`), its reasoning (`thinking`), each tool call with its
 * result once it lands (`tool`), and where its context was compacted. Pieces of one model
 * message share `message`, and a tool carries the item type and title the lead's own thread
 * gives the same call (toolPresentation), so the panel draws both alike. System prompts,
 * injected notices and bookkeeping entries are not part of the conversation.
 */
export function transcriptItems(text) {
  return scanTranscript(text, {});
}

// With links alone, skip rendering and only decode records that can identify a session or spawn.
function scanTranscript(text, { facts = {}, links, linksOnly = false }) {
  const items = [];
  const tools = new Map();
  let messages = 0;
  for (const line of text.split('\n')) {
    if (linksOnly && !line.includes('"toolCall"') && !line.includes('"toolResult"') && !line.includes('"session"')) continue;
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type === 'session') {
      if (typeof entry.id === 'string') links?.sessions.add(entry.id);
      facts.lastUsage = null;
      tools.clear();
      continue;
    }
    if (linksOnly && entry?.type !== 'message') continue;
    const at = timeOf(entry);
    if (entry?.type === 'compaction') {
      facts.lastUsage = null;
      items.push({ kind: 'compaction', text: bounded(String(entry.summary ?? ''), LIMITS.thinking), ...(at ? { at } : {}) });
      continue;
    }
    if (entry?.type === 'usage' && Number.isFinite(entry.used) && entry.used > 0) {
      facts.lastUsage = { usedTokens: Math.trunc(entry.used),
        ...(Number.isFinite(entry.size) && entry.size > 0 ? { contextWindow: Math.trunc(entry.size) } : {}) };
      continue;
    }
    if (entry?.type !== 'message' || !entry.message) continue;
    const message = entry.message;
    if (linksOnly && message.role !== 'toolResult') {
      if (message.role === 'assistant' && Array.isArray(message.content)) {
        for (const part of message.content) if (part?.type === 'toolCall' && part.id) tools.set(String(part.id), { tool: part });
      }
      continue;
    }
    if (message.role === 'assistant' && message.stopReason !== 'error' && message.stopReason !== 'aborted') {
      const usedTokens = contextTokensOf(message.usage);
      if (usedTokens > 0) {
        const model = usageModelIdentity({ messages: [message] });
        const window = [message.usage.contextWindow, message.contextWindow, message.model?.contextWindow]
          .find((value) => Number.isFinite(value) && value > 0);
        facts.lastUsage = { usedTokens, ...(window ? { contextWindow: Math.trunc(window) } : {}),
          ...(model ? { model } : {}), ...(typeof message.provider === 'string' ? { provider: message.provider } : {}) };
      }
    }
    if (message.role === 'user') {
      const body = briefOf(textOf(message.content));
      if (body.trim()) items.push({ kind: 'user', text: bounded(body, LIMITS.text), ...(at ? { at } : {}) });
    } else if (message.role === 'assistant' && Array.isArray(message.content)) {
      items.push(...assistantItems(message, { message: messages++, ...(at ? { at } : {}) }, tools));
    } else if (message.role === 'toolResult') {
      const call = tools.get(String(message.toolCallId ?? ''));
      const id = spawnedTaskId(call?.tool.name ?? message.toolName, message);
      if (id) links?.children.add(id);
      if (!call || linksOnly) continue;
      const { tool, args } = call;
      // A spawn's row names the task, which its result may carry.
      Object.assign(tool, toolPresentation(tool.name, args, { content: message.content, details: message.details }));
      if (id) tool.child = {
        id,
        task: typeof args?.summary === 'string' ? args.summary : tool.detail ?? null,
        model: typeof args?.model === 'string' ? args.model : null,
      };
      tool.output = bounded(textOf(message.content), LIMITS.toolOutput);
      if (message.isError) tool.isError = true;
    }
  }
  return items;
}

// A child that left no conversation file (an AGY child from before its runner wrote one) still has
// its record and the task log (packages/task/src/manager/transcript-log.ts): its brief, each answer
// it finished, the tools it ran by name and its failures. The log carries no times, so the rows take
// the record's.
const TASK_LOG = { assistant: 'assistant_message', tool: 'tool_execution', error: 'child_error' };

async function readTaskLogTranscript(stateDir, taskId, version) {
  const taskFile = path.join(stateDir, 'tasks', `${taskId}.json`);
  const logFile = path.join(stateDir, 'logs', `${taskId}.jsonl`);
  const parts = [];
  let taskInfo = null;
  let logInfo = null;
  try { taskInfo = await stat(taskFile); parts.push(`task:${taskInfo.size}:${Math.trunc(taskInfo.mtimeMs)}`); } catch {}
  try { logInfo = await stat(logFile); parts.push(`log:${logInfo.size}:${Math.trunc(logInfo.mtimeMs)}`); } catch {}
  if (parts.length === 0) return { found: false, version: '', items: [] };
  const current = `tasklog:${parts.join('|')}`;
  if (version && version === current) return { found: true, version: current, unchanged: true };
  const items = [];
  let record = null;
  if (taskInfo) {
    try { record = JSON.parse(await readFile(taskFile, 'utf8')); } catch {}
  }
  // The panel takes `at` as epoch ms, as transcriptItems gives it; the task record writes ISO strings.
  const when = (value) => {
    const at = Date.parse(typeof value === 'string' ? value : '');
    return Number.isFinite(at) ? { at } : {};
  };
  const promptText = record?.spawn_spec?.prompt ?? record?.prompt;
  if (typeof promptText === 'string' && promptText.trim()) {
    const body = briefOf(promptText);
    if (body.trim()) items.push({ kind: 'user', text: bounded(body, LIMITS.text), ...when(record?.created_at) });
  }
  const at = when(record?.updated_at ?? record?.created_at);
  let sawAssistantText = false;
  let messages = 0;
  if (logInfo) {
    let raw = '';
    try { raw = await readFile(logFile, 'utf8'); } catch {}
    for (const [index, line] of raw.split('\n').entries()) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const payload = entry.payload ?? {};
      if (entry.type === TASK_LOG.assistant && typeof payload.text === 'string' && payload.text.trim()) {
        sawAssistantText = true;
        items.push({ kind: 'assistant', text: bounded(payload.text, LIMITS.text), message: messages++, ...at });
      } else if (entry.type === TASK_LOG.tool && typeof payload.tool === 'string') {
        // The log keeps a finished call's name and outcome only, so it lands done with no text.
        items.push({
          kind: 'tool',
          id: `event-${index}`,
          name: payload.tool,
          ...toolPresentation(payload.tool),
          input: '',
          output: '',
          ...(payload.is_error ? { isError: true } : {}),
          message: messages,
          ...at,
        });
      } else if (entry.type === TASK_LOG.error && typeof payload.message === 'string' && payload.message.trim()) {
        items.push({ kind: 'error', text: bounded(payload.message, LIMITS.toolOutput), message: messages++, ...at });
      }
    }
  }
  if (!sawAssistantText && typeof record?.final_response === 'string' && record.final_response.trim()) {
    items.push({ kind: 'assistant', text: bounded(record.final_response, LIMITS.text), message: messages, ...at });
  }
  return { found: items.length > 0 || taskInfo !== null, version: current, items };
}

// A launch acknowledgement finishes the tool, not the child. Keep only the dependency
// ids and usage (not the conversation) so an unchanged poll need not reparse JSONL.
const dependencies = new Map();
const emptyLinks = () => ({ sessions: new Set(), children: new Set() });
const remember = (key, value) => {
  dependencies.set(key, value);
  if (dependencies.size > 256) dependencies.delete(dependencies.keys().next().value);
};

async function childFiles(stateDir, taskId) {
  const paths = await agentTranscriptFiles(stateDir, taskId);
  const files = await Promise.all(paths.map(async (file) => ({ file, info: await stat(file) })));
  const current = files.map(({ file, info }) => `${path.basename(file)}:${info.size}:${info.mtimeMs}`).join('|');
  return { files, key: paths[0], current };
}

/** The hierarchy only needs session headers and spawn links, not the full rendered conversation. */
export async function readChildLinks(stateDir, taskId) {
  const { files, key, current } = await childFiles(stateDir, taskId);
  const held = dependencies.get(key);
  if (held?.version === current) return held.links;
  const links = emptyLinks();
  if (!key) return links;
  for (const { file } of files) scanTranscript(await readFile(file, 'utf8'), { links, linksOnly: true });
  remember(key, { version: current, links });
  return links;
}
const taskFile = (root, id) => path.join(root, 'tasks', `${id}.json`);
async function childVersion(root, ids) {
  const stamps = await Promise.all(ids.map(async (id) => {
    const info = await stat(taskFile(root, id)).catch(() => null);
    return `${id}:${info?.mtimeMs ?? 0}:${info?.size ?? 0}`;
  }));
  return stamps.length ? `|${stamps.join('|')}` : '';
}

async function enrichChild(root, item) {
  const child = item.child;
  let record;
  try { record = JSON.parse(await readFile(taskFile(root, child.id), 'utf8')); } catch { return; }
  if (record?.task_id !== child.id) return;
  const status = record.status === 'error' ? 'failed'
    : ['cancelled', 'interrupted', 'lost'].includes(record.status) ? 'stopped'
    : record.status === 'completed' ? 'completed' : 'running';
  item.child = {
    ...child, status,
    task: record.task_summary || child.task,
    model: record.resolved_model?.display || record.model || child.model,
    startedAt: typeof record.created_at === 'number' ? record.created_at : Date.parse(record.created_at) || item.at,
    endedAt: status === 'running' ? null : typeof record.updated_at === 'number' ? record.updated_at : Date.parse(record.updated_at) || null,
    detail: typeof record.final_response === 'string' ? record.final_response.trim().split('\n')[0].slice(0, 220) : null,
  };
}

/**
 * One child's transcript. `version` names the files' sizes and times; when the caller
 * already holds that version the items are not read or sent again.
 */
export async function readChildTranscript({ cwd, taskId, version, home, stateDir } = {}) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw Object.assign(new Error('cwd must be an absolute path'), { status: 400 });
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) throw Object.assign(new Error('Unknown agent id'), { status: 400 });
  stateDir ??= await taskStateDir(cwd, { home });
  const { files, key, current } = await childFiles(stateDir, taskId);
  if (!key) return readTaskLogTranscript(stateDir, taskId, version);
  const held = dependencies.get(key);
  if (version && held?.facts && held.version === current && version === current + await childVersion(stateDir, held.ids)) {
    return { found: true, version, unchanged: true, ...held.facts };
  }
  const items = [];
  const facts = {};
  const links = emptyLinks();
  for (const { file } of files) items.push(...scanTranscript(await readFile(file, 'utf8'), { facts, links }));
  const children = items.filter((item) => item.child);
  const ids = [...new Set(children.map((item) => item.child.id))];
  remember(key, { version: current, ids, facts, links });
  const revision = current + await childVersion(stateDir, ids);
  await Promise.all(children.map((item) => enrichChild(stateDir, item)));
  return { found: true, version: revision, items, ...facts };
}
