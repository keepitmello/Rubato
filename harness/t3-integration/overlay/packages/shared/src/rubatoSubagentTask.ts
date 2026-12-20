import type { OrchestrationV2ProviderRef, OrchestrationV2TurnItem } from "@t3tools/contracts";

/** The provider-pi adapter names a Rubato agent's card `rubato:subagent:<task id>` (rubatoExtensions.ts). */
const RUBATO_SUBAGENT = /^rubato:subagent:([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/** The task id of a Rubato agent's card; null for any other provider's subagent. */
export function rubatoSubagentTaskId(ref: Pick<OrchestrationV2ProviderRef, "nativeId"> | null | undefined): string | null {
  return RUBATO_SUBAGENT.exec(ref?.nativeId ?? "")?.[1] ?? null;
}

/** Pi emits a native row per child instead of a successful team_create tool row.
 * These and nested launches remain navigation targets after the lead settles. */
export function isRubatoLaunchRow(item: OrchestrationV2TurnItem): boolean {
  return item.type === "subagent" &&
    (item.id?.startsWith("agent-launch:") || rubatoSubagentTaskId(item.nativeItemRef) !== null);
}

/** One card per team, even when members arrive in separate groups or turns.
 * Without a roster keep the ordinary clickable subagent, never an empty placeholder. */
export function nativeTeamSlot<T extends { readonly members?: readonly string[] }>(
  item: OrchestrationV2TurnItem,
  teams: readonly T[] | undefined,
): T | "covered" | null {
  const id = item.type === "subagent" ? rubatoSubagentTaskId(item.nativeItemRef) : null;
  if (!id) return null;
  const team = teams?.find((entry) => entry.members?.includes(id));
  if (!team) return null;
  return team.members?.[0] === id ? team : "covered";
}
