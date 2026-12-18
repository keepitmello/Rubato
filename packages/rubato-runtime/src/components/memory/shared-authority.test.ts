import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GitMemoryRepo, USER_STORE_ID, buildIdentityPaths, parseMemoryFile, userStorePaths } from "@rubato/memory-core"

import { canonicalFolder, mailbox, seal, unseal, writePrivate } from "../../../../../harness/msearch/src/authority.mjs"
import { handleMemoryMcpRequest } from "../../mcp/memory-server"
import { runAuthorityOperation } from "../../user-memory/authority"
import { MEMORY_BINDING_CUSTOM_TYPE, createMemoryComponent } from "./index"
import { componentContext, loadedMemoryConfig, memorySettings, MemoryFakeExtensionAPI, sessionContext } from "./memory.test-support"
import { registerMemoryGuard } from "./guard"
import { createMemoryIdentityContext } from "./context"
import { createMemoryBinding } from "./binding"
import { rmSyncEfaultTolerant } from "./teardown.test-support"
import {
  MEMORY_APPLY_PATCH_TOOL_NAME,
  MEMORY_READ_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  MEMORY_SHARED_SESSION_CHANGED_MESSAGE,
  MEMORY_TOOL_NAME,
} from "./tool-metadata"

setDefaultTimeout(30_000)

const roots: string[] = []
const activeRelays: Array<() => void> = []
const savedEnv: Record<string, string | undefined> = {}

function isolateEnv() {
  for (const key of ["OPENAI_API_KEY", "RUBATO_AI_GATEWAY_URL", "MSEARCH_ROUTE", "MSEARCH_RERANK", "RUBATO_CONFIG_PATH"]) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key]
  }
  delete process.env.OPENAI_API_KEY
  process.env.RUBATO_AI_GATEWAY_URL = "off"
  process.env.MSEARCH_RERANK = "0"
}

