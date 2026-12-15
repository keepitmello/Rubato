// 스레드가 쓰는 모델을 보여주는 곳의 작은 아이콘 (새 사이드바 카드, 카드 호버 툴팁,
// 명령 팔레트의 스레드 검색 결과 — v0.1.11 에서 각각 sidebar/SidebarThreadRow.tsx 와
// CommandPaletteThreadItems.tsx 로 빠져나갔다). T3 는 스레드가 쓰는 제공자
// 인스턴스의 아이콘을 그리는데, Rubato 한 인스턴스에는 여러 회사의 모델이 실려 있어서
// 모든 Rubato 스레드가 앱 로고로 보였다. 모델 선택기와 같은 매핑(rubatoModelIcons)으로
// 스레드가 쓰는 모델의 회사 로고를 그린다. 모델을 모르면 기존 인스턴스 아이콘 그대로다.
// 채팅의 서브에이전트·팀원 아바타(묶음 머리와 각 줄)와 호버 카드도 같은 매핑으로 회사 로고를
// 그리고, 호버 카드는 "Anthropic · Opus 5.5"처럼 회사 이름을 앞에 붙인다.
export const sidebarModelIconOverlays = [
  'apps/web/src/components/sidebar/rubatoThreadModelIcon.ts',
  'apps/web/src/components/sidebar/rubatoThreadModelIcon.test.ts',
];

// 원본 해시는 upstream.json targets 에 있다.

