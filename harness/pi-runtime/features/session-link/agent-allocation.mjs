// Settings › Models › Agent allocation: which models fill each agent seat, in
// ~/.rubato/agent-allocation.json. This file is the one reader, writer and renderer of that
// setting. The Settings page (t3-integration/src/models/service.mjs) edits it; agents see it
// dynamically injected when reading Skill(model-guide) (session-link/model-guide-runtime.mjs,
// shared across native Pi and Antigravity ACP, ordinary and companion), in the companion's
// session_create result (next to its quota line), and in `rubato auth usage`. Tool descriptions
// and prompts carry no copy of it.
//
// Node built-ins only: it ships as a runtime file beside the session-link extension (feature.mjs).
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ALLOCATION_VERSION = 1;
/** Bumped when recommended model defaults change so customized users see a one-time notice. */
export const DEFAULTS_VERSION = 7;
export const DEFAULTS_UPDATE_SUMMARY =
  "Research and Browser & Computer Use now have separate model pools. Memory Dream now prefers GPT-6.2 Sol at medium effort.";

/** Seats in page order. A seat with nothing stored follows the one named here. */
export const SEAT_IDS = Object.freeze([
  "leadMain",
  "leadLight",
  "owner",
  "verifier",
  "subagentMain",
  "subagentLight",
  "workerMain",
  "workerLight",
]);
/** The four user-facing model pools shown in Settings › Models. */
export const POOL_SEAT_IDS = Object.freeze(["leadLight", "leadMain", "workerMain", "workerLight"]);
export const POOL_NAMES = Object.freeze({
  leadLight: "Standard models",
  leadMain: "Deep models",
  workerMain: "Research",
  workerLight: "Browser & Computer Use",
});
export const SEAT_FOLLOWS = Object.freeze({
  leadMain: null,
  leadLight: null,
  owner: "leadMain",
  verifier: "leadMain",
  subagentMain: "leadMain",
  subagentLight: "leadLight",
  workerMain: null,
  workerLight: null,
});
export const SEAT_NAMES = Object.freeze({
  leadLight: "Lead standard",
  leadMain: "Lead deep",
  owner: "Team owner",
  verifier: "Team verifier",
  subagentLight: "Subagent standard",
  subagentMain: "Subagent deep",
  workerMain: POOL_NAMES.workerMain,
  workerLight: POOL_NAMES.workerLight,
});
/** Which seats each spawning tool fills. */
export const TOOL_SEATS = Object.freeze({
  session_create: Object.freeze(["leadMain", "leadLight"]),
  team_create: Object.freeze(["owner", "verifier"]),
  Agent: Object.freeze(["subagentMain", "subagentLight"]),
  browser_agent: Object.freeze(["workerMain", "workerLight"]),
  computer_use: Object.freeze(["workerLight"]),
});
export const WORKER_TIERS = Object.freeze(["main", "light"]);
export const DEFAULT_WORKER_TIER = "main";
export const EFFORTS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const RULE_KINDS = Object.freeze(["fixed", "avoid", "approval", "note"]);

const MAX_MODELS = 8;
// Both legacy lists allowed eight entries; the unified seat must fit their union.
const MAX_SEAT_MODELS = MAX_MODELS * 2;
const MAX_RULES = 16;
const MAX_TEXT = 300;
const DEFAULT_QUOTA_CACHE_MAX_AGE_MS = 2 * 60 * 60_000;
const MODEL_ID = /^[A-Za-z0-9][\w.:@+-]*(?:\/[\w.:@+-]+)+$/;

const SUBSCRIPTION_CAPABLE_PROVIDERS = new Set(["anthropic", "agy", "openai-codex", "xai", "cursor"]);

// A fresh install's seats, from whichever subscription providers are connected (detectConnectedAuth).
// Subscription vs API is determined from actual credential type (oauth/setup-token/antigravity vs api_key),
// not by hardcoding a subset of provider names.
const DEFAULT_LEAD_MAIN = Object.freeze([
  {
    provider: "anthropic",
    model: "anthropic/claude-opus-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-sonnet-5-6", effort: "high" },
  },
  {
    provider: "agy",
    model: "agy/gemini-4-neon",
    effort: "high",
    singleReserve: { model: "agy/gemini-4-neon", effort: "medium" },
  },
  {
    provider: "openai-codex",
    model: "openai-codex/gpt-6.3-astra",
    effort: "high",
    singleReserve: { model: "openai-codex/gpt-6.2-sol", effort: "high" },
  },
  {
    provider: "cursor",
    model: "cursor/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
  {
    provider: "xai",
    model: "xai/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
]);
const DEFAULT_LEAD_LIGHT = Object.freeze([
  {
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" },
  },
  {
    provider: "agy",
    model: "agy/gemini-helium",
    effort: "high",
    singleReserve: null,
  },
  {
    provider: "openai-codex",
    model: "openai-codex/gpt-6.2-sol",
    effort: "medium",
    singleReserve: { model: "openai-codex/gpt-6.2-sol", effort: "low" },
  },
  {
    provider: "xai",
    model: "xai/grok-4.7",
    effort: "low",
    singleReserve: null,
  },
  {
    provider: "cursor",
    model: "cursor/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
]);
const DEFAULT_WORKER_MAIN = Object.freeze([
  {
    provider: "openai-codex",
    model: "openai-codex/gpt-6.2-sol",
    effort: "medium",
    singleReserve: { model: "openai-codex/gpt-6.3-astra", effort: "medium" },
  },
  {
    provider: "agy",
    model: "agy/gemini-4-neon",
    effort: "medium",
    singleReserve: { model: "agy/gemini-helium", effort: "medium" },
  },
  {
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-opus-5-6", effort: "high" },
  },
  {
    provider: "xai",
    model: "xai/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
  {
    provider: "cursor",
    model: "cursor/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
]);
const DEFAULT_WORKER_LIGHT = Object.freeze([
  {
    provider: "openai-codex",
    model: "openai-codex/gpt-6.1-terra",
    effort: "high",
    singleReserve: { model: "openai-codex/gpt-6.3-astra", effort: "medium" },
  },
  {
    provider: "agy",
    model: "agy/gemini-helium",
    effort: "medium",
    singleReserve: null,
  },
  {
    provider: "xai",
    model: "xai/grok-4.7",
    effort: "low",
    singleReserve: null,
  },
  {
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" },
  },
  {
    provider: "cursor",
    model: "cursor/grok-4.7",
    effort: "low",
    singleReserve: null,
    standaloneOnly: true,
  },
]);
// API-only fallback when no subscription provider is connected.
const DEFAULT_API_MAIN = Object.freeze([
  {
    provider: "anthropic",
    model: "anthropic/claude-opus-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-sonnet-5-6", effort: "high" },
  },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", effort: null, singleReserve: null },
  {
    provider: "opengateway",
    model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast",
    effort: "high",
    singleReserve: { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: "low" },
  },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", effort: "high", singleReserve: null },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free", effort: null, singleReserve: null },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low", singleReserve: null },
]);
const DEFAULT_API_LIGHT = Object.freeze([
  {
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" },
  },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", effort: null, singleReserve: null },
  {
    provider: "opengateway",
    model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast",
    effort: "high",
    singleReserve: { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: "low" },
  },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", effort: "medium", singleReserve: null },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free", effort: null, singleReserve: null },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low", singleReserve: null },
]);
const DEFAULT_API_WORKER_LIGHT = Object.freeze([
  {
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5-6",
    effort: "high",
    singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" },
  },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", effort: null, singleReserve: null },
  {
    provider: "opengateway",
    model: "opengateway/deepseek/deepseek-v4.1-flash-eco",
    effort: "low",
    singleReserve: { model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: "high" },
  },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", effort: "medium", singleReserve: null },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free", effort: null, singleReserve: null },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low", singleReserve: null },
]);
export const LIVE_ALLOCATION_START = "<!-- RUBATO_LIVE_ALLOCATION_START -->";
export const LIVE_ALLOCATION_END = "<!-- RUBATO_LIVE_ALLOCATION_END -->";
export const QUOTA_SPREAD_START = "<!-- RUBATO_QUOTA_SPREAD_START -->";
export const QUOTA_SPREAD_END = "<!-- RUBATO_QUOTA_SPREAD_END -->";

