/**
 * Rubato: server-side safety net for legacy local-AGY Antigravity -> unified Pi migration.
 *
 * 1. If an older client or stale command still dispatches/launches with a local-AGY `antigravity`
 *    `ModelSelection` while `rubato-pi` serves unified `agy/*` models, rewrites the selection onto
 *    the matching `rubato-pi` `agy/<alias>/<model>` route (translating `thought_level` -> `reasoningEffort`).
 * 2. When a legacy local-AGY thread hands off to a brand-new Pi session (whether initiated by an
 *    updated client or by the server safety net), preserves either its saved `/system-prompt`
 *    (`rubato-agy-prompts`) or its custom `RUBATO_LOCAL_AGY_AGENT` prompt (e.g. Helena) via
 *    `bridge.prepareSessionPrompt`, falling back cleanly without error if the agent file is gone.
 *
 * Non-local Antigravity instances (without `RUBATO_LOCAL_AGY_AGENT`) are never modified.
 */
import {
  ProviderInstanceId,
  type ModelSelection,
  type OrchestrationV2Command,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import {
  customLocalAgyAgentOf,
  isLocalAgyInstanceConfig,
  mapLegacyLocalAgySelection,
} from "@t3tools/shared/rubatoAgyAccounts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { rubatoBridgeFor, type PiBridge } from "../provider/Drivers/RubatoPiDriver.ts";
import { agyThreadPrompt } from "../provider/RubatoAgyThreadPrompt.ts";
import { resolveCustomAgyAgentPrompt, sessionPromptPlaces } from "../provider/session-prompts.mjs";
import { ServerSettingsService } from "../serverSettings.ts";
import type * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

type Instances = Parameters<typeof mapLegacyLocalAgySelection>[1]["instances"];

export interface LegacyAgyServerContext {
  readonly settings: Pick<ServerSettings, "providerInstances" | "rubatoAccountNames">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly bridgeForInstance: (instanceId: ProviderInstanceId) => PiBridge | undefined;
}

export interface MappedServerSelection {
  readonly selection: ModelSelection;
  readonly sourceInstanceId: ProviderInstanceId;
  readonly customAgent: string | null;
}

export function mapServerLegacyAgySelection(
  selection: ModelSelection | null | undefined,
  context: Pick<LegacyAgyServerContext, "settings" | "providers">,
): MappedServerSelection | null {
  if (!selection) return null;
  const mapped = mapLegacyLocalAgySelection(selection, {
    instances: context.settings.providerInstances as Instances,
    accountNames: context.settings.rubatoAccountNames,
    providers: context.providers,
  });
  if (!mapped) return null;
  return {
    selection: {
      instanceId: ProviderInstanceId.make(mapped.selection.instanceId),
      model: mapped.selection.model,
      ...(mapped.selection.options ? { options: mapped.selection.options } : {}),
    },
    sourceInstanceId: selection.instanceId,
    customAgent: mapped.customAgent,
  };
}

/**
 * Resolves which prompt (saved per-thread `/system-prompt` first, then custom `RUBATO_LOCAL_AGY_AGENT`
 * such as Helena) should be carried onto a new Pi session when migrating a legacy local-AGY thread,
 * and registers it with `bridge.prepareSessionPrompt`. Never throws on missing agent files or already-started sessions.
 */
export async function prepareCustomAgentPromptOnBridge(input: {
  readonly bridge: Pick<PiBridge, "hasSession" | "prepareSessionPrompt">;
  readonly threadId: string;
  readonly savedPrompt?: { readonly text: string; readonly label?: string | undefined } | null | undefined;
  readonly customAgent?: string | null | undefined;
  readonly promptPlaces?: Pick<ReturnType<typeof sessionPromptPlaces>, "agyAgentsDir"> | undefined;
}): Promise<boolean> {
  if (input.bridge.hasSession(input.threadId)) return false;
  try {
    if (input.savedPrompt?.text && input.savedPrompt.text.trim().length > 0) {
      await input.bridge.prepareSessionPrompt(input.threadId, {
        text: input.savedPrompt.text,
        ...(input.savedPrompt.label ? { label: input.savedPrompt.label } : {}),
      });
      return true;
    }
    if (input.customAgent) {
      const resolved = await resolveCustomAgyAgentPrompt(
        input.customAgent,
        input.promptPlaces ?? sessionPromptPlaces(),
      );
      if (resolved) {
        await input.bridge.prepareSessionPrompt(input.threadId, {
          text: resolved.text,
          label: resolved.label,
        });
        return true;
      }
    }
  } catch {
    // Clean fallback: a missing/unreadable agent file or already-started Pi session never blocks migration.
  }
  return false;
}

const readServerContext = Effect.gen(function* () {
  const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);
  const registryOpt = yield* Effect.serviceOption(ProviderInstanceRegistry);
  if (Option.isNone(settingsOpt) || Option.isNone(registryOpt)) return null;
  const settings = yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null));
  if (!settings) return null;
  const liveInstances = yield* registryOpt.value.listInstances.pipe(Effect.orElseSucceed(() => []));
  const providers = yield* Effect.forEach(liveInstances, (inst) =>
    inst.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null)),
  ).pipe(Effect.map((items) => items.filter((item): item is ServerProvider => item !== null)));
  const byId = new Map(liveInstances.map((inst) => [inst.instanceId, inst] as const));
  return {
    settings,
    providers,
    bridgeForInstance: (instanceId: ProviderInstanceId) => {
      const inst = byId.get(instanceId);
      return inst ? rubatoBridgeFor(inst) : undefined;
    },
  } satisfies LegacyAgyServerContext;
});

