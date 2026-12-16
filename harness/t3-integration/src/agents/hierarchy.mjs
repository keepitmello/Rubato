import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readHeader } from '../../../pi-server/src/session-inspect.mjs';
import { resolveAgentDir } from '../../../rubato-pi/src/runtime-paths.mjs';
import { readChildLinks, taskStateDir, TASK_ID } from './transcript.mjs';

const text = (value) => typeof value === 'string' && value.trim() || undefined;
const task = (id) => typeof id === 'string' && TASK_ID.test(id);
const list = (dir) => readdir(dir, { withFileTypes: true }).catch(() => null);
const json = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);
const terminal = new Set(['completed', 'error', 'cancelled', 'interrupted', 'lost']);
const workspaces = new Map();

async function directoryStamp(dir) {
  const info = await stat(dir).catch(() => null);
  return info && `${info.ino}:${info.mtimeMs}:${info.ctimeMs}`;
}

// Keep only the fields the tree uses. A task record can also hold a long prompt and final answer.
async function taskEntry(file, id, held) {
  const info = await stat(file).catch(() => null);
  if (!info) return null;
  const version = `${info.ino}:${info.size}:${info.mtimeMs}`;
  if (held?.version === version) return held;
  const record = await json(file);
  if (record?.task_id !== id) return { version, row: null };
  const resolved = record.resolved_model;
  const row = {
    taskId: id, sessionId: text(record.child_session_id), parentTask: text(record.parent_task_id),
    parentSession: text(record.parent_session_id) ?? (record.depth > 1 ? undefined : text(record.root_session_id)),
    label: text(record.task_summary) ?? text(record.description) ?? text(record.name),
    role: text(record.role) ?? text(record.preset), status: text(record.status),
    model: text(resolved?.display) ?? text(record.model),
    effort: text(resolved?.reasoning) ?? text(resolved?.reasoning_effort) ?? text(resolved?.variant) ?? text(record.effort),
  };
  // Progress and prompt updates can replace the file without changing a single tree field.
  if (held && isDeepStrictEqual(held.row, row)) {
    held.version = version;
    held.links = null;
    return held;
  }
  return { version, row };
}

async function teamRows(dir) {
  const [state, roster] = await Promise.all([json(path.join(dir, 'state.json')), json(path.join(dir, 'task-members.json'))]);
  if (!text(state?.leadSessionId)) return [];
  const ids = roster ?? await json(path.join(dir, 'senpi-task-members.json'));
  const members = Array.isArray(state.members) ? state.members : [];
  return Object.entries(ids ?? {}).flatMap(([name, taskId]) => {
    if (!task(taskId)) return [];
    const member = members.find((item) => item?.name === name);
    return [{ taskId, name, team: text(state.teamName), role: text(member?.kind), sessionId: text(member?.sessionId),
      parentSession: state.leadSessionId }];
  });
}

async function refreshTasks(cache, dir, currentTaskId) {
  const stamp = await directoryStamp(dir);
  const rescan = stamp !== cache.tasksDirStamp;
  // Atomic writes change the directory; in-place writes need a check on live and open tasks.
  let ids;
  let changed = false;
  if (rescan) {
    const files = stamp ? await list(dir) : [];
    if (!files) return false; // Retry a failed listing rather than caching an empty directory.
    ids = new Set(files.filter((file) => file.isFile() && file.name.endsWith('.json'))
      .map((file) => file.name.slice(0, -5)).filter(task));
    for (const id of cache.records.keys()) {
      if (!ids.has(id)) {
        cache.records.delete(id);
        changed = true;
      }
    }
  } else {
    ids = new Set(cache.active);
    if (cache.records.has(currentTaskId)) ids.add(currentTaskId);
  }
  const pending = [...ids];
  for (let i = 0; i < pending.length; i += 32) {
    await Promise.all(pending.slice(i, i + 32).map(async (id) => {
      const held = cache.records.get(id);
      const next = await taskEntry(path.join(dir, `${id}.json`), id, held);
      if (held === next) return;
      if (next) cache.records.set(id, next);
      else cache.records.delete(id);
      changed = true;
    }));
  }
  cache.tasksDirStamp = stamp;
  return changed;
}

