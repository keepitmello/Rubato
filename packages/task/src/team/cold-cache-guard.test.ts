import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"

import { AGY_TRANSCRIPT_FILE, createAgyTranscript } from "../runners/agy/agy-transcript"
import { ACP_RECENT_ACTIVITY_MS, AGY_CACHE_EXPIRY_MS, COLD_SEND_TOKENS } from "../steering/cold-cache"
import { childSessionDir } from "../tools/output/transcript/session-dir"
import { formatTeamColdCacheWarning, inspectTeamMemberColdCache, TeamColdCacheError } from "./cold-cache-guard"

const MINUTE = 60_000
const cleanupRoots: string[] = []

afterEach(() => {
  for (const root of cleanupRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeMemberSession(
  stateDir: string,
  taskId: string,
  entries: readonly unknown[],
): void {
  const dir = childSessionDir(stateDir, taskId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "2026-04-19T00-00-00.jsonl"),
    entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  )
}

function assistantEntry(
  provider: string,
  model: string,
  totalTokens: number,
  timestampMs: number,
): Record<string, unknown> {
  return {
    type: "message",
    timestamp: new Date(timestampMs).toISOString(),
    message: {
      role: "assistant",
      provider,
      model,
      stopReason: "stop",
      usage: {
        input: 1000,
        cacheRead: totalTokens - 1000,
        cacheWrite: 0,
        totalTokens,
      },
      timing: { sentAt: timestampMs },
    },
  }
}

describe("inspectTeamMemberColdCache", () => {
  test("#given a completed member with a cold >100k Anthropic session #when inspected #then returns cold entry", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("anthropic", "claude-sonnet-4", COLD_SEND_TOKENS + 50_000, baseTime),
    ])

    const result = inspectTeamMemberColdCache({
      stateDir,
      memberName: "alpha",
      taskId: "st_00000001",
      status: "completed",
      model: "anthropic/claude-sonnet-4",
      nowMs: baseTime + 90 * MINUTE,
    })

    expect(result).toEqual({
      member: "alpha",
      taskId: "st_00000001",
      cacheState: "cold",
      contextTokens: COLD_SEND_TOKENS + 50_000,
    })
  })

  test("#given a warm >100k session #when inspected #then returns undefined", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("anthropic", "claude-sonnet-4", COLD_SEND_TOKENS + 50_000, baseTime),
    ])

    const result = inspectTeamMemberColdCache({
      stateDir,
      memberName: "alpha",
      taskId: "st_00000001",
      status: "completed",
      model: "anthropic/claude-sonnet-4",
      nowMs: baseTime + 10 * MINUTE,
    })

    expect(result).toBeUndefined()
  })

  test("#given a cold session at or below COLD_SEND_TOKENS #when inspected #then returns undefined", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("anthropic", "claude-sonnet-4", COLD_SEND_TOKENS, baseTime),
    ])

    const result = inspectTeamMemberColdCache({
      stateDir,
      memberName: "alpha",
      taskId: "st_00000001",
      status: "completed",
      model: "anthropic/claude-sonnet-4",
      nowMs: baseTime + 90 * MINUTE,
    })

    expect(result).toBeUndefined()
  })

  test("#given an actively running or pending member #when inspected #then skips cold-cache warning", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("anthropic", "claude-sonnet-4", COLD_SEND_TOKENS + 50_000, baseTime),
    ])

    for (const status of ["running", "pending"] as const) {
      expect(
        inspectTeamMemberColdCache({
          stateDir,
          memberName: "alpha",
          taskId: "st_00000001",
          status,
          model: "anthropic/claude-sonnet-4",
          nowMs: baseTime + 90 * MINUTE,
        }),
      ).toBeUndefined()
    }
  })

  test("#given a killed or cancelled member #when inspected #then skips cold-cache warning", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("anthropic", "claude-sonnet-4", COLD_SEND_TOKENS + 50_000, baseTime),
    ])

    expect(
      inspectTeamMemberColdCache({
        stateDir,
        memberName: "alpha",
        taskId: "st_00000001",
        status: "cancelled",
        nowMs: baseTime + 90 * MINUTE,
      }),
    ).toBeUndefined()
    expect(
      inspectTeamMemberColdCache({
        stateDir,
        memberName: "alpha",
        taskId: "st_00000001",
        status: "completed",
        killed: true,
        nowMs: baseTime + 90 * MINUTE,
      }),
    ).toBeUndefined()
  })

  test("opaque ACP mail uses only recent verified activity in this session", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const taskId = "st_00000001"
    const file = join(stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const now = Date.parse("2026-12-25T10:00:00Z")
    const transcript = createAgyTranscript(file, { sessionId: "first", cwd: stateDir }, () => now)
    const inspect = (offset: number) => inspectTeamMemberColdCache({
      stateDir, taskId, memberName: "alpha", status: "completed", nowMs: now + offset,
    })
    transcript.usage(COLD_SEND_TOKENS + 1)
    transcript.text("Done")
    transcript.endTurn("stop")
    expect(inspect(5000)).toBeUndefined()
    expect(inspect(ACP_RECENT_ACTIVITY_MS - 1)).toBeUndefined()
    expect(inspect(ACP_RECENT_ACTIVITY_MS)?.cacheState).toBe("unknown")
    expect(inspect(-1)?.cacheState).toBe("unknown")
    writeFileSync(file, JSON.stringify({ type: "usage", used: COLD_SEND_TOKENS + 1 }))
    expect(inspect(0)?.cacheState).toBe("unknown")
  })

  test("AGY team mail uses the current ACP session's usage, not an old turn after compaction or restart", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const taskId = "st_00000001"
    const file = join(stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const transcript = createAgyTranscript(file, { sessionId: "first", cwd: stateDir })
    const inspect = (offsetMs = 0) => inspectTeamMemberColdCache({
      stateDir, taskId, memberName: "alpha", status: "completed", model: "agy/gemini-4-neon", nowMs: Date.now() + offsetMs,
    })

    transcript.usage(125_000, 1_048_576)
    transcript.text("Done")
    transcript.endTurn("stop")
    expect(inspect(15 * MINUTE)).toBeUndefined()
    expect(inspect(AGY_CACHE_EXPIRY_MS + MINUTE)).toMatchObject({ cacheState: "cold", contextTokens: 125_000 })
    transcript.resetContext()
    expect(inspect(AGY_CACHE_EXPIRY_MS + MINUTE)).toBeUndefined()
    transcript.usage(COLD_SEND_TOKENS, 1_048_576)
    expect(inspect(AGY_CACHE_EXPIRY_MS + MINUTE)).toBeUndefined()
    transcript.usage(COLD_SEND_TOKENS + 1, 1_048_576)
    expect(inspect(AGY_CACHE_EXPIRY_MS + MINUTE)?.contextTokens).toBe(COLD_SEND_TOKENS + 1)
    createAgyTranscript(file, { sessionId: "second", cwd: stateDir })
    expect(inspect(AGY_CACHE_EXPIRY_MS + MINUTE)).toBeUndefined()
  })

  test("#given an opaque provider >100k session #when inspected #then returns unknown cache entry", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rb-team-cold-"))
    cleanupRoots.push(stateDir)
    const baseTime = 1_700_000_000_000
    writeMemberSession(stateDir, "st_00000001", [
      assistantEntry("xai", "grok-4.7", COLD_SEND_TOKENS + 25_000, baseTime),
    ])

    const result = inspectTeamMemberColdCache({
      stateDir,
      memberName: "alpha",
      taskId: "st_00000001",
      status: "interrupted",
      nowMs: baseTime + 1 * MINUTE,
    })

    expect(result).toEqual({
      member: "alpha",
      taskId: "st_00000001",
      cacheState: "unknown",
      contextTokens: COLD_SEND_TOKENS + 25_000,
    })
  })
})

