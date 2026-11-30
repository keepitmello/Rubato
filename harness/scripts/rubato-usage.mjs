// `rubato auth usage --json` — subscription usage for every connected account.
//
// The Usage page in the GUI draws one row per account, by provider. This reads each
// account with the credential Rubato already holds and maps the answer into the windows
// that page draws: { id, kind, label, usedPercent (0..100), resetsAt?, windowDurationMins? }.
//
// It never renews or writes a credential. Sessions renew tokens while they use them, and
// Codex and Anthropic rotate the refresh token on renewal, so a second writer here could
// strand an account. An account whose token has lapsed reports `probeFailed` until a
// session uses it again. Antigravity profile logins (or the default local agy login)
// are read the same way: a lapsed token waits for agy's next run.
//
// Anthropic setup-token accounts cannot call the usage endpoint (their token lacks the
// scope, and the endpoint rate-limits them for an hour). Their windows come from the last
// real call's response headers, which the credential pool records
// (pi-runtime/features/providers/auth-pool/usage-observed.mjs).
import { observedAccountUsage, anthropicEndpointWindows } from "../pi-runtime/features/providers/auth-pool/usage-observed.mjs";
import { geminiDailyWindows, readGeminiRequests } from "../rubato-pi/src/gemini-request-count.mjs";
import { ANTIGRAVITY_USER_AGENT } from "../rubato-pi/src/antigravity-id.mjs";

const REQUEST_TIMEOUT_MS = 10_000;
const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Matches `rubatoUsagePace.ts` so CLI/tool recommendations agree with the Usage page.
const ON_PACE_POINTS = 2;
const MIN_EXPECTED_PERCENT = 3;
const MIN_DAYS_LEFT = 0.5;
const PACE_DELTA_WEIGHT = 0.25;
const LOW_SESSION_PERCENT = 15;

export class UsageReadError extends Error {}

function clampPercent(value) {
  return Math.max(0, Math.min(100, value));
}

function isoFromEpochSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
}

function isoFromEpochMillis(value) {
  const millis = Number(value);
  return Number.isFinite(millis) && millis > 0 ? new Date(millis).toISOString() : undefined;
}

