import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DEFAULT_DREAM_MODELS } from "@rubato/config-core"
import { DEFAULT_DREAM_CANDIDATES, dreamLadder, resolveDefaultDreamModels } from "./ladder"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function dreamStatus(userConfig: string | undefined, stores: readonly string[] = [], setup?: (home: string) => void): unknown {
  const home = mkdtempSync(join(tmpdir(), "dream-cli-test-"))
  dirs.push(home)
  mkdirSync(join(home, ".rubato", "memory"), { recursive: true })
  for (const store of stores) mkdirSync(join(home, ".rubato", "memory", "agents", store, "repo", ".git"), { recursive: true })
  if (userConfig !== undefined) writeFileSync(join(home, ".rubato", "rubato.jsonc"), userConfig)
  setup?.(home)
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    RUBATO_MEMORY_HOME: join(home, ".rubato", "memory"),
    RUBATO_PI_CODING_AGENT_DIR: join(home, "agent"),
  }
  const out = execFileSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--json"], { cwd: home, env, encoding: "utf8" })
  return JSON.parse(out)
}

describe("rubato dream --json status", () => {
  test("counts unread conversation, not newer metadata, and shows a failed store as not due", () => {
    const status = dreamStatus(undefined, ["demo"], home => {
      const project = join(home, "demo")
      mkdirSync(join(project, ".rubato"), { recursive: true })
      writeFileSync(join(project, ".rubato/rubato.jsonc"), JSON.stringify({ memory: { agent: "demo" } }))
      const sessions = join(home, "agent/sessions")
      mkdirSync(sessions, { recursive: true })
      const read = new Date(Date.now() - 86_400_000 * 2).toISOString()
      for (const id of ["finished", "unread"]) {
        const entries = [
          { type: "session", id, cwd: project },
          { type: "message", timestamp: read, message: { role: "user", content: "read" } },
          { type: "custom", customType: "context-mode", timestamp: new Date().toISOString() },
          ...(id === "unread" ? [{ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: "new reply" } }] : []),
        ]
        writeFileSync(join(sessions, `${id}.jsonl`), entries.map(entry => JSON.stringify(entry)).join("\n"))
      }
      const state = join(home, ".rubato/memory/agents/demo/runtime/dream")
      mkdirSync(state, { recursive: true })
      writeFileSync(join(state, "state.json"), JSON.stringify({ last_dream_at: read, failed_at: new Date().toISOString(), cursors: { finished: read, unread: read } }))
    }) as { stores: { newSessions: number; due: boolean }[] }
    expect(status.stores[0]).toMatchObject({ newSessions: 1, due: false })
  })
  test("#given no dream models in the config #when status is read #then the default ladder is reported as models", () => {
    expect(dreamStatus(undefined)).toEqual({
      models: dreamLadder(DEFAULT_DREAM_MODELS),
      stores: [],
    })
  })

  test("an empty Dream ladder also follows defaults with no connected providers", () => {
    const config = JSON.stringify({ memory: { dream: { models: [] } } })
    expect(dreamStatus(config)).toEqual(dreamStatus(undefined))
  })

  test("#given memory.dream.models in the user config #when status is read #then that ladder is reported in order", () => {
    const config = JSON.stringify({ memory: { dream: { models: ["xai/grok-4.7", { model: "anthropic/claude-haiku-5-5", reasoning: "off" }] } } })
    expect(dreamStatus(config)).toEqual({
      models: [{ model: "xai/grok-4.7" }, { model: "anthropic/claude-haiku-5-5", thinking: "off" }],
      stores: [],
    })
  })
})

describe("rubato dream store switch", () => {
  test("#given stores the config does not name #when status is read #then they dream; only false turns one off", () => {
    const config = JSON.stringify({ memory: { dream: { stores: { quiet: { enabled: false }, listed: { enabled: true } } } } })
    const status = dreamStatus(config, ["fresh", "listed", "quiet"]) as { stores: { store: string; enabled: boolean }[] }
    expect(Object.fromEntries(status.stores.map((entry) => [entry.store, entry.enabled]))).toEqual({ fresh: true, listed: true, quiet: false })
  })
})

