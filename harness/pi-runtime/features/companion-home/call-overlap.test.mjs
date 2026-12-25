// A live call driven through a real Pi session with a faux model and the real call bridge over HTTP.
// The person's lines steer into the companion's work the way chat messages do, and the companion
// can speak, work and speak again while the call is open.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";

import { loadPiFeatures } from "../../feature-catalog.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { CALL_PASS_TOOL, CALL_SAY_TOOL, CALL_USER_TOOL, createCompanionCall, createCompanionCallFactories, samePath } from "./call.mjs";
import { companionEnv } from "./registry.mjs";
import { COMPANION_AGY_PROVIDER, COMPANION_ALWAYS_LOAD } from "../../../pi-server/src/companion-agy.mjs";
import { installAgyLiveUserSteer } from "../../../pi-server/src/hosted-runtime.mjs";
import { createSessionMcpTools, handleSessionMcpRequest, listSessionMcpTools } from "../provider-execution/session-mcp.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "rubato-call-overlap-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const { runtime: { codingAgentDir: packageDir } } = await stagePiRuntime({
  sourceRoot: resolve(featureDir, "../.."), outputRoot: join(scratch, "engine"),
  features: await loadPiFeatures(["request-run", "terminal", "session-prompt"]),
});
const wait = (ms = 10) => new Promise((done) => setTimeout(done, ms));
const eventsOf = async (response) => (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function liveCall(t, name, { registry = false } = {}) {
  const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } =
    await import(pathToFileURL(join(packageDir, "dist/index.js")).href);
  const { AssistantMessageEventStream } = await import(
    pathToFileURL(join(packageDir, "../../@earendil-works/pi-ai/dist/utils/event-stream.js")).href
  ).catch(() => import(pathToFileURL(join(packageDir, "node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js")).href));
  const root = join(scratch, name), cwd = join(root, "cwd"), agentDir = join(root, "agent"), home = join(root, "home");
  for (const dir of [cwd, agentDir, home]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { "call-test": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused", models: [{ id: "fake" }] } },
  }));

  // A slow lookup the companion runs while it is on the call, like reading a chat room.
  const looks = [];
  const lookTool = (pi) => pi.registerTool({ name: "look", label: "look", description: "Look something up.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    async execute(_id, _args, signal) {
      const look = { finished: false, aborted: false };
      looks.push(look);
      await new Promise((done) => { look.release = done; signal?.addEventListener("abort", () => { look.aborted = true; done(); }, { once: true }); });
      look.finished = !look.aborted;
      return { content: [{ type: "text", text: look.aborted ? "aborted" : "팀 메시지 40줄" }] };
    } });
  let bridge;
  const file = join(root, "companions.json");
  const configure = call => writeFileSync(file, JSON.stringify({ companions: [
    { id: "other", title: "Other", memoryAgent: "other", home, call },
  ] }));
  const callBridge = (pi) => {
    if (registry) {
      configure({ enabled: false });
      const env = companionEnv("other", { HOME: root, RUBATO_COMPANIONS_FILE: file });
      assert.equal(createCompanionCallFactories({ env }).length, 1);
      bridge = createCompanionCall(pi, { env, registry: file });
      return;
    }
    bridge = createCompanionCall(pi, { env: { HOME: home, RUBATO_COMPANION_HOME: home },
      config: { enabled: true, host: "127.0.0.1", port: 0, turnTimeoutMs: 10_000, recordTranscripts: false } });
  };
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager,
    extensionFactories: [{ name: "companion-call", factory: callBridge }, { name: "look", factory: lookTool }],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  const { session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader,
    sessionManager: SessionManager.inMemory(cwd) });
  await session.bindExtensions({});
  t.after(async () => { for (const look of looks) look.release?.(); await bridge.close(); session.dispose?.(); });
  await wait(50);
  const base = registry ? null : `http://127.0.0.1:${bridge.address().port}`;

  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const assistant = (content, stopReason) => ({ role: "assistant", content, api: "openai-completions",
    provider: "call-test", model: "fake", usage, stopReason, timestamp: Date.now() });
  /** One model step: tool calls given as [name, id, args]; a say is [CALL_SAY_TOOL, id, text]. */
  const step = (...calls) => {
    const content = calls.map(([toolName, id, value]) => ({ type: "toolCall", id, name: toolName,
      arguments: toolName === CALL_SAY_TOOL ? { text: value } : (value ?? {}) }));
    const message = assistant(content, "toolUse");
    const stream = new AssistantMessageEventStream();
    stream.push({ type: "start", partial: { ...message, content: [] } });
    content.forEach((toolCall, contentIndex) => {
      stream.push({ type: "toolcall_start", contentIndex, partial: message });
      stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
    });
    stream.push({ type: "done", reason: "toolUse", message });
    return stream;
  };
  const requests = [];
  let script = [];
  session.agent.streamFunction = (model, context, options) => {
    requests.push(JSON.parse(JSON.stringify(context.messages)));
    const next = script[requests.length - 1];
    if (next) return next(model, context, options);
    const done = assistant([{ type: "text", text: "unscripted request" }], "stop");
    const stream = new AssistantMessageEventStream();
    stream.push({ type: "start", partial: { ...done, content: [] } });
    stream.push({ type: "done", reason: "stop", message: done });
    return stream;
  };
  const turn = (text, turnId, signal) => fetch(`${base}/call/turn`, { method: "POST", signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify({ text, turnId }) });
  const watch = async (callId) => {
    const response = await fetch(`${base}/call/health?watch=1&callId=${callId}`);
    const items = [];
    (async () => {
      const decoder = new TextDecoder();
      let buffered = "";
      try {
        for await (const chunk of response.body) {
          buffered += decoder.decode(chunk, { stream: true });
          let newline;
          while ((newline = buffered.indexOf("\n")) >= 0) {
            const line = buffered.slice(0, newline).trim();
            buffered = buffered.slice(newline + 1);
            if (line) items.push(JSON.parse(line));
          }
        }
      } catch {}
    })();
    return { items, close: () => response.body.cancel().catch(() => {}) };
  };
  function hold() {
    const stream = new AssistantMessageEventStream();
    const done = assistant([{ type: "text", text: "done" }], "stop");
    stream.push({ type: "start", partial: { ...done, content: [] } });
    return { stream, settle: () => stream.push({ type: "done", reason: "stop", message: done }) };
  }
  return { session, bridge, configure, looks, requests, step, turn, watch, hold, base, setScript: (steps) => { script = steps; } };
}

