import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { Type, type Static } from "typebox"

import type { SenpiExtensionAPI } from "../../extension/types"
import { MEMORY_SEARCH_DESCRIPTION, MEMORY_SEARCH_TOOL_NAME } from "./tool-metadata"
import type { MemoryToolExecutionResult } from "./tools"

// memory_search runs the msearch CLI (harness/msearch). The CLI stays the engine because other CLIs
// (Claude Code, grok, cursor) call it too; this tool exists so a Rubato session sees memory search
// next to its other tools instead of grepping ~/.rubato/memory by hand. It is exposed from the first
// request: sessions that grepped the store never reached tool_search, and the prompt line naming
// msearch did not stop them (rubato memory decisions/tool-surface-diet.md).

/** The launcher publishes the CLI path here (harness/rubato-pi/src/launch.mjs); otherwise PATH. */
export const MSEARCH_CLI_ENV = "RUBATO_MSEARCH_CLI"
const SEARCH_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

export const MemorySearchParams = Type.Object({
  query: Type.String({ description: "What to find, in English with short anchors (a component, an error, a decision). The user's own words and raw errors also match." }),
  scope: Type.Optional(Type.Union([
    Type.Literal("project"),
    Type.Literal("user"),
    Type.Literal("all"),
  ], { description: "project (default): this project's memory and the shared memory about the user. user: only the memory about the user. all: every project's memory; results that suggest -a mean this." })),
})

export type MemorySearchInput = Static<typeof MemorySearchParams>

export interface MsearchRun {
  readonly stdout: string
  readonly stderr: string
  /** null when the process ran and exited 0. */
  readonly error: string | null
}

export type MsearchRunner = (file: string, args: readonly string[], cwd: string) => Promise<MsearchRun>

export interface MemorySearchToolOptions {
  readonly env?: Record<string, string | undefined>
  readonly resolveCwd?: () => string
  readonly run?: MsearchRunner
}

export function msearchArgs(params: MemorySearchInput): string[] {
  const flag = params.scope === "user" ? ["-u"] : params.scope === "all" ? ["-a"] : []
  return [...flag, "--", params.query]
}

export function msearchBinary(env: Record<string, string | undefined> = process.env): string {
  const configured = env[MSEARCH_CLI_ENV]?.trim()
  return configured && configured.length > 0 ? configured : "msearch"
}

export function msearchChildEnv(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...env, PYTHONUTF8: "1" }
  // When a caller explicitly selects RUBATO_MEMORY_HOME without overriding MSEARCH_ROOT,
  // clear any inherited MSEARCH_* root/state overrides so isolated memory homes stay self-contained.
  if (Object.hasOwn(env, "RUBATO_MEMORY_HOME") && !Object.hasOwn(env, "MSEARCH_ROOT")) {
    delete merged.MSEARCH_ROOT
    delete merged.ROO_MEMORY_ROOT
    if (!Object.hasOwn(env, "MSEARCH_STATE_DIR")) {
      delete merged.MSEARCH_STATE_DIR
      delete merged.ROO_STATE_DIR
    }
    if (!Object.hasOwn(env, "MSEARCH_DB")) {
      delete merged.MSEARCH_DB
    }
  }
  if (platform !== "win32") {
    const home = merged.HOME || homedir()
    const extraDirs = [
      ...(home ? [path.posix.join(home, ".local", "bin")] : []),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ]
    const current = (merged.PATH ?? "").split(":").filter(Boolean)
    for (const dir of extraDirs) {
      if (!current.includes(dir)) current.push(dir)
    }
    merged.PATH = current.join(":")
  }
  return merged
}

const REPO_MSEARCH_MJS = fileURLToPath(new URL("../../../../../harness/msearch/msearch.mjs", import.meta.url))

export function resolveMsearchSpawn(
  file: string,
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): { readonly command: string; readonly args: string[]; readonly env: NodeJS.ProcessEnv; readonly shell: boolean } {
  const childEnv = msearchChildEnv(env, platform)
  const runNode = (script: string) => ({
    command: process.execPath,
    args: [script, ...args],
    env: process.versions?.electron ? { ...childEnv, ELECTRON_RUN_AS_NODE: "1" } : childEnv,
    shell: false,
  })
  if (/\.mjs$/i.test(file)) return runNode(file)
  if (file === "msearch" && existsSync(REPO_MSEARCH_MJS)) return runNode(REPO_MSEARCH_MJS)
  if (!/\.(exe|cmd|bat|com|ps1)$/i.test(file) && existsSync(`${file}.mjs`)) return runNode(`${file}.mjs`)
  if (platform === "win32" && /\.(cmd|bat)$/i.test(file)) return { command: file, args: [...args], env: childEnv, shell: true }
  return { command: file, args: [...args], env: childEnv, shell: false }
}

export function runMsearch(
  file: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): Promise<MsearchRun> {
  return new Promise((resolve) => {
    const spec = resolveMsearchSpawn(file, args, env)
    execFile(spec.command, spec.args, {
      cwd,
      env: spec.env,
      timeout: SEARCH_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      encoding: "utf8",
      windowsHide: true,
      ...(spec.shell ? { shell: true } : {}),
    }, (err, stdout = "", stderr = "") => {
      resolve({
        stdout,
        stderr,
        error: err ? err.message : null,
      })
    })
  })
}

export function formatMsearchResult(run: MsearchRun): MemoryToolExecutionResult {
  const out = run.stdout.trim()
  const err = run.stderr.trim()
  if (run.error !== null) {
    const detail = [err, out, run.error].filter(Boolean).join("\n")
    const isSharedUnavailable = /Shared memory is unavailable|access denied/i.test(detail)
    const message = isSharedUnavailable || detail.includes("msearch --doctor")
      ? `memory search failed: ${detail}`
      : `memory search failed: ${detail}\nRun \`msearch --doctor\` to check the search backend.`
    return {
      content: [{ type: "text", text: message }],
      details: { message },
      isError: true,
    }
  }
  const text = [out, err].filter(Boolean).join("\n") || "NO RELEVANT MEMORY"
  return {
    content: [{ type: "text", text }],
    details: { message: text },
  }
}

export function createMemorySearchTool(
  target: { readonly cwd?: string } = {},
  options: MemorySearchToolOptions = {},
) {
  const env = options.env ?? process.env
  const resolveCwd = target.cwd !== undefined
    ? () => target.cwd as string
    : (options.resolveCwd ?? (() => process.cwd()))
  const run = options.run ?? ((file, args, cwd) => runMsearch(file, args, cwd, env))

  return {
    name: MEMORY_SEARCH_TOOL_NAME,
    label: "Memory Search",
    description: MEMORY_SEARCH_DESCRIPTION,
    exposure: "direct" as const,
    parameters: MemorySearchParams,
    async execute(_toolCallId: string, params: MemorySearchInput): Promise<MemoryToolExecutionResult> {
      const query = params.query.trim()
      if (!query) {
        const message = "memory search requires a non-empty query"
        return {
          content: [{ type: "text", text: message }],
          details: { message },
          isError: true,
        }
      }
      return formatMsearchResult(await run(msearchBinary(env), msearchArgs({ ...params, query }), resolveCwd()))
    },
  }
}

export function registerMemorySearchTool(
  pi: Pick<SenpiExtensionAPI, "registerTool">,
  options: MemorySearchToolOptions = {},
): void {
  pi.registerTool({ ...createMemorySearchTool({}, options) })
}
