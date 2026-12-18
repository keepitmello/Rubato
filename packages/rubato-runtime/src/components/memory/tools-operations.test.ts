import { describe, expect, test } from "bun:test"
import { existsSync, realpathSync } from "node:fs"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GitMemoryRepo, STORE_FILE, USER_STORE_ID, buildIdentityPaths, parseMemoryFile, userStorePaths } from "@rubato/memory-core"

import { createMemoryBinding } from "./binding"
import { createMemoryIdentityContext } from "./context"
import { createMemoryTools } from "./tools"
import { IDENTITY, boundFixture, git, roots, seedFile, textOf } from "./tools.test-support"

describe("memory tool execution", () => {
  test("#given a bound identity #when memory create executes #then the engine commits and reports the short sha", async () => {
    // given
    const fixture = await boundFixture()
    const [memoryTool] = createMemoryTools(() => fixture.context)

    // when
    const result = await memoryTool.execute("call-1", {
      command: "create",
      reason: "Track coding preferences",
      file_path: "system/human/prefs/coding.md",
      description: "The user's coding preferences.",
      file_text: "Adds type hints to all Python code.",
    })

    // then
    expect(result.isError).toBeUndefined()
    expect(textOf(result)).toMatch(/^Memory create committed locally \([0-9a-f]{7}\)\.$/)
    expect(result.details.message).toBe(textOf(result))
    const written = parseMemoryFile(await readFile(join(fixture.repo.dir, "system/human/prefs/coding.md"), "utf8"))
    expect(written.frontmatter.description).toBe("The user's coding preferences.")
    expect(written.body).toBe("Adds type hints to all Python code.")
    expect(await git(fixture.repo, ["log", "-1", "--format=%s"])).toBe("Track coding preferences")
    expect(await git(fixture.repo, ["status", "--porcelain"])).toBe("")
  }, 30_000)
  test("#given a bound identity #when the engine rejects the change #then the memory error maps to an error result", async () => {
    // given
    const fixture = await boundFixture()
    await seedFile(fixture, "reference/dup.md", "already here")
    const [memoryTool] = createMemoryTools(() => fixture.context)

    // when
    const result = await memoryTool.execute("call-1", {
      command: "create",
      reason: "Duplicate create",
      file_path: "reference/dup.md",
      description: "d",
    })

    // then
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain("memory:")
    expect(textOf(result)).toContain("block already exists")
    expect(result.details.message).toBe(textOf(result))
  }, 30_000)
  test("#given no repo exists yet #when the memory tool executes #then it lazily initializes with hooks and an empty first commit", async () => {
    // given
    const root = realpathSync.native(await mkdtemp(join(tmpdir(), "rubato-runtime-memory-lazy-init-")))
    roots.push(root)
    const identityPaths = buildIdentityPaths(root, IDENTITY)
    const binding = createMemoryBinding({ identity: IDENTITY, repoPath: identityPaths.repo, boundAt: Date.now() })
    const context = createMemoryIdentityContext({ identity: IDENTITY, identityPaths, binding })
    const [memoryTool] = createMemoryTools(() => context)

    // when
    const result = await memoryTool.execute("call-1", {
      command: "create",
      reason: "First memory",
      file_path: "system/facts.md",
      description: "qa fact",
      file_text: "senpi is a pi harness",
    })

    // then
    expect(result.isError).toBeUndefined()
    const repo = new GitMemoryRepo({ dir: identityPaths.repo, agentId: IDENTITY })
    expect(await repo.head()).not.toBeNull()
    const subjects = await git(repo, ["log", "--format=%s", "HEAD"])
    expect(subjects.split("\n")).toHaveLength(2)
    expect(subjects).toContain("First memory")
    expect(await git(repo, ["ls-tree", "-r", "--name-only", "HEAD~1"])).toBe("")
    const { existsSync } = await import("node:fs")
    expect(existsSync(join(identityPaths.repo, ".git", "hooks", "pre-commit"))).toBe(true)
    expect(existsSync(join(identityPaths.repo, ".git", "hooks", "post-commit"))).toBe(true)
  }, 30_000)
})

