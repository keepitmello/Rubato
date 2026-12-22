import assert from "node:assert/strict";
import test from "node:test";
import {
  MID_CONVERSATION_EFFORT_BETA,
  MID_CONVERSATION_EFFORT_MODELS,
  appendMidConversationEffortBeta,
  createMidConversationEffort,
  isMidConversationEffortModel,
  nextEffortSessionState,
} from "../../src/mid-conversation-effort.mjs";
import { withRubatoStream } from "../../src/rubato-stream.mjs";

// 지원 목록의 현재 세대 id 는 소스가 소유한다 — 여기서 손으로 적으면 세대가 바뀔 때마다 깨진다.
const FABLE_MODEL = MID_CONVERSATION_EFFORT_MODELS[0];

const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const OAUTH_BETAS = "claude-code-20250219,oauth-2025-04-20";

function user(text) {
  return { role: "user", content: [{ type: "text", text }] };
}
function assistant(text) {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function body({ model = FABLE_MODEL, effort = "high", messages, extra } = {}) {
  return {
    model,
    max_tokens: 64,
    thinking: { type: "adaptive" },
    output_config: { effort },
    system: [{ type: "text", text: "sys" }],
    messages: messages ?? [user("hi")],
    stream: true,
    ...extra,
  };
}

function systemMark(effort) {
  return { role: "system", content: [], output_config: { effort } };
}

async function send(fetchImpl, payload, { headers = { "anthropic-beta": OAUTH_BETAS }, url = MESSAGES_URL } = {}) {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const init = { method: "POST", headers, body: raw };
  const response = await fetchImpl(url, init);
  return { init, raw, response };
}

function createHarness() {
  const seen = [];
  const effort = createMidConversationEffort();
  const fetchImpl = effort.wrapFetch(async (url, init) => {
    seen.push({ url, init });
    return new Response("{}", { status: 200 });
  }, { sessionId: "sess-1", provider: "anthropic" });
  return { seen, effort, fetchImpl };
}

test("gate pass-through is byte-identical for body and headers", async () => {
  const cases = [
    { label: "wrong model", payload: body({ model: "claude-fable-5" }) },
    { label: "sonnet", payload: body({ model: "claude-sonnet-5" }) },
    { label: "missing effort", payload: body({ extra: { output_config: { temperature: 1 } } }) },
  ];
  for (const { label, payload } of cases) {
    const { seen, fetchImpl } = createHarness();
    const headers = { "anthropic-beta": OAUTH_BETAS, "x-app": "cli" };
    const { raw, init } = await send(fetchImpl, payload, { headers });
    assert.equal(seen.length, 1, label);
    assert.equal(seen[0].init.body, raw, `${label}: body bytes`);
    assert.equal(seen[0].init.headers, init.headers, `${label}: headers reference`);
    assert.equal(seen[0].init, init, `${label}: init reference`);
  }

  const { seen, fetchImpl } = createHarness();
  const raw = JSON.stringify(body());
  const headers = { "anthropic-beta": OAUTH_BETAS };
  await fetchImpl("https://api.anthropic.com/v1/models", { method: "POST", headers, body: raw });
  assert.equal(seen[0].init.body, raw);
  assert.equal(seen[0].init.headers, headers);

  const kiro = createMidConversationEffort();
  const kiroSeen = [];
  const kiroFetch = kiro.wrapFetch(async (_url, init) => {
    kiroSeen.push(init);
    return new Response("{}");
  }, { sessionId: "s", provider: "kiro" });
  const kiroInit = { method: "POST", headers: { "anthropic-beta": OAUTH_BETAS }, body: JSON.stringify(body()) };
  await kiroFetch(MESSAGES_URL, kiroInit);
  assert.equal(kiroSeen[0], kiroInit);

  for (const provider of ["bedrock", "vertex", "google-antigravity"]) {
    const boxed = createMidConversationEffort();
    const captured = [];
    const wrap = boxed.wrapFetch(async (_url, init) => {
      captured.push(init);
      return new Response("{}");
    }, { sessionId: "s", provider });
    const init = { method: "POST", headers: { "anthropic-beta": OAUTH_BETAS }, body: JSON.stringify(body()) };
    await wrap(MESSAGES_URL, init);
    assert.equal(captured[0], init, provider);
  }
});

test("first request anchors base and leaves the body untouched", async () => {
  const { seen, effort, fetchImpl } = createHarness();
  const payload = body({ effort: "high", messages: [user("hi")] });
  const { raw } = await send(fetchImpl, payload);
  assert.equal(seen[0].init.body, raw);
  const state = effort.store.get("sess-1");
  assert.equal(state.baseEffort, "high");
  assert.deepEqual(state.marks, []);
  assert.ok(state.lineage.startsWith(`${FABLE_MODEL}\n`));
});

test("a level change marks just before the last message and freezes top-level effort", async () => {
  const { seen, effort, fetchImpl } = createHarness();
  await send(fetchImpl, body({ effort: "high", messages: [user("hi")] }));
  const second = body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again")],
  });
  const keysBefore = Object.keys(second);
  await send(fetchImpl, second);
  const sent = JSON.parse(seen[1].init.body);
  assert.equal(sent.output_config.effort, "high");
  assert.deepEqual(sent.messages, [
    user("hi"),
    assistant("yo"),
    systemMark("low"),
    user("again"),
  ]);
  assert.deepEqual(Object.keys(sent), keysBefore);
  assert.deepEqual(effort.store.get("sess-1").marks, [{ index: 2, effort: "low" }]);
  assert.equal(seen[1].init.headers["anthropic-beta"], `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}`);
});

