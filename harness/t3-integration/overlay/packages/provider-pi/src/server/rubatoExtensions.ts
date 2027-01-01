import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  PlanId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanStep,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";

export interface ApplyPatchFileChangeEntry {
  readonly operation: "add" | "update" | "delete";
  readonly path: string;
  readonly oldPath?: string;
}

export interface ParsedApplyPatchFileChange {
  readonly fileName: string;
  readonly changes: ReadonlyArray<ApplyPatchFileChangeEntry>;
  readonly diffStr: string;
}

export interface RubatoSubagentTranscriptItem {
  readonly kind: "user" | "assistant" | "tool";
  readonly id: string;
  readonly text?: string;
  readonly toolName?: string;
  readonly input?: unknown;
  readonly output?: string;
  readonly isError?: boolean;
  readonly timestamp?: string;
}

export interface RubatoSubagentUpdate {
  readonly taskId: string;
  readonly spawnToolCallId?: string;
  readonly title: string;
  readonly prompt: string;
  readonly role?: string;
  readonly memberName?: string;
  readonly parentAgentId?: string;
  readonly workflowName?: string;
  readonly model: string | null;
  readonly effort?: string;
  readonly status: OrchestrationV2Subagent["status"];
  readonly progress?: string;
  readonly result: string | null;
  readonly error?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly transcript?: ReadonlyArray<RubatoSubagentTranscriptItem>;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asNonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

function quoteDiffPath(prefix: "a/" | "b/", filePath: string): string {
  const clean = filePath.replace(/^\/+/, "");
  const full = `${prefix}${clean}`;
  return /[\s"\\]/.test(full) ? JSON.stringify(full) : full;
}

function buildUpdateHunks(lines: ReadonlyArray<string>): string {
  const hunks: Array<{ header: string; body: Array<string> }> = [];
  let current: { header: string; body: Array<string> } | null = null;
  for (const line of lines) {
    if (line === "*** End of File") continue;
    if (line.startsWith("@@")) {
      const contextLabel = line.slice(2).trim();
      current = { header: contextLabel, body: [] };
      hunks.push(current);
      continue;
    }
    if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
      if (current === null) {
        current = { header: "", body: [] };
        hunks.push(current);
      }
      current.body.push(line);
    }
  }
  if (hunks.length === 0) return "";
  let oldCursor = 1;
  let newCursor = 1;
  return hunks
    .map((hunk) => {
      let oldCount = 0;
      let newCount = 0;
      for (const line of hunk.body) {
        if (line.startsWith("-")) oldCount += 1;
        else if (line.startsWith("+")) newCount += 1;
        else {
          oldCount += 1;
          newCount += 1;
        }
      }
      const suffix = hunk.header.length > 0 ? ` ${hunk.header}` : "";
      const header = `@@ -${oldCursor},${oldCount} +${newCursor},${newCount} @@${suffix}`;
      oldCursor += Math.max(oldCount, 1);
      newCursor += Math.max(newCount, 1);
      return [header, ...hunk.body].join("\n");
    })
    .join("\n");
}

/**
 * Converts a Codex-format `apply_patch` argument into T3's `file_change` shape
 * with a standard unified diff so both desktop and mobile render +/- hunks cleanly.
 */
export function parseApplyPatchToFileChange(
  args: unknown,
  isError: boolean,
  outputText: string,
): ParsedApplyPatchFileChange | null {
  const rawInput =
    typeof args === "string"
      ? args
      : typeof asRecord(args)?.["input"] === "string"
        ? (asRecord(args)!["input"] as string)
        : undefined;
  if (!rawInput || rawInput.trim().length === 0) return null;

  const lines = rawInput.replace(/\r\n/g, "\n").split("\n");
  interface Section {
    operation: "add" | "update" | "delete";
    path: string;
    oldPath?: string;
    lines: Array<string>;
  }
  const sections: Array<Section> = [];
  let current: Section | null = null;

  for (const line of lines) {
    if (line === "*** Begin Patch" || line === "*** End Patch") continue;
    if (line.startsWith("*** Add File: ")) {
      const filePath = line.slice("*** Add File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "add", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      const filePath = line.slice("*** Delete File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "delete", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Update File: ")) {
      const filePath = line.slice("*** Update File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "update", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Move to: ") && current !== null && current.operation === "update") {
      const newPath = line.slice("*** Move to: ".length).trim();
      if (newPath.length > 0 && newPath !== current.path) {
        current.oldPath = current.path;
        current.path = newPath;
      }
      continue;
    }
    if (current !== null) {
      current.lines.push(line);
    }
  }

  if (sections.length === 0) return null;

  const changes: Array<ApplyPatchFileChangeEntry> = sections.map((section) => ({
    operation: section.operation,
    path: section.path,
    ...(section.oldPath ? { oldPath: section.oldPath } : {}),
  }));

  if (isError && outputText.trim().length > 0) {
    return {
      fileName: changes[0]!.path,
      changes,
      diffStr: outputText.trim(),
    };
  }

  const diffBlocks: Array<string> = [];
  for (const section of sections) {
    const oldFile = section.oldPath ?? section.path;
    const newFile = section.path;
    const header = `diff --git ${quoteDiffPath("a/", oldFile)} ${quoteDiffPath("b/", newFile)}`;
    if (section.operation === "add") {
      const bodyLines = section.lines.filter((line) => line.startsWith("+"));
      const count = bodyLines.length;
      const hunk = count > 0 ? `@@ -0,0 +1,${count} @@\n${bodyLines.join("\n")}` : "@@ -0,0 +0,0 @@";
      diffBlocks.push(`${header}\n--- /dev/null\n+++ ${quoteDiffPath("b/", newFile)}\n${hunk}`);
    } else if (section.operation === "delete") {
      diffBlocks.push(
        `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-`,
      );
    } else {
      const hunks = buildUpdateHunks(section.lines);
      if (hunks.length > 0) {
        diffBlocks.push(
          `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ ${quoteDiffPath("b/", newFile)}\n${hunks}`,
        );
      } else {
        diffBlocks.push(
          `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ ${quoteDiffPath("b/", newFile)}`,
        );
      }
    }
  }

  return {
    fileName: changes[0]!.path,
    changes,
    diffStr: diffBlocks.join("\n"),
  };
}

/**
 * Maps Rubato's `todo` tool result (`details.phases`) to T3's `OrchestrationV2PlanStep[]`.
 */
export function extractTodoPlanSteps(
  resultRecord: unknown,
): ReadonlyArray<OrchestrationV2PlanStep> | null {
  const details = asRecord(asRecord(resultRecord)?.["details"]);
  const phases = details?.["phases"];
  if (!Array.isArray(phases)) return null;

  const nonEmptyPhases = phases
    .map((phase) => asRecord(phase))
    .filter((phase): phase is Record<string, unknown> => {
      if (!phase) return false;
      const tasks = phase["tasks"];
      return Array.isArray(tasks) && tasks.length > 0;
    });
  const showPhasePrefix = nonEmptyPhases.length > 1;

  const steps: Array<OrchestrationV2PlanStep> = [];
  let index = 0;
  for (const phase of nonEmptyPhases) {
    const phaseName = asNonEmptyString(phase["name"]);
    const tasks = phase["tasks"] as ReadonlyArray<unknown>;
    for (const rawTask of tasks) {
      const task = asRecord(rawTask);
      if (!task) continue;
      const content = asNonEmptyString(task["content"]);
      if (!content) continue;
      const rawStatus = asNonEmptyString(task["status"]);
      if (rawStatus === "abandoned") continue;
      const status: OrchestrationV2PlanStep["status"] =
        rawStatus === "in_progress"
          ? "running"
          : rawStatus === "completed"
            ? "completed"
            : "pending";
      const text = showPhasePrefix && phaseName ? `[${phaseName}] ${content}` : content;
      steps.push({
        id: `todo:${index++}`,
        text,
        status,
      });
    }
  }
  return steps;
}

const VALID_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
  "idle",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

function normalizeSubagentStatus(value: unknown): OrchestrationV2Subagent["status"] {
  if (typeof value === "string" && VALID_SUBAGENT_STATUSES.has(value as OrchestrationV2Subagent["status"])) {
    return value as OrchestrationV2Subagent["status"];
  }
  if (value === "stopped" || value === "aborted") return "cancelled";
  if (value === "error") return "failed";
  if (value === "done" || value === "finished") return "completed";
  return "running";
}

function parseTranscriptItems(raw: unknown): ReadonlyArray<RubatoSubagentTranscriptItem> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: Array<RubatoSubagentTranscriptItem> = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const kind = rec["kind"];
    const id = asNonEmptyString(rec["id"]);
    if (!id) continue;
    const timestamp = asNonEmptyString(rec["timestamp"]);
    if (kind === "user" || kind === "assistant") {
      const text = typeof rec["text"] === "string" ? rec["text"] : "";
      if (text.trim().length === 0) continue;
      items.push({
        kind,
        id,
        text,
        ...(timestamp !== undefined ? { timestamp } : {}),
      });
    } else if (kind === "tool") {
      const toolName = asNonEmptyString(rec["toolName"]) ?? "tool";
      items.push({
        kind: "tool",
        id,
        toolName,
        ...(rec["input"] !== undefined ? { input: rec["input"] } : {}),
        ...(typeof rec["output"] === "string" ? { output: rec["output"] } : {}),
        ...(rec["isError"] === true ? { isError: true } : {}),
        ...(timestamp !== undefined ? { timestamp } : {}),
      });
    }
  }
  return items.length > 0 ? items : undefined;
}

