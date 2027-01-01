import assert from "node:assert/strict";
import test from "node:test";
import { fakeSession } from "../helpers/context-notes-fake.mjs";
import { ContextNotesController, IN_FLIGHT_CONTEXT_USAGE } from "../../src/context-notes/controller.mjs";
import { contextNotesConfig } from "../../src/context-notes/config.mjs";
import { CHECKPOINT_NOTE, messageText } from "../../src/context-notes/protocol.mjs";
import { BYTE_NUDGE_TEXT } from "../../src/context-notes/reminder.mjs";
import { ANTHROPIC_SERVER_COMPACTION_MODEL_IDS } from "../../src/context-budget.mjs";
import { requestByteSize, assertRequestWireBytes, REQUEST_BYTE_WARNING, REQUEST_BYTE_CHECKPOINT,
  REQUEST_BYTE_LIMIT, REQUEST_WIRE_BYTE_LIMIT, REQUEST_BYTE_REFUSAL } from "../../src/context-notes/request-budget.mjs";

const image = (bytes) => ({ type: "image", data: Buffer.alloc(bytes, 7).toString("base64"), mimeType: "image/png" });
function setup(t) {
  const f = fakeSession(t);
  // Claude keeps its token compaction strategy; bytes must work even at low token usage.
  f.ctx.model = { provider: "anthropic", api: "anthropic-messages", id: ANTHROPIC_SERVER_COMPACTION_MODEL_IDS[0], contextWindow: 1000000 };
  f.ctx.getContextUsage = () => ({ tokens: 100 });
  f.addMessage("user", "Inspect the screenshots, then continue.");
  const noCompiler = { loadModels: async () => [], runAgyTurn: async () => ({ code: 1, stdout: "" }) };
  const c = new ContextNotesController(f.pi, f.ctx, { requireEngine: false, config: contextNotesConfig({}), handoffOptions: noCompiler });
  t.after(() => c.close());
  return { ...f, c };
}
const prepare = (f) => f.c.prepareContext({ messages: f.build().messages }, f.ctx).messages;

test("media headroom follows the active window, not the physical maximum or a previous request", t => {
  const f = setup(t);
  f.ctx.model = { api: "openai-codex-responses", provider: "openai-codex", id: "gpt-6.3-astra", contextWindow: 272000 };
  prepare(f);
  const gate = globalThis[Symbol.for("rubato.history-notes.sessions.v1")].get(f.manager.getSessionId());
  const before = gate.mediaBudget();
  assert.equal(before.remaining, f.c.usage().remaining);
  assert.equal(before.remainingBytes, REQUEST_BYTE_CHECKPOINT - f.c.usage().requestBytes);
  f.addMessage("user", [image(1024)]);
  prepare(f);
  assert.ok(gate.mediaBudget().remainingBytes < before.remainingBytes);
  f.ctx.model = { api: "rubato-ordinary-acp", provider: "agy", id: "gemini", contextWindow: 1048576 };
  f.manager[IN_FLIGHT_CONTEXT_USAGE] = () => ({ liveUsed: 5000, deltaTokens: 200 });
  prepare(f);
  assert.deepEqual(gate.mediaBudget(), { remaining: f.c.usage().remaining });
});

for (const api of ["rubato-ordinary-acp", "rubato-companion-acp", "rubato-scheduled-acp-test"]) {
  test(`${api}: delivered clips stay in history and token usage but do not force a new window`, async t => {
    const f = setup(t);
    f.ctx.model = { api, provider: "agy", id: "gemini", contextWindow: 1048576 };
    f.ctx.getContextUsage = () => ({ tokens: 378746 });
    f.addMessage("assistant", "Reviewed the three clips.");
    const media = image(8 * 1024 * 1024);
    for (let i = 0; i < 3; i++) f.addMessage("toolResult", [media], { toolCallId: `clip-${i}`, toolName: "read" });
    f.manager[IN_FLIGHT_CONTEXT_USAGE] = () => ({ deltaTokens: 500, deltaBytes: REQUEST_BYTE_LIMIT });
    prepare(f);
    assert.equal(f.c.usage().tokens, 379246);
    delete f.manager[IN_FLIGHT_CONTEXT_USAGE];
    await f.c.turnEnd({}, f.ctx);
    assert.equal(f.sent.length, 0);
    assert.equal(f.c.window.number, 0);
    f.addMessage("user", "What happened in the second clip?");
    const next = prepare(f);
    assert.equal(next.filter(m => m.role === "toolResult" && m.content[0].data === media.data).length, 3);
    assert.ok(!next.some(m => messageText(m) === BYTE_NUDGE_TEXT));
    assert.ok(f.c.usage().requestBytes < REQUEST_BYTE_WARNING);
    f.addMessage("user", [media, media, media]);
    assert.throws(() => prepare(f), new RegExp(REQUEST_BYTE_REFUSAL));
  });
}

