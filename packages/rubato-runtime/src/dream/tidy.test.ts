import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "@rubato/memory-core"

import type { SpawnJob } from "./job"
import { recordAges } from "./signals"
import { parseVerdicts, runForgetting } from "./tidy"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const NOW = Date.parse("2026-12-01T00:00:00Z")
const old = "2026-08-01T00:00:00Z"

function git(cwd: string, args: string[], date?: string): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...(date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
  })
}

const rec = (name: string, extra = "") => `---\ndescription: ${name}\n${extra}---\n\n## Conclusion\n- ${name}.\n`

function store() {
  const root = mkdtempSync(join(tmpdir(), "tidy-test-"))
  dirs.push(root)
  const paths = buildIdentityPaths(root, "demo")
  mkdirSync(join(paths.repo, "decisions"), { recursive: true })
  git(paths.repo, ["init", "-q", "-b", "main"])
  for (const name of ["trap", "plan", "vague", "pinned"]) writeFileSync(join(paths.repo, "decisions", `${name}.md`), rec(name, name === "pinned" ? "read_only: true\n" : ""))
  git(paths.repo, ["add", "-A"])
  git(paths.repo, ["commit", "-q", "-m", "old records"], old)
  // A maintenance rewrite later does not make a record recent.
  writeFileSync(join(paths.repo, "decisions", "vague.md"), rec("vague, tightened"))
  git(paths.repo, ["commit", "-qam", "dream: tighten", "-m", "Rubato-No-Bump-Age: true"])
  writeFileSync(join(paths.repo, "decisions", "fresh.md"), rec("fresh"))
  git(paths.repo, ["add", "-A"])
  git(paths.repo, ["commit", "-q", "-m", "new record"])
  return { root, paths }
}

const offered: string[] = []
const fakeJob: SpawnJob = async ({ args }) => {
  const message = args.at(-1)!
  const paths = [...message.matchAll(/^## (decisions\/\S+\.md)$/gm)].map((match) => match[1]!)
  offered.push(...paths)
  return { code: 0, stdout: paths.map((path) => path.includes("trap") ? `${path}: KEEP — a session would re-propose the rejected design`
    : path.includes("plan") ? `${path}: DELETE — status of finished work` : `${path}: ARCHIVE — no decision it changes`).join("\n") }
}

const run = (paths: ReturnType<typeof store>["paths"], trial: boolean, archiveOnly = false) => runForgetting({
  archiveOnly,
  store: "demo", paths, ladder: [{ model: "small/model" }], launch: { command: "unused", prefixArgs: [] }, systemPrompt: "p",
  env: { ...process.env, MSEARCH_STATE_DIR: join(paths.root, "no-logs") }, trial, now: () => NOW, spawnJob: fakeJob,
})

describe("forgetting", () => {
  test("#given the daily run #then a DELETE verdict archives instead, so every retirement can be restored", async () => {
    const { paths } = store()
    const record = await run(paths, false, true)
    expect(record.status).toBe("merged")
    expect(existsSync(join(paths.repo, "archive", "decisions", "plan.md"))).toBe(true)
    expect(existsSync(join(paths.repo, "decisions", "plan.md"))).toBe(false)
  })

  test("#given verdict lines with decoration #then each offered path gets its verdict; a missing one is an error", () => {
    expect(parseVerdicts("- `decisions/a.md`: ARCHIVE — x\ndecisions/b.md: KEEP - y", ["decisions/a.md", "decisions/b.md"])).toEqual({ value: [
      { path: "decisions/a.md", verdict: "archive", reason: "x" }, { path: "decisions/b.md", verdict: "keep", reason: "y" },
    ] })
    expect("error" in parseVerdicts("decisions/a.md: KEEP — x", ["decisions/a.md", "decisions/b.md"])).toBe(true)
  })

  test("#given a no-bump rewrite #then the record's age stays at its last content change", async () => {
    const { paths } = store()
    const { createNodeGitExec } = await import("@rubato/memory-core")
    const exec = createNodeGitExec()
    const ages = await recordAges((cwd, argv) => exec.run(argv, { cwd, timeoutMs: 10_000 }), paths.repo, "HEAD")
    expect(ages.get("decisions/vague.md")).toBe(Date.parse(old))
  })

  test("#given records unused for 60 days #when tried #then only old unpinned ones are offered and the verdicts sit on a branch", async () => {
    const { paths } = store()
    offered.length = 0
    const record = await run(paths, true)
    expect(record.status).toBe("trial")
    expect(offered.sort()).toEqual(["decisions/plan.md", "decisions/trap.md", "decisions/vague.md"])
    expect(git(paths.repo, ["ls-tree", "-r", "--name-only", record.branch!]).trim().split("\n").sort()).toEqual([
      "archive/decisions/vague.md", "decisions/fresh.md", "decisions/pinned.md", "decisions/trap.md",
    ])
    expect(existsSync(join(paths.repo, "decisions", "plan.md"))).toBe(true)
    expect(git(paths.repo, ["log", "-1", "--format=%B", record.branch!])).toContain("Rubato-No-Bump-Age: true")
  })

  test("#given a real run #then it lands, and a kept record is not asked again", async () => {
    const { paths } = store()
    const record = await run(paths, false)
    expect(record.status).toBe("merged")
    expect(readFileSync(join(paths.repo, "archive", "decisions", "vague.md"), "utf8")).toBe(rec("vague, tightened"))
    offered.length = 0
    expect((await run(paths, false)).reason).toBe("no record has gone unused that long")
    expect(offered).toEqual([])
  })
})
