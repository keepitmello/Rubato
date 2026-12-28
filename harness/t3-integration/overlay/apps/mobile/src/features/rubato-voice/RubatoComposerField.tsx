// Rubato: the phone composers' text field (thread and companion room), as ChatGPT's works.
//
// - It grows with its text from `minLines` to `maxLines` (at most the four lines T3's native editor
//   measures), then scrolls. The native editor reports its text's height without the vertical
//   insets, so the field adds them back (composerFieldLayout.ts); without them the top line was cut
//   off and the field stopped short of its text.
// - Once the text fills it, an expand control appears at the top of the column on its right, above
//   the composer's own buttons (`trailing`), and opens the draft full screen with its own send.
// - While live dictation runs for this composer, the editor shows the draft with the words heard
//   so far where the final text will land in the theme's muted ink, each new word fading in from the
//   theme's accent and back a moment later on its own clock, the caret after them; once the final
//   text lands it all turns from muted to full ink (ChatGPT's dictation, measured from the user's recording). It stays the draft's editor, read-only, so the keyboard stays up; the final text goes
//   into the draft through T3's controller at stop (client-runtime rubatoLiveDictationDisplay.ts).
import { columnStyle } from "../../lib/rubatoResponsive";
import { liveDictationDisplay } from "@t3tools/client-runtime/voice-input";
import { createDictationEdits, LIVE_SETTLE_MS, liveDictationTint, liveDictationPieces, liveDictationStore } from "@t3tools/shared/rubatoLiveDictation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ComposerEditor, type ComposerEditorProps } from "../../components/ComposerEditor";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import type { ComposerEditorProps as NativeEditorProps, ComposerEditorSelection } from "../../native/T3ComposerEditor.types";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { composerFieldHeight } from "./composerFieldLayout";
import { invalidateMacDictationWarm, onDictated, reportDictationEdits, warmMacDictation } from "./macLiveDictation";

export type RubatoComposerFieldProps = ComposerEditorProps & {
  /** Live dictation is running for this composer's draft. */
  readonly dictating: boolean;
  readonly lineHeight: number;
  readonly minLines?: number;
  readonly maxLines?: number;
  /** Offers the full-screen editor past `maxLines`, sending with this. */
  readonly expand?: {
    readonly sendLabel: string;
    readonly canSend: boolean;
    readonly onSend: () => void;
  };
  /** The composer's buttons, at the bottom of the column on the field's right. */
  readonly trailing?: ReactNode;
};

const EXPAND_LABELS = { open: "Expand", close: "Collapse" } as const;
const IGNORE_LIVE_TEXT_CHANGE = () => {};
type Rgba = readonly [number, number, number, number];
/** How long the committed text takes to turn from grey to ink. */
const SETTLE_MS = 160;
/** At most this often the colours are sent while words move (about 30 frames a second). */
const FRAME_MS = 33;

const mix = (from: Rgba, to: Rgba, amount: number, alpha = 1): Rgba => [
  from[0] + (to[0] - from[0]) * amount,
  from[1] + (to[1] - from[1]) * amount,
  from[2] + (to[2] - from[2]) * amount,
  alpha,
];

/** A theme colour string (#rgb, #rrggbb, #rrggbbaa or rgb[a](…)) as RGBA 0…1, or null. */
function rgbaOf(color: unknown): Rgba | null {
  if (typeof color !== "string") return null;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
  if (hex && (hex.length === 3 || hex.length === 6 || hex.length === 8)) {
    const full = hex.length === 3 ? hex.split("").map((digit) => digit + digit).join("") : hex;
    const channel = (index: number) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16) / 255;
    return [channel(0), channel(1), channel(2), full.length === 8 ? channel(3) : 1];
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim())?.[1]?.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (rgb && rgb.length >= 3 && rgb.every(Number.isFinite)) return [rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255, rgb[3] ?? 1];
  return null;
}

type FieldDisplay = {
  readonly value: string;
  readonly selection: ComposerEditorSelection;
  readonly dictation: NonNullable<NativeEditorProps["dictation"]>;
};

/**
 * For a plain text field (a scheduled task's prompt): the draft with the words heard so far placed
 * where the final text will land, while dictation runs; null otherwise.
 */
export function useLiveDictationValue(
  active: boolean,
  draft: string,
  selection: ComposerEditorSelection | undefined,
): string | null {
  const snapshot = useSyncExternalStore(liveDictationStore.subscribe, liveDictationStore.snapshot);
  if (!active) return null;
  return liveDictationDisplay(
    draft,
    selection ?? { start: draft.length, end: draft.length },
    liveDictationPieces(snapshot),
    Date.now(),
  ).value;
}