function isoFromText(value) {
  if (typeof value !== "string" || !value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function titleCase(word) {
  return typeof word === "string" && word ? word[0].toUpperCase() + word.slice(1) : word;
}

function jwtClaims(token) {
  const part = typeof token === "string" ? token.split(".")[1] : undefined;
  if (!part) return undefined;
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

async function requestJson(fetchImpl, url, init, what) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw new UsageReadError(`${what} did not answer (${error instanceof Error ? error.message : String(error)}).`);
  }
  if (response.status === 401 || response.status === 403) {
    throw new UsageReadError(`${what} refused the stored token. It renews the next time Rubato uses this account.`);
  }
  if (response.status === 429) throw new UsageReadError(`${what} is rate limiting usage reads.`);
  if (!response.ok) throw new UsageReadError(`${what} answered ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new UsageReadError(`${what} answered with something other than JSON.`);
  }
}

// ── Codex ───────────────────────────────────────────────────────────────────

function codexKind(mins) {
  if (mins >= MONTH_MINS) return "monthly";
  if (mins >= WEEK_MINS) return "weekly";
  return "session";
}

/** `chatgpt.com/backend-api/wham/usage` → windows. Ids match T3's Codex driver. */
export function codexUsageWindows(body) {
  const limit = body?.rate_limit;
  const monthlyPlan = body?.plan_type === "free" || body?.plan_type === "go";
  const windows = [];
  for (const [id, window, fallbackMins] of [
    ["primary", limit?.primary_window, monthlyPlan ? MONTH_MINS : SESSION_MINS],
    ["secondary", limit?.secondary_window, WEEK_MINS],
  ]) {
    const used = Number(window?.used_percent);
    if (!window || !Number.isFinite(used)) continue;
    const seconds = Number(window.limit_window_seconds);
    const windowDurationMins = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 60) : fallbackMins;
    const kind = codexKind(windowDurationMins);
    const resetsAt = isoFromEpochSeconds(window.reset_at);
    windows.push({
      id,
      kind,
      label: kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly",
      usedPercent: clampPercent(used),
      windowDurationMins,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return windows;
}

/** `wham/rate-limit-reset-credits` → the passes still usable, soonest expiry first. */
export function codexResetCredits(body) {
  return (Array.isArray(body?.credits) ? body.credits : [])
    .filter((credit) => credit?.status === "available" && credit.is_supported_by_plan !== false)
    .map((credit) => {
      const expiresAt = isoFromText(credit.expires_at);
      return expiresAt ? { expiresAt } : {};
    })
    .sort((left, right) => (left.expiresAt ?? "~").localeCompare(right.expiresAt ?? "~"));
}

async function readCodex({ slot, fetchImpl }) {
  if (!slot?.access) return { unsupported: true };
  const accountId = jwtClaims(slot.access)?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  const init = {
    headers: {
      authorization: `Bearer ${slot.access}`,
      "user-agent": "codex_cli_rs",
      ...(typeof accountId === "string" && accountId ? { "chatgpt-account-id": accountId } : {}),
    },
  };
  const body = await requestJson(fetchImpl, "https://chatgpt.com/backend-api/wham/usage", init, "Codex");
  // Reset passes refill the weekly window once it is used up; each expires 30 days after it was granted.
  const count = body?.rate_limit_reset_credits?.available_count;
  let resetCredits;
  if (Number.isInteger(count) && count > 0) {
    try {
      resetCredits = codexResetCredits(await requestJson(fetchImpl, "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", init, "Codex"));
    } catch {
      resetCredits = Array.from({ length: count }, () => ({}));
    }
  } else if (Number.isInteger(count)) {
    resetCredits = [];
  }
  return {
    windows: codexUsageWindows(body),
    ...(typeof body?.email === "string" && body.email ? { email: body.email } : {}),
    ...(typeof body?.plan_type === "string" && body.plan_type ? { plan: `ChatGPT ${titleCase(body.plan_type)}` } : {}),
    ...(resetCredits ? { resetCredits } : {}),
  };
}

// ── Anthropic ───────────────────────────────────────────────────────────────

/** `api.anthropic.com/api/oauth/usage` → windows. `utilization` is already a percentage. */
export const anthropicUsageWindows = anthropicEndpointWindows;

async function readAnthropic({ slot, account, observed, fetchImpl }) {
  const seen = observedAccountUsage(observed, "anthropic", account.name);
  const fromObservation = () => seen
    ? { windows: seen.windows, checkedAt: seen.observedAt }
    : undefined;
  if (!slot?.access) {
    const known = fromObservation();
    if (known) return known;
    throw new UsageReadError("No reply from this account yet. Its usage shows after Rubato's next call with it.");
  }
  try {
    const body = await requestJson(fetchImpl, "https://api.anthropic.com/api/oauth/usage", {
      headers: { authorization: `Bearer ${slot.access}`, "anthropic-beta": "oauth-2025-04-20" },
    }, "Anthropic");
    return { windows: anthropicUsageWindows(body) };
  } catch (error) {
    const known = fromObservation();
    if (known) return known;
    throw error;
  }
}

// ── Cursor ──────────────────────────────────────────────────────────────────

// Ids and labels match T3's `CURSOR_USAGE_WINDOWS`.
const CURSOR_WINDOWS = Object.freeze([
  { id: "totalPercentUsed", label: "Overall" },
  { id: "autoPercentUsed", label: "Cursor Models" },
  { id: "apiPercentUsed", label: "Other Models" },
]);

export function cursorUsageWindows(body) {
  const resetsAt = isoFromEpochMillis(body?.billingCycleEnd);
  const windows = [];
  for (const { id, label } of CURSOR_WINDOWS) {
    const used = Number(body?.planUsage?.[id]);
    if (body?.planUsage?.[id] === undefined || !Number.isFinite(used)) continue;
    windows.push({ id, kind: "monthly", label, usedPercent: clampPercent(used), ...(resetsAt ? { resetsAt } : {}) });
  }
  return windows;
}

async function readCursor({ slot, fetchImpl }) {
  if (!slot?.access) return { unsupported: true };
  const body = await requestJson(fetchImpl, "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {
    method: "POST",
    headers: {
      authorization: `Bearer ${slot.access}`,
      "content-type": "application/json",
      "connect-protocol-version": "1",
      "x-cursor-client-type": "cli",
    },
    body: "{}",
  }, "Cursor");
  return { windows: cursorUsageWindows(body) };
}

// ── Grok ────────────────────────────────────────────────────────────────────

export function grokUsageWindows(body) {
  const used = Number(body?.config?.creditUsagePercent);
  if (body?.config?.creditUsagePercent === undefined || !Number.isFinite(used)) return [];
  const type = String(body.config.currentPeriod?.type ?? "").replace(/^USAGE_PERIOD_TYPE_/, "");
  const kind = type === "WEEKLY" ? "weekly" : type === "MONTHLY" ? "monthly" : "other";
  const resetsAt = isoFromText(body.config.currentPeriod?.end);
  const startsAt = isoFromText(body.config.currentPeriod?.start);
  // The period's length lets the Usage page tell the pace and when the quota runs out.
  const windowDurationMins = resetsAt && startsAt
    ? Math.round((Date.parse(resetsAt) - Date.parse(startsAt)) / 60_000)
    : 0;
  return [{
    id: "subscription",
    kind,
    label: kind === "weekly" ? "Weekly" : kind === "monthly" ? "Monthly" : "Subscription",
    usedPercent: clampPercent(used),
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins > 0 ? { windowDurationMins } : {}),
  }];
}

async function readGrok({ slot, fetchImpl }) {
  // An xAI API key has no subscription to report.
  if (!slot?.access) return { unsupported: true };
  const body = await requestJson(fetchImpl, "https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
    headers: { authorization: `Bearer ${slot.access}` },
  }, "Grok");
  return { windows: grokUsageWindows(body) };
}

// ── Antigravity ─────────────────────────────────────────────────────────────

const ANTIGRAVITY_ENDPOINTS = ["https://daily-cloudcode-pa.googleapis.com", "https://cloudcode-pa.googleapis.com"];
const AGY_PROVIDER = "google-antigravity";
const AGY_ROW = { provider: AGY_PROVIDER, providerLabel: "Antigravity (agy)", account: "agy", source: "agy" };

function quotaWindow(id, label, quota, kind = "other", windowDurationMins) {
  const remaining = Number(quota?.remainingFraction);
  if (quota?.remainingFraction === undefined || !Number.isFinite(remaining)) return undefined;
  const resetsAt = isoFromText(quota.resetTime);
  return {
    id,
    label,
    kind,
    usedPercent: (1 - Math.max(0, Math.min(1, remaining))) * 100,
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
  };
}

/** `retrieveUserQuotaSummary` → windows, named as T3's Antigravity driver names them. */
export function antigravitySummaryWindows(summary) {
  const windows = new Map();
  const groups = summary?.groups?.some((group) => group.buckets?.length) ? summary.groups : [{ buckets: summary?.buckets }];
  for (const group of groups ?? []) {
    for (const bucket of group?.buckets ?? []) {
      if (!bucket?.bucketId || bucket.disabled) continue;
      // Only the shared pair is plain "Gemini": Pro accounts also get `gemini-argon-wtu-weekly`
      // in a group of its own, which would otherwise draw as a second "Gemini · Weekly".
      const family = /^gemini-(weekly|5h)$/.test(bucket.bucketId) ? "Gemini"
        : bucket.bucketId.startsWith("3p-") ? "Claude & GPT (shared)"
          : group.displayName?.trim() || bucket.bucketId;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const window = quotaWindow(
        bucket.bucketId,
        `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.displayName?.trim() || "Quota"}`,
        bucket,
        weekly ? "weekly" : session ? "session" : "other",
        weekly ? WEEK_MINS : session ? SESSION_MINS : undefined,
      );
      if (window) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

/** `fetchAvailableModels` → windows, for accounts that have no quota summary. */
export function antigravityModelWindows(body) {
  const windows = new Map();
  for (const [modelId, model] of Object.entries(body?.models ?? {})) {
    const family = model?.modelProvider === "MODEL_PROVIDER_GOOGLE" || modelId.startsWith("gemini-") ? "Gemini"
      : model?.modelProvider === "MODEL_PROVIDER_ANTHROPIC" || modelId.startsWith("claude-") ? "Claude"
        : model?.modelProvider === "MODEL_PROVIDER_OPENAI" || modelId.startsWith("gpt-") ? "GPT"
          : undefined;
    if (!family) continue;
    for (const [suffix, quota] of [["quota", model.quotaInfo], ["weekly", model.weeklyQuotaInfo]]) {
      if (!quota) continue;
      const window = quotaWindow(
        `${family.toLowerCase()}-${suffix}`,
        `${family} · ${suffix === "weekly" ? "Weekly" : "Reported quota"}`,
        quota,
        suffix === "weekly" ? "weekly" : "other",
        suffix === "weekly" ? WEEK_MINS : undefined,
      );
      if (!window) continue;
      const previous = windows.get(window.id);
      if (!previous || window.usedPercent > previous.usedPercent) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

async function antigravityWindows({ access, fetchImpl }) {
  const read = async (operation, parse) => {
    let lastError;
    for (const endpoint of ANTIGRAVITY_ENDPOINTS) {
      try {
        const windows = parse(await requestJson(fetchImpl, `${endpoint}/v1internal:${operation}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${access}`,
            "content-type": "application/json",
            "user-agent": ANTIGRAVITY_USER_AGENT,
          },
          body: "{}",
        }, "Antigravity"));
        if (windows.length > 0) return windows;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return [];
  };
  let windows = [];
  try { windows = await read("retrieveUserQuotaSummary", antigravitySummaryWindows); } catch { /* fall back below */ }
  if (windows.length === 0) windows = await read("fetchAvailableModels", antigravityModelWindows);
  return windows;
}

function agyUnavailable(row, checkedAt, message) {
  return { ...row, usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed", message } } };
}

/** Each registered profile supplies its own login. Without profiles, use agy's default login. */
async function readAgyUsage({ readAgyProfiles, readAgyLogin, fetchImpl, now }) {
  const checkedAt = new Date(now()).toISOString();
  let profiles;
  try {
    profiles = await readAgyProfiles();
  } catch {
    // A JSON parse error can quote settings values.
    return [agyUnavailable(AGY_ROW, checkedAt, "Could not read Antigravity profiles from T3 settings.")];
  }
  // The default Keychain can contain the same Google account as one of the
  // registered profiles. It isn't another profile or a fallback for one.
  if (!profiles.length) profiles = [{ account: AGY_ROW.account, readLogin: readAgyLogin }];
  return Promise.all(profiles.map(({ account, accountLabel, readLogin }) => readLocalAgy({
    row: { ...AGY_ROW, account, ...(accountLabel ? { accountLabel } : {}) },
    readLogin, fetchImpl, now, checkedAt,
  })));
}

async function readLocalAgy({ row, readLogin, fetchImpl, now, checkedAt }) {
  const unavailable = (message) => agyUnavailable(row, checkedAt, message);
  let login;
  try {
    login = await readLogin();
  } catch (error) {
    return unavailable(`agy's login could not be read (${error instanceof Error ? error.message : String(error)}).`);
  }
  if (!login?.access) return row.accountLabel ? unavailable("No saved login for this agy profile. Sign in with Google.") : undefined;
  const expires = login.expiry ? Date.parse(login.expiry) : Number.NaN;
  if (Number.isFinite(expires) && expires <= now() + 60_000) {
    return unavailable("agy's token has lapsed. It renews the next time agy runs.");
  }
  try {
    return { ...row, usageLimits: { checkedAt, windows: await antigravityWindows({ access: login.access, fetchImpl }) } };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : String(error));
  }
}

