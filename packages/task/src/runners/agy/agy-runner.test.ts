import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import type { ManagedRunner, ManagedStartSpec } from "../../manager/types"
import { AGY_AGENT_MODELS, createAgyManagedRunner, isAgyAgentModel, wrapRunnerWithAgy } from "./index"

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeAgy(options: { delayPromptMs?: number; agents?: string; failAgentList?: boolean; rejectSelection?: boolean; quota?: boolean; mcpReadyDelayMs?: number; steerEndsPrevious?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "rubato-agy-runner-"))
  tempDirs.push(root)
  const home = path.join(root, "home")
  const cwd = path.join(root, "work")
  const logFile = path.join(root, "rpc.jsonl")
  const envFile = path.join(root, "env.json")
  const scriptPath = path.join(root, "fake-agy.mjs")
  const binPath = path.join(root, "agy")

  writeFileSync(
    scriptPath,
    `
import { appendFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "agents") {
  process.stdout.write(${JSON.stringify(options.agents ?? "Available agents:\nrubato-lead\n")});
  process.exit(${options.failAgentList ? 1 : 0});
}

writeFileSync(${JSON.stringify(envFile)}, JSON.stringify({
  args,
  HOME: process.env.HOME,
  SECRET: process.env.ANTHROPIC_API_KEY ?? null,
  MCP_READY_URL: process.env.RUBATO_AGY_MCP_READY_URL ?? null,
  FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? null,
  TASK_MEMBER: process.env.RUBATO_TASK_MEMBER ?? null,
  PI_ROLE: process.env.RUBATO_PI_ROLE ?? null,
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
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reply(" + text + "): " + msg.result.outcome.optionId } },
      },
    });
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    return;
  }

  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.14" } } });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-1",
        configOptions: [
          { id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] },
          { id: "thought", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high" }] },
        ],
      },
    });
  } else if (msg.method === "session/set_config_option") {
    if (!${options.rejectSelection ?? false}) {
      if (msg.params.configId === "model") selectedModel = msg.params.value;
      if (msg.params.configId === "thought") selectedThought = msg.params.value;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [
      { id: "model", currentValue: selectedModel },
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
    if (${options.steerEndsPrevious ?? false} && pendingPromptId !== null) {
      send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
      send({ method: "session/update", params: { sessionId: "sess-1", update: {
        sessionUpdate: "tool_call", toolCallId: "steer-" + promptCount, title: "continued-work",
      } } });
    }
    pendingPromptId = msg.id;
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

describe("createAgyManagedRunner", () => {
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
    expect(envInfo.args).toEqual(["acp", "--sandbox", "--agent", "rubato-lead"])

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
    expect(envCaptured.PI_ROLE).toBe("verifier")

    const log = fake.readLogs()
    const sessionNew = log.find((entry) => entry.method === "session/new")
    expect(sessionNew.params.mcpServers).toEqual([
      {
        name: "rubato-tools",
        command: process.execPath,
        args: ["mcp.mjs"],
        env: [
          { name: "ELECTRON_RUN_AS_NODE", value: "1" },
          { name: "RUBATO_TASK_MEMBER", value: "team-1::verifier" },
          { name: "RUBATO_PI_ROLE", value: "verifier" },
        ],
      },
    ])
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
    expect(calls).toEqual(["base:xai/grok-4.7", "agy:agy/gemini-4-neon"])
    expect(AGY_AGENT_MODELS.every((id) => isAgyAgentModel(id))).toBe(true)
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
    expect(sessionNew?.params?.mcpServers).toEqual([
      { name: "rubato-tools", command: process.execPath, args: ["mcp.mjs"], env: [] },
    ])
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
            config: { authMethod: "oauth-personal" },
          },
          "agy-rubato-lead-sub2": {
            driver: "antigravity",
            displayName: "main",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal" },
          },
          "agy-rubato-lead-sub3": {
            driver: "antigravity",
            displayName: "sub2",
            enabled: true,
            environment: [
              { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
              { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
            ],
            config: { authMethod: "oauth-personal" },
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
      "rubato-lead",
    ])
    // Without file token storage agy signs in from the shared keychain and the profile loses its own.
    expect(fake.readEnv().FILE_TOKEN_STORAGE).toBe("1")
  })

  test("fails closed when T3 settings define Antigravity accounts without a 'main' account", async () => {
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
            config: { authMethod: "oauth-personal" },
          },
        },
      }),
    )

    const runner = createAgyManagedRunner({ env: { HOME: fake.home }, findBinary: () => fake.binPath })
    await expect(runner.start(makeSpec(fake.cwd, { taskId: "task-no-main" }))).rejects.toThrow(
      "No 'main' Antigravity ACP account is configured in T3 settings",
    )
  })
})
