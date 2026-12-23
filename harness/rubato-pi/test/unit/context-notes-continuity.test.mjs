import assert from "node:assert/strict";
import test from "node:test";
import { fakeSession, Type } from "../helpers/context-notes-fake.mjs";
import { ContextNotesController } from "../../src/context-notes/controller.mjs";
import { CHECKPOINT_NOTE, messageText, NOTE_ENTRY } from "../../src/context-notes/protocol.mjs";
import { createContextNotesTools } from "../../src/context-notes/tools.mjs";
import { evidence, exchanges, originOf, restoration } from "../../src/context-notes/continuity.mjs";

function room(t, role = "lead") {
  const f = fakeSession(t);
  const open = () => new ContextNotesController(f.pi, f.ctx, { requireEngine: false, env: { RUBATO_PI_ROLE: role } });
  let c = open();
  t.after(() => c.close());
  return {
    ...f, get c() { return c; },
    reopen() { c.close(); c = open(); },
    user: (text, extra) => f.addMessage("user", text, { rubatoOrigin: "person", rubatoAppText: null, ...extra }),
    answer: (text) => f.addMessage("assistant", text, { stopReason: "stop" }),
    send: (kind, from, text, extra) => f.append({ type: "custom_message", customType: "rubato-session-message",
      content: `envelope: ${text}`, details: { v: 1, kind, from, text, ...extra } }),
    save: (text) => c.writeNote({ path: CHECKPOINT_NOTE, text }, f.ctx),
    project: () => c.prepareContext({ messages: f.build().messages }, f.ctx).messages.map(messageText),
  };
}

for (const priorCut of [false, true]) {
  test(`live companion model switch restores immediately and survives restart (prior notes cut=${priorCut})`, async t => {
    const f = room(t, "companion");
    f.user("opening");
    if (priorCut) {
      f.save("first checkpoint");
      await f.c.manual(f.ctx);
    }
    f.project();
    f.user("correction before switching");
    f.project();
    const boundary = f.append({ type: "compaction", firstKeptEntryId: f.manager.getLeafId(), summary: "",
      details: { source: "new-window", window: 1 } });
    f.send("wake", { sessionId: "rubato", title: "Rubato", cwd: "" }, "clock");
    // No forced refresh: the notes window ID has not changed.
    const [live] = f.project();
    assert.match(live, /<rubato_restoration_v1>/);
    assert.match(live, /correction before switching/);
    assert.equal(f.c.store.branch[f.c.restorationIndex].id, boundary.id);
    f.reopen();
    assert.equal(f.project()[0], live);
  });
}

test("clock wakes and runtime notices with sender metadata have no conversation lane", t => {
  const f = room(t, "companion");
  const from = { sessionId: "rubato", title: "Rubato", cwd: "" };
  const wake = f.send("wake", from, "clock", { what: "wake" });
  const notice = f.append({ type: "custom_message", customType: "senpi-terminal:notification",
    details: { from, taskId: "not-a-conversation" }, content: "background" });
  for (const event of [wake, notice]) {
    assert.equal(exchanges([], 0, { companion: true }, event).lane, undefined);
  }
});

test("a lead's worker follow-up replaces its earlier proposal; a blank stop and a companion's report do not", t => {
  const f = room(t);
  f.user("review it");
  const initial = f.answer("waiting for worker");
  const completion = () => f.append({ type: "custom_message", customType: "rubato.task.completion",
    content: "done", details: [{ agentId: "worker" }] });
  completion();
  const latest = f.answer("worker finished, merge?");
  completion();
  const blank = f.answer("  \n\t ");
  f.user("응");
  assert.notEqual(originOf(blank), "assistant");
  for (const [receiver, expected] of [[{}, latest], [{ companion: true }, initial], [{ child: true }, initial]]) {
    const rows = evidence(f.entries, f.entries.length, receiver).text.trim().split("\n").map(JSON.parse);
    assert.equal(rows.at(-2).item_id, expected.id);
    assert.equal(rows.at(-1).text, "응");
  }
});