async function until(check) {
  for (let end = Date.now() + 3000; !check();) {
    if (Date.now() > end) assert.fail(`Timed out waiting for ${check}`);
    await wait();
  }
}

async function acpCall(t, name) {
  const call = await liveCall(t, name);
  const { session } = call;
  session.agent.state.model = { ...session.model, api: COMPANION_AGY_PROVIDER };
  const mcp = createSessionMcpTools({
    listTools: () => listSessionMcpTools(session), deferredInvoker: true, alwaysLoad: COMPANION_ALWAYS_LOAD,
    executeTool: (name, args) => session.agent.state.tools.find(tool => tool.name === name).execute(randomUUID(), args),
  });
  const list = async () => (await handleSessionMcpRequest({ method: "tools/list" }, mcp)).result.tools;
  const post = route => fetch(`${call.base}/call/${route}`, { method: "POST", body: "{}" });
  return { ...call, mcp, list, post };
}

test("ACP keeps a fixed call prefix and admits opportunities and speech without steering a closing prompt", async t => {
  const { hold, list, mcp, session, turn, watch, post, setScript, requests, base } = await acpCall(t, "acp-close");
  const levels = [];
  session.agent.state.thinkingLevel = "high";
  session.setThinkingLevel = level => levels.push(level);
  const before = await list();
  for (const name of [CALL_SAY_TOOL, CALL_PASS_TOOL])
    assert.equal(before.find(tool => tool.name === name)?._meta["antigravity/alwaysLoad"], true);
  assert.ok(!before.some(tool => tool.name === CALL_USER_TOOL));
  assert.ok(listSessionMcpTools(session).some(tool => tool.name === CALL_USER_TOOL));
  const runs = [hold(), hold(), hold()];
  setScript(runs.map(run => () => run.stream));
  const open = await watch("acp");
  const first = await turn("안녕", "first");
  await until(() => requests.length === 1);
  assert.deepEqual(await list(), before);
  const result = await mcp.call(CALL_SAY_TOOL, { text: "안녕!" });
  assert.match(result.content[0].text, /End this turn/);
  assert.equal((await eventsOf(first)).at(-1).text, "안녕!");
  assert.equal(session.isIdle, false);
  assert.equal((await (await fetch(`${base}/call/health`)).json()).busy, false);
  await until(() => open.items.filter(item => item.t === "work").at(-1)?.busy === false);
  const quiet = await post("opportunity");
  assert.equal(quiet.status, 200);
  assert.equal((await mcp.call(CALL_SAY_TOOL, { text: "duplicate" })).isError, true);
  runs[0].settle();
  await until(() => requests.length === 2);
  await mcp.call(CALL_PASS_TOOL, {});
  assert.equal((await eventsOf(quiet)).at(-1).source, CALL_PASS_TOOL);
  const next = await turn("다음", "next");
  assert.equal(requests.length, 2);
  runs[1].settle();
  await until(() => requests.length === 3);
  await mcp.call(CALL_SAY_TOOL, { text: "다음!" });
  assert.equal((await eventsOf(next)).at(-1).text, "다음!");
  runs[2].settle();
  await until(() => session.isIdle);
  await post("end");
  assert.deepEqual(levels, []);
  assert.deepEqual(await list(), before);
});