// ── Gemini API ──────────────────────────────────────────────────────────────

// Gemini API 는 남은 한도를 알려 주지 않는다. 엔진이 요청마다 센 오늘(태평양 시간) 수를
// 무료 등급 하루 한도에 대어 그린다(rubato-pi/src/gemini-request-count.mjs).
async function readGeminiApi({ geminiRequestsPath, now }) {
  const at = now();
  return { plan: "Free tier", windows: geminiDailyWindows(readGeminiRequests(geminiRequestsPath, at), at) };
}

// ── Collecting ──────────────────────────────────────────────────────────────

/** Providers that report subscription usage, in the order the page lists them. */
export const USAGE_READERS = Object.freeze({
  "openai-codex": readCodex,
  anthropic: readAnthropic,
  cursor: readCursor,
  xai: readGrok,
});

/**
 * @param {object} input
 * @param {readonly { id: string, label: string }[]} input.providers
 * @param {(providerId: string) => Promise<readonly { name: string, source: string, modelSuffix?: string | null }[]>} input.accountsOf
 * @param {(providerId: string) => Promise<object | undefined>} input.credentialOf
 * @param {(credential: object | undefined, name: string) => object | undefined} input.slotOf
 * @param {object} input.observed  `readObservedUsage(...)`
 * @param {string} [input.geminiRequestsPath]  where the engine counts Gemini API requests
 * @param {() => Promise<readonly { account: string, accountLabel: string, readLogin: () => Promise<{ access: string, expiry?: string } | undefined> }[]>} [input.readAgyProfiles]  registered logins, one per T3 profile owner
 * @param {() => Promise<{ access: string, expiry?: string } | undefined>} [input.readAgyLogin]  the unprofiled agy CLI's login
 */