/**
 * Parses a synthetic `rubato_subagent` RPC record emitted by Rubato's bridge when an
 * `Agent` or `team_create` member starts, progresses, or finishes.
 */
export function parseRubatoSubagentRecord(record: Record<string, unknown>): RubatoSubagentUpdate | null {
  if (record["type"] !== "rubato_subagent") return null;
  const taskId = asNonEmptyString(record["taskId"]);
  if (!taskId) return null;
  const memberName = asNonEmptyString(record["memberName"]);
  const label = asNonEmptyString(record["title"]) ?? asNonEmptyString(record["label"]);
  const title =
    memberName && label && label.toLowerCase() !== memberName.toLowerCase()
      ? `${memberName} — ${label}`
      : (label ?? memberName ?? taskId);
  const prompt = asNonEmptyString(record["prompt"]) ?? label ?? title;
  const model = asNonEmptyString(record["model"]) ?? null;
  const effort = asNonEmptyString(record["effort"]);
  const spawnToolCallId = asNonEmptyString(record["spawnToolCallId"]);
  const role = asNonEmptyString(record["role"]);
  const parentAgentId = asNonEmptyString(record["parentAgentId"]);
  const workflowName = asNonEmptyString(record["workflowName"]);
  const progress = asNonEmptyString(record["progress"]);
  const result = asNonEmptyString(record["result"]) ?? null;
  const error = asNonEmptyString(record["error"]);
  const startedAt = asNonEmptyString(record["startedAt"]);
  const completedAt = asNonEmptyString(record["completedAt"]);
  const transcript = parseTranscriptItems(record["transcript"]);

  return {
    taskId,
    ...(spawnToolCallId ? { spawnToolCallId } : {}),
    title,
    prompt,
    ...(role ? { role } : {}),
    ...(memberName ? { memberName } : {}),
    ...(parentAgentId ? { parentAgentId } : {}),
    ...(workflowName ? { workflowName } : {}),
    model,
    ...(effort ? { effort } : {}),
    status: normalizeSubagentStatus(record["status"]),
    ...(progress ? { progress } : {}),
    result,
    ...(error ? { error } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(transcript ? { transcript } : {}),
  };
}

/**
 * Builds a T3 `ModelSelection` for a Rubato subagent so PC and mobile cards display the
 * subagent's own model and reasoning effort (e.g. `Rubato · Opus 5.5 · High`).
 */
export function buildSubagentModelSelection(
  instanceId: ProviderInstanceId,
  fallbackSelection: ModelSelection,
  model: string | null,
  effort?: string,
): ModelSelection {
  const baseOptions = (fallbackSelection.options ?? []).filter(
    ({ id }) => id !== "reasoningEffort",
  );
  const options =
    effort !== undefined && effort.length > 0
      ? [...baseOptions, { id: "reasoningEffort", value: effort }]
      : baseOptions;
  return {
    instanceId,
    model: model ?? fallbackSelection.model,
    ...(options.length > 0 ? { options } : {}),
  };
}

const TERMINAL_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const ACTIVE_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

function parseIsoOrFallback(value: string | undefined, fallback: DateTime.Utc): DateTime.Utc {
  if (!value) return fallback;
  const parsed = DateTime.make(value);
  return parsed._tag === "Some" ? parsed.value : fallback;
}

export interface RubatoTurnContext {
  readonly appThread: OrchestrationV2AppThread;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId | null;
  readonly modelSelection: ModelSelection;
  readonly nextOrdinal: () => number;
}

interface TrackedRubatoSubagent {
  readonly taskId: string;
  readonly subagentNodeId: NodeId;
  readonly childThreadId: ThreadId;
  readonly childProviderThreadId: ProviderThreadId;
  readonly childRootNodeId: NodeId;
  readonly turnItemId: TurnItemId;
  readonly turnItemOrdinal: number;
  readonly parentThread: OrchestrationV2AppThread;
  readonly parentRunId: RunId | null;
  readonly parentRootNodeId: NodeId;
  readonly parentProviderThreadId: ProviderThreadId | null;
  readonly parentProviderTurnId: ProviderTurnId | null;
  readonly startedAt: DateTime.Utc;
  readonly isTeamMember: boolean;
  status: OrchestrationV2Subagent["status"];
  modelSelection: ModelSelection;
  childOrdinal: number;
  promptEmitted: boolean;
  finalResultEmitted: boolean;
  fallbackResultText: string | null;
  readonly emittedTranscriptIds: Set<string>;
}

export interface RubatoAdapterExtensionDeps {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerRef: (nativeId: string, strength?: "strong" | "weak") => OrchestrationV2ProviderRef;
  readonly emit: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly getActiveTurnContext: () => RubatoTurnContext | null;
}

type PlanPayload = Extract<
  ProviderAdapter.ProviderAdapterEvent,
  { readonly type: "plan.updated" }
>["plan"];

export function createRubatoAdapterExtensions(deps: RubatoAdapterExtensionDeps) {
  let latestTodoPlan: PlanPayload | null = null;
  let lastKnownContext: RubatoTurnContext | null = null;
  let subagentOrdinal = 0;
  const subagents = new Map<string, TrackedRubatoSubagent>();

  const rememberTurnContext = (context: RubatoTurnContext) => {
    lastKnownContext = context;
  };

  const handleTodoRecord = Effect.fnUntraced(function* (record: Record<string, unknown>) {
    const steps = extractTodoPlanSteps(record["result"]);
    if (steps === null) return;
    const ctx = deps.getActiveTurnContext() ?? lastKnownContext;
    if (ctx === null) return;
    const now = yield* DateTime.now;
    const rawCallId = asNonEmptyString(record["toolCallId"]) ?? `todo:${DateTime.toEpochMillis(now)}`;
    const nativeId = `rubato:todo:${rawCallId}`;
    const nativeItemRef = deps.providerRef(nativeId);
    const planId = PlanId.make(`plan:${deps.driver}:${encodeURIComponent(nativeId)}`);
    const nodeId: NodeId = deps.idAllocator.derive.nodeFromProviderItem({
      driver: deps.driver,
      nativeItemId: nativeId,
    });
    const turnItemId: TurnItemId = deps.idAllocator.derive.turnItemFromProviderItem({
      driver: deps.driver,
      nativeItemId: nativeId,
    });
    const allDone = steps.length > 0 && steps.every((step) => step.status === "completed");
    const plan: PlanPayload = {
      id: planId,
      threadId: ctx.threadId,
      runId: ctx.runId,
      nodeId,
      kind: "todo_list",
      status: allDone ? "completed" : "active",
      steps,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: nodeId,
      threadId: ctx.threadId,
      runId: ctx.runId,
      parentNodeId: ctx.rootNodeId,
      rootNodeId: ctx.rootNodeId,
      kind: "todo_list",
      status: "completed",
      countsForRun: false,
      providerThreadId: ctx.providerThread.id,
      providerTurnId: ctx.providerTurnId,
      nativeItemRef,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: now,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: turnItemId,
      threadId: ctx.threadId,
      runId: ctx.runId,
      nodeId,
      providerThreadId: ctx.providerThread.id,
      providerTurnId: ctx.providerTurnId,
      nativeItemRef,
      parentItemId: null,
      ordinal: ctx.nextOrdinal(),
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "todo_list",
      planId,
      steps,
    };
    if (latestTodoPlan !== null && latestTodoPlan.id !== plan.id && latestTodoPlan.status !== "superseded") {
      yield* deps.emit({
        type: "plan.updated",
        driver: deps.driver,
        plan: { ...latestTodoPlan, status: "superseded" },
      });
    }
    latestTodoPlan = plan;
    yield* deps.emit({ type: "node.updated", driver: deps.driver, node });
    yield* deps.emit({ type: "plan.updated", driver: deps.driver, plan });
    yield* deps.emit({ type: "turn_item.updated", driver: deps.driver, turnItem });
  });

  const emitChildTranscriptItems = Effect.fnUntraced(function* (
    tracked: TrackedRubatoSubagent,
    items: ReadonlyArray<RubatoSubagentTranscriptItem>,
    now: DateTime.Utc,
  ) {
    let terminalFallbackIndex = -1;
    if (tracked.fallbackResultText !== null) {
      for (let i = items.length - 1; i >= 0; i--) {
        const candidate = items[i];
        if (candidate?.kind === "assistant" && (candidate.text ?? "").trim().length > 0) {
          if ((candidate.text ?? "").trim() === tracked.fallbackResultText) {
            terminalFallbackIndex = i;
          }
          break;
        }
      }
    }
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!;
      if (tracked.emittedTranscriptIds.has(item.id)) continue;
      tracked.emittedTranscriptIds.add(item.id);
      const itemAt = parseIsoOrFallback(item.timestamp, now);
      const nativeId = `rubato:subagent:${tracked.taskId}:item:${item.id}`;
      const nativeItemRef = deps.providerRef(nativeId);
      if (item.kind === "user" || item.kind === "assistant") {
        const text = item.text ?? "";
        if (text.trim().length === 0) continue;
        if (item.kind === "user") tracked.promptEmitted = true;
        if (item.kind === "assistant") {
          tracked.finalResultEmitted = true;
          if (index === terminalFallbackIndex) {
            tracked.fallbackResultText = null;
            continue;
          }
        }
        const messageId = deps.idAllocator.derive.messageFromProviderItem({
          driver: deps.driver,
          nativeItemId: nativeId,
        });
        const turnItemId = deps.idAllocator.derive.turnItemFromProviderItem({
          driver: deps.driver,
          nativeItemId: nativeId,
        });
        const artifacts = makeSubagentConversationArtifacts({
          messageId,
          ...(item.kind === "user" ? { senderThreadId: tracked.parentThread.id } : {}),
          turnItemId,
          threadId: tracked.childThreadId,
          rootNodeId: tracked.childRootNodeId,
          providerThreadId: tracked.childProviderThreadId,
          providerTurnId: null,
          nativeItemRef,
          role: item.kind,
          text,
          ordinal: ++tracked.childOrdinal,
          now: itemAt,
        });
        yield* deps.emit({ type: "message.updated", driver: deps.driver, message: artifacts.message });
        yield* deps.emit({ type: "turn_item.updated", driver: deps.driver, turnItem: artifacts.turnItem });
      } else if (item.kind === "tool") {
        const toolName = item.toolName ?? "tool";
        const nodeId = deps.idAllocator.derive.nodeFromProviderItem({
          driver: deps.driver,
          nativeItemId: nativeId,
        });
        const turnItemId = deps.idAllocator.derive.turnItemFromProviderItem({
          driver: deps.driver,
          nativeItemId: nativeId,
        });
        const toolStatus = item.isError ? ("failed" as const) : ("completed" as const);
        yield* deps.emit({
          type: "node.updated",
          driver: deps.driver,
          node: {
            id: nodeId,
            threadId: tracked.childThreadId,
            runId: null,
            parentNodeId: tracked.childRootNodeId,
            rootNodeId: tracked.childRootNodeId,
            kind: "tool_call",
            status: toolStatus,
            countsForRun: false,
            providerThreadId: tracked.childProviderThreadId,
            providerTurnId: null,
            nativeItemRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: itemAt,
            completedAt: itemAt,
          },
        });
        yield* deps.emit({
          type: "turn_item.updated",
          driver: deps.driver,
          turnItem: {
            id: turnItemId,
            threadId: tracked.childThreadId,
            runId: null,
            nodeId,
            providerThreadId: tracked.childProviderThreadId,
            providerTurnId: null,
            nativeItemRef,
            parentItemId: null,
            ordinal: ++tracked.childOrdinal,
            status: toolStatus,
            title: toolName,
            startedAt: itemAt,
            completedAt: itemAt,
            updatedAt: itemAt,
            type: "dynamic_tool",
            toolName,
            input: item.input ?? {},
            ...(item.output !== undefined ? { output: item.output } : {}),
          },
        });
      }
    }
  });

  const handleSubagentRecord = Effect.fnUntraced(function* (record: Record<string, unknown>) {
    const update = parseRubatoSubagentRecord(record);
    if (update === null) return;
    const now = yield* DateTime.now;
    const activeCtx = deps.getActiveTurnContext();
    const ctx = activeCtx ?? lastKnownContext;
    let tracked = subagents.get(update.taskId);
    const finished = TERMINAL_SUBAGENT_STATUSES.has(update.status);
    const completedAt = finished ? parseIsoOrFallback(update.completedAt, now) : null;

    if (tracked === undefined) {
      if (ctx === null) return;
      const startedAt = parseIsoOrFallback(update.startedAt, now);
      const nativeTaskId = `rubato:subagent:${update.taskId}`;
      const nativeTaskRef = deps.providerRef(nativeTaskId);
      const subagentNodeId = deps.idAllocator.derive.nodeFromProviderItem({
        driver: deps.driver,
        nativeItemId: nativeTaskId,
      });
      const childThreadId = deps.idAllocator.derive.threadFromProviderThread({
        driver: deps.driver,
        providerInstanceId: deps.instanceId,
        nativeThreadId: nativeTaskId,
      });
      const childProviderThreadId = deps.idAllocator.derive.providerThread({
        driver: deps.driver,
        providerInstanceId: deps.instanceId,
        nativeThreadId: nativeTaskId,
      });
      const childRootNodeId = deps.idAllocator.derive.nodeFromProviderItem({
        driver: deps.driver,
        nativeItemId: `${nativeTaskId}:root`,
      });
      const turnItemId = deps.idAllocator.derive.turnItemFromProviderItem({
        driver: deps.driver,
        nativeItemId: nativeTaskId,
      });
      const modelSelection = buildSubagentModelSelection(
        deps.instanceId,
        ctx.modelSelection,
        update.model,
        update.effort,
      );
      const ordinal = ++subagentOrdinal;
      const childThread = makeSubagentChildThread({
        parentThread: ctx.appThread,
        childThreadId,
        parentNodeId: subagentNodeId,
        activeProviderThreadId: childProviderThreadId,
        providerInstanceId: deps.instanceId,
        modelSelection,
        title: subagentThreadTitle({
          parentTitle: ctx.appThread.title,
          prompt: update.prompt,
          title: update.title,
          ordinal,
        }),
        now: startedAt,
        createdBy: "agent",
        creationSource: "provider",
      });
      const childProviderThread: OrchestrationV2ProviderThread = {
        id: childProviderThreadId,
        appThreadId: childThreadId,
        ownerNodeId: subagentNodeId,
        driver: deps.driver,
        providerInstanceId: deps.instanceId,
        providerSessionId: null,
        nativeThreadRef: deps.providerRef(update.taskId),
        nativeConversationHeadRef: null,
        status: finished ? "idle" : "active",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: {
          providerThreadId: ctx.providerThread.id,
          ...(ctx.providerTurnId !== null ? { providerTurnId: ctx.providerTurnId } : {}),
        },
        createdAt: startedAt,
        updatedAt: now,
      };
      tracked = {
        taskId: update.taskId,
        subagentNodeId,
        childThreadId,
        childProviderThreadId,
        childRootNodeId,
        turnItemId,
        turnItemOrdinal: ctx.nextOrdinal(),
        parentThread: ctx.appThread,
        parentRunId: ctx.runId,
        parentRootNodeId: ctx.rootNodeId,
        parentProviderThreadId: ctx.providerThread.id,
        parentProviderTurnId: ctx.providerTurnId,
        startedAt,
        isTeamMember: Boolean(update.workflowName || update.parentAgentId),
        status: update.status,
        modelSelection,
        childOrdinal: 0,
        promptEmitted: false,
        finalResultEmitted: false,
        fallbackResultText: null,
        emittedTranscriptIds: new Set(),
      };
      subagents.set(update.taskId, tracked);

      yield* deps.emit({
        type: "app_thread.created",
        driver: deps.driver,
        appThread: childThread,
      });
      yield* deps.emit({
        type: "provider_thread.updated",
        driver: deps.driver,
        providerThread: childProviderThread,
      });
      yield* deps.emit({
        type: "node.updated",
        driver: deps.driver,
        node: {
          id: childRootNodeId,
          threadId: childThreadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: childRootNodeId,
          kind: "root_turn",
          status: finished ? update.status : "running",
          countsForRun: false,
          providerThreadId: childProviderThreadId,
          providerTurnId: null,
          nativeItemRef: nativeTaskRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt,
        },
      });
    } else {
      tracked.status = update.status;
      if (update.model !== null || update.effort !== undefined) {
        tracked.modelSelection = buildSubagentModelSelection(
          deps.instanceId,
          tracked.modelSelection,
          update.model,
          update.effort,
        );
      }
    }

    const nativeTaskId = `rubato:subagent:${update.taskId}`;
    const nativeTaskRef = deps.providerRef(nativeTaskId);
    const nodeStatus: OrchestrationV2ExecutionNode["status"] =
      update.status === "completed" || update.status === "idle"
        ? "completed"
        : update.status === "failed"
          ? "failed"
          : update.status === "cancelled" || update.status === "interrupted"
            ? "cancelled"
            : "running";
    const resultText = update.result ?? update.error ?? null;

    yield* deps.emit({
      type: "node.updated",
      driver: deps.driver,
      node: {
        id: tracked.subagentNodeId,
        threadId: tracked.parentThread.id,
        runId: tracked.parentRunId,
        parentNodeId: tracked.parentRootNodeId,
        rootNodeId: tracked.parentRootNodeId,
        kind: "subagent",
        status: nodeStatus,
        countsForRun: false,
        providerThreadId: tracked.parentProviderThreadId,
        providerTurnId: tracked.parentProviderTurnId,
        nativeItemRef: nativeTaskRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: tracked.startedAt,
        completedAt,
      },
    });
    yield* deps.emit({
      type: "subagent.updated",
      driver: deps.driver,
      subagent: {
        id: tracked.subagentNodeId,
        threadId: tracked.parentThread.id,
        runId: tracked.parentRunId,
        parentNodeId: tracked.parentRootNodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver: deps.driver,
        providerInstanceId: deps.instanceId,
        providerThreadId: tracked.childProviderThreadId,
        childThreadId: tracked.childThreadId,
        nativeTaskRef: deps.providerRef(update.taskId),
        prompt: update.prompt,
        title: update.title,
        model: tracked.modelSelection.model,
        modelSelection: tracked.modelSelection,
        status: update.status,
        ...(update.progress ? { progress: update.progress } : {}),
        result: resultText,
        startedAt: tracked.startedAt,
        completedAt,
        updatedAt: now,
      },
    });
    yield* deps.emit({
      type: "turn_item.updated",
      driver: deps.driver,
      turnItem: {
        id: tracked.turnItemId,
        threadId: tracked.parentThread.id,
        runId: tracked.parentRunId,
        nodeId: tracked.subagentNodeId,
        providerThreadId: tracked.parentProviderThreadId,
        providerTurnId: tracked.parentProviderTurnId,
        nativeItemRef: nativeTaskRef,
        parentItemId: null,
        ordinal: tracked.turnItemOrdinal,
        status: update.status,
        title: update.title,
        startedAt: tracked.startedAt,
        completedAt,
        updatedAt: now,
        type: "subagent",
        subagentId: tracked.subagentNodeId,
        origin: "provider_native",
        driver: deps.driver,
        providerInstanceId: deps.instanceId,
        childThreadId: tracked.childThreadId,
        prompt: update.prompt,
        ...(update.progress ? { progress: update.progress } : {}),
        result: resultText,
      },
    });

    if (update.transcript && update.transcript.length > 0) {
      yield* emitChildTranscriptItems(tracked, update.transcript, now);
    }
    if (!tracked.promptEmitted && update.prompt.trim().length > 0) {
      tracked.promptEmitted = true;
      const promptNativeId = `rubato:subagent:${update.taskId}:prompt`;
      const artifacts = makeSubagentConversationArtifacts({
        messageId: deps.idAllocator.derive.messageFromProviderItem({
          driver: deps.driver,
          nativeItemId: promptNativeId,
        }),
        senderThreadId: tracked.parentThread.id,
        turnItemId: deps.idAllocator.derive.turnItemFromProviderItem({
          driver: deps.driver,
          nativeItemId: promptNativeId,
        }),
        threadId: tracked.childThreadId,
        rootNodeId: tracked.childRootNodeId,
        providerThreadId: tracked.childProviderThreadId,
        providerTurnId: null,
        nativeItemRef: deps.providerRef(promptNativeId),
        role: "user",
        text: update.prompt,
        ordinal: ++tracked.childOrdinal,
        now: tracked.startedAt,
      });
      yield* deps.emit({ type: "message.updated", driver: deps.driver, message: artifacts.message });
      yield* deps.emit({ type: "turn_item.updated", driver: deps.driver, turnItem: artifacts.turnItem });
    }
    if (finished) {
      if (!tracked.finalResultEmitted && resultText && resultText.trim().length > 0) {
        tracked.finalResultEmitted = true;
        tracked.fallbackResultText = resultText.trim();
        const resultNativeId = `rubato:subagent:${update.taskId}:result`;
        const artifacts = makeSubagentConversationArtifacts({
          messageId: deps.idAllocator.derive.messageFromProviderItem({
            driver: deps.driver,
            nativeItemId: resultNativeId,
          }),
          turnItemId: deps.idAllocator.derive.turnItemFromProviderItem({
            driver: deps.driver,
            nativeItemId: resultNativeId,
          }),
          threadId: tracked.childThreadId,
          rootNodeId: tracked.childRootNodeId,
          providerThreadId: tracked.childProviderThreadId,
          providerTurnId: null,
          nativeItemRef: deps.providerRef(resultNativeId),
          role: "assistant",
          text: resultText,
          ordinal: ++tracked.childOrdinal,
          now: completedAt ?? now,
        });
        yield* deps.emit({ type: "message.updated", driver: deps.driver, message: artifacts.message });
        yield* deps.emit({ type: "turn_item.updated", driver: deps.driver, turnItem: artifacts.turnItem });
      }
      yield* deps.emit({
        type: "node.updated",
        driver: deps.driver,
        node: {
          id: tracked.childRootNodeId,
          threadId: tracked.childThreadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: tracked.childRootNodeId,
          kind: "root_turn",
          status: nodeStatus,
          countsForRun: false,
          providerThreadId: tracked.childProviderThreadId,
          providerTurnId: null,
          nativeItemRef: nativeTaskRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: tracked.startedAt,
          completedAt,
        },
      });
    }
  });

  const hasActiveSubagents = () => {
    for (const tracked of subagents.values()) {
      if (ACTIVE_SUBAGENT_STATUSES.has(tracked.status)) return true;
      if (tracked.isTeamMember && tracked.status === "idle") return true;
    }
    return false;
  };

  return {
    rememberTurnContext,
    handleTodoRecord,
    handleSubagentRecord,
    hasActiveSubagents,
  };
}

