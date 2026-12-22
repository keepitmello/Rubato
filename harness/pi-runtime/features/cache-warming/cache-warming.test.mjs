import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { cacheWarmingFeature } from "./patches.mjs";
import { COMPANION_ENTRY } from "../../../companion/companion.mjs";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-cache-warming-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const staged = await stagePiRuntime({ sourceRoot, outputRoot: join(scratch, "stage"), features: [cacheWarmingFeature] });
const runtime = resolvePiRuntime({ root: staged.root });
const { CacheWarmer, RUBATO_CACHE_LIFETIME_MS, isCacheWarmRequest, modelSupportsWarming, warmingDeadline } = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/core/cache-warmer.js")).href);
const { SessionManager } = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/core/session-manager.js")).href);
const { AssistantMessageEventStream } = await import(pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/event-stream.js",
)).href);

const MIN = 60_000;
const usage = { input: 0, output: 1, cacheRead: 300_000, cacheWrite: 0, totalTokens: 300_001, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function model(provider) {
  return { provider, id: `${provider}-model`, api: provider === "anthropic" ? "anthropic-messages" : "openai-codex-responses", cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } };
}

function harness(provider, userAt, warmUsage = usage) {
  const branch = [
    // No userAt: a conversation no person has written in, such as a lead a companion started.
    ...(userAt === undefined ? [] : [{ type: "message", message: { role: "user", timestamp: userAt } }]),
    { type: "message", message: { role: "assistant", usage } },
  ];
  const warms = [];
  const calls = [];
  const models = {
    streamSimple(requestModel, _context, options) {
      calls.push({ ...options, warmScope: isCacheWarmRequest() });
      options = calls.at(-1);
      const stream = new AssistantMessageEventStream();
      const message = { role: "assistant", provider: requestModel.provider, model: requestModel.id, usage: warmUsage, stopReason: "stop", content: [] };
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        if (provider !== "google-vertex") {
          stream.push({ type: "text_start", contentIndex: 0, partial: message });
          options.signal.addEventListener("abort", () => stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted" } }));
          return;
        }
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    },
  };
  const sessionManager = {
    getBranch: () => branch,
    appendUsage: (kind, p, m, u, note) => { const entry = { kind, provider: p, note, at: Date.now() }; warms.push(entry); return entry; },
    appendCustomEntry: (customType, data) => { branch.push({ type: "custom", customType, data }); },
  };
  const warmer = new CacheWarmer(models, sessionManager, () => "idle");
  return { warmer, warms, calls, branch };
}

async function advance(ms) {
  mock.timers.tick(ms);
  for (let i = 0; i < 20; i += 1) await new Promise((resolveTick) => setImmediate(resolveTick));
}

// The second default refresh (80 minutes after the turn) rescued few returns and often found the
// entry already evicted, re-writing the whole thread: by default Claude sends only the first.
test("Claude sends one refresh 40 minutes after a turn, inside two hours of the latest user input", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "scheduled");
  assert.equal(warmer.status.nextWarmAt, 40 * MIN);
  // The published end is the one the warmer acts on: the refresh plus the late-timer allowance.
  assert.equal(warmer.status.until, 50 * MIN);
  assert.equal(warmer.deadline(), 50 * MIN);

  await advance(40 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(warms[0].note, "stopped after prefill");
  assert.equal(warmer.status.state, "inactive");
  assert.match(warmer.status.reason, /warming window ended/);
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
});

test("a later turn inside the two hours gets its one refresh, and none past the two hours", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", 0);
  const request = { model: model("anthropic"), context: {}, options: {} };
  // A notification turn at 30 minutes: one refresh at 70.
  await advance(30 * MIN);
  warmer.start(request, () => true);
  warmer.onAgentSettled();
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
  // A turn at 100 minutes: its refresh would land at 140, past the two hours.
  await advance(30 * MIN);
  warmer.start(request, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.deadline(), 120 * MIN);
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
});

test("an end the person sets is warmed to the end, past the one default refresh", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  warmer.setSessionWarming({ hours: 3 });
  for (let step = 0; step < 5; step += 1) await advance(40 * MIN);
  // 40, 80, 120 and 160 minutes; the one at 200 is past the three hours.
  assert.equal(warms.length, 4);
  assert.match(warmer.status.reason, /warming window ended/);
});

