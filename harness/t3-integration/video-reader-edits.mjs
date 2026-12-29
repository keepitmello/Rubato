// Both starts and live steers take this path. Only the host can resolve an
// attachment; a missing path or a driver without a formatter keeps T3's text.
const describeFile = 'readonly describeFile?: ((attachment: ChatAttachment, path: string) => Effect.Effect<string | undefined>) | undefined;';
export const videoReaderEdits = {
  'packages/provider-pi/src/server/adapter.ts': [
    ['  readonly environment: NodeJS.ProcessEnv;\n', `  ${describeFile}\n`],
    ['          resolveAttachmentPath: host.resolveAttachmentPath,\n', '          describeFile: options.describeFile,\n'],
  ],
  'packages/provider-core/src/server/attachmentPrompt.ts': [
    ['  readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;\n', `  ${describeFile}\n`],
    ['    const context =\n      path === null', '    let context =\n      path === null', 'replace'],
    ['    text = text ? `${text}\\n\\n${context}` : context;',
      '    if (path !== null && attachment.type === "file" && input.describeFile) {\n' +
      '      context = (yield* input.describeFile(attachment, path)) ?? context;\n' +
      '    }\n'],
  ],
};
export const videoReaderOverlays = [];
