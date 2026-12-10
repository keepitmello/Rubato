// The access mode stays out of sight on the phone, as on the desktop (user, session 01a1fa8b item 70c3ee81:
// "전체권한 이거는 그냥 안뜨게하자"). Only the control goes: the composer's thread settings sheet loses its
// "Runtime" row (Supervised / Auto-accept edits / Auto / Full access) and with it the picker it opened. A
// thread keeps the mode it has, the server is unchanged, and the Settings pages are left as they are.
// The options above it close their card on their own last row, move to the top of the sheet above
// the model sections (and above the new-task system prompt), and hide when a model has no options.
//
// Cost per upstream bump: 12 anchors in 1 file, all here.
export const mobileAccessModeOverlays = [];

export const mobileAccessModeEdits = {
  "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx": [
    ["  | {\n      readonly kind: \"options\";\n      readonly key: \"options\";\n    };",
      "  | {\n      readonly kind: \"effortOptions\";\n      readonly key: \"effort-options\";\n    }\n  | {\n      readonly kind: \"options\";\n      readonly key: \"options\";\n    };", 'replace'],
    ["function ThreadSettingsOptionsItem(props: {\n  readonly animationsReady: boolean;\n  readonly bottomInset: number;\n  readonly onOpenSubmenu: (submenu: ThreadSettingsSubmenuPage) => void;\n}) {",
      "function ThreadSettingsOptionsItem(props: {\n  readonly animationsReady: boolean;\n  readonly bottomInset: number;\n  readonly onOpenSubmenu: (submenu: ThreadSettingsSubmenuPage) => void;\n  readonly section?: \"effort\" | \"footer\";\n}) {", 'replace'],
    ["    <View style={{ paddingBottom: insets.bottom + props.bottomInset + 12 }}>\n",
      "    <View style={{ paddingBottom: props.section === \"effort\" ? 8 : insets.bottom + props.bottomInset + 12 }}>\n      {props.section !== \"effort\" ? (\n      <>\n", 'replace'],
    ["        {session.displayedDescriptors.map((descriptor) => {",
      "        {session.displayedDescriptors.map((descriptor, index, all) => {", 'replace'],
    ["                  onPress={() => props.onOpenSubmenu({ kind: \"descriptor\", id: descriptor.id })}",
      "                  onPress={() => props.onOpenSubmenu({ kind: \"descriptor\", id: descriptor.id })}\n                  isLast={index === all.length - 1}", 'replace'],
    ["                onValueChange={(value) => session.applyOptionChange(descriptor.id, value)}",
      "                onValueChange={(value) => session.applyOptionChange(descriptor.id, value)}\n                isLast={index === all.length - 1}", 'replace'],
    ["        <Animated.View layout={THREAD_SETTINGS_OPTIONS_LAYOUT_TRANSITION}>\n          <DisclosureRow\n            isLast\n            label={gt({ context: \"agent permission mode setting\" })`Runtime`}\n            value={(() => {\n              const label = session.runtimeModeChoices.find(\n                (choice) => choice.mode === session.runtimeMode,\n              )?.label;\n              return label === undefined ? undefined : m(label);\n            })()}\n            onPress={() => props.onOpenSubmenu({ kind: \"runtime\" })}\n          />\n        </Animated.View>\n",
      "        {/* Rubato: no access-mode row; the thread keeps its mode (access-mode-edits.mjs). */}\n", 'replace'],
    ["      <Text className=\"px-5 pb-2 pt-2 text-sm font-t3-medium text-foreground-muted\">\n        <T>Options</T>",
      "      </>\n      ) : null}\n      {props.section === \"effort\" && session.displayedDescriptors.length > 0 ? (\n      <>\n      <Text className=\"px-5 pb-2 pt-2 text-sm font-t3-medium text-foreground-muted\">\n        <T>Options</T>", 'replace'],
    ["      <Text className=\"px-5 pb-2 pt-7 text-sm font-t3-medium text-foreground-muted\">\n        {gt({ context: \"section heading for the model catalog\" })`Catalog`}",
      "      </>\n      ) : null}\n      {props.section !== \"effort\" ? (\n      <>\n      <Text className=\"px-5 pb-2 pt-7 text-sm font-t3-medium text-foreground-muted\">\n        {gt({ context: \"section heading for the model catalog\" })`Catalog`}", 'replace'],
    ["          onValueChange={session.setManageHidden}\n          isLast\n        />\n      </View>\n    </View>\n  );\n}",
      "          onValueChange={session.setManageHidden}\n          isLast\n        />\n      </View>\n      </>\n      ) : null}\n    </View>\n  );\n}", 'replace'],
    ["  const listItems = [\n    ...(catalogItems.length === 0 ? ([{ kind: \"empty\", key: \"empty\" }] as const) : catalogItems),\n    { kind: \"options\", key: \"options\" },\n  ] satisfies ReadonlyArray<ThreadSettingsCatalogItem>;",
      "  const listItems = [\n    ...(session.displayedDescriptors.length > 0\n      ? ([{ kind: \"effortOptions\", key: \"effort-options\" }] as const)\n      : []),\n    ...(catalogItems.length === 0 ? ([{ kind: \"empty\", key: \"empty\" }] as const) : catalogItems),\n    { kind: \"options\", key: \"options\" },\n  ] satisfies ReadonlyArray<ThreadSettingsCatalogItem>;", 'replace'],
    ["    if (item.kind === \"favorites\") {\n      return <ThreadSettingsFavoritesListHeader item={item} />;\n    }",
      "    if (item.kind === \"effortOptions\") {\n      return (\n        <ThreadSettingsOptionsItem\n          animationsReady={animationsReady}\n          bottomInset={0}\n          onOpenSubmenu={props.onOpenSubmenu}\n          section=\"effort\"\n        />\n      );\n    }\n    if (item.kind === \"favorites\") {\n      return <ThreadSettingsFavoritesListHeader item={item} />;\n    }", 'replace'],
  ],
};
