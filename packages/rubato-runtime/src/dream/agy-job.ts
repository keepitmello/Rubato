import { spawn } from "node:child_process"
import { createWriteStream, existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

import {
  agyAccountRawLabel,
  agyInstanceProfile,
  eligibleAgyInstances,
  isIsolatedAgyInstance,
  parseAgySettings,
  primaryAgyInstance,
} from "@rubato/model-core"

const MINIMAL_ENV_KEYS = new Set([
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "PATHEXT",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "PROGRAMDATA",
])

const ISOLATED_AGY_TOKEN_ENV: Readonly<Record<string, string>> = Object.freeze({
  AGY_ACP_FORCE_FILE_STORAGE: "1",
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
  SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
})

export interface ResolvedAgyDreamTarget {
  readonly binaryPath: string
  readonly modelSlug: string
  readonly profileArgs: readonly string[]
  readonly env: Record<string, string>
}

export function isAgyDreamModel(model: string | undefined): model is string {
  return typeof model === "string" && model.trim().toLowerCase().startsWith("agy/")
}

export function parseAgyDreamModel(model: string): { readonly account?: string; readonly modelSlug: string } {
  const parts = model.trim().split("/").filter(Boolean)
  if (parts.length >= 3 && parts[0]!.toLowerCase() === "agy") {
    return { account: parts[1]!, modelSlug: parts.slice(2).join("/") }
  }
  if (parts.length === 2 && parts[0]!.toLowerCase() === "agy") {
    return { modelSlug: parts[1]! }
  }
  return { modelSlug: "" }
}

function cleanAgyEnv(env: NodeJS.ProcessEnv, home: string): Record<string, string> {
  const out: Record<string, string> = { HOME: home }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && MINIMAL_ENV_KEYS.has(key.toUpperCase()) && key.toUpperCase() !== "HOME") {
      out[key] = value
    }
  }
  return out
}

/**
 * Resolves an `agy/<model>` or `agy/<account>/<model>` dream rung against the user's configured
 * T3 Antigravity instances so isolated profiles keep their own OAuth file storage and never touch
 * the shared OS keyring.
 */