export function allocationPath(env = process.env) {
  return env.RUBATO_AGENT_ALLOCATION_CONFIG
    ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "agent-allocation.json");
}

export function quotaCachePath(env = process.env) {
  return env.RUBATO_QUOTA_CACHE_PATH
    ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "quota-cache.json");
}

/**
 * Persist a lightweight local quota summary + pool snapshot so any thread (native Pi / AGY ACP,
 * ordinary / companion) can see recent quota headroom on Skill(model-guide) read with zero network wait.
 */
export function writeCachedQuota(payload, { env = process.env, cachePath } = {}) {
  if (!payload || typeof payload !== "object") return;
  const line = typeof payload.line === "string" ? payload.line.trim() : "";
  const pools = Array.isArray(payload.pools) ? payload.pools : [];
  if (!line && pools.length === 0) return;
  const checkedAt = typeof payload.checkedAt === "number" && Number.isFinite(payload.checkedAt)
    ? payload.checkedAt
    : Date.now();
  const path = cachePath ?? quotaCachePath(env);
  try {
    writeFileAtomic(path, { version: 1, line, checkedAt, pools });
  } catch {
    // Best-effort cache write; never fail caller flows.
  }
}

function readFallbackObservedQuotaLine(env, now, maxAgeMs) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const parts = [];
  let newestAt = 0;
  const recordAt = (ts) => {
    if (Number.isFinite(ts) && ts > newestAt) newestAt = ts;
  };
  try {
    const obsPath = join(env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent"), "usage-observed.json");
    const parsed = JSON.parse(readFileSync(obsPath, "utf8"));
    for (const [key, entry] of Object.entries(parsed?.accounts ?? {})) {
      const ts = typeof entry?.observedAt === "number" ? entry.observedAt : Date.parse(String(entry?.observedAt ?? ""));
      if (!Number.isFinite(ts) || now - ts > maxAgeMs) continue;
      const windows = Array.isArray(entry?.windows) ? entry.windows : [];
      const weekly = windows.find((w) => w.kind === "weekly" || /week|7d/i.test(String(w.label ?? "")));
      const session = windows.find((w) => w.kind === "session" || /5h|session/i.test(String(w.label ?? "")));
      const active = weekly ?? session;
      if (!active || typeof active.usedPercent !== "number") continue;
      const left = Math.max(0, Math.min(100, Math.round(100 - active.usedPercent)));
      const account = entry?.account || String(key).split(/[/:]/).slice(1).join("/") || "main";
      const label = /^sub\d*$/i.test(account) ? `Claude ${account}` : "Claude";
      parts.push(`${label} ${left}% left`);
      recordAt(ts);
    }
  } catch { /* no observed usage */ }
  try {
    const agyPath = join(home, ".rubato", "agy-usage.json");
    const parsed = JSON.parse(readFileSync(agyPath, "utf8"));
    const ts = Date.parse(String(parsed?.checkedAt ?? ""));
    if (Number.isFinite(ts) && now - ts <= maxAgeMs) {
      const windows = Array.isArray(parsed?.windows) ? parsed.windows : [];
      const weekly = windows.find((w) => w.kind === "weekly" && /^Gemini/i.test(String(w.label ?? "")));
      const session = windows.find((w) => w.kind === "session" && /^Gemini/i.test(String(w.label ?? "")));
      const active = weekly ?? session;
      if (active && typeof active.usedPercent === "number") {
        const left = Math.max(0, Math.min(100, Math.round(100 - active.usedPercent)));
        parts.push(`Neon ${left}% left`);
        recordAt(ts);
      }
    }
  } catch { /* no agy usage cache */ }
  if (parts.length === 0) return null;
  const ageMinutes = Math.max(0, Math.round((now - newestAt) / 60_000));
  return { line: parts.join(", "), checkedAt: newestAt, ageMinutes, pools: [] };
}

