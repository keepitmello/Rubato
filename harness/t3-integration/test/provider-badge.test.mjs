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

test('web ProviderInstanceIcon shows plain displayName text outside the glyph and hides sidebar badges', { skip: !source }, async () => {
  const webIcon = applyFile('apps/web/src/components/chat/ProviderInstanceIcon.tsx');
  const webBadge = await readFile(
    new URL('../overlay/apps/web/src/components/chat/RubatoProviderBadge.tsx', import.meta.url),
    'utf8',
  );
  assert.match(webIcon, /badgePlacement\?: (?:"overlap" \| "corner" \| "inline" \| )?"right" \| "bottom";/);
  assert.match(webIcon, /badgePlacement === "bottom" \? "h-auto max-w-full flex-col gap-0\.5" : "h-auto w-auto gap-1"/);
  assert.match(webIcon, /<RubatoProviderBadge/);
  assert.match(webIcon, /\(false as boolean\) && !isCustomEndpoint && props\.showBadge && badgeContent === "none" \?/);
  assert.ok(!webBadge.includes('absolute right-0 bottom-0 z-10'), 'external badge must not overlay the glyph');
  assert.ok(webBadge.includes('{props.displayName}'), 'shows full displayName instead of 2-letter initials');

  const sidebar = applyFile('apps/web/src/components/chat/ModelPickerSidebar.tsx');
  assert.ok(sidebar.includes('badgePlacement="bottom"'), 'vertical rail puts badge below logo');
  assert.ok(sidebar.includes('aspect-square'), 'rail buttons stay square');
  assert.ok(sidebar.includes('iconClassName={showInstanceBadge ? "size-4" : "size-5"}'));

  const threadRow = applyFile('apps/web/src/components/sidebar/SidebarThreadRow.tsx');
  assert.ok(threadRow.includes('showBadge={false}'), 'sidebar thread rows hide account badge');

  const relIcon = applyFile('apps/web/src/components/chat/ThreadRelationshipIcon.tsx');
  assert.ok(relIcon.includes('showInstanceBadge ? "h-4 w-auto" : "size-4"'));

  const lifecycleRow = applyFile('apps/web/src/components/chat/V2LifecycleRow.tsx');
  assert.ok(lifecycleRow.includes('showBadge ? "h-6 w-auto px-1.5" : "size-6"'));
});

test('mobile ProviderInstanceIcon shows plain displayName text and hides thread-list badges', { skip: !source }, async () => {
  const mobileIcon = applyFile('apps/mobile/src/components/ProviderIcon.tsx');
  assert.match(mobileIcon, /export \{ RubatoProviderInstanceIcon as ProviderInstanceIcon \} from "\.\/RubatoProviderInstanceIcon";/);
  const instanceSection = await readFile(
    new URL('../overlay/apps/mobile/src/components/RubatoProviderInstanceIcon.tsx', import.meta.url),
    'utf8',
  );
  assert.match(instanceSection, /readonly badgePlacement\?: "right" \| "bottom";/);
  assert.match(instanceSection, /flexDirection: badgePlacement === "bottom" \? "column" : "row"/);
  assert.ok(!instanceSection.includes('position: "absolute"'), 'mobile badge must not overlay the glyph');
  assert.ok(instanceSection.includes('{props.displayName}'), 'shows full displayName instead of 2-letter initials');
  assert.ok(!instanceSection.includes('borderRadius: 999'), 'no pill background behind mobile label');

  const listItems = applyFile('apps/mobile/src/features/threads/thread-list-items.tsx');
  assert.ok(listItems.includes('showBadge={false}'), 'mobile thread list cards hide account badge');
});

test('web and mobile context handoff endpoints forward the model to draw maker logos', { skip: !source }, () => {
  const webLifecycle = applyFile('apps/web/src/components/chat/V2LifecycleRow.tsx');
  const webHandoff = webLifecycle.slice(webLifecycle.indexOf('function HandoffEndpoint('));
  assert.ok(
    webHandoff.includes('const ModelIcon = model ? threadModelIcon(entry?.driverKind ?? null, model) : null;'),
    'web HandoffEndpoint resolves the model maker icon',
  );
  assert.ok(
    webHandoff.includes('{ModelIcon ? (\n            <ModelIcon'),
    'web HandoffEndpoint renders ModelIcon ahead of ProviderInstanceIcon fallback',
  );

  const mobileHandoff = applyFile('apps/mobile/src/features/threads/thread-handoff-row.tsx');
  const mobEndpoint = mobileHandoff.slice(mobileHandoff.indexOf('function HandoffEndpoint('));
  const modelMatches = mobEndpoint.match(/model=\{props\.model\}/g) ?? [];
  assert.equal(
    modelMatches.length,
    2,
    'mobile HandoffEndpoint passes model={props.model} to both ProviderInstanceIcon and ProviderIcon',
  );
});