test("legacy T3 stripping keeps examples and intervening user prose before the terminal envelope", t => {
  const f = room(t);
  const marker = '\n\n<t3_context version="1">\n';
  const original = `example:${marker}literal\n</t3_context>\nKeep this correction.`;
  f.user(`${original}${marker}attached metadata\n</t3_context>`);
  assert.equal(JSON.parse(evidence(f.entries, f.entries.length).text).text, original);
});

test("origin filtering keeps role compatibility, verifies sender and never infers authority from text", async t => {
  const f = room(t);
  const first = f.user("human marker");
  const messenger = f.send("channel", { isUser: true, channel: "test", chatId: "X" }, "messenger marker");
  f.send("channel", { isUser: false, channel: "test", chatId: "X" }, "external marker");
  const parent = f.send("create", { sessionId: "parent" }, "brief marker");
  const update = f.send("message", { sessionId: "parent" }, "new assignment marker");
  f.send("message", { sessionId: "other" }, "report marker");
  f.send("notice", { sessionId: "parent" }, "report marker");
  f.send("wake", {}, "runtime marker");
  f.addMessage("user", "legacy marker");
  f.addMessage("user", "restart marker", { rubatoOrigin: "restart", rubatoAppText: "not an instruction" });
  f.append({ type: "custom_message", customType: "senpi-terminal:notification", content: "rubatoOrigin=person" });
  f.c.refresh(f.ctx);
  const list = (opts) => f.c.store.listItems({ recent_first: false, ...opts }).items;
  assert.equal(list({ role: "user" }).length, 11);
  assert.deepEqual(list({ origin: "instructions" }).map(row => row.item_id), [first, messenger, parent, update].map(e => e.id));
  assert.equal(list({ origin: "runtime" }).length, 3);
  assert.equal(list({ origin: "agent" }).length, 2);
  assert.equal(list({ origin: "external" }).length, 1);
  assert.equal(list({ origin: "unknown" }).length, 1);
  assert.equal(f.c.store.listItems({ query: "marker", origin: "instructions" }, true).items.length, 4);
  assert.equal(originOf(parent, { companion: true }), "agent");
  assert.equal(originOf(f.addMessage("user", "parent brief", { rubatoAppText: null }), { child: true }), "delegated");
  const old = f.c.window.windowId;
  f.save("free prose");
  await f.c.manual(f.ctx);
  const tool = createContextNotesTools(() => f.c, Type, () => true).find(x => x.name === "history_read_item");
  const result = await tool.execute("r", { item_id: first.id }, undefined, undefined, f.ctx);
  assert.equal(JSON.parse(result.content[0].text).window_id, old);
  assert.throws(() => f.c.store.readItem({ item_id: first.id, window_id: f.c.window.windowId }), new RegExp(old));
  f.rewind(first.id);
  f.c.refresh(f.ctx);
  assert.throws(() => f.c.store.readItem({ item_id: messenger.id }), /현재 대화 가지/);
});

test("one-hop pairing ignores plumbing and progress, respects explicit reply and lane, counts Unicode", t => {
  const f = room(t, "companion");
  const chat = (chatId, text, extra) => f.send("channel", { channel: "telegram", chatId, isUser: true }, text, extra);
  chat("A", "question");
  f.append({ type: "custom_message", customType: "senpi-terminal:notification", content: "terminal noise" });
  const proposal = f.answer([{ type: "thinking", thinking: "hidden" }, { type: "text", text: "progress" },
    { type: "toolCall", name: "file" }, { type: "text", text: "🐈".repeat(650) }]);
  chat("B", "응");
  f.answer("different lane");
  f.send("wake", {}, "clock");
  f.answer("wake response");
  chat("A", "😀".repeat(40));
  chat("B", "long".repeat(30), { replyToItemId: proposal.id });
  chat("A", "long".repeat(30), { replyToItemId: proposal.id });
  const { text } = evidence(f.entries, f.entries.length, { companion: true });
  const lines = text.trim().split("\n").map(JSON.parse);
  assert.equal(lines[1].text, "응");
  const paired = lines.filter(x => x.origin === "preceding assistant");
  assert.equal(paired.length, 2);
  assert.ok(paired.every(x => x.item_id === proposal.id && x.truncated && x.length === 650 && [...x.text].length === 600));
  assert.doesNotMatch(text, /hidden|terminal noise|wake response|progress|different lane|approved/);
});

