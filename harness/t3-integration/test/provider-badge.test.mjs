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

test('web ProviderInstanceIcon places account badges outside the glyph (beside or below)', { skip: !source }, () => {
  const webIcon = applyFile('apps/web/src/components/chat/ProviderInstanceIcon.tsx');
  assert.match(webIcon, /badgePlacement\?: "right" \| "bottom";/);
  assert.match(webIcon, /badgePlacement === "bottom" \? "h-auto w-auto flex-col gap-0\.5" : "h-auto w-auto gap-1"/);
  assert.ok(!webIcon.includes('absolute right-0 bottom-0 z-10'), 'external badge must not overlay the glyph');
  assert.match(webIcon, /"static"/);

  const sidebar = applyFile('apps/web/src/components/chat/ModelPickerSidebar.tsx');
  assert.ok(sidebar.includes('badgePlacement="bottom"'), 'vertical rail puts badge below logo');
  assert.ok(sidebar.includes('showInstanceBadge ? "py-1" : "aspect-square"'));

  const relIcon = applyFile('apps/web/src/components/chat/ThreadRelationshipIcon.tsx');
  assert.ok(relIcon.includes('showInstanceBadge ? "h-4 w-auto" : "size-4"'));

  const lifecycleRow = applyFile('apps/web/src/components/chat/V2LifecycleRow.tsx');
  assert.ok(lifecycleRow.includes('showBadge ? "h-6 w-auto px-1.5" : "size-6"'));
});

test('mobile ProviderInstanceIcon places account badges outside the glyph (beside or below)', { skip: !source }, () => {
  const mobileIcon = applyFile('apps/mobile/src/components/ProviderIcon.tsx');
  const instanceSection = mobileIcon.slice(mobileIcon.indexOf('export function ProviderInstanceIcon'));
  assert.match(instanceSection, /readonly badgePlacement\?: "right" \| "bottom";/);
  assert.match(instanceSection, /flexDirection: badgePlacement === "bottom" \? "column" : "row"/);
  assert.ok(!instanceSection.includes('position: "absolute"'), 'mobile badge must not overlay the glyph');

  const subagentGroup = applyFile('apps/mobile/src/features/threads/thread-subagent-group.tsx');
  assert.ok(subagentGroup.includes('showBadge ? "min-w-7 px-1.5" : "w-7"'));
});
