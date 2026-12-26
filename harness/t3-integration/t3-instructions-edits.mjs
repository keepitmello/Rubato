// Disable T3 Code's injected <t3_code_instructions> / <t3_code_orchestration_instructions>
// prompt blocks across ACP (AGY), Claude, Codex, Cursor, OpenCode and Pi. Rubato supplies
// its own canonical lead prompt and tools, and the user does not use T3 Plan mode.
export const t3InstructionsOverlays = [];

export const t3InstructionsEdits = {
  'packages/provider-core/src/server/orchestrationInstructions.ts': [
    [
      'export interface T3CodeOrchestrationOptions {',
      'const RUBATO_DISABLE_T3_INSTRUCTIONS: boolean = true;\n\n',
    ],
    [
      '): ReadonlyArray<string> => [',
      '): ReadonlyArray<string> => RUBATO_DISABLE_T3_INSTRUCTIONS ? [] : [',
      'replace',
    ],
    [
      'export const t3CodeOrchestrationInstructions = (options: T3CodeOrchestrationOptions = {}) => `',
      'export const t3CodeOrchestrationInstructions = (options: T3CodeOrchestrationOptions = {}) => RUBATO_DISABLE_T3_INSTRUCTIONS ? "" : `',
      'replace',
    ],
    [
      'export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `',
      'export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = RUBATO_DISABLE_T3_INSTRUCTIONS ? "" : `',
      'replace',
    ],
    [
      'export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");',
      'export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = RUBATO_DISABLE_T3_INSTRUCTIONS ? "" : deviceToolInstructions("");',
      'replace',
    ],
    [
      'export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(',
      'export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = RUBATO_DISABLE_T3_INSTRUCTIONS ? "" : deviceToolInstructions(',
      'replace',
    ],
    [
      'export function t3AcpInstructions(state: T3AcpInstructionState): string {',
      'export function t3AcpInstructions(state: T3AcpInstructionState): string {\n  if (RUBATO_DISABLE_T3_INSTRUCTIONS) return "";',
      'replace',
    ],
    [
      '  return `<t3_code_instructions>\\n${t3AcpInstructions(input.state)}\\n</t3_code_instructions>\\n\\n<user_request>\\n${input.prompt}\\n</user_request>`;',
      '  if (RUBATO_DISABLE_T3_INSTRUCTIONS) return input.prompt;\n',
    ],
    [
      '  if (!input.hasT3Mcp) return input.prompt;',
      '  if (RUBATO_DISABLE_T3_INSTRUCTIONS) return input.prompt;\n',
    ],
    [
      '  return hasT3Mcp ? orchestrationInstructions(hasDeviceTools, hasBrowserTools) : undefined;',
      '  return RUBATO_DISABLE_T3_INSTRUCTIONS ? undefined : hasT3Mcp ? orchestrationInstructions(hasDeviceTools, hasBrowserTools) : undefined;',
      'replace',
    ],
  ],
  'packages/provider-core/src/server/runtimeInstructions.ts': [
    [
      'export const PULL_REQUEST_LINKING_INSTRUCTIONS = `',
      'const RUBATO_DISABLE_PR_LINKING: boolean = true;\nexport const PULL_REQUEST_LINKING_INSTRUCTIONS = RUBATO_DISABLE_PR_LINKING ? "" : `',
      'replace',
    ],
    [
      '      : `${runtimeInfo}\\n\\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;',
      '      : PULL_REQUEST_LINKING_INSTRUCTIONS ? `${runtimeInfo}\\n\\n${PULL_REQUEST_LINKING_INSTRUCTIONS}` : runtimeInfo;',
      'replace',
    ],
  ],
  // When Rubato disables <t3_code_instructions>, sentInstructions.instructions stays undefined;
  // clear the compaction marker once <runtime_info> has been resent so subsequent turns stay plain.
  'packages/provider-acp/src/server/adapter.ts': [
    [
      '                          promptParts?.sentInstructions.instructions === undefined ||',
      '                          (promptParts?.sentInstructions.instructions === undefined && promptParts?.sentInstructions.runtimeInstructions === undefined) ||',
      'replace',
    ],
  ],
  // Assert Rubato's intended wrapper-free prompt behavior in upstream ACP/Antigravity adapter tests
  // while preserving every other runtime/mode/compaction/sessionMeta assertion in those tests.
  'apps/server/src/orchestration-v2/Adapters/AcpAdapter.test.ts': [
    [
      '      assert.include(promptTexts[1] ?? "", "T3 Code interaction mode: Default");',
      '      assert.notInclude(promptTexts[1] ?? "", "T3 Code interaction mode: Default");',
      'replace',
    ],
    [
      '        assert.include(firstDef.prompt, "T3 Code interaction mode: Default");',
      '        assert.notInclude(firstDef.prompt, "T3 Code interaction mode: Default");',
      'replace',
    ],
    [
      '        assert.include(firstDef.prompt, "T3 Code orchestration");',
      '        assert.notInclude(firstDef.prompt, "T3 Code orchestration");',
      'replace',
    ],
    [
      '        assert.include(firstPlan.prompt, "T3 Code interaction mode: Plan");',
      '        assert.notInclude(firstPlan.prompt, "T3 Code interaction mode: Plan");',
      'replace',
    ],
    [
      '        assert.include(restored.prompt, "T3 Code interaction mode: Default");',
      '        assert.notInclude(restored.prompt, "T3 Code interaction mode: Default");',
      'replace',
    ],
    [
      '    assert.include(text, "T3 Code interaction mode: Default");',
      '    assert.notInclude(text, "T3 Code interaction mode: Default");',
      'replace',
    ],
    [
      '    assert.include(text, "## T3 Code browser");',
      '    assert.notInclude(text, "## T3 Code browser");',
      'replace',
    ],
    [
      '    assert.include(text, "T3 Code orchestration");',
      '    assert.notInclude(text, "T3 Code orchestration");',
      'replace',
    ],
    [
      '    assert.include(text, `<user_request>\\n${request}\\n</user_request>`);',
      '    assert.equal(text, request);',
      'replace',
    ],
    [
      '      const envelope = t3AcpPromptWithInstructions({ prompt, state });',
      '      void state;\n      const envelope = `<t3_code_instructions>\\nT3 Code interaction mode: Default\\n</t3_code_instructions>\\n\\n<user_request>\\n${prompt}\\n</user_request>`;',
      'replace',
    ],
    [
      '        assert.include(promptText(acp.controller().prompts().at(-1)), "<t3_code_instructions>");',
      '        assert.include(promptText(acp.controller().prompts().at(-1)), "<runtime_info>");\n        assert.notInclude(promptText(acp.controller().prompts().at(-1)), "<t3_code_instructions>");',
      'replace',
    ],
    [
      '      assert.include(resent, "<t3_code_instructions>");',
      '      assert.include(resent, "<runtime_info>");\n      assert.notInclude(resent, "<t3_code_instructions>");',
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.test.ts': [
    [
      '        assert.include(sent, "<pull_request_linking>");',
      '        assert.notInclude(sent, "<pull_request_linking>");',
      'replace',
    ],
  ],
};
