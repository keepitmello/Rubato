import { existsSync } from "node:fs"
import { join } from "node:path"

import {
  GitMemoryRepo,
  MemoryToolError,
  USER_STORE_ID,
  createLockRecord,
  installHooks,
  memoryWriterLockPath,
  recordStoreRoot,
  withLock,
  type GitCommitAuthor,
  type MemoryIdentityPaths,
  type MemoryToolLock,
} from "@rubato/memory-core"

import { ensureIdentityRuntimeDirs } from "./context"

// Shared engine-prep for the two memory tool surfaces (direct senpi ToolDefinitions and the standalone
// MCP server). Pure memory-core + fs so the MCP bundle can inline it without the senpi runtime.

export interface MemoryEngineSession {
  readonly repo: GitMemoryRepo
  readonly lock: MemoryToolLock
  readonly author: GitCommitAuthor
}

export interface MemoryEngineSessionOptions {
  readonly lockWaitTimeoutMs?: number
  readonly lockRetryDelayMs?: number
  /** Where the writing session came from; store.json records it (the store is created here). */
  readonly origin?: { readonly root?: string; readonly home?: boolean }
}

export async function prepareMemoryEngineSession(
  identity: string,
  identityPaths: MemoryIdentityPaths,
  options: MemoryEngineSessionOptions = {},
): Promise<MemoryEngineSession> {
  // First-write seam: runtime dirs (including the locks directory) must exist before the writer
  // lock publishes into them; reads never create identity storage.
  await ensureIdentityRuntimeDirs(identityPaths)
  if (identity !== USER_STORE_ID) {
    recordStoreRoot(
      { paths: identityPaths, home: options.origin?.home === true, ...(options.origin?.root === undefined ? {} : { root: options.origin.root }) },
      { create: true },
    )
  }
  const repo = new GitMemoryRepo({ dir: identityPaths.repo, agentId: identity })
  const lock = createMemoryWriterLock(identity, identityPaths, options)
  if (!existsSync(join(identityPaths.repo, ".git"))) {
    await lock("memory-write", async () => {
      if (!existsSync(join(identityPaths.repo, ".git"))) {
        // A new store starts from one empty commit: what belongs in it is written when a thread of work closes.
        await repo.init({ installHooks: (dir) => { installHooks(dir) } })
      }
    })
  }
  return { repo, lock, author: { agentId: identity, authorName: identity } }
}

function createMemoryWriterLock(
  identity: string,
  identityPaths: MemoryIdentityPaths,
  options: MemoryEngineSessionOptions,
): MemoryToolLock {
  return async (domain, operation) => {
    if (domain !== "memory-write") throw new MemoryToolError(`unsupported lock domain '${domain}'`)
    const record = await createLockRecord(`memory tool (${identity})`)
    return withLock(memoryWriterLockPath(identityPaths.locks), record, operation, {
      waitTimeoutMs: options.lockWaitTimeoutMs ?? 5_000,
      ...(options.lockRetryDelayMs === undefined ? {} : { retryDelayMs: options.lockRetryDelayMs }),
    })
  }
}
