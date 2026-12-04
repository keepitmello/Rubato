import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"

import {
  COMPANION_TARGET,
  ScheduleError,
  createScheduleStore,
  describeSchedule,
  evaluateCondition,
  findTask,
  previewSchedule,
  validateCondition,
  type Run,
  type ScheduleStore,
  type TaskView,
} from "@rubato/schedule-core"
import { Type, type Static } from "typebox"

import type { ComponentContext, RubatoComponent, SenpiExtensionAPI } from "../../extension/types"

// Any Rubato session (CLI or app) can register, list, edit, delete and start scheduled tasks
// from what the user says (user, thread 01a0eab7 item 2f0064f5). The tool writes the same store
// the settings page and `rubato schedule` use; the resident scheduler runs the tasks.

export const SCHEDULE_TOOL_NAME = "schedule"

const ScheduleShape = Type.Object({
  kind: Type.Union([
    Type.Literal("daily"),
    Type.Literal("weekdays"),
    Type.Literal("weekly"),
    Type.Literal("interval"),
    Type.Literal("once"),
  ]),
  time: Type.Optional(Type.String({ description: "24-hour HH:MM local time (daily, weekdays, weekly, once)" })),
  days: Type.Optional(Type.Array(Type.String(), { description: "weekly: mon tue wed thu fri sat sun" })),
  everyMinutes: Type.Optional(Type.Number({ description: "interval: 5, 10, 15 or 30 (mutually exclusive with everyHours)" })),
  everyHours: Type.Optional(Type.Number({ description: "interval: 1, 2, 3, 4, 6 or 12 (mutually exclusive with everyMinutes)" })),
  window: Type.Optional(Type.Object({ start: Type.String(), end: Type.String() }, { description: "interval: optional same-day active hours, HH:MM" })),
  date: Type.Optional(Type.String({ description: "once: YYYY-MM-DD" })),
})

const ConditionShape = Type.Object({
  command: Type.String({ description: "Shell command run locally before each scheduled tick; exit 0 = met, non-zero = unmet (zero tokens, no session)" }),
  summary: Type.Optional(Type.Union([
    Type.String({ description: "Short human-readable condition summary shown on the Settings card" }),
    Type.Null(),
  ])),
  mode: Type.Optional(Type.Union([Type.Literal("on_change"), Type.Literal("every_match")], {
    description: "'on_change' (default: skip if stdout SHA-256 matches last trigger) or 'every_match'",
  })),
  timeoutSec: Type.Optional(Type.Number({ description: "Command timeout in seconds (1–60, default 15)" })),
  passOutput: Type.Optional(Type.Boolean({ description: "Append trimmed stdout as [Condition output] to the prompt/message (default true)" })),
})

export const ScheduleToolParams = Type.Object({
  action: Type.Union([
    Type.Literal("list"),
    Type.Literal("create"),
    Type.Literal("update"),
    Type.Literal("delete"),
    Type.Literal("run_now"),
    Type.Literal("history"),
    Type.Literal("preview"),
    Type.Literal("test_condition"),
  ]),
  task: Type.Optional(Type.String({ description: "Existing task's name or id (update, delete, run_now, history, test_condition)" })),
  name: Type.Optional(Type.String()),
  prompt: Type.Optional(Type.String({ description: "First user message of each run's session; for a task with send_to, the message it sends" })),
  send_to: Type.Optional(Type.String({ description: "Send prompt as a message instead of starting a session: \"this\" (this conversation), \"companion\" (from a companion's conversation, that companion itself; from any other, the default companion), \"companion:<id>\" for one companion by its id, or a conversation id; empty string switches back to starting a session" })),
  cwd: Type.Optional(Type.String({ description: "Project folder; defaults to this session's folder" })),
  model: Type.Optional(Type.String({ description: "provider/model, or the Scheduled Tasks picker's rubato-agy-cli/instance/model or rubato-agy-profile/instance/model for official Antigravity. Omit for the user's default model (empty string clears it)." })),
  thinking: Type.Optional(Type.String({ description: "off minimal low medium high xhigh max; empty string clears it" })),
  enabled: Type.Optional(Type.Boolean()),
  schedule: Type.Optional(ScheduleShape),
  condition: Type.Optional(Type.Union([ConditionShape, Type.Null()], {
    description: "Optional local pre-run condition gate (create, update, test_condition); pass null on update to remove it",
  })),
})
export type ScheduleToolInput = Static<typeof ScheduleToolParams>

