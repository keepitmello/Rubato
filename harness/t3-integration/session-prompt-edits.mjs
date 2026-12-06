// Opening a new conversation on another system prompt (RubatoSessionPrompt.tsx). It is picked
// rarely, so it lives where a new conversation is set up anyway. This adds:
//
// - a row at the bottom of a Rubato draft's model picker naming the prompt the conversation opens
//   with. Its menu lists Rubato's own prompt and the registered files, registers another file
//   picked in the OS dialog, and opens Settings › Prompts to manage the list;
//
// - a slash item per registered prompt (`/헬레나`) in a Rubato draft's composer;
//
// - a chip above the input while another prompt than Rubato's own is chosen. Every new draft
//   starts on Rubato's own;
//
// - just before a draft's first message, /rubato/session-prompts/prepare
//   (RubatoSessionPrompt.ts) hands the chosen file to the bridge, and the session that message
//   opens is created with it as its whole system prompt. A failure stops the send;
//
// - in a started thread's header, a badge naming the prompt it runs on.
export const sessionPromptOverlays = [
  'apps/server/src/provider/agyPrompt.mjs',
  'apps/server/src/provider/agyPrompt.d.mts',
  'apps/server/src/provider/RubatoAgyThreadPrompt.ts',
  'apps/server/src/provider/RubatoAgyThreadPrompt.test.ts',
  'apps/server/src/provider/session-prompts.mjs',
  'apps/server/src/provider/session-prompts.d.mts',
  'apps/server/src/RubatoSessionPrompt.ts',
  'apps/web/src/components/chat/RubatoSessionPrompt.tsx',
  'apps/web/src/components/chat/RubatoSessionPrompt.test.tsx',
  'apps/web/src/components/chat/RubatoSessionPrompt.browser.test.tsx',
];