async function refreshTeams(cache, dir) {
  const stamp = await directoryStamp(dir);
  let changed = false;
  if (stamp !== cache.teamsDirStamp) {
    const runs = stamp ? await list(dir) : [];
    if (!runs) return false;
    const next = new Map();
    for (const run of runs) if (run.isDirectory()) next.set(run.name, cache.runs.get(run.name));
    changed = next.size !== cache.runs.size;
    cache.runs = next;
    cache.teamsDirStamp = stamp;
  }
  // Replacing a roster or state file changes the run's directory, not teams/runtime.
  for (const [name, held] of cache.runs) {
    const run = path.join(dir, name);
    const version = await directoryStamp(run);
    if (held?.version === version) continue;
    const members = version ? await teamRows(run) : [];
    cache.runs.set(name, { version, members });
    if (!isDeepStrictEqual(held?.members, members)) changed = true;
  }
  return changed;
}

function buildIndex(cache) {
  const byId = new Map(cache.records);
  const bySession = new Map();
  const byTask = new Map();
  const memberOf = new Map();
  cache.active = new Set();
  for (const id of [...byId.keys()].sort()) {
    const { row } = byId.get(id);
    if (!terminal.has(row?.status)) cache.active.add(id);
    if (!row) continue;
    if (row.parentTask) index(byTask, row.parentTask, id);
    else index(bySession, row.parentSession, id);
  }
  for (const { members } of cache.runs.values()) {
    for (const member of members) {
      memberOf.set(member.taskId, member);
      index(bySession, member.parentSession, member.taskId);
    }
  }
  return { byId, bySession, byTask, memberOf };
}

function workspaceIndex(stateDir, currentTaskId) {
  const cache = workspaces.get(stateDir) ?? { records: new Map(), runs: new Map() };
  if (!stateDir) return buildIndex(cache);
  // Evict whole workspaces, never the beginning of a large scan while reading its tail.
  workspaces.delete(stateDir);
  workspaces.set(stateDir, cache);
  if (workspaces.size > 32) workspaces.delete(workspaces.keys().next().value);
  // Serialize refreshes for concurrent panels, each of which can have a different open task.
  const refresh = (cache.pending ?? Promise.resolve()).then(async () => {
    const [tasks, teams] = await Promise.all([
      refreshTasks(cache, path.join(stateDir, 'tasks'), currentTaskId),
      refreshTeams(cache, path.join(stateDir, 'teams', 'runtime')),
    ]);
    if (!cache.index || tasks || teams) cache.index = buildIndex(cache);
    return cache.index;
  });
  cache.pending = refresh.catch(() => {});
  return refresh;
}

// Local ACP threads keep their workspace in the private bridge header, not the Pi directory.
async function agyWorkspace(threadId) {
  const name = threadId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  const header = await readHeader(path.join(resolveAgentDir(), 'agy-bridge-sessions', `${name}.jsonl`));
  return header?.id === threadId ? header.cwd : undefined;
}

function index(byParent, parent, id) {
  if (!parent) return;
  if (!byParent.has(parent)) byParent.set(parent, new Set());
  byParent.get(parent).add(id);
}

/** Discover edges only from reachable parents. Depth and root_session_id alone don't establish
 * parentage: a nested ACP child can start a private MCP session whose tasks all report depth 1. */
