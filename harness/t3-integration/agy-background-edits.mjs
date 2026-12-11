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
      '{ prompt: steerPrompt },',
      `{ prompt: steerPrompt,
                              ...(!flavor.rubatoBackgroundOrigin ? {} : { _meta: { rubato: {
                                backgroundOrigin: { threadId: turnInput.threadId, runId: turnInput.runId },
                              } } }),
                            },`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts': [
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
      '        prompt: (payload, promptOptions) =>\n          Effect.sync(reads.reset).pipe(Effect.andThen(runtime.prompt(payload, promptOptions))),\n',
      '        prompt: (payload, promptOptions) =>\n          Effect.sync(reads.reset).pipe(Effect.andThen(runtime.prompt(applyRubatoSessionPrompt(payload), promptOptions))),\n',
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
      '      profileDirectory,\n      onSessionStarted: (started, cwd, session) =>',
      '      profileDirectory,\n      rubatoApprovalBridge: localAgyUsesApprovalBridge(environment),\n      onSessionStarted: (started, cwd, session) =>',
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
      'import { threadIssueKeysEqual } from "@t3tools/contracts";',
      'import { backgroundOriginOpen } from "../provider/RubatoBackgroundNotice.ts";\n',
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
  ],
  'apps/server/src/orchestration-v2/Adapters/AcpAdapterV2.test.ts': [
    [
      '  it.effect("quarantines callbacks from a failed rollback replacement before retrying", () =>\n',
      `  it.effect("binds background reports to the exact app run only for the local AGY approval bridge", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const mockAgentPath = yield* bundledMockAgentPath;
      for (const native of [false, true]) {
        const instanceId = ProviderInstanceId.make("acp-background-" + native);
        const captured: Array<unknown> = [];
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath,
              wrapRuntime: (runtime) => ({ ...runtime, prompt: (payload, options) =>
                Effect.sync(() => { captured.push(payload._meta); }).pipe(Effect.andThen(runtime.prompt(payload, options))),
              }),
            }),
            ...(native ? { rubatoBackgroundOrigin: true } : {}),
          },
          selfInvocation: yield* resolveSelfInvocation(),
        });
        const threadId = ThreadId.make("thread-background-" + native);
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access", interactionMode: "default", cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({ threadId,
          providerSessionId: ProviderSessionId.make("session-background-" + native), modelSelection, runtimePolicy });
        const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
        const input = makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy,
          now: yield* DateTime.now, ordinal: 1 });
        yield* runtime.startTurn(input);
        yield* runtime.events.pipe(Stream.filter(event => event.type === "turn.terminal"), Stream.runHead);
        assert.deepEqual(captured, [native
          ? { rubato: { backgroundOrigin: { threadId, runId: input.runId } } } : undefined]);
      }
    }).pipe(Effect.provide(layerTest)),
  );

`,
    ],
  ],
};
