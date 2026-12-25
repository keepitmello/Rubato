// Shared project-scoped settings write coordinator for composite mobile server-settings pages
// (e.g. Git & Worktrees composing Source control + Worktrees + unified "Use defaults").
// Serializes mutations across all composed sections, observes real per-environment command
// outcomes, and tracks unacknowledged confirmed per-key deltas so concurrent whole-entry server
// patches never overwrite each other, apply failed writes, or drop edits on stale/delayed echoes.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  isNullableProjectSettingsOverride,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  type EnvironmentId,
  type ProjectScopedServerSettingKey,
  type ProjectSettingsOverrides,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  type ScopedMobileSettingsTarget,
} from "../settings/settings-scoped-server";
import type { RubatoSharedServerSettingsWriter } from "./rubatoMobileSectionFilter";

/** Returns the set of environment IDs whose update command actually succeeded. */
export type SettingsWriteExecutor = (
  targets: readonly ScopedMobileSettingsTarget[],
  writes: readonly {
    readonly environmentId: EnvironmentId;
    readonly patch: ServerSettingsPatch;
  }[],
) => Promise<ReadonlySet<EnvironmentId>>;

export type KeyDeltaOp =
  | { readonly kind: "set"; readonly value: unknown }
  | { readonly kind: "clear" };

export interface PendingKeyDelta {
  readonly op: KeyDeltaOp;
  /** The server project-override object ref when this delta was confirmed. */
  readonly preCommitServerRef: ProjectSettingsOverrides | undefined;
  /** True only when flipping a key back to match `preCommitServerRef` while an earlier delta was unacked. */
  readonly matchedPreCommit: boolean;
}

export type UnackedDeltasByTarget = Map<string, Map<ProjectScopedServerSettingKey, PendingKeyDelta>>;

export type CoordinatorOp =
  | { readonly kind: "patch"; readonly key: string; readonly patch: ServerSettingsPatch }
  | {
      readonly kind: "clear";
      readonly key: string;
      readonly keys: readonly ProjectScopedServerSettingKey[];
    };

export function targetScopeKey(targets: readonly ScopedMobileSettingsTarget[]): string {
  return targets
    .map((target) => `${target.environment.environmentId}:${target.projectId}`)
    .join(",");
}

/**
 * Enqueues an op in FIFO order, coalescing adjacent `patch` ops targeting the same selection
 * while preserving exact ordering across `clear` boundaries.
 */
export function enqueueCoordinatorOp(
  queue: readonly CoordinatorOp[],
  next: CoordinatorOp,
): CoordinatorOp[] {
  const last = queue.at(-1);
  if (next.kind === "patch" && last?.kind === "patch" && last.key === next.key) {
    return [...queue.slice(0, -1), { kind: "patch", key: next.key, patch: { ...last.patch, ...next.patch } }];
  }
  return [...queue, next];
}

function deltaValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function serverMatchesDelta(
  serverEntry: ProjectSettingsOverrides | undefined,
  key: ProjectScopedServerSettingKey,
  op: KeyDeltaOp,
): boolean {
  const hasKey =
    serverEntry !== undefined && Object.hasOwn(serverEntry, key) && serverEntry[key] !== undefined;
  if (op.kind === "clear") return !hasKey;
  return hasKey && deltaValuesEqual(serverEntry[key], op.value);
}

export function extractOpKeyDeltas(
  op: CoordinatorOp,
): readonly (readonly [ProjectScopedServerSettingKey, KeyDeltaOp])[] {
  if (op.kind === "clear") {
    return op.keys.map((key) => [key, { kind: "clear" as const }]);
  }
  const result: Array<readonly [ProjectScopedServerSettingKey, KeyDeltaOp]> = [];
  for (const [rawKey, value] of Object.entries(op.patch)) {
    if (
      !PROJECT_SCOPED_SERVER_SETTING_KEYS.includes(rawKey as ProjectScopedServerSettingKey)
    ) {
      continue;
    }
    const key = rawKey as ProjectScopedServerSettingKey;
    if (value === null && !isNullableProjectSettingsOverride(key)) {
      result.push([key, { kind: "clear" }]);
    } else {
      result.push([key, { kind: "set", value }]);
    }
  }
  return result;
}

/**
 * Prunes any confirmed per-key delta that the current server snapshot now reflects, while keeping
 * unacknowledged deltas (and flip-back deltas whose transition hasn't echoed yet) intact.
 */
