import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { integrationEdits } from '../apply.mjs';
import { mobileLiveStatusEdits } from '../mobile/live-status-edits.mjs';

const { upstreamCommit } = createRequire(import.meta.url)('../upstream.json');
for (const file of Object.keys(mobileLiveStatusEdits)) {
  test(`live status edits apply and undo with all other edits: ${file}`, { skip: !process.env.T3_SOURCE }, () => {
    const original = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${upstreamCommit}:${file}`], { encoding: 'utf8' });
    const edits = integrationEdits[file];
    let source = original;
    for (const [anchor, addition, mode] of edits) {
      assert.equal(source.split(anchor).length, 2, anchor);
      source = source.replace(anchor, mode === 'replace' ? addition : addition + anchor);
    }
    for (const edit of mobileLiveStatusEdits[file]) assert.ok(edits.includes(edit));
    for (const [anchor, addition, mode] of edits.toReversed()) {
      source = source.replace(mode === 'replace' ? addition : addition + anchor, anchor);
    }
    assert.equal(source, original);
  });
}
test('mobile live status uses danger-foreground (never container bg --color-danger) for failed ink and icons', () => {
  const liveStatus = readFileSync(new URL('../overlay/apps/mobile/src/components/LiveStatus.tsx', import.meta.url), 'utf8');
  const editsSource = readFileSync(new URL('../mobile/live-status-edits.mjs', import.meta.url), 'utf8');
  for (const text of [liveStatus, editsSource]) {
    assert.doesNotMatch(text, /--color-danger["']/);
    assert.match(text, /--color-danger-foreground/);
  }
});