/** Read the most recent local quota cache (zero network). Returns null when missing or stale. */
export function readCachedQuota({ env = process.env, cachePath, now = Date.now(), maxAgeMs = DEFAULT_QUOTA_CACHE_MAX_AGE_MS } = {}) {
  const path = cachePath ?? quotaCachePath(env);
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const checkedAt = typeof raw?.checkedAt === "number" ? raw.checkedAt : Date.parse(String(raw?.checkedAt ?? ""));
    if (Number.isFinite(checkedAt) && now - checkedAt <= maxAgeMs) {
      const line = typeof raw?.line === "string" ? raw.line.trim() : "";
      const pools = Array.isArray(raw?.pools) ? raw.pools : [];
      if (line || pools.length > 0) {
        return { line, checkedAt, ageMinutes: Math.max(0, Math.round((now - checkedAt) / 60_000)), pools };
      }
    }
  } catch { /* missing or unreadable cache */ }
  return readFallbackObservedQuotaLine(env, now, maxAgeMs);
}

/** One-line cached quota string for Skill(model-guide) injection, or empty string when stale/absent. */
export function readCachedQuotaLine(options = {}) {
  const cached = readCachedQuota(options);
  if (!cached?.line) return "";
  return cached.ageMinutes >= 2 ? `${cached.line} (cached ${cached.ageMinutes}m ago)` : cached.line;
}

function cleanText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT) : "";
}

function cleanModel(value) {
  const model = typeof value === "string" ? value.trim() : "";
  if (model.length > 200 || !MODEL_ID.test(model)) return null;
  // Canonicalize legacy main/default Antigravity prefixes to the bare `agy/<slug>` form
  // while keeping explicit secondary account aliases (`agy/sub/<slug>`, etc.) intact.
  return model.replace(/^agy\/(?:main|default)\/([^/\s]+)$/i, "agy/$1");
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
    if (!entry) continue;
    const isSkipped = skip instanceof Map
      ? skip.has(entry.model) && (entry.effort === null || skip.get(entry.model).has(entry.effort))
      : skip.has(entry.model);
    if (isSkipped || out.some((other) => other.model === entry.model)) continue;
    out.push(entry);
    if (out.length === MAX_SEAT_MODELS) break;
  }
  return out;
}

/**
 * A seat's own unordered model pool, or null when it follows another seat.
 * Backward-compatible with legacy `{ usual, reserve, spreadQuota }` and `{ models, selectionMode }`
 * configs: merges `usual` followed by `reserve` into `models` without data loss.
 */
export function normalizeSeat(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const models = Array.isArray(raw.models)
    ? entryList(raw.models)
    : entryList([...(Array.isArray(raw.usual) ? raw.usual : []), ...(Array.isArray(raw.reserve) ? raw.reserve : [])]);
  return { models };
}

function serializeSeat(seat) {
  return { models: seat.models };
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
  const considerQuota = source.considerQuota === true;
  // Preserve any legacy per-seat custom selectionNote as a standing model note without duplicates.
  for (const id of SEAT_IDS) {
    const rawSeat = source.seats?.[id];
    if (!rawSeat || typeof rawSeat !== "object" || Array.isArray(rawSeat)) continue;
    const legacyNote = cleanText(rawSeat.selectionNote ?? "");
    if (!legacyNote || rules.length >= MAX_RULES) continue;
    const text = cleanText(`${SEAT_NAMES[id]}: ${legacyNote}`);
    const lower = text.toLowerCase();
    const plainLower = legacyNote.toLowerCase();
    const exists = rules.some((rule) =>
      rule.kind === "note" && (rule.text.toLowerCase() === lower || rule.text.toLowerCase() === plainLower));
    if (!exists) rules.push({ kind: "note", text });
  }
  return { seats, rules, considerQuota };
}

function normalizeVersion(value) {
  return Number.isInteger(value) && value >= 1 ? value : null;
}

/** True when the stored file explicitly customizes at least one seat (notes/rules alone do not count). */
export function hasCustomSeats(stored) {
  return Boolean(stored && SEAT_IDS.some((id) => stored.seats[id] !== null));
}

function classifyCredentialAuth(credential) {
  if (!credential || typeof credential !== "object") return { subscription: false, api: false };
  let subscription = false;
  let api = false;
  const inspect = (slot) => {
    if (!slot || typeof slot !== "object") return;
    if (slot.type === "oauth" || slot.access || slot.refresh || slot.token) {
      subscription = true;
    } else if (slot.type === "api_key" || slot.key) {
      api = true;
    }
  };
  inspect(credential);
  if (Array.isArray(credential.accounts)) {
    for (const slot of credential.accounts) inspect(slot);
  }
  return { subscription, api };
}

function stripJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

/** Provider ids explicitly turned off in `~/.rubato/rubato.jsonc` (`providers.disabled`). */
export function readDisabledProviders(env = process.env) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const jsonc = join(home, ".rubato", "rubato.jsonc");
  const json = join(home, ".rubato", "rubato.json");
  const file = !existsSync(jsonc) && existsSync(json) ? json : jsonc;
  try {
    const parsed = JSON.parse(stripJsonc(readFileSync(file, "utf8")));
    const list = parsed?.providers?.disabled;
    if (!Array.isArray(list)) return new Set();
    return new Set(
      list
        .filter((item) => typeof item === "string" && item.trim() !== "")
        .map((item) => item.trim().toLowerCase()),
    );
  } catch {
    return new Set();
  }
}

/**
 * Detect connected providers split by actual credential kind (`subscription` = OAuth / setup-token /
 * Antigravity vs `api` = API key), so subscription providers like xAI OAuth and Cursor OAuth are
 * treated as subscriptions while API-key-only logins stay in the API fallback tier.
 * Providers disabled in `~/.rubato/rubato.jsonc` (`providers.disabled`) are excluded.
 */
