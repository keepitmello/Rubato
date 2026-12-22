import test from "node:test";
import assert from "node:assert/strict";
import {
  TITLE_ENTRY,
  TITLE_MODELS,
  buildTitlePrompt,
  isSeedTitle,
  isTitleLocked,
  lastAutoTitle,
  languageName,
  loadLanguage,
  loadTitleModels,
  resolveDefaultTitleModels,
  titleConfigPath,
  titleLadder,
  parseTitle,
  sanitizeTitle,
  shouldRetitle,
  tabTitle,
  userTextsFromEntries,
} from "./session-title.mjs";
import {
  TITLE_EVERY_N_SETTLED_TURNS,
  installSessionTitle,
  paintTabTitle,
  pickTitleModel,
  refreshSessionTitle,
  titleFromResponse,
} from "./extension.mjs";
import { PRODUCT_MODEL_ORDER } from "../model-picker/product-model-catalog.mjs";

// 제목 체인의 opengateway 행은 카탈로그가 소유한다 — 여기서 손으로 적으면 세대가 바뀔 때마다 깨진다.
// 제목처럼 짧은 일은 같은 모델의 싼 줄(Eco)이 맡는다.
const TITLE_FLASH_ID = PRODUCT_MODEL_ORDER.opengateway.find((id) => id.endsWith("-eco"));

function userEntry(text) {
  return { type: "message", message: { role: "user", content: [{ type: "text", text }] } };
}

test("user texts skip slash commands and keep every message of a short session", () => {
  const texts = userTextsFromEntries(
    [
      userEntry("/name ignore me"),
      userEntry("first prompt about Pi"),
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
      userEntry("now title by topic instead"),
    ],
  );
  assert.deepEqual(texts, [
    { n: 1, text: "first prompt about Pi" },
    { n: 2, text: "now title by topic instead" },
  ]);
});

test("a long session is sampled from its opening, middle and latest messages", () => {
  const entries = Array.from({ length: 40 }, (_, index) => userEntry(`m${index + 1}`));
  const picks = userTextsFromEntries(entries, { limit: 12, recent: 4 });
  const numbers = picks.map(({ n }) => n);
  assert.equal(picks.length, 12);
  assert.equal(numbers[0], 1);
  assert.deepEqual(numbers.slice(-4), [37, 38, 39, 40]);
  assert.ok(numbers.some((n) => n > 12 && n < 30), "the middle of the session is represented");
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  const prompt = buildTitlePrompt(picks, "지원서 준비");
  assert.match(prompt, /^Current title: 지원서 준비\n/);
  assert.match(prompt, /\n1\. m1\n/);
  assert.match(prompt, /\n40\. m40$/);
});

test("parseTitle reads the tag and drops none", () => {
  assert.equal(parseTitle("<title>Fix session tab title</title>"), "Fix session tab title");
  assert.equal(parseTitle("<title>none</title>"), undefined);
  assert.equal(parseTitle("no tags here"), undefined);
  assert.equal(sanitizeTitle('  "Hello world!"  '), "Hello world");
});

test("shouldRetitle follows the topic until /name locks it", () => {
  assert.equal(shouldRetitle({ current: undefined, proposed: "Topic title" }), true);
  assert.equal(shouldRetitle({ current: "Fix rubato-pi session name", proposed: "Topic titles for tabs" }), true);
  assert.equal(shouldRetitle({ current: "Topic titles for tabs", proposed: "Retitle by conversation topic" }), true);
  assert.equal(shouldRetitle({ current: "manual name", proposed: "Topic titles for tabs", locked: true }), false);
  assert.equal(shouldRetitle({ current: "same", proposed: "same" }), false);
});

test("tab title is the bare name, falling back to the folder", () => {
  assert.equal(tabTitle(undefined, "agent-taskforce"), "agent-taskforce");
  assert.equal(tabTitle("Tab titles", "agent-taskforce"), "Tab titles");
  assert.equal(tabTitle(undefined, undefined), "");
  assert.equal(tabTitle("Rubato", "agent-taskforce"), "Rubato");
  assert.equal(tabTitle("rubato", "agent-taskforce"), "rubato");
  assert.doesNotMatch(buildTitlePrompt([{ n: 1, text: "a" }]), /Current title/);
  assert.equal(lastAutoTitle([{ type: "custom", customType: TITLE_ENTRY, data: { name: "kept" } }]), "kept");
  assert.equal(
    lastAutoTitle([
      { type: "custom", customType: TITLE_ENTRY, data: { name: "kept" } },
      { type: "custom", customType: TITLE_ENTRY, data: { locked: true } },
    ]),
    "kept",
  );
  assert.equal(isTitleLocked([{ type: "custom", customType: TITLE_ENTRY, data: { name: "kept" } }]), false);
  assert.equal(isTitleLocked([{ type: "custom", customType: TITLE_ENTRY, data: { locked: true } }]), true);
});

