/**
 * The leads companions started that are at work now, by companion, for the sidebar's Working
 * section (RubatoCompanionWork.tsx). The thread list leaves companion work out
 * (rubatoSidebarCompanionWork.ts) so a room's errands do not crowd it; while one runs, Working shows
 * it under its companion, and when it ends it leaves, as the companion reports it in its room. The
 * phone reads the same rules (packages/shared rubatoCompanionWorkThreads.ts).
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type CompanionLead as SharedCompanionLead,
  type CompanionLeadGroup as SharedCompanionLeadGroup,
  companionLeadGroups,
} from "@t3tools/shared/rubatoCompanionWorkThreads";
import { useEffect, useMemo, useState } from "react";

import { useQuietThreadShells } from "./entities";
import { useRubatoCompanion } from "./rubatoCompanion";
import { useHiddenCompanionWork, useWorkingDismissedByEnvironment } from "./rubatoSidebarCompanionWork";
import { type WorkingAgent, useWorkingAgents } from "./rubatoWorkingAgents";

export type CompanionLead = SharedCompanionLead<EnvironmentThreadShell, WorkingAgent>;
export type CompanionLeadGroup = SharedCompanionLeadGroup<EnvironmentThreadShell, WorkingAgent>;

const NO_AGENTS: readonly WorkingAgent[] = [];

export const threadKeyOfLead = (lead: CompanionLead) =>
  scopedThreadKey(scopeThreadRef(lead.thread.environmentId, lead.thread.id));

/** The companions' leads at work, by companion. */
export function useCompanionLeadGroups(): CompanionLeadGroup[] {
  const work = useHiddenCompanionWork(useQuietThreadShells());
  const agents = useWorkingAgents();
  const { companions } = useRubatoCompanion();
  const dismissedByEnvironment = useWorkingDismissedByEnvironment();
  const [now, setNow] = useState(() => Date.now());
  const hasWork = work.length > 0;
  useEffect(() => {
    if (!hasWork) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [hasWork]);
  return useMemo(
    () =>
      companionLeadGroups(
        work,
        (thread) => agents.get(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))) ?? NO_AGENTS,
        companions,
        { now, dismissedByEnvironment },
      ),
    [work, agents, companions, now, dismissedByEnvironment],
  );
}
