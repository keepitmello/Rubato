import test from "node:test";
import assert from "node:assert/strict";
import { createTodoExtension, latestPhases, TASK_MANAGEMENT_SECTION, TODO_TOOL_DESCRIPTION, TODO_STATE_ENTRY_TYPE } from "./todo.mjs";
import { SLIM_DESCRIPTIONS } from "../parity-gaps/slim.mjs";

function makeHarness() {
  const entries = [];
  let registeredTool = null;
  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerTool(tool) { registeredTool = tool; },
    appendEntry(customType, data) { entries.push({ type: "custom", customType, data }); },
  };
  createTodoExtension()(pi);
  const ctx = {
    sessionManager: {
      getBranch: () => entries,
      getSessionFile: () => "/tmp/todo-test.jsonl",
    },
  };
  handlers.get("session_start")?.({}, ctx);
  const run = (params) => registeredTool.execute("call-1", params, undefined, undefined, ctx);
  return { entries, run, handlers, ctx };
}

test("legacy plain-string items keep sequential single-in-progress behavior", async () => {
  const h = makeHarness();
  const r1 = await h.run({ op: "init", items: ["step 1", "step 2"] });
  assert.equal(r1.details.phases[0].tasks[0].status, "in_progress");
  assert.equal(r1.details.phases[0].tasks[1].status, "pending");
  assert.doesNotMatch(r1.content[0].text, /\[(direct|worker|team)\]/);

  const r2 = await h.run({ op: "start", task: "step 2" });
  assert.equal(r2.details.phases[0].tasks[0].status, "pending");
  assert.equal(r2.details.phases[0].tasks[1].status, "in_progress");
});

test("lead plan items with worker/team owners stay pending on init and support parallel progress", async () => {
  const h = makeHarness();
  const r1 = await h.run({
    op: "init",
    list: [{
      phase: "Windows 업뎃 개선",
      items: [
        { content: "업데이트 병목 측정", owner: "worker" },
        { content: "프로바이더 오류 수정", owner: "worker" },
        { content: "최종 통합 검토", owner: "direct" },
      ],
    }],
  });
  const tasks1 = r1.details.phases[0].tasks;
  assert.deepEqual(tasks1.map((t) => [t.content, t.owner, t.status]), [
    ["업데이트 병목 측정", "worker", "pending"],
    ["프로바이더 오류 수정", "worker", "pending"],
    ["최종 통합 검토", "direct", "pending"],
  ]);
  assert.match(r1.content[0].text, /업데이트 병목 측정 \[worker\]/);
  assert.match(r1.content[0].text, /최종 통합 검토 \[direct\]/);

  // Two worker items can run in parallel without cancelling each other.
  await h.run({ op: "start", task: "업데이트 병목 측정" });
  const r2 = await h.run({ op: "start", task: "프로바이더 오류 수정" });
  assert.deepEqual(r2.details.phases[0].tasks.map((t) => t.status), [
    "in_progress",
    "in_progress",
    "pending",
  ]);

  // Completing both worker items auto-promotes the remaining direct review item.
  await h.run({ op: "done", task: "업데이트 병목 측정" });
  const r3 = await h.run({ op: "done", task: "프로바이더 오류 수정" });
  assert.deepEqual(r3.details.phases[0].tasks.map((t) => t.status), [
    "completed",
    "completed",
    "in_progress",
  ]);

  // Owner survives persistence & reload through latestPhases.
  const restored = latestPhases(h.entries);
  assert.equal(restored[0].tasks[0].owner, "worker");
  assert.equal(restored[0].tasks[2].owner, "direct");
  assert.equal(h.entries.at(-1).customType, TODO_STATE_ENTRY_TYPE);
});

