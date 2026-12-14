import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { integrationEdits } from '../apply.mjs';

const source = process.env.T3_SOURCE;
const pinned = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));

test('T3 injected orchestration instructions are completely disabled', { skip: !source }, () => {
  const relative = 'packages/provider-core/src/server/orchestrationInstructions.ts';
  let text = execFileSync('git', ['-C', source, 'show', `${pinned.upstreamCommit}:${relative}`], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  for (const [anchor, addition, mode] of integrationEdits[relative] ?? []) {
    assert.equal(text.split(anchor).length, 2, `${relative}: anchor must match once`);
    text = mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor);
  }
  assert.match(text, /export const t3CodeOrchestrationSections = \(\s*_nativeSubagents = true,\s*_options: \{ readonly themeRouting\?: boolean \} = \{\},\s*\): ReadonlyArray<string> => \[\];/);
  assert.ok(text.includes('export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = "";'));
  assert.ok(text.includes('export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = "";'));
  assert.ok(text.includes('export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = "";'));
  assert.ok(text.includes('export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = "";'));
  assert.match(text, /export function t3AcpPromptWithInstructions[\s\S]*?return input\.prompt;/);
  assert.match(text, /export function t3OrchestrationPrompt[\s\S]*?return input\.prompt;/);
  assert.match(text, /export function t3OrchestrationSystemPrompt[\s\S]*?return undefined;/);
});

test('T3 pull_request_linking block is removed while runtime_info stays', { skip: !source }, () => {
  const relative = 'packages/provider-core/src/server/runtimeInstructions.ts';
  let text = execFileSync('git', ['-C', source, 'show', `${pinned.upstreamCommit}:${relative}`], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  for (const [anchor, addition, mode] of integrationEdits[relative] ?? []) {
    assert.equal(text.split(anchor).length, 2, `${relative}: anchor must match once`);
    text = mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor);
  }
  assert.ok(text.includes('export const PULL_REQUEST_LINKING_INSTRUCTIONS = "";'));
  assert.ok(text.includes('<runtime_info>'));
  assert.ok(text.includes('const linked = runtimeInfo;'));
});

test('AGY ACP approval wrapper strips t3-code MCP server from session open', async () => {
  const src = await readFile(new URL('../agy-acp-approval.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes("server?.name !== 't3-code'"));
});