test("busy ACP absorbs brief and cut notes alongside speech before arming the matching line", async t => {
  const { hold, session, turn, watch, mcp, setScript, requests, base, bridge } = await acpCall(t, "acp-steer");
  const run = hold(), steers = [], marked = [];
  const route = {
    steer({ text }) { steers.push({ text, ...Promise.withResolvers() }); return true; },
    steerAbsorbed: () => steers.at(-1).promise,
    markSteered: id => marked.push(id),
  };
  t.after(installAgyLiveUserSteer({ session }, () => route));
  setScript([() => run.stream]);
  const started = session.prompt("일하는 중");
  await until(() => requests.length === 1);
  await watch("acp");
  const first = await turn("들려?", "first");
  await until(() => steers.length === 1);
  assert.match(steers[0].text, /\[통화 시작\][\s\S]*\[voice\] 들려\?/);
  assert.equal(bridge.active.armed, false);
  assert.equal((await mcp.call(CALL_SAY_TOOL, { text: "stale" })).isError, true);
  steers[0].resolve(true);
  await until(() => bridge.active.armed);
  const said = "응 잘 들려. 계속 이야기해 봐.";
  await mcp.call(CALL_SAY_TOOL, { text: said });
  assert.equal((await eventsOf(first)).at(-1).text, said);
  run.settle();
  await started;
  const second = hold();
  setScript([null, () => second.stream]);
  const work = session.prompt("다른 일");
  await until(() => requests.length === 2);
  const next = await fetch(`${base}/call/turn`, { method: "POST", body: JSON.stringify({ text: "잠깐", cut: { said, heardSeconds: 0 } }) });
  await until(() => steers.length === 2);
  assert.match(steers[1].text, /끼어들어 끊겼어[\s\S]*\[voice\] 잠깐/);
  assert.doesNotMatch(steers[1].text, /통화 시작/);
  assert.equal(marked.length, 4);
  steers[1].resolve(true);
  await until(() => bridge.active.armed);
  await mcp.call(CALL_PASS_TOOL, {});
  assert.equal((await eventsOf(next)).at(-1).source, CALL_PASS_TOOL);
  second.settle();
  await work;
});

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test("a running Pi conversation enables, rebinds and disables calls without interrupting a live watch", async t => {
  const { session, bridge, configure } = await liveCall(t, "registry", { registry: true });
  const tools = () => session.getActiveToolNames();
  const initial = tools();
  assert.ok(!bridge.address() && !initial.includes(CALL_SAY_TOOL));
  const first = { enabled: true, port: await freePort(), token: randomUUID() };
  configure(first);
  // Exercise automatic discovery, not just the deterministic refresh hook.
  for (let i = 0; i < 100 && !bridge.address(); i++) await wait(50);
  assert.equal(bridge.address()?.port, first.port);
  assert.ok(tools().includes(CALL_SAY_TOOL) && tools().includes(CALL_PASS_TOOL));
  const request = ({ port, token }, route = "health", options = {}) => fetch(`http://127.0.0.1:${port}/call/${route}`,
    { headers: { authorization: `Bearer ${token}` }, ...options });
  const watch = await request(first, "health?watch=1&callId=active");
  assert.equal(watch.status, 200);
  const second = { enabled: true, port: await freePort(), token: randomUUID() };
  configure(second);
  await bridge.refresh();
  assert.equal(bridge.address().port, first.port);
  assert.ok((await request(first)).ok);
  const end = credentials => request(credentials, "end", { method: "POST", body: JSON.stringify({ callId: "active" }) });
  assert.equal((await (await end(first)).json()).ended, true);
  assert.match(await watch.text(), /"callId":"active"/);
  await bridge.refresh();
  assert.equal(bridge.address().port, second.port);
  assert.equal((await request({ ...second, token: first.token })).status, 401);
  assert.ok((await request(second)).ok);
  const rotated = { ...second, token: randomUUID() };
  configure(rotated);
  await bridge.refresh();
  assert.equal((await request(second)).status, 401);
  const held = await request(rotated, "health?watch=1&callId=active");
  configure({ enabled: false });
  await bridge.refresh();
  assert.ok(bridge.address());
  assert.equal((await (await end(rotated)).json()).ended, true);
  await held.text();
  await bridge.refresh();
  assert.ok(!bridge.address());
  assert.deepEqual(tools(), initial);
  assert.ok(!tools().includes(CALL_USER_TOOL));
  configure(first);
  await bridge.refresh();
  assert.ok((await request(first)).ok);
  assert.equal(tools().filter(name => name === CALL_SAY_TOOL).length, 1);
  await bridge.close();
  await bridge.refresh();
  assert.ok(!bridge.address());
});

