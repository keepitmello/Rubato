import { RoomRowId, RoomViewport, roomVisibility } from "../../native/RubatoRoomVisibility";
import type { PollSnapshot } from "../../lib/rubatoPollSnapshot";
import { prefetchColdCacheState } from "../rubato-cache/beforeSend";
// A companion's room, made after Messages (user 76b939e4): measures in roomLayout.ts, colors in
// roomColors.ts, motion in RoomMotion.tsx. It is the companion's T3 thread; what the person sends
// while the companion works steers into that work (user item 6b6a88c5), and the live line
// stands while the person's turn runs (roomLive.ts). A change the companion proposes to itself
// shows as a card to apply, a new companion's first conversation shows its progress as chips under
// the header, and the face or name at the top opens its profile to change its picture or model.
import { CommonActions, useIsFocused, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import { MenuView } from "@react-native-menu/menu";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { themeColorWithContrast } from "@t3tools/shared/mobileTheme";
import { BlurView } from "expo-blur";
import { Image } from "expo-image";
import IconSearch from "@tabler/icons-react-native/IconSearch";
import IconPhoneFilled from "@tabler/icons-react-native/IconPhoneFilled";
import * as Haptics from "expo-haptics";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { ActivityIndicator, Alert, BackHandler, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeInDown,
  FadeOut,
  ZoomIn,
  ZoomOut,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { KeyboardAvoidingView, KeyboardController, KeyboardStickyView, useKeyboardHandler, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { initialWindowMetrics, useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Toolbar } from "../../components/ui/Toolbar";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import { ComposerAttachmentThumbnail } from "../../components/ComposerAttachmentStrip";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { LoadingScreen } from "../../components/LoadingScreen";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { TableParentPanContext } from "../../native/RubatoTableBlock";
import { hasRubatoBlockSegments, splitRubatoMarkdownSegments } from "../../lib/rubatoMarkdownSegments";
import { mobileColumn } from "../../lib/rubatoResponsive";
import { useSidebarToggle } from "../layout/useSidebarToggle";
import { composerStripAttachments } from "../../lib/composerImages";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppActive } from "../../lib/appState";
import { startRoomPoll } from "./roomPoll";
import { useRoomLaunches } from "./roomLaunches";
import { roomTaskHeadline, roomTaskStatus, type RoomTask } from "@t3tools/shared/rubatoRoomDelivery";
import { RoomLaunchCard, useOpenRoomLead } from "./RoomLaunchCard";
import { PresentationRow, RoomPresentation } from "./RoomPresentation";
import { RoomReadReceipt, useDeliveryCopy, useRoomSources } from "./roomDelivery";
import { appLaunchId, type CompanionApp, type CompanionAppOpenParams, type CompanionChatTheme, type CompanionRoomPortal } from "@t3tools/shared/rubatoCompanionApps";
import { AppLaunchCard, resolveMobileAssetUrl, RoomAppsGrid, RoomAppViewer, roomHomeActions, useAppsCopy, useRoomApps } from "./RoomApps";
import { openSessionActivity } from "./sessionActivityNavigation";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { buildThreadFeed, createThreadFeedCache } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ComposerEditorHandle, ComposerTextPaste } from "../../native/T3ComposerEditor.types";
import { getComposerDraftSnapshot, useComposerDraft } from "../../state/use-composer-drafts";
import { useThreadComposerState } from "../../state/use-thread-composer-state";
import { threadFollowsConnection } from "@t3tools/client-runtime/state/models";
import { useQuietThreadShellSelector } from "../../state/entities";
import { useThreadSelection } from "../../state/use-thread-selection";
import {
  useQuietThreadStructure,
  useSelectedThreadDetailHistory,
  useSelectedThreadDetailStatus,
  useTimelineVisibleTurnItems,
} from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { appendPendingThreadMessages } from "../threads/pending-thread-feed";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { ComposerDictationButton } from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { RubatoComposerField } from "../rubato-voice/RubatoComposerField";
import { RubatoDictationStrip } from "../rubato-voice/RubatoDictationStrip";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useAtomValue } from "@effect/atom-react";
import { clearThreadComposerError, threadComposerErrorsAtom } from "../../state/thread-composer-error";
import { SentMessageEditBanner, SentMessageMenu, useEditedMessageId, type SentMessageLabels } from "../rubato-message-edit/SentMessageMenu";
import "../rubato-cache/coldCacheGuard";
import { RubatoContextRingButton, useRubatoContextRingIcon } from "../rubato-cache/RubatoContextRingButton";
import { BubbleAttachments } from "./BubbleAttachments";
import { BubbleFiles } from "./BubbleFiles";
import { BubbleCopy, BubbleMarkdown, BubblePlainText, BubbleTap } from "./BubbleMarkdown";
import { CallCard } from "./CallCard";
import { callActions, callApi, useCallVersion, useOnCall, type CallRecord } from "./callStore";
import { CompanionAvatar } from "./CompanionAvatar";
import { companionDisplayName } from "./companionNames";
import { forgetCompanionArt, useCompanion, type CompanionEntry } from "./companionsStore";
import { RoomFind, RoomRail, useRoomFindColors } from "./RoomTimeline";
import { FIND_HEIGHT, matchingBubbles, matchPieces, messageIdOf } from "./roomTimelineModel";
import { useRoomHistoryScroll, useRoomJump, useRoomTimeline, type LoadThroughOutcome } from "./useRoomTimeline";
import { companionWelcome } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { copy, copyFor, dateFormat, phoneLocale } from "./copy";
import { EdgeFade } from "./EdgeFade";
import { OnboardingChips } from "./OnboardingChips";
import { reviewCopy, type ProposalDecision, type ProposalDraft } from "@t3tools/shared/rubatoProposal";
import { ProposalCard, ProposalReview } from "./ProposalCard";
import type { Proposal } from "./proposalModel";
import { isClosedProposal, isRevisedProposal, isStaleProposal, proposalActions } from "./proposalsStore";
import { requestRoomComposer, roomPromptText, takeRoomRequest, useRoomRequest } from "./roomRequests";
import { roomBubbleColors, roomChatAccent, SENT_FOREGROUND, sentBubbleColor, type BubbleColors } from "./roomColors";
import {
  BUBBLE_LINE_RATIO,
  BUBBLE_PADDING_X,
  BUBBLE_PADDING_Y,
  BUBBLE_RADIUS,
  COMPOSER_HEIGHT,
  COMPOSER_SIDE,
  COMPOSER_SIDE_TYPING,
  GAP_BEFORE_GROUP,
  GAP_IN_GROUP,
  HEADER_AVATAR,
  HEADER_BUTTON,
  PORTAL_LINE_HEIGHT,
  ROW_TIME_SIZE,
  roomArtwork,
  roomLayout,
  roomPortalContent,
  timeRevealOffset,
  timeRevealWidth,
  ROOM_SIDE,
  ROOM_RIGHT,
} from "./roomLayout";
import { roomActivityRows, roomSpans, type RoomSpanPlace, type RoomSpanSummary } from "./roomInner";
import { RoomInnerSheet, RoomSpanLine, useRoomSpanSummaries } from "./RoomInnerSheet";
import { useRoomLiveWork } from "./roomLive";
import { useRoomMedia, type RoomMedia } from "./roomMedia";
import { companionTyping, roomItems, roomLaunchAfter, separatorParts, turnStartedAt, typedSoFar, type RoomItem, type RoomMessageInput } from "./roomModel";
import {
  CompanionLiveStatus,
  hapticReceive,
  hapticSend,
  receivedEntering,
  ROOM_SPRING,
  sentEntering,
  usePendingFade,
  useRevealStyle,
} from "./RoomMotion";

export type CompanionRoomParams = {
  readonly companionId: string;
  readonly environmentId?: string;
  readonly threadId?: string;
};

const LOCALE = phoneLocale();
const RoomMeasures = createContext<ReturnType<typeof roomLayout> & { revealWidth: number } | null>(null);
const ChatWallpaper = createContext<ReturnType<typeof roomArtwork> | null>(null);
const ChatAccent = createContext<ReturnType<typeof roomChatAccent>>(undefined);
const rowTimeStyle = { fontSize: ROW_TIME_SIZE, lineHeight: 15, includeFontPadding: false };
const timeFormat = new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit" });
// Measure both day periods with tabular digits in the same font as the visible timestamps.
const timeSample = [11, 23].map(hour => timeFormat.format(new Date(2026, 0, 1, hour, 58))).join("\n");

type BodyText = { readonly fontSize: number; readonly lineHeight: number };

/** A companion's calls for its room, fetched again when a call this phone saw ends, and every so often. */
function useRoomCalls(environmentId: EnvironmentId | null, companionId: string, visible: boolean) {
  const version = useCallVersion();
  const onCall = useOnCall();
  const [calls, setCalls] = useState<readonly CallRecord[]>([]);
  const cache = useRef<{key: string; data: PollSnapshot<CallRecord>} | null>(null);
  useEffect(() => {
    if (!visible || environmentId === null) return;
    const key = `${environmentId}:${companionId}`;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = startRoomPoll(onCall ? 5_000 : 30_000, async (signal) => {
        const previous = cache.current?.key === key ? cache.current.data : undefined;
        const data = await callApi.calls(environmentId, companionId, previous, signal);
        if (signal.aborted) return;
        cache.current = { key, data };
        if (previous?.rows !== data.rows) setCalls(data.rows);
      });
    }, 280);
    return () => { clearTimeout(timer); stop?.(); };
  }, [environmentId, companionId, version, onCall, visible]);
  return calls;
}

/** One frosted surface; the gradient deepens toward the header. */
function TopEdge(props: { readonly height: number }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, height: props.height + 24 }}>
      <BlurView intensity={20} tint="default" style={{ ...StyleSheet.absoluteFill, height: props.height }} />
      <EdgeFade edge="top" height={props.height + 24} solid={0.3} />
    </View>
  );
}

function RoomDock({ children }: React.PropsWithChildren) {
  const insets = useSafeAreaInsets();
  return (
    <GlassSurface
      chrome="none"
      style={{
        position: "absolute",
        bottom: Math.max(12, insets.bottom),
        alignSelf: "center",
        maxWidth: "94%",
        padding: 12,
        gap: 12,
        borderRadius: 30,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
      }}
    >
      {children}
    </GlassSurface>
  );
}

function RoomArtwork({ artwork, baseUrl, opacity }: {
  readonly artwork: ReturnType<typeof roomArtwork>;
  readonly baseUrl: string | null | undefined;
  readonly opacity: number;
}) {
  const { backgroundUrl, backgroundColor, backgroundImage } = artwork;
  const uri = resolveMobileAssetUrl(baseUrl, backgroundUrl);
  if (!uri && !backgroundColor && !backgroundImage) return null;
  return (
    <View pointerEvents="none" style={{ ...StyleSheet.absoluteFill, opacity, backgroundColor, backgroundImage }}>
      {uri && <Image source={{ uri }} contentFit="cover" style={{ width: "100%", height: "100%" }} />}
    </View>
  );
}

