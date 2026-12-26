// Voice hooks are kept together so unrelated T3 overlays retain their ownership.
export const voiceOverlays = [
  'apps/server/src/RubatoVoice.ts',
  'apps/web/src/state/rubatoVoice.ts',
  'apps/web/src/state/rubatoVoice.test.ts',
  'apps/web/src/components/chat/useRubatoVoiceInput.ts',
  'apps/web/src/components/chat/RubatoVoiceControl.tsx',
  'apps/web/src/state/rubatoVoiceSettings.ts',
  'apps/web/src/components/settings/RubatoVoiceSettings.tsx',
  'apps/web/src/components/chat/RubatoLiveDictationText.tsx',
  'apps/web/src/components/chat/RubatoVoiceControl.css',
  'packages/shared/src/rubatoLiveDictation.ts',
  'packages/shared/src/rubatoLiveDictation.test.ts',
  'packages/contracts/src/rubatoVoiceMark.test.ts',
];

export const voiceEdits = {
  // The live dictation module is shared with the phone (@t3tools/shared/rubatoLiveDictation).
  'packages/shared/package.json': [
    ['    "./composerTrigger": "./src/composerTrigger.ts",\n',
      '    "./rubatoLiveDictation": "./src/rubatoLiveDictation.ts",\n'],
  ],
  // Settings › Voice › Voice input (settings/RubatoVoiceSettings.tsx), found by search.
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoVoiceRouteLayer } from "./RubatoVoice.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoVoiceRouteLayer,\n'],
  ],
  // Presence: which thread a phone has open (its V2 thread subscription) and
  // whether it is in the foreground (its activity report).
  'apps/server/src/ws.ts': [
    ['import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";', 'import { noteVoiceActivity, noteVoiceSubscription } from "./RubatoVoice.ts";\n'],
    ['export const layerOrchestrationReadWsRpc = OrchestrationReadWsRpcGroup.toLayer(\n',
      'const makeLayerOrchestrationReadWsRpc = (currentSessionId?: AuthSessionId) =>\n  OrchestrationReadWsRpcGroup.toLayer(\n', 'replace'],
    ['      [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input) =>\n        Stream.unwrap(\n          Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(\n',
      '      [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input, metadata) =>\n        Stream.unwrap(\n          Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(\n            Effect.andThen(\n              currentSessionId\n                ? noteVoiceSubscription({ sessionId: currentSessionId, rpcClientId: metadata.client.id, threadId: input.threadId })\n                : Effect.void,\n            ),\n', 'replace'],
    ['export const layerOrchestrationDispatchWsRpc = (options: {\n',
      'export const layerOrchestrationReadWsRpc = makeLayerOrchestrationReadWsRpc();\n\n'],
    ['    layerOrchestrationReadWsRpc,\n',
      '    makeLayerOrchestrationReadWsRpc(currentSession.sessionId),\n', 'replace'],
    ['        [WS_METHODS.serverReportClientActivity]: (input, metadata) =>\n          Ref.update(rpcClientIds, (clientIds) => {',
      '        [WS_METHODS.serverReportClientActivity]: (input, metadata) =>\n          Ref.update(rpcClientIds, (clientIds) => {\n            noteVoiceActivity({ ...input, sessionId: currentSessionId, rpcClientId: metadata.client.id });', 'replace'],
  ],
  // A dictated message carries an invisible mark in front (RUBATO_VOICE_MARK); a call's or
  // Telegram's voice message carries "[voice] ". The model reads "[voice]" and interprets a misheard
  // word; a person sees the words with a light underline (user, 2026-11-24). One place says what the
  // mark is and how each side reads it, beside the model-facing sender note it joins.
  'packages/contracts/src/orchestrationV2.ts': [
    ['const LEADING_COMMAND = ',
      [
        '/**',
        ' * Rubato: the invisible mark the composers put in front of dictated text. It travels with the',
        ' * draft and the message on every path; withMessageSenderNote turns it into "[voice]" for the',
        ' * model, and the bubbles draw the message underlined instead (rubatoVoiceDisplay).',
        ' */',
        'export const RUBATO_VOICE_MARK = "\\u2063";',
        'const RUBATO_VOICE_TAG = /^\\[voice\\][ \\t]*/;',
        '',
        '/** A person\'s view of a message: without the mark or a leading "[voice]", and whether it was spoken. */',
        'export function rubatoVoiceDisplay(text: string): { readonly text: string; readonly voiced: boolean } {',
        '  if (text.startsWith(RUBATO_VOICE_MARK)) return { text: text.slice(RUBATO_VOICE_MARK.length), voiced: true };',
        '  const tag = RUBATO_VOICE_TAG.exec(text);',
        '  return tag ? { text: text.slice(tag[0].length), voiced: true } : { text, voiced: false };',
        '}',
        '',
        '/** The model\'s view: the mark reads as "[voice] ", so a misheard word is read as one. */',
        'export function rubatoVoiceForModel(text: string): string {',
        '  return text.startsWith(RUBATO_VOICE_MARK) ? "[voice] " + text.slice(RUBATO_VOICE_MARK.length) : text;',
        '}',
        '',
        '',
      ].join('\n')],
    ['  text: string,\n): string {\n  const agent = message.createdBy === "agent";',
      '  rawText: string,\n): string {\n  // Rubato: a dictated message reaches the model as "[voice] …".\n  const text = rubatoVoiceForModel(rawText);\n  const agent = message.createdBy === "agent";', 'replace'],
  ],
  // Every phone composer dictates through this hook; the Mac composer marks it in
  // useRubatoVoiceInput.ts. A GitHub issue comment is read by people, not a model, so it opts out.
  'apps/mobile/src/features/voice-input/useVoiceInputController.ts': [
    ['import { appAtomRegistry } from "../../state/atom-registry";',
      'import type { ScopedThreadRef } from "@t3tools/contracts";\nimport { environmentThreadDetails } from "../../state/threads";\nimport { dictationContext, dictationKeyterms } from "@t3tools/shared/rubatoLiveDictation";\n'],
    ['  readonly ownerKey: string | null;\n  readonly label: string;',
      '  readonly dictationThread?: ScopedThreadRef | null;\n'],
    ['    void session.start({\n',
      `    const ref = captured.dictationThread;
    const projection = ref && !captured.recordingHandler
      ? appAtomRegistry.get(environmentThreadDetails.threadAtom(ref))?.projection
      : undefined;
    void session.start({
      dictationContext: ref && projection ? dictationContext(ref.threadId, projection) : "",
      dictationKeyterms: ref && projection ? dictationKeyterms(ref.threadId, projection) : [],
`, 'replace'],
    ['import { useGlobalVoiceInput, voiceInputAvailableAtom } from "./VoiceInputProvider";\n',
      'import { withRubatoVoiceMark } from "@t3tools/shared/rubatoLiveDictation";\n'],
    ['  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;\n}) {\n',
      '  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;\n  /** Rubato: true where the text goes to people, not a model; no voice mark. */\n  readonly withoutVoiceMark?: boolean;\n}) {\n', 'replace'],
    ['        (text, selection) => {\n          captured.onChangeDraftMessage(text, selection);\n',
      '        (committedText, committedSelection) => {\n          const { text, selection } = captured.withoutVoiceMark\n            ? { text: committedText, selection: committedSelection }\n            : withRubatoVoiceMark({ text: committedText, selection: committedSelection });\n          captured.onChangeDraftMessage(text, selection);\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadComposer.tsx': [
    ['  const voiceInput = useVoiceInputController({\n    disabled: composerLocked,',
      `  const voiceInput = useVoiceInputController({
    dictationThread: props.isDraft ? null : { environmentId: props.environmentId, threadId: props.selectedThread.id },
    disabled: composerLocked,`, 'replace'],
  ],
  'apps/mobile/src/features/issues/IssueCommentComposer.tsx': [
    ['    onChangeDraftMessage: changeDraft,\n    onChangeSelection: setSelection,\n  });\n',
      '    onChangeDraftMessage: changeDraft,\n    onChangeSelection: setSelection,\n    withoutVoiceMark: true,\n  });\n', 'replace'],
  ],
  // VoiceInputController.resolveTranscriptCommit already merges a transcript into a draft that
  // changed while recording without overwriting edits. Refusing any text mismatch in mobile's
  // VoiceInputSession discards the whole recording (e.g. on Korean IME commit or a paste).
  'apps/mobile/src/features/voice-input/voiceInputSession.ts': [
    ['export type VoiceInputTarget = {\n', 'export type VoiceInputTarget = {\n  readonly dictationContext?: string;\n  readonly dictationKeyterms?: ReadonlyArray<string>;\n', 'replace'],
    ['  get label(): string | null {\n',
      '  get dictationContext(): string {\n    return this.target?.dictationContext ?? "";\n  }\n\n  get dictationKeyterms(): ReadonlyArray<string> {\n    return this.target?.dictationKeyterms ?? [];\n  }\n\n'],
    ['      readDraft: () => {\n        const draft = this.target?.readDraft() ?? null;\n        const revision = this.target?.readResetGeneration?.() ?? draft?.text;\n        return revision === this.startRevision ? draft : null;\n      },\n',
      '      // Rubato: pass the live draft through so resolveTranscriptCommit merges edits instead of discarding the transcript,\n      // while still respecting explicit draft reset generations.\n      readDraft: () => {\n        const draft = this.target?.readDraft() ?? null;\n        if (!draft) return null;\n        const resetGeneration = this.target?.readResetGeneration?.();\n        return resetGeneration === undefined || resetGeneration === this.startRevision ? draft : null;\n      },\n', 'replace'],
  ],
  'apps/mobile/src/features/voice-input/voiceInputSession.test.ts': [
    ['  beforeEach(() => resetVoiceInputGlobalsForTests());\n',
      `  beforeEach(() => resetVoiceInputGlobalsForTests());

  it("keeps dictation context with the recording target and clears it for an unrelated composer", async () => {
    const { session } = createSession();
    const target = (key: string) => createVoiceInputTarget(key, () => "", vi.fn(), { start: 0, end: 0 });
    await session.start({ ...target("thread"), dictationContext: "Rubato. 받아쓰기", dictationKeyterms: ["채보", "Arcaea"] });
    await session.start({ ...target("other"), dictationContext: "other", dictationKeyterms: ["other"] });
    expect(session.dictationContext).toBe("Rubato. 받아쓰기");
    expect(session.dictationKeyterms).toEqual(["채보", "Arcaea"]);
    await session.controller.stop();
    await session.start(target("issue"));
    expect(session.dictationContext).toBe("");
    expect(session.dictationKeyterms).toEqual([]);
    await session.controller.stop();
  });
`, 'replace'],
    ['  it.each(["changed", "removed"] as const)(\n    "does not overwrite a %s starting draft",\n    async (change) => {\n      const { session } = createSession();\n      let text: string | null = "first";\n      const commit = vi.fn();\n      await session.start(\n        createVoiceInputTarget("first", () => text, commit, { start: 5, end: 5 }),\n      );\n      text = change === "removed" ? null : "edited prompt";\n      await session.controller.stop();\n      expect(commit).not.toHaveBeenCalled();\n      expect(session.controller.currentState.error).toContain("draft changed");\n    },\n  );\n',
      '  it("merges the transcript into a changed starting draft without overwriting edits", async () => {\n    const { session } = createSession();\n    let text: string | null = "first";\n    const commit = vi.fn();\n    await session.start(\n      createVoiceInputTarget("first", () => text, commit, { start: 5, end: 5 }),\n    );\n    text = "edited prompt";\n    await session.controller.stop();\n    expect(commit).toHaveBeenCalledWith("edited prompt spoken text", { start: 5, end: 5 }, expect.any(Function));\n    expect(session.controller.currentState.phase).toBe("idle");\n  });\n\n  it("does not overwrite a removed starting draft", async () => {\n    const { session } = createSession();\n    let text: string | null = "first";\n    const commit = vi.fn();\n    await session.start(\n      createVoiceInputTarget("first", () => text, commit, { start: 5, end: 5 }),\n    );\n    text = null;\n    await session.controller.stop();\n    expect(commit).not.toHaveBeenCalled();\n    expect(session.controller.currentState.error).toContain("draft changed");\n  });\n', 'replace'],
  ],
  // A title made from the first message is the person's words.
  'packages/client-runtime/src/operations/threadTitle.ts': [
    ['import { truncate } from "@t3tools/shared/String";\n',
      'import { rubatoVoiceDisplay } from "@t3tools/contracts";\n'],
    ['  const prose = replaceComposerContextReferences(value, (reference) => {\n',
      '  const prose = replaceComposerContextReferences(rubatoVoiceDisplay(value).text, (reference) => {\n', 'replace'],
  ],
  // The Mac thread's bubble: a spoken message is drawn underlined, without its mark.
  'apps/web/src/components/chat/TimelineUserMessageRow.tsx': [
    ['import ChatMarkdown from "../ChatMarkdown";\n',
      'import { rubatoVoiceDisplay } from "@t3tools/contracts";\n'],
    ['  if (props.text.length === 0) {\n    return null;\n  }\n',
      '  const voice = rubatoVoiceDisplay(props.text);\n  if (voice.text.length === 0) {\n    return null;\n  }\n', 'replace'],
    ['  const { text, secrets } = linkPastedSecretReferences(props.text);\n',
      '  const { text, secrets } = linkPastedSecretReferences(voice.text);\n', 'replace'],
    ['            copyMarkdown={props.text.slice(secret.start, secret.end)}\n',
      '            copyMarkdown={voice.text.slice(secret.start, secret.end)}\n', 'replace'],
    ['      className="text-message-foreground user-message-markdown"\n',
      '      className={cn(\n        "text-message-foreground user-message-markdown",\n        voice.voiced && RUBATO_VOICE_UNDERLINE,\n      )}\n', 'replace'],
    ['const UserMessageBody = memo(function UserMessageBody(props: {',
      '/** Rubato: a spoken message, underlined lightly in its own ink. */\nconst RUBATO_VOICE_UNDERLINE =\n  "[text-decoration-line:underline] [text-decoration-thickness:1px] [text-decoration-color:color-mix(in_srgb,currentColor_15%,transparent)] [text-underline-offset:0.3em]";\n\n'],
  ],
  // The phone thread's bubble: a spoken message without links or chips is plain words, underlined.
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    ['import type { ToolCallVisibility } from "@t3tools/contracts/settings";\n',
      'import { rubatoVoiceDisplay } from "@t3tools/contracts";\nimport { rubatoFaintInk } from "../companions/roomColors";\n'],
    ['    const renderedText = isUser\n      ? withoutVoiceReferences(\n          presentation.text,\n          message.context,\n          attachments.length > 0 ? attachments : pendingAttachments,\n        )\n      : presentation.text;\n',
      '    const rawRenderedText = isUser\n      ? withoutVoiceReferences(\n          presentation.text,\n          message.context,\n          attachments.length > 0 ? attachments : pendingAttachments,\n        )\n      : presentation.text;\n    const voice = isUser ? rubatoVoiceDisplay(rawRenderedText) : { text: rawRenderedText, voiced: false };\n    const renderedText = voice.text;\n', 'replace'],
    ['                        <UserMessageContent\n                          text={renderedText}\n',
      '                        {voice.voiced && !message.context?.records.length && !renderedText.includes("t3-context:") ? (\n                          <Text\n                            selectable\n                            style={{\n                              color: styles.nativeTextStyle.color,\n                              fontSize: styles.nativeTextStyle.fontSize,\n                              lineHeight: styles.nativeTextStyle.lineHeight,\n                              fontFamily: styles.nativeTextStyle.fontFamily,\n                              textDecorationLine: "underline",\n                              // A very light line in the bubble\'s own ink under spoken words.\n                              textDecorationColor: rubatoFaintInk(styles.nativeTextStyle.color),\n                            }}\n                          >\n                            {renderedText}\n                          </Text>\n                        ) : (\n                        <UserMessageContent\n                          text={renderedText}\n', 'replace'],
    ['                          renderImage={props.renderMarkdownImage}\n                          onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}\n                          reply={message.projectedItem}\n                        />\n                      </CollapsibleUserMessageBody>',
      '                          renderImage={props.renderMarkdownImage}\n                          onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}\n                          reply={message.projectedItem}\n                        />\n                        )}\n                      </CollapsibleUserMessageBody>', 'replace'],
  ],
};
