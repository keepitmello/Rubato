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
      '        const override = options.idleTimeoutMs ?? runtime.idleTimeoutMs;',
      `        const override =
          options.idleTimeoutMs ??
          runtime.idleTimeoutMs ??
          (runtime.driver === "antigravity" ? resolveAgyIdleTimeoutMs() : undefined);`,
      'replace',
    ],
    [
      `          const hasPendingRuntimeWork =
            probedRuntime.hasPendingBackgroundWork === undefined`,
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
            return "retry";
          }
          const hasPendingRuntimeWork =
            probedRuntime.hasPendingBackgroundWork === undefined`,
      'replace',
    ],
    [
      `          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleFiber: input.idleFiber,
          }).pipe(`,
      `          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleFiber: input.idleFiber,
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
            // The session has left the live map, so a Stop here would leave its process running.
            Effect.uninterruptible,
          );`,
      `            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
            // The session has left the live map, so a Stop here would leave its process running.
            Effect.uninterruptible,
          );
          // If keepIf deferred release due to a last-moment approval request, re-arm the idle
          // check so the session still sleeps once that request finishes without another turn.
          const remaining = (yield* Ref.get(sessions)).get(key);
          if (
            remaining !== undefined &&
            remaining.runtime === probedRuntime &&
            remaining.busyTurns.size === 0 &&
            remaining.idleFiber === input.idleFiber
          ) {
            return "retry";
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
      `        const sessionHasPendingBackgroundWork = Effect.gen(function* () {
          const active = yield* Ref.get(activeTurn);
          const activeForegroundTurn = active !== null && !active.finalized;
          // An active non-finalized turn's own prompt is foreground work, not background work;
          // prompts that outlive their turn (or belong to another turn) still hold the session.
          for (const owner of pendingWirePrompts.values()) {
            if (owner !== active || owner.finalized) return true;
          }`,
      `        const sessionHasPendingBackgroundWork = Effect.gen(function* () {
          const active = yield* Ref.get(activeTurn);
          const activeForegroundTurn = active !== null && !active.finalized;
          // An active non-finalized turn's own prompt is foreground work, not background work;
          // prompts that outlive their turn (or belong to another turn) still hold the session.
          for (const owner of pendingWirePrompts.values()) {
            if (owner !== active || owner.finalized) return true;
          }
          if (
            flavor.hasExtraPendingBackgroundWork !== undefined &&
            (yield* flavor
              .hasExtraPendingBackgroundWork(input.threadId)
              .pipe(Effect.catchCause(() => Effect.succeed(true))))
          ) {
            return true;
          }`,
      'replace',
    ],
    [
      `          if (
            followsAgentWorkState &&
            ((agentWork?.state === "running" && !activeForegroundTurn) ||
              agentWork?.state === "requires_action" ||
              agentRequests.size > 0)
          )
            return true;`,
      `          if ((followsAgentWorkState || flavor.wakeOnDetachedRequest) && agentRequests.size > 0)
            return true;
          if (
            followsAgentWorkState &&
            ((agentWork?.state === "running" && !activeForegroundTurn) ||
              agentWork?.state === "requires_action")
          )
            return true;`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts': [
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
      'it.effect("ProviderSessionManagerV2 releases sessions when their provider instance retires", () =>\n',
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
        '      const requestId = yield* idAllocator.allocate.runtimeRequest({',
        '        driver: CODEX_DRIVER,',
        '        nativeRequestId: "pending-approval",',
        '      });',
        '      const nodeId = idAllocator.derive.approvalNode({ requestId });',
        '      const node = {',
        '        id: nodeId,',
        '        threadId,',
        '        runId: null,',
        '        parentNodeId: null,',
        '        rootNodeId: nodeId,',
        '        kind: "approval_request" as const,',
        '        status: "waiting" as const,',
        '        countsForRun: false,',
        '        providerThreadId: providerThread.id,',
        '        providerTurnId: null,',
        '        nativeItemRef: null,',
        '        runtimeRequestId: requestId,',
        '        checkpointScopeId: null,',
        '        startedAt: now,',
        '        completedAt: null,',
        '      };',
        '      const request = {',
        '        id: requestId,',
        '        nodeId,',
        '        providerTurnId: null,',
        '        nativeRequestRef: {',
        '          driver: CODEX_DRIVER,',
        '          nativeId: "pending-approval",',
        '          strength: "strong" as const,',
        '        },',
        '        kind: "command" as const,',
        '        status: "pending" as const,',
        '        responseCapability: {',
        '          type: "live" as const,',
        '          providerSessionId,',
        '        },',
        '        createdAt: now,',
        '        resolvedAt: null,',
        '      };',
        '      const runtimeRequestEvent = {',
        '        id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),',
        '        type: "runtime-request.updated" as const,',
        '        threadId,',
        '        nodeId,',
        '        driver: CODEX_DRIVER,',
        '        occurredAt: now,',
        '        payload: request,',
        '      };',
        '      yield* eventSink.write({',
        '        events: [',
        '          {',
        '            id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),',
        '            type: "node.updated" as const,',
        '            threadId,',
        '            nodeId,',
        '            driver: CODEX_DRIVER,',
        '            occurredAt: now,',
        '            payload: node,',
        '          },',
        '          runtimeRequestEvent,',
        '        ],',
        '      });',
        '      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });',
        '',
        '      // Pending approval blocks idle release past the idle timeout.',
        '      yield* TestClock.adjust("2 seconds");',
        '      yield* Effect.yieldNow;',
        '      assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));',
        '      assert.equal((yield* Ref.get(state)).closeCount, 0);',
        '',
        '      // Once resolved, the session releases cleanly on the next idle window.',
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
  'apps/server/src/orchestration-v2/Adapters/AcpAdapter.test.ts': [
    [
      '  it.effect("retains finalized ACP prompts until every wire call settles", () =>\n',
      [
        '  it.effect("reports pending background work from flavor.hasExtraPendingBackgroundWork", () =>',
        '    Effect.gen(function* () {',
        '      let extraPending = true;',
        '      const acp = yield* openAcpHarness({',
        '        instanceId: ProviderInstanceId.make("acp-extra-pending-work"),',
        '        threadId: ThreadId.make("thread-extra-pending-work"),',
        '        ensureThread: false,',
        '        flavor: { hasExtraPendingBackgroundWork: () => Effect.sync(() => extraPending) },',
        '      });',
        '      const runtime = acp.harness.session;',
        '      assert.isDefined(runtime.hasPendingBackgroundWork);',
        '      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);',
        '      extraPending = false;',
        '      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);',
        '    }).pipe(Effect.scoped, Effect.provide(layerTest)),',
        '  );',
        '',
        '',
      ].join('\n'),
    ],
  ],
};