// A one-token Claude replay warmed a copy of the cache that the person's next request never read.
test("a Claude refresh sends the request's own output cap and stops after prefill", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms, calls } = harness("anthropic", 0);
  const options = { maxTokens: 64_000, reasoning: "high", sessionId: "s" };
  warmer.start({ model: model("anthropic"), context: {}, options }, () => true);
  warmer.onAgentSettled();
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(calls[0].maxTokens, 64_000);
  assert.equal(calls[0].reasoning, "high");
  assert.equal(calls[0].disableContinuation, true);
  assert.equal(calls[0].signal.aborted, true, "aborted once the prefix was processed");
  assert.equal(warms[0].note, "stopped after prefill");
  assert.equal(calls[0].warmScope, true, "payload handlers can tell the replay apart");
  assert.equal(isCacheWarmRequest(), false, "and only while it is in flight");
});

test("a budget-thinking Claude request is warmed: the replay keeps the budget it derives from max_tokens", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: { reasoning: "high" } }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "scheduled");
});

// The user came back to Codex threads mostly within 70 minutes; later refreshes cost more than
// they rescued, so by default Codex sends the first two.
test("Codex sends two refreshes 20 minutes apart after a turn and stops each after prefill", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("openai-codex", 0);
  warmer.start({ model: model("openai-codex"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.nextWarmAt, 20 * MIN);
  // The second refresh plus the 5-minute late-timer allowance.
  assert.equal(warmer.status.until, 45 * MIN);
  await advance(20 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(warms[0].note, "stopped after prefill");
  for (let step = 0; step < 4; step += 1) await advance(20 * MIN);
  assert.equal(warms.length, 2, "20 and 40 minutes");
  assert.match(warmer.status.reason, /warming window ended/);
  await advance(20 * MIN);
  assert.equal(warms.length, 2);
});

test("a request that disabled caching is not warmed", () => {
  const { warmer } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: { cacheRetention: "none" } }, () => true);
  assert.equal(warmer.status.state, "inactive");
});

test("a response that server-compacted ends warming instead of replaying the old prefix", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms, branch } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  branch.push({ type: "message", message: { role: "assistant", usage, content: [{ type: "providerNative", subtype: "compaction", raw: { type: "compaction", content: "summary" } }] } });
  warmer.onAgentSettled();
  await advance(40 * MIN);
  assert.equal(warms.length, 0);
  assert.match(warmer.status.reason, /server compaction replaced the prefix/);
});

test("a session's switch stops only its warmer, stays off across turns, and resumes from the last touch", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms, branch } = harness("anthropic", 0);
  const request = { model: model("anthropic"), context: {}, options: {} };
  warmer.start(request, () => true);
  warmer.onAgentSettled();

  await advance(10 * MIN);
  warmer.setSessionWarming({ enabled: false });
  assert.equal(warmer.status.state, "inactive");
  assert.deepEqual(branch.at(-1), { type: "custom", customType: "rubato.cache-warming", data: { enabled: false } });
  await advance(40 * MIN);
  assert.equal(warms.length, 0);

  // A later turn in the same session is not warmed either.
  warmer.start(request, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "inactive");

  // Back on: the first refresh counts from that turn's request (50m), not from now.
  await advance(20 * MIN);
  warmer.setSessionWarming({ enabled: true });
  assert.equal(warmer.status.state, "scheduled");
  assert.equal(warmer.status.nextWarmAt, 90 * MIN);
  await advance(20 * MIN);
  assert.equal(warms.length, 1);
});

test("a session switched off stays off in a new runtime", () => {
  const { warmer, branch } = harness("anthropic", 0);
  branch.push({ type: "custom", customType: "rubato.cache-warming", data: { enabled: false } });
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  assert.equal(warmer.status.state, "inactive");
  assert.equal(warmer.sessionDisabled(), true);
});

