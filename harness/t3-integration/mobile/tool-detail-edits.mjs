export const mobileToolDetailOverlays = [
  'packages/shared/src/rubatoToolDetail.ts',
  'apps/mobile/src/lib/ToolDetail.tsx',
  'apps/mobile/src/lib/ToolDetail.test.tsx',
  'apps/web/src/components/chat/RubatoSegnoInner.test.tsx',
];

export const mobileToolDetailEdits = {
  'packages/shared/package.json': [
    ['    "./messageTimestamp": "./src/messageTimestamp.ts",\n', '    "./rubatoToolDetail": "./src/rubatoToolDetail.ts",\n'],
  ],
  'apps/mobile/src/features/threads/thread-work-log.tsx': [
    ['import { useTurnItemDetail } from "../../state/queries";\n',
      'import { ToolDetail } from "../../lib/ToolDetail";\n'],
    // Keep the complete args before T3 splits them into lines. Leave highlighted code to T3.
    ['  const failedExitCode =\n', `  const toolInput = call && shownItem.type === "dynamic_tool" &&
    !call.args?.some((arg) => ["code", "html", "diff"].includes(arg.key))
    ? typeof shownItem.input === "string" ? shownItem.input : JSON.stringify(shownItem.input, null, 2)
    : undefined;
`],
    ['            ) : call ? (\n              [\n',
      '            ) : call ? (\n              <ToolDetail text={toolInput ?? ""}>{[\n', 'replace'],
    ['            ) : fullDetail ? (\n', '              }</ToolDetail>\n'],
    ['            {fetchedOutput ? (\n', `            {fetchedOutput ? (
              <ToolDetail
                text={shownItem.type === "dynamic_tool" && !isRead ? fetchedOutput : ""}
                outputOf={shownItem.type === "dynamic_tool" ? shownItem.toolName ?? undefined : undefined}
              >
`, 'replace'],
    ['            ) : null}\n            {streamsOutput ? null : exitLine}\n', '              </ToolDetail>\n'],
  ],
};
