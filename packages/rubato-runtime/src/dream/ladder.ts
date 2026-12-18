import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { RubatoMemoryDreamModel } from "@rubato/config-core"

import type { DreamRung } from "./runner"

interface DefaultDreamCandidate {
  readonly provider: string
  readonly model: string
  readonly thinking?: string
  readonly standaloneOnly?: boolean
}

/**
 * Per-provider dream defaults in priority order. `resolveDefaultDreamModels` keeps only providers
 * the user actually has connected and enabled (`providers.disabled` respected).
 */
export const DEFAULT_DREAM_CANDIDATES: readonly DefaultDreamCandidate[] = Object.freeze([
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", thinking: "medium" },
  { provider: "opengateway", model: "opengateway/deepseek/deepseek-v4.1-flash-eco", thinking: "low" },
  { provider: "xai", model: "xai/grok-4.7", thinking: "medium" },
  { provider: "anthropic", model: "anthropic/claude-haiku-5-5", thinking: "off" },
  { provider: "agy", model: "agy/main/gemini-helium", thinking: "medium" },
  { provider: "openai-codex", model: "openai-codex/gpt-6.2-sol", thinking: "medium" },
  { provider: "google", model: "google/gemini-4-hydrogen", thinking: "medium" },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", thinking: "medium" },
  { provider: "cursor", model: "cursor/grok-4.7", thinking: "low", standaloneOnly: true },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free" },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", thinking: "low" },
])

function credentialHasSecret(credential: unknown): boolean {
  if (!credential || typeof credential !== "object") return false
  const inspect = (slot: unknown): boolean => {
    if (!slot || typeof slot !== "object") return false
    const c = slot as { access?: unknown; key?: unknown; token?: unknown; refresh?: unknown }
    return Boolean(c.access || c.key || c.token || c.refresh)
  }
  if (inspect(credential)) return true
  const accounts = (credential as { accounts?: unknown }).accounts
  return Array.isArray(accounts) && accounts.some(inspect)
}

function readDisabledProviders(home: string): Set<string> {
  const jsonc = join(home, ".rubato", "rubato.jsonc")
  const json = join(home, ".rubato", "rubato.json")
  const file = !existsSync(jsonc) && existsSync(json) ? json : jsonc
  try {
    const raw = readFileSync(file, "utf8")
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("\"") ? m : ""))
      .replace(/,\s*([}\]])/g, "$1")
    const parsed = JSON.parse(raw) as { providers?: { disabled?: unknown } }
    const list = parsed?.providers?.disabled
    if (!Array.isArray(list)) return new Set()
    return new Set(
      list.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim().toLowerCase()),
    )
  } catch {
    return new Set()
  }
}

/** Detect providers connected and enabled (respecting `providers.disabled`) for dream defaults. */
export function detectConnectedDreamProviders(options: {
  readonly env?: NodeJS.ProcessEnv
  readonly home?: string
  readonly disabledProviders?: readonly string[]
} = {}): Set<string> {
  const env = options.env ?? process.env
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir()
  const disabled = options.disabledProviders
    ? new Set(options.disabledProviders.map((p) => p.trim().toLowerCase()).filter(Boolean))
    : readDisabledProviders(home)
  const connected = new Set<string>()
  const rawAgentDir = env.PI_CODING_AGENT_DIR?.trim()
  const agentDir = rawAgentDir && (rawAgentDir.startsWith(home) || !env.HOME)
    ? rawAgentDir
    : join(home, ".rubato-pi", "agent")
  try {
    const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<string, unknown>
    for (const [provider, cred] of Object.entries(auth ?? {})) {
      const id = provider.toLowerCase()
      if (!disabled.has(id) && credentialHasSecret(cred)) connected.add(id)
    }
  } catch { /* no auth.json */ }
  const claudeAccount = env.RUBATO_CLAUDE_ACCOUNT?.trim() || "default"
  if (
    !disabled.has("anthropic")
    && (env.ANTHROPIC_OAUTH_TOKEN?.trim()
      || env.ANTHROPIC_API_KEY?.trim()
      || existsSync(join(home, ".claude", "auth", `setup-token-${claudeAccount}`)))
  ) {
    connected.add("anthropic")
  }
  if (!disabled.has("b-ai") && (env.B_AI_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim())) connected.add("b-ai")
  if (!disabled.has("opengateway") && env.OPENGATEWAY_API_KEY?.trim()) connected.add("opengateway")
  if (!disabled.has("google") && (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim())) connected.add("google")
  if (!disabled.has("xai") && env.XAI_API_KEY?.trim()) connected.add("xai")
  if (!disabled.has("nanogpt") && env.NANOGPT_API_KEY?.trim()) connected.add("nanogpt")
  if (!disabled.has("opencode") && env.OPENCODE_API_KEY?.trim()) connected.add("opencode")
  const rawState = env.RUBATO_T3_STATE_DIR?.trim()
  const rawT3Home = env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim()
  const state = rawState && (rawState.startsWith(home) || !env.HOME)
    ? rawState
    : join(
        rawT3Home && (rawT3Home.startsWith(home) || !env.HOME)
          ? rawT3Home
          : join(home, ".rubato", "t3-home"),
        "userdata",
      )
  try {
    const settings = JSON.parse(readFileSync(join(state, "settings.json"), "utf8")) as {
      providerInstances?: Record<string, { driver?: string; enabled?: boolean }>
    }
    if (
      !disabled.has("agy")
      && Object.values(settings?.providerInstances ?? {}).some((inst) => inst?.driver === "antigravity" && inst.enabled !== false)
    ) {
      connected.add("agy")
    }
  } catch { /* no settings.json */ }
  return connected
}

/** Resolve default dream ladder from connected, non-disabled providers only. */
export function resolveDefaultDreamModels(options: {
  readonly env?: NodeJS.ProcessEnv
  readonly home?: string
  readonly connected?: ReadonlySet<string>
  readonly disabledProviders?: readonly string[]
} = {}): DreamRung[] {
  const active = options.connected
    ? new Set([...options.connected].map((p) => p.trim().toLowerCase()))
    : detectConnectedDreamProviders(options)
  const matched = DEFAULT_DREAM_CANDIDATES.filter((c) => active.has(c.provider))
  if (matched.length === 0) return []
  const primary = matched.filter((c) => !c.standaloneOnly)
  const chosen = primary.length > 0 ? primary : matched
  return chosen.map(({ model, thinking }) => (thinking === undefined ? { model } : { model, thinking }))
}

/** `memory.dream.models` as launchable rungs, in order; entries that are not "<provider>/<id>" and repeats drop. */
export function dreamLadder(models: readonly RubatoMemoryDreamModel[]): DreamRung[] {
  const rungs: DreamRung[] = []
  for (const entry of models) {
    const { model, reasoning } = typeof entry === "string" ? { model: entry, reasoning: undefined } : entry
    if (!model.includes("/")) continue
    if (rungs.some((rung) => rung.model === model)) continue
    rungs.push(reasoning === undefined ? { model } : { model, thinking: reasoning })
  }
  return rungs
}
