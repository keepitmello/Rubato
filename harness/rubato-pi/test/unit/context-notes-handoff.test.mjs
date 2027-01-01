import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ContextNotesController, GUIDANCE, guidanceFor, periodicNotesNudge } from "../../src/context-notes/controller.mjs";
import {
  buildHandoffInput,
  cleanHandoffOutput,
  compileHandoff,
  handoffReasoning,
  loadDreamHandoffModels,
} from "../../src/context-notes/handoff.mjs";
import { CHECKPOINT_NOTE, LEGACY_CHECKPOINT_NOTE, NOTE_ENTRY, decodeBootstrap, messageText } from "../../src/context-notes/protocol.mjs";
import { NUDGE_TEXT } from "../../src/context-notes/reminder.mjs";
import { fakeSession } from "../helpers/context-notes-fake.mjs";

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), "rubato-handoff-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("handoffReasoning clamps heavy efforts to medium and defaults omitted efforts to low", () => {
  assert.equal(handoffReasoning(undefined), "low");
  assert.equal(handoffReasoning("off"), "off");
  assert.equal(handoffReasoning("minimal"), "minimal");
  assert.equal(handoffReasoning("low"), "low");
  assert.equal(handoffReasoning("medium"), "medium");
  assert.equal(handoffReasoning("high"), "medium");
  assert.equal(handoffReasoning("xhigh"), "medium");
  assert.equal(handoffReasoning("max"), "medium");
});

test("loadDreamHandoffModels prefers companion dream.models, then global memory.dream.models, then connected defaults", async (t) => {
  const home = tempHome(t);
  const companionDir = join(home, "custom-companion");
  mkdirSync(join(home, ".rubato"), { recursive: true });
  mkdirSync(companionDir, { recursive: true });
  writeFileSync(join(home, ".rubato", "rubato.jsonc"), `{
    // global dream config with comment and trailing comma
    "memory": {
      "dream": {
        "models": [
          { "model": "openai-codex/gpt-6.2-sol", "reasoning": "high" },
          "opengateway/deepseek/deepseek-v4.1-flash-eco",
        ],
      },
    },
    "providers": { "disabled": ["xai"] },
  }`);
  writeFileSync(join(companionDir, "settings.json"), JSON.stringify({
    dream: {
      models: [{ model: "agy/gemini-helium", reasoning: "low" }],
    },
  }));
  const env = { HOME: home, RUBATO_COMPANION_HOME: companionDir };

  const companionLadder = await loadDreamHandoffModels({ env, home, isCompanion: true });
  assert.deepEqual(companionLadder, [
    { provider: "agy", id: "gemini-helium", model: "agy/gemini-helium", reasoning: "low" },
  ]);

  const ordinaryLadder = await loadDreamHandoffModels({ env, home, isCompanion: false });
  assert.deepEqual(ordinaryLadder, [
    { provider: "openai-codex", id: "gpt-6.2-sol", model: "openai-codex/gpt-6.2-sol", reasoning: "medium" },
    { provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-eco", model: "opengateway/deepseek/deepseek-v4.1-flash-eco", reasoning: "low" },
  ]);

  // When companion has no dream.models, it falls back to global memory.dream.models.
  writeFileSync(join(companionDir, "settings.json"), JSON.stringify({ dream: { models: [] } }));
  const companionFallback = await loadDreamHandoffModels({ env, home, isCompanion: true });
  assert.equal(companionFallback[0].model, "openai-codex/gpt-6.2-sol");

  // When global config is empty, connected defaults respect providers.disabled.
  writeFileSync(join(home, ".rubato", "rubato.jsonc"), `{ "providers": { "disabled": ["xai"] } }`);
  const defaults = await loadDreamHandoffModels({ env, home, isCompanion: false, connectedProviders: new Set(["xai", "b-ai"]) });
  assert.deepEqual(defaults.map((r) => r.model), ["b-ai/deepseek-v4.1-flash"]);
});

test("buildHandoffInput collapses huge tool outputs while keeping user/assistant turns, item IDs, and prior handoff intact", () => {
  const hugeLog = "LINE ".repeat(100_000); // ~500KB tool output dump
  const branch = [
    {
      id: "u1", type: "message", timestamp: "2027-01-01T10:00:00.000Z",
      message: { role: "user", rubatoOrigin: "person", content: [{ type: "text", text: "Keep API v2 backwards compatible." }] },
    },
    {
      id: "a1", type: "message", timestamp: "2027-01-01T10:00:05.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Reading the route file now." },
          { type: "toolCall", id: "tc1", name: "read_file", arguments: { Path: "/repo/src/routes.ts" } },
        ],
      },
    },
    {
      id: "t1", type: "message", timestamp: "2027-01-01T10:00:06.000Z",
      message: { role: "toolResult", toolName: "read_file", toolCallId: "tc1", content: [{ type: "text", text: hugeLog }] },
    },
    {
      id: "a2", type: "message", timestamp: "2027-01-01T10:00:12.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Actually rejected caching option A; using option B." }] },
    },
  ];
  const built = buildHandoffInput({
    branch,
    priorNote: { path: CHECKPOINT_NOTE, text: "## Confirmed direction & constraints\n- Earlier goal [item_id=u0]" },
    reason: "budget",
  });
  assert.ok(built.inputChars < 5_000, `huge tool output must be collapsed (got ${built.inputChars} chars)`);
  assert.match(built.prompt, /Earlier goal \[item_id=u0\]/);
  assert.match(built.prompt, /\[user item_id=u1 origin=human time=2027-01-01T10:00:00\.000Z\]/);
  assert.match(built.prompt, /Keep API v2 backwards compatible\./);
  assert.match(built.prompt, /Actually rejected caching option A; using option B\./);
  assert.match(built.prompt, /collapsed \d+ chars\/\d+ bytes/);
  assert.match(built.prompt, /\/repo\/src\/routes\.ts/);
  assert.equal(built.migratedFromLegacy, false);
});

