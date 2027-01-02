import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULTS_VERSION,
  QUOTA_SPREAD_END,
  QUOTA_SPREAD_START,
  SEAT_IDS,
  anySeatUsesQuotaSpread,
  defaultAllocation,
  detectConnected,
  detectConnectedAuth,
  formatAllocation,
  formatSeatPicks,
  injectModelGuideAllocation,
  modelPool,
  providerFamily,
  mutateAllocationNotes,
  normalizeAllocation,
  orderSeat,
  readAllocation,
  readCachedQuotaLine,
  resolveSeat,
  resolveSeatCandidates,
  resolveWorkerCandidates,
  seatSource,
  seatUsesQuotaSpread,
  writeAllocation,
  writeCachedQuota,
} from "./agent-allocation.mjs";
import { slimToolDescription, SLIM_DESCRIPTIONS } from "../parity-gaps/slim.mjs";

const OPUS = "anthropic/claude-opus-5-6";
const OPUS_SUB = "anthropic/claude-opus-5-6-sub";
const SONNET = "anthropic/claude-sonnet-5-6";
const HAIKU = "anthropic/claude-haiku-5-5";
const NEON = "agy/gemini-4-neon";
const HELIUM = "agy/gemini-helium";
const ASTRA = "openai-codex/gpt-6.3-astra";
const SOL = "openai-codex/gpt-6.1-sol";
const SOL62 = "openai-codex/gpt-6.2-sol";
const TERRA61 = "openai-codex/gpt-6.1-terra";

const PERSONAL = {
  seats: {
    leadMain: {
      models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }, { model: OPUS_SUB, effort: "high" }],
    },
    leadLight: {
      models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
    },
  },
  rules: [
    { kind: "fixed", work: "영상, 디자인", model: OPUS, effort: "high" },
    { kind: "avoid", seat: "verifier", models: [ASTRA, SOL] },
    { kind: "approval", models: ["anthropic/claude-fable-5-2", "xai/grok-4.7"] },
  ],
};

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), "rubato-allocation-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("normalizing keeps valid models and efforts, migrates legacy usual/reserve and custom selectionNote into notes without loss, and drops invalid entries", () => {
  const { seats, rules } = normalizeAllocation({
    seats: {
      leadMain: {
        usual: [{ model: OPUS, effort: "high" }, { model: "not a model", effort: "high" }, { model: NEON, effort: "loud" }, OPUS],
        reserve: [{ model: OPUS }, { model: OPUS_SUB, effort: "high" }],
        spreadQuota: false,
      },
      leadLight: {
        models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
        selectionMode: "custom",
        selectionNote: "  Use   Neon for quick docs  ",
      },
      owner: "nope",
      mystery: { usual: [{ model: OPUS }] },
    },
    rules: [
      { kind: "fixed", work: "  video ", model: OPUS, effort: "high" },
      { kind: "fixed", work: "", model: OPUS },
      { kind: "avoid", seat: "verifier", models: [ASTRA, ASTRA, "bad id"] },
      { kind: "avoid", seat: "chair", models: [ASTRA] },
      { kind: "approval", models: [] },
      { kind: "note", text: "  use   Gemini Task  " },
      { kind: "other" },
    ],
  });
  assert.deepEqual(seats.leadMain, {
    models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: null }, { model: OPUS_SUB, effort: "high" }],
  });
  // Legacy `agy/main/<slug>` and `agy/default/<slug>` canonicalize to `agy/<slug>`, while secondary accounts stay explicit.
  const canonical = normalizeAllocation({
    seats: {
      leadMain: { models: [{ model: "agy/main/gemini-4-neon", effort: "high" }, { model: "agy/sub/gemini-4-neon", effort: "medium" }] },
      leadLight: { models: [{ model: "agy/default/gemini-helium", effort: "high" }] },
    },
    rules: [{ kind: "avoid", seat: "verifier", models: ["agy/main/gemini-4-neon"] }],
  });
  assert.deepEqual(canonical.seats.leadMain.models, [
    { model: "agy/gemini-4-neon", effort: "high" },
    { model: "agy/sub/gemini-4-neon", effort: "medium" },
  ]);
  assert.deepEqual(canonical.seats.leadLight.models, [{ model: "agy/gemini-helium", effort: "high" }]);
  assert.deepEqual(canonical.rules, [{ kind: "avoid", seat: "verifier", models: ["agy/gemini-4-neon"] }]);
  assert.deepEqual(seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
  });
  assert.equal(seats.owner, null);
  assert.equal("mystery" in seats, false);
  assert.deepEqual(rules, [
    { kind: "fixed", work: "video", model: OPUS, effort: "high" },
    { kind: "avoid", seat: "verifier", models: [ASTRA] },
    { kind: "note", text: "use Gemini Task" },
    { kind: "note", text: "Lead standard: Use Neon for quick docs" },
  ]);
});