test("subsequent requests re-emit the same marks", async () => {
  const { seen, fetchImpl } = createHarness();
  await send(fetchImpl, body({ effort: "high", messages: [user("hi")] }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again")],
  }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again"), assistant("ok"), user("third")],
  }));
  const sent = JSON.parse(seen[2].init.body);
  assert.equal(sent.output_config.effort, "high");
  assert.deepEqual(sent.messages, [
    user("hi"),
    assistant("yo"),
    systemMark("low"),
    user("again"),
    assistant("ok"),
    user("third"),
  ]);
  assert.equal(seen[2].init.headers["anthropic-beta"], `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}`);
});

test("a second change adds a second mark", async () => {
  const { seen, effort, fetchImpl } = createHarness();
  await send(fetchImpl, body({ effort: "high", messages: [user("a")] }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [user("a"), assistant("b"), user("c")],
  }));
  await send(fetchImpl, body({
    effort: "medium",
    messages: [user("a"), assistant("b"), user("c"), assistant("d"), user("e")],
  }));
  const sent = JSON.parse(seen[2].init.body);
  assert.equal(sent.output_config.effort, "high");
  assert.deepEqual(sent.messages, [
    user("a"),
    assistant("b"),
    systemMark("low"),
    user("c"),
    assistant("d"),
    systemMark("medium"),
    user("e"),
  ]);
  assert.deepEqual(effort.store.get("sess-1").marks, [
    { index: 2, effort: "low" },
    { index: 4, effort: "medium" },
  ]);
});

test("lineage change resets the base", async () => {
  const { seen, effort, fetchImpl } = createHarness();
  await send(fetchImpl, body({ effort: "high", messages: [user("hi")] }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again")],
  }));
  const compacted = body({
    effort: "low",
    messages: [user("summary"), assistant("ok"), user("next")],
  });
  const { raw } = await send(fetchImpl, compacted);
  assert.equal(seen[2].init.body, raw, "reset request is byte-identical");
  const state = effort.store.get("sess-1");
  assert.equal(state.baseEffort, "low");
  assert.deepEqual(state.marks, []);

  const { seen: modelSeen, fetchImpl: modelFetch } = createHarness();
  await send(modelFetch, body({ model: FABLE_MODEL, effort: "high", messages: [user("hi")] }));
  const switched = body({ model: "claude-opus-5", effort: "low", messages: [user("hi"), assistant("yo"), user("again")] });
  const switchedSend = await send(modelFetch, switched);
  assert.equal(modelSeen[1].init.body, switchedSend.raw);
});

test("header concat preserves existing OAuth betas", () => {
  const joined = appendMidConversationEffortBeta({ "anthropic-beta": OAUTH_BETAS, "x-app": "cli" });
  assert.equal(joined["anthropic-beta"], `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}`);
  assert.equal(joined["x-app"], "cli");
  const already = appendMidConversationEffortBeta({ "anthropic-beta": `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}` });
  assert.equal(already["anthropic-beta"], `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}`);
  const headers = new Headers({ "anthropic-beta": OAUTH_BETAS });
  const next = appendMidConversationEffortBeta(headers);
  assert.equal(next.get("anthropic-beta"), `${OAUTH_BETAS},${MID_CONVERSATION_EFFORT_BETA}`);
  assert.notEqual(next, headers);
});

test("out-of-range mark resets instead of emitting an invalid body", async () => {
  const boxed = createMidConversationEffort();
  boxed.store.set("sess-1", {
    lineage: nextEffortSessionState(undefined, {
      model: FABLE_MODEL,
      messages: [user("hi")],
      effort: "high",
    }).lineage,
    baseEffort: "high",
    marks: [{ index: 99, effort: "low" }],
  });
  const seen = [];
  const fetchImpl = boxed.wrapFetch(async (_url, init) => {
    seen.push(init);
    return new Response("{}");
  }, { sessionId: "sess-1", provider: "anthropic" });
  const payload = body({
    effort: "medium",
    messages: [user("hi"), assistant("yo")],
  });
  const { raw } = await send(fetchImpl, payload);
  assert.equal(seen[0].body, raw);
  const state = boxed.store.get("sess-1");
  assert.equal(state.baseEffort, "medium");
  assert.deepEqual(state.marks, []);
});

