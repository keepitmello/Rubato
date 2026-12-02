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
  'apps/server/src/provider/RubatoAgyLogin.ts',
  'apps/server/src/provider/RubatoAgyLogin.test.ts',
  'apps/server/src/provider/RubatoAgyTools.ts',
  'apps/server/src/provider/RubatoAgyTools.test.ts',
  'apps/server/src/provider/Drivers/RubatoLocalAgyDriver.test.ts',
  'apps/server/src/preview/RubatoPortScannerFilter.ts',
  'apps/server/src/preview/RubatoPortScannerFilter.test.ts',
  'apps/web/src/components/chat/rubatoToolPresentation.ts',
  'apps/web/src/components/chat/rubatoToolPresentation.test.ts',
  'apps/web/src/components/chat/RubatoToolLabel.tsx',
  'apps/mobile/src/lib/rubatoToolPresentation.ts',
  'apps/mobile/src/lib/rubatoToolPresentation.test.ts',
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
      '    normalizeToolCall: normalizeAntigravityToolCall,\n',
      '    normalizeToolCall: (toolCall) => normalizeRubatoAgyToolCall(normalizeAntigravityToolCall(toolCall)),\n',
      'replace',
    ],
  ],
  'packages/provider-acp/src/server/adapter.ts': [
    [
      '                  turnItem = {\n                    ...base,\n                    type: "dynamic_tool",\n                    toolName: toolCall.title ?? toolCall.kind ?? null,\n',
      '                  turnItem = {\n                    ...base,\n                    type: "dynamic_tool",\n                    toolName:\n                      (typeof toolCall.data.rubatoToolName === "string" &&\n                      toolCall.data.rubatoToolName.length > 0\n                        ? toolCall.data.rubatoToolName\n                        : undefined) ??\n                      toolCall.title ??\n                      toolCall.kind ??\n                      null,\n',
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
      '  THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,\n} from "./TimelineWorkEntryRow.logic";\n',
      '  THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,\n} from "./TimelineWorkEntryRow.logic";\nimport { workEntryDurationLabel } from "./rubatoToolPresentation";\nimport { RubatoToolLabel } from "./RubatoToolLabel";\n',
      'replace',
    ],
    [
      '              ) : (\n                previewText\n              )}\n',
      '              ) : (\n                <RubatoToolLabel text={previewText} />\n              )}\n',
      'replace',
    ],
    [
      '          {canExpandProjectedItem ? (\n            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>\n              <ChevronRightIcon\n                className={cn(\n                  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",\n                  expanded && "rotate-90",\n                )}\n              />\n            </span>\n          ) : null}\n',
      '          {(() => {\n            const durationLabel = workEntryDurationLabel(workEntry);\n            return durationLabel ? (\n              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/65">\n                {durationLabel}\n              </span>\n            ) : null;\n          })()}\n          {canExpandProjectedItem ? (\n            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>\n              <ChevronRightIcon\n                className={cn(\n                  "size-3 shrink-0 text-icon-muted transition-[transform,opacity] duration-200",\n                  expanded\n                    ? "rotate-90 opacity-70"\n                    : "opacity-25 group-hover/timeline-row:opacity-75",\n                )}\n              />\n            </span>\n          ) : null}\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/WorkLog.tsx': [
    [
      '  return cn(\n    "group/timeline-row relative w-full min-w-0 rounded-md px-0.5 text-left transition-colors",\n    grouped ? "py-0" : "py-0.5",\n    interactive && interactionClassName,\n  );\n',
      '  return cn(\n    "group/timeline-row relative -mx-1.5 w-[calc(100%+0.75rem)] min-w-0 rounded-md px-1.5 text-left transition-colors",\n    grouped ? "py-0.5" : "py-0.5",\n    interactive && [interactionClassName, "hover:bg-muted/45"],\n  );\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/MessagesTimeline.logic.ts': [
    [
      'import { renderCodexDirectivesForCopy } from "@t3tools/shared/codexMarkdownDirectives";\n',
      'import { renderCodexDirectivesForCopy } from "@t3tools/shared/codexMarkdownDirectives";\nimport { rubatoWorkGroupIconName } from "./rubatoToolPresentation";\nimport type { WorkEntryIconName } from "./TimelineToolActivityIcon";\n',
      'replace',
    ],
    [
      '      toolSurface?: WorkLogEntry["toolSurface"];\n      toolIcon?: WorkLogEntry["toolIcon"];\n',
      '      toolSurface?: WorkLogEntry["toolSurface"];\n      rubatoIconName?: WorkEntryIconName;\n      toolIcon?: WorkLogEntry["toolIcon"];\n',
      'replace',
    ],
    [
      '          const groupToolSurface =\n',
      '          const groupRubatoIcon =\n            summaryKind === "other" ? rubatoWorkGroupIconName(visibleGroupedEntries) : undefined;\n          const groupToolSurface =\n',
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
      '      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed"\n',
      '      className={cn(\n        "relative min-h-6 max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed",\n        animated\n          ? "w-full bg-gradient-to-r from-primary/[0.08] via-primary/[0.02] to-transparent"\n          : "w-fit",\n      )}\n',
      'replace',
    ],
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
      '      trailing={\n        showTrailingFailureMark ? (\n          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />\n        ) : null\n      }\n',
      '      trailing={\n        showTrailingFailureMark ? (\n          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />\n        ) : live && !highlighted ? (\n          <span\n            aria-hidden\n            className="mr-0.5 size-1.5 shrink-0 animate-pulse rounded-full bg-primary/85 shadow-[0_0_8px_color-mix(in_oklab,var(--primary)_70%,transparent)]"\n          />\n        ) : null\n      }\n',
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
      '    case "dynamic_tool": {\n      const classified = classifyToolActivity({\n        itemType: "dynamic_tool_call",\n        data: { toolName: item.toolName ?? undefined, input: item.input },\n      });\n      const [readPath] = collectToolFilePaths({ input: item.input });\n      return {\n        ...common,\n        label:\n          title ??\n          (classified === "read"\n            ? formatReadToolLabel(readPath ?? "", 0, resolve)\n            : classified === "search"\n              ? (formatSearchToolLabel({ input: item.input }, resolve) ??\n                item.toolName ??\n                resolve(msg("Tool call", { $context: "noun" })))\n              : (item.toolName ?? resolve(msg("Tool call", { $context: "noun" })))),\n        toolTitle:\n          title ?? item.toolName ?? resolve(msg("Tool", { $context: "noun, a tool title" })),\n        toolData: { input: item.input, output: item.output },\n      };\n    }\n',
      '    case "dynamic_tool": {\n      const rubatoLabel = formatRubatoDynamicToolLabel(item, resolve);\n      const classified = classifyToolActivity({\n        itemType: "dynamic_tool_call",\n        data: { toolName: item.toolName ?? undefined, input: item.input },\n      });\n      const [readPath] = collectToolFilePaths({ input: item.input });\n      return {\n        ...common,\n        label:\n          rubatoLabel ??\n          title ??\n          (classified === "read"\n            ? formatReadToolLabel(readPath ?? "", 0, resolve)\n            : classified === "search"\n              ? (formatSearchToolLabel({ input: item.input }, resolve) ??\n                item.toolName ??\n                resolve(msg("Tool call", { $context: "noun" })))\n              : (item.toolName ?? resolve(msg("Tool call", { $context: "noun" })))),\n        toolTitle:\n          rubatoLabel ??\n          title ??\n          item.toolName ??\n          resolve(msg("Tool", { $context: "noun, a tool title" })),\n        toolData: { input: item.input, output: item.output },\n      };\n    }\n',
      'replace',
    ],
  ],
  'apps/mobile/src/lib/threadActivity.ts': [
    [
      '  formatSearchToolLabel,\n} from "@t3tools/shared/toolActivityCopy";\n',
      '  formatSearchToolLabel,\n} from "@t3tools/shared/toolActivityCopy";\nimport { formatRubatoMobileDynamicToolLabel, rubatoMobileToolIconName } from "./rubatoToolPresentation";\n',
      'replace',
    ],
    [
      '  if (item.type === "dynamic_tool") {\n    const classified = classifyToolActivity({',
      '  if (item.type === "dynamic_tool") {\n    const rubatoIcon = rubatoMobileToolIconName(item.toolName) ?? rubatoMobileToolIconName(item.title);\n    if (rubatoIcon) return rubatoIcon;\n    const classified = classifyToolActivity({',
      'replace',
    ],
    [
      '  const title =\n    (item.type === "dynamic_tool"\n      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)\n      : undefined) ?? item.title?.trim();\n',
      '  const rubatoMobileLabel =\n    item.type === "dynamic_tool" ? formatRubatoMobileDynamicToolLabel(item, resolve) : undefined;\n  if (rubatoMobileLabel) return rubatoMobileLabel;\n  const title =\n    (item.type === "dynamic_tool"\n      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)\n      : undefined) ?? item.title?.trim();\n',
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
      '      value ? { threadId: ThreadId.make(value), isAgentCli: Number(match[2]) === serverPid } : null,\n',
      '      value\n        ? {\n            threadId: ThreadId.make(value),\n            isAgentCli: Number(match[2]) === serverPid || isInternalAgentProcess(match[3]!),\n          }\n        : null,\n',
      'replace',
    ],
    [
      '      const parent = yield* fileSystem.readFileString(`/proc/${pid}/stat`).pipe(\n        Effect.map(parseProcStatParent),\n        Effect.orElseSucceed(() => null),\n      );\n      return [pid, { threadId, isAgentCli: parent === process.pid }] as const;\n',
      '      const parent = yield* fileSystem.readFileString(`/proc/${pid}/stat`).pipe(\n        Effect.map(parseProcStatParent),\n        Effect.orElseSucceed(() => null),\n      );\n      const cmdline = yield* fileSystem.readFileString(`/proc/${pid}/cmdline`).pipe(\n        Effect.orElseSucceed(() => ""),\n      );\n      return [pid, { threadId, isAgentCli: parent === process.pid || isInternalAgentProcess(cmdline) }] as const;\n',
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
  'apps/server/src/provider/antigravityUsageLimits.ts': [
    [
      'import * as NodeModule from "node:module";',
      '// @effect-diagnostics-next-line nodeBuiltinImport:off -- the keyring read runs Apple\'s security tool with a timeout.\nimport { execFile } from "node:child_process";\nimport * as NodeModule from "node:module";',
      'replace',
    ],
    [
      '        platform === "win32"\n          ? readWindowsCliCredential(architecture)',
      `        platform === "darwin"
          // go-keyring trusts Apple's security tool, not the Electron server. Keep
          // this read out of the server's worker pool and bound the wait.
          ? await new Promise<Buffer | undefined>((resolve) => {
              execFile(
                "/usr/bin/security",
                ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
                { encoding: "buffer", timeout: 2000, maxBuffer: 65536, killSignal: "SIGKILL" },
                (error, stdout) => resolve(error ? undefined : Buffer.from(stdout.toString().trim())),
              );
            })
          : platform === "win32"
          ? readWindowsCliCredential(architecture)`,
      'replace',
    ],
    [
      '  readonly readKeyringSecret?: Effect.Effect<string | undefined, AntigravityKeyringError>;',
      '  readonly useLocalAgyLogin?: boolean;\n' +
      '  /** Rubato: renews the lapsed sign-in a Google account instance stored (RubatoAgyLogin.ts). */\n' +
      '  readonly renewSignIn?: Effect.Effect<void>;\n' +
      '  readonly readKeyringSecret?: Effect.Effect<string | undefined, AntigravityKeyringError>;',
      'replace',
    ],
    [
      '    if (!(yield* fs.exists(tokenPath))) {',
      '    if (input.useLocalAgyLogin || !(yield* fs.exists(tokenPath))) {',
      'replace',
    ],
    [
      '      const stored = (yield* fs.exists(cliTokenPath))\n        ? yield* fs.readFileString(cliTokenPath)\n        : input.authMethod === "oauth-business"',
      '      const stored = !input.useLocalAgyLogin && (yield* fs.exists(cliTokenPath))\n' +
      '        ? yield* fs.readFileString(cliTokenPath)\n' +
      '        : input.useLocalAgyLogin || input.authMethod === "oauth-business"',
      'replace',
    ],
    // Only a running agy renews the stored sign-in, so it lapses after an idle hour while the
    // login itself still holds. Renew it before calling it expired.
    [
      '      const { token } = yield* decodeCliToken(stored);\n      if (!(Date.parse(token.expiry ?? "") > now + 60_000)) {',
      '      let { token } = yield* decodeCliToken(stored);\n' +
      '      if (!(Date.parse(token.expiry ?? "") > now + 60_000) && input.renewSignIn && !input.useLocalAgyLogin) {\n' +
      '        yield* input.renewSignIn;\n' +
      '        if (yield* fs.exists(cliTokenPath)) {\n' +
      '          ({ token } = yield* fs.readFileString(cliTokenPath).pipe(Effect.flatMap(decodeCliToken)));\n' +
      '        }\n' +
      '      }\n' +
      '      if (!(Date.parse(token.expiry ?? "") > now + 60_000)) {',
      'replace',
    ],
  ],
  'apps/server/src/provider/antigravityUsageLimits.test.ts': [
    [
      '  it.effect("reads the native CLI\'s stored sign-in when acp_token.json is absent", () =>',
      '  it.effect("uses the existing agy login for a local personal account", () =>\n' +
      '    Effect.gen(function* () {\n' +
      '      const { probe, requests } = yield* fixture({\n' +
      '        useLocalAgyLogin: true, missingToken: true,\n' +
      '        keyringSecret: JSON.stringify({ token: { access_token: "access-token", expiry: "2099-01-01T00:00:00Z" } }),\n' +
      '      });\n' +
      '      expect((yield* probe).unavailable?.reason).not.toBe("unsupported");\n' +
      '      expect(requests.length).toBeGreaterThan(0);\n' +
      '    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),\n' +
      '  );\n\n' +
      '  it.effect("reads the native CLI\'s stored sign-in when acp_token.json is absent", () =>',
      'replace',
    ],
    [
      '    keyringSecret?: string;',
      '    useLocalAgyLogin?: boolean;\n    keyringSecret?: string;',
      'replace',
    ],
    [
      '    authMethod: options.authMethod ?? "oauth-personal",',
      '    authMethod: options.authMethod ?? "oauth-personal",\n    ...(options.useLocalAgyLogin === undefined ? {} : { useLocalAgyLogin: options.useLocalAgyLogin }),',
      'replace',
    ],
  ],
  [support]: [
    [
      '  readonly authMethod?: AntigravityAuthMethod;\n',
      '  readonly authMethod?: AntigravityAuthMethod;\n' +
      '  /** Rely on the login the agy CLI already holds: no eager or on-demand authenticate. */\n' +
      '  readonly useExistingLogin?: boolean;\n' +
      '  /** Always identify as `t3-code` even when runtimeVersion is unknown before initialize. */\n' +
      '  readonly preferT3ClientInfo?: boolean;\n',
      'replace',
    ],
    [
      '      authenticateEagerly: true,',
      '      authenticateEagerly: !input.useExistingLogin,\n' +
      '      ...(input.useExistingLogin ? { authenticateOnAuthRequired: false } : {}),',
      'replace',
    ],
    [
      '      clientInfo: antigravityClientInfo(input.runtimeVersion),',
      '      clientInfo: antigravityClientInfo(\n' +
      '        input.useExistingLogin || input.preferT3ClientInfo\n' +
      '          ? OPEN_MODEL_ACCESS_RELEASE.join(".")\n' +
      '          : input.runtimeVersion,\n' +
      '      ),',
      'replace',
    ],
  ],
  [driver]: [
    [
      'import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";\n',
      'import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";\n' +
      'import * as SqlClient from "effect/sql/SqlClient";\n' +
      'import * as Option from "effect/Option";\n' +
      'import { agyLeadPrompt, agyThreadPrompt, AgyPromptFileError } from "../RubatoAgyThreadPrompt.ts";\n' +
      'import { installLeadSnapshotAgent, installPromptAgent, verifyProfileAgent } from "../agyPrompt.mjs";\n' +
      'import { hasLocalAgyAgent, linkLocalAgyProfileConfig, localAgyAgent, localAgyApprovalSpawn, localAgyIsolated, localAgyLoginOwner, localAgyModels, localAgySpawn, localAgyWithAgentArgs } from "../RubatoLocalAgy.ts";\n' +
      'import { checkAgyLogin, forgetAgyProfileToken, joinAgyLogin, keepAgyProfileToken, recheckAgyLoginSiblings, renewAgyLogin } from "../RubatoAgyLogin.ts";\n',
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
      '        Effect.map((catalog) => stampIdentity(ModelCatalog.applyModelCatalog(draft, catalog))),',
      `        Effect.map((catalog) => {
          const classified = ModelCatalog.applyModelCatalog(draft, catalog);
          return stampIdentity(
            localAgent
              ? { ...classified, models: localAgyModels(classified.models, displayName ?? localAgent) }
              : classified,
          );
        }),`,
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
          tempDirectory: directories.runtimeTemp,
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
        const runtimeTempDirectory = yield* Effect.acquireRelease(
          fileSystem.makeTempDirectory({ directory: profile.tempDirectory, prefix: "run-" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: "Could not create an Antigravity runtime temp directory.",
                  cause,
                }),
            ),
          ),
          (directory) =>
            fileSystem
              .remove(directory, { recursive: true, force: true })
              .pipe(
                Effect.catch(() =>
                  Effect.logWarning("Could not remove an Antigravity runtime temp directory."),
                ),
              ),
        );
        const isolatedSpawn = localAgyWithAgentArgs(
          buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd,
            baseEnv,
            auth,
            runtimeTempDirectory,
          }),
          agent,
        );
        return { executable, spawn: localAgyApprovalSpawn(isolatedSpawn, environment) };
      }
`,
    ],
    [
      '        runtimeVersion: executable.version,\n',
      '        runtimeVersion: executable.version,\n' +
      '        ...(localExistingLogin\n' +
      '          ? { useExistingLogin: true }\n' +
      '          : localIsolated\n' +
      '            ? { preferT3ClientInfo: true }\n' +
      '            : {}),\n',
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
      '    const usage = yield* makeAntigravityUsageProbe({\n      profileDirectory,',
      '    const usage = yield* makeAntigravityUsageProbe({\n      profileDirectory,\n      useLocalAgyLogin: localExistingLogin,\n' +
      '      ...(localIsolated ? { renewSignIn: Effect.suspend(() => renewLocalLogin) } : {}),',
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
      '      onAuthenticated: (started, runtime) =>\n        Effect.suspend(() => provider.onSignedIn).pipe(\n          Effect.andThen(publishCatalog(started, runtime)),\n',
      '      onAuthenticated: (started, runtime) =>\n        Effect.suspend(() => provider.onSignedIn).pipe(\n          Effect.andThen(publishCatalog(started, runtime)),\n          Effect.andThen(recheckLocalLogin),\n',
      'replace',
    ],
    [
      '        provider.onSessionStarted(started, cwd).pipe(Effect.andThen(authFlow.onSignedInElsewhere)),\n',
      '        provider.onSessionStarted(started, cwd).pipe(\n          Effect.andThen(authFlow.onSignedInElsewhere),\n          Effect.andThen(recheckLocalLogin),\n        ),\n',
      'replace',
    ],
    [
      '    return {\n      instanceId,\n      driverKind: DRIVER,\n      continuationIdentity,\n',
      `    // An isolated login is checked at start too, one agent at a time, so an agent that shares it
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
      yield* checkAgyLogin(profileDirectory, instanceId).pipe(Effect.forkScoped);
    }

    // Read the account's actual model list at start, without sending a prompt.
    if (enabled && localExistingLogin) {
      yield* refreshModels().pipe(
        Effect.catch((cause) => Effect.logWarning(cause.detail)),
        Effect.forkScoped,
      );
    }

`,
    ],
    // Without the controller nothing can start agy's sign-in or sign it out of its own login.
    // Isolated accounts use their own per-instance profile, so they keep the sign-in controller.
    [
      '      auth: authFlow.controller,\n      refreshModels,\n',
      '      ...(localExistingLogin ? {} : { auth: authFlow.controller }),\n      refreshModels,\n',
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
};
