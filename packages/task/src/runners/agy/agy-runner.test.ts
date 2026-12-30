import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { AgyAccountConfigurationError } from "@rubato/model-core"
import { TeamModeConfigSchema } from "@rubato/team-core/config"
import { sendMessage } from "@rubato/team-core/team-mailbox"
import { buildCompletionDetails } from "../../completion/notification"
import { createTaskManager } from "../../manager"
import { respawnManagedTask } from "../../manager/manager-respawn"
import { seedRecord } from "../../lifecycle/__fixtures__/lifecycle-fakes"
import { modelPlanner, settings } from "../../manager/__fixtures__/manager-fakes"
import { createTaskRecordStore } from "../../store"
import type { ManagedRunner, ManagedStartSpec } from "../../manager/types"
import { QUEUE_MAX_HOLD_MS, QUEUE_QUIET_MS } from "../../team/member-extension/self-poller"
import { startAgyMemberInboxPoller } from "./agy-member-inbox"
import { createTeamTask } from "../../team/tasks"
import { writeMemberTaskMap } from "../../team/member-map"
import { TEAM_MESSAGE_CUSTOM_TYPE } from "../../team/messaging/message"
import { resolveTeamRuntimeDirs } from "../../team/storage"
import { AGY_AGENT_MODELS, createAgyManagedRunner, isAgyAgentModel, isAgyEffort, wrapRunnerWithAgy } from "./index"
import { isUnreadyAgyAvailableCommands } from "./agy-runner"
import { AGY_TRANSCRIPT_FILE, agyToolName } from "./agy-transcript"

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeAgy(options: {
  skills?: "live" | "reject" | "abort" | "race" | "settled"
  delayPromptMs?: number
  agents?: string
  failAgentList?: boolean
  omitAgentFirstCalls?: number
  rejectSelection?: boolean
  sessionError?: string
  quota?: boolean
  mcpReadyDelayMs?: number
  steerEndsPrevious?: boolean
  legacy?: boolean
  textAroundTool?: boolean
  noPostToolText?: boolean
  compact?: boolean
  resumeCapability?: "resume" | "load" | "none"
  replayOnResume?: boolean
  peerSend?: boolean
  replies?: readonly string[]
  stopReason?: string
  ignoreSigterm?: boolean
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "rubato-agy-runner-"))
  tempDirs.push(root)
  const home = path.join(root, "home")
  const cwd = path.join(root, "work")
  const logFile = path.join(root, "rpc.jsonl")
  const envFile = path.join(root, "env.json")
  const agentCallsFile = path.join(root, "agent-calls.txt")
  const scriptPath = path.join(root, "fake-agy.mjs")
  const binPath = path.join(root, "agy")

  writeFileSync(
    scriptPath,
    `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "agents") {
  let calls = 0;
  try { calls = Number(readFileSync(${JSON.stringify(agentCallsFile)}, "utf8").trim()) || 0; } catch {}
  calls += 1;
  writeFileSync(${JSON.stringify(agentCallsFile)}, String(calls));
  if (${JSON.stringify(options.omitAgentFirstCalls ?? 0)} >= calls) {
    process.stdout.write("Available agents:\\nother-agent\\n");
    process.exit(0);
  }
  process.stdout.write(${JSON.stringify(options.agents ?? "Available agents:\nrubato-lead\nrubato-teammate\nrubato-agent\n")});
  process.exit(${options.failAgentList ? 1 : 0});
}
if (${JSON.stringify(options.ignoreSigterm === true)}) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 10_000);
}

writeFileSync(${JSON.stringify(envFile)}, JSON.stringify({
  args,
  HOME: process.env.HOME,
  SECRET: process.env.ANTHROPIC_API_KEY ?? null,
  MCP_READY_URL: process.env.RUBATO_AGY_MCP_READY_URL ?? null,
  FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? null,
  ACP_FILE_STORAGE: process.env.AGY_ACP_FORCE_FILE_STORAGE ?? null,
  SSH_CONNECTION: process.env.SSH_CONNECTION ?? null,
  TASK_MEMBER: process.env.RUBATO_TASK_MEMBER ?? null,
  AGY_MODEL: process.env.RUBATO_AGY_MODEL ?? null,
  PI_ROLE: process.env.RUBATO_PI_ROLE ?? null,
  MEMBER_TOOLS_ONLY: process.env.RUBATO_MEMBER_TOOLS_ONLY ?? null,
  CHILD_WAKE_URL: process.env.RUBATO_AGY_CHILD_WAKE_URL ?? null,
  CHILD_WAKE_TOKEN: process.env.RUBATO_AGY_CHILD_WAKE_TOKEN ?? null,
  CHILD_AWAITING_URL: process.env.RUBATO_AGY_CHILD_AWAITING_URL ?? null,
}));

if (${JSON.stringify(options.mcpReadyDelayMs ?? null)} !== null && process.env.RUBATO_AGY_MCP_READY_URL) {
  setTimeout(() => {
    appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ method: "mock/mcp-ready" }) + "\\n");
    fetch(process.env.RUBATO_AGY_MCP_READY_URL, {
      method: "POST",
      headers: { authorization: process.env.RUBATO_AGY_MCP_READY_TOKEN ?? "" },
    }).catch(() => {});
  }, ${JSON.stringify(options.mcpReadyDelayMs ?? 0)});
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
let pendingPerm = null;
let pendingPromptId = null;
let promptCount = 0;
let selectedModel = "gemini-4-neon";
let selectedThought = "high";

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(msg) + "\\n");

  if (pendingPerm && msg.id === pendingPerm.id && msg.result) {
    const { promptId, text } = pendingPerm;
    pendingPerm = null;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", rawOutput: "ok" },
      },
    });
    if (${!!options.textAroundTool}) {
      for (const update of [
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checking again..." } },
        { sessionUpdate: "tool_call", toolCallId: "tc-2", title: "read_file", kind: "read" },
        { sessionUpdate: "tool_call_update", toolCallId: "tc-2", status: "completed", rawOutput: "ok" },
      ]) send({ method: "session/update", params: { sessionId: "sess-1", update } });
    }
    if (!${!!options.noPostToolText}) send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ${!!options.textAroundTool} ? "Done!" : "Reply(" + text + "): " + msg.result.outcome.optionId } },
      },
    });
    for (const [used, size] of [[0, 1000], ["2", 1000], [12, -1], [45, 1000]]) {
      send({ jsonrpc: "2.0", method: "session/update",
        params: { sessionId: "sess-1", update: { sessionUpdate: "usage_update", used, size } } });
    }
    if (${!!options.compact}) {
      for (const sessionId of ["old", "sess-1"]) {
        send({ jsonrpc: "2.0", method: "session/update",
          params: { sessionId, update: { sessionUpdate: "compaction_update", summary: "Earlier work" } } });
      }
    }
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    return;
  }

  if (msg.method === "initialize") {
    const resumeCap = ${JSON.stringify(options.resumeCapability ?? "resume")};
    const agentCapabilities = resumeCap === "none"
      ? {}
      : resumeCap === "load"
        ? { loadSession: true }
        : { loadSession: true, sessionCapabilities: { resume: {}, load: {} } };
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities, agentInfo: { name: "agy", version: "1.6.4" } } });
  } else if (msg.method === "session/new") {
    if (${!!options.sessionError}) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: ${JSON.stringify(options.sessionError)} } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-1",
        configOptions: [
          ...(${!!options.legacy} ? [] : [{ id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] }]),
          { id: "thought", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high" }, { value: "xhigh" }] },
        ],
      },
    });
  } else if (msg.method === "session/resume" || msg.method === "session/load") {
    const sid = msg.params.sessionId;
    if (${!!options.replayOnResume}) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED_OLD_REPLY" } },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: { sessionUpdate: "tool_call", toolCallId: "replay-tc", title: "bash", kind: "execute" },
        },
      });
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        ...(msg.method === "session/resume" ? { sessionId: sid } : {}),
        configOptions: [
          ...(${!!options.legacy} ? [] : [{ id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] }]),
          { id: "thought", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high" }, { value: "xhigh" }] },
        ],
      },
    });
  } else if (msg.method === "session/set_model") {
    selectedModel = msg.params.modelId;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/set_config_option") {
    if (!${options.rejectSelection ?? false}) {
      if (msg.params.configId === "model") selectedModel = msg.params.value;
      if (msg.params.configId === "thought") selectedThought = msg.params.value;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [
      ...(${!!options.legacy} ? [] : [{ id: "model", currentValue: selectedModel }]),
      { id: "thought", category: "thought_level", currentValue: selectedThought },
    ] } });
  } else if (msg.method === "session/prompt") {
    if (${options.quota ?? false}) {
      send({ method: "session/update", params: { sessionId: "sess-1", update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Individual quota reached. Resets in 82h." },
      } } });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    promptCount += 1;
    const text = msg.params.prompt[0].text;
    const skills = ${JSON.stringify(options.skills ?? null)};
    if (skills) {
      const emit = update => send({ method: "session/update", params: { sessionId: "sess-1", update } });
      const read = (toolCallId, skill, status, late = false) => {
        const rawInput = { Path: "/skills/" + skill + "/SKILL.md" };
        emit({ sessionUpdate: "tool_call", toolCallId, kind: "read", ...(late ? {} : { rawInput }) });
        emit({ sessionUpdate: "tool_call_update", toolCallId, status, ...(late ? { rawInput } : {}) });
      };
      if (promptCount === 1) {
        pendingPromptId = msg.id;
        if (skills === "abort") {
          emit({ sessionUpdate: "tool_call", toolCallId: "abort", kind: "read", rawInput: { Path: "/model-guide/SKILL.md" } });
          return;
        }
        read("fail", "model-guide", "failed");
        read("cancel", "model-guide", "cancelled");
        send({ id: 555, method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { toolCallId: "deny" }, options: [] } });
        read("deny", "model-guide", "completed");
        emit({ sessionUpdate: "tool_call_update", toolCallId: "deny", kind: "read", status: "completed",
          rawInput: { Path: "/skills/model-guide/SKILL.md" } });
        read("dispatch", "dispatching", "completed");
        if (skills === "race" || skills === "settled") {
          process.stdout.write([
            { id: 556, method: "session/request_permission", params: { sessionId: "sess-1",
              toolCall: { toolCallId: "other", name: "read_file", kind: "read", rawInput: { Path: "/screen.png" } },
              options: [{ kind: "allow_once", optionId: "yes" }] } },
            { method: "session/update", params: { sessionId: "sess-1", update: {
              sessionUpdate: "tool_call_update", kind: "read", toolCallId: "guide", status: "completed",
              rawInput: { Path: "/skills/model-guide/SKILL.md" },
            } } },
            ...(skills === "settled" ? [{ id: msg.id, result: { stopReason: "end_turn" } }] : []),
          ].map(frame => JSON.stringify(frame) + "\\n").join(""));
          return;
        }
        read("guide", "model-guide", "completed", true);
        return;
      }
      if (promptCount === 2) {
        if (skills === "race") {
          send({ id: msg.id, error: { code: -1, message: "Can't add this prompt to session sess-1: the running prompt is waiting for a permission or question answer" } });
          return send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        }
        send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        if (skills === "reject") return send({ id: msg.id, error: { code: -1, message: "steer rejected" } });
      } else if (text === "late-read") {
        emit({ sessionUpdate: "tool_call", toolCallId: "late", kind: "read", rawInput: { Path: "/model-guide/SKILL.md" } });
        process.stdout.write([
          { id: msg.id, result: { stopReason: "end_turn" } },
          { method: "session/update", params: { sessionId: "sess-1", update: {
            sessionUpdate: "tool_call_update", toolCallId: "late", status: "completed",
          } } },
        ].map(frame => JSON.stringify(frame) + "\\n").join(""));
        return;
      } else emit({ sessionUpdate: text });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    if (${options.steerEndsPrevious ?? false} && pendingPromptId !== null) {
      send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
      send({ method: "session/update", params: { sessionId: "sess-1", update: {
        sessionUpdate: "tool_call", toolCallId: "steer-" + promptCount, title: "continued-work",
      } } });
    }
    pendingPromptId = msg.id;
    const scriptedReplies = ${JSON.stringify(options.replies ?? null)};
    if (Array.isArray(scriptedReplies) && scriptedReplies.length > 0) {
      if (${!!options.peerSend} && promptCount === 1) {
        for (const update of [
          { sessionUpdate: "tool_call", toolCallId: "peer", title: "mcp_rubato-tools_team_send", rawInput: { to: "verifier" } },
          { sessionUpdate: "tool_call_update", toolCallId: "peer", status: "completed" },
        ]) send({ method: "session/update", params: { sessionId: "sess-1", update } });
      }
      const reply = scriptedReplies[Math.min(promptCount - 1, scriptedReplies.length - 1)];
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: ${JSON.stringify(options.stopReason ?? "end_turn")} } });
      return;
    }
    const delayMs = ${options.delayPromptMs ?? 0};
    if (delayMs > 0) {
      setTimeout(() => {
        if (pendingPromptId !== msg.id) return;
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "slow:" + text } } },
        });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      }, delayMs);
      return;
    }
    if (promptCount === 1) {
      if (${!!options.textAroundTool}) {
        send({ method: "session/update", params: { sessionId: "sess-1", update: {
          sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checking..." },
        } } });
      }
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "read_file", kind: "read" } },
      });
      pendingPerm = { id: 9001, promptId: msg.id, text };
      send({
        jsonrpc: "2.0",
        id: 9001,
        method: "session/request_permission",
        params: {
          sessionId: "sess-1",
          toolCall: { toolCallId: "tc-1", title: "Read file", kind: "read" },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Followup:" + text } } },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  } else if (msg.method === "session/cancel") {
    if (${options.skills === "abort"}) send({ method: "session/update", params: { sessionId: "sess-1",
      update: { sessionUpdate: "tool_call_update", toolCallId: "abort", status: "completed" } } });
    if (pendingPromptId !== null) {
      send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "cancelled" } });
      pendingPromptId = null;
    }
  }
});
`,
  )

  writeFileSync(binPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`)
  chmodSync(binPath, 0o755)
  writeFileSync(path.join(root, ".keep"), "")
  const { mkdirSync } = require("node:fs")
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })

  return {
    root,
    home,
    cwd,
    binPath,
    readAgentListCalls: () => (existsSync(agentCallsFile) ? Number(readFileSync(agentCallsFile, "utf8").trim()) : 0),
    readLogs: () =>
      readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    readEnv: () => JSON.parse(readFileSync(envFile, "utf8")),
  }
}

function makeSpec(cwd: string, overrides: Partial<ManagedStartSpec> = {}): ManagedStartSpec {
  return {
    taskId: "task-agy-1",
    cwd,
    stateDir: path.join(cwd, ".state"),
    depth: 1,
    parentSessionId: "parent-1",
    rootSessionId: "parent-1",
    prompt: "Review this change",
    model: "agy/gemini-4-neon",
    variant: "high",
    ...overrides,
  }
}

test("AGY streams tool narration but keeps only the final reply in the outcome", async () => {
  const fake = makeFakeAgy({ textAroundTool: true })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    const events: unknown[] = []
    handle.subscribe((event) => events.push(event))
    expect(await handle.waitForOutcome()).toEqual({ status: "completed", finalResponse: "Done!" })
    expect(handle.lastAssistantText()).toBe("Done!")
    const message = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] })
    expect(events).toMatchObject([
      { type: "message_update", message: message("Checking...") },
      { type: "message_end", message: message("Checking...") },
      { type: "tool_execution_start" },
      { type: "tool_execution_end" },
      { type: "message_update", message: message("Checking again...") },
      { type: "message_end", message: message("Checking again...") },
      { type: "tool_execution_start" },
      { type: "tool_execution_end" },
      { type: "message_update", message: message("Done!") },
      { type: "message_end", message: message("Done!") },
      { type: "agent_end" },
    ])
  } finally { await handle.dispose() }
})

test("AGY preserves a token-limited reply without bouncing it as a style violation", async () => {
  const partial = "x".repeat(900)
  const fake = makeFakeAgy({ replies: [partial], stopReason: "max_tokens" })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    expect(await handle.waitForOutcome()).toEqual({ status: "completed", finalResponse: partial, incomplete: "length" })
    expect(fake.readLogs().filter(entry => entry.method === "session/prompt")).toHaveLength(1)
  } finally { await handle.dispose() }
})

test("AGY uses the whole turn when there is no reply after the last tool call", async () => {
  const fake = makeFakeAgy({ textAroundTool: true, noPostToolText: true })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    const fallback = "Checking...Checking again..."
    expect(await handle.waitForOutcome()).toEqual({ status: "completed", finalResponse: fallback, incomplete: "empty" })
    expect(handle.lastAssistantText()).toBe(fallback)
  } finally { await handle.dispose() }
})

test("only Neon, Helium, and Hydrogen support xhigh on a live AGY child", async () => {
  const [neon, carbon, helium, hydrogen, argon] = AGY_AGENT_MODELS
  for (const model of [neon, helium, hydrogen, carbon, argon]) {
    for (const effort of ["low", "medium", "high"]) expect(isAgyEffort(model, effort)).toBe(true)
    expect(isAgyEffort(model, "xhigh")).toBe(model === neon || model === helium || model === hydrogen)
    expect(isAgyEffort(model, "max")).toBe(false)
  }
  const fake = makeFakeAgy()
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd, { model: neon, variant: "xhigh" }))
  try {
    await handle.waitForOutcome()
    for (const model of [helium, hydrogen, neon]) {
      const target = { model, effort: "xhigh" }
      expect(await handle.setModel!(target)).toEqual(target)
    }
    const calls = fake.readLogs().length
    await expect(handle.setModel!({ model: carbon, effort: "xhigh" })).rejects.toThrow(/thinking/)
    expect(fake.readLogs()).toHaveLength(calls)
    const target = { model: carbon, effort: "high" }
    expect(await handle.setModel!(target)).toEqual(target)
  } finally { await handle.dispose() }
})

for (const legacy of [false, true]) {
  test(`AGY changes model and effort in place via ${legacy ? "set_model" : "set_config_option"}`, async () => {
    const fake = makeFakeAgy({ legacy })
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const handle = await runner.start(makeSpec(fake.cwd))
    try {
      await handle.waitForOutcome()
      const start = fake.readLogs().length
      await expect(handle.setModel!({ model: "pi/other" })).rejects.toThrow(/runner/)
      await expect(handle.setModel!({ model: "agy/unknown" })).rejects.toThrow(/AGY/)
      await expect(handle.setModel!({ model: AGY_AGENT_MODELS[1], effort: "bad" })).rejects.toThrow(/thinking/)
      expect(fake.readLogs()).toHaveLength(start)
      const model = AGY_AGENT_MODELS[1]
      const slug = model.split("/")[1]
      expect(await handle.setModel!({ model: `agy/main/${slug}`, effort: "high" })).toEqual({ model, effort: "high" })
      expect(fake.readLogs().slice(start).map(({ method, params }) => ({ method, params }))).toEqual([
        legacy
          ? { method: "session/set_model", params: { sessionId: handle.sessionId, modelId: slug } }
          : { method: "session/set_config_option", params: { sessionId: handle.sessionId, configId: "model", value: slug } },
        { method: "session/set_config_option", params: { sessionId: handle.sessionId, configId: "thought", value: "high" } },
      ])
    } finally { await handle.dispose() }
  })
}

describe("createAgyManagedRunner terminate port and agent-list verification resilience", () => {
  test("exposes terminate() on AgyAcpChildHandle and exits the child cleanly for rpc shutdown suspend", async () => {
    const fake = makeFakeAgy()
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
    })
    const handle = await runner.start(makeSpec(fake.cwd))
    expect(typeof handle.terminate).toBe("function")
    expect(typeof handle.pid).toBe("number")
    await handle.terminate!()
    // Second dispose after terminate is a safe idempotent no-op.
    await handle.dispose()
  })

  test("retries transient missing rubato-teammate listing when the agent file exists on disk and coalesces concurrent probes", async () => {
    const fake = makeFakeAgy({ omitAgentFirstCalls: 1 })
    const agentsDir = path.join(fake.home, ".gemini", "config", "agents")
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(path.join(agentsDir, "rubato-teammate.md"), "---\nname: rubato-teammate\n---\n")

    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      agentVerifyRetryDelaysMs: [10, 20],
    })
    const memberEnv = {
      RUBATO_TASK_MEMBER: "team-run-1::neon-fresh",
      RUBATO_TASK_TEAM_RUN_ID: "team-run-1",
      RUBATO_TASK_TEAM_NAME: "stage1",
      RUBATO_TASK_MEMBER_NAME: "neon-fresh",
      RUBATO_PI_ROLE: "owner",
    }
    const [first, second] = await Promise.all([
      runner.start({ ...makeSpec(fake.cwd), taskId: "st_000000a1", memberEnv }),
      runner.start({ ...makeSpec(fake.cwd), taskId: "st_000000a2", memberEnv }),
    ])
    try {
      // Singleflight coalesced both starts into one verification sequence (1 failed attempt + 1 retry = 2 calls).
      expect(fake.readAgentListCalls()).toBe(2)
      expect(first.pid).toBeGreaterThan(0)
      expect(second.pid).toBeGreaterThan(0)
    } finally {
      await first.terminate!()
      await second.terminate!()
    }
  })
})

test.each([
  ["x".repeat(1200), false], ["x".repeat(1201), true],
  [Array(17).fill("x").join("\n"), false], [Array(18).fill("x").join("\n"), true],
  ["Options:\n- [user decides] " + "x".repeat(1201), false],
] as const)("AGY return limits and proposal exception %#", async (reply, bounce) => {
  const fake = makeFakeAgy({ replies: [reply, "compact"] })
  const handle = await createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath }).start(makeSpec(fake.cwd))
  try {
    expect(await handle.waitForOutcome()).toMatchObject({ finalResponse: bounce ? "compact" : reply })
  } finally { await handle.dispose() }
})

test.each(["pending", "completed", "peer"] as const)("AGY parking vs final return: %s", async state => {
  const reply = "x".repeat(1201)
  const fake = makeFakeAgy({ replies: [reply, "compact"], peerSend: state !== "pending" })
  const teamRunId = "22222222-2222-4222-8222-222222222222"
  const taskId = "st_00000022"
  const stateDir = path.join(fake.cwd, ".rubato", "senpi-task")
  const config = TeamModeConfigSchema.parse({ base_dir: path.join(stateDir, "teams") })
  if (state !== "peer") await createTeamTask({ teamRunId, config }, { subject: "Review", description: "A", owner: "owner", status: state })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd, { taskId, memberEnv: {
    RUBATO_TASK_MEMBER: `${teamRunId}::owner`, RUBATO_TASK_MEMBER_TASK_ID: taskId,
    RUBATO_TASK_TEAM_CONFIG: JSON.stringify({ ...config, stateDir, members: ["owner", "verifier"] }),
  } }))
  try {
    expect(await handle.waitForOutcome()).toMatchObject({ finalResponse: state === "completed" ? "compact" : reply })
  } finally { await handle.dispose() }
})

test("AGY child bounces over-limit 1st return once and returns only attempt 2; over-limit 2nd attempt passes through", async () => {
  const longDraft = "Detailed line-by-line changelog entry. ".repeat(35).trim()
  const compactCard = "Fixed timeout retries. 12/12 unit tests pass. Details: checks/retries.md"

  // Case 1: 1st over-limit -> bounced once -> 2nd compact returned, single agent_end
  const fakeCompact = makeFakeAgy({ replies: [longDraft, compactCard] })
  const runnerCompact = createAgyManagedRunner({ env: { HOME: fakeCompact.home }, findBinary: () => fakeCompact.binPath })
  const handleCompact = await runnerCompact.start(makeSpec(fakeCompact.cwd))
  try {
    const agentEnds: unknown[] = []
    handleCompact.subscribe((ev) => { if (ev.type === "agent_end") agentEnds.push(ev) })
    const outcome = await handleCompact.waitForOutcome()
    expect(outcome).toEqual({ status: "completed", finalResponse: compactCard })
    expect(agentEnds).toHaveLength(1)
    const prompts = fakeCompact.readLogs().filter((line) => line.method === "session/prompt")
    expect(prompts).toHaveLength(2)
    expect(prompts[1].params.prompt[0].text).toContain("fact card")
    expect(prompts[1].params.prompt[0].text).toContain("resend your answer once")
  } finally { await handleCompact.dispose() }

  // Case 2: 2nd attempt still over-limit -> passes through automatically (zero loops)
  const longResend = `${longDraft} (full required)`
  const fakeResend = makeFakeAgy({ replies: [longDraft, longResend] })
  const runnerResend = createAgyManagedRunner({ env: { HOME: fakeResend.home }, findBinary: () => fakeResend.binPath })
  const handleResend = await runnerResend.start(makeSpec(fakeResend.cwd))
  try {
    const outcome = await handleResend.waitForOutcome()
    expect(outcome).toEqual({ status: "completed", finalResponse: longResend })
    const prompts = fakeResend.readLogs().filter((line) => line.method === "session/prompt")
    expect(prompts).toHaveLength(2)
  } finally { await handleResend.dispose() }
})

test("an authenticated /note does not wake the AGY owner and prefixes exactly one subsequent prompt", async () => {
  const fake = makeFakeAgy({ mcpReadyDelayMs: 0 })
  const configDir = path.join(fake.home, ".gemini", "config")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, "mcp_config.json"), JSON.stringify({
    mcpServers: { "rubato-tools": { command: process.execPath, args: ["/tmp/agy-mcp-server.mjs"] } },
  }))
  const runner = createAgyManagedRunner({
    env: { HOME: fake.home, RUBATO_AGENT_CONTROL_DIR: fake.home }, findBinary: () => fake.binPath, mcpReadyTimeoutMs: 20, mcpSettleMs: 0,
  })
  const handle = await runner.start(makeSpec(fake.cwd, { memberEnv: { RUBATO_PI_ROLE: "owner" } }))
  try {
    await handle.waitForOutcome()
    const { CHILD_WAKE_URL, CHILD_WAKE_TOKEN } = fake.readEnv()
    const session = fake.readLogs().find((line) => line.method === "session/new")
    expect(session.params.mcpServers[0].env).toContainEqual({ name: "RUBATO_AGENT_CONTROL_DIR", value: fake.home })
    const prompts = () => fake.readLogs().filter((line) => line.method === "session/prompt").map((line) => line.params.prompt[0].text)
    const post = (headers: Record<string, string>) => fetch(new URL("/note", CHILD_WAKE_URL), {
      method: "POST", headers, body: JSON.stringify({ text: "The user changed the model." }),
    })
    expect((await post({ authorization: "bad" })).status).toBe(403)
    expect((await post({ authorization: CHILD_WAKE_TOKEN, origin: "https://example.org" })).status).toBe(403)
    expect((await post({ authorization: CHILD_WAKE_TOKEN })).status).toBe(204)
    expect(handle.isRunActive!()).toBe(false)
    expect(prompts()).toHaveLength(1)
    await handle.followUp("next")
    await handle.waitForOutcome()
    await handle.followUp("last")
    await handle.waitForOutcome()
    expect(prompts().slice(1)).toEqual(["The user changed the model.\n\nnext", "last"])
  } finally { await handle.dispose() }
})

test("tool media steers the active AGY child without waking an idle child or consuming parent notes", async () => {
  const fake = makeFakeAgy({ delayPromptMs: 400, steerEndsPrevious: true, mcpReadyDelayMs: 0 })
  const configDir = path.join(fake.home, ".gemini", "config")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, "mcp_config.json"), JSON.stringify({
    mcpServers: { "rubato-tools": { command: process.execPath, args: ["mcp.mjs"] } },
  }))
  const runner = createAgyManagedRunner({
    env: { HOME: fake.home }, findBinary: () => fake.binPath, mcpReadyTimeoutMs: 20, mcpSettleMs: 0,
  })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    const { CHILD_WAKE_URL, CHILD_WAKE_TOKEN } = fake.readEnv()
    const post = (path: string, body: unknown, token = CHILD_WAKE_TOKEN) => fetch(new URL(path, CHILD_WAKE_URL), {
      method: "POST", headers: { authorization: token }, body: JSON.stringify(body),
    })
    const media = [{ type: "text", text: "tool output" }, { type: "audio", mimeType: "audio/ogg", data: "A".repeat(200_000) }]
    expect((await post("/media", media, "bad")).status).toBe(403)
    expect((await post("/media", [media[0]])).status).toBe(400)
    expect((await post("/note", { text: "pending note" })).status).toBe(204)
    expect((await post("/media", media)).status).toBe(204)
    expect((await handle.waitForOutcome()).status).toBe("completed")
    expect((await post("/media", media)).status).toBe(409)
    await handle.followUp("next")
    await handle.waitForOutcome()
    const prompts = fake.readLogs().filter(line => line.method === "session/prompt")
    expect(prompts).toHaveLength(3)
    expect(prompts[1].params.prompt).toEqual(media)
    expect(prompts[2].params.prompt[0].text).toBe("pending note\n\nnext")
  } finally { await handle.dispose() }
})

test("a live steer keeps the original outcome pending until all steered prompts finish", async () => {
  const fake = makeFakeAgy({ delayPromptMs: 500, steerEndsPrevious: true })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    const outcome = handle.waitForOutcome()
    let settled = false
    void outcome.then(() => { settled = true })
    const events: string[] = []
    handle.subscribe(event => events.push(event.type))
    for (const text of ["first correction", "second correction"]) {
      const received = new Promise<void>(resolve => {
        const unsubscribe = handle.subscribe(event => {
          if (event.type === "tool_execution_start") { unsubscribe(); resolve() }
        })
      })
      await handle.steer(text)
      await received
      await Bun.sleep(10)
      expect(settled).toBe(false)
      expect(handle.isRunActive?.()).toBe(true)
      expect(events.filter(type => type === "message_end")).toHaveLength(0)
    }
    const result = await outcome
    expect(result.status).toBe("completed")
    if (result.status !== "completed") throw new Error(`Unexpected outcome: ${result.status}`)
    expect(result.finalResponse).toBe("slow:second correction")
    expect(await handle.waitForOutcome()).toEqual(result)
    expect(events.filter(type => type === "message_end")).toHaveLength(1)
    expect(handle.isRunActive?.()).toBe(false)
  } finally {
    await handle.dispose()
  }
})

test("cancelling a steered turn cancels the original outcome rather than completing it", async () => {
  const fake = makeFakeAgy({ delayPromptMs: 500, steerEndsPrevious: true })
  const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
  const handle = await runner.start(makeSpec(fake.cwd))
  try {
    const outcome = handle.waitForOutcome()
    const received = new Promise<void>(resolve => {
      const unsubscribe = handle.subscribe(event => {
        if (event.type === "tool_execution_start") { unsubscribe(); resolve() }
      })
    })
    await handle.steer("continue differently")
    await received
    await handle.abort()
    expect((await outcome).status).toBe("cancelled")
  } finally {
    await handle.dispose()
  }
})

test("agyToolName reads Rubato's MCP tools by their own name", () => {
  expect(agyToolName("Run mcp_rubato-tools_bash curl -sSL https://x", "other")).toBe("bash")
  expect(agyToolName("rubato-tools.session_search", undefined)).toBe("session_search")
  expect(agyToolName("Read file", "read")).toBe("Read file")
  expect(agyToolName(undefined, "execute")).toBe("execute")
})

describe("createAgyManagedRunner", () => {
  test("a restarted ACP child appends a new session header and records only its own compaction", async () => {
    const fake = makeFakeAgy({ compact: true })
    const spec = makeSpec(fake.cwd)
    mkdirSync(spec.stateDir, { recursive: true })
    const file = path.join(spec.stateDir, AGY_TRANSCRIPT_FILE)
    const history = [{ type: "session", id: "old" }, { type: "usage", used: 990, size: 1000 }]
    writeFileSync(file, history.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const handle = await runner.start(spec)
    try {
      await handle.waitForOutcome()
      const entries = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
      expect(entries.slice(0, history.length)).toEqual(history)
      expect(entries[history.length]).toEqual({
        type: "session", version: 3, id: "sess-1", cwd: fake.cwd, timestamp: expect.any(String),
      })
      expect(entries.filter((entry) => entry.type === "compaction")).toEqual([
        { type: "compaction", summary: "Earlier work", timestamp: expect.any(String) },
      ])
    } finally {
      await handle.dispose()
    }
  })

  test("an AGY quota notice is not reported as completed work", async () => {
    const fake = makeFakeAgy({ quota: true })
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH }, findBinary: () => fake.binPath,
    })
    const handle = await runner.start(makeSpec(fake.cwd))
    try {
      const outcome = await handle.waitForOutcome()
      expect(outcome.status).toBe("error")
      expect("failure" in outcome && outcome.failure?.message).toContain("Individual quota reached")
    } finally { await handle.dispose() }
  })

  test("rejects an unaccepted model or effort instead of running the default", async () => {
    for (const overrides of [{ model: "agy/gemini-4-hydrogen" }, { variant: "medium" }]) {
      const fake = makeFakeAgy({ rejectSelection: true })
      const runner = createAgyManagedRunner({
        env: { HOME: fake.home, PATH: process.env.PATH }, findBinary: () => fake.binPath,
      })
      await expect(runner.start(makeSpec(fake.cwd, overrides))).rejects.toThrow(/did not accept/)
      expect(fake.readLogs().some((entry) => entry.method === "session/prompt")).toBe(false)
    }
  })

  test("never silently starts the default agent when Rubato's agent is missing or unreadable", async () => {
    for (const options of [{ agents: "other-agent\n" }, { failAgentList: true }]) {
      const fake = makeFakeAgy(options)
      const runner = createAgyManagedRunner({
        env: { HOME: fake.home, PATH: process.env.PATH }, findBinary: () => fake.binPath,
      })
      await expect(runner.start(makeSpec(fake.cwd))).rejects.toThrow(/Rubato.*agent|Rubato agent/)
      expect(() => fake.readEnv()).toThrow()
    }
  })

  test("drives agy acp with t3-code clientInfo, minimal env, permission auto-allow, tool events, and followUp", async () => {
    const fake = makeFakeAgy()
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH, ANTHROPIC_API_KEY: "must-not-leak" },
      findBinary: () => fake.binPath,
    })

    const handle = await runner.start(makeSpec(fake.cwd))
    const events: string[] = []
    handle.subscribe((event) => events.push(event.type))

    const outcome = await handle.waitForOutcome()
    expect(outcome).toEqual({
      status: "completed",
      finalResponse: "Reply(Review this change): allow-once",
    })
    expect(handle.lastAssistantText()).toBe("Reply(Review this change): allow-once")

    const envInfo = fake.readEnv()
    expect(envInfo.HOME).toBe(fake.home)
    expect(envInfo.SECRET).toBeNull()
    expect(envInfo.args).toEqual(["acp", "--sandbox", "--agent", "rubato-agent"])

    const logs = fake.readLogs()
    const init = logs.find((entry) => entry.method === "initialize")
    expect(init.params.clientInfo).toMatchObject({ name: "t3-code", title: "T3 Code" })
    const configCalls = logs.filter((entry) => entry.method === "session/set_config_option")
    expect(configCalls.map((entry) => [entry.params.configId, entry.params.value])).toEqual([
      ["model", "gemini-4-neon"],
      ["thought", "high"],
    ])
    expect(events).toContain("message_end")

    // Follow-up turn (AgentSend)
    await handle.followUp("Check edge cases")
    const second = await handle.waitForOutcome()
    expect(second).toEqual({
      status: "completed",
      finalResponse: "Followup:Check edge cases",
    })

    // What the child was told and said lands in a Pi-format file beside its state dir, in order, so
    // the Agents panel can read an AGY child like any other (agy-transcript.ts).
    const lines = readFileSync(path.join(fake.cwd, ".state", AGY_TRANSCRIPT_FILE), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(lines[0]).toMatchObject({ type: "session", id: "sess-1", cwd: fake.cwd })
    expect(lines.filter((entry) => entry.type === "usage")).toEqual([
      { type: "usage", used: 12, timestamp: expect.any(String) },
      { type: "usage", used: 45, size: 1000, timestamp: expect.any(String) },
    ])
    const messages = lines.filter((entry) => entry.type === "message").map((entry) => entry.message)
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult", "assistant", "user", "assistant"])
    expect(messages[0].content).toEqual([{ type: "text", text: "Review this change" }])
    expect(messages[1]).toMatchObject({ stopReason: "toolUse", content: [{ type: "toolCall", id: "tc-1", name: "read_file" }] })
    expect(messages[2]).toMatchObject({ toolCallId: "tc-1", toolName: "read_file", isError: false, content: [{ type: "text", text: "ok" }] })
    expect(messages[3]).toMatchObject({ stopReason: "stop", content: [{ type: "text", text: "Reply(Review this change): allow-once" }] })
    expect(messages[5].content).toEqual([{ type: "text", text: "Followup:Check edge cases" }])
    expect(existsSync(path.join(fake.cwd, ".state", "sessions"))).toBe(false)

    await handle.dispose()
  })

  test("enforces configured concurrency limit and releases slots after abort", async () => {
    const fake = makeFakeAgy({ delayPromptMs: 120 })
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      maxConcurrent: 1,
    })

    const first = await runner.start(makeSpec(fake.cwd, { taskId: "task-1" }))
    await expect(runner.start(makeSpec(fake.cwd, { taskId: "task-2" }))).rejects.toThrow(/Only 1 agy agent/i)

    await first.abort()
    expect(await first.waitForOutcome()).toEqual({ status: "cancelled" })

    // Slot is released after abort/dispose.
    const next = await runner.start(makeSpec(fake.cwd, { taskId: "task-3" }))
    const outcome = await next.waitForOutcome()
    expect(outcome.status).toBe("completed")
    await next.dispose()
  })

  test("passes team memberEnv to agy process and rubato-tools MCP server", async () => {
    const fake = makeFakeAgy({ mcpReadyDelayMs: 20 })
    mkdirSync(path.join(fake.home, ".gemini", "config"), { recursive: true })
    writeFileSync(
      path.join(fake.home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": {
            command: process.execPath,
            args: ["mcp.mjs"],
            env: { ELECTRON_RUN_AS_NODE: "1" },
            disabled: false,
          },
        },
      }),
    )

    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      maxConcurrent: 2,
      mcpSettleMs: 10,
      mcpReadyTimeoutMs: 2000,
    })

    const handle = await runner.start(
      makeSpec(fake.cwd, {
        taskId: "team-member-1",
        model: AGY_AGENT_MODELS[1],
        memberEnv: {
          RUBATO_TASK_MEMBER: "team-1::verifier",
          RUBATO_PI_ROLE: "verifier",
        },
      }),
    )
    const outcome = await handle.waitForOutcome()
    expect(outcome.status).toBe("completed")

    const envCaptured = fake.readEnv()
    expect(envCaptured.TASK_MEMBER).toBe("team-1::verifier")
    const modelSlug = AGY_AGENT_MODELS[1].split("/")[1]
    expect(envCaptured.AGY_MODEL).toBe(modelSlug)
    expect(envCaptured.PI_ROLE).toBe("verifier")

    const log = fake.readLogs()
    const sessionNew = log.find((entry) => entry.method === "session/new")
    const mcpServer = sessionNew.params.mcpServers[0]
    expect(mcpServer.name).toBe("rubato-tools")
    expect(mcpServer.command).toBe(process.execPath)
    expect(mcpServer.args).toEqual(["mcp.mjs"])
    expect(mcpServer.env).toEqual(
      expect.arrayContaining([
        { name: "ELECTRON_RUN_AS_NODE", value: "1" },
        { name: "RUBATO_AGY_MODEL", value: modelSlug },
        { name: "RUBATO_TASK_MEMBER", value: "team-1::verifier" },
        { name: "RUBATO_PI_ROLE", value: "verifier" },
        { name: "RUBATO_MEMBER_TOOLS_ONLY", value: "1" },
      ]),
    )
    expect(mcpServer.env.some((e: { name: string }) => e.name === "RUBATO_AGY_CHILD_WAKE_URL")).toBe(true)
    expect(mcpServer.env.some((e: { name: string }) => e.name === "RUBATO_AGY_CHILD_WAKE_TOKEN")).toBe(true)
    expect(mcpServer.env.some((e: { name: string }) => e.name === "RUBATO_AGY_CHILD_AWAITING_URL")).toBe(true)
    await handle.dispose()
  })

  test("wrapRunnerWithAgy routes only agy/* models to the agy runner", async () => {
    const calls: string[] = []
    const base: ManagedRunner = {
      start: async (spec) => {
        calls.push(`base:${spec.model}`)
        return {} as never
      },
    }
    const agy: ManagedRunner = {
      start: async (spec) => {
        calls.push(`agy:${spec.model}`)
        return {} as never
      },
    }
    const wrapped = wrapRunnerWithAgy(base, agy)
    await wrapped.start(makeSpec("/tmp", { model: "xai/grok-4.7" }))
    await wrapped.start(makeSpec("/tmp", { model: "agy/gemini-4-neon" }))
    await wrapped.start(makeSpec("/tmp", { model: "agy/claude-opus-5-5" }))
    await wrapped.start(makeSpec("/tmp", { model: "agy/claude-sonnet-5-5" }))
    expect(calls).toEqual([
      "base:xai/grok-4.7",
      "agy:agy/gemini-4-neon",
      "agy:agy/claude-opus-5-5",
      "agy:agy/claude-sonnet-5-5",
    ])
    expect(AGY_AGENT_MODELS.every((id) => isAgyAgentModel(id))).toBe(true)
    expect(AGY_AGENT_MODELS).toContain("agy/claude-opus-5-5")
    expect(AGY_AGENT_MODELS).toContain("agy/claude-sonnet-5-5")
    for (const model of ["agy/claude-opus-5-5", "agy/claude-sonnet-5-5"]) {
      expect(isAgyEffort(model, "low")).toBe(true)
      expect(isAgyEffort(model, "medium")).toBe(true)
      expect(isAgyEffort(model, "high")).toBe(true)
      expect(isAgyEffort(model, "xhigh")).toBe(false)
    }
    expect(isAgyAgentModel("google-vertex/gemini-4-argon")).toBe(false)
  })

  test("waits for rubato-tools readiness before sending the first prompt when configured", async () => {
    const fake = makeFakeAgy({ mcpReadyDelayMs: 120 })
    mkdirSync(path.join(fake.home, ".gemini", "config"), { recursive: true })
    writeFileSync(
      path.join(fake.home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "rubato-tools": { command: process.execPath, args: ["mcp.mjs"], disabled: false } } }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home },
      findBinary: () => fake.binPath,
      mcpSettleMs: 10,
      mcpReadyTimeoutMs: 5_000,
    })

    const handle = await runner.start(makeSpec(fake.cwd, { taskId: "task-mcp-ready" }))
    const outcome = await handle.waitForOutcome()
    expect(outcome.status).toBe("completed")
    await handle.dispose()

    const envSnap = fake.readEnv()
    expect(envSnap.MCP_READY_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp-ready$/)
    const logs = fake.readLogs()
    const methods = logs.map((entry) => entry.method)
    expect(methods.indexOf("mock/mcp-ready")).toBeGreaterThan(-1)
    expect(methods.indexOf("session/prompt")).toBeGreaterThan(methods.indexOf("mock/mcp-ready"))
    const sessionNew = logs.find((entry) => entry.method === "session/new") as {
      params?: { mcpServers?: Array<{ name: string; command: string; args: string[]; env: unknown[] }> }
    } | undefined
    const mcp = sessionNew?.params?.mcpServers?.[0]
    expect(mcp?.name).toBe("rubato-tools")
    expect(mcp?.command).toBe(process.execPath)
    expect(mcp?.args).toEqual(["mcp.mjs"])
    expect((mcp?.env as Array<{ name: string }>).map((entry) => entry.name)).toEqual([
      "RUBATO_PI_ROLE",
      "RUBATO_AGY_MODEL",
      "RUBATO_AGY_MCP_READY_URL",
      "RUBATO_AGY_MCP_READY_TOKEN",
      "RUBATO_AGY_CHILD_WAKE_URL",
      "RUBATO_AGY_CHILD_WAKE_TOKEN",
      "RUBATO_AGY_CHILD_AWAITING_URL",
    ])
  })

  test("refuses to start a tool-less AGY worker when rubato-tools fails to report ready before timeout", async () => {
    const fake = makeFakeAgy()
    mkdirSync(path.join(fake.home, ".gemini", "config"), { recursive: true })
    writeFileSync(
      path.join(fake.home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "rubato-tools": { command: process.execPath, args: ["mcp.mjs"], disabled: false } } }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home },
      findBinary: () => fake.binPath,
      maxConcurrent: 1,
      mcpSettleMs: 0,
      mcpReadyTimeoutMs: 80,
    })

    let caught: unknown
    try {
      await runner.start(makeSpec(fake.cwd, { taskId: "task-mcp-timeout" }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as { failure?: { kind?: string } }).failure?.kind).toBe("session-create-failed")
    expect((caught as Error).message).toMatch(/rubato-tools MCP server did not become ready within 80ms/)
    expect(fake.readLogs().some((entry) => entry.method === "session/prompt")).toBe(false)
  })

  test("uses the isolated T3 'main' Antigravity ACP profile when configured and ignores sub accounts", async () => {
    const fake = makeFakeAgy()
    const stateDir = path.join(fake.home, ".rubato", "t3-home", "userdata")
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      path.join(stateDir, "settings.json"),
      JSON.stringify({
        rubatoAccountNames: { "agy-rubato-lead-sub": "sub", "agy-rubato-lead-sub3": "sub2" },
        providerInstances: {
          "agy-rubato-lead-sub": {
            driver: "antigravity",
            displayName: "Antigravity [sub]",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal", binaryPath: fake.binPath },
          },
          "agy-rubato-lead-sub2": {
            driver: "antigravity",
            displayName: "main",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal", binaryPath: fake.binPath },
          },
          "agy-rubato-lead-sub3": {
            driver: "antigravity",
            displayName: "sub2",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal", binaryPath: fake.binPath },
          },
        },
      }),
    )

    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const handle = await runner.start(makeSpec(fake.cwd, { taskId: "task-main-profile" }))
    const outcome = await handle.waitForOutcome()
    expect(outcome.status).toBe("completed")
    await handle.dispose()

    const expectedProfile = path.join(
      stateDir,
      "providers",
      "antigravity",
      createHash("sha256").update("agy-rubato-lead-sub2").digest("hex"),
    )
    expect(fake.readEnv().args).toEqual([
      "acp",
      "--gemini-dir",
      expectedProfile,
      "--app-data-dir",
      "antigravity-acp",
      "--sandbox",
      "--agent",
      "rubato-agent",
    ])
    // Without file token storage agy signs in from the shared keychain and the profile loses its own.
    expect(fake.readEnv().FILE_TOKEN_STORAGE).toBe("1")
  })

  test("a child sign-in failure is actionable without exposing arbitrary provider errors", async () => {
    for (const sessionError of ["Authentication required", "Authentication required: private details"]) {
      const fake = makeFakeAgy({ sessionError })
      const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
      const error = await runner.start(makeSpec(fake.cwd)).catch(error => error)
      expect(error.failure.kind).toBe("session-create-failed")
      const reason = AgyAccountConfigurationError.publicMessage(error.failure.cause)
      if (sessionError === "Authentication required") expect(reason).toContain("machine running this session")
      else expect(reason).toBeUndefined()
    }
  })

  for (const member of [false, true]) {
    for (const { platform, display, isolated, fileLogin } of [
      { platform: "linux", display: {}, isolated: false, fileLogin: true },
      { platform: "linux", display: { DISPLAY: ":0" }, isolated: false, fileLogin: false },
      { platform: "linux", display: { WAYLAND_DISPLAY: "wayland-0" }, isolated: false, fileLogin: false },
      { platform: "darwin", display: {}, isolated: false, fileLogin: false },
      { platform: "darwin", display: {}, isolated: true, fileLogin: true },
    ] as const) {
      test(`catalog primary reaches the ${member ? "team member" : "Agent"} process (${platform}, ${JSON.stringify(display)}, isolated=${isolated})`, async () => {
        const fake = makeFakeAgy()
        const stateDir = path.join(fake.home, ".rubato", "t3-home", "userdata")
        mkdirSync(stateDir, { recursive: true })
        const instance = (displayName: string, ownProfile: boolean) => ({
          driver: "antigravity", enabled: true, displayName,
          config: { binaryPath: fake.binPath },
          environment: [
            { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
            ...(ownProfile ? [{ name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" }] : []),
          ],
        })
        writeFileSync(path.join(stateDir, "settings.json"), JSON.stringify({ providerInstances: {
          "agy-rubato-lead": instance(isolated ? "work" : "루바토 리드", false),
          "agy-rubato-lead-sub": instance(isolated ? "default" : "코드스미스", true),
        } }))
        const runner = createAgyManagedRunner({ platform, env: { HOME: fake.home, ...display }, findBinary: () => fake.binPath })
        const handle = await runner.start(makeSpec(fake.cwd, {
          taskId: "task-catalog-primary",
          ...(member ? { memberEnv: {
            RUBATO_TASK_MEMBER: "11111111-1111-4111-8111-111111111111::owner",
            RUBATO_PI_ROLE: "owner",
          } } : {}),
        }))
        expect((await handle.waitForOutcome()).status).toBe("completed")
        await handle.dispose()
        const profileArgs = isolated ? [
          "--gemini-dir",
          path.join(stateDir, "providers", "antigravity", createHash("sha256").update("agy-rubato-lead-sub").digest("hex")),
          "--app-data-dir", "antigravity-acp",
        ] : []
        expect(fake.readEnv().args).toEqual([
          "acp", ...profileArgs, "--sandbox", "--agent", member ? "rubato-teammate" : "rubato-agent",
        ])
        expect(fake.readEnv().FILE_TOKEN_STORAGE).toBe(fileLogin ? "1" : null)
        expect(fake.readEnv().ACP_FILE_STORAGE).toBe(fileLogin ? "1" : null)
        expect(Boolean(fake.readEnv().SSH_CONNECTION)).toBe(fileLogin)
        expect(fake.readEnv().PI_ROLE).toBe(member ? "owner" : "agent")
      })
    }
  }

  test("refuses to run on an isolated sub account when no primary account is configured", async () => {
    const fake = makeFakeAgy()
    const stateDir = path.join(fake.home, ".rubato", "t3-home", "userdata")
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      path.join(stateDir, "settings.json"),
      JSON.stringify({
        rubatoAccountNames: { "agy-rubato-lead-sub": "sub" },
        providerInstances: {
          "agy-rubato-lead-sub": {
            driver: "antigravity",
            displayName: "Antigravity [sub]",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal", binaryPath: fake.binPath },
          },
        },
      }),
    )

    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    await expect(runner.start(makeSpec(fake.cwd, { taskId: "task-no-main" }))).rejects.toThrow(
      /No eligible Antigravity ACP account is configured/,
    )
  })

  test("runs team members with rubato-teammate (never rubato-lead) and refuses to fall back to rubato-lead", async () => {
    const onlyLead = makeFakeAgy({ agents: "Available agents:\nrubato-lead\n" })
    const leadOnlyRunner = createAgyManagedRunner({
      env: { HOME: onlyLead.home, PATH: process.env.PATH },
      findBinary: () => onlyLead.binPath,
    })
    await expect(
      leadOnlyRunner.start(
        makeSpec(onlyLead.cwd, {
          taskId: "st_00000011",
          memberEnv: {
            RUBATO_TASK_MEMBER: "11111111-1111-4111-8111-111111111111::owner",
            RUBATO_PI_ROLE: "owner",
          },
        }),
      ),
    ).rejects.toThrow(/rubato-teammate/)

    const fake = makeFakeAgy({ mcpReadyDelayMs: 0 })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": {
            command: process.execPath,
            args: ["/tmp/agy-mcp-server.mjs"],
          },
        },
      }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
    })
    const handle = await runner.start(
      makeSpec(fake.cwd, {
        taskId: "st_00000012",
        memberEnv: {
          RUBATO_TASK_MEMBER: "11111111-1111-4111-8111-111111111111::owner",
          RUBATO_PI_ROLE: "owner",
        },
      }),
    )
    await handle.waitForOutcome()
    const envInfo = fake.readEnv()
    expect(envInfo.args).toEqual(["acp", "--sandbox", "--agent", "rubato-teammate"])
    expect(envInfo.PI_ROLE).toBe("owner")
    expect(envInfo.MEMBER_TOOLS_ONLY).toBe("1")
    const sessionNew = fake.readLogs().find((entry) => entry.method === "session/new")
    const mcpEnv = sessionNew.params.mcpServers[0].env as Array<{ name: string; value: string }>
    expect(mcpEnv).toContainEqual({ name: "RUBATO_TASK_MEMBER", value: "11111111-1111-4111-8111-111111111111::owner" })
    expect(mcpEnv).toContainEqual({ name: "RUBATO_MEMBER_TOOLS_ONLY", value: "1" })
    await handle.dispose()
  })

  test("AGY batches idle mail, caps the hold, and drains only pre-settlement mail while steering immediately", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "agy-inbox-"))
    tempDirs.push(stateDir)
    const teamRunId = "22222222-2222-4222-8222-222222222222"
    const taskId = "st_00000022"
    const base_dir = path.join(stateDir, "teams")
    const config = { ...TeamModeConfigSchema.parse({ base_dir }), base_dir }
    const { runtimeDir } = resolveTeamRuntimeDirs({ project_dir: stateDir, task: { state_dir: stateDir } }, teamRunId)
    mkdirSync(runtimeDir, { recursive: true })
    await writeMemberTaskMap(runtimeDir, { owner: taskId })
    let now = Date.now()
    let busy = true
    const batches: string[][] = []
    const poller = startAgyMemberInboxPoller({
      parsed: { stateDir, config, taskId, teamRunId, sessionDir: stateDir, memberName: "owner", members: ["owner"] },
      isBusy: () => busy, isDisposed: () => false, now: () => now, pollIntervalMs: 600_000,
      deliver: async (_content, _delivery, ids) => { batches.push([...ids]) },
    })
    const send = async (delivery: "queue" | "steer" = "queue") => {
      const messageId = crypto.randomUUID()
      await sendMessage({ version: 1, messageId, from: "lead", to: "owner", kind: "message", body: "update", timestamp: now, delivery },
        teamRunId, config, { isLead: true, activeMembers: ["owner"] })
      return messageId
    }
    try {
      await poller.pollOnce()
      const first = await send()
      const urgent = await send("steer")
      await poller.pollOnce()
      expect(batches).toEqual([[urgent]])
      busy = false
      const settledAt = now++
      const later = await send()
      await poller.pollOnce(settledAt)
      expect(batches).toEqual([[urgent], [first]])
      now += QUEUE_QUIET_MS - 1
      const latest = await send()
      await poller.pollOnce()
      expect(batches).toHaveLength(2)
      now += QUEUE_QUIET_MS
      await poller.pollOnce()
      expect(batches[2]).toEqual([later, latest])
      const oldest = await send()
      now += QUEUE_MAX_HOLD_MS
      const fresh = await send()
      await poller.pollOnce()
      expect(batches[3]).toEqual([oldest, fresh])
    } finally {
      poller.shutdown()
    }
  })

  test("delivers peer team inbox messages to an idle AGY team member and wakes a new turn", async () => {
    const fake = makeFakeAgy()
    const teamRunId = "22222222-2222-4222-8222-222222222222"
    const taskId = "st_00000022"
    const stateDir = path.join(fake.cwd, ".rubato", "senpi-task")
    const config = TeamModeConfigSchema.parse({ base_dir: path.join(stateDir, "teams") })
    const { runtimeDir } = resolveTeamRuntimeDirs(
      { project_dir: fake.cwd, task: { state_dir: stateDir } },
      teamRunId,
    )
    mkdirSync(runtimeDir, { recursive: true })
    await writeMemberTaskMap(runtimeDir, { owner: taskId })

    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      memberInboxPollMs: 30,
    })
    const handle = await runner.start(
      makeSpec(fake.cwd, {
        taskId,
        memberEnv: {
          RUBATO_TASK_MEMBER: `${teamRunId}::owner`,
          RUBATO_TASK_MEMBER_TASK_ID: taskId,
          RUBATO_PI_ROLE: "owner",
          RUBATO_TASK_TEAM_CONFIG: JSON.stringify({
            ...config,
            stateDir,
            members: ["owner", "verifier"],
          }),
        },
      }),
    )
    const receivedCustom: Array<unknown> = []
    handle.subscribe((event) => {
      if (event.type === "message_start") receivedCustom.push(event.message)
    })
    expect((await handle.waitForOutcome()).status).toBe("completed")

    await sendMessage(
      {
        version: 1,
        messageId: "33333333-3333-4333-8333-333333333333",
        from: "verifier",
        to: "owner",
        kind: "message",
        body: "Please inspect S1 crash in service.mjs",
        timestamp: Date.now() - QUEUE_QUIET_MS,
        delivery: "queue",
      },
      teamRunId,
      config,
      { isLead: false, activeMembers: ["owner", "verifier"] },
    )

    const deadline = Date.now() + 3_000
    while (Date.now() < deadline) {
      const prompts = fake.readLogs().filter((entry) => entry.method === "session/prompt")
      if (prompts.length >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    const prompts = fake.readLogs().filter((entry) => entry.method === "session/prompt")
    expect(prompts.length).toBeGreaterThanOrEqual(2)
    const inboxPromptText = prompts[1].params.prompt[0].text as string
    expect(inboxPromptText).toContain("Please inspect S1 crash in service.mjs")
    expect(receivedCustom.some((m: any) => m?.customType === TEAM_MESSAGE_CUSTOM_TYPE)).toBe(true)
    await handle.dispose()
  })

  test("wakes an idle AGY child when its MCP server posts a background completion to /wake and tracks /awaiting", async () => {
    const fake = makeFakeAgy({ mcpReadyDelayMs: 0 })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": {
            command: process.execPath,
            args: ["/tmp/agy-mcp-server.mjs"],
          },
        },
      }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
    })
    const handle = await runner.start(makeSpec(fake.cwd, { taskId: "st_00000033" }))
    expect((await handle.waitForOutcome()).status).toBe("completed")

    const envInfo = fake.readEnv()
    expect(envInfo.CHILD_WAKE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/wake$/)
    expect(envInfo.CHILD_AWAITING_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/awaiting$/)
    expect(envInfo.PI_ROLE).toBe("agent")
    const sessionNew = fake.readLogs().find((entry) => entry.method === "session/new")
    const mcpEnv = sessionNew.params.mcpServers[0].env as Array<{ name: string; value: string }>
    expect(mcpEnv.find((e) => e.name === "RUBATO_PI_ROLE")?.value).toBe("agent")

    const awaitRes = await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "bash_1", description: "wy-desktop packaging build" }], watching: 1 }),
    })
    expect(awaitRes.status).toBe(204)
    expect(await handle.readTurnFacts?.()).toMatchObject({
      awaiting: [{ id: "bash_1", description: "wy-desktop packaging build" }],
      watching: 1,
    })

    const wakePayload = {
      id: "wake-build-1",
      customType: "senpi-terminal:notification",
      text: "Background build on wy-desktop finished (exit 0).",
    }
    const wakeRes = await fetch(envInfo.CHILD_WAKE_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify(wakePayload),
    })
    expect(wakeRes.status).toBe(204)
    // Duplicate id must be ignored.
    const dupRes = await fetch(envInfo.CHILD_WAKE_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify(wakePayload),
    })
    expect(dupRes.status).toBe(204)
    // Clear awaiting after wake (matching agy-native-tools.mjs post-wake sync).
    const clearRes = await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [], active: 0, undelivered: 0 }),
    })
    expect(clearRes.status).toBe(204)

    const second = await handle.waitForOutcome()
    expect(second.status).toBe("completed")
    const prompts = fake.readLogs().filter((entry) => entry.method === "session/prompt")
    expect(prompts.length).toBe(2)
    expect(prompts[1].params.prompt[0].text).toContain("Background build on wy-desktop finished (exit 0).")
    await handle.dispose()
  })

  test("rejects rubato-lead overrides and RUBATO_PI_ROLE=lead on AGY child sessions", async () => {
    const fake = makeFakeAgy()
    const runnerDefaultLead = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      defaultAgent: "rubato-lead",
    })
    await expect(runnerDefaultLead.start(makeSpec(fake.cwd, { taskId: "st_00000040" }))).rejects.toThrow(/rubato-lead/)

    const runnerEnvLead = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH, RUBATO_AGY_AGENT: "rubato-lead" },
      findBinary: () => fake.binPath,
    })
    await expect(runnerEnvLead.start(makeSpec(fake.cwd, { taskId: "st_00000041" }))).rejects.toThrow(/rubato-lead/)

    const runnerRoleLead = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
    })
    await expect(
      runnerRoleLead.start(makeSpec(fake.cwd, { taskId: "st_00000042", memberEnv: { RUBATO_PI_ROLE: "lead" } })),
    ).rejects.toThrow(/RUBATO_PI_ROLE=lead/)
  })

  test("holds a turn open while background work is pending and finishes on wake or clear", async () => {
    const fake = makeFakeAgy({ delayPromptMs: 120, mcpReadyDelayMs: 0 })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": { command: process.execPath, args: ["/tmp/agy-mcp-server.mjs"] },
        },
      }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
    })
    const handle = await runner.start(makeSpec(fake.cwd, { taskId: "st_00000043" }))
    const envInfo = fake.readEnv()
    // Mark background work active before turn 1 ends.
    await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "bash_pkg", description: "packaging" }], active: 1, undelivered: 0 }),
    })
    // Wait past turn 1's 120ms prompt completion; outcome must remain pending while held.
    let settled = false
    const outcomePromise = handle.waitForOutcome().then((res) => {
      settled = true
      return res
    })
    await new Promise((resolve) => setTimeout(resolve, 260))
    expect(settled).toBe(false)
    expect(handle.isRunActive?.()).toBe(true)

    // Deliver wake and clear pending work; same outcome resolves with turn 2.
    const wakeRes = await fetch(envInfo.CHILD_WAKE_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ id: "wake-held-1", customType: "senpi-terminal:notification", text: "Build done!" }),
    })
    expect(wakeRes.status).toBe(204)
    await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [], active: 0, undelivered: 0 }),
    })
    const outcome = await outcomePromise
    expect(outcome.status).toBe("completed")
    const prompts = fake.readLogs().filter((entry) => entry.method === "session/prompt")
    expect(prompts.length).toBe(2)
    expect(prompts[1].params.prompt[0].text).toContain("Build done!")
    await handle.dispose()
  })

  test("keeps a held AGY turn open across the settle grace when /awaiting clears before /wake arrives", async () => {
    const fake = makeFakeAgy({ delayPromptMs: 120, mcpReadyDelayMs: 0 })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": { command: process.execPath, args: ["/tmp/agy-mcp-server.mjs"] },
        },
      }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
      pendingWorkSettleMs: 150,
    })
    const handle = await runner.start(makeSpec(fake.cwd, { taskId: "st_00000044" }))
    const envInfo = fake.readEnv()
    await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "bash_probe", description: "probe" }], active: 1, undelivered: 0 }),
    })
    let settled = false
    const outcomePromise = handle.waitForOutcome().then((res) => {
      settled = true
      return res
    })
    await new Promise((resolve) => setTimeout(resolve, 220))
    expect(settled).toBe(false)

    // Clear /awaiting BEFORE /wake arrives (the race when a job exits just before wake POST).
    await fetch(envInfo.CHILD_AWAITING_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ items: [], active: 0, undelivered: 0 }),
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(settled).toBe(false)
    expect(handle.isRunActive?.()).toBe(true)

    const wakeRes = await fetch(envInfo.CHILD_WAKE_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ id: "wake-grace-1", customType: "senpi-terminal:notification", text: "Probe result ready!" }),
    })
    expect(wakeRes.status).toBe(204)
    const outcome = await outcomePromise
    expect(outcome.status).toBe("completed")
    const prompts = fake.readLogs().filter((entry) => entry.method === "session/prompt")
    expect(prompts.length).toBe(2)
    expect(prompts[1].params.prompt[0].text).toContain("Probe result ready!")
    await handle.dispose()
  })

  test("TaskManager adopts self-woken AGY turns and updates run_epoch + final_response", async () => {
    const fake = makeFakeAgy({ mcpReadyDelayMs: 0, textAroundTool: true })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": { command: process.execPath, args: ["/tmp/agy-mcp-server.mjs"] },
        },
      }),
    )
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
    })
    const stateDir = path.join(fake.cwd, ".senpi-state")
    const store = createTaskRecordStore({ project_dir: fake.cwd, task: { state_dir: stateDir } })
    const manager = createTaskManager({
      store,
      runners: { "in-process": runner, process: runner },
      planner: modelPlanner(),
      config: settings({ default_concurrency: 2, max_depth: 2 }),
      cwd: fake.cwd,
    })
    const started = await manager.start({
      description: "Verify adoption",
      prompt: "Turn 1 work",
      cwd: fake.cwd,
      model: "agy/gemini-4-neon",
      parent_session_id: "lead-session-1",
      root_session_id: "lead-session-1",
      depth: 0,
    })
    if (started.kind !== "started") throw new Error(`Expected started, got ${started.kind}`)
    const deadline1 = Date.now() + 3_000
    while (Date.now() < deadline1) {
      const rec = manager.get(started.task_id)
      if (rec?.status === "completed") break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const first = manager.get(started.task_id)
    if (first?.status !== "completed") throw new Error(`Expected a completed first turn, got ${first?.status}`)
    expect(first.notification.run_epoch).toBe(0)
    const report = buildCompletionDetails(first, { stateDir }).final_response_file
    if (!report) throw new Error("Expected a completion report")
    expect(readFileSync(report, "utf8")).toBe("Done!")

    const envInfo = fake.readEnv()
    const wakeRes = await fetch(envInfo.CHILD_WAKE_URL, {
      method: "POST",
      headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ id: "wake-adopt-1", customType: "senpi-terminal:notification", text: "Turn 2 wake payload" }),
    })
    expect(wakeRes.status).toBe(204)

    const deadline2 = Date.now() + 3_000
    while (Date.now() < deadline2) {
      const rec = manager.get(started.task_id)
      if (rec && rec.notification.run_epoch >= 1 && rec.status === "completed") break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const finalRec = manager.get(started.task_id)
    expect(finalRec?.notification.run_epoch).toBe(1)
    expect(finalRec?.status).toBe("completed")
    expect(finalRec?.final_response).toContain("Turn 2 wake payload")
    await manager.getResidentHandle(started.task_id)?.dispose()
  })

  test("returns HTTP 500 on /wake when child transport is closed and emits message_end for inbox deliveries", async () => {
    const fake = makeFakeAgy({ mcpReadyDelayMs: 0 })
    const geminiConfigDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(geminiConfigDir, { recursive: true })
    writeFileSync(
      path.join(geminiConfigDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "rubato-tools": { command: process.execPath, args: ["/tmp/agy-mcp-server.mjs"] },
        },
      }),
    )
    const teamRunId = "44444444-4444-4444-8444-444444444444"
    const taskId = "st_00000044"
    const teamStateDir = path.join(fake.cwd, ".team-state-end")
    const config = TeamModeConfigSchema.parse({ base_dir: path.join(teamStateDir, "teams") })
    const { runtimeDir } = resolveTeamRuntimeDirs(
      { project_dir: fake.cwd, task: { state_dir: teamStateDir } },
      teamRunId,
    )
    mkdirSync(runtimeDir, { recursive: true })
    await writeMemberTaskMap(runtimeDir, { owner: taskId })
    const memberEnv = {
      RUBATO_TASK_MEMBER: `${teamRunId}::owner`,
      RUBATO_TASK_MEMBER_TASK_ID: taskId,
      RUBATO_PI_ROLE: "owner",
      RUBATO_TASK_TEAM_CONFIG: JSON.stringify({
        ...config,
        stateDir: teamStateDir,
        members: ["owner", "verifier"],
      }),
    }
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, PATH: process.env.PATH },
      findBinary: () => fake.binPath,
      mcpReadyTimeoutMs: 50,
      mcpSettleMs: 0,
      memberInboxPollMs: 30,
    })
    const handle = await runner.start(makeSpec(fake.cwd, { taskId, memberEnv }))
    expect((await handle.waitForOutcome()).status).toBe("completed")

    const endedCustom: unknown[] = []
    handle.subscribe((event) => {
      if (event.type === "message_end" && typeof event.message === "object" && event.message !== null) {
        endedCustom.push(event.message)
      }
    })
    await sendMessage(
      {
        version: 1,
        messageId: "55555555-5555-4555-8555-555555555555",
        from: "verifier",
        to: "owner",
        kind: "message",
        body: "Verify message_end delivery",
        timestamp: Date.now(),
        delivery: "steer",
      },
      teamRunId,
      config,
      { isLead: false, activeMembers: ["owner", "verifier"] },
    )
    const deadline = Date.now() + 3_000
    while (Date.now() < deadline) {
      if (endedCustom.some((m: any) => m?.customType === TEAM_MESSAGE_CUSTOM_TYPE)) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(endedCustom.some((m: any) => m?.customType === TEAM_MESSAGE_CUSTOM_TYPE)).toBe(true)

    const envInfo = fake.readEnv()
    await handle.dispose()
    // After dispose/close, /wake must not succeed (server closed or HTTP 500).
    let wakeRejectedOr500 = false
    try {
      const res = await fetch(envInfo.CHILD_WAKE_URL, {
        method: "POST",
        headers: { authorization: envInfo.CHILD_WAKE_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ id: "wake-closed-1", customType: "senpi-terminal:notification", text: "Late wake" }),
      })
      wakeRejectedOr500 = res.status >= 500
    } catch {
      wakeRejectedOr500 = true
    }
    expect(wakeRejectedOr500).toBe(true)
  })

  test("reopens session/new when AGY advertises only ['learn'] before customizations load", async () => {
    expect(isUnreadyAgyAvailableCommands([{ name: "learn" }])).toBe(true)
    expect(isUnreadyAgyAvailableCommands([{ name: "plan" }, { name: "learn" }])).toBe(false)
    expect(isUnreadyAgyAvailableCommands(undefined)).toBe(false)

    const dir = mkdtempSync(path.join(tmpdir(), "agy-runner-reopen-"))
    tempDirs.push(dir)
    const scriptPath = path.join(dir, "fake-agy-reopen")
    const logPath = path.join(dir, "rpc.jsonl")
    writeFileSync(
      scriptPath,
      `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
if (process.argv[2] === "agents") {
  process.stdout.write("Available agents:\\nrubato-agent\\n");
  process.exit(0);
}
const logPath = ${JSON.stringify(logPath)};
let sessionCount = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  fs.appendFileSync(logPath, JSON.stringify({ method: msg.method, params: msg.params }) + "\\n");
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    sessionCount += 1;
    const sessionId = "reopen-sess-" + sessionCount;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId, configOptions: [{ id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] }] },
    }) + "\\n");
    const commands = sessionCount >= 2 ? [{ name: "plan" }, { name: "learn" }] : [{ name: "learn" }];
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: commands } },
      }) + "\\n");
    }, 5);
  } else if (msg.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  } else if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
    }) + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});