test("image additions and text growth preserve every previously prepared block, including beyond the old image cap", (t) => {
  const f = setup(t);
  f.addMessage("user", [image(9 * 1024 * 1024)]);
  const before = prepare(f);
  f.addMessage("user", [image(8 * 1024 * 1024)]);
  const afterImage = prepare(f);
  assert.deepEqual(afterImage.slice(0, before.length), before);
  f.addMessage("user", "text".repeat(10000));
  const afterText = prepare(f);
  assert.deepEqual(afterText.slice(0, afterImage.length), afterImage);
  assert.deepEqual(prepare(f), afterText, "repeated preparation is identical");
  assert.equal(afterText.flatMap((m) => m.content ?? []).filter((p) => p.type === "image").length, 2);
});

test("byte warning is early, anchored once and identical after text growth and controller restart", (t) => {
  const f = setup(t);
  f.addMessage("user", "x".repeat(REQUEST_BYTE_WARNING));
  const before = prepare(f);
  assert.ok(before.some((m) => messageText(m) === BYTE_NUDGE_TEXT));
  assert.ok(f.c.usage().requestBytes < REQUEST_BYTE_CHECKPOINT);
  assert.equal(f.c.usage().target, undefined, "Claude's token compaction stays server-owned");
  f.addMessage("user", "next");
  const after = prepare(f);
  assert.deepEqual(after.slice(0, before.length), before);
  f.c.close();
  f.c = new ContextNotesController(f.pi, f.ctx, { requireEngine: false, config: contextNotesConfig({}) });
  t.after(() => f.c.close());
  assert.deepEqual(prepare(f), after);
  assert.equal(f.c.store.diagnostics().filter((e) => e.event === "byte_nudge_recorded").length, 1);
});

test("serialized measurement counts escaped system prompt and active tool definitions", (t) => {
  const f = setup(t);
  const prompt = "\u0000".repeat(100);
  const tools = [{ name: "large", description: "\u0001".repeat(200), parameters: { type: "object" } }];
  f.ctx.getSystemPrompt = () => prompt;
  f.pi.getAllTools = () => tools;
  f.pi.getActiveTools = () => ["large"];
  f.c.refresh(f.ctx, true);
  assert.equal(f.c.usage([]).fixedBytes, requestByteSize([], prompt, tools));
  assert.ok(f.c.usage([]).fixedBytes > prompt.length + JSON.stringify(tools).length);
});

test("byte checkpoint line requests one checkpoint turn despite low Claude token usage", async (t) => {
  const f = setup(t);
  f.addMessage("user", "x".repeat(REQUEST_BYTE_CHECKPOINT));
  prepare(f);
  await f.c.turnEnd({}, f.ctx);
  await f.c.turnEnd({}, f.ctx);
  assert.equal(f.sent.filter(([m]) => m.customType === "rubato-context-checkpoint-request").length, 1);
  f.c.writeNote({ path: CHECKPOINT_NOTE, text: "Goal: inspect screenshots. Next: continue. Original references in history." }, f.ctx);
  await f.c.turnEnd({}, f.ctx);
  assert.equal(f.c.window.number, 1);
});

