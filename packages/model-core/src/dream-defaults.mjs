/**
 * Per-provider dream defaults in priority order. `resolveDefaultDreamModels` keeps only providers
 * the user actually has connected and enabled (`providers.disabled` respected).
 */
export const DEFAULT_DREAM_CANDIDATES = Object.freeze([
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

export function connectedDreamModels(active) {
  const matched = DEFAULT_DREAM_CANDIDATES.filter((c) => active.has(c.provider))
  if (matched.length === 0) return []
  const primary = matched.filter((c) => !c.standaloneOnly)
  const chosen = primary.length > 0 ? primary : matched
  return chosen.map(({ model, thinking }) => (thinking === undefined ? { model } : { model, thinking }))
}