function RoomPortal({ portal, baseUrl, title, onRoom }: {
  readonly portal: CompanionRoomPortal | null | undefined;
  readonly baseUrl: string | null;
  readonly title: string;
  readonly onRoom: () => void;
}) {
  const { portalTop, portalHeight, portalWidth } = useContext(RoomMeasures)!;
  const theme = useUniwindTheme();
  const words = copyFor(useLocale());
  const content = roomPortalContent(portal, words.roomTitle.replace("{name}", () => title));
  const icon = resolveMobileAssetUrl(baseUrl, content.iconUrl);
  const [failedIcon, setFailedIcon] = useState<string>();
  const compact = portalWidth < 120;
  const iconSize = compact ? 20 : 22;
  const customBackground = content.backgroundUrl || content.backgroundColor || content.backgroundImage;
  const accent = useContext(ChatAccent);
  const tint = customBackground ? theme["--color-foreground"] : accent?.tint ?? theme["--color-primary-text"];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={content.title} onPress={onRoom}
      className="absolute active:opacity-60" style={{ top: portalTop, right: ROOM_SIDE }}>
      <GlassSurface chrome="none" style={{
        minHeight: portalHeight, minWidth: Math.min(128, portalWidth), maxWidth: portalWidth, borderRadius: portalHeight / 2,
        flexDirection: "row", alignItems: "center", justifyContent: "center",
        gap: compact ? 4 : 6, paddingHorizontal: compact ? 7 : 10, overflow: "hidden",
      }}>
        <RoomArtwork artwork={content} baseUrl={baseUrl} opacity={0.3} />
        <View style={{ width: iconSize, height: iconSize }}>
          {icon && icon !== failedIcon ? (
            <Image source={{ uri: icon }} style={{ width: iconSize, height: iconSize, borderRadius: 6 }}
              contentFit="cover" onError={() => setFailedIcon(icon)} />
          ) : content.iconPath ? (
            <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" accessible={false}>
              <Path d={content.iconPath} stroke={tint} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </Svg>
          ) : <SymbolView name="house" size={iconSize} weight="semibold" tintColor={tint} />}
        </View>
        <Text numberOfLines={2} className="font-t3-bold text-foreground text-center"
          style={{ flexShrink: 1, fontSize: compact ? 15 : 16, lineHeight: PORTAL_LINE_HEIGHT, includeFontPadding: false }}>
          {content.title}
        </Text>
      </GlassSurface>
    </Pressable>
  );
}

/**
 * The face with its name in a glass pill under it, over the stack's own transparent bar: the bar
 * keeps iOS's glass back button, the call button and the swipe back (hiding the bar turns UIKit's
 * swipe back off; user b29122dd, a127a93e). Messages lays its header out the same way. The name
 * pill opens the profile, where the picture changes; the face sits over the bar, which takes taps
 * there.
 */
function RoomHeader(props: {
  readonly companion: CompanionEntry | null;
  readonly title: string;
  readonly onProfile: () => void;
  /** What hangs under the header (a first conversation's chips): the soft edge reaches past it. */
  readonly below: number;
}) {
  const { avatarTop, headerBottom, nameHeight, nameWidth } = useContext(RoomMeasures)!;
  const wallpaper = useContext(ChatWallpaper);
  const named = props.companion === null || props.companion.macTitle !== null;
  // Centre the 44 pt press target around the measured pill, without moving its glass.
  const nameOffset = -3 - Math.max(0, (HEADER_BUTTON - nameHeight) / 2);
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, top: 0, height: headerBottom + props.below + 24 }}>
      {/* A blur ending at the toolbar puts a hard seam across a photo. Fade the wallpaper instead. */}
      {wallpaper ? <EdgeFade edge="top" height={headerBottom + props.below + 24} solid={0.64} /> :
        <TopEdge height={headerBottom + props.below} />}
      <View pointerEvents="box-none" accessibilityRole="header" accessibilityLabel={props.title} style={{ position: "absolute", left: 0, right: 0, top: Math.max(0, avatarTop - (Platform.OS === "ios" ? 1.5 : 0)), alignItems: "center" }}>
        <CompanionAvatar companionId={props.companion?.id} art={props.companion?.art ?? null} title={named ? props.title : "?"} size={HEADER_AVATAR} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${props.title}, ${copy.profile}`}
          onPress={props.onProfile}
          style={{ marginTop: nameOffset, minHeight: HEADER_BUTTON, justifyContent: "center" }}
          className="active:opacity-70"
        >
        <GlassSurface
          chrome="none"
          style={{ height: nameHeight, borderRadius: nameHeight / 2, paddingLeft: 14, paddingRight: 11, flexDirection: "row", alignItems: "center", gap: 4 }}
        >
          <Text numberOfLines={1} className="font-t3-bold text-foreground" style={{ fontSize: 17, lineHeight: 21, includeFontPadding: false, maxWidth: nameWidth }}>
            {props.title}
          </Text>
          <View style={{ width: 10, height: 10 }}>
            <SymbolView name="chevron.right" size={10} weight="bold" tintColorClassName="accent-icon-muted" />
          </View>
        </GlassSurface>
        </Pressable>
      </View>
    </View>
  );
}

/** A time line: the day in bold, then the time, as Messages writes it. */
function TimeLine(props: { readonly at: number }) {
  const wallpaper = useContext(ChatWallpaper);
  // Today and yesterday as of when the line came into view.
  const [now] = useState(() => Date.now());
  const { day, time } = separatorParts(props.at, now, LOCALE);
  return (
    <Text className={wallpaper ? "self-center rounded-full bg-screen/75 px-2 py-0.5 text-center text-foreground tabular-nums" : "text-center text-foreground-muted tabular-nums"}
      style={{ fontSize: 12, lineHeight: 16, includeFontPadding: false, marginTop: 14 }}>
      <Text className={wallpaper ? "font-t3-bold text-foreground" : "font-t3-bold text-foreground-muted"}>{day}</Text> {time.replace(/\s/g, "\u00a0")}
    </Text>
  );
}

/** The path of Messages' tail (iOS 26), drawn from the bubble's bottom right corner, measured from a screenshot. */
const TAIL_PATH = "M0,-19 C0,-10.5 -2.4,-5.2 -9.6,-0.6 C-9.9,2.2 -9.1,4.6 -7.6,5.9 C-8.2,6.7 -9.6,6.6 -11,5.9 L-21,0 L-21,-19 Z";

/** Spoken words: a light line in the sent bubble's white ink, the way ChatGPT marks a dictation. */
const VOICE_UNDERLINE = { textDecorationLine: "underline", textDecorationColor: "rgba(255,255,255,0.22)" } as const;

function BubbleTail(props: { readonly mine: boolean; readonly color: string }) {
  return (
    <Svg
      width={24}
      height={26}
      viewBox="-22 -19 24 26"
      pointerEvents="none"
      style={{ position: "absolute", bottom: -7, ...(props.mine ? { right: -2 } : { left: -2, transform: [{ scaleX: -1 }] }) }}
    >
      <Path d={TAIL_PATH} fill={props.color} />
    </Svg>
  );
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const EMPTY_APPS: readonly CompanionApp[] = [];
const ROOM_LIST_CONTENT_STYLE = { paddingLeft: ROOM_SIDE, paddingRight: ROOM_RIGHT } as const;
const RoomHits = createContext<{ query: string; ids: ReadonlySet<string>; active: string | null; colors: ReturnType<typeof useRoomFindColors> } | null>(null);
const roomItemKey = (item: RoomItem) => item.id;

const RoomRow = memo(function RoomRow(props: {
  readonly item: RoomItem;
  readonly active: boolean;
  readonly selectBubble: (id: string | null) => void;
  readonly onPresent: (key: string) => void;
  readonly apps: readonly CompanionApp[];
  readonly appsLoaded: boolean;
  readonly appsFailed: boolean;
  readonly appsBaseUrl?: string | null;
  readonly onRetryApps: () => void;
  readonly onOpenApp: (appId: string) => void;
  readonly companion: CompanionEntry | null;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly body: BodyText;
  readonly colors: BubbleColors;
  readonly media: RoomMedia;
  /** Arrived while the room is open: it moves in instead of just being there. */
  readonly fresh: boolean;
  readonly threadKey: string;
  /** Sending the edit under way drops this row: the edited message or one after it. */
  readonly dropped: boolean;
  readonly reveal: SharedValue<number>;
  readonly busyProposal: string | null;
  readonly onProposal: ((proposal: Proposal, action: "open" | "apply" | "more" | "decline" | "again" | ProposalDecision, reason?: string) => void) | undefined;
  readonly spanPlace?: RoomSpanPlace | undefined;
  readonly spanSummary?: RoomSpanSummary | null | undefined;
  readonly onOpenSpan: (place: RoomSpanPlace, summary: RoomSpanSummary | null) => void;
}) {
  const { item } = props;
  const slide = useRevealStyle(props.reveal);
  const spanLine = props.spanPlace ? (
    <RoomSpanLine place={props.spanPlace} summary={props.spanSummary} onOpen={props.onOpenSpan} />
  ) : null;
  if (item.kind === "separator")
    return <>
      {spanLine}
      <TimeLine at={item.at} />
    </>;
  if (item.kind === "present")
    return (
      <Animated.View style={[{ marginTop: GAP_BEFORE_GROUP }, slide]}>
        <PresentationRow card={item.present} onOpen={props.onPresent} />
        <RowTime at={item.at} />
      </Animated.View>
    );
  // Keep the assistant reply in the timeline for read receipts, search and arrival feedback.
  const appId = item.kind === "bubble" && item.side === "companion" && !item.streaming ? appLaunchId(item.text) : null;
  if (appId) {
    const found = props.apps.find(candidate => candidate.id === appId);
    return (
      <Animated.View style={[{ marginTop: GAP_BEFORE_GROUP }, slide]}>
        <AppLaunchCard
          app={found}
          loaded={props.appsLoaded}
          failed={props.appsFailed}
          baseUrl={props.appsBaseUrl}
          onRetry={props.onRetryApps}
          onOpen={props.onOpenApp}
        />
        <RowTime at={item.at} />
      </Animated.View>
    );
  }
  if (item.kind === "launch")
    return (
      <Animated.View style={[{ marginTop: GAP_BEFORE_GROUP }, slide]}>
        <RoomLaunchCard environmentId={props.environmentId} launch={item.launch} />
        <RowTime at={item.at} />
      </Animated.View>
    );
  if (item.kind === "proposal")
    return (
      <Animated.View style={[{ marginTop: GAP_BEFORE_GROUP }, slide]}>
        <ProposalCard
          proposal={item.proposal}
          onOpen={() => props.onProposal?.(item.proposal, "open")}
          busy={props.busyProposal !== null}
          onApply={() => props.onProposal?.(item.proposal, "apply")}
          onMore={() => props.onProposal?.(item.proposal, "more")}
          name={props.title}
          onDecline={(reason) => props.onProposal?.(item.proposal, "decline", reason)}
        />
        <RowTime at={item.at} />
      </Animated.View>
    );
  if (item.kind === "call")
    return (
      <Animated.View style={[{ marginTop: GAP_BEFORE_GROUP, opacity: item.call.status === "ringing" ? 0.7 : 1 }, slide]}>
        <CallCard call={item.call} title={props.title} art={props.companion?.art ?? null} environmentId={props.environmentId} />
        <RowTime at={item.at} />
      </Animated.View>
    );
  // The row also owns changing span, edit and proposal controls. They don't change the bubble.
  const active = props.active && !!item.text && !item.streaming;
  const bubble = <RoomRowId value={item.id}><Bubble item={item} environmentId={props.environmentId} body={props.body}
    active={active} selectBubble={props.selectBubble}
    colors={props.colors} media={props.media} fresh={props.fresh} /></RoomRowId>;
  const dimmed = props.dropped ? <View style={{ opacity: 0.35 }}>{bubble}</View> : bubble;
  const mine = item.side === "me";
  return (
    <Animated.View style={[{ marginTop: item.groupStart ? GAP_BEFORE_GROUP : GAP_IN_GROUP }, slide]}>
      {spanLine}
      {/* Once tapped, a hold must reach the text instead of the sent-message menu. */}
      <View>
        {mine && item.pending === null && !active ? (
          // The menu hugs the bubble, so iOS lifts just the bubble.
          <SentMessageMenu
            threadKey={props.threadKey}
            environmentId={props.environmentId as EnvironmentId}
            message={{ id: item.id as MessageId, text: item.text, attachments: item.attachments }}
            companion
            editable
            labels={ROOM_EDIT_LABELS}
            style={{ alignSelf: "flex-end" }}
          >
            {dimmed}
          </SentMessageMenu>
        ) : (
          dimmed
        )}
        {item.part === 0 ? <RowTime at={item.at} /> : null}
      </View>
      {active ? <BubbleCopy mine={mine} text={item.text} /> : null}
    </Animated.View>
  );
});

/** A message's time, just past the room's right edge: the drag to the left brings it in. */
function RowTime(props: { readonly at: number }) {
  const { revealWidth } = useContext(RoomMeasures)!;
  const wallpaper = useContext(ChatWallpaper);
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, right: -timeRevealOffset(revealWidth), width: revealWidth - ROOM_SIDE, justifyContent: "center" }}>
      <Text className={wallpaper ? "text-right text-foreground tabular-nums" : "text-right text-foreground-muted tabular-nums"} style={rowTimeStyle} numberOfLines={1}>
        {timeFormat.format(props.at)}
      </Text>
    </View>
  );
}

const Bubble = memo(function Bubble(props: {
  readonly item: Extract<RoomItem, { kind: "bubble" }>;
  readonly active: boolean;
  readonly selectBubble: (id: string | null) => void;
  readonly environmentId: string;
  readonly body: BodyText;
  readonly colors: BubbleColors;
  readonly media: RoomMedia;
  readonly fresh: boolean;
}) {
  const { item } = props;
  const mine = item.side === "me";
  // In points: a percentage would be of the long-press menu around the person's bubble, which
  // takes its size from the bubble.
  const { bubbleWidth, blockWidth } = useContext(RoomMeasures)!;
  const hits = useContext(RoomHits)!;
  const hit = hits.ids.has(item.id);
  const pieces = hit ? matchPieces(item.text, hits.query) : null;
  const current = hit && hits.active === messageIdOf(item);
  // Keep links, tables and styled replies in the native markdown renderer. Their
  // bubble carries the highlight; unformatted text can mark each exact occurrence.
  const sentAlert = mine && hasRubatoBlockSegments(item.text) &&
    splitRubatoMarkdownSegments(item.text).some((segment) => segment.kind === "alert");
  const inline = !sentAlert && pieces && pieces.length > 1 && (mine || !/[`*_~#>[\]|]|https?:|^[-+] /m.test(item.text));
  const block = !mine && hasRubatoBlockSegments(item.text);
  const width = block ? blockWidth : bubbleWidth;
  const contentWidth = width - 2 * BUBBLE_PADDING_X;
  const fade = usePendingFade(item.pending !== null);
  const color = mine ? props.colors.sent : props.colors.received;
  const ink = mine ? props.colors.sentText : props.colors.receivedText;
  return (
    <Animated.View
      entering={props.fresh ? (mine ? sentEntering : receivedEntering) : undefined}
      style={[
        {
          alignSelf: mine ? "flex-end" : "flex-start",
          maxWidth: width,
          width: block ? width : undefined,
          // A bubble grows from its tail, as in Messages.
          transformOrigin: mine ? "right bottom" : "left bottom",
        },
        fade,
      ]}
    >
      {item.groupEnd ? <BubbleTail mine={mine} color={color} /> : null}
      <BubbleTap
        id={item.id}
        active={props.active}
        select={item.text && !item.streaming ? props.selectBubble : null}
        style={{
          gap: 8,
          backgroundColor: color,
          borderRadius: BUBBLE_RADIUS,
          paddingHorizontal: BUBBLE_PADDING_X,
          paddingVertical: BUBBLE_PADDING_Y,
        }}
      >
        {hit && !inline ? <View pointerEvents="none" style={{ position: "absolute", top: -2, bottom: -2, left: -2, right: -2,
          borderRadius: BUBBLE_RADIUS + 2, borderWidth: current ? 2.5 : 1.5, borderColor: current ? hits.colors.selected : hits.colors.fill }} /> : null}
        <BubbleAttachments attachments={item.attachments} media={props.media} />
        {item.pending && item.pending.attachments.length > 0 ? (
          <View className="flex-row flex-wrap gap-2">
            {item.pending.attachments.map((attachment) => (
              <ComposerAttachmentThumbnail
                key={attachment.id}
                environmentId={props.environmentId as EnvironmentId}
                attachment={attachment}
                size={item.pending!.attachments.length === 1 ? 180 : 96}
                borderRadius={14}
                onPressPreview={props.media.onPressPreview}
              />
            ))}
          </View>
        ) : null}
        {item.text && (!mine || sentAlert) && !inline ? (
          <BubbleMarkdown mine={mine} ink={ink} contentWidth={contentWidth} markdown={item.text} body={props.body} media={props.media} />
        ) : item.text || (item.streaming && item.attachments.length === 0) ? (
          <BubblePlainText
            text={item.text}
            active={props.active}
            style={{ ...props.body, includeFontPadding: false, color: ink,
              ...(item.voiced ? VOICE_UNDERLINE : {}) }}
          >
            {inline ? pieces.map((part, index) => index % 2 === 0 ? part : (
              <Text key={index} style={{ backgroundColor: current ? hits.colors.selected : hits.colors.fill,
                color: current ? hits.colors.selectedInk : hits.colors.ink }}>{part}</Text>
            )) : item.text || "…"}
          </BubblePlainText>
        ) : null}
        {item.files ? <BubbleFiles contentWidth={contentWidth} files={item.files} body={props.body} mine={mine} ink={ink} media={props.media} /> : null}
      </BubbleTap>
    </Animated.View>
  );
});

