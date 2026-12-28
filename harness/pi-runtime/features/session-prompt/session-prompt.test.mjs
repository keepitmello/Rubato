import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { sessionPromptFeature } from "./patches.mjs";
import { installToolOutputPreviews } from "../adapter-hooks/tool-output.mjs";

const scratchRoot = mkdtempSync(join(tmpdir(), "rubato-session-prompt-"));
after(() => rmSync(scratchRoot, { recursive: true, force: true }));

const staged = await stagePiRuntime({
  sourceRoot: join(import.meta.dirname, "../.."),
  outputRoot: join(scratchRoot, "runtime"),
  features: [sessionPromptFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const sdk = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/index.js")).href);
const { AssistantMessageEventStream } = await import(
  pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/event-stream.js")).href
);

const emptyUsage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
function assistant(content, stopReason = "stop") {
  return {
    role: "assistant", content, api: "openai-completions", provider: "sp-test", model: "fake-model",
    usage: emptyUsage, stopReason, timestamp: Date.now(),
  };
}
function streamOf(message) {
  const stream = new AssistantMessageEventStream();
  stream.push({ type: "start", partial: { ...message, content: [] } });
  stream.push({ type: "done", reason: message.stopReason, message });
  return stream;
}
const textOf = (message) => typeof message.content === "string"
  ? message.content
  : (message.content ?? []).map((part) => part.text ?? "").join("");

test("actual staged SDK never sends raw fallback when a request projection fails", async () => {
  const cwd = join(scratchRoot, "projection-failure");
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { "sp-test": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
      models: [{ id: "fake-model", input: ["text"] }] } },
  }));
  const sessionManager = sdk.SessionManager.create(cwd, join(cwd, "sessions"));
  const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    extensionFactories: [{ name: "output-previews", factory: (pi) => installToolOutputPreviews(pi) }],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, sessionManager });
  try {
    // A regular persisted result, then an artifact path that cannot be a directory.
    sessionManager.appendMessage({ role: "toolResult", toolName: "bash", toolCallId: "synthetic",
      content: [{ type: "text", text: "x".repeat(20000) }], timestamp: 1 });
    const artifactRoot = `${sessionManager.getSessionFile().replace(/\.jsonl$/, "")}-artifacts`;
    mkdirSync(join(cwd, "sessions"), { recursive: true });
    writeFileSync(artifactRoot, "not a directory");
    let sends = 0;
    session.agent.streamFunction = () => { sends++; return streamOf(assistant([{ type: "text", text: "unexpected" }])); };
    await session.prompt("continue").catch(() => {});
    assert.equal(sends, 0);
    assert.ok(sessionManager.getBranch().some((entry) => entry.message?.toolCallId === "synthetic"));
  } finally { await session.dispose(); }
});

// 0.86 handed held custom messages to the running loop as prepared messages, because the
// loop built requests from its own copy of the context. 0.87 made the SessionManager
// projection canonical for every request, and the migration deleted that sub-patch. This
// pins what it protected: a context-only notice sent while a tool runs reaches the next
// request of the same run, once, right after that tool's result, and stays there.
test("a custom message held during a tool reaches the next request of the same run right after the tool result", async () => {
  const cwd = join(scratchRoot, "cwd");
  const agentDir = join(scratchRoot, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "sp-test": {
        baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
        models: [{ id: "fake-model", input: ["text"] }],
      },
    },
  }));
  const extension = (pi) => {
    pi.registerTool({
      name: "probe",
      label: "probe",
      description: "test probe",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        pi.sendMessage({ customType: "held-notice", content: "HELD-NOTICE", display: false }, { triggerTurn: false });
        return { content: [{ type: "text", text: "probe-result" }], details: {} };
      },
    });
  };
  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    extensionFactories: [{ name: "held", factory: extension }],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, sessionManager: sdk.SessionManager.inMemory(cwd),
  });
  session.setActiveToolsByName([...session.getActiveToolNames(), "probe"]);

  const requests = [];
  session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages.map((message) => ({ role: message.role, text: textOf(message) })));
    if (requests.length === 1) {
      return streamOf(assistant([{ type: "toolCall", id: "call-1", name: "probe", arguments: {} }], "toolUse"));
    }
    return streamOf(assistant([{ type: "text", text: `done-${requests.length}` }]));
  };

  await session.prompt("first");
  assert.equal(requests.length, 2, "the tool call is followed by one more request in the same run");
  const second = requests[1].filter((message) => message.role !== "system");
  const resultIndex = second.findIndex((message) => message.role === "toolResult");
  const noticeIndexes = second.flatMap((message, index) => message.text.includes("HELD-NOTICE") ? [index] : []);
  assert.ok(resultIndex >= 0, "the second request carries the tool result");
  assert.deepEqual(noticeIndexes, [resultIndex + 1], "the notice comes once, right after the tool result");

  await session.prompt("next");
  const third = requests[2].filter((message) => message.role !== "system");
  assert.deepEqual(third.slice(0, second.length + 1).slice(0, second.length), second,
    "the next run replays the same history in the same order (cache prefix unchanged)");
  assert.equal(third.filter((message) => message.text.includes("HELD-NOTICE")).length, 1);
});