test("warming is on unless the person turned it off in settings", async () => {
  const { SettingsManager } = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/core/settings-manager.js")).href);
  assert.equal(SettingsManager.inMemory({}).getCacheWarmingMode(), "idle");
  const settings = SettingsManager.inMemory({ cacheWarming: "off", notices: { cacheWarming: true, cacheMisses: false } });
  assert.equal(settings.getCacheWarmingMode(), "off");
  assert.equal(settings.getNotices().cacheWarming, true);
  assert.equal(settings.getNotices().cacheMisses, false);
});

test("hours count from now, so a session idle for hours can still be warmed on", async (t) => {
  // The case that showed the bug: the latest message was 9 hours ago, agent turns kept the
  // cache warm, and asking for 7 hours put the end 2 hours in the past.
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9 * 60 * MIN });
  t.after(() => mock.timers.reset());
  const { warmer, warms, branch } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "inactive", "two hours after a 9-hour-old input are over");

  warmer.setSessionWarming({ hours: 7 });
  assert.deepEqual(branch.at(-1).data, { enabled: true, until: 16 * 60 * MIN, setAt: 9 * 60 * MIN });
  assert.equal(warmer.deadline(), 16 * 60 * MIN);
  assert.equal(warmer.status.state, "scheduled");
  assert.equal(warmer.status.until, 16 * 60 * MIN);
  await advance(40 * MIN);
  assert.equal(warms.length, 1);

  // A new runtime of the same session reads the end back.
  const again = harness("anthropic", 0);
  again.branch.push(...branch.filter((entry) => entry.type === "custom"));
  assert.equal(again.warmer.deadline(), 16 * 60 * MIN);
});

test("the latest action wins: an end set after the input can be shorter, a later input still gets two hours", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, branch } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmingDeadline(branch), 2 * 60 * MIN);

  await advance(10 * MIN);
  warmer.setSessionWarming({ hours: 1 });
  assert.equal(warmer.deadline(), 70 * MIN, "shorter than the two hours after the input");
  assert.equal(warmer.status.until, 70 * MIN);

  // A later input gets its two hours over the shorter end …
  branch.push({ type: "message", message: { role: "user", timestamp: 20 * MIN } });
  assert.equal(warmingDeadline(branch), 140 * MIN);
  // … and keeps a set end that reaches further.
  warmer.setSessionWarming({ hours: 6 });
  branch.push({ type: "message", message: { role: "user", timestamp: 30 * MIN } });
  assert.equal(warmer.deadline(), 10 * MIN + 6 * 60 * MIN);
});

test("a shorter end stops warming at that end", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", 0);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  // Two ticks, so the 40-minute timer fires on time. One 70-minute tick would make it 30 minutes
  // late, and since 0.87 stock drops a refresh that late (see the late-timer test below).
  await advance(40 * MIN);
  await advance(30 * MIN);
  assert.equal(warms.length, 1);
  // One hour from 70m ends at 130m: the refreshes at 80m and 120m are inside it …
  warmer.setSessionWarming({ hours: 1 });
  assert.equal(warmer.status.until, 130 * MIN);
  await advance(10 * MIN);
  await advance(40 * MIN);
  assert.equal(warms.length, 3);
  // … and the one at 160m is past it, so warming ends.
  assert.equal(warmer.status.state, "inactive");
  assert.match(warmer.status.reason, /warming window ended/);
});

test("turning the switch back on after the window ended starts two hours from now", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 3 * 60 * MIN });
  t.after(() => mock.timers.reset());
  const { warmer } = harness("anthropic", 0);
  warmer.setSessionWarming({ enabled: false });
  assert.equal(warmer.deadline(), 2 * 60 * MIN, "off keeps the old end");
  warmer.setSessionWarming({ enabled: true });
  assert.equal(warmer.deadline(), 5 * 60 * MIN);
});

test("turning the switch back on inside the window keeps its end", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 30 * MIN });
  t.after(() => mock.timers.reset());
  const { warmer } = harness("anthropic", 0);
  warmer.setSessionWarming({ enabled: false });
  warmer.setSessionWarming({ enabled: true });
  assert.equal(warmer.deadline(), 2 * 60 * MIN);
});

test("an older per-session hours choice falls back to two hours after the input", () => {
  const { warmer, branch } = harness("anthropic", 0);
  branch.push({ type: "custom", customType: "rubato.cache-warming", data: { enabled: true, hours: 7 } });
  assert.equal(warmer.deadline(), 2 * 60 * MIN);
});

