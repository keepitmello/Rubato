import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildRubatoComponents } from "../../build-rubato.mjs";
import { loadPiFeatures } from "../../feature-catalog.mjs";
import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { CANDIDATE_FEATURE_NAMES } from "../rubato-components/candidate-main.mjs";
import { GOAL_PENDING_REQUEST, GOAL_RESUME_REQUEST, GOAL_START_REQUEST } from "../user-commands-agent/goal/extension.mjs";
import { goalStoreRef, readGoal, updateGoal } from "../user-commands-agent/goal/store.mjs";

// The staged candidate, assembled by bootstrap.mjs exactly as the engine assembles it, with a fake
// sessionLink in place of the engine's. Everything lives in a temp directory with a temp HOME.

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-session-link-"));
const saved = Object.fromEntries(["HOME", "PI_OFFLINE", "PI_CODING_AGENT_DIR"].map((key) => [key, process.env[key]]));
const agentDir = join(scratch, "home", "agent");
process.env.HOME = join(scratch, "home");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agentDir;
mkdirSync(agentDir, { recursive: true });
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { "session-link-test": {
  baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused", models: [{ id: "fake-model", input: ["text"] }],
} } }));

const build = await buildRubatoComponents({ outputRoot: join(scratch, "build") });
const features = await loadPiFeatures(CANDIDATE_FEATURE_NAMES.filter((name) => name !== "runtime-factories"));
const staged = await stagePiRuntime({ sourceRoot, outputRoot: join(scratch, "engine"), features: [...features, build.feature] });
const packageRoot = join(staged.root, "node_modules/@earendil-works/pi-coding-agent");
const piAiDir = resolvePiRuntime({ root: staged.root }).packages["@earendil-works/pi-ai"].dir;
const sdk = await import(pathToFileURL(join(packageRoot, "dist/index.js")));
const { AssistantMessageEventStream } = await import(pathToFileURL(join(piAiDir, "dist/utils/event-stream.js")));
const { kCursorExecResolved } = await import(pathToFileURL(join(piAiDir, "dist/utils/block-symbols.js")));
const { createRubatoExtensionFactories } = await import(pathToFileURL(join(staged.root, "rubato-features/rubato-components/bootstrap.mjs")));

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