export async function collectUsage({
  providers,
  accountsOf,
  credentialOf,
  slotOf,
  observed,
  geminiRequestsPath,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  readAgyProfiles = async () => [],
  readAgyLogin = async () => undefined,
}) {
  const jobs = [];
  for (const provider of providers) {
    const reader = USAGE_READERS[provider.id];
    if (!reader) continue;
    const [accounts, credential] = await Promise.all([accountsOf(provider.id), credentialOf(provider.id)]);
    for (const account of accounts) {
      // An account from environment variables is an API key; it has no subscription.
      if (account.source === "env") continue;
      jobs.push((async () => {
        const slot = account.source === "setup-token" ? undefined : slotOf(credential, account.name);
        const checkedAt = new Date(now()).toISOString();
        let result;
        try {
          result = await reader({ slot, account, credential, observed, geminiRequestsPath, fetchImpl, now });
        } catch (error) {
          return {
            provider: provider.id,
            providerLabel: provider.label,
            account: account.name,
            source: account.source,
            ...lane(account),
            usageLimits: {
              checkedAt,
              windows: [],
              unavailable: { reason: "probeFailed", message: error instanceof Error ? error.message : String(error) },
            },
          };
        }
        if (result.unsupported) return undefined;
        return {
          provider: provider.id,
          providerLabel: provider.label,
          account: account.name,
          source: account.source,
          ...lane(account),
          ...(result.email ? { email: result.email } : {}),
          ...(result.plan ? { plan: result.plan } : {}),
          ...(result.resetCredits === undefined ? {} : { resetCredits: result.resetCredits }),
          usageLimits: { checkedAt: result.checkedAt ?? checkedAt, windows: result.windows },
        };
      })());
    }
  }
  // Within a provider, the main account first, then sub and sub2, as the model picker names them.
  const [otherRows, agyRows] = await Promise.all([Promise.all(jobs), readAgyUsage({ readAgyProfiles, readAgyLogin, fetchImpl, now })]);
  const rows = [...otherRows, ...agyRows].filter(Boolean);
  const order = new Map(providers.map((provider, index) => [provider.id, index]));
  const rank = (provider) => order.get(provider) ?? providers.length;
  return {
    accounts: rows
      .map((row, index) => ({ row, index }))
      .sort((left, right) => (rank(left.row.provider) - rank(right.row.provider))
        || (laneOrder(left.row) - laneOrder(right.row))
        || (left.index - right.index))
      .map(({ row }) => row),
  };
}

