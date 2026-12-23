import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ADOPT_COMMIT, buildIdentityPaths } from "@rubato/memory-core"

import { condenseSession } from "./transcript"
import {
  pickSessions,
  readDreamState,
  revertDream,
  runDream,
  sessionSinceMs,
  type SpawnChild,
} from "./runner"
import type { SessionFile } from "./stores"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dream-test-"))
  dirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" })
}

function sessionFile(dir: string, cwd: string): string {
  const path = join(dir, "s.jsonl")
  const lines = [
    { type: "session", id: "s1", cwd, timestamp: "2026-09-25T00:00:00.000Z" },
    { type: "message", timestamp: "2026-09-25T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "왜 이렇게 됐어?" }] } },
    { type: "message", timestamp: "2026-09-25T00:00:02.000Z", message: { role: "assistant", content: [{ type: "thinking", thinking: "secret" }, { type: "text", text: "원인은 X야." }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }] } },
    { type: "message", timestamp: "2026-09-25T00:00:03.000Z", message: { role: "toolResult", content: [{ type: "text", text: "a.txt" }] } },
    { type: "message", timestamp: "2026-09-25T00:00:04.000Z", message: { role: "toolResult", isError: true, content: [{ type: "text", text: "ENOENT: no such file" }] } },
    { type: "message", timestamp: "2026-09-25T00:00:05.000Z", message: { role: "assistant", content: [{ type: "text", text: "그래서 Y로 고쳤어." }] } },
  ]
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n"))
  return path
}

describe("condenseSession", () => {
  test("keeps the user's words and each turn's last reply; drops the work in between", () => {
    const dir = tempDir()
    const condensed = condenseSession(sessionFile(dir, dir), 0)!
    expect(condensed.markdown).toContain("왜 이렇게 됐어?")
    expect(condensed.markdown).toContain("그래서 Y로 고쳤어.")
    expect(condensed.markdown).not.toContain("원인은 X야.")
    expect(condensed.markdown).not.toContain("bash")
    expect(condensed.markdown).not.toContain("ENOENT")
    expect(condensed.markdown).not.toContain("secret")
  })

  test("reads only messages after the cursor", () => {
    const dir = tempDir()
    const condensed = condenseSession(sessionFile(dir, dir), Date.parse("2026-09-25T00:00:02.500Z"))!
    expect(condensed.messages).toBe(1)
    expect(condensed.markdown).not.toContain("왜 이렇게 됐어?")
  })
})

