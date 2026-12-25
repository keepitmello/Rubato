import { isClaudeFable5Model, isClaudeOpus5Model, isGrok47Model } from "./model-family-detectors"

export const MODEL_DEFAULT_EFFORT_SOURCE = "model-default" as const
export const MANUAL_OVERRIDE_EFFORT_SOURCE = "manual-override" as const

export const EFFORT_SOURCES = [MODEL_DEFAULT_EFFORT_SOURCE, MANUAL_OVERRIDE_EFFORT_SOURCE] as const
export type EffortSource = (typeof EFFORT_SOURCES)[number]

export type ConfiguredModelEffort = "medium" | "high"

export type ResolvedModelEffort = {
  readonly effort: string
  readonly effortSource: EffortSource
}

function providerAndId(model: string): { readonly provider: string; readonly id: string } {
  const slash = model.indexOf("/")
  if (slash <= 0 || slash === model.length - 1) {
    return { provider: "", id: model.trim().toLowerCase() }
  }
  const provider = model.slice(0, slash).toLowerCase()
  let id = model.slice(slash + 1).toLowerCase()
  if (provider === "agy") {
    const accountSlash = id.indexOf("/")
    if (accountSlash > 0 && accountSlash < id.length - 1) {
      id = id.slice(accountSlash + 1)
    }
  }
  return { provider, id }
}

function isSolModel(model: string): boolean {
  const id = providerAndId(model).id
  return id.startsWith("gpt-5.6-sol") || id.startsWith("gpt-5-6-sol") || id.startsWith("gpt-6-sol") || id.startsWith("gpt-6.1-sol") || id.startsWith("gpt-6.2-sol")
}

function isAntigravityFlash(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return provider === "google-antigravity" && id === "gemini-3.8-flash"
}

/** agy opens a new session on gemini-4-neon-high (session/new currentModelId, 1.5.13). */
function isAntigravityNeon(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google-antigravity" || provider === "agy") && id === "gemini-4-neon"
}

/** Vertex's own default thinking level for gemini-4-argon is MEDIUM (model card); Antigravity serves it at 2 (MEDIUM). */
function isGemini4Argon(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google-vertex" || provider === "google-antigravity" || provider === "agy") && id === "gemini-4-argon"
}

/** Antigravity serves gemini-4-carbon at MEDIUM by default (low/medium/high). */
function isGemini4Carbon(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google-antigravity" || provider === "agy") && id === "gemini-4-carbon"
}

/** Antigravity serves gemini-4-hydrogen at thinkingLevel 2 (MEDIUM) by default. */
function isGemini4Hydrogen(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google" || provider === "google-antigravity" || provider === "agy") && id === "gemini-4-hydrogen"
}

/** Antigravity lists gemini-helium-high first in its catalog (low/medium/high/xhigh). */
function isGeminiHelium(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google" || provider === "google-antigravity" || provider === "agy") && id === "gemini-helium"
}

/** Antigravity opens Claude Opus 5.5 and Sonnet 5.5 at thought_level "high" (low/medium/high). */
function isAntigravityClaude(model: string): boolean {
  const { provider, id } = providerAndId(model)
  return (provider === "google-antigravity" || provider === "agy") && (id === "claude-opus-5-5" || id === "claude-sonnet-5-5")
}

/**
 * Seeded model-owned effort. Callers omit effort unless they need a manual override.
 *
 * [Assumption] `google-antigravity/gemini-3.8-flash` starts at medium because Rubato is
 * not using `low` as a seeded default.
 */
export function configuredModelEffort(model: string): ConfiguredModelEffort | undefined {
  if (typeof model !== "string" || model.trim().length === 0) return undefined
  if (/^(?:anthropic\/)?claude-(?:opus|sonnet)-5-6(?:-sub2?)?$/i.test(model)) return "medium"
  if (isSolModel(model) || isAntigravityFlash(model) || isGemini4Argon(model) || isGemini4Carbon(model) || isGemini4Hydrogen(model)) return "medium"
  if (isClaudeOpus5Model(model) || isClaudeFable5Model(model) || isGrok47Model(model) || isAntigravityNeon(model) || isGeminiHelium(model) || isAntigravityClaude(model)) return "high"
  return undefined
}

export function resolveModelEffort(model: string, explicit?: string): ResolvedModelEffort | undefined {
  if (typeof explicit === "string" && explicit.length > 0) {
    return { effort: explicit, effortSource: MANUAL_OVERRIDE_EFFORT_SOURCE }
  }
  const effort = configuredModelEffort(model)
  if (effort === undefined) return undefined
  return { effort, effortSource: MODEL_DEFAULT_EFFORT_SOURCE }
}