test("a fresh install starts from its connected providers across all 8 combinations + API-only fallbacks", (t) => {
  assert.equal(SEAT_IDS.length, 8);

  // 1. Subscription defaults for the two independent worker pools.
  const all3 = defaultAllocation(new Set(["anthropic", "agy", "openai-codex"]));
  assert.deepEqual(all3.seats.leadMain, {
    models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }],
  });
  assert.deepEqual(all3.seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: HELIUM, effort: "high" }, { model: SOL62, effort: "medium" }],
  });
  assert.deepEqual(all3.seats.workerMain, {
    models: [{ model: SOL62, effort: "medium" }, { model: NEON, effort: "medium" }, { model: SONNET, effort: "high" }],
  });
  assert.deepEqual(all3.seats.workerLight, {
    models: [{ model: TERRA61, effort: "high" }, { model: HELIUM, effort: "medium" }, { model: SONNET, effort: "high" }],
  });

  // 2. Claude-only
  const claudeOnly = defaultAllocation(new Set(["anthropic"]));
  assert.deepEqual(claudeOnly.seats.leadMain, {
    models: [{ model: OPUS, effort: "high" }, { model: SONNET, effort: "high" }],
  });
  assert.deepEqual(claudeOnly.seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: HAIKU, effort: "high" }],
  });
  assert.deepEqual(claudeOnly.seats.workerMain, {
    models: [{ model: SONNET, effort: "high" }, { model: OPUS, effort: "high" }],
  });
  assert.deepEqual(claudeOnly.seats.workerLight.models, [{ model: SONNET, effort: "high" }, { model: HAIKU, effort: "high" }]);
  assert.deepEqual(claudeOnly.rules, []);

  // 3. AGY-only
  const agyOnly = defaultAllocation(new Set(["agy"]));
  assert.deepEqual(agyOnly.seats.leadMain, {
    models: [{ model: NEON, effort: "high" }],
  });
  assert.deepEqual(agyOnly.seats.leadLight, {
    models: [{ model: HELIUM, effort: "high" }],
  });
  assert.deepEqual(agyOnly.seats.workerMain, {
    models: [{ model: NEON, effort: "medium" }, { model: HELIUM, effort: "medium" }],
  });
  assert.deepEqual(agyOnly.seats.workerLight.models, [{ model: HELIUM, effort: "medium" }]);

  // 4. Codex-only
  const codexOnly = defaultAllocation(new Set(["openai-codex"]));
  assert.deepEqual(codexOnly.seats.leadMain, {
    models: [{ model: ASTRA, effort: "high" }, { model: SOL62, effort: "high" }],
  });
  assert.deepEqual(codexOnly.seats.leadLight, {
    models: [{ model: SOL62, effort: "medium" }],
  });
  assert.deepEqual(codexOnly.seats.workerMain, {
    models: [{ model: SOL62, effort: "medium" }, { model: ASTRA, effort: "medium" }],
  });
  assert.deepEqual(codexOnly.seats.workerLight.models, [{ model: TERRA61, effort: "high" }, { model: ASTRA, effort: "medium" }]);

  // 5. Claude + AGY
  const claudeAgy = defaultAllocation(new Set(["anthropic", "agy"]));
  assert.deepEqual(claudeAgy.seats.leadMain.models, [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }]);
  assert.deepEqual(claudeAgy.seats.workerMain.models, [{ model: NEON, effort: "medium" }, { model: SONNET, effort: "high" }]);

  // 6. Claude + Codex
  const claudeCodex = defaultAllocation(new Set(["anthropic", "openai-codex"]));
  assert.deepEqual(claudeCodex.seats.leadMain.models, [{ model: OPUS, effort: "high" }, { model: ASTRA, effort: "high" }]);
  assert.deepEqual(claudeCodex.seats.workerMain.models, [{ model: SOL62, effort: "medium" }, { model: SONNET, effort: "high" }]);

  // 7. AGY + Codex
  const agyCodex = defaultAllocation(new Set(["agy", "openai-codex"]));
  assert.deepEqual(agyCodex.seats.leadMain.models, [{ model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }]);
  assert.deepEqual(agyCodex.seats.workerMain.models, [{ model: SOL62, effort: "medium" }, { model: NEON, effort: "medium" }]);

  // 8. API-only fallbacks (DeepSeek / OpenGateway / Google Vertex / xAI / NanoGPT)
  const apiMulti = defaultAllocation({ subscription: new Set(), api: new Set(["b-ai", "google-vertex", "xai", "nanogpt"]) });
  assert.deepEqual(apiMulti.seats.leadMain.models, [
    { model: "b-ai/deepseek-v4.1-flash", effort: null },
    { model: "google-vertex/gemini-4-argon", effort: "high" },
    { model: "xai/grok-4.7", effort: "low" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  assert.deepEqual(apiMulti.seats.workerMain.models, [
    { model: "b-ai/deepseek-v4.1-flash", effort: null },
    { model: "google-vertex/gemini-4-argon", effort: "high" },
    { model: "xai/grok-4.7", effort: "low" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  const openGatewayOnly = defaultAllocation(new Set(["opengateway"]));
  assert.deepEqual(openGatewayOnly.seats.workerMain, {
    models: [
      { model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: "high" },
      { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: "low" },
    ],
  });
  assert.deepEqual(openGatewayOnly.seats.workerLight.models, [...openGatewayOnly.seats.workerMain.models].reverse());
  assert.deepEqual(defaultAllocation(new Set()).seats.leadMain, { models: [] });

  const home = tempHome(t);
  mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({ anthropic: { access: "x" }, xai: {} }));
  mkdirSync(join(home, ".rubato", "t3-home", "userdata"), { recursive: true });
  writeFileSync(join(home, ".rubato", "t3-home", "userdata", "settings.json"),
    JSON.stringify({ providerInstances: { a: { driver: "antigravity", enabled: true } } }));
  assert.deepEqual([...detectConnected({ HOME: home })].sort(), ["agy", "anthropic"]);
  assert.deepEqual(
    [...detectConnected({ HOME: home, DEEPSEEK_API_KEY: "d", GEMINI_API_KEY: "g", XAI_API_KEY: "x", NANOGPT_API_KEY: "n", OPENGATEWAY_API_KEY: "o" })].sort(),
    ["agy", "anthropic", "b-ai", "nanogpt", "opengateway", "xai"],
  );
  const { stored, allocation, recommendedModels } = readAllocation({ env: { HOME: home } });
  assert.equal(stored, null);
  assert.deepEqual(allocation.seats.leadMain.models.map((entry) => entry.model), [OPUS, NEON]);
  // Defaults stay subscription-only when subscriptions are connected, while dropdown recommendations include API models too.
  assert.ok(recommendedModels.workerMain.some((e) => e.model === "opengateway/deepseek/deepseek-v4.1-flash-ultrafast" && e.effort === "high"));
  assert.ok(recommendedModels.workerMain.some((e) => e.model === "xai/grok-4.7" && e.effort === "low"));
  assert.ok(recommendedModels.owner.some((e) => e.model === OPUS && e.effort === "high"));
  assert.ok(recommendedModels.owner.some((e) => e.model === "xai/grok-4.7" && e.effort === "low"));
});

test("detectConnectedAuth distinguishes OAuth subscriptions (xAI, Cursor, Codex, Anthropic) from API keys", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
    "openai-codex": { type: "oauth", access: "a", refresh: "r" },
    xai: { type: "oauth", access: "xa", refresh: "xr" },
    cursor: { type: "oauth", access: "ca", refresh: "cr" },
    opengateway: { type: "api_key", key: "k" },
  }));
  const detected = detectConnectedAuth({ HOME: home });
  assert.deepEqual([...detected.subscription].sort(), ["cursor", "openai-codex", "xai"]);
  assert.deepEqual([...detected.api].sort(), ["opengateway"]);

  const { allocation } = readAllocation({ env: { HOME: home } });
  // Primary includes Codex only (xAI and Cursor are standaloneOnly so they do not dilute flagship models or add old-gen models)
  assert.deepEqual(allocation.seats.leadMain.models.map((e) => e.model), [ASTRA, SOL62]);
  // Light and Browser & Computer Use include xAI OAuth (low); Research only uses it as a fallback.
  assert.deepEqual(allocation.seats.leadLight.models, [
    { model: SOL62, effort: "medium" },
    { model: "xai/grok-4.7", effort: "low" },
  ]);
  assert.deepEqual(allocation.seats.workerMain.models, [
    { model: SOL62, effort: "medium" },
    { model: ASTRA, effort: "medium" },
  ]);
  assert.deepEqual(allocation.seats.workerLight.models, [
    { model: TERRA61, effort: "high" },
    { model: "xai/grok-4.7", effort: "low" },
  ]);

  // Standalone Cursor OAuth falls back to current-gen cursor/grok-4.7 (never old-gen Opus 5 / Sol 5.6).
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
    cursor: { type: "oauth", access: "ca", refresh: "cr" },
  }));
  const cursorOnly = readAllocation({ env: { HOME: home } });
  assert.deepEqual(cursorOnly.allocation.seats.leadMain.models, [{ model: "cursor/grok-4.7", effort: "low" }]);
  assert.deepEqual(cursorOnly.allocation.seats.leadLight.models, [{ model: "cursor/grok-4.7", effort: "low" }]);
  assert.deepEqual(cursorOnly.allocation.seats.workerMain.models, [{ model: "cursor/grok-4.7", effort: "low" }]);

  // When xAI is connected via API key instead of OAuth alongside an Anthropic subscription, xAI stays out of auto defaults.
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
    anthropic: { type: "oauth", access: "a", refresh: "r" },
    xai: { type: "api_key", key: "xk" },
  }));
  const apiXai = readAllocation({ env: { HOME: home } });
  assert.equal(apiXai.allocation.seats.leadLight.models.some((e) => e.model === "xai/grok-4.7"), false);
  assert.equal(apiXai.allocation.seats.workerMain.models.some((e) => e.model === "xai/grok-4.7"), false);

  // Standalone xAI OAuth populates Primary too so seats are never empty.
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
    xai: { type: "oauth", access: "xa", refresh: "xr" },
  }));
  const xaiOnly = readAllocation({ env: { HOME: home } });
  assert.deepEqual(xaiOnly.allocation.seats.leadMain.models, [{ model: "xai/grok-4.7", effort: "low" }]);
});