test("installSessionTitle paints an ASCII tab on session_start", () => {
  const titles = [];
  const pi = {
    on(event, handler) {
      this.handlers ??= {};
      this.handlers[event] = handler;
    },
    getSessionName: () => undefined,
    setSessionName() {},
    appendEntry() {},
  };
  installSessionTitle(pi);
  pi.handlers.session_start(
    { reason: "new" },
    {
      cwd: "/Users/example/projects/agent-taskforce",
      ui: { setTitle: (title) => titles.push(title) },
      sessionManager: { getEntries: () => [] },
    },
  );
  assert.deepEqual(titles, ["agent-taskforce"]);
});

test("refreshSessionTitle names the topic and skips a later locked name", async () => {
  const names = [];
  const entries = [userEntry("터미널 세션 이름이 Pi로 나와"), userEntry("첫 문장 말고 주제로 지어줘")];
  const pi = {
    getSessionName: () => names.at(-1),
    setSessionName: (name) => names.push(name),
    appendEntry: (type, data) => entries.push({ type: "custom", customType: type, data }),
  };
  const ctx = {
    cwd: "/tmp/repo",
    ui: { setTitle() {} },
    model: { provider: "xai", id: "grok-4.7" },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      async complete() {
        return { content: [{ type: "text", text: "<title>Topic titles for tabs</title>" }] };
      },
    },
    sessionManager: { getEntries: () => entries },
  };
  const state = { lastAuto: undefined, locked: false };
  await refreshSessionTitle(pi, ctx, state);
  assert.deepEqual(names, ["Topic titles for tabs"]);
  assert.equal(state.lastAuto, "Topic titles for tabs");
  assert.equal(lastAutoTitle(entries), "Topic titles for tabs");

  state.locked = true;
  ctx.modelRegistry.complete = async () => ({ content: [{ type: "text", text: "<title>Should not apply</title>" }] });
  await refreshSessionTitle(pi, ctx, state);
  assert.deepEqual(names, ["Topic titles for tabs"]);
});

test("a retitle shows the model the last auto title, never the engine's first-message name", async () => {
  const prompts = [];
  const pi = {
    getSessionName: () => "지금 보드에 잡힌 것중에 9/29-9/30 마감인 것들...",
    setSessionName() {},
    appendEntry() {},
  };
  const ctx = {
    ui: { setTitle() {} },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      async complete(_model, context) {
        prompts.push(context.messages[0].content[0].text);
        return { content: [{ type: "text", text: "<title>지원서 준비</title>" }] };
      },
    },
    sessionManager: { getEntries: () => [userEntry("콜마 지원서 쓰자")] },
  };
  const options = { language: () => undefined, loadModels: () => TITLE_MODELS };
  await refreshSessionTitle(pi, ctx, { lastAuto: undefined, locked: false }, options);
  assert.doesNotMatch(prompts[0], /Current title/);
  await refreshSessionTitle(pi, ctx, { lastAuto: "지원서 준비", locked: false }, options);
  assert.match(prompts[1], /^Current title: 지원서 준비\n/);
});

test("/name locks later auto titles and survives resume", () => {
  const titles = [];
  const entries = [];
  const handlers = {};
  const pi = {
    on(event, handler) {
      handlers[event] = handler;
    },
    getSessionName: () => "Fix rubato-pi session name",
    setSessionName() {},
    appendEntry(type, data) {
      entries.push({ type: "custom", customType: type, data });
    },
  };
  installSessionTitle(pi);
  handlers.session_start(
    { reason: "startup" },
    {
      cwd: "/tmp/repo",
      ui: { setTitle: (title) => titles.push(title) },
      sessionManager: { getEntries: () => entries },
    },
  );
  assert.equal(handlers.input({ text: "/name My tab" }).action, "continue");
  assert.equal(isTitleLocked(entries), true);
  handlers.session_info_changed({ name: "My tab" }, { cwd: "/tmp/repo", ui: { setTitle: (title) => titles.push(title) } });
  assert.ok(titles.includes("My tab"));

  const resumed = {};
  const again = {
    on(event, handler) {
      resumed[event] = handler;
    },
    getSessionName: () => "My tab",
    appendEntry() {},
  };
  installSessionTitle(again);
  let lockedRefresh = false;
  resumed.session_start(
    { reason: "resume" },
    {
      cwd: "/tmp/repo",
      ui: { setTitle() {} },
      sessionManager: { getEntries: () => entries },
    },
  );
  resumed.agent_settled?.(null, {
    sessionManager: { getEntries: () => [userEntry("should not retitle")] },
    modelRegistry: {
      find: () => ({ id: "haiku" }),
      complete: async () => {
        lockedRefresh = true;
        return { content: [{ type: "text", text: "<title>Nope</title>" }] };
      },
    },
  });
  assert.equal(lockedRefresh, false);
});

