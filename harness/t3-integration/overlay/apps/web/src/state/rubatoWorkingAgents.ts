/**
 * The agents each thread runs right now, for the sidebar's Working section (status-board-edits.mjs):
 * a thread whose own turn has ended still sits there while a team member or subagent it started is
 * at work, and each such agent shows as a line under the thread's card.
 *
 * The board (rubatoStatusBoard.ts) knows each agent by the Pi session of the conversation that
 * started it (`open.hostSessionId`); /rubato/board-threads says which app thread shows that
 * session. An agent at work is one whose turn is open (rubatoLiveness.ts). Member conversations have no
 * thread of their own. Their subagents travel on the member row in the lead's thread.
 *
 * Settings > General > Sidebar turns it off (client setting rubatoWorkingAgents, on by default);
 * off, nothing polls and the section is T3's own.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { type WorkingAgent, workingAgentsBySession as sharedWorkingAgentsBySession } from "@t3tools/shared/rubatoWorkingAgents";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { useBoardFolders } from "../components/rubatoBoardFolders";
import { rubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";
import { type StatusBoard, useStatusBoard, useStatusBoards } from "./rubatoStatusBoard";

export type { WorkingAgent } from "@t3tools/shared/rubatoWorkingAgents";

const EMPTY: readonly WorkingAgent[] = [];

/** Each host session's agents at work, in the board's order (the phone reads the same). Pure. */
export function workingAgentsBySession(board: StatusBoard | null): ReadonlyMap<string, readonly WorkingAgent[]> {
  return sharedWorkingAgentsBySession(board);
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
  const { environmentId, folders, peers } = useBoardFolders();
  const board = useStatusBoard(enabled ? environmentId : null, enabled ? folders : NO_FOLDERS, false);
  const answers = useStatusBoards(enabled ? peers : new Map(), false);
  const threads = useSyncExternalStore(subscribeThreads, readThreads, readThreads);
  const sessions = useMemo(() => {
    const byEnvironment = new Map<EnvironmentId, ReturnType<typeof workingAgentsBySession>>();
    if (enabled) {
      if (environmentId) byEnvironment.set(environmentId, workingAgentsBySession(board));
      for (const id of peers.keys()) byEnvironment.set(id, workingAgentsBySession(answers.get(id) ?? null));
    }
    return byEnvironment;
  }, [enabled, environmentId, board, peers, answers]);
  useEffect(() => {
    for (const [id, agents] of sessions) void askThreads(id, [...agents.keys()]);
  }, [sessions]);
  return useMemo(() => {
    const result = new Map<string, readonly WorkingAgent[]>();
    for (const [id, agents] of sessions) {
      const scoped = workingAgentsByThread(id, agents, (session) => threads.get(sessionKey(id, session))?.thread);
      for (const [key, rows] of scoped) result.set(key, rows);
    }
    return result;
  }, [sessions, threads]);
}

/** The keys of the threads with an agent at work, for the sidebar's partition. */
export function useWorkingAgentThreadKeys(): ReadonlySet<string> {
  const byThread = useWorkingAgents();
  const keys = [...byThread.keys()].toSorted().join("\n");
  return useMemo(() => new Set(keys ? keys.split("\n") : []), [keys]);
}
