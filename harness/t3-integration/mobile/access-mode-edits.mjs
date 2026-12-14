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
    ["function SwitchRow(props: {\n  readonly label: string;\n  readonly value: boolean;\n  readonly onValueChange: (value: boolean) => void;\n}) {\n  return (\n    <View className=\"ml-4 min-h-[48px] flex-row items-center justify-between gap-2 border-b border-border-subtle pr-3.5 py-2\">",
      "function SwitchRow(props: {\n  readonly label: string;\n  readonly value: boolean;\n  readonly onValueChange: (value: boolean) => void;\n  readonly isLast?: boolean;\n}) {\n  return (\n    <View className={cn(\"ml-4 min-h-[48px] flex-row items-center justify-between gap-2 pr-3.5 py-2\", !props.isLast && \"border-b border-border-subtle\")}>", 'replace'],
    ["      <View className=\"mb-1.5 flex-row items-center gap-1.5 pl-1.5\">\n        <Text className=\"text-xs font-t3-semibold text-foreground-muted\">\n          <T>Options</T>\n        </Text>",
      "      {session.displayedDescriptors.length > 0 ? (\n      <>\n      <View className=\"mb-1.5 flex-row items-center gap-1.5 pl-1.5\">\n        <Text className=\"text-xs font-t3-semibold text-foreground-muted\">\n          <T>Options</T>\n        </Text>", 'replace'],
    ["        {session.displayedDescriptors.map((descriptor) => {",
      "        {session.displayedDescriptors.map((descriptor, index, all) => {", 'replace'],
    ["                <OptionMenu\n                  label={descriptor.label}",
      "                <OptionMenu\n                  isLast={index === all.length - 1}\n                  label={descriptor.label}", 'replace'],
    ["                onValueChange={(value) => session.applyOptionChange(descriptor.id, value)}",
      "                onValueChange={(value) => session.applyOptionChange(descriptor.id, value)}\n                isLast={index === all.length - 1}", 'replace'],
    ["        <Animated.View layout={THREAD_SETTINGS_OPTIONS_LAYOUT_TRANSITION}>\n          <OptionMenu\n            isLast\n            label={gt({ context: \"agent permission mode setting\" })`Runtime`}\n            value={(() => {\n              const label = session.runtimeModeChoices.find(\n                (choice) => choice.mode === session.runtimeMode,\n              )?.label;\n              return label === undefined ? undefined : m(label);\n            })()}\n            choices={session.runtimeModeChoices.map((choice) => ({\n              id: choice.mode,\n              label: m(choice.label),\n              description: choice.disabledReason ?? m(choice.description),\n              disabled: choice.disabledReason !== undefined,\n              selected: choice.mode === session.runtimeMode,\n              onPress: () => session.onUpdateRuntimeMode(choice.mode),\n            }))}\n          />\n        </Animated.View>\n      </Animated.View>\n    </View>",
      "        {/* Rubato: no access-mode row; the thread keeps its mode (access-mode-edits.mjs). */}\n      </Animated.View>\n      </>\n      ) : null}\n    </View>", 'replace'],
  ],
};