export function detectConnectedAuth(env = process.env, { claudeSetupToken, agyReady } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const disabled = readDisabledProviders(env);
  const subscription = new Set();
  const api = new Set();
  try {
    const auth = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent"), "auth.json"), "utf8"));
    for (const [provider, credential] of Object.entries(auth ?? {})) {
      const id = provider.toLowerCase();
      if (disabled.has(id)) continue;
      const kind = classifyCredentialAuth(credential);
      if (kind.subscription) subscription.add(id);
      if (kind.api) api.add(id);
    }
  } catch { /* no auth file yet */ }
  if (!disabled.has("anthropic") && env.ANTHROPIC_OAUTH_TOKEN?.trim()) subscription.add("anthropic");
  const claudeAccount = env.RUBATO_CLAUDE_ACCOUNT?.trim() || "default";
  if (!disabled.has("anthropic") && (claudeSetupToken ?? existsSync(join(home, ".claude", "auth", `setup-token-${claudeAccount}`)))) {
    subscription.add("anthropic");
  }
  if (!disabled.has("anthropic") && env.ANTHROPIC_API_KEY?.trim()) api.add("anthropic");
  if (!disabled.has("b-ai") && (env.B_AI_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim())) api.add("b-ai");
  if (!disabled.has("opengateway") && env.OPENGATEWAY_API_KEY?.trim()) api.add("opengateway");
  if (!disabled.has("xai") && env.XAI_API_KEY?.trim()) api.add("xai");
  if (!disabled.has("nanogpt") && env.NANOGPT_API_KEY?.trim()) api.add("nanogpt");
  if (!disabled.has("kiro") && env.KIRO_API_KEY?.trim()) api.add("kiro");
  if (!disabled.has("opencode") && env.OPENCODE_API_KEY?.trim()) api.add("opencode");
  if (!disabled.has("agy") && agyReady === undefined) {
    const state = env.RUBATO_T3_STATE_DIR?.trim()
      || join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || join(home, ".rubato", "t3-home"), "userdata");
    try {
      const settings = JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));
      if (Object.values(settings?.providerInstances ?? {}).some((instance) => instance?.driver === "antigravity" && instance.enabled !== false)) {
        subscription.add("agy");
      }
    } catch { /* no app settings */ }
  } else if (!disabled.has("agy") && agyReady) {
    subscription.add("agy");
  }
  const all = new Set([...subscription, ...api]);
  return { subscription, api, all };
}

/** Providers a fresh install can use, from the same places the worker defaults look (auth.json, the app's Antigravity accounts). */
export function detectConnected(env = process.env) {
  return detectConnectedAuth(env).all;
}

function normalizeConnectedInput(connected) {
  if (connected && typeof connected === "object" && connected.subscription instanceof Set && connected.api instanceof Set) {
    return connected;
  }
  const subscription = new Set();
  const api = new Set();
  for (const raw of connected ?? []) {
    const id = String(raw).toLowerCase();
    if (SUBSCRIPTION_CAPABLE_PROVIDERS.has(id)) subscription.add(id);
    else api.add(id);
  }
  return { subscription, api, all: new Set([...subscription, ...api]) };
}

function defaultSeat(primaryCandidates, apiCandidates, connectedInput) {
  const { subscription, api } = normalizeConnectedInput(connectedInput);
  const entry = ({ model, effort }) => ({ model, effort });
  const subMatched = primaryCandidates.filter((candidate) => subscription.has(candidate.provider));
  if (subMatched.length > 0) {
    const primaryMatched = subMatched.filter((candidate) => !candidate.standaloneOnly);
    const chosen = primaryMatched.length > 0 ? primaryMatched : subMatched;
    if (chosen.length === 1) {
      const primary = chosen[0];
      const list = [entry(primary)];
      if (primary.singleReserve && primary.singleReserve.model !== primary.model) {
        list.push(entry(primary.singleReserve));
      }
      return { models: list };
    }
    return { models: chosen.map(entry) };
  }
  const apiAvailable = apiCandidates.filter((candidate) => api.has(candidate.provider));
  if (apiAvailable.length === 0) return { models: [] };
  if (apiAvailable.length === 1) {
    const primary = apiAvailable[0];
    const list = [entry(primary)];
    if (primary.singleReserve && primary.singleReserve.model !== primary.model) {
      list.push(entry(primary.singleReserve));
    }
    return { models: list };
  }
  return { models: apiAvailable.map(entry) };
}

/** What standalone seats hold when nothing is stored: today's connected providers, not anyone's table. */
export function defaultAllocation(connected = new Set()) {
  const seats = Object.fromEntries(SEAT_IDS.map((id) => [id, null]));
  seats.leadMain = defaultSeat(DEFAULT_LEAD_MAIN, DEFAULT_API_MAIN, connected);
  seats.leadLight = defaultSeat(DEFAULT_LEAD_LIGHT, DEFAULT_API_LIGHT, connected);
  seats.workerMain = defaultSeat(DEFAULT_WORKER_MAIN, DEFAULT_API_MAIN, connected);
  seats.workerLight = defaultSeat(DEFAULT_WORKER_LIGHT, DEFAULT_API_WORKER_LIGHT, connected);
  return { seats, rules: [], considerQuota: false };
}

/**
 * Per-seat recommended `(model, effort)` entries for UI pickers (Add model & Effort dropdowns).
 * Unlike `defaultAllocation` (which keeps subscription-only defaults when a subscription is
 * connected so API providers are never auto-billed), this includes both subscription and API
 * recommendations so DeepSeek/Grok/etc. still show "Recommended" badges when a user picks them.
 */
export function recommendedModelsBySeat(defaults) {
  const combine = (primary, api) => {
    const out = [];
    const seen = new Set();
    for (const candidate of [...primary, ...api]) {
      if (seen.has(candidate.model)) continue;
      seen.add(candidate.model);
      out.push({ model: candidate.model, effort: candidate.effort ?? null });
    }
    return out;
  };
  const standalone = {
    leadMain: combine(DEFAULT_LEAD_MAIN, DEFAULT_API_MAIN),
    leadLight: combine(DEFAULT_LEAD_LIGHT, DEFAULT_API_LIGHT),
    workerMain: combine(DEFAULT_WORKER_MAIN, DEFAULT_API_MAIN),
    workerLight: combine(DEFAULT_WORKER_LIGHT, DEFAULT_API_WORKER_LIGHT),
  };
  const bySeat = {};
  for (const id of SEAT_IDS) {
    let source = id;
    while (SEAT_FOLLOWS[source]) source = SEAT_FOLLOWS[source];
    const active = defaults?.seats[source]?.models ?? [];
    const activeModels = new Set(active.map((entry) => entry.model));
    // A single connected provider can recommend a fallback not in the generic picker list.
    bySeat[id] = [...active, ...(standalone[source] ?? []).filter((entry) => !activeModels.has(entry.model))];
  }
  return bySeat;
}

