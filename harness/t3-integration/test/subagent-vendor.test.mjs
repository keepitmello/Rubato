import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { integrationEdits } from '../apply.mjs';

const source = process.env.T3_SOURCE;
const pinned = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));

function applyFile(relative) {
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

test('a phone subagent row names its model\'s company beside that company\'s logo', { skip: !source }, () => {
  const row = applyFile('apps/mobile/src/features/threads/SubagentRow.tsx');
  assert.ok(row.includes('const vendor = rubatoSubagentVendor(driver, provider?.models, modelSlug);'));
  assert.ok(row.includes('{vendor ? `${vendor} · ` : provider ? `${resolveProviderInstanceDisplayName(provider)} · ` : ""}'));
  assert.ok(row.includes('{vendor === null && showBadge ? ('), 'a company label replaces the instance badge');
  assert.ok(row.includes('model={modelSlug} size={12}'), 'the logo is the model\'s company');

  const group = applyFile('apps/mobile/src/features/threads/thread-subagent-group.tsx');
  assert.ok(group.includes('model={agent.model ?? agent.modelSelection?.model}'));
  assert.ok(group.includes('model={props.model} size={15}'));
  assert.ok(group.includes('showBadge ? "min-w-7 px-1.5" : "w-7"'), 'the badge width edit still applies');
});

test('a desktop subagent avatar draws its model\'s company in the group strip and each row', { skip: !source }, () => {
  const lifecycle = applyFile('apps/web/src/components/chat/V2LifecycleRow.tsx');
  assert.ok(lifecycle.includes('const ModelIcon = model ? threadModelIcon(modelDriver, model) : null;'));
  assert.ok(lifecycle.includes('{ModelIcon ? (\n        <ModelIcon className="size-3.5 text-foreground" />'));
  assert.ok(lifecycle.includes('model={agent?.model ?? agent?.modelSelection?.model}'));

  const group = applyFile('apps/web/src/components/chat/TimelineV2EventRow.tsx');
  assert.ok(group.includes('model: live?.model ?? live?.modelSelection?.model ?? null,'));
  assert.ok(group.includes('                model={model}\n'));

  const tooltip = applyFile('apps/web/src/components/chat/SubagentTooltipContent.tsx');
  assert.ok(tooltip.includes('const company = driver === "rubato-pi" ? subagentCompanyLabel(modelSlug) : null;'));
  assert.ok(tooltip.includes('? `${company} · ${modelLabel}`'));
  assert.ok(tooltip.includes('<ModelIcon className="size-3 shrink-0 opacity-60" aria-hidden />'));
});
