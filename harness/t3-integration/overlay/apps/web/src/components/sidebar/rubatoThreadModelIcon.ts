import type { ProviderDriverKind } from "@t3tools/contracts";

import type { Icon } from "../Icons";
import { iconForProviderModel, modelFamilyIcon, vendorForModel } from "../chat/rubatoModelIcons";

/**
 * The model's company glyph for a thread card, tooltip, and command palette; the same mapping
 * the model picker uses. Any driver whose model names a known company (e.g. Gemini or Claude
 * running through Antigravity or Rubato) shows that model's logo. An unknown model returns null,
 * so the card falls back to its provider instance icon.
 */
export function threadModelIcon(driverKind: ProviderDriverKind | null, model: string): Icon | null {
  if (driverKind === null) return null;
  const slug = model.toLowerCase();
  if (!modelFamilyIcon(slug) && !vendorForModel({ slug })) {
    return null;
  }
  return iconForProviderModel(driverKind, { slug });
}
