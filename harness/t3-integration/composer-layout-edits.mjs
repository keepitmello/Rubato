// Both composers, the thread's and the new thread's (home), arrange their controls as T3 v0.1.0 did
// (intent t3-v0-1-11-bump, user 10dd0a87: "스레드에서 모델 위치나 마이크 버튼같은 배치는 기존처럼이
// 좋고(에포트랑 합치는 건 신버전이 좋음)"; user 4da99d2e approved the same row for home after "홈에서는
// 아직도 배열이 이렇네"). T3 v0.1.11 moved the model picker to the right and the attach button (and
// with it Rubato's mic and call button) to the left:
//
//   [model+effort]                             [speed] | [mic] [call] [attach] [ring] [send]
//
// keeping upstream's model button with its effort and its two-pane picker, which opens above the
// button at the left edge (popupAlign start) instead of over the transcript. The new-thread strip
// below the home composer stays T3's. The row's spacing (even inner padding, one
// 6px cluster on the right, the divider after the speed) is rubatoPolish.css's, not an edit here.
// The access mode ("Full access") shows nowhere (user 70c3ee81: "전체권한 이거는 그냥 안뜨게하자"):
// not as a composer chip, not in the new-thread strip, not in the model picker's footer. The
// thread's mode itself is untouched; only the control is gone.
// Below 640px T3 stacks that picker's two panes and leaves the popup as narrow as its content
// (about 260px), which cuts model names to a letter; there it takes the window's width up to 30rem.
const leadingControls = [
  '                {composerAttachButton ? <div className="me-2">{composerAttachButton}</div> : null}',
  '                <div',
  '                  data-chat-composer-actions="right"',
  '                  data-chat-composer-transition-actions="true"',
  '                  data-chat-composer-primary-actions-compact={',
  '                    isComposerPrimaryActionsCompact ? "true" : "false"',
  '                  }',
  '                  className="relative flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"',
  '                >',
  '',
].join('\n');

const footerControls = [
  '                  <div',
  '                    ref={attachExpandedComposerControls}',
  '                    data-chat-composer-controls="footer"',
  '                    data-chat-composer-footer-controls="true"',
  '                    className={cn("relative flex min-w-0 flex-1 items-center justify-end gap-0.5")}',
  '                  >',
  '                    {composerControls}',
  '                  </div>',
  '',
].join('\n');

export const composerLayoutOverlays = [
  'apps/web/src/components/chat/RubatoComposer.css',
  'apps/web/src/components/chat/RubatoComposer.browser.test.tsx',
  'apps/web/src/components/chat/useRubatoComposerModel.ts',
  'apps/web/src/components/chat/useRubatoComposerVoice.ts',
];

