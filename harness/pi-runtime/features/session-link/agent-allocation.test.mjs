import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  TOOL_DESCRIPTION_SUFFIX,
  allocationSuffix,
  defaultAllocation,
  detectConnected,
  formatAllocation,
  formatSeatPicks,
  installToolDescriptionAllocation,
  modelPool,
  normalizeAllocation,
  orderSeat,
  readAllocation,
  resolveSeat,
  seatSource,
  writeAllocation,
} from "./agent-allocation.mjs";
import { slimToolDescription, SLIM_DESCRIPTIONS } from "../parity-gaps/slim.mjs";

const OPUS = "anthropic/claude-opus-5-5";
const OPUS_SUB = "anthropic/claude-opus-5-5-sub";
const SONNET = "anthropic/claude-sonnet-5-5";
const NEON = "agy/main/gemini-4-neon";
const ASTRA = "openai-codex/gpt-6-astra";
const SOL = "openai-codex/gpt-6.1-sol";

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
  });
  assert.equal(seats.owner, null);
  assert.equal("mystery" in seats, false);
  assert.deepEqual(rules, [
    { kind: "fixed", work: "video", model: OPUS, effort: "high" },
    { kind: "avoid", seat: "verifier", models: [ASTRA] },
    { kind: "note", text: "use Gemini Task" },
  ]);
});

test("a fresh install starts from its connected providers, not a personal table", (t) => {
  assert.deepEqual(defaultAllocation(new Set(["anthropic", "agy", "openai-codex"])).seats.leadMain, {
    usual: [{ model: OPUS, effort: "high" }, { model: NEON, effort: "medium" }],
    reserve: [{ model: ASTRA, effort: "high" }],
  });
  assert.deepEqual(defaultAllocation(new Set(["openai-codex"])).seats.leadLight, { usual: [{ model: SOL, effort: "medium" }], reserve: [] });
  assert.deepEqual(defaultAllocation(new Set()).seats.leadMain, { usual: [], reserve: [] });
  assert.deepEqual(defaultAllocation(new Set(["anthropic"])).rules, []);

  const home = tempHome(t);
  mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({ anthropic: { access: "x" }, xai: {} }));
  mkdirSync(join(home, ".rubato", "t3-home", "userdata"), { recursive: true });
  writeFileSync(join(home, ".rubato", "t3-home", "userdata", "settings.json"),
    JSON.stringify({ providerInstances: { a: { driver: "antigravity", enabled: true } } }));
  assert.deepEqual([...detectConnected({ HOME: home })].sort(), ["agy", "anthropic"]);
  const { stored, allocation } = readAllocation({ env: { HOME: home } });
  assert.equal(stored, null);
  assert.deepEqual(allocation.seats.leadMain.usual.map((entry) => entry.model), [OPUS, NEON]);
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

test("each spawning tool shows its own seats and every rule", () => {
  const allocation = normalizeAllocation({ ...PERSONAL, rules: [...PERSONAL.rules, { kind: "note", text: "Gemini Task has its own quota." }] });
  assert.equal(allocationSuffix("team_create", allocation), `\n\n${formatAllocation(allocation, ["owner", "verifier"])}`);
  assert.equal(formatAllocation(allocation, ["owner", "verifier"]), [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    `- Team owner: usual ${OPUS} (high), ${NEON} (medium); reserve ${OPUS_SUB} (high)`,
    `- Team verifier: usual ${OPUS} (high), ${NEON} (medium); reserve ${OPUS_SUB} (high); never ${ASTRA}, ${SOL}`,
    `- 영상, 디자인, in any seat: ${OPUS} (high)`,
    "- Only with the user's approval: anthropic/claude-fable-5-2, xai/grok-4.7",
    "- Note: Gemini Task has its own quota.",
    "Usual models take turns by quota headroom and pace (the Recommend order in the Quota line or `rubato auth usage`); a reserve model only when every usual model is out.",
  ].join("\n"));
  assert.match(allocationSuffix("Agent", allocation), /- Subagent main: usual .*\n- Subagent light: usual anthropic\/claude-sonnet-5-5 \(high\), agy\/main\/gemini-4-neon \(low\)\n/);
  assert.equal(allocationSuffix("bash", allocation), "");
  // The companion's lead seats are built into its own session_create description, not suffixed.
  assert.equal(allocationSuffix("session_create", allocation), "");
  assert.match(formatAllocation(defaultAllocation(new Set()), ["leadMain"]), /- Lead main: no usual model set \(use the default model\)/);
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
});

test("native Agent and team_create descriptions end with the allocation once the session-link extension installs it", (t) => {
  const previous = globalThis[TOOL_DESCRIPTION_SUFFIX];
  t.after(() => { globalThis[TOOL_DESCRIPTION_SUFFIX] = previous; });
  const allocation = normalizeAllocation(PERSONAL);
  delete globalThis[TOOL_DESCRIPTION_SUFFIX];
  assert.equal(slimToolDescription("Agent", "stock"), SLIM_DESCRIPTIONS.Agent);

  installToolDescriptionAllocation({ read: () => allocation });
  assert.equal(slimToolDescription("Agent", "stock"), SLIM_DESCRIPTIONS.Agent + allocationSuffix("Agent", allocation));
  assert.equal(slimToolDescription("team_create", "stock"), SLIM_DESCRIPTIONS.team_create + allocationSuffix("team_create", allocation));
  assert.equal(slimToolDescription("bash", "stock"), SLIM_DESCRIPTIONS.bash);
  assert.equal(slimToolDescription("session_create", "stock"), "stock");

  installToolDescriptionAllocation({ read: () => { throw new Error("unreadable"); } });
  assert.equal(slimToolDescription("Agent", "stock"), SLIM_DESCRIPTIONS.Agent);
});
