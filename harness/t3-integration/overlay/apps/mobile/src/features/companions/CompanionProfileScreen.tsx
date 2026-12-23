// A companion's profile, opened from the face at the top of its room (the accepted mockup's fourth
// phone): its picture, name and what it calls the person. Tapping the picture offers the ways to
// change it: a photo now, the album, a picture from the conversation, or asking the companion to
// draw one (that request goes into the room's field; the drawing comes back as a card to apply).
// Whatever is chosen is placed in a circle (AvatarCropScreen) and the Mac keeps it for every device.
import { CommonActions, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionModelSelection } from "@t3tools/shared/rubatoCompanionModelChoice";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useMemo, useRef, useState } from "react";
import { ActionSheetIOS, Alert, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { columnStyle, MOBILE_COLUMNS } from "../../lib/rubatoResponsive";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useQuietThreadShell } from "../../state/entities";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { chooseFromAlbum, takePhoto, type PickResult } from "./avatarPicture";
import { CompanionAvatar } from "./CompanionAvatar";
import { hasCompanionMascot, setCompanionMascot, useCompanionMascot } from "./companionAvatarDisplay";
import { useCompanion } from "./companionsStore";
import { copy, phoneLocale } from "./copy";
import { callsUserLine, sinceLine, withName } from "./profileLines";
import { roomModelMenu, roomModelRequest } from "./roomModelChoice";
import { requestRoomComposer } from "./roomRequests";
import { postRubato } from "./rubatoHttp";

export type CompanionProfileParams = {
  readonly companionId: string;
  readonly environmentId: string;
};

const AVATAR = 132;

// Outside the component so React Compiler does not treat copy.use* string keys as hook references.
function mascotToggleLabel(showMascot: boolean) {
  return showMascot ? copy.useProfilePicture : copy.useMascot;
}