test("a simultaneous report follows the human prompt and only a persisted report survives Stop as delivered", async (t) => {
  const { session, requests } = await liveCall(t, "report-race");
  const report = () => session.sendCustomMessage({
    customType: "rubato.team.message", content: "team-result", details: { messageId: "one" },
  }, { triggerTurn: true });
  await Promise.all([report(), session.prompt("human-input")]);
  const entries = session.sessionManager.getBranch();
  const user = entries.findIndex(entry => entry.type === "message" && entry.message.role === "user");
  const notice = entries.findIndex(entry => entry.type === "custom_message" && entry.content === "team-result");
  assert.ok(user >= 0 && notice > user);
  assert.match(JSON.stringify(requests[0]), /human-input/);
  assert.match(JSON.stringify(requests.at(-1)), /team-result/);
  const count = requests.length;
  await session.abort();
  await report();
  assert.equal(requests.length, count);
});

test("the companion says it will look, looks, and speaks the result without being asked again", async (t) => {
  // The 2026-11-22 call: Roo read the room in 11 seconds and its words were refused because the
  // turn had closed with its first call_say; it stayed silent until the person asked again.
  const call = await liveCall(t, "look-and-tell");
  const { step } = call;
  call.setScript([
    () => step([CALL_SAY_TOOL, "will-look", "응, 잠깐만 볼게."], ["look", "look-1"]),
    () => step([CALL_SAY_TOOL, "found", "봤어. 한 줄에 세 단어씩 던지더라."]),
  ]);
  const open = await call.watch("c1");
  const first = await eventsOf(await call.turn("개발방 읽어봐", "line-1"));
  assert.equal(first.filter((row) => row.t === "delta").map((row) => row.text).join(""), "응, 잠깐만 볼게.");
  while (call.looks.length < 1) await wait();
  call.looks[0].release();
  for (const end = Date.now() + 2000; !open.items.some((item) => item.t === "say_end");) {
    if (Date.now() > end) assert.fail(`the result was never spoken; the call stream carried ${JSON.stringify(open.items)}`);
    await wait();
  }
  assert.deepEqual(open.items.filter((item) => item.t === "say").map((item) => item.text).join(""), "봤어. 한 줄에 세 단어씩 던지더라.");
  await wait(50);
  assert.equal(call.session.isIdle, true);
  assert.equal(call.requests.length, 2);
  await open.close();
});

