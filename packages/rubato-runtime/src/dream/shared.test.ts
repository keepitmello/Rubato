import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { buildIdentityPaths, GitMemoryRepo } from "@rubato/memory-core"
import { addTombstones } from "../user-memory/ledger"
import { readInputsLedger } from "../user-memory/observations"
import { userStore } from "../user-memory/store"
import { runAuthorityDream } from "./authority"
import { LANGUAGE_MIGRATION_ID, migrationsPath } from "./migrate-language"
import { appProjection } from "./reader-fixture"
import { readDreamState } from "./runner"
import type { DreamPage } from "./shared"

const wire = await import(new URL("../../../../harness/msearch/src/authority.mjs", import.meta.url).href)
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// No network/provider. Both CLIs and git are real. Only the model and the desktop
// ferrying the encrypted requests between the two isolated homes are fixtures.
function device(mode: "client" | "host", key: string, id: string) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "shared-dream-")))
  roots.push(home)
  const root = join(home, "memory")
  const cwd = join(home, "linked")
  const grant = { key, id, projects: [{ cwd, store: "demo" }] }
  put(join(cwd, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { agent: "former" } }))
  put(join(home, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { dream: { models: ["fake/fixture"] } } }))
  wire.writePrivate(join(wire.shareDir(root), "authority.json"), { version: 1, mode, grants: [grant] })
  const engine = join(home, "engine")
  put(join(engine, "rubato-features/child-runtime/provider-extension.mjs"), "")
  put(join(engine, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"), `
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs")
const { join } = require("node:path")
const { MEMORY_DIR, INPUTS_DIR, OUT_DIR } = process.env
if (INPUTS_DIR) {
  const input = readFileSync(join(INPUTS_DIR, "observations.md"), "utf8")
  if (!input.includes("Use metric") || !input.includes("Metrum") || input.includes("orchid")) process.exit(2)
  mkdirSync(join(MEMORY_DIR, "preferences"), { recursive: true })
  writeFileSync(join(MEMORY_DIR, "preferences/units.md"), "---\\ndescription: Use metric\\n---\\n\\n## Conclusion\\n- Use metric\\n")
  writeFileSync(join(OUT_DIR, "report.md"), "## Summary\\nUse metric\\n")
} else if (process.argv.at(-1).includes("## Verified sessions")) {
  console.log(JSON.stringify({ candidates: [] }))
} else if (process.argv.at(-1).startsWith("# Candidate")) {
  if (!process.argv.at(-1).includes("Existing cache")) process.exit(3)
  console.log("WRITE decisions/cache.md\\nREASON: changed\\n---\\ndescription: Cache\\n---\\n\\n## Conclusion\\n- Keep the cache small.")
} else {
  console.log(JSON.stringify({ project: [{ question: "Cache", answer: "Keep the cache small" }],
    user: [{ claim: "Use metric", quote: "metric please" }, { claim: "orchid", quote: "orchid" }] }))
}
`)
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: root, RUBATO_PI_ENGINE_DIR: engine, RUBATO_DREAM_NO_SEARCH: "1",
    RUBATO_PI_CODING_AGENT_DIR: join(home, "agent"), RUBATO_DISABLE_SKILL_PROPOSALS: "1",
  }
  return { home, root, cwd, grant, env }
}

function pair() {
  const id = randomUUID()
  const key = randomBytes(32).toString("hex")
  const client = device("client", key, id)
  const host = device("host", key, id)
  const mailbox = wire.mailbox(client.root, id)
  mkdirSync(mailbox, { recursive: true })
  const sent: { store: string | null; operation: Record<string, unknown> }[] = []
  async function relay<T>(work: Promise<T>, disconnected = false): Promise<T> {
    let done = false
    const finish = () => { done = true }
    work.then(finish, finish)
    while (!done) {
      for (const name of readdirSync(mailbox).filter(name => name.endsWith(".request"))) {
        const packet = JSON.parse(readFileSync(join(mailbox, name), "utf8"))
        const reply = join(mailbox, `${packet.id}.reply`)
        if (existsSync(reply)) continue
        const request = wire.unseal(client.grant, packet, "request")
        sent.push(request)
        const response = disconnected ? { error: "Shared memory is unavailable" } : execute(request)
        wire.writePrivate(reply, wire.seal(client.grant, packet.id, "response", response))
      }
      await delay(10)
    }
    return work
  }
  function execute(request: unknown) {
    const response = spawnSync(process.execPath, [join(import.meta.dir, "../user-memory/cli.ts"), "authority"], {
      cwd: host.home, env: host.env, input: JSON.stringify(request), encoding: "utf8", timeout: 20_000,
    })
    if (response.status !== 0) throw new Error(response.stderr)
    return { value: JSON.parse(response.stdout) }
  }
  async function cli(...args: string[]) {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "--json", ...args], {
      cwd: client.home, env: client.env, stdout: "pipe", stderr: "pipe",
    })
    const stdout = await new Response(proc.stdout).text()
    return { code: await proc.exited, stderr: await new Response(proc.stderr).text(), data: stdout && JSON.parse(stdout) }
  }
  return { client, host, relay, sent, cli }
}

test("a completed private interval can trigger triage only on its authority, with improvements enabled", async () => {
  const { COMPANION_ENTRY } = await import(new URL("../../../../harness/companion/companion.mjs", import.meta.url).href)
  const { host, client } = pair()
  const now = Date.now()
  const at = new Date(now).toISOString()
  for (const machine of [host, client]) {
    const cwd = join(machine.home, ".rubato/companion")
    mkdirSync(cwd, { recursive: true })
    const id = "private-session"
    put(join(machine.env.RUBATO_PI_CODING_AGENT_DIR, "sessions", `${id}.jsonl`), [
      { type: "session", id, cwd, timestamp: at },
      { type: "custom", customType: COMPANION_ENTRY, data: { id: "segno" } },
      { type: "message", timestamp: at, message: { role: "user", content: "Verify the report." } },
      { type: "message", timestamp: at, message: { role: "assistant", content: "The report is ready." } },
    ].map(entry => JSON.stringify(entry)).join("\n"))
    const team = join(machine.home, ".rubato/senpi-task/teams/runtime/check")
    put(join(team, "state.json"), JSON.stringify({ teamRunId: "check", leadSessionId: id,
      members: [{ kind: "verifier", name: "reviewer", status: "completed" }] }))
    put(join(team, "tasks/1.json"), JSON.stringify({ owner: "reviewer", status: "completed", subject: "Independent verifier verdict: PASS" }))
    const run = (since: number, disabled = "0") => {
      const result = spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--companion-improvement", "segno", "--since", new Date(since).toISOString()], {
        cwd: machine.home, env: { ...machine.env, RUBATO_DISABLE_SKILL_PROPOSALS: disabled }, encoding: "utf8",
      })
      expect(result.status, result.stderr).toBe(0)
    }
    const runs = join(machine.root, "skill-proposals/runs")
    run(now - 1000, "1")
    run(now + 1000)
    const config = join(machine.home, ".rubato/rubato.jsonc")
    const original = readFileSync(config, "utf8")
    put(config, JSON.stringify({ memory: { dream: { self_improvement: { enabled: false } } } }))
    run(now - 1000)
    expect(existsSync(runs)).toBe(false)
    put(config, original)
    run(now - 1000)
    expect(existsSync(runs)).toBe(machine === host)
    run(now - 1000)
    if (machine === host) expect(readdirSync(runs)).toHaveLength(1)
    else expect(existsSync(join(machine.root, "skill-proposals"))).toBe(false)
    expect(existsSync(userStore(machine.root).paths.repo)).toBe(false)
  }
}, 60_000)

test("scheduled capture stays private, retries a disconnect, and reaches the same guarded user curator as companion vocabulary", async () => {
  const { client, host, relay, sent, cli } = pair()
  const at = new Date(Date.now() - 120_000).toISOString()
  const session = (cwd: string, name: string, text: string, folder = "sessions") => put(join(client.home, "agent", folder, `${name}.jsonl`), [
    JSON.stringify({ type: "session", id: name, cwd, timestamp: at }),
    JSON.stringify({ type: "message", timestamp: at, message: { role: "user", content: text } }),
  ].join("\n"))
  session(client.cwd, "session-private", "metric please; orchid; PRIVATE-TRANSCRIPT")
  session(join(client.home, ".rubato/companion"), "companion", "PRIVATE-JOURNAL")
  session(client.cwd, "agy-private", "PRIVATE-AGY", "agy-bridge-sessions")
  const appDir = join(client.home, ".rubato/t3-home/userdata")
  mkdirSync(appDir, { recursive: true })
  const appAt = appProjection(join(appDir, "state.sqlite"), client.cwd, Date.parse(at))
  put(join(client.home, ".rubato/schedule/state.json"), JSON.stringify({ runs: [{ sessionId: "cron" }] }))
  session(join(client.home, ".rubato/companion"), "agy-companion", "PRIVATE-AGY-JOURNAL", "agy-bridge-sessions")
  put(join(client.root, "self/repo/user.md"), "PRIVATE-PROFILE")
  put(join(client.root, "agents/user.shared/runtime/dictation-corrections.jsonl"), "PRIVATE-CORRECTIONS")
  const prior = buildIdentityPaths(client.root, "former")
  await new GitMemoryRepo({ dir: prior.repo, agentId: "former" }).init()
  const sameName = buildIdentityPaths(client.root, "demo")
  await new GitMemoryRepo({ dir: sameName.repo, agentId: "demo" }).init()
  put(join(client.home, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { dream: { models: ["fake/fixture"], stores: { demo: { enabled: false } } } } }))
  const stores = (await cli()).data.stores
  expect(stores.map((item: {store: string}) => item.store)).toEqual(["demo", "shared.demo"])
  expect(stores[1]).toMatchObject({ newSessions: 3, due: true, migrationDue: false })
  expect((await cli("--forget", "shared.demo")).code).toBe(2)
  const disconnected = await relay(cli("--due"), true)
  expect(disconnected.code).toBe(1)
  expect(disconnected.data.runs.map((run: {status: string}) => run.status)).toEqual(["failed", "failed"])
  const scratch = buildIdentityPaths(join(client.root, "shared-dream"), "shared.demo")
  expect((await readDreamState(scratch)).cursors).toBeUndefined()
  expect(existsSync(join(prior.runtime, "dream"))).toBe(false)
  expect(existsSync(userStore(client.root).paths.repo)).toBe(false)
  expect(existsSync(scratch.repo)).toBe(false)

  const { forwardDictationTerms } = await import(new URL("../../../../harness/companion/dream/dream.mjs", import.meta.url).href)
  const terms = join(client.home, "dictation-terms.jsonl")
  const typedTurns = ["PRIVATE-JOURNAL Metrum"]
  put(terms, JSON.stringify({ term: "Metrum", quote: typedTurns[0] }))
  const forward = async (): Promise<number> => forwardDictationTerms(terms, { env: client.env, runId: "private-run", typedTurns })
  await expect(relay(forward(), true)).rejects.toThrow("unavailable")
  expect(existsSync(join(userStore(client.root).paths.runtime, "inbox"))).toBe(false)
  expect(await relay(forward())).toBe(1)

  const project = buildIdentityPaths(host.root, "demo")
  const user = userStore(host.root)
  await addTombstones(user, [{ at: new Date().toISOString(), what: "old flower", terms: ["orchid"] }])
  const path = join(project.repo, "decisions/cache.md")
  put(path, "---\ndescription: Cache\n---\n\n## Conclusion\n- Existing cache\n")
  const connected = await relay(cli("--due"))
  expect(connected.data.runs.map((run: {status: string}) => run.status)).toEqual(["merged", "queued"])
  expect(readFileSync(path, "utf8")).toContain("Keep the cache small")
  expect((await readDreamState(scratch)).cursors?.["session-private"]).toBe(at)
  expect((await readDreamState(scratch)).cursors?.["agy-private"]).toBe(at)
  expect((await readDreamState(scratch)).cursors?.["acp:app"]).toBe(appAt)
  expect(readFileSync(join(scratch.runtime, "dream/runs", connected.data.runs[0].runId, "out/report.md"), "utf8")).toContain("decisions/cache.md")
  expect(existsSync(scratch.repo)).toBe(false)
  expect(existsSync(join(sameName.repo, "decisions/cache.md"))).toBe(false)
  expect(JSON.stringify(sent)).not.toMatch(/PRIVATE-|session-private|private-run|\.jsonl|acp:app|독립 검증자|state\.sqlite/)
  expect(sent.map(item => item.store)).toEqual(["demo", null, null, null, "demo", "demo", null])
  const deadline = Date.now() + 15_000
  while (!(await readInputsLedger(user)).lastRunId && Date.now() < deadline) await delay(50)
  expect((await readInputsLedger(user)).lastStatus).toBe("merged")
  expect(readFileSync(join(user.paths.repo, "preferences/units.md"), "utf8")).toContain("Use metric")
  expect(existsSync(userStore(client.root).paths.repo)).toBe(false)
  // A local project with the same slug still works while the host is unreachable.
  const localFolder = join(client.home, "unlinked")
  put(join(localFolder, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { agent: "demo" } }))
  session(localFolder, "local-only", "PRIVATE-UNLINKED")
  put(migrationsPath(sameName), JSON.stringify({ done: { [LANGUAGE_MIGRATION_ID]: { status: "noop" } } }))
  put(join(sameName.repo, "decisions/cache.md"), "---\ndescription: Cache\n---\n\n## Conclusion\n- Existing cache\n")
  put(path, "Host edit after the shared dream")
  sent.length = 0
  const local = await relay(cli("demo"), true)
  expect(local.data.runs[0]).toMatchObject({ store: "demo", status: "merged" })
  expect(readFileSync(join(sameName.repo, "decisions/cache.md"), "utf8")).toContain("Keep the cache small")
  expect(readFileSync(path, "utf8")).toBe("Host edit after the shared dream")
  expect(sent.map(item => item.operation)).toEqual([{ op: "dream-user", force: false }])
}, 45_000)

test("host rejects ungranted, stale, read-only and escaping changes without exposing other stores or committing partial edits", async () => {
  const { host } = pair()
  const paths = buildIdentityPaths(host.root, "demo")
  const context = { op: "dream-context", offset: 0 }
  const call = (operation: object) => runAuthorityDream(host.root, "demo", operation)
  await expect(runAuthorityDream(host.root, null, context)).rejects.toThrow("grant")
  await expect(runAuthorityDream(host.root, "user.shared", context)).rejects.toThrow("grant")
  put(join(paths.repo, "decisions/old.md"), "---\nread_only: true\n---\n\n## Conclusion\n- Protected\n")
  put(join(paths.repo, "system/private.md"), "PRIVATE-LEGACY")
  put(join(paths.repo, "reference/.token.md"), "PRIVATE-TOKEN")
  put(join(host.root, "agents/private/repo/decisions/other.md"), "PRIVATE-OTHER")
  if (process.platform !== "win32") symlinkSync(join(paths.repo, "system"), join(paths.repo, "decisions/link"))
  const page = await call(context) as DreamPage
  expect(page.records.map(file => file.path)).toEqual(["decisions/old.md"])
  expect(JSON.stringify(page)).not.toContain("PRIVATE-")
  const content = "---\ndescription: New\n---\n\n## Conclusion\n- New\n"
  const patch = (path: string) => ({ op: "dream-land", base: page.base, observations: [], edits: [
    { path: "decisions/first.md", content }, { path, content },
  ] })
  await expect(call(patch("decisions/old.md"))).rejects.toThrow("refused")
  await expect(call(patch("decisions/../../other.md"))).rejects.toThrow()
  if (process.platform !== "win32") await expect(call(patch("decisions/link/private.md"))).rejects.toThrow()
  expect(existsSync(join(paths.repo, "decisions/first.md"))).toBe(false)
  put(join(paths.repo, "decisions/new.md"), "Newer host edit")
  await expect(call(patch("decisions/new.md"))).rejects.toThrow("changed")
  expect(readFileSync(join(paths.repo, "decisions/new.md"), "utf8")).toBe("Newer host edit")
  expect(readFileSync(join(paths.repo, "system/private.md"), "utf8")).toBe("PRIVATE-LEGACY")
}, 20_000)