describe("rubato dream and the companion's store", () => {
  // The companion dreams its own store (harness/companion/dream). Its store is whatever its folder
  // resolves to, the way its sessions bind (memory.agent in <home>/.rubato/companion/.rubato/rubato.jsonc).
  function companionFolder(home: string, agent: string): string {
    const folder = join(home, ".rubato", "companion")
    mkdirSync(join(folder, ".rubato"), { recursive: true })
    writeFileSync(join(folder, ".rubato", "rubato.jsonc"), JSON.stringify({ memory: { agent } }))
    return folder
  }
  function cli(home: string, args: readonly string[]) {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      // A root of its own, so this copy may write (live-guard.ts) and the live store is never near.
      RUBATO_MEMORY_HOME: join(home, "memory"),
      RUBATO_PI_CODING_AGENT_DIR: join(home, "agent"),
    }
    return spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), ...args], { cwd: home, env, encoding: "utf8" })
  }
  function storesHome(stores: readonly string[]): string {
    const home = mkdtempSync(join(tmpdir(), "dream-cli-companion-"))
    dirs.push(home)
    for (const store of stores) mkdirSync(join(home, "memory", "agents", store, "repo", ".git"), { recursive: true })
    return home
  }
  const listed = (home: string) =>
    (JSON.parse(cli(home, ["--json"]).stdout) as { stores: { store: string }[] }).stores.map((entry) => entry.store)

  test("#given the companion's folder binds a store #when status is read #then that store is not this dream's and every other store stays", () => {
    const home = storesHome(["segno", "rubato", "fresh"])
    expect(listed(home)).toEqual(["fresh", "rubato", "segno"])
    companionFolder(home, "segno")
    expect(listed(home)).toEqual(["fresh", "rubato"])
  })

  test("#given the companion's store is named #when a dream is asked for it #then it refuses and runs nothing", () => {
    const home = storesHome(["segno"])
    companionFolder(home, "segno")
    const result = cli(home, ["segno"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("the companion dreams it itself")
    expect(existsSync(join(home, "memory", "agents", "segno", "runtime", "dream", "runs"))).toBe(false)
  })

  test("#given an additional registered companion #when the coding dream scans #then its store and conversations are excluded", () => {
    const home = storesHome(["segno", "other", "ordinary"])
    companionFolder(home, "segno")
    const privateHome = join(home, "original-repo")
    mkdirSync(join(privateHome, ".rubato"), { recursive: true })
    writeFileSync(join(privateHome, ".rubato", "rubato.jsonc"), JSON.stringify({ memory: { agent: "other" } }))
    writeFileSync(join(home, ".rubato", "companions.json"), JSON.stringify({ companions: [
      { id: "other", title: "Other", home: privateHome, memoryAgent: "other" },
    ] }))
    mkdirSync(join(home, "agent", "sessions"), { recursive: true })
    writeFileSync(join(home, "agent", "sessions", "other.jsonl"), [
      { type: "session", version: 3, id: "other-session", timestamp: new Date().toISOString(), cwd: privateHome },
      { type: "custom", customType: "rubato.companion", data: { id: "other" } },
      { type: "message", message: { role: "user", content: "private companion record", timestamp: Date.now() } },
    ].map(line => JSON.stringify(line)).join("\n") + "\n")
    expect(listed(home)).toEqual(["ordinary"])
    const result = cli(home, ["other"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("the companion dreams it itself")
    expect(existsSync(join(home, "memory", "agents", "other", "runtime", "dream", "runs"))).toBe(false)
  })
})

function koreanStore(memory: string, store: string): string {
  const repo = join(memory, "agents", store, "repo")
  mkdirSync(join(repo, "decisions"), { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo })
  writeFileSync(join(repo, "decisions", "cache.md"), "## 결론\n- 접두는 고정한다.\n\n## 증상\n캐시가 깨졌다\n")
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], { cwd: repo })
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], { cwd: repo })
  return repo
}

function dreamDue(env: NodeJS.ProcessEnv, cwd: string) {
  return spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--due"], { cwd, env, encoding: "utf8", timeout: 120_000 })
}

const migrationRuns = (memory: string, store: string) => {
  const runs = join(memory, "agents", store, "runtime", "dream", "runs")
  return existsSync(runs) ? readdirSync(runs).filter((name) => name.startsWith("migrate-")) : []
}

describe("rubato dream --due and the live memory root", () => {
  // 2026-10-03: a verifier's scratch copy ran `dream --due` against the live ~/.rubato/memory.
  test("#given this copy is not the installed Rubato and no memory root is named #when --due runs #then it writes nothing under the default root, even when that root is named explicitly", () => {
    const home = mkdtempSync(join(tmpdir(), "dream-cli-test-"))
    dirs.push(home)
    const memory = join(home, ".rubato", "memory")
    koreanStore(memory, "demo")
    for (const env of [{ PATH: process.env.PATH, HOME: home }, { PATH: process.env.PATH, HOME: home, RUBATO_MEMORY_HOME: memory }]) {
      const result = dreamDue(env, home)
      expect(result.status).toBe(0)
      expect(result.stderr).toContain("nothing ran")
    }
    expect(existsSync(join(memory, "agents", "demo", "runtime"))).toBe(false)
  })
})

