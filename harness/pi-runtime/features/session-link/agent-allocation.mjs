// Settings › Models › Agent allocation: which models fill each agent seat, in
// ~/.rubato/agent-allocation.json. This file is the one reader, writer and renderer of that
// setting. The Settings page (t3-integration/src/models/service.mjs) edits it; agents see it
// rendered where they choose a model: the Agent and team_create tool descriptions
// (pi-runtime/features/parity-gaps/slim.mjs for native sessions, agy-native-tools.mjs for
// Antigravity), the companion's session_create description and result (next to its quota line),
// and `rubato auth usage`. Prompts and skills carry no copy of it.
//
// Node built-ins only: it ships as a runtime file beside the session-link extension (feature.mjs),
// and the stock runtime's tool wrapper reaches it through a process global
// (installToolDescriptionAllocation) instead of an import.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ALLOCATION_VERSION = 1;

/** Seats in page order. A seat with nothing stored follows the one named here. */
export const SEAT_IDS = Object.freeze(["leadMain", "leadLight", "owner", "verifier", "subagentMain", "subagentLight"]);
export const SEAT_FOLLOWS = Object.freeze({
  leadMain: null,
  leadLight: null,
  owner: "leadMain",
  verifier: "leadMain",
  subagentMain: "owner",
  subagentLight: "leadLight",
});
export const SEAT_NAMES = Object.freeze({
  leadMain: "Lead main",
  leadLight: "Lead light",
  owner: "Team owner",
  verifier: "Team verifier",
  subagentMain: "Subagent main",
  subagentLight: "Subagent light",
});
/** Which seats each spawning tool fills. */
export const TOOL_SEATS = Object.freeze({
  session_create: Object.freeze(["leadMain", "leadLight"]),
  team_create: Object.freeze(["owner", "verifier"]),
  Agent: Object.freeze(["subagentMain", "subagentLight"]),
});
export const EFFORTS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const RULE_KINDS = Object.freeze(["fixed", "avoid", "approval", "note"]);

const MAX_MODELS = 8;
const MAX_RULES = 16;
const MAX_TEXT = 300;
const MODEL_ID = /^[A-Za-z0-9][\w.:@+-]*(?:\/[\w.:@+-]+)+$/;

// A fresh install's seats, from whichever of these providers is connected (detectConnected).
const DEFAULT_MAIN = Object.freeze([
  { provider: "anthropic", model: "anthropic/claude-opus-5-5", effort: "high" },
  { provider: "agy", model: "agy/main/gemini-4-neon", effort: "medium" },
  { provider: "openai-codex", model: "openai-codex/gpt-6-astra", effort: "high" },
]);
const DEFAULT_LIGHT = Object.freeze([
  { provider: "anthropic", model: "anthropic/claude-sonnet-5-5", effort: "high" },
  { provider: "agy", model: "agy/main/gemini-4-neon", effort: "low" },
  { provider: "openai-codex", model: "openai-codex/gpt-6.1-sol", effort: "medium" },
]);
// Claude and Neon have a quota the recommendation reads; Codex joins the usual list only without them.
const QUOTA_READ_PROVIDERS = new Set(["anthropic", "agy"]);

export function allocationPath(env = process.env) {
  return env.RUBATO_AGENT_ALLOCATION_CONFIG
    ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "agent-allocation.json");
}

function cleanText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT) : "";
}

function cleanModel(value) {
  const model = typeof value === "string" ? value.trim() : "";
  return model.length <= 200 && MODEL_ID.test(model) ? model : null;
}

export function normalizeEntry(raw) {
  const model = cleanModel(typeof raw === "string" ? raw : raw?.model);
  if (!model) return null;
  const effort = typeof raw?.effort === "string" && EFFORTS.includes(raw.effort) ? raw.effort : null;
  return { model, effort };
}

function entryList(raw, skip = new Set()) {
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const entry = normalizeEntry(item);
    if (!entry || skip.has(entry.model) || out.some((other) => other.model === entry.model)) continue;
    out.push(entry);
    if (out.length === MAX_MODELS) break;
  }
  return out;
}

