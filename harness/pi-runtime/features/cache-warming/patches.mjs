// Cache warming on Rubato's terms.
//
// Stock pi warms only models whose catalog entry declares a `promptCache` lifetime, refreshes at
// 90% of it, stops 30 minutes into idle and gates each refresh on a 15% continuation estimate.
// No Rubato model declares a lifetime, so the warmer never ran (0 `cache_warm` entries in every
// session through 2026-09-23), and with the 1h Anthropic tier its first idle refresh (54m) would
// fall past the 30-minute idle limit anyway.
//
// Rubato's policy is anchored on the person, not on the last request: keep the cache warm within two
// hours after the latest user input, refreshing Claude every 40 minutes (1h tier), Codex every
// 20 minutes (30m tier) and Gemini on Vertex every 10 minutes. Vertex implicit caching has no
// declared lifetime: Google's Gemini 4 Argon guide names a 15-20 minute TTL, so the warmer
// plans on 15 and stops at the first refresh that reads nothing (`warmMissedCache`). Inside that window every refresh is sent; outside it none is. Other
// providers keep stock behaviour.
//
// Inside that default window Claude sends only the first refresh after a turn and Codex the first
// two (`RUBATO_DEFAULT_REFRESHES`). Claude's second, 80 minutes after the turn, rescued 8 of 108
// idle stretches on the user's threads (2026-11-11..24) while 16 of them found the 1h entry already
// evicted by the provider and re-wrote the whole thread, so it cost more than the cold starts it
// saved. The user came back to Codex threads mostly within 70 minutes, so refreshes past the
// second cost more than they rescued (2026-10-03..11-24). An end the person or the companion sets
// is warmed to the end.
//
// A conversation no person has written in (a lead a companion started and drives by session
// messages) has no input to count from, so it is not warmed until someone sets an end: most are
// never opened again (2026-11-11..24: 132 of 168 idle stretches), and a refresh that finds the
// entry already evicted re-writes the whole thread. The companion that started it turns warming
// on (`session_cache_warming`) when it means to come back.
//
// The person can also set the end directly ("warm for N hours from now"). The latest action wins:
// an end set after the latest input stands as set, shorter than two hours too; a later input
// still gets its two hours unless the set end reaches further (`warmingDeadline`).
//
// A refresh stops at the first output event instead of capping output: by then the prompt prefix
// has been processed, which is what refreshes the cache entry. Codex has no output-token cap on
// the wire. Claude has one, but a one-token Claude replay did not share the real request's cache:
// on Rubato's request path it read and wrote a copy of its own, so the warmer kept that copy alive
// while the person's next turn missed and re-wrote the whole thread (2026-11-10: turns after a
// warm read their cache 16 times in 54, turns without one 1161 in 1188; a replay identical but for
// `max_tokens` re-wrote the messages, the same replay with the request's own `max_tokens` read all
// of them and wrote nothing). A Claude refresh therefore sends the request unchanged and stops
// after prefill, so nothing the server keys on can differ.
//
// The warmer keeps going while the transcript still extends the request it holds, compared by
// message identity. Pi rebuilds the transcript from the session at every turn boundary, and the
// rebuild made a fresh object for every custom message (wakes, terminal notices) and for the
// context window's summary, so any session holding one read as changed after its last turn and
// the warmer stopped before its first refresh. `patchStableProjection` gives each session entry
// the same message objects on every rebuild.
import { fileURLToPath } from "node:url";

