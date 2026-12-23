import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager, wrapRegisteredTool } from "@earendil-works/pi-coding-agent";
import { writeSettings } from "../../../companion/companion.mjs";
import { heartbeatText } from "../../../companion/control-tower.mjs";
import { channelEntry, noticeEntry, wakeEntry } from "../../../companion/messenger/test/helpers.mjs";
import { createSessionMcpTools } from "../provider-execution/session-mcp.mjs";
import { executeRegisteredTool } from "../tool-execution/runtime.mjs";
import { REPLY_TOOL, recentProactive } from "./home.mjs";
import { createCompanionHomeFactories } from "./index.mjs";

test("Pi and ACP share the original turn envelope and gate only unsolicited Own Time before media delivery", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "own-time-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, RUBATO_COMPANION_HOME: dir, RUBATO_COMPANION_TELEGRAM: "1" };
  writeSettings({ enabled: true, heartbeat: { dailyCap: 1, quietHours: { enabled: false } },
    reply: { targets: { room: { transport: "tgd", chatId: "-999" } } } }, env);
  const sessionManager = SessionManager.inMemory(dir);
  const push = (entry) => sessionManager.appendCustomMessageEntry(entry.customType, entry.content, entry.display, entry.details);
  const at = Date.now();
  const clock = heartbeatText({ tick: 1, at, action: "own_time" });
  push(wakeEntry("w", "heartbeat", clock));
  let media = 0, external = 0, reply;
  const sessionLink = {
    telegramSend: async () => { media++; return { state: "sent" }; },
    tgdSend: async () => { external++; return {}; },
  };
  createCompanionHomeFactories({ env, sessionLink })[0].factory({
    on() {}, sendMessage() {},
    registerTool(definition) {
      if (definition.name === REPLY_TOOL)
        reply = wrapRegisteredTool({ definition }, { createToolContext: () => ({ sessionManager }) });
    },
  });
  const session = { agent: { state: { tools: [reply] } }, getActiveToolNames: () => [REPLY_TOOL] };
  const acp = createSessionMcpTools({
    listTools: () => [reply],
    executeTool: (name, args, options) => executeRegisteredTool(session, name, args, options,
      { validateToolArguments: (_tool, call) => call.arguments }),
  });
  const send = (text) => acp.call(REPLY_TOOL, { text, voice: true });
  assert.equal((await send("first")).isError, undefined);
  await assert.rejects(reply.execute("n", { text: "second", voice: true }), /paused/);
  assert.equal((await send("third")).isError, true);
  assert.equal(media, 1);
  await reply.execute("room", { text: "external", to: "room" });
  assert.equal(external, 1);

  for (const event of [
    wakeEntry("g", "greeting", "morning"), wakeEntry("s", "schedule", "SCHEDULE_DUE"),
    wakeEntry("i", "inbox", "INBOX"), wakeEntry("d", "heartbeat", "DOCS_REPORT"),
    wakeEntry("a", "heartbeat", heartbeatText({ tick: 0, at, action: "reflect", wish: { effectiveAt: at, reason: "alarm" } })),
    noticeEntry("l", "lead done"), channelEntry("c", { text: clock }),
  ]) {
    push(event);
    assert.equal((await send(event.id)).isError, undefined, event.id);
  }
  push(wakeEntry("w2", "heartbeat", clock));
  sessionManager.appendMessage({ role: "user", content: clock, timestamp: Date.now() });
  await reply.execute("user", { text: "answer" });
  assert.equal(recentProactive(Date.now(), env).length, 1);
});

test('an Own Time intro allows one card only on its own wake, without spending another slot', async t => {
  const { deliverReply } = await import('./home.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'own-pair-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, RUBATO_COMPANION_HOME: dir };
  writeSettings({ heartbeat: { dailyCap: 1, quietHours: { enabled: false } } }, env);
  const clock = heartbeatText({ tick: 1, at: Date.now(), action: 'own_time' });
  const send = (id, card) => deliverReply({ branch: [wakeEntry(id, 'heartbeat', clock)], card,
    text: 'intro', env, busyUntil: async () => 0 }, () => true);
  await send('one', false);
  await assert.rejects(send('two', true), /paused/);
  await send('one', true);
  await assert.rejects(send('one', true), /paused/);
  assert.equal(recentProactive(Date.now(), env).length, 1);
  writeSettings({ heartbeat: { quietHours: { enabled: true, start: '00:00', end: '23:59' } } }, env);
  for (const wake of [wakeEntry('g', 'greeting', 'hi'), wakeEntry('d', 'heartbeat', 'DOCS_REPORT path')]) {
    await assert.rejects(deliverReply({ env, branch: [wake], now: () => new Date(2026, 1, 1, 13).getTime() }, () => true), /Quiet hours/);
  }
});
