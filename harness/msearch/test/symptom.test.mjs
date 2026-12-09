// A symptom hit answers with the file's conclusion; symptom lines are measured on their own.
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { symptomProbes } from '../src/chunk.mjs';
import { answerSymptomHits, symptomMatch } from '../src/search.mjs';
import { tempDir, write } from './helpers.mjs';

describe('answerSymptomHits', () => {
  let tmp;
  beforeEach(() => { tmp = tempDir('msearch-symptom-'); });
  afterEach(() => tmp.cleanup());
  const answer = (text, section) => {
    write(path.join(tmp.dir, 'decisions', 'x.md'), text);
    return answerSymptomHits([{ rel_path: 'decisions/x.md', section, content: 'raw' }], tmp.dir)[0];
  };

  test('an English symptom hit returns the conclusion', () => {
    const hit = answer('## Conclusion\n- keep the prefix stable\n\n## Symptom\n캐시가 깨진다\n', 'Symptom');
    assert.equal(hit.content, '- keep the prefix stable');
    assert.equal(hit.section, 'Conclusion (found by symptom)');
  });
  test('unmigrated Korean headings still answer', () => {
    assert.equal(answer('## 결론\n- 접두는 고정\n\n## 증상\n캐시가 깨진다\n', '증상').content, '- 접두는 고정');
  });
  test('other sections pass through', () => {
    assert.equal(answer('## Conclusion\n- a\n', 'Rationale').content, 'raw');
  });
  test('a file already shown appears once', () => {
    write(path.join(tmp.dir, 'decisions', 'x.md'), '## Conclusion\n- a\n');
    const out = answerSymptomHits([
      { rel_path: 'decisions/x.md', section: 'Rationale', content: 'r' },
      { rel_path: 'decisions/x.md', section: 'Symptom', content: 's' },
    ], tmp.dir);
    assert.equal(out.length, 1);
  });
});

test('symptom lines become probes: quotes and bullets stripped, short lines dropped', () => {
  const doc = '---\ndescription: x\n---\n# T\n\n## Symptom\n\n> 스킬을 고쳤는데 다음 실행에 되돌아간다\n\n> TUI 가 제대로 그려지는지 어떻게 확인하나\n- ok\n\n## Conclusion\n- y\n';
  assert.deepEqual(symptomProbes(doc), ['스킬을 고쳤는데 다음 실행에 되돌아간다', 'TUI 가 제대로 그려지는지 어떻게 확인하나']);
  assert.deepEqual(symptomProbes('# T\n\n## Conclusion\n- y\n'), []);
});

test('a symptom match needs to be close and to stand out from every other record', () => {
  assert.equal(symptomMatch({ _symptom_distance: 0.4, _symptom_rank: 0, _symptom_gap: 0.1 }), true);
  assert.equal(symptomMatch({ _symptom_distance: 0.4, _symptom_rank: 0, _symptom_gap: 0.01 }), false);
  assert.equal(symptomMatch({ _symptom_distance: 0.4, _symptom_rank: 1, _symptom_gap: 0.1 }), false);
  assert.equal(symptomMatch({ _symptom_distance: 0.5, _symptom_rank: 0, _symptom_gap: 0.1 }), false);
  assert.equal(symptomMatch({}), false);
});
