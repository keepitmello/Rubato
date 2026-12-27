import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { searchIndex } from './session-search.mjs';
import { capToolText } from './session-search-index.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { stripTerminalT3Context } from '../../rubato-pi/src/context-notes/continuity.mjs';

// Read-only lookups over what other conversations left on disk: their transcripts, the
// subagents and team members they started, their context notes and their team boards.
// Only the derived search index is written. No SessionManager or runtime is started. The places it reads:
//   conversations   <agentDir>/sessions/**/<time>_<uuid>.jsonl
//   subagents       <project>/.rubato/{task,senpi-task}/tasks/st_X.json             (record)
//                   <project>/.rubato/{task,senpi-task}/children/st_X/sessions/st_X/*.jsonl
//                   <project>/.rubato/{task,senpi-task}/children/st_X/acp-transcript.jsonl  (agy acp children)
//   team runs       <project>/.rubato/{task,senpi-task}/teams/runtime/<runId>/{state,task-members}.json,
//                   tasks/<n>.json (the shared board) and inboxes/** (team messages)
//   context notes   <agentDir>/context-notes/<sha256(session uuid)>.sqlite
// A team member is a subagent, so it is addressed by its st_ id like any other.

export const INSPECT_LIMITS = Object.freeze({ searchDefault: 8, searchMax: 30, hitsPerTarget: 3, snippetChars: 240,
  agentsMax: 40, boardMessages: 20, boardChars: 400, noteListChars: 600 });

const STATE_DIR_NAMES = Object.freeze(['task', 'senpi-task']);
const AGENT_ID = /^st_[0-9a-z]+$/i;
const SESSION_FILE = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
export const LIVE_MAX_AGE_MS = 20 * 60_000;

export const isAgentId = (id) => typeof id === 'string' && AGENT_ID.test(id);
const ms = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value
  : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
/** A record's model as team_create prints it: `provider/model[:effort]`. */
const modelName = (record) => {
  const resolved = record.resolved_model;
  const name = typeof resolved?.display === 'string' ? resolved.display : typeof record.model === 'string' ? record.model : null;
  const effort = resolved?.reasoning_effort;
  return name && typeof effort === 'string' && effort ? `${name}:${effort}` : name;
};
const clip = (text, max) => text.length > max ? text.slice(0, max) + '…' : text;
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n') : '';
const timeOf = (entry) => typeof entry?.message?.timestamp === 'number' ? entry.message.timestamp
  : Number.isFinite(Date.parse(entry?.timestamp)) ? Date.parse(entry.timestamp) : null;

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return undefined; }
}
/** The task engine preserves the pre-rename sidecar on upgrade and writes the current one on roster changes. */
export async function readTeamMemberMap(dir) {
  return await readJson(path.join(dir, 'task-members.json'))
    ?? await readJson(path.join(dir, 'senpi-task-members.json')) ?? {};
}
async function list(dir) {
  try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
}

/** The task state dirs a project can hold: `.rubato/task`, or the legacy `.rubato/senpi-task`. */
export function taskStateDirs(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return [];
  return STATE_DIR_NAMES.map((name) => path.join(cwd, '.rubato', name)).filter((dir) => existsSync(path.join(dir, 'tasks')) || existsSync(path.join(dir, 'teams')));
}

export const agentSessionDir = (stateDir, agentId) => path.join(stateDir, 'children', agentId, 'sessions', agentId);
/**
 * An `agy acp` child keeps no Pi session; its runner writes the same format to this file
 * (packages/task/src/runners/agy/agy-transcript.ts AGY_TRANSCRIPT_FILE).
 */
