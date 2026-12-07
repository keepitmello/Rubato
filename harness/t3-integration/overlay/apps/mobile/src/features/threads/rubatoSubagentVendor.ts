// Rubato: one Rubato provider carries every company's models, so a subagent names the company
// its model runs through ("Anthropic · Opus 5.5"), the name the model picker shows
// (@t3tools/shared/rubatoProviderLabels), instead of the provider's own name. Other drivers
// keep T3's instance name.
import { rubatoProviderLabelOf } from "@t3tools/shared/rubatoProviderLabels";

const RUBATO_DRIVER = "rubato-pi";

type CatalogModel = { readonly slug: string; readonly subProvider?: string | null | undefined };

/** The company label for a Rubato subagent's model, or null to keep the provider's name. */
export function rubatoSubagentVendor(
  driver: string | null | undefined,
  models: ReadonlyArray<CatalogModel> | null | undefined,
  model: string | null | undefined,
): string | null {
  if (driver !== RUBATO_DRIVER) return null;
  const slug = model?.trim() ?? "";
  if (!slug) return null;
  const route =
    models?.find((candidate) => candidate.slug === slug)?.subProvider ??
    (slug.includes("/") ? slug.slice(0, slug.indexOf("/")) : null);
  return rubatoProviderLabelOf(route);
}