test("append accepts owner objects and rejects invalid owner values", async () => {
  const h = makeHarness();
  await h.run({ op: "init", items: [{ content: "초기 판단", owner: "direct" }] });
  const r = await h.run({ op: "append", items: [{ content: "팀 검증", owner: "team" }] });
  assert.equal(r.details.phases[0].tasks[0].status, "in_progress");
  assert.equal(r.details.phases[0].tasks[1].owner, "team");
  assert.equal(r.details.phases[0].tasks[1].status, "pending");

  await assert.rejects(
    h.run({ op: "append", items: [{ content: "잘못된 담당", owner: "bogus" }] }),
    /Invalid task owner/,
  );
});

test("omitted phase closes only open tasks in the sole phase, including the implicit list", async () => {
  const { run } = makeHarness();
  await assert.rejects(run({ op: "done" }), /No todo phases.*init/);
  await run({ op: "append", items: ["확인", "보류"] });
  await run({ op: "drop", task: "보류" });
  const done = await run({ op: "done" });
  assert.deepEqual(done.details.phases[0].tasks.map(t => t.status), ["completed", "abandoned"]);
  await run({ op: "init", phase: "테스트", items: ["첫째"] });
  await run({ op: "append", items: ["둘째"] });
  await run({ op: "done", task: "첫째" });
  const dropped = await run({ op: "drop" });
  assert.deepEqual(dropped.details.phases[0].tasks.map(t => t.status), ["completed", "abandoned"]);
  assert.deepEqual((await run({ op: "rm" })).details.phases, []);
});

test("ambiguous or mistyped targets do not close todo items", async () => {
  const { run, entries } = makeHarness();
  await run({ op: "init", items: ["하나"] });
  await assert.rejects(run({ op: "done", task: "" }), /Missing task/);
  await assert.rejects(run({ op: "drop", items: ["하나"] }), /Use task/);
  await assert.rejects(run({ op: "done", phase: "오타" }), /not found.*view/);
  await run({ op: "append", phase: "다음", items: ["둘"] });
  await assert.rejects(run({ op: "done" }), /Specify.*다음/);
  await assert.rejects(run({ op: "drop" }), /Specify.*다음/);
  assert.equal(entries.length, 2);
  assert.equal((await run({ op: "done", task: "둘" })).details.phases[1].tasks[0].status, "completed");
});

test("unified slim descriptions lead Agent with delegation outcome and todo with owner tagging", () => {
  assert.match(SLIM_DESCRIPTIONS.Agent, /^Assign a self-contained investigation, measurement, or implementation to a worker/);
  for (const text of [TASK_MANAGEMENT_SECTION, TODO_TOOL_DESCRIPTION, SLIM_DESCRIPTIONS.todo]) {
    assert.match(text, /keep cohesive work direct/i);
    assert.match(text, /delegate separable work when parallel.*isolat/i);
    assert.match(text, /pending until dispatched/);
  }
  assert.match(SLIM_DESCRIPTIONS.todo, /owner: 'direct'\|'worker'\|'team'/);
});

test("companion role skips todo tool registration and <Task_Management> system prompt injection", () => {
  const registered = [];
  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerTool(tool) { registered.push(tool.name); },
    appendEntry() {},
  };
  createTodoExtension({ env: { RUBATO_PI_ROLE: "companion" } })(pi);
  assert.deepEqual(registered, []);
  assert.equal(handlers.has("system_prompt"), false);

  // Non-companion roles (lead, owner, agent, unset) keep todo tool and <Task_Management>.
  for (const env of [{}, { RUBATO_PI_ROLE: "lead" }, { RUBATO_PI_ROLE: "owner" }, { RUBATO_PI_ROLE: "agent" }]) {
    const roleTools = [];
    const roleHandlers = new Map();
    createTodoExtension({ env })({
      on(event, fn) { roleHandlers.set(event, fn); },
      registerTool(tool) { roleTools.push(tool.name); },
      appendEntry() {},
    });
    assert.deepEqual(roleTools, ["todo"]);
    const prompt = roleHandlers.get("system_prompt")({ systemPrompt: "BASE" });
    assert.match(prompt.systemPrompt, /<Task_Management>/);
  }
});
