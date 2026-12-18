import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GitMemoryRepo, USER_STORE_ID, buildIdentityPaths, parseMemoryFile, userStorePaths } from "@rubato/memory-core"

import { rmSyncEfaultTolerant } from "../components/memory/teardown.test-support"
import {
  runAuthorityOperation,
  type AuthorityListScopesResponse,
  type AuthoritySearchResponse,
  type AuthorityWriteResponse,
} from "./authority"
import type { MemoryReadResultPayload } from "../components/memory/shared-authority"

setDefaultTimeout(20_000)

const roots: string[] = []
const savedEnv: Record<string, string | undefined> = {}

function isolateSearchEnv() {
  for (const key of ["OPENAI_API_KEY", "RUBATO_AI_GATEWAY_URL", "MSEARCH_ROUTE", "MSEARCH_RERANK", "RUBATO_CONFIG_PATH"]) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key]
  }
  delete process.env.OPENAI_API_KEY
  process.env.RUBATO_AI_GATEWAY_URL = "off"
  process.env.MSEARCH_RERANK = "0"
}

afterEach(() => {
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
  for (const root of roots.splice(0)) {
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function createHostFixture() {
  isolateSearchEnv()
  const root = mkdtempSync(join(tmpdir(), "rubato-authority-host-"))
  roots.push(root)
  const memoryRoot = join(root, "memory")
  mkdirSync(join(memoryRoot, "agents"), { recursive: true })
  process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")
  return { root, memoryRoot }
}

async function seedStoreFile(memoryRoot: string, storeId: string, relPath: string, description: string, body: string) {
  const res = (await runAuthorityOperation(
    memoryRoot,
    storeId === USER_STORE_ID ? null : storeId,
    {
      op: "memory",
      command: "create",
      scope: storeId === USER_STORE_ID ? "user" : "project",
      reason: `seed ${relPath}`,
      file_path: relPath,
      description,
      file_text: body,
      sessionId: "seed-session",
    },
  )) as AuthorityWriteResponse
  return res
}

function seedBackgroundNotes(memoryRoot: string, storeId: string, count = 40) {
  const dir = join(buildIdentityPaths(memoryRoot, storeId).repo, "notes")
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < count; i += 1) {
    writeFileSync(
      join(dir, `bg-${i}.md`),
      `---\ndescription: Background note ${i}\n---\n# Background ${i}\n\n- ordinary unrelated record ${i}\n`,
      "utf8",
    )
  }
}

describe("runAuthorityOperation", () => {
  test("#given granted project store #when memory, patch, search, and read run #then real tools operate on host stores with sanitized returns and no cross-project leak", async () => {
    const { memoryRoot } = createHostFixture()

    // Seed an unrelated host project store that must NEVER leak to proj-a.
    await seedStoreFile(
      memoryRoot,
      "secret-other",
      "decisions/cobalt-secret.md",
      "Cobalt token secret architecture",
      "- cobalt-token-9182 belongs exclusively to secret-other",
    )
    // Create project record and user record through runAuthorityOperation.
    const createdProj = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "memory",
      command: "create",
      scope: "project",
      reason: "Record cobalt cache decision",
      file_path: "decisions/cobalt-cache.md",
      description: "Cobalt token 9182 cache key strategy",
      file_text: "- cobalt-token-9182 key uses prompt hash",
      sessionId: "sess-client-1",
    })) as AuthorityWriteResponse
    expect(createdProj.message).toMatch(/committed/)
    expect(createdProj.message).not.toContain(memoryRoot)
    expect(createdProj.commit?.sha).toMatch(/^[0-9a-f]{7,}$/)
    expect(createdProj.commit?.affectedPaths).toEqual(["decisions/cobalt-cache.md"])

    const createdUser = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "memory",
      command: "create",
      scope: "user",
      reason: "Record user preference",
      file_path: "prefs/cobalt-style.md",
      description: "Cobalt token 9182 response style preference",
      file_text: "- user prefers concise cobalt-token-9182 summaries",
      sessionId: "sess-client-1",
    })) as AuthorityWriteResponse
    expect(createdUser.message).toMatch(/committed/)
    expect(createdUser.message).not.toContain(memoryRoot)

    // Patch project file via op: 'patch'.
    const patched = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "patch",
      scope: "project",
      reason: "Refine cobalt cache key",
      input: [
        "*** Begin Patch",
        "*** Update File: decisions/cobalt-cache.md",
        "@@",
        "-- cobalt-token-9182 key uses prompt hash",
        "+- cobalt-token-9182 key uses prompt hash plus model id",
        "*** End Patch",
      ].join("\n"),
      sessionId: "sess-client-2",
    })) as AuthorityWriteResponse
    expect(patched.message).toMatch(/memory_apply_patch committed/)
    expect(patched.commit?.affectedPaths).toEqual(["decisions/cobalt-cache.md"])

    // Verify real git commits + session trailers on host.
    const projPaths = buildIdentityPaths(memoryRoot, "proj-a")
    const projLog = await new GitMemoryRepo({ dir: projPaths.repo, agentId: "proj-a" }).log({ limit: 2 })
    expect(projLog[0]?.subject).toBe("Refine cobalt cache key")
    expect(projLog[0]?.trailers["Rubato-Session"]).toBe("sess-client-2")
    expect(parseMemoryFile(readFileSync(join(projPaths.repo, "decisions/cobalt-cache.md"), "utf8")).body.trim())
      .toBe("- cobalt-token-9182 key uses prompt hash plus model id")

    // Realistic corpus size so shared term across 3 notes stays distinctive in BM25 IDF.
    seedBackgroundNotes(memoryRoot, "proj-a", 45)

    // Search with scope='all' MUST return only proj-a and user.shared, NEVER secret-other.
    const searchAll = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "search",
      query: "cobalt token 9182",
      scope: "all",
      limit: 10,
    })) as AuthoritySearchResponse
    const paths = searchAll.items.map((item) => item.rel_path)
    expect(paths).toContain("proj-a/repo/decisions/cobalt-cache.md")
    expect(paths).toContain("user.shared/repo/prefs/cobalt-style.md")
    expect(paths.some((p) => p.startsWith("secret-other/"))).toBe(false)
    expect(searchAll.text).not.toContain("secret-other")
    expect(searchAll.text).not.toContain(memoryRoot)

    // listScopes must ONLY expose granted stores.
    const listed = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "search",
      listScopes: true,
    })) as AuthorityListScopesResponse
    expect(listed.scopes).toEqual(["proj-a", USER_STORE_ID])
    expect(listed.current).toBe("proj-a")

    // Deliberate read of matched project and user files.
    const readProj = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "read",
      path: "proj-a/repo/decisions/cobalt-cache.md",
      sessionId: "sess-client-2",
    })) as MemoryReadResultPayload
    expect(readProj.path).toBe("proj-a/repo/decisions/cobalt-cache.md")
    expect(readProj.scope).toBe("project")
    expect(readProj.content).toContain("prompt hash plus model id")
    expect(readProj.content).not.toContain(memoryRoot)

    const readUser = (await runAuthorityOperation(memoryRoot, "proj-a", {
      op: "read",
      path: "user.shared/repo/prefs/cobalt-style.md",
      offset: 1,
      limit: 2,
    })) as MemoryReadResultPayload
    expect(readUser.path).toBe("user.shared/repo/prefs/cobalt-style.md")
    expect(readUser.scope).toBe("user")
    expect(readUser.limit).toBeLessThanOrEqual(2)

    // Host open-log recorded the deliberate read.
    const openLog = readFileSync(join(memoryRoot, "msearch-state", "open-log.jsonl"), "utf8")
    expect(openLog).toContain("proj-a/repo/decisions/cobalt-cache.md")
  })

  test("#given store=null (user-only) #when operations run #then user.shared works and all project stores are denied", async () => {
    const { memoryRoot } = createHostFixture()
    await seedStoreFile(memoryRoot, "proj-a", "decisions/alpha.md", "Alpha secret", "- alpha-zebra-marker")
    await seedStoreFile(memoryRoot, USER_STORE_ID, "prefs/u.md", "User note", "- alpha-zebra-marker user pref")

    // Search with scope='all' returns ONLY user.shared.
    const res = (await runAuthorityOperation(memoryRoot, null, {
      op: "search",
      query: "alpha-zebra-marker",
      scope: "all",
    })) as AuthoritySearchResponse
    expect(res.items.map((i) => i.rel_path)).toEqual(["user.shared/repo/prefs/u.md"])

    // User write + patch succeed.
    const patched = (await runAuthorityOperation(memoryRoot, null, {
      op: "patch",
      scope: "user",
      reason: "Update user pref",
      input: [
        "*** Begin Patch",
        "*** Update File: prefs/u.md",
        "@@",
        "-- alpha-zebra-marker user pref",
        "+- alpha-zebra-marker updated user pref",
        "*** End Patch",
      ].join("\n"),
    })) as AuthorityWriteResponse
    expect(patched.message).toMatch(/committed/)

    // Project writes and reads are rejected.
    await expect(runAuthorityOperation(memoryRoot, null, {
      op: "memory",
      command: "create",
      scope: "project",
      reason: "Denied",
      file_path: "x.md",
      description: "x",
      file_text: "x",
    })).rejects.toThrow(/memory is off/)

    await expect(runAuthorityOperation(memoryRoot, null, {
      op: "read",
      path: "proj-a/repo/decisions/alpha.md",
    })).rejects.toThrow(/access denied/)
  })

  test("#given hostile paths, symlinks, foreign scopes, or invalid ops #then runAuthorityOperation rejects every boundary violation", async () => {
    const { root, memoryRoot } = createHostFixture()
    await seedStoreFile(memoryRoot, "proj-a", "ok.md", "Ok", "- ok")
    await seedStoreFile(memoryRoot, "proj-b", "secret.md", "Secret", "- top secret")

    // Create a symlink inside proj-a/repo pointing outside the repo.
    const outsideSecret = join(root, "outside-secret.txt")
    writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE", "utf8")
    const projRepo = buildIdentityPaths(memoryRoot, "proj-a").repo
    symlinkSync(outsideSecret, join(projRepo, "escape.md"))

    // Create sharing/authority.json to verify it cannot be read.
    mkdirSync(join(memoryRoot, "sharing"), { recursive: true })
    writeFileSync(join(memoryRoot, "sharing", "authority.json"), '{"key":"secret"}', "utf8")

    // Foreign store in search scopeId
    await expect(runAuthorityOperation(memoryRoot, "proj-a", {
      op: "search",
      query: "secret",
      scopeId: "proj-b",
    })).rejects.toThrow(/access denied/)

    // Foreign store in read
    await expect(runAuthorityOperation(memoryRoot, "proj-a", {
      op: "read",
      path: "proj-b/repo/secret.md",
    })).rejects.toThrow(/access denied/)

    // Path traversal, absolute path, .git, sharing, symlink escape in read
    for (const badPath of [
      "../proj-b/repo/secret.md",
      "proj-a/repo/../../proj-b/repo/secret.md",
      "proj-a/repo/.git/HEAD",
      "sharing/authority.json",
      "proj-a/store.json",
      join(projRepo, "ok.md"),
      "proj-a/repo/escape.md",
    ]) {
      await expect(runAuthorityOperation(memoryRoot, "proj-a", {
        op: "read",
        path: badPath,
      })).rejects.toThrow(/access denied|invalid memory path/)
    }

    // Absolute path and traversal in memory and patch
    await expect(runAuthorityOperation(memoryRoot, "proj-a", {
      op: "memory",
      command: "create",
      reason: "bad",
      file_path: "/etc/passwd",
      description: "bad",
      file_text: "bad",
    })).rejects.toThrow(/access denied/)

    await expect(runAuthorityOperation(memoryRoot, "proj-a", {
      op: "patch",
      reason: "bad patch",
      input: "*** Begin Patch\n*** Add File: ../escape.md\n+boom\n*** End Patch",
    })).rejects.toThrow(/access denied/)

    // Invalid op and invalid store
    await expect(runAuthorityOperation(memoryRoot, "proj-a", { op: "exec", cmd: "whoami" })).rejects.toThrow(/unsupported operation/)
    await expect(runAuthorityOperation(memoryRoot, "../evil", { op: "search", query: "x" })).rejects.toThrow(/invalid authorized store/)
    await expect(runAuthorityOperation(memoryRoot, USER_STORE_ID, { op: "search", query: "x" })).rejects.toThrow(/invalid authorized store/)
  })
})
