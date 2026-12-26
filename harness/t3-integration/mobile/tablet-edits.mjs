// T3 owns pane allocation. Its scroll containers constrain their children, not the viewport.
export const tabletOverlays = [
  'apps/mobile/src/lib/rubatoResponsive.ts',
  'apps/mobile/src/lib/rubatoResponsive.test.ts',
];
const src = 'apps/mobile/src';
const workspace = `${src}/features/layout/workspace`;
const responsive = 'import { columnStyle } from "../../lib/rubatoResponsive";\n';

export const tabletEdits = {
  [`${src}/components/ui/ScreenScrollView.tsx`]: [
    ['export function ScreenScrollView(props: ComponentProps<typeof ScrollView>) {',
      `import { columnStyle, type MobileColumnKind } from "../../lib/rubatoResponsive";

export function ScreenScrollView({ column = "settings", ...props }: ComponentProps<typeof ScrollView> & {
  readonly column?: MobileColumnKind;
}) {`, 'replace'],
    [`        Platform.OS === "android" && {
          width: "100%",
          maxWidth: 720,
          alignSelf: "center",
        },`, '        columnStyle(column),', 'replace'],
  ],
  [`${src}/components/ui/SheetScrollView.tsx`]: [
    ['import type { ComponentProps } from "react";\n', responsive],
    ['        props.contentContainerStyle,\n', '        columnStyle("control"),\n'],
  ],
  [`${src}/features/usage/UsageRouteScreen.tsx`]: [
    ['const WIDE_WIDTH = 600;\nconst MAX_CONTENT_WIDTH = 1080;',
      `import { MOBILE_COLUMNS, PANE_BREAKPOINTS } from "../../lib/rubatoResponsive";
const WIDE_WIDTH = PANE_BREAKPOINTS.medium;
const MAX_CONTENT_WIDTH = MOBILE_COLUMNS.summary.maxWidth;`, 'replace'],
    ['        <ScrollView\n          contentInsetAdjustmentBehavior="automatic"',
      '        <ScrollView\n          column="summary"\n          contentInsetAdjustmentBehavior="automatic"', 'replace'],
  ],
  [`${src}/features/threads/ThreadSettingsSheet.tsx`]: [
    ['import { READABLE_WIDTH_STYLE, ROW_MIN_HEIGHT } from "../../components/ui/listMetrics";',
      responsive + 'import { ROW_MIN_HEIGHT } from "../../components/ui/listMetrics";', 'replace'],
    ['        READABLE_WIDTH_STYLE,\n', '        columnStyle("settings"),\n', 'replace'],
  ],
  [`${src}/features/threads/ThreadAgentsSheet.tsx`]: [
    ['import { StyleSheet, View } from "react-native";\n', responsive],
    ['      contentContainerStyle={{\n        paddingHorizontal: 20,\n        paddingTop: 8,\n        paddingBottom: Math.max(insets.bottom, 16) + 8,\n      }}',
      '      contentContainerStyle={{\n        ...columnStyle("activity"),\n        paddingHorizontal: 20,\n        paddingTop: 8,\n        paddingBottom: Math.max(insets.bottom, 16) + 8,\n      }}', 'replace'],
  ],
  [`${src}/features/layout/WorkspaceEmptyDetail.tsx`]: [
    ['  const settings = props.tab === "settings";\n', '  const companions = props.tab === "companions";\n'],
    ['        ) : (\n          <View className="max-w-[360px] items-center gap-3">',
      `        ) : companions ? (
          <EmptyState variant="plain" title={gt\`Select a companion\`}
            detail={gt\`Choose a companion from the sidebar.\`} />
        ) : (
          <View className="max-w-[360px] items-center gap-3">`, 'replace'],
  ],
  [`${workspace}/AndroidWorkspaceSidebar.android.tsx`]: [
    ['import { View } from "react-native";\n',
      `import { useGT } from "gt-react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { AppBar } from "../../../components/ui/AppBar";
import { FloatingActionButton } from "../../../components/ui/FloatingActionButton";
import { CompanionListRouteScreen, useCreateCompanion } from "../../rubato-shell/companionSurface";
`],
    ['  const selectedIssue = useNavigationState(selectedIssueKey);\n',
      '  const gt = useGT();\n  const newCompanion = useCreateCompanion();\n'],
    // The generic floating compose button is labelled "New thread". Use the room's own
    // label and plus instead. Material rail mode draws its action in the rail itself.
    ['<AndroidHomeFabLayout sidebar disabled={coveredByPage} onStartNewTask={startNewTask}>',
      '<AndroidHomeFabLayout sidebar disabled={coveredByPage || selectedTab === "companions"} onStartNewTask={startNewTask}>', 'replace'],
    ['            tab === "threads" ? (\n              <WorkspaceThreadSidebar />',
      `            tab === "companions" ? (
              <WorkspaceTabsContext value={context}>
                <View className="flex-1 bg-header">
                  <AppBar title={gt\`Companions\`} />
                  <ScreenContent insetHorizontal>
                    <SafeAreaInsetsContext value={{ ...insets, top: 0 }}>
                      <CompanionListRouteScreen sidebarActive={selectedTab === tab && !coveredByPage} />
                    </SafeAreaInsetsContext>
                  </ScreenContent>
                  {floatingTabsEnabled && newCompanion.available ? (
                    <FloatingActionButton label={newCompanion.label} icon="plus" tone="primary"
                      onPress={newCompanion.create} style={{ position: "absolute", right: 16, bottom: bottomClearance }} />
                  ) : null}
                </View>
              </WorkspaceTabsContext>
            ) : tab === "threads" ? (
              <WorkspaceThreadSidebar />`, 'replace'],
  ],
  [`${workspace}/AndroidWorkspaceNavigation.android.tsx`]: [
    ['import { requireNativeView } from "expo";\n',
      'import { useCreateCompanion } from "../../companions/useCreateCompanion";\n'],
    ['  const { layout } = useAdaptiveWorkspaceLayout();',
      '  const { layout, openWorkspaceTab } = useAdaptiveWorkspaceLayout();\n  const newCompanion = useCreateCompanion();', 'replace'],
    ['  if (!rail && keyboardVisible) return null;\n', '  const createRoom = rail && selectedTab === "companions";\n'],
    ['        newThreadTitle={gt`New thread`}', '        newThreadTitle={createRoom ? newCompanion.label : gt`New thread`}', 'replace'],
    ['        newEnabled={connectionState.hasConnections}', '        newEnabled={createRoom ? newCompanion.available : connectionState.hasConnections}', 'replace'],
    ['          props.onNewThread();', '          if (createRoom) newCompanion.create();\n          else props.onNewThread();', 'replace'],
    ['          if (root && rootState && !alreadyHome) {',
      `          if (layout.usesSplitView && tab === "companions") {
            openWorkspaceTab(tab);
          } else if (root && rootState && !alreadyHome) {`, 'replace'],
  ],
  [`${workspace}/workspace-detail-selection.ts`]: [
    ['  | { readonly name: "Thread"; readonly params: RootParams["Thread"] }\n', '  | { readonly name: "CompanionRoom"; readonly params: RootParams["CompanionRoom"] }\n'],
    ['  Thread: ["environmentId", "threadId"],\n', '  CompanionRoom: ["environmentId", "companionId"],\n'],
  ],
  [`${workspace}/workspace-tab-navigation.ts`]: [
    ['import type { WorkspaceSelections } from "../../../persistence/mobile-preferences";',
      `import type { WorkspaceSelections as SavedSelections } from "../../../persistence/mobile-preferences";
import type { CompanionRoomParams } from "../../companions/CompanionRoomScreen";

// Retain a live route across tab switches, never across account/app restarts.
export type WorkspaceSelections = SavedSelections & {
  readonly companions?: { readonly name: "CompanionRoom"; readonly key: string; readonly params: CompanionRoomParams };
};`, 'replace'],
    ['(platform === "android" && tab === "settings")',
      '(platform === "android" && (tab === "settings" || tab === "companions"))', 'replace'],
    ['  const thread = routes.findLast((route) => route.name === "Thread");\n',
      `  const room = routes.findLast(route => route.name === "CompanionRoom");
  const params = room?.params as CompanionRoomParams | undefined;
  if (room?.key && params?.companionId && params.environmentId &&
      (previous.companions?.key !== room.key || previous.companions.params !== params)) {
    next = { ...next, companions: { name: "CompanionRoom", key: room.key, params } };
  }
`],
    ['  const detail =\n    options.columns && (tab === "threads" || tab === "pullRequests" || tab === "issues")',
      `  const detail = options.columns && tab === "companions"
    ? selections.companions
    : options.columns && (tab === "threads" || tab === "pullRequests" || tab === "issues")`, 'replace'],
  ],
  [`${workspace}/workspace-selection-store.ts`]: [
    ['import type { WorkspaceSelections } from "../../../persistence/mobile-preferences";',
      'import type { WorkspaceSelections } from "./workspace-tab-navigation";', 'replace'],
    ['  void savePreferencesPatch({ workspaceSelections: writing })',
      '  const { companions: _room, ...persisted } = writing;\n  void savePreferencesPatch({ workspaceSelections: persisted })', 'replace'],
    ['  if (!REMEMBERS || !state) return;\n  const routes = state.routes.slice(0, state.index + 1);',
      `  if (!state) return;
  const routes = state.routes.slice(0, state.index + 1);
  if (!REMEMBERS) {
    const room = routes.findLast(route => route.name === "CompanionRoom");
    if (room) selections = workspaceSelectionsIn([room], selections);
    return;
  }`, 'replace'],
  ],
};
