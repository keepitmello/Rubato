// Markdown files opened on mobile (from the file tree or a thread link) open in
// rendered preview mode by default, matching desktop's FilePreviewPanel.
// Explicit line links (e.g. README.md:42) still open in source mode so the target
// line is visible.
export const mobileMarkdownPreviewOverlays = [
  'apps/mobile/src/features/files/rubatoMarkdownDefaultPreview.test.tsx',
];

export const mobileMarkdownPreviewEdits = {
  'apps/mobile/src/features/files/ThreadFilesRouteScreen.tsx': [
    [
      'function defaultViewMode(path: string | null): FileViewMode {\n'
        + '  return path !== null &&\n'
        + '    (isWorkspaceBrowserPreviewPath(path) ||\n',
      'function defaultViewMode(path: string | null): FileViewMode {\n'
        + '  return path !== null &&\n'
        + '    (isMarkdownPreviewFile(path) ||\n'
        + '      isWorkspaceBrowserPreviewPath(path) ||\n',
      'replace',
    ],
    [
      '      : targetLine !== null && filePreviewDelimiter({ name: relativePath ?? "" }) !== null\n',
      '      : targetLine !== null &&\n'
        + '          (isMarkdownPreviewFile(relativePath ?? "") ||\n'
        + '            filePreviewDelimiter({ name: relativePath ?? "" }) !== null)\n',
      'replace',
    ],
  ],
};