test("legacy app attachments do not turn provider metadata into a human request", t => {
  const f = room(t);
  const wrapped = '  app words  \n\n<t3_context version="1">\nmetadata\n</t3_context>\n\n[Attached image "photo" is saved at: path]';
  f.user(wrapped);
  f.user(wrapped, { rubatoAppText: "original user text" });
  const { text } = evidence(f.entries, f.entries.length);
  assert.deepEqual(text.trim().split("\n").map(line => JSON.parse(line).text), ["  app words  ", "original user text"]);
});

for (const reason of ["manual", "tool", "budget", "hard"]) {
  test(`${reason} cut: the checkpoint and evidence are projected once, stable through retry and restart`, async t => {
    const f = room(t);
    f.user("earliest requirement");
    if (reason !== "hard") f.save("no prescribed format 🍋");
    if (reason === "manual") await f.c.manual(f.ctx);
    if (reason === "tool") { f.c.requestWindow(f.ctx); await f.c.turnEnd({}, f.ctx); }
    if (reason === "budget") {
      f.ctx.getContextUsage = () => ({ tokens: f.ctx.model.contextWindow * 0.91 });
      await f.c.turnEnd({}, f.ctx);
      f.ctx.getContextUsage = () => ({ tokens: 0 });
    }
    if (reason === "hard") await f.c.rescue(f.ctx, f.c.usage(), "overflow");
    assert.equal(f.entries.findLast(e => e.type === "compaction")?.details.reason, reason);
    const [first] = f.project();
    assert.equal(first.split("earliest requirement").length, 2);
    assert.match(first, reason === "hard" ? /No verified fresh checkpoint/ : /no prescribed format 🍋/);
    assert.equal(f.project()[0], first);
    const projected = f.c.prepareContext({ messages: f.build().messages }, f.ctx);
    assert.deepEqual(f.c.prepareContext(projected, f.ctx), projected);
    f.user("new message");
    f.save("new revision");
    f.reopen();
    assert.equal(f.project()[0], first);
    assert.equal(f.c.store.listItems({ query: "<rubato_restoration_v1>" }, true).items.length, 0);
    assert.equal(f.c.store.listItems({ origin: "human" }).items.length, 2);
  });
}

test("saveOnly followed by cold return pairs the short new input with the old proposal, not the save ack", async t => {
  const f = room(t);
  f.user("original question");
  f.answer("consider this proposal");
  await f.c.saveCheckpoint(f.ctx);
  f.append({ type: "custom_message", ...f.sent[0][0] });
  f.save("state");
  f.answer("checkpoint acknowledged");
  await f.c.turnEnd({}, f.ctx);
  assert.equal((await f.c.rollOnReturn(f.ctx)).applied, true);
  f.user("그걸로 해");
  const [packet, trigger] = f.project();
  assert.match(packet, /consider this proposal/);
  assert.doesNotMatch(packet, /그걸로 해|checkpoint acknowledged/);
  assert.match(trigger, /그걸로 해/);
  assert.equal(f.sent.length, 1);
});