/**
 * An engine stand-in at RUBATO_PI_ENGINE_DIR: `fake/translator` translates this test's one record,
 * any other model fails. The dream CLI launches it exactly as it launches the real engine.
 */
function fakeEngine(home: string): string {
  const root = join(home, "engine")
  const cli = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js")
  mkdirSync(join(cli, ".."), { recursive: true })
  mkdirSync(join(root, "rubato-features", "child-runtime"), { recursive: true })
  writeFileSync(join(root, "rubato-features", "child-runtime", "provider-extension.mjs"), "")
  writeFileSync(cli, `
const { readFileSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const model = process.argv[process.argv.indexOf("--model") + 1]
if (model !== "fake/translator") { console.error("no such model: " + model); process.exit(1) }
const batch = JSON.parse(readFileSync(process.env.MIGRATE_BATCH, "utf8"))
for (const file of batch.files) {
  const path = join(process.env.MEMORY_DIR, file)
  writeFileSync(path, readFileSync(path, "utf8").replace("## 결론", "## Conclusion").replace("- 접두는 고정한다.", "- The prefix stays fixed.").replace("## 증상", "## Symptom"))
}
console.log("MIGRATE_DONE " + batch.files.length)
`)
  return root
}

function otherMachine(models: readonly string[]) {
  const home = mkdtempSync(join(tmpdir(), "dream-cli-test-"))
  dirs.push(home)
  const memory = join(home, "other-machine-memory")
  koreanStore(memory, "demo")
  koreanStore(memory, "quiet")
  mkdirSync(join(home, ".rubato"), { recursive: true })
  writeFileSync(join(home, ".rubato", "rubato.jsonc"), JSON.stringify({ memory: { dream: { models, stores: { quiet: { enabled: false } } } } }))
  const env = {
    PATH: process.env.PATH, HOME: home, RUBATO_MEMORY_HOME: memory,
    RUBATO_PI_CODING_AGENT_DIR: join(home, "agent"), RUBATO_PI_ENGINE_DIR: fakeEngine(home),
  }
  const record = join(memory, "agents", "demo", "repo", "decisions", "cache.md")
  return { home, memory, env, record }
}

describe("rubato dream --due and the English migration (a simulated other machine)", () => {
  test("#given a store with Korean records and no new sessions #when --due runs #then it migrates once, the disabled store is left alone, and a revert sticks", () => {
    const { home, memory, env, record } = otherMachine(["fake/translator"])

    expect(dreamDue(env, home).status).toBe(0)
    const runs = migrationRuns(memory, "demo")
    expect(runs).toHaveLength(1)
    expect(readFileSync(record, "utf8")).toBe("## Conclusion\n- The prefix stays fixed.\n\n## Symptom\n캐시가 깨졌다\n")
    expect(migrationRuns(memory, "quiet")).toEqual([])

    expect(dreamDue(env, home).status).toBe(0)
    expect(migrationRuns(memory, "demo")).toHaveLength(1)

    const revert = spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--revert", "demo", runs[0]!], { cwd: home, env, encoding: "utf8" })
    expect(revert.status).toBe(0)
    expect(readFileSync(record, "utf8")).toContain("## 증상")
    expect(dreamDue(env, home).status).toBe(0)
    expect(migrationRuns(memory, "demo")).toHaveLength(1)
  }, 180_000)

  test("#given no model can do it #when --due runs #then nothing lands and the next --due waits for the retry gap", () => {
    const { home, memory, env, record } = otherMachine(["nowhere/none"])
    expect(dreamDue(env, home).status).toBe(1)
    const runs = migrationRuns(memory, "demo")
    expect(runs).toHaveLength(1)
    const run = JSON.parse(readFileSync(join(memory, "agents", "demo", "runtime", "dream", "runs", runs[0]!, "run.json"), "utf8"))
    expect(run).toMatchObject({ kind: "language-migration", status: "failed" })
    expect(readFileSync(record, "utf8")).toContain("## 증상")
    expect(dreamDue(env, home).status).toBe(0)
    expect(migrationRuns(memory, "demo")).toHaveLength(1)
  }, 180_000)
})

describe("dreamLadder", () => {
  test("#given bare ids, pairs, repeats and a name without a provider #when laddered #then order holds and only launchable, first-seen rungs stay", () => {
    expect(dreamLadder([
      "b-ai/deepseek-v4.1-flash",
      { model: "xai/grok-4.7", reasoning: "high" },
      "grok",
      { model: "b-ai/deepseek-v4.1-flash", reasoning: "low" },
    ])).toEqual([
      { model: "b-ai/deepseek-v4.1-flash" },
      { model: "xai/grok-4.7", thinking: "high" },
    ])
  })
})

