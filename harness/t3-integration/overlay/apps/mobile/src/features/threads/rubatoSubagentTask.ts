import type { OrchestrationV2ProviderRef } from "@t3tools/contracts";

/** The provider-pi adapter names a Rubato agent's card `rubato:subagent:<task id>` (rubatoExtensions.ts). */
const RUBATO_SUBAGENT = /^rubato:subagent:([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/** The task id of a Rubato agent's card; null for any other provider's subagent. */
export function rubatoSubagentTaskId(ref: Pick<OrchestrationV2ProviderRef, "nativeId"> | null | undefined): string | null {
  return RUBATO_SUBAGENT.exec(ref?.nativeId ?? "")?.[1] ?? null;
}