/** A seat's own lists, or null when it follows another. A model listed as usual is not also a reserve. */
export function normalizeSeat(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const usual = entryList(raw.usual);
  const reserve = entryList(raw.reserve, new Set(usual.map((entry) => entry.model)));
  return { usual, reserve };
}

function modelList(raw) {
  return [...new Set((Array.isArray(raw) ? raw : []).map(cleanModel).filter(Boolean))].slice(0, MAX_MODELS);
}

export function normalizeRule(raw) {
  if (!raw || typeof raw !== "object" || !RULE_KINDS.includes(raw.kind)) return null;
  if (raw.kind === "fixed") {
    const entry = normalizeEntry(raw);
    const work = cleanText(raw.work);
    return entry && work ? { kind: "fixed", work, ...entry } : null;
  }
  if (raw.kind === "avoid") {
    const models = modelList(raw.models);
    return SEAT_IDS.includes(raw.seat) && models.length > 0 ? { kind: "avoid", seat: raw.seat, models } : null;
  }
  if (raw.kind === "approval") {
    const models = modelList(raw.models);
    return models.length > 0 ? { kind: "approval", models } : null;
  }
  const text = cleanText(raw.text);
  return text ? { kind: "note", text } : null;
}

/** The stored shape: every seat id present (null = follows or default), rules in the user's order. */
export function normalizeAllocation(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const seats = Object.fromEntries(SEAT_IDS.map((id) => [id, normalizeSeat(source.seats?.[id])]));
  const rules = (Array.isArray(source.rules) ? source.rules : []).map(normalizeRule).filter(Boolean).slice(0, MAX_RULES);
  return { seats, rules };
}

/** Providers a fresh install can use, from the same places the worker defaults look (auth.json, the app's Antigravity accounts). */
export function detectConnected(env = process.env) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const connected = new Set();
  try {
    const auth = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent"), "auth.json"), "utf8"));
    for (const [provider, credential] of Object.entries(auth ?? {})) {
      if (credential && typeof credential === "object" && (credential.access || credential.key || credential.token || credential.refresh)) {
        connected.add(provider.toLowerCase());
      }
    }
  } catch { /* no auth file yet */ }
  if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_OAUTH_TOKEN?.trim()) connected.add("anthropic");
  const state = env.RUBATO_T3_STATE_DIR?.trim()
    || join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || join(home, ".rubato", "t3-home"), "userdata");
  try {
    const settings = JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));
    if (Object.values(settings?.providerInstances ?? {}).some((instance) => instance?.driver === "antigravity" && instance.enabled !== false)) {
      connected.add("agy");
    }
  } catch { /* no app settings */ }
  return connected;
}

function defaultSeat(candidates, connected) {
  const available = candidates.filter((candidate) => connected.has(candidate.provider));
  const withQuota = available.filter((candidate) => QUOTA_READ_PROVIDERS.has(candidate.provider));
  const usual = withQuota.length > 0 ? withQuota : available.slice(0, 1);
  const reserve = available.filter((candidate) => !usual.includes(candidate));
  const entry = ({ model, effort }) => ({ model, effort });
  return { usual: usual.map(entry), reserve: reserve.map(entry) };
}

/** What the two lead seats hold when nothing is stored: today's connected providers, not anyone's table. */
export function defaultAllocation(connected = new Set()) {
  const seats = Object.fromEntries(SEAT_IDS.map((id) => [id, null]));
  seats.leadMain = defaultSeat(DEFAULT_MAIN, connected);
  seats.leadLight = defaultSeat(DEFAULT_LIGHT, connected);
  return { seats, rules: [] };
}

function readStored(configPath) {
  try {
    return { raw: JSON.parse(readFileSync(configPath, "utf8")), configError: null };
  } catch (error) {
    if (error?.code === "ENOENT") return { raw: null, configError: null };
    return { raw: null, configError: error instanceof SyntaxError ? "invalid" : "unreadable" };
  }
}

