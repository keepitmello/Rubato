import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"

import {
  COMPANION_TARGET,
  ScheduleError,
  createScheduleStore,
  describeSchedule,
  evaluateCondition,
  findTask,
  previewSchedule,
  validateCondition,
  validateSystemPrompt,
  type Run,
  type ScheduleStore,
  type TaskSystemPrompt,
  type TaskView,
} from "@rubato/schedule-core"
import { Type, type Static } from "typebox"

import type { ComponentContext, RubatoComponent, SenpiExtensionAPI } from "../../extension/types"

// Any Rubato session (CLI or app) can register, list, edit, delete and start scheduled tasks
// from what the user says (user, thread 01a0eab7 item 2f0064f5). The tool writes the same store
// the settings page and `rubato schedule` use; the resident scheduler runs the tasks.

export const SCHEDULE_TOOL_NAME = "schedule"

export interface RegisteredPromptEntry {
  readonly id: string
  readonly label: string
  readonly source: string
  readonly missing?: true
}

const PROMPT_FILE_EXT = /\.(md|markdown|txt)$/i
/** Internal Rubato-generated agy agent files excluded from user prompt discovery (mirrors session-prompts.mjs). */
const INTERNAL_AGY_AGENT = /^(?:rubato-lead(?:-[0-9a-f]+)?|rubato-teammate|rubato-agent|rubato-companion-[0-9a-f]+|rubato-prompt-[0-9a-f]+)\.md$/i
const LABEL_LIMIT = 200

function promptStem(filePath: string): string {
  return basename(filePath).replace(PROMPT_FILE_EXT, "")
}

function cleanLabel(label: unknown): string | undefined {
  return typeof label === "string" && label.trim() ? label.trim().slice(0, LABEL_LIMIT) : undefined
}

