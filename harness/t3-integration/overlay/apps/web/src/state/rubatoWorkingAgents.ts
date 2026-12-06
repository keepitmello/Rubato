/**
 * The agents each thread runs right now, for the sidebar's Working section (status-board-edits.mjs):
 * a thread whose own turn has ended still sits there while a team member or subagent it started is
 * at work, and each such agent shows as a line under the thread's card.
 *
 * The board (rubatoStatusBoard.ts) knows each agent by the Pi session of the conversation that
 * started it (`open.hostSessionId`); /rubato/board-threads says which app thread shows that
 * session. An agent at work is one whose turn is open (rubatoLiveness.ts). A subagent a member
 * started lives in that member's session, which no thread shows, so it has no line of its own;
 * its member is at work meanwhile and has one.
 *
 * Settings > General > Sidebar turns it off (client setting rubatoWorkingAgents, on by default);
 * off, nothing polls and the section is T3's own.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { useBoardFolders } from "../components/rubatoBoardFolders";
import { livenessOf } from "../components/rubatoLiveness";
import { rubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";
import { type StatusBoard, useStatusBoard } from "./rubatoStatusBoard";

export interface WorkingAgent {
  /** The agent's task id, which its thread's Agents panel opens. */
  readonly id: string;
  /** The Pi session of the conversation that started it. */
  readonly hostSessionId: string;
  /** Its name in its team; null for a plain subagent. */
  readonly name: string | null;
  readonly model: string | null;
  /** What it last said, the tool it waits on, or the task it was given. */
  readonly doing: string | null;
}

const EMPTY: readonly WorkingAgent[] = [];

/** Each host session's agents at work, in the board's order. Pure. */
export function workingAgentsBySession(board: StatusBoard | null): ReadonlyMap<string, readonly WorkingAgent[]> {
  const bySession = new Map<string, WorkingAgent[]>();
  for (const group of board?.groups ?? []) {
    for (const node of group.members) {
      const host = node.open?.hostSessionId;
      const id = node.open?.agentId;
      if (!host || !id || livenessOf(node) !== "working") continue;
      const agent: WorkingAgent = {
        id,
        hostSessionId: host,
        name: group.kind === "team" ? (node.name ?? null) : null,
        model: node.model,
        doing: node.narration ?? node.pendingTool ?? node.task,
      };
      const list = bySession.get(host);
      if (list) list.push(agent);
      else bySession.set(host, [agent]);
    }
  }
  return bySession;
}

// Which app thread shows each host session, asked once per new session in each environment and
// kept by environment and session: the same session id in another environment is another
// conversation. Replaced, never changed in place, so a reader that memoized it asks again.
const THREADS_ROUTE = "/rubato/board-threads";
let threadsBySession: ReadonlyMap<string, { readonly thread: string | null; readonly at: number }> = new Map();
const sessionKey = (environmentId: EnvironmentId, sessionId: string) => `${environmentId}\u0000${sessionId}`;
/** A session no thread showed is asked again after this: the inventory may import it since. */
const NO_THREAD_RETRY_MS = 30_000;
const threadListeners = new Set<() => void>();
const asking = new Set<string>();

async function askThreads(environmentId: EnvironmentId, sessionIds: ReadonlyArray<string>) {
  const now = Date.now();
  const missing = sessionIds.filter((id) => {
    const key = sessionKey(environmentId, id);
    const held = threadsBySession.get(key);
    return !asking.has(key) && (held === undefined || (held.thread === null && now - held.at > NO_THREAD_RETRY_MS));
  });
  if (missing.length === 0) return;
  for (const id of missing) asking.add(sessionKey(environmentId, id));
  try {
    const prepared = readPreparedConnection(environmentId);
    const access = prepared ? await rubatoHttpAccess(prepared) : null;
    if (!access) return;
    const response = await fetch(`${access.baseUrl}${THREADS_ROUTE}`, {
      method: "POST",
      credentials: access.credentials,
      headers: { ...access.headers, "content-type": "application/json" },
      body: JSON.stringify({ sessionIds: missing }),
    });
    if (!response.ok) return;
    const answer = (await response.json().catch(() => null)) as { threads?: Record<string, string | null> } | null;
    const next = new Map(threadsBySession);
    for (const id of missing) next.set(sessionKey(environmentId, id), { thread: answer?.threads?.[id] ?? null, at: Date.now() });
    threadsBySession = next;
    for (const listener of threadListeners) listener();
  } catch {
    // Asked again with the next board answer.
  } finally {
    for (const id of missing) asking.delete(sessionKey(environmentId, id));
  }
}