/**
 * What the field shows while dictation runs, and for a moment after: the draft with the heard
 * words placed where the final text lands, every word fading in from the theme's accent and fading to its muted ink on its own
 * clock, and once the final text is in the draft, all of it turning from grey to ink.
 */
function useLiveDictationDisplay(
  active: boolean,
  draft: string,
  selection: ComposerEditorSelection | undefined,
  ink: Rgba,
  heard: { readonly grey: Rgba; readonly blue: Rgba },
): FieldDisplay | null {
  const snapshot = useSyncExternalStore(liveDictationStore.subscribe, liveDictationStore.snapshot);
  const [now, setNow] = useState(() => Date.now());
  const [settledAt, setSettledAt] = useState<number | null>(null);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active) setSettledAt(null);
    else if (Platform.OS === "ios" && wasActive.current) setSettledAt(Date.now());
    wasActive.current = active;
  }, [active]);
  const start = selection?.start ?? draft.length;
  const end = selection?.end ?? draft.length;
  const placement = useMemo(() => {
    if (!active) return null;
    const pieces = liveDictationPieces(snapshot);
    const display = liveDictationDisplay(draft, {start, end}, pieces, Date.now());
    if (Platform.OS !== "ios" || !display.animating) return {display, spans: []};
    // Only newly heard words can change color. Resolve their offsets once per transcript.
    const text = pieces.map(piece => piece.text).join("");
    let offset = display.heard.start - (text.length - text.trimStart().length);
    const now = Date.now();
    const spans = pieces.flatMap(piece => {
      const from = Math.max(display.heard.start, offset);
      offset += piece.text.length;
      const to = Math.min(offset, display.heard.end);
      return piece.at !== null && now - piece.at < LIVE_SETTLE_MS && to > from
        ? [{start: from, end: to, at: piece.at}] : [];
    });
    return {display, spans};
  }, [active, snapshot, draft, start, end]);
  const live = placement?.display;
  const runs = placement?.spans.filter(span => now - span.at < LIVE_SETTLE_MS) ?? [];
  const settling = Platform.OS === "ios" && !active && settledAt !== null && now - settledAt < SETTLE_MS;
  // One frame after another while a word moves or the committed text turns to ink.
  const moving = runs.length > 0 || settling;
  useEffect(() => {
    if (!moving) return;
    const timer = setTimeout(() => setNow(Date.now()), FRAME_MS);
    return () => clearTimeout(timer);
  }, [moving, now]);
  if (live) {
    return {
      value: live.value,
      selection: live.selection,
      dictation: {
        base: heard.grey,
        runs: runs.map((run) => {
          const tint = liveDictationTint(now - run.at);
          return {
            start: run.start,
            end: run.end,
            color: mix(heard.grey, heard.blue, tint.blue, tint.visible),
          };
        }),
      },
    };
  }
  if (settling && settledAt !== null) {
    return {
      value: draft,
      selection: selection ?? { start: draft.length, end: draft.length },
      dictation: { base: mix(heard.grey, ink, Math.min(1, Math.max(0, (now - settledAt) / SETTLE_MS))), runs: [] },
    };
  }
  return null;
}