export async function buildAgentHierarchy({ cwd, stateDir, threadId, currentTaskId, bridge, snapshot }) {
  const meta = threadId ? await bridge?.agentThreadMetadata?.(threadId) : null;
  const sessionId = meta?.sessionId ?? bridge?.agentParentSessionId?.(threadId) ?? threadId;
  const nodes = [];
  const leadId = threadId ? `lead:${threadId}` : null;
  if (leadId) {
    if (meta?.companionLead) {
      const companionId = text(meta.companionId) ?? 'segno';
      nodes.push({ id: `companion:${companionId}`, parentId: null, kind: 'companion', companionId,
        label: text(meta.companionTitle) ?? companionId, threadId: text(meta.companionThreadId) });
    }
    nodes.push({ id: leadId, parentId: nodes[0]?.id ?? null, kind: 'lead', threadId,
      label: text(meta?.title) ?? 'Lead', model: text(meta?.model), status: text(meta?.status) });
  }
  cwd ??= meta?.cwd;
  if (!cwd && threadId && snapshot?.agents?.length) cwd = await agyWorkspace(threadId);
  if (!stateDir && typeof cwd === 'string' && path.isAbsolute(cwd)) stateDir = await taskStateDir(cwd);

  const { byId, bySession, byTask, memberOf } = await workspaceIndex(stateDir, currentTaskId);
  const liveChildren = new Map();
  const teams = new Map();
  const teamOf = new Map();
  const active = new Map((snapshot?.agents ?? []).filter((row) => task(row?.taskId)).map((row) => [row.taskId, row]));
  const roots = new Set();
  for (const team of snapshot?.teams ?? []) {
    teams.set(team.teamRunId, team.name);
    for (const id of team.members ?? []) if (task(id)) {
      teamOf.set(id, team.name);
      roots.add(id);
    }
  }
  for (const row of active.values()) {
    const team = teams.get(row.teamRunId ?? row.parentAgentId);
    if (team) teamOf.set(row.taskId, team);
    if (!team && active.has(row.parentAgentId)) {
      index(liveChildren, row.parentAgentId, row.taskId);
    } else roots.add(row.taskId);
  }
  for (const id of bySession.get(sessionId) ?? []) roots.add(id);

  async function expand(ids, rootParent) {
    const visited = new Map();
    function add(id, parentId) {
      if (!task(id)) return;
      const nodeId = `agent:${id}`;
      const seen = visited.get(nodeId);
      if (seen) {
        // A flat state update can precede the parent's launch record. Prefer the real edge
        // unless it would put a team member or an ancestor underneath its own subtree.
        if (rootParent && seen.parentId === rootParent && !teamOf.has(id) && !memberOf.has(id)) {
          for (let ancestor = visited.get(parentId); ancestor; ancestor = visited.get(ancestor.parentId)) {
            if (ancestor === seen) return;
          }
          seen.parentId = parentId;
        }
        return;
      }
      const row = active.get(id);
      const disk = byId.get(id)?.row;
      const member = memberOf.get(id);
      const node = {
        id: nodeId, parentId, kind: 'agent', taskId: id, threadId: rootParent ? threadId : undefined,
        label: text(row?.label) ?? text(row?.title) ?? disk?.label ?? text(row?.memberName) ?? member?.name ?? id,
        role: text(row?.role) ?? member?.role ?? disk?.role, team: teamOf.get(id) ?? member?.team,
        model: text(row?.model) ?? disk?.model ?? text(row?.modelLabel), effort: text(row?.effort) ?? disk?.effort,
        status: text(row?.status) ?? disk?.status,
      };
      visited.set(nodeId, node);
    }
    for (const id of ids) add(id, rootParent);
    // Map iteration includes newly discovered children without recursion or a depth limit.
    for (const parent of visited.values()) {
      const id = parent.taskId;
      const entry = byId.get(id);
      // Terminal tasks keep only their launch links until their record changes. A live
      // snapshot can wake a completed member, so always refresh live or open transcripts.
      const settled = terminal.has(entry?.row?.status) && terminal.has(parent.status);
      let links = settled && id !== currentTaskId ? entry.links : null;
      if (!links && stateDir) {
        links = await readChildLinks(stateDir, id).catch(() => null);
        if (entry) entry.links = settled ? links : null;
      }
      const sessions = new Set([entry?.row?.sessionId, memberOf.get(id)?.sessionId, ...(links?.sessions ?? [])]);
      for (const child of links?.children ?? []) add(child, parent.id);
      for (const child of byTask.get(id) ?? []) add(child, parent.id);
      for (const child of liveChildren.get(id) ?? []) add(child, parent.id);
      for (const session of sessions) {
        if (!session || session === sessionId) continue;
        for (const child of bySession.get(session) ?? []) add(child, parent.id);
      }
    }
    return visited;
  }

  const currentId = currentTaskId ? `agent:${currentTaskId}` : leadId;
  const reachable = await expand(roots, leadId);
  // A transcript may outlive its parent or be opened from a different thread.
  if (currentTaskId && !reachable.has(currentId)) {
    const branch = await expand([currentTaskId], null);
    return { currentId, nodes: [...branch.values()] };
  }
  return { currentId, nodes: [...nodes, ...reachable.values()] };
}