test("rename lock wrap stays quiet when the captured control is stale after resume", () => {
  const pi = {
    on() {},
    getInteractiveControl() {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    },
  };
  installSessionTitle(pi);
  assert.equal(pi.getInteractiveControl(), undefined);
});

test("rename lock wraps frozen interactive control without mutating it", () => {
  const names = [];
  const entries = [];
  const snapshot = () => ({ sessionName: "frozen" });
  const listCommands = () => [{ name: "compact", description: "Compact", category: "builtin", remoteMode: "native-action" }];
  const control = Object.freeze({
    snapshot,
    listCommands,
    setSessionName(name) {
      names.push(name);
    },
  });
  const originalSetSessionName = control.setSessionName;
  const pi = {
    on() {},
    getInteractiveControl: () => control,
    appendEntry(type, data) {
      entries.push({ type: "custom", customType: type, data });
    },
  };
  installSessionTitle(pi);
  const first = pi.getInteractiveControl();
  const second = pi.getInteractiveControl();
  assert.notEqual(first, control);
  assert.equal(first, second);
  assert.equal(Object.isFrozen(control), true);
  assert.equal(control.setSessionName, originalSetSessionName);
  assert.deepEqual(first.snapshot(), { sessionName: "frozen" });
  assert.deepEqual(first.listCommands(), listCommands());
  first.setSessionName("Protocol work");
  second.setSessionName("Again");
  assert.deepEqual(names, ["Protocol work", "Again"]);
  assert.equal(isTitleLocked(entries), true);
});

test("session.rename locks later auto titles and survives resume", () => {
  const titles = [];
  const entries = [];
  const names = [];
  const handlers = {};
  const control = {
    setSessionName(name) {
      names.push(name);
    },
  };
  const pi = {
    on(event, handler) {
      handlers[event] = handler;
    },
    getInteractiveControl: () => control,
    getSessionName: () => names.at(-1),
    setSessionName(name) {
      names.push(name);
    },
    appendEntry(type, data) {
      entries.push({ type: "custom", customType: type, data });
    },
  };
  installSessionTitle(pi);
  handlers.session_start(
    { reason: "startup" },
    {
      cwd: "/tmp/repo",
      ui: { setTitle: (title) => titles.push(title) },
      sessionManager: { getEntries: () => entries },
    },
  );
  pi.getInteractiveControl().setSessionName("Protocol work");
  assert.equal(isTitleLocked(entries), true);
  handlers.session_info_changed({ name: "Protocol work" }, { cwd: "/tmp/repo", ui: { setTitle: (title) => titles.push(title) } });
  assert.ok(titles.includes("Protocol work"));

  const resumed = {};
  let lockedRefresh = false;
  const again = {
    on(event, handler) {
      resumed[event] = handler;
    },
    getInteractiveControl: () => ({ setSessionName() {} }),
    getSessionName: () => "Protocol work",
    appendEntry() {},
  };
  installSessionTitle(again);
  resumed.session_start(
    { reason: "resume" },
    {
      cwd: "/tmp/repo",
      ui: { setTitle() {} },
      sessionManager: { getEntries: () => entries },
    },
  );
  resumed.agent_settled?.(null, {
    sessionManager: { getEntries: () => [userEntry("should not retitle")] },
    modelRegistry: {
      find: () => ({ id: "haiku" }),
      complete: async () => {
        lockedRefresh = true;
        return { content: [{ type: "text", text: "<title>Nope</title>" }] };
      },
    },
  });
  assert.equal(lockedRefresh, false);
  assert.deepEqual(names, ["Protocol work"]);
});

