import { MenuView } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  moveThreadToCompanion,
  promoteCompanionThread,
  useCompanionWorkThreadInfo,
} from "../rubato-shell/threadListVisibility";
import { useCompanions } from "./companionsStore";

export function CompanionThreadBar(props: {
  readonly contentMaxWidth: number | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const gt = useGT();
  const theme = useUniwindTheme();
  const { companions } = useCompanions(true);
  const info = useCompanionWorkThreadInfo(props.environmentId, props.threadId);
  const [busy, setBusy] = useState(false);

  if (!info.isCompanionWork || !info.sessionId) return null;

  const choices = companions.filter((c) => c.environmentId === props.environmentId);
  const origin = choices.find((c) => c.id === info.companionId) ?? choices[0] ?? null;
  const originName = origin?.title ?? "Segno";
  const sessionId = info.sessionId;

  const handlePromote = async () => {
    if (busy) return;
    setBusy(true);
    await promoteCompanionThread(props.environmentId, sessionId, info.companionId).finally(() => {
      setBusy(false);
    });
  };

  const handleMove = async (targetCompanionId: string) => {
    if (busy) return;
    setBusy(true);
    await moveThreadToCompanion(props.environmentId, sessionId, targetCompanionId).finally(() => {
      setBusy(false);
    });
  };

  return (
    <View
      style={{
        backgroundColor: theme["--color-grouped-card"],
        width: "100%",
        alignSelf: "center",
        maxWidth: props.contentMaxWidth,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme["--color-border"],
      }}
      className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1"
    >
      <View className="min-w-[150px] flex-1 flex-row items-center gap-2 py-1.5">
        <View
          className={info.promoted ? "size-2 rounded-full bg-adaptive-emerald-600-400" : "size-2 rounded-full bg-primary"}
        />
        <Text numberOfLines={2} className="min-w-0 flex-1 text-xs font-medium text-foreground-muted">
          {info.promoted
            ? `${gt`In ordinary threads`} · ${originName}`
            : `${originName} ${gt`opened this thread`}`}
        </Text>
      </View>

      {info.promoted ? (
        <MenuView
          actions={choices.map((companion) => ({
            id: companion.id,
            title: companion.title ?? companion.id,
            state: companion.id === info.companionId ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event) void handleMove(nativeEvent.event);
          }}
        >
          <View className="min-h-11 max-w-full justify-center">
            <View
              style={{ borderColor: theme["--color-border"], borderWidth: StyleSheet.hairlineWidth }}
              className="rounded-full px-2.5 py-1.5"
            >
              <Text className="shrink text-center text-xs font-semibold text-foreground">{gt`Move to companion`}</Text>
            </View>
          </View>
        </MenuView>
      ) : (
        <Pressable
          disabled={busy}
          onPress={() => void handlePromote()}
          className="min-h-11 max-w-full justify-center active:opacity-80"
          accessibilityRole="button"
        >
          <View
            style={{ backgroundColor: theme["--color-primary"] }}
            className="rounded-full px-3 py-1.5"
          >
            <Text className="shrink text-center text-xs font-semibold text-primary-foreground">
              {gt`Promote to ordinary threads`}
            </Text>
          </View>
        </Pressable>
      )}
    </View>
  );
}
