import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  HTML_LIMIT,
  MARKDOWN_LIMIT,
  readPresentation,
  renderPresentationMarkdown,
  savePresentation,
} from '../presentations.mjs';
import { MAX_DETAILS_NESTING } from '../presentation-markdown.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const promptsDir = path.join(repoRoot, 'harness', 'prompts', 'companion');
const visualSkillPath = path.join(repoRoot, 'harness', 'skills', 'visual-delivery', 'SKILL.md');

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-presentations-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion') };
}

test('renderPresentationMarkdown renders headings, prose, inline styles, lists, quotes, rules, code blocks, and aligned tables using theme tokens', () => {
  const md = [
    '# 오늘 배포 결과',
    '',
    '**결제 화면**과 *알림 설정*을 함께 고쳤고 `retry_count` 값은 그대로 뒀어. ~~이전 안내~~는 내렸어.',
    '',
    '## 핵심 변경',
    '',
    '- [x] 결제 버튼 중복 클릭을 막았어',
    '- [ ] 모바일 푸시 문구는 다음 주에 바꿀 예정이야',
    '  - 하위 항목도 **자연스럽게** 들어가야 해',
    '',
    '1. 테스트를 모두 통과했어',
    '2. 실서버 반영까지 마쳤어',
    '',
    '> 장애가 다시 나면 바로 이전 버전으로 되돌릴 수 있어.',
    '',
    '---',
    '',
    '| 항목 | 결과 | 소요 시간 |',
    '| :--- | :---: | ---: |',
    '| 결제 API | 성공 | 120ms |',
    '| `a|b` 검사 | 통과 \\| 확인 | 45ms |',
    '',
    '```txt',
    'status=ok',
    'errors=0',
    '```',
  ].join('\n');

  const html = renderPresentationMarkdown(md);

  // Uses host-injected CSS variables only (no hardcoded light/dark palettes, no external URLs, no scripts).
  for (const token of ['--bg', '--paper', '--ink', '--muted', '--line', '--raised', '--accent', '--gap', '--radius']) {
    assert.ok(html.includes(`var(${token}`), `expected theme token ${token}`);
  }
  assert.match(html, /\.rubato-md\{[^}]*word-break:keep-all;overflow-wrap:break-word/);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(html, /@import|https?:\/\/(?!example)/i);

  // Block and inline elements
  assert.match(html, /<article class="rubato-md">/);
  assert.match(html, /<h1>오늘 배포 결과<\/h1>/);
  assert.match(html, /<strong>결제 화면<\/strong>과 <em>알림 설정<\/em>을 함께 고쳤고 <code>retry_count<\/code>/);
  assert.match(html, /<del>이전 안내<\/del>/);
  assert.match(html, /<h2>핵심 변경<\/h2>/);
  assert.match(html, /<li class="md-task"><span class="md-check md-check-done" aria-hidden="true">✓<\/span><span>결제 버튼 중복 클릭을 막았어<\/span><\/li>/);
  assert.match(html, /<ul><li>하위 항목도 <strong>자연스럽게<\/strong> 들어가야 해<\/li><\/ul>/);
  assert.match(html, /<ol><li>테스트를 모두 통과했어<\/li><li>실서버 반영까지 마쳤어<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>장애가 다시 나면 바로 이전 버전으로 되돌릴 수 있어.<\/p><\/blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<div class="md-table-wrap"><table>/);
  assert.match(html, /<th style="text-align:center">결과<\/th><th style="text-align:right">소요 시간<\/th>/);
  assert.match(html, /<td><code>a\|b<\/code> 검사<\/td><td style="text-align:center">통과 \| 확인<\/td><td style="text-align:right">45ms<\/td>/);
  assert.match(html, /<pre><code>status=ok\nerrors=0<\/code><\/pre>/);
});

test('renderPresentationMarkdown preserves snake_case identifiers and avoids stray emphasis inside words', () => {
  const html = renderPresentationMarkdown('변수 snake_case_name 과 foo__bar__baz 는 그대로 두고, _기울임_ 과 __굵게__ 만 적용해.');
  assert.match(html, /snake_case_name/);
  assert.match(html, /foo__bar__baz/);
  assert.match(html, /<em>기울임<\/em>/);
  assert.match(html, /<strong>굵게<\/strong>/);
});