/** Why the last send did not go out (an edit that could not rewind, a send the Mac refused). */
function RoomComposerError(props: { readonly threadKey: string }) {
  const error = useAtomValue(threadComposerErrorsAtom)[props.threadKey]?.message ?? null;
  if (error === null) return null;
  return (
    <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)} className="mb-2 flex-row items-center gap-2 px-3">
      <Text className="min-w-0 flex-1 text-xs text-danger-foreground" numberOfLines={3}>
        {error}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={copy.dismiss} hitSlop={8} onPress={() => clearThreadComposerError(props.threadKey)}>
        <SymbolView name="xmark" size={11} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </Animated.View>
  );
}

/** Messages' send: a filled circle with a contrasting arrow. */
function SendButton(props: { readonly color: string; readonly disabled: boolean; readonly onPress: () => void }) {
  return (
    <Animated.View entering={ZoomIn.springify().damping(ROOM_SPRING.damping).stiffness(ROOM_SPRING.stiffness)} exiting={ZoomOut.duration(120)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy.send}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onPress}
        hitSlop={6}
        className="items-center justify-center active:opacity-70"
        style={{ width: 31, height: 31, borderRadius: 15.5, backgroundColor: props.color, opacity: props.disabled ? 0.45 : 1 }}
      >
        <SymbolView name="arrow.up" size={15} weight="bold" tintColor={themeColorWithContrast(SENT_FOREGROUND, props.color)} />
      </Pressable>
    </Animated.View>
  );
}

