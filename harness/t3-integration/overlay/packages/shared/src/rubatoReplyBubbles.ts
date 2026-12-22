// Both rooms split only a pair of short conversational beats. A choice, explanation or code
// sample must keep its context and Markdown, including blank lines, in a single bubble.
const STRUCTURED = /^(?:[ \t]*(?:```|~~~|#{1,6}\s|[>|]|(?:[-*+•]|\(?\d+[.)]|[A-Za-z][.)]|[①-⑳])\s)|(?: {2,}|\t)\S)/m;
const FILE_BLOCK = /^!?\[[^\]\n]*\]\(<\/[^>\n]+>\)$/;

export function replyBubbles(text: string): string[] {
  const whole = text.replace(/\r\n?/g, "\n").trim();
  if (!whole) return [];
  if (STRUCTURED.test(whole)) return [whole];
  const [first, second, ...files] = whole.split(/\n(?:[ \t]*\n)+/);
  if (!first || !second || /[:：]\s*$/.test(first) || FILE_BLOCK.test(second) ||
      first.length > 140 || second.length > 140 || !files.every((block) => FILE_BLOCK.test(block))) return [whole];
  return [first, [second, ...files].join("\n\n")];
}

/** The pause before the next bubble shows, as if it were being typed: longer for more words, never long. */
export function replyBubbleGapMs(next: string): number {
  return Math.min(2200, 600 + 20 * next.length);
}