test('renderPresentationMarkdown escapes raw HTML and blocks script, event handler, and dangerous URI injection', () => {
  const payload = [
    '# <script>alert(1)</script>',
    '',
    '본문 <img src=x onerror="alert(1)"> <svg onload=alert(2)> <iframe src="https://evil.test"></iframe>',
    '',
    '- **<script>evil()</script>**',
    '- [클릭](javascript:alert(1))',
    '- [데이터](data:text/html,<script>alert(3)</script>)',
    '- [정상 링크](https://example.com/report)',
    '- ![외부 이미지](https://evil.test/tracker.png)',
    '',
    '| 열 | 값 |',
    '| --- | --- |',
    '| `</code><script>x()</script>` | <b onclick="pwn()">bold</b> |',
  ].join('\n');

  const html = renderPresentationMarkdown(payload);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<svg\b/i);
  assert.doesNotMatch(html, /<iframe\b/i);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<[^>]*(?:src|href)=[^>]*evil\.test/i);

  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(html.includes('<span class="md-link">정상 링크 <code class="md-link-url">https://example.com/report</code></span>'));
  assert.ok(html.includes('외부 이미지'));
  assert.ok(html.includes('&lt;/code&gt;&lt;script&gt;x()&lt;/script&gt;'));

  // Deeply nested blockquotes do not overflow the stack.
  const deep = renderPresentationMarkdown(`${'> '.repeat(64)}깊은 인용`);
  assert.ok(deep.includes('깊은 인용'));
});

test('renderPresentationMarkdown renders safe http/https links as non-clickable copyable text without fake hyperlink styling', () => {
  const md = [
    '- [배포 리포트](https://example.com/report)',
    '- [https://example.com/same](https://example.com/same)',
    '- [https://example.com](https://example.com)',
    '- [로컬 미리보기](http://localhost:3000/preview)',
    '- [인증 포함](https://user:pass@example.com/secret)',
    '- [자바스크립트](javascript:alert(1))',
  ].join('\n');

  const html = renderPresentationMarkdown(md);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /\.md-link\{[^}]*text-decoration\s*:\s*underline/i);
  assert.doesNotMatch(html, /\.md-link\{[^}]*color\s*:\s*var\(--accent\)/i);
  assert.match(html, /\.rubato-md \.md-link-url\{[^}]*color:var\(--muted\)/);

  assert.ok(html.includes('<span class="md-link">배포 리포트 <code class="md-link-url">https://example.com/report</code></span>'));
  assert.ok(html.includes('<li><span class="md-link"><code class="md-link-url">https://example.com/same</code></span></li>'));
  assert.ok(html.includes('<li><span class="md-link"><code class="md-link-url">https://example.com/</code></span></li>'));
  assert.ok(html.includes('<span class="md-link">로컬 미리보기 <code class="md-link-url">http://localhost:3000/preview</code></span>'));
  assert.ok(html.includes('<li>인증 포함</li>'));
  assert.ok(html.includes('<li>자바스크립트</li>'));
  assert.doesNotMatch(html, /user:pass|javascript:/i);
});

