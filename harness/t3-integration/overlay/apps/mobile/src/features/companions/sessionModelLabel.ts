import type { ModelSelection } from "@t3tools/contracts";
import { formatModelSlugName, rubatoAgyModelLabels } from "@t3tools/shared/model";

export function sessionModelLabel(model: string | null | undefined, effort?: string | null): string {
  const bare = model?.trim().split("/").at(-1);
  if (!bare) return "";
  const formatted = formatModelSlugName(bare);
  const rawLevel = effort?.trim().toLowerCase();
  const isAgyRoute = /^(?:agy|rubato-agy-(?:cli|profile))\//i.test(model?.trim() ?? "");
  const gemini = /^(gemini[ -].+?)(?:[ -](minimal|low|medium|high|xhigh|max))?$/i.exec(bare);
  const level = rawLevel && !(rawLevel === "off" && (gemini !== null || isAgyRoute)) ? rawLevel : undefined;
  if (gemini) {
    const label = rubatoAgyModelLabels[gemini[1]!.toLowerCase().replaceAll(" ", "-")];
    if (label) return [label, level || gemini[2]?.toLowerCase()].filter(Boolean).join(" ");
  }
  const compact = /^gpt[ -]+(\d+(?:\.\d+)?)[ -]+(sol|astra|luna)(?:[ -]+(minimal|low|medium|high|xhigh|max))?$/i.exec(formatted);
  if (compact) return [compact[1], compact[2]?.toLowerCase(), level || compact[3]?.toLowerCase()].filter(Boolean).join(" ");
  return level && !formatted.toLowerCase().endsWith(` ${level}`)
    ? `${formatted} ${level}` : formatted;
}

export function sessionSelectionLabel(selection: Pick<ModelSelection, "model" | "options">, launchEffort?: string | null): string {
  for (const id of ["reasoningEffort", "thinking", "thought_level"]) {
    const value = selection.options?.find((option) => option.id === id)?.value;
    if (typeof value === "string" && value.trim()) return sessionModelLabel(selection.model, value);
  }
  return sessionModelLabel(selection.model, launchEffort);
}