test("a session turned off stays off through later inputs until it is turned back on", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms, branch } = harness("anthropic", 0);
  const request = { model: model("anthropic"), context: {}, options: {} };
  warmer.start(request, () => true);
  warmer.onAgentSettled();
  warmer.setSessionWarming({ enabled: false });
  assert.equal(warmer.status.state, "inactive");

  // A new message and turn do not bring it back.
  branch.push({ type: "message", message: { role: "user", timestamp: Date.now() } });
  warmer.start(request, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.sessionDisabled(), true);
  assert.notEqual(warmer.status.state, "scheduled");
  assert.equal(warms.length, 0);

  warmer.setSessionWarming({ enabled: true });
  assert.equal(warmer.status.state, "scheduled");
});

// Stock (0.87+) gives a late timer half of the lifetime left after the interval, then calls the
// refresh a miss: a refresh that late would write a new cache at full price instead of warming.
// Rubato passes the real entry lifetime, so that grace is 10 minutes for Claude, 5 for Codex and 2.5 for Vertex.
for (const [provider, intervalMin, graceMin] of [["anthropic", 40, 10], ["openai-codex", 20, 5], ["google-vertex", 10, 2.5]]) {
  test(`${provider}: a timer that fires late still warms within ${graceMin} minutes, and stops after`, async (t) => {
    t.after(() => mock.timers.reset());
    // Each lateness on a fresh warmer: after a warm the next one counts from that warm.
    for (const [lateMs, warmed] of [[5_000, true], [graceMin * MIN, true], [graceMin * MIN + 1, false]]) {
      mock.timers.reset();
      mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
      const { warmer, warms } = harness(provider, 0);
      warmer.setSessionWarming({ hours: 2 });
      warmer.start({ model: model(provider), context: {}, options: {} }, () => true);
      warmer.onAgentSettled();
      assert.equal(warmer.status.nextWarmAt, intervalMin * MIN);
      await advance(intervalMin * MIN + lateMs);
      if (warmed) {
        assert.equal(warms.length, 1, `${lateMs} ms late still warms`);
        assert.equal(warmer.status.state, "scheduled");
      } else {
        assert.equal(warms.length, 0, `${lateMs} ms late is past the grace`);
        assert.equal(warmer.status.state, "inactive");
        assert.match(warmer.status.reason, /cache refresh deadline missed/);
      }
      warmer.cancel();
    }
  });
}

// The stock check (sdk.js cacheContextIsCurrent): the transcript still extends the request
// when every message the request held is the same object at the same place.
function extendsRequest(requested, current) {
  return requested.length <= current.length && requested.every((message, index) => current[index] === message);
}

test("rebuilding the transcript keeps the request it extends, with notices, a summary and edits in it", () => {
  const session = SessionManager.inMemory("/tmp");
  const text = (value) => [{ type: "text", text: value }];
  const user = session.appendMessage({ role: "user", content: text("first"), timestamp: 1 });
  session.appendMessage({ role: "assistant", content: text("ok"), usage, timestamp: 2 });
  session.appendCompaction("summary of the first window", user, 100);
  session.appendCustomMessageEntry("rubato-runtime:wake", "a background task finished", false);
  const edited = session.appendMessage({ role: "user", content: text("long tool output"), timestamp: 3 });
  session.appendContextEdit(edited, { content: "trimmed" });
  const requested = session.buildSessionProjection().messages;
  assert.deepEqual(requested.map((message) => message.role), ["compactionSummary", "user", "assistant", "custom", "user"]);

  session.appendMessage({ role: "assistant", content: text("done"), usage, timestamp: 4 });
  // Each turn boundary rebuilds the transcript from the session (agent-session _refreshFinalizedContext).
  const rebuilt = session.buildSessionProjection().messages;
  assert.ok(extendsRequest(requested, rebuilt), "the rebuilt transcript still extends the request");
  assert.equal(rebuilt[4].content, "trimmed");
});