test('renderPresentationMarkdown supports safe <details>/<summary> blocks with theme styling and rejects unsafe HTML/attributes', () => {
  const md = [
    '요약 문장이 먼저 나와.',
    '',
    '<details>',
    '<summary>**세부 항목** (`3건`)</summary>',
    '',
    '- 첫 번째 항목',
    '- 두 번째 항목',
    '',
    '| 항목 | 결과 |',
    '| --- | ---: |',
    '| 빌드 | 통과 |',
    '',
    '</details>',
    '',
    '<details open>',
    '<summary>펼쳐 둔 메모</summary>',
    '바로 보이는 설명이야.',
    '</details>',
    '',
    '<details><summary>한 줄 접기</summary>간단한 **본문**</details>',
    '',
    '```html',
    '<details><summary>코드 안</summary>그대로 보여야 해</details>',
    '```',
  ].join('\n');

  const html = renderPresentationMarkdown(md);
  assert.match(html, /\.rubato-md details\{[^}]*background:var\(--paper\)/);
  assert.match(html, /\.rubato-md summary\{[^}]*background:var\(--raised\)/);
  assert.match(html, /<details><summary><span class="md-summary-label"><strong>세부 항목<\/strong> \(<code>3건<\/code>\)<\/span><\/summary><div class="md-details-body"><ul><li>첫 번째 항목<\/li><li>두 번째 항목<\/li><\/ul><div class="md-table-wrap"><table>/);
  assert.match(html, /<details open><summary><span class="md-summary-label">펼쳐 둔 메모<\/span><\/summary><div class="md-details-body"><p>바로 보이는 설명이야\.<\/p><\/div><\/details>/);
  assert.match(html, /<details><summary><span class="md-summary-label">한 줄 접기<\/span><\/summary><div class="md-details-body"><p>간단한 <strong>본문<\/strong><\/p><\/div><\/details>/);
  assert.ok(html.includes('<pre><code>&lt;details&gt;&lt;summary&gt;코드 안&lt;/summary&gt;그대로 보여야 해&lt;/details&gt;</code></pre>'));

  // XSS, arbitrary attributes, missing summary, and unclosed tags must be escaped.
  const unsafe = [
    '<details onclick="alert(1)"><summary>bad1</summary>x</details>',
    '',
    '<details open="open"><summary>bad2</summary>x</details>',
    '',
    '<details open ontoggle="alert(2)">',
    '<summary>bad3</summary>',
    'body',
    '</details>',
    '',
    '<details>',
    '<summary onclick="alert(3)">bad4</summary>',
    'body',
    '</details>',
    '',
    '<details>',
    'summary 없음',
    '</details>',
    '',
    '<details>',
    '<summary>닫히지 않은 블록</summary>',
    '본문만 있음',
    '',
    '<details><summary><script>alert(4)</script></summary><img src=x onerror=alert(5)></details>',
  ].join('\n');

  const unsafeHtml = renderPresentationMarkdown(unsafe);
  assert.doesNotMatch(unsafeHtml, /<script\b/i);
  assert.doesNotMatch(unsafeHtml, /<img\b/i);
  assert.doesNotMatch(unsafeHtml, /<[^>]+\son[a-z]+\s*=/i);
  assert.ok(unsafeHtml.includes('&lt;details onclick=&quot;alert(1)&quot;&gt;'));
  assert.ok(unsafeHtml.includes('&lt;details open=&quot;open&quot;&gt;'));
  assert.ok(unsafeHtml.includes('&lt;details open ontoggle=&quot;alert(2)&quot;&gt;'));
  assert.ok(unsafeHtml.includes('&lt;summary onclick=&quot;alert(3)&quot;&gt;'));
  assert.ok(unsafeHtml.includes('&lt;details&gt;\nsummary 없음\n&lt;/details&gt;'));
  assert.ok(unsafeHtml.includes('&lt;summary&gt;닫히지 않은 블록&lt;/summary&gt;'));
  assert.match(unsafeHtml, /<details><summary><span class="md-summary-label">&lt;script&gt;alert\(4\)&lt;\/script&gt;<\/span><\/summary><div class="md-details-body"><p>&lt;img src=x onerror=alert\(5\)&gt;<\/p><\/div><\/details>/);

  // Nesting beyond MAX_DETAILS_NESTING falls back cleanly to escaped text.
  const depth = MAX_DETAILS_NESTING + 3;
  const nestedMd = `${'<details>\n<summary>단계</summary>\n'.repeat(depth)}끝\n${'</details>\n'.repeat(depth)}`;
  const nestedHtml = renderPresentationMarkdown(nestedMd);
  const openedCount = (nestedHtml.match(/<details>/g) ?? []).length;
  assert.equal(openedCount, MAX_DETAILS_NESTING);
  assert.ok(nestedHtml.includes('&lt;details&gt;'));
  assert.ok(nestedHtml.includes('끝'));
});

