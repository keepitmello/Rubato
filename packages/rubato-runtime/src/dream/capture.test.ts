import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "@rubato/memory-core"

import { batchTranscripts, keepVerbatim, parseExtraction, parseIntegration, userWords } from "./capture"
import type { SpawnJob } from "./job"
import { readDreamState, runDream } from "./runner"
import type { SessionFile } from "./stores"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" })
}

const transcript = (id: string, turns: number, words = "결과는 승인 없이 들어가야 해") =>
  `# s\n\ncwd: /p\nsession: ${id}\n${Array.from({ length: turns }, (_, i) => `\n## user · 2026-11-30T0${i % 10}:00:00Z\n\n${words} ${i}\n\n## assistant\n\nok ${i}\n`).join("")}`

describe("capture pieces", () => {
  test("#given short sessions and one long one #when batched #then short ones share a batch and the long one splits at user turns", () => {
    const batches = batchTranscripts([
      { id: "a", markdown: transcript("a", 1) },
      { id: "b", markdown: transcript("b", 1) },
      { id: "c", markdown: transcript("c", 40) },
    ], 1_000)
    expect(batches[0]).toContain("session: a")
    expect(batches[0]).toContain("session: b")
    expect(batches.length).toBeGreaterThan(2)
    for (const batch of batches.slice(1)) expect(batch.length).toBeLessThan(1_300)
    expect(batches.slice(1).join("")).toContain("결과는 승인 없이 들어가야 해 39")
  })

  test("#given an extraction with made-up quotes #then only quotes the user typed survive", () => {
    const words = new Map([["s1", userWords(transcript("s1", 1))]])
    expect(words.get("s1")).not.toContain("ok 0")
    const parsed = parseExtraction(`here: {"project":[{"question":"q","answer":"a","quotes":["결과는 승인 없이 들어가야 해 0","승인 없이 넣어"],"symptom":"ok 0","session":"s1"}],"user":[{"claim":"c","quote":"없는 말","session":"s1"}],"terms":[]}`)
    if ("error" in parsed) throw new Error(parsed.error)
    const kept = keepVerbatim(parsed.value, words)
    expect(kept.project[0]!.quotes).toEqual(["결과는 승인 없이 들어가야 해 0"])
    expect(kept.project[0]!.symptom).toBe("")
    expect(kept.user).toEqual([])
  })

  test("#given integration answers #then skip, a write and a path outside the record folders are told apart", () => {
    expect(parseIntegration("SKIP: covered")).toEqual({ value: { action: "skip", reason: "covered" } })
    expect(parseIntegration("WRITE decisions/x.md\nREASON: created — new\n---\nd\n---\n")).toEqual({ value: { action: "write", path: "decisions/x.md", reason: "created — new", content: "---\nd\n---\n" } })
    expect("error" in parseIntegration("WRITE ../code/x.md\nREASON: r\n---\n")).toBe(true)
    expect("error" in parseIntegration("WRITE system/x.md\nREASON: r\n---\n")).toBe(true)
  })
})

