import { test } from "bun:test"
import assert from "node:assert/strict"
import type { ChildProcess, SpawnOptions } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"

import { isAgyModelId, normalizeAgyEffort, parseAgyModelId, resolveAgyTarget, runAgyAcpTurn, selectAgyEffort } from "./agy-acp-run.mjs"

interface FakeAcpOptions {
  readonly stopReason?: string
  readonly modelOptions?: Array<Record<string, unknown>> | null
  readonly confirmedModel?: string | null
  readonly closeEarlyWithCode?: number
  readonly stdinEpipeOnFirstWrite?: boolean
  readonly splitKoreanChunk?: boolean
  readonly ignoreSigterm?: boolean
  readonly hangPrompt?: boolean
  readonly thoughtOptions?: readonly string[]
}

function makeFakeAcpSpawn(opts: FakeAcpOptions = {}) {
  const calls: Array<{ command: string; args: readonly string[]; env: Record<string, string | undefined>; cwd: string | URL | undefined }> = []
  const permissions: Array<unknown> = []
  const signals: string[] = []
  const configSets: Array<{ configId: string; value: string }> = []
  const spawnProcess = (command: string, args: readonly string[], options: SpawnOptions): ChildProcess => {
    calls.push({ command, args, env: (options.env ?? {}) as Record<string, string | undefined>, cwd: options.cwd })
    const child = new EventEmitter() as unknown as {
      pid?: number
      stdin: PassThrough
      stdout: PassThrough
      stderr: PassThrough
      exitCode: number | null
      signalCode: NodeJS.Signals | null
      kill: (sig?: NodeJS.Signals) => boolean
      on: EventEmitter["on"]
      once: EventEmitter["once"]
      emit: EventEmitter["emit"]
      removeListener: EventEmitter["removeListener"]
    }
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.exitCode = null
    child.signalCode = null
    if (opts.ignoreSigterm) child.pid = 999999
    child.kill = (sig?: NodeJS.Signals) => {
      signals.push(sig ?? "SIGTERM")
      if (opts.ignoreSigterm && sig === "SIGTERM") return true
      child.signalCode = sig ?? "SIGTERM"
      setTimeout(() => child.emit("close", null, sig ?? "SIGTERM"), 5)
      return true
    }

    const send = (payload: unknown) => child.stdout.write(`${JSON.stringify(payload)}\n`)

    if (opts.closeEarlyWithCode !== undefined) {
      setTimeout(() => {
        child.exitCode = opts.closeEarlyWithCode!
        child.emit("close", opts.closeEarlyWithCode)
      }, 10)
      return child as unknown as ChildProcess
    }

    let buf = ""
    let firstWrite = true
    child.stdin.on("data", (chunk: Buffer) => {
      if (firstWrite && opts.stdinEpipeOnFirstWrite) {
        firstWrite = false
        setTimeout(() => child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), 5)
        return
      }
      firstWrite = false
      buf += chunk.toString("utf8")
      let idx = buf.indexOf("\n")
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        idx = buf.indexOf("\n")
        if (!line) continue
        const msg = JSON.parse(line) as Record<string, unknown>
        if (msg.id === 999 && msg.result) {
          permissions.push(msg.result)
          continue
        }
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })
        } else if (msg.method === "session/new") {
          const thoughtValues = opts.thoughtOptions ?? ["low", "medium", "high"]
          const configOptions = opts.modelOptions === null
            ? []
            : (opts.modelOptions ?? [
              { id: "model", currentValue: "gemini-4-argon" },
              { id: "thought", category: "thought_level", currentValue: "medium", options: thoughtValues.map((value) => ({ value })) },
            ])
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1", configOptions } })
        } else if (msg.method === "session/set_config_option") {
          const params = msg.params as Record<string, unknown>
          configSets.push({ configId: String(params.configId ?? ""), value: String(params.value ?? "") })
          if (params.configId === "model") {
            const active = opts.confirmedModel === undefined ? params.value : opts.confirmedModel
            const thoughtValues = opts.thoughtOptions ?? ["low", "medium", "high"]
            send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [
              { id: "model", currentValue: active },
              { id: "thought", category: "thought_level", currentValue: "medium", options: thoughtValues.map((value) => ({ value })) },
            ] } })
          } else {
            send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } })
          }
        } else if (msg.method === "session/prompt") {
          if (opts.hangPrompt) {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "unterminated partial prose" } } },
            })
            return
          }
          send({
            jsonrpc: "2.0",
            id: 999,
            method: "session/request_permission",
            params: { options: [{ optionId: "opt-allow", optionKind: "allow_once" }] },
          })
          if (opts.splitKoreanChunk) {
            const raw = Buffer.from(`${JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "세션 제목" } } },
            })}\n`, "utf8")
            const koByteIdx = raw.indexOf(Buffer.from("세", "utf8"))
            // Split right inside the 3-byte UTF-8 sequence for "세".
            child.stdout.write(raw.subarray(0, koByteIdx + 1))
            child.stdout.write(raw.subarray(koByteIdx + 1))
          } else {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello from acp" } } },
            })
          }
          setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: opts.stopReason ?? "end_turn" } }), 10)
        }
      }
    })
    return child as unknown as ChildProcess
  }
  return { spawnProcess, calls, permissions, signals, configSets }
}