// A context handler that changes the conversation must not move a mid-session tool
// declaration into the leading system message (stock 0.87+ collapses every system message
// into one head). Rubato's handlers rewrite messages on most requests, and a collapsed head
// changes the provider's top-level tools from token 0, a full prompt-cache miss.
for (const [label, rewrite] of [
  ["a same-length rewrite", (messages) => messages.map((message) => message.role === "user" ? { ...message } : message)],
  ["an insert plus a drop", (messages) => [
    { role: "user", content: [{ type: "text", text: "INSERTED" }], timestamp: 1 },
    ...messages.slice(1),
  ]],
  // history-notes: every message is re-created with an item-id marker and a reminder is
  // inserted, so neither identity nor position matches (checker repro, 2026-10-03).
  ["copies with markers plus an inserted reminder", (messages) => {
    const marked = messages.map((message) => ({
      ...message,
      content: [...(typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content), { type: "text", text: "[history: item_id=x]" }],
    }));
    return [{ role: "user", content: [{ type: "text", text: "BOOTSTRAP" }], timestamp: 0 }, ...marked,
      { role: "user", content: [{ type: "text", text: "<context_notes_nudge>notes</context_notes_nudge>" }], timestamp: Date.now() }];
  }],
]) {
  test(`a mid-session tool declaration stays in place after ${label} by a context handler`, async () => {
    const cwd = join(scratchRoot, `slots-${label.replaceAll(" ", "-")}`);
    const agentDir = join(cwd, "agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({
      providers: {
        "sp-test": {
          baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
          models: [{ id: "fake-model", input: ["text"] }],
        },
      },
    }));
    let rewriting = false;
    const extension = (pi) => {
      pi.registerTool({
        name: "late_tool", label: "late", description: "loaded mid-session", defaultActive: false,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() { return { content: [{ type: "text", text: "ok" }], details: {} }; },
      });
      pi.on("context", (event) => rewriting ? { messages: rewrite(event.messages) } : undefined);
    };
    const settingsManager = sdk.SettingsManager.inMemory();
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd, agentDir, settingsManager,
      extensionFactories: [{ name: "slots", factory: extension }],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    });
    await resourceLoader.reload();
    const { session } = await sdk.createAgentSession({
      cwd, agentDir, settingsManager, resourceLoader, sessionManager: sdk.SessionManager.inMemory(cwd),
    });
    const requests = [];
    session.agent.streamFunction = (_model, context) => {
      requests.push(context.messages);
      return streamOf(assistant([{ type: "text", text: `done-${requests.length}` }]));
    };
    await session.prompt("one");
    assert.ok(!session.getActiveToolNames().includes("late_tool"));
    session.setActiveToolsByName([...session.getActiveToolNames(), "late_tool"]);
    rewriting = true;
    await session.prompt("two");

    const sent = requests.at(-1);
    const toolNames = (message) => (message.toolsAdded ?? []).map((tool) => tool.name);
    assert.equal(sent[0].role, "system");
    assert.ok(!toolNames(sent[0]).includes("late_tool"), "the leading tool list keeps only the first declaration");
    const lateIndex = sent.findIndex((message, index) => index > 0 && message.role === "system" && toolNames(message).includes("late_tool"));
    assert.ok(lateIndex > 0, "the mid-session declaration is still a later system message");
    assert.match(textOf(sent[lateIndex + 1]), /^two/, "it stays right before the message it preceded");
  });
}

