// The company (or service) name a Rubato model row shows next to it. The engine registers models
// under route ids ("openai-codex", "agy"); people know them as OpenAI, Antigravity. The desktop
// picker and the phone's model lists read this one map.

const LABELS: Readonly<Record<string, string>> = {
  "openai-codex": "OpenAI",
  anthropic: "Anthropic",
  agy: "Antigravity",
  "google-antigravity": "Antigravity",
  xai: "xAI",
  kiro: "Kiro",
  cursor: "Cursor",
  opencode: "OpenCode",
  "b-ai": "b.ai",
  opengateway: "OpenGateway",
  nanogpt: "NanoGPT",
  "google-vertex": "Vertex AI",
  google: "Gemini API",
};

/** The label for a route id, or null when the map does not name it. */
export function rubatoProviderLabelOf(route: string | null | undefined): string | null {
  const key = route?.trim().toLowerCase() ?? "";
  return key ? (LABELS[key] ?? null) : null;
}

/** The label for a model row's route, falling back to the route as given. */
export function rubatoProviderLabel(route: string | null | undefined): string {
  return rubatoProviderLabelOf(route) ?? route?.trim() ?? "";
}
