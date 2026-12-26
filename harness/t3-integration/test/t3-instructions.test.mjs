import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { integrationEdits } from '../apply.mjs';

const source = process.env.T3_SOURCE;
const pinned = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));

function applyPinEdits(relative) {
  let text = execFileSync('git', ['-C', source, 'show', `${pinned.upstreamCommit}:${relative}`], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  for (const [anchor, addition, mode] of integrationEdits[relative] ?? []) {
    assert.equal(text.split(anchor).length, 2, `${relative}: anchor must match once`);
    text = mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor);
  }
  return text;
}

test('T3 injected orchestration instructions are completely disabled', { skip: !source }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-t3-instructions-'));
  try {
    await writeFile(
      path.join(dir, 'runtimeInstructions.ts'),
      applyPinEdits('packages/provider-core/src/server/runtimeInstructions.ts'),
      'utf8',
    );
    await writeFile(
      path.join(dir, 'orchestrationInstructions.ts'),
      applyPinEdits('packages/provider-core/src/server/orchestrationInstructions.ts'),
      'utf8',
    );
    const mod = await import(pathToFileURL(path.join(dir, 'orchestrationInstructions.ts')).href);
    assert.deepEqual(mod.t3CodeOrchestrationSections(true, { themeRouting: true, widgetRouting: true }), []);
    assert.equal(mod.t3CodeOrchestrationInstructions({ themeRouting: true }), '');
    assert.equal(mod.T3_CODE_ORCHESTRATION_INSTRUCTIONS, '');
    assert.equal(mod.T3_CODE_BROWSER_TOOL_INSTRUCTIONS, '');
    assert.equal(mod.T3_CODE_DEVICE_TOOL_INSTRUCTIONS, '');
    assert.equal(mod.T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, '');
    assert.equal(
      mod.t3AcpInstructions({ interactionMode: 'default', hasT3Mcp: true, hasDeviceTools: true, hasBrowserTools: true }),
      '',
    );
    assert.equal(
      mod.t3AcpPromptWithInstructions({
        prompt: 'hello',
        state: { interactionMode: 'default', hasT3Mcp: true, hasDeviceTools: true, hasBrowserTools: true },
      }),
      'hello',
    );
    assert.equal(
      mod.t3OrchestrationPrompt({
        prompt: 'hello',
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
      }),
      'hello',
    );
    assert.equal(mod.t3OrchestrationSystemPrompt(true, true, true), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('T3 pull_request_linking block is removed while runtime_info stays', { skip: !source }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-t3-runtime-'));
  try {
    await writeFile(
      path.join(dir, 'runtimeInstructions.ts'),
      applyPinEdits('packages/provider-core/src/server/runtimeInstructions.ts'),
      'utf8',
    );
    const mod = await import(pathToFileURL(path.join(dir, 'runtimeInstructions.ts')).href);
    assert.equal(mod.PULL_REQUEST_LINKING_INSTRUCTIONS, '');
    const rendered = mod.buildRuntimeInstructions({ harness: 'Antigravity', model: 'gemini-4-neon' });
    assert.ok(rendered.includes('<runtime_info>'));
    assert.ok(!rendered.includes('<pull_request_linking>'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AGY ACP approval wrapper strips t3-code MCP server from session open', async () => {
  const src = await readFile(new URL('../agy-acp-approval.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes("server?.name !== 't3-code'"));
});
