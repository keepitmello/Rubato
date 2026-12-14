// When a provider keeps its own thread through the uncertain-delivery fallback, re-deliver
// the pending context handoffs instead of failing every turn.
//
// Upstream's recovery for an ambiguous `pending` handoff marker is "move to a fresh native
// thread": ProviderTurnStartService skips the resume, calls ensureThread with the native ref
// dropped, and lets the guard in ContextHandoffDelivery see a different native id. Rubato
// rebinds a thread to its engine session, so the same id comes back and that recovery is
// inert: the guard fires on every turn and no marker is ever cleared. Rubato's injectHistory
// is a "is this history already native?" check, so its markers only ever mean "inline text
// went with a prompt that may not have arrived" — re-delivering them is the same trade-off
// upstream already takes for text-only providers, and far cheaper than the full-thread
// summary, which would replay the whole conversation into the session that already holds it.
//
// That "same id comes back" has to be true. Upstream's adapter answers a registration without
// a native ref by opening a NEW session in the same worker (`new_session`), so the recovery
// above did not keep the session: it swapped it. Segno's room did exactly that on 2026-11-25
// after four failed turn starts: the thread was rebound to a fresh session that held only a
// summary, and the person talked to a stand-in while the real Segno kept running unseen.
// A provider that sets keepsNativeSession never opens a replacement; the registration
// answers with the session the connection is attached to.
const KEPT_NATIVE_ANCHOR = `        if (replacement === undefined) return undefined;
`;

const KEPT_NATIVE = `        if (replacement === undefined) return undefined;
        // Rubato (handoff-recovery-edits.mjs): a provider whose thread is its own
        // conversation (Rubato rebinds the thread to its engine session) returns the
        // same native thread. Nothing was replaced, so its history is still there and
        // a full-thread summary would replay it. The uncertain markers are prompts it
        // may never have read: deliver them again, as unsent, instead of failing every
        // turn on them.
        const keptNativeId = providerThread.nativeThreadRef?.nativeId;
        if (
          uncertainDelivery &&
          keptNativeId != null &&
          replacement.nativeThreadRef?.nativeId === keptNativeId
        ) {
          yield* Effect.logWarning(
            "Provider kept its native thread; re-delivering uncertain context handoffs",
            { driver: session.driver, providerThreadId: providerThread.id, runId },
          );
          effectiveHandoffs = effectiveHandoffs.map((handoff) => {
            if (
              handoff.delivery?.nativeThreadId !== keptNativeId ||
              handoff.delivery.status !== "pending"
            )
              return handoff;
            const { delivery: _uncertain, ...unsent } = handoff;
            return unsent;
          });
          return replacement;
        }
`;

export const handoffRecoveryOverlays = [
  'apps/server/src/orchestration-v2/RubatoHandoffRecovery.test.ts',
];
// Without measured usage on the provider thread, upstream charges a returning native thread
// with the UTF-8 bytes of everything the app recorded for it, tool output included. A session
// that compacts or swaps its own context (Rubato's context notes) holds far less: a gpt-6.1-sol
// session at 122k of its 500k window was charged 574k, the budget fell to zero, and every turn
// was refused before it could report the usage that would have cleared it. The session is
// asked first; the byte count stays the fallback for providers that cannot say.
const READ_CONTEXT_TOKENS_FIELD_ANCHOR = `  readonly canReuseContextUsage?: (previous: ModelSelection, next: ModelSelection) => boolean;
`;

const READ_CONTEXT_TOKENS_FIELD = `  readonly canReuseContextUsage?: (previous: ModelSelection, next: ModelSelection) => boolean;
  /**
   * Rubato (handoff-recovery-edits.mjs): tokens the native thread holds now, as the provider
   * counts them. A handoff budget asks this before it counts the app's saved transcript,
   * which overstates a session that compacts or swaps its own context.
   */
  readonly readContextTokens?: Effect.Effect<number | undefined>;
`;

const PI_READ_CONTEXT_TOKENS_ANCHOR = `        ensureThread: (threadInput) =>
`;

const PI_READ_CONTEXT_TOKENS = `        // Rubato (handoff-recovery-edits.mjs): Pi's own count, from the session stats.
        readContextTokens: DateTime.now.pipe(
          Effect.flatMap((now) =>
            request({ type: "get_session_stats" }, 2_000).pipe(
              Effect.map((stats) => tokenUsageFromStats(stats, null, undefined, now)),
              Effect.orElseSucceed(() => undefined),
            ),
          ),
          Effect.map((usage) => usage?.usedTokens),
        ),
`;

const PI_READ_CONTEXT_TOKENS_TEST_ANCHOR = `});

describe("PiRpc framing", () => {
`;

const PI_READ_CONTEXT_TOKENS_TEST = `  // Rubato: handoff-recovery-edits.mjs lets a handoff budget ask Pi what the session holds.
  piTest(
    "reads the session's context tokens from Pi's session stats",
    Effect.gen(function* () {
      const { fake, harness } = yield* openPi();
      fake.queueStats({ contextUsage: { tokens: 122_103, contextWindow: 500_000 } });
      assert.equal(yield* harness.session.readContextTokens!, 122_103);
      fake.queueStats({});
      assert.isUndefined(yield* harness.session.readContextTokens!);
    }),
  );

`;

