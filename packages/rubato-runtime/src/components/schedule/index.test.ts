/// <reference types="bun-types" />

import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createScheduleStore, type ScheduleStore } from "@rubato/schedule-core"

import { FakeExtensionAPI } from "../../../test-support/fake-extension-api"
import { SCHEDULE_TOOL_DESCRIPTION, SCHEDULE_TOOL_NAME, createScheduleComponent, runScheduleTool } from "./index"

let root: string
let session: string
let store: ScheduleStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rubato-schedule-tool-"))
  session = join(root, "project")
  await mkdir(join(session, "sub"), { recursive: true })
  store = createScheduleStore({ root: join(root, "schedule") })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const text = (result: { content: Array<{ text: string }> }) => result.content.map((part) => part.text).join("\n")

describe("schedule tool", () => {
  it("#given a request in a session #when it registers a task #then it defaults to this folder and the default model and says when it runs", async () => {
    const result = await runScheduleTool(store, {
      action: "create", name: "Dependency check", prompt: "Check this repo's dependencies",
      schedule: { kind: "weekdays", time: "09:00" },
    }, session)
    expect(result.isError).toBeUndefined()
    const [task] = (await store.list()).tasks
    expect(task).toMatchObject({ name: "Dependency check", cwd: session, model: null, enabled: true })
    expect(text(result)).toContain("Weekdays (Mon–Fri) at 9:00 AM")
    expect(text(result)).toContain(`folder: ${session}`)
    expect(text(result)).toContain("user's default model")
    expect(text(result)).toContain(task!.nextRunAt!)
    expect(text(result)).toContain("scheduler is not running")
  })

  it("#given a relative or home folder #when it registers #then the folder resolves against the session", async () => {
    await runScheduleTool(store, { action: "create", name: "Sub", prompt: "x", cwd: "sub", schedule: { kind: "daily", time: "08:00" } }, session)
    expect((await store.list()).tasks[0]!.cwd).toBe(join(session, "sub"))
  })

  it("#given a schedule the picker cannot express #when it registers #then it refuses and names the closest supported one", async () => {
    const every5 = await runScheduleTool(store, { action: "create", name: "Five", prompt: "x", schedule: { kind: "interval", everyHours: 5 } }, session)
    expect(every5.isError).toBe(true)
    expect(text(every5)).toMatch(/Every (4|6) hours/)
    expect(text(every5)).toContain("Ask the user")
    const monthly = await runScheduleTool(store, { action: "create", name: "Monthly", prompt: "x", schedule: { kind: "monthly" as never, time: "09:00" } }, session)
    expect(monthly.isError).toBe(true)
    const overnight = await runScheduleTool(store, { action: "create", name: "Night", prompt: "x",
      schedule: { kind: "interval", everyHours: 2, window: { start: "22:00", end: "06:00" } } }, session)
    expect(text(overnight)).toContain("Every 2 hours")
    const past = await runScheduleTool(store, { action: "create", name: "Past", prompt: "x", schedule: { kind: "once", date: "2020-01-01", time: "09:00" } }, session)
    expect(text(past)).toContain("already passed")
    expect((await store.list()).tasks).toEqual([])
  })

  it("#given an existing task #when it updates, lists, previews and deletes by name #then only the given fields change", async () => {
    await runScheduleTool(store, { action: "create", name: "Morning research", prompt: "summarize", model: "anthropic/claude-sonnet-5", schedule: { kind: "daily", time: "09:00" } }, session)
    const updated = await runScheduleTool(store, { action: "update", task: "morning research", schedule: { kind: "weekly", days: ["mon", "fri"], time: "07:30" } }, session)
    expect(text(updated)).toContain("Every Mon, Fri at 7:30 AM")
    const [task] = (await store.list()).tasks
    expect(task).toMatchObject({ prompt: "summarize", model: "anthropic/claude-sonnet-5", cwd: session })
    const cleared = await runScheduleTool(store, { action: "update", task: task!.id, model: "" }, session)
    expect(text(cleared)).toContain("user's default model")
    expect(text(await runScheduleTool(store, { action: "list" }, session))).toContain("Morning research")
    expect(text(await runScheduleTool(store, { action: "preview", schedule: { kind: "interval", everyHours: 3 } }, session))).toContain("Every 3 hours")
    const deleted = await runScheduleTool(store, { action: "delete", task: "Morning research" }, session)
    expect(text(deleted)).toContain("Sessions it already created are kept")
    expect((await store.list()).tasks).toEqual([])
  })

  it("#given no scheduler #when asked to run now #then it refuses instead of pretending", async () => {
    await runScheduleTool(store, { action: "create", name: "Now", prompt: "x", schedule: { kind: "daily", time: "09:00" } }, session)
    const result = await runScheduleTool(store, { action: "run_now", task: "Now" }, session)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("scheduler is not running")
  })

  it("#given a running scheduler #when asked to run now #then the request is queued for it", async () => {
    await runScheduleTool(store, { action: "create", name: "Now", prompt: "x", schedule: { kind: "daily", time: "09:00" } }, session)
    await writeFile(store.files.scheduler, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), lastTickAt: new Date().toISOString() }))
    const result = await runScheduleTool(store, { action: "run_now", task: "Now" }, session)
    expect(result.isError).toBeUndefined()
    expect((await store.list()).tasks[0]!.running).toBe(true)
  })

  it("#given an unknown task name #when it edits #then it refuses", async () => {
    const result = await runScheduleTool(store, { action: "delete", task: "nothing" }, session)
    expect(result.isError).toBe(true)
  })

  it("#given send_to #when it registers #then the task sends its text to that conversation and keeps no folder or model", async () => {
    const here = await runScheduleTool(store, { action: "create", name: "Stand-up", prompt: "Stand-up time.", send_to: "this",
      schedule: { kind: "weekdays", time: "10:00" } }, session, "01a15e20-97b6-72b9-af17-78043d518515")
    expect(here.isError).toBeUndefined()
    expect(text(here)).toContain("sends to: conversation 01a15e20-97b6-72b9-af17-78043d518515 (no new session)")
    expect(text(here)).not.toContain("folder:")
    await runScheduleTool(store, { action: "create", name: "Evening report", prompt: "Report.", send_to: "companion",
      schedule: { kind: "daily", time: "20:00" } }, session)
    const tasks = (await store.list()).tasks
    expect(tasks.map((task) => [task.sendTo, task.cwd, task.model])).toEqual([
      ["01a15e20-97b6-72b9-af17-78043d518515", null, null], ["companion", null, null]])
    expect(text(await runScheduleTool(store, { action: "list" }, session))).toContain("sends to: companion segno (the default)")
    // A model on a message task is refused; switching back to a session takes the session's folder.
    expect((await runScheduleTool(store, { action: "update", task: "Evening report", model: "xai/grok-4.7" }, session)).isError).toBe(true)
    const back = await runScheduleTool(store, { action: "update", task: "Evening report", send_to: "", cwd: "sub" }, session)
    expect((await store.get(tasks[1]!.id))).toMatchObject({ sendTo: null, cwd: join(session, "sub") })
    expect(text(back)).toContain("folder:")
  })

  it("#given an additional companion #when it schedules to companion #then the durable target follows its own identity", async () => {
    const result = await runScheduleTool(store, { action: "create", name: "Own wake", prompt: "Look in.",
      send_to: "companion", schedule: { kind: "daily", time: "20:00" } }, session, "other-session", "other")
    expect(result.isError).toBeUndefined()
    expect((await store.list()).tasks[0]!.sendTo).toBe("companion:other")
    expect(text(await runScheduleTool(store, { action: "list" }, session))).toContain("sends to: companion other (no new session)")
  })

  it("#given companion:<id> #when any conversation registers it #then the task names that companion", async () => {
    await runScheduleTool(store, { action: "create", name: "Roo's", prompt: "Look in.", send_to: "companion:roo",
      schedule: { kind: "daily", time: "20:00" } }, session, "segno-session", "segno")
    expect((await store.list()).tasks[0]!.sendTo).toBe("companion:roo")
  })

  it("#given send_to this without a conversation id #when it registers #then it refuses", async () => {
    const result = await runScheduleTool(store, { action: "create", name: "Here", prompt: "x", send_to: "this", schedule: { kind: "daily", time: "09:00" } }, session)
    expect(result.isError).toBe(true)
    expect((await store.list()).tasks).toEqual([])
  })

  it("#given everyMinutes and a condition #when creating, updating, clearing and listing #then all fields round-trip cleanly", async () => {
    const created = await runScheduleTool(store, {
      action: "create",
      name: "PR Watcher",
      prompt: "Review queued PRs",
      schedule: { kind: "interval", everyMinutes: 15, window: { start: "09:00", end: "18:00" } },
      condition: { command: "echo '#101'", summary: "3+ open PRs", mode: "on_change", timeoutSec: 30 },
    }, session)
    expect(created.isError).toBeUndefined()
    expect(text(created)).toContain("Every 15 minutes (09:00–18:00)")
    expect(text(created)).toContain("condition: 3+ open PRs [on_change, 30s]")

    const [task] = (await store.list()).tasks
    expect(task?.schedule).toEqual({ kind: "interval", everyMinutes: 15, window: { start: "09:00", end: "18:00" } })
    expect(task?.condition).toEqual({ command: "echo '#101'", summary: "3+ open PRs", mode: "on_change", timeoutSec: 30, passOutput: true })

    const cleared = await runScheduleTool(store, { action: "update", task: "PR Watcher", condition: null }, session)
    expect(cleared.isError).toBeUndefined()
    expect((await store.get(task!.id)).condition).toBeNull()

    const unsupported = await runScheduleTool(store, { action: "preview", schedule: { kind: "interval", everyMinutes: 7 } }, session)
    expect(unsupported.isError).toBe(true)
    expect(text(unsupported)).toContain("Every 5 minutes")
  })

  it("#given test_condition #when testing inline or an existing task #then it returns matched, output, fingerprint and changed status", async () => {
    const inlineMet = await runScheduleTool(store, {
      action: "test_condition",
      condition: { command: "pwd && echo ok", summary: "Cwd check" },
      cwd: "sub",
    }, session)
    expect(inlineMet.isError).toBeUndefined()
    expect(inlineMet.details.matched).toBe(true)
    expect(inlineMet.details.exitCode).toBe(0)
    expect(inlineMet.details.changed).toBe(true)
    expect(String(inlineMet.details.output)).toContain(join(session, "sub"))

    const inlineUnmet = await runScheduleTool(store, {
      action: "test_condition",
      condition: { command: "echo 'not enough' >&2; exit 1" },
    }, session)
    expect(inlineUnmet.isError).toBeUndefined()
    expect(inlineUnmet.details.matched).toBe(false)
    expect(inlineUnmet.details.exitCode).toBe(1)
    expect(inlineUnmet.details.error).toBeNull()

    await runScheduleTool(store, {
      action: "create",
      name: "Saved Cond",
      prompt: "Run",
      schedule: { kind: "interval", everyMinutes: 10 },
      condition: { command: "echo same-output", summary: "Saved check" },
    }, session)
    const first = await runScheduleTool(store, { action: "test_condition", task: "Saved Cond" }, session)
    expect(first.isError).toBeUndefined()
    expect(first.details.matched).toBe(true)
    expect(first.details.changed).toBe(true)

    // Simulate a previous trigger with the same fingerprint.
    const [saved] = (await store.list()).tasks
    await (store as unknown as { mutate(fn: (s: { tasks: Array<{ id: string; conditionState: unknown }> }) => void): Promise<void> }).mutate((state) => {
      state.tasks.find((t) => t.id === saved!.id)!.conditionState = {
        lastCheckedAt: new Date().toISOString(),
        lastMatched: true,
        lastFingerprint: first.details.fingerprint,
        lastTriggeredFingerprint: first.details.fingerprint,
        lastOutputPreview: "same-output",
        lastError: null,
        unmetCount: 0,
      }
    })
    const second = await runScheduleTool(store, { action: "test_condition", task: "Saved Cond" }, session)
    expect(second.details.matched).toBe(true)
    expect(second.details.changed).toBe(false)
    expect(second.details.wouldTrigger).toBe(false)

    // Task without condition is refused cleanly.
    await runScheduleTool(store, { action: "create", name: "Plain", prompt: "x", schedule: { kind: "daily", time: "09:00" } }, session)
    const noCond = await runScheduleTool(store, { action: "test_condition", task: "Plain" }, session)
    expect(noCond.isError).toBe(true)
    expect(text(noCond)).toContain("no condition")

    // Tool description guides lightweight zero-token checks vs full scheduled prompts.
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("test_condition")
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("ego-browser")
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("osascript")
  })
})