test("a warmer holding a transcript with a notice still refreshes after the turn boundary rebuild", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const session = SessionManager.inMemory("/tmp");
  session.appendMessage({ role: "user", content: [{ type: "text", text: "go" }], timestamp: 0 });
  session.appendCustomMessageEntry("senpi-terminal:notification", "watcher fired", false);
  let transcript = session.buildSessionProjection().messages;
  const requested = transcript;
  session.appendMessage({ role: "assistant", content: [], usage, timestamp: 1 });
  transcript = session.buildSessionProjection().messages;

  const { warmer, warms } = harness("anthropic", 0);
  warmer.setSessionWarming({ hours: 2 });
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => extendsRequest(requested, transcript));
  warmer.onAgentSettled();
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(warmer.status.state, "scheduled");
});

test("the context ring counts Codex's cache for the lifetime the warmer refreshes it on", async () => {
  const { resolveCachePolicy } = await import("../statusline/statusline.mjs");
  const codex = resolveCachePolicy({ provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6-astra" });
  assert.equal(codex.kind, "sliding");
  assert.equal(codex.ttlSeconds * 1000, RUBATO_CACHE_LIFETIME_MS["openai-codex"]);
  assert.equal(resolveCachePolicy({ provider: "anthropic", api: "anthropic-messages" }).ttlSeconds * 1000, RUBATO_CACHE_LIFETIME_MS.anthropic);
  const vertex = resolveCachePolicy({ provider: "google-vertex", api: "google-vertex", id: "gemini-4-argon" });
  assert.equal(vertex.kind, "sliding");
  assert.equal(vertex.ttlSeconds * 1000, RUBATO_CACHE_LIFETIME_MS["google-vertex"]);
});

test("a Vertex Gemini session is warmed every 10 minutes with a one-token replay", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const { warmer, warms, calls } = harness("google-vertex", 0);
  warmer.start({ model: model("google-vertex"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.nextWarmAt, 10 * MIN);
  await advance(10 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(calls[0].maxTokens, 1);
  assert.equal(calls[0].disableContinuation, true);
  await advance(10 * MIN);
  assert.equal(warms.length, 2);
});

test("a Vertex refresh that reads nothing from the cache ends warming; a hit keeps it going", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const missed = harness("google-vertex", 0, { ...usage, input: 300_000, cacheRead: 0 });
  missed.warmer.start({ model: model("google-vertex"), context: {}, options: {} }, () => true);
  missed.warmer.onAgentSettled();
  await advance(10 * MIN);
  assert.equal(missed.warms.length, 1, "the miss is recorded");
  assert.equal(missed.warmer.status.state, "inactive");
  assert.match(missed.warmer.status.reason, /refresh missed the cache/);
  await advance(10 * MIN);
  assert.equal(missed.warms.length, 1, "and nothing is sent after it");

  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const hit = harness("google-vertex", 0);
  hit.warmer.start({ model: model("google-vertex"), context: {}, options: {} }, () => true);
  hit.warmer.onAgentSettled();
  await advance(10 * MIN);
  assert.equal(hit.warmer.status.state, "scheduled");
});

test("a Claude refresh that reads nothing keeps warming: only Vertex stops on a miss", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const { warmer, warms } = harness("anthropic", 0, { ...usage, input: 300_000, cacheRead: 0 });
  warmer.setSessionWarming({ hours: 2 });
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  await advance(40 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(warmer.status.state, "scheduled");
});

test("the companion warms without an end until the person turns its warming off", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms, branch } = harness("anthropic", 0);
  branch.unshift({ type: "custom", customType: COMPANION_ENTRY, data: {} });
  assert.equal(warmer.deadline(), Number.POSITIVE_INFINITY);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  // A day of silence: every 40 minutes, past the two-hour window and the 24-hour cap alike.
  for (let step = 0; step < 36; step += 1) await advance(40 * MIN);
  assert.equal(warms.length, 36);
  assert.equal(warmer.status.state, "scheduled");
  warmer.setSessionWarming({ enabled: false });
  await advance(40 * MIN);
  assert.equal(warms.length, 36);
});

// A lead a companion started has session messages and no user message. It used to get two hours
// after every turn, and most such leads were never opened again.
test("a conversation no person has written in is not warmed until an end is set", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", undefined);
  assert.equal(warmer.deadline(), undefined);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "inactive");
  assert.match(warmer.status.reason, /no person's input/);
  for (let step = 0; step < 3; step += 1) await advance(40 * MIN);
  assert.equal(warms.length, 0);
});

