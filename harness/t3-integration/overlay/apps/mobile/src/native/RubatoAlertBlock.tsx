import IconAlertOctagon from "@tabler/icons-react-native/IconAlertOctagon";
import IconAlertTriangle from "@tabler/icons-react-native/IconAlertTriangle";
import IconBulb from "@tabler/icons-react-native/IconBulb";
import IconInfoCircle from "@tabler/icons-react-native/IconInfoCircle";
import IconMessageExclamation from "@tabler/icons-react-native/IconMessageExclamation";
import IconStar from "@tabler/icons-react-native/IconStar";
import { useLocale } from "gt-react-native";
import { rubatoAlertPalette } from "@t3tools/shared/themePalettes";
import { useId, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import type { AlertKind, RubatoAlertSegment } from "../lib/rubatoMarkdownSegments";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

// ChatMarkdown's labels from the web catalog. Mobile's catalog lacks these messages.
const labels: Record<string, Record<AlertKind, string>> = {
  de: { insight: "Erkenntnis", note: "Hinweis", tip: "Tipp", important: "Wichtig", warning: "Warnung", caution: "Vorsicht" },
  en: { insight: "Insight", note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" },
  es: { insight: "Observación", note: "Nota", tip: "Consejo", important: "Importante", warning: "Advertencia", caution: "Precaución" },
  fr: { insight: "Analyse", note: "Remarque", tip: "Astuce", important: "Important", warning: "Avertissement", caution: "Attention" },
  ja: { insight: "インサイト", note: "メモ", tip: "ヒント", important: "重要", warning: "警告", caution: "注意" },
  ko: { insight: "인사이트", note: "참고", tip: "팁", important: "중요", warning: "경고", caution: "주의" },
  pl: { insight: "Spostrzeżenie", note: "Uwaga", tip: "Porada", important: "Ważne", warning: "Ostrzeżenie", caution: "Ostrożność" },
  pt: { insight: "Insight", note: "Nota", tip: "Dica", important: "Importante", warning: "Aviso", caution: "Cuidado" },
  ru: { insight: "Инсайт", note: "Примечание", tip: "Совет", important: "Важно", warning: "Предупреждение", caution: "Осторожно" },
  sv: { insight: "Insikt", note: "Obs", tip: "Tips", important: "Viktigt", warning: "Varning", caution: "Försiktighet" },
  zh: { insight: "见解", note: "注意", tip: "提示", important: "重要", warning: "警告", caution: "当心" },
};

const icons = {
  note: IconInfoCircle, tip: IconBulb, important: IconMessageExclamation,
  warning: IconAlertTriangle, caution: IconAlertOctagon, insight: IconStar,
};

function Hairline({ color, before }: { readonly color: string; readonly before?: boolean }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Svg width="100%" height={StyleSheet.hairlineWidth}>
        <Defs>
          <LinearGradient id={id} x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0%" stopColor={color} stopOpacity={before ? 0.04 : 0.6} />
            <Stop offset="100%" stopColor={color} stopOpacity={before ? 0.6 : 0.04} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

export function RubatoAlertBlock({ segment, textStyle, before, after, children }: {
  readonly segment: RubatoAlertSegment;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly before: boolean;
  readonly after: boolean;
  readonly children: ReactNode;
}) {
  const { themeId, themeAppearance } = useAppearancePreferences();
  const locale = useLocale().split("-")[0]!;
  const Icon = icons[segment.alert];
  const [ink, mark, userInk, userMark] = rubatoAlertPalette(themeId, themeAppearance)[segment.alert];
  const surface = textStyle.alertSurface;
  const room = surface === "sent" || surface === "room";
  const label = surface === "sent" ? textStyle.color : surface === "user" ? userInk : ink;
  const symbol = surface === "sent" ? textStyle.color : surface === "user" ? userMark : mark;
  const em = textStyle.fontSize * (room ? 1 : 1.055);
  // The parent already separates native segments by 6pt. Adjacent alerts share a pause.
  const pause = Math.max(0, (room ? 0.85 : 1.25) * textStyle.fontSize - 6);
  return (
    <View style={{ minWidth: 0, gap: em * (room ? 0.35 : 0.48),
      marginTop: before ? pause : 0, marginBottom: after && !room ? pause : 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: em * 0.83 }}>
        <Hairline color={symbol} before />
        <View style={{ flexDirection: "row", flexShrink: 1, minWidth: 0, alignItems: "center", gap: em * 0.35 }}>
          <Icon color={symbol} size={em * 1.2} strokeWidth={2.2} />
          <Text style={{ color: label, flexShrink: 1, textAlign: "center", fontFamily: textStyle.boldFontFamily,
            fontWeight: "700", fontSize: em, letterSpacing: -0.016 * em, lineHeight: em * 1.4 }}>
            {(labels[locale] ?? labels.en!)[segment.alert]}
          </Text>
        </View>
        <Hairline color={symbol} />
      </View>
      {children}
    </View>
  );
}
