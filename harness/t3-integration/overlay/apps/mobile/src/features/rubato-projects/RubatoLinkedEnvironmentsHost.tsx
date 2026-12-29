import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useLocale } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Pressable } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { environmentCatalog } from "../../connection/catalog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useConnectLinkedEnvironment } from "../../state/linkedThread";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { linkedEnvironmentPrefillAtom } from "../connection/linkedEnvironmentPrefill";
import { mobilePairing } from "./mobilePairing";
import { useDesktopWorkLocations } from "./useDesktopWorkLocations";

export function RubatoLinkedEnvironmentsHost() {
  const environments = useWorkspaceEnvironments();
  const [foreground, setForeground] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        mobilePairing.foreground();
        setForeground((n) => n + 1);
      }
    });
    return () => subscription.remove();
  }, []);
  return <>{environments.map(({ environmentId, connectionState }) => connectionState === "connected"
    ? <ConnectedHost key={environmentId} id={environmentId} foreground={foreground} /> : null)}</>;
}

function ConnectedHost({ id, foreground }: { id: EnvironmentId; foreground: number }) {
  useDesktopWorkLocations(id, foreground);
  const config = useEnvironmentServerConfig(id);
  const canRead = useEnvironmentScope(id, AuthAccessReadScope);
  const mayPair = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(id));
  const list = canRead && mayPair && offersLinkedEnvironments(config)
    ? peerLinkEnvironment.list({ environmentId: id, input: {} }) : null;
  const links = useEnvironmentQuery(list);
  const [requested, setRequested] = useState(foreground);
  // Ignore the previous response until the foreground refresh starts.
  useEffect(() => {
    if (requested === foreground) return;
    setRequested(foreground);
    if (list && !links.isPending) links.refresh();
  }, [foreground, requested, links, list]);
  if (!links.successResult || requested !== foreground) return null;
  return <>{links.successResult.value.links.map((link) =>
    <AutoPair key={link.environmentId} via={id} link={link} />)}</>;
}

type Peer = { via: EnvironmentId; link: PeerLinkSummary };

function usePair({ via, link }: Peer) {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const { connect } = useConnectLinkedEnvironment({ ...link, viaEnvironmentId: via }, "discovery");
  return (manual: boolean) => mobilePairing.connect(link,
    !catalog.isReady || catalog.entries.has(link.environmentId), manual, connect);
}

function AutoPair(props: Peer) {
  const pair = usePair(props);
  useEffect(() => { void pair(false); }, [pair]);
  return null;
}

export function ConnectLinkedPeer(props: Peer) {
  const ko = useLocale().startsWith("ko");
  const navigation = useNavigation();
  const setPrefill = useAtomSet(linkedEnvironmentPrefillAtom);
  const pair = usePair(props);
  const [busy, setBusy] = useState(false);
  const { environmentId, urls } = props.link;
  async function connect() {
    setBusy(true);
    const result = await pair(true);
    setBusy(false);
    if (!result || result.type === "connected" || !navigation.isFocused()) return;
    const host = result.type === "manual" ? result.host : null;
    setPrefill({ environmentId, label: result.label, host: host ?? urls[0] ?? null });
    navigation.navigate("ConnectionsNew", { linked: environmentId });
  }
  return (
    <Pressable accessibilityRole="button" className="min-h-11 justify-center" disabled={busy} onPress={connect}>
      <AppText className="text-primary-text font-t3-bold">{busy ? (ko ? "연결 중…" : "Connecting…") : (ko ? "연결하기" : "Connect")}</AppText>
    </Pressable>
  );
}
