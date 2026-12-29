// A reply can show a picture it drew, an interactive HTML preview, and colour a table cell, on the
// Mac and the phone (user, 2026-11-25: ChatGPT-style answers; 2026-12-03: responsive mobile tables
// with coloured tone text, native <details> collapse, and inline web HTML preview).
//
// - A ```svg fence is drawn as its picture, the fence title (```svg title="…") as its caption. The
//   web chat inlines DOMPurify's output so `currentColor` and the font follow the theme; the phone
//   draws it with react-native-svg in the text colour. Markup that is not one <svg> stays code.
// - A ```html preview (or ```html-preview) fence renders inline in an isolated sandboxed iframe on
//   the web chat with code toggle and expanded modal; plain ```html fences stay highlighted code.
// - <span data-tone="good|warn|bad"> colours a cell's words on the web chat (success, warning and
//   destructive foregrounds, light and dark) and inside mobile tables via RubatoTableBlock; prose
//   outside tables on the phone falls back to 🟢 🟡 🔴.
// - On mobile, 2..4 column tables fit the screen width without horizontal scroll; 5+ column tables
//   pin the first column with horizontal scroll and a toggle to card view; <details> collapses.
//
// Telegram, which shows plain text, gets the same reply through harness/companion/messenger
// (svg-figures.mjs: the picture as a PNG photo; reply-text.mjs: dots, table rows as lines).
export const replyVisualsOverlays = [
  'apps/web/src/components/chat/RubatoSvgFigure.tsx',
  'apps/web/src/components/chat/RubatoSvgFigure.browser.test.tsx',
  'apps/web/src/components/chat/RubatoHtmlPreview.tsx',
  'apps/web/src/components/chat/RubatoHtmlPreview.browser.test.tsx',
  'apps/web/src/components/chat/RubatoAlerts.browser.test.tsx',
  'apps/mobile/src/lib/rubatoSvgFigure.ts',
  'apps/mobile/src/lib/rubatoSvgFigure.test.ts',
  'apps/mobile/src/lib/rubatoMarkdownSegments.ts',
  'apps/mobile/src/lib/rubatoMarkdownSegments.test.ts',
  'apps/mobile/src/native/RubatoSvgBlock.tsx',
  'apps/mobile/src/native/RubatoTableBlock.tsx',
  'apps/mobile/src/native/RubatoAlertBlock.tsx',
  'apps/mobile/src/native/RubatoHtmlPreviewBlock.tsx',
];

const svgFigureBranch = `    if (language === "svg") {
      // Rubato: a drawn picture, not its source (reply-visuals-edits.mjs).
      const svgStreaming = isStreaming && !isClosedCodeFence(node, text, codeBlock.code);
      const svgFigure = svgStreaming ? null : rubatoSvgFigureMarkup(codeBlock.code);
      if (svgStreaming || svgFigure) {
        return (
          <RubatoSvgFigure
            figure={svgFigure}
            title={fenceTitle}
            onExpand={(src) =>
              expandMedia({
                images: [{ src, name: fenceTitle ?? gt\`Diagram\`, mimeType: "image/svg+xml" }],
                index: 0,
              })
            }
          />
        );
      }
    }
    if (isRubatoHtmlPreviewFence(language, extractPreCodeMeta(node, text))) {
      // Rubato: an interactive inline HTML preview in a sandboxed iframe (reply-visuals-edits.mjs).
      const htmlStreaming = isStreaming && !isClosedCodeFence(node, text, codeBlock.code);
      return (
        <RubatoHtmlPreview
          code={codeBlock.code}
          title={fenceTitle}
          isStreaming={htmlStreaming}
        />
      );
    }
`;

