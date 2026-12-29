import { workTarget, type WorkLookup } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import type { RoomLaunch } from "./roomModel";
import { postRubato } from "./rubatoHttp";

export function useOpenRoomLead(environmentId: EnvironmentId) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const [opening, setOpening] = useState(false);
  const busy = useRef(false);
  async function open(sessionId: string | null, onReady?: () => void) {
    if (busy.current || !sessionId) return;
    busy.current = true;
    setOpening(true);
    try {
      const answer = await postRubato<WorkLookup<EnvironmentId>>(
        environmentId, "/rubato/companion", "thread", { sessionId },
      );
      const params = workTarget(environmentId, answer);
      if (params) {
        onReady?.();
        selectDetail({ name: "Thread", params });
      } else Alert.alert(gt`Thread isn’t ready yet`, gt`Try opening it again in a moment.`);
    } catch {
      Alert.alert(gt`Couldn’t open the thread`, gt`Check the connection to your Mac and try again.`);
    }
    busy.current = false;
    setOpening(false);
  }
  return { opening, open };
}

export function RoomLaunchCard({ environmentId, launch }: { environmentId: EnvironmentId; launch: RoomLaunch }) {
  const gt = useGT();
  const { opening, open } = useOpenRoomLead(environmentId);
  const canOpen = launch.sessionId !== null && !launch.error;
  const status = launch.error ? gt`Couldn’t start` : opening ? gt`Opening…` :
    canOpen ? gt`Open thread` : launch.done == null ? gt`Starting…` : gt`Thread unavailable`;
  return (
    <Pressable
      className="flex-row items-center gap-3 self-start rounded-2xl border-[0.5px] border-border bg-card px-3.5 py-2.5"
      style={{ maxWidth: "85%" }}
      disabled={!canOpen || opening}
      accessibilityRole={canOpen ? "button" : undefined}
      onPress={() => void open(launch.sessionId)}
    >
      <SymbolView name="arrow.branch" tintColorClassName="text-foreground-muted" size={16} />
      <View className="shrink">
        <Text className="font-semibold text-foreground" numberOfLines={2}>{launch.title || gt`Lead thread`}</Text>
        <Text className="text-sm text-foreground-muted">{status}</Text>
      </View>
      {canOpen ? <SymbolView name="chevron.right" tintColorClassName="text-foreground-muted" size={12} /> : null}
    </Pressable>
  );
}
