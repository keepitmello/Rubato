import * as Digest from "effect/crypto/Digest";
import { CommandId, MessageId, ThreadId, resolveProjectProviderInstanceEnabled, isListedThreadLineage, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { ThreadLaunchService } from "./orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService, latestActiveRun, isTerminalRunStatus } from "./orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "./project/ProjectService.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import type { ExternalQueue } from "./RubatoExternalQueue.ts";

const invalid = Effect.fail("Unavailable workspace, lead or run" as const);
const safe = (text: string, limit = 200) => text.slice(0, limit).replace(/(?:^|\s)(?:[a-z]:[\\/]|\/)[^\s]+/giu, " [path]");
const author = { createdBy: "agent", creationSource: "mcp" } as const;
export const ordinary = (thread: OrchestrationV2ThreadShell, excluded: Set<string>) =>
  !excluded.has(thread.id) && !thread.deletedAt && !thread.delegatedFrom && isListedThreadLineage(thread.lineage);

export const makeExternalLeads = Effect.fn("external.leads")(function* (
  queue: ExternalQueue, roomIds: () => Promise<string[]>,
  search: (query: string, root: string | undefined, limit: number) => Promise<string>,
) {
  const digest = yield* Digest.Digest;
  const threads = yield* ThreadManagementService;
  const launch = yield* ThreadLaunchService;
  const projects = yield* ProjectService;
  const settings = yield* ServerSettingsService;
  const inventory = Effect.fn("external.inventory")(function* (ids?: ThreadId[]) {
    const excluded = new Set(yield* Effect.tryPromise({ try: roomIds, catch: () => "Missing room inventory" }));
    const snapshots = yield* Effect.forEach(["active", "archive"] as const, location =>
      threads.getShellSnapshot({ location, ...(ids ? { threadIds: ids } : {}) }));
    return snapshots.flatMap(s => s.threads).filter(thread => ordinary(thread, excluded));
  });
  const followed = Effect.fn("external.followed")(function* (id: string) {
    const ids = (yield* queue.flags(id)).filter(f => f.watching).map(f => ThreadId.make(f.leadId));
    if (!ids.length) return [];
    return (yield* inventory(ids)).filter(t => ids.includes(t.id)).map(t => ({ leadId: t.id, title: t.title, workspaceId: t.projectId }));
  });
  const call = Effect.fn("external.call")(function* (id: string, name: string, args: Record<string, unknown>) {
    const limit = Number(args.limit ?? 20);
    const key = Buffer.from(yield* digest.digest(Digest.sha256, new TextEncoder().encode(`${id}:${name}:${String(args.requestId)}`))).toString("hex");
    const commandId = CommandId.make(`external:${key}`);
    const messageId = MessageId.make(`external-message:${key}`);
    if (name === "list_workspaces" || name === "create_lead" || name === "search_memory") {
      const { projects: all } = yield* projects.snapshot;
      const config = yield* settings.getSettings;
      const choices = all.map(project => ({ project, modelSelection: resolveProjectSettings(config, project.id, project).settings.defaultModelSelection }));
      if (name === "list_workspaces") return choices.map(({ project, modelSelection }) => ({
        workspaceId: project.id, name: safe(project.title), ready: !!modelSelection && resolveProjectProviderInstanceEnabled(config, project.id, modelSelection.instanceId),
      }));
      const choice = choices.find(c => c.project.id === args.workspaceId);
      if (args.workspaceId !== undefined && !choice) return yield* invalid;
      if (name === "search_memory") return yield* Effect.tryPromise({
        try: () => search(String(args.query), choice?.project.workspaceRoot, Number(args.limit ?? 5)), catch: () => "Search unavailable",
      });
      if (!choice?.modelSelection || !resolveProjectProviderInstanceEnabled(config, choice.project.id, choice.modelSelection.instanceId)) return yield* invalid;
      const threadId = ThreadId.make(`external-${key}`);
      yield* queue.watch(id, threadId, true, true);
      // launch replays its own command receipts, including an ambiguous initial dispatch.
      const result = yield* launch.launch({ commandId, threadId, projectId: choice.project.id,
        title: String(args.title ?? String(args.brief).slice(0, 80)), modelSelection: choice.modelSelection,
        runtimeMode: "approval-required", interactionMode: "default", workspaceStrategy: { type: "root" },
        initialMessage: { messageId, text: String(args.brief), attachments: [] }, ...author,
      });
      return { leadId: result.threadId, runId: result.projection.runs.find(r => r.userMessageId === messageId)?.id ?? null,
        provider: result.projection.thread.providerInstanceId, resumed: result.resumed };
    }
    const flags = new Map((yield* queue.flags(id)).map(f => [f.leadId, f]));
    const summary = Effect.fn("external.summary")(function* (thread: OrchestrationV2ThreadShell) {
      const records = yield* threads.getThreadRecords(thread.id, ["runs"]);
      const active = latestActiveRun(records);
      const f = flags.get(thread.id);
      return { leadId: thread.id, workspaceId: thread.projectId, title: safe(thread.title), status: active?.status ?? thread.status,
        activeRunId: active?.id ?? null, queuedRunIds: records.runs.filter(r => r.status === "queued").map(r => r.id).slice(0, 50),
        archived: thread.archivedAt !== null, model: thread.modelSelection.model, activity: DateTime.formatIso(thread.updatedAt),
        owned: !!f?.owned, watching: !!f?.watching };
    });
    if (name === "list_leads") {
      const rows = (yield* inventory()).filter(t => !args.workspaceId || t.projectId === args.workspaceId)
        .sort((a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt) || a.id.localeCompare(b.id));
      const start = args.cursor ? rows.findIndex(t => t.id === args.cursor) + 1 : 0;
      if (args.cursor && !start) return yield* invalid;
      const page = rows.slice(start, start + limit);
      return { leads: yield* Effect.forEach(page, t => summary(t)), nextCursor: start + limit < rows.length ? page.at(-1)?.id : null };
    }
    const threadId = ThreadId.make(String(args.leadId));
    const target = (yield* inventory([threadId])).find(t => t.id === threadId);
    if (!target) return yield* invalid;
    if (name === "read_lead") {
      const records = yield* threads.getThreadRecords(threadId, ["messages", "runtimeRequests", "turnItems"], { turnItemTypes: ["user_input_request"] });
      const messages = records.messages.filter(m => (!args.runId || m.runId === args.runId) && m.role !== "system" && !m.notification && !m.workflowScript && !m.idleCompaction && !m.delegatedCompletion)
        .slice(-limit).map(m => ({ role: m.role, runId: m.runId, text: safe(m.text, Math.min(4000, Math.floor(24000 / limit))) }));
      const pending = records.runtimeRequests.filter(r => r.status === "pending" && r.responseCapability.type !== "not_resumable" && r.kind !== "auth_refresh" && r.kind !== "dynamic_tool_call")
        .slice(0, 10).map(r => ({ requestId: r.id, kind: r.kind, questions: records.turnItems.flatMap(item => item.type === "user_input_request" && item.requestId === r.id ? item.questions.slice(0, 5).map(q => safe(q.question, 400)) : []) }));
      return { ...yield* summary(target), messages, pending, finalReport: messages.findLast(m => m.role === "assistant")?.text ?? null };
    }
    if (name === "follow_lead" || name === "unfollow_lead") {
      const watching = name === "follow_lead";
      yield* queue.watch(id, threadId, watching);
      return { leadId: threadId, watching };
    }
    const records = yield* threads.getThreadRecords(threadId, ["runs"]);
    const active = latestActiveRun(records);
    const base = { commandId, threadId, projectId: target.projectId };
    if (name === "stop_lead") {
      const run = records.runs.find(r => r.id === args.runId);
      if (run?.status === "queued") return yield* invalid;
      if (run && isTerminalRunStatus(run.status)) return { status: "already_terminal" };
      if (!active || run?.id !== active.id) return { status: "stale" };
      const result = yield* threads.interruptThread({ ...base, runId: active.id });
      return { status: result.type === "interrupt_requested" ? "requested" : result.type === "already_terminal" ? "already_terminal" : "stale" };
    }
    if (name !== "send_to_lead") return yield* invalid;
    const message = { ...author, threadId, commandId, messageId, text: String(args.text), attachments: [] };
    if (args.mode !== "steer") {
      const result = yield* threads.sendToThread({ ...message, projectId: target.projectId, mode: "queue" });
      return { runId: result.run.id, disposition: result.delivery };
    }
    // sendToThread(steer) chooses the newest turn again. Pin the exact target in the command instead.
    if (!active || active.id !== args.targetRunId || target.archivedAt !== null) return yield* invalid;
    yield* threads.dispatch({ ...message, type: "message.dispatch", dispatchMode: { type: "steer_active", targetRunId: active.id } });
    const accepted = yield* threads.getThreadRecords(threadId, ["messages", "turnItems"], { messageIds: [messageId], turnItemTypes: ["user_message"] });
    const item = accepted.turnItems.find(t => t.type === "user_message" && t.messageId === messageId);
    const runId = accepted.messages.find(m => m.id === messageId)?.runId;
    if (!runId) return yield* invalid;
    return { runId, disposition: item?.type !== "user_message" || item.inputIntent === "queued_turn" ? "queued" : item.inputIntent === "turn_start" ? "started" : "steered" };
  });
  return { call, followed };
});