`,
    )
    chmodSync(scriptPath, 0o755)

    const homeDir = path.join(dir, "home")
    mkdirSync(path.join(homeDir, ".gemini", "config", "agents"), { recursive: true })
    writeFileSync(path.join(homeDir, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: {} }))
    writeFileSync(
      path.join(homeDir, ".gemini", "config", "agents", "rubato-subagent.md"),
      "---\nname: rubato-subagent\ndescription: test\n---\nHello\n",
    )

    const runner = createAgyManagedRunner({
      env: { HOME: homeDir, PATH: process.env.PATH ?? "" },
      findBinary: () => scriptPath,
      availableCommandsWaitMs: 200,
      unreadyReopenDelaysMs: [10, 10],
    })
    const stateDir = path.join(dir, "state")
    mkdirSync(stateDir, { recursive: true })
    const handle = await runner.start(makeSpec(dir, {
      taskId: "reopen-1",
      prompt: "hello",
      stateDir,
      model: undefined,
      variant: undefined,
    }))

    expect(handle.sessionId).toBe("reopen-sess-2")
    await handle.waitForOutcome()
    await handle.dispose()

    const rpcLog = readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    expect(rpcLog.filter((r) => r.method === "session/new")).toHaveLength(2)
    expect(rpcLog.some((r) => r.method === "session/close" && r.params?.sessionId === "reopen-sess-1")).toBe(true)
    expect(rpcLog.some((r) => r.method === "session/prompt" && r.params?.sessionId === "reopen-sess-2")).toBe(true)
  })

  test("resumes an existing ACP session from acp-transcript.jsonl via session/resume without duplicating headers or replayed output", async () => {
    const fake = makeFakeAgy({ resumeCapability: "resume", replayOnResume: true })
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const spec = makeSpec(fake.cwd, { model: "agy/gemini-4-neon", variant: "xhigh" })

    const first = await runner.start(spec)
    expect((await first.waitForOutcome()).status).toBe("completed")
    await first.dispose()

    const transcriptPath = path.join(spec.stateDir, AGY_TRANSCRIPT_FILE)
    const beforeEntries = readFileSync(transcriptPath, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    const beforeMessages = beforeEntries.filter((e) => e.type === "message")
    const lastBeforeId = beforeMessages.at(-1)?.id
    expect(beforeEntries.filter((e) => e.type === "session")).toHaveLength(1)
    expect(typeof lastBeforeId).toBe("string")

    const resumedEvents: string[] = []
    const resumed = await runner.resume!(spec, transcriptPath)
    resumed.subscribe((ev) => resumedEvents.push(ev.type))
    try {
      expect(resumed.sessionId).toBe("sess-1")
      expect(resumed.lastAssistantText()).toBeUndefined()
      await resumed.followUp("continue work")
      const outcome = await resumed.waitForOutcome()
      expect(outcome.status).toBe("completed")
      if (outcome.status === "completed") {
        expect(outcome.finalResponse).toContain("Reply(continue work)")
        expect(outcome.finalResponse).not.toContain("REPLAYED_OLD_REPLY")
      }
    } finally {
      await resumed.dispose()
    }

    const rpcLog = fake.readLogs()
    expect(rpcLog.filter((r) => r.method === "session/new")).toHaveLength(1)
    expect(rpcLog.some((r) => r.method === "session/resume" && r.params?.sessionId === "sess-1")).toBe(true)
    expect(rpcLog.some((r) => r.method === "session/set_config_option" && r.params?.value === "xhigh")).toBe(true)

    const afterEntries = readFileSync(transcriptPath, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(afterEntries.filter((e) => e.type === "session")).toHaveLength(1)
    expect(JSON.stringify(afterEntries)).not.toContain("REPLAYED_OLD_REPLY")
    const newMessages = afterEntries.filter((e) => e.type === "message").slice(beforeMessages.length)
    expect(newMessages.length).toBeGreaterThanOrEqual(2)
    expect(newMessages[0]?.parentId).toBe(lastBeforeId)
  })

  test("respawning a running AGY teammate adopts inbox work started before reattachment", async () => {
    const fake = makeFakeAgy({ delayPromptMs: 200 })
    const stateDir = path.join(fake.cwd, ".rubato", "senpi-task")
    const taskId = "st_00000022"
    const teamRunId = "22222222-2222-4222-8222-222222222222"
    const config = TeamModeConfigSchema.parse({ base_dir: path.join(stateDir, "teams") })
    const dirs = { project_dir: fake.cwd, task: { state_dir: stateDir } }
    const { runtimeDir } = resolveTeamRuntimeDirs(dirs, teamRunId)
    mkdirSync(runtimeDir, { recursive: true })
    await writeMemberTaskMap(runtimeDir, { owner: taskId })
    await sendMessage({
      version: 1, messageId: "33333333-3333-4333-8333-333333333333", from: "lead",
      to: "owner", kind: "message", body: "Review the updated module", timestamp: Date.now(), delivery: "steer",
    }, teamRunId, config, { isLead: true, activeMembers: ["owner"] })

    const record = seedRecord(createTaskRecordStore(dirs), { task_id: taskId, status: "running", execution_mode: "process" })
    const childDir = path.join(stateDir, "children", taskId)
    mkdirSync(childDir, { recursive: true })
    const sessionPath = path.join(childDir, AGY_TRANSCRIPT_FILE)
    writeFileSync(sessionPath, JSON.stringify({ type: "session", id: "sess-1" }) + "\n")
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const result = await respawnManagedTask({
      record: { ...record, model: "agy/gemini-4-neon", spawn_spec: { version: 1, cwd: fake.cwd, prompt: "Review" } },
      sessionPath, stateDir,
      trustedLaunch: async () => ({ memberEnv: {
        RUBATO_TASK_MEMBER: `${teamRunId}::owner`, RUBATO_TASK_MEMBER_TASK_ID: taskId, RUBATO_PI_ROLE: "owner",
        RUBATO_TASK_TEAM_CONFIG: JSON.stringify({ ...config, stateDir, members: ["owner"] }),
      } }),
      rpcRunner: { start: async () => { throw new Error("Unexpected RPC process") } },
      runners: { "in-process": runner, process: { ...runner, resume: async (spec, file) => {
        const handle = await runner.resume!(spec, file)
        // Fix the interleaving: the real mailbox poller delivers before the manager takes ownership.
        const deadline = Date.now() + 2_000
        while (!(await handle.readTurnFacts!()).streaming && Date.now() < deadline) await Bun.sleep(5)
        return handle
      } } },
    })
    if (!result.ok) throw new Error(result.reason)
    try {
      await result.handle.waitForOutcome()
      const prompts = fake.readLogs().filter(entry => entry.method === "session/prompt")
      expect(prompts.map(entry => entry.params.prompt[0].text)).toEqual([expect.stringContaining("Review the updated module")])
    } finally { await result.handle.dispose() }
  })

  test("falls back to session/load when initialize advertises loadSession without sessionCapabilities.resume", async () => {
    const fake = makeFakeAgy({ resumeCapability: "load", replayOnResume: true })
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const spec = makeSpec(fake.cwd, { model: "agy/gemini-4-neon" })

    const first = await runner.start(spec)
    await first.waitForOutcome()
    await first.dispose()

    const transcriptPath = path.join(spec.stateDir, AGY_TRANSCRIPT_FILE)
    const resumed = await runner.resume!(spec, transcriptPath)
    try {
      expect(resumed.sessionId).toBe("sess-1")
      await resumed.followUp("via load")
      expect((await resumed.waitForOutcome()).status).toBe("completed")
    } finally {
      await resumed.dispose()
    }

    const rpcLog = fake.readLogs()
    expect(rpcLog.some((r) => r.method === "session/load" && r.params?.sessionId === "sess-1")).toBe(true)
  })

  test("rejects resume with session_unavailable when transcript is missing or lacks a session header", async () => {
    const fake = makeFakeAgy()
    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    const spec = makeSpec(fake.cwd, { model: "agy/gemini-4-neon" })

    await expect(runner.resume!(spec, path.join(fake.cwd, "missing.jsonl"))).rejects.toMatchObject({
      failure: { kind: "session_unavailable" },
    })

    const badFile = path.join(fake.cwd, "bad.jsonl")
    writeFileSync(badFile, JSON.stringify({ type: "message", id: "m1", message: { role: "user", content: [] } }) + "\n")
    await expect(runner.resume!(spec, badFile)).rejects.toMatchObject({
      failure: { kind: "session_unavailable" },
    })
  })

  test("wrapRunnerWithAgy routes agy/* resume calls to agyRunner.resume and non-agy to base.resume", async () => {
    const calls: string[] = []
    const base: ManagedRunner = {
      start: async () => ({} as never),
      resume: async (spec, sessionPath) => {
        calls.push(`base:${spec.model}:${sessionPath}`)
        return {} as never
      },
    }
    const agy: ManagedRunner = {
      start: async () => ({} as never),
      resume: async (spec, sessionPath) => {
        calls.push(`agy:${spec.model}:${sessionPath}`)
        return {} as never
      },
    }
    const wrapped = wrapRunnerWithAgy(base, agy)
    await wrapped.resume!(makeSpec("/tmp", { model: "xai/grok-4.7" }), "/tmp/pi.jsonl")
    await wrapped.resume!(makeSpec("/tmp", { model: "agy/gemini-4-neon" }), "/tmp/acp-transcript.jsonl")
    expect(calls).toEqual(["base:xai/grok-4.7:/tmp/pi.jsonl", "agy:agy/gemini-4-neon:/tmp/acp-transcript.jsonl"])
  })

  test("terminate() waits for agy acp exit on SIGTERM and escalates to SIGKILL when unresponsive", async () => {
    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        return (error as NodeJS.ErrnoException)?.code === "EPERM"
      }
    }

    const responsive = makeFakeAgy()
    const responsiveRunner = createAgyManagedRunner({
      env: { HOME: responsive.home },
      findBinary: () => responsive.binPath,
      terminateGraceMs: 250,
    })
    const h1 = await responsiveRunner.start(makeSpec(responsive.cwd, { model: "agy/gemini-4-neon" }))
    await h1.waitForOutcome()
    expect(h1.pid).toBeDefined()
    await h1.terminate!()
    await h1.dispose()
    expect(isAlive(h1.pid!)).toBe(false)

    const stubborn = makeFakeAgy({ ignoreSigterm: true })
    const stubbornRunner = createAgyManagedRunner({
      env: { HOME: stubborn.home },
      findBinary: () => stubborn.binPath,
      terminateGraceMs: 80,
    })
    const h2 = await stubbornRunner.start(makeSpec(stubborn.cwd, { model: "agy/gemini-4-neon" }))
    await h2.waitForOutcome()
    expect(h2.pid).toBeDefined()
    await h2.terminate!()
    await h2.dispose()
    expect(isAlive(h2.pid!)).toBe(false)
  })
})

for (const skills of ["live", "reject", "abort", "race", "settled"] as const) {
  test(`ACP native skill reads: ${skills}`, async () => {
    const fake = makeFakeAgy({ skills, mcpReadyDelayMs: 0 })
    const configDir = path.join(fake.home, ".gemini", "config")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(path.join(configDir, "mcp_config.json"), JSON.stringify({
      mcpServers: { "rubato-tools": { command: process.execPath, args: ["mcp.mjs"] } },
    }))
    let attempts = 0
    const profile = {
      RUBATO_AGENT_ALLOCATION_CONFIG: path.join(fake.home, "custom-allocation.json"),
      RUBATO_QUOTA_CACHE_PATH: path.join(fake.home, "custom-quota.json"),
    }
    const runner = createAgyManagedRunner({
      env: { HOME: fake.home, ...profile }, findBinary: () => fake.binPath, mcpSettleMs: 0,
      resolveModelGuide() { attempts++; return { text: "current live allocation", stamp: "current" } },
    })
    const spec = makeSpec(fake.cwd)
    const handle = await runner.start(spec)
    try {
      const { CHILD_WAKE_URL, CHILD_WAKE_TOKEN } = fake.readEnv()
      const get = (headers = {}) => fetch(new URL("/skill-reads", CHILD_WAKE_URL), {
        headers: { authorization: CHILD_WAKE_TOKEN, ...headers },
      })
      expect((await get({ authorization: "wrong" })).status).toBe(403)
      expect((await get({ origin: "https://example.org" })).status).toBe(403)
      const outcome = handle.waitForOutcome()
      if (skills === "abort") {
        await handle.abort()
        expect((await outcome).status).toBe("cancelled")
        expect(attempts).toBe(0)
        return
      }
      expect((await outcome).status).toBe(skills === "reject" ? "error" : "completed")
      expect(attempts).toBe(skills === "settled" ? 0 : 1)
      expect(await (await get()).json()).toEqual({
        dispatching: true, modelGuideStamp: skills === "live" ? "current" : null, windowGeneration: 0,
      })
      const prompts = fake.readLogs().filter(line => line.method === "session/prompt")
      if (skills === "settled") {
        expect(prompts).toHaveLength(1)
        return
      }
      if (skills === "race") {
        expect(fake.readLogs().filter(line => line.id === 556 || line.method === "session/prompt")
          .map(line => line.method ?? line.result.outcome.optionId)).toEqual(["session/prompt", "yes", "session/prompt"])
        await handle.followUp("still connected")
        expect((await handle.waitForOutcome()).status).toBe("completed")
      }
      expect(prompts[1].params.prompt).toEqual([{ type: "text", text: "current live allocation" }])
      expect(readFileSync(path.join(spec.stateDir, AGY_TRANSCRIPT_FILE), "utf8")).not.toContain("current live allocation")
      if (skills === "live") {
        const session = fake.readLogs().find(line => line.method === "session/new")
        for (const [name, value] of Object.entries(profile)) {
          expect(session.params.mcpServers[0].env).toContainEqual({ name, value })
        }
        for (const [i, event] of ["compaction", "compaction_update"].entries()) {
          await handle.followUp(event)
          await handle.waitForOutcome()
          expect(await (await get()).json()).toEqual({ dispatching: false, modelGuideStamp: null, windowGeneration: i + 1 })
        }
        await handle.followUp("late-read")
        await handle.waitForOutcome()
        expect(attempts).toBe(1)
        expect(await (await get()).json()).toEqual({ dispatching: false, modelGuideStamp: null, windowGeneration: 2 })
      }
    } finally { await handle.dispose() }
  })
}
