// Safe, zero-dependency Markdown-to-HTML renderer for companion presentation cards.
// Escapes raw HTML (except strictly validated <details>/<summary> blocks), emits zero
// scripts or external URLs, and styles output exclusively with the host's injected
// theme CSS variables.

export const MARKDOWN_LIMIT = 128_000;
export const MAX_DETAILS_NESTING = 4;

const MARKDOWN_STYLE = `<style>
.rubato-md{max-width:68ch;margin:0 auto;padding:var(--gap);line-height:1.65;color:var(--ink);word-break:keep-all;overflow-wrap:break-word}
.rubato-md>:first-child{margin-top:0}
.rubato-md>:last-child{margin-bottom:0}
.rubato-md h1,.rubato-md h2,.rubato-md h3,.rubato-md h4,.rubato-md h5,.rubato-md h6{margin:1.35em 0 .5em;font-weight:650;line-height:1.3;letter-spacing:-.01em;color:var(--ink)}
.rubato-md h1{font-size:1.32em}
.rubato-md h2{font-size:1.14em;padding-top:.15em}
.rubato-md h3{font-size:1.02em}
.rubato-md h4,.rubato-md h5,.rubato-md h6{font-size:.94em;color:var(--muted)}
.rubato-md p{margin:.7em 0}
.rubato-md ul,.rubato-md ol{margin:.65em 0;padding-left:1.35em}
.rubato-md li{margin:.32em 0}
.rubato-md li>ul,.rubato-md li>ol{margin:.25em 0}
.rubato-md li.md-task{list-style:none;margin-left:-1.35em;display:flex;align-items:flex-start;gap:.55em}
.rubato-md .md-check{flex:0 0 auto;width:1.15em;height:1.15em;margin-top:.22em;border:1.5px solid var(--line);border-radius:4px;display:inline-flex;align-items:center;justify-content:center;font-size:.78em;line-height:1;color:transparent;background:var(--paper)}
.rubato-md .md-check-done{border-color:var(--accent);background:var(--accent);color:var(--on-accent,var(--bg))}
.rubato-md strong{font-weight:650}
.rubato-md del{color:var(--muted)}
.rubato-md code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:.88em;background:var(--raised);border:1px solid var(--line);border-radius:5px;padding:.1em .36em}
.rubato-md pre{margin:.9em 0;padding:12px 14px;background:var(--paper);border:1px solid var(--line);border-radius:var(--radius);overflow-x:auto;-webkit-overflow-scrolling:touch;line-height:1.5}
.rubato-md pre code{background:none;border:0;padding:0;font-size:.86em;white-space:pre}
.rubato-md blockquote{margin:.9em 0;padding:.55em 1em;background:var(--paper);border-left:3px solid var(--accent);border-radius:0 calc(var(--radius) * .6) calc(var(--radius) * .6) 0;color:var(--muted)}
.rubato-md blockquote p{margin:.35em 0}
.rubato-md blockquote strong{color:var(--ink)}
.rubato-md hr{border:0;border-top:1px solid var(--line);margin:1.25em 0}
.rubato-md .md-link{color:var(--ink)}
.rubato-md .md-link-url{color:var(--muted);font-size:.84em;overflow-wrap:anywhere}
.rubato-md details{margin:.9em 0;background:var(--paper);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.rubato-md summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:.55em;min-height:var(--hit,44px);padding:10px 14px;font-weight:600;color:var(--ink);background:var(--raised);user-select:none;-webkit-tap-highlight-color:transparent}
.rubato-md summary::-webkit-details-marker{display:none}
.rubato-md summary::before{content:"▸";flex:0 0 auto;color:var(--muted);font-size:.9em;line-height:1;transition:transform .15s ease,color .15s ease}
.rubato-md summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.rubato-md .md-summary-label{min-width:0;flex:1}
.rubato-md details[open]>summary{border-bottom:1px solid var(--line)}
.rubato-md details[open]>summary::before{transform:rotate(90deg);color:var(--accent)}
.rubato-md .md-details-body{padding:12px 14px}
.rubato-md .md-details-body>:first-child{margin-top:0}
.rubato-md .md-details-body>:last-child{margin-bottom:0}
.rubato-md .md-table-wrap{margin:.9em 0;overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:var(--radius);background:var(--paper)}
.rubato-md table{width:100%;border-collapse:collapse;font-size:.92em;font-variant-numeric:tabular-nums}
.rubato-md th,.rubato-md td{padding:9px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line);overflow-wrap:break-word}
.rubato-md th{background:var(--raised);font-weight:600;color:var(--ink);white-space:nowrap}
.rubato-md tbody tr:last-child td{border-bottom:0}
@media (max-width:520px){
.rubato-md th,.rubato-md td{padding:8px 10px}
.rubato-md pre{padding:10px 12px}
.rubato-md summary{padding:10px 12px}
.rubato-md .md-details-body{padding:10px 12px}
}
</style>`;

