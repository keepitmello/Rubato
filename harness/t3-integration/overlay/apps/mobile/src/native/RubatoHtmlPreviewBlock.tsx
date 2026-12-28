import { useLocale } from "gt-react-native";
import { useRowVisible } from "./RubatoRoomVisibility";
import { useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import {
  buildMobileHtmlPreviewDocument,
  mobileHtmlPreviewHeight,
  type RubatoHtmlPreviewSegment,
} from "../lib/rubatoMarkdownSegments";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const DEFAULT_INLINE_HEIGHT = 320;

function allowIsolatedPreviewUrl(url: string): boolean {
  return url === "about:blank" || url.startsWith("about:blank#") || url.startsWith("data:");
}

/**
 * Renders a ```html preview [title="..."]``` (or ```html-preview```) fence inline inside a
 * sandboxed WebView on mobile, with full-screen modal expansion (reply-visuals-edits.mjs).
 */
export function RubatoHtmlPreviewBlock(props: {
  readonly segment: RubatoHtmlPreviewSegment;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const { segment, textStyle } = props;
  // One language per screen: the app's locale picks Korean or English for these labels.
  const ko = useLocale().startsWith("ko");
  const insets = useSafeAreaInsets();
  const { themeAppearance, themeVariables: theme } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  // The preview page, its frame and its buttons wear the active theme: an opaque card to read on.
  const surfaceBg = theme["--color-card"];
  const pageForeground = theme["--color-foreground"];
  const visible = useRowVisible();
  const measured = useRef(DEFAULT_INLINE_HEIGHT);
  const [expanded, setExpanded] = useState(false);
  const { height: viewportHeight } = useWindowDimensions();
  const [scrollHeight, setScrollHeight] = useState(DEFAULT_INLINE_HEIGHT);
  const height = mobileHtmlPreviewHeight(scrollHeight, viewportHeight);

  const label = segment.title?.trim() || (ko ? "HTML 미리보기" : "HTML preview");
  const srcDoc = useMemo(
    () =>
      segment.isComplete
        ? buildMobileHtmlPreviewDocument(segment.code, { dark, background: surfaceBg, foreground: pageForeground })
        : "",
    [segment.isComplete, segment.code, dark, surfaceBg, pageForeground],
  );

  const handleMessage = (event: WebViewMessageEvent) => {
    let parsed: { type?: unknown; height?: unknown } | null = null;
    try {
      parsed = JSON.parse(event.nativeEvent.data) as { type?: unknown; height?: unknown };
    } catch {
      // Ignore non-JSON or unrelated messages from the preview document.
      return;
    }
    if (
      parsed?.type === "rubato-html-height" &&
      typeof parsed.height === "number" &&
      Number.isFinite(parsed.height) &&
      parsed.height > 0
    ) {
      const next = Math.ceil(parsed.height);
      if (next === measured.current) return;
      measured.current = next;
      setScrollHeight(next);
    }
  };

  const headerBg = textStyle.codeBlockBackgroundColor;
  const borderColor = textStyle.dividerColor;
  const buttonBg = theme["--color-secondary"];

  return (
    <>
      <View style={styles.figure}>
        <View style={[styles.card, { borderColor, backgroundColor: surfaceBg }]}>
          {!segment.isComplete ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="small" color={textStyle.mutedColor} />
              <Text
                style={[
                  styles.loadingText,
                  { color: textStyle.mutedColor, fontFamily: textStyle.fontFamily },
                ]}
              >
                {ko ? "HTML 미리보기 불러오는 중…" : "Loading HTML preview…"}
              </Text>
            </View>
          ) : (
            <View style={{ height, backgroundColor: surfaceBg }}>
              {visible && !expanded ? <WebView
                source={{ html: srcDoc, baseUrl: "about:blank" }}
                originWhitelist={["about:*", "data:*"]}
                javaScriptEnabled
                domStorageEnabled={false}
                thirdPartyCookiesEnabled={false}
                sharedCookiesEnabled={false}
                allowFileAccess={false}
                allowUniversalAccessFromFileURLs={false}
                setSupportMultipleWindows={false}
                nestedScrollEnabled
                onShouldStartLoadWithRequest={(req) => allowIsolatedPreviewUrl(req.url)}
                onMessage={handleMessage}
                style={[styles.webview, { backgroundColor: surfaceBg }]}
              /> : null}
              <Pressable
                onPress={() => setExpanded(true)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={ko ? "전체 화면으로 열기" : "Full screen"}
                style={[styles.expandBadge, { borderColor, backgroundColor: surfaceBg }]}
              >
                <Text style={[styles.expandGlyph, { color: textStyle.mutedColor }]}>⤢</Text>
              </Pressable>
            </View>
          )}
        </View>
        {segment.title?.trim() ? (
          <Text
            style={[
              styles.caption,
              { color: textStyle.mutedColor, fontFamily: textStyle.fontFamily, fontSize: textStyle.fontSize * 0.8 },
            ]}
          >
            {segment.title.trim()}
          </Text>
        ) : null}
      </View>

      <Modal
        visible={expanded}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setExpanded(false)}
      >
        <View style={[styles.modalRoot, { backgroundColor: surfaceBg },
          Platform.OS === "android" && { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
          <View style={[styles.modalHeader, { borderBottomColor: borderColor, backgroundColor: headerBg }]}>
            <Text
              numberOfLines={1}
              style={[
                styles.modalTitle,
                { color: textStyle.strongColor, fontFamily: textStyle.boldFontFamily },
              ]}
            >
              {label}
            </Text>
            <Pressable
              onPress={() => setExpanded(false)}
              hitSlop={10}
              style={[styles.actionBtn, { backgroundColor: buttonBg, paddingHorizontal: 12, paddingVertical: 6 }]}
            >
              <Text
                style={[
                  styles.actionText,
                  { color: textStyle.color, fontFamily: textStyle.boldFontFamily, fontSize: 13 },
                ]}
              >
                {ko ? "닫기" : "Close"}
              </Text>
            </Pressable>
          </View>
          {expanded ? <WebView
            source={{ html: srcDoc, baseUrl: "about:blank" }}
            originWhitelist={["about:*", "data:*"]}
            javaScriptEnabled
            domStorageEnabled={false}
            thirdPartyCookiesEnabled={false}
            sharedCookiesEnabled={false}
            allowFileAccess={false}
            allowUniversalAccessFromFileURLs={false}
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(req) => allowIsolatedPreviewUrl(req.url)}
            style={[styles.webview, { backgroundColor: surfaceBg }]}
          /> : null}
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  figure: {
    width: "100%",
    alignSelf: "stretch",
    marginVertical: 6,
  },
  card: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  expandBadge: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    opacity: 0.82,
  },
  expandGlyph: { fontSize: 13, lineHeight: 15 },
  caption: { marginTop: 6 },
  actionBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  actionText: { fontSize: 11.5 },
  loadingBox: {
    height: 140,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  loadingText: { fontSize: 12.5 },
  webview: { flex: 1 },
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
});
