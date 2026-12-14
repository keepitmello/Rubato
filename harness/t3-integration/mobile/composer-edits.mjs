// The companion room's composer field and live dictation (rubato-voice/RubatoComposerField.tsx):
// the field grows with its text up to four lines and opens full screen from there, and dictation
// writes its words into the field while the person talks, grey with the newest words blue (user
// 2026-11-20, after ChatGPT's iOS app). The words come from the Mac's one-time key and OpenAI's
// live transcription (rubato-voice/macLiveDictation.ts, @t3tools/shared/rubatoLiveDictation).
// Thread composers keep T3's own composer and dictation controls; they transcribe through the same
// Mac (shell-edits.mjs, VoiceInputProvider), and show the draft with the heard words in it above the
// dictation row (rubato-voice/RubatoLiveWords.tsx): T3 flips the draft row away while dictating.
//
// T3 pieces this touches:
// - T3ComposerEditorView/Module (iOS): `dictationJson` colours the text word by word. The field's
//   height comes from T3's own onContentSizeChange, which leaves out the vertical insets and stops at
//   four lines (rubato-voice/composerFieldLayout.ts).
// - rubatoLiveDictationDisplay beside the shared voice controller places the heard words where the
//   final text will land, for this field and the desktop's.
// - ScheduledTaskPromptField: its plain text field shows the heard words while dictating.
export const mobileComposerOverlays = [
  'apps/mobile/src/features/rubato-voice/RubatoComposerField.tsx',
  'apps/mobile/src/features/rubato-voice/RubatoDictationStrip.tsx',
  'apps/mobile/src/features/rubato-voice/RubatoLiveWords.tsx',
  'apps/mobile/src/features/rubato-voice/composerFieldLayout.ts',
  'apps/mobile/src/features/rubato-voice/composerFieldLayout.test.ts',
  // Shared with the desktop's composer, which places the heard words the same way.
  'packages/client-runtime/src/voice-input/rubatoLiveDictationDisplay.ts',
  'packages/client-runtime/src/voice-input/rubatoLiveDictationDisplay.test.ts',
];

const SWIFT_VIEW = 'apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditorView.swift';

