import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createPatchReadPolicy } from "../tool-policy/permission.mjs";
import { registerApplyPatchExtension } from "./apply-patch.mjs";
import { applyPatchDetailed } from "./patch-engine.mjs";

function patch(body, name = "sample") {
  return `*** Begin Patch\n*** Update File: ${name}\n${body}\n*** End Patch`;
}

async function fixture(t, content, { flags = {}, child = false, mode = "json", read = true } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "patch-feedback-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "sample"), content);
  const policy = createPatchReadPolicy(cwd, { child });
  const ctx = { cwd, sessionManager: { getSessionId: () => "test" },
    model: mode === "json" ? { id: "gemini" } : { id: "gpt-test", api: "openai-responses" } };
  const events = {};
  const replies = [];
  let tool;
  let active = read ? ["read", "apply_patch"] : ["apply_patch"];
  const pi = {
    on(event, fn) { (events[event] ??= []).push(fn); },
    events: { emit: (name, info) => replies.push({ name, info }) },
    registerFlag() {}, getFlag: (key) => flags[key],
    getAllTools: () => [{ name: "read" }, { name: "apply_patch" }],
    getActiveTools: () => active, setActiveTools(names) { active = names; },
    registerTool: (value) => { tool = value; },
  };
  if (!child) policy.permission(pi);
  registerApplyPatchExtension(pi, policy.canPreview);
  for (const fn of events.session_start) await fn({}, ctx);
  return {
    cwd, replies,
    async execute(input) {
      const event = { toolName: "apply_patch", input: { input } };
      for (const fn of events.tool_call ?? []) assert.equal(await fn(event, ctx), undefined);
      const result = await tool.execute("id", mode === "json" ? { input } : input, undefined, undefined, ctx);
      const status = events.tool_result[0]({ ...event, ...result });
      assert.equal(status?.isError === true, result.details.result.failures.length > 0);
      return result;
    },
  };
}

