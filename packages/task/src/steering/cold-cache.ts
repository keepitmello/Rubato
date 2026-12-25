import { readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"

import { AGY_TRANSCRIPT_FILE } from "../runners/agy/agy-transcript"
import { childSessionDir } from "../tools/output/transcript/session-dir"

/** Mirrors harness/pi-server/src/session-link.mjs COLD_SEND_TOKENS. */
export const COLD_SEND_TOKENS = 100_000
/** Mirrors harness/pi-runtime/features/compaction/auto-compact.mjs AGY_CACHE_EXPIRY_MS. */
export const AGY_CACHE_EXPIRY_MS = 90 * 60_000
/** ACP transcript without a recognized provider: do not assume the full provider TTL. */
export const ACP_RECENT_ACTIVITY_MS = 5 * 60_000

export type ChildCacheState = "warm" | "cold" | "unknown"

export type ChildCacheInspection = {
  readonly hasSession: boolean
  readonly sessionPath?: string
  readonly cacheState: ChildCacheState
  readonly contextTokens: number | null
}

type CachePolicy =
  | { readonly kind: "sliding"; readonly ttlSeconds: number }
  | { readonly kind: "minimum"; readonly ttlSeconds: number }
  | { readonly kind: "agy"; readonly ttlSeconds: number }
  | { readonly kind: "opaque" }

type CacheObservation = {
  readonly timestamp: number
  readonly hit: boolean
  readonly wrote: boolean
}

/**
 * Locate the latest persisted session JSONL file for a child: Pi sessions under
 * `<stateDir>/children/<taskId>/sessions/<taskId>/`, or an AGY ACP transcript at
 * `<stateDir>/children/<taskId>/acp-transcript.jsonl`.
 */
export function findLatestChildSessionPath(stateDir: string, taskId: string): string | undefined {
  const dir = childSessionDir(stateDir, taskId)
  try {
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .toSorted()
    const latest = files.at(-1)
    if (latest !== undefined) return join(dir, latest)
  } catch {
    // Fall through to AGY transcript discovery.
  }
  const agyTranscript = join(stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
  try {
    if (statSync(agyTranscript).isFile()) return agyTranscript
  } catch {
    // No AGY transcript present.
  }
  return undefined
}

/**
 * Provider cache lifetime table mirroring harness/pi-runtime/features/statusline/statusline.mjs.
 */
function isAgyCacheModel(model: { readonly provider?: string; readonly api?: string }): boolean {
  const provider = String(model.provider ?? "").toLowerCase()
  const api = String(model.api ?? "").toLowerCase()
  return (
    provider === "agy" ||
    provider === "google-antigravity" ||
    provider === "rubato-agy-cli" ||
    provider === "rubato-agy-profile" ||
    provider.startsWith("rubato-companion-acp") ||
    api === "rubato-ordinary-acp" ||
    api === "rubato-companion-acp"
  )
}

function resolveCachePolicy(model: { readonly provider?: string; readonly api?: string; readonly id?: string }): CachePolicy | undefined {
  const provider = String(model.provider ?? "").toLowerCase()
  const api = String(model.api ?? "").toLowerCase()
  const id = String(model.id ?? "").toLowerCase()
  if (api === "claude-sdk-oauth") return { kind: "sliding", ttlSeconds: 3600 }
  if (provider === "openai" && api === "openai-responses" && /(?:^|\/)gpt-5\.6(?:-|$)/.test(id)) {
    return { kind: "minimum", ttlSeconds: 1800 }
  }
  if (provider === "anthropic") return { kind: "sliding", ttlSeconds: 3600 }
  if (api === "anthropic-messages" || api === "bedrock-converse-stream") {
    return { kind: "sliding", ttlSeconds: 300 }
  }
  if (provider === "openai-codex" || api === "openai-codex-responses") {
    return { kind: "sliding", ttlSeconds: 1800 }
  }
  if (provider === "google-vertex") return { kind: "sliding", ttlSeconds: 900 }
  if (isAgyCacheModel(model)) {
    return { kind: "agy", ttlSeconds: AGY_CACHE_EXPIRY_MS / 1000 }
  }
  if (
    provider === "xai" ||
    id.includes("grok") ||
    id.includes("gemini") ||
    provider === "google"
  ) {
    return { kind: "opaque" }
  }
  return undefined
}

function nonNegativeNumber(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function contextTokensOf(usage: Record<string, unknown>): number {
  const total = nonNegativeNumber(usage.totalTokens)
  if (total > 0) return total
  return (
    nonNegativeNumber(usage.input) +
    nonNegativeNumber(usage.output) +
    nonNegativeNumber(usage.cacheRead) +
    nonNegativeNumber(usage.cacheWrite)
  )
}

function parseFallbackModel(model?: string): { readonly provider?: string; readonly id?: string } {
  if (typeof model !== "string" || model.trim().length === 0) return {}
  const slash = model.indexOf("/")
  if (slash <= 0) return { id: model.trim() }
  return { provider: model.slice(0, slash), id: model.slice(slash + 1) }
}

function parseJsonlEntries(text: string): Record<string, unknown>[] {
  const entries: Record<string, unknown>[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === "object") {
        entries.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Ignore partial/malformed trailing lines in interrupted transcripts.
    }
  }
  return entries
}

function extractModelFromEntries(
  entries: readonly Record<string, unknown>[],
  fallbackModel?: string,
): { readonly provider?: string; readonly api?: string; readonly id?: string } {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry?.type !== "message") continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (msg?.role !== "assistant") continue
    const usage = msg.usage as Record<string, unknown> | undefined
    if (usage === undefined) continue
    const touched =
      nonNegativeNumber(usage.input) > 0 ||
      nonNegativeNumber(usage.cacheRead) > 0 ||
      nonNegativeNumber(usage.cacheWrite) > 0
    if (!touched) continue
    return {
      ...(typeof msg.provider === "string" ? { provider: msg.provider } : {}),
      ...(typeof msg.api === "string" ? { api: msg.api } : {}),
      ...(typeof msg.model === "string" ? { id: msg.model } : {}),
    }
  }
  return parseFallbackModel(fallbackModel)
}

function parseEpochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return undefined
}

/**
 * Antigravity transcripts record `cacheRead: 0` (or separate `type: "usage"` entries in ACP),
 * so the server cache clock anchors on the latest completed assistant/usage activity in the
 * active window.
 */
function latestAgyActivityTimestamp(entries: readonly Record<string, unknown>[]): number | undefined {
  let latest: number | undefined
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry?.type === "session" || entry?.type === "compaction") break
    if (entry?.type === "usage" && entry.kind !== "cache_warm") {
      if (nonNegativeNumber(entry.used) <= 0) continue
      const ts = parseEpochMs(entry.timestamp)
      if (ts !== undefined && (latest === undefined || ts > latest)) latest = ts
      continue
    }
    if (entry?.type !== "message") continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (msg?.role !== "assistant") continue
    if (msg.stopReason === "aborted" || msg.stopReason === "error") continue
    const timing = msg.timing as Record<string, unknown> | undefined
    const candidates = [parseEpochMs(timing?.sentAt), parseEpochMs(msg.timestamp), parseEpochMs(entry.timestamp)].filter(
      (v): v is number => v !== undefined,
    )
    if (candidates.length === 0) continue
    const ts = Math.max(...candidates)
    if (latest === undefined || ts > latest) latest = ts
  }
  return latest
}

function latestCacheObservation(entries: readonly Record<string, unknown>[]): CacheObservation | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry?.type === "usage" && entry.kind === "cache_warm") {
      const usage = entry.usage as Record<string, unknown> | undefined
      const cacheRead = nonNegativeNumber(usage?.cacheRead)
      const cacheWrite = nonNegativeNumber(usage?.cacheWrite)
      const timestamp = Date.parse(String(entry.timestamp ?? ""))
      if (!Number.isFinite(timestamp)) continue
      if (String(entry.note ?? "").includes("stopped after prefill")) {
        return { timestamp, hit: true, wrote: false }
      }
      if (cacheRead > 0 || cacheWrite > 0) {
        return { timestamp, hit: cacheRead > 0, wrote: cacheWrite > 0 }
      }
      continue
    }
    if (entry?.type !== "message") continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (msg?.role !== "assistant") continue
    const usage = msg.usage as Record<string, unknown> | undefined
    if (usage === undefined) continue
    const input = nonNegativeNumber(usage.input)
    const cacheRead = nonNegativeNumber(usage.cacheRead)
    const cacheWrite = nonNegativeNumber(usage.cacheWrite)
    if (input === 0 && cacheRead === 0 && cacheWrite === 0) continue
    const timing = msg.timing as Record<string, unknown> | undefined
    const rawTs = timing?.sentAt ?? msg.timestamp ?? entry.timestamp
    const timestamp = typeof rawTs === "number" ? rawTs : Date.parse(String(rawTs ?? ""))
    if (!Number.isFinite(timestamp) || timestamp < 0) continue
    return { timestamp, hit: cacheRead > 0, wrote: cacheWrite > 0 }
  }
  return undefined
}