export const SCHEDULE_TOOL_DESCRIPTION = [
  "Manages Rubato scheduled tasks: at a chosen local time, the scheduler on this Mac starts an ordinary session in a folder with a prompt and runs it unattended. Each run appears as its own thread in the app.",
  "A task with send_to starts no session: at its time it sends its prompt text into a conversation that already exists (\"this\" conversation, \"companion\" for the companion, \"companion:<id>\" for one companion by id, or a conversation id), as Rubato's clock, and that conversation answers in its own turn. Called from a companion's conversation, \"companion\" means that same companion. Use it for reminders and wake-ups of a conversation (\"remind me here every evening\", \"wake the companion at 8 for its report\"); no thread, folder or model of its own. The text is at most 7,000 characters.",
  "",
  "Schedules are one of five kinds: daily {time}, weekdays {time} (Mon–Fri), weekly {days, time}, interval ({everyMinutes: 5|10|15|30} or {everyHours: 1|2|3|4|6|12}, mutually exclusive, with optional window: {start, end}) and once {date, time}. Times are 24-hour HH:MM in the Mac's local time.",
  "Only these five kinds exist. For any other cadence (monthly, day-of-month, every N days, custom minutes, cron), offer the nearest supported preset and ask before registering. When a call is refused, the tool names the closest supported schedule.",
  "Missed times (the Mac asleep or off) are skipped; the settings page and `run_now` can start a skipped task.",
  "",
  "Optional pre-run `condition` gate (works on both session and send_to tasks): runs a local shell command before creating any session or sending any message (exit 0 = met, non-zero = unmet/quiet skip at zero tokens). Default `mode: \"on_change\"` hashes trimmed stdout and skips unchanged matches (`\"every_match\"` triggers on every exit 0). When `passOutput` is true (default), non-empty stdout is appended as `[Condition output]` to the prompt/message. Always include a short human-readable `summary` for Settings. Use `condition` freely for lightweight zero-token checks—files, public web/APIs (`curl`), CLI tools (`gh`), lightweight browser CLI (`ego-browser`), or local macOS apps (`osascript`/`cua-driver`, up to 60s timeout). Heavy multi-step AI browsing or GUI workflows should run as normal scheduled prompts without a condition gate. Use `action: \"test_condition\"` (with `task` or inline `condition`) to verify a condition immediately at registration time.",
  "",
  "create needs name, prompt and schedule; cwd defaults to this session's folder and model to the user's default (set model only when the user names one); a send_to task takes no cwd, model or thinking. update changes only the fields given (pass condition: null to remove a condition). delete removes the task and its history and keeps its past sessions.",
].join("\n")

type ToolResult = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown>; isError?: boolean }

const SKIP_REASON: Record<string, string> = {
  sleep: "the Mac was asleep",
  "not-running": "didn't run (Mac off or scheduler not running)",
  overlap: "the previous run was still going",
  "condition-unmet": "condition not met",
  "condition-unchanged": "condition unchanged since last run",
}

function describeRun(run: Run | null): string {
  if (!run) return "never ran"
  const at = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "")
  const when = run.scheduledFor ? at(run.scheduledFor) : `manual, ${at(run.startedAt ?? run.finishedAt)}`
  if (run.status === "skipped") {
    return `skipped${run.skipCount > 1 ? ` ×${run.skipCount} (${at(run.scheduledFor)} – ${at(run.lastScheduledFor)})` : ` (${when})`}: ${SKIP_REASON[run.reason ?? ""] ?? run.reason}`
  }
  if (run.status === "failed") return `failed (${when}): ${run.reason}${run.detail ? ` — ${run.detail}` : ""}`
  return `${run.status} (${when})${run.sessionId ? `, session ${run.sessionId}` : ""}`
}

const describeTarget = (sendTo: string): string => (sendTo === COMPANION_TARGET ? "companion segno (the default)"
  : sendTo.startsWith(`${COMPANION_TARGET}:`) ? `companion ${sendTo.slice(COMPANION_TARGET.length + 1)}` : `conversation ${sendTo}`)

function describeTask(task: TaskView): string {
  const clipped = task.prompt.length > 200 ? `${task.prompt.slice(0, 200)}…` : task.prompt
  const conditionLines: string[] = []
  if (task.condition) {
    const label = task.condition.summary ?? "(custom command)"
    const checked = task.conditionState?.lastCheckedAt
      ? `; last check: ${task.conditionState.lastError ? `error (${task.conditionState.lastError})` : task.conditionState.lastMatched ? "matched" : `unmet${task.conditionState.unmetCount > 1 ? ` ×${task.conditionState.unmetCount}` : ""}`}`
      : ""
    conditionLines.push(`  condition: ${label} [${task.condition.mode}, ${task.condition.timeoutSec}s${checked}]`)
  }
  return [
    `${task.name} [id ${task.id}] — ${task.enabled ? "on" : "off"}`,
    `  schedule: ${task.summary}; next run: ${task.enabled ? (task.nextRunLabel ?? "none") : "off"}${task.nextRunAt ? ` (${task.nextRunAt})` : ""}`,
    ...conditionLines,
    ...(task.sendTo
      ? [`  sends to: ${describeTarget(task.sendTo)} (no new session)`, `  message: ${clipped}`]
      : [
          `  folder: ${task.cwd}`,
          `  model: ${task.model ?? "user's default model"}${task.thinking ? `, thinking ${task.thinking}` : ""}`,
          `  prompt: ${clipped}`,
        ]),
    `  last run: ${task.running ? "running now" : describeRun(task.lastRun)}`,
  ].join("\n")
}

