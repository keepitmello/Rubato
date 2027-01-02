// Companion rooms and calls in the Rubato iPhone app (intent rubato-ios-app). The screens and the
// call store are new files under features/companions; the native module under modules/rubato-call
// reports VoIP pushes to CallKit. The shell mounts them (rubato-shell/companionSurface.tsx); the
// only upstream edit exports the thread feed's attachment renderers for the room.
//
//   phone ── /rubato/companion ──▶ Mac   companions, room thread, picture, create, set-avatar,
//                                        proposals / apply-proposal / decline-proposal
//   phone ── /rubato/companion-room/model ──▶ Mac   the companion profile's model picker
//   phone ── /rubato/call ──▶ Mac        dial, answer, decline, hangup, live, calls
//   phone ── wss (tailnet :7443) ──▶ LiveKit on the Mac (call-agent remote.mjs)
//   relay ── VoIP push ──▶ RubatoCallCenter.swift ──▶ CallKit ──▶ callStore.ts
//
// Every request to a Rubato route carries the headers rubatoHttp.ts gets from
// client-runtime's state/rubatoEnvironmentHttp.ts (an overlay of ours): the bearer of an older
// pairing, or upstream's DPoP-bound token with a proof per request. Its one upstream hook is the
// package export below (one anchor per bump).
const companions = 'apps/mobile/src/features/companions';
const callModule = 'apps/mobile/modules/rubato-call';

