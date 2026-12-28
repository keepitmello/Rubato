import type { EnvironmentId } from "@t3tools/contracts";
import { presentationDocument, presentationUrl, type Presentation, type PresentationCard } from "@t3tools/shared/rubatoRoomDelivery";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useDeliveryCopy } from "./roomDelivery";
import { postRubato } from "./rubatoHttp";

export function PresentationRow({ card, onOpen }: { card: PresentationCard; onOpen: (key: string) => void }) {
  const label = useDeliveryCopy();
  return (
    <Pressable accessibilityRole="button" onPress={() => onOpen(card.key)}
      className="self-start rounded-2xl border-border bg-card px-4 py-3" style={{ maxWidth: "88%", borderWidth: StyleSheet.hairlineWidth }}>
      <View className="flex-row items-center gap-1">
        <Text className="mr-2 shrink font-semibold text-foreground" numberOfLines={2}>{card.title}</Text>
        <Text className="text-sm font-medium text-primary-text">{card.resolved ? `✓ ${label("Answered")}` : label("Open")}</Text>
        <SymbolView name="chevron.right" size={12} tintColorClassName="text-primary-text" />
      </View>
      <Text className="mt-1 text-sm text-foreground-muted" numberOfLines={1}>{card.takeaway}</Text>
    </Pressable>
  );
}

function PresentationCanvas({ html }: { html: string }) {
  const { themeAppearance, themeVariables: theme } = useAppearancePreferences();
  const source = useMemo(() => {
    const document = presentationDocument(html, {
      dark: themeAppearance === "dark", background: theme["--color-sheet-solid"], foreground: theme["--color-foreground"],
      card: theme["--color-card"], muted: theme["--color-foreground-muted"], accent: theme["--color-primary"],
      line: theme["--color-border"], raised: theme["--color-card-alt"], onAccent: theme["--color-primary-foreground"],
    }, true);
    const srcdoc = document.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    return { baseUrl: "about:blank", html: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="frame-src about:; base-uri 'none'; form-action 'none'">
      <iframe sandbox="allow-scripts" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="${srcdoc}"></iframe>` };
  }, [html, themeAppearance, theme]);
  // RN hands URLs *outside* originWhitelist to Linking. Route everything through the deny-by-default
  // callback instead. No onMessage bridge: only the native footer below can submit or navigate.
  // Android's Fabric WebView forwards string dataDetectorTypes raw and crashes on the array spec.
  return <WebView source={source} style={{ flex: 1, backgroundColor: theme["--color-sheet-solid"] }}
    originWhitelist={["*"]} onShouldStartLoadWithRequest={({ url }) => url === "about:blank" || url === "about:srcdoc"}
    incognito javaScriptEnabled javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false}
    domStorageEnabled={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} allowFileAccess={false}
    allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
    allowsLinkPreview={false} dataDetectorTypes={Platform.OS === "ios" ? "none" : undefined} />;
}

export function RoomPresentation(props: {
  environmentId: EnvironmentId; companionId: string; card: PresentationCard;
  onClose: () => void; onChosen: (card: PresentationCard) => void;
}) {
  const { environmentId, companionId, card, onClose, onChosen } = props;
  const label = useDeliveryCopy();
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState<Presentation>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const choosing = useRef(false);
  const open = useRef(false);
  useLayoutEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setPage(undefined);
    void postRubato<{ presentation: Presentation }>(environmentId, "/rubato/companion", "presentation",
      { companionId, key: card.key }, { signal: controller.signal }).then(({ presentation }) => {
        if (!controller.signal.aborted) setPage(presentation);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [environmentId, companionId, card.key, card.updatedAt]);

  async function choose(document: Presentation, actionId: string) {
    if (choosing.current || document.resolved) return;
    choosing.current = true;
    setBusy(true);
    try {
      const { presentation } = await postRubato<{ presentation: PresentationCard }>(environmentId, "/rubato/companion", "choose",
        { companionId, key: document.key, actionId, updatedAt: document.updatedAt });
      onChosen(presentation);
      // The room may already be showing another card (or a new visit to this one).
      if (open.current) onClose();
    } catch {
      Alert.alert(label("Could not send your choice. Reopen the card and try again."));
    } finally {
      setBusy(false);
      choosing.current = false;
    }
  }
  const resolved = card.resolved ?? page?.resolved;
  return (
    <Modal visible presentationStyle="fullScreen" animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-sheet-solid" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
        <View className="flex-row items-center gap-4 border-border px-5 py-1" style={{ borderBottomWidth: StyleSheet.hairlineWidth }}>
          <Text className="flex-1 font-semibold text-foreground" numberOfLines={2}>{page?.title ?? card.title}</Text>
          <Pressable accessibilityRole="button" className="min-h-11 justify-center" onPress={onClose}>
            <Text className="text-primary-text">{label("Close")}</Text>
          </Pressable>
        </View>
        {/* Reserve canvas space first; the scrollable actions can use the rest on short screens. */}
        {page ? <View style={{ flex: 1, minHeight: "35%" }}><PresentationCanvas html={page.html} /></View> : (
          <View className="flex-1 items-center justify-center px-5">
            {failed ? <Text className="text-foreground-muted">{label("Could not load this card.")}</Text> : <ActivityIndicator />}
          </View>
        )}
        {page && (resolved || page.actions.length > 0) ? (
          <View className="border-border" style={{ borderTopWidth: StyleSheet.hairlineWidth, flexShrink: 1, maxHeight: 280 }}>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 12, gap: 8 }}>
              {resolved ? <Text className="text-foreground">✓ {resolved.replyText}</Text> : null}
              {page.actions.map((action) => {
                const target = action.kind === "open" ? presentationUrl(action.target) : null;
                if (!target && (action.kind !== "choose" || resolved)) return null;
                return <Pressable key={action.id} disabled={busy} accessibilityRole={target ? "link" : "button"}
                  className={action.primary ? "min-h-11 justify-center rounded-xl bg-primary px-4 py-2" : "min-h-11 justify-center rounded-xl bg-secondary px-4 py-2"}
                  onPress={() => {
                    if (target) {
                      void Linking.openURL(target).catch(() => Alert.alert(label("Could not open this link.")));
                    } else {
                      Alert.alert(label("Send choice"), action.replyText || action.label, [
                        { text: label("Cancel"), style: "cancel" }, { text: label("Send"), onPress: () => void choose(page, action.id) },
                      ]);
                    }
                  }}>
                  <Text className={action.primary ? "text-center font-semibold text-primary-foreground" : "text-center font-semibold text-secondary-foreground"}>
                    {action.label}{target ? " ↗" : ""}
                  </Text>
                </Pressable>;
              })}
            </ScrollView>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
