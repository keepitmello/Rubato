import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { LANGUAGE_MIGRATION_ID } from "./migrate-language"
import { appProjection } from "./reader-fixture"
import { improvementCursor, scanWithImprovements } from "./skill-cursor"
import { collectVerifiedSkillInputs } from "./skill-evidence"
import type { TranscriptSource } from "./transcript"

const { COMPANION_ENTRY } = await import(new URL("../../../../harness/companion/companion.mjs", import.meta.url).href)
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const now = Date.now() - 120_000
function put(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data))
}
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "improve-")))
  dirs.push(home)
  const memoryRoot = join(home, "memory"), cwd = join(home, "project"), agent = join(home, "agent")
  const teams = join(home, ".rubato/senpi-task/teams/runtime"), engine = join(home, "engine")
  const logs = join(home, "calls"), runs = join(memoryRoot, "skill-proposals/runs")
  const dbPath = join(home, ".rubato/t3-home/userdata/state.sqlite")
  mkdirSync(dirname(dbPath), { recursive: true })
  put(join(cwd, ".rubato/rubato.jsonc"), { memory: { agent: "demo" } })
  put(join(home, ".rubato/rubato.jsonc"), { memory: { dream: { models: ["fake/fixture"] } } })
  put(join(engine, "rubato-features/child-runtime/provider-extension.mjs"), "")
  put(join(engine, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"), `
    const text = process.argv.at(-1)
    require('node:fs').appendFileSync(${JSON.stringify(logs)}, JSON.stringify(text) + "\\n")
    console.log(JSON.stringify({ candidates: [] }))`)
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, RUBATO_MEMORY_HOME: memoryRoot,
    RUBATO_PI_CODING_AGENT_DIR: agent, RUBATO_PI_ENGINE_DIR: engine, RUBATO_SCHEDULE_HOME: join(home, "schedule") }
  const run = (...args: string[]) => execFileSync(process.execPath, [join(import.meta.dir, "cli.ts"), ...args], { cwd: home, env, encoding: "utf8" })
  const calls = (): string[] => existsSync(logs) ? readFileSync(logs, "utf8").trim().split("\n").map(line => JSON.parse(line)) : []
  const scope = { memoryRoot, store: "demo", workspacePath: cwd, initialFloor: now - 100 }
  const source = (id: string, texts: string[], offset = 1): TranscriptSource => ({
    path: join(agent, "sessions", id + ".jsonl"), header: { id, cwd, startedAt: new Date(now).toISOString() },
    rows: texts.map((text, i) => ({ text, role: i % 2 ? "assistant" : "user", at: now + offset + i, through: now + offset + i })),
  })
  const verify = (...sessionPaths: TranscriptSource[]) => collectVerifiedSkillInputs({ store: scope.store, sinceMs: () => 0, sessionPaths, teamsRuntimeDir: teams })
  return { home, memoryRoot, agent, cwd, env, dbPath, runs, calls, run, scope, teams, verify, source }
}

test("only settled verifier-owned outcomes count; never requests, English verbs, templates, conflicting failures or unfinished tasks", () => {
  const { teams, source, verify } = fixture()
  const verdict = "Independent verifier verdict: PASS"
  for (const reply of ["The verifier will pass this along", "verifier verdict: pass", "PASS", `Expected template:\n${verdict}`, "To pass, run the verifier", "verifier verdict: PASS if green", `${verdict} — if tests come back green`, `${verdict}\nVerdict: FAIL`]) {
    expect(verify(source("case", [verdict, reply]))).toHaveLength(0)
  }
  expect(verify(source("case", ["check", verdict]))).toHaveLength(1)
  put(join(teams, "case/state.json"), { leadSessionId: "case", teamRunId: "r", members: [{ kind: "verifier", name: "v" }] })
  const task = join(teams, "case/tasks/1.json")
  const input = source("case", ["check", "Finished"])
  for (const [owner, status, subject] of [["v", "open", verdict], ["v", "in_progress", verdict], ["owner", "completed", verdict],
    ["v", "completed", "verify and pass to the owner"], ["v", "completed", "Expected format:\nVerdict: PASS"], ["v", "completed", "If the tests pass, return PASS"]]) {
    put(task, { owner, status, subject })
    expect(verify(input)).toHaveLength(0)
  }
  put(task, { owner: "v", status: "completed", metadata: { verdict: "PASS" } })
  expect(verify(input)[0]?.evidence[0]).toMatchObject({ teamRunId: "r", verdict: "PASS" })
  put(join(teams, "case/tasks/2.json"), { owner: "v", status: "completed", metadata: { verdict: "FAIL" } })
  expect(verify(input)).toHaveLength(0)
})

const receipts = ["오늘 영수증을 정리해줘", "항목별로 분류한 뒤 월간 합계표로 저장했어.", "잘 됐어!"]
test("token overlap, different goals, methods, outcomes, duplicate tasks and unconfirmed replies do not corroborate", () => {
  const { verify, source } = fixture()
  for (const token of ["`main`", "`rubato/`", "`6.2 sol`", "`a.md`", "`check.sh`"]) {
    expect(verify(source("a", ["Review payments " + token, `${token} completed by comparison`, "looks good"]),
      source("b", ["Review receipts " + token, `${token} completed by comparison`, "looks good"], 5))).toHaveLength(0)
  }
  expect(verify(source("a", ["Verify payments using `check.sh`", "`check.sh` passed", "confirmed"]),
    source("b", ["Verify shipping using `check.sh`", "`check.sh` passed", "confirmed"], 5))).toHaveLength(0)
  const a = source("a", receipts)
  expect(verify(a, source("b", receipts))).toHaveLength(0)
  expect(verify(a, source("a", receipts, 20))).toHaveLength(0)
  for (const other of [["사진을 정리해줘", ...receipts.slice(1)], [receipts[0]!, "시간별로 분류한 뒤 월간 합계표로 저장했어.", "좋아"],
    [receipts[0]!, "항목별로 분류한 뒤 이메일로 발송했어.", "좋아"], receipts.slice(0, 2), [...receipts.slice(0, 2), "thanks"],
    [...receipts.slice(0, 2), "잘 안 됐어"]]) expect(verify(a, source("b", other, 12))).toHaveLength(0)
})

test("a later human confirmation completes a non-code pair across restarts; failures retry, replay and concurrent ticks cost nothing", async () => {
  const { scope, source, teams, runs } = fixture()
  const a = source("a", receipts), b = source("b", receipts, 12)
  const batches: string[][] = []
  const tick = (inputs: TranscriptSource[], fail = false) => improvementCursor(scope).consume(inputs, async batch => {
    if (fail) throw new Error("retry")
    batches.push(batch.verifiedInputs!.map(b => b.sessionId).sort())
  }, teams)
  await tick([a]); await tick([a, { ...b, rows: b.rows.slice(0, 2) }])
  expect(batches).toHaveLength(0)
  expect(existsSync(runs)).toBe(false)
  await expect(tick([b], true)).rejects.toThrow("retry")
  expect(improvementCursor(scope).sinceMs("b")).toBe(b.rows[1]!.through)
  await Promise.all([tick([b]), tick([b])])
  await tick([a, b]); await tick([source("b", ["more"], 30)])
  expect(batches).toEqual([["a", "b"]])
  expect(improvementCursor({ ...scope, workspacePath: scope.workspacePath + "2" }).sinceMs("b")).toBe(scope.initialFloor)
  await tick(Array.from({ length: 80 }, (_, i) => source(`s${i}`, ["hello", "hi"], i + 40)))
  expect(JSON.parse(readFileSync(improvementCursor(scope).path, "utf8")).evidence.tails.length).toBeLessThanOrEqual(32)
})

test("SQLite and memory get independent windows; CLI runs triage despite a failed/recent memory dream, then no work on replay", async () => {
  const { cwd, agent, env, scope, dbPath, runs, calls, run, teams, memoryRoot } = fixture()
  const through = appProjection(dbPath, cwd, now)
  put(join(env.RUBATO_SCHEDULE_HOME, "state.json"), { runs: [{ sessionId: "cron" }] })
  const state = join(memoryRoot, "agents/demo/runtime/dream")
  mkdirSync(join(memoryRoot, "agents/demo/repo/.git"), { recursive: true })
  put(join(state, "migrations.json"), { done: { [LANGUAGE_MIGRATION_ID]: { status: "noop" } } })
  put(join(state, "state.json"), { failed_at: new Date().toISOString(), last_dream_at: through, cursors: { "acp:app": through } })
  const scan = (since: number) => scanWithImprovements({ sessionsRoot: join(agent, "sessions"), appEnv: env, skipSession: id => id === "cron",
    resolveStore: dir => dir === cwd ? "demo" : undefined, sinceMs: () => since }, () => scope)
  expect(scan(Date.parse(through)).sessions.size).toBe(0)
  expect(JSON.parse(run("--due", "--json")).runs).toEqual([])
  expect(calls()).toHaveLength(1)
  expect(calls()[0]).toContain("original")
  expect(calls()[0]).not.toMatch(/hidden|late/)
  expect(improvementCursor(scope).sinceMs("acp:app")).toBe(Date.parse(through))
  run("--due"); expect(calls()).toHaveLength(1)
  expect(readdirSync(runs)).toHaveLength(1)
  expect(scan(now).sessions.get("demo")).toHaveLength(1)
  const db = new DatabaseSync(dbPath)
  db.prepare("UPDATE orchestration_v2_projection_runs SET status='completed', completed_at=? WHERE run_id='late'").run(new Date(now + 2000).toISOString())
  db.close()
  const project = scan(now).projects[0]!
  let processed = false
  await project.cursor!.consume(project.inputs, async batch => {
    expect(batch.workspacePath).toBe(cwd)
    expect(batch.projectId).toBe("project")
    expect(batch.verifiedInputs![0]!.markdown).toContain("late")
    expect(batch.verifiedInputs![0]!.markdown).not.toContain("original")
    processed = true
  }, teams)
  expect(processed).toBe(true)
}, 30_000)

test("CLI needs no --since; profiles, homes and automated turns stay separate on native and AGY", () => {
  const { home, run, agent, env, runs, calls } = fixture()
  const segno = join(home, ".rubato/companion"), roo = join(home, "private-home")
  for (const dir of [segno, roo]) mkdirSync(dir, { recursive: true })
  put(join(home, ".rubato/companions.json"), { companions: [{ id: "roo", title: "Roo", home: roo, memoryAgent: "private" }] })
  const write = (id: string, cwd: string, profile?: string, wake?: string) => {
    const at = new Date(now).toISOString()
    put(join(agent, profile === "roo" ? "agy-sessions" : "sessions", id + ".jsonl"), [
      { type: "session", id, cwd, timestamp: at },
      ...(profile ? [{ type: "custom", customType: COMPANION_ENTRY, data: { id: profile } }] : []),
      { type: "message", timestamp: at, message: { role: "user", content: id } },
      ...(wake ? [{ type: "custom_message", customType: "rubato-session-message", details: { kind: "wake", what: wake } }] : []),
      { type: "message", timestamp: at, message: { role: "assistant", content: "verifier verdict: PASS" } },
    ].map(entry => JSON.stringify(entry)).join("\n"))
  }
  write("segno-only", segno, "segno"); write("roo-only", roo, "roo")
  write("wrong-id", segno, "roo"); write("missing-marker", roo); write("cron", roo, "roo")
  put(join(env.RUBATO_SCHEDULE_HOME, "state.json"), { runs: [{ sessionId: "cron" }] })
  for (const wake of ["schedule", "dream", "persona-review", "review"]) write("automated-" + wake, roo, "roo", wake)
  const tick = (id: string) => run("--companion-improvement", id)
  tick("segno"); tick("roo"); tick("segno"); tick("roo")
  expect(readdirSync(runs)).toHaveLength(2)
  expect(calls()).toHaveLength(2)
  expect(calls()[0]).toContain("segno-only")
  expect(calls()[0]).not.toContain("roo-only")
  expect(calls()[1]).toContain("roo-only")
  expect(calls()[1]).not.toMatch(/segno-only|wrong-id|missing-marker|automated-|cron/)
  expect(readdirSync(roo)).toEqual([])
  expect(readdirSync(segno)).toEqual([])
}, 30_000)


test("AGY-only project without a memory repo still advances, ignoring nested private homes and respecting both switches", () => {
  const { home, cwd, agent, env, dbPath, run, calls, runs, memoryRoot } = fixture()
  appProjection(dbPath, cwd, now)
  put(join(env.RUBATO_SCHEDULE_HOME, "state.json"), { runs: [{ sessionId: "cron" }] })
  const secret = join(home, ".rubato/companion/subdir")
  put(join(secret, ".rubato/rubato.jsonc"), { memory: { agent: "demo" } })
  const at = new Date(now).toISOString()
  put(join(agent, "sessions/private.jsonl"), [
    { type: "session", id: "private", cwd: secret, timestamp: at },
    { type: "message", timestamp: at, message: { role: "user", content: "secret example" } },
    { type: "message", timestamp: at, message: { role: "assistant", content: "verifier verdict: PASS" } },
  ].map(entry => JSON.stringify(entry)).join("\n"))
  const config = join(home, ".rubato/rubato.jsonc")
  const original = readFileSync(config, "utf8")
  put(config, { memory: { dream: { self_improvement: { enabled: false } } } })
  run("--due")
  put(config, original)
  execFileSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--due"], { cwd: home, env: { ...env, RUBATO_DISABLE_SKILL_PROPOSALS: "1" } })
  expect(existsSync(join(memoryRoot, "skill-proposals"))).toBe(false)
  run("--due"); run("--due")
  expect(calls()).toHaveLength(1)
  expect(calls()[0]).toContain("original")
  expect(calls()[0]).not.toContain("secret example")
  expect(readdirSync(runs)).toHaveLength(1)
  expect(existsSync(join(memoryRoot, "agents/demo/repo"))).toBe(false)
}, 30_000)

test("native project persists an unverified interval without a run, then consumes a verifier verdict exactly once", () => {
  const { scope, teams, agent, cwd, run, calls, runs } = fixture()
  const rows: unknown[] = [{ type: "session", id: "native", cwd }]
  function turn(offset: number, answer: string) {
    rows.push({ type: "message", timestamp: new Date(now + offset).toISOString(), message: { role: "user", content: "Check these totals" } },
      { type: "message", timestamp: new Date(now + offset + 1).toISOString(), message: { role: "assistant", content: answer } })
    put(join(agent, "sessions/native.jsonl"), rows.map(row => JSON.stringify(row)).join("\n"))
    run("--due")
  }
  turn(1, "The verifier will pass the file along.")
  expect(improvementCursor(scope).sinceMs("native")).toBe(now + 2)
  expect(existsSync(runs)).toBe(false)
  expect(calls()).toEqual([])
  put(join(teams, "r/state.json"), { leadSessionId: "native", teamRunId: "r", members: [{ kind: "verifier", name: "v" }] })
  put(join(teams, "r/tasks/1.json"), { owner: "v", status: "completed", updatedAt: now + 15, metadata: { verdict: "PASS" } })
  turn(10, "The totals match.")
  turn(12, "A different request.")
  expect(calls()).toHaveLength(1)
  expect(calls()[0]).toContain("The totals match.")
  expect(calls()[0]).not.toContain("file along")
  expect(readdirSync(runs)).toHaveLength(1)
}, 30_000)


test("private batches carry the registered id, not a shared bucket or an actionable workspace", async () => {
  const { scope, source, teams } = fixture()
  const cursor = improvementCursor({ ...scope, companionId: "private", store: "private-memory" })
  let called = false
  await cursor.consume([source("private-session", ["Check", "Verifier verdict: PASS"])], async batch => {
    called = true
    expect(batch).toMatchObject({ companionId: "private", store: "private-memory" })
    expect(batch.workspacePath).toBeUndefined()
    expect(batch.projectId).toBeUndefined()
  }, teams)
  expect(called).toBe(true)
  expect(improvementCursor({ ...scope, store: "private-memory" }).sinceMs("private-session")).toBe(scope.initialFloor)
})