// A session opened with a replacement prompt sends exactly that text as its system prompt.
// The handlers that would compose around it (role prompt, memory, notes guidance) never run.
test("a session's replacement prompt is the whole system prompt of every request", async () => {
  const cwd = join(scratchRoot, "replacement");
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "sp-test": {
        baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
        models: [{ id: "fake-model", input: ["text"] }],
      },
    },
  }));
  const composeCalls = [];
  const extension = (pi) => {
    pi.on("system_prompt", (event) => {
      composeCalls.push(event.systemPrompt);
      return { systemPrompt: `COMPOSED\n${event.systemPrompt}` };
    });
  };
  const open = async (sessionManager) => {
    const settingsManager = sdk.SettingsManager.inMemory();
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd, agentDir, settingsManager,
      extensionFactories: [{ name: "composer", factory: extension }],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    });
    await resourceLoader.reload();
    const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, sessionManager });
    const systems = [];
    session.agent.streamFunction = (_model, context) => {
      systems.push(context.systemPrompt ?? textOf(context.messages.find((message) => message.role === "system") ?? { content: "" }));
      return streamOf(assistant([{ type: "text", text: "ok" }]));
    };
    return { session, systems };
  };

  const plain = await open(sdk.SessionManager.inMemory(cwd));
  await plain.session.prompt("hi");
  assert.match(plain.systems[0], /^COMPOSED\n/, "without a replacement the handlers compose the prompt");

  const replacement = "You are a terse pirate.\nOnly this text.";
  const manager = sdk.SessionManager.inMemory(cwd);
  manager.appendCustomEntry("rubato.system-prompt", { value: replacement, label: "pirate" });
  const replaced = await open(manager);
  composeCalls.length = 0;
  await replaced.session.prompt("first");
  await replaced.session.prompt("second");
  assert.deepEqual(replaced.systems, [replacement, replacement]);
  assert.equal(replaced.session.systemPrompt, replacement);
  assert.deepEqual(composeCalls, [], "no system_prompt handler runs for a replaced session");
});

// Rubato's clock (the session link's wake) reaches a model that takes system messages
// mid-conversation as one, through the forced-prompt projection that rebuilds every later
// system message (session-link message.mjs projectWakes).
test("a wake from Rubato's clock reaches the request as a system message after the fixed anchor", async () => {
  const { installSessionLink } = await import("../session-link/extension.mjs");
  const { SYSTEM_ANCHOR, buildSessionMessage, parseDelivery } = await import("../session-link/message.mjs");
  const cwd = join(scratchRoot, "wake");
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { "sp-test": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
      models: [{ id: "fake-model", input: ["text"], compat: { supportsMidConvoSystemMessages: true } }] } },
  }));
  let link;
  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    // Rubato composes every prompt (system_prompt handlers), so the forced-prompt projection runs.
    extensionFactories: [{ name: "session-link", factory: (pi) => {
      link = pi;
      installSessionLink(pi);
      pi.on("system_prompt", (event) => ({ systemPrompt: `COMPOSED\n${event.systemPrompt}` }));
    } }],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, sessionManager: sdk.SessionManager.inMemory(cwd),
  });
  try {
    const requests = [];
    session.agent.streamFunction = (_model, context) => {
      requests.push(context.messages);
      return streamOf(assistant([{ type: "text", text: `done-${requests.length}` }]));
    };
    await session.prompt("hi");
    const heartbeat = "Heartbeat. Look over the conversations you follow.";
    link.sendMessage(buildSessionMessage(parseDelivery({ v: 1, messageId: "w1", kind: "wake", what: "heartbeat", text: heartbeat })),
      { triggerTurn: true });
    for (let waited = 0; requests.length < 2 && waited < 5000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    await session.agent.waitForIdle?.();
    const sent = requests[1];
    assert.equal(sent[0].role, "system");
    assert.match(textOf(sent[0]), /^COMPOSED\n/);
    assert.deepEqual(sent.slice(-3).map((message) => [message.role, textOf(message)]),
      [["assistant", "done-1"], ["user", SYSTEM_ANCHOR], ["system", heartbeat]]);
  } finally { await session.dispose(); }
});

