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
    ['export function SubagentProviderMark(props: {\n  readonly provider: SubagentProvider;\n  readonly size: number;\n}) {\n  const { provider, showBadge, driver } = props.provider;\n  return showBadge && provider ? (\n',
      'export function SubagentProviderMark(props: {\n  readonly provider: SubagentProvider;\n  readonly size: number;\n  /** Rubato: the model, so a Rubato subagent draws its company\'s logo. */\n  readonly model?: string | null | undefined;\n}) {\n  const { provider, showBadge, driver } = props.provider;\n  const vendor = rubatoSubagentVendor(driver, provider?.models, props.model);\n  return vendor === null && showBadge && provider ? (\n', 'replace'],
    ['    <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={props.size} />\n',
      '    <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} model={props.model} size={props.size} />\n', 'replace'],
    ['export function SubagentProviderSegment(props: {\n  readonly provider: SubagentProvider;\n  readonly labels: ReadonlyArray<string>;\n}) {\n  const { provider } = props.provider;\n  const name = provider ? resolveProviderInstanceDisplayName(provider) : null;\n  return (\n    <View className="min-w-0 shrink flex-row items-center gap-1.5">\n      <SubagentProviderMark provider={props.provider} size={12} />\n',
      'export function SubagentProviderSegment(props: {\n  readonly provider: SubagentProvider;\n  readonly labels: ReadonlyArray<string>;\n  readonly model?: string | null | undefined;\n}) {\n  const { provider, driver } = props.provider;\n  const vendor = rubatoSubagentVendor(driver, provider?.models, props.model);\n  const name = vendor ?? (provider ? resolveProviderInstanceDisplayName(provider) : null);\n  return (\n    <View className="min-w-0 shrink flex-row items-center gap-1.5">\n      <SubagentProviderMark provider={props.provider} model={props.model} size={12} />\n', 'replace'],
    ['      <SubagentProviderSegment\n        provider={subagentProvider}\n        labels={[modelLabel, ...(effort ? [effort] : [])]}\n      />\n',
      '      <SubagentProviderSegment\n        provider={subagentProvider}\n        model={modelSlug}\n        labels={[modelLabel, ...(effort ? [effort] : [])]}\n      />\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-subagent-group.tsx': [
    ['function AgentMark({ environmentId, item }: { environmentId: EnvironmentId; item: SubagentItem }) {\n  return <SubagentProviderMark provider={useSubagentProvider(environmentId, item)} size={16} />;\n}\n',
      'function AgentMark({\n  environmentId,\n  item,\n  model,\n}: {\n  environmentId: EnvironmentId;\n  item: SubagentItem;\n  model?: string | null | undefined;\n}) {\n  return (\n    <SubagentProviderMark\n      provider={useSubagentProvider(environmentId, item)}\n      model={model}\n      size={16}\n    />\n  );\n}\n', 'replace'],
    ['      result: live?.result ?? item.result,\n      progress: live?.progress ?? item.progress,\n    };\n',
      '      result: live?.result ?? item.result,\n      progress: live?.progress ?? item.progress,\n      model: live?.model ?? null,\n      modelSelection: live?.modelSelection ?? null,\n    };\n', 'replace'],
    ['              <AgentMark item={agent} environmentId={props.environmentId} />\n',
      '              <AgentMark item={agent} model={agent.model ?? agent.modelSelection?.model} environmentId={props.environmentId} />\n', 'replace'],
  ],
};