export const replyVisualsEdits = {
  'apps/web/src/components/ChatMarkdown.tsx': [
    ['        data-markdown-alert={alertKind}\n',
      '        data-alert-long={hastPlainTextDeep(_node).length > 120 ? "" : undefined}\n'],
    ['import { MarkdownMermaidCodeBlock } from "./chat/MarkdownMermaidCodeBlock";\n',
      'import { RubatoSvgFigure, rubatoSvgFigureMarkup } from "./chat/RubatoSvgFigure";\n' +
      'import { isRubatoHtmlPreviewFence, RubatoHtmlPreview } from "./chat/RubatoHtmlPreview";\n'],
    ['    if (language === "mermaid") {\n      return (\n        <MarkdownMermaidCodeBlock', svgFigureBranch],
  ],
  'packages/shared/src/markdownHast.ts': [
    ['    span: [...(defaultSchema.attributes?.span ?? []), "dataLeadingWhitespace"],\n',
      '    // Rubato: a cell\'s words coloured by tone (reply-visuals-edits.mjs).\n    span: [\n      ...(defaultSchema.attributes?.span ?? []),\n      "dataLeadingWhitespace",\n      ["dataTone", "good", "warn", "bad"],\n    ],\n',
      'replace'],
  ],
  'apps/mobile/src/lib/markdownDocument.ts': [
    ['import { isWindowsAbsolutePath, isWindowsDrivePath } from "@t3tools/shared/path";\n',
      'import { RUBATO_TONE_DOTS } from "./rubatoSvgFigure";\n'],
    ['  if (/^<\\/?(?:p|div|details)\\b/i.test(tag)) return blockBreak;\n  return "";\n',
      '  // Rubato: a toned cell shows its dot; the phone cannot colour words (reply-visuals-edits.mjs).\n  if (/^<span\\b/i.test(tag)) return RUBATO_TONE_DOTS[attribute(tag, "data-tone") ?? ""] ?? "";\n'],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    ['        color: markdownUserBodyColor,\n', '        alertSurface: "user",\n'],
  ],
  'apps/mobile/src/native/SelectableMarkdownText.types.ts': [
    ['export interface NativeMarkdownTextStyle {\n',
      'export interface NativeMarkdownTextStyle {\n  readonly alertSurface?: "user" | "room" | "sent";\n', 'replace'],
    ['  readonly textAlign?: "left" | "right";\n', '  readonly textAlign?: "left" | "right" | "center";\n', 'replace'],
  ],
  'apps/mobile/src/native/EnrichedMarkdownText.tsx': [
    ['import { MermaidCodeBlock } from "./MermaidCodeBlock";\n',
      'import { rubatoSvgBlock } from "./RubatoSvgBlock";\n' +
      'import { RubatoHtmlPreviewBlock } from "./RubatoHtmlPreviewBlock";\n' +
      'import { RubatoAlertBlock } from "./RubatoAlertBlock";\n' +
      'import { RubatoDetailsBlock, RubatoTableBlock } from "./RubatoTableBlock";\n' +
      'import { centerAlertBody, hasRubatoBlockSegments, splitRubatoMarkdownSegments } from "../lib/rubatoMarkdownSegments";\n' +
      'import { normalizeSvgFences, svgFenceTitles } from "../lib/rubatoSvgFigure";\n'],
    ['export function MobileEnrichedMarkdownText(props: SelectableMarkdownTextProps) {\n',
      'export function MobileEnrichedMarkdownText(props: SelectableMarkdownTextProps) {\n' +
      '  const normalizedMarkdown = useMemo(\n' +
      '    () => normalizeSvgFences(props.markdown),\n' +
      '    [props.markdown],\n' +
      '  );\n' +
      '  const segments = useMemo(\n' +
      '    () => (hasRubatoBlockSegments(normalizedMarkdown) ? splitRubatoMarkdownSegments(normalizedMarkdown) : null),\n' +
      '    [normalizedMarkdown],\n' +
      '  );\n' +
      '  if (!segments || (segments.length === 1 && segments[0]?.kind === "markdown")) {\n' +
      '    return <MobileEnrichedMarkdownSegment {...props} markdown={normalizedMarkdown} />;\n' +
      '  }\n' +
      '  return (\n' +
      '    <View\n' +
      '      style={{\n' +
      '        flexShrink: 1,\n' +
      '        minWidth: 0,\n' +
      '        gap: 6,\n' +
      '        marginTop: props.marginTop,\n' +
      '        marginBottom: props.marginBottom,\n' +
      '      }}\n' +
      '    >\n' +
      '      {segments.map((segment, index) => {\n' +
      '        if (segment.kind === "alert") return <RubatoAlertBlock key={segment.key} segment={segment} textStyle={props.textStyle} before={index > 0} after={!!segments[index + 1] && segments[index + 1]?.kind !== "alert"}>\n' +
      '          {segment.body ? <MobileEnrichedMarkdownText {...props} markdown={segment.body} {...(centerAlertBody(segment.body) ? { textAlign: "center" as const } : {})} marginTop={0} marginBottom={0} /> : null}\n' +
      '        </RubatoAlertBlock>;\n' +
      '        if (segment.kind === "table") {\n' +
      '          return (\n' +
      '            <RubatoTableBlock\n' +
      '              key={segment.key}\n' +
      '              segment={segment}\n' +
      '              textStyle={props.textStyle}\n' +
      '              onLinkPress={props.onLinkPress}\n' +
      '            />\n' +
      '          );\n' +
      '        }\n' +
      '        if (segment.kind === "html-preview") {\n' +
      '          return (\n' +
      '            <RubatoHtmlPreviewBlock\n' +
      '              key={segment.key}\n' +
      '              segment={segment}\n' +
      '              textStyle={props.textStyle}\n' +
      '            />\n' +
      '          );\n' +
      '        }\n' +
      '        if (segment.kind === "details") {\n' +
      '          return (\n' +
      '            <RubatoDetailsBlock\n' +
      '              key={segment.key}\n' +
      '              segment={segment}\n' +
      '              textStyle={props.textStyle}\n' +
      '              renderBody={(body) => (\n' +
      '                <MobileEnrichedMarkdownText\n' +
      '                  {...props}\n' +
      '                  markdown={body}\n' +
      '                  marginTop={0}\n' +
      '                  marginBottom={0}\n' +
      '                />\n' +
      '              )}\n' +
      '            />\n' +
      '          );\n' +
      '        }\n' +
      '        return (\n' +
      '          <MobileEnrichedMarkdownSegment\n' +
      '            key={segment.key}\n' +
      '            {...props}\n' +
      '            markdown={segment.content}\n' +
      '            marginTop={0}\n' +
      '            marginBottom={0}\n' +
      '          />\n' +
      '        );\n' +
      '      })}\n' +
      '    </View>\n' +
      '  );\n' +
      '}\n\n' +
      'function MobileEnrichedMarkdownSegment(props: SelectableMarkdownTextProps) {\n',
      'replace'],
    ['    code: (block: MarkdownCodeBlock) =>\n      codeBlockElement(',
      '    code: (block: MarkdownCodeBlock) =>\n      // Rubato: a complete ```svg fence draws its picture (reply-visuals-edits.mjs).\n      (block.language.toLowerCase() === "svg" && block.isComplete\n        ? rubatoSvgBlock(block.code, svgFenceTitles(props.markdown).get(block.code.trim()), props.textStyle)\n        : undefined) ??\n      codeBlockElement(', 'replace'],
  ],
};
