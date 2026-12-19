import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ContextNotesStore } from "../../src/context-notes/store.mjs";
import { INIT_ENTRY, NOTE_ENTRY, SOURCE, initialWindow, nextWindow, encodeBootstrap } from "../../src/context-notes/protocol.mjs";
import { fakeSession } from "../helpers/context-notes-fake.mjs";

function setup(t) {
  const f = fakeSession(t); const w = initialWindow();
  f.append({ type: "custom", customType: INIT_ENTRY, data: { window: w } });
  const store = new ContextNotesStore(join(f.dir, "index.sqlite"));
  t.after(() => store.close());
  return { ...f, store, w };
}
function note(f, path, text, options = {}) {
  return f.append({ type: "custom", customType: NOTE_ENTRY, data: { path, text, windowId: f.w.windowId,
    throughUserId: null, savedAtTokens: 5, ...options } });
}
test("literal case-sensitive search, role filtering and exact Unicode reads", (t) => {
  const f = setup(t);
  const user = f.addMessage("user", "가😀AbC끝"); f.addMessage("assistant", "abc");
  f.addMessage("toolResult", "AbC from tool", { toolName: "fs.read", toolCallId: "c1" });
  f.store.sync(f.branch());
  assert.equal(f.store.listItems({ query: "AbC" }, true).items.length, 2);
  assert.equal(f.store.listItems({ query: "abc" }, true).items.length, 1);
  assert.equal(f.store.listItems({ query: "AbC", role: "tool" }, true).items.length, 1);
  assert.equal(f.store.listItems({ tool_namespace: "fs" }).items.length, 1);
  assert.equal(f.store.readItem({ window_id: f.w.windowId, item_id: user.id, offset_chars: 1, limit_chars: 2 }).content, "😀A");
  assert.equal(JSON.parse(f.store.readItem({ window_id: f.w.windowId, item_id: user.id, view: "raw" }).content).message.content, "가😀AbC끝");
  assert.equal(f.store.listItems({ window_id: "missing" }).items.length, 0);
  assert.throws(() => f.store.readItem({ window_id: "missing", item_id: user.id }));
  assert.throws(() => f.store.listItems({ agent_name: "/other" }));
});
test("history paging does not repeat or omit items", (t) => {
  const f = setup(t); for (let i = 0; i < 11; i++) f.addMessage("user", `message ${i}`);
  f.store.sync(f.branch());
  let cursor; const seen = [];
  do {
    const page = f.store.listItems({ limit: 3, after_item_id: cursor, recent_first: false });
    seen.push(...page.items.map((i) => i.item_id)); cursor = page.has_more ? page.next_after_item_id : undefined;
  } while (cursor);
  assert.equal(seen.length, 11); assert.equal(new Set(seen).size, 11);
});
test("old originals remain searchable after an empty-window transition", (t) => {
  const f = setup(t); const original = f.addMessage("user", "original requirement");
  const w2 = nextWindow(f.w);
  f.append({ type: "compaction", summary: encodeBootstrap(w2), details: { source: SOURCE, window: w2 }, firstKeptEntryId: "unused" });
  f.addMessage("user", "second window"); f.store.sync(f.branch());
  assert.equal(f.store.listWindows().windows.length, 2);
  assert.equal(f.store.readItem({ window_id: f.w.windowId, item_id: original.id }).content, "original requirement");
});
test("branch rewind isolates future history and note revisions", (t) => {
  const f = setup(t); const past = f.addMessage("user", "past");
  const first = note(f, "work.md", "old");
  const future = f.addMessage("user", "future"); note(f, "work.md", "new");
  f.store.sync(f.branch()); assert.equal(f.store.noteText("work.md"), "new");
  f.rewind(first.id); f.store.sync(f.branch());
  assert.equal(f.store.noteText("work.md"), "old");
  assert.equal(f.store.listItems({ query: "future" }, true).items.length, 0);
  assert.throws(() => f.store.readItem({ window_id: f.w.windowId, item_id: future.id }));
  assert.equal(f.store.readItem({ window_id: f.w.windowId, item_id: past.id }).content, "past");
});
test("notes and originals rebuild from journal without a previous database", (t) => {
  const f = setup(t); f.addMessage("user", "keep me"); note(f, "work.md", "resume me"); f.store.sync(f.branch());
  const restored = new ContextNotesStore(join(f.dir, "fresh.sqlite"));
  try { restored.sync(f.branch()); assert.equal(restored.noteText("work.md"), "resume me"); assert.equal(restored.listItems().items.length, 1); }
  finally { restored.close(); }
});
test("line/character note reads are bounded and long lines can be fully recovered", (t) => {
  const f = setup(t); note(f, "work.md", "first\nsecond\nthird");
  note(f, "long.md", "😀".repeat(21000)); f.store.sync(f.branch());
  assert.equal(f.store.noteRead({ path: "work.md", start_line: -2, stop_line: -1 }).text, "second\nthird");
  const a = f.store.noteRead({ path: "long.md" });
  assert.equal(Array.from(a.text).length, 20000); assert.equal(a.next_offset_chars, 20000);
  assert.equal(Array.from(f.store.noteReadChars({ path: "long.md", offset_chars: a.next_offset_chars }).text).length, 1000);
});
test("hint includes only bounded filenames, not note contents", (t) => {
  const f = setup(t); for (let i=0;i<10;i++) note(f, `note-${i}.md`, `SECRET BODY ${i}`);
  f.store.sync(f.branch()); const hint = f.store.hint();
  assert.equal((hint.match(/UTF-8 bytes/g) ?? []).length, 5);
  assert.ok(!hint.includes("SECRET BODY")); assert.ok(Buffer.byteLength(hint) <= 4000);
});
test("created order differs from last update order", (t) => {
  const f = setup(t); note(f, "a", "1"); note(f, "b", "2"); note(f, "a", "3"); f.store.sync(f.branch());
  assert.deepEqual(f.store.noteList({ file_order_by: "created_at" }).files.map((x)=>x.path), ["a","b"]);
  assert.deepEqual(f.store.noteList({ file_order_by: "updated_at" }).files.map((x)=>x.path), ["b","a"]);
});
test("immutable archive rejects overwritten originals instead of corrupting history", (t) => {
  const f=setup(t); f.addMessage("user", "original"); f.store.sync(f.branch());
  const changed=structuredClone(f.branch()); changed.at(-1).message.content="changed";
  assert.throws(()=>f.store.sync(changed));
});
test("reopening an old eval accepts only the former journal-to-archive summary clamp, without rewriting either copy", (t) => {
  const f = setup(t);
  const call = { type: "toolCall", name: "eval", arguments: { code: "return 42", summary: "x".repeat(77) + "..." } };
  const entry = f.addMessage("assistant", [{ type: "thinking", thinking: "original" }, call], { speed: 10 });
  f.store.sync(f.branch());
  const journal = structuredClone(f.branch());
  journal.at(-1).message.content[1].arguments.summary = "x".repeat(85);
  const original = JSON.stringify(journal);
  assert.throws(() => f.store.sync(journal), /원문이 변경/, "new archives never accept a normalized substitute");
  // Reopen the same rows as a pre-fix database.
  f.store.db.exec("DROP TABLE legacy_eval_range; DROP TABLE legacy_eval_journals");
  const open = () => {
    const store = new ContextNotesStore(f.store.path);
    t.after(() => store.close());
    return store;
  };
  const recovered = open();
  recovered.sync(journal);
  assert.equal(JSON.stringify(journal), original);
  assert.equal(recovered.readItem({ window_id: f.w.windowId, item_id: entry.id, view: "raw" }).content, JSON.stringify(entry));
  const reopened = open();
  reopened.sync(structuredClone(journal));
  for (const edit of [
    (m) => m.speed++,
    (m) => m.content[0].thinking += "!",
    (m) => m.content[1].arguments.code += "0",
    (m) => m.content[1].arguments.summary = "y".repeat(85),
    (m) => m.content[1].arguments.summary += "!",
    (m) => m.content[1].arguments.summary = call.arguments.summary,
    (m) => m.content[1].name = "other",
  ]) {
    const changed = structuredClone(journal);
    edit(changed.at(-1).message);
    assert.throws(() => reopened.sync(changed), /원문이 변경/);
  }
});
test("entries already archived are not copied and compared again on the next sync", (t) => {
  // 회귀: sync 가 새 항목마다 가지 전체를 JSON 으로 다시 만들고 저장본과 대조해, 긴 대화에서는
  // 도구 호출 하나마다 엔진 스레드가 수 초씩 멈췄다.
  const f = setup(t); f.addMessage("user", "first"); f.addMessage("assistant", "second");
  const prepare = f.store.db.prepare.bind(f.store.db);
  let originalsRead = 0;
  f.store.db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!/SELECT raw FROM items/.test(sql)) return statement;
    return { get: (...args) => { originalsRead += 1; return statement.get(...args); } };
  };
  f.store.sync(f.branch());
  assert.equal(originalsRead, 2);
  f.addMessage("user", "third");
  f.store.sync(f.branch());
  assert.equal(originalsRead, 3, "only the new entry is compared");
  assert.equal(f.store.listItems().items.length, 3);
  const changed = structuredClone(f.branch()); changed.at(-1).message.content = "changed";
  assert.throws(() => f.store.sync(changed), /변경/);
});
test("a branch that only grew is synced from where the last sync ended, to the same state a whole sync reaches", (t) => {
  // 회귀: 새 항목마다 활성 목록을 지우고 가지 전체를 다시 넣고 노트를 전부 다시 검증해,
  // 24,000 항목 대화에서 모델 요청마다 엔진 스레드를 55~70ms 잡았다.
  const f = setup(t); f.addMessage("user", "first"); note(f, "work.md", "v1"); f.addMessage("assistant", "second");
  const prepare = f.store.db.prepare.bind(f.store.db);
  let activeRows = 0;
  f.store.db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!/INSERT INTO active_items/.test(sql)) return statement;
    return { run: (...args) => { activeRows += 1; return statement.run(...args); } };
  };
  f.store.sync(f.branch());
  assert.equal(activeRows, 2);
  f.addMessage("user", "third"); note(f, "work.md", "v2"); note(f, "plan.md", "p1");
  const w2 = nextWindow(f.w);
  f.append({ type: "compaction", summary: encodeBootstrap(w2), details: { source: SOURCE, window: w2 }, firstKeptEntryId: "unused" });
  f.addMessage("assistant", "fourth in the next window");
  f.store.sync(f.branch());
  assert.equal(activeRows, 4, "only the two new messages are made active");
  const whole = new ContextNotesStore(join(f.dir, "whole.sqlite"));
  t.after(() => whole.close());
  whole.sync(f.branch());
  const state = (store) => ({ items: store.listItems({ limit: 50 }).items.map((item) => [item.item_id, item.window_id]),
    windows: store.listWindows().windows, work: store.noteText("work.md"), plan: store.noteText("plan.md"),
    notes: [...store.noteVersions.values()], active: [...store.activeIds].sort(), current: store.current });
  assert.deepEqual(state(f.store), state(whole));
});
test("a full disk surfaces as itself and leaves the archive usable", (t) => {
  const f=setup(t); f.store.sync(f.branch());
  const pages=f.store.db.prepare("PRAGMA page_count").get().page_count;
  f.store.db.exec(`PRAGMA max_page_count=${pages}`);
  f.addMessage("user", "x".repeat(200_000));
  assert.throws(()=>f.store.sync(f.branch()), /database or disk is full/);
  f.store.db.exec("PRAGMA max_page_count=1073741823");
  f.store.sync(f.branch());
  assert.equal(f.store.listItems({ role: "user" }).items.length, 1);
});
