// Account preferences shared between desktop and phone via ServerSettings:
//
// - `rubatoUsageWeights`: manual capacity multipliers per account (default 1x) for pooled usage bars.
// - `rubatoPickerOrder`: user-arranged rail order in the desktop model picker, mirrored on phone.
// - `rubatoAccountNames`: user-edited display names for Antigravity and Rubato auth accounts.
//
// Also adds `displayName` to `UsageLimitSourceAccount` so Rubato's server-side usage source can
// carry custom names without changing stable account ids, and adds drag-and-drop reordering to
// desktop's ModelPickerSidebar.
export const accountPrefsOverlays = [
  'packages/shared/src/rubatoAccountPrefs.ts',
  'packages/shared/src/rubatoAccountPrefs.test.ts',
  'apps/web/src/components/chat/useRubatoPickerDrag.ts',
  'apps/web/src/components/usage/rubatoUsageWeights.tsx',
  'apps/mobile/src/features/rubato-shell/usageWeights.tsx',
];

export const accountPrefsEdits = {
  'packages/contracts/src/settings.ts': [
    [
      '  usagePriceOverrides: Schema.Record(TrimmedNonEmptyString, UsageModelPriceOverride).pipe(\n',
      [
        '  // Rubato: manual usage weights, model picker rail order, and custom account names (account-prefs-edits.mjs).',
        '  rubatoUsageWeights: Schema.Record(Schema.String, Schema.Number).pipe(',
        '    Schema.withDecodingDefault(Effect.succeed({})),',
        '  ),',
        '  rubatoPickerOrder: Schema.Array(Schema.String).pipe(',
        '    Schema.withDecodingDefault(Effect.succeed([])),',
        '  ),',
        '  rubatoAccountNames: Schema.Record(Schema.String, Schema.String).pipe(',
        '    Schema.withDecodingDefault(Effect.succeed({})),',
        '  ),',
        '',
      ].join('\n'),
    ],
    [
      '  usagePriceOverrides: Schema.optionalKey(\n',
      [
        '  /** Rubato: manual usage weights, model picker order, and custom account names (account-prefs-edits.mjs). */',
        '  rubatoUsageWeights: Schema.optionalKey(',
        '    Schema.Record(Schema.String, Schema.NullOr(Schema.Number)),',
        '  ),',
        '  rubatoPickerOrder: Schema.optionalKey(Schema.Array(Schema.String)),',
        '  rubatoAccountNames: Schema.optionalKey(',
        '    Schema.Record(Schema.String, Schema.NullOr(Schema.String)),',
        '  ),',
        '',
      ].join('\n'),
    ],
  ],
  'packages/shared/src/serverSettings.ts': [
    [
      '    usagePriceOverrides: usagePriceOverridesPatch,\n',
      [
        '    rubatoUsageWeights: rubatoUsageWeightsPatch,',
        '    rubatoPickerOrder: rubatoPickerOrderPatch,',
        '    rubatoAccountNames: rubatoAccountNamesPatch,',
        '',
      ].join('\n'),
    ],
    [
      '    ...(usagePriceOverridesPatch !== undefined\n',
      [
        '    // Rubato: account preferences merge per entry / replace order (account-prefs-edits.mjs).',
        '    ...(rubatoUsageWeightsPatch !== undefined',
        '      ? {',
        '          rubatoUsageWeights: mergeSettingsEntries(',
        '            current.rubatoUsageWeights,',
        '            rubatoUsageWeightsPatch,',
        '          ),',
        '        }',
        '      : {}),',
        '    ...(rubatoPickerOrderPatch !== undefined ? { rubatoPickerOrder: rubatoPickerOrderPatch } : {}),',
        '    ...(rubatoAccountNamesPatch !== undefined',
        '      ? {',
        '          rubatoAccountNames: mergeSettingsEntries(',
        '            current.rubatoAccountNames,',
        '            rubatoAccountNamesPatch,',
        '          ),',
        '        }',
        '      : {}),',
        '',
      ].join('\n'),
    ],
  ],
  'packages/shared/package.json': [
    [
      '    "./usageLimits": "./src/usageLimits.ts",\n',
      '    "./rubatoAccountPrefs": {\n      "types": "./src/rubatoAccountPrefs.ts",\n      "import": "./src/rubatoAccountPrefs.ts"\n    },\n',
    ],
  ],
  'packages/contracts/src/providerUsageLimits.ts': [
    [
      'export const UsageLimitSourceAccount = Schema.Struct({\n  id: TrimmedNonEmptyString,\n  driver: ProviderDriverKind,\n',
      'export const UsageLimitSourceAccount = Schema.Struct({\n  id: TrimmedNonEmptyString,\n  driver: ProviderDriverKind,\n  displayName: Schema.optional(TrimmedNonEmptyString),\n',
      'replace',
    ],
  ],
  'packages/shared/src/usageLimits.ts': [
    [
      '          displayName: account.email ? null : hubAccountName(account),',
      '          displayName: account.displayName ?? (account.email ? null : hubAccountName(account)),',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ModelPickerSidebar.tsx': [
    [
      'import { ProviderInstanceIcon } from "./ProviderInstanceIcon";\n',
      'import { useRubatoPickerDrag, type RubatoPickerDragItemProps } from "./useRubatoPickerDrag";\n',
    ],
    [
      '  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;\n',
      '  drag?: RubatoPickerDragItemProps;\n',
    ],
    [
      '    <div className="relative w-full" data-model-picker-provider={props.entry.instanceId}>\n',
      '    <div className={cn("relative w-full", props.drag?.className)} data-model-picker-provider={props.entry.instanceId} {...props.drag?.divProps}>\n',
      'replace',
    ],
    [
      '  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;\n  /** Pins an Add provider action under the scrolling provider list. */\n  onAddProvider?: () => void;\n})',
      '  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;\n  /** Pins an Add provider action under the scrolling provider list. */\n  onAddProvider?: () => void;\n  /** Rubato: drag-and-drop rail reordering persisted to ServerSettings. */\n  onReorderInstances?: (nextOrder: ReadonlyArray<string>) => void;\n})',
      'replace',
    ],
    [
      '  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);\n',
      '  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);\n  const rubatoDrag = useRubatoPickerDrag(props.instanceEntries, props.onReorderInstances);\n',
      'replace',
    ],
    [
      '              setHoveredInstanceId={setHoveredInstanceId}\n',
      '              drag={rubatoDrag.forItem(entry.instanceId)}\n',
    ],
  ],
};
