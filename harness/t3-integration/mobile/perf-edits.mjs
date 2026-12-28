// Mobile thread feed performance: keep buildThreadFeed's incremental prefix cache intact when
// streaming emits node.updated / attempt.updated without changing existing topology.
// buildThreadFeed only reads node.id / node.rootNodeId / node.parentNodeId and
// attempt.id / attempt.runId / attempt.rootNodeId to resolve attemptId for existing rows.
export const mobilePerfOverlays = [
  'apps/mobile/src/lib/rubatoThreadFeedReuse.test.ts',
  'apps/mobile/src/lib/rubatoPollSnapshot.ts',
  'apps/mobile/src/lib/rubatoPerf.test.ts',
  'apps/mobile/src/lib/rubatoBoundedCache.ts',
  'apps/mobile/src/native/RubatoImageViewer.android.tsx',
  'apps/mobile/src/native/RubatoRoomVisibility.tsx',
];

export const mobilePerfEdits = {
  // Only FilePreviewModal.android imports this module. Metro resolves the mapping relative to
  // the app package; the upstream modal still owns its header, media actions and gallery state.
  'apps/mobile/package.json': [
    ['  "main": "index.ts",', '  "react-native": { "react-native-image-viewing": "./src/native/RubatoImageViewer.android.tsx" },\n'],
  ],
  'apps/mobile/src/Stack.tsx': [
    [
      '  const path = getPathFromState(effectiveState, navigationPathConfig);',
      '  const path = rootPathnameFromState(effectiveState);', 'replace',
    ],
    [
      'export function rootPathnameFromState(state: NavigationState): string {\n  const path = getPathFromState(state, navigationPathConfig);\n  return path.startsWith("/") ? path : `/${path}`;\n}',
      `// Root layout, workspace chrome and notification routing read the same immutable state.
const pathByNavigationState = new WeakMap<NavigationState, string>();
export function rootPathnameFromState(state: NavigationState): string {
  const known = pathByNavigationState.get(state);
  if (known !== undefined) return known;
  const path = getPathFromState(state, navigationPathConfig);
  const absolute = path.startsWith("/") ? path : \`/\${path}\`;
  pathByNavigationState.set(state, absolute);
  return absolute;
}`, 'replace',
    ],
  ],
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    [
      '  readonly feed: ReadonlyArray<ThreadFeedEntry>;\n  /** Grouping is empty',
      '  readonly feed: ThreadFeedEntry[];\n  /** Grouping is empty',
      'replace',
    ],
    [
      '    previous.attempts === options?.attempts &&\n    previous.nodes === options?.nodes &&\n    previous.restarts.length > 0\n',
      '    previous.attempts === options?.attempts &&\n    previous.nodes === options?.nodes\n',
      'replace',
    ],
    [
      '/** Index of the first entry that differs, or the shorter length when one extends the other. */\n',
      `function attemptTopologyUnchanged(
  previous: ReadonlyArray<OrchestrationV2RunAttempt> | undefined,
  next: ReadonlyArray<OrchestrationV2RunAttempt> | undefined,
): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined || next.length < previous.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const a = previous[index]!;
    const b = next[index]!;
    if (a === b) continue;
    if (a.id !== b.id || a.runId !== b.runId || a.rootNodeId !== b.rootNodeId) return false;
  }
  return true;
}

function nodeTopologyUnchanged(
  previous: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined,
  next: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined,
): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined || next.length < previous.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const a = previous[index]!;
    const b = next[index]!;
    if (a === b) continue;
    if (a.id !== b.id || a.rootNodeId !== b.rootNodeId || a.parentNodeId !== b.parentNodeId) {
      return false;
    }
  }
  return true;
}

`,
    ],
    [
      '    previous.attempts === options?.attempts &&\n    previous.nodes === options?.nodes &&\n    mapsEqual(previous.foldedAnswerRunIdByMessageId, foldedAnswerRunIdByMessageId)',
      '    attemptTopologyUnchanged(previous.attempts, options?.attempts) &&\n    nodeTopologyUnchanged(previous.nodes, options?.nodes) &&\n    mapsEqual(previous.foldedAnswerRunIdByMessageId, foldedAnswerRunIdByMessageId)',
      'replace',
    ],
  ],
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    [`  const selectedThreadQueuedMessages = selectedThreadKey
    ? (queuedMessagesByThreadKey[selectedThreadKey] ?? []).filter(
        (message) => message.creation === undefined,
      )
    : [];`,
    `  const threadQueue = selectedThreadKey ? queuedMessagesByThreadKey[selectedThreadKey] : undefined;
  const selectedThreadQueuedMessages = useMemo(
    () => threadQueue?.filter((message) => message.creation === undefined) ?? [],
    [threadQueue],
  );`, 'replace'],
  ],
};
