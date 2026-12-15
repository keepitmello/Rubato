// Rubato: what the thread composer shows in its field's place while live dictation runs, above
// RubatoDictationStrip (cancel, gliding waveform, stop, send). The thread composer collapses its
// draft row while dictating, so this draws what the field would: the draft, with the words heard so far placed where
// the final text will land (liveDictationDisplay, as the companion room's field places them), all
// in the theme's muted ink, each new word fading in from its accent and back a moment later on its own clock. The final
// text still goes into the draft through T3's controller at stop, so nothing moves when it lands.
//
// It stands inside the composer's rounded surface, so its text keeps clear of the corners, and a
// long draft scrolls to its end within four lines, as the field would.
import { liveDictationDisplay } from "@t3tools/client-runtime/voice-input";
import { liveDictationPieces, liveDictationStore } from "@t3tools/shared/rubatoLiveDictation";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { ScrollView, Text } from "react-native";

import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { liveWordsSegments, NATIVE_MEASURED_LINES } from "./composerFieldLayout";

type Rgb = readonly [number, number, number];
/** At most this often the colours move (about 30 frames a second). */
const FRAME_MS = 33;
/** Clear of the composer surface's 27 pt corners, where the expanded editor's text starts. */
const PADDING_HORIZONTAL = 18;
const PADDING_TOP = 12;
const PADDING_BOTTOM = 4;

/** A theme colour (#rgb, #rrggbb, #rrggbbaa or rgb[a](…)) as 0…255 channels, or null. */
function rgbOf(color: string): Rgb | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
  if (hex && (hex.length === 3 || hex.length === 6 || hex.length === 8)) {
    const full = hex.length === 3 ? hex.split("").map((digit) => digit + digit).join("") : hex;
    return [0, 1, 2].map((index) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16)) as unknown as Rgb;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim())?.[1]?.split(/[\s,/]+/).filter(Boolean).map(Number);
  return rgb && rgb.length >= 3 && rgb.slice(0, 3).every(Number.isFinite) ? [rgb[0]!, rgb[1]!, rgb[2]!] : null;
}

/** Heard words in the theme's muted ink, each new one fading in from the theme's accent. */
function tint(ink: { readonly grey: Rgb; readonly blue: Rgb }, segment: { readonly visible: number; readonly blue: number } | null): string {
  const { grey, blue } = ink;
  if (segment === null) return `rgb(${grey.join(",")})`;
  const channel = (index: 0 | 1 | 2) => Math.round(grey[index] + (blue[index] - grey[index]) * segment.blue);
  return `rgba(${channel(0)},${channel(1)},${channel(2)},${segment.visible.toFixed(3)})`;
}

export function RubatoLiveWords(props: {
  readonly visible: boolean;
  readonly draft: string;
  readonly selection: { readonly start: number; readonly end: number };
  readonly textStyle: { readonly fontSize: number; readonly lineHeight: number };
}) {
  const snapshot = useSyncExternalStore(liveDictationStore.subscribe, liveDictationStore.snapshot);
  const [now, setNow] = useState(() => Date.now());
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const theme = useUniwindTheme();
  const grey = rgbOf(theme["--color-foreground-muted"]) ?? rgbOf(theme["--color-foreground"]) ?? [128, 128, 128];
  const ink = { grey, blue: rgbOf(theme["--color-primary-text"]) ?? grey };
  const pieces = props.visible ? liveDictationPieces(snapshot) : [];
  const display = liveDictationDisplay(props.draft, props.selection, pieces, now);
  const newest = pieces.reduce((latest, piece) => Math.max(latest, piece.at ?? 0), 0);
  const moving = display.animating || newest > now;
  useEffect(() => {
    if (props.visible) setNow(Date.now());
  }, [props.visible, snapshot]);
  useEffect(() => {
    if (!moving) return;
    const timer = setTimeout(() => setNow(Date.now()), FRAME_MS);
    return () => clearTimeout(timer);
  }, [moving, now]);
  if (!props.visible || display.value.trim().length === 0) return null;
  // A word old enough carries no run: it reads plain grey with the draft.
  const segments = liveWordsSegments(display.value, display.runs);
  const { fontSize, lineHeight } = props.textStyle;
  return (
    <ScrollView
      ref={scroll}
      style={{ maxHeight: NATIVE_MEASURED_LINES * lineHeight + PADDING_TOP + PADDING_BOTTOM }}
      contentContainerStyle={{ paddingHorizontal: PADDING_HORIZONTAL, paddingTop: PADDING_TOP, paddingBottom: PADDING_BOTTOM }}
      showsVerticalScrollIndicator={false}
      onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
    >
      <Text className="font-sans" style={{ fontSize, lineHeight, color: tint(ink, null) }} accessibilityLiveRegion="polite">
        {segments.map((segment, index) => (
          <Text key={index} style={{ color: tint(ink, segment.tint) }}>
            {segment.text}
          </Text>
        ))}
      </Text>
    </ScrollView>
  );
}
