// Rubato: an agent's or launched thread's mark in the phone's activity lists, the same as the
// desktop's (apps/web rubatoAgentModelMark.tsx): its model maker's bare logo with the state as a
// dot on the logo's lower-right corner. The dot is cut out of the row's own surface color.
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";

export function AgentModelMark(props: {
  readonly model: string | null | undefined;
  readonly dotColor: string;
  readonly surfaceColor: string;
  readonly size?: number;
}) {
  const size = props.size ?? 18;
  return (
    <View accessible={false} style={{ width: size, height: size }}>
      {/* A Rubato model resolves to its maker's logo from the slug (rubatoModelGlyph.ts). */}
      <ProviderIcon provider="rubato-pi" model={props.model} size={size} />
      <View
        style={{
          position: "absolute",
          right: -3,
          bottom: -3,
          width: 10,
          height: 10,
          borderRadius: 5,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: props.surfaceColor,
        }}
      >
        <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: props.dotColor }} />
      </View>
    </View>
  );
}
