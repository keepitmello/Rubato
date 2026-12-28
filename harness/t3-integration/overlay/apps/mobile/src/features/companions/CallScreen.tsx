// The call the phone is on, drawn like iOS's own call screen: the companion's face blurred behind
// everything, its face and name, what it is doing, its latest words, and glass buttons for mute and
// speaker beside the red end button. The system call screen shows the same call while locked.
import { columnStyle } from "../../lib/rubatoResponsive";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useAppActive } from "../../lib/appState";
import { callActions, type CurrentCall } from "./callStore";
import type { CallRecord } from "./callTypes";
import { CompanionAvatar } from "./CompanionAvatar";
import type { CompanionEntry } from "./companionsStore";
import { copy } from "./copy";
import { callLength, spokenText } from "./roomModel";

const END_RED = "#FF3B30";
const ANSWER_GREEN = "#34C759";

/** The companion's face filling the screen, blurred and darkened; plain dark without one. */
function CallBackdrop(props: { readonly art: string | null }) {
  return (
    <View style={StyleSheet.absoluteFill} className="bg-[#101114]">
      {props.art ? (
        <Image source={{ uri: props.art }} contentFit="cover" blurRadius={60} style={StyleSheet.absoluteFill} />
      ) : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.42)" }]} />
    </View>
  );
}

function RoundButton(props: {
  readonly label: string;
  readonly icon: string;
  readonly on?: boolean;
  readonly fill?: string;
  readonly onPress: () => void;
}) {
  const circle = { width: "80%", minWidth: 44, maxWidth: 76, aspectRatio: 1, borderRadius: 38 } as const;
  const icon = (
    <SymbolView
      name={{ ios: props.icon as never, android: "smartphone" }}
      size={30}
      tintColor={props.on ? "#111111" : "#FFFFFF"}
    />
  );
  return (
    <View className="min-w-0 flex-1 items-center gap-2">
      {props.fill ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.label}
          onPress={props.onPress}
          className="items-center justify-center rounded-full active:opacity-70"
          style={{ ...circle, backgroundColor: props.fill }}
        >
          {icon}
        </Pressable>
      ) : (
        <GlassSurface
          glassEffectStyle="clear"
          chrome="none"
          tintColor={props.on ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.16)"}
          fallbackColor={props.on ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.18)"}
          style={circle}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.label}
            accessibilityState={{ selected: props.on === true }}
            onPress={props.onPress}
            className="flex-1 items-center justify-center active:opacity-70"
          >
            {icon}
          </Pressable>
        </GlassSurface>
      )}
      <Text className="text-center text-[13px]" style={{ color: "rgba(255,255,255,0.85)" }}>
        {props.label}
      </Text>
    </View>
  );
}

/** Only the elapsed label ticks; a background audio call has no clock to repaint. */
function CallElapsed({ connectedAt }: { readonly connectedAt: number | null }) {
  const active = useAppActive();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || connectedAt === null) return;
    // Resuming a background audio call must show its current duration before the next tick.
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [active, connectedAt]);
  return connectedAt === null ? copy.connecting : callLength(now - connectedAt);
}