function RoomProgress({ tasks, environmentId, open, setOpen }: {
  tasks: readonly RoomTask[]; environmentId: EnvironmentId; open: boolean; setOpen: (open: boolean) => void;
}) {
  const label = useDeliveryCopy();
  const { opening, open: openLead } = useOpenRoomLead(environmentId);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const sheetHeight = height - insets.top - Math.max(10, insets.bottom) - 10;
  const theme = useUniwindTheme();
  const accent = useContext(ChatAccent)?.tint ?? theme["--color-primary-text"];
  const current = roomTaskHeadline(tasks);
  if (!current) return null;
  const clock = dateFormat({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const close = () => setOpen(false);
  return <>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => { Keyboard.dismiss(); setOpen(true); }}
      className="min-h-11 flex-row items-center gap-2 px-1">
      <Text className="flex-1 font-medium text-foreground" numberOfLines={1}>{current.title || label("Lead thread")}</Text>
      <Text className="max-w-[45%] shrink text-sm font-semibold" style={{ color: accent }} numberOfLines={1}>{roomTaskStatus(current, label, tasks.length)}</Text>
      <SymbolView name="chevron.up" size={13} weight="semibold" tintColor={accent} />
    </Pressable>
    {open ? <Modal transparent visible animationType="fade" onRequestClose={close}>
      <View className="flex-1 justify-end" style={{ paddingHorizontal: Math.max(10, insets.left, insets.right), paddingBottom: Math.max(10, insets.bottom) }}>
        <Pressable accessibilityRole="button" accessibilityLabel={label("Close")} style={StyleSheet.absoluteFill} onPress={close} />
        <GlassSurface chrome="none" style={{ maxHeight: sheetHeight, borderRadius: 28, borderWidth: 0.5, borderColor: theme["--color-border"],
          backgroundColor: theme["--color-glass-surface"], paddingHorizontal: 20, paddingVertical: 12 }}>
          <View className="flex-row items-center justify-between">
            <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">{label("Task progress")}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={label("Close")} className="size-11 items-end justify-center" onPress={close}>
              <SymbolView name="chevron.down" size={16} tintColor={theme["--color-foreground-muted"]} />
            </Pressable>
          </View>
          <ScrollView style={{ flexShrink: 1, maxHeight: Math.max(280, height * 0.42) }}>
            {tasks.map((task, index) => (
              <View key={task.sessionId} className="flex-row items-center gap-3 py-3"
                style={{ borderTopWidth: index ? 0.5 : 0, borderTopColor: theme["--color-border-subtle"] }}>
                <View className="flex-1 gap-1">
                  <Text className="font-medium text-foreground">{task.title || label("Lead thread")}</Text>
                  <View className="flex-row items-center gap-2">
                    {task.at !== null ? <>
                      <Text className="text-sm text-foreground-muted tabular-nums">{label("Started at {time}").replace("{time}", clock.format(task.at))}</Text>
                      <View style={{ width: 0.5, height: 12, backgroundColor: theme["--color-border"] }} />
                    </> : null}
                    <Text className="text-sm" style={{ color: accent }}>{roomTaskStatus(task, label)}</Text>
                  </View>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel={`${label("Go to task")} · ${task.title || label("Lead thread")}`}
                  disabled={opening} onPress={() => void openLead(task.sessionId, close)} className="min-h-11 min-w-11 items-end justify-center">
                  <Text className="font-semibold" style={{ color: accent }}>{label("Go to task")}</Text>
                </Pressable>
              </View>
            ))}
          </ScrollView>
        </GlassSurface>
      </View>
    </Modal> : null}
  </>;
}

/**
 * Messages' composer: a + circle, then one glass field whose right end is dictation, with send
 * beside it once the field holds something (dictating more onto a draft stays one tap away, as in
 * ChatGPT's). Its sides narrow when the keyboard comes up, as Messages' do. Dictation writes the
 * heard words into the field as they come; its strip opens under the words inside the field.
 */
function RoomComposer(props: {
  readonly progress: React.ReactNode;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly supportsFiles: boolean;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles: () => Promise<void>;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPasteImages: (uris: ReadonlyArray<string>) => Promise<unknown>;
  readonly onPasteText: (paste: ComposerTextPaste) => Promise<unknown>;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onChange: (text: string) => void;
  readonly onSend: () => Promise<unknown>;
  readonly ownerKey: string | null;
  readonly title: string;
  readonly body: BodyText;
  readonly sendColor: string;
  readonly onHeight: (height: number) => void;
  readonly threadKey: string;
  /** Bumped to bring the keyboard up on the field ("더 고쳐줘", the profile's drawing request). */
  readonly focusRequest: number;
  readonly placeholder: string;
}) {
  const insets = useSafeAreaInsets();
  const [checking, setChecking] = useState(false);
  const sending = useRef(false);
  const submit = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    setChecking(true);
    try { await props.onSend(); } finally { sending.current = false; setChecking(false); }
  }, [props.onSend]);
  // Text changes on every keystroke and dictation partial. Only the field needs them.
  const { text: draft, attachments } = useComposerDraft(props.ownerKey);
  // Where the person put the caret in this room; until then the end. A caret placed in an empty field
  // says nothing about a draft that arrives later (drafts load from storage after the first render),
  // and one past the draft's end belongs to a sent draft: both read as the end. A caret left at 0
  // put dictation in front of a restored draft.
  type Placed = { readonly ownerKey: string | null; readonly start: number; readonly end: number; readonly inEmpty: boolean };
  const [placed, setPlaced] = useState<Placed | null>(null);
  const setSelection = (next: { start: number; end: number }) =>
    setPlaced({ ownerKey: props.ownerKey, start: next.start, end: next.end, inEmpty: draftRef.current.length === 0 });
  const selection = placed !== null && placed.ownerKey === props.ownerKey && placed.end <= draft.length &&
    !(placed.inEmpty && draft.length > 0)
    ? { start: placed.start, end: placed.end }
    : { start: draft.length, end: draft.length };
  const [height, setHeight] = useState(insets.bottom + 56);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dictation = useVoiceInputController({
    dictationThread: { environmentId: props.environmentId, threadId: props.threadId },
    ownerKey: props.ownerKey,
    label: props.title,
    readDraftMessage: () => draftRef.current,
    selection,
    onChangeDraftMessage: props.onChange,
    onChangeSelection: setSelection,
  });
  const presentation = resolveVoiceComposerPresentation(dictation.state);
  const dictating = presentation.statusLabel !== null || dictation.isBusy;
  // Editing a sent message brings its words here: the field opens on them, the cursor at the end.
  const editorRef = useRef<ComposerEditorHandle>(null);
  const editing = useEditedMessageId(props.threadKey);
  useEffect(() => {
    if (editing === null) return;
    const end = draftRef.current.length;
    setSelection({ start: end, end });
    editorRef.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (props.focusRequest === 0) return;
    const end = draftRef.current.length;
    setSelection({ start: end, end });
    editorRef.current?.focus();
  }, [props.focusRequest]);
  const foreground = useUniwindTheme()["--color-foreground"];
  const hasText = draft.trim().length > 0 || attachments.length > 0;
  // Send while dictating, as ChatGPT's: stop, and send once the final text is in the draft.
  const sendAfterDictation = useRef(false);
  const sendWhenDictated = () => {
    sendAfterDictation.current = true;
    void dictation.stop();
  };
  const phase = dictation.state.phase;
  useEffect(() => {
    if (!sendAfterDictation.current || phase === "recording" || phase === "transcribing") return;
    sendAfterDictation.current = false;
    if (phase === "idle") submit();
  }, [phase, draft, submit]);
  const strip = composerStripAttachments(attachments, () => undefined);
  // Above the home indicator as Messages sits; above the keyboard by the same 16 pt as its sides.
  const bottomPadding = Math.max(insets.bottom - 6, 12);
  const keyboard = useReanimatedKeyboardAnimation();
  const sides = useAnimatedStyle(() => {
    const side = interpolate(keyboard.progress.value, [0, 1], [COMPOSER_SIDE, COMPOSER_SIDE_TYPING]);
    return { paddingLeft: side, paddingRight: side };
  });
  const fieldInset = Math.max(0, (COMPOSER_HEIGHT - props.body.lineHeight) / 2);
  return (
    // The screen's keyboard padding moves the list only: an absolute child is placed from the
    // padding box, under the keyboard. The composer rides the keyboard as the thread's does.
    <KeyboardStickyView
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}
      offset={{ closed: 0, opened: bottomPadding - COMPOSER_SIDE_TYPING }}
      onLayout={(event) => {
        setHeight(event.nativeEvent.layout.height);
        props.onHeight(event.nativeEvent.layout.height);
      }}
    >
      <EdgeFade edge="bottom" height={height + 18} solid={0.35} />
      <Animated.View style={[{ paddingBottom: bottomPadding, paddingTop: 8 }, sides]}>
        {props.progress}
        <RoomComposerError threadKey={props.threadKey} />
        <SentMessageEditBanner threadKey={props.threadKey} labels={ROOM_EDIT_LABELS} />
        {strip.length > 0 ? (
          <View className="mb-2 flex-row gap-2" style={{ paddingLeft: COMPOSER_HEIGHT + 12 }}>
            {strip.map((attachment) => (
              <View key={attachment.id}>
                <ComposerAttachmentThumbnail
                  environmentId={props.environmentId}
                  attachment={attachment}
                  size={56}
                  borderRadius={12}
                  onPressPreview={props.onPressPreview}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${copy.remove} ${attachment.name}`}
                  onPress={() => props.onRemoveAttachment(attachment.id)}
                  hitSlop={8}
                  className="absolute -right-1.5 -top-1.5 h-[22px] w-[22px] items-center justify-center rounded-full bg-foreground active:opacity-70"
                >
                  <SymbolView name="xmark" size={10} weight="bold" tintColorClassName="accent-screen" />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
        <View className="flex-row items-end" style={{ gap: 12 }}>
          <GlassSurface chrome="none" style={{ width: COMPOSER_HEIGHT, height: COMPOSER_HEIGHT, borderRadius: COMPOSER_HEIGHT / 2 }}>
            <View className="h-full w-full items-center justify-center">
              <ComposerAttachmentButton supportsFiles={props.supportsFiles} onPickMedia={props.onPickMedia} onPickFiles={props.onPickFiles} />
            </View>
          </GlassSurface>
          <GlassSurface chrome="none" style={{ flex: 1, minHeight: COMPOSER_HEIGHT, borderRadius: COMPOSER_HEIGHT / 2 }}>
            <View style={{ paddingLeft: 16, paddingRight: 4 }}>
              <RubatoComposerField
                ref={editorRef}
                onFocus={() => prefetchColdCacheState(props.environmentId, props.threadId)}
                dictating={dictation.isBusy}
                lineHeight={props.body.lineHeight}
                expand={{ sendLabel: copy.send, canSend: !checking && hasText && !dictation.blocksSubmission, onSend: submit }}
                draftKey={props.ownerKey}
                environmentId={props.environmentId}
                multiline
                value={draft}
                selection={selection}
                onChangeText={props.onChange}
                onSelectionChange={setSelection}
                onPasteImages={(uris) => void props.onPasteImages(uris)}
                onPasteText={(paste) => void props.onPasteText(paste)}
                placeholder={props.placeholder}
                contentInsetVertical={fieldInset}
                textStyle={{ ...props.body, color: foreground }}
                trailing={
                  <View className="flex-row items-center" style={{ height: COMPOSER_HEIGHT, minWidth: 31, marginLeft: 6 }}>
                    {!dictating ? (
                      // The microphone's 44 pt target leans into the gap before send.
                      <View style={hasText ? { marginRight: -4 } : undefined}>
                        <ComposerDictationButton
                          state={dictation.state}
                          statusLabel={presentation.statusLabel}
                          isAvailable={dictation.isAvailable}
                          onStart={dictation.start}
                          onStop={() => void dictation.stop()}
                          onCancel={dictation.cancel}
                        />
                      </View>
                    ) : null}
                    {hasText && !dictating ? (
                      checking ? <ActivityIndicator accessibilityRole="progressbar" /> : <SendButton color={props.sendColor} disabled={dictation.blocksSubmission} onPress={submit} />
                    ) : null}
                  </View>
                }
              />
            </View>
            {dictating ? (
              <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut.duration(140)} style={{ paddingHorizontal: 4, paddingBottom: 2 }}>
                <RubatoDictationStrip
                  state={dictation.state}
                  presentation={presentation}
                  audioLevels={dictation.audioLevels}
                  elapsedSeconds={dictation.elapsedSeconds}
                  onCancel={dictation.cancel}
                  onStop={() => void dictation.stop()}
                  trailing={dictation.state.phase === "error" ? null : (
                    <View style={{ marginHorizontal: 6 }}>
                      <SendButton color={props.sendColor} disabled={dictation.state.phase !== "recording"} onPress={sendWhenDictated} />
                    </View>
                  )}
                />
              </Animated.View>
            ) : null}
          </GlassSurface>
        </View>
      </Animated.View>
    </KeyboardStickyView>
  );
}

/**
 * The room's list, registered with the screen as threads register theirs, with every scroll edge
 * effect off: left to find it on its own, UIKit read the inverted list from the wrong end and
 * blurred the whole room. The room draws its own edges (TopEdge, the composer's fade).
 */
const NO_EDGE_EFFECTS = { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" } as const;
const ROOM_EDIT_LABELS: SentMessageLabels = { edit: copy.edit, copy: copy.copyMessage, editing: copy.editing, cancel: copy.cancel };
function RoomScrollView(props: ComponentProps<typeof ScrollView>) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }} scrollEdgeEffects={NO_EDGE_EFFECTS}>
      <ScrollView {...props} />
    </NativeScrollViewMarker>
  );
}
// FlatList clones the element this returns with its scroll props (inversion, padding, ref), so the
// element must be the component that hands them to the ScrollView, not the marker around it.
function renderRoomScrollView(props: ComponentProps<typeof ScrollView>) {
  return <RoomScrollView {...props} />;
}

/** The room once its thread is known: route params carry environmentId and threadId. */
function RoomBody(props: {
  readonly companion: CompanionEntry | null;
  readonly chatTheme: CompanionChatTheme | null | undefined;
  readonly title: string;
  readonly companionId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** What stands under the header besides it (a first conversation's chips). */
  readonly topInset: number;
  readonly searchOpen: boolean;
  readonly closeSearch: () => void;
  readonly apps: readonly CompanionApp[];
  readonly appsLoaded: boolean;
  readonly appsFailed: boolean;
  readonly appsBaseUrl?: string | null;
  readonly onRetryApps: () => void;
  readonly onOpenApp: (appId: string) => void;
  readonly appsCovered: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const [historyPages, setHistoryPages] = useState(1);
  const history = useSelectedThreadDetailHistory();
  const detailStatus = useSelectedThreadDetailStatus();
  const detailRef = useMemo(
    () => ({ environmentId: props.environmentId, threadId: props.threadId }),
    [props.environmentId, props.threadId],
  );
  const timelineVisibleTurnItems = useTimelineVisibleTurnItems(detailRef);
  const structure = useQuietThreadStructure(detailRef);
  const [feedCache] = useState(createThreadFeedCache);
  const selectedThreadFeed = useMemo(
    () =>
      buildThreadFeed(timelineVisibleTurnItems, {
        attempts: structure?.projection.attempts,
        nodes: structure?.projection.nodes,
        cache: feedCache,
        resolve,
        locale,
      }),
    [timelineVisibleTurnItems, structure?.projection.attempts, structure?.projection.nodes, feedCache, resolve, locale],
  );
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  // A room starts no side chats; its follow-ups steer the companion's work (user item 6b6a88c5).
  const composer = useThreadComposerState({ followUpBehavior: "steer", startSideChat: async () => false });
  const { selectedEnvironmentRuntime } = useThreadSelection();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const scaled = useScaledTextRole("body");
  // Messages' words: the body size, set closer than a thread's.
  const body = useMemo<BodyText>(() => ({ fontSize: scaled.fontSize, lineHeight: Math.round(scaled.fontSize * BUBBLE_LINE_RATIO) }), [scaled.fontSize]);
  const { media, modals, previewOpen } = useRoomMedia({
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: selectedThreadCwd ?? null,
  });
  const supportsFiles = Boolean(selectedEnvironmentRuntime?.serverConfig?.environment.capabilities.fileAttachments);
  const [composerHeight, setComposerHeight] = useState(80);
  const { title } = props;
  const focused = useIsFocused();
  const active = useAppActive();
  const visible = focused && active;
  const [selectedSpan, setSelectedSpan] = useState<{ readonly place: RoomSpanPlace; readonly summary: RoomSpanSummary | null } | null>(null);
  const [activeBubble, selectBubble] = useState<string | null>(null);
  const { tasks, cards, reading, chosen, progressOpen, setProgressOpen, selected, setPresentKey,
    polling, proposals, waking, review, setReviewId } = useRoomSources(
    props.environmentId, props.companionId, visible, previewOpen || selectedSpan !== null || props.appsCovered,
  );
  const proposalReviewOpen = review !== undefined;
  const present = useCallback((key: string) => { Keyboard.dismiss(); setPresentKey(key); }, [setPresentKey]);
  const calls = useRoomCalls(props.environmentId, props.companionId, polling);
  const [focusRequest, setFocusRequest] = useState(0);
  const [placeholder, setPlaceholder] = useState<string>(copy.placeholder);
  const focusComposer = useCallback((text: string | null, hint: string = copy.placeholder) => {
    if (text !== null && composer.composerDraftKey) {
      const draft = getComposerDraftSnapshot(composer.composerDraftKey);
      composer.onChangeDraftMessage(roomPromptText(draft.text, text));
    }
    setPlaceholder(hint);
    setFocusRequest((value) => value + 1);
  }, [composer]);
  // Another screen's request for the field (the profile's "ask it to draw"), taken once.
  const request = useRoomRequest(props.environmentId, props.companionId);
  useEffect(() => {
    if (request === null) return;
    if (!takeRoomRequest(props.environmentId, props.companionId, request.id)) return;
    focusComposer(request.text);
  }, [request, props.environmentId, props.companionId, focusComposer]);
  const proposalLocale = useLocale();
  const proposalCopy = copyFor(proposalLocale);
  const drafts = useRef(new Map<string, ProposalDraft>());
  const [initialDraft, setInitialDraft] = useState<ProposalDraft>();
  const [busyProposal, setBusyProposal] = useState<string | null>(null);
  const onProposal = useCallback(
    (proposal: Proposal, action: "open" | "apply" | "more" | "decline" | "again" | ProposalDecision, reason?: string) => {
      if (action === "open") {
        Keyboard.dismiss();
        setInitialDraft(drafts.current.get(proposal.id));
        setReviewId(proposal.id);
        return;
      }
      if (action === "more") {
        focusComposer(null, proposalCopy.morePlaceholder);
        return;
      }
      if (action === "again") {
        focusComposer(proposalCopy.askAgainText, proposalCopy.placeholder);
        return;
      }
      if (busyProposal !== null) return;
      setBusyProposal(proposal.id);
      const args = [props.environmentId, props.companionId, proposal.id] as const;
      const request = typeof action === "object" ? proposalActions.review(...args, action, proposal.kind === "piece" && Boolean(proposal.items))
        : action === "decline" ? proposalActions.decline(...args, reason) : proposalActions.apply(...args);
      request
        .then(
          ({ proposal: next, feedbackFailed }) => {
            drafts.current.delete(proposal.id);
            if (feedbackFailed) Alert.alert(reviewCopy(proposalLocale).failed);
            if (next?.status !== "stale") setReviewId(current => current === proposal.id ? null : current);
            if (next?.status !== "applied") return;
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            if (proposal.kind === "avatar") forgetCompanionArt({ environmentId: props.environmentId, id: props.companionId });
          },
          (error: unknown) => {
            // The store refreshes a closed or stale proposal. Its footer now owns Ask again.
            if (isClosedProposal(error) || isStaleProposal(error)) return;
            if (isRevisedProposal(error)) Alert.alert(reviewCopy(proposalLocale).changed);
            else Alert.alert(action === "apply" ? proposalCopy.applyFailed : proposalCopy.saveFailed);
          },
        )
        .finally(() => setBusyProposal(null));
    },
    [busyProposal, focusComposer, proposalCopy, proposalLocale, props.environmentId, props.companionId, setReviewId],
  );
  // What the person sent shows the moment they send it, as a thread shows its outbox: a message
  // waits there until the Mac takes it, and a steer into the companion's work until that work
  // reaches it, and only then does the conversation hold it.
  const messages = useMemo<RoomMessageInput[]>(
    () =>
      appendPendingThreadMessages(selectedThreadFeed, selectedThreadFeed, composer.selectedThreadQueuedMessages)
        .flatMap((entry) =>
          entry.type === "message"
            ? [entry.pendingMessage ? { ...entry.message, pending: { attachments: entry.pendingMessage.attachments } } : entry.message]
            : [],
        ),
    [selectedThreadFeed, composer.selectedThreadQueuedMessages],
  );
  const loadThrough = useCallback(async (throughEntryId: string): Promise<LoadThroughOutcome> => {
    const result = await loadEarlier({ environmentId: props.environmentId, input: { threadId: props.threadId, throughEntryId } });
    return result._tag === "Success" ? result.value._tag : "error";
  }, [loadEarlier, props.environmentId, props.threadId]);
  const loadServerPage = useCallback(async (): Promise<LoadThroughOutcome> => {
    const result = await loadEarlier({ environmentId: props.environmentId, input: { threadId: props.threadId } });
    return result._tag === "Success" ? result.value._tag : "error";
  }, [loadEarlier, props.environmentId, props.threadId]);
  const timeline = useRoomTimeline({ environmentId: props.environmentId, threadId: props.threadId, visible: polling, pages: historyPages,
    messages, hasEarlier: history.hasMoreHistory, loading: history.loading, ready: detailStatus === "live", loadThrough });
  // Older servers without a day index retain the original page-based room.
  const after = useMemo(() => timeline.firstAt === undefined ? roomLaunchAfter(messages, historyPages, history.hasMoreHistory)
    : timeline.morePages === null && !history.hasMoreHistory ? undefined : timeline.firstAt - 1,
    [messages, historyPages, history.hasMoreHistory, timeline.firstAt, timeline.morePages]);
  const { launches } = useRoomLaunches(
    props.environmentId, props.companionId, props.threadId,
    polling && (messages.length > 0 || detailStatus === "live"), composer.activeThreadBusy, after, false);
  const allItems = useMemo(() => {
    const shown = after === undefined ? messages : messages.filter((message) => Date.parse(message.createdAt) > after);
    return roomItems(shown, after === undefined ? calls : calls.filter((call) => call.createdAt > after),
      Date.now(), after === undefined ? proposals : proposals.filter((proposal) => proposal.createdAt > after),
      after === undefined ? launches : launches.filter((launch) => launch.at > after),
      after === undefined ? cards : cards.filter((card) => card.updatedAt > after));
  }, [messages, calls, proposals, launches, cards, after]);
  // A reply that arrives while the room is open comes in one bubble after another, as if typed, with
  // the live line until its last bubble is in.
  const [clock, setClock] = useState(() => Date.now());
  const typed = useMemo(() => typedSoFar(allItems, clock), [allItems, clock]);
  const items = typed.shown;
  const findColors = useRoomFindColors();
  // A streaming reply changes items, not the highlight state of a room with no search.
  const noHits = useMemo(() => ({ query: "", colors: findColors, ids: EMPTY_ID_SET, active: null }), [findColors]);
  const hits = useMemo(() => timeline.query ? { query: timeline.query, colors: findColors,
    ids: matchingBubbles(items, timeline.hitIds, timeline.query), active: timeline.selection } : noHits,
    [items, findColors, timeline.query, timeline.hitIds, timeline.selection, noHits]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the clock moves when the next typed bubble is due
  useEffect(() => {
    if (!visible || typed.next === null) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.max(0, typed.next - Date.now()));
    return () => clearTimeout(timer);
  }, [typed.next, visible]);
  const personTurn = companionTyping(items, composer.activeThreadBusy);
  const writing = personTurn || typed.next !== null;
  // Thinking or working: the kind of work the companion's tool does right now and its steps since
  // the person spoke, while the person's turn runs.
  const turnStart = turnStartedAt(items);
  const liveWork = useRoomLiveWork(props.environmentId, props.companionId, polling && personTurn, turnStart);
  const partial = after !== undefined || history.hasMoreHistory;
  const spans = useMemo(() => roomSpans(items, { writing: composer.activeThreadBusy, partial }), [items, composer.activeThreadBusy, partial]);
  const spanSummaries = useRoomSpanSummaries({
    environmentId: props.environmentId,
    companionId: props.companionId,
    boundaries: spans.boundaries,
    after: spans.after,
    working: composer.activeThreadBusy,
    active: polling,
  });
  const spanForRow = useMemo(
    () => roomActivityRows(items, spans.before, spanSummaries),
    [items, spans, spanSummaries],
  );
  const openSpan = useCallback((place: RoomSpanPlace, summary: RoomSpanSummary | null) => {
    Keyboard.dismiss();
    setSelectedSpan({ place, summary });
  }, []);
  const closeSpan = useCallback(() => setSelectedSpan(null), []);
  // What the room showed when it opened stays put; what arrives after moves in. A bubble the list
  // recycles back into view later does not move in again.
  const seen = useRef<Set<string> | null>(null);
  const newestSeenAt = useRef<number>(-Infinity);
  if (seen.current === null && items.length > 0) seen.current = new Set(items.map((item) => item.id));
  useEffect(() => {
    const known = seen.current;
    if (!known) return;
    let received = false;
    for (const item of items) {
      if (known.has(item.id)) continue;
      known.add(item.id);
      if (item.kind === "bubble" && item.side === "companion" && item.at >= newestSeenAt.current) received = true;
    }
    newestSeenAt.current = items.at(-1)?.at ?? -Infinity;
    if (visible && received) hapticReceive();
  }, [items, visible]);
  const threadKey = scopedThreadKey(props.environmentId, props.threadId);
  const editedId = useEditedMessageId(threadKey);
  // While a sent message is edited, it and everything after it go when the edit is sent.
  const dropped = useMemo<ReadonlySet<string>>(() => {
    if (editedId === null) return EMPTY_ID_SET;
    const at = items.findIndex((item) => item.id === editedId);
    return at < 0 ? EMPTY_ID_SET : new Set(items.slice(at).map((item) => item.id));
  }, [items, editedId]);
  const listExtraData = useMemo(
    () => ({ activeBubble, dropped, busyProposal, spanSummaries, spanForRow, apps: props.apps, appsLoaded: props.appsLoaded, appsFailed: props.appsFailed, appsBaseUrl: props.appsBaseUrl }),
    [activeBubble, dropped, busyProposal, spanSummaries, spanForRow, props.apps, props.appsLoaded, props.appsFailed, props.appsBaseUrl],
  );
  const theme = useUniwindTheme();
  const accent = useContext(ChatAccent);
  const primary = theme["--color-primary"];
  const sendColor = useMemo(() => accent?.sendColor ?? sentBubbleColor(String(primary)), [accent, primary]);
  const colors = useMemo(() => roomBubbleColors({
    sent: sendColor, sentText: SENT_FOREGROUND,
    received: theme["--color-grouped-card"], receivedText: theme["--color-foreground"],
  }, props.chatTheme), [sendColor, theme, props.chatTheme]);
  const wallpaper = useContext(ChatWallpaper);
  const [viewport] = useState(roomVisibility);
  const onViewable = useCallback((info: Parameters<typeof timeline.onViewableItemsChanged>[0]) => {
    viewport.update(new Set(info.viewableItems.map(token => token.item.id)));
    timeline.onViewableItemsChanged(info);
  }, [viewport, timeline.onViewableItemsChanged]);
  const listRef = useRef<FlatList<RoomItem>>(null);
  const [atBottom, setAtBottom] = useState(true);
  const canRead = visible && detailStatus === "live" && atBottom && !selected && !selectedSpan && !previewOpen &&
    !(progressOpen && tasks.length) && typed.next === null;
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const reversed = useMemo(() => [...items].reverse(), [items]);
  const historyScroll = useRoomHistoryScroll({
    history,
    ready: detailStatus === "live",
    timeline,
    messages,
    historyPages,
    setHistoryPages,
    loadServerPage,
  });
  const wasAway = useRef(false);
  const collapse = useCallback(() => {
    selectBubble(null);
    wasAway.current = false;
    historyScroll.resetScroll();
    timeline.latest();
    setHistoryPages(1);
  }, [historyScroll.resetScroll, timeline.latest]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // The list is inverted: its end, the newest message, is offset 0.
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    setAtBottom(contentOffset.y <= 2);
    const away = contentOffset.y > 320;
    if (away) wasAway.current = true;
    else if (wasAway.current && contentOffset.y <= 2 && !timeline.destination) collapse();
    setAwayFromEnd((current) => (current === away ? current : away));
    historyScroll.onScroll({
      offsetY: contentOffset.y,
      contentHeight: contentSize.height,
      viewportHeight: layoutMeasurement.height,
    });
  }, [historyScroll.onScroll, timeline.destination, collapse]);
  const toEnd = useCallback(() => {
    collapse();
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [collapse]);
  const send = useCallback(() => {
    hapticSend();
    toEnd();
    setPlaceholder(copy.placeholder);
    return composer.onSendMessage();
  }, [composer, toEnd]);
  // Dragging the room left brings each message's time in from the right, as in Messages; it springs
  // back on release. It lets go at the first move to the right and never starts at the left edge, so
  // the back swipe keeps its own (user b29122dd: with failOffsetX 12 the back swipe stopped working).
  const reveal = useSharedValue(0);
  const { revealWidth, headerBottom } = useContext(RoomMeasures)!;
  const timeDrag = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: -32 })
        .activeOffsetX(-12)
        .failOffsetX(2)
        .failOffsetY([-10, 10])
        .onUpdate((event) => {
          "worklet";
          const pulled = Math.max(0, -event.translationX);
          reveal.set(pulled <= revealWidth ? pulled : revealWidth + (pulled - revealWidth) * 0.2);
        })
        .onFinalize(() => {
          "worklet";
          reveal.set(withSpring(0, ROOM_SPRING));
        }),
    [reveal, revealWidth],
  );
  const headerHeight = headerBottom + props.topInset + (props.searchOpen ? FIND_HEIGHT : 0);
  const dismissIndex = useRef<(() => void) | null>(null);
  const retryJump = useRoomJump(timeline, reversed, listRef, headerHeight, composerHeight);
  const renderRoomItem = useCallback(
    ({ item }: { readonly item: RoomItem }) => {
      const spanPlace = spanForRow.get(item.id);
      return (
        <RoomRow
          onPresent={present}
          active={activeBubble === item.id}
          selectBubble={selectBubble}
          apps={props.apps}
          appsLoaded={props.appsLoaded}
          appsFailed={props.appsFailed}
          appsBaseUrl={props.appsBaseUrl}
          onRetryApps={props.onRetryApps}
          onOpenApp={props.onOpenApp}
          item={item}
          companion={props.companion}
          title={title}
          environmentId={props.environmentId}
          body={body}
          colors={colors}
          media={media}
          fresh={seen.current !== null && !seen.current.has(item.id) && item.at >= newestSeenAt.current}
          threadKey={threadKey}
          dropped={dropped.has(item.id)}
          reveal={reveal}
          busyProposal={item.kind === "proposal" ? busyProposal : null}
          onProposal={item.kind === "proposal" ? onProposal : undefined}
          spanPlace={spanPlace}
          spanSummary={spanPlace ? spanSummaries[spanPlace.index] : undefined}
          onOpenSpan={openSpan}
        />
      );
    },
    [present, activeBubble, props.apps, props.appsLoaded, props.appsFailed, props.appsBaseUrl, props.onRetryApps, props.onOpenApp, body, busyProposal, colors, dropped, media, onProposal, openSpan, props.companion, props.environmentId, reveal, spanForRow, spanSummaries, threadKey, title],
  );
  return (
    <View style={{ flex: 1 }} onTouchStart={() => selectBubble(null)}>
      <RoomReadReceipt
        environmentId={props.environmentId}
        companionId={props.companionId}
        state={reading}
        active={canRead}
        covered={proposalReviewOpen || props.appsCovered}
        items={items}
      />
      <GestureDetector gesture={timeDrag}>
        <View style={{ flex: 1 }}>
          {wallpaper && <RoomArtwork artwork={wallpaper} baseUrl={props.appsBaseUrl} opacity={0.46} />}
          <RoomViewport value={viewport}><RoomHits value={hits}>
          <TableParentPanContext value={timeDrag}>
          {/* Inverted: the header component sits at the bottom, the footer at the top. */}
          <Animated.FlatList
            ref={listRef}
            inverted
            windowSize={9}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onScroll={onScroll}
            onEndReached={historyScroll.onEndReached}
            onEndReachedThreshold={0.5}
            onContentSizeChange={historyScroll.onContentSizeChange}
            onTouchStart={() => dismissIndex.current?.()}
            onScrollBeginDrag={() => { selectBubble(null); dismissIndex.current?.(); timeline.startScroll(); historyScroll.onScrollBeginDrag(); }}
            onViewableItemsChanged={onViewable}
            onScrollToIndexFailed={retryJump}
            scrollEventThrottle={32}
            data={reversed}
            extraData={listExtraData}
            keyExtractor={roomItemKey}
            renderItem={renderRoomItem}
            ListEmptyComponent={companionWelcome(props.companionId, null, waking, items.length).waking && !writing ? (
              <Text accessibilityRole="text" className="py-8 text-center text-sm text-foreground-muted">{copy.waking}</Text>
            ) : undefined}
            ListHeaderComponent={
              <View style={{ paddingBottom: composerHeight + 8 }}>
                {writing ? (
                  <CompanionLiveStatus work={liveWork} startedAt={turnStart}>
                    <RoomSpanLine place={spans.tail} summary={spanSummaries[spans.tail.index]} onOpen={openSpan} />
                  </CompanionLiveStatus>
                ) : (
                  <RoomSpanLine place={spans.tail} summary={spanSummaries[spans.tail.index]} onOpen={openSpan} />
                )}
              </View>
            }
            ListFooterComponent={
              <View style={{ paddingBottom: headerHeight + 10 }}>
                {after === undefined && !history.hasMoreHistory && !history.error ? null : (
                  <Pressable accessibilityRole="button" className="min-h-11 items-center justify-center"
                    disabled={historyScroll.loading}
                    onPress={historyScroll.onPressEarlier}>
                    <Text className="text-sm" style={{ color: accent?.tint ?? primary }}>{historyScroll.loading ? gt`Loading…` :
                      history.error ? gt`Try again` : gt`Load earlier messages`}</Text>
                  </Pressable>
                )}
              </View>
            }
            contentContainerStyle={ROOM_LIST_CONTENT_STYLE}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            renderScrollComponent={renderRoomScrollView}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
          />
          </TableParentPanContext>
          <RoomRail ref={dismissIndex} timeline={timeline} top={headerHeight + 8} bottom={composerHeight + 8} reveal={reveal} />
          </RoomHits></RoomViewport>
          {/* Anchor to the keyboard-resized list, not the room's outer padding box. */}
          {awayFromEnd ? (
            <Animated.View
              entering={ZoomIn.springify().damping(ROOM_SPRING.damping).stiffness(ROOM_SPRING.stiffness)}
              exiting={ZoomOut.duration(160)}
              pointerEvents="box-none"
              style={{ position: "absolute", alignSelf: "center", bottom: composerHeight + 10 }}
            >
              <GlassSurface chrome="none" style={{ width: 40, height: 40, borderRadius: 20 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={copy.toLatest} onPressIn={toEnd} className="h-full w-full items-center justify-center">
                  <SymbolView name={{ ios: "chevron.down", android: "keyboard_arrow_down" }} size={15} weight="semibold" tintColorClassName="accent-icon" />
                </Pressable>
              </GlassSurface>
            </Animated.View>
          ) : null}
        </View>
      </GestureDetector>
      {props.searchOpen ? <RoomFind timeline={timeline} top={headerBottom + props.topInset} close={props.closeSearch} /> : null}
      <RoomComposer
        progress={tasks.length ? <RoomProgress tasks={tasks} environmentId={props.environmentId} open={progressOpen} setOpen={setProgressOpen} /> : null}
        environmentId={props.environmentId}
        threadId={props.threadId}
        supportsFiles={supportsFiles}
        onPickMedia={composer.onPickDraftMedia}
        onPickFiles={composer.onPickDraftFiles}
        onRemoveAttachment={composer.onRemoveDraftImage}
        onPasteImages={composer.onNativePasteImages}
        onPasteText={composer.onNativePasteText}
        onPressPreview={media.onPressPreview}
        onChange={composer.onChangeDraftMessage}
        onSend={send}
        ownerKey={composer.composerDraftKey ?? null}
        title={title}
        body={body}
        sendColor={sendColor}
        onHeight={setComposerHeight}
        threadKey={threadKey}
        focusRequest={focusRequest}
        placeholder={placeholder}
      />
      {modals}
      {proposalReviewOpen ? (
        <ProposalReview key={review.id} proposal={review} name={title} busy={busyProposal !== null}
          initialDraft={initialDraft} onDraft={draft => drafts.current.set(review.id, draft)}
          onClose={() => setReviewId(null)} onDecide={decision => onProposal(review, decision)}
          onAskAgain={() => onProposal(review, "again")} />
      ) : null}
      {selected ? <RoomPresentation key={selected.key} environmentId={props.environmentId} companionId={props.companionId}
        card={selected} onClose={() => setPresentKey(null)} onChosen={chosen} /> : null}
      <RoomInnerSheet
        visible={visible}
        environmentId={props.environmentId}
        companionId={props.companionId}
        selected={selectedSpan}
        onClose={closeSpan}
      />
    </View>
  );
}

// The iPhone route goes to the window bottom: overlap is the current keyboard height.
// Follow actual movement, not the final height iOS announces at willShow. One handler
// replaces the generic avoiding view's separate measurement and translation handlers.
function IosRoomFrame({ children }: React.PropsWithChildren) {
  const height = useSharedValue(KeyboardController.isVisible() ? KeyboardController.state().height : 0);
  const follow = (event: { height: number }) => {
    "worklet";
    height.value = Math.max(0, event.height);
  };
  useKeyboardHandler({ onMove: follow, onInteractive: follow, onEnd: follow }, [height]);
  const padding = useAnimatedStyle(() => ({ paddingBottom: height.value }));
  return <Animated.View className="flex-1 bg-screen" style={padding}>{children}</Animated.View>;
}

function OtherRoomFrame({ children }: React.PropsWithChildren) {
  return <KeyboardAvoidingView behavior="padding" className="flex-1 bg-screen">{children}</KeyboardAvoidingView>;
}
const RoomFrame = Platform.OS === "ios" ? IosRoomFrame : OtherRoomFrame;

type RoomActions = {
  readonly gutter: number;
  readonly environmentId: string | undefined;
  readonly threadId: string | undefined;
  readonly onWork: () => void;
  readonly onSearch: () => void;
  readonly onCall: () => void;
  readonly callLabel: string;
};

// Android hides the native stack bar. Its placed Toolbar is a no-op.
function AndroidRoomActions({ environmentId, threadId, onWork, onSearch, onCall, callLabel }: RoomActions) {
  const gt = useGT();
  const navigation = useNavigation();
  const theme = useUniwindTheme();
  const sidebar = useSidebarToggle();
  const leading = navigation.canGoBack() ? null : sidebar;
  const { actionsTop } = useContext(RoomMeasures)!;
  const button = { width: HEADER_BUTTON, height: HEADER_BUTTON };
  return (
    <View pointerEvents="box-none" className="absolute flex-row justify-between"
      style={{ top: actionsTop, left: ROOM_SIDE, right: ROOM_SIDE }}>
      <GlassSurface chrome="none" style={{ borderRadius: HEADER_BUTTON / 2, flexDirection: "row" }}>
        <Pressable style={button} className="items-center justify-center active:opacity-60"
          accessibilityRole="button" accessibilityLabel={leading?.accessibilityLabel ?? gt`Back`}
          onPress={leading?.onPress ?? (() => navigation.goBack())}>
          <SymbolView name={leading?.icon ?? "chevron.left"} size={24} tintColorClassName="accent-foreground" />
        </Pressable>
      </GlassSurface>
      <GlassSurface chrome="none" style={{ borderRadius: HEADER_BUTTON / 2, flexDirection: "row" }}>
        {environmentId && threadId ? <Pressable style={button} className="items-center justify-center active:opacity-60"
          accessibilityRole="button" accessibilityLabel={copy.searchRoom} onPress={onSearch}>
          <IconSearch size={21} color={theme["--color-foreground"]} />
        </Pressable> : null}
        <Pressable style={button} className="items-center justify-center active:opacity-60"
          accessibilityRole="button" accessibilityLabel={callLabel} onPress={onCall}>
          <IconPhoneFilled size={21} color={theme["--color-foreground"]} />
        </Pressable>
        {environmentId && threadId ? (
          <RubatoContextRingButton size={HEADER_BUTTON} environmentId={environmentId} threadId={threadId}
            accessibilityLabel={gt`Work`} onPress={onWork} />
        ) : null}
      </GlassSurface>
    </View>
  );
}

function IosRoomActions({ environmentId, threadId, onWork, onSearch, onCall, callLabel, gutter }: RoomActions) {
  const gt = useGT();
  const navigation = useNavigation();
  const sidebar = useSidebarToggle();
  const leading = navigation.canGoBack() ? null : sidebar;
  const ring = useRubatoContextRingIcon({ environmentId, threadId, accessibilityLabel: gt`Work` });
  return (
    <>
      <Toolbar placement="left">
        {gutter > 0 ? <Toolbar.Spacer width={gutter} /> : null}
        {leading || (gutter > 0 && navigation.canGoBack()) ? (
          <Toolbar.Button icon={leading?.icon ?? "chevron.left"} accessibilityLabel={leading?.accessibilityLabel ?? gt`Back`}
            onPress={leading?.onPress ?? (() => navigation.goBack())} />
        ) : null}
      </Toolbar>
      <Toolbar placement="right">
        {gutter > 0 ? <Toolbar.Spacer width={gutter} /> : null}
        {/* The V5 stack forwards the first trailing item to UIKit's rightmost position. */}
        {environmentId && threadId ? (
          <Toolbar.Button icon={ring.icon} accessibilityLabel={ring.accessibilityLabel} onPress={onWork} />
        ) : null}
        <Toolbar.Button accessibilityLabel={callLabel} icon="phone.fill" onPress={onCall} />
        {environmentId && threadId ? <Toolbar.Button accessibilityLabel={copy.searchRoom} icon="magnifyingglass" onPress={onSearch} /> : null}
      </Toolbar>
    </>
  );
}
const RoomActions = Platform.OS === "android" ? AndroidRoomActions : IosRoomActions;

function RoomHomeHeader({ gutter, onChat, actions }: {
  gutter: number;
  onChat: () => void;
  actions: { title: string; id: string; run: () => void }[];
}) {
  const t = useAppsCopy();
  const { headerTop, roomTop } = useContext(RoomMeasures)!;
  if (Platform.OS === "ios") return (
    <>
      <TopEdge height={roomTop - 12} />
      <Toolbar placement="left">
        {gutter > 0 ? <Toolbar.Spacer width={gutter} /> : null}
        <Toolbar.Button icon="chevron.left" accessibilityLabel={t("tabChat")} onPress={onChat} />
      </Toolbar>
      <Toolbar placement="right">
        {actions.length && gutter > 0 ? <Toolbar.Spacer width={gutter} /> : null}
        {actions.length ? (
          <Toolbar.Menu icon="ellipsis" accessibilityLabel={t("more")}>
            {actions.map(({ id, title, run }) => <Toolbar.MenuAction key={id} onPress={run}>{title}</Toolbar.MenuAction>)}
          </Toolbar.Menu>
        ) : null}
      </Toolbar>
    </>
  );
  return (
    <>
      <TopEdge height={roomTop - 12} />
      <View className="absolute flex-row items-center" style={{ top: headerTop, left: ROOM_SIDE, right: ROOM_SIDE }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("tabChat")} onPress={onChat} className="size-11 items-center justify-center">
          <SymbolView name="chevron.left" size={22} tintColorClassName="accent-foreground" />
        </Pressable>
        <Text accessibilityRole="header" className="flex-1 text-center text-lg font-semibold text-foreground">{t("room")}</Text>
        {actions.length ? (
          <MenuView actions={actions.map(({ id, title }) => ({ id, title }))}
            onPressAction={({ nativeEvent }) => actions.find((a) => a.id === nativeEvent.event)?.run()}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("more")} className="size-11 items-center justify-center">
              <SymbolView name="ellipsis" size={21} tintColorClassName="accent-foreground" />
            </Pressable>
          </MenuView>
        ) : <View className="size-11" />}
      </View>
    </>
  );
}

export function CompanionRoomScreen(_props: StaticScreenProps<CompanionRoomParams>) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const [paneWidth, setPaneWidth] = useState(0);
  const [timeWidth, setTimeWidth] = useState(0);
  const column = mobileColumn("conversation", paneWidth || width, insets);
  // UIKit's screen inset counts its own stack bar; only the transparent bar overlays the room.
  const top =
    Platform.OS === "android"
      ? insets.top
      : NATIVE_LIQUID_GLASS_SUPPORTED
        ? (initialWindowMetrics?.insets.top ?? insets.top)
        : 0;
  const measures = useMemo(
    () => ({
      ...roomLayout(column.width, fontScale, top, Platform.OS === "android"),
      revealWidth: timeRevealWidth(fontScale, timeWidth),
    }),
    [column.width, fontScale, top, timeWidth],
  );
  return (
    <View
      className="flex-1 bg-screen"
      onLayout={(event) => setPaneWidth(event.nativeEvent.layout.width)}
      style={{ paddingLeft: column.left, paddingRight: column.right }}
    >
      <Text
        accessible={false}
        importantForAccessibility="no"
        pointerEvents="none"
        className="absolute opacity-0 tabular-nums"
        style={rowTimeStyle}
        onLayout={(event) => setTimeWidth(event.nativeEvent.layout.width)}
      >
        {timeSample}
      </Text>
      <RoomMeasures value={measures}>
        <RoomContent gutter={column.gutter} />
      </RoomMeasures>
    </View>
  );
}

function RoomContent({ gutter }: { readonly gutter: number }) {
  const measures = useContext(RoomMeasures)!;
  const insets = useSafeAreaInsets();
  const appsCopy = useAppsCopy();
  const route = useRoute<RouteProp<Record<string, CompanionRoomParams>>>();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const appActive = useAppActive();
  const { companionId, environmentId, threadId } = route.params;
  const { companion, loaded } = useCompanion(companionId, environmentId);
  // A room opened by name (a call, a link) learns its Mac and thread once the list knows them.
  useEffect(() => {
    if (!companion?.threadId) return;
    if (companion.threadId === threadId && companion.environmentId === environmentId) return;
    navigation.setParams({
      environmentId: companion.environmentId,
      threadId: companion.threadId,
    } as never);
  }, [companion?.threadId, companion?.environmentId, threadId, environmentId, navigation]);
  const title = companionDisplayName(companionId, companion?.title, useLocale());
  const openProfile = useCallback(() => {
    const env = companion?.environmentId ?? environmentId;
    if (!env) return;
    navigation.dispatch(
      CommonActions.navigate("CompanionProfile", { companionId, environmentId: env }),
    );
  }, [navigation, companion?.environmentId, environmentId, companionId]);
  const { onboarding } = companionWelcome(companionId, companion?.onboarding);
  const [chipsHeight, setChipsHeight] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [view, setView] = useState<boolean>();
  const [openAppId, setOpenAppId] = useState<string | null>(null);
  const miniApps = useRoomApps(
    environmentId ? (environmentId as EnvironmentId) : null,
    companionId,
    focused && appActive,
  );
  const roomKey = environmentId ? `${environmentId}:${companionId}` : null;
  useEffect(() => {
    setView(undefined);
    setOpenAppId(null);
  }, [roomKey]);
  const { layout } = miniApps;
  const chatTheme = layout?.chatTheme;
  const surface = useUniwindTheme()["--color-screen"];
  const accent = useMemo(() => roomChatAccent(chatTheme?.accent, surface), [chatTheme?.accent, surface]);
  const wallpaper = useMemo(() => {
    const art = roomArtwork(chatTheme?.wallpaper, chatTheme?.wallpaperUrl);
    return art.backgroundUrl || art.backgroundImage || art.backgroundColor ? art : null;
  }, [chatTheme?.wallpaper, chatTheme?.wallpaperUrl]);
  useEffect(() => {
    if (layout) setView((prev) => prev ?? layout.defaultView === "room");
  }, [layout]);
  const inRoom = view ?? layout?.defaultView === "room";
  const statusRef = useMemo(() => inRoom && environmentId && threadId
    ? { environmentId: environmentId as EnvironmentId, threadId: threadId as ThreadId }
    : null, [inRoom, environmentId, threadId]);
  const roomStatus = useQuietThreadShellSelector(statusRef, thread => {
    if (!thread || thread.connectionPhase === "connecting" || thread.connectionPhase === "reconnecting") return "connecting";
    if (thread.connectionPhase === "offline" || thread.connectionPhase === "error" || thread.connectionPhase === "unsupported") return "disconnected";
    return threadFollowsConnection(thread) ? "working" : "idle";
  });
  const select = useCallback((room: boolean) => {
    Keyboard.dismiss();
    setSearchOpen(false);
    setView(room);
  }, []);
  useEffect(() => {
    if (!focused || !inRoom || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { select(false); return true; });
    return () => sub.remove();
  }, [focused, inRoom, select]);
  const openTool = useCallback((id: string) => {
    Keyboard.dismiss();
    setOpenAppId(id);
  }, []);
  const openApp = miniApps.apps.find((a) => a.id === openAppId);
  const custom = miniApps.apps.find((a) => a.id === layout?.shellAppId);
  const openAppFromSdk = useCallback(
    ({ appId }: CompanionAppOpenParams) => {
      if (!miniApps.apps.some((a) => a.id === appId)) return false;
      openTool(appId);
      return true;
    },
    [miniApps.apps, openTool],
  );
  const handleTweak = useCallback(
    (draftText: string) => {
      if (!environmentId) return;
      select(false);
      requestRoomComposer(environmentId, companionId, draftText);
    },
    [environmentId, companionId, select],
  );
  const topInset = onboarding && !inRoom ? chipsHeight : 0;
  const options = useMemo(
    () => ({
      title: inRoom ? appsCopy("room") : "",
      // setOptions merges across split-view resizes: explicitly restore the native Back button.
      headerBackVisible: !inRoom && gutter === 0,
      headerBackButtonDisplayMode: "minimal" as const,
      unstable_navigationItemStyle: "navigator" as const,
      // UIKit's scroll edge reads the inverted list from the wrong end and blurs the whole room;
      // the room draws its own edge (TopEdge).
      scrollEdgeEffects: NO_EDGE_EFFECTS,
    }),
    [appsCopy, inRoom, gutter],
  );
  const callable = companion?.callable ?? null;
  const call = useCallback(() => {
    if (!callable?.ready || !environmentId) {
      Alert.alert(copy.cannotCall, callable?.reason ?? undefined);
      return;
    }
    void callActions.dial(environmentId as EnvironmentId, companionId, title);
  }, [callable, environmentId, companionId, title]);
  const openWork = () => {
    if (!environmentId || !threadId) return;
    Keyboard.dismiss();
    navigation.dispatch(openSessionActivity({ environmentId, threadId, companionId }));
  };
  const openSearch = () => setSearchOpen(true);
  const viewer = {
    companionId,
    environmentId: environmentId as EnvironmentId,
    onOpenApp: openAppFromSdk,
    onRoomChanged: miniApps.refresh,
    onClose: () => setOpenAppId(null),
    onTweak: handleTweak,
    onPin: (app: CompanionApp, pinned: boolean) => miniApps.pin(app.id, pinned),
    onStop: (app: CompanionApp) => miniApps.stop(app.id),
    onRestart: (app: CompanionApp) => miniApps.restart(app.id),
    onRemove: (app: CompanionApp) => miniApps.remove(app.id),
  };
  const undo = (reset: boolean) =>
    void miniApps
      .change("undo_shell", { reset })
      .catch(() => Alert.alert(appsCopy("updateFailed")));
  return (
    <ChatAccent value={accent}><ChatWallpaper value={wallpaper}><RoomFrame>
      <NativeStackScreenOptions options={options} optionsVersion={[options.title, inRoom, gutter]} />
      {environmentId && threadId ? (
        inRoom ? (
          custom ? (
            <RoomAppViewer
              {...viewer}
              key={`${roomKey}:shell:${custom.id}`}
              presentation="inline"
              app={custom}
              topInset={measures.roomTop}
              bottomInset={insets.bottom}
            />
          ) : (
            <RoomAppsGrid
              key={roomKey}
              Dock={RoomDock}
              shell={miniApps}
              onOpen={openTool}
              onChat={() => select(false)}
              onTweak={handleTweak}
              top={measures.roomTop}
              system={{
                title,
                status: roomStatus,
                active: focused && appActive && !openApp,
              }}
            />
          )
        ) : (
          <RoomBody
            key={`${environmentId}:${threadId}`}
            companion={companion}
            chatTheme={chatTheme}
            title={title}
            companionId={companionId}
            environmentId={environmentId as EnvironmentId}
            threadId={threadId as ThreadId}
            topInset={topInset}
            searchOpen={searchOpen}
            closeSearch={() => setSearchOpen(false)}
            apps={miniApps.apps.length > 0 ? miniApps.apps : EMPTY_APPS}
            appsLoaded={miniApps.loaded}
            appsFailed={miniApps.failed}
            appsBaseUrl={miniApps.baseUrl}
            onRetryApps={miniApps.refresh}
            onOpenApp={openTool}
            appsCovered={!!openApp}
          />
        )
      ) : onboarding ? (
        // A new companion: the Mac is opening its first conversation, which takes a few seconds.
        <LoadingScreen message={copy.waking} />
      ) : loaded && companion && !companion.threadId ? (
        <View className="flex-1 justify-center">
          <EmptyState variant="plain" title={copy.roomMissing} detail={copy.roomMissingDetail} />
        </View>
      ) : (
        <LoadingScreen message={copy.roomLoading} />
      )}
      {inRoom ? (
        <RoomHomeHeader gutter={gutter} onChat={() => select(false)} actions={roomHomeActions(layout, appsCopy, undo)} />
      ) : (
        <>
          <RoomHeader companion={companion} title={title} onProfile={openProfile} below={topInset} />
          <RoomPortal portal={layout?.portal} baseUrl={miniApps.baseUrl} title={title} onRoom={() => select(true)} />
          <RoomActions environmentId={environmentId} threadId={threadId} gutter={gutter}
            onWork={openWork} onSearch={openSearch}
            callLabel={callable?.ready ? copy.call : copy.cannotCall} onCall={call} />
        </>
      )}
      {onboarding && !inRoom ? (
        <View
          style={{ position: "absolute", top: measures.headerBottom, left: 0, right: 0 }}
          onLayout={(event) => setChipsHeight(event.nativeEvent.layout.height)}
        >
          <OnboardingChips onboarding={onboarding} />
        </View>
      ) : null}
      {openApp && environmentId && (
        <RoomAppViewer
          {...viewer}
          app={openApp}
          key={`${roomKey}:${openApp.id}`}
          docked={layout?.dock.includes(openApp.id) ?? false}
          onShell={async () => {
            await miniApps.change("set_room", { shellAppId: openApp.id });
            select(true);
          }}
        />
      )}
    </RoomFrame></ChatWallpaper></ChatAccent>
  );
}
