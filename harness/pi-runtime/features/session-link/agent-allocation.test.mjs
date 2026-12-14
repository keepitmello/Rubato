import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULTS_VERSION,
  SEAT_IDS,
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
  resolveSeat,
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

// The shape this Mac starts from (the table model-guide used to carry).
const PERSONAL = {
  seats: {
    leadMain: { usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }], reserve: [{ model: OPUS_SUB, effort: "high" }] },
    leadLight: { usual: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }], reserve: [] },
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

test("normalizing keeps valid models and efforts, drops the rest, and keeps a usual model out of the reserve", () => {
  const { seats, rules } = normalizeAllocation({
    seats: {
      leadMain: {
        usual: [{ model: OPUS, effort: "high" }, { model: "not a model", effort: "high" }, { model: NEON, effort: "loud" }, OPUS],
        reserve: [{ model: OPUS }, { model: OPUS_SUB, effort: "high" }],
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
    usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: null }],
    reserve: [{ model: OPUS_SUB, effort: "high" }],
    spreadQuota: true,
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

  // 1. All-3: Claude + AGY (quota spread) + Codex (reserve)
  const all3 = defaultAllocation(new Set(["anthropic", "agy", "openai-codex"]));
  assert.deepEqual(all3.seats.leadMain, {
    usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }],
    reserve: [{ model: ASTRA, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(all3.seats.leadLight, {
    usual: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "low" }],
    reserve: [{ model: SOL62, effort: "medium" }],
    spreadQuota: true,
  });
  assert.deepEqual(all3.seats.workerMain, {
    usual: [{ model: SONNET, effort: "high" }, { model: NEON, effort: "medium" }],
    reserve: [{ model: SOL62, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(all3.seats.workerLight, {
    usual: [{ model: HAIKU, effort: "high" }, { model: NEON, effort: "low" }],
    reserve: [{ model: SOL62, effort: "low" }],
    spreadQuota: true,
  });

  // 2. Claude-only
  const claudeOnly = defaultAllocation(new Set(["anthropic"]));
  assert.deepEqual(claudeOnly.seats.leadMain, {
    usual: [{ model: OPUS, effort: "high" }],
    reserve: [{ model: SONNET, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(claudeOnly.seats.leadLight, {
    usual: [{ model: SONNET, effort: "high" }],
    reserve: [{ model: HAIKU, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(claudeOnly.seats.workerMain, {
    usual: [{ model: SONNET, effort: "high" }],
    reserve: [{ model: OPUS, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(claudeOnly.seats.workerLight, {
    usual: [{ model: HAIKU, effort: "high" }],
    reserve: [{ model: SONNET, effort: "medium" }],
    spreadQuota: true,
  });
  assert.deepEqual(claudeOnly.rules, []);

  // 3. AGY-only (never uses Hydrogen in AGY agent seats)
  const agyOnly = defaultAllocation(new Set(["agy"]));
  assert.deepEqual(agyOnly.seats.leadMain, {
    usual: [{ model: NEON, effort: "high" }],
    reserve: [{ model: NEON, effort: "medium" }],
    spreadQuota: true,
  });
  assert.deepEqual(agyOnly.seats.leadLight, {
    usual: [{ model: NEON, effort: "low" }],
    reserve: [],
    spreadQuota: true,
  });
  assert.deepEqual(agyOnly.seats.workerMain, {
    usual: [{ model: NEON, effort: "medium" }],
    reserve: [{ model: NEON, effort: "low" }],
    spreadQuota: true,
  });
  assert.deepEqual(agyOnly.seats.workerLight, {
    usual: [{ model: NEON, effort: "low" }],
    reserve: [],
    spreadQuota: true,
  });

  // 4. Codex-only
  const codexOnly = defaultAllocation(new Set(["openai-codex"]));
  assert.deepEqual(codexOnly.seats.leadMain, {
    usual: [{ model: ASTRA, effort: "high" }],
    reserve: [{ model: SOL62, effort: "high" }],
    spreadQuota: true,
  });
  assert.deepEqual(codexOnly.seats.leadLight, {
    usual: [{ model: SOL62, effort: "medium" }],
    reserve: [{ model: SOL62, effort: "low" }],
    spreadQuota: true,
  });
  assert.deepEqual(codexOnly.seats.workerMain, {
    usual: [{ model: SOL62, effort: "high" }],
    reserve: [{ model: ASTRA, effort: "medium" }],
    spreadQuota: true,
  });
  assert.deepEqual(codexOnly.seats.workerLight, {
    usual: [{ model: SOL62, effort: "low" }],
    reserve: [{ model: SOL62, effort: "medium" }],
    spreadQuota: true,
  });

  // 5. Claude + AGY
  const claudeAgy = defaultAllocation(new Set(["anthropic", "agy"]));
  assert.deepEqual(claudeAgy.seats.leadMain.usual, [{ model: OPUS, effort: "high" }, { model: NEON, effort: "high" }]);
  assert.deepEqual(claudeAgy.seats.leadMain.reserve, []);
  assert.deepEqual(claudeAgy.seats.workerMain.usual, [{ model: SONNET, effort: "high" }, { model: NEON, effort: "medium" }]);
  assert.deepEqual(claudeAgy.seats.workerMain.reserve, []);

  // 6. Claude + Codex
  const claudeCodex = defaultAllocation(new Set(["anthropic", "openai-codex"]));
  assert.deepEqual(claudeCodex.seats.leadMain.usual, [{ model: OPUS, effort: "high" }]);
  assert.deepEqual(claudeCodex.seats.leadMain.reserve, [{ model: ASTRA, effort: "high" }]);
  assert.deepEqual(claudeCodex.seats.workerLight.usual, [{ model: HAIKU, effort: "high" }]);
  assert.deepEqual(claudeCodex.seats.workerLight.reserve, [{ model: SOL62, effort: "low" }]);

  // 7. AGY + Codex
  const agyCodex = defaultAllocation(new Set(["agy", "openai-codex"]));
  assert.deepEqual(agyCodex.seats.leadMain.usual, [{ model: NEON, effort: "high" }]);
  assert.deepEqual(agyCodex.seats.leadMain.reserve, [{ model: ASTRA, effort: "high" }]);
  assert.deepEqual(agyCodex.seats.workerMain.usual, [{ model: NEON, effort: "medium" }]);
  assert.deepEqual(agyCodex.seats.workerMain.reserve, [{ model: SOL62, effort: "high" }]);

  // 8. API-only fallbacks (DeepSeek / OpenGateway / Google / xAI / NanoGPT)
  const apiMulti = defaultAllocation(new Set(["b-ai", "google", "xai", "nanogpt"]));
  assert.deepEqual(apiMulti.seats.leadMain.usual, [{ model: "b-ai/deepseek-v4.1-flash", effort: null }]);
  assert.deepEqual(apiMulti.seats.leadMain.reserve, [
    { model: "google/gemini-4-hydrogen", effort: "high" },
    { model: "xai/grok-4.7", effort: "medium" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  assert.deepEqual(apiMulti.seats.workerLight.reserve, [
    { model: "google/gemini-4-hydrogen", effort: "medium" },
    { model: "xai/grok-4.7", effort: "low" },
    { model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low" },
  ]);
  const openGatewayOnly = defaultAllocation(new Set(["opengateway"]));
  assert.deepEqual(openGatewayOnly.seats.workerMain, {
    usual: [{ model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: null }],
    reserve: [{ model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: null }],
    spreadQuota: true,
  });
  assert.deepEqual(defaultAllocation(new Set()).seats.leadMain, { usual: [], reserve: [], spreadQuota: true });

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
  const { stored, allocation } = readAllocation({ env: { HOME: home } });
  assert.equal(stored, null);
  assert.deepEqual(allocation.seats.leadMain.usual.map((entry) => entry.model), [OPUS, NEON]);
});

test("resolveWorkerCandidates resolves unified workerMain/workerLight chains with spreadQuota, avoid rules, and overrides", () => {
  const all3 = defaultAllocation(new Set(["anthropic", "agy", "openai-codex"]));
  const mainChain = resolveWorkerCandidates({ tier: "main", allocation: all3 });
  assert.deepEqual(mainChain, [
    { model: SONNET, effort: "high" },
    { model: NEON, effort: "medium" },
    { model: SOL62, effort: "high" },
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
  assert.deepEqual(saved.stored.seats.leadMain, { ...PERSONAL.seats.leadMain, spreadQuota: true });

  const { allocation } = saved;
  assert.equal(seatSource(allocation, "subagentMain"), "leadMain");
  assert.equal(seatSource(allocation, "subagentLight"), "leadLight");
  assert.deepEqual(resolveSeat(allocation, "owner").usual, PERSONAL.seats.leadMain.usual);
  // The verifier copies the lead's lists, minus the models a rule keeps out of it.
  assert.deepEqual(resolveSeat(allocation, "verifier").avoid, [ASTRA, SOL]);

  writeAllocation({ seats: { leadMain: null, leadLight: PERSONAL.seats.leadLight } }, { env, connected });
  assert.deepEqual(readAllocation({ env, connected }).allocation.seats.leadMain.usual, [{ model: OPUS, effort: "high" }]);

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
  assert.deepEqual(read.allocation.seats.leadMain.usual, [{ model: OPUS, effort: "high" }]);
});

test("formatAllocation renders per-seat quota-spread vs priority-order mode and rules", () => {
  const allocation = normalizeAllocation({ ...PERSONAL, rules: [...PERSONAL.rules, { kind: "note", text: "Gemini Task has its own quota." }] });
  assert.equal(formatAllocation(allocation, ["owner", "verifier"]), [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    `- Team owner: usual ${OPUS} (high), ${NEON} (medium) [quota spread]; reserve ${OPUS_SUB} (high)`,
    `- Team verifier: usual ${OPUS} (high), ${NEON} (medium) [quota spread]; reserve ${OPUS_SUB} (high); never ${ASTRA}, ${SOL}`,
    `- 영상, 디자인, in any seat: ${OPUS} (high)`,
    "- Only with the user's approval: anthropic/claude-fable-5-2, xai/grok-4.7",
    "- Note: Gemini Task has its own quota.",
    "Seats marked [quota spread] take turns by quota headroom and pace (the Recommend order in the Quota line or `rubato auth usage`); other seats follow their listed priority order. Use a reserve model only when every usual model is out.",
  ].join("\n"));
  assert.match(formatAllocation(defaultAllocation(new Set()), ["leadMain"]), /- Lead main: no usual model set \(use the default model\)/);

  const priorityOnly = normalizeAllocation({
    seats: {
      leadMain: { usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }], reserve: [], spreadQuota: false },
      leadLight: { usual: [{ model: SONNET, effort: "high" }], reserve: [], spreadQuota: true },
    },
    rules: [],
  });
  assert.equal(anySeatUsesQuotaSpread(priorityOnly), false);
  const renderedPriority = formatAllocation(priorityOnly, ["leadMain", "leadLight"]);
  assert.match(renderedPriority, /- Lead main: usual .* \[priority order\]/);
  assert.doesNotMatch(renderedPriority, /rubato auth usage|quota headroom/);
});

test("a seat's models go in quota order, and reserve only when every usual model is out", () => {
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
  assert.deepEqual(orderSeat(seat, neonAhead).picks.map((entry) => entry.model), [NEON, OPUS]);
  assert.deepEqual(orderSeat(seat, []).picks.map((entry) => entry.model), [OPUS, NEON]);

  const claudeOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: false, tier: 1, score: 2 }];
  assert.deepEqual(orderSeat(seat, claudeOut).picks.map((entry) => entry.model), [NEON]);

  const allOut = [{ label: "Claude", out: true, tier: 3, score: -Infinity }, { label: "Neon", out: true, tier: 3, score: -Infinity }];
  assert.deepEqual(orderSeat(seat, allOut), { picks: [{ model: OPUS_SUB, effort: "high" }], reserve: true });

  const mixed = { usual: [{ model: ASTRA, effort: null }, { model: OPUS, effort: "high" }], reserve: [] };
  assert.deepEqual(orderSeat(mixed, neonAhead).picks.map((entry) => entry.model), [OPUS, ASTRA]);

  const allocation = normalizeAllocation(PERSONAL);
  assert.equal(
    formatSeatPicks(allocation, ["leadMain", "leadLight"], allOut),
    `Lead main → reserve ${OPUS_SUB} (high) | Lead light → every model is out`,
  );
  assert.equal(formatSeatPicks(allocation, ["leadLight"], neonAhead), `Lead light → ${NEON} (low) > ${SONNET} (high)`);
  const subOut = [...allOut, { label: "Claude sub", out: true, tier: 3, score: -Infinity }];
  assert.equal(formatSeatPicks(allocation, ["leadMain"], subOut), "Lead main → every model is out");

  // When spreadQuota is false, listed priority order is preserved even if Neon has higher quota score,
  // while an exhausted (0%) pool is still skipped.
  const noSpread = { ...seat, spreadQuota: false };
  assert.equal(seatUsesQuotaSpread(noSpread), false);
  assert.deepEqual(orderSeat(noSpread, neonAhead).picks.map((entry) => entry.model), [OPUS, NEON]);
  assert.deepEqual(orderSeat(noSpread, claudeOut).picks.map((entry) => entry.model), [NEON]);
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
  assert.equal(noted.status.allocation.seats.leadMain.reserve[0].model, ASTRA);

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
  assert.deepEqual(dismissed.stored.seats.leadMain.usual, [{ model: OPUS, effort: "high" }]);
  assert.deepEqual(dismissed.stored.rules, [{ kind: "note", text: "Keep this note." }]);

  // 5. Adopting defaults resets customized seats to null while preserving rules & notes.
  const adopted = writeAllocation({ adoptDefaults: true }, { env, connected });
  assert.equal(adopted.hasCustomSeats, false);
  assert.equal(adopted.defaultsUpdate.available, false);
  assert.equal(adopted.stored.seats.leadMain, null);
  assert.deepEqual(adopted.stored.rules, [{ kind: "note", text: "Keep this note." }]);
  assert.equal(adopted.allocation.seats.leadMain.reserve[0].model, ASTRA);
});

test("injectModelGuideAllocation injects live allocation into public model-guide/SKILL.md and conditionally omits quota spread prose", () => {
  const skillPath = join(import.meta.dirname, "../../../skills/model-guide/SKILL.md");
  const rawSkill = readFileSync(skillPath, "utf8");
  // Public skill file must never contain personal notes or accounts.
  assert.doesNotMatch(rawSkill, /claude-opus-5-5-sub|gemini-4-neon|영상, 디자인/);

  const withSpread = normalizeAllocation(PERSONAL);
  const renderedSpread = injectModelGuideAllocation(rawSkill, withSpread);
  assert.match(renderedSpread, /## Current allocation\n\nModel allocation from Settings › Models/);
  assert.match(renderedSpread, /- Lead main: usual anthropic\/claude-opus-5-5 \(high\), agy\/main\/gemini-4-neon \(medium\) \[quota spread\]/);
  assert.match(renderedSpread, /## Spread by quota/);
  assert.match(renderedSpread, /rubato auth usage/);
  assert.doesNotMatch(renderedSpread, /RUBATO_LIVE_ALLOCATION|RUBATO_QUOTA_SPREAD/);

  const noSpread = normalizeAllocation({
    seats: {
      leadMain: { usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }], reserve: [], spreadQuota: false },
      leadLight: { usual: [{ model: SONNET, effort: "high" }], reserve: [], spreadQuota: true },
    },
    rules: [{ kind: "note", text: "Prefer Opus for architecture." }],
  });
  const renderedNoSpread = injectModelGuideAllocation(rawSkill, noSpread);
  assert.match(renderedNoSpread, /- Lead main: usual .* \[priority order\]/);
  assert.match(renderedNoSpread, /- Note: Prefer Opus for architecture\./);
  assert.doesNotMatch(renderedNoSpread, /## Spread by quota/);
  assert.doesNotMatch(renderedNoSpread, /rubato auth usage/);
});
