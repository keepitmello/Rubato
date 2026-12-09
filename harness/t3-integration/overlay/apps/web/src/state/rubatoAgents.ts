import type { EnvironmentId } from "@t3tools/contracts";
import type { AgentTranscript } from "@t3tools/shared/rubatoAgentTranscript";

import { postRubato } from "./rubatoHttp";

/** The route Rubato adds to the T3 server for the Agents panel (src/agents/service.mjs). */
const AGENTS_ROUTE = "/rubato/agents";

export type { AgentTranscript, AgentTranscriptItem } from "@t3tools/shared/rubatoAgentTranscript";
export { withWriting } from "@t3tools/shared/rubatoAgentTranscript";

export interface AgentTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  /** The directory the thread's session runs in; its children's files live under it. */
  readonly cwd: string;
  readonly taskId: string;
}

/** `live` also asks for the message a working agent is writing now. */
export function readAgentTranscript(
  target: AgentTarget,
  version?: string,
  live = false,
): Promise<AgentTranscript> {
  const { environmentId, ...body } = target;
  return postRubato<AgentTranscript>(
    environmentId,
    AGENTS_ROUTE,
    "transcript",
    { ...body, ...(version ? { version } : {}), ...(live ? { live } : {}) },
    "agent sessions",
  );
}

export function stopAgent({
  environmentId,
  threadId,
  taskId,
}: AgentTarget): Promise<{ outcome: string }> {
  return postRubato(environmentId, AGENTS_ROUTE, "stop", { threadId, taskId }, "agent sessions");
}

export function messageAgent(
  { environmentId, threadId, taskId }: AgentTarget,
  message: string,
): Promise<{ outcome: string }> {
  return postRubato(
    environmentId,
    AGENTS_ROUTE,
    "send",
    { threadId, taskId, message },
    "agent sessions",
  );
}