function readStored(configPath) {
  try {
    if (!lstatSync(configPath).isFile()) return { raw: null, configError: "unreadable" };
    const raw = JSON.parse(readFileSync(configPath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)
        || (raw.seats !== undefined && (!raw.seats || typeof raw.seats !== "object" || Array.isArray(raw.seats)))
        || (raw.rules !== undefined && !Array.isArray(raw.rules))) {
      return { raw: null, configError: "invalid" };
    }
    return { raw, configError: null };
  } catch (error) {
    if (error?.code === "ENOENT") return { raw: null, configError: null };
    return { raw: null, configError: error instanceof SyntaxError ? "invalid" : "unreadable" };
  }
}

function writeFileAtomic(path, payload) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Re-saving unchanged settings or acknowledging defaults doesn't change a model choice. */
export function allocationConfigStamp({ env = process.env, configPath } = {}) {
  const { raw, configError } = readStored(configPath ?? allocationPath(env));
  if (configError) return configError;
  if (raw === null) return "missing";
  return createHash("sha256").update(JSON.stringify(normalizeAllocation(raw))).digest("hex");
}

/**
 * The allocation in force. `stored` is what the file says (null seats follow); `allocation` fills
 * an unset lead seat from the connected-provider default, so every seat resolves.
 */
export function readAllocation({ env = process.env, configPath, connected } = {}) {
  const path = configPath ?? allocationPath(env);
  const { raw, configError } = readStored(path);
  const stored = raw === null ? null : normalizeAllocation(raw);
  const acknowledgedVersion = raw === null ? null : normalizeVersion(raw.acknowledgedDefaultsVersion);
  const fallback = defaultAllocation(connected ?? detectConnectedAuth(env));
  const allocation = stored === null
    ? fallback
    : {
      seats: {
        ...stored.seats,
        leadMain: stored.seats.leadMain ?? fallback.seats.leadMain,
        leadLight: stored.seats.leadLight ?? fallback.seats.leadLight,
        workerMain: stored.seats.workerMain ?? fallback.seats.workerMain,
        workerLight: stored.seats.workerLight ?? fallback.seats.workerLight,
      },
      rules: stored.rules,
      considerQuota: stored.considerQuota,
    };
  const custom = hasCustomSeats(stored);
  const defaultsUpdate = {
    available: custom && Math.max(acknowledgedVersion ?? 1, normalizeVersion(raw?.seatsDefaultsVersion) ?? 1) < DEFAULTS_VERSION,
    version: DEFAULTS_VERSION,
    acknowledgedVersion,
    summary: DEFAULTS_UPDATE_SUMMARY,
  };
  return {
    stored,
    allocation,
    defaults: fallback,
    recommendedModels: recommendedModelsBySeat(fallback),
    configPath: path,
    configError,
    hasCustomSeats: custom,
    defaultsUpdate,
  };
}

/**
 * Replace the stored allocation (the page sends all of it), adopt new upstream defaults while
 * keeping rules/notes (`adoptDefaults: true`), dismiss the defaults update notice
 * (`dismissDefaultsUpdate: true` / `acknowledgeDefaultsVersion`), or remove the file (`reset: true`).
 */
export function writeAllocation(input, { env = process.env, configPath, connected, defaultsTargets } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Agent allocation must be an object.");
  const path = configPath ?? allocationPath(env);
  if (input.reset === true) {
    rmSync(path, { force: true });
    return readAllocation({ env, configPath: path, connected });
  }
  const { raw: existingRaw, configError } = readStored(path);
  const existingStored = existingRaw === null ? null : normalizeAllocation(existingRaw);
  const existingAck = existingRaw === null ? null : normalizeVersion(existingRaw.acknowledgedDefaultsVersion);

  const adopt = input.adoptDefaults === true;
  if (adopt || input.dismissDefaultsUpdate === true || input.acknowledgeDefaultsVersion !== undefined) {
    if (configError) throw new Error(`Agent allocation file is ${configError} (${path}).`);
    if (!existingRaw && !defaultsTargets?.dream) return readAllocation({ env, configPath: path, connected });
    const ack = Math.max(existingAck ?? 1, adopt ? DEFAULTS_VERSION : (normalizeVersion(input.acknowledgeDefaultsVersion) ?? DEFAULTS_VERSION));
    const next = {
      version: ALLOCATION_VERSION,
      ...existingRaw,
      acknowledgedDefaultsVersion: ack,
    };
    if (adopt && (defaultsTargets?.allocation ?? true)) {
      // Old seat notes still count as user notes when the seat is removed. Keep the rest of the
      // document in its original shape, including rules this version doesn't interpret.
      const rules = next.rules ?? [];
      const knownNotes = new Set(rules.map(normalizeRule).filter((r) => r?.kind === "note").map((r) => r.text));
      const migrated = (existingStored?.rules ?? []).filter((r) => r.kind === "note" && !knownNotes.has(r.text));
      next.seats = Object.fromEntries(Object.entries(next.seats ?? {}).filter(([id]) => !SEAT_IDS.includes(id)));
      if (migrated.length > 0) next.rules = [...rules, ...migrated];
      delete next.seatsDefaultsVersion;
    }
    writeFileAtomic(path, next);
    return readAllocation({ env, configPath: path, connected });
  }

  const { seats, rules, considerQuota } = normalizeAllocation(input);
  const kept = Object.fromEntries(
    Object.entries(seats)
      .filter(([, seat]) => seat !== null)
      .map(([id, seat]) => [id, serializeSeat(seat)]),
  );
  const nextHasCustom = Object.keys(kept).length > 0;
  const prevHasCustom = hasCustomSeats(existingStored);
  // A new seat customization isn't stale, but saving it must not dismiss a pending Dream notice.
  const ack = nextHasCustom && !prevHasCustom && !defaultsTargets?.dream ? DEFAULTS_VERSION : existingAck;
  const seatsVersion = nextHasCustom && !prevHasCustom && defaultsTargets?.dream
    ? DEFAULTS_VERSION : normalizeVersion(existingRaw?.seatsDefaultsVersion);
  writeFileAtomic(path, {
    version: ALLOCATION_VERSION,
    ...(ack !== null ? { acknowledgedDefaultsVersion: ack } : {}),
    ...(nextHasCustom && seatsVersion !== null ? { seatsDefaultsVersion: seatsVersion } : {}),
    seats: kept,
    rules,
    ...(considerQuota ? { considerQuota: true } : {}),
  });
  return readAllocation({ env, configPath: path, connected });
}