test("a companion that means to come back sets an end, and its lead warms from the held request", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { warmer, warms } = harness("anthropic", undefined);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  await advance(20 * MIN);
  warmer.setSessionWarming({ hours: 1 });
  assert.equal(warmer.deadline(), 80 * MIN);
  assert.equal(warmer.status.state, "scheduled");
  // The first refresh counts from the turn that touched the cache, not from the switch.
  assert.equal(warmer.status.nextWarmAt, 40 * MIN);
  await advance(20 * MIN);
  assert.equal(warms.length, 1);
});

test("turning on a conversation no person has written in warms two hours from now", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 50 * MIN });
  t.after(() => mock.timers.reset());
  const { warmer, branch } = harness("anthropic", undefined);
  warmer.start({ model: model("anthropic"), context: {}, options: {} }, () => true);
  warmer.onAgentSettled();
  assert.equal(warmer.status.state, "inactive");
  warmer.setSessionWarming({ enabled: true });
  assert.deepEqual(branch.at(-1).data, { enabled: true, until: 170 * MIN, setAt: 50 * MIN });
  assert.equal(warmer.status.state, "scheduled");
  assert.equal(warmer.status.until, 170 * MIN);
});

test("turning the switch on again after the window ended starts two hours from now, even if it was never off", (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 3 * 60 * MIN });
  t.after(() => mock.timers.reset());
  const { warmer } = harness("anthropic", 0);
  warmer.setSessionWarming({ enabled: true });
  assert.equal(warmer.deadline(), 5 * 60 * MIN);
});

test("the same branch projects once; an append, a branch move or a rollback projects again", () => {
  const manager = SessionManager.inMemory(scratch);
  const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
  const first = manager.appendMessage(user("one"));
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "two" }], usage, stopReason: "stop", timestamp: Date.now() });
  let walks = 0;
  const getEntries = manager.getEntries.bind(manager);
  manager.getEntries = () => { walks += 1; return getEntries(); };

  const a = manager.buildSessionProjection();
  const b = manager.buildSessionProjection();
  assert.equal(walks, 1, "a second projection of the same branch walks nothing");
  assert.notEqual(a.messages, b.messages, "each caller gets its own list");
  assert.deepEqual(b.messages, a.messages);
  assert.equal(b.messages[0], a.messages[0], "the messages are the same stable objects");
  b.messages.push("caller's own");
  assert.equal(manager.buildSessionProjection().messages.length, 2);

  manager.appendMessage(user("three"));
  assert.deepEqual(manager.buildSessionProjection().messages.map((message) => message.content[0].text), ["one", "two", "three"]);
  assert.equal(walks, 2);
  manager.branch(first);
  assert.deepEqual(manager.buildSessionProjection().messages.map((message) => message.content[0].text), ["one"]);
  assert.equal(walks, 3);
  // A failed write pops its entry back off (session-catalog): the list is as it was before it.
  manager.fileEntries.push({ type: "message", id: "torn0001", parentId: first, timestamp: new Date().toISOString(), message: user("torn") });
  manager.fileEntries.pop();
  assert.deepEqual(manager.buildSessionProjection().messages.map((message) => message.content[0].text), ["one"]);
});