const ok = (text: string, details: Record<string, unknown> = {}): ToolResult => ({ content: [{ type: "text", text }], details })
const refuse = (text: string, details: Record<string, unknown> = {}): ToolResult => ({ content: [{ type: "text", text }], details, isError: true })

function refusal(error: ScheduleError): ToolResult {
  const closest = error.closest ? ` Closest supported schedule: ${describeSchedule(error.closest)} (${JSON.stringify(error.closest)}). Ask the user before using it.` : ""
  return refuse(`${error.message}${closest}`, { error: error.toJSON() })
}

function resolveFolder(value: string | undefined, sessionCwd: string): string {
  if (value === undefined || value.trim() === "") return sessionCwd
  const trimmed = value.trim()
  if (trimmed === "~") return homedir()
  if (trimmed.startsWith("~/")) return resolve(homedir(), trimmed.slice(2))
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(sessionCwd, trimmed)
}

const schedulerNote = (store: ScheduleStore): string => (store.schedulerStatus().running
  ? ""
  : "\nNote: the scheduler is not running on this Mac, so tasks will not run until it is started (`rubato schedule install`).")

/** `this` is the calling conversation; everything else is checked by the store. */
function resolveSendTo(value: string, sessionId: string | undefined, companionId?: string): string | null {
  const trimmed = value.trim()
  if (trimmed === "") return null
  if (trimmed === COMPANION_TARGET && companionId && companionId !== "segno") return `companion:${companionId}`
  if (trimmed !== "this") return trimmed
  if (!sessionId) throw new ScheduleError("invalid", "This conversation has no id to send to; name a conversation id or \"companion\".", { field: "sendTo" })
  return sessionId
}