/** Tests: which thread shows each session, as /rubato/board-threads would answer. */
export function __setSessionThreadsForTests(environmentId: EnvironmentId, threads: Record<string, string | null>) {
  threadsBySession = new Map(
    Object.entries(threads).map(([sessionId, thread]) => [sessionKey(environmentId, sessionId), { thread, at: Date.now() }]),
  );
  for (const listener of threadListeners) listener();
}

function subscribeThreads(listener: () => void) {
  threadListeners.add(listener);
  return () => threadListeners.delete(listener);
}
const readThreads = () => threadsBySession;

/** Agents at work by the thread key (scopedThreadKey) of the thread that shows their host session. Pure. */
export function workingAgentsByThread(
  environmentId: EnvironmentId | null,
  bySession: ReadonlyMap<string, readonly WorkingAgent[]>,
  threadOf: (sessionId: string) => string | null | undefined,
): ReadonlyMap<string, readonly WorkingAgent[]> {
  const byThread = new Map<string, readonly WorkingAgent[]>();
  if (environmentId === null) return byThread;
  for (const [sessionId, agents] of bySession) {
    const thread = threadOf(sessionId);
    if (!thread) continue;
    const key = scopedThreadKey(scopeThreadRef(environmentId, thread as ThreadId));
    byThread.set(key, [...(byThread.get(key) ?? EMPTY), ...agents]);
  }
  return byThread;
}

/** Whether the sidebar shows the agents each Working thread runs (Settings > General > Sidebar). */
export function useWorkingAgentsEnabled(): boolean {
  return useClientSettings((settings) => settings.rubatoWorkingAgents);
}

const NO_FOLDERS: string[] = [];

/**
 * The agents at work by thread key, while the setting is on; an empty map when it is off. Every
 * caller shares one board poll and one thread lookup.
 */
export function useWorkingAgents(): ReadonlyMap<string, readonly WorkingAgent[]> {
  const enabled = useWorkingAgentsEnabled();
  const { environmentId, folders } = useBoardFolders();
  const board = useStatusBoard(enabled ? environmentId : null, enabled ? folders : NO_FOLDERS, false);
  const threads = useSyncExternalStore(subscribeThreads, readThreads, readThreads);
  const bySession = useMemo(() => (enabled ? workingAgentsBySession(board) : new Map()), [enabled, board]);
  const sessions = [...bySession.keys()].toSorted().join("\n");
  useEffect(() => {
    if (environmentId === null || sessions === "") return;
    void askThreads(environmentId, sessions.split("\n"));
  }, [environmentId, sessions, board]);
  return useMemo(
    () =>
      workingAgentsByThread(environmentId, bySession, (sessionId) =>
        environmentId === null ? null : threads.get(sessionKey(environmentId, sessionId))?.thread,
      ),
    [environmentId, bySession, threads],
  );
}

/** The keys of the threads with an agent at work, for the sidebar's partition. */
export function useWorkingAgentThreadKeys(): ReadonlySet<string> {
  const byThread = useWorkingAgents();
  const keys = [...byThread.keys()].toSorted().join("\n");
  return useMemo(() => new Set(keys ? keys.split("\n") : []), [keys]);
}
