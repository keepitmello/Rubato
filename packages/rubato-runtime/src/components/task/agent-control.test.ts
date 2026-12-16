import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

import { RubatoTaskSettingsSchema } from "@rubato/config-core"
import {
  AGY_AGENT_MODELS, createTaskManager, createTaskRecordStore,
  type ManagedChildEvent, type ManagedChildListener, type ManagedRunner,
} from "@rubato/task"
import { FakeExtensionAPI } from "../../../test-support/fake-extension-api"
import { createAgentControlRegistry, defaultAgentControlDir } from "./agent-control-registry"
import type { TaskEngine } from "./engine"
import { createMutationNotifyingStore } from "./store-mutation-observer"
import { TASK_CONTROL_REQUEST, USER_CHILD_MESSAGE_TYPE, wireTaskRpcBridge } from "./task-rpc-bridge"

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), "rubato-control-"))
  const cwd = path.join(root, "work")
  const controlDir = path.join(root, "private")
  mkdirSync(cwd)
  return { root, cwd, controlDir, env: { RUBATO_AGENT_CONTROL_DIR: controlDir } }
}

function parent(box: ReturnType<typeof workspace>, sessionId: string, withRpc: boolean) {
  const pi = new FakeExtensionAPI()
  const rpc = new Map<string, (params: unknown) => unknown>()
  if (withRpc) Object.assign(pi, { rpc: {
    emit: () => {},
    handle: (name: string, handler: (params: unknown) => unknown) => rpc.set(name, handler),
  } })
  const listeners = new Set<ManagedChildListener>()
  const messages: string[] = []
  let aborted = false
  const runner: ManagedRunner = {
    start: async ({ taskId }) => ({
      task_id: taskId, sessionId: `child-${taskId}`, pid: undefined,
      setModel: async (input) => input,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      steer: async (text) => { messages.push(text) },
      followUp: async (text) => { messages.push(text) },
      abort: async () => { aborted = true },
      waitForOutcome: () => new Promise(() => {}),
      lastAssistantText: () => undefined, dispose: async () => {},
    }),
  }
  const store = createMutationNotifyingStore(createTaskRecordStore({ project_dir: box.cwd }), () => bridge.sync())
  const manager = createTaskManager({
    store, cwd: box.cwd, runners: { process: runner, "in-process": runner },
    config: RubatoTaskSettingsSchema.parse({ max_depth: 3 }),
    planner: (spec) => ({ kind: "resolved", plan: { model: spec.model! } }),
  })
  const engine = {
    stateDir: store.stateDir, manager,
    runtime: { sessionId: () => sessionId, cwd: () => box.cwd },
  } as unknown as TaskEngine
  const bridge = wireTaskRpcBridge(pi, engine, undefined, box.env)
  return {
    sessionId, pi, rpc, bridge, messages, manager, store, aborted: () => aborted,
    emit(event: ManagedChildEvent) { for (const listener of [...listeners]) listener(event) },
    async start(model: string, depth: number) {
      const result = await manager.start({ model, prompt: "start", parent_session_id: sessionId, root_session_id: "lead", depth })
      if (result.kind !== "started") throw new Error(result.kind)
      return result.task_id
    },
  }
}

type Entry = { taskId: string; token: string; url: string }
function request(entry: Entry, action: string, fields = {}, headers = {}) {
  return fetch(`${entry.url}/control`, {
    method: "POST", headers: { authorization: entry.token, "content-type": "application/json", ...headers },
    body: JSON.stringify({ action, taskId: entry.taskId, ...fields }),
  })
}
async function call(entry: Entry, action: string, fields = {}) {
  const response = await request(entry, action, fields)
  expect(response.status).toBe(200)
  return response.json()
}