export function pruneAcknowledgedDeltas(
  targets: readonly ScopedMobileSettingsTarget[],
  unacked: UnackedDeltasByTarget,
): void {
  if (unacked.size === 0) return;
  for (const target of targets) {
    if (target.projectId === null) continue;
    const targetKey = `${target.environment.environmentId}:${target.projectId}`;
    const keyMap = unacked.get(targetKey);
    if (!keyMap || keyMap.size === 0) continue;
    const currentServerEntry =
      target.environment.serverConfig.settings.projectSettingsOverrides[target.projectId];
    for (const [key, delta] of [...keyMap.entries()]) {
      const matchesNow = serverMatchesDelta(currentServerEntry, key, delta.op);
      if (matchesNow) {
        if (!delta.matchedPreCommit || currentServerEntry !== delta.preCommitServerRef) {
          keyMap.delete(key);
        }
      } else if (delta.matchedPreCommit) {
        keyMap.set(key, { ...delta, matchedPreCommit: false });
      }
    }
    if (keyMap.size === 0) unacked.delete(targetKey);
  }
}

/**
 * Prunes acknowledged deltas against `targets`, then reapplies all remaining unacknowledged
 * confirmed per-key deltas on top of each target's current server snapshot (preserving unrelated
 * fields like `defaultRuntimeMode`).
 */
export function rebaseTargetsWithUnackedDeltas(
  targets: readonly ScopedMobileSettingsTarget[],
  unacked: UnackedDeltasByTarget,
): readonly ScopedMobileSettingsTarget[] {
  pruneAcknowledgedDeltas(targets, unacked);
  if (unacked.size === 0) return targets;
  return targets.map((target) => {
    if (target.projectId === null) return target;
    const targetKey = `${target.environment.environmentId}:${target.projectId}`;
    const keyMap = unacked.get(targetKey);
    if (!keyMap || keyMap.size === 0) return target;
    const currentServerEntry =
      target.environment.serverConfig.settings.projectSettingsOverrides[target.projectId];
    const nextEntry: Record<string, unknown> = currentServerEntry ? { ...currentServerEntry } : {};
    for (const [key, delta] of keyMap.entries()) {
      if (delta.op.kind === "clear") {
        delete nextEntry[key];
      } else {
        nextEntry[key] = delta.op.value;
      }
    }
    const nextMap: Record<string, ProjectSettingsOverrides> = {
      ...target.environment.serverConfig.settings.projectSettingsOverrides,
    };
    if (Object.keys(nextEntry).length === 0) {
      delete nextMap[target.projectId];
    } else {
      nextMap[target.projectId] = nextEntry as ProjectSettingsOverrides;
    }
    return {
      ...target,
      environment: {
        ...target.environment,
        serverConfig: {
          ...target.environment.serverConfig,
          settings: {
            ...target.environment.serverConfig.settings,
            projectSettingsOverrides: nextMap,
          },
        },
      },
    };
  });
}

/**
 * Records confirmed per-key deltas ONLY for environments whose write actually succeeded.
 * Failed environments are discarded so a subsequent edit never applies a failed mutation.
 */
export function recordConfirmedDeltas(
  targets: readonly ScopedMobileSettingsTarget[],
  op: CoordinatorOp,
  succeededEnvs: ReadonlySet<EnvironmentId>,
  unacked: UnackedDeltasByTarget,
): void {
  if (succeededEnvs.size === 0) return;
  const deltas = extractOpKeyDeltas(op);
  if (deltas.length === 0) return;
  for (const target of targets) {
    if (target.projectId === null) continue;
    if (!succeededEnvs.has(target.environment.environmentId)) continue;
    const targetKey = `${target.environment.environmentId}:${target.projectId}`;
    const currentServerEntry =
      target.environment.serverConfig.settings.projectSettingsOverrides[target.projectId];
    let keyMap = unacked.get(targetKey);
    for (const [key, deltaOp] of deltas) {
      const hadPrior = keyMap?.has(key) ?? false;
      const matchesNow = serverMatchesDelta(currentServerEntry, key, deltaOp);
      if (matchesNow && !hadPrior) continue;
      if (!keyMap) {
        keyMap = new Map();
        unacked.set(targetKey, keyMap);
      }
      keyMap.set(key, {
        op: deltaOp,
        preCommitServerRef: currentServerEntry,
        matchedPreCommit: matchesNow,
      });
    }
  }
}

