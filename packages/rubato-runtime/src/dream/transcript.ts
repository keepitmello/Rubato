import { conversationBranch, entryTime, humanText, journalHeader } from "../../../../harness/companion/dream/journal.mjs"

// A dream reads what happened in a project since the last dream. It reads each user turn as two
// parts: what the user said, and the assistant's last reply of that turn. The user's words carry the
// decisions and the raw symptoms; the closing reply is where the assistant explained to a person what
// it found and why. What happens in between (tool calls, intermediate narration, results) is progress,
// and progress is what turned the first dreams into status boards. Measured on one day of sessions:
// 213k characters with tool lines kept, ~72k this way.

export interface SessionHeader {
  readonly id: string
  readonly cwd: string
  readonly startedAt: string
}

export interface CondensedSession {
  readonly header: SessionHeader
  readonly name?: string
  readonly lastAt?: string
  readonly markdown: string
  /** Messages newer than `since`. Zero means the session has nothing new to read. */
  readonly messages: number
  /** The user's turns that were read, with when each was said: where a quoted fact about the user gets its time. */
  readonly userTurns: readonly UserTurn[]
}

export interface UserTurn {
  readonly at: string
  readonly text: string
  readonly automated?: true
}

type Json = Record<string, unknown>

export const readSessionHeader = journalHeader

export interface ConversationRow {
  readonly at: number
  /** A settled app run is consumed atomically, even when it began before the last dream. */
  readonly through: number
  readonly role: "assistant" | "user"
  readonly text: string
}

export interface TranscriptSource {
  readonly path: string
  readonly header: SessionHeader
  readonly name?: string
  readonly rows: readonly ConversationRow[]
}

export function journalSource(path: string, sinceMs: number): TranscriptSource | undefined {
  const header = journalHeader(path)
  if (!header) return
  let name: string | undefined
  const rows = conversationBranch<ConversationRow>(path, (entry) => {
    if (entry.type === "session_info" && typeof entry.name === "string") name = entry.name
    const at = entryTime(entry)
    if (!Number.isFinite(at) || at <= sinceMs) return
    if (header.companion && entry.type === "custom_message" && entry.customType === "rubato-session-message" && isRecord(entry.details)) {
      const { kind, from, text } = entry.details
      if (kind === "channel" && isRecord(from) && from.isUser === true && typeof text === "string" && text.trim()) {
        return { at, through: at, role: "user", text: text.trim() }
      }
    }
    if (entry.type !== "message" || !isRecord(entry.message)) return
    const { role, content, stopReason } = entry.message
    if (role !== "user" && role !== "assistant") return
    if (role === "assistant" && (stopReason === "aborted" || stopReason === "error" || stopReason === "toolUse")) return
    const blocks = Array.isArray(content) ? content.filter(isRecord) : []
    const text = role === "user" ? humanText(entry) : typeof content === "string" ? content.trim()
      : joinText(blocks.slice(blocks.findLastIndex(block => block.type === "toolCall") + 1))
    return text ? { at, through: at, role, text } : undefined
  }, { companion: !!header.companion })
  return { path, header, name, rows }
}

export function condenseSession(input: string | TranscriptSource, sinceMs: number): CondensedSession | undefined {
  const source = typeof input === "string" ? journalSource(input, sinceMs) : input
  if (!source) return
  const { header, name } = source
  let latest = -Infinity
  let messages = 0
  const parts: string[] = []
  const userTurns: UserTurn[] = []
  let reply: string | undefined
  const closeTurn = () => {
    if (reply !== undefined) parts.push(`\n## assistant\n\n${reply}\n`)
    reply = undefined
  }
  for (const row of source.rows) {
    if (row.through <= sinceMs) continue
    messages++
    latest = Math.max(latest, row.through)
    if (row.role === "user") {
      closeTurn()
      const at = new Date(row.at).toISOString()
      parts.push(`\n## user · ${at}\n\n${row.text}\n`)
      userTurns.push({ at, text: row.text })
    } else reply = row.text
  }
  closeTurn()
  const title = `# ${name ?? header.id}\n\ncwd: ${header.cwd}\nsession: ${header.id}\n`
  return {
    header, name, messages, userTurns,
    ...(messages ? { lastAt: new Date(latest).toISOString() } : {}),
    markdown: [title, ...parts].join("\n"),
  }
}

function joinText(content: readonly Json[]): string {
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => (block.text as string).trim())
    .filter((text) => text !== "")
    .join("\n\n")
}

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
