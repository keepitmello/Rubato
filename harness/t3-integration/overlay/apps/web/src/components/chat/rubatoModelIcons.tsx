// Rubato: one picker instance (Rubato) carries models from many vendors, so a model
// row and the closed trigger show that model's vendor glyph and name instead of the
// instance's. The OpenCode glyph ships as plain data in its provider package; Grok's provider
// package is gone upstream, and its xAI mark lives on in provider-clients.
import { providerClients, xaiIcon } from "@t3tools/client-runtime/provider-clients";
import { ProviderDriverKind } from "@t3tools/contracts";
import type { SVGProps } from "react";
import { AntigravityIcon, ClaudeAI, CursorIcon, type Icon, KiroIcon, OpenAI } from "../Icons";
import { DeepSeekIcon } from "../DeepSeekIcon";
import { GeminiIcon } from "../GeminiIcon";
import { OpenGatewayIcon } from "../OpenGatewayIcon";
import { RubatoIcon } from "../RubatoIcon";
import { ZhipuIcon } from "../ZhipuIcon";
import type { ModelEsque } from "./providerIconUtils";
import { ProviderPackageIcon } from "./ProviderPackageIcon";

function packageIcon(driverKind: string): Icon {
  const icon = providerClients.get(ProviderDriverKind.make(driverKind))?.icon;
  return (props: SVGProps<SVGSVGElement>) =>
    icon ? <ProviderPackageIcon icon={icon} {...props} /> : <RubatoIcon {...props} />;
}
const GrokIcon: Icon = (props: SVGProps<SVGSVGElement>) => <ProviderPackageIcon icon={xaiIcon} {...props} />;
const OpenCodeIcon = packageIcon("opencode");

const VENDOR_ICONS: Record<string, Icon> = {
  "openai-codex": OpenAI,
  anthropic: ClaudeAI,
  agy: AntigravityIcon,
  xai: GrokIcon,
  "google-antigravity": AntigravityIcon,
  kiro: KiroIcon,
  cursor: CursorIcon,
  opencode: OpenCodeIcon,
  "b-ai": DeepSeekIcon,
  opengateway: OpenGatewayIcon,
  nanogpt: ZhipuIcon,
  "google-vertex": GeminiIcon,
  google: GeminiIcon,
};
// The company a model row names next to it, not the route id it was registered under.
const VENDOR_LABELS: Record<string, string> = {
  "openai-codex": "OpenAI",
  anthropic: "Anthropic",
  agy: "Antigravity",
  xai: "xAI",
  "google-antigravity": "Antigravity",
  kiro: "Kiro",
  cursor: "Cursor",
  opencode: "OpenCode",
  "b-ai": "b.ai",
  opengateway: "OpenGateway",
  nanogpt: "NanoGPT",
  "google-vertex": "Vertex AI",
  google: "Gemini API",
};

export function vendorForModel(model: Pick<ModelEsque, "slug" | "subProvider">): string | undefined {
  const sub = (model.subProvider ?? "").toLowerCase();
  if (sub && VENDOR_ICONS[sub]) return sub;
  const slug = model.slug.toLowerCase();
  const provider = slug.includes("/") ? slug.slice(0, slug.indexOf("/")) : "";
  return provider && VENDOR_ICONS[provider] ? provider : undefined;
}

/** Resolves the model maker's glyph from the model slug itself, regardless of harness/gateway. */
export function modelFamilyIcon(slug: string): Icon | null {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("deepseek")) return DeepSeekIcon;
  if (normalized.includes("gemini")) return GeminiIcon;
  if (normalized.includes("claude")) return ClaudeAI;
  if (normalized.includes("grok")) return GrokIcon;
  if (/(?:^|[/\-_])glm(?:$|[\-._0-9])/.test(normalized)) return ZhipuIcon;
  if (
    /(?:^|[/\-_])(?:gpt|chatgpt|o1|o3|o4)(?:$|[\-._0-9])/.test(normalized) ||
    normalized.includes("codex")
  ) {
    return OpenAI;
  }
  return null;
}

/** The model maker's glyph for a bare model id ("anthropic/claude-opus-5-5"), else its route's. */
export function modelVendorIcon(model: string | null | undefined): Icon | null {
  const slug = model?.trim() ?? "";
  if (!slug) return null;
  const familyIcon = modelFamilyIcon(slug);
  if (familyIcon) return familyIcon;
  const vendor = vendorForModel({ slug });
  return vendor ? (VENDOR_ICONS[vendor] ?? null) : null;
}

/** The model's vendor glyph; a Rubato model of no known vendor gets the Rubato mark. */
export function iconForProviderModel(
  driverKind: ProviderDriverKind,
  model: Pick<ModelEsque, "slug" | "subProvider">,
): Icon | null {
  // 하네스·게이트웨이는 길일 뿐이라 모델 자체의 회사 로고를 우선 쓴다.
  const familyIcon = modelFamilyIcon(model.slug);
  if (familyIcon) return familyIcon;
  const vendor = vendorForModel(model);
  return (vendor ? VENDOR_ICONS[vendor] : undefined) ?? (driverKind === "rubato-pi" ? RubatoIcon : null);
}

export function subProviderLabel(
  subProvider: string,
  model?: Pick<ModelEsque, "slug" | "subProvider">,
): string {
  const vendor = vendorForModel(model ?? { slug: "", subProvider });
  return VENDOR_LABELS[vendor ?? ""] || VENDOR_LABELS[subProvider.toLowerCase()] || subProvider;
}
