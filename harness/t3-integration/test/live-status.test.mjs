import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { integrationEdits, integrationOverlays } from '../apply.mjs';
import { liveStatusEdits, liveStatusOverlays } from '../live-status-edits.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const { upstreamCommit } = JSON.parse(read('upstream.json'));
const source = process.env.RUBATO_T3_SOURCE ?? join(homedir(), '.rubato/t3-source');

test('shared live status is installed once and uses theme roles in both rooms', () => {
  for (const file of liveStatusOverlays) {
    assert.equal(integrationOverlays.filter(name => name === file).length, 1);
    assert.ok(read(`overlay/${file}`));
  }
  const css = ['RubatoLiveStatusLine.css', 'RubatoSegnoChat.css']
    .map(file => read(`overlay/apps/web/src/components/chat/${file}`)).join('\n');
  assert.doesNotMatch(css, /#[a-f\d]{3,8}\b|\b(?:rgba?|oklch)\(|segno-moon|segno-orbit/i);
  for (const token of ['primary', 'foreground', 'muted-foreground', 'destructive', 'border']) {
    assert.ok(css.includes(`var(--${token})`));
  }
  assert.match(css, /prefers-reduced-motion: no-preference/);
});

test('all timeline edits apply and reverse exactly against the pinned upstream', t => {
  try {
    execFileSync('git', ['-C', source, 'cat-file', '-e', `${upstreamCommit}^{commit}`], { stdio: 'ignore' });
  } catch {
    return t.skip('T3 checkout unavailable');
  }
  for (const [file, additions] of Object.entries(liveStatusEdits)) {
    const original = execFileSync('git', ['-C', source, 'show', `${upstreamCommit}:${file}`], { encoding: 'utf8' });
    const edits = integrationEdits[file];
    for (const addition of additions) assert.ok(edits.includes(addition));
    let text = original;
    for (const [anchor, change, mode] of edits) {
      assert.equal(text.split(anchor).length, 2, anchor);
      text = text.replace(anchor, mode === 'replace' ? change : change + anchor);
    }
    if (file.endsWith('TimelineWorkGroupRows.tsx')) {
      const liveWork = text.slice(text.indexOf('LiveWorkEntryTimelineRow'));
      const thinking = text.slice(text.indexOf('ThinkingTimelineRow'));
      assert.ok(liveWork.indexOf('<RubatoLiveWorkRow') > 0 && liveWork.indexOf('<RubatoLiveWorkRow') < liveWork.indexOf('thoughtPreviewMarkdown'));
      assert.ok(thinking.indexOf('<RubatoLiveStatusLine') > 0 && thinking.indexOf('<RubatoLiveStatusLine') < thinking.indexOf('liveAnswerPreview ??'));
      for (const part of ['RubatoLiveStatusLine', 'RubatoLiveWorkRow', 'TimelinePendingApprovalRow', 'BackgroundWorktreeSetupChip',
        'CompactingLabel', 'WorkGroupHeader', 'RubatoStepRewindButton', 'ReasoningTraceContent']) assert.ok(text.includes(`<${part}`));
    }
    for (const [anchor, change, mode] of [...edits].reverse()) {
      text = text.replace(mode === 'replace' ? change : change + anchor, anchor);
    }
    assert.equal(text === original, true, `round trip ${file}`);
  }
});