const KEEPS_NATIVE_SESSION_FIELD_ANCHOR = `  readonly transportClosedMessage?: string;
`;

const KEEPS_NATIVE_SESSION_FIELD = `  readonly transportClosedMessage?: string;
  /**
   * Rubato (handoff-recovery-edits.mjs): the connection is attached to the thread's own
   * conversation, so a registration without a native ref answers with that session instead of
   * opening a replacement. A replacement would hold only a summary of the real conversation.
   */
  readonly keepsNativeSession?: boolean;
`;

const NEEDS_NEW_SESSION_ANCHOR = `          const needsNewSession = resumeId == null && registrationAttempted;
`;

const NEEDS_NEW_SESSION = `          // Rubato (handoff-recovery-edits.mjs): never swap the conversation the connection is on.
          const needsNewSession =
            resumeId == null && registrationAttempted && options.keepsNativeSession !== true;
`;

const KEEPS_NATIVE_SESSION_TEST_ANCHOR = `});

describe("PiRpc framing", () => {
`;

const KEEPS_NATIVE_SESSION_TEST = `  // Rubato: handoff-recovery-edits.mjs keeps a Rubato thread on its engine session.
  describe("a provider that keeps its native session", () => {
    const openKeeping = Effect.fnUntraced(function* (fake: FakePi, keepsNativeSession: boolean) {
      const adapter = yield* makePiAdapterV2({
        instanceId: PI_INSTANCE_ID,
        settings: { enabled: true, binaryPath: "pi", launchArgs: "", customModels: [] },
        environment: {},
        ...(keepsNativeSession ? { keepsNativeSession } : {}),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake.spawner));
      return yield* adapter.openSession({
        threadId: THREAD_ID,
        providerSessionId: SESSION_ID,
        modelSelection: sel("default"),
        runtimePolicy: BASE_POLICY,
      });
    });
    const registerTwice = Effect.fnUntraced(function* (fake: FakePi, keepsNativeSession: boolean) {
      const runtime = yield* openKeeping(fake, keepsNativeSession);
      const first = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: sel("default"),
        runtimePolicy: BASE_POLICY,
      });
      // Upstream's uncertain-delivery recovery registers again with the native ref dropped.
      const second = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: sel("default"),
        runtimePolicy: BASE_POLICY,
        existingProviderThread: { ...first, nativeThreadRef: null },
      });
      return { first, second };
    });

    it.effect("answers a registration without a native ref with the attached session", () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi();
        const { first, second } = yield* registerTwice(fake, true);
        assert.isDefined(first.nativeThreadRef?.nativeId);
        assert.equal(second.nativeThreadRef?.nativeId, first.nativeThreadRef?.nativeId);
        assert.notInclude(
          fake.allRequests().map((request) => request.type),
          "new_session",
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
    );

    it.effect("still opens a replacement session when the provider does not keep one (upstream Pi)", () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi();
        const { first, second } = yield* registerTwice(fake, false);
        assert.notEqual(second.nativeThreadRef?.nativeId, first.nativeThreadRef?.nativeId);
        assert.include(
          fake.allRequests().map((request) => request.type),
          "new_session",
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
    );
  });

`;

const MEASURED_ESTIMATE_ANCHOR = `      const nativeContextEstimate = Effect.gen(function* () {
`;

const MEASURED_ESTIMATE = `      const nativeContextEstimate = Effect.gen(function* () {
        // Rubato (handoff-recovery-edits.mjs): ask the session what its native thread
        // holds before counting this thread's saved text.
        if (sameNativeThread && session.readContextTokens !== undefined) {
          const measured = yield* session.readContextTokens;
          if (measured !== undefined) return measured;
        }
`;

export const handoffRecoveryEdits = {
  'packages/provider-core/src/server/ProviderAdapter.ts': [
    [READ_CONTEXT_TOKENS_FIELD_ANCHOR, READ_CONTEXT_TOKENS_FIELD, 'replace'],
  ],
  'packages/provider-pi/src/server/adapter.ts': [
    [PI_READ_CONTEXT_TOKENS_ANCHOR, PI_READ_CONTEXT_TOKENS],
    [KEEPS_NATIVE_SESSION_FIELD_ANCHOR, KEEPS_NATIVE_SESSION_FIELD, 'replace'],
    [NEEDS_NEW_SESSION_ANCHOR, NEEDS_NEW_SESSION, 'replace'],
  ],
  'packages/provider-pi/src/server/adapter.test.ts': [
    [PI_READ_CONTEXT_TOKENS_TEST_ANCHOR, PI_READ_CONTEXT_TOKENS_TEST],
    [KEEPS_NATIVE_SESSION_TEST_ANCHOR, KEEPS_NATIVE_SESSION_TEST],
  ],
  'apps/server/src/orchestration-v2/ProviderTurnStartService.ts': [
    [KEPT_NATIVE_ANCHOR, KEPT_NATIVE, 'replace'],
    [MEASURED_ESTIMATE_ANCHOR, MEASURED_ESTIMATE, 'replace'],
  ],
};