export const mobileCompanionOverlays = [
  `${companions}/index.ts`,
  `${companions}/copy.ts`,
  `${companions}/rubatoHttp.ts`,
  `${companions}/companionNames.ts`,
  `${companions}/companionNotification.ts`,
  `${companions}/companionNotification.test.ts`,
  `${companions}/CompanionNamesSettingsScreen.tsx`,
  `${companions}/companionModel.ts`,
  `${companions}/companionModel.test.ts`,
  `${companions}/profileLines.ts`,
  `${companions}/profileLines.test.ts`,
  `${companions}/onboardingModel.ts`,
  `${companions}/onboardingModel.test.ts`,
  `${companions}/proposalModel.ts`,
  `${companions}/proposalModel.test.ts`,
  `${companions}/proposalsStore.ts`,
  `${companions}/pictureModel.ts`,
  `${companions}/pictureModel.test.ts`,
  `${companions}/avatarPicture.ts`,
  `${companions}/roomRequests.ts`,
  `${companions}/OnboardingChips.tsx`,
  `${companions}/ProposalCard.tsx`,
  `${companions}/ProposalCard.test.tsx`,
  `${companions}/CompanionProfileScreen.tsx`,
  `${companions}/RoomPicturesScreen.tsx`,
  `${companions}/RoomPicturesScreen.test.tsx`,
  `${companions}/AvatarCropScreen.tsx`,
  `${companions}/companionsStore.ts`,
  `${companions}/companionsStore.visibility.test.ts`,
  `${companions}/callAudioGate.ts`,
  `${companions}/callAudioGate.test.ts`,
  `${companions}/callStore.ts`,
  `${companions}/callTypes.ts`,
  `${companions}/ringCheck.ts`,
  `${companions}/ringCheck.test.ts`,
  `${companions}/roomMedia.tsx`,
  `${companions}/RoomTimeline.tsx`,
  `${companions}/RoomTimeline.test.tsx`,
  `${companions}/useRoomTimeline.ts`,
  `${companions}/roomTimelineModel.ts`,
  `${companions}/roomTimelineModel.test.ts`,
  `${companions}/roomModel.ts`,
  `${companions}/roomModel.test.ts`,
  // The profile sheet's model picker: what it offers and how the selection is applied.
  `${companions}/roomModelChoice.ts`,
  `${companions}/roomModelChoice.test.ts`,
  `${companions}/roomModelMenu.test.tsx`,
  `${companions}/roomColors.ts`,
  `${companions}/roomColors.test.ts`,
  `${companions}/roomLayout.ts`,
  `${companions}/roomLayout.test.ts`,
  `${companions}/roomInner.ts`,
  `${companions}/roomInner.test.ts`,
  `${companions}/roomActivityRows.test.ts`,
  `${companions}/RoomInnerSheet.tsx`,
  `${companions}/roomLive.ts`,
  `${companions}/roomLaunches.ts`,
  `${companions}/roomDelivery.ts`,
  `${companions}/RoomPresentation.tsx`,
  `${companions}/roomDelivery.test.tsx`,
  `${companions}/RoomApps.tsx`,
  `${companions}/RoomApps.test.tsx`,
  `${companions}/RoomLaunchCard.tsx`,
  `${companions}/RoomLeadsSheet.tsx`,
  `${companions}/RoomLeadsSheet.test.tsx`,
  `${companions}/CompanionThreadBar.tsx`,
  `${companions}/SessionActivityScreen.tsx`,
  `${companions}/AgentModelMark.tsx`,
  `${companions}/AgentConversationScreen.tsx`,
  `${companions}/AgentConversationScreen.test.tsx`,
  `${companions}/agentHierarchyMenu.ts`,
  `${companions}/AgentModelSheet.tsx`,
  `${companions}/sessionActivity.ts`,
  `${companions}/sessionModelLabel.ts`,
  `${companions}/sessionModelLabel.test.ts`,
  `${companions}/sessionActivityNavigation.ts`,
  `${companions}/sessionActivityNavigation.test.ts`,
  `${companions}/roomLeadsModel.ts`,
  `${companions}/roomLeadsModel.test.ts`,
  `${companions}/roomPoll.ts`,
  `${companions}/roomPoll.test.ts`,
  `${companions}/roomThread.ts`,
  `${companions}/listPreview.ts`,
  `${companions}/listPreview.test.ts`,
  `${companions}/BubbleAttachments.tsx`,
  `${companions}/BubbleMarkdown.tsx`,
  `${companions}/BubbleFiles.tsx`,
  `${companions}/RoomMotion.tsx`,
  `${companions}/CompanionAvatar.tsx`,
  `${companions}/companionAvatarDisplay.ts`,
  `${companions}/companionAvatarDisplay.test.ts`,
  `${companions}/mascotSvg.ts`,
  `${companions}/EdgeFade.tsx`,
  `${companions}/CallCard.tsx`,
  `${companions}/CallScreen.tsx`,
  `${companions}/CallScreen.test.tsx`,
  `${companions}/callStore.test.ts`,
  `${companions}/CallTranscriptScreen.tsx`,
  `${companions}/CallTranscriptScreen.test.tsx`,
  `${companions}/CompanionListScreen.tsx`,
  `${companions}/useCreateCompanion.ts`,
  `${companions}/useCreateCompanion.test.ts`,
  `${companions}/CompanionRoomScreen.tsx`,
  `${companions}/RubatoCallHost.tsx`,
  `${companions}/RubatoCallHost.test.tsx`,
  `${callModule}/index.ts`,
  `${callModule}/expo-module.config.json`,
  `${callModule}/ios/RubatoCall.podspec`,
  `${callModule}/ios/RubatoCallAppDelegateSubscriber.swift`,
  `${callModule}/ios/CompanionIdentity.swift`,
  `${callModule}/ios/RubatoCallCenter.swift`,
  `${callModule}/ios/RubatoCallModule.swift`,
  `${callModule}/android/build.gradle`,
  `${callModule}/android/src/main/AndroidManifest.xml`,
  `${callModule}/android/src/main/java/expo/modules/rubatocall/RubatoCallForegroundService.kt`,
  `${callModule}/android/src/main/java/expo/modules/rubatocall/RubatoAndroidCallModule.kt`,
  'apps/mobile/targets/notification-service/NotificationService.swift',
  'apps/mobile/targets/notification-service/Assets.xcassets/Contents.json',
  'apps/mobile/targets/notification-service/Assets.xcassets/roo-notification.imageset/Contents.json',
  'apps/mobile/targets/notification-service/Assets.xcassets/roo-notification.imageset/roo-notification.png',
  'apps/mobile/targets/notification-service/Assets.xcassets/segno-notification.imageset/Contents.json',
  'apps/mobile/targets/notification-service/Assets.xcassets/segno-notification.imageset/segno-notification.png',
  'packages/client-runtime/src/state/rubatoEnvironmentHttp.ts',
  'packages/client-runtime/src/state/rubatoEnvironmentHttp.test.ts',
];

// The room draws attachments with the thread feed's own renderers, which the feed keeps private.
const exported = (declaration) => [declaration, `export ${declaration}`, 'replace'];