/**
 * Manage standing model notes in `~/.rubato/agent-allocation.json` without ever materializing
 * default seats into `stored.seats` (untouched seats remain null so they keep auto-tracking
 * upstream defaults).
 */
export function mutateAllocationNotes({ action, text } = {}, { env = process.env, configPath, connected } = {}) {
  const path = configPath ?? allocationPath(env);
  const { raw: existingRaw, configError } = readStored(path);
  if (configError) throw new Error(`Agent allocation file is ${configError} (${path}).`);
  const existingStored = existingRaw === null ? normalizeAllocation({}) : normalizeAllocation(existingRaw);
  const existingAck = existingRaw === null ? null : normalizeVersion(existingRaw.acknowledgedDefaultsVersion);
  const seatsVersion = normalizeVersion(existingRaw?.seatsDefaultsVersion);
  const keptSeats = Object.fromEntries(
    Object.entries(existingStored.seats)
      .filter(([, seat]) => seat !== null)
      .map(([id, seat]) => [id, serializeSeat(seat)]),
  );
  const notesOf = (rules) => rules.filter((rule) => rule.kind === "note").map((rule) => rule.text);

  if (action === "list") {
    return { action: "list", notes: notesOf(existingStored.rules), status: readAllocation({ env, configPath: path, connected }) };
  }
  const cleaned = cleanText(text);
  if (!cleaned) throw new Error(`Note text is required for action "${action}".`);

  if (action === "add") {
    const lower = cleaned.toLowerCase();
    const duplicate = existingStored.rules.some((rule) => rule.kind === "note" && rule.text.toLowerCase() === lower);
    if (duplicate) {
      return { action: "add", added: false, note: cleaned, notes: notesOf(existingStored.rules), status: readAllocation({ env, configPath: path, connected }) };
    }
    if (existingStored.rules.length >= MAX_RULES) {
      throw new Error(`Cannot add note: maximum of ${MAX_RULES} rules/notes reached. Remove an outdated note first.`);
    }
    const nextRules = [...existingStored.rules, { kind: "note", text: cleaned }];
    writeFileAtomic(path, {
      version: ALLOCATION_VERSION,
      ...(existingAck !== null ? { acknowledgedDefaultsVersion: existingAck } : {}),
      ...(seatsVersion !== null ? { seatsDefaultsVersion: seatsVersion } : {}),
      seats: keptSeats,
      rules: nextRules,
      ...(existingStored.considerQuota === true ? { considerQuota: true } : {}),
    });
    return { action: "add", added: true, note: cleaned, notes: notesOf(nextRules), status: readAllocation({ env, configPath: path, connected }) };
  }

  if (action === "remove") {
    const lower = cleaned.toLowerCase();
    const removed = [];
    const nextRules = existingStored.rules.filter((rule) => {
      if (rule.kind === "note" && (rule.text.toLowerCase() === lower || rule.text.toLowerCase().includes(lower))) {
        removed.push(rule.text);
        return false;
      }
      return true;
    });
    if (removed.length > 0) {
      writeFileAtomic(path, {
        version: ALLOCATION_VERSION,
        ...(existingAck !== null ? { acknowledgedDefaultsVersion: existingAck } : {}),
        ...(seatsVersion !== null ? { seatsDefaultsVersion: seatsVersion } : {}),
        seats: keptSeats,
        rules: nextRules,
        ...(existingStored.considerQuota === true ? { considerQuota: true } : {}),
      });
    }
    return { action: "remove", removed, notes: notesOf(nextRules), status: readAllocation({ env, configPath: path, connected }) };
  }

  throw new Error(`Unknown allocation note action: ${String(action)}`);
}

/** The seat a following seat copies, walking the chain to one with its own lists. */
export function seatSource(allocation, seatId) {
  let id = seatId;
  for (let hops = 0; hops < SEAT_IDS.length && allocation.seats[id] === null; hops += 1) id = SEAT_FOLLOWS[id];
  return id ?? seatId;
}

/** A seat's model pool, with models a rule keeps out of that seat removed. */
export function resolveSeat(allocation, seatId) {
  const source = seatSource(allocation, seatId);
  const own = allocation.seats[source] ?? { models: [] };
  const avoid = new Set(
    allocation.rules
      .filter((rule) => rule.kind === "avoid" && (rule.seat === seatId || rule.seat === source))
      .flatMap((rule) => rule.models),
  );
  const keep = (entry) => !avoid.has(entry.model);
  return {
    models: (own.models ?? []).filter(keep),
    avoid: [...avoid],
  };
}

/** True when a resolved seat has 2+ models available for quota-aware selection. */
export function seatUsesQuotaSpread(seat) {
  return Array.isArray(seat?.models) && seat.models.length >= 2;
}

/** True when any resolved seat in `seatIds` has 2+ models in its pool. */
export function anySeatUsesQuotaSpread(allocation, seatIds = SEAT_IDS) {
  if (allocation?.considerQuota !== true) return false;
  return seatIds.some((id) => seatUsesQuotaSpread(resolveSeat(allocation, id)));
}

// ── What agents read ─────────────────────────────────────────────────────────

export function formatEntry({ model, effort }) {
  return effort ? `${model} (${effort})` : model;
}

const list = (entries) => entries.map(formatEntry).join(", ");

function seatLine(allocation, seatId, label = SEAT_NAMES[seatId]) {
  const seat = resolveSeat(allocation, seatId);
  const { models, avoid } = seat;
  const parts = [models.length > 0 ? list(models) : "no model set (use the default model)"];
  if (avoid.length > 0) parts.push(`never ${avoid.join(", ")}`);
  return `- ${label}: ${parts.join("; ")}`;
}