const PACKAGE_AGENT = "@earendil-works/pi-coding-agent";
import { PI_VERSION as VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[cache-warming:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[cache-warming:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function patch(id, path, preimageSha256, apply) {
  return Object.freeze({ id, packageName: PACKAGE_AGENT, version: VERSION, path, preimageSha256, apply });
}

export function patchCacheWarmer(source) {
  // A restart keeps warming: the held request is saved when the runtime closes and taken up again
  // by the next runtime of the same session (persistHeld / resumeSaved below).
  source = `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
/** Where a closing runtime leaves its held request: the session's artifacts folder, which no session scan reads. */
export function savedWarmPath(sessionFile) {
    if (typeof sessionFile !== "string" || !sessionFile.endsWith(".jsonl"))
        return undefined;
    return join(dirname(sessionFile), \`\${sessionFile.slice(dirname(sessionFile).length + 1, -".jsonl".length)}-artifacts\`, "cache-warm.json");
}
/** The id of the latest message on the branch: a saved request is resumed only while it is still the latest. */
export function lastMessageEntryId(entries) {
    for (let index = entries.length - 1; index >= 0; index--) {
        if (entries[index]?.type === "message")
            return entries[index].id ?? null;
    }
    return null;
}
/** Request options as data: no functions, signals or credentials (the next runtime resolves its own). */
const UNSAVED_OPTIONS = new Set(["signal", "apiKey", "headers", "env", "model"]);
export function savedRequestOptions(options) {
    const saved = {};
    for (const [key, value] of Object.entries(options ?? {})) {
        if (UNSAVED_OPTIONS.has(key) || typeof value === "function" || value === undefined)
            continue;
        saved[key] = value;
    }
    return JSON.parse(JSON.stringify(saved));
}
${source}`;
  let next = replaceOnce(
    source,
    `        return {
            state: refreshing ? "refreshing" : "scheduled",
            nextWarmAt: run.nextWarmAt,
            decision,
            extensionOverride: run.extensionOverride,
        };`,
    `        return {
            state: refreshing ? "refreshing" : "scheduled",
            nextWarmAt: run.nextWarmAt,
            ...(run.anchoredUntil === undefined ? {} : { until: run.anchoredUntil }),
            intervalMs: run.delayMs,
            decision,
            extensionOverride: run.extensionOverride,
        };`,
    "status-until",
  );
  next = replaceOnce(
    next,
    `/** Prompt size of the most recent real request on the branch, as reported by the provider. */`,
    `/**
 * Marks the async work of one refresh. A Claude refresh sends the request as it was, max_tokens
 * included, so a before_provider_request handler cannot tell it from the person's request by
 * its payload; it asks isCacheWarmRequest() instead. The instance lives under a global symbol
 * so extensions loaded from another module graph read the same one.
 */
import { AsyncLocalStorage } from "node:async_hooks";
const CACHE_WARM_SCOPE = (globalThis[Symbol.for("rubato.cache-warm-scope")] ??= new AsyncLocalStorage());
export function isCacheWarmRequest() {
    return CACHE_WARM_SCOPE.getStore() === true;
}
/**
 * How long a cache entry lives once written: Anthropic's 1h tier, Codex's 30m, and for Gemini on
 * Vertex the low end of the 15-20 minute TTL the Gemini 4 Argon developer guide gives
 * (implicit caching only, no explicit TTL to read; the hard ceiling is 24h after creation).
 */
export const RUBATO_CACHE_LIFETIME_MS = Object.freeze({
    anthropic: 60 * 60_000,
    "openai-codex": 30 * 60_000,
    "google-vertex": 15 * 60_000,
});
/**
 * Rubato refresh interval per provider. Stock gives a late timer half of the lifetime left
 * after the interval (10m Anthropic, 5m Codex, 2.5m Vertex) before it calls the refresh a miss.
 */
export const RUBATO_WARMING_INTERVAL_MS = Object.freeze({
    anthropic: 40 * 60_000,
    "openai-codex": 20 * 60_000,
    "google-vertex": 10 * 60_000,
});
/** Rubato keeps warming this long after the latest user input, unless the session set its own end. */
export const RUBATO_WARMING_HORIZON_MS = 2 * 60 * 60_000;
/**
 * Refreshes sent after a turn when no one set an end, per provider; a provider without an
 * entry is refreshed through the whole default window.
 */
export const RUBATO_DEFAULT_REFRESHES = Object.freeze({
    anthropic: 1,
    "openai-codex": 2,
});
/** The longest a session may ask for from now: warming keeps its runtime loaded that long. */
export const RUBATO_WARMING_MAX_HOURS = 24;
export function rubatoWarmingIntervalMs(model) {
    return RUBATO_WARMING_INTERVAL_MS[model?.provider];
}
export function modelSupportsWarming(model) {
    if (!model)
        return false;
    if (rubatoWarmingIntervalMs(model) !== undefined)
        return true;
    return getPromptCacheTtlMs(model) !== undefined;
}
/**
 * Gemini on Vertex has no refreshable lifetime to rely on: Google documents a 15-20 minute TTL and
 * a 24h ceiling after creation, and says nothing about a read extending it. A refresh that comes
 * back with nothing read has just paid full input price to write a new entry, and repeating that
 * every interval costs more than one cold request, so the first miss ends warming.
 */
export function warmMissedCache(model, usage) {
    return model?.provider === "google-vertex" && usage !== undefined && !(usage.cacheRead > 0);
}
/**
 * Refreshes that send the request unchanged and stop after prefill: Codex cannot cap output on
 * the wire, and a capped Claude replay warms a cache the next real request never reads.
 */
function stopsAfterPrefill(model) {
    return model?.provider === "openai-codex" || model?.api === "anthropic-messages";
}
/**
 * Whether the latest response carried an Anthropic server compaction block. After one, the
 * request the warmer holds is the pre-compaction prefix: nothing will read it again, and
 * replaying it crosses the compaction trigger and makes the server summarize a second time.
 */
export function lastResponseCompacted(entries) {
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry?.type !== "message" || entry.message?.role !== "assistant")
            continue;
        const content = entry.message.content;
        return Array.isArray(content) && content.some((block) => block?.type === "providerNative" && block.subtype === "compaction");
    }
    return false;
}
/**
 * A session's own warmer choice, persisted as a custom entry (never sent to the model):
 * whether it warms, and the end the person set (until) with when they set it (setAt),
 * both epoch ms. Off stays off across later inputs until the person turns it back on.
 */
export const SESSION_WARMING_ENTRY = "rubato.cache-warming";
export function validWarmingHours(hours) {
    return Number.isInteger(hours) && hours >= 1 && hours <= RUBATO_WARMING_MAX_HOURS;
}
export function sessionWarming(entries) {
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry?.type === "custom" && entry.customType === SESSION_WARMING_ENTRY) {
            const { until, setAt } = entry.data ?? {};
            return {
                enabled: entry.data?.enabled !== false,
                ...(Number.isFinite(until) && Number.isFinite(setAt) ? { until, setAt } : {}),
            };
        }
    }
    return { enabled: true };
}
/** Timestamp of the latest user-authored message on the branch. */
export function lastUserInputAt(entries) {
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry?.type === "message" && entry.message?.role === "user") {
            const at = entry.message.timestamp ?? Date.parse(entry.timestamp);
            return Number.isFinite(at) ? at : undefined;
        }
    }
    return undefined;
}
/**
 * The companion's conversation (harness/companion COMPANION_ENTRY): it is always on, so its
 * cache stays warm without an end while warming is on.
 */
export const COMPANION_SESSION_ENTRY = "rubato.companion";
export function companionSession(entries) {
    return entries.some((entry) => entry?.type === "custom" && entry.customType === COMPANION_SESSION_ENTRY);
}
/**
 * When warming ends: two hours after the latest user input, or the end the person set.
 * The latest action wins: an end set after that input stands as set (shorter too), and a
 * later input keeps the set end only if it reaches further. Undefined with neither.
 * The companion warms without an end (Infinity).
 */
export function warmingDeadline(entries, preference = sessionWarming(entries)) {
    if (companionSession(entries))
        return Number.POSITIVE_INFINITY;
    const inputAt = lastUserInputAt(entries);
    const fromInput = inputAt === undefined ? undefined : inputAt + RUBATO_WARMING_HORIZON_MS;
    if (preference.until === undefined)
        return fromInput;
    if (inputAt === undefined || preference.setAt >= inputAt)
        return preference.until;
    return Math.max(preference.until, fromInput);
}
/** Prompt size of the most recent real request on the branch, as reported by the provider. */`,
    "policy",
  );
  next = replaceOnce(
    next,
    `        if (!isCacheWarmingReplayable(request.model, request.options)) {`,
    `        // An uncapped Claude replay retains the original thinking budget and cache key.
        if (!stopsAfterPrefill(request.model) && !isCacheWarmingReplayable(request.model, request.options)) {`,
    "replayable",
  );
  next = replaceOnce(
    next,
    `        const ttlMs = getPromptCacheTtlMs(request.model, request.options);
        if (ttlMs === undefined) {`,
    `        const rubatoIntervalMs = request.options?.cacheRetention === "none" ? undefined : rubatoWarmingIntervalMs(request.model);
        const ttlMs = rubatoIntervalMs === undefined
            ? getPromptCacheTtlMs(request.model, request.options)
            : RUBATO_CACHE_LIFETIME_MS[request.model.provider];
        if (ttlMs === undefined) {`,
    "start-ttl",
  );
  next = replaceOnce(
    next,
    `        const delayMs = getCacheWarmingDelayMs(ttlMs);`,
    `        const delayMs = rubatoIntervalMs ?? getCacheWarmingDelayMs(ttlMs);
        // No person's input and no end set: nothing to warm for until one is set (the request
        // stays held, so setting an end warms from it).
        if (rubatoIntervalMs !== undefined && this.deadline() === undefined) {
            this.stop("no person's input to warm for");
            return;
        }`,
    "start-delay",
  );
  next = replaceOnce(
    next,
    `            nextWarmAt: 0,
            extensionOverride: false,
        };
        this.schedule(this.run);`,
    `            nextWarmAt: 0,
            extensionOverride: false,
            firstTouchAt: touchedAt,
            anchoredUntil: rubatoIntervalMs === undefined
                ? undefined
                : this.deadline(),
        };
        this.schedule(this.run);`,
    "start-anchor",
  );
  next = replaceOnce(
    next,
    `        run.phase = "idle";
        const deadline = run.startedAt + CACHE_WARMING_MAX_IDLE_AGE_MS;
        if (run.nextWarmAt > deadline || Date.now() >= deadline) {
            this.stop("30-minute idle safety limit reached");
        }`,
    `        run.phase = "idle";
        const deadline = run.anchoredUntil ?? run.startedAt + CACHE_WARMING_MAX_IDLE_AGE_MS;
        if (run.nextWarmAt > deadline || Date.now() >= deadline || (run.anchoredUntil !== undefined && run.nextWarmAt >= deadline)) {
            this.stop(run.anchoredUntil === undefined ? "30-minute idle safety limit reached" : "warming window ended");
        }`,
    "settled-deadline",
  );
  next = replaceOnce(
    next,
    `        const deadline = run.startedAt + (run.phase === "idle" ? CACHE_WARMING_MAX_IDLE_AGE_MS : CACHE_WARMING_MAX_AGE_MS);
        if (run.nextWarmAt > deadline || Date.now() >= deadline) {
            this.stop(run.phase === "idle" ? "30-minute idle safety limit reached" : "one-hour safety limit reached");
            return;
        }`,
    `        const deadline = run.anchoredUntil ?? run.startedAt + (run.phase === "idle" ? CACHE_WARMING_MAX_IDLE_AGE_MS : CACHE_WARMING_MAX_AGE_MS);
        // The window runs up to its end: a refresh due exactly at the end is not sent.
        if (run.nextWarmAt > deadline || Date.now() >= deadline || (run.anchoredUntil !== undefined && run.nextWarmAt >= deadline)) {
            this.stop(run.anchoredUntil !== undefined
                ? "warming window ended"
                : run.phase === "idle" ? "30-minute idle safety limit reached" : "one-hour safety limit reached");
            return;
        }`,
    "schedule-deadline",
  );
  next = replaceOnce(
    next,
    `    stop(reason, stopped) {
        this.clearRun();
        this.inactive = { state: "inactive", reason, ...stopped };
    }`,
    `    stop(reason, stopped) {
        const hadRun = this.run !== undefined;
        const prevReason = this.inactive?.reason;
        this.clearRun();
        this.inactive = { state: "inactive", reason, ...stopped };
        if (hadRun || prevReason !== reason)
            this.onStatusChanged?.("stopped");
    }`,
    "stop-notify",
  );
  next = replaceOnce(
    next,
    `        run.timer = setTimeout(() => void this.refresh(run), Math.max(0, run.nextWarmAt - Date.now()));
        run.timer.unref?.();`,
    `        run.timer = setTimeout(() => void this.refresh(run), Math.max(0, run.nextWarmAt - Date.now()));
        run.timer.unref?.();
        this.onStatusChanged?.("scheduled");`,
    "schedule-notify",
  );
  next = replaceOnce(
    next,
    `    async refresh(run) {
        run.timer = undefined;
        if (!this.validateRun(run))
            return;`,
    `    async refresh(run) {
        run.timer = undefined;
        if (!this.validateRun(run))
            return;
        // The response to the held request may have compacted since start(); that request is
        // then a dead prefix, and replaying it would compact again.
        if (lastResponseCompacted(this.sessionManager.getBranch())) {
            this.stop("server compaction replaced the prefix");
            return;
        }`,
    "refresh-compaction",
  );
  next = replaceOnce(
    next,
    `            const message = await this.models
                .streamSimple(run.model, run.context, getCacheWarmingRequestOptions(run.options, run.controller.signal))
                .result();
            if (!this.validateRun(run))
                return;
            if (message.stopReason !== "error" && message.stopReason !== "aborted") {
                const entry = this.sessionManager.appendUsage("cache_warm", message.provider, message.responseModel ?? message.model, message.usage, extensionOverride ? "extension override" : undefined);
                this.onWarmed?.(entry);
            }`,
    `            const warmController = new AbortController();
            const abortWarm = () => warmController.abort();
            run.controller.signal.addEventListener("abort", abortWarm, { once: true });
            let prefillOnly = false;
            let message;
            try {
                message = await CACHE_WARM_SCOPE.run(true, async () => {
                    // Never replace the live provider thread with the replay's continuation.
                    const options = stopsAfterPrefill(run.model)
                        ? { ...run.options, disableContinuation: true, maxRetries: 0, signal: warmController.signal }
                        : getCacheWarmingRequestOptions(run.options, warmController.signal);
                    const events = this.models.streamSimple(run.model, run.context, options);
                    if (stopsAfterPrefill(run.model)) {
                        for await (const event of events) {
                            if (event.type === "done" || event.type === "error")
                                break;
                            if (event.type !== "start") {
                                prefillOnly = true;
                                warmController.abort();
                                break;
                            }
                        }
                    }
                    return events.result();
                });
            }
            finally {
                run.controller.signal.removeEventListener("abort", abortWarm);
            }
            if (!this.validateRun(run))
                return;
            if (prefillOnly || (message.stopReason !== "error" && message.stopReason !== "aborted")) {
                const note = [extensionOverride ? "extension override" : undefined, prefillOnly ? "stopped after prefill" : undefined]
                    .filter(Boolean).join("; ") || undefined;
                const entry = this.sessionManager.appendUsage("cache_warm", message.provider ?? run.model.provider, message.responseModel ?? message.model ?? run.model.id, message.usage, note);
                if (this.held)
                    this.held.touchedAt = Date.now();
                this.onWarmed?.(entry);
                if (!prefillOnly && warmMissedCache(run.model, message.usage)) {
                    this.stop("refresh missed the cache; a read does not extend its life");
                    return;
                }
            }`,
    "refresh",
  );
  // A session can switch its own warmer off; to the warmer that reads as mode "off".
  next = replaceOnce(
    next,
    `        this.getMode = getMode;`,
    `        this.getMode = () => (this.sessionDisabled() ? "off" : getMode());`,
    "session-mode",
  );
  // The latest request is held while the session is off, so switching it back on resumes from it.
  next = replaceOnce(
    next,
    `    start(request, isCurrent) {
        this.clearRun();`,
    `    start(request, isCurrent, touchedAt) {
        // requestAt is when the person's side last sent this request; a resume keeps it.
        const requestAt = touchedAt === undefined ? Date.now() : this.held?.requestAt ?? touchedAt;
        this.held = { request, isCurrent, touchedAt: touchedAt ?? Date.now(), requestAt };
        this.clearRun();`,
    "start-held",
  );
  // A resumed run counts its first refresh from when the cache was last touched.
  next = replaceOnce(
    next,
    `        run.nextWarmAt = Date.now() + run.delayMs;`,
    `        run.nextWarmAt = (run.firstTouchAt ?? Date.now()) + run.delayMs;
        run.firstTouchAt = undefined;`,
    "schedule-first-touch",
  );
  next = replaceOnce(
    next,
    `    cancel() {
        this.stop("inactive");
    }`,
    `    cancel() {
        this.persistHeld();
        this.stop("inactive");
    }
    /**
     * The runtime is closing (an engine restart, a reload): a run still due is saved with the
     * request it replays, so the next runtime of this session keeps the cache warm (resumeSaved).
     */
    persistHeld() {
        const run = this.run;
        const held = this.held;
        const file = savedWarmPath(this.sessionManager.getSessionFile?.());
        if (!run || !held || !file || this.getMode() === "off" || !run.isCurrent())
            return;
        try {
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, JSON.stringify({
                version: 1,
                model: { provider: held.request.model.provider, id: held.request.model.id },
                context: held.request.context,
                options: savedRequestOptions(held.request.options),
                touchedAt: held.touchedAt,
                requestAt: held.requestAt,
                leaf: lastMessageEntryId(this.sessionManager.getBranch()),
            }), { mode: 0o600 });
        }
        catch {
            // Losing the saved request only means the next runtime warms from its next message.
        }
    }
    /**
     * Takes up a request a closing runtime saved for this session, once: only while the session's
     * model and latest message are still the ones it was sent with, and its cache entry is still
     * alive. Otherwise the cache warms again from the next message, as before.
     */
    resumeSaved({ getModel, currentModel, rebuildOptions } = {}) {
        const file = savedWarmPath(this.sessionManager.getSessionFile?.());
        if (!file)
            return false;
        let saved;
        try {
            saved = JSON.parse(readFileSync(file, "utf8"));
        }
        catch {
            return false;
        }
        rmSync(file, { force: true });
        const provider = saved?.model?.provider;
        const lifetime = RUBATO_CACHE_LIFETIME_MS[provider];
        const model = provider ? getModel?.(provider, saved.model.id) : undefined;
        const current = currentModel?.();
        const leaf = () => lastMessageEntryId(this.sessionManager.getBranch());
        if (saved?.version !== 1 || !model || this.run || this.getMode() === "off"
            || current?.provider !== provider || current?.id !== saved.model.id
            || saved.leaf !== leaf() || !Number.isFinite(saved.touchedAt)
            || lifetime === undefined || Date.now() >= saved.touchedAt + lifetime)
            return false;
        const options = rebuildOptions ? rebuildOptions(model, saved.options) : saved.options;
        const isCurrent = () => {
            const now = currentModel?.();
            return now?.provider === provider && now?.id === saved.model.id && leaf() === saved.leaf;
        };
        this.held = { requestAt: Number.isFinite(saved.requestAt) ? saved.requestAt : saved.touchedAt };
        this.start({ model, context: saved.context, options }, isCurrent, saved.touchedAt);
        // Nothing is running in a runtime just opened: the request waits as after a settled turn.
        this.onAgentSettled();
        return this.run !== undefined;
    }
    /** This session's warmer choice (read once from the session). */
    sessionPreference() {
        this.sessionPref ??= sessionWarming(this.sessionManager.getBranch());
        return this.sessionPref;
    }
    sessionDisabled() {
        return !this.sessionPreference().enabled;
    }
    /**
     * When warming ends for this session (warmingDeadline), or undefined before any input.
     * In the default window (an end that comes from the input, not one someone set) a provider
     * in RUBATO_DEFAULT_REFRESHES ends just after that many refreshes past the held request,
     * with the late-timer allowance, so the published end is the one the warmer acts on.
     */
    deadline() {
        const preference = this.sessionPreference();
        const end = warmingDeadline(this.sessionManager.getBranch(), preference);
        const held = this.held;
        const provider = held?.request.model?.provider;
        const refreshes = RUBATO_DEFAULT_REFRESHES[provider];
        const intervalMs = rubatoWarmingIntervalMs(held?.request.model);
        if (!Number.isFinite(end) || end === preference.until || refreshes === undefined || intervalMs === undefined)
            return end;
        const graceMs = Math.floor((RUBATO_CACHE_LIFETIME_MS[provider] - intervalMs) / 2);
        return Math.min(end, held.requestAt + refreshes * intervalMs + graceMs);
    }
    /**
     * Change this session's warmer: on/off, and hours from now to end warming. Turning it
     * on when it has no live window (ended, or never had one: no person's input) starts two
     * hours from now, whether or not it was switched off. The choice persists
     * in the session, so later turns and a new runtime keep it. A warmer that is on restarts
     * from the latest request, counting from when the cache was last touched, so a longer
     * window picks up again and a shorter one ends where it should.
     */
    setSessionWarming({ enabled, hours } = {}) {
        const current = this.sessionPreference();
        const now = Date.now();
        const ended = !(this.deadline() > now);
        const until = validWarmingHours(hours) ? now + hours * 3_600_000
            : enabled === true && ended ? now + RUBATO_WARMING_HORIZON_MS
                : undefined;
        const next = {
            enabled: typeof enabled === "boolean" ? enabled : current.enabled,
            ...(until !== undefined ? { until, setAt: now }
                : current.until === undefined ? {} : { until: current.until, setAt: current.setAt }),
        };
        if (next.enabled === current.enabled && next.until === current.until)
            return;
        this.sessionManager.appendCustomEntry(SESSION_WARMING_ENTRY, next);
        this.sessionPref = next;
        if (!next.enabled) {
            const hadRun = this.run !== undefined;
            this.onModeChanged();
            if (!hadRun)
                this.onStatusChanged?.("settings");
            return;
        }
        const held = this.held;
        if (held && this.getMode() !== "off")
            this.start(held.request, held.isCurrent, held.touchedAt);
        else
            this.onStatusChanged?.("settings");
    }`,
    "session-switch",
  );
  return replaceOnce(
    next,
    `        return evaluateCacheWarming(run.model, lastPromptTokens(this.sessionManager.getBranch()), run.phase);`,
    `        const promptTokens = lastPromptTokens(this.sessionManager.getBranch());
        const decision = evaluateCacheWarming(run.model, promptTokens, run.phase);
        if (run.anchoredUntil === undefined)
            return decision;
        // Within the user-selected window, reuse pi-ai's prices but not its idle probability.
        return {
            ...decision,
            continuationProbability: 1,
            expectedSavings: decision.missCost - decision.warmCost,
            economicsAvailable: promptTokens > 0,
            action: promptTokens > 0 ? "warm" : "stop",
        };`,
    "economics",
  );
}

/**
 * The next runtime takes up a saved request (CacheWarmer.resumeSaved) with options rebuilt here,
 * where the real requests get theirs: the provider headers and the extensions' payload hooks.
 */
export function patchSdkResumeSaved(source) {
  return replaceOnce(
    source,
    `    // Restore missing settings metadata for older sessions.`,
    `    cacheWarmer.resumeSavedRequest = () => cacheWarmer.resumeSaved({
        getModel: (provider, id) => modelRuntime.getModel(provider, id),
        currentModel: () => agent.state.model,
        rebuildOptions: (_model, saved) => buildRequestOptions({
            ...saved,
            onPayload: transformProviderPayload,
            onResponse: handleProviderResponse,
            onProviderStreamEvent: handleProviderStreamEvent,
        }),
    });
    // Restore missing settings metadata for older sessions.`,
    "sdk-resume-saved",
  );
}

/** Resumed once the extensions are bound, so a refresh due at once already passes through their hooks. */
export function patchAgentSessionResumeSaved(source) {
  let next = replaceOnce(
    source,
    `        if (this._cacheWarmer) {
            this._cacheWarmer.onWarmed = (entry) => this._emit({ type: "entry_appended", entry });
        }`,
    `        if (this._cacheWarmer) {
            const emitWarmingChange = (reason, entry) => {
                this._resourceLoader?.eventBus?.emit?.("rubato.cache-warming.changed", {
                    reason,
                    ...(entry ? { entry } : {}),
                    status: this.cacheWarmingStatus ?? null,
                });
            };
            const statusGetter = () => this.cacheWarmingStatus ?? null;
            this._cacheWarmerStatusGetter = statusGetter;
            this.sessionManager[Symbol.for("rubato.cache-warming.status")] = statusGetter;
            this._cacheWarmer.onWarmed = (entry) => {
                this._emit({ type: "entry_appended", entry });
                emitWarmingChange("warmed", entry);
            };
            this._cacheWarmer.onStatusChanged = (reason) => {
                emitWarmingChange(reason);
            };
        }`,
    "agent-session-warmer-events",
  );
  next = replaceOnce(
    next,
    `        if (this._cacheWarmer) {
            this._cacheWarmer.onWarmed = undefined;
            this._cacheWarmer.cancel();
        }`,
    `        if (this._cacheWarmer) {
            this._cacheWarmer.onWarmed = undefined;
            this._cacheWarmer.onStatusChanged = undefined;
            if (this.sessionManager[Symbol.for("rubato.cache-warming.status")] === this._cacheWarmerStatusGetter)
                delete this.sessionManager[Symbol.for("rubato.cache-warming.status")];
            this._cacheWarmer.cancel();
        }`,
    "agent-session-warmer-dispose",
  );
  return replaceOnce(
    next,
    `        await this._extensionRunner.emit(this._sessionStartEvent);
        this._extensionRunner.reportUnhandledMcpServers();`,
    `        await this._extensionRunner.emit(this._sessionStartEvent);
        try {
            this._cacheWarmer?.resumeSavedRequest?.();
        }
        catch {
            // A saved request that cannot be taken up only means warming starts at the next message.
        }
        this._extensionRunner.reportUnhandledMcpServers();`,
    "agent-session-resume-saved",
  );
}

/**
 * One session entry projects to the same message objects on every rebuild (see the header).
 * The cache is keyed by the entry and checked against the fields the messages are made from,
 * so an entry whose fields change still projects fresh.
 */
export function patchStableProjection(source) {
  let next = replaceOnce(
    source,
    `export function sessionEntryToContextMessages(entry) {
    if (entry.type === "message") {`,
    `const projectedMessagesByEntry = new WeakMap();
const editedMessagesByEntry = new WeakMap();
function projectionInputs(entry) {
    switch (entry?.type) {
        case "message": return [entry.message];
        case "custom_message": return [entry.customType, entry.content, entry.display, entry.details, entry.timestamp];
        case "branch_summary": return [entry.summary, entry.fromId, entry.timestamp];
        case "compaction": return [entry.summary, entry.tokensBefore, entry.timestamp, entry.systemMessage];
        default: return undefined;
    }
}
function sameItems(left, right) {
    return left.length === right.length && left.every((item, index) => item === right[index]);
}
export function sessionEntryToContextMessages(entry) {
    const inputs = projectionInputs(entry);
    if (!inputs)
        return projectEntryMessages(entry);
    const cached = projectedMessagesByEntry.get(entry);
    if (cached && sameItems(cached.inputs, inputs))
        return [...cached.messages];
    const messages = projectEntryMessages(entry);
    projectedMessagesByEntry.set(entry, { inputs, messages });
    return [...messages];
}
function projectEntryMessages(entry) {
    if (entry.type === "message") {`,
    "stable-projection",
  );
  next = replaceOnce(
    next,
    `    const replacement = edit.replacement;
    if (replacement === null)
        return [];
    return messages.map((message) => {`,
    `    const replacement = edit.replacement;
    if (replacement === null)
        return [];
    const cached = editedMessagesByEntry.get(entry);
    if (cached && cached.edit === edit && sameItems(cached.source, messages))
        return [...cached.messages];
    const edited = messages.map((message) => {`,
    "stable-edit",
  );
  // The same branch projects once. Pi builds the projection (a walk of the whole branch) for every
  // context, usage meter and boundary preview, and Rubato's context notes ask for it again on each
  // new entry: about a dozen times per tool round, 15-30 ms each in a 24,000-entry conversation
  // (2026-11-21). Entries are append-only; the list is replaced, pushed onto or popped (a failed
  // write), never edited in place, so its identity, length and last entry, the leaf and the index
  // say whether anything changed. Callers get their own arrays; the messages are the shared,
  // already stable objects.
  next = replaceOnce(
    next,
    `    buildSessionProjection() {
        return buildSessionProjection(this.getEntries(), this.leafId, this.byId);
    }`,
    `    buildSessionProjection() {
        const entries = this.fileEntries;
        const last = entries[entries.length - 1];
        const memo = this.rubatoProjection;
        if (!memo || memo.entries !== entries || memo.length !== entries.length || memo.last !== last
            || memo.leafId !== this.leafId || memo.byId !== this.byId || memo.indexed !== this.byId.size) {
            const value = buildSessionProjection(this.getEntries(), this.leafId, this.byId);
            this.rubatoProjection = { entries, length: entries.length, last, leafId: this.leafId, byId: this.byId, indexed: this.byId.size, value };
        }
        const { value } = this.rubatoProjection;
        return { ...value, entries: [...value.entries], messages: [...value.messages] };
    }`,
    "projection-memo",
  );
  return replaceOnce(
    next,
    `        return { ...message, content };
    });
}`,
    `        return { ...message, content };
    });
    editedMessagesByEntry.set(entry, { edit, source: messages, messages: edited });
    return [...edited];
}`,
    "stable-edit-store",
  );
}

/**
 * The warmer's live state is in memory; a presentation (the app's context ring) and the
 * session host (which must not unload a runtime with a refresh still due) read it here.
 * `set_session_cache_warming` sets this session's warmer (on/off, hours from now); the global mode stays a setting.
 */
export function patchRpcCacheWarming(source) {
  const next = `import { cacheSnapshot } from "../../rubato-features/statusline/statusline.mjs";\nimport { companionSession, lastUserInputAt, modelSupportsWarming, validWarmingHours } from "../../core/cache-warmer.js";\n${source}`;
  return replaceOnce(
    next,
    `            case "get_session_stats": {`,
    `            case "get_cache_warming":
            case "set_session_cache_warming": {
                const warmer = session._cacheWarmer;
                const branch = session.sessionManager.getBranch();
                const isCompanion = companionSession(branch);
                const supported = Boolean(warmer) && modelSupportsWarming(session.model);
                if (command.type === "set_session_cache_warming") {
                    if (command.enabled !== undefined && typeof command.enabled !== "boolean")
                        return error(id, command.type, "enabled must be a boolean");
                    if (command.hours !== undefined && !validWarmingHours(command.hours))
                        return error(id, command.type, "hours (from now) must be a whole number from 1 to 24");
                    if (!warmer)
                        return error(id, command.type, "This session has no cache warmer");
                    if (!supported)
                        return error(id, command.type, "Cache warming is not supported for this model");
                    warmer.setSessionWarming({ enabled: command.enabled, hours: command.hours });
                }
                const deadline = supported ? warmer.deadline() : undefined;
                return success(id, command.type, {
                    mode: session.settingsManager.getCacheWarmingMode(),
                    supported,
                    companion: isCompanion,
                    indefinite: supported && deadline === Number.POSITIVE_INFINITY,
                    sessionEnabled: supported ? !warmer.sessionDisabled() : false,
                    sessionUntil: Number.isFinite(deadline) ? deadline : null,
                    lastInputAt: lastUserInputAt(branch) ?? null,
                    status: session.cacheWarmingStatus ?? null,
                    cache: cacheSnapshot(branch, session.model, Date.now(), session.cacheWarmingStatus),
                });
            }
            case "get_session_stats": {`,
    "rpc-commands",
  );
}

export const patches = Object.freeze([
  patch("cache-warming:core/cache-warmer.js", "dist/core/cache-warmer.js", "ffa689c2bfb3e452fcd59bfdd04daa4acaa0230725efac61ec294f79ad078750", patchCacheWarmer),
  patch("cache-warming:core/session-manager.js", "dist/core/session-manager.js", "df73493eb63a0309db2bb1a080c5e8ccd6ab1196db787de058bc9bf2c575cef8", patchStableProjection),
  patch("cache-warming:modes/rpc/rpc-mode.js", "dist/modes/rpc/rpc-mode.js", "ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e", patchRpcCacheWarming),
  patch("cache-warming:core/sdk.js", "dist/core/sdk.js", "3a7c93000e0f84b4e6c8460dfdc3aab0f823bd6490cc1cf36183e5677feffb18", patchSdkResumeSaved),
  patch("cache-warming:core/agent-session.js", "dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSessionResumeSaved),
]);
export const files = Object.freeze([]);
export const cacheWarmingFeature = Object.freeze({ id: "cache-warming", patches, files });
export const feature = cacheWarmingFeature;
export default cacheWarmingFeature;
export const sourcePath = fileURLToPath(import.meta.url);
