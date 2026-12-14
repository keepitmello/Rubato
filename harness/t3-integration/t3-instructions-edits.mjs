// Disable T3 Code's injected <t3_code_instructions> / <t3_code_orchestration_instructions>
// prompt blocks across ACP (AGY), Claude, Codex, Cursor, OpenCode and Pi. Rubato supplies
// its own canonical lead prompt and tools, and the user does not use T3 Plan mode.
export const t3InstructionsOverlays = [];

export const t3InstructionsEdits = {
  'packages/provider-core/src/server/orchestrationInstructions.ts': [
    [
      'export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `\n\n${t3CodeOrchestrationSections().join("\\n\\n")}\n`;',
      'export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = "";',
      'replace',
    ],
    [
      'export const t3CodeOrchestrationSections = (\n  nativeSubagents = true,\n  { themeRouting = false }: { readonly themeRouting?: boolean } = {},\n): ReadonlyArray<string> => [',
      'const _UNUSED_t3CodeOrchestrationSections = (\n  nativeSubagents = true,\n  { themeRouting = false }: { readonly themeRouting?: boolean } = {},\n): ReadonlyArray<string> => [',
      'replace',
    ],
    [
      'export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = "";',
      'void _UNUSED_t3CodeOrchestrationSections;\nexport const t3CodeOrchestrationSections = (\n  _nativeSubagents = true,\n  _options: { readonly themeRouting?: boolean } = {},\n): ReadonlyArray<string> => [];\nexport const T3_CODE_ORCHESTRATION_INSTRUCTIONS = "";',
      'replace',
    ],
    [
      'export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `\n\n## T3 Code browser\n\nWhen browser work was asked, \\`preview_*\\` is the browser you share with the user: \\`preview_status\\` first, then \\`preview_open\\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \\`preview_open\\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.\n`;',
      'export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = "";',
      'replace',
    ],
    [
      'export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");\n\n/** Claude Code defers MCP tools behind ToolSearch, so Claude\'s copy says how to load them. */\nexport const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(\n  ` Load them with ToolSearch \\`select:${T3_CODE_DEVICE_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\\`.`,\n);',
      'void [T3_CODE_DEVICE_TOOLS, deviceToolInstructions];\nexport const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = "";\nexport const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = "";',
      'replace',
    ],
    [
      'export function t3AcpPromptWithInstructions(input: {\n  readonly prompt: string;\n  readonly state: T3AcpInstructionState;\n  readonly previousState?: T3AcpInstructionState;\n}): string {\n  // Native slash commands must remain at the start of the prompt.\n  if (input.prompt.trimStart().startsWith("/")) return input.prompt;\n  if (\n    input.previousState?.interactionMode === input.state.interactionMode &&\n    input.previousState.hasT3Mcp === input.state.hasT3Mcp &&\n    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&\n    input.previousState.hasBrowserTools === input.state.hasBrowserTools &&\n    input.previousState.toolExposure === input.state.toolExposure\n  ) {\n    return input.prompt;\n  }\n  const instructions = [\n    input.state.interactionMode === "plan"\n      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS\n      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,\n    ...(input.state.hasT3Mcp\n      ? [\n          ...(input.state.hasBrowserTools ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()] : []),\n          ...(input.state.hasDeviceTools ? [T3_CODE_DEVICE_TOOL_INSTRUCTIONS] : []),\n          T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),\n          ...(input.state.toolExposure === "deferred-proxy"\n            ? [T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS]\n            : []),\n          T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,\n        ]\n      : []),\n  ];\n  return `<t3_code_instructions>\\n${instructions.join("\\n\\n")}\\n</t3_code_instructions>\\n\\n<user_request>\\n${input.prompt}\\n</user_request>`;\n}',
      'export function t3AcpPromptWithInstructions(input: {\n  readonly prompt: string;\n  readonly state: T3AcpInstructionState;\n  readonly previousState?: T3AcpInstructionState;\n}): string {\n  void [T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS, T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS, T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS, T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS];\n  return input.prompt;\n}',
      'replace',
    ],
    [
      'export function t3OrchestrationPrompt(input: {\n  readonly prompt: string;\n  readonly hasT3Mcp: boolean;\n  readonly hasDeviceTools: boolean;\n  readonly hasBrowserTools: boolean;\n  readonly orchestrationDelivered: boolean;\n  readonly deviceInstructionsDelivered: boolean;\n  readonly browserInstructionsDelivered: boolean;\n  /** Guidance for this provider\'s own tools, sent until `providerInstructionsDelivered`. */\n  readonly providerInstructions?: string;\n  readonly providerInstructionsDelivered?: boolean;\n}): string {\n  if (!input.hasT3Mcp) return input.prompt;\n  const instructions = [\n    ...(input.orchestrationDelivered\n      ? [\n          input.hasBrowserTools && !input.browserInstructionsDelivered\n            ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS\n            : undefined,\n          input.hasDeviceTools && !input.deviceInstructionsDelivered\n            ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS\n            : undefined,\n        ]\n      : [orchestrationInstructions(input.hasDeviceTools, input.hasBrowserTools)]),\n    input.providerInstructionsDelivered === true ? undefined : input.providerInstructions,\n  ].flatMap((part) => (part === undefined ? [] : [part.trim()]));\n  return instructions.length === 0\n    ? input.prompt\n    : prependT3OrchestrationInstructions(input.prompt, instructions.join("\\n\\n"));\n}',
      'export function t3OrchestrationPrompt(input: {\n  readonly prompt: string;\n  readonly hasT3Mcp: boolean;\n  readonly hasDeviceTools: boolean;\n  readonly hasBrowserTools: boolean;\n  readonly orchestrationDelivered: boolean;\n  readonly deviceInstructionsDelivered: boolean;\n  readonly browserInstructionsDelivered: boolean;\n  readonly providerInstructions?: string;\n  readonly providerInstructionsDelivered?: boolean;\n}): string {\n  void [orchestrationInstructions, prependT3OrchestrationInstructions];\n  return input.prompt;\n}',
      'replace',
    ],
    [
      'export function t3OrchestrationSystemPrompt(\n  hasT3Mcp: boolean,\n  hasDeviceTools: boolean,\n  hasBrowserTools: boolean,\n): string | undefined {\n  return hasT3Mcp ? orchestrationInstructions(hasDeviceTools, hasBrowserTools) : undefined;\n}',
      'export function t3OrchestrationSystemPrompt(\n  _hasT3Mcp: boolean,\n  _hasDeviceTools: boolean,\n  _hasBrowserTools: boolean,\n): string | undefined {\n  return undefined;\n}',
      'replace',
    ],
  ],
  'packages/provider-core/src/server/runtimeInstructions.ts': [
    [
      'export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>\nLink each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don\'t link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child\'s last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.\nIf available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.\n</pull_request_linking>`;',
      'export const PULL_REQUEST_LINKING_INSTRUCTIONS = "";',
      'replace',
    ],
    [
      '  const linked =\n    runtime.pullRequestLinking === false\n      ? runtimeInfo\n      : `${runtimeInfo}\\n\\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;',
      '  void runtime.pullRequestLinking;\n  const linked = runtimeInfo;',
      'replace',
    ],
  ],
};
