import type { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { useCompanionActiveModelSelection } from "../../state/rubatoCompanion";
import {
  filterWebVisibleComposerProviders,
  isWebLegacyLocalAgyMigrating,
  normalizeWebLegacyAgySelection,
} from "./rubatoAgyPicker";
import { withEngineRouteModel } from "./rubatoEngineRouteModel";
import { useComposerProviderModel } from "./useComposerProviderModel";

type Input = Omit<Parameters<typeof useComposerProviderModel>[0], "candidateInstanceIds" | "lockedInstanceId"> & {
  threadId: ThreadId | undefined;
  runtimeInstanceId: ProviderInstanceId | null | undefined;
};

// Resolve companion and migration overrides together, before T3 ranks the draft candidates.
export function useRubatoComposerModel({ threadId, runtimeInstanceId, ...input }: Input) {
  const { providerStatuses, settings, threadModelSelection, projectModelSelection } = input;
  const companion = useCompanionActiveModelSelection(threadId);
  const thread = normalizeWebLegacyAgySelection(companion ?? threadModelSelection, providerStatuses, settings);
  const project = normalizeWebLegacyAgySelection(projectModelSelection, providerStatuses, settings);
  const lockedInstanceId = runtimeInstanceId ?? threadModelSelection?.instanceId;
  const migrating = isWebLegacyLocalAgyMigrating(lockedInstanceId, providerStatuses, settings);
  return useComposerProviderModel({
    ...input,
    providerStatuses: filterWebVisibleComposerProviders(withEngineRouteModel(providerStatuses, thread), settings),
    threadModelSelection: thread,
    projectModelSelection: project,
    candidateInstanceIds: [
      companion?.instanceId ?? (migrating ? undefined : runtimeInstanceId),
      thread?.instanceId,
      project?.instanceId,
    ],
    lockedProvider: companion || migrating ? null : input.lockedProvider,
    lockedInstanceId: companion || migrating ? undefined : lockedInstanceId,
  });
}
