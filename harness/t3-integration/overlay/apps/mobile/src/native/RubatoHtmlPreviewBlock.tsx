import { useLocale } from "gt-react-native";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import {
  buildMobileHtmlPreviewDocument,
  type RubatoHtmlPreviewSegment,
} from "../lib/rubatoMarkdownSegments";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

const MIN_INLINE_HEIGHT = 180;
const MAX_INLINE_HEIGHT = 560;
const DEFAULT_INLINE_HEIGHT = 320;

function allowIsolatedPreviewUrl(url: string): boolean {
  return url === "about:blank" || url.startsWith("about:blank#") || url.startsWith("data:");
}

/**
 * Renders a ```html preview [title="..."]``` (or ```html-preview```) fence inline inside a
 * sandboxed WebView on mobile, with code toggle and full-screen modal expansion (reply-visuals-edits.mjs).
 */
export function RubatoHtmlPreviewBlock(props: {
  readonly segment: RubatoHtmlPreviewSegment;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const { segment, textStyle } = props;
  // One language per screen: the app's locale picks Korean or English for these labels.
  const ko = useLocale().startsWith("ko");
  const { themeAppearance, themeVariables: theme } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  // The preview page, its frame and its buttons wear the active theme: an opaque card to read on.
  const surfaceBg = theme["--color-card"];
  const pageForeground = theme["--color-foreground"];
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(DEFAULT_INLINE_HEIGHT);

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
      setHeight(Math.max(MIN_INLINE_HEIGHT, Math.min(MAX_INLINE_HEIGHT, Math.ceil(parsed.height) + 8)));
    }
  };

  const headerBg = textStyle.codeBlockBackgroundColor;
  const borderColor = textStyle.dividerColor;
  const buttonBg = theme["--color-secondary"];
  const primaryButtonBg = theme["--color-inline-skill-background"];

  return (
    <>
      <View style={[styles.card, { borderColor, backgroundColor: surfaceBg }]}>
        <View style={[styles.header, { borderBottomColor: borderColor, backgroundColor: headerBg }]}>
          <Text
            numberOfLines={1}
            style={[
              styles.title,
              { color: textStyle.strongColor, fontFamily: textStyle.boldFontFamily },
            ]}
          >
            {label}
          </Text>
          {segment.isComplete ? (
            <View style={styles.actions}>
              <Pressable
                onPress={() => setShowCode((v) => !v)}
                hitSlop={6}
                style={[styles.actionBtn, { backgroundColor: buttonBg }]}
              >
                <Text
                  style={[
                    styles.actionText,
                    { color: textStyle.color, fontFamily: textStyle.boldFontFamily },
                  ]}
                >
                  {showCode ? (ko ? "미리보기" : "Preview") : ko ? "코드" : "Code"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setExpanded(true)}
                hitSlop={6}
                style={[styles.actionBtn, { backgroundColor: primaryButtonBg }]}
              >
                <Text
                  style={[
                    styles.actionText,
                    { color: textStyle.linkColor, fontFamily: textStyle.boldFontFamily },
                  ]}
                >
                  {ko ? "크게 보기" : "Full screen"}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {!segment.isComplete ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color={textStyle.mutedColor} />
            <Text
              style={[
                styles.loadingText,
                { color: textStyle.mutedColor, fontFamily: textStyle.fontFamily },
              ]}
            >
              {ko ? "HTML 시안 불러오는 중…" : "Loading HTML preview…"}
            </Text>
          </View>
        ) : showCode ? (
          <View style={[styles.codeWrap, { backgroundColor: headerBg }]}>
            <View style={[styles.codeBar, { borderBottomColor: borderColor }]}>
              <Pressable
                onPress={() => copyTextWithHaptic(segment.code)}
                hitSlop={6}
                style={[styles.actionBtn, { backgroundColor: buttonBg }]}
              >
                <Text
                  style={[
                    styles.actionText,
                    { color: textStyle.color, fontFamily: textStyle.boldFontFamily },
                  ]}
                >
                  {ko ? "복사" : "Copy"}
                </Text>
              </Pressable>
            </View>
            <ScrollView style={styles.codeScroll} nestedScrollEnabled>
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <Text
                  selectable
                  style={[
                    styles.codeText,
                    {
                      color: textStyle.codeColor,
                      fontFamily: MONO_FONT,
                      fontSize: Math.max(11, textStyle.fontSize * 0.82),
                    },
                  ]}
                >
                  {segment.code}
                </Text>
              </ScrollView>
            </ScrollView>
          </View>
        ) : (
          <View style={{ height, backgroundColor: surfaceBg }}>
            <WebView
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
            />
          </View>
        )}
      </View>

      <Modal
        visible={expanded}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setExpanded(false)}
      >
        <View style={[styles.modalRoot, { backgroundColor: surfaceBg }]}>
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
          <WebView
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
          />
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    width: "100%",
    alignSelf: "stretch",
    marginVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontSize: 12.5 },
  actions: { flexDirection: "row", alignItems: "center", gap: 6 },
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
  codeWrap: { maxHeight: 360 },
  codeBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeScroll: { maxHeight: 320 },
  codeText: { padding: 12, lineHeight: 18 },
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