describe("rubato dream and the shared user store", () => {
  test("#given the shared user store on disk #when status is read #then it is not listed as a project store", () => {
    const status = dreamStatus(undefined, ["proj", "user.shared"]) as { stores: { store: string }[] }
    expect(status.stores.map((entry) => entry.store)).toEqual(["proj"])
  })

  test("#given nothing new for any store or the user #when --due runs #then it ends without starting a model", () => {
    const home = mkdtempSync(join(tmpdir(), "dream-cli-test-"))
    dirs.push(home)
    // A memory root of its own: the default root belongs to the installed Rubato only (live-guard.ts).
    mkdirSync(join(home, "memory", "agents", "user.shared", "repo", ".git"), { recursive: true })
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, RUBATO_MEMORY_HOME: join(home, "memory"), RUBATO_PI_CODING_AGENT_DIR: join(home, "agent") }
    const out = execFileSync(process.execPath, [join(import.meta.dir, "cli.ts"), "--due", "--json"], { cwd: home, env, encoding: "utf8" })
    expect(JSON.parse(out)).toEqual({ runs: [] })
  })
})

describe("resolveDefaultDreamModels and connected-only dream defaults", () => {
  test("#given connected providers with b-ai disabled and no anthropic #when dream status is read #then only enabled connected models appear", () => {
    const status = dreamStatus(
      JSON.stringify({ providers: { disabled: ["b-ai"] } }),
      [],
      (home) => {
        mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true })
        writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
          "b-ai": { type: "api_key", key: "bk" },
          xai: { type: "oauth", access: "xa", refresh: "xr" },
          "openai-codex": { type: "oauth", access: "oa", refresh: "or" },
        }))
      },
    ) as { models: { model: string; thinking?: string }[] }
    expect(status.models).toEqual(resolveDefaultDreamModels({ connected: new Set(["openai-codex", "xai"]) }))
    expect(status.models.some((m) => m.model.startsWith("b-ai/"))).toBe(false)
    expect(status.models.some((m) => m.model.startsWith("anthropic/"))).toBe(false)
  })

  test("#given cursor alongside codex vs solo #when resolving defaults #then cursor stays standaloneOnly", () => {
    expect(resolveDefaultDreamModels({ connected: new Set(["openai-codex", "cursor"]) })).toEqual([
      { model: "openai-codex/gpt-6.2-sol", thinking: "medium" },
    ])
    expect(resolveDefaultDreamModels({ connected: new Set(["cursor"]) })).toEqual([
      { model: "cursor/grok-4.7", thinking: "low" },
    ])
  })

  test("connected defaults honor subscription-first Dream priority and each approved effort", () => {
    const connected = new Set(DEFAULT_DREAM_CANDIDATES.map((candidate) => candidate.provider))
    const ladder = resolveDefaultDreamModels({ connected })
    expect(ladder.map(({ model }) => model.split("/")[0])).toEqual([
      "openai-codex", "agy", "anthropic", "b-ai", "opengateway", "xai", "google", "google-vertex", "opencode", "nanogpt",
    ])
    expect(ladder.map(({ thinking }) => thinking)).toEqual(["medium", "medium", "off", "medium", "low", "medium", "medium", "medium", undefined, "low"])
  })

  test("the fallback ladder does not reintroduce disabled providers", () => {
    const status = dreamStatus(JSON.stringify({ providers: { disabled: ["openai-codex", "agy"] } })) as { models: { model: string }[] }
    expect(status.models.map(({ model }) => model)).toEqual(
      DEFAULT_DREAM_MODELS.map(({ model }) => model).filter((model) => !/^(openai-codex|agy)\//.test(model)),
    )
  })

  test("a Senpi model override runs in its stated order even with connected defaults", () => {
    const override = ["google/gemini-4-hydrogen", "openai-codex/gpt-6.2-sol"]
    const status = dreamStatus(
      JSON.stringify({ "[senpi]": { memory: { dream: { models: override } } } }),
      [],
      (home) => {
        mkdirSync(join(home, ".rubato-pi", "agent"), { recursive: true })
        writeFileSync(join(home, ".rubato-pi", "agent", "auth.json"), JSON.stringify({
          "openai-codex": { type: "oauth", access: "oa" },
        }))
      },
    ) as { models: { model: string; thinking?: string }[] }
    expect(status.models).toEqual(dreamLadder(override))
  })
})