export function RubatoComposerField({
  dictating,
  lineHeight,
  minLines = 1,
  maxLines = 4,
  expand,
  trailing,
  style,
  ...props
}: RubatoComposerFieldProps) {
  const theme = useUniwindTheme();
  const ink = rgbaOf(StyleSheet.flatten(props.textStyle)?.color) ?? rgbaOf(theme["--color-foreground"]) ?? [0, 0, 0, 1];
  // Heard words: the theme's muted ink, each new word fading in from its accent (as ChatGPT's
  // dictation fades grey and blue, in the active theme's colours).
  const heard = {
    grey: rgbaOf(theme["--color-foreground-muted"]) ?? ink,
    blue: rgbaOf(theme["--color-primary-text"]) ?? ink,
  };
  const live = useLiveDictationDisplay(dictating, props.value, props.selection, ink, heard);
  const inset = props.contentInsetVertical ?? 0;
  const [contentHeight, setContentHeight] = useState(0);
  const { height, overflows } = composerFieldHeight({ contentHeight, lineHeight, inset, minLines, maxLines });
  const [fullScreen, setFullScreen] = useState(false);
  // A dictation the person changed is reported once the draft goes out (the Mac keeps the fixed words
  // for the user dream's dictation vocabulary); another draft starts afresh.
  const edits = useRef(createDictationEdits());
  const dictatingRef = useRef(dictating);
  dictatingRef.current = dictating;
  useEffect(() => onDictated((text) => {
    if (dictatingRef.current) edits.current.dictated(text);
  }), []);
  useEffect(() => edits.current.reset(), [props.draftKey]);
  useEffect(() => {
    const report = edits.current.draft(props.value);
    if (report) reportDictationEdits(report);
  }, [props.value]);
  useEffect(() => {
    if (dictating) setFullScreen(false);
  }, [dictating]);
  // The dictation connection opens ahead while a composer is on screen: now, and when the app comes
  // back. A press then speaks into an open connection.
  useEffect(() => {
    if (props.readOnly) return;
    warmMacDictation();
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        if (previousState !== "active") invalidateMacDictationWarm();
        warmMacDictation();
      }
      previousState = state;
    });
    return () => subscription.remove();
  }, [props.readOnly]);

  const showsExpand = expand !== undefined && overflows && !dictating;
  return (
    <View className="flex-row items-stretch">
      <View className="min-w-0 flex-1">
        <ComposerEditor
          {...props}
          value={live?.value ?? props.value}
          selection={live?.selection ?? props.selection}
          dictation={live?.dictation ?? null}
          readOnly={props.readOnly || dictating}
          onFocus={() => {
            warmMacDictation();
            props.onFocus?.();
          }}
          // The display is not the draft: nothing it does may reach the draft's selection.
          onChangeText={dictating ? IGNORE_LIVE_TEXT_CHANGE : props.onChangeText}
          onSelectionChange={dictating ? undefined : props.onSelectionChange}
          scrollEnabled
          onContentSizeChange={(size) => setContentHeight(size.height)}
          style={[style, { height, minHeight: undefined, maxHeight: undefined }]}
        />
      </View>
      {trailing !== undefined || showsExpand ? (
        <View className="items-end justify-between">
          {showsExpand ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={EXPAND_LABELS.open}
              hitSlop={10}
              onPress={() => setFullScreen(true)}
              className="mr-1 mt-2 h-7 w-7 items-center justify-center rounded-full bg-subtle active:opacity-60"
            >
              <SymbolView
                name="arrow.up.left.and.arrow.down.right"
                size={12}
                weight="semibold"
                tintColorClassName="accent-icon-muted"
              />
            </Pressable>
          ) : <View />}
          {trailing}
        </View>
      ) : null}
      {expand ? (
        <FullScreenComposer
          visible={fullScreen}
          onClose={() => setFullScreen(false)}
          editor={props}
          send={expand}
        />
      ) : null}
    </View>
  );
}

/** The draft over the whole screen: a collapse control, the editor, and send above the keyboard. */
function FullScreenComposer(props: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly editor: ComposerEditorProps;
  readonly send: NonNullable<RubatoComposerFieldProps["expand"]>;
}) {
  const insets = useSafeAreaInsets();
  const { ref: _inlineRef, style: _inlineStyle, ...editor } = props.editor;
  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <View className="flex-1 bg-screen">
        <View className="flex-row justify-end px-4" style={{ ...columnStyle("conversation"), paddingTop: Platform.OS === "android" ? insets.top + 16 : 16 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={EXPAND_LABELS.close}
            hitSlop={10}
            onPress={props.onClose}
            className="h-8 w-8 items-center justify-center rounded-full bg-subtle active:opacity-60"
          >
            <SymbolView
              name="arrow.down.right.and.arrow.up.left"
              size={13}
              weight="semibold"
              tintColorClassName="accent-icon-muted"
            />
          </Pressable>
        </View>
        <KeyboardAvoidingView behavior="padding" style={{ ...columnStyle("conversation"), flex: 1 }}>
          <View className="flex-1 px-5 pt-1">
            <ComposerEditor {...editor} autoFocus scrollEnabled style={{ flex: 1 }} />
          </View>
          <View
            className="flex-row justify-end px-4 pt-2"
            style={{ paddingBottom: Math.max(insets.bottom, 12) }}
          >
            <ComposerActionButton
              accessibilityLabel={props.send.sendLabel}
              icon="arrow.up"
              variant="primary"
              disabled={!props.send.canSend}
              onPress={() => {
                props.onClose();
                props.send.onSend();
              }}
            />
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}