test("withRubatoStream wires the effort wrapper for anthropic even without cache audit", async () => {
  const seen = [];
  const boxed = createMidConversationEffort();
  const inner = (_model, _context, options) => {
    const stream = {
      async *[Symbol.asyncIterator]() {
        const first = JSON.stringify(body({ effort: "high", messages: [user("hi")] }));
        await options.fetch(MESSAGES_URL, { method: "POST", headers: { "anthropic-beta": OAUTH_BETAS }, body: first });
        const second = JSON.stringify(body({
          effort: "low",
          messages: [user("hi"), assistant("yo"), user("again")],
        }));
        await options.fetch(MESSAGES_URL, { method: "POST", headers: { "anthropic-beta": OAUTH_BETAS }, body: second });
        yield { type: "done", reason: "stop", message: { role: "assistant", content: [], stopReason: "stop" } };
      },
      result: async () => ({ role: "assistant", content: [], stopReason: "stop" }),
    };
    return stream;
  };
  const decorated = withRubatoStream(inner);
  const stream = decorated(
    { provider: "anthropic", id: FABLE_MODEL, api: "anthropic-messages" },
    { messages: [] },
    {
      env: {},
      sessionId: "wired",
      midConversationEffort: boxed,
      measurementRecorder: { startCall: () => ({ callId: "c" }), firstOutput() {}, endCall() {} },
      fetch: async (_url, init) => {
        seen.push(init.body);
        return new Response("{}", { status: 200 });
      },
    },
  );
  for await (const _event of stream) { /* drain */ }
  assert.equal(seen.length, 2);
  assert.equal(JSON.parse(seen[0]).output_config.effort, "high");
  assert.equal(JSON.parse(seen[0]).messages.some((message) => message.role === "system"), false);
  const rewritten = JSON.parse(seen[1]);
  assert.equal(rewritten.output_config.effort, "high");
  assert.deepEqual(rewritten.messages[2], systemMark("low"));
});

test("cache_control moving off messages[0] does not reset lineage", async () => {
  const { seen, effort, fetchImpl } = createHarness();
  const first = body({
    effort: "high",
    messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral", ttl: "1h" } }] }],
  });
  await send(fetchImpl, first);
  const second = body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again")],
  });
  await send(fetchImpl, second);
  const sent = JSON.parse(seen[1].init.body);
  assert.equal(sent.output_config.effort, "high");
  assert.deepEqual(sent.messages[2], systemMark("low"));
  assert.equal(effort.store.get("sess-1").baseEffort, "high");
});

test("a tool loop after an effort mark keeps the earlier messages byte-identical", async () => {
  const { seen, fetchImpl } = createHarness();
  await send(fetchImpl, body({ effort: "high", messages: [user("hi")] }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("again")],
  }));
  await send(fetchImpl, body({
    effort: "low",
    messages: [
      user("hi"),
      assistant("yo"),
      user("again"),
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "eval", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }] },
    ],
  }));
  const marked = JSON.parse(seen[1].init.body).messages;
  const looped = JSON.parse(seen[2].init.body).messages;
  assert.deepEqual(looped.slice(0, marked.length), marked);
  assert.equal(JSON.parse(seen[2].init.body).output_config.effort, "high");
});

test("a side chat starts from its parent's frozen effort and marks, then keeps its own", async () => {
  const effort = createMidConversationEffort();
  const parent = effort.wrapFetch(async () => new Response("{}"), { sessionId: "parent", provider: "anthropic" });
  const history = [user("hi"), assistant("yo"), user("again")];
  await send(parent, body({ effort: "high", messages: [user("hi")] }));
  await send(parent, body({ effort: "low", messages: history }));

  effort.inherit("side", "parent");
  const seen = [];
  const side = effort.wrapFetch(async (_url, init) => { seen.push(JSON.parse(init.body)); return new Response("{}"); },
    { sessionId: "side", provider: "anthropic" });
  await send(side, body({ effort: "low", messages: [...history, assistant("ok"), user("side question")] }));
  // The copied prefix is sent exactly as the parent sent it: base effort high, the low mark in place.
  assert.equal(seen[0].output_config.effort, "high");
  assert.deepEqual(seen[0].messages[2], systemMark("low"));

  // A change in the side chat is its own; the parent's state does not move.
  await send(side, body({ effort: "max", messages: [...history, assistant("ok"), user("side question"), assistant("a"), user("b")] }));
  assert.equal(effort.store.get("parent").marks.length, 1);
  assert.equal(effort.store.get("side").marks.length, 2);
  // A side chat that already has state is not reset by a later inherit.
  effort.inherit("side", "parent");
  assert.equal(effort.store.get("side").marks.length, 2);
});

