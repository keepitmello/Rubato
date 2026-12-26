import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { View } from "react-native";

import { ProviderIcon } from "./ProviderIcon";
import { AppText as Text } from "./ui/AppText";

export function RubatoProviderInstanceIcon(props: {
  readonly iconUrl?: string | null;
  readonly model?: string | null;
  readonly provider: string | null | undefined;
  readonly size?: number;
  readonly displayName: string;
  readonly accentColor?: string;
  readonly showBadge?: boolean;
  readonly badgeText?: string;
  readonly surfaceColor?: string;
  readonly badgePlacement?: "right" | "bottom";
  readonly surfaceClassName?: string;
}) {
  const size = props.size ?? 16;
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const badgePlacement = props.badgePlacement ?? "right";
  return (
    <View
      style={{
        flexDirection: badgePlacement === "bottom" ? "column" : "row",
        alignItems: "center",
        gap: badgePlacement === "bottom" ? 2 : 4,
      }}
    >
      <ProviderIcon
        iconUrl={props.iconUrl}
        model={props.model}
        provider={props.provider}
        size={size}
      />
      {props.showBadge ? (
        <Text
          numberOfLines={1}
          className={accentColor ? undefined : "text-foreground-muted"}
          style={{
            fontSize: 10,
            fontWeight: "500",
            lineHeight: 12,
            maxWidth: 64,
            ...(accentColor ? { color: accentColor } : {}),
          }}
        >
          {props.displayName}
        </Text>
      ) : null}
    </View>
  );
}
