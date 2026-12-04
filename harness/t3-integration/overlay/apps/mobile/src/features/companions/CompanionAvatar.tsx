import { Image } from "expo-image";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { hasCompanionMascot, useCompanionMascot } from "./companionAvatarDisplay";
import { mascotSvg } from "./mascotSvg";

/** A companion's face in a circle: the selected mascot, its picture, or its initial. */
export function CompanionAvatar(props: {
  readonly companionId?: string | undefined;
  readonly art: string | null;
  readonly title: string;
  readonly size: number;
  readonly ring?: boolean;
}) {
  const { size } = props;
  const side = props.ring ? size - 6 : size;
  const showMascot = useCompanionMascot(props.companionId);
  const theme = useUniwindTheme();
  return (
    <View
      className={props.ring ? "items-center justify-center rounded-full bg-screen" : "items-center justify-center rounded-full"}
      style={{
        width: size,
        height: size,
        ...(props.ring
          ? { shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, padding: 3 }
          : {}),
      }}
    >
      {showMascot && hasCompanionMascot(props.companionId) ? (
        <View className="items-center justify-center rounded-full bg-grouped-card" style={{ width: side, height: side }}>
          <SvgXml xml={mascotSvg[props.companionId]} width={side * 0.8} height={side * 0.8}
            color={theme["--color-foreground"]} accessible={false} />
        </View>
      ) : props.art ? (
        <Image
          source={{ uri: props.art }}
          contentFit="cover"
          style={{ width: side, height: side, borderRadius: size }}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View
          className="items-center justify-center rounded-full bg-grouped-card"
          style={{ width: side, height: side }}
        >
          <Text className="font-t3-bold text-foreground" style={{ fontSize: size * 0.4 }}>
            {[...props.title][0]?.toUpperCase() ?? "·"}
          </Text>
        </View>
      )}
    </View>
  );
}