const RUBATO_TOOL_TITLE_LIMIT = 140;

function firstLineText(value: unknown): string | undefined {
  const text = asNonEmptyString(value);
  if (text === undefined) return undefined;
  const line = text.split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (line.length === 0) return undefined;
  return line.length > RUBATO_TOOL_TITLE_LIMIT
    ? `${line.slice(0, RUBATO_TOOL_TITLE_LIMIT - 1)}…`
    : line;
}

/**
 * Formats a concise, human-readable title for native Rubato `dynamic_tool` rows
 * so both desktop and mobile show meaningful summaries instead of bare tool ids.
 * Returns `null` for `read` so T3's localized `formatReadToolLabel` renders the path.
 */
export function formatRubatoPiToolTitle(toolName: string, args: unknown): string | null {
  const input = asRecord(args);
  if (toolName === "read") return null;
  if (toolName === "eval") {
    return firstLineText(input?.summary) ?? firstLineText(input?.toolSummary) ?? toolName;
  }
  if (toolName === "memory_search") {
    const query = firstLineText(input?.query);
    return query ? `기억 검색 · ${query}` : (firstLineText(input?.toolSummary) ?? toolName);
  }
  if (toolName === "tool_search") {
    const query = firstLineText(input?.query);
    return query ? `도구 찾기 · ${query}` : (firstLineText(input?.toolSummary) ?? toolName);
  }
  if (toolName === "monitor") {
    return (
      firstLineText(input?.description) ??
      firstLineText(input?.command) ??
      firstLineText(input?.path) ??
      toolName
    );
  }
  if (toolName === "todo") {
    const op = firstLineText(input?.op);
    const task = firstLineText(input?.task);
    if (op === "start" && task) return `할 일 시작 · ${task}`;
    if (op === "done" && task) return `할 일 완료 · ${task}`;
    if (op === "drop" && task) return `할 일 제외 · ${task}`;
    if (op === "view") return "할 일 확인";
    return firstLineText(input?.toolSummary) ?? "할 일 업데이트";
  }
  if (toolName === "browser_agent") {
    const task = firstLineText(input?.prompt) ?? firstLineText(input?.task) ?? firstLineText(input?.goal) ?? firstLineText(input?.url);
    return task ? `브라우저 · ${task}` : (firstLineText(input?.toolSummary) ?? toolName);
  }
  if (toolName === "computer_use") {
    const task = firstLineText(input?.prompt) ?? firstLineText(input?.task) ?? firstLineText(input?.goal);
    return task ? `컴퓨터 제어 · ${task}` : (firstLineText(input?.toolSummary) ?? toolName);
  }
  if (toolName === "deep_research") {
    const query = firstLineText(input?.query) ?? firstLineText(input?.topic) ?? firstLineText(input?.question);
    return query ? `딥 리서치 · ${query}` : (firstLineText(input?.toolSummary) ?? toolName);
  }
  if (toolName === "session_search") {
    const query = firstLineText(input?.query);
    return query ? `대화 검색 · ${query}` : toolName;
  }
  if (toolName === "session_send") {
    const msg = firstLineText(input?.message) ?? firstLineText(input?.text);
    return msg ? `대화 메시지 · ${msg}` : toolName;
  }
  if (toolName === "image_create") {
    const prompt = firstLineText(input?.prompt);
    return prompt ? `이미지 생성 · ${prompt}` : toolName;
  }
  if (toolName === "image_edit") {
    const prompt = firstLineText(input?.prompt);
    return prompt ? `이미지 편집 · ${prompt}` : toolName;
  }
  return (
    firstLineText(input?.summary) ??
    firstLineText(input?.description) ??
    firstLineText(input?.toolSummary) ??
    toolName
  );
}