describe("runDream", () => {
  function store() {
    const root = tempDir()
    const paths = buildIdentityPaths(root, "demo")
    execFileSync("mkdir", ["-p", paths.repo])
    git(paths.repo, "init", "-q", "-b", "main")
    writeFileSync(join(paths.repo, "a.md"), "old\n")
    git(paths.repo, "add", "-A")
    git(paths.repo, "commit", "-q", "-m", "init")
    return { root, paths }
  }

  function session(dir: string, id: string, lastAt: string, text = "왜?"): SessionFile {
    const path = join(dir, `${id}.jsonl`)
    const lines = [
      { type: "session", id, cwd: dir, timestamp: "2026-09-25T00:00:00.000Z" },
      { type: "message", timestamp: lastAt, message: { role: "user", content: [{ type: "text", text }] } },
    ]
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n"))
    return { id, path, cwd: dir, mtimeMs: Date.now() }
  }

  // Stands in for the engine: "ok/model" edits, commits and reports; "half/model" commits then dies;
  // anything else dies with uncommitted edits.
  const fakeChild: SpawnChild = async ({ args, cwd, env, logPath }) => {
    writeFileSync(logPath, args.join(" "))
    const model = args[args.indexOf("--model") + 1]
    if (model === "ok/model") {
      writeFileSync(join(cwd, "a.md"), "new\n")
      git(cwd, "add", "-A")
      git(cwd, "commit", "-q", "-m", "dream: edit")
      writeFileSync(join(env.OUT_DIR!, "report.md"), "## Changed\n- `a.md`: rewritten — newer answer\n")
      return { code: 0 }
    }
    writeFileSync(join(cwd, "a.md"), "half-written by a failing rung\n")
    if (model === "half/model") {
      git(cwd, "add", "-A")
      git(cwd, "commit", "-q", "-m", "dream: partial")
    }
    return { code: 1 }
  }

  const run = (paths: ReturnType<typeof store>["paths"], sessions: SessionFile[], extra: Partial<Parameters<typeof runDream>[0]> = {}) =>
    runDream({
      store: "demo",
      paths,
      sessions,
      ladder: [{ model: "ok/model" }],
      launch: { command: "unused", prefixArgs: [] },
      systemPrompt: "p",
      env: process.env,
      spawnChild: fakeChild,
      // The sessions below are dated; a first dream reads a week back from now, so now is pinned.
      now: () => Date.parse("2026-09-26T00:00:00.000Z"),
      ...extra,
    })

  test("a dream lands on its own, on the first model that answers", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], { ladder: [{ model: "dead/model" }, { model: "ok/model" }] })
    expect(record.reason).toBeUndefined()
    expect(record.status).toBe("merged")
    expect(record.model).toBe("ok/model")
    expect(record.attempts?.map(({ model, ok }) => [model, ok])).toEqual([["dead/model", false], ["ok/model", true]])
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("new\n")
    expect(git(paths.repo, "branch", "--list", "dream/*").trim()).toBe("")
  })

  test("a model that fails says why: its last output line", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      ladder: [{ model: "broke/model" }, { model: "silent/model" }, { model: "ok/model" }],
      spawnChild: async (input) => {
        if (input.args.includes("broke/model")) {
          writeFileSync(input.logPath, '400: {"message":"credit insufficient balance"}\n\n')
          return { code: 1 }
        }
        if (input.args.includes("silent/model")) return { code: null }
        return fakeChild(input)
      },
    })
    expect(record.attempts).toEqual([
      { model: "broke/model", ok: false, error: '400: {"message":"credit insufficient balance"}' },
      { model: "silent/model", ok: false, error: "stopped without output (timed out or killed)" },
      { model: "ok/model", ok: true },
    ])
  })

  test("edits a session never committed are adopted first, so the dream reads them and still lands", async () => {
    const { root, paths } = store()
    writeFileSync(join(paths.repo, "b.md"), "written with a shell\n")
    let seen = ""
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      spawnChild: async (input) => {
        seen = readFileSync(join(input.cwd, "b.md"), "utf8")
        return fakeChild(input)
      },
    })
    expect(seen).toBe("written with a shell\n")
    expect(record.status).toBe("merged")
    expect(git(paths.repo, "status", "--porcelain")).toBe("")
    expect(git(paths.repo, "log", "--format=%s").split("\n")).toContain(ADOPT_COMMIT)
  })

  test("an edit left uncommitted while the dream ran does not stop it landing", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      spawnChild: async (input) => {
        writeFileSync(join(paths.repo, "c.md"), "written mid-dream\n")
        return fakeChild(input)
      },
    })
    expect(record.status).toBe("merged")
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("new\n")
    expect(git(paths.repo, "show", "HEAD:c.md")).toBe("written mid-dream\n")
  })

  test("a dream that no longer merges fails, keeps the store as it is and leaves its sessions unread", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      spawnChild: async (input) => {
        writeFileSync(join(paths.repo, "a.md"), "changed on main meanwhile\n")
        git(paths.repo, "commit", "-qam", "meanwhile")
        return fakeChild(input)
      },
    })
    expect(record.status).toBe("failed")
    expect(record.reason).toContain("merge failed")
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("changed on main meanwhile\n")
    expect(git(paths.repo, "status", "--porcelain")).toBe("")
    expect(git(paths.repo, "branch", "--list", "dream/*").trim()).toBe("")
    expect((await readDreamState(paths)).cursors).toBeUndefined()
  })

  test("a dream an earlier version left waiting for approval lands at the next run", async () => {
    const { paths } = store()
    const runId = "dream-old"
    const wt = join(paths.root, "wt")
    git(paths.repo, "worktree", "add", "-q", "-b", `dream/${runId}`, wt)
    writeFileSync(join(wt, "a.md"), "waited\n")
    git(wt, "commit", "-qam", "dream: old")
    git(paths.repo, "worktree", "remove", "--force", wt)
    const dream = join(paths.runtime, "dream")
    execFileSync("mkdir", ["-p", join(dream, "runs", runId)])
    writeFileSync(join(dream, "runs", runId, "run.json"), JSON.stringify({ runId, status: "pending" }))
    writeFileSync(join(dream, "pending.json"), JSON.stringify({ runId, branch: `dream/${runId}`, baseRevision: "x" }))

    expect((await run(paths, [])).status).toBe("noop")

    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("waited\n")
    expect(git(paths.repo, "branch", "--list", "dream/*").trim()).toBe("")
    expect(JSON.parse(readFileSync(join(dream, "runs", runId, "run.json"), "utf8")).status).toBe("merged")
    expect(() => readFileSync(join(dream, "pending.json"))).toThrow()
  })

  test("a landed dream reverts with one commit, once, past an uncommitted edit", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")])
    writeFileSync(join(paths.repo, "d.md"), "written with a shell\n")
    await revertDream(paths, "demo", record.runId, process.env)
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("old\n")
    expect(git(paths.repo, "log", "-1", "--format=%s").trim()).toStartWith("Revert")
    expect(git(paths.repo, "log", "-1", "--format=%B")).toContain("Rubato-No-Bump-Age: true")
    expect(git(paths.repo, "status", "--porcelain")).toBe("")
    const recorded = JSON.parse(readFileSync(join(paths.runtime, "dream", "runs", record.runId, "run.json"), "utf8"))
    expect(recorded.review).toBe("reverted")
    await expect(revertDream(paths, "demo", record.runId, process.env)).rejects.toThrow("already reverted")
  })

  const conclusionRecord = (body: string) => `---\ndescription: q\n---\n\n## Conclusion\n- ${body}\n\n## Rationale\n- User: "그대로 둬"\n`

  test("#given a dream that rewords a user quote in one record #when it lands #then that record stays as it was, the rest lands, and the report says so", async () => {
    const { root, paths } = store()
    execFileSync("mkdir", ["-p", join(paths.repo, "decisions")])
    writeFileSync(join(paths.repo, "decisions", "q.md"), conclusionRecord("keep"))
    git(paths.repo, "add", "-A")
    git(paths.repo, "commit", "-q", "-m", "q")
    let outDir = ""
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      spawnChild: async ({ cwd, env }) => {
        outDir = env.OUT_DIR!
        writeFileSync(join(cwd, "a.md"), "new\n")
        writeFileSync(join(cwd, "decisions", "q.md"), conclusionRecord("keep").replace("그대로 둬", "둬"))
        git(cwd, "add", "-A")
        git(cwd, "commit", "-q", "-m", "dream: edit")
        writeFileSync(join(env.OUT_DIR!, "report.md"), "## Changed\n- `a.md`: rewritten — x\n- `decisions/q.md`: rewritten — y\n")
        return { code: 0 }
      },
    })
    expect(record.status).toBe("merged")
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("new\n")
    expect(readFileSync(join(paths.repo, "decisions", "q.md"), "utf8")).toBe(conclusionRecord("keep"))
    expect(readFileSync(join(outDir, "report.md"), "utf8")).toContain("## Refused by the landing gate\n- `decisions/q.md`: kept as it was — quoted text changed")
    expect(git(paths.repo, "log", "--format=%B", "-n", "20")).toContain("Rubato-No-Bump-Age: true")
  })

  test("#given a dream that deletes more records than one run may retire #then nothing lands and its sessions stay unread", async () => {
    const { root, paths } = store()
    execFileSync("mkdir", ["-p", join(paths.repo, "decisions")])
    for (let i = 0; i < 20; i++) writeFileSync(join(paths.repo, "decisions", `r${i}.md`), conclusionRecord(`r${i}`))
    git(paths.repo, "add", "-A")
    git(paths.repo, "commit", "-q", "-m", "records")
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      spawnChild: async ({ cwd, env }) => {
        for (let i = 0; i < 6; i++) git(cwd, "rm", "-q", `decisions/r${i}.md`)
        git(cwd, "commit", "-q", "-m", "dream: delete")
        writeFileSync(join(env.OUT_DIR!, "report.md"), Array.from({ length: 6 }, (_, i) => `- \`decisions/r${i}.md\`: deleted — noise`).join("\n"))
        return { code: 0 }
      },
    })
    expect(record.status).toBe("failed")
    expect(record.reason).toContain("landing gate: retires 6 records")
    expect(git(paths.repo, "ls-files", "decisions").trim().split("\n")).toHaveLength(20)
    expect((await readDreamState(paths)).cursors).toBeUndefined()
  })

  test("#given a dream holds the store #when a revert is asked #then it refuses instead of racing it", async () => {
    const { root, paths } = store()
    const landed = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")])
    let refusal = ""
    await run(paths, [session(root, "s2", "2026-09-25T00:00:05.000Z")], {
      force: true,
      spawnChild: async (input) => {
        refusal = await revertDream(paths, "demo", landed.runId, process.env).then(() => "reverted", (error: Error) => error.message)
        return { code: 0 }
      },
    })
    expect(refusal).toContain("a dream is running")
  })

  test("a child that committed and then failed publishes nothing and reads nothing", async () => {
    const { root, paths } = store()
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], { ladder: [{ model: "half/model" }] })
    expect(record.status).toBe("failed")
    expect(readFileSync(join(paths.repo, "a.md"), "utf8")).toBe("old\n")
    expect(git(paths.repo, "branch", "--list", "dream/*").trim()).toBe("")
    expect((await readDreamState(paths)).cursors).toBeUndefined()
  })

  test("an exhausted ladder waits a daily window and then reads even the first lookback's oldest message", async () => {
    const { root, paths } = store()
    let clock = Date.parse("2026-09-26T00:00:00.000Z")
    const day = 86_400_000
    const opts = { now: () => clock, minGapMs: day }
    const early = session(root, "unseen", "2026-09-19T01:00:00.000Z")
    expect((await run(paths, [early], { ...opts, ladder: [{ model: "dead" }] })).status).toBe("failed")
    clock += day - 1
    const later = session(root, "while-waiting", "2026-09-26T06:00:00.000Z")
    const retry = await run(paths, [early, later], { ...opts, spawnChild: () => { throw Error("retried too soon") } })
    expect(retry.runId).toBe("")
    clock += 1
    const next = await run(paths, [early, later], opts)
    expect(next.status).toBe("merged")
    expect(next.sessions.map(entry => entry.id)).toEqual(["unseen", "while-waiting"])
    expect((await readDreamState(paths)).failed_at).toBeUndefined()
  })

  test("after a dream, appended tool results and metadata count zero until conversation resumes", async () => {
    const { scanStoreSessions } = await import("./stores")
    const { root, paths } = store()
    const file = session(root, "s", "2026-09-25T01:00:00.000Z")
    expect((await run(paths, [file])).status).toBe("merged")
    const state = await readDreamState(paths)
    const count = () => scanStoreSessions({ sessionsRoot: root, sinceMs: (_, id) => sessionSinceMs(state, id, Date.now()), resolveStore: () => "demo" }).sessions.get("demo")?.length ?? 0
    const append = (entry: unknown) => appendFileSync(file.path, `\n${JSON.stringify(entry)}\n`)
    for (const customType of ["senpi-memory.session-binding", "context-mode"]) append({ type: "custom", customType, timestamp: "2026-09-26T01:00:00.000Z" })
    append({ type: "message", timestamp: "2026-09-26T02:00:00.000Z", message: { role: "toolResult", content: "x".repeat(40_000) } })
    expect(count()).toBe(0)
    append({ type: "message", timestamp: "2026-09-26T02:00:01.000Z", message: { role: "user", content: "Again?" } })
    expect(count()).toBe(1)
  })
  test("a new thread that finished while another store ran remains unread", async () => {
    const { root, paths } = store()
    const scannedAtMs = Date.parse("2026-09-25T23:00:00.000Z")
    const first = session(root, "first", "2026-09-25T22:00:00.000Z")
    expect((await run(paths, [first], { scannedAtMs })).status).toBe("merged")
    const state = await readDreamState(paths)
    const late = session(root, "new-thread", "2026-09-25T23:30:00.000Z")
    expect(pickSessions([first, late], id => sessionSinceMs(state, id, Date.now()), 10_000).map(item => item.header.id))
      .toEqual(["new-thread"])
  })

  test("a session left out for budget is read in full next time", async () => {
    const { root, paths } = store()
    const early = session(root, "early", "2026-09-25T00:00:01.000Z", "a".repeat(100))
    const late = session(root, "late", "2026-09-25T00:00:09.000Z", "b".repeat(100))
    const first = await run(paths, [early, late], { transcriptBudgetChars: 150 })
    expect(first.sessions.map((s) => s.id)).toEqual(["early"])
    const state = await readDreamState(paths)
    const second = pickSessions([late], (id) => sessionSinceMs(state, id, Date.now()), 10_000)
    expect(second.map((s) => s.header.id)).toEqual(["late"])
    expect(second[0]!.markdown).toContain("b".repeat(100))
  })

  test("a trial child starts from the base tree and cannot see later history", async () => {
    const { root, paths } = store()
    const base = git(paths.repo, "rev-parse", "HEAD").trim()
    writeFileSync(join(paths.repo, "later.md"), "landed after the base\n")
    git(paths.repo, "add", "-A")
    git(paths.repo, "commit", "-q", "-m", "later")
    let seen = ""
    const record = await run(paths, [session(root, "s1", "2026-09-25T00:00:04.000Z")], {
      trial: { baseRevision: base },
      spawnChild: async (input) => {
        seen = `${readFileSync(join(input.cwd, "a.md"), "utf8")}|${git(input.cwd, "log", "--all", "--format=%s").trim()}`
        return fakeChild(input)
      },
    })
    expect(record.status).toBe("trial")
    expect(seen).toBe("old\n|init")
    expect(git(paths.repo, "show", `${record.branch!}:a.md`)).toBe("new\n")
  })

  test("a due run with nothing new does not start a child", async () => {
    const { paths } = store()
    let spawned = 0
    const record = await run(paths, [], { spawnChild: async () => { spawned += 1; return { code: 0 } } })
    expect(record.status).toBe("noop")
    expect(spawned).toBe(0)
  })
})

