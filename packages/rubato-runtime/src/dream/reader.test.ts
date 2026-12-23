import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { journalRoots } from "../../../../harness/companion/dream/journal.mjs"
import { appProjection } from "./reader-fixture"
import { pickSessions } from "./runner"
import { collectVerifiedSkillInputs, discoverAllSessionFiles } from "./skill-evidence"
import { sameFolder, scanStoreSessions, scheduledSessionIds } from "./stores"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const now = Date.now() - 60_000
const time = (offset: number) => new Date(now + offset).toISOString()
const message = (role: string, content: string, offset: number, extra = {}) =>
  ({ type: "message", timestamp: time(offset), message: { role, content, ...extra } })
const wake = (what: string) => ({ type: "custom_message", customType: "rubato-session-message", details: { kind: "wake", what } })

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "dream-reader-"))
  dirs.push(home)
  const cwd = join(home, "project")
  const env = { HOME: home, RUBATO_MEMORY_HOME: join(home, "memory"), RUBATO_PI_CODING_AGENT_DIR: join(home, "agent"),
    RUBATO_SCHEDULE_HOME: join(home, "schedule"), PATH: process.env.PATH }
  const roots = journalRoots(env.RUBATO_PI_CODING_AGENT_DIR)
  const dbPath = join(home, ".rubato/t3-home/userdata/state.sqlite")
  const profile = { id: "private", home: join(home, "companion") }
  for (const dir of [...roots, profile.home, join(cwd, ".rubato"), join(home, ".rubato/t3-home/userdata"),
    join(env.RUBATO_MEMORY_HOME, "agents/demo/repo/.git"), env.RUBATO_SCHEDULE_HOME]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(cwd, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { agent: "demo" } }))
  writeFileSync(join(env.RUBATO_SCHEDULE_HOME, "state.json"), JSON.stringify({ runs: [{ sessionId: "cron" }] }))
  const skipSession = (id: string) => scheduledSessionIds(env).has(id)
  const scan = (since = now, store = "demo", appEnv: NodeJS.ProcessEnv = env) => scanStoreSessions({
    sessionsRoot: roots[0]!, legacyRoots: roots.slice(1), appEnv, sinceMs: () => since,
    resolveStore: dir => dir === cwd ? store : undefined, skipSession, skipFolder: dir => sameFolder(dir, profile.home),
  }).sessions.get(store) ?? []
  const write = (root: number, id: string, body: unknown[], dir = cwd) => {
    const path = join(roots[root]!, id + ".jsonl")
    writeFileSync(path, [{ type: "session", id, cwd: dir }, ...body].map(row => JSON.stringify(row)).join("\n"))
    return path
  }
  return { home, env, cwd, dbPath, roots, profile, scan, write, skipSession }
}

