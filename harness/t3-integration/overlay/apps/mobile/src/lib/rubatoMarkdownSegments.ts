/**
 * Splits a markdown reply into native-rendered markdown runs, alerts, GFM tables, `<details>` blocks, and
 * interactive `html preview` fences so the mobile app can render tables with responsive column
 * sizing + `data-tone` text colours, collapsible `<details>`, and live HTML previews (reply-visuals-edits.mjs).
 */

export type RubatoTone = "good" | "warn" | "bad";
export type TableAlignment = "left" | "center" | "right";

export interface TableCellRun {
  readonly text: string;
  readonly tone?: RubatoTone;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly code?: boolean;
  readonly href?: string;
}

export interface TableCell {
  readonly raw: string;
  readonly plainText: string;
  readonly runs: ReadonlyArray<TableCellRun>;
  readonly tone?: RubatoTone;
}

export interface RubatoTableSegment {
  readonly kind: "table";
  readonly key: string;
  readonly headers: ReadonlyArray<TableCell>;
  readonly rows: ReadonlyArray<ReadonlyArray<TableCell>>;
  readonly alignments: ReadonlyArray<TableAlignment>;
}

export type AlertKind = import("@t3tools/shared/themePalettes").RubatoAlertKind;

/** Center a short sentence, never a list, quotation, code block or extended reading. */
export function centerAlertBody(body: string): boolean {
  return body.length <= 120 && !/\n|^(?: {4}|\t)|^\s*(?:[-*+]\s|\d+[.)]\s|[#>|<]|`{3}|~{3}|!\[)/.test(body);
}

export interface RubatoAlertSegment {
  readonly kind: "alert";
  readonly key: string;
  readonly alert: AlertKind;
  readonly body: string;
}

export interface RubatoDetailsSegment {
  readonly kind: "details";
  readonly key: string;
  readonly summary: string;
  readonly body: string;
  readonly defaultOpen: boolean;
}

export interface RubatoHtmlPreviewSegment {
  readonly kind: "html-preview";
  readonly key: string;
  readonly code: string;
  readonly title: string | null;
  readonly isComplete: boolean;
}

export interface RubatoMarkdownTextSegment {
  readonly kind: "markdown";
  readonly key: string;
  readonly content: string;
}

export type RubatoMarkdownSegment =
  | RubatoMarkdownTextSegment
  | RubatoTableSegment
  | RubatoAlertSegment
  | RubatoDetailsSegment
  | RubatoHtmlPreviewSegment;

export type MobileTableLayout =
  | {
      readonly mode: "fit";
      readonly columnWidths: ReadonlyArray<number>;
      readonly totalWidth: number;
    }
  | {
      readonly mode: "sticky";
      readonly firstColumnWidth: number;
      readonly otherColumnWidths: ReadonlyArray<number>;
      readonly scrollContentWidth: number;
    };

const ALERT = /^ {0,3}>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/im;
const QUOTE = /^ {0,3}>[ \t]?/;
const INSIGHT = /^( {0,3})(`?)★ Insight[ \t]+─{3,}\2[ \t]*$/m;
const INSIGHT_END = /^( {0,3})(`?)─{3,}\2[ \t]*$/;
const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/;
const HTML_PREVIEW_FENCE_OPEN =
  /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*(?:html-preview\b([^\n]*)|html[ \t]+([^\n]*\bpreview\b[^\n]*))$/i;
const FENCE_TITLE = /(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const TABLE_DELIMITER_CELL = /^:?-{1,}:?$/;
const DETAILS_OPEN_LINE = /^[ \t]{0,3}<details\b([^>]*)>/i;
const DETAILS_CLOSE_TAG = /<\/details\s*>/i;
const SUMMARY_BLOCK = /<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i;

const MOBILE_HTML_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

function extractFenceTitle(meta: string | undefined): string | null {
  if (!meta) return null;
  const match = FENCE_TITLE.exec(meta);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value && value.trim().length > 0 ? value.trim() : null;
}

/** scrollHeight already includes the viewport; feeding extra padding back grows a full-height card every layout. */
export function mobileHtmlPreviewHeight(scrollHeight: number, viewportHeight: number): number {
  const cap = Math.min(560, Math.round(viewportHeight * 0.55));
  return Math.min(cap, Math.max(180, Math.ceil(scrollHeight)));
}

/**
 * Wraps an inline `html preview` snippet into a self-contained HTML document with a strict CSP
 * (no network requests or external navigation) and a height reporter for React Native WebView.
 */
export function buildMobileHtmlPreviewDocument(
  source: string,
  page: { readonly dark: boolean; readonly background: string; readonly foreground: string },
): string {
  const { dark } = page;
  const trimmed = source.trim();
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${MOBILE_HTML_PREVIEW_CSP}" />`;
  const themeStyle = `<style data-rubato-theme>:root{color-scheme:${dark ? "dark" : "light"};}</style>`;
  const resizeScript = `<script>
(function(){
  function report(){
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    if (h > 0 && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: "rubato-html-height", height: h }));
    }
  }
  window.addEventListener("load", report);
  document.addEventListener("DOMContentLoaded", report);
  if (typeof ResizeObserver !== "undefined" && document.documentElement) {
    new ResizeObserver(report).observe(document.documentElement);
  }
  setTimeout(report, 80);
  setTimeout(report, 300);
})();
</script>`;

  if (/<html[\s>]/i.test(trimmed)) {
    let doc = trimmed;
    if (/<head[\s>]/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}${themeStyle}`);
    } else {
      doc = doc.replace(/<html([^>]*)>/i, `<html$1><head>${cspMeta}${themeStyle}</head>`);
    }
    return /<\/body\s*>/i.test(doc)
      ? doc.replace(/<\/body\s*>/i, `${resizeScript}</body>`)
      : `${doc}${resizeScript}`;
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${cspMeta}
${themeStyle}
<style>
  html, body {
    margin: 0;
    padding: 12px;
    font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
    box-sizing: border-box;
    background: ${page.background};
    color: ${page.foreground};
  }
</style>
</head>
<body>${trimmed}${resizeScript}</body>
</html>`;
}

function decodeEntities(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|amp|apos|gt|lt|nbsp|quot);/gi,
    (entity, dec: string | undefined, hex: string | undefined) => {
      if (dec) {
        const cp = Number.parseInt(dec, 10);
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : entity;
      }
      if (hex) {
        const cp = Number.parseInt(hex, 16);
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : entity;
      }
      switch (entity.toLowerCase()) {
        case "&amp;":
          return "&";
        case "&apos;":
          return "'";
        case "&gt;":
          return ">";
        case "&lt;":
          return "<";
        case "&nbsp;":
          return " ";
        case "&quot;":
          return '"';
        default:
          return entity;
      }
    },
  );
}

/** Fast pre-check; the splitter skips examples inside code fences. */
export function hasRubatoBlockSegments(markdown: string): boolean {
  if (/^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*html(?:-preview\b|[ \t]+[^\n]*\bpreview\b)/im.test(markdown)) return true;
  if (ALERT.test(markdown) || INSIGHT.test(markdown)) return true;
  if (/<details\b/i.test(markdown)) return true;
  if (!markdown.includes("|") || !markdown.includes("-")) return false;
  return /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*\|/m.test(markdown);
}

/** Splits a single GFM table row into raw cell strings, respecting `\|` escapes and `code`. */
export function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  let body = trimmed;
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  let codeTicks = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === "\\" && !inCode && i + 1 < body.length && body[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (body[i + ticks] === "`") ticks += 1;
      if (!inCode) {
        inCode = true;
        codeTicks = ticks;
      } else if (ticks === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      current += body.slice(i, i + ticks);
      i += ticks - 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseDelimiterRow(line: string): TableAlignment[] | null {
  const cells = splitTableRow(line);
  if (!cells || cells.length < 2) return null;
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    const c = cell.trim();
    if (!TABLE_DELIMITER_CELL.test(c)) return null;
    if (c.startsWith(":") && c.endsWith(":")) alignments.push("center");
    else if (c.endsWith(":")) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

const INLINE_TOKEN =
  /<span\b[^>]*\bdata-tone\s*=\s*(?:"(good|warn|bad)"|'(good|warn|bad)'|(good|warn|bad))[^>]*>([\s\S]*?)<\/span\s*>|<br\s*\/?>|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|\*([^*]+)\*|<\/?[a-z][^>]*>/gi;

function parseInlineRuns(
  raw: string,
  inheritedTone?: RubatoTone,
  inheritedBold?: boolean,
): TableCellRun[] {
  const normalized = raw.replace(/&#10;/gi, "\n");
  const runs: TableCellRun[] = [];
  let cursor = 0;

  for (const match of normalized.matchAll(INLINE_TOKEN)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      const plain = decodeEntities(normalized.slice(cursor, start));
      if (plain.length > 0) {
        runs.push({
          text: plain,
          ...(inheritedTone ? { tone: inheritedTone } : {}),
          ...(inheritedBold ? { bold: true } : {}),
        });
      }
    }

    const full = match[0];
    const toneVal = (match[1] ?? match[2] ?? match[3])?.toLowerCase() as RubatoTone | undefined;
    const toneInner = match[4];
    const codeInner = match[5];
    const boldInner = match[6] ?? match[7];
    const linkLabel = match[8];
    const linkHref = match[9];
    const italicInner = match[10];

    if (toneVal && toneInner !== undefined) {
      runs.push(...parseInlineRuns(toneInner, toneVal, true));
    } else if (/^<br\b/i.test(full)) {
      runs.push({ text: "\n" });
    } else if (codeInner !== undefined) {
      runs.push({
        text: decodeEntities(codeInner),
        code: true,
        ...(inheritedTone ? { tone: inheritedTone } : {}),
      });
    } else if (boldInner !== undefined) {
      runs.push(...parseInlineRuns(boldInner, inheritedTone, true));
    } else if (linkLabel !== undefined && linkHref !== undefined) {
      runs.push({
        text: decodeEntities(linkLabel),
        href: linkHref,
        ...(inheritedTone ? { tone: inheritedTone } : {}),
        ...(inheritedBold ? { bold: true } : {}),
      });
    } else if (italicInner !== undefined) {
      runs.push({
        text: decodeEntities(italicInner),
        italic: true,
        ...(inheritedTone ? { tone: inheritedTone } : {}),
        ...(inheritedBold ? { bold: true } : {}),
      });
    }
    // Any other bare HTML tag is stripped while leaving surrounding text intact.
    cursor = start + full.length;
  }

  if (cursor < normalized.length) {
    const tail = decodeEntities(normalized.slice(cursor));
    if (tail.length > 0) {
      runs.push({
        text: tail,
        ...(inheritedTone ? { tone: inheritedTone } : {}),
        ...(inheritedBold ? { bold: true } : {}),
      });
    }
  }

  return runs;
}

export function parseTableCell(raw: string): TableCell {
  const runs = parseInlineRuns(raw.trim());
  const plainText = runs
    .map((r) => r.text)
    .join("")
    .trim();
  const tone = runs.find((r) => r.tone !== undefined)?.tone;
  return { raw, plainText, runs, ...(tone ? { tone } : {}) };
}

function normalizeRowCells(rawCells: string[], colCount: number): TableCell[] {
  const result: TableCell[] = [];
  for (let i = 0; i < colCount; i += 1) {
    result.push(parseTableCell(rawCells[i] ?? ""));
  }
  return result;
}

function cleanSummaryText(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

export function splitRubatoMarkdownSegments(markdown: string): RubatoMarkdownSegment[] {
  if (!hasRubatoBlockSegments(markdown)) {
    return markdown.length > 0 ? [{ kind: "markdown", key: "md:0", content: markdown }] : [];
  }

  const lines = markdown.split(/\r?\n/);
  const segments: RubatoMarkdownSegment[] = [];
  let mdBuffer: string[] = [];
  let segIdx = 0;

  const flushMarkdown = () => {
    const content = mdBuffer.join("\n").replace(/^\n+|\n+$/g, "");
    if (content.length > 0) {
      segments.push({ kind: "markdown", key: `md:${segIdx++}`, content });
    }
    mdBuffer = [];
  };

  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    // Track fenced code blocks so tables or <details> inside code examples stay untouched.
    if (activeFenceChar !== null) {
      mdBuffer.push(line);
      const closeRe = new RegExp(`^[ \\t]{0,3}${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      i += 1;
      continue;
    }

    const htmlPreviewMatch = HTML_PREVIEW_FENCE_OPEN.exec(line);
    if (htmlPreviewMatch) {
      const fenceChar = htmlPreviewMatch[1]![0]!;
      const fenceLen = htmlPreviewMatch[1]!.length;
      const meta = htmlPreviewMatch[2] ?? htmlPreviewMatch[3];
      const title = extractFenceTitle(meta);
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      const codeLines: string[] = [];
      let endIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (closeRe.test(lines[j]!)) {
          endIdx = j;
          break;
        }
        codeLines.push(lines[j]!);
      }
      flushMarkdown();
      segments.push({
        kind: "html-preview",
        key: `html:${segIdx++}`,
        code: codeLines.join("\n"),
        title,
        isComplete: endIdx !== -1,
      });
      i = endIdx !== -1 ? endIdx + 1 : lines.length;
      continue;
    }

    const fenceMatch = FENCE_OPEN.exec(line);
    if (fenceMatch) {
      activeFenceChar = fenceMatch[1]![0]!;
      activeFenceLen = fenceMatch[1]!.length;
      mdBuffer.push(line);
      i += 1;
      continue;
    }

    const alert = ALERT.exec(line);
    const insight = INSIGHT.exec(line);
    if (alert || insight) {
      flushMarkdown();
      const body: string[] = [];
      i += 1;
      let fence: RegExp | undefined;
      while (i < lines.length) {
        const next = lines[i]!;
        if (alert && (!QUOTE.test(next) || (!fence && ALERT.test(next)))) break;
        i += 1;
        if (insight && !fence && INSIGHT_END.exec(next)?.[1] === insight[1]) break;
        const content = alert ? next.replace(QUOTE, "") : next;
        body.push(content);
        if (fence) {
          if (fence.test(content)) fence = undefined;
        } else {
          const ticks = FENCE_OPEN.exec(content)?.[1];
          if (ticks) fence = new RegExp(`^ {0,3}${ticks[0]}{${ticks.length},}[ \\t]*$`);
        }
      }
      segments.push({
        kind: "alert", key: `alert:${segIdx++}`,
        alert: insight ? "insight" : alert![1]!.toLowerCase() as AlertKind,
        body: body.join("\n").replace(/^\n+|\n+$/g, ""),
      });
      continue;
    }

    // Check for <details> block (must have a matching </details> outside fences).
    const detailsOpen = DETAILS_OPEN_LINE.exec(line);
    if (detailsOpen) {
      let depth = 0;
      let endIdx = -1;
      let innerFenceChar: string | null = null;
      let innerFenceLen = 0;

      for (let j = i; j < lines.length; j += 1) {
        const candidate = lines[j]!;
        if (innerFenceChar !== null) {
          const innerClose = new RegExp(`^[ \\t]{0,3}${innerFenceChar}{${innerFenceLen},}[ \\t]*$`);
          if (innerClose.test(candidate)) {
            innerFenceChar = null;
            innerFenceLen = 0;
          }
          continue;
        }
        const innerFence = FENCE_OPEN.exec(candidate);
        if (innerFence) {
          innerFenceChar = innerFence[1]![0]!;
          innerFenceLen = innerFence[1]!.length;
          continue;
        }
        const opens = (candidate.match(/<details\b/gi) ?? []).length;
        const closes = (candidate.match(/<\/details\s*>/gi) ?? []).length;
        depth += opens - closes;
        if (depth <= 0 && DETAILS_CLOSE_TAG.test(candidate)) {
          endIdx = j;
          break;
        }
      }

      if (endIdx !== -1) {
        const rawBlock = lines.slice(i, endIdx + 1).join("\n");
        const inner = rawBlock
          .replace(/^[ \t]{0,3}<details\b[^>]*>/i, "")
          .replace(/<\/details\s*>[ \t]*$/i, "");
        const summaryMatch = SUMMARY_BLOCK.exec(inner);
        const summary = summaryMatch ? cleanSummaryText(summaryMatch[1] ?? "") : "";
        const body = (
          summaryMatch
            ? inner.slice(0, summaryMatch.index) +
              inner.slice(summaryMatch.index + summaryMatch[0].length)
            : inner
        ).trim();
        const defaultOpen = /\bopen\b/i.test(detailsOpen[1] ?? "");

        flushMarkdown();
        segments.push({
          kind: "details",
          key: `details:${segIdx++}`,
          summary,
          body,
          defaultOpen,
        });
        i = endIdx + 1;
        continue;
      }
    }

    // Check for GFM table: header row + delimiter row.
    if (i + 1 < lines.length) {
      const alignments = parseDelimiterRow(lines[i + 1]!);
      if (alignments) {
        const headerRaw = splitTableRow(line);
        if (headerRaw && headerRaw.length === alignments.length) {
          const colCount = alignments.length;
          const headers = normalizeRowCells(headerRaw, colCount);
          const rows: TableCell[][] = [];
          let j = i + 2;
          while (j < lines.length) {
            const rowLine = lines[j]!;
            if (rowLine.trim().length === 0 || FENCE_OPEN.test(rowLine)) break;
            const rawCells = splitTableRow(rowLine);
            if (!rawCells) break;
            rows.push(normalizeRowCells(rawCells, colCount));
            j += 1;
          }

          flushMarkdown();
          segments.push({
            kind: "table",
            key: `table:${segIdx++}`,
            headers,
            rows,
            alignments,
          });
          i = j;
          continue;
        }
      }
    }

    mdBuffer.push(line);
    i += 1;
  }

  flushMarkdown();
  return segments;
}

/** Estimates rendered single-line width of text in points for Korean + Latin text. */
function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    if (ch === "\n") continue;
    const code = ch.codePointAt(0) ?? 0;
    // CJK / Hangul / fullwidth characters take ~1.0em; Latin/digits ~0.58em.
    units += code >= 0x1100 ? 1.0 : ch === " " ? 0.32 : 0.58;
  }
  return units * fontSize;
}

/** Cards keep short pairs together only if both labels and values actually fit. */
export function cardFieldFitsHalf(label: string, value: string, width: number, fontSize: number) {
  const half = (width - 22 - 10) / 2; // card padding and column gap
  return half >= 7 * fontSize && estimateTextWidth(label, fontSize) <= half
    && estimateTextWidth(value, fontSize) <= half;
}

/**
 * Computes mobile table column layout:
 * - 2..4 columns that fit comfortably in `availableWidth` -> "fit" mode (zero horizontal scroll).
 * - 5+ columns or overly wide tables -> "sticky" mode (pinned first column + horizontal scroll,
 *   toggleable to card view).
 */
export function computeMobileTableLayout(
  headers: ReadonlyArray<TableCell>,
  rows: ReadonlyArray<ReadonlyArray<TableCell>>,
  availableWidth: number,
  fontSize = 12,
): MobileTableLayout {
  const colCount = headers.length;
  const safeWidth = Math.max(1, Math.floor(availableWidth));
  const cellPad = 15; // two 7pt insets and the separator

  const maxLineWidths = headers.map((header, colIdx) => {
    let maxW = estimateTextWidth(header.plainText, fontSize);
    for (const row of rows) {
      const cell = row[colIdx];
      if (!cell) continue;
      for (const part of cell.plainText.split("\n")) {
        maxW = Math.max(maxW, estimateTextWidth(part, fontSize));
      }
    }
    return Math.ceil(maxW + cellPad);
  });

  // Natural minimum width per column so short columns never break awkwardly.
  const minWidths = maxLineWidths.map((w, idx) => {
    const headerW = Math.ceil(estimateTextWidth(headers[idx]?.plainText ?? "", fontSize) + cellPad);
    return Math.max(42, Math.min(w, Math.max(headerW, cellPad + Math.ceil(fontSize * 5))));
  });

  const minTotal = minWidths.reduce((sum, w) => sum + w, 0);

  // 2..4 columns: fit into screen width whenever readable.
  if (colCount === 1) return { mode: "fit", columnWidths: [safeWidth], totalWidth: safeWidth };
  if (colCount <= 4 && minTotal <= safeWidth) {
    const natural = maxLineWidths.map((w, idx) => Math.max(w, minWidths[idx]!));
    const naturalTotal = natural.reduce((sum, w) => sum + w, 0);
    if (naturalTotal <= safeWidth) {
      const extra = safeWidth - naturalTotal;
      const baseAdd = Math.floor(extra / colCount);
      const widths = natural.map((w, idx) =>
        idx === colCount - 1 ? w + (extra - baseAdd * (colCount - 1)) : w + baseAdd,
      );
      return { mode: "fit", columnWidths: widths, totalWidth: safeWidth };
    }

    const surplusNeeded = maxLineWidths.map((w, idx) => Math.max(0, w - minWidths[idx]!));
    const totalSurplus = surplusNeeded.reduce((sum, s) => sum + s, 0);
    const distributable = safeWidth - minTotal;

    const widths = minWidths.map((minW, idx) => {
      if (totalSurplus <= 0) return minW;
      const share = Math.floor((surplusNeeded[idx]! / totalSurplus) * distributable);
      return minW + share;
    });
    const assigned = widths.reduce((sum, w) => sum + w, 0);
    if (assigned < safeWidth && widths.length > 0) {
      let widestIdx = 0;
      for (let idx = 1; idx < widths.length; idx += 1) {
        if (maxLineWidths[idx]! > maxLineWidths[widestIdx]!) widestIdx = idx;
      }
      widths[widestIdx] = widths[widestIdx]! + (safeWidth - assigned);
    }

    return { mode: "fit", columnWidths: widths, totalWidth: safeWidth };
  }

  // 5+ columns (or too wide to fit): pin column 0 on the left, scroll remaining columns horizontally.
  const firstColumnWidth = Math.min(
    Math.floor(safeWidth * 0.42),
    Math.max(84, Math.min(Math.round(safeWidth * 0.36), maxLineWidths[0] ?? 104, 132)),
  );
  // Show whole columns at rest. Share the leftover pixels across the visible columns
  // instead of leaving a clipped word at the right edge. A wider cell wraps.
  const viewport = safeWidth - firstColumnWidth;
  const otherColumnWidths = maxLineWidths.slice(1).map((w) => Math.min(viewport, Math.max(66, Math.min(w + 6, 180))));
  let remaining = viewport;
  let visible = 0;
  for (const width of otherColumnWidths) {
    if (width > remaining) break;
    remaining -= width;
    visible++;
  }
  for (let i = 0; i < visible; i++) {
    const extra = Math.floor(remaining / (visible - i));
    otherColumnWidths[i] = otherColumnWidths[i]! + extra;
    remaining -= extra;
  }
  const scrollContentWidth = otherColumnWidths.reduce((sum, w) => sum + w, 0);

  return {
    mode: "sticky",
    firstColumnWidth,
    otherColumnWidths,
    scrollContentWidth,
  };
}

export const INLINE_TABLE_ROWS = 25;
export type TableHeights = Record<number, {left: number; right: number}>;
export type HeightBatch = Record<number, Partial<TableHeights[number]>>;

/** Both sides can report a row in the same frame. Clone the map at most once. */
export function mergeTableHeights(previous: TableHeights, batch: HeightBatch) {
  let next = previous;
  for (const [key, delta] of Object.entries(batch)) {
    const index = Number(key);
    const old = previous[index];
    const left = delta.left ?? old?.left ?? 0;
    const right = delta.right ?? old?.right ?? 0;
    if (old?.left === left && old.right === right) continue;
    if (next === previous) next = { ...previous };
    next[index] = {left, right};
  }
  return next;
}
