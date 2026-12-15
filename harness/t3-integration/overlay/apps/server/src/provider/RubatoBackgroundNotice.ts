import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import type { PiThreadRequest } from "./Drivers/RubatoPiDriver.ts";

export {
  applyRubatoSessionPrompt,
  formatRubatoSessionPrompt,
  rememberRubatoSessionPrompt,
} from "./RubatoSessionPrompt.ts";

const STOPPED = new Set(["interrupted", "cancelled", "rolled_back"]);
type OriginRun = {
  readonly id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly providerInstanceId: string;
  readonly startedAt?: unknown;
};
type OriginThread = { readonly archivedAt: unknown; readonly deletedAt: unknown; readonly providerInstanceId: string;
  readonly backgroundStoppedThroughRunOrdinal?: number | undefined };

/** Called by the orchestrator under its thread lock, immediately before dispatching a report. */
export function backgroundOriginOpen(thread: OriginThread, runs: ReadonlyArray<OriginRun>, originRunId: string): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  const origin = runs.find(run => run.id === originRunId);
  if (!origin || origin.status === "failed" || origin.providerInstanceId !== thread.providerInstanceId) return false;
  if (origin.ordinal <= (thread.backgroundStoppedThroughRunOrdinal ?? 0)) return false;
  return !runs.some(run => {
    if (run.ordinal < origin.ordinal || !STOPPED.has(run.status)) return false;
    // Cancelling a never-started queued run (e.g. retracting an already-consumed wake or
    // coalescing queued background notices) is not a thread stop of the origin work.
    if (run.id !== origin.id && run.status === "cancelled" && run.startedAt === null) return false;
    return true;
  });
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

type NotificationOutcome = NonNullable<OrchestrationV2ConversationMessage["notification"]>["outcome"];
const OUTCOME_PRIORITY: Readonly<Record<NotificationOutcome, number>> = {
  failed: 3,
  updated: 2,
  completed: 1,
  cancelled: 0,
  unknown: 0,
};

/**
 * Only coalesce Rubato-generated AGY background notices (`agy-*`), never T3 buffered provider
 * continuations or other providers' `background_task` notifications that carry distinct delivery semantics.
 */
function isRubatoBackgroundNoticeMessage(
  message: OrchestrationV2ConversationMessage | undefined,
): message is OrchestrationV2ConversationMessage {
  return (
    message?.notification?.source.kind === "background_task" &&
    message.createdBy === "agent" &&
    message.creationSource === "server" &&
    message.id.startsWith("agy-")
  );
}

/**
 * Merge consecutive queued `background_task` wakes starting at `firstRun` into a single
 * turn message so multiple background completions that finished while the thread was busy
 * wake the session once instead of opening one turn per completion.
 */
export function coalesceQueuedBackgroundNotices(
  projection: {
    readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  },
  firstRun: OrchestrationV2Run,
  orderedQueuedRuns: ReadonlyArray<OrchestrationV2Run>,
): {
  readonly primaryRun: OrchestrationV2Run;
  readonly absorbedRuns: ReadonlyArray<OrchestrationV2Run>;
  readonly updatedMessage: OrchestrationV2ConversationMessage;
} | undefined {
  const messageById = new Map(projection.messages.map((message) => [message.id, message]));
  const firstMessage = messageById.get(firstRun.userMessageId);
  if (!isRubatoBackgroundNoticeMessage(firstMessage)) return undefined;

  const startIndex = orderedQueuedRuns.findIndex((run) => run.id === firstRun.id);
  if (startIndex === -1) return undefined;

  const group: Array<{ readonly run: OrchestrationV2Run; readonly message: OrchestrationV2ConversationMessage }> = [
    { run: firstRun, message: firstMessage },
  ];
  for (let index = startIndex + 1; index < orderedQueuedRuns.length; index += 1) {
    const candidate = orderedQueuedRuns[index];
    if (candidate === undefined || candidate.status !== "queued" || candidate.queueHeld === true) break;
    if (
      candidate.providerInstanceId !== firstRun.providerInstanceId ||
      candidate.modelSelection.model !== firstRun.modelSelection.model
    ) {
      break;
    }
    const candidateMessage = messageById.get(candidate.userMessageId);
    if (!isRubatoBackgroundNoticeMessage(candidateMessage)) break;
    group.push({ run: candidate, message: candidateMessage });
  }
  if (group.length < 2) return undefined;

  const mergedText = group.map(({ message }) => message.text.trim()).filter(Boolean).join("\n\n");
  let outcome = firstMessage.notification!.outcome;
  for (const { message } of group.slice(1)) {
    const candidateOutcome = message.notification!.outcome;
    if ((OUTCOME_PRIORITY[candidateOutcome] ?? 0) > (OUTCOME_PRIORITY[outcome] ?? 0)) {
      outcome = candidateOutcome;
    }
  }
  return {
    primaryRun: firstRun,
    absorbedRuns: group.slice(1).map(({ run }) => run),
    updatedMessage: {
      ...firstMessage,
      text: mergedText,
      notification: {
        ...firstMessage.notification!,
        outcome,
        summary: `${group.length} background updates`,
      },
    },
  };
}
