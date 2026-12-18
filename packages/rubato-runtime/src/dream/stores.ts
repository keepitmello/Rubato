import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"

import { isUserStore, resolveProjectStore, type MemoryIdentityPaths } from "@rubato/memory-core"
import { scheduleHome } from "@rubato/schedule-core"

import { hasUnreadConversation, readSessionHeader } from "./transcript"

// A store is the memory of the folders that resolve to it: by `memory.agent`, by the git project
// root, or the home directory (resolveProjectStore holds the one rule). Other folders have no store.

export interface SessionFile {
  readonly id: string
  readonly path: string
  readonly cwd: string
  readonly mtimeMs: number
}

export interface StoreSessions {
  readonly store: string
  readonly paths: MemoryIdentityPaths
  readonly sessions: readonly SessionFile[]
}

export type StoreNameResolver = (cwd: string) => string | undefined

/** Store name a session folder writes to, or undefined when it has none (or no longer exists). */
export function createStoreNameResolver(
  readAgent: (cwd: string) => string | undefined,
  env: Record<string, string | undefined> = process.env,
): StoreNameResolver {
  const cache = new Map<string, string | undefined>()
  return (cwd) => {
    if (cache.has(cwd)) return cache.get(cwd)
    const name = existsSync(cwd) ? resolveProjectStore(readAgent(cwd), cwd, { env })?.id : undefined
    cache.set(cwd, name)
    return name
  }
}

export interface StoreScan {
  /** Session files touched after the session's read cursor. */
  readonly sessions: Map<string, SessionFile[]>
  /** Every folder any session of the store ever ran in: where the dream checks claims against code. */
  readonly folders: Map<string, Set<string>>
}

/** Groups session files by the store their folder writes to. */
export function scanStoreSessions(options: {
  readonly sessionsRoot: string
  /** A linked project can also have conversation records in the AGY bridge directory. */
  readonly bridge?: { readonly root: string; readonly stores: ReadonlySet<string> }
  readonly sinceMs: (store: string, sessionId: string) => number
  readonly resolveStore: StoreNameResolver
  /** Folders whose sessions belong to another dream (the companion's); they count for no store. */
  readonly skipFolder?: (cwd: string) => boolean
  /** Sessions nobody typed in (scheduled task runs); they count for no store. */
  readonly skipSession?: (sessionId: string) => boolean
}): StoreScan {
  const sessions = new Map<string, SessionFile[]>()
  const folders = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const bridge = options.bridge
  const paths = sessionFiles(options.sessionsRoot)
  const primary = paths.length
  if (bridge) paths.push(...sessionFiles(bridge.root))
  for (const [index, path] of paths.entries()) {
    const header = readSessionHeader(path)
    if (header === undefined) continue
    if (options.skipFolder?.(header.cwd) === true) continue
    if (options.skipSession?.(header.id) === true) continue
    const store = options.resolveStore(header.cwd)
    if (store === undefined) continue
    if (index >= primary && (!bridge?.stores.has(store) || seen.has(header.id))) continue
    seen.add(header.id)
    const known = folders.get(store) ?? new Set<string>()
    known.add(header.cwd)
    folders.set(store, known)
    const mtimeMs = statSync(path).mtimeMs
    const since = options.sinceMs(store, header.id)
    if (mtimeMs <= since || !hasUnreadConversation(path, since)) continue
    const list = sessions.get(store) ?? []
    list.push({ id: header.id, path, cwd: header.cwd, mtimeMs })
    sessions.set(store, list)
  }
  return { sessions, folders }
}

/**
 * Sessions a scheduled task started on its own. Their "user" turn is the task's stored prompt, read
 * again every run, so a dream would take a standing instruction for something the user just said.
 * A message run sends into a conversation the user also types in; that conversation stays.
 */
export function scheduledSessionIds(env: NodeJS.ProcessEnv = process.env): Set<string> {
  try {
    const state = JSON.parse(readFileSync(join(scheduleHome(env), "state.json"), "utf8")) as { runs?: unknown }
    const ids = new Set<string>()
    for (const run of Array.isArray(state.runs) ? state.runs : []) {
      if (run !== null && typeof run === "object" && run.kind !== "message" && typeof run.sessionId === "string") ids.add(run.sessionId)
    }
    return ids
  } catch {
    return new Set()
  }
}

/** Whether `cwd` is `folder`, symlinks resolved. */
export function sameFolder(cwd: string, folder: string): boolean {
  return real(cwd) === real(folder)
}

/**
 * The companion (Segno, harness/companion) dreams on its own, inside the engine, over its own
 * records (harness/companion/dream). Its store is the one its folder resolves to, the way its
 * sessions are bound; this dream leaves that store alone unless some other folder's sessions also
 * resolve to it (a person who pointed the companion at a shared store keeps that store's dream).
 */
export function companionOnlyStore(options: {
  readonly companionFolder: string
  readonly resolveStore: StoreNameResolver
  readonly folders: ReadonlyMap<string, ReadonlySet<string>>
}): string | undefined {
  if (!existsSync(options.companionFolder)) return undefined
  const store = options.resolveStore(options.companionFolder)
  if (store === undefined) return undefined
  return options.folders.has(store) ? undefined : store
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

// The engine keeps sessions in two shapes: flat in the root (GUI sessions) and under a folder named
// after the cwd (terminal sessions). Both carry the cwd in their header, which is what decides the store.
function sessionFiles(root: string): string[] {
  if (!existsSync(root)) return []
  const files: string[] = []
  for (const entry of readdirSync(root)) {
    const full = join(root, entry)
    if (entry.endsWith(".jsonl")) {
      files.push(full)
      continue
    }
    if (!safeIsDirectory(full)) continue
    for (const nested of readdirSync(full)) {
      if (nested.endsWith(".jsonl")) files.push(join(full, nested))
    }
  }
  return files
}

/** Project stores that already exist on disk; the shared user store has its own dream (user-memory/). */
export function listExistingStores(memoryRoot: string): string[] {
  const agents = join(memoryRoot, "agents")
  if (!existsSync(agents)) return []
  return readdirSync(agents)
    .filter((name) => !isUserStore(name) && existsSync(join(agents, name, "repo", ".git")))
    .sort()
}

function safeIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Markdown files the store holds (the GUI shows it next to each store). */
export function countStoreFiles(repo: string): number {
  let count = 0
  const walk = (dir: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else if (entry.isFile() && entry.name.endsWith(".md")) count += 1
    }
  }
  walk(repo)
  return count
}