const readLegacyAgySourceForThread = Effect.fn("RubatoLegacyAgyMigration.readLegacyAgySourceForThread")(
  function* (threadId: ThreadId, instances: Instances) {
    const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
    if (Option.isNone(sqlOpt)) return null;
    const sql = sqlOpt.value;
    const rows = yield* sql<{ readonly provider_instance_id: string; readonly driver: string }>`
      SELECT pt.provider_instance_id, pt.driver
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_provider_threads pt
        ON pt.provider_thread_id = t.active_provider_thread_id
      WHERE t.thread_id = ${threadId}
    `.pipe(Effect.orElseSucceed(() => []));
    const active = rows[0];
    if (!active || active.driver !== "antigravity") return null;
    if (!isLocalAgyInstanceConfig(instances?.[active.provider_instance_id])) return null;
    return active.provider_instance_id as ProviderInstanceId;
  },
);

const maybePrepareMigrationPrompt = Effect.fn("RubatoLegacyAgyMigration.maybePrepareMigrationPrompt")(
  function* (input: {
    readonly context: LegacyAgyServerContext;
    readonly threadId: ThreadId;
    readonly targetInstanceId: ProviderInstanceId;
    readonly explicitSourceInstanceId?: ProviderInstanceId | undefined;
  }) {
    const bridge = input.context.bridgeForInstance(input.targetInstanceId);
    if (!bridge || bridge.hasSession(input.threadId)) return;
    const instances = input.context.settings.providerInstances as Instances;
    const sourceInstanceId =
      input.explicitSourceInstanceId && isLocalAgyInstanceConfig(instances?.[input.explicitSourceInstanceId])
        ? input.explicitSourceInstanceId
        : yield* readLegacyAgySourceForThread(input.threadId, instances);
    if (!sourceInstanceId) return;

    let savedPrompt: { readonly text: string; readonly label?: string | undefined } | null = null;
    const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
    const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (Option.isSome(sqlOpt) && Option.isSome(configOpt)) {
      const saved = yield* agyThreadPrompt(
        sqlOpt.value,
        configOpt.value.stateDir,
        input.threadId,
      ).pipe(Effect.orElseSucceed(() => null));
      if (saved && typeof saved.text === "string" && saved.text.trim().length > 0) {
        savedPrompt = {
          text: saved.text,
          ...(typeof saved.label === "string" ? { label: saved.label } : {}),
        };
      }
    }
    const customAgent = customLocalAgyAgentOf(instances?.[sourceInstanceId]);
    if (!savedPrompt && !customAgent) return;
    yield* Effect.promise(() =>
      prepareCustomAgentPromptOnBridge({
        bridge,
        threadId: input.threadId,
        savedPrompt,
        customAgent,
      }),
    );
  },
);

const isInternalSameProviderContinuation = (
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
): boolean =>
  command.restartContinuationOfRunId !== undefined ||
  command.usageLimitContinuationOfRunId !== undefined ||
  command.idleCompaction !== undefined;

/**
 * Server-side safety net for `ThreadMessageIntake.dispatchCommand`:
 * - Rewrites any local-AGY `ModelSelection` (from older clients or stale thread state) to `rubato-pi`
 *   when unified `agy/*` models are available.
 * - Preserves saved `/system-prompt` or custom `RUBATO_LOCAL_AGY_AGENT` prompts on handoff into Pi.
 */