describe("scanStoreSessions store rule", () => {
  test("groups sessions by git project root, home and config name; folders outside all three have no store", async () => {
    const { mkdirSync, realpathSync } = await import("node:fs")
    const { createStoreNameResolver, scanStoreSessions } = await import("./stores")
    const root = realpathSync.native(tempDir())
    const home = join(root, "home")
    const repo = join(root, "work", "demo-site")
    const plain = join(root, "scratch")
    const named = join(root, "lab")
    for (const dir of [home, join(repo, "src"), plain, named]) mkdirSync(dir, { recursive: true })
    git(repo, "init", "-q")
    const sessions = join(root, "sessions")
    mkdirSync(sessions)
    const write = (id: string, cwd: string) =>
      writeFileSync(join(sessions, `${id}.jsonl`), [JSON.stringify({ type: "session", id, cwd }), JSON.stringify({ type: "message", timestamp: "2026-09-25T00:00:00.000Z", message: { role: "user", content: "Hi" } })].join("\n"))
    write("in-repo", join(repo, "src"))
    write("at-home", home)
    write("plain", plain)
    write("named", named)

    const env = { RUBATO_MEMORY_HOME: join(root, "memory"), HOME: home }
    const scan = scanStoreSessions({
      sessionsRoot: sessions,
      sinceMs: () => 0,
      resolveStore: createStoreNameResolver((cwd) => (cwd === named ? "rubato" : undefined), env),
    })

    const byStore = Object.fromEntries([...scan.sessions].map(([store, list]) => [store, list.map((session) => session.id)]))
    expect(byStore).toEqual({ "demo-site": ["in-repo"], home: ["at-home"], rubato: ["named"] })
  })
})