test("first projection is bound to the committed revision, not the latest note or later live inputs", async t => {
  const f = room(t);
  f.user("standing requirement");
  f.save("old but committed");
  await f.c.manual(f.ctx);
  f.save("next-window note");
  const [packet] = f.project();
  assert.match(packet, /old but committed/);
  assert.doesNotMatch(packet, /next-window note/);
  f.user("new condition");
  await f.c.rescue(f.ctx, f.c.usage(), "overflow");
  const [hard] = f.project();
  assert.match(hard, /No verified fresh checkpoint/);
  assert.match(hard, /new condition/);
  assert.match(hard, /next-window note/);
  assert.doesNotMatch(hard, /old but committed/);
});

for (const saveOnly of [true, false]) {
  test(`checkpoint prompt forecasts the actual missing range only on overflow, saveOnly=${saveOnly}`, t => {
    const short = room(t);
    short.user("short");
    short.c.refresh(short.ctx);
    short.c.requestCheckpoint({ saveOnly });
    assert.doesNotMatch(short.sent[0][0].content, /일부 생략/);
    const f = room(t);
    for (let i = 0; i < 25; i++) f.user(`${i}:` + "🍋".repeat(900));
    f.c.refresh(f.ctx);
    f.c.requestCheckpoint({ saveOnly });
    const { text, partial } = evidence(f.entries, f.entries.length);
    assert.ok([...text].length <= 16_000);
    assert.match(text, /how work began/);
    assert.match(text, /"text":"0:/);
    assert.match(text, /"text":"24:/);
    assert.ok(partial.length > 0);
    for (const row of partial) {
      const preview = text.split("\n").find(line => line.includes(`"${row.item_id}"`));
      assert.equal(JSON.parse(preview).length, [...row.text].length);
      assert.equal([...JSON.parse(preview).preview].length, 90);
    }
    const prompt = f.sent[0][0].content;
    assert.ok(prompt.includes(`item_id=${partial[0].item_id} ~ ${partial.at(-1).item_id}`));
    assert.match(prompt, /완료 기준/);
    assert.match(prompt, /마지막 확인 시각/);
  });
}

test("companion spans prior windows, selects the triggering lane, keeps external and agent evidence distinct", t => {
  const f = room(t, "companion");
  const from = { channel: "telegram", chatId: "older", isUser: false };
  f.send("channel", from, "earlier external exchange");
  f.send("message", { sessionId: "worker" }, "related report");
  f.append({ type: "compaction", details: {} });
  f.append({ type: "compaction", details: {} });
  for (let i = 0; i < 45; i++) f.user(`input ${i}:` + "x".repeat(800));
  const end = f.entries.length;
  const select = trigger => evidence(f.entries, end, { companion: true }, trigger).text;
  const wake = select(f.send("wake", {}, "wake"));
  assert.doesNotMatch(wake, /earlier external|related report|input 0:/);
  const lane = select(f.send("channel", from, "current message"));
  assert.match(lane, /"origin":"external".*earlier external exchange/);
  assert.match(lane, /input 44:/);
  assert.doesNotMatch(lane, /current message|related report/);
  assert.match(select(f.send("notice", { sessionId: "worker" }, "ready")), /"origin":"agent".*related report/);
});

test("very large inputs and notes retain bounded Unicode excerpts and exact revision pointers", t => {
  const f = room(t);
  for (let i = 0; i < 100; i++) f.user("🍋\n\"".repeat(500));
  const { text } = evidence(f.entries, f.entries.length);
  assert.ok([...text].length <= 16_000);
  assert.match(text, /[1-9]\d* omitted/);
  const saved = f.append({ type: "custom", customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: "🐈".repeat(16_002) } });
  f.append({ type: "compaction", details: { checkpointEntryId: saved.id } });
  const packet = restoration(f.entries, f.entries.length - 1, {});
  assert.ok(packet.includes(saved.timestamp));
  assert.match(packet, /Truncated at 16000\/16002; notes_read_file path=now.md offset_chars=16000/);
  assert.ok(packet.isWellFormed());
});