export const agentAcpTranscript = (stateDir, agentId) => path.join(stateDir, 'children', agentId, 'acp-transcript.jsonl');
/** A child's conversation files, oldest first: its Pi sessions, else the file its ACP runner writes. */
export async function agentTranscriptFiles(stateDir, agentId) {
  const files = await jsonlFiles(agentSessionDir(stateDir, agentId));
  if (files.length) return files;
  const acp = agentAcpTranscript(stateDir, agentId);
  return existsSync(acp) ? [acp] : [];
}
export const notesDatabasePath = (agentDir, sessionUuid) =>
  path.join(agentDir, 'context-notes', `${createHash('sha256').update(sessionUuid).digest('hex')}.sqlite`);

export async function jsonlFiles(dir) {
  return (await list(dir)).filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => path.join(dir, entry.name)).sort();
}

/**
 * When a subagent last did something: its transcript grows with every message, tool result and
 * notification. Its record only changes when its status does, so a run that died or hangs keeps
 * an old updatedAt next to "running" and looks the same as one that is working. The app's status
 * board reads the same clock (harness/t3-integration/src/status-board/scan.mjs).
 */
export async function lastActivity(files) {
  const file = files.at(-1);
  return file ? ms((await stat(file).catch(() => undefined))?.mtimeMs) : null;
}

/** First line of a transcript: its header (`id`, `cwd`), read without loading the file. */
export async function readHeader(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0];
    const header = JSON.parse(line);
    return header?.type === 'session' ? header : undefined;
  } catch { return undefined; } finally { await handle?.close(); }
}

/** Synchronous first-line header read for scoped search index filtering. */
export function readHeaderSync(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.allocUnsafe(8192);
    const n = readSync(fd, buffer, 0, buffer.length, 0);
    const nl = buffer.subarray(0, n).indexOf(10);
    const line = buffer.subarray(0, nl >= 0 ? nl : n).toString('utf8');
    const header = JSON.parse(line);
    return header?.type === 'session' ? header : undefined;
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

/** The live branch: from the last entry back through parentId, oldest first. */
export function branchOf(entries) {
  const body = entries.filter((entry) => entry.type !== 'session' && typeof entry.id === 'string');
  const byId = new Map(body.map((entry) => [entry.id, entry]));
  const branch = [];
  const seen = new Set();
  let entry = body.at(-1);
  while (entry && !seen.has(entry.id)) { seen.add(entry.id); branch.push(entry); entry = byId.get(entry.parentId); }
  branch.reverse();
  return { branch, rooted: !branch.length || !branch[0].parentId };
}

export async function readLiveEntries(file, nowMs = Date.now()) {
  let raw;
  try { raw = await readFile(`${file}.live.json`, 'utf8'); } catch { return null; }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(parsed?.entries) || !parsed.entries.length) return null;
  const updatedAt = Number(parsed.updatedAt);
  if (Number.isFinite(updatedAt) && nowMs - updatedAt >= LIVE_MAX_AGE_MS) return null;
  return {
    entries: parsed.entries,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
    ...(Object.hasOwn(parsed, 'branchLeafId') ? { branchLeafId: parsed.branchLeafId ?? null } : {}),
  };
}