describe("scanStoreSessions and the companion", () => {
  test("the companion's sessions count for no store, and its store is skipped only while no other folder shares it", async () => {
    const { mkdirSync, realpathSync } = await import("node:fs")
    const { companionOnlyStore, createStoreNameResolver, sameFolder, scanStoreSessions } = await import("./stores")
    const root = realpathSync.native(tempDir())
    const companion = join(root, "companion")
    const lab = join(root, "lab")
    for (const dir of [companion, lab]) mkdirSync(dir, { recursive: true })
    const sessions = join(root, "sessions")
    mkdirSync(sessions)
    const write = (id: string, cwd: string) =>
      writeFileSync(join(sessions, `${id}.jsonl`), [JSON.stringify({ type: "session", id, cwd }), JSON.stringify({ type: "message", timestamp: "2026-10-20T00:00:00.000Z", message: { role: "user", content: "Hi" } })].join("\n"))
    write("segno", companion)
    write("lab", lab)
    const env = { RUBATO_MEMORY_HOME: join(root, "memory"), HOME: join(root, "home") }
    const scanWith = (labAgent: string) => {
      const resolveStore = createStoreNameResolver((cwd) => (cwd === companion ? "segno" : cwd === lab ? labAgent : undefined), env)
      const scan = scanStoreSessions({ sessionsRoot: sessions, sinceMs: () => 0, resolveStore, skipFolder: (cwd) => sameFolder(cwd, companion) })
      return { scan, store: companionOnlyStore({ companionFolder: companion, resolveStore, folders: scan.folders }) }
    }

    const own = scanWith("rubato")
    expect(Object.fromEntries([...own.scan.sessions].map(([store, list]) => [store, list.map((session) => session.id)]))).toEqual({ rubato: ["lab"] })
    expect(own.store).toBe("segno")

    // A person who pointed another folder at the same store keeps that store's dream.
    const shared = scanWith("segno")
    expect(shared.scan.sessions.get("segno")?.map((session) => session.id)).toEqual(["lab"])
    expect(shared.store).toBeUndefined()
  })
})

