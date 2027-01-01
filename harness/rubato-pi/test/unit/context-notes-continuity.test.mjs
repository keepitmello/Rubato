import assert from "node:assert/strict";
import test from "node:test";
import { fakeSession, Type } from "../helpers/context-notes-fake.mjs";
import { ContextNotesController } from "../../src/context-notes/controller.mjs";
import { CHECKPOINT_NOTE, USER_HISTORY_NOTE, decodeBootstrap, messageText, NOTE_ENTRY } from "../../src/context-notes/protocol.mjs";
import { CONTEXT_NOTES_TOOL_NAMES, createContextNotesTools } from "../../src/context-notes/tools.mjs";
import { COMPANION_USER_NOTE_LIMIT, ORDINARY_USER_NOTE_LIMIT, evidence, exchanges, originOf, userHistoryNote } from "../../src/context-notes/continuity.mjs";

function room(t, role = "lead") {
  const f = fakeSession(t);
  const open = () => new ContextNotesController(f.pi, f.ctx, { requireEngine: false, env: { RUBATO_PI_ROLE: role },
    handoffOptions: { loadModels: async () => [], runAgyTurn: async () => ({ code: 1, stdout: "" }) } });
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
    assert.doesNotMatch(live, /<rubato_restoration_v1>/);
    assert.doesNotMatch(live, /correction before switching/);
    const boot = decodeBootstrap(live);
    assert.match(boot.hint, /"handoff\.md"/);
    assert.doesNotMatch(boot.hint, /"user\.md"/);
    if (priorCut) assert.match(boot.hint, /notes_read_file/);
    assert.match(boot.hint, /session_search/);
    assert.match(boot.hint, /session_read/);
    assert.equal(f.c.store.branch[f.c.restorationIndex].id, boundary.id);
    const userMd = f.c.store.noteRead({ path: USER_HISTORY_NOTE });
    assert.match(userMd.text, /correction before switching/);
    f.reopen();
    assert.equal(f.project()[0], live);
    assert.equal(f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text, userMd.text);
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
  const tools = createContextNotesTools(() => f.c, Type, () => true);
  for (const retired of ["history_list_windows", "history_list_items", "history_search_contents", "history_read_item"]) {
    assert.equal(tools.some(x => x.name === retired), false, `${retired} is retired`);
    assert.equal(CONTEXT_NOTES_TOOL_NAMES.includes(retired), false, `${retired} is removed from CONTEXT_NOTES_TOOL_NAMES`);
  }
  assert.equal(f.c.store.readItem({ item_id: first.id }).window_id, old);
  assert.throws(() => f.c.store.readItem({ item_id: first.id, window_id: f.c.window.windowId }), new RegExp(old));
  f.rewind(first.id);
  f.c.refresh(f.ctx);
  assert.throws(() => f.c.store.readItem({ item_id: messenger.id }), /현재 대화 가지/);
  assert.equal(f.c.store.noteText(USER_HISTORY_NOTE), undefined, "rewinding back to window 0 removes virtual user.md");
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
  test(`${reason} cut: lean bootstrap points to handoff.md without mandatory user.md, stable through retry and restart`, async t => {
    const f = room(t);
    f.user("earliest requirement");
    assert.equal(f.c.store.noteText(USER_HISTORY_NOTE), undefined, "user.md does not exist before rollover");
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
    assert.doesNotMatch(first, /<rubato_restoration_v1>/);
    assert.doesNotMatch(first, /earliest requirement/);
    assert.doesNotMatch(first, /no prescribed format 🍋/);
    const boot = decodeBootstrap(first);
    assert.match(boot.hint, /"handoff\.md"/);
    assert.doesNotMatch(boot.hint, /"user\.md"/);
    if (reason === "hard") {
      assert.match(boot.hint, /No "handoff\.md" handoff note was saved before rollover/);
      assert.doesNotMatch(boot.hint, /read "handoff\.md"/);
    } else {
      assert.match(boot.hint, /notes_read_file/);
      assert.match(boot.hint, /read "handoff\.md" with notes_read_file/);
    }
    const userMd = f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text;
    assert.match(userMd, /earliest requirement/);
    if (reason === "hard") assert.match(userMd, /No verified fresh checkpoint/);
    else assert.equal(f.c.store.noteRead({ path: CHECKPOINT_NOTE }).text, "no prescribed format 🍋");
    assert.equal(f.project()[0], first);
    const projected = f.c.prepareContext({ messages: f.build().messages }, f.ctx);
    assert.deepEqual(f.c.prepareContext(projected, f.ctx), projected);
    f.user("new message");
    f.save("new revision");
    f.reopen();
    assert.equal(f.project()[0], first);
    assert.equal(f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text, userMd);
    assert.equal(f.c.store.listItems({ origin: "human" }).items.length, 2);
  });
}

