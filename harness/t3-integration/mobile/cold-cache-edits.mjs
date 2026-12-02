// Confirm before sending into a thread whose prompt cache has gone cold.
// The guard fetches /rubato/session-state (prefetched on thread open) and shows a native
// confirmation dialog with the thread's current context size before queueing the message.
export const mobileColdCacheOverlays = [
  'apps/mobile/src/features/rubato-cache/beforeSend.ts',
  'apps/mobile/src/features/rubato-cache/coldCacheGuard.ts',
  'apps/mobile/src/features/rubato-cache/coldCacheGuard.test.ts',
  'apps/mobile/src/features/rubato-cache/contextRingImage.ts',
  'apps/mobile/src/features/rubato-cache/contextRingImage.test.ts',
  'apps/mobile/src/features/rubato-cache/RubatoContextRingButton.tsx',
];

export const mobileColdCacheEdits = {
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    ['import { enqueueThreadOutboxMessage } from "./thread-outbox";\n',
      [
        'import {',
        '  deriveLatestContextWindowSnapshot,',
        '  latestProviderTurnTokenUsage,',
        '} from "@t3tools/client-runtime/state/context-window";',
        'import {',
        '  confirmColdCacheBeforeSend,',
        '  prefetchColdCacheState,',
        '} from "../features/rubato-cache/beforeSend";',
        '',
      ].join('\n')],
    ['  const selectedThreadProjection = useSelectedThreadProjection();\n',
      [
        '  useEffect(() => {',
        '    if (selectedThreadDetailRef === null) return;',
        '    prefetchColdCacheState(selectedThreadDetailRef.environmentId, selectedThreadDetailRef.threadId);',
        '  }, [selectedThreadDetailRef?.environmentId, selectedThreadDetailRef?.threadId]);',
        '',
      ].join('\n')],
    ['    const freshContext = beforeDispatch === undefined && isFreshSessionPending(threadKey);\n    const metadata = makeQueuedMessageMetadata();\n',
      [
        '    const freshContext = beforeDispatch === undefined && isFreshSessionPending(threadKey);',
        '    if (!activeThreadBusy && !runlessWorkActive && !freshContext && selectedThreadCreation === null) {',
        '      const projection = selectedThreadProjection?.projection;',
        '      const activeProviderThread = projection?.providerThreads.find(',
        '        ({ id }) => id === projection.thread.activeProviderThreadId,',
        '      );',
        '      const contextWindow = projection',
        '        ? deriveLatestContextWindowSnapshot(',
        '            selectedThreadVisibleTurnItems,',
        '            latestProviderTurnTokenUsage(projection.providerTurns, projection, activeProviderThread),',
        '            activeProviderThread,',
        '          )',
        '        : null;',
        '      const confirmed = await confirmColdCacheBeforeSend({',
        '        threadKey,',
        '        environmentId: thread.environmentId,',
        '        threadId: thread.id,',
        '        contextWindow,',
        '      });',
        '      if (!confirmed) return null;',
        '    }',
        '    const metadata = makeQueuedMessageMetadata();',
        '',
      ].join('\n'), 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadDetailScreen.tsx': [
    ['import { ChildThreadApprovals } from "./ChildThreadApprovals";\n',
      'import "../rubato-cache/coldCacheGuard";\n'],
  ],
};