/**
 * The allocation in force. `stored` is what the file says (null seats follow); `allocation` fills
 * an unset lead seat from the connected-provider default, so every seat resolves.
 */
export function readAllocation({ env = process.env, configPath, connected } = {}) {
  const path = configPath ?? allocationPath(env);
  const { raw, configError } = readStored(path);
  const stored = raw === null ? null : normalizeAllocation(raw);
  const fallback = defaultAllocation(connected ?? detectConnected(env));
  const allocation = stored === null
    ? fallback
    : {
      seats: { ...stored.seats, leadMain: stored.seats.leadMain ?? fallback.seats.leadMain, leadLight: stored.seats.leadLight ?? fallback.seats.leadLight },
      rules: stored.rules,
    };
  return { stored, allocation, defaults: fallback, configPath: path, configError };
}

/** Replace the whole stored allocation (the page sends all of it), or remove the file when `reset` is true. */
export function writeAllocation(input, { env = process.env, configPath, connected } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Agent allocation must be an object.");
  const path = configPath ?? allocationPath(env);
  if (input.reset === true) {
    rmSync(path, { force: true });
    return readAllocation({ env, configPath: path, connected });
  }
  const { seats, rules } = normalizeAllocation(input);
  const kept = Object.fromEntries(Object.entries(seats).filter(([, seat]) => seat !== null));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: ALLOCATION_VERSION, seats: kept, rules }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return readAllocation({ env, configPath: path, connected });
}

/** The seat a following seat copies, walking the chain to one with its own lists. */
export function seatSource(allocation, seatId) {
  let id = seatId;
  for (let hops = 0; hops < SEAT_IDS.length && allocation.seats[id] === null; hops += 1) id = SEAT_FOLLOWS[id];
  return id ?? seatId;
}

/** A seat's usual and reserve lists, with models a rule keeps out of that seat removed. */
export function resolveSeat(allocation, seatId) {
  const own = allocation.seats[seatSource(allocation, seatId)] ?? { usual: [], reserve: [] };
  const avoid = new Set(allocation.rules.filter((rule) => rule.kind === "avoid" && rule.seat === seatId).flatMap((rule) => rule.models));
  const keep = (entry) => !avoid.has(entry.model);
  return { usual: own.usual.filter(keep), reserve: own.reserve.filter(keep), avoid: [...avoid] };
}

// ── What agents read ─────────────────────────────────────────────────────────

export function formatEntry({ model, effort }) {
  return effort ? `${model} (${effort})` : model;
}

const list = (entries) => entries.map(formatEntry).join(", ");

function seatLine(allocation, seatId) {
  const { usual, reserve, avoid } = resolveSeat(allocation, seatId);
  const parts = [usual.length > 0 ? `usual ${list(usual)}` : "no usual model set (use the default model)"];
  if (reserve.length > 0) parts.push(`reserve ${list(reserve)}`);
  if (avoid.length > 0) parts.push(`never ${avoid.join(", ")}`);
  return `- ${SEAT_NAMES[seatId]}: ${parts.join("; ")}`;
}

function ruleLines(allocation) {
  return allocation.rules.flatMap((rule) => {
    if (rule.kind === "fixed") return [`- ${rule.work}, in any seat: ${formatEntry(rule)}`];
    if (rule.kind === "approval") return [`- Only with the user's approval: ${rule.models.join(", ")}`];
    if (rule.kind === "note") return [`- Note: ${rule.text}`];
    return [];
  });
}

/** The allocation for the seats a spawning tool fills, as the tool description shows it. */
export function formatAllocation(allocation, seatIds) {
  return [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    ...seatIds.map((id) => seatLine(allocation, id)),
    ...ruleLines(allocation),
    "Usual models take turns by quota headroom and pace (the Recommend order in the Quota line or `rubato auth usage`); " +
      "a reserve model only when every usual model is out.",
  ].join("\n");
}