export function mergeLiveEntries(branch, live, { requireBranchMatch = false } = {}) {
  if (!live?.entries?.length) return { entries: branch, liveCount: 0, liveUpdatedAt: null };
  const currentLeafId = branch.at(-1)?.id ?? null;
  if (live.branchLeafId !== undefined) {
    if (live.branchLeafId !== currentLeafId) {
      return { entries: branch, liveCount: 0, liveUpdatedAt: null };
    }
  } else if (requireBranchMatch) {
    return { entries: branch, liveCount: 0, liveUpdatedAt: null };
  }
  const committedAssistantTs = new Set();
  const committedToolIds = new Set();
  for (const entry of branch) {
    if (entry?.type !== 'message') continue;
    const msg = entry.message;
    if (msg?.role === 'assistant') {
      if (Number.isFinite(msg.timestamp)) committedAssistantTs.add(msg.timestamp);
      if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (part?.type === 'toolCall' && typeof part.id === 'string') committedToolIds.add(part.id);
        }
      }
    } else if (msg?.role === 'toolResult' && typeof msg.toolCallId === 'string') {
      committedToolIds.add(msg.toolCallId);
    }
  }
  const liveAssistant = live.entries.find((e) => e?.type === 'message' && e.message?.role === 'assistant');
  if (liveAssistant && Number.isFinite(liveAssistant.message?.timestamp) && committedAssistantTs.has(liveAssistant.message.timestamp)) {
    return { entries: branch, liveCount: 0, liveUpdatedAt: null };
  }
  let parentId = currentLeafId;
  const appended = live.entries.filter((entry) => {
    if (entry?.type !== 'message') return false;
    if (entry.message?.role === 'toolResult' && typeof entry.message.toolCallId === 'string') {
      return !committedToolIds.has(entry.message.toolCallId);
    }
    return true;
  }).map((entry, idx) => {
    const id = typeof entry.id === 'string' && entry.id ? entry.id : `live-${live.updatedAt ?? 0}-${idx}`;
    const next = { ...entry, id, parentId, _live: true };
    parentId = id;
    return next;
  });
  if (!appended.length) return { entries: branch, liveCount: 0, liveUpdatedAt: null };
  return { entries: [...branch, ...appended], liveCount: appended.length, liveUpdatedAt: live.updatedAt };
}

/** Every whole entry of a transcript, in file order. */
export async function readEntries(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch { return []; }
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const entry = JSON.parse(line); if (entry && typeof entry === 'object') entries.push(entry); } catch {}
  }
  return entries;
}

// The app wraps attachment metadata into the user's message; remove only a terminal envelope, never prose examples.
const withoutAppContext = (text) => stripTerminalT3Context(text).replace(/\[Image: [^\]]*\]/g, '').trim();

/**
 * What a person or the model wrote in one entry, and who: user, assistant, a tool result, or a
 * message from another conversation. Thinking, compaction summaries and bookkeeping have none.
 * Tool calls and tool output only count when `tools` asks for them.
 */
export function entryText(entry, { tools = false } = {}) {
  if (entry?.type === 'custom_message') {
    if (entry.customType === 'rubato-session-message') {
      const kind = entry.details?.kind;
      if (!tools && (kind === 'wake' || kind === 'notice')) return undefined;
      const toolOnly = kind === 'wake' || kind === 'notice';
      return { role: 'session-message', text: typeof entry.details?.text === 'string' ? entry.details.text : textOf(entry.content), ...(toolOnly ? { toolOnly: true } : {}) };
    }
    if (!tools) return undefined;
    const text = typeof entry.details?.text === 'string' ? entry.details.text : textOf(entry.content);
    return text ? { role: 'custom', name: entry.customType ?? null, text, toolOnly: true } : undefined;
  }
  if (entry?.type !== 'message') return undefined;
  const { role, content } = entry.message ?? {};
  if (role === 'user') {
    if (!tools && entry.message?.rubatoOrigin === 'restart') return undefined;
    const raw = typeof entry.message?.rubatoAppText === 'string' ? entry.message.rubatoAppText : withoutAppContext(textOf(content));
    return { role, text: raw, ...(entry.message?.rubatoOrigin === 'restart' ? { toolOnly: true } : {}) };
  }
  if (role === 'assistant') {
    const calls = Array.isArray(content) ? content.filter((part) => part?.type === 'toolCall') : [];
    const said = textOf(content);
    const called = tools ? calls.map((call) => `${call.name} ${JSON.stringify(call.arguments ?? {})}`).join('\n') : '';
    return { role, text: [said, called].filter(Boolean).join('\n'), toolCalls: calls };
  }
  if (!tools) return undefined;
  if (role === 'toolResult') return { role: 'tool', name: entry.message.toolName, text: textOf(content), isError: Boolean(entry.message.isError) };
  if (role === 'bashExecution') return { role: 'tool', name: 'bash', text: `${entry.message.command ?? ''}\n${entry.message.output ?? ''}` };
  return undefined;
}