test("a closing runtime saves the request it warms, and the next runtime of the session keeps warming it", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.after(() => mock.timers.reset());
  const { existsSync, readFileSync } = await import("node:fs");
  const { warmer, warms, calls, branch } = harness("anthropic", 0);
  const file = join(scratch, `resume-${Math.random().toString(36).slice(2)}.jsonl`);
  const saved = file.replace(/\.jsonl$/, "-artifacts/cache-warm.json");
  warmer.sessionManager.getSessionFile = () => file;
  const request = { model: model("anthropic"), context: { messages: [{ role: "user", content: "hi" }] },
    options: { maxTokens: 64_000, reasoning: "high", sessionId: "s", apiKey: "secret", signal: new AbortController().signal, transformHeaders: async (h) => h } };
  const next = () => new CacheWarmer(warmer.models, warmer.sessionManager, () => "idle");
  const hooks = (current = model("anthropic")) => ({ getModel: (provider) => model(provider), currentModel: () => current,
    rebuildOptions: (_model, options) => ({ ...options, rebuilt: true }) });
  const close = (closing) => { closing.cancel(); return existsSync(saved); };

  warmer.start(request, () => true);
  warmer.onAgentSettled();
  await advance(10 * MIN);
  assert.equal(close(warmer), true, "saved on close");
  assert.doesNotMatch(readFileSync(saved, "utf8"), /secret/, "no credential is written");

  const resumed = next();
  assert.equal(resumed.resumeSaved(hooks()), true);
  assert.equal(existsSync(saved), false, "taken up once");
  assert.equal(resumed.status.nextWarmAt, 40 * MIN, "the refresh still counts from the last real touch");
  await advance(30 * MIN);
  assert.equal(warms.length, 1);
  assert.equal(calls.at(-1).rebuilt, true);
  assert.equal(calls.at(-1).maxTokens, 64_000);
  assert.equal(calls.at(-1).apiKey, undefined, "the next runtime resolves its own credentials");

  // Not taken up: a message after it, another model, or a cache already expired.
  const again = () => { const w = next(); w.start(request, () => true); w.onAgentSettled(); assert.equal(close(w), true); };
  again();
  branch.push({ type: "message", id: "later", message: { role: "user", timestamp: Date.now() } });
  assert.equal(next().resumeSaved(hooks()), false, "a message since");
  again();
  assert.equal(next().resumeSaved(hooks(model("openai-codex"))), false, "another model");
  again();
  await advance(61 * MIN);
  assert.equal(next().resumeSaved(hooks()), false, "the cache entry already expired");
  assert.equal(next().resumeSaved(hooks()), false, "nothing saved");
});

test("SDK restart restores one Rubato timer with the original cap and fresh extension hooks", async (t) => {
  const core = (name) => import(pathToFileURL(join(runtime.codingAgentDir, "dist/core", name + ".js")));
  const { createAgentSession } = await core("sdk");
  const { DefaultResourceLoader } = await core("resource-loader");
  const { SettingsManager } = await core("settings-manager");
  const cwd = mkdtempSync(join(scratch, "sdk-"));
  const settingsManager = SettingsManager.inMemory({ notices: { cacheWarming: false } });
  const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
  const selected = { ...model("anthropic"), name: "fixture", contextWindow: 1_000_000, maxTokens: 64_000, input: ["text"] };
  const now = Date.now();
  sessionManager.appendMessage({ role: "user", content: "hi", timestamp: now });
  sessionManager.appendMessage({ role: "assistant", provider: selected.provider, model: selected.id,
    api: selected.api, content: [], usage, stopReason: "stop", timestamp: now });
  const { warmer, calls } = harness(selected.provider, now);
  const open = async (generation) => {
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
      noThemes: true, noContextFiles: true, extensionFactories: [{ name: "fixture", factory(pi) {
        pi.on("before_provider_request", () => ({ generation }));
      } }],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({ cwd, agentDir: cwd, settingsManager, sessionManager,
      model: selected, resourceLoader, noTools: "all" });
    session._cacheWarmer.models.getModel = () => selected;
    session._cacheWarmer.models.streamSimple = warmer.models.streamSimple;
    await session.bindExtensions({ mode: "rpc" });
    return session;
  };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  t.after(() => mock.timers.reset());
  const first = await open(1);
  await first.agent.streamFunction(selected, { messages: [] }, {
    maxTokens: 12_345, sessionId: sessionManager.getSessionId(), signal: new AbortController().signal,
  });
  first.dispose();
  const resumed = await open(2);
  t.after(() => resumed.dispose());
  assert.equal(resumed.cacheWarmingStatus.nextWarmAt, now + 40 * MIN);
  await advance(40 * MIN);
  assert.equal(calls.length, 2, "one original request, one refresh across both runtimes");
  assert.equal(calls[1].maxTokens, 12_345);
  assert.equal(calls[1].disableContinuation, true);
  assert.deepEqual(await calls[1].onPayload({}), { generation: 2 });
  assert.equal(sessionManager.getBranch().filter((e) => e.type === "usage" && e.kind === "cache_warm").length, 1);
});