test("restoring an archived session replays the compaction systemMessage snapshot and keeps built-in read/bash active", async () => {
  const cwd = join(scratchRoot, "archive-restore");
  const agentDir = join(cwd, "agent");
  const sessionsDir = join(cwd, "sessions");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { "sp-test": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
      models: [{ id: "fake-model", input: ["text"] }] } },
  }));
  const toolStub = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });
  const sessionFile = join(sessionsDir, "archived-healthy.jsonl");
  // Simulates a post-archive file: no pre-compaction role=system message, compaction carries
  // the full snapshot (including read & bash), followed by an incremental role=system delta.
  const entries = [
    { type: "session", version: 3, id: "arch-healthy-1", timestamp: "2026-12-23T00:00:00.000Z", cwd },
    { type: "custom", customType: "rubato.archive", id: "a1", parentId: null, timestamp: "2026-12-23T00:00:01.000Z", data: { v: 1, segment: "0001.jsonl", previousParentId: "old0" } },
    {
      type: "compaction", id: "c1", parentId: "a1", timestamp: "2026-12-23T00:00:02.000Z",
      summary: "window 1", firstKeptEntryId: "c1", tokensBefore: 1000,
      systemMessage: { role: "system", content: "base", toolsAdded: [toolStub("read"), toolStub("bash"), toolStub("edit"), toolStub("write")], timestamp: 1 },
    },
    {
      type: "message", id: "s1", parentId: "c1", timestamp: "2026-12-23T00:00:03.000Z",
      message: { role: "system", content: "", toolsAdded: [toolStub("probe")], toolsRemoved: [], timestamp: 2 },
    },
    { type: "message", id: "u1", parentId: "s1", timestamp: "2026-12-23T00:00:04.000Z", message: { role: "user", content: "hello", timestamp: 3 } },
    { type: "message", id: "as1", parentId: "u1", timestamp: "2026-12-23T00:00:05.000Z", message: assistant([{ type: "text", text: "hi" }]) },
  ];
  writeFileSync(sessionFile, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);

  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    extensionFactories: [{ name: "probe", factory: (pi) => {
      pi.registerTool({ name: "probe", label: "probe", description: "probe", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }], details: {} }; } });
    } }],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const manager = sdk.SessionManager.open(sessionFile, sessionsDir);
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, sessionManager: manager });
  try {
    const active = session.getActiveToolNames();
    assert.ok(active.includes("read"), `read must stay active across archive restore: ${JSON.stringify(active)}`);
    assert.ok(active.includes("bash"), `bash must stay active across archive restore: ${JSON.stringify(active)}`);
    assert.ok(active.includes("probe"), `post-compaction added tool must stay active: ${JSON.stringify(active)}`);
    session.agent.streamFunction = () => streamOf(assistant([{ type: "text", text: "still works" }]));
    await session.prompt("next");
    const newSys = manager.getBranch().filter((e) => e.type === "message" && e.message.role === "system" && e.id !== "s1");
    for (const entry of newSys) {
      const removed = (entry.message.toolsRemoved ?? []).map((t) => t.name);
      const added = (entry.message.toolsAdded ?? []).map((t) => t.name);
      assert.equal(removed.includes("read") && !added.includes("read"), false, "next turn must not net-remove read");
      assert.equal(removed.includes("bash") && !added.includes("bash"), false, "next turn must not net-remove bash");
    }
    assert.ok(session.getActiveToolNames().includes("read"));
    assert.ok(session.getActiveToolNames().includes("bash"));
  } finally { await session.dispose(); }
});