test("worker candidates use separate pools with quota headroom, avoid rules, and explicit overrides", () => {
  const all3 = { ...defaultAllocation(new Set(["anthropic", "agy", "openai-codex"])), considerQuota: true };
  const mainChain = resolveWorkerCandidates({ tier: "main", allocation: all3 });
  assert.deepEqual(mainChain, [
    { model: SOL62, effort: "medium" },
    { model: NEON, effort: "medium" },
    { model: SONNET, effort: "high" },
  ]);
  const lightChain = resolveWorkerCandidates({ tier: "light", allocation: all3 });
  assert.deepEqual(lightChain, [
    { model: TERRA61, effort: "high" },
    { model: HELIUM, effort: "medium" },
    { model: SONNET, effort: "high" },
  ]);
  const spreadChain = resolveWorkerCandidates({
    tier: "main",
    allocation: all3,
    pools: [
      { label: "Claude", tier: 0, score: 10, out: false },
      { label: "Neon", tier: 0, score: 90, out: false },
    ],
  });
  assert.deepEqual(spreadChain.map((c) => c.model), [NEON, SONNET, SOL62]);
  const withAvoid = {
    ...all3,
    rules: [{ kind: "avoid", seat: "workerMain", models: [SONNET] }],
  };
  assert.deepEqual(resolveWorkerCandidates({ tier: "main", allocation: withAvoid }).map((c) => c.model), [SOL62, NEON]);
  assert.deepEqual(resolveWorkerCandidates({ tier: "light", allocation: withAvoid }), lightChain);
  assert.deepEqual(
    resolveWorkerCandidates({ tier: "main", allocation: all3, explicitModel: "xai/grok-4.7", explicitEffort: "low" }),
    [{ model: "xai/grok-4.7", effort: "low" }],
  );
});