test("pickTitleModel walks the model chain and titleFromResponse reads complete() output", () => {
  // 사슬을 손으로 베끼지 않는다. 기본 1순위는 opengateway DeepSeek, 2순위는 카탈로그에 실제로 있는
  // Haiku 여야 한다 — 등록되지 않은 id 를 적으면 그 rung 은 조용히 죽는다.
  assert.equal(TITLE_MODELS[0].provider, "opengateway");
  assert.equal(TITLE_MODELS[0].id, TITLE_FLASH_ID);
  assert.equal(TITLE_MODELS[0].reasoning, undefined);
  assert.equal(TITLE_MODELS[1].provider, "anthropic");
  assert.equal(TITLE_MODELS[1].reasoning, "off");
  assert.ok(
    PRODUCT_MODEL_ORDER.anthropic.includes(TITLE_MODELS[1].id),
    `${TITLE_MODELS[1].id} 가 카탈로그에 없다`,
  );
  const flash = { provider: "opengateway", id: TITLE_FLASH_ID };
  const haiku = { provider: "anthropic", id: TITLE_MODELS[1].id };
  const seen = [];
  const byId = (provider, id) => {
    seen.push([provider, id]);
    return id === TITLE_FLASH_ID ? flash : haiku;
  };
  // 값싼 1순위가 인증까지 서 있으면 그것을 쓴다.
  assert.deepEqual(pickTitleModel({ find: byId }, { id: "fallback" }, TITLE_MODELS), { model: flash });
  assert.deepEqual(seen, [["opengateway", TITLE_FLASH_ID]]);
  // 자격 없는 후보는 건너뛰고, 다음 rung 의 추론 강도를 함께 넘긴다.
  const noAuthForFlash = { find: byId, hasConfiguredAuth: (model) => model !== flash };
  assert.deepEqual(pickTitleModel(noAuthForFlash, { id: "fallback" }, TITLE_MODELS), { model: haiku, reasoning: "off" });
  // 사슬에 아무것도 없거나 전부 자격이 없으면 세션 모델로 떨어진다.
  const fallback = { id: "fallback" };
  assert.deepEqual(pickTitleModel({ find: () => undefined }, fallback, TITLE_MODELS), { model: fallback });
  assert.deepEqual(
    pickTitleModel({ find: () => flash, hasConfiguredAuth: () => false }, fallback, TITLE_MODELS),
    { model: fallback },
  );
  assert.equal(titleFromResponse({ content: [{ type: "text", text: "<title>Ok</title>" }] }), "Ok");
  paintTabTitle({ cwd: "/tmp/repo", ui: { setTitle: (title) => assert.equal(title, "repo") } });
});

