import assert from "node:assert/strict";
import test from "node:test";

import { fakeSession } from "../helpers/context-notes-fake.mjs";
import { contextNotesConfig } from "../../src/context-notes/config.mjs";
import { ContextNotesController, IN_FLIGHT_CONTEXT_USAGE } from "../../src/context-notes/controller.mjs";

test("usage() incorporates conservative in-flight tool I/O deltas mid-turn and reconciles when cleared", (t) => {
  const f = fakeSession(t);
  f.ctx.model = { provider: "agy", id: "main/gemini-4-neon", contextWindow: 1_048_576, maxTokens: 65536 };
  let liveTokens = 40_000;
  f.ctx.getContextUsage = () => ({ tokens: liveTokens });
  f.addMessage("user", "Run a long multi-tool task on AGY.");
  const controller = new ContextNotesController(f.pi, f.ctx, {
    requireEngine: false,
    config: contextNotesConfig({}),
  });
  t.after(() => controller.close());

  const baseline = controller.usage();
  assert.equal(baseline.tokens, 40_000);
  assert.equal(baseline.inFlightEstimatedTokens, undefined);

  // Simulate a long single-turn AGY tool loop accumulating 18,500 estimated tokens before usage_update.
  let inFlight = { deltaTokens: 18_500, deltaBytes: 55_500, liveUsed: 0 };
  f.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE] = () => inFlight;

  const midTurn = controller.usage();
  assert.equal(midTurn.tokens, 58_500);
  assert.equal(midTurn.inFlightEstimatedTokens, 18_500);
  assert.equal(midTurn.requestBytes, baseline.requestBytes + 55_500);
  assert.equal(midTurn.remaining, baseline.remaining - 18_500);

  // If AGY emits a mid-turn usage_update, liveUsed replaces the stale turn-start sample and delta resets.
  inFlight = { deltaTokens: 1_200, deltaBytes: 3_600, liveUsed: 62_000 };
  const afterMidUpdate = controller.usage();
  assert.equal(afterMidUpdate.tokens, 63_200);
  assert.equal(afterMidUpdate.inFlightEstimatedTokens, 1_200);

  // Turn ends: in-flight hook clears and official usage_update reconciles cleanly.
  delete f.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE];
  liveTokens = 64_123;
  const reconciled = controller.usage();
  assert.equal(reconciled.tokens, 64_123);
  assert.equal(reconciled.inFlightEstimatedTokens, undefined);
});