export const mobileComposerEdits = {
  [SWIFT_VIEW]: [
    ['private enum ComposerEnterBehavior: String {\n', [
      '/// Rubato: how live dictation colours the text. `base` is every character\'s colour (the theme\'s',
      '/// placeholder grey when absent); each run then paints its range (source offsets) its own colour.',
      '/// Colours are RGBA, 0...1. The words fade in blue and fade to grey on their own clocks, as',
      '/// ChatGPT draws dictation; the JS side sends a new payload each frame while something moves.',
      'private struct ComposerDictationRun: Decodable, Equatable {',
      '  let start: Int',
      '  let end: Int',
      '  let color: [Double]',
      '}',
      '',
      'private struct ComposerDictationPayload: Decodable, Equatable {',
      '  let base: [Double]?',
      '  let runs: [ComposerDictationRun]',
      '}',
      '',
      '',
    ].join('\n')],
    ['  private let placeholderLabel = UILabel()\n', '  private var dictation: ComposerDictationPayload?\n'],
    ['  func setPlaceholder(_ placeholder: String) {\n', [
      '  func setDictationJson(_ json: String) {',
      '    let next = json.isEmpty ? nil : decode(ComposerDictationPayload.self, from: json)',
      '    guard next != dictation else {',
      '      return',
      '    }',
      '    dictation = next',
      '    // Only colours change frame to frame: repaint them in place when the text is the document,',
      '    // so the caret, the keyboard and the layout are left alone.',
      '    if textView.serializedText() == value && documentMatchesExpectedTokens() {',
      '      let storage = textView.textStorage',
      '      storage.beginEditing()',
      '      applyDictationColors(to: storage)',
      '      storage.endEditing()',
      '    } else {',
      '      applyControlledDocument(force: true)',
      '    }',
      '  }',
      '',
      '  private func dictationColor(_ rgba: [Double]?) -> UIColor? {',
      '    guard let rgba, rgba.count == 4 else {',
      '      return nil',
      '    }',
      '    return UIColor(red: rgba[0], green: rgba[1], blue: rgba[2], alpha: rgba[3])',
      '  }',
      '',
      '  private func applyDictationColors(to text: NSMutableAttributedString) {',
      '    let whole = NSRange(location: 0, length: text.length)',
      '    guard let dictation else {',
      '      text.addAttribute(.foregroundColor, value: UIColor(composerHex: theme.text) ?? .label, range: whole)',
      '      return',
      '    }',
      '    let base = dictationColor(dictation.base) ?? UIColor(composerHex: theme.placeholder) ?? .secondaryLabel',
      '    text.addAttribute(.foregroundColor, value: base, range: whole)',
      '    for run in dictation.runs {',
      '      let start = min(text.length, displayOffset(forSourceOffset: run.start))',
      '      let end = min(text.length, displayOffset(forSourceOffset: run.end))',
      '      guard end > start, let color = dictationColor(run.color) else {',
      '        continue',
      '      }',
      '      text.addAttribute(.foregroundColor, value: color, range: NSRange(location: start, length: end - start))',
      '    }',
      '  }',
      '',
      '',
    ].join('\n')],
    [[
      '    if cursor < source.length {',
      '      appendPlainText(',
      '        source.substring(with: NSRange(location: cursor, length: source.length - cursor)),',
      '        to: result',
      '      )',
      '    }',
      '    return result',
      '  }',
    ].join('\n'), [
      '    if cursor < source.length {',
      '      appendPlainText(',
      '        source.substring(with: NSRange(location: cursor, length: source.length - cursor)),',
      '        to: result',
      '      )',
      '    }',
      '    if dictation != nil {',
      '      applyDictationColors(to: result)',
      '    }',
      '    return result',
      '  }',
    ].join('\n'), 'replace'],
  ],
  'apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditorModule.swift': [
    ['      Prop("placeholder") { (view: T3ComposerEditorView, placeholder: String) in\n', [
      '      Prop("dictationJson") { (view: T3ComposerEditorView, json: String) in',
      '        view.setDictationJson(json)',
      '      }',
      '',
    ].join('\n')],
  ],
  'apps/mobile/src/native/T3ComposerEditor.ios.tsx': [
    ['  readonly onComposerBlur?: () => void;\n', '  readonly dictationJson: string;\n'],
    ['  contentInsetVertical = 0,\n  readResetGeneration = NO_RESET,\n  ...props\n}: ComposerEditorProps) {',
      '  contentInsetVertical = 0,\n  readResetGeneration = NO_RESET,\n  dictation,\n  ...props\n}: ComposerEditorProps) {', 'replace'],
    ['      clipboardFragment={props.clipboardFragment ?? ""}\n',
      '      dictationJson={dictation ? JSON.stringify(dictation) : ""}\n'],
  ],
  'apps/mobile/src/native/T3ComposerEditor.types.ts': [
    ['  readonly onSubmit?: (alternate: boolean) => void;\n}', [
      '  readonly onSubmit?: (alternate: boolean) => void;',
      '  /**',
      '   * Rubato (iOS): how live dictation colours the text: every character `base` (the placeholder grey',
      '   * when absent), each run its own colour. RGBA, 0…1.',
      '   */',
      '  readonly dictation?: {',
      '    readonly base?: readonly [number, number, number, number];',
      '    readonly runs: ReadonlyArray<{ readonly start: number; readonly end: number; readonly color: readonly [number, number, number, number] }>;',
      '  } | null;',
      '}',
    ].join('\n'), 'replace'],
  ],
  'packages/client-runtime/src/voice-input/index.ts': [
    ['export {\n  VoiceTranscriptionError,\n',
      'export {\n  liveDictationDisplay,\n  type LiveDictationDisplay,\n  type LiveDictationRun,\n} from "./rubatoLiveDictationDisplay.ts";\n'],
  ],
  // The thread composer: the draft with the words heard so far above the dictation row while dictating.
  'apps/mobile/src/features/threads/ThreadComposer.tsx': [
    ['} from "../voice-input/ComposerDictationControl";\n',
      '} from "../voice-input/ComposerDictationControl";\nimport { RubatoLiveWords } from "../rubato-voice/RubatoLiveWords";\n', 'replace'],
    ['          <View\n            onLayout={(event) => {\n              compactEditor.onRowLayout(event);',
      '          <RubatoLiveWords\n            visible={showDictationLevel}\n            draft={draftMessage}\n            selection={composerMenu.selection}\n            textStyle={bodyText}\n          />\n'],
  ],
  // A scheduled task's prompt is a plain text field: it shows the heard words grey while dictating.
  'apps/mobile/src/features/settings/components/ScheduledTaskPromptField.tsx': [
    ["import type { useVoiceInputController } from \"../../voice-input/useVoiceInputController\";\n",
      "import { useLiveDictationValue } from \"../../rubato-voice/RubatoComposerField\";\n"],
    ["  const voice = props.voiceInput;\n",
      "  const voice = props.voiceInput;\n  // Rubato: the words heard so far, in the field while dictation runs (live dictation).\n  const liveValue = useLiveDictationValue(voice.isBusy, props.value, props.selection);\n", 'replace'],
    ["  const dictationCoversDraft =\n    !voice.draftHadText &&",
      "  const dictationCoversDraft =\n    !voice.draftHadText &&\n    !liveValue &&", 'replace'],
    ["            value={props.value}\n            onChangeText={props.onChange}\n            selection={props.selection}\n            onSelectionChange={({ nativeEvent }) => props.onChangeSelection(nativeEvent.selection)}",
      "            value={liveValue ?? props.value}\n            onChangeText={props.onChange}\n            selection={liveValue === null ? props.selection : undefined}\n            onSelectionChange={({ nativeEvent }) => {\n              if (liveValue === null) props.onChangeSelection(nativeEvent.selection);\n            }}", 'replace'],
    ["            className=\"max-h-40 min-h-24 min-w-0 font-sans text-base text-foreground\"\n",
      "            className={\n              liveValue === null\n                ? \"max-h-40 min-h-24 min-w-0 font-sans text-base text-foreground\"\n                : \"max-h-40 min-h-24 min-w-0 font-sans text-base text-foreground-muted\"\n            }\n", 'replace'],
  ],
};