test("user.md virtual note supports list, line/char paging, search, and rejects write/append", async t => {
  const f = room(t);
  f.user("first alpha requirement");
  f.user("second beta detail");
  f.save("working state");
  await f.c.manual(f.ctx);
  const tools = Object.fromEntries(createContextNotesTools(() => f.c, Type, () => true).map(x => [x.name, x]));
  const call = async (name, params) => JSON.parse((await tools[name].execute("id", params, undefined, undefined, f.ctx)).content[0].text);
  const listed = await call("notes_list_files_by_prefix", {});
  const userEntry = listed.files.find(file => file.path === USER_HISTORY_NOTE);
  assert.ok(userEntry, "user.md appears in notes_list_files_by_prefix");
  assert.equal(userEntry.read_only, true);
  const full = await call("notes_read_file", { path: USER_HISTORY_NOTE });
  assert.match(full.text, /first alpha requirement/);
  assert.match(full.text, /second beta detail/);
  const tail = await call("notes_read_file", { path: USER_HISTORY_NOTE, start_line: -1, stop_line: -1 });
  assert.match(tail.text, /second beta detail/);
  const paged = await call("notes_read_file", { path: USER_HISTORY_NOTE, offset_chars: 0, limit_chars: 25 });
  assert.equal(paged.truncated, true);
  assert.equal(paged.next_offset_chars, 25);
  const searched = await call("notes_search_contents", { query: "beta detail" });
  assert.ok(searched.files.some(file => file.path === USER_HISTORY_NOTE));
  await assert.rejects(() => tools.notes_write_file.execute("w1", { path: USER_HISTORY_NOTE, text: "override" }, undefined, undefined, f.ctx),
    /읽기 전용.*handoff\.md/);
  await assert.rejects(() => tools.notes_append_to_file.execute("a1", { path: USER_HISTORY_NOTE, text: "more" }, undefined, undefined, f.ctx),
    /읽기 전용.*handoff\.md/);
});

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
  assert.doesNotMatch(packet, /consider this proposal/);
  assert.doesNotMatch(packet, /그걸로 해|checkpoint acknowledged/);
  assert.match(trigger, /그걸로 해/);
  const userMd = f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text;
  assert.match(userMd, /consider this proposal/);
  assert.doesNotMatch(userMd, /그걸로 해|checkpoint acknowledged/);
  assert.equal(f.sent.length, 1);
});

test("user.md reflects prior exchanges before rollover and updates cleanly on the next rollover", async t => {
  const f = room(t);
  f.user("standing requirement");
  f.save("old but committed");
  await f.c.manual(f.ctx);
  f.save("next-window note");
  const [packet] = f.project();
  assert.match(decodeBootstrap(packet).hint, /"handoff\.md"/);
  assert.doesNotMatch(decodeBootstrap(packet).hint, /"user\.md"/);
  assert.match(f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text, /standing requirement/);
  assert.equal(f.c.store.noteRead({ path: CHECKPOINT_NOTE }).text, "next-window note");
  f.user("new condition");
  await f.c.rescue(f.ctx, f.c.usage(), "overflow");
  const [hard] = f.project();
  assert.match(decodeBootstrap(hard).hint, /No fresh handoff/);
  const hardUserMd = f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text;
  assert.match(hardUserMd, /No verified fresh checkpoint/);
  assert.match(hardUserMd, /new condition/);
});