test("context lookup uses original 1-based lines after the cursor (BOM, CRLF, Korean)", async (t) => {
  const file = await fixture(t, "\uFEFFfunction find() {\r\n새 구역\r\nother\r\nother\r\nother\r\nother\r\n  function findAll() {\r\n  return 1;\r\n");
  const result = await file.execute(patch("@@ 새 구역\n@@ function find() {\n-  return 1;\n+  return 2;"));
  const message = result.content[0].text;
  assert.match(message, /Failed to find context 'function find\(\) \{' in sample/);
  assert.match(message, /7:   function findAll\(\) \{\n8:   return 1;/);
  assert.doesNotMatch(message, /1: function|\r/);
});

for (const mode of ["json", "freeform"]) {
  test(`${mode}: rank repeated blocks, preserve the file, then retry with the actual line`, async (t) => {
    const original = "begin\nother\nend\nbegin\n  가격 = 102\nend\n";
    const file = await fixture(t, original, { mode });
    const input = patch("@@\n begin\n-  가격 = 101\n+  가격 = 103\n end");
    const result = await file.execute(input);
    assert.match(result.content[0].text, /Failed to find expected lines in sample/);
    assert.match(result.content[0].text, /4: begin\n5:   가격 = 102\n6: end/);
    assert.equal(await readFile(join(file.cwd, "sample"), "utf8"), original);
    const retry = await file.execute(input.replace("101", "102"));
    assert.equal(retry.details.result.failures.length, 0);
    assert.equal(await readFile(join(file.cwd, "sample"), "utf8"), original.replace("102", "103"));
  });
}

test("long hunks center the mismatch and clip expected and actual lines", async (t) => {
  const lines = Array.from({ length: 100 }, (_, i) => `item ${i}`);
  const body = lines.map((line, i) => i === 51 ? `-${"x".repeat(5000)}\n+new` : ` ${line}`).join("\n");
  lines[51] = `actual ${"y".repeat(5000)}`;
  const file = await fixture(t, lines.join("\n"));
  const result = await file.execute(patch(`@@\n${body}`));
  assert.match(result.content[0].text, /52: actual y+…/);
  assert.ok(result.content[0].text.length < 1500);
});

test("exact neighbors outrank a shorter block with the same character pairs", async (t) => {
  const block = (start) => Array.from({ length: 7 }, (_, i) => `const currentSetting${start + i} = "line-${start + i}";`);
  const lines = block(40000);
  const file = await fixture(t, [...block(4000), ...lines].join("\n"));
  const body = lines.map((line, i) => i === 3 ? '-const currentSetting40003 = "stale";\n+new' : ` ${line}`).join("\n");
  const result = await file.execute(patch(`@@\n${body}`));
  assert.match(result.content[0].text, /11: const currentSetting40003 = "line-40003";/);
});

test("EOF, empty file and exhausted cursor do not invent lines or apply earlier chunks", async (t) => {
  const file = await fixture(t, "same\n2\n3\n4\n5\nlast");
  const tail = await file.execute(patch("@@\n-same\n+new\n*** End of File"));
  assert.match(tail.content[0].text, /6: last/);
  const end = await file.execute(patch("@@\n-last\n+changed\n@@\n-old\n+new"));
  assert.match(end.content[0].text, /6: last/);
  assert.equal(await readFile(join(file.cwd, "sample"), "utf8"), "same\n2\n3\n4\n5\nlast");
  const empty = await fixture(t, "");
  assert.match((await empty.execute(patch("@@\n-old\n+new"))).content[0].text, /empty file/i);
});

for (const rule of ["read:sample=deny", "read=ask", "read=deny"]) {
  test(`${rule}: no excerpt, extra approval or read event for either failure`, async (t) => {
    const file = await fixture(t, "private value\n", { flags: { permission: rule } });
    for (const body of ["@@\n-private\n+new", "@@ private\n+new"]) {
      const result = await file.execute(patch(body, "./sample"));
      assert.match(result.content[0].text, /Failed to find/);
      assert.doesNotMatch(JSON.stringify(result), /private value|Closest actual/);
    }
    assert.deepEqual(file.replies.map(({ name, info }) => [name, info.toolName]), [
      ["permission_replied", "apply_patch"], ["permission_replied", "apply_patch"],
    ]);
  });
}

test("read approval is independent from edit approval and per-file in a partial result", async (t) => {
  const file = await fixture(t, "visible\n", { flags: { permission: "read:hidden=deny" } });
  await writeFile(join(file.cwd, "hidden"), "private value\n");
  const result = await file.execute(patch("@@\n-old\n+new\n*** Update File: hidden\n@@\n-old\n+new\n*** Add File: done\n+ok"));
  assert.match(result.content[0].text, /1: visible/);
  assert.doesNotMatch(JSON.stringify(result), /private value/);
  assert.equal(await readFile(join(file.cwd, "done"), "utf8"), "ok\n");
});

test("inactive read never exposes the source even in a stock child", async (t) => {
  for (const child of [false, true]) {
    const file = await fixture(t, "private value\n", { child, read: false });
    assert.doesNotMatch(JSON.stringify(await file.execute(patch("@@\n-private\n+new"))), /private value/);
  }
});

test("resolved target also needs read access", { skip: process.platform === "win32" }, async (t) => {
  const file = await fixture(t, "private value\n", { flags: { permission: "read:sample=deny" } });
  await symlink("sample", join(file.cwd, "alias"));
  assert.doesNotMatch(JSON.stringify(await file.execute(patch("@@\n-private\n+new", "alias"))), /private value/);
});

test("a unified diff header remains a context lookup, not an instruction to edit a duplicate", async (t) => {
  const original = "one\nsame\ntwo\nsame\n";
  const file = await fixture(t, original);
  const result = await file.execute(patch("@@ -4 +4 @@\n-same\n+wrong"));
  assert.match(result.content[0].text, /Failed to find context/);
  assert.equal(await readFile(join(file.cwd, "sample"), "utf8"), original);
});

test("read hooks, aliases, and unreadable configuration suppress excerpts in leads and children", async (t) => {
  for (const child of [false, true]) {
    const file = await fixture(t, "private value\n", { child });
    const input = patch("@@\n-private\n+new");
    assert.match((await file.execute(input)).content[0].text, /1: private value/);
    for (const [event, matcher] of [["PreToolUse", "Read"], ["PostToolUse", "read_file"], ["PostToolUse", "*"]]) {
      const hooks = { [event]: [{ matcher, hooks: [{ type: "command", command: "exit 2" }] }] };
      await writeFile(join(file.cwd, "hooks.json"), JSON.stringify({ hooks }));
      assert.doesNotMatch(JSON.stringify(await file.execute(input)), /private value/);
    }
    await writeFile(join(file.cwd, "hooks.json"), "{");
    assert.doesNotMatch(JSON.stringify(await file.execute(input)), /private value/);
  }
});

test("missing or failed preview check fails closed; successful and malformed patches never ask", async (t) => {
  const file = await fixture(t, "private value\n");
  let attempts = 0;
  const canPreview = () => { attempts++; throw new Error("check failed"); };
  for (const options of [{}, { canPreview }]) {
    const result = await applyPatchDetailed(file.cwd, patch("@@\n-private\n+new"), options);
    assert.doesNotMatch(JSON.stringify(result), /private value|check failed/);
  }
  await applyPatchDetailed(file.cwd, patch("@@\n-private value\n+ok"), { canPreview });
  await assert.rejects(applyPatchDetailed(file.cwd, patch("@@ -1 +1 @@\ninvalid"), { canPreview }));
  assert.equal(attempts, 1);
});