describe("createScheduleComponent", () => {
  it("#given a session #when registered #then the schedule tool sits behind tool_search and is bound to the session folder", async () => {
    const pi = new FakeExtensionAPI()
    const component = createScheduleComponent({ resolveCwd: () => session, createStore: () => store })
    await component.register(pi, { logger: { info() {}, warn() {}, error() {} }, config: { getFlag: () => undefined } })
    const tool = pi.tools.find((item) => item.name === SCHEDULE_TOOL_NAME) as Record<string, unknown> & { execute: Function }
    expect(tool.exposure).toBe("search")
    await tool.execute("call-1", { action: "create", name: "Bound", prompt: "x", schedule: { kind: "daily", time: "10:00" } })
    expect((await store.list()).tasks[0]!.cwd).toBe(pi.cwd ?? session)
    await tool.execute("call-2", { action: "create", name: "Here", prompt: "x", send_to: "this", schedule: { kind: "daily", time: "10:00" } },
      undefined, undefined, { sessionManager: { getSessionId: () => "01a15e20-97b6-72b9-af17-78043d518515" } })
    expect((await store.list()).tasks[1]!.sendTo).toBe("01a15e20-97b6-72b9-af17-78043d518515")
  })

  it("#given a companion's session in a shared engine #when it schedules to companion #then its own env, not the process's, names the companion", async () => {
    const pi = new FakeExtensionAPI()
    expect(process.env.RUBATO_COMPANION_ID).toBeUndefined()
    const component = createScheduleComponent({ resolveCwd: () => session, createStore: () => store, env: { RUBATO_COMPANION_ID: "roo" } })
    await component.register(pi, { logger: { info() {}, warn() {}, error() {} }, config: { getFlag: () => undefined } })
    const tool = pi.tools.find((item) => item.name === SCHEDULE_TOOL_NAME) as Record<string, unknown> & { execute: Function }
    await tool.execute("call-1", { action: "create", name: "Own", prompt: "x", send_to: "companion", schedule: { kind: "daily", time: "10:00" } })
    expect((await store.list()).tasks[0]!.sendTo).toBe("companion:roo")
  })
})
