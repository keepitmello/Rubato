// Idle auto-sleep for ordinary AGY ACP threads (RubatoAgyIdle.ts).
//
// T3's ProviderSessionManager already releases idle provider sessions after an idle timeout and
// AcpAdapterV2 resumes them via `session/resume` on the next turn. For AGY threads we add:
//   1. Configurable idle timeout via `RUBATO_AGY_IDLE_TIMEOUT_MS` (default 30 minutes).
//   2. Pending-approval / elicitation protection in ProviderSessionManager `releaseIfStillIdle`
//      and AcpAdapterV2 `sessionHasPendingBackgroundWork` (`wakeOnDetachedRequest`).
//   3. Rubato MCP background-work protection (`hasRubatoAgyPendingWorkEffect`) so running
//      subagents, teams, background bash/monitor, detached eval, or deep_research block sleep.
export const agyIdleOverlays = [
  'apps/server/src/provider/RubatoAgyIdle.ts',
  'apps/server/src/provider/RubatoAgyIdle.test.ts',
];

export const agyIdleEdits = {
  'apps/server/src/orchestration-v2/ProviderSessionManager.ts': [
    [
      'import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";\n',
      'import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";\nimport { resolveAgyIdleTimeoutMs } from "../provider/RubatoAgyIdle.ts";\n',
      'replace',
    ],
    [
      `      const idleTimeoutFor = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
        Math.max(
          1,
          options.idleTimeoutMs ??
            (runtime.providerSession.capabilities.turns.supportsNativeResume === true
              ? DEFAULT_IDLE_TIMEOUT_MS
              : NO_NATIVE_RESUME_IDLE_TIMEOUT_MS),
        );`,
      `      const idleTimeoutFor = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
        Math.max(
          1,
          options.idleTimeoutMs ??
            runtime.idleTimeoutMs?.() ??
            (runtime.driver === "antigravity"
              ? resolveAgyIdleTimeoutMs()
              : runtime.providerSession.capabilities.turns.supportsNativeResume === true
                ? DEFAULT_IDLE_TIMEOUT_MS
                : NO_NATIVE_RESUME_IDLE_TIMEOUT_MS),
        );`,
      'replace',
    ],
    [
      `          const hasPendingWork =
            (probedRuntime.hasPendingBackgroundWork === undefined`,
      `          // Rubato: never evict a session while an approval or elicitation request is pending.
          const hasPendingRuntimeRequests = Effect.forEach(entry.attachedThreadIds, (threadId) =>
            projectionStore.getThreadRecords(threadId, ["runtimeRequests"], {
              runtimeRequestStatuses: ["pending"],
            }),
          ).pipe(
            Effect.map((projections) =>
              projections.some((projection) =>
                projection.runtimeRequests.some(
                  (request) =>
                    request.responseCapability.type === "live" &&
                    request.responseCapability.providerSessionId === input.providerSessionId,
                ),
              ),
            ),
            Effect.orElseSucceed(() => true),
          );
          if (yield* hasPendingRuntimeRequests) {
            yield* Effect.sleep(Duration.millis(idleTimeoutFor(probedRuntime)));
            return yield* releaseIfStillIdle(input);
          }
          const hasPendingWork =
            (probedRuntime.hasPendingBackgroundWork === undefined`,
      'replace',
    ],
    [
      `          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleGeneration: input.generation,
          }).pipe(`,
      `          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleGeneration: input.generation,
            keepIf: hasPendingRuntimeRequests,
          }).pipe(`,
      'replace',
    ],
    [
      `            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
          );`,
      `            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
          );
          // If keepIf deferred release due to a last-moment approval request, re-arm the idle
          // check so the session still sleeps once that request finishes without another turn.
          const remaining = (yield* Ref.get(sessions)).get(key);
          if (
            remaining !== undefined &&
            remaining.runtime === probedRuntime &&
            remaining.busyTurns.size === 0 &&
            remaining.idleGeneration === input.generation
          ) {
            yield* Effect.sleep(Duration.millis(idleTimeoutFor(probedRuntime)));
            return yield* releaseIfStillIdle(input);
          }`,
      'replace',
    ],
  ],
  'packages/provider-acp/src/server/adapter.ts': [
    [
      '  readonly wakeOnDetachedRequest?: boolean;\n',
      '  readonly wakeOnDetachedRequest?: boolean;\n  /** Rubato: probe external MCP background work (agents/teams/bash/eval/monitor/research) before idle sleep. */\n  readonly hasExtraPendingBackgroundWork?: (threadId: ThreadId) => Effect.Effect<boolean>;\n',
      'replace',
    ],
    [
      `        const canReportBackgroundWork =
          continuationRequests !== undefined &&
          (flavor.followAgentWorkState === true || Boolean(flavor.enablePostSettleContinuation));
        const sessionHasPendingBackgroundWork = Effect.gen(function* () {
          if (!postSettleContinuationEnabled && !followsAgentWorkState) return false;`,
      `        const canReportBackgroundWork =
          flavor.hasExtraPendingBackgroundWork !== undefined ||
          (continuationRequests !== undefined &&
            (flavor.followAgentWorkState === true || Boolean(flavor.enablePostSettleContinuation)));
        const sessionHasPendingBackgroundWork = Effect.gen(function* () {
          if (
            flavor.hasExtraPendingBackgroundWork !== undefined &&
            (yield* flavor
              .hasExtraPendingBackgroundWork(input.threadId)
              .pipe(Effect.catchCause(() => Effect.succeed(true))))
          ) {
            return true;
          }
          if (!postSettleContinuationEnabled && !followsAgentWorkState) return false;`,
      'replace',
    ],
    [
      `          if (
            followsAgentWorkState &&
            (agentWork?.state === "running" ||
              agentWork?.state === "requires_action" ||
              agentRequests.size > 0)
          )
            return true;`,
      `          if ((followsAgentWorkState || flavor.wakeOnDetachedRequest) && agentRequests.size > 0)
            return true;
          if (
            followsAgentWorkState &&
            (agentWork?.state === "running" || agentWork?.state === "requires_action")
          )
            return true;`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts': [
    [
      'import { normalizeRubatoAgyToolCall } from "../../provider/RubatoAgyTools.ts";\n',
      'import { normalizeRubatoAgyToolCall } from "../../provider/RubatoAgyTools.ts";\nimport { hasRubatoAgyPendingWorkEffect } from "../../provider/RubatoAgyIdle.ts";\n',
      'replace',
    ],
    [
      '    wakeOnDetachedRequest: true,\n',
      '    wakeOnDetachedRequest: true,\n    hasExtraPendingBackgroundWork: (threadId) => hasRubatoAgyPendingWorkEffect(threadId),\n',
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/ProviderSessionManager.test.ts': [
    [
      'it.effect("ProviderSessionManagerV2 releases sessions when provider event streams fail", () =>\n',
      [
        'it.effect("ProviderSessionManagerV2 defers idle release while a live approval request is pending and releases once resolved", () =>',
        '  Effect.gen(function* () {',
        '    const state = yield* Ref.make(emptyState);',
        '    const effect = Effect.gen(function* () {',
        '      const eventSink = yield* EventSink.EventSinkV2;',
        '      const idAllocator = yield* IdAllocator.IdAllocatorV2;',
        '      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;',
        '      const now = yield* DateTime.now;',
        '      const threadId = ThreadId.make("thread-idle-pending-approval");',
        '      const providerSessionId = yield* idAllocator.allocate.providerSession({',
        '        providerInstanceId: modelSelection.instanceId,',
        '        threadId,',
        '      });',
        '      const providerThread = makeProviderThread({',
        '        idAllocator,',
        '        threadId,',
        '        providerSessionId,',
        '        now,',
        '      });',
        '      yield* eventSink.write({',
        '        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],',
        '      });',
        '      const pendingRequest = yield* makePendingRuntimeRequestEvents({',
        '        idAllocator,',
        '        threadId,',
        '        providerSessionId,',
        '        providerThread,',
        '        now,',
        '      });',
        '      yield* eventSink.write({ events: pendingRequest.events });',
        '      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });',
        '',
        '      // Pending approval blocks idle release past the idle timeout.',
        '      yield* TestClock.adjust("2 seconds");',
        '      yield* Effect.yieldNow;',
        '      assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));',
        '      assert.equal((yield* Ref.get(state)).closeCount, 0);',
        '',
        '      // Once resolved, the session releases cleanly on the next idle window.',
        '      const runtimeRequestEvent = pendingRequest.events.find(',
        '        (event) => event.type === "runtime-request.updated",',
        '      )!;',
        '      yield* eventSink.write({',
        '        events: [',
        '          {',
        '            ...runtimeRequestEvent,',
        '            id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),',
        '            payload: { ...runtimeRequestEvent.payload, status: "resolved", resolvedAt: now },',
        '          },',
        '        ],',
        '      });',
        '      yield* TestClock.adjust("1 second");',
        '      yield* Effect.yieldNow;',
        '      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));',
        '      assert.equal((yield* Ref.get(state)).closeCount, 1);',
        '    });',
        '',
        '    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000 })));',
        '  }),',
        ');',
        '',
        '',
      ].join('\n'),
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AcpAdapterV2.test.ts': [
    [
      '  it.effect("quarantines callbacks from a failed rollback replacement before retrying", () =>\n',
      [
        '  it.effect("reports pending background work from flavor.hasExtraPendingBackgroundWork", () =>',
        '    Effect.gen(function* () {',
        '      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;',
        '      const mockAgentPath = yield* bundledMockAgentPath;',
        '      let extraPending = true;',
        '      const instanceId = ProviderInstanceId.make("acp-extra-pending-work");',
        '      const adapter = yield* makeAcpAdapterV2({',
        '        instanceId,',
        '        flavor: {',
        '          driver: ACP_TEST_DRIVER,',
        '          capabilities: AcpProviderCapabilitiesV2,',
        '          makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath }),',
        '          hasExtraPendingBackgroundWork: () => Effect.sync(() => extraPending),',
        '        },',
        '        selfInvocation: yield* resolveSelfInvocation(),',
        '      });',
        '      const threadId = ThreadId.make("thread-extra-pending-work");',
        '      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({',
        '        runtimeMode: "full-access", interactionMode: "default", cwd: process.cwd(),',
        '      });',
        '      const modelSelection = { instanceId, model: "default" } as const;',
        '      const runtime = yield* adapter.openSession({',
        '        threadId,',
        '        providerSessionId: ProviderSessionId.make("session-extra-pending-work"),',
        '        modelSelection,',
        '        runtimePolicy,',
        '      });',
        '      assert.isDefined(runtime.hasPendingBackgroundWork);',
        '      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);',
        '      extraPending = false;',
        '      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);',
        '    }).pipe(Effect.provide(layerTest)),',
        '  );',
        '',
        '',
      ].join('\n'),
    ],
  ],
};
