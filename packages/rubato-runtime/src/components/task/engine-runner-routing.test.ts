import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadRubatoConfig } from "@rubato/config-core"
import type { UsageRecord } from "@earendil-works/pi-coding-agent"
import type {
  ExecutionMode,
  ManagedChildHandle,
  ManagedChildEvent,
  ManagedChildListener,
  ManagedRunner,
  ManagedStartSpec,
  RunnerOutcome,
} from "@rubato/task"

import { FakeExtensionAPI } from "../../../test-support/fake-extension-api"
import { composeTaskEngine, type TaskRunnerFactories } from "./engine"
import { PRODUCT_MODEL_ORDER } from "@rubato/model-core"
import { createTeamServiceTestModelRegistry } from "./team-service-test-model-registry"

// 테스트용 모델 registry 는 현재 xai 피커 행을 등록한다. 값은 제품 카탈로그가 소유한다.
const TEST_MODEL = `xai/${PRODUCT_MODEL_ORDER.xai[0]}`

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "rubato-runtime-engine-routing-"))
  tempRoots.push(dir)
  return dir
}

// A never-settling outcome handle: the routing test only asserts WHICH runner received the spec, so
// the child must not transition to terminal and clear the live bookkeeping before the assertion runs.
function fakeHandle(spec: ManagedStartSpec, pid: number | undefined): ManagedChildHandle {
  return {
    task_id: spec.taskId,
    sessionId: undefined,
    pid,
    steer: () => Promise.resolve(),
    followUp: () => Promise.resolve(),
    abort: () => Promise.resolve(),
    subscribe: () => () => {},
    waitForOutcome: () => new Promise<RunnerOutcome>(() => {}),
    lastAssistantText: () => undefined,
    dispose: () => Promise.resolve(),
  }
}

type Spy = {
  readonly mode: ExecutionMode
  readonly specs: ManagedStartSpec[]
  readonly runner: ManagedRunner
  emit(event: ManagedChildEvent): void
}

function spyRunner(mode: ExecutionMode, pid: number | undefined): Spy {
  const specs: ManagedStartSpec[] = []
  const listeners = new Set<ManagedChildListener>()
  const runner: ManagedRunner = {
    start: (spec) => {
      specs.push(spec)
      return Promise.resolve({
        ...fakeHandle(spec, pid),
        subscribe(listener: ManagedChildListener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      })
    },
  }
  return { mode, specs, runner, emit(event) { for (const listener of listeners) listener(event) } }
}

function composeWithSpies(appendUsage?: (record: UsageRecord) => void) {
  const cwd = tempProject()
  const inProcess = spyRunner("in-process", undefined)
  const process = spyRunner("process", 4242)
  const runnerFactories: TaskRunnerFactories = {
    inProcess: () => inProcess.runner,
    process: () => process.runner,
  }
  const engine = composeTaskEngine({
    pi: Object.assign(new FakeExtensionAPI(), { appendUsage }),
    rubatoConfig: loadRubatoConfig({ cwd }).config,
    cwd,
    sharedParentTools: () => [],
    runnerFactories,
  })
  engine.runtime.captureFrom({ modelRegistry: createTeamServiceTestModelRegistry() })
  return { inProcess, process, engine }
}

describe("task engine runner routing", () => {
  for (const mode of ["process", "in-process"] as const) {
    it(`charges live ${mode} usage once, to its own parent only`, async () => {
      const charges: UsageRecord[] = []
      const { engine, inProcess, process } = composeWithSpies((record) => charges.push(record))
      const runner = mode === "process" ? process : inProcess
      engine.runtime.captureFrom({ sessionManager: { getSessionId: () => "session-a" } })
      const result = await engine.manager.start({
        prompt: "work", parent_session_id: "session-a", depth: 0, execution_mode: mode,
        model: TEST_MODEL, run_in_background: true,
      })
      if (result.kind !== "started") throw new Error(result.kind)
      const usage = { input: 1, output: 3, reasoning: 1, cacheRead: 5, cacheWrite: 7, totalTokens: 16,
        cost: { input: 0, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.125, totalFromProvider: true } }
      const message = { role: "assistant", provider: "fixture", model: "route", responseModel: "actual",
        responseId: "r1", timestamp: 1, usage, stopReason: "aborted" }
      runner.emit({ type: "message_update", message })
      runner.emit({ type: "message_end", message })
      runner.emit({ type: "message_end", message: { ...message } })
      runner.emit({ type: "agent_end", message })
      expect(charges).toEqual([{ kind: "subagent", provider: "fixture", model: "actual", usage, note: result.task_id }])
      // Same timestamp and totals can be another real call. A nested charge arrives as an entry,
      // not as a second assistant message, and must not get lost or billed twice.
      runner.emit({ type: "message_end", message: { ...message, responseId: "r2" } })
      const entry = { id: "grandchild", type: "usage", kind: "subagent", provider: "fixture", model: "other", usage }
      runner.emit({ type: "entry_appended", entry })
      runner.emit({ type: "entry_appended", entry })
      expect(charges.map((item) => item.model)).toEqual(["actual", "actual", "other"])
      runner.emit({ type: "message_end", message: { role: "assistant" } })
      runner.emit({ type: "message_end", message: { role: "toolResult", usage: { output: 4, cost: 0.03 } } })
      runner.emit({ type: "compaction_end", result: { usage: { input_tokens: 3, cost: { total: 0.01 } } } })
      expect(charges[3]?.usage).toMatchObject({ output: 4, input: 0, totalTokens: 4, cost: { total: 0.03 } })
      expect(charges[4]?.usage).toMatchObject({ input: 3, output: 0, totalTokens: 3, cost: { total: 0.01 } })
      engine.runtime.captureFrom({ sessionManager: { getSessionId: () => "session-b" } })
      runner.emit({ type: "message_end", message: { ...message, responseId: "late" } })
      expect(charges).toHaveLength(5)
    })
  }

  it("#given an invalid event task id #when the adapter appends an audit event #then store rejection is contained", () => {
    // given
    const { engine } = composeWithSpies()

    // when / then
    expect(() => engine.appendTaskEvent("not-a-task-id", { type: "probe", payload: {} })).not.toThrow()
  })

  it("#given a process-mode spawn #when the manager launches #then the process runner receives the spec and the in-process runner does not", async () => {
    // given the engine wired with distinct in-process and process runner spies
    const { inProcess, process, engine } = composeWithSpies()

    // when a task is started in process execution mode (explicit model bypasses the registry)
    const result = await engine.manager.start({
      prompt: "do the process work",
      parent_session_id: "session-a",
      depth: 0,
      execution_mode: "process",
      model: TEST_MODEL,
      run_in_background: true,
    })

    // then the process runner got exactly one spec and the in-process runner got none
    expect(result.kind).toBe("started")
    expect(process.specs).toHaveLength(1)
    expect(inProcess.specs).toHaveLength(0)
  })

  it("#given an in-process spawn #when the manager launches #then the in-process runner receives the spec and the process runner does not", async () => {
    // given the same distinct-runner wiring
    const { inProcess, process, engine } = composeWithSpies()

    // when a task is started in in-process execution mode
    const result = await engine.manager.start({
      prompt: "do the in-process work",
      parent_session_id: "session-a",
      depth: 0,
      execution_mode: "in-process",
      model: TEST_MODEL,
      run_in_background: true,
    })

    // then only the in-process runner was used
    expect(result.kind).toBe("started")
    expect(inProcess.specs).toHaveLength(1)
    expect(process.specs).toHaveLength(0)
  })
})