test("restoring an already-damaged archived session self-heals read/bash while honoring explicit tool restrictions and unarchived transcripts", async () => {
  const cwd = join(scratchRoot, "archive-self-heal");
  const agentDir = join(cwd, "agent");
  const sessionsDir = join(cwd, "sessions");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: { "sp-test": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "unused",
      models: [{ id: "fake-model", input: ["text"] }] } },
  }));
  const toolStub = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });
  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();

  // 1. Already-damaged archived session: compaction snapshot lost read & bash after prior buggy restore.
  const damagedFile = join(sessionsDir, "archived-damaged.jsonl");
  const damagedEntries = [
    { type: "session", version: 3, id: "arch-damaged-1", timestamp: "2026-12-27T00:00:00.000Z", cwd },
    { type: "custom", customType: "rubato.archive", id: "a1", parentId: null, timestamp: "2026-12-27T00:00:01.000Z", data: { v: 1, segment: "0002.jsonl", previousParentId: "old0" } },
    {
      type: "compaction", id: "c1", parentId: "a1", timestamp: "2026-12-27T00:00:02.000Z",
      summary: "window 2", firstKeptEntryId: "c1", tokensBefore: 1000,
      systemMessage: { role: "system", content: "base", toolsAdded: [toolStub("edit"), toolStub("write")], timestamp: 1 },
    },
    {
      type: "message", id: "s1", parentId: "c1", timestamp: "2026-12-27T00:00:03.000Z",
      message: { role: "system", content: "", toolsRemoved: [toolStub("read"), toolStub("bash")], timestamp: 2 },
    },
  ];
  writeFileSync(damagedFile, `${damagedEntries.map((e) => JSON.stringify(e)).join("\n")}\n`);

  const healed = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader,
    sessionManager: sdk.SessionManager.open(damagedFile, sessionsDir),
  });
  try {
    assert.ok(healed.session.getActiveToolNames().includes("read"), "damaged archived session self-heals read");
    assert.ok(healed.session.getActiveToolNames().includes("bash"), "damaged archived session self-heals bash");
  } finally { await healed.session.dispose(); }

  // 2. Explicit --tools restriction (bash only) must NOT self-heal disallowed read.
  const restricted = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader,
    tools: ["bash"],
    sessionManager: sdk.SessionManager.open(damagedFile, sessionsDir),
  });
  try {
    assert.equal(restricted.session.getActiveToolNames().includes("read"), false, "explicit tool restriction is respected");
    assert.ok(restricted.session.getActiveToolNames().includes("bash"));
  } finally { await restricted.session.dispose(); }

  // 3. Unarchived session that intentionally removed read keeps read inactive.
  const unarchivedFile = join(sessionsDir, "unarchived-no-read.jsonl");
  const unarchivedEntries = [
    { type: "session", version: 3, id: "unarch-1", timestamp: "2026-12-27T00:00:00.000Z", cwd },
    {
      type: "message", id: "s0", parentId: null, timestamp: "2026-12-27T00:00:01.000Z",
      message: { role: "system", content: "base", toolsAdded: [toolStub("read"), toolStub("bash")], timestamp: 1 },
    },
    {
      type: "message", id: "s1", parentId: "s0", timestamp: "2026-12-27T00:00:02.000Z",
      message: { role: "system", content: "", toolsRemoved: [toolStub("read")], timestamp: 2 },
    },
  ];
  writeFileSync(unarchivedFile, `${unarchivedEntries.map((e) => JSON.stringify(e)).join("\n")}\n`);
  const intentional = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader,
    sessionManager: sdk.SessionManager.open(unarchivedFile, sessionsDir),
  });
  try {
    assert.equal(intentional.session.getActiveToolNames().includes("read"), false, "unarchived intentional read removal stays inactive");
    assert.ok(intentional.session.getActiveToolNames().includes("bash"));
  } finally { await intentional.session.dispose(); }
});