function projectEntry(entry, tools) {
  if (!entry?.id) return null;
  const item = entryText(entry, { tools });
  if (!item?.text) return null;
  const text = item.role === 'tool' || item.toolOnly ? '' : tools && item.toolCalls?.length ? textOf(entry.message.content) : item.text;
  return {
    entryId: entry.id, role: item.role, name: item.name, at: ms(timeOf(entry)), text,
    calls: tools ? capToolText(item.text.slice(text.length).trim()) : '',
  };
}

/** Project an array of transcript entries into the search-index entry shape. */
export function projectEntriesForSearch(entries, tools = false) {
  const out = [];
  for (const entry of entries) {
    const projected = projectEntry(entry, tools);
    if (projected) out.push(projected);
  }
  return out;
}

const startsTurn = (entry) => {
  const found = entryText(entry);
  return found?.role === 'user' || found?.role === 'session-message';
};

/**
 * The turn that holds `entryId`: from the input that started it to the entry before the next
 * input, following the newest continuation forward. Works off the live branch too, so a hit on
 * a rewound branch still reads in its own context.
 */
export function turnAround(entries, entryId) {
  const body = entries.filter((entry) => entry.type !== 'session' && typeof entry.id === 'string');
  const byId = new Map(body.map((entry) => [entry.id, entry]));
  const target = byId.get(entryId);
  if (!target) return undefined;
  const before = [];
  const seen = new Set();
  let entry = target;
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id);
    before.unshift(entry);
    if (startsTurn(entry)) break;
    entry = byId.get(entry.parentId);
  }
  const children = new Map();
  for (const item of body) {
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item);
  }
  const after = [];
  entry = children.get(target.id)?.at(-1);
  while (entry && !seen.has(entry.id) && !startsTurn(entry)) {
    seen.add(entry.id);
    after.push(entry);
    entry = children.get(entry.id)?.at(-1);
  }
  return { entries: [...before, ...after], targetIndex: before.length - 1 };
}

/** Keeps the turn's opening input, a window around the target and the closing answer. */
export function windowTurn(summaries, targetIndex, count) {
  if (summaries.length <= count) return { messages: summaries, truncated: false };
  const keep = new Set([0, summaries.length - 1]);
  let low = targetIndex, high = targetIndex;
  keep.add(targetIndex);
  while (keep.size < count && (low > 0 || high < summaries.length - 1)) {
    if (high < summaries.length - 1) keep.add(++high);
    if (keep.size < count && low > 0) keep.add(--low);
  }
  return { messages: [...keep].sort((a, b) => a - b).map((index) => summaries[index]), truncated: true };
}

function readTranscript(file, tools, startOffset = 0) {
  const entries = [];
  let id = SESSION_FILE.exec(file)?.[1], cwd = null, title;
  let hasHeader = false, hasTitle = false;
  function parse(buffer) {
    if (!buffer.length) return;
    let entry;
    try { entry = JSON.parse(buffer.toString('utf8')); } catch { return; }
    if (entry?.type === 'session') { hasHeader = true; id = entry.id; cwd = entry.cwd ?? null; return; }
    if (entry?.type === 'session_info') { hasTitle = true; title = entry.name; return; }
    const projected = projectEntry(entry, tools);
    if (projected) entries.push(projected);
  }
  // Runs in the search worker. Avoid an async stream lifecycle per small file,
  // but never materialize a whole long session or repeatedly copy a large line.
  let fd;
  let offset = startOffset;
  let complete = true;
  try {
    fd = openSync(file, 'r');
    const chunk = Buffer.allocUnsafe(128 * 1024);
    let pos = startOffset;
    let parts = [];
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, pos));) {
      const data = chunk.subarray(0, n);
      let start = 0;
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        const line = data.subarray(start, end);
        parse(parts.length ? Buffer.concat([...parts, line]) : line);
        parts = [];
        start = end + 1;
        offset = pos + start;
      }
      if (start < n) parts.push(Buffer.from(data.subarray(start)));
      pos += n;
    }
    if (parts.length) {
      parse(Buffer.concat(parts));
      complete = false;
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
    return { entries: [], offset: null, hasHeader: false, hasTitle: false };
  } finally { if (fd !== undefined) closeSync(fd); }
  return { id, cwd, title, entries, offset: complete ? offset : null, hasHeader, hasTitle };
}