test('renderPresentationMarkdown handles worst-case adversarial inline inputs in linear time while preserving valid trailing links and code spans', () => {
  const cases = [
    { name: 'unmatched delimiters', input: '*a '.repeat(40_000), expectSubstr: '*a *a ' },
    { name: 'unmatched brackets', input: '['.repeat(128_000), expectSubstr: '[[[[' },
    { name: 'unmatched parens', input: '[a]('.repeat(30_000), expectSubstr: '[a]([a](' },
    { name: 'long space run', input: `${' '.repeat(127_999)}a`, expectSubstr: 'a</p>' },
    { name: 'link with backtick parity flip', input: '*a [x `](u) '.repeat(10_000), expectSubstr: '*a x `' },
    { name: 'image with backtick parity flip', input: '*a ![x `](u) '.repeat(9_200), expectSubstr: '*a x `' },
    { name: 'heading trailing hash backtrack', input: `# a${' '.repeat(120_000)}#x`, expectSubstr: '<h1>a' },
    { name: 'unclosed details storm', input: '<details>\n<summary>a</summary>\n'.repeat(4_000), expectSubstr: '&lt;details&gt;' },
    {
      name: 'deeply nested details',
      input: `${'<details>\n<summary>a</summary>\n'.repeat(2_000)}leaf\n${'</details>\n'.repeat(2_000)}`,
      expectSubstr: 'leaf',
    },
    { name: 'wide details open tag spaces', input: `<details${' '.repeat(120_000)}>x`, expectSubstr: '&lt;details' },
  ];
  for (const { name, input, expectSubstr } of cases) {
    const start = performance.now();
    const html = renderPresentationMarkdown(input);
    const elapsedMs = performance.now() - start;
    assert.ok(html.includes(expectSubstr), `${name} output corrupted`);
    assert.ok(elapsedMs < 250, `${name} took ${elapsedMs.toFixed(1)}ms (expected < 250ms)`);
  }

  // Unmatched outer bracket/paren must not suppress a valid nested link, and inline code spans still shield delimiters.
  const edgeHtml = renderPresentationMarkdown(
    '[ [정상 링크](https://example.com) / [a](( [둘째 링크](https://example.com) / *a `b*` / __굵게__',
  );
  assert.match(edgeHtml, /\[ <span class="md-link">정상 링크 <code class="md-link-url">https:\/\/example\.com\/<\/code><\/span>/);
  assert.match(edgeHtml, /\[a\]\(\( <span class="md-link">둘째 링크 <code class="md-link-url">https:\/\/example\.com\/<\/code><\/span>/);
  assert.match(edgeHtml, /\*a <code>b\*<\/code>/);
  assert.match(edgeHtml, /<strong>굵게<\/strong>/);
});

test('savePresentation validates markdown vs html vs neither vs both vs empty/oversized inputs', (t) => {
  const env = sandbox(t);
  const base = { key: 'report', title: '작업 완료 요약', takeaway: '세 가지 수정이 모두 반영됐어.' };

  // Valid markdown card renders and stores safe HTML.
  const mdSaved = savePresentation({ ...base, markdown: '## 결과\n\n- **완료**' }, 'sess-1', env);
  assert.equal(mdSaved.key, 'report');
  const mdRead = readPresentation('report', env);
  assert.match(mdRead.html, /<article class="rubato-md"><h2>결과<\/h2><ul><li><strong>완료<\/strong><\/li><\/ul><\/article>/);

  // Updating same key with raw html works in place.
  const htmlSaved = savePresentation({ ...base, html: '<section>custom</section>' }, 'sess-1', env);
  assert.equal(htmlSaved.createdAt, mdSaved.createdAt);
  assert.equal(readPresentation('report', env).html, '<section>custom</section>');

  // Reject neither markdown nor html.
  assert.throws(() => savePresentation(base, 'sess-1', env), /markdown or html/i);

  // Reject both markdown and html together.
  assert.throws(() => savePresentation({ ...base, markdown: 'hi', html: '<p>hi</p>' }, 'sess-1', env), /not both/i);

  // Reject empty/whitespace markdown or html.
  assert.throws(() => savePresentation({ ...base, markdown: '   \n\t  ' }, 'sess-1', env), /non-empty markdown/i);
  assert.throws(() => savePresentation({ ...base, html: '   ' }, 'sess-1', env), /non-empty HTML/i);

  // Reject oversized markdown or html.
  assert.throws(() => savePresentation({ ...base, markdown: 'a'.repeat(MARKDOWN_LIMIT + 1) }, 'sess-1', env), /markdown/i);
  assert.throws(() => savePresentation({ ...base, html: 'a'.repeat(HTML_LIMIT + 1) }, 'sess-1', env), /HTML/i);

  // Reject markdown whose escaped HTML expansion exceeds HTML_LIMIT.
  assert.throws(() => savePresentation({ ...base, markdown: '"'.repeat(90_000) }, 'sess-1', env), /exceeds/i);

  // Previous valid card stays untouched after rejected saves.
  assert.equal(readPresentation('report', env).html, '<section>custom</section>');
});

test('companion prompts, default-update-notes, and visual-delivery align on short bubbles, markdown-first cards, 1-line ack, plain-language translation, and density cap', () => {
  const delivery = readFileSync(path.join(promptsDir, 'delivery.pi.md'), 'utf8');
  const soul = readFileSync(path.join(promptsDir, 'soul.pi.md'), 'utf8');
  const tools = readFileSync(path.join(promptsDir, 'tools.pi.md'), 'utf8');
  const visual = readFileSync(visualSkillPath, 'utf8');
  const notes = JSON.parse(readFileSync(path.join(promptsDir, 'default-update-notes.json'), 'utf8'));

  // Delivery: 1-line start-of-work ack allowed; mid-work narration / routine pings / unread catch-up still suppressed.
  assert.match(delivery, /directly assigns work.*1-line acknowledgement.*no mid-work progress narration.*no routine background completion ping.*no catch-up pile/);
  // Delivery: 1-2 line (max 3) bubble cap + mandatory plain-language translation across reply and present.
  assert.match(delivery, /1–2 line bubble \(max 3 lines\)/);
  assert.match(delivery, /Across both `reply` and `present`, I translate internal IDs.*report section labels.*calques into natural everyday sentences/);
  // Delivery: work completion reports default to short reply + present with lightweight markdown by default.
  assert.match(delivery, /work completion reports.*multi-item summaries.*metric tables.*`reply`.*`present`.*lightweight `markdown` by default.*responsive `html`/);
  // Delivery: copy-pasteable outbound drafts remain in reply.
  assert.match(delivery, /copy-pasteable message or caption.*directly in a `reply` bubble/);

  // Soul: voice aligned without code spans or em-dashes, and default-update-notes hash matches current soul.pi.md.
  assert.match(soul, /translated into plain everyday language/);
  assert.match(soul, /one or two lines \(at most three\).*placed on a card/);
  assert.doesNotMatch(soul, /`|—/);
  const soulHash = createHash('sha256').update(soul.trim()).digest('hex');
  assert.equal(notes.pieces.soul.at(-1).defaultHash, soulHash, 'latest soul update note defaultHash must match soul.pi.md');

  // Tools: present described as markdown/HTML card.
  assert.match(tools, /markdown\/HTML card \| `reply`, `present` \|/);

  // Visual-delivery: single file, no telegraphic "concise noun phrases" bias, natural sentences + living subjects/verbs, mandatory translation, density cap, markdown default for present.
  assert.doesNotMatch(visual, /concise noun phrases/);
  assert.match(visual, /natural, complete everyday sentences.*living subjects and verbs/);
  assert.match(visual, /~됨.*~중/);
  assert.match(visual, /translate internal IDs, code names, and report section labels/);
  assert.match(visual, /1 clear takeaway \+ 2–4 focused sections.*3–4 summary boxes or comparison columns.*never cram 10\+ tiny boxes/);
  assert.match(visual, /Use `present` with lightweight `markdown` by default.*Switch to free-form responsive `html`/);
  assert.match(visual, /collapsible `<details><summary>` blocks/);
  assert.match(visual, /Links inside `present` `markdown` render as copyable text \(non-clickable under CSP\)/);
});