export const mobileCompanionEdits = {
  'apps/mobile/src/Stack.tsx': [
    ['import { isDraftThreadRoute } from "./features/threads/thread-route-state";\n',
      'import { SessionActivityScreen } from "./features/companions/SessionActivityScreen";\nimport { AgentConversationScreen } from "./features/companions/AgentConversationScreen";\n'],
    ['    ThreadTerminal: createNativeStackScreen({\n',
      '    RubatoSessionActivity: createNativeStackScreen({\n      screen: SessionActivityScreen,\n      options: sheetRoute({ detent: 0.5, androidMaxDetent: 0.9 }),\n    }),\n    RubatoAgentConversation: createNativeStackScreen({\n      screen: AgentConversationScreen,\n      options: pageRoute(),\n    }),\n'],
  ],
  'apps/mobile/src/features/threads/ThreadHeader.tsx': [
    ['import { useGT, useMessages } from "gt-react-native";\n',
      'import { Keyboard, Platform } from "react-native";\nimport { useNavigation } from "@react-navigation/native";\nimport { Toolbar } from "../../components/ui/Toolbar";\nimport { openSessionActivity } from "../companions/sessionActivityNavigation";\nimport { buildWorkFlowMenu, navigateToHierarchyNode } from "../companions/agentHierarchyMenu";\nimport { agentInProgress, useSessionActivity } from "../companions/sessionActivity";\nimport { phoneLocale } from "../companions/copy";\nimport { rubatoCacheIsCold } from "../rubato-cache/coldCacheGuard";\nimport { RubatoContextRingButton, useRubatoContextRingIcon } from "../rubato-cache/RubatoContextRingButton";\n'],
    ['  const menus = [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null);\n',
      `  const navigation = useNavigation();
  const { threadId } = props.gitControls;
  const showActivity = !props.draft && Boolean(environmentId && threadId);
  const activity = useSessionActivity(showActivity ? environmentId : undefined, showActivity ? threadId : undefined, props.cwd);
  const source = { environmentId, rootThreadId: threadId, cwd: props.cwd, hierarchy: activity?.hierarchy };
  const workFlowMenu = buildWorkFlowMenu({
    ...source,
    onJump: (node) => navigateToHierarchyNode(navigation, { ...source, node }),
  });
  const count = activity?.agents?.filter(agentInProgress).length ?? 0;
  const label = phoneLocale().startsWith("ko") ? "활동" : "Activity";
  const cacheCold = rubatoCacheIsCold(activity?.cache, Date.now());
  const ringLabel = count > 0 ? \`\${label}, \${count}\` : label;
  const contextRingNative = useRubatoContextRingIcon({
    environmentId: showActivity ? environmentId : null,
    threadId: showActivity ? threadId : null,
    cold: cacheCold,
    activeCount: count,
    accessibilityLabel: ringLabel,
  });
  const openActivity = () => {
    if (!environmentId || !threadId) return;
    Keyboard.dismiss();
    navigation.dispatch(openSessionActivity({ environmentId, threadId, ...(props.cwd ? { cwd: props.cwd } : {}) }));
  };
  // iOS uses a native Toolbar.Button (UIBarButtonItem with primaryAction) so taps open the sheet
  // directly instead of falling through UINavigationBar / scroll-to-top.
  // Android AppBar renders props.trailing directly as a Pressable SVG ring.
  const contextRingTrailing =
    showActivity && Platform.OS === "ios" ? (
      <Toolbar.Button
        icon={contextRingNative.icon}
        accessibilityLabel={contextRingNative.accessibilityLabel}
        onPress={openActivity}
      />
    ) : showActivity ? (
      <RubatoContextRingButton
        environmentId={environmentId}
        threadId={threadId}
        cold={cacheCold}
        activeCount={count}
        accessibilityLabel={ringLabel}
        onPress={openActivity}
      />
    ) : undefined;
  // Git remains one tap into the tools menu, without a second always-visible Git button.
  const tools = terminalMenu && threadMenu && showActivity
    ? { ...terminalMenu, items: [...terminalMenu.items, { id: "rubato-git", title: threadMenu.title, items: threadMenu.items }] }
    : terminalMenu;
  const menus = [workFlowMenu, tools === terminalMenu ? threadMenu : null, tools].filter((menu): menu is AppBarMenu => menu != null);
`, 'replace'],
    ['      menus={menus}\n', '      menus={menus}\n      trailing={contextRingTrailing}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadDetailScreen.tsx': [
    ['import { ThreadFeed, type ThreadFeedHistoryControls } from "./ThreadFeed";\n',
      'import { CompanionThreadBar } from "../companions/CompanionThreadBar";\n'],
    ['          <RenderErrorBoundary\n            key={selectedThreadKey}\n',
      '          <CompanionThreadBar environmentId={props.environmentId} threadId={props.selectedThread.id} contentMaxWidth={contentMaxWidth} />\n',
      'before'],
  ],
  'packages/client-runtime/package.json': [
    ['    "./state/environmentHttpAuth": "./src/state/environmentHttpAuth.ts",\n',
      '    "./state/rubatoEnvironmentHttp": "./src/state/rubatoEnvironmentHttp.ts",\n'],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    exported('function MessageAttachmentImage(props: {'),
    exported('function MessageAttachmentFile(props: {'),
    exported('function MessageAttachmentUnknown(props: { readonly name: string }) {'),
    exported('function isImageAttachment(attachment: ChatAttachment): attachment is ChatImageAttachment {'),
    exported('function isFileAttachment(attachment: ChatAttachment): attachment is ChatFileAttachment {'),
  ],
  // A companion's room sends during its work as a steer, whatever the phone's follow-up setting
  // says (CompanionRoomScreen.tsx, user item 6b6a88c5): the room never shows that work.
  'apps/mobile/src/lib/audioSession.ts': [
    ['import { AudioModule, setAudioModeAsync, setIsAudioActiveAsync } from "expo-audio";\n',
      'import { isCallAudioActive, registerCallAudioSuspender } from "../features/companions/callAudioGate";\n'],
    // Register at module load: the first attachment can still be waiting for its URL when a call starts.
    ['\nexport function pauseAudioPlayer(',
      '\nregisterCallAudioSuspender(\n  () => {\n    const previous = owner;\n    owner = null;\n    // Claim iOS shared-session ownership before cancelling any player so expo-audio never\n    // schedules AVAudioSession.setActive(false) underneath CallKit / LiveKit.\n    AudioModule.setAudioSessionOwner?.(true);\n    if (previous && !previous.released) {\n      previous.released = true;\n      previous.onCancel?.();\n    }\n    return enqueue(async () => {\n      previous?.onRelease?.();\n      if (isCallAudioActive()) AudioModule.setAudioSessionOwner?.(true);\n    });\n  },\n  () => {\n    void enqueue(async () => {\n      if (!owner && !isCallAudioActive()) AudioModule.setAudioSessionOwner?.(false);\n    }).catch(() => {});\n  },\n);\n'],
    ['  if (owner && !owner.released) player.pause(false);',
      '  if ((owner && !owner.released) || isCallAudioActive()) player.pause(false);', 'replace'],
    ['  if (kind === "playback" && owner?.kind === "recording" && !owner.released) return token;',
      '  if (isCallAudioActive() || (kind === "playback" && owner?.kind === "recording" && !owner.released)) return token;', 'replace'],
    ['    if (!isAudioSessionOwner(token)) return false;\n    // Video configures',
      '    if (isCallAudioActive() || !isAudioSessionOwner(token)) return false;\n    // Video configures', 'replace'],
    ['    if (!isAudioSessionOwner(token)) return false;\n    await setIsAudioActiveAsync(true);',
      '    if (isCallAudioActive() || !isAudioSessionOwner(token)) return false;\n    await setIsAudioActiveAsync(true);', 'replace'],
    ['      if (token.kind === "recording") await setAudioModeAsync({ allowsRecording: false });',
      '      if (token.kind === "recording" && !isCallAudioActive()) await setAudioModeAsync({ allowsRecording: false });', 'replace'],
    ['        if (token.kind === "recording") await setIsAudioActiveAsync(false);',
      '        if (token.kind === "recording" && !isCallAudioActive()) await setIsAudioActiveAsync(false);', 'replace'],
  ],
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    ['import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../lib/followUpBehavior";',
      'import { DEFAULT_FOLLOW_UP_BEHAVIOR, type FollowUpBehavior } from "../lib/followUpBehavior";', 'replace'],
    ['export function useThreadComposerState(input: {\n',
      'export function useThreadComposerState(input: {\n  /** Rubato: a companion\'s room steers during its work, whatever the follow-up setting says. */\n  readonly followUpBehavior?: FollowUpBehavior;\n', 'replace'],
    ['  const followUpBehavior = AsyncResult.isSuccess(preferencesResult)\n    ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)\n    : DEFAULT_FOLLOW_UP_BEHAVIOR;\n',
      '  const followUpBehavior =\n    input.followUpBehavior ??\n    (AsyncResult.isSuccess(preferencesResult)\n      ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)\n      : DEFAULT_FOLLOW_UP_BEHAVIOR);\n', 'replace'],
  ],
};