const SESSION_TOOLS = ["session_list", "session_read", "session_search", "session_wait", "session_send", "session_create", "session_fork", "session_cache_warming"];
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function openSession(name, sessionLink, env = {}) {
  const cwd = join(scratch, name);
  mkdirSync(cwd, { recursive: true });
  const settingsManager = sdk.SettingsManager.inMemory();
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"),
    allowModelNetwork: false, refreshOnCreate: false });
  const assembled = createRubatoExtensionFactories({ cwd, agentDir, settingsManager, modelRuntime, hosted: true, env: { PI_OFFLINE: "1", ...env },
    ...(sessionLink ? { sessionLink } : {}),
    codemodeOptions: { complete: async () => { throw new Error("provider calls are forbidden here"); } },
    providerOptions: { env: { PI_OFFLINE: "1", RUBATO_SPEED_INDEX: "0", RUBATO_NO_KIRO_ENSURE: "1" },
      kiro: { ensureKiro: async () => { throw new Error("Kiro launch is forbidden here"); } } } });
  let api;
  // `holdTurnEnd` parks the next turn_end in an extension loaded after session-link, so a test can
  // act between session-link's turn_end handler and the rest of the turn boundary.
  let turnEndGate;
  const fixture = (pi) => {
    api = pi;
    // A tool whose result ends the run, as a task-output peek at a running task does.
    pi.registerTool({ name: "fixture_stop", label: "Fixture stop", description: "Ends the run after its result.", exposure: "direct",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => ({ content: [{ type: "text", text: "still running" }], details: {}, terminate: true }) });
    pi.on("turn_end", async () => {
      if (!turnEndGate) return;
      const parked = turnEndGate;
      turnEndGate = undefined;
      await new Promise((release) => { parked.release = release; parked.reached(parked); });
    });
  };
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [...assembled.extensionFactories, { name: "fixture-api", factory: fixture }] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const model = modelRuntime.getModel("session-link-test", "fake-model");
  assert.ok(model, "fixture model is registered");
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, modelRuntime,
    sessionManager: sdk.SessionManager.inMemory(cwd), model });
  const errors = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  // Every model request is recorded; `gate` holds one open to deliver into a running turn. A held
  // request ends with `release()` (a normal reply), `callTool(name)` (a reply calling a tool; the
  // unregistered default fails and the run goes on, `fixture_stop` ends the run), `providerTool()` (a
  // reply with a tool result the provider already executed, ending the run) or `abort()` (what a
  // stopped provider stream sends). A request made after a stop is answered as aborted, as a provider does.
  const requests = [];
  let gate;
  session.agent.streamFunction = (activeModel, context, options) => {
    requests.push(context.messages);
    const stream = new AssistantMessageEventStream();
    const message = { role: "assistant", api: activeModel.api, provider: activeModel.provider, model: activeModel.id, usage, timestamp: Date.now(),
      content: [{ type: "text", text: `reply ${requests.length}` }], stopReason: "stop" };
    const finish = () => stream.push({ type: "done", reason: "stop", message });
    const abort = () => stream.push({ type: "error", reason: "aborted", error: { ...message, content: [], stopReason: "aborted", errorMessage: "fixture abort" } });
    const callTool = (name = "fixture_step", args = {}) => stream.push({ type: "done", reason: "toolUse",
      message: { ...message, content: [{ type: "toolCall", id: `call-${requests.length}`, name, arguments: args }], stopReason: "toolUse" } });
    // A reply carrying a tool call the provider already executed (Cursor): its result arrives with the
    // reply and nothing runs locally, so the run can end normally with tool results present.
    const providerTool = async () => {
      const toolCallId = `provider-${requests.length}`, toolName = "fixture_remote";
      const result = { content: [{ type: "text", text: "provider tool finished" }], details: {} };
      await options.onProviderToolExecutionStart({ type: "tool_execution_start", toolCallId, toolName, args: {} });
      await options.onProviderToolExecutionEnd({ type: "tool_execution_end", toolCallId, toolName, result, isError: false });
      await options.onToolResult({ role: "toolResult", toolCallId, toolName, content: result.content, isError: false, timestamp: Date.now() });
      stream.push({ type: "done", reason: "stop", message: { ...message,
        content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: {}, [kCursorExecResolved]: true }, ...message.content] } });
    };
    if (options?.signal?.aborted) setTimeout(abort, 0);
    else if (gate) { const held = gate; gate = undefined; Object.assign(held, { release: finish, abort, callTool, providerTool }); held.started(held); } else setTimeout(finish, 5);
    return stream;
  };
  return { session, api, assembled, errors, requests,
    hold: () => new Promise((started) => { gate = { started }; }),
    holdTurnEnd: () => new Promise((reached) => { turnEndGate = { reached }; }) };
}

async function close(session) {
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "unload" });
  session.dispose();
}

async function settle(session) {
  for (let i = 0; i < 200 && (session.isStreaming || !session.isIdle); i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 20));
}

const delivery = (messageId, text) => ({ v: 1, messageId, kind: "message", from: { sessionId: "01sender", title: "Parser work", cwd: "/w/parser" }, text });
const sessionMessages = (session) => session.sessionManager.getEntries().filter((entry) => entry.type === "custom_message" && entry.customType === "rubato-session-message");
const lastUserText = (messages) => {
  const content = messages.filter((message) => message.role === "user").at(-1)?.content;
  return typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
};

test("bootstrap without the engine's sessionLink registers only self-scoped session_read/session_search and no cross-session tools", async () => {
  const { session, api } = await openSession("no-link");
  try {
    const tools = new Map(api.getAllTools().map((tool) => [tool.name, tool]));
    for (const name of SESSION_TOOLS) {
      if (name === "session_read" || name === "session_search") {
        assert.ok(tools.has(name), `${name} registered as self-only tool`);
        assert.equal(tools.get(name).exposure, "direct", `${name} is direct`);
      } else {
        assert.ok(!tools.has(name), `${name} must not register without sessionLink`);
      }
    }
    const execTools = new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
    const selfRead = execTools.get("session_read");
    const selfSearch = execTools.get("session_search");
    assert.ok(selfRead && selfSearch, "self-only session_read and session_search are executable");
    const u1 = session.sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "unhosted-alpha-needle" }], timestamp: Date.now() });
    session.sessionManager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "reply " + "X".repeat(25_000) + "TAIL_END" }],
      api: "openai-completions", provider: "session-link-test", model: "fake-model",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: Date.now(),
    });
    const ownRead = await selfRead.execute("c1", { sessionId: "current" });
    assert.match(ownRead.content[0].text, /unhosted-alpha-needle/);
    const ownSearch = await selfSearch.execute("c2", { query: "unhosted-alpha-needle", sessionId: "current" });
    assert.match(ownSearch.content[0].text, new RegExp(u1));
    const longEntryId = ownRead.details.messages.at(-1).entryId;
    const paged1 = await selfRead.execute("c3", { sessionId: "current", entryId: longEntryId, maxCharsPerMessage: 5000 });
    assert.equal(paged1.details.nextOffsetChars, 5000);
    const paged2 = await selfRead.execute("c4", { sessionId: "current", entryId: longEntryId, offsetChars: 24_900, maxCharsPerMessage: 5000 });
    assert.match(paged2.content[0].text, /TAIL_END/);
    await assert.rejects(
      () => selfRead.execute("c5", { sessionId: "other-session-id" }),
      /only read its own history/,
    );
    await assert.rejects(
      () => selfSearch.execute("c6", { query: "hello", sessionId: "other-session-id" }),
      /only search its own history/,
    );
  } finally {
    await close(session);
  }
});