test("the stored file round-trips, unset seats follow, and reset goes back to the default", (t) => {
  const home = tempHome(t);
  const env = { HOME: home };
  const connected = new Set(["anthropic"]);
  const saved = writeAllocation({ ...PERSONAL, seats: { ...PERSONAL.seats, owner: null } }, { env, connected });
  const file = join(home, ".rubato", "agent-allocation.json");
  const onDisk = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(onDisk.version, 1);
  assert.deepEqual(Object.keys(onDisk.seats), ["leadMain", "leadLight"]);
  assert.deepEqual(saved.stored.seats.leadMain, PERSONAL.seats.leadMain);

  const { allocation } = saved;
  assert.equal(seatSource(allocation, "subagentMain"), "leadMain");
  assert.equal(seatSource(allocation, "subagentLight"), "leadLight");
  assert.deepEqual(resolveSeat(allocation, "owner").models, PERSONAL.seats.leadMain.models);
  // The verifier copies the lead's lists, minus the models a rule keeps out of it.
  assert.deepEqual(resolveSeat(allocation, "verifier").avoid, [ASTRA, SOL]);

  writeAllocation({ seats: { leadMain: null, leadLight: PERSONAL.seats.leadLight } }, { env, connected });
  assert.deepEqual(readAllocation({ env, connected }).allocation.seats.leadMain.models, [
    { model: OPUS, effort: "high" },
    { model: SONNET, effort: "high" },
  ]);

  writeAllocation({ reset: true }, { env, connected });
  assert.equal(existsSync(file), false);
  assert.equal(readAllocation({ env, connected }).stored, null);
  assert.throws(() => writeAllocation([], { env }), /must be an object/);
});

test("an unreadable file reports why and the default still applies", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".rubato"), { recursive: true });
  writeFileSync(join(home, ".rubato", "agent-allocation.json"), "{ nope");
  const read = readAllocation({ env: { HOME: home }, connected: new Set(["anthropic"]) });
  assert.equal(read.configError, "invalid");
  assert.deepEqual(read.allocation.seats.leadMain.models, [
    { model: OPUS, effort: "high" },
    { model: SONNET, effort: "high" },
  ]);
});

