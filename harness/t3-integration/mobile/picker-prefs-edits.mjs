// Remember collapsed/expanded provider sections in the mobile model picker across threads
// and app launches, and show a top Favorites section mirroring desktop's model picker.
export const mobilePickerPrefsOverlays = [
  'apps/mobile/src/features/threads/rubatoPickerEnhancements.ts',
  'apps/mobile/src/features/threads/rubatoPickerEnhancements.test.ts',
];

export const mobilePickerPrefsEdits = {
  'apps/mobile/src/features/threads/ThreadSettingsRows.shared.tsx': [
    [
      '        {props.showProvider ? (\n          <View className="w-[20px] shrink-0 items-center justify-center">\n            {badge?.showBadge ? (',
      '        {props.showProvider || props.option.providerDriver === "rubato-pi" ? (\n          <View className="w-[20px] shrink-0 items-center justify-center">\n            {props.showProvider && badge?.showBadge ? (',
      'replace',
    ],
  ],
  'apps/mobile/src/persistence/mobile-preferences.ts': [
    [
      'import * as MobileSecureStorage from "./mobile-secure-storage";\n',
      'import { parsePickerSectionStates, type PickerSectionStates } from "../features/threads/rubatoPickerEnhancements";\n',
    ],
    [
      '  readonly dismissedDatabaseStorageNotices?: readonly string[];\n',
      '  /** Rubato: remembered fold states for mobile model-picker provider sections. */\n  readonly rubatoPickerSectionStates?: PickerSectionStates;\n',
    ],
    [
      '    dismissedDatabaseStorageNotices?: readonly string[];\n',
      '    rubatoPickerSectionStates?: PickerSectionStates;\n',
    ],
    [
      '  if (Array.isArray(parsed.dismissedDatabaseStorageNotices)) {\n',
      '  const rubatoPickerSectionStates = parsePickerSectionStates(parsed.rubatoPickerSectionStates);\n  if (rubatoPickerSectionStates) preferences.rubatoPickerSectionStates = rubatoPickerSectionStates;\n',
    ],
  ],
  'apps/mobile/src/features/threads/ThreadSettingsSheet.tsx': [
    [
      'import { mobilePreferencesAtom } from "../../state/preferences";\n',
      'import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";\nimport {\n  collectFavoriteModels,\n  resolveSectionCollapsed,\n  type PickerSectionStates,\n} from "./rubatoPickerEnhancements";\n',
      'replace',
    ],
    [
      '  readonly providerExpansionOverrides: ReadonlySet<string>;\n',
      '  readonly providerExpansionOverrides: ReadonlySet<string>;\n  readonly pickerSectionStates: PickerSectionStates | undefined;\n  readonly favoriteSectionModels: ReadonlyArray<ModelOption>;\n  readonly setProviderCollapsed: (providerKey: string, collapsed: boolean) => void;\n',
      'replace',
    ],
    [
      '  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "model favorites update");\n',
      '  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "model favorites update");\n  const savePickerPreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });\n  const pickerSectionStates = AsyncResult.isSuccess(preferences)\n    ? preferences.value.rubatoPickerSectionStates\n    : undefined;\n',
      'replace',
    ],
    [
      '  const toggleProvider = (providerKey: string) => {\n',
      '  const setProviderCollapsed = (providerKey: string, collapsed: boolean) => {\n    void Haptics.selectionAsync();\n    const current = registry.get(mobilePreferencesAtom);\n    const existing = AsyncResult.isSuccess(current)\n      ? current.value.rubatoPickerSectionStates\n      : undefined;\n    void savePickerPreferences({\n      rubatoPickerSectionStates: { ...existing, [providerKey]: collapsed },\n    });\n  };\n\n',
    ],
    [
      '    favoriteKeys,\n    favoritesLoaded,\n',
      '    favoriteKeys,\n    favoritesLoaded,\n    pickerSectionStates,\n    favoriteSectionModels: collectFavoriteModels({\n      groups: providerGroups,\n      favoriteKeys,\n      instances: settings?.providerInstances,\n      accountNames: settings?.rubatoAccountNames,\n      pickerOrder: settings?.rubatoPickerOrder,\n    }),\n    setProviderCollapsed,\n',
      'replace',
    ],
    [
      '  const onToggle = () => session.toggleProvider(props.item.expansionKey);\n',
      '  const onToggle = () => session.setProviderCollapsed(props.item.expansionKey, !props.item.collapsed);\n',
      'replace',
    ],
    [
      '        providerSectionIsCollapsed({\n          defaultExpanded: backendModels.some(session.isApplied),\n          hasExpansionOverride: session.providerExpansionOverrides.has(expansionKey),\n        });',
      '        resolveSectionCollapsed({\n          key: expansionKey,\n          defaultExpanded: backendModels.some(session.isApplied),\n          isNarrowed: false,\n          savedStates: session.pickerSectionStates,\n        });',
      'replace',
    ],
    [
      '    const models = searching\n      ? searchCatalogModels(groups, session.searchQuery, session.favoriteKeys)\n      : favoriteCatalogModels(groups, session.favoriteKeys);',
      '    const models = searching\n      ? searchCatalogModels(groups, session.searchQuery, session.favoriteKeys)\n      : session.favoriteSectionModels;',
      'replace',
    ],
    [
      '              getItemType={(item) =>\n                item.kind === "model" && item.showProvider ? "favoriteModel" : item.kind\n              }',
      '              getItemType={(item) =>\n                item.kind === "model" && (item.showProvider || item.option.providerDriver === "rubato-pi")\n                  ? "favoriteModel"\n                  : item.kind\n              }',
      'replace',
    ],
  ],
};