test("real app SQLite: read-only, provider switch, bounded increments, only completed human runs reach project and evidence", () => {
  const { dbPath, cwd, env, home, write, scan } = fixture()
  appProjection(dbPath, cwd, now)
  write(2, "app", [])
  const before = readFileSync(dbPath)
  expect(scan(now, "demo", { ...env, RUBATO_T3_STATE_DB: "" })).toHaveLength(0)
  const inputs = scan()
  expect(inputs).toHaveLength(1)
  const [read] = pickSessions(inputs, () => now, 5000)
  expect(read!.userTurns).toEqual([{ text: "original", at: time(-100) }])
  expect(read!.markdown).not.toMatch(/hidden|late/)
  const verified = collectVerifiedSkillInputs({ sessionPaths: inputs.map(s => s.source!), store: "demo", sinceMs: () => now, teamsRuntimeDir: home })
  expect(verified.map(s => s.markdown)).toEqual([read!.markdown])
  const status = JSON.parse(execFileSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--json"], { cwd, env, encoding: "utf8" }))
  expect(status.stores[0]).toMatchObject({ store: "demo", newSessions: 1 })
  expect(readFileSync(dbPath).equals(before)).toBe(true)
  const cursor = Date.parse(read!.lastAt!)
  expect(scan(cursor)).toHaveLength(0)
  const db = new DatabaseSync(dbPath)
  db.prepare("UPDATE orchestration_v2_projection_runs SET status='completed', completed_at=? WHERE run_id='late'").run(time(2000))
  db.close()
  const [late] = pickSessions(scan(cursor, "shared.demo"), () => cursor, 5000)
  expect(late!.userTurns.map(t => t.text)).toEqual(["late"])
  expect(late!.lastAt).toBe(time(2000))
  expect(scan(Date.parse(late!.lastAt!))).toHaveLength(0)
})

test("native and legacy journals share branch, automation, original words and cursor rules; no bridge state or private marker leaks", () => {
  const { write, scan } = fixture()
  write(0, "native", [
    { ...message("user", "provider", 1, { rubatoAppText: "내 말" }), id: "u", parentId: null },
    { ...message("assistant", "discarded", 6), id: "old", parentId: "u" },
    { type: "custom", id: "fork", parentId: "u" },
    { ...message("assistant", "settled", 3, { timestamp: now - 1000 }), id: "live", parentId: "fork" },
  ])
  write(1, "agy", [message("user", "agy", 2)])
  write(2, "bridge", [message("user", "legacy", 2)])
  write(2, "header-only", [])
  write(2, "cron", [message("user", "scheduled", 1)])
  write(0, "private", [{ type: "custom", customType: "rubato.companion", data: {} }, message("user", "private", 1)])
  write(0, "automated", [wake("schedule"), message("assistant", "scheduled", 2), wake("self-summary"), message("assistant", "summary", 3),
    message("user", "generated", 5, { rubatoOrigin: "dream" }), message("assistant", "dream", 6)])
  const picked = pickSessions(scan(), () => now, 5000)
  expect(picked.map(s => s.header.id).sort()).toEqual(["agy", "bridge", "native"])
  const next = pickSessions(scan(now + 2), () => now + 2, 5000)
  expect(next).toHaveLength(1)
  expect(next[0]!.markdown).toContain("settled")
  expect(picked.find(s => s.header.id === "native")!.userTurns[0]!.text).toBe("내 말")
  expect(scan(now + 3)).toHaveLength(0)
})

test("companion evidence requires both the persisted id and the real registered home, even for AGY", () => {
  const { home, profile, cwd, roots, write, skipSession } = fixture()
  const alias = join(home, "alias")
  symlinkSync(profile.home, alias, "junction")
  const mark = { type: "custom", customType: "rubato.companion", data: { id: profile.id } }
  const talk = message("user", "대화", 1)
  write(0, "native", [mark, talk], alias)
  write(2, "agy", [mark, talk], profile.home)
  write(2, "wrong-home", [mark, talk], cwd)
  write(2, "helper", [talk], profile.home)
  write(2, "cron", [mark, talk], profile.home)
  write(2, "wrong-id", [{ ...mark, data: {} }, talk], profile.home)
  write(2, "header", [mark], profile.home)
  write(2, "review", [mark, wake("persona-review"), message("assistant", "secret", 2)], profile.home)
  const files = (since: number) => discoverAllSessionFiles({ profile, sessionsRoots: roots, sinceMs: () => since, skipSession })
  expect(files(now).map(row => row.sessionId).sort()).toEqual(["agy", "native"])
  expect(files(now + 1)).toHaveLength(0)
})


test("older app projection: the sole AGY driver qualifies, mixed drivers without a run identity do not", () => {
  const { dbPath, cwd, scan } = fixture()
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, driver TEXT);
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, run_id TEXT, ordinal INTEGER, status TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, message_id TEXT, run_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('old', 'p', 'Old', '${time(0)}', NULL, '{}');
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('old', 'antigravity');
    INSERT INTO orchestration_v2_projection_runs VALUES ('old', 'r', 1, 'completed', '${time(5)}', '{}');
    INSERT INTO orchestration_v2_projection_messages VALUES ('old', 'input', 'r', 'user', 0, '${time(1)}', '${time(1)}', '{"text":"legacy"}');`)
  db.prepare("INSERT INTO projection_projects VALUES ('p', ?)").run(cwd)
  expect(scan().map(row => row.id)).toEqual(["acp:old"])
  db.exec("INSERT INTO orchestration_v2_projection_provider_threads VALUES ('old', 'rubato-pi')")
  expect(scan()).toHaveLength(0)
  db.close()
})