test("the companion gets no watch tool: no session_wait and no monitor, registered nowhere, so tool_search cannot reach them", async () => {
  const sessionLink = { async list() { return { sessions: [], truncated: false }; } };
  const companion = await openSession("companion", sessionLink, { RUBATO_PI_ROLE: "companion" });
  const lead = await openSession("lead", sessionLink);
  try {
    assert.deepEqual(companion.errors, []);
    const names = companion.api.getAllTools().map(({ name }) => name);
    for (const name of ["monitor", "session_wait"]) {
      assert.ok(!names.includes(name), `${name} is not registered for the companion`);
      assert.ok(!companion.session.getActiveToolNames().includes(name), `${name} is not active`);
      assert.ok(!companion.assembled.toolSearch.search(name === "monitor" ? "watch a file or command output and wake on change" : "wait for another conversation", 20)
        .some((match) => match.name === name), `tool_search does not find ${name}`);
    }
    for (const name of ["bash", "bash_output", "kill_bash", "session_create", "session_send"]) assert.ok(names.includes(name), name);
    const leadNames = lead.api.getAllTools().map(({ name }) => name);
    assert.ok(leadNames.includes("monitor") && leadNames.includes("session_wait"), "every other conversation keeps them");
  } finally {
    await close(companion.session);
    await close(lead.session);
  }
});

test("in the staged candidate the tools are catalogued for tool_search, and a delivery wakes an idle session with the envelope", async () => {
  const calls = [];
  const sessionLink = { async list(args) { calls.push(args); return { sessions: [], truncated: false }; } };
  const { session, api, assembled, errors, requests } = await openSession("with-link", sessionLink);
  try {
    assert.deepEqual(errors, []);
    const tools = new Map(api.getAllTools().map((tool) => [tool.name, tool]));
    const directSessionTools = new Set(["session_list", "session_search", "session_read"]);
    for (const name of SESSION_TOOLS) {
      assert.ok(tools.has(name), name);
      assert.equal(
        tools.get(name).exposure,
        directSessionTools.has(name) ? "direct" : "search",
        `${name} matches the direct-vs-search session tool split`,
      );
    }
    const active = session.getActiveToolNames();
    for (const name of SESSION_TOOLS) {
      assert.equal(active.includes(name), directSessionTools.has(name), `${name} initial active state`);
    }
    const found = assembled.toolSearch.search("send a message to another conversation", 10).map((match) => match.name);
    assert.ok(found.includes("session_send"), found.join(", "));

    const deliver = (data) => session.extensionRunner.requestRpc("rubato.session-link.deliver", data);
    assert.deepEqual(await deliver(delivery("m-1", "Run the parser tests.")), { messageId: "m-1", duplicate: false, state: "queued", delivery: "started" });
    await settle(session);
    const [entry] = sessionMessages(session);
    assert.ok(entry, "the message is in the transcript");
    assert.equal(entry.display, true);
    assert.deepEqual(entry.details, delivery("m-1", "Run the parser tests."));
    assert.equal(requests.length, 1, "an idle session ran a turn");
    const seen = lastUserText(requests[0]);
    assert.match(seen, /Parser work/);
    assert.match(seen, /not the user/);
    assert.match(seen, /Run the parser tests\./);

    assert.deepEqual(await deliver(delivery("m-1", "Run the parser tests.")), { messageId: "m-1", duplicate: true, state: "written" });
    await settle(session);
    assert.equal(sessionMessages(session).length, 1);
    assert.equal(requests.length, 1, "a duplicate starts no turn");
  } finally {
    await close(session);
  }
});

