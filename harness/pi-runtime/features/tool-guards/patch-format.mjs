// Senpi-origin Codex patch parser and fuzzy hunk matching; MIT attribution:
// ./THIRD_PARTY_NOTICES.md

const BEGIN_PATCH_MARKER = "*** Begin Patch";
const END_PATCH_MARKER = "*** End Patch";
const ADD_FILE_MARKER = "*** Add File: ";
const DELETE_FILE_MARKER = "*** Delete File: ";
const UPDATE_FILE_MARKER = "*** Update File: ";
const MOVE_TO_MARKER = "*** Move to: ";
const EOF_MARKER = "*** End of File";

export function normalizePatchText(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function stripHeredoc(input) {
  const match = input.match(/^(?:cat\s+)?<<['"]?(\w+)['"]?\s*\n([\s\S]*?)\n\1\s*$/);
  return match ? (match[2] ?? input) : input;
}

function parseAddHunk(lines, index, endIndex) {
  const filePath = (lines[index] ?? "").slice(ADD_FILE_MARKER.length);
  const contentLines = [];
  let nextIndex = index + 1;
  while (nextIndex < endIndex) {
    const line = lines[nextIndex] ?? "";
    if (line.startsWith("*** ")) break;
    if (!line.startsWith("+")) throw new Error("Invalid patch format: Add File lines must start with '+'");
    contentLines.push(line.slice(1));
    nextIndex += 1;
  }
  return [{
    type: "add",
    filePath,
    content: contentLines.length === 0 ? "" : `${contentLines.join("\n")}\n`,
  }, nextIndex];
}

function collectChangeContexts(lines, index, endIndex) {
  const changeContexts = [];
  let nextIndex = index;
  while (nextIndex < endIndex) {
    const line = lines[nextIndex] ?? "";
    if (line === "@@") {
      nextIndex += 1;
      continue;
    }
    if (line.startsWith("@@ ")) {
      changeContexts.push(line.slice(3));
      nextIndex += 1;
      continue;
    }
    break;
  }
  return [changeContexts, nextIndex];
}

function parseChunkLines(lines, index, endIndex) {
  const oldLines = [];
  const newLines = [];
  let isEndOfFile = false;
  let parsedLines = 0;
  let nextIndex = index;
  while (nextIndex < endIndex) {
    const line = lines[nextIndex] ?? "";
    if (line === EOF_MARKER) {
      if (parsedLines === 0) throw new Error("Update hunk does not contain any lines");
      isEndOfFile = true;
      nextIndex += 1;
      break;
    }
    if (line.startsWith("@@") || line.startsWith("*** ")) break;
    const prefix = line[0];
    const value = line.slice(1);
    if (prefix === undefined) {
      oldLines.push("");
      newLines.push("");
    } else if (prefix === " ") {
      oldLines.push(value);
      newLines.push(value);
    } else if (prefix === "-") {
      oldLines.push(value);
    } else if (prefix === "+") {
      newLines.push(value);
    } else if (parsedLines > 0) {
      break;
    } else {
      throw new Error(`Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`);
    }
    parsedLines += 1;
    nextIndex += 1;
  }
  if (parsedLines === 0) throw new Error("Update hunk does not contain any lines");
  return [{ oldLines, newLines, isEndOfFile }, nextIndex];
}

function parseUpdateHunk(lines, index, endIndex) {
  const filePath = (lines[index] ?? "").slice(UPDATE_FILE_MARKER.length);
  let nextIndex = index + 1;
  let movePath;
  if ((lines[nextIndex] ?? "").startsWith(MOVE_TO_MARKER)) {
    movePath = (lines[nextIndex] ?? "").slice(MOVE_TO_MARKER.length);
    nextIndex += 1;
  }
  const chunks = [];
  while (nextIndex < endIndex) {
    const line = lines[nextIndex] ?? "";
    if (line.trim() === "") {
      nextIndex += 1;
      continue;
    }
    if (line.startsWith("*** ")) break;
    if (!line.startsWith("@@") && chunks.length > 0) {
      throw new Error(`Expected update hunk to start with a @@ context marker, got: '${line}'`);
    }
    const [changeContexts, afterContexts] = line.startsWith("@@")
      ? collectChangeContexts(lines, nextIndex, endIndex)
      : [[], nextIndex];
    const [chunk, afterChunk] = parseChunkLines(lines, afterContexts, endIndex);
    chunks.push({ changeContexts, ...chunk });
    nextIndex = afterChunk;
  }
  if (chunks.length === 0 && !movePath) throw new Error(`Update file hunk for path '${filePath}' is empty`);
  return [{ type: "update", filePath, movePath, chunks }, nextIndex];
}

export function parsePatch(patchText) {
  const normalized = stripHeredoc(normalizePatchText(patchText).trim()).trim();
  const lines = normalized.split("\n");
  const endIndex = lines.at(-1)?.trim() === END_PATCH_MARKER ? lines.length - 1 : -1;
  if (lines[0]?.trim() !== BEGIN_PATCH_MARKER || endIndex < 0) {
    throw new Error("Invalid patch format: expected *** Begin Patch ... *** End Patch envelope");
  }
  const hunks = [];
  let index = 1;
  while (index < endIndex) {
    const line = lines[index] ?? "";
    if (!line.startsWith("*** ")) {
      index += 1;
      continue;
    }
    if (line.startsWith(ADD_FILE_MARKER)) {
      const [hunk, next] = parseAddHunk(lines, index, endIndex);
      hunks.push(hunk);
      index = next;
    } else if (line.startsWith(DELETE_FILE_MARKER)) {
      hunks.push({ type: "delete", filePath: line.slice(DELETE_FILE_MARKER.length) });
      index += 1;
    } else if (line.startsWith(UPDATE_FILE_MARKER)) {
      const [hunk, next] = parseUpdateHunk(lines, index, endIndex);
      hunks.push(hunk);
      index = next;
    } else {
      throw new Error(`'${line}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`);
    }
  }
  return hunks;
}

function normalizeSeekLine(line) {
  return line.trim()
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

export function seekSequenceWithFuzz(lines, pattern, start, eof) {
  if (pattern.length === 0) return { index: start, fuzz: 0 };
  if (pattern.length > lines.length) return undefined;
  const searchStart = eof && lines.length >= pattern.length ? lines.length - pattern.length : start;
  const lastStart = lines.length - pattern.length;
  const match = (index, compare) => pattern.every((expected, offset) => {
    const line = lines[index + offset];
    return line !== undefined && expected !== undefined && compare(line, expected);
  });
  const passes = [
    [(line, expected) => line === expected, 0],
    [(line, expected) => line.trimEnd() === expected.trimEnd(), 1],
    [(line, expected) => line.trim() === expected.trim(), 100],
    [(line, expected) => normalizeSeekLine(line) === normalizeSeekLine(expected), 10_000],
  ];
  for (const [compare, fuzz] of passes) {
    for (let index = searchStart; index <= lastStart; index += 1) {
      if (match(index, compare)) return { index, fuzz };
    }
  }
  return undefined;
}

function clip(line) {
  const text = line.length > 180 ? `${line.slice(0, 179).toWellFormed()}…` : line;
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, "�");
}

// Rank only for diagnostics. Sample a fixed number of rows so a failed large
// hunk does not require comparing every file line with every expected line.
function pairs(line) {
  const set = new Set();
  for (let i = 1; i < Math.min(line.length, 256); i++) set.add(line.slice(i - 1, i + 1));
  return set;
}

function closestStart(lines, pattern, start) {
  const samples = [];
  const stride = Math.max(1, Math.ceil(pattern.length / 7));
  for (let offset = 0; offset < pattern.length; offset += stride) {
    const expected = normalizeSeekLine(pattern[offset]);
    if (expected) samples.push({ offset, expected, wanted: pairs(expected) });
  }
  const scores = new Float64Array(lines.length - start);
  for (let i = start; i < lines.length; i++) {
    const actual = normalizeSeekLine(lines[i]);
    let seen;
    for (const { offset, expected, wanted } of samples) {
      const candidate = i - offset - start;
      if (candidate < 0) break;
      if (actual === expected) {
        // Repeated substrings can have identical pair sets (e.g. 4000 and
        // 40000); exact neighboring rows are stronger evidence than those ties.
        scores[candidate] += 2;
      } else if (wanted.size && actual.length > 1) {
        seen ??= pairs(actual);
        let shared = 0;
        for (const pair of seen) if (wanted.has(pair)) shared++;
        const lengthRatio = Math.min(actual.length, expected.length) / Math.max(actual.length, expected.length);
        scores[candidate] += lengthRatio * 2 * shared / (wanted.size + seen.size);
      }
    }
  }
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  return start + best;
}

function nearMatch(lines, pattern, start, eof) {
  if (!lines.length) return "Actual: empty file.";
  let index = eof ? Math.max(0, lines.length - pattern.length) : closestStart(lines, pattern, start);
  // For a long hunk show the first difference, not just its matching prefix.
  for (const expected of pattern) {
    if (index >= lines.length || normalizeSeekLine(lines[index]) !== normalizeSeekLine(expected)) break;
    index++;
  }
  const first = Math.max(0, Math.min(index - 2, lines.length - 5));
  const rows = lines.slice(first, first + 5).map((line, i) => `${first + i + 1}: ${clip(line)}`);
  return `Closest actual lines:\n${rows.join("\n")}`;
}

// Defer both ranking and disclosure until the caller checks read access.
export class PatchMismatch extends Error {
  constructor(message, excerpt) {
    super(message);
    this.excerpt = excerpt;
  }
}

export function replaceChunks(content, filePath, chunks) {
  const hasBom = content.startsWith("\uFEFF");
  const body = hasBom ? content.slice(1) : content;
  const crlfCount = (body.match(/\r\n/g) ?? []).length;
  const lfOnlyCount = (body.match(/(?<!\r)\n/g) ?? []).length;
  const eol = crlfCount > 0 && crlfCount >= lfOnlyCount ? "\r\n" : "\n";
  const originalLines = normalizePatchText(body).split("\n");
  if (originalLines.at(-1) === "") originalLines.pop();
  const replacements = [];
  let lineIndex = 0;
  let fuzz = 0;
  for (const chunk of chunks) {
    for (const context of chunk.changeContexts) {
      const found = seekSequenceWithFuzz(originalLines, [context], lineIndex, false);
      if (!found) throw new PatchMismatch(`Failed to find context '${clip(context)}' in ${filePath}`,
        () => nearMatch(originalLines, [context], lineIndex, false));
      fuzz += found.fuzz;
      lineIndex = found.index + 1;
    }
    if (chunk.oldLines.length === 0) {
      replacements.push({ start: originalLines.length, oldLength: 0, newLines: chunk.newLines });
      continue;
    }
    let pattern = chunk.oldLines;
    let newLines = chunk.newLines;
    let found = seekSequenceWithFuzz(originalLines, pattern, lineIndex, chunk.isEndOfFile);
    if (!found && pattern.at(-1) === "") {
      pattern = pattern.slice(0, -1);
      if (newLines.at(-1) === "") newLines = newLines.slice(0, -1);
      found = seekSequenceWithFuzz(originalLines, pattern, lineIndex, chunk.isEndOfFile);
    }
    if (!found) {
      const expected = chunk.oldLines.slice(0, 3).map(clip).join("\n") + (chunk.oldLines.length > 3 ? "\n…" : "");
      throw new PatchMismatch(`Failed to find expected lines in ${filePath}:\n${expected}`,
        () => nearMatch(originalLines, pattern, lineIndex, chunk.isEndOfFile));
    }
    fuzz += found.fuzz;
    replacements.push({ start: found.index, oldLength: pattern.length, newLines });
    lineIndex = found.index + pattern.length;
  }
  const nextLines = [...originalLines];
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    nextLines.splice(replacement.start, replacement.oldLength, ...replacement.newLines);
  }
  nextLines.push("");
  return { content: `${hasBom ? "\uFEFF" : ""}${nextLines.join(eol)}`, fuzz };
}
