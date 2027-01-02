// Words in a room's bubble with the markdown they carry (lists, bold, links) and the media their
// file lines name, drawn the way the app draws a message in a thread, at the bubble's size and in
// the bubble's colors (roomColors.ts).
import IconCheck from "@tabler/icons-react-native/IconCheck";
import IconCopy from "@tabler/icons-react-native/IconCopy";
import { useLocale } from "gt-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { Alert, Platform, Pressable, TextInput, View, type TextStyle, type ViewStyle } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useDeadlinePassed } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { isHeldPress } from "../../lib/heldPress";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { MarkdownImageAvailableWidthContext } from "../threads/ThreadMarkdownImage";
import { copyFor } from "./copy";
import { SENT_FOREGROUND } from "./roomColors";
import type { RoomMedia } from "./roomMedia";

export function BubbleMarkdown(props: {
  readonly contentWidth: number;
  readonly markdown: string;
  readonly body: { readonly fontSize: number; readonly lineHeight: number };
  readonly ink?: string;
  readonly mine?: boolean;
  readonly media?: RoomMedia;
}) {
  const theme = useUniwindTheme();
  const { fontFamilies, monoFontFamily } = useAppearancePreferences();
  const regular = fontFamilies.regular;
  const bold = fontFamilies.bold;
  const mine = props.mine === true;
  const textStyle = useMemo(() => {
    const defaultInk = mine ? SENT_FOREGROUND : theme["--color-foreground"];
    const color = props.ink ?? defaultInk;
    const custom = color !== defaultInk;
    const mutedOnAccent = "rgba(255, 255, 255, 0.78)";
    return {
      color,
      strongColor: color,
      alertSurface: mine ? "sent" as const : "room" as const,
      mutedColor: custom ? color : mine ? mutedOnAccent : theme["--color-foreground-muted"],
      linkColor: custom || mine ? color : theme["--color-md-link"],
      inlineCodeColor: custom ? color : mine ? mutedOnAccent : theme["--color-foreground-secondary"],
      codeColor: mine ? theme["--color-md-user-code-text"] : theme["--color-md-code-text"],
      codeBackgroundColor: mine ? theme["--color-md-user-code-bg"] : theme["--color-md-code-bg"],
      codeBlockBackgroundColor: mine ? theme["--color-md-user-fence-bg"] : theme["--color-md-code-bg"],
      fileTextColor: custom || mine ? color : theme["--color-md-code-text"],
      skillTextColor: color,
      quoteMarkerColor: mine ? color : theme["--color-md-blockquote-border"],
      dividerColor: mine ? color : theme["--color-md-hr"],
      fontSize: props.body.fontSize,
      lineHeight: props.body.lineHeight,
      headingFontSizes: [props.body.fontSize + 3, props.body.fontSize + 2, props.body.fontSize + 1],
      fontFamily: regular,
      headingFontFamily: bold,
      boldFontFamily: bold,
      monoFontFamily,
    };
  }, [theme, regular, bold, monoFontFamily, mine, props.ink, props.body.fontSize, props.body.lineHeight]);
  const media = props.media;
  return (
    <MarkdownImageAvailableWidthContext value={props.contentWidth}>
      <SelectableMarkdownText
        markdown={props.markdown}
        textStyle={textStyle}
        preserveSoftBreaks
        {...(media
          ? {
              onLinkPress: media.onLinkPress,
              onImagePress: media.onImagePress,
              resolveImageSource: media.resolveImageSource,
              renderImage: media.renderImage,
            }
          : {})}
      />
    </MarkdownImageAvailableWidthContext>
  );
}

/** A tap reveals copy. A hold belongs to the edit menu or the text's native selection. */
export function BubbleTap({ id, active, select, style, children }: {
  id: string;
  active: boolean;
  select: ((id: string | null) => void) | null;
  style?: ViewStyle;
  children: ReactNode;
}) {
  if (!select) return <View style={style}>{children}</View>;
  return (
    <Pressable style={style} accessibilityState={{ expanded: active }}
      onTouchStart={event => event.stopPropagation()}
      onPress={event => { if (!isHeldPress(event)) select(active ? null : id); }}>
      {children}
    </Pressable>
  );
}

/** Android supports range selection on Text. iOS only offers whole-paragraph copy on Text,
 * so let a read-only UITextView take over the same measured text bounds after a tap. */
export function BubblePlainText({ text, active, style, children }: {
  text: string;
  active: boolean;
  style: TextStyle;
  children: ReactNode;
}) {
  if (active && Platform.OS === "ios") {
    return (
      <View>
        <Text accessible={false} style={[style, { opacity: 0 }]}>{children}</Text>
        <TextInput multiline editable={false} scrollEnabled={false} value={text} className="font-sans"
          style={{ ...style, position: "absolute", top: 0, left: 0, width: "100%", height: "100%", padding: 0 }} />
      </View>
    );
  }
  return <Text selectable={active} style={style}>{children}</Text>;
}

/** The room mounts this only below the one bubble the person tapped. */
export function BubbleCopy({ text, mine }: {
  text: string;
  mine: boolean;
}) {
  const copy = copyFor(useLocale());
  const theme = useUniwindTheme();
  const [until, setUntil] = useState<number | null>(null);
  const expired = useDeadlinePassed(until);
  const copied = until !== null && !expired;
  const ink = theme["--color-icon-muted"];
  if (!text) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? copy.copied : copy.copyBubble}
      className="active:opacity-50" onTouchStart={event => event.stopPropagation()}
      style={{ alignSelf: mine ? "flex-end" : "flex-start", marginTop: -6,
        width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
      onPress={async () => {
        if (await tryCopyTextWithHaptic(text)) setUntil(Date.now() + 1200);
        else Alert.alert(copy.copyFailed);
      }}>
      {copied ? <IconCheck size={17} color={theme["--color-primary-text"]} /> : <IconCopy size={16} color={ink} />}
    </Pressable>
  );
}