/** The call while its screen is put away: the companion's face, the time and a green phone, tap to go back. */
export function CallPill(props: { readonly current: CurrentCall; readonly companion: CompanionEntry | null }) {
  const { current } = props;
  const insets = useSafeAreaInsets();
  // Anchor in the lower third of the safe frame, above the tab bar and composer dock.
  const { height } = useWindowDimensions();
  const dock = Math.min(240, (height - insets.top - insets.bottom) / 3);
  const art = props.companion?.art ?? null;
  const title = props.companion?.title ?? current.call.title ?? current.call.companion;
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 1000 }]}>
      <View pointerEvents="box-none" style={{ position: "absolute", bottom: insets.bottom + dock, right: insets.right + 12 }}>
        <GlassSurface
          glassEffectStyle="regular"
          chrome="none"
          tintColor="rgba(52,199,89,0.22)"
          fallbackColor="rgba(28,28,30,0.92)"
          style={{ borderRadius: 22 }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${copy.backToCall}, ${title}`}
            onPress={callActions.restore}
            className="flex-row items-center gap-2 active:opacity-70"
            style={{ height: 44, paddingLeft: 6, paddingRight: 14 }}
          >
            <CompanionAvatar companionId={props.companion?.id} art={art} title={title} size={32} />
            <SymbolView name={{ ios: "phone.fill" as never, android: "smartphone" }} size={13} tintColor={ANSWER_GREEN} />
            <Text className="text-[15px]" style={{ color: ANSWER_GREEN, fontVariant: ["tabular-nums"] }}>
              <CallElapsed connectedAt={current.connectedAt} />
            </Text>
          </Pressable>
        </GlassSurface>
      </View>
    </View>
  );
}

export function CallScreen(props: { readonly current: CurrentCall; readonly companion: CompanionEntry | null }) {
  const { current } = props;
  const insets = useSafeAreaInsets();
  const short = useWindowDimensions().height - insets.top - insets.bottom < 560;
  const art = props.companion?.art ?? null;
  const title = props.companion?.title ?? current.call.title ?? current.call.companion;
  const theirs = [...current.lines].reverse().find((line) => line.who === "companion");
  const mine = [...current.lines].reverse().find((line) => line.who === "me");
  return (
    <Modal visible animationType="fade" presentationStyle="overFullScreen" transparent statusBarTranslucent onRequestClose={callActions.hangUp}>
      <CallBackdrop art={art} />
      <View style={{ position: "absolute", top: insets.top + 8, left: insets.left + 20, zIndex: 1 }}>
        <GlassSurface
          glassEffectStyle="clear"
          chrome="none"
          tintColor="rgba(255,255,255,0.16)"
          fallbackColor="rgba(255,255,255,0.18)"
          style={{ width: 44, height: 44, borderRadius: 22 }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.minimizeCall}
            hitSlop={8}
            onPress={callActions.minimize}
            className="flex-1 items-center justify-center active:opacity-70"
          >
            <SymbolView name={{ ios: "chevron.down" as never, android: "smartphone" }} size={20} tintColor="#FFFFFF" />
          </Pressable>
        </GlassSurface>
      </View>
      <View className="flex-1 items-center px-8" style={{ ...columnStyle("control"), paddingTop: insets.top + (short ? 8 : 56), paddingBottom: insets.bottom + (short ? 8 : 32) }}>
        <CompanionAvatar companionId={props.companion?.id} art={art} title={title} size={short ? 56 : 120} />
        <Text numberOfLines={1} className={short ? "mt-1 font-t3-bold text-[22px]" : "mt-5 font-t3-bold text-[30px]"} style={{ color: "#FFFFFF" }}>
          {title}
        </Text>
        <Text className="mt-1 text-[16px]" style={{ color: "rgba(255,255,255,0.75)", fontVariant: ["tabular-nums"] }}>
          <CallElapsed connectedAt={current.connectedAt} />
          {current.connectedAt !== null ? ` · ${copy[current.state === "connecting" ? "listening" : current.state]}` : null}
        </Text>
        <View className="w-full flex-1 justify-center gap-3">
          {theirs ? (
            <Text numberOfLines={short ? 1 : 5} className="text-center text-[21px] leading-[29px]" style={{ color: "#FFFFFF" }}>
              {spokenText(theirs.text)}
            </Text>
          ) : null}
          {mine ? (
            <Text numberOfLines={short ? 1 : 2} className="text-center text-[15px] leading-[21px]" style={{ color: "rgba(255,255,255,0.65)" }}>
              {spokenText(mine.text)}
            </Text>
          ) : null}
        </View>
        <View style={{ maxWidth: 420 }} className="w-full flex-row items-start gap-2">
          <RoundButton
            label={copy.mute}
            icon={current.muted ? "mic.slash.fill" : "mic.slash"}
            on={current.muted}
            onPress={() => callActions.setMuted(!current.muted)}
          />
          <RoundButton label={copy.hangUp} icon="phone.down.fill" fill={END_RED} onPress={callActions.hangUp} />
          <RoundButton
            label={copy.speaker}
            icon="speaker.wave.2.fill"
            on={current.speaker}
            onPress={() => callActions.setSpeaker(!current.speaker)}
          />
        </View>
      </View>
    </Modal>
  );
}

/** A companion's ring the app shows itself, only where CallKit is not built in. */
export function RingScreen(props: { readonly call: CallRecord; readonly companion: CompanionEntry | null }) {
  const insets = useSafeAreaInsets();
  const short = useWindowDimensions().height - insets.top - insets.bottom < 560;
  const art = props.companion?.art ?? null;
  const title = props.companion?.title ?? props.call.title ?? props.call.companion;
  return (
    <Modal visible animationType="fade" presentationStyle="overFullScreen" transparent statusBarTranslucent onRequestClose={() => void callActions.decline()}>
      <CallBackdrop art={art} />
      <View className="flex-1 items-center px-8" style={{ ...columnStyle("control"), paddingTop: insets.top + (short ? 8 : 72), paddingBottom: insets.bottom + (short ? 8 : 44) }}>
        <CompanionAvatar companionId={props.companion?.id} art={art} title={title} size={short ? 56 : 120} />
        <Text numberOfLines={1} className={short ? "mt-1 font-t3-bold text-[22px]" : "mt-5 font-t3-bold text-[30px]"} style={{ color: "#FFFFFF" }}>
          {title}
        </Text>
        <Text className="mt-1 text-[16px]" style={{ color: "rgba(255,255,255,0.75)" }}>
          {copy.isCalling}
        </Text>
        {props.call.reason ? (
          <Text numberOfLines={short ? 2 : 6} className="mt-6 text-center text-[16px] leading-[22px]" style={{ color: "#FFFFFF" }}>
            {props.call.reason}
          </Text>
        ) : null}
        <View className="flex-1" />
        <View style={{ maxWidth: 340 }} className="w-full flex-row gap-2">
          <RoundButton label={copy.decline} icon="phone.down.fill" fill={END_RED} onPress={() => void callActions.decline()} />
          <RoundButton label={copy.answer} icon="phone.fill" fill={ANSWER_GREEN} onPress={() => void callActions.answer()} />
        </View>
      </View>
    </Modal>
  );
}
