// Mobile presentation of inter-session messages (steered or queued):
// - fall back to the `rubato-session` context title when the sender has no loaded thread shell;
// - show the steer intent badge even while an agent message pill is folded.
export const mobileSessionMessageOverlays = [
  'apps/mobile/src/features/threads/rubatoSessionMessageTitle.ts',
  'apps/mobile/src/features/threads/rubatoSessionMessageTitle.test.ts',
];

export const mobileSessionMessageEdits = {
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    [
      'import { resolveUserMessageIntentBadge } from "./userMessageIntentBadge";\n',
      'import { rubatoSessionMessageTitleOf } from "./rubatoSessionMessageTitle";\n',
    ],
    [
      '                  {...(message.linkedSender ? { senderTitle: message.linkedSender.title } : {})}\n',
      '                  {...((message.linkedSender?.title ?? rubatoSessionMessageTitleOf(message.context))\n'
      + '                    ? { senderTitle: message.linkedSender?.title ?? rubatoSessionMessageTitleOf(message.context) }\n'
      + '                    : {})}\n',
      'replace',
    ],
    [
      '          {bubbleBodyVisible ? (\n            <View className="mt-1 flex-row items-center justify-end gap-1 pr-0.5">\n',
      '          {bubbleBodyVisible || intentBadge !== null ? (\n            <View className="mt-1 flex-row items-center justify-end gap-1 pr-0.5">\n',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/ThreadQueueControl.tsx': [
    [
      'import { useMissingWorkspace } from "./useThreadWorkspace";\n',
      'import { rubatoSessionMessageTitleOf } from "./rubatoSessionMessageTitle";\n',
    ],
    [
      '            label: senderShell?.title.trim() || linkedSender?.title.trim() || gt`Agent`,\n',
      '            label:\n'
      + '              senderShell?.title.trim() ||\n'
      + '              linkedSender?.title.trim() ||\n'
      + '              rubatoSessionMessageTitleOf(props.message.context) ||\n'
      + '              gt`Agent`,\n',
      'replace',
    ],
  ],
};