afterEach(() => {
  for (const stop of activeRelays.splice(0)) stop()
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
  for (const root of roots.splice(0)) {
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

interface Grant {
  readonly id: string
  readonly key: string
  readonly projects: readonly { readonly cwd: string; readonly store: string }[]
}

/** Real encrypted mailbox relay that calls real host runAuthorityOperation. */
function startRealHostRelay(options: {
  readonly clientMemoryRoot: string
  readonly hostMemoryRoot: string
  readonly grant: Grant
  readonly failWith?: string
}) {
  const dir = mailbox(options.clientMemoryRoot, options.grant.id)
  mkdirSync(dir, { recursive: true })
  const handled = new Set<string>()
  let stopped = false
  const observedOps: Array<{ store: string | null; op: string }> = []

  const timer = setInterval(async () => {
    if (stopped) return
    let files: string[]
    try { files = readdirSync(dir) } catch { return }
    for (const file of files) {
      if (!file.endsWith(".request") || handled.has(file)) continue
      handled.add(file)
      const id = file.slice(0, -".request".length)
      const reqPath = join(dir, file)
      const replyPath = join(dir, `${id}.reply`)
      try {
        const packet = JSON.parse(readFileSync(reqPath, "utf8"))
        const req = unseal(options.grant, packet, "request") as { store: string | null; operation: Record<string, unknown> }
        observedOps.push({ store: req.store ?? null, op: String(req.operation?.op ?? "") })
        let payload: { value?: unknown; error?: string }
        try {
          if (options.failWith) throw new Error(options.failWith)
          const value = await runAuthorityOperation(options.hostMemoryRoot, req.store ?? null, req.operation)
          payload = { value }
        } catch (error) {
          payload = { error: error instanceof Error ? error.message : String(error) }
        }
        writePrivate(replyPath, seal(options.grant, id, "response", payload))
      } catch { /* ignore transient reads */ }
    }
  }, 15)

  const stop = () => {
    stopped = true
    clearInterval(timer)
  }
  activeRelays.push(stop)
  return { stop, observedOps }
}

function makeBaseEnv(root: string, memoryHome: string, extra: Record<string, string | undefined> = {}) {
  return {
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RUBATO_MEMORY_HOME: memoryHome,
    RUBATO_CONFIG_PATH: join(root, "nonexistent-rubato.jsonc"),
    RUBATO_AI_GATEWAY_URL: "off",
    MSEARCH_RERANK: "0",
    ...extra,
  }
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((p) => p.text ?? "").join("")
}

function seedBackgroundNotes(memoryRoot: string, storeId: string, count = 45) {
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

async function runTool(
  pi: MemoryFakeExtensionAPI,
  session: unknown,
  name: string,
  params: Record<string, unknown>,
) {
  const tool = pi.tools.find((candidate) => candidate.name === name) as {
    execute(id: string, input: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>
  }
  expect(tool).toBeDefined()
  const input = { ...params }
  await pi.dispatch("tool_call", { toolName: name, toolCallId: `call-${name}`, input }, session)
  return tool.execute(`call-${name}`, input)
}

describe("shared memory end-to-end across native, MCP, and companion", () => {
  test("#given linked client (non-git) #when memory, patch, search, read, and guard run #then all operations use host authority without local forks or unrelated leaks", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-linked-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const clientCwd = join(root, "client-nongit-project")
    mkdirSync(clientCwd, { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })

    // Seed unrelated host store + background corpus on host.
    await runAuthorityOperation(hostMem, "unrelated-host", {
      op: "memory",
      command: "create",
      scope: "project",
      reason: "seed unrelated",
      file_path: "decisions/secret.md",
      description: "Zenith cipher 8831 unrelated secret",
      file_text: "- zenith-cipher-8831 belongs only to unrelated-host",
    })
    seedBackgroundNotes(hostMem, "linked-proj", 45)

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(clientCwd), store: "linked-proj" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    const relay = startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    const env = makeBaseEnv(root, clientMem)
    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env,
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => clientCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const session = sessionContext({ sessionId: "client-sess-1" })
    await pi.dispatch("session_start", {}, session)

    // memory_read is directly exposed alongside memory_search.
    expect(pi.tools.find((t) => t.name === MEMORY_READ_TOOL_NAME)?.exposure).toBe("direct")
    expect(pi.tools.find((t) => t.name === MEMORY_SEARCH_TOOL_NAME)?.exposure).toBe("direct")

    // 1. memory create (project + user scopes)
    const projCreate = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Record zenith architecture",
      file_path: "decisions/zenith.md",
      description: "Zenith cipher 8831 architecture",
      file_text: "- zenith-cipher-8831 initial host project record",
    })
    expect(projCreate.isError).toBeUndefined()

    const userCreate = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      scope: "user",
      reason: "Record zenith user pref",
      file_path: "prefs/zenith-pref.md",
      description: "Zenith cipher 8831 user preference",
      file_text: "- zenith-cipher-8831 shared user preference",
    })
    expect(userCreate.isError).toBeUndefined()

    // 2. memory_apply_patch (project + user scopes)
    const projPatch = await runTool(pi, session, MEMORY_APPLY_PATCH_TOOL_NAME, {
      reason: "Refine zenith project record",
      input: [
        "*** Begin Patch",
        "*** Update File: decisions/zenith.md",
        "@@",
        "-- zenith-cipher-8831 initial host project record",
        "+- zenith-cipher-8831 patched host project record",
        "*** End Patch",
      ].join("\n"),
    })
    expect(projPatch.isError).toBeUndefined()

    const userPatch = await runTool(pi, session, MEMORY_APPLY_PATCH_TOOL_NAME, {
      scope: "user",
      reason: "Refine zenith user pref",
      input: [
        "*** Begin Patch",
        "*** Update File: prefs/zenith-pref.md",
        "@@",
        "-- zenith-cipher-8831 shared user preference",
        "+- zenith-cipher-8831 patched shared user preference",
        "*** End Patch",
      ].join("\n"),
    })
    expect(userPatch.isError).toBeUndefined()

    // Verify changes landed ONLY on host, with ZERO local store created on client!
    expect(existsSync(join(clientMem, "agents", "linked-proj"))).toBe(false)
    expect(existsSync(join(clientMem, "agents", USER_STORE_ID))).toBe(false)
    const hostProjFile = parseMemoryFile(readFileSync(join(buildIdentityPaths(hostMem, "linked-proj").repo, "decisions/zenith.md"), "utf8"))
    expect(hostProjFile.body.trim()).toBe("- zenith-cipher-8831 patched host project record")
    const hostUserFile = parseMemoryFile(readFileSync(join(userStorePaths(hostMem).repo, "prefs/zenith-pref.md"), "utf8"))
    expect(hostUserFile.body.trim()).toBe("- zenith-cipher-8831 patched shared user preference")

    // 3. memory_search (real msearch.mjs subprocess) with scope='all': returns linked-proj + user.shared, NEVER unrelated-host.
    const searchRes = await runTool(pi, session, MEMORY_SEARCH_TOOL_NAME, {
      query: "zenith cipher 8831",
      scope: "all",
    })
    expect(searchRes.isError).toBeUndefined()
    const searchText = textOf(searchRes)
    expect(searchText).toContain("[linked-proj/repo/decisions/zenith.md]")
    expect(searchText).toContain("[user.shared/repo/prefs/zenith-pref.md]")
    expect(searchText).not.toContain("unrelated-host")

    // 4. Deliberate read of matched files via memory_read (both project and user.shared).
    const readProj = await runTool(pi, session, MEMORY_READ_TOOL_NAME, {
      path: "linked-proj/repo/decisions/zenith.md",
    })
    expect(readProj.isError).toBeUndefined()
    expect(textOf(readProj)).toContain("patched host project record")

    const readUser = await runTool(pi, session, MEMORY_READ_TOOL_NAME, {
      path: "user.shared/repo/prefs/zenith-pref.md",
    })
    expect(readUser.isError).toBeUndefined()
    expect(textOf(readUser)).toContain("patched shared user preference")

    // Foreign store read is denied.
    const readForeign = await runTool(pi, session, MEMORY_READ_TOOL_NAME, {
      path: "unrelated-host/repo/decisions/secret.md",
    })
    expect(readForeign.isError).toBe(true)
    expect(textOf(readForeign)).toMatch(/access denied/i)

    // 5. Guard blocks raw local file reads to remote-authoritative user.shared, linked-proj, and sharing/authority.json.
    for (const blockedPath of [
      join(clientMem, "agents", USER_STORE_ID, "repo", "prefs/zenith-pref.md"),
      join(clientMem, "agents", "linked-proj", "repo", "decisions/zenith.md"),
      join(clientMem, "sharing", "authority.json"),
    ]) {
      const results = await pi.dispatch("tool_call", { toolName: "read", toolCallId: "r-block", input: { path: blockedPath } }, session)
      const blocked = results.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true)
      expect(blocked).toBeDefined()
    }

    expect(relay.observedOps.map((o) => o.op)).toEqual(
      expect.arrayContaining(["memory", "patch", "search", "read"]),
    )
  })

  test("#given unlinked client project #when operations run #then project stays local, user.shared routes to host, and unrelated stores never leak", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-unlinked-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const unlinkedCwd = join(root, "unlinked-git-repo")
    mkdirSync(unlinkedCwd, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: unlinkedCwd })
    mkdirSync(join(root, "home"), { recursive: true })

    // Seed host user.shared + host unrelated project.
    await runAuthorityOperation(hostMem, "host-only-proj", {
      op: "memory",
      command: "create",
      scope: "project",
      reason: "seed host only",
      file_path: "decisions/h.md",
      description: "Mirage key 5510 host only",
      file_text: "- mirage-key-5510 host-only secret",
    })
    seedBackgroundNotes(hostMem, USER_STORE_ID, 45)
    seedBackgroundNotes(clientMem, "unlinked-git-repo", 45)

    // Seed an unrelated local project on client (must not leak on scope='all').
    const otherLocalRepo = buildIdentityPaths(clientMem, "other-local").repo
    mkdirSync(otherLocalRepo, { recursive: true })
    writeFileSync(join(otherLocalRepo, "secret.md"), "---\ndescription: Other local\n---\n- mirage-key-5510 other-local secret\n", "utf8")

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: join(root, "other-linked"), store: "other-linked" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    const env = makeBaseEnv(root, clientMem)
    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env,
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => unlinkedCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const session = sessionContext({ sessionId: "unlinked-sess" })
    await pi.dispatch("session_start", {}, session)

    // Project write stays LOCAL on client.
    const localProjWrite = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Local unlinked note",
      file_path: "decisions/local.md",
      description: "Mirage key 5510 local decision",
      file_text: "- mirage-key-5510 stays local on client",
    })
    expect(localProjWrite.isError).toBeUndefined()
    expect(existsSync(join(buildIdentityPaths(clientMem, "unlinked-git-repo").repo, "decisions/local.md"))).toBe(true)
    expect(existsSync(join(hostMem, "agents", "unlinked-git-repo"))).toBe(false)

    // User write routes to HOST user.shared (not local client user.shared).
    const remoteUserWrite = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      scope: "user",
      reason: "Host shared user note",
      file_path: "prefs/mirage.md",
      description: "Mirage key 5510 user pref",
      file_text: "- mirage-key-5510 stored on host user.shared",
    })
    expect(remoteUserWrite.isError).toBeUndefined()
    expect(existsSync(join(userStorePaths(hostMem).repo, "prefs/mirage.md"))).toBe(true)
    expect(existsSync(join(clientMem, "agents", USER_STORE_ID))).toBe(false)

    // Search scope='all' returns local project + host user.shared, NEVER other-local or host-only-proj.
    const searchRes = await runTool(pi, session, MEMORY_SEARCH_TOOL_NAME, {
      query: "mirage-key-5510",
      scope: "all",
    })
    expect(searchRes.isError).toBeUndefined()
    const searchText = textOf(searchRes)
    expect(searchText).toContain("[unlinked-git-repo/repo/decisions/local.md]")
    expect(searchText).toContain("[user.shared/repo/prefs/mirage.md]")
    expect(searchText).not.toContain("other-local")
    expect(searchText).not.toContain("host-only-proj")

    // memory_read reads local project locally and user.shared from host.
    const readLocal = await runTool(pi, session, MEMORY_READ_TOOL_NAME, { path: "unlinked-git-repo/repo/decisions/local.md" })
    expect(readLocal.isError).toBeUndefined()
    expect(textOf(readLocal)).toContain("stays local on client")

    const readHostUser = await runTool(pi, session, MEMORY_READ_TOOL_NAME, { path: "user.shared/repo/prefs/mirage.md" })
    expect(readHostUser.isError).toBeUndefined()
    expect(textOf(readHostUser)).toContain("stored on host user.shared")

    // Foreign local store is denied.
    const readOtherLocal = await runTool(pi, session, MEMORY_READ_TOOL_NAME, { path: "other-local/repo/secret.md" })
    expect(readOtherLocal.isError).toBe(true)
    expect(textOf(readOtherLocal)).toMatch(/access denied/i)
  })

  test("#given host mode with non-git mapped root #when tools run #then they operate locally on host and never route to clients", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-host-nongit-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const hostNonGitCwd = join(root, "host-nongit-project")
    mkdirSync(hostNonGitCwd, { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(hostNonGitCwd), store: "host-mapped-store" }],
    }
    writePrivate(join(hostMem, "sharing", "authority.json"), { version: 1, mode: "host", grants: [grant] })

    let routedToClient = false
    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, hostMem),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => hostNonGitCwd,
      dreamLauncher: { launch: () => false },
      transport: {
        requestSharedMemory: async () => {
          routedToClient = true
          throw new Error("host must never route back to clients")
        },
      },
    }).register(pi, componentContext())
    const session = sessionContext({ sessionId: "host-sess" })
    await pi.dispatch("session_start", {}, session)

    const created = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Host non-git write",
      file_path: "decisions/host-only.md",
      description: "Host non-git decision",
      file_text: "- host-nongit-7744 written locally",
    })
    expect(created.isError).toBeUndefined()
    expect(routedToClient).toBe(false)
    expect(existsSync(join(buildIdentityPaths(hostMem, "host-mapped-store").repo, "decisions/host-only.md"))).toBe(true)

    const readBack = await runTool(pi, session, MEMORY_READ_TOOL_NAME, {
      path: "host-mapped-store/repo/decisions/host-only.md",
    })
    expect(readBack.isError).toBeUndefined()
    expect(textOf(readBack)).toContain("host-nongit-7744 written locally")
    expect(routedToClient).toBe(false)
  })

  test("#given MCP rubato-memory server #when called on linked client, unlinked client, and host #then routing and no-fallback hold for both scopes", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-mcp-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const linkedCwd = join(root, "linked-proj")
    const unlinkedCwd = join(root, "unlinked-proj")
    mkdirSync(linkedCwd, { recursive: true })
    mkdirSync(unlinkedCwd, { recursive: true })

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(linkedCwd), store: "mcp-linked" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    const relay = startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    const linkedProv = {
      sessionId: "mcp-s1",
      identityId: "mcp-linked",
      repoPath: buildIdentityPaths(clientMem, "mcp-linked").repo,
      cwd: linkedCwd,
      home: false,
    }

    // Linked client MCP project + user writes land on host.
    const mcpProj = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "memory",
        arguments: {
          command: "create",
          reason: "MCP linked project write",
          file_path: "decisions/mcp.md",
          description: "MCP decision",
          file_text: "- created over MCP on host",
          provenance: linkedProv,
        },
      },
    })
    expect((mcpProj?.result as { isError?: boolean })?.isError).toBeFalsy()
    expect(existsSync(join(buildIdentityPaths(hostMem, "mcp-linked").repo, "decisions/mcp.md"))).toBe(true)
    expect(existsSync(join(clientMem, "agents", "mcp-linked"))).toBe(false)

    const mcpUserPatch = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "memory_apply_patch",
        arguments: {
          scope: "user",
          reason: "MCP user patch",
          input: "*** Begin Patch\n*** Add File: prefs/mcp-user.md\n+---\n+description: MCP user\n+---\n+- mcp user pref\n*** End Patch",
          provenance: {
            sessionId: "mcp-s1",
            identityId: USER_STORE_ID,
            repoPath: userStorePaths(clientMem).repo,
            cwd: unlinkedCwd,
            home: false,
          },
        },
      },
    })
    expect((mcpUserPatch?.result as { isError?: boolean })?.isError).toBeFalsy()
    expect(existsSync(join(userStorePaths(hostMem).repo, "prefs/mcp-user.md"))).toBe(true)
    expect(existsSync(join(clientMem, "agents", USER_STORE_ID))).toBe(false)

    // Unlinked client MCP project write stays local.
    const unlinkedProv = {
      sessionId: "mcp-s2",
      identityId: "unlinked-proj",
      repoPath: buildIdentityPaths(clientMem, "unlinked-proj").repo,
      cwd: unlinkedCwd,
      home: false,
    }
    const mcpLocal = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "memory",
        arguments: {
          command: "create",
          reason: "Unlinked local MCP write",
          file_path: "decisions/local.md",
          description: "Local MCP",
          file_text: "- stays local",
          provenance: unlinkedProv,
        },
      },
    })
    expect((mcpLocal?.result as { isError?: boolean })?.isError).toBeFalsy()
    expect(existsSync(join(buildIdentityPaths(clientMem, "unlinked-proj").repo, "decisions/local.md"))).toBe(true)
    expect(existsSync(join(hostMem, "agents", "unlinked-proj"))).toBe(false)

    // Network failure on linked client MCP fails closed with NO local fallback.
    relay.stop()
    startRealHostRelay({
      clientMemoryRoot: clientMem,
      hostMemoryRoot: hostMem,
      grant,
      failWith: "Shared memory is unavailable. Reconnect both devices in Rubato. No local copy was used.",
    })
    const mcpFail = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "memory",
        arguments: {
          command: "create",
          reason: "Must fail without local fork",
          file_path: "decisions/should-not-exist.md",
          description: "Fail closed",
          file_text: "- must not fork locally",
          provenance: linkedProv,
        },
      },
    })
    const failPayload = mcpFail?.result as { isError?: boolean; content?: Array<{ text: string }> }
    expect(failPayload?.isError).toBe(true)
    expect(failPayload?.content?.[0]?.text).toContain("Shared memory is unavailable")
    expect(existsSync(join(clientMem, "agents", "mcp-linked"))).toBe(false)
  })

  test("#given native companion sessions #when running in client mode #then default companion shares user.shared while private journals stay local, and records-only companion stays fully local", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-companion-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const companionHome = join(root, "companion-home")
    mkdirSync(join(companionHome, "diary"), { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })
    const privateJournalPath = join(companionHome, "diary", "2026-12-18.md")
    writeFileSync(privateJournalPath, "# Private diary\n- secret-companion-journal-9911 stays local only\n", "utf8")

    // Seed host user.shared and a host project (must not leak to companion).
    await runAuthorityOperation(hostMem, "host-proj-private", {
      op: "memory",
      command: "create",
      scope: "project",
      reason: "seed host project",
      file_path: "decisions/private.md",
      description: "Companion sync 3091 host project secret",
      file_text: "- companion-sync-3091 host project only",
    })
    seedBackgroundNotes(hostMem, USER_STORE_ID, 45)

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: join(root, "other-linked"), store: "other-linked" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    // Default companion (RUBATO_COMPANION_RECORDS_ONLY=0): accesses host user.shared, private journal remains local.
    const piDefault = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, clientMem, { RUBATO_COMPANION_RECORDS_ONLY: "0" }),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => companionHome,
      dreamLauncher: { launch: () => false },
    }).register(piDefault, componentContext())
    const compSess = sessionContext({ sessionId: "comp-default" })
    await piDefault.dispatch("session_start", {}, compSess)

    const compWrite = await runTool(piDefault, compSess, MEMORY_TOOL_NAME, {
      command: "create",
      scope: "user",
      reason: "Companion saves user fact",
      file_path: "prefs/companion-user.md",
      description: "Companion sync 3091 user fact",
      file_text: "- companion-sync-3091 shared across devices",
    })
    expect(compWrite.isError).toBeUndefined()
    expect(existsSync(join(userStorePaths(hostMem).repo, "prefs/companion-user.md"))).toBe(true)

    const compSearch = await runTool(piDefault, compSess, MEMORY_SEARCH_TOOL_NAME, {
      query: "companion sync 3091",
      scope: "all",
    })
    expect(compSearch.isError).toBeUndefined()
    expect(textOf(compSearch)).toContain("[user.shared/repo/prefs/companion-user.md]")
    expect(textOf(compSearch)).not.toContain("host-proj-private")

    const compRead = await runTool(piDefault, compSess, MEMORY_READ_TOOL_NAME, {
      path: "user.shared/repo/prefs/companion-user.md",
    })
    expect(compRead.isError).toBeUndefined()
    expect(textOf(compRead)).toContain("companion-sync-3091 shared across devices")

    // Private companion journal stays local and never appears on host.
    expect(readFileSync(privateJournalPath, "utf8")).toContain("secret-companion-journal-9911")
    const hostDiaryCheck = await runAuthorityOperation(hostMem, null, {
      op: "search",
      query: "secret-companion-journal-9911",
      scope: "all",
    }) as { items: unknown[] }
    expect(hostDiaryCheck.items).toHaveLength(0)

    // Records-only companion (RUBATO_COMPANION_RECORDS_ONLY=1): no memory component registered at all.
    const piRecordsOnly = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, clientMem, { RUBATO_COMPANION_RECORDS_ONLY: "1" }),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => companionHome,
      dreamLauncher: { launch: () => false },
    }).register(piRecordsOnly, componentContext())
    expect(piRecordsOnly.tools).toHaveLength(0)
  })

  test("#given client network outage #when search, read, memory, and patch run #then every operation fails closed with no local fallback", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-offline-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const linkedCwd = join(root, "linked-offline")
    mkdirSync(linkedCwd, { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })

    // Plant stale local copies on client to prove NONE of them are read or forked on failure.
    const staleUserRepo = userStorePaths(clientMem).repo
    mkdirSync(staleUserRepo, { recursive: true })
    writeFileSync(join(staleUserRepo, "stale.md"), "---\ndescription: Stale\n---\n- offline-canary-6621 stale local user\n", "utf8")

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(linkedCwd), store: "offline-proj" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    startRealHostRelay({
      clientMemoryRoot: clientMem,
      hostMemoryRoot: hostMem,
      grant,
      failWith: "Shared memory is unavailable. Reconnect both devices in Rubato. No local copy was used.",
    })

    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, clientMem),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => linkedCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const session = sessionContext({ sessionId: "offline-sess" })
    await pi.dispatch("session_start", {}, session)

    const s = await runTool(pi, session, MEMORY_SEARCH_TOOL_NAME, { query: "offline-canary-6621" })
    expect(s.isError).toBe(true)
    expect(textOf(s)).toContain("Shared memory is unavailable")
    expect(textOf(s)).not.toContain("stale local user")

    const r = await runTool(pi, session, MEMORY_READ_TOOL_NAME, { path: "user.shared/repo/stale.md" })
    expect(r.isError).toBe(true)
    expect(textOf(r)).toContain("Shared memory is unavailable")
    expect(textOf(r)).not.toContain("stale local user")

    const w = await runTool(pi, session, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Offline write",
      file_path: "decisions/fork.md",
      description: "Fork",
      file_text: "- must not fork locally",
    })
    expect(w.isError).toBe(true)
    expect(textOf(w)).toContain("Shared memory is unavailable")
    expect(existsSync(join(clientMem, "agents", "offline-proj"))).toBe(false)

    const p = await runTool(pi, session, MEMORY_APPLY_PATCH_TOOL_NAME, {
      scope: "user",
      reason: "Offline patch",
      input: "*** Begin Patch\n*** Add File: prefs/fork.md\n+---\n+description: Fork\n+---\n+- no fork\n*** End Patch",
    })
    expect(p.isError).toBe(true)
    expect(textOf(p)).toContain("Shared memory is unavailable")
    expect(existsSync(join(staleUserRepo, "prefs/fork.md"))).toBe(false)
  })

  test("#given malformed sharing/authority.json #when session starts and tools or file guard run #then index.ts does not create local binding and guard + tools fail closed", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-shared-malformed-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const memRoot = join(root, "memory")
    const gitCwd = join(root, "local-git-repo")
    mkdirSync(gitCwd, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: gitCwd })
    mkdirSync(join(root, "home"), { recursive: true })

    // Write malformed sharing/authority.json and a local memory file that must NOT be bound or read.
    mkdirSync(join(memRoot, "sharing"), { recursive: true })
    writeFileSync(join(memRoot, "sharing", "authority.json"), "{corrupt-json", "utf8")
    const ownPaths = buildIdentityPaths(memRoot, "local-git-repo")
    mkdirSync(ownPaths.repo, { recursive: true })
    writeFileSync(join(ownPaths.repo, "note.md"), "---\ndescription: Local\n---\n- secret local\n", "utf8")
    mkdirSync(userStorePaths(memRoot).repo, { recursive: true })
    writeFileSync(join(userStorePaths(memRoot).repo, "u.md"), "---\ndescription: User\n---\n- secret user\n", "utf8")

    const notifications: Array<{ message: string; level: string }> = []
    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, memRoot),
      loadConfig: () => loadedMemoryConfig(memorySettings({ agent: "local-git-repo" })),
      resolveCwd: () => gitCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const session = sessionContext({ sessionId: "malformed-sess", notifications })
    await pi.dispatch("session_start", {}, session)

    // session_start MUST NOT bind a local project store on unreadable sharing metadata.
    expect(pi.entries.some((e) => e.customType === MEMORY_BINDING_CUSTOM_TYPE)).toBe(false)
    expect(notifications.some((n) => n.level === "error" && /shared memory/i.test(n.message))).toBe(true)

    // tool_call bridge fails closed for both project and user scopes (direct and MCP).
    for (const toolName of [MEMORY_TOOL_NAME, "mcp__rubato-memory_memory"]) {
      for (const scope of ["project", "user"]) {
        const input: Record<string, unknown> = { command: "create", scope, reason: "r", file_path: "a.md", description: "d", file_text: "t" }
        const results = await pi.dispatch("tool_call", { toolName, toolCallId: `c-${toolName}-${scope}`, input }, session)
        const blocked = results.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true) as { block: boolean; reason: string } | undefined
        expect(blocked?.block).toBe(true)
        expect(blocked?.reason).toContain("Shared memory is unavailable")
        expect(input.provenance).toBeUndefined()
      }
    }

    // guard fails closed on ALL local memory filesystem access (own store, user.shared, sharing/) even without context.
    for (const target of [
      join(ownPaths.repo, "note.md"),
      join(userStorePaths(memRoot).repo, "u.md"),
      join(memRoot, "sharing", "authority.json"),
      memRoot,
    ]) {
      const toolName = target === memRoot ? "ls" : "read"
      const results = await pi.dispatch("tool_call", { toolName, toolCallId: `g-${toolName}`, input: { path: target } }, session)
      const blocked = results.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true)
      expect(blocked).toBeDefined()
    }

    // guard also fails closed when registered WITH an existing bound context!
    const piWithCtx = new MemoryFakeExtensionAPI()
    const bound = createMemoryIdentityContext({
      identity: "local-git-repo",
      identityPaths: ownPaths,
      binding: createMemoryBinding({ identity: "local-git-repo", repoPath: ownPaths.repo, boundAt: 1 }),
      root: gitCwd,
    })
    registerMemoryGuard(piWithCtx, componentContext(), {
      getContext: () => bound,
      resolveCwd: () => gitCwd,
      memoryRoot: memRoot,
    })
    const ownReadRes = await piWithCtx.dispatch("tool_call", {
      toolName: "read",
      toolCallId: "g-own-malformed",
      input: { path: join(ownPaths.repo, "note.md") },
    }, session)
    expect(ownReadRes.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true)).toBeDefined()
  })

  test("#given host, client, or unshared mode (with or without context) #when agent file tools access sharing/ #then guard denies every access", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-guard-sharing-"))
    roots.push(root)

    const grant: Grant = { id: randomUUID(), key: randomBytes(32).toString("hex"), projects: [{ cwd: join(root, "other-linked"), store: "other-linked" }] }
    const modes: Array<"host" | "client" | "local"> = ["host", "client", "local"]

    for (const mode of modes) {
      const memRoot = join(root, `mem-${mode}`)
      const cwd = join(root, `cwd-${mode}`)
      mkdirSync(cwd, { recursive: true })
      mkdirSync(join(memRoot, "sharing"), { recursive: true })
      if (mode !== "local") {
        writePrivate(join(memRoot, "sharing", "authority.json"), { version: 1, mode, grants: [grant] })
      }

      const ownPaths = buildIdentityPaths(memRoot, "proj-x")
      const bound = createMemoryIdentityContext({
        identity: "proj-x",
        identityPaths: ownPaths,
        binding: createMemoryBinding({ identity: "proj-x", repoPath: ownPaths.repo, boundAt: 1 }),
        root: cwd,
      })

      for (const withContext of [false, true]) {
        const pi = new MemoryFakeExtensionAPI()
        registerMemoryGuard(pi, componentContext(), {
          getContext: () => (withContext ? bound : undefined),
          resolveCwd: () => cwd,
          memoryRoot: memRoot,
        })
        const sess = sessionContext({ sessionId: `sess-${mode}-${withContext}` })
        const authFile = join(memRoot, "sharing", "authority.json")

        for (const call of [
          { toolName: "read", input: { path: authFile } },
          { toolName: "write", input: { path: authFile, content: "{}" } },
          { toolName: "edit", input: { path: authFile } },
          { toolName: "apply_patch", input: { input: `*** Begin Patch\n*** Update File: ${authFile}\n*** End Patch` } },
          { toolName: "ls", input: { path: join(memRoot, "sharing") } },
          { toolName: "find", input: { path: memRoot } },
        ]) {
          const results = await pi.dispatch("tool_call", { toolCallId: "t1", ...call }, sess)
          const blocked = results.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true)
          expect(blocked).toBeDefined()
        }
      }
    }
  })

  test("#given AGY MCP path (normal and companion) backed by real createMemoryComponent #when search, read, memory, and patch execute #then shared host operations work end-to-end", async () => {
    isolateEnv()
    const loadMjs = (relPath: string): Promise<Record<string, unknown>> =>
      import(new URL(relPath, import.meta.url).href)
    const [companionAgyMod, sessionMcpMod, agyMcpMod, agyNativeMod] = await Promise.all([
      loadMjs("../../../../../harness/pi-server/src/companion-agy.mjs"),
      loadMjs("../../../../../harness/pi-runtime/features/provider-execution/session-mcp.mjs"),
      loadMjs("../../../../../harness/t3-integration/agy-mcp-server.mjs"),
      loadMjs("../../../../../harness/t3-integration/agy-native-tools.mjs"),
    ])
    const COMPANION_ALWAYS_LOAD = companionAgyMod.COMPANION_ALWAYS_LOAD as readonly string[]
    const SESSION_ALWAYS_LOAD = companionAgyMod.SESSION_ALWAYS_LOAD as readonly string[]
    const createSessionMcpTools = sessionMcpMod.createSessionMcpTools as (options: Record<string, unknown>) => unknown
    const handleAgyMcpRequest = agyMcpMod.handleMcpRequest as (
      req: Record<string, unknown>,
      overrides?: Record<string, unknown>,
    ) => Promise<{ result?: unknown } | undefined>
    const withBackgroundWait = agyNativeMod.withBackgroundWait as (tools: unknown, mailboxObj: unknown) => unknown
    const root = mkdtempSync(join(tmpdir(), "rubato-agy-e2e-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const clientCwd = join(root, "agy-linked-proj")
    const companionHome = join(root, "agy-companion-home")
    mkdirSync(clientCwd, { recursive: true })
    mkdirSync(companionHome, { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })

    seedBackgroundNotes(hostMem, "agy-proj", 45)
    seedBackgroundNotes(hostMem, USER_STORE_ID, 45)

    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(clientCwd), store: "agy-proj" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    const buildAgyMcp = async (cwd: string, sessionId: string, alwaysLoad: readonly string[]) => {
      const pi = new MemoryFakeExtensionAPI()
      createMemoryComponent({
        env: makeBaseEnv(root, clientMem, { RUBATO_COMPANION_RECORDS_ONLY: "0" }),
        loadConfig: () => loadedMemoryConfig(memorySettings()),
        resolveCwd: () => cwd,
        dreamLauncher: { launch: () => false },
      }).register(pi, componentContext())
      const sess = sessionContext({ sessionId })
      await pi.dispatch("session_start", {}, sess)

      const byName = new Map(pi.tools.map((t) => [t.name, t]))
      const sessionTools = withBackgroundWait(
        createSessionMcpTools({
          listTools: () => pi.tools,
          executeTool: async (name: string, args: Record<string, unknown>) => {
            const tool = byName.get(name) as {
              execute(id: string, input: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>
            } | undefined
            if (!tool) return { content: [{ type: "text", text: `missing ${name}` }], isError: true }
            const input = { ...args }
            const hookResults = await pi.dispatch("tool_call", { toolName: name, toolCallId: `agy-${name}`, input }, sess)
            const blocked = hookResults.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true) as { reason?: string } | undefined
            if (blocked) return { content: [{ type: "text", text: blocked.reason ?? "blocked" }], isError: true }
            return tool.execute(`agy-${name}`, input)
          },
          alwaysLoad,
          deferredInvoker: true,
        }),
        { wait: async () => [] },
      )
      return { sessionTools }
    }

    // 1. AGY Normal over agy-mcp-server.mjs handleMcpRequest({ sessionTools }): write -> patch -> search -> read.
    const normal = await buildAgyMcp(clientCwd, "agy-normal-1", SESSION_ALWAYS_LOAD)
    const listRes = await handleAgyMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { sessionTools: normal.sessionTools })
    const listedTools = (listRes?.result as { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> }).tools
    const memReadDef = listedTools.find((t) => t.name === "memory_read")
    expect(memReadDef?.annotations?.readOnlyHint).toBe(true)

    const agyCreate = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "call_tool",
        arguments: {
          name: "memory",
          arguments: {
            command: "create",
            reason: "AGY normal host write",
            file_path: "decisions/solaris.md",
            description: "Solaris prism 4820 architecture",
            file_text: "- solaris prism 4820 written via AGY MCP",
          },
        },
      },
    }, { sessionTools: normal.sessionTools })
    expect((agyCreate?.result as { isError?: boolean }).isError).toBeFalsy()

    const agyPatch = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "call_tool",
        arguments: {
          name: "memory_apply_patch",
          arguments: {
            scope: "user",
            reason: "AGY normal user patch",
            input: "*** Begin Patch\n*** Add File: prefs/solaris-user.md\n+---\n+description: Solaris prism 4820 user pref\n+---\n+- solaris prism 4820 shared across AGY normal and companion\n*** End Patch",
          },
        },
      },
    }, { sessionTools: normal.sessionTools })
    expect((agyPatch?.result as { isError?: boolean }).isError).toBeFalsy()

    const agySearch = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "solaris prism 4820", scope: "all" } },
    }, { sessionTools: normal.sessionTools })
    const searchText = (agySearch?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ""
    expect(searchText).toContain("[agy-proj/repo/decisions/solaris.md]")
    expect(searchText).toContain("[user.shared/repo/prefs/solaris-user.md]")

    const agyRead = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "memory_read", arguments: { path: "agy-proj/repo/decisions/solaris.md" } },
    }, { sessionTools: normal.sessionTools })
    expect((agyRead?.result as { isError?: boolean }).isError).toBeFalsy()
    expect((agyRead?.result as { content: Array<{ text: string }> }).content[0]?.text).toContain("written via AGY MCP")

    // 2. AGY Companion over agy-mcp-server.mjs handleMcpRequest({ sessionTools }): searches and reads user.shared on host, cannot read agy-proj!
    const companion = await buildAgyMcp(companionHome, "agy-comp-1", COMPANION_ALWAYS_LOAD)
    const compSearch = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "solaris prism 4820", scope: "all" } },
    }, { sessionTools: companion.sessionTools })
    const compSearchText = (compSearch?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ""
    expect(compSearchText).toContain("[user.shared/repo/prefs/solaris-user.md]")
    expect(compSearchText).not.toContain("agy-proj")

    const compReadUser = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "memory_read", arguments: { path: "user.shared/repo/prefs/solaris-user.md" } },
    }, { sessionTools: companion.sessionTools })
    expect((compReadUser?.result as { isError?: boolean }).isError).toBeFalsy()
    expect((compReadUser?.result as { content: Array<{ text: string }> }).content[0]?.text).toContain("shared across AGY normal and companion")

    const compReadDenied = await handleAgyMcpRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "memory_read", arguments: { path: "agy-proj/repo/decisions/solaris.md" } },
    }, { sessionTools: companion.sessionTools })
    expect((compReadDenied?.result as { isError?: boolean }).isError).toBe(true)
    expect((compReadDenied?.result as { content: Array<{ text: string }> }).content[0]?.text).toMatch(/access denied/i)
  })

  test("#given live shared client session with same-named unrelated local store #when a work location is unlinked mid-session #then tools, read, guard, and MCP fail closed without touching local store", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-mid-session-stop-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const clientMem = join(root, "client-memory")
    const clientCwd = join(root, "client-linked-folder")
    mkdirSync(clientCwd, { recursive: true })
    mkdirSync(join(root, "home"), { recursive: true })

    // Unrelated local store on the client that happens to share the remote store name "shared-collision".
    const localCollisionRepo = buildIdentityPaths(clientMem, "shared-collision").repo
    mkdirSync(localCollisionRepo, { recursive: true })
    const localSentinel = join(localCollisionRepo, "unrelated.md")
    writeFileSync(localSentinel, "---\ndescription: Unrelated local\n---\n- UNRELATED_LOCAL_SECRET_DO_NOT_TOUCH\n", "utf8")

    // Start live session while linked to remote "shared-collision".
    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(clientCwd), store: "shared-collision" }],
    }
    writePrivate(join(clientMem, "sharing", "authority.json"), { version: 1, mode: "client", grants: [grant] })
    startRealHostRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, grant })

    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, clientMem),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => clientCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const sess = sessionContext({ sessionId: "live-transition-sess" })
    await pi.dispatch("session_start", {}, sess)

    // Capture MCP provenance while session is validly linked.
    const capturedInput: Record<string, unknown> = { command: "create", reason: "capture", file_path: "a.md", description: "a", file_text: "a" }
    await pi.dispatch("tool_call", { toolName: "mcp__rubato-memory_memory", toolCallId: "cap", input: capturedInput }, sess)
    const capturedProv = capturedInput.provenance as Record<string, unknown>
    expect(capturedProv.remoteShared).toBe(true)

    // Sanity: remote write works before unlinking.
    const okBefore = await runTool(pi, sess, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Valid remote write before unlink",
      file_path: "decisions/before.md",
      description: "Before unlink",
      file_text: "- landed on host",
    })
    expect(okBefore.isError).toBeUndefined()
    expect(existsSync(join(buildIdentityPaths(hostMem, "shared-collision").repo, "decisions/before.md"))).toBe(true)

    // TRANSITION 1: Unlink this project while another project remains linked.
    writePrivate(join(clientMem, "sharing", "authority.json"), {
      version: 1,
      mode: "client",
      grants: [{ id: grant.id, key: grant.key, projects: [{ cwd: join(root, "other-linked"), store: "other-linked" }] }],
    })

    // Direct memory, memory_apply_patch, and memory_read for project MUST fail closed (never touch localCollisionRepo!).
    const writeUnlinked = await runTool(pi, sess, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Must fail closed after project unlink",
      file_path: "decisions/fork.md",
      description: "Fork",
      file_text: "- must not write to localCollisionRepo",
    })
    expect(writeUnlinked.isError).toBe(true)
    expect(textOf(writeUnlinked)).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(existsSync(join(localCollisionRepo, "decisions/fork.md"))).toBe(false)

    const patchUnlinked = await runTool(pi, sess, MEMORY_APPLY_PATCH_TOOL_NAME, {
      reason: "Must fail closed patch",
      input: "*** Begin Patch\n*** Add File: decisions/fork-patch.md\n+---\n+description: Fork\n+---\n+- no fork\n*** End Patch",
    })
    expect(patchUnlinked.isError).toBe(true)
    expect(textOf(patchUnlinked)).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(existsSync(join(localCollisionRepo, "decisions/fork-patch.md"))).toBe(false)

    const readUnlinked = await runTool(pi, sess, MEMORY_READ_TOOL_NAME, {
      path: "shared-collision/repo/unrelated.md",
    })
    expect(readUnlinked.isError).toBe(true)
    expect(textOf(readUnlinked)).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(textOf(readUnlinked)).not.toContain("UNRELATED_LOCAL_SECRET_DO_NOT_TOUCH")

    // Stale MCP provenance also fails closed directly in memory-server.ts!
    const mcpUnlinked = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: {
        name: "memory",
        arguments: {
          command: "create",
          reason: "Stale MCP provenance",
          file_path: "decisions/mcp-fork.md",
          description: "MCP fork",
          file_text: "- must not land locally",
          provenance: capturedProv,
        },
      },
    })
    const mcpUnlinkedPayload = mcpUnlinked?.result as { isError?: boolean; content?: Array<{ text: string }> }
    expect(mcpUnlinkedPayload.isError).toBe(true)
    expect(mcpUnlinkedPayload.content?.[0]?.text).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(existsSync(join(localCollisionRepo, "decisions/mcp-fork.md"))).toBe(false)

    // Explicit user scope still routes to host while client sharing remains active.
    const userStillShared = await runTool(pi, sess, MEMORY_TOOL_NAME, {
      command: "create",
      scope: "user",
      reason: "User scope still works while client mode active",
      file_path: "prefs/still-shared.md",
      description: "Still shared",
      file_text: "- host user write",
    })
    expect(userStillShared.isError).toBeUndefined()
    expect(existsSync(join(userStorePaths(hostMem).repo, "prefs/still-shared.md"))).toBe(true)

    // TRANSITION 2: The last project link is removed mid-session.
    rmSync(join(clientMem, "sharing", "authority.json"), { force: true })

    // Project read/write, user read/write, tool_call bridge, guard, and stale MCP provenance ALL fail closed!
    const readAfterStop = await runTool(pi, sess, MEMORY_READ_TOOL_NAME, { path: "unrelated.md" })
    expect(readAfterStop.isError).toBe(true)
    expect(textOf(readAfterStop)).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(textOf(readAfterStop)).not.toContain("UNRELATED_LOCAL_SECRET_DO_NOT_TOUCH")

    const userReadAfterStop = await runTool(pi, sess, MEMORY_READ_TOOL_NAME, {
      path: "user.shared/repo/prefs/still-shared.md",
      scope: "user",
    })
    expect(userReadAfterStop.isError).toBe(true)
    expect(textOf(userReadAfterStop)).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)

    const bridgeInput: Record<string, unknown> = { command: "create", scope: "user", reason: "stop", file_path: "x.md", description: "x", file_text: "x" }
    const bridgeRes = await pi.dispatch("tool_call", { toolName: "mcp__rubato-memory_memory", toolCallId: "b-stop", input: bridgeInput }, sess)
    const bridgeBlocked = bridgeRes.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true) as { block: boolean; reason: string } | undefined
    expect(bridgeBlocked?.block).toBe(true)
    expect(bridgeBlocked?.reason).toContain(MEMORY_SHARED_SESSION_CHANGED_MESSAGE)
    expect(bridgeInput.provenance).toBeUndefined()

    const guardRes = await pi.dispatch("tool_call", { toolName: "read", toolCallId: "g-stop", input: { path: localSentinel } }, sess)
    const guardBlocked = guardRes.find((r) => r && typeof r === "object" && (r as { block?: boolean }).block === true)
    expect(guardBlocked).toBeDefined()

    // Unrelated local store remains completely untouched.
    expect(readFileSync(localSentinel, "utf8")).toContain("UNRELATED_LOCAL_SECRET_DO_NOT_TOUCH")
    expect(existsSync(join(clientMem, "agents", USER_STORE_ID))).toBe(false)
  })

  test("#given host mode with a stale local session context #when host project mapping is active #then host mapped project wins over stale context across tools, read, and MCP", async () => {
    isolateEnv()
    const root = mkdtempSync(join(tmpdir(), "rubato-host-override-"))
    roots.push(root)
    process.env.RUBATO_CONFIG_PATH = join(root, "nonexistent-rubato.jsonc")

    const hostMem = join(root, "host-memory")
    const hostCwd = join(root, "stale-local-name")
    mkdirSync(hostCwd, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: hostCwd })
    mkdirSync(join(root, "home"), { recursive: true })

    // Session starts BEFORE host mapping exists -> binds to git folder name "stale-local-name".
    const pi = new MemoryFakeExtensionAPI()
    createMemoryComponent({
      env: makeBaseEnv(root, hostMem),
      loadConfig: () => loadedMemoryConfig(memorySettings()),
      resolveCwd: () => hostCwd,
      dreamLauncher: { launch: () => false },
    }).register(pi, componentContext())
    const sess = sessionContext({ sessionId: "host-stale-sess" })
    await pi.dispatch("session_start", {}, sess)

    // Now host sharing maps this folder to "host-mapped-winner".
    const grant: Grant = {
      id: randomUUID(),
      key: randomBytes(32).toString("hex"),
      projects: [{ cwd: canonicalFolder(hostCwd), store: "host-mapped-winner" }],
    }
    writePrivate(join(hostMem, "sharing", "authority.json"), { version: 1, mode: "host", grants: [grant] })

    // Direct memory write + patch + read MUST target "host-mapped-winner", NOT "stale-local-name".
    const created = await runTool(pi, sess, MEMORY_TOOL_NAME, {
      command: "create",
      reason: "Host mapped write",
      file_path: "decisions/winner.md",
      description: "Host mapped winner",
      file_text: "- landed in host-mapped-winner",
    })
    expect(created.isError).toBeUndefined()
    expect(existsSync(join(buildIdentityPaths(hostMem, "host-mapped-winner").repo, "decisions/winner.md"))).toBe(true)
    expect(existsSync(join(hostMem, "agents", "stale-local-name"))).toBe(false)

    const patched = await runTool(pi, sess, MEMORY_APPLY_PATCH_TOOL_NAME, {
      reason: "Host mapped patch",
      input: [
        "*** Begin Patch",
        "*** Update File: decisions/winner.md",
        "@@",
        "-- landed in host-mapped-winner",
        "+- patched in host-mapped-winner",
        "*** End Patch",
      ].join("\n"),
    })
    expect(patched.isError).toBeUndefined()

    const readRes = await runTool(pi, sess, MEMORY_READ_TOOL_NAME, { path: "decisions/winner.md" })
    expect(readRes.isError).toBeUndefined()
    expect(textOf(readRes)).toContain("patched in host-mapped-winner")

    // tool_call bridge injects the live host-mapped identity into MCP provenance (not stale-local-name).
    const mcpInput: Record<string, unknown> = { command: "create", reason: "mcp", file_path: "decisions/m.md", description: "m", file_text: "- m" }
    await pi.dispatch("tool_call", { toolName: "mcp__rubato-memory_memory", toolCallId: "m-host", input: mcpInput }, sess)
    const prov = mcpInput.provenance as { identityId?: string; repoPath?: string }
    expect(prov.identityId).toBe("host-mapped-winner")
    expect(prov.repoPath).toBe(buildIdentityPaths(hostMem, "host-mapped-winner").repo)

    // Even if MCP server receives stale provenance directly, host mapped project still wins!
    const staleMcp = await handleMemoryMcpRequest({
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: {
        name: "memory",
        arguments: {
          command: "create",
          reason: "Host wins over stale MCP provenance",
          file_path: "decisions/from-mcp.md",
          description: "From MCP",
          file_text: "- mcp landed in host-mapped-winner",
          provenance: {
            sessionId: "host-stale-sess",
            identityId: "stale-local-name",
            repoPath: buildIdentityPaths(hostMem, "stale-local-name").repo,
            cwd: hostCwd,
            home: false,
          },
        },
      },
    })
    expect((staleMcp?.result as { isError?: boolean })?.isError).toBeFalsy()
    expect(existsSync(join(buildIdentityPaths(hostMem, "host-mapped-winner").repo, "decisions/from-mcp.md"))).toBe(true)
    expect(existsSync(join(hostMem, "agents", "stale-local-name"))).toBe(false)
  })
})
