// Editing a sent message from a long press on its bubble, which rewinds the conversation to just
// before it and sends the edit in its place (user 1987aa80), in a thread here and in a companion's
// room in CompanionRoomScreen.tsx. The edit itself lives in features/rubato-message-edit: the
// composer state asks it to rewind before a send, the feed wraps the person's bubble in its
// long-press menu, and the thread screen shows its banner over the composer.
//
// A thread's bubble keeps T3's selectable text; the menu sits around the whole row so the bubble's
// widths (a share of the row) stay as T3 set them.
export const mobileMessageEditOverlays = [
  'apps/mobile/src/features/rubato-message-edit/beforeSend.ts',
  'apps/mobile/src/features/rubato-message-edit/restoreAttachments.ts',
  'apps/mobile/src/features/rubato-message-edit/sentMessageEdit.ts',
  'apps/mobile/src/features/rubato-message-edit/SentMessageMenu.tsx',
  'apps/mobile/src/features/rubato-message-edit/sentMessageEdit.test.ts',
];

export const mobileMessageEditEdits = {
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    ['import { enqueueThreadOutboxMessage } from "./thread-outbox";\n',
      'import { rewindBeforeSend } from "../features/rubato-message-edit/beforeSend";\n'],
    ['    onWillEnqueue?.();\n',
      '    // Rubato: only rewind an edited message once validation and command handling\n'
        + '    // have accepted a replacement turn for the outbox.\n'
        + '    try {\n'
        + '      await rewindBeforeSend({\n'
        + '        threadKey,\n'
        + '        environmentId: thread.environmentId,\n'
        + '        threadId: thread.id,\n'
        + '        busy: activeThreadBusy,\n'
        + '      });\n'
        + '    } catch (error) {\n'
        + '      setThreadComposerError(\n'
        + '        threadKey,\n'
        + '        error instanceof Error ? error.message : "The conversation did not rewind.",\n'
        + '      );\n'
        + '      return null;\n'
        + '    }\n\n'],
    ['    clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });\n    if (freshContext)',
      '    // The rewind is already committed. Queue its replacement, but leave newer input in the editor.\n'
        + '    const afterRewind = getComposerDraftSnapshot(threadKey);\n'
        + '    if (afterRewind.text === draft.text && afterRewind.attachments === draft.attachments && afterRewind.context === draft.context) {\n'
        + '      clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });\n'
        + '    }\n    if (freshContext)', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    ['import { CollapsibleUserMessageBody } from "./CollapsibleUserMessageBody";\n',
      'import {\n  SENT_MESSAGE_LABELS_EN,\n  SentMessageMenu,\n} from "../rubato-message-edit/SentMessageMenu";\n'],
    ['          {mediaAttachments.length + pendingMedia.length > 0 ? (\n',
      '          <SentMessageMenu\n'
        + '            threadKey={scopedThreadKey(props.environmentId, props.threadId)}\n'
        + '            environmentId={props.environmentId}\n'
        + '            message={message}\n'
        + '            companion={false}\n'
        + '            editable={foldRowId === null && !entry.pendingMessage}\n'
        + '            labels={SENT_MESSAGE_LABELS_EN}\n'
        + '            style={{ alignSelf: "stretch" }}\n'
        + '            contentStyle={{ alignItems: "flex-end" }}\n'
        + '          >\n'
        + '          {mediaAttachments.length + pendingMedia.length > 0 ? (\n', 'replace'],
    ['            </View>\n          ) : null}\n          {bubbleBodyVisible ? null : collapsedProblem}\n',
      '            </View>\n          ) : null}\n          </SentMessageMenu>\n          {bubbleBodyVisible ? null : collapsedProblem}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadDetailScreen.tsx': [
    ['import { scopedThreadKey } from "../../lib/scopedEntities";\n',
      'import {\n  SENT_MESSAGE_LABELS_EN,\n  SentMessageEditBanner,\n} from "../rubato-message-edit/SentMessageMenu";\n'],
    ['                  {props.queuedRunEdit !== null ? (\n',
      '                  <SentMessageEditBanner\n'
        + '                    threadKey={selectedThreadKey}\n'
        + '                    labels={SENT_MESSAGE_LABELS_EN}\n'
        + '                  />\n'],
  ],
};