test("one oversized paired tool result refuses without projection, then explicitly rolls and preserves images/history/notes", async (t) => {
  const f = setup(t);
  f.c.writeNote({ path: "now.md", text: "Inspect screenshots; continue after reading the result." }, f.ctx);
  f.addMessage("assistant", [{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "synthetic.png" } }],
    { stopReason: "toolUse" });
  const original = f.addMessage("toolResult", Array.from({ length: 10 }, () => image(2_300_000)),
    { toolName: "read", toolCallId: "read-1" });
  const old = f.c.window.windowId;
  const snapshot = JSON.stringify(f.build().messages);
  assert.throws(() => prepare(f), new RegExp(REQUEST_BYTE_REFUSAL));
  assert.equal(JSON.stringify(f.build().messages), snapshot, "no retroactive edits or missing results");
  await f.c.turnEnd({ message: { stopReason: "error" } }, f.ctx);
  assert.equal(f.c.window.number, 1);
  assert.equal(f.sent.at(-1)[0].customType, "rubato-context-continue");
  const read = f.c.store.readImage({ window_id: old, item_id: original.id });
  assert.ok(read.data, "the archived original image remains retrievable");
  assert.equal(f.c.store.noteText("now.md"), "Inspect screenshots; continue after reading the result.");
  assert.doesNotThrow(() => prepare(f));
});

test("oversized fixed instructions stop rather than looping through empty contexts", async (t) => {
  const f = setup(t);
  f.ctx.getSystemPrompt = () => "x".repeat(REQUEST_BYTE_CHECKPOINT - 1000);
  f.c.refresh(f.ctx, true);
  assert.throws(() => prepare(f), /프롬프트/);
  await f.c.turnEnd({ message: { stopReason: "error" } }, f.ctx);
  assert.equal(f.c.window.number, 0);
  assert.equal(f.sent.length, 0);
});

test("wire overflow is refused before send and repeated fresh-window overflow cannot loop", async (t) => {
  assert.doesNotThrow(() => assertRequestWireBytes({ x: "small" }));
  const payload = { x: "\u0000".repeat(Math.ceil(REQUEST_WIRE_BYTE_LIMIT / 6)) };
  assert.throws(() => assertRequestWireBytes(payload), new RegExp(REQUEST_BYTE_REFUSAL));
  const f = setup(t);
  const error = { message: { stopReason: "error", errorMessage: `${REQUEST_BYTE_REFUSAL} synthetic wire overflow` } };
  await f.c.turnEnd(error, f.ctx);
  assert.equal(f.c.window.number, 1);
  await f.c.turnEnd(error, f.ctx);
  assert.equal(f.c.window.number, 1);
  assert.match(f.c.paused, /반복/);
});

test("request bytes equal the serialized request, and a part shared by later copies is serialized once", () => {
  let serialized = 0;
  const shared = { type: "image", data: "QUJD".repeat(1000), mimeType: "image/png", toJSON() { serialized += 1; const { toJSON, ...rest } = this; return rest; } };
  const messages = [
    { role: "user", content: "plain \u0000 \"quoted\" 한글", timestamp: 1 },
    { role: "user", content: [{ type: "text", text: "a\nb" }, shared], timestamp: 2, __piSessionContextEntryId: "e1" },
    { role: "assistant", content: [], usage: { input: 1 } },
    { role: "toolResult", toolCallId: "t", content: [{ type: "text", text: "😀" }, undefined, null, "bare"], skipped: undefined },
    null,
  ];
  const prompt = "sys\u0001";
  const tools = [{ name: "x", description: "d", parameters: { type: "object" } }];
  const exact = (list) => Buffer.byteLength(JSON.stringify({ messages: list, systemPrompt: prompt, tools }));
  assert.equal(requestByteSize(messages, prompt, tools), exact(messages));
  assert.equal(requestByteSize([], prompt, tools), exact([]));
  const before = serialized;
  // A request copies the envelope to annotate it and keeps the parts.
  const annotated = messages.map((m) => m && Array.isArray(m.content) ? { ...m, content: [...m.content, { type: "text", text: "[history]" }] } : m);
  assert.equal(requestByteSize(annotated, prompt, tools), exact(annotated));
  requestByteSize(annotated, prompt, tools);
  assert.equal(serialized - before, 1, "only the exact check serialized the shared part again");
});
