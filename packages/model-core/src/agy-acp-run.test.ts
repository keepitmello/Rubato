import { test } from "bun:test"
import assert from "node:assert/strict"
import type { ChildProcess, SpawnOptions } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"

import { isAgyModelId, parseAgyModelId, resolveAgyTarget, runAgyAcpTurn } from "./agy-acp-run.mjs"

function makeFakeAcpSpawn({ onRequest }: { onRequest?: (msg: Record<string, unknown>, send: (payload: unknown) => void) => void } = {}) {
  const calls: Array<{ command: string; args: readonly string[]; env: Record<string, string | undefined>; cwd: string | URL | undefined }> = []
  const permissions: Array<unknown> = []
  const spawnProcess = (command: string, args: readonly string[], options: SpawnOptions): ChildProcess => {
    calls.push({ command, args, env: (options.env ?? {}) as Record<string, string | undefined>, cwd: options.cwd })
    const child = new EventEmitter() as unknown as {
      stdin: PassThrough
      stdout: PassThrough
      stderr: PassThrough
      kill: () => boolean
      on: EventEmitter["on"]
      emit: EventEmitter["emit"]
    }
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => true
    const send = (payload: unknown) => child.stdout.write(`${JSON.stringify(payload)}\n`)
    let buf = ""
    child.stdin.on("data", (chunk: Buffer) => {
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
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "sess-1",
              configOptions: [
                { id: "model", currentValue: "gemini-4-argon" },
                { id: "thought", category: "thought_level", currentValue: "medium" },
              ],
            },
          })
        } else if (msg.method === "session/set_config_option") {
          send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } })
        } else if (msg.method === "session/prompt") {
          // Emit a tool permission request before answering so tests can inspect allow vs cancel.
          send({
            jsonrpc: "2.0",
            id: 999,
            method: "session/request_permission",
            params: { options: [{ optionId: "opt-allow", optionKind: "allow_once" }] },
          })
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello from acp" } } },
          })
          setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }), 10)
        }
        onRequest?.(msg, send)
      }
    })
    return child as never
  }
  return { spawnProcess, calls, permissions }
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

test("runAgyAcpTurn enforces tool-free confinement when tools=false and enables tools+extraEnv when tools=true", async () => {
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

    // 2. Tool-enabled dream mode with extraEnv, addDirs, and flushed logPath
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