describe("formatTeamColdCacheWarning", () => {
  test("#given team_send and team_shutdown_request warnings #when formatted #then both explain Nothing was sent and allowCold: true", () => {
    const sendErr = new TeamColdCacheError("team_send", [
      { member: "alpha", cacheState: "cold", contextTokens: 150_000 },
    ])
    expect(sendErr.message).toContain("alpha")
    expect(sendErr.message).toContain("150000")
    expect(sendErr.message).toContain("Nothing was sent.")
    expect(sendErr.message).toContain("allowCold: true")

    const multi = formatTeamColdCacheWarning("team_send", [
      { member: "alpha", cacheState: "cold", contextTokens: 150_000 },
      { member: "beta", cacheState: "unknown", contextTokens: 120_000 },
    ])
    expect(multi).toContain("alpha")
    expect(multi).toContain("beta")
    expect(multi).toContain("Nothing was sent.")

    const shutdownErr = new TeamColdCacheError("team_shutdown_request", [
      { member: "beta", cacheState: "cold", contextTokens: 180_000 },
    ])
    expect(shutdownErr.message).toContain("beta")
    expect(shutdownErr.message).toContain("team_shutdown_request")
    expect(shutdownErr.message).toContain("Nothing was sent.")
    expect(shutdownErr.message).toContain("allowCold: true")
  })
})