test("the user's titles.models replaces the built-in ladder", () => {
  assert.deepEqual(
    titleLadder(["xai/grok-4.7", { model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", reasoning: "low" }, "xai/grok-4.7", "no-slash", "/x", 7]),
    [{ provider: "xai", id: "grok-4.7" }, { provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-ultrafast", reasoning: "low" }],
  );
  const read = (text) => () => text;
  assert.deepEqual(
    loadTitleModels({ home: "/h", readFile: read('{\n  // mine\n  "titles": { "models": ["anthropic/claude-haiku-5-5",] },\n}') }),
    [{ provider: "anthropic", id: "claude-haiku-5-5" }],
  );
  assert.equal(loadTitleModels({ home: "/h", readFile: read('{"titles":{"models":[]}}') }), TITLE_MODELS, "an empty ladder keeps the default");
  assert.equal(loadTitleModels({ home: "/h", readFile: () => { throw new Error("ENOENT"); } }), TITLE_MODELS);
  assert.equal(titleConfigPath("/nowhere"), "/nowhere/.rubato/rubato.jsonc");
});

test("the title completion carries the candidate reasoning level", async () => {
  const calls = [];
  const entries = [userEntry("제목 뽑을 때 추론은 낮게")];
  const pi = { getSessionName: () => undefined, setSessionName() {}, appendEntry() {} };
  const ctx = {
    cwd: "/tmp/repo",
    ui: { setTitle() {} },
    model: { provider: "xai", id: "grok-4.7" },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      complete: async (...args) => {
        calls.push(args);
        return { content: [{ type: "text", text: "<title>Title effort</title>" }] };
      },
    },
    sessionManager: { getEntries: () => entries },
  };
  const ladder = [{ provider: "opengateway", id: TITLE_FLASH_ID, reasoning: "low" }];
  await refreshSessionTitle(pi, ctx, { lastAuto: undefined, locked: false }, { loadModels: () => ladder });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].id, TITLE_FLASH_ID);
  assert.equal(calls[0][2].reasoning, "low");
  assert.equal(calls[0][2].cacheRetention, "none");
  assert.match(calls[0][2].sessionId, /^rubato-title-/);
});

function settledHarness({ locked = false, startEntries = [] } = {}) {
  const handlers = {};
  const names = [];
  const entries = [
    ...startEntries,
    ...(locked ? [{ type: "custom", customType: TITLE_ENTRY, data: { locked: true } }] : []),
  ];
  const pi = {
    on(event, handler) {
      handlers[event] = handler;
    },
    getSessionName: () => names.at(-1),
    setSessionName: (name) => names.push(name),
    appendEntry(type, data) {
      entries.push({ type: "custom", customType: type, data });
    },
  };
  installSessionTitle(pi);
  let completions = 0;
  const paints = [];
  const settledCtx = {
    cwd: "/tmp/repo",
    ui: { setTitle: (title) => paints.push(title) },
    model: { provider: "anthropic", id: "claude-opus-5" },
    modelRegistry: {
      find: () => ({ provider: "openai-codex", id: "gpt-5.6-luna" }),
      async complete() {
        completions += 1;
        return { content: [{ type: "text", text: `<title>Auto title ${completions}</title>` }] };
      },
    },
    sessionManager: { getEntries: () => [userEntry("title cadence work item")] },
  };
  handlers.session_start(
    { reason: "new" },
    { cwd: "/tmp/repo", ui: { setTitle: () => {} }, sessionManager: { getEntries: () => entries } },
  );
  return {
    handlers,
    settledCtx,
    paints,
    names,
    completionCount: () => completions,
  };
}

test("title LLM runs on turns 1, 16, and 31 over 32 settled turns", async () => {
  assert.equal(TITLE_EVERY_N_SETTLED_TURNS, 15);
  const { handlers, settledCtx, completionCount } = settledHarness();
  let turn = 0;
  const firedOn = [];
  const original = settledCtx.modelRegistry.complete.bind(settledCtx.modelRegistry);
  settledCtx.modelRegistry.complete = (...args) => {
    firedOn.push(turn);
    return original(...args);
  };
  for (let i = 0; i < 32; i += 1) {
    turn += 1;
    await handlers.agent_settled(null, settledCtx);
  }
  assert.equal(turn, 32);
  assert.equal(completionCount(), 3);
  assert.deepEqual(firedOn, [1, 16, 31]);
});

test("a locked title never calls the completion function", async () => {
  const { handlers, settledCtx, completionCount } = settledHarness({ locked: true });
  for (let i = 0; i < 20; i += 1) {
    await handlers.agent_settled(null, settledCtx);
  }
  assert.equal(completionCount(), 0);
});

test("paintTabTitle still runs on turns where the LLM call is skipped", async () => {
  const { handlers, settledCtx, paints, completionCount } = settledHarness();
  paints.length = 0;
  for (let i = 0; i < 5; i += 1) {
    await handlers.agent_settled(null, settledCtx);
  }
  assert.equal(completionCount(), 1);
  assert.equal(paints.length, 5);
});

test("resume with an existing auto title skips the first settle, then fires on the 16th", async () => {
  const { handlers, settledCtx, paints, completionCount } = settledHarness({
    startEntries: [{ type: "custom", customType: TITLE_ENTRY, data: { name: "Existing title" } }],
  });
  let turn = 0;
  const firedOn = [];
  const original = settledCtx.modelRegistry.complete.bind(settledCtx.modelRegistry);
  settledCtx.modelRegistry.complete = (...args) => {
    firedOn.push(turn);
    return original(...args);
  };
  paints.length = 0;
  for (let i = 0; i < 16; i += 1) {
    turn += 1;
    await handlers.agent_settled(null, settledCtx);
  }
  assert.equal(completionCount(), 1);
  assert.deepEqual(firedOn, [16]);
  await new Promise((resolveTick) => setImmediate(resolveTick));
  assert.equal(paints.length, 16);
});

test("settle returns before the title model answers, and the title lands when it does", async () => {
  const { handlers, settledCtx, names, paints } = settledHarness();
  let answer;
  settledCtx.modelRegistry.complete = () => new Promise((resolveAnswer) => {
    answer = resolveAnswer;
  });
  // The engine awaits every settle handler before it tells clients the run ended;
  // a handler that waits on the model keeps the session looking busy, then idle
  // after the next run has already started.
  await handlers.agent_settled(null, settledCtx);
  assert.equal(typeof answer, "function");
  assert.deepEqual(names, []);

  paints.length = 0;
  await handlers.agent_settled(null, settledCtx);
  assert.equal(paints.length, 1, "a settle during the title call still paints the tab");

  answer({ content: [{ type: "text", text: "<title>Late title</title>" }] });
  await new Promise((resolveTick) => setImmediate(resolveTick));
  assert.deepEqual(names, ["Late title"]);
});

test("a failed title call leaves no unhandled rejection", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("gateway down"); });
  const { handlers, settledCtx } = settledHarness();
  settledCtx.modelRegistry.complete = async () => {
    throw new Error("title model down");
  };
  settledCtx.ui.setTitle = () => {
    throw new Error("stale ctx");
  };
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await handlers.agent_settled(null, settledCtx);
    await new Promise((resolveTick) => setImmediate(resolveTick));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test("gateway receives the same sampled messages and last auto title after local attempts", async () => {
  for (const hasModels of [true, false]) {
    const calls = [];
    const names = [];
    const ctx = {
      sessionManager: { getEntries: () => [userEntry("/help"), userEntry("로그인 수정")] },
      model: hasModels ? { id: "session" } : undefined,
      modelRegistry: {
        find: (provider, id) => ({ provider, id }),
        complete(model) { calls.push(model.id); throw new Error("provider unavailable"); },
      },
    };
    const state = { lastAuto: "로그인" };
    await refreshSessionTitle({ setSessionName: (name) => names.push(name) }, ctx, state, {
      loadModels: () => hasModels ? titleLadder(["local/first"]) : [],
      language: () => "Korean",
      env: { RUBATO_AI_GATEWAY_URL: "https://gateway.test/", RUBATO_DEVICE_ID: "device-123" },
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
        return Response.json({ title: "로그인 수정!" });
      },
    });
    assert.deepEqual(calls, [...(hasModels ? ["first", "session"] : []), {
      url: "https://gateway.test/v1/title", method: "POST",
      headers: { "content-type": "application/json", "x-rubato-device-id": "device-123" },
      body: { picks: [{ n: 1, text: "로그인 수정" }], current: "로그인", language: "Korean" },
    }]);
    assert.deepEqual(names, ["로그인 수정"]);
    assert.equal(state.lastAuto, names[0]);
  }
});

