import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  buildSubagentModelSelection,
  classifyPiAssistantMessagePhases,
  createRubatoAdapterExtensions,
  extractTodoPlanSteps,
  parseApplyPatchToFileChange,
  parseRubatoSubagentRecord,
} from "./rubatoExtensions.ts";

describe("rubatoExtensions", () => {
  it("converts apply_patch update/add/delete/move into file_change with unified diff", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/app.ts",
      "@@ function boot",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "*** Add File: src/new.ts",
      "+export const ok = true;",
      "*** Delete File: src/old.ts",
      "*** Update File: src/from.ts",
      "*** Move to: src/to.ts",
      "@@",
      "-old",
      "+new",
      "*** End Patch",
    ].join("\n");
    const parsed = parseApplyPatchToFileChange({ input: patch }, false, "");
    expect(parsed).not.toBeNull();
    expect(parsed!.fileName).toBe("src/app.ts");
    expect(parsed!.changes).toEqual([
      { operation: "update", path: "src/app.ts" },
      { operation: "add", path: "src/new.ts" },
      { operation: "delete", path: "src/old.ts" },
      { operation: "update", path: "src/to.ts", oldPath: "src/from.ts" },
    ]);
    expect(parsed!.diffStr).toContain("diff --git a/src/app.ts b/src/app.ts");
    expect(parsed!.diffStr).toContain("@@ -1,2 +1,2 @@ function boot");
    expect(parsed!.diffStr).toContain("--- /dev/null");
    expect(parsed!.diffStr).toContain("+++ b/src/new.ts");
  });

  it("maps todo details.phases into OrchestrationV2PlanStep[] and drops abandoned tasks", () => {
    const steps = extractTodoPlanSteps({
      details: {
        phases: [
          {
            name: "Phase 1",
            tasks: [
              { content: "Inspect adapter", status: "completed" },
              { content: "Patch bridge", status: "in_progress" },
              { content: "Skip me", status: "abandoned" },
            ],
          },
          {
            name: "Phase 2",
            tasks: [{ content: "Run tests", status: "pending" }],
          },
        ],
      },
    });
    expect(steps).toEqual([
      { id: "todo:0", text: "[Phase 1] Inspect adapter", status: "completed" },
      { id: "todo:1", text: "[Phase 1] Patch bridge", status: "running" },
      { id: "todo:2", text: "[Phase 2] Run tests", status: "pending" },
    ]);
  });

  it("builds subagent modelSelection preserving model and reasoningEffort", () => {
    const instanceId = ProviderInstanceId.make("rubato");
    const sel = buildSubagentModelSelection(
      instanceId,
      { instanceId, model: "anthropic/claude-opus-5-5", options: [{ id: "reasoningEffort", value: "low" }] },
      "agy/gemini-4-neon",
      "high",
    );
    expect(sel).toEqual({
      instanceId,
      model: "agy/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });

  it.effect("projects rubato_subagent into app_thread.created, subagent card, child transcript, and background state", () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("rubato-pi");
      const instanceId = ProviderInstanceId.make("rubato");
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const emitted: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      const now = yield* DateTime.now;
      const parentThreadId = ThreadId.make("thread:parent");
      const parentProviderThreadId = ProviderThreadId.make("pthread:parent");
      const parentThread = {
        id: parentThreadId,
        projectId: ProjectId.make("proj:1"),
        title: "Parent thread",
        titleRegeneration: null,
        titleRenamed: false,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "anthropic/claude-opus-5-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: parentProviderThreadId,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: parentThreadId,
        },
        forkedFrom: null,
        linkedPullRequest: null,
        pullRequests: [],
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        autoSettleDisabledAt: null,
        guestShare: null,
        lastVisitedAt: null,
        deletedAt: null,
      } as unknown as OrchestrationV2AppThread;
      const parentProviderThread = {
        id: parentProviderThreadId,
        appThreadId: parentThreadId,
        ownerNodeId: null,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        nativeThreadRef: { driver, nativeId: "sess-1", strength: "strong" as const },
        nativeConversationHeadRef: null,
        status: "active" as const,
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      } satisfies OrchestrationV2ProviderThread;

      let ord = 1;
      const ext = createRubatoAdapterExtensions({
        driver,
        instanceId,
        idAllocator,
        providerRef: (nativeId, strength = "strong") => ({ driver, nativeId, strength }),
        emit: (event) => Effect.sync(() => { emitted.push(event); }),
        getActiveTurnContext: () => ({
          appThread: parentThread,
          threadId: parentThreadId,
          runId: RunId.make("run:1"),
          rootNodeId: NodeId.make("node:root"),
          providerThread: parentProviderThread,
          providerTurnId: ProviderTurnId.make("pturn:1"),
          modelSelection: { instanceId, model: "anthropic/claude-opus-5-5" },
          nextOrdinal: () => ord++,
        }),
      });

      expect(ext.hasActiveSubagents()).toBe(false);
      expect(parseRubatoSubagentRecord({ type: "rubato_subagent", taskId: "st_1", memberName: "verifier", label: "Check build", status: "running" })?.title).toBe("verifier — Check build");

      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_1",
        memberName: "verifier",
        label: "Check build",
        model: "agy/gemini-4-neon",
        effort: "medium",
        status: "running",
        progress: "Running tests",
      });
      expect(ext.hasActiveSubagents()).toBe(true);
      const created = emitted.find((e) => e.type === "app_thread.created");
      expect(created).toBeDefined();
      const subagentItem = emitted.find((e) => e.type === "turn_item.updated" && e.turnItem.type === "subagent");
      expect(subagentItem).toBeDefined();
      if (subagentItem?.type === "turn_item.updated" && subagentItem.turnItem.type === "subagent") {
        expect(subagentItem.turnItem.childThreadId).not.toBeNull();
        expect(subagentItem.turnItem.status).toBe("running");
      }

      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_1",
        memberName: "verifier",
        label: "Check build",
        status: "completed",
        result: "All green!",
        transcript: [
          { kind: "user", id: "u1", text: "Check build please" },
          { kind: "tool", id: "t1", toolName: "bash", input: { command: "pnpm test" }, output: "ok" },
          { kind: "assistant", id: "a1", text: "All green!" },
        ],
      });
      expect(ext.hasActiveSubagents()).toBe(false);
      const assistantMessages = emitted.filter(
        (e) => e.type === "message.updated" && e.message.role === "assistant",
      );
      expect(assistantMessages.length).toBeGreaterThanOrEqual(1);

      // A live team member that rests (idle) keeps hasActiveSubagents true until settled.
      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_team_member",
        memberName: "updater-owner",
        workflowName: "rubato-updater",
        parentAgentId: "call_team",
        label: "Implement fix",
        status: "idle",
      });
      expect(ext.hasActiveSubagents()).toBe(true);
      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_team_member",
        memberName: "updater-owner",
        workflowName: "rubato-updater",
        parentAgentId: "call_team",
        label: "Implement fix",
        status: "completed",
      });
      expect(ext.hasActiveSubagents()).toBe(false);

      // Todo plan projection & superseding
      yield* ext.handleTodoRecord({
        type: "rubato_todo",
        toolCallId: "tc_1",
        result: { details: { phases: [{ name: "Tasks", tasks: [{ content: "Step 1", status: "in_progress" }] }] } },
      });
      yield* ext.handleTodoRecord({
        type: "rubato_todo",
        toolCallId: "tc_2",
        result: { details: { phases: [{ name: "Tasks", tasks: [{ content: "Step 1", status: "completed" }] }] } },
      });
      const plans = emitted.filter((e) => e.type === "plan.updated");
      expect(plans.length).toBe(3); // active, superseded, completed
    }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)))),
  );

  it.effect("does not duplicate subagent final assistant text when transcript arrives after result fallback", () =>
    Effect.gen(function* () {
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const emitted: Array<any> = [];
      const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
      const driver = "rubato-pi" as const;
      const instanceId = ProviderInstanceId.make("rubato");
      const parentThreadId = ThreadId.make("thread:parent-late");
      const parentThread = {
        id: parentThreadId,
        projectId: ProjectId.make("project:1"),
        title: "Parent",
        lineage: { rootThreadId: parentThreadId, parentThreadId: null, relationshipToParent: "root" as const },
        modelSelection: { instanceId, model: "anthropic/claude-opus-5-5" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurn: null,
        activeProviderThreadId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      const parentProviderThread = {
        id: ProviderThreadId.make("pthread:parent-late"),
        threadId: parentThreadId,
        providerInstanceId: instanceId,
        providerSessionId: null,
        nativeThreadRef: { driver, nativeId: "sess-late", strength: "strong" as const },
        nativeConversationHeadRef: null,
        status: "active" as const,
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      let ord = 1;
      const ext = createRubatoAdapterExtensions({
        driver,
        instanceId,
        idAllocator,
        providerRef: (nativeId, strength = "strong") => ({ driver, nativeId, strength }),
        emit: (event) => Effect.sync(() => { emitted.push(event); }),
        getActiveTurnContext: () => ({
          appThread: parentThread,
          threadId: parentThreadId,
          runId: RunId.make("run:late"),
          rootNodeId: NodeId.make("node:root-late"),
          providerThread: parentProviderThread,
          providerTurnId: ProviderTurnId.make("pturn:late"),
          modelSelection: { instanceId, model: "anthropic/claude-opus-5-5" },
          nextOrdinal: () => ord++,
        }),
      });

      // 1. Completion arrives with result text before transcript
      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_late_transcript",
        label: "Worker",
        prompt: "Do work",
        status: "completed",
        result: "Done cleanly.",
      });
      // 2. Transcript arrives later carrying the exact same assistant text
      yield* ext.handleSubagentRecord({
        type: "rubato_subagent",
        taskId: "st_late_transcript",
        label: "Worker",
        prompt: "Do work",
        status: "completed",
        result: "Done cleanly.",
        transcript: [
          { kind: "user", id: "u1", text: "Do work" },
          { kind: "assistant", id: "a_early", text: "Done cleanly." },
          { kind: "assistant", id: "a_mid", text: "Follow-up details." },
          { kind: "assistant", id: "a_late", text: "Done cleanly." },
        ],
      });

      const assistantMessages = emitted.filter(
        (e) => e.type === "message.updated" && e.message.role === "assistant",
      );
      // Fallback + early "Done cleanly." + "Follow-up details." stay; only terminal "a_late" is deduplicated.
      expect(assistantMessages.map((e) => e.message.text)).toEqual([
        "Done cleanly.",
        "Done cleanly.",
        "Follow-up details.",
      ]);
    }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)))),
  );
});

