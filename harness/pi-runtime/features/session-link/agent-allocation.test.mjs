import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULTS_VERSION,
  SEAT_IDS,
  SELECTION_MODES,
  anySeatUsesQuotaSpread,
  defaultAllocation,
  detectConnected,
  formatAllocation,
  formatSeatPicks,
  injectModelGuideAllocation,
  modelPool,
  mutateAllocationNotes,
  normalizeAllocation,
  orderSeat,
  readAllocation,
  resetRoundRobinState,
  resolveSeat,
  resolveSeatCandidates,
  resolveWorkerCandidates,
  seatSource,
  seatUsesQuotaSpread,
  writeAllocation,
} from "./agent-allocation.mjs";
import { slimToolDescription, SLIM_DESCRIPTIONS } from "../parity-gaps/slim.mjs";

const OPUS = "anthropic/claude-opus-5-5";
const OPUS_SUB = "anthropic/claude-opus-5-5-sub";
const SONNET = "anthropic/claude-sonnet-5-5";
const HAIKU = "anthropic/claude-haiku-5-5";
const NEON = "agy/main/gemini-4-neon";
const ASTRA = "openai-codex/gpt-6.3-astra";
const SOL = "openai-codex/gpt-6.1-sol";
const SOL62 = "openai-codex/gpt-6.2-sol";

const PERSONAL = {
  seats: {
    leadMain: {
      models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }, { model: OPUS_SUB, effort: "high" }],
      selectionMode: "quota",
    },
    leadLight: {
      models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
      selectionMode: "quota",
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

test("normalizing keeps valid models and efforts, migrates legacy usual/reserve and spreadQuota without loss, and drops invalid entries", () => {
  assert.deepEqual([...SELECTION_MODES], ["quota", "priority", "random", "round-robin", "custom"]);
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
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
    selectionMode: "custom",
    selectionNote: "Use Neon for quick docs",
  });
  assert.equal(seats.owner, null);
  assert.equal("mystery" in seats, false);
  assert.deepEqual(rules, [
    { kind: "fixed", work: "video", model: OPUS, effort: "high" },
    { kind: "avoid", seat: "verifier", models: [ASTRA] },
    { kind: "note", text: "use Gemini Task" },
  ]);
});

