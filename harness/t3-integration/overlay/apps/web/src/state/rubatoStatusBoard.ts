import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { Lifecycle } from "../components/rubatoLiveness";
import { postRubato } from "./rubatoHttp";

/**
 * The status board's data (현황판): every team and standalone subagent in the app's projects,
 * as Rubato's server reads them off disk (src/status-board/scan.mjs behind /rubato/status-board).
 * One poller serves every reader: the Agents panel's liveness and the sidebar's Working section
 * (rubatoWorkingAgents.ts). Each reader registers the project folders it shows; the poll asks for their union.
 */
export interface BoardStep {
  readonly at: number | null;
  readonly kind: "say" | "tool";
  readonly text: string;
}

/**
 * Where a card's conversation is: the Pi session whose app thread shows it, and in that thread
 * the agent to open (none for a lead, whose thread is its conversation). `history` is false when
 * the agent left nothing to read (evicted, cleaned up); `reason` "nested" marks a subagent a
 * member started, which lives in that member's session and no app thread.
 */
export interface BoardOpen {
  readonly hostSessionId: string | null;
  readonly agentId: string | null;
  readonly history: boolean;
  readonly reason?: "nested";
}

export interface BoardNode {
  /** A subagent's task id (st_…), or a lead's session id. */
  readonly id: string;
  readonly sessionId: string | null;
  /** A team member's name, a subagent's task, or "lead". */
  readonly name?: string | null;
  /** lead, owner, verifier, member, subagent. */
  readonly role?: string | null;
  readonly task: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly status: string | null;
  readonly lifecycle: Lifecycle;
  readonly turnOpen: boolean;
  /** The tool it is waiting on, while a call has no result yet. */
  readonly pendingTool: string | null;
  readonly lastActivityAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  /** The first line of what it last said. */
  readonly narration: string | null;
  readonly steps: ReadonlyArray<BoardStep>;
  /** Counted from its runner's event log; null when there is none (a lead). */
  readonly toolCalls: number | null;
  readonly messages: number | null;
  readonly parentSessionId: string | null;
  /** Where its conversation opens; null when the board cannot tell. */
  readonly open?: BoardOpen | null;
}

export interface BoardItem {
  readonly id: string;
  readonly subject: string;
  readonly status: "pending" | "claimed" | "in_progress" | "completed";
  readonly owner: string | null;
  readonly blockedBy: ReadonlyArray<string>;
  readonly updatedAt: number | null;
}

export interface BoardLogLine {
  readonly at: number;
  readonly who: string;
  readonly role: string | null;
  readonly text: string;
}

export interface BoardGroup {
  /** A taskforce, or the subagents one conversation started. */
  readonly kind: "team" | "agents";
  readonly id: string;
  readonly name: string | null;
  readonly status: string | null;
  readonly cwd: string;
  readonly startedAt: number | null;
  readonly lead: BoardNode;
  readonly members: ReadonlyArray<BoardNode>;
  /** The items shown: open ones first, then the newest completed, at most the server's limit. */
  readonly board: ReadonlyArray<BoardItem> | null;
  /** Counted over every item, shown or not. */
  readonly boardSummary?: { readonly total: number; readonly open: number; readonly updatedAt: number | null } | null;
  readonly log: ReadonlyArray<BoardLogLine>;
  /** Its environment when it differs from the board's; a lead is grouped only within one. */
  readonly environmentId?: string | null;
}

export interface StatusBoard {
  readonly version: string;
  readonly groups: ReadonlyArray<BoardGroup>;
  /** This page's clock minus the server's when it answered: the page counts in server time. */
  readonly clockOffset: number;
  /** The environment that answered. A lead is one conversation only within its environment. */
  readonly environmentId?: EnvironmentId | null;
}

interface Answer {
  readonly now: number;
  readonly version: string;
  readonly unchanged?: boolean;
  readonly groups?: ReadonlyArray<BoardGroup>;
}

const ROUTE = "/rubato/status-board";
/** While the page or an Agents panel is open. */
const WATCH_POLL_MS = 2_000;
/** Only the sidebar's badge. */
const BADGE_POLL_MS = 5_000;

interface Source {
  readonly folders: ReadonlyMap<EnvironmentId, readonly string[]>;
  readonly watching: boolean;
}

const sources = new Map<symbol, Source>();
const listeners = new Set<() => void>();
let boards: ReadonlyMap<EnvironmentId, StatusBoard> = new Map();
const askedKeys = new Map<EnvironmentId, string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
let refresh = false;

