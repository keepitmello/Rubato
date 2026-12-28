import { boundedTextCache } from "../lib/rubatoBoundedCache";
import { useLocale } from "gt-react-native";
import { useContext, useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Platform,
  View,
} from "react-native";
import { parse, SvgAst } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { diagramSize } from "../lib/rubatoResponsive";

import { MarkdownImageAvailableWidthContext } from "../features/threads/ThreadMarkdownImage";
import { resolveSvgImageSize } from "../features/threads/markdownImageSize";
import { resolveMobileSvgDisplaySize, safeSvgTree } from "../lib/rubatoSvgFigure";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

type ParsedSvg = { readonly ast: ReturnType<typeof parse>; readonly width: number; readonly height: number };

const parseFigure = boundedTextCache(12, 96_000, computeParseFigure);
function computeParseFigure(code: string): ParsedSvg | null {
  try {
    const ast = parse(code.trim(), safeSvgTree);
    if (!ast || ast.tag !== "svg") return null;
    const size = resolveSvgImageSize(ast.props);
    return size ? { ast, width: size.width, height: size.height } : null;
  } catch {
    return null;
  }
}

/**
 * A complete ```svg fence as the picture it draws (reply-visuals-edits.mjs): in the text colour, so
 * `currentColor` follows light and dark, as wide as it was drawn and never wider than the message,
 * with the fence's title under it. Not an SVG picture, it returns undefined and the fence stays code.
 */
export function rubatoSvgBlock(
  code: string,
  title: string | undefined,
  textStyle: NativeMarkdownTextStyle,
) {
  const figure = parseFigure(code);
  return figure ? <RubatoSvgFigure figure={figure} title={title} textStyle={textStyle} /> : undefined;
}

function RubatoSvgFigure(props: {
  readonly figure: ParsedSvg;
  readonly title: string | undefined;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const { figure, title, textStyle } = props;
  const ko = useLocale().startsWith("ko");
  const theme = useUniwindTheme();
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const contextWidth = useContext(MarkdownImageAvailableWidthContext);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const availableWidth =
    measuredWidth > 0 && contextWidth > 0 ? Math.min(contextWidth, measuredWidth) : contextWidth || measuredWidth;
  const viewBox =
    typeof figure.ast?.props.viewBox === "string"
      ? figure.ast.props.viewBox
      : `0 0 ${figure.width} ${figure.height}`;
  const size = useMemo(
    () =>
      availableWidth > 0
        ? resolveMobileSvgDisplaySize({
            sourceWidth: figure.width,
            sourceHeight: figure.height,
            availableWidth,
          })
        : null,
    [availableWidth, figure.width, figure.height],
  );
  const expandedSize = diagramSize(viewport.width, viewport.height, figure.height / figure.width);

  return (
    <>
      <View
        style={styles.figure}
        onLayout={(event) => setMeasuredWidth(Math.floor(event.nativeEvent.layout.width))}
      >
        <Pressable
          onPress={() => setExpanded(true)}
          accessible
          accessibilityRole="imagebutton"
          accessibilityLabel={title ?? (ko ? "도식" : "Diagram")}
          accessibilityHint={ko ? "도식을 전체 화면으로 엽니다" : "Opens the diagram full screen"}
          style={styles.pressable}
        >
          {size ? (
            <SvgAst
              ast={figure.ast}
              override={{
                width: size.width,
                height: size.height,
                color: textStyle.color,
                viewBox,
              }}
            />
          ) : null}
        </Pressable>
        {title ? (
          <Text
            style={[
              styles.caption,
              { color: textStyle.mutedColor, fontFamily: textStyle.fontFamily, fontSize: textStyle.fontSize * 0.8 },
            ]}
          >
            {title}
          </Text>
        ) : null}
      </View>

      <Modal
        visible={expanded}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setExpanded(false)}
      >
        <View style={[styles.modalRoot, { backgroundColor: theme["--color-sheet-solid"] },
          Platform.OS === "android" && { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
          <View
            style={[
              styles.modalHeader,
              {
                borderBottomColor: textStyle.dividerColor,
                backgroundColor: textStyle.codeBlockBackgroundColor,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.modalTitle,
                { color: textStyle.strongColor, fontFamily: textStyle.boldFontFamily },
              ]}
            >
              {title ?? (ko ? "도식" : "Diagram")}
            </Text>
            <Pressable
              onPress={() => setExpanded(false)}
              hitSlop={10}
              style={[styles.closeButton, { borderColor: textStyle.dividerColor }]}
            >
              <Text
                style={[
                  styles.closeButtonText,
                  { color: textStyle.color, fontFamily: textStyle.boldFontFamily },
                ]}
              >
                {ko ? "닫기" : "Close"}
              </Text>
            </Pressable>
          </View>
          <ScrollView
            onLayout={({ nativeEvent: { layout } }) => setViewport({ width: layout.width, height: layout.height })}
            style={styles.modalScroll}
            contentContainerStyle={styles.modalContent}
            maximumZoomScale={4}
            minimumZoomScale={1}
            centerContent
          >
            {expandedSize.width > 0 ? <SvgAst
              ast={figure.ast}
              override={{
                width: expandedSize.width,
                height: expandedSize.height,
                color: textStyle.color,
                viewBox,
              }}
            /> : null}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  figure: { width: "100%", alignSelf: "stretch", marginVertical: 8 },
  pressable: { width: "100%", alignItems: "center" },
  caption: { marginTop: 6 },
  modalRoot: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: { flex: 1, fontSize: 15 },
  closeButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  closeButtonText: { fontSize: 13 },
  modalScroll: { flex: 1 },
  modalContent: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
  },
});