export const sidebarModelIconEdits = {
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    ['import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";\n',
      'import { threadModelIcon } from "./rubatoThreadModelIcon";\n'],
    [
      '  const current = (\n    <ProviderInstanceIcon\n      driverKind={currentEntry.driverKind}',
      '  const ModelIcon = threadModelIcon(currentEntry.driverKind, props.thread.modelSelection.model);\n  const current = ModelIcon ? (\n    <ModelIcon className="size-3.5 shrink-0 opacity-60" aria-hidden />\n  ) : (\n    <ProviderInstanceIcon\n      driverKind={currentEntry.driverKind}',
      'replace',
    ],
    ['  const driverKind = providerEntry?.driverKind ?? null;\n',
      '  const driverKind = providerEntry?.driverKind ?? null;\n  const TooltipModelIcon = threadModelIcon(driverKind, thread.modelSelection.model);\n',
      'replace'],
    [
      '            <ProviderInstanceIcon\n              driverKind={driverKind}\n',
      '            {TooltipModelIcon ? (\n              <TooltipModelIcon className="size-3 shrink-0 opacity-60" aria-hidden />\n            ) : (\n            <ProviderInstanceIcon\n              driverKind={driverKind}\n',
      'replace',
    ],
    [
      '              iconClassName="size-3 shrink-0 opacity-60"\n            />\n            <div className="min-w-0 truncate text-foreground/75">\n              {showInstanceBadge && providerEntry',
      '              iconClassName="size-3 shrink-0 opacity-60"\n            />\n            )}\n            <div className="min-w-0 truncate text-foreground/75">\n              {showInstanceBadge && providerEntry',
      'replace',
    ],
  ],
  'apps/web/src/components/ThreadCommandSubtitle.tsx': [
    ['import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";\n',
      'import { threadModelIcon } from "./sidebar/rubatoThreadModelIcon";\n'],
    ['  driverKind?: ProviderDriverKind | null;\n',
      '  /** The thread\'s model slug; a Rubato thread shows its company glyph (rubatoThreadModelIcon.ts). */\n  model?: string | undefined;\n'],
    ['          <ProviderInstanceIcon\n            driverKind={props.driverKind}',
      '          {ModelIcon ? (\n            <ModelIcon className="size-3 shrink-0 opacity-70" aria-hidden />\n          ) : (\n          <ProviderInstanceIcon\n            driverKind={props.driverKind}',
      'replace'],
    ['            iconClassName="size-3 shrink-0 opacity-70"\n          />\n',
      '            iconClassName="size-3 shrink-0 opacity-70"\n          />\n          )}\n',
      'replace'],
    ['  const projectLabel = props.projectTitle?.trim() || null;\n',
      '  const ModelIcon =\n    props.driverKind != null && props.model ? threadModelIcon(props.driverKind, props.model) : null;\n'],
  ],
  // v0.1.11 moved the palette's thread description into CommandPaletteThreadItems.tsx.
  'apps/web/src/components/CommandPaletteThreadItems.tsx': [
    ['            driverKind={providerEntry?.driverKind ?? null}\n',
      '            model={thread.modelSelection.model}\n'],
  ],
  // A subagent's avatar in the chat (a folded group's strip and each row) draws its model's
  // company, not the Rubato instance's logo.
  'apps/web/src/components/chat/V2LifecycleRow.tsx': [
    ['import { ProviderInstanceIcon, providerTextColor } from "./ProviderInstanceIcon";\n',
      'import type { Icon } from "../Icons";\nimport { threadModelIcon } from "../sidebar/rubatoThreadModelIcon";\n'],
    ['function SubagentAvatar({\n  driver,\n',
      'function SubagentAvatar({\n  modelIcon: ModelIcon,\n  driver,\n', 'replace'],
    ['  anyInstanceBadge: boolean;\n  status?: OrchestrationV2TurnItem["status"] | undefined;\n  plain?: boolean | undefined;\n}) {\n',
      '  anyInstanceBadge: boolean;\n  status?: OrchestrationV2TurnItem["status"] | undefined;\n  plain?: boolean | undefined;\n'
        + '  /** Rubato: the model\'s company logo, drawn in place of the provider instance\'s. */\n'
        + '  modelIcon?: Icon | null | undefined;\n}) {\n', 'replace'],
    ['      {driver ? (\n        <ProviderInstanceIcon\n',
      '      {ModelIcon ? (\n        <ModelIcon className={plain ? "size-4 text-foreground" : "size-3.5 text-foreground"} />\n      ) : driver ? (\n        <ProviderInstanceIcon\n', 'replace'],
    ['  driver,\n  remote,\n  ...props\n}: {\n',
      '  driver,\n  remote,\n  model,\n  ...props\n}: {\n', 'replace'],
    ['  remote?: OrchestrationV2RemoteTaskChild | undefined;\n  status?: OrchestrationV2TurnItem["status"] | undefined;\n  plain?: boolean | undefined;\n}) {\n',
      '  remote?: OrchestrationV2RemoteTaskChild | undefined;\n  status?: OrchestrationV2TurnItem["status"] | undefined;\n  plain?: boolean | undefined;\n'
        + '  /** Rubato: the subagent\'s model, so a Rubato subagent draws its company\'s logo. */\n'
        + '  model?: string | null | undefined;\n}) {\n', 'replace'],
    ['  const anyInstanceBadge = useAtomValue(providersAtom, (providers) =>\n',
      '  const modelDriver = providerDriver ?? (remote === undefined ? driver : undefined) ?? null;\n'
        + '  const ModelIcon = model ? threadModelIcon(modelDriver, model) : null;\n'],
    ['      showBadge={showBadge}\n      anyInstanceBadge={anyInstanceBadge}\n',
      '      showBadge={ModelIcon ? false : showBadge}\n      anyInstanceBadge={anyInstanceBadge}\n      modelIcon={ModelIcon}\n', 'replace'],
    ['        remote={remote}\n        plain\n',
      '        remote={remote}\n        plain\n        model={agent?.model ?? agent?.modelSelection?.model}\n', 'replace'],
    [
      '  const labelColor = providerTextColor(\n    entry?.driverKind ?? ProviderDriverKind.make(props.instanceId),\n  );\n',
      '  const labelColor = providerTextColor(\n    entry?.driverKind ?? ProviderDriverKind.make(props.instanceId),\n  );\n'
        + '  const ModelIcon = model ? threadModelIcon(entry?.driverKind ?? null, model) : null;\n',
      'replace',
    ],
    [
      '          <ProviderInstanceIcon\n'
        + '            driverKind={entry?.driverKind ?? ProviderDriverKind.make(props.instanceId)}\n'
        + '            displayName={entry?.displayName ?? props.instanceId}\n'
        + '            accentColor={entry?.accentColor}\n'
        + '            acpRegistryAgentId={entry?.acpRegistryAgentId}\n'
        + '            acpRegistryIconUrl={entry?.acpRegistryIconUrl}\n'
        + '            showBadge={showBadge}\n'
        + '            size="compact"\n'
        + '            iconClassName={cn(showBadge && "opacity-60")}\n'
        + '            indicatorBackground="var(--background)"\n'
        + '          />\n',
      '          {ModelIcon ? (\n'
        + '            <ModelIcon className={cn("size-3.5 shrink-0", showBadge && "opacity-60")} aria-hidden />\n'
        + '          ) : (\n'
        + '            <ProviderInstanceIcon\n'
        + '              driverKind={entry?.driverKind ?? ProviderDriverKind.make(props.instanceId)}\n'
        + '              displayName={entry?.displayName ?? props.instanceId}\n'
        + '              accentColor={entry?.accentColor}\n'
        + '              acpRegistryAgentId={entry?.acpRegistryAgentId}\n'
        + '              acpRegistryIconUrl={entry?.acpRegistryIconUrl}\n'
        + '              showBadge={showBadge}\n'
        + '              size="compact"\n'
        + '              iconClassName={cn(showBadge && "opacity-60")}\n'
        + '              indicatorBackground="var(--background)"\n'
        + '            />\n'
        + '          )}\n',
      'replace',
    ],
  ],
  // A subagent's hover card names its model's company beside that company's logo.
  'apps/web/src/components/chat/SubagentTooltipContent.tsx': [
    ['import { cn } from "~/lib/utils";\n',
      'import { threadModelIcon } from "../sidebar/rubatoThreadModelIcon";\nimport { subagentCompanyLabel } from "../rubatoAgentPanelModel";\n'],
    ['  const driver = props.provider?.driver ?? props.driver;\n',
      '  const driver = props.provider?.driver ?? props.driver;\n'
        + '  const ModelIcon = driver && modelSlug ? threadModelIcon(driver, modelSlug) : null;\n'
        + '  const company = driver === "rubato-pi" ? subagentCompanyLabel(modelSlug) : null;\n', 'replace'],
    ['        {driver ? (\n          <ProviderInstanceIcon\n',
      '        {ModelIcon ? (\n          <ModelIcon className="size-3 shrink-0 opacity-60" aria-hidden />\n        ) : driver ? (\n          <ProviderInstanceIcon\n', 'replace'],
    ['            {showInstanceBadge ? `${modelLabel} · ${entry.displayName}` : modelLabel}\n',
      '            {company\n              ? `${company} · ${modelLabel}`\n              : showInstanceBadge\n                ? `${modelLabel} · ${entry.displayName}`\n                : modelLabel}\n', 'replace'],
  ],
};
