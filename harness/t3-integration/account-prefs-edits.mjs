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
      '    "./usageLimits": {\n',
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
      'import { reorderPickerIds } from "@t3tools/shared/rubatoAccountPrefs";\n',
    ],
    [
      '  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;\n})',
      '  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;\n  /** Rubato: drag-and-drop rail reordering persisted to ServerSettings. */\n  onReorderInstances?: (nextOrder: ReadonlyArray<string>) => void;\n})',
      'replace',
    ],
    [
      '  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);\n',
      [
        '  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);',
        '  const [draggingInstanceId, setDraggingInstanceId] = useState<ProviderInstanceId | null>(null);',
        '  const [dragOverInstanceId, setDragOverInstanceId] = useState<ProviderInstanceId | null>(null);',
        '  const canReorder = props.onReorderInstances !== undefined && props.instanceEntries.length > 1;',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '            return (\n              <div\n                key={entry.instanceId}\n                className="relative w-full"\n                data-model-picker-provider={entry.instanceId}\n              >',
      [
        '            const isDragTarget = dragOverInstanceId === entry.instanceId && draggingInstanceId !== null && draggingInstanceId !== entry.instanceId;',
        '            return (',
        '              <div',
        '                key={entry.instanceId}',
        '                className={cn(',
        '                  "relative w-full rounded-md transition-opacity",',
        '                  draggingInstanceId === entry.instanceId && "opacity-40",',
        '                  isDragTarget && "ring-2 ring-primary/70",',
        '                )}',
        '                data-model-picker-provider={entry.instanceId}',
        '                draggable={canReorder}',
        '                onDragStart={(event) => {',
        '                  if (!canReorder) return;',
        '                  setDraggingInstanceId(entry.instanceId);',
        '                  event.dataTransfer.effectAllowed = "move";',
        '                  event.dataTransfer.setData("text/plain", entry.instanceId);',
        '                }}',
        '                onDragOver={(event) => {',
        '                  if (!canReorder || draggingInstanceId === null) return;',
        '                  event.preventDefault();',
        '                  event.dataTransfer.dropEffect = "move";',
        '                  if (dragOverInstanceId !== entry.instanceId) setDragOverInstanceId(entry.instanceId);',
        '                }}',
        '                onDragLeave={() => {',
        '                  if (dragOverInstanceId === entry.instanceId) setDragOverInstanceId(null);',
        '                }}',
        '                onDrop={(event) => {',
        '                  if (!canReorder || draggingInstanceId === null) return;',
        '                  event.preventDefault();',
        '                  const fromId = draggingInstanceId;',
        '                  setDraggingInstanceId(null);',
        '                  setDragOverInstanceId(null);',
        '                  if (fromId === entry.instanceId) return;',
        '                  const currentIds = props.instanceEntries.map((item) => item.instanceId);',
        '                  props.onReorderInstances?.(reorderPickerIds(currentIds, fromId, entry.instanceId));',
        '                }}',
        '                onDragEnd={() => {',
        '                  setDraggingInstanceId(null);',
        '                  setDragOverInstanceId(null);',
        '                }}',
        '              >',
      ].join('\n'),
      'replace',
    ],
  ],
};