function setupAgyEnv(dir: string) {
  const binaryPath = path.join(dir, "agy")
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
    providerInstances: {
      "agy-rubato-lead-sub": {
        enabled: true,
        driver: "antigravity",
        displayName: "main",
        config: { binaryPath, authMethod: "oauth-personal" },
        environment: [
          { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
          { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
        ],
      },
    },
  }))
  return { HOME: dir, RUBATO_T3_STATE_DIR: dir, PATH: "/usr/bin:/bin", SECRET_KEY: "must-not-leak" }
}

test("runAgyAcpTurn supports tool-free, read-only sandbox, and autonomous tool modes cleanly", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rb-agy-acp-run-"))
  try {
    assert.equal(isAgyModelId("agy/main/gemini-4-neon"), true)
    assert.equal(isAgyModelId("openai-codex/gpt-6-luna"), false)
    assert.deepEqual(parseAgyModelId("agy/sub/gemini-4-neon"), { account: "sub", modelSlug: "gemini-4-neon" })

    const env = setupAgyEnv(dir)
    const target = resolveAgyTarget("agy/agy-rubato-lead-sub/gemini-4-neon", env)
    assert.equal(target.isolated, true)
    assert.equal(target.env.AGY_ACP_FORCE_FILE_STORAGE, "1")
    assert.equal("SECRET_KEY" in target.env, false)

    // Non-isolated primary account enables file token storage on headless Linux, not macOS or GUI Linux.
    const primarySettingsDir = mkdtempSync(path.join(tmpdir(), "rb-agy-primary-"))
    try {
      const primaryBin = path.join(primarySettingsDir, "agy")
      writeFileSync(primaryBin, "#!/bin/sh\nexit 0\n")
      writeFileSync(path.join(primarySettingsDir, "settings.json"), JSON.stringify({
        providerInstances: {
          "agy-rubato-lead": {
            enabled: true,
            driver: "antigravity",
            displayName: "Antigravity",
            config: { binaryPath: primaryBin, authMethod: "oauth-personal" },
            environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }],
          },
        },
      }))
      const basePrimaryEnv = { HOME: primarySettingsDir, RUBATO_T3_STATE_DIR: primarySettingsDir, PATH: "/usr/bin:/bin" }
      const linuxHeadless = resolveAgyTarget("agy/agy-rubato-lead/gemini-4-neon", basePrimaryEnv, "linux")
      assert.equal(linuxHeadless.isolated, false)
      assert.equal(linuxHeadless.env.AGY_ACP_FORCE_FILE_STORAGE, "1")
      assert.equal(linuxHeadless.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1")

      const linuxGui = resolveAgyTarget("agy/agy-rubato-lead/gemini-4-neon", { ...basePrimaryEnv, DISPLAY: ":0" }, "linux")
      assert.equal(linuxGui.env.AGY_ACP_FORCE_FILE_STORAGE, undefined)
      assert.equal(linuxGui.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined)

      const macPrimary = resolveAgyTarget("agy/agy-rubato-lead/gemini-4-neon", basePrimaryEnv, "darwin")
      assert.equal(macPrimary.env.AGY_ACP_FORCE_FILE_STORAGE, undefined)
      assert.equal(macPrimary.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined)
    } finally {
      rmSync(primarySettingsDir, { recursive: true, force: true })
    }

    // 1. Tool-free mode
    const fakeFree = makeFakeAcpSpawn()
    const freeRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      thinking: "low",
      systemPrompt: "Return JSON",
      message: "ping",
      cwd: dir,
      env,
      tools: false,
      spawnProcess: fakeFree.spawnProcess,
    })
    assert.equal(freeRes.code, 0)
    assert.equal(freeRes.stdout, "hello from acp")
    assert.equal(fakeFree.calls[0]?.args.includes("--dangerously-skip-permissions"), false)
    assert.deepEqual(fakeFree.permissions[0], { outcome: { outcome: "cancelled" } })

    // 2. Read-only mode: sandbox + add-dir, no skip-permissions, cancels permission prompts
    const fakeRo = makeFakeAcpSpawn()
    const roRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "read guide",
      cwd: dir,
      env,
      tools: "read-only",
      spawnProcess: fakeRo.spawnProcess,
    })
    assert.equal(roRes.code, 0)
    assert.equal(fakeRo.calls[0]?.args.includes("--sandbox"), true)
    assert.equal(fakeRo.calls[0]?.args.includes("--add-dir"), true)
    assert.equal(fakeRo.calls[0]?.args.includes("--dangerously-skip-permissions"), false)
    assert.deepEqual(fakeRo.permissions[0], { outcome: { outcome: "cancelled" } })

    // 3. Tool-enabled dream mode with extraEnv, addDirs, and flushed logPath
    const fakeTools = makeFakeAcpSpawn()
    const logPath = path.join(dir, "child-1.log")
    const outDir = path.join(dir, "out")
    const toolRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      thinking: "low",
      systemPrompt: "Dream instructions",
      message: "Run dream",
      cwd: dir,
      env,
      extraEnv: { DREAM_OUT_DIR: outDir, HOME: "/should-not-override-home" },
      addDirs: [outDir],
      tools: true,
      logPath,
      spawnProcess: fakeTools.spawnProcess,
    })
    assert.equal(toolRes.code, 0)
    assert.equal(toolRes.stdout, "hello from acp")
    assert.equal(fakeTools.calls[0]?.args.includes("--dangerously-skip-permissions"), true)
    assert.equal(fakeTools.calls[0]?.args.includes("--add-dir"), true)
    assert.equal(fakeTools.calls[0]?.env.DREAM_OUT_DIR, outDir)
    assert.equal(fakeTools.calls[0]?.env.HOME, dir)
    assert.equal(fakeTools.calls[0]?.env.AGY_ACP_FORCE_FILE_STORAGE, "1")
    assert.deepEqual(fakeTools.permissions[0], { outcome: { outcome: "selected", optionId: "opt-allow" } })
    assert.match(readFileSync(logPath, "utf8"), /hello from acp/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("runAgyAcpTurn preserves xhigh/max when AGY thought_level supports it and falls back cleanly otherwise", async () => {
  assert.equal(normalizeAgyEffort("xhigh"), "xhigh")
  assert.equal(normalizeAgyEffort("extra_high"), "xhigh")
  assert.equal(normalizeAgyEffort("max"), "max")
  assert.equal(selectAgyEffort("xhigh", ["low", "medium", "high", "xhigh"]), "xhigh")
  assert.equal(selectAgyEffort("xhigh", ["low", "medium", "high", "extra_high"]), "extra_high")
  assert.equal(selectAgyEffort("xhigh", ["low", "medium", "high"]), "high")
  assert.equal(selectAgyEffort("max", ["low", "medium", "high", "xhigh"]), "xhigh")
  assert.equal(selectAgyEffort("max", ["low", "medium", "high", "xhigh", "max"]), "max")
  assert.equal(selectAgyEffort("max", ["low", "medium", "high"]), "high")

  const dir = mkdtempSync(path.join(tmpdir(), "rb-agy-acp-effort-"))
  try {
    const env = setupAgyEnv(dir)

    // 1. Model advertising xhigh receives xhigh directly instead of being clamped to high.
    const fakeXhigh = makeFakeAcpSpawn({ thoughtOptions: ["low", "medium", "high", "xhigh"] })
    const xhighRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      thinking: "xhigh",
      message: "deep pass",
      cwd: dir,
      env,
      spawnProcess: fakeXhigh.spawnProcess,
    })
    assert.equal(xhighRes.code, 0)
    assert.deepEqual(fakeXhigh.configSets.find((c) => c.configId === "thought"), { configId: "thought", value: "xhigh" })

    // 2. Model without xhigh safely falls back to high.
    const fakeFallback = makeFakeAcpSpawn({ thoughtOptions: ["low", "medium", "high"] })
    const fallbackRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      thinking: "xhigh",
      message: "deep pass",
      cwd: dir,
      env,
      spawnProcess: fakeFallback.spawnProcess,
    })
    assert.equal(fallbackRes.code, 0)
    assert.deepEqual(fakeFallback.configSets.find((c) => c.configId === "thought"), { configId: "thought", value: "high" })

    // 3. Requesting max prefers xhigh when max is absent and xhigh is advertised.
    const fakeMax = makeFakeAcpSpawn({ thoughtOptions: ["medium", "high", "xhigh"] })
    const maxRes = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      thinking: "max",
      message: "deep pass",
      cwd: dir,
      env,
      spawnProcess: fakeMax.spawnProcess,
    })
    assert.equal(maxRes.code, 0)
    assert.deepEqual(fakeMax.configSets.find((c) => c.configId === "thought"), { configId: "thought", value: "xhigh" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("runAgyAcpTurn rejects early exit, non-end_turn stopReason, unconfirmed model, handles stream errors, split UTF-8, and escalates timeout stop", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rb-agy-acp-edge-"))
  try {
    const env = setupAgyEnv(dir)

    // Early close with exit 0 before end_turn must fail with non-zero code.
    const early = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      spawnProcess: makeFakeAcpSpawn({ closeEarlyWithCode: 0 }).spawnProcess,
    })
    assert.equal(early.code, 1)
    assert.match(early.error ?? "", /closed early with code 0/)

    // Truncated / cancelled stopReason must fail.
    for (const badReason of ["max_tokens", "cancelled"]) {
      const res = await runAgyAcpTurn({
        model: "agy/agy-rubato-lead-sub/gemini-4-neon",
        message: "ping",
        cwd: dir,
        env,
        spawnProcess: makeFakeAcpSpawn({ stopReason: badReason }).spawnProcess,
      })
      assert.equal(res.code, 1)
      assert.match(res.error ?? "", new RegExp(badReason))
    }

    // Missing model selector or mismatched active model must fail.
    const noSelector = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      spawnProcess: makeFakeAcpSpawn({ modelOptions: null }).spawnProcess,
    })
    assert.equal(noSelector.code, 1)
    assert.match(noSelector.error ?? "", /model selector/i)

    const mismatch = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      spawnProcess: makeFakeAcpSpawn({ confirmedModel: "gemini-4-argon" }).spawnProcess,
    })
    assert.equal(mismatch.code, 1)
    assert.match(mismatch.error ?? "", /did not confirm requested model/i)

    // Stdin EPIPE and invalid logPath (ENOTDIR) must settle cleanly without crashing host.
    const epipe = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      spawnProcess: makeFakeAcpSpawn({ stdinEpipeOnFirstWrite: true }).spawnProcess,
    })
    assert.equal(epipe.code, 1)
    assert.match(epipe.error ?? "", /EPIPE/)

    const regularFile = path.join(dir, "not-a-dir")
    writeFileSync(regularFile, "x")
    const badLog = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      logPath: path.join(regularFile, "child.log"),
      spawnProcess: makeFakeAcpSpawn().spawnProcess,
    })
    assert.equal(badLog.code, 0)
    assert.equal(badLog.stdout, "hello from acp")

    // Multibyte Korean UTF-8 split across chunks must decode cleanly.
    const ko = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      spawnProcess: makeFakeAcpSpawn({ splitKoreanChunk: true }).spawnProcess,
    })
    assert.equal(ko.code, 0)
    assert.equal(ko.stdout, "세션 제목")

    // Timeout waits for escalation (SIGTERM -> SIGKILL) and writes diagnostic on its own final line.
    const timeoutLog = path.join(dir, "timeout.log")
    const fakeHang = makeFakeAcpSpawn({ hangPrompt: true, ignoreSigterm: true })
    const timedOut = await runAgyAcpTurn({
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      message: "ping",
      cwd: dir,
      env,
      logPath: timeoutLog,
      timeoutMs: 30,
      stopGraceMs: 25,
      stopDeadlineMs: 200,
      spawnProcess: fakeHang.spawnProcess,
    })
    assert.equal(timedOut.code, 124)
    assert.deepEqual(fakeHang.signals, ["SIGTERM", "SIGKILL"])
    const lines = readFileSync(timeoutLog, "utf8").trim().split("\n")
    assert.equal(lines.at(-1), "[agy-acp] timed out after 30ms")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