describe("direct parent control across depths", () => {
  for (const signal of ["watch", "writing", "handle"] as const) {
    test(`Stop sees a resident self-wake via ${signal} without a running record`, async () => {
      const box = workspace()
      const host = parent(box, "lead", true)
      try {
        const taskId = await host.start("test/initial", 1)
        host.store.mutate(taskId, (record) => ({ ...record, status: "completed" }))
        await host.bridge.attach()
        const control = (action: string) => host.rpc.get(TASK_CONTROL_REQUEST)!({ action, taskId, reason: "stop now" })
        expect(await control("stop")).toMatchObject({ kind: "noop", state: { status: "completed" } })
        expect(host.aborted()).toBe(false)

        if (signal === "handle") host.manager.getResidentHandle(taskId)!.isRunActive = () => true
        if (signal === "watch") host.emit({ type: "agent_start" })
        const message = { role: "assistant", content: [{ type: "text", text: "still working" }] }
        if (signal === "writing") host.emit({ type: "message_update", message })
        expect(host.manager.get(taskId)?.status).toBe("completed")
        expect(await control("state")).toMatchObject({ state: { status: "running" } })
        if (signal === "writing") {
          expect(await control("liveMessage")).toMatchObject({ message, state: { status: "running" } })
        }
        expect(await control("stop")).toMatchObject({
          kind: "cancelled", previous_status: "completed", state: { status: "cancelled" },
        })
        expect(host.aborted()).toBe(true)
        expect(host.manager.get(taskId)).toMatchObject({ status: "cancelled", error_message: "stop now" })
        expect(await control("liveMessage")).toMatchObject({ message: null })
      } finally {
        host.bridge.dispose()
        rmSync(box.root, { recursive: true, force: true })
      }
    })
  }

  for (const [runner, withRpc] of [["pi", true], ["agy", true], ["agy", false], ["pi", false]] as const) {
    const agy = runner === "agy"
    const initial = agy ? AGY_AGENT_MODELS[0] : "test/initial"
    const next = agy ? AGY_AGENT_MODELS[1] : "test/next"
    test(`${withRpc ? "RPC" : "MCP-only"} lead and owner publish only direct ${runner} children on one authenticated listener`, async () => {
      const box = workspace()
      const lead = parent(box, "lead", withRpc)
      const owner = parent(box, "owner", withRpc)
      try {
        const childId = await lead.start(initial, 1)
        await Promise.all([lead.bridge.attach(), owner.bridge.attach()])
        const nestedId = await owner.start(initial, 2)
        lead.bridge.sync() // list(parent-session) also contains the root's grandchildren
        const stateDir = realpathSync(lead.store.stateDir)
        const prefix = createHash("sha256").update(stateDir).digest("hex").slice(0, 16)
        const file = (id: string) => path.join(box.controlDir, `${prefix}-${id}.json`)
        const read = (id: string): Entry => JSON.parse(readFileSync(file(id), "utf8"))
        const child = read(childId)
        const nested = read(nestedId)
        expect(child.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
        expect(child.url).toBe(nested.url)
        expect(child.token).not.toBe(nested.token)
        expect(readdirSync(box.controlDir)).toHaveLength(2)
        if (process.platform !== "win32") expect(statSync(box.controlDir).mode & 0o777).toBe(0o700)
        for (const [host, entry, other] of [[lead, child, nested], [owner, nested, child]] as const) {
          const { taskId } = entry
          expect(entry).toMatchObject({ version: 1, taskId, stateDir, pid: process.pid, parentSessionId: host.sessionId, updatedAt: expect.any(Number) })
          expect(entry.token).toMatch(/^[a-f0-9]{64}$/)
          if (process.platform !== "win32") expect(statSync(file(taskId)).mode & 0o777).toBe(0o600)
          expect((await request(entry, "state", {}, { authorization: "0".repeat(64) })).status).toBe(401)
          expect((await request(entry, "state", {}, { origin: "https://example.org" })).status).toBe(403)
          expect(await call(entry, "send", { taskId: other.taskId, message: "wrong parent" })).toMatchObject({ kind: "not_found" })
          const state = await call(entry, "state")
          expect(state).toMatchObject({ kind: "state", state: { runner, model: initial, canSetModel: true, controllable: true } })
          if (withRpc) expect(await host.rpc.get(TASK_CONTROL_REQUEST)!({ action: "state", taskId })).toEqual(state)
          else expect(host.pi.rpc).toBeUndefined()
          // A member's own inbox turn can be streaming even with a completed record.
          host.store.mutate(taskId, (record) => ({ ...record, status: "completed" }))
          host.emit({ type: "agent_start" })
          const message = { role: "assistant", content: [{ type: "text", text: `working:${taskId}` }] }
          host.emit({ type: "message_update", message })
          expect(await call(entry, "liveMessage")).toMatchObject({ kind: "liveMessage", message, state: { status: "running" } })
          host.emit({ type: "message_end", message })
          expect(await call(entry, "liveMessage")).toMatchObject({ message: null })
          host.store.mutate(taskId, (record) => ({ ...record, status: "running" }))
          expect(await call(entry, "setModel", { model: agy ? "test/next" : AGY_AGENT_MODELS[0] })).toMatchObject({ kind: "incompatible_runner" })
          expect(await call(entry, "setModel", { model: next, effort: "bad" })).toMatchObject({ kind: "invalid_arguments" })
          expect(host.pi.messages).toHaveLength(0)
          expect(await call(entry, "setModel", { model: next, effort: "high" })).toMatchObject({
            kind: "updated", task_id: taskId, model: next, effort: "high", state: { model: next, effort: "high" },
          })
          expect(await call(entry, "send", { message: `direct:${taskId}` })).toMatchObject({ kind: "steered", task_id: taskId })
          expect(host.messages).toEqual([`direct:${taskId}`])
          expect(await call(entry, "stop", { reason: "done" })).toMatchObject({ kind: "cancelled", state: { status: "cancelled" } })
          expect(host.aborted()).toBe(true)
          expect(host.pi.messages).toHaveLength(2)
          for (const notice of host.pi.messages) {
            expect(notice).toMatchObject({
              message: { customType: USER_CHILD_MESSAGE_TYPE, details: { task_id: taskId } }, options: { triggerTurn: false },
            })
          }
          expect(host.pi.messages[0].message.content).toContain(next)
          expect(host.pi.messages[1].message.content).toContain(`direct:${taskId}`)
        }
        lead.bridge.detach()
        expect(existsSync(file(childId))).toBe(false)
        expect((await request(child, "state")).status).toBe(401)
        expect((await request(nested, "state")).status).toBe(200)
        owner.bridge.dispose()
        expect((await request(nested, "state")).status).toBe(401)
        expect(readdirSync(box.controlDir)).toEqual([])
      } finally {
        lead.bridge.dispose()
        owner.bridge.dispose()
        rmSync(box.root, { recursive: true, force: true })
      }
    })
  }
})

for (const configured of [".rubato/custom-tasks", "~/custom-tasks"]) {
  test(`registry hashes the configured task directory ${configured} independently of the daemon cwd`, async () => {
    const box = workspace()
    const registry = createAgentControlRegistry({
      stateDir: configured, cwd: box.cwd, env: box.env, parentSessionId: "owner", handle: async () => ({}),
    })
    try {
      expect(box.cwd).not.toBe(process.cwd())
      const resolved = configured.startsWith("~")
        ? path.resolve(homedir(), "custom-tasks") : path.resolve(box.cwd, configured)
      if (!configured.startsWith("~")) mkdirSync(resolved, { recursive: true })
      const stateDir = existsSync(resolved) ? realpathSync(resolved) : resolved
      const prefix = createHash("sha256").update(stateDir).digest("hex").slice(0, 16)
      registry.sync(["st_custom"])
      await registry.ready
      const file = `${prefix}-st_custom.json`
      expect(readdirSync(box.controlDir)).toEqual([file])
      expect(JSON.parse(readFileSync(path.join(box.controlDir, file), "utf8")).stateDir).toBe(stateDir)
    } finally {
      registry.dispose()
      rmSync(box.root, { recursive: true, force: true })
    }
  })
}

test("registry directory precedence, workspace isolation and replacement-safe cleanup", async () => {
  const box = workspace()
  const stateDir = path.join(box.cwd, ".rubato", "task")
  mkdirSync(stateDir, { recursive: true })
  const options = { stateDir, cwd: box.cwd, parentSessionId: "owner", handle: async () => ({}) }
  const registry = createAgentControlRegistry({ ...options, env: box.env })
  try {
    expect(defaultAgentControlDir({ T3CODE_HOME: " /home/t3 " })).toBe(path.join("/home/t3", "userdata", "rubato-session-state", "agent-control"))
    expect(defaultAgentControlDir({ RUBATO_AGY_SPEED_DIR: " /speed ", RUBATO_AGENT_CONTROL_DIR: " " })).toBe(path.join("/speed", "agent-control"))
    expect(defaultAgentControlDir({ ...box.env, RUBATO_AGY_SPEED_DIR: "/speed" })).toBe(box.controlDir)
    registry.sync(["st_one", "st_two", "st_three", "../unsafe"])
    await registry.ready
    expect(readdirSync(box.controlDir)).toHaveLength(3)
    const [one, two] = readdirSync(box.controlDir).sort().map((name) => path.join(box.controlDir, name))
    const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
    writeFileSync(one, JSON.stringify({ ...read(one), pid: process.pid + 1 }))
    writeFileSync(two, JSON.stringify({ ...read(two), token: "f".repeat(64) }))
    registry.sync([])
    registry.dispose()
    expect(readdirSync(box.controlDir).sort()).toEqual([path.basename(one), path.basename(two)])
    for (const dir of [box.cwd, stateDir]) {
      const unsafe = createAgentControlRegistry({ ...options, env: { RUBATO_AGENT_CONTROL_DIR: dir } })
      unsafe.sync(["st_unsafe"])
      await unsafe.ready
      expect(readdirSync(dir).filter((name) => name.endsWith(".json"))).toEqual([])
      unsafe.dispose()
    }
    // Home-directory / companion sessions (cwd === home) still publish into ~/.rubato/... while rejecting stateDir.
    const fakeHome = path.join(box.root, "fake-home")
    const homeStateDir = path.join(fakeHome, ".rubato", "task")
    const homeControlDir = path.join(fakeHome, ".rubato", "t3-home", "userdata", "rubato-session-state", "agent-control")
    mkdirSync(homeStateDir, { recursive: true })
    const homeRegistry = createAgentControlRegistry({
      stateDir: homeStateDir,
      cwd: fakeHome,
      parentSessionId: "companion",
      homeDir: fakeHome,
      env: { RUBATO_AGENT_CONTROL_DIR: homeControlDir },
      handle: async () => ({}),
    })
    homeRegistry.sync(["st_home_ok"])
    await homeRegistry.ready
    expect(readdirSync(homeControlDir)).toHaveLength(1)
    homeRegistry.dispose()
    expect(readdirSync(homeControlDir)).toEqual([])
  } finally {
    registry.dispose()
    rmSync(box.root, { recursive: true, force: true })
  }
})