test("a fresh install starts from its connected providers across all 8 combinations + API-only fallbacks", (t) => {
  assert.equal(SEAT_IDS.length, 8);

  // 1. All-3: Claude + AGY + Codex in one unified list with quota spread
  const all3 = defaultAllocation(new Set(["anthropic", "agy", "openai-codex"]));
  assert.deepEqual(all3.seats.leadMain, {
    models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }],
    selectionMode: "quota",
    selectionNote: "",
  });
  assert.deepEqual(all3.seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }, { model: SOL62, effort: "medium" }],
    selectionMode: "quota",
    selectionNote: "",
  });
  assert.deepEqual(all3.seats.workerMain, {
    models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "medium" }, { model: SOL62, effort: "medium" }],
    selectionMode: "quota",
    selectionNote: "",
  });
  assert.deepEqual(all3.seats.workerLight, {
    models: [{ model: HAIKU, effort: "high" }, { model: NEON, effort: "low" }, { model: SOL62, effort: "low" }],
    selectionMode: "quota",
    selectionNote: "",
  });

  // 2. Claude-only: single ordered list in priority order (Opus -> Sonnet, etc.)
  const claudeOnly = defaultAllocation(new Set(["anthropic"]));
  assert.deepEqual(claudeOnly.seats.leadMain, {
    models: [{ model: OPUS, effort: "high" }, { model: SONNET, effort: "high" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(claudeOnly.seats.leadLight, {
    models: [{ model: SONNET, effort: "high" }, { model: HAIKU, effort: "high" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(claudeOnly.seats.workerMain, {
    models: [{ model: SONNET, effort: "high" }, { model: OPUS, effort: "high" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(claudeOnly.seats.workerLight, {
    models: [{ model: HAIKU, effort: "high" }, { model: SONNET, effort: "medium" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(claudeOnly.rules, []);

  // 3. AGY-only (never uses Hydrogen in AGY agent seats)
  const agyOnly = defaultAllocation(new Set(["agy"]));
  assert.deepEqual(agyOnly.seats.leadMain, {
    models: [{ model: NEON, effort: "high" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(agyOnly.seats.leadLight, {
    models: [{ model: NEON, effort: "low" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(agyOnly.seats.workerMain, {
    models: [{ model: NEON, effort: "medium" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(agyOnly.seats.workerLight, {
    models: [{ model: NEON, effort: "low" }],
    selectionMode: "priority",
    selectionNote: "",
  });

  // 4. Codex-only
  const codexOnly = defaultAllocation(new Set(["openai-codex"]));
  assert.deepEqual(codexOnly.seats.leadMain, {
    models: [{ model: ASTRA, effort: "high" }, { model: SOL62, effort: "high" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(codexOnly.seats.leadLight, {
    models: [{ model: SOL62, effort: "medium" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(codexOnly.seats.workerMain, {
    models: [{ model: SOL62, effort: "medium" }, { model: ASTRA, effort: "medium" }],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(codexOnly.seats.workerLight, {
    models: [{ model: SOL62, effort: "low" }],
    selectionMode: "priority",
    selectionNote: "",
  });

  // 5. Claude + AGY
  const claudeAgy = defaultAllocation(new Set(["anthropic", "agy"]));
  assert.deepEqual(claudeAgy.seats.leadMain.models, [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }]);
  assert.equal(claudeAgy.seats.leadMain.selectionMode, "quota");
  assert.deepEqual(claudeAgy.seats.workerMain.models, [{ model: SONNET, effort: "high" }, { model: NEON, effort: "medium" }]);

  // 6. Claude + Codex
  const claudeCodex = defaultAllocation(new Set(["anthropic", "openai-codex"]));
  assert.deepEqual(claudeCodex.seats.leadMain.models, [{ model: OPUS, effort: "high" }, { model: ASTRA, effort: "high" }]);
  assert.deepEqual(claudeCodex.seats.workerLight.models, [{ model: HAIKU, effort: "high" }, { model: SOL62, effort: "low" }]);

  // 7. AGY + Codex
  const agyCodex = defaultAllocation(new Set(["agy", "openai-codex"]));
  assert.deepEqual(agyCodex.seats.leadMain.models, [{ model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }]);
  assert.deepEqual(agyCodex.seats.workerMain.models, [{ model: NEON, effort: "medium" }, { model: SOL62, effort: "medium" }]);

  // 8. API-only fallbacks (DeepSeek / OpenGateway / Google / xAI / NanoGPT)
  const apiMulti = defaultAllocation(new Set(["b-ai", "google", "xai", "nanogpt"]));
  assert.deepEqual(apiMulti.seats.leadMain.models, [
    { model: "b-ai/deepseek-v4.1-flash", effort: null },
    { model: "google/gemini-4-hydrogen", effort: "high" },
    { model: "xai/grok-4.7", effort: "medium" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  assert.equal(apiMulti.seats.leadMain.selectionMode, "priority");
  assert.deepEqual(apiMulti.seats.workerLight.models, [
    { model: "b-ai/deepseek-v4.1-flash", effort: null },
    { model: "google/gemini-4-hydrogen", effort: "medium" },
    { model: "xai/grok-4.7", effort: "low" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  const openGatewayOnly = defaultAllocation(new Set(["opengateway"]));
  assert.deepEqual(openGatewayOnly.seats.workerMain, {
    models: [
      { model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: "high" },
      { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: "low" },
    ],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(openGatewayOnly.seats.workerLight, {
    models: [
      { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: "low" },
      { model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: "high" },
    ],
    selectionMode: "priority",
    selectionNote: "",
  });
  assert.deepEqual(defaultAllocation(new Set()).seats.leadMain, { models: [], selectionMode: "quota", selectionNote: "" });

  const home = tempHome(t);
  mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({ anthropic: { access: "x" }, xai: {} }));
  mkdirSync(join(home, ".rubato", "t3-home", "userdata"), { recursive: true });
  writeFileSync(join(home, ".rubato", "t3-home", "userdata", "settings.json"),
    JSON.stringify({ providerInstances: { a: { driver: "antigravity", enabled: true } } }));
  assert.deepEqual([...detectConnected({ HOME: home })].sort(), ["agy", "anthropic"]);
  assert.deepEqual(
    [...detectConnected({ HOME: home, DEEPSEEK_API_KEY: "d", GEMINI_API_KEY: "g", XAI_API_KEY: "x", NANOGPT_API_KEY: "n", OPENGATEWAY_API_KEY: "o" })].sort(),
    ["agy", "anthropic", "b-ai", "google", "nanogpt", "opengateway", "xai"],
  );
  const { stored, allocation, recommendedModels } = readAllocation({ env: { HOME: home } });
  assert.equal(stored, null);
  assert.deepEqual(allocation.seats.leadMain.models.map((entry) => entry.model), [OPUS, NEON]);
  // Defaults stay subscription-only when subscriptions are connected, while dropdown recommendations include API models too.
  assert.ok(recommendedModels.workerMain.some((e) => e.model === "opengateway/deepseek/deepseek-v4.1-flash-ultrafast" && e.effort === "high"));
  assert.ok(recommendedModels.workerLight.some((e) => e.model === "opengateway/deepseek/deepseek-v4.1-flash-eco" && e.effort === "low"));
  assert.ok(recommendedModels.workerMain.some((e) => e.model === "xai/grok-4.7" && e.effort === "medium"));
  assert.ok(recommendedModels.workerLight.some((e) => e.model === "xai/grok-4.7" && e.effort === "low"));
  assert.ok(recommendedModels.owner.some((e) => e.model === OPUS && e.effort === "high"));
  assert.ok(recommendedModels.owner.some((e) => e.model === "xai/grok-4.7" && e.effort === "medium"));
});

test("resolveWorkerCandidates resolves unified workerMain/workerLight chains with spreadQuota, avoid rules, and overrides", () => {
  const all3 = defaultAllocation(new Set(["anthropic", "agy", "openai-codex"]));
  const mainChain = resolveWorkerCandidates({ tier: "main", allocation: all3 });
  assert.deepEqual(mainChain, [
    { model: SONNET, effort: "high" },
    { model: NEON, effort: "medium" },
    { model: SOL62, effort: "medium" },
  ]);
  const lightChain = resolveWorkerCandidates({ tier: "light", allocation: all3 });
  assert.deepEqual(lightChain, [
    { model: HAIKU, effort: "high" },
    { model: NEON, effort: "low" },
    { model: SOL62, effort: "low" },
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
  assert.deepEqual(resolveWorkerCandidates({ tier: "main", allocation: withAvoid }).map((c) => c.model), [NEON, SOL62]);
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
  assert.deepEqual(saved.stored.seats.leadMain, { ...PERSONAL.seats.leadMain, selectionNote: "" });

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

test("formatAllocation renders per-seat selection modes and rules", () => {
  const allocation = normalizeAllocation({ ...PERSONAL, rules: [...PERSONAL.rules, { kind: "note", text: "Gemini Task has its own quota." }] });
  assert.equal(formatAllocation(allocation, ["owner", "verifier"]), [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    `- Team owner: ${OPUS} (high), ${NEON} (medium), ${OPUS_SUB} (high) [quota spread]`,
    `- Team verifier: ${OPUS} (high), ${NEON} (medium), ${OPUS_SUB} (high) [quota spread]; never ${ASTRA}, ${SOL}`,
    `- 영상, 디자인, in any seat: ${OPUS} (high)`,
    "- Only with the user's approval: anthropic/claude-fable-5-2, xai/grok-4.7",
    "- Note: Gemini Task has its own quota.",
    "Seats marked [quota spread] take turns by quota headroom and pace (the Recommend order in the Quota line or `rubato auth usage`). Other seats follow their listed order. If every model in a seat is out or unavailable, check the rules/notes below and pass an explicit model override.",
  ].join("\n"));
  assert.match(formatAllocation(defaultAllocation(new Set()), ["leadMain"]), /- Lead main: no model set \(use the default model\)/);

  const priorityOnly = normalizeAllocation({
    seats: {
      leadMain: { models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }], selectionMode: "priority" },
      leadLight: { models: [{ model: SONNET, effort: "high" }], selectionMode: "quota" },
      workerMain: { models: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "medium" }], selectionMode: "custom", selectionNote: "Use Neon for UI" },
    },
    rules: [],
  });
  assert.equal(anySeatUsesQuotaSpread(priorityOnly), false);
  const renderedPriority = formatAllocation(priorityOnly, ["leadMain", "leadLight", "workerMain"]);
  assert.match(renderedPriority, /- Lead main: .* \[listed order\]/);
  assert.match(renderedPriority, /- Browser & Computer use main: .* \[custom: Use Neon for UI\]/);
  assert.doesNotMatch(renderedPriority, /rubato auth usage|quota headroom/);
});

test("orderSeat and resolveSeatCandidates honor quota, priority, random, round-robin, and custom modes", () => {
  resetRoundRobinState();
  const seat = normalizeAllocation(PERSONAL).seats.leadMain;
  assert.equal(modelPool(OPUS), "Claude");
  assert.equal(modelPool(OPUS_SUB), "Claude sub");
  assert.equal(modelPool(NEON), "Neon");
  assert.equal(modelPool("agy/sub/gemini-4-neon"), null);
  assert.equal(modelPool(ASTRA), null);

  const neonAhead = [
    { label: "Claude", out: false, tier: 0, score: 9 },
    { label: "Neon", out: false, tier: 0, score: 14 },
    { label: "Claude sub", out: false, tier: 2, score: 20 },
  ];
  assert.deepEqual(orderSeat(seat, neonAhead).picks.map((entry) => entry.model), [NEON, OPUS, OPUS_SUB]);
  assert.deepEqual(orderSeat(seat, []).picks.map((entry) => entry.model), [OPUS, NEON, OPUS_SUB]);

  const claudeOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: false, tier: 1, score: 2 }];
  assert.deepEqual(orderSeat(seat, claudeOut).picks.map((entry) => entry.model), [NEON, OPUS_SUB]);

  const allOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: true, tier: 3, score: -Infinity }];
  assert.deepEqual(orderSeat(seat, allOut), { picks: [{ model: OPUS_SUB, effort: "high" }] });

  const mixed = { models: [{ model: ASTRA, effort: null }, { model: OPUS, effort: "high" }], selectionMode: "quota", selectionNote: "" };
  assert.deepEqual(orderSeat(mixed, neonAhead).picks.map((entry) => entry.model), [OPUS, ASTRA]);

  const allocation = normalizeAllocation(PERSONAL);
  assert.equal(
    formatSeatPicks(allocation, ["leadMain", "leadLight"], allOut),
    `Lead main → ${OPUS_SUB} (high) | Lead light → every model is out`,
  );
  assert.equal(formatSeatPicks(allocation, ["leadLight"], neonAhead), `Lead light → ${NEON} (low) > ${SONNET} (high)`);
  const subOut = [...allOut, { label: "Claude sub", out: true, tier: 3, score: -Infinity }];
  assert.equal(formatSeatPicks(allocation, ["leadMain"], subOut), "Lead main → every model is out");

  // Priority order preserves listed order even if Neon has higher quota score, while skipping 0% pools.
  const noSpread = { ...seat, selectionMode: "priority" };
  assert.equal(seatUsesQuotaSpread(noSpread), false);
  assert.deepEqual(orderSeat(noSpread, neonAhead).picks.map((entry) => entry.model), [OPUS, NEON, OPUS_SUB]);
  assert.deepEqual(orderSeat(noSpread, claudeOut).picks.map((entry) => entry.model), [NEON, OPUS_SUB]);

  // Round-robin rotates cleanly across consecutive resolveSeatCandidates calls.
  const rrAlloc = normalizeAllocation({
    seats: {
      leadMain: {
        models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }],
        selectionMode: "round-robin",
      },
    },
    rules: [],
  });
  assert.equal(resolveSeatCandidates({ seatId: "leadMain", allocation: rrAlloc })[0].model, OPUS);
  assert.equal(resolveSeatCandidates({ seatId: "leadMain", allocation: rrAlloc })[0].model, NEON);
  assert.equal(resolveSeatCandidates({ seatId: "leadMain", allocation: rrAlloc })[0].model, ASTRA);
  assert.equal(resolveSeatCandidates({ seatId: "leadMain", allocation: rrAlloc })[0].model, OPUS);

  // Random uses injected PRNG deterministically.
  const randAlloc = normalizeAllocation({
    seats: {
      leadMain: {
        models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }, { model: ASTRA, effort: "high" }],
        selectionMode: "random",
      },
    },
    rules: [],
  });
  assert.deepEqual(
    resolveSeatCandidates({ seatId: "leadMain", allocation: randAlloc, random: () => 0 }).map((c) => c.model),
    [NEON, ASTRA, OPUS],
  );

  // Custom condition falls back to listed order for harness auto-pick.
  const customAlloc = normalizeAllocation({
    seats: {
      leadMain: {
        models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }],
        selectionMode: "custom",
        selectionNote: "Use Neon for quick checks",
      },
    },
    rules: [],
  });
  assert.deepEqual(
    resolveSeatCandidates({ seatId: "leadMain", allocation: customAlloc, pools: neonAhead }).map((c) => c.model),
    [OPUS, NEON],
  );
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

test("injectModelGuideAllocation injects live allocation into public model-guide/SKILL.md and conditionally omits quota spread prose", () => {
  const skillPath = join(import.meta.dirname, "../../../skills/model-guide/SKILL.md");
  const rawSkill = readFileSync(skillPath, "utf8");
  // Public skill file must never contain personal notes or accounts.
  assert.doesNotMatch(rawSkill, /claude-opus-5-5-sub|gemini-4-neon|영상, 디자인/);

  const withSpread = normalizeAllocation(PERSONAL);
  const renderedSpread = injectModelGuideAllocation(rawSkill, withSpread);
  assert.match(renderedSpread, /## Current allocation\n\nModel allocation from Settings › Models/);
  assert.match(renderedSpread, /- Lead main: anthropic\/claude-opus-5-5 \(high\), agy\/main\/gemini-4-neon \(medium\), anthropic\/claude-opus-5-5-sub \(high\) \[quota spread\]/);
  assert.match(renderedSpread, /## Spread by quota/);
  assert.match(renderedSpread, /rubato auth usage/);
  assert.doesNotMatch(renderedSpread, /RUBATO_LIVE_ALLOCATION|RUBATO_QUOTA_SPREAD/);

  const noSpread = normalizeAllocation({
    seats: {
      leadMain: { models: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }], selectionMode: "priority" },
      leadLight: { models: [{ model: SONNET, effort: "high" }], selectionMode: "quota" },
    },
    rules: [{ kind: "note", text: "Prefer Opus for architecture." }],
  });
  const renderedNoSpread = injectModelGuideAllocation(rawSkill, noSpread);
  assert.match(renderedNoSpread, /- Lead main: .* \[listed order\]/);
  assert.match(renderedNoSpread, /- Note: Prefer Opus for architecture\./);
  assert.doesNotMatch(renderedNoSpread, /## Spread by quota/);
  assert.doesNotMatch(renderedNoSpread, /rubato auth usage/);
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
  const saved = JSON.parse(readFileSync(configPath, "utf8"));
  assert.deepEqual(saved.seats.leadMain.models, [...usual, ...reserve]);
  const { stored } = readAllocation({ configPath, connected: new Set() });
  assert.deepEqual(stored.seats.leadMain.models, [...usual, ...reserve]);
});

test("dropdown recommendations keep the effort of connected single-provider fallback models", (t) => {
  const env = { HOME: tempHome(t) };
  const codex = readAllocation({ env, connected: new Set(["openai-codex"]) });
  assert.deepEqual(codex.recommendedModels.workerMain.find((entry) => entry.model === ASTRA),
    { model: ASTRA, effort: "medium" });
  assert.ok(codex.recommendedModels.workerMain.some((entry) => entry.model === "xai/grok-4.7"));
  assert.ok(codex.defaults.seats.workerMain.models.every((entry) => entry.model.startsWith("openai-codex/")));

  const gateway = readAllocation({ env, connected: new Set(["opengateway"]) });
  for (const seatId of ["workerMain", "workerLight"]) {
    for (const entry of gateway.defaults.seats[seatId].models) {
      assert.deepEqual(gateway.recommendedModels[seatId].find((item) => item.model === entry.model), entry);
    }
  }
});
