// A subagent on the phone shows the company its model runs through, not Rubato: the row's
// line reads "Anthropic · Opus 5.5" beside Claude's logo, and the folded group's avatars draw
// each model's logo (rubatoSubagentVendor.ts, ProviderIcon's model glyph in shell-edits.mjs).
// T3 draws the provider instance, and one Rubato instance carries every company's models.
export const mobileSubagentVendorOverlays = [
  'apps/mobile/src/features/threads/rubatoSubagentVendor.ts',
  'apps/mobile/src/features/threads/rubatoSubagentVendor.test.ts',
];

export const mobileSubagentVendorEdits = {
  'apps/mobile/src/features/threads/SubagentRow.tsx': [
    ['import { resolveSubagentRowPresentation } from "./threadAgentsPresentation";\n',
      'import { rubatoSubagentVendor } from "./rubatoSubagentVendor";\n'],
    ['  const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });\n',
      '  const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });\n'
        + '  const vendor = rubatoSubagentVendor(driver, provider?.models, modelSlug);\n', 'replace'],
    ['    <View className="min-w-0 flex-row items-center gap-1.5">\n      {showBadge ? (\n',
      '    <View className="min-w-0 flex-row items-center gap-1.5">\n      {vendor === null && showBadge ? (\n', 'replace'],
    ['        <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={12} />\n',
      '        <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} model={modelSlug} size={12} />\n', 'replace'],
    ['        {provider ? `${resolveProviderInstanceDisplayName(provider)} · ` : ""}\n',
      '        {vendor ? `${vendor} · ` : provider ? `${resolveProviderInstanceDisplayName(provider)} · ` : ""}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-subagent-group.tsx': [
    ['import { WorkLogBlock } from "./work-log-layout";\n',
      'import { rubatoSubagentVendor } from "./rubatoSubagentVendor";\n'],
    ['  readonly item: SubagentItem;\n  readonly config: ServerConfig | null | undefined;\n}) {\n',
      '  readonly item: SubagentItem;\n  readonly config: ServerConfig | null | undefined;\n'
        + '  /** Rubato: the model, so a Rubato subagent draws its company\'s logo. */\n'
        + '  readonly model?: string | null | undefined;\n}) {\n', 'replace'],
    ['  const showBadge =\n    provider !== undefined &&\n',
      '  const showBadge =\n    rubatoSubagentVendor(driver, provider?.models, props.model) === null &&\n    provider !== undefined &&\n', 'replace'],
    ['        <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={15} />\n',
      '        <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} model={props.model} size={15} />\n', 'replace'],
    ['                <SubagentAvatar item={agent.item} config={configOf(agent.item)} />\n',
      '                <SubagentAvatar\n                  item={agent.item}\n                  config={configOf(agent.item)}\n                  model={agent.model ?? agent.modelSelection?.model}\n                />\n', 'replace'],
  ],
};