test("formatAllocation renders unordered pools, rules/notes, and optional recent quota line", () => {
  const allocation = normalizeAllocation({ ...PERSONAL, considerQuota: true, rules: [...PERSONAL.rules, { kind: "note", text: "Gemini Task has its own quota." }] });
  assert.equal(formatAllocation(allocation, ["owner", "verifier"], { quotaLine: "Claude 40% | Neon 85% | Recommend: Neon > Claude" }), [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    "User rules & notes (check first — pass an explicit model/effort or noted runner when these match; auto-pick ignores rules and notes):",
    `- 영상, 디자인, in any seat: ${OPUS} (high)`,
    "- Only with the user's approval: anthropic/claude-fable-5-2, xai/grok-4.7",
    "- Note: Gemini Task has its own quota.",
    "Model pools:",
    `- Team owner: ${OPUS} (high), ${NEON} (medium), ${OPUS_SUB} (high)`,
    `- Team verifier: ${OPUS} (high), ${NEON} (medium), ${OPUS_SUB} (high); never ${ASTRA}, ${SOL}`,
    "- Recent quota: Claude 40% | Neon 85% | Recommend: Neon > Claude",
    "Each pool is unordered. If a rule or note above matches, pass its explicit model/effort. Otherwise, omit model when any model in the chosen pool fits (tier defaults to 'standard') so Rubato picks by quota headroom (or run `rubato auth usage` if no recent quota is shown) and fails over on exhaustion. If every model in a pool is out or unavailable, check the rules/notes above and pass an explicit model override.",
  ].join("\n"));
  assert.match(formatAllocation(defaultAllocation(new Set()), ["leadMain"]), /- Lead deep: no model set \(use the default model\)/);

  const singleModelOnly = normalizeAllocation({
    seats: {
      leadMain: { models: [{ model: OPUS, effort: "high" }] },
      leadLight: { models: [{ model: SONNET, effort: "high" }] },
      workerMain: { models: [{ model: SONNET, effort: "high" }] },
      workerLight: { models: [{ model: HAIKU, effort: "high" }] },
    },
    rules: [],
  });
  assert.equal(anySeatUsesQuotaSpread(singleModelOnly), false);
  const renderedSingle = formatAllocation(singleModelOnly, ["leadMain", "leadLight"]);
  assert.doesNotMatch(renderedSingle, /\[quota spread\]|\[listed order\]|\[random\]|\[round-robin\]|\[custom:/);
  assert.doesNotMatch(renderedSingle, /User rules & notes/);
});

test("orderSeat and resolveSeatCandidates order pools by quota headroom, drop exhausted pools, and prefer cross-family for verifiers", () => {
  const seat = normalizeAllocation(PERSONAL).seats.leadMain;
  assert.equal(modelPool(OPUS), "Claude");
  assert.equal(modelPool(OPUS_SUB), "Claude sub");
  assert.equal(modelPool(NEON), "Neon");
  assert.equal(modelPool("agy/sub/gemini-4-neon"), null);
  assert.equal(modelPool("agy/claude-opus-5-5"), null);
  assert.equal(modelPool("agy/main/claude-opus-5-5"), null);
  assert.equal(modelPool("agy/default/claude-sonnet-5-5"), null);
  assert.equal(modelPool("agy/sub/claude-sonnet-5-5"), null);
  assert.equal(modelPool(ASTRA), null);
  assert.equal(providerFamily("agy/claude-opus-5-5"), "anthropic");
  assert.equal(providerFamily("agy/main/claude-sonnet-5-5"), "anthropic");
  assert.equal(providerFamily("agy/main/gemini-4-neon"), "google");

  const neonAhead = [
    { label: "Claude", out: false, tier: 0, score: 9 },
    { label: "Neon", out: false, tier: 0, score: 14 },
    { label: "Claude sub", out: false, tier: 2, score: 20 },
  ];
  assert.deepEqual(orderSeat(seat, neonAhead, { considerQuota: true }).picks.map((entry) => entry.model), [NEON, OPUS, OPUS_SUB]);
  assert.deepEqual(orderSeat(seat, [], { considerQuota: true }).picks.map((entry) => entry.model), [OPUS, NEON, OPUS_SUB]);

  const claudeOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: false, tier: 1, score: 2 }];
  assert.deepEqual(orderSeat(seat, claudeOut, { considerQuota: true }).picks.map((entry) => entry.model), [NEON, OPUS_SUB]);

  const allOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: true, tier: 3, score: -Infinity }];
  assert.deepEqual(orderSeat(seat, allOut, { considerQuota: true }), { picks: [{ model: OPUS_SUB, effort: "high" }] });

  const mixed = { models: [{ model: ASTRA, effort: null }, { model: OPUS, effort: "high" }] };
  assert.deepEqual(orderSeat(mixed, neonAhead, { considerQuota: true }).picks.map((entry) => entry.model), [OPUS, ASTRA]);

  const allocation = normalizeAllocation({ ...PERSONAL, considerQuota: true });
  assert.equal(
    formatSeatPicks(allocation, ["leadMain", "leadLight"], allOut),
    `Lead deep → ${OPUS_SUB} (high) | Lead standard → every model is out`,
  );
  assert.equal(formatSeatPicks(allocation, ["leadLight"], neonAhead), `Lead standard → ${NEON} (low) > ${SONNET} (high)`);
  const subOut = [...allOut, { label: "Claude sub", out: true, tier: 3, score: -Infinity }];
  assert.equal(formatSeatPicks(allocation, ["leadMain"], subOut), "Lead deep → every model is out");

  assert.equal(seatUsesQuotaSpread(seat), true);
  assert.equal(seatUsesQuotaSpread({ models: [{ model: OPUS, effort: "high" }] }), false);
  const crossFamily = resolveSeatCandidates({
    seatId: "verifier",
    allocation,
    pools: neonAhead,
    preferDifferentFamilyFrom: [NEON],
  });
  assert.equal(crossFamily[0].model, OPUS);
});

