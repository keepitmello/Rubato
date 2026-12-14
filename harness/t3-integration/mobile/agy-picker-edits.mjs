// The phone's thread settings list each Antigravity login once, as the desktop's picker does
// (user, session 01a21452: "메인 서브 헬레나가 따로 떠 / 루바토/헬레나를 메인 서브 바꿔 골라야하는데").
// One T3 instance pairs one agy agent with one Google login, so the sheet showed "Antigravity",
// "Antigravity [sub]" and a "헬레나" section per login. Now a login is one section named for it, with
// its agents (Rubato, 헬레나) as a choice above the models; search and the favorites filter keep
// every agent's models, each under "login · agent" (rubatoAgyLoginGroups.ts). Rubato's own models
// lead, the Antigravity logins under them ("루바토모델 먼저뜨고 그밑에 안티 둘"). The provider filter
// menu lists the logins the same way, since it reads the same groups.
//
// Cost per upstream bump: 9 anchors in 1 file, all here.
export const mobileAgyPickerOverlays = [
  'apps/mobile/src/features/threads/rubatoAgyLoginGroups.ts',
  'apps/mobile/src/features/threads/rubatoAgyLoginGroups.test.ts',
];

const sheet = 'apps/mobile/src/features/threads/ThreadSettingsSheet.tsx';
const modelOptionsFile = 'apps/mobile/src/lib/modelOptions.ts';
const composerStateFile = 'apps/mobile/src/state/use-thread-composer-state.ts';

