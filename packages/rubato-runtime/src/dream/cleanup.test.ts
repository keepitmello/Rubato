import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "@rubato/memory-core"

import { cleanupReasons, landCleanup, parseCleanupAnswer, runStandardCleanup } from "./cleanup"
import { confinedEnv, type SpawnJob } from "./job"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" })
}

const walkthrough = (lines: number) => Array.from({ length: lines }, (_, i) => `- Step ${i}: \`fieldNumber${i}\` is set in \`src/x.ts\` before the call.`).join("\n")
const big = `---\ndescription: why x\n---\n\n## Conclusion\n- X holds.\n${walkthrough(120)}\n\n## Rationale\n- User: "하나씩 승인하는 건 싫어"\n\n## Symptom\n결과는 승인 없이 들어가야 해\n`
const dated = `---\ndescription: why y\n---\n\n## Conclusion\n- Y holds; it used to be Z.\n\n## Rationale\n- User: "그대로 둬"\n`
const fine = `---\ndescription: why w\n---\n\n## Conclusion\n- W holds.\n`

function store() {
  const root = mkdtempSync(join(tmpdir(), "cleanup-test-"))
  dirs.push(root)
  const paths = buildIdentityPaths(root, "demo")
  mkdirSync(join(paths.repo, "decisions"), { recursive: true })
  git(paths.repo, "init", "-q", "-b", "main")
  writeFileSync(join(paths.repo, "decisions", "big.md"), big)
  writeFileSync(join(paths.repo, "decisions", "dated.md"), dated)
  writeFileSync(join(paths.repo, "decisions", "fine.md"), fine)
  git(paths.repo, "add", "-A")
  git(paths.repo, "commit", "-q", "-m", "init")
  return { root, paths }
}

// Stands in for the model: shrinks big.md correctly, always rewords the quote in dated.md, records usage.
const offered: string[] = []
const fakeJob: SpawnJob = async ({ args, env }) => {
  const message = args.at(-1)!
  offered.push(message.split("\n")[0]!)
  const sessionDir = args[args.indexOf("--session-dir") + 1]!
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(join(sessionDir, "s.jsonl"), `${JSON.stringify({ type: "message", message: { role: "assistant", usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110 } } })}\n`)
  expect(env.PWD).not.toContain("Github-repos")
  if (message.startsWith("Path: decisions/big.md")) {
    return { code: 0, stdout: `REASON: cut the walkthrough to a pointer\n${big.replace(walkthrough(120), "- Walkthrough: see `src/x.ts`.")}` }
  }
  return { code: 0, stdout: `REASON: tightened\n${dated.replace("it used to be Z", "Z was rejected").replace("그대로 둬", "둬")}` }
}

const run = (paths: ReturnType<typeof store>["paths"], extra: Partial<Parameters<typeof runStandardCleanup>[0]> = {}) =>
  runStandardCleanup({
    store: "demo", paths, ladder: [{ model: "small/model" }], launch: { command: "unused", prefixArgs: [] },
    systemPrompt: "p", env: process.env, spawnJob: fakeJob, ...extra,
  })

