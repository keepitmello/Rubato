// A new conversation's system prompt on the phone (rubatoSessionPrompt.tsx): a section at the top of
// a new task's thread settings sheet, its choice page, and the hand-over to the Mac just before the
// first message is queued. The Mac half is session-prompt-edits.mjs.
export const mobileSessionPromptOverlays = [
  'apps/mobile/src/features/threads/rubatoSessionPrompt.tsx',
];

export const mobileSessionPromptEdits = {
  'apps/mobile/src/features/threads/ThreadSettingsSheet.tsx': [
    ['import { ChatGptSharingStatus } from "./ChatGptSharingStatus";\n',
      'import {\n  RubatoSessionPromptDraft,\n  RubatoSessionPromptSection,\n} from "./rubatoSessionPrompt";\n'],
    ['      <ChatGptSharingStatus provider={selectedProvider} />\n', [
      '      <ChatGptSharingStatus provider={selectedProvider} />',
      '      <RubatoSessionPromptSection',
      '        environmentId={session.environmentId}',
      '        instanceId={session.providerInstanceId}',
      '      />',
      '',
    ].join('\n'), 'replace'],
    ['  return (\n    <ThreadSettingsPickerScreen\n      environmentId={flow.selectedEnvironmentId}\n', [
      '  return (',
      '    <RubatoSessionPromptDraft draftKey={flow.draftKey}>',
      '    <ThreadSettingsPickerScreen',
      '      environmentId={flow.selectedEnvironmentId}',
      '',
    ].join('\n'), 'replace'],
    ['      onUpdateRuntimeMode={flow.setRuntimeMode}\n      onClose={() => navigation.goBack()}\n    />\n', [
      '      onUpdateRuntimeMode={flow.setRuntimeMode}',
      '      onClose={() => navigation.goBack()}',
      '    />',
      '    </RubatoSessionPromptDraft>',
      '',
    ].join('\n'), 'replace'],
  ],
  'apps/mobile/src/features/threads/NewTaskDraftScreen.tsx': [
    ['import { useNewTaskFlow } from "./new-task-flow-provider";\n',
      'import { prepareRubatoSessionPromptOnPhone } from "./rubatoSessionPrompt";\n'],
    ['    // Persist locally before clearing or leaving the draft; server setup runs on the thread.\n', [
      '    // Rubato: a conversation opened on a registered system prompt hands it to the Mac first.',
      '    flow.setSubmitting(true);',
      '    const promptHandedOver = await prepareRubatoSessionPromptOnPhone({',
      '      environmentId: selectedProject.environmentId,',
      '      draftKey,',
      '      threadId: creationMetadata.threadId,',
      '      instanceId: modelSelection.instanceId,',
      '    });',
      '    flow.setSubmitting(false);',
      '    if (!promptHandedOver) return null;',
      '',
    ].join('\n')],
  ],
};
