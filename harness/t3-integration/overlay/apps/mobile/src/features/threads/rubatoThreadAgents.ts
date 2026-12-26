// Rubato: polls GET /rubato/session-state?threadId=... for the open mobile thread and shares the
// live snapshot between ThreadDetailScreen's floating Agents pill and ThreadAgentsSheet.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { useAppActive } from "../../lib/appState";
import { phoneLocale } from "../companions/copy";
import { awaitPrepared, rubatoFetch } from "../companions/rubatoHttp";
import { startRoomPoll } from "../companions/roomPoll";
import {
  resolveRubatoAgentsPillSegment,
  type MobileAgentsPillSegment,
  type RubatoMobileSessionState,
} from "./rubatoThreadAgentsModel";

export {
  deriveRubatoMobileThreadAgents,
  resolveRubatoAgentsPillSegment,
  type MobileAgentsPillSegment,
  type RubatoMobileLiveAgent,
  type RubatoMobileLiveTeam,
  type RubatoMobileSessionState,
  type RubatoMobileThreadAgents,
} from "./rubatoThreadAgentsModel";

const POLL_MS = 4_000;

interface ThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const cache = new Map<string, RubatoMobileSessionState>();
// The detail screen and its Agents sheet can be mounted together.
const polls = new Map<string, { owners: number; stop: () => void }>();
const listeners = new Map<string, Set<() => void>>();

const keyOf = (target: ThreadTarget) => `${target.environmentId}\u0000${target.threadId}`;

function subscribe(key: string, listener: () => void): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      listeners.delete(key);
      cache.delete(key);
    }
  };
}

function publish(key: string, next: RubatoMobileSessionState) {
  const prev = cache.get(key);
  if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
  cache.set(key, next);
  const set = listeners.get(key);
  if (set) for (const listener of set) listener();
}

/** Card rows observe the thread screen's poll; they never start one per member. */
export function usePublishedThreadAgents(target: ThreadTarget | null): RubatoMobileSessionState | null {
  const key = target ? keyOf(target) : null;
  const watch = useCallback((listener: () => void) => key ? subscribe(key, listener) : () => {}, [key]);
  return useSyncExternalStore(
    watch,
    () => (key ? (cache.get(key) ?? null) : null),
    () => null,
  );
}

export function useRubatoThreadSessionState(target: ThreadTarget | null): RubatoMobileSessionState | null {
  const focused = useIsFocused();
  const appActive = useAppActive();
  const key = target ? keyOf(target) : null;
  const environmentId = target?.environmentId ?? null;
  const threadId = target?.threadId ?? null;
  const state = usePublishedThreadAgents(target);

  useEffect(() => {
    if (!focused || !appActive || !key || !environmentId || !threadId) return;
    const current = polls.get(key);
    if (current) {
      current.owners += 1;
    } else {
      const stop = startRoomPoll(POLL_MS, async (signal) => {
        const prepared = await awaitPrepared(environmentId, 0, signal);
        if (!prepared) return;
        const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/session-state?threadId=${encodeURIComponent(threadId)}`;
        const response = await rubatoFetch(prepared, url, {
          method: "GET",
          headers: { Accept: "application/vnd.rubato.agent-roster+json" },
          signal,
        });
        if (!response.ok) return;
        const body = (await response.json().catch(() => null)) as RubatoMobileSessionState | null;
        if (signal.aborted || !body || typeof body !== "object") return;
        publish(key, body);
      });
      polls.set(key, { owners: 1, stop });
    }
    return () => {
      const poll = polls.get(key)!;
      if (--poll.owners === 0) {
        polls.delete(key);
        poll.stop();
      }
    };
  }, [focused, appActive, environmentId, key, threadId]);

  return state;
}

export function useRubatoAgentsPillSegment(
  target: ThreadTarget | null,
  fallback: MobileAgentsPillSegment | null,
): MobileAgentsPillSegment | null {
  const state = useRubatoThreadSessionState(target);
  const isKorean = phoneLocale().startsWith("ko");
  return resolveRubatoAgentsPillSegment(state, fallback, isKorean);
}
