import { rawToolDetailLabel, toolDetailRows } from "@t3tools/shared/rubatoToolDetail";
import { useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { AppText as Text } from "../components/ui/AppText";
import { phoneLocale } from "../features/companions/copy";
import { useUniwindTheme } from "./useUniwindTheme";

const mono = { fontSize: 12, lineHeight: 17, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" };

export function ToolDetail({ text, children, label, outputOf }: {
  text: string;
  children: ReactNode;
  label?: string;
  outputOf?: string;
}) {
  const korean = phoneLocale().startsWith("ko");
  const rows = useMemo(() => toolDetailRows(text, korean, outputOf), [text, korean, outputOf]);
  const [raw, setRaw] = useState(false);
  const theme = useUniwindTheme();
  if (!rows) return children;
  return (
    <View accessibilityLabel={label} style={{ gap: 5, marginVertical: 3, padding: 10, borderRadius: 12, backgroundColor: theme["--color-md-code-bg"] }}>
      {rows.map(({ label, value }, index) => (
        <Text key={`${index}:${label}`} selectable style={mono} className="text-foreground">
          {label ? <Text className="text-foreground-muted">{label}{value.includes("\n") ? "\n" : "  "}</Text> : null}
          {value}
        </Text>
      ))}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: raw }} hitSlop={5}
        style={{ alignSelf: "flex-start", paddingVertical: 3 }} onPress={() => setRaw(!raw)}>
        <Text className="text-foreground-muted" style={{ fontSize: 13 }}>{rawToolDetailLabel(korean, raw)}</Text>
      </Pressable>
      {raw ? <Text selectable style={mono} className="text-foreground-muted">{text}</Text> : null}
    </View>
  );
}