export const normalizeDispatchCommandForLegacyAgy = Effect.fn(
  "RubatoLegacyAgyMigration.normalizeDispatchCommandForLegacyAgy",
)(function* (command: OrchestrationV2Command): Effect.fn.Return<OrchestrationV2Command> {
  if (
    command.type !== "message.dispatch" &&
    command.type !== "thread.model-selection.set" &&
    command.type !== "queued-run.edit"
  ) {
    return command;
  }
  const context = yield* readServerContext;
  if (!context) return command;

  if (command.type === "thread.model-selection.set") {
    const mapped = mapServerLegacyAgySelection(command.modelSelection, context);
    return mapped ? { ...command, modelSelection: mapped.selection } : command;
  }

  if (command.type === "queued-run.edit") {
    if (command.modelSelection === undefined) return command;
    const mapped = mapServerLegacyAgySelection(command.modelSelection, context);
    if (!mapped) return command;
    yield* maybePrepareMigrationPrompt({
      context,
      threadId: command.threadId,
      targetInstanceId: mapped.selection.instanceId,
      explicitSourceInstanceId: mapped.sourceInstanceId,
    });
    return { ...command, modelSelection: mapped.selection };
  }

  // `message.dispatch`
  if (isInternalSameProviderContinuation(command)) return command;

  let effectiveSelection = command.modelSelection;
  if (effectiveSelection === undefined) {
    const threadsOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
    if (Option.isSome(threadsOpt)) {
      const record = yield* threadsOpt.value
        .getThreadRecords(command.threadId, [])
        .pipe(Effect.orElseSucceed(() => null));
      effectiveSelection = record?.thread?.modelSelection;
    }
  }

  const mapped = mapServerLegacyAgySelection(effectiveSelection, context);
  const nextCommand = mapped ? { ...command, modelSelection: mapped.selection } : command;
  const targetInstanceId = (nextCommand.modelSelection ?? effectiveSelection)?.instanceId;
  if (targetInstanceId) {
    yield* maybePrepareMigrationPrompt({
      context,
      threadId: command.threadId,
      targetInstanceId,
      explicitSourceInstanceId: mapped?.sourceInstanceId,
    });
  }
  return nextCommand;
});

/** Server-side safety net for `ThreadMessageIntake.sendToThread`. */
export const normalizeSendInputForLegacyAgy = Effect.fn(
  "RubatoLegacyAgyMigration.normalizeSendInputForLegacyAgy",
)(function* (
  input: ThreadManagement.ThreadManagementSendInput,
): Effect.fn.Return<ThreadManagement.ThreadManagementSendInput> {
  const context = yield* readServerContext;
  if (!context) return input;

  let effectiveSelection = input.modelSelection;
  if (effectiveSelection === undefined) {
    const threadsOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
    if (Option.isSome(threadsOpt)) {
      const record = yield* threadsOpt.value
        .getThreadRecords(input.threadId, [])
        .pipe(Effect.orElseSucceed(() => null));
      effectiveSelection = record?.thread?.modelSelection;
    }
  }

  const mapped = mapServerLegacyAgySelection(effectiveSelection, context);
  const nextInput = mapped ? { ...input, modelSelection: mapped.selection } : input;
  const targetInstanceId = (nextInput.modelSelection ?? effectiveSelection)?.instanceId;
  if (targetInstanceId) {
    yield* maybePrepareMigrationPrompt({
      context,
      threadId: input.threadId,
      targetInstanceId,
      explicitSourceInstanceId: mapped?.sourceInstanceId,
    });
  }
  return nextInput;
});

/** Server-side safety net for `ThreadMessageIntake.launchThread`. */
export const normalizeLaunchInputForLegacyAgy = Effect.fn(
  "RubatoLegacyAgyMigration.normalizeLaunchInputForLegacyAgy",
)(function* (
  input: ThreadLaunch.ThreadLaunchInput,
): Effect.fn.Return<ThreadLaunch.ThreadLaunchInput> {
  if (!input.modelSelection) return input;
  const context = yield* readServerContext;
  if (!context) return input;
  const mapped = mapServerLegacyAgySelection(input.modelSelection, context);
  if (!mapped) return input;
  if (input.threadId !== undefined) {
    yield* maybePrepareMigrationPrompt({
      context,
      threadId: input.threadId,
      targetInstanceId: mapped.selection.instanceId,
      explicitSourceInstanceId: mapped.sourceInstanceId,
    });
  }
  return { ...input, modelSelection: mapped.selection };
});