export const composerLayoutEdits = {
  'apps/web/src/components/chat/ChatComposer.tsx': [
    [
      '  compactDisabled: boolean;\n',
      '  compactDisabled: boolean;\n  sessionSpeedLabel?: string | null;\n',
      'replace',
    ],
    [
      '    activeProjectId,\n    projectName,\n',
      '    activeProjectId,\n    projectName,\n    sessionSpeedLabel,\n',
      'replace',
    ],
    // 쉬는 입력창의 오른쪽 여백은 upstream 이 액션 묶음 폭을 재서 잡는다(restingActionsWidth).
    // 그래서 Speed 라벨이 그 묶음 안에 있으면 따로 비울 것이 없다.
    [
      '                  <div\n                    ref={attachExpandedComposerControls}',
      '                  {sessionSpeedLabel ? (\n                    <span data-rubato-speed-label="" className="shrink-0 px-1 font-mono text-sm tabular-nums text-secondary-label">\n                      {sessionSpeedLabel}\n                    </span>\n                  ) : null}\n                  <div\n                    ref={attachExpandedComposerControls}',
      'replace',
    ],

    ['import { useComposerProviderModel } from "./useComposerProviderModel";','import { useRubatoComposerModel } from "./useRubatoComposerModel";', 'replace'],
    ['  } = useComposerProviderModel({', '  } = useRubatoComposerModel({', 'replace'],
    [`    candidateInstanceIds: [
      activeThread?.runtime?.providerInstanceId,
      activeThreadModelSelection?.instanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId:
      activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId,`,
      `    threadId: activeThread?.id,
    runtimeInstanceId: activeThread?.runtime?.providerInstanceId,
    lockedProvider,`, 'replace'],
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
    ['import { ComposerFooterPrimaryActions } from "./ComposerFooterControls";\n',
      [
        'import { ContextWindowMeter, ContextWindowMeterPlaceholder } from "./RubatoContextWindowMeter";',
        'import type { ContextWindowSnapshot as RubatoContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";',
        'import type { RubatoCacheSnapshot } from "~/state/rubatoSessionState";',
        '',
      ].join('\n')],
    ['  compactThreadUnavailable: boolean;\n',
      [
        '  /** Rubato: the context ring (composer-layout-edits.mjs). */',
        '  rubatoContextWindow?: RubatoContextWindowSnapshot | null;',
        '  rubatoCache?: RubatoCacheSnapshot | null;',
        '  rubatoReserveContextRing?: boolean;',
        '  rubatoCompactAvailable?: boolean;',
        '  rubatoCompactDisabledReason?: string | null;',
        '',
      ].join('\n')],
    ['    compactThreadUnavailable,\n    compactDisabled,\n',
      '    rubatoContextWindow,\n    rubatoCache,\n    rubatoReserveContextRing,\n    rubatoCompactAvailable,\n    rubatoCompactDisabledReason,\n'],
    ['                  <ComposerFooterPrimaryActions\n',
      [
        '                  {/* Rubato: the context ring with the prompt cache (composer-layout-edits.mjs). */}',
        '                  {!settings.contextWindowMeterEnabled ? null : rubatoContextWindow ? (',
        '                    <ContextWindowMeter',
        '                      usage={rubatoContextWindow}',
        '                      onCompact={rubatoCompactAvailable ? compactThreadContextStable : undefined}',
        '                      compactDisabled={',
        '                        compactDisabled || noProviderAvailable || isSendBusy || phase === "connecting"',
        '                      }',
        '                      compactDisabledReason={',
        '                        rubatoCompactDisabledReason ??',
        '                        (noProviderAvailable ? "Compacting is unavailable right now" : null)',
        '                      }',
        '                      environmentId={environmentId}',
        '                      rubatoCache={rubatoCache}',
        '                    />',
        '                  ) : rubatoReserveContextRing && settings.contextWindowMeterEnabled ? (',
        '                    <ContextWindowMeterPlaceholder />',
        '                  ) : null}',
        '',
      ].join('\n')],
    ['import { Button } from "../ui/button";', 'import "./RubatoComposer.css";\nimport { RubatoCallComposerButton } from "./RubatoCallComposerButton";\n'],
    ['import { Button } from "../ui/button";',
      'import { RubatoVoiceControl } from "./RubatoVoiceControl";\nimport { RubatoLiveDictationText } from "./RubatoLiveDictationText";\nimport { useRubatoComposerVoice } from "./useRubatoComposerVoice";\nimport { isElectron } from "../../env";\n'],
    ['  const { blocksSubmission: voiceInputActive, submitAfterDictation } = speechInput;\n',
      `  const voiceInput = useRubatoComposerVoice({
    ownerKey: composerDraftTargetKey,
    environmentId,
    projectName,
    threadRef: routeKind === "server" && routeThreadRef.threadId === activeThreadId ? routeThreadRef : null,
    draftText: prompt,
    composerEditorRef,
    hiddenThreadRef,
    readComposerSnapshot,
    promptRef,
    setPrompt,
    setComposerCursor,
    setComposerTrigger,
    isLiteralPendingAnswer,
  });
  const activeVoiceInput = isElectron ? voiceInput : speechInput;\n  const { blocksSubmission: voiceInputActive, submitAfterDictation } = activeVoiceInput;\n`, 'replace'],
    ['    (speechInput.preparing ? gt`Preparing voice input` : null);',
      '    (activeVoiceInput.preparing ? gt`Preparing voice input` : null);', 'replace'],
    ['    enabled: voiceInputActive && !speechInput.preparing,',
      '    enabled: voiceInputActive && !activeVoiceInput.preparing,', 'replace'],
    // The Mac app keeps one microphone, Rubato's: T3's own dictation button, its recording
    // capsule and its shortcut stay off there. A browser without the Mac app keeps T3's.
    ['    speech: speechInput,\n    disabled: dictationDisabled,\n',
      '    speech: speechInput,\n    disabled: dictationDisabled || isElectron,\n', 'replace'],
    ['  const speechControls =\n    showMic || speechInput.state.phase === "error" ? (\n',
      '  const speechControls =\n    (showMic || speechInput.state.phase === "error") && !isElectron ? (\n', 'replace'],
    ['                <div className={cn(dictationCoversDraft && "opacity-0")}>\n',
      [
        '                {voiceInput.showsLive ? (',
        '                  <RubatoLiveDictationText',
        '                    draft={voiceInput.liveDraft ?? { text: prompt, start: prompt.length, end: prompt.length }}',
        '                    connecting={voiceInput.state.phase === "preparing"}',
        '                    settling={voiceInput.stage === "settling"}',
        '                    committed={prompt}',
        '                  />',
        '                ) : null}',
        '',
      ].join('\n')],
    ['                    className={cn(showMobilePendingAnswerActions && "max-sm:pb-12")}\n',
      '                    containerClassName={cn(voiceInput.showsLive && "hidden")}\n'],
    // The model leads the row in both composers.
    [leadingControls,
      [
        '                {/* Rubato: the model leads the row, as on v0.1.0 (composer-layout-edits.mjs). */}',
        '                <div',
        '                  ref={attachExpandedComposerControls}',
        '                  data-chat-composer-controls="footer"',
        '                  data-chat-composer-footer-controls="true"',
        '                  className={cn("relative flex min-w-0 flex-1 items-center justify-start gap-0.5")}',
        '                >',
        '                  {composerControls}',
        '                </div>',
        '                <div',
        '                  data-chat-composer-actions="right"',
        '                  data-chat-composer-transition-actions="true"',
        '                  data-chat-composer-primary-actions-compact={',
        '                    isComposerPrimaryActionsCompact ? "true" : "false"',
        '                  }',
        '                  className="relative flex shrink-0 flex-nowrap items-center justify-end gap-2"',
        '                >',
        '',
      ].join('\n'),
      'replace'],
    // Speed, mic, call and attach stand before the ring and send.
    [footerControls,
      [
        '                  {isElectron ? (',
        '                    <RubatoVoiceControl',
        '                      state={voiceInput.state}',
        '                      stage={voiceInput.stage}',
        '                      readLevel={voiceInput.readLevel}',
        '                      onStart={voiceInput.start}',
        '                      onStop={voiceInput.stop}',
        '                      onCancel={voiceInput.cancel}',
        '                    />',
        '                  ) : null}',
        '                  <RubatoCallComposerButton environmentId={environmentId} threadId={activeThreadId} />',
        '                  {composerAttachButton ? composerAttachButton : null}',
        '',
      ].join('\n'),
      'replace'],
  ],
  'apps/web/src/components/chat/ComposerControlsBar.tsx': [
    ['const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";',
      '// Rubato: Base UI keeps data-pressed while the picker is click-open; only hover paints the button.\nconst MODEL_TRIGGER_STATES = "data-pressed:bg-transparent data-pressed:hover:bg-accent";',
      'replace'],
    ['    matchesDefault: accessMatchesDefault || props.permissionsShownInStrip,',
      '    // Rubato: the access mode is never shown as a chip (composer-layout-edits.mjs).\n    matchesDefault: true,',
      'replace'],
    ['      popupAlign={composerControlsCollapsed ? "start" : "end"}',
      '      // Rubato: the picker leads the row and opens above it from the left (composer-layout-edits.mjs).\n      popupAlign="start"',
      'replace'],
  ],
  // The picker's footer keeps speed and Ultracode; with neither it is not drawn.
  'apps/web/src/components/chat/ComposerModelEffort.tsx': [
    [[
      '    <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">',
      '      {props.traits ? <SpeedControl traits={props.traits} /> : null}',
      '      {props.traits ? <UltracodeControl traits={props.traits} /> : null}',
      '      <PermissionsMenu',
      '        runtimeMode={props.runtimeMode}',
      '        options={props.runtimeModeOptions}',
      '        onChange={props.onRuntimeModeChange}',
      '      />',
      '    </div>',
      '',
    ].join('\n'),
      [
        '    // Rubato: no access mode here (composer-layout-edits.mjs); an empty footer is not drawn.',
        '    <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2 empty:hidden">',
        '      {props.traits ? <SpeedControl traits={props.traits} /> : null}',
        '      {props.traits ? <UltracodeControl traits={props.traits} /> : null}',
        '    </div>',
        '',
      ].join('\n'),
      'replace'],
  ],
  // The new-thread strip's access control renders nothing; T3's stays in its file, unrendered.
  'apps/web/src/components/ComposerContextPermissions.tsx': [
    ['export function ComposerContextPermissions(props: {\n',
      [
        '// Rubato: the access mode is not shown (composer-layout-edits.mjs).',
        'export function ComposerContextPermissions(',
        '  _props: Parameters<typeof UpstreamComposerContextPermissions>[0],',
        '): null {',
        '  return null;',
        '}',
        '',
        'export function UpstreamComposerContextPermissions(props: {',
        '',
      ].join('\n'),
      'replace'],
  ],
  // T3's own test of the strip control keeps testing it.
  'apps/web/src/components/chat/ComposerPermissionsSection.browser.test.tsx': [
    ['import { ComposerContextPermissions } from "../ComposerContextPermissions";\n',
      'import { UpstreamComposerContextPermissions as ComposerContextPermissions } from "../ComposerContextPermissions";\n',
      'replace'],
  ],
  'apps/web/src/components/chat/ProviderModelPicker.tsx': [
    ['        className="before:hidden"\n',
      [
        '        // Rubato: stacked below 640px, the picker takes the window width (composer-layout-edits.mjs).',
        '        className={cn("before:hidden", docked && "max-sm:w-[min(30rem,calc(100vw-1rem))]")}',
        '',
      ].join('\n'),
      'replace'],
  ],
};