const deliverTo = (session) => (data) => session.extensionRunner.requestRpc("rubato.session-link.deliver", data);
const idsIn = (session) => sessionMessages(session).map((entry) => entry.details.messageId);

const mentions = (messages, text) => JSON.stringify(messages).includes(text);

test("a real lead send identifies its tool step and the companion wakes once, not twice, for its answer", async () => {
  const sent = [];
  const lead = await openSession("reporter", { send: async (args) => { sent.push(args); return {}; } });
  const companion = await openSession("chief", {}, { RUBATO_PI_ROLE: "companion" });
  try {
    lead.session.setActiveToolsByName([...lead.session.getActiveToolNames(), "session_send"]);
    const held = lead.hold();
    const run = lead.session.prompt("Report");
    (await held).callTool("session_send", { sessionId: "chief", text: "승인할까?" });
    await run;
    const step = lead.session.sessionManager.getBranch().find((e) => e.message?.stopReason === "toolUse");
    assert.ok(step);
    assert.equal(sent[0].sourceEntryId, step.id);
    const deliver = deliverTo(companion.session);
    const msg = { ...delivery("sent", sent[0].text), sourceEntryId: step.id };
    await deliver(msg);
    await deliver({ ...msg, kind: "notice", messageId: "end", text: "Finished its turn.", repeatOf: { steps: [step.id], text: msg.text } });
    await settle(companion.session);
    assert.equal(companion.requests.length, 1);
    assert.deepEqual(idsIn(companion.session), ["sent"]);
  } finally { await close(companion.session); await close(lead.session); }
});

// A message that arrives while a run goes on is held until the run ends, however the run ends normally;
// then the next run starts with it. What the engine and T3 see: they treat an announced agent_settled
// as the end of the target's work, so the second run must start before the first one's is announced.
const endings = {
  reply: (gate) => gate.release(),
  "tool call the run goes on from": (gate) => gate.callTool(),
  "tool call that ends the run": (gate) => gate.callTool("fixture_stop"),
  "tool result the provider already executed": (gate) => gate.providerTool(),
};
for (const [ending, end] of Object.entries(endings)) {
  test(`a delivery during a run that ends normally (${ending}) is held until the run ends, then the next run reads it`, async () => {
    const { session, requests, hold } = await openSession(`ends-${Object.keys(endings).indexOf(ending)}`, { async list() { return { sessions: [], truncated: false }; } });
    session.setActiveToolsByName([...session.getActiveToolNames(), "fixture_stop"]);
    const deliver = deliverTo(session);
    const streamingAtSettle = [];
    session.subscribe((event) => { if (event.type === "agent_settled") streamingAtSettle.push(session.isStreaming); });
    // pi 0.87 runs work requested during agent_settled after the handlers, inside the same
    // prompt() call, so the first run's requests end where the second run starts.
    let starts = 0;
    let firstRunRequests;
    session.subscribe((event) => { if (event.type === "agent_start" && ++starts === 2) firstRunRequests = requests.length; });
    try {
      const held = hold();
      const run = session.prompt("Work");
      const gate = await held;
      assert.deepEqual(await deliver(delivery("m-end", "Please answer this.")), { messageId: "m-end", duplicate: false, state: "queued", delivery: "queued" });
      await end(gate);
      await run;
      for (let i = 0; i < 200 && (firstRunRequests === undefined || requests.length === firstRunRequests || !session.isIdle); i++) await new Promise((r) => setTimeout(r, 10));
      await settle(session);
      const first = firstRunRequests;
      assert.notEqual(first, undefined, "a second run started");
      assert.equal(session.agent.hasQueuedMessages(), false, "nothing ever went to Pi's steering queue");
      assert.ok(requests.slice(0, first).every((request) => !mentions(request, "Please answer this.")), "no request of the running run carried it");
      assert.equal(requests.length, first + 1, "the next run made one request");
      assert.match(lastUserText(requests.at(-1)), /Please answer this\./, "which reads the message");
      assert.deepEqual(idsIn(session), ["m-end"]);
      assert.deepEqual(streamingAtSettle, [false], "the next run started inside the first one's settle, so only its own settle is announced");
      assert.deepEqual(await deliver(delivery("m-end", "Please answer this.")), { messageId: "m-end", duplicate: true, state: "written" });
      await settle(session);
      assert.deepEqual(idsIn(session), ["m-end"]);
      assert.equal(requests.length, first + 1, "a duplicate starts no run");
    } finally {
      await close(session);
    }
  });
}