const ESCAPABLE = new Set(['\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '~', '>']);
const ASCII_WORD = /[A-Za-z0-9_]/;
const MAX_NESTING = 8;

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeHttpUrl(raw) {
  const trimmed = raw.trim().replace(/^<(.*)>$/, '$1').trim();
  // Strip optional markdown link title ("..." or '...') after whitespace.
  const candidate = trimmed.split(/\s+/)[0] ?? '';
  if (!/^https?:\/\//i.test(candidate) || !URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null;
}

function buildMatchMap(text, openCh, closeCh) {
  const matches = new Map();
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) { i++; continue; }
    if (ch === openCh) stack.push(i);
    else if (ch === closeCh && stack.length > 0) matches.set(stack.pop(), i);
  }
  return matches;
}

function buildBacktickRuns(text) {
  const runsByLen = new Map();
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      let ticks = 0;
      while (text[i + ticks] === '`') ticks++;
      let list = runsByLen.get(ticks);
      if (!list) {
        list = [];
        runsByLen.set(ticks, list);
      }
      list.push(i);
      i += ticks;
    } else {
      i++;
    }
  }
  return runsByLen;
}

function findNextIndexAtOrAfter(sorted, minIndex) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < minIndex) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : -1;
}

function findClosingDelimiter(text, start, delim, closingCodeSpan, exhausted, { boundaryWord = false } = {}) {
  let cache = exhausted.get(delim);
  if (cache) {
    if (start >= cache.tailFrom) return -1;
    if (cache.deadEnds.has(start)) return -1;
    if (start >= cache.from) {
      while (cache.idx < cache.spans.length && cache.spans[cache.idx][1] <= start) {
        cache.idx++;
      }
      if (cache.idx >= cache.spans.length || start < cache.spans[cache.idx][0]) {
        return -1;
      }
    }
  } else {
    cache = { from: Infinity, tailFrom: Infinity, spans: [], idx: 0, deadEnds: new Set() };
    exhausted.set(delim, cache);
  }

  const len = delim.length;
  const skippedSpans = [];
  const visitedEnds = [];
  let hitKnownDead = false;
  let i = start;
  while (i <= text.length - len) {
    if (i >= cache.tailFrom) { hitKnownDead = true; break; }
    if (text[i] === '\\' && i + 1 < text.length) { i += 2; continue; }
    if (text[i] === '`') {
      let ticks = 0;
      while (text[i + ticks] === '`') ticks++;
      const close = closingCodeSpan(i, ticks);
      if (close >= 0) {
        const end = close + ticks;
        skippedSpans.push([i, end]);
        if (cache.deadEnds.has(end)) {
          hitKnownDead = true;
          break;
        }
        visitedEnds.push(end);
        i = end;
      } else {
        i += ticks;
      }
      continue;
    }
    if (text.startsWith(delim, i)) {
      const prev = i > 0 ? text[i - 1] : '';
      const next = i + len < text.length ? text[i + len] : '';
      const validClose = prev && !/\s/.test(prev) && (!boundaryWord || !ASCII_WORD.test(next));
      if (validClose && i > start) return i;
    }
    i++;
  }
  cache.deadEnds.add(start);
  for (const end of visitedEnds) cache.deadEnds.add(end);
  if (!hitKnownDead) {
    const tailFrom = skippedSpans.length ? skippedSpans[skippedSpans.length - 1][1] : start;
    if (tailFrom < cache.tailFrom) cache.tailFrom = tailFrom;
    if (start < cache.from) {
      cache.from = start;
      cache.spans = skippedSpans;
      cache.idx = 0;
    }
  }
  return -1;
}