test("cached quota summary writes atomically, reads with staleness tag, and falls back to observed usage files", (t) => {
  const home = tempHome(t);
  const env = { HOME: home };
  const now = Date.UTC(2026, 11, 15, 10, 0, 0);
  assert.equal(readCachedQuotaLine({ env, now }), "");

  writeCachedQuota({ line: "Claude 60% | Neon 90% | Recommend: Neon > Claude", checkedAt: now - 5 * 60_000, pools: [] }, { env });
  assert.equal(
    readCachedQuotaLine({ env, now }),
    "Claude 60% | Neon 90% | Recommend: Neon > Claude (cached 5m ago)",
  );
  // Stale (> 2h) returns empty string
  assert.equal(readCachedQuotaLine({ env, now: now + 3 * 60 * 60_000 }), "");
});

test("native Agent and team_create descriptions stay fixed and point to Skill(model-guide) and Skill(dispatching)", () => {
  assert.equal(slimToolDescription("Agent", "stock"), SLIM_DESCRIPTIONS.Agent);
  assert.equal(slimToolDescription("team_create", "stock"), SLIM_DESCRIPTIONS.team_create);
  assert.match(SLIM_DESCRIPTIONS.Agent, /Skill\(model-guide\)/);
  assert.match(SLIM_DESCRIPTIONS.Agent, /Skill\(dispatching\)/);
  assert.doesNotMatch(SLIM_DESCRIPTIONS.Agent, /Model allocation from Settings/);
  assert.match(SLIM_DESCRIPTIONS.team_create, /Skill\(model-guide\)/);
  assert.doesNotMatch(SLIM_DESCRIPTIONS.team_create, /Model allocation from Settings/);
});

test("untouched seats auto-track upstream defaults (even with notes), while customized seats surface a versioned update notice", (t) => {
  const home = tempHome(t);
  const env = { HOME: home };
  const connected = new Set(["anthropic", "agy", "openai-codex"]);

  // 1. Fresh user: no custom seats, no update notice.
  const fresh = readAllocation({ env, connected });
  assert.equal(fresh.hasCustomSeats, false);
  assert.equal(fresh.defaultsUpdate.available, false);
  assert.equal(fresh.defaultsUpdate.version, DEFAULTS_VERSION);

  // 2. Adding a note via mutateAllocationNotes must NOT materialize seats or trigger update notice.
  const noted = mutateAllocationNotes({ action: "add", text: "Prefer Opus for architecture reviews." }, { env, connected });
  assert.equal(noted.added, true);
  assert.equal(noted.status.hasCustomSeats, false);
  assert.equal(noted.status.defaultsUpdate.available, false);
  assert.equal(noted.status.stored.seats.leadMain, null);
  assert.equal(noted.status.allocation.seats.leadMain.models[2].model, ASTRA);

  // 3. Legacy v1 customized file (no acknowledgedDefaultsVersion) surfaces defaultsUpdate.available = true.
  const file = join(home, ".rubato", "agent-allocation.json");
  writeFileSync(file, JSON.stringify({
    version: 1,
    seats: { leadMain: { usual: [{ model: OPUS, effort: "high" }], reserve: [] } },
    rules: [{ kind: "note", text: "Keep this note." }],
  }));
  const legacy = readAllocation({ env, connected });
  assert.equal(legacy.hasCustomSeats, true);
  assert.equal(legacy.defaultsUpdate.available, true);

  // 4. Dismissing keeps custom seats & rules intact and clears the notice.
  const dismissed = writeAllocation({ dismissDefaultsUpdate: true }, { env, connected });
  assert.equal(dismissed.hasCustomSeats, true);
  assert.equal(dismissed.defaultsUpdate.available, false);
  assert.equal(dismissed.defaultsUpdate.acknowledgedVersion, DEFAULTS_VERSION);
  assert.deepEqual(dismissed.stored.seats.leadMain.models, [{ model: OPUS, effort: "high" }]);
  assert.deepEqual(dismissed.stored.rules, [{ kind: "note", text: "Keep this note." }]);

  // 5. Adopting defaults resets customized seats to null while preserving rules & notes.
  const adopted = writeAllocation({ adoptDefaults: true }, { env, connected });
  assert.equal(adopted.hasCustomSeats, false);
  assert.equal(adopted.defaultsUpdate.available, false);
  assert.equal(adopted.stored.seats.leadMain, null);
  assert.deepEqual(adopted.stored.rules, [{ kind: "note", text: "Keep this note." }]);
  assert.equal(adopted.allocation.seats.leadMain.models[2].model, ASTRA);
});

