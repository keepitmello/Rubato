import type { EnvironmentId } from "@t3tools/contracts";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useState } from "react";

import { awaitPrepared, rubatoFetch } from "./rubatoHttp";
import { startRoomPoll } from "./roomPoll";
import type { RubatoCacheSnapshot } from "../rubato-cache/coldCacheGuard";

export interface SessionAgent {
  readonly taskId: string;
  readonly title?: string;
  readonly label?: string;
  readonly memberName?: string;
  readonly modelLabel?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly status: "running" | "waiting" | "idle" | "completed" | "failed" | "stopped";
  readonly awaiting?: readonly { readonly description: string }[];
  readonly activity?: string;
  readonly lastToolName?: string;
  readonly result?: string;
  readonly error?: string;
  readonly updatedAt: string;
}

export function agentInProgress(agent: SessionAgent) {
  return agent.status === "running" || agent.status === "waiting" ||
    (agent.status === "idle" && Boolean(agent.awaiting?.length));
}

export function agentReport(agent: SessionAgent): string | undefined {
  if (agent.status === "failed") return agent.error ?? agent.activity;
  if (agent.status === "completed" || agent.status === "stopped") return agent.result ?? agent.activity;
  return agent.awaiting?.[0]?.description ?? agent.activity ?? agent.lastToolName;
}

async function fetchSessionActivitySnapshot(
  environmentId: string,
  threadId: string,
  signal: AbortSignal,
): Promise<{ agents: SessionAgent[]; cache: RubatoCacheSnapshot | null }> {
  const prepared = await awaitPrepared(environmentId as EnvironmentId, 4_000, signal);
  if (!prepared) throw new Error("Mac unavailable");
  const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/session-state?threadId=${encodeURIComponent(threadId)}`;
  const response = await rubatoFetch(prepared, url, { method: "GET", signal });
  if (!response.ok) throw new Error("Session unavailable");
  const body = await response.json() as { agents?: SessionAgent[]; cache?: RubatoCacheSnapshot | null };
  if (!Array.isArray(body.agents)) throw new Error("Invalid session state");
  const cache = body.cache && typeof body.cache === "object" ? body.cache : null;
  return { agents: body.agents, cache };
}

export function useSessionActivity(environmentId: string | undefined, threadId: string | undefined) {
  const focused = useIsFocused();
  const key = JSON.stringify([environmentId, threadId]);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    agents?: readonly SessionAgent[];
    cache?: RubatoCacheSnapshot | null;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!focused || !environmentId || !threadId) return;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const result = await fetchSessionActivitySnapshot(environmentId, threadId, signal);
        if (!signal.aborted) setSnapshot({ key, agents: result.agents, cache: result.cache });
      } catch {
        if (!signal.aborted) setSnapshot((prior) => ({
          key,
          ...(prior?.key === key && prior.agents ? { agents: prior.agents } : {}),
          ...(prior?.key === key && prior.cache !== undefined ? { cache: prior.cache } : {}),
          failed: true,
        }));
      }
    });
  }, [focused, environmentId, threadId, key]);
  return snapshot?.key === key ? snapshot : null;
}
