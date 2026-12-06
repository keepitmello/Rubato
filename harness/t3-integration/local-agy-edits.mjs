// Local Antigravity: an Antigravity instance whose environment sets RUBATO_LOCAL_AGY_AGENT
// drives the user's own official `agy` CLI with that agy agent.
//
// Two account modes are supported:
//   - Default (no RUBATO_LOCAL_AGY_ISOLATED): uses the login `agy` already holds under HOME,
//     never authenticates or signs out on agy's behalf.
//   - Isolated (RUBATO_LOCAL_AGY_ISOLATED=1): uses T3's per-instance `--gemini-dir` profile
//     and browser Google sign-in (`authFlow.controller`) so users can sign in multiple Google
//     accounts like Claude multi-account, while sharing `~/.gemini/config/{agents,skills,mcp_config.json}`.
//
// Both modes always identify as `t3-code`, verify the agent exists via `agy agents`, filter to
// Gemini models labelled with the instance name, and disable background text
// generation. Instances without RUBATO_LOCAL_AGY_AGENT keep upstream's behavior.
const driver = 'apps/server/src/provider/Drivers/AntigravityDriver.ts';
const support = 'apps/server/src/provider/acp/AntigravityAcpSupport.ts';

export const localAgyOverlays = [
  'apps/server/src/provider/RubatoLocalAgy.ts',
  'apps/server/src/orchestration-v2/RubatoLegacyAgyMigration.ts',
  'apps/server/src/orchestration-v2/RubatoLegacyAgyMigration.test.ts',
  'apps/server/src/provider/RubatoAgyLogin.ts',
  'apps/server/src/provider/RubatoAgyLogin.test.ts',
  'apps/server/src/provider/RubatoAgyTools.ts',
  'apps/server/src/provider/RubatoAgyTools.test.ts',
  'apps/server/src/provider/RubatoAgySkills.ts',
  'apps/server/src/provider/RubatoAgySkills.test.ts',
  'apps/server/src/provider/Drivers/RubatoLocalAgyDriver.test.ts',
  'apps/server/src/provider/antigravityUsageLimits.ts',
  'apps/server/src/provider/antigravityUsageLimits.test.ts',
  'apps/server/src/preview/RubatoPortScannerFilter.ts',
  'apps/server/src/preview/RubatoPortScannerFilter.test.ts',
  'apps/web/src/components/chat/rubatoToolPresentation.ts',
  'apps/web/src/components/chat/rubatoToolPresentation.test.ts',
  'apps/web/src/components/chat/RubatoToolLabel.tsx',
  'apps/mobile/src/lib/rubatoToolPresentation.ts',
  'apps/mobile/src/lib/rubatoToolPresentation.test.ts',
  'apps/mobile/src/features/threads/RubatoMobileToolLabel.tsx',
];