test("a line spoken while the companion works steers into that work, which finishes", async (t) => {
  const call = await liveCall(t, "steer");
  const { step } = call;
  call.setScript([
    () => step([CALL_SAY_TOOL, "will-search", "응, 찾아볼게."], ["look", "look-1"]),
    // Steered lines enter one per step: this answers the second line while the third waits.
    () => step([CALL_SAY_TOOL, "stale", "알겠어, 천천히 볼게."]),
    () => step([CALL_SAY_TOOL, "found", "다 찾았어. 18일 밤에 한 번 썼더라."]),
  ]);
  const open = await call.watch("c1");
  await eventsOf(await call.turn("턴이라는 말 찾아봐", "line-1"));
  while (call.looks.length < 1) await wait();
  // The call client cuts this line off (the person started a new one); the lookup goes on.
  const cut = new AbortController();
  const second = await call.turn("천천히 해도 돼", "line-2", cut.signal);
  while (!call.session.getSteeringMessages().length) await wait();
  cut.abort();
  await second.body?.cancel().catch(() => {});
  const third = call.turn("천천히 해도 돼. 18일 쪽 봐", "line-3");
  while (call.session.getSteeringMessages().length < 2) await wait();
  await wait(30);
  assert.equal(call.looks[0].aborted, false, "nothing the person says stops the lookup");
  call.looks[0].release();

  const rows = await eventsOf(await third);
  assert.equal(rows.filter((row) => row.t === "delta").map((row) => row.text).join(""), "다 찾았어. 18일 밤에 한 번 썼더라.");
  assert.equal(call.looks[0].finished, true);
  assert.match(JSON.stringify(call.requests[1].find((message) => message.role === "toolResult" && message.toolCallId === "look-1").content), /팀 메시지 40줄/);
  assert.match(JSON.stringify(call.requests[1].at(-1)), /\[voice\] 천천히 해도 돼"/);
  assert.match(JSON.stringify(call.requests[2].at(-1)), /\[voice\] 천천히 해도 돼\. 18일 쪽 봐/);
  assert.doesNotMatch(JSON.stringify(rows), /천천히 볼게/, "words for a line the person talked over stay unspoken");
  assert.equal(open.items.some((item) => item.t === "say"), false, "an answer to a heard line goes out with that line");
  await wait(50);
  assert.equal(call.session.isIdle, true);
  await open.close();
});

test("a pure unspoken ghost turn cancelled by the client is aborted immediately and the newer line is answered cleanly", async (t) => {
  const call = await liveCall(t, "talked-over");
  const { step } = call;
  let firstAborted = false;
  call.setScript([
    // Still generating (no speech or tools yet) when the client cancels this ghost fragment.
    (_model, _context, options) => {
      const held = step([CALL_SAY_TOOL, "stale", "앱을 만들었다고? 폰이야, 맥이야?"]);
      const stream = new (held.constructor)();
      options?.signal?.addEventListener("abort", () => {
        firstAborted = true;
        stream.push({ type: "error", reason: "aborted", error: { role: "assistant", content: [], api: "openai-completions",
          provider: "call-test", model: "fake", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "aborted", timestamp: Date.now() } });
      }, { once: true });
      return stream;
    },
    () => step([CALL_SAY_TOOL, "answer", "모바일 앱! 이제 폰만 있으면 어디서든 나 부를 수 있네."]),
  ]);
  const client = new AbortController();
  const first = await call.turn("어 통화 되네, 신기하다. 아니 이제 앱도 만들었거든.", "first", client.signal);
  while (call.requests.length < 1) await wait();
  call.session.resourceLoader.eventBus.emit("rubato.background.started", { key: "terminal:call-test" });
  client.abort();
  await first.body?.cancel().catch(() => {});
  const second = call.turn("모바일 앱.", "second");

  const rows = await eventsOf(await second);
  assert.equal(firstAborted, true, "pure unspoken ghost generation is aborted instead of running to completion");
  assert.equal(call.session._rubatoGate().consumed("terminal:call-test"), false, "speech correction is not a user Stop");
  assert.equal(rows.filter((row) => row.t === "delta").map((row) => row.text).join(""), "모바일 앱! 이제 폰만 있으면 어디서든 나 부를 수 있네.");
  assert.doesNotMatch(JSON.stringify(rows), /폰이야, 맥이야/, "words that answered only the older line stay unspoken");
  const seen = call.requests[1];
  assert.equal(seen.some((message) => message.role === "toolResult" && message.toolCallId === "stale"), false, "no wasted Not spoken toolResult");
  assert.match(JSON.stringify(seen.at(-1)), /\[voice\] 모바일 앱\./);
  await wait(50);
  assert.equal(call.session.isIdle, true);
});

test("call_pass on a live reply turn ends cleanly with no speech and no extra LLM turn", async (t) => {
  const call = await liveCall(t, "reply-pass");
  const { step } = call;
  call.setScript([
    () => step([CALL_PASS_TOOL, "pass-1", {}]),
    () => step([CALL_SAY_TOOL, "say-2", "이제 끝났구나, 잘 들었어!"]),
  ]);
  const firstRows = await eventsOf(await call.turn("음 그러니까 제가 설명하고 싶은 건", "frag-1"));
  assert.equal(firstRows.at(-1).source, CALL_PASS_TOOL);
  assert.equal(firstRows.some((row) => row.t === "delta"), false);
  await wait(50);
  assert.equal(call.requests.length, 1, "call_pass terminates immediately with no follow-up LLM retry");
  assert.equal(call.session.isIdle, true);

  const secondRows = await eventsOf(await call.turn("결국 원자성 얘기였어요.", "frag-2"));
  assert.equal(secondRows.filter((row) => row.t === "delta").map((row) => row.text).join(""), "이제 끝났구나, 잘 들었어!");
  await wait(50);
  assert.equal(call.session.isIdle, true);
});

test("a reply the person cut off is reported via an append-only system note without mutating past messages", async (t) => {
  const call = await liveCall(t, "cut-read-back");
  const { step } = call;
  const reply = "좀 풀리는 중이면 다행이다. 근데 PCCP 있는 거 알지? 오늘은 좀 자자!";
  call.setScript([
    () => step([CALL_SAY_TOOL, "long", reply]),
    () => step([CALL_SAY_TOOL, "again", "아, 좀 풀린다고 했어."]),
  ]);
  await eventsOf(await call.turn("조금 풀렸어", "line-1"));
  const cut = { said: reply, heardSeconds: 2, pace: [{ text: "가나다라마바사아자차가나", seconds: 2 }] };
  const rows = await eventsOf(await fetch(`http://127.0.0.1:${call.bridge.address().port}/call/turn`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "아까", turnId: "line-2", cut }) }));
  assert.equal(rows.at(-1).source, CALL_SAY_TOOL);
  const said = call.requests[1].find((message) => message.role === "assistant").content.find((block) => block.id === "long");
  assert.equal(said.arguments.text, reply, "historical call_say is never mutated so prompt cache stays intact");
  assert.equal(JSON.stringify(call.requests[1].at(-1)).includes("끊겼"), false, "the person's user message itself stays clean");
  const cutMsg = call.requests[1].find((message) => JSON.stringify(message).includes("끼어들어 끊겼어"));
  assert.ok(cutMsg, "append-only cut note reaches the model right ahead of the person's line");
  assert.match(JSON.stringify(cutMsg), /좀 풀리는 중이면 다행이다\./);
});

