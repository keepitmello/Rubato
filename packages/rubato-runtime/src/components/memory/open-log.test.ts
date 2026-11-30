import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ComponentContext, SenpiExtensionAPI } from "../../extension/types"
import { createMemoryBinding } from "./binding"
import { createMemoryIdentityContext } from "./context"
import { registerMemoryGuard } from "./guard"
import { logMemoryOpen, memoryOpenRelPath, resolveOpenLogPath } from "./open-log"

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeWorkspace(): {
  memoryRoot: string
  agentsRoot: string
  ownRoot: string
  ownRepo: string
  foreignRepo: string
  stateDir: string
} {
  const base = join(tmpdir(), `rubato-open-log-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  tempDirs.push(base)
  const memoryRoot = join(base, "memory")
  const agentsRoot = join(memoryRoot, "agents")
  const ownRoot = join(agentsRoot, "rubato")
  const ownRepo = join(ownRoot, "repo")
  const foreignRepo = join(agentsRoot, "other", "repo")
  const stateDir = join(memoryRoot, "msearch-state")
  mkdirSync(join(ownRepo, "decisions"), { recursive: true })
  mkdirSync(join(foreignRepo, "decisions"), { recursive: true })
  writeFileSync(join(ownRepo, "decisions", "cache-key.md"), "# cache-key\n", "utf8")
  writeFileSync(join(foreignRepo, "decisions", "secret.md"), "# secret\n", "utf8")
  writeFileSync(join(ownRoot, "store.json"), "{}\n", "utf8")
  return { memoryRoot, agentsRoot, ownRoot, ownRepo, foreignRepo, stateDir }
}

describe("memory open logging", () => {
  it("#given a memory markdown file #when memoryOpenRelPath runs #then it formats store/repo/path matching recall-log", () => {
    const ws = makeWorkspace()
    expect(memoryOpenRelPath(ws.agentsRoot, join(ws.ownRepo, "decisions", "cache-key.md"))).toBe(
      "rubato/repo/decisions/cache-key.md",
    )
    expect(memoryOpenRelPath(ws.agentsRoot, join(ws.ownRoot, "store.json"))).toBeUndefined()
    expect(memoryOpenRelPath(ws.agentsRoot, "/tmp/unrelated.md")).toBeUndefined()
  })

  it("#given a working session reading a memory record #when guard handles read #then open-log.jsonl records ts, rel_path, and session", () => {
    const ws = makeWorkspace()
    const handlers = new Map<string, (payload: unknown, eventCtx: unknown) => unknown>()
    const pi = {
      on(event: string, handler: (payload: unknown, eventCtx: unknown) => unknown) {
        handlers.set(event, handler)
      },
    } as unknown as SenpiExtensionAPI
    const ctx = {
      logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
    } as unknown as ComponentContext

    const binding = createMemoryBinding({ identity: "rubato", repoPath: ws.ownRepo, boundAt: 1 })
    const identityCtx = createMemoryIdentityContext({
      identity: "rubato",
      identityPaths: { root: ws.ownRoot, repo: ws.ownRepo, worktrees: join(ws.ownRoot, "worktrees"), runtime: join(ws.ownRoot, "runtime"), locks: join(ws.ownRoot, "locks") },
      binding,
    })

    const fixedNow = () => new Date("2026-12-01T00:00:00.000Z")
    registerMemoryGuard(pi, ctx, {
      getContext: () => identityCtx,
      resolveCwd: () => ws.memoryRoot,
      env: {},
      now: fixedNow,
    })

    const handler = handlers.get("tool_call")!
    const eventCtx = { sessionManager: { getSessionId: () => "sess-123" } }

    // Reading own memory record logs one JSONL line.
    const res = handler(
      { toolName: "read", input: { path: join(ws.ownRepo, "decisions", "cache-key.md") } },
      eventCtx,
    )
    expect(res).toBeUndefined()

    // Blocked foreign read must NOT be logged.
    const blocked = handler(
      { toolName: "read", input: { path: join(ws.foreignRepo, "decisions", "secret.md") } },
      eventCtx,
    )
    expect(blocked).toMatchObject({ block: true })

    // Writing/editing own memory record must NOT be logged as an open.
    handler(
      { toolName: "edit", input: { path: join(ws.ownRepo, "decisions", "cache-key.md") } },
      eventCtx,
    )

    const logFile = resolveOpenLogPath(ws.agentsRoot, {})
    expect(logFile).toBe(join(ws.stateDir, "open-log.jsonl"))
    const lines = readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(lines).toEqual([
      {
        ts: "2026-12-01T00:00:00.000Z",
        rel_path: "rubato/repo/decisions/cache-key.md",
        session: "sess-123",
      },
    ])
  })

  it("#given DREAM_STORE is set #when a dream child opens a memory record #then open-log.jsonl is skipped", () => {
    const ws = makeWorkspace()
    const wrote = logMemoryOpen(
      ws.agentsRoot,
      join(ws.ownRepo, "decisions", "cache-key.md"),
      "dream-sess",
      { env: { DREAM_STORE: "rubato" } },
    )
    expect(wrote).toBe(false)
    expect(existsSync(resolveOpenLogPath(ws.agentsRoot, {}))).toBe(false)
  })

  it("#given MSEARCH_STATE_DIR is set #when logging an open #then it writes to that state directory", () => {
    const ws = makeWorkspace()
    const customState = join(ws.memoryRoot, "custom-state")
    const wrote = logMemoryOpen(
      ws.agentsRoot,
      join(ws.ownRepo, "decisions", "cache-key.md"),
      "sess-custom",
      { env: { MSEARCH_STATE_DIR: customState }, now: () => new Date("2026-12-01T01:02:03.000Z") },
    )
    expect(wrote).toBe(true)
    const entry = JSON.parse(readFileSync(join(customState, "open-log.jsonl"), "utf8").trim())
    expect(entry).toEqual({
      ts: "2026-12-01T01:02:03.000Z",
      rel_path: "rubato/repo/decisions/cache-key.md",
      session: "sess-custom",
    })
  })
})