test("injectModelGuideAllocation injects live pool allocation + cached quota into public model-guide/SKILL.md and omits quota section when every seat has <=1 model", () => {
  const skillPath = join(import.meta.dirname, "../../../skills/model-guide/SKILL.md");
  const rawSkill = readFileSync(skillPath, "utf8");
  // Public skill file must never contain personal notes or accounts.
  assert.doesNotMatch(rawSkill, /claude-opus-5-6-sub|gemini-4-neon|영상, 디자인/);

  const withSpread = normalizeAllocation({ ...PERSONAL, considerQuota: true });
  const renderedSpread = injectModelGuideAllocation(rawSkill, withSpread, {
    quotaLine: "Claude 45% | Neon 88% | Recommend: Neon > Claude",
  });
  const quotaMatch = rawSkill.match(new RegExp(`${QUOTA_SPREAD_START}([\\s\\S]*?)${QUOTA_SPREAD_END}`));
  assert.ok(quotaMatch, "model-guide/SKILL.md defines quota spread markers");
  const quotaBlock = quotaMatch[1].trim();
  assert.ok(quotaBlock.length > 0);
  assert.match(renderedSpread, /## Current allocation\n\nModel allocation from Settings › Models/);
  assert.match(renderedSpread, /- Standard models: anthropic\/claude-sonnet-5-6 \(high\), agy\/gemini-4-neon \(low\)/);
  assert.match(renderedSpread, /- Deep models: anthropic\/claude-opus-5-6 \(high\), agy\/gemini-4-neon \(medium\), anthropic\/claude-opus-5-6-sub \(high\)/);
  assert.ok(
    renderedSpread.indexOf("User rules & notes") < renderedSpread.indexOf("- Standard models:"),
    "User rules & notes must appear ahead of model pools in live model-guide injection",
  );
  assert.ok(
    renderedSpread.indexOf("- Standard models:") < renderedSpread.indexOf("- Deep models:"),
    "Standard models must appear ahead of Deep models in live model-guide injection",
  );
  // Legacy per-role avoid rule (verifier) still surfaces as an exception line; duplicated non-overridden roles are omitted.
  assert.match(renderedSpread, /- Team verifier: .*; never openai-codex\/gpt-6\.3-astra, openai-codex\/gpt-6\.1-sol/);
  assert.doesNotMatch(renderedSpread, /- Team owner:/);
  assert.doesNotMatch(renderedSpread, /- Subagent main:/);
  assert.match(renderedSpread, /- Recent quota: Claude 45% \| Neon 88% \| Recommend: Neon > Claude/);
  assert.ok(renderedSpread.includes(quotaBlock));
  assert.doesNotMatch(renderedSpread, /RUBATO_LIVE_ALLOCATION|RUBATO_QUOTA_SPREAD/);

  const singleModelOnly = normalizeAllocation({
    seats: {
      leadMain: { models: [{ model: OPUS, effort: "high" }] },
      leadLight: { models: [{ model: SONNET, effort: "high" }] },
      workerMain: { models: [{ model: SONNET, effort: "high" }] },
    },
    rules: [{ kind: "note", text: "Prefer Opus for architecture." }],
  });
  const renderedSingle = injectModelGuideAllocation(rawSkill, singleModelOnly);
  assert.match(renderedSingle, /- Standard models: anthropic\/claude-sonnet-5-6 \(high\)/);
  assert.match(renderedSingle, /- Deep models: anthropic\/claude-opus-5-6 \(high\)/);
  assert.match(renderedSingle, /- Research: anthropic\/claude-sonnet-5-6 \(high\)/);
  assert.match(renderedSingle, /- Browser & Computer Use: no model set/);
  assert.match(renderedSingle, /- Note: Prefer Opus for architecture\./);
  assert.equal(renderedSingle.includes(quotaBlock), false);
});

test("migration preserves both full legacy model lists when settings are saved", (t) => {
  const configPath = join(tempHome(t), "allocation.json");
  const usual = Array.from({ length: 8 }, (_, i) => ({ model: `provider/usual-${i}`, effort: "high" }));
  const reserve = Array.from({ length: 8 }, (_, i) => ({ model: `provider/reserve-${i}`, effort: "low" }));
  writeFileSync(configPath, JSON.stringify({
    version: 1,
    seats: { leadMain: { usual, reserve, spreadQuota: false } },
  }));

  writeAllocation({ dismissDefaultsUpdate: true }, { configPath, connected: new Set() });
  const dismissed = JSON.parse(readFileSync(configPath, "utf8"));
  assert.deepEqual(dismissed.seats.leadMain, { usual, reserve, spreadQuota: false });
  const { stored } = readAllocation({ configPath, connected: new Set() });
  assert.deepEqual(stored.seats.leadMain.models, [...usual, ...reserve]);
  writeAllocation(stored, { configPath, connected: new Set() });
  const saved = JSON.parse(readFileSync(configPath, "utf8"));
  assert.deepEqual(saved.seats.leadMain.models, [...usual, ...reserve]);
});

test("dropdown recommendations keep the effort of connected single-provider fallback models", (t) => {
  const env = { HOME: tempHome(t) };
  const codex = readAllocation({ env, connected: new Set(["openai-codex"]) });
  assert.deepEqual(codex.recommendedModels.workerMain.find((entry) => entry.model === ASTRA),
    { model: ASTRA, effort: "medium" });
  assert.ok(codex.recommendedModels.workerMain.some((entry) => entry.model === "xai/grok-4.7"));
  assert.ok(codex.defaults.seats.workerMain.models.every((entry) => entry.model.startsWith("openai-codex/")));

  const gateway = readAllocation({ env, connected: new Set(["opengateway"]) });
  for (const seatId of ["leadMain", "leadLight", "workerMain", "workerLight"]) {
    for (const entry of gateway.defaults.seats[seatId].models) {
      assert.deepEqual(gateway.recommendedModels[seatId].find((item) => item.model === entry.model), entry);
    }
  }
});

test("detectConnectedAuth excludes providers disabled in rubato.jsonc", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true });
  mkdirSync(join(home, ".rubato"), { recursive: true });
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
    "b-ai": { type: "api_key", key: "bk" },
    "openai-codex": { type: "oauth", access: "a", refresh: "r" },
    xai: { type: "oauth", access: "xa", refresh: "xr" },
  }));
  writeFileSync(join(home, ".rubato", "rubato.jsonc"), `{
    // comment
    "providers": { "disabled": ["b-ai", "xai"], },
  }`);
  const auth = detectConnectedAuth({ HOME: home });
  assert.equal(auth.all.has("openai-codex"), true);
  assert.equal(auth.all.has("b-ai"), false);
  assert.equal(auth.all.has("xai"), false);
  const { allocation } = readAllocation({ env: { HOME: home } });
  assert.equal(allocation.seats.workerMain.models.some((e) => e.model.startsWith("xai/")), false);
  assert.equal(allocation.seats.workerMain.models.some((e) => e.model.startsWith("openai-codex/")), true);
});