/**
 * Stream-reads a transcript JSONL on disk, resolves its active branch (parentId chain),
 * optionally merges branch-bound `.live.json`, and returns projected search entries
 * without materializing raw media/tool payloads in memory.
 */
export async function readActiveBranchTranscript(file, { tools = false, includeLive = false, nowMs = Date.now() } = {}) {
  const byId = new Map();
  let lastNode = null;
  function parse(buffer) {
    if (!buffer.length) return;
    let entry;
    try { entry = JSON.parse(buffer.toString('utf8')); } catch { return; }
    if (!entry || typeof entry !== 'object' || entry.type === 'session' || typeof entry.id !== 'string') return;
    let assistantTs = null;
    let toolIds = null;
    if (includeLive && entry.type === 'message') {
      const msg = entry.message;
      if (msg?.role === 'assistant') {
        if (Number.isFinite(msg.timestamp)) assistantTs = msg.timestamp;
        if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part?.type === 'toolCall' && typeof part.id === 'string') {
              if (!toolIds) toolIds = [];
              toolIds.push(part.id);
            }
          }
        }
      } else if (msg?.role === 'toolResult' && typeof msg.toolCallId === 'string') {
        toolIds = [msg.toolCallId];
      }
    }
    const node = {
      id: entry.id,
      parentId: entry.parentId,
      projected: projectEntry(entry, tools),
      assistantTs,
      toolIds,
    };
    byId.set(entry.id, node);
    lastNode = node;
  }
  let fd;
  try {
    fd = openSync(file, 'r');
    const chunk = Buffer.allocUnsafe(128 * 1024);
    let parts = [];
    for (let n; (n = readSync(fd, chunk));) {
      const data = chunk.subarray(0, n);
      let start = 0;
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        const line = data.subarray(start, end);
        parse(parts.length ? Buffer.concat([...parts, line]) : line);
        parts = [];
        start = end + 1;
      }
      if (start < n) parts.push(Buffer.from(data.subarray(start)));
    }
    if (parts.length) parse(Buffer.concat(parts));
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
    return { entries: [], leafId: null, liveCount: 0, liveUpdatedAt: null };
  } finally { if (fd !== undefined) closeSync(fd); }

  const branchNodes = [];
  const seen = new Set();
  let cur = lastNode;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    branchNodes.push(cur);
    cur = byId.get(cur.parentId);
  }
  branchNodes.reverse();
  const entries = [];
  for (const node of branchNodes) if (node.projected) entries.push(node.projected);
  const leafId = branchNodes.at(-1)?.id ?? null;
  let liveCount = 0;
  let liveUpdatedAt = null;
  if (includeLive) {
    const live = await readLiveEntries(file, nowMs);
    if (live?.entries?.length && live.branchLeafId !== undefined && live.branchLeafId === leafId) {
      const committedAssistantTs = new Set();
      const committedToolIds = new Set();
      for (const node of branchNodes) {
        if (node.assistantTs !== null) committedAssistantTs.add(node.assistantTs);
        if (node.toolIds) for (const tid of node.toolIds) committedToolIds.add(tid);
      }
      const liveAssistant = live.entries.find((e) => e?.type === 'message' && e.message?.role === 'assistant');
      const alreadyCommitted = liveAssistant && Number.isFinite(liveAssistant.message?.timestamp) && committedAssistantTs.has(liveAssistant.message.timestamp);
      if (!alreadyCommitted) {
        let parentId = leafId;
        const appended = live.entries.filter((entry) => {
          if (entry?.type !== 'message') return false;
          if (entry.message?.role === 'toolResult' && typeof entry.message.toolCallId === 'string') {
            return !committedToolIds.has(entry.message.toolCallId);
          }
          return true;
        }).map((entry, idx) => {
          const id = typeof entry.id === 'string' && entry.id ? entry.id : `live-${live.updatedAt ?? 0}-${idx}`;
          const next = { ...entry, id, parentId, _live: true };
          parentId = id;
          return next;
        });
        if (appended.length) {
          liveCount = appended.length;
          liveUpdatedAt = live.updatedAt;
          for (const item of projectEntriesForSearch(appended, tools)) entries.push(item);
        }
      }
    }
  }
  return { entries, leafId, liveCount, liveUpdatedAt };
}