export async function runScheduleTool(store: ScheduleStore, params: ScheduleToolInput, sessionCwd: string, sessionId?: string,
  companionId?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<ToolResult> {
  try {
    const sendTo = params.send_to === undefined ? undefined : resolveSendTo(params.send_to, sessionId, companionId)
    const fields = () => ({
      ...(sendTo === undefined ? {} : { sendTo }),
      ...(params.name === undefined ? {} : { name: params.name }),
      ...(params.prompt === undefined ? {} : { prompt: params.prompt }),
      ...(params.model === undefined ? {} : { model: params.model }),
      ...(params.thinking === undefined ? {} : { thinking: params.thinking as never }),
      ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
      ...(params.schedule === undefined ? {} : { schedule: params.schedule as never }),
      ...(params.condition === undefined ? {} : { condition: params.condition }),
    })
    const target = async () => findTask((await store.list()).tasks, params.task)
    switch (params.action) {
      case "list": {
        const { tasks } = await store.list()
        return ok(tasks.length ? tasks.map(describeTask).join("\n\n") + schedulerNote(store) : `No scheduled tasks yet.${schedulerNote(store)}`, { tasks })
      }
      case "preview": {
        const preview = previewSchedule(params.schedule)
        return ok(`${preview.summary}; next run: ${preview.nextRunLabel ?? "none"}${preview.nextRunAt ? ` (${preview.nextRunAt})` : ""}`, { preview })
      }
      case "create": {
        const task = await store.create({ ...fields(), ...(sendTo ? {} : { cwd: resolveFolder(params.cwd, sessionCwd) }) } as never)
        return ok(`Registered:\n${describeTask(task)}${schedulerNote(store)}`, { task })
      }
      case "update": {
        const current = await target()
        const task = await store.update(current.id, { ...fields(), ...(params.cwd === undefined ? {} : { cwd: resolveFolder(params.cwd, sessionCwd) }) })
        return ok(`Updated:\n${describeTask(task)}${schedulerNote(store)}`, { task })
      }
      case "delete": {
        const current = await target()
        await store.remove(current.id)
        return ok(`Deleted "${current.name}" and its run history. Sessions it already created are kept.`, { deleted: current.id })
      }
      case "run_now": {
        const current = await target()
        const result = await store.runNow(current.id)
        return ok(current.sendTo
          ? `Sending "${current.name}" now to ${describeTarget(current.sendTo)}.`
          : `Started "${current.name}" now. It runs as a new session in ${current.cwd}.`, { taskId: current.id, ...result })
      }
      case "history": {
        const current = await target()
        const { runs } = await store.runs(current.id, { limit: 20 })
        return ok(`${current.name}:\n${runs.map((run) => `- ${describeRun(run)}`).join("\n") || "- no runs yet"}`, { taskId: current.id, runs })
      }
      case "test_condition": {
        let existingTask: TaskView | null = null
        if (params.task !== undefined && params.task.trim() !== "") {
          existingTask = await target()
        }
        let conditionToTest
        if (params.condition !== undefined && params.condition !== null) {
          conditionToTest = validateCondition(params.condition)
        } else if (existingTask) {
          if (!existingTask.condition) {
            return refuse(`Task "${existingTask.name}" has no condition configured.`)
          }
          conditionToTest = existingTask.condition
        } else {
          return refuse("Provide either `task` (an existing task with a condition) or inline `condition` to test.")
        }
        const cwd = params.cwd !== undefined
          ? resolveFolder(params.cwd, sessionCwd)
          : (existingTask?.cwd ?? sessionCwd)
        const previousFingerprint = existingTask?.conditionState?.lastTriggeredFingerprint ?? null
        const result = await evaluateCondition(conditionToTest!, { cwd, env, signal, previousFingerprint })
        const status = result.error
          ? `error: ${result.error}`
          : result.matched
            ? (result.wouldTrigger ? "matched (would trigger)" : "matched (unchanged since last trigger, would skip)")
            : `not met (exit ${result.exitCode})`
        const lines = [
          `${existingTask ? `${existingTask.name}: ` : ""}${status} (${result.durationMs}ms)`,
          `fingerprint: ${result.fingerprint.slice(0, 12)} (changed: ${result.changed})`,
          ...(result.output ? [`output:\n${result.output}${result.truncated ? "\n…(truncated)" : ""}`] : []),
          ...(!result.output && result.stderr ? [`stderr:\n${result.stderr}`] : []),
        ]
        return ok(lines.join("\n"), {
          ...(existingTask ? { taskId: existingTask.id } : {}),
          matched: result.matched,
          exitCode: result.exitCode,
          output: result.output,
          outputPreview: result.outputPreview,
          stderr: result.stderr,
          truncated: result.truncated,
          fingerprint: result.fingerprint,
          changed: result.changed,
          wouldTrigger: result.wouldTrigger,
          timedOut: result.timedOut,
          error: result.error,
          durationMs: result.durationMs,
        })
      }
      default:
        return refuse(`Unknown action "${String((params as { action?: unknown }).action)}".`)
    }
  } catch (error) {
    if (error instanceof ScheduleError) return refusal(error)
    throw error
  }
}

export interface ScheduleComponentOptions {
  readonly resolveCwd?: () => string
  /** This session's environment; RUBATO_COMPANION_ID there names the companion it belongs to. */
  readonly env?: NodeJS.ProcessEnv
  readonly createStore?: () => ScheduleStore
}

export function createScheduleComponent(options: ScheduleComponentOptions = {}): RubatoComponent {
  const resolveCwd = options.resolveCwd ?? (() => process.cwd())
  const createStore = options.createStore ?? (() => createScheduleStore())
  return {
    name: "schedule",
    register(pi: SenpiExtensionAPI, _ctx: ComponentContext): void {
      pi.registerTool({
        name: SCHEDULE_TOOL_NAME,
        label: "Scheduled tasks",
        description: SCHEDULE_TOOL_DESCRIPTION,
        promptSnippet: "schedule - register/list/edit/delete/run/test_condition Rubato scheduled tasks (daily, weekdays, weekly, every 5/10/15/30m or 1-12h, once; optional local pre-run condition gate; no cron)",
        promptGuidelines: [
          "When the user asks for work to happen at a time, repeatedly, or only when a condition holds, use the schedule tool (and test_condition to verify conditions immediately); after registering, tell the user the schedule sentence, next run, condition summary (if any), folder and model it returned.",
        ],
        parameters: ScheduleToolParams,
        // Behind tool_search to keep the direct prefix slim; base.pi.md names scheduled runs.
        exposure: "search",
        executionMode: "sequential",
        execute: async (_toolCallId: string, params: ScheduleToolInput, signal?: unknown, _onUpdate?: unknown, ctx?: { sessionManager?: { getSessionId?(): string } }) =>
          runScheduleTool(createStore(), params, pi.cwd ?? resolveCwd(), ctx?.sessionManager?.getSessionId?.(),
            (options.env ?? process.env).RUBATO_COMPANION_ID, options.env ?? process.env,
            signal instanceof AbortSignal ? signal : undefined),
      })
    },
  }
}