export const mobileAgyPickerEdits = {
  // Rubato: unconditionally hide local-AGY Antigravity entries in all mobile pickers & /model
  // popover once unified rubato-pi agy/* models are available, and map legacy local-AGY
  // selections (saved defaults, sticky selections, legacy threads) onto rubato-pi agy/<alias>/<model>.
  [modelOptionsFile]: [
    [
      'import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";\n',
      'import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";\n' +
      'import {\n' +
      '  hasUnifiedPiAgyModelsInProviders,\n' +
      '  isLocalAgyInstanceConfig,\n' +
      '  normalizeUnifiedAgySelection,\n' +
      '} from "@t3tools/shared/rubatoAgyAccounts";\n' +
      'import { withEngineRouteModel } from "@t3tools/shared/rubatoEngineRouteModel";\n' +
      'import { rubatoProviderLabel } from "@t3tools/shared/rubatoProviderLabels";\n',
      'replace',
    ],
    // A Rubato model's route reads as its company ("OpenAI", not "openai-codex"), as on the desktop.
    [
      '        subtitle: model.subProvider ?? "",\n        providerKey: provider.instanceId,',
      '        subtitle:\n          provider.driver === "rubato-pi" ? rubatoProviderLabel(model.subProvider) : (model.subProvider ?? ""),\n        providerKey: provider.instanceId,',
      'replace',
    ],
    [
      '        subtitle: model?.subProvider ?? "",\n        providerKey: fallbackModelSelection.instanceId,',
      '        subtitle:\n          providerDriver === "rubato-pi" ? rubatoProviderLabel(model?.subProvider) : (model?.subProvider ?? ""),\n        providerKey: fallbackModelSelection.instanceId,',
      'replace',
    ],
    [
      '  if (!selection || !config) {\n    return selection;\n  }\n',
      '  if (!selection || !config) {\n    return selection;\n  }\n' +
      '  selection = normalizeUnifiedAgySelection(selection, {\n' +
      '    instances: config.settings?.providerInstances as Parameters<typeof normalizeUnifiedAgySelection>[1]["instances"],\n' +
      '    accountNames: config.settings?.rubatoAccountNames,\n' +
      '    providers: config.providers,\n' +
      '  });\n',
      'replace',
    ],
    [
      '  const options = new Map<string, ModelOption>();\n  const lockedProvider = config?.providers.find(\n',
      '  const options = new Map<string, ModelOption>();\n' +
      '  const hideUnifiedLocalAgy = hasUnifiedPiAgyModelsInProviders(config?.providers);\n' +
      '  const rawProviderInstances = config?.settings?.providerInstances as\n' +
      '    | Readonly<Record<string, Parameters<typeof isLocalAgyInstanceConfig>[0]>>\n' +
      '    | undefined;\n' +
      '  if (hideUnifiedLocalAgy && fallbackModelSelection) {\n' +
      '    fallbackModelSelection = normalizeUnifiedAgySelection(fallbackModelSelection, {\n' +
      '      instances: rawProviderInstances,\n' +
      '      accountNames: config?.settings?.rubatoAccountNames,\n' +
      '      providers: config?.providers,\n' +
      '    });\n' +
      '  }\n' +
      '  if (config && fallbackModelSelection) {\n' +
      '    const routedProviders = withEngineRouteModel(config.providers, fallbackModelSelection);\n' +
      '    if (routedProviders !== config.providers) {\n' +
      '      config = { ...config, providers: routedProviders };\n' +
      '    }\n' +
      '  }\n' +
      '  if (\n' +
      '    hideUnifiedLocalAgy &&\n' +
      '    providerInstanceId !== undefined &&\n' +
      '    isLocalAgyInstanceConfig(rawProviderInstances?.[providerInstanceId])\n' +
      '  ) {\n' +
      '    providerInstanceId = undefined;\n' +
      '  }\n' +
      '  const lockedProvider = config?.providers.find(\n',
      'replace',
    ],
    [
      '  for (const provider of config?.providers ?? []) {\n    if (\n',
      '  for (const provider of config?.providers ?? []) {\n' +
      '    if (\n' +
      '      hideUnifiedLocalAgy &&\n' +
      '      provider.driver === "antigravity" &&\n' +
      '      isLocalAgyInstanceConfig(rawProviderInstances?.[provider.instanceId])\n' +
      '    ) {\n' +
      '      continue;\n' +
      '    }\n' +
      '    if (\n',
      'replace',
    ],
  ],
  [sheet]: [
    ['import { ModelRow } from "./ThreadSettingsRows";\n',
      'import { agyLoginGroups, type AgyLoginChoice } from "./rubatoAgyLoginGroups";\n' +
      'import {\n' +
      '  isMobileLegacyLocalAgyMigrating,\n' +
      '  mobileFavoriteToggleChanges,\n' +
      '  normalizeMobileFavorites,\n' +
      '  normalizeMobileLegacyAgySelection,\n' +
      '} from "./rubatoPickerEnhancements";\n'],
    [
      '  const modelFavorites = resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, {\n' +
      '    favorites: legacyFavorites,\n' +
      '  }).favorites;\n',
      '  const rawModelFavorites = resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, {\n' +
      '    favorites: legacyFavorites,\n' +
      '  }).favorites;\n' +
      '  const modelFavorites = normalizeMobileFavorites(rawModelFavorites, config);\n',
      'replace',
    ],
    [
      '    const previous = pendingFavorites.current.get(key);\n' +
      '    const previousFavorite =\n' +
      '      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)\n' +
      '        ? previous.favorite\n' +
      '        : favorites.some(\n' +
      '            (favorite) =>\n' +
      '              favorite.provider === row.provider &&\n' +
      '              resolveModelFavoriteSlug(providers, favorite) === row.model,\n' +
      '          );\n' +
      '    const pending = { favorite: !previousFavorite, settings: currentSettings, pending: true };\n' +
      '    pendingFavorites.current.set(key, pending);\n' +
      '    setRailChoice(rail);\n' +
      '    void Haptics.selectionAsync();\n' +
      '    const result = await saveSettings({\n' +
      '      environmentId: environmentId,\n' +
      '      input: {\n' +
      '        patch: {\n' +
      '          setModelFavorites: modelFavoriteChanges(providers, favorites, row, pending.favorite),\n',
      '    const { nextFavorite: computedNext, changes } = mobileFavoriteToggleChanges(\n' +
      '      favorites,\n' +
      '      option,\n' +
      '      currentConfig,\n' +
      '    );\n' +
      '    const previous = pendingFavorites.current.get(key);\n' +
      '    const desiredFavorite =\n' +
      '      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)\n' +
      '        ? !previous.favorite\n' +
      '        : computedNext;\n' +
      '    const setModelFavorites = desiredFavorite\n' +
      '      ? modelFavoriteChanges(providers, favorites, row, true)\n' +
      '      : !computedNext\n' +
      '        ? [...changes]\n' +
      '        : modelFavoriteChanges(providers, favorites, row, false);\n' +
      '    const pending = { favorite: desiredFavorite, settings: currentSettings, pending: true };\n' +
      '    pendingFavorites.current.set(key, pending);\n' +
      '    setRailChoice(rail);\n' +
      '    void Haptics.selectionAsync();\n' +
      '    const result = await saveSettings({\n' +
      '      environmentId: environmentId,\n' +
      '      input: {\n' +
      '        patch: {\n' +
      '          setModelFavorites,\n',
      'replace',
    ],
    [
      '  const modelSelection = draftSettings.modelSelection ?? selectedThread.modelSelection;\n' +
      '  const lockedProviderInstanceId = threadAllowsProviderSwitch({\n' +
      '    thread: selectedThread,\n' +
      '    projection: structure?.projection,\n' +
      '  })\n' +
      '    ? undefined\n' +
      '    : modelSelection.instanceId;\n',
      '  const rawModelSelection = draftSettings.modelSelection ?? selectedThread.modelSelection;\n' +
      '  const modelSelection = normalizeMobileLegacyAgySelection(rawModelSelection, serverConfig);\n' +
      '  const lockedProviderInstanceId =\n' +
      '    threadAllowsProviderSwitch({\n' +
      '      thread: selectedThread,\n' +
      '      projection: structure?.projection,\n' +
      '    }) || isMobileLegacyLocalAgyMigrating(rawModelSelection.instanceId, serverConfig)\n' +
      '      ? undefined\n' +
      '      : modelSelection.instanceId;\n',
      'replace',
    ],
    ['  readonly toggleProvider: (providerKey: string) => void;\n',
      '  readonly toggleProvider: (providerKey: string) => void;\n' +
      '  readonly agyChoices: ReadonlyMap<string, AgyLoginChoice>;\n' +
      '  readonly pickAgyAgent: (railId: string, instanceId: string) => void;\n',
      'replace'],
    ['  const [railChoice, setRailChoice] = useState<string>();\n' +
      '  const rail =\n' +
      '    railChoice === FAVORITES_SECTION_KEY ||\n' +
      '    (railChoice !== undefined && providerGroups.some((group) => group.providerKey === railChoice))\n' +
      '      ? railChoice\n' +
      '      : favoriteCatalogModels(providerGroups, favoriteKeys).length > 0\n' +
      '        ? FAVORITES_SECTION_KEY\n' +
      '        : (providerGroups.find((group) => group.providerKey === props.selectedModel?.instanceId)\n' +
      '            ?.providerKey ??\n' +
      '          providerGroups[0]?.providerKey ??\n' +
      '          FAVORITES_SECTION_KEY);\n',
      '  const [searchQuery, setSearchQuery] = useState("");\n' +
      '  const [agyPicked, setAgyPicked] = useState<ReadonlyMap<string, string>>(() => new Map());\n' +
      '  const [railChoice, setRailChoice] = useState<string>();\n' +
      '  // Rubato: one section per Antigravity login, its agents a choice above the models.\n' +
      '  const agyLogins = agyLoginGroups({\n' +
      '    groups: providerGroups,\n' +
      '    instances: settings?.providerInstances,\n' +
      '    accountNames: settings?.rubatoAccountNames,\n' +
      '    pickerOrder: settings?.rubatoPickerOrder,\n' +
      '    picked: agyPicked,\n' +
      '    displayedInstanceId: props.selectedModel?.instanceId,\n' +
      '    narrowed: searchQuery.trim().length > 0 || railChoice === FAVORITES_SECTION_KEY,\n' +
      '  });\n' +
      '  const displayedProviderGroups = agyLogins.groups;\n' +
      '  const rail =\n' +
      '    railChoice === FAVORITES_SECTION_KEY ||\n' +
      '    (railChoice !== undefined && displayedProviderGroups.some((group) => group.providerKey === railChoice))\n' +
      '      ? railChoice\n' +
      '      : favoriteCatalogModels(displayedProviderGroups, favoriteKeys).length > 0\n' +
      '        ? FAVORITES_SECTION_KEY\n' +
      '        : (displayedProviderGroups.find((group) => group.models.some(isApplied))\n' +
      '            ?.providerKey ??\n' +
      '          displayedProviderGroups[0]?.providerKey ??\n' +
      '          FAVORITES_SECTION_KEY);\n',
      'replace'],
    ['  const [searchQuery, setSearchQuery] = useState("");\n' +
      '  const [providerExpansionOverrides, setProviderExpansionOverrides] = useState<ReadonlySet<string>>(\n',
      '  // Rubato: searchQuery declared above with agyLogins (agy-picker-edits.mjs).\n' +
      '  const [providerExpansionOverrides, setProviderExpansionOverrides] = useState<ReadonlySet<string>>(\n',
      'replace'],
    ['  const scannedInstanceId =\n' +
      '    rail === FAVORITES_SECTION_KEY ? providerInstanceId : ProviderInstanceId.make(rail);\n',
      '  const railGroup = displayedProviderGroups.find((group) => group.providerKey === rail);\n' +
      '  const scannedInstanceId =\n' +
      '    rail === FAVORITES_SECTION_KEY\n' +
      '      ? providerInstanceId\n' +
      '      : (railGroup?.models[0]?.selection.instanceId ?? providerInstanceId);\n',
      'replace'],
    ['  const value = {\n    environmentId,\n    ...(providerInstanceId ? { providerInstanceId } : {}),\n    providerGroups,\n',
      [
        '  const pickAgyAgent = (railId: string, instanceId: string) => {',
        '    void Haptics.selectionAsync();',
        '    setAgyPicked((current) => new Map(current).set(railId, instanceId));',
        '  };',
        '',
        '  const value = {',
        '    environmentId,',
        '    ...(providerInstanceId ? { providerInstanceId } : {}),',
        '    providerGroups: displayedProviderGroups,',
        '    agyChoices: agyLogins.choices,',
        '    pickAgyAgent,',
        '',
      ].join('\n'),
      'replace'],
    ['  | {\n      readonly kind: "notice";\n',
      '  | {\n' +
      '      readonly kind: "agyAgents";\n' +
      '      readonly key: string;\n' +
      '      readonly railId: string;\n' +
      '      readonly choice: AgyLoginChoice;\n' +
      '    }\n'],
    ['function modelItems(models: ReadonlyArray<ModelOption>, showProvider = false) {\n',
      [
        '/** Rubato: the agents on one Antigravity login, as the desktop picker\'s choice above its models. */',
        'function ThreadSettingsAgyAgentChoice(props: {',
        '  readonly item: Extract<ThreadSettingsCatalogItem, { kind: "agyAgents" }>;',
        '}) {',
        '  const session = useThreadSettingsSession();',
        '  return (',
        '    <View accessibilityRole="radiogroup" className="mx-4 mb-2 flex-row flex-wrap gap-2 px-1">',
        '      {props.item.choice.agents.map((agent) => {',
        '        const checked = agent.instanceId === props.item.choice.chosen;',
        '        return (',
        '          <Pressable',
        '            key={agent.instanceId}',
        '            accessibilityRole="radio"',
        '            accessibilityState={{ checked }}',
        '            accessibilityLabel={agent.label}',
        '            onPress={() => session.pickAgyAgent(props.item.railId, agent.instanceId)}',
        '            className={cn(',
        '              "justify-center rounded-full px-4 active:opacity-60",',
        '              checked ? "bg-grouped-card" : "border border-border-subtle",',
        '            )}',
        '            style={{ minHeight: 34 }}',
        '          >',
        '            <Text',
        '              className={cn(',
        '                "text-sm",',
        '                checked ? "font-t3-medium text-foreground" : "text-foreground-muted",',
        '              )}',
        '            >',
        '              {agent.label}',
        '            </Text>',
        '          </Pressable>',
        '        );',
        '      })}',
        '    </View>',
        '  );',
        '}',
        '',
        '',
      ].join('\n')],
    ['      items.push({ kind: "header", key: `header:${group.providerKey}`, group });\n',
      '      items.push({ kind: "header", key: `header:${group.providerKey}`, group });\n' +
      '      const agyChoice = session.agyChoices.get(group.providerKey);\n' +
      '      if (agyChoice && agyChoice.agents.length >= 2) {\n' +
      '        items.push({\n' +
      '          kind: "agyAgents",\n' +
      '          key: `agy-agents:${group.providerKey}`,\n' +
      '          railId: group.providerKey,\n' +
      '          choice: agyChoice,\n' +
      '        });\n' +
      '      }\n',
      'replace'],
    ['    if (item.kind === "notice") {\n',
      '    if (item.kind === "agyAgents") {\n      return <ThreadSettingsAgyAgentChoice item={item} />;\n    }\n'],
  ],
  [composerStateFile]: [
    [
      'import { threadAllowsProviderSwitch } from "./thread-provider-switching";\n',
      'import { threadAllowsProviderSwitch } from "./thread-provider-switching";\n' +
      'import {\n' +
      '  isMobileLegacyLocalAgyMigrating,\n' +
      '  normalizeMobileLegacyAgySelection,\n' +
      '} from "../features/threads/rubatoPickerEnhancements";\n',
      'replace',
    ],
    [
      '  const modelSelection = selectedDraft.modelSelection ?? threadModelSelection;\n',
      '  const rawModelSelection = selectedDraft.modelSelection ?? threadModelSelection;\n' +
      '  const modelSelection = normalizeMobileLegacyAgySelection(rawModelSelection, serverConfig);\n',
      'replace',
    ],
    [
      '  const canSwitchThreadProvider = threadAllowsProviderSwitch({\n' +
      '    thread: selectedThreadShell,\n' +
      '    projection: selectedThreadProjection?.projection,\n' +
      '  });\n',
      '  const canSwitchThreadProvider =\n' +
      '    threadAllowsProviderSwitch({\n' +
      '      thread: selectedThreadShell,\n' +
      '      projection: selectedThreadProjection?.projection,\n' +
      '    }) || isMobileLegacyLocalAgyMigrating(rawModelSelection?.instanceId, serverConfig);\n',
      'replace',
    ],
    [
      '        ...(!edit.followsThreadSelection || draft.modelSelection\n' +
      '          ? { modelSelection: draft.modelSelection ?? thread.modelSelection }\n' +
      '          : {}),\n',
      '        ...(!edit.followsThreadSelection || draft.modelSelection\n' +
      '          ? {\n' +
      '              modelSelection: normalizeMobileLegacyAgySelection(\n' +
      '                draft.modelSelection ?? thread.modelSelection,\n' +
      '                selectedEnvironmentRuntime?.serverConfig,\n' +
      '              ),\n' +
      '            }\n' +
      '          : {}),\n',
      'replace',
    ],
    [
      '    const serverConfig = selectedEnvironmentRuntime?.serverConfig;\n' +
      '    const modelSelection =\n' +
      '      draft.modelSelection ?? resolveThreadModelSelection(serverConfig, thread);\n',
      '    const serverConfig = selectedEnvironmentRuntime?.serverConfig;\n' +
      '    const modelSelection = normalizeMobileLegacyAgySelection(\n' +
      '      draft.modelSelection ?? resolveThreadModelSelection(serverConfig, thread),\n' +
      '      serverConfig,\n' +
      '    );\n',
      'replace',
    ],
    [
      '    // Goal commands belong to the thread itself, not the model or modes picked in the draft.\n' +
      '    const serverConfig = selectedEnvironmentRuntime?.serverConfig;\n' +
      '    const modelSelection = resolveThreadModelSelection(serverConfig, thread);\n',
      '    // Goal commands belong to the thread itself, not the model or modes picked in the draft.\n' +
      '    const serverConfig = selectedEnvironmentRuntime?.serverConfig;\n' +
      '    const modelSelection = normalizeMobileLegacyAgySelection(\n' +
      '      resolveThreadModelSelection(serverConfig, thread),\n' +
      '      serverConfig,\n' +
      '    );\n',
      'replace',
    ],
  ],
};