function latestContextTokens(entries: readonly Record<string, unknown>[]): number | null {
  let validIndex = -1
  let tokens: number | null = null
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry?.type === "session" || entry?.type === "compaction") break
    if (entry?.type === "usage" && entry.kind !== "cache_warm") {
      const used = nonNegativeNumber(entry.used)
      if (used > 0) {
        validIndex = i
        tokens = Math.trunc(used)
        break
      }
      continue
    }
    if (entry?.type !== "message") continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (msg?.role !== "assistant") continue
    if (msg.stopReason === "aborted" || msg.stopReason === "error") continue
    const usage = msg.usage as Record<string, unknown> | undefined
    if (usage === undefined) continue
    const count = contextTokensOf(usage)
    if (count > 0) {
      validIndex = i
      tokens = count
      break
    }
  }
  if (validIndex < 0 || tokens === null) return null
  for (let i = validIndex + 1; i < entries.length; i += 1) {
    if (entries[i]?.type === "compaction") return null
  }
  return tokens
}

/**
 * Inspect a persisted child session JSONL to judge whether its prompt cache is warm, cold, or unknown
 * and how many tokens a resumed request would re-read.
 */
export function inspectSessionColdCache(
  sessionPath: string | undefined,
  nowMs: number,
  fallbackModel?: string,
): ChildCacheInspection {
  if (sessionPath === undefined) {
    return { hasSession: false, cacheState: "unknown", contextTokens: null }
  }
  let text: string
  try {
    text = readFileSync(sessionPath, "utf8")
  } catch {
    return { hasSession: false, cacheState: "unknown", contextTokens: null }
  }
  const entries = parseJsonlEntries(text)
  const contextTokens = latestContextTokens(entries)
  const model = extractModelFromEntries(entries, fallbackModel)
  const policy = resolveCachePolicy(model)
  if ((policy === undefined || policy.kind === "opaque") && basename(sessionPath) === AGY_TRANSCRIPT_FILE) {
    const activityAt = latestAgyActivityTimestamp(entries)
    const recent = activityAt !== undefined && activityAt <= nowMs && nowMs - activityAt < ACP_RECENT_ACTIVITY_MS
    return { hasSession: true, sessionPath, cacheState: recent ? "warm" : "unknown", contextTokens }
  }
  if (policy === undefined || policy.kind === "opaque") {
    return { hasSession: true, sessionPath, cacheState: "unknown", contextTokens }
  }
  if (policy.kind === "agy") {
    const activityAt = latestAgyActivityTimestamp(entries)
    if (activityAt === undefined || activityAt > nowMs) {
      return { hasSession: true, sessionPath, cacheState: "unknown", contextTokens }
    }
    const cacheState: ChildCacheState = activityAt + policy.ttlSeconds * 1000 > nowMs ? "warm" : "cold"
    return { hasSession: true, sessionPath, cacheState, contextTokens }
  }
  const observation = latestCacheObservation(entries)
  if (observation === undefined) {
    return { hasSession: true, sessionPath, cacheState: "unknown", contextTokens }
  }
  if (!observation.hit && !observation.wrote) {
    return { hasSession: true, sessionPath, cacheState: "cold", contextTokens }
  }
  const expiresAt = observation.timestamp + policy.ttlSeconds * 1000
  const cacheState: ChildCacheState =
    expiresAt > nowMs ? "warm" : policy.kind === "minimum" ? "unknown" : "cold"
  return { hasSession: true, sessionPath, cacheState, contextTokens }
}

export function shouldWarnColdRevive(inspection: ChildCacheInspection | undefined): inspection is ChildCacheInspection & {
  readonly cacheState: "cold" | "unknown"
  readonly contextTokens: number
} {
  return (
    inspection !== undefined &&
    inspection.cacheState !== "warm" &&
    inspection.contextTokens !== null &&
    Number.isFinite(inspection.contextTokens) &&
    inspection.contextTokens > COLD_SEND_TOKENS
  )
}

export function coldContextWarningReason(
  taskId: string,
  cacheState: "cold" | "unknown",
  contextTokens: number,
): string {
  return (
    `Agent ${taskId}'s prompt cache is ${cacheState} and holds about ${contextTokens} tokens ` +
    `(the limit is ${COLD_SEND_TOKENS}), so resuming it would read the whole context again at full price. ` +
    "Nothing was sent. Start a fresh Agent if that context is not needed, or call AgentSend again with allowCold: true."
  )
}