describe("scanStoreSessions and scheduled tasks", () => {
  test("#given sessions a scheduled task started #when the dream scans #then they count for no store; a message run's conversation stays", async () => {
    const { mkdirSync, realpathSync } = await import("node:fs")
    const { createStoreNameResolver, scanStoreSessions, scheduledSessionIds } = await import("./stores")
    const root = realpathSync.native(tempDir())
    const lab = join(root, "lab")
    const sessions = join(root, "sessions")
    const schedule = join(root, "schedule")
    for (const dir of [lab, sessions, schedule]) mkdirSync(dir, { recursive: true })
    for (const id of ["typed", "cron", "chat"]) {
      writeFileSync(join(sessions, `${id}.jsonl`), [JSON.stringify({ type: "session", id, cwd: lab }), JSON.stringify({ type: "message", timestamp: "2026-10-20T00:00:00.000Z", message: { role: "user", content: "Hi" } })].join("\n"))
    }
    writeFileSync(join(schedule, "state.json"), JSON.stringify({ version: 1, tasks: [], runs: [
      { id: "r1", taskId: "t", sessionId: "cron", cwd: lab },
      { id: "r2", taskId: "t2", sessionId: "chat", kind: "message", cwd: null },
      { id: "r3", taskId: "t", sessionId: null },
    ] }))
    const scheduled = scheduledSessionIds({ RUBATO_SCHEDULE_HOME: schedule, HOME: root })
    expect([...scheduled]).toEqual(["cron"])
    const env = { RUBATO_MEMORY_HOME: join(root, "memory"), HOME: join(root, "home") }
    const scan = scanStoreSessions({
      sessionsRoot: sessions, sinceMs: () => 0,
      resolveStore: createStoreNameResolver(() => "lab", env),
      skipSession: (id) => scheduled.has(id),
    })
    expect(scan.sessions.get("lab")?.map((session) => session.id).sort()).toEqual(["chat", "typed"])
  })
})