function renderInline(text, depth = 0) {
  if (depth >= MAX_NESTING) return escapeHtml(text);
  let bracketMatches = null;
  let parenMatches = null;
  let backtickRuns = null;
  const exhaustedDelims = new Map();
  const matchingBracket = (openIndex) => {
    if (!bracketMatches) bracketMatches = buildMatchMap(text, '[', ']');
    return bracketMatches.get(openIndex) ?? -1;
  };
  const matchingParen = (openIndex) => {
    if (!parenMatches) parenMatches = buildMatchMap(text, '(', ')');
    return parenMatches.get(openIndex) ?? -1;
  };
  const closingCodeSpan = (openIndex, ticks) => {
    if (!backtickRuns) backtickRuns = buildBacktickRuns(text);
    const list = backtickRuns.get(ticks);
    return list ? findNextIndexAtOrAfter(list, openIndex + ticks) : -1;
  };
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // Hard line breaks (two+ spaces or trailing backslash before newline)
    if (ch === '\n') {
      out += '\n';
      i++;
      continue;
    }
    if (ch === ' ' && text[i + 1] === ' ') {
      let j = i;
      while (text[j] === ' ') j++;
      if (text[j] === '\n') {
        out += '<br>';
        i = j + 1;
        continue;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '\\') {
      if (text[i + 1] === '\n') {
        out += '<br>';
        i += 2;
        continue;
      }
      if (i + 1 < text.length && ESCAPABLE.has(text[i + 1])) {
        out += escapeHtml(text[i + 1]);
        i += 2;
        continue;
      }
    }

    // Inline code spans
    if (ch === '`') {
      let ticks = 0;
      while (text[i + ticks] === '`') ticks++;
      const close = closingCodeSpan(i, ticks);
      if (close >= 0) {
        let code = text.slice(i + ticks, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out += `<code>${escapeHtml(code)}</code>`;
        i = close + ticks;
        continue;
      }
      out += escapeHtml('`'.repeat(ticks));
      i += ticks;
      continue;
    }

    // Images ![alt](url): never emit external <img> under strict CSP; show alt text safely.
    if (ch === '!' && text[i + 1] === '[') {
      const closeBracket = matchingBracket(i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = matchingParen(closeBracket + 1);
        if (closeParen > closeBracket + 1) {
          const alt = text.slice(i + 2, closeBracket);
          out += escapeHtml(alt);
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Links [label](url): render safe http(s) links as non-clickable copyable URLs;
    // never emit active <a href> or javascript:/data: URIs under sandboxed CSP.
    if (ch === '[') {
      const closeBracket = matchingBracket(i);
      if (closeBracket > i && text[closeBracket + 1] === '(') {
        const closeParen = matchingParen(closeBracket + 1);
        if (closeParen > closeBracket + 1) {
          const label = text.slice(i + 1, closeBracket);
          const rawUrl = text.slice(closeBracket + 2, closeParen);
          const renderedLabel = renderInline(label, depth + 1);
          const safeUrl = safeHttpUrl(rawUrl);
          if (safeUrl) {
            const trimmedLabel = label.trim();
            const sameAsUrl = !trimmedLabel || trimmedLabel === safeUrl || safeHttpUrl(trimmedLabel) === safeUrl;
            const urlCode = `<code class="md-link-url">${escapeHtml(safeUrl)}</code>`;
            out += sameAsUrl
              ? `<span class="md-link">${urlCode}</span>`
              : `<span class="md-link">${renderedLabel} ${urlCode}</span>`;
          } else {
            out += renderedLabel;
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold + Italic (***text***)
    if (text.startsWith('***', i) && text[i + 3] && !/\s/.test(text[i + 3])) {
      const close = findClosingDelimiter(text, i + 3, '***', closingCodeSpan, exhaustedDelims);
      if (close > i + 3) {
        out += `<strong><em>${renderInline(text.slice(i + 3, close), depth + 1)}</em></strong>`;
        i = close + 3;
        continue;
      }
    }

    // Bold (**text** or __text__)
    if ((text.startsWith('**', i) || text.startsWith('__', i)) && text[i + 2] && !/\s/.test(text[i + 2])) {
      const delim = text.slice(i, i + 2);
      const boundaryWord = delim === '__';
      const prev = i > 0 ? text[i - 1] : '';
      if (!boundaryWord || !ASCII_WORD.test(prev)) {
        const close = findClosingDelimiter(text, i + 2, delim, closingCodeSpan, exhaustedDelims, { boundaryWord });
        if (close > i + 2) {
          out += `<strong>${renderInline(text.slice(i + 2, close), depth + 1)}</strong>`;
          i = close + 2;
          continue;
        }
      }
    }

    // Strikethrough (~~text~~)
    if (text.startsWith('~~', i) && text[i + 2] && !/\s/.test(text[i + 2])) {
      const close = findClosingDelimiter(text, i + 2, '~~', closingCodeSpan, exhaustedDelims);
      if (close > i + 2) {
        out += `<del>${renderInline(text.slice(i + 2, close), depth + 1)}</del>`;
        i = close + 2;
        continue;
      }
    }

    // Italic (*text* or _text_)
    if ((ch === '*' || ch === '_') && text[i + 1] !== ch && text[i + 1] && !/\s/.test(text[i + 1])) {
      const boundaryWord = ch === '_';
      const prev = i > 0 ? text[i - 1] : '';
      if (!boundaryWord || !ASCII_WORD.test(prev)) {
        const close = findClosingDelimiter(text, i + 1, ch, closingCodeSpan, exhaustedDelims, { boundaryWord });
        if (close > i + 1) {
          out += `<em>${renderInline(text.slice(i + 1, close), depth + 1)}</em>`;
          i = close + 1;
          continue;
        }
      }
    }

    out += escapeHtml(ch);
    i++;
  }
  return out;
}

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE_RE = /^ {0,3}> ?(.*)$/;
const LIST_RE = /^([ \t]*)([-*+]|(\d{1,9})\.)[ \t]+(.*)$/;
const TASK_RE = /^\[([ xX])\][ \t]+(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

function stripTrailingHeadingHashes(raw) {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end--;
  let hashStart = end;
  while (hashStart > 0 && raw[hashStart - 1] === '#') hashStart--;
  if (hashStart < end && (hashStart === 0 || raw[hashStart - 1] === ' ' || raw[hashStart - 1] === '\t')) {
    end = hashStart;
    while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end--;
  }
  return raw.slice(0, end).trim();
}

function indentWidth(whitespace) {
  let width = 0;
  for (const ch of whitespace) width += ch === '\t' ? 2 : 1;
  return width;
}

function splitTableRow(line) {
  const trimmed = line.trim();
  const body = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  let inCode = false;
  let tickCount = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && body[i + 1] === '|' && !inCode) {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      let run = 0;
      while (body[i + run] === '`') run++;
      if (!inCode) { inCode = true; tickCount = run; }
      else if (run === tickCount) { inCode = false; tickCount = 0; }
      current += '`'.repeat(run);
      i += run - 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(headerLine, sepLine) {
  if (!headerLine.includes('|') || !sepLine.includes('-')) return null;
  const headerCells = splitTableRow(headerLine);
  const sepCells = splitTableRow(sepLine);
  if (headerCells.length === 0 || sepCells.length !== headerCells.length) return null;
  if (headerCells.length === 1 && !sepLine.includes('|')) return null;
  const alignments = [];
  for (const cell of sepCells) {
    if (!TABLE_SEP_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return { headerCells, alignments };
}

function parseDetailsOpenTag(line) {
  let pos = 0;
  while (pos < 3 && line[pos] === ' ') pos++;
  if (line.slice(pos, pos + 8).toLowerCase() !== '<details') return null;
  const next = line[pos + 8];
  if (next !== '>' && next !== ' ' && next !== '\t') return null;
  const gt = line.indexOf('>', pos + 8);
  if (gt < 0) return null;
  const attr = line.slice(pos + 8, gt).trim();
  if (attr !== '' && attr.toLowerCase() !== 'open') return null;
  return { open: attr.length > 0, rest: line.slice(gt + 1) };
}

function parseSummaryOpenTag(text) {
  const trimmed = text.trimStart();
  if (trimmed.slice(0, 8).toLowerCase() !== '<summary') return null;
  const next = trimmed[8];
  if (next !== '>' && next !== ' ' && next !== '\t') return null;
  const gt = trimmed.indexOf('>', 8);
  if (gt < 0) return null;
  if (trimmed.slice(8, gt).trim() !== '') return null;
  return trimmed.slice(gt + 1);
}

function parseInlineSummary(text) {
  const afterOpen = parseSummaryOpenTag(text);
  if (afterOpen === null) return null;
  const closeMatch = /<\/summary>/i.exec(afterOpen);
  if (!closeMatch) return null;
  const closeIdx = closeMatch.index;
  const summary = afterOpen.slice(0, closeIdx).trim();
  if (!summary) return null;
  return { summary, rest: afterOpen.slice(closeIdx + 10) };
}

function isDetailsCloseLine(line) {
  let pos = 0;
  while (pos < 3 && line[pos] === ' ') pos++;
  return line.slice(pos).trimEnd().toLowerCase() === '</details>';
}

function isSummaryCloseLine(line) {
  let pos = 0;
  while (pos < 3 && line[pos] === ' ') pos++;
  return line.slice(pos).trimEnd().toLowerCase() === '</summary>';
}

function buildDetailsMatchMap(lines) {
  const n = lines.length;
  const nextNonBlank = new Int32Array(n + 1);
  const nextSummaryClose = new Int32Array(n + 1);
  nextNonBlank[n] = n;
  nextSummaryClose[n] = -1;
  for (let i = n - 1; i >= 0; i--) {
    nextNonBlank[i] = lines[i].trim() ? i : nextNonBlank[i + 1];
    nextSummaryClose[i] = isSummaryCloseLine(lines[i]) ? i : nextSummaryClose[i + 1];
  }

  const matches = new Map();
  const stack = [];
  let fenceCloseRe = null;
  for (let i = 0; i < n; i++) {
    const line = lines[i];
    if (fenceCloseRe) {
      if (fenceCloseRe.test(line)) fenceCloseRe = null;
      continue;
    }
    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      fenceCloseRe = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`);
      continue;
    }

    const openTag = parseDetailsOpenTag(line);
    if (openTag) {
      if (!openTag.rest.trim()) {
        stack.push({ index: i, open: openTag.open, inlineSummary: null, firstBodyLine: '' });
        continue;
      }
      const sum = parseInlineSummary(openTag.rest);
      if (sum) {
        const closeMatch = /<\/details>/i.exec(sum.rest);
        if (closeMatch) {
          const closePos = closeMatch.index;
          const afterClose = sum.rest.slice(closePos + 10);
          if (
            !afterClose.trim() &&
            !/<\/details>/i.test(afterClose) &&
            !/<details/i.test(sum.rest)
          ) {
            matches.set(i, {
              open: openTag.open,
              summary: sum.summary,
              firstBodyLine: sum.rest.slice(0, closePos),
              bodyStart: i + 1,
              bodyEnd: i + 1,
              nextIndex: i + 1,
            });
          }
        } else if (!/<details/i.test(sum.rest)) {
          stack.push({ index: i, open: openTag.open, inlineSummary: sum.summary, firstBodyLine: sum.rest });
        }
      }
      continue;
    }

    if (isDetailsCloseLine(line) && stack.length > 0) {
      const opener = stack.pop();
      if (opener.inlineSummary !== null) {
        matches.set(opener.index, {
          open: opener.open,
          summary: opener.inlineSummary,
          firstBodyLine: opener.firstBodyLine,
          bodyStart: opener.index + 1,
          bodyEnd: i,
          nextIndex: i + 1,
        });
        continue;
      }
      const summaryIdx = nextNonBlank[opener.index + 1];
      if (summaryIdx < i) {
        const inlineSum = parseInlineSummary(lines[summaryIdx]);
        if (inlineSum) {
          matches.set(opener.index, {
            open: opener.open,
            summary: inlineSum.summary,
            firstBodyLine: inlineSum.rest,
            bodyStart: summaryIdx + 1,
            bodyEnd: i,
            nextIndex: i + 1,
          });
          continue;
        }
        const afterOpen = parseSummaryOpenTag(lines[summaryIdx]);
        if (afterOpen !== null && !afterOpen.trim()) {
          const closeSum = nextSummaryClose[summaryIdx + 1];
          if (closeSum > summaryIdx && closeSum < i && closeSum - summaryIdx <= 10) {
            const summaryText = lines.slice(summaryIdx + 1, closeSum).join('\n').trim();
            if (summaryText && !/<\/?(?:details|summary)\b/i.test(summaryText)) {
              matches.set(opener.index, {
                open: opener.open,
                summary: summaryText,
                firstBodyLine: '',
                bodyStart: closeSum + 1,
                bodyEnd: i,
                nextIndex: i + 1,
              });
            }
          }
        }
      }
    }
  }
  return matches;
}

function startsBlock(lines, index, getDetailsMatch) {
  const line = lines[index];
  if (!line || !line.trim()) return true;
  if (FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || QUOTE_RE.test(line) || LIST_RE.test(line)) {
    return true;
  }
  if (getDetailsMatch && getDetailsMatch(index)) return true;
  if (index + 1 < lines.length && parseTableAlignments(line, lines[index + 1])) return true;
  return false;
}

function parseList(lines, startIndex, depth = 0) {
  const first = lines[startIndex].match(LIST_RE);
  const baseIndent = indentWidth(first[1]);
  const ordered = Boolean(first[3]);
  const startNum = ordered ? Number.parseInt(first[3], 10) : 1;
  const items = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // Keep going only if the next non-blank line continues this list at >= baseIndent.
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      const nextMatch = next < lines.length ? lines[next].match(LIST_RE) : null;
      if (nextMatch && indentWidth(nextMatch[1]) === baseIndent && Boolean(nextMatch[3]) === ordered) {
        i = next;
        continue;
      }
      break;
    }
    if (HR_RE.test(line)) break;
    const match = line.match(LIST_RE);
    if (!match) break;
    const indent = indentWidth(match[1]);
    if (indent < baseIndent) break;
    if (indent === baseIndent && Boolean(match[3]) !== ordered) break;
    if (indent > baseIndent && depth < MAX_NESTING) {
      if (!items.length) break;
      const nested = parseList(lines, i, depth + 1);
      items[items.length - 1].children.push(nested.html);
      i = nested.nextIndex;
      continue;
    }

    const contentLines = [match[4]];
    const children = [];
    i++;
    while (i < lines.length) {
      const peek = lines[i];
      if (!peek.trim()) break;
      if (HR_RE.test(peek)) break;
      const subMatch = peek.match(LIST_RE);
      if (subMatch) {
        const subIndent = indentWidth(subMatch[1]);
        if (subIndent <= baseIndent) break;
        if (depth < MAX_NESTING) {
          const nested = parseList(lines, i, depth + 1);
          children.push(nested.html);
          i = nested.nextIndex;
          continue;
        }
      }
      if (FENCE_RE.test(peek) || HEADING_RE.test(peek) || QUOTE_RE.test(peek)) break;
      const leading = peek.match(/^([ \t]+)/);
      if (leading && indentWidth(leading[1]) > baseIndent) {
        contentLines.push(peek.trim());
        i++;
        continue;
      }
      break;
    }
    items.push({ text: contentLines.join('\n'), children });
  }

  const tag = ordered ? 'ol' : 'ul';
  const openTag = ordered && startNum !== 1 ? `<ol start="${startNum}">` : `<${tag}>`;
  const renderedItems = items.map(({ text, children }) => {
    const task = !ordered ? text.match(TASK_RE) : null;
    if (task) {
      const done = task[1].toLowerCase() === 'x';
      const checkClass = done ? 'md-check md-check-done' : 'md-check';
      const body = `<span>${renderInline(task[2])}${children.join('')}</span>`;
      return `<li class="md-task"><span class="${checkClass}" aria-hidden="true">${done ? '✓' : ''}</span>${body}</li>`;
    }
    return `<li>${renderInline(text)}${children.join('')}</li>`;
  }).join('');
  return { html: `${openTag}${renderedItems}</${tag}>`, nextIndex: i };
}

function renderBlocks(lines, depth = 0, detailsDepth = 0) {
  const blocks = [];
  const allowDetails = detailsDepth < MAX_DETAILS_NESTING && depth < MAX_NESTING;
  let detailsMatches = null;
  const getDetailsMatch = allowDetails
    ? (index) => {
        if (!detailsMatches) {
          if (!parseDetailsOpenTag(lines[index])) return undefined;
          detailsMatches = buildDetailsMatchMap(lines);
        }
        return detailsMatches.get(index);
      }
    : null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Fenced code block
    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      const closeRe = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`);
      const codeLines = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Safe collapsible <details><summary>...</summary>...</details> block
    const detailsMatch = getDetailsMatch ? getDetailsMatch(i) : undefined;
    if (detailsMatch) {
      const bodyLines = [];
      if (detailsMatch.firstBodyLine && detailsMatch.firstBodyLine.trim()) {
        bodyLines.push(detailsMatch.firstBodyLine.trimStart());
      }
      for (let j = detailsMatch.bodyStart; j < detailsMatch.bodyEnd; j++) {
        bodyLines.push(lines[j]);
      }
      const bodyHtml = bodyLines.length
        ? renderBlocks(bodyLines, depth + 1, detailsDepth + 1)
        : '';
      const openAttr = detailsMatch.open ? ' open' : '';
      const summaryHtml = `<summary><span class="md-summary-label">${renderInline(detailsMatch.summary)}</span></summary>`;
      const contentHtml = bodyHtml ? `<div class="md-details-body">${bodyHtml}</div>` : '';
      blocks.push(`<details${openAttr}>${summaryHtml}${contentHtml}</details>`);
      i = detailsMatch.nextIndex;
      continue;
    }

    // Horizontal rule (check before list so `- - -` or `***` is an hr)
    if (HR_RE.test(line)) {
      blocks.push('<hr>');
      i++;
      continue;
    }

    // ATX Heading
    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length;
      const content = stripTrailingHeadingHashes(heading[2] ?? '');
      blocks.push(`<h${level}>${renderInline(content)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const q = lines[i].match(QUOTE_RE);
        if (!q) break;
        quoteLines.push(q[1]);
        i++;
      }
      const inner = depth < MAX_NESTING
        ? renderBlocks(quoteLines, depth + 1, detailsDepth)
        : `<p>${renderInline(quoteLines.join('\n'))}</p>`;
      blocks.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    // GFM Table
    if (i + 1 < lines.length) {
      const table = parseTableAlignments(line, lines[i + 1]);
      if (table) {
        const { headerCells, alignments } = table;
        const cellAlign = idx => alignments[idx] && alignments[idx] !== 'left' ? ` style="text-align:${alignments[idx]}"` : '';
        const head = `<thead><tr>${headerCells.map((cell, idx) => `<th${cellAlign(idx)}>${renderInline(cell)}</th>`).join('')}</tr></thead>`;
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !FENCE_RE.test(lines[i]) && !HEADING_RE.test(lines[i]) && !QUOTE_RE.test(lines[i]) && !HR_RE.test(lines[i]) && !(getDetailsMatch && getDetailsMatch(i))) {
          const rawCells = splitTableRow(lines[i]);
          const cells = Array.from({ length: headerCells.length }, (_, idx) => rawCells[idx] ?? '');
          rows.push(`<tr>${cells.map((cell, idx) => `<td${cellAlign(idx)}>${renderInline(cell)}</td>`).join('')}</tr>`);
          i++;
        }
        const body = rows.length ? `<tbody>${rows.join('')}</tbody>` : '';
        blocks.push(`<div class="md-table-wrap"><table>${head}${body}</table></div>`);
        continue;
      }
    }

    // Lists
    if (LIST_RE.test(line)) {
      const list = parseList(lines, i, depth);
      blocks.push(list.html);
      i = list.nextIndex;
      continue;
    }

    // Paragraph
    const para = [line.trimEnd()];
    i++;
    while (i < lines.length && !startsBlock(lines, i, getDetailsMatch)) {
      para.push(lines[i].trimEnd());
      i++;
    }
    blocks.push(`<p>${renderInline(para.join('\n'))}</p>`);
  }
  return blocks.join('');
}

export function renderPresentationMarkdown(markdown) {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const body = renderBlocks(normalized.split('\n'));
  return `${MARKDOWN_STYLE}<article class="rubato-md">${body}</article>`;
}
