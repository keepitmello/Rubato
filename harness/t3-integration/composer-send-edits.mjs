// Each hook runs at a distinct upstream boundary. Keep policy and UI dependencies
// in the overlay; leave command ordering, validation and recovery with T3.
export const composerSendOverlays = [
  'apps/web/src/components/chat/rubatoComposerSend.ts',
  'apps/web/src/components/chat/rubatoComposerSend.test.ts',
];

export const composerSendEdits = {
  'apps/web/src/components/chat/useComposerSend.ts': [
    ['import { type M, useMessages, msg } from "gt-react";\n', 'import * as rubatoSend from "./rubatoComposerSend";\n'],
    ['interface ComposerSendInput {', 'interface ComposerSendInput extends rubatoSend.SendContext {', 'replace'],
    ['    // Where side chats are unavailable, `/side` text can still be a literal answer.',
      '    if (!(await rubatoSend.landRewind(routeThreadKey))) return;\n'],
    ['    const readLiveAttachmentCapabilities = () =>\n',
      `    const confirmation = rubatoSend.cacheConfirmation(
      input, freshArm, multipleModelSelections !== null, isCurrentRouteThread,
    );
    if (confirmation && (!(await confirmation) || !isCurrentRouteThread())) return;

`],
    ['    let turnStartSucceeded = false;\n',
      `    if (failure === null && isLocalDraftThread) {
      failure = await rubatoSend.prepareDraft({
        environmentId,
        draftKey: draftId,
        threadId: threadIdForSend,
        instanceId: threadCreateModelSelection.instanceId,
      });
    }
`],
    ['          modelSelection: ctxSelectedModelSelection,\n          titleSeed: title,\n',
      '          ...rubatoSend.turnDefaults(threadIdForSend, ctxSelectedModelSelection, title),\n', 'replace'],
    [`          wasBootstrapThreadDeleted(failureError) || wasLaunchThreadIdTaken(failureError)
            ? newThreadId()
            : threadIdForSend,`,
      `          rubatoSend.threadIdAfterFailedDraftLaunch({
            error: failureError,
            bootstrapThreadDeleted:
              wasBootstrapThreadDeleted(failureError) || wasLaunchThreadIdTaken(failureError),
            threadId: threadIdForSend,
            mint: newThreadId,
          }),`, 'replace'],
    ['          thrownErrorMessage(error, m) ?? m(msg("Failed to send message.")),\n',
      '          rubatoSend.draftErrorMessage(error) ??\n'],
  ],
};