describe("classifyPiAssistantMessagePhases", () => {
  it("marks native Pi toolUse messages as commentary and stop/length messages as final_answer", () => {
    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "checking" },
          { type: "text", text: "Let me check." },
          { type: "toolCall", id: "tc_1", name: "bash", arguments: {} },
        ],
      }),
    ).toEqual(new Map([[1, "commentary"]]));

    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "done" },
          { type: "text", text: "Here is the final report." },
        ],
      }),
    ).toEqual(new Map([[1, "final_answer"]]));
  });

  it("marks AGY ACP text blocks before the last toolCall as commentary and trailing text as final_answer", () => {
    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "plan" },
          { type: "text", text: "Starting implementation." },
          { type: "toolCall", id: "agy-1", name: "read", arguments: {} },
          { type: "text", text: "Typecheck passed, writing memory." },
          { type: "toolCall", id: "agy-2", name: "notes_write_file", arguments: {} },
          { type: "thinking", thinking: "summarize" },
          { type: "text", text: "Full 3,000-char final answer." },
        ],
      }),
    ).toEqual(
      new Map([
        [1, "commentary"],
        [3, "commentary"],
        [6, "final_answer"],
      ]),
    );
  });

  it("honors explicit textSignature commentary and leaves error/aborted messages untagged", () => {
    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "stop",
        content: [
          {
            type: "text",
            text: "Working on it",
            textSignature: JSON.stringify({ id: "msg_1", phase: "commentary" }),
          },
        ],
      }),
    ).toEqual(new Map([[0, "commentary"]]));

    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "error",
        content: [{ type: "text", text: "partial" }],
      }),
    ).toEqual(new Map());

    expect(
      classifyPiAssistantMessagePhases({
        role: "assistant",
        stopReason: "aborted",
        content: [{ type: "text", text: "stopped" }],
      }),
    ).toEqual(new Map());
  });

  it("falls back to streamed content indices when message_end omits content", () => {
    expect(
      classifyPiAssistantMessagePhases({ role: "assistant", stopReason: "stop" }, [1, 4]),
    ).toEqual(
      new Map([
        [1, "commentary"],
        [4, "final_answer"],
      ]),
    );
    expect(
      classifyPiAssistantMessagePhases({ role: "assistant", stopReason: "toolUse" }, [0]),
    ).toEqual(new Map([[0, "commentary"]]));
  });
});