test("a connected model or the session model wins before the gateway after a failure", async () => {
  for (const winner of ["second", "session"]) {
    const calls = [];
    const ctx = {
      sessionManager: { getEntries: () => [userEntry("fix login")] },
      model: { id: "session" },
      modelRegistry: {
        find: (provider, id) => ({ provider, id }),
        hasConfiguredAuth: () => true,
        async complete({ id }) {
          calls.push(id);
          if (id === "first") throw new Error("offline");
          return id === winner ? "<title>Local title</title>" : "<title>none</title>";
        },
      },
    };
    const state = {};
    await refreshSessionTitle({}, ctx, state, {
      loadModels: () => titleLadder(["local/first", "local/second"]),
      env: {},
      fetchImpl: async () => { calls.push("gateway"); },
    });
    assert.equal(state.lastAuto, "Local title");
    assert.deepEqual(calls, winner === "second" ? ["first", "second"] : ["first", "second", "session"]);
  }
});

test("disabled, empty, non-200 and unreachable gateways leave the existing title alone", async () => {
  for (const result of ["off", "empty", "error", "offline"]) {
    let calls = 0;
    const state = { lastAuto: "Keep" };
    const ctx = { sessionManager: { getEntries: () => [userEntry("fix login")] } };
    await refreshSessionTitle({ setSessionName: () => assert.fail("unexpected rename") }, ctx, state, {
      loadModels: () => [],
      env: result === "off" ? { RUBATO_AI_GATEWAY_URL: "off" } : {},
      fetchImpl: async () => {
        calls++;
        if (result === "offline") throw new Error("unreachable");
        if (result === "error") return Response.json({ title: "bad" }, { status: 429 });
        return Response.json({ title: null });
      },
    });
    assert.equal(calls, result === "off" ? 0 : 1);
    assert.equal(state.lastAuto, "Keep");
  }
});

test("a name given from outside (another conversation's session_rename) locks later auto titles; the auto title's own change does not", () => {
  const start = (entries) => {
    const handlers = {};
    installSessionTitle({ on(event, handler) { handlers[event] = handler; }, getSessionName: () => undefined,
      appendEntry(type, data) { entries.push({ type: "custom", customType: type, data }); } });
    handlers.session_start({ reason: "startup" }, { cwd: "/tmp/repo", ui: { setTitle() {} }, sessionManager: { getEntries: () => entries } });
    return handlers;
  };
  const renamed = [];
  start(renamed).session_info_changed({ name: "Parser fix" }, { cwd: "/tmp/repo", ui: { setTitle() {} } });
  assert.equal(isTitleLocked(renamed), true);
  const auto = [{ type: "custom", customType: TITLE_ENTRY, data: { name: "Auto topic" } }];
  start(auto).session_info_changed({ name: "Auto topic" }, { cwd: "/tmp/repo", ui: { setTitle() {} } });
  assert.equal(isTitleLocked(auto), false);
});

