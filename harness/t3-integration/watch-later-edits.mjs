// A durable member of the thread, not a synthetic wake time or a user-visible tag.
// Use the existing metadata command/event so history replay, live patches and both
// shell snapshot builders read exactly the same value. Absent on older threads.
export const watchLaterOverlays = [
  'packages/contracts/src/rubatoWatchLater.ts',
  'apps/server/src/RubatoWatchLaterMigration.ts',
  'apps/server/src/orchestration-v2/rubatoWatchLater.test.ts',
  'apps/web/src/components/sidebar/rubatoWatchLater.browser.test.tsx',
];

const before = (anchor, addition) => [anchor + '\n', addition + '\n'];
const after = (anchor, addition) => [anchor + '\n', `${anchor}\n${addition}\n`, 'replace'];
const clearSaved = '            ...(thread.watchLater ? { watchLater: false } : {}),';
const automaticWake = `    // Background wakes, delegated completions and scheduled-task runs continue work the user
    // already snoozed, so only a message someone actually sent ends the snooze.
    const automaticWake =
      command.notification !== undefined ||
      command.delegatedCompletion !== undefined ||
      command.scheduledTaskId !== undefined;`;

export const watchLaterEdits = {
  'packages/contracts/src/orchestrationV2.ts': [
    before('export const OrchestrationV2AppThread = Schema.Struct({', 'export * from "./rubatoWatchLater.ts";\n'),
    before('  lastSnoozeWakeAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),',
      '  watchLater: Schema.optional(Schema.Boolean),'),
    after('  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])),',
      '  watchLater: Schema.optional(Schema.Boolean),'),
    before('  group: OrchestrationV2ThreadShell.fields.group,',
      '  watchLater: OrchestrationV2ThreadShell.fields.watchLater,'),
    before('    regenerateTitle: Schema.optional(Schema.Boolean),',
      `    watchLater: Schema.optional(Schema.Boolean),
    migrateWatchLaterGroupId: Schema.optional(TrimmedNonEmptyString),`),
    after('    type: Schema.Literal("thread.archive"),', '    onlyIfNotSaved: Schema.optional(Schema.Boolean),'),
  ],
  'packages/contracts/src/orchestrationV2ShellWire.ts': [
    before('  group: "keep",', '  watchLater: "keep",'),
  ],
  'packages/contracts/src/orchestratorMcp.ts': [
    ...['ListItem', 'Detail'].map((kind) =>
      after(`export const OrchestratorMcpThread${kind} = Schema.Struct({`,
        '  watchLater: Schema.optional(Schema.Boolean),')),
  ],
  'apps/server/src/orchestration-v2/ProjectionStore.ts': [
    ...['projection.thread', 'input.state.thread'].map((thread) =>
      before(`    ...(${thread}.group ? { group: ${thread}.group } : {}),`,
        `    ...(${thread}.watchLater === undefined ? {} : { watchLater: ${thread}.watchLater }),`)),
  ],
  'apps/server/src/orchestration-v2/Orchestrator.ts': [
    before('import { sameThreadGroup, threadIssueKeysEqual } from "@t3tools/contracts";',
      'import { matchesLegacyGroup, watchLaterChange } from "@t3tools/contracts";'),
    // The idle scan and startup migration read candidates outside the thread lock.
    // Never let an intervening save or move be undone by a stale candidate.
    before('    if (command.type === "thread.archive" && thread.archivedAt !== null) {',
      `    if (command.type === "thread.archive" && command.onlyIfNotSaved && thread.watchLater) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The thread is saved for later.",
      });
    }
    if (
      command.type === "thread.metadata.update" &&
      command.migrateWatchLaterGroupId !== undefined &&
      (command.watchLater !== true || !matchesLegacyGroup(thread.group, command.migrateWatchLaterGroupId))
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The thread left the Watch Later group before migration.",
      });
    }`),
    before('            ...(command.title === undefined ? {} : { title: command.title, titleRenamed: true }),',
      `            ...watchLaterChange(thread, command.watchLater, now),
            ...(command.migrateWatchLaterGroupId === undefined ? {} : { group: null }),`),
    before('            settledAt: alreadySettled ? thread.settledAt : (command.settledAt ?? now),', clearSaved),
    ['          const alreadyPinnedActive = thread.settledOverride === "active";\n',
      '          const alreadyPinnedActive = thread.settledOverride === "active" && !thread.watchLater;\n', 'replace'],
    before('            unsettledAt: alreadyPinnedActive', clearSaved),
    before('            pinnedAt: alreadyPinned ? thread.pinnedAt : now,', clearSaved),
    before('            activeOrderKey: command.orderKey,', clearSaved),
    // A background task can write to a saved thread. Keep its active override
    // (and hence its exemption from automatic settlement) until the user sends.
    [automaticWake + '\n', '', 'replace'],
    ['    if (projection.thread.settledOverride !== null) {\n',
      `${automaticWake}
    const sentByUser = command.createdBy === "user" && !automaticWake &&
      command.restartContinuationOfRunId === undefined && command.usageLimitContinuationOfRunId === undefined;
    if (projection.thread.watchLater ? sentByUser : projection.thread.settledOverride !== null) {
`, 'replace'],
    before('        settledOverride: null,\n        settledAt: null,\n        unsettledAt:',
      '        ...(projection.thread.watchLater ? { watchLater: false } : {}),'),
  ],
  'packages/client-runtime/src/state/models.ts': [
    before('  readonly group?: OrchestrationV2ThreadShell["group"];', '  readonly watchLater?: boolean;'),
    before('    ...(thread.group ? { group: thread.group } : {}),',
      '    ...(thread.watchLater === undefined ? {} : { watchLater: thread.watchLater }),'),
  ],
  'packages/client-runtime/src/operations/commands.ts': [
    after('export interface UpdateThreadMetadataInput extends ThreadCommandInput {', '  readonly watchLater?: boolean;'),
    before('      input.regenerateTitle !== undefined ||', '      input.watchLater !== undefined ||'),
    after('        type: "thread.metadata.update",',
      '        ...(input.watchLater === undefined ? {} : { watchLater: input.watchLater }),'),
  ],
  'packages/client-runtime/src/state/threadCommands.ts': [
    before('  ORCHESTRATION_V2_WS_METHODS,', '  watchLaterChange,'),
    // Only Watch Later writes need speculative shelf movement; preserve the
    // dispatch and pending-state behavior of the other metadata callers.
    before('    updateMetadata: createEnvironmentCommand(runtime, {',
      `    watchLater: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:watch-later",
      execute: withShellReceipt(updateThreadMetadata),
      scheduler,
      concurrency,
    }),`),
    before('  return {\n    ...commands,\n    regenerateTitle,',
      `  const save = optimistic.wrap(commands.watchLater, (thread, input, now) => ({
    ...thread,
    ...watchLaterChange(thread, input.watchLater, now),
  }));
  const updateMetadata: typeof commands.updateMetadata = {
    ...commands.updateMetadata,
    run: (registry, target) =>
      (target.input.watchLater === undefined ? commands.updateMetadata : save).run(registry, target),
  };`),
    after('  return {\n    ...commands,\n    regenerateTitle,', '    updateMetadata,'),
    before('        pendingRuntimeRequest: null,\n        settledOverride: "settled",', clearSaved.slice(4)),
    before('        settledOverride: input.reason === "user" ? "active" : null,', clearSaved.slice(4)),
    before('      pinnedAt: thread.pinnedAt ?? now,', clearSaved.slice(6)),
    before('      activeOrderKey: input.orderKey,', clearSaved.slice(6)),
  ],
  'packages/client-runtime/src/state/threadCommands.test.ts': [
    after('describe("remote thread lifecycle commands", () => {\n  const actions = [',
      '    ["updateMetadata", { watchLater: true }, { watchLater: true, settledOverride: "active" }],'),
  ],
};
