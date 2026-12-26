// What `/rubato/session-state?threadId=` answers on T3's V2 orchestrator: the session's Speed
// Index, its agents and teams for the Agents panel and the chat's spawn rows, and the prompt
// cache behind the context ring. Upstream's Pi adapter has no place for these (it maps only
// a tool named `subagent`), so the panel reads them here.
//
// The agent rules are V1's (events.mjs EventProjection): a resident team member that ends its
// turn rests (`idle`, with `awaiting` when work of its own will wake it), not done; an agent
// revived by AgentSend or by its own wakes works again; a team follows its members; boards ride
// on the team. Rather than restate them, a headless projection is fed
// the same engine records and its task events are folded into rows.
import { EventProjection, cacheFrom } from './events.mjs';
import { defaultAgySpeedStateDir, readAgyThreadSpeed } from './agy-speed.mjs';
import { buildAgentHierarchy } from './agents/hierarchy.mjs';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function agySessionStateFile(stateDir, threadId) {
  if (!stateDir || typeof threadId !== 'string' || !threadId.trim()) return undefined;
  const safe = threadId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(stateDir, `agy-state-${safe}.json`);
}

export function agyControlEndpointFile(stateDir, threadId) {
  if (!stateDir || typeof threadId !== 'string' || !threadId.trim()) return undefined;
  const safe = threadId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(stateDir, `agy-control-${safe}.json`);
}

export function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function writeAgyControlEndpoint(stateDir, threadId, endpoint) {
  const file = agyControlEndpointFile(stateDir, threadId);
  if (!file || !endpoint?.url || !endpoint?.token) return false;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({
        url: endpoint.url,
        token: endpoint.token,
        pid: Number.isInteger(endpoint.pid) ? endpoint.pid : process.pid,
      }),
      { mode: 0o600 },
    );
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function readAgyControlEndpoint(stateDir, threadId) {
  const file = agyControlEndpointFile(stateDir, threadId);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const url = typeof parsed?.url === 'string' ? parsed.url.trim() : '';
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    const pid = Number.isInteger(parsed?.pid) ? parsed.pid : 0;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token || !pidIsAlive(pid)) return null;
    return { url, token, pid };
  } catch {
    return null;
  }
}