// T3 의 Pi 어댑터는 첫 메시지보다 먼저 스레드 기본 제목(첫 메시지 50자 + "...")을 세션 이름으로 민다.
// 11/12 부터 이것이 사람이 고른 이름으로 잠겨 새 세션의 자동 제목이 한 번도 돌지 않았다.
const FIRST = "그 이상하네. 세션 제목 달아주는 모델 지금 또 고장났냐? 세션들 제목이 안 바뀌네. 그리고 수동으로 제목 수정한 경우에는";
const SEED = `${FIRST.slice(0, 50)}...`;

test("the app's first-message seed is not a chosen name; a real rename is", () => {
  assert.equal(isSeedTitle(SEED, FIRST), true);
  assert.equal(isSeedTitle("짧은 질문", "짧은 질문"), true);
  assert.equal(isSeedTitle("New thread", undefined), true);
  assert.equal(isSeedTitle("세션 제목 고치기", FIRST), false);
  assert.equal(isSeedTitle("그 이상하네", FIRST), false);
  const locked = [userEntry(FIRST), { type: "custom", customType: TITLE_ENTRY, data: { locked: true } }];
  assert.equal(isTitleLocked(locked, SEED), false);
  assert.equal(isTitleLocked(locked, "세션 제목 고치기"), true);
  assert.equal(isTitleLocked(locked), true);
});

function adapterSession() {
  const handlers = {};
  const names = [];
  const entries = [];
  let completions = 0;
  const pi = {
    on(event, handler) { handlers[event] = handler; },
    getSessionName: () => names.at(-1),
    setSessionName: (name) => names.push(name),
    appendEntry(type, data) { entries.push({ type: "custom", customType: type, data }); },
  };
  installSessionTitle(pi);
  const ctx = {
    cwd: "/tmp/repo",
    ui: { setTitle() {} },
    model: { provider: "anthropic", id: "claude-opus-5" },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      async complete() {
        completions += 1;
        return { content: [{ type: "text", text: "<title>Title Model Fix</title>" }] };
      },
    },
    sessionManager: { getEntries: () => entries },
  };
  // What pi does on set_session_name: record the name, then tell extensions.
  const rename = (name) => { names.push(name); handlers.session_info_changed({ name }, ctx); };
  const settle = async () => {
    await handlers.agent_settled(null, ctx);
    await new Promise((resolve) => setImmediate(resolve));
  };
  handlers.session_start({ reason: "new" }, ctx);
  return { handlers, ctx, names, entries, rename, settle, completions: () => completions };
}

test("a new app thread gets an auto title even though the adapter pushed its seed first", async () => {
  const s = adapterSession();
  s.rename(SEED);
  s.entries.push(userEntry(FIRST));
  await s.settle();
  assert.equal(s.completions(), 1);
  assert.equal(s.names.at(-1), "Title Model Fix");
  // The next turn the adapter pushes the auto title back: still ours, no lock.
  s.rename("Title Model Fix");
  assert.equal(isTitleLocked(s.entries, s.names.at(-1)), false);
});

test("a thread the person renamed stays locked against auto titles", async () => {
  const s = adapterSession();
  s.rename(SEED);
  s.entries.push(userEntry(FIRST));
  await s.settle();
  s.rename("내가 고른 이름");
  for (let i = 0; i < 20; i += 1) await s.settle();
  assert.equal(s.completions(), 1);
  assert.equal(s.names.at(-1), "내가 고른 이름");
  assert.equal(isTitleLocked(s.entries, s.names.at(-1)), true);
});

test("a session locked by the seed before this fix titles itself on resume", async () => {
  const entries = [
    { type: "custom", customType: TITLE_ENTRY, data: { locked: true } },
    userEntry(FIRST),
  ];
  let completions = 0;
  const handlers = {};
  const names = [SEED];
  installSessionTitle({
    on(event, handler) { handlers[event] = handler; },
    getSessionName: () => names.at(-1),
    setSessionName: (name) => names.push(name),
    appendEntry(type, data) { entries.push({ type: "custom", customType: type, data }); },
  });
  const ctx = {
    cwd: "/tmp/repo", ui: { setTitle() {} }, model: { provider: "anthropic", id: "claude-opus-5" },
    modelRegistry: { find: (provider, id) => ({ provider, id }), async complete() { completions += 1; return { content: [{ type: "text", text: "<title>Resumed Fix</title>" }] }; } },
    sessionManager: { getEntries: () => entries },
  };
  handlers.session_start({ reason: "resume" }, ctx);
  await handlers.agent_settled(null, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completions, 1);
  assert.equal(names.at(-1), "Resumed Fix");
});