test("cleanHandoffOutput strips surrounding markdown fences and trims empty input", () => {
  assert.equal(cleanHandoffOutput("   \n  "), null);
  assert.equal(
    cleanHandoffOutput("```markdown\n## Confirmed direction & constraints\n- Ship it\n```"),
    "## Confirmed direction & constraints\n- Ship it",
  );
});

test("compileHandoff executes Dream ladder first (native + AGY), then falls back to session model", async () => {
  const calls = [];
  const dreamNative = { provider: "openai-codex", id: "gpt-6.2-sol" };
  const sessionModel = { provider: "anthropic", id: "claude-sonnet-5-5" };
  const branch = [{ id: "u1", type: "message", message: { role: "user", rubatoOrigin: "person", content: "Build handoff" } }];

  // 1. First rung (AGY) fails -> second rung (native Dream) succeeds with reduced effort.
  const res1 = await compileHandoff({
    branch,
    ctx: {
      model: sessionModel,
      modelRegistry: {
        find: (p, id) => (p === "openai-codex" && id === "gpt-6.2-sol" ? dreamNative : null),
        hasConfiguredAuth: () => true,
        complete: async (model, _input, opts) => {
          calls.push({ kind: "native", model: `${model.provider}/${model.id}`, opts });
          return { content: [{ type: "text", text: "## Confirmed direction & constraints\n- Build handoff [item_id=u1]" }] };
        },
      },
    },
    loadModels: async () => [
      { model: "agy/gemini-helium", reasoning: "low" },
      { model: "openai-codex/gpt-6.2-sol", reasoning: "high" },
    ],
    runAgyTurn: async (opts) => {
      calls.push({ kind: "agy", model: opts.model, thinking: opts.thinking, tools: opts.tools });
      return { code: 1, stdout: "" };
    },
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.source, "dream");
  assert.equal(res1.model, "openai-codex/gpt-6.2-sol");
  assert.equal(res1.reasoning, "medium");
  assert.equal(calls[0].kind, "agy");
  assert.equal(calls[0].tools, false);
  assert.equal(calls[1].opts.cacheRetention, "none");
  assert.equal(calls[1].opts.reasoning, "medium");

  // 2. Empty Dream ladder falls back to session model.
  calls.length = 0;
  const res2 = await compileHandoff({
    branch,
    ctx: {
      model: sessionModel,
      modelRegistry: {
        complete: async (model, _input, opts) => {
          calls.push({ kind: "session", model: `${model.provider}/${model.id}`, reasoning: opts.reasoning });
          return { content: "## Confirmed direction & constraints\n- Fallback ok [item_id=u1]" };
        },
      },
    },
    loadModels: async () => [],
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.source, "session-model");
  assert.equal(res2.model, "anthropic/claude-sonnet-5-5");
  assert.equal(calls[0].reasoning, "low");

  // 3. Companion ACP session model fallback routes through runAgyTurn with agy/<id>.
  calls.length = 0;
  const res3 = await compileHandoff({
    branch,
    receiver: { companion: true },
    ctx: { model: { provider: "rubato-companion-acp-segno", api: "rubato-companion-acp", id: "gemini-helium" } },
    loadModels: async () => [],
    runAgyTurn: async (opts) => {
      calls.push({ model: opts.model, thinking: opts.thinking, tools: opts.tools });
      return { code: 0, stdout: "## Confirmed direction & constraints\n- ACP fallback [item_id=u1]" };
    },
  });
  assert.equal(res3.ok, true);
  assert.equal(res3.source, "session-model");
  assert.equal(calls[0].model, "agy/gemini-helium");
  assert.equal(calls[0].thinking, "low");
  assert.equal(calls[0].tools, false);
});

test("all 4 rollover paths (manual, new_context, budget, rescue) compile handoff.md, migrate legacy now.md, and carry 0 raw turns", async (t) => {
  const f = fakeSession(t);
  const seen = [];
  const c = new ContextNotesController(f.pi, f.ctx, {
    requireEngine: false,
    handoffOptions: {
      loadModels: async () => [{ model: "openai-codex/gpt-6.2-sol", reasoning: "low" }],
      complete: async (_model, input) => {
        const prompt = input.messages[0].content[0].text;
        seen.push(prompt);
        return {
          content: [
            "## Confirmed direction & constraints",
            `- Round ${seen.length}: preserved early goal [item_id=u-early]`,
            "## Discarded paths & failed attempts",
            seen.length >= 2 ? "- Reversed old choice A -> moved here [item_id=u-rev]" : "- None yet",
            "## Verified facts & context",
            "- Checked live schema",
            "## Open threads & next step",
            "- Continue cleanly",
          ].join("\n"),
        };
      },
    },
  });
  f.ctx.modelRegistry = {
    find: () => ({ provider: "openai-codex", id: "gpt-6.2-sol" }),
    hasConfiguredAuth: () => true,
  };
  t.after(() => c.close());

  // Seed a legacy now.md from an older session before rollover.
  f.addMessage("user", "Early goal agreement", { rubatoOrigin: "person" });
  f.append({ type: "custom", customType: NOTE_ENTRY, data: { path: LEGACY_CHECKPOINT_NOTE, text: "legacy now.md body", windowId: c.window.windowId } });
  c.refresh(f.ctx, true);
  assert.equal(c.store.noteRead({ path: LEGACY_CHECKPOINT_NOTE }).text, "legacy now.md body");

  // 1. Manual /compact rollover migrates legacy now.md -> handoff.md.
  await c.manual(f.ctx);
  assert.equal(c.window.number, 1);
  assert.match(seen[0], /legacy now\.md body/);
  assert.match(c.store.noteRead({ path: CHECKPOINT_NOTE }).text, /Round 1: preserved early goal/);
  assert.equal(c.store.noteRead({ path: LEGACY_CHECKPOINT_NOTE }).text, "legacy now.md body");
  const w1Messages = c.prepareContext({ messages: f.build().messages }, f.ctx).messages;
  assert.equal(w1Messages.length, 1, "new window starts at 0 raw turns (carrier only)");
  const boot1 = decodeBootstrap(messageText(w1Messages[0]));
  assert.match(boot1.hint, /"handoff\.md"/);
  assert.doesNotMatch(boot1.hint, /"user\.md"/);

  // 2. new_context tool call compiles incrementally over prior handoff.md.
  f.addMessage("user", "Reverse choice A", { rubatoOrigin: "person" });
  assert.equal(c.requestWindow(f.ctx).scheduled, true);
  await c.turnEnd({}, f.ctx);
  assert.equal(c.window.number, 2);
  assert.match(seen[1], /Round 1: preserved early goal/);
  assert.match(seen[1], /Reverse choice A/);
  assert.match(c.store.noteRead({ path: CHECKPOINT_NOTE }).text, /Reversed old choice A/);
  assert.equal(c.prepareContext({ messages: f.build().messages }, f.ctx).messages.length, 1);

  // 3. Automatic budget rollover compiles handoff.md cleanly without stalling for a checkpoint turn.
  f.addMessage("user", "Near budget limit", { rubatoOrigin: "person" });
  f.ctx.getContextUsage = () => ({ tokens: f.ctx.model.contextWindow * 0.92 });
  await c.turnEnd({}, f.ctx);
  assert.equal(c.window.number, 3);
  assert.equal(c.checkpointRequested, false);
  assert.equal(f.sent.length, 0);
  assert.match(c.store.noteRead({ path: CHECKPOINT_NOTE }).text, /Round 3/);

  // No periodic nudges emitted anywhere.
  assert.equal(periodicNotesNudge({}), false);
  assert.equal(periodicNotesNudge({ RUBATO_PI_ROLE: "companion" }), false);
  assert.ok(!w1Messages.some((m) => messageText(m).includes(NUDGE_TEXT)));
  assert.doesNotMatch(guidanceFor(f.ctx.model), /periodic/i);
  assert.match(GUIDANCE, /3–4 lines and confirm before editing/);
  assert.match(GUIDANCE, /2–3 line\nrestoration note and continue without stalling/);
});

test("when Dream compilation fails, rollover falls back to main-model checkpoint turn (or preserves prior handoff on hard rescue)", async (t) => {
  const f = fakeSession(t);
  const c = new ContextNotesController(f.pi, f.ctx, {
    requireEngine: false,
    handoffOptions: {
      loadModels: async () => [{ model: "openai-codex/gpt-6.2-sol", reasoning: "low" }],
      complete: async () => { throw new Error("quota exceeded"); },
    },
  });
  f.ctx.modelRegistry = {
    find: () => ({ provider: "openai-codex", id: "gpt-6.2-sol" }),
    hasConfiguredAuth: () => true,
  };
  t.after(() => c.close());

  f.addMessage("user", "Important work");
  await c.manual(f.ctx);
  assert.equal(c.window.number, 0);
  assert.equal(c.checkpointRequested, true);
  assert.match(f.sent[0][0].content, /handoff\.md/);

  // Hard rescue preserves prior handoff.md even when Dream fails.
  c.writeNote({ path: CHECKPOINT_NOTE, text: "last known good handoff" }, f.ctx);
  f.addMessage("user", "Overflow after save");
  await c.rescue(f.ctx, c.usage(), "full");
  assert.equal(c.window.number, 1);
  assert.equal(c.store.noteRead({ path: CHECKPOINT_NOTE }).text, "last known good handoff");
  const boot = decodeBootstrap(messageText(c.prepareContext({ messages: f.build().messages }, f.ctx).messages[0]));
  assert.match(boot.hint, /No fresh handoff was compiled in "handoff\.md"/);
  assert.match(boot.hint, /read the earlier "handoff\.md"/);
  assert.doesNotMatch(boot.hint, /"user\.md"/);
});
