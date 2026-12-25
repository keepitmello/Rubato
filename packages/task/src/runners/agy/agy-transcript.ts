import { randomBytes } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync } from "node:fs"
import path from "node:path"

/**
 * An AGY child's conversation, in Pi's session-file format, beside its state dir. Pi children keep
 * that file themselves under `sessions/<id>/`; an `agy acp` child has no file Rubato can read, so the
 * Agents panel, the phone's agent screen and the Working list had only its brief. The runner writes
 * what ACP streams here instead.
 *
 * Kept beside the child state dir rather than under `sessions/<id>/` so Pi session readers never
 * confuse it with a Pi JSONL while reconcile, `AgentSend` revival, and UI readers
 * (`harness/pi-server/src/session-inspect.mjs` `agentTranscriptFiles`) locate it directly and
 * resume the original ACP conversation via `session/resume` or `session/load`.
 */
export const AGY_TRANSCRIPT_FILE = "acp-transcript.jsonl"

export type SavedAgyTranscriptSession = {
  readonly sessionId: string
  readonly lastEntryId: string | null
}

/**
 * Read the latest ACP session header and the last message entry id from an `acp-transcript.jsonl`
 * file so `createAgyManagedRunner.resume()` can reattach to the original ACP conversation without
 * appending a second session header or breaking the parentId chain.
 */
export function readAgyTranscriptSession(file: string): SavedAgyTranscriptSession | undefined {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  let sessionId: string | undefined
  let lastEntryId: string | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    if (record.type === "session" && typeof record.id === "string" && record.id.trim().length > 0) {
      sessionId = record.id.trim()
      lastEntryId = null
    } else if (sessionId !== undefined && record.type === "message" && typeof record.id === "string" && record.id.trim().length > 0) {
      lastEntryId = record.id.trim()
    }
  }
  return sessionId === undefined ? undefined : { sessionId, lastEntryId }
}

/** ACP reports the current context in usage_update, not in assistant messages.
 * Restarts reuse the file; neither a restart nor a compaction inherits the old count. */
export function readAgyContextTokens(childDir: string): number | null {
  let lines: string[]
  try {
    lines = readFileSync(path.join(childDir, AGY_TRANSCRIPT_FILE), "utf8").split("\n")
  } catch {
    return null
  }
  for (const line of lines.reverse()) {
    if (!line) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry?.type === "session" || entry?.type === "compaction") return null
    if (entry?.type === "usage" && Number.isFinite(entry.used) && entry.used > 0) return Math.trunc(entry.used)
  }
  return null
}

const TOOL_OUTPUT_LIMIT = 16_000

type Part =
  | { type: "thinking"; thinking: string }
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown }

export interface AgyTranscript {
  user(text: string): void
  thought(delta: string): void
  text(delta: string): void
  usage(used: number, size?: number): void
  resetContext(reason?: string): void
  toolCall(id: string, name: string, args: unknown): void
  toolResult(id: string, output: unknown, isError: boolean): void
  /** The turn ended; whatever the model said since its last tool call lands as one message. */
  endTurn(stopReason: "stop" | "length" | "error" | "aborted", errorMessage?: string): void
}

/** `Run mcp_rubato-tools_bash curl …` is Rubato's `bash`; AGY's own tools keep their title or kind. */
export function agyToolName(title: unknown, kind: unknown): string {
  const label = typeof title === "string" ? title.trim() : ""
  const mcp = /^(?:Run(?:ning)?\s+)?(?:mcp_rubato-tools_|rubato-tools\.)([A-Za-z0-9_.-]+)/i.exec(label)
  if (mcp?.[1]) return mcp[1]
  if (label) return label
  return typeof kind === "string" && kind.trim() ? kind.trim() : "tool"
}

function bounded(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (${text.length - limit} more characters)`
}

/** ACP tool output: a string, `{ text }`, or tool-call content blocks (`{ type: "content", content: { text } }`, diffs). */
export function acpOutputText(value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.map(acpOutputText).filter(Boolean).join("\n")
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    if (typeof record.text === "string") return record.text
    if (record.content !== undefined) return acpOutputText(record.content)
    if (record.type === "diff" && typeof record.path === "string") return `Edited ${record.path}`
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return ""
    }
  }
  return String(value)
}

const entryId = () => randomBytes(4).toString("hex")

/**
 * Append ACP conversation entries in Pi JSONL format. Fresh starts write a new `session` header;
 * resumed sessions pass `resumedParentId` to continue appending to the existing session without
 * resetting context usage or breaking the entry chain. Write failures never reach the transport.
 */
export function createAgyTranscript(
  file: string,
  session: { readonly sessionId: string; readonly cwd: string; readonly resumedParentId?: string | null },
  now: () => number = Date.now,
): AgyTranscript {
  let parentId: string | null = session.resumedParentId ?? null
  let parts: Part[] = []
  const names = new Map<string, string>()
  let broken = false

  const append = (record: Record<string, unknown>) => {
    if (broken) return
    try {
      appendFileSync(file, `${JSON.stringify(record)}\n`)
    } catch {
      broken = true
    }
  }
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    if (session.resumedParentId === undefined) {
      append({ type: "session", version: 3, id: session.sessionId, timestamp: new Date(now()).toISOString(), cwd: session.cwd })
    }
  } catch {
    broken = true
  }

  const message = (body: Record<string, unknown>) => {
    const at = now()
    const id = entryId()
    append({ type: "message", id, parentId, timestamp: new Date(at).toISOString(), message: { ...body, timestamp: at } })
    parentId = id
  }
  const flush = (stopReason: string, errorMessage?: string) => {
    if (parts.length === 0 && errorMessage === undefined) return
    message({
      role: "assistant",
      content: parts,
      stopReason,
      ...(errorMessage === undefined ? {} : { errorMessage }),
    })
    parts = []
  }
  const grow = (type: "thinking" | "text", delta: string) => {
    if (!delta) return
    const last = parts.at(-1)
    if (type === "thinking" && last?.type === "thinking") last.thinking += delta
    else if (type === "text" && last?.type === "text") last.text += delta
    else parts.push(type === "thinking" ? { type, thinking: delta } : { type, text: delta })
  }

  return {
    user(text) {
      flush("stop")
      if (text.trim()) message({ role: "user", content: [{ type: "text", text }] })
    },
    thought(delta) {
      grow("thinking", delta)
    },
    text(delta) {
      grow("text", delta)
    },
    usage(used, size) {
      if (!Number.isFinite(used) || used <= 0) return
      append({
        type: "usage", used,
        ...(size !== undefined && Number.isFinite(size) && size > 0 ? { size } : {}),
        timestamp: new Date(now()).toISOString(),
      })
    },
    resetContext(reason) {
      append({ type: "compaction", summary: reason ?? "", timestamp: new Date(now()).toISOString() })
    },
    toolCall(id, name, args) {
      names.set(id, name)
      parts.push({ type: "toolCall", id, name, arguments: args ?? {} })
      flush("toolUse")
    },
    toolResult(id, output, isError) {
      message({
        role: "toolResult",
        toolCallId: id,
        toolName: names.get(id) ?? "tool",
        content: [{ type: "text", text: bounded(acpOutputText(output), TOOL_OUTPUT_LIMIT) }],
        isError,
      })
    },
    endTurn(stopReason, errorMessage) {
      flush(stopReason, errorMessage)
    },
  }
}