test("several deliveries held during one run are read together by one next run, not one run each", async () => {
  const { session, requests, hold } = await openSession("held-together", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  let starts = 0;
  session.subscribe((event) => { if (event.type === "agent_start") starts++; });
  try {
    const held = hold();
    const run = session.prompt("Work");
    const gate = await held;
    for (const [id, text] of [["h-1", "Channel joined, add the bot."], ["h-2", "Account details arrived."], ["h-3", "Yes, it is approved."]])
      assert.equal((await deliver(delivery(id, text))).delivery, "queued");
    gate.release();
    await run;
    for (let i = 0; i < 200 && (starts < 2 || !session.isIdle); i++) await new Promise((r) => setTimeout(r, 10));
    await settle(session);
    assert.equal(starts, 2, "one next run");
    assert.equal(requests.length, 2, "which made one request");
    for (const text of ["Channel joined, add the bot.", "Account details arrived.", "Yes, it is approved."])
      assert.ok(mentions(requests[1], text), `the next run read: ${text}`);
    assert.deepEqual(idsIn(session), ["h-1", "h-2", "h-3"], "each written once, in arrival order");
    assert.equal(session.agent.hasQueuedMessages(), false, "nothing went to Pi's steering queue");
  } finally {
    await close(session);
  }
});

test("a delivery answers as soon as the session took it, and a duplicate is one still queued or already written", async () => {
  const { session, requests, hold } = await openSession("accept", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  try {
    // Idle: the handler answers while the turn it started is still waiting on the model.
    let held = hold();
    assert.deepEqual(await deliver(delivery("m-idle", "Start.")), { messageId: "m-idle", duplicate: false, state: "queued", delivery: "started" });
    let gate = await held;
    assert.equal(session.isStreaming, true, "the turn is still running when the answer arrived");
    assert.deepEqual(await deliver(delivery("m-idle", "Other text, same id.")), { messageId: "m-idle", duplicate: true, state: "written" });

    // Running: queued for the next boundary; the same (trimmed) id is refused while it waits.
    assert.deepEqual(await deliver(delivery("m-run", "Also check the lexer.")), { messageId: "m-run", duplicate: false, state: "queued", delivery: "queued" });
    assert.deepEqual(await deliver(delivery(" m-run ", "Also check the lexer.")), { messageId: "m-run", duplicate: true, state: "queued" });
    assert.deepEqual(idsIn(session), ["m-idle"], "not written while the turn runs");
    held = hold();
    gate.release();
    gate = await held;
    assert.deepEqual(idsIn(session), ["m-idle", "m-run"], "written at the next boundary");
    assert.match(lastUserText(requests.at(-1)), /Also check the lexer\./);
    gate.release();
    await settle(session);
    assert.deepEqual(await deliver(delivery("m-run", "Also check the lexer.")), { messageId: "m-run", duplicate: true, state: "written" });
    await settle(session);
    assert.deepEqual(idsIn(session), ["m-idle", "m-run"]);
    assert.equal(requests.length, 2, "a duplicate starts no turn");
  } finally {
    await close(session);
  }
});

test("a message queued when the user stops the turn and clears the queue is kept: written without a new turn, and a redelivery is a duplicate", async () => {
  const { session, requests, hold } = await openSession("stop", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  try {
    const held = hold();
    const run = session.prompt("Work until interrupted");
    const gate = await held;
    assert.deepEqual(await deliver(delivery("m-cut", "Report before you stop.")), { messageId: "m-cut", duplicate: false, state: "queued", delivery: "queued" });
    assert.deepEqual(idsIn(session), []);
    session.clearQueue();
    const aborting = session.abort();
    gate.abort();
    await Promise.all([run, aborting]);
    await settle(session);
    assert.deepEqual(idsIn(session), ["m-cut"], "the stop did not lose the message");
    assert.equal(requests.length, 1, "the stop is honoured: the message starts no turn");
    assert.deepEqual(await deliver(delivery("m-cut", "Report before you stop.")), { messageId: "m-cut", duplicate: true, state: "written" });
    await settle(session);
    assert.deepEqual(idsIn(session), ["m-cut"]);
  } finally {
    await close(session);
  }
});

test("a user's clear and stop right after a tool-call turn cannot erase the message: it is written once", async () => {
  const { session, requests, hold, holdTurnEnd } = await openSession("tool-clear", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  try {
    const held = hold();
    const run = session.prompt("Work until interrupted");
    const gate = await held;
    assert.deepEqual(await deliver(delivery("m-kept", "Please answer this.")), { messageId: "m-kept", duplicate: false, state: "queued", delivery: "queued" });
    const parked = holdTurnEnd();
    gate.callTool();
    const turnEnd = await parked;
    session.clearQueue();
    const aborting = session.abort();
    turnEnd.release();
    await Promise.all([run, aborting]);
    await settle(session);
    assert.deepEqual(idsIn(session), ["m-kept"], "the clear did not lose the message");
    assert.equal(requests.length, 2, "the stop is honoured: no run after it");
    assert.deepEqual(await deliver(delivery("m-kept", "Please answer this.")), { messageId: "m-kept", duplicate: true, state: "written" });
    await settle(session);
    assert.deepEqual(idsIn(session), ["m-kept"]);
  } finally {
    await close(session);
  }
});

// Another extension's steer queued ahead of the message used to leave it in Pi's queue at a stop.
async function stopBehindAnotherSteer(name, { end, clear }) {
  const opened = await openSession(name, { async list() { return { sessions: [], truncated: false }; } });
  const { session, api, hold } = opened;
  try {
    let held = hold();
    const run = session.prompt("Work until interrupted");
    let gate = await held;
    api.sendMessage({ customType: "fixture-wake", display: false, content: "a background job finished" }, { triggerTurn: true, deliverAs: "steer" });
    assert.deepEqual(await deliverTo(session)(delivery("m-behind", "Please answer this.")), { messageId: "m-behind", duplicate: false, state: "queued", delivery: "queued" });
    held = hold();
    gate[end]();
    gate = await held;
    if (clear) session.clearQueue();
    const aborting = session.abort();
    gate.abort();
    await Promise.all([run, aborting]);
    await settle(session);
  } catch (error) {
    await close(session);
    throw error;
  }
  return opened;
}

for (const end of ["release", "callTool"]) {
  for (const clear of [false, true]) {
    test(`behind another extension's steer (${end === "release" ? "reply" : "tool call"}, stop ${clear ? "after a clear" : "keeping the queue"}), a resend and the next turn leave the id written once`, async () => {
      const { session } = await stopBehindAnotherSteer(`behind-${end}-${clear}`, { end, clear });
      try {
        assert.deepEqual(idsIn(session), ["m-behind"], "written by the stop");
        assert.deepEqual(await deliverTo(session)(delivery("m-behind", "Please answer this.")), { messageId: "m-behind", duplicate: true, state: "written" });
        await settle(session);
        await session.prompt("Carry on");
        await settle(session);
        assert.deepEqual(idsIn(session), ["m-behind"], "one copy");
      } finally {
        await close(session);
      }
    });
  }
}

const steer = (messageId, text) => ({ ...delivery(messageId, text), mode: "steer" });

test("a steer into an idle session starts a turn with it, as a queued message does", async () => {
  const { session, requests } = await openSession("steer-idle", { async list() { return { sessions: [], truncated: false }; } });
  try {
    assert.deepEqual(await deliverTo(session)(steer("s-idle", "Start now.")), { messageId: "s-idle", duplicate: false, state: "queued", delivery: "started" });
    await settle(session);
    assert.equal(requests.length, 1);
    assert.match(lastUserText(requests[0]), /Start now\./);
    assert.deepEqual(idsIn(session), ["s-idle"]);
    assert.deepEqual(sessionMessages(session)[0].details, delivery("s-idle", "Start now."), "the mode is not part of the message");
  } finally {
    await close(session);
  }
});

test("a steer into a run that goes on is read by that run's next request, after the step's tool results, with no second run", async () => {
  const { session, requests, hold } = await openSession("steer-step", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  let starts = 0;
  const settles = [];
  session.subscribe((event) => {
    if (event.type === "agent_start") starts++;
    if (event.type === "agent_settled") settles.push(session.isStreaming);
  });
  try {
    let held = hold();
    const run = session.prompt("Work");
    let gate = await held;
    assert.deepEqual(await deliver(steer("s-step", "Drop the lexer part.")), { messageId: "s-step", duplicate: false, state: "queued", delivery: "steered" });
    assert.deepEqual(await deliver(steer(" s-step ", "Drop the lexer part.")), { messageId: "s-step", duplicate: true, state: "queued" });
    held = hold();
    gate.callTool();
    gate = await held;
    const second = requests.at(-1);
    assert.ok(mentions(second, "Drop the lexer part."), "the run's next request reads it");
    const roles = second.map((message) => message.role);
    assert.deepEqual(roles.slice(-2), ["toolResult", "user"], "right after the step's tool result");
    assert.deepEqual(idsIn(session), ["s-step"], "written at the step boundary, while the run goes on");
    gate.release();
    await run;
    await settle(session);
    assert.equal(requests.length, 2, "no extra request once a reply followed it");
    assert.equal(starts, 1, "one run");
    assert.deepEqual(settles, [false]);
    assert.equal(session.agent.hasQueuedMessages(), false, "nothing in Pi's steering queue");
    assert.deepEqual(await deliver(steer("s-step", "Drop the lexer part.")), { messageId: "s-step", duplicate: true, state: "written" });
    assert.deepEqual(idsIn(session), ["s-step"]);
  } finally {
    await close(session);
  }
});

// However the run would have ended right after the steer, the message gets one request before the
// run settles, and the settle is announced once.
for (const [ending, end] of Object.entries(endings)) {
  if (ending === "tool call the run goes on from") continue;
  test(`a steer into a run that ends right after it (${ending}) continues that run once to read it`, async () => {
    const { session, requests, hold } = await openSession(`steer-end-${Object.keys(endings).indexOf(ending)}`, { async list() { return { sessions: [], truncated: false }; } });
    session.setActiveToolsByName([...session.getActiveToolNames(), "fixture_stop"]);
    const settles = [];
    session.subscribe((event) => { if (event.type === "agent_settled") settles.push(session.isStreaming); });
    try {
      const held = hold();
      const run = session.prompt("Work");
      const gate = await held;
      assert.deepEqual(await deliverTo(session)(steer("s-end", "Stop after the parser.")), { messageId: "s-end", duplicate: false, state: "queued", delivery: "steered" });
      await end(gate);
      await run;
      await settle(session);
      assert.ok(!mentions(requests[0], "Stop after the parser."));
      assert.equal(requests.length, 2, "one more request");
      assert.match(lastUserText(requests[1]), /Stop after the parser\./, "which reads the message");
      assert.deepEqual(idsIn(session), ["s-end"]);
      assert.deepEqual(settles, [false], "one settle: the continuation is the same run");
      assert.equal(session.agent.hasQueuedMessages(), false);
    } finally {
      await close(session);
    }
  });
}

test("a steer survives the user's clear and stop: written once without a turn, and a redelivery is a duplicate", async () => {
  const { session, requests, hold, holdTurnEnd } = await openSession("steer-stop", { async list() { return { sessions: [], truncated: false }; } });
  const deliver = deliverTo(session);
  try {
    const held = hold();
    const run = session.prompt("Work until interrupted");
    const gate = await held;
    assert.deepEqual(await deliver(steer("s-cut", "Stop that.")), { messageId: "s-cut", duplicate: false, state: "queued", delivery: "steered" });
    const parked = holdTurnEnd();
    gate.callTool();
    const turnEnd = await parked;
    session.clearQueue();
    const aborting = session.abort();
    turnEnd.release();
    await Promise.all([run, aborting]);
    await settle(session);
    assert.deepEqual(idsIn(session), ["s-cut"], "the clear did not lose it");
    assert.equal(requests.length, 2, "the stop is honoured: the request it cut is the last, and no continuation follows");
    assert.deepEqual(await deliver(steer("s-cut", "Stop that.")), { messageId: "s-cut", duplicate: true, state: "written" });
    await settle(session);
    await session.prompt("Carry on");
    await settle(session);
    assert.deepEqual(idsIn(session), ["s-cut"], "one copy");
  } finally {
    await close(session);
  }
});

test("a steer refused for a kind that cannot steer or an unknown mode writes nothing", async () => {
  const { session, requests } = await openSession("steer-refused", { async list() { return { sessions: [], truncated: false }; } });
  try {
    await assert.rejects(deliverTo(session)({ ...delivery("s-bad", "x"), mode: "now" }), /delivery mode/);
    await assert.rejects(deliverTo(session)({ ...delivery("s-create", "x"), kind: "create", mode: "steer" }), /cannot steer/);
    await settle(session);
    assert.deepEqual(idsIn(session), []);
    assert.equal(requests.length, 0);
  } finally {
    await close(session);
  }
});

test("the engine's goal requests start a goal from a first message, resume a paused or blocked one, and say whether the goal will continue by itself", async () => {
  const { session, api, errors, requests } = await openSession("goal-rpc", { async list() { return { sessions: [], truncated: false }; } });
  try {
    assert.deepEqual(errors, []);
    const request = (name, data) => session.extensionRunner.requestRpc(name, data);
    const ref = () => goalStoreRef(session.sessionManager, agentDir);
    assert.deepEqual(await request(GOAL_PENDING_REQUEST), { pending: false }, "no goal: nothing is coming");
    assert.ok(!session.getActiveToolNames().includes("update_goal"));
    assert.equal((await request(GOAL_START_REQUEST, { objective: "ship the importer end to end" })).started, true);
    const goal = await readGoal(ref());
    assert.deepEqual([goal.objective, goal.status], ["ship the importer end to end", "active"]);
    assert.ok(session.getActiveToolNames().includes("update_goal"), "a lead with a goal has the tool that ends it in its request");
    assert.ok(api.getAllTools().some((tool) => tool.name === "update_goal"));
    assert.equal(requests.length, 0, "starting the goal runs nothing: the first message does");
    assert.deepEqual(await request(GOAL_PENDING_REQUEST), { pending: true });
    await assert.rejects(request(GOAL_START_REQUEST, { objective: "another" }), /already has a goal/);

    await updateGoal(ref(), { status: "blocked", reason: "registry down" }, "user");
    assert.deepEqual(await request(GOAL_PENDING_REQUEST), { pending: false });
    assert.deepEqual(await request(GOAL_RESUME_REQUEST), { resumed: true });
    assert.equal((await readGoal(ref())).status, "active");
    assert.deepEqual(await request(GOAL_RESUME_REQUEST), { resumed: false }, "an active goal is left as it is");
    await updateGoal(ref(), { status: "complete" }, "user");
    assert.deepEqual(await request(GOAL_RESUME_REQUEST), { resumed: false }, "a finished goal stays finished");
    assert.deepEqual(await request(GOAL_PENDING_REQUEST), { pending: false });
  } finally { await close(session); }
});

test("a lead started with a goal reads in its first message that the work is a goal; a plain lead's first message says nothing of one", async () => {
  const { session, requests, errors } = await openSession("goal-first", { async list() { return { sessions: [], truncated: false }; } });
  try {
    assert.deepEqual(errors, []);
    const from = { sessionId: "01segno", title: "Segno", cwd: "/w", companion: true };
    const deliver = (data) => session.extensionRunner.requestRpc("rubato.session-link.deliver", data);
    await deliver({ v: 1, messageId: "g-1", kind: "create", from, text: "Ship it.", goal: true });
    await settle(session);
    const seen = lastUserText(requests[0]);
    assert.match(seen, /This work is a goal\./);
    assert.match(seen, /update_goal/);
    // Waiting for Segno's approval blocks the goal at once; Segno's answer resumes it (intent segno-lead-depth).
    assert.match(seen, /or at once when you sent Segno a question you need answered before going on, such as approval of your intent and team \(its answer resumes the goal\)/);
    assert.equal(sessionMessages(session)[0].details.goal, true);
    await deliver({ v: 1, messageId: "g-2", kind: "create", from: { ...from, companion: undefined }, text: "Ship it.", goal: true });
    await settle(session);
    assert.equal(sessionMessages(session)[1].details.goal, undefined, "only a companion's create carries a goal");
  } finally { await close(session); }
});

test("session-link tells the goal how many messages it holds for the next turn, and not the ones whose turn already ran", async () => {
  const { session, api, hold, errors } = await openSession("held-query", { async list() { return { sessions: [], truncated: false }; } });
  try {
    assert.deepEqual(errors, []);
    const held = () => { const query = { count: 0 }; api.events.emit("rubato.session-link.query-held", query); return query.count; };
    assert.equal(held(), 0);
    const started = hold();
    const run = session.prompt("Work");
    const gate = await started;
    await deliverTo(session)(delivery("held-1", "Also check signup."));
    assert.equal(held(), 1, "a message held while a run goes on is counted");
    gate.release();
    await run;
    await settle(session);
    assert.equal(sessionMessages(session).length, 1);
    assert.equal(held(), 0, "once its turn ran it is no longer held");
  } finally { await close(session); }
});