export const localAgyEdits = {
  // Official agy exposes Rubato's MCP server tools as `Run mcp_rubato-tools_<tool>` with kind
  // `other`. Normalize them into native command/read/file_change/summary rows before projection.
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts': [
    [
      '  normalizeAntigravityToolCall,\n} from "../../provider/acp/AntigravityProtocol.ts";\n',
      '  normalizeAntigravityToolCall,\n} from "../../provider/acp/AntigravityProtocol.ts";\nimport { normalizeRubatoAgyToolCall } from "../../provider/RubatoAgyTools.ts";\n',
      'replace',
    ],
    [
      '  readonly onSessionEvent?: AcpAdapterV2Flavor["onSessionEvent"];\n',
      '  readonly onSessionEvent?: AcpAdapterV2Flavor["onSessionEvent"];\n  readonly rewriteUserText?: AcpAdapterV2Flavor["rewriteUserText"];\n',
      'replace',
    ],
    [
      '    ...(options.onSessionEvent === undefined ? {} : { onSessionEvent: options.onSessionEvent }),\n',
      '    ...(options.onSessionEvent === undefined ? {} : { onSessionEvent: options.onSessionEvent }),\n    ...(options.rewriteUserText === undefined ? {} : { rewriteUserText: options.rewriteUserText }),\n',
      'replace',
    ],
    [
      '    normalizeToolCall: normalizeAntigravityToolCall,\n',
      '    normalizeToolCall: (toolCall) => normalizeRubatoAgyToolCall(normalizeAntigravityToolCall(toolCall)),\n',
      'replace',
    ],
  ],
  'packages/provider-acp/src/server/adapter.ts': [
    [
      '      return {\n        ...base,\n        type: "dynamic_tool",\n        toolName: toolCall.title ?? toolCall.kind ?? null,\n',
      '      return {\n        ...base,\n        type: "dynamic_tool",\n        toolName:\n          (typeof toolCall.data.rubatoToolName === "string" &&\n          toolCall.data.rubatoToolName.length > 0\n            ? toolCall.data.rubatoToolName\n            : undefined) ??\n          toolCall.title ??\n          toolCall.kind ??\n          null,\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/TimelineToolActivityIcon.tsx': [
    [
      '  CircleAlertIcon,\n  EyeIcon,\n',
      '  CircleAlertIcon,\n  ClockIcon,\n  EyeIcon,\n',
      'replace',
    ],
    [
      '  HammerIcon,\n  WrenchIcon,\n',
      '  HammerIcon,\n  ImageIcon,\n  WrenchIcon,\n',
      'replace',
    ],
    [
      '  | "circle-alert"\n  | "computer"\n',
      '  | "circle-alert"\n  | "clock"\n  | "computer"\n',
      'replace',
    ],
    [
      '  | "hammer"\n  | "message-circle"\n',
      '  | "hammer"\n  | "image"\n  | "message-circle"\n',
      'replace',
    ],
    [
      '    case "circle-alert":\n      return <CircleAlertIcon className={className} aria-hidden />;\n',
      '    case "circle-alert":\n      return <CircleAlertIcon className={className} aria-hidden />;\n    case "clock":\n      return <ClockIcon className={className} aria-hidden />;\n',
      'replace',
    ],
    [
      '    case "hammer":\n      return <HammerIcon className={className} aria-hidden />;\n',
      '    case "hammer":\n      return <HammerIcon className={className} aria-hidden />;\n    case "image":\n      return <ImageIcon className={className} aria-hidden />;\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/TimelineWorkEntryRow.logic.ts': [
    [
      'import { type WorkEntryIconName } from "./TimelineToolActivityIcon";\n',
      'import { type WorkEntryIconName } from "./TimelineToolActivityIcon";\nimport { rubatoWorkEntryIconName } from "./rubatoToolPresentation";\n',
      'replace',
    ],
    [
      '  if (workEntry.toolSurface) return workEntry.toolSurface;\n',
      '  if (workEntry.toolSurface) return workEntry.toolSurface;\n  const rubatoIcon = rubatoWorkEntryIconName(workEntry);\n  if (rubatoIcon) return rubatoIcon;\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/TimelineWorkEntryRow.tsx': [
    [
      '  thoughtPreviewMarkdown,\n} from "./TimelineWorkEntryRow.logic";\n',
      '  thoughtPreviewMarkdown,\n} from "./TimelineWorkEntryRow.logic";\nimport { workEntryDurationLabel } from "./rubatoToolPresentation";\nimport { RubatoToolLabel } from "./RubatoToolLabel";\n',
      'replace',
    ],
    [
      '              ) : (\n                previewText\n              )}\n',
      '              ) : (\n                <RubatoToolLabel text={previewText} />\n              )}\n',
      'replace',
    ],
    [
      '          {canExpandProjectedItem ? (\n            <span\n              className={cn(\n                "flex size-4 shrink-0 items-center justify-center",\n                wrapLabel && "mt-1",\n              )}\n              aria-hidden\n            >\n              <ChevronRightIcon\n                className={cn(\n                  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",\n                  expanded && "rotate-90",\n                )}\n              />\n            </span>\n          ) : null}\n',
      '          {(() => {\n            const durationLabel = workEntryDurationLabel(workEntry);\n            return durationLabel ? (\n              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/65">\n                {durationLabel}\n              </span>\n            ) : null;\n          })()}\n          {canExpandProjectedItem ? (\n            <span\n              className={cn(\n                "flex size-4 shrink-0 items-center justify-center",\n                wrapLabel && "mt-1",\n              )}\n              aria-hidden\n            >\n              <ChevronRightIcon\n                className={cn(\n                  "size-3 shrink-0 text-icon-muted transition-[transform,opacity] duration-200",\n                  expanded\n                    ? "rotate-90 opacity-70"\n                    : "opacity-25 group-hover/timeline-row:opacity-75",\n                )}\n              />\n            </span>\n          ) : null}\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/MessagesTimeline.logic.ts': [
    [
      'import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";\n',
      'import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";\nimport { rubatoWorkGroupIconName } from "./rubatoToolPresentation";\nimport { workEntryIconName } from "./TimelineWorkEntryRow.logic";\nimport type { WorkEntryIconName } from "./TimelineToolActivityIcon";\n',
      'replace',
    ],
    [
      '      toolSurface?: WorkLogEntry["toolSurface"];\n      toolIcon?: WorkLogEntry["toolIcon"];\n',
      '      toolSurface?: WorkLogEntry["toolSurface"];\n      rubatoIconName?: WorkEntryIconName;\n      toolIcon?: WorkLogEntry["toolIcon"];\n',
      'replace',
    ],
    [
      '          const groupToolSurface =\n',
      '          const groupRubatoIcon =\n            summaryKind === "other" || summaryKind === "mixed"\n              ? rubatoWorkGroupIconName(visibleGroupedEntries, workEntryIconName)\n              : undefined;\n          const groupToolSurface =\n',
      'replace',
    ],
    [
      '            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),\n',
      '            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),\n            ...(groupRubatoIcon ? { rubatoIconName: groupRubatoIcon } : {}),\n',
      'replace',
    ],
    [
      '        a.toolSurface === bw.toolSurface &&\n',
      '        a.toolSurface === bw.toolSurface &&\n        a.rubatoIconName === bw.rubatoIconName &&\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/TimelineWorkGroupRows.tsx': [
    [
      '        active={animated && !shimmer}\n      />\n',
      '        active={animated && !shimmer}\n        live={animated}\n      />\n',
      'replace',
    ],
    [
      '  active = false,\n  highlighted = false,\n}: {\n',
      '  active = false,\n  live = false,\n  highlighted = false,\n}: {\n',
      'replace',
    ],
    [
      '  active?: boolean;\n  highlighted?: boolean;\n}) {\n',
      '  active?: boolean;\n  live?: boolean;\n  highlighted?: boolean;\n}) {\n',
      'replace',
    ],
    [
      '              failed\n                ? failedToolIconClassName\n                : highlighted\n                  ? "text-foreground"\n                  : "text-icon-muted",\n',
      '              failed\n                ? failedToolIconClassName\n                : live || highlighted\n                  ? "text-primary"\n                  : "text-icon-muted",\n',
      'replace',
    ],
    [
      '            muted={!highlighted}\n',
      '            muted={!highlighted && !live}\n',
      'replace',
    ],
    [
      '      iconName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}\n',
      '      iconName={row.toolSurface ?? row.rubatoIconName ?? toolGroupSummaryIconName(row.summaryKind)}\n',
      'replace',
    ],
  ],
  'apps/web/src/session-logic.ts': [
    [
      'import { formatReadToolLabel, formatSearchToolLabel } from "@t3tools/shared/toolActivityCopy";\n',
      'import { formatReadToolLabel, formatSearchToolLabel } from "@t3tools/shared/toolActivityCopy";\nimport { formatRubatoDynamicToolLabel } from "./components/chat/rubatoToolPresentation";\n',
      'replace',
    ],
    [
      '    case "dynamic_tool": {\n      const classified = classifyToolActivity({\n        itemType: "dynamic_tool_call",\n        data: { toolName: item.toolName ?? undefined, input: item.input },\n      });\n      const [readPath] = collectToolFilePaths({ input: item.input });\n      return {\n        ...common,\n        label:\n          title ??\n          (classified === "read"\n            ? formatReadToolLabel(readPath ?? "", 0, resolve)\n            : classified === "search"\n              ? (formatSearchToolLabel({ input: item.input }, resolve) ??\n                item.toolName ??\n                resolve(msg({ context: "noun" })`Tool call`))\n              : (item.toolName ?? resolve(msg({ context: "noun" })`Tool call`))),\n        toolTitle: title ?? item.toolName ?? resolve(msg({ context: "noun, a tool title" })`Tool`),\n        toolData: { input: item.input, output: item.output },\n      };\n    }\n',
      '    case "dynamic_tool": {\n      const rubatoLabel = formatRubatoDynamicToolLabel(item, resolve);\n      const classified = classifyToolActivity({\n        itemType: "dynamic_tool_call",\n        data: { toolName: item.toolName ?? undefined, input: item.input },\n      });\n      const [readPath] = collectToolFilePaths({ input: item.input });\n      return {\n        ...common,\n        label:\n          rubatoLabel ??\n          title ??\n          (classified === "read"\n            ? formatReadToolLabel(readPath ?? "", 0, resolve)\n            : classified === "search"\n              ? (formatSearchToolLabel({ input: item.input }, resolve) ??\n                item.toolName ??\n                resolve(msg({ context: "noun" })`Tool call`))\n              : (item.toolName ?? resolve(msg({ context: "noun" })`Tool call`))),\n        toolTitle:\n          rubatoLabel ??\n          title ??\n          item.toolName ??\n          resolve(msg({ context: "noun, a tool title" })`Tool`),\n        toolData: { input: item.input, output: item.output },\n      };\n    }\n',
      'replace',
    ],
  ],
  'apps/mobile/src/lib/threadActivity.ts': [
    [
      '  formatSearchToolLabel,\n} from "@t3tools/shared/toolActivityCopy";\n',
      '  formatSearchToolLabel,\n} from "@t3tools/shared/toolActivityCopy";\nimport { formatRubatoMobileDynamicToolLabel, rubatoMobileTurnItemIconName, rubatoMobileWorkGroupIconName } from "./rubatoToolPresentation";\n',
      'replace',
    ],
    [
      '    | "agent"\n    | "alert"\n    | "browser"\n',
      '    | "agent"\n    | "alert"\n    | "brain"\n    | "browser"\n    | "clock"\n',
      'replace',
    ],
    [
      '    | "hammer"\n    | "lock"\n',
      '    | "hammer"\n    | "image"\n    | "lock"\n',
      'replace',
    ],
    [
      '      readonly toolSurface?: WorkLogPresentationEntry["toolSurface"];\n      readonly toolIcon?: WorkLogPresentationEntry["toolIcon"];\n',
      '      readonly toolSurface?: WorkLogPresentationEntry["toolSurface"];\n      readonly rubatoIcon?: ThreadFeedActivity["icon"];\n      readonly toolIcon?: WorkLogPresentationEntry["toolIcon"];\n',
      'replace',
    ],
    [
      '  if (item.type === "dynamic_tool") {\n    const classified = classifyToolActivity({',
      '  if (item.type === "command_execution" || item.type === "dynamic_tool") {\n    const rubatoIcon = rubatoMobileTurnItemIconName(item);\n    if (rubatoIcon) return rubatoIcon;\n  }\n  if (item.type === "dynamic_tool") {\n    const classified = classifyToolActivity({',
      'replace',
    ],
    [
      '  const title =\n    (item.type === "dynamic_tool"\n      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)\n      : undefined) ?? item.title?.trim();\n',
      '  const rubatoMobileLabel =\n    item.type === "dynamic_tool" ? formatRubatoMobileDynamicToolLabel(item, resolve) : undefined;\n  if (rubatoMobileLabel) return rubatoMobileLabel;\n  const title =\n    (item.type === "dynamic_tool"\n      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)\n      : undefined) ?? item.title?.trim();\n',
      'replace',
    ],
    [
      '    summaryKind: toolGroupSummaryKind(\n      (live ? [latestActivity] : activities).map((activity) => activity.workEntry),\n    ),\n    ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),\n',
      '    ...(() => {\n      const groupSummaryKind = toolGroupSummaryKind(\n        (live ? [latestActivity] : activities).map((activity) => activity.workEntry),\n      );\n      const groupRubatoIcon =\n        groupSummaryKind === "other" ||\n        groupSummaryKind === "mixed" ||\n        groupSummaryKind === "dynamic-tool"\n          ? rubatoMobileWorkGroupIconName(live ? [latestActivity] : activities)\n          : undefined;\n      return {\n        summaryKind: groupSummaryKind,\n        ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),\n        ...(groupRubatoIcon ? { rubatoIcon: groupRubatoIcon } : {}),\n      };\n    })(),\n',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    [
      '        toolSurface={entry.toolSurface}\n        toolIcon={entry.toolIcon}\n',
      '        toolSurface={entry.toolSurface}\n        rubatoIcon={entry.rubatoIcon}\n        toolIcon={entry.toolIcon}\n',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/thread-work-log.tsx': [
    [
      'import { ThreadCommandOutput, useCommandOutputStreaming } from "./thread-command-output";\n',
      'import { ThreadCommandOutput, useCommandOutputStreaming } from "./thread-command-output";\nimport { mobileActivityDurationLabel } from "../../lib/rubatoToolPresentation";\nimport { RubatoMobileToolLabel } from "./RubatoMobileToolLabel";\n',
      'replace',
    ],
    [
      '    case "alert":\n      return { ios: "exclamationmark.triangle", android: "error" };\n',
      '    case "alert":\n      return { ios: "exclamationmark.triangle", android: "error" };\n    case "brain":\n      return "brain";\n',
      'replace',
    ],
    [
      '    case "check":\n      return { ios: "checkmark", android: "check" };\n',
      '    case "check":\n      return { ios: "checkmark", android: "check" };\n    case "clock":\n      return "clock";\n',
      'replace',
    ],
    [
      '    case "hammer":\n      return { ios: "hammer", android: "construction" };\n',
      '    case "hammer":\n      return { ios: "hammer", android: "construction" };\n    case "image":\n      return "photo";\n',
      'replace',
    ],
    [
      '            <WorkLogLabel\n              tone={isUsageLimit ? "warning" : iconIsDestructive ? "danger" : "default"}\n            >\n              {displayText}\n',
      '            <WorkLogLabel\n              tone={isUsageLimit ? "warning" : iconIsDestructive ? "danger" : "default"}\n            >\n              <RubatoMobileToolLabel\n                text={displayText}\n                tone={isUsageLimit ? "warning" : iconIsDestructive ? "danger" : "default"}\n              />\n',
      'replace',
    ],
    [
      '          <View className="h-4 w-4 items-center justify-center">\n            {canExpand ? (\n',
      '          {(() => {\n            const durationLabel = mobileActivityDurationLabel(row);\n            return durationLabel ? (\n              <Text\n                selectable={false}\n                className="pr-1 text-2xs text-foreground-muted/65"\n                style={{ fontVariant: ["tabular-nums"] }}\n              >\n                {durationLabel}\n              </Text>\n            ) : null;\n          })()}\n          <View className="h-4 w-4 items-center justify-center">\n            {canExpand ? (\n',
      'replace',
    ],
    [
      '  readonly toolSurface?: import("@t3tools/contracts").ToolActivitySurface;\n  readonly toolIcon?: ToolActivityIcon;\n',
      '  readonly toolSurface?: import("@t3tools/contracts").ToolActivitySurface;\n  readonly rubatoIcon?: ThreadFeedActivity["icon"];\n  readonly toolIcon?: ToolActivityIcon;\n',
      'replace',
    ],
    [
      '  const icon =\n    props.summaryToolIcon ??\n    (props.toolSurface\n      ? workRowSymbolName(props.toolSurface)\n      : toolGroupSummarySymbolName(props.summaryKind));\n',
      '  const icon =\n    props.summaryToolIcon ??\n    (props.toolSurface\n      ? workRowSymbolName(props.toolSurface)\n      : props.rubatoIcon\n        ? workRowSymbolName(props.rubatoIcon)\n        : toolGroupSummarySymbolName(props.summaryKind));\n',
      'replace',
    ],
  ],
  // agy acp runs behind Rubato's approval wrapper (agy-acp-approval.mjs), so agy is a grandchild
  // of the T3 server rather than a direct child (`ppid === serverPid`). Hide internal agy / bridge
  // listening ports from the thread's Servers list while keeping user-started dev servers visible.
  'apps/server/src/preview/PortScanner.ts': [
    [
      'import * as ProcessRunner from "../processRunner.ts";\n',
      'import * as ProcessRunner from "../processRunner.ts";\nimport { isInternalAgentProcess } from "./RubatoPortScannerFilter.ts";\n',
      'replace',
    ],
    [
      '            isAgentCli: isServerSpawnedChild(Number(match[2]), serverPid, launcherPid),\n',
      '            isAgentCli:\n              isServerSpawnedChild(Number(match[2]), serverPid, launcherPid) ||\n              isInternalAgentProcess(match[3]!),\n',
      'replace',
    ],
    [
      '      return [\n        pid,\n        { threadId, isAgentCli: isServerSpawnedChild(parent, process.pid, launcherPid) },\n      ] as const;\n',
      '      const cmdline = yield* fileSystem.readFileString(`/proc/${pid}/cmdline`).pipe(\n        Effect.orElseSucceed(() => ""),\n      );\n      return [\n        pid,\n        {\n          threadId,\n          isAgentCli:\n            isServerSpawnedChild(parent, process.pid, launcherPid) ||\n            isInternalAgentProcess(cmdline),\n        },\n      ] as const;\n',
      'replace',
    ],
  ],
  // agy 1.5.16 keeps a Google sign-in in one OS keyring entry for every profile, and ignores both
  // switches T3 sets to avoid it (AGY_ACP_FORCE_FILE_STORAGE, a fake SSH_CONNECTION): a second
  // account's sign-in replaced the first one's. AGY_CLI_FORCE_FILE_TOKEN_STORAGE keeps it in the
  // profile's own file, where the usage probe reads it.
  'apps/server/src/provider/antigravityAuthSupport.ts': [
    [
      '  "AGY_ACP_FORCE_FILE_STORAGE",\n',
      '  "AGY_ACP_FORCE_FILE_STORAGE",\n  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",\n',
      'replace',
    ],
    [
      '    AGY_ACP_FORCE_FILE_STORAGE: "1",\n',
      '    AGY_ACP_FORCE_FILE_STORAGE: "1",\n    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",\n',
      'replace',
    ],
  ],
  'apps/server/src/provider/antigravityAuthSupport.test.ts': [
    [
      '      AGY_ACP_FORCE_FILE_STORAGE: "0",\n',
      '      AGY_ACP_FORCE_FILE_STORAGE: "0",\n      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0",\n',
      'replace',
    ],
    [
      '        AGY_ACP_FORCE_FILE_STORAGE: "1",\n',
      '        AGY_ACP_FORCE_FILE_STORAGE: "1",\n        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",\n',
      'replace',
    ],
  ],
  // Upstream removed Antigravity usage-limit probing in 96423cb5e2 (#43026). Rubato ships
  // antigravityUsageLimits.ts as an overlay and restores its provider/driver wiring here so
  // local Antigravity subscription bars stay visible on the Usage Limits page.
  'apps/server/src/provider/AntigravityProvider.ts': [
    [
      '  type ServerProviderSlashCommand,\n} from "@t3tools/contracts";\n',
      '  type ServerProviderSlashCommand,\n  type ServerProviderUsageLimits,\n} from "@t3tools/contracts";\n',
      'replace',
    ],
    [
      'import * as DateTime from "effect/DateTime";\n',
      'import * as Context from "effect/Context";\nimport * as DateTime from "effect/DateTime";\nimport * as Deferred from "effect/Deferred";\nimport * as FiberHandle from "effect/FiberHandle";\n',
      'replace',
    ],
    [
      'import { antigravityThinkingConfig } from "./acp/AntigravityAcpSupport.ts";\n',
      'import { resolveUsageLimitsAfterProbe } from "@t3tools/provider-core/server/usageLimits";\nimport { antigravityThinkingConfig } from "./acp/AntigravityAcpSupport.ts";\n',
      'replace',
    ],
    [
      'const AUTH_UNCHECKED_MESSAGE =\n  "Antigravity is installed. Google account access is not checked yet.";\n',
      'const AUTH_UNCHECKED_MESSAGE =\n  "Antigravity is installed. Google account access is not checked yet.";\nconst PublishingUsage = Context.Reference<boolean>("t3/provider/AntigravityPublishingUsage", {\n  defaultValue: () => false,\n});\n',
      'replace',
    ],
    [
      '  readonly supportsTextGeneration: Effect.Effect<boolean>;\n',
      '  readonly supportsTextGeneration: Effect.Effect<boolean>;\n  readonly probeUsage?: Effect.Effect<ServerProviderUsageLimits>;\n  readonly clearUsage?: Effect.Effect<void>;\n',
      'replace',
    ],
    [
      '  const getSnapshot = SubscriptionRef.get(metadata).pipe(\n    Effect.flatMap((state) => options.stampIdentity(state.draft)),\n  );\n',
      '  const getSnapshot = SubscriptionRef.get(metadata).pipe(\n    Effect.flatMap((state) => options.stampIdentity(state.draft)),\n  );\n\n' +
      '  const usageRead = yield* FiberHandle.make();\n' +
      '  const republish = yield* Deferred.make<Effect.Effect<ServerProvider>>();\n' +
      '  const scope = yield* Effect.scope;\n' +
      '  const refreshUsage = Effect.fn("AntigravityProvider.refreshUsage")(function* () {\n' +
      '    if (!options.probeUsage || (yield* PublishingUsage)) return;\n' +
      '    yield* FiberHandle.run(\n' +
      '      usageRead,\n' +
      '      options.probeUsage.pipe(\n' +
      '        Effect.flatMap((probed) =>\n' +
      '          SubscriptionRef.update(metadata, (state) => ({\n' +
      '            ...state,\n' +
      '            draft: {\n' +
      '              ...state.draft,\n' +
      '              usageLimits: resolveUsageLimitsAfterProbe({\n' +
      '                published: state.draft.usageLimits,\n' +
      '                probed,\n' +
      '              }),\n' +
      '            },\n' +
      '          })),\n' +
      '        ),\n' +
      '        Effect.andThen(\n' +
      '          Deferred.await(republish).pipe(\n' +
      '            Effect.flatten,\n' +
      '            Effect.provideService(PublishingUsage, true),\n' +
      '            Effect.ignoreCause({ log: true }),\n' +
      '            Effect.forkIn(scope),\n' +
      '          ),\n' +
      '        ),\n' +
      '      ),\n' +
      '      { onlyIfMissing: true, startImmediately: false },\n' +
      '    );\n' +
      '  });\n' +
      '  const resetUsage = Effect.gen(function* () {\n' +
      '    yield* FiberHandle.clear(usageRead);\n' +
      '    if (options.clearUsage) yield* options.clearUsage;\n' +
      '  });\n',
      'replace',
    ],
    [
      '          checkedAt: updatedAt,\n          ...(missingInstallation\n',
      '          checkedAt: updatedAt,\n          usageLimits: missingInstallation ? undefined : draft.usageLimits,\n          ...(missingInstallation\n',
      'replace',
    ],
    [
      '    return yield* options.stampIdentity(next.draft);\n  });\n',
      '    if (initialized !== undefined) yield* refreshUsage();\n    return yield* options.stampIdentity(next.draft);\n  });\n',
      'replace',
    ],
    [
      '  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (\n',
      '  yield* Deferred.succeed(republish, managed.refresh);\n\n  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (\n',
      'replace',
    ],
    [
      '    yield* rememberRuntimeModes(previousModes, supportedRuntimeModes);\n  });\n',
      '    yield* rememberRuntimeModes(previousModes, supportedRuntimeModes);\n    if (!(yield* SubscriptionRef.get(metadata)).draft.usageLimits) yield* refreshUsage();\n  });\n',
      'replace',
    ],
    [
      '  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* () {\n    if (!settings.enabled) return;\n',
      '  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* () {\n    yield* resetUsage;\n    if (!settings.enabled) return;\n',
      'replace',
    ],
    [
      '          supportedRuntimeModes: RUNTIME_MODES_WITHOUT_AUTO,\n          supportsTextGeneration: false,\n        },\n      } satisfies AntigravityProviderState,\n    ]);\n',
      '          supportedRuntimeModes: RUNTIME_MODES_WITHOUT_AUTO,\n          supportsTextGeneration: false,\n          usageLimits: undefined,\n        },\n      } satisfies AntigravityProviderState,\n    ]);\n',
      'replace',
    ],
    [
      '    onSignedOut: clearAccountMetadata(),\n',
      '    onSignedIn: resetUsage.pipe(\n' +
      '      Effect.andThen(\n' +
      '        SubscriptionRef.update(metadata, (state) => {\n' +
      '          const { usageLimits: _previousAccount, ...draft } = state.draft;\n' +
      '          return { ...state, draft };\n' +
      '        }),\n' +
      '      ),\n' +
      '      Effect.andThen(\n' +
      '        Deferred.await(republish).pipe(\n' +
      '          Effect.flatten,\n' +
      '          Effect.provideService(PublishingUsage, true),\n' +
      '        ),\n' +
      '      ),\n' +
      '      Effect.asVoid,\n' +
      '    ),\n' +
      '    onSignedOut: clearAccountMetadata(),\n',
      'replace',
    ],
  ],
  'packages/shared/src/usageLimits.ts': [
    [
      '    case "codex": {\n',
      '    case "antigravity": {\n' +
      '      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];\n' +
      '      return exhausted.find((window) => {\n' +
      '        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];\n' +
      '        return (\n' +
      '          pool === undefined ||\n' +
      '          family === undefined ||\n' +
      '          pool === family ||\n' +
      '          (pool === "3p" && (family === "claude" || family === "gpt"))\n' +
      '        );\n' +
      '      });\n' +
      '    }\n' +
      '    case "codex": {\n',
      'replace',
    ],
    [
      'export function displayLimitWindows(pool: LimitPool) {\n  if (pool.driver !== "cursor") return pool.windows;\n',
      'export function displayLimitWindows(pool: LimitPool) {\n' +
      '  if (pool.driver === "antigravity") {\n' +
      '    return [...pool.windows].sort(\n' +
      '      (left, right) =>\n' +
      '        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||\n' +
      '        left.id\n' +
      '          .replace(/-(5h|weekly|quota)$/, "")\n' +
      '          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||\n' +
      '        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind],\n' +
      '    );\n' +
      '  }\n' +
      '  if (pool.driver !== "cursor") return pool.windows;\n',
      'replace',
    ],
  ],
  [support]: [
    [
      '  readonly authMethod?: AntigravityAuthMethod;\n',
      '  readonly authMethod?: AntigravityAuthMethod;\n' +
      '  /** Rely on the login the agy CLI already holds: no eager or on-demand authenticate. */\n' +
      '  readonly useExistingLogin?: boolean;\n',
      'replace',
    ],
    [
      '      authenticateEagerly: true,',
      '      authenticateEagerly: !input.useExistingLogin,\n' +
      '      ...(input.useExistingLogin ? { authenticateOnAuthRequired: false } : {}),',
      'replace',
    ],
  ],
  [driver]: [
    [
      'import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";\n',
      'import { HttpClient } from "effect/http";\n' +
      'import { makeAntigravityUsageProbe } from "../antigravityUsageLimits.ts";\n' +
      'import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";\n' +
      'import * as SqlClient from "effect/sql/SqlClient";\n' +
      'import { agyLeadPrompt, agyThreadPrompt, AgyPromptFileError } from "../RubatoAgyThreadPrompt.ts";\n' +
      'import { installLeadSnapshotAgent, installPromptAgent, verifyProfileAgent } from "../agyPrompt.mjs";\n' +
      'import { hasLocalAgyAgent, isLocalAgyAgentCached, keepLocalAgyUpdated, linkLocalAgyProfileConfig, localAgyAgent, localAgyApprovalSpawn, localAgyIsolated, localAgyLoginOwner, localAgyModels, localAgySpawn, localAgyWithAgentArgs, rememberLocalAgyAgent } from "../RubatoLocalAgy.ts";\n' +
      'import { forkParked } from "../../serverActivation.ts";\n' +
      'import { checkAgyLoginAtStartup, forgetAgyProfileToken, gateAgyStartupRefresh, joinAgyLogin, keepAgyProfileToken, recheckAgyLoginSiblings, renewAgyLogin } from "../RubatoAgyLogin.ts";\nimport { expandAgySkillMentions } from "../RubatoAgySkills.ts";\n',
    ],
    [
      '    const fileSystem = yield* FileSystem.FileSystem;\n',
      '    const fileSystem = yield* FileSystem.FileSystem;\n    const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);\n',
      'replace',
    ],
    [
      '    const settings = { ...config, enabled } satisfies AntigravitySettings;\n',
      '    const settings = { ...config, enabled } satisfies AntigravitySettings;\n' +
      '    const localAgent = localAgyAgent(environment);\n' +
      '    const promptSql = localAgent ? Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient)) : undefined;\n' +
      '    const localIsolated = Boolean(localAgent) && localAgyIsolated(environment);\n' +
      '    const localExistingLogin = Boolean(localAgent) && !localIsolated;\n' +
      '    const localScope = yield* Scope.Scope;\n' +
      '    // Set once the login check exists below; the quota read renews a lapsed sign-in with it.\n' +
      '    let renewLocalLogin: Effect.Effect<void> = Effect.void;\n',
      'replace',
    ],
    [
      "    const profileDirectory = directories.profile;\n",
      "    // Rubato: another agy agent on an isolated Google login keeps that login's profile, so the\n    // sign-in is shared and the usage page counts one account (RubatoLocalAgy.ts).\n    const loginOwner = localIsolated ? localAgyLoginOwner(environment) : undefined;\n    const profileDirectory =\n      loginOwner !== undefined && loginOwner !== instanceId\n        ? (yield* resolveAntigravityInstanceDirectories(\n            host.paths.stateDir,\n            loginOwner as typeof instanceId,\n          ).pipe(\n            Effect.provideService(Digest.Digest, digest),\n            Effect.provideService(Path.Path, path),\n            Effect.orElseSucceed(() => directories),\n          )).profile\n        : directories.profile;\n" +
      "    // A pass on this login has its instances that found it signed out check again (RubatoAgyLogin.ts).\n" +
      "    const recheckLocalLogin = localIsolated\n" +
      "      ? recheckAgyLoginSiblings(profileDirectory, instanceId).pipe(Effect.forkIn(localScope), Effect.asVoid)\n" +
      "      : Effect.void;\n",
      'replace',
    ],
    [
      '            stampIdentity(ModelCatalog.applyModelCatalog(draft, catalog)),',
      `            (() => {
              const classified = ModelCatalog.applyModelCatalog(draft, catalog);
              return stampIdentity(
                localAgent
                  ? { ...classified, models: localAgyModels(classified.models, displayName ?? localAgent) }
                  : classified,
              );
            })(),`,
      'replace',
    ],
    // The spawn is the only difference for sessions: upstream's runtime wrapper still maps
    // modes agy rejects and refuses agy releases this T3 does not support.
    [
      '      const executable = yield* installation.acquire(settings.binaryPath, processEnvironment).pipe(\n',
      `      if (localAgent) {
        if (auth.authMethod !== "oauth-personal" || !path.isAbsolute(settings.binaryPath)) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "configure",
            detail: "Use an absolute path to official agy and sign in with Google.",
          });
        }
        const agent = promptAgent ?? localAgent;
        const localBaseSpawn = localAgySpawn(settings.binaryPath, agent, cwd, userHome, baseEnv);
        const agentMissing = (cause?: unknown) =>
          new ProviderSetupError({
            instanceId,
            operation: "start",
            detail: \`The registered agy agent '\${agent}' is not available. Check it with agy agents.\`,
            cause,
          });
        const agentAlreadyVerified = yield* Effect.promise(() =>
          isLocalAgyAgentCached(localBaseSpawn.command, userHome, agent),
        );
        if (!agentAlreadyVerified) {
          const listing = yield* spawner
            .string(
              ChildProcess.make(localBaseSpawn.command, ["agents"], {
                cwd,
                env: localBaseSpawn.env,
                extendEnv: false,
                shell: false,
              }),
            )
            .pipe(
              Effect.mapError(agentMissing),
              Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.fail(agentMissing()) }),
            );
          if (!hasLocalAgyAgent(listing, agent)) return yield* agentMissing();
          yield* Effect.promise(() =>
            rememberLocalAgyAgent(localBaseSpawn.command, userHome, agent),
          );
        }
        const executable: AntigravityInstallation.AntigravityExecutable = {
          executablePath: settings.binaryPath,
          source: "override",
          version: null,
          managedVersionDirectory: null,
        };
        if (!localIsolated) {
          return { executable, spawn: localAgyApprovalSpawn(localBaseSpawn, environment) };
        }
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          baseEnv: processEnvironment,
          auth,
          userHome,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) =>
            isNodeRuntimeUnavailableError(cause.cause)
              ? new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                  cause,
                })
              : cause,
          ),
        );
        yield* Effect.promise(() =>
          linkLocalAgyProfileConfig(profile.geminiHome, userHome, profile.platform),
        );
        // A launch keeps the profile's sign-in and puts back one an outside agy lost (RubatoAgyLogin.ts).
        const keptSignIn = yield* Effect.promise(() =>
          keepAgyProfileToken(profile.acpDirectory).catch(() => "none" as const),
        );
        if (keptSignIn === "restored") {
          yield* Effect.logWarning("Restored the Antigravity sign-in this profile had lost.", {
            profile: profile.geminiHome,
          });
        }
        if (promptAgent) {
          yield* Effect.tryPromise({ try: () => verifyProfileAgent(userHome, profile.geminiHome, promptAgent), catch: agentMissing });
        }
        const isolatedSpawn = localAgyWithAgentArgs(
          buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd,
            baseEnv,
            auth,
          }),
          agent,
        );
        return { executable, spawn: localAgyApprovalSpawn(isolatedSpawn, environment) };
      }
`,
    ],
    [
      '        authMethod: auth.authMethod,\n        childProcessSpawner: spawner,\n',
      '        ...(localExistingLogin ? { useExistingLogin: true } : {}),\n' +
      '        authMethod: auth.authMethod,\n        childProcessSpawner: spawner,\n',
      'replace',
    ],
    ['      baseEnv: NodeJS.ProcessEnv,\n', '      baseEnv: NodeJS.ProcessEnv,\n      promptAgent?: string,\n', 'replace'],
    ['      const { processEnvironment: threadEnvironment, ...runtimeInput } = input;\n',
      '      const { processEnvironment: threadEnvironment, sessionSystemPromptAppend, ...runtimeInput } = input;\n', 'replace'],
    ['        ...runtimeInput,\n', '        ...runtimeInput,\n        ...(!promptAgent && sessionSystemPromptAppend !== undefined ? { sessionSystemPromptAppend } : {}),\n', 'replace'],
    ['      const { executable, spawn } = yield* prepareSpawn(\n', `      const appThread = yield* AgentScopeThreadId;
      if (localAgent && appThread && !promptSql) {
        return yield* new ProviderSetupError({ instanceId, operation: "start", detail: "The conversation prompt database is unavailable." });
      }
      const promptAgent = promptSql && appThread
        ? yield* agyThreadPrompt(promptSql, host.paths.stateDir, appThread).pipe(
            Effect.flatMap((prompt) => prompt ? Effect.tryPromise({ try: () => installPromptAgent(userHome, prompt.text), catch: (cause) => new AgyPromptFileError({ cause }) }) : Effect.undefined),
            Effect.mapError((cause) => new ProviderSetupError({ instanceId, operation: "start", detail: "Could not prepare the conversation's agy prompt.", cause })),
          )
        : undefined;
      const leadSnapshotAgent = !promptAgent && localAgent === "rubato-lead" && promptSql && appThread
        ? yield* agyLeadPrompt(promptSql, host.paths.stateDir, userHome, appThread).pipe(
            Effect.flatMap((prompt) => prompt ? Effect.tryPromise({ try: () => installLeadSnapshotAgent(userHome, prompt.text), catch: (cause) => new AgyPromptFileError({ cause }) }) : Effect.undefined),
            Effect.mapError((cause) => new ProviderSetupError({ instanceId, operation: "start", detail: "Could not prepare the conversation's lead prompt snapshot.", cause })),
          )
        : undefined;
`],
    ['          : { ...processEnvironment, ...threadEnvironment },\n', '          : { ...processEnvironment, ...threadEnvironment },\n        promptAgent ?? leadSnapshotAgent,\n', 'replace'],
    [
      '      const executable = yield* installation.resolve(settings.binaryPath, processEnvironment).pipe(\n',
      `      if (localAgent) {
        const available = yield* fileSystem
          .exists(settings.binaryPath)
          .pipe(Effect.orElseSucceed(() => false));
        if (!available || !path.isAbsolute(settings.binaryPath)) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "resolve",
            detail: "The official agy binary is missing. Install it and sign in with agy.",
          });
        }
        return {
          protocolVersion: 1,
          agentCapabilities: {},
          authMethods: localIsolated ? [{ id: "oauth-personal", name: "Log in with Google" }] : [],
          agentInfo: { name: "agy", version: "" },
        };
      }
`,
    ],
    [
      '    const provider = yield* makeAntigravityProvider(settings, {\n',
      '    const usage = Option.isSome(httpClientOption)\n' +
      '      ? yield* makeAntigravityUsageProbe({\n' +
      '          profileDirectory,\n' +
      '          authMethod: auth.authMethod,\n' +
      '          useLocalAgyLogin: localExistingLogin,\n' +
      '          ...(localIsolated ? { renewSignIn: Effect.suspend(() => renewLocalLogin) } : {}),\n' +
      '        }).pipe(\n' +
      '          Effect.provideService(FileSystem.FileSystem, fileSystem),\n' +
      '          Effect.provideService(Path.Path, path),\n' +
      '          Effect.provideService(Digest.Digest, digest),\n' +
      '          Effect.provideService(HttpClient.HttpClient, httpClientOption.value),\n' +
      '        )\n' +
      '      : undefined;\n' +
      '    const provider = yield* makeAntigravityProvider(settings, {\n' +
      '      ...(usage ? { probeUsage: usage.probe, clearUsage: usage.clear } : {}),\n',
      'replace',
    ],
    [
      '      supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(',
      '      supportsTextGeneration: localAgent\n' +
      '        ? Effect.succeed(false)\n' +
      '        : isAntigravityTextGenerationAvailable(profileDirectory).pipe(',
      'replace',
    ],
    [
      '      makeRuntime: (cwd) =>\n        makeRuntime({\n',
      `      makeRuntime: (cwd) =>
        localAgent
          ? Effect.fail(
              new ProviderSetupError({
                instanceId,
                operation: "configure",
                detail: "The local Antigravity agent is for interactive chat only.",
              }),
            )
          : makeRuntime({
`,
      'replace',
    ],
    // A sign-in, or a session that started, on an isolated login speaks for the other agents on it.
    [
      '      onAuthenticated: publishCatalog,\n',
      '      onAuthenticated: (started, runtime) =>\n        Effect.suspend(() => provider.onSignedIn).pipe(\n          Effect.andThen(publishCatalog(started, runtime)),\n          Effect.andThen(recheckLocalLogin),\n        ),\n',
      'replace',
    ],
    [
      '        provider\n          .onSessionStarted(started, cwd, session)\n          .pipe(Effect.andThen(authFlow.onSignedInElsewhere)),\n',
      '        provider\n          .onSessionStarted(started, cwd, session)\n          .pipe(\n            Effect.andThen(authFlow.onSignedInElsewhere),\n            Effect.andThen(recheckLocalLogin),\n          ),\n',
      'replace',
    ],
    [
      '      onSessionEvent: (event, cwd) => {\n',
      '      rewriteUserText: (text, turnInput) =>\n' +
      '        expandAgySkillMentions({\n' +
      '          text,\n' +
      '          ...(turnInput.inlineContextLength === undefined ? {} : { inlineContextLength: turnInput.inlineContextLength }),\n' +
      '          cwd: turnInput.runtimePolicy.cwd ?? process.cwd(),\n' +
      '          userHome,\n' +
      '          profileDirectory,\n' +
      '        }).pipe(\n' +
      '          Effect.provideService(FileSystem.FileSystem, fileSystem),\n' +
      '          Effect.provideService(Path.Path, path),\n' +
      '        ),\n',
    ],
    [
      '    return {\n      instanceId,\n      driverKind: DRIVER,\n      continuationIdentity,\n',
      `    // Rubato's isolated launches skip agy's own updater, so the shared binary is updated here.
    if (enabled && localAgent && path.isAbsolute(settings.binaryPath)) {
      keepLocalAgyUpdated(settings.binaryPath, userHome, processEnvironment);
    }

    // An isolated login is checked at start too, one agent at a time, so an agent that shares it
    // never stays unchecked with no models, and the quota read can renew its lapsed sign-in.
    if (enabled && localIsolated) {
      yield* joinAgyLogin(profileDirectory, instanceId, {
        check: refreshModels().pipe(
          Effect.as(true),
          Effect.catch((cause) => Effect.logWarning(cause.detail).pipe(Effect.as(false))),
        ),
        signedOut: provider.snapshot.getSnapshot.pipe(
          Effect.map((snapshot) => snapshot.auth.status === "unauthenticated"),
          Effect.orElseSucceed(() => false),
        ),
      });
      renewLocalLogin = renewAgyLogin(profileDirectory, instanceId);
      // Park startup login checks behind ServerActivation and serialize across profiles.
      yield* forkParked(checkAgyLoginAtStartup(profileDirectory, instanceId));
    }

    // Read the account's actual model list at start, without sending a prompt.
    if (enabled && localExistingLogin) {
      yield* forkParked(
        gateAgyStartupRefresh(
          refreshModels().pipe(Effect.catch((cause) => Effect.logWarning(cause.detail))),
        ),
      );
    }

`,
    ],
    // Without the controller nothing can start agy's sign-in or sign it out of its own login.
    // Isolated accounts use their own per-instance profile, so they keep the sign-in controller.
    [
      '      auth: authFlow.controller,\n      invalidateCaches: installation.invalidateUpdateCheck,\n      refreshModels,\n',
      '      ...(localExistingLogin ? {} : { auth: authFlow.controller }),\n      invalidateCaches: installation.invalidateUpdateCheck,\n      refreshModels,\n',
      'replace',
    ],
    // Only a sign-out through Rubato ends an isolated sign-in, so only it drops the kept copy.
    [
      '      onSignedOut: Effect.suspend(() => provider.onSignedOut),\n',
      '      onSignedOut: (localIsolated\n' +
      '        ? Effect.promise(() =>\n' +
      '            forgetAgyProfileToken(path.join(profileDirectory, "antigravity-acp")).catch(() => undefined),\n' +
      '          )\n' +
      '        : Effect.void\n' +
      '      ).pipe(Effect.andThen(Effect.suspend(() => provider.onSignedOut))),\n',
      'replace',
    ],
  ],
  // Rubato: legacy local-AGY Antigravity threads auto-migrate onto unified rubato-pi agy/*
  // via cross-provider handoff without locking to antigravity.
  'apps/web/src/components/ChatView.tsx': [
    [
      'import { useComposerSelection } from "./chat/useComposerSelection";\n',
      'import { useComposerSelection } from "./chat/useComposerSelection";\n' +
      'import {\n' +
      '  isWebLegacyLocalAgyMigrating,\n' +
      '  normalizeWebLegacyAgySelection,\n' +
      '} from "./chat/rubatoAgyPicker";\n',
      'replace',
    ],
    [
      '  const lockedProvider = deriveLockedProvider({\n' +
      '    thread: activeThread,\n' +
      '    selectedProvider: selectedProviderByThreadId,\n' +
      '    threadProvider,\n' +
      '    providers: providerStatuses,\n' +
      '  });\n' +
      '  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;\n',
      '  const rawLockedProvider = deriveLockedProvider({\n' +
      '    thread: activeThread,\n' +
      '    selectedProvider: selectedProviderByThreadId,\n' +
      '    threadProvider,\n' +
      '    providers: providerStatuses,\n' +
      '  });\n' +
      '  const legacyLocalAgyMigrating = isWebLegacyLocalAgyMigrating(\n' +
      '    activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const lockedProvider = legacyLocalAgyMigrating ? null : rawLockedProvider;\n' +
      '  const modelPickerLockedProvider =\n' +
      '    supportsProviderSwitchingViaHandoff || legacyLocalAgyMigrating ? null : lockedProvider;\n',
      'replace',
    ],
    [
      '  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;\n' +
      '  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({\n' +
      '    entries: providerInstanceEntries,\n' +
      '    candidateInstanceIds: [\n' +
      '      selectedProviderByThreadId,\n' +
      '      activeRuntime?.providerInstanceId,\n' +
      '      activeThreadModelInstanceId,\n' +
      '      activeProjectDefaultModelSelection?.instanceId,\n' +
      '    ],\n' +
      '    lockedProvider,\n' +
      '    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,\n' +
      '  });\n',
      '  const normalizedActiveThreadModelSelection = normalizeWebLegacyAgySelection(\n' +
      '    activeThread?.modelSelection,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const normalizedProjectDefaultModelSelection = normalizeWebLegacyAgySelection(\n' +
      '    activeProjectDefaultModelSelection,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const activeThreadModelInstanceId = normalizedActiveThreadModelSelection?.instanceId;\n' +
      '  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({\n' +
      '    entries: providerInstanceEntries,\n' +
      '    candidateInstanceIds: [\n' +
      '      isWebLegacyLocalAgyMigrating(selectedProviderByThreadId, providerStatuses, settings)\n' +
      '        ? null\n' +
      '        : selectedProviderByThreadId,\n' +
      '      legacyLocalAgyMigrating ? null : activeRuntime?.providerInstanceId,\n' +
      '      activeThreadModelInstanceId,\n' +
      '      normalizedProjectDefaultModelSelection?.instanceId,\n' +
      '    ],\n' +
      '    lockedProvider,\n' +
      '    lockedInstanceId: legacyLocalAgyMigrating\n' +
      '      ? undefined\n' +
      '      : (activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId),\n' +
      '  });\n',
      'replace',
    ],
    [
      '    lockedProvider,\n    supportsProviderSwitchingViaHandoff,\n',
      '    lockedProvider,\n    supportsProviderSwitchingViaHandoff: supportsProviderSwitchingViaHandoff || legacyLocalAgyMigrating,\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ChatComposer.tsx': [
    [
      'import { withEngineRouteModel } from "./rubatoEngineRouteModel";\n',
      'import { withEngineRouteModel } from "./rubatoEngineRouteModel";\n' +
      'import {\n' +
      '  filterWebVisibleComposerProviders,\n' +
      '  isWebLegacyLocalAgyMigrating,\n' +
      '  normalizeWebLegacyAgySelection,\n' +
      '} from "./rubatoAgyPicker";\n',
      'replace',
    ],
    [
      '  const companionActiveModelSelection = useCompanionActiveModelSelection(activeThread?.id);\n' +
      '  const effectiveThreadModelSelection = companionActiveModelSelection ?? activeThreadModelSelection;\n' +
      '  const composerProviderStatuses = withEngineRouteModel(providerStatuses, effectiveThreadModelSelection);\n' +
      '  const {\n' +
      '    providerInstanceEntries,\n' +
      '    selectedProviderEntry,\n' +
      '    lockedContinuationGroupKey,\n' +
      '    unavailableProviderInstanceId,\n' +
      '    selectedInstanceId,\n' +
      '    selectedProvider,\n' +
      '    selectedProviderModels,\n' +
      '    composerModelOptions,\n' +
      '    selectedModel,\n' +
      '    composerProviderState,\n' +
      '  } = useComposerProviderModel({\n' +
      '    providerStatuses: composerProviderStatuses,\n' +
      '    settings,\n' +
      '    activeProjectId,\n' +
      '    threadRef: composerDraftTarget,\n' +
      '    threadModelSelection: effectiveThreadModelSelection,\n' +
      '    projectModelSelection: activeProjectDefaultModelSelection,\n' +
      '    promptInjectionState: getComposerPromptInjectionState(prompt),\n' +
      '    threadStarted: threadHasStarted(activeThread),\n' +
      '    candidateInstanceIds: [\n' +
      '      companionActiveModelSelection?.instanceId ?? activeThread?.runtime?.providerInstanceId,\n' +
      '      effectiveThreadModelSelection?.instanceId,\n' +
      '      activeProjectDefaultModelSelection?.instanceId,\n' +
      '    ],\n' +
      '    lockedProvider: companionActiveModelSelection ? null : lockedProvider,\n' +
      '    lockedInstanceId: companionActiveModelSelection\n' +
      '      ? undefined\n' +
      '      : (activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId),\n' +
      '  });\n',
      '  const companionActiveModelSelection = useCompanionActiveModelSelection(activeThread?.id);\n' +
      '  const rawEffectiveThreadModelSelection = companionActiveModelSelection ?? activeThreadModelSelection;\n' +
      '  const effectiveThreadModelSelection = normalizeWebLegacyAgySelection(\n' +
      '    rawEffectiveThreadModelSelection,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const normalizedProjectDefaultModelSelection = normalizeWebLegacyAgySelection(\n' +
      '    activeProjectDefaultModelSelection,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const legacyLocalAgyRuntime = isWebLegacyLocalAgyMigrating(\n' +
      '    activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId,\n' +
      '    providerStatuses,\n' +
      '    settings,\n' +
      '  );\n' +
      '  const composerProviderStatuses = filterWebVisibleComposerProviders(\n' +
      '    withEngineRouteModel(providerStatuses, effectiveThreadModelSelection),\n' +
      '    settings,\n' +
      '  );\n' +
      '  const {\n' +
      '    providerInstanceEntries,\n' +
      '    selectedProviderEntry,\n' +
      '    lockedContinuationGroupKey,\n' +
      '    unavailableProviderInstanceId,\n' +
      '    selectedInstanceId,\n' +
      '    selectedProvider,\n' +
      '    selectedProviderModels,\n' +
      '    composerModelOptions,\n' +
      '    selectedModel,\n' +
      '    composerProviderState,\n' +
      '  } = useComposerProviderModel({\n' +
      '    providerStatuses: composerProviderStatuses,\n' +
      '    settings,\n' +
      '    activeProjectId,\n' +
      '    threadRef: composerDraftTarget,\n' +
      '    threadModelSelection: effectiveThreadModelSelection,\n' +
      '    projectModelSelection: normalizedProjectDefaultModelSelection,\n' +
      '    promptInjectionState: getComposerPromptInjectionState(prompt),\n' +
      '    threadStarted: threadHasStarted(activeThread),\n' +
      '    candidateInstanceIds: [\n' +
      '      companionActiveModelSelection?.instanceId ??\n' +
      '        (legacyLocalAgyRuntime ? undefined : activeThread?.runtime?.providerInstanceId),\n' +
      '      effectiveThreadModelSelection?.instanceId,\n' +
      '      normalizedProjectDefaultModelSelection?.instanceId,\n' +
      '    ],\n' +
      '    lockedProvider: companionActiveModelSelection || legacyLocalAgyRuntime ? null : lockedProvider,\n' +
      '    lockedInstanceId:\n' +
      '      companionActiveModelSelection || legacyLocalAgyRuntime\n' +
      '        ? undefined\n' +
      '        : (activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId),\n' +
      '  });\n',
      'replace',
    ],
  ],
  'apps/web/src/hooks/useHandleNewThread.ts': [
    [
      'import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";\n',
      'import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";\n' +
      'import { normalizeUnifiedAgySelection } from "@t3tools/shared/rubatoAgyAccounts";\n',
      'replace',
    ],
    [
      '    const carryModelSelection = composerModelSelection ?? carrySourceShell?.modelSelection ?? null;\n',
      '    const targetProviders = environmentServerConfigs.get(projectRef.environmentId)?.providers ?? [];\n' +
      '    const carryModelSelection = normalizeUnifiedAgySelection(\n' +
      '      composerModelSelection ?? carrySourceShell?.modelSelection ?? null,\n' +
      '      {\n' +
      '        instances: targetServerSettings?.providerInstances,\n' +
      '        accountNames: targetServerSettings?.rubatoAccountNames,\n' +
      '        providers: targetProviders,\n' +
      '      },\n' +
      '    );\n',
      'replace',
    ],
    [
      '    const configuredDefaultModelSelection = projectSettings.settings.defaultModelSelection ?? null;\n',
      '    const configuredDefaultModelSelection = normalizeUnifiedAgySelection(\n' +
      '      projectSettings.settings.defaultModelSelection ?? null,\n' +
      '      {\n' +
      '        instances: targetServerSettings?.providerInstances,\n' +
      '        accountNames: targetServerSettings?.rubatoAccountNames,\n' +
      '        providers: targetProviders,\n' +
      '      },\n' +
      '    );\n',
      'replace',
    ],
  ],
  // Server-side safety net: rewrite stale/older-client local-AGY selections onto rubato-pi
  // and preserve saved/custom AGY agent prompts when migrating legacy AGY threads into Pi.
  'apps/server/src/orchestration-v2/ThreadMessageIntake.ts': [
    [
      'import * as ThreadManagement from "./ThreadManagementService.ts";\n',
      'import * as ThreadManagement from "./ThreadManagementService.ts";\n' +
      'import {\n' +
      '  normalizeDispatchCommandForLegacyAgy,\n' +
      '  normalizeLaunchInputForLegacyAgy,\n' +
      '  normalizeSendInputForLegacyAgy,\n' +
      '} from "./RubatoLegacyAgyMigration.ts";\n',
      'replace',
    ],
    [
      'export const dispatchCommand = Effect.fn("ThreadMessageIntake.dispatchCommand")(function* (\n' +
      '  incoming: OrchestrationV2Command,\n' +
      '  sender: { readonly managesProviders: boolean },\n' +
      ') {\n' +
      '  const command =\n',
      'export const dispatchCommand = Effect.fn("ThreadMessageIntake.dispatchCommand")(function* (\n' +
      '  incoming: OrchestrationV2Command,\n' +
      '  sender: { readonly managesProviders: boolean },\n' +
      ') {\n' +
      '  const normalizedIncoming = yield* normalizeDispatchCommandForLegacyAgy(incoming);\n' +
      '  const command =\n',
      'replace',
    ],
    [
      '    incoming.type === "message.dispatch"\n' +
      '      ? yield* withGuestAttachments(incoming)\n' +
      '      : incoming.type === "queued-run.edit" && !sender.managesProviders\n' +
      '        ? yield* withQueuedAttachmentsOnSignOutText(incoming)\n' +
      '        : incoming;\n',
      '    normalizedIncoming.type === "message.dispatch"\n' +
      '      ? yield* withGuestAttachments(normalizedIncoming)\n' +
      '      : normalizedIncoming.type === "queued-run.edit" && !sender.managesProviders\n' +
      '        ? yield* withQueuedAttachmentsOnSignOutText(normalizedIncoming)\n' +
      '        : normalizedIncoming;\n',
      'replace',
    ],
    [
      'export const sendToThread = Effect.fn("ThreadMessageIntake.sendToThread")(function* (\n' +
      '  input: ThreadManagement.ThreadManagementSendInput,\n' +
      ') {\n' +
      '  const threads = yield* ThreadManagement.ThreadManagementService;\n',
      'export const sendToThread = Effect.fn("ThreadMessageIntake.sendToThread")(function* (\n' +
      '  rawInput: ThreadManagement.ThreadManagementSendInput,\n' +
      ') {\n' +
      '  const input = yield* normalizeSendInputForLegacyAgy(rawInput);\n' +
      '  const threads = yield* ThreadManagement.ThreadManagementService;\n',
      'replace',
    ],
    [
      'export const launchThread = Effect.fn("ThreadMessageIntake.launchThread")(function* (\n' +
      '  input: ThreadLaunch.ThreadLaunchInput,\n' +
      ') {\n' +
      '  const launches = yield* ThreadLaunch.ThreadLaunchService;\n',
      'export const launchThread = Effect.fn("ThreadMessageIntake.launchThread")(function* (\n' +
      '  rawInput: ThreadLaunch.ThreadLaunchInput,\n' +
      ') {\n' +
      '  const input = yield* normalizeLaunchInputForLegacyAgy(rawInput);\n' +
      '  const launches = yield* ThreadLaunch.ThreadLaunchService;\n',
      'replace',
    ],
  ],
};