test("modelSupportsWarming is true only for providers with a warming schedule or promptCache TTL", () => {
  assert.equal(modelSupportsWarming({ provider: "anthropic", id: "claude-opus-5-5" }), true);
  assert.equal(modelSupportsWarming({ provider: "openai-codex", id: "gpt-6-astra" }), true);
  assert.equal(modelSupportsWarming({ provider: "google-vertex", id: "gemini-4-argon" }), true);
  assert.equal(modelSupportsWarming({ provider: "agy", id: "gemini-4-neon", api: "rubato-ordinary-acp" }), false);
  assert.equal(modelSupportsWarming({ provider: "rubato-companion-acp-segno", id: "gemini-4-neon", api: "rubato-companion-acp" }), false);
  assert.equal(modelSupportsWarming({ provider: "xai", id: "grok-4.7" }), false);
  assert.equal(modelSupportsWarming(undefined), false);
});

test("AgentSession bridges live cacheWarmingStatus on sessionManager and emits rubato.cache-warming.changed on refresh and setting changes", async (t) => {
  const core = (name) => import(pathToFileURL(join(runtime.codingAgentDir, "dist/core", name + ".js")));
  const { createAgentSession } = await core("sdk");
  const { DefaultResourceLoader } = await core("resource-loader");
  const { SettingsManager } = await core("settings-manager");
  const cwd = mkdtempSync(join(scratch, "sdk-events-"));
  const settingsManager = SettingsManager.inMemory({ notices: { cacheWarming: false } });
  const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
  const selected = { ...model("anthropic"), name: "fixture", contextWindow: 1_000_000, maxTokens: 64_000, input: ["text"] };
  const now = Date.now();
  sessionManager.appendMessage({ role: "user", content: "hi", timestamp: now });
  sessionManager.appendMessage({
    role: "assistant",
    provider: selected.provider,
    model: selected.id,
    api: selected.api,
    content: [],
    usage,
    stopReason: "stop",
    timestamp: now,
  });
  const { warmer } = harness(selected.provider, now);
  const received = [];
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      {
        name: "warmer-listener",
        factory(pi) {
          pi.events.on("rubato.cache-warming.changed", (payload) => received.push(payload));
        },
      },
    ],
  });
  await resourceLoader.reload();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  t.after(() => mock.timers.reset());

  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    settingsManager,
    sessionManager,
    model: selected,
    resourceLoader,
    noTools: "all",
  });
  session._cacheWarmer.models.getModel = () => selected;
  session._cacheWarmer.models.streamSimple = warmer.models.streamSimple;
  await session.bindExtensions({ mode: "rpc" });

  const statusSymbol = Symbol.for("rubato.cache-warming.status");
  assert.equal(typeof sessionManager[statusSymbol], "function");
  await session.agent.streamFunction(selected, { messages: [] }, {
    maxTokens: 12_345,
    sessionId: sessionManager.getSessionId(),
    signal: new AbortController().signal,
  });
  session._cacheWarmer.onAgentSettled();
  assert.equal(sessionManager[statusSymbol]().state, "scheduled");
  assert.ok(received.some((e) => e.reason === "scheduled" && e.status?.state === "scheduled"));

  // Extending warming emits a change with the new window.
  received.length = 0;
  session._cacheWarmer.setSessionWarming({ hours: 3 });
  assert.ok(received.some((e) => e.status?.state === "scheduled" && e.status.until === now + 3 * 60 * MIN));

  // Refresh emits warmed + scheduled.
  received.length = 0;
  await advance(40 * MIN);
  assert.ok(received.some((e) => e.reason === "warmed" && e.entry?.kind === "cache_warm"));
  assert.ok(received.some((e) => e.reason === "scheduled" && e.status?.state === "scheduled"));

  // Turning warming off emits stopped with inactive status.
  received.length = 0;
  session._cacheWarmer.setSessionWarming({ enabled: false });
  assert.equal(sessionManager[statusSymbol]().state, "inactive");
  assert.ok(received.some((e) => e.status?.state === "inactive"));

  session.dispose();
  assert.equal(sessionManager[statusSymbol], undefined, "dispose cleans up status getter on sessionManager");
});