/** The model-id suffix of the account's lane: "" is the main account, "-sub" the sub (accounts.mjs). */
function lane(account) {
  return typeof account.modelSuffix === "string" ? { modelSuffix: account.modelSuffix } : {};
}

function laneOrder(row) {
  const at = row.provider === AGY_PROVIDER
    ? ["main", "sub", "sub2"].indexOf(row.accountLabel)
    : ["", "-sub", "-sub2"].indexOf(row.modelSuffix);
  return at === -1 ? 3 : at;
}

// ── Text ────────────────────────────────────────────────────────────────────

function localStamp(iso, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type) => parts.find((entry) => entry.type === type)?.value;
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

function shortDate(iso, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(iso));
  const part = (type) => parts.find((entry) => entry.type === type)?.value;
  return `${part("month")}-${part("day")}`;
}

const isMainAgy = (row) => !row.accountLabel || row.accountLabel === "main";

const leftOf = (window) => Math.max(0, Math.round(100 - window.usedPercent));
function agyLeft(window) {
  const rounded = leftOf(window);
  return rounded === 0 && window.usedPercent < 100 ? "<1%" : `${rounded}%`;
}

function paceOf(window, now) {
  if (!window?.resetsAt) return null;
  const resetsAt = Date.parse(window.resetsAt);
  const minutes = window.windowDurationMins ?? (window.kind === "weekly" ? WEEK_MINS : null);
  if (!Number.isFinite(resetsAt) || !minutes || minutes <= 0) return null;
  const length = minutes * MINUTE_MS;
  const untilReset = resetsAt - now;
  if (untilReset <= 0 || untilReset > length) return null;
  const elapsed = length - untilReset;
  const used = clampPercent(window.usedPercent);
  const expected = (elapsed / length) * 100;
  const daysLeft = untilReset / DAY_MS;
  if (used >= 100 || expected < MIN_EXPECTED_PERCENT) {
    return { daysLeft, stage: null, delta: 0, deltaPercent: 0 };
  }
  const delta = used - expected;
  const stage = Math.abs(delta) <= ON_PACE_POINTS ? "on" : delta > 0 ? "deficit" : "reserve";
  return { daysLeft, stage, delta, deltaPercent: Math.round(Math.abs(delta)) };
}

