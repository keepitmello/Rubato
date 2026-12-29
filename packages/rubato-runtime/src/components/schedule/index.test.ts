/// <reference types="bun-types" />

import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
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
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("system_prompt")
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("list_prompts")
    expect(SCHEDULE_TOOL_DESCRIPTION).toContain("plain strings are always treated as inline text")
  })

  it("#given registered prompts and inline text #when creating, inspecting, updating, and clearing system_prompt #then all forms round-trip cleanly with helpful errors", async () => {
    const home = join(root, "home")
    const promptsDir = join(home, ".rubato", "prompts")
    await mkdir(promptsDir, { recursive: true })
    const helenaFile = join(promptsDir, "helena.md")
    const reviewerA = join(promptsDir, "reviewer-a.md")
    const reviewerB = join(promptsDir, "reviewer-b.md")
    const missingFile = join(promptsDir, "missing.md")
    await writeFile(helenaFile, "You are Helena.")
    await writeFile(reviewerA, "Reviewer A")
    await writeFile(reviewerB, "Reviewer B")
    await writeFile(
      join(home, ".rubato", "session-prompts.json"),
      JSON.stringify({
        version: 1,
        prompts: [
          { path: helenaFile, label: "헬레나" },
          { path: reviewerA, label: "Reviewer" },
          { path: reviewerB, label: "Reviewer" },
          { path: missingFile, label: "Ghost" },
        ],
      }),
    )
    const env = { HOME: home }

    // list_prompts discovers registered prompts and flags missing files.
    const listedPrompts = await runScheduleTool(store, { action: "list_prompts" }, session, undefined, undefined, env)
    expect(listedPrompts.isError).toBeUndefined()
    expect(text(listedPrompts)).toContain(`헬레나 [id file:${helenaFile}]`)
    expect(text(listedPrompts)).toContain("Ghost")
    expect(text(listedPrompts)).toContain("(missing on disk)")

    // Create by registered label via { id }.
    const longPrompt = "A".repeat(350)
    const created = await runScheduleTool(store, {
      action: "create",
      name: "Helena Briefing",
      prompt: longPrompt,
      system_prompt: { id: "헬레나" },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(created.isError).toBeUndefined()
    expect(text(created)).toContain(`system prompt: 헬레나 (file:${helenaFile})`)
    const [saved] = (await store.list()).tasks
    expect(saved?.systemPrompt).toEqual({ id: `file:${helenaFile}` })

    // action: "get" returns full untruncated prompt and registered prompt metadata.
    const gotReg = await runScheduleTool(store, { action: "get", task: "Helena Briefing" }, session, undefined, undefined, env)
    expect(gotReg.isError).toBeUndefined()
    expect(text(gotReg)).toContain(longPrompt)
    expect(text(gotReg)).toContain(`registered "헬레나" (file:${helenaFile}, source: ${helenaFile})`)

    // Update with inline { text, label } and inspect full untruncated inline text via "get".
    const longSystemPrompt = `Line 1: strict audit\n${"B".repeat(400)}`
    const updatedInline = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: { text: longSystemPrompt, label: "Strict auditor" },
    }, session, undefined, undefined, env)
    expect(updatedInline.isError).toBeUndefined()
    expect(text(updatedInline)).toContain('system prompt: Strict auditor (421 chars; use action "get" to read full text)')

    const gotInline = await runScheduleTool(store, { action: "get", task: "Helena Briefing" }, session, undefined, undefined, env)
    expect(gotInline.isError).toBeUndefined()
    expect(text(gotInline)).toContain('system prompt: custom inline "Strict auditor" (421 chars)')
    expect(text(gotInline)).toContain(longSystemPrompt)

    // Plain string is always inline text, even when it matches a registered prompt label or starts with file:.
    const byPlainLabel = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: "헬레나",
    }, session, undefined, undefined, env)
    expect(byPlainLabel.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toEqual({ text: "헬레나" })

    const byPlainFilePrefix = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: "file:/nope.md",
    }, session, undefined, undefined, env)
    expect(byPlainFilePrefix.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toEqual({ text: "file:/nope.md" })

    // Plain string freeform text saves as inline { text }.
    const byPlainText = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: "You are a concise release engineer.",
    }, session, undefined, undefined, env)
    expect(byPlainText.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toEqual({ text: "You are a concise release engineer." })

    // Clear back to Rubato default via null and "".
    const clearedNull = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: null,
    }, session, undefined, undefined, env)
    expect(clearedNull.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toBeNull()
    expect(text(await runScheduleTool(store, { action: "get", task: "Helena Briefing" }, session, undefined, undefined, env))).toContain("system prompt: Rubato default")

    await runScheduleTool(store, { action: "update", task: "Helena Briefing", system_prompt: { id: `file:${helenaFile}` } }, session, undefined, undefined, env)
    const clearedEmpty = await runScheduleTool(store, { action: "update", task: "Helena Briefing", system_prompt: "" }, session, undefined, undefined, env)
    expect(clearedEmpty.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toBeNull()

    // Helpful validation errors: unknown registered prompt names available ones; ambiguous names ids; missing says missing on disk.
    const unknown = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: { id: "Nonexistent" },
    }, session, undefined, undefined, env)
    expect(unknown.isError).toBe(true)
    expect(text(unknown)).toContain('Registered prompt "Nonexistent" was not found.')
    expect(text(unknown)).toContain(`헬레나 (file:${helenaFile})`)

    const unknownFile = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: { id: "file:/nope.md" },
    }, session, undefined, undefined, env)
    expect(unknownFile.isError).toBe(true)
    expect(text(unknownFile)).toContain("Available registered prompts:")

    const ambiguous = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: { id: "Reviewer" },
    }, session, undefined, undefined, env)
    expect(ambiguous.isError).toBe(true)
    expect(text(ambiguous)).toContain(`file:${reviewerA}`)
    expect(text(ambiguous)).toContain(`file:${reviewerB}`)

    const missing = await runScheduleTool(store, {
      action: "update",
      task: "Helena Briefing",
      system_prompt: { id: "Ghost" },
    }, session, undefined, undefined, env)
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain("missing on disk")

    // send_to tasks reject system_prompt, and switching a session task to send_to clears systemPrompt.
    const msgRefused = await runScheduleTool(store, {
      action: "create",
      name: "Bad Msg",
      prompt: "hi",
      send_to: "companion",
      system_prompt: { text: "Nope" },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(msgRefused.isError).toBe(true)
    expect(text(msgRefused)).toContain("system prompt")

    await runScheduleTool(store, { action: "update", task: "Helena Briefing", system_prompt: { id: "헬레나" } }, session, undefined, undefined, env)
    const switchedToMsg = await runScheduleTool(store, { action: "update", task: "Helena Briefing", send_to: "companion", prompt: "Short reminder" }, session, undefined, undefined, env)
    expect(switchedToMsg.isError).toBeUndefined()
    expect((await store.get(saved!.id)).systemPrompt).toBeNull()
  })

  it("#given no registry file yet #when listing or resolving prompts #then it discovers seed candidates read-only without writing session-prompts.json", async () => {
    const home = join(root, "seed-home")
    const promptsDir = join(home, ".rubato", "prompts")
    const docsDir = join(home, "Documents")
    const agentsDir = join(home, ".gemini", "config", "agents")
    await mkdir(promptsDir, { recursive: true })
    await mkdir(docsDir, { recursive: true })
    await mkdir(agentsDir, { recursive: true })

    const personaFile = join(promptsDir, "persona.md")
    const plainTxt = join(promptsDir, "notes.txt")
    const hiddenFile = join(promptsDir, ".secret.md")
    const soulFile = join(docsDir, "SOUL.md")
    const userAgent = join(agentsDir, "helena.md")
    await writeFile(personaFile, "---\nname: Persona\n---\nYou are Persona.")
    await writeFile(plainTxt, "Plain prompt")
    await writeFile(hiddenFile, "Hidden")
    await writeFile(soulFile, "# Soul\nBe kind.")
    await writeFile(userAgent, "---\nname: '헬레나'\n---\nYou are Helena.")
    for (const internal of [
      "rubato-lead.md",
      "rubato-lead-deadbeef.md",
      "rubato-teammate.md",
      "rubato-agent.md",
      "rubato-companion-abcd1234.md",
      "rubato-prompt-abcd1234.md",
    ]) {
      await writeFile(join(agentsDir, internal), "---\nname: Internal\n---\nIgnore me.")
    }
    const env = { HOME: home }
    const registryFile = join(home, ".rubato", "session-prompts.json")

    const listed = await runScheduleTool(store, { action: "list_prompts" }, session, undefined, undefined, env)
    expect(listed.isError).toBeUndefined()
    const prompts = listed.details.prompts as Array<{ id: string; label: string; source: string }>
    expect(prompts).toEqual([
      { id: `file:${plainTxt}`, label: "notes", source: plainTxt },
      { id: `file:${personaFile}`, label: "Persona", source: personaFile },
      { id: `file:${soulFile}`, label: "SOUL", source: soulFile },
      { id: `file:${userAgent}`, label: "헬레나", source: userAgent },
    ])
    expect(text(listed)).not.toContain("Internal")
    expect(text(listed)).not.toContain(".secret.md")
    // Read-only: registry file must not be created.
    await expect(access(registryFile)).rejects.toThrow()

    const created = await runScheduleTool(store, {
      action: "create",
      name: "Persona Brief",
      prompt: "Summarize",
      system_prompt: { id: "Persona" },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(created.isError).toBeUndefined()
    expect((await store.list()).tasks[0]!.systemPrompt).toEqual({ id: `file:${personaFile}` })
    await expect(access(registryFile)).rejects.toThrow()
  })

  it("#given a malformed or unreadable prompt registry #when using the tool #then registry actions error clearly while inline edits and task listing stay resilient", async () => {
    const home = join(root, "broken-home")
    const rubatoDir = join(home, ".rubato")
    const promptsDir = join(rubatoDir, "prompts")
    await mkdir(promptsDir, { recursive: true })
    const personaFile = join(promptsDir, "persona.md")
    await writeFile(personaFile, "Persona body")
    const env = { HOME: home }

    // First create a task referencing a valid registered prompt.
    await writeFile(
      join(rubatoDir, "session-prompts.json"),
      JSON.stringify({ version: 1, prompts: [{ path: personaFile, label: "Persona" }] }),
    )
    const created = await runScheduleTool(store, {
      action: "create",
      name: "Registered Task",
      prompt: "Run",
      system_prompt: { id: `file:${personaFile}` },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(created.isError).toBeUndefined()
    const taskId = (await store.list()).tasks[0]!.id

    // Corrupt the registry file.
    await writeFile(join(rubatoDir, "session-prompts.json"), "{ not valid json")

    const listPrompts = await runScheduleTool(store, { action: "list_prompts" }, session, undefined, undefined, env)
    expect(listPrompts.isError).toBe(true)
    expect(text(listPrompts)).toContain("not valid JSON")
    expect(text(listPrompts)).not.toContain("No registered system prompts found")

    const createWithId = await runScheduleTool(store, {
      action: "create",
      name: "Should Fail",
      prompt: "Run",
      system_prompt: { id: `file:${personaFile}` },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(createWithId.isError).toBe(true)
    expect(text(createWithId)).toContain("not valid JSON")

    // Listing and getting tasks do not crash and report unreadable registry instead of "not registered".
    const listedTasks = await runScheduleTool(store, { action: "list" }, session, undefined, undefined, env)
    expect(listedTasks.isError).toBeUndefined()
    expect(text(listedTasks)).toContain("prompt registry unreadable")
    expect(text(listedTasks)).not.toContain("not registered")

    const gotTask = await runScheduleTool(store, { action: "get", task: taskId }, session, undefined, undefined, env)
    expect(gotTask.isError).toBeUndefined()
    expect(text(gotTask)).toContain("prompt registry unreadable")
    expect(text(gotTask)).not.toContain("NOT FOUND")
    expect(gotTask.details.promptRegistryError).toBeDefined()
    expect(gotTask.details.registeredPrompt).toBeUndefined()

    // Inline object, plain string, null, and "" still work cleanly despite the malformed registry.
    const updatedInlineObj = await runScheduleTool(store, {
      action: "update",
      task: taskId,
      system_prompt: { text: "Inline override", label: "Override" },
    }, session, undefined, undefined, env)
    expect(updatedInlineObj.isError).toBeUndefined()
    expect((await store.get(taskId)).systemPrompt).toEqual({ text: "Inline override", label: "Override" })

    const updatedPlain = await runScheduleTool(store, {
      action: "update",
      task: taskId,
      system_prompt: "Plain inline",
    }, session, undefined, undefined, env)
    expect(updatedPlain.isError).toBeUndefined()
    expect((await store.get(taskId)).systemPrompt).toEqual({ text: "Plain inline" })

    const clearedNull = await runScheduleTool(store, {
      action: "update",
      task: taskId,
      system_prompt: null,
    }, session, undefined, undefined, env)
    expect(clearedNull.isError).toBeUndefined()
    expect((await store.get(taskId)).systemPrompt).toBeNull()

    const clearedEmpty = await runScheduleTool(store, {
      action: "update",
      task: taskId,
      system_prompt: "",
    }, session, undefined, undefined, env)
    expect(clearedEmpty.isError).toBeUndefined()
    expect((await store.get(taskId)).systemPrompt).toBeNull()

    // Injected throwing listPrompts is also surfaced rather than silently turned into [].
    const injectedFail = await runScheduleTool(
      store,
      { action: "list_prompts" },
      session,
      undefined,
      undefined,
      env,
      undefined,
      async () => { throw new Error("EACCES: permission denied") },
    )
    expect(injectedFail.isError).toBe(true)
    expect(text(injectedFail)).toContain("EACCES: permission denied")
  })

  it("#given mixed { id, text } or empty/unknown system_prompt objects #when creating or updating #then the tool refuses cleanly", async () => {
    const home = join(root, "mixed-home")
    const promptsDir = join(home, ".rubato", "prompts")
    await mkdir(promptsDir, { recursive: true })
    const personaFile = join(promptsDir, "persona.md")
    await writeFile(personaFile, "Persona body")
    await writeFile(
      join(home, ".rubato", "session-prompts.json"),
      JSON.stringify({ version: 1, prompts: [{ path: personaFile, label: "Persona" }] }),
    )
    const env = { HOME: home }

    const createMixed = await runScheduleTool(store, {
      action: "create",
      name: "Mixed Create",
      prompt: "Run",
      system_prompt: { id: `file:${personaFile}`, text: "Inline text" } as never,
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(createMixed.isError).toBe(true)
    expect(text(createMixed)).toContain("Choose either a registered prompt id or inline system prompt text, not both.")
    expect((await store.list()).tasks).toEqual([])

    const valid = await runScheduleTool(store, {
      action: "create",
      name: "Existing",
      prompt: "Run",
      system_prompt: { id: `file:${personaFile}` },
      schedule: { kind: "daily", time: "09:00" },
    }, session, undefined, undefined, env)
    expect(valid.isError).toBeUndefined()
    const taskId = (await store.list()).tasks[0]!.id

    for (const bad of [
      { id: `file:${personaFile}`, text: "Inline text" },
      { id: `file:${personaFile}`, text: "" },
      { id: "", text: "Inline text" },
    ]) {
      const res = await runScheduleTool(store, {
        action: "update",
        task: taskId,
        system_prompt: bad as never,
      }, session, undefined, undefined, env)
      expect(res.isError).toBe(true)
      expect(text(res)).toContain("Choose either a registered prompt id or inline system prompt text, not both.")
    }

    for (const bad of [{}, { label: "Only label" }, { id: null, text: null }]) {
      const res = await runScheduleTool(store, {
        action: "update",
        task: taskId,
        system_prompt: bad as never,
      }, session, undefined, undefined, env)
      expect(res.isError).toBe(true)
      expect(text(res)).toContain("System prompt must specify either a registered prompt id or inline text.")
    }
    // Original task selection remains intact after refused updates.
    expect((await store.get(taskId)).systemPrompt).toEqual({ id: `file:${personaFile}` })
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

it("routes explicit machine operations through the trusted bridge and never creates a local fallback", async () => {
  const seen: unknown[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    seen.push([new URL(req.url).pathname, req.headers.get("authorization"), await req.json()])
    return Response.json({error: "Unknown or ambiguous environment"}, {status: 400})
  } })
  try {
    const file = join(root, "bridge.json")
    await writeFile(file, JSON.stringify({url:`http://127.0.0.1:${server.port}`, token:"test"}))
    const result = await runScheduleTool(store, { action:"create", environment:"remote", name:"Digest", prompt:"Check", cwd:session,
      schedule:{kind:"daily",time:"12:00"} }, session, undefined, undefined, { RUBATO_T3_BRIDGE_PATH:file })
    expect(result.isError).toBe(true)
    expect(seen).toMatchObject([["/rubato/peer/schedule", "Bearer test", {operation:"create",environment:"remote",task:{name:"Digest",cwd:session}}]])
    expect((await store.list()).tasks).toHaveLength(0)
  } finally { server.stop(true) }
})