for (const saveOnly of [true, false]) {
  test(`checkpoint prompt forecasts the actual missing range only on overflow, saveOnly=${saveOnly}`, t => {
    const short = room(t);
    short.user("short");
    short.c.refresh(short.ctx);
    short.c.requestCheckpoint({ saveOnly });
    assert.doesNotMatch(short.sent[0][0].content, /일부 생략/);
    const f = room(t);
    f.ctx.getContextUsage = () => ({ tokens: 1000 });
    for (let i = 0; i < 250; i++) f.user(`${i}:` + "🍋".repeat(900));
    f.c.refresh(f.ctx);
    f.c.requestCheckpoint({ saveOnly });
    const { text, partial } = evidence(f.entries, f.entries.length);
    assert.ok([...text].length <= ORDINARY_USER_NOTE_LIMIT);
    assert.match(text, /how work began/);
    assert.match(text, /"text":"0:/);
    assert.match(text, /"text":"249:/);
    assert.ok(partial.length > 0);
    let previewCount = 0;
    for (const row of partial) {
      const preview = text.split("\n").find(line => line.includes(`"${row.item_id}"`));
      if (!preview) continue;
      previewCount += 1;
      assert.equal(JSON.parse(preview).length, [...row.text].length);
      assert.equal([...JSON.parse(preview).preview].length, 90);
    }
    assert.ok(previewCount > 0);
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
  for (let i = 0; i < 70; i++) f.user(`input ${i}:` + "x".repeat(800));
  const end = f.entries.length;
  const select = trigger => evidence(f.entries, end, { companion: true }, trigger).text;
  const wake = select(f.send("wake", {}, "wake"));
  assert.ok([...wake].length <= COMPANION_USER_NOTE_LIMIT, "companion user.md stays cleanly bounded");
  assert.doesNotMatch(wake, /earlier external|related report|input 0:/);
  const lane = select(f.send("channel", from, "current message"));
  assert.match(lane, /"origin":"external".*earlier external exchange/);
  assert.match(lane, /input 69:/);
  assert.doesNotMatch(lane, /current message|related report/);
  assert.match(select(f.send("notice", { sessionId: "worker" }, "ready")), /"origin":"agent".*related report/);
});

test("ordinary threads keep generous full history while extreme inputs retain bounded Unicode excerpts", t => {
  const f = room(t);
  for (let i = 0; i < 30; i++) f.user(`turn-${i}:` + "가".repeat(900));
  const generous = evidence(f.entries, f.entries.length);
  assert.equal(generous.partial.length, 0, "30K+ ordinary thread is kept intact without chopping");
  for (let i = 0; i < 200; i++) f.user("🍋\n\"".repeat(500));
  const { text } = evidence(f.entries, f.entries.length);
  assert.ok([...text].length <= ORDINARY_USER_NOTE_LIMIT);
  assert.match(text, /[1-9]\d* omitted/);
  assert.match(text, /session_search \/ session_read \(sessionId="current"\)/);
  const saved = f.append({ type: "custom", customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: "🐈".repeat(100) } });
  f.append({ type: "compaction", details: { checkpointEntryId: saved.id } });
  const packet = userHistoryNote(f.entries, f.entries.length - 1, {});
  assert.match(packet, /# Prior conversation exchanges/);
  assert.ok(packet.isWellFormed());
});

test("hint accuracy: missing handoff.md, stale handoff.md hard cut, and legacy now.md fallback without mandatory user.md", async t => {
  // 1. Companion new-window without handoff.md states handoff.md does not exist yet and does not instruct reading user.md.
  const comp = room(t, "companion");
  comp.user("companion first exchange");
  comp.append({ type: "compaction", firstKeptEntryId: comp.entries.at(-1).id, summary: "", details: { source: "new-window" } });
  comp.c.refresh(comp.ctx);
  const compHint = comp.c.store.hint({ companionNewWindow: true });
  assert.match(compHint, /No "handoff\.md" handoff note exists yet/);
  assert.doesNotMatch(compHint, /read "handoff\.md"/);
  assert.doesNotMatch(compHint, /"user\.md"/);
  const compUserMd = comp.c.store.noteRead({ path: USER_HISTORY_NOTE }).text;
  assert.match(compUserMd, /No handoff\.md working note was saved before this window switch/);
  assert.match(compUserMd, /companion first exchange/);

  // 2. Hard cut with an existing stale handoff.md distinguishes stale from missing and never forces user.md.
  const stale = room(t);
  stale.user("initial task");
  stale.save("earlier working state");
  stale.user("newer work after note");
  await stale.c.rescue(stale.ctx, stale.c.usage(), "overflow");
  const [staleFirst] = stale.project();
  const staleBoot = decodeBootstrap(staleFirst);
  assert.match(staleBoot.hint, /No fresh handoff was compiled in "handoff\.md" before rollover/);
  assert.match(staleBoot.hint, /read the earlier "handoff\.md"/);
  assert.doesNotMatch(staleBoot.hint, /"user\.md"/);

  // 3. Window 2 rollover omits user.md and advertises handoff.md.
  const multi = room(t);
  multi.user("window zero alpha");
  multi.save("w0 state");
  await multi.c.manual(multi.ctx);
  multi.user("window one beta with much more text ".repeat(10));
  multi.save("w1 state");
  await multi.c.manual(multi.ctx);
  const [w2First] = multi.project();
  const w2Boot = decodeBootstrap(w2First);
  assert.match(w2Boot.hint, /- "handoff\.md"/);
  assert.doesNotMatch(w2Boot.hint, /"user\.md"/);

  // 4. Legacy now.md without handoff.md is advertised cleanly for migration.
  const legacy = room(t);
  legacy.user("legacy task");
  legacy.append({ type: "custom", customType: NOTE_ENTRY, data: { path: "now.md", text: "legacy note", windowId: legacy.c.window.windowId } });
  await legacy.c.rescue(legacy.ctx, legacy.c.usage(), "overflow");
  const legacyBoot = decodeBootstrap(legacy.project()[0]);
  assert.match(legacyBoot.hint, /legacy "now\.md"/);
  assert.doesNotMatch(legacyBoot.hint, /"user\.md"/);
});

test("legacy user-created user.md is preserved at legacy/user.md without colliding with virtual user.md", async t => {
  const f = room(t);
  f.user("first request");
  f.append({ type: "custom", customType: NOTE_ENTRY, data: { path: USER_HISTORY_NOTE, text: "my legacy user note", windowId: f.c.window.windowId } });
  f.save("checkpoint state");
  f.c.refresh(f.ctx);
  // Before rollover, legacy user.md is exposed at legacy/user.md and user.md itself is absent.
  assert.equal(f.c.store.noteRead({ path: "legacy/user.md" }).text, "my legacy user note");
  assert.equal(f.c.store.noteText(USER_HISTORY_NOTE), undefined);
  // After rollover, both virtual user.md and legacy/user.md coexist cleanly.
  await f.c.manual(f.ctx);
  assert.equal(f.c.store.noteRead({ path: "legacy/user.md" }).text, "my legacy user note");
  assert.match(f.c.store.noteRead({ path: USER_HISTORY_NOTE }).text, /first request/);
  const listed = f.c.store.noteList({}).files.map(file => file.path).sort();
  assert.deepEqual(listed, ["handoff.md", "legacy/user.md", "user.md"]);
});
