import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createLoopExtension } from "./extension.mjs";

const DAY = 86_400_000;
const MAX_DELAY = 2 ** 31 - 1;

function command() {
  let handler;
  const sent = [];
  const ctx = { isIdle: () => true, ui: { notify() {} } };
  const run = (args) => handler(args, ctx);
  createLoopExtension()({
    on() {}, registerCommand(_, spec) { handler = spec.handler; },
    appendEntry() {}, sendUserMessage(prompt) { sent.push(prompt); },
  });
  return { run, sent };
}

test("a 30-day /loop does not repeat immediately on a real Node timer", async () => {
  const { run, sent } = command();
  try {
    await run("30d review the monthly budget");
    await wait(25);
    assert.deepEqual(sent, ["review the monthly budget"]);
  } finally { await run("stop all"); }
});

test("a long /loop fires at its actual deadline; pause and stop cancel intermediate waits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const { run, sent } = command();
  await run("30d review the monthly budget");
  t.mock.timers.tick(MAX_DELAY);
  assert.equal(sent.length, 1);
  await run("pause");
  t.mock.timers.tick(30 * DAY - MAX_DELAY);
  assert.equal(sent.length, 1);
  await run("resume");
  t.mock.timers.tick(MAX_DELAY);
  t.mock.timers.tick(30 * DAY - MAX_DELAY - 1);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(MAX_DELAY);
  await run("stop");
  t.mock.timers.tick(30 * DAY - MAX_DELAY);
  assert.equal(sent.length, 2);
});

test("ordinary fixed intervals still fire once per interval and stop cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const { run, sent } = command();
  await run("5m check the build");
  t.mock.timers.tick(5 * 60_000 - 1);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(sent.length, 3);
  await run("stop");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(sent.length, 3);
});