test("considerQuota: false omits quota prose/line, ignores 0% pools, rotates candidates evenly, and persists across note mutations", (t) => {
  const home = tempHome(t);
  const env = { HOME: home };
  const connected = new Set(["google-antigravity", "openai-codex"]);
  const saved = writeAllocation({
    seats: {
      leadMain: {
        models: [
          { model: NEON, effort: "high" },
          { model: ASTRA, effort: "high" },
        ],
      },
    },
    rules: [],
    considerQuota: false,
  }, { env, connected });

  assert.equal(saved.stored.considerQuota, false);
  assert.equal(saved.allocation.considerQuota, false);
  assert.equal(anySeatUsesQuotaSpread(saved.allocation), false);

  // Rendered model-guide omits Recent quota line and Weigh quota headroom section.
  const rawSkill = readFileSync(new URL("../../../skills/model-guide/SKILL.md", import.meta.url), "utf8");
  const quotaMatch = rawSkill.match(new RegExp(`${QUOTA_SPREAD_START}([\\s\\S]*?)${QUOTA_SPREAD_END}`));
  assert.ok(quotaMatch, "model-guide/SKILL.md defines quota spread markers");
  const quotaBlock = quotaMatch[1].trim();
  assert.ok(quotaBlock.length > 0);
  const rendered = injectModelGuideAllocation(rawSkill, saved.allocation, {
    quotaLine: "Recommend: Neon (14.2%/d, ok) | Codex 0% | Neon 81%",
  });
  assert.doesNotMatch(rendered, /Recent quota:/);
  assert.equal(rendered.includes(quotaBlock), false);
  assert.match(rendered, /Quota-aware selection is off in Settings › Models/);

  // Exhausted pools are ignored and candidate chain rotates evenly across Neon and Astra.
  const neonAheadPools = [{ label: "Neon", tier: 0, score: 80, out: false }];
  const neonOutPools = [{ label: "Neon", tier: 3, score: -Infinity, out: true }];
  assert.deepEqual(
    orderSeat(saved.allocation.seats.leadMain, neonOutPools, { considerQuota: false }).picks.map((e) => e.model),
    [NEON, ASTRA],
  );
  const first = resolveSeatCandidates({ seatId: "leadMain", allocation: saved.allocation, pools: neonAheadPools });
  const second = resolveSeatCandidates({ seatId: "leadMain", allocation: saved.allocation, pools: neonAheadPools });
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.notEqual(first[0].model, second[0].model);
  assert.deepEqual(new Set([first[0].model, second[0].model]), new Set([NEON, ASTRA]));

  // Cross-family verifier preference still applies even when considerQuota is false.
  const verifierPick = resolveSeatCandidates({
    seatId: "verifier",
    allocation: saved.allocation,
    pools: neonAheadPools,
    preferDifferentFamilyFrom: [NEON],
  });
  assert.equal(verifierPick[0].model, ASTRA);

  // Adding/removing notes and adopting defaults preserve considerQuota: false.
  mutateAllocationNotes({ action: "add", text: "Spread across Neon and Astra" }, { env, connected });
  assert.equal(readAllocation({ env, connected }).allocation.considerQuota, false);
  writeAllocation({ adoptDefaults: true }, { env, connected });
  assert.equal(readAllocation({ env, connected }).allocation.considerQuota, false);
});
