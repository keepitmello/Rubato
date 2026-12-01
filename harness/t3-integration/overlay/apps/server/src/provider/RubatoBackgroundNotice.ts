import { CommandId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import type { PiThreadRequest } from "./Drivers/RubatoPiDriver.ts";

export {
  applyRubatoSessionPrompt,
  formatRubatoSessionPrompt,
  rememberRubatoSessionPrompt,
} from "./RubatoSessionPrompt.ts";

const STOPPED = new Set(["interrupted", "cancelled", "rolled_back"]);
type OriginRun = { readonly id: string; readonly ordinal: number; readonly status: string; readonly providerInstanceId: string };
type OriginThread = { readonly archivedAt: unknown; readonly deletedAt: unknown; readonly providerInstanceId: string;
  readonly backgroundStoppedThroughRunOrdinal?: number | undefined };

/** Called by the orchestrator under its thread lock, immediately before dispatching a report. */
export function backgroundOriginOpen(thread: OriginThread, runs: ReadonlyArray<OriginRun>, originRunId: string): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  const origin = runs.find(run => run.id === originRunId);
  if (!origin || origin.status === "failed" || origin.providerInstanceId !== thread.providerInstanceId) return false;
  if (origin.ordinal <= (thread.backgroundStoppedThroughRunOrdinal ?? 0)) return false;
  return !runs.some(run => run.ordinal >= origin.ordinal && STOPPED.has(run.status));
}

/** Stable command/message ids use the app's durable receipt, including after a host restart. */
export function backgroundNoticeCommand(request: Extract<PiThreadRequest, { action: "notify" }>) {
  const outcome = request.outcome === "completed" ? "completed"
    : request.outcome === "stopped" ? "cancelled"
    : request.outcome === "needs-attention" ? "updated" : "failed";
  return {
    type: "message.dispatch" as const,
    commandId: CommandId.make(request.id),
    messageId: MessageId.make(request.id),
    threadId: ThreadId.make(request.threadId),
    backgroundOriginRunId: RunId.make(request.runId),
    text: request.text,
    notification: { source: { kind: "background_task" as const }, outcome,
      summary: request.summary ?? `Background conversation ${request.outcome}` },
    attachments: [],
    dispatchMode: { type: "queue_after_active" as const },
    createdBy: "agent" as const,
    creationSource: "server" as const,
  } as const;
}