export function useRubatoSettingsWriteExecutor(): SettingsWriteExecutor {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "environment settings update",
    reportFailure: true,
  });

  return useCallback(
    async (targets, writes) => {
      const succeeded = new Set<EnvironmentId>();
      const outcomes = await Promise.all(
        writes.map(async (entry) => {
          const settled = await updateSettings({
            environmentId: entry.environmentId,
            input: { patch: entry.patch },
          }).then(
            (result) => ({ rejected: false as const, result }),
            (error: unknown) => ({ rejected: true as const, error }),
          );
          if (settled.rejected) {
            const label =
              targets.find((target) => target.environment.environmentId === entry.environmentId)
                ?.environment.label ?? entry.environmentId;
            return gt`${{ environment: label }}: ${{ error: settled.error instanceof Error ? settled.error.message : String(settled.error) }}`;
          }
          if (settled.result._tag === "Success") {
            succeeded.add(entry.environmentId);
            return null;
          }
          if (settled.result._tag !== "Failure" || isAtomCommandInterrupted(settled.result)) {
            return null;
          }
          const label =
            targets.find((target) => target.environment.environmentId === entry.environmentId)
              ?.environment.label ?? entry.environmentId;
          const error = squashAtomCommandFailure(settled.result);
          return gt`${{ environment: label }}: ${{ error: error instanceof Error ? error.message : String(error) }}`;
        }),
      );
      const failures = outcomes.filter((outcome) => outcome !== null);
      if (failures.length > 0) {
        Dialog.alert(gt`Could not save settings`, failures.join("\n\n"));
      }
      return succeeded;
    },
    [gt, updateSettings],
  );
}

export interface RubatoServerSettingsCoordinator extends RubatoSharedServerSettingsWriter {
  readonly clear: (keys: readonly ProjectScopedServerSettingKey[]) => void;
}

interface CoordinatorSnapshot {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly projectSelected: boolean;
  readonly targetsKey: string;
  readonly executeWrites: SettingsWriteExecutor;
}

interface CoordinatorState {
  latest: CoordinatorSnapshot;
  inFlight: boolean;
  queue: CoordinatorOp[];
  readonly unacked: UnackedDeltasByTarget;
}

async function runCoordinatorQueue(
  state: CoordinatorState,
  setPending: (pending: boolean) => void,
): Promise<void> {
  if (state.inFlight) return;
  state.inFlight = true;
  setPending(true);
  while (state.queue.length > 0) {
    const latest = state.latest;
    const [next, ...rest] = state.queue;
    state.queue = rest;
    if (!next || next.key !== latest.targetsKey) continue;
    if (
      latest.targets.length === 0 ||
      !latest.targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      continue;
    }
    const rebasedTargets = rebaseTargetsWithUnackedDeltas(latest.targets, state.unacked);
    const writes =
      next.kind === "clear"
        ? planMobileScopedSettingsClear(rebasedTargets, next.keys)
        : planMobileScopedSettingsPatch(rebasedTargets, latest.projectSelected, next.patch);
    if (writes.length === 0) continue;
    const succeededEnvs = await latest
      .executeWrites(rebasedTargets, writes)
      .catch(() => new Set<EnvironmentId>());
    if (next.key === state.latest.targetsKey && succeededEnvs.size > 0) {
      recordConfirmedDeltas(state.latest.targets, next, succeededEnvs, state.unacked);
    }
  }
  state.inFlight = false;
  setPending(false);
}

export function useRubatoServerSettingsCoordinator(params: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly projectSelected: boolean;
  readonly executeWrites?: SettingsWriteExecutor;
}): RubatoServerSettingsCoordinator {
  const { targets, projectSelected } = params;
  const defaultExecutor = useRubatoSettingsWriteExecutor();
  const executeWrites = params.executeWrites ?? defaultExecutor;
  const targetsKey = targetScopeKey(targets);
  const [pending, setPending] = useState(false);
  const stateRef = useRef<CoordinatorState>({
    latest: { targets, projectSelected, targetsKey, executeWrites },
    inFlight: false,
    queue: [],
    unacked: new Map(),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps event callbacks aligned with latest targets and prunes echoed deltas
  useEffect(() => {
    stateRef.current.latest = { targets, projectSelected, targetsKey, executeWrites };
    pruneAcknowledgedDeltas(targets, stateRef.current.unacked);
  }, [targets, projectSelected, targetsKey, executeWrites]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets optimistic cache when target selection changes
  useEffect(() => {
    stateRef.current.unacked.clear();
    stateRef.current.queue = [];
  }, [targetsKey]);

  const write = useCallback((patch: ServerSettingsPatch) => {
    const state = stateRef.current;
    const key = state.latest.targetsKey;
    state.queue = enqueueCoordinatorOp(state.queue, { kind: "patch", key, patch });
    void runCoordinatorQueue(state, setPending);
  }, []);

  const clear = useCallback((keys: readonly ProjectScopedServerSettingKey[]) => {
    const state = stateRef.current;
    const key = state.latest.targetsKey;
    state.queue = enqueueCoordinatorOp(state.queue, { kind: "clear", key, keys });
    void runCoordinatorQueue(state, setPending);
  }, []);

  return useMemo(() => ({ pending, write, clear }), [pending, write, clear]);
}