describe("a dream run as jobs", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "capture-test-"))
    dirs.push(root)
    const paths = buildIdentityPaths(root, "demo")
    mkdirSync(join(paths.repo, "decisions"), { recursive: true })
    git(paths.repo, "init", "-q", "-b", "main")
    writeFileSync(join(paths.repo, "decisions", "old.md"), "---\ndescription: unrelated tooling\n---\n\n## Conclusion\n- x\n")
    git(paths.repo, "add", "-A")
    git(paths.repo, "commit", "-q", "-m", "init")
    const project = join(root, "project-code")
    mkdirSync(project)
    const sessionPath = join(root, "s1.jsonl")
    writeFileSync(sessionPath, [
      { type: "session", id: "s1", cwd: project, timestamp: "2026-09-25T00:00:00.000Z" },
      { type: "message", timestamp: "2026-09-25T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "하나씩 승인하는 건 싫어" }] } },
      { type: "message", timestamp: "2026-09-25T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "알겠어, 승인 없이 넣을게." }] } },
    ].map((line) => JSON.stringify(line)).join("\n"))
    const session: SessionFile = { id: "s1", path: sessionPath, cwd: project, mtimeMs: Date.now() }
    return { root, paths, project, session }
  }

  const calls: { prompt: string; args: readonly string[]; env: NodeJS.ProcessEnv; cwd: string }[] = []
  const fakeJob = (extract: string): SpawnJob => async ({ args, env, cwd }) => {
    const prompt = readFileSync(args[args.indexOf("--system-prompt") + 1]!, "utf8")
    calls.push({ prompt, args, env, cwd })
    if (prompt === "EXTRACT") return { code: 0, stdout: extract }
    return { code: 0, stdout: "WRITE decisions/why-memory-lands-without-approval.md\nREASON: created — the user wants no per-item approval\n---\ndescription: Why memory lands without approval\n---\n\n## Conclusion\n- Land without per-item approval.\n\n## Rationale\n- User: \"하나씩 승인하는 건 싫어\"\n" }
  }
  const extraction = JSON.stringify({
    project: [{ question: "Does memory need approval?", answer: "No", quotes: ["하나씩 승인하는 건 싫어"], symptom: "", session: "s1" }],
    user: [{ claim: "Dislikes per-item approval", situation: "memory design", quote: "하나씩 승인하는 건 싫어", session: "s1" }],
    terms: [],
  })
  const run = (setupResult: ReturnType<typeof setup>, extract: string) =>
    runDream({
      store: "demo", paths: setupResult.paths, sessions: [setupResult.session], ladder: [{ model: "small/model" }],
      launch: { command: "unused", prefixArgs: [] }, systemPrompt: "unused",
      env: { ...process.env, RUBATO_DREAM_NO_SEARCH: "1", PWD: setupResult.project, OLDPWD: setupResult.project },
      projectFolders: [setupResult.project],
      jobs: { prompts: { extract: "EXTRACT", integrate: "INTEGRATE" }, spawnJob: fakeJob(extract) },
      now: () => Date.parse("2026-09-26T00:00:00.000Z"),
    })

  test("#given a session with a closed decision #then the jobs write one record, run with no tools and no project path, and pass the person's words on", async () => {
    const setupResult = setup()
    calls.length = 0
    const record = await run(setupResult, extraction)
    expect(record.reason).toBeUndefined()
    expect(record.status).toBe("merged")
    expect(readFileSync(join(setupResult.paths.repo, "decisions", "why-memory-lands-without-approval.md"), "utf8")).toContain("\"하나씩 승인하는 건 싫어\"")
    expect(calls.map((call) => call.prompt)).toEqual(["EXTRACT", "INTEGRATE"])
    for (const call of calls) {
      expect(call.args).toContain("--no-tools")
      expect(call.args).not.toContain("--tools")
      expect(call.cwd).toStartWith(join(setupResult.paths.runtime, "dream", "runs"))
      expect(Object.values(call.env).filter((value) => value?.includes(setupResult.project))).toEqual([])
    }
    const runDir = join(setupResult.paths.runtime, "dream", "runs", record.runId)
    expect(readFileSync(join(runDir, "out", "report.md"), "utf8")).toContain("- `decisions/why-memory-lands-without-approval.md`: created — the user wants no per-item approval")
    expect(JSON.parse(readFileSync(join(runDir, "user-observations.json"), "utf8"))[0].quote).toBe("하나씩 승인하는 건 싫어")
  })

  test("#given an extraction no model can answer #then nothing lands and the session stays unread", async () => {
    const setupResult = setup()
    const record = await run(setupResult, "I could not find anything.")
    expect(record.status).toBe("failed")
    expect((await readDreamState(setupResult.paths)).cursors).toBeUndefined()
  })
})
