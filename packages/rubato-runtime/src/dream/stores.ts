import { existsSync, readdirSync, realpathSync } from "node:fs"
import { join } from "node:path"

import { isUserStore, resolveProjectStore, type MemoryIdentityPaths } from "@rubato/memory-core"
import { journals } from "../../../../harness/companion/dream/journal.mjs"
export { scheduledSessionIds } from "../../../../harness/companion/dream/journal.mjs"

import { journalSource, type TranscriptSource } from "./transcript"
import { appSessions } from "./app-sessions.mjs"

// A store is the memory of the folders that resolve to it: by `memory.agent`, by the git project
// root, or the home directory (resolveProjectStore holds the one rule). Other folders have no store.

export interface SessionFile {
  readonly id: string
  readonly path: string
  readonly cwd: string
  readonly mtimeMs: number
  readonly source?: TranscriptSource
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
  readonly legacyRoots?: readonly string[]
  /** Explicit opt-in: standalone scans never fall back to the machine’s app database. */
  readonly appEnv?: NodeJS.ProcessEnv
  readonly sinceMs: (store: string, sessionId: string) => number
  readonly resolveStore: StoreNameResolver
  /** Folders whose sessions belong to another dream (the companion's); they count for no store. */
  readonly skipFolder?: (cwd: string) => boolean
  /** Sessions nobody typed in (scheduled task runs); they count for no store. */
  readonly skipSession?: (sessionId: string) => boolean
}): StoreScan {
  const sessions = new Map<string, SessionFile[]>()
  const folders = new Map<string, Set<string>>()
  const storeOf = (cwd: string) => options.skipFolder?.(cwd) ? undefined : options.resolveStore(cwd)
  const remember = (store: string, cwd: string) => {
    const known = folders.get(store) ?? new Set<string>()
    known.add(cwd)
    folders.set(store, known)
  }
  const add = (store: string, source: TranscriptSource, mtimeMs: number) => {
    const { id, cwd } = source.header
    const list = sessions.get(store) ?? []
    list.push({ id, path: source.path, cwd, mtimeMs, source })
    sessions.set(store, list)
  }
  for (const file of journals([options.sessionsRoot, ...options.legacyRoots ?? []], options)) {
    const store = storeOf(file.cwd)
    if (store === undefined) continue
    remember(store, file.cwd)
    const since = options.sinceMs(store, file.id)
    if (file.mtimeMs <= since) continue
    const source = journalSource(file.path, since)
    if (!source?.rows.length || source.header.id !== file.id || source.header.cwd !== file.cwd) continue
    add(store, source, file.mtimeMs)
  }
  if (options.appEnv) {
    const stores = new Map<string, string>()
    for (const source of appSessions(options.appEnv, ({ id, cwd }, threadId) => {
      if (options.skipSession?.(threadId)) return
      const store = storeOf(cwd)
      if (store === undefined) return
      remember(store, cwd)
      stores.set(id, store)
      return options.sinceMs(store, id)
    })) {
      const store = stores.get(source.header.id)!
      add(store, source, source.rows.reduce((latest, row) => Math.max(latest, row.through), 0))
    }
  }
  return { sessions, folders }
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

/** Project stores that already exist on disk; the shared user store has its own dream (user-memory/). */
export function listExistingStores(memoryRoot: string): string[] {
  const agents = join(memoryRoot, "agents")
  if (!existsSync(agents)) return []
  return readdirSync(agents)
    .filter((name) => !isUserStore(name) && existsSync(join(agents, name, "repo", ".git")))
    .sort()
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