function ruleLines(allocation) {
  return allocation.rules.flatMap((rule) => {
    if (rule.kind === "fixed") return [`- ${rule.work}, in any seat: ${formatEntry(rule)}`];
    if (rule.kind === "approval") return [`- Only with the user's approval: ${rule.models.join(", ")}`];
    if (rule.kind === "note") return [`- Note: ${rule.text}`];
    return [];
  });
}

/** The allocation for the named seats: unordered model pools, rules/notes, and optional cached quota. */
export function formatAllocation(allocation, seatIds, { quotaLine = "" } = {}) {
  const considerQuota = allocation?.considerQuota === true;
  const trimmedQuota = considerQuota && typeof quotaLine === "string" ? quotaLine.trim() : "";
  const rules = ruleLines(allocation);
  const autoPickLead = rules.length > 0
    ? "If a rule or note above matches, pass its explicit model/effort. Otherwise, omit model when any model in the chosen pool fits (tier defaults to 'standard')"
    : "Omit model when any model in the chosen pool fits (tier defaults to 'standard')";
  const guidance = considerQuota
    ? `Each pool is unordered. ${autoPickLead} so Rubato picks by quota headroom ` +
      "(or run `rubato auth usage` if no recent quota is shown) and fails over on exhaustion. " +
      "If every model in a pool is out or unavailable, check the rules/notes above and pass an explicit model override."
    : "Each pool is unordered. Quota-aware selection is off in Settings › Models: ignore quota percentages (including 0% limits when using credits). " +
      `${autoPickLead} so Rubato rotates across the pool and fails over on exhaustion.`;
  const isAllSeats = seatIds.length === SEAT_IDS.length && SEAT_IDS.every((id, idx) => seatIds[idx] === id);
  let lines;
  if (isAllSeats) {
    lines = POOL_SEAT_IDS.map((id) => seatLine(allocation, id, POOL_NAMES[id]));
    // Include legacy per-role seat overrides or per-role avoid rules only when explicitly present.
    const extraSeats = SEAT_IDS.filter((id) => !POOL_SEAT_IDS.includes(id));
    for (const id of extraSeats) {
      const hasOwnSeat = allocation.seats[id] !== null;
      const hasOwnAvoid = allocation.rules.some((rule) => rule.kind === "avoid" && rule.seat === id);
      if (hasOwnSeat || hasOwnAvoid) lines.push(seatLine(allocation, id));
    }
  } else {
    lines = seatIds.map((id) => seatLine(allocation, id));
  }
  return [
    "Model allocation from Settings › Models (a model or effort the user names still wins):",
    ...(rules.length > 0
      ? [
          "User rules & notes (check first — pass an explicit model/effort or noted runner when these match; auto-pick ignores rules and notes):",
          ...rules,
          "Model pools:",
        ]
      : []),
    ...lines,
    ...(trimmedQuota ? [`- Recent quota: ${trimmedQuota}`] : []),
    guidance,
  ].join("\n");
}

/** Live allocation block injected into Skill(model-guide) on read. */
export function renderLiveAllocationForModelGuide(allocation, options = {}) {
  return formatAllocation(allocation, SEAT_IDS, options);
}

/**
 * Inject the user's live resolved allocation into `model-guide/SKILL.md` content and conditionally
 * omit quota-spreading prose when no seat has 2+ models in its pool.
 */
export function injectModelGuideAllocation(markdown, allocation, options = {}) {
  if (typeof markdown !== "string") return markdown;
  let out = markdown;
  const liveBlock = renderLiveAllocationForModelGuide(allocation, options);
  const allocPattern = new RegExp(`${LIVE_ALLOCATION_START}[\\s\\S]*?${LIVE_ALLOCATION_END}`);
  if (allocPattern.test(out)) {
    out = out.replace(allocPattern, () => liveBlock);
  }
  const quotaPattern = new RegExp(`\\n?${QUOTA_SPREAD_START}([\\s\\S]*?)${QUOTA_SPREAD_END}\\n?`, "g");
  if (anySeatUsesQuotaSpread(allocation)) {
    out = out.replace(quotaPattern, (_, body) => `\n${body.trim()}\n`);
  } else {
    out = out.replace(quotaPattern, "\n");
  }
  return out.replace(/\n{3,}/g, "\n\n");
}

/** The quota pool a model draws on, named as rubato-usage.mjs names lead pools; null when quota is not read for it. */
export function modelPool(model) {
  const [provider, ...rest] = String(model).split("/");
  if (provider === "anthropic") {
    const lane = /-(sub\d*)$/.exec(rest.join("/"));
    return lane ? `Claude ${lane[1]}` : "Claude";
  }
  if (provider === "agy") {
    const slug = rest.at(-1)?.toLowerCase() ?? "";
    if (!slug.startsWith("gemini-")) return null;
    return rest.length === 1 || ["main", "default"].includes(rest[0]) ? "Neon" : null;
  }
  return null;
}

function orderPartition(items) {
  if (items.length <= 1) return items;
  return [...items].sort((a, b) => {
    if (a.pool && b.pool) return (a.pool.tier - b.pool.tier) || (b.pool.score - a.pool.score) || (a.index - b.index);
    if (a.pool || b.pool) return a.pool ? -1 : 1;
    return a.index - b.index;
  });
}

const rrCursors = new Map();

export function resetRoundRobinCursors() {
  rrCursors.clear();
}

function rotatePartition(items, key) {
  if (items.length <= 1) return items;
  const cursor = rrCursors.get(key) ?? 0;
  const offset = cursor % items.length;
  rrCursors.set(key, (offset + 1) % items.length);
  return offset === 0 ? items : [...items.slice(offset), ...items.slice(0, offset)];
}

/**
 * A seat's models in the order to use them now. `pools` are rubato-usage.mjs leadPoolStates: a pool
 * marked out drops its models.
 */
export function orderSeat(seat, pools = [], { considerQuota = false } = {}) {
  if (!considerQuota) {
    return { picks: [...(seat?.models ?? [])] };
  }
  const byLabel = new Map(pools.map((pool) => [pool.label, pool]));
  const eligible = (seat?.models ?? [])
    .map((entry, index) => ({ entry, index, pool: byLabel.get(modelPool(entry.model)) }))
    .filter((item) => !item.pool?.out);
  const ordered = orderPartition(eligible).map((item) => item.entry);
  return { picks: ordered };
}