test("account rows [sub] and [sub2] are judged on the model, not the account suffix", () => {
  for (const id of MID_CONVERSATION_EFFORT_MODELS) {
    assert.equal(isMidConversationEffortModel(`${id}-sub`), true);
    assert.equal(isMidConversationEffortModel(`${id}-sub2`), true);
  }
  assert.equal(isMidConversationEffortModel("claude-haiku-5-5"), true);
  assert.equal(isMidConversationEffortModel("claude-haiku-5-5-sub2"), true);
  assert.equal(isMidConversationEffortModel("claude-haiku-4-5"), false);
  assert.equal(isMidConversationEffortModel("claude-haiku-4-5-sub2"), false);
});

for (const [model, initial, nextEffort] of [
  ["claude-opus-5-6", "medium", "xhigh"],
  ["claude-sonnet-5-6", "low", "medium"],
]) {
  test(`${model} changes effort without rewriting the initial effort`, async () => {
    const { seen, fetchImpl } = createHarness();
    await send(fetchImpl, body({ model, effort: initial }));
    await send(fetchImpl, body({ model, effort: nextEffort, messages: [user("hi"), assistant("yo"), user("deeper")] }));
    const next = JSON.parse(seen[1].init.body);
    assert.equal(next.output_config.effort, initial);
    assert.deepEqual(next.messages[2], systemMark(nextEffort));
    assert.ok(seen[1].init.headers["anthropic-beta"].includes(MID_CONVERSATION_EFFORT_BETA));
  });
}

test("Fable 5.2 freezes effort mid-conversation like 5.1", () => {
  assert.equal(isMidConversationEffortModel("claude-fable-5-2"), true);
  assert.equal(isMidConversationEffortModel("claude-fable-5-1"), true);
});

test("Haiku 5.5 supports mid-conversation effort with adaptive thinking, but skips rewriting when thinking is disabled or between_tools", async () => {
  const { seen, fetchImpl } = createHarness();
  // Turn 1 (medium) -> Turn 2 (high) on claude-haiku-5-5 with adaptive thinking rewrites cleanly.
  await send(fetchImpl, body({ model: "claude-haiku-5-5", effort: "medium", messages: [user("hi")] }));
  await send(fetchImpl, body({ model: "claude-haiku-5-5", effort: "high", messages: [user("hi"), assistant("yo"), user("deeper")] }));
  const turn2Body = JSON.parse(seen[1].init.body);
  assert.equal(turn2Body.output_config.effort, "medium");
  assert.deepEqual(turn2Body.messages[2], systemMark("high"));
  assert.ok(seen[1].init.headers["anthropic-beta"].includes(MID_CONVERSATION_EFFORT_BETA));

  // When thinking is disabled (Haiku 5.5) or between_tools (Sonnet 5.5), Anthropic returns 400 on
  // per-message effort changes. The interceptor must leave those requests untouched.
  for (const [model, thinking] of [
    ["claude-haiku-5-5", { type: "disabled" }],
    ["claude-sonnet-5-5", { type: "between_tools" }],
  ]) {
    const disabledHarness = createHarness();
    const turn1 = body({ model, effort: "medium", messages: [user("hi")], extra: { thinking } });
    const turn2 = body({ model, effort: "low", messages: [user("hi"), assistant("yo"), user("next")], extra: { thinking } });
    await send(disabledHarness.fetchImpl, turn1);
    await send(disabledHarness.fetchImpl, turn2);
    const seenBody = JSON.parse(disabledHarness.seen[1].init.body);
    assert.equal(seenBody.output_config.effort, "low", `${model} with ${thinking.type} must not freeze/rewrite effort`);
    assert.equal(seenBody.messages.length, 3, `${model} with ${thinking.type} must not inject per-message effort system message`);
    assert.equal(disabledHarness.seen[1].init.headers["anthropic-beta"].includes(MID_CONVERSATION_EFFORT_BETA), false);
  }

  // Even if earlier turns in the same session recorded adaptive-thinking marks, a disabled-thinking
  // request must not have those marks injected.
  const beforeCount = seen.length;
  await send(fetchImpl, body({
    model: "claude-haiku-5-5",
    effort: "low",
    messages: [user("hi"), assistant("yo"), user("deeper"), assistant("done"), user("fast")],
    extra: { thinking: { type: "disabled" } },
  }));
  const disabledTurn = JSON.parse(seen[beforeCount].init.body);
  assert.equal(disabledTurn.output_config.effort, "low");
  assert.equal(disabledTurn.messages.length, 5);
  assert.equal(seen[beforeCount].init.headers["anthropic-beta"].includes(MID_CONVERSATION_EFFORT_BETA), false);
});