/**
 * Ranks usable primary lead pools (Claude main, Antigravity Neon; Claude -sub as fallback only)
 * by daily remaining headroom until reset, adjusted for current burn pace.
 */
export function recommendLeadPools({ accounts = [] } = {}, { now = Date.now() } = {}) {
  const primary = [];
  const fallback = [];

  for (const row of accounts) {
    const windows = row.usageLimits?.windows;
    if (row.usageLimits?.unavailable || !Array.isArray(windows) || windows.length === 0) continue;

    let label;
    let weekly;
    let session;
    let isFallback = false;

    if (row.provider === "anthropic") {
      weekly = windows.find((w) => w.kind === "weekly") ?? windows[0];
      session = windows.find((w) => w.kind === "session");
      const laneName = typeof row.modelSuffix === "string"
        ? (row.modelSuffix === "" ? "main" : row.modelSuffix.replace(/^-/, ""))
        : (row.account || "main");
      isFallback = typeof row.modelSuffix === "string" && row.modelSuffix !== "";
      label = laneName === "main" ? "Claude" : `Claude ${laneName}`;
    } else if (row.provider === AGY_PROVIDER) {
      if (!isMainAgy(row)) continue;
      const geminiWindows = windows.filter((w) => w.label?.startsWith("Gemini · "));
      weekly = geminiWindows.find((w) => w.kind === "weekly");
      session = geminiWindows.find((w) => w.kind === "session");
      label = "Neon";
    } else {
      continue;
    }

    if (!weekly) continue;
    const left = clampPercent(100 - weekly.usedPercent);
    if (left < 1) continue;

    const sessionLeft = session ? clampPercent(100 - session.usedPercent) : null;
    if (sessionLeft !== null && sessionLeft < 1) continue;
    const sessionLow = sessionLeft !== null && sessionLeft < LOW_SESSION_PERCENT;

    const pace = paceOf(weekly, now);
    const dailyRate = pace ? left / Math.max(pace.daysLeft, MIN_DAYS_LEFT) : null;
    const score = dailyRate !== null
      ? dailyRate - (pace.stage ? pace.delta * PACE_DELTA_WEIGHT : 0)
      : left / 7;

    const entry = {
      label,
      provider: row.provider,
      left,
      dailyRate,
      pace,
      sessionLeft,
      sessionLow,
      tier: isFallback ? 2 : (sessionLow ? 1 : 0),
      score,
    };
    (isFallback ? fallback : primary).push(entry);
  }

  const pool = primary.length > 0 ? primary : fallback;
  pool.sort((a, b) => (a.tier - b.tier) || (b.score - a.score) || (b.left - a.left));
  return pool;
}

