// A message of mine has a pencil ("Edit message") instead of T3's "Edit from here", as
// Codex does. The bubble becomes an editor, and sending the edit rewinds the conversation
// to before that message (files stay) and sends the edited one (chat/RubatoMessageEdit.tsx).
// Forking at a reply is T3's own "Fork from this response".
//
// T3 draws the user's message row in chat/TimelineUserMessageRow.tsx since v0.1.11, and it
// grew an automation row for scheduled-task prompts there. That row keeps T3's own "Edit
// from here" (a rewind, not an editor: sending an edited runbook as a message would detach
// it from its task), so RevertUserMessageButton and the prompt link stay for it.
export const turnActionsOverlays = [
  'apps/web/src/components/chat/RubatoMessageEdit.tsx',
  'apps/web/src/components/chat/RubatoMessageEdit.test.tsx',
  // Where an edit rewinds to: the server holds every checkpoint, the timeline only its window's.
  'apps/server/src/RubatoMessageRewind.ts',
  'apps/server/src/RubatoMessageRewind.test.ts',
];

const lines = (...parts) => parts.join('\n');

// T3's "Copy prompt link" under a message of mine links to T3's hosted app
// (app.t3.codes/new?prompt=...), which opens the prompt there, not in Rubato. It also sat
// beside the copy button with a near-identical look, so it is gone.
const NO_PROMPT_LINK = '// Rubato: no "Copy prompt link"; it opens T3\'s hosted app (turn-actions-edits.mjs).\n';

export const turnActionsEdits = {
  'apps/web/src/components/chat/TimelineUserMessageRow.tsx': [
    // The user's own message row, not the folded automation prompt above it: the last line
    // of the row's setup tells the two apart.
    [lines(
      '  const isAnnotationScreenshot = (image: { readonly id: string }) =>',
      '    annotationScreenshotIds.has(image.id);',
      '  const revertTurnCount = row.revertTurnCount;',
      ''), lines(
      '  const isAnnotationScreenshot = (image: { readonly id: string }) =>',
      '    annotationScreenshotIds.has(image.id);',
      '  const revertTurnCount = row.revertTurnCount;',
      '  // Rubato: the pencil in the actions opens an editor in place (RubatoMessageEdit.tsx).',
      '  const rubatoEditActivity = use(TimelineRowActivityCtx);',
      '  const rubatoEditing = useRubatoMessageEditing(ctx.routeThreadKey, row.message.id);',
      ''), 'replace'],
    ['  const promptLink = promptLinkFor(plainText);\n', '  ' + NO_PROMPT_LINK, 'replace'],
    [lines(
      '        {promptLink !== null && (',
      '          <MessageCopyButton',
      '            text={promptLink}',
      '            label={gt`Copy prompt link`}',
      '            icon={LinkIcon}',
      '            variant="ghost"',
      '          />',
      '        )}',
      ''), '        {/* Rubato: no "Copy prompt link" (turn-actions-edits.mjs). */}\n', 'replace'],
    ['import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";\n', lines(
      'import {',
      '  RubatoEditMessageButton,',
      '  RubatoMessageEditor,',
      '  useRubatoMessageEditing,',
      '} from "./RubatoMessageEdit";',
      '')],
    // Inside the bubble's class list: the message being edited reads as an input, on the
    // composer's raised surface. Later classes win, so it overrides T3's bubble surface.
    [lines(
      '          folded && expanded && "w-full",',
      '        )}',
      '        data-user-message-bubble=""',
      '      >',
      ''), lines(
      '          folded && expanded && "w-full",',
      '          // Rubato: the bubble being edited reads as an input (RubatoMessageEdit.tsx).',
      '          rubatoEditing &&',
      '            "w-full border border-input bg-card p-3 text-foreground shadow-composer transition-colors focus-within:border-ring dark:bg-surface-raised dark:shadow-composer-dark",',
      '        )}',
      '        data-user-message-bubble=""',
      '      >',
      ''), 'replace'],
    [lines(
      '              {fileCardsOnly || audioOnly ? null : (',
      '                <div onCopyCapture={onBodyCopyCapture}>',
      ''), lines(
      '              {rubatoEditing && typeof revertTurnCount === "number" ? (',
      '                <RubatoMessageEditor',
      '                  threadKey={ctx.routeThreadKey}',
      '                  message={row.message}',
      '                  busy={rubatoEditActivity.isRevertingCheckpoint || rubatoEditActivity.isWorking}',
      '                />',
      '              ) : fileCardsOnly || audioOnly ? null : (',
      '                <div onCopyCapture={onBodyCopyCapture}>',
      ''), 'replace'],
    [lines(
      '        {typeof revertTurnCount === "number" && (',
      '          <RevertUserMessageButton turnCount={revertTurnCount} messageId={row.message.id} />',
      '        )}',
      ''), lines(
      '        {typeof revertTurnCount === "number" && !rubatoEditing && (',
      '          <RubatoEditMessageButton',
      '            threadKey={ctx.routeThreadKey}',
      '            messageId={row.message.id}',
      '            busy={rubatoEditActivity.isRevertingCheckpoint || rubatoEditActivity.isWorking}',
      '          />',
      '        )}',
      ''), 'replace'],
  ],
  'apps/server/src/server.ts': [
    ['import * as NetService from "@t3tools/shared/Net";\n',
      'import { rubatoMessageRewindRouteLayer } from "./RubatoMessageRewind.ts";\n'],
    ['    ServerBrowserStream.routeLayer,\n', '    rubatoMessageRewindRouteLayer,\n'],
  ],
};