export function CompanionProfileScreen(_props: StaticScreenProps<CompanionProfileParams>) {
  const route = useRoute<RouteProp<Record<string, CompanionProfileParams>>>();
  const navigation = useNavigation();
  const { companionId, environmentId } = route.params;
  const showMascot = useCompanionMascot(companionId);
  const { companion } = useCompanion(companionId, environmentId);
  const [viewing, setViewing] = useState(false);
  const [wide, setWide] = useState(false);
  const [showPictureOptions, setShowPictureOptions] = useState(false);
  const [modelPage, setModelPage] = useState<readonly string[] | null>(null);
  const [applied, setApplied] = useState<{ threadId: ThreadId; selection: CompanionModelSelection } | null>(null);
  const [switching, setSwitching] = useState(false);
  const picking = useRef(false);
  const title = companion?.title ?? companionId;
  const named = companion?.macTitle != null;
  const threadId = companion?.threadId;
  const envId = environmentId as EnvironmentId;
  const ref = useMemo(() => threadId ? { environmentId: envId, threadId: threadId as ThreadId } : null, [envId, threadId]);
  const thread = useQuietThreadShell(ref);
  const config = useRemoteEnvironmentRuntime(envId)?.serverConfig;
  const selectModel = async (selection: CompanionModelSelection, freshContext: boolean) => {
    if (!ref || picking.current) return;
    picking.current = true;
    setSwitching(true);
    try {
      await postRubato(envId, "/rubato/companion-room", "model", roomModelRequest(ref.threadId, selection, freshContext), { timeoutMs: 30_000 });
      setApplied({ threadId: ref.threadId, selection });
      setModelPage(null);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (error) {
      console.warn("[CompanionProfileScreen] selectModel failed:", error);
      Alert.alert(copy.modelFailed, copy.retryHint);
    }
    picking.current = false;
    setSwitching(false);
  };
  const promptModelSwitch = (selection: CompanionModelSelection) => {
    if (!ref || picking.current) return;
    Alert.alert(copy.modelSwitchTitle, copy.modelSwitchMessage, [
      { text: copy.modelSwitchFresh, onPress: () => void selectModel(selection, true) },
      { text: copy.modelSwitchContinue, onPress: () => void selectModel(selection, false) },
      { text: copy.cancel, style: "cancel" },
    ]);
  };
  const menu = ref && thread && config ? roomModelMenu({
    providers: config.providers,
    instances: config.settings.providerInstances,
    accountNames: config.settings.rubatoAccountNames,
    owner: thread.modelSelection.instanceId,
    applied: applied?.threadId === ref.threadId ? applied.selection : (companion?.activeModelSelection ?? null),
    busy: switching,
    labels: { menu: copy.changeModel, rubato: copy.modelRubato, gemini: account => withName(copy.modelGemini, account), defaultModel: copy.modelDefault },
    onPick: selection => promptModelSwitch(selection),
  }) : null;

  const crop = (result: PickResult) => {
    if (result === null) return;
    if ("denied" in result) {
      Alert.alert(copy.cameraUnavailable, copy.cameraUnavailableDetail);
      return;
    }
    navigation.dispatch(
      CommonActions.navigate("CompanionAvatarCrop", {
        companionId,
        environmentId,
        uri: result.picture.uri,
        width: String(result.picture.width),
        height: String(result.picture.height),
        depth: "1",
      }),
    );
  };
  const run = (pick: () => Promise<PickResult>) =>
    void pick().then(crop, (error: unknown) =>
      {
        console.warn("[CompanionProfileScreen] pick picture failed:", error);
        Alert.alert(copy.pictureFailed, copy.retryHint);
      },
    );
  const options: Array<{ readonly label: string; readonly onPress: () => void }> = [
    ...(hasCompanionMascot(companionId) ? [{
      label: mascotToggleLabel(showMascot),
      onPress: () => {
        try {
          setCompanionMascot(companionId, !showMascot);
        } catch (error) {
          console.warn("[CompanionProfileScreen] setCompanionMascot failed:", error);
          Alert.alert(copy.pictureFailed, copy.retryHint);
        }
      },
    }] : []),
    { label: copy.takePhoto, onPress: () => run(takePhoto) },
    { label: copy.chooseFromAlbum, onPress: () => run(chooseFromAlbum) },
    ...(companion?.threadId
      ? [{
          label: copy.chooseFromRoom,
          onPress: () =>
            navigation.dispatch(
              CommonActions.navigate("CompanionPictures", { companionId, environmentId, threadId: companion.threadId! }),
            ),
        }]
      : []),
    ...(companion?.threadId
      ? [{
          label: withName(copy.askToDraw, named ? title : copy.newCompanion),
          onPress: () => {
            requestRoomComposer(environmentId, companionId, copy.drawRequest);
            navigation.goBack();
          },
        }]
      : []),
    ...(companion?.art ? [{ label: copy.viewPicture, onPress: () => setViewing(true) }] : []),
  ];
  const openOptions = () => {
    if (Platform.OS === "ios" && !Platform.isPad) {
      ActionSheetIOS.showActionSheetWithOptions(
        { title: copy.changePicture, options: [...options.map((option) => option.label), copy.cancel], cancelButtonIndex: options.length },
        (index) => options[index]?.onPress(),
      );
      return;
    }
    if (Platform.OS === "ios") {
      Alert.alert(copy.changePicture, undefined, [
        ...options.map(({ label, onPress }) => ({ text: label, onPress })),
        { text: copy.cancel, style: "cancel" },
      ]);
      return;
    }
    setShowPictureOptions(true);
  };

  const since = companion?.since ? sinceLine(companion.since, phoneLocale()) : null;
  if (modelPage !== null && menu) {
    let { items, title: heading } = menu;
    for (const id of modelPage) {
      const group = items.find(item => item.id === id && "items" in item);
      if (!group || !("items" in group)) break;
      items = group.items;
      heading = group.title ?? heading;
    }
    return (
      <ScrollView className="flex-1 bg-screen px-6 pt-8" contentContainerStyle={columnStyle("settings")} key={modelPage.join("/")}>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: switching }} disabled={switching}
          onPress={() => setModelPage(modelPage.length ? modelPage.slice(0, -1) : null)} className="min-h-11 justify-center">
          <Text className="text-primary">{copy.back}</Text>
        </Pressable>
        <Text accessibilityRole="header" className="mb-2 font-t3-bold text-xl text-foreground">{heading}</Text>
        {items.map(item => {
          const group = "items" in item;
          const disabled = switching || (!group && item.disabled === true);
          return (
            <Pressable key={item.id} accessibilityRole="button"
              accessibilityState={{ disabled, ...(!group ? { selected: item.selected } : {}) }}
              disabled={disabled}
              onPress={() => group ? setModelPage([...modelPage, item.id]) : item.onPress()}
              className="min-h-11 flex-row items-center justify-between border-b-[0.5px] border-border py-2 active:opacity-70">
              <View className="flex-1">
                <Text className="text-foreground">{item.title}</Text>
                {!group && item.subtitle ? <Text className="text-foreground-muted">{item.subtitle}</Text> : null}
              </View>
              {group || item.selected ? <SymbolView name={group ? "chevron.right" : "checkmark"} size={14} tintColorClassName="text-foreground-muted" /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-screen" contentContainerClassName="items-center px-6 pb-6 pt-10"
      contentContainerStyle={columnStyle("detail")} onLayout={event => setWide(event.nativeEvent.layout.width >= 500)}>
      <Pressable accessibilityRole="button" accessibilityLabel={copy.changePicture} onPress={openOptions} className="active:opacity-80">
        <CompanionAvatar companionId={companionId} art={companion?.art ?? null} title={named ? title : "?"} size={AVATAR} />
        <View
          className="absolute items-center justify-center rounded-full border-[3px] border-screen bg-primary"
          style={{ right: -2, bottom: -2, width: 38, height: 38 }}
        >
          <SymbolView name="camera" size={16} tintColorClassName="accent-primary-foreground" />
        </View>
      </Pressable>
      {showPictureOptions ? (
        <Modal transparent animationType="slide" onRequestClose={() => setShowPictureOptions(false)}>
          <View className="flex-1 justify-end bg-black/40">
            <Pressable accessibilityRole="button" accessibilityLabel={copy.cancel}
              className="flex-1" onPress={() => setShowPictureOptions(false)} />
            <ScrollView className="rounded-t-2xl bg-grouped-card" contentContainerClassName="px-6 pb-8 pt-4"
              style={{ ...columnStyle("settings"), maxWidth: 540, maxHeight: "85%", flexGrow: 0 }}>
              <Text accessibilityRole="header" className="pb-2 font-t3-bold text-foreground">{copy.changePicture}</Text>
              {options.map(({ label, onPress }) => (
                <Pressable key={label} accessibilityRole="button" className="min-h-11 justify-center"
                  onPress={() => { setShowPictureOptions(false); onPress(); }}>
                  <Text className="text-primary">{label}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" className="min-h-11 justify-center" onPress={() => setShowPictureOptions(false)}>
                <Text className="text-foreground">{copy.cancel}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </Modal>
      ) : null}
      <Text numberOfLines={1} className="mt-4 font-t3-bold text-[24px] text-foreground">
        {title}
      </Text>
      {companion?.callsUser ? (
        <Text className="mt-1 text-[15px] text-foreground-muted">{callsUserLine(companion.callsUser, phoneLocale())}</Text>
      ) : null}
      {since ? <Text className="mt-0.5 text-[13px] text-foreground-muted">{since}</Text> : null}
      <View className={wide ? "mt-6 w-full flex-row gap-2" : "mt-6 items-center gap-2"} style={{ maxWidth: 420 }}>
      <Pressable accessibilityRole="button" onPress={openOptions} style={wide ? { flex: 1 } : undefined}
        className="justify-center rounded-full border-[0.5px] border-border px-5 py-2.5 active:opacity-70">
        <Text className="text-center font-t3-bold text-[15px] text-foreground">{copy.changePicture}</Text>
      </Pressable>
      {menu ? (
        <Pressable accessibilityRole="button" onPress={() => setModelPage([])} style={wide ? { flex: 1 } : undefined}
          className="justify-center rounded-full border-[0.5px] border-border px-5 py-2.5 active:opacity-70">
          <Text className="text-center font-t3-bold text-[15px] text-foreground">{copy.changeModel}</Text>
        </Pressable>
      ) : null}
      </View>
      <Modal visible={viewing} transparent animationType="fade" onRequestClose={() => setViewing(false)}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.dismiss}
          onPress={() => setViewing(false)}
          className="flex-1 items-center justify-center"
          style={{ backgroundColor: "rgba(0,0,0,0.92)" }}
        >
          {companion?.art ? (
            <Image source={{ uri: companion.art }} contentFit="contain"
              style={{ width: "92%", height: "92%", maxWidth: MOBILE_COLUMNS.detail.maxWidth }} accessibilityIgnoresInvertColors />
          ) : null}
        </Pressable>
      </Modal>
    </ScrollView>
  );
}