function formatRecommendedEntry(entry) {
  const bits = [];
  if (entry.dailyRate !== null) {
    bits.push(`${entry.dailyRate.toFixed(1)}%/d`);
    if (entry.pace?.stage === "on" || (entry.pace?.stage && entry.pace.deltaPercent === 0)) {
      bits.push("ok");
    } else if (entry.pace?.stage === "deficit") {
      bits.push(`-${entry.pace.deltaPercent}%`);
    } else if (entry.pace?.stage === "reserve") {
      bits.push(`+${entry.pace.deltaPercent}%`);
    }
  } else {
    bits.push(`${Math.round(entry.left)}%`);
  }
  if (entry.sessionLow && entry.sessionLeft !== null) {
    bits.push(`5h ${Math.round(entry.sessionLeft)}%`);
  }
  return `${entry.label} (${bits.join(", ")})`;
}

export function formatLeadRecommendation(usage, { now = Date.now() } = {}) {
  const ranked = recommendLeadPools(usage, { now });
  if (ranked.length === 0) return "";
  return ranked.slice(0, 2).map(formatRecommendedEntry).join(" > ");
}

/**
 * `rubato auth usage`: one line per account saying how much is left, for a person or a lead
 * choosing a model. `collectUsage` reports used percent for the Usage page; this turns it around.
 */
export function formatUsageText({ accounts }, { timeZone, now = Date.now() } = {}) {
  const laneName = (suffix) => (suffix === "" ? "main" : suffix.replace(/^-/, ""));
  const nameOf = (row) => {
    const label = row.providerLabel ?? row.provider;
    if (row.accountLabel) return `${label} ${row.accountLabel}`;
    const lanes = accounts.filter((other) => other.provider === row.provider);
    if (typeof row.modelSuffix === "string" && lanes.length > 1) return `${label} ${laneName(row.modelSuffix)}`;
    return lanes.length > 1 ? `${label} ${row.account}` : label;
  };
  const lines = accounts.map((row) => {
    const limits = row.usageLimits ?? {};
    const windows = [...(limits.windows ?? [])].sort((left, right) => (right.kind === "weekly") - (left.kind === "weekly"));
    const parts = windows.map((window) => {
      const label = /^\w+$/.test(window.label) ? window.label.toLowerCase() : window.label;
      const left = row.provider === AGY_PROVIDER ? agyLeft(window) : `${leftOf(window)}%`;
      const reset = window.resetsAt ? ` (resets ${localStamp(window.resetsAt, timeZone)})` : "";
      return `${label} ${left} left${reset}`;
    });
    if (limits.unavailable) parts.push(`unreadable: ${limits.unavailable.message}`);
    let line = `${nameOf(row)}: ${parts.join(", ") || "no limits reported"}`;
    if (Array.isArray(row.resetCredits) && row.resetCredits.length > 0) {
      const expiries = row.resetCredits.map((credit) => (credit.expiresAt ? localStamp(credit.expiresAt, timeZone) : "unknown"));
      line += ` + ${row.resetCredits.length} reset pass${row.resetCredits.length === 1 ? "" : "es"} of 100% each, used once the week runs out (expire ${expiries.join(", ")})`;
    }
    return line;
  });
  const weekly = new Map();
  for (const row of accounts) {
    // agy has separate weekly buckets and per-account tiers, not one comparable weekly bar.
    if (row.provider === AGY_PROVIDER) continue;
    const window = row.usageLimits?.windows?.find((entry) => entry.kind === "weekly");
    if (!window) continue;
    const label = row.providerLabel ?? row.provider;
    const total = weekly.get(label) ?? { left: 0, accounts: 0 };
    weekly.set(label, { left: total.left + leftOf(window), accounts: total.accounts + 1 });
  }
  const totals = [...weekly].filter(([, total]) => total.accounts > 1)
    .map(([label, total]) => `${label} weekly, all accounts: ${total.left}% left of ${total.accounts * 100}%`);
  const lanes = accounts.some((row) => row.modelSuffix && row.modelSuffix !== "")
    ? ["sub accounts serve the model ids ending in -sub (anthropic/claude-opus-5-5-sub)."] : [];
  const rec = formatLeadRecommendation({ accounts }, { now });
  const recommendation = rec ? [`Recommended lead: ${rec}`] : [];
  const footer = [...totals, ...lanes, ...recommendation];
  return [...lines, ...(footer.length ? ["", ...footer] : [])].join("\n");
}