/** `{ name, body }`: a Markdown agent file's YAML `name` and the text after its frontmatter. */
function parseFrontmatter(raw: string): { readonly name: string | undefined; readonly body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) return { name: undefined, body: raw }
  const nameLine = /^\s*name:\s*(.+?)\s*$/m.exec(match[1]!)
  const rawName = nameLine?.[1]?.trim()
  const name = rawName ? rawName.replace(/^(['"])(.*)\1$/, "$2").trim() : undefined
  return { name: name || undefined, body: raw.slice(match[0].length) }
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

async function defaultPromptLabel(filePath: string): Promise<string> {
  if (/\.(md|markdown)$/i.test(filePath)) {
    try {
      const { name } = parseFrontmatter(await readFile(filePath, "utf8"))
      if (name) return name.slice(0, LABEL_LIMIT)
    } catch {
      /* the file name stands */
    }
  }
  return promptStem(filePath)
}

async function userAgyAgentFiles(dir: string): Promise<string[]> {
  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error
  }
  const files: string[] = []
  for (const name of names) {
    if (name.startsWith(".") || !/\.md$/i.test(name) || INTERNAL_AGY_AGENT.test(name)) continue
    const filePath = join(dir, name)
    if (await isFile(filePath)) files.push(filePath)
  }
  return files
}

async function discoverSeedPromptFiles(home: string): Promise<string[]> {
  const folder = join(home, ".rubato", "prompts")
  const extras = [join(home, "Documents", "SOUL.md")]
  const agyAgentsDir = join(home, ".gemini", "config", "agents")
  let names: string[] = []
  try {
    names = await readdir(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error
  }
  const files: string[] = []
  for (const name of names.filter((item) => !item.startsWith(".") && PROMPT_FILE_EXT.test(item)).sort()) {
    const filePath = join(folder, name)
    if (await isFile(filePath)) files.push(filePath)
  }
  for (const extra of extras) {
    if (!files.includes(extra) && (await isFile(extra))) files.push(extra)
  }
  for (const filePath of await userAgyAgentFiles(agyAgentsDir)) {
    if (!files.includes(filePath)) files.push(filePath)
  }
  return files
}

/**
 * Reads the registered session prompt index (`~/.rubato/session-prompts.json`) written by
 * Settings › Prompts. When the registry file does not exist yet, discovers seed candidates
 * read-only (matching session-prompts.mjs) without writing the registry file.
 */
export async function readRegisteredPrompts(env: NodeJS.ProcessEnv = process.env): Promise<RegisteredPromptEntry[]> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const registryFile = join(home, ".rubato", "session-prompts.json")
  let raw: string
  try {
    raw = await readFile(registryFile, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      const entries: RegisteredPromptEntry[] = []
      for (const filePath of await discoverSeedPromptFiles(home)) {
        entries.push({ id: `file:${filePath}`, label: await defaultPromptLabel(filePath), source: filePath })
      }
      return entries
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${registryFile} is not valid JSON.`)
  }
  const items = Array.isArray((parsed as { prompts?: unknown })?.prompts)
    ? ((parsed as { prompts: unknown[] }).prompts)
    : []
  const entries: RegisteredPromptEntry[] = []
  for (const item of items) {
    const filePath = typeof (item as { path?: unknown })?.path === "string" ? (item as { path: string }).path : null
    if (!filePath || !isAbsolute(filePath)) continue
    const label = cleanLabel((item as { label?: unknown })?.label) ?? promptStem(filePath)
    const exists = await isFile(filePath)
    entries.push(exists
      ? { id: `file:${filePath}`, label, source: filePath }
      : { id: `file:${filePath}`, label, source: filePath, missing: true })
  }
  return entries
}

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

const SystemPromptShape = Type.Union([
  Type.Null(),
  Type.String({
    description:
      "Session tasks only: inline system prompt text that replaces Rubato's default system prompt for each run, or empty string \"\" to reset to Rubato's default. Pass { id } to select a registered prompt from Settings › Prompts.",
  }),
  Type.Object({
    id: Type.String({
      description: "Registered prompt id (e.g. file:/abs/path) or registered prompt name/label from Settings › Prompts",
    }),
  }),
  Type.Object({
    text: Type.String({ description: "Inline system prompt text that replaces Rubato's default system prompt for each run" }),
    label: Type.Optional(Type.Union([
      Type.String({ description: "Optional short display label for this inline system prompt (max 200 chars)" }),
      Type.Null(),
    ])),
  }),
])

export const ScheduleToolParams = Type.Object({
  action: Type.Union([
    Type.Literal("environments"),
    Type.Literal("move_preview"),
    Type.Literal("move"),
    Type.Literal("list"),
    Type.Literal("get"),
    Type.Literal("list_prompts"),
    Type.Literal("create"),
    Type.Literal("update"),
    Type.Literal("delete"),
    Type.Literal("run_now"),
    Type.Literal("history"),
    Type.Literal("preview"),
    Type.Literal("test_condition"),
  ]),
  environment: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Array(Type.String({ minLength: 1 }), { minItems: 1 })], {
    description: "Linked machine id or unique name from environments. list accepts an array or *. Omit for local operations.",
  })),
  to_environment: Type.Optional(Type.String({ description: "Destination for move_preview and move. Supply the destination cwd and machine-local schedule." })),
  updated_at: Type.Optional(Type.String({ description: "Source updatedAt returned by move_preview. Repeat the same fields for move." })),
  task: Type.Optional(Type.String({ description: "Existing task's name or id (get, update, delete, run_now, history, test_condition)" })),
  name: Type.Optional(Type.String()),
  prompt: Type.Optional(Type.String({ description: "First user message of each run's session; for a task with send_to, the message it sends" })),
  send_to: Type.Optional(Type.String({ description: "Send prompt as a message instead of starting a session: \"this\" (this conversation), \"companion\" (from a companion's conversation, that companion itself; from any other, the default companion), \"companion:<id>\" for one companion by its id, or a conversation id; empty string switches back to starting a session" })),
  cwd: Type.Optional(Type.String({ description: "Project folder; defaults to this session's folder" })),
  model: Type.Optional(Type.String({ description: "provider/model, or the Scheduled Tasks picker's rubato-agy-cli/instance/model or rubato-agy-profile/instance/model for official Antigravity. Omit for the user's default model (empty string clears it)." })),
  thinking: Type.Optional(Type.String({ description: "off minimal low medium high xhigh max; empty string clears it" })),
  system_prompt: Type.Optional(SystemPromptShape),
  enabled: Type.Optional(Type.Boolean()),
  schedule: Type.Optional(ScheduleShape),
  condition: Type.Optional(Type.Union([ConditionShape, Type.Null()], {
    description: "Optional local pre-run condition gate (create, update, test_condition); pass null on update to remove it",
  })),
})
export type ScheduleToolInput = Static<typeof ScheduleToolParams>

export const SCHEDULE_TOOL_DESCRIPTION = [
  "Manages Rubato scheduled tasks: at a chosen local time, the selected machine starts an ordinary session in a folder with a prompt and runs it unattended. Each run appears as its own thread in the app.",
  "A task with send_to starts no session: at its time it sends its prompt text into a conversation that already exists (\"this\" conversation, \"companion\" for the companion, \"companion:<id>\" for one companion by id, or a conversation id), as Rubato's clock, and that conversation answers in its own turn. Called from a companion's conversation, \"companion\" means that same companion. Use it for reminders and wake-ups of a conversation (\"remind me here every evening\", \"wake the companion at 8 for its report\"); no thread, folder or model of its own. The text is at most 7,000 characters.",
  "",
  "Schedules are one of five kinds: daily {time}, weekdays {time} (Mon–Fri), weekly {days, time}, interval ({everyMinutes: 5|10|15|30} or {everyHours: 1|2|3|4|6|12}, mutually exclusive, with optional window: {start, end}) and once {date, time}. Times are 24-hour HH:MM on the executing machine.",
  "Only these five kinds exist. For any other cadence (monthly, day-of-month, every N days, custom minutes, cron), offer the nearest supported preset and ask before registering. When a call is refused, the tool names the closest supported schedule.",
  "Omit environment for the local scheduler. For another machine call environments, then use its exact environment id and a folder on that machine. list accepts an array of ids. For a move, call move_preview with the destination cwd and time, confirm the result, then move with the same arguments and updated_at.",
  "Missed times (the device asleep or off) are skipped; the settings page and `run_now` can start a skipped task.",
  "",
  "Optional pre-run `condition` gate (works on both session and send_to tasks): runs a local shell command before creating any session or sending any message (exit 0 = met, non-zero = unmet/quiet skip at zero tokens). Default `mode: \"on_change\"` hashes trimmed stdout and skips unchanged matches (`\"every_match\"` triggers on every exit 0). When `passOutput` is true (default), non-empty stdout is appended as `[Condition output]` to the prompt/message. Always include a short human-readable `summary` for Settings. Use `condition` freely for lightweight zero-token checks—files, public web/APIs (`curl`), CLI tools (`gh`), lightweight browser CLI (`ego-browser`), or local macOS apps (`osascript`/`cua-driver`, up to 60s timeout). Heavy multi-step AI browsing or GUI workflows should run as normal scheduled prompts without a condition gate. Use `action: \"test_condition\"` (with `task` or inline `condition`) to verify a condition immediately at registration time.",
  "",
  "Optional `system_prompt` (session tasks only; rejected on send_to tasks): replaces Rubato's default system prompt for each run's session. Pass a registered prompt from Settings › Prompts as `{ id }` (by `file:/abs/path` or unambiguous registered label), inline text as `{ text, label? }` or a plain string (plain strings are always treated as inline text), or `null`/`\"\"` to reset to Rubato's default. Use `action: \"list_prompts\"` to discover registered prompts and `action: \"get\"` with `task` to read a task's full untruncated prompt, system prompt, and condition.",
  "",
  "create needs name, prompt and schedule; local cwd defaults to this session's folder and model to the user's default (set model only when the user names one); a send_to task takes no cwd, model, thinking or system_prompt. update changes only the fields given (pass condition: null or system_prompt: null to clear them). delete removes the task and its history and keeps its past sessions.",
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

type PromptLoadResult =
  | { readonly ok: true; readonly prompts: readonly RegisteredPromptEntry[]; readonly map: ReadonlyMap<string, RegisteredPromptEntry> }
  | { readonly ok: false; readonly error: string }

function describeSystemPromptCompact(
  systemPrompt: TaskSystemPrompt | null | undefined,
  promptsById: ReadonlyMap<string, RegisteredPromptEntry>,
  registryError?: string | null,
): string | null {
  if (!systemPrompt) return null
  if ("id" in systemPrompt) {
    const entry = promptsById.get(systemPrompt.id)
    if (entry) return `${entry.label} (${systemPrompt.id}${entry.missing ? ", missing on disk" : ""})`
    const raw = systemPrompt.id.startsWith("file:") ? systemPrompt.id.slice("file:".length) : systemPrompt.id
    if (registryError) return `${promptStem(raw) || systemPrompt.id} (${systemPrompt.id}, prompt registry unreadable)`
    return `${promptStem(raw) || systemPrompt.id} (${systemPrompt.id}, not registered)`
  }
  return `${systemPrompt.label ?? "custom inline"} (${systemPrompt.text.length} chars; use action "get" to read full text)`
}

function describeTask(
  task: TaskView,
  promptsById: ReadonlyMap<string, RegisteredPromptEntry> = new Map(),
  registryError?: string | null,
): string {
  const clipped = task.prompt.length > 200 ? `${task.prompt.slice(0, 200)}…` : task.prompt
  const conditionLines: string[] = []
  if (task.condition) {
    const label = task.condition.summary ?? "(custom command)"
    const checked = task.conditionState?.lastCheckedAt
      ? `; last check: ${task.conditionState.lastError ? `error (${task.conditionState.lastError})` : task.conditionState.lastMatched ? "matched" : `unmet${task.conditionState.unmetCount > 1 ? ` ×${task.conditionState.unmetCount}` : ""}`}`
      : ""
    conditionLines.push(`  condition: ${label} [${task.condition.mode}, ${task.condition.timeoutSec}s${checked}]`)
  }
  const systemPromptSummary = !task.sendTo ? describeSystemPromptCompact(task.systemPrompt, promptsById, registryError) : null
  return [
    `${task.name} [id ${task.id}] — ${task.enabled ? "on" : "off"}`,
    `  schedule: ${task.summary}; next run: ${task.enabled ? (task.nextRunLabel ?? "none") : "off"}${task.nextRunAt ? ` (${task.nextRunAt})` : ""}`,
    ...conditionLines,
    ...(task.sendTo
      ? [`  sends to: ${describeTarget(task.sendTo)} (no new session)`, `  message: ${clipped}`]
      : [
          `  folder: ${task.cwd}`,
          `  model: ${task.model ?? "user's default model"}${task.thinking ? `, thinking ${task.thinking}` : ""}`,
          ...(systemPromptSummary ? [`  system prompt: ${systemPromptSummary}`] : []),
          `  prompt: ${clipped}`,
        ]),
    `  last run: ${task.running ? "running now" : describeRun(task.lastRun)}`,
  ].join("\n")
}

function describeTaskFull(
  task: TaskView,
  promptsById: ReadonlyMap<string, RegisteredPromptEntry>,
  registryError?: string | null,
): string {
  const lines = [
    `${task.name} [id ${task.id}] — ${task.enabled ? "on" : "off"}`,
    `schedule: ${task.summary}; next run: ${task.enabled ? (task.nextRunLabel ?? "none") : "off"}${task.nextRunAt ? ` (${task.nextRunAt})` : ""}`,
  ]
  if (task.condition) {
    lines.push(
      `condition: ${task.condition.summary ?? "(no summary)"} [${task.condition.mode}, ${task.condition.timeoutSec}s, passOutput=${task.condition.passOutput}]`,
      `condition command:\n${task.condition.command}`,
    )
  }
  if (task.sendTo) {
    lines.push(
      `sends to: ${describeTarget(task.sendTo)} (no new session)`,
      `message:\n${task.prompt}`,
    )
  } else {
    lines.push(
      `folder: ${task.cwd}`,
      `model: ${task.model ?? "user's default model"}${task.thinking ? `, thinking ${task.thinking}` : ""}`,
    )
    if (!task.systemPrompt) {
      lines.push("system prompt: Rubato default")
    } else if ("id" in task.systemPrompt) {
      const entry = promptsById.get(task.systemPrompt.id)
      if (entry) {
        lines.push(`system prompt: registered "${entry.label}" (${entry.id}, source: ${entry.source}${entry.missing ? ", MISSING ON DISK" : ""})`)
      } else if (registryError) {
        lines.push(`system prompt: registered (${task.systemPrompt.id}, prompt registry unreadable: ${registryError})`)
      } else {
        lines.push(`system prompt: registered (${task.systemPrompt.id}, NOT FOUND in Settings › Prompts)`)
      }
    } else {
      lines.push(
        `system prompt: custom inline${task.systemPrompt.label ? ` "${task.systemPrompt.label}"` : ""} (${task.systemPrompt.text.length} chars)`,
        `system prompt text:\n${task.systemPrompt.text}`,
      )
    }
    lines.push(`prompt:\n${task.prompt}`)
  }
  lines.push(`last run: ${task.running ? "running now" : describeRun(task.lastRun)}`)
  return lines.join("\n")
}

function availablePromptsHint(prompts: readonly RegisteredPromptEntry[]): string {
  const available = prompts.filter((entry) => !entry.missing)
  if (available.length === 0) return "No registered prompts are currently available in Settings › Prompts."
  return `Available registered prompts: ${available.map((entry) => `${entry.label} (${entry.id})`).join(", ")}.`
}

function matchRegisteredPrompt(query: string, prompts: readonly RegisteredPromptEntry[]): { readonly id: string } | null {
  const wanted = query.trim()
  if (!wanted) return null
  const byId = prompts.find((entry) => entry.id === wanted)
  if (byId) {
    if (byId.missing) {
      throw new ScheduleError("invalid", `Registered prompt "${byId.label}" (${byId.source}) is missing on disk.`, { field: "systemPrompt" })
    }
    return { id: byId.id }
  }
  const lower = wanted.toLowerCase()
  const exact = prompts.filter((entry) => entry.label === wanted)
  const matches = exact.length > 0 ? exact : prompts.filter((entry) => entry.label.toLowerCase() === lower)
  if (matches.length === 1) {
    const match = matches[0]!
    if (match.missing) {
      throw new ScheduleError("invalid", `Registered prompt "${match.label}" (${match.source}) is missing on disk.`, { field: "systemPrompt" })
    }
    return { id: match.id }
  }
  if (matches.length > 1) {
    throw new ScheduleError(
      "invalid",
      `"${wanted}" matches ${matches.length} registered prompts: ${matches.map((entry) => `${entry.label} (${entry.id})`).join(", ")}. Pass the exact id.`,
      { field: "systemPrompt" },
    )
  }
  return null
}

async function resolveSystemPromptParam(
  value: ScheduleToolInput["system_prompt"],
  loadPrompts: () => Promise<PromptLoadResult>,
  isMessageTask: boolean,
): Promise<TaskSystemPrompt | null | undefined> {
  if (value === undefined) return undefined
  if (value === null || value === "") return null
  if (isMessageTask) {
    // Defer to store validation so the error message and field stay canonical.
    return typeof value === "string" ? { text: value } : (value as TaskSystemPrompt)
  }
  if (typeof value === "string") {
    return validateSystemPrompt(value)
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return validateSystemPrompt(value)
  }
  const record = value as Record<string, unknown>
  const hasId = record.id !== undefined && record.id !== null
  const hasText = record.text !== undefined && record.text !== null
  if (hasId && hasText) {
    throw new ScheduleError(
      "invalid",
      "Choose either a registered prompt id or inline system prompt text, not both.",
      { field: "systemPrompt" },
    )
  }
  if (!hasId && !hasText) {
    throw new ScheduleError(
      "invalid",
      "System prompt must specify either a registered prompt id or inline text.",
      { field: "systemPrompt" },
    )
  }
  if (hasId) {
    const wanted = typeof record.id === "string" ? record.id.trim() : ""
    if (!wanted) throw new ScheduleError("invalid", "Choose a registered system prompt.", { field: "systemPrompt.id" })
    const loaded = await loadPrompts()
    if (!loaded.ok) {
      throw new ScheduleError("invalid", `Could not read registered system prompts: ${loaded.error}`, { field: "systemPrompt" })
    }
    const matched = matchRegisteredPrompt(wanted, loaded.prompts)
    if (!matched) {
      throw new ScheduleError("invalid", `Registered prompt "${wanted}" was not found. ${availablePromptsHint(loaded.prompts)}`, { field: "systemPrompt" })
    }
    return matched
  }
  return validateSystemPrompt(value)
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
  companionId?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal,
  listPrompts: (env?: NodeJS.ProcessEnv) => Promise<readonly RegisteredPromptEntry[]> = readRegisteredPrompts): Promise<ToolResult> {
  try {
    if (params.environment !== undefined || params.action === "environments" || params.action === "move" || params.action === "move_preview") {
      if (params.send_to === "this") return refuse("Select a conversation on the destination machine.")
      if (Array.isArray(params.environment) && params.action !== "list") return refuse("Choose one environment.")
      try {
        const home = env?.HOME ?? env?.USERPROFILE ?? homedir()
        const bridge = JSON.parse(await readFile(env?.RUBATO_T3_BRIDGE_PATH ?? join(home, ".rubato", "t3-local-bridge.json"), "utf8"))
        if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(bridge.url) || !bridge.token) throw new Error("Invalid desktop bridge.")
        const operation = params.action === "history" ? "runs" : params.action.replaceAll("_", "-")
        const fields = { cwd: params.cwd, name: params.name, prompt: params.prompt, schedule: params.schedule, condition: params.condition,
          model: params.model, thinking: params.thinking, enabled: params.enabled, sendTo: params.send_to,
          systemPrompt: params.system_prompt === "" ? null : params.system_prompt }
        const timeout = AbortSignal.timeout(125000)
        const response = await fetch(`${bridge.url}/rubato/peer/schedule`, { method: "POST", redirect: "error",
          headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          body: JSON.stringify({ operation, environment: params.environment, destination: params.to_environment, updatedAt: params.updated_at,
            taskId: params.task, task: fields, patch: fields, schedule: params.schedule, condition: params.condition, cwd: params.cwd }) })
        const data = await response.json() as Record<string, unknown>
        if (!response.ok || data.error) return refuse(String(data.error ?? "Schedule request failed."))
        return ok(JSON.stringify(data), data)
      } catch (error) {
        return refuse(`Cannot reach the selected scheduler through Rubato desktop: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    let cachedPrompts: PromptLoadResult | null = null
    const loadPrompts = async (): Promise<PromptLoadResult> => {
      if (cachedPrompts !== null) return cachedPrompts
      try {
        const prompts = await listPrompts(env)
        const map = new Map<string, RegisteredPromptEntry>()
        for (const entry of prompts) map.set(entry.id, entry)
        cachedPrompts = { ok: true, prompts, map }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        cachedPrompts = { ok: false, error: message }
      }
      return cachedPrompts
    }
    const promptLookup = async (needed: boolean): Promise<{ map: ReadonlyMap<string, RegisteredPromptEntry>; error: string | null }> => {
      if (!needed) return { map: new Map<string, RegisteredPromptEntry>(), error: null }
      const loaded = await loadPrompts()
      return loaded.ok ? { map: loaded.map, error: null } : { map: new Map<string, RegisteredPromptEntry>(), error: loaded.error }
    }

    const sendTo = params.send_to === undefined ? undefined : resolveSendTo(params.send_to, sessionId, companionId)
    const fields = async (isMessageTask: boolean) => {
      const systemPrompt = params.system_prompt === undefined
        ? undefined
        : await resolveSystemPromptParam(params.system_prompt, loadPrompts, isMessageTask)
      return {
        ...(sendTo === undefined ? {} : { sendTo }),
        ...(params.name === undefined ? {} : { name: params.name }),
        ...(params.prompt === undefined ? {} : { prompt: params.prompt }),
        ...(params.model === undefined ? {} : { model: params.model }),
        ...(params.thinking === undefined ? {} : { thinking: params.thinking as never }),
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
        ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
        ...(params.schedule === undefined ? {} : { schedule: params.schedule as never }),
        ...(params.condition === undefined ? {} : { condition: params.condition }),
      }
    }
    const target = async () => findTask((await store.list()).tasks, params.task)
    switch (params.action) {
      case "list": {
        const { tasks } = await store.list()
        const { map, error } = await promptLookup(
          tasks.some((task) => !task.sendTo && Boolean(task.systemPrompt && "id" in task.systemPrompt)),
        )
        return ok(
          tasks.length ? tasks.map((task) => describeTask(task, map, error)).join("\n\n") + schedulerNote(store) : `No scheduled tasks yet.${schedulerNote(store)}`,
          { tasks, ...(error ? { promptRegistryError: error } : {}) },
        )
      }
      case "get": {
        const current = await target()
        const needsPrompts = !current.sendTo && Boolean(current.systemPrompt && "id" in current.systemPrompt)
        const { map, error } = await promptLookup(needsPrompts)
        const registeredPrompt = !current.sendTo && current.systemPrompt && "id" in current.systemPrompt
          ? (error ? undefined : map.get(current.systemPrompt.id) ?? null)
          : undefined
        return ok(describeTaskFull(current, map, error), {
          task: current,
          ...(registeredPrompt !== undefined ? { registeredPrompt } : {}),
          ...(error ? { promptRegistryError: error } : {}),
        })
      }
      case "list_prompts": {
        const loaded = await loadPrompts()
        if (!loaded.ok) {
          return refuse(
            `Could not read registered system prompts: ${loaded.error} Fix or remove ~/.rubato/session-prompts.json, or pass inline system_prompt text.`,
            { error: { code: "unreadable", message: loaded.error } },
          )
        }
        const prompts = loaded.prompts
        const lines = prompts.map((entry) =>
          `- ${entry.label} [id ${entry.id}] — ${entry.source}${entry.missing ? " (missing on disk)" : ""}`)
        return ok(
          lines.length > 0
            ? `Registered system prompts (${lines.length}):\n${lines.join("\n")}`
            : "No registered system prompts found in Settings › Prompts. You can still pass inline system_prompt text.",
          { prompts },
        )
      }
      case "preview": {
        const preview = previewSchedule(params.schedule)
        return ok(`${preview.summary}; next run: ${preview.nextRunLabel ?? "none"}${preview.nextRunAt ? ` (${preview.nextRunAt})` : ""}`, { preview })
      }
      case "create": {
        const isMessageTask = Boolean(sendTo)
        const task = await store.create({ ...(await fields(isMessageTask)), ...(isMessageTask ? {} : { cwd: resolveFolder(params.cwd, sessionCwd) }) } as never)
        const { map, error } = await promptLookup(!task.sendTo && Boolean(task.systemPrompt && "id" in task.systemPrompt))
        return ok(`Registered:\n${describeTask(task, map, error)}${schedulerNote(store)}`, {
          task,
          ...(error ? { promptRegistryError: error } : {}),
        })
      }
      case "update": {
        const current = await target()
        const effectiveSendTo = sendTo !== undefined ? sendTo : current.sendTo
        const task = await store.update(current.id, { ...(await fields(effectiveSendTo !== null)), ...(params.cwd === undefined ? {} : { cwd: resolveFolder(params.cwd, sessionCwd) }) })
        const { map, error } = await promptLookup(!task.sendTo && Boolean(task.systemPrompt && "id" in task.systemPrompt))
        return ok(`Updated:\n${describeTask(task, map, error)}${schedulerNote(store)}`, {
          task,
          ...(error ? { promptRegistryError: error } : {}),
        })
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
  readonly listPrompts?: (env?: NodeJS.ProcessEnv) => Promise<readonly RegisteredPromptEntry[]>
}

export function createScheduleComponent(options: ScheduleComponentOptions = {}): RubatoComponent {
  const resolveCwd = options.resolveCwd ?? (() => process.cwd())
  const createStore = options.createStore ?? (() => createScheduleStore())
  const listPrompts = options.listPrompts ?? readRegisteredPrompts
  return {
    name: "schedule",
    register(pi: SenpiExtensionAPI, _ctx: ComponentContext): void {
      pi.registerTool({
        name: SCHEDULE_TOOL_NAME,
        label: "Scheduled tasks",
        description: SCHEDULE_TOOL_DESCRIPTION,
        promptSnippet: "schedule - environments, move_preview/move, register/list/get/list_prompts/edit/delete/run/test_condition Rubato scheduled tasks (daily, weekdays, weekly, every 5/10/15/30m or 1-12h, once; optional custom system_prompt & local pre-run condition gate; no cron)",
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
            signal instanceof AbortSignal ? signal : undefined, listPrompts),
      })
    },
  }
}