test("the configured language is told to the title model in its English name", async () => {
  const read = (text) => () => text;
  assert.equal(loadLanguage({ home: "/h", readFile: read('{ // mine\n "language": "ko", }') }), "Korean");
  assert.equal(loadLanguage({ home: "/h", readFile: read('{"language":"Korean"}') }), "Korean");
  assert.equal(loadLanguage({ home: "/h", readFile: read('{"language":"pt-BR"}') }), "Brazilian Portuguese");
  assert.equal(loadLanguage({ home: "/h", readFile: read("{}") }), undefined, "unset keeps the model on the user's own language");
  assert.equal(loadLanguage({ home: "/h", readFile: read('{"language":"\u30c4"}') }), undefined);
  assert.equal(loadLanguage({ home: "/h", readFile: () => { throw new Error("ENOENT"); } }), undefined);
  assert.equal(languageName("ko"), "Korean");

  const picks = [{ n: 1, text: "fix the login bug" }];
  assert.match(buildTitlePrompt(picks, undefined, "Korean"), /^Write the title in Korean\./);
  assert.match(buildTitlePrompt(picks, "Login Fix", "Korean"), /^Write the title in Korean\.\n\nCurrent title: Login Fix/);
  assert.equal(buildTitlePrompt(picks, undefined, undefined).includes("Write the title in"), false);

  const calls = [];
  const pi = { getSessionName: () => undefined, setSessionName() {}, appendEntry() {} };
  const ctx = {
    cwd: "/tmp/repo",
    sessionManager: { getEntries: () => [userEntry("fix the login bug")] },
    model: { id: "session" },
    modelRegistry: {
      find: () => undefined,
      complete: async (_model, context) => { calls.push(context.messages[0].content[0].text); return { content: "<title>로그인 수정</title>" }; },
    },
    ui: { setTitle() {} },
  };
  await refreshSessionTitle(pi, ctx, { lastAuto: undefined, locked: false }, { loadModels: () => [], language: () => "Korean" });
  assert.match(calls[0], /^Write the title in Korean\./);
});

test("refreshSessionTitle routes agy/* title models through AGY ACP before falling back to stock registry", async () => {
  const named = [];
  let agySeen = null;
  let stockCalls = 0;
  const pi = {
    getSessionName: () => named.at(-1),
    setSessionName: (name) => named.push(name),
    appendEntry() {},
  };
  const ctx = {
    cwd: "/tmp/repo",
    sessionManager: { getEntries: () => [userEntry("AGY 제목 생성 테스트")] },
    model: { provider: "anthropic", id: "claude-opus-5" },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      complete: async () => { stockCalls += 1; return { content: "<title>Fallback</title>" }; },
    },
    ui: { setTitle() {} },
  };
  await refreshSessionTitle(pi, ctx, { lastAuto: undefined, locked: false }, {
    loadModels: () => [{ provider: "agy", id: "main/gemini-4-neon", reasoning: "low" }],
    language: () => "Korean",
    runAgyTitle: async (opts) => {
      agySeen = opts;
      return { code: 0, stdout: "<title>AGY 자동 제목</title>" };
    },
  });
  assert.equal(stockCalls, 0);
  assert.equal(agySeen.model, "agy/main/gemini-4-neon");
  assert.equal(agySeen.tools, false);
  assert.equal(named.at(-1), "AGY 자동 제목");
});

test("resolveDefaultTitleModels returns only connected, non-disabled providers", () => {
  const xaiCodex = resolveDefaultTitleModels({ connected: new Set(["xai", "openai-codex"]) });
  assert.deepEqual(
    xaiCodex.map((r) => `${r.provider}/${r.id}`),
    ["xai/grok-4.7", "openai-codex/gpt-6-luna"],
  );
  assert.equal(xaiCodex.some((r) => r.provider === "anthropic"), false);
  assert.equal(xaiCodex.some((r) => r.provider === "opengateway"), false);

  const withCursor = resolveDefaultTitleModels({ connected: new Set(["xai", "cursor"]) });
  assert.deepEqual(withCursor.map((r) => `${r.provider}/${r.id}`), ["xai/grok-4.7"]);
  const cursorSolo = resolveDefaultTitleModels({ connected: new Set(["cursor"]) });
  assert.deepEqual(cursorSolo.map((r) => `${r.provider}/${r.id}`), ["cursor/grok-4.7"]);
});