/**
 * Compact one-line quota summary across the three default worker providers (Anthropic main/sub,
 * Codex + reset passes, Antigravity main Neon) with a pace-aware lead recommendation,
 * returned with session_create results so the companion always sees live room without an extra turn.
 */
export function formatUsageOneLine({ accounts = [] } = {}, { timeZone, now = Date.now() } = {}) {
  const stamp = (iso) => (iso ? ` (${shortDate(iso, timeZone)})` : "");
  const parts = [];
  const rec = formatLeadRecommendation({ accounts }, { now });
  if (rec) parts.push(`Recommend: ${rec}`);

  const anthropicRows = accounts.filter((row) => row.provider === "anthropic" && Array.isArray(row.usageLimits?.windows) && row.usageLimits.windows.length > 0);
  if (anthropicRows.length > 0) {
    const lanes = anthropicRows.map((row) => {
      const weekly = row.usageLimits.windows.find((w) => w.kind === "weekly") ?? row.usageLimits.windows[0];
      const name = typeof row.modelSuffix === "string"
        ? (row.modelSuffix === "" ? "main" : row.modelSuffix.replace(/^-/, ""))
        : (row.account || "main");
      return name === "main"
        ? `${leftOf(weekly)}%${stamp(weekly.resetsAt)}`
        : `${name} ${leftOf(weekly)}%`;
    });
    parts.push(`Claude ${lanes.join(" · ")}`);
  }

  const codexRows = accounts.filter((row) => row.provider === "openai-codex" && Array.isArray(row.usageLimits?.windows) && row.usageLimits.windows.length > 0);
  for (const row of codexRows) {
    const weekly = row.usageLimits.windows.find((w) => w.kind === "weekly") ?? row.usageLimits.windows[0];
    let piece = `Codex ${leftOf(weekly)}%`;
    if (Array.isArray(row.resetCredits) && row.resetCredits.length > 0) {
      piece += ` +${row.resetCredits.length}p`;
    }
    parts.push(piece);
  }

  const agyRows = accounts.filter((row) => row.provider === AGY_PROVIDER && isMainAgy(row) && Array.isArray(row.usageLimits?.windows) && row.usageLimits.windows.length > 0);
  for (const row of agyRows) {
    const geminiWindows = row.usageLimits.windows.filter((w) => w.label?.startsWith("Gemini · "));
    const weekly = geminiWindows.find((w) => w.kind === "weekly");
    const session = geminiWindows.find((w) => w.kind === "session");
    const bits = [];
    if (weekly) bits.push(`${agyLeft(weekly)}${stamp(weekly.resetsAt)}`);
    if (session) bits.push(`5h ${agyLeft(session)}`);
    if (bits.length > 0) parts.push(`Neon ${bits.join(" · ")}`);
  }

  return parts.join(" | ");
}