describe("memory tool onCommit seam", () => {
  test("#given a bound identity #when memory create commits #then onCommit receives the sha, first-line subject, and affected paths", async () => {
    // given
    const fixture = await boundFixture()
    const commits: Array<{ sha: string; subject: string; affectedPaths: readonly string[] }> = []
    const [memoryTool] = createMemoryTools(() => fixture.context, {
      onCommit: (commit) => commits.push(commit),
    })

    // when
    const result = await memoryTool.execute("call-1", {
      command: "create",
      reason: "rewrite the persona",
      file_path: "system/persona.md",
      description: "Persona",
      file_text: "v2 soul",
    })

    // then
    expect(result.isError).toBeUndefined()
    expect(commits).toEqual([{
      sha: (await fixture.repo.head()) ?? "",
      subject: "rewrite the persona",
      affectedPaths: ["system/persona.md"],
    }])
  }, 30_000)
  test("#given an engine rejection #when the tool executes #then onCommit is not called", async () => {
    // given
    const fixture = await boundFixture()
    const commits: Array<{ sha: string; subject: string; affectedPaths: readonly string[] }> = []
    const [memoryTool] = createMemoryTools(() => fixture.context, {
      onCommit: (commit) => commits.push(commit),
    })

    // when
    const result = await memoryTool.execute("call-3", {
      command: "str_replace",
      reason: "missing target",
      file_path: "system/persona.md",
      old_string: "nothing",
      new_string: "something",
    })

    // then
    expect(result.isError).toBe(true)
    expect(commits).toHaveLength(0)
  }, 30_000)
})

describe("memory tool shared user scope", () => {
  test("#given a bound project #when memory and memory_apply_patch run with scope='user' #then writes commit to user.shared without polluting store.json or project store", async () => {
    const fixture = await boundFixture()
    const [memoryTool, patchTool] = createMemoryTools(() => fixture.context)
    const memoryRoot = join(fixture.context.identityPaths.root, "..", "..")
    const userPaths = userStorePaths(memoryRoot)

    const created = await memoryTool.execute("call-u1", {
      command: "create",
      scope: "user",
      reason: "Record workspace split",
      file_path: "background/workspace-split.md",
      description: "Mac and Windows workspace split",
      file_text: "- MacBook Air stays stationary",
    })
    expect(created.isError).toBeUndefined()

    const patched = await patchTool.execute("call-u2", {
      scope: "user",
      reason: "Add WSL2 detail",
      input: [
        "*** Begin Patch",
        "*** Update File: background/workspace-split.md",
        "@@",
        "-- MacBook Air stays stationary",
        "+- MacBook Air stays stationary; active repos live in WSL2",
        "*** End Patch",
      ].join("\n"),
    })
    expect(patched.isError).toBeUndefined()

    const record = parseMemoryFile(await readFile(join(userPaths.repo, "background/workspace-split.md"), "utf8"))
    expect(record.body.trim()).toBe("- MacBook Air stays stationary; active repos live in WSL2")
    expect(existsSync(join(userPaths.root, STORE_FILE))).toBe(false)
    expect(existsSync(join(fixture.context.identityPaths.repo, "background/workspace-split.md"))).toBe(false)
  }, 30_000)

  test("#given an unbound session with memoryRoot #when memory runs with scope='user' #then it still writes to user.shared while default scope stays unbound", async () => {
    const memoryRoot = await mkdtemp(join(tmpdir(), "rubato-user-scope-unbound-"))
    roots.push(memoryRoot)
    const [memoryTool] = createMemoryTools(() => undefined, { memoryRoot })

    const projResult = await memoryTool.execute("call-p", {
      command: "create",
      reason: "Should fail",
      file_path: "decisions/nope.md",
      description: "Nope",
      file_text: "nope",
    })
    expect(projResult.isError).toBe(true)

    const userResult = await memoryTool.execute("call-u", {
      command: "create",
      scope: "user",
      reason: "Save global fact from unbound folder",
      file_path: "background/global-fact.md",
      description: "Global fact",
      file_text: "- stays global",
    })
    expect(userResult.isError).toBeUndefined()
    const userPaths = userStorePaths(memoryRoot)
    expect(existsSync(join(userPaths.repo, "background/global-fact.md"))).toBe(true)
    expect(existsSync(join(userPaths.root, STORE_FILE))).toBe(false)
    const log = await new GitMemoryRepo({ dir: userPaths.repo, agentId: USER_STORE_ID }).log({ limit: 1 })
    expect(log[0]?.subject).toBe("Save global fact from unbound folder")
  }, 30_000)
})
