// User-facing product branding ("T3 Code" → "Rubato") for literals, props,
// author labels, and protocol-free errors that bypass the i18n catalog loader.
//
// Note: GT source keys inside `<T>`, `gt(...)`, and `msg(...)` are intentionally
// left unchanged so every non-English translation hash stays intact; their
// rendered output is branded by `brandRubatoCatalog` / `brandRubatoText` in
// `packages/shared/src/rubatoWording.ts` (wired via `i18n-edits.mjs`).

export const brandingOverlays = [];

export const brandingEdits = {
  'apps/web/src/components/chat/TimelineAssistantRows.tsx': [
    [
      '      <div className="relative min-w-0 px-1 py-0.5">\n        <MessageAuthorHeading>T3 Code</MessageAuthorHeading>',
      '      <div className="relative min-w-0 px-1 py-0.5">\n        <MessageAuthorHeading>Rubato</MessageAuthorHeading>',
      'replace',
    ],
    [
      '    <div className="min-w-0 px-1 py-0.5">\n      <MessageAuthorHeading>T3 Code</MessageAuthorHeading>',
      '    <div className="min-w-0 px-1 py-0.5">\n      <MessageAuthorHeading>Rubato</MessageAuthorHeading>',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/turnDetailAnnouncement.ts': [
    ['const MESSAGE_AUTHOR = "T3 Code";', 'const MESSAGE_AUTHOR = "Rubato";', 'replace'],
  ],
  'apps/web/src/connection/clientMetadata.ts': [
    ['      label: "T3 Code Desktop",', '      label: "Rubato Desktop",', 'replace'],
    ['    label: "T3 Code Web",', '    label: "Rubato Web",', 'replace'],
  ],
  'apps/web/src/components/ui/standalone-page.tsx': [
    [
      '        <span className="flex items-baseline gap-1.5" role="img" aria-label="T3 Code">',
      '        <span className="flex items-baseline gap-1.5" role="img" aria-label="Rubato">',
      'replace',
    ],
  ],
  'apps/web/src/components/mcp/UseInAnotherAppDialog.tsx': [
    [
      '  const title = `${gt("Use T3 Code in another app (MCP)")} · ${label ?? "T3 Code"}`;',
      '  const title = `${gt("Use T3 Code in another app (MCP)")} · ${label ?? "Rubato"}`;',
      'replace',
    ],
  ],
  'apps/web/src/components/settings/ThemePreviewCircles.tsx': [
    ['    id: "default",\n    label: "T3 Code",', '    id: "default",\n    label: "Rubato",', 'replace'],
  ],
  'apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts': [
    ['            label: "T3 Code Desktop",', '            label: "Rubato Desktop",', 'replace'],
  ],
  'apps/desktop/src/app/DesktopAppActivationBroker.ts': [
    [
      '        failure(request.requestId, "renderer-unavailable", "T3 Code is shutting down."),',
      '        failure(request.requestId, "renderer-unavailable", "Rubato is shutting down."),',
      'replace',
    ],
    [
      '            "The T3 Code window closed before it opened the project.",',
      '            "The Rubato window closed before it opened the project.",',
      'replace',
    ],
    [
      '      failure(requestId, "renderer-unavailable", "The command closed before T3 Code was ready."),',
      '      failure(requestId, "renderer-unavailable", "The command closed before Rubato was ready."),',
      'replace',
    ],
    [
      '        failure(pending.request.requestId, "renderer-unavailable", "T3 Code is shutting down."),',
      '        failure(pending.request.requestId, "renderer-unavailable", "Rubato is shutting down."),',
      'replace',
    ],
  ],
  'apps/desktop/src/app/DesktopAppActivation.ts': [
    [
      '          invalidResponse(parsed.requestId, "T3 Code could not process the desktop app request."),',
      '          invalidResponse(parsed.requestId, "Rubato could not process the desktop app request."),',
      'replace',
    ],
  ],
  'apps/desktop/src/app/DesktopStartupRecovery.ts': [
    [
      '          `T3 Code ${environment.appVersion} (${environment.platform} ${environment.processArch}) could not start.\\n${failure.value.reason}\\n\\n${failure.value.output}`,',
      '          `Rubato ${environment.appVersion} (${environment.platform} ${environment.processArch}) could not start.\\n${failure.value.reason}\\n\\n${failure.value.output}`,',
      'replace',
    ],
  ],
  'packages/contracts/src/orchestrationV2.ts': [
    [
      '      ? `[T3 Code: the agent in T3 thread ${JSON.stringify(message.linkedSender.threadId)} on linked environment ${JSON.stringify(message.linkedSender.environmentId)} sent this message, not the user.]`',
      '      ? `[Rubato: the agent in thread ${JSON.stringify(message.linkedSender.threadId)} on linked environment ${JSON.stringify(message.linkedSender.environmentId)} sent this message, not the user.]`',
      'replace',
    ],
    [
      '        ? `[T3 Code: the agent in T3 thread ${JSON.stringify(message.senderThreadId)} sent this message, not the user.]`',
      '        ? `[Rubato: the agent in thread ${JSON.stringify(message.senderThreadId)} sent this message, not the user.]`',
      'replace',
    ],
    [
      '          ? `[T3 Code: scheduled task ${JSON.stringify(message.scheduledTaskId)} sent this prompt, not the user typing in this chat.]`',
      '          ? `[Rubato: scheduled task ${JSON.stringify(message.scheduledTaskId)} sent this prompt, not the user typing in this chat.]`',
      'replace',
    ],
    [
      '            ? "[T3 Code: this message came through T3 Code\'s tools, not from the user typing in this chat.]"',
      '            ? "[Rubato: this message came through Rubato\'s tools, not from the user typing in this chat.]"',
      'replace',
    ],
  ],
  'packages/contracts/src/managedPolicy.ts': [
    [
      '  return `${organization} manages T3 Code updates.`;',
      '  return `${organization} manages Rubato updates.`;',
      'replace',
    ],
  ],
};
