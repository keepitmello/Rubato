// Rubato: resolve model glyphs by model family/vendor across drivers, matching the desktop
// mapping (overlay/apps/web/src/components/chat/rubatoModelIcons.tsx). Unknown models fall
// back to Rubato's mark on rubato-pi and to T3's own driver glyph elsewhere.

export type RubatoMark = "deepseek" | "gemini" | "kiro" | "opengateway" | "rubato" | "zhipu";
export type RubatoGlyph =
  | { readonly kind: "driver"; readonly driver: string }
  | { readonly kind: "mark"; readonly mark: RubatoMark };

const RUBATO_DRIVER = "rubato-pi";

// The model slug's first segment is the route (openai-codex/gpt-6.1-sol).
const DRIVER_BY_VENDOR: Readonly<Record<string, string>> = {
  "openai-codex": "codex",
  anthropic: "claudeAgent",
  agy: "antigravity",
  xai: "grok",
  "google-antigravity": "antigravity",
  cursor: "cursor",
  opencode: "opencode",
};
const MARK_BY_VENDOR: Readonly<Record<string, RubatoMark>> = {
  kiro: "kiro",
  "b-ai": "deepseek",
  opengateway: "opengateway",
  nanogpt: "zhipu",
  "google-vertex": "gemini",
  google: "gemini",
};

function modelFamilyGlyph(slug: string): RubatoGlyph | null {
  if (!slug) return null;
  if (slug.includes("deepseek")) return { kind: "mark", mark: "deepseek" };
  if (slug.includes("gemini")) return { kind: "mark", mark: "gemini" };
  if (slug.includes("claude")) return { kind: "driver", driver: "claudeAgent" };
  if (slug.includes("grok")) return { kind: "driver", driver: "grok" };
  if (/(?:^|[/\-_])glm(?:$|[-._0-9])/.test(slug)) return { kind: "mark", mark: "zhipu" };
  if (/(?:^|[/\-_])(?:gpt|chatgpt|o1|o3|o4)(?:$|[-._0-9])/.test(slug) || slug.includes("codex")) {
    return { kind: "driver", driver: "codex" };
  }
  return null;
}

/**
 * The glyph for a thread/picker model across drivers, matching the model's maker first
 * (e.g. Gemini or Claude on Antigravity or Rubato). Unknown models fall back to the Rubato
 * mark on rubato-pi and to T3's own driver glyph on every other driver.
 */
export function resolveRubatoGlyph(
  driver: string | null | undefined,
  model: string | null | undefined,
): RubatoGlyph | null {
  if (!driver) return null;
  const slug = (model ?? "").trim().toLowerCase();
  // A harness or gateway is only the road: a known model family keeps its maker's mark.
  const familyGlyph = modelFamilyGlyph(slug);
  if (familyGlyph) return familyGlyph;
  const vendor = slug.includes("/") ? slug.slice(0, slug.indexOf("/")) : "";
  const vendorDriver = DRIVER_BY_VENDOR[vendor];
  if (vendorDriver) return { kind: "driver", driver: vendorDriver };
  const vendorMark = MARK_BY_VENDOR[vendor];
  if (vendorMark) return { kind: "mark", mark: vendorMark };
  return driver === RUBATO_DRIVER ? { kind: "mark", mark: "rubato" } : null;
}
