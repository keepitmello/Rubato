import type { EnvironmentId } from "@t3tools/contracts";
import { hierarchyChildren, type AgentHierarchy, type AgentTranscript } from "@t3tools/shared/rubatoAgentTranscript";
import { useIsFocused } from "@react-navigation/native";
import { useAppActive } from "../../lib/appState";
import { useEffect, useState } from "react";

import { awaitPrepared, postRubato, rubatoFetch } from "./rubatoHttp";
import { startRoomPoll } from "./roomPoll";
import type { RubatoCacheSnapshot } from "../rubato-cache/coldCacheGuard";

type AgentActivity = Pick<AgentTranscript, "contextUsage" | "hierarchy">;

/** A version match skips the conversation items, not changes to the agent's work. */
export function agentActivity(previous: AgentActivity = {}, next: AgentActivity = {}) {
  return {
    contextUsage: next.contextUsage === undefined ? previous.contextUsage ?? null : next.contextUsage,
    hierarchy: next.hierarchy === undefined ? previous.hierarchy ?? null : next.hierarchy,
  };
}

export function readAgentTranscript(
  target: { environmentId: string; threadId: string; taskId: string; cwd?: string },
  version: string | undefined,
  signal: AbortSignal,
) {
  return postRubato<AgentTranscript>(target.environmentId as EnvironmentId, "/rubato/agents", "transcript", {
    threadId: target.threadId, taskId: target.taskId, live: true,
    ...(target.cwd ? { cwd: target.cwd } : {}), ...(version ? { version } : {}),
  }, { signal, timeoutMs: 8_000 });
}

export interface SessionAgent {
  readonly taskId: string;
  readonly title?: string;
  readonly label?: string;
  readonly memberName?: string;
  readonly modelLabel?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly status?: string;
  readonly awaiting?: readonly { readonly description: string }[];
  readonly activity?: string;
  readonly lastToolName?: string;
  readonly result?: string;
  readonly error?: string;
  readonly updatedAt?: string;
}

export function agentInProgress(agent: SessionAgent) {
  return agent.status === "running" || agent.status === "pending" || agent.status === "waiting" ||
    (agent.status === "idle" && Boolean(agent.awaiting?.length));
}

export function agentReport(agent: SessionAgent): string | undefined {
  if (agent.status === "failed") return agent.error ?? agent.activity;
  if (agent.status === "completed" || agent.status === "stopped") return agent.result ?? agent.activity;
  return agent.awaiting?.[0]?.description ?? agent.activity ?? agent.lastToolName;
}

interface SessionActivitySnapshot {
  readonly agents: readonly SessionAgent[];
  readonly cache: RubatoCacheSnapshot | null;
  readonly hierarchy?: AgentHierarchy | null;
}

async function fetchSessionActivitySnapshot(
  environmentId: string,
  threadId: string,
  cwd: string | null | undefined,
  signal: AbortSignal,
): Promise<SessionActivitySnapshot> {
  const prepared = await awaitPrepared(environmentId as EnvironmentId, 4_000, signal);
  if (!prepared) throw new Error("Mac unavailable");
  const query = new URLSearchParams({ threadId });
  if (cwd) query.set("cwd", cwd);
  const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/session-state?${query}`;
  const response = await rubatoFetch(prepared, url, { method: "GET", signal });
  if (!response.ok) throw new Error("Session unavailable");
  const body = await response.json() as Partial<SessionActivitySnapshot>;
  if (!Array.isArray(body.agents)) throw new Error("Invalid session state");
  const cache = body.cache && typeof body.cache === "object" ? body.cache : null;
  const hierarchy = body.hierarchy ?? null;
  if (!hierarchy) return { agents: body.agents, cache, hierarchy };
  // The tree can restore a child from disk before the live roster has its report.
  const reports = new Map(body.agents.map((agent) => [agent.taskId, agent]));
  const agents = hierarchyChildren(hierarchy, hierarchy.currentId).flatMap((node) => {
    if (node.kind !== "agent" || !node.taskId) return [];
    return [{ taskId: node.taskId, label: node.label, model: node.model, effort: node.effort,
      status: node.status, ...reports.get(node.taskId) }];
  });
  return { agents, cache, hierarchy };
}

export function useSessionActivity(environmentId: string | undefined, threadId: string | undefined, cwd?: string | null) {
  const focused = useIsFocused();
  const active = useAppActive();
  const key = JSON.stringify([environmentId, threadId, cwd]);
  const [snapshot, setSnapshot] = useState<Partial<SessionActivitySnapshot> & {
    key: string;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!focused || !active || !environmentId || !threadId) return;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const result = await fetchSessionActivitySnapshot(environmentId, threadId, cwd, signal);
        if (!signal.aborted) setSnapshot({ key, ...result });
      } catch {
        if (!signal.aborted) setSnapshot((prior) => ({
          key,
          ...(prior?.key === key ? prior : {}),
          failed: true,
        }));
      }
    });
  }, [focused, active, environmentId, threadId, cwd, key]);
  return snapshot?.key === key ? snapshot : null;
}
