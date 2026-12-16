import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"

import { baseSpec, cleanupProjects, makeManager } from "../../../../task/src/manager/__fixtures__/manager-fakes"
import { COLD_SEND_TOKENS, resolveStateDir, resolveTeamRuntimeDirs, TeamColdCacheError } from "@rubato/task"
import { childSessionDir } from "../../../../task/src/tools/output/transcript/session-dir"

import { makeShutdownMessenger } from "./team-service-support"

afterEach(cleanupProjects)

describe("makeShutdownMessenger", () => {
  test("#given a mapped running member #when a shutdown notice is sent #then the notice steers into the running turn", async () => {
    const { manager, inProcess, project } = makeManager()
    const started = await manager.start(baseSpec({ name: "beta" }))
    if (started.kind !== "started") throw new Error("expected started")
    const runtimeDir = resolveTeamRuntimeDirs({ project_dir: project }, "run-1").runtimeDir
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, "senpi-task-members.json"), `${JSON.stringify({ beta: started.task_id })}\n`)

    const messenger = makeShutdownMessenger(manager, { project_dir: project }, "run-1")
    await messenger({ to: "beta", kind: "shutdown_request", body: "finish current work" })

    const handle = inProcess.handles.get(started.task_id)
    if (handle === undefined) throw new Error("expected member handle")
    expect(handle.steerCalls).toEqual(["[team shutdown_request] finish current work"])
    expect(handle.followUpCalls).toEqual([])
  })

  test("#given an interrupted member with a cold >100k session #when shutdown notice is sent without allowCold #then TeamColdCacheError is thrown instead of silently swallowing", async () => {
    const { manager, inProcess, project } = makeManager()
    const started = await manager.start(baseSpec({ name: "beta", model: "anthropic/claude-sonnet-4" }))
    if (started.kind !== "started") throw new Error("expected started")
    const handle = inProcess.handles.get(started.task_id)!
    const settled = manager.waitFor(started.task_id)
    await manager.interruptTask(started.task_id)
    handle.settle({ status: "cancelled" })
    await settled

    const stateDir = { project_dir: project }
    const runtimeDir = resolveTeamRuntimeDirs(stateDir, "run-1").runtimeDir
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, "senpi-task-members.json"), `${JSON.stringify({ beta: started.task_id })}\n`)

    const sentAtMs = Date.now() - 90 * 60_000
    const sessionDir = childSessionDir(resolveStateDir(stateDir), started.task_id)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(
      join(sessionDir, "2026-04-19T00-00-00.jsonl"),
      `${JSON.stringify({
        type: "message",
        timestamp: new Date(sentAtMs).toISOString(),
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          stopReason: "stop",
          usage: { input: 1000, cacheRead: COLD_SEND_TOKENS + 40_000, cacheWrite: 0, totalTokens: COLD_SEND_TOKENS + 41_000 },
          timing: { sentAt: sentAtMs },
        },
      })}\n`,
    )

    const messenger = makeShutdownMessenger(manager, stateDir, "run-1")
    await expect(messenger({ to: "beta", kind: "shutdown_request", body: "wrap up" })).rejects.toBeInstanceOf(TeamColdCacheError)
    expect(handle.followUpCalls).toEqual([])
    expect(handle.steerCalls).toEqual([])
  })
})
