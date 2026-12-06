import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  COLD_SEND_TOKENS,
  findLatestChildSessionPath,
  inspectSessionColdCache,
  shouldWarnColdRevive,
} from "./cold-cache"

const MINUTE = 60_000

function writeJsonl(entries: readonly unknown[]): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "rb-cold-cache-"))
  const file = join(dir, "session.jsonl")
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8")
  return { dir, file }
}

function assistantEntry(opts: {
  provider: string
  api?: string
  model: string
  at: number
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  stopReason?: string
}) {
  return {
    type: "message",
    timestamp: new Date(opts.at).toISOString(),
    message: {
      role: "assistant",
      provider: opts.provider,
      ...(opts.api ? { api: opts.api } : {}),
      model: opts.model,
      stopReason: opts.stopReason ?? "stop",
      timestamp: opts.at,
      usage: {
        input: opts.input ?? 1000,
        output: opts.output ?? 500,
        cacheRead: opts.cacheRead ?? 0,
        cacheWrite: opts.cacheWrite ?? 0,
      },
    },
  }
}

describe("cold-cache inspection for AgentSend revive", () => {
  test("#given an Anthropic session within 1h TTL #when inspected #then cacheState is warm and no warning triggers", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "anthropic",
        model: "claude-opus-5-5",
        at: now - 20 * MINUTE,
        cacheRead: 180_000,
      }),
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.hasSession).toBe(true)
      expect(result.cacheState).toBe("warm")
      expect(result.contextTokens).toBe(181_500)
      expect(shouldWarnColdRevive(result)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given an Anthropic session past 1h TTL with >100k tokens #when inspected #then cacheState is cold and warns", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "anthropic",
        model: "claude-opus-5-5",
        at: now - 75 * MINUTE,
        cacheRead: 160_000,
      }),
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.cacheState).toBe("cold")
      expect(result.contextTokens).toBe(161_500)
      expect(shouldWarnColdRevive(result)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given a cold session at or below COLD_SEND_TOKENS #when inspected #then no warning triggers", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "anthropic",
        model: "claude-opus-5-5",
        at: now - 90 * MINUTE,
        input: 1000,
        output: 0,
        cacheRead: COLD_SEND_TOKENS - 1000,
      }),
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.cacheState).toBe("cold")
      expect(result.contextTokens).toBe(COLD_SEND_TOKENS)
      expect(shouldWarnColdRevive(result)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given a Codex session past 30m TTL #when inspected #then cacheState is cold and warns above threshold", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "openai-codex",
        model: "gpt-6-astra",
        at: now - 40 * MINUTE,
        cacheRead: 120_000,
      }),
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.cacheState).toBe("cold")
      expect(shouldWarnColdRevive(result)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given an opaque provider (agy/gemini) with >100k tokens #when inspected #then cacheState is unknown and warns", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "agy",
        model: "main/gemini-4-neon",
        at: now - 10 * MINUTE,
        input: 150_000,
      }),
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.cacheState).toBe("unknown")
      expect(shouldWarnColdRevive(result)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given a compaction entry after the last assistant message #when inspected #then contextTokens is null and no warning triggers", () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const { dir, file } = writeJsonl([
      assistantEntry({
        provider: "anthropic",
        model: "claude-opus-5-5",
        at: now - 120 * MINUTE,
        cacheRead: 250_000,
      }),
      { type: "compaction", timestamp: new Date(now - 119 * MINUTE).toISOString() },
    ])
    try {
      const result = inspectSessionColdCache(file, now)
      expect(result.contextTokens).toBeNull()
      expect(shouldWarnColdRevive(result)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given child session directory with multiple jsonl files #when resolving latest #then returns lexicographically newest", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-child-dir-"))
    try {
      const sessionDir = join(stateDir, "children", "st_00000001", "sessions", "st_00000001")
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, "2026-12-06T01-00-00_a.jsonl"), "{}\n", "utf8")
      writeFileSync(join(sessionDir, "2026-12-06T02-00-00_b.jsonl"), "{}\n", "utf8")
      expect(findLatestChildSessionPath(stateDir, "st_00000001")).toBe(
        join(sessionDir, "2026-12-06T02-00-00_b.jsonl"),
      )
      expect(findLatestChildSessionPath(stateDir, "st_99999999")).toBeUndefined()
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})