function schedule(delay: number) {
  if (timer !== null) clearTimeout(timer);
  const hidden = globalThis.document?.visibilityState === "hidden";
  timer = sources.size === 0 || hidden ? null : setTimeout(() => void poll(), delay);
}

function onVisibilityChange() {
  schedule(0);
}

async function poll() {
  timer = null;
  if (inFlight) { refresh = true; return; }
  const requested = new Map<EnvironmentId, Set<string>>();
  let watching = false;
  for (const source of sources.values()) {
    watching ||= source.watching;
    for (const [environmentId, folders] of source.folders) {
      const paths = requested.get(environmentId) ?? new Set();
      for (const folder of folders) paths.add(folder);
      requested.set(environmentId, paths);
    }
  }
  inFlight = true;
  await Promise.allSettled([...requested].map(async ([environmentId, paths]) => {
    const cwds = [...paths].sort();
    const key = JSON.stringify(cwds);
    const board = boards.get(environmentId);
    const answer = await postRubato<Answer>(environmentId, ROUTE, "read", {
      cwds, ...(board && askedKeys.get(environmentId) === key ? { version: board.version } : {}),
    }, "status board", AbortSignal.timeout(5_000));
    const clockOffset = Date.now() - answer.now;
    let next: StatusBoard;
    if (answer.unchanged && board && askedKeys.get(environmentId) === key) {
      if (Math.abs(board.clockOffset - clockOffset) <= 1_000) return;
      next = { ...board, clockOffset };
    } else if (Array.isArray(answer.groups)) {
      next = { version: answer.version, groups: answer.groups, clockOffset, environmentId };
      askedKeys.set(environmentId, key);
    } else return;
    boards = new Map(boards).set(environmentId, next);
    for (const listener of listeners) listener();
  }));
  inFlight = false;
  schedule(refresh ? 0 : watching ? WATCH_POLL_MS : BADGE_POLL_MS);
  refresh = false;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = () => boards;

/** Register a reader's folders without sharing paths, versions or session ids across machines. */
export function useStatusBoards(folders: ReadonlyMap<EnvironmentId, readonly string[]>, watching: boolean) {
  const key = JSON.stringify([...folders].filter(([, paths]) => paths.length));
  useEffect(() => {
    if (key === "[]") return;
    const id = Symbol("status-board-source");
    if (sources.size === 0) globalThis.document?.addEventListener("visibilitychange", onVisibilityChange);
    sources.set(id, { folders: new Map(JSON.parse(key)), watching });
    schedule(0);
    return () => {
      sources.delete(id);
      if (sources.size === 0) {
        globalThis.document?.removeEventListener("visibilitychange", onVisibilityChange);
        schedule(0);
      }
    };
  }, [key, watching]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useStatusBoard(environmentId: EnvironmentId | null, cwds: readonly string[], watching: boolean) {
  const answers = useStatusBoards(new Map(environmentId ? [[environmentId, cwds]] : []), watching);
  return environmentId ? answers.get(environmentId) ?? null : null;
}

/** The board's nodes by id, for a reader that looks agents up (the Agents panel). */
export function useBoardNodes(boardValue: StatusBoard | null): ReadonlyMap<string, BoardNode> {
  return useMemo(() => {
    const nodes = new Map<string, BoardNode>();
    for (const group of boardValue?.groups ?? []) for (const node of group.members) nodes.set(node.id, node);
    return nodes;
  }, [boardValue]);
}

// One clock for everything that counts "12s ago", so a page of rows ticks once.
const tickListeners = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
let tickNow = Date.now();
function subscribeTick(listener: () => void) {
  tickListeners.add(listener);
  if (tickTimer === null) {
    tickNow = Date.now();
    tickTimer = setInterval(() => {
      tickNow = Date.now();
      for (const each of tickListeners) each();
    }, 1_000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}
const readTick = () => tickNow;

/** Now, in the server's time, refreshed every second while something shows it. */
export function useBoardNow(boardValue: StatusBoard | null, stepMs = 1_000): number {
  // A reader that needs only coarse time re-renders once a step, not once a second: the page's
  // states move every few seconds, while only the "12s ago" texts tick every second.
  const read = () => Math.floor(tickNow / stepMs) * stepMs;
  const now = useSyncExternalStore(subscribeTick, read, read);
  return now - (boardValue?.clockOffset ?? 0);
}

/** How often a reader works the board's "12s ago" texts out again beside the ticking clock. */
export const BOARD_STATE_STEP_MS = 5_000;
