import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
      const emitted: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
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
    }).pipe(Effect.provide(IdAllocator.layer)),
  );
});
