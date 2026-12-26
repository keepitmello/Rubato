// Background session-link work returns through the app's normal message queue, not a
// hidden ACP prompt. The origin comes from the active app run and is stripped by the
// local approval bridge before AGY sees its prompt.
export const agyBackgroundOverlays = [
  'apps/server/src/provider/RubatoSessionPrompt.ts',
  'apps/server/src/provider/RubatoBackgroundNotice.ts',
  'apps/server/src/provider/RubatoBackgroundNotice.test.ts',
];

export const agyBackgroundEdits = {
  'packages/provider-acp/src/server/adapter.ts': [
    [
      `  /**\n   * Compacts with the agent's own request, for agents that answer a \`/compact\` prompt as chat.`,
      `  /** Rubato: attach \`_meta.rubato.backgroundOrigin\` on \`session/prompt\` for the local approval bridge. */
  readonly rubatoBackgroundOrigin?: boolean;
  /**
   * Compacts with the agent's own request, for agents that answer a \`/compact\` prompt as chat.`,
      'replace',
    ],
    [
      '() => runtime.prompt({ prompt: promptParts!.prompt }, promptOptions)',
      `() => runtime.prompt({ prompt: promptParts!.prompt,
                        ...(!flavor.rubatoBackgroundOrigin ? {} : { _meta: { rubato: {
                          backgroundOrigin: { threadId: turnInput.threadId, runId: turnInput.runId },
                        } } }),
                      }, promptOptions)`,
      'replace',
    ],
    [
      `                          runPromptAttempt({
                            prompt: steerPrompt,
                            ...(steerMeta === undefined ? {} : { _meta: steerMeta }),
                          }).pipe(`,
      `                          runPromptAttempt({
                            prompt: steerPrompt,
                            ...(steerMeta === undefined && !flavor.rubatoBackgroundOrigin
                              ? {}
                              : {
                                  _meta: {
                                    ...(steerMeta ?? {}),
                                    ...(!flavor.rubatoBackgroundOrigin
                                      ? {}
                                      : {
                                          rubato: {
                                            backgroundOrigin: {
                                              threadId: turnInput.threadId,
                                              runId: turnInput.runId,
                                            },
                                          },
                                        }),
                                  },
                                }),
                          }).pipe(`,
      'replace',
    ],
    [
      '                              () => runPromptAttempt({ prompt: steerPrompt }),',
      `                              () =>
                                runPromptAttempt({
                                  prompt: steerPrompt,
                                  ...(!flavor.rubatoBackgroundOrigin
                                    ? {}
                                    : {
                                        _meta: {
                                          rubato: {
                                            backgroundOrigin: {
                                              threadId: turnInput.threadId,
                                              runId: turnInput.runId,
                                            },
                                          },
                                        },
                                      }),
                                }),`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts': [
    [
      'import { readAntigravityClientTextFile } from "../../provider/acp/AntigravityClientFiles.ts";\n',
      'import { readAntigravityClientTextFile } from "../../provider/acp/AntigravityClientFiles.ts";\nimport { applyRubatoSessionPrompt } from "../../provider/RubatoBackgroundNotice.ts";\n',
      'replace',
    ],
    [
      '  readonly profileDirectory?: string;\n}\n',
      '  readonly profileDirectory?: string;\n  readonly rubatoApprovalBridge?: boolean;\n}\n',
      'replace',
    ],
    [
      '      const prompt: typeof runtime.prompt = (...args) =>\n        runtime.prompt(...args).pipe(\n',
      '      const prompt: typeof runtime.prompt = (payload, promptOptions) =>\n        runtime.prompt(applyRubatoSessionPrompt(payload), promptOptions).pipe(\n',
      'replace',
    ],
    [
      '    makeRuntime,\n    buildAttachmentPrompt:',
      '    ...(options.rubatoApprovalBridge === true ? { rubatoBackgroundOrigin: true } : {}),\n    makeRuntime,\n    buildAttachmentPrompt:',
      'replace',
    ],
  ],
  'apps/server/src/provider/Drivers/AntigravityDriver.ts': [
    [
      '          profileDirectory,\n          onSessionStarted: (started, cwd, session) =>',
      '          profileDirectory,\n          rubatoApprovalBridge: localAgyUsesApprovalBridge(environment),\n          onSessionStarted: (started, cwd, session) =>',
      'replace',
    ],
  ],
  'packages/contracts/src/orchestrationV2.ts': [
    [
      'export const OrchestrationV2AppThread = Schema.Struct({\n',
      `export const OrchestrationV2AppThread = Schema.Struct({
  /** Stop also retires reports from work handed off by already-completed runs. */
  backgroundStoppedThroughRunOrdinal: Schema.optional(NonNegativeInt),
`,
      'replace',
    ],
    [
      '    type: Schema.Literal("message.dispatch"),\n    notification: Schema.optional(OrchestrationV2Notification),',
      `    type: Schema.Literal("message.dispatch"),
    /** A background report may resume only work the person has not stopped or rolled back. */
    backgroundOriginRunId: Schema.optional(RunId),
    notification: Schema.optional(OrchestrationV2Notification),`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Orchestrator.ts': [
    [
      '    let { thread } = input.projection;\n    let recovery = thread.limitRecovery;',
      `    let { thread } = input.projection;
    const stoppedThrough = Math.max(0, ...runs.map(run => run.ordinal));
    if (stoppedThrough > (thread.backgroundStoppedThroughRunOrdinal ?? 0)) {
      thread = { ...thread, backgroundStoppedThroughRunOrdinal: stoppedThrough, updatedAt: input.now };
      yield* emitEvent({ type: "thread.metadata-updated", threadId: thread.id,
        occurredAt: input.now, payload: thread });
    }
    let recovery = thread.limitRecovery;`,
      'replace',
    ],
    [
      'import { threadIssueKeysEqual } from "@t3tools/contracts/issue";',
      'import { backgroundOriginOpen, coalesceQueuedBackgroundNotices } from "../provider/RubatoBackgroundNotice.ts";\n',
    ],
    [
      '          isUnobservedAcknowledgement(command) ||\n',
      `          // A report whose originating work was stopped is successfully retired.
          (command.type === "message.dispatch" && command.backgroundOriginRunId !== undefined) ||
`,
    ],
    [
      `      case "message.dispatch": {
        const thread = yield* refuseNativeSubagentMessage(command);`,
      `      case "message.dispatch": {
        const thread = yield* refuseNativeSubagentMessage(command);
        // Under the command's thread lock: a Stop or rollback cannot slip between this
        // check and creating the wake. A suppressed delivery still gets its receipt.
        if (command.backgroundOriginRunId !== undefined) {
          const { runs } = yield* projectionStore.getThreadRecords(command.threadId, ["runs"])
            .pipe(mapDispatchError(command));
          if (!backgroundOriginOpen(thread, runs, command.backgroundOriginRunId)) break;
        }`,
      'replace',
    ],
    [
      `      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === storedQueuedRun.userMessageId,
      );`,
      `      // Rubato: queuedMessage lookup moved below background notice coalescing (agy-background-edits.mjs).`,
      'replace',
    ],
    [
      `      // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.`,
      `      // Coalesce consecutive Rubato background notices only after all hold checks pass so held queues stay individually retractable.
      const coalescedBackground =
        options?.queuedRunId !== undefined
          ? undefined
          : coalesceQueuedBackgroundNotices(projection, storedQueuedRun, queuedRunsInDeliveryOrder(projection));
      if (coalescedBackground !== undefined) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents([
          {
            type: "message.updated",
            threadId,
            runId: storedQueuedRun.id,
            ...(storedQueuedRun.rootNodeId === null ? {} : { nodeId: storedQueuedRun.rootNodeId }),
            providerInstanceId: storedQueuedRun.providerInstanceId,
            occurredAt: now,
            payload: { ...coalescedBackground.updatedMessage, updatedAt: now },
          },
          ...coalescedBackground.absorbedRuns.flatMap((extraRun) =>
            queuedRunCancellationEvents(projection, extraRun, now),
          ),
        ]);
        const runId = storedQueuedRun.id;
        projection = yield* readCommandProjection(threadId, recentRuns);
        const refreshedRun = projection.runs.find((run) => run.id === runId);
        if (refreshedRun === undefined) {
          return;
        }
        storedQueuedRun = refreshedRun;
      }
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === storedQueuedRun.userMessageId,
      );
      // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AcpAdapter.test.ts': [
    [
      '  it.effect("retains finalized ACP prompts until every wire call settles", () =>\n',
      `  it.effect("binds background reports to the exact app run only for the local AGY approval bridge", () =>
    Effect.gen(function* () {
      for (const native of [false, true]) {
        const captured: Array<unknown> = [];
        const acp = yield* openAcpHarness({
          instanceId: ProviderInstanceId.make("acp-background-" + native),
          threadId: ThreadId.make("thread-background-" + native),
          flavor: { ...(native ? { rubatoBackgroundOrigin: true } : {}) },
          runtime: {
            onPrompt: (payload) => {
              captured.push(payload._meta);
              return Effect.succeed(END_TURN);
            },
          },
        });
        const { turn } = yield* acp.thread.turn("hello");
        assert.deepEqual(captured, [native
          ? { rubato: { backgroundOrigin: { threadId: acp.threadId, runId: turn.runId } } } : undefined]);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

`,
    ],
  ],
};
