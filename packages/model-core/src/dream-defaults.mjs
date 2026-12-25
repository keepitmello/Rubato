/**
 * Per-provider dream defaults in priority order. `resolveDefaultDreamModels` keeps only providers
 * the user actually has connected and enabled (`providers.disabled` respected).
 */
export const DEFAULT_DREAM_CANDIDATES = Object.freeze([
  { provider: "openai-codex", model: "openai-codex/gpt-6.2-sol", thinking: "medium" },
  { provider: "agy", model: "agy/gemini-helium", thinking: "medium" },
  { provider: "anthropic", model: "anthropic/claude-haiku-5-5", thinking: "off" },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", thinking: "medium" },
  { provider: "opengateway", model: "opengateway/deepseek/deepseek-v4.1-flash-eco", thinking: "low" },
  { provider: "xai", model: "xai/grok-4.7", thinking: "medium" },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", thinking: "medium" },
  { provider: "cursor", model: "cursor/grok-4.7", thinking: "low", standaloneOnly: true },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free" },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", thinking: "low" },
])

// Onboarding used to copy a filtered slice of this order into the user config.
// Recognize that snapshot even when there is no allocation file with a version.
const V6_ORDER = ["b-ai", "opengateway", "xai", "anthropic", "agy", "openai-codex",
  "google", "google-vertex", "cursor", "opencode", "nanogpt"]
const LEGACY_DREAM_CANDIDATES = Object.freeze([
  ...DEFAULT_DREAM_CANDIDATES,
  { provider: "agy", model: "agy/main/gemini-helium", thinking: "medium" },
  { provider: "google", model: "google/gemini-4-hydrogen", thinking: "medium" },
])

export function matchesLegacyDreamDefaults(models) {
  if (!Array.isArray(models) || !models.length) return false
  let previous = -1
  return models.every((entry) => {
    if (!entry || typeof entry !== "object") return false
    const candidate = LEGACY_DREAM_CANDIDATES.find((item) => item.model === entry.model && item.thinking === entry.reasoning)
    if (!candidate || (candidate.standaloneOnly && models.length !== 1)) return false
    const index = V6_ORDER.indexOf(candidate.provider)
    if (index <= previous) return false
    previous = index
    return true
  })
}

export function connectedDreamModels(active) {
  const matched = DEFAULT_DREAM_CANDIDATES.filter((c) => active.has(c.provider))
  if (matched.length === 0) return []
  const primary = matched.filter((c) => !c.standaloneOnly)
  const chosen = primary.length > 0 ? primary : matched
  return chosen.map(({ model, thinking }) => (thinking === undefined ? { model } : { model, thinking }))
}