/** The quota pool a model draws on, named as rubato-usage.mjs names lead pools; null when quota is not read for it. */
export function modelPool(model) {
  const [provider, ...rest] = String(model).split("/");
  if (provider === "anthropic") {
    const lane = /-(sub\d*)$/.exec(rest.join("/"));
    return lane ? `Claude ${lane[1]}` : "Claude";
  }
  if (provider === "agy") return rest.length === 1 || ["main", "default"].includes(rest[0]) ? "Neon" : null;
  return null;
}

/**
 * A seat's models in the order to use them now. `pools` are rubato-usage.mjs leadPoolStates: a pool
 * marked out drops its models, readable pools go first by tier and score, models without a read
 * quota keep their place after them. Reserve models come in only when no usual model is left.
 */
export function orderSeat(seat, pools = []) {
  const byLabel = new Map(pools.map((pool) => [pool.label, pool]));
  const rank = (entries) => entries
    .map((entry, index) => ({ entry, index, pool: byLabel.get(modelPool(entry.model)) }))
    .filter((item) => !item.pool?.out)
    .sort((a, b) => {
      if (a.pool && b.pool) return (a.pool.tier - b.pool.tier) || (b.pool.score - a.pool.score) || (a.index - b.index);
      if (a.pool || b.pool) return a.pool ? -1 : 1;
      return a.index - b.index;
    })
    .map((item) => item.entry);
  const usual = rank(seat.usual);
  if (usual.length > 0 || seat.usual.length === 0) return { picks: usual, reserve: false };
  return { picks: rank(seat.reserve), reserve: true };
}

/** One line per call site: each seat's models in the order to use them now. */
export function formatSeatPicks(allocation, seatIds, pools = []) {
  return seatIds.map((id) => {
    const seat = resolveSeat(allocation, id);
    const { picks, reserve } = orderSeat(seat, pools);
    const order = picks.length > 0 ? picks.map(formatEntry).join(" > ") : seat.usual.length > 0 ? "every model is out" : "default model";
    return `${SEAT_NAMES[id]} → ${reserve && picks.length > 0 ? "reserve " : ""}${order}`;
  }).join(" | ");
}

/** The rules alone, one line, for a result that already lists the seats. */
export function formatRules(allocation) {
  return ruleLines(allocation).map((line) => line.slice(2)).join(" | ");
}

// ── Tool descriptions ────────────────────────────────────────────────────────

export const TOOL_DESCRIPTION_SUFFIX = Symbol.for("rubato.toolDescriptionSuffix.v1");

/** A reader that re-reads the file only when it changed, for a description rebuilt on every tool refresh. */
export function cachedAllocationReader({ env = process.env, configPath } = {}) {
  const path = configPath ?? allocationPath(env);
  let key;
  let value;
  return () => {
    let stamp = "missing";
    try {
      const info = statSync(path);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch { /* default allocation */ }
    // A missing file follows the connected providers, which can change without touching it.
    if (stamp !== key || stamp === "missing") {
      value = readAllocation({ env, configPath: path }).allocation;
      key = stamp;
    }
    return value;
  };
}

/** The text a spawning tool's description ends with; empty for any other tool. */
export function allocationSuffix(toolName, allocation) {
  const seats = TOOL_SEATS[toolName];
  return seats && toolName !== "session_create" ? `\n\n${formatAllocation(allocation, seats)}` : "";
}

/**
 * Let the stock tool wrapper (parity-gaps/slim.mjs) end the Agent and team_create descriptions with
 * the allocation. One per process: every session in it belongs to the same person.
 */
export function installToolDescriptionAllocation({ env = process.env, read = cachedAllocationReader({ env }) } = {}) {
  globalThis[TOOL_DESCRIPTION_SUFFIX] = (toolName) => {
    if (!TOOL_SEATS[toolName] || toolName === "session_create") return "";
    try {
      return allocationSuffix(toolName, read());
    } catch {
      return "";
    }
  };
}
