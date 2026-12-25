import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rawToolDetailLabel, toolDetailRows } from '../overlay/packages/shared/src/rubatoToolDetail.ts';

const rows = (value, korean = true) => toolDetailRows(JSON.stringify(value), korean);

test('read, search, bash, web, patch and session fields use the UI language', () => {
  for (const [key, value, ko, en] of [
    ['file_path', 'main.ts', '파일', 'File'], ['path', '/tmp', '경로', 'Path'],
    ['query', 'word', '검색어', 'Query'], ['command', 'echo "hi"\nls', '명령', 'Command'],
    ['url', 'https://example.com', '주소', 'URL'], ['patch', '@@\n-a\n+b', '변경 내용', 'Patch'],
    ['sessionId', 'current', '세션', 'Session'],
  ]) {
    assert.deepEqual(rows({ [key]: value }), [{ label: ko, value }]);
    assert.deepEqual(rows({ [key]: value }, false), [{ label: en, value }]);
  }
  assert.equal(rawToolDetailLabel(true, false), '원문 보기');
  assert.equal(rawToolDetailLabel(false, true), 'Hide raw JSON');
});

test('filters metadata and blank values, preserving zero, false and unknown fields', () => {
  assert.deepEqual(rows({ toolSummary: 'noise', _meta: { id: 1 }, x: null, y: ' ', z: [], offset: 0, custom: false }), [
    { label: '시작 위치', value: '0' }, { label: 'custom', value: 'false' },
  ]);
  assert.equal(rows({ toolSummary: 'only' }), null);
});

test('a single wrapped message reads as prose with original whitespace', () => {
  for (const key of ['text', 'message', 'content', 'summary']) {
    assert.deepEqual(rows({ [key]: ' line 1\nline 2 ', toolSummary: 'noise' }), [{ label: '', value: ' line 1\nline 2 ' }]);
  }
  assert.deepEqual(rows({ type: 'text', text: 'hello' }), [{ label: '', value: 'hello' }]);
});

test('arrays retain item positions and nested field paths; long previews are bounded', () => {
  assert.deepEqual(rows([{ result: { status: 'ok' } }, 'second']), [
    { label: '#1 · 결과 · 상태', value: 'ok' }, { label: '#2', value: 'second' },
  ]);
  assert.equal(rows(Array(300).fill('abc')).at(-1).value, '…');
  assert.ok(rows({ text: 'a'.repeat(4000) })[0].value.endsWith('…'));
});

test('keeps logs, code, diffs, incomplete or multi-document JSON and scalars unmodified', () => {
  for (const text of ['hello', '$ ls\nabc', '```json\n{"a":1}\n```', 'const a = {}', '@@\n-a\n+b',
    '{"a":', '{"a":1}\n{"b":2}', '42', 'false', '"test"', 'null', '{}', '[]']) {
    assert.equal(toolDetailRows(text, true), null);
  }
});

test('a JSON file or command transcript stays verbatim, unlike a structured tool result', () => {
  const raw = '{ "result": "ok" }';
  for (const tool of ['read', 'bash', 'mcp_rubato-tools_bash_output', 'rubato-tools.powershell']) {
    assert.equal(toolDetailRows(raw, false, tool), null);
  }
  assert.deepEqual(toolDetailRows(raw, false, 'session_read'), [{ label: 'Result', value: 'ok' }]);
});
