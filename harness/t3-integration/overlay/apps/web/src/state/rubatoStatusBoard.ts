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
const HIDDEN_POLL_MS = 15_000;

interface Source {
  readonly environmentId: EnvironmentId | null;
  readonly cwds: ReadonlyArray<string>;
  readonly watching: boolean;
}

const sources = new Map<symbol, Source>();
const listeners = new Set<() => void>();
let board: StatusBoard | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
let askedKey = "";

function notify() {
  for (const listener of listeners) listener();
}

function wanted(): { environmentId: EnvironmentId | null; cwds: string[]; watching: boolean } {
  let environmentId: EnvironmentId | null = null;
  const cwds = new Set<string>();
  let watching = false;
  for (const source of sources.values()) {
    environmentId ??= source.environmentId;
    for (const cwd of source.cwds) cwds.add(cwd);
    watching ||= source.watching;
  }
  return { environmentId, cwds: [...cwds].toSorted(), watching };
}

function schedule(delay: number) {
  if (timer !== null) clearTimeout(timer);
  timer = sources.size === 0 ? null : setTimeout(() => void poll(), delay);
}

async function poll() {
  timer = null;
  if (inFlight) return;
  const { environmentId, cwds, watching } = wanted();
  if (sources.size === 0) return;
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  const next = hidden ? HIDDEN_POLL_MS : watching ? WATCH_POLL_MS : BADGE_POLL_MS;
  if (environmentId === null || cwds.length === 0) {
    schedule(next);
    return;
  }
  // The answer held is one environment's: another environment asks afresh, never "unchanged".
  const key = `${environmentId}\n${cwds.join("\n")}`;
  inFlight = true;
  try {
    const answer = await postRubato<Answer>(
      environmentId,
      ROUTE,
      "read",
      { cwds, ...(board && askedKey === key ? { version: board.version } : {}) },
      "status board",
    );
    const clockOffset = Date.now() - answer.now;
    if (answer.unchanged && board && askedKey === key) {
      if (Math.abs(board.clockOffset - clockOffset) > 1_000) board = { ...board, clockOffset };
    } else if (Array.isArray(answer.groups)) {
      board = { version: answer.version, groups: answer.groups, clockOffset, environmentId };
      askedKey = key;
    }
    notify();
  } catch {
    // The badge and page keep the last answer; the next poll tries again.
  } finally {
    inFlight = false;
    schedule(next);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = () => board;

/**
 * Registers the folders this reader shows and returns the latest board (null until the first
 * answer). `watching` asks for the faster poll.
 */
export function useStatusBoard(
  environmentId: EnvironmentId | null,
  cwds: ReadonlyArray<string>,
  watching: boolean,
): StatusBoard | null {
  const key = cwds.join("\n");
  useEffect(() => {
    // Nothing to read: a reader that is off asks for nothing and keeps no poll going.
    if (environmentId === null || key === "") return;
    const id = Symbol("status-board-source");
    sources.set(id, { environmentId, cwds: key ? key.split("\n") : [], watching });
    // A new folder or a faster reader is asked about now, not at the next tick.
    schedule(0);
    return () => {
      sources.delete(id);
      if (sources.size === 0) schedule(0);
    };
  }, [environmentId, key, watching]);
  return useSyncExternalStore(subscribe, read, read);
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