test("ACP aborts an unspoken opening opportunity when the caller speaks so stale greeting speech cannot block the real reply", async (t) => {
  const { hold, session, turn, post, watch, mcp, setScript, requests } = await acpCall(t, "acp-opp-ghost");
  let oppAborted = false;
  const steers = [];
  const route = {
    steer({ text }) { steers.push(text); return true; },
    steerAbsorbed: () => Promise.resolve(true),
    markSteered() {},
  };
  t.after(installAgyLiveUserSteer({ session }, () => route));
  const second = hold();
  setScript([
    (_model, _context, options) => {
      const held = hold();
      options?.signal?.addEventListener("abort", () => {
        oppAborted = true;
        held.stream.push({ type: "error", reason: "aborted", error: { role: "assistant", content: [], api: COMPANION_AGY_PROVIDER,
          provider: `${COMPANION_AGY_PROVIDER}-segno`, model: "gemini-4-neon-high",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "aborted", timestamp: Date.now() } });
      }, { once: true });
      return held.stream;
    },
    () => second.stream,
  ]);
  await watch("acp-opp");
  const opp = await post("opportunity", { reason: "opening hello" });
  assert.equal(opp.status, 200);
  await until(() => requests.length === 1);
  // Caller speaks while the opening opportunity is still thinking (no speech or tools yet).
  const reply = await turn("여보세요 세뇨야 내 목소리 들려?", "caller-1");
  await until(() => requests.length === 2);
  assert.equal(oppAborted, true, "unspoken opportunity is aborted cleanly instead of live-steered");
  assert.deepEqual(steers, [], "caller turn starts fresh after abort rather than steering the unspoken opportunity");
  const sayResult = await mcp.call(CALL_SAY_TOOL, { text: "응, 잘 들려!" });
  assert.equal(sayResult.isError, undefined, "caller reply call_say succeeds without closingReply rejection");
  const replyEvents = await eventsOf(reply);
  assert.equal(replyEvents.at(-1).text, "응, 잘 들려!");
  second.settle();
  await until(() => session.isIdle);
  await post("end");
});

test("samePath matches Windows companion homes regardless of drive-letter casing", () => {
  assert.equal(samePath("c:\\Users\\wy\\.rubato\\companion", "C:\\Users\\wy\\.rubato\\companion", "win32"), true);
  assert.equal(samePath("/Users/wy/.rubato/companion", "/Users/WY/.rubato/companion", "darwin"), false);
});