export type RubatoAssistantMessagePhase = "commentary" | "final_answer";

const PI_COMMENTARY_STOP_REASONS = new Set(["toolUse"]);
const PI_FINAL_STOP_REASONS = new Set(["stop", "length", "end_turn"]);

function parseTextSignaturePhase(signature: unknown): RubatoAssistantMessagePhase | undefined {
  if (typeof signature !== "string" || !signature.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(signature) as { phase?: unknown };
    return parsed?.phase === "commentary" || parsed?.phase === "final_answer"
      ? parsed.phase
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Classifies each text content block of a Pi/AGY `message_end` assistant message
 * into `"commentary"` or `"final_answer"` so T3's "Worked for" fold keeps every
 * settled answer visible when a background wake or follow-up continues the same run.
 *
 * - Native Pi emits one assistant message per model step (`stopReason: "toolUse"`
 *   for commentary, `"stop"`/`"length"` for a finished answer), with optional
 *   `textSignature` phase overrides.
 * - AGY ACP (`companion-agy.mjs`) emits one assistant message per turn containing
 *   interleaved `text`, `thinking`, and `toolCall` blocks: text blocks before the
 *   last `toolCall` are `"commentary"`, while text blocks after the last `toolCall`
 *   on a final stop are `"final_answer"`.
 * - Error/aborted messages return an empty map (phase left unset).
 */
export function classifyPiAssistantMessagePhases(
  message: unknown,
  fallbackContentIndices: ReadonlyArray<number> = [],
): ReadonlyMap<number, RubatoAssistantMessagePhase> {
  const result = new Map<number, RubatoAssistantMessagePhase>();
  const rec = asRecord(message);
  if (!rec || rec["role"] !== "assistant") return result;

  const stopReason = typeof rec["stopReason"] === "string" ? rec["stopReason"] : undefined;
  const isCommentaryStop = stopReason !== undefined && PI_COMMENTARY_STOP_REASONS.has(stopReason);
  const isFinalStop = stopReason !== undefined && PI_FINAL_STOP_REASONS.has(stopReason);
  const rawContent = rec["content"];
  const blocks = Array.isArray(rawContent) ? rawContent : [];

  if (blocks.length === 0) {
    if (!isCommentaryStop && !isFinalStop) return result;
    const sorted = [...new Set(fallbackContentIndices)].toSorted((a, b) => a - b);
    if (sorted.length === 0) return result;
    if (isCommentaryStop) {
      for (const index of sorted) result.set(index, "commentary");
    } else {
      const last = sorted.at(-1)!;
      for (const index of sorted) {
        result.set(index, index === last ? "final_answer" : "commentary");
      }
    }
    return result;
  }

  let lastToolCallIndex = -1;
  for (let index = blocks.length - 1; index >= 0; index--) {
    if (asRecord(blocks[index])?.["type"] === "toolCall") {
      lastToolCallIndex = index;
      break;
    }
  }

  for (let index = 0; index < blocks.length; index++) {
    const block = asRecord(blocks[index]);
    if (!block || block["type"] !== "text") continue;
    const signed = parseTextSignaturePhase(block["textSignature"]);
    if (signed === "commentary") {
      result.set(index, "commentary");
      continue;
    }
    if (signed === "final_answer" && !isCommentaryStop && index > lastToolCallIndex) {
      result.set(index, "final_answer");
      continue;
    }
    if (isCommentaryStop) {
      result.set(index, "commentary");
    } else if (isFinalStop) {
      result.set(index, index > lastToolCallIndex ? "final_answer" : "commentary");
    }
  }
  return result;
}
