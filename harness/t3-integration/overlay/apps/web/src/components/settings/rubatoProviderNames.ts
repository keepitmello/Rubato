// What Rubato's providers are called on screen: Settings > Providers and the first-run page.
// `rubato auth` names providers for the terminal; these name what people pick.

/** Settings > Providers' entry for the Google logins that run Gemini over official agy ACP. */
export const ANTIGRAVITY_ACP_NAV_ID = "antigravity-acp";

export const DISPLAY_NAME: Record<string, string> = {
  anthropic: "Claude",
  "openai-codex": "Codex",
  [ANTIGRAVITY_ACP_NAV_ID]: "Antigravity ACP",
  xai: "Grok",
  cursor: "Cursor",
  "b-ai": "b.ai",
  opengateway: "OpenGateway",
  nanogpt: "NanoGPT",
  "google-vertex": "Vertex AI",
  kiro: "Kiro",
  "google-antigravity": "Antigravity",
  opencode: "OpenCode",
};

export const DISPLAY_ORDER = [
  "anthropic",
  "openai-codex",
  ANTIGRAVITY_ACP_NAV_ID,
  "xai",
  "cursor",
  "b-ai",
  "opengateway",
  "nanogpt",
  "google-vertex",
  "kiro",
  "opencode",
];

/** The company behind a provider's models, where one company makes them; gateways have none. */
export const COMPANY: Record<string, string> = {
  anthropic: "Anthropic",
  "openai-codex": "OpenAI",
  [ANTIGRAVITY_ACP_NAV_ID]: "Google",
  xai: "xAI",
  "b-ai": "DeepSeek",
  "google-vertex": "Google",
  "google-antigravity": "Google",
};

/** Place in DISPLAY_ORDER; providers it does not name come last. */
export function displayRank(id: string): number {
  const index = DISPLAY_ORDER.indexOf(id);
  return index < 0 ? DISPLAY_ORDER.length : index;
}
