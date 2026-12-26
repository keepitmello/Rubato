// A message another Rubato conversation sent into this one. The bridge stores it
// as a user message carrying one `rubato-session` context record (src/events.mjs
// sessionMessageFrom; the server appends it in RubatoPiInventory.ts). The
// timeline draws that message as its own bubble, headed by the sending
// conversation's title, instead of as the person's own bubble.
// A wake whose answer is for the person (Segno asked to review its prompt) arrives the same
// way, so it opens its turn, but its row draws nothing and, marked data-rubato-wake-row, takes no room
// (rubatoPolish.css): only the turn shows.
export const sessionMessageOverlays = [
  'apps/web/src/components/chat/RubatoSessionMessage.tsx',
  'apps/web/src/components/chat/RubatoSessionMessage.test.tsx',
];

export const sessionMessageEdits = {
  // The user row moved into its own file, so the session bubble is built beside it.
  'apps/web/src/components/chat/TimelineUserMessageRow.tsx': [
    ['import { MessageCopyButton } from "./MessageCopyButton";\n',
      'import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";\n'
      + 'import { RubatoSessionMessageBubble, rubatoSessionMessageOf } from "./RubatoSessionMessage";\n'],
    ['const CollapsibleUserMessageBody = memo(function CollapsibleUserMessageBody(props: {\n',
      [
        '// Rubato: a message another conversation sent into this one (RubatoSessionMessage.tsx).',
        '// Its text is markdown like any prompt; it offers no revert, since no prompt of',
        '// this thread stands behind it.',
        'const renderSessionContextReference = (reference: ChatMarkdownContextReference) =>',
        '  reference.label;',
        '',
        'export function RubatoSessionTimelineRow({',
        '  row,',
        '}: {',
        '  row: Extract<TimelineRow, { kind: "message" }>;',
        '}) {',
        '  const ctx = use(TimelineRowCtx);',
        '  const m = useMessages();',
        '  const link = rubatoSessionMessageOf(row.message);',
        '  if (!link) return null;',
        '  return (',
        '    <RubatoSessionMessageBubble',
        '      link={link}',
        '      text={row.message.text}',
        '      steered={row.message.inputIntent === "steer" || row.message.inputIntent === "promoted_queued_to_steer"}',
        '      meta={',
        '        <div className="flex shrink-0 items-center gap-2">',
        '          <Tooltip>',
        '            <TooltipTrigger render={<p className="text-muted-foreground text-xs tabular-nums" />}>',
        '              {formatDayAwareTimestamp(',
        '                row.message.createdAt,',
        '                ctx.timestampFormat,',
        '                undefined,',
        '                undefined,',
        '                m,',
        '              )}',
        '            </TooltipTrigger>',
        '            <TooltipPopup>',
        '              {formatChatTimestampTooltip(row.message.createdAt, ctx.timestampFormat, m)}',
        '            </TooltipPopup>',
        '          </Tooltip>',
        '          {row.message.text ? <MessageCopyButton text={row.message.text} variant="ghost" /> : null}',
        '        </div>',
        '      }',
        '    >',
        '      <CollapsibleUserMessageBody',
        '        text={row.message.text}',
        '        quotes={[]}',
        '        renderContextReference={renderSessionContextReference}',
        '        skills={ctx.skills}',
        '        markdownCwd={ctx.markdownCwd}',
        '      />',
        '    </RubatoSessionMessageBubble>',
        '  );',
        '}',
        '',
        '',
      ].join('\n')],
  ],
  'apps/web/src/components/chat/QueuedRunsControl.tsx': [
    [
      'import { useAtomCommand } from "../../state/use-atom-command";\n',
      'import { rubatoSessionMessageOf } from "./RubatoSessionMessage";\n',
    ],
    [
      '  const senderTitle = useThreadTitle(senderRef, props.environmentId) || sender?.title?.trim();\n',
      '  const senderTitle =\n'
      + '    useThreadTitle(senderRef, props.environmentId) ||\n'
      + '    sender?.title?.trim() ||\n'
      + '    (props.message ? rubatoSessionMessageOf(props.message)?.title : undefined);\n',
      'replace',
    ],
  ],
};