/**
 * The read-only inspector. `cwds()` lists the folders conversations ran in (their task state dirs
 * hold subagents and teams); `titleOf(id)` names a conversation; `locate(id)` finds its transcript.
 */
export function createInspector({ agentDir, sessionsDir, cwds, titleOf = () => undefined, locate, appThreads, client, timeoutMs }) {
  // A folder reached through a symlink holds the same state dir; it is read once, by its real path.
  async function stateDirs() {
    const dirs = new Set();
    const allCwds = [...(await cwds()), ...((await appThreads?.cwds?.()) ?? [])];
    for (const cwd of new Set(allCwds)) for (const dir of taskStateDirs(cwd)) dirs.add(await realpath(dir).catch(() => dir));
    return [...dirs];
  }
  async function recordsIn(stateDir, wantedFiles) {
    const records = [];
    if (wantedFiles?.size === 0) return records;
    for (const entry of await list(path.join(stateDir, 'tasks'))) {
      if (!entry.isFile() || !/^st_.+\.json$/.test(entry.name) || (wantedFiles && !wantedFiles.has(entry.name))) continue;
      const record = await readJson(path.join(stateDir, 'tasks', entry.name));
      if (record?.task_id) records.push(record);
    }
    return records;
  }
  async function teamsIn(stateDir) {
    const root = path.join(stateDir, 'teams', 'runtime');
    const teams = [];
    for (const entry of await list(root)) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const state = await readJson(path.join(dir, 'state.json'));
      if (!state?.teamRunId) continue;
      teams.push({ dir, state, members: await readTeamMemberMap(dir) });
    }
    return teams;
  }
  const memberOf = (teams, agentId) => {
    for (const team of teams) for (const [name, id] of Object.entries(team.members)) if (id === agentId) return { team, name };
  };
  function agentRow(record, teams, { from, lastActivityAt } = {}) {
    const member = memberOf(teams, record.task_id);
    return {
      agentId: record.task_id,
      name: record.task_summary || record.name || record.task_id,
      status: record.status ?? null,
      model: modelName(record),
      ...(from && record.parent_session_id && record.parent_session_id !== from ? { parentSessionId: record.parent_session_id } : {}),
      ...(member ? { team: { teamRunId: member.team.state.teamRunId, teamName: member.team.state.teamName ?? null, member: member.name } } : {}),
      createdAt: ms(record.created_at),
      updatedAt: ms(record.updated_at),
      lastActivityAt: lastActivityAt ?? null,
    };
  }
  function teamRow(team, records) {
    const byId = new Map(records.map((record) => [record.task_id, record]));
    const kinds = new Map((team.state.members ?? []).map((member) => [member.name, member]));
    const names = new Set([...Object.keys(team.members), ...kinds.keys()]);
    return {
      teamRunId: team.state.teamRunId,
      teamName: team.state.teamName ?? null,
      status: team.state.status ?? null,
      leadSessionId: team.state.leadSessionId ?? null,
      createdAt: ms(team.state.createdAt),
      members: [...names].map((name) => ({ name, kind: kinds.get(name)?.kind ?? null,
        status: byId.get(team.members[name])?.status ?? kinds.get(name)?.status ?? null, agentId: team.members[name] ?? null })),
    };
  }

  /** Where a subagent lives, from its st_ id alone. */
  async function findAgent(agentId) {
    for (const stateDir of await stateDirs()) {
      const record = await readJson(path.join(stateDir, 'tasks', `${agentId}.json`));
      if (record?.task_id === agentId) return { stateDir, record, project: path.dirname(path.dirname(stateDir)) };
    }
    return undefined;
  }

  /** The subagents and team runs a conversation started (subagents of its subagents included). */
  async function related(sessionId, cwd) {
    const agents = [];
    const teams = [];
    for (const stateDir of taskStateDirs(cwd)) {
      const records = await recordsIn(stateDir);
      const runs = await teamsIn(stateDir);
      const mine = records.filter((record) => record.parent_session_id === sessionId || record.root_session_id === sessionId)
        .sort((a, b) => (ms(a.created_at) ?? 0) - (ms(b.created_at) ?? 0));
      for (const record of mine) {
        const lastActivityAt = await lastActivity(await agentTranscriptFiles(stateDir, record.task_id));
        agents.push(agentRow(record, runs, { from: sessionId, lastActivityAt }));
      }
      teams.push(...runs.filter((team) => team.state.leadSessionId === sessionId).map((team) => teamRow(team, records)));
    }
    const max = INSPECT_LIMITS.agentsMax;
    return { agents: agents.slice(-max), agentsTruncated: agents.length > max, teams };
  }

  /** A subagent as a target: what it is, where it came from, and its transcript files. */
  async function agent(agentId) {
    const found = await findAgent(agentId);
    if (!found) return undefined;
    const runs = await teamsIn(found.stateDir);
    const files = await agentTranscriptFiles(found.stateDir, agentId);
    const resultDir = path.join(found.stateDir, 'completion-results', agentId);
    const results = (await list(resultDir)).filter((entry) => entry.isFile()).map((entry) => path.join(resultDir, entry.name)).sort();
    const header = files.length ? await readHeader(files.at(-1)) : undefined;
    return {
      ...found,
      files,
      sessionUuid: header?.id ?? null,
      member: memberOf(runs, agentId),
      runs,
      info: {
        ...agentRow(found.record, runs, { lastActivityAt: await lastActivity(files) }),
        parentSessionId: found.record.parent_session_id ?? null,
        rootSessionId: found.record.root_session_id ?? null,
        cwd: found.project,
        ...(results.length ? { resultFile: results.at(-1) } : {}),
      },
    };
  }

  /** The current version of each context note a conversation (by its session uuid) kept. */
  async function notes(sessionUuid, { chars, notePath }) {
    const file = notesDatabasePath(agentDir, sessionUuid);
    if (!existsSync(file)) return { notes: [], available: false };
    const { DatabaseSync } = await import('node:sqlite');
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const hasActiveNotes = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_notes'").get());
      const rows = hasActiveNotes
        ? db.prepare(`SELECT a.path, n.text, n.window_id FROM active_notes a
            JOIN notes n ON n.id = a.note_id
            ORDER BY a.path`).all()
        : db.prepare(`SELECT n.path, n.text, n.window_id FROM notes n
            JOIN (SELECT path, MAX(ordinal) AS latest FROM notes GROUP BY path) m ON m.path = n.path AND m.latest = n.ordinal
            ORDER BY n.path`).all();
      if (notePath !== undefined) {
        const row = rows.find((item) => item.path === notePath);
        return { available: true, notes: row ? [{ path: row.path, windowId: row.window_id, text: clip(row.text, chars), chars: row.text.length }] : [],
          paths: rows.map((item) => item.path) };
      }
      const each = Math.max(INSPECT_LIMITS.noteListChars, Math.floor(chars / Math.max(1, rows.length)));
      return { available: true, notes: rows.map((row) => ({ path: row.path, windowId: row.window_id, text: clip(row.text, each), chars: row.text.length })) };
    } catch (error) {
      return { available: false, notes: [], error: `context notes could not be read: ${error?.message ?? error}` };
    } finally { try { db?.close(); } catch {} }
  }

  /** A team run's shared board (its work items) and its latest team messages. */
  async function board(team, records) {
    const items = [];
    for (const entry of await list(path.join(team.dir, 'tasks'))) {
      if (!entry.isFile() || !/^\d+\.json$/.test(entry.name)) continue;
      const item = await readJson(path.join(team.dir, 'tasks', entry.name));
      if (!item?.id) continue;
      items.push({ id: String(item.id), subject: item.subject ?? '', status: item.status ?? null, owner: item.owner ?? null,
        ...(item.blockedBy?.length ? { blockedBy: item.blockedBy } : {}),
        description: clip(oneLine(item.description ?? ''), INSPECT_LIMITS.boardChars), updatedAt: ms(item.updatedAt) });
    }
    items.sort((a, b) => Number(a.id) - Number(b.id));
    const messages = new Map();
    const walk = async (dir) => {
      for (const entry of await list(dir)) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.name.endsWith('.json')) {
          const message = await readJson(file);
          if (message?.messageId && !messages.has(message.messageId)) messages.set(message.messageId, message);
        }
      }
    };
    await walk(path.join(team.dir, 'inboxes'));
    const latest = [...messages.values()].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)).slice(-INSPECT_LIMITS.boardMessages);
    return { ...teamRow(team, records), tasks: items,
      messages: latest.map((message) => ({ from: message.from ?? null, to: message.to ?? null, at: ms(message.timestamp),
        ...(message.summary ? { summary: message.summary } : {}), text: clip(oneLine(String(message.body ?? '')), INSPECT_LIMITS.boardChars) })),
      messagesTruncated: messages.size > latest.length };
  }

  /** Boards of the team runs a conversation led, or of the team a subagent belongs to. */
  async function boards({ sessionId, cwd, agentId }) {
    // Board rows use only their registered members' task records, not the project's entire task history.
    const recordsFor = (stateDir, teams) => recordsIn(stateDir,
      new Set(teams.flatMap((team) => Object.values(team.members).map((id) => `${id}.json`))));
    if (agentId) {
      const found = await agent(agentId);
      if (!found?.member) return [];
      const team = found.member.team;
      return [await board(team, await recordsFor(found.stateDir, [team]))];
    }
    const result = [];
    for (const stateDir of taskStateDirs(cwd)) {
      const teams = (await teamsIn(stateDir)).filter((team) => team.state.leadSessionId === sessionId);
      const records = await recordsFor(stateDir, teams);
      for (const team of teams) result.push(await board(team, records));
    }
    return result;
  }

  async function search(input) {
    const teams = new Map();
    return searchIndex({ agentDir, sessionsDir, titleOf, appThreads, client, timeoutMs,
      limits: INSPECT_LIMITS, stateDirs: await stateDirs(), readTranscript, readHeader: readHeaderSync,
      readActiveBranch: readActiveBranchTranscript, readRecord: readJson,
      async known(id) {
        if (isAgentId(id)) return Boolean(await findAgent(id));
        return Boolean(await locate?.(id).catch(() => null) || await appThreads?.resolveId?.(id));
      },
      async team(dir, id) {
        if (!teams.has(dir)) teams.set(dir, await teamsIn(dir));
        const { team } = agentRow({ task_id: id }, teams.get(dir));
        return team ? { kind: 'team-member', team } : {};
      },
    }, input);
  }

  return { stateDirs, findAgent, related, agent, notes, boards, search };
}