/** One line per call site: each seat's models in the order to use them now. */
export function formatSeatPicks(allocation, seatIds, pools = []) {
  const considerQuota = allocation?.considerQuota === true;
  return seatIds.map((id) => {
    const seat = resolveSeat(allocation, id);
    const { picks } = orderSeat(seat, pools, { considerQuota });
    const order = picks.length > 0 ? picks.map(formatEntry).join(" > ") : seat.models.length > 0 ? "every model is out" : "default model";
    return `${SEAT_NAMES[id]} → ${order}`;
  }).join(" | ");
}

/** The rules alone, one line, for a result that already lists the seats. */
export function formatRules(allocation) {
  return ruleLines(allocation).map((line) => line.slice(2)).join(" | ");
}

export function normalizeWorkerTier(tier, fallback = DEFAULT_WORKER_TIER) {
  if (typeof tier !== "string") return fallback;
  const lower = tier.trim().toLowerCase();
  return WORKER_TIERS.includes(lower) ? lower : fallback;
}

export function workerSeatForTier(tier = DEFAULT_WORKER_TIER) {
  return normalizeWorkerTier(tier, DEFAULT_WORKER_TIER) === "light" ? "workerLight" : "workerMain";
}

/** Coarse provider family for cross-family verifier preference (anthropic / google / openai / other). */
export function providerFamily(model) {
  const raw = String(model ?? "").trim().toLowerCase();
  const [provider, ...rest] = raw.split("/");
  const slug = rest.join("/");
  if (provider === "anthropic" || slug.includes("claude")) return "anthropic";
  if (provider === "agy" || provider === "google" || provider === "google-vertex" || slug.includes("gemini")) return "google";
  if (provider === "openai-codex" || provider === "openai" || slug.includes("gpt-")) return "openai";
  return provider || "other";
}

function matchAvailableModel(model, availableSet) {
  if (!availableSet) return model;
  if (availableSet.has(model)) return model;
  if (model.startsWith("agy/")) {
    const parts = model.split("/");
    if (parts.length >= 3 && ["main", "default"].includes(parts[1])) {
      const shortId = `agy/${parts.slice(2).join("/")}`;
      if (availableSet.has(shortId)) return shortId;
    } else if (parts.length === 2) {
      const mainId = `agy/main/${parts[1]}`;
      if (availableSet.has(mainId)) return mainId;
    }
  }
  return null;
}

/**
 * Ordered `(model, effort)` candidate chain for any seat in Settings › Models › Agent allocation.
 * Picks from the seat's model pool by quota headroom and pace (dropping exhausted pools),
 * respecting `avoid` rules, optional live `availableModels` catalog filtering, and optional
 * cross-family preference (`preferDifferentFamilyFrom`, e.g. for team verifiers vs owners).
 */
export function resolveSeatCandidates({
  seatId,
  allocation,
  env = process.env,
  configPath,
  connected,
  pools = [],
  availableModels,
  preferDifferentFamilyFrom = [],
  explicitModel,
  explicitEffort,
} = {}) {
  const effortOverride = typeof explicitEffort === "string" && EFFORTS.includes(explicitEffort.trim())
    ? explicitEffort.trim()
    : null;
  if (typeof explicitModel === "string" && explicitModel.trim()) {
    return [{ model: explicitModel.trim(), effort: effortOverride }];
  }
  if (!SEAT_IDS.includes(seatId)) return [];
  const resolvedAlloc = allocation ?? readAllocation({ env, configPath, connected }).allocation;
  const considerQuota = resolvedAlloc.considerQuota === true;
  const seat = resolveSeat(resolvedAlloc, seatId);
  const byLabel = considerQuota ? new Map(pools.map((pool) => [pool.label, pool])) : new Map();
  const availableSet = Array.isArray(availableModels)
    ? new Set(availableModels.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim()))
    : null;
  const avoidFamilies = new Set(
    (Array.isArray(preferDifferentFamilyFrom) ? preferDifferentFamilyFrom : [])
      .filter((m) => typeof m === "string" && m.trim())
      .map(providerFamily),
  );

  const eligible = seat.models
    .map((entry, index) => {
      const matchedModel = matchAvailableModel(entry.model, availableSet);
      if (!matchedModel) return null;
      const pool = considerQuota
        ? (byLabel.get(modelPool(entry.model)) ?? byLabel.get(modelPool(matchedModel)))
        : undefined;
      if (considerQuota && pool?.out) return null;
      return {
        entry: { model: matchedModel, effort: entry.effort ?? null },
        index,
        pool,
        sameFamily: avoidFamilies.size > 0 && avoidFamilies.has(providerFamily(matchedModel)),
      };
    })
    .filter((item) => item !== null);

  const preferredRaw = eligible.filter((item) => !item.sameFamily);
  const fallbackRaw = eligible.filter((item) => item.sameFamily);
  const preferred = considerQuota
    ? orderPartition(preferredRaw)
    : rotatePartition(preferredRaw, `${seatId}:preferred`);
  const fallbackFamily = considerQuota
    ? orderPartition(fallbackRaw)
    : rotatePartition(fallbackRaw, `${seatId}:fallback`);

  const out = [];
  const seen = new Set();
  for (const item of [...preferred, ...fallbackFamily]) {
    if (seen.has(item.entry.model)) continue;
    seen.add(item.entry.model);
    out.push({ model: item.entry.model, effort: effortOverride ?? item.entry.effort ?? null });
  }
  return out;
}

/**
 * Ordered `(model, effort)` candidate chain for the selected browser worker pool.
 * Respects the seat's model pool, optional `pools` for quota headroom, `avoid` rules,
 * and connected-provider defaults so 0-turn failover can walk the entire pool.
 */
export function resolveWorkerCandidates({
  tier = DEFAULT_WORKER_TIER,
  allocation,
  env = process.env,
  configPath,
  connected,
  pools = [],
  availableModels,
  explicitModel,
  explicitEffort,
} = {}) {
  return resolveSeatCandidates({
    seatId: workerSeatForTier(tier),
    allocation,
    env,
    configPath,
    connected,
    pools,
    availableModels,
    explicitModel,
    explicitEffort,
  });
}