export function removeAgyControlEndpoint(stateDir, threadId, expectedPid = process.pid, expectedToken = undefined) {
  const file = agyControlEndpointFile(stateDir, threadId);
  if (!file) return false;
  try {
    if (expectedPid !== undefined || expectedToken !== undefined) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (expectedPid !== undefined && Number.isInteger(parsed?.pid) && parsed.pid !== expectedPid) return false;
      if (expectedToken !== undefined && typeof parsed?.token === 'string' && parsed.token !== expectedToken) return false;
    }
    rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function writeAgySessionState(stateDir, threadId, fold, nowMs = Date.now()) {
  const file = agySessionStateFile(stateDir, threadId);
  if (!file || !fold) return false;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${nowMs}.tmp`;
    const payload = {
      version: 1,
      updatedAt: nowMs,
      snapshot: fold.snapshot(),
      saved: fold.saved(),
    };
    writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function readAgySessionStateRecord(stateDir, threadId) {
  const file = agySessionStateFile(stateDir, threadId);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function readAgySessionState(stateDir, threadId) {
  const parsed = readAgySessionStateRecord(stateDir, threadId);
  const snapshot = parsed?.snapshot;
  if (!snapshot || typeof snapshot !== 'object') return null;
  return {
    speedIndex: Number.isInteger(snapshot.speedIndex) ? snapshot.speedIndex : null,
    agents: Array.isArray(snapshot.agents) ? snapshot.agents : [],
    teams: Array.isArray(snapshot.teams) ? snapshot.teams : [],
    cache: snapshot.cache ?? null,
  };
}

// T3's `waiting` is work that needs the person, so the panel draws it as working; a member
// resting until its mail is `idle`.
const STATUS_OF_PROGRESS = { idle: 'idle', running: 'running', pending: 'running' };
const nonempty = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** One session's state, fed every engine record a V2 connection receives (rpc-connection.mjs). */
export class SessionStateFold {
  // `changed()` runs after anything a GUI restart must find again (the bridge saves the fold).
  constructor({ threadId, sessionId, instanceId = 'rubato', changed = () => {} }) {
    this.threadId = threadId;
    this.changed = changed;
    this.agents = new Map();
    this.speedIndex = null;
    this.cache = null;
    this.projection = new EventProjection({ threadId, sessionId, instanceId, emit: (event) => this.fold(event) });
  }
  get sessionId() { return this.projection.sessionId; }
  /** A fold saved by `saved()`, for the session it was saved for. */
  static restore(saved, options) {
    const fold = new SessionStateFold({ ...options, sessionId: saved.sessionId });
    // A fold saved before resting became `idle` named it `waiting`; nothing else did.
    for (const row of Array.isArray(saved.agents) ? saved.agents : [])
      if (row && typeof row.taskId === 'string') fold.agents.set(row.taskId, row.status === 'waiting' ? { ...row, status: 'idle' } : row);
    fold.speedIndex = Number.isInteger(saved.speedIndex) ? saved.speedIndex : null;
    // The links behind the rows too: a resident member's next tick, its team's end and a new
    // board need them, not only the rows they made.
    fold.projection.restoreTasks(saved.projection);
    return fold;
  }
  /** What a GUI restart restores: the cache is asked again on attach, so it stays out. */
  saved() {
    return { sessionId: this.sessionId, speedIndex: this.speedIndex, agents: [...this.agents.values()],
      projection: this.projection.savedTasks() };
  }
  rebind(sessionId) {
    if (this.projection.sessionId === sessionId) return;
    // Another conversation now: nothing of the previous one's agents, speed or cache applies.
    this.projection.reset(sessionId);
    this.agents.clear();
    this.speedIndex = null;
    this.cache = null;
    this.changed();
  }
  feed(event) {
    try { this.projection.project(event); } catch { /* a record the panel cannot read changes nothing */ }
  }
  fold(event) {
    const payload = event.payload ?? {};
    if (event.type === 'thread.metadata.updated' && payload.metadata && 'speedIndex' in payload.metadata) {
      const speed = payload.metadata.speedIndex;
      this.speedIndex = Number.isInteger(speed) ? speed : null;
      this.changed();
      return;
    }
    if (event.type === 'task.replaced') {
      const taskId = nonempty(payload.taskId);
      if (taskId && this.agents.delete(taskId)) this.changed();
      return;
    }
    if (!['task.started', 'task.updated', 'task.progress', 'task.completed'].includes(event.type)) return;
    const taskId = nonempty(payload.taskId);
    if (!taskId) return;
    const row = this.agents.get(taskId) ?? { taskId, startedAt: event.createdAt };
    for (const key of ['label', 'title', 'modelLabel', 'model', 'effort', 'role', 'memberName', 'parentAgentId', 'workflowName', 'runtimeTeamRunId'])
      if (payload[key] !== undefined) row[key] = payload[key];
    if (payload.taskType) row.taskType = payload.taskType;
    if (payload.toolUseId) row.spawnToolCallId = payload.toolUseId;
    if (payload.lastToolName) row.lastToolName = payload.lastToolName;
    const usage = payload.typedUsage;
    if (usage) {
      for (const key of ['totalTokens', 'toolUses', 'turns', 'speedIndex']) if (Number.isInteger(usage[key])) row[key] = usage[key];
    }
    if (payload.board) row.board = payload.board;
    if (event.type === 'task.started') {
      row.status = 'running'; delete row.completedAt; delete row.result; delete row.error; delete row.awaiting;
    }
    if (event.type === 'task.progress') {
      if (payload.description && payload.description !== 'Board updated') row.activity = payload.description;
      if (payload.status) {
        row.status = STATUS_OF_PROGRESS[payload.status] ?? row.status ?? 'running';
        // A state report replaces the last one: its waits, and an earlier run's ending.
        if (Array.isArray(payload.awaiting) && payload.awaiting.length > 0) row.awaiting = payload.awaiting;
        else delete row.awaiting;
        delete row.result; delete row.completedAt;
      }
      if (payload.assignment) row.assignment = payload.assignment;
      if (payload.error) row.error = payload.error;
      if (payload.summary) row.summary = payload.summary;
    }
    if (event.type === 'task.completed') {
      delete row.awaiting;
      row.status = ['completed', 'failed', 'stopped'].includes(payload.status) ? payload.status : 'completed';
      row.completedAt = event.createdAt;
      const report = payload.summary ?? row.summary;
      if (row.status === 'failed') row.error = report ?? row.error; else if (report) row.result = report;
    }
    row.status ??= 'running';
    row.updatedAt = event.createdAt;
    this.agents.set(taskId, row);
    this.changed();
  }
  /** An agent is working, or belongs to a live (not yet shut down) team, or rests on awaited work. */
  hasAgentsUnderWay() {
    const liveTeamIds = new Set(
      [...this.agents.values()]
        .filter((row) => row.taskType === 'local_workflow' && (row.status === 'running' || row.status === 'idle'))
        .map((row) => row.taskId),
    );
    return [...this.agents.values()].some((row) => row.taskType !== 'local_workflow'
      && (row.status === 'running'
        || row.status === 'waiting'
        || (row.status === 'idle' && (row.awaiting?.length > 0 || liveTeamIds.has(row.parentAgentId)))));
  }
  setCache(value) { this.cache = value ?? null; }
  snapshot() {
    const rows = [...this.agents.values()];
    const teams = rows.filter((row) => row.taskType === 'local_workflow');
    const teamById = new Map(teams.map((team) => [team.taskId, team]));
    const isTeamLive = (team) => Boolean(team && team.status !== 'completed' && team.status !== 'failed' && team.status !== 'stopped');
    // For any live team, drop failed/stopped ghost rows (e.g., an earlier failed attempt saved before replacement).
    const hiddenGhostIds = new Set();
    for (const row of rows) {
      if (row.taskType === 'local_workflow') continue;
      const parentTeam = teamById.get(row.parentAgentId);
      if (isTeamLive(parentTeam) && (row.status === 'failed' || row.status === 'stopped')) {
        hiddenGhostIds.add(row.taskId);
      }
    }
    const visibleAgents = rows.filter((row) => row.taskType !== 'local_workflow' && !hiddenGhostIds.has(row.taskId));
    const agentOf = ({ taskType: _type, workflowName: _workflow, board: _board, summary: _summary, ...row }) =>
      ({ ...row, ...(teamById.has(row.parentAgentId) ? { teamRunId: row.parentAgentId } : {}) });
    return {
      speedIndex: this.speedIndex,
      agents: visibleAgents.map(agentOf),
      teams: teams.map((team) => ({
        teamRunId: team.taskId, name: team.workflowName ?? team.label ?? 'Team', status: team.status,
        ...(team.runtimeTeamRunId ? { runtimeTeamRunId: team.runtimeTeamRunId } : {}),
        ...(team.spawnToolCallId ? { spawnToolCallId: team.spawnToolCallId } : {}),
        members: visibleAgents.filter((row) => row.parentAgentId === team.taskId).map((row) => row.taskId),
        board: team.board ?? { tasks: [] }, startedAt: team.startedAt, updatedAt: team.updatedAt,
        ...(team.completedAt ? { completedAt: team.completedAt } : {}),
      })),
      cache: this.cache,
    };
  }
}

/** Records after which the cache facts move (a reply, a settle, a warmer refresh). */
export const cacheMoved = (event) => event?.type === 'agent_settled'
  || (event?.type === 'message_end' && event.message?.role === 'assistant')
  || (event?.type === 'entry_appended' && event.entry?.kind === 'cache_warm');
export { cacheFrom };

/** Read both switches on the same attachment, even when warming is unsupported (AGY). */
export async function readSessionCache(client, sessionId, companion = false) {
  const value = await client.command({ type: 'get_cache_warming' });
  const autoCompact = await client.command({ type: 'get_session_auto_compact' }).catch(() => undefined);
  return {
    ...value, sessionId,
    ...(companion && value?.companion === undefined ? { companion: true } : {}),
    ...(typeof autoCompact?.enabled === 'boolean' ? { autoCompact } : {}),
  };
}

/** GET /rubato/session-state?threadId=… (RubatoServiceRoute.ts hands authenticated requests here). */
export function createSessionStateService({ bridge, agySpeedDir = defaultAgySpeedStateDir() }) {
  return {
    hierarchy(threadId, { snapshot, ...options } = {}) {
      return buildAgentHierarchy({ ...options, threadId, bridge: threadId ? bridge() : null,
        snapshot: snapshot === undefined && threadId ? this.read(threadId) : snapshot });
    },
    read(threadId) {
      const live = bridge();
      const nativeOwns = live?.sessionState
        ? (typeof live.hasThreadState === 'function' ? live.hasThreadState(threadId) : true)
        : false;
      const nativeState = nativeOwns ? live.sessionState(threadId) : null;
      const hasNativeContent = Boolean(
        nativeState && (
          nativeState.speedIndex !== null
          || nativeState.cache !== null
          || (nativeState.agents?.length ?? 0) > 0
          || (nativeState.teams?.length ?? 0) > 0
        ),
      );
      const agyState = hasNativeContent ? null : readAgySessionState(agySpeedDir, threadId);
      const base = hasNativeContent ? nativeState : (agyState ?? nativeState);
      if (base && base.speedIndex !== null) return base;
      const agySpeed = readAgyThreadSpeed(agySpeedDir, threadId);
      if (agySpeed === null) return base;
      return base
        ? { ...base, speedIndex: agySpeed }
        : { speedIndex: agySpeed, agents: [], teams: [], cache: null };
    },
  };
}
export async function handleSessionStateRequest(service, request) {
  if (request.method !== 'GET') return Response.json({ error: { code: 'method', message: 'Use GET.' } }, { status: 405 });
  const threadId = new URL(request.url).searchParams.get('threadId');
  if (!threadId) return Response.json({ error: { code: 'invalid', message: 'threadId is required' } }, { status: 400 });
  const snapshot = service.read(threadId) ?? { speedIndex: null, agents: [], teams: [], cache: null };
  // Thread-detail cards poll the roster every four seconds; only the activity inspector needs
  // the relationship tree, whose builder refreshes workspace and child-transcript indexes.
  const rosterType = 'application/vnd.rubato.agent-roster+json';
  if (request.headers.get('accept') === rosterType) {
    const { speedIndex, agents, teams } = snapshot;
    return Response.json({ speedIndex, agents, teams }, { headers: { 'content-type': rosterType, vary: 'Accept' } });
  }
  const hierarchy = await service.hierarchy?.(threadId, { snapshot });
  return Response.json(hierarchy?.nodes.length > 1 ? { ...snapshot, hierarchy } : snapshot, { headers: { vary: 'Accept' } });
}