describe("standard cleanup", () => {
  test("#given answers in each shape #when parsed #then KEEP, a rewrite, a fenced rewrite and junk are told apart", () => {
    expect(parseCleanupAnswer("KEEP: already fine")).toEqual({ value: { keep: true, reason: "already fine" } })
    expect(parseCleanupAnswer("REASON: r\n---\nd\n---\nx")).toEqual({ value: { keep: false, reason: "r", content: "---\nd\n---\nx\n" } })
    expect(parseCleanupAnswer("REASON: r\n```markdown\n---\nd\n---\n```\n")).toEqual({ value: { keep: false, reason: "r", content: "---\nd\n---\n" } })
    expect("error" in parseCleanupAnswer("Here is the file:\n---")).toBe(true)
  })

  test("#given records over the cap, with past answers, or fine #then only the first two are offered", () => {
    expect(cleanupReasons("decisions/big.md", big).join()).toContain("over the 5000-byte cap")
    expect(cleanupReasons("decisions/dated.md", dated)).toEqual(["past answers beside the current one"])
    expect(cleanupReasons("decisions/fine.md", fine)).toEqual([])
  })

  test("#given a cleanup run #then the good rewrite sits on a branch with a before/after pair, the bad one is left as it was after two tries, and the store is untouched", async () => {
    const { paths } = store()
    offered.length = 0
    const head = git(paths.repo, "rev-parse", "HEAD").trim()
    const record = await run(paths)
    expect(record.status).toBe("trial")
    expect(offered.sort()).toEqual(["Path: decisions/big.md", "Path: decisions/dated.md", "Path: decisions/dated.md"])
    expect([record.rewritten, record.kept, record.leftAsIs]).toEqual([1, 0, 1])
    expect(record.usage?.totalTokens).toBe(330)
    expect(git(paths.repo, "rev-parse", "HEAD").trim()).toBe(head)
    expect(git(paths.repo, "show", `${record.branch}:decisions/big.md`)).toContain("see `src/x.ts`")
    expect(git(paths.repo, "show", `${record.branch}:decisions/dated.md`)).toBe(dated)
    expect(git(paths.repo, "log", "-1", "--format=%B", record.branch!)).toContain("Rubato-No-Bump-Age: true")
    const report = readFileSync(join(paths.runtime, "dream", "runs", record.runId, "out", "report.md"), "utf8")
    expect(report).toContain("- `decisions/big.md`: rewritten — cut the walkthrough to a pointer")
    expect(report).toContain("- `decisions/dated.md`: left as it was — its rewrite failed the check twice: quoted text changed: \"그대로 둬\"")
    const review = join(paths.runtime, "dream", "runs", record.runId, "review")
    expect(readFileSync(join(review, "01-decisions__big.before.md"), "utf8")).toBe(big)
    expect(readFileSync(join(review, "01-decisions__big.after.md"), "utf8")).toContain("see `src/x.ts`")
    expect(readFileSync(join(review, "README.md"), "utf8")).toContain(`rubato dream --cleanup demo --land ${record.runId}`)
  })

  test("#given a reviewed run #when landed #then exactly that branch merges once as one revertible commit", async () => {
    const { paths } = store()
    const record = await run(paths)
    const reviewed = git(paths.repo, "show", `${record.branch}:decisions/big.md`)
    const landed = await landCleanup({ store: "demo", paths, runId: record.runId, env: process.env })
    expect(landed.status).toBe("merged")
    expect(readFileSync(join(paths.repo, "decisions", "big.md"), "utf8")).toBe(reviewed)
    expect(git(paths.repo, "log", "-1", "--format=%s")).toContain(`merge(dream): ${record.runId}`)
    await expect(landCleanup({ store: "demo", paths, runId: record.runId, env: process.env })).rejects.toThrow("is merged")
  })

  test("#given a meaning check that finds a lost trap #when landed #then that record lands as it was and the report says why", async () => {
    const { paths } = store()
    const record = await run(paths)
    const checker: SpawnJob = async ({ args }) => {
      const sessionDir = args[args.indexOf("--session-dir") + 1]!
      mkdirSync(sessionDir, { recursive: true })
      return { code: 0, stdout: "PROBLEM: the walkthrough's trap was dropped | before: \"Step 3\" | after: (dropped)" }
    }
    const landed = await landCleanup({ store: "demo", paths, runId: record.runId, env: process.env, meaning: { launch: { command: "x", prefixArgs: [] }, ladder: [{ model: "m" }], prompt: "p", spawnJob: checker } })
    expect(landed.status).toBe("noop")
    expect(readFileSync(join(paths.repo, "decisions", "big.md"), "utf8")).toBe(big)
    const report = readFileSync(join(paths.runtime, "dream", "runs", record.runId, "out", "report.md"), "utf8")
    expect(report).toContain("- `decisions/big.md`: kept as it was — meaning: the walkthrough's trap was dropped")
    expect(report).not.toContain("- `decisions/big.md`: rewritten")
  })

  test("#given the store changed a rewritten record after the run #when landed #then it refuses instead of undoing that change", async () => {
    const { paths } = store()
    const record = await run(paths)
    writeFileSync(join(paths.repo, "decisions", "big.md"), `${big}- New line from a session.\n`)
    git(paths.repo, "commit", "-qam", "session edit")
    const landed = await landCleanup({ store: "demo", paths, runId: record.runId, env: process.env })
    expect(landed.status).toBe("failed")
    expect(landed.reason).toContain("the store changed decisions/big.md since this run")
    expect(readFileSync(join(paths.repo, "decisions", "big.md"), "utf8")).toContain("New line from a session.")
  })

  test("#given a caller standing in a project #then the job's environment names no project folder", () => {
    const env = confinedEnv({ PWD: "/p/app", OLDPWD: "/p", PROJECT_DIRS: "/p/app", HOME: "/h", EDITOR_FILE: "/p/app/x.ts", PATH: "/bin" }, ["/p/app"], "/jobs/1")
    expect(env).toEqual({ HOME: "/h", PATH: "/bin", PWD: "/jobs/1" })
  })
})