export const sessionPromptEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";',
      'import { rubatoSessionPromptRouteLayer } from "./RubatoSessionPrompt.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoSessionPromptRouteLayer,\n'],
  ],
  // The send path moved out of ChatView into useComposerSend.ts.
  'apps/web/src/components/chat/useComposerSend.ts': [
    ['import { armFreshSession, disarmFreshSession, readFreshSessionArm } from "./freshSessionArms";\n',
      'import { prepareRubatoSessionPrompt } from "./RubatoSessionPrompt";\n'],
    ['    let turnStartSucceeded = false;\n', [
      '    // A Rubato draft opened on another system prompt hands it over before the session exists.',
      '    if (failure === null && isLocalDraftThread) {',
      '      const sessionPromptResult = await settlePromise(() =>',
      '        prepareRubatoSessionPrompt({',
      '          environmentId,',
      '          draftKey: draftId,',
      '          threadId: threadIdForSend,',
      '          instanceId: threadCreateModelSelection.instanceId,',
      '        }),',
      '      );',
      '      if (sessionPromptResult._tag === "Failure") {',
      '        failure = sessionPromptResult;',
      '      }',
      '    }',
      '',
    ].join('\n')],
  ],
  // `/<prompt name>` is a built-in like /model: chosen in the menu, it never reaches the agent.
  'apps/web/src/composer-logic.ts': [
    ['export type ComposerSlashCommand = "model" | "side" | "btw" | "clear";',
      'export type ComposerSlashCommand = "model" | "side" | "btw" | "clear" | `prompt:${string}`;', 'replace'],
  ],
  // The slash menu moved out of ChatComposer into this hook, which takes its inputs as params.
  'apps/web/src/components/chat/useComposerMenuItems.ts': [
    ['import {\n  searchSlashCommandItems,\n  slashCommandItemsForPromptPosition,\n} from "./composerSlashCommandSearch";\n',
      'import { rubatoSessionPromptSlashItems } from "./RubatoSessionPrompt";\n'],
    ['  readonly modelMentions: {\n',
      '  readonly draftId: DraftId | null;\n  readonly selectedProviderInstanceId: ProviderInstanceId | null;\n'],
    ['  modelMentions,\n}: {\n',
      '  draftId,\n  selectedProviderInstanceId,\n'],
    ['      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;\n',
      '        ...rubatoSessionPromptSlashItems(environmentId, draftId, selectedProviderInstanceId),\n'],
  ],
  'apps/web/src/components/chat/ChatComposer.tsx': [
    ['import { copySnapshot } from "./copySnapshot";\n',
      'import { chooseRubatoSessionPromptFromSlash, RubatoSessionPromptChip } from "./RubatoSessionPrompt";\n'],
    ['    modelMentions: { instanceEntries: providerInstanceEntries, modelOptionsByInstance },\n', [
      '    modelMentions: { instanceEntries: providerInstanceEntries, modelOptionsByInstance },',
      '    draftId,',
      '    selectedProviderInstanceId: selectedProviderEntry?.instanceId ?? null,',
      '',
    ].join('\n'),
      'replace'],
    ['      if (item.command === "clear") {\n', [
      '      if (item.command.startsWith("prompt:")) {',
      '        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {',
      '          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),',
      '        });',
      '        if (applied) {',
      '          setComposerHighlightedItemId(null);',
      '          chooseRubatoSessionPromptFromSlash(environmentId, draftId, item.id);',
      '        }',
      '        return;',
      '      }',
      '',
    ].join('\n')],
    ['              {composerAttachmentMediaRow}\n', [
      '              {!isComposerCollapsedMobile && !isComposerApprovalState ? (',
      '                <RubatoSessionPromptChip',
      '                  environmentId={environmentId}',
      '                  draftKey={draftId}',
      '                  instanceId={selectedProviderEntry?.instanceId ?? null}',
      '                  onReturnFocus={() => composerEditorRef.current?.focusAtEnd()}',
      '                />',
      '              ) : null}',
      '',
    ].join('\n')],
  ],
  // The row at the bottom of the model picker, under its speed footer.
  'apps/web/src/components/chat/ComposerControlsBar.tsx': [
    ['import { cn } from "~/lib/utils";\n',
      'import { RubatoSessionPromptFooter } from "./RubatoSessionPrompt";\n'],
    [[
      '      footer={',
      '        <ComposerPickerFooter',
      '          traits={traitsInput}',
      '          runtimeMode={compatibleRuntimeMode}',
      '          runtimeModeOptions={compatibleRuntimeModeOptions}',
      '          onRuntimeModeChange={handleRuntimeModeChange}',
      '        />',
      '      }',
      '',
    ].join('\n'), [
      '      footer={',
      '        <>',
      '          <ComposerPickerFooter',
      '            traits={traitsInput}',
      '            runtimeMode={compatibleRuntimeMode}',
      '            runtimeModeOptions={compatibleRuntimeModeOptions}',
      '            onRuntimeModeChange={handleRuntimeModeChange}',
      '          />',
      '          {/* Rubato: a new conversation\'s system prompt (session-prompt-edits.mjs). */}',
      '          <RubatoSessionPromptFooter',
      '            environmentId={environmentId}',
      '            draftKey={routeKind === "draft" ? (draftId ?? null) : null}',
      '            instanceId={selectedInstanceId}',
      '          />',
      '        </>',
      '      }',
      '',
    ].join('\n'), 'replace'],
  ],
  'apps/web/src/components/chat/ChatHeader.tsx': [
    ['import { cn } from "~/lib/utils";\n',
      'import { RubatoSessionPromptBadge } from "./RubatoSessionPrompt";\n'],
    ['        </WorkspaceBreadcrumbItem>\n      </WorkspaceBreadcrumb>\n', [
      '          {isServerThread ? (',
      '            <RubatoSessionPromptBadge',
      '              environmentId={activeThreadEnvironmentId}',
      '              threadId={activeThreadId}',
      '            />',
      '          ) : null}',
      '',
    ].join('\n')],
  ],
};
