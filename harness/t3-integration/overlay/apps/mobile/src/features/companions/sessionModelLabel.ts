import type { ModelSelection } from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";

export function sessionModelLabel(model: string | null | undefined, effort?: string | null): string {
  const bare = model?.trim().split("/").at(-1);
  if (!bare) return "";
  const formatted = formatModelSlugName(bare);
  const compact = /^(?:gpt|gemini)[ -]+(?:(\d+(?:\.\d+)?)[ -]+(sol|astra|luna|neon|carbon|argon|hydrogen)|(helium))(?:[ -]+(minimal|low|medium|high|xhigh|max))?$/i.exec(formatted);
  const level = effort?.trim().toLowerCase();
  if (compact) return [compact[1], (compact[2] ?? compact[3])?.toLowerCase(), level || compact[4]?.toLowerCase()].filter(Boolean).join(" ");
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