export function resolveAgyDreamTarget(
  model: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedAgyDreamTarget {
  const parsed = parseAgyDreamModel(model)
  const modelSlug = parsed.modelSlug
  if (!modelSlug) throw new Error(`Invalid AGY model id: ${model}`)

  const home = env.HOME || (platform === "win32" ? env.USERPROFILE : undefined) || homedir()
  const stateDir =
    env.RUBATO_T3_STATE_DIR?.trim()
    || path.join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || path.join(home, ".rubato", "t3-home"), "userdata")
  const settingsPath = path.join(stateDir, "settings.json")

  let selected: [string, Record<string, unknown>] | undefined
  if (existsSync(settingsPath)) {
    const settings = parseAgySettings(readFileSync(settingsPath, "utf8"))
    const account = parsed.account?.trim()
    const targetAccount = account?.toLowerCase()
    if (!targetAccount || targetAccount === "main" || targetAccount === "default") {
      selected = primaryAgyInstance(settings) as [string, Record<string, unknown>] | undefined
    } else {
      const eligible = eligibleAgyInstances(settings.providerInstances)
      // Account-qualified jobs must not silently run under the primary login.
      selected = (eligible.find(([id]) => id === account)
        ?? eligible.find(([id]) => id.toLowerCase() === targetAccount)
        ?? eligible.find(([id, instance]) =>
          agyAccountRawLabel(id, instance, settings.rubatoAccountNames).trim().toLowerCase() === targetAccount
        )) as [string, Record<string, unknown>] | undefined
    }
  }

  if (!selected) {
    throw new Error(`No eligible AGY account configured for ${model} in ${settingsPath}`)
  }
  const [instanceId, instance] = selected
  const binaryPath = env.RUBATO_AGY_BINARY?.trim() || String((instance.config as { binaryPath?: string } | undefined)?.binaryPath ?? "")
  if (!binaryPath) throw new Error(`AGY account ${instanceId} has no binaryPath configured`)

  const isolated = isIsolatedAgyInstance(instance as never)
  const profileArgs = isolated
    ? ["--gemini-dir", agyInstanceProfile(instanceId, instance as never, stateDir, home), "--app-data-dir", "antigravity-acp"]
    : []
  const baseEnv = cleanAgyEnv(env, home)
  const finalEnv = isolated ? { ...baseEnv, ...ISOLATED_AGY_TOKEN_ENV } : baseEnv

  return { binaryPath, modelSlug, profileArgs, env: finalEnv }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function findConfigOption(
  options: unknown,
  match: (option: Record<string, unknown>) => boolean,
): Record<string, unknown> | undefined {
  if (!Array.isArray(options)) return undefined
  return options.find((opt) => isRecord(opt) && match(opt)) as Record<string, unknown> | undefined
}

function extractChunkText(update: Record<string, unknown>): string {
  const kind = update.sessionUpdate
  if (kind !== "agent_message_chunk") return ""
  const content = update.content
  if (isRecord(content) && content.type === "text" && typeof content.text === "string") {
    return content.text
  }
  return ""
}

/**
 * Runs a single tool-free dream turn over `agy acp` stdio JSON-RPC.
 * Any tool permission request is automatically rejected so the model stays strictly confined.
 */
export async function runAgyDreamJob(input: {
  readonly model: string
  readonly thinking?: string
  readonly systemPrompt: string
  readonly message: string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logPath: string
  readonly timeoutMs: number
}): Promise<{ readonly code: number | null; readonly stdout: string }> {
  let target: ResolvedAgyDreamTarget
  const log = createWriteStream(input.logPath, { flags: "w" })
  try {
    target = resolveAgyDreamTarget(input.model, input.env)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.write(`[agy-job] ${msg}\n`)
    log.end()
    return { code: 1, stdout: "" }
  }

  return await new Promise((resolve) => {
    const child = spawn(target.binaryPath, ["acp", ...target.profileArgs], {
      cwd: input.cwd,
      env: target.env,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let finished = false
    let nextId = 1
    let lineBuf = ""
    let collected = ""
    const pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>()

    const done = (code: number | null, stdout: string) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      for (const [, p] of pending) p.reject(new Error("agy acp exited"))
      pending.clear()
      try { child.kill("SIGTERM") } catch { /* ignore */ }
      log.end()
      resolve({ code, stdout })
    }

    const timer = setTimeout(() => {
      log.write(`[agy-job] timed out after ${input.timeoutMs}ms\n`)
      done(124, collected)
    }, input.timeoutMs)

    const send = (payload: Record<string, unknown>) => {
      if (!child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(payload)}\n`)
      }
    }

    const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const id = nextId++
      send({ jsonrpc: "2.0", id, method, params })
      return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }))
    }

    child.stderr.on("data", (chunk: Buffer) => {
      log.write(chunk)
    })

    child.on("error", (err) => {
      log.write(`[agy-job] spawn error: ${err.message}\n`)
      done(1, "")
    })

    child.on("close", (code) => {
      if (!finished) {
        log.write(`[agy-job] closed early with code ${code}\n`)
        done(code ?? 1, collected)
      }
    })

    child.stdout.on("data", (chunk: Buffer) => {
      lineBuf += chunk.toString("utf8")
      let idx = lineBuf.indexOf("\n")
      while (idx >= 0) {
        const line = lineBuf.slice(0, idx).trim()
        lineBuf = lineBuf.slice(idx + 1)
        idx = lineBuf.indexOf("\n")
        if (!line) continue
        let msg: unknown
        try {
          msg = JSON.parse(line)
        } catch {
          log.write(`[agy-job] non-json: ${line}\n`)
          continue
        }
        if (!isRecord(msg)) continue
        // Server-initiated request (e.g. tool permission): reject to enforce no-tools confinement.
        if (typeof msg.method === "string" && msg.id !== undefined) {
          send({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } })
          continue
        }
        if (msg.method === "session/update" && isRecord(msg.params) && isRecord(msg.params.update)) {
          const piece = extractChunkText(msg.params.update)
          if (piece) collected += piece
          continue
        }
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const waiter = pending.get(msg.id)!
          pending.delete(msg.id)
          if (isRecord(msg.error)) {
            waiter.reject(new Error(String(msg.error.message ?? JSON.stringify(msg.error))))
          } else {
            waiter.resolve(msg.result)
          }
        }
      }
    })

    ;(async () => {
      try {
        await request("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "rubato-dream", title: "Rubato Dream", version: "1.0.0" },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        })
        const sessionRes = await request("session/new", { cwd: input.cwd, mcpServers: [] })
        if (!isRecord(sessionRes) || typeof sessionRes.sessionId !== "string" || !sessionRes.sessionId) {
          throw new Error("agy acp session/new returned no sessionId")
        }
        const sessionId = sessionRes.sessionId
        let configOptions = sessionRes.configOptions

        const modelOpt = findConfigOption(configOptions, (o) => o.id === "model")
        if (modelOpt) {
          const sel = await request("session/set_config_option", {
            sessionId,
            configId: "model",
            value: target.modelSlug,
          })
          if (isRecord(sel)) configOptions = sel.configOptions
        }

        if (input.thinking && input.thinking.trim()) {
          const thoughtOpt = findConfigOption(configOptions, (o) => o.category === "thought_level")
          const configId = typeof thoughtOpt?.id === "string" ? thoughtOpt.id : undefined
          if (configId) {
            await request("session/set_config_option", {
              sessionId,
              configId,
              value: input.thinking.trim(),
            }).catch(() => undefined)
          }
        }

        const fullPrompt = [
          "<system_instructions>",
          input.systemPrompt.trim(),
          "</system_instructions>",
          "",
          input.message,
        ].join("\n")

        await request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: fullPrompt }],
        })
        done(0, collected)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log.write(`[agy-job] error: ${msg}\n`)
        done(1, "")
      }
    })()
  })
}
